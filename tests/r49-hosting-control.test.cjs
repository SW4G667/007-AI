"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const AdmZip = require("adm-zip");
const ptero = require("../src/functions/pterodactyl.js");
const shared = require("../src/functions/sharedPteroApps.js");
const botHealth = require("../src/functions/botHealth.js");
const registryModule = require("../src/functions/supabaseRuntimeRegistry.js");

test("START recupera crash loop, START saudável preserva PID e RESTART exige nova geração", async () => {
  const originals = {
    readFile: ptero.readFile,
    readControlFile: ptero.readControlFile,
    listFiles: ptero.listFiles,
    listControlFiles: ptero.listControlFiles,
    writeFile: ptero.writeFile,
    writeControlFile: ptero.writeControlFile,
    getResources: ptero.getResources,
    configureStartupForProject: ptero.configureStartupForProject,
    createRegistry: registryModule.createRegistry,
  };
  const slot = { provider: "enzonic", slot: 1, serverId: "test-server" };
  const key = "123456789012345678";
  const initialGeneration = Date.now() - 5000;
  let manifest = { version: 12, apps: { [key]: {
    desired: "running", runtime: "python", entrypoint: "bot.py",
    generation: initialGeneration, startRequestedAt: initialGeneration - 1000,
  } } };
  let processState = { state: "starting", generation: initialGeneration, at: Date.now(), pid: 12345 };
  let health = { botId: "987654321098765432", at: Date.now(), nonce: "test-nonce", pid: 12345 };
  let writes = 0;
  let startupWrites = 0;
  ptero.readFile = ptero.readControlFile = async (_slot, file) => {
    if (file === "/.valtrex-supervisor.json") return JSON.stringify(manifest);
    if (file === "/.valtrex-supervisor-heartbeat.json") {
      return JSON.stringify({ version: 12, runtime: "python", at: Date.now(), apps: [key] });
    }
    if (file.endsWith("/.valtrex-supervisor-state.json")) return JSON.stringify(processState);
    if (file.endsWith("/valtrex-health.json")) return JSON.stringify(health);
    throw Object.assign(new Error("Pterodactyl 404"), { statusCode: 404 });
  };
  ptero.listFiles = ptero.listControlFiles = async () => [{ name: ".valtrex-supervisor.json", type: "file", isFile: true }];
  ptero.writeFile = ptero.writeControlFile = async (_slot, file, body) => {
    if (file !== "/.valtrex-supervisor.json") startupWrites += 1;
    else { manifest = JSON.parse(body); writes += 1; }
  };
  ptero.getResources = async () => ({ state: "running" });
  ptero.configureStartupForProject = async () => { throw new Error("startup ativo não deve ser reconfigurado"); };
  registryModule.createRegistry = () => ({ configured: false });
  try {
    await assert.rejects(shared.action(slot, key, "launch-shell", "bot.py"), (error) => error.code === "HOST_ACTION_INVALID");
    assert.equal(writes, 0);
    const healthy = await shared.action(slot, key, "start", "bot.py");
    assert.equal(healthy.generation, initialGeneration);
    assert.equal(startupWrites, 0);
    assert.equal((await shared.status(slot, key, { botId: health.botId, nonce: health.nonce, skipRegistry: true })).state, "running");

    processState = { state: "error", generation: initialGeneration, at: Date.now(), error: "crash loop" };
    const recovered = await shared.action(slot, key, "start", "bot.py");
    assert.ok(recovered.generation > initialGeneration);
    assert.equal((await shared.status(slot, key, { botId: health.botId, nonce: health.nonce, skipRegistry: true })).state, "starting");

    // Dois cliques no mesmo milissegundo também precisam gerar valores distintos.
    const restarted = await shared.action(slot, key, "restart", "bot.py");
    assert.ok(restarted.generation > recovered.generation);
    processState = { state: "starting", generation: restarted.generation, at: Date.now(), pid: 67890 };
    health.at = Date.now();
    assert.equal((await shared.status(slot, key, { botId: health.botId, nonce: health.nonce, skipRegistry: true })).state, "starting");
    health.pid = 67890;
    health.at = Date.now();
    assert.equal((await shared.status(slot, key, { botId: health.botId, nonce: health.nonce, skipRegistry: true })).state, "running");
    assert.equal(startupWrites, 0);
    assert.equal(writes, 3);
  } finally {
    Object.assign(ptero, originals);
    registryModule.createRegistry = originals.createRegistry;
  }
});

