'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const AdmZip = require('adm-zip');
const discord = require('discord.js');
const crypto = require('node:crypto');
const shardcloud = require('../src/functions/shardcloud.js');

const source = new AdmZip(path.join(__dirname, '../src/sources/SAFE-BOT-ROBUX.zip'));

function load(file, dependencies) {
  const module = { exports: {} };
  vm.runInNewContext(source.readAsText(file), { module, require: dependencies, Buffer, Date, console, setTimeout });
  return module.exports;
}

test('ShardCloud envia caminho absoluto e recusa traversal', () => {
  assert.equal(shardcloud.apiFilePath('config.json'), '/config.json');
  assert.equal(shardcloud.apiFilePath('/database/settings.json'), '/database/settings.json');
  assert.throws(() => shardcloud.apiFilePath('../private'), /inválido/);
});

test('Components V2 substitui ID de emoji que pertence a outro bot', () => {
  const mod = load('res.js', name => {
    if (name === '@magicyan/discord') return { isAttachment: () => false, withProperties: (base, methods) => ({ ...base, ...methods }) };
    if (name === 'discord.js') return discord;
    if (name === './DataBaseJson') return { isVerifiedEmojiId: () => false };
    throw Error(name);
  });
  const payload = mod.res.main({ type: 1, components: [{ type: 2, style: 2, label: 'Configurar', custom_id: 'config', emoji: { id: '1178163524443316285' } }] }).with();
  const button = payload.components[0].toJSON().components[0].components[0];
  assert.equal(button.emoji, undefined);
});

test('mensagem pública do Robux aceita capa e botões personalizados sem flag privada', () => {
  const custom = { titulo: 'Minha loja', background: 'https://example.com/bg.png', banner: 'https://example.com/banner.png',
    buyLabel: 'Comprar agora', buyEmoji: '🪙', calcLabel: 'Simular', calcEmoji: '🧮' };
  const databases = {
    configuracaorobux: { get: () => null },
    mensagemrobux: { get: key => key === 'mensagemCustom' ? custom : null },
  };
  const mod = load('Functions/PainelRobux.js', name => {
    if (name === 'discord.js') return discord;
    if (name === '../DataBaseJson') return { EmojisHelper: { get: () => '💎' }, isVerifiedEmojiId: () => false };
    if (name === '../res') return load('res.js', n => n === 'discord.js' ? discord : n === './DataBaseJson' ? { isVerifiedEmojiId: () => false } : n === '@magicyan/discord' ? { isAttachment: () => false, withProperties: (base, methods) => ({ ...base, ...methods }) } : (() => { throw Error(n); })());
    if (name === 'wio.db') return { JsonDatabase: class { constructor({ databasePath }) { return databases[path.basename(databasePath, '.json')]; } } };
    if (name === 'fs') return {};
    if (name === './RobuxImages') return { mediaAttachment: () => null, storedImage: () => null };
    throw Error(name);
  });
  const publicMessage = mod.purchaseMessage();
  assert.equal(publicMessage.flags.includes(64), false);
  const rendered = publicMessage.components[0].toJSON().components;
  assert.equal(rendered.find(c => c.type === 12).items.length, 2);
  const buttons = rendered.find(c => c.type === 1).components;
  assert.equal(buttons.map(b => b.label).join('|'), 'Comprar agora|Simular');
  assert.equal(buttons[0].emoji.name, '🪙');
  assert.equal(mod.purchaseMessage(true).flags.includes(64), true);
});

test('mensagem de compra personalizada serializa como Container V2 válido', () => {
  const resModule = load('res.js', name => {
    if (name === '@magicyan/discord') return { isAttachment: () => false, withProperties: (base, methods) => ({ ...base, ...methods }) };
    if (name === 'discord.js') return discord;
    if (name === './DataBaseJson') return { isVerifiedEmojiId: () => false };
    throw Error(name);
  });
  const databases = { configuracaorobux: { get: () => null }, mensagemrobux: { get: key => key === 'mensagemCustom' ? {
    titulo: 'Loja de Robux', descricao: 'Compre aqui', orientacoes: 'Confira a conta', rodape: 'Obrigado',
    banner: 'https://example.com/banner.png', background: 'https://example.com/bg.png', buyLabel: 'Comprar', calcLabel: 'Calcular',
  } : null } };
  const mod = load('Functions/PainelRobux.js', name => {
    if (name === 'discord.js') return discord;
    if (name === '../DataBaseJson') return { EmojisHelper: { get: () => '💎' }, isVerifiedEmojiId: () => false };
    if (name === '../res') return resModule;
    if (name === 'wio.db') return { JsonDatabase: class { constructor({ databasePath }) { return databases[path.basename(databasePath, '.json')]; } } };
    if (name === 'fs') return {};
    if (name === './RobuxImages') return { mediaAttachment: () => null, storedImage: () => null };
    throw Error(name);
  });
  const payload = mod.purchaseMessage();
  assert.equal(payload.flags.includes(64), false);
  const container = payload.components[0].toJSON();
  assert.equal(container.type, 17);
  assert.equal(container.components.find(c => c.type === 12).items.length, 2);
  assert.equal(container.components.find(c => c.type === 1).components.length, 2);
});

