"use strict";

const {
  SlashCommandBuilder,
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
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ChannelSelectMenuBuilder,
  RoleSelectMenuBuilder,
  ChannelType,
  ActivityType,
} = require("discord.js");

// ─── Aparência do painel ──────────────────────────────────────────────────────
const PANEL_COLOR = null; // sem barra lateral/accent color no Manager
const PANEL_IMAGE = "https://i.imgur.com/slHt3aX.jpeg";

const { geral, infoapps, perms, produto, carrinhos, expiracao } = require("../functions/databases.js");
const { getEmoji, syncEmojis, MANAGER_PRIORITY } = require("../functions/emojis.js");
const { getProductPlans, generateKeys } = require("../functions/keySystem.js");
const { isAdminUser } = require("../functions/adminAuth.js");
const secretStore = require("../functions/secrets.js");
const shardcloud = require("../functions/shardcloud.js");
const managedProfiles = require("../functions/managedProfiles.js");
const infraStats = require("../functions/infraStats.js");
const { resolveCloudEnabled } = require("../functions/cloudAccess.js");
const { withKeyLock } = require("../functions/asyncLocks.js");

// ─── Emojis dinâmicos ─────────────────────────────────────────────────────────
function buildE() {
  return {
    arrow:     getEmoji("arrow")      || "➡️",
    banco:     getEmoji("bank")       || "🏦",
    bot:       getEmoji("robot")      || "🤖",
    carrinho:  getEmoji("cart")       || "🛒",
    cloud:     getEmoji("cloud")      || "☁️",
    image:     getEmoji("image")      || "🖼️",
    link:      getEmoji("link")       || "🔗",
    carteira:  getEmoji("wallet")     || "👛",
    config:    getEmoji("config")     || "⚙️",
    desligado: getEmoji("off")        || "🔴",
    dev:       getEmoji("role")       || "👑",
    diretorio: getEmoji("dir")        || "📁",
    dollar:    getEmoji("dollar")     || "💵",
    ligado:    getEmoji("on")         || "🟢",
    negativo:  getEmoji("wrong")      || "❌",
    edit:      getEmoji("edit")       || "✏️",
    pix:       getEmoji("pix")        || "💠",
    warn:      getEmoji("warn")       || "⚠️",
    plus:      getEmoji("plus")       || "➕",
    minus:     getEmoji("minus")      || "➖",
    delete:    getEmoji("delete")     || "🗑️",
    search:    getEmoji("search")     || "🔍",
    settings:  getEmoji("settings")   || "⚙️",
    shield:    getEmoji("shield")     || "🛡️",
    check:     getEmoji("correct")    || "✅",
    member:    getEmoji("member")     || "👤",
    lock:      getEmoji("lock")       || "🔒",
    reload:    getEmoji("reload")     || "🔄",
    ticket:    getEmoji("ticket")     || "🎫",
    store:     getEmoji("store")      || "🏪",
    log:       getEmoji("embed")      || "📋",
    clock:     getEmoji("clock")      || "🕐",
    chart:     getEmoji("chart")      || "📊",
    gift:      getEmoji("gift")       || "🎁",
    announce:  getEmoji("announcement") || "📢",
  };
}

const E = new Proxy({}, {
  get(_, key) {
    return buildE()[key] ?? "";
  }
});

// Os componentes de select exigem um emoji resolvido da aplicação. Um ID
// copiado de outro bot pode deixar o menu inteiro inválido no Discord.
function panelEmoji(assetName, fallback) {
  const tag = getEmoji(assetName);
  return typeof tag === "string" && /^<a?:[A-Za-z0-9_]{2,32}:\d{17,20}>$/.test(tag)
    ? tag
    : fallback;
}

// ─── Helper de container (Components V2) ─────────────────────────────────────
function makeContainer({ title, description, sections = [], rows = [], footer = null, image = null, color = null }) {
  const container = new ContainerBuilder();

  // Sem accent color: evita a faixa lateral colorida dos Containers V2.

  if (image) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(image)
      )
    );
  }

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

// ─── Verifica permissão admin ─────────────────────────────────────────────────
function isAdmin(userId) {
  return isAdminUser(userId);
}

// ─── Safe reply/update ────────────────────────────────────────────────────────
function normalizePanelPayload(payload, { ephemeral = false } = {}) {
  const clean = { ...(payload || {}) };
  delete clean.ephemeral;
  let flags = Number(clean.flags || 0);
  if (Array.isArray(clean.components) && clean.components.length > 0) {
    flags |= MessageFlags.IsComponentsV2;
  }
  if (ephemeral) flags |= MessageFlags.Ephemeral;
  if (flags) clean.flags = flags;
  else delete clean.flags;
  return clean;
}


function makeTextInput({ id, label, style = TextInputStyle.Short, required = true, value = "", placeholder = "", maxLength = null }) {
  const input = new TextInputBuilder()
    .setCustomId(id)
    .setLabel(label)
    .setStyle(style)
    .setRequired(Boolean(required));

  const current = String(value ?? "");
  if (current.length > 0) input.setValue(current.slice(0, maxLength || 4000));
  if (placeholder) input.setPlaceholder(String(placeholder).slice(0, 100));
  if (maxLength) input.setMaxLength(maxLength);
  return input;
}

function parseToggleValue(value, fallback = false) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (["1", "true", "sim", "yes", "on", "ativar", "ativo"].includes(raw)) return true;
  if (["0", "false", "nao", "não", "no", "off", "desativar", "inativo"].includes(raw)) return false;
  return fallback;
}

// O produto selecionado pertence à sessão administrativa de quem clicou.
// Uma chave global permitia que dois administradores editassem produtos um do
// outro quando abriam o painel ao mesmo tempo.
function panelContextKey(interaction, name) {
  return `panel_context_${name}_${String(interaction?.user?.id || "unknown")}`;
}

function getPanelContext(interaction, name) {
  return geral.get(panelContextKey(interaction, name));
}

function setPanelContext(interaction, name, value) {
  return geral.set(panelContextKey(interaction, name), value);
}

function setOptionalDbValue(db, key, value) {
  const normalized = typeof value === "string" ? value.trim() : value;
  if (normalized === "" || normalized === null || normalized === undefined) {
    try { return db.delete(key); } catch { return null; }
  }
  return db.set(key, normalized);
}

function normalizeManagerStreamName(value) {
  const raw = String(value || "").trim();
  if (!raw || /astro\s*(manager|solution)/i.test(raw) || /zenyx/i.test(raw)) {
    return "Valtrex Manager | /panel";
  }
  return raw.slice(0, 128);
}

function defaultManagerDescription() {
  return "VALTREX MANAGER\nPowered by Valtrex";
}

async function safeReply(interaction, payload) {
  try {
    if (interaction.deferred || interaction.replied) {
      const editPayload = normalizePanelPayload(payload, { ephemeral: false });
      return await interaction.editReply(editPayload);
    }
    return await interaction.reply(normalizePanelPayload(payload, { ephemeral: true }));
  } catch (e) {
    console.error("[PANEL safeReply]", e?.message);
  }
}

async function safeUpdate(interaction, payload) {
  const clean = normalizePanelPayload(payload, { ephemeral: false });
  try {
    if (interaction.isButton() || interaction.isAnySelectMenu?.() || interaction.isStringSelectMenu() || interaction.isChannelSelectMenu?.() || interaction.isRoleSelectMenu?.()) {
      return await interaction.update(clean);
    }
    return await safeReply(interaction, clean);
  } catch (e) {
    try {
      return await interaction.reply(normalizePanelPayload(payload, { ephemeral: true }));
    } catch (e2) {
      console.error("[PANEL safeUpdate fallback]", e2?.message);
    }
  }
}


function money(value) {
  const n = Number(value || 0);
  return `R$ ${Number.isFinite(n) ? n.toFixed(2).replace(".", ",") : "0,00"}`;
}

function getPlanEntriesForProduct(productId) {
  const data = produto.get(productId) || {};
  const base = [
    { key: "diario", label: "Diário", days: 1, price: Number(data.diario || 0), type: "base" },
    { key: "mensal", label: "Mensal", days: 30, price: Number(data.mensal ?? data.valor ?? 0), type: "base" },
    { key: "trimensal", label: "Trimestral", days: 90, price: Number(data.trimensal || 0), type: "base" },
    { key: "anual", label: "Anual", days: 365, price: Number(data.anual || 0), type: "base" },
  ].filter((plan) => Number.isFinite(plan.price) && plan.price > 0);

  const extras = Array.isArray(data.planosExtras) ? data.planosExtras : [];
  extras.forEach((plan, index) => {
    const label = String(plan?.nome || "").trim();
    const days = Number(plan?.dias || 0);
    const price = Number(plan?.valor || 0);
    if (!label || !Number.isFinite(days) || days <= 0 || !Number.isFinite(price) || price <= 0) return;
    base.push({ key: `extra_${index}`, label: label.slice(0, 80), days: Math.floor(days), price, type: "extra", index });
  });
  return base.slice(0, 25);
}

function planProfileKey(productId) {
  const stored = String(produto.get(`${productId}.profileKey`) || "").toLowerCase();
  if (stored === "sales" || stored === "robux") return stored;
  if (["valtrex-buxx", "safe-robux"].includes(productId)) return "robux";
  if (["valtrex-sallers", "safe-vendas"].includes(productId)) return "sales";
  return "";
}

function buildPlanManagementPanel(productId) {
  const data = produto.get(productId) || {};
  const isRobux = planProfileKey(productId) === "robux";
  const plans = getPlanEntriesForProduct(productId);
  const summary = plans.length
    ? plans.map((plan) => `• **${plan.label}** — ${plan.days} dia(s) — ${money(plan.price)}${plan.type === "extra" ? " • personalizado" : ""}`).join("\n")
    : `${E.warn} Nenhum plano com preço maior que zero.`;

  const rows = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_plan_base_edit").setLabel("Editar planos base").setEmoji(E.edit).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel_plan_extra_create").setLabel("Criar plano").setEmoji(E.add || E.check).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("panel_plan_extra_edit").setLabel("Editar personalizado").setEmoji(E.edit).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_plan_extra_delete").setLabel("Excluir personalizado").setEmoji(E.delete).setStyle(ButtonStyle.Danger)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_plan_public_config").setLabel(isRobux ? "Banners / Menu Robux" : "Banner / Menu").setEmoji(E.image || E.config).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_plan_info_channel").setLabel("Canal /info").setEmoji(E.log).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_publish_bots").setLabel("Publicar painéis").setEmoji(E.announce).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("panel_plans").setLabel("Trocar produto").setEmoji(E.arrow).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setEmoji(E.arrow).setStyle(ButtonStyle.Secondary)
    )
  ];
  return makeContainer({
    title: `${E.dollar} ${String(data.titulo || productId).slice(0, 80)}`,
    description: "Crie, edite ou exclua planos. O menu público e o checkout usam a lista atual imediatamente.",
    sections: [summary],
    rows,
    color: null,
  });
}

function planSelectOptions(productId) {
  return getPlanEntriesForProduct(productId).map((plan) => ({
    label: `${plan.label} • ${plan.days} dia(s)`.slice(0, 100),
    description: money(plan.price).slice(0, 100),
    value: plan.key,
    emoji: E.dollar,
  }));
}

function validDemoUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"].includes(host)
      ? url.toString() : "";
  } catch { return ""; }
}

function validOfficialInvite(value) {
  try {
    const url = new URL(String(value || "").trim());
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        !["discord.gg", "discord.com", "www.discord.com"].includes(host)) return "";
    const path = host === "discord.gg" ? /^\/[A-Za-z0-9-]+\/?$/ : /^\/invite\/[A-Za-z0-9-]+\/?$/;
    return path.test(url.pathname) ? url.toString() : "";
  } catch { return ""; }
}

function defaultPlanInfo(profile) {
  const icon = (name, fallback) => getEmoji(name) || fallback;
  if (profile === "robux") return [
    "**Bot Discord para vender Robux e Gamepasses com uma loja organizada dentro do seu servidor.**",
    "",
    `### ${icon("cart", "🛒")} Vendas de Robux`,
    "• Carrinho com valor e modalidade de entrega visíveis antes da confirmação.",
    "• Fluxos para Game Pass e, quando configurados, entrega por grupo ou Roblox Plus assistido.",
    "• Pedidos e histórico para acompanhar cada compra.",
    "",
    `### ${icon("wallet", "💳")} Pagamentos`,
    "• Pix manual e integrações disponíveis no bot, conforme a configuração da sua loja.",
    "• Aprovação e entrega respeitam a confirmação do pagamento e a modalidade escolhida.",
    "",
    `### ${icon("ticket", "🎟️")} Cupons e atendimento`,
    "• Cupons configuráveis e painel de tickets para conversar com compradores.",
    "• O comprador acompanha o pedido pelo fluxo do carrinho.",
    "",
    `### ${icon("settings", "⚙️")} Controle da loja`,
    "• Personalize a apresentação, os preços e as formas de pagamento.",
    "• Gerencie a operação pelo `/panel` e consulte os registros do bot.",
    "",
    "A entrega pela Roblox depende das permissões da conta da loja, das regras da plataforma e da disponibilidade das APIs. O funcionamento contínuo depende da hospedagem escolhida.",
  ].join("\n");
  return [
    "**Bot Discord para transformar seu servidor em uma loja de produtos digitais.**",
    "",
    `### ${icon("store", "🏪")} Produtos e vitrine`,
    "• Crie produtos, opções e variações com preço, imagem e descrição próprios.",
    "• Publique vitrines com menu de seleção e carrinho para o comprador.",
    "• Acompanhe estoque, pedidos e histórico de vendas.",
    "",
    `### ${icon("wallet", "💳")} Pagamentos e entrega`,
    "• Configure os métodos de pagamento disponíveis para a sua loja.",
    "• Entregue itens digitais após a confirmação do pagamento; pedidos manuais aguardam aprovação.",
    "• Envie o produto no privado e acompanhe o recibo do pedido.",
    "",
    `### ${icon("ticket", "🎟️")} Clientes e promoções`,
    "• Organize atendimento por tickets e configure cupons quando fizer sentido para o produto.",
    "• Ajuste mensagens e opções de compra à identidade do servidor.",
    "",
    `### ${icon("settings", "⚙️")} Painéis de controle`,
    "• Use `/panel` para operar a loja e `/botconfig` para configurar produtos e recursos.",
    "• Consulte pedidos, estoque e configurações em áreas separadas.",
    "",
    "A disponibilidade do bot depende da hospedagem; recursos de pagamento e entrega exigem configuração válida da loja.",
  ].join("\n");
}

function planInfoText(profile, configured = "") {
  const base = defaultPlanInfo(profile);
  const custom = String(configured || "").trim().slice(0, 1800);
  return custom ? `${base}\n\n### ${getEmoji("announcement") || "📢"} Mensagem da loja\n${custom}` : base;
}

function infoBanner(profileKey) {
  const id = profileKey === "robux" ? "valtrex-buxx" : "valtrex-sallers";
  const data = produto.get(id) || {};
  const configured = String(profileKey === "robux" ? data.planPublicBanner || data.banner || "" : data.banner || "").trim();
  if (/^https:\/\//i.test(configured)) return { url: configured, files: [] };
  if (configured.startsWith("valtrex-banner:")) {
    const local = require("../functions/planMedia.js").resolvePlanBanner(configured);
    if (local) return { url: local.url, files: [{ attachment: local.file, name: local.name }] };
  }
  return { url: "", files: [] };
}

function buildInfoAnnouncement(profileKey, guildId) {
  const id = profileKey === "robux" ? "valtrex-buxx" : "valtrex-sallers";
  const data = produto.get(id) || {};
  const title = profileKey === "robux" ? "Valtrexbuxx" : "Valtrexsallers";
  const info = planInfoText(profileKey, data.planPublicInfo);
  const plans = getPlanEntriesForProduct(id).slice(0, 8);
  const panel = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${E.bot} ${title}\n${info}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Planos disponíveis**\n${plans.length ? plans.map(p => `• ${p.label} · ${p.days} dia(s) · ${money(p.price)}`).join("\n") : "Consulte a publicação de planos."}\n\n-# Renovação e compra acontecem somente no servidor oficial pelo Discord.`));
  const components = [];
  const banner = infoBanner(profileKey);
  if (banner.url) components.push(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)));
  components.push(panel);
  const planChannel = String(geral.get(`plan_channel_${profileKey}`) || "");
  const planMessage = String(geral.get(`plan_message_${profileKey}`) || "");
  const demo = validDemoUrl(data.planPublicDemoUrl);
  const row = new ActionRowBuilder();
  if (guildId && planChannel && planMessage) row.addComponents(new ButtonBuilder().setLabel("Ver planos").setEmoji(E.carrinho).setStyle(ButtonStyle.Link)
    .setURL(`https://discord.com/channels/${guildId}/${planChannel}/${planMessage}`));
  const officialInvite = validOfficialInvite(geral.get("official_discord_invite"));
  if (officialInvite) row.addComponents(new ButtonBuilder().setLabel("Servidor oficial").setEmoji(E.link).setStyle(ButtonStyle.Link).setURL(officialInvite));
  if (demo) row.addComponents(new ButtonBuilder().setLabel("Demonstração visual").setEmoji(E.search).setStyle(ButtonStyle.Link).setURL(demo));
  if (row.components.length) components.push(row);
  return components;
}

let publicPlanRenderNonce = 0;
function buildPublicPlanComponents(productId, emojiResolver = getEmoji) {
  const data = produto.get(productId) || {};
  const isRobux = planProfileKey(productId) === "robux";
  const plans = getPlanEntriesForProduct(productId);
  if (!plans.length) throw new Error("Configure ao menos um plano com preço antes de publicar a vitrine.");
  const components = [];
  const banner = String(isRobux
    ? (data.planPublicBanner || data.banner || data?.mensagemConfig?.banner || data.planPublicExtraBanner || "")
    : (data.banner || data?.mensagemConfig?.banner || "")).trim();
  const media = [banner].map(value => {
    if (/^https:\/\//i.test(value)) return value;
    if (value.startsWith("valtrex-banner:")) return require("../functions/planMedia.js").resolvePlanBanner(value)?.url || "";
    return "";
  }).filter(Boolean);
  if (media.length) {
    components.push(new MediaGalleryBuilder().addItems(...media.map((url) => new MediaGalleryItemBuilder().setURL(url))));
  }
  publicPlanRenderNonce = (publicPlanRenderNonce + 1) % 1000000;
  const renderToken = `${Date.now().toString(36)}${publicPlanRenderNonce.toString(36)}`;
  components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId(`planbuy:${productId}:${renderToken}`.slice(0, 100))
    .setPlaceholder(String(data.planPublicPlaceholder || "Selecione um dos planos abaixo").slice(0, 150))
    .addOptions(plans.map(plan => ({
      label: `${plan.label} • ${plan.days} dia(s)`.slice(0, 100),
      description: money(plan.price), value: plan.key,
      emoji: emojiResolver("cart") || emojiResolver("dollar") || "🛒",
    })))));
  const demo = validDemoUrl(data.planPublicDemoUrl);
  const actions = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`planinfo:${productId}`)
    .setLabel("Saiba Mais").setEmoji(emojiResolver("search") || "🔎").setStyle(ButtonStyle.Primary));
  actions.addComponents(demo
    ? new ButtonBuilder().setURL(demo).setLabel("Demonstração Visual").setEmoji(emojiResolver("image") || "🖼️").setStyle(ButtonStyle.Link)
    : new ButtonBuilder().setCustomId(`plandemo:${productId}`).setLabel("Demonstração Visual")
      .setEmoji(emojiResolver("image") || "🖼️").setStyle(ButtonStyle.Secondary).setDisabled(true));
  components.push(actions);

  return components;
}

function buildPublicPlanPayload(productId) {
  const payload = { components: buildPublicPlanComponents(productId), flags: MessageFlags.IsComponentsV2 };
  const data = produto.get(productId) || {};
  const primary = planProfileKey(productId) === "robux"
    ? (data.planPublicBanner || data.banner || data?.mensagemConfig?.banner || data.planPublicExtraBanner)
    : (data.banner || data?.mensagemConfig?.banner);
  if (String(primary || "").startsWith("valtrex-banner:")) {
    const local = require("../functions/planMedia.js").resolvePlanBanner(primary);
    if (local) payload.files = [{ attachment: local.file, name: local.name }];
  }
  return payload;
}

