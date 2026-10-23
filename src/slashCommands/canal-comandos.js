"use strict";

const {
  SlashCommandBuilder,
  ChannelType,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,

  // Components V2
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
} = require("discord.js");

const { geral, perms, produto, apps, appsuser, infoapps, expiracao } = require("../../src/functions/databases.js");
const { getEmoji } = require("../../src/functions/emojis.js");
const { findKey, consumeKey } = require("../functions/keySystem.js");
const fetch = require("node-fetch");
const { uploadImageBuffer } = require("../functions/imgbb.js");
const { createHostedApp } = require("../events/interactionCreate/compras.js");
const { isAdminUser } = require("../functions/adminAuth.js");
const { getOwnedAppIds } = require("../functions/appOwnership.js");
const { isCommandsPanelMessage } = require("../functions/publicPanelIdentity.js");

const activeUploadSessions = new Set();
let panelPublication = Promise.resolve();

function publishInOrder(task) {
  const result = panelPublication.catch(() => {}).then(task);
  panelPublication = result.catch(() => {});
  return result;
}

// ─── Aparência do painel ─────────────────────────────────────────────────────
const PANEL_COLOR = null; // sem barra lateral
const LOJA_NOME = "Valtrex";

// ─── Emojis dinâmicos ────────────────────────────────────────────────────────
function buildE(safeEmojis = false) {
    const emoji = (name, fallback) => safeEmojis ? fallback : getEmoji(name) || fallback;
    return {
    bot: emoji("robot", "🤖"),
    gift: emoji("gift", "🎁"),
    image: emoji("image", "🖼️"),
    check: emoji("correct", "✅"),
    wrong: emoji("wrong", "❌"),

    star: emoji("sparkles", "✨"),
    info: emoji("information", "ℹ️"),
    fire: emoji("thunder", "🔥"),
    warn: emoji("warn", "⚠️"),
    reload: emoji("reload", "🔄"),
    folder: emoji("dir", "📁"),
    shield: emoji("shield", "🛡️"),
  };
}

// ─── Verifica permissão admin (mesmo critério usado em /panel) ─────────────
function isAdmin(userId) { return isAdminUser(userId); }

// ─── Busca o comando registrado na guild e monta a menção clicável ─────────
// (formato </nome:id> — quando o usuário clica, o comando já aparece
// pronto para uso na caixa de mensagem dele)
async function getCommandMention(guild, name) {
  try {
    const commands = await guild.commands.fetch();
    const cmd = commands.find((c) => c.name === name);
    if (cmd) return `</${name}:${cmd.id}>`;
  } catch (err) {
    console.error(`[canal-comandos] Erro ao buscar comando "${name}":`, err.message);
  }

  return `\`/${name}\``;
}

// ─── Helper de container (Components V2) ────────────────────────────────────
function makeContainer({ title, description, sections = [], banner = null, rows = [], footer = null, color = PANEL_COLOR }) {
  const container = new ContainerBuilder();

  if (color !== null && color !== undefined) {
    container.setAccentColor(color);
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

  if (banner) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );

    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(banner)
      )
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

// ─── Monta o painel de comandos ──────────────────────────────────────────────
async function buildCommandsPanel(guild, { safeEmojis = false, safeContent = false } = {}) {
  const E = buildE(safeEmojis);
  const manageRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("apps_open_user_apps")
      .setLabel("Gerenciar Bot")
      .setEmoji(E.bot)
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("public_renovar")
      .setLabel("Renovar Bot")
      .setEmoji(E.reload)
      .setStyle(ButtonStyle.Secondary)
  );
  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("public_resgatar_key").setLabel("Resgatar Key").setEmoji(E.gift).setStyle(ButtonStyle.Secondary)
  );
  const configuredBanner = String(geral.get("client_central_banner") || "").trim();
  let banner = null;
  if (!safeContent && configuredBanner) {
    try {
      const url = new URL(configuredBanner);
      if (["http:", "https:"].includes(url.protocol) && url.hostname) banner = url.href;
    } catch { /* configuração antiga inválida: publique sem o banner */ }
  }
  const configuredText = (key, fallback, maximum) => safeContent
    ? fallback : String(geral.get(key) || fallback).slice(0, maximum);
  return makeContainer({
    title: `${E.bot} ${configuredText("client_central_title", "Central de Comando", 120)}`,
    description: configuredText("client_central_description", "Gerencie seus bots, renovações e recursos em um só lugar.", 1200)
      .replace(/\/apps\b/gi,"Gerenciar Bot")
      .replace(/\/renovar\b/gi,"Renovar Bot"),
    sections: [[
      `**${E.fire} Seus bots**`,
      `${E.info} Use os botões abaixo para abrir o gerenciamento, ligar, desligar, reiniciar ou renovar seus bots.`,
      `${E.info} Bots de teste também aparecem normalmente no gerenciamento.`
    ].join("\n")],
    banner,
    rows: [manageRow, actionRow],
    footer: `-# ${E.shield} ${configuredText("client_central_footer", "Valtrex • Central de gerenciamento", 160)}`,
    color: null,
  });
}

