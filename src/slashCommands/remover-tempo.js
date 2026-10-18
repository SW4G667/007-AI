// src/slashCommands/remover-tempo.js
//
// Remove uma quantidade de dias da expiração de uma aplicação.
// Admin-only (mesma checagem de permissão usada em /reiniciar-all).

const { SlashCommandBuilder } = require("discord.js");

const { apps, infoapps, expiracao, perms } = require("../../src/functions/databases.js");
const { getEmoji } = require("../functions/emojis.js");
const { removedCard, errorCard } = require("../functions/tempoNotify.js");

const ONE_DAY_SECONDS = 24 * 60 * 60;
const MAX_DIAS = 3650; // ~10 anos, só pra evitar valores absurdos

// ── Emojis dinâmicos (do próprio bot) ───────────────────────────────────────
// IMPORTANTE: função, não constante — o cache de emojis só fica pronto depois
// do "ready" sincronizar (mesmo motivo documentado em editarproduto.js).
function E() {
  return {
    clock:    getEmoji("clock")    || "🕐",
    calendar: getEmoji("calendar") || "📅",
    minus:    getEmoji("minus")    || "➖",
    warn:     getEmoji("warn")     || "⚠️",
    check:    getEmoji("correct")  || "✅",
    wrong:    getEmoji("wrong")    || "❌",
    lock:     getEmoji("lock")     || "🔒",
    robot:    getEmoji("robot")    || "🤖",
    folder:   getEmoji("folder")   || "📁",
  };
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function hasPerm(userId) {
  try {
    if (!perms) return false;
    if (typeof perms.has === "function") return perms.has(userId);
    if (typeof perms.get === "function") return Boolean(perms.get(userId));
    if (typeof perms === "object") return Boolean(perms[userId]);
    return false;
  } catch {
    return false;
  }
}

function safeAll(db) {
  try {
    if (!db) return [];
    if (typeof db.all === "function") return db.all();
    if (Array.isArray(db)) return db;
    if (typeof db === "object") {
      return Object.entries(db).map(([ID, data]) => ({ ID, data }));
    }
    return [];
  } catch {
    return [];
  }
}

function safeDbGet(db, key, fallback = null) {
  try {
    if (!db || typeof db.get !== "function") return fallback;
    const value = db.get(key);
    return value === undefined || value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function getAppName(appId) {
  return (
    safeDbGet(infoapps, `${appId}.nome`) ||
    safeDbGet(infoapps, `${appId}.name`) ||
    "Sem nome"
  );
}

function getAppOwnerId(appId) {
  return (
    safeDbGet(infoapps, `${appId}.owner`) ||
    safeDbGet(infoapps, `${appId}.cliente`) ||
    safeDbGet(expiracao, `${appId}.owner`) ||
    null
  );
}

// Notifica o dono da aplicação por DM. Ignora silenciosamente se as DMs
// estiverem fechadas ou o usuário não puder ser encontrado.
async function notifyOwnerDM(client, appId, { appName, dias, result }) {
  try {
    const ownerId = getAppOwnerId(appId);
    if (!ownerId) return false;

    const user = await client.users.fetch(ownerId);

    await user.send(
      removedCard({
        appName,
        appId,
        dias,
        novaDataUnix: result.newExpireUnix,
        alreadyExpired: result.alreadyExpired,
      })
    );
    return true;
  } catch {
    return false;
  }
}

function formatDateFromUnix(unix) {
  const dt = new Date(unix * 1000);
  const dd = String(dt.getDate()).padStart(2, "0");
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const yyyy = dt.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

// Remove `dias` dias da expiração da app. Se a app ainda não tiver expiração
// registrada, usa "agora" como base (assim o comando também funciona pra
// "adiantar" o vencimento de uma app recém-criada / sem data salva).
function removeDaysFromApp(appId, dias) {
  const nowUnix = Math.floor(Date.now() / 1000);
  const currentExpire = Number(expiracao.get(`${appId}.expiracao`) || 0);
  const hadExpiracao = currentExpire > 0;

  const baseUnix = hadExpiracao ? currentExpire : nowUnix;
  const newExpireUnix = baseUnix - dias * ONE_DAY_SECONDS;

  expiracao.set(`${appId}.expiracao`, newExpireUnix);
  expiracao.set(`${appId}.dias`, formatDateFromUnix(newExpireUnix));

  // Reseta os avisos de expiração — como a data mudou, os avisos antigos
  // (1 dia / 10h / 5h restantes) não fazem mais sentido e precisam poder
  // disparar de novo caso a nova data caia dentro dessas janelas.
  expiracao.set(`${appId}.avisado1d`, false);
  expiracao.set(`${appId}.avisado10h`, false);
  expiracao.set(`${appId}.avisado5h`, false);

  return {
    hadExpiracao,
    previousExpireUnix: hadExpiracao ? currentExpire : null,
    newExpireUnix,
    alreadyExpired: newExpireUnix <= nowUnix,
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("remover-tempo")
    .setDescription("Remove uma quantidade de dias da expiração de uma aplicação.")
    .addStringOption((option) =>
      option
        .setName("appid")
        .setDescription("ID da aplicação")
        .setRequired(true)
        .setAutocomplete(true)
    )
    .addIntegerOption((option) =>
      option
        .setName("dias")
        .setDescription("Quantidade de dias a remover")
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(MAX_DIAS)
    ),

  async autocomplete(interaction) {
    try {
      if (!hasPerm(interaction.user.id)) {
        return await interaction.respond([{ name: "Sem permissão", value: "no-perms" }]);
      }

      const focused = String(interaction.options.getFocused() || "").toLowerCase();

      const allIds = safeAll(apps)
        .map((a) => String(a?.ID ?? a?.id ?? a ?? "").trim())
        .filter(Boolean);

      const choices = allIds
        .filter((id) => {
          const nome = String(getAppName(id)).toLowerCase();
          return id.toLowerCase().includes(focused) || nome.includes(focused);
        })
        .slice(0, 25)
        .map((id) => {
          const nome = getAppName(id);
          const exp = Number(expiracao.get(`${id}.expiracao`) || 0);
          const formatada = exp ? formatDateFromUnix(exp) : "Sem data";

          return {
            name: `${nome} - ${id} | Expira: ${formatada}`.slice(0, 100),
            value: id,
          };
        });

      return await interaction.respond(
        choices.length ? choices : [{ name: "Nenhuma aplicação encontrada", value: "no-apps" }]
      );
    } catch (err) {
      console.error("Erro autocomplete remover-tempo:", err);
      try {
        return await interaction.respond([{ name: "❌ Erro ao carregar aplicações", value: "no-apps" }]);
      } catch {
        return;
      }
    }
  },

  async execute(interaction) {
    try {
      if (!hasPerm(interaction.user.id)) {
        return await interaction.reply({
          ...errorCard({
            title: "Sem permissões",
            description: "Você não tem permissão para usar este comando."
          }),
          ephemeral: true,
        });
      }

      const appId = interaction.options.getString("appid");
      const dias = interaction.options.getInteger("dias");

      if (appId === "no-apps" || appId === "no-perms" || !apps.has(appId)) {
        return await interaction.reply({
          ...errorCard({
            title: "Aplicação inválida",
            description: "A aplicação informada não existe ou não foi encontrada."
          }),
          ephemeral: true,
        });
      }

      const appName = getAppName(appId);

      const result = removeDaysFromApp(appId, dias);

      const dmEnviada = await notifyOwnerDM(interaction.client, appId, { appName, dias, result });

      return await interaction.reply({
        ...removedCard({
          appName,
          appId,
          dias,
          novaDataUnix: result.newExpireUnix,
          alreadyExpired: result.alreadyExpired,
          dmEnviada,
        }),
        ephemeral: true,
      });
    } catch (err) {
      console.error("[remover-tempo] Erro ao remover tempo da aplicação:", err);

      const msg = err?.message
        ? `\`${String(err.message).slice(0, 1500)}\``
        : "`Erro desconhecido`";

      const errorPayload = errorCard({
        title: "Erro ao remover tempo",
        description: msg,
      });

      try {
        if (interaction.deferred || interaction.replied) {
          return await interaction.editReply(errorPayload);
        }

        return await interaction.reply({ ...errorPayload, ephemeral: true });
      } catch (e) {
        console.error("[remover-tempo] Falha ao enviar/editar reply de erro:", e);
        return;
      }
    }
  },
};