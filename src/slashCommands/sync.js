"use strict";

const { SlashCommandBuilder, MessageFlags } = require("discord.js");
const { getEmoji } = require("../functions/emojis.js");
const { isAdminUser, authSourceFor, primaryOwnerId } = require("../functions/adminAuth.js");

function isAllowed(userId) {
  return isAdminUser(userId);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("sync")
    .setDescription("Sincroniza e remove comandos Slash antigos do Manager")
    .addStringOption((option) =>
      option
        .setName("escopo")
        .setDescription("Onde sincronizar os comandos")
        .setRequired(false)
        .addChoices(
          { name: "Servidor atual", value: "atual" },
          { name: "Todos os servidores conectados", value: "todos" }
        )
    ),

  async execute(interaction, client) {
    if (!isAllowed(interaction.user.id)) {
      const configured = primaryOwnerId();
      console.warn(`[AUTH] /sync negado para ${interaction.user.id} • source=${authSourceFor(interaction.user.id)} • owner=${configured || "não configurado"}`);
      return interaction.reply({
        content: `${getEmoji("wrong") || "❌"} | Acesso negado. Seu ID é \`${interaction.user.id}\`${configured ? ` e o owner carregado é \`${configured}\`` : ". Nenhum OWNER_ID válido foi carregado"}.`,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (typeof client.syncSlashCommands !== "function") {
      return interaction.reply({
        content: `${getEmoji("wrong") || "❌"} | O sincronizador do Manager não está disponível.`,
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const scope = interaction.options.getString("escopo") || "atual";
    const guildIds = scope === "todos"
      ? [...client.guilds.cache.keys()]
      : [interaction.guildId].filter(Boolean);

    const result = await client.syncSlashCommands({
      guildIds,
      clearGlobal: true,
      mode: "guild",
    });

    const ok = (result.guilds || []).filter((item) => item.ok).length;
    const fail = (result.guilds || []).filter((item) => !item.ok && !item.skipped).length;
    const skipped = (result.guilds || []).filter((item) => item.skipped).length;

    return interaction.editReply({
      content:
        `${getEmoji("correct") || "✅"} | **Sincronização concluída.**\n` +
        `• Comandos atuais: \`${result.totalCommands}\`\n` +
        `• Servidores atualizados: \`${ok}\`\n` +
        `• Falhas: \`${fail}\`\n` +
        `• Ignorados: \`${skipped}\`\n` +
        `• Globais antigos: ${result.globalsCleared ? "remoção solicitada" : "não alterados"}`,
    });
  },
};
