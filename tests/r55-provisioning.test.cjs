"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { checkSlotsWithRetry, preflightFailure, requireHostingSelection } = require("../src/functions/hostingPreflight.js");
const { validatePaidSetup, afterHostingStart, afterHostingFailure, afterHostingSuccess, hasCompleteHostingRecords } = require("../src/functions/hostingOrder.js");

const a = { provider: "enzonic", slot: 1 };
const b = { provider: "enzonic", slot: 2 };

test("403 da API Client não é repetido; só o timeout do outro slot recebe segunda chance", async () => {
  const calls = [];
  const checks = await checkSlotsWithRetry([a, b], "python", async slots => {
    calls.push(slots.map(slot => slot.slot));
    return slots.map(slot => slot.slot === 1
      ? { slot, ok: false, error: Object.assign(Error("denied"), { status: 403 }) }
      : calls.length === 1
        ? { slot, ok: false, error: Object.assign(Error("timeout"), { code: "HOST_PROVIDER_TIMEOUT" }) }
        : { slot, ok: true, info: { state: "running" } });
  }, { pause: async () => {} });
  assert.deepEqual(calls, [[1, 2], [2]]);
  assert.equal(checks[0].ok, false);
  assert.equal(checks[1].ok, true);
});

test("falha de autenticação em todos os slots interrompe sem repetir nem fazer upload", async () => {
  let calls = 0;
  const checks = await checkSlotsWithRetry([a, b], "python", async slots => {
    calls++;
    return slots.map(slot => ({ slot, ok: false, error: Object.assign(Error("private response"), { statusCode: 403 }) }));
  }, { pause: async () => { throw Error("não deve esperar"); } });
  const failure = preflightFailure(checks, "enzonic");
  assert.equal(calls, 1);
  assert.equal(failure.code, "HOST_CLIENT_API_DENIED");
  assert.equal(failure.status, 403);
  assert.equal(failure.noRemoteWrite, true);
  assert.doesNotMatch(failure.message, /private response/);
});

test("timeout transitório em todos os slots tem retentativa limitada a uma", async () => {
  let calls = 0;
  const checks = await checkSlotsWithRetry([a], "python", async slots => {
    calls++;
    return slots.map(slot => ({ slot, ok: false, error: Object.assign(Error("network"), { code: "HOST_PROVIDER_TIMEOUT" }) }));
  }, { pause: async () => {} });
  assert.equal(calls, 2);
  assert.equal(preflightFailure(checks, "enzonic").noRemoteWrite, true);
});

test("pedido aprovado permite reenvio no mesmo carrinho sem nova cobrança", () => {
  const cart = { buyerId: "buyer", productId: "valtrex-sallers", approvalId: "manual:cart", status: "approved_manual_sem_pagamento", valor: 6.99 };
  assert.equal(validatePaidSetup(cart, "buyer", "valtrex-sallers").ok, true);
  assert.equal(validatePaidSetup(cart, "other", "valtrex-sallers").reason, "order_missing");
  assert.equal(validatePaidSetup({ ...cart, status: "pending_manual", approvalId: "" }, "buyer", "valtrex-sallers").reason, "payment_pending");
  const failed = afterHostingFailure(cart, { code: "HOST_PROVIDER_TIMEOUT", message: "token=secret", noRemoteWrite: true });
  assert.equal(failed.approvalId, cart.approvalId);
  assert.equal(failed.valor, cart.valor);
  assert.equal(failed.hostingErrorCode, "HOST_PROVIDER_TIMEOUT");
  assert.doesNotMatch(JSON.stringify(failed), /token=secret/);
  assert.equal(validatePaidSetup(failed, "buyer", "valtrex-sallers").ok, true);
  const uncertain = afterHostingFailure(cart, { code: "HOST_STARTUP_UNVERIFIED" });
  assert.equal(validatePaidSetup(uncertain, "buyer", "valtrex-sallers").reason, "review_required");
  assert.equal(uncertain.approvalId, cart.approvalId);
  const deployed = afterHostingSuccess(failed, "app-123");
  assert.equal(validatePaidSetup(deployed, "buyer", "valtrex-sallers").reason, "already_deployed");
});

