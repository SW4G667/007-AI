'use strict';
const path = require('path');
const AdmZip = require('adm-zip');
const FILES = [
  'commands/admin/painel/image.py', 'commands/admin/painel/components.py',
  'commands/admin/painel/interaction.py', 'commands/admin/painel/legacy.py',
  'modules/customization/cog.py', 'modules/customization/edit_info.py',
  'modules/customization/edit_panel_banner.py', 'functions/display_mode.py',
];
function repairSalesPanel(zip) {
  // Uma fonte consolidada já contém o painel atual. Aplicar o overlay antigo
  // aqui restaurava a interface anterior na criação/migração de cada bot.
  const marker = zip.getEntry('.valtrex-canonical.json');
  if (marker) {
    try { if (JSON.parse(marker.getData().toString('utf8')).release === 'CONSOLIDATED') return []; } catch {}
  }
  const image = zip.getEntry('commands/admin/painel/image.py');
  const cog = zip.getEntry('modules/customization/cog.py');
  if (!image || !cog || !cog.getData().toString('utf8').includes('class Personalizacao(')) return [];
  const canonical = new AdmZip(path.resolve(__dirname, '../sources/SAFE-BOT-VENDAS-NORMAL.zip'));
  const changed = [];
  for (const name of FILES) {
    const source = canonical.getEntry(name);
    if (!source) throw new Error('Fonte atual de painel incompleta: ' + name);
    const content = source.getData(), current = zip.getEntry(name);
    if (current?.getData().equals(content)) continue;
    if (current) zip.updateFile(name, content); else zip.addFile(name, content);
    changed.push(name);
  }
  return changed;
}
module.exports = { repairSalesPanel };
