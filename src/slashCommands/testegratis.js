"use strict";

/**
 * /teste-gratis
 *
 * Fluxo:
 * 1. Admin usa /teste-gratis para enviar o painel público no canal
 * 2. Usuário clica em "Iniciar Teste"
 * 3. Bot cria um TÓPICO (thread) no canal onde o painel foi enviado
 *    - Adiciona o usuário + todos com permissão configurada no /panel
 * 4. Dentro do tópico: select menu com todos os bots/produtos cadastrados
 * 5. Usuário seleciona o bot desejado → modal com nome da app, ID do servidor e token
 * 6. Bot hospeda por 24 horas (1440 minutos) via createHostedApp do compras.js
 */

const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  ButtonStyle,
  TextInputStyle,
  ChannelType,

  // Components V2
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MessageFlags,
} = require("discord.js");

const {
  geral,
  produto,
  carrinhos,
  freeplan,
  perms,
  infoapps,
  expiracao,
} = require("../../src/functions/databases.js");

const { getEmoji } = require("../../src/functions/emojis.js");
const { isAdminUser } = require("../../src/functions/adminAuth.js");

// ─── Duração do teste (em minutos) ───────────────────────────────────────────
function getTrialMinutes(){
  const maxHours=Math.max(1,Math.min(720,Number(geral.get("trial_max_hours")||168)));
  const hours=Math.max(1,Math.min(maxHours,Number(geral.get("trial_hours")||24)));
  return hours*60;
}
function getTrialHours(){ return Math.max(1, Math.floor(getTrialMinutes()/60)); }
function countActiveTrials(){
  const now=Math.floor(Date.now()/1000);
  try {
    return (infoapps.all?.()||[]).filter((entry)=>{
      const id=String(entry?.ID||"");
      const d=entry?.data||{};
      const isTrial=String(d.tipo||"").toLowerCase().includes("free")||d.trial===true;
      const exp=Number(expiracao.get(`${id}.expiracao`)||0);
      return isTrial && (!exp || exp>now);
    }).length;
  } catch { return 0; }
}

