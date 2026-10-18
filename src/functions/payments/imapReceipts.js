"use strict";
const crypto = require('crypto');

function moneyToCents(text) {
  const cleaned = String(text).replace(/\s/g, '');
  if (!/^\d{1,3}(?:\.\d{3})*,\d{2}$|^\d+,\d{2}$/.test(cleaned)) return null;
  return Math.round(Number(cleaned.replace(/\./g, '').replace(',', '.')) * 100);
}
function matchReceipt({ mail, verification, config, carts, now = Date.now() }) {
  const from = mail.from?.value || [];
  if (from.length !== 1) return { ok: false, reason: 'sender' };
  const sender = String(from[0].address || '').toLowerCase();
  if (!config.senders.includes(sender)) return { ok: false, reason: 'sender' };
  const domain = sender.split('@')[1];
  const signed = (verification.results || []).some(result => {
    const headers = String(result.signingHeaders?.keys || '').toLowerCase().split(':').map(v => v.trim());
    const signingDomain = String(result.signingDomain || '').toLowerCase();
    return result.status?.result === 'pass' && !result.canonBodyLengthLimited &&
      (domain === signingDomain || domain.endsWith('.' + signingDomain)) &&
      ['from', 'to', 'subject', 'date'].every(header => headers.includes(header));
  });
  if (!signed) return { ok: false, reason: 'signature' };
  if (!(mail.to?.value || []).some(x => String(x.address).toLowerCase() === config.recipient.toLowerCase())) return { ok: false, reason: 'recipient' };
  const text = `${mail.subject || ''}\n${mail.text || ''}`;
  if (!/pix\s+recebido|recebimento\s+(?:de\s+)?pix|recebeu\s+(?:um\s+)?pix/i.test(text)) return { ok: false, reason: 'not_received_pix' };
  const txids = [...new Set(text.match(/\bPED[A-Z0-9]{10,22}\b/g) || [])];
  const receiptIds = [...new Set(text.match(/\bE\d{8}[A-Za-z0-9]{23}\b/g) || [])];
  const amounts = [...new Set([...text.matchAll(/R\$\s*([\d.]+,\d{2})/g)].map(m => moneyToCents(m[1])))];
  if (txids.length !== 1 || receiptIds.length !== 1 || amounts.length !== 1 || !(amounts[0] > 0)) return { ok: false, reason: 'ambiguous_receipt' };
  const date = new Date(mail.date).getTime();
  if (!Number.isFinite(date) || date > now + 5 * 60000) return { ok: false, reason: 'date' };
  const matches = carts.filter(cart => cart.paymentMethod === 'imap' && cart.status === 'pending_manual' && cart.transactionId === txids[0] && Math.round(Number(cart.valor) * 100) === amounts[0] && date >= Number(cart.paymentCreatedAt) - 60000 && date <= Number(cart.paymentExpiresAt));
  if (matches.length !== 1) return { ok: false, reason: 'no_unique_order' };
  return { ok: true, cart: matches[0], receiptId: receiptIds[0], key: crypto.createHash('sha256').update(receiptIds[0]).digest('hex') };
}
function getConfig() {
  const secrets = require('../secrets');
  const { geral } = require('../databases');
  const user = secrets.get('imap.email', process.env.IMAP_INTER_USER || '');
  return { enabled: geral.get('pay_imap_enabled') === true, user,
    password: secrets.get('imap.password', process.env.IMAP_INTER_PASSWORD || ''),
    host: secrets.get('imap.host', process.env.IMAP_INTER_HOST || 'imap.gmail.com'),
    port: Number(secrets.get('imap.port', process.env.IMAP_INTER_PORT || '993')), mailbox: secrets.get('imap.mailbox', process.env.IMAP_INTER_MAILBOX || 'INBOX'),
    recipient: secrets.get('imap.recipient', process.env.IMAP_INTER_RECIPIENT || user),
    senders: String(secrets.get('imap.senders', process.env.IMAP_INTER_SENDERS || '')).toLowerCase().split(/[,;\s]+/).filter(Boolean) };
}
function configurationStatus() {
  const config = getConfig();
  const missing = [];
  if (!config.enabled) missing.push("ativação");
  if (!config.user) missing.push("e-mail");
  if (!config.password) missing.push("senha/app password");
  if (!config.host) missing.push("servidor IMAP");
  if (!(config.port >= 1 && config.port <= 65535)) missing.push("porta IMAP");
  if (!config.recipient) missing.push("destinatário");
  if (!config.senders.length) missing.push("remetente(s) do banco");
  try {
    const secrets = require('../secrets');
    const { geral } = require('../databases');
    const pixKey = String(secrets.get("pix.key", geral.get("pix_key") || process.env.PIX_KEY || "") || "").trim();
    if (!pixKey) missing.push("chave PIX do checkout");
  } catch (_) { missing.push("chave PIX do checkout"); }
  return { configured: missing.length === 0, missing, config };
}
function isConfigured() { return configurationStatus().configured; }
async function connect(config) {
  const { ImapFlow } = require('imapflow');
  const connection = new ImapFlow({ host: config.host, port: config.port, secure: true, auth: { user: config.user, pass: config.password }, logger: false, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000, tls: { rejectUnauthorized: true } });
  await connection.connect();
  return connection;
}
async function testConnection() {
  const config = getConfig();
  const connection = await connect(config);
  try { await connection.mailboxOpen(config.mailbox, { readOnly: true }); return true; }
  finally { await connection.logout().catch(() => connection.close()); }
}
let running = false;
let ledger;
function getLedger() {
  if (!ledger) ledger = new (require('wio.db').JsonDatabase)({ databasePath: './databases/imap-receipts.json' });
  return ledger;
}
async function sweep(client) {
  if (running) return;
  running = true;
  let connection;
  try {
    const { carrinhos } = require('../databases');
    const finalizer = require('./cartFinalization').getService();
    const receipts = getLedger();
    // Finaliza recibos confirmados antes de uma eventual queda do processo.
    for (const row of receipts.all()) {
      const receipt = row.data;
      const cart = carrinhos.get(receipt.channelId);
      if (!cart || cart.transactionId !== receipt.transactionId) continue;
      const outcome = await finalizer.finalize({ cartId: receipt.channelId, method: 'imap', transactionId: receipt.transactionId, receiptId: receipt.receiptId }, client);
      if (!outcome.ok) console.error(`[IMAP] Recibo ${receipt.receiptId}: pedido ${receipt.channelId} não aprovado (${outcome.reason}).`);
    }
    if (!isConfigured()) return;
    let carts = carrinhos.all().map(row => ({ ...row.data, channelId: row.ID || row.id })).filter(c => c.paymentMethod === 'imap' && c.status === 'pending_manual');
    if (!carts.length) return;
    const config = getConfig();
    connection = await connect(config);
    await connection.mailboxOpen(config.mailbox, { readOnly: true });
    const oldest = Math.max(Date.now() - 7 * 86400000, Math.min(...carts.map(c => Number(c.paymentCreatedAt))) - 86400000);
    const ids = await connection.search({ since: new Date(oldest), or: config.senders.map(from => ({ from })) }, { uid: true });
    if (!ids.length) return;
    const { simpleParser } = require('mailparser');
    const { dkimVerify } = require('mailauth/lib/dkim/verify');
    // UID persistente evita repetir validação DNS dos mesmos e-mails a cada ciclo.
    const boxKey = crypto.createHash('sha256').update(`${config.host}:${config.user}:${config.mailbox}:${connection.mailbox.uidValidity}`).digest('hex');
    const { JsonDatabase } = require('wio.db');
    const scans = new JsonDatabase({ databasePath: './databases/imap-scans.json' });
    const todo = ids.filter(uid => !scans.get(`${boxKey}.u${uid}`)).slice(0, 50);
    for (const uid of todo) {
      const meta = await connection.fetchOne(uid, { size: true }, { uid: true });
      if (meta.size > 2 * 1024 * 1024) { scans.set(`${boxKey}.u${uid}`, 'oversize'); continue; }
      const message = await connection.fetchOne(uid, { source: true }, { uid: true });
      const mail = await simpleParser(message.source, { skipHtmlToText: false, skipImageLinks: true });
      const verification = await dkimVerify(message.source, { strict: true, rejectRsaSha1: true });
      if (verification.results.some(result => result.status?.result === "temperror")) continue;
      carts = carrinhos.all().map(row => ({ ...row.data, channelId: row.ID || row.id }));
      const result = matchReceipt({ mail, verification, config, carts });
      if (result.ok && !receipts.get(result.key)) {
        receipts.set(result.key, { channelId: result.cart.channelId, transactionId: result.cart.transactionId, receiptId: result.receiptId, at: Date.now() });
        const outcome = await finalizer.finalize({ cartId: result.cart.channelId, method: 'imap', transactionId: result.cart.transactionId, receiptId: result.receiptId }, client);
        if (!outcome.ok) console.error(`[IMAP] Recibo ${result.receiptId}: pedido ${result.cart.channelId} não aprovado (${outcome.reason}).`);
      }
      scans.set(`${boxKey}.u${uid}`, result.ok ? 'matched' : result.reason);
    }
  } catch (error) { console.warn('[IMAP] Não foi possível concluir a leitura:', error.code || error.name); }
  finally { if (connection) await connection.logout().catch(() => connection.close()); running = false; }
}
module.exports = { moneyToCents, matchReceipt, getConfig, configurationStatus, isConfigured, testConnection, sweep };
