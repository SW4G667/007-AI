'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const AdmZip = require('adm-zip');

class DB {
  constructor(seed = {}) { this.data = structuredClone(seed); }
  get(key) { return String(key).split('.').reduce((value, part) => value?.[part], this.data); }
  set(key, value) {
    if (value === '' || value == null) throw Error('Unapproved value');
    const parts = String(key).split('.');
    let target = this.data;
    for (const part of parts.slice(0, -1)) target = target[part] ||= {};
    target[parts.at(-1)] = value;
    return value;
  }
  has(key) { return this.get(key) !== undefined; }
  delete(key) { const parts = key.split('.'); const parent = parts.slice(0, -1).reduce((v, p) => v?.[p], this.data); if (parent) delete parent[parts.at(-1)]; }
  all() { return Object.entries(this.data).map(([ID, data]) => ({ ID, data })); }
}

test('sincronização atualiza os módulos dos dois bots hospedados e reinicia apenas bots ativos', async () => {
  const geral = new DB({ bot_bio_sales: 'Bio Vendas', bot_bio_robux: 'Bio Robux', bot_banner_sales: '', bot_banner_robux: '' });
  const infoapps = new DB({
    robuxApp: { idproduto: 'safe-robux', provedor: 'shardcloud', token: 'fake-token', nome: 'Meu Robux', healthNonce: 'nonce-r' },
    salesApp: { idproduto: 'safe-vendas', provedor: 'shardcloud', token: 'fake-token', nome: 'Minha Loja', serverId: '123456789012345678', healthNonce: 'nonce-s' },
  });
  const produto = new DB();
  const expiracao = new DB({ robuxApp: { expiracao: 9999999999 }, salesApp: { expiracao: 9999999999 } });
  const written = [];
  const restarts = [];
  const host = {
    getTokenForSlot: () => ({ token: 'fake-host-key' }),
    readFile: async (id, name) => written.filter(row => row.id === id && row.name === name).at(-1)?.content || (name === 'manager_runtime.json' ? '{}' : null),
    writeFile: async (id, name, content) => { written.push({ id, name, content }); },
    syncCodeArchive: async (id, payload, options) => { require('../src/functions/codeTransfer').build(payload, options.language); for (const file of payload) written.push({ id, name: file.name, content: file.data.toString('utf8') }); return { changed: payload.length, files: payload.map(file => file.name) }; },
    getStatus: async () => ({ status: 'running' }),
    setStatus: async (id, action) => { restarts.push({ id, action }); },
  };
  const axios = { create: () => ({ request: async ({ method, url }) => {
    if (method === 'get') return { status: 200, data: url.endsWith('users/@me') ? { username: 'Antigo' } : { description: 'Antiga' } };
    return { status: 200, data: {} };
  } }) };
  const module = { exports: {} };
  const load = (name) => {
    if (name === 'axios') return axios;
    if (name === 'fs' || name === 'os' || name === 'path' || name === 'crypto' || name === 'adm-zip') return require(name);
    if (name.includes('databases')) return { geral, infoapps, produto, expiracao };
    if (name.includes('shardcloud')) return host;
    if (name.includes('sftpTransport')) return { isConfigured: () => false, dependencyAvailable: () => false };
    if (name.includes('pterodactyl')) return { PROVIDERS: ['enzonic'], slotBy: () => null };
    if (name.includes('sharedPteroApps')) return { appDir: id => `/valtrex-apps/${id}` };
    if (name.includes('asyncLocks')) return require('../src/functions/asyncLocks');
    if (name.includes('cloudAccess')) return { resolveCloudEnabled: (info, globalEnabled) => typeof info.cloudEnabled === 'boolean' ? info.cloudEnabled : globalEnabled };
    if (name.includes('botHealth')) return require('../src/functions/botHealth');
    throw Error(name);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/functions/managedProfiles.js'), 'utf8'),
    { module, require: load, process, console, Buffer, setTimeout });
  const result = await module.exports.syncManagedProfiles();
  assert.equal(result.total, 2);
  assert.equal(result.updated, 2);
  assert.equal(result.failed, 0);
  assert.equal(result.needsRestart, 0);
  assert.deepEqual(restarts.map(row => row.id).sort(), ['robuxApp', 'salesApp']);
  assert.ok(restarts.every(row => row.action === 'restart'));
  for (const name of ['index.js', 'res.js', 'Functions/PainelRobux.js', 'FunctionEmojis/EmojisFunction.js',
    'DataBaseJson/index.js', 'bot.py', 'commands/admin/painel/interaction.py', 'functions/display_mode.py',
    'core/change_bio.py', 'commands/admin/auto_setup.py', 'functions/ai_api.py', 'events/on_ready.py',
    'functions/emojis/__init__.py', 'functions/emojis/upload.py', 'commands/admin/sistemaai.py',
    'functions/payments/lofypay.py', 'modules/settings/payments/cog.py',
    'modules/loja/cart/checkout.py', 'modules/loja/cart/buy_modal.py']) {
    assert.ok(written.some(row => row.name === name), `${name} não foi aplicado`);
  }
  assert.ok(!written.some(row => /^config\.json$|^DataBaseJson\/.*\.json$/.test(row.name)), 'dados do cliente seriam substituídos');
  assert.match(written.find(row => row.name === 'index.js').content, /VALTREX_HEALTH_V3/);
  assert.match(written.find(row => row.name === 'bot.py').content, /VALTREX_HEALTH_V3/);
  assert.equal(JSON.parse(written.find(row => row.id === 'robuxApp' && row.name === 'manager_runtime.json').content).bot_name, 'Meu Robux');
  assert.equal(JSON.parse(written.find(row => row.id === 'salesApp' && row.name === 'manager_runtime.json').content).server_id, '123456789012345678');
  infoapps.set('salesApp.nome', 'Nova Loja');
  const renamed = await module.exports.syncManagedProfile('salesApp');
  assert.equal(renamed.nameApplied, true);
  assert.equal(JSON.parse(written.filter(row => row.id === 'salesApp' && row.name === 'manager_runtime.json').at(-1).content).bot_name, 'Nova Loja');
});

