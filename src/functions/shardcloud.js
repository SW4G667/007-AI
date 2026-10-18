"use strict";

const axios = require("axios");
const FormData = require("form-data");
const secretStore = require("./secrets.js");
const { withKeyLock } = require("./asyncLocks.js");
const { capacity } = require("./deployPolicy.js");
const { createHash } = require("crypto");
const reservations = new Map();
const cooldowns = new Map();
function cooldownInfo(token) {
  const key = createHash("sha256").update(normalizeToken(token)).digest("hex");
  const retryAt = Number(cooldowns.get(key) || 0);
  return retryAt > Date.now() ? { retryAt, remainingMs: retryAt - Date.now() } : null;
}
function recordLimit(token, response) {
  if (Number(response?.status) !== 429) return;
  const raw = response.headers?.["retry-after"];
  const seconds = Number(raw);
  const fromHeader = Number.isFinite(seconds) ? seconds * 1000 : Math.max(0, Date.parse(String(raw || "")) - Date.now()) || 0;
  const daily = /daily|quota|limite di[aá]rio/i.test(compactBody(response.data));
  const wait = Math.max(fromHeader, daily ? 3600000 : 60000);
  cooldowns.set(createHash("sha256").update(normalizeToken(token)).digest("hex"), Date.now() + wait);
}

const DEFAULT_BASE = "https://shardcloud.app/api";
const TIMEOUT_MS = 30000;
const MAX_SLOTS = 16;

function normalizeToken(value) {
  let token = String(value || "").trim();
  if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
    token = token.slice(1, -1).trim();
  }
  return token.replace(/^Bearer\s+/i, "").trim();
}

