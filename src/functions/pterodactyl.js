"use strict";

const fetch = require("./providerFetch.js");
const FormData = require("form-data");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const secrets = require("./secrets.js");
const botHealth = require("./botHealth.js");
const sftpTransport = require("./sftpTransport.js");
const { nodeBootstrapSource } = require("./nodeBootstrapSource.js");

const PROVIDERS = ["enzonic", "heaven", "xsystem", "monkey"];
const ENV_PREFIX = { enzonic: "ENZONIC", heaven: "HEAVEN", xsystem: "XSYSTEM", monkey: "MONKEY" };
const sftpRetryAt = new Map();

async function fileOperation(slot, filePath, apiOperation, sftpOperation) {
  const remote = "/" + String(filePath || "").replace(/^\/+/, "");
  if (remote.includes("\\") || remote.includes("\0") || remote.split("/").some(p => p === "." || p === "..")) throw new Error("Caminho remoto inválido.");
  const mode = String(slot.deployTransport || "auto").toLowerCase();
  const key = `${slot.provider}:${slot.serverUuid || slot.serverId || slot.slot}`;
  const available = mode !== "api" && sftpTransport.isConfigured(slot) && sftpTransport.dependencyAvailable();
  if (available && (mode === "sftp" || Date.now() >= (sftpRetryAt.get(key) || 0))) {
    try { const value = await sftpOperation(remote); sftpRetryAt.delete(key); return value; }
    catch (error) {
      if (Number(error?.code) === 2 || /ENOENT|no such file/i.test(String(error?.message || ""))) throw Object.assign(new Error(`Pterodactyl 404: arquivo ${remote} não encontrado via SFTP.`), { statusCode: 404 });
      if (mode === "sftp" || /ENOSPC|no space left|quota exceeded/i.test(String(error?.message || ""))) throw error;
      sftpRetryAt.set(key, Date.now() + 60000);
    }
  } else if (mode === "sftp" && !available) throw new Error("SFTP selecionado, mas conexão ou módulo SFTP ausente.");
  return apiOperation(remote);
}

function cleanBase(v) {
  return String(v || "").trim().replace(/\/+$/, "");
}

function envFirst(...keys) {
  for (const k of keys) {
    if (!k) continue;
    const v = String(process.env[k] || "").trim();
    if (v) return v;
  }
  return "";
}

function normalizeRuntime(value) {
  const v = String(value || "").trim().toLowerCase();
  if (["js", "node", "nodejs", "javascript"].includes(v)) return "javascript";
  if (["py", "python", "python3"].includes(v)) return "python";
  return v || "any";
}

function getSlots(provider) {
  provider = String(provider || "").toLowerCase();
  if (!PROVIDERS.includes(provider)) return [];

  const pre = ENV_PREFIX[provider];
  const legacyPre = provider === "heaven" ? "HEAVENCLOUD" : pre;
  const out = [];

  for (let i = 1; i <= 16; i++) {
    // Compatibilidade: o Valtrex usa slots numerados, enquanto versões antigas
    // do Astro/Enzonic usavam ENZONIC_PANEL_BASE + ENZONIC_CLOUD_SERVER_UUID.
    // Os aliases são somente fallback; as variáveis numeradas continuam tendo prioridade.
    const legacyEnzonic = provider === "enzonic" && i === 1;
    let base = cleanBase(
      secrets.get(
        `host.${provider}.slot_${i}.base`,
        envFirst(
          `${pre}_${i}_PANEL_URL`,
          `${pre}_${i}_API_BASE`,
          `${legacyPre}_${i}_PANEL_URL`,
          `${legacyPre}_${i}_API_BASE`,
          i === 1 ? `${pre}_PANEL_URL` : "",
          i === 1 ? `${pre}_API_BASE` : "",
          i === 1 ? `${legacyPre}_PANEL_URL` : "",
          i === 1 ? `${legacyPre}_API_BASE` : "",
          legacyEnzonic ? "ENZONIC_PANEL_BASE" : ""
        )
      )
    );
    let token = String(
      secrets.get(
        `host.${provider}.slot_${i}.token`,
        envFirst(
          `${pre}_${i}_API_KEY`,
          `${pre}_${i}_API_TOKEN`,
          `${legacyPre}_${i}_API_KEY`,
          `${legacyPre}_${i}_API_TOKEN`,
          i === 1 ? `${pre}_API_KEY` : "",
          i === 1 ? `${pre}_API_TOKEN` : "",
          i === 1 ? `${legacyPre}_API_KEY` : "",
          i === 1 ? `${legacyPre}_API_TOKEN` : "",
          legacyEnzonic ? "ENZONIC_CLIENT_API_KEY" : ""
        )
      ) || ""
    ).trim();
    let serverId = String(
      secrets.get(
        `host.${provider}.slot_${i}.server_id`,
        envFirst(
          `${pre}_${i}_SERVER_ID`,
          `${pre}_${i}_SERVER_UUID`,
          `${legacyPre}_${i}_SERVER_ID`,
          `${legacyPre}_${i}_SERVER_UUID`,
          i === 1 ? `${pre}_SERVER_ID` : "",
          i === 1 ? `${pre}_SERVER_UUID` : "",
          i === 1 ? `${legacyPre}_SERVER_ID` : "",
          i === 1 ? `${legacyPre}_SERVER_UUID` : "",
          legacyEnzonic ? "ENZONIC_CLOUD_SERVER_UUID" : "",
          legacyEnzonic ? "ENZONIC_CLOUD_SERVER_ID" : ""
        )
      ) || ""
    ).trim();
    let serverUuid = String(
      secrets.get(
        `host.${provider}.slot_${i}.server_uuid`,
        envFirst(
          `${pre}_${i}_SERVER_UUID`,
          `${legacyPre}_${i}_SERVER_UUID`,
          legacyEnzonic ? "ENZONIC_CLOUD_SERVER_UUID" : "",
          serverId
        )
      ) || serverId
    ).trim();
    let applicationToken = provider === "enzonic"
      ? String(secrets.get(
          `host.${provider}.slot_${i}.application_token`,
          envFirst(`${pre}_${i}_APPLICATION_API_KEY`, i === 1 ? "ENZONIC_APPLICATION_API_KEY" : "")
        ) || "").trim()
      : "";

    let sftpHost = String(secrets.get(
      `host.${provider}.slot_${i}.sftp_host`,
      envFirst(`${pre}_${i}_SFTP_HOST`, `${legacyPre}_${i}_SFTP_HOST`, legacyEnzonic ? "ENZONIC_SFTP_HOST" : "")
    ) || "").trim();
    let sftpPort = Number(secrets.get(
      `host.${provider}.slot_${i}.sftp_port`,
      envFirst(`${pre}_${i}_SFTP_PORT`, `${legacyPre}_${i}_SFTP_PORT`, legacyEnzonic ? "ENZONIC_SFTP_PORT" : "") || "2022"
    ) || 2022);
    let sftpUsername = String(secrets.get(
      `host.${provider}.slot_${i}.sftp_username`,
      envFirst(`${pre}_${i}_SFTP_USERNAME`, `${legacyPre}_${i}_SFTP_USERNAME`, legacyEnzonic ? "ENZONIC_SFTP_USERNAME" : "")
    ) || "").trim();
    let sftpPassword = String(secrets.get(
      `host.${provider}.slot_${i}.sftp_password`,
      envFirst(`${pre}_${i}_SFTP_PASSWORD`, `${legacyPre}_${i}_SFTP_PASSWORD`, legacyEnzonic ? "ENZONIC_SFTP_PASSWORD" : "")
    ) || "");
    let sftpPrivateKeyPath = String(secrets.get(
      `host.${provider}.slot_${i}.sftp_private_key_path`,
      envFirst(`${pre}_${i}_SFTP_PRIVATE_KEY_PATH`, `${legacyPre}_${i}_SFTP_PRIVATE_KEY_PATH`, legacyEnzonic ? "ENZONIC_SFTP_PRIVATE_KEY_PATH" : "")
    ) || "").trim();
    const deployTransport = String(envFirst(`${pre}_${i}_DEPLOY_TRANSPORT`, `${legacyPre}_${i}_DEPLOY_TRANSPORT`, `${pre}_DEPLOY_TRANSPORT`, `${legacyPre}_DEPLOY_TRANSPORT`) || "auto").trim().toLowerCase();

    let runtime = normalizeRuntime(
      secrets.get(`host.${provider}.slot_${i}.runtime`, envFirst(`${pre}_${i}_RUNTIME`, `${legacyPre}_${i}_RUNTIME`))
    );

    // R23: a configuração do .env é a fonte de verdade. Não substituímos
    // SERVER_ID/UUID/runtime por IDs fixos de uma instalação antiga. Isso
    // permite trocar/recriar os dois servidores Enzonic sem editar o código.
    if (provider === "enzonic" || provider === "xsystem") {
      const explicitBase = cleanBase(envFirst(`${pre}_${i}_PANEL_URL`, `${pre}_${i}_API_BASE`));
      const explicitToken = String(envFirst(`${pre}_${i}_API_KEY`, `${pre}_${i}_API_TOKEN`) || "").trim();
      const explicitServerId = String(envFirst(`${pre}_${i}_SERVER_ID`) || "").trim();
      const explicitServerUuid = String(envFirst(`${pre}_${i}_SERVER_UUID`) || "").trim();
      const explicitRuntime = normalizeRuntime(envFirst(`${pre}_${i}_RUNTIME`));
      const explicitApplicationToken = String(envFirst(`${pre}_${i}_APPLICATION_API_KEY`) || "").trim();
      const explicitSftpHost = String(envFirst(`${pre}_${i}_SFTP_HOST`) || "").trim();
      const explicitSftpPort = Number(envFirst(`${pre}_${i}_SFTP_PORT`) || 0);
      const explicitSftpUsername = String(envFirst(`${pre}_${i}_SFTP_USERNAME`) || "").trim();
      const explicitSftpPassword = String(envFirst(`${pre}_${i}_SFTP_PASSWORD`) || "");
      const explicitPrivateKey = String(envFirst(`${pre}_${i}_SFTP_PRIVATE_KEY_PATH`) || "").trim();

      if (explicitBase) base = explicitBase;
      // Chave Client API compartilhada é opt-in e vale para todos os slots.
      // Permite atualizar uma credencial da conta sem reutilizar tokens antigos.
      const sharedToken = provider === "enzonic" ? String(envFirst("ENZONIC_SHARED_API_KEY") || "").trim() : "";
      if (sharedToken) token = sharedToken;
      else if (explicitToken) token = explicitToken;
      if (explicitServerId) serverId = explicitServerId;
      if (explicitServerUuid) serverUuid = explicitServerUuid;
      if (explicitRuntime && explicitRuntime !== "any") runtime = explicitRuntime;
      if (explicitApplicationToken) applicationToken = explicitApplicationToken;
      if (explicitSftpHost) sftpHost = explicitSftpHost;
      if (explicitSftpPort > 0) sftpPort = explicitSftpPort;
      if (explicitSftpUsername) sftpUsername = explicitSftpUsername;
      if (explicitSftpPassword) sftpPassword = explicitSftpPassword;
      if (explicitPrivateKey) sftpPrivateKeyPath = explicitPrivateKey;

      // Se só o UUID foi informado, tenta o prefixo curto como identifier da
      // Client API. A validação testSlot confirma a identidade antes de upload.
      if (!serverId && serverUuid) serverId = serverUuid.split("-")[0];
      if (!serverUuid) serverUuid = serverId;
    }

    if (base && token && serverId) {
      out.push({ provider, slot: i, base, token, serverId, serverUuid, applicationToken, runtime, sftpHost, sftpPort, sftpUsername, sftpPassword, sftpPrivateKeyPath, deployTransport });
    }
  }

  return out;
}

