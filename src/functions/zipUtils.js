const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const AdmZip = require("adm-zip");

const MAX_ZIP_BYTES = 100 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 120000;

function isZipBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;
  return (
    buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) ||
    buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x05, 0x06])) ||
    buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x07, 0x08]))
  );
}

function downloadBuffer(url, { timeoutMs = DOWNLOAD_TIMEOUT_MS, maxBytes = MAX_ZIP_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(String(url));
    const transport = target.protocol === "http:" ? http : https;
    const request = transport.get(target, (response) => {
      const status = Number(response.statusCode || 0);

      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        return downloadBuffer(new URL(response.headers.location, target).toString(), { timeoutMs, maxBytes })
          .then(resolve, reject);
      }

      if (status < 200 || status >= 300) {
        response.resume();
        return reject(new Error(`Download HTTP ${status || "desconhecido"}`));
      }

      const chunks = [];
      let total = 0;
      response.on("data", (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          request.destroy(new Error(`ZIP excede o limite de ${maxBytes} bytes.`));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve(Buffer.concat(chunks)));
      response.on("error", reject);
    });

    request.setTimeout(timeoutMs, () => request.destroy(new Error("Timeout ao baixar o ZIP.")));
    request.on("error", reject);
  });
}

function validateZipBuffer(buffer) {
  if (!isZipBuffer(buffer)) {
    throw new Error("O arquivo não contém a assinatura de ZIP esperada. Verifique o anexo e tente novamente.");
  }

  try {
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();
    if (!entries.length) throw new Error("O ZIP está vazio.");
    return zip;
  } catch (error) {
    throw new Error(`ZIP inválido ou incompleto: ${error?.message || error}`);
  }
}

async function downloadAndValidateZip(url, filePath, options = {}) {
  const buffer = await downloadBuffer(url, options);
  validateZipBuffer(buffer);

  const destination = path.resolve(filePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.part-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(temporary, buffer);
    fs.renameSync(temporary, destination);
  } finally {
    try {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    } catch {}
  }

  return { filePath: destination, bytes: buffer.length };
}

module.exports = {
  MAX_ZIP_BYTES,
  DOWNLOAD_TIMEOUT_MS,
  isZipBuffer,
  validateZipBuffer,
  downloadBuffer,
  downloadAndValidateZip,
};