test('Roblox: valida Game Pass, cifra cookie e nunca duplica compra incerta', async () => {
  const files = new Map();
  const fs = {
    mkdirSync() {}, chmodSync() {},
    existsSync: file => files.has(file),
    writeFileSync: (file, data) => files.set(file, data),
    readFileSync: file => files.get(file),
  };
  const settings = new Map([['config.delivery.mode', 'auto']]);
  let postCount = 0;
  let price = 500;
  const axios = {
    get: async url => url.includes('/authenticated')
      ? { data: { id: 100, name: 'seller' } }
      : { data: { ProductId: 987, PriceInRobux: price, Creator: { Id: 123 }, AssetId: 456, AssetTypeId: 34, IsForSale: true } },
    post: async () => (++postCount % 2 === 1)
      ? { status: 403, headers: { 'x-csrf-token': 'csrf' } }
      : { status: 200, data: { purchased: true } },
  };
  const mod = load('Functions/RobuxAutoDelivery.js', name => {
    if (name === 'node:crypto') return crypto;
    if (name === 'node:fs') return fs;
    if (name === 'node:path') return path;
    if (name === 'axios') return axios;
    if (name === 'discord.js') return discord;
    if (name === 'wio.db') return { JsonDatabase: class { get(k) { return settings.get(k); } set(k, v) { settings.set(k, v); } } };
    if (name === '../DataBaseJson') return { perms: { get: () => null } };
    if (name === '../config.json') return { owner: 'owner', token: 'fake-bot-token' };
    if (name === './RobuxImages') return { mediaAttachment: () => null, storedImage: () => null };
    throw Error(name);
  });
  mod.saveCookie('private-cookie');
  assert.equal([...files.values()].some(text => String(text).includes('private-cookie')), false);
  const orders = new Map();
  const db = { get: id => orders.get(id), set: (id, value) => orders.set(id, value) };
  const order = { carrinho: { gamepassSelecionado: { id: 456, price: 500 }, robloxUser: { id: 123 } } };
  db.set('order-1', order);
  assert.equal((await mod.attemptAutoPurchase('order-1', order, db)).state, 'purchase_confirmed');
  assert.equal(postCount, 2);
  assert.equal((await mod.attemptAutoPurchase('order-1', order, db)).repeated, true);
  assert.equal(postCount, 2);
  price = 600;
  db.set('order-2', order);
  assert.equal((await mod.attemptAutoPurchase('order-2', order, db)).state, 'manual_review');
  assert.equal(postCount, 2);
  settings.set('config.delivery.receiptBackground', 'https://example.com/receipt.png');
  const receipt = await mod.receiptPayload('order-1', { carrinho: { robuxFinal: 500, valorFinal: '5.00', robloxUser: { avatar: 'https://example.com/avatar.png' } } }, { username: 'buyer' }, true);
  const fallback = receipt.embeds?.[0]?.toJSON();
  assert.equal(fallback?.image?.url, 'https://example.com/receipt.png');
  assert.equal(fallback?.thumbnail?.url, 'https://example.com/avatar.png');
});

test('pagamento Robux com valor divergente não aprova a entrega', async () => {
  class DB {
    constructor(data = {}) { this.data = data; }
    get(id) { return this.data[id]; }
    set(id, value) { this.data[id] = value; }
    delete(id) { delete this.data[id]; }
    fetchAll() { return Object.entries(this.data).map(([ID, data]) => ({ ID, data })); }
  }
  const payments = new DB({ thread: {
    oderId: 'buyer', pagamento: { method: 'mercadopago', id: 987, data: Date.now() },
    carrinho: { valorFinal: '5.00', robuxFinal: 100, gamepassSelecionado: { id: 52 } },
  } });
  const orders = new DB();
  const stores = { configuracaorobux: new DB(), carrinhosrobux: new DB(), pagamentosrobux: payments, pedidosrobux: orders };
  const mod = load('Functions/VerificarPagamentoRobux.js', name => {
    if (name === 'discord.js') return discord;
    if (name === '../DataBaseJson') return { configuracao: { get: () => 'fake-api-token' } };
    if (name === 'wio.db') return { JsonDatabase: class { constructor({ databasePath }) { return stores[path.basename(databasePath, '.json')]; } } };
    if (name === 'axios') return { get: async () => ({ data: { id: 987, status: 'approved', currency_id: 'BRL', transaction_amount: 1 } }) };
    if (name === '../DataBaseJson/emojis.json') return {};
    if (name === './RobuxAutoDelivery') return { attemptAutoPurchase: async () => ({ state: 'manual' }), receiptPayload: async () => ({}) };
    throw Error(name);
  });
  await mod.VerificarPagamentoRobux({ channels: { fetch: async () => ({ id: 'thread' }) } });
  assert.equal(Boolean(orders.get('thread')), false);
  assert.equal(Boolean(payments.get('thread')), true);
});

test('supervisores das duas linguagens são sintaticamente válidos', () => {
  const { supervisorSource } = require('../src/functions/sharedPteroApps.js');
  assert.match(supervisorSource('javascript'), /npm install|--omit=dev/);
  assert.match(supervisorSource('python'), /pip.*install/);
});
