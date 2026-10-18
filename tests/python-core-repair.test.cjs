'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { repairPythonCore, FACADE_SOURCE } = require('../src/functions/pythonCoreRepair');
function zip(files) {
  return { files,
    getEntries: () => Object.entries(files).map(([entryName, data]) => ({ entryName, getData: () => Buffer.from(data) })),
    updateFile: (name, data) => { files[name] = data.toString(); },
    addFile: (name, data) => { files[name] = data.toString(); }
  };
}
const init = ['create_bot','change_bio','change_status','log_restart','enable_intents'].map(n => `def ${n}(*args, **kwargs):\n    from .${n} import ${n} as func\n    return func(*args, **kwargs)`).join('\n\n');
test('corrige referências de pacote e tarefas sem remover a confirmação Discord', () => {
  const input = zip({ 'core/__init__.py': init, 'bot.py': 'try:\n    import core\n    core.change_bio(force=True)\n    # VALTREX_HEALTH_V2\n    bot.run(token)\n', 'tasks/bio.py': 'from core import change_bio\nchange_bio()\n' });
  assert.equal(repairPythonCore(input).length, 3);
  assert.match(input.files['bot.py'], /import _valtrex_core_api as core/);
  assert.match(input.files['bot.py'], /VALTREX_HEALTH_V2\n    bot.run\(token\)/);
  assert.match(input.files['tasks/bio.py'], /from _valtrex_core_api import change_bio/);
  assert.equal(input.files['_valtrex_core_api.py'], FACADE_SOURCE);
  assert.deepEqual(repairPythonCore(input), []);
});
test('não altera pacote core de outro produto', () => {
  const input = zip({ 'core/__init__.py': 'VERSION = 1', 'bot.py': 'import core\n' });
  assert.deepEqual(repairPythonCore(input), []);
  assert.equal(input.files['bot.py'], 'import core\n');
});
