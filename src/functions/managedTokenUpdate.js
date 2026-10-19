"use strict";

const fetch = require("./providerFetch.js");

async function validateDiscordBotToken(token, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetchImpl("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: `Bot ${token}` }, signal: controller.signal,
    });
    if (response.status === 401) throw Object.assign(new Error("O Discord recusou esse token. Gere um novo token na página Bot do Developer Portal e tente novamente."), { code: "DISCORD_TOKEN_INVALID" });
    if (!response.ok) throw Object.assign(new Error(`O Discord não confirmou o token agora (HTTP ${response.status}). Nenhuma configuração foi alterada.`), { code: "DISCORD_TOKEN_CHECK_UNAVAILABLE" });
    const identity = await response.json();
    if (identity?.bot !== true || !/^\d{16,22}$/.test(String(identity?.id || ""))) {
      throw Object.assign(new Error("A credencial informada não identifica um bot Discord."), { code: "DISCORD_TOKEN_INVALID" });
    }
    return identity;
  } catch (error) {
    if (error.code?.startsWith("DISCORD_")) throw error;
    throw Object.assign(new Error("Não foi possível validar o token no Discord agora. Nenhuma configuração foi alterada."), { code: "DISCORD_TOKEN_CHECK_UNAVAILABLE" });
  } finally { clearTimeout(timer); }
}

async function replaceManagedToken({ token, validate = validateDiscordBotToken, patch, persist, restart }) {
  const identity = await validate(token);
  const files = await patch(token);
  // O reinício/sincronização deve ler a identidade nova, nunca o token antigo.
  await persist({ identity, files, token });
  try {
    const runtime = await restart();
    return { identity, files, restartConfirmed: runtime?.ok === true && runtime?.pending !== true, runtime };
  } catch {
    // O token validado já está salvo: não restaurar a credencial revogada.
    return { identity, files, restartConfirmed: false };
  }
}

module.exports = { validateDiscordBotToken, replaceManagedToken };
