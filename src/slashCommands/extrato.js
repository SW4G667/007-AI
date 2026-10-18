"use strict";

/**
 * /extrato — Mostra o extrato de vendas (total, hoje, semana, mês, por
 * produto) e permite sacar o saldo disponível direto pelo Discord.
 *
 * Substitui o antigo /sacar: o saque agora só é possível pelo botão deste
 * comando, e é limitado ao saldo disponível calculado a partir das vendas
 * registradas (ver src/functions/vendas.js) — não dá pra sacar mais do que
 * já entrou.
 *
 * Acesso: owner do bot OU usuários na lista de permissões (databases/Perms.json)
 * — mesma regra que o /sacar antigo usava.
 */

const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");

const { geral, perms } = require("../functions/databases.js");
const { getEmoji } = require("../functions/emojis.js");
const { isAdminUser } = require("../functions/adminAuth.js");
const wyvpay = require("../functions/payments/wyvpay.js");
const { getResumoVendas, getSaldoDisponivel, registrarSaque } = require("../functions/vendas.js");

function isAdmin(userId) {
  return isAdminUser(userId);
}

function brl(value) {
  return `R$ ${Number(value || 0).toFixed(2)}`;
}

function parseValorInput(raw) {
  const normalized = String(raw || "").trim().replace(/\./g, "").replace(",", ".");
  const n = Number(normalized);
  return Number.isFinite(n) ? n : NaN;
}

function buildExtratoEmbed(resumo) {
  const top = resumo.rankingProdutos.length
    ? resumo.rankingProdutos
        .map((p, i) => `**${i + 1}.** ${p.nome} — ${p.qtd}x — ${brl(p.total)}`)
        .join("\n")
    : "_Nenhuma venda registrada ainda._";

  return new EmbedBuilder()
    .setTitle(`${getEmoji("dollar") || "💰"} Extrato de Vendas`)
    .setColor("#57F287")
    .addFields(
      {
        name: `${getEmoji("cardbox") || "📦"} Geral`,
        value: [
          `**Vendas totais:** ${resumo.totalVendas}`,
          `**Faturamento total (lucro):** ${brl(resumo.totalFaturamento)}`,
          `**Compras novas:** ${resumo.comprasQtd} — ${brl(resumo.comprasFaturamento)}`,
          `**Renovações:** ${resumo.renovacoesQtd} — ${brl(resumo.renovacoesFaturamento)}`,
        ].join("\n"),
        inline: false,
      },
      {
        name: `${getEmoji("time") || "🕒"} Por período`,
        value: [
          `**Hoje:** ${resumo.hojeVendas} vendas — ${brl(resumo.hojeFaturamento)}`,
          `**Últimos 7 dias:** ${resumo.semanaVendas} vendas — ${brl(resumo.semanaFaturamento)}`,
          `**Este mês:** ${resumo.mesVendas} vendas — ${brl(resumo.mesFaturamento)}`,
        ].join("\n"),
        inline: false,
      },
      {
        name: `${getEmoji("cardbox") || "🏆"} Produtos mais vendidos`,
        value: top,
        inline: false,
      },
      {
        name: `${getEmoji("carteira") || "👛"} Saldo`,
        value: [
          `**Já sacado:** ${brl(resumo.totalSacado)}`,
          `**Disponível para saque:** ${brl(resumo.saldoDisponivel)}`,
        ].join("\n"),
        inline: false,
      }
    )
    .setFooter({
      text: "Saldo disponível = vendas registradas pelo bot menos saques já feitos (não é uma consulta ao vivo à WyvPay).",
    })
    .setTimestamp();
}

function buildActionRow(saldoDisponivel, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("extrato_sacar")
      .setLabel("Sacar saldo disponível")
      .setEmoji(`${getEmoji("carteira") || "💸"}`)
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled || !(saldoDisponivel > 0))
  );
}

const PIX_KEY_TYPE_CHOICES_LABEL = "CPF, CNPJ, EMAIL, TELEFONE ou EVP (chave aleatória)";