// ─── Helpers de layout (Components V2) ───────────────────────────────────────
function makeContainer({ title, description, image = null, sections = [], rows = [], footer = null }) {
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

  if (image) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems((item) => item.setURL(image))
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

function makePanel({ title, description, image = null, sections = [], rows = [], footer = null, ephemeral = false }) {
  return {
    components: [makeContainer({ title, description, image, sections, rows, footer })],
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
  };
}

// ─── Listar todos os produtos cadastrados (wio.db usa .ID maiúsculo) ──────────
function getAllProdutos() {
  try {
    const all = produto.all ? produto.all() : [];
    return all.filter(entry => entry && entry.ID && entry.data);
  } catch {
    return [];
  }
}

// ─── Retorna IDs de todos os usuários com permissão (perms DB) ───────────────
function getAllPermUserIds() {
  try {
    const allPerms = perms.all ? perms.all() : [];
    return allPerms.map(e => e.ID || e.id).filter(Boolean);
  } catch {
    return [];
  }
}

function trialKey(userId, productId) {
  return `${String(userId || "").trim()}_${String(productId || "").trim()}`;
}

function hasTrialClaim(userId, productId) {
  const key = trialKey(userId, productId);
  if (!key || key === "_") return false;
  try {
    const value = freeplan.get(key);
    // Falha confirmada antes de qualquer gravação remota não consome o teste.
    // A reserva continua bloqueando cliques simultâneos enquanto provisiona.
    if (value && typeof value === "object" && value.status === "failed" && value.retryable === true) return false;
    if (freeplan.has(key)) return true;
    return value !== undefined && value !== null && value !== false;
  } catch {
    return false;
  }
}

function reserveTrial(userId, productId, meta = {}) {
  const key = trialKey(userId, productId);
  if (hasTrialClaim(userId, productId)) return false;
  freeplan.set(key, {
    used: true,
    status: "provisioning",
    claimedAt: Date.now(),
    userId: String(userId || ""),
    productId: String(productId || ""),
    ...meta,
  });
  return true;
}

function updateTrialClaim(userId, productId, patch = {}) {
  const key = trialKey(userId, productId);
  try {
    const current = freeplan.get(key);
    const base = current && typeof current === "object" ? current : { used: true };
    freeplan.set(key, { ...base, ...patch, updatedAt: Date.now() });
  } catch {}
}

// ─── Monta o painel público de teste grátis ──────────────────────────────────
function buildTesteGratisPanel() {
  const E = {
    gift: getEmoji("gift") || "🎁", fire: getEmoji("fire") || "🔥",
    sparkles: getEmoji("sparkles") || "✨", clock: getEmoji("clock") || "⏰",
    information: getEmoji("information") || "ℹ️", robot: getEmoji("robot") || "🤖",
    correct: getEmoji("correct") || "✅",
  };
  const hours=getTrialHours();
  const title=String(geral.get("trial_title")||"Teste Valtrex").trim();
  const description=String(geral.get("trial_description")||"Teste um dos bots antes de contratar um plano. Depois, gerencie tudo pela Central de Comando.")
    .replace(/\/apps\b/gi,"Central de Comando")
    .replace(/\/renovar\b/gi,"Renovar Bot")
    .trim();
  const banner=String(geral.get("trial_banner")||"").trim();
  const savedButtonLabel=String(geral.get("trial_button_label")||"").trim();
  const buttonLabel=!savedButtonLabel || savedButtonLabel.toLowerCase()==="criar bot de teste" ? "Testar o Bot" : savedButtonLabel.slice(0,80);
  if(savedButtonLabel.toLowerCase()==="criar bot de teste") geral.set("trial_button_label","Testar o Bot");
  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("testegratis_iniciar").setLabel(buttonLabel).setEmoji("🎁").setStyle(ButtonStyle.Primary).setDisabled(geral.get("trial_enabled")===false),
    new ButtonBuilder().setCustomId("testegratis_info").setLabel("Como funciona").setEmoji("ℹ️").setStyle(ButtonStyle.Secondary)
  );
  return makePanel({
    title: `${E.robot} ${title}`,
    description,
    image: /^https?:\/\//i.test(banner)?banner:null,
    sections:[`**Seu teste em 3 passos**\n① Escolha um bot e informe os dados da aplicação.\n② Acompanhe a preparação no tópico privado.\n③ Gerencie o bot na Central de Comando após a conexão ser confirmada.\n\n${E.clock} **Duração:** ${hours}h${geral.get("trial_allow_renew")===false?"":" • renovação disponível"}`],
    rows:[actionRow],
    footer:`-# ${E.sparkles} ${String(geral.get("trial_footer")||"Um teste por bot e por usuário.")}`,
  });
}

