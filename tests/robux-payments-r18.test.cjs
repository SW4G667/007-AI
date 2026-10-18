'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const AdmZip = require('adm-zip');

const source = new AdmZip(path.join(__dirname, '../src/sources/SAFE-BOT-ROBUX.zip'));
const discord = require('discord.js');

class DB {
  constructor(data = {}) { this.data = structuredClone(data); }
  get(key) { return String(key).split('.').reduce((value, part) => value?.[part], this.data); }
  set(key, value) {
    const parts = String(key).split('.');
    let target = this.data;
    for (const part of parts.slice(0, -1)) target = target[part] ||= {};
    target[parts.at(-1)] = value;
  }
  fetchAll() { return Object.entries(this.data).map(([ID, data]) => ({ ID, data })); }
}

function load(file, load) {
  const module = { exports: {} };
  vm.runInNewContext(source.readAsText(file),
    { module, require: load, console, Buffer, Date, setTimeout });
  return module.exports;
}

test('Robux: menu, credenciais e ativação do PIX manual e do IMAP respondem', async () => {
  const configuracao = new DB();
  const perms = new DB({ owner: 'owner' });
  const settings = load('Functions/RobuxPaymentSettings.js', name => {
    if (name === 'discord.js') return discord;
    if (name === 'node:fs') return { existsSync: () => false };
    if (name === '../DataBaseJson') return { configuracao, perms, EmojisHelper: { get: () => '💳' } };
    if (name === '../config.json') return { owner: 'owner' };
    throw Error(name);
  });
  const calls = [];
  const interaction = (customId, values = [], fields = {}) => ({
    customId, values, user: { id: 'owner' }, fields: { getTextInputValue: id => fields[id] ?? '' },
    update: async payload => calls.push(['update', payload]),
    reply: async payload => calls.push(['reply', payload]),
    showModal: async modal => calls.push(['modal', modal.toJSON()]),
  });
  await settings.handlePaymentSettingsInteraction(interaction('formasdepagamentos'), {});
  const menu = calls.at(-1)[1].components[0].toJSON();
  assert.ok(menu.components.some(row => row.components?.[0]?.custom_id === 'formas_pagamento_menu'));
  await settings.handlePaymentSettingsInteraction(interaction('formas_pagamento_menu', ['ConfigurarPagamentoManual']), {});
  assert.equal(calls.at(-1)[0], 'update');
  await settings.handlePaymentSettingsInteraction(interaction('robuxpay:edit:semi'), {});
  assert.equal(calls.at(-1)[0], 'modal');
  await settings.handlePaymentSettingsInteraction(interaction('robuxpay:save:semi', [], { pix: 'pix@example.com', message: 'Envie comprovante' }), {});
  assert.equal(configuracao.get('pagamentos.SemiAutomatico.pix'), 'pix@example.com');
  assert.equal(settings.enabled('semi'), true);
  await settings.handlePaymentSettingsInteraction(interaction('robuxpay:toggle:semi'), {});
  assert.equal(settings.enabled('semi'), false);
  await settings.handlePaymentSettingsInteraction(interaction('robuxpay:save:imap', [], { email: 'seller@example.com', password: 'app-password', host: 'imap.example.com', pix: 'pix-key' }), {});
  assert.equal(settings.enabled('imap'), true);
  assert.equal(configuracao.get('pagamentos.imap.chavepiximap'), 'pix-key');
  const intruder = interaction('robuxpay:toggle:imap'); intruder.user.id = 'buyer';
  await settings.handlePaymentSettingsInteraction(intruder, {});
  assert.equal(calls.at(-1)[0], 'reply');
  assert.equal(settings.enabled('imap'), true);
});