test('duração do teste, criação de plano e publicação do painel público respondem sem erro', async () => {
  const geral = new DB({ trial_hours: 24, trial_max_hours: 168, plan_channel_robux: 'channel1', plan_channel_sales: 'channel1' });
  const produto = new DB({
    'valtrex-buxx': { titulo: 'Robux', mensal: 5, valor: 5, profileKey: 'robux' },
    'valtrex-sallers': { titulo: 'Vendas', mensal: 10, valor: 10, profileKey: 'sales' },
  });
  const empty = new DB();
  const module = { exports: {} };
  const load = (name) => {
    if (name === 'discord.js') return require('discord.js');
    if (name.includes('databases')) return { geral, produto, infoapps: empty, perms: empty, carrinhos: empty, expiracao: empty };
    if (name.includes('emojis')) return { getEmoji: () => '✅' };
    if (name.includes('publicPanelIdentity')) return require('../src/functions/publicPanelIdentity.js');
    if (name.includes('adminAuth')) return { isAdminUser: () => true };
    if (name.includes('secrets')) return { get: () => '', set: () => {}, configured: () => false };
    if (name.includes('keySystem')) return { getProductPlans: () => ({}) };
    if (name.includes('shardcloud')) return { getTokenSlots: () => [] };
    if (name.includes('managedProfiles')) return { syncManagedProfiles: async () => ({ total: 0, updated: 0, failed: 0 }) };
    if (name.includes('infraStats')) return { snapshot: () => ({ bots: 0, online: 0, starting: 0, expired: 0, servers: 0 }), refresh: async () => ({}) };
    if (name.includes('cloudAccess')) return { resolveCloudEnabled: () => false };
    if (name.includes('asyncLocks')) return { withKeyLock: async (_key, fn) => fn() };
    if (name.includes('/routing')) return require('../src/functions/payments/routing');
    if (name.includes('/magnuspay')) return { isConfigured: () => false };
    throw Error(name);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/slashCommands/panel.js'), 'utf8'),
    { module, require: load, process, console, Buffer });
  let modal;
  let publicPayload;
  let editCount = 0;
  const publishedMessage = { id: 'published1', author: { id: 'manager' }, edit: async payload => { publicPayload = payload; editCount += 1; return publishedMessage; } };
  const channel = { client: { user: { id: 'manager' } }, isTextBased: () => true, messages: { fetch: async () => geral.get('plan_message_robux') ? publishedMessage : null },
    send: async payload => { publicPayload = payload; return publishedMessage; } };
  const interact = (customId, values = [], fields = {}) => ({
    customId, values, fields: { getTextInputValue: name => fields[name] ?? '' }, user: { id: 'owner' },
    guild: { channels: { fetch: async () => channel } },
    isButton: () => !customId.startsWith('panel_modal_') && !values.length,
    isAnySelectMenu: () => !!values.length,
    isStringSelectMenu: () => !!values.length,
    isChannelSelectMenu: () => false, isRoleSelectMenu: () => false,
    isModalSubmit: () => customId.startsWith('panel_modal_'),
    showModal: async value => { modal = value.toJSON(); },
    update: async () => {}, reply: async () => {}, editReply: async () => {},
  });
  const handle = module.exports.handlePanelInteractions;
  await handle(interact('panel_test_duration'));
  assert.equal(modal.custom_id, 'panel_modal_test_duration');
  await handle(interact('panel_modal_test_duration', [], { hours: '48', max_hours: '168' }));
  assert.equal(geral.get('trial_hours'), 48);
  await handle(interact('panel_plan_product', ['valtrex-buxx']));
  await handle(interact('panel_modal_plan_extra_create', [], { nome: '35 dias', dias: '35', valor: '7,50' }));
  assert.equal(produto.get('valtrex-buxx.planosExtras')[0].valor, 7.5);
  await handle(interact('panel_plan_extra_edit_select', ['0']));
  assert.equal(modal.custom_id, 'panel_modal_plan_extra_edit');
  await handle(interact('panel_modal_plan_extra_edit', [], { nome: '45 dias', dias: '45', valor: '9,00' }));
  assert.equal(produto.get('valtrex-buxx.planosExtras')[0].dias, 45);
  await handle(interact('panel_plan_extra_delete_select', ['0']));
  assert.equal(produto.get('valtrex-buxx.planosExtras').length, 0);
  await handle(interact('panel_modal_plan_extra_create', [], { nome: '35 dias', dias: '35', valor: '7,50' }));
  await handle(interact('panel_plan_public_config'));
  assert.equal(modal.custom_id, 'panel_modal_plan_robux_appearance');
  await handle(interact('panel_modal_plan_robux_appearance', [], {
    banner: 'https://example.test/robux.png', extra_banner: 'https://example.test/robux-2.png',
    placeholder: 'Quero Robux',
  }));
  await handle(interact('panel_publish_bots'));
  const json = publicPayload.components.map(component => component.toJSON());
  assert.equal(json[0].type, 12, 'banner deve ficar fora de um container');
  assert.equal(json[0].items.length, 1, 'a vitrine deve mostrar só uma imagem');
  assert.equal(json[1].type, 1, 'select de planos ausente');
  const walk = c => [c,...(c.components || []).flatMap(walk)];
  assert.ok(walk(json[1]).some(c => c.type === 3 && c.options.some(option => option.value === 'mensal')));
  assert.ok(walk(json[2]).some(c => c.custom_id === 'planinfo:valtrex-buxx'));
  assert.equal(walk(json[2]).filter(c => c.type === 2).length, 2);
  assert.equal(json.length, 3, 'imagem, select e botões devem existir');
  await handle(interact('panel_modal_plan_extra_create', [], { nome: '60 dias', dias: '60', valor: '12,00' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editCount, 1, 'o painel público não recebeu o novo plano');
  assert.deepEqual(Array.from(publicPayload.embeds || []), [], 'embeds da mensagem antiga precisam ser removidos');
  assert.equal(publicPayload.content, null, 'texto da mensagem antiga precisa ser removido');
  await handle(interact('panel_plan_product', ['valtrex-sallers']));
  await handle(interact('panel_plan_public_config'));
  assert.equal(modal.custom_id, 'panel_modal_plan_public_config');
  await handle(interact('panel_modal_plan_public_config', [], { banner: 'https://example.test/sales.png', placeholder: 'Escolha seu plano' }));
  await handle(interact('panel_publish_bots'));
  const salesJson = publicPayload.components.map(component => component.toJSON());
  assert.equal(salesJson[1].type, 1, 'select de planos de vendas ausente');
  assert.equal(salesJson[0].items.length, 1, 'banner de Robux vazou para vendas');
  assert.equal(salesJson.length, 3, 'imagem, select e botões de vendas devem existir');
  assert.ok(walk(salesJson[1]).some(c=>c.type===3&&c.options.some(option=>option.value==='mensal')));
  assert.equal(produto.get('valtrex-buxx.planPublicPlaceholder'), 'Quero Robux');
  assert.equal(await module.exports.refreshPublishedPlanPanels({ channels: { fetch: async () => channel } }), 2);
  publishedMessage.edit = async () => { throw Object.assign(Error('a mensagem antiga não aceita Components V2'), { code: 50035 }); };
  let replacements = 0;
  channel.send = async payload => { replacements += 1; publicPayload = payload; return { id: `replacement${replacements}` }; };
  assert.equal(await module.exports.refreshPublishedPlanPanels({ channels: { fetch: async () => channel } }), 2);
  assert.equal(replacements, 2, 'mensagens antigas devem ser republicadas quando a edição falha');
  assert.equal(geral.get('plan_message_sales'), 'replacement1');
  assert.equal(geral.get('plan_message_robux'), 'replacement2');
});

test('modelos distribuídos não levam bancos/credenciais de outra instalação nem apagam emojis', () => {
  const source = path.join(__dirname, '../src/sources');
  const sales = new AdmZip(path.join(source, 'SAFE-BOT-VENDAS-NORMAL.zip'));
  const robux = new AdmZip(path.join(source, 'SAFE-BOT-ROBUX.zip'));
  const salesJson = name => JSON.parse(sales.readAsText(name));
  assert.equal(sales.getEntry('database/system_data.sqlite3'), null);
  assert.deepEqual(salesJson('database/loja/estoque.json'), {});
  assert.equal(salesJson('configs/config_mongo.json').mongoURL, '');
  assert.equal(salesJson('configs/config_websocket.json').websocket_cloud.jwt_secret, '');
  assert.equal(salesJson('configs/config_websocket.json').websocket_cloud.auto_start, false);
  assert.equal(salesJson('database/emojis/emojis_data.json').lastToken, '');
  assert.deepEqual(salesJson('database/automations/disparador_dm.json'), {});
  assert.deepEqual(salesJson('database/extensions/pending_payments.json'), {});
  assert.doesNotMatch(sales.readAsText('functions/emoji.py'), /\.sync_all\(/);
  assert.match(sales.readAsText('bot.py'), /Thread\(target=_sync_emojis_background/);
  assert.match(sales.readAsText('bot.py'), /init_priority_on_startup\(token, id/);
  assert.match(sales.readAsText('bot.py'), /init_on_startup\(token, id\)/);
  assert.deepEqual(JSON.parse(robux.readAsText('DataBaseJson/emojis.json')), {});
});
