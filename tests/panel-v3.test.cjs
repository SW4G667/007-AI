'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
test('painel de pagamentos e modais respeitam limites do Discord', async () => {
  const data = new Map();
  const database = { get: key => data.get(key), set: (key, value) => data.set(key, value), has: () => true, all: () => [] };
  const secrets = { get: (key, fallback = '') => data.get(key) || fallback, set: (key, value) => data.set(key, value), configured: () => false };
  const module = { exports: {} };
  const load = name => {
    if (name === 'discord.js') return require('discord.js');
    if (name.includes('databases')) return Object.fromEntries(['geral', 'infoapps', 'perms', 'produto', 'carrinhos', 'expiracao'].map(k => [k, database]));
    if (name.includes('emojis')) return { getEmoji: () => '✅' };
    if (name.includes('adminAuth')) return { isAdminUser: () => true };
    if (name.includes('secrets')) return secrets;
    if (name.includes('keySystem')) return {};
    if (name.includes('shardcloud')) return { getTokenSlots: () => [] };
    if (name.includes('managedProfiles')) return { syncManagedProfiles: async () => ({ total: 0, updated: 0, failed: 0 }) };
    if (name.includes('infraStats')) return { snapshot: () => ({ bots: 0, online: 0, starting: 0, expired: 0, servers: 0 }), refresh: async () => ({}) };
    if (name.includes('cloudAccess')) return { resolveCloudEnabled: () => false };
    if (name.includes('asyncLocks')) return { withKeyLock: async (_key, fn) => fn() };
    if (name.includes('/routing')) return require('../src/functions/payments/routing');
    if (name.includes('/magnuspay')) return { isConfigured: () => false };
    throw new Error(name);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/slashCommands/panel.js'), 'utf8'), { module, require: load, process, console, Buffer });
  const home = module.exports.buildMainPanel().toJSON();
  const flatten = item => [item, ...(item.components || []).flatMap(flatten)];
  const components = flatten(home);
  assert.ok(components.length <= 40);
  assert.equal(components.filter(c => c.type === 3).length, 0);
  const categories = components.filter(c => c.custom_id?.startsWith('panel_category_'));
  assert.equal(categories.length, 13);
  for (const component of categories) {
    let rendered;
    const interaction = { customId: component.custom_id, user: { id: 'owner' },
      isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false,
      isChannelSelectMenu: () => false, isRoleSelectMenu: () => false,
      update: async payload => { rendered = payload.components[0].toJSON(); } };
    assert.equal(await module.exports.handlePanelInteractions(interaction), true);
    assert.ok(flatten(rendered).some(c => c.custom_id === 'panel_back'));
  }
  for (const customId of ['panel_payments', 'panel_renewal_magnus', 'panel_imap_rules', 'panel_pay_imap_config', 'panel_slot_capacity']) {
    let rendered = false;
    function validate(payload) {
      const json = payload.toJSON ? payload.toJSON() : { ...payload, components: payload.components?.map(c => c.toJSON()) };
      assert.ok(json); rendered = true;
      if (json.components) {
        let count = 0; const walk = c => { count++; (c.components || []).forEach(walk); };
        json.components.forEach(walk); assert.ok(count <= 40);
      }
    }
    const interaction = { customId, user: { id: 'owner' }, guild: { id: 'guild' }, isButton: () => true, isModalSubmit: () => false,
      isStringSelectMenu: () => false, isChannelSelectMenu: () => false, isRoleSelectMenu: () => false,
      showModal: async payload => validate(payload), update: async payload => validate(payload), reply: async payload => validate(payload), editReply: async payload => validate(payload) };
    assert.equal(await module.exports.handlePanelInteractions(interaction), true);
    assert.equal(rendered, true, customId);
  }
});
