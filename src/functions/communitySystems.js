"use strict";

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType,
  PermissionsBitField, MessageFlags,
} = require("discord.js");
const { JsonDatabase } = require("wio.db");
const { geral, perms, produto } = require("./databases.js");
const { createPixCharge, monitorPixTransaction, isConfigured: isWyvPayConfigured } = require("./payments/wyvpay.js");
const { generateKeys } = require("./keySystem.js");
const { isAdminUser } = require("./adminAuth.js");

const ticketsDb = new JsonDatabase({ databasePath: "./databases/tickets.json" });
const giveawaysDb = new JsonDatabase({ databasePath: "./databases/giveaways.json" });
const giveawayTimers = new Map();
const paymentMonitors = new Map();

function emoji(name, fallback) {
  try { return require("./emojis.js").getEmoji(name) || fallback; } catch { return fallback; }
}
function isStaff(userId) {
  return isAdminUser(userId);
}
function getProduct(productId) { return produto.get(String(productId)) || null; }
function plans(product) {
  return {
    diario: { label: "Diário", days: 1, price: Number(product?.diario || 0) },
    mensal: { label: "Mensal", days: 30, price: Number(product?.mensal || 0) },
    trimensal: { label: "Trimensal", days: 90, price: Number(product?.trimensal || 0) },
    anual: { label: "Anual", days: 365, price: Number(product?.anual || 0) },
  };
}
function getPlan(productId, planKey) {
  const product = getProduct(productId);
  const plan = plans(product)[String(planKey || "mensal")];
  return product && plan ? { product, plan } : null;
}
function setDb(db, key, value) { db.set(key, value); return value; }
function getDb(db, key, fallback = null) { const value = db.get(key); return value === undefined ? fallback : value; }
function safeName(value) { return String(value || "ticket").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 70) || "ticket"; }

function ticketPanel() {
  return {
    embeds: [new EmbedBuilder()
      .setTitle(`${emoji("ticket", "🎫")} Atendimento e pagamentos`)
      .setDescription("Abra um ticket para falar com a equipe. A Staff poderá gerar o pagamento Pix diretamente dentro do ticket.")
      .setColor(0xFF0000)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("community_ticket_open").setLabel("Abrir ticket").setEmoji("🎫").setStyle(ButtonStyle.Primary),
    )],
  };
}

async function openTicket(interaction) {
  const existing = Object.values(ticketsDb.all?.() || {}).find?.((entry) => entry.data?.userId === interaction.user.id && entry.data?.status === "open");
  if (existing) return interaction.reply({ content: "Você já possui um ticket aberto.", flags: MessageFlags.Ephemeral });

  const categoryId = geral.get("ticket_category_id") || null;
  const staffRoleId = geral.get("cargo_staff") || null;
  const overwrites = [
    { id: interaction.guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
    { id: interaction.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] },
    { id: interaction.client.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ManageChannels] },
  ];
  if (staffRoleId) overwrites.push({ id: staffRoleId, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.ReadMessageHistory] });

  const channel = await interaction.guild.channels.create({
    name: `ticket-${safeName(interaction.user.username)}`,
    type: ChannelType.GuildText,
    parent: categoryId || undefined,
    permissionOverwrites: overwrites,
  });
  setDb(ticketsDb, channel.id, { channelId: channel.id, userId: interaction.user.id, status: "open", createdAt: new Date().toISOString() });
  await channel.send({
    content: `<@${interaction.user.id}>`,
    embeds: [new EmbedBuilder().setTitle("Ticket aberto").setDescription("Aguarde a Staff. Use o botão abaixo para fechar o ticket.").setColor(0xFF0000)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`community_ticket_payment:${channel.id}`).setLabel("Gerar pagamento").setEmoji("💳").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`community_ticket_close:${channel.id}`).setLabel("Fechar ticket").setEmoji("🔒").setStyle(ButtonStyle.Danger),
    )],
  });
  return interaction.reply({ content: `Ticket criado: ${channel}`, flags: MessageFlags.Ephemeral });
}

async function showPaymentModal(interaction, channelId) {
  if (!isStaff(interaction.user.id)) return interaction.reply({ content: "Apenas a Staff pode gerar pagamentos.", flags: MessageFlags.Ephemeral });
  const modal = new ModalBuilder().setCustomId(`community_payment_modal:${channelId}`).setTitle("Gerar pagamento Pix");
  const fields = [
    ["productId", "ID/nome do produto", "Ex.: Bot de Tickets", true, TextInputStyle.Short],
    ["planKey", "Plano", "diario, mensal, trimensal ou anual", true, TextInputStyle.Short],
    ["amount", "Valor do pagamento", "Deixe 0 para usar o valor cadastrado", false, TextInputStyle.Short],
  ];
  for (const [id, label, placeholder, required, style] of fields) modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(placeholder).setRequired(required).setStyle(style)));
  return interaction.showModal(modal);
}

