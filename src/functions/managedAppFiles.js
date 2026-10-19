"use strict";

const ptero = require("./pterodactyl.js");
const shared = require("./sharedPteroApps.js");

function appPath(appId, file = "/") {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}$/.test(String(appId || ""))) throw new Error("Identificador da aplicação inválido.");
  const relative = String(file || "/").replace(/^\/+/, "");
  if (relative.includes("\\") || relative.includes("\0") || relative.split("/").some(p => p === ".." || p === ".")) {
    throw new Error("Caminho da aplicação inválido.");
  }
  return `${shared.appDir(appId)}/${relative}`.replace(/\/$/, "");
}

async function list(slot, appId, directory = "/") {
  const root = shared.appDir(appId);
  const files = await ptero.listFiles(slot, appPath(appId, directory));
  return files.map(item => {
    if (!String(item.path).startsWith(`${root}/`)) throw new Error("Arquivo fora da aplicação.");
    return { ...item, path: item.path.slice(root.length) };
  });
}

module.exports = {
  appPath, list,
  read: (slot, appId, file) => ptero.readFile(slot, appPath(appId, file)),
  write: (slot, appId, file, content) => ptero.writeFile(slot, appPath(appId, file), content),
  remove: (slot, appId, file) => ptero.deletePath(slot, appPath(appId, file)),
};
