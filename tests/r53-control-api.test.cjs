"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

function loadPtero(fetchImpl, sftp) {
  const file = path.resolve(__dirname, "../src/functions/pterodactyl.js");
  const actual = createRequire(file);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    module, process, Buffer, console, AbortController, URL, URLSearchParams, ArrayBuffer,
    setTimeout, clearTimeout, __dirname: path.dirname(file),
    require: name => name === "./providerFetch.js" ? fetchImpl
      : name === "./sftpTransport.js" ? {
        isConfigured: () => true, dependencyAvailable: () => true, ...sftp,
      }
      : name === "./secrets.js" ? { get: (_key, fallback) => fallback }
      : actual(name),
  }, { filename: file });
  return module.exports;
}

const slot = { provider: "enzonic", slot: 1, serverId: "test-id",
  serverUuid: "test-uuid", base: "https://panel.example.invalid", token: "fixture",
  deployTransport: "auto" };

test("consultas de controle Enzonic auto usam Client API antes do SFTP", async () => {
  const urls = [];
  let sftpCalls = 0;
  const ptero = loadPtero(async url => {
    urls.push(url);
    const body = url.includes("/files/list")
      ? JSON.stringify({ data: [{ attributes: { name: ".valtrex-supervisor.py", is_file: true, size: 137 } }] })
      : "heartbeat-fixture";
    return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => body };
  }, {
    readText: async () => { sftpCalls++; throw Error("SFTP não deveria ser usado"); },
    list: async () => { sftpCalls++; throw Error("SFTP não deveria ser usado"); },
  });
  assert.equal(await ptero.readControlFile(slot, "/.valtrex-supervisor-heartbeat.json", 1800), "heartbeat-fixture");
  const files = await ptero.listControlFiles(slot, "/");
  assert.equal(files[0].name, ".valtrex-supervisor.py");
  assert.equal(urls.length, 2);
  assert.equal(sftpCalls, 0);
});

test("falha transitória da Client API recorre ao SFTP existente", async () => {
  let apiCalls = 0;
  let sftpCalls = 0;
  const ptero = loadPtero(async () => {
    apiCalls++;
    return { ok: false, status: 503, headers: { get: () => null }, text: async () => "" };
  }, {
    readText: async (_slot, remote) => {
      sftpCalls++;
      assert.equal(remote, "/.valtrex-supervisor-heartbeat.json");
      return "via-sftp";
    },
    list: async (_slot, remote) => {
      sftpCalls++;
      assert.equal(remote, "/");
      return [{ name: "requirements.txt", type: "-", size: 127 }];
    },
  });
  assert.equal(await ptero.readControlFile(slot, "/.valtrex-supervisor-heartbeat.json", 1800), "via-sftp");
  assert.equal((await ptero.listControlFiles(slot, "/"))[0].name, "requirements.txt");
  assert.ok(apiCalls >= 2);
  assert.equal(sftpCalls, 2);
});

test("falha de SFTP após erro da Client API não repete a mesma consulta lenta", async () => {
  let apiCalls = 0;
  let sftpCalls = 0;
  const ptero = loadPtero(async () => {
    apiCalls++;
    return { ok: false, status: 503, headers: { get: () => null }, text: async () => "" };
  }, {
    readText: async () => { sftpCalls++; throw Object.assign(new Error("SFTP indisponível"), { code: "ECONNRESET" }); },
  });
  await assert.rejects(ptero.readControlFile(slot, "/.valtrex-supervisor-heartbeat.json", 1800), /SFTP indisponível/);
  assert.equal(apiCalls, 2); // repetição de GET dentro do orçamento inicial
  assert.equal(sftpCalls, 1);
  await assert.rejects(ptero.readControlFile(slot, "/.valtrex-supervisor-heartbeat.json", 1800), error => error.statusCode === 503);
  assert.equal(apiCalls, 4);
  assert.equal(sftpCalls, 1); // falha SFTP em cooldown, sem novo handshake
});

test("falha da Client API sem SFTP configurado preserva o erro original", async () => {
  let apiCalls = 0;
  const ptero = loadPtero(async () => {
    apiCalls++;
    return { ok: false, status: 502, headers: { get: () => null }, text: async () => "" };
  }, { isConfigured: () => false });
  await assert.rejects(ptero.readControlFile(slot, "/.valtrex-supervisor.json", 1800), error => error.statusCode === 502);
  assert.equal(apiCalls, 2);
});

test("erro permanente não é ocultado por SFTP", async () => {
  let sftpCalls = 0;
  const ptero = loadPtero(async () => ({
    ok: false, status: 404, headers: { get: () => null }, text: async () => "",
  }), {
    readText: async () => { sftpCalls++; return "wrong"; },
  });
  await assert.rejects(ptero.readControlFile(slot, "/missing.json"), error => error.statusCode === 404);
  assert.equal(sftpCalls, 0);
});

test("resposta HTTP 200 sem lista de arquivos não é tratada como diretório vazio", async () => {
  const ptero = loadPtero(async () => ({
    ok: true, status: 200, headers: { get: () => "application/json" },
    text: async () => JSON.stringify({ message: "not a file listing" }),
  }), { isConfigured: () => false });
  await assert.rejects(
    ptero.listFiles({ ...slot, deployTransport: "api" }, "/"),
    error => error.code === "HOST_FILE_API_INVALID_RESPONSE" && error.transient === true
  );
});

test("manifesto Enzonic usa escrita pela Client API e confirma resposta ambígua", async () => {
  let writes = 0;
  let sftpWrites = 0;
  const content = '{"version":12,"apps":{}}';
  const ptero = loadPtero(async (_url, options) => {
    if (options.method === "POST") {
      writes++;
      assert.equal(options.body, content);
      return { ok: false, status: 503, headers: { get: () => null }, text: async () => "" };
    }
    return { ok: true, status: 200, headers: { get: () => "text/plain" }, text: async () => content };
  }, { writeFiles: async () => { sftpWrites++; } });
  await ptero.writeControlFile(slot, "/.valtrex-supervisor.json", content);
  assert.equal(writes, 1);
  assert.equal(sftpWrites, 0);
});
