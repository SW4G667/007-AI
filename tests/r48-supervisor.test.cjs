"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const ptero = require("../src/functions/pterodactyl.js");
const shared = require("../src/functions/sharedPteroApps.js");

test("falha breve de leitura não reconfigura egg com supervisor ativo", async () => {
  const originals = {
    readFile: ptero.readFile,
    getResources: ptero.getResources,
    writeFile: ptero.writeFile,
    configureStartupForProject: ptero.configureStartupForProject,
  };
  let reads = 0;
  ptero.readFile = async () => {
    reads += 1;
    if (reads === 1) throw new Error("Falha momentânea da API de arquivos");
    return JSON.stringify({ version: 12, runtime: "python", at: Date.now(), apps: [] });
  };
  ptero.getResources = async () => ({ state: "running" });
  ptero.writeFile = async () => { throw new Error("supervisor ativo não deve ser regravado"); };
  ptero.configureStartupForProject = async () => { throw new Error("egg ativo não deve ser reconfigurado"); };
  try {
    const result = await shared.ensureSupervisor({ provider: "enzonic", slot: 1 }, "python");
    assert.equal(result.ok, true);
    assert.equal(result.bootMode, "already-running");
    assert.equal(reads, 2);
  } finally {
    Object.assign(ptero, originals);
  }
});