// ─── Monta o painel do tópico de teste ───────────────────────────────────────
// extraMemberIds: IDs extras a mencionar (perms + owner) para puxá-los para a thread sem .add()
function buildTesteCarrinhoPanel(user, threadId, extraMemberIds = []) {
  const userId = user.id;
  const E = {
    robot:    getEmoji("robot")    || "🤖",
    arrow:    getEmoji("arrow")    || "➡️",
    wrong:    getEmoji("wrong")    || "❌",
    sparkles: getEmoji("sparkles") || "✨",
    clock:    getEmoji("clock")    || "⏰",
  };

  // Sempre exibe os dois bots principais. O bloqueio de "um teste por produto"
  // continua sendo validado depois da seleção, mas não esconde opções do menu.
  // Isso evita o Valtrexbuxx desaparecer após um teste anterior ou registro legado.
  const builtinOrder = new Map([["valtrex-sallers", 0], ["valtrex-buxx", 1]]);
  const produtos = getAllProdutos().sort((a, b) => {
    const ai = builtinOrder.has(String(a.ID)) ? builtinOrder.get(String(a.ID)) : 99;
    const bi = builtinOrder.has(String(b.ID)) ? builtinOrder.get(String(b.ID)) : 99;
    if (ai !== bi) return ai - bi;
    return String(a.data?.titulo || a.ID).localeCompare(String(b.data?.titulo || b.ID), "pt-BR");
  });

  const options = produtos.slice(0, 25).map(entry => {
    const titulo = entry.data.titulo || entry.ID;
    const desc = entry.data.desc
      ? String(entry.data.desc).slice(0, 100)
      : `Testar o bot ${titulo}`;

    return {
      label: String(titulo).slice(0, 100),
      description: desc,
      value: String(entry.ID),
    };
  });

  const selectRow = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`testegratis_${threadId}_select`)
      .setPlaceholder("Selecione o bot que deseja testar")
      .addOptions(options)
  );

  const cancelRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`testegratis_${threadId}_cancelar`)
      .setLabel("Cancelar")
      .setEmoji(
        E.wrong.match(/<a?:(\w+):(\d+)>/)
          ? { id: E.wrong.match(/<a?:(\w+):(\d+)>/)[2], name: E.wrong.match(/<a?:(\w+):(\d+)>/)[1] }
          : { name: "❌" }
      )
      .setStyle(ButtonStyle.Secondary)
  );

  // Monta linha de menções silenciosas para puxar os membros para a thread
  // sem usar thread.members.add() (que gera a mensagem de sistema indesejada)
  const mentionLine = extraMemberIds.length > 0
    ? " " + extraMemberIds.map(id => `<@${id}>`).join(" ")
    : "";

  return makePanel({
    title: `${E.robot} Central de Testes — Selecione o Bot`,
    description: [
      `Olá, <@${user.id}> ${E.sparkles}${mentionLine}`,
      "",
      `Escolha abaixo qual bot você deseja testar pelo período configurado pelo administrador.`,
      `Após selecionar, você preencherá os dados da sua aplicação.`,
    ].join("\n"),
    rows: [selectRow, cancelRow],
    footer: `-# ${E.clock} Teste gratuito configurável • Apenas uma vez por conta`,
  });
}

// ─── Helper para montar emoji como objeto Discord.js ─────────────────────────
function emojiObj(tag, fallback) {
  const match = tag && tag.match(/<a?:(\w+):(\d+)>/);
  if (match) return { id: match[2], name: match[1], animated: tag.startsWith("<a:") };
  return { name: fallback };
}

async function refreshConfiguredTrialPanel(client) {
  try {
    let channelId=String(geral.get("trial_panel_channel_id")||geral.get("canal_comandos_channel_id")||"").trim();
    let messageId=String(geral.get("trial_panel_msg_id")||"").trim();
    if(!channelId) return false;
    const channel=await client.channels.fetch(channelId).catch(()=>null);
    if(!channel?.messages) return false;

    let message=messageId?await channel.messages.fetch(messageId).catch(()=>null):null;
    if(!message){
      const recent=await channel.messages.fetch({limit:50}).catch(()=>null);
      message=recent?.find?.((m)=>m.author?.id===client.user.id && JSON.stringify(m.components||[]).includes("testegratis_iniciar"))||null;
    }
    if(!message) return false;

    const payload=buildTesteGratisPanel();
    await message.edit({components:payload.components});
    geral.set("trial_panel_channel_id",channel.id);
    geral.set("trial_panel_msg_id",message.id);
    return true;
  }catch(error){
    console.warn("[TESTE] Não foi possível atualizar painel salvo:",error?.message||error);
    return false;
  }
}

