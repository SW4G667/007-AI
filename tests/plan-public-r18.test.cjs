'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const discord = require('discord.js');

test('/enviar-mensagem publica o painel de planos sem texto ou embed nos dois modos', async () => {
  const rows = {
    'valtrex-sallers': { profileKey: 'sales' },
    'valtrex-buxx': { profileKey: 'robux' },
  };
  const values = { modo_envio: 'separados' };
  const produto = {
    get: key => rows[key], has: key => !!rows[key],
    all: () => Object.entries(rows).map(([ID, data]) => ({ ID, data })),
  };
  const geral = { get: key => values[key], set: (key, value) => { values[key] = value; } };
  const makeComponents = id => [
    new discord.MediaGalleryBuilder().addItems(new discord.MediaGalleryItemBuilder().setURL(`https://example.test/${id}.png`)),
    new discord.ActionRowBuilder().addComponents(new discord.StringSelectMenuBuilder().setCustomId(`planbuy:${id}`).setPlaceholder('Escolha o plano').addOptions({ label: 'Mensal', value: 'mensal' })),
  ];
  const module = { exports: {} };
  const load = name => {
    if (name === 'discord.js') return discord;
    if (name === '@discordjs/builders') return require('@discordjs/builders');
    if (name.includes('/databases')) return { produto, perms: { has: () => true }, geral, infoapps: {} };
    if (name.includes('/emojis')) return { getEmoji: () => '🛒' };
    if (name.includes('/publicPanelIdentity')) return require('../src/functions/publicPanelIdentity.js');
    if (name === './panel.js') return { buildPublicPlanPayload: id => ({
      components: makeComponents(id), flags: discord.MessageFlags.IsComponentsV2,
    }) };
    throw Error(name);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/slashCommands/enviarmensagem.js'), 'utf8'),
    { module, require: load, console, Date, Map });
  const sent = [];
  const channel = { id: 'channel', send: async payload => { sent.push(payload); return { id: `msg-${sent.length}` }; } };
  const interaction = id => ({
    user: { id: 'owner' }, options: { getString: () => id }, channel,
    deferReply: async () => {}, editReply: async () => {},
  });
  await module.exports.execute(interaction('valtrex-sallers'));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].components.map(c => c.toJSON().type), [12, 1]);
  assert.equal(sent[0].content, undefined);
  assert.equal(sent[0].embeds, undefined);
  assert.equal(values.plan_message_sales, 'msg-1');
  values.modo_envio = 'select';
  await module.exports.execute(interaction(null));
  assert.equal(sent.length, 3);
  assert.equal(values.plan_message_robux, 'msg-3');
  assert.ok(sent.slice(1).every(payload => payload.components.map(c => c.toJSON().type).join(',') === '12,1'));
});
