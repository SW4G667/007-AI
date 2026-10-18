"use strict";

// O import de core.change_bio sobrescreve o atributo homônimo de core.
// Uma fachada separada preserva as funções lazy sem antecipar imports circulares.
const FUNCTIONS = ["create_bot", "change_bio", "change_status", "log_restart", "enable_intents"];
const FACADE = "_valtrex_core_api";
const FACADE_SOURCE = '# Correção de imports do Manager: funções estáveis fora do pacote core.\n' +
  FUNCTIONS.map(name => `def ${name}(*args, **kwargs):\n    from core.${name} import ${name} as func\n    return func(*args, **kwargs)\n`).join('\n\n');

function repairPythonCore(zip) {
  const entries = zip.getEntries().filter(e => !e.isDirectory);
  const init = entries.find(e => e.entryName === "core/__init__.py");
  if (!init) return [];
  const initSource = init.getData().toString("utf8");
  // Só trata o pacote com o padrão defeituoso conhecido, sem alterar outros produtos.
  if (!FUNCTIONS.every(name => initSource.includes(`def ${name}(`) && initSource.includes(`from .${name} import ${name} as func`))) return [];
  const changed = [];
  for (const entry of entries) {
    if (!entry.entryName.endsWith('.py') || entry.entryName === `${FACADE}.py`) continue;
    const source = entry.getData().toString('utf8');
    const next = source
      .replace(/^([ \t]*)import core[ \t]*(#.*)?$/gm, (_, indent, comment) => `${indent}import ${FACADE} as core${comment ? ` ${comment}` : ''}`)
      .replace(/^([ \t]*)from core import ([^\r\n]+)$/gm, (line, indent, imports) => {
        const names = imports.split('#')[0].split(',').map(s => s.trim().split(/\s+as\s+/)[0]);
        return names.every(name => FUNCTIONS.includes(name)) ? `${indent}from ${FACADE} import ${imports}` : line;
      });
    if (next !== source) {
      zip.updateFile(entry.entryName, Buffer.from(next, 'utf8'));
      changed.push(entry.entryName);
    }
  }
  if (changed.length) {
    const facade = entries.find(e => e.entryName === `${FACADE}.py`);
    if (facade) zip.updateFile(facade.entryName, Buffer.from(FACADE_SOURCE, 'utf8'));
    else zip.addFile(`${FACADE}.py`, Buffer.from(FACADE_SOURCE, 'utf8'));
    changed.push(`${FACADE}.py`);
  }
  return changed;
}
module.exports = { repairPythonCore, FACADE_SOURCE };
