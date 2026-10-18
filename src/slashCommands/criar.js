const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,

  // Components V2
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} = require("discord.js");

const { produto, perms } = require("../../src/functions/databases.js");
const { getEmoji } = require("../functions/emojis.js");
const fs = require("fs");
const { downloadAndValidateZip } = require("../functions/zipUtils.js");
const { sourceZipPath } = require("../functions/canonicalSources.js");

// ================== HELPERS V2 ==================
function makeContainer({ title, description, sections = [], rows = [], footer = null }) {
  const container = new ContainerBuilder();

  if (title) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ${title}`)
    );
  }

  if (description) {
    if (title) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(description)
    );
  }

  for (const section of sections) {
    if (!section) continue;

    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(section)
    );
  }

  for (const row of rows) {
    if (!row) continue;

    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );

    container.addActionRowComponents(row);
  }

  if (footer) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(footer)
    );
  }

  return container;
}

function makePanel({
  title,
  description,
  sections = [],
  rows = [],
  footer = null,
  ephemeral = false,
}) {
  return {
    components: [
      makeContainer({
        title,
        description,
        sections,
        rows,
        footer,
      }),
    ],
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
  };
}

function brl(value) {
  return `R$ ${Number(value || 0).toFixed(2)}`;
}

function buildProductSections({ id, main, zipName }) {
  const data = produto.get(id) || {};

  return [
    [
      `Olá <@USER_ID>, gostariamos de informar que o produto (BOT) de **${id}** foi criado.`,
      ``,
      `Utilize os botões abaixo para definir os valores do plano.`,
    ].join("\n"),

    [
      `**Produto**`,
      `**ID:** ${id}`,
      `**Arquivo principal:** ${main}`,
      `**ZIP:** ${zipName}`,
    ].join("\n"),

    [
      `**💸 Valores atuais**`,
      `**Diário:** ${brl(data.diario)}`,
      `**Mensal:** ${brl(data.mensal)}`,
      `**Trimensal:** ${brl(data.trimensal)}`,
      `**Anual:** ${brl(data.anual)}`,
    ].join("\n"),
  ];
}

function buildButtonsRow(id, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`preco_diario_${id}`)
      .setLabel("Definir Diário")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`preco_mensal_${id}`)
      .setLabel("Definir Mensal")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`preco_trimensal_${id}`)
      .setLabel("Definir Trimensal")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`preco_anual_${id}`)
      .setLabel("Definir Anual")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled)
  );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("criar-app")
    .setDescription("Crie uma aplicação para venda")
    .addStringOption((option) =>
      option
        .setName("id")
        .setDescription("Qual será o ID da aplicação?")
        .setRequired(true)
    )
    .addStringOption((option) =>
      option
        .setName("arquivo-principal")
        .setDescription("Qual o arquivo principal?")
        .setRequired(true)
    ),

  async execute(interaction, client) {
    if (!perms.has(interaction.user.id)) {
      await interaction.reply(
        makePanel({
          title: "Sem permissões",
          description: `Você não tem permissão para usar este comando.`,
          ephemeral: true,
        })
      );
      return;
    }

    const id = interaction.options.getString("id");
    const main = interaction.options.getString("arquivo-principal");

    if (produto.has(id)) {
      await interaction.reply(
        makePanel({
          title: "Produto já existe",
          description: `Esse produto ID **${id}** já existe.`,
          ephemeral: true,
        })
      );
      return;
    }

    const msg = await interaction.reply({
      ...makePanel({
        title: "Enviar arquivo ZIP",
        description:
          `Envie abaixo o arquivo **.zip** que será entregue ao comprar.\n\n` +
          `Você tem apenas **2 minutos** para enviar.`,
        footer: "-# Aguardando envio do arquivo ZIP",
      }),
      fetchReply: true,
    });

    const collectorFilter = (response) => response.author.id === interaction.user.id;

    const messageCollector = interaction.channel.createMessageCollector({
      filter: collectorFilter,
      max: 1,
      time: 120000,
    });

    messageCollector.on("collect", async (message) => {
      const attachment = message.attachments.first();

      if (!attachment || !attachment.name.toLowerCase().endsWith(".zip")) {
        await msg.edit(
          makePanel({
            title: "Arquivo inválido",
            description: `Você não enviou um arquivo **.zip**.`,
            footer: "-# Envie um arquivo ZIP válido no próximo uso",
          })
        ).catch(() => {});

        setTimeout(async () => {
          try {
            await msg.delete();
          } catch {}
        }, 4000);
        return;
      }

      try {
        const filePath = sourceZipPath(attachment.name, { mustExist: false });
        await downloadAndValidateZip(attachment.url, filePath);
        await message.delete().catch(() => {});
      } catch (error) {
        await msg.edit(
          makePanel({
            title: "ZIP inválido",
            description: `O arquivo não pôde ser validado como ZIP completo. ${error?.message || "Tente enviar o arquivo novamente."}`,
          })
        ).catch(() => {});

        setTimeout(async () => {
          try {
            await msg.delete();
          } catch {}
        }, 6000);
        return;
      }

      produto.set(id, {
        titulo: "Não configurado",
        desc: "Caso queira adquirir o bot clique no botão abaixo",
        color: "null",
        banner: "null",
        main: main,
        nomefile: attachment.name,
        valor: 5,
        emoji: "null",
        diario: 0,
        mensal: 0,
        trimensal: 0,
        anual: 0,
      });

      const buttonsRow = buildButtonsRow(id, false);

      const renderConfigMessage = async (disabled = false) => {
        const sections = buildProductSections({
          id,
          main,
          zipName: attachment.name,
        }).map((section) =>
          section.replace("<@USER_ID>", interaction.user.id)
        );

        await msg.edit(
          makePanel({
            title: "Produto criado com sucesso",
            description: sections[0],
            sections: [sections[1], sections[2]],
            rows: [buildButtonsRow(id, disabled)],
            footer: "-# Defina os valores dos planos usando os botões abaixo",
          })
        ).catch(() => {});
      };

      await renderConfigMessage(false);

      const buttonCollector = msg.createMessageComponentCollector({
        time: 600000,
      });

      buttonCollector.on("collect", async (btnInteraction) => {
        if (btnInteraction.user.id !== interaction.user.id) {
          return btnInteraction.reply(
            makePanel({
              title: "Acesso negado",
              description: `Apenas <@${interaction.user.id}> pode configurar este produto.`,
              ephemeral: true,
            })
          ).catch(() => {});
        }

        let tipo = null;
        let label = null;

        if (btnInteraction.customId === `preco_diario_${id}`) {
          tipo = "diario";
          label = "Diário";
        } else if (btnInteraction.customId === `preco_mensal_${id}`) {
          tipo = "mensal";
          label = "Mensal";
        } else if (btnInteraction.customId === `preco_trimensal_${id}`) {
          tipo = "trimensal";
          label = "Trimensal";
        } else if (btnInteraction.customId === `preco_anual_${id}`) {
          tipo = "anual";
          label = "Anual";
        }

        if (!tipo) return;

        const modal = new ModalBuilder()
          .setCustomId(`modal_preco_${tipo}_${id}`)
          .setTitle(`Definir valor ${label}`);

        const valorInput = new TextInputBuilder()
          .setCustomId("valor")
          .setLabel(`Informe o valor ${label}`)
          .setPlaceholder("Ex: 5.50")
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const row = new ActionRowBuilder().addComponents(valorInput);
        modal.addComponents(row);

        await btnInteraction.showModal(modal);

        try {
          const modalSubmit = await btnInteraction.awaitModalSubmit({
            time: 120000,
            filter: (modalInteraction) =>
              modalInteraction.user.id === interaction.user.id &&
              modalInteraction.customId === `modal_preco_${tipo}_${id}`,
          });

          const valorBruto = modalSubmit.fields.getTextInputValue("valor");
          const valorFormatado = String(valorBruto).replace(",", ".").trim();
          const valorNumero = Number(valorFormatado);

          if (isNaN(valorNumero) || valorNumero < 0) {
            await modalSubmit.reply(
              makePanel({
                title: "Valor inválido",
                description: `Envie um número válido. Exemplo: \`5.50\``,
                ephemeral: true,
              })
            );
            return;
          }

          produto.set(`${id}.${tipo}`, Number(valorNumero.toFixed(2)));

          if (tipo === "mensal") {
            produto.set(`${id}.valor`, Number(valorNumero.toFixed(2)));
          }

          await modalSubmit.reply(
            makePanel({
              title: "Valor atualizado",
              description: `${getEmoji("correct") || "✅"} Valor **${label}** definido como **${brl(valorNumero)}**`,
              ephemeral: true,
            })
          );

          await renderConfigMessage(false);
        } catch {}
      });

      buttonCollector.on("end", async () => {
        try {
          await renderConfigMessage(true);
        } catch {}
      });
    });

    messageCollector.on("end", async (collected) => {
      if (collected.size > 0) return;

      try {
        await msg.edit(
          makePanel({
            title: "Tempo esgotado",
            description: `Você não enviou o arquivo **.zip** a tempo.`,
            footer: "-# Execute o comando novamente para tentar de novo",
          })
        );
      } catch {}
    });
  },
};
