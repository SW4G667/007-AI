"use strict";

// A confirmação manual fica num botão privado e a permissão é validada de
// novo no modal. O botão público do checkout nunca concede este acesso.
const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ModalBuilder,
  TextInputBuilder, ButtonStyle, TextInputStyle, MessageFlags,
} = require("discord.js");
const { geral, carrinhos, produto } = require("../functions/databases.js");
const { isAdminUser } = require("../functions/adminAuth.js");
const { getEmoji } = require("../functions/emojis.js");
const { getService } = require("../functions/payments/cartFinalization.js");

const draftReasons = new Map();
const DRAFT_TTL_MS = 10 * 60 * 1000;

function canApprove(interaction) {
  if (isAdminUser(interaction.user?.id)) return true;
  const roleId = String(geral.get("manual_approval_role_id") || process.env.MANUAL_APPROVAL_ROLE_ID || "").trim();
  if (!/^\d{15,22}$/.test(roleId)) return false;
  return Boolean(interaction.member?.roles?.cache?.has?.(roleId) || interaction.member?.roles?.includes?.(roleId));
}

function cartStatus(channelId) {
  const cart = carrinhos.get(channelId);
  if (!cart?.productId || !cart?.buyerId) return { ok: false, message: "Este tópico não possui um pedido válido." };
  if (cart.status !== "pending_manual") return { ok: false, message: `O pedido não está pendente de pagamento (status: ${cart.status || "desconhecido"}).` };
  if (Number(cart.paymentExpiresAt || 0) > 0 && Number(cart.paymentExpiresAt) < Date.now()) return { ok: false, message: "A cobrança deste pedido expirou. Gere uma nova cobrança." };
  return { ok: true, cart };
}

function pruneDrafts() {
  for (const [key, value] of draftReasons) if (Date.now() - value.at > DRAFT_TTL_MS) draftReasons.delete(key);
}

async function deny(interaction, message) {
  const payload = { content: `${getEmoji("wrong") || "❌"} ${message}`, flags: MessageFlags.Ephemeral };
  if (interaction.deferred || interaction.replied) return interaction.editReply({ content: payload.content });
  return interaction.reply(payload);
}

async function handleManualApprovalInteraction(interaction) {
  const cid = String(interaction.customId || "");
  if (!cid.startsWith("manualapprove:")) return false;
  const [, action, channelId] = cid.split(":");
  if (!/^[0-9]{15,22}$/.test(channelId || "") || interaction.channelId !== channelId) {
    await deny(interaction, "Este pedido não está disponível neste tópico.");
    return true;
  }
  if (!canApprove(interaction)) {
    await deny(interaction, "Somente o dono ou equipe autorizada pode confirmar manualmente.");
    return true;
  }
  const current = cartStatus(channelId);
  if (!current.ok) {
    await deny(interaction, current.message);
    return true;
  }
  if (action === "confirm" && interaction.isButton()) {
    pruneDrafts();
    const key = `${interaction.user.id}:${channelId}`;
    const defaultReason = draftReasons.get(key)?.reason || "";
    const modal = new ModalBuilder().setCustomId(`manualapprove:submit:${channelId}`).setTitle("Confirmar pedido manualmente");
    const reason = new TextInputBuilder().setCustomId("motivo").setLabel("Motivo da aprovação").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500).setPlaceholder("Explique por que este pedido será liberado sem pagamento");
    if (defaultReason) reason.setValue(defaultReason);
    modal.addComponents(new ActionRowBuilder().addComponents(reason));
    await interaction.showModal(modal);
    return true;
  }
  if (action !== "submit" || !interaction.isModalSubmit()) {
    await deny(interaction, "Ação de aprovação inválida.");
    return true;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const motivo = String(interaction.fields.getTextInputValue("motivo") || "").trim().slice(0, 500);
  if (!motivo) {
    await deny(interaction, "Informe o motivo da aprovação.");
    return true;
  }
  draftReasons.delete(`${interaction.user.id}:${channelId}`);
  const result = await getService().finalize({ cartId: channelId, method: "manual", actorId: interaction.user.id, reason: motivo }, interaction.client);
  if (!result.ok) {
    const text = result.reason === "expired" ? "A cobrança expirou." : result.reason === "not_pending" ? "Este pedido já foi alterado ou confirmado." : "Este pedido não pôde ser aprovado. Consulte os logs.";
    await deny(interaction, text);
    return true;
  }
  if (result.newlyApproved) {
    const compras = require("../events/interactionCreate/compras.js");
    const cart = carrinhos.get(channelId) || current.cart;
    const safeReason = motivo.replace(/@/g, "@\u200b");
    await compras.sendConfiguredLog(interaction.guild, "log_carrinho_id", compras.makePanel({
      title: "Aprovação manual de pedido",
      description: `Comprador: <@${cart.buyerId}>`,
      sections: [
        `**Produto:** ${produto.get(`${cart.productId}.titulo`) || cart.productId}\n**Plano:** ${cart.planLabel || cart.selectedPlan || "—"}\n**Valor:** R$ ${Number(cart.valor || 0).toFixed(2).replace(".", ",")}`,
        `**Aprovado por:** <@${interaction.user.id}>\n**Pedido:** \`${channelId}\`\n**Quando:** <t:${Math.floor(Number(cart.approvedAt || Date.now()) / 1000)}:f>\n**Origem:** manual, sem pagamento\n**Motivo:** ${safeReason}`,
      ],
    })).catch(error => console.error(`[APROVAÇÃO MANUAL ${channelId}] Falha ao enviar log:`, error));
  }
  await interaction.editReply({
    content: result.newlyApproved
      ? `${getEmoji("correct") || "✅"} Pedido aprovado manualmente e registrado. ${result.delivery?.ok ? "O cliente já pode enviar os dados da aplicação." : "O painel do pedido será atualizado automaticamente; consulte os logs se demorar."}`
      : "Este pedido já tinha sido aprovado; nenhuma nova entrega foi criada.",
  });
  return true;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("aprovar-carrinho")
    .setDescription("Abre a confirmação privada para liberar um pedido pendente sem pagamento.")
    .addStringOption(opt => opt.setName("motivo").setDescription("Motivo da liberação manual").setRequired(false)),
  canApprove,
  handleManualApprovalInteraction,
  async execute(interaction) {
    if (!canApprove(interaction)) return deny(interaction, "Somente o dono ou equipe autorizada pode confirmar manualmente.");
    const channelId = String(interaction.channelId || "");
    const current = cartStatus(channelId);
    if (!current.ok) return deny(interaction, current.message);
    pruneDrafts();
    draftReasons.set(`${interaction.user.id}:${channelId}`, { reason: String(interaction.options.getString("motivo") || "").trim().slice(0, 500), at: Date.now() });
    return interaction.reply({
      content: `**Confirmar manualmente** a compra de <@${current.cart.buyerId}>?\nProduto: **${produto.get(`${current.cart.productId}.titulo`) || current.cart.productId}** • Valor: **R$ ${Number(current.cart.valor || 0).toFixed(2).replace(".", ",")}**\n-# A liberação ficará marcada como manual, sem pagamento recebido e sem entrada no faturamento.`,
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`manualapprove:confirm:${channelId}`).setLabel("Confirmar manualmente").setStyle(ButtonStyle.Danger))],
      flags: MessageFlags.Ephemeral,
    });
  },
};
