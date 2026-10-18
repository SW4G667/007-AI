"use strict";
const { withKeyLock, mapLimit } = require('./asyncLocks');

function createLifecycle({ infoapps, expiracao, host, health, now = Date.now }) {
  function isManaged(id) {
    const info = infoapps.get(id) || {};
    return ['shardcloud', 'enzonic', 'heaven', 'xsystem', 'monkey'].includes(String(info.provedor || info.provider || '').toLowerCase());
  }
  function credentials(id) {
    const info = infoapps.get(id) || {};
    const provider = String(info.provedor || info.provider || '').toLowerCase();
    if (provider !== 'shardcloud') {
      const slot = require('./pterodactyl').slotBy(provider, info.providerSlot || 1);
      if (!slot) throw new Error('Servidor de hospedagem indisponível.');
      return { info, provider, slot, remoteId: id };
    }
    const auth = host.getTokenForSlot(info.shardSlot || info.providerSlot || 1);
    if (!auth?.token) throw new Error('Credencial de hospedagem indisponível.');
    return { info, provider, auth, remoteId: info.remoteAppId || info.shardcloudAppId || id };
  }
  async function getState(target) {
    if (target.provider !== 'shardcloud') return require('./sharedPteroApps').status(target.slot, target.remoteId);
    return host.getStatus(target.remoteId, target.auth);
  }
  async function setState(target, action) {
    if (target.provider !== 'shardcloud') {
      return require('./sharedPteroApps').action(target.slot, target.remoteId, action === 'run' ? 'start' : action, target.info.hostEntrypoint || target.info.entrypoint);
    }
    return host.setStatus(target.remoteId, action, target.auth);
  }
  async function readHealth(target) {
    if (target.provider !== 'shardcloud') return require('./sharedPteroApps').readAppFile(target.slot, target.remoteId, health.FILE);
    return host.readFile(target.remoteId, health.FILE, target.auth);
  }
  async function discordPresenceConfirms(client, botId) {
    if (!client || !botId) return false;
    for (const guild of client.guilds?.cache?.values?.() || []) {
      let member = guild.members?.cache?.get?.(String(botId)) || null;
      if (!member && guild.members?.fetch) member = await guild.members.fetch(String(botId)).catch(() => null);
      const status = String(member?.presence?.status || "offline").toLowerCase();
      if (["online", "idle", "dnd"].includes(status)) return true;
    }
    return false;
  }
  async function reconcile(id, client) {
    return withKeyLock(`app:${id}`, async () => {
      if (!isManaged(id)) return;
      const managedInfo = infoapps.get(id) || {};
      // Suspensão manual é diferente de vencimento: nenhum watchdog,
      // renovação ou restart automático pode iniciar o processo enquanto o
      // administrador não reativar explicitamente a aplicação.
      if (managedInfo.suspended === true || String(managedInfo.runtimeState || '').toLowerCase() === 'suspended') {
        if (managedInfo.runtimeState !== 'suspended') {
          infoapps.set(id, { ...managedInfo, runtimeState: 'suspended', runtimeStateAt: now() });
        }
        return;
      }
      const record = expiracao.get(id);
      if (!record?.expiracao) return;
      const target = credentials(id);
      const { info } = target;
      const expired = Number(record.expiracao) <= Math.floor(now() / 1000);
      if (expired) {
        const status = await getState(target);
        if (!['stopped', 'offline'].includes(String(status.status || status.state || '').toLowerCase())) {
          await setState(target, 'stop');
          if (target.provider === 'shardcloud') await host.waitForStatus(target.remoteId, { ...target.auth, wanted: ['stopped'], timeoutMs: 15000, intervalMs: 2000 });
        }
        expiracao.set(id, { ...record, status: 'expired_recoverable', appStopped: true, suspendedByExpiry: true, recoverable: true, resumePending: false });
        infoapps.set(id, { ...info, runtimeState: 'offline', runtimeStateAt: now() });
        if (!record.suspensionNotified && client && now() - Number(record.suspensionNoticeAttemptAt || 0) >= 300000) {
          expiracao.set(`${id}.suspensionNoticeAttemptAt`, now());
          const owner = info.cliente || info.owner || record.owner;
          const user = await client.users.fetch(owner);
          await user.send({ content: `Sua aplicação **${info.nome || id}** venceu e foi desligada. Os arquivos foram preservados. Ela será religada após a confirmação do pagamento.`, components: [{ type: 1, components: [{ type: 2, style: 3, label: 'Renovar por Pix', custom_id: `renew_plan_${id}` }] }] });
          expiracao.set(`${id}.suspensionNotified`, true);
        }
        return;
      }
      if (record.resumePending || record.suspendedByExpiry || record.appStopped) {
        const status = await getState(target);
        if (String(status.status || status.state || '').toLowerCase() !== 'running') await setState(target, 'run');
        if (target.provider === 'shardcloud') await host.waitForStatus(target.remoteId, { ...target.auth, wanted: ['running'], timeoutMs: 15000, intervalMs: 2000 });
        expiracao.set(id, { ...record, status: 'active', appStopped: false, suspendedByExpiry: false, resumePending: false });
        infoapps.set(id, { ...info, startupPending: true, startupPendingAt: now(), startupNoticeAt: 0, runtimeState: 'starting' });
      }
      const fresh = infoapps.get(id) || {};
      if (fresh.startupPending) {
        const raw = await readHealth(target).catch(() => null);
        const heartbeatOk = health.checkHeartbeat(raw, fresh.botId, { after: fresh.startupPendingAt - 15000, nonce: fresh.healthNonce || fresh.readyNonce || null });
        const presenceOk = heartbeatOk ? false : await discordPresenceConfirms(client, fresh.botId);
        if (heartbeatOk || presenceOk) {
          infoapps.set(id, { ...fresh, startupPending: false, startupNoticeAt: 0, runtimeState: 'online', lastReadyAt: now(), runtimeStateAt: now(), runtimeError: '' });
          if (client) {
            const user = await client.users.fetch(fresh.cliente || fresh.owner).catch(() => null);
            await user?.send(`Sua aplicação **${fresh.nome || id}** conectou ao Discord e está online.`).catch(() => {});
          }
        } else if (!fresh.startupNoticeAt && now() - Number(fresh.startupPendingAt) > 2 * 60 * 1000) {
          // Ausência do arquivo heartbeat não significa que o bot caiu: versões
          // antigas podem estar online sem o agente de saúde. Antes de alertar o
          // cliente, conferimos o processo do provedor. Se estiver rodando,
          // mantemos o estado como "aguardando confirmação" sem enviar um falso erro.
          const providerState = await getState(target).catch(() => null);
          const providerStatus = String(providerState?.status || providerState?.state || providerState || '').toLowerCase();
          if (['running', 'online', 'started', 'starting'].includes(providerStatus)) {
            infoapps.set(id, { ...fresh, startupPending: false, startupNoticeAt: now(), runtimeState: 'running_unconfirmed', runtimeStateAt: now(), runtimeError: '' });
            console.warn(`[SUBSCRIPTION] ${id}: processo em execução, mas heartbeat ainda não foi confirmado; aviso de falha ao cliente suprimido.`);
          } else {
            infoapps.set(`${id}.startupNoticeAt`, now());
            infoapps.set(`${id}.runtimeState`, 'unconfirmed');
            // Só avisa quando o próprio provedor não confirma execução. Isso evita
            // a DM falsa vista quando o bot estava funcionando normalmente.
            if (client && providerState) {
              const user = await client.users.fetch(fresh.cliente || fresh.owner).catch(() => null);
              await user?.send(`Não foi possível confirmar a inicialização da aplicação **${fresh.nome || id}**. O processo também não aparece como ativo no provedor; o suporte pode consultar os logs.`).catch(() => {});
            }
          }
        }
      }
    });
  }
  async function applyRenewal(payment, receiptId) {
    return withKeyLock(`app:${payment.appId}`, async () => {
      if (!isManaged(payment.appId)) throw new Error('Renovação automática disponível para as aplicações da infraestrutura atual.');
      const record = expiracao.get(payment.appId);
      if (!record) throw new Error('Aplicação sem registro de validade.');
      const receipts = record.renewalReceipts || {};
      if (receipts[receiptId]) return receipts[receiptId];
      if (!(payment.days > 0) || !(payment.amount > 0)) throw new Error('Plano inválido.');
      const expiry = Math.max(Number(record.expiracao) || 0, Math.floor(now() / 1000)) + payment.days * 86400;
      const next = { ...record, expiracao: expiry, planType: payment.planType, status: 'active', recoverable: false,
        resumePending: true, suspensionNotified: false, graceUntil: 0, recoveryUntil: 0, expiredProcessedAt: 0,
        renewalReceipts: { ...receipts, [receiptId]: expiry }, dias: new Date(expiry * 1000).toLocaleDateString('pt-BR') };
      for (const key of Object.keys(next)) if (/^(warn_|avisado)/.test(key)) next[key] = false;
      // Validade e recibo são persistidos juntos; uma confirmação repetida não soma dias.
      expiracao.set(payment.appId, next);
      return expiry;
    });
  }
  let running = false;
  const attempted = new Map();
  async function sweep(client) {
    if (running) return;
    running = true;
    try {
      const ids = infoapps.all().map(row => row.ID || row.id).filter(isManaged);
      await mapLimit(ids, 1, async id => {
        const app = infoapps.get(id) || {};
        const remoteId = String(app.remoteAppId || app.shardcloudAppId || id);
        if (now() < Number(attempted.get(id) || 0)) return;
        if (app.runtimeState === 'host_missing' && app.providerMissingRemoteId === remoteId && now() - Number(app.providerMissingAt || 0) < 21600000) return;
        const expiry = expiracao.get(id) || {};
        if (expiry.appStopped && !expiry.resumePending && !app.startupPending && Number(expiry.expiracao) <= Math.floor(now()/1000) && now()-Number(app.runtimeStateAt || 0) < 21600000) return;
        if (String(app.provedor || app.provider) === 'shardcloud') {
          const auth = host.getTokenForSlot(app.shardSlot || app.providerSlot || 1);
          if (auth?.token && host.cooldownInfo?.(auth.token)) return;
        }
        attempted.set(id, now()+60000);
        try { await reconcile(id, client); }
        catch (error) {
          if (error.status === 404 || error.code === 'SHARDCLOUD_HTTP_404') {
            infoapps.set(`${id}.runtimeState`, 'host_missing');
            infoapps.set(`${id}.providerMissingAt`, now());
            infoapps.set(`${id}.providerMissingRemoteId`, remoteId);
            attempted.set(id, now()+21600000);
          } else if ([401,403].includes(Number(error.status))) attempted.set(id, now()+3600000);
          console.warn(`[SUBSCRIPTION] ${id}: ${error.code || error.message}`);
        }
      });
    } finally { running = false; }
  }
  return { isManaged, reconcile, applyRenewal, sweep };
}
let service;
function getService() {
  if (!service) service = createLifecycle({ ...require('./databases'), host: require('./shardcloud'), health: require('./botHealth') });
  return service;
}
module.exports = { createLifecycle, getService };
