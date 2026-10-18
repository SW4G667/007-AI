"use strict";

/**
 * /info-user — Consulta e gerencia aplicações de um usuário.
 *
 * Acesso: owner do bot  OU  usuários na lista de perms  OU  membros com o
 * cargo configurado em geral.get("cargo_staff") (configurável via /panel).
 */

const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  ButtonStyle,
  TextInputStyle,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} = require("discord.js");

const moment = require("moment");

const {
  geral,
  apps,
  appsuser,
  expiracao,
  infoapps,
  perms,
} = require("../functions/databases.js");

const { getEmoji } = require("../functions/emojis.js");
const {
  CAMPOSCLOUD_API_BASE,
  getCamposCloudToken,
  requestLegacyResult,
} = require("../functions/camposcloud.js");
const { getOwnedAppIds, normalizeIds } = require("../functions/appOwnership.js");

// ─── Emojis ──────────────────────────────────────────────────────────────────
function E(key) {
  const map = {
    arrow:    getEmoji("arrow")        || "➡️",
    bot:      getEmoji("robot")        || "🤖",
    check:    getEmoji("correct")      || "✅",
    clock:    getEmoji("clock")        || "🕐",
    config:   getEmoji("config")       || "⚙️",
    delete:   getEmoji("delete")       || "🗑️",
    dev:      getEmoji("role")         || "👑",
    dir:      getEmoji("dir")          || "📁",
    dollar:   getEmoji("dollar")       || "💵",
    edit:     getEmoji("edit")         || "✏️",
    ligado:   getEmoji("on")           || "🟢",
    desligado:getEmoji("off")          || "🔴",
    member:   getEmoji("member")       || "👤",
    negativo: getEmoji("wrong")        || "❌",
    plus:     getEmoji("plus")         || "➕",
    minus:    getEmoji("minus")        || "➖",
    reload:   getEmoji("reload")       || "🔄",
    shield:   getEmoji("shield")       || "🛡️",
    warn:     getEmoji("warn")         || "⚠️",
    chart:    getEmoji("chart")        || "📊",
    search:   getEmoji("search")       || "🔍",
    gift:     getEmoji("gift")         || "🎁",
    calendar: getEmoji("calendar")     || "📅",
    loading:  getEmoji("loading")      || "🔄",
    cpu:      getEmoji("cardbox")      || "🖥️",
  };
  return map[key] ?? "";
}

// ─── CamposCloud helpers ───────────────────────────────────────────────────────
const CAMPOSCLOUD_BASE = CAMPOSCLOUD_API_BASE;

function getApiKey() {
  return String(
    getCamposCloudToken() ||
    geral.get("camposcloud_token") ||
    geral.get("camposcloud_api_key") ||
    geral.get("apikey") ||
    process.env.CAMPOSCLOUD_API_KEY ||
    ""
  ).trim();
}

async function camposcloudReq(method, endpoint, data) {
  const key = getApiKey();
  if (!key) throw new Error("Token da CamposCloud não configurado.");

  const result = await requestLegacyResult(`${CAMPOSCLOUD_BASE}${endpoint}`, {
    method: String(method || "GET").toUpperCase(),
    body: data,
    token: key,
  });
  if (result.ok) return result.body;
  const msg = result.body?.message || result.body?.error || `CamposCloud HTTP ${result.status}`;
  throw new Error(String(msg));
}

async function deleteCamposCloudApp(appId) {
  try { await camposcloudReq("delete", `/apps/${encodeURIComponent(appId)}`); return true; }
  catch (e) { if (String(e.message).includes("NOT_FOUND")) return false; throw e; }
}

async function listCamposCloudApps() {
  try {
    const data = await camposcloudReq("get", "/apps");
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

async function resolveCamposCloudAppId(appId) {
  const wanted = String(appId || "").trim();
  const all = await listCamposCloudApps();
  const found = all.find((item) => {
    const candidates = [item?._id, item?.app?._id, item?.app?.id, item?.id, item?.app_id, item?.app?.app_id]
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    return candidates.includes(wanted);
  });
  return found ? String(found?._id || found?.app?._id || found?.app?.id || found?.id || wanted) : wanted;
}

async function getCamposCloudStatus(appId) {
  try {
    const rid = await resolveCamposCloudAppId(appId);
    const data = await camposcloudReq("get", `/apps/${encodeURIComponent(rid)}/status`);
    return data?.response || data || {};
  } catch { return null; }
}

async function getCamposCloudDetails(appId) {
  try {
    const rid = await resolveCamposCloudAppId(appId);
    const data = await camposcloudReq("get", `/apps/${encodeURIComponent(rid)}`);
    return data?.response || data || {};
  } catch { return null; }
}

async function setCamposCloudStatus(appId, status) {
  const rid = await resolveCamposCloudAppId(appId);
  return await camposcloudReq("post", `/apps/${encodeURIComponent(rid)}/status`, { status });
}

async function startCamposCloudApp(appId) { return setCamposCloudStatus(appId, "run"); }
async function stopCamposCloudApp(appId) { return setCamposCloudStatus(appId, "stop"); }
async function restartCamposCloudApp(appId) { return setCamposCloudStatus(appId, "restart"); }

// ─── DB helpers ───────────────────────────────────────────────────────────────
function safeGet(db, key, def = null) {
  try { const v = db.get(key); return v == null ? def : v; } catch { return def; }
}
function safeSet(db, key, val) {
  try { db.set(key, val); return true; } catch { return false; }
}
function safeDel(db, key) {
  try { db.delete(key); return true; } catch { return false; }
}
function safeAll(db) {
  try { const r = db.all(); return Array.isArray(r) ? r : []; } catch { return []; }
}

function removeAppFromUser(userId, appId) {
  try {
    let list = safeGet(appsuser, userId, []);
    if (!Array.isArray(list)) list = [];
    list = list.filter(x => String(x) !== String(appId));
    safeSet(appsuser, userId, list);
  } catch {}
}

// ─── Permissão ────────────────────────────────────────────────────────────────
function hasAccess(member) {
  const userId = member.user?.id ?? member.id;

  // owner
  if (userId === safeGet(geral, "owner")) return true;

  // lista de perms do /panel
  const allPerms = safeAll(perms);
  if (allPerms.some(e => e.id === userId)) return true;

  // cargo staff configurado via /panel
  const cargoStaff = safeGet(geral, "cargo_staff");
  if (cargoStaff && member.roles?.cache?.has(cargoStaff)) return true;

  return false;
}

// ─── Container builder ────────────────────────────────────────────────────────
function makeContainer({ title, description, sections = [], rows = [], footer = null }) {
  const c = new ContainerBuilder();
  if (title) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
  if (description) {
    if (title) c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(description));
  }
  for (const s of sections) {
    if (!s) continue;
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(s));
  }
  for (const r of rows) {
    if (!r) continue;
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    c.addActionRowComponents(r);
  }
  if (footer) {
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(footer));
  }
  return c;
}

