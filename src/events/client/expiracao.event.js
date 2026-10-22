"use strict";

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
  AttachmentBuilder,
  Client,
  GatewayIntentBits,
} = require("discord.js");

const axios = require("axios");
const moment = require("moment");
const fs = require("fs");
const { getEmoji, loadEmojiCache } = require("../../../src/functions/emojis.js");
const path = require("path");
const shardcloud = require("../../../src/functions/shardcloud.js");
const { withKeyLock } = require("../../../src/functions/asyncLocks.js");
const expirationRetry = require("../../../src/functions/expirationRetry.js");

const {
  geral,
  produto,
  apps,
  appsuser,
  expiracao,
  infoapps,
} = require("../../../src/functions/databases.js");

const _config = require("../../../databases/config.json");
const {
  CAMPOSCLOUD_API_BASE,
  getCamposCloudToken,
  requestLegacyResult,
  getApplicationBackup,
} = require("../../../src/functions/camposcloud.js");

// =====================================
// API KEYS
// =====================================
const CAMPOSCLOUD_TOKEN =
  getCamposCloudToken() ||
  process.env.CAMPOSCLOUD_API_KEY ||
  geral.get("camposcloud_token") ||
  geral.get("camposcloud_api_key") ||
  geral.get("apikey") ||
  "";

const VERTRA_API_KEY =
  process.env.VERTRA_API_KEY ||
  geral.get("vertra_api_key") ||
  "";

// =====================================
// =====================================
// CANAIS DE LOG
// Cada tipo de evento usa seu canal dedicado configurado no painel.
// Chaves salvas pelo painel:
//   log_expiracao_id → avisos de expiração, carência, remoção
//   logsbackup       → backups de aplicações
//   log_channel_id   → log geral (fallback universal)
// =====================================

function getExpirationChannelId() {
  return (
    geral.get("log_expiracao_id") ||
    geral.get("recovery_channel_id") ||
    geral.get("log_channel_id") ||
    "1473042676285968547"
  );
}

function getBackupChannelId() {
  return (
    geral.get("logsbackup") ||
    geral.get("log_expiracao_id") ||
    geral.get("log_channel_id") ||
    "1473042676285968547"
  );
}

const WARNING_INTERVAL = 15_000;
const EXPIRATION_INTERVAL = 15_000;

const GRACE_PERIOD_SECONDS = 0; // acesso suspenso no vencimento
const RECOVERY_PERIOD_SECONDS = 7 * 24 * 60 * 60; // arquivos preservados por 7 dias
const GRACE_WARNING_EVERY_SECONDS = 30 * 60; // 30 min

function calculateRecoveryUntil(expiration, saved = 0) {
  return Math.max(Number(saved) || 0, Number(expiration) + RECOVERY_PERIOD_SECONDS);
}

// Apenas 1 aviso de pré-vencimento por aplicação (nenhuma ação é tomada
// nessa fase, só o aviso).
const WARNING_STEPS_DEFAULT = [
  { key: "warn_2h", label: "2 horas", seconds: 2 * 60 * 60 },
];

const WARNING_STEPS_TRIAL_30M = [
  { key: "warn_5m", label: "5 minutos", seconds: 5 * 60 },
];

const BACKUP_DIR = path.join(process.cwd(), "backups_vertra");