async function editOrReplacePublicPlan(channel, messageId, profileKey, productId) {
  const payload = buildPublicPlanPayload(productId);
  if (!payload.components.length) throw new Error("Produto sem banner ou planos para publicar.");
  const previous = messageId ? await channel?.messages?.fetch(messageId).catch(() => null) : null;
  const { isProtectedCommandsPanel } = require("../functions/publicPanelIdentity.js");
  const owned = Boolean(previous && !isProtectedCommandsPanel(previous, channel.id, geral) && channel?.client?.user?.id &&
    String(previous.author?.id || "") === String(channel.client.user.id) && !previous.webhookId);
  if (owned) {
    try { return await previous.edit({ ...payload, content: null, embeds: [] }); }
    catch (error) {
      if (![50005, 50035, 10008].includes(Number(error?.code))) throw error;
      console.warn(`[PLAN REFRESH] ${profileKey}: mensagem antiga não aceitou edição; publicando substituta.`);
    }
  }
  const sent = await channel.send(payload);
  geral.set(`plan_message_${profileKey}`, sent.id);
  if (owned && previous.id !== sent.id && typeof previous.delete === 'function') await previous.delete().catch(() => {});
  return sent;
}

function refreshPublishedPlanPanel(interaction, productId) {
  const profileKey = planProfileKey(productId);
  if (!["sales", "robux"].includes(profileKey)) return;
  const channelId = String(geral.get(`plan_channel_${profileKey}`) || "");
  const messageId = String(geral.get(`plan_message_${profileKey}`) || "");
  if (!channelId || !messageId || !interaction.guild) return;
  void (async () => {
    const channel = await interaction.guild.channels.fetch(channelId);
    if (channel) await editOrReplacePublicPlan(channel, messageId, profileKey, productId);
  })().catch(error => console.warn(`[PLAN REFRESH] ${productId}: ${error?.message || error}`));
}

async function refreshPublishedPlanPanels(client) {
  let updated = 0;
  for (const [profileKey, productId] of [["sales", "valtrex-sallers"], ["robux", "valtrex-buxx"]]) {
    const channelId = String(geral.get(`plan_channel_${profileKey}`) || "");
    const messageId = String(geral.get(`plan_message_${profileKey}`) || "");
    if (!channelId || !messageId) continue;
    try {
      const channel = await client.channels.fetch(channelId);
      if (channel) {
        await editOrReplacePublicPlan(channel, messageId, profileKey, productId);
        updated += 1;
      }
    } catch (error) {
      console.warn(`[PLAN REFRESH] ${profileKey}: ${error?.message || error}`);
    }
  }
  return updated;
}

// ─── Formatar timestamp Unix ──────────────────────────────────────────────────
function formatTs(ts) {
  if (!ts) return "N/A";
  return `<t:${ts}:R> (<t:${ts}:d>)`;
}

const PANEL_CATEGORIES = [
  { id: "overview", label: "Visão geral", emojiAsset: "chart", emojiFallback: "📊", description: "Status, clientes e expirações", actions: [["Estatísticas", "panel_stats"], ["Infraestrutura", "panel_infra"], ["Bots", "panel_bots_menu"]] },
  { id: "bots", label: "Bots e aplicações", emojiAsset: "robot", emojiFallback: "🤖", description: "Aplicações, perfis e sincronização", actions: [["Aplicações", "panel_bots_menu"], ["Perfis", "panel_bot_names"], ["Teste grátis", "panel_test_bots"], ["ValtrexCloud", "panel_cloud"]] },
  { id: "clients", label: "Clientes", emojiAsset: "members", emojiFallback: "👥", description: "Central, cargos e permissões", actions: [["Central", "panel_public_central"], ["Cargos", "panel_roles"], ["Permissões", "panel_perms"], ["Expirações", "panel_expiracoes"]] },
  { id: "plans", label: "Planos e checkout", emojiAsset: "cart", emojiFallback: "🛒", description: "Planos, vitrine, pagamentos e keys", actions: [["Planos e banners", "panel_plans"], ["Pagamentos", "panel_payments"], ["Gerar Key", "panel_gerar_key"], ["Cargo aprovador", "panel_manual_approval_role"]] },
  { id: "hosting", label: "Hospedagem", emojiAsset: "website", emojiFallback: "🖥️", description: "Servidores, capacidade e métricas", actions: [["Infraestrutura", "panel_infra"], ["Servidores", "panel_infra_providers"], ["Capacidade por API", "panel_slot_capacity"], ["Atualizar métricas", "panel_infra_stats"]] },
  { id: "cloud", label: "ValtrexCloud", emojiAsset: "cloud", emojiFallback: "☁️", description: "Acesso, aplicações e site", actions: [["Configurar acesso", "panel_cloud"], ["Portal do cliente", "panel_portal"], ["Bots integrados", "panel_bot_names"]] },
  { id: "ai", label: "Inteligência artificial", emojiAsset: "science", emojiFallback: "🤖", description: "Controle da IA nos bots de clientes", actions: [["Ativar ou desativar IA", "panel_ai_control"], ["Sincronizar bots", "panel_sync_profiles"]] },
  { id: "visual", label: "Visual e personalização", emojiAsset: "paint", emojiFallback: "🎨", description: "Perfis, painéis e central", actions: [["Perfis dos bots", "panel_bot_names"], ["Perfil Manager", "panel_manager_profile"], ["Painel de planos", "panel_plans"], ["Central clientes", "panel_public_central"]] },
  { id: "community", label: "Tickets e sorteios", emojiAsset: "ticket", emojiFallback: "🎫", description: "Canais e padrões dos bots", actions: [["Configurar canais", "panel_community"], ["Canais de logs", "panel_logs"]] },
  { id: "integrations", label: "Integrações", emojiAsset: "link", emojiFallback: "🔌", description: "Gateways, hospedagem e carteira", actions: [["Pagamentos", "panel_payments"], ["Provedores", "panel_infra_providers"], ["VWallet", "panel_wallet"], ["Site", "panel_portal"], ["ValtrexCloud", "panel_cloud"]] },
  { id: "security", label: "Segurança", emojiAsset: "shield", emojiFallback: "🛡️", description: "Administradores e cargos", actions: [["Permissões", "panel_perms"], ["Cargos", "panel_roles"], ["Cargo aprovador", "panel_manual_approval_role"]] },
  { id: "logs", label: "Logs e diagnóstico", emojiAsset: "embed", emojiFallback: "📋", description: "Canais, estado real e sincronização", actions: [["Canais de logs", "panel_logs"], ["Estatísticas", "panel_stats"], ["Infraestrutura", "panel_infra"], ["Sincronizar perfis", "panel_sync_profiles"]] },
  { id: "system", label: "Sistema", emojiAsset: "settings", emojiFallback: "⚙️", description: "Manager, call e recursos", actions: [["Perfil Manager", "panel_manager_profile"], ["Call", "panel_voice"], ["Mais ferramentas", "panel_more"]] },
];

function buildCategoryPanel(id) {
  const category = PANEL_CATEGORIES.find((item) => item.id === id);
  if (!category) return null;
  const actionButtons = category.actions.map(([label, customId], index) =>
    new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(index === 0 ? ButtonStyle.Primary : ButtonStyle.Secondary));
  const rows = [];
  for (let index = 0; index < actionButtons.length; index += 5) {
    rows.push(new ActionRowBuilder().addComponents(actionButtons.slice(index, index + 5)));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("panel_back").setLabel("Menu principal").setStyle(ButtonStyle.Secondary)));
  return makeContainer({
    title: `${panelEmoji(category.emojiAsset, category.emojiFallback)} ${category.label}`,
    description: category.description,
    rows,
    footer: "-# As configurações dos sistemas próprios de cada bot ficam no painel do bot correspondente.",
  });
}

function cloudApps() {
  return (infoapps.all?.() || [])
    .map((row) => ({ id: String(row.ID || row.id || ""), info: row.data || row }))
    .filter(({ id, info }) => id && managedProfiles.profileKeyFor(info));
}

function buildCloudPanel(requestedPage = 0, notice = "") {
  const apps = cloudApps();
  const pages = Math.max(1, Math.ceil(apps.length / 25));
  const page = Math.min(pages - 1, Math.max(0, Number(requestedPage) || 0));
  const globalEnabled = geral.get("bot_cloud_enabled") === true;
  const rows = [];
  const current = apps.slice(page * 25, (page + 1) * 25);
  if (current.length) rows.push(new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId("panel_cloud_select")
      .setPlaceholder("Escolha o bot para configurar")
      .addOptions(current.map(({ id, info }) => ({
        label: String(info.nome || info.name || `Bot ${id}`).slice(0, 100),
        value: id.slice(0, 100),
        description: `${managedProfiles.profileKeyFor(info) === "robux" ? "Robux" : "Vendas"} • ${resolveCloudEnabled(info, globalEnabled) ? "ativo" : "desativado"}${typeof info.cloudEnabled === "boolean" ? " • individual" : " • padrão"}`.slice(0, 100),
        emoji: panelEmoji(managedProfiles.profileKeyFor(info) === "robux" ? "gift" : "store", "🤖"),
      })))));
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("panel_cloud_global_on").setLabel("Padrão: ativar").setStyle(globalEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("panel_cloud_global_off").setLabel("Padrão: desativar").setStyle(!globalEnabled ? ButtonStyle.Danger : ButtonStyle.Secondary)));
  const nav = [];
  if (page > 0) nav.push(new ButtonBuilder().setCustomId(`panel_cloud_page:${page - 1}`).setLabel("Anterior").setStyle(ButtonStyle.Secondary));
  if (page < pages - 1) nav.push(new ButtonBuilder().setCustomId(`panel_cloud_page:${page + 1}`).setLabel("Próxima").setStyle(ButtonStyle.Secondary));
  nav.push(new ButtonBuilder().setCustomId("panel_back").setLabel("Menu principal").setStyle(ButtonStyle.Secondary));
  rows.push(new ActionRowBuilder().addComponents(nav));
  return makeContainer({
    title: "☁️ ValtrexCloud",
    description: `${notice ? `${notice}\n\n` : ""}Padrão para novos bots e bots sem ajuste individual: **${globalEnabled ? "ativado" : "desativado"}**.\nBots gerenciados: **${apps.length}** • página **${page + 1}/${pages}**.\n-# Cada bot pode herdar o padrão ou ter seu próprio estado. O estado só fica ativo na hospedagem após sincronização e, quando necessário, reinício.`,
    rows,
  });
}

function buildCloudBotPanel(id, notice = "") {
  const app = infoapps.get(id);
  if (!app || !managedProfiles.profileKeyFor(app)) return null;
  const globalEnabled = geral.get("bot_cloud_enabled") === true;
  const enabled = resolveCloudEnabled(app, globalEnabled);
  const individual = typeof app.cloudEnabled === "boolean";
  return makeContainer({
    title: "☁️ ValtrexCloud por bot",
    description: `${notice ? `${notice}\n\n` : ""}**${String(app.nome || app.name || id).slice(0, 100)}** • cliente ${app.cliente ? `<@${app.cliente}>` : "não informado"}\nEstado desejado: **${enabled ? "ativado" : "desativado"}** (${individual ? "individual" : "herdado do padrão"}).${app.managedProfileNeedsRestart ? "\n⚠️ O bot ainda precisa reiniciar para aplicar a mudança." : ""}`,
    rows: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`panel_cloud_bot_on:${id}`).setLabel("Ativar").setStyle(enabled && individual ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`panel_cloud_bot_off:${id}`).setLabel("Desativar").setStyle(!enabled && individual ? ButtonStyle.Danger : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`panel_cloud_bot_inherit:${id}`).setLabel("Herdar padrão").setStyle(!individual ? ButtonStyle.Primary : ButtonStyle.Secondary)),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("panel_cloud").setLabel("Lista de bots").setStyle(ButtonStyle.Secondary)),
    ],
  });
}

function buildAIControlPanel(notice = "") {
  const enabled = geral.get("bot_ai_enabled") !== false;
  return makeContainer({
    title: "🤖 IA dos bots gerenciados",
    description: `${notice ? `${notice}\n\n` : ""}Estado desejado: **${enabled ? "ativada" : "desativada"}**.\n-# O controle do Manager bloqueia as chamadas de IA dos bots de vendas, incluindo chat, menções e tickets, sem apagar as chaves salvas por cada cliente. A mudança é aplicada aos bots hospedados após sincronização e reinício.`,
    rows: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("panel_ai_on").setLabel("Ativar IA").setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("panel_ai_off").setLabel("Desativar IA").setStyle(enabled ? ButtonStyle.Secondary : ButtonStyle.Danger),
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("panel_back").setLabel("Menu principal").setStyle(ButtonStyle.Secondary),
      ),
    ],
  });
}

// ─── Monta o painel principal ─────────────────────────────────────────────────
function buildMainPanel() {
  const stats = infraStats.snapshot();
  const apps = infoapps.all?.() || [];
  const clients = new Set(apps.map((row) => String((row.data || row).cliente || "")).filter(Boolean));
  const now = Math.floor(Date.now() / 1000);
  const activePlans = (expiracao.all?.() || []).filter((row) => {
    const record = row.data || row;
    return Number(record?.expiracao || 0) > now;
  }).length;
  const suspended = apps.filter((row) => String((row.data || row).runtimeState || "").toLowerCase() === "suspended").length;
  const providers = [...new Set(apps.map((row) => String((row.data || row).provedor || (row.data || row).provider || "").trim()).filter(Boolean))];
  const categories = PANEL_CATEGORIES.map(category => new ButtonBuilder()
    .setCustomId(`panel_category_${category.id}`).setLabel(category.label)
    .setEmoji(panelEmoji(category.emojiAsset, category.emojiFallback))
    .setStyle(ButtonStyle.Secondary));
  const rows = [];
  for (let i = 0; i < categories.length; i += 3) {
    rows.push(new ActionRowBuilder().addComponents(categories.slice(i, i + 3)));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("panel_infra_stats").setLabel("Atualizar recursos").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("panel_emojis").setLabel("Sincronizar emojis").setEmoji(E.reload).setStyle(ButtonStyle.Secondary)));
  const measured = stats.updatedAt ? `Última coleta <t:${Math.floor(Number(stats.updatedAt) / 1000)}:R>.` : "Recursos ainda não consultados.";
  return makeContainer({
    title: `${E.config} Valtrex Manager`,
    description: "Bem-vindo à sua **Central de Controle**.\nEscolha uma área para gerenciar sua operação.",
    sections: [
      `**Aplicações**  ${stats.bots || 0} registradas • ${stats.online || 0} online confirmadas • ${stats.starting || 0} iniciando\n**Clientes**  ${clients.size} • **Planos ativos**  ${activePlans}\n**Atenção**  ${stats.expired || 0} vencidos • ${suspended} suspensos`,
    ],
    rows,
    footer: `-# ${measured} Estados refletem a última verificação. Veja RAM e disco em Hospedagem.`,
    color: null,
  });
}

// ─── Slash Command ─────────────────────────────────────────────────────────────
module.exports = {
  data: new SlashCommandBuilder()
    .setName("panel")
    .setDescription("Abre o painel de configurações do bot"),

  async execute(interaction) {
    if (!isAdmin(interaction.user.id)) {
      return interaction.reply({
        components: [
          makeContainer({
            title: `${E.negativo} Acesso Negado`,
            description: "Você não tem permissão para acessar este painel.",
          }),
        ],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    // Confirma a interação imediatamente para evitar "O aplicativo não respondeu"
    // quando Discord/host estiverem com latência.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await interaction.editReply({
      components: [buildMainPanel()],
      flags: MessageFlags.IsComponentsV2,
    });
  },
};
module.exports.refreshPublishedPlanPanels = refreshPublishedPlanPanels;
module.exports.buildPublicPlanComponents = buildPublicPlanComponents;
module.exports.buildPublicPlanPayload = buildPublicPlanPayload;
module.exports.buildInfoAnnouncement = buildInfoAnnouncement;
module.exports.infoBanner = infoBanner;
module.exports.defaultPlanInfo = defaultPlanInfo;
module.exports.planInfoText = planInfoText;
module.exports.buildMainPanel = buildMainPanel;
module.exports.buildCategoryPanel = buildCategoryPanel;

function buildInfraPanel() {
  const slots=Number(geral.get("infra_slots")||64);
  const ramPy=Number(geral.get("infra_ram_python")||350);
  const ramNode=Number(geral.get("infra_ram_node")||350);
  const stats=infraStats.snapshot();
  const primary=String(geral.get("infra_primary_provider")||process.env.VALTREX_PRIMARY_PROVIDER||"shardcloud").toLowerCase();
  const row=new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("panel_infra_stats").setLabel("Atualizar estatísticas").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("panel_infra_edit").setLabel("Slots/RAM").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("panel_infra_providers").setLabel("Servidores").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("panel_slot_capacity").setLabel("Capacidade por API").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary)
  );
  const providerRow=new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId("panel_infra_primary_select")
      .setPlaceholder("Servidor principal para novas aplicações")
      .addOptions([
        { label: "Enzonic", value: "enzonic", description: "Usar slots Enzonic configurados", default: primary === "enzonic", emoji: panelEmoji("website", "🖥️") },
        { label: "ShardCloud", value: "shardcloud", description: "Usar APIs ShardCloud configuradas", default: primary !== "enzonic", emoji: panelEmoji("cloud", "☁️") },
      ])
  );
  return makeContainer({
    title:`${E.config} Infraestrutura`,
    description:`**Bots:** ${stats.bots} cadastrados • ${stats.online} online • ${stats.starting} iniciando • ${stats.expired} vencidos\n**Servidor principal para novas aplicações:** ${primary === "enzonic" ? "Enzonic" : "ShardCloud"}\n**RAM reservada:** ${Math.round(stats.reservedRamMb)} MB\n**RAM dos servidores:** ${stats.ramMeasured ? Math.round(stats.ramUsedMb) : "?"} / ${stats.ramTotalMb ? Math.round(stats.ramTotalMb) : "?"} MB\n**Disco dos servidores:** ${stats.diskMeasured ? Math.round(stats.diskUsedMb) : "?"} / ${stats.diskTotalMb ? Math.round(stats.diskTotalMb) : "?"} MB\n**Servidores consultados:** ${stats.servers} • falhas de consulta: ${stats.errors}\n-# ${stats.updatedAt ? `Atualizado <t:${Math.floor(stats.updatedAt/1000)}:R>` : "Aguardando a primeira consulta"}. ? indica dado não informado pelo provedor.\nPython: ${ramPy} MB por bot • JavaScript: ${ramNode} MB por bot • limite local: ${slots} bots.`,
    rows:[providerRow,row],color:null,
  });
}

function portalBaseUrl() {
  const configured = String(geral.get("portal_base_url") || "https://valtrexapplications.vercel.app").trim().replace(/\/$/, "");
  try {
    const url = new URL(configured);
    if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return url.origin;
  } catch {}
  return "https://valtrexapplications.vercel.app";
}

function buildPortalPanel() {
  const base = portalBaseUrl();
  const invite = validOfficialInvite(geral.get("official_discord_invite"));
  return makeContainer({
    title: `${E.cloud || E.bot} Portal ValtrexApplications`,
    description: `**Dashboard:** ${base}/dashboard\n**Redirect URI:** \`${base}/api/auth/discord/callback\`\n**Servidor oficial:** ${invite || "não configurado"}\n\nO login único usa OAuth2 oficial da aplicação ValtrexApplications. As aplicações do cliente aparecem pelo ID da conta Discord e o Manager sincroniza o catálogo. Configure o Client Secret apenas nos secrets do backend. Para trocar o domínio, atualize também \`VALTREX_CLOUD_PUBLIC_URL\` no backend e cadastre o novo Redirect URI no Discord Developer Portal.`,
    rows: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_portal_edit").setLabel("Configurar site").setEmoji(E.config).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel_portal_redirect").setLabel("Copiar Redirect URI").setEmoji(E.link || E.arrow).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary),
    )],
  });
}

