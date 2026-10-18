"use strict";

const { SlashCommandBuilder, ChannelType, MessageFlags, PermissionFlagsBits } = require("discord.js");
const { geral } = require("../functions/databases.js");
const { isAdminUser } = require("../functions/adminAuth.js");
const { buildInfoAnnouncement, infoBanner } = require("./panel.js");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("info")
    .setDescription("Publica as informações de um bot Valtrex no canal configurado")
    .addStringOption(option => option.setName("bot").setDescription("Qual bot apresentar")
      .setRequired(true).addChoices(
        { name: "Valtrexsallers", value: "sales" },
        { name: "Valtrexbuxx", value: "robux" },
      ))
    .addChannelOption(option => option.setName("canal").setDescription("Canal de texto; também salva a escolha para a próxima vez")
      .addChannelTypes(ChannelType.GuildText)),

  async execute(interaction) {
    if (!isAdminUser(interaction.user.id)) {
      await interaction.reply({ content: "Sem permissão para publicar informações.", flags: MessageFlags.Ephemeral });
      return;
    }
    const profile = interaction.options.getString("bot", true);
    const configured = geral.get(`info_channel_${profile}`);
    const selected = interaction.options.getChannel("canal") || (configured
      ? await interaction.guild?.channels.fetch(String(configured)).catch(() => null) : null);
    if (!selected || selected.type !== ChannelType.GuildText || selected.guildId !== interaction.guildId) {
      await interaction.reply({ content: "Selecione um canal de texto neste servidor ou configure-o pelo /panel → Planos → Canal /info.", flags: MessageFlags.Ephemeral });
      return;
    }
    const permissions = selected.permissionsFor(interaction.client.user);
    if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions?.has(PermissionFlagsBits.SendMessages)) {
      await interaction.reply({ content: "O Manager precisa de Ver canal e Enviar mensagens nesse canal.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const sent = await selected.send({ components: buildInfoAnnouncement(profile, interaction.guildId),
        files: infoBanner(profile).files,
        flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      geral.set(`info_channel_${profile}`, selected.id);
      await interaction.editReply({ content: `Informações publicadas: ${sent.url}` });
    } catch (error) {
      console.error(`[INFO] Falha ao publicar ${profile}:`, error?.message || error);
      await interaction.editReply({ content: "Não consegui publicar. Confira o banner configurado, o canal e as permissões do Manager." });
    }
  },
};
