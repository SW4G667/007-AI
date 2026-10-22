"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MessageFlags } = require("discord.js");
const { produto } = require("../src/functions/databases.js");
const { defaultPlanInfo, planInfoText, buildInfoAnnouncement, buildPublicPlanComponents } = require("../src/slashCommands/panel.js");
const compras = require("../src/events/interactionCreate/compras.js");

function allText(payload) {
  const visit = (item) => [item.content || "", ...(item.components || []).flatMap(visit)];
  return (payload.components || []).flatMap((component) => visit(component.toJSON())).join("\n");
}

for (const [id, profile, specific] of [
  ["valtrex-buxx", "robux", "Game Pass"],
  ["valtrex-sallers", "sales", "Produtos e vitrine"],
]) {
  test(`Saiba Mais de ${id} apresenta recursos próprios após reconhecer o clique`, async () => {
    const previous = produto.get;
    const data = { profileKey: profile, diario: 0, mensal: 6.99, trimensal: 0, anual: 0 };
    produto.get = function (key, ...rest) {
      if (key === id) return data;
      if (key.startsWith(`${id}.`)) return data[key.slice(id.length + 1)];
      return previous.call(this, key, ...rest);
    };
    const calls = [];
    const interaction = {
      customId: `planinfo:${id}`,
      isButton: () => true,
      isStringSelectMenu: () => false,
      isModalSubmit: () => false,
      deferReply: async (payload) => calls.push(["defer", payload]),
      editReply: async (payload) => calls.push(["edit", payload]),
      reply: async () => { throw new Error("O clique deve usar deferReply primeiro"); },
    };
    try {
      await compras.execute(interaction, {});
      assert.deepEqual(calls.map(([operation]) => operation), ["defer", "edit"]);
      assert.equal(calls[0][1].flags, MessageFlags.Ephemeral);
      assert.equal(calls[1][1].flags, MessageFlags.IsComponentsV2);
      assert.deepEqual(calls[1][1].allowedMentions, { parse: [] });
      const text = allText(calls[1][1]);
      assert.match(text, new RegExp(specific));
      assert.match(text, /R\$\s*6,99/);
      assert.match(text, /disponibilidade|hospedagem/i);
      assert.ok(text.length < 4000);

      const publicElements = buildPublicPlanComponents(id).flatMap((component) => {
        const json = component.toJSON();
        return [json, ...(json.components || [])];
      });
      assert.equal(publicElements.filter((item) => item.type === 2).length, 2);
      assert.equal(publicElements.some((item) => item.type === 17), false);
    } finally {
      produto.get = previous;
    }
  });
}

test("informações de Buxx e Sallers são distintas e não prometem uptime garantido", () => {
  const robux = defaultPlanInfo("robux");
  const sales = defaultPlanInfo("sales");
  assert.notEqual(robux, sales);
  assert.match(robux, /Robux e Gamepasses/);
  assert.match(sales, /produtos digitais/);
  assert.doesNotMatch(`${robux}\n${sales}`, /100% segura|processamento 24\/7/i);
});

test("texto personalizado da loja é preservado sem ocultar a apresentação do bot", () => {
  const info = planInfoText("sales", "Promoção definida pelo administrador.");
  assert.match(info, /Produtos e vitrine/);
  assert.match(info, /Promoção definida pelo administrador/);
  assert.ok(info.length < 4000);
  const previous = produto.get;
  produto.get = function (key, ...rest) {
    if (key === "valtrex-sallers") return { planPublicInfo: "Promoção definida pelo administrador.", mensal: 6.99 };
    return previous.call(this, key, ...rest);
  };
  try {
    const content = buildInfoAnnouncement("sales", null).flatMap((component) => {
      const json = component.toJSON();
      return [json, ...(json.components || [])];
    }).map((item) => item.content || "").join("\n");
    assert.match(content, /Produtos e vitrine/);
    assert.match(content, /Promoção definida pelo administrador/);
  } finally {
    produto.get = previous;
  }
});
