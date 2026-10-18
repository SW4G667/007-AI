// commands/reiniciar-all.js
//
// Reinicia TODAS as aplicações registradas na CamposCloud, uma por uma,
// respeitando rate limit (429) com retry/backoff — mesma lógica usada no
// deploy.js para restart/run individual.

const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const fs = require("fs");
const path = require("path");
const fetch = require("node-fetch");

const { geral, apps, infoapps, perms } = require("../../src/functions/databases.js");
const { getEmoji } = require("../functions/emojis.js");
const { createProgressMessenger } = require("../functions/progressMessenger.js");
const {
  CAMPOSCLOUD_API_BASE,
  getCamposCloudToken,
  requestLegacyResult,
} = require("../functions/camposcloud.js");

// ─── Emojis dinâmicos (usa os emojis personalizados do próprio bot) ───────────
function buildE() {
  return {
    loading: getEmoji("loading") || "⏳",
    power:   getEmoji("power")   || "🔌",
    reload:  getEmoji("reload")  || "🔄",
    check:   getEmoji("correct") || "✅",
    wrong:   getEmoji("wrong")   || "❌",
    warn:    getEmoji("warn")    || "⚠️",
    chart:   getEmoji("chart")   || "📊",
    robot:   getEmoji("robot")   || "🤖",
    skip:    getEmoji("chevron_arrow") || "⏭️",
    clock:   getEmoji("clock")   || "🕐",
    shield:  getEmoji("shield")  || "🛡️",
    rocket:  getEmoji("rocket")  || "🚀",
    folder:  getEmoji("folder")  || "📁",
    lock:    getEmoji("lock")    || "🔒",
  };
}

const E = new Proxy({}, { get: (_, key) => buildE()[key] ?? "" });

// ─── Barra de progresso visual ────────────────────────────────────────────────
function buildProgressBar(processed, total, size = 20) {
  const safeTotal = Math.max(total, 1);
  const ratio = Math.min(Math.max(processed / safeTotal, 0), 1);
  const filled = Math.round(ratio * size);
  const empty = size - filled;
  const percent = Math.round(ratio * 100);

  return `**Porcentagem de Aplicações Reiniciadas:** **${percent}%**`;
}

const FETCH_TIMEOUT_MS = 20000;
const BETWEEN_APPS_DELAY_MS = 700;
const BETWEEN_RESTART_ATTEMPTS_DELAY_MS = 1500;

const RATE_LIMIT_STATUS_CODE = 429;
const MAX_RATE_LIMIT_RETRIES = 5;
const RATE_LIMIT_BASE_DELAY_MS = 2000;

// A cada quantos apps processados a mensagem de progresso é atualizada.
// Evita bater no rate limit de edição de mensagens do Discord em listas grandes.
const PROGRESS_UPDATE_EVERY = 3;

// =========================
// HELPERS
// =========================
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function readApiKeyFromConfigJson() {
  try {
    const possiblePaths = [
      path.resolve(process.cwd(), "databases/config.json"),
      path.resolve(__dirname, "../../databases/config.json"),
      path.resolve(__dirname, "../databases/config.json"),
    ];

    for (const filePath of possiblePaths) {
      if (!fs.existsSync(filePath)) continue;

      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw || "{}");
      const key = String(parsed?.apikey || "").trim();

      if (key) return key;
    }

    return "";
  } catch {
    return "";
  }
}

function getCamposCloudApiKey() {
  return String(
    getCamposCloudToken() ||
      readApiKeyFromConfigJson() ||
      safeDbGet(geral, "camposcloud_token", "") ||
      safeDbGet(geral, "camposcloud_api_key", "") ||
      safeDbGet(geral, "apikey", "") ||
      process.env.CAMPOSCLOUD_API_KEY ||
      ""
  ).trim();
}

function isCamposCloudProvider(appId) {
  const provider = String(
    safeDbGet(infoapps, `${appId}.provedor`, "") ||
      safeDbGet(infoapps, `${appId}.provider`, "")
  )
    .toLowerCase()
    .trim();

  return !provider || provider === "camposcloud";
}

