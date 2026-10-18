"use strict";

const { apps, infoapps, appsuser } = require("./databases.js");

function normalizeIds(raw) {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string") return raw.split(",").map((x) => x.trim()).filter(Boolean);
  if (raw && typeof raw === "object") return Object.values(raw).map(String);
  return [];
}

function collectOwnedAppIds(userId, indexed, rows, lookup) {
  const owner = String(userId || "");
  const result = new Set();
  for (const id of normalizeIds(indexed)) {
    const record = lookup(id);
    if (record && [record.owner, record.cliente].some((x) => String(x || "") === owner)) result.add(id);
  }
  // AppsUsers.json é apenas um índice; InfoApps.json é o registro persistido.
  // Um patch não deve exigir excluir e recriar a aplicação para repará-lo.
  for (const row of rows || []) {
    const id = String(row?.ID || row?.id || row?.data?.id || "");
    const data = row?.data || row || {};
    if (id && [data.owner, data.cliente].some((x) => String(x || "") === owner)) result.add(id);
  }
  return [...result];
}

/**
 * Repairs derived application indexes from the canonical InfoApps records.
 * Older Manager redeploys could leave Apps.json/AppsUsers.json stale, which
 * made a valid bot disappear from the customer panel until it was recreated.
 * The operation is idempotent and never deletes application data.
 */
function repairApplicationIndexes() {
  const rows = infoapps.all?.() || [];
  for (const row of rows) {
    const id = String(row?.ID || row?.id || row?.data?.id || "").trim();
    const data = row?.data && typeof row.data === "object" ? row.data : row || {};
    if (!id) continue;
    try {
      if (!apps.has(id)) apps.set(id, id);
    } catch (error) {
      console.warn(`[APP-INDEX] Apps.json repair failed for ${id}:`, error?.message || error);
    }
    for (const owner of [data.owner, data.cliente]) {
      const userId = String(owner || "").trim();
      if (!userId) continue;
      try {
        const current = normalizeIds(appsuser.get(userId));
        if (!current.includes(id)) appsuser.set(userId, [...current, id]);
      } catch (error) {
        console.warn(`[APP-INDEX] AppsUsers.json repair failed for ${userId}:`, error?.message || error);
      }
    }
  }
  return rows.length;
}

function getOwnedAppIds(userId) {
  const owner = String(userId || "");
  repairApplicationIndexes();
  return collectOwnedAppIds(owner, appsuser.get(owner), infoapps.all?.(), (id) => infoapps.get(id));
}

module.exports = { getOwnedAppIds, collectOwnedAppIds, normalizeIds, repairApplicationIndexes };
