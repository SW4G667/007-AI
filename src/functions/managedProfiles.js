"use strict";

const axios = require("axios");
const fs = require("fs");
const os = require("os");
const path = require("path");
const AdmZip = require("adm-zip");
const { createHash } = require("crypto");
const { geral, infoapps, produto, expiracao } = require("./databases.js");
const shardcloud = require("./shardcloud.js");
const { mapLimit, withKeyLock } = require("./asyncLocks.js");
const botHealth = require("./botHealth.js");
const pterodactyl = require("./pterodactyl.js");
const sftpTransport = require("./sftpTransport.js");
const sharedPteroApps = require("./sharedPteroApps.js");
const { resolveCloudEnabled } = require("./cloudAccess.js");

function hostedSlot(info) {
  const provider = String(info.provedor || info.provider || "").toLowerCase();
  return pterodactyl.PROVIDERS.includes(provider) ? pterodactyl.slotBy(provider, info.providerSlot || 1) : null;
}

function cleanName(value, fallback = "Aplicação") {
  const name = String(value || "").replace(/[\r\n\t]/g, " ").trim().replace(/\s{2,}/g, " ").slice(0, 32);
  return name || fallback;
}

function rowData(row) {
  return row?.data && typeof row.data === "object" ? row.data : row || {};
}

function rowId(row) {
  const data = rowData(row);
  return String(row?.ID || row?.id || data.id || "").trim();
}

function sourceRevision(key) {
  const root = typeof __dirname === "string" ? path.resolve(__dirname, "../sources") : path.resolve(process.cwd(), "src/sources");
  return createHash("sha256").update(fs.readFileSync(path.join(root, key === "sales" ? "SAFE-BOT-VENDAS-NORMAL.zip" : "SAFE-BOT-ROBUX.zip"))).digest("hex");
}

function codeNames(zip, key) {
  const roots = key === "sales" ? /^(commands|connections|core|events|functions|modules|tasks)\// : /^(ComandosSlash|Eventos|FunctionEmojis|Functions|Handler|Lib|Sorteios)\//;
  return zip.getEntries().filter(e => !e.isDirectory && !e.entryName.includes("\\") && !e.entryName.split("/").some(p => p === ".." || p === ".") &&
    (["bot.py", "index.js", "res.js", "requirements.txt", "package.json", "package-lock.json", "DataBaseJson/index.js", ".valtrex-canonical.json"].includes(e.entryName) ||
     roots.test(e.entryName) && /\.(py|js|cjs|mjs)$/.test(e.entryName))).map(e => e.entryName);
}

function missingProject(id, info, error) {
  if (String(info.provedor || info.provider) === "shardcloud" && Number(error?.status) === 404 && /project|application|app not found/i.test(String(error.message))) {
    infoapps.set(`${id}.runtimeState`, "host_missing");
    infoapps.set(`${id}.providerMissingAt`, Date.now());
    infoapps.set(`${id}.providerMissingRemoteId`, String(info.remoteAppId || info.shardcloudAppId || id));
    return true;
  }
  return false;
}

function profileKeyFor(info) {
  const productId = String(info?.idproduto || info?.productId || "").trim();
  const stored = String(produto.get(`${productId}.profileKey`) || info?.profileKey || "").trim().toLowerCase();
  if (["sales", "robux"].includes(stored)) return stored;
  // Registros antigos ainda podem apontar para os IDs anteriores à migração.
  if (["valtrex-buxx", "safe-robux"].includes(productId)) return "robux";
  if (["valtrex-sallers", "safe-vendas"].includes(productId)) return "sales";
  return "";
}

function configuredFallbackName(profileKey) {
  const isRobux = profileKey === "robux";
  const configured = String(geral.get(isRobux ? "bot_name_robux" : "bot_name_sales") || "").trim();
  if (configured && !/^(valtrexbuxx|valtrexsallers)$/i.test(configured)) return configured;
  return isRobux ? "Bot Robux" : "Bot de Vendas";
}

function buildRuntime(info, profileKey, previous = {}) {
  const isRobux = profileKey === "robux";
  const rawRequestedName = String(info?.nome || info?.name || "").trim();
  const requestedName = /^(valtrexbuxx|valtrexsallers)$/i.test(rawRequestedName) ? "" : rawRequestedName;
  return {
    ...(previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}),
    // O nome enviado pelo cliente tem prioridade. Isso impede um nome comercial
    // antigo do template (ex.: Valtrexbuxx) de reaparecer sozinho.
    bot_name: cleanName(requestedName, configuredFallbackName(profileKey)),
    server_id: String(info?.serverId || info?.server_id || previous?.server_id || "").trim(),
    profile_key: profileKey,
    bio: String(geral.get(isRobux ? "bot_bio_robux" : "bot_bio_sales") || "").trim().slice(0, 400),
    panel_banner: String(geral.get(isRobux ? "bot_banner_robux" : "bot_banner_sales") || "").trim().slice(0, 500),
    cloud_enabled: resolveCloudEnabled(info, geral.get("bot_cloud_enabled") === true),
    ai_enabled: geral.get("bot_ai_enabled") !== false,
    wallet_enabled: geral.get("bot_wallet_enabled") === true,
    components_v2: true,
    profile_locked: true,
    bot_name_locked: true,
    bio_locked: true,
    profile_updated_at: Date.now(),
    managed_by: "Valtrex",
  };
}

function isSuspended(info) {
  return info?.suspended === true || String(info?.runtimeState || '').toLowerCase() === 'suspended';
}

function isAuthorizedManagerActor(actorId) {
  // Lazy loading keeps the profile synchronizer usable in isolated repair
  // workers/tests that intentionally do not load Discord authorization code.
  // The live Manager always has adminAuth.js and therefore uses its complete
  // OWNER_ID/OWNER_IDS + Perms.json policy.
  try {
    return require("./adminAuth.js").isAdminUser(actorId);
  } catch (error) {
    const actor = String(actorId || "").trim();
    const owner = String(geral.get("owner") || process.env.OWNER_ID || "").trim();
    return Boolean(actor && owner && actor === owner);
  }
}

async function requestWithRetry(client, method, url, body) {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await client.request({ method, url, data: body });
    last = response;
    if (Number(response.status) !== 429) return response;
    const waitMs = Math.max(750, Math.ceil(Number(response.data?.retry_after || 1) * 1000));
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return last;
}

