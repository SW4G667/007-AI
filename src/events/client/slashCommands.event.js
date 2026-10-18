"use strict";

const { MessageFlags } = require("discord.js");
const { getEmoji } = require("../../functions/emojis.js");

async function safeCommandReply(interaction, payload) {
  const data = {
    ...payload,
    flags: (payload?.flags || 0) | MessageFlags.Ephemeral,
  };
  delete data.ephemeral;

  try {
    if (interaction.deferred) {
      const editData = { ...payload };
      delete editData.ephemeral;
      delete editData.flags;
      return await interaction.editReply(editData);
    }
    if (interaction.replied) return await interaction.followUp(data);
    return await interaction.reply(data);
  } catch (err) {
    if ([40060, 10062].includes(Number(err?.code))) return null;
    console.error(`[Slash][Resposta] ${err?.message || err}`);
    return null;
  }
}

module.exports = {
  name: "interactionCreate",
  async execute(interaction, client) {
    if (!interaction.isChatInputCommand()) return;

    const command = interaction.client.commands.get(interaction.commandName);

    if (!command) {
      console.warn(`[Slash] Comando obsoleto recebido: /${interaction.commandName} em ${interaction.guildId || "DM"}.`);

      // Se um comando antigo ainda aparecer por cache do Discord, força a lista
      // atual deste servidor sem derrubar as demais interações.
      if (interaction.guildId && typeof client.syncSlashCommands === "function") {
        client.syncSlashCommands({
          guildIds: [interaction.guildId],
          clearGlobal: false,
          mode: "guild",
        }).catch((err) => console.error(`[Slash] Re-sync automático falhou: ${err?.message || err}`));
      }

      await safeCommandReply(interaction, {
        content: `${getEmoji("reload") || "🔄"} | Este comando era de uma versão antiga. A lista atual foi sincronizada; feche e abra o menu **/** novamente.`,
      });
      return;
    }

    try {
      await command.execute(interaction, client);
    } catch (err) {
      if (Number(err?.code) === 40060) {
        console.warn(`[Slash R45] /${interaction.commandName}: outra instância já respondeu. Mantenha somente um Manager com este token.`);
        return;
      }
      console.error(`[Slash][/${interaction.commandName}] ${err?.stack || err}`);
      await safeCommandReply(interaction, {
        content: `${getEmoji("wrong") || "❌"} | O comando **/${interaction.commandName}** encontrou um erro interno. O Manager continuou online e o erro foi registrado no console.`,
      });
    }
  },
};