// ─── Slash Command ────────────────────────────────────────────────────────────
module.exports = {
  data: new SlashCommandBuilder()
    .setName("teste-gratis")
    .setDescription("Envia o painel configurável de teste grátis no canal")
    .addChannelOption(option =>
      option
        .setName("canal")
        .setDescription("Canal onde o painel será enviado (padrão: canal atual)")
        .setRequired(false)
    ),

  async execute(interaction, client) {
    const isAdmin = isAdminUser(interaction.user.id) || interaction.memberPermissions?.has("Administrator");

    const E = {
      correct: getEmoji("correct") || "✅",
      wrong:   getEmoji("wrong")   || "❌",
      shield:  getEmoji("shield")  || "🛡️",
    };

    if (!isAdmin) {
      return interaction.reply(
        makePanel({
          title: `${E.wrong} Sem permissão`,
          description: "Você não tem permissão para usar este comando.",
          ephemeral: true,
        })
      );
    }

    const canal = interaction.options.getChannel("canal") || interaction.channel;

    await interaction.reply(
      makePanel({
        title: `${E.correct} Painel enviado`,
        description: `O painel de teste grátis foi enviado em ${canal}.`,
        ephemeral: true,
      })
    );

    const sent=await canal.send(buildTesteGratisPanel()).catch(() => null);
    if(sent){
      geral.set("trial_panel_channel_id",canal.id);
      geral.set("trial_panel_msg_id",sent.id);
    }
  },

  // ─── Handler de interações ────────────────────────────────────────────────
  async handleTesteGratisInteractions(interaction) {
    const cid = interaction.customId ?? "";
    // R8.3: o limite vale para todos por padrão, inclusive administradores.
    // Repetição ilimitada de admin causava a impressão de que o teste podia ser
    // resgatado quantas vezes quisesse. O dono pode liberar um novo teste pelo
    // painel quando realmente precisar repetir um deploy.
    const privilegedTester = Boolean(geral.get("trial_admin_bypass") === true) &&
      (isAdminUser(interaction.user?.id) || interaction.memberPermissions?.has?.("Administrator"));

    const E = {
      correct:     getEmoji("correct")     || "✅",
      wrong:       getEmoji("wrong")       || "❌",
      alert:       getEmoji("alert")       || "⚠️",
      clock:       getEmoji("clock")       || "⏰",
      robot:       getEmoji("robot")       || "🤖",
      loading:     getEmoji("loading")     || "⏳",
      arrow:       getEmoji("arrow")       || "➡️",
      sparkles:    getEmoji("sparkles")    || "✨",
      fire:        getEmoji("fire")        || "🔥",
      information: getEmoji("information") || "ℹ️",
      edit:        getEmoji("edit")        || "📝",
      gift:        getEmoji("gift")        || "🎁",
      forbidden:   getEmoji("forbidden")   || "🚫",
    };

    if (cid === "testegratis_info") {
      return interaction.reply(makePanel({
        title: `${E.gift} Como testar um bot`,
        description: "Clique em **Testar o Bot**, escolha o produto e informe nome, servidor e token da aplicação no formulário privado.",
        sections: [
          `**Duração:** ${getTrialHours()}h. O teste é liberado uma vez por bot e por usuário.`,
          "A etapa de hospedagem mostra o progresso. O bot só aparece como online após confirmar sua conexão com o Discord. Se a infraestrutura falhar antes do envio, você poderá tentar novamente.",
        ],
        ephemeral: true,
      }));
    }

    // ── Botão "Iniciar Teste" — cria o tópico ────────────────────────────
    if (cid === "testegratis_iniciar") {
      if (geral.get("trial_enabled") === false) {
        return interaction.reply(makePanel({
          title: `${E.alert} Teste indisponível`,
          description: "Os testes grátis estão temporariamente desativados.",
          ephemeral: true,
        }));
      }
      const maxActive=Math.max(0,Number(geral.get("trial_max_active")||0));
      if (maxActive>0 && countActiveTrials()>=maxActive) {
        return interaction.reply(makePanel({
          title: `${E.alert} Limite de testes atingido`,
          description: "Todos os slots de teste estão ocupados no momento. Tente novamente mais tarde.",
          ephemeral: true,
        }));
      }

      // Verifica se já testou todos os produtos disponíveis
      const todosProdutos = getAllProdutos();
      const produtosNaoTestados = privilegedTester ? todosProdutos : todosProdutos.filter(
        entry => !hasTrialClaim(interaction.user.id, entry.ID)
      );
      if (produtosNaoTestados.length === 0) {
        return interaction.reply(
          makePanel({
            title: `${E.forbidden} Testes esgotados`,
            description: `${E.alert} Você já utilizou o teste grátis de todos os bots disponíveis. Cada bot pode ser testado apenas uma vez por conta.`,
            ephemeral: true,
          })
        );
      }

      // Verifica se há produtos cadastrados
      const produtos = getAllProdutos();
      if (!produtos.length) {
        return interaction.reply(
          makePanel({
            title: `${E.alert} Sem produtos disponíveis`,
            description: "Não há bots disponíveis para teste no momento. Tente novamente mais tarde.",
            ephemeral: true,
          })
        );
      }

      // Verifica se já tem um tópico de teste aberto
      const existing = interaction.channel.threads?.cache.find(
        x => x.name === `🎁・${interaction.user.username}` && !x.archived
      );

      if (existing) {
        return interaction.reply(
          makePanel({
            title: `${E.alert} Tópico já aberto`,
            description: `${E.information} Você já possui um tópico de teste aberto.`,
            rows: [
              new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setLabel("Ir para o tópico")
                  .setURL(existing.url)
                  .setStyle(ButtonStyle.Link)
              ),
            ],
            ephemeral: true,
          })
        );
      }

      // Responde ao usuário informando que está criando
      await interaction.reply(
        makePanel({
          title: `${E.loading} Criando tópico`,
          description: "Preparando seu tópico de teste...",
          ephemeral: true,
        })
      );

      // Cria o tópico privado de teste no canal atual
      // O canal precisa ser um canal de texto que suporte threads
      let thread = null;
      try {
        thread = await interaction.channel.threads.create({
          name: `🎁・${interaction.user.username}`,
          autoArchiveDuration: 1440, // 24h antes de arquivar automaticamente
          type: ChannelType.PrivateThread,
          reason: `Tópico de teste grátis — ${interaction.user.tag}`,
        });
      } catch {
        // Fallback: tenta criar como thread pública (caso canal não suporte private)
        try {
          // Envia uma mensagem inicial para poder criar thread a partir dela
          const seedMsg = await interaction.channel.send({
            content: `${E.loading}`,
            flags: MessageFlags.SuppressNotifications,
          }).catch(() => null);

          if (seedMsg) {
            thread = await seedMsg.startThread({
              name: `🎁・${interaction.user.username}`,
              autoArchiveDuration: 1440,
            }).catch(() => null);
            // Deleta a mensagem semente
            await seedMsg.delete().catch(() => {});
          }
        } catch {}
      }

      if (!thread) {
        return interaction.editReply(
          makePanel({
            title: `${E.wrong} Erro`,
            description: `${E.alert} Não foi possível criar o tópico de teste. Verifique se o canal suporta tópicos e se o bot tem permissão.`,
            ephemeral: true,
          })
        ).catch(() => {});
      }

      // Coleta todos os IDs extras (perms + owner) para mencionar na primeira mensagem
      // Mencionar um usuário numa thread é suficiente para adicioná-lo sem gerar
      // a mensagem de sistema "X adicionou Y ao tópico"
      const permUserIds = getAllPermUserIds();
      const ownerId = geral.get("owner");
      const extraIds = [...new Set([
        ...permUserIds,
        ...(ownerId ? [ownerId] : []),
      ])].filter(id => id !== interaction.user.id); // usuário já está mencionado no painel

      // Salva no banco para controle
      carrinhos.set(`${thread.id}.status`, "teste_aguardando");
      carrinhos.set(`${thread.id}.userId`, interaction.user.id);
      carrinhos.set(`${thread.id}.tipo`, "teste");

      // Atualiza resposta ephemeral com link para o tópico
      await interaction.editReply(
        makePanel({
          title: `${E.correct} Tópico criado`,
          description: `${E.sparkles} **Seu tópico de teste foi aberto!**`,
          rows: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setLabel("Ir para o tópico")
                .setEmoji(emojiObj(E.arrow, "➡️"))
                .setURL(thread.url)
                .setStyle(ButtonStyle.Link)
            ),
          ],
          ephemeral: true,
        })
      ).catch(() => {});

      // Envia o painel de seleção de bot dentro do tópico
      // As menções de extraIds dentro do painel puxam os membros para a thread
      // automaticamente, sem a mensagem de sistema indesejada
      await thread.send(
        buildTesteCarrinhoPanel(interaction.user, thread.id, extraIds)
      ).catch(() => {});

      return;
    }

    // ── Select Menu dentro do tópico: bot selecionado ─────────────────────
    if (cid.startsWith("testegratis_") && cid.endsWith("_select")) {
      const threadId = cid.split("_")[1];

      const productId = interaction.values?.[0];

      // Verifica novamente (proteção por produto)
      if (!privilegedTester && productId && hasTrialClaim(interaction.user.id, productId)) {
        return interaction.update(
          makePanel({
            title: `${E.forbidden} Bot já testado`,
            description: `${E.alert} Você já utilizou o teste grátis deste bot. Volte ao menu e escolha o outro bot disponível.`,
          })
        );
      }

      if (!productId || !produto.has(productId)) {
        return interaction.update(
          makePanel({
            title: `${E.wrong} Produto inválido`,
            description: `${E.alert} O bot selecionado não foi encontrado. Tente novamente.`,
          })
        );
      }

      // Salva o produto selecionado no carrinho
      carrinhos.set(`${threadId}.productId`, productId);

      // Mostra confirmação + botão para preencher dados
      const infoProduto = produto.get(productId) || {};
      const titulo = infoProduto.titulo || productId;

      await interaction.update(
        makePanel({
          title: `${E.correct} Bot Selecionado`,
          description: [
            `${E.sparkles} Ótima escolha! Você selecionou o **${titulo}**.`,
            "",
            `${E.information} Clique em **Preencher Dados** para informar o nome da aplicação, ID do servidor e token do bot.`,
            `Após isso, seu bot será hospedado pelo período configurado pelo administrador automaticamente.`,
          ].join("\n"),
          sections: [
            [
              `${E.robot} **Produto:** ${titulo}`,
              `${E.clock} **Duração:** ${getTrialHours()} hora(s)`,
              `${E.gift} **Plano:** Teste Grátis`,
            ].join("\n"),
          ],
          rows: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`testegratis_${threadId}_${productId}_dados`)
                .setLabel("Preencher Dados")
                .setEmoji(emojiObj(E.edit, "📝"))
                .setStyle(ButtonStyle.Secondary),
              new ButtonBuilder()
                .setCustomId(`testegratis_${threadId}_cancelar`)
                .setLabel("Cancelar")
                .setEmoji(emojiObj(E.wrong, "❌"))
                .setStyle(ButtonStyle.Secondary)
            ),
          ],
          footer: `-# ${E.information} Clique em Preencher Dados para continuar`,
        })
      ).catch(() => {});

      return;
    }

    // ── Botão "Preencher Dados" — abre o modal ────────────────────────────
    if (cid.startsWith("testegratis_") && cid.endsWith("_dados")) {
      // formato: testegratis_THREADID_PRODUCTID_dados
      const parts = cid.split("_");
      const threadId  = parts[1];
      const productId = parts.slice(2, -1).join("_"); // suporta IDs com underscores

      const modal = new ModalBuilder()
        .setCustomId(`testegratis_modalsubmit_${threadId}_${productId}`)
        .setTitle("Dados da Aplicação");

      const nomeInput = new TextInputBuilder()
        .setCustomId("nome")
        .setLabel("Nome da aplicação")
        .setPlaceholder("Nome desejado para sua aplicação")
        .setRequired(true)
        .setStyle(TextInputStyle.Short);

      const serverInput = new TextInputBuilder()
        .setCustomId("server")
        .setLabel("ID do Servidor")
        .setPlaceholder("123456789012345678")
        .setRequired(true)
        .setStyle(TextInputStyle.Short);

      const tokenInput = new TextInputBuilder()
        .setCustomId("token")
        .setLabel("Token do bot")
        .setPlaceholder("Cole aqui o token do seu bot")
        .setRequired(true)
        .setStyle(TextInputStyle.Paragraph);

      modal.addComponents(
        new ActionRowBuilder().addComponents(nomeInput),
        new ActionRowBuilder().addComponents(serverInput),
        new ActionRowBuilder().addComponents(tokenInput)
      );

      return interaction.showModal(modal);
    }

    // ── Botão Cancelar — arquiva/deleta o tópico ──────────────────────────
    if (cid.startsWith("testegratis_") && cid.endsWith("_cancelar")) {
      const threadId = cid.split("_")[1];
      carrinhos.delete(threadId);
      try {
        // Tenta deletar se for thread privada, ou arquivar se não puder deletar
        await interaction.channel.delete();
      } catch {
        try { await interaction.channel.setArchived(true); } catch {}
      }
      return;
    }

    // ── Modal Submit — hospeda o bot por 24h ──────────────────────────────
    if (cid.startsWith("testegratis_modalsubmit_")) {
      // formato: testegratis_modalsubmit_THREADID_PRODUCTID
      const rest = cid.replace("testegratis_modalsubmit_", "");
      const firstUnderscore = rest.indexOf("_");
      const threadId  = rest.slice(0, firstUnderscore);
      const productId = rest.slice(firstUnderscore + 1);

      // Proteção final contra duplo uso do mesmo produto
      if (!privilegedTester && hasTrialClaim(interaction.user.id, productId)) {
        return interaction.reply(
          makePanel({
            title: `${E.forbidden} Bot já testado`,
            description: `${E.alert} Você já utilizou o teste grátis deste bot anteriormente.`,
            ephemeral: true,
          })
        );
      }

      const nome     = interaction.fields.getTextInputValue("nome");
      const serverId = interaction.fields.getTextInputValue("server");
      const botToken = interaction.fields.getTextInputValue("token");

      const comprasHandler = require("../events/interactionCreate/compras.js");

      if (typeof comprasHandler.createHostedApp !== "function") {
        return interaction.reply(
          makePanel({
            title: `${E.wrong} Erro de configuração`,
            description: [
              `${E.alert} A função de hospedagem não está acessível em \`compras.js\`.`,
              "",
              "Certifique-se de que o `compras.js` exporta `createHostedApp`:",
              "```js\nmodule.exports.createHostedApp = createHostedApp;\n```",
            ].join("\n"),
            ephemeral: true,
          })
        );
      }

      // Reserva de forma atômica antes de iniciar o deploy. Assim dois cliques,
      // dois tópicos ou duas requisições simultâneas não criam testes extras.
      // A tentativa fica registrada mesmo se a infraestrutura falhar; o dono
      // pode liberar um novo teste pelo painel quando for necessário.
      if (!privilegedTester && !reserveTrial(interaction.user.id, productId, {
        threadId: String(threadId || ""),
        hours: getTrialHours(),
      })) {
        return interaction.reply(
          makePanel({
            title: `${E.forbidden} Teste já utilizado`,
            description: `${E.alert} Você já resgatou o teste grátis deste bot. Cada bot pode ser testado apenas uma vez por conta.`,
            ephemeral: true,
          })
        ).catch(() => {});
      }

      const result = await comprasHandler.createHostedApp({
        interaction,
        client: interaction.client,
        productId,
        nome,
        serverId,
        botToken,
        isFree: true,
        durationDays: 0,
        durationMinutes: getTrialMinutes(),
        planLabel: `Teste grátis ${getTrialHours()}h`,
      });

      if (!privilegedTester) {
        updateTrialClaim(interaction.user.id, productId, result?.ok
          ? { status: "active", appId: String(result.appId || "") }
          : { status: "failed", retryable: result?.error?.noRemoteWrite === true,
              errorCode: String(result?.error?.code || "HOST_DEPLOY_FAILED").replace(/[^A-Z0-9_]/gi, "").slice(0, 48) });
      }

      if (result?.ok) {
        carrinhos.delete(threadId);
        // O tópico serviu apenas para coletar os dados do teste. A Central de
        // Comando continua disponível para gerir ou renovar o bot.
        if (interaction.channel?.isThread?.()) {
          await interaction.channel.setArchived(true, "Bot de teste criado").catch(error =>
            console.warn("[TESTE] Não foi possível arquivar o tópico:", error?.message || error));
        }
      }
      return;
    }

    return false;
  },
  refreshConfiguredTrialPanel,
};