async function createTicketPayment(interaction, channelId) {
  if (!isStaff(interaction.user.id)) return interaction.reply({ content: "Apenas a Staff pode gerar pagamentos.", flags: MessageFlags.Ephemeral });
  if (!isWyvPayConfigured()) return interaction.reply({ content: "A WyvPay não está configurada.", flags: MessageFlags.Ephemeral });
  const productId = interaction.fields.getTextInputValue("productId").trim();
  const planKey = interaction.fields.getTextInputValue("planKey").trim().toLowerCase();
  const selected = getPlan(productId, planKey);
  if (!selected) return interaction.reply({ content: "Produto ou plano inválido.", flags: MessageFlags.Ephemeral });
  const customAmount = Number(interaction.fields.getTextInputValue("amount") || 0);
  const amount = customAmount > 0 ? customAmount : selected.plan.price;
  if (!(amount > 0)) return interaction.reply({ content: "O produto não possui valor configurado para esse plano.", flags: MessageFlags.Ephemeral });
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const charge = await createPixCharge({ amount, payerName: interaction.user.username, externalReference: `TICKET-${channelId}-${Date.now()}` });
  const channel = await interaction.client.channels.fetch(channelId);
  const payment = {
    transactionId: charge.transactionId, channelId, productId, planKey,
    planLabel: selected.plan.label, days: selected.plan.days, amount, userId: getDb(ticketsDb, `${channelId}.userId`, interaction.user.id),
    status: "pending", createdAt: new Date().toISOString(),
  };
  setDb(ticketsDb, `${channelId}.payment`, payment);
  await channel.send({ embeds: [new EmbedBuilder().setTitle("Pagamento Pix gerado").setDescription(`Valor: **R$ ${amount.toFixed(2)}**\n\nPix copia e cola:\n\`${charge.copyPaste || "indisponível"}\`\n\nApós o pagamento, a entrega será automática.`).setColor(0x00AE86)] });
  await interaction.editReply({ content: "Pagamento gerado dentro do ticket." });
  const cancel = monitorPixTransaction(charge.transactionId, {
    onPaid: async () => {
      const keys = generateKeys({ productId, productName: selected.product.titulo || productId, planKey, planLabel: selected.plan.label, durationDays: selected.plan.days, quantity: 1, createdBy: interaction.user.id });
      const key = keys[0]?.key;
      setDb(ticketsDb, `${channelId}.payment.status`, "paid");
      const ticketChannel = await interaction.client.channels.fetch(channelId).catch(() => null);
      if (ticketChannel) await ticketChannel.send(`✅ Pagamento confirmado. Key do plano **${selected.plan.label}**: ||${key}||`);
      const user = await interaction.client.users.fetch(payment.userId).catch(() => null);
      if (user) await user.send(`✅ Seu pagamento foi confirmado. Sua key do plano ${selected.plan.label}: ${key}`).catch(() => {});
      paymentMonitors.delete(channelId);
    },
    onExpired: async () => { setDb(ticketsDb, `${channelId}.payment.status`, "expired"); paymentMonitors.delete(channelId); },
  });
  paymentMonitors.set(channelId, cancel);
}

async function closeTicket(interaction, channelId) {
  const record = getDb(ticketsDb, channelId);
  if (!record || (record.userId !== interaction.user.id && !isStaff(interaction.user.id))) return interaction.reply({ content: "Você não pode fechar este ticket.", flags: MessageFlags.Ephemeral });
  if (paymentMonitors.has(channelId)) paymentMonitors.get(channelId)();
  setDb(ticketsDb, `${channelId}.status`, "closed");
  await interaction.reply({ content: "Ticket encerrado.", flags: MessageFlags.Ephemeral });
  setTimeout(() => interaction.channel?.delete().catch(() => {}), 1500);
}

