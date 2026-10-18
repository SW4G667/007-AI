"use strict";

const { infoapps, expiracao, geral } = require("./databases.js");
const shardcloud = require("./shardcloud.js");
const pterodactyl = require("./pterodactyl.js");
const sharedPteroApps = require("./sharedPteroApps.js");
const botHealth = require("./botHealth.js");
const { mapLimit } = require("./asyncLocks.js");

let remote = { updatedAt: 0, ramTotalMb: 0, ramUsedMb: 0, diskTotalMb: 0, diskUsedMb: 0, ramMeasured: 0, diskMeasured: 0, servers: 0, errors: 0 };
let pending = null;
let botStates = new Map();
const BOT_PROBE_MAX_AGE_MS = 35 * 60 * 1000;
let shardListings = new Map();
const listingKey = slot => Number(slot || 1);

async function probeBot(id, app) {
  const provider = String(app.provedor || app.provider || "").toLowerCase();
  const botId = String(app.botId || "").trim();
  const nonce = String(app.healthNonce || app.readyNonce || "").trim() || null;
  if (pterodactyl.PROVIDERS.includes(provider)) {
    const slot = pterodactyl.slotBy(provider, app.providerSlot || 1);
    if (!slot) return "error";
    const state = await sharedPteroApps.status(slot, id, { botId, nonce });
    if (state.state === "running") return botId ? "online" : "unconfirmed";
    return state.state;
  }
  if (provider === "shardcloud") {
    const auth = shardcloud.getTokenForSlot(app.shardSlot || app.providerSlot || 1);
    if (!auth?.token) return "error";
    const remoteId = String(app.remoteAppId || app.shardcloudAppId || id);
    const listed = shardListings.get(listingKey(auth.slot || app.shardSlot || app.providerSlot));
    if (!listed) return "unconfirmed";
    const status = listed.find(item => String(item.id || item.app?.id) === remoteId);
    if (!status) return "host_missing";
    const hostState = String(status?.status || status?.state || "").toLowerCase();
    if (!["running", "online", "started"].includes(hostState)) {
      return ["starting", "installing", "offline", "stopped", "error"].includes(hostState) ? hostState : "unconfirmed";
    }
    const raw = await shardcloud.readFile(remoteId, botHealth.FILE, auth).catch(() => "");
    return botId && botHealth.checkHeartbeat(raw, botId, { nonce }) ? "online" : "unconfirmed";
  }
  return "unconfirmed";
}

function localSnapshot() {
  const rows = infoapps.all?.() || [];
  const now = Math.floor(Date.now() / 1000);
  let online = 0, starting = 0, expired = 0, reservedRamMb = 0;
  for (const row of rows) {
    const id = String(row.ID || row.id || "");
    const app = row.data || row;
    const deadline = Number(expiracao.get(`${id}.expiracao`) || 0);
    if (deadline && deadline <= now) { expired++; continue; }
    const probe = botStates.get(id);
    const state = probe && Date.now() - probe.at <= BOT_PROBE_MAX_AGE_MS ? probe.state : "unconfirmed";
    if (state === "online") online++;
    else if (["starting", "installing", "running_unconfirmed"].includes(state)) starting++;
    reservedRamMb += Math.max(0, Number(app.ram || 0));
  }
  return { bots: rows.length, online, starting, expired, reservedRamMb };
}

async function refresh({ force = false } = {}) {
  if (!force && Date.now() - remote.updatedAt < 300000) return remote;
  if (pending) return pending;
  pending = (async () => {
    const slots = shardcloud.getTokenSlots();
    const pteroSlots = pterodactyl.getSlots("enzonic");
    const result = { updatedAt: Date.now(), ramTotalMb: 0, ramUsedMb: 0, diskTotalMb: 0, diskUsedMb: 0, ramMeasured: 0, diskMeasured: 0, servers: 0, errors: 0 };
    shardListings = new Map();
    const jobs = [
      ...slots.map(async slot => {
        const apps = await shardcloud.listApps(slot.token);
        shardListings.set(listingKey(slot.slot), apps);
        const configured = geral.get(`host_capacity_${slot.slot}`) || {};
        return {
          ramTotalMb: Math.max(0, Number(configured.ramMb || process.env[`SHARDCLOUD_${slot.slot}_RAM_MB`] || 0)),
          ramUsedMb: apps.reduce((sum, app) => sum + Math.max(0, Number(app.real_time_ram || 0)), 0),
          ramMeasured: apps.some(app => Number.isFinite(Number(app.real_time_ram))) ? 1 : 0,
          diskTotalMb: Math.max(0, Number(configured.diskMb || 0)),
          diskUsedMb: 0,
          diskMeasured: 0,
        };
      }),
      ...pteroSlots.map(async slot => {
        const status = await pterodactyl.testSlot(slot, slot.runtime);
        return {
          ramTotalMb: Math.max(0, Number(status.limits?.memory || 0)),
          ramUsedMb: Math.max(0, Number(status.resources?.memory_bytes || 0) / 1048576),
          ramMeasured: Number.isFinite(Number(status.resources?.memory_bytes)) ? 1 : 0,
          diskTotalMb: Math.max(0, Number(status.limits?.disk || 0)),
          diskUsedMb: Math.max(0, Number(status.resources?.disk_bytes || 0) / 1048576),
          diskMeasured: Number.isFinite(Number(status.resources?.disk_bytes)) ? 1 : 0,
        };
      }),
    ];
    for (const settled of await Promise.allSettled(jobs)) {
      if (settled.status !== "fulfilled") { result.errors++; continue; }
      result.servers++;
      for (const key of ["ramTotalMb", "ramUsedMb", "diskTotalMb", "diskUsedMb", "ramMeasured", "diskMeasured"]) result[key] += settled.value[key];
    }
    const currentStates = new Map();
    const now = Math.floor(Date.now() / 1000);
    const rows = infoapps.all?.() || [];
    let shardProbes = 0;
    const orderedRows = [...rows].sort((a,b) => Number(botStates.get(String(a.ID || a.id))?.at || 0) - Number(botStates.get(String(b.ID || b.id))?.at || 0));
    await mapLimit(orderedRows, 1, async row => {
      const id = String(row.ID || row.id || "");
      if (!id) return;
      const app = row.data || row;
      const deadline = Number(expiracao.get(`${id}.expiracao`) || 0);
      if (deadline && deadline <= now) {
        currentStates.set(id, { state: "expired", at: Date.now() });
        return;
      }
      if (app.suspended || app.runtimeState === 'suspended') { currentStates.set(id, { state: 'suspended', at: Date.now() }); return; }
      if (String(app.provedor || app.provider) === 'shardcloud' && ++shardProbes > 4) {
        const previous = botStates.get(id);
        if (previous) currentStates.set(id, previous);
        return;
      }
      try {
        currentStates.set(id, { state: await probeBot(id, app), at: Date.now() });
      } catch (error) {
        result.errors++;
        currentStates.set(id, { state: "error", at: Date.now() });
        console.warn(`[INFRA STATS] ${id}: ${String(error?.message || error).slice(0, 180)}`);
      }
    });
    botStates = currentStates;
    remote = result;
    return result;
  })();
  try { return await pending; } finally { pending = null; }
}

function snapshot() { return { ...localSnapshot(), ...remote }; }
module.exports = { localSnapshot, refresh, snapshot };
