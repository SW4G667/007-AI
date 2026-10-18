// src/commands/renovar.js
const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  AttachmentBuilder,
} = require("discord.js");

const {
  geral,
  apps,
  appsuser,
  expiracao,
  infoapps,
  produto,
} = require("../../src/functions/databases.js");

const _config = require("../../databases/config.json");
const { getEmoji } = require("../../src/functions/emojis.js");
const wyvpay = require("../../src/functions/payments/wyvpay.js");
const { registrarVenda } = require("../../src/functions/vendas.js");
const { CAMPOSCLOUD_API_BASE, getCamposCloudToken, requestLegacyResult } = require("../../src/functions/camposcloud.js");

// ── CamposCloud helpers ──────────────────────────────────────────────
async function camposcloudRequest(url, options = {}) {
  const token = String(
    getCamposCloudToken() ||
    geral.get("camposcloud_token") ||
    geral.get("camposcloud_api_key") ||
    geral.get("apikey") ||
    process.env.CAMPOSCLOUD_API_KEY ||
    ""
  ).trim();

  console.log("[CAMPOSCLOUD] token presente:", !!token, "| tamanho:", token.length);
  if (!token) {
    console.error("[CAMPOSCLOUD] Token não encontrado.");
    return null;
  }

  const result = await requestLegacyResult(url, {
    ...options,
    token,
  });
  if (!result.ok) {
    console.error("[CAMPOSCLOUD] resposta HTTP:", result.status, result.body?.message || result.body?.error);
    return null;
  }
  return result.body;
}

// Busca todas as apps do usuário na CamposCloud e registra no banco local automaticamente
async function syncUserAppsFromCamposCloud(userId) {
  try {
    const data = await camposcloudRequest(`${CAMPOSCLOUD_API_BASE}/v1/apps`, { method: "GET" });

    // A API pode retornar array direto ou { apps: [] } ou { data: [] }
    const lista = Array.isArray(data) ? data
      : Array.isArray(data?.apps) ? data.apps
      : Array.isArray(data?.data) ? data.data
      : [];

    console.log("[SYNC] Total apps da CamposCloud:", lista.length);
    if (lista.length > 0) console.log("[SYNC] Exemplo de app:", JSON.stringify(lista[0]));

    if (!lista.length) return;

    for (const app of lista) {
      const appId     = String(app?.id || app?.app_id || "").trim();
      const ownerId   = String(app?.owner_id || app?.user_id || app?.cliente || "").trim();
      const nomeApp   = String(app?.name || app?.display_name || app?.nome || "Sem nome").trim();

      if (!appId) continue;

      // Registra no banco se ainda não existir
      if (!apps.has(appId)) {
        apps.set(appId, appId);
      }

      // Vincula ao dono da app (pelo campo da API) E ao usuário que chamou o comando
      for (const uid of [...new Set([ownerId, userId].filter(Boolean))]) {
        let userApps = appsuser.get(uid) || [];
        if (!Array.isArray(userApps)) {
          try { userApps = JSON.parse(userApps); } catch { userApps = []; }
          if (!Array.isArray(userApps)) userApps = [];
        }
        if (!userApps.includes(appId)) {
          userApps.push(appId);
          appsuser.set(uid, userApps);
        }
      }

      // Salva info básica se ainda não tiver nome
      if (!infoapps.get(`${appId}.nome`)) {
        infoapps.set(`${appId}.nome`, nomeApp);
        infoapps.set(`${appId}.id`,   appId);
        if (ownerId) {
          infoapps.set(`${appId}.owner`,   ownerId);
          infoapps.set(`${appId}.cliente`, ownerId);
        }
      }

      // Salva expiração se a API retornar
      const expTs = app?.expires_at || app?.expiracao || app?.expiry || null;
      if (expTs && !expiracao.get(`${appId}.expiracao`)) {
        const unix = typeof expTs === "number" ? expTs : Math.floor(new Date(expTs).getTime() / 1000);
        if (unix > 0) {
          expiracao.set(`${appId}.expiracao`, unix);
          const dt = new Date(unix * 1000);
          expiracao.set(`${appId}.dias`,
            `${String(dt.getDate()).padStart(2,"0")}/${String(dt.getMonth()+1).padStart(2,"0")}/${dt.getFullYear()}`
          );
        }
      }
    }
  } catch (err) {
    console.error("[syncUserAppsFromCamposCloud]", err);
  }
}
// ───────────────────────────────────────────────────────────────────

