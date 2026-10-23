"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const vm = require("node:vm");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const { supervisorSource } = require("../src/functions/sharedPteroApps.js");

async function until(check, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = check();
      if (value) return value;
    } catch {}
    await delay(80);
  }
  throw new Error("O supervisor não confirmou o estado esperado no prazo.");
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function sharedWithStorage({ listed, content }) {
  const file = path.resolve(__dirname, "../src/functions/sharedPteroApps.js");
  const actual = createRequire(file);
  const module = { exports: {} };
  let writes = 0;
  let reads = 0;
  const ptero = {
    listControlFiles: async () => listed,
    readControlFile: async () => { reads++; if (content instanceof Error) throw content; return content; },
    writeControlFile: async () => { writes++; },
  };
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    module,
    require: name => name === "./pterodactyl.js" ? ptero : actual(name),
    process, Buffer, console, setTimeout, clearTimeout, __dirname: path.dirname(file),
  }, { filename: file });
  return { shared: module.exports, counts: () => ({ writes, reads }) };
}

test("404 de conteúdo ou JSON inválido não substitui manifesto existente por vazio", async () => {
  const slot = { provider: "enzonic", slot: 1, serverId: "fixture" };
  const listed = [{ name: ".valtrex-supervisor.json", type: "file", isFile: true }];
  for (const content of [
    Object.assign(new Error("Pterodactyl 404: rota de conteúdo indisponível"), { statusCode: 404 }),
    "{invalid-json",
    JSON.stringify({ version: 12, apps: [] }),
  ]) {
    const { shared, counts } = sharedWithStorage({ listed, content });
    await assert.rejects(shared.action(slot, "app-a", "stop"), error => error.code === "HOST_MANIFEST_READ_FAILED");
    assert.deepEqual(counts(), { writes: 0, reads: 1 });
  }
});

test("somente listagem confirmando ausência permite manifesto inicial vazio", async () => {
  const slot = { provider: "enzonic", slot: 1, serverId: "fixture" };
  const { shared, counts } = sharedWithStorage({ listed: [], content: new Error("leitura inesperada") });
  assert.equal((await shared.status(slot, "app-a", { skipRegistry: true })).state, "offline");
  assert.deepEqual(counts(), { writes: 0, reads: 0 });
});

for (const language of ["python", "javascript"]) {
  test(`supervisor ${language} preserva bots se o manifesto ficar ilegível e os restaura após reinício`, { timeout: 45000 }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `vtx-r56-${language}-`));
    const extension = language === "python" ? "py" : "js";
    const main = `bot.${extension}`;
    const supervisorFile = path.join(root, `supervisor.${extension}`);
    const manifestFile = path.join(root, ".valtrex-supervisor.json");
    const heartbeatFile = path.join(root, ".valtrex-supervisor-heartbeat.json");
    const pidFile = id => path.join(root, "valtrex-apps", id, "pid.txt");
    const code = language === "python"
      ? "import os,time\nopen('pid.txt','w').write(str(os.getpid()))\nwhile True: time.sleep(1)\n"
      : "require('fs').writeFileSync('pid.txt',String(process.pid));setInterval(()=>{},1000);\n";
    const manifest = { apps: {
      a: { desired: "running", entrypoint: main, generation: 1 },
      b: { desired: "running", entrypoint: main, generation: 1 },
    } };
    const save = () => {
      fs.writeFileSync(manifestFile + ".tmp", JSON.stringify(manifest));
      fs.renameSync(manifestFile + ".tmp", manifestFile);
    };
    const start = () => {
      const child = spawn(language === "python" ? "python3" : process.execPath, [supervisorFile], {
        cwd: root, stdio: "pipe",
      });
      child.stdout.resume();
      child.stderr.resume();
      return child;
    };
    let supervisor;
    try {
      fs.writeFileSync(supervisorFile, supervisorSource(language));
      for (const id of ["a", "b"]) {
        const directory = path.dirname(pidFile(id));
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, main), code);
      }
      save();
      supervisor = start();
      const initial = await until(() => {
        const a = Number(fs.readFileSync(pidFile("a"), "utf8"));
        const b = Number(fs.readFileSync(pidFile("b"), "utf8"));
        return a && b && alive(a) && alive(b) ? { a, b } : null;
      });

      const protectedPaths = ["a", "b"].map((id, offset) => {
        const file = path.join(root, "valtrex-apps", id, "products-stock-config.json");
        fs.writeFileSync(file, JSON.stringify({ products: Array.from({length:12}, (_,n)=>({
          name:`Produto ${id}-${n}`, prices:[1+offset,2+offset,3+offset], variants:["Mensal","Anual"], stock:["fixture"]
        })), receipts:[id], settings:{brand:id} }));
        return file;
      });
      const protectedHashes = () => protectedPaths.map(file => createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
      const beforeHashes = protectedHashes();
      fs.mkdirSync(path.dirname(pidFile("c")), {recursive:true});
      fs.writeFileSync(path.join(path.dirname(pidFile("c")),main),code);
      manifest.apps.c = {desired:"running",entrypoint:main,generation:1};
      save();
      const cPid = await until(() => { const pid=Number(fs.readFileSync(pidFile("c"),"utf8")); return alive(pid) ? pid : null; });
      manifest.apps.c.generation=2;save();
      await until(() => Number(fs.readFileSync(pidFile("c"),"utf8"))!==cPid);
      assert.equal(Number(fs.readFileSync(pidFile("a"),"utf8")),initial.a);
      assert.equal(Number(fs.readFileSync(pidFile("b"),"utf8")),initial.b);
      assert.deepEqual(protectedHashes(), beforeHashes);

      fs.writeFileSync(manifestFile, "{invalid-json");
      await until(() => readJson(heartbeatFile).manifestError === "UNREADABLE");
      await delay(1100);
      assert.equal(Number(fs.readFileSync(pidFile("a"), "utf8")), initial.a);
      assert.equal(Number(fs.readFileSync(pidFile("b"), "utf8")), initial.b);
      assert.equal(alive(initial.a), true);
      assert.equal(alive(initial.b), true);

      manifest.apps.a.generation = 2;
      save();
      const changed = await until(() => { const pid=Number(fs.readFileSync(pidFile("a"), "utf8")); return pid !== initial.a ? pid : null; });
      assert.ok(changed);
      assert.equal(Number(fs.readFileSync(pidFile("b"), "utf8")), initial.b);
      await until(() => !readJson(heartbeatFile).manifestError);

      supervisor.kill("SIGTERM");
      await until(() => supervisor.exitCode !== null || supervisor.signalCode !== null, 10000);
      supervisor = start();
      await until(() => {
        const a = Number(fs.readFileSync(pidFile("a"), "utf8"));
        const b = Number(fs.readFileSync(pidFile("b"), "utf8"));
        return a !== changed && b !== initial.b && alive(a) && alive(b);
      }, 15000);
      assert.deepEqual(protectedHashes(),beforeHashes);
    } finally {
      if (supervisor && supervisor.exitCode === null && supervisor.signalCode === null) {
        supervisor.kill("SIGTERM");
        await until(() => supervisor.exitCode !== null || supervisor.signalCode !== null, 10000).catch(() => {});
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
