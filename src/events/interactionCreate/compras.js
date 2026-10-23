const {
  ActionRowBuilder,
  ButtonBuilder,
  ModalBuilder,
  TextInputBuilder,
  AttachmentBuilder,
  ButtonStyle,
  TextInputStyle,
  StringSelectMenuBuilder,

  // Components V2
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
  PermissionFlagsBits,
  ChannelType,
} = require("discord.js");

const {
  geral,
  produto,
  carrinhos,
  apps,
  appsuser,
  expiracao,
  infoapps,
  freeplan,
  perms,
} = require("../../../src/functions/databases.js");

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const moment = require("moment");
const { getEmoji } = require("../../../src/functions/emojis.js");
const wyvpay = require("../../../src/functions/payments/wyvpay.js");
const magnuspay = require("../../../src/functions/payments/magnuspay.js");
const { checkoutProvider } = require("../../functions/payments/routing.js");
const imapReceipts = require("../../functions/payments/imapReceipts.js");
const { withKeyLock } = require("../../functions/asyncLocks.js");
const cartFinalization = require("../../functions/payments/cartFinalization.js");
const AdmZip = require("adm-zip");
const { validateZipBuffer } = require("../../../src/functions/zipUtils.js");
const fetch = require("node-fetch");
const {
  getCamposCloudToken: getSharedCamposCloudToken,
  uploadApplication,
  updateApplication,
  startApplication,
  getApplicationStatus,
  deleteApplication,
  listApplications,
  appIdFrom,
  requestLegacyResult,
} = require("../../../src/functions/camposcloud.js");
const shardcloud = require("../../../src/functions/shardcloud.js");
const pterodactyl = require("../../../src/functions/pterodactyl.js");
const sharedPteroApps = require("../../functions/sharedPteroApps.js");
const providerCapabilities = require("../../functions/providerCapabilities.js");
const botHealth = require("../../../src/functions/botHealth.js");
const { repairSalesPanel } = require("../../functions/salesPanelRepair.js");
const { repairPythonCore } = require("../../../src/functions/pythonCoreRepair.js");
const { nodeBootstrapSource } = require("../../../src/functions/nodeBootstrapSource.js");
const secrets = require("../../../src/functions/secrets.js");
const shardcloudRuntimeRepair = require("../../../src/functions/shardcloudRuntimeRepair.js");
const { sourceZipPath } = require("../../../src/functions/canonicalSources.js");
const productHostPolicy = require("../../../src/functions/productHostPolicy.js");
const hostingPreflight = require("../../functions/hostingPreflight.js");
const hostingOrder = require("../../functions/hostingOrder.js");
const { validateDiscordBotToken } = require("../../functions/managedTokenUpdate.js");

// ================== CONFIG ==================
const _config = require("../../../databases/config.json");
// Guarda as funções de cancelamento do monitoramento automático da WyvPay por canal de carrinho
const cartWyvPayMonitors = new Map();
const cartMagnusMonitors = new Map();

const CAMPOSCLOUD_TOKEN_ENV =
  process.env.CAMPOSCLOUD_TOKEN ||
  process.env.CAMPOSCLOUD_API_TOKEN ||
  _config.camposcloud_token ||
  _config.camposcloud_api_key ||
  _config.apikey ||
  "";

// Chave PIX configurável via databases/config.json -> "pix_key"
// Suporta: CPF, CNPJ, e-mail, telefone (+5511999999999) ou chave aleatória (UUID)
const PIX_STATIC_KEY   = _config.pix_key   || process.env.PIX_KEY   || "";
function getPixKey(){
  try { return String(secrets.get("pix.key", geral.get("pix_key") || PIX_STATIC_KEY || process.env.PIX_KEY || "")).trim(); }
  catch { return String(PIX_STATIC_KEY || process.env.PIX_KEY || "").trim(); }
}
function getPixReceiverName(){
  try { return String(secrets.get("pix.name", geral.get("pix_nome") || _config.pix_nome || process.env.PIX_NOME || "RECEBEDOR")).trim() || "RECEBEDOR"; }
  catch { return String(_config.pix_nome || process.env.PIX_NOME || "RECEBEDOR"); }
}
function getPixReceiverCity(){
  try { return String(geral.get("pix_cidade") || _config.pix_cidade || process.env.PIX_CIDADE || "SAO PAULO").trim() || "SAO PAULO"; }
  catch { return String(_config.pix_cidade || process.env.PIX_CIDADE || "SAO PAULO"); }
}

// ================== COMPONENTS V2 HELPERS ==================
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
  files = [],
}) {
  const payload = {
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

  if (files?.length) payload.files = files;
  return payload;
}

function makeSimpleReply(lines, ephemeral = false, files = []) {
  return makePanel({
    description: Array.isArray(lines) ? lines.filter(Boolean).join("\n") : String(lines || ""),
    ephemeral,
    files,
  });
}

function brl(value) {
  return `R$ ${Number(value || 0).toFixed(2)}`;
}

// ================== SAFE DB HELPERS ==================
function dbExists(db) {
  return !!db && typeof db.get === "function" && typeof db.set === "function";
}

function safeDbGet(db, key, fallback = null) {
  try {
    if (!dbExists(db)) return fallback;
    const value = db.get(key);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function isHostCapacityError(error) {
  const code = String(error?.code || "").toUpperCase();
  const status = Number(error?.status || error?.statusCode || 0);
  const text = String(error?.message || error || "").toLowerCase();
  return code === "HOST_CAPACITY_EXCEEDED" ||
    status === 507 ||
    /capacidade.+(atingida|esgotada|limite)|limite.+aplica(?:ção|cao|ções|coes)|capacity.+(exceeded|full)|no capacity/.test(text);
}

function technicalHostingError(error) {
  let message = String(error?.message || error || "Erro desconhecido").trim();
  if (!message) message = "Erro desconhecido";

  // Nunca deixa tokens, senhas ou Authorization vazarem para o Discord.
  message = message
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [oculto]")
    .replace(/(password|senha|token|api[_ -]?key)\s*[:=]\s*[^\s,;]+/gi, "$1=[oculto]")
    .replace(/(?:mfa\.)?[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}/g, "[token oculto]")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (error?.code && !message.includes(String(error.code))) {
    message = `${String(error.code)}: ${message}`;
  }
  return message.slice(0, 420);
}

function hostingErrorDiagnostic(error) {
  const code = value => String(value || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 48);
  const status = value => Number.isInteger(Number(value)) && Number(value) >= 100 && Number(value) <= 599 ? Number(value) : 0;
  return {
    code: code(error?.code) || "HOST_DEPLOY_FAILED",
    status: status(error?.status || error?.statusCode),
    fileApiCode: code(error?.fileApiCode),
    fileApiStatus: status(error?.fileApiStatus),
    transportCode: code(error?.transportCode),
    provider: code(error?.provider),
  };
}

// Mensagens ao cliente são controladas; detalhes da API ficam nos logs internos.
function publicHostingError(error) {
  const code = String(error?.code || "");
  const status = Number(error?.status || error?.statusCode || 0);
  const message = String(error?.message || "");
  if (code === "HOST_PROVIDER_WAF_BLOCKED") return "O firewall da hospedagem bloqueou a conexão antes de validar a API. O responsável pela hospedagem precisa liberar o acesso desta origem no painel de segurança.";
  if (code === "HOST_CLIENT_API_DENIED") return "A API Client da hospedagem recusou o acesso aos servidores configurados. O suporte precisa corrigir a chave/permissão no painel.";
  if (code === "HOST_FILE_TRANSPORT_UNAVAILABLE") return "O servidor de arquivos da hospedagem recusou a conexão. O suporte precisa restabelecer a API de arquivos ou o SFTP.";
  if (status >= 500 || code === "HOST_PROVIDER_UNAVAILABLE" || code === "HOST_PROVIDER_TIMEOUT") return "O painel da hospedagem está indisponível ou demorou a responder. Aguarde e tente novamente.";
  if (code === "HOST_CAPACITY_EXCEEDED") return "A hospedagem está sem capacidade disponível. Avise o suporte.";
  if (code === "HOST_OCCUPIED_BY_OTHER_PROCESS") return "O servidor já executa outro processo e não confirmou o supervisor Valtrex. O suporte precisa liberar ou migrar essa instância.";
  if (code === "HOST_STARTUP_UNVERIFIED") return "A hospedagem não confirmou o comando de inicialização. Aguarde alguns segundos e tente novamente neste pedido.";
  if (code === "HOST_SUPERVISOR_NOT_RUNNING") return "O servidor está ligado, mas ainda executa apenas o arquivo de espera. O suporte precisa concluir a configuração.";
  if (code === "HOST_RAM_INSUFFICIENT") return "A memória disponível no servidor não comporta este bot. Avise o suporte.";
  if (code === "HOST_DISK_INSUFFICIENT" || code === "HOST_DISK_FULL") return "O servidor está sem espaço em disco suficiente. Avise o suporte.";
  if (code === "HOST_FILE_TRANSPORT_MISSING") return "A hospedagem não disponibilizou o envio de arquivos. O suporte precisa corrigir o acesso ao servidor.";
  if (code === "HOST_SLOT_NOT_CONFIGURED") return "Não há servidor com a linguagem necessária para este produto. Avise o suporte.";
  if (code === "SHARDCLOUD_TOKEN_MISSING") return "A hospedagem ainda não foi configurada. Avise o suporte.";
  if (status === 401 || status === 403 || /AUTH_FAILED|MCP_SCOPED_TOKEN/.test(code)) return "Não foi possível autenticar a hospedagem. O suporte precisa verificar a credencial e as permissões do servidor.";
  if (/version .+ not found|versão.*inválida/i.test(message)) return "A versão de execução do projeto não foi aceita. Avise o suporte.";
  if (code === "DISCORD_READY_TIMEOUT") return "O processo iniciou, mas o bot não confirmou conexão com o Discord a tempo. Avise o suporte.";
  if (/PROVISION_TIMEOUT|STATUS_TIMEOUT|ETIMEDOUT|ECONNABORTED/.test(code)) return "A hospedagem não confirmou a inicialização a tempo. Avise o suporte.";
  if (/token.*recusado pelo Discord|invalid token|improper token/i.test(message)) return "O token do bot foi recusado pelo Discord. Confira o token informado.";
  if (/disallowed intents|privileged intents|Discord recusou as intents/i.test(message)) return "Ative as intents exigidas pelo bot no Discord Developer Portal.";
  if (/cannot find module|no module named|dependência necessária/i.test(message)) return "Falta uma dependência necessária para iniciar o bot. Avise o suporte.";
  if (status === 429) return "A hospedagem está recebendo muitas solicitações. Aguarde e tente novamente.";
  return "Não foi possível iniciar a aplicação. Informe o código abaixo ao suporte para verificar os logs.";
}

function sanitizeForWio(value, seen = new WeakSet()) {
  if (value === undefined) return null;
  if (value === null) return null;

  const t = typeof value;

  if (t === "string") return value;
  if (t === "boolean") return value;

  if (t === "number") {
    if (Number.isNaN(value) || !Number.isFinite(value)) return 0;
    return value;
  }

  if (t === "bigint") return value.toString();
  if (t === "function" || t === "symbol") return null;

  if (Buffer.isBuffer(value)) {
    return value.toString("base64");
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeForWio(item, seen))
      .filter((item) => item !== undefined);
  }

  if (t === "object") {
    if (seen.has(value)) return null;
    seen.add(value);

    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const cleaned = sanitizeForWio(v, seen);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }

  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

function safeDbSet(db, key, value) {
  if (!dbExists(db)) {
    console.error(`[DB] Banco de dados inválido ao tentar salvar a chave "${key}".`);
    return null;
  }

  const sanitized = sanitizeForWio(value);

  // A lib wio.db lança erro ao receber "", null ou undefined como valor.
  // Sem este tratamento, esse erro sobe sem ser capturado e interrompe
  // TODAS as gravações seguintes dentro do mesmo bloco (por exemplo, isso
  // fazia o restante dos campos de Expiracao.json nunca serem salvos
  // quando algum valor anterior chegava vazio/nulo).
  if (sanitized === null || sanitized === "") {
    console.warn(`[DB] Valor vazio/nulo ignorado ao salvar a chave "${key}".`);
    return null;
  }

  try {
    return db.set(key, sanitized);
  } catch (err) {
    console.error(`[DB] Falha ao salvar a chave "${key}":`, err?.message || err);
    return null;
  }
}

function safeDbDelete(db, key) {
  try {
    if (!db || typeof db.delete !== "function") return;
    db.delete(key);
  } catch {}
}

// ================== CARRINHO (TÓPICOS) HELPERS ==================

// Verifica se o usuário já possui um carrinho (tópico) aberto e retorna o canal, se existir.
async function findOpenCartThread(interaction) {
  const all = carrinhos.all?.() || [];

  for (const entry of all) {
    const data = entry?.data || {};
    if (data.buyerId !== interaction.user.id) continue;

    const threadId = entry.id || entry.ID;
    if (!threadId) continue;

    const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);

    if (!thread) {
      // Tópico não existe mais (excluído) — limpa o registro órfão.
      safeDbDelete(carrinhos, threadId);
      continue;
    }

    if (thread.archived) {
      safeDbDelete(carrinhos, threadId);
      continue;
    }

    return thread;
  }

  return null;
}

// Remove carrinhos antigos no boot. O banco JSON é persistente entre restarts,
// então apenas reiniciar o processo não libera o carrinho para uma nova compra.
// A limpeza sempre apaga o registro local, mesmo quando o tópico já sumiu ou
// a API do Discord não permite excluí-lo, para que o bloqueio não permaneça.
async function cleanupCartsOnStartup(client) {
  const all = carrinhos.all?.() || [];
  let cleaned = 0;
  let failed = 0;

  for (const entry of all) {
    const threadId = String(entry?.id || entry?.ID || "").trim();
    if (!threadId) continue;
    // Pedidos/cobranças pendentes sobrevivem ao reinício do manager.
    const saved = carrinhos.get(threadId) || {};
    if (saved.transactionId || String(saved.status || "").startsWith("approved")) continue;


    try {
      const channel = await client.channels.fetch(threadId).catch(() => null);
      if (channel && typeof channel.delete === "function") {
        await channel.delete("Limpeza automática de carrinho no reinício do bot").catch((error) => {
          failed += 1;
          console.warn(`[CARRINHO][BOOT] Não foi possível apagar ${threadId}:`, error?.message || error);
        });
      }
    } finally {
      safeDbDelete(carrinhos, threadId);
      cleaned += 1;
    }
  }

  console.log(`[CARRINHO][BOOT] ${cleaned} registro(s) limpo(s); ${failed} tópico(s) não puderam ser apagados no Discord.`);
  return { cleaned, failed };
}

// Reúne os IDs que devem ter acesso automático a todo carrinho: cargo staff + pessoas com permissões (Perms.json) + dono.
async function getStaffAndPermsUserIds(guild) {
  const ids = new Set();

  const ownerId = safeDbGet(geral, "owner", null);
  if (ownerId) ids.add(String(ownerId));

  for (const entry of (perms.all?.() || [])) {
    const uid = entry?.id ?? entry?.ID ?? entry?.data;
    if (uid) ids.add(String(uid));
  }

  const staffRoleId = safeDbGet(geral, "cargo_staff", null);
  if (staffRoleId) {
    try {
      const role = await guild.roles.fetch(staffRoleId).catch(() => null);
      if (role) {
        // Garante que o cache de membros esteja populado para pegar todo mundo com o cargo.
        await guild.members.fetch().catch(() => {});
        for (const [memberId] of role.members) {
          ids.add(String(memberId));
        }
      }
    } catch (err) {
      console.error("[CARRINHO] Erro ao buscar membros do cargo staff:", err?.message || err);
    }
  }

  return ids;
}

// Adiciona um conjunto de usuários a um tópico (thread) de carrinho, ignorando falhas individuais.
async function addUsersToCartThread(thread, userIds) {
  for (const userId of userIds) {
    if (!userId) continue;
    await thread.members.add(userId).catch(() => {});
  }
}

function addUserApp(userId, appId) {
  const current = safeDbGet(appsuser, userId, []);
  const arr = Array.isArray(current) ? [...current] : [];
  const appIdStr = String(appId || "");
  if (appIdStr && !arr.includes(appIdStr)) arr.push(appIdStr);
  safeDbSet(appsuser, userId, arr);
}

// ================== PLANOS ==================
function getProductPlans(productId) {
  const valorDiario = Number(safeDbGet(produto, `${productId}.diario`, 1.20));
  const valorMensal = Number(
    safeDbGet(produto, `${productId}.mensal`, safeDbGet(produto, `${productId}.valor`, 5.50))
  );
  const valorTrimensal = Number(safeDbGet(produto, `${productId}.trimensal`, 20.50));
  const valorAnual = Number(safeDbGet(produto, `${productId}.anual`, 69.90));

  const plans = {
    diario: {
      key: "diario",
      label: "Diário",
      short: "1 dia",
      days: 1,
      price: Number(valorDiario.toFixed(2)),
    },
    mensal: {
      key: "mensal",
      label: "Mensal",
      short: "30 dias",
      days: 30,
      price: Number(valorMensal.toFixed(2)),
    },
    trimensal: {
      key: "trimensal",
      label: "Trimensal",
      short: "90 dias",
      days: 90,
      price: Number(valorTrimensal.toFixed(2)),
    },
    anual: {
      key: "anual",
      label: "Anual",
      short: "365 dias",
      days: 365,
      price: Number(valorAnual.toFixed(2)),
    },
  };

  // Incluir planos personalizados salvos via /editarproduto
  const planosExtras = safeDbGet(produto, `${productId}.planosExtras`, []);
  if (Array.isArray(planosExtras)) {
    planosExtras.forEach((plano, index) => {
      if (!plano || !plano.nome || !plano.dias || plano.valor == null) return;
      const key = `extra_${index}`;
      plans[key] = {
        key,
        label: String(plano.nome).slice(0, 80),
        short: `${plano.dias} dia(s)`,
        days: Number(plano.dias),
        price: Number(Number(plano.valor).toFixed(2)),
      };
    });
  }

  return Object.fromEntries(Object.entries(plans).filter(([, plan]) =>
    Number.isFinite(plan.price) && plan.price > 0 && Number.isFinite(plan.days) && plan.days > 0
  ));
}

function getSelectedPlan(channelId, productId) {
  const plans = getProductPlans(productId);
  const selectedKey = safeDbGet(carrinhos, `${channelId}.selectedPlan`, "mensal");
  return plans[selectedKey] || plans.mensal || Object.values(plans)[0] || { key: "none", label: "Plano indisponível", short: "", price: 0 };
}

function getPlanSelectMenu(channelId, productId, selectedKey = "mensal") {
  const plans = getProductPlans(productId);

  const allOptions = Object.values(plans)
    .map((p) => ({
      label: `${p.label} • ${p.short}`.slice(0, 100),
      description: `Valor: ${brl(p.price)}`,
      value: p.key,
      emoji: `${getEmoji("dollar") || "💳"}`,
      default: selectedKey === p.key,
    }))
    .sort((a, b) => {
      const priceA = plans[a.value]?.price ?? 0;
      const priceB = plans[b.value]?.price ?? 0;
      return priceA - priceB;
    })
    .slice(0, 25);

  const defaultPlan = plans[selectedKey] || plans.mensal || Object.values(plans)[0];

  return new StringSelectMenuBuilder()
    .setCustomId(`${channelId}_${productId}_selectplano`)
    .setPlaceholder(`Selecionar plano (${defaultPlan?.short || "30 dias"})`)
    .setDisabled(allOptions.length === 0)
    .addOptions(allOptions.length ? allOptions : [{ label: "Nenhum plano disponível", value: "none" }]);
}

function buildCartPanel({ guild, user, productId, channelId, extraMemberIds = [] }) {
  const infoProduto = safeDbGet(produto, productId, {}) || {};
  const selectedPlan = getSelectedPlan(channelId, productId);

  const infoRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("produto_info")
      .setLabel(String(infoProduto.titulo || "Produto").slice(0, 80))
      .setEmoji(`${getEmoji("banco") || "🏦"}`)
      .setDisabled(true)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("plano_info")
      .setLabel(selectedPlan.label)
      .setEmoji(`${getEmoji("config2") || "⚙️"}`)
      .setDisabled(true)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("valor_info")
      .setLabel(brl(selectedPlan.price))
      .setEmoji(`${getEmoji("carteira") || "💼"}`)
      .setDisabled(true)
      .setStyle(ButtonStyle.Secondary)
  );

  const selectRow = new ActionRowBuilder().addComponents(
    getPlanSelectMenu(channelId, productId, selectedPlan.key)
  );

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${channelId}_${productId}_finalizarpedido`)
      .setLabel("Realizar Compra")
      .setEmoji(`${getEmoji("arrow") || "➡️"}`)
      .setStyle(ButtonStyle.Secondary),
    //new ButtonBuilder()
      //.setCustomId(`${channelId}_${productId}_free`)
      //.setLabel("Teste grátis 15 horas")
      //.setEmoji("<:dev:1470278479638560874>")
      //.setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${channelId}_cancelar`)
      .setEmoji(`${getEmoji("negative") || "❌"}`)
      .setStyle(ButtonStyle.Secondary)
  );

  // Menções silenciosas para puxar comprador/staff/perms para o tópico sem
  // usar thread.members.add() (que gera a mensagem de sistema "X adicionou Y
  // ao tópico"). Mencionar o usuário é suficiente para adicioná-lo ao tópico.
  // A embed em si menciona apenas o comprador; staff/perms são mencionados
  // em um texto oculto (spoiler) acima da embed, apenas para adicioná-los
  // ao tópico sem poluir a saudação.
  const panel = makePanel({
    title: "Central de Compra",
    description: `Olá, <@${user.id}>\n\nEscolha abaixo o plano desejado para continuar com sua compra.`,
    sections: [
      [
        `**${getEmoji("bank") || "🏦"} Resumo do pedido**`,
        `**${getEmoji("cardbox") || "📦"} Produto:** ${infoProduto.titulo || "—"}`,
        `**${getEmoji("robot") || "🤖"} Plano selecionado:** ${selectedPlan.label} (${selectedPlan.short})`,
        `**${getEmoji("dollar") || "💳"} Valor total:** ${brl(selectedPlan.price)}`,
      ].join("\n"),
    ],
    rows: [infoRow, selectRow, actionRow],
    footer: "-# Selecione o plano antes de prosseguir com o pagamento",
  });

  if (extraMemberIds.length > 0) {
    const staffMentionText = new TextDisplayBuilder().setContent(
      `||${extraMemberIds.map(id => `<@${id}>`).join(" ")}||`
    );
    panel.components = [staffMentionText, ...panel.components];
  }

  return panel;
}

