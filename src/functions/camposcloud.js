"use strict";

const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const fetch = require("node-fetch");
const FormData = require("form-data");

function readConfigValue(key) {
  const files = [path.resolve(process.cwd(), "databases/config.json"), path.resolve(__dirname, "../../databases/config.json")];
  for (const filePath of files) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8") || "{}");
      if (parsed?.[key]) return String(parsed[key]).trim();
    } catch {}
  }
  return "";
}

const CAMPOSCLOUD_API_BASE = String(
  process.env.CAMPOSCLOUD_API_BASE || readConfigValue("camposcloud_api_base") || "https://api.camposcloud.com"
).replace(/\/$/, "");
const DEFAULT_TIMEOUT_MS = 45000;
const UPLOAD_TIMEOUT_MS = 120000;

class CamposCloudApiError extends Error {
  constructor(message, { status = 500, body = null, raw = "", headers = null } = {}) {
    super(message);
    this.name = "CamposCloudApiError";
    this.status = status;
    this.body = body;
    this.raw = raw;
    this.headers = headers;
  }
}

function parseJson(text) {
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { raw: text }; }
}
function shorten(value, max = 1200) {
  const text = String(value || "");
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}
function responseMessage(body, raw, status) {
  return String(body?.message || body?.error || body?.code || body?.msg || body?.status || (raw && shorten(raw, 500)) || `CamposCloud HTTP ${status}`);
}
function readConfigToken() {
  const candidatePaths = [path.resolve(process.cwd(), "databases/config.json"), path.resolve(__dirname, "../../databases/config.json")];
  for (const filePath of candidatePaths) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8") || "{}");
      const token = String(parsed?.camposcloud_token || parsed?.camposcloud_api_key || parsed?.CAMPOSCLOUD_TOKEN || parsed?.apikey || "").trim();
      if (token) return token;
    } catch {}
  }
  return "";
}
function getCamposCloudToken() {
  return String(process.env.CAMPOSCLOUD_TOKEN || process.env.CAMPOSCLOUD_API_TOKEN || process.env.CAMPOSCLOUD_API_KEY || readConfigToken() || "").trim();
}
function normalizeEndpoint(endpoint) {
  const value = String(endpoint || "");
  if (/^https?:\/\//i.test(value)) return value;
  return `${CAMPOSCLOUD_API_BASE}/${value.replace(/^\/+/, "")}`;
}

async function requestResult(method, endpoint, options = {}) {
  const token = String(options.token || getCamposCloudToken()).trim();
  if (!token) throw new CamposCloudApiError("Token da CamposCloud não configurado. Use CAMPOSCLOUD_TOKEN ou databases/config.json -> camposcloud_token.", { status: 401 });
  const controller = new AbortController();
  const timeoutMs = Number(options.timeout || DEFAULT_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  headers.Authorization = headers.Authorization || `Bearer ${token}`;
  headers.Accept = headers.Accept || "application/json";
  if (body instanceof FormData) Object.assign(headers, body.getHeaders());
  else if (body !== undefined && body !== null && typeof body === "object" && !Buffer.isBuffer(body)) {
    if (!headers["Content-Type"] && !headers["content-type"]) headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const url = normalizeEndpoint(endpoint);
  try {
    const response = await fetch(url, { method: String(method || "GET").toUpperCase(), headers, body, signal: controller.signal });
    const isBuffer = options.responseType === "buffer";
    const raw = isBuffer ? null : await response.text().catch(() => "");
    const parsed = isBuffer ? await response.buffer() : parseJson(raw);
    const result = { ok: response.ok, status: response.status, body: parsed, raw: raw || "", headers: response.headers, url };
    if (!response.ok && options.throwOnError !== false) throw new CamposCloudApiError(responseMessage(parsed, raw, response.status), { status: response.status, body: parsed, raw, headers: response.headers });
    return result;
  } catch (error) {
    if (error?.name === "AbortError") throw new CamposCloudApiError(`Timeout: sem resposta da CamposCloud em ${timeoutMs}ms.`, { status: 408 });
    throw error;
  } finally { clearTimeout(timer); }
}
async function request(method, endpoint, options = {}) {
  return (await requestResult(method, endpoint, options)).body;
}
function extractApps(payload) {
  const apps = payload?.applications ?? payload?.apps ?? payload?.data?.applications ?? payload?.data ?? payload;
  if (apps instanceof Map) return Array.from(apps.values());
  if (Array.isArray(apps)) return apps;
  if (apps && typeof apps === "object") return [apps];
  return [];
}
function extractOne(payload) {
  const value = payload?.application ?? payload?.app ?? payload?.data?.application ?? payload?.data?.app ?? payload?.data ?? payload;
  if (Array.isArray(value)) return value[0] || null;
  return value && typeof value === "object" ? value : null;
}
function extractStatus(payload) {
  const raw = extractOne(payload) || payload || {};
  const metrics = raw?.currentResourceMetrics || raw?.resourceMetrics || {};
  const statusText = String(raw?.status || raw?.state || metrics?.status || "").toLowerCase();
  const online = typeof metrics?.online === "boolean" ? metrics.online : ["active", "running", "online", "up", "started"].includes(statusText);
  return { ...raw, online, status: online ? "running" : (statusText || "stopped") };
}
function appIdFrom(value) {
  const app = extractOne(value) || value?.app || value?.data || value || {};
  return String(app?._id || app?.id || app?.appId || app?.appID || app?.applicationId || app?.applicationID || app?.app_id || value?._id || value?.id || value?.appId || value?.appID || value?.applicationId || value?.applicationID || value?.app_id || "").trim();
}
async function listApplications({ token } = {}) { return extractApps(await request("GET", "/v1/apps", { token })); }
async function getApplication(appId, { token } = {}) { return extractOne(await request("GET", `/v1/apps/${encodeURIComponent(appId)}`, { token })); }
async function getApplicationStatus(appId, { token } = {}) { return extractStatus(await getApplication(appId, { token })); }
async function startApplication(appId, { token } = {}) { return request("POST", `/v1/apps/${encodeURIComponent(appId)}/start`, { token }); }
async function stopApplication(appId, { token } = {}) { return request("POST", `/v1/apps/${encodeURIComponent(appId)}/stop`, { token }); }
async function restartApplication(appId, { token } = {}) { return request("POST", `/v1/apps/${encodeURIComponent(appId)}/restart`, { token }); }
async function deleteApplication(appId, { token } = {}) { return request("DELETE", `/v1/apps/${encodeURIComponent(appId)}/delete`, { token }); }

function appUpdateDefaults(app, overrides = {}) {
  const source = app || {};
  return {
    appName: String(overrides.appName ?? source.name ?? "Aplicacao").slice(0, 80),
    memoryMB: Math.max(256, Math.floor(Number(overrides.memoryMB ?? source.allocatedMemoryMB ?? 256) || 256)),
    startupCommand: String(overrides.startupCommand ?? source.startupCommand ?? ""),
    runtimeEnvironment: overrides.runtimeEnvironment ?? source.runtimeEnvironment ?? "nodejs",
    autoRestartEnabled: overrides.autoRestartEnabled ?? source.autoRestartEnabled ?? true,
    exposedViaWeb: overrides.exposedViaWeb ?? source.exposedViaWeb ?? false,
  };
}
async function updateApplication(appId, updates = {}, { token } = {}) {
  let current = updates.currentApplication;
  if (!current) { try { current = await getApplication(appId, { token }); } catch { current = {}; } }
  return request("POST", `/v1/apps/${encodeURIComponent(appId)}/update`, { token, body: appUpdateDefaults(current, updates) });
}
async function updateApplicationRam(appId, ramMB, { token } = {}) { return updateApplication(appId, { memoryMB: ramMB }, { token }); }
async function updateApplicationProfile(appId, { name } = {}, { token } = {}) { return updateApplication(appId, { appName: name }, { token }); }
function appendFormValue(form, name, value) { if (value !== undefined && value !== null) form.append(name, typeof value === "boolean" ? String(value) : String(value)); }

async function uploadApplication({ fileBuffer, fileName = "application.zip", appName = "Aplicacao", mainFile = "index.js", memoryMB = 256, runtimeEnvironment = "nodejs", autoRestartEnabled = true, startupCommand = "", exposedViaWeb = false, team = "", token } = {}) {
  if (!Buffer.isBuffer(fileBuffer) || !fileBuffer.length) throw new Error("O arquivo ZIP está vazio ou não é um Buffer válido.");
  const form = new FormData();
  form.append("file", fileBuffer, { filename: String(fileName || "application.zip"), contentType: "application/zip" });
  appendFormValue(form, "appName", appName);
  appendFormValue(form, "mainFile", mainFile);
  appendFormValue(form, "memoryMB", Math.max(256, Math.floor(Number(memoryMB) || 256)));
  appendFormValue(form, "runtimeEnvironment", runtimeEnvironment);
  appendFormValue(form, "autoRestartEnabled", autoRestartEnabled);
  appendFormValue(form, "startupCommand", startupCommand);
  appendFormValue(form, "exposedViaWeb", exposedViaWeb);
  appendFormValue(form, "team", team);
  return request("POST", "/v1/apps/create", { token, body: form, timeout: UPLOAD_TIMEOUT_MS });
}
async function uploadApplicationFile(appId, { fileBuffer, fileName = "file.txt", directory = "", token } = {}) {
  if (!Buffer.isBuffer(fileBuffer)) fileBuffer = Buffer.from(String(fileBuffer ?? ""), "utf8");
  const form = new FormData();
  form.append("file", fileBuffer, { filename: String(fileName || "file.txt") });
  const query = directory ? `?path=${encodeURIComponent(normalizeRemotePath(directory))}` : "";
  return request("POST", `/v1/apps/${encodeURIComponent(appId)}/upload${query}`, { token, body: form, timeout: UPLOAD_TIMEOUT_MS });
}
async function commitApplication(appId, { fileBuffer, fileName = "update.zip", token } = {}) { return uploadApplicationFile(appId, { fileBuffer, fileName, token }); }
function normalizeRemotePath(value) {
  const raw = String(value || "/").replace(/\\/g, "/");
  const normalized = `/${raw.replace(/^\/+/, "")}`.replace(/\/+/g, "/");
  return normalized === "" ? "/" : normalized;
}
function remoteEntryPath(cPath, item) {
  const itemPath = String(item?.path || "").trim();
  if (itemPath) return normalizeRemotePath(itemPath);
  const base = normalizeRemotePath(cPath || "/");
  const name = String(item?.name || "").replace(/^\/+/, "");
  return normalizeRemotePath(base === "/" ? `/${name}` : `${base}/${name}`);
}
async function listApplicationFiles(appId, cPath = "/", { token } = {}) {
  const requestedPath = String(cPath || "/").trim() || "/";
  const payload = await request("GET", `/v1/apps/${encodeURIComponent(appId)}/files?path=${encodeURIComponent(requestedPath)}`, { token });
  const entries = Array.isArray(payload?.files) ? payload.files : Array.isArray(payload?.data?.files) ? payload.data.files : Array.isArray(payload) ? payload : [];
  return entries.map((item) => ({ ...item, name: String(item?.name || ""), type: item?.isDirectory ? "directory" : "file", path: remoteEntryPath(requestedPath, item) }));
}
async function readApplicationFile(appId, filePath, { token } = {}) {
  const result = await requestResult("GET", `/v1/apps/${encodeURIComponent(appId)}/download?path=${encodeURIComponent(normalizeRemotePath(filePath))}`, { token, responseType: "buffer" });
  return Buffer.isBuffer(result.body) ? result.body.toString("utf8") : String(result.body || "");
}
async function editApplicationFile(appId, cPath, fileContent, { token } = {}) {
  const normalized = normalizeRemotePath(cPath);
  const segments = normalized.split("/").filter(Boolean);
  const fileName = segments.pop() || "file.txt";
  const directory = segments.length ? `/${segments.join("/")}` : "/";
  return uploadApplicationFile(appId, { fileBuffer: Buffer.from(String(fileContent ?? ""), "utf8"), fileName, directory, token });
}
async function createApplicationFile(appId, cPath, _typeFile = "file", { token } = {}) { return editApplicationFile(appId, cPath, "", { token }); }
async function writeApplicationFile(appId, cPath, fileContent, { token } = {}) { return editApplicationFile(appId, cPath, fileContent, { token }); }
async function deleteApplicationFiles(appId, files, { token } = {}) {
  const paths = (Array.isArray(files) ? files : [files]).map((file) => normalizeRemotePath(file)).filter(Boolean);
  return request("DELETE", `/v1/apps/${encodeURIComponent(appId)}/files`, { token, body: { files: paths } });
}
async function getApplicationBackup() { throw new CamposCloudApiError("Backup remoto não está disponível na API pública da CamposCloud.", { status: 501 }); }
async function executeApplicationCommand() { throw new CamposCloudApiError("Execução remota de comandos não está disponível na API pública da CamposCloud.", { status: 501 }); }

function legacyEndpointPath(parsed) { return parsed.pathname.replace(/^\/v[0-9]+/, "").replace(/^\/api/, "") || "/"; }
function toLegacyBody(payload, endpointPath) {
  if (endpointPath === "/apps") return extractApps(payload);
  if (/^\/apps\/[^/]+$/.test(endpointPath)) return extractOne(payload) || payload;
  if (/\/status$/.test(endpointPath)) return extractStatus(payload);
  if (/\/files$/.test(endpointPath)) return Array.isArray(payload) ? payload : (payload?.files || []);
  return payload;
}
async function requestLegacyData(url, options = {}) {
  const parsed = new URL(String(url));
  const endpointPath = legacyEndpointPath(parsed);
  const method = String(options.method || "GET").toUpperCase();
  const match = endpointPath.match(/^\/apps\/([^/]+)(.*)$/);
  const appId = match ? decodeURIComponent(match[1]) : "";
  const suffix = match ? match[2] : "";
  const token = options.token;
  if (endpointPath === "/apps" && method === "GET") return toLegacyBody(await request("GET", "/v1/apps", { token }), endpointPath);
  if (endpointPath === "/apps" && method !== "GET") throw new CamposCloudApiError("A criação de aplicações na CamposCloud deve usar uploadApplication() com POST /v1/apps/create.", { status: 400 });
  if (match && !suffix && method === "GET") return toLegacyBody(await request("GET", `/v1/apps/${encodeURIComponent(appId)}`, { token }), endpointPath);
  if (match && !suffix && method === "DELETE") return request("DELETE", `/v1/apps/${encodeURIComponent(appId)}/delete`, { token });
  if (match && suffix === "/status" && method === "GET") return getApplicationStatus(appId, { token });
  if (match && suffix === "/status" && method === "POST") {
    let body = options.body; if (typeof body === "string") body = parseJson(body);
    const status = String(body?.status || "").toLowerCase();
    const route = status === "restart" ? "restart" : (status === "stop" ? "stop" : "start");
    return request("POST", `/v1/apps/${encodeURIComponent(appId)}/${route}`, { token });
  }
  if (match && suffix === "/files" && method === "GET") return listApplicationFiles(appId, parsed.searchParams.get("path") || "/", { token });
  if (match && suffix === "/files" && method === "POST") {
    let body = options.body; if (typeof body === "string") body = parseJson(body);
    return writeApplicationFile(appId, body?.path || body?.cPath, body?.content ?? body?.fileContent ?? "", { token });
  }
  if (match && suffix === "/files" && method === "DELETE") {
    let body = options.body; if (typeof body === "string") body = parseJson(body);
    return deleteApplicationFiles(appId, body?.files || body?.path || [], { token });
  }
  throw new CamposCloudApiError(`Rota legada não mapeada para a CamposCloud: ${method} ${endpointPath}`, { status: 404 });
}
async function requestLegacyResult(url, options = {}) {
  try { return { ok: true, status: 200, body: await requestLegacyData(url, options), raw: "", headers: null }; }
  catch (error) { return { ok: false, status: Number(error?.status || 500), body: error?.body || { message: error?.message || String(error) }, raw: error?.raw || "", headers: error?.headers || null }; }
}

module.exports = {
  CAMPOSCLOUD_API_BASE, CamposCloudApiError, getCamposCloudToken, request, requestResult, requestLegacyData, requestLegacyResult,
  listApplications, getApplication, getApplicationStatus, startApplication, stopApplication, restartApplication, deleteApplication,
  updateApplication, updateApplicationRam, updateApplicationProfile, uploadApplication, uploadApplicationFile, commitApplication,
  listApplicationFiles, readApplicationFile, editApplicationFile, createApplicationFile, writeApplicationFile, deleteApplicationFiles,
  getApplicationBackup, executeApplicationCommand, appIdFrom, extractApps, extractOne, extractStatus, normalizeRemotePath,
};