function sameServerIdentity(a, b) {
  const left = String(a || "").trim().toLowerCase();
  const right = String(b || "").trim().toLowerCase();
  return !!left && !!right && left === right;
}

function findSlotByServerIdentity(provider, identity, preferredSlot = null) {
  provider = String(provider || "").toLowerCase();
  const wanted = String(identity || "").trim();
  if (!wanted || !PROVIDERS.includes(provider)) return null;
  const slots = getSlots(provider);
  if (preferredSlot != null) {
    const preferred = slots.find((x) => Number(x.slot) === Number(preferredSlot));
    if (preferred && (sameServerIdentity(preferred.serverId, wanted) || sameServerIdentity(preferred.serverUuid, wanted))) {
      return preferred;
    }
  }
  return slots.find((x) => sameServerIdentity(x.serverId, wanted) || sameServerIdentity(x.serverUuid, wanted)) || null;
}

function allSlots(language = "any") {
  const lang = normalizeRuntime(language);
  return PROVIDERS.flatMap(getSlots).filter((s) => s.runtime === "any" || lang === "any" || s.runtime === lang);
}

function apiTimeout(slot, requested) {
  const configured = slot?.provider === "enzonic"
    ? Number(process.env.ENZONIC_API_TIMEOUT_MS) || 15000 : 9000;
  const value = Number(requested) > 0 ? Number(requested) : configured;
  // A consulta rápida do painel passa 1,5–2,6 s explicitamente. Um mínimo
  // global de 15 s fazia cada clique aguardar o timeout inteiro da Enzonic.
  return Math.min(60000, Math.max(1000, value));
}

function providerApiError(status, retryAfter = null, raw = "") {
  const transient = [500, 502, 503, 504, 520, 521, 522, 523, 524].includes(Number(status));
  // Cloudflare may reject the request before Pterodactyl receives the API
  // key. Its 1010 browser-signature response says nothing about key validity.
  const wafBlocked = Number(status) === 403 &&
    /cloudflare_error|browser_signature_banned/i.test(raw) &&
    /(?:\b1010\b|browser_signature_banned|owner_action_required)/i.test(raw);
  const known = Number(status) < 500 && /already exists|file exists|directory exists/i.test(raw) ? "Diretório já existe (already exists)."
    : Number(status) < 500 && /no space left|disk quota|disk.+full|ENOSPC/i.test(raw) ? "Espaço em disco insuficiente na hospedagem." : "";
  const detail = known || (transient ? "Falha temporária no painel da hospedagem."
    : Number(status) === 401 ? "A chave da hospedagem foi recusada."
    : Number(status) === 403 && wafBlocked ? "O firewall da hospedagem bloqueou esta conexão antes da API."
    : Number(status) === 403 ? "A hospedagem recusou a permissão desta operação."
    : Number(status) === 404 ? "Recurso não encontrado na hospedagem."
    : Number(status) === 429 ? "Limite de solicitações da hospedagem atingido."
    : "A hospedagem recusou esta operação.");
  // Não repassar SQL, URLs internas, HTML ou credenciais do corpo de erro.
  return Object.assign(new Error(`Pterodactyl ${status}: ${detail}`), {
    statusCode: Number(status), status: Number(status), pterodactyl: true, transient,
    code: wafBlocked ? "HOST_PROVIDER_WAF_BLOCKED" : transient ? "HOST_PROVIDER_UNAVAILABLE" : `HOST_HTTP_${status}`,
    retryAfter,
  });
}

