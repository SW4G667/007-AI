"use strict";

const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const { geral } = require("../functions/databases.js");
const { createGiveaway, isStaff } = require("../functions/communitySystems.js");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("sorteio")
    .setDescription("Inicia um sorteio de produto cadastrado")
    .addStringOption((option) => option.setName("produto").setDescription("ID/nome do produto cadastrado").setRequired(true))
    .addStringOption((option) => option.setName("plano").setDescription("diario, mensal, trimensal ou anual").setRequired(true))
    .addChannelOption((option) => option.setName("canal").setDescription("Canal do sorteio; usa o configurado no painel se vazio").setRequired(false))
    .addIntegerOption((option) => option.setName("intervalo").setDescription("Intervalo de republicação em minutos").setMinValue(1).setMaxValue(10080).setRequired(false))
    .addIntegerOption((option) => option.setName("duracao").setDescription("Duração do sorteio em minutos").setMinValue(1).setMaxValue(43200).setRequired(false)),

  async execute(interaction) {
    if (!isStaff(interaction.user.id)) return interaction.reply({ content: "Apenas a Staff pode iniciar sorteios.", flags: MessageFlags.Ephemeral });
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const channel = interaction.options.getChannel("canal") || (geral.get("giveaway_channel_id") ? await interaction.guild.channels.fetch(geral.get("giveaway_channel_id")).catch(() => null) : null);
      if (!channel?.isTextBased?.()) throw new Error("Configure um canal de sorteios no painel ou informe o canal no comando.");
      const record = await createGiveaway({
        client: interaction.client,
        channelId: channel.id,
        productId: interaction.options.getString("produto"),
        planKey: interaction.options.getString("plano"),
        intervalMinutes: interaction.options.getInteger("intervalo") || Number(geral.get("giveaway_interval_minutes") || 60),
        durationMinutes: interaction.options.getInteger("duracao") || Number(geral.get("giveaway_duration_minutes") || 1440),
        createdBy: interaction.user.id,
      });
      await interaction.editReply(`✅ Sorteio iniciado em ${channel}. ID: ${record.id}`);
    } catch (error) {
      await interaction.editReply(`❌ Não foi possível iniciar o sorteio: ${error.message}`);
    }
  },
};