function decodeJwtPayload(token) {
  try {
    const parts = normalizeToken(token).split(".");
    if (parts.length !== 3) return null;
    let payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (payload.length % 4) payload += "=";
    return JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function tokenAudience(token) {
  const payload = decodeJwtPayload(token);
  const aud = payload?.aud;
  return Array.isArray(aud) ? aud.map(String).join(",") : String(aud || "");
}

function getBaseURL() {
  return String(
    process.env.SHARDCLOUD_API_BASE ||
    process.env.SHARDCLOUD_BASE_URL ||
    secretStore.get("host.shardcloud.base", "") ||
    DEFAULT_BASE
  ).trim().replace(/\/+$/, "");
}

function getSlotToken(slot) {
  const n = Math.max(1, Math.min(MAX_SLOTS, Number(slot || 1)));
  if (n === 1) {
    return normalizeToken(
      process.env.SHARDCLOUD_1_API_TOKEN ||
      process.env.SHARDCLOUD_1_API_KEY ||
      process.env.SHARDCLOUD_API_TOKEN ||
      process.env.SHARDCLOUD_API_KEY ||
      process.env.SHARDCLOUD_TOKEN ||
      secretStore.get("host.shardcloud.token_1", "") ||
      secretStore.get("host.shardcloud.token", "") ||
      ""
    );
  }
  return normalizeToken(
    process.env[`SHARDCLOUD_${n}_API_TOKEN`] ||
    process.env[`SHARDCLOUD_${n}_API_KEY`] ||
    secretStore.get(`host.shardcloud.token_${n}`, "") ||
    ""
  );
}

function getTokenSlots() {
  const seen = new Set();
  const out = [];
  for (let slot = 1; slot <= MAX_SLOTS; slot++) {
    const token = getSlotToken(slot);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push({ token, slot, audience: tokenAudience(token) });
  }
  return out;
}

function getTokenForSlot(slot) {
  const wanted = Math.max(1, Math.min(MAX_SLOTS, Number(slot || 1)));
  const token = getSlotToken(wanted);
  return token ? { token, slot: wanted, audience: tokenAudience(token) } : null;
}

function api(token, timeout = TIMEOUT_MS) {
  const cooldown = cooldownInfo(token);
  if (cooldown) throw Object.assign(new Error("Cota da ShardCloud em espera; nenhuma nova chamada foi enviada."), { code: "SHARDCLOUD_COOLDOWN", status: 429, retryAt: cooldown.retryAt });
  const normalized = normalizeToken(token);
  if (!normalized) {
    const err = new Error("API da ShardCloud não configurada. Configure uma API válida em /panel → Infra → ShardCloud.");
    err.code = "SHARDCLOUD_TOKEN_MISSING";
    throw err;
  }
  return axios.create({
    baseURL: getBaseURL(),
    timeout,
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    headers: {
      Authorization: `Bearer ${normalized}`,
      Accept: "application/json",
    },
    validateStatus: () => true,
  });
}

function compactBody(data) {
  if (data == null) return "";
  if (Buffer.isBuffer(data)) return data.toString("utf8", 0, Math.min(data.length, 500));
  if (typeof data === "string") return data.slice(0, 500);
  try { return JSON.stringify(data).slice(0, 500); } catch { return String(data).slice(0, 500); }
}

function errorFrom(res, fallback = "Erro na ShardCloud") {
  const data = res?.data;
  const detail = typeof data === "string"
    ? data
    : data?.message || data?.error || data?.detail || data?.code || compactBody(data);
  const err = new Error(`${fallback}${detail ? `: ${String(detail).slice(0, 500)}` : ""}`);
  err.status = Number(res?.status || 0);
  err.body = data;
  err.code = err.status ? `SHARDCLOUD_HTTP_${err.status}` : "SHARDCLOUD_REQUEST_FAILED";
  return err;
}

async function request(token, method, endpoint, data, config = {}) {
  return withKeyLock(`shard-api:${createHash("sha256").update(normalizeToken(token)).digest("hex")}`, async () => {
    const client = api(token, config.timeout || TIMEOUT_MS);
    const res = await client.request({ method, url: endpoint, data, ...config });
    recordLimit(token, res);
    if (res.status < 200 || res.status >= 300) throw errorFrom(res, `ShardCloud HTTP ${res.status}`);
    return res.data;
  });
}

async function getCurrentUser(token) {
  return request(token, "GET", "/user/me");
}

async function listApps(token) {
  const data = await request(token, "GET", "/apps?q=true");
  const rows = Array.isArray(data) ? data : Array.isArray(data?.apps) ? data.apps : Array.isArray(data?.data) ? data.data : [];
  // A API real retorna {app:{id,ram,...},status,real_time_ram} em cada linha.
  // As rotas de admissão e estatísticas precisam dos campos do app no topo.
  if (rows.length) return rows.map(row => row?.app && typeof row.app === "object" ? { ...row.app, ...row } : row);
  return [];
}

async function testToken(token) {
  const normalized = normalizeToken(token);
  const audience = tokenAudience(normalized);
  try {
    const [me, apps] = await Promise.all([getCurrentUser(normalized), listApps(normalized)]);
    return {
      ok: true,
      apps: apps.length,
      baseURL: getBaseURL(),
      audience,
      userId: String(me?.user?.id || me?.id || ""),
    };
  } catch (error) {
    if ([401, 403].includes(Number(error?.status || 0)) && /\/api\/mcp(?:$|[,\s])/i.test(audience)) {
      const e = new Error("A chave configurada parece ser exclusiva do endpoint MCP da ShardCloud e foi recusada pela API REST de aplicações. Use uma API/token da ShardCloud que funcione na CLI/API REST (/user/me e /apps).");
      e.code = "SHARDCLOUD_MCP_SCOPED_TOKEN";
      e.status = error.status;
      e.cause = error;
      throw e;
    }
    throw error;
  }
}

async function chooseSlot() {
  const slots = getTokenSlots();
  if (!slots.length) throw Object.assign(new Error("Nenhuma API da ShardCloud foi configurada."), { code: "SHARDCLOUD_TOKEN_MISSING" });
  const checked = [];
  for (const entry of slots) {
    try {
      const result = await testToken(entry.token);
      checked.push({ ...entry, appCount: result.apps, ok: true, test: result });
    } catch (error) {
      checked.push({ ...entry, appCount: Number.MAX_SAFE_INTEGER, ok: false, error });
    }
  }
  const healthy = checked.filter((x) => x.ok).sort((a, b) => a.appCount - b.appCount || a.slot - b.slot);
  if (healthy.length) return healthy[0];
  const first = checked[0]?.error || new Error("Nenhuma API da ShardCloud respondeu corretamente.");
  first.checkedSlots = checked.map((x) => ({ slot: x.slot, ok: x.ok, code: x.error?.code || null, status: x.error?.status || null }));
  throw first;
}

async function createAppRaw(zipBuffer, { token, filename = "app.zip" } = {}) {
  if (!Buffer.isBuffer(zipBuffer) || !zipBuffer.length) throw new Error("ZIP vazio para envio à ShardCloud.");
  const normalized = normalizeToken(token);
  const form = new FormData();
  // Mesmo formato da CLI oficial: POST /apps com multipart field `project`.
  form.append("project", zipBuffer, { filename, contentType: "application/zip" });
  const client = api(normalized, 90000);
  const res = await client.post("/apps", form, {
    headers: { ...form.getHeaders(), Authorization: `Bearer ${normalized}`, Accept: "application/json" },
    timeout: 90000,
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
  });
  recordLimit(normalized, res);
  if (res.status < 200 || res.status >= 300) throw errorFrom(res, `ShardCloud create HTTP ${res.status}`);
  const id = String(res.data?.id || res.data?.app_id || res.data?.app?.id || "").trim();
  if (!id) throw new Error(`A ShardCloud criou/respondeu ao app, mas não retornou ID. Resposta: ${compactBody(res.data)}`);
  return { id, raw: res.data };
}

async function createAppFromZip(zipBuffer, options = {}) {
  const token = normalizeToken(options.token);
  const key = createHash("sha256").update(token).digest("hex");
  return withKeyLock("deploy-admission", async () => {
    const { geral, infoapps } = require("./databases");
    const registered = new Set(infoapps.all().map(row => String(row.ID || row.id)));
    for (const pending of reservations.values()) for (const app of pending) registered.add(app.id);
    const maxTotal = Number(geral.get("infra_slots") || 64);
    if (registered.size >= maxTotal) throw Object.assign(new Error("Limite de aplicações gerenciadas atingido."), { code: "HOST_CAPACITY_EXCEEDED" });
    const slot = getTokenSlots().find(entry => entry.token === token)?.slot || 1;
    const remote = await listApps(token);
    const pending = reservations.get(key) || [];
    const ids = new Set(remote.map(app => String(app.id || app.app_id || "")));
    const unseen = pending.filter(app => !ids.has(app.id));
    const requestedRam = Math.max(256, Number(options.ram) || 350);
    const check = capacity(slot, [...remote, ...unseen], requestedRam, geral.get(`host_capacity_${slot}`) || {});
    if (!check.ok) throw Object.assign(new Error("Capacidade configurada da hospedagem atingida. Adicione capacidade ou outro slot."), { code: "HOST_CAPACITY_EXCEEDED" });
    const created = await createAppRaw(zipBuffer, options);
    reservations.set(key, [...unseen, { id: created.id, ram: requestedRam }]);
    return created;
  });
}

async function getApp(appId, { token }) {
  return request(token, "GET", `/apps/${encodeURIComponent(appId)}?q=true`);
}

async function getStatus(appId, { token }) {
  return request(token, "GET", `/apps/${encodeURIComponent(appId)}/status`);
}

async function setStatus(appId, status, { token }) {
  return request(token, "POST", `/apps/${encodeURIComponent(appId)}/status`, { status: String(status) });
}

async function waitForStatus(appId, { token, wanted = ["running"], timeoutMs = 45000, intervalMs = 1000 } = {}) {
  const wantedSet = new Set((Array.isArray(wanted) ? wanted : [wanted]).map((x) => String(x).toLowerCase()));
  const started = Date.now();
  let last = "unknown";
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const data = await getStatus(appId, { token });
      last = String(data?.status || data?.state || "unknown").toLowerCase();
      if (wantedSet.has(last)) return { ok: true, status: last, raw: data };
      if (last === "not_found") throw Object.assign(new Error("Aplicação não encontrada na ShardCloud após o deploy."), { code: "SHARDCLOUD_APP_NOT_FOUND" });
    } catch (e) {
      lastError = e;
      if (e?.code === "SHARDCLOUD_APP_NOT_FOUND" || [401,403,404,429].includes(Number(e?.status))) throw e;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const e = new Error(`A ShardCloud não atingiu o estado esperado (${[...wantedSet].join("/")}). Último estado: ${last}.`);
  e.code = "SHARDCLOUD_STATUS_TIMEOUT";
  e.lastState = last;
  e.cause = lastError;
  throw e;
}

async function waitUntilProvisioned(appId, { token, timeoutMs = 45000 } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const app = await getApp(appId, { token });
      if (app?.app || app?.id || app?.project_info || app?.status) return app;
    } catch (e) { if ([401,403,404,429].includes(Number(e?.status))) throw e; lastError = e; }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const e = new Error("A aplicação foi criada, mas a ShardCloud não concluiu o provisionamento a tempo.");
  e.code = "SHARDCLOUD_PROVISION_TIMEOUT";
  e.cause = lastError;
  throw e;
}

async function updateResources(appId, { token, name, ram = 350, entrypoint = null, customCommand = null } = {}) {
  const current = await getApp(appId, { token });
  const app = current?.app || current || {};
  const currentRam = Number(app.ram || 0);
  const targetRam = Math.max(256, Math.floor(Number(ram) || 350));
  const payload = {
    name: String(name || app.name || "Aplicacao").slice(0, 100),
    description: String(app.description || ""),
    subdomain: String(app.subdomain || ""),
    ram: targetRam,
    custom_command: customCommand == null ? String(app.custom_command || "") : String(customCommand),
    entrypoint: entrypoint == null ? String(app.entrypoint || "") : String(entrypoint),
    is_downgrade: currentRam > 0 && targetRam < currentRam,
  };
  return request(token, "PUT", `/apps/${encodeURIComponent(appId)}/resources`, payload);
}

async function updateResourcesWithRetry(appId, options = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try { return await updateResources(appId, options); }
    catch (e) {
      lastError = e;
      if ([400, 401, 403, 404, 429].includes(Number(e?.status || 0))) throw e;
      await new Promise((resolve) => setTimeout(resolve, Math.min(5000, 800 * attempt)));
    }
  }
  throw lastError || new Error("Falha ao atualizar recursos na ShardCloud.");
}

