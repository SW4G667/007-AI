// src/slashCommands/registrarapp.js
// Vincula uma aplicação existente ao manager após verificar a API da hospedagem.
const {
  SlashCommandBuilder,
  PermissionFlagsBits,
} = require("discord.js");

const {
  apps,
  appsuser,
  infoapps,
  expiracao,
  perms,
} = require("../../src/functions/databases.js");

const moment = require("moment");
const shardcloud = require("../functions/shardcloud");
const health = require("../functions/botHealth");
const { getEmoji } = require("../functions/emojis.js");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("registrar-app")
    .setDescription("Registra manualmente uma aplicação no banco de dados")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((opt) =>
      opt
        .setName("appid")
        .setDescription("ID da aplicação (ex: 6ea686cd-9288-4a01-ae8a-22d76ad7a324)")
        .setRequired(true)
    )
    .addUserOption((opt) =>
      opt
        .setName("usuario")
        .setDescription("Usuário dono da aplicação")
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("nome")
        .setDescription("Nome da aplicação")
        .setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt
        .setName("dias")
        .setDescription("Dias de expiração a partir de hoje (ex: 30)")
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(3650)
    )
    .addStringOption((opt) =>
      opt
        .setName("produto")
        .setDescription("ID do produto (ex: Vendas V2) — opcional")
        .setRequired(false)
    )
    .addIntegerOption(opt => opt.setName("api").setDescription("Número da API onde o bot já existe (1–16)").setMinValue(1).setMaxValue(16).setRequired(false)),

  async execute(interaction) {
    try {
      if (!perms.has(interaction.user.id)) {
        return await interaction.reply({
          content: `${getEmoji("wrong") || "❌"} **Você não possui permissão para usar este comando.**`,
          ephemeral: true,
        });
      }

      const appId    = interaction.options.getString("appid").trim();
      const usuario  = interaction.options.getUser("usuario");
      const nome     = interaction.options.getString("nome").trim();
      const dias     = interaction.options.getInteger("dias");
      const produto  = interaction.options.getString("produto") || "manual";

      if (apps.has(appId)) return interaction.reply({ content: "Essa aplicação já está cadastrada. Use os comandos de renovação ou ajuste de prazo.", ephemeral: true });
      await interaction.deferReply({ ephemeral: true });
      const slot = interaction.options.getInteger("api") || 1;
      const auth = shardcloud.getTokenForSlot(slot);
      if (!auth) throw new Error("A API de hospedagem selecionada não está configurada.");
      const remote = await shardcloud.getApp(appId, { token: auth.token });
      const remoteInfo = remote?.app || remote || {};
      const heartbeat = health.parseHeartbeat(await shardcloud.readFile(appId, health.FILE, { token: auth.token }).catch(() => ""));

      // Calcula expiração
      const expiraEm = moment().add(dias, "days");
      const expiraUnix = Math.floor(expiraEm.valueOf() / 1000);

      // Salva em Apps.json
      apps.set(appId, appId);

      // Salva em AppsUsers.json
      let userApps = appsuser.get(usuario.id) || [];
      if (!Array.isArray(userApps)) {
        try { userApps = JSON.parse(userApps); } catch { userApps = []; }
        if (!Array.isArray(userApps)) userApps = [];
      }
      if (!userApps.includes(appId)) userApps.push(appId);
      appsuser.set(usuario.id, userApps);

      // Salva em InfoApps.json
      infoapps.set(`${appId}.id`,        appId);
      infoapps.set(`${appId}.nome`,      nome);
      infoapps.set(`${appId}.idproduto`, produto);
      infoapps.set(`${appId}.owner`,     usuario.id);
      infoapps.set(`${appId}.cliente`,   usuario.id);
      infoapps.set(`${appId}.tipo`,      "pago");
      infoapps.set(`${appId}.plano`,     "Mensal");
      infoapps.set(`${appId}.provedor`, "shardcloud");
      infoapps.set(`${appId}.provider`, "shardcloud");
      infoapps.set(`${appId}.providerSlot`, slot);
      infoapps.set(`${appId}.shardSlot`, slot);
      infoapps.set(`${appId}.remoteAppId`, appId);
      infoapps.set(`${appId}.ram`, Number(remoteInfo.ram || 350));
      if (heartbeat?.botId) infoapps.set(`${appId}.botId`, heartbeat.botId);
      if (heartbeat?.nonce) infoapps.set(`${appId}.healthNonce`, heartbeat.nonce);
      infoapps.set(`${appId}.runtimeState`, heartbeat && health.checkHeartbeat(JSON.stringify(heartbeat), heartbeat.botId) ? "online" : "unconfirmed");

      // Salva em Expiracao.json
      expiracao.set(`${appId}.expiracao`,  expiraUnix);
      expiracao.set(`${appId}.dias`,       expiraEm.format("DD/MM/YYYY"));
      expiracao.set(`${appId}.owner`,      usuario.id);
      expiracao.set(`${appId}.avisado`,    "nao");
      expiracao.set(`${appId}.avisado1d`,  false);
      expiracao.set(`${appId}.avisado10h`, false);
      expiracao.set(`${appId}.avisado5h`,  false);

      return await interaction.editReply({
        content:
          `**Aplicação registrada com sucesso!**\n\n` +
          `**ID:** \`${appId}\`\n` +
          `**Dono:** <@${usuario.id}>\n` +
          `**Nome:** ${nome}\n` +
          `**Expira em:** ${expiraEm.format("DD/MM/YYYY")} (${dias} dias)\n\n` +
          `Agora ela vai aparecer no \`/renovar\` e \`/addtempo\`.`,
        ephemeral: true,
      });

    } catch (err) {
      console.error("[ERRO][registrarapp]:", err);
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply({ content: `${getEmoji("wrong") || "❌"} Erro: ${err.message}` }).catch(() => {});
      } else {
        await interaction.reply({ content: `${getEmoji("wrong") || "❌"} Erro: ${err.message}`, ephemeral: true }).catch(() => {});
      }
    }
  },
};