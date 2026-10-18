"use strict";
function bounded(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) && number >= min ? Math.min(max, Math.floor(number)) : fallback;
}
function readyTimeout() {
  return bounded(process.env.BOT_STARTUP_TIMEOUT_SECONDS, 600, 60, 720) * 1000;
}
function capacity(slot, apps, requiredRam, limits = {}) {
  const maxApps = bounded(process.env[`SHARDCLOUD_${slot}_MAX_APPS`] || limits.maxApps, 0, 1, 10000);
  const maxRam = bounded(process.env[`SHARDCLOUD_${slot}_RAM_MB`] || limits.ramMb, 0, 256, 1048576);
  const ramKnown = apps.every(app => Number(app.ram || app.memory) > 0);
  const usedRam = apps.reduce((sum, app) => sum + Number(app.ram || app.memory || 0), 0);
  return { ok: (!maxApps || apps.length < maxApps) && (!maxRam || (ramKnown && usedRam + requiredRam <= maxRam)), usedRam, ramKnown };
}
module.exports = { readyTimeout, capacity };
