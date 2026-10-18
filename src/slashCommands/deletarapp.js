// commands/deleteapp.js
const { SlashCommandBuilder } = require("discord.js");
const shardcloud = require("../../src/functions/shardcloud.js");
const {
  CAMPOSCLOUD_API_BASE,
  getCamposCloudToken,
  requestLegacyResult,
} = require("../../src/functions/camposcloud.js");

const {
  geral,
  apps,
  appsuser,
  expiracao,
  infoapps,
  perms,
} = require("../../src/functions/databases.js");

const { deletedAppCard, errorCard, progressCard } = require("../functions/tempoNotify.js");


function getCamposCloudApiKey() {
  try {
    return String(
      getCamposCloudToken() ||
      process.env.CAMPOSCLOUD_API_KEY ||
      (typeof geral?.get === "function" ? geral.get("camposcloud_token") : null) ||
      (typeof geral?.get === "function" ? geral.get("camposcloud_api_key") : null) ||
      (typeof geral?.get === "function" ? geral.get("apikey") : null) ||
      ""
    ).trim();
  } catch {
    return "";
  }
}

function hasPerm(userId) {
  try {
    if (!perms) return false;

    if (typeof perms.has === "function") return perms.has(userId);
    if (typeof perms.get === "function") return Boolean(perms.get(userId));

    if (typeof perms === "object") {
      return Boolean(perms[userId]);
    }

    return false;
  } catch {
    return false;
  }
}

function safeAppsAll(appsDb) {
  try {
    if (!appsDb) return [];

    if (typeof appsDb.all === "function") {
      const rows = appsDb.all();
      return Array.isArray(rows) ? rows : [];
    }

    if (Array.isArray(appsDb)) {
      return appsDb;
    }

    if (typeof appsDb === "object") {
      return Object.entries(appsDb).map(([ID, data]) => ({ ID, data }));
    }

    return [];
  } catch {
    return [];
  }
}

function safeAppsUserAll(appsuserDb) {
  try {
    if (!appsuserDb) return [];

    if (typeof appsuserDb.all === "function") {
      const rows = appsuserDb.all();
      return Array.isArray(rows) ? rows : [];
    }

    if (Array.isArray(appsuserDb)) {
      return appsuserDb;
    }

    if (typeof appsuserDb === "object") {
      return Object.entries(appsuserDb).map(([ID, data]) => ({ ID, data }));
    }

    return [];
  } catch {
    return [];
  }
}

function safeDbHas(db, key) {
  try {
    if (!db) return false;

    if (typeof db.has === "function") return db.has(key);
    if (typeof db.get === "function") return db.get(key) != null;

    if (typeof db === "object") {
      return Object.prototype.hasOwnProperty.call(db, key);
    }

    return false;
  } catch {
    return false;
  }
}

function safeDbGet(db, key, fallback = null) {
  try {
    if (!db) return fallback;

    if (typeof db.get === "function") {
      const value = db.get(key);
      return value == null ? fallback : value;
    }

    if (typeof db === "object") {
      return db[key] == null ? fallback : db[key];
    }

    return fallback;
  } catch {
    return fallback;
  }
}

