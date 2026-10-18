"use strict";

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
  AttachmentBuilder,
} = require("discord.js");

const {
  geral,
  apps,
  expiracao,
  infoapps,
  produto,
} = require("../../../src/functions/databases.js");

// =========================
// CONFIG PIX MANUAL — lido do config.json
// =========================
const _config = require("../../../databases/config.json");
const { getEmoji } = require("../../../src/functions/emojis.js");
const renewalService = require("../../../src/functions/payments/renewals.js");
const { registrarVenda } = require("../../../src/functions/vendas.js");

const PIX_STATIC_KEY     = _config.pix_key          || process.env.PIX_KEY     || "";
const PIX_RECEIVER_NAME  = _config.pix_nome          || process.env.PIX_NOME    || "RECEBEDOR";
const PIX_RECEIVER_CITY  = _config.pix_cidade        || process.env.PIX_CIDADE  || "SAO PAULO";
// Pix copia e cola configurado no config.json (campo "pix_copia_e_cola")
// Se preenchido, será enviado diretamente sem gerar payload dinâmico
const PIX_COPIA_E_COLA   = (_config.pix_copia_e_cola || "").trim();
// URL de QR Code estático (opcional). Se vazia, gera dinamicamente.
const PIX_QRCODE_URL     = (_config.pix_qrcode_url   || "").trim();

// cache temporário dos pix gerados
const paymentsCache = new Map();

function safeGet(db, key, fallback = null) {
  try {
    const value = db.get(key);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function safeSet(db, key, value) {
  try {
    db.set(key, value);
    return true;
  } catch {
    return false;
  }
}

function inferPlanType(appId) {
  const raw = String(
    safeGet(expiracao, `${appId}.planType`, "") ||
      safeGet(infoapps, `${appId}.planType`, "") ||
      safeGet(infoapps, `${appId}.plano`, "") ||
      safeGet(infoapps, `${appId}.plan`, "") ||
      safeGet(infoapps, `${appId}.tipoPlano`, "") ||
      safeGet(infoapps, `${appId}.tipo`, "")
  )
    .trim()
    .toLowerCase();

  if (raw.includes("free") || raw.includes("gratis") || raw.includes("grátis")) return "free";
  if (raw.includes("diar")) return "diario";
  if (raw.includes("anual")) return "anual";
  if (raw.includes("trimes") || raw.includes("trimen")) return "trimestral";
  return "mensal";
}

function getRenewPlanForApp(appId) {
  const current = inferPlanType(appId);

  if (current === "free") return { planType: "mensal", days: 30, label: "Mensal" };
  if (current === "diario") return { planType: "diario", days: 1, label: "Diário" };
  if (current === "trimestral") return { planType: "trimestral", days: 90, label: "Trimestral" };
  if (current === "anual") return { planType: "anual", days: 365, label: "Anual" };

  return { planType: "mensal", days: 30, label: "Mensal" };
}

// Nome do campo salvo em produtos.json para cada tipo de plano
// (o produto usa "trimensal", enquanto internamente chamamos de "trimestral")
const PRODUCT_FIELD_BY_PLAN = {
  diario: "diario",
  mensal: "mensal",
  trimestral: "trimensal",
  anual: "anual",
};

function getFallbackPlanPrice(planType) {
  const prices = {
    diario: Number(geral.get("preco_renovacao_diario") || 1),
    mensal: Number(geral.get("preco_renovacao_mensal") || 6),
    trimestral: Number(geral.get("preco_renovacao_trimestral") || 15),
    anual: Number(geral.get("preco_renovacao_anual") || 55),
  };

  return prices[planType] ?? prices.mensal;
}

// Busca o valor real do plano contratado, lendo o preço configurado no
// produto que o cliente comprou (databases/produtos.json). Isso garante que
// a renovação cobre o mesmo valor do plano (mensal/trimestral/anual etc.),
// em vez de um valor fixo único. Só usa o preço genérico de config.json
// como último recurso, caso o produto de origem não seja encontrado.
function getPlanPrice(planType, appId) {
  const idProduto = safeGet(infoapps, `${appId}.idproduto`, "");
  const field = PRODUCT_FIELD_BY_PLAN[planType] || planType;

  if (idProduto) {
    const valorProduto = safeGet(produto, `${idProduto}.${field}`, null);
    if (valorProduto !== null && valorProduto !== undefined && Number(valorProduto) > 0) {
      return Number(valorProduto);
    }
  }

  return getFallbackPlanPrice(planType);
}

function getAppName(appId) {
  return (
    safeGet(infoapps, `${appId}.nome`) ||
    safeGet(infoapps, `${appId}.name`) ||
    safeGet(infoapps, `${appId}.appname`) ||
    "Aplicação"
  );
}

function getAppOwnerId(appId) {
  return (
    safeGet(infoapps, `${appId}.cliente`) ||
    safeGet(infoapps, `${appId}.owner`) ||
    safeGet(expiracao, `${appId}.cliente`) ||
    safeGet(expiracao, `${appId}.owner`) ||
    null
  );
}


function makeV2Message({ title, description, rows = [] }) {
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`))
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(description));

  for (const row of rows) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
    container.addActionRowComponents(row);
  }

  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  };
}

function buildStartRow(appId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`renew_pix_${appId}`)
      .setLabel("Ver Pix")
      .setEmoji(`${getEmoji("carteira") || "💼"}`)
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`renew_cancel_${appId}`)
      .setLabel("Cancelar")
      .setEmoji(`${getEmoji("negative") || "❌"}`)
      .setStyle(ButtonStyle.Secondary)
  );
}

function buildPixRow(cacheId, appId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`renew_qr_${cacheId}`)
      .setLabel("Ver QR Code")
      .setEmoji(`${getEmoji("carteira") || "💼"}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`renew_copy_${cacheId}`)
      .setLabel("Pix copia e cola")
      .setEmoji(`${getEmoji("pix") || "💠"}`)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`renew_cancel_${appId}`)
      .setLabel("Cancelar")
      .setEmoji(`${getEmoji("negative") || "❌"}`)
      .setStyle(ButtonStyle.Danger)
  );
}

