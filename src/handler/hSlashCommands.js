"use strict";

const { REST, Routes } = require("discord.js");
const fs = require("fs");
const path = require("path");
const config = require("../../config.json");

function boolEnv(name, fallback = false) {
  const raw = String(process.env[name] ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  return ["1", "true", "yes", "sim", "on"].includes(raw);
}

function compactError(err) {
  const code = err?.code ?? err?.rawError?.code ?? "?";
  const status = err?.status ?? "?";
  const message = err?.rawError?.message || err?.message || String(err);
  return `code=${code} status=${status} ${message}`;
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function withRetry(label, fn, attempts = 4) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return await fn(); }
    catch (error) {
      last = error;
      console.warn(`[Slash] ${label} tentativa ${attempt}/${attempts}: ${compactError(error)}`);
      if (attempt < attempts) await sleep(Math.min(8000, 900 * attempt * attempt));
    }
  }
  throw last;
}

module.exports = (client) => {
  client.handleCommands = (commandsPath) => {
    const fullPath = path.resolve(commandsPath);
    client.commandArray = [];
    client.commands.clear();

    if (!fs.existsSync(fullPath)) {
      console.error(`[Slash] Pasta de comandos não encontrada: ${fullPath}`);
      return;
    }

    const commandFiles = fs.readdirSync(fullPath)
      .filter((file) => file.endsWith(".js"))
      .sort((a, b) => a.localeCompare(b));

    const byName = new Map();

    for (const file of commandFiles) {
      try {
        const modulePath = path.join(fullPath, file);
        delete require.cache[require.resolve(modulePath)];
        const command = require(modulePath);

        if (!command?.data || typeof command.data.toJSON !== "function") {
          console.warn(`[Slash] Ignorado ${file}: módulo sem data/toJSON.`);
          continue;
        }

        const json = command.data.toJSON();
        if (!json?.name) {
          console.warn(`[Slash] Ignorado ${file}: comando sem nome.`);
          continue;
        }

        if (byName.has(json.name)) {
          console.warn(`[Slash] Nome duplicado /${json.name}. Mantendo ${file} e descartando a definição anterior.`);
        }

        byName.set(json.name, { command, json, file });
      } catch (err) {
        console.error(`[Slash] Falha ao carregar ${file}: ${err?.stack || err}`);
      }
    }

    const loaded = [...byName.values()].sort((a, b) => a.json.name.localeCompare(b.json.name));
    for (const item of loaded) {
      client.commands.set(item.json.name, item.command);
      client.commandArray.push(item.json);
    }

    console.log(`[Slash] ${client.commandArray.length} comando(s) carregado(s): ${client.commandArray.map((x) => `/${x.name}`).join(", ")}`);
  };

  async function getRest() {
    const token = String(process.env.DISCORD_TOKEN || config.botToken || "").trim();
    if (!token) throw new Error("DISCORD_TOKEN/botToken ausente.");
    return new REST({ version: "10" }).setToken(token);
  }

  async function syncOneGuild(rest, guildId) {
    if (!guildId) return { ok: false, reason: "guild_id_vazio" };

    // Não tenta registrar em servidor onde o bot não está. Isso evita
    // DiscordAPIError[50001]: Missing Access por ID antigo/desatualizado.
    const guild = client.guilds.cache.get(String(guildId));
    if (!guild) {
      return { ok: false, skipped: true, reason: "manager_nao_esta_no_servidor", guildId: String(guildId) };
    }

    try {
      const route = Routes.applicationGuildCommands(client.application?.id || client.user.id, String(guildId));

      // PUT nesta rota é um BULK OVERWRITE: tudo que não estiver em
      // client.commandArray é removido da guild. Portanto comandos antigos não
      // sobrevivem à sincronização desta aplicação.
      await withRetry(`PUT guild ${guildId}`, () => rest.put(route, { body: client.commandArray }));

      // Confirma com a própria API do Discord que a lista ficou idêntica.
      const remote = await withRetry(`GET guild ${guildId}`, () => rest.get(route));
      const expectedNames = new Set((client.commandArray || []).map((x) => String(x.name)));
      const remoteNames = new Set((Array.isArray(remote) ? remote : []).map((x) => String(x.name)));
      const stale = [...remoteNames].filter((name) => !expectedNames.has(name));
      const missing = [...expectedNames].filter((name) => !remoteNames.has(name));

      if (stale.length || missing.length) {
        const problem = `verificação falhou stale=[${stale.join(",")}] missing=[${missing.join(",")}]`;
        console.error(`[Slash] Guild ${guildId}: ${problem}`);
        return { ok: false, guildId: String(guildId), guildName: guild.name, error: problem, stale, missing };
      }

      console.log(`[Slash] OK guild ${guild.name} (${guildId}) • ${remoteNames.size} comando(s) verificados.`);
      return { ok: true, guildId: String(guildId), guildName: guild.name, commandCount: remoteNames.size };
    } catch (err) {
      console.error(`[Slash] Falha guild ${guildId}: ${compactError(err)}`);
      return { ok: false, guildId: String(guildId), error: compactError(err) };
    }
  }

  async function clearGlobal(rest) {
    try {
      const route = Routes.applicationCommands(client.application?.id || client.user.id);
      await withRetry("limpar comandos globais", () => rest.put(route, { body: [] }));
      const remaining = await withRetry("verificar limpeza global", () => rest.get(route));
      const count = Array.isArray(remaining) ? remaining.length : 0;
      if (count !== 0) {
        console.error(`[Slash] Limpeza global não confirmou: ${count} comando(s) ainda retornados pela API.`);
        return false;
      }
      console.log("[Slash] Comandos globais antigos removidos e verificados pela API.");
      return true;
    } catch (err) {
      console.error(`[Slash] Não foi possível limpar globais: ${compactError(err)}`);
      return false;
    }
  }

  async function syncSlashCommands(options = {}) {
    const rest = await getRest();
    const mode = String(options.mode || process.env.SLASH_MODE || "guild").trim().toLowerCase();
    const clearOldGlobals = options.clearGlobal ?? boolEnv("SLASH_CLEAR_GLOBAL", true);
    const appId = client.application?.id || client.user?.id;

    if (!appId) throw new Error("Application ID ainda indisponível.");

    const result = {
      mode,
      totalCommands: client.commandArray?.length || 0,
      globalsCleared: false,
      guilds: [],
    };

    if (mode === "global") {
      try {
        const route = Routes.applicationCommands(appId);
        await withRetry("PUT global", () => rest.put(route, { body: client.commandArray }));
        const remote = await withRetry("GET global", () => rest.get(route));
        const expected = new Set(client.commandArray.map((x) => String(x.name)));
        const got = new Set((Array.isArray(remote) ? remote : []).map((x) => String(x.name)));
        const missing = [...expected].filter((name) => !got.has(name));
        if (missing.length) throw new Error(`Comandos globais ausentes após sync: ${missing.join(", ")}`);
        console.log(`[Slash] ${got.size} comando(s) global(is) sincronizado(s) e verificado(s).`);
        result.global = true;
      } catch (err) {
        console.error(`[Slash] Falha global: ${compactError(err)}`);
        result.global = false;
        result.globalError = compactError(err);
      }
      return result;
    }

    if (clearOldGlobals) result.globalsCleared = await clearGlobal(rest);

    let guildIds;
    if (Array.isArray(options.guildIds) && options.guildIds.length) {
      guildIds = [...new Set(options.guildIds.map(String).filter(Boolean))];
    } else {
      // Fonte da verdade: servidores em que ESTA instância está conectada.
      // Não usa guild_id antigo do banco para registrar comandos.
      guildIds = [...client.guilds.cache.keys()];
    }

    for (const guildId of guildIds) {
      result.guilds.push(await syncOneGuild(rest, guildId));
    }

    const okCount = result.guilds.filter((x) => x.ok).length;
    const failCount = result.guilds.filter((x) => !x.ok && !x.skipped).length;
    console.log(`[Slash] Sincronização concluída • ${okCount} servidor(es) OK • ${failCount} falha(s).`);
    return result;
  }

  client.syncSlashCommands = syncSlashCommands;

  let initialSyncStarted = false;
  async function runInitialSync() {
    if (initialSyncStarted) return;
    initialSyncStarted = true;
    const delays = [0, 5000, 20000, 60000];
    let lastResult = null;
    for (const delay of delays) {
      if (delay) await sleep(delay);
      try {
        lastResult = await syncSlashCommands();
        const failures = (lastResult.guilds || []).filter((x) => !x.ok && !x.skipped);
        if ((lastResult.mode === "global" && lastResult.global) || (lastResult.mode !== "global" && failures.length === 0)) return;
      } catch (err) {
        console.error(`[Slash] Erro na sincronização inicial: ${compactError(err)}`);
      }
    }
    console.error("[Slash] A sincronização automática terminou com falhas; /sync pode repetir sem reiniciar o Manager.");
  }
  client.once("clientReady", () => void runInitialSync());
  client.once("ready", () => void runInitialSync());

  // Quando o Manager entra em um novo servidor, os comandos aparecem na hora.
  client.on("guildCreate", async (guild) => {
    try {
      await syncSlashCommands({ guildIds: [guild.id], clearGlobal: false, mode: "guild" });
    } catch (err) {
      console.error(`[Slash] Erro ao sincronizar novo servidor ${guild.id}: ${compactError(err)}`);
    }
  });
};
