"use strict";

const { SlashCommandBuilder } = require("discord.js");
const base = require("./enviarmensagem.js");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("setar")
    .setDescription("Envia o painel onde o usuário compra o plano")
    .addStringOption((option) =>
      option
        .setName("id")
        .setDescription("ID do produto/bot (opcional no modo Select Menu)")
        .setRequired(false)
        .setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    return base.autocomplete?.(interaction);
  },

  async execute(interaction, client) {
    return base.execute(interaction, client);
  },
};
