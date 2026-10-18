"use strict";

const fs = require("fs");
const path = require("path");

const SOURCE_ROOT = path.resolve(__dirname, "..", "sources");

function sourceZipPath(fileName, { mustExist = true } = {}) {
  const name = String(fileName || "").trim();
  if (!name || name !== path.basename(name) || !/^[^/\\\0]+\.zip$/i.test(name)) {
    throw new Error("Nome do ZIP fonte inválido.");
  }
  const target = path.join(SOURCE_ROOT, name);
  if (!mustExist) return target;
  if (!fs.existsSync(target)) throw new Error(`ZIP fonte não encontrado: ${name}`);
  // A origem pode receber uploads de administradores. Não aceite um symlink
  // que aponte para fora da pasta canônica dos templates.
  if (path.dirname(fs.realpathSync(target)) !== fs.realpathSync(SOURCE_ROOT)) {
    throw new Error("ZIP fonte aponta para fora da pasta de templates.");
  }
  return target;
}

module.exports = { SOURCE_ROOT, sourceZipPath };