// ================== PIX MANUAL ==================
function pixField(id, value) {
  const v = String(value || "");
  return `${String(id)}${String(v.length).padStart(2, "0")}${v}`;
}

function crc16ccitt(payload) {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function buildPixPayload({ key, amount, description = "Pagamento", txid = "PEDIDO" }) {
  const merchantName = String(getPixReceiverName() || "RECEBEDOR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .slice(0, 25);

  const merchantCity = String(getPixReceiverCity() || "SAO PAULO")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .slice(0, 15);

  const cleanTxid = String(txid || "PEDIDO")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 25) || "PEDIDO";

  const gui = pixField("00", "br.gov.bcb.pix");
  const keyField = pixField("01", String(key || "").trim());
  const desc = String(description || "").trim().slice(0, 72);

  const merchantAccountInfo = desc
    ? pixField("26", gui + keyField + pixField("02", desc))
    : pixField("26", gui + keyField);

  // Campo 54: valor obrigatório para pagamento fixo
  const amountField = Number(amount || 0) > 0
    ? pixField("54", Number(amount || 0).toFixed(2))
    : "";

  const additionalData = pixField("62", pixField("05", cleanTxid));

  // Campo 01 = "11" → valor NÃO pode ser alterado pelo pagador (correto para vendas)
  // Campo 01 = "12" → pagador pode alterar o valor (causa rejeição em alguns bancos)
  const payloadSemCRC =
    pixField("00", "01") +
    pixField("01", "11") +
    merchantAccountInfo +
    pixField("52", "0000") +
    pixField("53", "986") +
    amountField +
    pixField("58", "BR") +
    pixField("59", merchantName) +
    pixField("60", merchantCity) +
    additionalData +
    "6304";

  const crc = crc16ccitt(payloadSemCRC);
  return payloadSemCRC + crc;
}

const { generateQrCodeBuffer } = require("../../functions/qrcode.js");

async function generateQrPngBuffer(text) {
  return generateQrCodeBuffer(text);
}

function getManualPixData({ amount, productTitle, userId }) {
  const txid = `PED${Date.now()}${String(userId).slice(-4)}`.slice(0, 25);
  const key = getPixKey();
  const payload = buildPixPayload({
    key,
    amount: Number(amount || 0),
    description: String(productTitle || "Pagamento").slice(0, 30),
    txid,
  });

  return {
    txid,
    copiaECola: payload,
    key,
    amount: Number(amount || 0),
  };
}

// ================== ZIP HELPERS ==================
function getZipTextEntry(zip, entryName) {
  const entry = zip.getEntry(entryName);
  if (!entry || entry.isDirectory) return null;

  try {
    return entry.getData().toString("utf8");
  } catch {
    return null;
  }
}

function hasZipEntry(zip, entryName) {
  return !!zip.getEntries().find(
    (e) =>
      !e.isDirectory &&
      String(e.entryName || "").replace(/\\/g, "/").toLowerCase() === entryName.toLowerCase()
  );
}

function validateNodeProject(zip, resolvedEntrypoint) {
  const packageJsonText = getZipTextEntry(zip, "package.json");
  if (!packageJsonText) {
    return { ok: false, message: "Projeto JavaScript sem package.json válido." };
  }

  let pkg;
  try {
    pkg = JSON.parse(packageJsonText);
  } catch {
    return { ok: false, message: "package.json inválido ou corrompido." };
  }

  if (!pkg || typeof pkg !== "object") {
    return { ok: false, message: "package.json inválido." };
  }

  const deps = {
    ...(pkg.dependencies || {}),
    ...(pkg.devDependencies || {}),
    ...(pkg.optionalDependencies || {}),
  };

  for (const [name, version] of Object.entries(deps)) {
    if (version == null || String(version).trim() === "") {
      return { ok: false, message: `Dependência inválida no package.json: ${name}` };
    }
  }

  const hasEntrypoint = hasZipEntry(zip, resolvedEntrypoint);
  if (!hasEntrypoint) {
    return { ok: false, message: `Arquivo principal não encontrado no ZIP: ${resolvedEntrypoint}` };
  }

  return { ok: true, pkg };
}

async function getRequirementsContentFromZip(zip, zipFilePath) {
  // adm-zip corrompe descritores após writeZip — usa jszip para leitura confiável
  try {
    const JSZip = require("jszip");
    const fs = require("fs");
    const data = fs.readFileSync(zipFilePath);
    const jzip = await JSZip.loadAsync(data);
    const reqEntry = Object.values(jzip.files).find((f) => {
      const name = f.name.replace(/\\/g, "/").toLowerCase();
      return !f.dir && (name === "requirements.txt" || name.endsWith("/requirements.txt"));
    });
    if (reqEntry) {
      const content = await reqEntry.async("string");
      if (content && content.trim()) return content.replace(/\r\n/g, "\n");
    }
  } catch {}

  // Fallback: adm-zip (funciona se writeZip não foi chamado)
  const candidates = zip.getEntries().filter((e) => {
    if (e.isDirectory) return false;
    const name = String(e.entryName || "").replace(/\\/g, "/").toLowerCase();
    return name === "requirements.txt" || name.endsWith("/requirements.txt");
  });
  for (const entry of candidates) {
    try {
      const buffer = zip.readFile(entry.entryName);
      if (!buffer) continue;
      const content = buffer.toString("utf8");
      if (content && content.trim()) return content.replace(/\r\n/g, "\n");
    } catch {}
  }

  return null;
}

function isValidSnowflake(value) {
  return /^\d{17,20}$/.test(String(value || "").trim());
}

function validateHostedAppName(value) {
  const name = String(value || "").trim();
  if (name.length < 2) {
    return { ok: false, message: "O nome da aplicação precisa ter pelo menos 2 caracteres." };
  }
  if (name.length > 32) {
    return { ok: false, message: "O nome do bot deve ter no máximo 32 caracteres, limite do Discord." };
  }
  return { ok: true, value: name };
}

function findExistingEntrypoints(zip) {
  return zip
    .getEntries()
    .filter((e) => !e.isDirectory)
    .map((e) => String(e.entryName || "").replace(/\\/g, "/"));
}

function detectProjectLanguage(zip, productId) {
  const entries = zip
    .getEntries()
    .filter((e) => !e.isDirectory)
    .map((e) => String(e.entryName || "").replace(/\\/g, "/").toLowerCase());

  const configuredMain = String(
    safeDbGet(produto, `${productId}.main`, "") ||
    safeDbGet(produto, `${productId}.arquivoPrincipal`, "") ||
    ""
  ).toLowerCase();

  if (configuredMain.endsWith(".py")) return "python";
  if (configuredMain.endsWith(".js")) return "javascript";

  // Se tiver package.json ou index.js, é JavaScript (prioridade máxima)
  const hasPackageJson = entries.some((n) => n === "package.json" || n.endsWith("/package.json"));
  const hasIndexJs = entries.some((n) => n === "index.js" || n.endsWith("/index.js"));
  if (hasPackageJson || hasIndexJs) return "javascript";

  if (entries.some((n) => n === "requirements.txt" || n.endsWith("/requirements.txt"))) {
    return "python";
  }

  const pyFiles = entries.filter((n) => n.endsWith(".py"));
  const jsFiles = entries.filter((n) => n.endsWith(".js"));

  if (jsFiles.length && !pyFiles.length) return "javascript";
  if (pyFiles.length && !jsFiles.length) return "python";
  if (jsFiles.length >= pyFiles.length) return "javascript";
  return "javascript";
}

function resolveEntrypointForZip(zip, productId, language) {
  const configured = String(
    safeDbGet(produto, `${productId}.main`, "") ||
    safeDbGet(produto, `${productId}.arquivoPrincipal`, "") ||
    ""
  ).trim();

  const entries = findExistingEntrypoints(zip);
  const lowerEntries = entries.map((e) => e.toLowerCase());

  if (configured && lowerEntries.includes(configured.toLowerCase())) {
    return configured;
  }

  const candidates =
    String(language).toLowerCase() === "python"
      ? ["main.py", "bot.py", "app.py", "run.py"]
      : ["index.js", "server.js", "main.js", "app.js"];

  for (const candidate of candidates) {
    const idx = lowerEntries.indexOf(candidate.toLowerCase());
    if (idx !== -1) return entries[idx];
  }

  return configured || (String(language).toLowerCase() === "python" ? "main.py" : "index.js");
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

function isLikelyDiscordBotToken(token) {
  const raw = String(token || "").trim();
  return /^[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{6,}\.[A-Za-z0-9_\-]{20,}$/.test(raw);
}

async function verifyDiscordBotIdentity(token) {
  // Usa a mesma validação de troca de token. Um timeout/429/502 precisa
  // impedir o upload: aceitar token não confirmado gerava bot com login 401.
  return validateDiscordBotToken(String(token || "").trim());
}

async function applyInitialDiscordName(token, currentName, desiredName) {
  if (currentName === desiredName) return { applied: true };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch("https://discord.com/api/v10/users/@me", {
      method: "PATCH",
      headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ username: desiredName }),
      signal: controller.signal,
    });
    if (!response.ok) return { applied: false, status: response.status };
    return { applied: true };
  } catch {
    return { applied: false, status: "rede" };
  } finally {
    clearTimeout(timer);
  }
}

// ================== HELPERS ==================
// Evita editar a mesma mensagem a cada microetapa. Isso reduz bastante a
// latência e os rate-limits do Discord durante a criação do bot.
const progressEditState = new WeakMap();
async function addProgressLine(interaction, linesArray, line, force = false) {
  linesArray.push(line);
  const now = Date.now();
  const last = Number(progressEditState.get(interaction) || 0);
  const isError = String(line || "").includes("❌");
  if (!force && !isError && now - last < 850) return;
  progressEditState.set(interaction, now);
  try {
    await interaction.editReply(
      makePanel({
        title: isError ? "Hospedagem • atenção" : "Hospedagem • preparando o bot",
        description: isError ? String(line || "Falha na hospedagem") : `**Etapa atual**\n${line}`,
        sections: linesArray.length > 1 ? [
          `**Etapas concluídas**\n${linesArray.slice(0, -1).filter(item => !String(item).includes("❌")).slice(-4).map(item => `✓ ${item}`).join("\n")}`,
        ] : [],
        footer: isError ? "-# A aplicação ainda não foi confirmada online" : "-# A confirmação do Discord será verificada após iniciar o processo",
      })
    );
  } catch (e) {
    console.error("Erro editReply progress:", e?.message || e);
  }
}

function paidCartForOrder(interaction, productId) {
  const channelId = String(interaction?.channel?.id || "");
  const cart = channelId ? safeDbGet(carrinhos, channelId, null) : null;
  return cart && String(cart.buyerId || "") === String(interaction?.user?.id || "") &&
    String(cart.productId || "") === String(productId || "") &&
    cartFinalization.isApproved(cart) && !cart.hostedAppId && cart.hostingState !== "deployed" ? cart : null;
}

function paidCartForSetup(interaction, productId) {
  const cart = paidCartForOrder(interaction, productId);
  return hostingOrder.validatePaidSetup(cart, interaction?.user?.id, productId).ok ? cart : null;
}