// =========================
// QR CODE
// =========================
const { generateQrCodeBuffer } = require("../../../src/functions/qrcode.js");

async function generateQrPngBuffer(text) {
  return generateQrCodeBuffer(text);
}

async function getQrAttachment(copiaECola, { qrCodeUrl, qrCodeBase64 } = {}) {
  // Sempre gera nosso próprio QR (alta qualidade, sem logo/marca) a partir do
  // payload Pix. Nunca usa a imagem pronta da WyvPay (que vem com a marca/
  // logo dela) nem nenhuma outra fonte externa.
  const textoParaQr = copiaECola || PIX_COPIA_E_COLA || PIX_STATIC_KEY;
  const qrBuffer = await generateQrPngBuffer(textoParaQr);
  return new AttachmentBuilder(qrBuffer, { name: "qrcode.png" });
}

async function safeReplyOrUpdate(interaction, payload) {
  try {
    if (interaction.deferred || interaction.replied) {
      return await interaction.editReply(payload);
    }
    return await interaction.reply(payload);
  } catch {
    try {
      return await interaction.editReply(payload);
    } catch {}
  }
}

module.exports = {
  name: "interactionCreate",
  async execute(interaction) {
    if (!interaction?.isButton?.()) return;

    // Em DMs/partials alguns payloads podem chegar sem `interaction.user`
    // preenchido. Nunca acessamos `.id` sem validar primeiro.
    const user = interaction.user || interaction.member?.user || null;
    const userId = String(user?.id || interaction.member?.id || "");
    if (!userId) {
      console.warn("[RENEW_DM] Interação de renovação sem usuário resolvido; ignorada.");
      return;
    }

    const customId = String(interaction.customId || "");

    if (
      !customId.startsWith("renew_plan_") &&
      !customId.startsWith("renew_pix_") &&
      !customId.startsWith("renew_qr_") &&
      !customId.startsWith("renew_copy_") &&
      !customId.startsWith("renew_cancel_")
    ) {
      return;
    }

    try {
      // ── renew_plan_: exibe tela inicial de renovação ──────────────────
      if (customId.startsWith("renew_plan_")) {
        const appId = customId.replace("renew_plan_", "");

        if (!apps.has(appId)) {
          return await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} Essa aplicação não foi encontrada no sistema.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        const ownerId = getAppOwnerId(appId);
        if (String(ownerId) !== String(userId)) {
          return await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} Apenas o dono da aplicação pode renovar.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        const appName   = getAppName(appId);
        const renewPlan = getRenewPlanForApp(appId);
        const preco     = getPlanPrice(renewPlan.planType, appId);

        return await interaction.reply({
          ...makeV2Message({
            title: "Renovação da aplicação",
            description: [
              `Você escolheu renovar **${appName}**.`,
              "",
              `**Aplicação:** \`${appId}\``,
              `**Plano:** \`${renewPlan.label}\``,
              `**Valor:** R$ ${preco.toFixed(2)}`,
              "",
              "Assim que o pagamento for identificado, a renovação é aplicada automaticamente.",
            ].join("\n"),
            rows: [buildStartRow(appId)],
          }),
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }

      // ── renew_cancel_: cancela renovação ──────────────────────────────
      if (customId.startsWith("renew_cancel_")) {
        const appId = customId.replace("renew_cancel_", "");

        for (const [key, value] of paymentsCache.entries()) {
          if (value?.appId === appId && value?.userId === userId) {
            value?.cancelMonitor?.();
            paymentsCache.delete(key);
          }
        }

        return await safeReplyOrUpdate(interaction, {
          content: `${getEmoji("wrong") || "❌"} Tela de renovação fechada. Se você já pagou a cobrança, a confirmação continuará sendo acompanhada.`,
          components: [],
        });
      }

      // ── renew_pix_: exibe dados do Pix configurado no config.json ─────
      if (customId.startsWith("renew_pix_")) {
        const appId = customId.replace("renew_pix_", "");

        if (!apps.has(appId)) {
          return await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} Aplicação inválida.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        const ownerId = getAppOwnerId(appId);
        if (String(ownerId) !== String(userId)) {
          return await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} Apenas o dono da aplicação pode gerar o pagamento.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        await interaction.deferUpdate().catch(() => {});

        const appName   = getAppName(appId);
        const renewPlan = getRenewPlanForApp(appId);
        const preco     = getPlanPrice(renewPlan.planType, appId);

        const payment = await renewalService.getService().create({
          appId, appName, userId: userId,
          payerName: user?.username || interaction.member?.displayName || "Cliente",
          amount: preco, days: renewPlan.days, planType: renewPlan.planType,
          planLabel: renewPlan.label, feeToCustomer: geral.get("renewal_magnus_fee_to_customer") === true,
        });
        const cacheId = payment.key;
        const expiraEmUnix = payment.expiresAt;
        paymentsCache.set(cacheId, payment);

        return await interaction.editReply({
          ...makeV2Message({
            title: "Dados para pagamento Pix",
            description: [
              `Use os botões abaixo para pagar a renovação de **${appName}**.`,
              "",
              `**Aplicação:** \`${appId}\``,
              `**Plano:** \`${renewPlan.label}\``,
              `**Valor:** R$ ${preco.toFixed(2)}`,
              `**Expira em:** <t:${expiraEmUnix}:f> (<t:${expiraEmUnix}:R>)`,
              "",
              "**Assim que o pagamento for identificado, sua renovação é aplicada automaticamente. Você não precisa fazer mais nada.**",
            ].join("\n"),
            rows: [buildPixRow(cacheId, appId)],
          }),
        });
      }



      // ── renew_qr_: envia o QR Code configurado no config.json ─────────
      if (customId.startsWith("renew_qr_")) {
        const cacheId = customId.replace("renew_qr_", "");
        const saved   = renewalService.getService().get(cacheId) || paymentsCache.get(cacheId);

        if (!saved || saved.status !== "pending" || String(saved.userId) !== String(userId)) {
          return await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} QR Code inválido ou expirado.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        if (saved.expiresAt && Math.floor(Date.now() / 1000) > saved.expiresAt) {
          paymentsCache.delete(cacheId);
          return await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} Esse Pix expirou. Gere outro.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        // Usa QR Code real da WyvPay (quando disponível) ou gera a partir do copia e cola
        const qrAttachment = await getQrAttachment(saved.copyPaste, {
          qrCodeUrl: saved.qrCodeUrl,
          qrCodeBase64: saved.qrCodeBase64,
        });

        return await interaction.reply({
          files: [qrAttachment],
          content: [
            "**QR Code do pagamento:**",
            `**Valor:** R$ ${Number(saved.amount || 0).toFixed(2)}`,
            "",
            "Assim que o pagamento for identificado, a renovação é aplicada automaticamente.",
          ].join("\n"),
          flags: MessageFlags.Ephemeral,
        });
      }

      // ── renew_copy_: envia o Pix copia e cola configurado no config.json
      if (customId.startsWith("renew_copy_")) {
        const cacheId = customId.replace("renew_copy_", "");
        const saved   = renewalService.getService().get(cacheId) || paymentsCache.get(cacheId);

        if (!saved || saved.status !== "pending" || String(saved.userId) !== String(userId)) {
          return await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} Código Pix inválido ou expirado.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        if (saved.expiresAt && Math.floor(Date.now() / 1000) > saved.expiresAt) {
          paymentsCache.delete(cacheId);
          return await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} Esse Pix expirou. Gere outro.`,
            flags: MessageFlags.Ephemeral,
          });
        }

        // Envia o copia e cola real da cobrança (dinâmico da WyvPay quando
        // disponível; senão o configurado no config.json)
        const copiaECola = saved.copyPaste || PIX_COPIA_E_COLA || PIX_STATIC_KEY;

        return await interaction.reply({
          content: [
            `${copiaECola}`,
            "",
          ].join("\n"),
          flags: MessageFlags.Ephemeral,
        });
      }

    } catch (err) {
      console.error("[RENEW_DM] Erro geral:", err);

      try {
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({
            content: `${getEmoji("wrong") || "❌"} Erro interno: ${err.message}`,
            flags: MessageFlags.Ephemeral,
          });
        } else {
          await interaction.editReply({
            content: `${getEmoji("wrong") || "❌"} Erro interno: ${err.message}`,
            components: [],
          }).catch(() => {});
        }
      } catch {}
    }
  },
};