async function reply(interaction, payload) {
  try {
    const flags = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;
    if (interaction.deferred || interaction.replied)
      return await interaction.editReply({ ...payload, flags });
    return await interaction.reply({ ...payload, flags });
  } catch (e) { console.error("[INFO-USER reply]", e?.message); }
}

async function update(interaction, payload) {
  try {
    // Se a interação já foi reconhecida (ex: por um loadingUpdate anterior),
    // precisamos editar a resposta em vez de tentar dar update() de novo —
    // o Discord só permite reconhecer uma interação de componente uma vez.
    if (interaction.deferred || interaction.replied) {
      return await interaction.editReply({ ...payload, flags: MessageFlags.IsComponentsV2 });
    }
    if (interaction.isButton() || interaction.isStringSelectMenu())
      return await interaction.update({ ...payload, flags: MessageFlags.IsComponentsV2 });
    return await reply(interaction, payload);
  } catch (e) {
    try { return await interaction.editReply({ ...payload, flags: MessageFlags.IsComponentsV2 }); }
    catch (e2) {
      try { return await interaction.reply({ ...payload, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral }); }
      catch (e3) { console.error("[INFO-USER update]", e3?.message); }
    }
  }
}

async function loadingUpdate(interaction, title, description) {
  try {
    await update(interaction, {
      components: [makeContainer({ title: `${E("loading")} ${title}`, description })],
    });
  } catch {}
}

// ─── Busca apps de um usuário ─────────────────────────────────────────────────
function getUserApps(userId) {
  // AppsUsers.json is a derived index.  Merge it with the canonical owner
  // fields so a Manager update cannot make an existing bot disappear.
  const indexed = normalizeIds(safeGet(appsuser, userId, []));
  const canonical = getOwnedAppIds(userId);
  const list = [...new Set([...indexed, ...canonical])];
  return list.map(appId => {
    const data = safeGet(infoapps, String(appId), {});
    return { id: String(appId), data: typeof data === "object" ? data : {} };
  }).filter(a => a.id);
}

// ─── Formata data de expiração ────────────────────────────────────────────────
function getExpiration(appId) {
  const ts = safeGet(expiracao, `${appId}.expiracao`, null);
  if (!ts) return { label: "Sem expiração", ts: null, status: "none" };
  const agora = Math.floor(Date.now() / 1000);
  const diff  = ts - agora;
  if (diff < 0) return { label: `Expirado <t:${ts}:R>`, ts, status: "expired" };
  if (diff < 86400) return { label: `<t:${ts}:R> ⚠️`, ts, status: "critical" };
  if (diff < 7 * 86400) return { label: `<t:${ts}:R> ${E("warn")}`, ts, status: "warning" };
  return { label: `<t:${ts}:R>`, ts, status: "ok" };
}

function statusEmojiFor(status) {
  return status === "expired" || status === "critical" ? E("negativo")
    : status === "warning" ? E("warn")
    : E("ligado");
}

