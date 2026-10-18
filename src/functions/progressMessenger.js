"use strict";

// Mensageiro de progresso "auto-rotativo".
//
// Problema que isso resolve: o token de interação do Discord só aceita
// editReply/followUp por ~15 minutos. Em processos longos (ex: atualizar
// dezenas de apps um por um), passado esse tempo o editReply passa a falhar
// pra sempre e a mensagem de progresso fica "travada" visualmente, mesmo com
// o processo continuando por trás.
//
// Solução: em vez de chamar interaction.editReply diretamente, usa-se este
// mensageiro. Ele mede o tempo desde a última "abertura" de mensagem; ao
// chegar perto dos 15 minutos, ele manda uma mensagem NOVA no mesmo canal e
// passa a editar essa mensagem nova dali em diante — e assim sucessivamente,
// quantas vezes forem necessárias, até o processo terminar.
//
// Uso:
//   const messenger = createProgressMessenger(interaction);
//   await messenger.send({ embeds: [...] }); // no lugar de interaction.editReply(...)

const ROTATE_AFTER_MS = 14 * 60 * 1000; // margem de segurança abaixo dos ~15min reais do Discord

function now() {
  return Date.now();
}

function createProgressMessenger(interaction) {
  let usingInteraction = true;
  let currentMessage = null;
  let lastRotation = now();
  let rotationCount = 0;

  async function openNewMessage(payload) {
    // A mensagem original é ephemeral (só o usuário que rodou o comando
    // consegue ver). Uma vez que o token da interação expira (~15min), o
    // Discord não permite mais criar NENHUMA mensagem ephemeral nova — isso
    // só é possível respondendo a uma interação viva. A partir daqui a
    // rotação passa a mandar uma mensagem NOVA e pública no mesmo canal
    // onde o comando foi usado.
    const channel = interaction.channel;

    if (!channel || typeof channel.send !== "function") {
      // Sem canal disponível — não tem pra onde mandar a mensagem nova.
      return null;
    }

    rotationCount++;

    try {
      const msg = await channel.send(payload);
      currentMessage = msg;
      usingInteraction = false;
      lastRotation = now();
      return msg;
    } catch {
      return null;
    }
  }

  async function send(payload) {
    const shouldRotate = now() - lastRotation >= ROTATE_AFTER_MS;

    if (usingInteraction) {
      if (shouldRotate) {
        const rotated = await openNewMessage(payload);
        if (rotated) return rotated;
        // Sem canal pra rotacionar: tenta o editReply mesmo assim, na
        // esperança de que o token ainda funcione.
      }

      try {
        return await interaction.editReply(payload);
      } catch {
        // Token expirou (antes do previsto, ou por qualquer outro motivo) —
        // rotaciona pra uma mensagem nova imediatamente.
        return await openNewMessage(payload);
      }
    }

    // Já estamos editando uma mensagem normal (não mais o reply da interação).
    if (shouldRotate) {
      const rotated = await openNewMessage(payload);
      if (rotated) return rotated;
    }

    try {
      return await currentMessage.edit(payload);
    } catch {
      return await openNewMessage(payload);
    }
  }

  return { send };
}

module.exports = { createProgressMessenger };