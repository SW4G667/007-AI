"use strict";

const fs = require("fs");
const path = require("path");
const { produto, geral } = require("./databases.js");

const BUILTIN_PRODUCTS = {
  "valtrex-sallers": {
    titulo: "Bot de Vendas",
    desc: "Bot completo para vendas normais, com painel, produtos, pagamentos e automações.",
    color: "null",
    banner: "null",
    main: "bot.py",
    nomefile: "SAFE-BOT-VENDAS-NORMAL.zip",
    valor: 5,
    emoji: "null",
    diario: 0,
    mensal: 5,
    trimensal: 0,
    anual: 0,
    memory: 350,
    profileKey: "sales",
    builtin: true,
  },
  "valtrex-buxx": {
    titulo: "Bot de Robux",
    desc: "Bot dedicado a vendas de Robux e Gamepass, com fluxo próprio de cálculo, checkout e entrega.",
    color: "null",
    banner: "null",
    main: "index.js",
    nomefile: "SAFE-BOT-ROBUX.zip",
    valor: 5,
    emoji: "null",
    diario: 0,
    mensal: 5,
    trimensal: 0,
    anual: 0,
    memory: 350,
    profileKey: "robux",
    builtin: true,
  },
};

function ensureBuiltinProducts() {
  // Resolver relativo ao próprio Manager, não ao diretório de onde o
  // processo foi iniciado.  Isso mantém o catálogo funcionando em systemd,
  // workers e shells que usam outro cwd.
  const sourceDir = typeof __dirname === "string"
    ? path.resolve(__dirname, "..", "sources")
    : path.resolve(process.cwd(), "src", "sources");
  fs.mkdirSync(sourceDir, { recursive: true });

  // Migração de IDs antigos: preserva preços/configurações, mas remove os nomes Safe do autocomplete/painéis.
  const migrations = [["safe-vendas","valtrex-sallers"],["safe-robux","valtrex-buxx"]];
  for (const [oldId,newId] of migrations) {
    try {
      const oldData=produto.get(oldId); const newData=produto.get(newId);
      if(oldData && !newData) produto.set(newId,{...oldData});
      if(produto.has(oldId)) produto.delete(oldId);
    } catch (_) {}
  }

  for (const [id, defaults] of Object.entries(BUILTIN_PRODUCTS)) {
    const sourcePath = path.join(sourceDir, defaults.nomefile);
    if (!fs.existsSync(sourcePath)) {
      console.warn(`[BUILTIN] Fonte ausente para ${id}: ${sourcePath}`);
      continue;
    }

    let current = null;
    try { current = produto.get(id); } catch {}
    current = current && typeof current === "object" ? current : {};

    // Preserva preços, descrição, banner etc. já editados pelo dono; apenas
    // força os campos estruturais necessários para estes dois templates.
    const legacyDescriptions = [
      "Bot completo para vendas normais. O sistema de Robux foi removido desta versão.",
      "Bot dedicado a vendas de Robux/Gamepass. O sistema de vendas normais foi removido desta versão.",
    ];
    const currentDesc = String(current.desc || "").trim();
    const currentMessageConfig = current.mensagemConfig && typeof current.mensagemConfig === "object"
      ? { ...current.mensagemConfig }
      : null;
    if (currentMessageConfig && legacyDescriptions.includes(String(currentMessageConfig.descricao || "").trim())) {
      currentMessageConfig.descricao = defaults.desc;
    }

    const merged = {
      ...defaults,
      ...current,
      titulo: current.titulo && !/^(ValtrexSallers|Valtrexbuxx)$/i.test(String(current.titulo).trim()) ? String(current.titulo).trim().slice(0, 100) : defaults.titulo,
      desc: !currentDesc || legacyDescriptions.includes(currentDesc) ? defaults.desc : currentDesc,
      main: defaults.main,
      nomefile: defaults.nomefile,
      profileKey: defaults.profileKey,
      memory: 350,
      builtin: true,
      ...(currentMessageConfig ? { mensagemConfig: currentMessageConfig } : {}),
    };
    produto.set(id, merged);
  }

  // Os nomes comerciais do catálogo não podem virar, por acidente, a
  // identidade do bot do cliente. Migra apenas os defaults antigos.
  if (!geral.get("bot_name_sales") || geral.get("bot_name_sales") === "ValtrexSallers") geral.set("bot_name_sales", "Bot de Vendas");
  if (!geral.get("bot_name_robux") || geral.get("bot_name_robux") === "Valtrexbuxx") geral.set("bot_name_robux", "Bot Robux");
  if (!geral.get("bot_bio_sales") || geral.get("bot_bio_sales") === "ValtrexSallers • Bot de vendas\nPowered by Valtrex.") geral.set("bot_bio_sales", "Bot de vendas e atendimento do servidor.");
  if (!geral.get("bot_bio_robux") || geral.get("bot_bio_robux") === "Valtrexbuxx • Vendas de Robux\nPowered by Valtrex.") geral.set("bot_bio_robux", "Bot de vendas de Robux do servidor.");
  if (geral.get("bot_cloud_enabled") == null) geral.set("bot_cloud_enabled", false);
  if (geral.get("bot_wallet_enabled") == null) geral.set("bot_wallet_enabled", false);
  if (geral.get("bot_components_v2_sales") == null) geral.set("bot_components_v2_sales", true);
}

module.exports = { BUILTIN_PRODUCTS, ensureBuiltinProducts };
