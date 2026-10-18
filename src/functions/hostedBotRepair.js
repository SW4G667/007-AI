"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const botHealth = require("./botHealth.js");
const { nodeBootstrapSource } = require("./nodeBootstrapSource.js");
const { geral, produto } = require("./databases.js");
const { sourceZipPath } = require("./canonicalSources.js");

function dbGet(db, key, fallback = null) {
  try { return db.get(key) ?? fallback; } catch { return fallback; }
}

function normalizeLanguage(value) {
  return ["python", "py", "python3"].includes(String(value || "").toLowerCase()) ? "python" : "javascript";
}

function sourceForProduct(productId) {
  let fileName = String(dbGet(produto, `${productId}.nomefile`, "") || "").trim();
  if (!fileName) {
    if (String(productId) === "valtrex-buxx") fileName = "SAFE-BOT-ROBUX.zip";
    if (String(productId) === "valtrex-sallers") fileName = "SAFE-BOT-VENDAS-NORMAL.zip";
  }
  if (!fileName) throw new Error(`Produto ${productId} não possui ZIP fonte configurado.`);
  const full = sourceZipPath(fileName);
  return { fileName, full };
}

function updateConfigJson(zip, { token, ownerId, serverId, botId }) {
  const changed = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = String(entry.entryName || "").replace(/\\/g, "/").toLowerCase();
    if (!(name === "config.json" || name.endsWith("/config.json"))) continue;
    try {
      const json = JSON.parse(entry.getData().toString("utf8"));
      if (!json || typeof json !== "object" || Array.isArray(json)) continue;
      if ("botToken" in json) json.botToken = String(token || "");
      if ("token" in json) json.token = String(token || "");
      if ("botID" in json) json.botID = String(botId || "");
      if ("botId" in json) json.botId = String(botId || "");
      if ("clientId" in json) json.clientId = String(botId || "");
      for (const k of ["owner", "ownerId", "owner_id", "cliente", "dono"]) {
        if (k in json) json[k] = String(ownerId || "");
      }
      for (const k of ["server", "serverId", "guildId", "guild"]) {
        if (k in json) json[k] = String(serverId || "");
      }
      if (json.bot && typeof json.bot === "object" && !Array.isArray(json.bot)) {
        if ("token" in json.bot) json.bot.token = String(token || "");
        if ("owner" in json.bot) json.bot.owner = String(ownerId || "");
        if ("id" in json.bot) json.bot.id = String(botId || "");
        for (const k of ["server", "serverId", "guildId"]) {
          if (k in json.bot) json.bot[k] = String(serverId || "");
        }
      }
      zip.updateFile(entry.entryName, Buffer.from(JSON.stringify(json, null, 2), "utf8"));
      changed.push(entry.entryName);
    } catch (_) {}
  }
  return changed;
}

function updateTokenJson(zip, { token, ownerId }) {
  const changed = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = String(entry.entryName || "").replace(/\\/g, "/").toLowerCase();
    if (!(name === "token.json" || name.endsWith("/token.json"))) continue;
    try {
      const json = JSON.parse(entry.getData().toString("utf8"));
      if (!json || typeof json !== "object" || Array.isArray(json)) continue;
      if (Object.prototype.hasOwnProperty.call(json, "token")) json.token = String(token || "");
      for (const k of ["owner", "ownerId", "cliente", "dono"]) {
        if (Object.prototype.hasOwnProperty.call(json, k)) json[k] = String(ownerId || "");
      }
      zip.updateFile(entry.entryName, Buffer.from(JSON.stringify(json, null, 2), "utf8"));
      changed.push(entry.entryName);
    } catch (_) {}
  }
  return changed;
}