async function updateVersion(appId, { token, language, version }) {
  return request(token, "PUT", `/apps/${encodeURIComponent(appId)}/version`, {
    language: String(language || "").trim(),
    version: String(version || "").trim(),
  });
}

async function getDeploys(appId, { token }) {
  const data = await request(token, "GET", `/apps/${encodeURIComponent(appId)}/deploys`);
  return Array.isArray(data) ? data : [];
}

async function getLatestDeployError(appId, { token }) {
  try {
    const deploys = await getDeploys(appId, { token });
    const ordered = [...deploys].sort((a, b) => new Date(b?.created_at || 0) - new Date(a?.created_at || 0));
    const failed = ordered.find((x) => String(x?.error || "").trim());
    return failed ? String(failed.error).slice(0, 900) : "";
  } catch { return ""; }
}

async function deleteApp(appId, { token }) {
  return request(token, "DELETE", `/apps/${encodeURIComponent(appId)}`);
}

function shellQuote(value) {
  return `'${String(value ?? "").replace(/'/g, `'"'"'`)}'`;
}

async function execCommand(appId, command, { token, timeoutMs = 10000 } = {}) {
  const normalized = normalizeToken(token);
  const client = api(normalized, Math.max(3000, Number(timeoutMs || 10000)));
  const res = await client.post(`/apps/${encodeURIComponent(appId)}/exec`, { command: String(command || "") }, {
    responseType: "stream",
    timeout: Math.max(3000, Number(timeoutMs || 10000)),
    headers: { Authorization: `Bearer ${normalized}`, Accept: "text/event-stream", "Content-Type": "application/json" },
  });
  if (res.status < 200 || res.status >= 300) {
    let raw = "";
    try { for await (const chunk of res.data) raw += chunk.toString("utf8"); } catch {}
    recordLimit(normalized, { status: res.status, headers: res.headers, data: raw });
    throw errorFrom({ status: res.status, data: raw || res.statusText }, `ShardCloud exec HTTP ${res.status}`);
  }
  return new Promise((resolve, reject) => {
    let buffer = "", output = "", settled = false;
    const timer = setTimeout(() => finish(Object.assign(new Error("Timeout aguardando resposta do console da ShardCloud."), { code: "SHARDCLOUD_EXEC_TIMEOUT" })), Math.max(3000, Number(timeoutMs || 10000)));
    const finish = (err = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { res.data.destroy(); } catch {}
      err ? reject(err) : resolve(output);
    };
    const consumeLine = (line) => {
      const trimmed = String(line || "").trimEnd();
      if (!trimmed.startsWith("data:")) return;
      const dataText = trimmed.slice(5).trim();
      if (!dataText) return;
      try {
        const event = JSON.parse(dataText);
        if (event?.output != null) output += String(event.output);
        if (event?.done === true) {
          if (Number(event.exit_code || 0) !== 0 && !output.trim()) finish(Object.assign(new Error(`Comando remoto terminou com código ${event.exit_code}.`), { code: "SHARDCLOUD_EXEC_FAILED" }));
          else finish();
        }
      } catch { output += dataText + "\n"; }
    };
    res.data.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) consumeLine(line);
    });
    res.data.on("end", () => { if (buffer) consumeLine(buffer); finish(); });
    res.data.on("error", (err) => finish(err));
  });
}

