"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolvePanelRuntime, safePanelHostError } = require("../src/events/interactionCreate/interactionCreate.js");

const NOW = 1_800_000_000_000;
const base = {
  provider: "enzonic",
  hasPteroSlot: true,
  persistedRuntime: "online",
  persistedAt: NOW - 60_000,
  now: NOW,
};

test("fresh app heartbeat confirms Online even if resource API times out", () => {
  const result = resolvePanelRuntime({ ...base, heartbeatOnline: true, hostProbeFailed: true });
  assert.equal(result.runtimeState, "online");
  assert.equal(result.runtimeDetail, "conexão com o Discord confirmada");
  assert.equal(result.processRunning, true);
});

test("provider timeout without a fresh heartbeat stays uncertain, not Error or Online", () => {
  const result = resolvePanelRuntime({ ...base, heartbeatOnline: false, hostProbeFailed: true });
  assert.equal(result.runtimeState, "unavailable");
  assert.match(result.runtimeDetail, /hospedagem indisponível para consulta/);
  assert.match(result.runtimeDetail, /último registro online/);
  assert.equal(result.processRunning, true); // Avoid a duplicate Start while status is unknown.
});

test("a running shared container alone cannot confirm this application's Discord connection", () => {
  const result = resolvePanelRuntime({
    ...base, statusData: { state: "running" }, statusValue: "running", heartbeatOnline: false,
  });
  assert.equal(result.runtimeState, "unconfirmed");
  assert.match(result.runtimeDetail, /aguardando heartbeat recente/);
});

test("explicit stopped state takes precedence over a heartbeat from just before stopping", () => {
  const result = resolvePanelRuntime({
    ...base, statusData: { state: "stopped" }, statusValue: "stopped", heartbeatOnline: true,
  });
  assert.equal(result.runtimeState, "offline");
  assert.equal(result.processRunning, false);
});

test("confirmed provider failure and broken hosting mapping still show Error", () => {
  const failed = resolvePanelRuntime({
    ...base, statusData: { state: "error" }, statusValue: "error", heartbeatOnline: false,
  });
  const broken = resolvePanelRuntime({ ...base, mappingError: true, heartbeatOnline: false });
  assert.equal(failed.runtimeState, "error");
  assert.equal(broken.runtimeState, "error");
});

test("a recent local start remains Iniciando while hosting is unreachable", () => {
  const result = resolvePanelRuntime({
    ...base, persistedRuntime: "starting", persistedAt: NOW - 20_000, hostProbeFailed: true,
  });
  assert.equal(result.runtimeState, "starting");
});

test("host timeout keeps a safe diagnostic code without exposing the provider response", () => {
  assert.deepEqual(safePanelHostError({ code: "HOST_PROVIDER_TIMEOUT", message: "private provider response" }), {
    code: "HOST_PROVIDER_TIMEOUT", status: null,
  });
});
