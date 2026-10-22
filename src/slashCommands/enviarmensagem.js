const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder,

  // Components V2
  ContainerBuilder,
  TextDisplayBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} = require("discord.js");

const { SlashCommandBuilder } = require("@discordjs/builders");
const { produto, perms, geral, infoapps } = require("../functions/databases.js");
const { getEmoji } = require("../functions/emojis.js");
const { isProtectedCommandsPanel } = require("../functions/publicPanelIdentity.js");

// ─── Emojis dinâmicos ─────────────────────────────────────────────────────────
const E = new Proxy({}, {
  get(_, key) {
    const map = {
      edit:     getEmoji("edit")    || "✏️",
      arrow:    getEmoji("arrow")   || "➡️",
      check:    getEmoji("correct") || "✅",
      cart:     getEmoji("cart")    || "🛒",
      dir:      getEmoji("dir")     || "📁",
      config:   getEmoji("config")  || "⚙️",
      dollar:   getEmoji("dollar")  || "💵",
      wrong:    getEmoji("wrong")   || "❌",
      warn:     getEmoji("warn")    || getEmoji("alert") || "⚠️",
      wallet:   getEmoji("wallet")  || "👛",
    };
    return map[key] ?? "";
  }
});

const editSessions = new Map();

function managedProfile(id) {
  const data = produto.get(id) || {};
  const profile = String(data.profileKey || "").toLowerCase();
  if (profile === "sales" || id === "valtrex-sallers") return "sales";
  if (profile === "robux" || id === "valtrex-buxx") return "robux";
  return null;
}

async function sendManagedPlanMessage(channel, id) {
  const profile = managedProfile(id);
  const { buildPublicPlanPayload } = require("./panel.js");
  const payload = buildPublicPlanPayload(id);
  const { components } = payload;
  if (!components.some(component => component.toJSON?.().type === 3 || component.toJSON?.().components?.some(row => row.type === 3))) {
    throw new Error("Este produto ainda não possui um plano disponível.");
  }
  const message = await channel.send(payload);
  const previousId = String(geral.get(`plan_message_${profile}`) || "");
  geral.set(`plan_channel_${profile}`, channel.id);
  geral.set(`plan_message_${profile}`, message.id);
  // A busca de mensagens antigas não deve atrasar a publicação nova.
  void (async () => {
    const recent = await channel.messages?.fetch?.({ limit: 50 }).catch(() => null);
    for (const old of recent?.values?.() || []) {
      if (old.id === message.id || String(old.author?.id || "") !== String(channel.client?.user?.id || "") ||
          isProtectedCommandsPanel(old, channel.id, geral)) continue;
      const ids = [];
      const walk = (item) => {
        if (!item) return;
        if (item.customId || item.custom_id) ids.push(item.customId || item.custom_id);
        for (const child of item.components || []) walk(child);
      };
      for (const row of old.components || []) walk(row);
      if (old.id === previousId || ids.includes(`${id}_comprar`) || ids.includes("catalog_select_bot") ||
          ids.some((value) => value.startsWith(`planbuy:${id}:`) || value.startsWith(`planpick:${id}:`))) {
        await old.delete().catch(() => {});
      }
    }
  })().catch((error) => console.warn("[PLAN PUBLISH] Limpeza de painel antigo adiada:", error?.code || error?.name || "ERROR"));
  return message;
}

function getBaseProductData(id) {
  const data = produto.get(id) || {};

  return {
    titulo:
      data?.mensagemConfig?.titulo ||
      data?.titulo ||
      data?.nome ||
      "",

    descricao:
      data?.mensagemConfig?.descricao ||
      data?.desc ||
      "",

    banner:
      data?.mensagemConfig?.banner ||
      data?.banner ||
      data?.thumb ||
      data?.image ||
      null,

    videoUrl:
      data?.mensagemConfig?.videoUrl ||
      data?.videoUrl ||
      data?.video ||
      "",

    suporteUrl:
      data?.mensagemConfig?.suporteUrl ||
      data?.supportUrl ||
      data?.suporte ||
      "https://discord.gg/Tt56ZdAt24",
  };
}

