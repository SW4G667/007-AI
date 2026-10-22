"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panelFailure, safePanelHostError } = require("../src/events/interactionCreate/interactionCreate.js");

test("painel de aplicação não envia mensagem, caminho nem corpo bruto da API ao cliente", () => {
  const secret = "hydro_TEST_SECRET_12345678901234567890";
  const path = "/home/container/private/config.json";
  const error = Object.assign(new Error(`Authorization: Bearer ${secret}; file=${path}; body={\"token\":\"${secret}\"}`), {
    code: secret,
    status: 502,
    response: { data: { token: secret } },
    path,
  });
  const failure = panelFailure(error, "PANEL-TEST123");
  const visible = JSON.stringify(failure);
  assert.match(failure.description, /Código de suporte: `PANEL-TEST123`/);
  assert.equal(failure.log.status, 502);
  assert.equal(failure.log.code, "HOST_QUERY_FAILED");
  assert.doesNotMatch(visible, /hydro_TEST_SECRET|Authorization|\/home\/container|config\.json|Bearer/);
});

test("painel registra somente códigos de falha conhecidos", () => {
  assert.deepEqual(safePanelHostError({ code: "ETIMEDOUT", status: 0 }), { code: "ETIMEDOUT", status: null });
  assert.deepEqual(safePanelHostError({ code: "token-from-provider", response: { status: 429 } }), { code: "HOST_QUERY_FAILED", status: 429 });
});
