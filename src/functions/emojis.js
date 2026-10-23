"use strict";

// A vitrine e o /panel compartilham este registry. IDs salvos em disco são
// apenas cache: cada início confirma que pertencem à aplicação/servidor atual.
const fs = require("fs");
const { createHash } = require("crypto");
const discordRateLimits = new Map();
const path = require("path");
const fetch = require("./providerFetch.js");

const ROOT = path.resolve(__dirname, "../..");
const DB_PATH = path.join(ROOT, "database/emojis/emojis.json");
const STATE_PATH = path.join(ROOT, "database/emojis/emojis_data.json");
const ASSETS_PATH = path.join(ROOT, "database/emojis/assets");
const TAG = /^<a?:[A-Za-z0-9_]{2,32}:[0-9]{15,22}>$/;
const NAME = /^[A-Za-z0-9_]{2,32}$/;
const MANAGER_PRIORITY = Object.freeze([
  // Controles públicos de compra precisam estar disponíveis primeiro.
  "cart", "search", "image",
  "loading", "cardbox", "time", "commands", "headset", "thunder", "folder", "vscode", "carteira", "negative", "config2", "banco", "ea1", "calendar", "lock", "power", "plus", "minus", "star",
  "chart", "robot", "member", "members", "website", "cloud",
  "science", "paint", "ticket", "link",
  "shield", "embed", "settings", "config", "on", "off", "arrow",
  "correct", "wrong", "reload", "dollar", "wallet", "store", "gift", "information", "sparkles",
  "dir", "clock", "warn", "role", "pix", "edit", "delete",
  "announcement", "bank", "bot",
  // Ícones usados por outras telas. Sem eles, o cache validado devolvia
  // Unicode mesmo quando o arquivo personalizado existia no projeto.
  "alert", "back", "ban", "card", "chevron_arrow", "coin",
  "fire", "forbidden", "gift2", "rocket", "route", "web",
]);

let emojiCache = {};
let verified = false;
let running = null;

function readJSON(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, "utf8")); }
  catch { return {}; }
}

function writeJSON(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temporary, filePath);
}

function loadEmojiCache() {
  // Um ID de outra aplicação pode continuar no arquivo após uma migração. O
  // cache público só é carregado depois da lista remota ser verificada.
  if (!verified) return {};
  const values = readJSON(DB_PATH);
  emojiCache = Object.fromEntries(Object.entries(values).filter(([, value]) => TAG.test(String(value || ""))));
  return emojiCache;
}

function getEmoji(name) {
  const key=String(name || ""); const aliases={negative:"wrong",time:"clock",folder:"dir",banco:"bank",carteira:"wallet"};
  return emojiCache[key] || emojiCache[aliases[key]] || "";
}

// Discord components require an emoji object. Only the verified application
// emoji cache can supply a custom ID; stale or malformed values use Unicode.
function getComponentEmoji(name, fallback, lookup = getEmoji) {
  const value = String(lookup(name) || "");
  const match = /^<(a?):([A-Za-z0-9_]{2,32}):([0-9]{15,22})>$/.exec(value);
  return match
    ? { id: match[3], name: match[2], animated: match[1] === "a" }
    : { name: String(fallback || "▫️") };
}

async function discordRequest(method, endpoint, token, body = null) {
  const response = await fetch(`https://discord.com/api/v10${endpoint}`, { method,
    headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(12000), size: 2000000 });
  let parsed; try { parsed = await response.json(); } catch { parsed = {}; }
  return { status: response.status, body: parsed, headers: Object.fromEntries(response.headers) };
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function requestWithRetry(request, method, endpoint, token, body) {
  let response;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const rateKey = createHash("sha256").update(String(token || "")).digest("hex");
    const blocked = discordRateLimits.get(rateKey);
    if (blocked && blocked.until > Date.now()) return blocked.response;
    response = await request(method, endpoint, token, body);
    if (response?.status !== 429 && !(response?.status >= 500)) return response;
    if (attempt === 3) break;
    const header = Number(response?.headers?.["retry-after"]);
    const seconds = Number(response?.body?.retry_after);
    const waitMs = Math.max(750, Number.isFinite(header) && header > 0
      ? header * 1000 : Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 750 * 2 ** attempt);
    if (response.status === 429) discordRateLimits.set(rateKey, { until: Date.now()+waitMs, response });
    if (waitMs > 15000) return response;
    await sleep(waitMs);
  }
  return response;
}

function listAssets(assetPath) {
  if (!fs.existsSync(assetPath)) return new Map();
  const assets = new Map();
  for (const file of fs.readdirSync(assetPath).sort()) {
    const extension = path.extname(file).toLowerCase();
    const name = file.slice(0, -extension.length);
    if (!NAME.test(name) || ![".png", ".gif"].includes(extension)) continue;
    if (!assets.has(name) || extension === ".gif") assets.set(name, path.join(assetPath, file));
  }
  return assets;
}

function tagFor(item) {
  const id = String(item?.id || "");
  const name = String(item?.name || "");
  return NAME.test(name) && /^[0-9]{15,22}$/.test(id)
    ? `<${item.animated ? "a" : ""}:${name}:${id}>` : "";
}

