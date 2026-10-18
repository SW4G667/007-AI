"use strict";

const { infoapps, expiracao } = require("./databases.js");
const { profileKeyFor } = require("./managedProfiles.js");

const discordId = (value) => /^\d{15,22}$/.test(String(value || ""));

function collectInventory(rows = infoapps.all?.() || []) {
  const result = [];
  for (const row of rows) {
    const data = row?.data && typeof row.data === "object" ? row.data : row || {};
    const id = String(row?.ID || row?.id || data.id || "").trim();
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) continue;
    const owners = [...new Set([data.owner, data.cliente].map(String).filter(discordId))];
    if (!owners.length) continue;
    const expirySeconds = Number(expiracao.get(`${id}.expiracao`) || 0);
    const expiresAt = Number.isSafeInteger(expirySeconds) && expirySeconds > 0 ? new Date(expirySeconds * 1000).toISOString() : null;
    const suspended = data.suspended === true || String(data.runtimeState || "").toLowerCase() === "suspended";
    const status = suspended ? "suspended" : expiresAt ? expirySeconds * 1000 <= Date.now() ? "expired" : "active" : "unknown";
    const label = String(data.nome || data.name || data.bot_name || "Aplicação Valtrex").replace(/[\r\n\t]/g, " ").trim().slice(0, 80);
    const profile = profileKeyFor(data) || "other";
    const botId = discordId(data.botId) ? String(data.botId) : null;
    for (const ownerId of owners) result.push({ id, ownerId, botId, label, profile, status, expiresAt });
  }
  return result;
}

async function syncInventory(token, { fetchImpl = fetch, baseUrl = process.env.VALTREX_CLOUD_URL || "https://valtrexapplications.vercel.app" } = {}) {
  if (!token) throw new Error("Token do Manager ausente.");
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash)
    throw new Error("VALTREX_CLOUD_URL deve ser HTTPS sem credenciais.");
  const apps = collectInventory();
  if (apps.length > 500) throw new Error("Catálogo com mais de 500 vínculos; revise o limite antes de sincronizar.");
  const response = await fetchImpl(`${parsed.origin}/api/manager/sync`, {
    method: "POST", headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ apps }), signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Object.assign(new Error(`Inventário HTTP ${response.status}`), { status: response.status });
  const data = await response.json();
  return Number(data.synced || 0);
}

module.exports = { collectInventory, syncInventory };