// =========================
// HELPERS
// =========================
function ensureBackupDir() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }
  } catch (err) {
    console.error("[EXPIRACAO] Falha ao criar pasta de backup:", err);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowEpoch() {
  return Math.floor(Date.now() / 1000);
}

function normalize(value) {
  if (value == null) return null;
  const v = String(value).trim();
  if (!v.length) return null;

  const invalids = ["null", "undefined", "false", "0", "none", "n/a"];
  if (invalids.includes(v.toLowerCase())) return null;

  return v;
}

function providerLabel(provider) {
  const p = String(provider || "").toLowerCase();

  if (p === "shardcloud") return "ShardCloud";
  if (p === "vertra" || p === "vertracloud") return "Vertra";
  if (p === "camposcloud" || p === "camposcloud") return "CamposCloud";
  return "Desconhecido";
}

function safeGet(db, key, fallback = null) {
  try {
    const value = db.get(key);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function safeSet(db, key, value) {
  try {
    db.set(key, value);
    return true;
  } catch (err) {
    console.error(`[EXPIRACAO] Erro ao salvar ${key}:`, err);
    return false;
  }
}

function safeDelete(db, key) {
  try {
    db.delete(key);
    return true;
  } catch {
    return false;
  }
}

async function stopShardCloudConfirmed(appId, token, api = shardcloud) {
  let current = null;
  try {
    current = await api.getStatus(appId, { token });
  } catch (error) {
    // Uma falha de leitura não prova que o bot parou. Tentamos a ação e
    // exigimos uma confirmação posterior da API.
    if (Number(error?.status || 0) === 404) throw error;
  }
  if (String(current?.status || current?.state || "").toLowerCase() === "stopped") {
    return { ok: true, stopped: true, confirmedBy: "status" };
  }
  await api.setStatus(appId, "stop", { token });
  const observed = await api.waitForStatus(appId, {
    token, wanted: ["stopped"], timeoutMs: 30_000, intervalMs: 1_000,
  });
  if (observed?.ok !== true || String(observed?.status || "").toLowerCase() !== "stopped") {
    const error = new Error("A ShardCloud não confirmou que a aplicação parou.");
    error.code = "HOST_STOP_UNCONFIRMED";
    throw error;
  }
  return { ok: true, stopped: true, confirmedBy: "status" };
}

function getSavedProvider(appId) {
  return String(
    safeGet(infoapps, `${appId}.provedor`, "") ||
      safeGet(infoapps, `${appId}.provider`, "") ||
      safeGet(expiracao, `${appId}.provedor`, "") ||
      safeGet(expiracao, `${appId}.provider`, "")
  )
    .trim()
    .toLowerCase();
}

function getShardCloudRemoteId(appId) {
  return String(
    safeGet(infoapps, `${appId}.remoteAppId`, "") ||
    safeGet(infoapps, `${appId}.shardcloudAppId`, "") ||
    appId
  ).trim();
}

function getShardCloudAuthForApp(appId) {
  const slot = Number(
    safeGet(infoapps, `${appId}.shardSlot`, null) ||
    safeGet(infoapps, `${appId}.providerSlot`, 1) ||
    1
  );
  const auth = shardcloud.getTokenForSlot(slot);
  if (!auth?.token) {
    const error = new Error(`API da ShardCloud do slot ${slot} não configurada.`);
    error.code = "SHARDCLOUD_TOKEN_MISSING";
    throw error;
  }
  return auth;
}

function inferPlanType(appId) {
  const raw = String(
    safeGet(expiracao, `${appId}.planType`, "") ||
      safeGet(infoapps, `${appId}.planType`, "") ||
      safeGet(infoapps, `${appId}.plano`, "") ||
      safeGet(infoapps, `${appId}.plan`, "") ||
      safeGet(infoapps, `${appId}.tipoPlano`, "") ||
      safeGet(infoapps, `${appId}.tipo`, "")
  )
    .trim()
    .toLowerCase();

  if (raw.includes("free") || raw.includes("gratis") || raw.includes("grátis")) return "free";
  if (raw.includes("diar")) return "diario";
  if (raw.includes("anual")) return "anual";
  if (raw.includes("trimes") || raw.includes("trimen")) return "trimestral";
  return "mensal";
}

function getPlanLabel(planType) {
  const p = String(planType || "").toLowerCase();
  if (p === "free") return "Free";
  if (p === "diario") return "Diário";
  if (p === "trimestral") return "Trimestral";
  if (p === "anual") return "Anual";
  return "Mensal";
}

function getRenewPlanForApp(appId) {
  const current = inferPlanType(appId);

  if (current === "free") return { planType: "mensal", days: 30, label: "Mensal" };
  if (current === "diario") return { planType: "diario", days: 1, label: "Diário" };
  if (current === "trimestral") return { planType: "trimestral", days: 90, label: "Trimestral" };
  if (current === "anual") return { planType: "anual", days: 365, label: "Anual" };

  return { planType: "mensal", days: 30, label: "Mensal" };
}

function getAppName(appId) {
  return (
    safeGet(infoapps, `${appId}.nome`) ||
    safeGet(infoapps, `${appId}.name`) ||
    safeGet(infoapps, `${appId}.appname`) ||
    "—"
  );
}

function getAppClientId(appId) {
  return (
    safeGet(infoapps, `${appId}.cliente`) ||
    safeGet(infoapps, `${appId}.owner`) ||
    safeGet(infoapps, `${appId}.userid`) ||
    safeGet(infoapps, `${appId}.userId`) ||
    safeGet(expiracao, `${appId}.cliente`) ||
    safeGet(expiracao, `${appId}.owner`) ||
    null
  );
}

function getAppServerId(appId) {
  return safeGet(infoapps, `${appId}.serverId`) || safeGet(expiracao, `${appId}.serverId`) || null;
}

function getAppBotId(appId) {
  return safeGet(infoapps, `${appId}.botId`) || safeGet(expiracao, `${appId}.botId`) || null;
}

function getAppToken(appId) {
  return (
    normalize(safeGet(infoapps, `${appId}.token`)) ||
    normalize(safeGet(infoapps, `${appId}.botToken`)) ||
    normalize(safeGet(expiracao, `${appId}.token`)) ||
    null
  );
}

function getAppType(appId) {
  return safeGet(infoapps, `${appId}.tipo`) || "—";
}

function getProductName(appId) {
  const productId = safeGet(infoapps, `${appId}.idproduto`);
  if (!productId) return "—";

  return (
    safeGet(produto, `${productId}.titulo`) ||
    safeGet(produto, `${productId}.nome`) ||
    safeGet(produto, `${productId}.name`) ||
    "—"
  );
}

function getExpirationEpochFromAppId(appId) {
  try {
    const rawEpoch = safeGet(expiracao, `${appId}.expiracao`);
    if (rawEpoch && Number.isFinite(Number(rawEpoch))) {
      return Number(rawEpoch);
    }

    const data = safeGet(expiracao, `${appId}.data`) || safeGet(expiracao, `${appId}.dias`);

    if (data) {
      const parsed1 = moment(data, "DD/MM/YYYY HH:mm:ss", true);
      if (parsed1.isValid()) return parsed1.unix();

      const parsed2 = moment(data, "DD/MM/YYYY", true);
      if (parsed2.isValid()) return parsed2.unix();
    }

    return null;
  } catch {
    return null;
  }
}

function getGraceUntil(appId, expEpoch = null) {
  const base = Number(expEpoch || getExpirationEpochFromAppId(appId) || 0);
  if (!base) return 0;
  const computed = base + GRACE_PERIOD_SECONDS;
  if (Number(safeGet(expiracao, `${appId}.graceUntil`, 0)) !== computed) safeSet(expiracao, `${appId}.graceUntil`, computed);
  return computed;
}

function getRecoveryUntil(appId, expEpoch = null) {
  const saved = Number(safeGet(expiracao, `${appId}.recoveryUntil`, 0));
  const expiration = Number(expEpoch || getExpirationEpochFromAppId(appId) || 0);
  if (!expiration) return saved || 0;
  // Migração segura: nunca encurtar um prazo anteriormente prometido.
  const computed = calculateRecoveryUntil(expiration, saved);
  if (saved !== computed) safeSet(expiracao, `${appId}.recoveryUntil`, computed);
  return computed;
}

function getAppLifecycleStatus(appId, expEpoch = null) {
  const now = nowEpoch();
  const expiration = Number(expEpoch || getExpirationEpochFromAppId(appId) || 0);
  if (!expiration) return "unknown";

  const graceUntil = getGraceUntil(appId, expiration);
  const recoveryUntil = getRecoveryUntil(appId, expiration);

  if (now < expiration) return "active";
  if (now >= expiration && now < graceUntil) return "grace";
  if (now >= graceUntil && now < recoveryUntil) return "expired_recoverable";
  return "deleted_final";
}

function saveLifecycleStatus(appId, status) {
  safeSet(expiracao, `${appId}.status`, status);
}

function getRemainingSeconds(targetEpoch) {
  return Number(targetEpoch || 0) - nowEpoch();
}

function hasWarned(appId, key) {
  return safeGet(expiracao, `${appId}.${key}`) === "sim";
}

function setWarned(appId, key) {
  safeSet(expiracao, `${appId}.${key}`, "sim");
}

function hasTruthy(appId, key) {
  return Boolean(safeGet(expiracao, `${appId}.${key}`, false));
}

function setTruthy(appId, key, value = true) {
  safeSet(expiracao, `${appId}.${key}`, value);
}

function formatBackupFilename(appId) {
  return `${String(appId).replace(/[^\w.-]/g, "_")}_backup.zip`;
}

function buildRenewRow(appId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`renew_plan_${appId}`)
      .setLabel("Renovar agora")
      .setEmoji(`${getEmoji("card") || "▫️"}`)
      .setStyle(ButtonStyle.Success)
  );
}

// =========================
// COMPONENTS V2 HELPERS
// =========================
function createV2Container({ title, description, sections = [], rows = [], footer = null }) {
  const container = new ContainerBuilder();

  if (title) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
  }

  if (description) {
    if (title) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(description));
  }

  for (const section of sections) {
    if (!section) continue;

    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(section));
  }

  for (const row of rows) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
    container.addActionRowComponents(row);
  }

  if (footer) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(footer));
  }

  return container;
}

function makeV2Message({ title, description, sections = [], rows = [], footer = null }) {
  return {
    components: [
      createV2Container({
        title,
        description,
        sections,
        rows,
        footer,
      }),
    ],
    flags: MessageFlags.IsComponentsV2,
  };
}