test("reinício após início do upload mantém pedido aprovado mas bloqueia deploy duplicado", () => {
  const cart = { buyerId: "buyer", productId: "valtrex-sallers", approvalId: "manual:cart", status: "approved_manual_sem_pagamento", valor: 6.99 };
  const deploying = afterHostingStart(cart);
  assert.equal(validatePaidSetup(deploying, "buyer", "valtrex-sallers").reason, "review_required");
  assert.equal(deploying.approvalId, cart.approvalId);
  const uncertain = afterHostingFailure(deploying, { code: "HOST_PROVIDER_TIMEOUT" });
  assert.equal(validatePaidSetup(uncertain, "buyer", "valtrex-sallers").reason, "review_required");
  const contradictory = afterHostingFailure(deploying, { code: "HOST_PROVIDER_WAF_BLOCKED", noRemoteWrite: true });
  assert.equal(validatePaidSetup(contradictory, "buyer", "valtrex-sallers").reason, "review_required");
});

test("pedido só conclui se app e vínculo do cliente forem persistidos", () => {
  const record = {
    appId: "app-123", ownerId: "buyer", orderChannelId: "cart-1",
    appMarker: "app-123", userApps: ["old-app", "app-123"],
    appInfo: { id: "app-123", cliente: "buyer", orderChannelId: "cart-1" },
    expiresAt: 1792522755,
  };
  assert.equal(hasCompleteHostingRecords(record), true);
  assert.equal(hasCompleteHostingRecords({ ...record, appMarker: null }), false);
  assert.equal(hasCompleteHostingRecords({ ...record, userApps: ["old-app"] }), false);
  assert.equal(hasCompleteHostingRecords({ ...record, appInfo: { ...record.appInfo, cliente: "other" } }), false);
  assert.equal(hasCompleteHostingRecords({ ...record, expiresAt: null }), false);
});

test("falha de preflight preserva código, mas escrita remota incerta bloqueia retry", () => {
  const waf = Object.assign(Error("WAF blocked"), { code: "HOST_PROVIDER_WAF_BLOCKED", status: 403, noRemoteWrite: true });
  assert.throws(() => requireHostingSelection({ chosen: null, appId: "", preflightError: waf, remoteWriteAttempted: false }),
    error => error.code === "HOST_PROVIDER_WAF_BLOCKED" && error.noRemoteWrite === true && error.status === 403);
  assert.throws(() => requireHostingSelection({ chosen: null, appId: "", preflightError: waf, remoteWriteAttempted: true }),
    error => error.code === "HOST_PROVIDER_WAF_BLOCKED" && error.noRemoteWrite === false);
});

test("API de arquivos 404 com SFTP recusado falha no preflight antes de enviar ZIP", async () => {
  const file = path.resolve(__dirname, "../src/functions/pterodactyl.js");
  const actual = createRequire(file);
  const module = { exports: {} };
  const response = (status, body) => ({ ok: status < 400, status, headers: new Map(), text: async () => body });
  let sftpAttempts = 0;
  const fakeFetch = async url => String(url).includes("/files/list")
    ? response(404, "")
    : String(url).endsWith("/resources")
      ? response(200, JSON.stringify({ attributes: { current_state: "running", resources: {} } }))
      : String(url).endsWith("/startup")
        ? response(200, JSON.stringify({ attributes: {} }))
        : response(200, JSON.stringify({ attributes: { identifier: "server", uuid: "uuid", limits: {} } }));
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    module, require: name => name === "./providerFetch.js" ? fakeFetch
      : name === "./sftpTransport.js" ? {
          isConfigured: () => true, dependencyAvailable: () => true,
          exists: async () => { sftpAttempts++; throw Object.assign(Error("connection refused"), { code: "ECONNREFUSED" }); },
        }
      : actual(name),
    process, Buffer, console, AbortController, URL, URLSearchParams, ArrayBuffer, setTimeout, clearTimeout,
  }, { filename: file });
  const slot = { provider: "xsystem", slot: 1, serverId: "server", serverUuid: "uuid", base: "https://example.invalid", token: "fixture", runtime: "javascript" };
  const [check] = await module.exports.preflightSlots([slot], "javascript");
  assert.equal(check.ok, false);
  assert.equal(check.error.code, "HOST_FILE_TRANSPORT_UNAVAILABLE");
  assert.equal(sftpAttempts, 1);
  assert.doesNotMatch(check.error.message, /fixture|example\.invalid/);
});