async function refreshConfiguredPanel(client) {
  try {
    return await publishInOrder(async () => {
      const channelId = String(geral.get("canal_comandos_channel_id") || "").trim();
      const msgId = String(geral.get("canal_comandos_msg_id") || "").trim();
      if (!channelId || !msgId) return false;
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.messages || !channel?.guild) return false;
      await publishCommandsPanel(client, channel);
      return true;
    });
  } catch (error) {
    console.warn("[CENTRAL] Não foi possível atualizar o painel salvo:", error?.message || error);
    return false;
  }
}

async function publishCommandsPanel(client, targetChannel) {
  const oldChannelId = String(geral.get("canal_comandos_channel_id") || "").trim();
  const oldMsgId = String(geral.get("canal_comandos_msg_id") || "").trim();
  const panel = await buildCommandsPanel(targetChannel.guild);
  const payload = (component, edit = false) => ({
    ...(edit ? { content: null, embeds: [] } : {}),
    components: [component], flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
  const invalidForm = (error) => Number(error?.code) === 50035;
  let safePanel;
  const safe = async () => safePanel ||= await buildCommandsPanel(targetChannel.guild, { safeEmojis: true });
  let previous = null;
  if (oldChannelId === targetChannel.id && oldMsgId) {
    previous = await targetChannel.messages?.fetch?.(oldMsgId).catch(() => null);
    if (previous?.author?.id === client.user.id && !previous.webhookId && isCommandsPanelMessage(previous)) {
      try {
        await previous.edit(payload(panel, true));
        return previous;
      } catch (error) {
        // Um emoji ou banner antigo pode ser rejeitado com 50035. Tente uma
        // edição segura antes de criar outra mensagem pública.
        if (invalidForm(error)) {
          try {
            await previous.edit(payload(await safe(), true));
            return previous;
          } catch (retryError) {
            if (![50005, 50035, 10008].includes(Number(retryError?.code))) throw retryError;
          }
        } else if (![50005, 10008].includes(Number(error?.code))) throw error;
      }
    }
  }

  let sent;
  try {
    sent = await targetChannel.send(payload(panel));
  } catch (error) {
    if (!invalidForm(error)) throw error;
    // 50035 significa que o Discord recusou o corpo sem criar mensagem.
    try {
      sent = await targetChannel.send(payload(await safe()));
    } catch (retryError) {
      if (!invalidForm(retryError)) throw retryError;
      sent = await targetChannel.send(payload(await buildCommandsPanel(targetChannel.guild, {
        safeEmojis: true, safeContent: true,
      })));
    }
  }
  // O novo ID precisa estar salvo antes de qualquer exclusão do painel antigo.
  geral.set("canal_comandos_channel_id", targetChannel.id);
  geral.set("canal_comandos_msg_id", sent.id);
  if (oldChannelId && oldMsgId && (oldChannelId !== targetChannel.id || oldMsgId !== sent.id)) {
    const oldChannel = oldChannelId === targetChannel.id
      ? targetChannel : await client.channels.fetch(oldChannelId).catch(() => null);
    const oldMessage = previous || await oldChannel?.messages?.fetch?.(oldMsgId).catch(() => null);
    // O ID persistido pode apontar para outra mensagem do Manager. Só remova
    // um painel antigo se os botões confirmarem que ele é mesmo a central.
    if (oldMessage?.author?.id === client.user.id && !oldMessage.webhookId && isCommandsPanelMessage(oldMessage)) {
      await oldMessage.delete().catch(() => {});
    }
  }
  return sent;
}

async function publicReply(interaction, payload) {
  const response = { ...payload, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
  if (interaction.deferred || interaction.replied) return interaction.editReply(response);
  return interaction.reply(response);
}

function getOwnedApps(userId) {
  return getOwnedAppIds(userId);
}

async function executeRenewForApp(interaction, appId) {
  const renovar = require("./renovar.js");
  const proxy = new Proxy(interaction, {
    get(target, prop) {
      if (prop === "options") {
        return {
          getString(name) { return name === "appid" ? appId : null; },
          getFocused() { return ""; },
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return renovar.execute(proxy);
}

function addDaysToExpiration(appId, days) {
  const now = Math.floor(Date.now() / 1000);
  const current = Number(expiracao.get(`${appId}.expiracao`) || 0);
  const newExpiration = Math.max(now, current) + Number(days) * 86400;
  expiracao.set(`${appId}.expiracao`, newExpiration);
  expiracao.set(`${appId}.dias`, new Date(newExpiration * 1000).toLocaleDateString("pt-BR"));
  expiracao.set(`${appId}.avisado1d`, false);
  expiracao.set(`${appId}.avisado10h`, false);
  expiracao.set(`${appId}.avisado5h`, false);
  return newExpiration;
}

async function handlePublicPanelInteractions(interaction) {
  const cid = interaction.customId || "";
  if (!cid.startsWith("public_")) return false;

  if (cid === "public_renovar") {
    const owned = getOwnedApps(interaction.user.id).filter((appId) => apps.has(appId));
    if (!owned.length) {
      await interaction.reply({ content: `${buildE().wrong} Você ainda não possui aplicações para renovar.`, flags: MessageFlags.Ephemeral });
      return true;
    }

    const options = owned.slice(0, 25).map((appId) => {
      const nome = String(infoapps.get(`${appId}.nome`) || "Aplicação").slice(0, 60);
      const exp = Number(expiracao.get(`${appId}.expiracao`) || 0);
      return {
        label: nome,
        value: appId,
        description: exp ? `Expira ${new Date(exp * 1000).toLocaleDateString("pt-BR")}`.slice(0, 100) : "Sem data de expiração",
      };
    });

    const row = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId("public_renew_select").setPlaceholder("Escolha o bot para renovar").addOptions(options)
    );
    await interaction.reply({
      components: [makeContainer({ title: `${buildE().reload} Renovar Bot`, description: "Selecione abaixo o bot que deseja renovar.", rows: [row] })],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    });
    return true;
  }

  if (cid === "public_renew_select" && interaction.isStringSelectMenu()) {
    const appId = String(interaction.values?.[0] || "");
    if (!appId || !getOwnedApps(interaction.user.id).includes(appId) || !apps.has(appId)) {
      await interaction.reply({ content: `${buildE().wrong} Aplicação inválida ou não pertence a você.`, flags: MessageFlags.Ephemeral });
      return true;
    }
    return executeRenewForApp(interaction, appId);
  }

  if (cid === "public_resgatar_key") {
    const modal = new ModalBuilder().setCustomId("public_modal_resgatar_key").setTitle("Resgatar key");
    const fields = [
      ["key", "Key de acesso", "LS-XXXXXXXXXXXXXXX", true, TextInputStyle.Short],
      ["appid", "ID da aplicação para renovar (opcional)", "Deixe vazio para criar nova aplicação", false, TextInputStyle.Short],
      ["nome", "Nome da nova aplicação (opcional)", "Obrigatório ao criar nova aplicação", false, TextInputStyle.Short],
      ["serverid", "ID do servidor Discord (opcional)", "Obrigatório ao criar nova aplicação", false, TextInputStyle.Short],
      ["token", "Token do bot (opcional)", "Obrigatório ao criar nova aplicação", false, TextInputStyle.Paragraph],
    ];
    for (const [id, label, placeholder, required, style] of fields) {
      const input = new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder).setStyle(style).setRequired(required);
      modal.addComponents(new ActionRowBuilder().addComponents(input));
    }
    await interaction.showModal(modal);
    return true;
  }

  if (cid === "public_modal_resgatar_key") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    try {
      const keyValue = interaction.fields.getTextInputValue("key");
      const key = findKey(keyValue);
      if (!key) return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} Key inexistente.` })] });
      if (key.status !== "available") return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} Essa key já foi utilizada.` })] });

      const appId = interaction.fields.getTextInputValue("appid").trim();
      const ownedApps = getOwnedApps(interaction.user.id);
      if (appId) {
        if (!ownedApps.includes(appId) || !apps.get(appId)) {
          return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} Essa aplicação não pertence a você.` })] });
        }
        const appProduct = String(infoapps.get(`${appId}.idproduto`) || "");
        if (appProduct && appProduct !== String(key.productId)) {
          return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} A key pertence a outro produto.` })] });
        }
        const consumed = consumeKey(key.key, interaction.user.id, { appId, mode: "renew" });
        if (!consumed.ok) return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} Não foi possível consumir a key.` })] });
        const expires = addDaysToExpiration(appId, key.durationDays);
        infoapps.set(`${appId}.plano`, key.planLabel);
        infoapps.set(`${appId}.planType`, key.planKey);
        return publicReply(interaction, { components: [makeContainer({ title: `${buildE().check} Aplicação renovada`, description: `A aplicação **${infoapps.get(`${appId}.nome`) || appId}** foi renovada por **${key.durationDays} dia(s)**.\nNova expiração: <t:${expires}:F>` })] });
      }

      const nome = interaction.fields.getTextInputValue("nome").trim();
      const serverId = interaction.fields.getTextInputValue("serverid").trim();
      const token = interaction.fields.getTextInputValue("token").trim();
      if (!nome || !serverId || !token) {
        return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} Para criar uma nova aplicação, informe nome, ID do servidor e token do bot.` })] });
      }

      const result = await createHostedApp({ interaction, client: interaction.client, productId: key.productId, nome, serverId, botToken: token, durationDays: key.durationDays, planLabel: key.planLabel });
      if (!result?.ok) return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} Não foi possível criar a aplicação com essa key. Ela continua disponível para nova tentativa.` })] });
      const consumed = consumeKey(key.key, interaction.user.id, { mode: "create", appId: result.appId || null });
      if (!consumed.ok) return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} A aplicação foi criada, mas não consegui registrar o consumo da key. Procure o administrador.` })] });
      return true;
    } catch (error) {
      console.error("[PUBLIC KEY]", error);
      return publicReply(interaction, { components: [makeContainer({ description: `${buildE().wrong} Erro ao resgatar key: ${error.message}` })] });
    }
  }

  return false;
}

