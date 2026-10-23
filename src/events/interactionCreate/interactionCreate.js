const { readyTimeout } = require("../../functions/deployPolicy.js");
"use strict";

const {
  ActionRowBuilder,
  ButtonBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  ButtonStyle,
  TextInputStyle,

  // Components V2
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} = require("discord.js");

const axios = require("axios");
const fs = require("fs");
const AdmZip = require("adm-zip");
const moment = require("moment");
require("moment/locale/pt-br");

const {
  geral,
  produto,
  appsuser,
  expiracao,
  infoapps,
  perms,
} = require("../../../src/functions/databases.js");

const { getEmoji } = require("../../../src/functions/emojis.js");
const {
  CAMPOSCLOUD_API_BASE,
  getCamposCloudToken,
  requestLegacyResult,
  readApplicationFile,
} = require("../../../src/functions/camposcloud.js");
const shardcloud = require("../../../src/functions/shardcloud.js");
const pterodactyl = require("../../../src/functions/pterodactyl.js");
const sharedPteroApps = require("../../functions/sharedPteroApps.js");
const managedAppFiles = require("../../functions/managedAppFiles.js");
const { replaceManagedToken } = require("../../functions/managedTokenUpdate.js");
const botHealth = require("../../../src/functions/botHealth.js");
const hostedBotRepair = require("../../../src/functions/hostedBotRepair.js");
const { syncManagedProfile } = require("../../../src/functions/managedProfiles.js");
const shardcloudRuntimeRepair = require("../../../src/functions/shardcloudRuntimeRepair.js");

// ── Painel Admin (/panel) ────────────────────────────────────────────────────
const { handlePanelInteractions } = require("../../../src/slashCommands/panel.js");
const { handlePublicPanelInteractions } = require("../../../src/slashCommands/canal-comandos.js");
const { handleCommunityInteraction } = require("../../../src/functions/communitySystems.js");
const interactionSafety = require("../../../src/functions/interactionSafety.js");
const { getOwnedAppIds } = require("../../../src/functions/appOwnership.js");
const { handleManualApprovalInteraction } = require("../../../src/slashCommands/aprovar-carrinho.js");
// ── Info User (/info-user) ───────────────────────────────────────────────────
const { handleInfoUserInteractions } = require("../../../src/slashCommands/infouser.js");
// ── Teste Grátis (/teste-gratis) ─────────────────────────────────────────────
const { handleTesteGratisInteractions } = require("../../../src/slashCommands/testegratis.js");
// ─────────────────────────────────────────────────────────────────────────────

// Erros da API do host podem conter Authorization, corpo HTTP e caminhos do
// servidor. O painel e o log recebem somente dados estruturados permitidos.
function safePanelHostError(error) {
  const rawStatus = Number(error?.status ?? error?.response?.status ?? 0);
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : null;
  const allowedCodes = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "HOST_PROVIDER_TIMEOUT", "HOST_PROVIDER_UNAVAILABLE", "HOST_STOP_UNCONFIRMED", "HOST_APP_NOT_FOUND"]);
  const candidate = String(error?.code || "").toUpperCase();
  const code = allowedCodes.has(candidate) ? candidate : "HOST_QUERY_FAILED";
  return { code, status };
}

function panelFailureDescription(reference) {
  return `Não foi possível consultar esta aplicação agora. Tente novamente em alguns instantes.\nCódigo de suporte: \`${reference}\``;
}

function panelFailure(error, reference) {
  return { description: panelFailureDescription(reference), log: safePanelHostError(error) };
}

// The container resource endpoint describes a shared server, not the Discord
// connection of one application. A fresh heartbeat from that application's
// Bot ID is direct evidence of a ready Discord client. If either probe is
// unavailable, keep the result uncertain instead of reporting a bot failure.
function resolvePanelRuntime({
  mappingError = false,
  provider = "",
  hasPteroSlot = false,
  statusData = null,
  statusValue = "unknown",
  heartbeatOnline = false,
  persistedRuntime = "",
  persistedAt = 0,
  hostProbeFailed = false,
  now = Date.now(),
} = {}) {
  const state = String(statusValue || "unknown").toLowerCase();
  const savedState = String(persistedRuntime || "").toLowerCase();
  const hosted = hasPteroSlot || provider === "shardcloud";
  const explicitlyStopped = ["offline", "stopped", "stopping"].includes(state);
  const explicitlyFailed = ["error", "failed", "crashed", "exited"].includes(state);
  const hostRunning = ["running", "online", "started", "starting"].includes(state);
  const recentlyStarting = savedState === "starting" && Number(persistedAt) > 0 &&
    now >= Number(persistedAt) && now - Number(persistedAt) < 90000;
  const lastOnline = savedState === "online" && Number(persistedAt) > 0
    ? `; último registro online <t:${Math.floor(Number(persistedAt) / 1000)}:R>` : "";

  let runtimeState = "unavailable";
  let runtimeDetail = "estado da hospedagem não confirmado agora";
  if (mappingError) {
    runtimeState = "error";
    runtimeDetail = "vínculo da hospedagem inválido; contate o suporte";
  } else if (hosted) {
    if (explicitlyStopped) {
      runtimeState = "offline";
      runtimeDetail = "";
    } else if (explicitlyFailed) {
      runtimeState = "error";
      runtimeDetail = "processo encerrado na hospedagem";
    } else if (heartbeatOnline) {
      // A leitura precisa ser recente e vinculada ao Bot ID; o chamador valida
      // isso com botHealth.checkHeartbeat antes de chegar aqui.
      runtimeState = "online";
      runtimeDetail = "conexão com o Discord confirmada";
    } else if (state === "starting" || (hostRunning && recentlyStarting)) {
      runtimeState = "starting";
      runtimeDetail = "aguardando confirmação da conexão com o Discord";
    } else if (hostRunning) {
      runtimeState = "unconfirmed";
      runtimeDetail = "processo ativo; aguardando heartbeat recente desta aplicação";
    } else if (recentlyStarting) {
      runtimeState = "starting";
      runtimeDetail = "inicialização solicitada; aguardando resposta da hospedagem";
    } else {
      runtimeState = "unavailable";
      runtimeDetail = `${hostProbeFailed ? "hospedagem indisponível para consulta" : "estado da hospedagem não confirmado agora"}${lastOnline}`;
    }
  } else if (pterodactyl.PROVIDERS.includes(provider)) {
    runtimeState = "error";
    runtimeDetail = "servidor da aplicação não pôde ser resolvido";
  } else if (explicitlyStopped) {
    runtimeState = "offline";
    runtimeDetail = "";
  } else if (explicitlyFailed) {
    runtimeState = "error";
    runtimeDetail = "processo encerrado na hospedagem";
  } else if (state === "starting") {
    runtimeState = "starting";
    runtimeDetail = "aguardando confirmação da conexão com o Discord";
  } else if (hostRunning) {
    runtimeState = "unconfirmed";
    runtimeDetail = "sem confirmação recente do Discord";
  } else {
    runtimeDetail = `${hostProbeFailed ? "hospedagem indisponível para consulta" : "estado da hospedagem não confirmado agora"}${lastOnline}`;
  }

  // Keep Start conservative when a previous online process cannot be queried.
  // Neither this UI hint nor a persisted state is proof of current Discord
  // connectivity; only runtimeState === online means confirmed above.
  const hostUnknown = !statusData || state === "unknown";
  const processRunning = !mappingError && !explicitlyStopped && !explicitlyFailed && (
    hostRunning || runtimeState === "online" ||
    (hostUnknown && ["online", "starting"].includes(savedState))
  );
  return { runtimeState, runtimeDetail, processRunning };
}