async function listFiles(appId, pathValue = "/", { token }) {
  return request(token, "GET", `/apps/${encodeURIComponent(appId)}/files`, undefined, { params: { path: apiFilePath(pathValue || "/") } });
}

function apiFilePath(filePath) {
  const clean = String(filePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (clean.includes("\0") || clean.split("/").includes("..")) throw new Error("Caminho de arquivo inválido.");
  return `/${clean}`;
}

async function readFileDirect(appId, filePath, { token }) {
  const safePath = String(filePath || "").replace(/^\/+/, "");
  if (!safePath || safePath.includes("\0")) return "";
  const client = api(token, 10000);
  const res = await client.get(`/apps/${encodeURIComponent(appId)}/file/content`, {
    params: { path: apiFilePath(safePath) },
    responseType: "arraybuffer",
    headers: { Accept: "application/octet-stream, application/json, text/plain" },
  });
  recordLimit(token, res);
  if (res.status >= 200 && res.status < 300) {
    if (Buffer.isBuffer(res.data)) return res.data.toString("utf8");
    if (res.data instanceof ArrayBuffer) return Buffer.from(res.data).toString("utf8");
    return typeof res.data === "string" ? res.data : compactBody(res.data);
  }
  if ([400, 404].includes(res.status)) return "";
  throw errorFrom(res, `ShardCloud file HTTP ${res.status}`);
}

async function readFile(appId, filePath, { token }) {
  // A documentação REST possui GET /apps/:id/file/content?path=...; usa essa
  // rota primeiro. O exec fica apenas como fallback de compatibilidade.
  try { return await readFileDirect(appId, filePath, { token }); }
  catch (directError) {
    try {
      const safePath = String(filePath || "").replace(/^\/+/, "");
      if (!safePath || safePath.includes("\0")) return "";
      return await execCommand(appId, `if [ -f ${shellQuote(safePath)} ]; then cat ${shellQuote(safePath)}; fi`, { token, timeoutMs: 8000 });
    } catch {
      throw directError;
    }
  }
}

async function writeFile(appId, filePath, content, { token }) {
  return request(token, "POST", `/apps/${encodeURIComponent(appId)}/files`, { path: apiFilePath(filePath), content: String(content ?? "") });
}

async function deletePath(appId, filePath, { token }) {
  return request(token, "DELETE", `/apps/${encodeURIComponent(appId)}/files`, { files: [apiFilePath(filePath)] });
}

module.exports = {
  cooldownInfo,
  async syncCodeArchive(appId, files, { token, language = "python" }) {
    const bundle = require("./codeTransfer.js").build(files, language);
    return withKeyLock(`shard-code:${appId}`, async () => {
      const sent = [];
      try {
        for (const part of bundle.parts) { await writeFile(appId, part.name, part.content, { token }); sent.push(part.name); }
        const output = await execCommand(appId, bundle.command, { token, timeoutMs: 90000 });
        if (!String(output || "").includes(bundle.marker)) throw new Error("A hospedagem não confirmou a integridade da atualização.");
        return { changed: files.length, files: files.map(item => item.name) };
      } catch (error) {
        if (!cooldownInfo(token)) for (const name of sent) await deletePath(appId, name, { token }).catch(() => {});
        throw error;
      }
    });
  },
  DEFAULT_BASE,
  apiFilePath,
  MAX_SLOTS,
  normalizeToken,
  decodeJwtPayload,
  tokenAudience,
  getBaseURL,
  getSlotToken,
  getTokenSlots,
  getTokenForSlot,
  getCurrentUser,
  chooseSlot,
  listApps,
  testToken,
  createAppFromZip,
  getApp,
  getStatus,
  setStatus,
  waitForStatus,
  waitUntilProvisioned,
  updateResources,
  updateResourcesWithRetry,
  updateVersion,
  getDeploys,
  getLatestDeployError,
  deleteApp,
  execCommand,
  listFiles,
  readFileDirect,
  readFile,
  writeFile,
  deletePath,
};
