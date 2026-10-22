"use strict";

const { geral } = require("../../functions/databases.js");
const { isUploadSessionActive } = require("../../slashCommands/canal-comandos.js");

// ─── Mantém o canal de comandos limpo ───────────────────────────────────────
// Apaga automaticamente qualquer mensagem enviada no canal configurado por
// /canal-comandos, com exceção da própria mensagem do painel de comandos.
module.exports = {
  name: "messageCreate",
  async execute(message) {
    try {
      if (!message.guild || !message.channel) return;
      if (geral.get("canal_comandos_cleanup") !== true || message.webhookId) return;

      // Limpe somente mensagens comprovadamente humanas. Uma mensagem parcial
      // ou sem metadados de autor nunca deve causar a remoção da central antes
      // de seu novo ID ser salvo pelo comando.
      if (!message.author?.id || message.author.bot !== false) return;

      // Nunca apague mensagens do próprio Manager. O messageCreate pode chegar antes
      // de /canal-comandos salvar o novo ID, o que fazia o painel recém-enviado sumir.
      if (message.client?.user?.id && message.author?.id === message.client.user.id) return;

      const canalId = geral.get("canal_comandos_channel_id");
      if (!canalId || message.channelId !== canalId) return;

      const panelMsgId = geral.get("canal_comandos_msg_id");
      if (panelMsgId && message.id === panelMsgId) return;

      // Durante uma sessão de hospedagem, o coletor precisa receber o anexo
      // antes que a rotina de limpeza remova a mensagem do usuário.
      if (isUploadSessionActive(message.channelId, message.author?.id)) return;

      await message.delete().catch(() => {});

    } catch (err) {
      console.error("[canal-comandos:clean] Erro:", err.message);
    }
  },
};