async function patchDiscordProfile(info, runtime) {
  const token = String(info.token || info.botToken || "").trim();
  if (!token) throw new Error("Token do bot não está salvo.");
  const headers = { Authorization: `Bot ${token}`, "Content-Type": "application/json" };
  const client = axios.create({ timeout: 15000, validateStatus: () => true, headers });
  const results = { nameApplied: false, bioApplied: false, tokenValid: true, warnings: [] };

  // Só alteramos o username quando necessário. O Discord limita essa operação
  // severamente; um PATCH a cada clique fazia a bio parecer não sincronizada.
  try {
    const current = await requestWithRetry(client, "get", "https://discord.com/api/v10/users/@me");
    if (Number(current?.status) === 401) {
      results.tokenValid = false;
      results.warnings.push("token do bot inválido ou revogado (Discord HTTP 401); atualize a credencial desta aplicação");
      return results;
    }
    if (Number(current?.status) === 200 && current?.data?.username === runtime.bot_name) {
      results.nameApplied = true;
    } else {
      const response = await requestWithRetry(client, "patch", "https://discord.com/api/v10/users/@me", { username: runtime.bot_name });
      results.nameApplied = [200, 204].includes(Number(response?.status));
      if (!results.nameApplied) results.warnings.push(`nome HTTP ${response?.status || "?"}: ${String(response?.data?.message || "recusado pelo Discord").slice(0, 100)}`);
    }
  } catch (error) {
    results.warnings.push(`nome: ${String(error?.message || error).slice(0, 120)}`);
  }

  try {
    const current = await requestWithRetry(client, "get", "https://discord.com/api/v10/applications/@me");
    if (Number(current?.status) === 200 && current?.data?.description === runtime.bio) {
      results.bioApplied = true;
    } else {
      const response = await requestWithRetry(client, "patch", "https://discord.com/api/v10/applications/@me", { description: runtime.bio });
      results.bioApplied = [200, 204].includes(Number(response?.status));
      if (!results.bioApplied) results.warnings.push(`bio HTTP ${response?.status || "?"}: ${String(response?.data?.message || "recusada pelo Discord").slice(0, 100)}`);
    }
  } catch (error) {
    results.warnings.push(`bio: ${String(error?.message || error).slice(0, 120)}`);
  }

  return results;
}

async function writeRuntime(id, info, runtime) {
  const provider = String(info.provedor || info.provider || "").toLowerCase();
  if (provider !== "shardcloud") {
    const slot = hostedSlot(info);
    if (!slot) return false;
    const remotePath = `${sharedPteroApps.appDir(id)}/manager_runtime.json`;
    const content = JSON.stringify(runtime, null, 2);
    try {
      await pterodactyl.writeFile(slot, remotePath, content);
    } catch (error) {
      if (slot.provider !== "enzonic" || !sftpTransport.isConfigured(slot) || !sftpTransport.dependencyAvailable()) throw error;
      await sftpTransport.writeFiles(slot, [{ path: remotePath, data: content }]);
    }
    return true;
  }
  const auth = shardcloud.getTokenForSlot(info.shardSlot || info.providerSlot || 1);
  if (!auth?.token) throw new Error("API da hospedagem deste bot não está configurada.");
  const remoteId = String(info.remoteAppId || info.shardcloudAppId || id);
  await shardcloud.writeFile(remoteId, "manager_runtime.json", JSON.stringify(runtime, null, 2), auth);
  return true;
}

const SALES_BADGE_ASSETS = [
  ...Array.from({ length: 7 }, (_, index) => `entrega${index}.png`),
  ...Array.from({ length: 7 }, (_, index) => `vtxgreen9_${index}.png`),
  "vtxgreen9icon.png", "vtxcart9.png",
  ...["en", "tre", "ga", "aut", "oma", "tic", "a"].map((part) => `${part}verde.png`),
  ...["en", "tre", "ga", "aut", "oma", "tic", "a"].map((part) => `${part}amarelo.png`),
  ...["en", "tre", "ga", "aut", "oma", "tic", "a"].map((part) => `${part}roxo.png`),
  ...["en", "tre", "ga", "aut", "oma", "tic", "a"].map((part) => `${part}vermelho.png`),
  "cart.png", "raioverde.png", "raioamarelo.png", "raioroxo.png", "raiovermelho.png",
  "paint.png", "colors.png", "preview.png", "reload.png", "cardbox.png", "hrench2.png", "back.png",
  "cloud.png", "gift.png", "shield.png", "embed.png", "textc.png",
];
const ROBUX_CALCULATOR_ASSETS = ["Functions/assets/cash.png", "Functions/assets/moneybag.png", "Functions/assets/valtrex_plus.png",
  "Functions/assets/cloud.png", "Functions/assets/gift.png", "Functions/assets/shield.png", "Functions/assets/paint.png",
  "Functions/assets/textc.png", "Functions/assets/embed.png"];

