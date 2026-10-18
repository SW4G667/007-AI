"use strict";

/**
 * Fonte única de autorização administrativa do Manager.
 *
 * Aceita OWNER_ID/OWNER_IDS do .env, owner salvo no banco e entradas de
 * databases/Perms.json. Isso evita o bug em que o usuário configurava o ID
 * no .env mas /panel e /sync consultavam apenas databases/config.json.
 */

const fs = require("fs");
const path = require("path");
const { geral, perms } = require("./databases.js");

const ROOT = path.resolve(__dirname, "../..");
const ROOT_CONFIG = path.join(ROOT, "config.json");

function normalizeSnowflake(value) {
  const text = String(value ?? "").trim();
  return /^\d{15,22}$/.test(text) ? text : "";
}

function splitIds(value) {
  if (Array.isArray(value)) return value.flatMap(splitIds);
  if (value === undefined || value === null) return [];
  return String(value).replace(/<@!?(\d+)>/g, "$1").replace(/[\[\]"']/g, "")
    .split(/[\s,;|]+/g)
    .map(normalizeSnowflake)
    .filter(Boolean);
}

function safeRootConfig() {
  try {
    return JSON.parse(fs.readFileSync(ROOT_CONFIG, "utf8"));
  } catch (_) {
    return {};
  }
}

function addId(set, value) {
  for (const id of splitIds(value)) set.add(id);
}

function configuredOwnerIds() {
  const ids = new Set();
  try {
    const text = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = line.trim().match(/^(?:export\s+)?(?:OWNER_ID|OWNER_IDS|ADMIN_ID|ADMIN_IDS)\s*=\s*(.*)$/);
      if (match) addId(ids, match[1].split(/\s+#/)[0]);
    }
  } catch {}

  // .env / variáveis do host têm prioridade e são lidas a cada chamada.
  addId(ids, process.env.OWNER_ID);
  addId(ids, process.env.OWNER_IDS);
  addId(ids, process.env.ADMIN_ID);
  addId(ids, process.env.ADMIN_IDS);

  // Banco atual do Manager.
  try {
    for (const key of ["owner", "owner_id", "ownerId", "dono", "dono_id", "admin_id"]) {
      addId(ids, geral.get(key));
    }
  } catch (_) {}

  // Compatibilidade: alguns Managers antigos guardavam o ID no config.json raiz.
  const cfg = safeRootConfig();
  for (const key of ["owner", "owner_id", "ownerId", "dono", "dono_id", "admin_id", "developer_id"]) {
    addId(ids, cfg?.[key]);
  }

  return [...ids];
}

function permissionIds() {
  const ids = new Set();

  try {
    const rows = typeof perms?.all === "function" ? perms.all() : [];
    for (const row of rows || []) {
      if (!row) continue;

      // wio.db normalmente retorna { ID, data }.
      addId(ids, row.ID);
      addId(ids, row.id);
      addId(ids, row.key);

      const data = row.data;
      if (typeof data === "string" || typeof data === "number") {
        addId(ids, data);
      } else if (data && typeof data === "object") {
        for (const key of ["id", "ID", "userId", "user_id", "owner", "dono"]) {
          addId(ids, data[key]);
        }
      }
    }
  } catch (_) {}

  return [...ids];
}

function isAdminUser(userId) {
  const id = normalizeSnowflake(userId);
  if (!id) return false;

  if (configuredOwnerIds().includes(id)) return true;

  try {
    if (typeof perms?.has === "function" && perms.has(id)) return true;
  } catch (_) {}

  return permissionIds().includes(id);
}

function authSourceFor(userId) {
  const id = normalizeSnowflake(userId);
  if (!id) return "invalid-id";
  if (configuredOwnerIds().includes(id)) return "owner";
  try {
    if (typeof perms?.has === "function" && perms.has(id)) return "permissions";
  } catch (_) {}
  if (permissionIds().includes(id)) return "permissions";
  return "none";
}

function primaryOwnerId() {
  return configuredOwnerIds()[0] || "";
}

module.exports = {
  normalizeSnowflake,
  splitIds,
  configuredOwnerIds,
  permissionIds,
  isAdminUser,
  authSourceFor,
  primaryOwnerId,
};
