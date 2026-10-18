const {
  SlashCommandBuilder,
  PermissionFlagsBits
} = require("discord.js");

const {
  geral,
  produto,
  apps,
  appsuser,
  expiracao,
  infoapps,
  perms
} = require("../../src/functions/databases.js");

const moment = require("moment");
const { addedCard, errorCard } = require("../functions/tempoNotify.js");
const { getCamposCloudToken, listApplications } = require("../functions/camposcloud.js");

// ── Notificação por DM ao dono da aplicação ──────────────────────────
function getAppOwnerId(appid) {
  return (
    infoapps.get(`${appid}.owner`) ||
    infoapps.get(`${appid}.cliente`) ||
    expiracao.get(`${appid}.owner`) ||
    null
  );
}

async function notifyOwnerDM(client, appid, { nomeApp, dias, novaData }) {
  try {
    const ownerId = getAppOwnerId(appid);
    if (!ownerId) return false;

    const user = await client.users.fetch(ownerId);
    await user.send(
      addedCard({
        appName: nomeApp,
        appId: appid,
        dias,
        novaDataUnix: novaData.unix(),
      })
    );
    return true;
  } catch {
    // DMs fechadas ou usuário não encontrado — ignora silenciosamente
    return false;
  }
}

// ── CamposCloud sync ─────────────────────────────────────────────────
async function syncAllAppsFromCamposCloud() {
  try {
    const token = String(
      getCamposCloudToken() ||
      geral.get("camposcloud_token") ||
      geral.get("camposcloud_api_key") ||
      geral.get("apikey") ||
      process.env.CAMPOSCLOUD_API_KEY ||
      ""
    ).trim();

    console.log("[CAMPOSCLOUD/addtempo] token presente:", !!token);
    if (!token) {
      console.error("[CAMPOSCLOUD/addtempo] Token não encontrado.");
      return;
    }

    const lista = await listApplications({ token });

    for (const app of lista) {
      const appId   = String(app?.id || app?.app_id || "").trim();
      const ownerId = String(app?.owner_id || app?.user_id || app?.cliente || "").trim();
      const nome    = String(app?.name || app?.display_name || app?.nome || "Sem nome").trim();

      if (!appId) continue;

      if (!apps.has(appId)) apps.set(appId, appId);

      if (ownerId) {
        let userApps = appsuser.get(ownerId) || [];
        if (!Array.isArray(userApps)) {
          try { userApps = JSON.parse(userApps); } catch { userApps = []; }
          if (!Array.isArray(userApps)) userApps = [];
        }
        if (!userApps.includes(appId)) { userApps.push(appId); appsuser.set(ownerId, userApps); }
      }

      if (!infoapps.get(`${appId}.nome`)) {
        infoapps.set(`${appId}.nome`, nome);
        infoapps.set(`${appId}.id`,   appId);
        if (ownerId) { infoapps.set(`${appId}.owner`, ownerId); infoapps.set(`${appId}.cliente`, ownerId); }
      }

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
    console.error("[syncAllAppsFromCamposCloud]", err);
  }
}
// ───────────────────────────────────────────────────────────────────

module.exports = {
  data: new SlashCommandBuilder()
    .setName("add-tempo")
    .setDescription("Adiciona dias a uma aplicação")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((idapp) =>
      idapp
        .setName("appid")
        .setDescription("Informe o ID da aplicação")
        .setRequired(true)
        .setAutocomplete(true)
    )
    .addStringOption((temp) =>
      temp
        .setName("tempo")
        .setDescription("Quantos dias serão adicionados? Ex: 30")
        .setRequired(true)
    ),

  async autocomplete(interaction) {
    try {
      if (!perms.has(interaction.user.id)) {
        return await interaction.respond([
          {
            name: "❌ Você não possui permissão para usar este comando",
            value: "sem-permissao"
          }
        ]);
      }

      // Sincroniza apps da CamposCloud no banco local automaticamente
      await syncAllAppsFromCamposCloud();

      const focused = (interaction.options.getFocused() || "").toString().toLowerCase();

      const encontrados = apps
        .all()
        .filter((x) => x?.ID?.toString().toLowerCase().includes(focused))
        .slice(0, 25);

      if (!encontrados.length) {
        return await interaction.respond([
          {
            name: "📭 Nenhuma aplicação registrada foi encontrada",
            value: "nenhuma-app"
          }
        ]);
      }

      const choices = encontrados.map((info) => {
        const nomeApp = infoapps.get(`${info.ID}.nome`) || "Sem nome";

        return {
          name: `📦 ${nomeApp} | ID: ${info.ID}`,
          value: info.ID.toString()
        };
      });

      await interaction.respond(choices);
    } catch (error) {
      console.error("[ERRO][autocomplete addtempo]:", error);

      if (!interaction.responded) {
        await interaction.respond([
          {
            name: "❌ Erro ao carregar aplicações",
            value: "erro-autocomplete"
          }
        ]).catch(() => {});
      }
    }
  },

  async execute(interaction) {
    try {
      if (!perms.has(interaction.user.id)) {
        return await interaction.reply({
          ...errorCard({
            title: "Sem permissão",
            description: "Você não possui permissão para usar este comando."
          }),
          ephemeral: true
        });
      }

      const appid = interaction.options.getString("appid");
      const tempo = interaction.options.getString("tempo");

      if (
        !tempo ||
        isNaN(tempo) ||
        Number(tempo) < 1 ||
        Number(tempo) > 365
      ) {
        return await interaction.reply({
          ...errorCard({
            title: "Tempo inválido",
            description: "Informe um número entre **1** e **365** dias."
          }),
          ephemeral: true
        });
      }

      if (!apps.has(appid)) {
        return await interaction.reply({
          ...errorCard({
            title: "Aplicação inválida",
            description: "Esta aplicação não existe ou não está registrada."
          }),
          ephemeral: true
        });
      }

      await interaction.reply({
        content: "**Adicionando tempo à aplicação...**",
        ephemeral: true
      });

      const novaData = moment().add(Number(tempo), "days");

      // Grava tudo em UMA única escrita (em vez de 3 separadas) e reseta
      // os campos de ciclo de vida (carência/recuperação/avisos), que podem
      // ter ficado salvos de um vencimento anterior. Isso evita que o loop
      // de expiração (que roda a cada 15s em background) trate a app como
      // ainda estando em carência/expirada logo após a renovação, e reduz
      // a janela de tempo em que uma escrita concorrente pode colidir.
      await setExpiracaoWithRetry(appid, (current) => ({
        ...current,
        expiracao: novaData.unix(),
        dias: novaData.format("DD/MM/YYYY"),
        avisado: "nao",
        status: "active",
        graceUntil: 0,
        recoveryUntil: 0,
        recoverable: false,
        expiredProcessedAt: false,
        finalCleanupDone: false,
        appStopped: false,
        warn_2h: false,
        warn_5m: false,
        warn_grace_0: false
      }));

      const nomeApp = infoapps.get(`${appid}.nome`) || "Aplicação sem nome";

      const dmEnviada = await notifyOwnerDM(interaction.client, appid, {
        nomeApp,
        dias: Number(tempo),
        novaData
      });

      await interaction.editReply(
        addedCard({
          appName: nomeApp,
          appId: appid,
          dias: Number(tempo),
          novaDataUnix: novaData.unix(),
          dmEnviada
        })
      );
    } catch (error) {
      console.error("[ERRO][execute addtempo]:", error);

      const motivo = String(error?.message || error || "Erro desconhecido").slice(0, 300);
      const errorPayload = errorCard({
        title: "Erro ao adicionar tempo",
        description: `Ocorreu um erro ao adicionar tempo à aplicação.\n\`\`\`${motivo}\`\`\``
      });

      if (interaction.replied || interaction.deferred) {
        await interaction.editReply(errorPayload).catch((e) => {
          console.error("[ERRO][execute addtempo] Falha ao editar reply de erro:", e);
        });
      } else {
        await interaction.reply({ ...errorPayload, ephemeral: true }).catch((e) => {
          console.error("[ERRO][execute addtempo] Falha ao enviar reply de erro:", e);
        });
      }
    }
  }
};

// ── Escrita segura no banco de expiração (1 escrita, com retry) ──────
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function setExpiracaoWithRetry(appid, buildUpdate, retries = 3, delayMs = 200) {
  const { expiracao } = require("../../src/functions/databases.js");

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const current = expiracao.get(appid) || {};
      const updated = buildUpdate(current);
      expiracao.set(appid, updated);
      return updated;
    } catch (err) {
      lastErr = err;
      console.error(`[addtempo] Falha ao gravar expiracao (tentativa ${attempt + 1}/${retries + 1}):`, err);
      if (attempt < retries) await sleep(delayMs);
    }
  }
  throw lastErr;
}