async function showHostingFailure(interaction, error, ref, { isFree = false, productId = "" } = {}) {
  const detail = publicHostingError(error);
  const cart = isFree ? null : paidCartForOrder(interaction, productId);
  const retrySafe = error?.noRemoteWrite === true && cart?.hostingState !== "deploying";
  if (cart) {
    safeDbSet(carrinhos, interaction.channel.id, hostingOrder.afterHostingFailure(cart, error));
  }
  const retryableTrial = isFree && retrySafe;
  const nextStep = cart
    ? retrySafe
      ? "**Seu pagamento aprovado continua registrado.** Após a hospedagem voltar, reenvie os dados neste mesmo pedido sem nova cobrança."
      : "**Seu pagamento aprovado continua registrado.** A tentativa pode ter enviado arquivos ao servidor. Informe o código ao suporte para verificar a aplicação antes de um novo envio."
    : retryableTrial
      ? "Nenhuma aplicação foi enviada ao servidor. Volte ao painel de teste para tentar novamente após a hospedagem responder."
      : isFree
        ? "O suporte precisa conferir a tentativa antes de liberar outro teste."
        : "O suporte precisa conferir este pedido antes de outra tentativa.";
  const rows = cart && retrySafe ? [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${interaction.user.id}_${productId}_enviarbuteco`)
      .setLabel(["HOST_CLIENT_API_DENIED", "HOST_PROVIDER_WAF_BLOCKED"].includes(error?.code) ? "Reenviar após correção" : "Tentar hospedagem novamente")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary)
  )] : [];
  await interaction.editReply(makePanel({
    title: isFree ? "Teste • hospedagem pendente" : "Aplicação • hospedagem pendente",
    description: detail,
    sections: [nextStep, `**Código para suporte:** \`${ref}\``],
    rows,
    footer: "-# O bot só será mostrado como online após confirmação da conexão ao Discord",
  })).catch(() => {});
}

async function safeDeferUpdate(btn) {
  try {
    if (!btn.deferred && !btn.replied && btn.deferUpdate) {
      await btn.deferUpdate().catch(() => {});
    }
  } catch {}
}

async function getOrCreateLogChannel(guild) {
  try {
    let logId = safeDbGet(geral, "logsvendas", "");
    if (logId) {
      const ch = guild.channels.cache.get(logId);
      if (ch) return ch;
    }

    let chByName = guild.channels.cache.find((c) => c.name === "logs-vendas");
    if (chByName) {
      safeDbSet(geral, "logsvendas", chByName.id);
      return chByName;
    }

    const created = await guild.channels.create({
      name: "logs-vendas",
      type: 0,
      permissionOverwrites: [{ id: guild.id, deny: ["SendMessages"] }],
    }).catch(() => null);

    if (created) {
      safeDbSet(geral, "logsvendas", created.id);
      return created;
    }
  } catch (err) {
    console.log("Erro ao garantir canal de logs:", err.message || err);
  }

  return null;
}

// Busca (sem criar) um canal de log configurado no /panel a partir de uma
// chave do banco "geral" (ex.: "log_carrinho_id", "log_app_criada_id", etc).
// Retorna null silenciosamente se não estiver configurado ou não for encontrado.
async function getConfiguredLogChannel(guild, dbKey) {
  try {
    const chId = safeDbGet(geral, dbKey, "");
    if (!chId || !guild) return null;

    let ch = guild.channels.cache.get(chId);
    if (!ch) {
      ch = await guild.channels.fetch(chId).catch(() => null);
    }
    return ch || null;
  } catch (err) {
    console.error(`[LOG ${dbKey}]`, err?.message || err);
    return null;
  }
}

// Envia um payload (makePanel) para o canal configurado em "dbKey", se existir.
async function sendConfiguredLog(guild, dbKey, payload) {
  try {
    const ch = await getConfiguredLogChannel(guild, dbKey);
    if (!ch) return null;
    return await ch.send(payload).catch(() => null);
  } catch (err) {
    console.error(`[LOG ${dbKey}]`, err?.message || err);
    return null;
  }
}

// ================== CAMPOSCLOUD ==================
function getCamposCloudHostingToken() {
  return String(
    getSharedCamposCloudToken() ||
    safeDbGet(geral, "camposcloud_token", "") ||
    safeDbGet(geral, "camposcloud_api_key", "") ||
    safeDbGet(geral, "apikey", "") ||
    CAMPOSCLOUD_TOKEN_ENV ||
    ""
  ).trim();
}

function hasCamposCloudConfigured() {
  return getCamposCloudHostingToken().length > 0;
}

function getCamposCloudMemory(productId) {
  const explicit = safeDbGet(produto, `${productId}.memory`, null) ?? safeDbGet(produto, `${productId}.ram`, null);
  let raw = explicit;
  if (raw == null) {
    const main = String(safeDbGet(produto, `${productId}.main`, "") || "").toLowerCase();
    raw = main.endsWith(".py") ? safeDbGet(geral, "infra_ram_python", 350) : safeDbGet(geral, "infra_ram_node", 350);
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 256) return 256;
  return Math.floor(parsed);
}

function getCamposCloudCpu(productId) {
  const raw =
    safeDbGet(produto, `${productId}.vcpu`, null) ??
    safeDbGet(produto, `${productId}.cpu`, null) ??
    1;

  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.floor(parsed);
}

async function camposcloudRequest(url, options = {}) {
  const token = getCamposCloudHostingToken();
  if (!token) {
    throw new Error('Token da CamposCloud não configurado. Salve em CAMPOSCLOUD_TOKEN ou databases/config.json -> "camposcloud_token".');
  }

  const result = await requestLegacyResult(url, {
    ...options,
    token,
  });
  if (!result.ok) {
    throw new Error(result.body?.message || result.body?.error || `CamposCloud HTTP ${result.status}`);
  }
  return result.body;
}

async function getAllCamposCloudApps() {
  return listApplications({ token: getCamposCloudHostingToken() });
}

async function createCamposCloudApplication({ zipPath, uploadName, appName, mainFile, memoryMB, runtimeEnvironment }) {
  if (!fs.existsSync(zipPath)) {
    throw new Error("Arquivo ZIP temporário não encontrado para envio.");
  }

  const fileBuffer = fs.readFileSync(zipPath);
  const fileName = String(uploadName || path.basename(zipPath));
  if (!fileBuffer || !fileBuffer.length) throw new Error("O arquivo ZIP está vazio.");

  return uploadApplication({
    fileBuffer,
    fileName,
    appName: appName || "Aplicacao",
    mainFile: mainFile || "index.js",
    memoryMB: memoryMB || 256,
    runtimeEnvironment: runtimeEnvironment || "nodejs",
    autoRestartEnabled: true,
    token: getCamposCloudHostingToken(),
  });
}

async function updateCamposCloudResources(appId, { name, ram, runtimeEnvironment = "nodejs" }) {
  return updateApplication(appId, {
    appName: name,
    memoryMB: ram,
    runtimeEnvironment,
    autoRestartEnabled: true,
  }, { token: getCamposCloudHostingToken() });
}