module.exports = {
  data: new SlashCommandBuilder()
    .setName("extrato")
    .setDescription("Mostra o extrato de vendas (total, hoje, mês) e permite sacar o saldo disponível."),

  async execute(interaction) {
    if (!isAdmin(interaction.user.id)) {
      return interaction.reply({
        content: `${getEmoji("wrong") || "❌"} Você não possui permissão para usar este comando.`,
        ephemeral: true,
      }).catch(() => {});
    }

    const resumo = getResumoVendas();

    await interaction.reply({
      embeds: [buildExtratoEmbed(resumo)],
      components: [buildActionRow(resumo.saldoDisponivel)],
      ephemeral: true,
    }).catch(() => {});

    let msg;
    try {
      msg = await interaction.fetchReply();
    } catch {
      return;
    }

    const collector = msg.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: 10 * 60 * 1000,
    });

    collector.on("collect", async (btn) => {
      try {
        if (btn.user.id !== interaction.user.id) {
          return await btn.reply({
            content: `${getEmoji("wrong") || "❌"} Apenas quem executou o comando pode usar este botão.`,
            flags: 64,
          }).catch(() => {});
        }

        if (!isAdmin(btn.user.id)) {
          return await btn.reply({
            content: `${getEmoji("wrong") || "❌"} Você não possui permissão para sacar.`,
            flags: 64,
          }).catch(() => {});
        }

        if (btn.customId !== "extrato_sacar") return;

        if (!wyvpay.isConfigured()) {
          return await btn.reply({
            content: [
              `${getEmoji("wrong") || "❌"} **WyvPay não configurada.**`,
              'Adicione `"wyvpay_secret_key"` em `databases/config.json`.',
            ].join("\n"),
            flags: 64,
          }).catch(() => {});
        }

        // Saldo recalculado na hora do clique (nunca usa o valor "congelado"
        // do embed, pra evitar sacar mais do que o disponível real caso
        // tenham entrado novas vendas ou saques desde que o /extrato abriu).
        const saldoAtual = getSaldoDisponivel();
        if (!(saldoAtual > 0)) {
          return await btn.reply({
            content: `${getEmoji("wrong") || "❌"} Não há saldo disponível para saque no momento.`,
            flags: 64,
          }).catch(() => {});
        }

        const modalCustomId = `extrato_sacar_modal_${btn.id}`;
        const modal = new ModalBuilder()
          .setCustomId(modalCustomId)
          .setTitle("Sacar saldo disponível");

        const valorInput = new TextInputBuilder()
          .setCustomId("valor")
          .setLabel(`Valor a sacar (disponível: ${brl(saldoAtual)})`)
          .setPlaceholder(saldoAtual.toFixed(2))
          .setValue(saldoAtual.toFixed(2))
          .setRequired(true)
          .setStyle(TextInputStyle.Short);

        const chaveInput = new TextInputBuilder()
          .setCustomId("chave")
          .setLabel("Chave PIX de destino")
          .setRequired(true)
          .setStyle(TextInputStyle.Short);

        const tipoInput = new TextInputBuilder()
          .setCustomId("tipo")
          .setLabel("Tipo da chave")
          .setPlaceholder(PIX_KEY_TYPE_CHOICES_LABEL)
          .setRequired(true)
          .setStyle(TextInputStyle.Short);

        modal.addComponents(
          new ActionRowBuilder().addComponents(valorInput),
          new ActionRowBuilder().addComponents(chaveInput),
          new ActionRowBuilder().addComponents(tipoInput)
        );

        await btn.showModal(modal);

        const modalSubmit = await btn
          .awaitModalSubmit({
            time: 5 * 60 * 1000,
            filter: (i) => i.customId === modalCustomId && i.user.id === btn.user.id,
          })
          .catch(() => null);

        if (!modalSubmit) return;

        await modalSubmit.deferReply({ ephemeral: true }).catch(() => {});

        const valor = parseValorInput(modalSubmit.fields.getTextInputValue("valor"));
        const chave = modalSubmit.fields.getTextInputValue("chave").trim();
        const tipo = modalSubmit.fields.getTextInputValue("tipo").trim();

        if (!(valor > 0)) {
          return await modalSubmit.editReply({
            content: `${getEmoji("wrong") || "❌"} Valor inválido.`,
          }).catch(() => {});
        }

        // Revalida o saldo de novo aqui (segunda checada, mais próxima da
        // requisição real de saque) — evita saque acima do disponível.
        const saldoNaHora = getSaldoDisponivel();
        if (valor > saldoNaHora) {
          return await modalSubmit.editReply({
            content: `${getEmoji("wrong") || "❌"} Valor maior que o saldo disponível (${brl(saldoNaHora)}).`,
          }).catch(() => {});
        }

        if (!chave || !tipo) {
          return await modalSubmit.editReply({
            content: `${getEmoji("wrong") || "❌"} Informe a chave PIX e o tipo dela.`,
          }).catch(() => {});
        }

        try {
          const tipoNormalizado = wyvpay.normalizePixKeyType(tipo);

          const result = await wyvpay.requestCashout({
            amount: valor,
            keypix: chave,
            tipoChave: tipoNormalizado,
          });

          registrarSaque({
            valor,
            chave,
            tipo: tipoNormalizado,
            adminId: btn.user.id,
            transactionId: result?.withdrawalId || result?.id || null,
            status: "ok",
          });

          const novoResumo = getResumoVendas();

          const confirmEmbed = new EmbedBuilder()
            .setTitle(`${getEmoji("correct") || "✅"} Saque solicitado`)
            .setColor("#57F287")
            .setDescription(
              [
                `**${getEmoji("dollar") || "💵"} Valor:** ${brl(valor)}`,
                `**Chave PIX:** \`${chave}\` (${tipoNormalizado})`,
                `**Favorecido informado à WyvPay:** ${wyvpay.DEFAULT_WITHDRAW_FAVORECIDO_NAME} / CPF ${wyvpay.DEFAULT_WITHDRAW_FAVORECIDO_CPF}`,
                `**Status:** \`${result?.status || "PROCESSING"}\``,
                result?.withdrawalId || result?.id ? `**ID do saque:** \`${result.withdrawalId || result.id}\`` : null,
                "",
                `**Novo saldo disponível:** ${brl(novoResumo.saldoDisponivel)}`,
              ]
                .filter(Boolean)
                .join("\n")
            )
            .setFooter({ text: "Saque debitado imediatamente do saldo interno; aprovação real depende da liquidação do adquirente." });

          await modalSubmit.editReply({ embeds: [confirmEmbed] }).catch(() => {});

          // Atualiza o painel do /extrato original com o novo saldo.
          await msg.edit({
            embeds: [buildExtratoEmbed(novoResumo)],
            components: [buildActionRow(novoResumo.saldoDisponivel)],
          }).catch(() => {});
        } catch (err) {
          console.error("[EXTRATO] Erro ao solicitar saque WyvPay:", err.message);
          await modalSubmit.editReply({
            content: `${getEmoji("wrong") || "❌"} **Erro ao solicitar saque:** ${err.message}`,
          }).catch(() => {});
        }
      } catch (err) {
        console.error("[EXTRATO] Erro no fluxo de saque:", err);
      }
    });

    collector.on("end", async () => {
      await msg.edit({ components: [buildActionRow(0, true)] }).catch(() => {});
    });
  },
};