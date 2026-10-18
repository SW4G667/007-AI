"use strict";

const { SlashCommandBuilder } = require("discord.js");
const base = require("./testegratis.js");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("setar-teste")
    .setDescription("Envia o painel configurado de teste grátis")
    .addChannelOption((option) =>
      option
        .setName("canal")
        .setDescription("Canal onde o painel será enviado (padrão: canal atual)")
        .setRequired(false)
    ),

  async execute(interaction, client) {
    return base.execute(interaction, client);
  },
};
