"use strict";

const { ButtonBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require("discord.js");
const { isVerifiedEmojiId } = require("../DataBaseJson");

function safeEmoji(value) {
  if (value == null || value === "") return null;
  const tag = typeof value === "string" ? value.match(/^<(a?):([\w]+):(\d+)>$/) : null;
  const id = tag?.[3] || (typeof value === "string" && /^\d+$/.test(value) ? value : value?.id);
  if (id && !isVerifiedEmojiId(id)) return null;
  if (tag) return { id: tag[3], name: tag[2], animated: tag[1] === "a" };
  if (typeof value === "string" && /^\d+$/.test(value)) return { id: value };
  // Unicode definido de propósito pelo dono continua permitido.
  if (typeof value === "string") return { name: value };
  // Objeto de emoji de aplicação sem ID confirmado não deve receber emoji Unicode de fallback.
  if (value?.name && /[A-Za-z0-9]/.test(value.name) && !id) return null;
  return value;
}

function installSafeComponentEmojis() {
  for (const Builder of [ButtonBuilder, StringSelectMenuOptionBuilder]) {
    if (!Builder?.prototype?.setEmoji || Builder.prototype.__valtrexEmojiGuard) continue;
    const original = Builder.prototype.setEmoji;
    Builder.prototype.setEmoji = function (emoji) {
      const resolved = safeEmoji(emoji);
      if (!resolved) {
        if (this.data && Object.prototype.hasOwnProperty.call(this.data, "emoji")) delete this.data.emoji;
        return this;
      }
      return original.call(this, resolved);
    };
    Object.defineProperty(Builder.prototype, "__valtrexEmojiGuard", { value: true });
  }
  for (const method of ["addOptions", "setOptions"]) {
    const original = StringSelectMenuBuilder?.prototype?.[method];
    if (!original || original.__valtrexEmojiGuard) continue;
    const guarded = function (...options) {
      return original.apply(this, options.map(option => {
        const raw = option && typeof option.toJSON === "function" ? option.toJSON() : option;
        if (!raw?.emoji) return raw;
        const resolved = safeEmoji(raw.emoji);
        if (!resolved) {
          const copy = { ...raw };
          delete copy.emoji;
          return copy;
        }
        return { ...raw, emoji: resolved };
      }));
    };
    Object.defineProperty(guarded, "__valtrexEmojiGuard", { value: true });
    StringSelectMenuBuilder.prototype[method] = guarded;
  }
}

module.exports = { installSafeComponentEmojis, safeEmoji };