test("API de arquivos transitória e SFTP recusado são diagnosticados e repetidos uma vez antes do upload", async () => {
  const file = path.resolve(__dirname, "../src/functions/pterodactyl.js");
  const actual = createRequire(file);
  const module = { exports: {} };
  const response = (status, body) => ({ ok: status < 400, status, headers: new Map(), text: async () => body });
  let sftpAttempts = 0;
  let fileApiAttempts = 0;
  const fakeFetch = async url => String(url).includes("/files/list")
    ? (fileApiAttempts++, response(503, "private response"))
    : String(url).endsWith("/resources")
      ? response(200, JSON.stringify({ attributes: { current_state: "running", resources: {} } }))
      : String(url).endsWith("/startup")
        ? response(200, JSON.stringify({ attributes: {} }))
        : response(200, JSON.stringify({ attributes: { identifier: "server", uuid: "uuid", limits: {} } }));
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    module, require: name => name === "./providerFetch.js" ? fakeFetch
      : name === "./sftpTransport.js" ? {
          isConfigured: () => true, dependencyAvailable: () => true,
          exists: async () => { sftpAttempts++; throw Object.assign(Error("connect ECONNREFUSED private.host"), { code: "ECONNREFUSED" }); },
        }
      : actual(name),
    process, Buffer, console, AbortController, URL, URLSearchParams, ArrayBuffer, setTimeout, clearTimeout,
  }, { filename: file });
  const slot = { provider: "enzonic", slot: 1, serverId: "server", serverUuid: "uuid", base: "https://example.invalid", token: "fixture", runtime: "python", deployTransport: "auto" };
  const checks = await checkSlotsWithRetry([slot], "python", module.exports.preflightSlots, { pause: async () => {} });
  const [check] = checks;
  assert.equal(check.ok, false);
  assert.equal(check.error.code, "HOST_FILE_TRANSPORT_UNAVAILABLE");
  assert.equal(check.error.fileApiCode, "HOST_PROVIDER_UNAVAILABLE");
  assert.equal(check.error.fileApiStatus, 503);
  assert.equal(check.error.transportCode, "ECONNREFUSED");
  assert.equal(check.error.transient, true);
  assert.equal(sftpAttempts, 2);
  assert.equal(fileApiAttempts, 4); // one bounded GET retry per preflight
  const failure = preflightFailure(checks, "enzonic");
  assert.equal(failure.noRemoteWrite, true);
  assert.throws(() => requireHostingSelection({ chosen: null, appId: "", preflightError: failure }), error =>
    error.code === "HOST_FILE_TRANSPORT_UNAVAILABLE" && error.fileApiStatus === 503 &&
    error.transportCode === "ECONNREFUSED" && error.noRemoteWrite === true &&
    !/private response|private\.host|fixture|example\.invalid/.test(error.message));
});

test("preflight respeita o transporte explícito e não aprova pelo transporte oposto", async () => {
  const file = path.resolve(__dirname, "../src/functions/pterodactyl.js");
  const actual = createRequire(file);
  const module = { exports: {} };
  const response = (status, body) => ({ ok: status < 400, status, headers: new Map(), text: async () => body });
  let fileApiAttempts = 0;
  let sftpAttempts = 0;
  let fileApiStatus = 200;
  let sftpRoot = false;
  const fakeFetch = async url => String(url).includes("/files/list")
    ? (fileApiAttempts++, response(fileApiStatus, JSON.stringify({ data: [] })))
    : String(url).endsWith("/resources")
      ? response(200, JSON.stringify({ attributes: { current_state: "running", resources: {} } }))
      : String(url).endsWith("/startup")
        ? response(200, JSON.stringify({ attributes: {} }))
        : response(200, JSON.stringify({ attributes: { identifier: "server", uuid: "uuid", limits: {} } }));
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    module, require: name => name === "./providerFetch.js" ? fakeFetch
      : name === "./sftpTransport.js" ? {
          isConfigured: () => true, dependencyAvailable: () => true,
          exists: async () => { sftpAttempts++; return sftpRoot; },
        }
      : actual(name),
    process, Buffer, console, AbortController, URL, URLSearchParams, ArrayBuffer, setTimeout, clearTimeout,
  }, { filename: file });
  const base = { provider: "enzonic", slot: 1, serverId: "server", serverUuid: "uuid", base: "https://example.invalid", token: "fixture", runtime: "python" };
  const [sftpOnly] = await module.exports.preflightSlots([{ ...base, deployTransport: "sftp" }], "python");
  assert.equal(sftpOnly.ok, false);
  assert.equal(sftpOnly.error.code, "HOST_FILE_TRANSPORT_UNAVAILABLE");
  assert.equal(sftpOnly.error.transportCode, "SFTP_ROOT_UNAVAILABLE");
  assert.equal(fileApiAttempts, 0);
  const [apiOnly] = await module.exports.preflightSlots([{ ...base, deployTransport: "api" }], "python");
  assert.equal(apiOnly.ok, true);
  assert.equal(fileApiAttempts, 1);
  assert.equal(sftpAttempts, 1);
  fileApiStatus = 404;
  sftpRoot = true;
  const [apiUnavailable] = await module.exports.preflightSlots([{ ...base, deployTransport: "api" }], "python");
  assert.equal(apiUnavailable.ok, false);
  assert.equal(apiUnavailable.error.statusCode, 404);
  assert.equal(sftpAttempts, 1); // explicit API mode cannot be approved by SFTP
});