test("heartbeat pronto evita consultas extras e o fluxo de controle não repete o restart", async () => {
  const calls = [];
  const botId = "987654321098765432";
  const result = await botHealth.waitForHeartbeat(async () => {
    calls.push("health");
    return JSON.stringify({ botId, at: Date.now() });
  }, botId, {
    stateCheck: async () => { calls.push("host"); return "running"; },
    errorProbe: async () => { calls.push("error"); return ""; },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["health"]);

  // Regressão do fluxo que enviava outro restart apenas 2,8 s após o primeiro.
  const source = fs.readFileSync(path.join(__dirname, "../src/events/interactionCreate/interactionCreate.js"), "utf8");
  const flow = source.slice(source.indexOf("async function startPteroManagedApp"), source.indexOf("async function migrateLegacyAppToShardCloud"));
  assert.doesNotMatch(flow, /timeoutMs:\s*2800/);
  assert.equal((flow.match(/sharedPteroApps\.action\(pslot, appId, requestedStatus === "restart"/g) || []).length, 1);
  assert.doesNotMatch(flow, /sharedPteroApps\.action\(pslot, appId, "restart"/);
});

test("hotfix Python instala o novo módulo antes de substituir bot.py", async () => {
  const profiles = require("../src/functions/managedProfiles.js");
  const appId = "123456789012345678";
  const canonical = new AdmZip(path.join(__dirname, "../src/sources/SAFE-BOT-VENDAS-NORMAL.zip"));
  assert.ok(canonical.getEntry("bot.py") && canonical.getEntry("core/slash_sync.py"));
  const payload = [
    { name: "bot.py", data: canonical.getEntry("bot.py").getData() },
    { name: "core/slash_sync.py", data: canonical.getEntry("core/slash_sync.py").getData() },
  ];
  assert.match(payload[0].data.toString(), /from core\.slash_sync import install_slash_sync_recovery/);
  const remote = new Map();
  const order = [];
  const destination = `/valtrex-apps/${appId}/core/slash_sync.py`;
  const storage = {
    readFile: async (_slot, file) => remote.get(file) || "",
    writeFile: async (_slot, file, content) => { order.push("dependency"); remote.set(file, content); },
    uploadDirectoryAsArchive: async () => { throw new Error("arquivo completo não deve ser necessário"); },
  };
  await profiles.stagePythonStartupDependency({ provider: "enzonic" }, appId, payload, storage);
  assert.equal(remote.get(destination), payload[1].data.toString());
  assert.deepEqual(order, ["dependency"]);

  const archiveStorage = {
    ...storage,
    writeFile: async () => { throw new Error("/files/write bloqueado"); },
    uploadDirectoryAsArchive: async (_slot, directory, root) => {
      assert.equal(root, `/valtrex-apps/${appId}`);
      remote.set(destination, fs.readFileSync(path.join(directory, "core/slash_sync.py"), "utf8"));
      order.push("archive-dependency");
    },
  };
  remote.delete(destination);
  await profiles.stagePythonStartupDependency({ provider: "enzonic" }, appId, payload, archiveStorage);
  assert.equal(remote.get(destination), payload[1].data.toString());
  assert.deepEqual(order, ["dependency", "archive-dependency"]);

  await assert.rejects(
    profiles.stagePythonStartupDependency({ provider: "enzonic" }, appId, payload.slice(0, 1), storage),
    /Fonte canônica incompleta/
  );
  const source = fs.readFileSync(path.join(__dirname, "../src/functions/managedProfiles.js"), "utf8");
  const stageCall = source.indexOf("await stagePythonStartupDependency(pteroSlot, id, payload)");
  const fullUpload = source.indexOf("await pterodactyl.uploadDirectoryAsArchive(pteroSlot, stage, sharedPteroApps.appDir(id))");
  assert.ok(stageCall > 0 && fullUpload > stageCall);
});
