"use strict";

const providerFetch = require("./providerFetch.js");

function createRegistry({ env = process.env, fetchImpl = providerFetch } = {}) {
  const enabled = /^(1|true|yes|on)$/i.test(String(env.ZENYX_RUNTIME_REGISTRY_ENABLED || ""));
  const url = String(env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  let origin = "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && /^[a-z0-9-]+\.supabase\.co$/i.test(parsed.hostname)) origin = parsed.origin;
  } catch {}
  const configured = enabled && !!origin && !!key;

  async function request(table, row, { conflict = true } = {}) {
    if (!configured) return { stored: false, reason: enabled ? "missing-server-credentials" : "disabled" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const suffix = conflict ? `?on_conflict=${table === "zenyx_runtime_hosts" ? "host_id" : table === "zenyx_runtime_bots" ? "app_id" : "operation_id"}` : "";
      const response = await fetchImpl(`${origin}/rest/v1/${table}${suffix}`, {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          Prefer: conflict ? "resolution=merge-duplicates,return=minimal" : "return=minimal",
        },
        body: JSON.stringify(row),
        signal: controller.signal,
      });
      if (!response.ok) {
        const error = new Error(`Registro Supabase: HTTP ${response.status}`);
        error.code = `RUNTIME_REGISTRY_HTTP_${response.status}`;
        throw error;
      }
      return { stored: true };
    } finally {
      clearTimeout(timer);
    }
  }

  async function syncHost({ slot, runtime, ownerId = "", state = "unknown", limits = {}, resources = {} }) {
    const hostId = `${slot?.provider || ""}:${slot?.serverId || ""}`;
    if (!/^[a-z][a-z0-9_-]*:[A-Za-z0-9_-]+$/.test(hostId)) throw Object.assign(new Error("Identificador de servidor inválido"), { code: "RUNTIME_HOST_INVALID" });
    return request("zenyx_runtime_hosts", {
      host_id: hostId,
      provider: String(slot.provider),
      runtime: String(runtime),
      tenant_owner_id: /^\d{16,22}$/.test(String(ownerId)) ? String(ownerId) : null,
      state: String(state || "unknown").slice(0, 40),
      memory_limit_mb: Number(limits.memory) > 0 ? Number(limits.memory) : null,
      disk_limit_mb: Number(limits.disk) > 0 ? Number(limits.disk) : null,
      cpu_limit_percent: Number(limits.cpu) > 0 ? Number(limits.cpu) : null,
      memory_used_mb: Math.max(0, Math.ceil(Number(resources.memory_bytes || 0) / 1048576)),
      disk_used_mb: Math.max(0, Math.ceil(Number(resources.disk_bytes || 0) / 1048576)),
      cpu_used_percent: Math.max(0, Number(resources.cpu_absolute || 0)),
      last_heartbeat_at: state === "running" ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    });
  }

  async function syncBot({ slot, appId, ownerId, runtime, desiredState, observedState, generation = 0, heartbeatAt = null, errorCode = null, memoryUsedMb = null }) {
    if (!/^\d{16,22}$/.test(String(ownerId))) throw Object.assign(new Error("Proprietário inválido"), { code: "RUNTIME_OWNER_INVALID" });
    if (!/^[a-zA-Z0-9_.-]{1,96}$/.test(String(appId))) throw Object.assign(new Error("Aplicação inválida"), { code: "RUNTIME_APP_INVALID" });
    if (!configured) return { stored: false, reason: enabled ? "missing-server-credentials" : "disabled" };
    return request("zenyx_runtime_bots", {
      app_id: String(appId),
      owner_discord_id: String(ownerId),
      host_id: `${slot.provider}:${slot.serverId}`,
      runtime: String(runtime),
      desired_state: desiredState === "running" ? "running" : "stopped",
      observed_state: String(observedState || "unknown").slice(0, 40),
      generation: Number.isSafeInteger(Number(generation)) ? Number(generation) : 0,
      last_heartbeat_at: heartbeatAt ? new Date(heartbeatAt).toISOString() : null,
      last_error_code: errorCode ? String(errorCode).replace(/[^A-Z0-9_]/gi, "").slice(0, 60) : null,
      memory_used_mb: memoryUsedMb != null && Number.isFinite(Number(memoryUsedMb)) && Number(memoryUsedMb) >= 0 ? Number(memoryUsedMb) : null,
      updated_at: new Date().toISOString(),
    });
  }

  async function recordEvent({ appId, ownerId, eventCode, state, memoryMb = null, cpuPercent = null }) {
    if (!/^\d{16,22}$/.test(String(ownerId)) || !/^[a-zA-Z0-9_.-]{1,96}$/.test(String(appId))) {
      throw Object.assign(new Error("Evento sem proprietário ou aplicação válida"), { code: "RUNTIME_EVENT_INVALID" });
    }
    const code = String(eventCode || "").toUpperCase();
    if (!/^(RUNNING|STARTING|INSTALLING|OFFLINE|ERROR)$/.test(code)) {
      throw Object.assign(new Error("Código de evento inválido"), { code: "RUNTIME_EVENT_INVALID" });
    }
    const detail = {};
    if (memoryMb != null && Number.isFinite(Number(memoryMb)) && Number(memoryMb) >= 0) detail.memoryMb = Number(memoryMb);
    if (cpuPercent != null && Number.isFinite(Number(cpuPercent)) && Number(cpuPercent) >= 0) detail.cpuPercent = Number(cpuPercent);
    return request("zenyx_runtime_events", {
      app_id: String(appId), owner_discord_id: String(ownerId), event_code: code,
      state: String(state || "unknown").slice(0, 40), detail,
    }, { conflict: false });
  }

  return { configured, enabled, syncHost, syncBot, recordEvent };
}

module.exports = { createRegistry, registry: createRegistry() };
