"use strict";

const fs = require("fs");
const path = require("path");
const fetch = require("node-fetch");
const FormData = require("form-data");

function getImgBbApiKey() {
  const envKey = process.env.IMGBB_API_KEY || process.env.IMGBB_KEY;
  if (envKey) return String(envKey).trim();

  const configPaths = [
    path.resolve(process.cwd(), "databases/config.json"),
    path.resolve(__dirname, "../../databases/config.json"),
  ];

  for (const configPath of configPaths) {
    try {
      if (!fs.existsSync(configPath)) continue;
      const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
      const key = config.imgbb_api_key || config.imgbbKey;
      if (key) return String(key).trim();
    } catch {}
  }

  return "";
}

async function uploadImageBuffer({ buffer, name = "lightsolutions", mimeType = "image/png", expiration = 0 } = {}) {
  const apiKey = getImgBbApiKey();
  if (!apiKey) {
    throw new Error("ImgBB não configurado. Adicione IMGBB_API_KEY no ambiente ou imgbb_api_key em databases/config.json.");
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error("O anexo está vazio ou inválido.");
  if (!String(mimeType).toLowerCase().startsWith("image/")) throw new Error("O ImgBB aceita apenas imagens. Vídeos e outros arquivos não podem ser enviados para o ImgBB.");
  if (buffer.length > 32 * 1024 * 1024) throw new Error("A imagem excede o limite de 32 MB do ImgBB.");

  const form = new FormData();
  form.append("image", buffer, { filename: `${String(name).replace(/[^a-z0-9._-]/gi, "_")}.bin`, contentType: mimeType });
  if (name) form.append("name", String(name).slice(0, 120));

  const ttl = Number(expiration) || 0;
  const query = new URLSearchParams({ key: apiKey });
  if (ttl > 0) query.set("expiration", String(Math.max(60, Math.min(15552000, Math.floor(ttl)))));
  const response = await fetch(`https://api.imgbb.com/1/upload?${query.toString()}`, {
    method: "POST",
    headers: form.getHeaders(),
    body: form,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body?.success) {
    const message = body?.error?.message || body?.error || `HTTP ${response.status}`;
    throw new Error(`Falha no ImgBB: ${message}`);
  }
  return {
    id: body.data?.id || null,
    viewerUrl: body.data?.url_viewer || null,
    url: body.data?.url || body.data?.image?.url || null,
    displayUrl: body.data?.display_url || null,
    deleteUrl: body.data?.delete_url || null,
    expiration: body.data?.expiration || "0",
  };
}

async function uploadImage({ image, name = "lightsolutions", expiration = 0 } = {}) {
  if (Buffer.isBuffer(image)) return uploadImageBuffer({ buffer: image, name, expiration });
  const apiKey = getImgBbApiKey();
  if (!apiKey) {
    throw new Error("ImgBB não configurado. Adicione IMGBB_API_KEY no ambiente ou imgbb_api_key em databases/config.json.");
  }

  const source = Buffer.isBuffer(image) ? image : String(image || "").trim();
  if (!source || (!Buffer.isBuffer(source) && !/^https?:\/\//i.test(source))) {
    throw new Error("Envie uma URL pública de imagem válida.");
  }

  const form = new FormData();
  form.append("image", source);
  if (name) form.append("name", String(name).slice(0, 120));

  const ttl = Number(expiration) || 0;
  const url = ttl > 0
    ? `https://api.imgbb.com/1/upload?expiration=${Math.max(60, Math.min(15552000, Math.floor(ttl)))}`
    : "https://api.imgbb.com/1/upload";

  const response = await fetch(url, {
    method: "POST",
    headers: form.getHeaders(),
    body: form,
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok || !body?.success) {
    const message = body?.error?.message || body?.error || `HTTP ${response.status}`;
    throw new Error(`Falha no ImgBB: ${message}`);
  }

  return {
    id: body.data?.id || null,
    viewerUrl: body.data?.url_viewer || null,
    url: body.data?.url || body.data?.image?.url || null,
    displayUrl: body.data?.display_url || null,
    deleteUrl: body.data?.delete_url || null,
    expiration: body.data?.expiration || "0",
  };
}

module.exports = { getImgBbApiKey, uploadImage, uploadImageBuffer };