test('Robux: checkout oferece os métodos completos e recusa o certificado Efí ausente', async () => {
  const configuracao = new DB({ pagamentos: {
    MpAPI: 'token-de-teste', mp_enabled: true,
    SemiAutomatico: { pix: 'pix@example.com', status: true },
    secret_id: 'id', secret_token: 'secret', chavepix: 'chave', certificado: 'sem-arquivo', sistema_efi: true,
  } });
  const perms = new DB();
  const settings = load('Functions/RobuxPaymentSettings.js', name => {
    if (name === 'discord.js') return discord;
    if (name === 'node:fs') return { existsSync: () => false };
    if (name === '../DataBaseJson') return { configuracao, perms, EmojisHelper: { get: () => '' } };
    if (name === '../config.json') return { owner: 'owner' };
    throw Error(name);
  });
  assert.equal(settings.enabled('efi'), false);
  const carts = new DB({ buyer: { channelId: 'thread', valorFinal: 5, status: 'checkout' } });
  const databases = new Map([['configuracaorobux.json', new DB()], ['carrinhosrobux.json', carts], ['pagamentosrobux.json', new DB()]]);
  const payments = load('Functions/PagamentoRobux.js', name => {
    if (name === 'discord.js') return discord;
    if (name === '../DataBaseJson') return { configuracao, perms };
    if (name === 'wio.db') return { JsonDatabase: class { constructor({ databasePath }) { return databases.get(path.basename(databasePath)); } } };
    if (name === 'mercadopago' || name === 'axios') return {};
    if (name === '../DataBaseJson/emojis.json') return {};
    if (name === './RobuxAutoDelivery') return { deliveryMethod: () => 'gamepass', isDeliveryRouteAvailable: () => true };
    if (name === './RobuxPaymentSettings') return settings;
    throw Error(name);
  });
  const calls = [];
  const interaction = {
    user: { id: 'buyer' }, channel: { id: 'thread' },
    update: async payload => calls.push(['update', payload]),
    reply: async payload => calls.push(['reply', payload]),
  };
  await payments.irParaPagamentoRobux(interaction, {});
  const menu = calls.at(-1)[1].components[0].toJSON().components[0];
  assert.deepEqual(menu.options.map(option => option.value), ['mp', 'semi']);
  await payments.selecionarPagamentoRobux(interaction, {}, 'efi');
  assert.match(calls.at(-1)[1].content, /desativada|incompleta/);
});

test('Robux: confirmação manual responde antes da entrega e não aprova duas vezes', async () => {
  const configuracao = new DB();
  const perms = new DB({ owner: 'owner' });
  const carts = new DB({ buyer: {
    channelId: 'thread', status: 'aguardando_pagamento_manual', valorFinal: 5, robuxFinal: 100,
    pagamento: { id: 'manual-1', method: 'semiautomatico' },
    robloxUser: { id: 42, name: 'Player', avatar: '' }, gamepassSelecionado: { id: 52, name: 'Gamepass' },
  } });
  const orders = new DB();
  const databases = new Map([['configuracaorobux.json', new DB()], ['carrinhosrobux.json', carts], ['pagamentosrobux.json', new DB()]]);
  const methods = load('Functions/PagamentoRobux.js', name => {
    if (name === 'discord.js') return discord;
    if (name === '../DataBaseJson') return { configuracao, perms };
    if (name === '../config.json') return { owner: 'owner' };
    if (name === 'wio.db') return { JsonDatabase: class { constructor({ databasePath }) { return databases.get(path.basename(databasePath)); } } };
    if (name === 'mercadopago' || name === 'axios') return {};
    if (name === '../DataBaseJson/emojis.json') return {};
    if (name === './RobuxAutoDelivery') return { deliveryMethod: () => 'gamepass' };
    if (name === './VerificarPagamentoRobux') return { pedidosRobux: orders, processAutoDelivery: async () => ({ state: 'manual' }) };
    throw Error(name);
  });
  const calls = [];
  const interaction = () => ({
    user: { id: 'owner', username: 'Staff' }, guild: { name: 'Guild' },
    channel: { id: 'thread', send: async () => { calls.push('send'); return {}; }, setName: async () => {} },
    message: { delete: async () => calls.push('delete') },
    deferReply: async () => calls.push('defer'), editReply: async () => calls.push('edit'),
    reply: async () => calls.push('reply'), memberPermissions: { has: () => false },
  });
  const client = { users: { fetch: async () => ({ send: async () => {} }) } };
  await methods.confirmarPagamentoManualRobux(interaction(), client);
  assert.equal(calls[0], 'defer');
  assert.equal(calls.filter(x => x === 'send').length, 1);
  assert.equal(carts.get('buyer.status'), 'aprovado_manual');
  assert.ok(orders.get('thread'));
  await methods.confirmarPagamentoManualRobux(interaction(), client);
  assert.equal(calls.filter(x => x === 'send').length, 1);
});
