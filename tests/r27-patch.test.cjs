"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");

const { collectOwnedAppIds } = require("../src/functions/appOwnership.js");

test("aplicações continuam acessíveis quando o índice do cliente desaparece", () => {
  const records = [
    { ID: "owned", data: { cliente: "42", nome: "Loja" } },
    { ID: "other", data: { cliente: "7", nome: "Outra loja" } },
  ];
  assert.deepEqual(collectOwnedAppIds("42", [], records, () => null), ["owned"]);
  assert.deepEqual(collectOwnedAppIds("42", ["other", "owned"], records, (id) => records.find((x) => x.ID === id)?.data), ["owned"]);
});

test("bancos do Manager mantêm caminho absoluto após trocar o diretório de execução", () => {
  const cwd = process.cwd();
  try {
    process.chdir(os.tmpdir());
    const { infoapps } = require("../src/functions/databases.js");
    assert.equal(path.resolve(infoapps.path), path.resolve(__dirname, "..", "databases", "InfoApps.json"));
  } finally {
    process.chdir(cwd);
  }
});
