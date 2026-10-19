"use strict";

// Nomes visíveis: alguns provedores não expõem arquivos iniciados por ponto
// na API de conteúdo, embora o processo consiga gravá-los normalmente.
const FILE = "valtrex-health.json";
const ERROR_FILE = "valtrex-startup-error.json";
const TAG = "VALTREX_HEALTH_V3";
const ERROR_TAG = "VALTREX_STARTUP_DIAGNOSTICS_V4";
const MAX_AGE_MS = 16000;

function normalizeLanguage(language) {
  const v = String(language || "").trim().toLowerCase();
  return ["py", "python", "python3"].includes(v) ? "python" : "javascript";
}

function instrumentJavascript(source, nonce) {
  const raw = String(source || "");
  if (raw.includes(TAG)) return { source: raw, instrumented: true, changed: false };

  // Detecta o objeto que efetivamente faz login no Discord (client.login(...), bot.login(...), etc.).
  const login = raw.match(/\b([A-Za-z_$][\w$]*)\.login\s*\(/);
  if (!login) return { source: raw, instrumented: false, changed: false };
  const clientVar = login[1];

  const diagnostics = raw.includes(ERROR_TAG) ? "" : [
    `// ${ERROR_TAG}`,
    "(() => {",
    "  const fs = require('fs');",
    "  const path = require('path');",
    `  const target = path.join(process.cwd(), ${JSON.stringify(ERROR_FILE)});`,
    "  const redact = (value) => String(value?.stack || value?.message || value || 'Falha desconhecida')",
    "    .replace(/[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{20,}/g, '[token]')",
    "    .replace(/(authorization|token|api[_-]?key)\\s*[:=]\\s*[^\\s,;]+/gi, '$1=[redacted]')",
    "    .slice(0, 1600);",
    "  const record = (error, source = 'runtime') => {",
    "    try { fs.writeFileSync(target, JSON.stringify({ at: Date.now(), source, message: redact(error) })); } catch {}",
    "  };",
    "  process.on('uncaughtExceptionMonitor', (error) => record(error, 'uncaughtException'));",
    "  process.on('unhandledRejection', (error) => record(error, 'unhandledRejection'));",
    "})();",
    "",
  ].join("\n");

  const health = [
    `// ${TAG}`,
    "(() => {",
    "  const fs = require('fs');",
    "  const path = require('path');",
    `  const target = path.join(process.cwd(), ${JSON.stringify(FILE)});`,
    `  const discordClient = ${clientVar};`,
    "  const writeHealth = () => {",
    "    try {",
    "      if (!discordClient || typeof discordClient.isReady !== 'function' || !discordClient.isReady() || !discordClient.user) return;",
    `      fs.writeFileSync(target, JSON.stringify({ botId: String(discordClient.user.id), at: Date.now(), nonce: ${JSON.stringify(String(nonce || ""))}, pid: process.pid }));`,
    "    } catch (error) { console.error('[VALTREX HEALTH]', error?.message || error); }",
    "  };",
    "  if (typeof discordClient.once === 'function') discordClient.once('ready', writeHealth);",
    "  if (typeof discordClient.on === 'function') discordClient.on('shardReady', writeHealth);",
    "  setInterval(writeHealth, 5000).unref();",
    "})();",
    "",
  ].join("\n");

  const needle = login[0];
  const index = raw.indexOf(needle);
  if (index < 0) return { source: raw, instrumented: false, changed: false };
  const next = diagnostics + raw.slice(0, index) + health + raw.slice(index);
  return { source: next, instrumented: true, changed: true };
}

function instrumentPython(source, nonce) {
  const raw = String(source || "");
  if (raw.includes(TAG)) return { source: raw, instrumented: true, changed: false };

  // Suporta bot.run(token), client.run(token) e equivalentes.
  const run = raw.match(/(^[ \t]*)([A-Za-z_][\w]*)\.run\s*\(([^\n]*)\)/m);
  if (!run) return { source: raw, instrumented: false, changed: false };
  const indent = run[1] || "";
  const botVar = run[2];
  const originalCall = run[0].slice(indent.length);
  const i = indent;
  const block = [
    `${i}# ${TAG}`,
    `${i}import os as _valtrex_os`,
    `${i}import asyncio as _valtrex_asyncio`,
    `${i}import json as _valtrex_json`,
    `${i}import time as _valtrex_time`,
    `${i}_valtrex_health_task = None`,
    `${i}async def _valtrex_health_loop():`,
    `${i}    while not ${botVar}.is_closed():`,
    `${i}        if ${botVar}.is_ready() and ${botVar}.user:`,
    `${i}            try:`,
    `${i}                _valtrex_target = _valtrex_os.path.join(_valtrex_os.getcwd(), ${JSON.stringify(FILE)})`,
    `${i}                with open(_valtrex_target, 'w', encoding='utf-8') as _valtrex_file:`,
    `${i}                    _valtrex_json.dump({'botId': str(${botVar}.user.id), 'at': int(_valtrex_time.time() * 1000), 'nonce': ${JSON.stringify(String(nonce || ""))}, 'pid': _valtrex_os.getpid()}, _valtrex_file)`,
    `${i}            except Exception as _valtrex_error:`,
    `${i}                print('[VALTREX HEALTH]', _valtrex_error)`,
    `${i}        await _valtrex_asyncio.sleep(5)`,
    `${i}async def _valtrex_start_health():`,
    `${i}    global _valtrex_health_task`,
    `${i}    if _valtrex_health_task is None or _valtrex_health_task.done():`,
    `${i}        _valtrex_health_task = _valtrex_asyncio.create_task(_valtrex_health_loop())`,
    `${i}${botVar}.add_listener(_valtrex_start_health, 'on_ready')`,
    `${i}${originalCall}`,
  ].join("\n");

  const start = run.index;
  const next = raw.slice(0, start) + block + raw.slice(start + run[0].length);
  return { source: next, instrumented: true, changed: true };
}

function instrumentSource(source, language, nonce = "") {
  return normalizeLanguage(language) === "python"
    ? instrumentPython(source, nonce)
    : instrumentJavascript(source, nonce);
}

function instrumentZip(zip, { language, entrypoint, nonce = "" }) {
  const name = String(entrypoint || "").replace(/^\/+/, "").replace(/\\/g, "/").toLowerCase();
  const entry = zip.getEntries().find((e) => !e.isDirectory && String(e.entryName || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase() === name);
  if (!entry) return false;
  const result = instrumentSource(entry.getData().toString("utf8"), language, nonce);
  if (result.changed) zip.updateFile(entry.entryName, Buffer.from(result.source, "utf8"));
  return !!result.instrumented;
}

function parseHeartbeat(raw) {
  try {
    const data = JSON.parse(String(raw || "").trim());
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function checkHeartbeat(raw, botId, { now = Date.now(), after = 0, nonce = null, maxAgeMs = MAX_AGE_MS } = {}) {
  const data = parseHeartbeat(raw);
  if (!data) return false;
  const at = Number(data.at || 0);
  const expected = String(botId || "").trim();
  if (!Number.isFinite(at) || at <= 0 || at > now + 5000 || now - at > maxAgeMs || at < Number(after || 0)) return false;
  if (expected && String(data.botId || "") !== expected) return false;
  if (nonce !== null && String(data.nonce || "") !== String(nonce)) return false;
  return true;
}

function diagnoseStartup(raw, after = 0) {
  let data = null;
  try { data = JSON.parse(String(raw || "").trim()); } catch { return ""; }
  if (!data || Number(data.at || 0) < Number(after || 0)) return "";
  const message = String(data.message || "");
  if (/\bLoginFailure\b|\bTokenInvalid\b|improper token|an invalid token was provided|Discord[^\n]*(?:invalid token|token[^\n]*invalid)/i.test(message)) return "O token do bot foi recusado pelo Discord.";
  if (/disallowed intents|privileged intents/i.test(message)) return "O Discord recusou as intents do bot. Ative as intents exigidas no Developer Portal.";
  if (/cannot find module|module not found|modulenotfounderror|no module named/i.test(message)) return "O bot não encontrou uma dependência necessária. Verifique a instalação de dependências nos logs da hospedagem.";
  if (/enoent|no such file|file not found/i.test(message)) return "Um arquivo necessário para iniciar o bot não foi encontrado no servidor.";
  return message ? `O bot registrou erro de inicialização: ${message.slice(0, 500)}` : "";
}

async function waitForHeartbeat(read, botId, {
  after = Date.now() - 3000,
  nonce = null,
  stateCheck = null,
  errorProbe = null,
  onPoll = null,
  timeoutMs = 40000,
  intervalMs = 800,
} = {}) {
  const started = Date.now();
  let lastState = "unknown";
  while (Date.now() - started < timeoutMs) {
    // O caso comum (bot já conectado) precisa de uma única leitura. Consultar
    // estado e erro antes do heartbeat multiplicava a latência do painel.
    const raw = await Promise.resolve().then(() => read()).catch(() => "");
    if (checkHeartbeat(raw, botId, { after, nonce })) return { ok: true, heartbeat: parseHeartbeat(raw), state: lastState };
    if (typeof errorProbe === "function") {
      const diagnosis = diagnoseStartup(await Promise.resolve().then(() => errorProbe()).catch(() => ""), after);
      if (diagnosis) throw new Error(diagnosis);
    }
    if (typeof stateCheck === "function") {
      try { lastState = String(await stateCheck() || "unknown").toLowerCase(); } catch { lastState = "unknown"; }
      if (["offline", "stopped", "error", "exited"].includes(lastState)) {
        throw new Error(`O processo encerrou antes de conectar ao Discord (estado: ${lastState}).`);
      }
    }
    if (typeof onPoll === "function") await onPoll({ elapsedMs: Date.now() - started, lastState });
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const error = new Error("O servidor iniciou o processo, mas o bot não confirmou conexão ativa com o Discord dentro do tempo esperado.");
  error.code = "DISCORD_READY_TIMEOUT";
  error.lastState = lastState;
  throw error;
}

module.exports = {
  FILE,
  ERROR_FILE,
  MAX_AGE_MS,
  instrumentSource,
  instrumentZip,
  parseHeartbeat,
  checkHeartbeat,
  diagnoseStartup,
  waitForHeartbeat,
};