function getAppName(appId) {
  return (
    safeDbGet(infoapps, `${appId}.nome`) ||
    safeDbGet(infoapps, `${appId}.name`) ||
    "Sem nome"
  );
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`Timeout: sem resposta da CamposCloud em ${timeoutMs}ms.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function parseResponseBodyTextSafe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw_text: String(text).slice(0, 500) };
  }
}

async function camposcloudRequest(url, options = {}) {
  return requestLegacyResult(url, {
    ...options,
    token: options.token || getCamposCloudApiKey(),
  });
}

function parseRetryAfterMs(result) {
  try {
    const headers = result?.headers;
    if (!headers) return null;

    const headerVal =
      typeof headers.get === "function"
        ? headers.get("retry-after")
        : headers["retry-after"] || headers["Retry-After"];

    if (!headerVal) return null;

    const asSeconds = Number(headerVal);
    if (!Number.isNaN(asSeconds)) return Math.max(0, asSeconds * 1000);

    const asDate = new Date(headerVal).getTime();
    if (!Number.isNaN(asDate)) return Math.max(0, asDate - Date.now());

    return null;
  } catch {
    return null;
  }
}

async function requestWithRateLimitRetry(
  requestFn,
  { maxRetries = MAX_RATE_LIMIT_RETRIES, baseDelay = RATE_LIMIT_BASE_DELAY_MS, label = "request" } = {}
) {
  let lastResult = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const result = await requestFn();
    lastResult = result;

    if (result.ok || result.status !== RATE_LIMIT_STATUS_CODE) {
      return result;
    }

    if (attempt >= maxRetries) {
      console.log(`[REINICIAR-ALL][RATE_LIMIT] ${label}: esgotou ${maxRetries} tentativas.`);
      return result;
    }

    const retryAfterMs = parseRetryAfterMs(result);
    const backoffMs = retryAfterMs ?? baseDelay * attempt;

    console.log(`[REINICIAR-ALL][RATE_LIMIT] ${label}: 429 (tentativa ${attempt}/${maxRetries}), aguardando ${backoffMs}ms.`);
    await sleep(backoffMs);
  }

  return lastResult;
}

async function updateCamposCloudAppStatus(appId, apiKey, status) {
  const safeAppId = encodeURIComponent(String(appId || "").trim());

  return await camposcloudRequest(`${CAMPOSCLOUD_API_BASE}/apps/${safeAppId}/status`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ status }),
  });
}

// Tenta "restart"; se falhar, cai pra "run" (mesma lógica do /deploy).
async function restartOrStartCamposCloudApp(appId, apiKey) {
  const restartResult = await requestWithRateLimitRetry(
    () => updateCamposCloudAppStatus(appId, apiKey, "restart"),
    { label: `restart(${appId})` }
  );

  if (restartResult.ok) {
    return { ok: true, mode: "restart", result: restartResult };
  }

  await sleep(BETWEEN_RESTART_ATTEMPTS_DELAY_MS);

  const startResult = await requestWithRateLimitRetry(
    () => updateCamposCloudAppStatus(appId, apiKey, "run"),
    { label: `run(${appId})` }
  );

  return { ok: startResult.ok, mode: "run", result: startResult, previous: restartResult };
}

function buildProgressEmbed({ total, processed, restarted, failed, skipped, currentAppName = null }) {
  const description = [
    `Reiniciando todas as aplicações registradas na **CamposCloud**, uma por uma, respeitando o limite de requisições da API.`,
    "",
    buildProgressBar(processed, total),
    `**Progresso:** \`${processed}/${total}\``,
    "",
    `${E.check} **Reiniciadas:** \`${restarted}\``,
    `${E.wrong} **Falharam:** \`${failed}\``,
    `${E.skip} **Puladas (provedor não suportado):** \`${skipped}\``,
  ];

  if (currentAppName) {
    description.push("", `${E.robot} **Aplicação atual:** \`${currentAppName}\``);
  }

  return new EmbedBuilder()
    .setColor("#FFFFFF")
    .setTitle(`${E.loading} Reiniciando aplicações...`)
    .setDescription(description.join("\n"))
    .setFooter({ text: "CamposCloud • Reinício em massa" })
    .setTimestamp();
}

