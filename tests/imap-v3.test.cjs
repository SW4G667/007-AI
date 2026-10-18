'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('crypto');
const { matchReceipt, moneyToCents } = require('../src/functions/payments/imapReceipts');
const { dkimSign } = require('mailauth/lib/dkim/sign');
const { dkimVerify } = require('mailauth/lib/dkim/verify');
const { simpleParser } = require('mailparser');
const now = Date.now();
const txid = 'PED12345678901234567';
const receiptId = 'E12345678' + '1'.repeat(23);
const config = { senders: ['aviso@bank.example'], recipient: 'loja@example.org' };
const carts = [{ channelId: 'cart1', paymentMethod: 'imap', status: 'pending_manual', transactionId: txid, valor: 10, paymentCreatedAt: now - 60000, paymentExpiresAt: now + 60000 }];
function fixture() {
 return { config, carts, now, mail: { from: { value: [{ address: 'aviso@bank.example' }] }, to: { value: [{ address: config.recipient }] }, subject: 'Pix recebido', date: new Date(now), text: `Valor: R$ 10,00\nTXID: ${txid}\nE2E: ${receiptId}` }, verification: { results: [{ signingDomain: 'bank.example', status: { result: 'pass' }, signingHeaders: { keys: 'From: To: Date: Subject' } }] } };
}
test('valor em centavos exige formato monetário inequívoco', () => {
 assert.equal(moneyToCents('1.234,56'), 123456);
 assert.equal(moneyToCents('12,00'), 1200);
 assert.equal(moneyToCents('12.00'), null);
});
test('exige remetente, assinatura, destinatário, valor, E2E e TXID correspondentes', () => {
 assert.equal(matchReceipt(fixture()).ok, true);
 for (const mutate of [
  f => f.mail.from.value[0].address = 'fraude@example.org',
  f => f.verification.results[0].status.result = 'fail',
  f => f.verification.results[0].signingHeaders.keys = 'From: Subject',
  f => f.verification.results[0].canonBodyLengthLimited = true,
  f => f.mail.to.value[0].address = 'outra-loja@example.org',
  f => f.mail.text = f.mail.text.replace('10,00', '9,99'),
  f => f.mail.text = f.mail.text.replace(txid, 'SEM-TXID'),
  f => f.mail.text = f.mail.text.replace(receiptId, 'SEM-E2E'),
  f => f.mail.subject = 'Pix enviado',
  f => f.mail.date = new Date(now - 86400000),
  f => f.mail.text += '\nSaldo R$ 50,00',
 ]) { const f = fixture(); mutate(f); assert.equal(matchReceipt(f).ok, false); }
});
test('mesmo valor sem identificador não aprova outro pedido; recibo tem chave estável', () => {
 const f = fixture(); const match = matchReceipt(f);
 assert.equal(match.key, matchReceipt(fixture()).key);
 f.carts = [...carts, { ...carts[0], channelId: 'other' }];
 assert.equal(matchReceipt(f).ok, false);
});
test('validação DKIM real aceita mensagem assinada e rejeita corpo adulterado', async () => {
 const pair = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'der' } });
 const source = `From: aviso@bank.example\r\nTo: loja@example.org\r\nDate: ${new Date(now).toUTCString()}\r\nSubject: Pix recebido\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nValor: R$ 10,00\r\nTXID: ${txid}\r\nE2E: ${receiptId}\r\n`;
 const signed = await dkimSign(source, { signatureData: [{ signingDomain: 'bank.example', selector: 'test', privateKey: pair.privateKey }], headerList: 'From:To:Date:Subject:Content-Type' });
 assert.ok(signed.signatures);
 const full = signed.signatures + source;
 const options = { strict: true, resolver: async () => [[`v=DKIM1; k=rsa; p=${pair.publicKey.toString('base64')}`]] };
 const verification = await dkimVerify(full, options);
 const mail = await simpleParser(full);
 assert.equal(matchReceipt({ mail, verification, config, carts, now }).ok, true);
 const altered = full.replace('R$ 10,00', 'R$ 99,00');
 const failed = await dkimVerify(altered, options);
 assert.equal(failed.results.some(r => r.status.result === 'pass'), false);
});
