'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycle } = require('../src/functions/subscriptionLifecycle');
const { createRenewals, receiptKey } = require('../src/functions/payments/renewals');
const { checkoutProvider } = require('../src/functions/payments/routing');
const { capacity } = require('../src/functions/deployPolicy');
function db(initial = {}) {
  const data = structuredClone(initial);
  return {
    get(key) { return key.split('.').reduce((o, k) => o?.[k], data); },
    set(key, value) { const parts = key.split('.'); let at = data; for (const k of parts.slice(0, -1)) at = at[k] ||= {}; at[parts.at(-1)] = structuredClone(value); },
    all() { return Object.entries(data).map(([ID, value]) => ({ ID, data: structuredClone(value) })); }
  };
}
function fixture() {
  let clock = 1800000000000;
  let state = 'running';
  let failStart = false;
  const actions = [];
  const infoapps = db({ app: { provider: 'shardcloud', providerSlot: 2, remoteAppId: 'remote', botId: 'bot', healthNonce: 'nonce', owner: 'owner' } });
  const expiracao = db({ app: { expiracao: Math.floor(clock / 1000) - 10, warn_1d: true } });
  const host = { getTokenForSlot: slot => { assert.equal(slot, 2); return { token: 'fake' }; },
    getStatus: async id => { assert.equal(id, 'remote'); return { status: state }; },
    setStatus: async (_, status) => { actions.push(status); if (status === 'run' && failStart) throw new Error('temporarily unavailable'); state = status === 'stop' ? 'stopped' : 'running'; },
    waitForStatus: async (_, opts) => { assert.ok(opts.wanted.includes(state)); }, readFile: async () => '{}' };
  const health = { FILE: 'health', checkHeartbeat: () => false };
  const service = createLifecycle({ infoapps, expiracao, host, health, now: () => clock });
  return { service, infoapps, expiracao, actions, now: () => clock, advance: ms => clock += ms, failStart: x => failStart = x };
}
test('vence: desliga imediatamente e preserva cadastro/arquivos', async () => {
  const f = fixture(); await f.service.reconcile('app');
  assert.deepEqual(f.actions, ['stop']);
  assert.equal(f.expiracao.get('app.appStopped'), true);
  assert.ok(f.infoapps.get('app'));
  f.advance(10 * 86400000); await f.service.reconcile('app');
  assert.deepEqual(f.actions, ['stop']);
});
test('renovação tardia soma a partir de agora, é idempotente e religa', async () => {
  const f = fixture(); await f.service.reconcile('app');
  const payment = { appId: 'app', amount: 5, days: 30, planType: 'mensal' };
  const expiry = await f.service.applyRenewal(payment, 'receipt1');
  assert.equal(expiry, Math.floor(f.now() / 1000) + 30 * 86400);
  assert.equal(await f.service.applyRenewal(payment, 'receipt1'), expiry);
  await f.service.reconcile('app');
  assert.deepEqual(f.actions, ['stop', 'run']);
  assert.equal(f.expiracao.get('app.warn_1d'), false);
  assert.equal(f.infoapps.get('app.runtimeState'), 'starting');
});
test('falha temporária ao religar não perde pagamento; reconciliação repete', async () => {
  const f = fixture(); await f.service.reconcile('app');
  await f.service.applyRenewal({ appId: 'app', amount: 5, days: 1 }, 'receipt');
  f.failStart(true); await assert.rejects(f.service.reconcile('app'));
  assert.equal(f.expiracao.get('app.resumePending'), true);
  f.failStart(false); await f.service.reconcile('app');
  assert.equal(f.expiracao.get('app.resumePending'), false);
});
test('duas renovações simultâneas somam planos sem duplicar o mesmo recibo', async () => {
  const f = fixture();
  const payment = { appId: 'app', amount: 5, days: 1 };
  await Promise.all([f.service.applyRenewal(payment, 'one'), f.service.applyRenewal(payment, 'two'), f.service.applyRenewal(payment, 'one')]);
  assert.equal(f.expiracao.get('app.expiracao'), Math.floor(f.now() / 1000) + 2 * 86400);
});
test('cobrança Magnus da DM persiste, reutiliza QR e confirma após restart', async () => {
  const f = fixture(); const store = db(); let created = 0; const sales = [];
  const gateway = { isConfigured: scope => scope === 'renewal', createPayment: async opts => { assert.equal(opts.scope, 'renewal'); created++; return { transactionId: 'tx1', copyPaste: 'payload' }; }, checkPayment: async (_, opts) => { assert.equal(opts.scope, 'renewal'); return { paid: true }; } };
  const dependencies = { store, gateway, lifecycle: f.service, recordSale: value => sales.push(value), now: f.now };
  let renewals = createRenewals(dependencies);
  const request = { appId: 'app', appName: 'Bot', userId: 'owner', amount: 5, days: 30 };
  const a = await renewals.create(request); const b = await renewals.create(request);
  assert.equal(a.key, b.key); assert.equal(created, 1);
  renewals = createRenewals(dependencies);
  f.advance(20000); await renewals.sweep(); await renewals.sweep();
  assert.equal(store.get(`${receiptKey('tx1')}.status`), 'applied');
  assert.equal(sales.length, 1);
  assert.equal(f.expiracao.get('app.resumePending'), true);
});
test('API de renovação falha sem trocar para PIX manual', async () => {
  const f = fixture();
  const service = createRenewals({ store: db(), lifecycle: f.service, gateway: { isConfigured: () => true, createPayment: async () => { throw Error('outage'); } }, recordSale: () => {} });
  await assert.rejects(service.create({ appId: 'app', userId: 'owner', amount: 5, days: 1 }), /outage/);
});
test('seleção do checkout não depende da presença de Magnus', () => {
  assert.equal(checkoutProvider(db({ pay_magnus_enabled: true })), 'manual');
  assert.equal(checkoutProvider(db({ pay_imap_enabled: true, pay_magnus_enabled: true })), 'imap');
  assert.equal(checkoutProvider(db({ checkout_provider: 'wyvpay' })), 'wyvpay');
});
test('capacidade conta RAM, bots e recusa RAM desconhecida se há teto', () => {
  assert.equal(capacity(1, [{ ram: 350 }], 350, { ramMb: 700, maxApps: 2 }).ok, true);
  assert.equal(capacity(1, [{ ram: 350 }], 512, { ramMb: 700 }).ok, false);
  assert.equal(capacity(1, [{ ram: 350 }], 350, { maxApps: 1 }).ok, false);
  assert.equal(capacity(1, [{}], 350, { ramMb: 700 }).ok, false);
});
test('inicialização lenta aguarda heartbeat e nunca confirma online sem identidade/nonce', async () => {
  const health = require('../src/functions/botHealth');
  let reads = 0;
  const result = await health.waitForHeartbeat(async () => {
    reads++;
    if (reads < 3) return '';
    return JSON.stringify({ botId: 'bot', nonce: 'right', at: Date.now() });
  }, 'bot', { after: Date.now() - 1000, nonce: 'right', intervalMs: 2, timeoutMs: 100, stateCheck: async () => 'running' });
  assert.equal(result.ok, true); assert.ok(reads >= 3);
  await assert.rejects(health.waitForHeartbeat(async () => JSON.stringify({ botId: 'other', nonce: 'wrong', at: Date.now() }), 'bot', { nonce: 'right', timeoutMs: 6, intervalMs: 1 }), error => error.code === 'DISCORD_READY_TIMEOUT');
});
test('controle de concorrência limita tarefas de vários bots', async () => {
  const { mapLimit } = require('../src/functions/asyncLocks');
  let active = 0, maximum = 0, completed = 0;
  await mapLimit(Array.from({ length: 25 }, (_, i) => i), 3, async () => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--; completed++;
  });
  assert.equal(completed, 25); assert.equal(maximum, 3);
});