module.exports = {
  name: "interactionCreate",
  async execute(interaction, client) {
    if (!interaction.isMessageComponent() && !interaction.isModalSubmit()) return;

    // ── Filtro: ignorar interações que pertencem ao compras.js ──
    const _cid2 = interaction.customId ?? "";
    const _isComprasOnly =
      _cid2.endsWith("_comprar") ||
      _cid2.startsWith("planbuy:") ||
      _cid2.startsWith("planinfo:") ||
      _cid2.startsWith("planpick:") ||
      _cid2.endsWith("_finalizarpedido") ||
      _cid2.endsWith("_free") ||
      _cid2.endsWith("_pixmanual") ||
      _cid2.startsWith("pixmanual_") ||
      (!_cid2.startsWith("testegratis_") && _cid2.endsWith("_cancelar")) ||
      _cid2.endsWith("_enviarbuteco") ||
      _cid2.endsWith("_selectplano") ||
      _cid2.endsWith("_modalenvbuteco") ||
      (_cid2.startsWith("free_") && _cid2.endsWith("_modal"));
    if (_isComprasOnly) return;
    // ────────────────────────────────────────────────────────────

    if (_cid2.startsWith("manualapprove:")) {
      try {
        await handleManualApprovalInteraction(interaction);
      } catch (error) {
        const ref = `MAN-${Date.now().toString(36).toUpperCase()}`;
        console.error(`[MANUAL APPROVAL ${ref}] Pedido ${interaction.channelId}:`, error?.stack || error);
        await interactionSafety.reply(interaction, { content: `❌ Não foi possível confirmar este pedido. Código: \`${ref}\`.` });
      }
      return;
    }

    // ── Tickets, pagamentos e sorteios ────────────────────────────
    if ((interaction.customId ?? "").startsWith("community_")) {
      const handled = await handleCommunityInteraction(interaction).catch(async (err) => {
        console.error("[COMMUNITY SYSTEMS] Erro:", err?.stack || err);
        await interactionSafety.reply(interaction,{content:"❌ Não foi possível concluir esta ação. O erro foi registrado sem derrubar o bot."});
        return true;
      });
      if (handled) return;
    }

    // ── Rotear para o painel público (/canal-comandos) ────────────
    if ((interaction.customId ?? "").startsWith("public_")) {
      const handled = await handlePublicPanelInteractions(interaction).catch((err) => {
        console.error("[PUBLIC PANEL] Erro:", err);
        return false;
      });
      if (handled) return;
    }

    // ── Rotear para o painel admin (/panel) ──────────────────────
    if ((interaction.customId ?? "").startsWith("panel_")) {
      const handled = await handlePanelInteractions(interaction).catch(async (err) => {
        const ref = `PNL-${Date.now().toString(36).toUpperCase()}`;
        console.error(`[PANEL ${ref}] Erro:`, err?.stack || err);
        await interactionSafety.reply(interaction,{content:`❌ Não foi possível concluir esta ação. Código: \`${ref}\`.`});
        return true;
      });
      if (handled) return;
    }
    // ─────────────────────────────────────────────────────────────

    // ── Rotear para /teste-gratis ────────────────────────────────
    if (
      (interaction.customId ?? "").startsWith("testegratis_")
    ) {
      const handled = await handleTesteGratisInteractions(interaction).catch(async (err) => {
        const ref = `TRI-${Date.now().toString(36).toUpperCase()}`;
        console.error(`[TESTE-GRATIS ${ref}] Erro:`, err?.stack || err);
        await interactionSafety.reply(interaction,{content:`❌ Não foi possível concluir o teste. Código: \`${ref}\`.`});
        return true;
      });
      if (handled) return;
    }
    // ─────────────────────────────────────────────────────────────

    // ── Rotear para /info-user ────────────────────────────────────
    if ((interaction.customId ?? "").startsWith("iu_")) {
      const handled = await handleInfoUserInteractions(interaction).catch((err) => {
        console.error("[INFO-USER] Erro:", err);
        return false;
      });
      if (handled) return;
    }
    // ─────────────────────────────────────────────────────────────

    // ── Select Menu Público de Catálogo de Bots ───────────────────
    // Ao selecionar um bot no select menu, abre o carrinho diretamente
    // sem mostrar mensagem intermediária — comportamento igual ao botão "Comprar Agora"
    if (interaction.isStringSelectMenu() && interaction.customId === "catalog_select_bot") {
      // Se o usuário desseleccionou (minValues=0), ignorar silenciosamente
      if (!interaction.values || interaction.values.length === 0) return;

      const { produto: produtoDB, carrinhos: carrinhooDB } = require("../../../src/functions/databases.js");
      const {
        buildCartPanel,
        findOpenCartThread,
        getStaffAndPermsUserIds,
      } = require("./compras.js");
      const { buildSelectMenuPublicoContainer } = require("../../slashCommands/enviarmensagem.js");
      const { MessageFlags: MF2, ChannelType: CT2 } = require("discord.js");

      const safeDbGet = (db, key, def) => { try { return db.get(key) ?? def; } catch { return def; } };
      const safeDbSet = (db, key, val) => { try { db.set(key, val); } catch {} };

      const selectedId = interaction.values[0];
      const infoProduto = safeDbGet(produtoDB, selectedId, null);

      if (!infoProduto) {
        await interaction.reply({
          content: `${getEmoji("wrong") || "❌"} | Produto não encontrado.`,
          flags: MF2.Ephemeral,
        }).catch(console.error);
        return;
      }

      // Verifica se já tem carrinho (tópico) aberto
      const existing = await findOpenCartThread(interaction);

      if (existing) {
        await interaction.reply({
          content: `${getEmoji("cart") || "🛒"} | Você já possui um carrinho aberto: ${existing.url}`,
          flags: MF2.Ephemeral,
        }).catch(console.error);
        return;
      }

      // ── Reseta o select menu visualmente (remove item selecionado) ──
      // Faz update na mensagem original com o container reconstruído,
      // o que faz o select voltar ao placeholder sem nenhum item marcado.
      const resetContainer = buildSelectMenuPublicoContainer(interaction.client);
      if (resetContainer) {
        await interaction.update({
          components: [resetContainer],
          flags: MF2.IsComponentsV2,
        }).catch(() => {});
      } else {
        await interaction.deferUpdate().catch(() => {});
      }

      // O carrinho é criado como um TÓPICO (thread) dentro do próprio canal
      // onde o painel/select de vendas foi enviado, não mais um canal novo.
      const painelChannel = interaction.channel;

      if (
        !painelChannel ||
        ![CT2.GuildText, CT2.GuildAnnouncement].includes(painelChannel.type)
      ) {
        await interaction.followUp({
          content: `${getEmoji("wrong") || "❌"} | Este painel precisa estar em um canal de texto para criar tópicos.`,
          flags: MF2.Ephemeral,
        }).catch(() => {});
        return;
      }

      // Cria o tópico como PRIVADO (igual ao /teste-gratis). Se falhar, cai
      // para um tópico público criado a partir de uma mensagem semente.
      let channel = await painelChannel.threads.create({
        name: `🛒・${interaction.user.username}`.slice(0, 100),
        type: CT2.PrivateThread,
        autoArchiveDuration: 1440,
        invitable: false,
        reason: `Carrinho de compra de ${interaction.user.tag}`,
      }).catch((err) => {
        console.error("[CARRINHO select] Erro ao criar tópico privado:", err?.message || err);
        return null;
      });

      if (!channel) {
        try {
          const seedMsg = await painelChannel.send({
            content: `${getEmoji("loading") || "⏳"}`,
            flags: MF2.SuppressNotifications,
          }).catch(() => null);

          if (seedMsg) {
            channel = await seedMsg.startThread({
              name: `🛒・${interaction.user.username}`.slice(0, 100),
              autoArchiveDuration: 1440,
            }).catch(() => null);
            await seedMsg.delete().catch(() => {});
          }
        } catch {}
      }

      if (!channel) {
        await interaction.followUp({
          content: `${getEmoji("wrong") || "❌"} | Não foi possível criar o tópico do carrinho.`,
          flags: MF2.Ephemeral,
        }).catch(() => {});
        return;
      }

      safeDbSet(carrinhooDB, `${channel.id}.valor`, Number(infoProduto.valor || 0));
      safeDbSet(carrinhooDB, `${channel.id}.status`, "carregando");
      safeDbSet(carrinhooDB, `${channel.id}.selectedPlan`, "mensal");
      safeDbSet(carrinhooDB, `${channel.id}.productId`, selectedId);
      safeDbSet(carrinhooDB, `${channel.id}.buyerId`, interaction.user.id);

      // Em vez de thread.members.add() (que gera a mensagem de sistema "X
      // adicionou Y ao tópico"), apenas mencionamos o comprador + staff +
      // pessoas com permissões no painel enviado a seguir.
      const idsParaAdicionar = await getStaffAndPermsUserIds(interaction.guild);
      const extraIds = [...idsParaAdicionar].filter(uid => uid !== interaction.user.id);

      // Envia nova mensagem ephemeral com o resultado, com botão para acessar o carrinho
      await interaction.followUp({
        content: `${getEmoji("correct") || "✅"} | **Carrinho criado com sucesso!**`,
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setLabel("Ir para o carrinho")
              .setEmoji(`${getEmoji("arrow") || "➡️"}`)
              .setURL(channel.url)
              .setStyle(ButtonStyle.Link)
          ),
        ],
        flags: MF2.Ephemeral,
      }).catch(() => {});

      // Envia o painel de compra no canal do carrinho (igual ao fluxo do botão _comprar)
      await channel.send(
        buildCartPanel({
          guild: interaction.guild,
          user: interaction.user,
          productId: selectedId,
          channelId: channel.id,
          extraMemberIds: extraIds,
        })
      ).catch(console.error);

      return;
    }
    // ─────────────────────────────────────────────────────────────

    moment.locale("pt-br");

    function makeContainer({ title, description, sections = [], rows = [], footer = null }) {
      const container = new ContainerBuilder();

      if (title) {
        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`# ${title}`)
        );
      }

      if (description) {
        if (title) {
          container.addSeparatorComponents(
            new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
          );
        }

        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(description)
        );
      }

      for (const section of sections) {
        if (!section) continue;

        container.addSeparatorComponents(
          new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
        );

        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(section)
        );
      }

      for (const row of rows) {
        if (!row) continue;

        container.addSeparatorComponents(
          new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
        );

        container.addActionRowComponents(row);
      }

      if (footer) {
        container.addSeparatorComponents(
          new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
        );

        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(footer)
        );
      }

      return container;
    }

    function makePanel({
      title,
      description,
      sections = [],
      rows = [],
      footer = null,
      ephemeral = false,
    }) {
      return {
        components: [
          makeContainer({
            title,
            description,
            sections,
            rows,
            footer,
          }),
        ],
        flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
      };
    }

    const safeDbGet = (db, key, fallback = null) => {
      try {
        if (!db || typeof db.get !== "function") return fallback;
        const value = db.get(key);
        return value === undefined || value === null ? fallback : value;
      } catch {
        return fallback;
      }
    };

    const safeDbSet = (db, key, value) => {
      try {
        if (!db || typeof db.set !== "function") return;
        db.set(key, value);
      } catch {}
    };

    const isSnowflake = (v) => /^\d{15,22}$/.test(String(v || "").trim());

    const dbGet = (appId, key, fallback = null) => {
      const v = safeDbGet(infoapps, `${appId}.${key}`, fallback);
      return v === undefined || v === null ? fallback : v;
    };

    const dbSet = (appId, key, value) => safeDbSet(infoapps, `${appId}.${key}`, value);

    function normalizeToken(value) {
      return String(value || "").trim();
    }

    function isLikelyDiscordBotToken(token) {
      const raw = normalizeToken(token);
      return /^[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{6,}\.[A-Za-z0-9_\-]{20,}$/.test(raw);
    }

    function decodeDiscordIdFromToken(token) {
      try {
        const firstPart = String(token || "").split(".")[0];
        if (!firstPart) return null;

        let normalized = firstPart.replace(/-/g, "+").replace(/_/g, "/");
        while (normalized.length % 4 !== 0) normalized += "=";

        const decoded = Buffer.from(normalized, "base64").toString("utf8").trim();
        if (!/^\d{16,20}$/.test(decoded)) return null;

        return decoded;
      } catch {
        return null;
      }
    }

  function getSavedProvider(appId) {
    return String(
      safeDbGet(infoapps, `${appId}.provedor`, "") ||
      safeDbGet(infoapps, `${appId}.provider`, "") ||
      "unknown"
    ).trim().toLowerCase();
  }

  function shardCloudPrimaryMode() {
    const raw = String(process.env.VALTREX_HOST_MODE || process.env.VALTREX_PRIMARY_PROVIDER || "shardcloud").trim().toLowerCase();
    return !["legacy", "multi", "enzonic", "pterodactyl", "camposcloud"].includes(raw);
  }

  function getShardCloudRemoteId(appId) {
    return String(
      safeDbGet(infoapps, `${appId}.remoteAppId`, "") ||
      safeDbGet(infoapps, `${appId}.shardcloudAppId`, "") ||
      appId
    ).trim();
  }

  function getShardCloudAuth(appId) {
    const slot = Number(
      safeDbGet(infoapps, `${appId}.shardSlot`, null) ||
      safeDbGet(infoapps, `${appId}.providerSlot`, 1) ||
      1
    );
    let auth = shardcloud.getTokenForSlot(slot);
    if (!auth?.token) {
      const fallback = shardcloud.getTokenSlots()[0] || null;
      if (fallback?.token) auth = fallback;
    }
    if (!auth?.token) {
      const error = new Error(`A API da ShardCloud não está configurada. Configure SHARDCLOUD_1_API_TOKEN no .env ou pelo /panel.`);
      error.code = "SHARDCLOUD_TOKEN_MISSING";
      throw error;
    }
    return auth;
  }

  function getCamposCloudApiKey() {
  return String(
    getCamposCloudToken() ||
    process.env.CAMPOSCLOUD_API_KEY ||
    safeDbGet(geral, "camposcloud_token", "") ||
    safeDbGet(geral, "camposcloud_api_key", "") ||
    safeDbGet(geral, "apikey", "") ||
    ""
  ).trim();
}

function getCamposCloudHeaders(extra = {}) {
  const apiKey = getCamposCloudApiKey();

  if (!apiKey) {
    throw new Error("API Key da hospedagem não configurada.");
  }

  return {
    "api-token": apiKey,
    ...extra,
  };
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function camposcloudRequest(method, endpoint, data = undefined, extraConfig = {}) {
  const params = new URLSearchParams(extraConfig.params || {}).toString();
  const url = `${CAMPOSCLOUD_API_BASE}${endpoint}${params ? `?${params}` : ""}`;
  const result = await requestLegacyResult(url, {
    method: String(method || "GET").toUpperCase(),
    body: data,
    token: getCamposCloudApiKey(),
    headers: extraConfig.headers,
  });

  if (!result.ok) {
    throw new Error(result.body?.message || result.body?.error || `CamposCloud HTTP ${result.status}`);
  }
  return result.body;
}

    async function listCamposCloudApps() {
      const data = await camposcloudRequest("get", "/apps");
      return Array.isArray(data) ? data : [];
    }

    async function resolveCamposCloudAppId(appId) {
      const wanted = String(appId || "").trim();
      if (!wanted) throw new Error("APP_NOT_FOUND");

      const allApps = await listCamposCloudApps();

      const found = allApps.find((item) => {
        const candidates = [
          item?._id,
          item?.app?._id,
          item?.app?.id,
          item?.id,
          item?.app_id,
          item?.app?.app_id,
        ]
          .map((x) => String(x || "").trim())
          .filter(Boolean);

        return candidates.includes(wanted);
      });

      if (!found) {
        throw new Error("APP_NOT_FOUND");
      }

      return String(found?._id || found?.app?._id || found?.app?.id || found?.id || wanted);
    }

    async function withResolvedCamposCloudAppId(appId, runner) {
      if (getSavedProvider(appId) !== "camposcloud") {
        const error = new Error("Esta aplicação não está vinculada à CamposCloud. O Manager não fará fallback automático para esse provedor.");
        error.code = "CAMPOSCLOUD_FALLBACK_DISABLED";
        throw error;
      }
      const resolvedId = await resolveCamposCloudAppId(appId);
      return await runner(resolvedId);
    }

    function getPteroSlotForApp(appId) {
      const provider = getSavedProvider(appId);
      if (!pterodactyl.PROVIDERS.includes(provider)) return null;

      const preferredSlot = Number(safeDbGet(infoapps, `${appId}.providerSlot`, 1) || 1);
      const savedServerId = String(safeDbGet(infoapps, `${appId}.hostServerId`, "") || "").trim();
      const savedServerUuid = String(safeDbGet(infoapps, `${appId}.hostServerUuid`, "") || "").trim();
      const savedIdentities = Array.from(new Set([savedServerId, savedServerUuid].filter(Boolean)));
      const appLanguage = String(safeDbGet(infoapps, `${appId}.language`, "") || "").toLowerCase();
      const wantedRuntime = ["py", "python", "python3"].includes(appLanguage) ? "python" : (appLanguage ? "javascript" : "any");
      const slots = pterodactyl.getSlots(provider);

      const persistBinding = (target, { migration = false, previousId = "", previousUuid = "" } = {}) => {
        if (!target) return null;
        if (previousId && previousId !== target.serverId) safeDbSet(infoapps, `${appId}.previousHostServerId`, previousId);
        if (previousUuid && previousUuid !== (target.serverUuid || target.serverId)) safeDbSet(infoapps, `${appId}.previousHostServerUuid`, previousUuid);
        safeDbSet(infoapps, `${appId}.providerSlot`, Number(target.slot));
        safeDbSet(infoapps, `${appId}.hostServerId`, target.serverId);
        safeDbSet(infoapps, `${appId}.hostServerUuid`, target.serverUuid || target.serverId);
        if (migration) safeDbSet(infoapps, `${appId}.runtimeMigrationNeeded`, true);
        return target;
      };

      const slotOccupiedByAnotherApp = (_slot) => false; // R10.4 shared host: isolamento é por pasta/processo, não por servidor.

      // Primeiro tenta respeitar exatamente o Server ID/UUID persistido.
      if (savedIdentities.length) {
        let matched = null;
        for (const identity of savedIdentities) {
          matched = pterodactyl.findSlotByServerIdentity(provider, identity, preferredSlot);
          if (matched) break;
        }

        // R10.1: se o banco ficou com um Server ID antigo/invertido depois da
        // correção da topologia Enzonic, não deixamos o painel preso em
        // "Carregando aplicação". Só fazemos autorreparo quando existe um
        // único slot compatível com o runtime do bot (ou o slot preferido é
        // compatível), evitando escolher um servidor aleatório.
        if (!matched) {
          const runtimeCandidates = slots.filter((slot) =>
            wantedRuntime === "any" || slot.runtime === "any" || slot.runtime === wantedRuntime
          );
          const freeCandidates = runtimeCandidates.filter((slot) => !slotOccupiedByAnotherApp(slot));
          // Uma identidade salva diferente não prova que outro servidor contém
          // esta aplicação. Só recupera o vínculo quando existe um único slot
          // livre e a aplicação nunca confirmou execução real no servidor antigo.
          const lastReadyAt = Number(safeDbGet(infoapps, `${appId}.lastReadyAt`, 0) || 0);
          const target = lastReadyAt === 0 && freeCandidates.length === 1 &&
            Number(freeCandidates[0].slot) === preferredSlot ? freeCandidates[0] : null;

          if (target) {
            console.warn(`[HOST MAP SELF-HEAL] ${appId}: identidade salva ${savedServerId || savedServerUuid || "?"} não existe mais; remapeado para ${provider}#${target.slot} ${target.serverId} (${target.runtime}).`);
            return persistBinding(target, {
              migration: true,
              previousId: savedServerId,
              previousUuid: savedServerUuid,
            });
          }

          const error = new Error(`Servidor da aplicação indisponível na configuração de ${provider}. Confira URL do painel, Client API key e Server ID/UUID do slot; credenciais SFTP não autorizam ligar o servidor.`);
          error.code = "HOST_IDENTITY_NOT_CONFIGURED";
          throw error;
        }

        if (wantedRuntime !== "any" && matched.runtime !== "any" && matched.runtime !== wantedRuntime) {
          const alternatives = slots.filter((slot) => slot.runtime === "any" || slot.runtime === wantedRuntime);
          const target = alternatives.find((slot) => !slotOccupiedByAnotherApp(slot));
          if (!target) {
            const error = new Error(`O bot é ${wantedRuntime}, mas o servidor salvo é ${matched.runtime} e não há outro slot ${wantedRuntime} livre.`);
            error.code = "HOST_RUNTIME_SLOT_UNAVAILABLE";
            throw error;
          }
          console.warn(`[HOST MAP] ${appId}: runtime ${wantedRuntime} corrigido de ${matched.serverId} (${matched.runtime}) para ${target.serverId} (${target.runtime}).`);
          return persistBinding(target, {
            migration: true,
            previousId: matched.serverId,
            previousUuid: matched.serverUuid || matched.serverId,
          });
        }

        if (Number(matched.slot) !== preferredSlot || savedServerId !== matched.serverId || savedServerUuid !== (matched.serverUuid || matched.serverId)) {
          persistBinding(matched);
          console.warn(`[HOST MAP] ${appId}: vínculo normalizado para ${provider}#${matched.slot} ${matched.serverId}.`);
        }
        return matched;
      }

      // Compatibilidade com aplicações antigas que ainda não tinham hostServerId.
      let cfg = pterodactyl.slotBy(provider, preferredSlot);
      if (!cfg) {
        const runtimeCandidates = slots.filter((slot) =>
          wantedRuntime === "any" || slot.runtime === "any" || slot.runtime === wantedRuntime
        );
        cfg = runtimeCandidates.length === 1 ? runtimeCandidates[0] : null;
      }
      if (!cfg) {
        const error = new Error(`Servidor ${provider} slot ${preferredSlot} não está configurado. Confira URL do painel, Client API key e Server ID/UUID; credenciais SFTP não autorizam ligar o servidor.`);
        error.code = "HOST_SLOT_NOT_CONFIGURED";
        throw error;
      }

      if (wantedRuntime !== "any" && cfg.runtime !== "any" && cfg.runtime !== wantedRuntime) {
        const target = slots.find((slot) => (slot.runtime === "any" || slot.runtime === wantedRuntime) && !slotOccupiedByAnotherApp(slot));
        if (target) {
          return persistBinding(target, {
            migration: true,
            previousId: cfg.serverId,
            previousUuid: cfg.serverUuid || cfg.serverId,
          });
        }
      }

      return persistBinding(cfg);
    }

    async function getCamposCloudAppDetails(appId) {
      const savedProvider = getSavedProvider(appId);
      const pslot=getPteroSlotForApp(appId);
      if(pslot) {
        // Os dados estruturais do Pterodactyl já estão salvos localmente.
        // Evita um testSlot completo só para abrir o painel do usuário.
        return {
          app: { id: appId, name: safeDbGet(infoapps, `${appId}.nome`, "Aplicação") },
          project_info: {},
        };
      }
      if (getSavedProvider(appId) === "shardcloud") {
        const auth = getShardCloudAuth(appId);
        return await shardcloud.getApp(getShardCloudRemoteId(appId), { token: auth.token });
      }
      return await withResolvedCamposCloudAppId(appId, async (resolvedId) => {
        return await camposcloudRequest("get", `/apps/${encodeURIComponent(resolvedId)}`);
      });
    }

    async function getCamposCloudAppStatus(appId) {
      const savedProvider = getSavedProvider(appId);
      const pslot=getPteroSlotForApp(appId);
      if(pslot) {
        const shared = await sharedPteroApps.status(pslot, appId);
        const r=await pterodactyl.getResources(pslot, 2600).catch(()=>({state:"unknown",resources:{}}));
        let state=String(shared.state||"unknown").toLowerCase();

        // Uptime real do processo. Painéis novos (Pterodactyl v2) mandam
        // uptime_seconds; painéis antigos mandam uptime em MILISSEGUNDOS.
        // Acima de 100.000.000 só existe como milissegundos (100M s ≈ 3 anos
        // de uptime é impossível para um container; 100M ms ≈ 27h).
        const hasUptime = r?.resources && (r.resources.uptime_seconds !== undefined || r.resources.uptime !== undefined);
        const uptimeRaw = Number(r?.resources?.uptime_seconds ?? r?.resources?.uptime ?? 0);
        const normalizeUptime = (raw) => {
          const n = Number(raw || 0);
          return n > 100000000 ? Math.floor(n / 1000) : Math.floor(n);
        };
        let uptimeSeconds = normalizeUptime(uptimeRaw);

        // Consultar status nunca deve reiniciar o servidor. Em builds anteriores
        // abrir "Gerenciar Bot" podia disparar restart se o painel retornasse
        // uptime 0, deixando a interface lenta e derrubando o processo.
        if (state === "running" && hasUptime && !uptimeSeconds) state = "starting";

        return {
          status: state,
          state,
          ram: r?.resources?.memory_bytes || (Number(r?.resources?.memory?.used || 0) * 1024 * 1024) || 0,
          cpu: r?.resources?.cpu_absolute || r?.resources?.cpu?.absolute || 0,
          uptime: uptimeSeconds,
          container_uptime_seconds: uptimeSeconds,
        };
      }
      if (getSavedProvider(appId) === "shardcloud") {
        const auth = getShardCloudAuth(appId);
        return await shardcloud.getStatus(getShardCloudRemoteId(appId), { token: auth.token });
      }
      return await withResolvedCamposCloudAppId(appId, async (resolvedId) => {
        return await camposcloudRequest("get", `/apps/${encodeURIComponent(resolvedId)}/status`);
      });
    }

    function parsePteroReadyMarker(raw) {
      try {
        const parsed = JSON.parse(String(raw || "").trim());
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch {
        return null;
      }
    }

    async function readPteroBootStatus(pslot, appId, timeoutMs = 1800) {
      try {
        const raw = await sharedPteroApps.readAppFile(pslot, appId, ".valtrex-boot-status.json");
        const parsed = JSON.parse(String(raw || "").trim());
        return parsed && typeof parsed === "object" ? parsed : null;
      } catch {
        return null;
      }
    }

    async function waitPteroDiscordReady(appId, pslot, { timeoutMs = 18000, after = Date.now() - 3000, generation = null } = {}) {
      const botId = String(
        safeDbGet(infoapps, `${appId}.botId`, "") ||
        safeDbGet(expiracao, `${appId}.botId`, "") ||
        ""
      ).trim();
      if (!botId) {
        const error = new Error("Bot ID não está salvo; não é possível validar a conexão real com o Discord.");
        error.code = "BOT_ID_MISSING";
        throw error;
      }

      const nonce = String(safeDbGet(infoapps, `${appId}.healthNonce`, "") ||
        safeDbGet(infoapps, `${appId}.readyNonce`, "") || "") || null;

      return await botHealth.waitForHeartbeat(
        async () => {
          const raw = await sharedPteroApps.readAppFile(pslot, appId, botHealth.FILE);
          if (generation == null || !botHealth.checkHeartbeat(raw, botId, { after, nonce })) return raw;
          // Um heartbeat gravado pelo processo antigo entre a limpeza e o
          // comando de reinício não confirma que a nova geração iniciou.
          try {
            const state = JSON.parse(await sharedPteroApps.readAppFile(pslot, appId, ".valtrex-supervisor-state.json"));
            const health = botHealth.parseHeartbeat(raw);
            const sameProcess = !state.pid || !health?.pid || String(state.pid) === String(health.pid);
            if (sameProcess && String(state.generation) === String(generation) &&
                ["starting", "running"].includes(String(state.state))) return raw;
          } catch {}
          return "";
        },
        botId,
        {
          after,
          nonce,
          timeoutMs,
          intervalMs: 700,
          stateCheck: async () => (await pterodactyl.getResources(pslot, 2600)).state,
          errorProbe: async () => {
            const [runtimeError, boot] = await Promise.all([
              sharedPteroApps.readAppFile(pslot, appId, botHealth.ERROR_FILE).catch(() => ""),
              readPteroBootStatus(pslot, appId),
            ]);
            if (runtimeError) return runtimeError;
            if (boot?.phase === "error") {
              return JSON.stringify({ at: Number(boot.at) || Date.now(), message: boot.error || "Falha no bootstrap." });
            }
            return "";
          },
        }
      );
    }

    async function startPteroManagedApp(appId, pslot, requestedStatus) {
      const operationStartedAt = Date.now();
      if (requestedStatus === "stop") {
        safeDbSet(infoapps, `${appId}.runtimeState`, "stopping");
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, operationStartedAt);
        const stopped = await sharedPteroApps.action(pslot, appId, "stop", safeDbGet(infoapps, `${appId}.hostEntrypoint`, "index.js"));
        await sharedPteroApps.deleteAppFile(pslot, appId, botHealth.FILE).catch(() => {});
        safeDbSet(infoapps, `${appId}.runtimeState`, "offline");
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
        safeDbSet(infoapps, `${appId}.runtimeError`, "");
        return stopped;
      }

      const language = String(safeDbGet(infoapps, `${appId}.language`, "javascript") || "javascript").toLowerCase();
      const actualEntrypoint = String(
        safeDbGet(infoapps, `${appId}.entrypoint`, language === "python" ? "bot.py" : "index.js") ||
        (language === "python" ? "bot.py" : "index.js")
      ).replace(/^\/+/, "");
      const botId = String(
        safeDbGet(infoapps, `${appId}.botId`, "") ||
        safeDbGet(expiracao, `${appId}.botId`, "") ||
        ""
      ).trim();
      if (!botId) {
        const error = new Error("Bot ID ausente; troque o token do bot antes de iniciar.");
        error.code = "BOT_ID_MISSING";
        throw error;
      }

      safeDbSet(infoapps, `${appId}.runtimeState`, "starting");
      safeDbSet(infoapps, `${appId}.runtimeStateAt`, operationStartedAt);
      safeDbSet(infoapps, `${appId}.runtimeError`, "");

      // R10: os slots Enzonic estavam invertidos no .env antigo (o bot Robux
      // JavaScript podia ser enviado ao servidor Python). Se esta aplicação nunca
      // chegou a ficar realmente Online, reconstrói somente o template dela e
      // implanta no servidor do runtime correto. Não mexe em apps que já tiveram
      // heartbeat real para evitar perda de dados existentes.
      const migrationNeeded = Boolean(safeDbGet(infoapps, `${appId}.runtimeMigrationNeeded`, false));
      const mainExists = await sharedPteroApps.appFileExists(pslot, appId, actualEntrypoint).catch(error => {
        if (Number(error?.statusCode || error?.status) === 404) return false;
        throw error; // timeout/500 não prova ausência de arquivos
      });
      if (migrationNeeded || !mainExists) {
        const lastReadyAt = Number(safeDbGet(infoapps, `${appId}.lastReadyAt`, 0) || 0);
        if (lastReadyAt > 0 && migrationNeeded) {
          const error = new Error("A aplicação já teve execução real no servidor antigo; migração automática foi bloqueada para preservar os dados remotos.");
          error.code = "RUNTIME_MIGRATION_DATA_GUARD";
          throw error;
        }
        const productId = String(safeDbGet(infoapps, `${appId}.idproduto`, "") || "").trim();
        const token = String(safeDbGet(infoapps, `${appId}.token`, "") || safeDbGet(infoapps, `${appId}.botToken`, "") || "").trim();
        const ownerId = String(safeDbGet(infoapps, `${appId}.owner`, "") || safeDbGet(infoapps, `${appId}.cliente`, "") || "").trim();
        const guildId = String(safeDbGet(infoapps, `${appId}.serverId`, "") || "").trim();
        const botName = String(safeDbGet(infoapps, `${appId}.nome`, "Aplicação") || "Aplicação").slice(0, 32);
        if (!productId || !token) {
          const error = new Error("Não foi possível reconstruir o bot: produto ou token não está salvo no Manager.");
          error.code = "RUNTIME_MIGRATION_CONFIG_MISSING";
          throw error;
        }
        let repair = null;
        try {
          repair = hostedBotRepair.buildRepairZip({
            productId, token, ownerId, serverId: guildId, botId, botName, language, entrypoint: actualEntrypoint,
          });
          safeDbSet(infoapps, `${appId}.healthNonce`, repair.healthNonce);
          safeDbSet(infoapps, `${appId}.hostEntrypoint`, repair.hostEntrypoint);
          await sharedPteroApps.deploy(pslot, repair.zipPath, { appKey: appId, language, entrypoint: repair.hostEntrypoint, ownerId });
          safeDbSet(infoapps, `${appId}.runtimeMigrationNeeded`, false);
          safeDbSet(infoapps, `${appId}.hostServerId`, pslot.serverId);
          safeDbSet(infoapps, `${appId}.hostServerUuid`, pslot.serverUuid || pslot.serverId);
          safeDbSet(infoapps, `${appId}.runtimeMigratedAt`, Date.now());
        } finally {
          try { if (repair?.zipPath && fs.existsSync(repair.zipPath)) fs.unlinkSync(repair.zipPath); } catch {}
        }
      }

      // Repara aplicações antigas no próprio servidor: instala heartbeat contínuo,
      // bootstrap e startup correto antes de enviar Start/Restart.
      let hostEntrypoint = String(
        safeDbGet(infoapps, `${appId}.hostEntrypoint`, "") || actualEntrypoint
      ).replace(/^\/+/, "");
      const healthNonce = String(
        safeDbGet(infoapps, `${appId}.healthNonce`, "") ||
        safeDbGet(infoapps, `${appId}.readyNonce`, "") ||
        ""
      );
      const prepared = { bootEntrypoint: hostEntrypoint }; // R10.4: runtime é gerenciado pelo supervisor dentro da pasta da aplicação.

      if (requestedStatus !== "restart") {
        // START repetido em um bot já conectado é idempotente: não apague a
        // prova de saúde nem force outra conexão ao Discord.
        const existing = await sharedPteroApps.status(pslot, appId, {
          botId, nonce: healthNonce || null, skipRegistry: true,
        }).catch(() => null);
        if (existing?.state === "running") {
          safeDbSet(infoapps, `${appId}.runtimeState`, "online");
          safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
          return { ok: true, state: "running", alreadyRunning: true, heartbeat: existing.heartbeat };
        }
      }

      // Remove provas e erros antigos. Apenas um heartbeat posterior a este clique
      // pode concluir a operação como Online.
      await Promise.all([
        sharedPteroApps.deleteAppFile(pslot, appId, botHealth.FILE).catch(() => {}),
        sharedPteroApps.deleteAppFile(pslot, appId, botHealth.ERROR_FILE).catch(() => {}),
        sharedPteroApps.deleteAppFile(pslot, appId, ".valtrex-ready.json").catch(() => {}),
        sharedPteroApps.deleteAppFile(pslot, appId, ".valtrex-boot-status.json").catch(() => {}),
      ]);

      const started = await sharedPteroApps.action(pslot, appId, requestedStatus === "restart" ? "restart" : "start", hostEntrypoint);

      let result;
      try {
        // Nunca envie um segundo restart porque o Gateway levou alguns
        // segundos para conectar: isso matava o processo recém-iniciado.
        result = await waitPteroDiscordReady(appId, pslot, {
          after: operationStartedAt,
          generation: started.generation,
          timeoutMs: language === "python" ? 30000 : 22000,
        });
      } catch (error) {
        if (error?.code !== "DISCORD_READY_TIMEOUT") throw error;
        const state = await sharedPteroApps.status(pslot, appId, {
          botId, nonce: healthNonce || null, skipRegistry: true,
        }).catch(() => null);
        if (state?.state === "error") throw error;
        safeDbSet(infoapps, `${appId}.runtimeState`, "starting");
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
        return { ok: false, state: "starting", pending: true, reason: state?.reason || "waiting_discord" };
      }

      safeDbSet(infoapps, `${appId}.runtimeState`, "online");
      safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
      safeDbSet(infoapps, `${appId}.runtimeError`, "");
      safeDbSet(infoapps, `${appId}.lastReadyAt`, Date.now());
      return result;
    }

    async function migrateLegacyAppToShardCloud(appId) {
      const currentProvider = getSavedProvider(appId);
      if (currentProvider === "shardcloud") return getShardCloudRemoteId(appId);
      if (!shardCloudPrimaryMode()) return null;

      const migrationStartedAt = Date.now();
      const productId = String(safeDbGet(infoapps, `${appId}.idproduto`, "") || "").trim();
      const token = String(
        safeDbGet(infoapps, `${appId}.token`, "") ||
        safeDbGet(infoapps, `${appId}.botToken`, "") ||
        ""
      ).trim();
      const botId = String(
        safeDbGet(infoapps, `${appId}.botId`, "") ||
        safeDbGet(expiracao, `${appId}.botId`, "") ||
        decodeDiscordIdFromToken(token) ||
        ""
      ).trim();
      const ownerId = String(
        safeDbGet(infoapps, `${appId}.owner`, "") ||
        safeDbGet(infoapps, `${appId}.cliente`, "") ||
        ""
      ).trim();
      const guildId = String(safeDbGet(infoapps, `${appId}.serverId`, "") || "").trim();
      const language = String(safeDbGet(infoapps, `${appId}.language`, "javascript") || "javascript").toLowerCase();
      const entrypoint = String(
        safeDbGet(infoapps, `${appId}.entrypoint`, language === "python" ? "bot.py" : "index.js") ||
        (language === "python" ? "bot.py" : "index.js")
      ).replace(/^\/+/, "");
      const appName = String(safeDbGet(infoapps, `${appId}.nome`, "Aplicação") || "Aplicação").slice(0, 60);
      const ram = Math.max(256, Number(safeDbGet(infoapps, `${appId}.ram`, 350) || 350));

      if (!productId || !token || !botId) {
        const error = new Error("Não foi possível migrar o bot antigo para a ShardCloud: produto, token ou Bot ID não está salvo no Manager.");
        error.code = "SHARDCLOUD_MIGRATION_CONFIG_MISSING";
        throw error;
      }

      const auth = await shardcloud.chooseSlot();
      let repair = null;
      let remoteId = "";
      try {
        safeDbSet(infoapps, `${appId}.runtimeState`, "migrating");
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, migrationStartedAt);
        safeDbSet(infoapps, `${appId}.runtimeError`, "");

        repair = hostedBotRepair.buildRepairZip({
          productId,
          token,
          ownerId,
          serverId: guildId,
          botId,
          botName: appName,
          language,
          entrypoint,
        });

        // O ZIP de reparo vem do template original do produto. Acrescentamos a
        // configuração oficial da ShardCloud e removemos APPID antigo para que
        // a plataforma trate isso como um deploy novo.
        const zip = new AdmZip(repair.zipPath);
        const config = [
          `DISPLAY_NAME=${appName}`,
          `MAIN=${entrypoint}`,
          `MEMORY=${ram}`,
          // Evita o alias `recommended` resolver para runtime removido
          // (ex.: python3.11). A documentação também aceita `latest`.
          "VERSION=latest",
          `LANGUAGE=${language === "python" ? "python" : "node"}`,
          `DESCRIPTION=Bot Discord gerenciado pelo Valtrex`,
          "",
        ].join("\n");
        const oldConfig = zip.getEntries().find((e) => !e.isDirectory && String(e.entryName || "").replace(/\\/g, "/") === ".shardcloud");
        if (oldConfig) zip.updateFile(oldConfig.entryName, Buffer.from(config, "utf8"));
        else zip.addFile(".shardcloud", Buffer.from(config, "utf8"));
        if (language === "python") {
          require("../../functions/pythonCoreRepair").repairPythonCore(zip);
          require("../../functions/salesPanelRepair").repairSalesPanel(zip);
        }
        zip.writeZip(repair.zipPath);

        const created = await shardcloud.createAppFromZip(fs.readFileSync(repair.zipPath), {
          token: auth.token,
          filename: `valtrex-migration-${productId}.zip`,
          ram,
        });
        remoteId = String(created?.id || "").trim();
        if (!remoteId) throw new Error("A ShardCloud não retornou o ID da aplicação migrada.");

        await shardcloud.waitUntilProvisioned(remoteId, { token: auth.token, timeoutMs: 60000 });
        await shardcloud.updateResourcesWithRetry(remoteId, {
          token: auth.token,
          name: appName,
          ram,
          entrypoint,
        });
        const initial = await shardcloud.getStatus(remoteId, { token: auth.token }).catch(() => null);
        const state = String(initial?.status || initial?.state || "").toLowerCase();
        if (state !== "running") await shardcloud.setStatus(remoteId, "run", { token: auth.token });
        await shardcloud.waitForStatus(remoteId, { token: auth.token, wanted: ["running"], timeoutMs: 60000, intervalMs: 1000 });

        await botHealth.waitForHeartbeat(
          () => shardcloud.readFile(remoteId, botHealth.FILE, { token: auth.token }),
          botId,
          {
            after: migrationStartedAt - 1500,
            nonce: repair.healthNonce,
            timeoutMs: readyTimeout(),
            intervalMs: 1000,
            stateCheck: async () => {
              const st = await shardcloud.getStatus(remoteId, { token: auth.token });
              return st?.status || st?.state || "unknown";
            },
            errorProbe: () => shardcloud.readFile(remoteId, botHealth.ERROR_FILE, { token: auth.token }),
          }
        );

        // Mantemos o ID local antigo para não quebrar botões/renovação. O ID
        // real da ShardCloud fica em remoteAppId e todas as operações usam ele.
        safeDbSet(infoapps, `${appId}.previousProvider`, currentProvider || "unknown");
        safeDbSet(infoapps, `${appId}.remoteAppId`, remoteId);
        safeDbSet(infoapps, `${appId}.shardcloudAppId`, remoteId);
        safeDbSet(infoapps, `${appId}.provedor`, "shardcloud");
        safeDbSet(infoapps, `${appId}.provider`, "shardcloud");
        safeDbSet(infoapps, `${appId}.providerSlot`, Number(auth.slot || 1));
        safeDbSet(infoapps, `${appId}.shardSlot`, Number(auth.slot || 1));
        safeDbSet(infoapps, `${appId}.hostServerId`, "");
        safeDbSet(infoapps, `${appId}.hostServerUuid`, "");
        safeDbSet(infoapps, `${appId}.hostEntrypoint`, entrypoint);
        safeDbSet(infoapps, `${appId}.healthNonce`, repair.healthNonce);
        safeDbSet(infoapps, `${appId}.runtimeMigrationNeeded`, false);
        safeDbSet(infoapps, `${appId}.runtimeMigratedAt`, Date.now());
        safeDbSet(infoapps, `${appId}.runtimeState`, "online");
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
        safeDbSet(infoapps, `${appId}.runtimeError`, "");
        safeDbSet(infoapps, `${appId}.lastReadyAt`, Date.now());
        return remoteId;
      } catch (error) {
        safeDbSet(infoapps, `${appId}.runtimeState`, "error");
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
        safeDbSet(infoapps, `${appId}.runtimeError`, String(error?.message || error).slice(0, 700));
        // Não apagamos automaticamente um app ShardCloud que já foi criado:
        // ele fica visível no painel para inspeção de logs/diagnóstico.
        if (remoteId) safeDbSet(infoapps, `${appId}.pendingShardcloudAppId`, remoteId);
        throw error;
      } finally {
        try { if (repair?.zipPath && fs.existsSync(repair.zipPath)) fs.unlinkSync(repair.zipPath); } catch {}
      }
    }

    async function startShardCloudManagedApp(appId, requestedStatus) {
      if (getSavedProvider(appId) !== "shardcloud") {
        throw new Error("Provider da aplicação diverge do provider selecionado para iniciar.");
      }

      const auth = getShardCloudAuth(appId);
      const remoteId = getShardCloudRemoteId(appId);
      const operationStartedAt = Date.now();
      if (requestedStatus === "stop") {
        safeDbSet(infoapps, `${appId}.runtimeState`, "stopping");
        await shardcloud.setStatus(remoteId, "stop", { token: auth.token });
        await shardcloud.waitForStatus(remoteId, { token: auth.token, wanted: ["stopped"], timeoutMs: 30000, intervalMs: 1000 }).catch(() => null);
        safeDbSet(infoapps, `${appId}.runtimeState`, "offline");
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
        safeDbSet(infoapps, `${appId}.runtimeError`, "");
        return { status: "stopped" };
      }

      const botId = String(
        safeDbGet(infoapps, `${appId}.botId`, "") ||
        safeDbGet(expiracao, `${appId}.botId`, "") ||
        ""
      ).trim();
      if (!botId) throw Object.assign(new Error("Bot ID ausente; atualize o token antes de iniciar."), { code: "BOT_ID_MISSING" });

      safeDbSet(infoapps, `${appId}.runtimeState`, "starting");
      safeDbSet(infoapps, `${appId}.runtimeStateAt`, operationStartedAt);
      safeDbSet(infoapps, `${appId}.runtimeError`, "");

      // R13: antes de START/RESTART, reconstrói apenas o bootstrap do produto e
      // garante no filesystem remoto o entrypoint e os imports locais necessários.
      // Isso também recupera apps já criados que falharam com MODULE_NOT_FOUND.
      let runtimeRepair = null;
      try {
        const productId = String(safeDbGet(infoapps, `${appId}.idproduto`, "") || "").trim();
        const savedToken = String(safeDbGet(infoapps, `${appId}.token`, "") || safeDbGet(infoapps, `${appId}.botToken`, "") || "").trim();
        if (productId && savedToken) {
          runtimeRepair = hostedBotRepair.buildRepairZip({
            productId,
            token: savedToken,
            ownerId: String(safeDbGet(infoapps, `${appId}.owner`, "") || safeDbGet(infoapps, `${appId}.cliente`, "") || "").trim(),
            serverId: String(safeDbGet(infoapps, `${appId}.serverId`, "") || "").trim(),
            botId,
            botName: String(safeDbGet(infoapps, `${appId}.nome`, "Aplicação") || "Aplicação").slice(0, 32),
            language: String(safeDbGet(infoapps, `${appId}.language`, "javascript") || "javascript").toLowerCase(),
            entrypoint: String(safeDbGet(infoapps, `${appId}.entrypoint`, "index.js") || "index.js").replace(/^\/+/, ""),
          });
          const startupSync = await shardcloudRuntimeRepair.syncStartupFiles({
            shardcloud,
            appId: remoteId,
            token: auth.token,
            zipPath: runtimeRepair.zipPath,
            language: String(safeDbGet(infoapps, `${appId}.language`, "javascript") || "javascript").toLowerCase(),
            entrypoint: String(safeDbGet(infoapps, `${appId}.entrypoint`, "index.js") || "index.js").replace(/^\/+/, ""),
            forceEntrypoint: true,
          });
          console.log(`[SHARDCLOUD REPAIR] start app=${remoteId} verificados=${startupSync.checked} gravados=${startupSync.written}${startupSync.files.length ? ` • ${startupSync.files.join(", ")}` : ""}`);
        }
      } catch (repairError) {
        console.warn(`[SHARDCLOUD REPAIR] start app=${remoteId}:`, repairError?.message || repairError);
      } finally {
        try { if (runtimeRepair?.zipPath && fs.existsSync(runtimeRepair.zipPath)) fs.unlinkSync(runtimeRepair.zipPath); } catch {}
      }

      await shardcloud.execCommand(remoteId, `rm -f ${botHealth.FILE} ${botHealth.ERROR_FILE}`, { token: auth.token, timeoutMs: 8000 }).catch(() => {});
      await shardcloud.setStatus(remoteId, requestedStatus === "restart" ? "restart" : "run", { token: auth.token }).catch(async (error) => {
        const msg = String(error?.message || error).toLowerCase();
        if (!msg.includes("already") && !msg.includes("running")) throw error;
      });
      await shardcloud.waitForStatus(remoteId, { token: auth.token, wanted: ["running"], timeoutMs: 60000, intervalMs: 1000 });

      const result = await botHealth.waitForHeartbeat(
        () => shardcloud.readFile(remoteId, botHealth.FILE, { token: auth.token }),
        botId,
        {
          after: operationStartedAt - 1500,
          timeoutMs: readyTimeout(),
          intervalMs: 1000,
          stateCheck: async () => {
            const st = await shardcloud.getStatus(remoteId, { token: auth.token });
            return st?.status || st?.state || "unknown";
          },
          errorProbe: () => shardcloud.readFile(remoteId, botHealth.ERROR_FILE, { token: auth.token }),
        }
      );
      safeDbSet(infoapps, `${appId}.runtimeState`, "online");
      safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
      safeDbSet(infoapps, `${appId}.runtimeError`, "");
      safeDbSet(infoapps, `${appId}.lastReadyAt`, Date.now());
      return result;
    }

    async function updateCamposCloudAppStatus(appId, status) {
      const managed = infoapps.get(appId);
      if (status !== "stop" && require("../../functions/managedProfiles.js").isSuspended(managed)) {
        throw new Error("Aplicação suspensa. Reative-a antes de iniciar.");
      }
      // Controle de processo não depende de atualizar todo o código remoto.
      // Atualizações continuam no sincronizador e na ação explícita do painel.
      const provider = getSavedProvider(appId);
      if (provider === "shardcloud") {
        return await startShardCloudManagedApp(appId, status);
      }

      const pslot = getPteroSlotForApp(appId);
      if (pslot) return await startPteroManagedApp(appId, pslot, status);

      return await withResolvedCamposCloudAppId(appId, async (resolvedId) => {
        return await camposcloudRequest("post", `/apps/${encodeURIComponent(resolvedId)}/status`, { status });
      });
    }

    async function startCamposCloudApp(appId) {
      return await updateCamposCloudAppStatus(appId, "run");
    }

    async function stopCamposCloudApp(appId) {
      return await updateCamposCloudAppStatus(appId, "stop");
    }

    async function restartCamposCloudApp(appId) {
      return await updateCamposCloudAppStatus(appId, "restart");
    }

    async function listCamposCloudFiles(appId, pathValue = "/") {
      const pslot=getPteroSlotForApp(appId);
      if(pslot) return await managedAppFiles.list(pslot, appId, pathValue || "/");
      if (getSavedProvider(appId) === "shardcloud") {
        const auth = getShardCloudAuth(appId);
        const response = await shardcloud.listFiles(getShardCloudRemoteId(appId), pathValue, { token: auth.token });
        return Array.isArray(response) ? response : [];
      }
      return await withResolvedCamposCloudAppId(appId, async (resolvedId) => {
        const response = await camposcloudRequest("get", `/apps/${encodeURIComponent(resolvedId)}/files`, undefined, {
          params: { path: pathValue || "/" },
        });
        return Array.isArray(response) ? response : [];
      });
    }

    async function getCamposCloudFileContent(appId, filePath) {
      const pslot=getPteroSlotForApp(appId);
      if(pslot) return await managedAppFiles.read(pslot, appId, filePath);
      if (getSavedProvider(appId) === "shardcloud") {
        const auth = getShardCloudAuth(appId);
        return await shardcloud.readFile(getShardCloudRemoteId(appId), filePath, { token: auth.token });
      }
      return await withResolvedCamposCloudAppId(appId, async (resolvedId) => {
        return readApplicationFile(resolvedId, filePath, { token: getCamposCloudApiKey() });
      });
    }

    async function createCamposCloudFile(appId, filePath, content) {
      const pslot=getPteroSlotForApp(appId);
      if(pslot) return await managedAppFiles.write(pslot, appId, filePath, content);
      if (getSavedProvider(appId) === "shardcloud") {
        const auth = getShardCloudAuth(appId);
        return await shardcloud.writeFile(getShardCloudRemoteId(appId), filePath, content, { token: auth.token });
      }
      return await withResolvedCamposCloudAppId(appId, async (resolvedId) => {
        return await camposcloudRequest("post", `/apps/${encodeURIComponent(resolvedId)}/files`, {
          path: filePath,
          content,
        });
      });
    }

    async function deleteCamposCloudPath(appId, filePath) {
      const pslot=getPteroSlotForApp(appId);
      if(pslot) return await managedAppFiles.remove(pslot, appId, filePath);
      if (getSavedProvider(appId) === "shardcloud") {
        const auth = getShardCloudAuth(appId);
        return await shardcloud.deletePath(getShardCloudRemoteId(appId), filePath, { token: auth.token });
      }
      return await withResolvedCamposCloudAppId(appId, async (resolvedId) => {
        return await camposcloudRequest("delete", `/apps/${encodeURIComponent(resolvedId)}/files`, {
          files: [filePath],
        });
      });
    }

    function normalizePath(p) {
      // Remove barras duplas e garante barra inicial única
      return ("/" + String(p || "").replace(/\/+/g, "/").replace(/^\/+/, "")).replace(/\/\/+/g, "/");
    }

    async function getAllFilesRecursively(appId, rootPath = "/") {
      const visited = new Set();
      const files = [];

      async function walk(currentPath) {
        const normalizedPath = normalizePath(currentPath);
        if (visited.has(normalizedPath)) return;
        visited.add(normalizedPath);

        const items = await listCamposCloudFiles(appId, normalizedPath).catch(() => []);
        const dirs = [];

        // Primeiro processa todos os arquivos do nível atual
        for (const item of items) {
          const rawPath = String(item?.path || item?.name || "").trim();
          if (!rawPath) continue;

          const itemType = String(item?.type || "").toLowerCase();
          const fullPath = normalizePath(rawPath);

          if (itemType === "directory" || itemType === "folder" || itemType === "dir") {
            dirs.push(fullPath);
          } else {
            files.push({
              path: fullPath,
              name: String(item?.name || fullPath.split("/").filter(Boolean).pop() || ""),
              type: itemType || "file",
              size: Number(item?.size || 0),
            });
          }
        }

        // Depois entra nas subpastas
        for (const dir of dirs) {
          await walk(dir);
        }
      }

      await walk(rootPath);
      return files;
    }

    function normalizeEntryName(name) {
      return String(name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    }

    function getBaseName(filePath) {
      const normalized = normalizeEntryName(filePath);
      const parts = normalized.split("/");
      return String(parts[parts.length - 1] || "").toLowerCase();
    }

    function isTargetConfigEntry(entryName) {
      const base = getBaseName(entryName);
      if (!base) return false;
      const jsonTargets = [
        "config.json", "token.json", "settings.json", "config.js",
        "configuration.json", "bot.json", "auth.json", "credentials.json",
        "secrets.json", "env.json", "tokens.json", "app.json",
        "config_api.json", "config_bot.json", "config_discord.json",
        "discord.json", "api.json",
      ];
      if (jsonTargets.includes(base)) return true;
      if (base === ".env" || base.endsWith(".env")) return true;
      return false;
    }

    function cloneJson(value) {
      return JSON.parse(JSON.stringify(value));
    }

    function updateIfPresent(obj, key, value) {
      if (!obj || typeof obj !== "object") return false;

      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        if (String(obj[key]) !== String(value)) {
          obj[key] = value;
          return true;
        }
      }

      return false;
    }

    function patchTokenOnly(json, newToken) {
      if (!json || typeof json !== "object") return { changed: false, json };

      const next = cloneJson(json);
      let changed = false;

      const newBotId = decodeDiscordIdFromToken(newToken);
      if (!newBotId) {
        throw new Error("Não consegui extrair o ID do bot a partir do token informado.");
      }

      changed = updateIfPresent(next, "token", newToken) || changed;
      changed = updateIfPresent(next, "botToken", newToken) || changed;
      changed = updateIfPresent(next, "discordToken", newToken) || changed;
      changed = updateIfPresent(next, "TOKEN", newToken) || changed;
      changed = updateIfPresent(next, "BOT_TOKEN", newToken) || changed;
      changed = updateIfPresent(next, "DISCORD_TOKEN", newToken) || changed;

      changed = updateIfPresent(next, "botID", newBotId) || changed;
      changed = updateIfPresent(next, "botId", newBotId) || changed;
      changed = updateIfPresent(next, "bot_id", newBotId) || changed;
      changed = updateIfPresent(next, "clientId", newBotId) || changed;
      changed = updateIfPresent(next, "client_id", newBotId) || changed;
      changed = updateIfPresent(next, "CLIENT_ID", newBotId) || changed;
      changed = updateIfPresent(next, "BOT_ID", newBotId) || changed;

      if (next.bot && typeof next.bot === "object") {
        changed = updateIfPresent(next.bot, "token", newToken) || changed;
        changed = updateIfPresent(next.bot, "id", newBotId) || changed;
      }

      if (next.discord && typeof next.discord === "object") {
        changed = updateIfPresent(next.discord, "token", newToken) || changed;
        changed = updateIfPresent(next.discord, "clientId", newBotId) || changed;
      }

      return { changed, json: next, botId: newBotId };
    }

    function patchServerOnly(json, newServerId) {
      if (!json || typeof json !== "object") return { changed: false, json };

      const next = cloneJson(json);
      let changed = false;

      changed = updateIfPresent(next, "serverId", newServerId) || changed;
      changed = updateIfPresent(next, "guildId", newServerId) || changed;
      changed = updateIfPresent(next, "guild_id", newServerId) || changed;
      changed = updateIfPresent(next, "server_id", newServerId) || changed;
      changed = updateIfPresent(next, "BOT_SERVER_ID", newServerId) || changed;
      changed = updateIfPresent(next, "SERVER_ID", newServerId) || changed;
      changed = updateIfPresent(next, "GUILD_ID", newServerId) || changed;

      if (next.bot && typeof next.bot === "object") {
        changed = updateIfPresent(next.bot, "server", newServerId) || changed;
        changed = updateIfPresent(next.bot, "server_id", newServerId) || changed;
        changed = updateIfPresent(next.bot, "guild_id", newServerId) || changed;
      }

      return { changed, json: next };
    }

    async function patchAppConfigFiles(appId, mode, value) {
      // Busca apenas na raiz e em configs/ — rápido e suficiente
      const rootItems = await listCamposCloudFiles(appId, "/");
      const directories = new Set(rootItems.filter(item => item.type === "directory").map(item => item.name));
      const [configItems, connItems] = await Promise.all([
        directories.has("configs") ? listCamposCloudFiles(appId, "/configs") : [],
        directories.has("connections") ? listCamposCloudFiles(appId, "/connections") : [],
      ]);

      const allItems = [...rootItems, ...configItems, ...connItems];
      const files = allItems
        .filter(item => String(item?.type || "").toLowerCase() !== "directory")
        .map(item => ({
          path: normalizePath(String(item?.path || item?.name || "")),
          name: String(item?.name || ""),
        }));

      const targetFiles = files
        .filter(entry => isTargetConfigEntry(entry.path))
        .map(entry => entry.path);

      if (!targetFiles.length) {
        throw new Error("Nenhum arquivo compatível foi encontrado na aplicação.");
      }

      const originals = new Map();
      const attemptedWrites = new Set();
      const changedFiles = [];
      let derivedBotId = "";
      let derivedServerId = "";
      let derivedToken = "";

      try {
        for (const filePath of targetFiles) {
          const raw = await getCamposCloudFileContent(appId, filePath);
          originals.set(filePath, raw);

          // Tenta como JSON; se falhar, tenta como .env (key=value)
          let isEnvFile = false;
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch {
            // Não é JSON — tenta tratar como .env
            isEnvFile = true;
          }

          let result = { changed: false, json: parsed };
          let nextContent;

          if (isEnvFile) {
            // Patch em arquivo .env (texto simples key=value)
            let envText = String(raw || "");
            let envChanged = false;

            if (mode === "token") {
              const newBotId = decodeDiscordIdFromToken(value);
              envText = envText.replace(/^(TOKEN\s*=\s*)(.*)$/gim, `$1${value}`);
              envText = envText.replace(/^(BOT_TOKEN\s*=\s*)(.*)$/gim, `$1${value}`);
              envText = envText.replace(/^(DISCORD_TOKEN\s*=\s*)(.*)$/gim, `$1${value}`);
              if (newBotId) {
                envText = envText.replace(/^(BOT_ID\s*=\s*)(.*)$/gim, `$1${newBotId}`);
                envText = envText.replace(/^(CLIENT_ID\s*=\s*)(.*)$/gim, `$1${newBotId}`);
                derivedBotId = newBotId;
              }
              envChanged = envText !== raw;
            } else if (mode === "server") {
              envText = envText.replace(/^(BOT_SERVER_ID\s*=\s*)(.*)$/gim, `$1${value}`);
              envText = envText.replace(/^(SERVER_ID\s*=\s*)(.*)$/gim, `$1${value}`);
              envText = envText.replace(/^(GUILD_ID\s*=\s*)(.*)$/gim, `$1${value}`);
              envChanged = envText !== raw;
              derivedServerId = value;
            }

            if (!envChanged) {
              if (mode === "token" && /^(?:TOKEN|BOT_TOKEN|DISCORD_TOKEN)\s*=/im.test(envText)) changedFiles.push(filePath);
              continue;
            }
            nextContent = envText;
          } else {
            if (mode === "token") {
              result = patchTokenOnly(parsed, value);
              derivedBotId = result.botId || derivedBotId;
            } else if (mode === "server") {
              result = patchServerOnly(parsed, value);
              derivedServerId = value;
            } else {
              throw new Error("Modo de alteração inválido.");
            }

            if (!result.changed) {
              if (mode === "token" && [parsed?.token, parsed?.botToken, parsed?.discordToken, parsed?.TOKEN, parsed?.BOT_TOKEN, parsed?.DISCORD_TOKEN, parsed?.bot?.token, parsed?.discord?.token].some(v => v === value)) changedFiles.push(filePath);
              continue;
            }
            nextContent = JSON.stringify(result.json, null, 2);
          }

          // A API sobrescreve o arquivo; nunca apagá-lo após um timeout.
          attemptedWrites.add(filePath);
          await createCamposCloudFile(appId, filePath, nextContent);
          const confirmed = await getCamposCloudFileContent(appId, filePath);
          if (String(confirmed) !== nextContent) throw new Error("A hospedagem não confirmou a gravação da configuração.");
          changedFiles.push(filePath);
        }

        if (!changedFiles.length) {
          if (mode === "server") {
            throw new Error(
              "Esta aplicação não possui um campo de servidor salvo na configuração, para mudar o bot de servidor, expulse o bot do servidor atual, convide para o novo servidor e renicie o bot."
            );
          }
          throw new Error("Os arquivos foram localizados, mas não foi encontrado nenhum campo compatível para atualização.");
        }

        return {
          changedFiles,
          botId: derivedBotId || "",
          serverId: derivedServerId || "",
        };
      } catch (error) {
        let rollbackFailed = false;
        for (const filePath of attemptedWrites) {
          try {
            await createCamposCloudFile(appId, filePath, originals.get(filePath));
          } catch { rollbackFailed = true; }
        }
        if (rollbackFailed) throw new Error("A gravação falhou e a hospedagem não confirmou a restauração. Confira os arquivos da aplicação antes de reiniciar.");
        throw error;
      }
    }

    async function getRemoteRuntimeInfo(appId) {
      const rootItems = await listCamposCloudFiles(appId, "/").catch(() => []);
      const configItems = await listCamposCloudFiles(appId, "/configs").catch(() => []);
      const allItems = [...rootItems, ...configItems];
      const files = allItems
        .filter(item => String(item?.type || "").toLowerCase() !== "directory")
        .map(item => ({
          path: normalizePath(String(item?.path || item?.name || "")),
          name: String(item?.name || ""),
        }));
      const targetFiles = files.filter((entry) => isTargetConfigEntry(entry.path));

      let token = "";
      let botId = "";
      let serverId = "";
      let ownerId = "";

      for (const entry of targetFiles) {
        try {
          const raw = await getCamposCloudFileContent(appId, entry.path);
          const parsed = JSON.parse(raw);

          const foundToken =
            parsed?.bot?.token ||
            parsed?.discord?.token ||
            parsed?.botToken ||
            parsed?.token ||
            parsed?.BOT_TOKEN ||
            parsed?.DISCORD_TOKEN ||
            "";

          const foundBotId =
            parsed?.bot?.id ||
            parsed?.discord?.clientId ||
            parsed?.botID ||
            parsed?.botId ||
            parsed?.clientId ||
            parsed?.CLIENT_ID ||
            parsed?.BOT_ID ||
            "";

          const foundServerId =
            parsed?.bot?.server ||
            parsed?.serverId ||
            parsed?.guildId ||
            parsed?.SERVER_ID ||
            parsed?.GUILD_ID ||
            "";

          const foundOwnerId =
            parsed?.bot?.owner ||
            parsed?.ownerId ||
            parsed?.OWNER_ID ||
            parsed?.owner ||
            parsed?.cliente ||
            "";

          if (!token && foundToken) token = String(foundToken);
          if (!botId && foundBotId) botId = String(foundBotId);
          if (!serverId && foundServerId) serverId = String(foundServerId);
          if (!ownerId && foundOwnerId) ownerId = String(foundOwnerId);
        } catch {}
      }

      if (!botId && token) {
        botId = decodeDiscordIdFromToken(token) || "";
      }

      return { token, botId, serverId, ownerId };
    }

    const nowUnix = () => Math.floor(Date.now() / 1000);

    const isExpired = (appId) => {
      const exp = safeDbGet(expiracao, `${appId}.expiracao`, 0) || 0;
      return exp > 0 && exp < nowUnix();
    };

    function normalizeIdList(raw) {
      if (Array.isArray(raw)) return raw.map(String);

      if (typeof raw === "string") {
        return raw
          .split(/[\s,;\n]+/g)
          .map((x) => x.trim())
          .filter(Boolean);
      }

      return [];
    }

    function getTrustList(appId) {
      return normalizeIdList(dbGet(appId, "trust", []));
    }

    // Retorna os IDs de todas as aplicações em que o usuário é a pessoa de
    // confiança (trust), buscando diretamente na base infoapps. Isso é
    // necessário pois AppsUsers.json só é atualizado para o dono (owner) da
    // aplicação, então uma pessoa apenas adicionada como "confiança" nunca
    // aparecia em "Minhas aplicações".
    function getTrustedAppIdsForUser(userId) {
      const target = String(userId);
      const result = [];

      try {
        const all = typeof infoapps.all === "function" ? infoapps.all() : [];
        for (const entry of all) {
          const appId = entry?.ID;
          const data = entry?.data || {};
          if (!appId) continue;

          const trustList = normalizeIdList(data.trust);
          if (trustList.includes(target)) {
            result.push(String(appId));
          }
        }
      } catch {}

      return result;
    }

    function hasAccess(appId, userId) {
      if (perms?.has?.(userId)) return true;

      const owner =
        String(dbGet(appId, "cliente", "") || dbGet(appId, "owner", "") || "");

      if (owner && owner === String(userId)) return true;

      const trust = getTrustList(appId);
      return trust.includes(String(userId));
    }

    function buildOauthUrl(botId) {
      if (!botId) return null;
      return `https://discord.com/api/oauth2/authorize?client_id=${botId}&permissions=8&scope=bot%20applications.commands`;
    }

    function getUptimeRelativeText(seconds) {
      const now = Math.floor(Date.now() / 1000);
      return `<t:${now - Number(seconds || 0)}:R>`;
    }

    function greetingByHour() {
      const hour = moment().hour();
      if (hour >= 6 && hour < 12) return "Bom dia";
      if (hour >= 12 && hour < 18) return "Boa tarde";
      return "Boa noite";
    }

    function fmtMaybe(value, fallback = "—") {
      return value === undefined || value === null || value === "" ? fallback : String(value);
    }

    function statusBadge(state) {
      const value = String(state || "offline").toLowerCase();
      if (value === "online") return "🟢 **Online**";
      if (value === "starting") return "🟡 **Iniciando**";
      if (value === "unconfirmed") return "🟡 **Conexão não confirmada**";
      if (value === "unavailable") return "🟡 **Consulta indisponível**";
      if (value === "error") return "🔴 **Erro**";
      return "⚪ **Offline**";
    }

    function compactPlanName(text) {
      return String(text || "Desconhecido").slice(0, 80);
    }

    function cx(action, appId) {
      return `vapp:${action}:${encodeURIComponent(String(appId))}`;
    }

    function parseCx(customId) {
      const parts = String(customId || "").split(":");
      if (parts.length < 3) return null;
      if (parts[0] !== "vapp") return null;

      const action = parts[1];
      const appId = decodeURIComponent(parts.slice(2).join(":"));
      return { action, appId };
    }

    async function safeReply(payload) {
      try {
        // Se a interação foi apenas deferida, complete a resposta original em vez
        // de criar um follow-up. Isso evita loaders presos/duplicados na Central.
        if (interaction.deferred && !interaction.replied) {
          return await interaction.editReply(payload);
        }
        if (interaction.replied) {
          return await interaction.followUp(payload);
        }
        return await interaction.reply(payload);
      } catch {}
    }

    async function safeEdit(payload) {
      try {
        if (interaction.replied || interaction.deferred) {
          return await interaction.editReply(payload);
        }
      } catch {}
    }

    async function safeUpdate(payload) {
      try {
        return await interaction.update(payload);
      } catch {}
    }

    async function openUserAppsPanel(targetUserId) {
      const ownedApps = getOwnedAppIds(targetUserId);
      const trustedApps = getTrustedAppIdsForUser(targetUserId);

      // Combina as aplicações que o usuário possui com as que ele recebeu
      // acesso como pessoa de confiança, sem duplicar IDs.
      const userApps = Array.from(new Set([...ownedApps, ...trustedApps]));

      if (!userApps.length) {
        return safeReply(
          makePanel({
            title: "Central de Aplicações",
            description: "Você ainda não possui nenhuma aplicação cadastrada.",
            sections: [
              [
                "**O que você pode fazer aqui**",
                "• Abrir o painel de uma aplicação",
                "• Iniciar, reiniciar e parar",
                "• Trocar token, nome e Server ID",
                "• Gerenciar acesso e utilidades",
              ].join("\n"),
            ],
            footer: "-# Nenhuma aplicação encontrada",
            ephemeral: true,
          })
        );
      }

      const options = [];

      for (const appId of userApps.slice(0, 25)) {
        const nome = dbGet(appId, "nome", "Sem nome");
        const idproduto = dbGet(appId, "idproduto", "");
        const titulo = compactPlanName(safeDbGet(produto, `${idproduto}.titulo`, "Produto"));
        options.push({
          label: String(nome).slice(0, 100),
          description: `${titulo}`.slice(0, 100),
          value: appId,
        });
      }

      const selectRow = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("camposcloud_app_select")
          .setPlaceholder("Selecione uma aplicação")
          .addOptions(options)
      );

      return safeReply(
        makePanel({
          title: "Minhas aplicações",
          description: `Encontramos **${userApps.length}** aplicação(ões) vinculadas à sua conta.`,
          sections: [
            [
              "**Gerenciamento rápido**",
              "Selecione abaixo a aplicação que deseja abrir.",
            ].join("\n"),
          ],
          rows: [selectRow],
          footer: "-# Painel visível apenas para você",
          ephemeral: true,
        })
      );
    }

    async function renderPanel(appId, targetInteraction = interaction) {
      let pteroSlot = null;
      let mappingError = null;
      let statusData = null;
      let detailsData = null;
      let heartbeatRaw = "";
      let hostProbeError = null;

      try {
        pteroSlot = getPteroSlotForApp(appId);
      } catch (error) {
        mappingError = error;
        console.error(`[PANEL HOST MAP] ${appId}:`, safePanelHostError(error));
      }

      if (pteroSlot) {
        // Abrir o painel deve ser uma operação rápida. A API do host e a leitura
        // do heartbeat têm timeouts curtos e independentes. Mesmo se a Enzonic
        // estiver lenta/fora do ar, o usuário recebe o painel com estado em cache
        // em vez de ficar preso no card "Carregando aplicação".
        const hostPromise = pterodactyl.getResources(pteroSlot, 2600)
          .then((r) => {
            let state = String(r?.state || "unknown").toLowerCase();
            const hasUptime = r?.resources && (r.resources.uptime_seconds !== undefined || r.resources.uptime !== undefined);
            const raw = Number(r?.resources?.uptime_seconds ?? r?.resources?.uptime ?? 0);
            const uptimeSeconds = raw > 100000000 ? Math.floor(raw / 1000) : Math.floor(raw || 0);
            if (state === "running" && hasUptime && !uptimeSeconds) state = "starting";
            return {
              status: state,
              state,
              ram: r?.resources?.memory_bytes || (Number(r?.resources?.memory?.used || 0) * 1024 * 1024) || 0,
              disk: r?.resources?.disk_bytes || (Number(r?.resources?.disk?.used || 0) * 1024 * 1024) || 0,
              cpu: r?.resources?.cpu_absolute || r?.resources?.cpu?.absolute || 0,
              uptime: uptimeSeconds,
              container_uptime_seconds: uptimeSeconds,
            };
          })
          .catch((error) => {
            hostProbeError = error;
            console.warn(`[STATUS HOST FAST] ${appId}:`, safePanelHostError(error));
            return null;
          });

        // Cada bot compartilha o mesmo contêiner, porém publica o heartbeat na
        // própria pasta. Ler a raiz mostrava falso "conexão não confirmada".
        const heartbeatPromise = sharedPteroApps.readAppFile(pteroSlot, appId, botHealth.FILE)
          .catch(() => "");

        [statusData, heartbeatRaw] = await Promise.all([hostPromise, heartbeatPromise]);
        detailsData = { app: { id: appId, name: dbGet(appId, "nome", "Aplicação") }, project_info: {
          ram: statusData?.ram ? `${Math.round(statusData.ram / 1048576)} MiB (servidor)` : "—",
          vcpu: Number.isFinite(Number(statusData?.cpu)) ? `${Number(statusData.cpu).toFixed(1)}% (servidor)` : "—",
          storage: statusData?.disk ? `${Math.round(statusData.disk / 1048576)} MiB (servidor)` : "—",
        } };
      } else if (pterodactyl.PROVIDERS.includes(getSavedProvider(appId))) {
        // Provedor é Pterodactyl/Enzonic, porém o vínculo não pôde ser resolvido.
        // Não tenta cair no fluxo legado (que faria chamadas extras e poderia
        // manter a interação aguardando indefinidamente).
        detailsData = { app: { id: appId, name: dbGet(appId, "nome", "Aplicação") }, project_info: {} };
      } else {
        [statusData, detailsData, heartbeatRaw] = await Promise.all([
          getCamposCloudAppStatus(appId).catch((error) => {
            hostProbeError = error;
            return null;
          }),
          getCamposCloudAppDetails(appId).catch(() => null),
          getSavedProvider(appId) === "shardcloud"
            ? Promise.resolve().then(() => {
                const auth = getShardCloudAuth(appId);
                return shardcloud.readFile(getShardCloudRemoteId(appId), botHealth.FILE, { token: auth.token, timeoutMs: 1600 });
              }).catch(() => "")
            : Promise.resolve(""),
        ]);
      }
      const status = statusData?.response || statusData || {};
      const details = detailsData?.response || detailsData || {};

      const appDetails = details?.app || details || {};
      const projectInfo = details?.project_info || {};

      const nomeApp = dbGet(appId, "nome", appDetails?.name || appDetails?.displayName || "Sem nome");
      const idproduto = dbGet(appId, "idproduto", "");
      const plano = idproduto ? safeDbGet(produto, `${idproduto}.titulo`, "Desconhecido") : "Desconhecido";

      const expTimestamp = safeDbGet(expiracao, `${appId}.expiracao`, 0) || 0;
      const expText = expTimestamp > 0 ? `<t:${expTimestamp}:f> (<t:${expTimestamp}:R>)` : "Permanente";

      const statusValue = String(status?.status || status?.state || "unknown").toLowerCase();
      let tokenRejected = false;

      const botId = String(
        dbGet(appId, "botId", "") ||
        safeDbGet(expiracao, `${appId}.botId`, "") ||
        ""
      ).trim();
      const heartbeatOnline = !!botId && botHealth.checkHeartbeat(heartbeatRaw, botId);
      const persistedRuntime = String(safeDbGet(infoapps, `${appId}.runtimeState`, "") || "").toLowerCase();
      const persistedAt = Number(safeDbGet(infoapps, `${appId}.runtimeStateAt`, 0) || 0);
      const { runtimeState, runtimeDetail, processRunning } = resolvePanelRuntime({
        mappingError,
        provider: getSavedProvider(appId),
        hasPteroSlot: !!pteroSlot,
        statusData,
        statusValue,
        heartbeatOnline,
        persistedRuntime,
        persistedAt,
        hostProbeFailed: !!hostProbeError,
      });
      if (runtimeState === "online") {
        safeDbSet(infoapps, `${appId}.runtimeState`, "online");
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
        safeDbSet(infoapps, `${appId}.lastReadyAt`, Date.now());
      }
      const online = runtimeState === "online";

      const uptimeSeconds = Number(status?.uptime || status?.container_uptime_seconds || 0);
      const uptime = uptimeSeconds > 0 ? getUptimeRelativeText(uptimeSeconds) : "—";

      const ramInfo = Array.isArray(projectInfo?.ram) ? projectInfo.ram.join(", ") : projectInfo?.ram;
      const cpuInfo = Array.isArray(projectInfo?.vcpu) ? projectInfo.vcpu.join(", ") : projectInfo?.vcpu;
      const storageInfo = projectInfo?.storage;

      const controlRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(cx("start", appId))
          .setLabel("Iniciar")
          .setEmoji(getEmoji("on") || "🟢")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(processRunning || runtimeState === "starting"),

        new ButtonBuilder()
          .setCustomId(cx("restart", appId))
          .setLabel("Reiniciar")
          .setEmoji(`${getEmoji("ea1") || "🔄"}`)
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(runtimeState === "starting"),

        new ButtonBuilder()
          .setCustomId(cx("stop", appId))
          .setLabel("Desligar")
          .setEmoji(getEmoji("off") || "🔴")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(!processRunning),

        new ButtonBuilder()
          .setCustomId(cx("rename_button", appId))
          .setLabel("Alterar Nome")
          .setEmoji(getEmoji("edit") || "✏️")
          .setStyle(ButtonStyle.Secondary)
      );

      const actionsMenu = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(cx("actions", appId))
          .setPlaceholder("Realize ações em sua aplicação")
          .addOptions([
            { label: "Trocar Token do Bot", value: "token", description: "Atualiza o token da aplicação" },
            { label: "Trocar ID do Servidor", value: "serverid", description: "Atualiza o servidor principal da aplicação" },
            { label: "Adicionar Pessoa de Confiança", value: "trust", description: "Define quem pode acessar o painel da aplicação" },
            { label: "Gerenciar servidores", value: "servers", description: "Sair de todos os servidores / Convidar Bot" },
          ])
      );

      const utilsMenu = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(cx("utils", appId))
          .setPlaceholder("Utilidades")
          .addOptions([
            { label: "Convidar BOT", value: "invite", description: "Link OAuth2 do BOT" },
          ])
      );

      const payload = makePanel({
        title: `${getEmoji("bot") || "🤖"} ${nomeApp}`,
        description:
          `${greetingByHour()}, **${interaction.user.username}**.\n` +
          `Gerencie sua aplicação com os controles abaixo.`,
        sections: [
          [
            tokenRejected
              ? `**${getEmoji("wrong") || "❌"} Status atual:** ⚪ **Offline** — o token salvo foi **recusado pelo Discord**. Use **Trocar Token do Bot** com um token válido e reinicie.`
              : `**${getEmoji("loading") || "⏳"} Status atual:** ${statusBadge(runtimeState)}${online && uptimeSeconds > 0 ? ` • ativo há ${uptime}` : runtimeDetail ? ` • ${runtimeDetail}` : ""}`,
            `**${getEmoji("cardbox") || "📦"} Plano / Produto:** ${compactPlanName(plano)}`,
            `**${getEmoji("time") || "🕒"} Expira em:** ${expText}`,
          ].join("\n"),
          [
            ...[["CPU", cpuInfo], ["Memória", ramInfo], ["Storage", storageInfo]]
              .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== "")
              .map(([label, value]) => `**${label}:** ${fmtMaybe(value)}`),
            `**Bot ID:** ${botId ? `\`${botId}\`` : "`Não definido`"}`,
          ].join("\n"),
        ],
        rows: [controlRow, actionsMenu, utilsMenu],
        footer: `-# Painel atualizado por ${interaction.user.username}`,
        ephemeral: true,
      });

      try {
        if (targetInteraction?.editReply && (targetInteraction.deferred || targetInteraction.replied)) {
          await targetInteraction.editReply(payload);
          return;
        }

        if (targetInteraction?.update && !targetInteraction.replied && !targetInteraction.deferred) {
          await targetInteraction.update(payload);
          return;
        }

        if (targetInteraction?.reply && !targetInteraction.replied && !targetInteraction.deferred) {
          await targetInteraction.reply(payload);
          return;
        }

        await safeReply(payload);
      } catch {
        await safeReply(payload);
      }
    }

    async function renderServers(appId) {
      const runtimeInfo = await getRemoteRuntimeInfo(appId).catch(() => ({ token: "", botId: "", serverId: "", ownerId: "" }));
      const botId = runtimeInfo.botId || "";
      const token = runtimeInfo.token || "";
      const serverId = runtimeInfo.serverId || "";
      const oauthUrl = buildOauthUrl(botId);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(cx("change_token", appId))
          .setLabel("Trocar token")
          .setEmoji(getEmoji("lock") || "🔒")
          .setStyle(ButtonStyle.Secondary),

        new ButtonBuilder()
          .setCustomId(cx("change_server", appId))
          .setLabel("Trocar Server ID")
          .setEmoji(getEmoji("route") || "🌐")
          .setStyle(ButtonStyle.Secondary),

        new ButtonBuilder()
          .setCustomId(cx("leaveall_confirm", appId))
          .setLabel("Sair de todos")
          .setEmoji(getEmoji("forbidden") || "🚫")
          .setStyle(ButtonStyle.Danger),

        new ButtonBuilder()
          .setLabel("Convidar BOT")
          .setEmoji(getEmoji("robot") || "🤖")
          .setStyle(ButtonStyle.Link)
          .setURL(oauthUrl || "https://discord.com")
          .setDisabled(!oauthUrl)
      );

      const row2 = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(cx("back", appId))
          .setLabel("Voltar ao painel")
          .setEmoji(getEmoji("back") || "↩️")
          .setStyle(ButtonStyle.Secondary)
      );

      await safeEdit(
        makePanel({
          title: `${getEmoji("web") || "🌐"} Gerenciar servidores`,
          description:
            `${getEmoji("robot") || "🤖"} **Bot ID:** ${botId ? `\`${botId}\`` : "`Não definido`"}\n` +
            `${getEmoji("route") || "🗺️"} **Server ID atual:** ${serverId ? `\`${serverId}\`` : "`Não definido`"}\n` +
            `${token ? getEmoji("correct") || "✅" : getEmoji("wrong") || "❌"} **Aplicação pronta para atualização:** ${token ? "`Sim`" : "`Não`"}`,
          sections: [
            [
              `${getEmoji("settings") || "⚙️"} **Ações disponíveis**`,
              `${getEmoji("lock") || "🔒"} Trocar token`,
              `${getEmoji("route") || "🌐"} Trocar Server ID`,
              `${getEmoji("forbidden") || "🚫"} Fazer o bot sair de todos os servidores`,
              `${getEmoji("link") || "🔗"} Abrir link OAuth2`,
            ].join("\n"),
          ],
          rows: [row, row2],
          footer: `-# ${getEmoji("shield") || "🛡️"} Gerenciamento avançado`,
          ephemeral: true,
        })
      );
    }

    async function renderLeaveAllConfirm(appId) {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(cx("leaveall_do", appId))
          .setLabel("Confirmar")
          .setStyle(ButtonStyle.Danger),

        new ButtonBuilder()
          .setCustomId(cx("back", appId))
          .setLabel("Cancelar")
          .setEmoji(getEmoji("wrong") || "❌")
          .setStyle(ButtonStyle.Secondary)
      );

      await safeEdit(
        makePanel({
          title: `${getEmoji("warn") || getEmoji("alert") || "⚠️"} Confirmação de saída`,
          description: "Tem certeza que deseja fazer este bot sair de **todos os servidores**? Essa ação não pode ser desfeita.",
          rows: [row],
          footer: "-# Confirmação necessária",
          ephemeral: true,
        })
      );
    }

    async function leaveAllGuilds(botToken) {
      const headers = { Authorization: `Bot ${botToken}` };

      let guilds = [];
      let before = null;

      for (let i = 0; i < 10; i++) {
        const params = new URLSearchParams();
        params.set("limit", "200");
        if (before) params.set("before", before);

        const res = await fetch(`https://discord.com/api/v10/users/@me/guilds?${params}`, {
          headers,
        });

        const batch = await res.json().catch(() => []);
        if (!Array.isArray(batch)) break;

        guilds = guilds.concat(batch);
        if (batch.length < 200) break;
        before = batch[batch.length - 1]?.id;
        if (!before) break;
      }

      let left = 0;
      let failed = 0;

      for (const g of guilds) {
        try {
          await fetch(`https://discord.com/api/v10/users/@me/guilds/${g.id}`, {
            method: "DELETE",
            headers,
          });
          left++;
        } catch {
          failed++;
        }
      }

      return { total: guilds.length, left, failed };
    }

    if (interaction.isButton() && interaction.customId === "apps_open_user_apps") {
      // Responde imediatamente para não deixar o botão preso em loading.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      await openUserAppsPanel(interaction.user.id);
      return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "camposcloud_app_select") {
      const appId = interaction.values?.[0];

      if (!appId || appId === "none") {
        return safeReply(
          makePanel({
            description: "Nenhuma aplicação selecionada.",
            ephemeral: true,
          })
        );
      }

      if (!hasAccess(appId, interaction.user.id)) {
        return safeReply(
          makePanel({
            description: `${getEmoji("wrong") || "❌"} Você não tem acesso a esse painel.`,
            ephemeral: true,
          })
        );
      }

      if (isExpired(appId)) {
        return safeReply(
          makePanel({
            description: `Esta aplicação está expirada. Use o botão **Renovar Bot** na Central de Comando.`,
            ephemeral: true,
          })
        );
      }

      // Reseta o select na hora e troca por um painel de carregamento. Assim
      // o item não fica visualmente "selecionado" enquanto o host responde.
      const loadingPayload = makePanel({
        title: "Carregando aplicação",
        description: "Buscando status e controles do bot...",
        footer: "-# Aguarde alguns instantes",
        ephemeral: false,
      });

      let acknowledged = false;
      try {
        await interaction.update(loadingPayload);
        acknowledged = true;
      } catch {}

      if (!acknowledged) {
        await interaction.deferUpdate().catch(() => {});
      }

      try {
        await renderPanel(appId, interaction);
      } catch (error) {
        const ref = `PANEL-${Date.now().toString(36).toUpperCase()}`;
        const failure = panelFailure(error, ref);
        console.error(`[PANEL OPEN ${ref}] app=${appId}:`, failure.log);
        const payload = makePanel({
          title: `${getEmoji("wrong") || "❌"} Não foi possível carregar o status agora`,
          description: failure.description,
          ephemeral: true,
        });
        try {
          await interaction.editReply(payload);
        } catch {
          await safeReply(payload);
        }
      }
      return;
    }

    if (interaction.isStringSelectMenu()) {
      const parsed = parseCx(interaction.customId);

      if (parsed && parsed.action === "actions") {
        const { appId } = parsed;
        const action = interaction.values?.[0];

        if (!hasAccess(appId, interaction.user.id)) {
          return safeReply(makePanel({ description: `${getEmoji("wrong") || "❌"} Você não tem acesso a esse painel.`, ephemeral: true }));
        }

        if (isExpired(appId)) {
          return safeReply(makePanel({ description: `Esta aplicação está expirada. Use o botão **Renovar Bot** na Central de Comando.`, ephemeral: true }));
        }

        if (action === "token") {
          const modal = new ModalBuilder()
            .setCustomId(cx("modal_token", appId))
            .setTitle("Trocar token do BOT");

          const input = new TextInputBuilder()
            .setCustomId("token")
            .setLabel("Novo token do bot")
            .setPlaceholder("Cole aqui o novo token do bot")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }

        if (action === "serverid") {
          const modal = new ModalBuilder()
            .setCustomId(cx("modal_serverid", appId))
            .setTitle("Trocar Server ID");

          const input = new TextInputBuilder()
            .setCustomId("serverid")
            .setLabel("Novo Server ID")
            .setPlaceholder("123456789012345678")
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }

        if (action === "trust") {
          const modal = new ModalBuilder()
            .setCustomId(cx("modal_trust", appId))
            .setTitle("Alterar pessoa(s) de confiança");

          const input = new TextInputBuilder()
            .setCustomId("ids")
            .setLabel("IDs (separe por espaço, vírgula ou linha)")
            .setPlaceholder("123...\n456...")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }

        if (action === "servers") {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
          await renderServers(appId);
          return;
        }
      }

      if (parsed && parsed.action === "utils") {
        const { appId } = parsed;
        const action = interaction.values?.[0];

        if (!hasAccess(appId, interaction.user.id)) {
          return safeReply(makePanel({ description: `${getEmoji("wrong") || "❌"} Você não tem acesso a esse painel.`, ephemeral: true }));
        }

        if (isExpired(appId)) {
          return safeReply(makePanel({ description: `Esta aplicação está expirada. Use o botão **Renovar Bot** na Central de Comando.`, ephemeral: true }));
        }

        if (action === "invite") {
          const runtimeInfo = await getRemoteRuntimeInfo(appId).catch(() => ({ token: "", botId: "", serverId: "", ownerId: "" }));
          const botId = runtimeInfo.botId || "";
          const url = buildOauthUrl(botId);

          if (!url) {
            return safeReply(
              makePanel({
                description: `${getEmoji("wrong") || "❌"} Bot ID não encontrado na aplicação.`,
                ephemeral: true,
              })
            );
          }

          return safeReply(
            makePanel({
              title: "Link de convite",
              description: url,
              ephemeral: true,
            })
          );
        }
      }
    }

    if (interaction.isButton()) {
      const parsed = parseCx(interaction.customId);
      if (parsed) {
        const { action, appId } = parsed;

        const guarded = [
          "start",
          "stop",
          "restart",
          "back",
          "leaveall_confirm",
          "leaveall_do",
          "change_server",
          "change_token",
          "rename_button",
        ];

        if (guarded.includes(action)) {
          if (!hasAccess(appId, interaction.user.id)) {
            return safeReply(makePanel({ description: `${getEmoji("wrong") || "❌"} Você não tem acesso a esse painel.`, ephemeral: true }));
          }

          if (isExpired(appId)) {
            return safeReply(makePanel({ description: `Esta aplicação está expirada. Use o botão **Renovar Bot** na Central de Comando.`, ephemeral: true }));
          }
        }

        if (["start", "stop", "restart"].includes(action)) {
          await safeUpdate(
            makePanel({
              title: action === "stop" ? "Desligando bot" : action === "restart" ? "Reiniciando bot" : "Ligando bot",
              description: `${
                action === "start" ? "Iniciando" : action === "stop" ? "Desligando" : "Reiniciando"
              } aplicação...`,
              ephemeral: true,
            })
          );

          try {
            if (action === "start") await startCamposCloudApp(appId);
            if (action === "stop") await stopCamposCloudApp(appId);
            if (action === "restart") await restartCamposCloudApp(appId);

            await renderPanel(appId, interaction);
          } catch (err) {
            const raw = String(err?.message || err || "");
            const ref = `BOT-${Date.now().toString(36).toUpperCase()}`;
            console.error(`[BOT CONTROL ${ref}] app=${appId} action=${action}:`, err?.stack || err);
            safeDbSet(infoapps, `${appId}.runtimeState`, "error");
            safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
            safeDbSet(infoapps, `${appId}.runtimeError`, raw.replace(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g, "[token]").slice(0, 700));

            const temporary =
              /Pterodactyl\s+(502|503|504|520|521|522|523|524)/i.test(raw) ||
              /could not establish a connection to the machine/i.test(raw) ||
              /timeout ao acessar|temporariamente indispon/i.test(raw);
            let friendly = raw;
            if (temporary) {
              friendly = "O servidor que hospeda este bot está temporariamente sem comunicação com o painel. O Manager tentou confirmar o estado antes de retornar o erro.";
            } else if (err?.code === "HOST_NODE_MEMORY_REJECTED") {
              friendly = "A própria Enzonic recusou o START/RESTART do container antes de o terminal abrir. Isso é diferente da RAM configurada no plano: a resposta vem do nó/Wings que executa o servidor. O upload e a pasta do bot foram preservados, e o Manager não marcou o bot como Online.";
            } else if (err?.code === "HOST_SUPERVISOR_NOT_READY" || err?.code === "HOST_SUPERVISOR_NOT_RUNNING") {
              friendly = "O servidor está ligado, mas o supervisor multi-bot do Valtrex não iniciou. O Manager tentou a rota de comando da Enzonic e o startup configurado antes de interromper a operação.";
            } else if (err?.code === "HOST_STARTUP_UNSUPPORTED") {
              friendly = "O egg/startup desse servidor não permite selecionar o arquivo principal automaticamente. O Manager preservou os arquivos e bloqueou o falso Online.";
            } else if (err?.code === "HOST_POWER_REJECTED") {
              friendly = "A Enzonic recusou o comando de energia antes do supervisor iniciar. Os arquivos do bot foram preservados; consulte o log do Manager para a resposta técnica exata do painel.";
            } else if (err?.statusCode === 409 && /insufficient RAM|not enough memory|memória insuficiente/i.test(raw)) {
              friendly = "A hospedagem recusou o START antes de abrir o terminal. Os arquivos do bot foram preservados e o estado Online não foi assumido.";
            } else if (err?.code === "HOST_IDENTITY_NOT_CONFIGURED" || err?.code === "HOST_SLOT_NOT_CONFIGURED") {
              friendly = "O servidor desta aplicação não está disponível no Manager. Confira URL do painel, Client API key e Server ID/UUID do slot. A senha SFTP não substitui a Client API key para ligar o bot.";
            } else if (err?.code === "DISCORD_READY_TIMEOUT") {
              friendly = "O servidor iniciou o processo, mas o bot não confirmou conexão ativa com o Discord. O Manager não marcou a aplicação como Online.";
            } else if (err?.code === "BOT_ID_MISSING") {
              friendly = "O Bot ID não pôde ser validado. Atualize o token do bot e tente novamente.";
            } else if (/instrumentar|confirmação real com o Discord/i.test(raw)) {
              friendly = "O arquivo principal do bot não pôde receber a verificação de conexão com o Discord, então a operação foi interrompida para evitar falso Online.";
            } else {
              // Erros gerados pelo heartbeat/bootstrap já são sanitizados e úteis.
              friendly = raw.replace(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g, "[token]").slice(0, 600) || "A operação falhou antes da confirmação final.";
            }

            await safeEdit(
              makePanel({
                title: `${getEmoji("wrong") || "❌"} Não foi possível concluir agora`,
                description: `${friendly}

Código interno: \`${ref}\``,
                rows: [
                  new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                      .setCustomId(cx("back", appId))
                      .setLabel("Voltar ao gerenciamento")
                      .setStyle(ButtonStyle.Secondary)
                  ),
                ],
                ephemeral: true,
              })
            );
          }
          return;
        }

        if (action === "back") {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
          await renderPanel(appId, interaction);
          return;
        }

        if (action === "rename_button") {
          const modal = new ModalBuilder()
            .setCustomId(cx("modal_rename", appId))
            .setTitle("Alterar nome do BOT");

          const input = new TextInputBuilder()
            .setCustomId("nome")
            .setLabel("Novo nome")
            .setPlaceholder("Ex: Vendas Pro")
            .setStyle(TextInputStyle.Short)
            .setMaxLength(32)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }

        if (action === "change_token") {
          const modal = new ModalBuilder()
            .setCustomId(cx("modal_token", appId))
            .setTitle("Trocar token do BOT");

          const input = new TextInputBuilder()
            .setCustomId("token")
            .setLabel("Novo token do bot")
            .setPlaceholder("Cole aqui o novo token do bot")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }

        if (action === "change_server") {
          const modal = new ModalBuilder()
            .setCustomId(cx("modal_serverid", appId))
            .setTitle("Trocar Server ID");

          const input = new TextInputBuilder()
            .setCustomId("serverid")
            .setLabel("Novo Server ID")
            .setPlaceholder("123456789012345678")
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }

        if (action === "leaveall_confirm") {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
          await renderLeaveAllConfirm(appId);
          return;
        }

        if (action === "leaveall_do") {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

          try {
            const runtimeInfo = await getRemoteRuntimeInfo(appId);
            const token = runtimeInfo.token || "";

            if (!token) {
              return safeEdit(
                makePanel({
                  description: `${getEmoji("wrong") || "❌"} Não foi encontrado token válido na aplicação.`,
                  ephemeral: true,
                })
              );
            }

            const res = await leaveAllGuilds(token);

            await safeEdit(
              makePanel({
                title: `${getEmoji("correct") || "✅"} Operação concluída`,
                description:
                  `**Servidores encontrados:** ${res.total}\n` +
                  `**Saiu com sucesso:** ${res.left}\n` +
                  `**Falhou:** ${res.failed}`,
                ephemeral: true,
              })
            );
          } catch (err) {
            await safeEdit(
              makePanel({
                description: `${getEmoji("wrong") || "❌"} Erro ao sair dos servidores: ${err.message || String(err)}`,
                ephemeral: true,
              })
            );
          }
          return;
        }
      }
    }

    if (interaction.isModalSubmit()) {
      const parsed = parseCx(interaction.customId);
      if (!parsed) return;

      const { action, appId } = parsed;

      if (!hasAccess(appId, interaction.user.id)) {
        return safeReply(
          makePanel({
            description: `${getEmoji("wrong") || "❌"} Sem acesso.`,
            ephemeral: true,
          })
        );
      }

      if (action === "modal_rename") {
        const nome = String(interaction.fields.getTextInputValue("nome") || "").replace(/[\r\n\t]/g, " ").trim().replace(/\s{2,}/g, " ");
        await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

        if (nome.length < 2 || nome.length > 32) {
          return safeEdit(
            makePanel({
              description: `${getEmoji("wrong") || "❌"} Use um nome com 2 a 32 caracteres.`,
              ephemeral: true,
            })
          );
        }

        dbSet(appId, "nome", nome);

        let applied = false;
        let detail = "";
        try {
          const result = await syncManagedProfile(appId);
          const shard = String(dbGet(appId, "provedor", dbGet(appId, "provider", ""))).toLowerCase() === "shardcloud";
          applied = result.nameApplied === true && (!shard || result.runtimeWritten === true);
          detail = (result.warnings || []).filter((warning) => /nome|runtime|reinício/i.test(warning)).join(" | ").slice(0, 280);
          if (!applied && !detail) detail = "O Discord não confirmou a alteração do nome global.";
        } catch (error) {
          detail = String(error?.message || error).slice(0, 280);
        }

        await safeEdit(
          makePanel({
            title: applied ? `${getEmoji("correct") || "✅"} Nome atualizado` : `${getEmoji("alert") || "⚠️"} Nome salvo no Manager`,
            description: applied
              ? `Nome **${nome}** aplicado no Discord e salvo no Manager.`
              : `Nome **${nome}** salvo no Manager. ${detail} O bot tentará usar este nome como apelido no servidor após iniciar, se tiver permissão.`,
            ephemeral: true,
          })
        ).catch(() => {});

        return;
      }

      if (action === "modal_token") {
        const token = normalizeToken(interaction.fields.getTextInputValue("token"));
        await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

        if (!token || !isLikelyDiscordBotToken(token)) {
          return safeEdit(
            makePanel({
              description: `${getEmoji("wrong") || "❌"} Token inválido. Envie um token válido de bot do Discord.`,
              ephemeral: true,
            })
          );
        }

        const botId = decodeDiscordIdFromToken(token);
        if (!botId) {
          return safeEdit(
            makePanel({
              description: `${getEmoji("wrong") || "❌"} Não consegui extrair o ID do bot a partir do token informado.`,
              ephemeral: true,
            })
          );
        }

        await safeEdit(
          makePanel({
            title: "Atualizando aplicação",
            description: "Aplicando as alterações e reiniciando sua aplicação...",
            footer: "-# Aguarde alguns instantes",
            ephemeral: true,
          })
        );

        try {
          const outcome = await require("../../functions/asyncLocks.js").withKeyLock(`token:${appId}`, () => replaceManagedToken({
            token,
            patch: (value) => patchAppConfigFiles(appId, "token", value),
            persist: ({ identity, files }) => {
              dbSet(appId, "token", token);
              dbSet(appId, "botToken", token);
              dbSet(appId, "botId", identity.id);
              dbSet(appId, "runtimeState", "starting");
              dbSet(appId, "runtimeStateAt", Date.now());
              dbSet(appId, "runtimeError", "");
              if (files.serverId) dbSet(appId, "serverId", files.serverId);
              safeDbSet(expiracao, `${appId}.botId`, identity.id);
            },
            restart: () => restartCamposCloudApp(appId),
          }));
          await safeEdit(makePanel({
            title: outcome.restartConfirmed ? "Token atualizado • reinício confirmado" : "Token salvo • reinício pendente",
            description: outcome.restartConfirmed
              ? "O Discord validou o token, a configuração foi gravada e o reinício foi confirmado."
              : "O Discord validou o token e a configuração foi gravada. A hospedagem não confirmou o reinício; use Reiniciar no gerenciamento para tentar novamente.",
            sections: [
              `**Bot ID:** \`${outcome.identity.id}\`\n**Arquivos verificados:** ${outcome.files.changedFiles.length}\n**Convite:** ${buildOauthUrl(outcome.identity.id) || "Indisponível"}`,
            ],
            ephemeral: true,
          }));
        } catch (err) {
          await safeEdit(
            makePanel({
              title: `${getEmoji("wrong") || "❌"} Falha ao atualizar`,
              description: `Erro: \`${err.message || String(err)}\``,
              ephemeral: true,
            })
          );
        }
        return;
      }

      if (action === "modal_serverid") {
        const serverId = interaction.fields.getTextInputValue("serverid")?.trim();
        await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

        if (!isSnowflake(serverId)) {
          return safeEdit(
            makePanel({
              description: `${getEmoji("wrong") || "❌"} Server ID inválido.`,
              ephemeral: true,
            })
          );
        }

        await safeEdit(
          makePanel({
            title: "Atualizando aplicação",
            description: "Aplicando as alterações e reiniciando sua aplicação...",
            footer: "-# Aguarde alguns instantes",
            ephemeral: true,
          })
        );

        try {
          require("../../functions/serverIdentity").validateServerIdentity(serverId, dbGet(appId, "botId", ""));
          const result = await patchAppConfigFiles(appId, "server", serverId);
          await restartCamposCloudApp(appId).catch(() => null);

          const botId = result.botId || dbGet(appId, "botId", "");

          if (botId) {
            dbSet(appId, "botId", botId);
            safeDbSet(expiracao, `${appId}.botId`, botId);
          }

          dbSet(appId, "serverId", serverId);
          dbSet(appId, "provedor", getSavedProvider(appId));
          safeDbSet(expiracao, `${appId}.serverId`, serverId);

          await safeEdit(
            makePanel({
              title: "Atualização concluída",
              description: "As alterações foram aplicadas com sucesso na sua aplicação.",
              sections: [
                [
                  `**Bot ID:** ${botId ? `\`${botId}\`` : "`Não definido`"}`,
                  `**Novo Server ID:** \`${serverId}\``,
                  `**Itens atualizados:** ${result.changedFiles.map((x) => `\`${x}\``).join(", ")}`,
                ].join("\n"),
              ],
              ephemeral: true,
            })
          );
        } catch (err) {
          await safeEdit(
            makePanel({
              title: `${getEmoji("wrong") || "❌"} Falha ao atualizar`,
              description: `Erro: \`${err.message || String(err)}\``,
              ephemeral: true,
            })
          );
        }
        return;
      }

      if (action === "modal_trust") {
        const raw = interaction.fields.getTextInputValue("ids") || "";
        await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

        const ids = raw
          .split(/[\s,;\n]+/g)
          .map((x) => x.trim())
          .filter(Boolean);

        const invalid = ids.filter((x) => !isSnowflake(x));
        if (invalid.length) {
          return safeEdit(
            makePanel({
              description: `${getEmoji("wrong") || "❌"} IDs inválidos: ${invalid.slice(0, 5).join(", ")}${invalid.length > 5 ? "..." : ""}`,
              ephemeral: true,
            })
          );
        }

        dbSet(appId, "trust", ids);

        await safeEdit(
          makePanel({
            title: "Confiança atualizada",
            description: `Agora **${ids.length}** membro(s) têm acesso ao painel desta aplicação.`,
            ephemeral: true,
          })
        );
        return;
      }
    }
  },
};

module.exports.safePanelHostError = safePanelHostError;
module.exports.panelFailureDescription = panelFailureDescription;
module.exports.panelFailure = panelFailure;
module.exports.resolvePanelRuntime = resolvePanelRuntime;