module.exports = {
  isUploadSessionActive: (channelId, userId) => activeUploadSessions.has(`${channelId}:${userId}`),

  data: new SlashCommandBuilder()
    .setName("canal-comandos")
    .setDescription("Configura o canal público com o painel de comandos disponíveis para os usuários")
    .addChannelOption((option) =>
      option
        .setName("canal")
        .setDescription("Canal onde o painel será enviado (padrão: canal atual)")
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false)
    ).addBooleanOption(option => option.setName("limpar-mensagens").setDescription("Apagar mensagens de usuários (padrão: não)").setRequired(false)),

  async execute(interaction) {
    const E = buildE();

    if (!isAdmin(interaction.user.id)) {
      return interaction.reply({
        content: `${getEmoji("wrong") || "❌"} Você não tem permissão para usar este comando.`,
        flags: MessageFlags.Ephemeral,
      });
    }

    const targetChannel = interaction.options.getChannel("canal") || interaction.channel;

    if (!targetChannel || targetChannel.type !== ChannelType.GuildText) {
      return interaction.reply({
        content: `${getEmoji("wrong") || "❌"} Selecione um canal de texto válido.`,
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const cleanup = interaction.options.getBoolean?.("limpar-mensagens") === true;
      await publishInOrder(async () => {
        // Desativar a limpeza deve surtir efeito mesmo se publicar falhar.
        if (!cleanup) geral.set("canal_comandos_cleanup", false);
        await publishCommandsPanel(interaction.client, targetChannel);
        geral.set("canal_comandos_cleanup", cleanup);
      });

      await interaction.editReply({
        content: `${getEmoji("correct") || "✅"} Painel publicado em ${targetChannel}. Limpeza de mensagens: ${cleanup ? "ativada para usuários; mensagens de bots preservadas" : "desativada"}.`,
      });
    } catch (err) {
      console.error("Erro /canal-comandos:", err?.code || err?.status || err?.name || "ERROR");
      const reason = Number(err?.code) === 50013 || Number(err?.status) === 403
        ? "Faltam permissões de Ver canal e Enviar mensagens para o Manager nesse canal."
        : Number(err?.code) === 50035
          ? "O Discord recusou os componentes do painel (50035). Verifique os dados de personalização."
          : "Não foi possível publicar o painel agora. Tente novamente ou consulte o código do erro no console.";
      await interaction.editReply({
        content: `${getEmoji("wrong") || "❌"} ${reason}`,
      }).catch(() => {});
    }
    },
  handlePublicPanelInteractions,
  refreshConfiguredPanel,
};