// ── Descobre qual plano o cliente realmente contratou ──────────────
// (mesma lógica usada em renew-dm.js / expiracao.event.js)
function safeGet(db, key, fallback = null) {
  try {
    const value = db.get(key);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function inferPlanType(appid) {
  const raw = String(
    safeGet(expiracao, `${appid}.planType`, "") ||
      safeGet(infoapps, `${appid}.planType`, "") ||
      safeGet(infoapps, `${appid}.plano`, "") ||
      safeGet(infoapps, `${appid}.plan`, "") ||
      safeGet(infoapps, `${appid}.tipoPlano`, "") ||
      safeGet(infoapps, `${appid}.tipo`, "")
  )
    .trim()
    .toLowerCase();

  if (raw.includes("free") || raw.includes("gratis") || raw.includes("grátis")) return "free";
  if (raw.includes("diar")) return "diario";
  if (raw.includes("anual")) return "anual";
  if (raw.includes("trimes") || raw.includes("trimen")) return "trimestral";
  return "mensal";
}

function getRenewPlanForApp(appid) {
  const current = inferPlanType(appid);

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
// produto que o cliente comprou (databases/produtos.json), em vez de um
// valor fixo único para todas as renovações.
function getPrecoRenovacao(appid, planType) {
  const idProduto = safeGet(infoapps, `${appid}.idproduto`, "");
  const field = PRODUCT_FIELD_BY_PLAN[planType] || planType;

  if (idProduto) {
    const valorProduto = safeGet(produto, `${idProduto}.${field}`, null);
    if (valorProduto !== null && valorProduto !== undefined && Number(valorProduto) > 0) {
      return Number(valorProduto);
    }
  }

  return getFallbackPlanPrice(planType);
}

// ── Aplica a renovação automaticamente (sem aprovação manual) ──────
// Estende a expiração da aplicação em `days` dias a partir de agora
// (ou da expiração atual, se ainda não tiver vencido).
function aplicarRenovacaoAutomatica(appid, days = 30, planType = "mensal") {
  const nowUnix = Math.floor(Date.now() / 1000);
  const currentExpire = Number(expiracao.get(`${appid}.expiracao`) || 0);

  const baseUnix = currentExpire > nowUnix ? currentExpire : nowUnix;
  const newExpireUnix = baseUnix + days * 24 * 60 * 60;

  expiracao.set(`${appid}.expiracao`, newExpireUnix);
  expiracao.set(`${appid}.planType`, planType);
  expiracao.set(`${appid}.status`, "active");
  expiracao.set(`${appid}.recoverable`, false);
  expiracao.set(`${appid}.graceUntil`, null);
  expiracao.set(`${appid}.recoveryUntil`, null);
  expiracao.set(`${appid}.expiredProcessedAt`, null);
  expiracao.set(`${appid}.deletedSuccessfully`, false);
  expiracao.set(`${appid}.backupCreated`, false);
  expiracao.set(`${appid}.backupFileName`, null);
  expiracao.set(`${appid}.backupFilePath`, null);
  expiracao.set(`${appid}.backupAt`, null);

  expiracao.set(`${appid}.warn_1d`, false);
  expiracao.set(`${appid}.warn_12h`, false);
  expiracao.set(`${appid}.warn_10h`, false);
  expiracao.set(`${appid}.warn_5h`, false);
  expiracao.set(`${appid}.warn_2h`, false);
  expiracao.set(`${appid}.warn_15m`, false);
  expiracao.set(`${appid}.warn_5m`, false);
  expiracao.set(`${appid}.warn_1m`, false);

  const date = new Date(newExpireUnix * 1000);
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yyyy = date.getFullYear();
  expiracao.set(`${appid}.dias`, `${dd}/${mm}/${yyyy}`);
  infoapps.set(`${appid}.planType`, planType);

  return newExpireUnix;
}

// 🔧 Chave Pix e QR code lidos do config.json
const PIX_STATIC_KEY    = _config.pix_key           || process.env.PIX_KEY    || "";
const PIX_RECEIVER_NAME = _config.pix_nome          || process.env.PIX_NOME   || "RECEBEDOR";
const PIX_RECEIVER_CITY = _config.pix_cidade        || process.env.PIX_CIDADE || "SAO PAULO";
// Pix copia e cola configurado no config.json — enviado diretamente sem gerar payload dinâmico
const PIX_COPIA_E_COLA  = (_config.pix_copia_e_cola || "").trim();
// URL do QR code estático (opcional). Se vazia, gera a partir do copia e cola
const PIX_QRCODE_URL    = (_config.pix_qrcode_url   || "").trim();

// guarda transações temporariamente em memória
const paymentsCache = new Map();

function pixField(id, value) {
  const v = String(value || "");
  return `${String(id)}${String(v.length).padStart(2, "0")}${v}`;
}

function crc16ccitt(payload) {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function buildPixPayload({ key, amount, description = "Pagamento", txid = "PEDIDO" }) {
  const merchantName = String(PIX_RECEIVER_NAME || "RECEBEDOR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .slice(0, 25);

  const merchantCity = String(PIX_RECEIVER_CITY || "SAO PAULO")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .slice(0, 15);

  const cleanTxid = String(txid || "PEDIDO")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 25) || "PEDIDO";

  const gui = pixField("00", "br.gov.bcb.pix");
  const keyField = pixField("01", String(key || "").trim());
  const desc = String(description || "").trim().slice(0, 72);

  const merchantAccountInfo = desc
    ? pixField("26", gui + keyField + pixField("02", desc))
    : pixField("26", gui + keyField);

  const amountField = Number(amount || 0) > 0
    ? pixField("54", Number(amount || 0).toFixed(2))
    : "";

  const additionalData = pixField("62", pixField("05", cleanTxid));

  const payloadSemCRC =
    pixField("00", "01") +
    pixField("01", "12") +
    merchantAccountInfo +
    pixField("52", "0000") +
    pixField("53", "986") +
    amountField +
    pixField("58", "BR") +
    pixField("59", merchantName) +
    pixField("60", merchantCity) +
    additionalData +
    "6304";

  const crc = crc16ccitt(payloadSemCRC);
  return payloadSemCRC + crc;
}

// 🔄 Gera QR Code dinâmico a partir do payload Pix (alta qualidade, sem logo)
const { generateQrCodeBuffer } = require("../../src/functions/qrcode.js");

async function generateQrPngBuffer(text) {
  return generateQrCodeBuffer(text);
}

function getManualPixData({ amount, appid, userId, description }) {
  const txid = `REN${Date.now()}${String(userId).slice(-4)}`.slice(0, 25);
  const payload = buildPixPayload({
    key: PIX_STATIC_KEY,
    amount: Number(amount || 0),
    description: String(description || `Renovação ${appid}`).slice(0, 30),
    txid,
  });

  return {
    txid,
    copiaECola: payload,
    key: PIX_STATIC_KEY,
    amount: Number(amount || 0),
  };
}

function add30DaysToApp(appid) {
  const nowUnix = Math.floor(Date.now() / 1000);
  const currentExpire = Number(expiracao.get(`${appid}.expiracao`) || 0);

  const baseUnix = currentExpire > nowUnix ? currentExpire : nowUnix;
  const newExpireUnix = baseUnix + 30 * 24 * 60 * 60;

  expiracao.set(`${appid}.expiracao`, newExpireUnix);
  expiracao.set(`${appid}.avisado1d`, false);
  expiracao.set(`${appid}.avisado10h`, false);
  expiracao.set(`${appid}.avisado5h`, false);

  const dt = new Date(newExpireUnix * 1000);
  const dd = String(dt.getDate()).padStart(2, "0");
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const yyyy = dt.getFullYear();
  expiracao.set(`${appid}.dias`, `${dd}/${mm}/${yyyy}`);

  return newExpireUnix;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("renovar")
    .setDescription("Renovar uma aplicação")
    .addStringOption((option) =>
      option
        .setName("appid")
        .setDescription("ID da aplicação")
        .setRequired(true)
        .setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    try {
      // Sincroniza apps da CamposCloud no banco local automaticamente
      await syncUserAppsFromCamposCloud(interaction.user.id);

      let userApps = appsuser.get(interaction.user.id) || [];
      console.log("[AUTOCOMPLETE] userId:", interaction.user.id, "| userApps raw:", JSON.stringify(userApps));

      if (!Array.isArray(userApps)) {
        if (typeof userApps === "string") {
          try { userApps = JSON.parse(userApps); } catch { userApps = []; }
        } else if (typeof userApps === "object" && userApps !== null) {
          userApps = Object.values(userApps);
        } else {
          userApps = [];
        }
      }

      if (!userApps.length) {
        return await interaction.respond([
          { name: "Nenhuma aplicação encontrada", value: "no-apps" },
        ]);
      }

      const focused = interaction.options.getFocused().toLowerCase();

      const filtered = userApps
        .filter((id) => String(id).toLowerCase().includes(focused))
        .slice(0, 25)
        .map((id) => {
          const nome = infoapps.get(`${id}.nome`) || "Sem nome";
          const exp = Number(expiracao.get(`${id}.expiracao`) || 0);

          const dt = exp ? new Date(exp * 1000) : null;
          const formatada = dt
            ? `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}/${dt.getFullYear()}`
            : "Sem data";

          return {
            name: `${nome} - ${id} | Expira: ${formatada}`,
            value: id,
          };
        });

      await interaction.respond(
        filtered.length
          ? filtered
          : [{ name: "Nenhuma aplicação encontrada", value: "no-apps" }]
      );
    } catch (err) {
      console.error("Erro autocomplete renovar:", err);
      try {
        if (!interaction.responded) {
          await interaction.respond([
            { name: "❌ Erro ao carregar aplicações", value: "no-apps" },
          ]);
        }
      } catch {}
    }
  },

  async execute(interaction) {
    try {
      const appid = interaction.options.getString("appid");
      let userApps = appsuser.get(interaction.user.id) || [];

      if (!Array.isArray(userApps)) {
        if (typeof userApps === "string") {
          try { userApps = JSON.parse(userApps); } catch { userApps = []; }
        } else if (typeof userApps === "object" && userApps !== null) {
          userApps = Object.values(userApps);
        } else {
          userApps = [];
        }
      }

      if (!userApps.length) {
        return await interaction.reply({
          content: `${getEmoji("wrong") || "❌"} Você não possui aplicações cadastradas.`,
          flags: 64,
        });
      }

      if (appid === "no-apps" || !apps.has(appid) || !userApps.includes(appid)) {
        return await interaction.reply({
          content: `${getEmoji("wrong") || "❌"} Aplicação inválida ou não pertence a você.`,
          flags: 64,
        });
      }

      const nomeApp = infoapps.get(`${appid}.nome`) || "Renovação";
      if (inferPlanType(appid) === "free" && geral.get("trial_allow_renew") === false) {
        return await interaction.reply({
          content: `${getEmoji("wrong") || "❌"} A renovação de bots de teste está desativada no momento.`,
          flags: 64,
        });
      }
      const renewPlan = getRenewPlanForApp(appid);
      const preco = getPrecoRenovacao(appid, renewPlan.planType);

      const embed = new EmbedBuilder()
        .setTitle(`${getEmoji("reload") || "🔄"} Renovação de Aplicação`)
        .setDescription(
          [
            `${getEmoji("robot") || "🤖"} Você escolheu renovar o bot **${nomeApp}**`,
            "",
            `${getEmoji("correct") || "✅"} Assim que o pagamento for identificado, a renovação é aplicada automaticamente.`,
          ].join("\n")
        )
        .addFields(
          { name: `${getEmoji("cardbox") || "📦"} **Plano**`, value: `\`${renewPlan.label}\``, inline: true },
          { name: `${getEmoji("dollar") || "💰"} **Valor**`, value: `R$ ${preco.toFixed(2)}`, inline: true },
        )
        .setColor("#ffffff")
        .setFooter({ text: `${getEmoji("arrow") || "👇"} Escolha uma opção abaixo` });

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`renovar_pix_${appid}`)
          .setLabel("Pagar via Pix")
          .setEmoji(`${getEmoji("carteira") || "💼"}`)
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`renovar_cancelar_${appid}`)
          .setLabel("Cancelar")
          .setEmoji(`${getEmoji("negative") || "❌"}`)
          .setStyle(ButtonStyle.Secondary)
      );

      await interaction.reply({
        content: "Escolha a forma de pagamento.",
        embeds: [embed],
        components: [row],
        flags: 64,
      });

      const replyMsg = await interaction.fetchReply();

      const collector = replyMsg.createMessageComponentCollector({
        componentType: ComponentType.Button,
        time: 10 * 60 * 1000,
      });

      let finished = false;

      collector.on("collect", async (btn) => {
        try {
          if (btn.user.id !== interaction.user.id) {
            return await btn.reply({
              content: `${getEmoji("wrong") || "❌"} Apenas quem executou o comando pode usar esses botões.`,
              flags: 64,
            });
          }

          if (finished) {
            return await btn.reply({
              content: `${getEmoji("wrong") || "❌"} Essa renovação já foi finalizada.`,
              flags: 64,
            }).catch(() => {});
          }

          if (btn.customId === `renovar_cancelar_${appid}`) {
            finished = true;
            const savedForCancel = paymentsCache.get(replyMsg.id);
            savedForCancel?.cancelMonitor?.();
            paymentsCache.delete(replyMsg.id);
            collector.stop("cancelado");

            return await btn.update({
              content: `${getEmoji("wrong") || "❌"} Renovação cancelada.`,
              embeds: [],
              components: [],
            });
          }

          if (btn.customId === `renovar_pix_${appid}`) {
            await btn.deferUpdate().catch(() => {});

            const useWyvPay = wyvpay.isConfigured();
            let transactionId = `REN${Date.now()}`;
            let copiaECola = PIX_COPIA_E_COLA || PIX_STATIC_KEY;
            let qrCodeUrl = null;
            let qrCodeBase64 = null;
            let expiraEmUnix = Math.floor((Date.now() + 10 * 60 * 1000) / 1000);
            let cancelMonitor = null;
            let wyvpayOk = false;

            if (useWyvPay) {
              try {
                const charge = await wyvpay.createPixCharge({
                  amount: preco,
                  payerName: btn.user.username || "Cliente",
                  payerDocument: "00000000000",
                  externalReference: `RENOVACAO-${appid}`,
                });

                transactionId = charge.transactionId;
                copiaECola = charge.copyPaste || copiaECola;
                qrCodeUrl = charge.qrCodeUrl;
                qrCodeBase64 = charge.qrCodeBase64;
                if (charge.expiresAt) {
                  const parsed = Math.floor(new Date(charge.expiresAt).getTime() / 1000);
                  if (parsed > 0) expiraEmUnix = parsed;
                }
                wyvpayOk = true;

                // 🔄 Monitoramento automático: assim que a WyvPay confirmar o
                // pagamento, a renovação é aplicada sem precisar de aprovação manual.
                cancelMonitor = wyvpay.monitorPixTransaction(transactionId, {
                  onPaid: async () => {
                    if (finished) return;
                    finished = true;
                    collector.stop("pago");
                    paymentsCache.delete(replyMsg.id);

                    aplicarRenovacaoAutomatica(appid, renewPlan.days, renewPlan.planType);

                    registrarVenda({
                      tipo: "renovacao",
                      produtoId: appid,
                      produtoNome: nomeApp,
                      plano: renewPlan.label,
                      valor: preco,
                      buyerId: btn.user.id,
                      transactionId,
                      metodo: "wyvpay",
                    });

                    const paidEmbed = new EmbedBuilder()
                      .setTitle(`${getEmoji("correct") || "✅"} Renovação aprovada`)
                      .setDescription(
                        [
                          `${getEmoji("correct") || "✅"} Pagamento confirmado! Sua aplicação já foi renovada com sucesso.`,
                          "",
                          `${getEmoji("cardbox") || "📦"} **Aplicação:** \`${appid}\``,
                          `${getEmoji("dollar") || "💰"} **Valor pago:** R$ ${preco.toFixed(2)}`,
                        ].join("\n")
                      )
                      .setColor("#57F287");

                    await interaction.editReply({
                      content: null,
                      embeds: [paidEmbed],
                      components: [],
                    }).catch(() => {});
                  },
                  onExpired: async () => {
                    paymentsCache.delete(replyMsg.id);
                  },
                });
              } catch (err) {
                console.error("[RENOVAR] Erro ao criar cobrança WyvPay, usando Pix manual:", err.message);
                wyvpayOk = false;
              }
            }

            paymentsCache.set(replyMsg.id, {
              appid,
              userId: interaction.user.id,
              transactionId,
              copyPaste: copiaECola,
              qrCodeUrl,
              qrCodeBase64,
              expiresAt: expiraEmUnix,
              wyvpay: wyvpayOk,
              cancelMonitor,
            });

            const pixEmbed = new EmbedBuilder()
              .setTitle(`${getEmoji("pix") || "💸"} Pagamento Pix Gerado`)
              .setDescription(
                [
                  `${getEmoji("image") || "📱"} Use os botões abaixo para visualizar o QR Code ou copiar o código Pix.`,
                  "",
                  `${getEmoji("correct") || "✅"} Assim que o pagamento for identificado, sua renovação é aplicada automaticamente. Você não precisa fazer mais nada.`,
                ].join("\n")
              )
              .addFields(
                { name: `${getEmoji("cardbox") || "📦"} **Aplicação**`, value: `\`${appid}\``, inline: true },
                { name: `${getEmoji("dollar") || "💰"} **Valor**`, value: `R$ ${preco.toFixed(2)}`, inline: true },
                {
                  name: `${getEmoji("clock") || "⏳"} Expira em`,
                  value: `<t:${expiraEmUnix}:f> (<t:${expiraEmUnix}:R>)`,
                  inline: false,
                }
              )
              .setColor("#ffffff");

            const pixRow = new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`renovar_qr_${replyMsg.id}`)
                .setLabel("Ver QR Code")
                .setEmoji(`${getEmoji("carteira") || "💼"}`)
                .setStyle(ButtonStyle.Secondary),
              new ButtonBuilder()
                .setCustomId(`renovar_copia_${replyMsg.id}`)
                .setLabel("Pix copia e cola")
                .setEmoji(`${getEmoji("pix") || "💠"}`)
                .setStyle(ButtonStyle.Secondary),
              new ButtonBuilder()
                .setCustomId(`renovar_cancelar_${appid}`)
                .setLabel("Cancelar")
                .setEmoji(`${getEmoji("negative") || "❌"}`)
                .setStyle(ButtonStyle.Secondary)
            );

            return await interaction.editReply({
              content: null,
              embeds: [pixEmbed],
              components: [pixRow],
            });
          }

          if (btn.customId.startsWith("renovar_qr_")) {
            const messageId = btn.customId.replace("renovar_qr_", "");
            const saved = paymentsCache.get(messageId);

            if (!saved || saved.userId !== btn.user.id) {
              return await btn.reply({
                content: `${getEmoji("wrong") || "❌"} QR Code inválido ou expirado.`,
                flags: 64,
              });
            }

            if (saved.expiresAt && Math.floor(Date.now() / 1000) > saved.expiresAt) {
              paymentsCache.delete(messageId);
              return await btn.reply({
                content: `${getEmoji("wrong") || "❌"} Esse Pix expirou. Gere outro.`,
                flags: 64,
              });
            }

            // 🔄 Sempre gera nosso próprio QR (alta qualidade, sem logo/marca)
            // a partir do payload Pix. Nunca usa a imagem pronta da WyvPay
            // (que vem com a marca/logo dela) nem de nenhuma outra fonte externa.
            const textoParaQr = saved.copyPaste || PIX_COPIA_E_COLA || PIX_STATIC_KEY;
            let qrAttachment;
            if (textoParaQr) {
              const qrBuffer = await generateQrPngBuffer(textoParaQr);
              qrAttachment = new AttachmentBuilder(qrBuffer, { name: "qrcode.png" });
            }

            return await btn.reply({
              embeds: [
                new EmbedBuilder()
                  .setTitle(`${getEmoji("image") || "📱"} QR Code do Pagamento`)
                  .setDescription(
                    [
                      `${getEmoji("dollar") || "💰"} **Valor:** R$ ${preco.toFixed(2)}`,
                      "",
                      `${getEmoji("correct") || "✅"} Assim que o pagamento for identificado, a renovação é aplicada automaticamente.`,
                    ].join("\n")
                  )
                  .setImage("attachment://qrcode.png")
                  .setColor("#fcfcfc"),
              ],
              files: [qrAttachment],
              flags: 64,
            });
          }

          if (btn.customId.startsWith("renovar_copia_")) {
            const messageId = btn.customId.replace("renovar_copia_", "");
            const saved = paymentsCache.get(messageId);

            if (!saved || saved.userId !== btn.user.id) {
              return await btn.reply({
                content: `${getEmoji("wrong") || "❌"} Código Pix inválido ou expirado.`,
                flags: 64,
              });
            }

            if (saved.expiresAt && Math.floor(Date.now() / 1000) > saved.expiresAt) {
              paymentsCache.delete(messageId);
              return await btn.reply({
                content: `${getEmoji("wrong") || "❌"} Esse Pix expirou. Gere outro.`,
                flags: 64,
              });
            }

            // Envia o copia e cola real da cobrança (dinâmico da WyvPay quando
            // disponível; senão o configurado no config.json)
            const copiaECola = saved.copyPaste || PIX_COPIA_E_COLA || PIX_STATIC_KEY;
            return await btn.reply({
              content: [
                `${copiaECola}`,
                "",
              ].join("\n"),
              flags: 64,
            });
          }

        } catch (err) {
          console.error("Erro nos botões renovar:", err);
          try {
            if (!btn.replied && !btn.deferred) {
              await btn.reply({
                content: `${getEmoji("wrong") || "❌"} Erro interno: ${err.message}`,
                flags: 64,
              });
            }
          } catch {}
        }
      });

      collector.on("end", async (_, reason) => {
        if (!finished && reason === "time") {
          paymentsCache.delete(replyMsg.id);

          await interaction.editReply({
            content: "⏳ Tempo esgotado para concluir o pagamento.",
            embeds: [],
            components: [],
          }).catch(() => {});
        }
      });
    } catch (err) {
      console.error("Erro no comando renovar:", err);

      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({
          content: `${getEmoji("wrong") || "❌"} Erro ao executar o comando: ${err.message}`,
          flags: 64,
        }).catch(() => {});
      } else {
        await interaction.reply({
          content: `${getEmoji("wrong") || "❌"} Erro ao executar o comando: ${err.message}`,
          flags: 64,
        }).catch(() => {});
      }
    }
  },
};