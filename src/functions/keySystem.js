"use strict";

const crypto = require("crypto");
const { JsonDatabase } = require("wio.db");

const keysDb = new JsonDatabase({ databasePath: "./databases/keys.json" });
const locks = new Set();

function safeGet(key, fallback = null) {
  try {
    const value = keysDb.get(key);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function safeSet(key, value) {
  return keysDb.set(key, value);
}

function getProductPlans(product) {
  const value = product || {};
  const money = (field, fallback) => Number(value[field] ?? fallback);
  const plans = {
    diario: { key: "diario", label: "Diário", days: 1, price: money("diario", 1.2) },
    mensal: { key: "mensal", label: "Mensal", days: 30, price: money("mensal", value.valor ?? 5.5) },
    trimensal: { key: "trimensal", label: "Trimensal", days: 90, price: money("trimensal", 20.5) },
    anual: { key: "anual", label: "Anual", days: 365, price: money("anual", 69.9) },
  };

  if (Array.isArray(value.planosExtras)) {
    value.planosExtras.forEach((plan, index) => {
      if (!plan || !plan.nome || !Number(plan.dias)) return;
      plans[`extra_${index}`] = {
        key: `extra_${index}`,
        label: String(plan.nome).slice(0, 80),
        days: Number(plan.dias),
        price: Number(plan.valor || 0),
      };
    });
  }

  return plans;
}

function createKeyId() {
  return `LS-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
}

function generateKeys({ productId, productName, planKey, planLabel, durationDays, quantity = 1, createdBy }) {
  const amount = Math.max(1, Math.min(100, Number(quantity) || 1));
  const generated = [];

  for (let index = 0; index < amount; index++) {
    let keyId;
    do {
      keyId = createKeyId();
    } while (safeGet(keyId));

    const record = {
      key: keyId,
      productId: String(productId),
      productName: String(productName || productId),
      planKey: String(planKey),
      planLabel: String(planLabel || planKey),
      durationDays: Number(durationDays),
      status: "available",
      createdBy: String(createdBy || "system"),
      createdAt: new Date().toISOString(),
    };

    safeSet(keyId, record);
    generated.push(record);
  }

  return generated;
}

function normalizeKey(value) {
  return String(value || "").trim().toUpperCase();
}

function findKey(value) {
  const key = normalizeKey(value);
  if (!key) return null;
  const record = safeGet(key, null);
  if (!record || typeof record !== "object") return null;
  return { ...record, key };
}

function consumeKey(value, userId, extra = {}) {
  const key = normalizeKey(value);
  if (!key || locks.has(key)) return { ok: false, reason: "busy" };

  locks.add(key);
  try {
    const current = findKey(key);
    if (!current) return { ok: false, reason: "not_found" };
    if (current.status !== "available") return { ok: false, reason: "used", record: current };

    const consumed = {
      ...current,
      status: "redeemed",
      redeemedBy: String(userId || ""),
      redeemedAt: new Date().toISOString(),
      ...extra,
    };
    safeSet(key, consumed);
    return { ok: true, record: consumed };
  } finally {
    locks.delete(key);
  }
}

module.exports = {
  keysDb,
  getProductPlans,
  generateKeys,
  findKey,
  consumeKey,
  normalizeKey,
};
