"use strict";
const { createHash } = require('crypto');
const { withKeyLock, mapLimit } = require('../asyncLocks');
function receiptKey(id) { return createHash('sha256').update(`magnuspay:renewal:${id}`).digest('hex'); }
function createRenewals({ store, gateway, lifecycle, recordSale, enabled = () => true, now = Date.now }) {
  const rows = () => store.all().map(row => ({ key: row.ID || row.id, ...row.data }));
  async function create(data) {
    return withKeyLock(`renew-create:${data.appId}`, async () => {
      if (!enabled() || !gateway.isConfigured('renewal')) throw new Error('Configure e ative MagnusPay para renovações em /panel → Pagamentos.');
      if (!lifecycle.isManaged(data.appId)) throw new Error('Esta aplicação precisa de renovação assistida pelo suporte.');
      const existing = rows().find(p => p.appId === data.appId && p.userId === data.userId && p.status === 'pending' && p.expiresAt * 1000 > now());
      if (existing) return existing;
      if (!Number.isFinite(data.amount) || data.amount <= 0) throw new Error('O preço de renovação do plano não é válido.');
      const charge = await gateway.createPayment({ amount: data.amount, payerName: data.payerName, description: `Renovação ${data.appName}`, feeToCustomer: data.feeToCustomer === true, scope: 'renewal' });
      if (!charge.transactionId || !charge.copyPaste) throw new Error('O gateway não retornou uma cobrança Pix completa. Tente novamente mais tarde.');
      const key = receiptKey(charge.transactionId);
      const parsedExpiry = Date.parse(charge.raw?.expiresAt || charge.raw?.expires_at || '');
      const expiresAt = Math.floor((Number.isFinite(parsedExpiry) ? parsedExpiry : now() + 15 * 60000) / 1000);
      const payment = { ...data, key, transactionId: charge.transactionId, copyPaste: charge.copyPaste, status: 'pending', createdAt: now(), expiresAt, checkedAt: 0 };
      store.set(key, payment);
      return payment;
    });
  }
  async function process(key, client) {
    return withKeyLock(`renew-payment:${key}`, async () => {
      let payment = store.get(key);
      if (!payment || ['expired', 'review'].includes(payment.status)) return;
      if (payment.status === 'pending') {
        const interval = payment.expiresAt * 1000 < now() ? 60000 : 15000;
        if (now() - payment.checkedAt < interval) return;
        const result = await gateway.checkPayment(payment.transactionId, { scope: 'renewal' });
        payment = { ...payment, checkedAt: now() };
        if (result.paid) payment.status = 'confirmed';
        else if (result.failed) payment.status = 'expired';
        else if (now() - payment.createdAt > 7 * 86400000) payment.status = 'review';
        store.set(key, payment);
      }
      if (payment.status === 'confirmed') {
        const expiry = await lifecycle.applyRenewal(payment, key);
        const recorded = recordSale({ tipo: 'renovacao', produtoId: payment.appId, produtoNome: payment.appName, plano: payment.planLabel, valor: payment.amount, buyerId: payment.userId, transactionId: payment.transactionId, metodo: 'magnuspay' });
        if (recorded === false) throw new Error("Não foi possível registrar a renovação no extrato; nova tentativa pendente.");
        payment = { ...payment, status: 'applied', newExpiry: expiry, appliedAt: now() };
        store.set(key, payment);
      }
      if (payment.status === 'applied' && !payment.notifiedAt && client && now() - Number(payment.notifyAttemptAt || 0) >= 300000) {
        store.set(`${key}.notifyAttemptAt`, now());
        const user = await client.users.fetch(payment.userId);
        await user.send(`Pagamento confirmado! **${payment.appName}** foi renovada até <t:${payment.newExpiry}:f>. Se estava suspensa, a inicialização será retomada automaticamente.`);
        store.set(`${key}.notifiedAt`, now());
      }
    });
  }
  let running = false;
  async function sweep(client) {
    if (running) return;
    running = true;
    try {
      await mapLimit(rows().filter(p => p.status === 'pending' || p.status === 'confirmed' || (p.status === 'applied' && !p.notifiedAt)), 3, async p => {
        try { await process(p.key, client); } catch (error) { console.warn(`[RENEWAL] ${p.key}: ${error.message}`); }
      });
    } finally { running = false; }
  }
  return { create, process, sweep, get: key => store.get(key) };
}
let service;
function getService() {
  if (!service) {
    const { JsonDatabase } = require('wio.db');
    const { geral } = require('../databases');
    service = createRenewals({ store: new JsonDatabase({ databasePath: './databases/renewal-payments.json' }), gateway: require('./magnuspay'), lifecycle: require('../subscriptionLifecycle').getService(), recordSale: require('../vendas').registrarVenda, enabled: () => geral.get('renewal_magnus_enabled') !== false });
  }
  return service;
}
module.exports = { createRenewals, getService, receiptKey };