function buildFinalEmbed({ total, restarted, failed, skipped, failedList }) {
  const hasFailures = failed > 0;

  const description = [
    buildProgressBar(total, total),
    "",
    `${E.chart} **Total de aplicações:** \`${total}\``,
    `${E.check} **Reiniciadas com sucesso:** \`${restarted}\``,
    `${E.wrong} **Falharam:** \`${failed}\``,
    `${E.skip} **Puladas (provedor não suportado, ex: vertra):** \`${skipped}\``,
  ];

  if (failedList.length) {
    const preview = failedList
      .slice(0, 15)
      .map((f) => `${E.wrong} \`${f.appId}\` (${f.appName}) — ${f.reason}`)
      .join("\n");

    description.push("", `${E.warn} **Falhas:**`, preview);

    if (failedList.length > 15) {
      description.push(`_...e mais ${failedList.length - 15} falha(s)._`);
    }
  } else {
    description.push("", `${E.shield} Todas as aplicações elegíveis foram reiniciadas com sucesso.`);
  }

  return new EmbedBuilder()
    .setColor(hasFailures ? "#FFAA00" : "#00C853")
    .setTitle(
      hasFailures
        ? `${E.warn} Reinício em massa concluído com alertas`
        : `${E.check} Reinício em massa concluído`
    )
    .setDescription(description.join("\n"))
    .setFooter({ text: "CamposCloud • Processo finalizado" })
    .setTimestamp();
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("reiniciar-all")
    .setDescription("Reinicia todas as aplicações registradas na CamposCloud."),

  async execute(interaction) {
    try {
      if (!hasPerm(interaction.user.id)) {
        return await interaction.reply({
          embeds: [
            new EmbedBuilder()
              .setColor("#FF0000")
              .setTitle(`${E.lock} Sem permissões`)
              .setDescription("Você não tem permissão para usar este comando.")
              .setTimestamp(),
          ],
          ephemeral: true,
        });
      }

      const apiKey = getCamposCloudApiKey();
      if (!apiKey) {
        return await interaction.reply({
          embeds: [
            new EmbedBuilder()
              .setColor("#FF0000")
              .setTitle(`${E.warn} Token da CamposCloud não configurado`)
              .setDescription(
                "Configure `geral.camposcloud_token` (ou a variável de ambiente `CAMPOSCLOUD_TOKEN`) para usar este comando."
              )
              .setTimestamp(),
          ],
          ephemeral: true,
        });
      }

      const allApps = safeAll(apps)
        .map((a) => String(a?.ID ?? a?.id ?? a ?? "").trim())
        .filter(Boolean);

      if (!allApps.length) {
        return await interaction.reply({
          embeds: [
            new EmbedBuilder()
              .setColor("#FF0000")
              .setTitle(`${E.wrong} Nenhuma aplicação encontrada`)
              .setDescription("Não há nenhuma aplicação registrada no banco de dados.")
              .setTimestamp(),
          ],
          ephemeral: true,
        });
      }

      await interaction.deferReply({ ephemeral: true });

      // Reiniciar muitos apps (com retries de rate limit) pode passar dos
      // ~15min de vida do token da interação. O messenger detecta isso e
      // abre uma mensagem nova no canal pra continuar o progresso.
      const messenger = createProgressMessenger(interaction);

      await messenger.send({
        embeds: [
          buildProgressEmbed({ total: allApps.length, processed: 0, restarted: 0, failed: 0, skipped: 0 }),
        ],
      });

      let restarted = 0;
      let failed = 0;
      let skipped = 0;
      const failedList = [];

      for (let i = 0; i < allApps.length; i++) {
        const appId = allApps[i];
        const appName = getAppName(appId);

        if (!isCamposCloudProvider(appId)) {
          skipped++;
        } else {
          try {
            const result = await restartOrStartCamposCloudApp(appId, apiKey);

            if (result.ok) {
              restarted++;
            } else {
              failed++;
              const reason =
                result?.result?.body?.message ||
                result?.result?.body?.error ||
                `HTTP ${result?.result?.status ?? "?"}`;
              failedList.push({ appId, appName, reason: String(reason).slice(0, 200) });
            }
          } catch (err) {
            failed++;
            failedList.push({
              appId,
              appName,
              reason: String(err?.message || err).slice(0, 200),
            });
          }
        }

        const processed = i + 1;
        const isLast = processed === allApps.length;

        if (isLast || processed % PROGRESS_UPDATE_EVERY === 0) {
          await messenger
            .send({
              embeds: [
                buildProgressEmbed({
                  total: allApps.length,
                  processed,
                  restarted,
                  failed,
                  skipped,
                  currentAppName: isLast ? null : appName,
                }),
              ],
            })
            .catch(() => {});
        }

        // Pausa entre apps pra não bater rate limit da CamposCloud.
        if (!isLast) {
          await sleep(BETWEEN_APPS_DELAY_MS);
        }
      }

      return await messenger.send({
        embeds: [
          buildFinalEmbed({ total: allApps.length, restarted, failed, skipped, failedList }),
        ],
      });
    } catch (err) {
      console.error("[reiniciar-all] Erro ao reiniciar aplicações:", err);

      const msg = err?.message
        ? `\`${String(err.message).slice(0, 1500)}\``
        : "`Erro desconhecido`";

      const errorEmbed = new EmbedBuilder()
        .setColor("#FF0000")
        .setTitle(`${E.wrong} Erro ao reiniciar aplicações`)
        .setDescription(msg)
        .setTimestamp();

      try {
        if (interaction.deferred || interaction.replied) {
          return await interaction.editReply({ embeds: [errorEmbed] });
        }

        return await interaction.reply({
          embeds: [errorEmbed],
          ephemeral: true,
        });
      } catch {
        return;
      }
    }
  },
};