// ─── Painel de resumo do usuário ──────────────────────────────────────────────
async function showUserPanel(interaction, targetUser, origin = null) {
  const userApps = getUserApps(targetUser.id);
  const totalApps = userApps.length;

  const expSummary = userApps.map(a => {
    const exp = getExpiration(a.id);
    return exp.status;
  });
  const expirados = expSummary.filter(s => s === "expired").length;
  const criticos  = expSummary.filter(s => s === "critical").length;
  const avisos    = expSummary.filter(s => s === "warning").length;
  const saudaveis = expSummary.filter(s => s === "ok" || s === "none").length;

  const rows = [];

  // Preview das aplicações (nome + status de expiração), sem chamadas à API
  const previewSections = [];
  if (totalApps > 0) {
    const preview = userApps.slice(0, 8).map((a, i) => {
      const nome = a.data.nome || `App ${a.id.slice(0, 8)}`;
      const exp  = getExpiration(a.id);
      const tipo = a.data.tipo === "pago" ? "Pago" : "Free";
      return `${statusEmojiFor(exp.status)} **${nome}** \`(${tipo})\` — ${exp.label}`;
    }).join("\n");
    previewSections.push(
      [
        `**${E("dir")} Aplicações:**`,
        preview,
        totalApps > 8 ? `-# +${totalApps - 8} aplicação(ões) adicional(is). Use "Ver Aplicações".` : null,
      ].filter(Boolean).join("\n")
    );
  }

  // Botões para listar apps (se tiver)
  if (totalApps > 0) {
    const r1 = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`iu_list_${targetUser.id}`)
        .setLabel("Ver Aplicações")
        .setEmoji(E("dir"))
        .setStyle(ButtonStyle.Primary),

      new ButtonBuilder()
        .setCustomId(`iu_delete_choose_${targetUser.id}`)
        .setLabel("Deletar App")
        .setEmoji(E("delete"))
        .setStyle(ButtonStyle.Danger),
    );
    rows.push(r1);
  }

  const payload = {
    components: [
      makeContainer({
        title: `${E("member")} Info — ${targetUser.username}`,
        description: `Perfil de **${targetUser.username}** (<@${targetUser.id}>)`,
        sections: [
          [
            `${E("bot")} **Aplicações registradas:** \`${totalApps}\``,
            `${E("ligado")} Saudáveis: \`${saudaveis}\` | ${E("warn")} Avisos: \`${avisos}\` | ${E("negativo")} Críticos: \`${criticos}\` | ${E("desligado")} Expirados: \`${expirados}\``,
          ].join("\n"),
          ...previewSections,
          totalApps === 0
            ? `${E("warn")} Este usuário não possui aplicações registradas.`
            : null,
        ].filter(Boolean),
        rows,
        footer: `-# ID: ${targetUser.id} • Use os botões para gerenciar.`,
      }),
    ],
  };

  if (origin === "command") await reply(interaction, payload);
  else await update(interaction, payload);
}

// ─── Lista apps do usuário ────────────────────────────────────────────────────
async function showAppList(interaction, userId) {
  const userApps = getUserApps(userId);

  if (userApps.length === 0) {
    await update(interaction, {
      components: [
        makeContainer({
          title: `${E("bot")} Nenhuma Aplicação`,
          description: "Este usuário não possui aplicações registradas.",
          footer: "-# Use o botão Voltar para retornar.",
          rows: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`iu_back_${userId}`)
                .setLabel("Voltar")
                .setEmoji(E("arrow"))
                .setStyle(ButtonStyle.Secondary)
            )
          ],
        }),
      ],
    });
    return;
  }

  const sections = userApps.slice(0, 10).map((a, i) => {
    const nome = a.data.nome || `App ${a.id.slice(0, 8)}`;
    const exp  = getExpiration(a.id);
    const tipo = a.data.tipo === "pago" ? `${E("ligado")} Pago` : `${E("desligado")} Free`;
    const expEmoji = statusEmojiFor(exp.status);
    return [
      `**${i + 1}. ${nome}**`,
      `> ${E("dir")} ID: \`${a.id}\``,
      `> ${tipo} | ${expEmoji} Expira: ${exp.label}`,
      `> ${E("dev")} Plano: \`${a.data.plano || "N/A"}\` | Provedor: \`${a.data.provedor || "N/A"}\``,
    ].join("\n");
  });

  // Se tem muitas apps, mostra select para detalhes
  const detailRows = [];
  if (userApps.length > 0) {
    const options = userApps.slice(0, 25).map(a => ({
      label: (a.data.nome || `App ${a.id.slice(0, 8)}`).slice(0, 100),
      description: `ID: ${a.id.slice(0, 40)}`,
      value: `${userId}__${a.id}`,
      emoji: a.data.tipo === "pago" ? { name: "on", id: "1470278494901633247" } : { name: "off", id: "1470278477143085183" },
    }));

    detailRows.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("iu_select_app_detail")
          .setPlaceholder("Selecione uma app para gerenciar")
          .addOptions(options)
      )
    );
  }

  detailRows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`iu_back_${userId}`)
        .setLabel("Voltar")
        .setEmoji(E("arrow"))
        .setStyle(ButtonStyle.Secondary)
    )
  );

  await update(interaction, {
    components: [
      makeContainer({
        title: `${E("dir")} Aplicações de <@${userId}>`,
        description: `**${userApps.length}** aplicação(ões) registrada(s).${userApps.length > 10 ? " (mostrando primeiras 10)" : ""}`,
        sections,
        rows: detailRows,
        footer: "-# Selecione uma app no menu para gerenciá-la individualmente.",
      }),
    ],
  });
}

