"use strict";

// ── Gerador de QR Code de alta qualidade, com logo central opcional ───────
// Usado nas telas de pagamento Pix (renovar.js e renew-dm.js).
//
// - Usa a lib `qrcode` (gera localmente, em alta resolução) em vez da API
//   pública api.qrserver.com, que devolvia uma imagem de baixa qualidade.
// - Nível de correção de erro "H" (até ~30% de dano tolerado), o que permite
//   colocar uma logo por cima do QR sem ele parar de funcionar.
// - A logo é redimensionada, colocada dentro de um quadro branco (pra manter
//   contraste com o fundo do QR) e centralizada.

const QRCode = require("qrcode");
const { Jimp, JimpMime } = require("jimp");

const QR_PIXEL_SIZE = 1024; // alta resolução (era 512 na API antiga)

/**
 * Gera um QR Code em PNG a partir de um texto (payload Pix, URL, etc).
 * @param {string} text - conteúdo do QR Code (ex: copia e cola do Pix)
 * @param {object} [options]
 * @param {string|Buffer|null} [options.logo] - URL ou Buffer de uma imagem para colocar no centro
 * @param {number} [options.size] - tamanho em pixels do QR (padrão 1024)
 * @param {number} [options.logoRatio] - proporção da logo em relação ao QR (padrão 0.22 = 22%)
 * @returns {Promise<Buffer>} buffer PNG pronto para enviar como anexo no Discord
 */
async function generateQrCodeBuffer(text, options = {}) {
  const size = Number(options.size) > 0 ? Number(options.size) : QR_PIXEL_SIZE;

  const qrBuffer = await QRCode.toBuffer(String(text || ""), {
    type: "png",
    errorCorrectionLevel: "H",
    margin: 1,
    width: size,
    color: { dark: "#000000ff", light: "#ffffffff" },
  });

  if (!options.logo) return qrBuffer;

  try {
    return await overlayLogoOnQr(qrBuffer, options.logo, options.logoRatio);
  } catch (err) {
    console.error("[QRCODE] Falha ao aplicar a logo no QR, enviando sem logo:", err.message);
    return qrBuffer;
  }
}

async function overlayLogoOnQr(qrBuffer, logo, logoRatio = 0.22) {
  const qrImg = await Jimp.fromBuffer(qrBuffer);

  const logoBuffer = Buffer.isBuffer(logo)
    ? logo
    : Buffer.from(await (await fetch(String(logo))).arrayBuffer());

  const logoImg = await Jimp.fromBuffer(logoBuffer);

  const qrSize = qrImg.width;
  const logoTargetSize = Math.round(qrSize * Math.min(Math.max(logoRatio, 0.1), 0.3));
  logoImg.resize({ w: logoTargetSize, h: logoTargetSize });

  // Quadro branco por trás da logo, pra não "sujar" os módulos do QR
  // e manter um contraste limpo em qualquer fundo de logo (inclusive PNG transparente)
  const padding = Math.round(logoTargetSize * 0.12);
  const frameSize = logoTargetSize + padding * 2;
  const frame = new Jimp({ width: frameSize, height: frameSize, color: 0xffffffff });
  frame.composite(logoImg, padding, padding);

  const x = Math.round((qrSize - frameSize) / 2);
  const y = Math.round((qrSize - frameSize) / 2);
  qrImg.composite(frame, x, y);

  return qrImg.getBuffer(JimpMime.png);
}

module.exports = { generateQrCodeBuffer };