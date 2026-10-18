"use strict";

const fs = require("fs");
const path = require("path");
const AdmZip = require("adm-zip");

function norm(value) {
  return String(value || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function isTextStartupFile(name) {
  return /\.(?:js|cjs|mjs|json|py|txt)$/i.test(name) || [".shardcloud", "requirements.txt", "package.json"].includes(name);
}

function getEntryMap(zip) {
  const map = new Map();
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    map.set(norm(entry.entryName), entry);
  }
  return map;
}

function resolveLocalRequire(fromFile, request, entries) {
  const base = norm(path.posix.normalize(path.posix.join(path.posix.dirname(norm(fromFile)), String(request || ""))));
  const candidates = [
    base,
    `${base}.js`,
    `${base}.cjs`,
    `${base}.mjs`,
    `${base}.json`,
    path.posix.join(base, "index.js"),
    path.posix.join(base, "index.cjs"),
    path.posix.join(base, "index.mjs"),
    path.posix.join(base, "index.json"),
  ];
  return candidates.find((candidate) => entries.has(norm(candidate))) || "";
}

function collectNodeStartupFiles(zip, entrypoint) {
  const entries = getEntryMap(zip);
  const start = norm(entrypoint || "index.js");
  const queue = [start];
  const visited = new Set();

  while (queue.length) {
    const current = norm(queue.shift());
    if (!current || visited.has(current)) continue;
    const entry = entries.get(current);
    if (!entry) continue;
    visited.add(current);

    if (!/\.(?:js|cjs|mjs)$/i.test(current)) continue;
    const source = entry.getData().toString("utf8");
    const re = /require\s*\(\s*(["'])(\.{1,2}\/[^"']+)\1\s*\)/g;
    let match;
    while ((match = re.exec(source))) {
      const resolved = resolveLocalRequire(current, match[2], entries);
      if (resolved && !visited.has(resolved)) queue.push(resolved);
    }
  }

  // Arquivos pequenos usados pelo bootstrap/perfil também devem existir no remoto.
  for (const extra of ["package.json", "config.json", "manager_runtime.json", ".shardcloud"]) {
    if (entries.has(extra)) visited.add(extra);
  }
  return [...visited];
}

function collectPythonStartupFiles(zip, entrypoint) {
  const entries = getEntryMap(zip);
  const files = new Set();
  const start = norm(entrypoint || "bot.py");
  if (entries.has(start)) files.add(start);
  for (const extra of ["requirements.txt", "config.json", "manager_runtime.json", ".shardcloud"]) {
    if (entries.has(extra)) files.add(extra);
  }
  return [...files];
}

function loadZip({ zipPath, zipBuffer }) {
  if (Buffer.isBuffer(zipBuffer)) return new AdmZip(zipBuffer);
  if (zipPath && fs.existsSync(zipPath)) return new AdmZip(zipPath);
  throw new Error("ZIP de reparo da ShardCloud não encontrado.");
}

async function syncStartupFiles({
  shardcloud,
  appId,
  token,
  zipPath,
  zipBuffer,
  language = "javascript",
  entrypoint,
  forceEntrypoint = true,
  maxFileBytes = 320 * 1024,
} = {}) {
  if (!shardcloud || !appId || !token) return { checked: 0, written: 0, skipped: 0, files: [] };

  const zip = loadZip({ zipPath, zipBuffer });
  const entries = getEntryMap(zip);
  const lang = String(language || "javascript").toLowerCase();
  const main = norm(entrypoint || (lang === "python" ? "bot.py" : "index.js"));
  const wanted = lang === "python" ? collectPythonStartupFiles(zip, main) : collectNodeStartupFiles(zip, main);

  let checked = 0;
  let written = 0;
  let skipped = 0;
  const files = [];

  for (const fileName of wanted) {
    const entry = entries.get(norm(fileName));
    if (!entry || !isTextStartupFile(fileName)) continue;
    const data = entry.getData();
    if (data.length > maxFileBytes) {
      skipped++;
      continue;
    }

    checked++;
    let mustWrite = forceEntrypoint && norm(fileName) === main;
    if (!mustWrite) {
      try {
        const remote = await shardcloud.readFile(appId, fileName, { token });
        mustWrite = !String(remote || "").length;
      } catch {
        mustWrite = true;
      }
    }

    if (!mustWrite) continue;
    await shardcloud.writeFile(appId, fileName, data.toString("utf8"), { token });
    written++;
    files.push(fileName);
  }

  return { checked, written, skipped, files };
}

module.exports = {
  collectNodeStartupFiles,
  collectPythonStartupFiles,
  syncStartupFiles,
};