// ─── Detalhes + ações de uma app específica ───────────────────────────────────
async function showAppDetail(interaction, userId, appId) {
  const data = safeGet(infoapps, appId, {});
  const nome = data.nome || `App ${appId.slice(0, 8)}`;
  const exp  = getExpiration(appId);
  const tipo = data.tipo === "pago" ? `${E("ligado")} Pago` : `${E("desligado")} Free`;
  const expEmoji = statusEmojiFor(exp.status);

  // Busca status ao vivo na CamposCloud (não bloqueante em caso de erro)
  const [statusData, detailsData] = await Promise.all([
    getCamposCloudStatus(appId),
    getCamposCloudDetails(appId),
  ]);

  const statusValue = String(statusData?.status || "").toLowerCase();
  const online = statusValue === "running";
  const hasLiveStatus = statusData != null;

  const uptime = Number(statusData?.uptime || 0) > 0
    ? `<t:${Math.floor(Date.now() / 1000) - Number(statusData.uptime)}:R>`
    : "—";

  const appInfo = detailsData?.app || detailsData || {};
  const projectInfo = detailsData?.project_info || {};
  const ramInfo = Array.isArray(projectInfo?.ram) ? projectInfo.ram.join(", ") : (projectInfo?.ram || "—");
  const cpuInfo = Array.isArray(projectInfo?.vcpu) ? projectInfo.vcpu.join(", ") : (projectInfo?.vcpu || "—");
  const storageInfo = projectInfo?.storage || "—";

  const statusLabel = !hasLiveStatus
    ? `${E("warn")} Indisponível`
    : online ? `${E("ligado")} Online (ativo ${uptime})` : `${E("desligado")} Offline`;

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`iu_start_${userId}__${appId}`)
      .setLabel("Iniciar")
      .setEmoji(E("ligado"))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(online),

    new ButtonBuilder()
      .setCustomId(`iu_restart_${userId}__${appId}`)
      .setLabel("Reiniciar")
      .setEmoji(E("reload"))
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId(`iu_stop_${userId}__${appId}`)
      .setLabel("Desligar")
      .setEmoji(E("desligado"))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!online),

    new ButtonBuilder()
      .setCustomId(`iu_rename_${userId}__${appId}`)
      .setLabel("Renomear")
      .setEmoji(E("edit"))
      .setStyle(ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`iu_addtempo_app_${userId}__${appId}`)
      .setLabel("Adicionar Tempo")
      .setEmoji(E("plus"))
      .setStyle(ButtonStyle.Success),

    new ButtonBuilder()
      .setCustomId(`iu_removetempo_app_${userId}__${appId}`)
      .setLabel("Remover Tempo")
      .setEmoji(E("minus"))
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId(`iu_confirm_delete_${userId}__${appId}`)
      .setLabel("Deletar App")
      .setEmoji(E("delete"))
      .setStyle(ButtonStyle.Danger),
  );

  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`iu_list_${userId}`)
      .setLabel("Voltar à lista")
      .setEmoji(E("arrow"))
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId(`iu_back_${userId}`)
      .setLabel("Resumo do usuário")
      .setEmoji(E("member"))
      .setStyle(ButtonStyle.Secondary),
  );

  await update(interaction, {
    components: [
      makeContainer({
        title: `${E("bot")} ${nome}`,
        description: `Detalhes da aplicação de <@${userId}>`,
        sections: [
          [
            `> ${E("dir")} **App ID:** \`${appId}\``,
            `> ${E("dev")} **Bot ID:** \`${data.botId || "N/A"}\``,
            `> ${E("dollar")} **Produto:** \`${data.idproduto || "N/A"}\``,
            `> ${tipo}`,
            `> ${E("dir")} **Plano:** \`${data.plano || "N/A"}\``,
            `> ${E("config")} **Provedor:** \`${data.provedor || "N/A"}\``,
            `> ${E("config")} **Servidor:** \`${data.serverId || "N/A"}\``,
            `> ${expEmoji} **Expiração:** ${exp.label}`,
          ].join("\n"),
          [
            `**${E("chart")} Status ao vivo**`,
            `> **Status:** ${statusLabel}`,
            `> **CPU:** \`${cpuInfo}\` | **RAM:** \`${ramInfo}\` | **Storage:** \`${storageInfo}\``,
          ].join("\n"),
        ],
        rows: [row1, row2, row3],
        footer: `-# App de <@${userId}> • Ações afetam a aplicação em tempo real.`,
      }),
    ],
  });
}

// ─── Helpers de modal (Adicionar/Remover Tempo) ───────────────────────────────
function buildTempoModal(customId, titlePrefix, nome) {
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(`${titlePrefix} — ${String(nome).slice(0, 40)}`)
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("dias")
          .setLabel("Dias (1–365)")
          .setPlaceholder("Ex: 30")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
      )
    );
}

async function chooseAppFor(interaction, userId, kind) {
  // kind: "addtempo" | "removetempo"
  const userApps = getUserApps(userId);
  const isAdd = kind === "addtempo";

  if (userApps.length === 0) {
    await update(interaction, {
      components: [makeContainer({ title: `${E("warn")} Sem apps`, description: "Este usuário não tem aplicações registradas." })],
    });
    return;
  }

  if (userApps.length === 1) {
    const a = userApps[0];
    const modal = buildTempoModal(
      `iu_modal_${kind}_${userId}__${a.id}`,
      isAdd ? "Adicionar Tempo" : "Remover Tempo",
      a.data.nome || a.id.slice(0, 16)
    );
    await interaction.showModal(modal);
    return;
  }

  const options = userApps.slice(0, 25).map(a => ({
    label: (a.data.nome || `App ${a.id.slice(0, 8)}`).slice(0, 100),
    description: `ID: ${a.id.slice(0, 40)}`,
    value: `${userId}__${a.id}`,
  }));

  await update(interaction, {
    components: [
      makeContainer({
        title: `${isAdd ? E("plus") : E("minus")} ${isAdd ? "Adicionar" : "Remover"} Tempo — Escolha a App`,
        description: `Selecione qual aplicação terá o tempo ${isAdd ? "adicionado" : "removido"}:`,
        rows: [
          new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId(isAdd ? "iu_select_addtempo" : "iu_select_removetempo")
              .setPlaceholder("Selecione a aplicação")
              .addOptions(options)
          ),
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`iu_back_${userId}`)
              .setLabel("Voltar")
              .setEmoji(E("arrow"))
              .setStyle(ButtonStyle.Secondary)
          ),
        ],
      }),
    ],
  });
}

