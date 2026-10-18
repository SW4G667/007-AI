"use strict";
const fs = require("fs");
const path = require("path");
const disabledCommands = new Set(["create_mass_coupon.js", "remove_mass_coupon.js", "entregar.js", "ganerate_pix.js", "ManageItemMessage.js", "ManageProductMessage.js", "ManageStockMessage.js"]);

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function loadCommands(client) {
  const root = path.resolve("./ComandosSlash");
  const commands = [];
  const names = new Set();
  for (const folder of fs.readdirSync(root, { withFileTypes: true }).filter(x => x.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))) {
    const dir = path.join(root, folder.name);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).filter(x => x.isFile() && x.name.endsWith(".js")).sort((a,b)=>a.name.localeCompare(b.name))) {
      if (disabledCommands.has(entry.name)) continue;
      const file = path.join(dir, entry.name);
      try {
        delete require.cache[require.resolve(file)];
        const command = require(file);
        if (!command?.name) { console.warn(`[Slash] ignorado ${file}: sem name`); continue; }
        if (names.has(command.name)) { console.warn(`[Slash] duplicado /${command.name}: ${file}`); continue; }
        names.add(command.name);
        client.slashCommands.set(command.name, command);
        commands.push(command);
      } catch (error) {
        console.error(`[Slash] falha ao carregar ${file}:`, error?.stack || error);
      }
    }
  }
  console.log(`[Slash] ${commands.length} comando(s) carregado(s): ${commands.map(x=>`/${x.name}`).join(", ")}`);
  return commands;
}

async function syncCommands(client, commands) {
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      await client.application.commands.set(commands);
      const remote = await client.application.commands.fetch();
      const expected = new Set(commands.map(x => String(x.name)));
      const got = new Set([...remote.values()].map(x => String(x.name)));
      const missing = [...expected].filter(x => !got.has(x));
      const stale = [...got].filter(x => !expected.has(x));
      if (missing.length || stale.length) throw new Error(`verificação divergente missing=[${missing}] stale=[${stale}]`);
      console.log(`[Slash] sincronização confirmada: ${got.size} comando(s).`);
      return true;
    } catch (error) {
      lastError = error;
      console.warn(`[Slash] sync ${attempt}/4 falhou: ${error?.message || error}`);
      if (attempt < 4) await sleep(1500 * attempt * attempt);
    }
  }
  console.error("[Slash] sincronização não confirmada:", lastError?.stack || lastError);
  return false;
}

module.exports = {
  run(client) {
    const commands = loadCommands(client);
    let started = false;
    const start = async () => {
      if (started) return;
      started = true;
      await syncCommands(client, commands);
    };
    client.once("ready", () => void start());
  },
  loadCommands,
  syncCommands,
};
