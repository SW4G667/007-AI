'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/events/interactionCreate/compras.js'), 'utf8');
function loadFunction(name, next, globals = {}) {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf(`\nfunction ${next}(`, start);
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext(`${source.slice(start, end)}\n${name}`, { Buffer, ...globals });
}
const configure = loadFunction('ensureShardCloudConfig', 'injectDiscordReadyProbe');
const publicError = loadFunction('publicHostingError', 'sanitizeForWio');
function zipWith(config) {
  const files = new Map(config == null ? [] : [['.shardcloud', Buffer.from(config)]]);
  return {
    getEntries: () => [...files].map(([entryName, data]) => ({ entryName, isDirectory: false, getData: () => data })),
    addFile: (name, data) => files.set(name, data),
    updateFile: (name, data) => files.set(name, data),
    text: () => files.get('.shardcloud').toString(),
  };
}
test('Python: corrige a versão rejeitada e remove ID de outro deploy', () => {
  const zip = zipWith('VERSION=python3.11\nVERSION=latest\nAPPID=antigo\nNAME=antigo\nRAM=10\n');
  configure(zip, { name: 'Bot', main: 'bot.py', ram: 512, language: 'python' });
  assert.match(zip.text(), /^VERSION=latest$/m);
  assert.equal((zip.text().match(/^VERSION=/gm) || []).length, 1);
  assert.match(zip.text(), /^MAIN=bot.py$/m);
  assert.match(zip.text(), /^MEMORY=512$/m);
  assert.doesNotMatch(zip.text(), /python3\.11|APPID=|^NAME=|^RAM=/m);
});
test('Node: cria configuração e conserva versão válida', () => {
  const zip = zipWith();
  configure(zip, { language: 'javascript' });
  assert.match(zip.text(), /^MAIN=index.js$/m);
  assert.match(zip.text(), /^VERSION=latest$/m);
});
test('nome respeita limite documentado e impede injeção de outra linha', () => {
  const zip = zipWith();
  configure(zip, { name: 'Teste\nVERSION=errada' + 'x'.repeat(80) });
  assert.ok(zip.text().match(/^DISPLAY_NAME=(.*)$/m)[1].length <= 50);
  assert.equal((zip.text().match(/^VERSION=/gm) || []).length, 1);
});
test('erros públicos nunca copiam detalhes privados do provedor', () => {
  for (const code of ['SHARDCLOUD_HTTP_400', 'SHARDCLOUD_TOKEN_MISSING', 'SHARDCLOUD_HTTP_403', 'DISCORD_READY_TIMEOUT', 'SHARDCLOUD_DEPLOY_RUNTIME_ERROR', 'UNKNOWN']) {
    const result = publicError({ code, message: 'ShardCloud https://shardcloud.app/api token=segredo slot 1', status: code.endsWith('403') ? 403 : 400 });
    assert.doesNotMatch(result, /shardcloud|segredo|https:|slot/i);
  }
  assert.match(publicError({ message: 'version python3.11 not found for language python' }), /versão/);
});
test('progresso enviado ao Discord não identifica o provedor', async () => {
  const start = source.indexOf('const progressEditState = new WeakMap();');
  const end = source.indexOf('\nasync function safeDeferUpdate', start);
  const addLine = vm.runInNewContext(`${source.slice(start, end)}\naddProgressLine`, { makePanel: x => x, console });
  const expressions = [...source.matchAll(/await addProgressLine\(interaction, progress, (.+?), true\);/g)]
    .map(x => x[1]).filter(x => /hospedagem|disponibilidade|Aplicação criada|Enviando aplicação/.test(x));
  assert.ok(expressions.length >= 4);
  const lines = [];
  const interaction = { editReply: async payload => assert.doesNotMatch(payload.description, /shardcloud|API\(s\)|slot/i) };
  for (const expression of expressions) await addLine(interaction, lines, vm.runInNewContext(expression, { discordReady: false }), true);
});
test('renovação gera cobrança em DM sem canal ou mensagem no cache', async () => {
  const renew = fs.readFileSync(path.join(__dirname, '../src/events/client/renew-dm.js'), 'utf8');
  const stored = { 'app.cliente': 'owner', 'app.nome': 'Bot' };
  const database = { get: key => stored[key], has: () => true };
  let created = false;
  const module = { exports: {} };
  const dependencies = name => {
    if (name === 'discord.js') return require('discord.js');
    if (name.endsWith('/databases.js')) return Object.fromEntries(['geral', 'apps', 'expiracao', 'infoapps', 'produto'].map(key => [key, database]));
    if (name.endsWith('/config.json')) return {};
    if (name.endsWith('/emojis.js')) return { getEmoji: () => '' };
    if (name.endsWith('/renewals.js')) return { getService: () => ({ create: async data => {
      created = true; assert.equal(data.appId, 'app'); return { ...data, key: 'receipt', expiresAt: 1900000000 };
    } }) };
    if (name.endsWith('/vendas.js') || name.endsWith('/qrcode.js')) return {};
    throw new Error(name);
  };
  vm.runInNewContext(renew, { require: dependencies, module, console, process, Buffer });
  let payload;
  await module.exports.execute({ isButton: () => true, customId: 'renew_pix_app', user: { id: 'owner' }, channel: null, message: null,
    deferUpdate: async () => {}, editReply: async value => { payload = value; } });
  assert.equal(created, true);
  assert.ok(payload.components.length);
});
