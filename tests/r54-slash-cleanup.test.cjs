'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const path = require('node:path');
const AdmZip = require('adm-zip');

function slashModule() {
  const zip = new AdmZip(path.join(__dirname, '../src/sources/SAFE-BOT-ROBUX.zip'));
  const source = zip.readAsText('Handler/slash.js');
  const module = { exports: {} };
  vm.runInNewContext(source, { module, require, console, process, setTimeout, setInterval, setImmediate }, { filename: 'Handler/slash.js' });
  return { api: module.exports, source };
}

test('Buxx remove apenas o /painel global obsoleto e confirma pela API', async () => {
  const { api, source } = slashModule();
  assert.match(source, /disabledCommands[^\n]+"painel\.js"/);
  const commands = new Map([
    ['old', { id: 'old', name: 'painel', type: 1 }],
    ['panel', { id: 'panel', name: 'panel', type: 1 }],
    ['config', { id: 'config', name: 'botconfig', type: 1 }],
    ['other', { id: 'other', name: 'backup', type: 1 }],
  ]);
  const deleted = [];
  const manager = {
    fetch: async () => commands,
    delete: async id => { deleted.push(id); commands.delete(id); },
  };
  assert.equal(await api.cleanupLegacyGlobalPainel({ application: { commands: manager } }), true);
  assert.deepEqual(deleted, ['old']);
  assert.deepEqual([...commands.keys()], ['panel', 'config', 'other']);
  assert.equal(await api.cleanupLegacyGlobalPainel({ application: { commands: manager } }), true);
  assert.deepEqual(deleted, ['old']);
});

test('Buxx não confirma limpeza se /painel continuar remoto', async () => {
  const { api } = slashModule();
  const commands = new Map([['old', { id: 'old', name: 'painel', type: 1 }]]);
  const manager = { fetch: async () => commands, delete: async () => undefined };
  assert.equal(await api.cleanupLegacyGlobalPainel({ application: { commands: manager } }), false);
});