// ─── Slash command ────────────────────────────────────────────────────────────
module.exports = {
  data: new SlashCommandBuilder()
    .setName("info-user")
    .setDescription("Consulta e gerencia as aplicações de um usuário")
    .addUserOption(opt =>
      opt.setName("usuario")
        .setDescription("Usuário a consultar")
        .setRequired(true)
    ),

  async execute(interaction) {
    if (!hasAccess(interaction.member)) {
      return await interaction.reply({
        components: [
          makeContainer({
            title: `${E("negativo")} Sem Permissão`,
            description: "Você não tem permissão para usar este comando.\n\nApenas administradores ou membros com o **cargo de staff** configurado no `/panel` podem utilizá-lo.",
          }),
        ],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }

    const targetUser = interaction.options.getUser("usuario");
    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    await showUserPanel(interaction, targetUser, "command");
  },
};

// ─── Handler de interações ────────────────────────────────────────────────────
module.exports.handleInfoUserInteractions = async function (interaction) {
  const cid = interaction.customId ?? "";
  if (!cid.startsWith("iu_")) return false;

  if (!hasAccess(interaction.member)) {
    await reply(interaction, {
      components: [
        makeContainer({
          title: `${E("negativo")} Sem Permissão`,
          description: "Você não tem permissão para usar este painel.",
        }),
      ],
    });
    return true;
  }

  // ── iu_back_<userId>: volta ao resumo do usuário ──────────────────────────
  if (cid.startsWith("iu_back_")) {
    const userId = cid.replace("iu_back_", "");
    const user = await interaction.client.users.fetch(userId).catch(() => null);
    if (!user) {
      await update(interaction, {
        components: [makeContainer({ title: `${E("negativo")} Usuário não encontrado`, description: "Não foi possível encontrar este usuário." })],
      });
      return true;
    }
    await showUserPanel(interaction, user);
    return true;
  }

  // ── iu_list_<userId>: lista apps do usuário ───────────────────────────────
  if (cid.startsWith("iu_list_")) {
    const userId = cid.replace("iu_list_", "");
    await showAppList(interaction, userId);
    return true;
  }

  // ── iu_select_app_detail: detalhe de app via select menu ──────────────────
  if (cid === "iu_select_app_detail") {
    const [userId, appId] = interaction.values[0].split("__");
    await loadingUpdate(interaction, "Carregando...", "Buscando informações da aplicação...");
    await showAppDetail(interaction, userId, appId);
    return true;
  }

  // ── iu_start_/iu_restart_/iu_stop_<userId>__<appId>: controle da app ──────
  if (cid.startsWith("iu_start_") || cid.startsWith("iu_restart_") || cid.startsWith("iu_stop_")) {
    const isStart   = cid.startsWith("iu_start_");
    const isRestart = cid.startsWith("iu_restart_");
    const prefix    = isStart ? "iu_start_" : isRestart ? "iu_restart_" : "iu_stop_";
    const rest = cid.replace(prefix, "");
    const [userId, appId] = rest.split("__");

    const acaoLabel = isStart ? "Iniciando" : isRestart ? "Reiniciando" : "Desligando";
    await loadingUpdate(interaction, `${acaoLabel}...`, `${acaoLabel} a aplicação, aguarde um instante...`);

    try {
      if (isStart) await startCamposCloudApp(appId);
      else if (isRestart) await restartCamposCloudApp(appId);
      else await stopCamposCloudApp(appId);
    } catch (e) {
      await update(interaction, {
        components: [makeContainer({
          title: `${E("negativo")} Erro`,
          description: `Não foi possível executar a ação: \`${e.message}\``,
          rows: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`iu_list_${userId}`)
                .setLabel("Voltar à lista")
                .setEmoji(E("arrow"))
                .setStyle(ButtonStyle.Secondary)
            ),
          ],
        })],
      });
      return true;
    }

    await showAppDetail(interaction, userId, appId);
    return true;
  }

  // ── iu_rename_<userId>__<appId>: abre modal de renomear ────────────────────
  if (cid.startsWith("iu_rename_")) {
    const rest = cid.replace("iu_rename_", "");
    const [userId, appId] = rest.split("__");
    const nomeAtual = safeGet(infoapps, `${appId}.nome`, "");
    const input = new TextInputBuilder().setCustomId("nome")
      .setLabel("Novo nome da aplicação").setPlaceholder("Ex: Vendas Pro")
      .setMinLength(2).setMaxLength(32).setStyle(TextInputStyle.Short).setRequired(true);
    if (String(nomeAtual || "").trim()) input.setValue(String(nomeAtual).slice(0, 32));
    const modal = new ModalBuilder().setCustomId(`iu_modal_rename_${userId}__${appId}`)
      .setTitle("Renomear Aplicação")
      .addComponents(new ActionRowBuilder().addComponents(input));
    await interaction.showModal(modal);
    return true;
  }

  // ── iu_modal_rename_<userId>__<appId>: processa renomeação ────────────────
  if (cid.startsWith("iu_modal_rename_")) {
    const rest = cid.replace("iu_modal_rename_", "");
    const [userId, appId] = rest.split("__");
    const novoNome = interaction.fields.getTextInputValue("nome").replace(/[\r\n\t]/g, " ").trim().replace(/\s{2,}/g, " ").slice(0, 32);

    if (!novoNome || novoNome.length < 2) {
      await reply(interaction, {
        components: [makeContainer({ title: `${E("negativo")} Nome Inválido`, description: "Informe um nome com pelo menos 2 caracteres." })],
      });
      return true;
    }

    if (!safeGet(infoapps, appId) || !safeSet(infoapps, `${appId}.nome`, novoNome)) {
      await reply(interaction, { components: [makeContainer({ title: `${E("negativo")} Não foi possível renomear`, description: "A aplicação não foi encontrada ou o banco recusou a gravação." })] });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // O nome comercial persiste imediatamente. A mudança no username público
    // depende da API do Discord e é relatada separadamente ao administrador.
    let syncNote = "";
    try {
      const managed = require("../functions/managedProfiles.js");
      if (managed.profileKeyFor(infoapps.get(appId))) {
        const result = await managed.syncManagedProfile(appId);
        syncNote = result.ok
          ? result.nameApplied ? "\n**Username no Discord:** atualizado." : `\n**Username no Discord:** pendente. ${String(result.warnings?.[0] || "A API recusou a alteração.").slice(0, 120)}`
          : `\n**Hospedagem:** sincronização pendente. ${String(result.warnings?.[0] || "Verifique os logs.").slice(0, 120)}`;
      }
    } catch (error) {
      syncNote = `\n**Hospedagem:** sincronização pendente. ${String(error?.message || error).slice(0, 120)}`;
    }

    await reply(interaction, {
      components: [makeContainer({
        title: `${E("check")} Aplicação Renomeada`,
        description: [
          `${E("bot")} **Novo nome:** \`${novoNome}\``,
          `${E("dir")} **ID:** \`${appId}\``,
          `${E("member")} **Usuário:** <@${userId}>${syncNote}`,
        ].join("\n"),
      })],
    });
    return true;
  }

  // ── iu_addtempo_choose_<userId>: escolha de app para adicionar tempo ───────
  if (cid.startsWith("iu_addtempo_choose_")) {
    const userId = cid.replace("iu_addtempo_choose_", "");
    await chooseAppFor(interaction, userId, "addtempo");
    return true;
  }

  // ── iu_removetempo_choose_<userId>: escolha de app para remover tempo ──────
  if (cid.startsWith("iu_removetempo_choose_")) {
    const userId = cid.replace("iu_removetempo_choose_", "");
    await chooseAppFor(interaction, userId, "removetempo");
    return true;
  }

  // ── iu_select_addtempo: escolha via select → abre modal ───────────────────
  if (cid === "iu_select_addtempo") {
    const [userId, appId] = interaction.values[0].split("__");
    const nome = safeGet(infoapps, `${appId}.nome`, appId.slice(0, 16));
    const modal = buildTempoModal(`iu_modal_addtempo_${userId}__${appId}`, "Adicionar Tempo", nome);
    await interaction.showModal(modal);
    return true;
  }

  // ── iu_select_removetempo: escolha via select → abre modal ────────────────
  if (cid === "iu_select_removetempo") {
    const [userId, appId] = interaction.values[0].split("__");
    const nome = safeGet(infoapps, `${appId}.nome`, appId.slice(0, 16));
    const modal = buildTempoModal(`iu_modal_removetempo_${userId}__${appId}`, "Remover Tempo", nome);
    await interaction.showModal(modal);
    return true;
  }

  // ── iu_addtempo_app_<userId>__<appId>: botão na detail → abre modal ────────
  if (cid.startsWith("iu_addtempo_app_")) {
    const rest = cid.replace("iu_addtempo_app_", "");
    const [userId, appId] = rest.split("__");
    const nome = safeGet(infoapps, `${appId}.nome`, appId.slice(0, 16));
    const modal = buildTempoModal(`iu_modal_addtempo_${userId}__${appId}`, "Adicionar Tempo", nome);
    await interaction.showModal(modal);
    return true;
  }

  // ── iu_removetempo_app_<userId>__<appId>: botão na detail → abre modal ─────
  if (cid.startsWith("iu_removetempo_app_")) {
    const rest = cid.replace("iu_removetempo_app_", "");
    const [userId, appId] = rest.split("__");
    const nome = safeGet(infoapps, `${appId}.nome`, appId.slice(0, 16));
    const modal = buildTempoModal(`iu_modal_removetempo_${userId}__${appId}`, "Remover Tempo", nome);
    await interaction.showModal(modal);
    return true;
  }

  // ── iu_modal_addtempo_<userId>__<appId>: processa adição de tempo ──────────
  if (cid.startsWith("iu_modal_addtempo_")) {
    const rest = cid.replace("iu_modal_addtempo_", "");
    const [userId, appId] = rest.split("__");
    const diasStr = interaction.fields.getTextInputValue("dias").trim();
    const dias    = parseInt(diasStr, 10);

    if (isNaN(dias) || dias < 1 || dias > 365) {
      await reply(interaction, {
        components: [makeContainer({
          title: `${E("negativo")} Valor Inválido`,
          description: "Informe um número de dias entre **1** e **365**.",
        })],
      });
      return true;
    }

    const base = (() => {
      const atual = safeGet(expiracao, `${appId}.expiracao`, null);
      const agora = Math.floor(Date.now() / 1000);
      return atual && atual > agora ? moment.unix(atual) : moment();
    })();

    const novaData = base.add(dias, "days");
    safeSet(expiracao, `${appId}.expiracao`, novaData.unix());
    safeSet(expiracao, `${appId}.avisado`, "nao");
    safeSet(expiracao, `${appId}.dias`, novaData.format("DD/MM/YYYY HH:mm"));
    safeSet(expiracao, `${appId}.owner`, userId);

    const nome = safeGet(infoapps, `${appId}.nome`, appId.slice(0, 16));

    // Tentar notificar o usuário via DM
    try {
      const user = await interaction.client.users.fetch(userId);
      await user.send({
        components: [
          makeContainer({
            title: `${E("gift")} Tempo Adicionado`,
            description: [
              `Sua aplicação **${nome}** recebeu **${dias} dia(s)** adicionais.`,
              `${E("calendar")} Nova expiração: <t:${novaData.unix()}:F>`,
            ].join("\n"),
            footer: "-# Caso tenha dúvidas, entre em contato com o suporte.",
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch { /* DMs fechadas — ignora silenciosamente */ }

    await reply(interaction, {
      components: [makeContainer({
        title: `${E("check")} Tempo Adicionado`,
        description: [
          `${E("bot")} **App:** \`${nome}\``,
          `${E("dir")} **ID:** \`${appId}\``,
          `${E("member")} **Usuário:** <@${userId}>`,
          `${E("clock")} **Dias adicionados:** \`${dias}\``,
          `${E("calendar")} **Nova expiração:** <t:${novaData.unix()}:F>`,
        ].join("\n"),
        footer: "-# O usuário foi notificado via DM (se disponível).",
      })],
    });
    return true;
  }

  // ── iu_modal_removetempo_<userId>__<appId>: processa remoção de tempo ──────
  if (cid.startsWith("iu_modal_removetempo_")) {
    const rest = cid.replace("iu_modal_removetempo_", "");
    const [userId, appId] = rest.split("__");
    const diasStr = interaction.fields.getTextInputValue("dias").trim();
    const dias    = parseInt(diasStr, 10);

    if (isNaN(dias) || dias < 1 || dias > 365) {
      await reply(interaction, {
        components: [makeContainer({
          title: `${E("negativo")} Valor Inválido`,
          description: "Informe um número de dias entre **1** e **365**.",
        })],
      });
      return true;
    }

    const atual = safeGet(expiracao, `${appId}.expiracao`, null);
    if (!atual) {
      await reply(interaction, {
        components: [makeContainer({
          title: `${E("negativo")} Sem Expiração`,
          description: "Esta aplicação não possui uma data de expiração definida — não há tempo para remover.",
        })],
      });
      return true;
    }

    const agora = Math.floor(Date.now() / 1000);
    let novaData = moment.unix(atual).subtract(dias, "days");
    let ficouExpirada = false;
    if (novaData.unix() <= agora) {
      novaData = moment.unix(agora - 1);
      ficouExpirada = true;
    }

    safeSet(expiracao, `${appId}.expiracao`, novaData.unix());
    safeSet(expiracao, `${appId}.dias`, novaData.format("DD/MM/YYYY HH:mm"));
    safeSet(expiracao, `${appId}.owner`, userId);
    if (ficouExpirada) safeSet(expiracao, `${appId}.avisado`, "sim");

    const nome = safeGet(infoapps, `${appId}.nome`, appId.slice(0, 16));

    // Tentar notificar o usuário via DM
    try {
      const user = await interaction.client.users.fetch(userId);
      await user.send({
        components: [
          makeContainer({
            title: `${E("warn")} Tempo Removido`,
            description: [
              `Sua aplicação **${nome}** teve **${dias} dia(s)** removidos.`,
              ficouExpirada
                ? `${E("negativo")} A aplicação está **expirada** a partir de agora.`
                : `${E("calendar")} Nova expiração: <t:${novaData.unix()}:F>`,
            ].join("\n"),
            footer: "-# Caso tenha dúvidas, entre em contato com o suporte.",
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch { /* DMs fechadas — ignora silenciosamente */ }

    await reply(interaction, {
      components: [makeContainer({
        title: `${E("check")} Tempo Removido`,
        description: [
          `${E("bot")} **App:** \`${nome}\``,
          `${E("dir")} **ID:** \`${appId}\``,
          `${E("member")} **Usuário:** <@${userId}>`,
          `${E("clock")} **Dias removidos:** \`${dias}\``,
          ficouExpirada
            ? `${E("negativo")} **Situação:** Aplicação agora está expirada`
            : `${E("calendar")} **Nova expiração:** <t:${novaData.unix()}:F>`,
        ].join("\n"),
        footer: "-# O usuário foi notificado via DM (se disponível).",
      })],
    });
    return true;
  }

  // ── iu_delete_choose_<userId>: escolhe qual app deletar ───────────────────
  if (cid.startsWith("iu_delete_choose_")) {
    const userId = cid.replace("iu_delete_choose_", "");
    const userApps = getUserApps(userId);

    if (userApps.length === 0) {
      await update(interaction, {
        components: [makeContainer({ title: `${E("warn")} Sem apps`, description: "Este usuário não tem aplicações registradas." })],
      });
      return true;
    }

    if (userApps.length === 1) {
      // Só uma app: vai direto para confirmação
      const a    = userApps[0];
      const nome = a.data.nome || a.id.slice(0, 16);
      const row  = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`iu_confirm_delete_${userId}__${a.id}`)
          .setLabel("Confirmar Exclusão")
          .setEmoji(E("delete"))
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(`iu_back_${userId}`)
          .setLabel("Cancelar")
          .setEmoji(E("arrow"))
          .setStyle(ButtonStyle.Secondary),
      );
      await update(interaction, {
        components: [makeContainer({
          title: `${E("warn")} Confirmar Exclusão`,
          description: `Deseja realmente deletar a aplicação **${nome}** (\`${a.id}\`) de <@${userId}>?\n\n${E("negativo")} **Esta ação é irreversível e remove a app da CamposCloud.**`,
          rows: [row],
        })],
      });
      return true;
    }

    const options = userApps.slice(0, 25).map(a => ({
      label: (a.data.nome || `App ${a.id.slice(0, 8)}`).slice(0, 100),
      description: `ID: ${a.id.slice(0, 40)}`,
      value: `${userId}__${a.id}`,
    }));

    await update(interaction, {
      components: [makeContainer({
        title: `${E("delete")} Deletar App — Escolha`,
        description: "Selecione qual aplicação deseja deletar:",
        rows: [
          new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId("iu_select_delete")
              .setPlaceholder("Selecione a aplicação")
              .addOptions(options)
          ),
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`iu_back_${userId}`)
              .setLabel("Cancelar")
              .setEmoji(E("arrow"))
              .setStyle(ButtonStyle.Secondary)
          ),
        ],
      })],
    });
    return true;
  }

  // ── iu_select_delete: escolha via select → tela de confirmação ─────────────
  if (cid === "iu_select_delete") {
    const [userId, appId] = interaction.values[0].split("__");
    const nome = safeGet(infoapps, `${appId}.nome`, appId.slice(0, 16));
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`iu_confirm_delete_${userId}__${appId}`)
        .setLabel("Confirmar Exclusão")
        .setEmoji(E("delete"))
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`iu_back_${userId}`)
        .setLabel("Cancelar")
        .setEmoji(E("arrow"))
        .setStyle(ButtonStyle.Secondary),
    );
    await update(interaction, {
      components: [makeContainer({
        title: `${E("warn")} Confirmar Exclusão`,
        description: `Deseja realmente deletar **${nome}** (\`${appId}\`) de <@${userId}>?\n\n${E("negativo")} **Esta ação é irreversível e remove a app da CamposCloud.**`,
        rows: [row],
      })],
    });
    return true;
  }

  // ── iu_confirm_delete_<userId>__<appId>: executa a deleção ───────────────
  if (cid.startsWith("iu_confirm_delete_")) {
    const rest   = cid.replace("iu_confirm_delete_", "");
    const [userId, appId] = rest.split("__");
    const nome   = safeGet(infoapps, `${appId}.nome`, appId.slice(0, 16));

    await loadingUpdate(interaction, "Deletando...", `Removendo **${nome}** da CamposCloud e do banco de dados...`);

    let deletedCamposCloud = false;
    try { deletedCamposCloud = await deleteCamposCloudApp(appId); }
    catch (e) { console.error("[INFO-USER deleteApp]", e?.message); }

    // Limpar banco local
    safeDel(apps, appId);
    safeDel(infoapps, appId);
    safeDel(expiracao, appId);
    removeAppFromUser(userId, appId);

    // DM para o usuário
    try {
      const user = await interaction.client.users.fetch(userId);
      await user.send({
        components: [
          makeContainer({
            title: `${E("negativo")} Aplicação Removida`,
            description: `Sua aplicação **${nome}** (\`${appId}\`) foi removida.\n\nCaso tenha dúvidas, entre em contato com o suporte.`,
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch { /* DMs fechadas */ }

    await reply(interaction, {
      components: [makeContainer({
        title: `${E("check")} Aplicação Deletada`,
        description: [
          `${E("bot")} **App:** \`${nome}\``,
          `${E("dir")} **ID:** \`${appId}\``,
          `${E("member")} **Usuário:** <@${userId}>`,
          `${E("config")} **CamposCloud:** ${deletedCamposCloud ? `${E("check")} Removida` : `${E("warn")} Não encontrada na API`}`,
          `${E("dir")} **Banco local:** ${E("check")} Limpo`,
        ].join("\n"),
        footer: "-# O usuário foi notificado via DM (se disponível).",
      })],
    });
    return true;
  }

  return false;
};
