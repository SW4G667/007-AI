"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const ENV_PATH = path.join(ROOT, ".env");
const EXAMPLE_PATH = path.join(ROOT, ".env.example");
const CONFIG_PATH = path.join(ROOT, "config.json");
const DB_CONFIG_PATH = path.join(ROOT, "databases", "config.json");

function ensureConfigurationSkeleton() {
  // O ZIP de atualização não inclui bancos de clientes. Em uma instalação
  // nova, apenas estes dois JSONs são necessários antes dos requires legados.
  // `wx` garante que nenhuma configuração existente seja substituída.
  for (const [filePath, initial] of [
    [CONFIG_PATH, { botToken: "" }],
    [DB_CONFIG_PATH, {}],
  ]) {
    if (fs.existsSync(filePath)) continue;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    try {
      fs.writeFileSync(filePath, JSON.stringify(initial, null, 2) + "\n", { encoding: "utf8", flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
  }
}

// R23: o Manager não grava IDs/UUIDs de servidor Enzonic no lugar do usuário.
// As variáveis já existentes no .env são preservadas e usadas como fonte de verdade.
const ENZONIC_TOPOLOGY = Object.freeze({});

const ENZONIC_OPTIONAL_DEFAULTS = Object.freeze({
  ENZONIC_DEPLOY_TRANSPORT: "auto",
  ENZONIC_SFTP_CONNECT_TIMEOUT_MS: "4500",
});

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_) {
    return {};
  }
}

function parseEnv(text) {
  const out = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

function loadEnvFile() {
  if (!fs.existsSync(ENV_PATH)) return {};
  const parsed = parseEnv(fs.readFileSync(ENV_PATH, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return parsed;
}

function buildInitialEnv() {
  let template = "";
  try {
    template = fs.readFileSync(EXAMPLE_PATH, "utf8");
  } catch (_) {
    template = [
      "DISCORD_TOKEN=",
      "OWNER_ID=",
      "SLASH_MODE=guild",
      "SLASH_CLEAR_GLOBAL=true",
      "MANAGER_STREAM_NAME=Valtrex Manager | /panel",
      "MANAGER_STREAM_URL=https://www.twitch.tv/discord",
      "MANAGER_STATUS=online",
      "",
    ].join("\n");
  }

  const rootConfig = readJson(CONFIG_PATH);
  const dbConfig = readJson(DB_CONFIG_PATH);
  const replacements = {
    DISCORD_TOKEN: String(rootConfig.botToken || "").trim(),
    OWNER_ID: String(dbConfig.owner || rootConfig.owner || rootConfig.ownerId || rootConfig.owner_id || "").trim(),
  };

  const lines = template.split(/\r?\n/).map((line) => {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) return line;
    const key = match[1];
    if (!Object.prototype.hasOwnProperty.call(replacements, key)) return line;
    if (!replacements[key]) return line;
    return `${key}=${replacements[key]}`;
  });

  return lines.join("\n").replace(/\n*$/, "\n");
}

function ensureEnvFile() {
  if (fs.existsSync(ENV_PATH)) return false;
  try {
    fs.writeFileSync(ENV_PATH, buildInitialEnv(), { encoding: "utf8", flag: "wx", mode: 0o600 });
    console.log("[ENV] .env criado automaticamente sem sobrescrever credenciais existentes.");
    return true;
  } catch (err) {
    if (err && err.code !== "EEXIST") {
      console.warn(`[ENV] Não foi possível criar .env: ${err.message}`);
    }
    return false;
  }
}

function updateEnvFileKeys(filePath, forcedValues, defaults = {}) {
  let raw = "";
  try { raw = fs.readFileSync(filePath, "utf8"); } catch { return false; }

  const forced = Object.fromEntries(Object.entries(forcedValues || {}).map(([k, v]) => [String(k), String(v)]));
  const optional = Object.fromEntries(Object.entries(defaults || {}).map(([k, v]) => [String(k), String(v)]));
  const lines = raw.split(/\r?\n/);
  const seen = new Set();
  let changed = false;

  const next = lines.map((line) => {
    const match = String(line).match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
    if (!match) return line;
    const key = match[1];
    // Registra toda chave existente para nunca duplicar campos sensíveis (ex.: auth SFTP).
    seen.add(key);
    if (Object.prototype.hasOwnProperty.call(forced, key)) {
      const replacement = `${key}=${forced[key]}`;
      if (replacement !== line) changed = true;
      return replacement;
    }
    if (Object.prototype.hasOwnProperty.call(optional, key)) seen.add(key);
    return line;
  });

  const missingForced = Object.keys(forced).filter((key) => !seen.has(key));
  const missingOptional = Object.keys(optional).filter((key) => !seen.has(key));
  const authKeys = [
    "ENZONIC_1_SFTP_USERNAME", "ENZONIC_1_SFTP_PASSWORD", "ENZONIC_1_SFTP_PRIVATE_KEY_PATH",
    "ENZONIC_2_SFTP_USERNAME", "ENZONIC_2_SFTP_PASSWORD", "ENZONIC_2_SFTP_PRIVATE_KEY_PATH",
  ];
  const missingAuth = authKeys.filter((key) => !seen.has(key));
  if (missingForced.length || missingOptional.length || missingAuth.length) {
    if (next.length && next[next.length - 1] !== "") next.push("");
    next.push("# VALTREX R10 • Enzonic UUID/SFTP (gerenciado pelo patch)");
    for (const key of missingForced) next.push(`${key}=${forced[key]}`);
    for (const key of missingOptional) next.push(`${key}=${optional[key]}`);
    // Autenticação SFTP é específica da conta e nunca é inventada pelo patch.
    for (const key of missingAuth) next.push(`${key}=`);
    changed = true;
  }

  if (!changed) return false;
  const finalText = next.join("\n").replace(/\n*$/, "\n");
  const tmp = `${filePath}.valtrex-r10.tmp`;
  fs.writeFileSync(tmp, finalText, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, filePath);
  return true;
}

function ensureEnzonicTopologyEnv() {
  try {
    if (!fs.existsSync(ENV_PATH)) return false;
    const changed = updateEnvFileKeys(ENV_PATH, {}, ENZONIC_OPTIONAL_DEFAULTS);
    for (const [key, value] of Object.entries(ENZONIC_OPTIONAL_DEFAULTS)) {
      if (process.env[key] === undefined || String(process.env[key]).trim() === "") process.env[key] = value;
    }
    if (changed) console.log("[ENV] Opções auxiliares da Enzonic adicionadas sem alterar servidor/UUID/token.");
    return changed;
  } catch (err) {
    console.warn(`[ENV] Não foi possível preparar opções da Enzonic: ${err.message}`);
    return false;
  }
}

function firstValidOwnerId(value) {
  const parts = String(value || "").split(/[\s,;|]+/g);
  return parts.map((x) => x.trim()).find((x) => /^\d{15,22}$/.test(x)) || "";
}

function syncOwnerIdToDatabase() {
  const ownerId = firstValidOwnerId(process.env.OWNER_ID || process.env.OWNER_IDS);
  if (!ownerId) return false;

  try {
    const current = readJson(DB_CONFIG_PATH);
    if (String(current.owner || "").trim() === ownerId) return false;

    const next = { ...current, owner: ownerId };
    fs.mkdirSync(path.dirname(DB_CONFIG_PATH), { recursive: true });
    const temp = `${DB_CONFIG_PATH}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next, null, 4) + "\n", "utf8");
    fs.renameSync(temp, DB_CONFIG_PATH);
    console.log(`[AUTH] OWNER_ID sincronizado no banco legado: ${ownerId}`);
    return true;
  } catch (err) {
    console.warn(`[AUTH] Não foi possível sincronizar OWNER_ID no banco: ${err.message}`);
    return false;
  }
}

function bootstrapEnv() {
  ensureConfigurationSkeleton();
  ensureEnvFile();
  const loaded = loadEnvFile();

  // Configurações existentes têm prioridade. Se há credenciais Enzonic, não
  // tratar a hospedagem como somente ShardCloud por ausência de uma flag nova.
  const hasEnzonic = Array.from({ length: 16 }, (_, index) => index + 1).some((slot) =>
    Boolean(String(process.env[`ENZONIC_${slot}_PANEL_URL`] || process.env[`ENZONIC_${slot}_API_BASE`] || "").trim()) &&
    Boolean(String(process.env[`ENZONIC_${slot}_API_KEY`] || process.env[`ENZONIC_${slot}_API_TOKEN`] || "").trim()));
  const legacyFlag = String(process.env.VALTREX_ENABLE_LEGACY_PROVIDERS || "").trim();
  const legacyEnabled = /^(1|true|yes|on)$/i.test(legacyFlag) || (hasEnzonic && !/^(0|false|no|off)$/i.test(legacyFlag));
  if (legacyEnabled) ensureEnzonicTopologyEnv();

  if (!process.env.VALTREX_HOST_MODE) process.env.VALTREX_HOST_MODE = hasEnzonic ? "multi" : "shardcloud";
  if (!process.env.VALTREX_PRIMARY_PROVIDER) process.env.VALTREX_PRIMARY_PROVIDER = hasEnzonic && !process.env.SHARDCLOUD_1_API_TOKEN ? "enzonic" : "shardcloud";
  if (!process.env.VALTREX_ALLOW_ENZONIC_FALLBACK) process.env.VALTREX_ALLOW_ENZONIC_FALLBACK = hasEnzonic ? "true" : "false";
  if (!process.env.VALTREX_DISABLE_CAMPOSCLOUD) process.env.VALTREX_DISABLE_CAMPOSCLOUD = "true";

  syncOwnerIdToDatabase();
  return loaded;
}

module.exports = {
  ENV_PATH,
  EXAMPLE_PATH,
  parseEnv,
  loadEnvFile,
  ensureEnvFile,
  ensureEnzonicTopologyEnv,
  ENZONIC_TOPOLOGY,
  bootstrapEnv,
  ensureConfigurationSkeleton,
  syncOwnerIdToDatabase,
};
