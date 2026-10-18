'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { JsonDatabase } = require('wio.db');
const { SafeJsonDatabase } = require('../src/functions/safeDatabase.js');

function temporaryDatabase(t, Type = SafeJsonDatabase) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valtrex-r14-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new Type({ databasePath: path.join(dir, 'config.json') });
}

function loadPanel(db) {
  const module = { exports: {} };
  const secrets = { get: (_key, fallback = '') => fallback, set: () => null, configured: () => false };
  const load = name => {
    if (name === 'discord.js') return require('discord.js');
    if (name.includes('databases')) return Object.fromEntries(
      ['geral', 'infoapps', 'perms', 'produto', 'carrinhos', 'expiracao'].map(key => [key, db])
    );
    if (name.includes('emojis')) return { getEmoji: () => '✅' };
    if (name.includes('adminAuth')) return { isAdminUser: () => true };
    if (name.includes('secrets')) return secrets;
    if (name.includes('keySystem')) return {};
    if (name.includes('shardcloud')) return { getTokenSlots: () => [] };
    if (name.includes('managedProfiles')) return { syncManagedProfiles: async () => ({ total: 0, updated: 0, failed: 0 }) };
    if (name.includes('infraStats')) return { snapshot: () => ({ bots: 0, online: 0, starting: 0, expired: 0, servers: 0 }), refresh: async () => ({}) };
    if (name.includes('cloudAccess')) return { resolveCloudEnabled: () => false };
    if (name.includes('asyncLocks')) return { withKeyLock: async (_key, fn) => fn() };
    if (name.includes('/routing')) return { checkoutProvider: () => 'manual' };
    if (name.includes('/magnuspay')) return { isConfigured: () => false };
    throw new Error(`Dependência inesperada: ${name}`);
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/slashCommands/panel.js'), 'utf8');
  vm.runInNewContext(source, { module, require: load, process, console, Buffer });
  return module.exports.handlePanelInteractions;
}

function modal(customId, fields) {
  const replies = [];
  return {
    interaction: {
      customId,
      user: { id: 'owner' },
      guild: { id: 'guild' },
      fields: { getTextInputValue: key => fields[key] ?? '' },
      isButton: () => false,
      isModalSubmit: () => true,
      isStringSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      isRoleSelectMenu: () => false,
      reply: async payload => replies.push(payload),
      editReply: async payload => replies.push(payload),
      deferReply: async () => {},
    },
    replies,
  };
}

test('wio.db recusa vazio; camada do Manager remove opcional e preserva falso/zero', t => {
  const raw = temporaryDatabase(t, JsonDatabase);
  assert.throws(() => raw.set('rodape', ''), /Unapproved value/);
  const safe = temporaryDatabase(t);
  safe.set('rodape', 'Texto');
  assert.doesNotThrow(() => safe.set('rodape', ''));
  assert.equal(safe.get('rodape'), null);
  safe.set('ativo', false);
  safe.set('limite', 0);
  assert.equal(safe.get('ativo'), false);
  assert.equal(safe.get('limite'), 0);
});

test('rodapé opcional em branco é removido e regras continuam salvas', async t => {
  const db = temporaryDatabase(t);
  db.set('trial_footer', 'Rodapé antigo');
  const handle = loadPanel(db);
  const { interaction, replies } = modal('panel_modal_test_rules', { footer: '  ', button: 'Testar', max_hours: '48' });
  assert.equal(await handle(interaction), true);
  assert.equal(db.get('trial_footer'), null);
  assert.equal(db.get('trial_button_label'), 'Testar');
  assert.equal(db.get('trial_max_hours'), 48);
  assert.equal(replies.length, 1);
});

test('descrição só com espaços não substitui a configuração anterior', async t => {
  const db = temporaryDatabase(t);
  db.set('trial_description', 'Descrição anterior');
  const handle = loadPanel(db);
  const { interaction, replies } = modal('panel_modal_test_config', { title: 'Teste', desc: '   ', banner: '' });
  assert.equal(await handle(interaction), true);
  assert.equal(db.get('trial_description'), 'Descrição anterior');
  assert.match(replies[0].content, /não podem ficar vazios/);
});

test('bio vazia é rejeitada antes de sincronizar bots', async t => {
  const db = temporaryDatabase(t);
  const handle = loadPanel(db);
  const { interaction, replies } = modal('panel_modal_profile_sales', { bio: '   ', banner: '' });
  assert.equal(await handle(interaction), true);
  assert.equal(db.get('bot_bio_sales'), null);
  assert.match(replies[0].content, /bio não pode ficar vazia/);
});