async function listRemote(request, endpoint, token) {
  const response = await requestWithRetry(request, "GET", endpoint, token);
  if (response?.status !== 200) {
    const error = new Error(`Discord recusou lista de emojis: HTTP ${response?.status || "?"}`);
    error.status = response?.status;
    throw error;
  }
  const items = Array.isArray(response.body) ? response.body : response.body?.items;
  if (!Array.isArray(items)) throw new Error("Lista de emojis inválida na resposta do Discord");
  return new Map(items.filter((item) => tagFor(item)).map((item) => [item.name, item]));
}

async function upload(request, endpoint, token, name, filePath) {
  const data = fs.readFileSync(filePath);
  if (data.length > 256 * 1024) throw new Error(`Asset ${name} excede 256 KiB`);
  const mime = filePath.toLowerCase().endsWith(".gif") ? "image/gif" : "image/png";
  const response = await requestWithRetry(request, "POST", endpoint, token, {
    name, image: `data:${mime};base64,${data.toString("base64")}`,
  });
  if (![200, 201].includes(response?.status) || !tagFor({ ...response.body, name })) {
    throw new Error(`Upload de ${name} recusado: HTTP ${response?.status || "?"}`);
  }
  return { ...response.body, name };
}

async function syncEmojis(botToken, appId, options = {}) {
  if (running) return running;
  running = syncEmojisUnlocked(botToken, appId, options).finally(() => { running = null; });
  return running;
}

async function syncEmojisUnlocked(botToken, appId, options) {
  const request = options.request || discordRequest;
  const dbPath = options.dbPath || DB_PATH;
  const statePath = options.statePath || STATE_PATH;
  const assets = listAssets(options.assetsPath || ASSETS_PATH);
  const guildId = String(options.guildId || "").trim();
  const priority = (options.priority || MANAGER_PRIORITY).filter((name) => assets.has(name));
  if (!String(botToken || "").trim() || !/^[0-9]{15,22}$/.test(String(appId || ""))) {
    throw new Error("Token ou ID da aplicação ausente para sincronizar emojis");
  }
  if (!assets.size) throw new Error("Assets de emojis do Manager ausentes");

  let endpoint = `/applications/${appId}/emojis`;
  let source = "application";
  let remote;
  try {
    remote = await listRemote(request, endpoint, botToken);
  } catch (error) {
    if (!/^[0-9]{15,22}$/.test(guildId)) throw error;
    endpoint = `/guilds/${guildId}/emojis`;
    source = "guild";
    remote = await listRemote(request, endpoint, botToken);
    console.warn(`[Emojis] API da aplicação indisponível; usando servidor configurado (${error.message}).`);
  }

  // O arquivo legado podia conter IDs de outro bot e até uma cópia do token.
  // Nunca usar esses valores sem validação, nem voltar a persistir o token.
  const resolved = {};
  for (const name of assets.keys()) resolved[name] = tagFor(remote.get(name));
  verified = true;
  emojiCache = Object.fromEntries(Object.entries(resolved).filter(([, value]) => value));
  writeJSON(dbPath, resolved);
  writeJSON(statePath, { configured: true, appId: String(appId), source, guildId: source === "guild" ? guildId : "", validatedAt: new Date().toISOString() });

  const errors = [];
  const runNames = async (names) => {
    for (const name of names) {
      if (resolved[name]) continue;
      try {
        const item = await upload(request, endpoint, botToken, name, assets.get(name));
        remote.set(name, item);
        resolved[name] = tagFor(item);
        emojiCache[name] = resolved[name];
        writeJSON(dbPath, resolved);
      } catch (error) {
        errors.push(`${name}: ${error.message}`);
      }
    }
  };
  await runNames(priority);

  // Quando os Application Emojis podem ser lidos mas não criados, tentar
  // apenas os ícones críticos no servidor principal. Sem exclusões.
  if (source === "application" && errors.length && /^[0-9]{15,22}$/.test(guildId)) {
    try {
      const guildEndpoint = `/guilds/${guildId}/emojis`;
      const guild = await listRemote(request, guildEndpoint, botToken);
      for (const name of priority.filter((key) => !resolved[key])) {
        try {
          const item = guild.get(name) || await upload(request, guildEndpoint, botToken, name, assets.get(name));
          resolved[name] = tagFor(item);
          emojiCache[name] = resolved[name];
        } catch (error) { errors.push(`${name} (servidor): ${error.message}`); }
      }
      writeJSON(dbPath, resolved);
    } catch (error) { errors.push(`servidor: ${error.message}`); }
  }

  const report = {
    priorityReady: priority.filter((name) => Boolean(resolved[name])).length,
    priorityTotal: priority.length, totalAssets: assets.size, source,
    errors,
  };
  console.info(`[Emojis] /panel: ${report.priorityReady}/${report.priorityTotal} personalizados; origem ${source}.`);
  if (errors.length) console.warn(`[Emojis] ${errors.length} falha(s) prioritária(s): ${errors.slice(0, 3).join(" | ")}`);
  if (options.syncAll === true) {
    await runNames([...assets.keys()].filter((name) => !priority.includes(name)));
  }
  report.totalReady = Object.values(resolved).filter(Boolean).length;
  if (errors.length) console.warn(`[Emojis] Concluído ${report.totalReady}/${assets.size}; ${errors.length} falha(s).`);
  return report;
}

module.exports = { syncEmojis, loadEmojiCache, getEmoji, getComponentEmoji, MANAGER_PRIORITY,
  get E() { return emojiCache; } };