function updateInlineAssignments(zip, { token, ownerId }) {
  const changed = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = String(entry.entryName || "").replace(/\\/g, "/").toLowerCase();
    if (!/\.(js|py|env|txt)$/.test(name)) continue;
    try {
      const raw = entry.getData().toString("utf8");
      let text = raw;
      text = text.replace(/^([ \t]*(?:(?:const|let|var)\s+)?token\s*=\s*)(["'`])([^"'`\r\n]*)\2/gim,
        (_, prefix, quote) => prefix + quote + String(token || "") + quote);
      text = text.replace(/^(\s*(?:BOT_TOKEN|TOKEN)\s*=\s*)(?!["'`]).*$/gm, `$1${String(token || "")}`);
      text = text.replace(/^(\s*(?:BOT_TOKEN|TOKEN)\s*=\s*)(["'`])([^"'`\r\n]*)\2/gm,
        (_, prefix, quote) => prefix + quote + String(token || "") + quote);
      // Dono/owner já é corrigido nos JSONs de configuração. Evitamos
      // substituir texto arbitrário em código para não alterar strings de UI.
      if (text !== raw) {
        zip.updateFile(entry.entryName, Buffer.from(text, "utf8"));
        changed.push(entry.entryName);
      }
    } catch (_) {}
  }
  return changed;
}

function injectManagerRuntime(zip, productId, requestedName = "", serverId = "") {
  const profileKey = String(dbGet(produto, `${productId}.profileKey`, "") || "").toLowerCase();
  if (!profileKey) return false;
  const entry = zip.getEntries().find((e) => !e.isDirectory && String(e.entryName || "").replace(/\\/g, "/").toLowerCase() === "manager_runtime.json");
  let runtime = {};
  if (entry) { try { runtime = JSON.parse(entry.getData().toString("utf8")); } catch { runtime = {}; } }
  if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) runtime = {};
  const isRobux = profileKey === "robux";
  const genericName = isRobux ? "Bot Robux" : "Bot de Vendas";
  const configuredName = String(dbGet(geral, isRobux ? "bot_name_robux" : "bot_name_sales", "") || "").trim();
  const cleanConfigured = /^(valtrexbuxx|valtrexsallers)$/i.test(configuredName) ? "" : configuredName;
  runtime.bot_name = String(requestedName || cleanConfigured || genericName).trim().slice(0, 32);
  runtime.server_id = String(serverId || runtime.server_id || "");
  runtime.profile_key = profileKey;
  runtime.bio = String(dbGet(geral, isRobux ? "bot_bio_robux" : "bot_bio_sales", "") || "").slice(0, 400);
  runtime.panel_banner = String(dbGet(geral, isRobux ? "bot_banner_robux" : "bot_banner_sales", "") || "");
  runtime.cloud_enabled = Boolean(dbGet(geral, "bot_cloud_enabled", false));
  runtime.ai_enabled = dbGet(geral, "bot_ai_enabled", true) !== false;
  runtime.wallet_enabled = Boolean(dbGet(geral, "bot_wallet_enabled", false));
  runtime.components_v2 = true;
  runtime.profile_locked = true;
  runtime.bot_name_locked = true;
  runtime.bio_locked = true;
  runtime.managed_by = "Valtrex";
  const data = Buffer.from(JSON.stringify(runtime, null, 2), "utf8");
  if (entry) zip.updateFile(entry.entryName, data); else zip.addFile("manager_runtime.json", data);
  return true;
}

function bootstrapSource(language, entrypoint) {
  const main = String(entrypoint || (language === "python" ? "bot.py" : "index.js")).replace(/^\/+/, "");
  if (language === "python") {
    return [
      "import os, sys, subprocess, json, traceback, hashlib",
      `MAIN = ${JSON.stringify(main)}`,
      "STATUS = '.valtrex-boot-status.json'",
      "def status(phase, error=''):",
      "    try: open(STATUS, 'w', encoding='utf-8').write(json.dumps({'phase': phase, 'error': str(error)[:1200]}))",
      "    except Exception: pass",
      "def ensure_deps():",
      "    if not os.path.exists('requirements.txt'): return",
      "    h = hashlib.sha256(open('requirements.txt','rb').read()).hexdigest()",
      "    stamp = '.valtrex-python-deps'",
      "    try: old = open(stamp,'r',encoding='utf-8').read().strip() if os.path.exists(stamp) else ''",
      "    except Exception: old = ''",
      "    if h and old == h: return",
      "    status('installing_dependencies')",
      "    r = subprocess.run([sys.executable, '-m', 'pip', 'install', '-r', 'requirements.txt', '--disable-pip-version-check'], check=False)",
      "    if r.returncode != 0: raise RuntimeError('pip retornou codigo ' + str(r.returncode))",
      "    try: open(stamp,'w',encoding='utf-8').write(h)",
      "    except Exception: pass",
      "try:",
      "    status('preparing')",
      "    ensure_deps()",
      "    if not os.path.exists(MAIN): raise FileNotFoundError('Arquivo principal nao encontrado: ' + MAIN)",
      "    status('launching')",
      "    os.execv(sys.executable, [sys.executable, MAIN])",
      "except Exception:",
      "    status('error', traceback.format_exc())",
      "    traceback.print_exc()",
      "    raise",
      "",
    ].join("\n");
  }

  return nodeBootstrapSource(main);
}

function buildRepairZip({ productId, token, ownerId, serverId, botId, botName = "", language, entrypoint }) {
  require("./serverIdentity").validateServerIdentity(serverId, botId);
  const src = sourceForProduct(productId);
  const zip = new AdmZip(src.full);
  const lang = normalizeLanguage(language);
  const main = String(entrypoint || (lang === "python" ? "bot.py" : "index.js")).replace(/^\/+/, "");
  const healthNonce = crypto.randomBytes(12).toString("hex");
  const changed = [
    ...updateConfigJson(zip, { token, ownerId, serverId, botId }),
    ...updateTokenJson(zip, { token, ownerId }),
    ...updateInlineAssignments(zip, { token, ownerId }),
  ];
  injectManagerRuntime(zip, productId, botName, serverId);
  if (!botHealth.instrumentZip(zip, { language: lang, entrypoint: main, nonce: healthNonce })) {
    throw new Error(`Não foi possível instalar o heartbeat no arquivo ${main}.`);
  }
  const hostEntrypoint = lang === "python" ? ".valtrex_boot.py" : ".valtrex_boot.js";
  const boot = Buffer.from(bootstrapSource(lang, main), "utf8");
  const existing = zip.getEntries().find((e) => !e.isDirectory && String(e.entryName || "").replace(/\\/g, "/").toLowerCase() === hostEntrypoint.toLowerCase());
  if (existing) zip.updateFile(existing.entryName, boot); else zip.addFile(hostEntrypoint, boot);
  const managerRoot = typeof __dirname === "string"
    ? path.resolve(__dirname, "..", "..")
    : process.cwd();
  const tmp = path.resolve(managerRoot, `.valtrex-repair-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.zip`);
  zip.writeZip(tmp);
  return { zipPath: tmp, sourceFile: src.fileName, language: lang, entrypoint: main, hostEntrypoint, healthNonce, changedFiles: [...new Set(changed)] };
}

module.exports = { buildRepairZip };