// ─── Handler de interações ────────────────────────────────────────────────────
module.exports.handlePanelInteractions = async function (interaction) {
  const cid = interaction.customId ?? "";
  if (!cid.startsWith("panel_")) return false;

  if (!isAdmin(interaction.user.id)) {
    await safeReply(interaction, {
      components: [
        makeContainer({
          title: `${E.negativo} Acesso Negado`,
          description: "Você não tem permissão para usar este painel.",
        }),
      ],
    });
    return true;
  }

  // ── Voltar ao menu principal ───────────────────────────────────────────────
  if (cid === "panel_back") {
    await safeUpdate(interaction, { components: [buildMainPanel()] });
    return true;
  }

  if (cid === "panel_emojis") {
    const priority = Array.isArray(MANAGER_PRIORITY) ? MANAGER_PRIORITY : [];
    const ready = priority.filter((name) => getEmoji(name)).length;
    await safeUpdate(interaction, { components: [makeContainer({
      title: `${E.reload} Emojis do Manager`,
      description: `Ícones prioritários do /panel: **${ready}/${priority.length}** sincronizados.\n-# IDs antigos só são usados após confirmação na aplicação ou no servidor pelo Discord.`,
      rows: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("panel_emojis_sync").setLabel("Sincronizar agora").setEmoji(E.reload).setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary),
      )],
    })] });
    return true;
  }

  if (cid === "panel_emojis_sync") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let detail;
    try {
      const token = String(process.env.DISCORD_TOKEN || interaction.client?.token || "").trim();
      const appId = String(interaction.client?.user?.id || "").trim();
      const report = await syncEmojis(token, appId, { guildId: interaction.guildId || interaction.guild?.id || "", priorityOnly: true });
      detail = `Ícones prioritários: **${report.priorityReady}/${report.priorityTotal}**. Origem: **${report.source === "guild" ? "servidor" : "aplicação"}**.${report.errors.length ? `\nFalhas: ${report.errors.length}. Primeira: ${report.errors[0].slice(0, 160)}` : ""}`;
    } catch (error) {
      detail = `Sincronização não concluída: ${String(error?.message || error).slice(0, 180)}.`;
    }
    await safeReply(interaction, { components: [makeContainer({ title: `${E.reload} Emojis do Manager`, description: detail })], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    return true;
  }

  if (cid === "panel_portal") {
    await safeUpdate(interaction, { components: [buildPortalPanel()] });
    return true;
  }
  if (cid === "panel_portal_redirect") {
    await safeReply(interaction, { content: `Redirect URI para copiar e cadastrar exatamente no Discord Developer Portal:\n\`${portalBaseUrl()}/api/auth/discord/callback\`` });
    return true;
  }
  if (cid === "panel_portal_edit") {
    const modal = new ModalBuilder().setCustomId("panel_modal_portal_edit").setTitle("Site ValtrexApplications");
    modal.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({ id: "site_url", label: "Domínio HTTPS do site", maxLength: 200, value: portalBaseUrl() })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "invite_url", label: "Convite do servidor oficial (opcional)", required: false, maxLength: 200,
        value: String(geral.get("official_discord_invite") || "") })),
    );
    await interaction.showModal(modal);
    return true;
  }
  if (cid === "panel_modal_portal_edit" && interaction.isModalSubmit()) {
    const rawSite = String(interaction.fields.getTextInputValue("site_url") || "").trim();
    const rawInvite = String(interaction.fields.getTextInputValue("invite_url") || "").trim();
    let site;
    try {
      const url = new URL(rawSite);
      if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".") || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) throw Error();
      site = url.origin;
    } catch { await safeReply(interaction, { content: "Informe somente o domínio HTTPS, sem caminho ou parâmetros." }); return true; }
    if (rawInvite && !validOfficialInvite(rawInvite)) {
      await safeReply(interaction, { content: "Use um convite HTTPS válido do Discord." }); return true;
    }
    geral.set("portal_base_url", site);
    setOptionalDbValue(geral, "official_discord_invite", rawInvite);
    await safeReply(interaction, { components: [buildPortalPanel()] });
    return true;
  }

  if ((cid === "panel_category" && interaction.isStringSelectMenu()) ||
      (cid.startsWith("panel_category_") && interaction.isButton())) {
    const category = buildCategoryPanel(cid === "panel_category" ? interaction.values?.[0] : cid.slice("panel_category_".length));
    if (!category) {
      await safeReply(interaction, { content: "Categoria não encontrada. Abra /panel novamente." });
      return true;
    }
    await safeUpdate(interaction, { components: [category] });
    return true;
  }

  if (cid === "panel_ai_control") {
    await safeUpdate(interaction, { components: [buildAIControlPanel()] });
    return true;
  }

  if (cid === "panel_ai_on" || cid === "panel_ai_off") {
    await interaction.deferUpdate();
    const enabled = cid === "panel_ai_on";
    geral.set("bot_ai_enabled", enabled);
    let notice = `IA ${enabled ? "ativada" : "desativada"} no Manager.`;
    try {
      const result = await managedProfiles.syncManagedProfiles(["sales"]);
      notice += ` Sincronização: ${result.updated}/${result.total} bots; ${result.failed} falhas; ${result.needsRestart} reinícios pendentes.`;
      if (result.failed) console.warn("[PANEL AI] Falhas de sincronização:", result.failures);
    } catch (error) {
      console.error("[PANEL AI] Falha ao sincronizar:", error);
      notice += " Sincronização pendente; verifique os logs e tente pelo painel.";
    }
    await safeReply(interaction, { components: [buildAIControlPanel(notice)] });
    return true;
  }

  if (cid === "panel_cloud" || cid === "panel_toggle_cloud" || cid.startsWith("panel_cloud_page:")) {
    const page = cid.startsWith("panel_cloud_page:") ? Number(cid.split(":")[1]) : 0;
    await safeUpdate(interaction, { components: [buildCloudPanel(page)] });
    return true;
  }

  if (cid === "panel_cloud_select" && interaction.isStringSelectMenu()) {
    const panel = buildCloudBotPanel(String(interaction.values?.[0] || ""));
    await safeUpdate(interaction, panel ? { components: [panel] } : { content: "Bot não encontrado. Abra a lista novamente.", components: [] });
    return true;
  }

  if (cid === "panel_cloud_global_on" || cid === "panel_cloud_global_off") {
    await interaction.deferUpdate();
    const enabled = cid.endsWith("_on");
    geral.set("bot_cloud_enabled", enabled);
    let notice = `Padrão ${enabled ? "ativado" : "desativado"} e salvo.`;
    try {
      const result = await managedProfiles.syncManagedProfiles(["sales", "robux"]);
      notice += ` Sincronização: **${result.updated}/${result.total}** bots; **${result.failed}** falhas.${result.needsRestart ? ` **${result.needsRestart}** aguardam reinício.` : ""}`;
      if (result.failed) console.warn("[PANEL CLOUD] Falhas ao aplicar padrão:", result.failures);
    } catch (error) {
      console.error("[PANEL CLOUD] Falha ao aplicar padrão", error);
      notice += " A sincronização falhou; o padrão foi salvo. Confira os logs e sincronize os perfis novamente.";
    }
    await safeReply(interaction, { components: [buildCloudPanel(0, notice)] });
    return true;
  }

  if (/^panel_cloud_bot_(?:on|off|inherit):/.test(cid)) {
    const [, action, id] = /^panel_cloud_bot_(on|off|inherit):(.+)$/.exec(cid) || [];
    if (!id || !infoapps.get(id) || !managedProfiles.profileKeyFor(infoapps.get(id))) {
      await safeReply(interaction, { content: "Bot não encontrado ou não gerenciado pelo Manager." });
      return true;
    }
    await interaction.deferUpdate();
    let notice = "";
    await withKeyLock(`cloud:${id}`, async () => {
      try {
        if (action === "inherit") infoapps.delete(`${id}.cloudEnabled`);
        else infoapps.set(`${id}.cloudEnabled`, action === "on");
        const synced = await managedProfiles.syncManagedProfile(id);
        notice = synced.ok
          ? `Configuração salva e enviada à hospedagem.${synced.restarted ? " Bot reiniciado." : ""}${infoapps.get(`${id}.managedProfileNeedsRestart`) ? " O reinício ainda está pendente." : ""}`
          : `Configuração salva, mas a sincronização falhou: ${String(synced.warnings?.[0] || "consulte os logs do Manager").slice(0, 160)}.`;
        if (synced.warnings?.length) console.warn(`[PANEL CLOUD] ${id}:`, synced.warnings);
      } catch (error) {
        console.error(`[PANEL CLOUD] ${id}:`, error);
        notice = "Configuração salva, mas não foi possível confirmar a aplicação na hospedagem. Consulte os logs e sincronize os perfis novamente.";
      }
    });
    await safeReply(interaction, { components: [buildCloudBotPanel(id, notice) || buildCloudPanel(0, notice)] });
    return true;
  }

  // ── Perfil/presença do Manager ─────────────────────────────────────────────
  if (cid === "panel_manager_profile") {
    const modal = new ModalBuilder().setCustomId("panel_modal_manager_profile").setTitle("Perfil do Manager");
    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("stream_name")
          .setLabel("Texto do Streaming")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(128)
          .setRequired(true)
          .setValue(normalizeManagerStreamName(geral.get("manager_stream_name") || process.env.MANAGER_STREAM_NAME || "Valtrex Manager | /panel"))
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("stream_url")
          .setLabel("URL do Streaming")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(300)
          .setRequired(true)
          .setValue(String(geral.get("manager_stream_url") || process.env.MANAGER_STREAM_URL || "https://www.twitch.tv/discord").slice(0, 300))
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("status")
          .setLabel("Status: online, idle, dnd ou invisible")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(16)
          .setRequired(true)
          .setValue(String(geral.get("manager_status") || process.env.MANAGER_STATUS || "online").slice(0, 16))
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("app_description")
          .setLabel("Bio/descrição do perfil")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(400)
          .setRequired(true)
          .setValue(String(geral.get("manager_app_description") || defaultManagerDescription()).slice(0, 400))
      )
    );
    await interaction.showModal(modal);
    return true;
  }

  if (cid === "panel_modal_manager_profile" && interaction.isModalSubmit()) {
    const streamName = normalizeManagerStreamName(interaction.fields.getTextInputValue("stream_name"));
    const streamUrl = String(interaction.fields.getTextInputValue("stream_url") || "").trim().slice(0, 300);
    let status = String(interaction.fields.getTextInputValue("status") || "online").trim().toLowerCase();
    const appDescription = String(interaction.fields.getTextInputValue("app_description") || "").trim().slice(0, 400) || defaultManagerDescription();
    if (!["online", "idle", "dnd", "invisible"].includes(status)) status = "online";

    if (!streamName || !/^https?:\/\//i.test(streamUrl)) {
      await safeReply(interaction, { content: `${E.negativo} Informe um texto de Streaming e uma URL http/https válida.` });
      return true;
    }

    geral.set("manager_stream_name", streamName);
    geral.set("manager_stream_url", streamUrl);
    geral.set("manager_status", status);
    geral.set("manager_app_description", appDescription);

    try {
      interaction.client.user.setPresence({
        activities: [{ name: streamName, type: ActivityType.Streaming, url: streamUrl }],
        status,
      });
    } catch (_) {}

    let bioApplied = false;
    try {
      await interaction.client.rest.patch("/applications/@me", { body: { description: appDescription } });
      bioApplied = true;
    } catch (err) {
      console.warn("[PERFIL] Não foi possível atualizar a descrição da aplicação:", err?.message || err);
    }

    await safeReply(interaction, {
      components: [makeContainer({
        title: `${E.check} Perfil atualizado`,
        description: `Streaming: **${streamName}**\nStatus: \`${status}\`\nBio: **${bioApplied ? "aplicada" : "salva para reaplicar"}**\nA presença do Manager é reaplicada automaticamente após reconexões.`,
      })],
    });
    return true;
  }

  // ── Configuração de tickets e sorteios ─────────────────────────────────────
  if (cid === "panel_community") {
    const modal = new ModalBuilder().setCustomId("panel_modal_community").setTitle("Tickets e sorteios");
    const fields = [
      ["ticket_category_id", "Categoria dos tickets (opcional)", "ID da categoria Discord"],
      ["giveaway_channel_id", "Canal padrão dos sorteios", "ID do canal Discord"],
      ["giveaway_interval", "Intervalo da republicação (minutos)", "Ex.: 60"],
      ["giveaway_duration", "Duração padrão (minutos)", "Ex.: 1440"],
    ];
    for (const [id, label, placeholder] of fields) {
      modal.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder).setRequired(false).setStyle(TextInputStyle.Short)
      ));
    }
    await interaction.showModal(modal);
    return true;
  }

  if (cid === "panel_modal_community" && interaction.isModalSubmit()) {
    const categoryId = interaction.fields.getTextInputValue("ticket_category_id").trim();
    const giveawayChannelId = interaction.fields.getTextInputValue("giveaway_channel_id").trim();
    const interval = Number(interaction.fields.getTextInputValue("giveaway_interval") || 60);
    const duration = Number(interaction.fields.getTextInputValue("giveaway_duration") || 1440);
    if (categoryId) geral.set("ticket_category_id", categoryId); else geral.delete("ticket_category_id");
    if (giveawayChannelId) geral.set("giveaway_channel_id", giveawayChannelId); else geral.delete("giveaway_channel_id");
    if (Number.isInteger(interval) && interval > 0) geral.set("giveaway_interval_minutes", interval);
    if (Number.isInteger(duration) && duration > 0) geral.set("giveaway_duration_minutes", duration);
    await safeReply(interaction, { components: [makeContainer({ title: `${E.check} Configurações salvas`, description: "As configurações de tickets e sorteios foram atualizadas." })] });
    return true;
  }

  // ── Gerar key ───────────────────────────────────────────────────────────────
  if (cid === "panel_gerar_key") {
    const entries = (produto.all?.() || [])
      .map((entry) => ({ id: String(entry.ID || entry.id || ""), data: entry.data || entry.value || {} }))
      .filter((entry) => entry.id && entry.data && typeof entry.data === "object");

    const select = new StringSelectMenuBuilder()
      .setCustomId("panel_gerar_key_produto")
      .setPlaceholder("Selecione o produto")
      .addOptions(entries.slice(0, 25).map((entry) => ({
        label: String(entry.data.titulo || entry.id).slice(0, 100),
        value: entry.id.slice(0, 100),
        description: "Escolher produto para gerar key",
        emoji: panelEmoji("store", "🏪"),
      })));

    await safeUpdate(interaction, {
      components: [makeContainer({
        title: `${E.gift} Gerar Key`,
        description: "Selecione o produto para gerar uma key vinculada a um plano.",
        rows: [new ActionRowBuilder().addComponents(select), new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setEmoji(E.arrow).setStyle(ButtonStyle.Secondary)
        )],
      })],
    });
    return true;
  }

  if (cid === "panel_gerar_key_produto" && interaction.isStringSelectMenu()) {
    const productId = interaction.values?.[0];
    const product = produto.get(productId) || {};
    const plans = getProductPlans(product);
    const select = new StringSelectMenuBuilder()
      .setCustomId(`panel_gerar_key_plano:${encodeURIComponent(productId)}`)
      .setPlaceholder("Selecione o plano")
      .addOptions(Object.values(plans).slice(0, 25).map((plan) => ({
        label: `${plan.label} • ${plan.days} dia(s)`.slice(0, 100),
        description: `Valor de referência: R$ ${Number(plan.price || 0).toFixed(2)}`,
        value: plan.key,
        emoji: panelEmoji("dollar", "💵"),
      })));

    await safeUpdate(interaction, {
      components: [makeContainer({
        title: `${E.gift} Gerar Key`,
        description: `Produto selecionado: **${product.titulo || productId}**\nEscolha o plano da key.`,
        rows: [new ActionRowBuilder().addComponents(select), new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId("panel_gerar_key").setLabel("Voltar").setEmoji(E.arrow).setStyle(ButtonStyle.Secondary)
        )],
      })],
    });
    return true;
  }

  if (cid.startsWith("panel_gerar_key_plano:") && interaction.isStringSelectMenu()) {
    const productId = decodeURIComponent(cid.slice("panel_gerar_key_plano:".length));
    const planKey = interaction.values?.[0];
    const product = produto.get(productId) || {};
    const plan = getProductPlans(product)[planKey];
    if (!plan) {
      await safeReply(interaction, { components: [makeContainer({ description: `${E.negativo} Plano inválido.` })] });
      return true;
    }

    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_gerar_key:${encodeURIComponent(productId)}:${encodeURIComponent(planKey)}`)
      .setTitle("Gerar keys");
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId("quantidade")
        .setLabel("Quantidade de keys (1 a 100)")
        .setPlaceholder("1")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setValue("1")
    ));
    await interaction.showModal(modal);
    return true;
  }

  if (cid.startsWith("panel_modal_gerar_key:") && interaction.isModalSubmit()) {
    const [, encodedProductId, encodedPlanKey] = cid.split(":");
    const productId = decodeURIComponent(encodedProductId || "");
    const planKey = decodeURIComponent(encodedPlanKey || "");
    const product = produto.get(productId) || {};
    const plan = getProductPlans(product)[planKey];
    const quantity = Number(interaction.fields.getTextInputValue("quantidade"));

    if (!plan || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      await safeReply(interaction, { components: [makeContainer({ description: `${E.negativo} Informe uma quantidade inteira entre 1 e 100.` })] });
      return true;
    }

    const generated = generateKeys({
      productId,
      productName: product.titulo || productId,
      planKey,
      planLabel: plan.label,
      durationDays: plan.days,
      quantity,
      createdBy: interaction.user.id,
    });

    await safeReply(interaction, {
      components: [makeContainer({
        title: `${E.check} Keys geradas`,
        description: [
          `Produto: **${product.titulo || productId}**`,
          `Plano: **${plan.label} (${plan.days} dia(s))**`,
          `Quantidade: **${generated.length}**`,
          "",
          generated.map((item) => item.key).join("\\n"),
        ].join("\\n"),
        footer: "Cada key pode ser resgatada uma única vez.",
      })],
    });
    return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  CARGO DE CLIENTE
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_cargo_cliente") {
    const cargoAtual = geral.get("cargo_cliente") || null;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_cargo_cliente_set")
        .setLabel("Definir Cargo")
        .setEmoji(E.edit)
        .setStyle(ButtonStyle.Primary),

      new ButtonBuilder()
        .setCustomId("panel_cargo_cliente_clear")
        .setLabel("Remover Cargo")
        .setEmoji(E.delete)
        .setStyle(ButtonStyle.Danger)
        .setDisabled(!cargoAtual),

      new ButtonBuilder()
        .setCustomId("panel_back")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.member} Cargo de Cliente`,
          description: "Configure o cargo que será atribuído automaticamente ao usuário quando uma compra for aprovada.",
          sections: [
            [
              `**Cargo atual:** ${cargoAtual ? `<@&${cargoAtual}> (\`${cargoAtual}\`)` : `${E.negativo} Nenhum configurado`}`,
              ``,
              `${E.warn} O cargo será dado ao comprador assim que o pagamento for confirmado.`,
              `${E.warn} Certifique-se que o bot tem permissão para gerenciar este cargo.`,
            ].join("\n"),
          ],
          rows: [row],
          footer: "-# Informe o ID do cargo (clique com botão direito no cargo → Copiar ID).",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_cargo_cliente_set") {
    const modal = new ModalBuilder()
      .setCustomId("panel_modal_cargo_cliente")
      .setTitle("Definir Cargo de Cliente");

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("cargo_id")
          .setLabel("ID do cargo")
          .setPlaceholder("Ex: 123456789012345678")
          .setValue(geral.get("cargo_cliente") || "")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );

    await interaction.showModal(modal);
    return true;
  }

  if (cid === "panel_cargo_cliente_clear") {
    geral.delete("cargo_cliente");
    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.check} Cargo Removido`,
          description: "O cargo de cliente foi removido. Nenhum cargo será atribuído nas próximas compras.",
          footer: "-# Use /panel para continuar configurando.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_modal_cargo_cliente") {
    const cargoId = interaction.fields.getTextInputValue("cargo_id").trim();

    if (!/^\d{17,20}$/.test(cargoId)) {
      await safeReply(interaction, {
        components: [
          makeContainer({
            title: `${E.negativo} ID Inválido`,
            description: "O ID informado não é válido. Deve conter entre 17 e 20 dígitos.",
          }),
        ],
      });
      return true;
    }

    geral.set("cargo_cliente", cargoId);

    await safeReply(interaction, {
      components: [
        makeContainer({
          title: `${E.check} Cargo Configurado`,
          description: `O cargo <@&${cargoId}> será atribuído automaticamente após cada compra aprovada.`,
          footer: "-# Use /panel para continuar configurando.",
        }),
      ],
    });
    return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  CARGO DE STAFF (/info-user)
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_cargo_staff") {
    const cargoAtual = geral.get("cargo_staff") || null;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_cargo_staff_set")
        .setLabel("Definir Cargo")
        .setEmoji(E.edit)
        .setStyle(ButtonStyle.Primary),

      new ButtonBuilder()
        .setCustomId("panel_cargo_staff_clear")
        .setLabel("Remover Cargo")
        .setEmoji(E.delete)
        .setStyle(ButtonStyle.Danger)
        .setDisabled(!cargoAtual),

      new ButtonBuilder()
        .setCustomId("panel_back")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.shield} Cargo de Staff`,
          description: "Configure o cargo que terá acesso ao comando `/info-user` para gerenciar aplicações dos usuários.",
          sections: [
            [
              `**Cargo atual:** ${cargoAtual ? `<@&${cargoAtual}> (\`${cargoAtual}\`)` : `${E.negativo} Nenhum configurado`}`,
              ``,
              `${E.warn} Membros com este cargo poderão consultar, adicionar tempo e deletar apps via \`/info-user\`.`,
              `${E.warn} O owner e os administradores do painel sempre têm acesso independentemente deste cargo.`,
            ].join("\n"),
          ],
          rows: [row],
          footer: "-# Informe o ID do cargo (clique com botão direito no cargo → Copiar ID).",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_cargo_staff_set") {
    const modal = new ModalBuilder()
      .setCustomId("panel_modal_cargo_staff")
      .setTitle("Definir Cargo de Staff");

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("cargo_id")
          .setLabel("ID do cargo de staff")
          .setPlaceholder("Ex: 123456789012345678")
          .setValue(geral.get("cargo_staff") || "")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );

    await interaction.showModal(modal);
    return true;
  }

  if (cid === "panel_cargo_staff_clear") {
    geral.delete("cargo_staff");
    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.check} Cargo Removido`,
          description: "O cargo de staff foi removido. Apenas o owner e os administradores do painel poderão usar `/info-user`.",
          footer: "-# Use /panel para continuar configurando.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_modal_cargo_staff") {
    const cargoId = interaction.fields.getTextInputValue("cargo_id").trim();

    if (!/^\d{17,20}$/.test(cargoId)) {
      await safeReply(interaction, {
        components: [
          makeContainer({
            title: `${E.negativo} ID Inválido`,
            description: "O ID informado não é válido. Deve conter entre 17 e 20 dígitos.",
          }),
        ],
      });
      return true;
    }

    geral.set("cargo_staff", cargoId);

    await safeReply(interaction, {
      components: [
        makeContainer({
          title: `${E.check} Cargo de Staff Configurado`,
          description: `Membros com o cargo <@&${cargoId}> agora podem usar \`/info-user\` para gerenciar aplicações.`,
          footer: "-# Use /panel para continuar configurando.",
        }),
      ],
    });
    return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  CANAIS DE LOG
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_logs") {
    const logVendas      = geral.get("logsvendas")         || null;
    const logGeral       = geral.get("log_channel_id")     || null;
    const logBackup      = geral.get("logsbackup")         || null;
    const logExpira      = geral.get("log_expiracao_id")   || null;
    const logAppCriada   = geral.get("log_app_criada_id")  || null;
    const logTesteGratis = geral.get("log_teste_gratis_id")|| null;
    const logCarrinho    = geral.get("log_carrinho_id")    || null;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_logs_vendas")
        .setLabel("Log Vendas")
        .setEmoji(E.dollar)
        .setStyle(ButtonStyle.Primary),

      new ButtonBuilder()
        .setCustomId("panel_logs_geral")
        .setLabel("Log Geral")
        .setEmoji(E.log)
        .setStyle(ButtonStyle.Secondary),

      new ButtonBuilder()
        .setCustomId("panel_logs_backup")
        .setLabel("Log Backup")
        .setEmoji(E.diretorio)
        .setStyle(ButtonStyle.Secondary),

      new ButtonBuilder()
        .setCustomId("panel_logs_expiracao")
        .setLabel("Log Expirações")
        .setEmoji(E.clock)
        .setStyle(ButtonStyle.Secondary),
    );

    const row2 = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_logs_app_criada")
        .setLabel("Log Aplicações Criadas")
        .setEmoji(E.bot)
        .setStyle(ButtonStyle.Secondary),

      new ButtonBuilder()
        .setCustomId("panel_logs_teste_gratis")
        .setLabel("Log Teste Grátis")
        .setEmoji(E.gift)
        .setStyle(ButtonStyle.Secondary),

      new ButtonBuilder()
        .setCustomId("panel_logs_carrinhos")
        .setLabel("Log Carrinhos")
        .setEmoji(E.carrinho)
        .setStyle(ButtonStyle.Secondary),
    );

    const row3 = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_back")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary),
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.log} Canais de Log`,
          description: "Gerencie os canais onde o bot enviará os registros de cada evento.",
          sections: [
            [
              `${E.dollar} **Vendas:** ${logVendas ? `<#${logVendas}>` : `${E.negativo} Não configurado`}`,
              `${E.log} **Geral:** ${logGeral ? `<#${logGeral}>` : `${E.negativo} Não configurado`}`,
              `${E.diretorio} **Backup:** ${logBackup ? `<#${logBackup}>` : `${E.negativo} Não configurado`}`,
              `${E.clock} **Expirações:** ${logExpira ? `<#${logExpira}>` : `${E.negativo} Não configurado`}`,
            ].join("\n"),
            [
              `${E.bot} **Aplicações Criadas:** ${logAppCriada ? `<#${logAppCriada}>` : `${E.negativo} Não configurado`}`,
              `${E.gift} **Teste Grátis:** ${logTesteGratis ? `<#${logTesteGratis}>` : `${E.negativo} Não configurado`}`,
              `${E.carrinho} **Carrinhos:** ${logCarrinho ? `<#${logCarrinho}>` : `${E.negativo} Não configurado`}`,
            ].join("\n"),
          ],
          rows: [row, row2, row3],
          footer: "-# Clique em cada botão para alterar o canal correspondente.",
        }),
      ],
    });
    return true;
  }

  // Handlers para cada canal de log (padrão: abre modal)
  const logChannelMap = {
    "panel_logs_vendas":       { key: "logsvendas",          label: "Log de Vendas",              placeholder: "Canal onde as vendas serão registradas" },
    "panel_logs_geral":        { key: "log_channel_id",      label: "Log Geral",                  placeholder: "Canal de log geral do bot" },
    "panel_logs_backup":       { key: "logsbackup",          label: "Log de Backup",              placeholder: "Canal onde os backups serão enviados" },
    "panel_logs_expiracao":    { key: "log_expiracao_id",    label: "Log de Expirações",          placeholder: "Canal de avisos de expiração de bots" },
    "panel_logs_app_criada":   { key: "log_app_criada_id",   label: "Log de Aplicações Criadas",  placeholder: "Canal onde novas aplicações pagas serão logadas" },
    "panel_logs_teste_gratis": { key: "log_teste_gratis_id", label: "Log de Teste Grátis",        placeholder: "Canal onde os testes grátis criados serão logados" },
    "panel_logs_carrinhos":    { key: "log_carrinho_id",     label: "Log de Carrinhos",           placeholder: "Canal onde carrinhos criados/aprovados/cancelados serão logados" },
  };

  if (logChannelMap[cid]) {
    const info = logChannelMap[cid];
    const modal = new ModalBuilder()
      .setCustomId(`panel_modal_log_${info.key}`)
      .setTitle(info.label);

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("channel_id")
          .setLabel("ID do canal")
          .setPlaceholder(info.placeholder)
          .setValue(geral.get(info.key) || "")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );

    await interaction.showModal(modal);
    return true;
  }

  // Modal submit para logs
  if (cid.startsWith("panel_modal_log_")) {
    const dbKey = cid.replace("panel_modal_log_", "");
    const channelId = interaction.fields.getTextInputValue("channel_id").trim();

    if (!/^\d{17,20}$/.test(channelId)) {
      await safeReply(interaction, {
        components: [
          makeContainer({
            title: `${E.negativo} ID Inválido`,
            description: "O ID do canal não é válido. Deve conter entre 17 e 20 dígitos.",
          }),
        ],
      });
      return true;
    }

    geral.set(dbKey, channelId);

    await safeReply(interaction, {
      components: [
        makeContainer({
          title: `${E.check} Canal Configurado`,
          description: `O canal <#${channelId}> foi definido com sucesso para **${dbKey}**.`,
          footer: "-# Use /panel → Canais de Log para continuar.",
        }),
      ],
    });
    return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  EXPIRAÇÕES
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_expiracoes") {
    const agora    = Math.floor(Date.now() / 1000);
    const em7dias  = agora + 7 * 24 * 3600;
    const em1dia   = agora + 1 * 24 * 3600;
    const todos    = expiracao.all?.() || [];
    const total    = todos.length;

    const expirados    = todos.filter(e => e.data?.expiracao && e.data.expiracao < agora);
    const em1dLista    = todos.filter(e => e.data?.expiracao && e.data.expiracao >= agora && e.data.expiracao <= em1dia);
    const em7dLista    = todos.filter(e => e.data?.expiracao && e.data.expiracao >= agora && e.data.expiracao <= em7dias && e.data.expiracao > em1dia);
    const saudaveis    = total - expirados.length - em1dLista.length - em7dLista.length;

    // Lista primeiros 8 próximos a expirar
    const proximos = todos
      .filter(e => e.data?.expiracao && e.data.expiracao >= agora)
      .sort((a, b) => a.data.expiracao - b.data.expiracao)
      .slice(0, 8);

    const listaProximos = proximos.length > 0
      ? proximos.map(e => {
          const ts    = e.data.expiracao;
          const owner = e.data.owner ? `<@${e.data.owner}>` : "N/A";
          const emoji = ts <= em1dia ? E.negativo : ts <= em7dias ? E.warn : E.ligado;
          return `> ${emoji} App \`${e.id.slice(0,16)}\` • ${owner} • <t:${ts}:R>`;
        }).join("\n")
      : "> Nenhuma expiração próxima.";

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_expiracoes_limpar")
        .setLabel("Limpar Expirados")
        .setEmoji(E.delete)
        .setStyle(ButtonStyle.Danger)
        .setDisabled(expirados.length === 0),

      new ButtonBuilder()
        .setCustomId("panel_back")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.clock} Expirações de Planos`,
          description: "Acompanhe o status dos planos ativos e as próximas expirações.",
          sections: [
            [
              `${E.negativo} **Expirados:** \`${expirados.length}\` | ${E.warn} **Expira em 24h:** \`${em1dLista.length}\` | ${E.clock} **Expira em 7d:** \`${em7dLista.length}\` | ${E.ligado} **Saudáveis:** \`${saudaveis}\``,
              `${E.chart} **Total registrado:** \`${total}\``,
            ].join("\n"),
            `**Próximas ${proximos.length} expirações:**\n${listaProximos}`,
          ],
          rows: [row],
          footer: "-# Planos expirados podem ser removidos do banco de dados.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_expiracoes_limpar") {
    const agora  = Math.floor(Date.now() / 1000);
    const todos  = expiracao.all?.() || [];
    let removidos = 0;

    for (const e of todos) {
      if (e.data?.expiracao && e.data.expiracao < agora) {
        expiracao.delete?.(e.id);
        removidos++;
      }
    }

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.check} Expirados Removidos`,
          description: `**${removidos}** registro(s) de planos expirados foram removidos do banco de dados.`,
          footer: "-# Use /panel para continuar.",
        }),
      ],
    });
    return true;
  }


  if (cid === "panel_more") {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_logs").setLabel("Logs").setEmoji(E.log).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_stats").setLabel("Status").setEmoji(E.chart).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_gerar_key").setLabel("Gerar Key").setEmoji(E.gift).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_community").setLabel("Tickets/Sorteios").setEmoji(E.ticket).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary)
    );
    await safeUpdate(interaction,{components:[makeContainer({title:`${E.settings} Mais configurações`,description:"Ferramentas administrativas e relatórios.",rows:[row],color:null})]}); return true;
  }

  if (cid === "panel_roles") {
    const cliente=geral.get("cargo_cliente"), staff=geral.get("cargo_staff");
    const approver=geral.get("manual_approval_role_id") || process.env.MANUAL_APPROVAL_ROLE_ID || "";
    const row1=new ActionRowBuilder().addComponents(
      new RoleSelectMenuBuilder().setCustomId("panel_role_cliente_select").setPlaceholder("Cargo entregue após compra").setMinValues(1).setMaxValues(1)
    );
    const row2=new ActionRowBuilder().addComponents(
      new RoleSelectMenuBuilder().setCustomId("panel_role_staff_select").setPlaceholder("Cargo Staff").setMinValues(1).setMaxValues(1)
    );
    const row3=new ActionRowBuilder().addComponents(
      new RoleSelectMenuBuilder().setCustomId("panel_manual_approval_role_select").setPlaceholder("Cargo que pode confirmar compras manualmente").setMinValues(1).setMaxValues(1)
    );
    const row4=new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_manual_approval_role_clear").setLabel("Remover cargo aprovador").setStyle(ButtonStyle.Danger).setDisabled(!geral.get("manual_approval_role_id")),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary)
    );
    await safeUpdate(interaction,{components:[makeContainer({title:`${E.member} Cargos`,description:`Cliente: ${cliente?`<@&${cliente}>`:"não configurado"} • Staff: ${staff?`<@&${staff}>`:"não configurado"}\nAprovação manual: ${approver?`<@&${approver}>`:"somente administradores autorizados"}\n-# O cargo de cliente é aplicado após a compra. O cargo aprovador só autoriza confirmar compras pendentes; a autorização é verificada também no processamento.`,rows:[row1,row2,row3,row4],color:null})]}); return true;
  }
  if (cid === "panel_role_cliente_select" && interaction.isRoleSelectMenu()) { geral.set("cargo_cliente",interaction.values[0]); await safeReply(interaction,{content:`${E.check} Cargo de cliente salvo: <@&${interaction.values[0]}>.`}); return true; }
  if (cid === "panel_role_staff_select" && interaction.isRoleSelectMenu()) { geral.set("cargo_staff",interaction.values[0]); await safeReply(interaction,{content:`${E.check} Cargo Staff salvo: <@&${interaction.values[0]}>.`}); return true; }

  if (cid === "panel_manual_approval_role") {
    const configured = geral.get("manual_approval_role_id");
    const inherited = !configured && process.env.MANUAL_APPROVAL_ROLE_ID;
    const row = new ActionRowBuilder().addComponents(
      new RoleSelectMenuBuilder().setCustomId("panel_manual_approval_role_select")
        .setPlaceholder("Escolha o cargo aprovador").setMinValues(1).setMaxValues(1));
    const actions = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_manual_approval_role_clear").setLabel("Remover cargo salvo").setStyle(ButtonStyle.Danger).setDisabled(!configured),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Menu principal").setStyle(ButtonStyle.Secondary));
    await safeUpdate(interaction, { components: [makeContainer({
      title: "🛡️ Aprovação manual de compras",
      description: `Cargo autorizador: ${configured ? `<@&${configured}>` : inherited ? `<@&${process.env.MANUAL_APPROVAL_ROLE_ID}> (variável do servidor)` : "não configurado"}.\n-# O dono e administradores autorizados continuam aptos. A permissão é verificada no backend antes de aprovar um pagamento.`,
      rows: [row, actions],
    })] });
    return true;
  }

  if (cid === "panel_manual_approval_role_select" && interaction.isRoleSelectMenu()) {
    const roleId = String(interaction.values?.[0] || "");
    const role = /^\d{15,22}$/.test(roleId) ? await interaction.guild?.roles?.fetch(roleId).catch(() => null) : null;
    if (!role) {
      await safeReply(interaction, { content: "Cargo inválido ou removido. Escolha um cargo existente neste servidor." });
      return true;
    }
    geral.set("manual_approval_role_id", roleId);
    await safeReply(interaction, { content: `${E.check} Cargo aprovador salvo: <@&${roleId}>.` });
    return true;
  }

  if (cid === "panel_manual_approval_role_clear") {
    geral.delete("manual_approval_role_id");
    await safeReply(interaction, { content: `${E.check} Cargo salvo removido.${process.env.MANUAL_APPROVAL_ROLE_ID ? " A variável MANUAL_APPROVAL_ROLE_ID do servidor continua autorizando seu cargo até ser alterada na hospedagem." : ""}` });
    return true;
  }

  if (cid === "panel_plans") {
    const opts=(produto.all?.()||[])
      .filter(x=>x?.ID&&x?.data)
      .slice(0,25)
      .map(x=>({
        label:String(x.data.titulo||x.ID).slice(0,100),
        description:`Gerenciar planos de ${String(x.ID).slice(0,60)}`,
        value:String(x.ID),
        emoji:panelEmoji("store", "🏪")
      }));
    if(!opts.length){await safeReply(interaction,{content:`${E.warn} Nenhum produto encontrado.`});return true;}
    const row1=new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId("panel_plan_product").setPlaceholder("Escolha o produto").addOptions(opts)
    );
    const row2=new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setEmoji(E.arrow).setStyle(ButtonStyle.Secondary)
    );
    await safeUpdate(interaction,{components:[makeContainer({
      title:`${E.dollar} Planos`,
      description:"Escolha um produto para criar, editar ou excluir planos e configurar o painel público de compra.",
      rows:[row1,row2],
      color:null
    })]});
    return true;
  }

  if (cid === "panel_plan_product" && interaction.isStringSelectMenu()) {
    const id=interaction.values?.[0];
    if(!id || !produto.get(id)){await safeReply(interaction,{content:`${E.negativo} Produto não encontrado.`});return true;}
    setPanelContext(interaction, "product", id);
    await safeUpdate(interaction,{components:[buildPlanManagementPanel(id)]});
    return true;
  }

  if (cid === "panel_plan_base_edit") {
    const id=String(getPanelContext(interaction, "product")||"");
    const d=produto.get(id)||{};
    if(!id){await safeReply(interaction,{content:`${E.negativo} Selecione um produto primeiro.`});return true;}
    const m=new ModalBuilder().setCustomId("panel_modal_plans").setTitle(`Planos base • ${String(d.titulo||id).slice(0,25)}`);
    const vals=[
      ["diario","Diário • 1 dia",d.diario??0],
      ["mensal","Mensal • 30 dias",d.mensal??d.valor??5],
      ["trimensal","Trimestral • 90 dias",d.trimensal??0],
      ["anual","Anual • 365 dias",d.anual??0],
      ["ram","RAM por bot (MB)",d.memory??512]
    ];
    for(const [id2,label,val] of vals){
      m.addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId(id2).setLabel(label).setStyle(TextInputStyle.Short).setRequired(true).setValue(String(val))
      ));
    }
    await interaction.showModal(m);
    return true;
  }

  if (cid === "panel_modal_plans" && interaction.isModalSubmit()) {
    const id=String(getPanelContext(interaction, "product")||"");
    if(!id){await safeReply(interaction,{content:`${E.negativo} Produto da edição não encontrado.`});return true;}
    const num=k=>Number(String(interaction.fields.getTextInputValue(k)).replace(",","."));
    const v={diario:num("diario"),mensal:num("mensal"),trimensal:num("trimensal"),anual:num("anual"),memory:Math.round(num("ram"))};
    if(Object.values(v).some(x=>!Number.isFinite(x)||x<0)||v.memory<128){
      await safeReply(interaction,{content:`${E.negativo} Valores inválidos.`});return true;
    }
    for(const [k,val] of Object.entries(v)) produto.set(`${id}.${k}`,val);
    produto.set(`${id}.valor`,v.mensal);
    await safeReply(interaction,{components:[buildPlanManagementPanel(id)]});
    refreshPublishedPlanPanel(interaction,id);
    return true;
  }

  if (cid === "panel_plan_extra_create") {
    const id=String(getPanelContext(interaction, "product")||"");
    if(!id){await safeReply(interaction,{content:`${E.negativo} Selecione um produto primeiro.`});return true;}
    const current=Array.isArray(produto.get(`${id}.planosExtras`))?produto.get(`${id}.planosExtras`):[];
    if(current.length>=21){await safeReply(interaction,{content:`${E.warn} Limite de planos personalizados atingido.`});return true;}
    const m=new ModalBuilder().setCustomId("panel_modal_plan_extra_create").setTitle("Criar plano personalizado");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({id:"nome",label:"Nome do plano",required:true,maxLength:80,placeholder:"Ex.: 35 dias"})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"dias",label:"Duração em dias",required:true,maxLength:5,placeholder:"35"})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"valor",label:"Valor em R$",required:true,maxLength:12,placeholder:"7,50"}))
    );
    await interaction.showModal(m);return true;
  }

  if (cid === "panel_modal_plan_extra_create" && interaction.isModalSubmit()) {
    const id=String(getPanelContext(interaction, "product")||"");
    const nome=String(interaction.fields.getTextInputValue("nome")||"").trim().slice(0,80);
    const dias=Math.floor(Number(String(interaction.fields.getTextInputValue("dias")||"").replace(",",".")));
    const valor=Number(String(interaction.fields.getTextInputValue("valor")||"").replace(",","."));
    if(!id||!nome||!Number.isFinite(dias)||dias<1||dias>3650||!Number.isFinite(valor)||valor<=0||valor>100000){
      await safeReply(interaction,{content:`${E.negativo} Informe nome, duração entre 1 e 3650 dias e um valor maior que zero.`});return true;
    }
    const extras=Array.isArray(produto.get(`${id}.planosExtras`))?[...produto.get(`${id}.planosExtras`)]:[];
    extras.push({nome,dias,valor:Number(valor.toFixed(2))});
    produto.set(`${id}.planosExtras`,extras);
    await safeReply(interaction,{components:[buildPlanManagementPanel(id)]});
    refreshPublishedPlanPanel(interaction,id);return true;
  }

  if (cid === "panel_plan_extra_edit" || cid === "panel_plan_extra_delete") {
    const id=String(getPanelContext(interaction, "product")||"");
    const extras=Array.isArray(produto.get(`${id}.planosExtras`))?produto.get(`${id}.planosExtras`):[];
    const options=extras.map((plan,index)=>({
      label:String(plan?.nome||`Plano ${index+1}`).slice(0,100),
      description:`${Number(plan?.dias||0)} dia(s) • ${money(plan?.valor||0)}`.slice(0,100),
      value:String(index),
      emoji:E.dollar
    })).slice(0,25);
    if(!options.length){await safeReply(interaction,{content:`${E.warn} Este produto não possui planos personalizados.`});return true;}
    const action=cid.endsWith("delete")?"delete":"edit";
    const row=new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`panel_plan_extra_${action}_select`)
        .setPlaceholder(action==="delete"?"Escolha o plano para excluir":"Escolha o plano para editar")
        .addOptions(options)
    );
    await safeUpdate(interaction,{components:[makeContainer({
      title:action==="delete"?`${E.delete} Excluir plano`:`${E.edit} Editar plano`,
      description:action==="delete"?"Escolha o plano personalizado que será removido.":"Escolha o plano personalizado que deseja alterar.",
      rows:[row,new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("panel_plan_product_return").setLabel("Voltar").setEmoji(E.arrow).setStyle(ButtonStyle.Secondary))],
      color:null
    })]});
    return true;
  }

  if (cid === "panel_plan_product_return") {
    const id=String(getPanelContext(interaction, "product")||"");
    if(id) await safeUpdate(interaction,{components:[buildPlanManagementPanel(id)]});
    else await safeUpdate(interaction,{components:[buildMainPanel()]});
    return true;
  }

  if (cid === "panel_plan_extra_edit_select" && interaction.isStringSelectMenu()) {
    const id=String(getPanelContext(interaction, "product")||"");
    const index=Number(interaction.values?.[0]);
    const extras=Array.isArray(produto.get(`${id}.planosExtras`))?produto.get(`${id}.planosExtras`):[];
    const plan=extras[index];
    if(!plan){await safeReply(interaction,{content:`${E.negativo} Plano não encontrado.`});return true;}
    setPanelContext(interaction, "extra_index", index);
    const m=new ModalBuilder().setCustomId("panel_modal_plan_extra_edit").setTitle("Editar plano personalizado");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({id:"nome",label:"Nome do plano",required:true,maxLength:80,value:String(plan.nome||"")})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"dias",label:"Duração em dias",required:true,maxLength:5,value:String(plan.dias||1)})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"valor",label:"Valor em R$",required:true,maxLength:12,value:String(plan.valor||0)}))
    );
    await interaction.showModal(m);return true;
  }

  if (cid === "panel_modal_plan_extra_edit" && interaction.isModalSubmit()) {
    const id=String(getPanelContext(interaction, "product")||"");
    const index=Number(getPanelContext(interaction, "extra_index"));
    const extras=Array.isArray(produto.get(`${id}.planosExtras`))?[...produto.get(`${id}.planosExtras`)]:[];
    if(!Number.isInteger(index)||!extras[index]){await safeReply(interaction,{content:`${E.negativo} Plano não encontrado.`});return true;}
    const nome=String(interaction.fields.getTextInputValue("nome")||"").trim().slice(0,80);
    const dias=Math.floor(Number(String(interaction.fields.getTextInputValue("dias")||"").replace(",",".")));
    const valor=Number(String(interaction.fields.getTextInputValue("valor")||"").replace(",","."));
    if(!nome||!Number.isFinite(dias)||dias<1||dias>3650||!Number.isFinite(valor)||valor<=0||valor>100000){
      await safeReply(interaction,{content:`${E.negativo} Valores inválidos.`});return true;
    }
    extras[index]={...extras[index],nome,dias,valor:Number(valor.toFixed(2))};
    produto.set(`${id}.planosExtras`,extras);
    await safeReply(interaction,{components:[buildPlanManagementPanel(id)]});
    refreshPublishedPlanPanel(interaction,id);return true;
  }

  if (cid === "panel_plan_extra_delete_select" && interaction.isStringSelectMenu()) {
    const id=String(getPanelContext(interaction, "product")||"");
    const index=Number(interaction.values?.[0]);
    const extras=Array.isArray(produto.get(`${id}.planosExtras`))?[...produto.get(`${id}.planosExtras`)]:[];
    const plan=extras[index];
    if(!Number.isInteger(index)||!plan){await safeReply(interaction,{content:`${E.negativo} Plano não encontrado.`});return true;}
    extras.splice(index,1);
    produto.set(`${id}.planosExtras`,extras);
    await safeUpdate(interaction,{components:[buildPlanManagementPanel(id)]});
    refreshPublishedPlanPanel(interaction,id);
    return true;
  }

  if (cid === "panel_plan_info_channel") {
    const id = String(getPanelContext(interaction, "product") || "");
    const profile = planProfileKey(id);
    if (!profile) { await safeReply(interaction, { content: `${E.negativo} Selecione um bot primeiro.` }); return true; }
    await safeReply(interaction, { content: `Selecione o canal para publicar o /info de **${profile === "robux" ? "Valtrexbuxx" : "Valtrexsallers"}**.`,
      components: [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder()
        .setCustomId(`panel_plan_info_channel_select:${profile}`).setPlaceholder("Canal do /info")
        .setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1))] });
    return true;
  }

  if (cid.startsWith("panel_plan_info_channel_select:") && interaction.isChannelSelectMenu()) {
    const profile = cid.split(":")[1];
    if (!["sales", "robux"].includes(profile)) { await safeReply(interaction, { content: "Bot inválido." }); return true; }
    const selected = String(interaction.values?.[0] || "");
    const channel = selected ? await interaction.guild?.channels.fetch(selected).catch(() => null) : null;
    if (!channel || channel.type !== ChannelType.GuildText) { await safeReply(interaction, { content: "Selecione um canal de texto válido." }); return true; }
    geral.set(`info_channel_${profile}`, selected);
    await safeReply(interaction, { content: `${E.check} Canal do /info salvo: <#${selected}>.` });
    return true;
  }

  if (cid === "panel_plan_public_config") {
    const id=String(getPanelContext(interaction, "product")||"");
    const d=produto.get(id)||{};
    if(!id){await safeReply(interaction,{content:`${E.negativo} Selecione um produto primeiro.`});return true;}
    if(planProfileKey(id)==="robux"){
      const m=new ModalBuilder().setCustomId("panel_modal_plan_robux_appearance").setTitle("Aparência da compra de Robux");
      m.addComponents(
        new ActionRowBuilder().addComponents(makeTextInput({id:"banner",label:"Banner principal HTTPS",required:false,maxLength:500,value:String(d.planPublicBanner||d.banner||"")})),
        new ActionRowBuilder().addComponents(makeTextInput({id:"extra_banner",label:"Segundo banner HTTPS",required:false,maxLength:500,value:String(d.planPublicExtraBanner||"")})),
        new ActionRowBuilder().addComponents(makeTextInput({id:"placeholder",label:"Texto do menu de planos",required:false,maxLength:100,value:String(d.planPublicPlaceholder||"")})),
        new ActionRowBuilder().addComponents(makeTextInput({id:"demo_url",label:"Vídeo do YouTube (vazio desativa)",required:false,maxLength:500,value:String(d.planPublicDemoUrl||"")})),
        new ActionRowBuilder().addComponents(makeTextInput({id:"info",label:"Texto do Saiba Mais /info",style:TextInputStyle.Paragraph,required:false,maxLength:1800,value:String(d.planPublicInfo||"")}))
      );
      await interaction.showModal(m);return true;
    }
    const m=new ModalBuilder().setCustomId("panel_modal_plan_public_config").setTitle("Painel público de compra");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({id:"banner",label:"Banner HTTPS (vazio remove)",required:false,maxLength:500,value:String(d.banner||"")})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"placeholder",label:"Texto do menu de planos",required:false,maxLength:100,value:String(d.planPublicPlaceholder||"")})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"demo_url",label:"Vídeo do YouTube (vazio desativa)",required:false,maxLength:500,value:String(d.planPublicDemoUrl||"")})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"info",label:"Texto do Saiba Mais /info",style:TextInputStyle.Paragraph,required:false,maxLength:1800,value:String(d.planPublicInfo||"")}))
    );
    await interaction.showModal(m);return true;
  }

  if (cid === "panel_modal_plan_robux_appearance" && interaction.isModalSubmit()) {
    const id=String(getPanelContext(interaction, "product")||"");
    if(planProfileKey(id)!=="robux"){await safeReply(interaction,{content:`${E.negativo} Produto Robux não encontrado.`});return true;}
    const banner=String(interaction.fields.getTextInputValue("banner")||"").trim();
    const extraBanner=String(interaction.fields.getTextInputValue("extra_banner")||"").trim();
    const demoUrl=String(interaction.fields.getTextInputValue("demo_url")||"").trim();
    if([banner,extraBanner].some(url=>url&&!/^https:\/\//i.test(url))){
      await safeReply(interaction,{content:`${E.negativo} Os banners precisam usar HTTPS.`});return true;
    }
    if (demoUrl && !validDemoUrl(demoUrl)) { await safeReply(interaction,{content:`${E.negativo} Informe um link HTTPS do YouTube.`}); return true; }
    setOptionalDbValue(produto,`${id}.planPublicBanner`,banner);
    setOptionalDbValue(produto,`${id}.planPublicExtraBanner`,extraBanner);
    setOptionalDbValue(produto,`${id}.planPublicPlaceholder`,String(interaction.fields.getTextInputValue("placeholder")||"").trim().slice(0,100));
    setOptionalDbValue(produto,`${id}.planPublicDemoUrl`,demoUrl);
    setOptionalDbValue(produto,`${id}.planPublicInfo`,String(interaction.fields.getTextInputValue("info")||"").trim().slice(0,1800));
    await safeReply(interaction,{components:[buildPlanManagementPanel(id)]});
    refreshPublishedPlanPanel(interaction,id);return true;
  }

  if (cid === "panel_plan_robux_info_config") {
    await safeReply(interaction,{content:"O painel público agora exibe somente banner e menu. Configure em Banners / Menu Robux.",ephemeral:true});return true;
  }

  if (cid === "panel_modal_plan_robux_info_config" && interaction.isModalSubmit()) {
    await safeReply(interaction,{content:"O painel público agora exibe somente banner e menu. Abra Banners / Menu Robux para configurar.",ephemeral:true});return true;
  }

  if (cid === "panel_modal_plan_public_config" && interaction.isModalSubmit()) {
    const id=String(getPanelContext(interaction, "product")||"");
    if(planProfileKey(id)==="robux"){await safeReply(interaction,{content:`${E.negativo} Use Banners / Menu Robux para este produto.`});return true;}
    const banner=String(interaction.fields.getTextInputValue("banner")||"").trim();
    const placeholder=String(interaction.fields.getTextInputValue("placeholder")||"").trim().slice(0,100);
    const demoUrl=String(interaction.fields.getTextInputValue("demo_url")||"").trim();
    if(banner&&!/^https:\/\//i.test(banner)){
      await safeReply(interaction,{content:`${E.negativo} O banner precisa usar HTTPS.`});return true;
    }
    if (demoUrl && !validDemoUrl(demoUrl)) { await safeReply(interaction,{content:`${E.negativo} Informe um link HTTPS do YouTube.`}); return true; }
    setOptionalDbValue(produto,`${id}.banner`,banner);
    setOptionalDbValue(produto,`${id}.planPublicPlaceholder`,placeholder);
    setOptionalDbValue(produto,`${id}.planPublicDemoUrl`,demoUrl);
    setOptionalDbValue(produto,`${id}.planPublicInfo`,String(interaction.fields.getTextInputValue("info")||"").trim().slice(0,1800));
    await safeReply(interaction,{components:[buildPlanManagementPanel(id)]});
    refreshPublishedPlanPanel(interaction,id);return true;
  }

  if (cid === "panel_voice") {
    const channelId=geral.get("manager_voice_channel");
    const row1=new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId("panel_voice_channel_select").setPlaceholder("Escolha uma call").setChannelTypes(ChannelType.GuildVoice,ChannelType.GuildStageVoice).setMinValues(1).setMaxValues(1));
    const row2=new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_voice_join").setLabel("Entrar").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("panel_voice_leave").setLabel("Sair").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary)
    );
    await safeUpdate(interaction,{components:[makeContainer({title:`${E.bot} Manager na call`,description:`Canal: ${channelId?`<#${channelId}>`:"não configurado"}. O Manager fica conectado enquanto o processo estiver online.`,rows:[row1,row2],color:null})]});return true;
  }
  if (cid === "panel_voice_channel_select" && interaction.isChannelSelectMenu()) { geral.set("manager_voice_channel",interaction.values[0]); await safeReply(interaction,{content:`${E.check} Call configurada: <#${interaction.values[0]}>.`});return true; }
  if (cid === "panel_voice_join") {
    const channelId=String(geral.get("manager_voice_channel")||""); const ch=channelId?await interaction.guild.channels.fetch(channelId).catch(()=>null):null;
    if(!ch){await safeReply(interaction,{content:`${E.negativo} Configure uma call primeiro.`});return true;}
    try { const {joinVoiceChannel}=require("@discordjs/voice"); joinVoiceChannel({channelId:ch.id,guildId:interaction.guild.id,adapterCreator:interaction.guild.voiceAdapterCreator,selfDeaf:true,selfMute:false}); await safeReply(interaction,{content:`${E.check} Manager conectado em ${ch}.`}); }
    catch(err){console.error("[VOICE JOIN]",err);await safeReply(interaction,{content:`${E.negativo} Falha ao entrar na call: ${String(err.message||err).slice(0,160)}`});} return true;
  }
  if (cid === "panel_voice_leave") { try{const {getVoiceConnection}=require("@discordjs/voice"); getVoiceConnection(interaction.guild.id)?.destroy(); await safeReply(interaction,{content:`${E.check} Manager removido da call.`});}catch(err){await safeReply(interaction,{content:`${E.negativo} Não foi possível sair da call.`});} return true; }

  if (cid === "panel_payments") {
    const selected = require("../functions/payments/routing").checkoutProvider(geral);
    const route = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId("panel_checkout_provider").setPlaceholder("Pagamento do checkout do servidor")
      .addOptions([
        { label: "IMAP — confirmação bancária", value: "imap", default: selected === "imap", emoji: panelEmoji("bank", "🏦") },
        { label: "PIX — conferência manual", value: "manual", default: selected === "manual", emoji: panelEmoji("pix", "💠") },
        { label: "MagnusPay — checkout", value: "magnuspay", default: selected === "magnuspay", emoji: panelEmoji("wallet", "👛") },
        { label: "WyvPay — checkout legado", value: "wyvpay", default: selected === "wyvpay", emoji: panelEmoji("wallet", "👛") },
      ]));
    const row1 = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_pay_manual_config").setLabel("Chave PIX do checkout").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_pay_imap_config").setLabel("Conta IMAP").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_imap_rules").setLabel("Regras do IMAP").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_imap_test").setLabel("Testar IMAP").setStyle(ButtonStyle.Primary)
    );
    const row2 = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_renewal_magnus").setLabel("MagnusPay da renovação DM").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel_renewal_test").setLabel("Testar renovação").setStyle(ButtonStyle.Secondary)
    );
    const row3 = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_pay_magnus_config").setLabel("MagnusPay do checkout").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_pay_magnus_test").setLabel("Testar checkout Magnus").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary)
    );
    const magnus = require("../functions/payments/magnuspay");
    await safeUpdate(interaction, { components: [makeContainer({ title: `${E.pix} Pagamentos por finalidade`,
      description: `Checkout do servidor: **${selected}**.\nRenovação por DM: **MagnusPay**, ${geral.get("renewal_magnus_enabled") !== false && magnus.isConfigured("renewal") ? "ativa" : "desativada ou sem credencial"}.\nAs configurações são independentes. IMAP só aprova avisos bancários autenticados com valor e identificador exatos; os demais exigem conferência.`,
      rows: [route, row1, row2, row3], color: null })] });
    return true;
  }
  if (cid === "panel_checkout_provider" && interaction.isStringSelectMenu()) {
    const selected = interaction.values[0];
    if (!["imap", "manual", "magnuspay", "wyvpay"].includes(selected)) return true;
    geral.set("checkout_provider", selected);
    if (selected === "imap") geral.set("pay_imap_enabled", true);
    await safeReply(interaction, { content: `Checkout definido como **${selected}**.${selected === "imap" ? " IMAP foi ativado; ele aparecerá quando conta, senha, remetente, destinatário e chave PIX estiverem completos." : ""} A renovação por DM continua separada.` });
    return true;
  }
  if (cid === "panel_renewal_magnus") {
    const modal = new ModalBuilder().setCustomId("panel_modal_renewal_magnus").setTitle("MagnusPay — renovação por DM");
    modal.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({ id: "api_key", label: "API Key (vazio mantém a salva)", required: false, maxLength: 400 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "enabled", label: "Ativar renovação? sim/não", required: true, value: geral.get("renewal_magnus_enabled") !== false ? "sim" : "não", maxLength: 5 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "fee", label: "Taxa para o cliente? sim/não", required: true, value: geral.get("renewal_magnus_fee_to_customer") === true ? "sim" : "não", maxLength: 5 }))
    );
    await interaction.showModal(modal); return true;
  }
  if (cid === "panel_modal_renewal_magnus" && interaction.isModalSubmit()) {
    const key = interaction.fields.getTextInputValue("api_key").trim();
    if (key) secretStore.set("magnus.renewal_api_key", key);
    geral.set("renewal_magnus_enabled", parseToggleValue(interaction.fields.getTextInputValue("enabled"), false));
    geral.set("renewal_magnus_fee_to_customer", parseToggleValue(interaction.fields.getTextInputValue("fee"), false));
    await safeReply(interaction, { content: "Configuração de renovação salva. O checkout não foi alterado. Use Testar renovação para conferir a credencial." }); return true;
  }
  if (cid === "panel_renewal_test" || cid === "panel_imap_test") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      if (cid === "panel_imap_test") await require("../functions/payments/imapReceipts").testConnection();
      else await require("../functions/payments/magnuspay").getBalance({ scope: "renewal" });
      await interaction.editReply({ content: "Conexão validada. Isso não cria cobranças nem confirma pagamentos de teste." });
    } catch { await interaction.editReply({ content: "A conexão não foi validada. Confira endereço, credencial e permissões do serviço." }); }
    return true;
  }
  if (cid === "panel_imap_rules") {
    const modal = new ModalBuilder().setCustomId("panel_modal_imap_rules").setTitle("Regras de confirmação IMAP");
    modal.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({ id: "senders", label: "Remetentes do banco (separe por vírgula)", required: true, value: secretStore.get("imap.senders", ""), maxLength: 500 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "recipient", label: "Destinatário original dos avisos do banco", required: true, value: secretStore.get("imap.recipient", secretStore.get("imap.email", "")), maxLength: 200 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "mailbox", label: "Pasta IMAP", required: true, value: secretStore.get("imap.mailbox", "INBOX"), maxLength: 100 }))
    );
    await interaction.showModal(modal); return true;
  }
  if (cid === "panel_modal_imap_rules" && interaction.isModalSubmit()) {
    const senders = interaction.fields.getTextInputValue("senders").toLowerCase().split(/[,;\s]+/).filter(Boolean);
    const recipient = interaction.fields.getTextInputValue("recipient").trim().toLowerCase();
    if (!senders.length || ![...senders, recipient].every(value => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value))) {
      await safeReply(interaction, { content: "Informe endereços de e-mail completos e válidos." }); return true;
    }
    secretStore.set("imap.senders", senders.join(",")); secretStore.set("imap.recipient", recipient);
    secretStore.set("imap.mailbox", interaction.fields.getTextInputValue("mailbox").trim() || "INBOX");
    await safeReply(interaction, { content: "Regras salvas. Só serão aceitos e-mails com assinatura DKIM válida, destinatário correto, Pix recebido, identificador E2E, TXID e valor exatos. Avisos incompletos exigem conferência manual." }); return true;
  }

  if (["panel_pay_manual_toggle", "panel_pay_imap_toggle", "panel_pay_magnus_toggle"].includes(cid)) {
    const map = {
      panel_pay_manual_toggle: ["pay_pix_manual_enabled", true],
      panel_pay_imap_toggle: ["pay_imap_enabled", false],
      panel_pay_magnus_toggle: ["pay_magnus_enabled", false],
    };
    const [key, defaultValue] = map[cid];
    const current = key === "pay_pix_manual_enabled" ? geral.get(key) !== false : geral.get(key) === true;
    const next = !current;
    geral.set(key, next);
    await safeReply(interaction, { content: `${E.check} Forma de pagamento ${next ? "ativada" : "desativada"}.` });
    return true;
  }

  if (cid === "panel_pay_manual_config") {
    const m = new ModalBuilder().setCustomId("panel_modal_pay_manual").setTitle("PIX manual");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({
        id: "pix_key",
        label: "Chave PIX",
        required: true,
        value: secretStore.get("pix.key", geral.get("pix_key") || ""),
        placeholder: "CPF, CNPJ, e-mail, telefone ou chave aleatória",
        maxLength: 200,
      })),
      new ActionRowBuilder().addComponents(makeTextInput({
        id: "pix_name",
        label: "Nome do recebedor (opcional)",
        required: false,
        value: secretStore.get("pix.name", geral.get("pix_nome") || ""),
        maxLength: 100,
      })),
      new ActionRowBuilder().addComponents(makeTextInput({
        id: "enabled",
        label: "Ativar agora? sim/não",
        required: true,
        value: geral.get("pay_pix_manual_enabled") !== false ? "sim" : "não",
        maxLength: 5,
      }))
    );
    await interaction.showModal(m);
    return true;
  }

  if (cid === "panel_modal_pay_manual" && interaction.isModalSubmit()) {
    const pixKey = interaction.fields.getTextInputValue("pix_key").trim();
    const pixName = interaction.fields.getTextInputValue("pix_name").trim();
    if (!pixKey) {
      await safeReply(interaction, { content: `${E.negativo} Informe uma chave PIX válida.` });
      return true;
    }
    secretStore.set("pix.key", pixKey);
    secretStore.set("pix.name", pixName);
    geral.set("pix_key", pixKey);
    setOptionalDbValue(geral, "pix_nome", pixName);
    const enabled = parseToggleValue(interaction.fields.getTextInputValue("enabled"), true);
    geral.set("pay_pix_manual_enabled", enabled);
    await safeReply(interaction, { content: `${E.check} PIX salvo com sucesso • ${enabled ? "ON" : "OFF"}.` });
    return true;
  }

  if (cid === "panel_pay_imap_config") {
    const m = new ModalBuilder().setCustomId("panel_modal_pay_imap").setTitle("IMAP • Banco/caixa de e-mail");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({ id: "email", label: "E-mail da conta", required: true, value: secretStore.get("imap.email", ""), maxLength: 200 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "password", label: "Senha/app password (vazio mantém)", style: TextInputStyle.Paragraph, required: false, maxLength: 400 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "host", label: "Servidor IMAP", required: true, value: secretStore.get("imap.host", "imap.gmail.com"), maxLength: 200 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "port", label: "Porta IMAP", required: true, value: secretStore.get("imap.port", "993"), maxLength: 6 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "enabled", label: "Ativar agora? sim/não", required: true, value: geral.get("pay_imap_enabled") === true ? "sim" : "não", maxLength: 5 }))
    );
    await interaction.showModal(m);
    return true;
  }

  if (cid === "panel_modal_pay_imap" && interaction.isModalSubmit()) {
    const port = Number(interaction.fields.getTextInputValue("port"));
    if (!Number.isInteger(port) || port < 1 || port > 65535) { await safeReply(interaction, { content: "Porta IMAP inválida." }); return true; }
    const email = String(interaction.fields.getTextInputValue("email") || "").trim();
    const host = String(interaction.fields.getTextInputValue("host") || "").trim();
    if (!email || !host) { await safeReply(interaction, { content: "Informe o e-mail e o servidor IMAP." }); return true; }
    for (const k of ["email", "password", "host", "port"]) {
      const value = interaction.fields.getTextInputValue(k).trim();
      if (k !== "password" || value) secretStore.set(`imap.${k}`, value);
    }
    const enabled = parseToggleValue(interaction.fields.getTextInputValue("enabled"), true);
    geral.set("pay_imap_enabled", enabled);
    if (enabled) geral.set("checkout_provider", "imap");
    const service = require("../functions/payments/imapReceipts");
    const status = service.configurationStatus();
    await safeReply(interaction, { content: `${E.check} IMAP salvo • ${enabled ? "ON" : "OFF"}${enabled ? " • definido como checkout atual" : ""}.\n${status.configured ? "Configuração completa para aparecer no checkout." : `Ainda falta: ${status.missing.join(", ")}.`}` });
    return true;
  }

  if (cid === "panel_pay_magnus_config") {
    const m = new ModalBuilder().setCustomId("panel_modal_pay_magnus").setTitle("MagnusPay — checkout");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({ id: "api_key", label: "API Key MagnusPay", style: TextInputStyle.Paragraph, required: true, value: secretStore.get("magnus.api_key", process.env.MAGNUSPAY_API_KEY || ""), maxLength: 400 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "fee_customer", label: "Taxa para cliente? true/false", required: true, value: String(geral.get("magnus_fee_to_customer") === true), maxLength: 5 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "enabled", label: "Ativar agora? sim/não", required: true, value: geral.get("pay_magnus_enabled") === true ? "sim" : "não", maxLength: 5 }))
    );
    await interaction.showModal(m);
    return true;
  }

  if (cid === "panel_modal_pay_magnus" && interaction.isModalSubmit()) {
    const apiKey = interaction.fields.getTextInputValue("api_key").trim();
    if (!apiKey) {
      await safeReply(interaction, { content: `${E.negativo} Informe a API Key da MagnusPay.` });
      return true;
    }
    secretStore.set("magnus.api_key", apiKey);
    geral.set("magnus_fee_to_customer", parseToggleValue(interaction.fields.getTextInputValue("fee_customer"), false));
    const enabled = parseToggleValue(interaction.fields.getTextInputValue("enabled"), true);
    geral.set("pay_magnus_enabled", enabled);
    await safeReply(interaction, { content: `${E.check} MagnusPay salva • ${enabled ? "ON" : "OFF"}.` });
    return true;
  }

  if (cid === "panel_pay_magnus_test") {
    try {
      if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const magnus = require("../functions/payments/magnuspay.js");
      const bal = await magnus.getBalance();
      await interaction.editReply({ content: `${E.check} MagnusPay respondeu corretamente. Saldo disponível: **R$ ${Number(bal).toFixed(2)}**.` });
    } catch (err) {
      await safeReply(interaction, { content: `${E.negativo} MagnusPay não respondeu corretamente: ${String(err.message || err).slice(0, 180)}` });
    }
    return true;
  }
  if (cid === "panel_wallet") {
    const modal=new ModalBuilder().setCustomId("panel_modal_wallet").setTitle("VWallet");
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("sale_fee").setLabel("Taxa por venda (R$)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(geral.get("vwallet_sale_fee")??"0.20"))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("withdraw_fee").setLabel("Taxa de saque (R$)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(geral.get("vwallet_withdraw_fee")??"3.80"))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("min_withdraw").setLabel("Saque mínimo (R$)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(geral.get("vwallet_min_withdraw")??"20"))) );
    await interaction.showModal(modal); return true;
  }
  if(cid==="panel_modal_wallet"&&interaction.isModalSubmit()) { const n=x=>Number(String(x).replace(",",".")); const a=n(interaction.fields.getTextInputValue("sale_fee")),b=n(interaction.fields.getTextInputValue("withdraw_fee")),c=n(interaction.fields.getTextInputValue("min_withdraw")); if([a,b,c].some(x=>!Number.isFinite(x)||x<0)) {await safeReply(interaction,{content:`${E.negativo} Valores inválidos.`});return true;} geral.set("vwallet_sale_fee",a);geral.set("vwallet_withdraw_fee",b);geral.set("vwallet_min_withdraw",c);geral.set("bot_wallet_enabled",true); await safeReply(interaction,{content:`${E.check} VWallet configurada.`});return true; }
  if (cid === "panel_infra") {
    await safeUpdate(interaction,{components:[buildInfraPanel()]});return true;
  }
  if (cid === "panel_infra_primary_select" && interaction.isStringSelectMenu()) {
    const selected = interaction.values?.[0];
    if (!["enzonic", "shardcloud"].includes(selected)) {
      await safeReply(interaction, { content: "Servidor inválido." }); return true;
    }
    geral.set("infra_primary_provider", selected);
    await safeUpdate(interaction, { components: [buildInfraPanel()] }); return true;
  }
  if (cid === "panel_infra_stats") {
    await interaction.deferUpdate();
    await infraStats.refresh({ force: true });
    await interaction.editReply({components:[buildInfraPanel()],flags:MessageFlags.IsComponentsV2});
    return true;
  }
  if (cid === "panel_slot_capacity") {
    const modal = new ModalBuilder().setCustomId("panel_modal_slot_capacity").setTitle("Capacidade contratada por API");
    modal.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({ id: "slot", label: "Número da API (1 a 16)", required: true, value: "1", maxLength: 2 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "apps", label: "Máximo de bots (0 = sem limite local)", required: true, value: "0", maxLength: 5 })),
      new ActionRowBuilder().addComponents(makeTextInput({ id: "ram", label: "RAM total em MB (0 = sem limite local)", required: true, value: "0", maxLength: 7 }))
    );
    await interaction.showModal(modal); return true;
  }
  if (cid === "panel_modal_slot_capacity" && interaction.isModalSubmit()) {
    const slot = Number(interaction.fields.getTextInputValue("slot"));
    const maxApps = Number(interaction.fields.getTextInputValue("apps"));
    const ramMb = Number(interaction.fields.getTextInputValue("ram"));
    if (![slot, maxApps, ramMb].every(Number.isInteger) || slot < 1 || slot > 16 || maxApps < 0 || maxApps > 10000 || ramMb < 0 || ramMb > 1048576 || (ramMb > 0 && ramMb < 256)) {
      await safeReply(interaction, { content: "Valores inválidos. Use API 1–16, quantidade positiva ou zero e RAM em MB." }); return true;
    }
    geral.set(`host_capacity_${slot}`, { maxApps, ramMb });
    await safeReply(interaction, { content: `Limites da API ${slot} salvos: ${maxApps || "sem limite local"} bots; ${ramMb || "sem limite local"} MB. Isso não aumenta os recursos contratados. Variáveis de ambiente específicas da API têm prioridade.` }); return true;
  }
  if(cid==="panel_infra_edit"){
    const m=new ModalBuilder().setCustomId("panel_modal_infra").setTitle("Infraestrutura");
    m.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("slots").setLabel("Limite total de bots gerenciados").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(geral.get("infra_slots")||64))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("ram").setLabel("RAM Python (MB)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(geral.get("infra_ram_python")||350))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("ram_node").setLabel("RAM Node.js (MB)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(geral.get("infra_ram_node")||350)))
    );
    await interaction.showModal(m);return true;
  }
  if(cid==="panel_modal_infra"&&interaction.isModalSubmit()){
    const slots=Math.max(1,Math.min(512,parseInt(interaction.fields.getTextInputValue("slots"))||64));
    const ram=Math.max(256,Math.min(8192,parseInt(interaction.fields.getTextInputValue("ram"))||350));
    const ramNode=Math.max(256,Math.min(8192,parseInt(interaction.fields.getTextInputValue("ram_node"))||350));
    geral.set("infra_slots",slots);geral.set("infra_ram_python",ram);geral.set("infra_ram_node",ramNode);geral.set("infra_default_ram",Math.max(ram,ramNode));
    await safeReply(interaction,{content:`${E.check} Infra salva: ${slots} slots • Python ${ram} MB • Node ${ramNode} MB.`});return true;
  }
  if(cid==="panel_infra_providers"){
    const providers=["shardcloud","enzonic","heaven","xsystem","monkey"];
    const providerConfigured=(p)=>{
      if(p==="shardcloud") return secretStore.configured("host.shardcloud.token") || !!String(process.env.SHARDCLOUD_API_TOKEN||process.env.SHARDCLOUD_API_KEY||process.env.SHARDCLOUD_TOKEN||"").trim() || Array.from({length:16},(_,i)=>String(process.env[`SHARDCLOUD_${i+1}_API_TOKEN`]||process.env[`SHARDCLOUD_${i+1}_API_KEY`]||"").trim()).some(Boolean);
      return secretStore.configured(`host.${p}.token`) || !!String(process.env[`${p.toUpperCase()}_TOKEN`]||"").trim();
    };
    const lines=providers.map(p=>`**${p}:** ${providerConfigured(p)?"credencial salva":"não configurado"}`).join("\n");
    const row=new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId("panel_infra_provider_select").setPlaceholder("Configurar servidor").addOptions(providers.map(p=>({label:p,value:p,description:p==="shardcloud"?"ShardCloud: somente API Key":"Credenciais e endpoint de "+p,emoji:panelEmoji(p==="shardcloud"?"cloud":"website", "☁️")}))));
    const back=new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary));
    await safeUpdate(interaction,{components:[makeContainer({title:`${E.config} Servidores`,description:`${lines}\n\n**ShardCloud:** usa somente API Key. Você pode manter até 16 APIs extras no .env para distribuir os bots automaticamente.`,rows:[row,back],color:null})]});return true;
  }
  if(cid==="panel_infra_provider_select"&&interaction.isStringSelectMenu()){
    const p=interaction.values[0]; geral.set("panel_provider_edit",p);
    if(p==="shardcloud"){
      const configured=shardcloud.getTokenSlots().map(x=>x.slot);
      const row1=new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("panel_shard_slots_1_5").setLabel("APIs 1-5").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("panel_shard_slots_6_10").setLabel("APIs 6-10").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("panel_shard_slots_11_15").setLabel("APIs 11-15").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("panel_shard_slots_16").setLabel("API 16").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("panel_shard_test").setLabel("Testar APIs").setStyle(ButtonStyle.Success)
      );
      const row2=new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("panel_infra_providers").setLabel("Voltar").setStyle(ButtonStyle.Secondary));
      await safeUpdate(interaction,{components:[makeContainer({title:`${E.config} ShardCloud`,description:`A **ShardCloud é o provedor principal para novos bots**.
Slots configurados: **${configured.length?configured.join(", "):"nenhum"}**
O teste abaixo valida a API REST real da ShardCloud antes de qualquer deploy; Enzonic/CamposCloud não são usadas no fluxo de criação.`,rows:[row1,row2],color:null})]});return true;
    }
    const m=new ModalBuilder().setCustomId("panel_modal_provider").setTitle(`Servidor • ${p}`);
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({id:"base",label:"API Base URL",required:false,value:secretStore.get(`host.${p}.base`,""),maxLength:400})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"token",label:"Token/API Key",style:TextInputStyle.Paragraph,required:false,value:secretStore.get(`host.${p}.token`,""),maxLength:400})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"runtime",label:"Runtime: python/node/any",required:true,value:String(geral.get(`host_${p}_runtime`)||"any"),maxLength:10})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"ram",label:"RAM por app (MB)",required:true,value:String(geral.get(`host_${p}_ram`)||350),maxLength:5}))
    );
    await interaction.showModal(m);return true;
  }
  if(cid.startsWith("panel_shard_slots_")){
    const suffix=cid.replace("panel_shard_slots_","");
    const ranges={"1_5":[1,2,3,4,5],"6_10":[6,7,8,9,10],"11_15":[11,12,13,14,15],"16":[16]};
    const slots=ranges[suffix];
    if(slots){
      const m=new ModalBuilder().setCustomId(`panel_modal_shard_slots_${suffix}`).setTitle(`ShardCloud • API${slots.length>1?"s":""} ${slots[0]}${slots.length>1?`-${slots[slots.length-1]}`:""}`);
      for(const n of slots){
        m.addComponents(new ActionRowBuilder().addComponents(makeTextInput({id:`token_${n}`,label:`API Key • slot ${n}`,style:TextInputStyle.Paragraph,required:false,value:secretStore.get(`host.shardcloud.token_${n}`,n===1?secretStore.get("host.shardcloud.token",""):""),maxLength:400})));
      }
      await interaction.showModal(m);return true;
    }
  }
  if(cid.startsWith("panel_modal_shard_slots_")&&interaction.isModalSubmit()){
    const suffix=cid.replace("panel_modal_shard_slots_","");
    const ranges={"1_5":[1,2,3,4,5],"6_10":[6,7,8,9,10],"11_15":[11,12,13,14,15],"16":[16]};
    const slots=ranges[suffix]||[];
    secretStore.set("host.shardcloud.base","https://shardcloud.app/api");
    for(const n of slots){
      const value=interaction.fields.getTextInputValue(`token_${n}`).trim();
      secretStore.set(`host.shardcloud.token_${n}`,value);
      if(n===1) secretStore.set("host.shardcloud.token",value);
    }
    geral.set("host_shardcloud_ram",350);geral.set("host_shardcloud_runtime","any");
    const configured=shardcloud.getTokenSlots().map(x=>x.slot);
    await safeReply(interaction,{content:`${E.check} ShardCloud salva. Slots ativos: ${configured.length?configured.join(", "):"nenhum"}.`});return true;
  }
  if(cid==="panel_shard_test"){
    if(!interaction.deferred&&!interaction.replied) await interaction.deferReply({flags:MessageFlags.Ephemeral}).catch(()=>{});
    const slots=shardcloud.getTokenSlots();
    if(!slots.length){await interaction.editReply({content:`${E.warn} Nenhuma API da ShardCloud configurada.`}).catch(()=>{});return true;}
    const results=[];
    for(const entry of slots){
      try{const r=await shardcloud.testToken(entry.token);results.push(`✅ Slot ${entry.slot}: OK • ${r.apps} app(s)`);}catch(err){results.push(`❌ Slot ${entry.slot}: ${String(err.message||err).slice(0,120)}`);}
    }
    await interaction.editReply({content:results.join("\n").slice(0,1900)}).catch(()=>{});return true;
  }
  if(cid==="panel_modal_provider_shardcloud"&&interaction.isModalSubmit()){
    // Compatibilidade com uma interação aberta antes da atualização R8.
    secretStore.set("host.shardcloud.base","https://shardcloud.app/api");
    const token=interaction.fields.getTextInputValue("token").trim();
    secretStore.set("host.shardcloud.token",token);secretStore.set("host.shardcloud.token_1",token);
    for(const n of [2,3,4,5]) secretStore.set(`host.shardcloud.token_${n}`,interaction.fields.getTextInputValue(`token_${n}`).trim());
    geral.set("host_shardcloud_ram",350);geral.set("host_shardcloud_runtime","any");
    await safeReply(interaction,{content:`${E.check} APIs da ShardCloud salvas.`});return true;
  }
  if(cid==="panel_modal_provider"&&interaction.isModalSubmit()){
    const p=String(geral.get("panel_provider_edit")||"");if(!p){await safeReply(interaction,{content:`${E.negativo} Servidor não encontrado.`});return true;}secretStore.set(`host.${p}.base`,interaction.fields.getTextInputValue("base").trim());secretStore.set(`host.${p}.token`,interaction.fields.getTextInputValue("token").trim());geral.set(`host_${p}_runtime`,interaction.fields.getTextInputValue("runtime").trim().toLowerCase());geral.set(`host_${p}_ram`,Math.max(256,parseInt(interaction.fields.getTextInputValue("ram"))||350));await safeReply(interaction,{content:`${E.check} Servidor **${p}** salvo.`});return true;
  }
  if(cid==="panel_test_bots"){
    const tests=(infoapps.all?.()||[]).filter(x=>String(x.data?.tipo||"").toLowerCase().includes("free")||x.data?.trial===true);
    const enabled=geral.get("trial_enabled")!==false;
    const maxActive=Math.max(0,Number(geral.get("trial_max_active")||0));
    const row1=new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_test_config").setLabel("Configurar painel").setEmoji(E.edit).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel_test_duration").setLabel("Duração").setEmoji(E.clock).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_test_rules").setLabel("Regras").setEmoji(E.settings).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_test_advanced").setLabel("Avançado").setEmoji(E.config).setStyle(ButtonStyle.Secondary)
    );
    const row2=new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_test_reset_user").setLabel("Liberar teste").setEmoji(E.reload).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setEmoji(E.arrow).setStyle(ButtonStyle.Secondary)
    );
    await safeUpdate(interaction,{components:[makeContainer({title:`${E.gift} Teste grátis`,description:`Status: **${enabled?"ON":"OFF"}** • registrados: **${tests.length}** • duração: **${Number(geral.get("trial_hours")||24)}h** • limite simultâneo: **${maxActive||"sem limite"}**.\nO cliente administra o bot pela Central de Comando${geral.get("trial_allow_renew")===false?".":" e pode renovar pelo botão Renovar Bot."}`,rows:[row1,row2],color:null})]});return true;
  }
  if(cid==="panel_test_config"){
    const m=new ModalBuilder().setCustomId("panel_modal_test_config").setTitle("Painel de teste");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({id:"title",label:"Título",required:true,value:String(geral.get("trial_title")||"Teste grátis"),maxLength:100})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"desc",label:"Descrição",style:TextInputStyle.Paragraph,required:true,value:String(geral.get("trial_description")||"Teste um dos bots antes de contratar um plano."),maxLength:900})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"banner",label:"Banner URL HTTPS (opcional)",required:false,value:String(geral.get("trial_banner")||""),maxLength:400}))
    );
    await interaction.showModal(m);return true;
  }
  if(cid==="panel_modal_test_config"&&interaction.isModalSubmit()){
    const title=interaction.fields.getTextInputValue("title").trim().slice(0,100);
    const desc=interaction.fields.getTextInputValue("desc").trim().slice(0,900);
    const banner=interaction.fields.getTextInputValue("banner").trim().slice(0,400);
    if(!title||!desc){await safeReply(interaction,{content:`${E.negativo} Título e descrição não podem ficar vazios.`});return true;}
    if(banner&&!/^https:\/\//i.test(banner)){await safeReply(interaction,{content:`${E.negativo} O banner precisa usar uma URL HTTPS válida.`});return true;}
    geral.set("trial_title",title);
    geral.set("trial_description",desc);
    setOptionalDbValue(geral,"trial_banner",banner);
    await safeReply(interaction,{content:`${E.check} Painel de teste atualizado.`});return true;
  }
  if(cid==="panel_test_duration"){
    const m=new ModalBuilder().setCustomId("panel_modal_test_duration").setTitle("Duração do teste grátis");
    const current=Math.max(1,Math.min(720,Number(geral.get("trial_hours")||24)));
    const maxHours=Math.max(1,Math.min(720,Number(geral.get("trial_max_hours")||168)));
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({id:"hours",label:"Duração do teste em horas",required:true,value:String(current),placeholder:"Ex.: 24",maxLength:3})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"max_hours",label:"Máximo permitido em horas",required:true,value:String(maxHours),placeholder:"Ex.: 168",maxLength:3}))
    );
    await interaction.showModal(m);return true;
  }
  if(cid==="panel_modal_test_duration"&&interaction.isModalSubmit()){
    const hoursRaw=String(interaction.fields.getTextInputValue("hours")||"").trim();
    const maxRaw=String(interaction.fields.getTextInputValue("max_hours")||"").trim();
    if(!/^\d{1,3}$/.test(hoursRaw)||!/^\d{1,3}$/.test(maxRaw)){
      await safeReply(interaction,{content:`${E.negativo} Use somente números inteiros entre 1 e 720 horas.`});return true;
    }
    const hours=Number(hoursRaw), maxHours=Number(maxRaw);
    if(hours<1||hours>720||maxHours<1||maxHours>720||hours>maxHours){
      await safeReply(interaction,{content:`${E.negativo} A duração deve ficar entre 1 e 720 horas e não pode ultrapassar o máximo permitido.`});return true;
    }
    geral.set("trial_hours",hours);
    geral.set("trial_max_hours",maxHours);
    await safeReply(interaction,{content:`${E.check} Duração alterada para **${hours}h** (máximo: **${maxHours}h**).`});return true;
  }
  if(cid==="panel_test_rules"){
    const m=new ModalBuilder().setCustomId("panel_modal_test_rules").setTitle("Regras do teste");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({id:"footer",label:"Rodapé do painel",required:false,value:String(geral.get("trial_footer")||"Um teste por produto/usuário, salvo no Manager."),maxLength:150})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"button",label:"Texto do botão",required:true,value:String(geral.get("trial_button_label")||"Testar o Bot"),maxLength:80})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"max_hours",label:"Duração máxima permitida (horas)",required:true,value:String(geral.get("trial_max_hours")||168),maxLength:4}))
    ); await interaction.showModal(m); return true;
  }
  if(cid==="panel_modal_test_rules"&&interaction.isModalSubmit()){
    const footer=String(interaction.fields.getTextInputValue("footer")||"").trim();
    const button=String(interaction.fields.getTextInputValue("button")||"").trim().slice(0,80);
    if(!button){await safeReply(interaction,{content:`${E.negativo} Informe um texto para o botão.`});return true;}
    setOptionalDbValue(geral,"trial_footer",footer);
    geral.set("trial_button_label",button);
    const maxHours=Math.max(1,Math.min(720,parseInt(interaction.fields.getTextInputValue("max_hours"))||168));
    geral.set("trial_max_hours",maxHours);
    if(Number(geral.get("trial_hours")||24)>maxHours) geral.set("trial_hours",maxHours);
    await safeReply(interaction,{content:`${E.check} Regras do teste atualizadas.`}); return true;
  }
  if(cid==="panel_test_advanced"){
    const m=new ModalBuilder().setCustomId("panel_modal_test_advanced").setTitle("Teste grátis • avançado");
    m.addComponents(
      new ActionRowBuilder().addComponents(makeTextInput({id:"enabled",label:"Teste grátis ativo? sim/não",required:true,value:geral.get("trial_enabled")!==false?"sim":"não",maxLength:5})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"max_active",label:"Máximo de testes ativos (0 = sem limite)",required:true,value:String(geral.get("trial_max_active")||0),maxLength:5})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"renew",label:"Permitir renovar teste? sim/não",required:true,value:geral.get("trial_allow_renew")!==false?"sim":"não",maxLength:5}))
    );
    await interaction.showModal(m);return true;
  }
  if(cid==="panel_modal_test_advanced"&&interaction.isModalSubmit()){
    geral.set("trial_enabled",parseToggleValue(interaction.fields.getTextInputValue("enabled"),true));
    geral.set("trial_max_active",Math.max(0,Math.min(10000,parseInt(interaction.fields.getTextInputValue("max_active"))||0)));
    geral.set("trial_allow_renew",parseToggleValue(interaction.fields.getTextInputValue("renew"),true));
    await safeReply(interaction,{content:`${E.check} Opções avançadas do teste salvas.`});return true;
  }
  if(cid==="panel_test_reset_user"){const m=new ModalBuilder().setCustomId("panel_modal_test_reset").setTitle("Liberar teste novamente");m.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("user").setLabel("ID do usuário").setStyle(TextInputStyle.Short).setRequired(true)));await interaction.showModal(m);return true;}
  if(cid==="panel_modal_test_reset"&&interaction.isModalSubmit()){const uid=interaction.fields.getTextInputValue("user").trim();try{const {freeplan}=require("../functions/databases.js");for(const e of (freeplan.all?.()||[])){if(String(e.ID||e.id).startsWith(uid))freeplan.delete(e.ID||e.id);}await safeReply(interaction,{content:`${E.check} Bloqueio de teste removido para <@${uid}>.`});}catch(err){await safeReply(interaction,{content:`${E.negativo} Não foi possível liberar o teste.`});}return true;}
  if(cid==="panel_public_central"){
    const row=new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_public_central_config").setLabel("Personalizar").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setStyle(ButtonStyle.Secondary)
    );
    await safeUpdate(interaction,{components:[makeContainer({title:`${E.store} Central dos clientes`,description:"Publique a Central de Comando para os clientes. Ela usa botões para gerenciar bots, renovar, resgatar key e hospedar mídia.",rows:[row],color:null})]});return true;
  }
  if(cid==="panel_public_central_config"){
    const m=new ModalBuilder().setCustomId("panel_modal_public_central").setTitle("Central dos clientes");
    m.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("title").setLabel("Título").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(geral.get("client_central_title")||"Central de Comando").slice(0,100))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("desc").setLabel("Descrição").setStyle(TextInputStyle.Paragraph).setRequired(true).setValue(String(geral.get("client_central_description")||"Gerencie suas aplicações, renovações e recursos em um só lugar.").slice(0,900))),
      new ActionRowBuilder().addComponents(makeTextInput({id:"banner",label:"Banner URL (opcional)",required:false,value:String(geral.get("client_central_banner")||""),maxLength:400})),
      new ActionRowBuilder().addComponents(makeTextInput({id:"footer",label:"Rodapé",required:false,value:String(geral.get("client_central_footer")||"Valtrex • Central de gerenciamento"),maxLength:150}))
    );
    await interaction.showModal(m);return true;
  }
  if(cid==="panel_modal_public_central"&&interaction.isModalSubmit()){
    const title=String(interaction.fields.getTextInputValue("title")||"").trim().slice(0,100);
    const desc=String(interaction.fields.getTextInputValue("desc")||"").trim().slice(0,900);
    if(!title||!desc){await safeReply(interaction,{content:`${E.negativo} Título e descrição não podem ficar vazios.`});return true;}
    geral.set("client_central_title",title);
    geral.set("client_central_description",desc);
    setOptionalDbValue(geral,"client_central_banner",interaction.fields.getTextInputValue("banner"));
    setOptionalDbValue(geral,"client_central_footer",interaction.fields.getTextInputValue("footer"));
    await safeReply(interaction,{content:`${E.check} Central dos clientes atualizada.`});return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  NOMES DOS BOTS INTEGRADOS
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_bot_names") {
    const salesName = String(geral.get("bot_name_sales") || "Bot de Vendas");
    const robuxName = String(geral.get("bot_name_robux") || "Bot Robux");
    const cloud = geral.get("bot_cloud_enabled") === true;
    const wallet = geral.get("bot_wallet_enabled") === true;
    const salesChannel = geral.get("plan_channel_sales");
    const robuxChannel = geral.get("plan_channel_robux");
    const row1 = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_bot_names_edit").setLabel("Nomes padrão").setEmoji(E.edit).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel_bot_profile_sales").setLabel("Perfil Vendas").setEmoji(E.bot).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_bot_profile_robux").setLabel("Perfil Robux").setEmoji(E.bot).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_cloud").setLabel("ValtrexCloud").setEmoji(E.config).setStyle(cloud ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("panel_toggle_wallet").setLabel(`VWallet: ${wallet ? "ON" : "OFF"}`).setEmoji(E.carteira).setStyle(wallet ? ButtonStyle.Success : ButtonStyle.Secondary)
    );
    const row2 = new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder().setCustomId("panel_channel_sales").setPlaceholder("Canal • bot de vendas").setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1)
    );
    const row3 = new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder().setCustomId("panel_channel_robux").setPlaceholder("Canal • bot de Robux").setChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1)
    );
    const row4 = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("panel_publish_bots").setLabel("Publicar painéis").setEmoji(E.announce).setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("panel_sync_profiles").setLabel("Sincronizar perfis").setEmoji(E.reload).setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("panel_back").setLabel("Voltar").setEmoji(E.arrow).setStyle(ButtonStyle.Secondary)
    );
    await safeUpdate(interaction,{components:[makeContainer({title:`${E.bot} Bots Integrados`,description:"Configuração independente dos dois bots filhos.",sections:[`**Vendas:** \`${salesName}\` • Python • ${salesChannel ? `<#${salesChannel}>` : "canal não definido"}\n**Robux:** \`${robuxName}\` • Node.js • ${robuxChannel ? `<#${robuxChannel}>` : "canal não definido"}\n-# O nome no Discord usa o Nome da aplicação enviado pelo cliente. Estes nomes são apenas padrões comerciais.`,`**ValtrexCloud padrão:** \`${cloud ? "Ativado" : "Desativado"}\` • ajuste individual no submenu ValtrexCloud.\n**VWallet:** \`${wallet ? "Ativada" : "Desativada"}\`\n**Robux:** Components V2 obrigatório.`],rows:[row1,row2,row3,row4]})]});
    return true;
  }

  if (cid === "panel_bot_names_edit") {
    const modal = new ModalBuilder().setCustomId("panel_modal_bot_names").setTitle("Nomes dos bots");
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("sales_name").setLabel("Nome padrão do bot de vendas").setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(32).setRequired(true).setValue(String(geral.get("bot_name_sales") || "Bot de Vendas").slice(0,32))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("robux_name").setLabel("Nome padrão do bot de Robux").setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(32).setRequired(true).setValue(String(geral.get("bot_name_robux") || "Bot Robux").slice(0,32)))
    );
    await interaction.showModal(modal); return true;
  }
  if (cid === "panel_modal_bot_names" && interaction.isModalSubmit()) {
    const clean=v=>String(v||"").replace(/[\r\n\t]/g," ").trim().replace(/\s{2,}/g," ").slice(0,32);
    const salesName=clean(interaction.fields.getTextInputValue("sales_name")), robuxName=clean(interaction.fields.getTextInputValue("robux_name"));
    if(salesName.length<2||robuxName.length<2){await safeReply(interaction,{content:"Nomes inválidos.",ephemeral:true});return true;}
    geral.set("bot_name_sales",salesName); geral.set("bot_name_robux",robuxName);
    await safeReply(interaction,{components:[makeContainer({title:`${E.check} Nomes padrão atualizados`,description:`**Vendas:** \`${salesName}\`\n**Robux:** \`${robuxName}\`\n\n-# Cada bot continuará usando o Nome da aplicação enviado no formulário.`})],flags:MessageFlags.IsComponentsV2|MessageFlags.Ephemeral}); return true;
  }
  if (cid === "panel_bot_profile_sales" || cid === "panel_bot_profile_robux") {
    const key=cid.endsWith("robux")?"robux":"sales";
    const modal=new ModalBuilder().setCustomId(`panel_modal_profile_${key}`).setTitle(key==="robux"?"Perfil do bot Robux":"Perfil do bot de vendas");
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("bio").setLabel("Bio/descrição da aplicação").setStyle(TextInputStyle.Paragraph).setMaxLength(400).setRequired(true).setValue(String(geral.get(`bot_bio_${key}`)||"").slice(0,400))),
      new ActionRowBuilder().addComponents(makeTextInput({id:"banner",label:"Banner do /painel (URL ou vazio)",required:false,value:String(geral.get(`bot_banner_${key}`)||""),maxLength:500}))
    );
    await interaction.showModal(modal); return true;
  }
  if ((cid === "panel_modal_profile_sales" || cid === "panel_modal_profile_robux") && interaction.isModalSubmit()) {
    const key=cid.endsWith("robux")?"robux":"sales";
    const bio=String(interaction.fields.getTextInputValue("bio")||"").trim().slice(0,400), banner=String(interaction.fields.getTextInputValue("banner")||"").trim().slice(0,500);
    if(!bio){await safeReply(interaction,{content:"A bio não pode ficar vazia."});return true;}
    if(banner && !/^https:\/\//i.test(banner)){await safeReply(interaction,{content:"O banner precisa ser uma URL HTTPS válida.",ephemeral:true});return true;}
    await interaction.deferReply({flags:MessageFlags.Ephemeral});
    geral.set(`bot_bio_${key}`,bio); setOptionalDbValue(geral,`bot_banner_${key}`,banner);
    const sync=await managedProfiles.syncManagedProfiles([key]);
    await safeReply(interaction,{components:[makeContainer({title:`${sync.failed?E.warn:E.check} Perfil salvo`,description:`Bio e banner do perfil **${key==="robux"?"Robux":"Vendas"}** foram salvos.\n\n**Arquivos sincronizados:** \`${sync.updated}/${sync.total}\` • **Nome aplicado pelo Discord:** \`${sync.nameApplied}/${sync.total}\` • **Bio aplicada pelo Discord:** \`${sync.bioApplied}/${sync.total}\`.${sync.needsRestart?`\n${E.warn} **${sync.needsRestart} bot(s)** aguardam reinício.`:""}${sync.failed?`\n**Falhas nos arquivos:** \`${sync.failed}\` • ${String(sync.failures?.[0]?.message||"consulte os logs do Manager").slice(0,220)}`:""}${sync.warnings?`\n${E.warn} **Avisos de perfil:** ${sync.warnings} bot(s). Verifique o token e as permissões da aplicação no Discord; uma recusa HTTP 401 não altera a bio pública.`:""}`})],flags:MessageFlags.IsComponentsV2|MessageFlags.Ephemeral}); return true;
  }
  if (cid === "panel_sync_profiles") {
    await interaction.deferReply({flags:MessageFlags.Ephemeral});
    const sync=await managedProfiles.syncManagedProfiles(["sales","robux"]);
    await safeReply(interaction,{components:[makeContainer({title:`${sync.failed?E.warn:E.reload} Perfis sincronizados`,description:`Arquivos atualizados em **${sync.updated}** de **${sync.total}** bot(s). **Nome aceito pelo Discord:** ${sync.nameApplied}/${sync.total} • **Bio aceita:** ${sync.bioApplied}/${sync.total}.${sync.needsRestart?`\n\n${E.warn} Aguardam reinício: **${sync.needsRestart}** (desligados ou vencidos).`:""}${sync.failed?`\n\n${E.warn} Falharam: **${sync.failed}** • ${String(sync.failures?.[0]?.message||"consulte os logs do Manager").slice(0,220)}`:""}${sync.warnings?`\n\n${E.warn} ${sync.warnings} bot(s) com aviso da API Discord; HTTP 401 significa que a bio pública não foi alterada.`:""}`})]});
    return true;
  }
  if (cid === "panel_toggle_wallet") {
    const key="bot_wallet_enabled"; geral.set(key,geral.get(key)!==true);
    await safeReply(interaction,{content:`${E.check} Configuração alterada. Use /panel para visualizar o estado atual.`,ephemeral:true}); return true;
  }
  if ((cid === "panel_channel_sales" || cid === "panel_channel_robux") && interaction.isChannelSelectMenu()) {
    const key=cid.endsWith("robux")?"robux":"sales"; const channelId=interaction.values?.[0]; geral.set(`plan_channel_${key}`,channelId);
    await safeReply(interaction,{content:`${E.check} Canal de ${key==="robux"?"Robux":"Vendas"} definido como <#${channelId}>.`,ephemeral:true}); return true;
  }
  if (cid === "panel_publish_bots") {
    const specs=[["sales","valtrex-sallers"],["robux","valtrex-buxx"]];
    const selected=String(getPanelContext(interaction, "product")||"");
    const filtered=selected && specs.some(([,id])=>id===selected) ? specs.filter(([,id])=>id===selected) : specs;
    const ok=[],fail=[];
    for(const [key,id] of filtered){
      const channelId=geral.get(`plan_channel_${key}`);
      const ch=channelId?await interaction.guild.channels.fetch(channelId).catch(()=>null):null;
      if(!ch||!ch.isTextBased()){fail.push(key);continue;}
      const plans=getPlanEntriesForProduct(id);
      if(!plans.length){fail.push(`${key} (sem planos)`);continue;}
      const messageKey=`plan_message_${key}`;
      const previousId=String(geral.get(messageKey)||"");
      let sent=null;
      sent=await editOrReplacePublicPlan(ch,previousId,key,id).catch((err)=>{console.error("[PLAN PUBLISH]",key,err?.message||err);return null;});
      if(sent){geral.set(messageKey,sent.id);ok.push(key);}else fail.push(key);
    }
    await safeReply(interaction,{content:`${E.check} Publicação concluída. Enviados: ${ok.join(", ")||"nenhum"}.${fail.length?` Falharam/sem canal: ${fail.join(", ")}.`:""}`,ephemeral:true});
    return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  ESTATÍSTICAS GERAIS
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_stats") {
    const totalApps      = (infoapps.all?.() || []).length;
    const appsAtivos     = (infoapps.all?.() || []).filter(a => a.data?.tipo === "pago").length;
    const appsFree       = totalApps - appsAtivos;

    const allCarrinhos   = carrinhos.all?.() || [];
    const totalCarrinhos = allCarrinhos.length;
    const vendas         = allCarrinhos.filter(c => ["approved_manual","approved"].includes(c.data?.status)).length;
    const pendentes      = allCarrinhos.filter(c => ["pending_manual","carregando"].includes(c.data?.status)).length;

    const allExp         = expiracao.all?.() || [];
    const agora          = Math.floor(Date.now() / 1000);
    const expirados      = allExp.filter(e => e.data?.expiracao && e.data.expiracao < agora).length;
    const expirando7d    = allExp.filter(e => e.data?.expiracao && e.data.expiracao >= agora && e.data.expiracao <= agora + 7*24*3600).length;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_back")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.chart} Estatísticas Gerais`,
          description: "Visão consolidada de todas as métricas do bot.",
          sections: [
            [
              `**${E.bot} Aplicações**`,
              `> Total: \`${totalApps}\` | Ativos (pago): \`${appsAtivos}\` | Free: \`${appsFree}\``,
            ].join("\n"),
            [
              `**${E.carrinho} Carrinhos / Compras**`,
              `> Total criados: \`${totalCarrinhos}\` | Aprovados: \`${vendas}\` | Pendentes: \`${pendentes}\``,
            ].join("\n"),
            [
              `**${E.clock} Expirações**`,
              `> Total: \`${allExp.length}\` | Já expirados: \`${expirados}\` | Expirando em 7d: \`${expirando7d}\``,
            ].join("\n"),
          ],
          rows: [row],
          footer: `-# Dados em tempo real do banco de dados local.`,
        }),
      ],
    });
    return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  MUDAR MODO DE ENVIO
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_mudar_modo") {
    const modoAtual = geral.get("modo_envio") || "separados";

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_set_modo_select")
        .setLabel("Select Menu")
        .setEmoji(E.diretorio)
        .setStyle(modoAtual === "select" ? ButtonStyle.Primary : ButtonStyle.Secondary),

      new ButtonBuilder()
        .setCustomId("panel_set_modo_separados")
        .setLabel("Painéis Separados")
        .setEmoji(E.bot)
        .setStyle(modoAtual === "separados" ? ButtonStyle.Primary : ButtonStyle.Secondary),

      new ButtonBuilder()
        .setCustomId("panel_back")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.config} Mudar Modo de Envio`,
          description: "Escolha como o **/enviarmensagem** vai enviar as mensagens de venda no canal:",
          sections: [
            [
              `${E.diretorio} **Select Menu** — os bots disponíveis aparecem em um menu suspenso, com nome e descrição de cada produto.`,
              `${E.bot} **Painéis Separados** — cada bot tem seu próprio painel enviado individualmente (modo atual padrão).`,
              ``,
              `> Modo atual: **${modoAtual === "select" ? "Select Menu" : "Painéis Separados"}**`,
            ].join("\n"),
          ],
          rows: [row],
          footer: "-# O modo selecionado ficará salvo e será aplicado em todos os próximos envios.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_set_modo_select") {
    geral.set("modo_envio", "select");
    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.ligado} Modo Alterado`,
          description: `O modo foi alterado para **Select Menu**.\n\nAgora ao usar **/enviarmensagem**, a mensagem será enviada com um select menu mostrando todos os bots disponíveis com nome e descrição.`,
          footer: "-# Use /panel para continuar configurando.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_set_modo_separados") {
    geral.set("modo_envio", "separados");
    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.ligado} Modo Alterado`,
          description: `O modo foi alterado para **Painéis Separados**.\n\nAgora ao usar **/enviarmensagem**, cada bot será enviado em seu próprio painel individual, como antes.`,
          footer: "-# Use /panel para continuar configurando.",
        }),
      ],
    });
    return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  PERMISSÕES
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_perms") {
    const allPerms = perms.all();
    const owner    = geral.get("owner");

    const listaPerms = allPerms.length > 0
      ? allPerms.map((e) => `> <@${e.ID || e.id}>`).join("\n")
      : "> Nenhum usuário adicional.";

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_perms_add")
        .setLabel("Adicionar")
        .setEmoji(E.ligado)
        .setStyle(ButtonStyle.Success),

      new ButtonBuilder()
        .setCustomId("panel_perms_remove")
        .setLabel("Remover")
        .setEmoji(E.negativo)
        .setStyle(ButtonStyle.Danger),

      new ButtonBuilder()
        .setCustomId("panel_back")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.dev} Gerenciar Permissões`,
          description: "Controle quem pode acessar o painel e usar os comandos administrativos.",
          sections: [
            `**👑 Owner**\n> <@${owner}>\n\n**Administradores com acesso**\n${listaPerms}`,
          ],
          rows: [row],
          footer: "-# Use os botões para adicionar ou remover usuários.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_perms_add") {
    const modal = new ModalBuilder()
      .setCustomId("panel_modal_perms_add")
      .setTitle("Adicionar Permissão");

    modal.addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("user_id_add")
          .setLabel("ID do usuário")
          .setPlaceholder("Ex: 123456789012345678")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );

    await interaction.showModal(modal);
    return true;
  }

  if (cid === "panel_perms_remove") {
    const allPerms = perms.all();

    if (allPerms.length === 0) {
      await safeReply(interaction, {
        components: [
          makeContainer({
            title: `${E.negativo} Sem usuários`,
            description: "Não há usuários adicionais para remover.",
          }),
        ],
      });
      return true;
    }

    const options = allPerms.slice(0, 25).map((e) => ({
      label: `ID: ${e.ID || e.id}`,
      value: e.ID || e.id,
      emoji: panelEmoji("member", "👤"),
    }));

    const selectRow = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId("panel_select_remove_perm")
        .setPlaceholder("Selecione o usuário para remover")
        .addOptions(options)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.negativo} Remover Permissão`,
          description: "Selecione o usuário que deseja remover da lista de administradores.",
          rows: [selectRow],
          footer: "-# O owner não pode ser removido daqui.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_select_remove_perm") {
    const userId = interaction.values[0];
    perms.delete(userId);

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.ligado} Permissão Removida`,
          description: `A permissão do usuário <@${userId}> foi removida com sucesso.`,
          footer: "-# Use /panel para continuar gerenciando.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_modal_perms_add") {
    const userId = interaction.fields.getTextInputValue("user_id_add").trim();

    if (!/^\d{17,20}$/.test(userId)) {
      await safeReply(interaction, {
        components: [
          makeContainer({
            title: `${E.negativo} ID Inválido`,
            description: "O ID informado não é válido. Deve conter entre 17 e 20 dígitos.",
          }),
        ],
      });
      return true;
    }

    perms.set(userId, userId);

    await safeReply(interaction, {
      components: [
        makeContainer({
          title: `${E.ligado} Permissão Adicionada`,
          description: `O usuário <@${userId}> agora tem acesso ao painel administrativo.`,
          footer: "-# Use /panel para continuar gerenciando.",
        }),
      ],
    });
    return true;
  }

  // ════════════════════════════════════════════════════════════════════════════
  //  GERENCIAR BOTS
  // ════════════════════════════════════════════════════════════════════════════

  if (cid === "panel_bots_menu") {
    const allApps = infoapps.all();
    const total   = allApps.length;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_bots_select")
        .setLabel("Select Menu")
        .setEmoji(E.diretorio)
        .setStyle(ButtonStyle.Primary),

      new ButtonBuilder()
        .setCustomId("panel_bots_buttons")
        .setLabel("Painéis Separados")
        .setEmoji(E.bot)
        .setStyle(ButtonStyle.Secondary),

      new ButtonBuilder()
        .setCustomId("panel_back")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.bot} Gerenciar Bots`,
          description: `**${total}** aplicação(ões) cadastrada(s).\nEscolha como deseja visualizar:`,
          sections: [
            [
              `${E.diretorio} **Select Menu** — todos os bots em um único painel com select menu.`,
              `${E.bot} **Painéis Separados** — cada bot tem seu próprio botão de acesso.`,
            ].join("\n"),
          ],
          rows: [row],
          footer: "-# Escolha o modo de visualização.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_bots_select") {
    const allApps = infoapps.all();

    if (allApps.length === 0) {
      const backRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("panel_bots_menu")
          .setLabel("Voltar")
          .setEmoji(E.arrow)
          .setStyle(ButtonStyle.Secondary)
      );

      await safeUpdate(interaction, {
        components: [
          makeContainer({
            title: `${E.bot} Nenhum Bot`,
            description: "Nenhuma aplicação cadastrada no momento.",
            rows: [backRow],
          }),
        ],
      });
      return true;
    }

    const options = allApps.slice(0, 25).map((entry) => ({
      label: entry.data.nome || `Bot ${entry.id.slice(0, 8)}`,
      description: `Produto: ${entry.data.idproduto || "N/A"} | Cliente: ${entry.data.cliente || "N/A"}`,
      value: entry.id,
      emoji: entry.data.tipo === "pago" ? panelEmoji("on", "🟢") : panelEmoji("off", "🔴"),
    }));

    const selectRow = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId("panel_select_bot_detail")
        .setPlaceholder(`${allApps.length} bot(s) — selecione um`)
        .addOptions(options)
    );

    const backRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_bots_menu")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.diretorio} Todos os Bots`,
          description: `**${allApps.length}** aplicação(ões) encontrada(s). Selecione uma para ver os detalhes.`,
          rows: [selectRow, backRow],
          footer: "-# Mostrando até 25 bots.",
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_bots_buttons") {
    const allApps = infoapps.all();

    if (allApps.length === 0) {
      const backRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("panel_bots_menu")
          .setLabel("Voltar")
          .setEmoji(E.arrow)
          .setStyle(ButtonStyle.Secondary)
      );

      await safeUpdate(interaction, {
        components: [
          makeContainer({
            title: `${E.bot} Nenhum Bot`,
            description: "Nenhuma aplicação cadastrada no momento.",
            rows: [backRow],
          }),
        ],
      });
      return true;
    }

    const chunks = [];
    const list   = allApps.slice(0, 20);
    for (let i = 0; i < list.length; i += 4) {
      chunks.push(list.slice(i, i + 4));
    }

    const rows = chunks.map((chunk) =>
      new ActionRowBuilder().addComponents(
        chunk.map((entry) =>
          new ButtonBuilder()
            .setCustomId(`panel_bot_detail_${entry.id}`)
            .setLabel(entry.data.nome ? entry.data.nome.slice(0, 80) : `Bot ${entry.id.slice(0, 8)}`)
            .setEmoji(entry.data.tipo === "pago" ? E.ligado : E.desligado)
            .setStyle(ButtonStyle.Secondary)
        )
      )
    );

    const backRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("panel_bots_menu")
        .setLabel("Voltar")
        .setEmoji(E.arrow)
        .setStyle(ButtonStyle.Secondary)
    );

    const finalRows = rows.length < 5 ? [...rows, backRow] : rows;

    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.bot} Painéis dos Bots`,
          description: `Clique no bot que deseja ver. **${allApps.length}** aplicação(ões) cadastrada(s).`,
          rows: finalRows,
          footer: allApps.length > 20 ? `-# Exibindo os primeiros 20 bots.` : null,
        }),
      ],
    });
    return true;
  }

  if (cid === "panel_select_bot_detail") {
    const botId = interaction.values[0];
    return await _showBotDetail(interaction, botId, "panel_bots_select");
  }

  if (cid.startsWith("panel_bot_detail_")) {
    const botId = cid.replace("panel_bot_detail_", "");
    return await _showBotDetail(interaction, botId, "panel_bots_buttons");
  }

  const appAction = /^panel_app_(restart|stop|suspend|reactivate|diagnostic):(.+)$/.exec(cid);
  if (appAction) {
    const [, action, appId] = appAction;
    const app = infoapps.get(appId);
    if (!app || !managedProfiles.profileKeyFor(app)) {
      await safeReply(interaction, { content: "Aplicação não encontrada ou não gerenciada pelo Manager." });
      return true;
    }
    if (action === "diagnostic") {
      await interaction.deferUpdate();
      const state = String(app.runtimeState || "unknown");
      const provider = String(app.provedor || app.provider || "não informado");
      await safeReply(interaction, { components: [makeContainer({
        title: `${E.chart} Diagnóstico da aplicação`,
        description: `**${String(app.nome || appId).slice(0, 100)}**\n\nEstado persistido: **${state}**\nProvider: **${provider}**\nÚltimo início: ${app.lastReadyAt ? `<t:${Math.floor(Number(app.lastReadyAt) / 1000)}:R>` : "não informado"}\nÚltimo erro: ${String(app.runtimeError || app.managedProfileError || "nenhum registrado").slice(0, 400)}\nVersão do template: **CONSOLIDATED**\n-# Online só é confirmado por heartbeat/presença; o provider sozinho não basta.`,
        rows: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`panel_bot_detail_${appId}`).setLabel("Voltar").setStyle(ButtonStyle.Secondary))],
      })] });
      return true;
    }
    await interaction.deferUpdate();
    try {
      const result = await managedProfiles.controlManagedApplication(appId, action, interaction.user.id);
      await safeReply(interaction, { components: [makeContainer({
        title: `${E.check} Aplicação atualizada`,
        description: `Ação **${action}** registrada para **${String(app.nome || appId).slice(0, 100)}**.\nEstado persistido: **${result.state || app.runtimeState || "processando"}**${action === "restart" ? `\nArquivos atualizados: **${result.syncedFiles || 0}**. ${result.restarted ? "Reinício solicitado." : `Reinício pendente: ${result.reason || "estado desconhecido"}.`}` : ""}${result.providerError ? `\n⚠️ Provider: ${result.providerError}` : ""}`,
        rows: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`panel_bot_detail_${appId}`).setLabel("Voltar").setStyle(ButtonStyle.Secondary))],
      })] });
    } catch (error) {
      console.error(`[PANEL APP] ${appId}/${action}`, error);
      await safeReply(interaction, { content: `Não foi possível executar a ação: ${String(error?.message || error).slice(0, 220)}` });
    }
    return true;
  }

  return false;
};