module.exports = {
  name: "clientReady",
  async execute(client) {
    ensureBackupDir();

    // Garante que o cache de emojis (sincronizado em ready.event.js) já está
    // carregado antes de montar embeds com getEmoji(). Sem isso, há uma corrida
    // entre os listeners "ready" e "clientReady": se este disparar primeiro,
    // getEmoji() retorna vazio e cai no fallback com ID antigo (texto ":nome:").
    async function waitForEmojiCache(maxWaitMs = 15000, intervalMs = 250) {
      const start = Date.now();
      while (Date.now() - start < maxWaitMs) {
        loadEmojiCache();
        if (getEmoji("correct")) return; // cache populado
        await new Promise((r) => setTimeout(r, intervalMs));
      }
      console.warn("[EXPIRACAO] Cache de emojis não carregou a tempo; usando fallback de IDs fixos.");
    }
    await waitForEmojiCache();

    let warningRunning = false;
    let expirationRunning = false;

    function getLogChannel(channelId) {
      return client.channels.cache.get(channelId) || null;
    }

    async function sendLog(payload, channelId = null) {
      const targetId = channelId || getExpirationChannelId();
      try {
        const channel =
          getLogChannel(targetId) ||
          (await client.channels.fetch(targetId).catch(() => null));

        if (!channel) {
          console.warn(`[EXPIRACAO] Canal ${targetId} não encontrado.`);
          return null;
        }

        return await channel.send(payload).catch((err) => {
          console.error("[EXPIRACAO] Erro ao enviar log:", err);
          return null;
        });
      } catch (err) {
        console.error("[EXPIRACAO] Falha em sendLog:", err);
        return null;
      }
    }

    function buildSuccessMessage(text) {
      return makeV2Message({
        title: "Sistema de expiração iniciado",
        description: text,
        footer: "-# Sistema de monitoramento de aplicações",
      });
    }

    function buildWarningMessage({
      appId,
      appName,
      userId,
      expEpoch,
      stepLabel,
      serverId,
      botId,
      appType,
    }) {
      return makeV2Message({
        title: `${getEmoji("warn") || "⚠️"} Aplicação próxima do vencimento`,
        description: [
          "Uma aplicação está chegando no vencimento.",
          "",
          `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
          `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
          `**${getEmoji("members") || "▫️"} Cliente:** ${userId ? `<@${userId}> (\`${userId}\`)` : "`Não encontrado`"}`,
          `**${getEmoji("cardbox") || "📦"} Tipo:** \`${appType || "—"}\``,
          `**${getEmoji("bank") || "🏦"} Server ID:** ${serverId ? `\`${serverId}\`` : "`Não encontrado`"}`,
          `**${getEmoji("robot") || "🤖"} Bot ID:** ${botId ? `\`${botId}\`` : "`Não encontrado`"}`,
          `**${getEmoji("warn") || "⚠️"} Aviso disparado em:** \`${stepLabel}\``,
          `**${getEmoji("time") || "🕒"} Expira em:** <t:${expEpoch}:f>`,
          `**${getEmoji("time") || "🕒"} Tempo restante:** <t:${expEpoch}:R>`,
        ].join("\n"),
        footer: "-# Sistema de monitoramento de aplicações",
      });
    }

    function buildGraceMessage({
      appId,
      appName,
      userId,
      expEpoch,
      graceUntil,
      serverId,
      botId,
      appType,
      intervalLabel,
    }) {
      return makeV2Message({
        title: "Aplicação em carência",
        description: [
          "A aplicação venceu, mas ainda está dentro da carência antes da remoção.",
          "",
          `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
          `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
          `**${getEmoji("members") || "▫️"} Cliente:** ${userId ? `<@${userId}> (\`${userId}\`)` : "`Não encontrado`"}`,
          `**${getEmoji("cardbox") || "📦"} Tipo:** \`${appType || "—"}\``,
          `**${getEmoji("bank") || "🏦"} Server ID:** ${serverId ? `\`${serverId}\`` : "`Não encontrado`"}`,
          `**${getEmoji("robot") || "🤖"} Bot ID:** ${botId ? `\`${botId}\`` : "`Não encontrado`"}`,
          `**${getEmoji("time") || "🕒"} Expirou em:** <t:${expEpoch}:f>`,
          `**${getEmoji("time") || "🕒"} Fim da carência:** <t:${graceUntil}:f>`,
          `**${getEmoji("time") || "🕒"} Tempo restante da carência:** <t:${graceUntil}:R>`,
          `**${getEmoji("warn") || "⚠️"} Aviso:** \`${intervalLabel}\``,
        ].join("\n"),
        footer: "-# Sistema de monitoramento de aplicações",
      });
    }

    function buildRecoveryMessage({
      appId,
      appName,
      userId,
      recoveryUntil,
      backupCreated,
      backupFileName,
      provider,
    }) {
      return makeV2Message({
        title: "Aplicação expirada com recuperação disponível",
        description: [
          "A aplicação já saiu da carência e entrou no período de recuperação.",
          "",
          `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
          `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
          `**${getEmoji("members") || "▫️"} Cliente:** ${userId ? `<@${userId}> (\`${userId}\`)` : "`Não encontrado`"}`,
          `**${getEmoji("vscode") || "💻"} Provedor:** \`${providerLabel(provider)}\``,
          `**${getEmoji("cloud") || "☁️"} Backup criado:** ${backupCreated ? "`Sim`" : "`Não`"}`,
          `**${getEmoji("cloud") || "☁️"} Arquivo do backup:** ${backupFileName ? `\`${backupFileName}\`` : "`Não gerado`"}`,
          `**${getEmoji("time") || "🕒"} Recuperável até:** <t:${recoveryUntil}:f>`,
          `**${getEmoji("time") || "🕒"} Tempo restante:** <t:${recoveryUntil}:R>`,
        ].join("\n"),
        footer: "-# Sistema de monitoramento de aplicações",
      });
    }

    function buildFinalDeletionMessage({
      appId,
      appName,
      userId,
      serverId,
      botId,
      appType,
      productName,
    }) {
      return makeV2Message({
        title: "Limpeza final concluída",
        description: [
          "A aplicação passou do prazo final de recuperação e foi removida do banco local.",
          "",
          `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
          `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
          `**${getEmoji("members") || "▫️"} Cliente:** ${userId ? `<@${userId}> (\`${userId}\`)` : "`Não encontrado`"}`,
          `**${getEmoji("cardbox") || "📦"} Produto:** ${productName || "—"}`,
          `**${getEmoji("bank") || "🏦"} Tipo:** \`${appType || "—"}\``,
          `**${getEmoji("link") || "▫️"} Server ID:** ${serverId ? `\`${serverId}\`` : "`Não encontrado`"}`,
          `**${getEmoji("embed") || "📝"} Bot ID:** ${botId ? `\`${botId}\`` : "`Não encontrado`"}`,
        ].join("\n"),
        footer: "-# Sistema de monitoramento de aplicações",
      });
    }

    function buildErrorMessage({ title, appId, appName, userId, error }) {
      return makeV2Message({
        title: title || `${getEmoji("wrong") || "❌"} Erro no sistema de aplicações`,
        description: [
          `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName || "—"}`,
          `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId || "—"}\``,
          `**${getEmoji("members") || "▫️"} Cliente:** ${userId ? `<@${userId}> (\`${userId}\`)` : "`Não encontrado`"}`,
          "",
          "**Erro:**",
          "```js",
          String(error || "Erro desconhecido").slice(0, 3500),
          "```",
        ].join("\n"),
        footer: "-# Sistema de monitoramento de aplicações",
      });
    }

    async function removeBotFromAllGuilds(botToken) {
      const result = {
        ok: false,
        connected: false,
        totalGuilds: 0,
        leftCount: 0,
        failedCount: 0,
        failedGuilds: [],
        errors: [],
      };

      if (!botToken) {
        result.errors.push("Token do bot não encontrado para remover dos servidores.");
        return result;
      }

      const tempClient = new Client({
        intents: [GatewayIntentBits.Guilds],
      });

      let destroyed = false;

      const safeDestroy = async () => {
        if (destroyed) return;
        destroyed = true;
        try {
          await tempClient.destroy();
        } catch {}
      };

      try {
        await Promise.race([
          tempClient.login(botToken),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("Timeout ao conectar o bot temporário.")), 30000)
          ),
        ]);

        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            reject(new Error("Timeout aguardando evento ready do bot temporário."));
          }, 30000);

          if (tempClient.isReady()) {
            clearTimeout(timeout);
            return resolve();
          }

          tempClient.once("ready", () => {
            clearTimeout(timeout);
            resolve();
          });

          tempClient.once("error", (err) => {
            clearTimeout(timeout);
            reject(err);
          });
        });

        result.connected = true;

        try {
          await tempClient.guilds.fetch();
        } catch (err) {
          result.errors.push(`Falha ao buscar guilds do bot: ${err?.message || err}`);
        }

        const guilds = [...tempClient.guilds.cache.values()];
        result.totalGuilds = guilds.length;

        for (const guild of guilds) {
          try {
            await guild.leave();
            result.leftCount += 1;
            await sleep(1200);
          } catch (err) {
            result.failedCount += 1;
            result.failedGuilds.push({
              id: guild.id,
              name: guild.name,
              error: String(err?.message || err).slice(0, 300),
            });
          }
        }

        result.ok = result.failedCount === 0;
        return result;
      } catch (err) {
        result.errors.push(`Falha ao conectar/remover bot dos servidores: ${err?.message || err}`);
        return result;
      } finally {
        await safeDestroy();
      }
    }

    async function camposcloudRequest(url, options = {}) {
      if (!CAMPOSCLOUD_TOKEN) {
        return { ok: false, reason: "missing_api_key_or_appid", error: "CAMPOSCLOUD_TOKEN ausente" };
      }

      const result = await requestLegacyResult(url, {
        ...options,
        token: CAMPOSCLOUD_TOKEN,
      });
      if (!result.ok) {
        return {
          ok: false,
          status: result.status,
          error: result.body?.message || result.body?.error || `CamposCloud HTTP ${result.status}`,
        };
      }
      return { ok: true, data: result.body };
    }

    async function verifyAppOnCamposCloud(appId) {
      if (!CAMPOSCLOUD_TOKEN || !appId) {
        return { ok: false, found: false, provider: "camposcloud", reason: "missing_api_key_or_appid" };
      }

      const result = await camposcloudRequest(`${CAMPOSCLOUD_API_BASE}/v1/apps/${encodeURIComponent(appId)}`, {
        method: "GET",
      });

      if (result.ok) {
        return {
          ok: true,
          found: true,
          provider: "camposcloud",
          data: result.data,
        };
      }

      const msg = String(result.error || "").toLowerCase();
      if (result.status === 404 || msg.includes("not found") || msg.includes("404")) {
        return {
          ok: true,
          found: false,
          provider: "camposcloud",
          reason: "not_found",
          error: result.error,
        };
      }

      return {
        ok: false,
        found: false,
        provider: "camposcloud",
        reason: "request_failed",
        error: result.error,
      };
    }

    async function deleteAppOnCamposCloud(appId) {
      if (!CAMPOSCLOUD_TOKEN || !appId) {
        return { ok: false, deleted: false, provider: "camposcloud", reason: "missing_api_key_or_appid" };
      }

      const result = await camposcloudRequest(`${CAMPOSCLOUD_API_BASE}/v1/apps/${encodeURIComponent(appId)}`, {
        method: "DELETE",
      });

      if (result.ok) {
        return { ok: true, deleted: true, provider: "camposcloud" };
      }

      const msg = String(result.error || "").toLowerCase();
      if (result.status === 404 || msg.includes("not found") || msg.includes("404")) {
        return {
          ok: true,
          deleted: false,
          provider: "camposcloud",
          reason: "not_found",
          error: result.error,
        };
      }

      return {
        ok: false,
        deleted: false,
        provider: "camposcloud",
        reason: "request_failed",
        error: result.error,
      };
    }

    async function verifyAppOnVertra(appId) {
      if (!VERTRA_API_KEY || !appId) {
        return { ok: false, found: false, provider: "vertra", reason: "missing_api_key_or_appid" };
      }

      try {
        const response = await axios.get(
          `https://api.vertracloud.app/v1/apps/${encodeURIComponent(appId)}`,
          {
            headers: { Authorization: `Bearer ${VERTRA_API_KEY}` },
            timeout: 20000,
          }
        );

        return {
          ok: true,
          found: !!(response?.data?.response || response?.data),
          provider: "vertra",
          data: response.data,
        };
      } catch (err) {
        const status = err?.response?.status;
        const code = err?.response?.data?.code;
        const message = err?.response?.data?.message || err?.message || String(err);

        if (status === 404 || code === "APP_NOT_FOUND") {
          return {
            ok: true,
            found: false,
            provider: "vertra",
            reason: "not_found",
            error: message,
          };
        }

        return {
          ok: false,
          found: false,
          provider: "vertra",
          reason: "request_failed",
          error: message,
        };
      }
    }

    async function deleteAppOnVertra(appId) {
      if (!VERTRA_API_KEY || !appId) {
        return { ok: false, deleted: false, provider: "vertra", reason: "missing_api_key_or_appid" };
      }

      try {
        await axios.delete(
          `https://api.vertracloud.app/v1/apps/${encodeURIComponent(appId)}`,
          {
            headers: { Authorization: `Bearer ${VERTRA_API_KEY}` },
            timeout: 20000,
          }
        );

        return { ok: true, deleted: true, provider: "vertra" };
      } catch (err) {
        const status = err?.response?.status;
        const code = err?.response?.data?.code;
        const message = err?.response?.data?.message || err?.message || String(err);

        if (status === 404 || code === "APP_NOT_FOUND") {
          return {
            ok: true,
            deleted: false,
            provider: "vertra",
            reason: "not_found",
            error: message,
          };
        }

        return {
          ok: false,
          deleted: false,
          provider: "vertra",
          reason: "request_failed",
          error: message,
        };
      }
    }

    async function downloadVertraAppBackup(appId) {
      if (!VERTRA_API_KEY || !appId) {
        return { ok: false, message: "VERTRA_API_KEY ou appId ausente." };
      }

      try {
        const response = await axios.get(
          `https://api.vertracloud.app/v1/apps/${encodeURIComponent(appId)}/download`,
          {
            headers: { Authorization: `Bearer ${VERTRA_API_KEY}` },
            responseType: "arraybuffer",
            timeout: 60000,
          }
        );

        const buffer = Buffer.from(response.data);
        const fileName = formatBackupFilename(appId);
        const filePath = path.join(BACKUP_DIR, fileName);

        fs.writeFileSync(filePath, buffer);

        return { ok: true, buffer, fileName, filePath };
      } catch (err) {
        return {
          ok: false,
          message: err?.response?.data?.message || err?.message || String(err),
        };
      }
    }

    async function resolveAppProvider(appId) {
      const savedProvider = getSavedProvider(appId);

      if (savedProvider === "shardcloud") {
        try {
          const auth = getShardCloudAuthForApp(appId);
          const status = await shardcloud.getStatus(getShardCloudRemoteId(appId), { token: auth.token });
          const found = String(status?.status || "").toLowerCase() !== "not_found";
          return { provider: "shardcloud", source: "saved", check: { ok: true, found, data: status } };
        } catch (error) {
          const notFound = Number(error?.status || 0) === 404 || /not[_ -]?found/i.test(String(error?.message || ""));
          return { provider: notFound ? "unknown" : "shardcloud", source: "saved", check: { ok: !notFound, found: !notFound, error: error?.message || String(error) } };
        }
      }

      if (savedProvider === "vertra" || savedProvider === "vertracloud") {
        const vertraCheck = await verifyAppOnVertra(appId);
        if (vertraCheck.ok && vertraCheck.found) {
          return { provider: "vertra", source: "saved", check: vertraCheck };
        }

        const camposcloudCheck = await verifyAppOnCamposCloud(appId);
        if (camposcloudCheck.ok && camposcloudCheck.found) {
          return { provider: "camposcloud", source: "fallback", check: camposcloudCheck };
        }

        return {
          provider: "unknown",
          source: "saved_vertra_not_found",
          checks: { vertraCheck, camposcloudCheck },
        };
      }

      if (savedProvider === "camposcloud" || savedProvider === "camposcloud") {
        const camposcloudCheck = await verifyAppOnCamposCloud(appId);
        if (camposcloudCheck.ok && camposcloudCheck.found) {
          return { provider: "camposcloud", source: "saved", check: camposcloudCheck };
        }

        const vertraCheck = await verifyAppOnVertra(appId);
        if (vertraCheck.ok && vertraCheck.found) {
          return { provider: "vertra", source: "fallback", check: vertraCheck };
        }

        return {
          provider: "unknown",
          source: "saved_camposcloud_not_found",
          checks: { camposcloudCheck, vertraCheck },
        };
      }

      const camposcloudCheck = await verifyAppOnCamposCloud(appId);
      if (camposcloudCheck.ok && camposcloudCheck.found) {
        return { provider: "camposcloud", source: "lookup", check: camposcloudCheck };
      }

      const vertraCheck = await verifyAppOnVertra(appId);
      if (vertraCheck.ok && vertraCheck.found) {
        return { provider: "vertra", source: "lookup", check: vertraCheck };
      }

      return {
        provider: "unknown",
        source: "not_found_in_both",
        checks: { camposcloudCheck, vertraCheck },
      };
    }

    async function deleteAppFromProviders(appId) {
      const saved = getSavedProvider(appId);
      if (["enzonic", "heaven", "xsystem", "monkey"].includes(saved)) {
        try {
          const slotNumber = Number(safeGet(infoapps, `${appId}.providerSlot`, 1) || 1);
          const slot = require("../../../src/functions/pterodactyl.js").slotBy(saved, slotNumber);
          if (!slot) throw new Error(`Servidor ${saved}#${slotNumber} indisponível.`);
          const result = await require("../../../src/functions/sharedPteroApps.js").deleteManagedApp(slot, appId);
          return { provider: saved, ...result };
        } catch (error) {
          return { provider: saved, ok: false, deleted: false, error: error?.message || String(error) };
        }
      }
      const resolved = await resolveAppProvider(appId);

      if (resolved.provider === "shardcloud" || getSavedProvider(appId) === "shardcloud") {
        try {
          const auth = getShardCloudAuthForApp(appId);
          await shardcloud.deleteApp(getShardCloudRemoteId(appId), { token: auth.token });
          return { provider: "shardcloud", ok: true, deleted: true };
        } catch (error) {
          const notFound = Number(error?.status || 0) === 404 || /not[_ -]?found/i.test(String(error?.message || ""));
          if (notFound) return { provider: "shardcloud", ok: true, deleted: false, reason: "not_found" };
          return { provider: "shardcloud", ok: false, deleted: false, error: error?.message || String(error) };
        }
      }

      if (resolved.provider === "camposcloud") {
        const deleted = await deleteAppOnCamposCloud(appId);
        if (deleted.ok) return { provider: "camposcloud", ...deleted };

        const vertraFallback = await deleteAppOnVertra(appId);
        return {
          provider: vertraFallback.deleted ? "vertra" : "camposcloud",
          deleted: !!vertraFallback.deleted,
          ok: !!vertraFallback.ok,
          fallbackUsed: true,
          primaryError: deleted.error || null,
          fallback: vertraFallback,
        };
      }

      if (resolved.provider === "vertra") {
        const deleted = await deleteAppOnVertra(appId);
        if (deleted.ok) return { provider: "vertra", ...deleted };

        const camposcloudFallback = await deleteAppOnCamposCloud(appId);
        return {
          provider: camposcloudFallback.deleted ? "camposcloud" : "vertra",
          deleted: !!camposcloudFallback.deleted,
          ok: !!camposcloudFallback.ok,
          fallbackUsed: true,
          primaryError: deleted.error || null,
          fallback: camposcloudFallback,
        };
      }

      const tryCamposCloud = await deleteAppOnCamposCloud(appId);
      if (tryCamposCloud.deleted) return { provider: "camposcloud", ...tryCamposCloud, fallbackUsed: true };

      const tryVertra = await deleteAppOnVertra(appId);
      if (tryVertra.deleted) return { provider: "vertra", ...tryVertra, fallbackUsed: true };

      return {
        provider: "unknown",
        ok: false,
        deleted: false,
        checks: resolved.checks || null,
        camposcloud: tryCamposCloud,
        vertra: tryVertra,
      };
    }

    async function stopAppOnCamposCloud(appId) {
      if (!CAMPOSCLOUD_TOKEN || !appId) {
        return { ok: false, stopped: false, provider: "camposcloud", reason: "missing_api_key_or_appid" };
      }

      const result = await camposcloudRequest(`${CAMPOSCLOUD_API_BASE}/v1/apps/${encodeURIComponent(appId)}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "stop" }),
      });

      if (result.ok) {
        return { ok: true, stopped: true, provider: "camposcloud" };
      }

      const msg = String(result.error || "").toLowerCase();
      if (result.status === 404 || msg.includes("not found") || msg.includes("404")) {
        return {
          ok: true,
          stopped: false,
          provider: "camposcloud",
          reason: "not_found",
          error: result.error,
        };
      }

      return {
        ok: false,
        stopped: false,
        provider: "camposcloud",
        reason: "request_failed",
        error: result.error,
      };
    }

    async function stopAppOnVertra(appId) {
      if (!VERTRA_API_KEY || !appId) {
        return { ok: false, stopped: false, provider: "vertra", reason: "missing_api_key_or_appid" };
      }

      try {
        await axios.post(
          `https://api.vertracloud.app/v1/apps/${encodeURIComponent(appId)}/stop`,
          {},
          {
            headers: { Authorization: `Bearer ${VERTRA_API_KEY}` },
            timeout: 20000,
          }
        );

        return { ok: true, stopped: true, provider: "vertra" };
      } catch (err) {
        const status = err?.response?.status;
        const code = err?.response?.data?.code;
        const message = err?.response?.data?.message || err?.message || String(err);

        if (status === 404 || code === "APP_NOT_FOUND") {
          return {
            ok: true,
            stopped: false,
            provider: "vertra",
            reason: "not_found",
            error: message,
          };
        }

        return {
          ok: false,
          stopped: false,
          provider: "vertra",
          reason: "request_failed",
          error: message,
        };
      }
    }

    async function stopAppFromProviders(appId) {
      const saved = getSavedProvider(appId);
      if (["enzonic", "heaven", "xsystem", "monkey"].includes(saved)) {
        try {
          const slotNumber = Number(safeGet(infoapps, `${appId}.providerSlot`, 1) || 1);
          const slot = require("../../../src/functions/pterodactyl.js").slotBy(saved, slotNumber);
          if (!slot) throw new Error(`Servidor ${saved}#${slotNumber} indisponível.`);
          await require("../../../src/functions/sharedPteroApps.js").action(slot, appId, "stop");
          return { provider: saved, ok: true, stopped: true };
        } catch (error) {
          return { provider: saved, ok: false, stopped: false, error: error?.message || String(error) };
        }
      }
      const resolved = await resolveAppProvider(appId);

      if (resolved.provider === "shardcloud" || getSavedProvider(appId) === "shardcloud") {
        try {
          const auth = getShardCloudAuthForApp(appId);
          return { provider: "shardcloud", ...await stopShardCloudConfirmed(getShardCloudRemoteId(appId), auth.token) };
        } catch (error) {
          const notFound = Number(error?.status || 0) === 404 || /not[_ -]?found/i.test(String(error?.message || ""));
          if (notFound) return { provider: "shardcloud", ok: true, stopped: false, reason: "not_found" };
          return { provider: "shardcloud", ok: false, stopped: false, error: error?.message || String(error) };
        }
      }

      if (resolved.provider === "camposcloud") {
        const stopped = await stopAppOnCamposCloud(appId);
        if (stopped.ok) return { provider: "camposcloud", ...stopped };

        const vertraFallback = await stopAppOnVertra(appId);
        return {
          provider: vertraFallback.stopped ? "vertra" : "camposcloud",
          stopped: !!vertraFallback.stopped,
          ok: !!vertraFallback.ok,
          fallbackUsed: true,
          primaryError: stopped.error || null,
          fallback: vertraFallback,
        };
      }

      if (resolved.provider === "vertra") {
        const stopped = await stopAppOnVertra(appId);
        if (stopped.ok) return { provider: "vertra", ...stopped };

        const camposcloudFallback = await stopAppOnCamposCloud(appId);
        return {
          provider: camposcloudFallback.stopped ? "camposcloud" : "vertra",
          stopped: !!camposcloudFallback.stopped,
          ok: !!camposcloudFallback.ok,
          fallbackUsed: true,
          primaryError: stopped.error || null,
          fallback: camposcloudFallback,
        };
      }

      const tryCamposCloud = await stopAppOnCamposCloud(appId);
      if (tryCamposCloud.stopped) return { provider: "camposcloud", ...tryCamposCloud, fallbackUsed: true };

      const tryVertra = await stopAppOnVertra(appId);
      if (tryVertra.stopped) return { provider: "vertra", ...tryVertra, fallbackUsed: true };

      return {
        provider: "unknown",
        ok: false,
        stopped: false,
        checks: resolved.checks || null,
        camposcloud: tryCamposCloud,
        vertra: tryVertra,
      };
    }

    async function sendWarningDM(user, appId, appName, expEpoch, stepLabel) {
      try {
        const renewPlan = getRenewPlanForApp(appId);

        await user.send(
          makeV2Message({
            title: `${getEmoji("warn") || "⚠️"} Sua aplicação está perto de vencer`,
            description: [
              `${getEmoji("alert") || "⚠️"} Olá ${user}, sua aplicação está próxima do vencimento! ${getEmoji("warn") || "⚠️"}`,
              "",
              `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
              `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
              `**${getEmoji("cardbox") || "📦"} Plano atual:** \`${getPlanLabel(inferPlanType(appId))}\``,
              `**${getEmoji("time") || "🕒"} Renovação sugerida:** \`${renewPlan.label}\``,
              `**${getEmoji("warn") || "⚠️"} Aviso:** \`${stepLabel}\``,
              `**${getEmoji("time") || "🕒"} Expira em:** <t:${expEpoch}:f>`,
              `**${getEmoji("time") || "🕒"} Tempo restante:** <t:${expEpoch}:R>`,
              "",
              `${getEmoji("clock") || "⏰"} O bot será suspenso no vencimento. Seus arquivos permanecerão por **7 dias** para renovação.`,
            ].join("\n"),
            rows: [buildRenewRow(appId)],
            footer: "-# Aviso automático do sistema",
          })
        );
        return true;
      } catch (err) {
        console.error(`[EXPIRACAO] Erro ao enviar DM de aviso para ${user.id}:`, err);
        return false;
      }
    }

    async function sendGraceDM(user, appId, appName, expEpoch, graceUntil) {
      try {
        const renewPlan = getRenewPlanForApp(appId);

        await user.send(
          makeV2Message({
            title: `${getEmoji("cardbox") || "📦"} Sua aplicação entrou em carência`,
            description: [
              `${getEmoji("alert") || "⚠️"} Olá ${user}, sua aplicação venceu, mas ainda está na carência! ${getEmoji("clock") || "⏳"}`,
              "",
              `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
              `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
              `**${getEmoji("cardbox") || "📦"} Plano atual:** \`${getPlanLabel(inferPlanType(appId))}\``,
              `**${getEmoji("cloud") || "☁️"} Renovação sugerida:** \`${renewPlan.label}\``,
              `**${getEmoji("time") || "🕒"} Expirou em:** <t:${expEpoch}:f>`,
              `**${getEmoji("time") || "🕒"} Fim da carência:** <t:${graceUntil}:f>`,
              `**${getEmoji("time") || "🕒"} Tempo restante da carência:** <t:${graceUntil}:R>`,
              "",
              `${getEmoji("warn") || "🚨"} Renove agora para evitar remoção e backup automático.`,
            ].join("\n"),
            rows: [buildRenewRow(appId)],
            footer: "-# Aviso automático do sistema",
          })
        );
        return true;
      } catch (err) {
        console.error(`[EXPIRACAO] Erro ao enviar DM de carência para ${user.id}:`, err);
        return false;
      }
    }

    async function sendRecoveryDM(user, appId, appName, recoveryUntil) {
      try {
        const renewPlan = getRenewPlanForApp(appId);

        await user.send(
          makeV2Message({
            title: `${getEmoji("cardbox") || "📦"} Seu bot expirou, mas ainda pode ser recuperado`,
            description: [
              `${getEmoji("ban") || "🚨"} Olá ${user}, sua aplicação expirou e foi suspensa.`,
              "",
              `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
              `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
              `**${getEmoji("time") || "🕒"} Renovação disponível:** \`${renewPlan.label}\``,
              `**${getEmoji("time") || "🕒"} Prazo para recuperar:** <t:${recoveryUntil}:f>`,
              `**${getEmoji("time") || "🕒"} Tempo restante:** <t:${recoveryUntil}:R>`,
              "",
              `${getEmoji("reload") || "🔄"} Se você renovar dentro desse prazo, seus dados antigos ainda poderão ser recuperados.`,
              `${getEmoji("clock") || "⏳"} Você tem **7 dias após o vencimento** para renovar antes da exclusão definitiva dos arquivos.`,
            ].join("\n"),
            rows: [buildRenewRow(appId)],
            footer: "-# Aviso automático do sistema",
          })
        );
        return true;
      } catch (err) {
        console.error(`[EXPIRACAO] Erro ao enviar DM de recuperação para ${user.id}:`, err);
        return false;
      }
    }

    async function sendFinalExpiredDM(user, appId, appName) {
      try {
        await user.send(
          makeV2Message({
            title: `${getEmoji("time") || "🕒"} Prazo de recuperação encerrado`,
            description: [
              `${getEmoji("forbidden") || "⛔"} Olá ${user}, o prazo para recuperar sua aplicação foi encerrado.`,
              "",
              `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
              `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
              "",
              `${getEmoji("delete") || "🗑️"} Os dados temporários da aplicação foram removidos do sistema.`,
              `${getEmoji("headset") || "🎧"} Caso queira contratar novamente, entre em contato com o suporte.`,
            ].join("\n"),
            footer: "-# Aviso automático do sistema",
          })
        );
        return true;
      } catch (err) {
        console.error(`[EXPIRACAO] Erro ao enviar DM final para ${user.id}:`, err);
        return false;
      }
    }

    function getWarningStepsForApp(appId) {
      const tipoDuracao = String(safeGet(expiracao, `${appId}.tipoDuracao`, "")).toLowerCase();
      const tipoApp = String(safeGet(infoapps, `${appId}.tipo`, "")).toLowerCase();

      if (tipoDuracao === "30min" || tipoApp === "free") {
        return WARNING_STEPS_TRIAL_30M;
      }

      return WARNING_STEPS_DEFAULT;
    }

    function getMatchedWarningStep(appId, remainingSeconds) {
      const steps = getWarningStepsForApp(appId);

      for (const step of steps) {
        if (remainingSeconds <= step.seconds && remainingSeconds > 0) {
          return step;
        }
      }

      return null;
    }

    function removeAppFromAppsUser(userId, appId) {
      try {
        if (!userId) return;

        const atual = safeGet(appsuser, userId, []) || [];
        if (Array.isArray(atual)) {
          const novo = atual.filter((x) => String(x) !== String(appId));
          safeSet(appsuser, userId, novo);
        }
      } catch (err) {
        console.error(`[EXPIRACAO] Erro ao remover app ${appId} do appsuser:`, err);
      }
    }

    function removeAppFromDatabases(appId) {
      try {
        const userId = getAppClientId(appId);

        removeAppFromAppsUser(userId, appId);

        safeDelete(apps, appId);
        safeDelete(infoapps, appId);
        safeDelete(expiracao, appId);

        console.info(`[EXPIRACAO] App ${appId} removida das databases locais.`);
      } catch (err) {
        console.error(`[EXPIRACAO] Erro removendo app ${appId} das databases:`, err);
      }
    }

    async function sendBackupToLogChannel(appId, appName, userId, backupResult) {
      if (!backupResult?.ok || !backupResult?.buffer) return null;

      const container = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent("**Backup da aplicação expirada**")
        )
        .addSeparatorComponents(
          new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            [
              `${getEmoji("warn") || "⚠️"} Foi criado um backup automático da aplicação.`,
              "",
              `**Aplicação:** ${appName}`,
              `**ID:** \`${appId}\``,
              `**Cliente:** ${userId ? `<@${userId}> (\`${userId}\`)` : "`Não encontrado`"}`,
              `**Arquivo:** \`${backupResult.fileName}\``,
              `**Data:** <t:${Math.floor(Date.now() / 1000)}:f>`,
              "",
              "Este backup é enviado **apenas para logs**.",
            ].join("\n")
          )
        )
        .addSeparatorComponents(
          new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent("-# Sistema automático de backup")
        );

      return await sendLog({
        components: [container],
        files: [
          new AttachmentBuilder(backupResult.buffer, {
            name: backupResult.fileName || `${appId}.zip`,
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      }, getBackupChannelId());
    }

    async function createBackupIfNeeded(appId, appName, userId) {
      if (hasTruthy(appId, "backupCreated")) {
        return {
          ok: true,
          alreadyExists: true,
          fileName: safeGet(expiracao, `${appId}.backupFileName`),
          filePath: safeGet(expiracao, `${appId}.backupFilePath`),
        };
      }

      const provider = getSavedProvider(appId) || "unknown";
      if (provider !== "vertra" && provider !== "vertracloud") {
        return {
          ok: false,
          skipped: true,
          message: "Backup automático via download disponível apenas para Vertra.",
        };
      }

      const backupResult = await downloadVertraAppBackup(appId);
      if (!backupResult.ok) {
        return backupResult;
      }

      safeSet(expiracao, `${appId}.backupCreated`, true);
      safeSet(expiracao, `${appId}.backupFileName`, backupResult.fileName);
      safeSet(expiracao, `${appId}.backupFilePath`, backupResult.filePath);
      safeSet(expiracao, `${appId}.backupAt`, Date.now());

      await sendBackupToLogChannel(appId, appName, userId, backupResult);
      return backupResult;
    }

    async function moveToRecoverableExpiredState(appId, appName, userId, expEpoch) {
      const recoveryUntil = getRecoveryUntil(appId, expEpoch);

      // =========================
      // 1) DM E LOG DE RECUPERAÇÃO PRIMEIRO
      // Isso precisa sair ANTES de qualquer operação lenta/arriscada
      // (login com token possivelmente revogado, chamadas a provedores etc).
      // Assim, mesmo que as etapas de limpeza abaixo demorem, falhem ou
      // travem, o cliente já foi avisado.
      // =========================
      if (userId) {
        try {
          const user = await client.users.fetch(userId).catch(() => null);
          if (user) {
            await sendRecoveryDM(user, appId, appName, recoveryUntil);
          }
        } catch (err) {
          console.error(`[EXPIRACAO] Erro ao enviar DM de recuperação (etapa inicial) para ${userId}:`, err);
        }
      }

      try {
        await sendLog(
          buildRecoveryMessage({
            appId,
            appName,
            userId,
            recoveryUntil,
            backupCreated: false,
            backupFileName: null,
            provider: getSavedProvider(appId) || "unknown",
          })
        );
      } catch (err) {
        console.error(`[EXPIRACAO] Erro ao enviar log inicial de recuperação para ${appId}:`, err);
      }

      // =========================
      // 2) AGORA SIM: backup e DESLIGAR a aplicação no provedor.
      // Importante: nesse estágio o app NÃO é removido dos servidores
      // do Discord nem excluído da hospedagem — ele só é desligado
      // (parado). Isso mantém o app recuperável: se o cliente renovar
      // dentro do prazo, basta religar/iniciar de novo. A exclusão
      // definitiva (e a saída dos servidores) só acontece no estágio
      // de exclusão final, caso o cliente não renove a tempo.
      // =========================
      const backup = await createBackupIfNeeded(appId, appName, userId).catch((err) => {
        console.error(`[EXPIRACAO] Erro ao criar backup para ${appId}:`, err);
        return { ok: false, error: String(err?.message || err) };
      });

      let stopResult = null;
      try {
        stopResult = await stopAppFromProviders(appId);
      } catch (err) {
        stopResult = {
          ok: false,
          stopped: false,
          provider: "unknown",
          error: String(err?.message || err),
        };
      }

      saveLifecycleStatus(appId, "expired_recoverable");
      safeSet(expiracao, `${appId}.expiredProcessedAt`, Date.now());
      safeSet(expiracao, `${appId}.deletedProvider`, stopResult?.provider || "unknown");
      safeSet(expiracao, `${appId}.deletedSuccessfully`, false);
      safeSet(expiracao, `${appId}.appStopped`, !!stopResult?.ok);
      if (stopResult?.ok) {
        expirationRetry.succeeded(expiracao, appId, "stop");
        safeSet(expiracao, `${appId}.stopConfirmedAt`, Date.now());
      } else {
        expirationRetry.failed(expiracao, appId, "stop");
      }
      safeSet(expiracao, `${appId}.recoverable`, true);
      safeSet(expiracao, `${appId}.recoveryUntil`, recoveryUntil);

      await sendLog(
        buildSuccessMessage(
          [
            `${getEmoji("delete") || "▫️"} Limpeza pós-carência concluída para a aplicação.`,
            "",
            `**${getEmoji("embed") || "📝"} Nome da aplicação:** ${appName}`,
            `**${getEmoji("edit") || "✏️"} ID da aplicação:** \`${appId}\``,
            `**${getEmoji("members") || "▫️"} Cliente:** ${userId ? `<@${userId}> (\`${userId}\`)` : "`Não encontrado`"}`,
            `**${getEmoji("cloud") || "☁️"} Backup criado:** ${backup?.ok ? "`Sim`" : "`Não`"}`,
            `**${getEmoji("cloud") || "☁️"} Arquivo do backup:** ${backup?.fileName ? `\`${backup.fileName}\`` : "`Não gerado`"}`,
            `**${getEmoji("vscode") || "💻"} Aplicação desligada na hospedagem:** ${stopResult?.stopped ? "`Sim`" : "`Não`"} (\`${stopResult?.provider || "unknown"}\`)`,
            `**${getEmoji("vscode") || "💻"} Removida dos servidores do Discord:** \`Não (permanece instalada)\``,
            `**${getEmoji("time") || "🕒"} Excluída da hospedagem:** \`Não (apenas desligada, ainda recuperável)\``,
          ].join("\n")
        )
      );

      if (!stopResult?.ok) {
        console.warn(
          `[EXPIRACAO] Parada não confirmada para ${appId} em ${stopResult?.provider || "host"}; próxima tentativa agendada.`
        );
      }

      console.info(`[EXPIRACAO] App ${appId} movida para estado recoverable (apenas desligada).`);
      return { ok: true, stopResult, backup };
    }

    function shouldSendGraceIntervalWarning(appId, expEpoch) {
      // Apenas 1 aviso na carência (assim que ela começa). Nenhuma ação é
      // tomada nessa fase, só o aviso.
      const graceIndex = Math.floor((nowEpoch() - Number(expEpoch)) / GRACE_WARNING_EVERY_SECONDS);
      if (graceIndex !== 0) return null;

      const key = "warn_grace_0";
      if (hasWarned(appId, key)) return null;

      return { key, label: "Início da carência" };
    }

    async function processWarnings() {
      if (warningRunning) return;
      warningRunning = true;

      try {
        const all = expiracao.all();

        for (const info of all) {
          try {
            const appId = info.ID;
            const appName = getAppName(appId);
            const userId = getAppClientId(appId);
            const expEpoch = getExpirationEpochFromAppId(appId);
            const serverId = getAppServerId(appId);
            const botId = getAppBotId(appId);
            const appType = getAppType(appId);

            if (!expEpoch) continue;

            const lifecycle = getAppLifecycleStatus(appId, expEpoch);
            saveLifecycleStatus(appId, lifecycle);

            let user = null;
            if (userId) {
              user = await client.users.fetch(userId).catch(() => null);
            }

            if (lifecycle === "active") {
              const remainingSeconds = getRemainingSeconds(expEpoch);
              if (remainingSeconds <= 0) continue;

              const matchedStep = getMatchedWarningStep(appId, remainingSeconds);
              if (!matchedStep) continue;
              if (hasWarned(appId, matchedStep.key)) continue;

              setWarned(appId, matchedStep.key);

              if (user) {
                await sendWarningDM(user, appId, appName, expEpoch, matchedStep.label);
              }

              await sendLog(
                buildWarningMessage({
                  appId,
                  appName,
                  userId,
                  expEpoch,
                  stepLabel: matchedStep.label,
                  serverId,
                  botId,
                  appType,
                })
              );

              continue;
            }

            if (lifecycle === "grace") {
              const graceUntil = getGraceUntil(appId, expEpoch);
              const warn = shouldSendGraceIntervalWarning(appId, expEpoch);
              if (!warn) continue;

              setWarned(appId, warn.key);

              if (user) {
                await sendGraceDM(user, appId, appName, expEpoch, graceUntil);
              }

              await sendLog(
                buildGraceMessage({
                  appId,
                  appName,
                  userId,
                  expEpoch,
                  graceUntil,
                  serverId,
                  botId,
                  appType,
                  intervalLabel: warn.label,
                })
              );

              continue;
            }

            // Fase "expirado/recuperável": o único aviso dessa fase já é
            // enviado uma vez no momento em que a aplicação é desligada
            // (moveToRecoverableExpiredState, disparado por processExpirations).
            // Nenhum aviso repetido é enviado aqui.
          } catch (err) {
            await sendLog(
              buildErrorMessage({
                title: `${getEmoji("wrong") || "❌"} Erro ao verificar aplicação próxima do vencimento`,
                appId: info?.ID,
                appName: getAppName(info?.ID),
                userId: getAppClientId(info?.ID),
                error: err?.stack || err?.message || err,
              })
            );
          }
        }
      } catch (err) {
        console.error("[EXPIRACAO] Erro geral no loop de avisos:", err);
      } finally {
        warningRunning = false;
      }
    }

    async function processExpirations() {
      if (expirationRunning) return;
      expirationRunning = true;

      try {
        const all = expiracao.all();

        for (const info of all) {
          const appId = info.ID;
          const appName = getAppName(appId);
          const userId = getAppClientId(appId);
          const expEpoch = getExpirationEpochFromAppId(appId);
          const serverId = getAppServerId(appId);
          const botId = getAppBotId(appId);
          const appType = getAppType(appId);
          const productName = getProductName(appId);

          if (!expEpoch) continue;
          // Suspender no vencimento e manter recuperável por sete dias, em
          // qualquer provedor. A exclusão final é serializada com a renovação.

          const lifecycle = getAppLifecycleStatus(appId, expEpoch);
          saveLifecycleStatus(appId, lifecycle);

          try {
            if (lifecycle === "active") {
              // Renovação cancela qualquer espera deixada por uma tentativa
              // anterior. Um vencimento futuro começará com prazo novo.
              if (safeGet(expiracao, `${appId}.stopNextRetryAt`, 0)) expirationRetry.succeeded(expiracao, appId, "stop");
              if (safeGet(expiracao, `${appId}.finalDeleteNextRetryAt`, 0)) expirationRetry.succeeded(expiracao, appId, "finalDelete");
              continue;
            }

            if (lifecycle === "grace") {
              safeSet(expiracao, `${appId}.recoverable`, false);
              continue;
            }

            if (lifecycle === "expired_recoverable") {
              await withKeyLock(`app:${appId}`, async () => {
                const currentExpiry = getExpirationEpochFromAppId(appId);
                if (!currentExpiry || getAppLifecycleStatus(appId, currentExpiry) !== "expired_recoverable") return;
                if (!hasTruthy(appId, "expiredProcessedAt")) {
                  await moveToRecoverableExpiredState(appId, appName, userId, currentExpiry);
                } else if (!hasTruthy(appId, "appStopped")) {
                  // A primeira tentativa pode falhar quando a API está fora.
                  // Sem nova tentativa, o plano vence e o bot continua ligado
                  // durante todos os sete dias de recuperação.
                  if (expirationRetry.isDue(expiracao, appId, "stop")) {
                    const retry = await stopAppFromProviders(appId);
                    if (retry?.ok) {
                      safeSet(expiracao, `${appId}.appStopped`, true);
                      safeSet(expiracao, `${appId}.stopConfirmedAt`, Date.now());
                      expirationRetry.succeeded(expiracao, appId, "stop");
                    } else {
                      const schedule = expirationRetry.failed(expiracao, appId, "stop");
                      console.warn(`[EXPIRACAO] Stop pendente para ${appId} em ${retry?.provider || "host"}; nova tentativa em ${schedule.delayMs} ms.`);
                    }
                  }
                }
              });
              continue;
            }

            if (lifecycle === "deleted_final") {
              if (hasTruthy(appId, "finalCleanupDone")) continue;
              await withKeyLock(`app:${appId}`, async () => {
              const currentExpiry = getExpirationEpochFromAppId(appId);
              if (!currentExpiry || getAppLifecycleStatus(appId, currentExpiry) !== "deleted_final") return;
              if (!hasTruthy(appId, "providerRemovedAt") && !expirationRetry.isDue(expiracao, appId, "finalDelete")) return;

              // =========================
              // EXCLUSÃO DEFINITIVA — equivalente ao /deleteapp.
              // É só aqui, no fim do prazo de recuperação, que o app é de
              // fato excluído da hospedagem e removido de todos os
              // servidores do Discord. Até este ponto ele ficou apenas
              // desligado (e recuperável) desde a entrada em "expired_recoverable".
              // =========================
              let finalDeleteResult = { provider: getSavedProvider(appId), ok: true, deleted: true };
              if (!hasTruthy(appId, "providerRemovedAt")) {
                try {
                  finalDeleteResult = await deleteAppFromProviders(appId);
                } catch (err) {
                  finalDeleteResult = { ok: false, deleted: false, provider: "unknown", error: String(err?.message || err) };
                }
              }

              safeSet(expiracao, `${appId}.deletedProvider`, finalDeleteResult?.provider || "unknown");
              safeSet(expiracao, `${appId}.deletedSuccessfully`, !!finalDeleteResult?.deleted);

              if (!finalDeleteResult?.ok) {
                const schedule = expirationRetry.failed(expiracao, appId, "finalDelete");
                console.warn(
                  `[EXPIRACAO] Exclusão pendente para ${appId} em ${finalDeleteResult?.provider || "host"}; nova tentativa em ${schedule.delayMs} ms.`
                );
                // Um erro do host nunca deve apagar o cadastro nem o prazo de
                // recuperação local. A próxima varredura tentará novamente.
                return;
              }
              safeSet(expiracao, `${appId}.providerRemovedAt`, Date.now());
              expirationRetry.succeeded(expiracao, appId, "finalDelete");

              const botToken = getAppToken(appId);
              if (botToken) {
                try {
                  const finalGuildsResult = await removeBotFromAllGuilds(botToken);
                  if (finalGuildsResult?.errors?.length) {
                    console.warn(
                      `[EXPIRACAO] Falha ao remover bot ${appId} dos servidores (exclusão final):`,
                      JSON.stringify(finalGuildsResult)
                    );
                  }
                } catch (err) {
                  console.error(`[EXPIRACAO] Erro ao remover guilds na exclusão final de ${appId}:`, err);
                }
              }

              if (userId) {
                const user = await client.users.fetch(userId).catch(() => null);
                if (user) {
                  await sendFinalExpiredDM(user, appId, appName).catch((error) =>
                    console.warn(`[EXPIRACAO] DM final não entregue para ${appId}: ${error?.message || error}`));
                }
              }

              removeAppFromDatabases(appId);

              await sendLog(
                buildFinalDeletionMessage({
                  appId,
                  appName,
                  userId,
                  serverId,
                  botId,
                  appType,
                  productName,
                })
              );
              });
            }
          } catch (err) {
            await sendLog(
              buildErrorMessage({
                title: `${getEmoji("wrong") || "❌"} Erro inesperado ao processar aplicação expirada`,
                appId,
                appName,
                userId,
                error: err?.stack || err?.message || err,
              })
            );
          }
        }
      } catch (err) {
        console.error("[EXPIRACAO] Erro geral no loop de expiração:", err);
      } finally {
        expirationRunning = false;
      }
    }

    await sendLog(
      buildSuccessMessage(
        [
          `${getEmoji("correct") || "✅"} O sistema de monitoramento de aplicações foi iniciado com sucesso.`,
          "",
          `**${getEmoji("cloud") || "☁️"} Canal de expirações:** <#${getExpirationChannelId()}>`,
          `**${getEmoji("warn") || "⚠️"} Aviso de pré-vencimento:** \`1x\` (\`2 horas\` antes / \`5 minutos\` para teste grátis) — apenas avisa`,
          `**${getEmoji("time") || "🕒"} Suspensão:** no vencimento`,
          `**${getEmoji("cloud") || "☁️"} Recuperação:** \`7 dias\` após vencer — arquivos preservados, \`1x\` aviso`,
          `**${getEmoji("delete") || "▫️"} Exclusão final:** após 7 dias, somente se ainda vencida e se a hospedagem confirmar a remoção`,
          `**${getEmoji("time") || "🕒"} Verificação de avisos:** a cada ${WARNING_INTERVAL / 1000} segundos`,
          `**${getEmoji("time") || "🕒"} Verificação de expiração:** a cada ${EXPIRATION_INTERVAL / 1000} segundos`,
          `**${getEmoji("cloud") || "☁️"} Backup automático:** disponível somente no provedor Vertra`,
          `**${getEmoji("delete") || "▫️"} Limpeza local final:** \`apps + infoapps + expiracao + appsuser\` somente após fim da recuperação`,
          `**${getEmoji("vscode") || "💻"} Provedores suportados:** \`ShardCloud, Enzonic, Heaven, XSystem, Monkey, CamposCloud, Vertra\``,
        ].join("\n")
      )
    );

    setInterval(() => {
      processWarnings().catch((err) => {
        console.error("[EXPIRACAO] Falha em processWarnings:", err);
      });
    }, WARNING_INTERVAL);

    setInterval(() => {
      processExpirations().catch((err) => {
        console.error("[EXPIRACAO] Falha em processExpirations:", err);
      });
    }, EXPIRATION_INTERVAL);
  },
};
module.exports.calculateRecoveryUntil = calculateRecoveryUntil;
module.exports.stopShardCloudConfirmed = stopShardCloudConfirmed;