async function waitCamposCloudRunning(appId, timeoutMs = 15000) {
  const started = Date.now();
  let last = "unknown";
  let stable = 0;
  while (Date.now() - started < timeoutMs) {
    try {
      const status = await getApplicationStatus(appId, { token: getCamposCloudHostingToken() });
      last = String(status?.status || status?.state || "unknown").toLowerCase();
      const running = status?.online === true || ["running", "online", "active", "up", "started"].includes(last);
      stable = running ? stable + 1 : 0;
      if (stable >= 3) return true;
    } catch {
      stable = 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`O processo não permaneceu online após iniciar (estado: ${last}).`);
}

async function waitShardCloudRunning(appId, token, timeoutMs = 15000) {
  const started = Date.now();
  let last = "unknown";
  let stable = 0;
  while (Date.now() - started < timeoutMs) {
    try {
      const status = await shardcloud.getStatus(appId, { token });
      last = String(status?.status || status?.state || status?.current_state || "unknown").toLowerCase();
      const running = ["running", "online", "active", "up", "started", "run"].includes(last);
      stable = running ? stable + 1 : 0;
      if (stable >= 3) return true;
    } catch {
      stable = 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`O processo não permaneceu online após iniciar (estado: ${last}).`);
}

async function startCamposCloudApplication(appId) {
  try {
    const result = await startApplication(appId, { token: getCamposCloudHostingToken() });
    await waitCamposCloudRunning(appId);
    return result;
  } catch (error) {
    const message = String(error?.body?.message || error?.message || "").toLowerCase();
    const alreadyOnline = error?.status === 409 && (
      message.includes("já está ligada") ||
      message.includes("ja esta ligada") ||
      message.includes("já está ligado") ||
      message.includes("ja esta ligado") ||
      message.includes("already running") ||
      message.includes("already online")
    );

    if (alreadyOnline) {
      console.warn(`[CAMPOSCLOUD][START] ${appId} já estava ligada; verificando o processo.`);
      await waitCamposCloudRunning(appId);
      return { status: "ok", alreadyOnline: true };
    }

    throw error;
  }
}

function extractCamposCloudAppId(result) {
  return appIdFrom(result);
}
function updateConfigJsonIfExists(zip, token, ownerId, serverId, botClientId) {
  const candidates = zip.getEntries().filter((entry) => {
    if (entry.isDirectory) return false;
    const name = String(entry.entryName || "").replace(/\\/g, "/").toLowerCase();
    return name === "config.json" || name.endsWith("/config.json");
  });

  if (!candidates.length) return [];

  const changed = [];

  for (const entry of candidates) {
    try {
      const raw = entry.getData().toString("utf8");
      const json = JSON.parse(raw);

      if (!json || typeof json !== "object") continue;

      // Token do bot
      if ("botToken" in json) json.botToken = String(token || "");
      if ("token" in json) json.token = String(token || "");

      // ID do bot
      if ("botID" in json) json.botID = String(botClientId || "");
      if ("botId" in json) json.botId = String(botClientId || "");
      if ("clientId" in json) json.clientId = String(botClientId || "");

      // Owner / dono
      if ("owner" in json) json.owner = String(ownerId || "");
      if ("ownerId" in json) json.ownerId = String(ownerId || "");
      if ("owner_id" in json) json.owner_id = String(ownerId || "");
      if ("cliente" in json) json.cliente = String(ownerId || "");
      if ("dono" in json) json.dono = String(ownerId || "");

      // Servidor
      if ("server" in json) json.server = String(serverId || "");
      if ("serverId" in json) json.serverId = String(serverId || "");
      if ("guildId" in json) json.guildId = String(serverId || "");
      if ("guild" in json) json.guild = String(serverId || "");

      // Objeto bot: { token, owner, id, server } — padrão do vendas
      if (json.bot && typeof json.bot === "object") {
        if ("token" in json.bot) json.bot.token = String(token || "");
        if ("owner" in json.bot) json.bot.owner = String(ownerId || "");
        if ("id" in json.bot) json.bot.id = String(botClientId || "");
        if ("server" in json.bot) json.bot.server = String(serverId || "");
        if ("serverId" in json.bot) json.bot.serverId = String(serverId || "");
        if ("guildId" in json.bot) json.bot.guildId = String(serverId || "");
      }

      zip.updateFile(entry.entryName, Buffer.from(JSON.stringify(json, null, 2), "utf8"));
      changed.push(entry.entryName);
    } catch {}
  }

  return changed;
}

function updateTokenJsonIfExists(zip, token, ownerId) {
  const candidates = zip.getEntries().filter((entry) => {
    if (entry.isDirectory) return false;
    const name = String(entry.entryName || "").replace(/\\/g, "/").toLowerCase();
    return name === "token.json" || name.endsWith("/token.json");
  });

  if (!candidates.length) return [];

  const changed = [];

  for (const entry of candidates) {
    try {
      const raw = entry.getData().toString("utf8");
      const json = JSON.parse(raw);

      if (!json || typeof json !== "object") continue;

      // Update token field
      if (Object.prototype.hasOwnProperty.call(json, "token")) {
        json.token = String(token || "");
      }

      // Update owner-related fields
      if (Object.prototype.hasOwnProperty.call(json, "owner")) {
        json.owner = String(ownerId || "");
      }
      if (Object.prototype.hasOwnProperty.call(json, "ownerId")) {
        json.ownerId = String(ownerId || "");
      }
      if (Object.prototype.hasOwnProperty.call(json, "cliente")) {
        json.cliente = String(ownerId || "");
      }
      if (Object.prototype.hasOwnProperty.call(json, "dono")) {
        json.dono = String(ownerId || "");
      }

      zip.updateFile(entry.entryName, Buffer.from(JSON.stringify(json, null, 2), "utf8"));
      changed.push(entry.entryName);
    } catch {}
  }

  return changed;
}

function updateInlineTokenFields(zip, token, ownerId) {
  const candidates = zip.getEntries().filter((entry) => {
    if (entry.isDirectory) return false;

    const name = String(entry.entryName || "").replace(/\\/g, "/").toLowerCase();

    return (
      name.endsWith(".js") ||
      name.endsWith(".py") ||
      name.endsWith(".json") ||
      name.endsWith(".env") ||
      name.endsWith(".txt")
    );
  });

  const changed = [];

  for (const entry of candidates) {
    try {
      const raw = entry.getData().toString("utf8");
      let text = raw;

      // token = "value" (apenas atribuicoes de variavel, nao labels de texto)
      text = text.replace(
        /^([ \t]*(?:(?:const|let|var)\s+)?token\s*=\s*)(["'`])([^"'`\r\n]*)\2/gim,
        (_, prefix, quote, val) => prefix + quote + String(token || "") + quote
      );

      // owner / ownerId / cliente / dono
      text = text.replace(
        /(\bowner\b\s*[:=]\s*["\'\`])([^"\'\`\r\n]*)(["\'\`])/gi,
        `$1${String(ownerId || "")}$3`
      );
      text = text.replace(
        /(\bownerId\b\s*[:=]\s*["\'\`])([^"\'\`\r\n]*)(["\'\`])/gi,
        `$1${String(ownerId || "")}$3`
      );
      text = text.replace(
        /(\bcliente\b\s*[:=]\s*["\'\`])([^"\'\`\r\n]*)(["\'\`])/gi,
        `$1${String(ownerId || "")}$3`
      );
      text = text.replace(
        /(\bdono\b\s*[:=]\s*["\'\`])([^"\'\`\r\n]*)(["\'\`])/gi,
        `$1${String(ownerId || "")}$3`
      );

      // TOKEN = valor (estilo .env) — sem aspas, ex: TOKEN=valor
      text = text.replace(
        /^(\s*TOKEN\s*=\s*)(?!["'`])(.*)$/gm,
        `$1${String(token || "")}`
      );
      text = text.replace(
        /^(\s*BOT_TOKEN\s*=\s*)(?!["'`])(.*)$/gm,
        `$1${String(token || "")}`
      );

      // TOKEN = "valor" ou TOKEN = 'valor' (estilo Python/JS com aspas)
      text = text.replace(
        /^(\s*TOKEN\s*=\s*)(["'`])([^"'`\r\n]*)\2/gm,
        (_, prefix, quote, val) => prefix + quote + String(token || "") + quote
      );
      text = text.replace(
        /^(\s*BOT_TOKEN\s*=\s*)(["'`])([^"'`\r\n]*)\2/gm,
        (_, prefix, quote, val) => prefix + quote + String(token || "") + quote
      );

      if (text !== raw) {
        zip.updateFile(entry.entryName, Buffer.from(text, "utf8"));
        changed.push(entry.entryName);
      }
    } catch (err) {
      console.error("Erro ao processar arquivo:", entry.entryName, err);
    }
  }

  return changed;
}
function resolveManagedBotName(productId, requestedName = "") {
  const submittedName = String(requestedName || "").replace(/[\r\n\t]/g, " ").trim().replace(/\s{2,}/g, " ").slice(0, 32);
  if (submittedName) return submittedName;
  const profileKey = String(safeDbGet(produto, `${productId}.profileKey`, "") || "").toLowerCase();
  const configured = String(safeDbGet(geral, profileKey === "robux" ? "bot_name_robux" : "bot_name_sales", "") || "").trim();
  if (configured && !/^(valtrexbuxx|valtrexsallers)$/i.test(configured)) return configured.slice(0, 32);
  if (profileKey === "sales") return "Bot de Vendas";
  if (profileKey === "robux") return "Bot Robux";
  return "";
}

function injectManagerRuntimeProfile(zip, productId, { botName: requestedName = "", serverId = "" } = {}) {
  const botName = resolveManagedBotName(productId, requestedName);
  if (!botName) return false;

  const entry = zip.getEntries().find((item) => {
    if (item.isDirectory) return false;
    return String(item.entryName || "").replace(/\\\\/g, "/").toLowerCase() === "manager_runtime.json";
  });

  let runtime = {};
  if (entry) {
    try { runtime = JSON.parse(entry.getData().toString("utf8")); } catch { runtime = {}; }
  }
  if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) runtime = {};

  const profileKey = String(safeDbGet(produto, `${productId}.profileKey`, "") || "").toLowerCase();
  runtime.bot_name = botName;
  runtime.server_id = String(serverId || "");
  runtime.profile_key = profileKey;
  runtime.bio = String(safeDbGet(geral, profileKey === "robux" ? "bot_bio_robux" : "bot_bio_sales", "") || "").slice(0, 400);
  runtime.panel_banner = String(safeDbGet(geral, profileKey === "robux" ? "bot_banner_robux" : "bot_banner_sales", "") || "");
  runtime.cloud_enabled = Boolean(safeDbGet(geral, "bot_cloud_enabled", false));
  runtime.wallet_enabled = Boolean(safeDbGet(geral, "bot_wallet_enabled", false));
  runtime.components_v2 = true;
  runtime.profile_locked = true;
  runtime.bot_name_locked = true;
  runtime.bio_locked = true;
  runtime.profile_updated_at = Date.now();
  runtime.managed_by = "Valtrex";

  const data = Buffer.from(JSON.stringify(runtime, null, 2), "utf8");
  if (entry) zip.updateFile(entry.entryName, data);
  else zip.addFile("manager_runtime.json", data);
  return true;
}

function ensureCamposCloudConfig(zip, { name, main, ram, language = "javascript" } = {}) {
  const configEntry = zip.getEntries().find((entry) => {
    if (entry.isDirectory) return false;
    return String(entry.entryName || "").replace(/\\/g, "/") === "camposcloud.config";
  });

  const safeName = String(name || "Aplicacao").trim().slice(0, 30) || "Aplicacao";
  const safeMain = String(main || (language === "python" ? "main.py" : "index.js")).trim();
  const safeRam = Math.max(100, Math.floor(Number(ram) || 100));
  const required = {
    NAME: safeName,
    TYPE: "bot",
    MAIN: safeMain,
    RAM: String(safeRam),
    VERSION: "latest",
  };

  const source = configEntry ? configEntry.getData().toString("utf8") : "";
  const lines = source.split(/\r?\n/);
  const seen = new Set();
  const result = [];

  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_]+)\s*=/);
    const key = match?.[1]?.toUpperCase();
    if (!key || !(key in required)) {
      if (line !== "" || result.length) result.push(line);
      continue;
    }
    if (seen.has(key)) continue;
    result.push(`${key}=${required[key]}`);
    seen.add(key);
  }

  for (const [key, value] of Object.entries(required)) {
    if (!seen.has(key)) result.push(`${key}=${value}`);
  }

  const content = `${result.join("\n").replace(/\n+$/, "")}\n`;
  if (configEntry) zip.updateFile(configEntry.entryName, Buffer.from(content, "utf8"));
  else zip.addFile("camposcloud.config", Buffer.from(content, "utf8"));
  return content;
}


function ensureShardCloudConfig(zip, { name, main, ram, language = "javascript" } = {}) {
  const entry = zip.getEntries().find((item) => {
    if (item.isDirectory) return false;
    return String(item.entryName || "").replace(/\\/g, "/") === ".shardcloud";
  });

  const lang = String(language || "javascript").toLowerCase() === "python" ? "python" : "javascript";
  const safeName = String(name || "Aplicacao").replace(/[\r\n]+/g, " ").trim().slice(0, 50) || "Aplicacao";
  const safeMain = String(main || (lang === "python" ? "main.py" : "index.js")).trim();
  const safeRam = Math.max(256, Math.floor(Number(ram) || 350));

  // Formato documentado nos projetos oficiais da ShardCloud:
  // DISPLAY_NAME, MAIN, MEMORY, VERSION e DESCRIPTION.
  // O R10.6 usava NAME/RAM, que pode fazer o backend ignorar a configuração.
  const required = {
    DISPLAY_NAME: safeName,
    MAIN: safeMain,
    MEMORY: String(safeRam),
    // A ShardCloud aceita `recommended` e `latest`, porém o backend pode
    // resolver `recommended` para um runtime antigo que já não existe
    // (ex.: python3.11). Para novos deploys gerenciados, fixe `latest`.
    VERSION: "latest",
    // Explicitamos a linguagem para impedir detecção incorreta do runtime.
    // A API usa `node` para JavaScript, não `javascript`.
    LANGUAGE: lang === "python" ? "python" : "node",
    DESCRIPTION: "Bot Discord gerenciado pelo Valtrex",
  };

  const source = entry ? entry.getData().toString("utf8") : "";
  const lines = source.split(/\r?\n/);
  const seen = new Set();
  const result = [];
  // CUSTOM_COMMAND faria a ShardCloud ignorar MAIN; removemos qualquer valor
  // legado para que o arquivo principal definido pelo Manager seja respeitado.
  const obsolete = new Set(["NAME", "RAM", "CUSTOM_COMMAND"]);

  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_]+)\s*=/);
    const key = match?.[1]?.toUpperCase();
    // APPID de outro deploy nunca deve ser reaproveitado ao criar uma aplicação nova.
    if (key === "APPID" || obsolete.has(key)) continue;
    if (!key || !(key in required)) {
      if (line !== "" || result.length) result.push(line);
      continue;
    }
    if (seen.has(key)) continue;
    result.push(`${key}=${required[key]}`);
    seen.add(key);
  }

  for (const [key, value] of Object.entries(required)) {
    if (!seen.has(key)) result.push(`${key}=${value}`);
  }

  const content = `${result.join("\n").replace(/\n+$/, "")}\n`;
  if (entry) zip.updateFile(entry.entryName, Buffer.from(content, "utf8"));
  else zip.addFile(".shardcloud", Buffer.from(content, "utf8"));
  return content;
}

function injectDiscordReadyProbe(zip, { language, entrypoint, nonce, botClientId } = {}) {
  const lang = String(language || "").toLowerCase();
  const main = String(entrypoint || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!main || !nonce) return false;

  const entry = zip.getEntries().find((item) => {
    if (item.isDirectory) return false;
    return String(item.entryName || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase() === main.toLowerCase();
  });
  if (!entry) return false;

  const raw = entry.getData().toString("utf8");
  if (raw.includes("VALTREX_READY_PROBE")) return true;

  const marker = JSON.stringify({ nonce: String(nonce), botId: String(botClientId || "") });
  let next = raw;

  if (lang === "python" && /bot\.run\s*\(\s*token\s*\)/.test(raw)) {
    const block = [
      "        # VALTREX_READY_PROBE",
      "        async def _valtrex_manager_ready_probe():",
      "            try:",
      `                _payload = ${JSON.stringify(marker)}`,
      "                with open('.valtrex-ready.json', 'w', encoding='utf-8') as _f:",
      "                    _f.write(_payload)",
      "            except Exception as _ready_error:",
      "                print(f'[MANAGER READY] {_ready_error}')",
      "        bot.add_listener(_valtrex_manager_ready_probe, 'on_ready')",
      "",
    ].join("\n");
    next = raw.replace(/(^[ \t]*)bot\.run\s*\(\s*token\s*\)/m, (m, indent) => {
      const adjusted = block.split("\n").map((line) => line ? indent + line.replace(/^        /, "") : "").join("\n");
      return `${adjusted}\n${indent}bot.run(token)`;
    });
  } else if (lang === "javascript" && /client\.login\s*\(/.test(raw)) {
    const block = [
      "// VALTREX_READY_PROBE",
      "client.once('ready', () => {",
      "  try {",
      `    require('fs').writeFileSync('.valtrex-ready.json', ${JSON.stringify(marker)}, 'utf8');`,
      "  } catch (e) { console.error('[MANAGER READY]', e); }",
      "});",
      "",
    ].join("\n");
    next = raw.replace(/client\.login\s*\(/, `${block}client.login(`);
  }

  if (next === raw) return false;
  zip.updateFile(entry.entryName, Buffer.from(next, "utf8"));
  return true;
}

/**
 * Bootstrap de runtime inspirado no fluxo estável do Astro Solution: o processo
 * que o painel inicia prepara dependências quando necessário e depois executa
 * explicitamente o arquivo real do bot. Isso evita depender de eggs genéricos
 * que ficam "online" sem iniciar index.js/bot.py.
 */
function injectPterodactylBootstrap(zip, { language, entrypoint } = {}) {
  const lang = String(language || "").toLowerCase() === "python" ? "python" : "javascript";
  const main = String(entrypoint || (lang === "python" ? "bot.py" : "index.js"))
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");

  if (lang === "python") {
    const bootName = ".valtrex_boot.py";
    const code = [
      "import os, sys, json, hashlib, subprocess, traceback",
      `MAIN = ${JSON.stringify(main)}`,
      "STATUS = '.valtrex-boot-status.json'",
      "def status(phase, error=''):",
      "    try:",
      "        with open(STATUS, 'w', encoding='utf-8') as f:",
      "            json.dump({'phase': phase, 'error': str(error)[:1200]}, f, ensure_ascii=False)",
      "    except Exception:",
      "        pass",
      "def deps_hash():",
      "    try:",
      "        with open('requirements.txt', 'rb') as f:",
      "            return hashlib.sha256(f.read()).hexdigest()",
      "    except Exception:",
      "        return ''",
      "def ensure_deps():",
      "    if not os.path.exists('requirements.txt'):",
      "        return",
      "    h = deps_hash()",
      "    stamp = '.valtrex-python-deps'",
      "    try:",
      "        old = open(stamp, 'r', encoding='utf-8').read().strip() if os.path.exists(stamp) else ''",
      "    except Exception:",
      "        old = ''",
      "    if h and old == h:",
      "        return",
      "    status('installing_dependencies')",
      "    result = subprocess.run([sys.executable, '-m', 'pip', 'install', '-r', 'requirements.txt', '--disable-pip-version-check'], check=False)",
      "    if result.returncode == 0 and h:",
      "        try:",
      "            open(stamp, 'w', encoding='utf-8').write(h)",
      "        except Exception:",
      "            pass",
      "    elif result.returncode != 0:",
      "        print('[VALTREX BOOT] pip retornou código', result.returncode, '- tentando iniciar mesmo assim')",
      "try:",
      "    status('preparing')",
      "    ensure_deps()",
      "    if not os.path.exists(MAIN):",
      "        raise FileNotFoundError('Arquivo principal não encontrado: ' + MAIN)",
      "    status('launching')",
      "    os.execv(sys.executable, [sys.executable, MAIN])",
      "except Exception as e:",
      "    status('error', traceback.format_exc())",
      "    print('[VALTREX BOOT] Falha:', e)",
      "    traceback.print_exc()",
      "    raise",
      "",
    ].join("\n");
    zip.addFile(bootName, Buffer.from(code, "utf8"));

    const pythonAliases = ["main.py", "app.py", "run.py"];
    const existingPy = new Set(zip.getEntries()
      .filter((e) => !e.isDirectory)
      .map((e) => String(e.entryName).replace(/\\/g, "/").toLowerCase()));
    for (const alias of pythonAliases) {
      if (!existingPy.has(alias) && main.toLowerCase() !== alias) {
        zip.addFile(alias, Buffer.from("import runpy\nrunpy.run_path('.valtrex_boot.py', run_name='__main__')\n", "utf8"));
      }
    }
    return bootName;
  }

  const bootName = ".valtrex_boot.js";
  const code = nodeBootstrapSource(main);
  zip.addFile(bootName, Buffer.from(code, "utf8"));

  const pkgEntry = zip.getEntries().find((e) => !e.isDirectory && String(e.entryName).replace(/\\/g, "/").toLowerCase() === "package.json");
  if (pkgEntry) {
    try {
      const pkg = JSON.parse(pkgEntry.getData().toString("utf8"));
      pkg.scripts = { ...(pkg.scripts || {}), start: "node .valtrex_boot.js" };
      zip.updateFile(pkgEntry.entryName, Buffer.from(JSON.stringify(pkg, null, 2), "utf8"));
    } catch {}
  }
  const nodeAliases = ["main.js", "app.js", "bot.js"];
  const existingJs = new Set(zip.getEntries()
    .filter((e) => !e.isDirectory)
    .map((e) => String(e.entryName).replace(/\\/g, "/").toLowerCase()));
  for (const alias of nodeAliases) {
    if (!existingJs.has(alias) && main.toLowerCase() !== alias) {
      zip.addFile(alias, Buffer.from("require('./.valtrex_boot.js');\n", "utf8"));
    }
  }
  return bootName;
}

function parseReadyMarker(text) {
  try { return JSON.parse(String(text || "").trim()); } catch { return null; }
}

async function waitForReadyMarker(readMarker, { nonce, botClientId, timeoutMs = 40000, intervalMs = 1200, stateCheck = null } = {}) {
  const start = Date.now();
  let lastState = "running";
  while (Date.now() - start < timeoutMs) {
    if (typeof stateCheck === "function") {
      const state = await stateCheck().catch(() => null);
      if (state) lastState = String(state).toLowerCase();
      if (["offline", "stopping", "stopped", "error"].includes(lastState)) {
        throw new Error(`O processo caiu antes de conectar ao Discord (estado: ${lastState}).`);
      }
    }

    const raw = await readMarker().catch(() => "");
    const marker = parseReadyMarker(raw);
    if (marker && String(marker.nonce || "") === String(nonce || "") &&
        (!botClientId || String(marker.botId || "") === String(botClientId))) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("O servidor iniciou, mas o bot não confirmou conexão com o Discord dentro do tempo esperado.");
}

function hasShardCloudConfigured() {
  try { return shardcloud.getTokenSlots().length > 0; } catch { return false; }
}

// ================== APP CREATE ==================
async function createHostedApp(options) {
  return withKeyLock("hosted-deploy", () => createHostedAppUnlocked(options));
}

async function createHostedAppUnlocked({
  interaction,
  client,
  productId,
  nome,
  serverId,
  botToken,
  isFree = false,
  durationDays = 30,
  durationMinutes = null,
  planLabel = "Mensal",
  requireApprovedCart = false,
}) {
  let progress = [];
  let outZipPath = null;
  let remoteWriteAttempted = false;

  try {
    // Reconfirma dentro do lock: dois cliques no mesmo pedido nunca podem
    // criar duas aplicações nem transformar uma falha da hospedagem em cobrança.
    if (requireApprovedCart && !paidCartForSetup(interaction, productId)) {
      const payload = makeSimpleReply(["Este pedido não está liberado para outro envio. Confira o pagamento e a Central de Comando; se uma hospedagem falhou após o envio de arquivos, informe o código ao suporte para revisão."], true);
      if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => {});
      else await interaction.reply(payload).catch(() => {});
      return { ok: false, reason: "order_not_ready" };
    }
    const validatedName = validateHostedAppName(nome);
    if (!validatedName.ok) {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(makeSimpleReply([`${getEmoji("wrong") || "❌"} ${validatedName.message}`], true)).catch(() => {});
      } else {
        await interaction.editReply(makeSimpleReply([`${getEmoji("wrong") || "❌"} ${validatedName.message}`])).catch(() => {});
      }
      return { ok: false };
    }

    if (!isValidSnowflake(serverId)) {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(
          makeSimpleReply([`${getEmoji("wrong") || "❌"} O ID do servidor é inválido. Envie um ID Discord válido.`], true)
        ).catch(() => {});
      } else {
        await interaction.editReply(
          makeSimpleReply([`${getEmoji("wrong") || "❌"} O ID do servidor é inválido. Envie um ID Discord válido.`])
        ).catch(() => {});
      }
      return { ok: false };
    }

    const token = String(botToken || "").trim();
    let botClientId = decodeDiscordIdFromToken(token);

    if (!token) {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(makeSimpleReply([`${getEmoji("wrong") || "❌"} Token do bot não informado.`], true)).catch(() => {});
      } else {
        await interaction.editReply(makeSimpleReply([`${getEmoji("wrong") || "❌"} Token do bot não informado.`])).catch(() => {});
      }
      return { ok: false };
    }

    if (!isLikelyDiscordBotToken(token)) {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(
          makeSimpleReply([`${getEmoji("wrong") || "❌"} O token informado não parece ser um token válido de bot do Discord.`], true)
        ).catch(() => {});
      } else {
        await interaction.editReply(
          makeSimpleReply([`${getEmoji("wrong") || "❌"} O token informado não parece ser um token válido de bot do Discord.`])
        ).catch(() => {});
      }
      return { ok: false };
    }

    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply(
        makePanel({
          title: isFree ? "Preparando teste" : "Preparando aplicação",
          description: "Validando o bot e preparando a hospedagem...",
        })
      ).catch(() => {});
    }

    let identity = null;
    try {
      identity = await verifyDiscordBotIdentity(token);
      if (identity?.id) botClientId = String(identity.id);
    } catch (error) {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(makeSimpleReply([`${getEmoji("wrong") || "❌"} ${error.message || error}`], true)).catch(() => {});
      } else {
        await interaction.editReply(makeSimpleReply([`${getEmoji("wrong") || "❌"} ${error.message || error}`])).catch(() => {});
      }
      return { ok: false };
    }

    if (!botClientId) {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(
          makeSimpleReply([`${getEmoji("wrong") || "❌"} Não consegui extrair o client ID a partir do token informado.`], true)
        ).catch(() => {});
      } else {
        await interaction.editReply(
          makeSimpleReply([`${getEmoji("wrong") || "❌"} Não consegui extrair o client ID a partir do token informado.`])
        ).catch(() => {});
      }
      return { ok: false };
    }

    try {
      require("../../functions/serverIdentity").validateServerIdentity(serverId, botClientId);
    } catch (error) {
      await interaction.editReply(makeSimpleReply([error.message])).catch(() => {});
      return { ok: false };
    }

    const initialName = await applyInitialDiscordName(token, identity?.username, validatedName.value);
    if (!initialName.applied) {
      await addProgressLine(interaction, progress,
        `O Discord ainda não aplicou o nome informado (HTTP ${initialName.status}). O bot usará esse nome como apelido no servidor quando possível.`);
    }

    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply(
        makePanel({
          title: isFree ? "Plano grátis" : "Hospedando aplicação",
          description: isFree ? "Enviando Bot gratuito..." : "Enviando sua aplicação...",
        })
      ).catch(() => {});
    }

    await addProgressLine(
      interaction,
      progress,
      isFree ? "Enviando Bot gratuito..." : "Enviando sua aplicação..."
    );

    const cartChannelId = interaction.channel?.id || null;
    const sourceZipName = String(safeDbGet(produto, `${productId}.nomefile`, ""));
    let sourceZip;
    try {
      sourceZip = sourceZipPath(sourceZipName);
    } catch (error) {
      await addProgressLine(interaction, progress, `${getEmoji("wrong") || "❌"} ${error.message}`);
      return { ok: false };
    }

    outZipPath = path.join(os.tmpdir(), `valtrex-${interaction.user.id}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}-uparbot.zip`);

    try {
      const sourceBuffer = fs.readFileSync(sourceZip);
      validateZipBuffer(sourceBuffer);
      fs.writeFileSync(outZipPath, sourceBuffer);
      await addProgressLine(interaction, progress, "Arquivo ZIP validado e preparado com sucesso");
    } catch (err) {
      await addProgressLine(
        interaction,
        progress,
        `${getEmoji("wrong") || "❌"} Erro ao validar o ZIP: ${err?.message || err}`
      );
      try {
        if (outZipPath && fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
      } catch {}
      return { ok: false };
    }

  let zip;
let detectedLanguage = "javascript";
let resolvedEntrypoint = "index.js";
let pterodactylEntrypoint = "index.js";
let changedFiles = [];
const readyNonce = crypto.randomBytes(12).toString("hex");
let readyProbeInjected = false;
    try {
   zip = new AdmZip(fs.readFileSync(outZipPath));
await addProgressLine(interaction, progress, "Conteúdo validado com sucesso");

const configJsonPatched = updateConfigJsonIfExists(zip, token, interaction.user.id, serverId, botClientId);
const tokenJsonPatched = updateTokenJsonIfExists(zip, token, interaction.user.id);
const inlineTokenPatched = updateInlineTokenFields(zip, token, interaction.user.id);
const profilePatched = injectManagerRuntimeProfile(zip, productId, { botName: validatedName.value, serverId });
changedFiles = [...new Set([...configJsonPatched, ...tokenJsonPatched, ...inlineTokenPatched, ...(profilePatched ? ["manager_runtime.json"] : [])])];
if (changedFiles.length) {
  zip.writeZip(outZipPath);
  await addProgressLine(
    interaction,
    progress,
    `Token aplicado em ${changedFiles.length} arquivo(s)`
  );
} else {
  await addProgressLine(
    interaction,
    progress,
    "Nenhum token.json/campo token encontrado para atualizar"
  );
}
// Sempre recarrega o ZIP do disco para evitar corrupção do adm-zip em memória
zip = new AdmZip(fs.readFileSync(outZipPath));

detectedLanguage = detectProjectLanguage(zip, productId);
resolvedEntrypoint = resolveEntrypointForZip(zip, productId, detectedLanguage);
if (detectedLanguage === "python") {
  const repaired = [...repairPythonCore(zip), ...repairSalesPanel(zip)];
  if (repaired.length) {
    console.log(`[PYTHON CORE REPAIR] ${repaired.join(", ")}`);
    await addProgressLine(interaction, progress, "Compatibilidade dos módulos Python corrigida");
  }
}


      // Fonte de verdade do estado do bot: um heartbeat gravado SOMENTE quando
      // o cliente Discord está realmente em ready. Processo/container ligado não
      // é suficiente para concluir criação nem para exibir Online no Manager.
      readyProbeInjected = botHealth.instrumentZip(zip, {
        language: detectedLanguage,
        entrypoint: resolvedEntrypoint,
        nonce: readyNonce,
      });
      if (!readyProbeInjected) {
        throw new Error(`Não foi possível instalar a confirmação de conexão com o Discord em ${resolvedEntrypoint}. A criação foi interrompida para evitar falso status Online.`);
      }

      // R10.8 ShardCloud-only: não injeta bootstrap de Enzonic/Pterodactyl e
      // não adiciona configuração da CamposCloud ao pacote do cliente.
      pterodactylEntrypoint = resolvedEntrypoint;

      ensureShardCloudConfig(zip, {
        name: validatedName.value,
        main: resolvedEntrypoint,
        ram: Math.max(256, Number(safeDbGet(geral, detectedLanguage === "python" ? "infra_ram_python" : "infra_ram_node", 0) || safeDbGet(produto, `${productId}.memory`, 350) || 350)),
        language: detectedLanguage,
      });
      zip.writeZip(outZipPath);
      await addProgressLine(interaction, progress, "Configuração de hospedagem preparada com sucesso");

      await addProgressLine(
        interaction,
        progress,
        `Linguagem detectada: ${detectedLanguage === "python" ? "Python" : "JavaScript"}`
      );

      await addProgressLine(
        interaction,
        progress,
        `Arquivo principal definido: ${resolvedEntrypoint}`
      );

      if (detectedLanguage === "python") {
        const hasRequirements = !!(await getRequirementsContentFromZip(zip, outZipPath));
        if (!hasRequirements) {
          await addProgressLine(
            interaction,
            progress,
            `${getEmoji("wrong") || "❌"} Projeto Python sem requirements.txt válido.`
          );
          try {
            if (outZipPath && fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
          } catch {}
          return { ok: false };
        }

        if (!hasZipEntry(zip, resolvedEntrypoint)) {
          await addProgressLine(
            interaction,
            progress,
            `${getEmoji("wrong") || "❌"} Arquivo principal não encontrado no ZIP: ${resolvedEntrypoint}`
          );
          try {
            if (outZipPath && fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
          } catch {}
          return { ok: false };
        }

        await addProgressLine(interaction, progress, "Projeto Python validado com sucesso");
      } else {
        const nodeValidation = validateNodeProject(zip, resolvedEntrypoint);
        if (!nodeValidation.ok) {
          await addProgressLine(interaction, progress, `${getEmoji("wrong") || "❌"} ${nodeValidation.message}`);
          try {
            if (outZipPath && fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
          } catch {}
          return { ok: false };
        }

        await addProgressLine(interaction, progress, "Projeto JavaScript validado com sucesso");
      }
    } catch (err) {
      await addProgressLine(interaction, progress, `${getEmoji("wrong") || "❌"} Erro ao validar o zip: ${err.message}`);
      try {
        if (outZipPath && fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
      } catch {}
      return { ok: false };
    }

    try {
      // O servidor principal é uma escolha explícita do Manager. Aplicações
      // existentes continuam vinculadas ao provider salvo no banco.
      const wantedLanguage = detectedLanguage === "python" ? "python" : "javascript";
      const fixedRoute = productHostPolicy.route(productId, safeDbGet(produto, productId, {}) || {}, wantedLanguage);
      const hostProvider = fixedRoute?.provider || "enzonic";
      const enzonicPrimary = !!fixedRoute;
      // Os servidores dedicados não recebem ZIPs de outros produtos. Produtos
      // genéricos continuam no provedor compartilhado configurado para eles.
      const enzonicSlots = fixedRoute
        ? pterodactyl.getSlots(hostProvider).filter((slot) => slot.runtime === wantedLanguage || slot.runtime === "any")
        : [];
      const allowEnzonic = enzonicSlots.length > 0;
      if (enzonicPrimary && !allowEnzonic) {
        const error = new Error(`Não há slot ${hostProvider} com runtime ${wantedLanguage} configurado para este produto.`);
        error.code = "HOST_SLOT_NOT_CONFIGURED";
        throw error;
      }
      const ramMb = Math.max(256, Number(safeDbGet(geral, detectedLanguage === "python" ? "infra_ram_python" : "infra_ram_node", 0) || safeDbGet(produto, `${productId}.memory`, 350) || 350));
      await addProgressLine(interaction, progress, "Conectando à hospedagem...", true);

      const shardSlots = enzonicPrimary ? [] : shardcloud.getTokenSlots();
      if (!shardSlots.length && !allowEnzonic) {
        const error = new Error("Nenhuma API da ShardCloud foi configurada. Configure SHARDCLOUD_API_TOKEN/SHARDCLOUD_1_API_TOKEN ou use /panel → Infra → ShardCloud.");
        error.code = "SHARDCLOUD_TOKEN_MISSING";
        throw error;
      }

      console.log(`[HOST MODE] ${enzonicPrimary ? `${hostProvider} principal` : "ShardCloud principal"}${!enzonicPrimary && allowEnzonic ? " • Enzonic contingência" : ""} • ${shardSlots.length} slot(s) de API`);
      await addProgressLine(interaction, progress, "Verificando disponibilidade da hospedagem...", true);

      // Testa as APIs REST reais antes de criar qualquer aplicação. Se a
      // ShardCloud estiver indisponível, o fallback é avaliado separadamente.
      const checkedSlots = [];
      for (const slot of shardSlots) {
        try {
          const test = await shardcloud.testToken(slot.token);
          checkedSlots.push({ ...slot, ok: true, appCount: Number(test.apps || 0) });
          console.log(`[SHARDCLOUD] slot ${slot.slot}: API REST OK • ${Number(test.apps || 0)} app(s)`);
        } catch (error) {
          checkedSlots.push({ ...slot, ok: false, error });
          console.warn(`[SHARDCLOUD] slot ${slot.slot}: API REST recusada:`, error?.message || error);
        }
      }

      const candidates = checkedSlots
        .filter((x) => x.ok)
        .sort((a, b) => a.appCount - b.appCount || a.slot - b.slot);

      if (!candidates.length && !allowEnzonic) {
        const details = checkedSlots.map((x) =>
          `slot ${x.slot}: ${technicalHostingError(x.error || new Error("API inválida"))}`
        ).join(" | ");
        const firstError = checkedSlots.find((x) => !x.ok)?.error;
        const error = new Error(`A ShardCloud está configurada, mas nenhuma API passou na autenticação REST. ${details}`);
        error.code = firstError?.code || "SHARDCLOUD_AUTH_FAILED";
        error.status = firstError?.status;
        throw error;
      }

      let discordReady = false;
      let lastError = null;
      let chosen = null;
      let appId = "";
      let hostingProvider = "shardcloud";
      let providerSlot = 1;
      let preflightError = null;
      const providerErrors = [];
      let shardAppAlreadyCreated = false;
      let shardCapacityReached = false;

      function beginRemoteWrite() {
        if (!remoteWriteAttempted && requireApprovedCart) {
          const channelId = String(interaction.channel?.id || "");
          const cart = paidCartForSetup(interaction, productId);
          if (!channelId || !cart) {
            throw Object.assign(new Error("Este pedido precisa de revisão antes de outro envio."), { code: "HOST_ORDER_REVIEW_REQUIRED" });
          }
          // Persist before touching a remote server. If the Manager restarts
          // mid-upload, the approved order remains locked for reconciliation.
          carrinhos.set(channelId, hostingOrder.afterHostingStart(cart));
          if (safeDbGet(carrinhos, `${channelId}.hostingState`, "") !== "deploying") {
            throw Object.assign(new Error("Não foi possível salvar o estado do pedido."), { code: "HOST_ORDER_STATE_SAVE_FAILED" });
          }
        }
        remoteWriteAttempted = true;
      }

      for (const c of candidates) {
        let candidateRemoteId = "";
        try {
          console.log(`[SHARDCLOUD] deploy real no slot ${c.slot} via ${shardcloud.getBaseURL()}`);
          await addProgressLine(interaction, progress, "Enviando aplicação para a hospedagem...", true);

          const zipBuffer = fs.readFileSync(outZipPath);
          beginRemoteWrite();
          const created = await shardcloud.createAppFromZip(zipBuffer, {
            token: c.token,
            filename: sourceZipName || path.basename(outZipPath),
            ram: ramMb,
          });

          candidateRemoteId = String(created.id || "").trim();
          if (!candidateRemoteId) throw new Error("A ShardCloud não retornou o ID da aplicação criada.");
          console.log(`[SHARDCLOUD] app criada: ${candidateRemoteId}`);
          await addProgressLine(interaction, progress, "Aplicação criada. Preparando a inicialização...", true);

          // O create pode responder antes do backend terminar o provisionamento.
          await shardcloud.waitUntilProvisioned(candidateRemoteId, { token: c.token, timeoutMs: 45000 });

          // R13: a ShardCloud pode provisionar o projeto e ainda deixar algum
          // módulo local ausente no filesystem. Antes do primeiro START, revalida
          // o grafo de imports do entrypoint e repõe somente os arquivos de
          // inicialização que faltarem. O entrypoint é sempre sobrescrito para
          // garantir que o bot remoto use exatamente a versão corrigida do patch.
          try {
            const startupSync = await shardcloudRuntimeRepair.syncStartupFiles({
              shardcloud,
              appId: candidateRemoteId,
              token: c.token,
              zipPath: outZipPath,
              language: detectedLanguage,
              entrypoint: resolvedEntrypoint,
              forceEntrypoint: true,
            });
            console.log(`[SHARDCLOUD REPAIR] app=${candidateRemoteId} verificados=${startupSync.checked} gravados=${startupSync.written}${startupSync.files.length ? ` • ${startupSync.files.join(", ")}` : ""}`);
          } catch (syncError) {
            console.warn(`[SHARDCLOUD REPAIR] app=${candidateRemoteId}:`, syncError?.message || syncError);
          }

          await shardcloud.updateResourcesWithRetry(candidateRemoteId, {
            token: c.token,
            name: validatedName.value,
            ram: ramMb,
            entrypoint: resolvedEntrypoint,
          });

          let status = null;
          try { status = await shardcloud.getStatus(candidateRemoteId, { token: c.token }); } catch {}
          const currentState = String(status?.status || status?.state || "").toLowerCase();
          if (currentState !== "running") {
            await shardcloud.setStatus(candidateRemoteId, "run", { token: c.token });
          }

          try {
            await shardcloud.waitForStatus(candidateRemoteId, { token: c.token, wanted: ["running"], timeoutMs: 60000, intervalMs: 1000 });
          } catch (statusError) {
            const deployError = await shardcloud.getLatestDeployError(candidateRemoteId, { token: c.token });
            if (deployError) {
              const e = new Error(`A ShardCloud não conseguiu iniciar o projeto: ${deployError}`);
              e.code = "SHARDCLOUD_DEPLOY_RUNTIME_ERROR";
              throw e;
            }
            throw statusError;
          }

          // A hospedagem já confirmou o processo em execução. Fazemos apenas
          // uma leitura instantânea do heartbeat; a confirmação do gateway
          // continua em segundo plano e nunca prende a interação do cliente.
          try {
            const heartbeat = await shardcloud.readFile(candidateRemoteId, botHealth.FILE, { token: c.token });
            discordReady = botHealth.checkHeartbeat(heartbeat, botClientId, {
              after: Date.now() - 60000,
              nonce: readyNonce,
              maxAgeMs: 60000,
            });
          } catch {
            discordReady = false;
          }
          appId = candidateRemoteId;
          chosen = c;
          providerSlot = Number(c.slot || 1);
          break;
        } catch (error) {
          lastError = error;
          const capacityError = isHostCapacityError(error);
          if (capacityError) shardCapacityReached = true;
          const detail = technicalHostingError(error);
          providerErrors.push(`shardcloud#${c.slot}: ${detail}${candidateRemoteId ? ` • app=${candidateRemoteId}` : ""}`);
          console.warn(`[SHARDCLOUD] Falha slot ${c.slot}${candidateRemoteId ? ` app=${candidateRemoteId}` : ""}:`, error?.message || error);

          // Se o limite foi atingido depois de a ShardCloud reservar/criar um ID,
          // esse app parcial é de uma compra NOVA. Removê-lo antes da contingência
          // evita que um ID incompleto bloqueie a Enzonic e não apaga dados de bots
          // anteriores. Para outros erros, mantemos a política antiga de preservar.
          if (candidateRemoteId && capacityError && allowEnzonic) {
            await shardcloud.deleteApp(candidateRemoteId, { token: c.token }).catch((cleanupError) => {
              console.warn(`[SHARDCLOUD CAPACITY CLEANUP] ${candidateRemoteId}:`, cleanupError?.message || cleanupError);
            });
            candidateRemoteId = "";
          }

          const cleanupFailed = /^(1|true|yes|on)$/i.test(String(process.env.SHARDCLOUD_CLEANUP_FAILED_DEPLOY || "false"));
          if (candidateRemoteId && cleanupFailed) {
            await shardcloud.deleteApp(candidateRemoteId, { token: c.token }).catch((cleanupError) => {
              console.warn(`[SHARDCLOUD CLEANUP] ${candidateRemoteId}:`, cleanupError?.message || cleanupError);
            });
            candidateRemoteId = "";
          }
          // Mesmo sem ID retornado, o create remoto pode ter sido aceito antes
          // de a conexão cair. Outro slot criaria uma segunda aplicação.
          if (remoteWriteAttempted) { shardAppAlreadyCreated = true; break; }
        }
      }

      if ((!chosen || !appId) && allowEnzonic && !shardAppAlreadyCreated) {
        await addProgressLine(
          interaction,
          progress,
          shardCapacityReached ? "Limite da ShardCloud atingido. Ativando contingência Enzonic..." : `Verificando ${hostProvider}...`,
          true
        );
        const slots = enzonicSlots;
        console.log(`[HOST SELECT] ${hostProvider}: ${slots.length} slot(s) compatível(is) para ${wantedLanguage}${shardCapacityReached ? " após limite ShardCloud" : ""}`);
        const checks = await hostingPreflight.checkSlotsWithRetry(slots, wantedLanguage, pterodactyl.preflightSlots);
        preflightError = !checks.some(check => check.ok)
          ? hostingPreflight.preflightFailure(checks, hostProvider) : null;
        for (const check of checks) {
          if (!check.ok) {
            lastError = check.error;
            providerErrors.push(`${hostProvider}#${check.slot.slot}: ${String(check.error?.message || check.error).slice(0, 180)}`);
            continue;
          }
          if (check.fileApi === false && check.fileWarning) {
            console.warn(`[${hostProvider.toUpperCase()}] slot ${check.slot.slot}: API de arquivos indisponível; deploy seguirá via SFTP:`, check.fileWarning?.code || check.fileWarning?.statusCode || "ERROR");
          }
          const capability = providerCapabilities.describePterodactyl(check.slot, check.info);
          const admission = providerCapabilities.admitPterodactyl(capability, { runtime: wantedLanguage, ramMb });
          if (!admission.ok) {
            lastError = Object.assign(new Error(`O slot ${check.slot.slot} não passou na verificação de capacidade.`), { code: admission.code });
            providerErrors.push(`${hostProvider}#${check.slot.slot}: ${admission.code}`);
            continue;
          }
          const limitMb = Number(check.info?.limits?.memory || 0);
          const usedMb = Number(check.info?.resources?.memory_bytes || 0) / 1048576;
          const reserved = (infoapps.all?.() || []).map(row => row.data || {}).filter(app =>
            String(app.provedor || app.provider) === hostProvider && Number(app.providerSlot || 1) === Number(check.slot.slot));
          const reservationKnown = reserved.every(app => Number(app.ram) > 0);
          const reservedMb = reserved.reduce((sum, app) => sum + Number(app.ram || 0), 0);
          if (limitMb > 0 && (!reservationKnown || Math.max(usedMb, reservedMb) + ramMb + 256 > limitMb)) {
            lastError = Object.assign(new Error(`O slot ${check.slot.slot} não tem reserva de RAM livre para este bot.`), { code: "HOST_RAM_INSUFFICIENT" });
            providerErrors.push(`${hostProvider}#${check.slot.slot}: RAM disponível insuficiente`);
            continue;
          }
          const localId = crypto.randomUUID();
          try {
            beginRemoteWrite();
            await sharedPteroApps.deploy(check.slot, outZipPath, {
              appKey: localId, language: wantedLanguage, entrypoint: pterodactylEntrypoint, ramMb,
              ownerId: interaction.user.id,
            });
            chosen = { ptero: { ...check.slot, verifiedIdentifier: check.info?.identifier, verifiedUuid: check.info?.uuid } };
            appId = localId;
            hostingProvider = hostProvider;
            providerSlot = Number(check.slot.slot);
            const state = await sharedPteroApps.status(check.slot, localId).catch(() => null);
            discordReady = state?.state === "running" && botHealth.checkHeartbeat(state?.heartbeat, botClientId, {
              after: Date.now() - 60000, nonce: readyNonce, maxAgeMs: 60000,
            });
            break;
          } catch (error) {
            lastError = error;
            providerErrors.push(`${hostProvider}#${check.slot.slot}: ${String(error?.message || error).slice(0, 180)}`);
            console.warn(`[${hostProvider.toUpperCase()}] deploy slot ${check.slot.slot}:`, error?.code || error?.statusCode || "ERROR");
            if (remoteWriteAttempted) break; // Upload incerto: não gravar em outro slot.
          }
        }
      }

      hostingPreflight.requireHostingSelection({
        chosen, appId, preflightError, lastError, providerErrors, remoteWriteAttempted,
      });
      await addProgressLine(interaction, progress, discordReady ? "Bot conectado ao Discord e verificado com sucesso" : "Aplicação iniciada pela hospedagem com sucesso", true);

      try {
        if (outZipPath && fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
      } catch {}

      safeDbSet(apps, appId, appId);
      addUserApp(interaction.user.id, appId);

      safeDbSet(infoapps, `${appId}.id`, appId);
      safeDbSet(infoapps, `${appId}.nome`, String(validatedName.value || ""));
      safeDbSet(infoapps, `${appId}.idproduto`, String(productId || ""));
      safeDbSet(infoapps, `${appId}.token`, token);
      safeDbSet(infoapps, `${appId}.botId`, botClientId);
      safeDbSet(infoapps, `${appId}.cliente`, String(interaction.user.id || ""));
      safeDbSet(infoapps, `${appId}.owner`, String(interaction.user.id || ""));
      safeDbSet(infoapps, `${appId}.serverId`, String(serverId || ""));
      safeDbSet(infoapps, `${appId}.tipo`, isFree ? "free" : "pago");
      safeDbSet(infoapps, `${appId}.plano`, String(planLabel || "Mensal"));
      safeDbSet(infoapps, `${appId}.duracaoDias`, durationMinutes ? 0 : Number(durationDays || 30));
      safeDbSet(infoapps, `${appId}.duracaoMinutos`, durationMinutes ? Number(durationMinutes) : 0);
      safeDbSet(infoapps, `${appId}.arquivosConfigurados`, changedFiles || []);
      safeDbSet(infoapps, `${appId}.provedor`, hostingProvider);
      safeDbSet(infoapps, `${appId}.provider`, hostingProvider);
      safeDbSet(infoapps, `${appId}.providerSlot`, providerSlot);
      if (hostingProvider === "shardcloud") {
        safeDbSet(infoapps, `${appId}.shardSlot`, providerSlot);
        safeDbSet(infoapps, `${appId}.remoteAppId`, appId);
        safeDbSet(infoapps, `${appId}.shardcloudAppId`, appId);
      }
      if (chosen?.ptero) {
        safeDbSet(infoapps, `${appId}.hostServerId`, chosen.ptero.verifiedIdentifier || chosen.ptero.serverId);
        safeDbSet(infoapps, `${appId}.hostServerUuid`, chosen.ptero.verifiedUuid || chosen.ptero.serverUuid || chosen.ptero.serverId);
        safeDbSet(infoapps, `${appId}.appHostPath`, sharedPteroApps.appDir(appId));
      }
      safeDbSet(infoapps, `${appId}.ram`, ramMb);
      if (requireApprovedCart && interaction.channel?.id) {
        safeDbSet(infoapps, `${appId}.orderChannelId`, interaction.channel.id);
      }
      safeDbSet(infoapps, `${appId}.language`, detectedLanguage);
      safeDbSet(infoapps, `${appId}.entrypoint`, resolvedEntrypoint);
      safeDbSet(infoapps, `${appId}.hostEntrypoint`, hostingProvider === "enzonic" || pterodactyl.PROVIDERS.includes(hostingProvider) ? pterodactylEntrypoint : resolvedEntrypoint);
      if (readyProbeInjected) {
        safeDbSet(infoapps, `${appId}.readyNonce`, readyNonce);
        safeDbSet(infoapps, `${appId}.healthNonce`, readyNonce);
        safeDbSet(infoapps, `${appId}.runtimeState`, discordReady ? "online" : "starting");
        safeDbSet(infoapps, `${appId}.startupPending`, !discordReady);
        safeDbSet(infoapps, `${appId}.startupPendingAt`, Date.now());
        safeDbSet(infoapps, `${appId}.runtimeStateAt`, Date.now());
        if (discordReady) safeDbSet(infoapps, `${appId}.lastReadyAt`, Date.now());
      }

      const addTempo = moment().clone();
      if (durationMinutes && Number(durationMinutes) > 0) {
        addTempo.add(Number(durationMinutes), "minutes");
      } else {
        addTempo.add(Number(durationDays || 30), "days");
      }

      safeDbSet(expiracao, `${appId}.expiracao`, Math.floor(addTempo.valueOf() / 1000));
      safeDbSet(expiracao, `${appId}.dias`, addTempo.format("DD/MM/YYYY HH:mm"));
      safeDbSet(expiracao, `${appId}.owner`, String(interaction.user.id || "desconhecido"));
      safeDbSet(expiracao, `${appId}.serverId`, String(serverId || "desconhecido"));
      safeDbSet(expiracao, `${appId}.botId`, String(botClientId || "desconhecido"));
      safeDbSet(expiracao, `${appId}.avisado`, isFree ? "sim" : "nao");

      if (requireApprovedCart && interaction.channel?.id) {
        const savedApp = safeDbGet(infoapps, appId, null);
        const savedExpiry = safeDbGet(expiracao, `${appId}.expiracao`, null);
        if (!hostingOrder.hasCompleteHostingRecords({
          appId,
          ownerId: interaction.user.id,
          orderChannelId: interaction.channel.id,
          appMarker: safeDbGet(apps, appId, null),
          userApps: safeDbGet(appsuser, interaction.user.id, []),
          appInfo: savedApp,
          expiresAt: savedExpiry,
        })) {
          throw Object.assign(new Error("Os registros da aplicação precisam de revisão."), { code: "HOST_RECORD_INCOMPLETE" });
        }
        const cart = paidCartForOrder(interaction, productId);
        if (!cart || cart.hostingState !== "deploying") {
          throw Object.assign(new Error("O pedido mudou durante a hospedagem."), { code: "HOST_ORDER_REVIEW_REQUIRED" });
        }
        carrinhos.set(interaction.channel.id, hostingOrder.afterHostingSuccess(cart, appId));
      }

      await addProgressLine(interaction, progress, "Dados salvos com sucesso");

      // ── Atribuir cargo de cliente ──────────────────────────────────────────
      if (!isFree) {
        try {
          const cargoClienteId = safeDbGet(produto, `${productId}.roleId`, null) || safeDbGet(geral, "cargo_cliente", null);
          if (cargoClienteId) {
            const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
            if (member) {
              await member.roles.add(cargoClienteId).catch((err) => {
                console.warn("[COMPRAS] Não foi possível adicionar cargo de cliente:", err?.message || err);
              });
              await addProgressLine(interaction, progress, "Cargo de cliente atribuído com sucesso");
            }
          }
        } catch (err) {
          console.warn("[COMPRAS] Erro ao atribuir cargo de cliente:", err?.message || err);
        }
      }
      // ──────────────────────────────────────────────────────────────────────

      const inviteUrl = `https://discord.com/api/oauth2/authorize?client_id=${botClientId}&permissions=8&scope=bot%20applications.commands`;

      await interaction.editReply(
        makePanel({
          title: isFree ? "Bot de teste enviado" : "Bot enviado com sucesso",
          description: discordReady
            ? "A hospedagem iniciou a aplicação e a conexão com o Discord foi confirmada."
            : "A hospedagem iniciou a aplicação. A conexão com o Discord ainda está sendo confirmada.",
          sections: [
            [
              `**Nome:** ${validatedName.value || "—"}`,
              `**Plano:** ${planLabel}`,
              `**Bot ID:** \`${botClientId}\``,
              `**Linguagem:** ${detectedLanguage === "python" ? "Python" : "JavaScript"}`,
              `**MAIN:** \`${resolvedEntrypoint}\``,
              `**Expira em:** <t:${Math.floor(addTempo.valueOf() / 1000)}:f>`,
            ].join("\n"),
          ],
          rows: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setStyle(ButtonStyle.Link)
                .setLabel("Adicionar Bot")
                .setEmoji(`${getEmoji("bot") || "🤖"}`)
                .setURL(inviteUrl)
            ),
          ],
          footer: discordReady ? "-# Processo concluído com sucesso" : "-# A verificação do Discord continuará em segundo plano",
        })
      ).catch(() => {});

      try {
        const dmRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel("Adicionar Bot")
            .setEmoji(`${getEmoji("bot") || "🤖"}`)
            .setURL(inviteUrl)
        );

        await interaction.user.send(
          makePanel({
            title: isFree ? "Seu bot de teste foi enviado" : "Seu bot foi enviado",
            description: discordReady ? "Tudo certo. Seu bot foi preparado e conectado com sucesso." : "A hospedagem iniciou seu bot com sucesso. A confirmação do Discord continuará em segundo plano.",
            sections: [
              [
                `**${getEmoji("embed") || "📝"} Nome:** ${validatedName.value || "—"}`,
                `**${getEmoji("cardbox") || "📦"} Plano:** ${planLabel}`,
                `**${getEmoji("cloud") || "☁️"} Bot ID:** \`${botClientId}\``,
                `**${getEmoji("vscode") || "💻"} Linguagem:** ${detectedLanguage === "python" ? "Python" : "JavaScript"}`,
                `**${getEmoji("folder") || "📁"} MAIN:** \`${resolvedEntrypoint}\``,
                `**${getEmoji("time") || "🕒"} Expira em:** <t:${Math.floor(addTempo.valueOf() / 1000)}:f>`,
              ].join("\n"),
            ],
            rows: [dmRow],
            footer: "-# Sistema de Hospedagem",
          })
        ).catch(() => {});
      } catch {}

      const chanelLogs = await getOrCreateLogChannel(interaction.guild);

      const appLogRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel("Adicionar Bot")
          .setEmoji(`${getEmoji("bot") || "🤖"}`)
          .setURL(inviteUrl)
      );

      const appLogPayload = makePanel({
        title: isFree ? "Aplicação FREE criada" : "Nova aplicação paga criada",
        description: `Cliente: <@${interaction.user.id}>`,
        sections: [
          [
            `**${getEmoji("cardbox") || "📦"} Produto:** ${safeDbGet(produto, `${productId}.titulo`, "—")}`,
            `**${getEmoji("cardbox") || "📦"} Plano:** ${planLabel}`,
            `**${getEmoji("edit") || "✏️"} ID Aplicação:** \`${appId}\``,
            `**${getEmoji("embed") || "📝"} Nome:** ${validatedName.value || "—"}`,
            `**${getEmoji("robot") || "🤖"} Bot ID:** \`${botClientId}\``,
            `**${getEmoji("vscode") || "💻"} Linguagem:** ${detectedLanguage === "python" ? "Python" : "JavaScript"}`,
            `**${getEmoji("folder") || "📁"} MAIN:** \`${resolvedEntrypoint}\``,
            `**${getEmoji("time") || "🕒"} Expira em:** <t:${Math.floor(addTempo.valueOf() / 1000)}:f>`,
          ].join("\n"),
        ],
        rows: [appLogRow],
        footer: "-# Sistema de Hospedagem",
      });

      if (chanelLogs) {
        await chanelLogs.send(appLogPayload).catch(() => {});
      }

      // Log separado: aplicações pagas criadas vs. testes grátis criados
      await sendConfiguredLog(
        interaction.guild,
        isFree ? "log_teste_gratis_id" : "log_app_criada_id",
        appLogPayload
      );

      setTimeout(async () => {
        try {
          if (cartChannelId) {
            const ch = interaction.guild.channels.cache.get(cartChannelId);
            if (ch) await ch.delete().catch(() => {});
            safeDbDelete(carrinhos, cartChannelId);
          }
        } catch {}
      }, 15000);

      return { ok: true, appId };
    } catch (err) {
      const ref = `HST-${Date.now().toString(36).toUpperCase()}`;
      console.warn(`[${ref}] Hospedagem não concluída:`, hostingErrorDiagnostic(err));
      if (!remoteWriteAttempted) err.noRemoteWrite = true;
      await showHostingFailure(interaction, err, ref, { isFree, productId });
      try {
        if (outZipPath && fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
      } catch {}
      return { ok: false, error: err };
    }
  } catch (err) {
    const ref = `HST-${Date.now().toString(36).toUpperCase()}`;
    console.warn(`[${ref}] Hospedagem não concluída:`, hostingErrorDiagnostic(err));
    if (!remoteWriteAttempted) err.noRemoteWrite = true;
    await showHostingFailure(interaction, err, ref, { isFree, productId });
    try {
      if (outZipPath && fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
    } catch {}
    return { ok: false, error: err };
  }
}

// Extraída para o escopo do módulo (antes ficava dentro de execute()) para
// poder ser reaproveitada por outros comandos, como /aprovar-carrinho, sem
// duplicar a lógica de "liberar o carrinho para o envio dos dados da app".
// Não depende de nada local a execute() — só dos parâmetros recebidos e de
// funções/DBs já no escopo do módulo.
async function compraAprovada(msg, idProduto, userid, clientArg, interactionArg) {
  try {
    const cart = carrinhos.get(interactionArg.channel.id) || {};
    const selectedPlan = getSelectedPlan(interactionArg.channel.id, idProduto);
    const shownPlan = cart.planLabel || selectedPlan.label;
    const shownPrice = Number.isFinite(Number(cart.valor)) ? Number(cart.valor) : selectedPlan.price;

    await msg.edit(
      makePanel({
        title: "Pagamento aprovado",
        description: "Pagamento confirmado. Agora envie os dados da aplicação para concluir a hospedagem.",
        sections: [
          [
            `**${getEmoji("cardbox") || "📦"} Produto:** ${safeDbGet(produto, `${idProduto}.titulo`, "—")}`,
            `**${getEmoji("cardbox") || "📦"} Plano:** ${shownPlan} (${cart.planDays || selectedPlan.short} dia(s))`,
            `**${getEmoji("dollar") || "💳"} Valor:** ${brl(shownPrice)}`,
            "",
            "Clique no botão abaixo e envie:",
            "• Nome da aplicação",
            "• ID do servidor",
            "• Token do bot",
          ].join("\n"),
        ],
        rows: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`${userid}_${idProduto}_enviarbuteco`)
              .setLabel("Enviar dados da aplicação")
              .setEmoji(`${getEmoji("arrow") || "➡️"}`)
              .setStyle(ButtonStyle.Secondary)
          ),
        ],
        footer: "-# Envie os dados para finalizar a hospedagem",
      })
    );
    return true;
  } catch (err) {
    console.error("Erro ao preparar etapa de hospedagem:", err);
    return false;
  }
}


async function openCartForProduct(interaction, productId, initialPlanKey = "mensal") {
  return withKeyLock(`cart-create:${interaction.user.id}`, () => openCartForProductUnlocked(interaction, productId, initialPlanKey));
}

async function openCartForProductUnlocked(interaction, productId, initialPlanKey = "mensal") {
  const id = String(productId || "").trim();
  const existing = await findOpenCartThread(interaction);
  if (existing) {
    const payload = makePanel({
      title: "Carrinho já aberto",
      description: "Você já possui um carrinho aberto.",
      rows: [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel("Ir para o carrinho").setURL(existing.url).setStyle(ButtonStyle.Link))],
      ephemeral: true,
    });
    if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => interaction.followUp(payload).catch(() => {}));
    else await interaction.reply(payload).catch(() => {});
    return;
  }

  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ ephemeral: true }).catch(() => {});
  }

  const infoProduto = safeDbGet(produto, id, null);
  if (!infoProduto) {
    const payload = makeSimpleReply(["Produto não encontrado."], true);
    if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => interaction.followUp(payload).catch(() => {}));
    else await interaction.reply(payload).catch(() => {});
    return;
  }

  const plans = getProductPlans(id);
  const selectedPlanKey = plans[initialPlanKey] ? initialPlanKey : (plans.mensal ? "mensal" : Object.keys(plans)[0]);
  if (!selectedPlanKey) {
    const payload = makeSimpleReply(["Este produto não possui planos disponíveis."], true);
    if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => interaction.followUp(payload).catch(() => {}));
    else await interaction.reply(payload).catch(() => {});
    return;
  }

  const painelChannel = interaction.channel;
  if (!painelChannel || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(painelChannel.type)) {
    const payload = makeSimpleReply(["Este painel precisa estar em um canal de texto para permitir a criação de tópicos."], true);
    if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => interaction.followUp(payload).catch(() => {}));
    else await interaction.reply(payload).catch(() => {});
    return;
  }

  let channel = await painelChannel.threads.create({
    name: `🛒・${interaction.user.username}`.slice(0, 100),
    type: ChannelType.PrivateThread,
    autoArchiveDuration: 1440,
    invitable: false,
    reason: `Carrinho de compra de ${interaction.user.tag}`,
  }).catch((err) => {
    console.error("[CARRINHO] Erro ao criar tópico privado:", err?.message || err);
    return null;
  });

  if (!channel) {
    try {
      const seedMsg = await painelChannel.send({
        content: `${getEmoji("loading") || "⏳"}`,
        flags: MessageFlags.SuppressNotifications,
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
    const payload = makeSimpleReply(["Não foi possível criar o tópico do carrinho."], true);
    if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => interaction.followUp(payload).catch(() => {}));
    else await interaction.reply(payload).catch(() => {});
    return;
  }

  const selectedPlan = plans[selectedPlanKey];
  safeDbSet(carrinhos, `${channel.id}.valor`, Number(selectedPlan?.price ?? infoProduto.valor ?? 0));
  safeDbSet(carrinhos, `${channel.id}.status`, "carregando");
  safeDbSet(carrinhos, `${channel.id}.selectedPlan`, selectedPlanKey);
  safeDbSet(carrinhos, `${channel.id}.productId`, id);
  safeDbSet(carrinhos, `${channel.id}.buyerId`, interaction.user.id);

  sendConfiguredLog(
    interaction.guild,
    "log_carrinho_id",
    makePanel({
      title: `${getEmoji("cart") || "🛒"} Carrinho Criado`,
      description: `Comprador: <@${interaction.user.id}>`,
      sections: [[
        `**${getEmoji("cardbox") || "📦"} Produto:** ${safeDbGet(produto, `${id}.titulo`, id)}`,
        `**${getEmoji("config2") || "📋"} Plano:** ${selectedPlan?.label || selectedPlanKey}`,
        `**${getEmoji("dollar") || "💵"} Valor:** ${brl(selectedPlan?.price ?? infoProduto.valor)}`,
        `**${getEmoji("embed") || "📋"} Tópico:** ${channel}`,
      ].join("\n")],
      footer: "-# Log automático de carrinhos.",
    })
  ).catch(() => {});

  const idsParaAdicionar = await getStaffAndPermsUserIds(interaction.guild);
  const extraIds = [...idsParaAdicionar].filter((uid) => uid !== interaction.user.id);
  await addUsersToCartThread(channel, [interaction.user.id, ...extraIds]);
  const successPayload = makePanel({
    title: "Carrinho criado com sucesso!",
    description: `**${selectedPlan?.label || "Plano"}** selecionado. Clique abaixo para continuar.`,
    rows: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel("Ir para o carrinho").setEmoji(`${getEmoji("arrow") || "➡️"}`).setURL(channel.url).setStyle(ButtonStyle.Link)
    )],
    ephemeral: true,
  });
  if (interaction.deferred || interaction.replied) await interaction.editReply(successPayload).catch(() => interaction.followUp(successPayload).catch(() => {}));
  else await interaction.reply(successPayload).catch(() => {});

  await channel.send(buildCartPanel({
    guild: interaction.guild,
    user: interaction.user,
    productId: id,
    channelId: channel.id,
    extraMemberIds: extraIds,
  })).catch(() => {});
}