function saveProductMessageConfig(id, config) {
  produto.set(`${id}.mensagemConfig`, {
    titulo: config.titulo || "",
    descricao: config.descricao || "",
    banner: config.banner || null,
    videoUrl: config.videoUrl || "",
    suporteUrl: config.suporteUrl || "https://discord.gg/Tt56ZdAt24",
    updatedAt: Date.now(),
  });
}

function getSessionKey(interaction, id) {
  return `${interaction.guildId}:${interaction.channelId}:${interaction.user.id}:${id}`;
}

function getSession(interaction, id) {
  const key = getSessionKey(interaction, id);

  if (!editSessions.has(key)) {
    editSessions.set(key, getBaseProductData(id));
  }

  return editSessions.get(key);
}

function setSession(interaction, id, newData) {
  const key = getSessionKey(interaction, id);
  editSessions.set(key, newData);
}

function clearSession(interaction, id) {
  const key = getSessionKey(interaction, id);
  editSessions.delete(key);
}

function isValidHttpUrl(url) {
  if (!url || typeof url !== "string") return false;
  return /^https?:\/\/.+/i.test(url.trim());
}

function buildEditorButtonsRow1(id) {
  const editEmoji = getEmoji("edit") || "✏️";
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`msgedit:${id}:titulo`)
      .setLabel("Editar título")
      .setEmoji(editEmoji)
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId(`msgedit:${id}:descricao`)
      .setLabel("Editar descrição")
      .setEmoji(editEmoji)
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId(`msgedit:${id}:banner`)
      .setLabel("Editar banner")
      .setEmoji(editEmoji)
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId(`msgedit:${id}:video`)
      .setLabel("Editar vídeo")
      .setEmoji(editEmoji)
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId(`msgedit:${id}:suporte`)
      .setLabel("Editar suporte")
      .setEmoji(editEmoji)
      .setStyle(ButtonStyle.Secondary)
  );
}

function buildEditorButtonsRow2(id) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`msgedit:${id}:ver`)
      .setLabel("Ver mensagem")
      .setEmoji(getEmoji("wallet") || "👛")
      .setStyle(ButtonStyle.Primary),

    new ButtonBuilder()
      .setCustomId(`msgedit:${id}:enviar`)
      .setLabel("Enviar mensagem")
      .setEmoji(getEmoji("arrow") || "➡️")
      .setStyle(ButtonStyle.Success),

    new ButtonBuilder()
      .setCustomId(`msgedit:${id}:cancelar`)
      .setLabel("🗙 Cancelar")
      .setStyle(ButtonStyle.Danger)
  );
}

function buildPublicButtons(id, data) {
  const row = new ActionRowBuilder();

  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`${id}_comprar`)
      .setLabel("Comprar Agora")
      .setEmoji(getEmoji("cart") || "🛒")
      .setStyle(ButtonStyle.Secondary)
  );

  if (isValidHttpUrl(data.videoUrl)) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel("Ver Demonstração")
        .setEmoji(getEmoji("dir") || "📁")
        .setStyle(ButtonStyle.Link)
        .setURL(data.videoUrl.trim())
    );
  }

  row.addComponents(
    new ButtonBuilder()
      .setLabel("Suporte")
      .setEmoji(getEmoji("config") || "⚙️")
      .setStyle(ButtonStyle.Link)
      .setURL(
        isValidHttpUrl(data.suporteUrl)
          ? data.suporteUrl.trim()
          : "https://discord.com"
      )
  );

  return row;
}

function buildEditorPreviewContainer(id, data) {
  const modoEnvio = geral.get("modo_envio") || "separados";
  const modoLabel = modoEnvio === "select" ? "📋 Select Menu" : "🗂️ Painéis Separados";

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("## Editor da Mensagem de Venda")
    )
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          `### ID do produto`,
          `\`${id}\``,
          "",
          `### Título atual`,
          data.titulo || "Não definido",
          "",
          `### Descrição atual`,
          data.descricao || "Não definida",
          "",
          `### Banner atual`,
          data.banner ? data.banner : "Nenhum banner configurado",
          "",
          `### Vídeo atual`,
          data.videoUrl ? data.videoUrl : "Nenhum vídeo configurado",
          "",
          `### Link do suporte`,
          data.suporteUrl ? data.suporteUrl : "Nenhum link configurado",
          "",
          `-# Modo de envio atual: **${modoLabel}** — use /panel > Mudar Modo para alterar.`,
          "-# A descrição será exibida na mensagem pública abaixo do título.",
        ].join("\n")
      )
    );

  if (isValidHttpUrl(data.banner)) {
    container
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(data.banner.trim())
        )
      );
  }

  container
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(buildEditorButtonsRow1(id))
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(buildEditorButtonsRow2(id));

  return container;
}

