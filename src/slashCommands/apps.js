const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,

  // Components V2
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ChannelType,
} = require("discord.js");
const { getEmoji } = require("../../src/functions/emojis.js");
const { infoapps, appsuser } = require("../../src/functions/databases.js");
const { isAdminUser } = require("../functions/adminAuth.js");

// ─── Link de suporte ────────────────────────────────────────────────────────
const SUPPORT_URL = "https://discord.com/channels/1540825932032516187/1546620608094146562";

// ─── Emojis dinâmicos ───────────────────────────────────────────────────────
function buildE() {
  return {
    bot: getEmoji("robot") || "🤖",
    arrow: getEmoji("arrow") || "➡️",
    check: getEmoji("correct") || "✅",
    commands: getEmoji("commands") || "📜",
    headset: getEmoji("headset") || "🎧",
    chart: getEmoji("chart") || "📊",
    member: getEmoji("member") || "👤",
    members: getEmoji("members") || "👥",
    folder: getEmoji("dir") || "📁",
    config: getEmoji("config") || "⚙️",
    shield: getEmoji("shield") || "🛡️",
    thunder: getEmoji("thunder") || "⚡",
    web: getEmoji("website") || "🌐",
    info: getEmoji("information") || "ℹ️",
    star: getEmoji("star") || "⭐",
    wrong: getEmoji("wrong") || "❌",
  };
}

function makeContainer({ title, description, banner = null, sections = [], rows = [], footer = null }) {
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

// Estatísticas gerais da plataforma, sem depender de chamadas externas
// (para o painel abrir instantaneamente).
function getPlatformStats() {
  let totalApps = 0;
  let totalUsuarios = 0;

  try {
    const allApps = typeof infoapps.all === "function" ? infoapps.all() : [];
    totalApps = allApps.length;
  } catch {}

  try {
    const allUsers = typeof appsuser.all === "function" ? appsuser.all() : [];
    totalUsuarios = allUsers.filter((entry) => Array.isArray(entry?.data) && entry.data.length > 0).length;
  } catch {}

  return { totalApps, totalUsuarios };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("apps")
    .setDescription("Abre a central de aplicações ou publica em um canal")
    .addChannelOption(option => option.setName("canal").setDescription("Publicar a central neste canal (administradores)").addChannelTypes(ChannelType.GuildText).setRequired(false)),

  async execute(interaction) {
    const E = buildE();
    const target = interaction.options?.getChannel?.("canal");
    if (target && !isAdminUser(interaction.user.id)) return interaction.reply({ content: "Somente administradores do Manager podem publicar a central.", flags: MessageFlags.Ephemeral });
    if (target) await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const { totalApps, totalUsuarios } = getPlatformStats();

      const buttonRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("apps_open_user_apps")
          .setLabel("Minhas aplicações")
          .setEmoji(E.bot)
          .setStyle(ButtonStyle.Secondary),

        new ButtonBuilder()
          .setLabel("Suporte")
          .setEmoji(E.headset)
          .setStyle(ButtonStyle.Link)
          .setURL(SUPPORT_URL)
      );

      const panel = makeContainer({
        title: `${E.bot} Central de Aplicações`,
        description: [
          `${E.thunder} Aqui você pode gerenciar e configurar o **Valtrex Applications**.`,
          `${E.arrow} Clique nós botões abaixo para gerenciar.`,
        ].join("\n"),
        sections: [
          [
            `${E.commands} **Comandos Disponíveis**`,
            `${E.check} Use **Minhas aplicações** para abrir o seletor com seus bots.`,
            `${E.check} Inicie, reinicie ou desligue seus bots com poucos cliques.`,
            `${E.check} Troque token, nome, Server ID e pessoas de confiança.`,
          ].join("\n"),
          [
            `${E.chart} **Estatísticas da Plataforma**`,
            `${E.folder} **${totalApps}** aplicação(ões) gerenciada(s)`,
            `${E.members} **${totalUsuarios}** usuário(s) com aplicações ativas`,
          ].join("\n"),
          [
            `${E.headset} **Suporte**`,
            `${E.info} Em caso de dúvidas, contate nossa equipe de suporte pelo botão abaixo.`,
          ].join("\n"),
        ],
        rows: [buttonRow],
        footer: `-# ${E.shield} Gerencie seus bots com segurança e conforto, quer automação? **Vai com a Valtrex!**`,
      });

      if (target) {
        const sent = await target.send({ components: [panel], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
        await interaction.editReply({ content: `Central publicada em ${target}: ${sent.url || sent.id}` });
        return;
      }
      await interaction.reply({
        components: [panel],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    } catch (err) {
      console.error("Erro /apps:", err);
      if (interaction.deferred) return interaction.editReply({ content: "Não foi possível publicar. Confira as permissões de envio do bot no canal." }).catch(() => {});

      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({
          components: [
            makeContainer({
              title: `${E.info} Erro interno`,
              description: `${E.wrong} Ocorreu um erro ao enviar o painel.`,
            }),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        }).catch(() => {});
      }
    }
  },
};