function safeDbSet(db, key, value) {
  try {
    if (!db) return false;

    if (typeof db.set === "function") {
      db.set(key, value);
      return true;
    }

    if (typeof db === "object") {
      db[key] = value;
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

function safeDbDelete(db, key) {
  try {
    if (!db) return false;

    if (typeof db.delete === "function") {
      db.delete(key);
      return true;
    }

    if (typeof db === "object") {
      delete db[key];
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

function removeAppFromAppsUserEverywhere(appsuserDb, appId) {
  try {
    const records = safeAppsUserAll(appsuserDb);
    const targetId = String(appId);

    const canSet = typeof appsuserDb?.set === "function";
    const canGet = typeof appsuserDb?.get === "function";

    if (canSet && canGet) {
      for (const rec of records) {
        const userKey = String(rec?.ID ?? rec?.id ?? "");
        if (!userKey) continue;

        const current = appsuserDb.get(userKey);
        if (!current) continue;

        if (Array.isArray(current)) {
          const next = current.filter((x) => String(x) !== targetId);
          if (next.length !== current.length) {
            appsuserDb.set(userKey, next);
          }
          continue;
        }

        if (typeof current === "object") {
          const clone = { ...current };
          let changed = false;

          for (const [k, v] of Object.entries(clone)) {
            if (Array.isArray(v)) {
              const filtered = v.filter((x) => String(x) !== targetId);
              if (filtered.length !== v.length) {
                clone[k] = filtered;
                changed = true;
              }
            } else if (String(v) === targetId) {
              delete clone[k];
              changed = true;
            }
          }

          if (changed) {
            appsuserDb.set(userKey, clone);
          }
        }
      }

      return;
    }

    if (appsuserDb && typeof appsuserDb === "object") {
      for (const [userKey, current] of Object.entries(appsuserDb)) {
        if (!current) continue;

        if (Array.isArray(current)) {
          appsuserDb[userKey] = current.filter((x) => String(x) !== targetId);
          continue;
        }

        if (typeof current === "object") {
          for (const [k, v] of Object.entries(current)) {
            if (Array.isArray(v)) {
              current[k] = v.filter((x) => String(x) !== targetId);
            } else if (String(v) === targetId) {
              delete current[k];
            }
          }
        }
      }
    }
  } catch (e) {
    console.warn("[deleteapp] Falha ao remover appId do appsuser:", e?.message || e);
  }
}

async function camposcloudRequest(method, endpoint, data = undefined, extraConfig = {}) {
  const apiKey = getCamposCloudApiKey();
  if (!apiKey) throw new Error("Token da CamposCloud não configurado.");

  const params = new URLSearchParams(extraConfig.params || {}).toString();
  const url = `${CAMPOSCLOUD_API_BASE}${endpoint}${params ? `?${params}` : ""}`;
  const result = await requestLegacyResult(url, {
    method: String(method || "GET").toUpperCase(),
    body: data,
    token: apiKey,
    headers: extraConfig.headers,
  });

  if (result.ok) return result.body;
  const message = String(result.body?.message || result.body?.error || `CamposCloud HTTP ${result.status}`);
  if (result.status === 404 || message.toUpperCase().includes("NOT_FOUND")) {
    throw new Error("APP_NOT_FOUND");
  }
  throw new Error(message);
}

async function listCamposCloudApps() {
  const data = await camposcloudRequest("get", "/apps");
  return Array.isArray(data) ? data : [];
}

async function resolveCamposCloudAppId(appId) {
  const wanted = String(appId || "").trim();
  if (!wanted) throw new Error("APP_NOT_FOUND");

  const allApps = await listCamposCloudApps();

  const found = allApps.find((item) => {
    const candidates = [
      item?._id,
      item?.app?._id,
      item?.app?.id,
      item?.id,
      item?.app_id,
      item?.app?.app_id,
    ]
      .map((x) => String(x || "").trim())
      .filter(Boolean);

    return candidates.includes(wanted);
  });

  if (!found) {
    throw new Error("APP_NOT_FOUND");
  }

  return String(found?._id || found?.app?._id || found?.app?.id || found?.id || wanted);
}

async function deleteCamposCloudApp(appId) {
  const resolvedId = await resolveCamposCloudAppId(appId);
  return await camposcloudRequest("delete", `/apps/${encodeURIComponent(resolvedId)}`);
}



module.exports = {
  data: new SlashCommandBuilder()
    .setName("delete-app")
    .setDescription("Delete alguma aplicação")
    .addStringOption((opt) =>
      opt
        .setName("appid")
        .setDescription("Qual ID da aplicação?")
        .setRequired(true)
        .setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    try {
      if (!hasPerm(interaction.user.id)) {
        return await interaction.respond([
          {
            name: "Você não possui permissão para utilizar este comando",
            value: "no-perms",
          },
        ]);
      }

      const focused = String(interaction.options.getFocused() || "").toLowerCase();

      const allApps = safeAppsAll(apps)
        .map((a) => {
          const id = String(a?.ID ?? a?.id ?? a ?? "");
          return { id };
        })
        .filter((a) => a.id && a.id.toLowerCase().includes(focused))
        .slice(0, 25);

      if (!allApps.length) {
        return await interaction.respond([
          {
            name: "Nenhuma aplicação registrada foi encontrada",
            value: "no-apps",
          },
        ]);
      }

      const choices = allApps.map((a) => {
        const nome =
          safeDbGet(infoapps, `${a.id}.nome`, null) ||
          safeDbGet(infoapps, `${a.id}.name`, null) ||
          safeDbGet(infoapps, a.id, {})?.nome ||
          "Sem nome";

        return {
          name: `Nome: ${String(nome).slice(0, 60)} | ID: ${a.id}`.slice(0, 100),
          value: a.id,
        };
      });

      return await interaction.respond(choices);
    } catch (err) {
      console.error("[deleteapp] Autocomplete falhou:", err);

      try {
        return await interaction.respond([
          {
            name: "Erro no autocomplete",
            value: "err",
          },
        ]);
      } catch {
        return;
      }
    }
  },

  async execute(interaction) {
    try {
      if (!hasPerm(interaction.user.id)) {
        return await interaction.reply({
          ...errorCard({
            title: "Sem permissões",
            description: "Você não possui permissão para utilizar este comando.",
          }),
          ephemeral: true,
        });
      }

      const appid = interaction.options.getString("appid");

      if (!appid || ["no-apps", "no-perms", "err"].includes(appid)) {
        return await interaction.reply({
          ...errorCard({
            title: "AppID inválido",
            description: "O ID da aplicação informado é inválido.",
          }),
          ephemeral: true,
        });
      }

      const exists = safeDbHas(apps, appid);

      if (!exists) {
        return await interaction.reply({
          ...errorCard({
            title: "Aplicação inválida",
            description: "Esta aplicação não existe no banco.",
          }),
          ephemeral: true,
        });
      }

      const appName =
        safeDbGet(infoapps, `${appid}.nome`, null) ||
        safeDbGet(infoapps, `${appid}.name`, null) ||
        "Sem nome";

      const provider =
        safeDbGet(infoapps, `${appid}.provedor`, null) ||
        safeDbGet(infoapps, `${appid}.provider`, null) ||
        "shardcloud";

      await interaction.deferReply({ ephemeral: true });
      await interaction.editReply(
        progressCard({
          title: "Removendo aplicação...",
          description: `Apagando aplicação em ${provider} e limpando database...`,
        })
      );

      let deletedOnProvider = false;
      let apiDeletedId = null;
      let localCleanupCount = 0;

      try {
        if (String(provider).toLowerCase() === "shardcloud") {
          const slot = Number(
            safeDbGet(infoapps, `${appid}.shardSlot`, null) ||
            safeDbGet(infoapps, `${appid}.providerSlot`, 1) ||
            1
          );
          const auth = shardcloud.getTokenForSlot(slot);
          if (!auth?.token) throw new Error(`API da ShardCloud do slot ${slot} não configurada.`);
          const remoteId = String(
            safeDbGet(infoapps, `${appid}.remoteAppId`, "") ||
            safeDbGet(infoapps, `${appid}.shardcloudAppId`, "") ||
            appid
          ).trim();
          await shardcloud.deleteApp(remoteId, { token: auth.token });
          apiDeletedId = remoteId;
          deletedOnProvider = true;
        } else {
          // Compatibilidade com aplicações antigas que ainda estejam na CamposCloud.
          const apiResponse = await deleteCamposCloudApp(String(appid));
          apiDeletedId = apiResponse?.response?.id || apiResponse?.id || apiResponse?.app?.id || null;
          deletedOnProvider = true;
        }
      } catch (err) {
        const status = Number(err?.status || err?.response?.status || 0);
        const msg = String(err?.message || "");
        if (status === 404 || msg === "APP_NOT_FOUND" || /not[_ -]?found|não encontrada/i.test(msg)) {
          deletedOnProvider = false;
        } else {
          throw err;
        }
      }

      if (safeDbHas(apps, String(appid))) {
        if (safeDbDelete(apps, String(appid))) localCleanupCount++;
      }

      if (safeDbHas(infoapps, String(appid))) {
        if (safeDbDelete(infoapps, String(appid))) localCleanupCount++;
      }

      if (safeDbHas(expiracao, String(appid))) {
        if (safeDbDelete(expiracao, String(appid))) localCleanupCount++;
      }

      if (safeDbHas(expiracao, `${appid}.expiracao`)) {
        if (safeDbDelete(expiracao, `${appid}.expiracao`)) localCleanupCount++;
      }

      removeAppFromAppsUserEverywhere(appsuser, String(appid));

      try {
        const allAppsLocal = safeAppsAll(apps);
        const stillExists = allAppsLocal.some((a) => String(a?.ID ?? a?.id ?? a) === String(appid));

        if (stillExists) {
          safeDbDelete(apps, String(appid));
        }
      } catch {}

      return await interaction.editReply(
        deletedAppCard({
          appName,
          appId: appid,
          provider,
          deletedOnCamposCloud: deletedOnProvider,
          deletedOnProvider,
          apiDeletedId,
          localCleanupCount,
        })
      );
    } catch (err) {
      console.error("[deleteapp] Erro ao apagar aplicação:", err);

      const msg = err?.message
        ? `\`${String(err.message).slice(0, 1500)}\``
        : "`Erro desconhecido`";

      const errorPayload = errorCard({
        title: "Erro ao apagar aplicação",
        description: `Erro ao apagar a aplicação: ${msg}`,
      });

      try {
        if (interaction.deferred || interaction.replied) {
          return await interaction.editReply(errorPayload);
        }

        return await interaction.reply({ ...errorPayload, ephemeral: true });
      } catch (e) {
        console.error("[deleteapp] Falha ao enviar/editar reply de erro:", e);
        return;
      }
    }
  },
};