function buildPublicContainer(id, data) {
  const container = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `## ${data.titulo || "🛒 Sistema Profissional de Vendas"}`
    )
  );

  if (isValidHttpUrl(data.banner)) {
    container
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(data.banner.trim())
        )
      );
  }

  // ✅ Exibe a descrição na mensagem pública
  if (data.descricao && data.descricao.trim()) {
    container
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(data.descricao.trim())
      );
  }

  container
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(buildPublicButtons(id, data));

  return container;
}

// ─── Monta o painel público com Select Menu (todos os bots) ───────────────────
// Tudo em um único container (Components V2): título, texto de boas-vindas,
// "O que oferecemos", "Produtos Disponíveis" (lista dinâmica), banner e o
// próprio select menu ficam dentro do MESMO card — sem separação visual.
const LOJA_NOME = "Valtrex";
const BANNER_URL = "https://i.imgur.com/WN3yVLc.png";

function buildSelectMenuPublicoContainer(client = null) {
  const todosProdutos = produto.all();

  if (todosProdutos.length === 0) return null;

  const cartEmojiRaw = getEmoji("cart") || "🛒";

  // Objeto emoji para usar no select menu
  const cartEmojiObj = (() => {
    const match = cartEmojiRaw.match(/^<(a)?:(\w+):(\d+)>$/);
    if (match) return { animated: !!match[1], name: match[2], id: match[3] };
    return undefined;
  })();

  // Monta os dados de cada produto
  const bots = todosProdutos.slice(0, 25).map((entry) => {
    const data = entry.data || {};
    const id   = entry.ID || entry.id || String(entry.id);

    // ── FIX: ignora valores vazios ou "Não configurado" salvos no mensagemConfig ──
    const tituloMsgConfig = data?.mensagemConfig?.titulo;
    const tituloValido =
      tituloMsgConfig &&
      tituloMsgConfig.trim() !== "" &&
      tituloMsgConfig !== "Não configurado"
        ? tituloMsgConfig
        : null;

    // Nome: mensagemConfig.titulo (se válido) → titulo → key do DB
    const titulo = (tituloValido || data?.titulo || id).slice(0, 100);

    // Descrição: mensagemConfig.descricao → desc → fallback
    const descricao = (
      data?.mensagemConfig?.descricao ||
      data?.desc ||
      "Configure uma descrição curta para este bot."
    ).slice(0, 100);

    return { id, titulo, descricao };
  });

  // ── Opções do select menu com emoji personalizado ──────────────
  const options = bots.map(({ id, titulo, descricao }) => {
    const option = {
      label: titulo,
      description: descricao,
      value: id,
    };
    if (cartEmojiObj) option.emoji = cartEmojiObj;
    return option;
  });

  const selectRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("catalog_select_bot")
      .setPlaceholder("Escolha o bot que deseja adquirir")
      .setMinValues(0)   // ← não fica travado na opção selecionada
      .setMaxValues(1)
      .addOptions(options)
  );

  // ── Lista dinâmica "Produtos Disponíveis" em tópicos ────────────
  const produtosTexto = bots
    .map(({ titulo, descricao }) => `• **${titulo}:** ${descricao}`)
    .join("\n");

  const container = new ContainerBuilder()
    .setAccentColor(0xffffff)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ${cartEmojiRaw} Painel de Aquisição - ${LOJA_NOME}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "Bem-vindo(a) à nossa Central de Compras. Abaixo, você pode escolher o bot que deseja adquirir. Selecione um produto no menu para prosseguir com a compra."
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          "### O que oferecemos",
          "Conheça nossos produtos e escolha a solução ideal para o seu negócio ou comunidade no Discord.",
        ].join("\n")
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [
          "### Produtos Disponíveis",
          produtosTexto || "Nenhum produto cadastrado no momento.",
        ].join("\n")
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(BANNER_URL)
      )
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${LOJA_NOME} • Simplicidade e Eficiência`)
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(selectRow);

  return container;
}

function createTitleModal(id, currentValue) {
  const modal = new ModalBuilder()
    .setCustomId(`msgmodal:${id}:titulo`)
    .setTitle("Editar título");

  const input = new TextInputBuilder()
    .setCustomId("titulo")
    .setLabel("Novo título")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(120)
    .setValue((currentValue || "").slice(0, 120));

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

function createDescriptionModal(id, currentValue) {
  const modal = new ModalBuilder()
    .setCustomId(`msgmodal:${id}:descricao`)
    .setTitle("Editar descrição");

  const input = new TextInputBuilder()
    .setCustomId("descricao")
    .setLabel("Nova descrição")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000)
    .setValue((currentValue || "").slice(0, 4000));

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

function createBannerModal(id, currentValue) {
  const modal = new ModalBuilder()
    .setCustomId(`msgmodal:${id}:banner`)
    .setTitle("Editar banner");

  const input = new TextInputBuilder()
    .setCustomId("banner")
    .setLabel("URL da imagem/banner")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(1000)
    .setPlaceholder("https://exemplo.com/banner.png")
    .setValue((currentValue || "").slice(0, 1000));

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

function createVideoModal(id, currentValue) {
  const modal = new ModalBuilder()
    .setCustomId(`msgmodal:${id}:video`)
    .setTitle("Editar vídeo");

  const input = new TextInputBuilder()
    .setCustomId("video")
    .setLabel("URL do vídeo")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(1000)
    .setPlaceholder("https://youtube.com/watch?v=...")
    .setValue((currentValue || "").slice(0, 1000));

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

function createSupportModal(id, currentValue) {
  const modal = new ModalBuilder()
    .setCustomId(`msgmodal:${id}:suporte`)
    .setTitle("Editar link do suporte");

  const input = new TextInputBuilder()
    .setCustomId("suporte")
    .setLabel("URL do botão suporte")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(1000)
    .setPlaceholder("https://discord.gg/seuservidor")
    .setValue((currentValue || "").slice(0, 1000));

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

module.exports = {
  buildSelectMenuPublicoContainer,
  data: new SlashCommandBuilder()
    .setName("enviar-mensagem")
    .setDescription("Envie a mensagem do produo no canal selecionado")
    .addStringOption((option) =>
      option
        .setName("id")
        .setDescription("ID da aplicação (opcional no modo Select Menu)")
        .setRequired(false)
        .setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    try {
      const choices = [];

      if (!perms.has(interaction.user.id)) {
        return interaction.respond([
          { name: "Sem permissões", value: "no-perms" },
        ]);
      }

      const search = interaction.options.getString("id")?.toLowerCase() || "";

      const resultados = produto
        .all()
        .filter((x) => String(x.ID || "").toLowerCase().includes(search));

      for (const painel of resultados.slice(0, 25)) {
        choices.push({
          name: `ID - ${painel.ID}`,
          value: painel.ID,
        });
      }

      await interaction.respond(
        !choices.length
          ? [{ name: "Nenhuma opção encontrada", value: "no-values" }]
          : choices
      );
    } catch (err) {
      console.error("[autocomplete enviarmensagem] Erro:", err);
      try {
        await interaction.respond([
          { name: "Erro ao carregar opções", value: "error-loading" },
        ]);
      } catch {}
    }
  },

  async execute(interaction) {
    try {
      if (!perms.has(interaction.user.id)) {
        return interaction.reply({
          components: [
            new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(`${E.wrong} | Sem permissões`)
            ),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }

      const modoEnvio = geral.get("modo_envio") || "separados";
      const id = interaction.options.getString("id");

      if (modoEnvio === "select" && !id) {
        const managed = produto.all().map(entry => entry.ID).filter(item => managedProfile(item));
        if (managed.length) {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          for (const productId of managed) await sendManagedPlanMessage(interaction.channel, productId);
          return interaction.editReply({ content: `${E.check} Painéis de planos enviados com banner e menu de seleção.`, components: [] });
        }
      }

      // ── Modo Select Menu sem ID fornecido: envia direto o select menu público ──
      if (modoEnvio === "select" && !id) {
        const selectContainer = buildSelectMenuPublicoContainer(interaction.client);

        if (!selectContainer) {
          return interaction.reply({
            components: [
              new ContainerBuilder().addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`${E.wrong} | Nenhum produto cadastrado para montar o select menu.`)
              ),
            ],
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
          });
        }

        await interaction.channel.send({
          components: [selectContainer],
          flags: MessageFlags.IsComponentsV2,
        });

        return interaction.reply({
          components: [
            new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(`${E.check} | Select menu enviado com sucesso!`)
            ),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }

      // ── Modo Painéis Separados sem ID fornecido: pede para informar o ID ──
      if (!id) {
        return interaction.reply({
          components: [
            new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                `${E.warn} | Informe o ID da aplicação.\n-# No modo **Painéis Separados**, é necessário especificar o ID do bot. Use /panel para mudar para **Select Menu** e enviar sem precisar selecionar.`
              )
            ),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }

      if (!produto.has(id)) {
        return interaction.reply({
          components: [
            new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                `🔍 | Não encontrei nenhum \`${id}\` na minha database!`
              )
            ),
          ],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
      }

      if (managedProfile(id)) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await sendManagedPlanMessage(interaction.channel, id);
        return interaction.editReply({ content: `${E.check} Painel de planos enviado sem embed ou descrição. Configure o banner em /panel → Planos.`, components: [] });
      }

      const current = getBaseProductData(id);
      setSession(interaction, id, current);

      await interaction.reply({
        components: [buildEditorPreviewContainer(id, current)],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });

      const reply = await interaction.fetchReply().catch(() => null);
      if (!reply) return;

      const collector = reply.createMessageComponentCollector({
        time: 10 * 60 * 1000,
        filter: (i) =>
          i.user.id === interaction.user.id &&
          i.customId.startsWith(`msgedit:${id}:`),
      });

      collector.on("collect", async (i) => {
        try {
          const action = i.customId.split(":")[2];
          const session = getSession(interaction, id);

          if (action === "titulo") {
            return i.showModal(createTitleModal(id, session.titulo));
          }

          if (action === "descricao") {
            return i.showModal(createDescriptionModal(id, session.descricao));
          }

          if (action === "banner") {
            return i.showModal(createBannerModal(id, session.banner));
          }

          if (action === "video") {
            return i.showModal(createVideoModal(id, session.videoUrl));
          }

          if (action === "suporte") {
            return i.showModal(createSupportModal(id, session.suporteUrl));
          }

          if (action === "ver") {
            if (managedProfile(id)) return i.reply({ components: require("./panel.js").buildPublicPlanComponents(id), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
            return i.reply({
              components: [buildPublicContainer(id, session)],
              flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
            });
          }

          if (action === "cancelar") {
            clearSession(interaction, id);
            collector.stop("cancelado");

            return i.update({
              components: [
                new ContainerBuilder().addTextDisplayComponents(
                  new TextDisplayBuilder().setContent(
                    `${E.wrong} | Edição cancelada com sucesso.`
                  )
                ),
              ],
              flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
            });
          }

          if (action === "enviar") {
            await i.deferUpdate();
            saveProductMessageConfig(id, session);

            if (managedProfile(id)) {
              await sendManagedPlanMessage(i.channel, id);
              clearSession(interaction, id);
              collector.stop("enviado");
              return i.editReply({ content: `${E.check} Painel de planos enviado.`, components: [] });
            }

            const modoEnvio = geral.get("modo_envio") || "separados";

            if (modoEnvio === "select") {
              // Modo Select Menu: envia um único painel com select menu de todos os bots
              const selectContainer = buildSelectMenuPublicoContainer(interaction.client);

              if (!selectContainer) {
                return i.reply({
                  components: [
                    new ContainerBuilder().addTextDisplayComponents(
                      new TextDisplayBuilder().setContent(
                        `${E.wrong} | Nenhum produto cadastrado para montar o select menu.`
                      )
                    ),
                  ],
                  flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
                });
              }

              await i.channel.send({
                components: [selectContainer],
                flags: MessageFlags.IsComponentsV2,
              });
            } else {
              // Modo Painéis Separados: envia o painel individual do produto
              await i.channel.send({
                components: [buildPublicContainer(id, session)],
                flags: MessageFlags.IsComponentsV2,
              });
            }

            clearSession(interaction, id);
            collector.stop("enviado");

            return i.editReply({
              components: [
                new ContainerBuilder().addTextDisplayComponents(
                  new TextDisplayBuilder().setContent(
                    `${E.check} | Mensagem enviada com sucesso${modoEnvio === "select" ? " (Select Menu)" : ""}. Configuração salva na database.`
                  )
                ),
              ],
            });
          }
        } catch (err) {
          console.error("[enviarmensagem collector] Erro:", err?.stack || err);

          try {
            if (!i.replied && !i.deferred) {
              await i.reply({
                components: [
                  new ContainerBuilder().addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                      `${E.wrong} | Ocorreu um erro ao processar esta ação.`
                    )
                  ),
                ],
                flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
              });
            }
          } catch {}
        }
      });

      collector.on("end", async (_, reason) => {
        if (reason === "enviado" || reason === "cancelado") return;

        clearSession(interaction, id);

        try {
          await interaction.editReply({
            components: [
              new ContainerBuilder().addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                  "⌛ | O editor expirou. Use o comando novamente para continuar."
                )
              ),
            ],
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
          });
        } catch {}
      });

      const modalFilter = (m) =>
        m.user.id === interaction.user.id &&
        m.customId.startsWith(`msgmodal:${id}:`);

      const handleModalLoop = async () => {
        while (true) {
          let modalInteraction;

          try {
            modalInteraction = await interaction.awaitModalSubmit({
              filter: modalFilter,
              time: 10 * 60 * 1000,
            });
          } catch {
            break;
          }

          try {
            const action = modalInteraction.customId.split(":")[2];
            const session = getSession(interaction, id);

            if (action === "titulo") {
              session.titulo =
                modalInteraction.fields.getTextInputValue("titulo")?.trim() ||
                "";
            }

            if (action === "descricao") {
              session.descricao =
                modalInteraction.fields.getTextInputValue("descricao")?.trim() ||
                "";
            }

            if (action === "banner") {
              const banner =
                modalInteraction.fields.getTextInputValue("banner")?.trim() || "";

              session.banner = banner.length ? banner : null;
            }

            if (action === "video") {
              const video =
                modalInteraction.fields.getTextInputValue("video")?.trim() || "";

              session.videoUrl = video.length
                ? video
                : "";
            }

            if (action === "suporte") {
              const suporte =
                modalInteraction.fields.getTextInputValue("suporte")?.trim() || "";

              session.suporteUrl = suporte.length
                ? suporte
                : "https://discord.gg/Tt56ZdAt24";
            }

            setSession(interaction, id, session);
            saveProductMessageConfig(id, session);

            await modalInteraction.reply({
              components: [
                new ContainerBuilder().addTextDisplayComponents(
                  new TextDisplayBuilder().setContent(
                    `${E.check} | Campo atualizado com sucesso.`
                  )
                ),
              ],
              flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
            });

            try {
              await interaction.editReply({
                components: [buildEditorPreviewContainer(id, session)],
                flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
              });
            } catch {}
          } catch (err) {
            console.error("[enviarmensagem modal] Erro:", err);

            try {
              if (!modalInteraction.replied && !modalInteraction.deferred) {
                await modalInteraction.reply({
                  components: [
                    new ContainerBuilder().addTextDisplayComponents(
                      new TextDisplayBuilder().setContent(
                        `${E.wrong} | Erro ao salvar as alterações.`
                      )
                    ),
                  ],
                  flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
                });
              }
            } catch {}
          }
        }
      };

      handleModalLoop().catch((err) => {
        console.error("[enviarmensagem modal loop] Erro:", err);
      });
    } catch (err) {
      console.error("[slash enviarmensagem] Erro:", err);

      try {
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({
            components: [
              new ContainerBuilder().addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                  `${E.wrong} | Ocorreu um erro ao abrir o editor da mensagem.`
                )
              ),
            ],
            flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
          });
        }
      } catch {}
    }
  },
};
