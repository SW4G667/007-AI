"use strict";

const fs = require("fs");
const path = require("path");
const AdmZip = require("adm-zip");

const PATCH_VERSION = "CONSOLIDATED";

function inspectSource(zipPath, label, required, requiredEmojiRevision = "", requiredPublicationRevision = "", requiredRuntimeRevision = "") {
  if (!fs.existsSync(zipPath)) return { label, canonical: false, changed: 0, error: "source zip missing" };
  try {
    const zip = new AdmZip(zipPath);
    const missing = required.filter((entry) => !zip.getEntry(entry));
    const marker = zip.getEntry(".valtrex-canonical.json");
    let metadata = {};
    if (marker) {
      try { metadata = JSON.parse(marker.getData().toString("utf8")); } catch { metadata = {}; }
    }
    return {
      label,
      canonical: missing.length === 0 && metadata.release === PATCH_VERSION && (!requiredEmojiRevision || metadata.emojiRevision === requiredEmojiRevision) && (!requiredPublicationRevision || metadata.publicationRevision === requiredPublicationRevision) && (!requiredRuntimeRevision || metadata.runtimeRevision === requiredRuntimeRevision),
      changed: 0,
      missing,
      release: metadata.release || null,
      emojiRevision: metadata.emojiRevision || null,
      publicationRevision: metadata.publicationRevision || null,
      runtimeRevision: metadata.runtimeRevision || null,
      source: path.basename(zipPath),
    };
  } catch (error) {
    return { label, canonical: false, changed: 0, error: `${error.name}: ${error.message}` };
  }
}

function applyManagedSourcePatches() {
  const root = path.resolve(__dirname, "..");
  const sources = path.join(root, "sources");
  const results = [
    inspectSource(path.join(sources, "SAFE-BOT-VENDAS-NORMAL.zip"), "sales", [
      "core/server_protection.py", "functions/server_identity.py", "bot.py", "functions/perms.py", "functions/bot_identity.py", "functions/ai_api.py", "modules/loja/products/product/send.py", "modules/loja/products/product/delete.py", "functions/restock_image.py", "modules/loja/preferences/storefront_info.py", "modules/cloud/valtrex_cloud.py",
      "modules/loja/preferences/delivery_appearance.py", "modules/loja/cart/product_availability.py",
      "modules/loja/gifts/cog.py", "modules/loja/gifts/gift_manager.py",
      "modules/tickets/functions/setup_functions/assume_ticket.py",
      "database/emojis/assets/entrega0.png", "database/emojis/assets/entrega6.png",
      "database/emojis/assets/enverde.png", "database/emojis/assets/averde.png",
      "database/emojis/assets/vtxgreen9_0.png", "database/emojis/assets/vtxgreen9_6.png", "database/emojis/assets/vtxcart9.png",
      "database/emojis/assets/enamarelo.png", "database/emojis/assets/enroxo.png",
      "database/emojis/assets/envermelho.png", "database/emojis/assets/cart.png",
    ], "EMOJIS-9", "PUBLICATION-12", "RUNTIME-12"),
    inspectSource(path.join(sources, "SAFE-BOT-ROBUX.zip"), "robux", ["index.js", "Handler/events.js", "Functions/RobuxCalculator.js", "Functions/RobuxAutoDelivery.js", "Functions/ValtrexCloud.js", "Functions/assets/cash.png", "Functions/assets/moneybag.png", "Functions/assets/valtrex_plus.png"], "", "", "RUNTIME-12"),
  ];
  const invalid = results.filter((item) => !item.canonical);
  if (invalid.length) console.warn(`[VALTREX] Fonte consolidada incompleta: ${invalid.map((item) => item.label).join(", ")}`);
  return { version: PATCH_VERSION, canonical: invalid.length === 0, results, changed: 0 };
}

module.exports = { PATCH_VERSION, applyManagedSourcePatches };
