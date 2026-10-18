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
const { getEmoji } = require("../../src/functions/emojis.js");
const fs = require("fs");
const { downloadAndValidateZip } = require("../functions/zipUtils.js");
const { sourceZipPath } = require("../functions/canonicalSources.js");

// ================== EMOJIS PERSONALIZADOS DO BOT ==================
// IMPORTANTE: não calcular isso uma única vez no topo do arquivo!
// Este módulo é carregado (require) durante o boot, ANTES do evento
// "ready" terminar de sincronizar os emojis (syncEmojis/loadEmojiCache).
// Por isso E() é uma FUNÇÃO chamada a cada vez que o painel é montado,
// garantindo que o cache de emojis já esteja populado.
function E() {
  return {
    info: getEmoji("information") || "📋",
    arquivo: getEmoji("folder") || "📁",
    dinheiro: getEmoji("coin") || "💸",
    calendario: getEmoji("calendar") || "📅",
    mais: getEmoji("plus") || "➕",
    lixeira: getEmoji("delete") || "🗑️",
    excluir: getEmoji("ban") || "🗑️",
    aviso: getEmoji("warn") || "⚠️",
    certo: getEmoji("correct") || "✅",
  };
}

// ================== HELPERS V2 (mesmo padrão do criar.js) ==================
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

// Por padrão agora SEMPRE ephemeral, a menos que explicitamente passado ephemeral:false
function makePanel({
  title,
  description,
  sections = [],
  rows = [],
  footer = null,
  ephemeral = true,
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

function naoConfigurado(value) {
  return value === undefined || value === null || value === "null" || value === ""
    ? "_Não configurado_"
    : value;
}

// Converte uma tag de emoji (<:nome:id> / <a:nome:id> / unicode) no formato
// aceito pelo ButtonBuilder#setEmoji
function parseEmoji(tag) {
  const match = String(tag || "").match(/^<(a)?:(\w+):(\d+)>$/);
  if (match) {
    return { id: match[3], name: match[2], animated: Boolean(match[1]) };
  }
  return tag || undefined;
}

// ================== SEÇÕES / BOTÕES DO PAINEL ==================
function buildEditSections(id) {
  const data = produto.get(id) || {};
  const planosExtras = Array.isArray(data.planosExtras) ? data.planosExtras : [];

  const valoresLines = [
    `**${E().dinheiro} Valores atuais**`,
    `**Diário:** ${brl(data.diario)}`,
    `**Mensal:** ${brl(data.mensal)}`,
    `**Trimensal:** ${brl(data.trimensal)}`,
    `**Anual:** ${brl(data.anual)}`,
  ];

  if (planosExtras.length) {
    valoresLines.push(``, `**${E().calendario} Planos personalizados**`);
    planosExtras.forEach((plano, index) => {
      valoresLines.push(
        `**${index + 1}.** ${plano.nome} — ${plano.dias} dia(s) — ${brl(plano.valor)}`
      );
    });
  }

  return [
    [
      `**${E().info} Informações gerais**`,
      `**ID:** ${id}`,
      `**Título:** ${naoConfigurado(data.titulo)}`,
      `**Descrição:** ${naoConfigurado(data.desc)}`,
      `**Emoji:** ${naoConfigurado(data.emoji)}`,
      `**Cor:** ${naoConfigurado(data.color)}`,
      `**Banner:** ${naoConfigurado(data.banner)}`,
    ].join("\n"),

    [
      `**${E().arquivo} Arquivo**`,
      `**Arquivo principal:** ${naoConfigurado(data.main)}`,
      `**ZIP atual:** ${naoConfigurado(data.nomefile)}`,
    ].join("\n"),

    valoresLines.join("\n"),
  ];
}

function buildEditRows(id, disabled = false) {
  const data = produto.get(id) || {};
  const planosExtras = Array.isArray(data.planosExtras) ? data.planosExtras : [];

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`editp_titulo_${id}`)
      .setLabel("Título / Descrição")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`editp_emojicor_${id}`)
      .setLabel("Emoji / Cor")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`editp_banner_${id}`)
      .setLabel("Banner")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`editp_main_${id}`)
      .setLabel("Arquivo principal")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`editp_zip_${id}`)
      .setLabel("Trocar ZIP")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`editp_preco_diario_${id}`)
      .setLabel("Editar Diário")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`editp_preco_mensal_${id}`)
      .setLabel("Editar Mensal")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`editp_preco_trimensal_${id}`)
      .setLabel("Editar Trimensal")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`editp_preco_anual_${id}`)
      .setLabel("Editar Anual")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),

    new ButtonBuilder()
      .setCustomId(`editp_addplano_${id}`)
      .setLabel("Adicionar plano")
      .setEmoji(parseEmoji(E().mais))
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled)
  );

  const rows = [row1, row2];

  // Linha dinâmica com um botão de exclusão para cada plano personalizado
  // (máx. 5 botões por linha, então quebramos em várias linhas se precisar)
  if (planosExtras.length) {
    for (let i = 0; i < planosExtras.length; i += 5) {
      const chunk = planosExtras.slice(i, i + 5);
      const rowExtras = new ActionRowBuilder().addComponents(
        chunk.map((plano, idx) =>
          new ButtonBuilder()
            .setCustomId(`editp_delplano_${i + idx}_${id}`)
            .setLabel(plano.nome.slice(0, 80))
            .setEmoji(parseEmoji(E().lixeira))
            .setStyle(ButtonStyle.Danger)
            .setDisabled(disabled)
        )
      );
      rows.push(rowExtras);
    }
  }

  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`editp_excluir_${id}`)
        .setLabel("Excluir produto")
        .setEmoji(parseEmoji(E().excluir))
        .setStyle(ButtonStyle.Danger)
        .setDisabled(disabled)
    )
  );

  return rows;
}

