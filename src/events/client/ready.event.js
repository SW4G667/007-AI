"use strict";

const { ActivityType } = require("discord.js");
const { syncEmojis } = require("../../functions/emojis.js");
const { cleanupCartsOnStartup } = require("../interactionCreate/compras.js");
const { initGiveawayScheduler } = require("../../functions/communitySystems.js");
const config = require("../../../config.json");
const { geral } = require("../../functions/databases.js");
const { refreshConfiguredPanel } = require("../../slashCommands/canal-comandos.js");
const { refreshConfiguredTrialPanel } = require("../../slashCommands/testegratis.js");

function normalizeStatus(value) {
  const status = String(value || "online").trim().toLowerCase();
  return ["online", "idle", "dnd", "invisible"].includes(status) ? status : "online";
}

function normalizeStreamName(value) {
  const raw = String(value || "").trim();
  if (!raw || /astro\s*(manager|solution)/i.test(raw) || /zenyx/i.test(raw)) {
    return "Valtrex Manager | /panel";
  }
  return raw.slice(0, 128);
}

function getManagerDescription() {
  return String(
    geral.get("manager_app_description") ||
    "VALTREX MANAGER\nPowered by Valtrex"
  ).trim().slice(0, 400);
}

function applyManagerPresence(client) {
  const streamName = normalizeStreamName(
    geral.get("manager_stream_name") ||
    process.env.MANAGER_STREAM_NAME ||
    "Valtrex Manager | /panel"
  );
  const streamUrl = String(
    geral.get("manager_stream_url") ||
    process.env.MANAGER_STREAM_URL ||
    "https://www.twitch.tv/discord"
  ).trim();
  const status = normalizeStatus(geral.get("manager_status") || process.env.MANAGER_STATUS);

  const activity = {
    name: streamName,
    type: ActivityType.Streaming,
    url: /^https?:\/\//i.test(streamUrl) ? streamUrl : "https://www.twitch.tv/discord",
  };

  client.user.setPresence({ activities: [activity], status });
  console.log(`[PERFIL] Streaming ativo: ${streamName} • status ${status}`);
}

async function applyManagerApplicationProfile(client) {
  const description = getManagerDescription();
  try {
    await client.rest.patch("/applications/@me", { body: { description } });
    console.log("[PERFIL] Bio da aplicação sincronizada.");
    return true;
  } catch (error) {
    // Algumas aplicações/contas podem não permitir alterar a descrição pela
    // API. Isso nunca deve derrubar o Manager nem atrasar as interações.
    console.warn("[PERFIL] Bio não pôde ser sincronizada pela API:", error?.message || error);
    return false;
  }
}

module.exports = {
  name: "clientReady",
  once: true,
  async execute(client) {
    // O /panel monta menus a partir do cache de emojis. Conferir a aplicação
    // antes das tarefas de startup evita abrir o primeiro menu com Unicode.
    try {
      const discordToken = String(process.env.DISCORD_TOKEN || config.botToken || "").trim();
      if (discordToken) {
        await syncEmojis(discordToken, client.user.id, {
          guildId: client.guilds?.cache?.first?.()?.id || "",
        });
      }
    } catch (error) {
      console.error("[Emojis] Sincronização prioritária falhou:", error?.message || error);
    }

    try {
      await cleanupCartsOnStartup(client);
    } catch (e) {
      console.error("[CARRINHO][BOOT] Erro na limpeza:", e?.message || e);
    }

    try {
      await initGiveawayScheduler(client);
    } catch (e) {
      console.error("[SORTEIOS][BOOT] Erro ao restaurar sorteios:", e?.message || e);
    }

    console.log(`[LOG] Estou online na aplicação: ${client.user.username}`);

    try {
      await refreshConfiguredPanel(client);
      await refreshConfiguredTrialPanel(client);
    } catch (e) {
      console.warn("[CENTRAL] Falha ao atualizar painel salvo:", e?.message || e);
    }

    try {
      applyManagerPresence(client);
      applyManagerApplicationProfile(client).catch(() => {});

      const timer = setInterval(() => {
        if (client.isReady()) {
          try { applyManagerPresence(client); } catch (_) {}
        }
      }, 15 * 60 * 1000);
      timer.unref?.();
    } catch (e) {
      console.error("[PERFIL] Falha ao aplicar presença:", e?.message || e);
    }

  },
};

module.exports.applyManagerPresence = applyManagerPresence;
module.exports.applyManagerApplicationProfile = applyManagerApplicationProfile;