test("endereço SFTP copiado com sftp:// é convertido em host simples para o SSH", async () => {
  const file = path.resolve(__dirname, "../src/functions/sftpTransport.js");
  const actual = createRequire(file);
  const module = { exports: {} };
  let connection;
  class FakeSftpClient {
    async connect(options) { connection = options; }
    async exists() { return "d"; }
    async end() {}
  }
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    module, require: name => name === "ssh2-sftp-client" ? FakeSftpClient : actual(name),
    process, Buffer, console, URL, setTimeout, clearTimeout,
  }, { filename: file });
  const configured = { provider: "enzonic", slot: 1, sftpHost: "sftp://th-bkk01.altare.global:2022", sftpUsername: "fixture", sftpPassword: "fixture" };
  assert.equal(await module.exports.exists(configured, "/"), true);
  assert.equal(connection.host, "th-bkk01.altare.global");
  assert.equal(connection.port, 2022);
  assert.equal(connection.username, "fixture");
});

test("Cloudflare 1010 é bloqueio do firewall anterior à autenticação, sem expor resposta", async () => {
  const file = path.resolve(__dirname, "../src/functions/pterodactyl.js");
  const actual = createRequire(file);
  const module = { exports: {} };
  const body = JSON.stringify({
    error_code: 1010, error_name: "browser_signature_banned", cloudflare_error: true,
    owner_action_required: true, detail: "private ray and internal details",
  });
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    module, require: name => name === "./providerFetch.js"
      ? async () => ({ ok: false, status: 403, headers: new Map(), text: async () => body })
      : actual(name),
    process, Buffer, console, AbortController, URL, URLSearchParams, ArrayBuffer, setTimeout, clearTimeout,
  }, { filename: file });
  const slot = { provider: "enzonic", slot: 1, serverId: "server", base: "https://example.invalid", token: "fixture", runtime: "python" };
  const [check] = await module.exports.preflightSlots([slot], "python");
  assert.equal(check.ok, false);
  assert.equal(check.error.code, "HOST_PROVIDER_WAF_BLOCKED");
  assert.equal(check.error.status, 403);
  const failure = preflightFailure([check], "enzonic");
  assert.equal(failure.code, "HOST_PROVIDER_WAF_BLOCKED");
  assert.equal(failure.noRemoteWrite, true);
  assert.doesNotMatch(failure.message, /private ray|fixture|example\.invalid/);
});

test("painel de teste é V2, explica o fluxo e libera nova tentativa quando não houve upload", async () => {
  const file = path.resolve(__dirname, "../src/slashCommands/testegratis.js");
  const actual = createRequire(file);
  const module = { exports: {} };
  const records = new Map();
  const db = { get: key => records.get(key), set: (key, value) => records.set(key, value), has: key => records.has(key), all: () => [] };
  const source = fs.readFileSync(file, "utf8") + "\nmodule.exports.__test = { hasTrialClaim, buildTesteGratisPanel };";
  vm.runInNewContext(source, {
    module, require: name => name.includes("/databases.js")
      ? { geral: db, produto: db, carrinhos: db, freeplan: db, perms: db, infoapps: db, expiracao: db }
      : name.includes("/emojis.js") ? { getEmoji: () => null, getComponentEmoji: (_name, fallback) => ({ name: fallback }) }
        : name.includes("/adminAuth.js") ? { isAdminUser: () => false }
          : actual(name),
    process, Buffer, console, setTimeout, clearTimeout,
  }, { filename: file });
  const { hasTrialClaim, buildTesteGratisPanel } = module.exports.__test;
  records.set("buyer_valtrex-sallers", { status: "failed", retryable: true });
  assert.equal(hasTrialClaim("buyer", "valtrex-sallers"), false);
  records.set("buyer_valtrex-sallers", { status: "failed", retryable: false });
  assert.equal(hasTrialClaim("buyer", "valtrex-sallers"), true);
  const panel = buildTesteGratisPanel();
  const json = panel.components[0].toJSON();
  assert.equal(panel.flags & 32768, 32768);
  assert.equal(json.accent_color, undefined);
  assert.match(JSON.stringify(json), /testegratis_iniciar/);
  assert.match(JSON.stringify(json), /testegratis_info/);
  let reply;
  await module.exports.handleTesteGratisInteractions({ customId: "testegratis_info", user: { id: "buyer" }, reply: async payload => { reply = payload; } });
  assert.match(JSON.stringify(reply.components[0].toJSON()), /Como testar um bot/);
});