async function req(slot, method, endpoint, body, headers = {}, timeoutMs = 10000) {
  const deadline = Date.now() + apiTimeout(slot, timeoutMs);
  for (let attempt = 0; ; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
    let failure;
    try {
      const r = await fetch(
        `${slot.base}/api/client/servers/${encodeURIComponent(slot.serverId)}${endpoint}`,
        { method, headers: { Authorization: `Bearer ${slot.token}`,
          Accept: "Application/vnd.pterodactyl.v1+json", ...headers }, body, signal: controller.signal }
      );
      if (!r.ok) {
        // Consume a resposta sem colocar detalhes internos no erro/log.
        const body = await r.text();
        throw providerApiError(r.status, r.headers?.get?.("retry-after") || null, body);
      }
      const txt = await r.text();
      if (/text\/html/i.test(r.headers?.get?.("content-type") || "") && /^\s*(?:<!doctype|<html)/i.test(txt)) {
        throw providerApiError(502);
      }
      if (headers.Accept === "text/plain") return txt;
      try { return txt ? JSON.parse(txt) : null; } catch { return txt; }
    } catch (err) {
      failure = err?.name === "AbortError"
        ? Object.assign(new Error("Timeout ao acessar o servidor de hospedagem."), { code: "HOST_PROVIDER_TIMEOUT", transient: true })
        : err;
    } finally {
      clearTimeout(timer);
    }
    // Uma repetição somente para leitura, dentro do mesmo orçamento total.
    // Nunca repetir POST (upload/power/comando) após resposta ambígua nem 429.
    if (method !== "GET" || attempt >= 1 || !isTransientProviderError(failure) || deadline - Date.now() < 1000) throw failure;
    await sleep(250);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientProviderError(error) {
  const status = Number(error?.statusCode || error?.status || 0);
  const raw = String(error?.message || error || "").toLowerCase();
  return (
    error?.transient === true ||
    [500, 502, 503, 504, 520, 521, 522, 523, 524].includes(status) ||
    /pterodactyl\s+(500|502|503|504|520|521|522|523|524)/i.test(raw) ||
    raw.includes("could not establish a connection to the machine") ||
    raw.includes("timeout ao acessar") ||
    raw.includes("fetch failed") ||
    raw.includes("socket hang up") ||
    raw.includes("econnreset") ||
    raw.includes("econnrefused")
  );
}

async function getResourcesSoft(slot, timeoutMs = 7000) {
  try {
    return await getResources(slot, timeoutMs);
  } catch (error) {
    if (isTransientProviderError(error)) return { state: "unknown", suspended: false, resources: {}, transientError: error };
    throw error;
  }
}

async function waitForState(slot, wantedState, { timeoutMs = 5000, intervalMs = 800 } = {}) {
  const started = Date.now();
  let last = "unknown";
  while (Date.now() - started < timeoutMs) {
    const remaining = timeoutMs - (Date.now() - started);
    const r = await getResourcesSoft(slot, Math.min(2500, Math.max(1500, remaining))).catch(() => ({ state: "unknown" }));
    last = String(r?.state || "unknown").toLowerCase();
    if (last === wantedState) return { ok: true, state: last };
    if (Date.now() - started < timeoutMs) await sleep(Math.min(intervalMs, timeoutMs - (Date.now() - started)));
  }
  return { ok: false, state: last };
}

async function getResources(slot, timeoutMs = 7000) {
  const d = await req(slot, "GET", "/resources", undefined, {}, timeoutMs);
  const a = d?.attributes || d || {};
  return {
    state: String(a.current_state || a.state || "unknown").toLowerCase(),
    suspended: !!a.is_suspended,
    resources: a.resources || {},
  };
}

async function getStartup(slot) {
  const d = await req(slot, "GET", "/startup", undefined, {}, 7000).catch(() => null);
  return d?.attributes || d || null;
}

function inferRuntimeFromStartup(startup) {
  const raw = JSON.stringify(startup || {}).toLowerCase();
  if (!raw) return "any";

  // Tenta primeiro sinais fortes do egg/startup. Isso evita confiar cegamente
  // no *_RUNTIME do .env quando o servidor real foi recriado com outro egg.
  const pythonScore = [
    /python(?:3)?(?:\s|$)/,
    /pip(?:3)?(?:\s|$)/,
    /py_file/,
    /python_file/,
    /\.py(?:\s|["'`}])/,
    /requirements(?:_file|\.txt)/,
  ].reduce((n, re) => n + (re.test(raw) ? 1 : 0), 0);
  const nodeScore = [
    /node(?:js)?(?:\s|$)/,
    /npm(?:\s|$)/,
    /yarn(?:\s|$)/,
    /pnpm(?:\s|$)/,
    /js_file/,
    /node_file/,
    /\.js(?:\s|["'`}])/,
    /package\.json/,
  ].reduce((n, re) => n + (re.test(raw) ? 1 : 0), 0);

  if (pythonScore > nodeScore && pythonScore > 0) return "python";
  if (nodeScore > pythonScore && nodeScore > 0) return "javascript";
  return "any";
}

async function testSlot(slot, language = "any") {
  const d = await req(slot, "GET", "", undefined, {}, 7000);
  const attrs = d?.attributes || {};
  const resources = await getResources(slot).catch(() => ({ state: "unknown", suspended: false, resources: {} }));

  const remoteIdentifier = String(attrs.identifier || "").trim();
  const remoteUuid = String(attrs.uuid || "").trim();
  if (slot.serverId && remoteIdentifier && !sameServerIdentity(slot.serverId, remoteIdentifier) && !sameServerIdentity(slot.serverId, remoteUuid)) {
    const error = new Error(`Server ID divergente: configurado ${slot.serverId}, painel retornou ${remoteIdentifier}.`);
    error.code = "HOST_IDENTIFIER_MISMATCH";
    throw error;
  }
  if (slot.serverUuid && String(slot.serverUuid).includes("-") && remoteUuid && !sameServerIdentity(slot.serverUuid, remoteUuid)) {
    const error = new Error(`UUID divergente: o slot configurado não corresponde ao servidor retornado pelo painel.`);
    error.code = "HOST_UUID_MISMATCH";
    throw error;
  }

  // Sempre inspeciona o startup real do servidor. O runtime configurado no .env
  // vira apenas fallback; o egg real do painel tem prioridade.
  const startup = await getStartup(slot).catch(() => null);
  const runtimeFromPanel = inferRuntimeFromStartup(startup);
  const configuredRuntime = normalizeRuntime(slot.runtime);
  // Quando o administrador marcou o slot explicitamente como Python/JS, essa
  // informação é autoritativa. Alguns eggs genéricos da Enzonic executam um
  // bootstrap que menciona pip/python mesmo em slots usados para Node, então
  // a heurística do texto do startup pode dar falso positivo.
  const detectedRuntime = configuredRuntime !== "any" ? configuredRuntime : runtimeFromPanel;
  const wanted = normalizeRuntime(language);
  const runtimeOk = wanted === "any" || detectedRuntime === "any" || detectedRuntime === wanted;

  if (!runtimeOk) {
    throw new Error(`Runtime incompatível no servidor (${detectedRuntime} != ${wanted}).`);
  }
  if (attrs.is_suspended || resources.suspended) throw new Error("Servidor suspenso.");

  return {
    ok: true,
    name: attrs.name || slot.serverId,
    state: resources.state,
    runtime: detectedRuntime,
    configuredRuntime,
    panelRuntime: runtimeFromPanel,
    limits: attrs.limits || {},
    resources: resources.resources || {},
    identifier: String(attrs.identifier || slot.serverId || "").trim(),
    uuid: String(attrs.uuid || slot.serverUuid || "").trim(),
    sftp: {
      host: String(slot.sftpHost || attrs?.sftp_details?.ip || attrs?.sftp_details?.host || "").trim(),
      port: Number(slot.sftpPort || attrs?.sftp_details?.port || 2022),
      configured: sftpTransport.isConfigured(slot),
      dependencyAvailable: sftpTransport.dependencyAvailable(),
    },
  };
}

async function preflightSlots(slots, language = "any") {
  async function checkFileApi(slot) {
    await listFilesViaApi(slot, "/", 4500);
  }

  async function checkSftp(slot) {
    if (!sftpTransport.isConfigured(slot)) {
      throw Object.assign(new Error("A conexão SFTP deste servidor não está configurada."), { code: "SFTP_AUTH_MISSING" });
    }
    if (!sftpTransport.dependencyAvailable()) {
      throw Object.assign(new Error("O módulo de conexão SFTP não está instalado."), { code: "SFTP_MODULE_MISSING" });
    }
    if (!(await sftpTransport.exists(slot, "/"))) {
      throw Object.assign(new Error("A raiz SFTP deste servidor não está acessível."), { code: "SFTP_ROOT_UNAVAILABLE" });
    }
  }

  function diagnosticCode(error, fallback) {
    return String(error?.code || fallback).toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 48) || fallback;
  }

  function transientSftp(error) {
    const code = diagnosticCode(error, "SFTP_FAILED");
    return ["SFTP_CONNECT_TIMEOUT", "SFTP_OPERATION_TIMEOUT", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND"].includes(code) ||
      /(?:connect\s+)?(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|timed?\s*out)/i.test(String(error?.message || ""));
  }

  const checks = await Promise.all(
    (slots || []).map(async (slot) => {
      try {
        const info = await testSlot(slot, language);
        const mode = String(slot.deployTransport || "auto").toLowerCase();
        // Honour an explicit transport choice. Passing the other transport's
        // check would otherwise move the failure past preflight, after deploy
        // has already marked a remote write as possibly attempted.
        if (mode === "sftp") {
          try {
            await checkSftp(slot);
          } catch (cause) {
            throw Object.assign(new Error("O SFTP selecionado não está acessível para este servidor."), {
              code: "HOST_FILE_TRANSPORT_UNAVAILABLE", provider: slot.provider,
              transportCode: diagnosticCode(cause, "SFTP_FAILED"),
              transient: transientSftp(cause),
            });
          }
          return { ok: true, slot, info, fileApi: false, sftp: true };
        }
        if (mode === "api") {
          await checkFileApi(slot);
          return { ok: true, slot, info, fileApi: true };
        }
        try {
          await checkFileApi(slot);
          return { ok: true, slot, info, fileApi: true };
        } catch (fileError) {
          const sftpReady = sftpTransport.isConfigured(slot) && sftpTransport.dependencyAvailable();
          if (sftpReady) {
            try {
              await checkSftp(slot);
            } catch (sftpError) {
              const error = new Error("A API de arquivos e a conexão SFTP da hospedagem estão indisponíveis.");
              error.code = "HOST_FILE_TRANSPORT_UNAVAILABLE";
              error.provider = slot.provider;
              error.fileApiCode = diagnosticCode(fileError, "HOST_FILE_API_FAILED");
              error.fileApiStatus = Number(fileError?.statusCode || fileError?.status || 0);
              error.transportCode = diagnosticCode(sftpError, "SFTP_FAILED");
              error.transient = isTransientProviderError(fileError) || transientSftp(sftpError);
              throw error;
            }
            return { ok: true, slot, info, fileApi: false, sftp: true, fileWarning: fileError };
          }
          throw fileError;
        }
      } catch (error) {
        return { ok: false, slot, error };
      }
    })
  );
  return checks;
}

async function power(slot, signal) {
  return req(slot, "POST", "/power", JSON.stringify({ signal }), { "Content-Type": "application/json" }, 8000);
}

async function waitForRunning(slot, { timeoutMs = 14000, stableChecks = 6, intervalMs = 700 } = {}) {
  const start = Date.now();
  let stable = 0;
  let lastState = "unknown";

  while (Date.now() - start < timeoutMs) {
    const remaining = timeoutMs - (Date.now() - start);
    const r = await getResources(slot, Math.min(3500, Math.max(1500, remaining))).catch(() => ({ state: "unknown" }));
    lastState = String(r.state || "unknown").toLowerCase();

    if (lastState === "running") {
      stable += 1;
      if (stable >= stableChecks) {
        // Evita falso positivo de processo que sobe por poucos segundos e cai.
        await new Promise((resolve) => setTimeout(resolve, 1400));
        const confirm = await getResources(slot, 3500).catch(() => ({ state: "unknown" }));
        if (String(confirm.state || "unknown").toLowerCase() === "running") {
          return { ok: true, state: "running" };
        }
        stable = 0;
        lastState = String(confirm.state || "unknown").toLowerCase();
      }
    } else {
      stable = 0;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(`O processo não permaneceu online após iniciar (estado: ${lastState}).`);
}

function startupVariableList(raw) {
  // Pterodactyl/derivados retornam /startup em formatos diferentes:
  // {attributes:{variables:[...]}}, {variables:[...]}, {data:[...]} ou [...].
  const source =
    (Array.isArray(raw?.variables) && raw.variables) ||
    (Array.isArray(raw?.attributes?.variables) && raw.attributes.variables) ||
    (Array.isArray(raw?.data) && raw.data) ||
    (Array.isArray(raw) && raw) ||
    [];
  return source.map((item) => item?.attributes || item || {}).filter(Boolean);
}

function startupCommandText(raw) {
  const obj = raw?.attributes || raw || {};
  const meta = raw?.meta || obj?.meta || {};
  return String(
    obj.startup_command || obj.raw_startup_command || obj.startup || obj.command ||
    meta.startup_command || meta.raw_startup_command || meta.startup || meta.command || ""
  );
}

function extractHardcodedEntrypoint(raw, language = "any") {
  const cmd = startupCommandText(raw);
  if (!cmd) return "";
  const wanted = normalizeRuntime(language);
  const re = wanted === "python"
    ? /(?:^|\s)([^\s"']+\.py)(?=\s|$)/i
    : /(?:^|\s)([^\s"']+\.js)(?=\s|$)/i;
  const m = cmd.match(re);
  if (!m) return "";
  return String(m[1] || "").replace(/^\.\//, "").replace(/^\/home\/container\//, "").replace(/^\/+/, "");
}

async function setStartupVariable(slot, key, value) {
  return req(
    slot,
    "PUT",
    "/startup/variable",
    JSON.stringify({ key: String(key), value: String(value) }),
    { "Content-Type": "application/json" },
    8000
  );
}

async function configureStartupForProject(slot, { language = "any", entrypoint = "" } = {}) {
  const wanted = normalizeRuntime(language);
  const main = String(entrypoint || (wanted === "python" ? "bot.py" : "index.js")).replace(/^\/+/, "");
  const rawResponse = await req(slot, "GET", "/startup", undefined, {}, 7000).catch(() => null);
  if (!rawResponse) return { changed: false, matched: false, hardcodedEntrypoint: "" };

  const raw = rawResponse?.attributes || rawResponse;
  const vars = startupVariableList(rawResponse);
  const ext = wanted === "python" ? ".py" : ".js";
  const preferred = wanted === "python"
    ? [
        "BOT_PYFILE", "PY_FILE", "PYTHON_FILE", "PYTHON_SCRIPT", "PYTHON_MAIN", "BOT_PY_FILE",
        "MAIN_FILE", "STARTUP_FILE", "BOT_FILE", "APP_FILE", "SCRIPT_FILE",
        "FILE_NAME", "FILE", "SCRIPT", "MAIN", "STARTUP"
      ]
    : [
        "BOT_JSFILE", "JS_FILE", "NODE_FILE", "NODE_SCRIPT", "NODE_MAIN", "BOT_JS_FILE",
        "MAIN_FILE", "STARTUP_FILE", "BOT_FILE", "APP_FILE", "SCRIPT_FILE",
        "FILE_NAME", "FILE", "SCRIPT", "MAIN", "STARTUP"
      ];

  const candidates = vars.filter((v) => {
    const key = String(v.env_variable || v.key || "").toUpperCase();
    const cur = String(v.server_value ?? v.default_value ?? v.value ?? "").toLowerCase();
    return preferred.includes(key) || cur.endsWith(ext);
  });

  let matched = false;
  let changed = false;
  let lastError = null;
  for (const v of candidates) {
    const key = String(v.env_variable || v.key || "").trim();
    if (!key) continue;
    matched = true;
    const current = String(v.server_value ?? v.value ?? v.default_value ?? "").replace(/^\/+/, "");
    if (current === main) continue;
    try {
      await setStartupVariable(slot, key, main);
      changed = true;
    } catch (error) {
      lastError = error;
    }
  }

  if (wanted === "python") {
    const reqVar = vars.find((v) => ["REQUIREMENTS_FILE", "REQUIREMENTS", "REQUIREMENTS_TXT"].includes(String(v.env_variable || v.key || "").toUpperCase()));
    if (reqVar) {
      const key = String(reqVar.env_variable || reqVar.key || "").trim();
      const current = String(reqVar.server_value ?? reqVar.value ?? reqVar.default_value ?? "");
      if (key && current !== "requirements.txt") {
        try { await setStartupVariable(slot, key, "requirements.txt"); changed = true; } catch (error) { lastError = error; }
      }
    }
  }

  if (matched && lastError && !changed) throw lastError;

  // Reconsulta para garantir que o painel realmente salvou o MAIN informado.
  if (matched) {
    const verifyResponse = await req(slot, "GET", "/startup", undefined, {}, 7000).catch(() => null);
    const verifyVars = startupVariableList(verifyResponse);
    const relevant = verifyVars.filter((v) => {
      const key = String(v.env_variable || v.key || "").toUpperCase();
      const cur = String(v.server_value ?? v.default_value ?? v.value ?? "").toLowerCase();
      return preferred.includes(key) || cur.endsWith(ext);
    });
    const values = relevant.map((v) => String(v.server_value ?? v.value ?? v.default_value ?? "").replace(/^\/+/, ""));
    if (values.length && !values.some((v) => v === main)) {
      throw new Error(`O painel não aplicou o arquivo principal ${main}.`);
    }
  }

  return { changed, matched, hardcodedEntrypoint: extractHardcodedEntrypoint(raw, wanted), startupCommand: startupCommandText(raw) };
}

async function remoteFileExists(slot, filePath) {
  const normalized = String(filePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return false;
  return fileOperation(slot, normalized, async () => {
  const parts = normalized.split("/");
  const name = parts.pop();
  const dir = parts.length ? `/${parts.join("/")}` : "/";
  const d = await req(slot, "GET", `/files/list?directory=${encodeURIComponent(dir)}`, undefined, {}, 9000);
  const list = Array.isArray(d) ? d : (d?.data || []);
  return list.some((item) => {
    const a = item?.attributes || item || {};
    return String(a.name || "") === name && (a.is_file !== false);
  });
  }, remote => sftpTransport.exists(slot, remote));
}

async function ensureHardcodedEntrypointAlias(slot, configuredMain, hardcodedMain, language) {
  const source = String(configuredMain || "").replace(/^\/+/, "");
  const target = String(hardcodedMain || "").replace(/^\/+/, "");
  if (!source || !target || source === target) return false;
  if (await remoteFileExists(slot, target).catch(() => false)) return false;

  const wanted = normalizeRuntime(language);
  let content = "";
  if (wanted === "python") {
    content = `import runpy\nrunpy.run_path(${JSON.stringify(source)}, run_name="__main__")\n`;
  } else if (wanted === "javascript") {
    const rel = source.startsWith("./") ? source : `./${source}`;
    content = `require(${JSON.stringify(rel)});\n`;
  } else {
    return false;
  }
  await writeFile(slot, target, content);
  return true;
}

async function signedZipDeploy(slot, zipPath) {
  const up = await req(slot, "GET", "/files/upload", undefined, {}, 7000);
  const url = up?.attributes?.url;
  if (!url) throw new Error("Painel não retornou URL de upload.");

  const remote = `valtrex-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.zip`;
  const form = new FormData();
  form.append("files", fs.createReadStream(zipPath), { filename: remote, contentType: "application/zip" });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const ur = await fetch(url, { method: "POST", headers: { ...form.getHeaders() }, body: form, signal: controller.signal });
    if (!ur.ok) {
      await ur.text().catch(() => "");
      throw providerApiError(ur.status, ur.headers?.get?.("retry-after") || null);
    }
  } catch (error) {
    if (error?.pterodactyl) throw error;
    // A URL assinada contém credenciais temporárias: não logar FetchError bruto.
    throw Object.assign(new Error(error?.name === "AbortError" ? "Timeout no upload do arquivo." : "Falha de conexão durante o upload do arquivo."), {
      code: error?.name === "AbortError" ? "HOST_PROVIDER_TIMEOUT" : "HOST_UPLOAD_FAILED", transient: true,
    });
  } finally {
    clearTimeout(timer);
  }

  try {
    await req(slot, "POST", "/files/decompress", JSON.stringify({ root: "/", file: remote }), { "Content-Type": "application/json" }, 60000);
  } finally {
    await req(slot, "POST", "/files/delete", JSON.stringify({ root: "/", files: [remote] }), { "Content-Type": "application/json" }, 8000).catch(() => {});
  }
  return true;
}

// Um único upload evita centenas de requisições /files/write para cada bot.
// A pasta de destino é restrita a uma aplicação e as entradas nunca incluem
// caminhos absolutos, links simbólicos ou saídas do diretório autorizado.
async function uploadDirectoryAsArchive(slot, localDir, remoteDir) {
  const root = path.resolve(String(localDir || ""));
  const destination = String(remoteDir || "").replace(/^\/+|\/+$/g, "");
  if (!fs.statSync(root).isDirectory() || !/^valtrex-apps\/[A-Za-z0-9_.-]{1,96}$/.test(destination)) {
    throw new Error("Diretório de aplicação inválido para upload compactado.");
  }
  const zip = new AdmZip();
  let count = 0;
  let bytes = 0;
  function walk(directory, prefix = "") {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.name || /[\\\x00-\x1f]/.test(entry.name) || entry.name === "." || entry.name === "..") {
        throw new Error("Nome de arquivo inválido no pacote da aplicação.");
      }
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Links simbólicos não são permitidos no upload da aplicação.");
      if (entry.isDirectory()) { walk(full, relative); continue; }
      if (!entry.isFile()) throw new Error("Tipo de arquivo não permitido no upload da aplicação.");
      const data = fs.readFileSync(full);
      count += 1;
      bytes += data.length;
      if (count > 5000 || bytes > 128 * 1048576) throw new Error("Pacote excede o limite seguro de arquivos ou tamanho.");
      zip.addFile(`${destination}/${relative}`, data);
    }
  }
  walk(root);
  if (!count) throw new Error("Pacote da aplicação está vazio.");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "valtrex-upload-"));
  try {
    const archive = path.join(temporary, "application.zip");
    zip.writeZip(archive);
    await signedZipDeploy(slot, archive);
    return { ok: true, files: count, uncompressedBytes: bytes, remoteRoot: `/${destination}` };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

async function createFolder(slot, root, name) {
  try {
    await req(slot, "POST", "/files/create-folder", JSON.stringify({ root, name }), { "Content-Type": "application/json" }, 8000);
  } catch (error) {
    const m = String(error?.message || error).toLowerCase();
    if (!m.includes("already") && !m.includes("exist") && !m.includes("409")) throw error;
  }
}

async function ensureRemoteDirectory(slot, remotePath) {
  const parts = String(remotePath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  let root = "/";
  for (const part of parts) {
    await createFolder(slot, root, part);
    root = root === "/" ? `/${part}` : `${root}/${part}`;
  }
}

async function writeFileBuffer(slot, filePath, buffer) {
  return fileOperation(slot, filePath, () => writeFileBufferViaApi(slot, filePath, buffer), remote => sftpTransport.writeFiles(slot, [{ path: remote, data: buffer }]));
}

async function writeFileBufferViaApi(slot, filePath, buffer) {
  return req(
    slot,
    "POST",
    `/files/write?file=${encodeURIComponent("/" + String(filePath || "").replace(/^\/+/, ""))}`,
    buffer,
    { "Content-Type": "application/octet-stream" },
    15000
  );
}

async function sftpZipDeploy(slot, zipPath) {
  if (!sftpTransport.isConfigured(slot)) {
    const error = new Error("SFTP configurado apenas com host/porta/UUID. Falta autenticação (username + password ou private key).");
    error.code = "SFTP_AUTH_MISSING";
    throw error;
  }
  if (!sftpTransport.dependencyAvailable()) {
    const error = new Error("SFTP está configurado, mas o módulo ssh2-sftp-client não está instalado no Manager.");
    error.code = "SFTP_MODULE_MISSING";
    throw error;
  }

  const remoteName = `.valtrex-upload-${Date.now()}.zip`;
  const remotePath = `/${remoteName}`;
  await sftpTransport.upload(slot, zipPath, remotePath);
  try {
    await req(slot, "POST", "/files/decompress", JSON.stringify({ root: "/", file: remoteName }), { "Content-Type": "application/json" }, 25000);
  } finally {
    await sftpTransport.remove(slot, remotePath).catch(() => {});
    await req(slot, "POST", "/files/delete", JSON.stringify({ root: "/", files: [remoteName] }), { "Content-Type": "application/json" }, 6000).catch(() => {});
  }
  return true;
}

async function directZipDeploy(slot, zipPath) {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries().filter((e) => e && e.entryName && !String(e.entryName).startsWith("__MACOSX/"));
  const dirs = new Set();

  for (const e of entries) {
    const normalized = String(e.entryName).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!normalized) continue;
    const parts = normalized.split("/");
    if (!e.isDirectory) parts.pop();
    let acc = "";
    for (const part of parts) {
      if (!part) continue;
      acc = acc ? `${acc}/${part}` : part;
      dirs.add(acc);
    }
  }

  for (const dir of [...dirs].sort((a, b) => a.split("/").length - b.split("/").length)) {
    const idx = dir.lastIndexOf("/");
    const root = idx === -1 ? "/" : `/${dir.slice(0, idx)}`;
    const name = idx === -1 ? dir : dir.slice(idx + 1);
    await createFolder(slot, root, name);
  }

  const files = entries.filter((e) => !e.isDirectory);
  // Pouca concorrência para não estourar rate limit de painéis menores.
  for (let i = 0; i < files.length; i += 3) {
    const batch = files.slice(i, i + 3);
    await Promise.all(batch.map(async (e) => {
      const name = String(e.entryName).replace(/\\/g, "/").replace(/^\/+/, "");
      await writeFileBuffer(slot, name, e.getData());
    }));
  }
  return true;
}

async function uploadDirectoryFromLocal(slot, localDir, remoteDir) {
  const localRoot = path.resolve(String(localDir || ""));
  if (!fs.existsSync(localRoot) || !fs.statSync(localRoot).isDirectory()) {
    throw new Error("Diretório local para upload não existe.");
  }

  const remoteRoot = `/${String(remoteDir || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")}`;
  if (remoteRoot === "/") throw new Error("Diretório remoto da aplicação não pode ser a raiz do servidor.");

  async function ensureRemoteDir(remotePath) {
    const parts = String(remotePath || "").replace(/\\/g, "/").split("/").filter(Boolean);
    let root = "/";
    for (const part of parts) {
      await createFolder(slot, root, part);
      root = root === "/" ? `/${part}` : `${root}/${part}`;
    }
  }

  await ensureRemoteDir(remoteRoot);
  const files = [];

  function walk(local, rel = "") {
    for (const entry of fs.readdirSync(local, { withFileTypes: true })) {
      const localPath = path.join(local, entry.name);
      const relative = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        files.push({ type: "dir", relative });
        walk(localPath, relative);
      } else if (entry.isFile()) {
        files.push({ type: "file", relative, localPath });
      }
    }
  }
  walk(localRoot);

  for (const item of files.filter((x) => x.type === "dir").sort((a,b) => a.relative.split("/").length - b.relative.split("/").length)) {
    await ensureRemoteDir(`${remoteRoot}/${item.relative}`);
  }

  const actualFiles = files.filter((x) => x.type === "file");
  for (let i = 0; i < actualFiles.length; i += 3) {
    await Promise.all(actualFiles.slice(i, i + 3).map(async (item) => {
      const remotePath = `${remoteRoot}/${item.relative}`.replace(/\/+/g, "/");
      await writeFileBuffer(slot, remotePath, fs.readFileSync(item.localPath));
    }));
  }

  return { ok: true, files: actualFiles.length, remoteRoot };
}

async function deployZip(slot, zipPath, { language = "any", entrypoint = "", startAfterDeploy = true } = {}) {
  const tested = await testSlot(slot, language);
  // Aguarda o desligamento real antes de trocar arquivos e liberar os recursos
  // que o próprio servidor ainda possa estar ocupando no nó.
  if (!["offline", "stopped"].includes(String(tested.state || "").toLowerCase())) {
    await powerAndWait(slot, "stop");
    const stopped = await getResources(slot, 3500);
    if (!["offline", "stopped"].includes(String(stopped.state || "").toLowerCase())) {
      throw new Error(`O servidor não confirmou desligamento antes do upload (estado: ${stopped.state}).`);
    }
  }

  let uploadMode = "signed";
  const transport = String(slot.deployTransport || "auto").toLowerCase();
  let sftpError = null;

  // Na Enzonic, SFTP é preferido quando as credenciais de autenticação também
  // estão configuradas. Host/porta/UUID sozinhos não autenticam uma sessão SFTP.
  if (slot.provider === "enzonic" && transport !== "api" && sftpTransport.isConfigured(slot)) {
    try {
      await sftpZipDeploy(slot, zipPath);
      uploadMode = "sftp";
    } catch (error) {
      sftpError = error;
      if (transport === "sftp") throw error;
      console.warn(`[ENZONIC SFTP] Falhou em ${slot.provider}#${slot.slot}; usando API do painel:`, error?.message || error);
    }
  }

  if (uploadMode !== "sftp") {
    try {
      await signedZipDeploy(slot, zipPath);
      uploadMode = "signed";
    } catch (signedError) {
      console.warn(`[PTERO] Upload assinado falhou em ${slot.provider}#${slot.slot}; usando escrita direta:`, signedError?.message || signedError);
      uploadMode = "direct";
      await directZipDeploy(slot, zipPath);
    }
  }

  const main = String(entrypoint || (normalizeRuntime(language) === "python" ? "bot.py" : "index.js")).replace(/^\/+/, "");
  if (!(await remoteFileExists(slot, main))) {
    throw new Error(`O upload terminou, mas o arquivo principal ${main} não apareceu no servidor.`);
  }

  const startup = await configureStartupForProject(slot, { language, entrypoint: main });
  if (!startup.matched && startup.hardcodedEntrypoint) {
    await ensureHardcodedEntrypointAlias(slot, main, startup.hardcodedEntrypoint, language);
  }

  // Um marcador antigo não pode fazer o Manager acreditar que este boot novo
  // já conectou ao Discord. Ele será recriado pelo probe no evento ready.
  await deletePath(slot, ".valtrex-ready.json").catch(() => {});

  // Durante migração/reparo, o start é uma operação separada. Se o nó estiver
  // sem RAM, o upload já concluído não deve ser repetido em cada tentativa.
  if (!startAfterDeploy) {
    return { ok: true, uploadMode, runtime: tested.runtime, startup, started: false };
  }

  await power(slot, "start");
  await waitForRunning(slot, { timeoutMs: 30000, stableChecks: 2, intervalMs: 650 });

  // Última verificação: processo continua vivo e arquivo principal continua presente.
  const finalState = await getResources(slot);
  if (String(finalState.state || "").toLowerCase() !== "running") {
    throw new Error(`O servidor iniciou, mas caiu logo depois (estado: ${finalState.state || "unknown"}).`);
  }
  if (!(await remoteFileExists(slot, main))) {
    throw new Error(`O servidor está ligado, mas o arquivo principal ${main} não está disponível.`);
  }

  return { ok: true, uploadMode, runtime: tested.runtime, startup };
}

async function listFilesViaApi(slot, directory = "/", timeoutMs = 9000) {
  const d = await req(slot, "GET", `/files/list?directory=${encodeURIComponent(directory || "/")}`, undefined, {}, timeoutMs);
  const list = Array.isArray(d) ? d : d?.data;
  // A successful HTTP status with an unexpected body is not an empty folder.
  // Control code uses this listing to decide whether a supervisor exists.
  if (!Array.isArray(list)) {
    throw Object.assign(new Error("A API de arquivos retornou uma lista inválida."), {
      code: "HOST_FILE_API_INVALID_RESPONSE", transient: true,
    });
  }
  return list.map((item) => {
    const a = item?.attributes || item || {};
    return {
      name: a.name,
      path: `${String(directory || "/").replace(/\/$/, "")}/${a.name}`.replace(/\/+/g, "/"),
      type: a.is_file ? "file" : "directory",
      is_file: !!a.is_file,
      isFile: !!a.is_file,
      size: a.size,
    };
  });
}

async function listFiles(slot, directory = "/") {
  return fileOperation(slot, directory || "/", () => listFilesViaApi(slot, directory), async remote => (await sftpTransport.list(slot, remote)).map(item => ({
    name: item.name,
    path: `${remote.replace(/\/$/, "")}/${item.name}`.replace(/\/+/g, "/"),
    type: item.type === "d" ? "directory" : "file",
    is_file: item.type !== "d",
    isFile: item.type !== "d",
    size: item.size,
  })));
}

async function readFile(slot, filePath, timeoutMs = 9000) {
  return fileOperation(slot, filePath, remote => readFileViaApi(slot, remote, timeoutMs), remote => sftpTransport.readText(slot, remote));
}

async function readFileViaApi(slot, filePath, timeoutMs = 9000) {
  return req(slot, "GET", `/files/contents?file=${encodeURIComponent(filePath)}`,
    undefined, { Accept: "text/plain" }, timeoutMs);
}

function controlPath(value, allowRoot = false) {
  const remote = "/" + String(value || "").replace(/^\/+/, "");
  if ((!allowRoot && remote === "/") || remote.includes("\\") || remote.includes("\0") ||
      remote.split("/").some(part => part === "." || part === "..")) {
    throw new Error("Caminho remoto inválido para consulta de controle.");
  }
  return remote;
}

function controlApiFirst(slot) {
  return slot?.provider === "enzonic" && String(slot.deployTransport || "auto").toLowerCase() === "auto";
}

async function readControlFile(slot, filePath, timeoutMs = 2600) {
  const remote = controlPath(filePath);
  if (!controlApiFirst(slot)) return readFile(slot, remote, timeoutMs);
  try { return await readFileViaApi(slot, remote, timeoutMs); }
  catch (error) {
    if (!isTransientProviderError(error)) throw error;
    // A Client API acabou de falhar. Passar pelo readFile genérico repetiria
    // essa mesma chamada após uma falha no SFTP, alongando cada sondagem.
    if (!sftpTransport.isConfigured(slot) || !sftpTransport.dependencyAvailable()) throw error;
    const retryKey = `${slot.provider}:${slot.serverUuid || slot.serverId || slot.slot}`;
    if (Date.now() < (sftpRetryAt.get(retryKey) || 0)) throw error;
    try {
      const value = await sftpTransport.readText(slot, remote);
      sftpRetryAt.delete(retryKey);
      return value;
    }
    catch (sftpError) {
      if (Number(sftpError?.code) === 2 || /ENOENT|no such file/i.test(String(sftpError?.message || ""))) {
        throw Object.assign(new Error(`Pterodactyl 404: arquivo ${remote} não encontrado via SFTP.`), { statusCode: 404 });
      }
      sftpRetryAt.set(retryKey, Date.now() + 60000);
      throw sftpError;
    }
  }
}

async function listControlFiles(slot, directory = "/") {
  const remote = controlPath(directory, true);
  if (!controlApiFirst(slot)) return listFiles(slot, remote);
  try { return await listFilesViaApi(slot, remote, 5500); }
  catch (error) {
    if (!isTransientProviderError(error)) throw error;
    if (!sftpTransport.isConfigured(slot) || !sftpTransport.dependencyAvailable()) throw error;
    const retryKey = `${slot.provider}:${slot.serverUuid || slot.serverId || slot.slot}`;
    if (Date.now() < (sftpRetryAt.get(retryKey) || 0)) throw error;
    let entries;
    try {
      entries = await sftpTransport.list(slot, remote);
      sftpRetryAt.delete(retryKey);
    } catch (sftpError) {
      sftpRetryAt.set(retryKey, Date.now() + 60000);
      throw sftpError;
    }
    return entries.map(item => ({
      name: item.name,
      path: `${remote.replace(/\/$/, "")}/${item.name}`.replace(/\/+/g, "/"),
      type: item.type === "d" ? "directory" : "file",
      is_file: item.type !== "d",
      isFile: item.type !== "d",
      size: item.size,
    }));
  }
}

async function writeControlFile(slot, filePath, content) {
  const remote = controlPath(filePath);
  if (!controlApiFirst(slot)) return writeFile(slot, remote, content);
  try {
    return await writeFile({ ...slot, deployTransport: "api" }, remote, content);
  } catch (error) {
    if (!isTransientProviderError(error)) throw error;
    // Um timeout na resposta do POST não prova que a gravação falhou.
    // Confirme os bytes antes de tentar o transporte alternativo.
    try {
      if (await readFileViaApi(slot, remote, 5500) === String(content ?? "")) return true;
    } catch {}
    return writeFile(slot, remote, content);
  }
}

async function writeFile(slot, filePath, content) {
  return fileOperation(slot, filePath, remote => req(
    slot,
    "POST",
    `/files/write?file=${encodeURIComponent(remote)}`,
    String(content ?? ""),
    { "Content-Type": "text/plain" },
    10000
  ), remote => sftpTransport.writeFiles(slot, [{ path: remote, data: String(content ?? "") }]));
}

async function deletePath(slot, filePath) {
  const normalized = String(filePath || "").replace(/^\/+/, "");
  if (!normalized || normalized.includes("\\") || normalized.includes("\0") || normalized.split("/").some(p => p === "." || p === "..")) throw new Error("Caminho remoto inválido para exclusão.");
  if (normalized === ".cache/pip" && slot.provider === "enzonic" && slot.deployTransport !== "api" && sftpTransport.isConfigured(slot) && sftpTransport.dependencyAvailable()) {
    try { return await sftpTransport.clearPipCache(slot); } catch (error) { if (slot.deployTransport === "sftp") throw error; }
  }
  return fileOperation(slot, normalized, () => req(
    slot,
    "POST",
    "/files/delete",
    JSON.stringify({ root: "/", files: [normalized] }),
    { "Content-Type": "application/json" },
    10000
  ), remote => sftpTransport.removePath(slot, remote));
}

/**
 * Envia um comando para o console do servidor. Alguns eggs "Discord Bot"
 * mantêm um processo-base online e só executam o projeto quando recebem o
 * comando no stdin. O Astro Solution fazia o spawn explícito do processo no
 * Worker; aqui usamos a mesma ideia como fallback sem exigir Worker/URL extra.
 */
async function sendAbsolute(slot, url, body, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1500, Number(timeoutMs) || 8000));
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${slot.token}`,
        Accept: "Application/vnd.pterodactyl.v1+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body || {}),
      signal: controller.signal,
    });
    const text = await r.text();
    let data = text;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) {
      const error = new Error(`Pterodactyl ${r.status}: ${typeof data === "string" ? data : (data?.errors?.[0]?.detail || data?.message || "erro")}`);
      error.statusCode = r.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("Timeout ao enviar comando ao servidor.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function sendCommand(slot, command) {
  const cmd = String(command || "").trim();
  if (!cmd) throw new Error("Comando de inicialização vazio.");

  // A integração antiga do Astro Solution usava a rota especial da Enzonic
  // para comandos no Wings. Tenta essa rota primeiro no provider Enzonic e
  // mantém a rota padrão do Pterodactyl como fallback/compatibilidade.
  if (slot.provider === "enzonic") {
    try {
      return await sendAbsolute(
        slot,
        `${slot.base}/api/client/servers/wings/${encodeURIComponent(slot.serverId)}/command`,
        { command: cmd },
        7000
      );
    } catch (error) {
      console.warn(`[ENZONIC COMMAND] rota Wings indisponível; tentando rota padrão:`, error?.message || error);
    }
  }

  return req(
    slot,
    "POST",
    "/command",
    JSON.stringify({ command: cmd }),
    { "Content-Type": "application/json" },
    8000
  );
}

function shellSafeProjectCommand(language, entrypoint) {
  const wanted = normalizeRuntime(language);
  const main = String(entrypoint || (wanted === "python" ? ".valtrex_boot.py" : ".valtrex_boot.js"))
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  // Nomes de arquivo gerados pelo Manager não contêm espaços/aspas. Ainda
  // assim, remove caracteres que poderiam virar instruções no console.
  const safeMain = main.replace(/[^A-Za-z0-9_./-]/g, "");
  if (!safeMain) throw new Error("Arquivo principal inválido para inicialização.");
  return wanted === "python" ? `python3 ${safeMain}` : `node ${safeMain}`;
}

async function launchProjectCommand(slot, { language = "any", entrypoint = "" } = {}) {
  const command = shellSafeProjectCommand(language, entrypoint);
  await sendCommand(slot, command);
  return { ok: true, command };
}

function managedBootstrapSource(language, entrypoint) {
  const wanted = normalizeRuntime(language);
  const main = String(entrypoint || (wanted === "python" ? "bot.py" : "index.js"))
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (wanted === "python") {
    return [
      "import os, sys, subprocess, json, traceback, hashlib",
      `MAIN = ${JSON.stringify(main)}`,
      "STATUS = '.valtrex-boot-status.json'",
      "def status(phase, error=''):",
      "    try:",
      "        open(STATUS, 'w', encoding='utf-8').write(json.dumps({'phase': phase, 'error': str(error)[:1200]}))",
      "    except Exception: pass",
      "def ensure_deps():",
      "    if not os.path.exists('requirements.txt'): return",
      "    try:",
      "        h = hashlib.sha256(open('requirements.txt','rb').read()).hexdigest()",
      "        stamp = '.valtrex-python-deps'",
      "        old = open(stamp,'r',encoding='utf-8').read().strip() if os.path.exists(stamp) else ''",
      "        if h and old == h: return",
      "    except Exception:",
      "        h = ''; stamp = '.valtrex-python-deps'",
      "    status('installing_dependencies')",
      "    r = subprocess.run([sys.executable, '-m', 'pip', 'install', '-r', 'requirements.txt', '--disable-pip-version-check'], check=False)",
      "    if r.returncode == 0 and h:",
      "        try: open(stamp,'w',encoding='utf-8').write(h)",
      "        except Exception: pass",
      "try:",
      "    status('preparing')",
      "    ensure_deps()",
      "    if not os.path.exists(MAIN): raise FileNotFoundError('Arquivo principal não encontrado: ' + MAIN)",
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

async function ensureRemoteHealthProbe(slot, { language = "any", entrypoint = "", nonce = "" } = {}) {
  const wanted = normalizeRuntime(language);
  const main = String(entrypoint || (wanted === "python" ? "bot.py" : "index.js")).replace(/^\/+/, "");
  const raw = await readFile(slot, main);
  const result = botHealth.instrumentSource(raw, wanted, nonce);
  if (!result.instrumented) return { changed: false, supported: false };
  if (result.changed) await writeFile(slot, main, result.source);
  return { changed: !!result.changed, supported: true };
}

async function ensureManagedRuntime(slot, { language = "any", entrypoint = "", botClientId = "", healthNonce = "" } = {}) {
  const wanted = normalizeRuntime(language);
  const main = String(entrypoint || (wanted === "python" ? "bot.py" : "index.js")).replace(/^\/+/, "");
  if (!(await remoteFileExists(slot, main))) throw new Error(`Arquivo principal ${main} não encontrado no servidor.`);

  const healthProbe = await ensureRemoteHealthProbe(slot, { language: wanted, entrypoint: main, nonce: healthNonce }).catch((error) => {
    console.warn(`[PTERO HEALTH REPAIR] ${slot.provider}#${slot.slot}:`, error?.message || error);
    return { changed: false, supported: false };
  });
  if (!healthProbe.supported) {
    throw new Error(`Não foi possível instrumentar ${main} para confirmar a conexão real com o Discord.`);
  }

  const bootEntrypoint = wanted === "python" ? ".valtrex_boot.py" : ".valtrex_boot.js";
  await writeFile(slot, bootEntrypoint, managedBootstrapSource(wanted, main));

  const aliases = wanted === "python" ? ["main.py", "app.py", "run.py"] : ["main.js", "app.js", "bot.js"];
  for (const alias of aliases) {
    if (alias === main || await remoteFileExists(slot, alias).catch(() => false)) continue;
    const content = wanted === "python"
      ? "import runpy\nrunpy.run_path('.valtrex_boot.py', run_name='__main__')\n"
      : "require('./.valtrex_boot.js');\n";
    await writeFile(slot, alias, content).catch(() => {});
  }

  const startup = await configureStartupForProject(slot, { language: wanted, entrypoint: bootEntrypoint });
  if (!startup.matched && startup.hardcodedEntrypoint && startup.hardcodedEntrypoint !== main) {
    await ensureHardcodedEntrypointAlias(slot, bootEntrypoint, startup.hardcodedEntrypoint, wanted).catch(() => {});
  }
  return { ok: true, main, bootEntrypoint, healthProbe, startup };
}

async function powerAndWait(slot, signal) {
  const normalized = String(signal || "").toLowerCase();
  const desiredState = normalized === "stop" ? "offline" : "running";
  const attempts = normalized === "restart" ? 2 : 3;
  let lastError = null;
  let sent = false;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await power(slot, normalized);
      sent = true;
      break;
    } catch (error) {
      lastError = error;
      if (!isTransientProviderError(error)) throw error;

      // Em 502/503/504 o painel pode ter recebido o comando e apenas perdido
      // a resposta do node. Antes de reenviar, confirme o estado para evitar
      // comandos duplicados.
      const probe = await waitForState(slot, desiredState, { timeoutMs: 2600, intervalMs: 650 });
      if (probe.ok) {
        sent = true;
        break;
      }

      if (attempt < attempts) {
        await sleep(700 * attempt);
      }
    }
  }

  if (!sent) {
    const error = new Error(
      "Servidor de hospedagem temporariamente indisponível para comandos. Tente novamente em alguns segundos."
    );
    error.cause = lastError || undefined;
    error.transient = true;
    throw error;
  }

  if (normalized === "start" || normalized === "restart") {
    try {
      return await waitForRunning(slot, { timeoutMs: 30000, stableChecks: 2, intervalMs: 650 });
    } catch (error) {
      // O container pode continuar em instalação de dependências. A validação
      // do heartbeat logo em seguida confirma se o bot realmente conectou.
      if (/estado:\s*(running|starting)/i.test(String(error?.message || ""))) {
        return { ok: false, state: "starting", pending: true };
      }
      if (isTransientProviderError(error) || /estado:\s*unknown/i.test(String(error?.message || ""))) {
        const friendly = new Error(
          "O servidor recebeu o comando, mas o painel ainda não conseguiu confirmar que o bot ficou online. Tente novamente em alguns segundos."
        );
        friendly.transient = true;
        friendly.cause = error;
        throw friendly;
      }
      throw error;
    }
  }

  if (normalized === "stop") {
    const probe = await waitForState(slot, "offline", { timeoutMs: 8000, intervalMs: 700 });
    if (!probe.ok && probe.state !== "unknown") {
      throw new Error(`O servidor não confirmou o desligamento (estado: ${probe.state}).`);
    }
  }

  return { ok: true, state: desiredState };
}

function slotBy(provider, slot) {
  return getSlots(provider).find((x) => x.slot === Number(slot)) || null;
}

module.exports = {
  PROVIDERS,
  getSlots,
  allSlots,
  slotBy,
  findSlotByServerIdentity,
  testSlot,
  preflightSlots,
  getResources,
  getStartup,
  power,
  sendCommand,
  launchProjectCommand,
  ensureManagedRuntime,
  powerAndWait,
  waitForRunning,
  configureStartupForProject,
  remoteFileExists,
  uploadDirectoryFromLocal,
  uploadDirectoryAsArchive,
  deployZip,
  listFiles,
  readFile,
  listControlFiles,
  readControlFile,
  writeControlFile,
  writeFile,
  writeFileBuffer,
  ensureRemoteDirectory,
  deletePath,
};
