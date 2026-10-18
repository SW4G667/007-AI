'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('deploy usa o nome informado pelo comprador e não a marca do produto', () => {
  const source = read('src/events/interactionCreate/compras.js');
  assert.match(source, /resolveManagedBotName\(productId, requestedName\)/);
  assert.match(source, /injectManagerRuntimeProfile\(zip, productId, \{ botName: validatedName\.value, serverId \}\)/);
  assert.match(source, /applyInitialDiscordName\(token, identity\?\.username, validatedName\.value\)/);
  assert.doesNotMatch(source, /bot_name:\s*profile\.name/);
});

test('deploy não bloqueia o sucesso aguardando heartbeat do Discord', () => {
  const source = read('src/events/interactionCreate/compras.js');
  assert.doesNotMatch(source, /await\s+waitForHeartbeat\(/);
  assert.doesNotMatch(source, /Aguardando a conexão do bot com o Discord/);
  assert.match(source, /Aplicação iniciada pela hospedagem com sucesso/);
});

test('sincronização de perfil protege nome e bio e usa o nome da aplicação', () => {
  const source = read('src/functions/managedProfiles.js');
  assert.match(source, /rawRequestedName = String\(info\?\.nome/);
  assert.match(source, /bot_name:\s*cleanName\(requestedName/);
  for (const flag of ['profile_locked: true', 'bot_name_locked: true', 'bio_locked: true']) {
    assert.ok(source.includes(flag), `flag ausente: ${flag}`);
  }
  assert.match(source, /applications\/@me/);
});

test('painel de vendas fica sem banner padrão e sem faixa lateral', () => {
  const image = read('src/templates/sales-panel/commands/admin/painel/image.py');
  const components = read('src/templates/sales-panel/commands/admin/painel/components.py');
  const interaction = read('src/templates/sales-panel/commands/admin/painel/interaction.py');
  assert.doesNotMatch(image, /PAINEL DE GERENCIAMENTO/);
  assert.match(image, /return None/);
  assert.doesNotMatch(components, /accent_color=/);
  assert.doesNotMatch(interaction, /accent_color=/);
});

test('identidade do bot de vendas fica bloqueada pelo manager', () => {
  const cog = read('src/templates/sales-panel/modules/customization/cog.py');
  const edit = read('src/templates/sales-panel/modules/customization/edit_info.py');
  assert.match(cog, /def _identity_locked\(/);
  assert.match(cog, /Identidade protegida/);
  assert.match(edit, /só podem ser alterados pelo Manager/);
});

test('fonte Robux inclui Components V2, personalização funcional e emojis reconciliados', () => {
  const zip = new AdmZip(path.join(root, 'src/sources/SAFE-BOT-ROBUX.zip'));
  const entry = name => zip.getEntry(name)?.getData().toString('utf8') || '';
  const panel = entry('Functions/PainelRobux.js');
  const handler = entry('Eventos/Sistema De Configuracao/painel.js');
  const emojis = entry('FunctionEmojis/EmojisFunction.js');
  const response = entry('res.js');
  assert.match(panel, /painelPersonalizacaoRobux/);
  assert.match(panel, /flags:\s*\[64\]/);
  assert.doesNotMatch(panel, /Sistema Valtrexbuxx/);
  assert.match(handler, /robux_personalizar[\s\S]{0,120}painelPersonalizacaoRobux/);
  assert.match(emojis, /replaceEmojiDatabase\(current\)/);
  assert.match(emojis, /for \(const item of missing\)/);
  assert.doesNotMatch(response, /accentColor|accent_color/);
});

test('fonte de vendas distribuída contém painel sem banner padrão e perfil protegido', () => {
  const zip = new AdmZip(path.join(root, 'src/sources/SAFE-BOT-VENDAS-NORMAL.zip'));
  const entry = name => zip.getEntry(name)?.getData().toString('utf8') || '';
  assert.match(entry('commands/admin/painel/image.py'), /return None/);
  assert.doesNotMatch(entry('commands/admin/painel/components.py'), /accent_color=/);
  assert.match(entry('modules/customization/cog.py'), /Identidade protegida/);
  assert.match(entry('modules/customization/edit_info.py'), /identity_locked/);
});