function buildEditPanel(id, disabled = false) {
  const sections = buildEditSections(id);
  const rows = buildEditRows(id, disabled);

  return makePanel({
    title: `Editando produto: ${id}`,
    description: `Use os botões abaixo para editar qualquer informação deste produto.`,
    sections,
    rows,
    footer: "-# As alterações são salvas instantaneamente ao confirmar",
    ephemeral: true,
  });
}

// ================== HELPERS DE MODAL ==================
async function awaitModal(btnInteraction, modal, customId, ownerId) {
  await btnInteraction.showModal(modal);

  return btnInteraction.awaitModalSubmit({
    time: 120000,
    filter: (m) => m.user.id === ownerId && m.customId === customId,
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("editar-produto")
    .setDescription("Editar todas as informações de um produto existente")
    .addStringOption((option) =>
      option
        .setName("id")
        .setDescription("Qual produto você deseja editar?")
        .setRequired(true)
        .setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    try {
      if (!perms.has(interaction.user.id)) {
        return await interaction.respond([
          { name: "Você não possui permissão para usar este comando", value: "no-perms" },
        ]);
      }

      const focused = String(interaction.options.getFocused() || "").toLowerCase();
      const all = produto.all ? produto.all() : [];

      const filtered = all
        .filter((entry) => entry && entry.ID)
        .filter((entry) => entry.ID.toLowerCase().includes(focused))
        .slice(0, 25);

      if (!filtered.length) {
        return await interaction.respond([
          { name: "Nenhum produto encontrado", value: "no-products" },
        ]);
      }

      return await interaction.respond(
        filtered.map((entry) => ({
          name: `${entry.data?.titulo || "Sem título"} | ID: ${entry.ID}`.slice(0, 100),
          value: entry.ID,
        }))
      );
    } catch (err) {
      console.error("[editarproduto] Autocomplete falhou:", err);
      try {
        return await interaction.respond([{ name: "Erro no autocomplete", value: "err" }]);
      } catch {
        return;
      }
    }
  },

  async execute(interaction) {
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

    if (!id || ["no-perms", "no-products", "err"].includes(id)) {
      await interaction.reply(
        makePanel({ title: "ID inválido", description: `Selecione um produto válido.`, ephemeral: true })
      );
      return;
    }

    if (!produto.has(id)) {
      await interaction.reply(
        makePanel({
          title: "Produto não encontrado",
          description: `Não existe nenhum produto com o ID **${id}**.`,
          ephemeral: true,
        })
      );
      return;
    }

    const ownerId = interaction.user.id;

    // Resposta inicial ephemeral (somente o autor do comando vê)
    await interaction.reply(buildEditPanel(id, false));

    // Como a mensagem é ephemeral, não dá pra usar msg.edit() pegando
    // o objeto retornado por fetchReply — precisamos editar via
    // interaction.editReply, que funciona tanto para mensagens normais
    // quanto para ephemeral.
    const renderPanel = async (disabled = false) => {
      try {
        await interaction.editReply(buildEditPanel(id, disabled));
      } catch {}
    };

    // collector de componentes ligado à interaction original (mensagens
    // ephemeral não emitem eventos de canal/mensagem normalmente, mas o
    // collector preso à interaction continua funcionando para os botões
    // dela própria)
    const collector = interaction.channel.createMessageComponentCollector({
      filter: (i) => i.message.interaction?.id === interaction.id,
      time: 600000,
    });

    collector.on("collect", async (btn) => {
      if (btn.user.id !== ownerId) {
        return btn
          .reply(
            makePanel({
              title: "Acesso negado",
              description: `Apenas <@${ownerId}> pode editar este produto.`,
              ephemeral: true,
            })
          )
          .catch(() => {});
      }

      const action = btn.customId.replace(`_${id}`, "");

      try {
        // ---------- TÍTULO / DESCRIÇÃO ----------
        if (action === "editp_titulo") {
          const data = produto.get(id) || {};
          const modal = new ModalBuilder()
            .setCustomId(`modal_titulo_${id}`)
            .setTitle("Editar título e descrição");

          const tituloInput = new TextInputBuilder()
            .setCustomId("titulo")
            .setLabel("Título do produto")
            .setStyle(TextInputStyle.Short)
            .setValue(String(data.titulo || "").slice(0, 4000))
            .setRequired(true);

          const descInput = new TextInputBuilder()
            .setCustomId("desc")
            .setLabel("Descrição do produto")
            .setStyle(TextInputStyle.Paragraph)
            .setValue(String(data.desc || "").slice(0, 4000))
            .setRequired(false);

          modal.addComponents(
            new ActionRowBuilder().addComponents(tituloInput),
            new ActionRowBuilder().addComponents(descInput)
          );

          const sub = await awaitModal(btn, modal, `modal_titulo_${id}`, ownerId);
          produto.set(`${id}.titulo`, sub.fields.getTextInputValue("titulo").trim());
          produto.set(`${id}.desc`, sub.fields.getTextInputValue("desc").trim());

          await sub.reply(
            makePanel({ title: "Atualizado", description: `${E().certo} Título e descrição atualizados.`, ephemeral: true })
          );
          await renderPanel(false);
          return;
        }

        // ---------- EMOJI / COR ----------
        if (action === "editp_emojicor") {
          const data = produto.get(id) || {};
          const modal = new ModalBuilder()
            .setCustomId(`modal_emojicor_${id}`)
            .setTitle("Editar emoji e cor");

          const emojiInput = new TextInputBuilder()
            .setCustomId("emoji")
            .setLabel("Emoji (ex: 🎫 ou <:nome:id>)")
            .setStyle(TextInputStyle.Short)
            .setValue(String(data.emoji || ""))
            .setRequired(false);

          const corInput = new TextInputBuilder()
            .setCustomId("cor")
            .setLabel("Cor em hexadecimal (ex: #5865F2)")
            .setStyle(TextInputStyle.Short)
            .setValue(String(data.color || ""))
            .setRequired(false);

          modal.addComponents(
            new ActionRowBuilder().addComponents(emojiInput),
            new ActionRowBuilder().addComponents(corInput)
          );

          const sub = await awaitModal(btn, modal, `modal_emojicor_${id}`, ownerId);
          const emojiValor = sub.fields.getTextInputValue("emoji").trim() || "null";
          const corValor = sub.fields.getTextInputValue("cor").trim() || "null";

          produto.set(`${id}.emoji`, emojiValor);
          produto.set(`${id}.color`, corValor);

          await sub.reply(
            makePanel({ title: "Atualizado", description: `${E().certo} Emoji e cor atualizados.`, ephemeral: true })
          );
          await renderPanel(false);
          return;
        }

        // ---------- BANNER ----------
        if (action === "editp_banner") {
          const data = produto.get(id) || {};
          const modal = new ModalBuilder()
            .setCustomId(`modal_banner_${id}`)
            .setTitle("Editar banner");

          const bannerInput = new TextInputBuilder()
            .setCustomId("banner")
            .setLabel("URL do banner (imagem)")
            .setStyle(TextInputStyle.Short)
            .setValue(String(data.banner || ""))
            .setRequired(false);

          modal.addComponents(new ActionRowBuilder().addComponents(bannerInput));

          const sub = await awaitModal(btn, modal, `modal_banner_${id}`, ownerId);
          const bannerValor = sub.fields.getTextInputValue("banner").trim() || "null";
          produto.set(`${id}.banner`, bannerValor);

          await sub.reply(
            makePanel({ title: "Atualizado", description: `${E().certo} Banner atualizado.`, ephemeral: true })
          );
          await renderPanel(false);
          return;
        }

        // ---------- ARQUIVO PRINCIPAL ----------
        if (action === "editp_main") {
          const data = produto.get(id) || {};
          const modal = new ModalBuilder()
            .setCustomId(`modal_main_${id}`)
            .setTitle("Editar arquivo principal");

          const mainInput = new TextInputBuilder()
            .setCustomId("main")
            .setLabel("Nome do arquivo principal (ex: index.js)")
            .setStyle(TextInputStyle.Short)
            .setValue(String(data.main || ""))
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(mainInput));

          const sub = await awaitModal(btn, modal, `modal_main_${id}`, ownerId);
          produto.set(`${id}.main`, sub.fields.getTextInputValue("main").trim());

          await sub.reply(
            makePanel({ title: "Atualizado", description: `${E().certo} Arquivo principal atualizado.`, ephemeral: true })
          );
          await renderPanel(false);
          return;
        }

        // ---------- ADICIONAR PLANO PERSONALIZADO ----------
        if (action === "editp_addplano") {
          const modal = new ModalBuilder()
            .setCustomId(`modal_addplano_${id}`)
            .setTitle("Adicionar novo plano");

          const nomeInput = new TextInputBuilder()
            .setCustomId("nome")
            .setLabel("Nome do plano (ex: Semestral)")
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

          const diasInput = new TextInputBuilder()
            .setCustomId("dias")
            .setLabel("Quantidade de dias de hospedagem")
            .setPlaceholder("Ex: 180")
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

          const valorInput = new TextInputBuilder()
            .setCustomId("valor")
            .setLabel("Valor do plano")
            .setPlaceholder("Ex: 29.90")
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

          modal.addComponents(
            new ActionRowBuilder().addComponents(nomeInput),
            new ActionRowBuilder().addComponents(diasInput),
            new ActionRowBuilder().addComponents(valorInput)
          );

          const sub = await awaitModal(btn, modal, `modal_addplano_${id}`, ownerId);

          const nomePlano = sub.fields.getTextInputValue("nome").trim();
          const diasBruto = sub.fields.getTextInputValue("dias").trim();
          const valorBruto = sub.fields.getTextInputValue("valor").trim().replace(",", ".");

          const diasNumero = parseInt(diasBruto, 10);
          const valorNumero = Number(valorBruto);

          if (!nomePlano) {
            await sub.reply(
              makePanel({
                title: "Nome inválido",
                description: `Informe um nome para o plano.`,
                ephemeral: true,
              })
            );
            return;
          }

          if (isNaN(diasNumero) || diasNumero <= 0) {
            await sub.reply(
              makePanel({
                title: "Quantidade de dias inválida",
                description: `Informe um número de dias válido. Exemplo: \`180\``,
                ephemeral: true,
              })
            );
            return;
          }

          if (isNaN(valorNumero) || valorNumero < 0) {
            await sub.reply(
              makePanel({
                title: "Valor inválido",
                description: `Informe um valor válido. Exemplo: \`29.90\``,
                ephemeral: true,
              })
            );
            return;
          }

          const dataAtual = produto.get(id) || {};
          const planosExtrasAtuais = Array.isArray(dataAtual.planosExtras)
            ? dataAtual.planosExtras
            : [];

          planosExtrasAtuais.push({
            nome: nomePlano.slice(0, 80),
            dias: diasNumero,
            valor: Number(valorNumero.toFixed(2)),
          });

          produto.set(`${id}.planosExtras`, planosExtrasAtuais);

          await sub.reply(
            makePanel({
              title: "Plano adicionado",
              description:
                `${E().certo} Plano **${nomePlano}** adicionado: **${diasNumero} dia(s)** por **${brl(valorNumero)}**.`,
              ephemeral: true,
            })
          );
          await renderPanel(false);
          return;
        }

        // ---------- EXCLUIR PLANO PERSONALIZADO ----------
        if (action.startsWith("editp_delplano_")) {
          const indexStr = action.replace("editp_delplano_", "");
          const index = parseInt(indexStr, 10);

          const dataAtual = produto.get(id) || {};
          const planosExtrasAtuais = Array.isArray(dataAtual.planosExtras)
            ? dataAtual.planosExtras
            : [];

          if (isNaN(index) || index < 0 || index >= planosExtrasAtuais.length) {
            await btn.reply(
              makePanel({
                title: "Plano não encontrado",
                description: `Esse plano já não existe mais. O painel será atualizado.`,
                ephemeral: true,
              })
            );
            await renderPanel(false);
            return;
          }

          const [removido] = planosExtrasAtuais.splice(index, 1);
          produto.set(`${id}.planosExtras`, planosExtrasAtuais);

          await btn.reply(
            makePanel({
              title: "Plano removido",
              description: `${E().certo} Plano **${removido.nome}** removido.`,
              ephemeral: true,
            })
          );
          await renderPanel(false);
          return;
        }

        // ---------- PREÇOS ----------
        if (action.startsWith("editp_preco_")) {
          const tipo = action.replace("editp_preco_", "");
          const labels = { diario: "Diário", mensal: "Mensal", trimensal: "Trimensal", anual: "Anual" };
          const label = labels[tipo];
          if (!label) return;

          const modal = new ModalBuilder()
            .setCustomId(`modal_preco_${tipo}_${id}`)
            .setTitle(`Definir valor ${label}`);

          const valorInput = new TextInputBuilder()
            .setCustomId("valor")
            .setLabel(`Informe o valor ${label}`)
            .setPlaceholder("Ex: 5.90")
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

          modal.addComponents(new ActionRowBuilder().addComponents(valorInput));

          const sub = await awaitModal(btn, modal, `modal_preco_${tipo}_${id}`, ownerId);

          const valorBruto = sub.fields.getTextInputValue("valor");
          const valorFormatado = String(valorBruto).replace(",", ".").trim();
          const valorNumero = Number(valorFormatado);

          if (isNaN(valorNumero) || valorNumero < 0) {
            await sub.reply(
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

          await sub.reply(
            makePanel({
              title: "Valor atualizado",
              description: `${E().certo} Valor **${label}** definido como **${brl(valorNumero)}**`,
              ephemeral: true,
            })
          );
          await renderPanel(false);
          return;
        }

        // ---------- TROCAR ZIP ----------
        if (action === "editp_zip") {
          await btn.reply(
            makePanel({
              title: "Enviar novo arquivo ZIP",
              description:
                `Envie abaixo o novo arquivo **.zip** que substituirá o atual.\n\n` +
                `Você tem apenas **2 minutos** para enviar.`,
              ephemeral: true,
            })
          );

          const collectorFilter = (m) => m.author.id === ownerId;
          const messageCollector = btn.channel.createMessageCollector({
            filter: collectorFilter,
            max: 1,
            time: 120000,
          });

          messageCollector.on("collect", async (message) => {
            const attachment = message.attachments.first();

            if (!attachment || !attachment.name.toLowerCase().endsWith(".zip")) {
              await btn.followUp(
                makePanel({
                  title: "Arquivo inválido",
                  description: `Você não enviou um arquivo **.zip**. Use o botão novamente.`,
                  ephemeral: true,
                })
              ).catch(() => {});
              return;
            }

            try {
              const filePath = sourceZipPath(attachment.name, { mustExist: false });
              await downloadAndValidateZip(attachment.url, filePath);
              await message.delete().catch(() => {});
            } catch (error) {
              await btn.followUp(
                makePanel({
                  title: "ZIP inválido",
                  description: `O arquivo não pôde ser validado como ZIP completo. ${error?.message || "Tente enviar o arquivo novamente."}`,
                  ephemeral: true,
                })
              ).catch(() => {});
              return;
            }

            produto.set(`${id}.nomefile`, attachment.name);

            await btn.followUp(
              makePanel({
                title: "ZIP atualizado",
                description: `${E().certo} Novo arquivo **${attachment.name}** vinculado ao produto.`,
                ephemeral: true,
              })
            ).catch(() => {});

            await renderPanel(false);

          });

          return;
        }

        // ---------- EXCLUIR PRODUTO ----------
        if (action === "editp_excluir") {
          const confirmRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`editp_excluir_confirmar_${id}`)
              .setLabel("Confirmar exclusão")
              .setEmoji(parseEmoji(E().excluir))
              .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
              .setCustomId(`editp_excluir_cancelar_${id}`)
              .setLabel("Cancelar")
              .setStyle(ButtonStyle.Secondary)
          );

          await btn.update(
            makePanel({
              title: "Confirmar exclusão",
              description:
                `${E().aviso} Tem certeza que deseja excluir o produto **${id}**?\n` +
                `Essa ação **não pode ser desfeita** e remove apenas o cadastro do produto ` +
                `(não exclui o arquivo .zip nem aplicações já entregues a clientes).`,
              rows: [confirmRow],
            })
          );
          return;
        }

        if (action === "editp_excluir_confirmar") {
          produto.delete(id);
          collector.stop("excluido");

          await btn.update(
            makePanel({
              title: "Produto excluído",
              description: `${E().certo} O produto **${id}** foi excluído com sucesso.`,
            })
          );
          return;
        }

        if (action === "editp_excluir_cancelar") {
          await btn.update(buildEditPanel(id, false));
          return;
        }
      } catch (err) {
        console.error("[editarproduto] Erro ao processar ação:", err);
      }
    });

    collector.on("end", async (_collected, reason) => {
      if (reason === "excluido") return;
      await renderPanel(true);
    });
  },
};
