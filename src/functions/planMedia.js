"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const DIRECTORY = path.resolve(__dirname, "../media/plan-banners");
const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = new Map([["image/png", "png"], ["image/jpeg", "jpg"], ["image/webp", "webp"], ["image/gif", "gif"]]);

function hasImageSignature(extension, bytes) {
  if (extension === "png") return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (extension === "jpg") return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
  if (extension === "webp") return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  return ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6));
}

function assetName(key) {
  return `valtrex-plan-${key}`;
}

function resolvePlanBanner(value) {
  const match = /^valtrex-banner:(sales|robux):(main|extra):(png|jpg|webp|gif)$/.exec(String(value || ""));
  if (!match) return null;
  const name = `${assetName(`${match[1]}-${match[2]}`)}.${match[3]}`;
  const file = path.join(DIRECTORY, name);
  return fs.existsSync(file) ? { url: `attachment://${name}`, file, name } : null;
}

async function savePlanBanner(attachment, profile, position) {
  if (!["sales", "robux"].includes(profile) || !["main", "extra"].includes(position)) throw new Error("Tipo de banner inválido.");
  const extension = TYPES.get(String(attachment?.contentType || "").split(";")[0].toLowerCase());
  if (!extension || !attachment?.url) throw new Error("Envie uma imagem PNG, JPG, WEBP ou GIF.");
  if (Number(attachment.size) > MAX_BYTES) throw new Error("A imagem deve ter no máximo 8 MB.");
  const source = new URL(attachment.url);
  if (source.protocol !== "https:" || !/(^|\.)discord(?:app)?\.com$/.test(source.hostname)) throw new Error("O anexo não veio do Discord.");
  const response = await fetch(source, { signal: AbortSignal.timeout(15000), redirect: "error" });
  if (!response.ok) throw new Error(`Não foi possível baixar o anexo: HTTP ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_BYTES) throw new Error("O anexo está vazio ou excede 8 MB.");
  if (!hasImageSignature(extension, bytes)) throw new Error("O arquivo não contém uma imagem válida do tipo informado.");
  await fs.promises.mkdir(DIRECTORY, { recursive: true });
  const name = `${assetName(`${profile}-${position}`)}.${extension}`;
  const destination = path.join(DIRECTORY, name);
  const temporary = path.join(DIRECTORY, `.${name}.${crypto.randomUUID()}.tmp`);
  try {
    await fs.promises.writeFile(temporary, bytes, { mode: 0o600 });
    await fs.promises.rename(temporary, destination);
  } finally {
    await fs.promises.rm(temporary, { force: true });
  }
  return `valtrex-banner:${profile}:${position}:${extension}`;
}

module.exports = { resolvePlanBanner, savePlanBanner };
