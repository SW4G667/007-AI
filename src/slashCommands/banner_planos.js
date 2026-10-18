"use strict";

const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const { produto } = require("../functions/databases.js");
const { isAdminUser } = require("../functions/adminAuth.js");
const { savePlanBanner } = require("../functions/planMedia.js");

module.exports = {
  data: new SlashCommandBuilder().setName("banner_planos")
    .setDescription("Envia uma imagem para o painel público de compra de planos.")
    .addStringOption(option => option.setName("bot").setDescription("Painel que receberá o banner").setRequired(true)
      .addChoices({ name: "Valtrexsallers", value: "sales" }, { name: "Valtrexbuxx", value: "robux" }))
    .addAttachmentOption(option => option.setName("imagem").setDescription("PNG, JPG, WEBP ou GIF, até 8 MB").setRequired(true))
    .addStringOption(option => option.setName("posicao").setDescription("Onde exibir a imagem").setRequired(false)
      .addChoices({ name: "Principal", value: "main" }, { name: "Segundo banner (Robux)", value: "extra" })),
  async execute(interaction) {
    if (!isAdminUser(interaction.user?.id)) return interaction.reply({ content: "Somente administradores autorizados podem alterar o banner.", flags: MessageFlags.Ephemeral });
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const profile = interaction.options.getString("bot");
      const position = interaction.options.getString("posicao") || "main";
      if (position === "extra" && profile !== "robux") throw new Error("O segundo banner existe apenas no painel de Robux.");
      const productId = profile === "robux" ? "valtrex-buxx" : "valtrex-sallers";
      const key = profile === "robux" ? (position === "main" ? "planPublicBanner" : "planPublicExtraBanner") : "banner";
      const marker = await savePlanBanner(interaction.options.getAttachment("imagem"), profile, position);
      produto.set(`${productId}.${key}`, marker);
      const updated = await require("./panel.js").refreshPublishedPlanPanels(interaction.client);
      await interaction.editReply(`Banner salvo e persistido. Painéis públicos atualizados: ${updated}.`);
    } catch (error) {
      console.error("[BANNER PLANOS]", error);
      await interaction.editReply(`Não foi possível salvar o banner: ${String(error.message || error).slice(0, 180)}`);
    }
  },
};
