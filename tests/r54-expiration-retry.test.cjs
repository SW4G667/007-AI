"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const retry = require("../src/functions/expirationRetry.js");
const { stopShardCloudConfirmed } = require("../src/events/client/expiracao.event.js");

function database() {
  const values = new Map();
  return {
    get: key => values.get(key),
    set: (key, value) => values.set(key, value),
    delete: key => values.delete(key),
  };
}

test("expiração: falhas de parada usam backoff persistido e sucesso limpa a fila", () => {
  const db = database();
  const now = 1_000_000;
  const first = retry.failed(db, "app", "stop", now, () => 0.5);
  assert.equal(first.delayMs, 60_000);
  assert.equal(retry.isDue(db, "app", "stop", now + 59_999), false);
  assert.equal(retry.isDue(db, "app", "stop", now + 60_000), true);
  const second = retry.failed(db, "app", "stop", now + 60_000, () => 0.5);
  assert.equal(second.delayMs, 120_000);
  retry.succeeded(db, "app", "stop");
  assert.equal(db.get("app.stopRetryAttempts"), undefined);
  assert.equal(retry.isDue(db, "app", "stop", now), true);
});

test("expiração: exclusão final não volta a chamar a API a cada varredura de 15 segundos", () => {
  const db = database();
  const now = 2_000_000;
  const first = retry.failed(db, "app", "finalDelete", now, () => 0.5);
  assert.equal(first.delayMs, 30_000);
  assert.equal(retry.isDue(db, "app", "finalDelete", now + 15_000), false);
  const second = retry.failed(db, "app", "finalDelete", first.retryAt, () => 0.5);
  assert.equal(second.delayMs, 60_000);
  assert.ok(retry.delayFor("finalDelete", 20, () => 1) <= 36 * 60_000);
});

test("ShardCloud: parada já observada não envia comando duplicado", async () => {
  let writes = 0;
  const result = await stopShardCloudConfirmed("app", "token", {
    getStatus: async () => ({ status: "stopped" }),
    setStatus: async () => { writes++; },
  });
  assert.equal(result.ok, true);
  assert.equal(writes, 0);
});

test("ShardCloud: a resposta do comando de parada não substitui confirmação de estado", async () => {
  let writes = 0;
  const api = {
    getStatus: async () => ({ status: "running" }),
    setStatus: async () => { writes++; },
    waitForStatus: async () => { throw Object.assign(new Error("timeout"), { code: "SHARDCLOUD_STATUS_TIMEOUT" }); },
  };
  await assert.rejects(stopShardCloudConfirmed("app", "token", api), error => error.code === "SHARDCLOUD_STATUS_TIMEOUT");
  assert.equal(writes, 1);
  api.waitForStatus = async () => ({ ok: false, status: "running" });
  await assert.rejects(stopShardCloudConfirmed("app", "token", api), error => error.code === "HOST_STOP_UNCONFIRMED");
  api.waitForStatus = async () => ({ ok: true, status: "stopped" });
  assert.equal((await stopShardCloudConfirmed("app", "token", api)).stopped, true);
});
