"use strict";

const fs = require("fs");
const path = require("path");
const { JsonDatabase } = require("wio.db");

// Resolve against the Manager installation, not the shell's working directory.
// Hosts and service managers may start this process from a different cwd;
// using process.cwd() would silently open a new empty secrets database.
const dir = path.resolve(__dirname, "..", "..", "databases");
fs.mkdirSync(dir, { recursive: true });

const secrets = new JsonDatabase({ databasePath: path.join(dir, "secrets.json") });

function normalizeKey(key) {
  return String(key || "").trim();
}

function get(key, fallback = "") {
  const safeKey = normalizeKey(key);
  if (!safeKey) return fallback;
  try {
    const value = secrets.get(safeKey);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

/**
 * wio.db rejects some empty values with `DatabaseError: Unapproved value!`.
 * Optional secrets are therefore removed instead of trying to persist an
 * empty string/null/undefined. This keeps modal fields optional without
 * breaking the interaction handler.
 */
function set(key, value) {
  const safeKey = normalizeKey(key);
  if (!safeKey) throw new Error("Chave de segredo inválida.");

  if (value === undefined || value === null) {
    del(safeKey);
    return null;
  }

  if (typeof value === "string") {
    const normalized = value.trim();
    if (!normalized) {
      del(safeKey);
      return null;
    }
    return secrets.set(safeKey, normalized);
  }

  return secrets.set(safeKey, value);
}

function del(key) {
  const safeKey = normalizeKey(key);
  if (!safeKey) return null;
  try {
    return secrets.delete(safeKey);
  } catch {
    return null;
  }
}

function configured(key) {
  return String(get(key, "")).trim().length > 0;
}

function mask(value) {
  const s = String(value || "").trim();
  if (!s) return "não configurado";
  if (s.length <= 8) return "••••••••";
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

module.exports = { secrets, get, set, del, configured, mask };