function giveawayPanel(id) {
  return { components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`community_giveaway_join:${id}`).setLabel("Participar").setEmoji("🎉").setStyle(ButtonStyle.Success))] };
}
async function createGiveaway({ client, channelId, productId, planKey = "mensal", intervalMinutes = 60, durationMinutes = 1440, createdBy }) {
  const selected = getPlan(productId, planKey);
  if (!selected) throw new Error("Produto ou plano inválido.");
  const id = `giveaway_${Date.now()}`;
  const record = { id, channelId, productId, planKey, planLabel: selected.plan.label, durationDays: selected.plan.days, intervalMinutes: Number(intervalMinutes), endsAt: Date.now() + Number(durationMinutes) * 60000, participants: [], createdBy, active: true, messageId: null };
  setDb(giveawaysDb, id, record);
  await publishGiveaway(client, record);
  scheduleGiveaway(client, id);
  return record;
}
async function publishGiveaway(client, record) {
  const channel = await client.channels.fetch(record.channelId).catch(() => null);
  if (!channel) return;
  if (record.messageId) await channel.messages.delete(record.messageId).catch(() => {});
  const message = await channel.send({ embeds: [new EmbedBuilder().setTitle("🎉 Sorteio").setDescription(`Produto: **${record.productId}**\nPlano: **${record.planLabel}**\nParticipantes: **${record.participants.length}**\n\nClique no botão para participar!`).setColor(0xFF0000)], ...giveawayPanel(record.id) });
  setDb(giveawaysDb, `${record.id}.messageId`, message.id);
}
function scheduleGiveaway(client, id) {
  if (giveawayTimers.has(id)) clearInterval(giveawayTimers.get(id));
  const tick = async () => {
    const record = getDb(giveawaysDb, id);
    if (!record || !record.active) return;
    if (Date.now() >= Number(record.endsAt)) return finishGiveaway(client, record);
    await publishGiveaway(client, record);
  };
  const timer = setInterval(tick, Math.max(1, Number(getDb(giveawaysDb, `${id}.intervalMinutes`, 60))) * 60000);
  giveawayTimers.set(id, timer);
}
async function finishGiveaway(client, record) {
  const timer = giveawayTimers.get(record.id); if (timer) clearInterval(timer); giveawayTimers.delete(record.id);
  const list = Array.isArray(record.participants) ? record.participants : [];
  const winnerId = list.length ? list[Math.floor(Math.random() * list.length)] : null;
  setDb(giveawaysDb, `${record.id}.active`, false);
  const channel = await client.channels.fetch(record.channelId).catch(() => null);
  if (!winnerId) return channel?.send("🎉 Sorteio encerrado sem participantes.");
  const key = generateKeys({ productId: record.productId, productName: record.productId, planKey: record.planKey, planLabel: record.planLabel, durationDays: record.durationDays, quantity: 1, createdBy: record.createdBy })[0]?.key;
  const user = await client.users.fetch(winnerId).catch(() => null);
  if (user) await user.send(`🎉 Você ganhou o sorteio! Sua key do plano ${record.planLabel}: ${key}`).catch(() => {});
  await channel?.send(`🎉 Parabéns <@${winnerId}>! O prêmio foi enviado por DM.`);
}
async function initGiveawayScheduler(client) {
  for (const entry of giveawaysDb.all?.() || []) if (entry.data?.active) scheduleGiveaway(client, entry.ID || entry.id);
}

async function handleCommunityInteraction(interaction) {
  const cid = interaction.customId || "";
  if (cid === "community_ticket_open") return openTicket(interaction).then(() => true);
  if (cid.startsWith("community_ticket_payment:")) return showPaymentModal(interaction, cid.split(":")[1]).then(() => true);
  if (cid.startsWith("community_payment_modal:") && interaction.isModalSubmit()) return createTicketPayment(interaction, cid.split(":")[1]).then(() => true);
  if (cid.startsWith("community_ticket_close:")) return closeTicket(interaction, cid.split(":")[1]).then(() => true);
  if (cid.startsWith("community_giveaway_join:")) {
    const id = cid.split(":")[1]; const record = getDb(giveawaysDb, id);
    if (!record?.active) { await interaction.reply({ content: "Este sorteio já terminou.", flags: MessageFlags.Ephemeral }); return true; }
    if (!record.participants.includes(interaction.user.id)) { record.participants.push(interaction.user.id); setDb(giveawaysDb, `${id}.participants`, record.participants); }
    await interaction.reply({ content: "Sua participação foi registrada.", flags: MessageFlags.Ephemeral }); return true;
  }
  return false;
}

module.exports = { ticketsDb, giveawaysDb, ticketPanel, createGiveaway, initGiveawayScheduler, handleCommunityInteraction, isStaff };
