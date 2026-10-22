"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const discord = require("discord.js");
const { isCommandsPanelMessage, isProtectedCommandsPanel } = require("../src/functions/publicPanelIdentity.js");

function centralMessage(id = "central") {
  return {
    id,
    author: { id: "manager" },
    components: [{ components: [
      { customId: "apps_open_user_apps" },
      { customId: "public_renovar" },
      { customId: "public_resgatar_key" },
    ] }],
  };
}

test("a central é reconhecida pelos botões e pelo ID salvo; uma vitrine não é central", () => {
  const central = centralMessage();
  const store = { get: key => ({ canal_comandos_channel_id: "channel", canal_comandos_msg_id: "central" })[key] };
  assert.equal(isCommandsPanelMessage(central), true);
  assert.equal(isProtectedCommandsPanel(central, "channel", store), true);
  assert.equal(isProtectedCommandsPanel({ id: "central", components: [] }, "channel", store), true);
  assert.equal(isCommandsPanelMessage({ components: [{ customId: "planbuy:valtrex-sallers:x" }] }), false);
  const rendered = new discord.ContainerBuilder().addActionRowComponents(
    new discord.ActionRowBuilder().addComponents(
      new discord.ButtonBuilder().setCustomId("apps_open_user_apps").setLabel("Gerenciar").setStyle(discord.ButtonStyle.Primary),
      new discord.ButtonBuilder().setCustomId("public_renovar").setLabel("Renovar").setStyle(discord.ButtonStyle.Secondary),
    ),
  );
  assert.equal(isCommandsPanelMessage({ components: [rendered.toJSON()] }), true);
});

test("sincronização de planos não edita nem apaga a central se o ID antigo colidir", async () => {
  const { geral, produto } = require("../src/functions/databases.js");
  const { refreshPublishedPlanPanels } = require("../src/slashCommands/panel.js");
  const oldGeneralGet = geral.get, oldGeneralSet = geral.set, oldProductGet = produto.get;
  const values = new Map([
    ["canal_comandos_channel_id", "channel"], ["canal_comandos_msg_id", "central"],
    ["plan_channel_sales", "channel"], ["plan_message_sales", "central"],
  ]);
  geral.get = key => values.get(key);
  geral.set = (key, value) => values.set(key, value);
  produto.get = key => key === "valtrex-sallers" ? { profileKey: "sales", mensal: 6.99 } : undefined;
  let edited = 0, deleted = 0, sent = 0;
  const central = { ...centralMessage(), edit: async () => edited++, delete: async () => deleted++ };
  const channel = {
    id: "channel", client: { user: { id: "manager" } },
    messages: { fetch: async () => central },
    send: async payload => { payload.components.forEach(item => item.toJSON()); sent++; return { id: "new-plan" }; },
  };
  try {
    const updated = await refreshPublishedPlanPanels({ channels: { fetch: async () => channel } });
    assert.equal(updated, 1);
    assert.equal(sent, 1);
    assert.equal(edited, 0);
    assert.equal(deleted, 0);
    assert.equal(values.get("plan_message_sales"), "new-plan");
    assert.equal(values.get("canal_comandos_msg_id"), "central");
  } finally {
    geral.get = oldGeneralGet; geral.set = oldGeneralSet; produto.get = oldProductGet;
  }
});

test("limpeza de vitrines antigas preserva a central no mesmo canal", async () => {
  const product = { profileKey: "sales" };
  const values = {
    plan_message_sales: "central",
    canal_comandos_channel_id: "channel",
    canal_comandos_msg_id: "central",
  };
  const geral = { get: key => values[key], set: (key, value) => { values[key] = value; } };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/slashCommands/enviarmensagem.js"), "utf8"), {
    module,
    require: name => {
      if (name === "discord.js") return discord;
      if (name === "@discordjs/builders") return require("@discordjs/builders");
      if (name.includes("/databases")) return { produto: { get: () => product, has: () => true }, perms: { has: () => true }, geral, infoapps: {} };
      if (name.includes("/emojis")) return { getEmoji: () => "🛒" };
      if (name.includes("/publicPanelIdentity")) return require("../src/functions/publicPanelIdentity.js");
      if (name === "./panel.js") return { buildPublicPlanPayload: () => ({
        components: [new discord.ActionRowBuilder().addComponents(
          new discord.StringSelectMenuBuilder().setCustomId("planbuy:valtrex-sallers:x")
            .setPlaceholder("Plano").addOptions({ label: "Mensal", value: "mensal" }))],
        flags: discord.MessageFlags.IsComponentsV2,
      }) };
      throw Error(name);
    },
    console, Date, Map,
  });
  let centralDeleted = 0, oldPlanDeleted = 0;
  const central = { ...centralMessage(), delete: async () => centralDeleted++ };
  const oldPlan = {
    id: "old-plan", author: { id: "manager" },
    components: [{ customId: "planbuy:valtrex-sallers:old" }],
    delete: async () => oldPlanDeleted++,
  };
  const channel = {
    id: "channel", client: { user: { id: "manager" } },
    send: async () => ({ id: "new-plan" }),
    messages: { fetch: async () => new Map([["central", central], ["old-plan", oldPlan]]) },
  };
  await module.exports.execute({
    user: { id: "owner" }, options: { getString: () => "valtrex-sallers" }, channel,
    deferReply: async () => {}, editReply: async () => {},
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(centralDeleted, 0);
  assert.equal(oldPlanDeleted, 1);
  assert.equal(values.plan_message_sales, "new-plan");
  assert.equal(values.canal_comandos_msg_id, "central");
});
