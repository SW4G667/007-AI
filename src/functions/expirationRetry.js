"use strict";

const POLICIES = Object.freeze({
  stop: { firstMs: 60_000, maximumMs: 15 * 60_000 },
  finalDelete: { firstMs: 30_000, maximumMs: 30 * 60_000 },
});

function keys(kind) {
  if (!Object.hasOwn(POLICIES, kind)) throw new Error("Tipo de tentativa de expiração inválido.");
  return { attempts: `${kind}RetryAttempts`, nextAt: `${kind}NextRetryAt` };
}

function delayFor(kind, attempt, random = Math.random) {
  const policy = POLICIES[kind];
  if (!policy) throw new Error("Tipo de tentativa de expiração inválido.");
  const exponent = Math.min(16, Math.max(0, Math.floor(Number(attempt) || 1) - 1));
  const base = Math.min(policy.maximumMs, policy.firstMs * 2 ** exponent);
  const jitter = Math.max(0, Math.min(1, Number(random()) || 0));
  return Math.round(base * (0.8 + 0.4 * jitter));
}

function isDue(db, appId, kind, now = Date.now()) {
  const { nextAt } = keys(kind);
  return Number(db.get(`${appId}.${nextAt}`) || 0) <= now;
}

function failed(db, appId, kind, now = Date.now(), random = Math.random) {
  const { attempts, nextAt } = keys(kind);
  const previous = Number(db.get(`${appId}.${attempts}`) || 0);
  const attempt = Math.min(20, Math.max(0, Number.isFinite(previous) ? Math.floor(previous) : 0) + 1);
  const delayMs = delayFor(kind, attempt, random);
  const retryAt = now + delayMs;
  db.set(`${appId}.${attempts}`, attempt);
  db.set(`${appId}.${nextAt}`, retryAt);
  return { attempt, delayMs, retryAt };
}

function succeeded(db, appId, kind) {
  const { attempts, nextAt } = keys(kind);
  db.delete(`${appId}.${attempts}`);
  db.delete(`${appId}.${nextAt}`);
}

module.exports = { delayFor, isDue, failed, succeeded };