function salesAssets(zip) {
  return [...new Set([...SALES_BADGE_ASSETS, ...zip.getEntries().filter(e => !e.isDirectory && /^database\/emojis\/assets\/[A-Za-z0-9_#-]+\.(png|gif)$/i.test(e.entryName)).map(e => e.entryName.slice("database/emojis/assets/".length)).sort()])];
}

async function stagePythonStartupDependency(slot, appId, payload, storage = pterodactyl) {
  const entrypoint = payload.find((item) => item.name === "bot.py");
  const required = entrypoint && /\bcore\.slash_sync\b/.test(entrypoint.data.toString("utf8"));
  if (!required) return { required: false, staged: false };
  const dependency = payload.find((item) => item.name === "core/slash_sync.py");
  if (!dependency) throw new Error("Fonte canônica incompleta: bot.py importa core/slash_sync.py, mas o módulo não está no ZIP.");
  const destination = `${sharedPteroApps.appDir(appId)}/core/slash_sync.py`;
  const expected = dependency.data.toString("utf8");
  const verify = async () => await storage.readFile(slot, destination) === expected;
  if (await verify().catch(() => false)) return { required: true, staged: false };

  try {
    await storage.writeFile(slot, destination, expected);
    if (await verify()) return { required: true, staged: true, transport: "file" };
  } catch {}

  // /files/write pode ser negado mesmo quando upload assinado funciona.
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "valtrex-startup-dep-"));
  try {
    fs.mkdirSync(path.join(temporary, "core"));
    fs.writeFileSync(path.join(temporary, "core/slash_sync.py"), dependency.data);
    await storage.uploadDirectoryAsArchive(slot, temporary, sharedPteroApps.appDir(appId));
    if (!await verify()) throw new Error("Dependência de inicialização não confirmada na hospedagem.");
    return { required: true, staged: true, transport: "archive" };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

async function syncSalesBadgeAssets(zip, { id, remoteId, pteroSlot, auth }) {
  const assetDir = "database/emojis/assets";
  const entries = salesAssets(zip).map((name) => {
    const entry = zip.getEntry(`${assetDir}/${name}`);
    if (!entry || entry.isDirectory) throw new Error(`Asset da vitrine ausente na fonte canônica: ${name}`);
    return { name, data: entry.getData() };
  });
  const hash = createHash("sha256");
  for (const entry of entries) hash.update(entry.name).update(entry.data);
  const digest = hash.digest("hex");
  const marker = `${assetDir}/.valtrex-badge-assets.sha256`;
  const remoteMarker = pteroSlot ? `${sharedPteroApps.appDir(id)}/${marker}` : marker;
  const current = await (pteroSlot
    ? pterodactyl.readFile(pteroSlot, remoteMarker)
    : shardcloud.readFile(remoteId, marker, auth)).catch(() => "");
  if (String(current || "").trim() === digest) return [];

  if (pteroSlot) {
    if (typeof pterodactyl.writeFileBuffer !== "function") throw new Error("Provider sem upload binário para assets de emojis.");
    await pterodactyl.ensureRemoteDirectory(pteroSlot, `${sharedPteroApps.appDir(id)}/${assetDir}`);
    await mapLimit(entries, 3, async ({ name, data }) => {
      await pterodactyl.writeFileBuffer(pteroSlot, `${sharedPteroApps.appDir(id)}/${assetDir}/${name}`, data);
    });
    await pterodactyl.writeFile(pteroSlot, remoteMarker, digest);
  } else {
    // A API de arquivo da ShardCloud recebe texto UTF-8. O runtime de vendas é
    // Python: extraímos os PNGs binários no diretório da própria aplicação.
    if (typeof shardcloud.execCommand !== "function") throw new Error("Provider sem console para instalar assets binários.");
    for (let offset = 0; offset < entries.length; offset += 8) {
      const batch = entries.slice(offset, offset + 8);
      const archive = new AdmZip();
      for (const { name, data } of batch) archive.addFile(name, data);
      const encoded = archive.toBuffer().toString("base64");
      const script = `import base64,io,pathlib,zipfile;z=zipfile.ZipFile(io.BytesIO(base64.b64decode("${encoded}")));p=pathlib.Path("${assetDir}");p.mkdir(parents=True,exist_ok=True);[(p/n).write_bytes(z.read(n)) for n in ${JSON.stringify(batch.map((entry) => entry.name))}];print("VALTREX_ASSETS:${digest}:${offset}")`;
      const output = await shardcloud.execCommand(remoteId, `python3 -c '${script}'`, { token: auth.token, timeoutMs: 45000 });
      if (!String(output || "").includes(`VALTREX_ASSETS:${digest}:${offset}`)) throw new Error(`A hospedagem não confirmou o lote ${offset / 8 + 1} dos assets de emojis.`);
    }
    await shardcloud.writeFile(remoteId, marker, digest, auth);
  }
  return entries.map(({ name }) => `${assetDir}/${name}`);
}

async function syncRobuxCalculatorAssets(zip, { id, remoteId, pteroSlot, auth }) {
  const entries = ROBUX_CALCULATOR_ASSETS.map((name) => {
    const entry = zip.getEntry(name);
    if (!entry || entry.isDirectory) throw new Error(`Asset da calculadora ausente na fonte canônica: ${name}`);
    return { name, data: entry.getData() };
  });
  const hash = createHash("sha256");
  for (const item of entries) hash.update(item.name).update(item.data);
  const digest = hash.digest("hex");
  const marker = "Functions/assets/.valtrex-calculator-assets.sha256";
  const remoteMarker = pteroSlot ? `${sharedPteroApps.appDir(id)}/${marker}` : marker;
  const current = await (pteroSlot ? pterodactyl.readFile(pteroSlot, remoteMarker) : shardcloud.readFile(remoteId, marker, auth)).catch(() => "");
  if (String(current || "").trim() === digest) return [];
  if (pteroSlot) {
    await pterodactyl.ensureRemoteDirectory(pteroSlot, `${sharedPteroApps.appDir(id)}/Functions/assets`);
    for (const { name, data } of entries) await pterodactyl.writeFileBuffer(pteroSlot, `${sharedPteroApps.appDir(id)}/${name}`, data);
    await pterodactyl.writeFile(pteroSlot, remoteMarker, digest);
  } else {
    if (typeof shardcloud.execCommand !== "function") throw new Error("Provider sem console para instalar imagens da calculadora.");
    const encoded = entries.map(({ name, data }) => [path.basename(name), data.toString("base64")]);
    const script = `const fs=require("fs");fs.mkdirSync("Functions/assets",{recursive:true});for(const [n,b] of ${JSON.stringify(encoded)})fs.writeFileSync("Functions/assets/"+n,Buffer.from(b,"base64"));console.log("VALTREX_CALC_ASSETS:${digest}")`;
    const output = await shardcloud.execCommand(remoteId, `node -e '${script}'`, { token: auth.token, timeoutMs: 30000 });
    if (!String(output || "").includes(`VALTREX_CALC_ASSETS:${digest}`)) throw new Error("A hospedagem não confirmou os assets da calculadora.");
    await shardcloud.writeFile(remoteId, marker, digest, auth);
  }
  return entries.map(({ name }) => name);
}

async function syncManagedSourceHotfix(id, info, profileKey) {
  const provider = String(info.provedor || info.provider || "").toLowerCase();
  if (provider !== "shardcloud" && !hostedSlot(info)) return { changed: 0, files: [] };
  const sourceName = profileKey === "robux" ? "SAFE-BOT-ROBUX.zip" : "SAFE-BOT-VENDAS-NORMAL.zip";
  const sourceRoot = typeof __dirname === "string"
    ? path.resolve(__dirname, "..", "sources")
    : path.resolve(process.cwd(), "src", "sources");
  const sourcePath = path.resolve(sourceRoot, sourceName);
  if (!fs.existsSync(sourcePath)) throw new Error(`Fonte canônica ausente: ${sourceName}. Instale o patch no Manager antes de reiniciar clientes.`);

  // Atualizar só a imagem deixava o bot antigo executando os módulos de painel,
  // personalização e emojis anteriores. Estes arquivos são código do template;
  // config.json, bancos e demais dados dos clientes nunca são sobrescritos.
  const wanted = profileKey === "robux"
    ? [".valtrex-canonical.json", "Functions/Painel.js", "Functions/PainelRobux.js", "Functions/PainelSorteios.js", "Functions/Gerenciar.js",
      "Functions/RobuxPaymentSettings.js", "Functions/RobuxAutoDelivery.js", "Functions/PagamentoRobux.js", "Functions/VerificarPagamentoRobux.js", "Functions/CarrinhoRobux.js", "Functions/efiConfigs.js",
      "Eventos/Sistema De Configuracao/painel.js", "Eventos/Sistema De Handlers/FunctionCreateSlash.js",
      "ComandosSlash/Administracao/painel.js", "ComandosSlash/Administracao/panel.js", "ComandosSlash/Administracao/botconfig.js", "ComandosSlash/Administracao/emoji.js", "ComandosSlash/Administracao/entrega_robux.js", "Handler/events.js",
      "FunctionEmojis/EmojisFunction.js", "FunctionEmojis/SafeComponents.js", "DataBaseJson/index.js",
      "Functions/infoauth.js", "Functions/eCloudConfig.js", "Functions/eCloudConfigs.js", "Functions/RobuxImages.js", "Functions/RobuxCalculator.js", "Functions/Restart.js", "ComandosSlash/Administracao/imagem_robux.js",
      "Functions/ValtrexCloud.js",
      "Eventos/teste/FunctionReady.js",
      "Eventos/Sistemas Automaticos/mensagemauto.js", "Functions/MsgAutomatics.js",
      "Handler/EmojiFunctions.js", "Handler/slash.js", "res.js", "index.js"]
    : [".valtrex-canonical.json", "commands/admin/painel/image.py", "commands/admin/painel/components.py",
      "commands/admin/painel/interaction.py", "commands/admin/painel/legacy.py",
      "core/server_protection.py", "functions/server_identity.py", "functions/perms.py", "functions/bot_identity.py", "functions/email_utils.py",
      "core/connections/handlers/auth_middleware.py", "modules/settings/cog.py",
      "modules/protection/protecaogeral/seguranca_avancada/cog.py",
      "functions/display_mode.py", "functions/emoji.py", "functions/emojis/__init__.py",
      "functions/emojis/upload.py", "functions/emojis/database.py", "functions/emojis/verify.py",
      "commands/admin/sistemaai.py", "modules/customization/cog.py",
      "modules/customization/edit_info.py", "modules/customization/edit_panel_banner.py",
      "functions/payments/lofypay.py", "functions/payments/__init__.py", "functions/antifraud.py",
      "functions/payments/imap_generic.py", "functions/payments/imap_nubank.py", "functions/payments/imap_match.py", "functions/payments/nubank_scheduler.py",
      "modules/settings/payments/cog.py", "modules/loja/cart/buy_modal.py",
      "modules/loja/cart/checkout.py", "modules/loja/cart/cart_handlers.py",
      "modules/loja/cart/manual_delivery.py", "modules/loja/cart/manual_rules.py", "modules/loja/cart/delivery.py", "modules/loja/cart/copy_handler.py", "modules/loja/cart/__init__.py",
      "modules/loja/cart/stock_manager.py", "functions/restock_image.py", "functions/restock_assets.py",
      "functions/image_asset_utils.py", "commands/admin/stock.py",
      "modules/loja/preferences/manual_delivery.py", "modules/loja/preferences/receipts.py",
      "modules/loja/preferences/delivery_appearance.py",
      "modules/loja/preferences/cog.py", "modules/loja/preferences/__init__.py", "modules/loja/preferences/storefront_info.py",
      "modules/loja/cart/receipt_renderer.py", "functions/receipt_generator.py",
      "modules/loja/cart/product_availability.py", "modules/loja/preferences/solicitar_estoque.py",
      "modules/loja/preferences/stock_destination.py", "modules/loja/products/product/storefront.py",
      "modules/loja/products/product/send.py", "modules/loja/products/product/configurar.py", "modules/loja/products/cog.py",
      "modules/loja/products/product/create.py", "modules/loja/products/product/edit.py", "modules/loja/products/product/delete.py",
      "modules/loja/gifts/cog.py", "modules/loja/gifts/gift_manager.py",
      "modules/cloud/__init__.py", "modules/cloud/cog.py", "modules/cloud/valtrex_cloud.py",
      "modules/automations/ai_chat/cog.py", "modules/automations/ai_chat/helpers.py",
      "modules/tickets/functions/ticket_checks.py", "modules/tickets/functions/create_ticket.py",
      "modules/tickets/functions/open_ticket.py", "modules/tickets/functions/logs_tickets.py",
      "tasks/giveaways/roll_giveaways.py", "modules/loja/cloud_sales.py", "modules/loja/cog.py",
      "commands/admin/function_payment.py",
      // Estabilidade R20: estes arquivos precisam chegar também aos bots já
      // hospedados. Sem eles, apenas novos deploys receberiam a correção de
      // descritores SQLite/interações. Nenhum banco/config do cliente é tocado.
      "connections/mongo_db.py", "core/connections/mongo_db.py", "functions/database.py",
      "events/interaction_safety.py", "events/interaction_monitor.py",
      "events/on_member_remove.py", "tasks/automations/close_tickets.py",
      "modules/tickets/functions/response_ai.py", "modules/tickets/functions/cog.py",
      "modules/tickets/functions/setup_functions/assume_ticket.py",
      "modules/tickets/config/send_panel.py", "modules/tickets/config/cog.py", "modules/tickets/config/edit_panel.py",
      "modules/tickets/config/create_options.py", "modules/tickets/config/config_opcoes.py",
      "modules/tickets/cog.py", "functions/message.py",
      "core/change_bio.py", "connections/handlers/cloud.py", "events/on_ready.py",
      "commands/admin/auto_setup.py", "functions/ai_api.py", "core/create_bot.py", "core/enable_intents.py", "commands/mod/conectar.py", "requirements.txt", "functions/utils.py",
      "modules/customization/edit_status.py", "core/connections/handlers/customization.py",
      "connections/handlers/customization.py", "commands/__init__.py", "bot.py"];
  const zip = new AdmZip(sourcePath);
  for (const name of codeNames(zip, profileKey)) if (!wanted.includes(name)) wanted.push(name);
  const auth = provider === "shardcloud" ? shardcloud.getTokenForSlot(info.shardSlot || info.providerSlot || 1) : null;
  const pteroSlot = provider === "shardcloud" ? null : hostedSlot(info);
  if (provider === "shardcloud" && !auth?.token) throw new Error("API da hospedagem deste bot não está configurada.");
  const remoteId = String(info.remoteAppId || info.shardcloudAppId || id);
  const files = [];
  const verifyAfterWrite = new Map();
  if (provider === "shardcloud" && typeof shardcloud.syncCodeArchive === "function") {
    const payload = [];
    for (const name of wanted) {
      const entry = zip.getEntry(name); if (!entry || entry.isDirectory) continue;
      let data = entry.getData();
      if (["bot.py", "index.js"].includes(name)) data = Buffer.from(botHealth.instrumentSource(data.toString("utf8"), profileKey === "sales" ? "python" : "javascript", String(info.healthNonce || info.readyNonce || "")).source);
      payload.push({ name, data });
    }
    for (const name of profileKey === "sales" ? salesAssets(zip).map(n => `database/emojis/assets/${n}`) : ROBUX_CALCULATOR_ASSETS) {
      const entry = zip.getEntry(name); if (!entry || entry.isDirectory) throw new Error(`Asset ausente: ${name}`);
      payload.push({ name, data: entry.getData() });
    }
    return shardcloud.syncCodeArchive(remoteId, payload, { ...auth, language: profileKey === "sales" ? "python" : "javascript" });
  }
  if (pteroSlot?.provider === "enzonic" && String(pteroSlot.deployTransport || "auto").toLowerCase() !== "sftp") {
    const payload = [];
    for (const name of wanted) {
      const entry = zip.getEntry(name);
      if (!entry || entry.isDirectory) continue;
      let data = entry.getData();
      if (name === "index.js" || name === "bot.py") {
        data = Buffer.from(botHealth.instrumentSource(data.toString("utf8"), profileKey === "robux" ? "javascript" : "python", String(info.healthNonce || info.readyNonce || "")).source, "utf8");
      }
      payload.push({ name, data });
    }
    for (const name of profileKey === "sales" ? salesAssets(zip).map(n => `database/emojis/assets/${n}`) : ROBUX_CALCULATOR_ASSETS) {
      const entry = zip.getEntry(name);
      if (!entry || entry.isDirectory) throw new Error(`Asset ausente na fonte canônica: ${name}`);
      payload.push({ name, data: entry.getData() });
    }
    const digest = createHash("sha256");
    for (const item of payload) digest.update(item.name).update(item.data);
    const wantedHash = digest.digest("hex");
    const marker = `${sharedPteroApps.appDir(id)}/.valtrex-managed-source.sha256`;
    // Verifique a dependência mesmo se o marcador já existir: uma exclusão
    // remota isolada não pode deixar bot.py importando um módulo ausente.
    const stagedDependency = profileKey === "sales"
      ? await stagePythonStartupDependency(pteroSlot, id, payload)
      : { staged: false };
    const currentHash = await pterodactyl.readFile(pteroSlot, marker).catch(() => "");
    if (String(currentHash || "").trim() === wantedHash) return {
      changed: stagedDependency.staged ? 1 : 0,
      files: stagedDependency.staged ? ["core/slash_sync.py"] : [],
    };

    const stage = fs.mkdtempSync(path.join(os.tmpdir(), "valtrex-code-sync-"));
    try {
      for (const item of payload) {
        const target = path.join(stage, item.name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, item.data);
      }
      await pterodactyl.uploadDirectoryAsArchive(pteroSlot, stage, sharedPteroApps.appDir(id));
      const main = profileKey === "sales" ? "bot.py" : "index.js";
      const expected = payload.find(item => item.name === main)?.data.toString("utf8");
      if (!expected || await pterodactyl.readFile(pteroSlot, `${sharedPteroApps.appDir(id)}/${main}`) !== expected) {
        throw new Error(`A Enzonic não confirmou a atualização de ${main}.`);
      }
      await pterodactyl.writeFile(pteroSlot, marker, wantedHash);
      return { changed: payload.length, files: payload.map(item => item.name) };
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  // Na Enzonic o painel pode recusar /files/write enquanto SFTP continua
  // disponível. Enviamos código e assets binários em uma conexão, com marcador
  // só após o último upload. Nunca incluímos bancos/configurações do cliente.
  if (pteroSlot?.provider === "enzonic" && sftpTransport.isConfigured(pteroSlot) && sftpTransport.dependencyAvailable()) {
    const payload = [];
    for (const name of wanted) {
      const entry = zip.getEntry(name);
      if (!entry || entry.isDirectory) continue;
      let data = entry.getData();
      if (name === "index.js" || name === "bot.py") {
        const source = botHealth.instrumentSource(data.toString("utf8"), profileKey === "robux" ? "javascript" : "python", String(info.healthNonce || info.readyNonce || "")).source;
        data = Buffer.from(source, "utf8");
      }
      payload.push({ path: `${sharedPteroApps.appDir(id)}/${name}`, data, name });
    }
    if (profileKey === "sales") {
      for (const name of salesAssets(zip)) {
        const entry = zip.getEntry(`database/emojis/assets/${name}`);
        if (!entry || entry.isDirectory) throw new Error(`Asset da vitrine ausente na fonte canônica: ${name}`);
        payload.push({ path: `${sharedPteroApps.appDir(id)}/database/emojis/assets/${name}`, data: entry.getData(), name: `database/emojis/assets/${name}` });
      }
    }
    if (profileKey === "robux") {
      for (const name of ROBUX_CALCULATOR_ASSETS) {
        const entry = zip.getEntry(name);
        if (!entry || entry.isDirectory) throw new Error(`Asset da calculadora ausente na fonte canônica: ${name}`);
        payload.push({ path: `${sharedPteroApps.appDir(id)}/${name}`, data: entry.getData(), name });
      }
    }
    const hash = createHash("sha256");
    for (const item of payload) hash.update(item.name).update(item.data);
    try {
      const changed = await sftpTransport.syncFiles(pteroSlot, payload, `${sharedPteroApps.appDir(id)}/.valtrex-managed-source.sha256`, hash.digest("hex"));
      return { changed, files: changed ? payload.map((item) => item.name) : [] };
    } catch (error) {
      // O modo automático tenta a API do painel quando SFTP estiver fora.
      if (String(pteroSlot.deployTransport || "auto").toLowerCase() === "sftp" || !/connect|timeout|ECONN|ENET|socket|SSH/i.test(String(error?.message || error))) throw error;
    }
  }
  for (const name of wanted) {
    const entry = zip.getEntry(name);
    if (!entry || entry.isDirectory) continue;
    let desired = entry.getData().toString("utf8");
    if (name === "index.js" || name === "bot.py") {
      desired = botHealth.instrumentSource(desired, profileKey === "robux" ? "javascript" : "python", String(info.healthNonce || info.readyNonce || "")).source;
    }
    const remotePath = `${sharedPteroApps.appDir(id)}/${name}`;
    const current = await (pteroSlot ? pterodactyl.readFile(pteroSlot, remotePath) : shardcloud.readFile(remoteId, name, auth)).catch(error => {
      if (/Pterodactyl\s+404/i.test(String(error?.message || ""))) return null;
      throw error;
    });
    if (typeof current === "string" && current === desired) continue;
    if (pteroSlot) await pterodactyl.writeFile(pteroSlot, remotePath, desired);
    else await shardcloud.writeFile(remoteId, name, desired, auth);
    files.push(name);
    if (["bot.py", "index.js", "modules/loja/products/product/send.py", "modules/loja/products/product/edit.py", "modules/loja/preferences/delivery_appearance.py", "functions/emoji.py", "functions/emojis/__init__.py", "core/server_protection.py", "functions/server_identity.py", "functions/perms.py", "functions/bot_identity.py", "core/create_bot.py"].includes(name)) {
      verifyAfterWrite.set(name, desired);
    }
  }
  for (const [name, expected] of verifyAfterWrite) {
    const actual = pteroSlot
      ? await pterodactyl.readFile(pteroSlot, `${sharedPteroApps.appDir(id)}/${name}`)
      : await shardcloud.readFile(remoteId, name, auth);
    if (actual !== expected) throw new Error(`Atualização não confirmada pela hospedagem: ${name}. O arquivo recebido difere da fonte canônica.`);
  }
  if (profileKey === "sales") {
    files.push(...await syncSalesBadgeAssets(zip, { id, remoteId, pteroSlot, auth }));
  }
  if (profileKey === "robux") {
    files.push(...await syncRobuxCalculatorAssets(zip, { id, remoteId, pteroSlot, auth }));
  }
  return { changed: files.length, files };
}

async function restartUpdatedBot(id, info) {
  if (isSuspended(info)) return { restarted: false, reason: "suspended" };
  const expiresAt = Number(expiracao.get(`${id}.expiracao`) || 0);
  if (expiresAt && expiresAt <= Math.floor(Date.now() / 1000)) return { restarted: false, reason: "expired" };
  const slot = hostedSlot(info);
  if (slot) {
    const current = await sharedPteroApps.status(slot, id, { skipRegistry: true });
    if (!["running", "starting", "error"].includes(String(current?.state || ""))) return { restarted: false, reason: current?.state || "offline" };
    await sharedPteroApps.action(slot, id, "restart", info.hostEntrypoint || info.entrypoint);
    return { restarted: true };
  }
  const auth = shardcloud.getTokenForSlot(info.shardSlot || info.providerSlot || 1);
  const remoteId = String(info.remoteAppId || info.shardcloudAppId || id);
  const state = await shardcloud.getStatus(remoteId, auth);
  const status = String(state?.status || state?.state || "").toLowerCase();
  if (!["running", "online", "started"].includes(status)) return { restarted: false, reason: status || "unknown" };
  await shardcloud.setStatus(remoteId, "restart", auth);
  return { restarted: true };
}

async function syncOne(id, info, profileKey, options = {}) {
  return withKeyLock(`managed-sync:${id}`, () => syncOneUnlocked(id, infoapps.get(id) || info, profileKey, options));
}

async function syncOneUnlocked(id, info, profileKey, { restart = true, forceSource = true, patchProfile = true } = {}) {
  if (isSuspended(info)) {
    infoapps.set(`${id}.runtimeState`, "suspended");
    infoapps.set(`${id}.managedProfileSyncedAt`, Date.now());
    return { id, ok: true, skipped: true, suspended: true, runtimeWritten: false, hotfix: { changed: 0, files: [] }, restarted: false, warnings: [] };
  }
  let previous = {};
  const revision = sourceRevision(profileKey);
  const sourceChanged = info.managedSourceRevision !== revision;
  const slot = hostedSlot(info);
  if (slot) {
    const available = await sharedPteroApps.assertContainerAvailable(slot, profileKey === "sales" ? "python" : "javascript");
    if (available?.idleBootstrapProof) {
      const error = new Error("A Enzonic ainda executa o arquivo de espera; provisione a aplicação antes de sincronizar o perfil.");
      error.code = "HOST_SUPERVISOR_NOT_RUNNING";
      throw error;
    }
  }
  if (profileKey === "sales" && slot?.provider === "enzonic") await sharedPteroApps.preparePythonEggRequirements(slot);
  const provider = String(info.provedor || info.provider || "").toLowerCase();
  if (provider === "shardcloud") {
    try {
      const auth = shardcloud.getTokenForSlot(info.shardSlot || info.providerSlot || 1);
      const remoteId = String(info.remoteAppId || info.shardcloudAppId || id);
      const raw = auth?.token ? await shardcloud.readFile(remoteId, "manager_runtime.json", auth) : "";
      previous = raw ? JSON.parse(raw) : {};
    } catch (error) {
      missingProject(id, info, error);
      throw error;
    }
  } else if (hostedSlot(info)) {
    try {
      const raw = await sharedPteroApps.readAppFile(hostedSlot(info), id, "manager_runtime.json");
      previous = raw ? JSON.parse(raw) : {};
    } catch (error) {
      if (!/Pterodactyl\s+404\b|no such file|ENOENT/i.test(String(error?.message || error))) throw error;
      previous = {};
    }
  }

  const runtime = buildRuntime(info, profileKey, previous);
  const runtimeChanged = Object.keys(runtime).some((key) =>
    key !== "profile_updated_at" && previous?.[key] !== runtime[key]);
  if (!runtimeChanged && previous?.profile_updated_at) runtime.profile_updated_at = previous.profile_updated_at;

  // Primeiro grava o runtime. Assim, mesmo que a API do Discord recuse uma
  // alteração temporariamente, o próprio bot reaplica a bio/nome no próximo ciclo.
  let runtimeWritten = false;
  let hotfix = { changed: 0, files: [] };
  const localWarnings = [];
  try {
    // Reiniciar sem alterar a configuração não precisa regravar o JSON remoto.
    runtimeWritten = runtimeChanged ? await writeRuntime(id, info, runtime) : true;
  } catch (error) {
    missingProject(id, info, error);
    localWarnings.push(`runtime: ${String(error?.message || error).slice(0, 120)}`);
  }
  try {
    if (runtimeWritten && (sourceChanged || forceSource)) {
      infoapps.set(`${id}.managedProfileNeedsRestart`, true);
      hotfix = await syncManagedSourceHotfix(id, info, profileKey);
      if (hostedSlot(info) && Number(info.ram) >= 64 && typeof sharedPteroApps.setRamBudget === "function") await sharedPteroApps.setRamBudget(hostedSlot(info), id, Number(info.ram));
    }
  } catch (error) {
    missingProject(id, info, error);
    localWarnings.push(`hotfix: ${String(error?.message || error).slice(0, 120)}`);
  }

  let restarted = false;
  let restartReason = "";
  const restartRequired = sourceChanged || hotfix.changed > 0 || runtimeChanged || info.managedProfileNeedsRestart === true;
  // Uma distribuição incompleta nunca deve iniciar o processo com código
  // parcialmente novo. A pendência permanece até uma sincronização válida.
  if (restart && restartRequired && runtimeWritten && !localWarnings.length) {
    try {
      const result = await restartUpdatedBot(id, info);
      restarted = result.restarted;
      restartReason = result.reason || "";
      if (!restarted && !["expired", "offline", "stopped"].includes(result.reason)) localWarnings.push(`reinício pendente: ${result.reason}`);
    } catch (error) {
      localWarnings.push(`reinício: ${String(error?.message || error).slice(0, 120)}`);
    }
  }

  const attemptProfile = patchProfile && runtimeWritten && !localWarnings.length &&
    (runtimeChanged || Boolean(info.managedProfileError));
  const discord = attemptProfile ? await patchDiscordProfile(info, runtime) : { nameApplied: false, bioApplied: false, warnings: [] };
  if (localWarnings.length) discord.warnings.push(...localWarnings);
  infoapps.set(`${id}.managedProfileSyncedAt`, Date.now());
  // Se o processo já está parado, os arquivos novos serão lidos no próximo
  // start. Para um processo rodando, persistir a pendência até reiniciar.
  infoapps.set(`${id}.managedProfileNeedsRestart`, restartRequired && !restarted && !["offline", "stopped", "expired"].includes(restartReason));
  if (discord.warnings.length) infoapps.set(`${id}.managedProfileError`, discord.warnings.join(" | ").slice(0, 500));
  else if (attemptProfile && infoapps.has(`${id}.managedProfileError`)) infoapps.delete(`${id}.managedProfileError`);
  // O bot reaplica nome/bio pelo runtime. Um 401 temporário na API de perfil
  // deve ser relatado, mas não transforma arquivos sincronizados em 0 bots.
  const ok = runtimeWritten && !localWarnings.length;
  if (ok) {
    infoapps.set(`${id}.managedSourceRevision`, revision);
    infoapps.delete(`${id}.providerMissingAt`);
    infoapps.delete(`${id}.providerMissingRemoteId`);
    if (infoapps.get(`${id}.runtimeState`) === "host_missing") infoapps.set(`${id}.runtimeState`, restarted ? "starting" : "unconfirmed");
  }
  return { id, ok, runtimeWritten, hotfix, restarted, ...discord };
}

async function syncManagedProfiles(profileKeys = ["sales", "robux"], options = {}) {
  const wanted = new Set((Array.isArray(profileKeys) ? profileKeys : [profileKeys]).map((key) => String(key).toLowerCase()));
  let targets = infoapps.all()
    .map((row) => ({ id: rowId(row), info: rowData(row) }))
    .filter(({ id, info }) => id && wanted.has(profileKeyFor(info)))
    .map((target) => ({ ...target, profileKey: profileKeyFor(target.info) }));
  // Trocar o ZIP-fonte ao instalar um patch não autoriza atualizar/reiniciar
  // clientes em produção. O administrador usa o fluxo explícito por app.
  if (options.auto && process.env.VALTREX_AUTO_SOURCE_UPDATE !== "true") {
    return { total: 0, updated: 0, failed: 0, warnings: 0, hotfixed: 0,
      needsRestart: 0, failures: [], skipped: true, pendingApproval: targets.length };
  }
  if (options.auto) targets = targets.filter(({ id, info, profileKey }) => {
    if (isSuspended(info) || Date.now() - Number(info.managedProfileAutoAttemptAt || 0) < 3600000) return false;
    if (String(info.provedor || info.provider) === "shardcloud") {
      const auth = shardcloud.getTokenForSlot(info.shardSlot || info.providerSlot || 1);
      if (!auth?.token || shardcloud.cooldownInfo?.(auth.token)) return false;
      if (info.runtimeState === "host_missing" && info.providerMissingRemoteId === String(info.remoteAppId || info.shardcloudAppId || id) && Date.now() - Number(info.providerMissingAt || 0) < 21600000) return false;
    }
    return info.managedSourceRevision !== sourceRevision(profileKey) || info.managedProfileNeedsRestart;
  }).sort((a,b) => Number(a.info.managedProfileAutoAttemptAt || 0)-Number(b.info.managedProfileAutoAttemptAt || 0));
  if (options.auto) {
    // Atualizar só um bot a cada hora deixava os demais no código antigo por
    // horas. A Enzonic admite lote sequencial; a ShardCloud mantém um único
    // alvo por ciclo por causa da cota diária de sua API.
    let enzonicCount = 0;
    let shardCount = 0;
    targets = targets.filter(({ info }) => {
      if (hostedSlot(info)?.provider === "enzonic") return ++enzonicCount <= 8;
      return ++shardCount <= 1;
    });
  }

  const result = { total: targets.length, updated: 0, failed: 0, warnings: 0, nameApplied: 0, bioApplied: 0, hotfixed: 0, needsRestart: 0, failures: [] };
  await mapLimit(targets, 1, async ({ id, info, profileKey }) => {
    if (options.auto) infoapps.set(`${id}.managedProfileAutoAttemptAt`, Date.now());
    try {
      const synced = await syncOne(id, info, profileKey, options);
      if (synced.ok) result.updated += 1;
      else result.failed += 1;
      if (synced.nameApplied) result.nameApplied += 1;
      if (synced.bioApplied) result.bioApplied += 1;
      if (synced.warnings?.length) result.warnings += 1;
      if (synced.hotfix?.changed > 0) { result.hotfixed += synced.hotfix.changed; if (!synced.restarted) result.needsRestart += 1; }
      if (!synced.ok) result.failures.push({ id, message: (synced.warnings || ["Falha ao sincronizar perfil."]).join(" | ").slice(0, 180) });
    } catch (error) {
      result.failed += 1;
      result.failures.push({ id, message: String(error?.message || error).slice(0, 180) });
      infoapps.set(`${id}.managedProfileError`, String(error?.message || error).slice(0, 500));
    }
  });
  return result;
}

async function controlManagedApplication(appId, action, actorId, reason = "") {
  const id = String(appId || "").trim();
  // A panel button is not an authorization boundary.  Keep the check here so
  // callers that invoke the control service directly cannot stop/suspend a
  // customer bot by forging a component custom_id.
  if (!isAuthorizedManagerActor(actorId)) throw new Error("Somente administradores autorizados podem controlar aplicações.");
  const info = infoapps.get(id);
  if (!info || !profileKeyFor(info)) throw new Error("Aplicação não encontrada ou não gerenciada pelo Manager.");
  const normalized = String(action || "").toLowerCase();
  if (!["stop", "restart", "suspend", "reactivate"].includes(normalized)) throw new Error("Ação de aplicação inválida.");
  const provider = String(info.provedor || info.provider || "").toLowerCase();
  const slot = hostedSlot(info);
  const targetId = String(info.remoteAppId || info.shardcloudAppId || id);
  const now = Date.now();
  const audit = { ...(info.controlAudit || {}) };
  const note = { action: normalized, actorId: String(actorId || ""), reason: String(reason || "").slice(0, 300), at: now };

  if (normalized === "suspend") {
    infoapps.set(id, { ...info, suspended: true, runtimeState: "suspended", runtimeStateAt: now, suspensionReason: note.reason, suspendedBy: note.actorId, suspendedAt: now, controlAudit: { ...audit, suspended: note } });
    try {
      if (provider === "shardcloud") {
        const auth = shardcloud.getTokenForSlot(info.shardSlot || info.providerSlot || 1);
        if (auth?.token) await shardcloud.setStatus(targetId, "stop", auth);
      } else if (slot) {
        await sharedPteroApps.action(slot, id, "stop", info.hostEntrypoint || info.entrypoint);
      }
    } catch (error) {
      infoapps.set(`${id}.managedControlError`, String(error?.message || error).slice(0, 400));
      return { id, action: normalized, persisted: true, providerError: String(error?.message || error).slice(0, 180) };
    }
    return { id, action: normalized, persisted: true, state: "suspended" };
  }

  if (normalized === "reactivate") {
    infoapps.set(id, { ...info, suspended: false, runtimeState: "offline", runtimeStateAt: now, reactivatedBy: note.actorId, reactivatedAt: now, suspensionReason: "", controlAudit: { ...audit, reactivated: note } });
    return { id, action: normalized, persisted: true, state: "offline" };
  }

  if (normalized === "restart" && isSuspended(info)) throw new Error("Aplicação suspensa. Reative-a antes de reiniciar.");
  if (normalized === "stop") {
    if (provider === "shardcloud") {
      const auth = shardcloud.getTokenForSlot(info.shardSlot || info.providerSlot || 1);
      if (!auth?.token) throw new Error("Credencial da hospedagem indisponível.");
      await shardcloud.setStatus(targetId, "stop", auth);
    } else if (slot) {
      await sharedPteroApps.action(slot, id, "stop", info.hostEntrypoint || info.entrypoint);
    } else throw new Error("Servidor da hospedagem indisponível.");
    infoapps.set(id, { ...info, runtimeState: "offline", runtimeStateAt: now, manualStop: true, controlAudit: { ...audit, stop: note } });
    return { id, action: normalized, persisted: true, state: "offline" };
  }

  // O botão de reinício também distribui o template atual. Antes, um bot
  // reiniciava com os arquivos antigos e só recebia correções em outro fluxo.
  const synced = await syncOne(id, info, profileKeyFor(info));
  if (!synced.ok) {
    const detail = (synced.warnings || []).join(" | ") || "Falha ao distribuir o template.";
    throw new Error(`Atualização não concluída: ${detail.slice(0, 180)}`);
  }
  const result = synced.restarted ? { restarted: true } : await restartUpdatedBot(id, info);
  const latest = infoapps.get(id) || info;
  infoapps.set(id, { ...latest, runtimeState: result.restarted ? "starting" : (result.reason || "unknown"), runtimeStateAt: now, controlAudit: { ...(latest.controlAudit || {}), restart: note } });
  return { id, action: normalized, persisted: true, syncedFiles: synced.hotfix?.changed || 0, ...result };
}

async function syncManagedProfile(appId, options = {}) {
  const id = String(appId || "").trim();
  const info = infoapps.get(id);
  if (!info || typeof info !== "object") throw new Error("Aplicação não encontrada no Manager.");
  const profileKey = profileKeyFor(info);
  if (!profileKey) throw new Error("Esta aplicação não usa um modelo de bot gerenciado pelo Manager.");
  return syncOne(id, info, profileKey, options);
}

module.exports = { cleanName, profileKeyFor, buildRuntime, syncManagedProfiles, syncManagedProfile, isSuspended, controlManagedApplication, stagePythonStartupDependency };
