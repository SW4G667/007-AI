"use strict";

// src/functions/tempoNotify.js
//
// Monta e envia as notificações de /add-tempo e /remover-tempo no padrão
// "card" (Components V2) usando os emojis próprios do bot (Application
// Emojis), tanto na DM do dono da aplicação quanto na resposta ao admin.

const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} = require("discord.js");

const { getEmoji } = require("./emojis.js");

// ── Emojis usados nos cards ──────────────────────────────────────────────
// Função (não constante) porque o cache de emojis só fica pronto depois do
// evento "ready" sincronizar com a Discord (ver emojis.js).
function E() {
  return {
    gift: getEmoji("gift") || getEmoji("gift2") || "🎁",
    minus: getEmoji("minus") || "➖",
    plus: getEmoji("plus") || "➕",
    calendar: getEmoji("calendar") || "📅",
    clock: getEmoji("clock") || "🕐",
    check: getEmoji("correct") || "✅",
    wrong: getEmoji("wrong") || "❌",
    warn: getEmoji("warn") || getEmoji("alert") || "⚠️",
    robot: getEmoji("robot") || "🤖",
    cardbox: getEmoji("cardbox") || getEmoji("folder") || "📦",
    delete: getEmoji("delete") || "🗑️",
    cloud: getEmoji("cloud") || "☁️",
    folder: getEmoji("folder") || getEmoji("dir") || "📁",
    member: getEmoji("member") || "👤",
    settings: getEmoji("settings") || getEmoji("config") || "⚙️",
    lock: getEmoji("lock") || "🔒",
  };
}

// ── Cores de destaque (barra lateral do container) ──────────────────────
const COLORS = {
  add: 0x57f287,     // verde
  remove: 0xff9900,  // laranja
  expired: 0xffaa00, // amarelo/laranja (quando fica expirada)
  error: 0xed4245,   // vermelho
  delete: 0xed4245,  // vermelho (ação destrutiva)
};

/**
 * Monta um card em Components V2.
 * @param {object} opts
 * @param {string} opts.emoji     Emoji custom (tag) exibido antes do título
 * @param {string} opts.title     Título do card
 * @param {string[]} opts.lines   Linhas do corpo (já formatadas)
 * @param {string}  [opts.footer] Texto pequeno no rodapé (subtexto "-#")
 * @param {number}  [opts.color]  Cor de destaque (hex number)
 */
function buildCard({ emoji, title, lines, footer, color }) {
  const container = new ContainerBuilder();

  if (typeof color === "number") container.setAccentColor(color);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`## ${emoji} **${title}**`)
  );

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(lines.join("\n"))
  );

  if (footer) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${footer}`)
    );
  }

  return container;
}

/**
 * Retorna o payload pronto para reply/editReply/send com um único card.
 */
function cardPayload(cardOpts) {
  return {
    // IMPORTANTE: uma mensagem não pode ter "content" preenchido junto com o
    // flag IsComponentsV2. Como editReply só sobrescreve os campos enviados,
    // é preciso limpar o content explicitamente — senão, se a mensagem
    // original tinha content (ex: "Adicionando tempo..."), o edit é
    // rejeitado pela API do Discord e a mensagem fica "travada".
    content: "",
    embeds: [],
    components: [buildCard(cardOpts)],
    flags: MessageFlags.IsComponentsV2,
  };
}

const SUPPORT_FOOTER = "Caso tenha dúvidas, entre em contato com o suporte.";

// ── Card: Tempo Adicionado ───────────────────────────────────────────────
function addedCard({ appName, appId, dias, novaDataUnix, dmEnviada }) {
  const e = E();
  return cardPayload({
    emoji: e.gift,
    title: "Tempo Adicionado",
    color: COLORS.add,
    lines: [
      `${e.cardbox} **Aplicação:** \`${appName}\` (\`${appId}\`)`,
      `${e.plus} **Dias adicionados:** \`${dias} dia(s)\``,
      `${e.calendar} **Nova expiração:** <t:${novaDataUnix}:F> (<t:${novaDataUnix}:R>)`,
    ],
    footer:
      dmEnviada === undefined
        ? SUPPORT_FOOTER
        : dmEnviada
        ? `${SUPPORT_FOOTER} • Dono notificado via DM`
        : `${SUPPORT_FOOTER} • Não foi possível notificar via DM`,
  });
}

// ── Card: Tempo Removido ─────────────────────────────────────────────────
function removedCard({ appName, appId, dias, novaDataUnix, alreadyExpired, dmEnviada }) {
  const e = E();
  const lines = [
    `${e.cardbox} **Aplicação:** \`${appName}\` (\`${appId}\`)`,
    `${e.minus} **Dias removidos:** \`${dias} dia(s)\``,
    alreadyExpired
      ? `${e.wrong} **Status:** a aplicação está **expirada** a partir de agora.`
      : `${e.calendar} **Nova expiração:** <t:${novaDataUnix}:F> (<t:${novaDataUnix}:R>)`,
  ];

  return cardPayload({
    emoji: e.minus,
    title: "Tempo Removido",
    color: alreadyExpired ? COLORS.expired : COLORS.remove,
    lines,
    footer:
      dmEnviada === undefined
        ? SUPPORT_FOOTER
        : dmEnviada
        ? `${SUPPORT_FOOTER} • Dono notificado via DM`
        : `${SUPPORT_FOOTER} • Não foi possível notificar via DM`,
  });
}

// ── Card genérico de erro ────────────────────────────────────────────────
function errorCard({ title, description }) {
  const e = E();
  return cardPayload({
    emoji: e.wrong,
    title,
    color: COLORS.error,
    lines: [description],
  });
}

// ── Card: Aplicação Removida ─────────────────────────────────────────────
function deletedAppCard({
  appName,
  appId,
  provider,
  deletedOnCamposCloud,
  deletedOnProvider,
  apiDeletedId,
  localCleanupCount,
}) {
  const e = E();

  return cardPayload({
    emoji: e.delete,
    title: "Aplicação Removida",
    color: COLORS.delete,
    lines: [
      `${e.cardbox} **Aplicação:** \`${appName}\``,
      `${e.settings} **App ID:** \`${appId}\``,
      `${e.folder} **Provedor salvo:** \`${provider}\``,
      `${e.cloud} **Hospedagem:** ${(deletedOnProvider ?? deletedOnCamposCloud) ? "`Deletada`" : "`Não encontrada no provedor`"}`,
      `${e.robot} **ID retornado pela API:** ${apiDeletedId ? `\`${apiDeletedId}\`` : "`Não retornado`"}`,
      `${e.check} **Apps / InfoApps / Expiração:** \`Limpos\``,
      `${e.member} **AppsUser:** \`Atualizado\``,
      `${e.minus} **Entradas locais removidas:** \`${localCleanupCount}\``,
    ],
    footer: "Aplicação removida com sucesso.",
  });
}

// ── Card genérico de progresso (mensagem intermediária) ─────────────────
function progressCard({ emoji, title, description }) {
  const e = E();
  return cardPayload({
    emoji: emoji || e.clock,
    title,
    color: 0x5865f2, // blurple neutro, ação em andamento
    lines: [description],
  });
}

module.exports = {
  E,
  COLORS,
  buildCard,
  cardPayload,
  addedCard,
  removedCard,
  errorCard,
  deletedAppCard,
  progressCard,
};