// ─── Exibir detalhes de um bot específico ────────────────────────────────────
async function _showBotDetail(interaction, botId, backTarget) {
  const app = infoapps.get(botId);

  if (!app) {
    await safeUpdate(interaction, {
      components: [
        makeContainer({
          title: `${E.negativo} Bot não encontrado`,
          description: "Não foi possível encontrar os dados desta aplicação.",
        }),
      ],
    });
    return true;
  }

  const status = app.tipo === "pago" ? `${E.ligado} Pago` : `${E.desligado} Free`;

  const backRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(backTarget)
      .setLabel("Voltar à lista")
      .setEmoji(E.arrow)
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId("panel_back")
      .setLabel("Menu principal")
      .setEmoji(E.config)
      .setStyle(ButtonStyle.Secondary)
  );
  if (managedProfiles.profileKeyFor(app)) {
    backRow.addComponents(new ButtonBuilder()
      .setCustomId(`panel_cloud_bot_view:${botId}`)
      .setLabel("ValtrexCloud")
      .setStyle(ButtonStyle.Secondary));
  }

  const suspended = managedProfiles.isSuspended(app);
  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`panel_app_restart:${botId}`).setLabel("Reiniciar").setStyle(ButtonStyle.Primary).setDisabled(suspended),
    new ButtonBuilder().setCustomId(`panel_app_stop:${botId}`).setLabel("Desligar").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`panel_app_${suspended ? "reactivate" : "suspend"}:${botId}`).setLabel(suspended ? "Reativar" : "Suspender").setStyle(suspended ? ButtonStyle.Success : ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`panel_app_diagnostic:${botId}`).setLabel("Diagnóstico").setStyle(ButtonStyle.Secondary),
  );
  const runtimeState = String(app.runtimeState || "unknown");

  await safeUpdate(interaction, {
    components: [
      makeContainer({
        title: `${E.bot} ${app.nome || "Bot sem nome"}`,
        sections: [
          [
            `> ${E.diretorio} **ID da App:** \`${botId}\``,
            `> ${E.dev} **Bot ID:** \`${app.botId || "N/A"}\``,
            `> ${E.dollar} **Produto:** \`${app.idproduto || "N/A"}\``,
            `> ${E.config} **Cliente:** <@${app.cliente || "0"}>`,
            `> ${E.ligado} **Plano:** \`${app.plano || "N/A"}\``,
            `> ${E.diretorio} **Tipo:** ${status}`,
            `> ${E.chart} **Estado real:** \`${runtimeState}\`${suspended ? " • suspensão persistida" : ""}`,
            ...(managedProfiles.profileKeyFor(app) ? [`> ☁️ **ValtrexCloud:** ${resolveCloudEnabled(app, geral.get("bot_cloud_enabled") === true) ? "ativado" : "desativado"}${typeof app.cloudEnabled === "boolean" ? " (individual)" : " (padrão)"}`] : []),
          ].join("\n"),
        ],
        rows: [controls, backRow],
        footer: "-# Informações detalhadas da aplicação.",
      }),
    ],
  });
  return true;
}