module.exports = {
  name: "interactionCreate",
  buildCartPanel,
  createHostedApp,
  findOpenCartThread,
  cleanupCartsOnStartup,
  getStaffAndPermsUserIds,
  addUsersToCartThread,
  compraAprovada,
  sendConfiguredLog,
  makePanel,
  getSelectedPlan,
  async execute(interaction, client) {
    // Isso evita conflito com outros handlers de interactionCreate (ex: interactionCreate.js)
    const _cid = interaction.customId ?? "";
    const _isComprasButton =
      _cid.endsWith("_comprar") ||
      _cid.startsWith("planinfo:") ||
      _cid.startsWith("planpick:") ||
      _cid.endsWith("_finalizarpedido") ||
      _cid.endsWith("_free") ||
      _cid.endsWith("_pixmanual") ||
      _cid.startsWith("pixmanual_qrcode_") ||
      _cid.startsWith("pixmanual_cpc_") ||
      (!_cid.startsWith("testegratis_") && _cid.endsWith("_cancelar")) ||
      _cid.endsWith("_enviarbuteco");
    const _isComprasSelect = (!_cid.startsWith("testegratis_") && _cid.endsWith("_selectplano")) || _cid.startsWith("planbuy:");
    const _isComprasModal =
      _cid.endsWith("_modalenvbuteco") ||
      (_cid.startsWith("free_") && _cid.endsWith("_modal"));

    if (interaction.isButton() && !_isComprasButton) return;
    if (interaction.isStringSelectMenu() && !_isComprasSelect) return;
    if (interaction.isModalSubmit() && !_isComprasModal) return;
    // ────────────────────────────────────────────────────────────────

    try {
      if (interaction.isStringSelectMenu()) {
        const customId = interaction.customId ?? "";

        if (customId.startsWith("planbuy:")) {
          const productId = customId.split(":")[1] || "";
          const planKey = interaction.values?.[0];
          // O select público não deve ficar visualmente selecionado depois do
          // clique. Responder primeiro evita timeout enquanto o checkout abre.
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const plans = getProductPlans(productId);
          if (!Object.prototype.hasOwnProperty.call(plans, planKey)) {
            return interaction.editReply(makeSimpleReply(["Plano inválido."], true));
          }
          try {
            const { buildPublicPlanComponents } = require("../../slashCommands/panel.js");
            void interaction.message.edit({
              components: buildPublicPlanComponents(productId),
            }).catch((error) => {
              console.warn(`[PLAN SELECT] Não foi possível limpar o menu público ${productId}:`, error?.code || error?.name || "ERROR");
            });
          } catch (error) {
            console.warn(`[PLAN SELECT] Não foi possível preparar o menu público ${productId}:`, error?.code || error?.name || "ERROR");
          }
          await openCartForProduct(interaction, productId, planKey);
          return;
        }

        if (customId.endsWith("_selectplano")) {
          const channelId = customId.split("_")[0];
          const productId = customId.split("_")[1];
          const planKey = interaction.values?.[0];

          const plans = getProductPlans(productId);
          if (!plans[planKey]) {
            return interaction.reply(
              makeSimpleReply(["Plano inválido."], true)
            ).catch(() => {});
          }

          safeDbSet(carrinhos, `${channelId}.selectedPlan`, planKey);

          await interaction.update(
            buildCartPanel({
              guild: interaction.guild,
              user: interaction.user,
              productId,
              channelId,
            })
          ).catch(() => {});
          return;
        }
      }

      if (interaction.isButton()) {
        const customId = interaction.customId ?? "";

        if (customId.startsWith("planpick:")) {
          const [, productId, planKey] = customId.split(":");
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const plans = getProductPlans(productId);
          if (!Object.prototype.hasOwnProperty.call(plans, planKey)) {
            return interaction.editReply(makeSimpleReply(["Este plano não está mais disponível. Atualize a publicação."], true));
          }
          await openCartForProduct(interaction, productId, planKey);
          return;
        }

        if (customId.startsWith("planinfo:")) {
          // Confirma o clique antes de consultar o catálogo; respostas tardias
          // fazem o Discord mostrar "O aplicativo não respondeu".
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          try {
            const productId = customId.slice("planinfo:".length);
            const data = safeDbGet(produto, productId, {}) || {};
            const isRobux = String(data.profileKey || "").toLowerCase() === "robux" || ["valtrex-buxx", "safe-robux"].includes(productId);
            const { planInfoText } = require("../../slashCommands/panel.js");
            const plans = Object.values(getProductPlans(productId)).filter((plan) => Number(plan?.price || 0) > 0);
            const formatPrice = (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value) || 0);
            const lines = plans.slice(0, 8).map((plan) => `• **${String(plan.label || "Plano").slice(0, 48)}** · ${plan.days} dia(s) · ${formatPrice(plan.price)}`);
            if (plans.length > 8) lines.push(`• Mais ${plans.length - 8} plano(s) no menu de compra.`);
            await interaction.editReply({
              ...makePanel({
                title: `${getEmoji("robot") || "🤖"} ${isRobux ? "Valtrexbuxx" : "Valtrexsallers"}`,
                description: planInfoText(isRobux ? "robux" : "sales", data.planPublicInfo),
                sections: [`### ${getEmoji("cart") || "🛒"} Planos disponíveis\n${lines.join("\n") || "Nenhum plano disponível."}`],
                footer: "Escolha um plano na publicação de compra. A disponibilidade e as integrações dependem da configuração da loja.",
              }),
              allowedMentions: { parse: [] },
            });
          } catch (error) {
            console.warn("[PLAN INFO] Não foi possível abrir os detalhes:", error?.code || error?.name || "ERROR");
            await interaction.editReply({ content: "Não consegui abrir os detalhes agora. Tente novamente em instantes.", components: [] }).catch(() => {});
          }
          return;
        }

        if (customId.endsWith("_comprar")) {
          const id = customId.slice(0, -"_comprar".length);
          await openCartForProduct(interaction, id, "mensal");
          return;
        }

        if (customId.endsWith("_finalizarpedido")) {
          await safeDeferUpdate(interaction);
          const idcanal = customId.split("_")[0];
          const idProduto = customId.split("_")[1];
          const selectedPlan = getSelectedPlan(idcanal, idProduto);
          if (!(Number(selectedPlan.price) > 0)) {
            await interaction.followUp({ content: "Este plano foi removido ou não possui preço válido. Abra o painel de planos novamente.", flags: MessageFlags.Ephemeral }).catch(() => {});
            return;
          }

          const manualEnabled = geral.get("pay_pix_manual_enabled") !== false;
          const provider = checkoutProvider(geral);
          const magnusEnabled = provider === "magnuspay" && geral.get("pay_magnus_enabled") === true && magnuspay.isConfigured();
          const wyvEnabled = provider === "wyvpay" && wyvpay.isConfigured();
          const hasPayment = magnusEnabled || wyvEnabled || (provider === "manual" && manualEnabled && !!getPixKey()) || (provider === "imap" && imapReceipts.isConfigured() && !!getPixKey());

          const agora = new Date();
          agora.setMinutes(agora.getMinutes() + 10);
          const time = Math.floor(agora.getTime() / 1000);

          const paymentRow = new ActionRowBuilder();
          if (hasPayment) {
            paymentRow.addComponents(
              new ButtonBuilder()
                .setCustomId(`${idProduto}_pixmanual`)
                .setLabel(provider === "imap" ? "Pagar via Pix • IMAP" : "Pagar via Pix")
                .setEmoji(`${getEmoji("arrow") || "➡️"}`)
                .setStyle(ButtonStyle.Secondary)
            );
          }
          paymentRow.addComponents(
            new ButtonBuilder()
              .setCustomId(`${idcanal}_cancelar`)
              .setEmoji(`${getEmoji("negative") || "❌"}`)
              .setStyle(ButtonStyle.Secondary)
          );

          await interaction.message.edit(
            makePanel({
              title: `${interaction.guild.name} | Sistema de Compra`,
              description: hasPayment
                ? "Escolha a forma de pagamento abaixo para continuar."
                : `${getEmoji("wrong") || "❌"} Nenhuma forma de pagamento está ativa e configurada no momento.`,
              sections: [
                [
                  `**${getEmoji("cardbox") || "📦"} Produto:** ${safeDbGet(produto, `${idProduto}.titulo`, "—")}`,
                  `**${getEmoji("cardbox") || "📦"} Plano:** ${selectedPlan.label} (${selectedPlan.short})`,
                  `**${getEmoji("dollar") || "💳"} Valor:** ${brl(selectedPlan.price)}`,
                  `**${getEmoji("time") || "🕒"} Expira em:** <t:${time}:f> (<t:${time}:R>)`,
                ].join("\n"),
              ],
              rows: [paymentRow],
              footer: hasPayment ? "-# Métodos ativos são controlados pelo /panel" : "-# Configure e ative um método em /panel → Pagamentos",
            })
          ).catch(() => {});
          return;
        }

        if (customId.endsWith("_free")) {
          const parts = customId.split("_");
          const productId = parts[1];

          if (safeDbGet(freeplan, interaction.user.id, false)) {
            await interaction.reply(
              makeSimpleReply(["Você já resgatou seu plano grátis."], true)
            );
            return;
          }

          const modal = new ModalBuilder()
            .setCustomId(`free_${productId}_modal`)
            .setTitle("Resgatar Plano Grátis");

          const nome = new TextInputBuilder()
            .setCustomId("nome")
            .setLabel("Nome da aplicação")
            .setPlaceholder("Nome desejado para aplicação")
            .setRequired(true)
            .setStyle(TextInputStyle.Short);

          const server = new TextInputBuilder()
            .setCustomId("server")
            .setLabel("ID do Servidor")
            .setPlaceholder("123456789012345678")
            .setRequired(true)
            .setStyle(TextInputStyle.Short);

          const token = new TextInputBuilder()
            .setCustomId("token")
            .setLabel("Token do bot")
            .setPlaceholder("Cole aqui o token do seu bot")
            .setRequired(true)
            .setStyle(TextInputStyle.Paragraph);

          modal.addComponents(
            new ActionRowBuilder().addComponents(nome),
            new ActionRowBuilder().addComponents(server),
            new ActionRowBuilder().addComponents(token)
          );

          return interaction.showModal(modal);
        }

        if (customId.endsWith("_pixmanual")) {
          await safeDeferUpdate(interaction);
          return withKeyLock(`cart:${interaction.channelId}`, async () => {
          const existing = safeDbGet(carrinhos, interaction.channelId, {});
          if (String(existing.status || "").startsWith("approved") || (existing.transactionId && Number(existing.paymentExpiresAt) > Date.now())) {
            await interaction.followUp({ content: "Este pedido já foi aprovado ou possui uma cobrança em aberto. Use os botões da cobrança existente.", flags: MessageFlags.Ephemeral }).catch(() => {});
            return;
          }


          const manualEnabled = geral.get("pay_pix_manual_enabled") !== false;
          const provider = checkoutProvider(geral);
          const useMagnus = provider === "magnuspay" && geral.get("pay_magnus_enabled") === true && magnuspay.isConfigured();
          const useWyvPay = provider === "wyvpay" && wyvpay.isConfigured();
          const useImap = provider === "imap" && imapReceipts.isConfigured();
          const canUseManual = ((provider === "manual" && manualEnabled) || useImap) && !!getPixKey();

          if (!useMagnus && !useWyvPay && !canUseManual) {
            await interaction.followUp({
              content: `${getEmoji("wrong") || "❌"} **Nenhuma forma de pagamento está ativa e configurada.** Abra \`/panel → Pagamentos\` para configurar/ativar PIX ou MagnusPay.`,
              ephemeral: true,
            }).catch(() => {});
            return;
          }

          const idProduto = customId.split("_")[0];
          const selectedPlan = getSelectedPlan(interaction.channel.id, idProduto);
          const price = Number(selectedPlan.price || 0);
          if (!Number.isFinite(price) || price <= 0) {
            await interaction.followUp({ content: "Preço do plano inválido. Avise o suporte.", flags: MessageFlags.Ephemeral });
            return;
          }
          const titulo = safeDbGet(produto, `${idProduto}.titulo`, "Produto");
          const buyerId = interaction.user.id;
          const channelId = interaction.channel.id;

          // Usa o copia e cola configurado no config.json; fallback para payload gerado
          const configCopiaECola = (_config.pix_copia_e_cola || "").trim();
          const pixData = getManualPixData({
            amount: price,
            productTitle: titulo,
            userId: buyerId,
          });
          // Sobrescreve o copia e cola com o valor do config.json se preenchido
          if (configCopiaECola && !useImap) pixData.copiaECola = configCopiaECola;

          let transactionId = pixData.txid;
          let copiaECola = pixData.copiaECola;
          let qrCodeUrl = null;
          let qrCodeBase64 = null;
          let wyvpayOk = false;
          let magnusOk = false;

          if (useMagnus) {
            try {
              const charge = await magnuspay.createPayment({
                amount: price,
                payerName: interaction.user.username || "Cliente",
                description: `${titulo} • ${selectedPlan.label}`,
                feeToCustomer: geral.get("magnus_fee_to_customer") === true,
              });
              transactionId = charge.transactionId;
              copiaECola = charge.copyPaste || copiaECola;
              qrCodeUrl = charge.qrCodeUrl || null;
              qrCodeBase64 = charge.qrCodeBase64 || null;
              magnusOk = Boolean(transactionId && charge.copyPaste);
            } catch (err) {
              console.error("[COMPRAS] Erro ao criar cobrança MagnusPay:", err.message);
              magnusOk = false;
            }
          }

          if (!magnusOk && useWyvPay) {
            try {
              const charge = await wyvpay.createPixCharge({
                amount: price,
                payerName: interaction.user.username || "Cliente",
                payerDocument: "00000000000",
                externalReference: `CARRINHO-${channelId}`,
              });

              transactionId = charge.transactionId;
              copiaECola = charge.copyPaste || copiaECola;
              qrCodeUrl = charge.qrCodeUrl;
              qrCodeBase64 = charge.qrCodeBase64;
              wyvpayOk = true;
            } catch (err) {
              console.error("[COMPRAS] Erro ao criar cobrança WyvPay, usando Pix manual:", err.message);
              wyvpayOk = false;
            }
          }

          if (!magnusOk && !wyvpayOk && !canUseManual) {
            await interaction.followUp({
              content: `${getEmoji("wrong") || "❌"} O gateway automático não respondeu e o PIX manual está desativado. Nenhuma cobrança manual foi criada.`,
              ephemeral: true,
            }).catch(() => {});
            return;
          }

          // Grava o snapshot da cobrança em uma operação para que o restart não
          // encontre metade dos campos do pedido.
          carrinhos.set(channelId, {
            ...(carrinhos.get(channelId) || {}),
            valor: price,
            status: "pending_manual",
            paymentMethod: magnusOk ? "magnuspay" : (wyvpayOk ? "wyvpay" : (useImap ? "imap" : "pix_manual")),
            paymentCreatedAt: Date.now(),
            paymentExpiresAt: Date.now() + 10 * 60000,
            paymentMessageId: interaction.message.id,
            pix_key: getPixKey(), pix_copia: copiaECola,
            transactionId, qrCodeUrl, qrCodeBase64,
            selectedPlan: selectedPlan.key,
            planDays: Number(selectedPlan.days || 0),
            planLabel: String(selectedPlan.label || ""),
            buyerId, productId: idProduto,
          });

          // Monitoramento automático MagnusPay
          if (magnusOk) {
            cartMagnusMonitors.get(channelId)?.();
            const cancelMonitor = magnuspay.monitorPayment(transactionId, {
              onPaid: async () => {
                cartMagnusMonitors.delete(channelId);
                const result = await cartFinalization.getService().finalize({ cartId: channelId, method: "magnuspay", transactionId }, client);
                if (!result.ok || !result.delivery?.ok) console.error(`[COMPRAS] MagnusPay ${channelId}:`, result.reason || result.delivery?.reason || "falha de finalização");
              },
              onExpired: () => cartMagnusMonitors.delete(channelId),
            });
            cartMagnusMonitors.set(channelId,cancelMonitor);
          }

          // 🔄 Monitoramento automático: assim que a WyvPay confirmar o pagamento,
          // a compra é aprovada sozinha, sem precisar de um admin clicar em nada.
          if (wyvpayOk) {
            cartWyvPayMonitors.get(channelId)?.();

            const cancelMonitor = wyvpay.monitorPixTransaction(transactionId, {
              onPaid: async () => {
                cartWyvPayMonitors.delete(channelId);
                const result = await cartFinalization.getService().finalize({ cartId: channelId, method: "wyvpay", transactionId }, client);
                if (!result.ok || !result.delivery?.ok) {
                  console.error(`[COMPRAS] WyvPay ${channelId}:`, result.reason || result.delivery?.reason || "falha de finalização");
                  return;
                }
                if (result.newlyApproved) await sendConfiguredLog(
                  interaction.guild,
                  "log_carrinho_id",
                  makePanel({
                    title: `${getEmoji("correct") || "✅"} Carrinho Aprovado (Automático)`,
                    description: `Comprador: <@${buyerId}>`,
                    sections: [
                      [
                        `**${getEmoji("cardbox") || "📦"} Produto:** ${safeDbGet(produto, `${idProduto}.titulo`, idProduto)}`,
                        `**${getEmoji("robot") || "🤖"} Aprovado por:** WyvPay (automático)`,
                        `**${getEmoji("embed") || "📋"} Canal:** <#${channelId}>`,
                      ].join("\n"),
                    ],
                    footer: "-# Log automático de carrinhos.",
                  })
                ).catch(err => console.error(`[COMPRAS] Log WyvPay ${channelId}:`, err));
              },
              onExpired: () => {
                cartWyvPayMonitors.delete(channelId);
              },
            });

            cartWyvPayMonitors.set(channelId, cancelMonitor);
          }

          const agora = new Date();
          agora.setMinutes(agora.getMinutes() + 10);
          const time = Math.floor(agora.getTime() / 1000);

          const actionRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`pixmanual_qrcode_${transactionId}`)
              .setLabel("Qr Code")
              .setEmoji(`${getEmoji("carteira") || "💼"}`)
              .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
              .setCustomId(`pixmanual_cpc_${transactionId}`)
              .setLabel("Pix copia e cola")
              .setEmoji(`${getEmoji("pix") || "💠"}`)
              .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
              .setCustomId(`${channelId}_cancelar`)
              .setEmoji(`${getEmoji("negative") || "❌"}`)
              .setStyle(ButtonStyle.Secondary)
          );

          await interaction.message.edit(
            makePanel({
              title: `${interaction.guild.name} | Sistema de Compra`,
              description: `${interaction.user}\n\nSeu pagamento Pix foi gerado. Use os botões abaixo.`,
              sections: [
                [
                  `**${getEmoji("cardbox") || "📦"} Produto:** ${titulo}`,
                  `**${getEmoji("cardbox") || "📦"} Plano:** ${selectedPlan.label} (${selectedPlan.short})`,
                  `**${getEmoji("dollar") || "💳"} Valor:** ${brl(price)}`,
                  `**${getEmoji("time") || "🕒"} Expira em:** <t:${time}:f> (<t:${time}:R>)`,
                  "",
                  "**Importante**",
                  provider === "manual" ? "Após pagar, aguarde a conferência da equipe." : (useImap ? "A confirmação depende do aviso bancário com valor e identificador do pedido. Se não houver confirmação, solicite conferência à equipe." : "Assim que o pagamento for confirmado, sua compra será aprovada automaticamente."),
                ].join("\n"),
              ],
              rows: [actionRow],
              footer: provider === "manual" ? "-# Pix com conferência manual" : "-# Aguardando confirmação do pagamento",
            })
          ).catch(() => {});
          return;
          });
        }

        if (customId.startsWith("pixmanual_qrcode_")) {
          const buyerId = safeDbGet(carrinhos, `${interaction.channel.id}.buyerId`, "");
          if (interaction.user.id !== buyerId) {
            return interaction.reply(
              makeSimpleReply(["Apenas o comprador pode usar esse botão."], true)
            ).catch(() => {});
          }

          // ⚠️ NÃO usar deferUpdate aqui — usamos reply ephemeral direto
          // para poder enviar arquivo (QR Code) de forma ephemeral

          // Sempre gera nosso próprio QR (alta qualidade, sem logo/marca) a
          // partir do payload Pix. Nunca usa a imagem pronta da WyvPay (que
          // pode vir com marca/logo do adquirente).
          const staticUrl = (_config.pix_qrcode_url || "").trim();
          const pixCopia  = safeDbGet(carrinhos, `${interaction.channel.id}.pix_copia`, "")
            || (_config.pix_copia_e_cola || "").trim()
            || getPixKey();

          try {
            if (pixCopia) {
              const qrBuffer = await generateQrPngBuffer(pixCopia);
              const attachment = new AttachmentBuilder(qrBuffer, { name: "qrcode.png" });
              await interaction.reply({
                content: "**QR Code do pagamento:**",
                files: [attachment],
                flags: 64,
              });
            } else if (staticUrl) {
              // QR Code estático configurado no config.json
              const attachment = new AttachmentBuilder(staticUrl, { name: "qrcode.png" });
              await interaction.reply({
                content: "**QR Code do pagamento:**",
                files: [attachment],
                flags: 64,
              });
            } else {
              await interaction.reply({
                content: [
                  "**🔲 QR Code**",
                  "Use o Pix copia e cola para pagar.",
                  `**Chave Pix:** \`${getPixKey()}\``,
                ].join("\n"),
                flags: 64,
              });
            }
          } catch (err) {
            console.error("[COMPRAS] Erro ao enviar QR Code:", err);
            await interaction.followUp({
              content: `${getEmoji("wrong") || "❌"} Erro ao exibir QR Code: ${err.message}`,
              ephemeral: true,
            }).catch(() => {});
          }

          return;
        }

        if (customId.startsWith("pixmanual_cpc_")) {
          const buyerId = safeDbGet(carrinhos, `${interaction.channel.id}.buyerId`, "");
          if (interaction.user.id !== buyerId) {
            return interaction.reply(
              makeSimpleReply(["Apenas o comprador pode usar esse botão."], true)
            ).catch(() => {});
          }

          // Usa o copia e cola real da cobrança (dinâmico da WyvPay quando
          // disponível; senão o configurado no config.json)
          const copiaECola = safeDbGet(carrinhos, `${interaction.channel.id}.pix_copia`, "")
            || (_config.pix_copia_e_cola || "").trim()
            || getPixKey();

          return interaction.reply({
            content: [
              `${copiaECola}`,
              "",
            ].join("\n"),
            flags: 64,
          }).catch(() => {});
        }

        if (customId.endsWith("_cancelar")) {
          const cancelChannelId = interaction.channelId;
          return withKeyLock(`cart:${cancelChannelId}`, async () => {
          const cart = carrinhos.get(cancelChannelId);
          if (!cart) return interaction.reply({ content: "Este pedido já foi encerrado.", flags: MessageFlags.Ephemeral });
          const { canApprove } = require("../../slashCommands/aprovar-carrinho.js");
          if (interaction.user.id !== cart.buyerId && !canApprove(interaction)) {
            return interaction.reply({ content: "Somente o comprador ou a equipe autorizada pode cancelar este pedido.", flags: MessageFlags.Ephemeral });
          }
          if (cartFinalization.isApproved(cart) || cart.transactionId) {
            return interaction.reply({ content: "Este pedido já tem pagamento iniciado ou confirmado. A equipe deve conferir o pagamento antes de encerrá-lo.", flags: MessageFlags.Ephemeral });
          }
          carrinhos.set(cancelChannelId, { ...cart, status: "cancelled", cancelledBy: interaction.user.id, cancelledAt: Date.now() });
          await interaction.reply({ content: "Pedido cancelado.", flags: MessageFlags.Ephemeral });
          await sendConfiguredLog(
              interaction.guild,
              "log_carrinho_id",
              makePanel({
                title: `${getEmoji("wrong") || "❌"} Carrinho Cancelado`,
                description: `Comprador: <@${cart.buyerId}>`,
                sections: [
                  [
                    `**${getEmoji("cardbox") || "📦"} Produto:** ${safeDbGet(produto, `${cart.productId}.titulo`, cart.productId)}`,
                    `**${getEmoji("dev") || "👤"} Cancelado por:** <@${interaction.user.id}>`,
                  ].join("\n"),
                ],
                footer: "-# Log automático de carrinhos.",
              })
            ).catch(error => console.error(`[CARRINHO ${cancelChannelId}] Falha no log de cancelamento:`, error));
          cartWyvPayMonitors.get(cancelChannelId)?.();
          cartWyvPayMonitors.delete(cancelChannelId);
          cartMagnusMonitors.get(cancelChannelId)?.();
          cartMagnusMonitors.delete(cancelChannelId);
          try { await interaction.channel.delete(); }
          catch (error) { console.error(`[CARRINHO ${cancelChannelId}] Pedido cancelado, mas tópico não foi excluído:`, error); }
          });
        }

        if (customId.endsWith("_enviarbuteco")) {
          const parts = customId.split("_");
          const ownerId = parts[0];
          if (interaction.user.id !== ownerId) return safeDeferUpdate(interaction);

          const ide = parts[1];
          if (!paidCartForSetup(interaction, ide)) {
            return interaction.reply({ content: "Este pedido não está liberado para outro envio. Confira a Central de Comando ou informe ao suporte o código da tentativa pendente.", flags: MessageFlags.Ephemeral });
          }
          const modal = new ModalBuilder()
            .setCustomId(`${ide}_modalenvbuteco`)
            .setTitle("Hospedar Aplicação");

          const nome = new TextInputBuilder()
            .setCustomId("nome")
            .setLabel("Nome da aplicação")
            .setPlaceholder("Nome desejado para aplicação")
            .setRequired(true)
            .setStyle(TextInputStyle.Short);

          const server = new TextInputBuilder()
            .setCustomId("server")
            .setLabel("ID do Servidor")
            .setPlaceholder("123456789012345678")
            .setRequired(true)
            .setStyle(TextInputStyle.Short);

          const token = new TextInputBuilder()
            .setCustomId("token")
            .setLabel("Token do bot")
            .setPlaceholder("Cole aqui o token do seu bot")
            .setRequired(true)
            .setStyle(TextInputStyle.Paragraph);

          modal.addComponents(
            new ActionRowBuilder().addComponents(nome),
            new ActionRowBuilder().addComponents(server),
            new ActionRowBuilder().addComponents(token)
          );

          return interaction.showModal(modal);
        }
      }

      if (interaction.isModalSubmit()) {
        if (interaction.customId.endsWith("_modalenvbuteco")) {
          const nome = interaction.fields.getTextInputValue("nome");
          const serverId = interaction.fields.getTextInputValue("server");
          const botToken = interaction.fields.getTextInputValue("token");
          const id = interaction.customId.split("_")[0];

          const approvedCart = paidCartForSetup(interaction, id);
          if (!approvedCart) {
            return interaction.reply({ content: "Este pedido não está liberado para outro envio. Confira a Central de Comando ou informe ao suporte o código da tentativa pendente.", flags: MessageFlags.Ephemeral });
          }

          const selectedPlan = getSelectedPlan(interaction.channel.id, id);
          const paidDays = Number(approvedCart.planDays);

          await createHostedApp({
            interaction,
            client,
            productId: id,
            nome,
            serverId,
            botToken,
            isFree: false,
            durationDays: Number.isFinite(paidDays) && paidDays > 0 ? paidDays : selectedPlan.days,
            durationMinutes: null,
            planLabel: String(approvedCart.planLabel || selectedPlan.label || "Mensal"),
            requireApprovedCart: true,
          });

          return;
        }

        if (interaction.customId.startsWith("free_") && interaction.customId.endsWith("_modal")) {
          const productId = interaction.customId.split("_")[1];
          const nome = interaction.fields.getTextInputValue("nome");
          const serverId = interaction.fields.getTextInputValue("server");
          const botToken = interaction.fields.getTextInputValue("token");

          if (safeDbGet(freeplan, interaction.user.id, false)) {
            await interaction.reply(
              makeSimpleReply(["Você já resgatou seu plano grátis."], true)
            );
            return;
          }

          const result = await createHostedApp({
            interaction,
            client,
            productId,
            nome,
            serverId,
            botToken,
            isFree: true,
            durationDays: 0,
            durationMinutes: 900,
            planLabel: "Teste grátis 15 horas",
          });

          if (result?.ok) {
            safeDbSet(freeplan, interaction.user.id, true);
          }

          return;
        }
      }
    } catch (err) {
      console.error("Erro no interactionCreate:", err);
    }
  },
};
