// discord.js
const { Client, GatewayIntentBits, Collection } = require("discord.js");
const path = require("path");
const fs = require("fs");

// .env — cria somente se estiver ausente e nunca sobrescreve um existente
const { bootstrapEnv } = require("./src/functions/envBootstrap.js");
bootstrapEnv();

// Revisão do template que garante o sync prioritário de emojis personalizados
// nos bots já hospedados. O marcador é monotônico e não toca nos dados do cliente.
const MANAGED_PROFILE_VERSION = "R49-CODE-SYNC";

// config
const config = require("./config.json");

// client
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.GuildVoiceStates
    ]
});

// exportar client
module.exports = client;

// collections
client.commands = new Collection();

// Os templates dos bots filhos já são a fonte canônica consolidada. O Manager
// apenas valida o ZIP; não aplica uma cadeia de patches mutáveis em runtime.
try {
  const { applyManagedSourcePatches } = require("./src/functions/sourcePatches.js");
  const sourcePatch = applyManagedSourcePatches();
  console.info(`[VALTREX] ${sourcePatch.version} templates: ${sourcePatch.results.map((item) => `${item.label}:${item.canonical ? "ok" : "incompleto"}`).join(" ")}`);
} catch (error) {
  console.error("[VALTREX] Falha ao validar templates:", error?.message || error);
}

// Produtos integrados (vendas normal + Robux)
const { ensureBuiltinProducts } = require("./src/functions/builtinProducts.js");
ensureBuiltinProducts();

// Na primeira inicialização da fonte CONSOLIDATED, sincroniza o código
// canônico aos bots já hospedados. A operação limita a concorrência e preserva
// os dados dos clientes; falhas ficam visíveis no log e podem ser repetidas
// pelo /panel.
client.once("ready", () => {
  const stats = require("./src/functions/infraStats.js");
  void stats.refresh().catch(error => console.warn("[INFRA STATS]", error?.message || error));
  const statsTimer = setInterval(() => stats.refresh().catch(error => console.warn("[INFRA STATS]", error?.message || error)), 30 * 60 * 1000);
  statsTimer.unref?.();
  // O catálogo do site é derivado do Manager e autenticado com o próprio bot.
  // Falhas de rede não bloqueiam os comandos nem removem aplicações do banco.
  let inventoryRunning = false, inventoryRetryAt = 0;
  const syncPortalInventory = async () => {
    if (inventoryRunning || Date.now() < inventoryRetryAt) return;
    inventoryRunning = true;
    try {
      const count = await require("./src/functions/portalInventory.js").syncInventory(discordToken);
      console.info(`[VALTREX PORTAL] ${count} vínculo(s) sincronizado(s).`);
    } catch (error) {
      inventoryRetryAt = Date.now() + ([401, 403, 404].includes(error.status) ? 6 * 3600000 : 15 * 60000);
      console.warn("[VALTREX PORTAL] Inventário:", error?.message || error);
    } finally { inventoryRunning = false; }
  };
  void syncPortalInventory();
  const inventoryTimer = setInterval(syncPortalInventory, 30 * 60 * 1000);
  inventoryTimer.unref?.();
  let syncRunning = false;
  const syncConsolidated = async () => {
    if (syncRunning) return;
    syncRunning = true;
    try {
      const { syncManagedProfiles } = require("./src/functions/managedProfiles.js");
      const result = await syncManagedProfiles(["sales", "robux"], { auto: true, forceSource: false });
      console.info(`[VALTREX] Sincronização de perfil: ${result.updated}/${result.total} bot(s), ${result.failed} falha(s), ${result.needsRestart} reinício(s) pendente(s)`);

    } catch (error) {
      console.error("[VALTREX] Sincronização automática:", error?.message || error);
    } finally {
      syncRunning = false;
    }
  };
  void require("./src/slashCommands/panel.js").refreshPublishedPlanPanels(client)
    .then(count => console.info(`[VALTREX] Painéis públicos atualizados: ${count}`))
    .catch(error => console.warn("[VALTREX] Painéis públicos:", error?.message || error));
  const timer = setTimeout(syncConsolidated, 15000);
  timer.unref?.();
  const retryTimer = setInterval(syncConsolidated, 60 * 60 * 1000);
  retryTimer.unref?.();
});

// handlers
const handlersPath = path.join(__dirname, "src", "handler");
const handlers = fs.readdirSync(handlersPath).filter(file => file.endsWith(".js"));

for (const file of handlers) {
    require(path.join(handlersPath, file))(client);
}

// SLASH COMMANDS — CAMINHO ABSOLUTO
client.handleCommands(path.join(__dirname, "src", "slashCommands"));

// login: manter avisos de migração/sincronização visíveis nos logs.
console.info("[VALTREX] R50 • Manager iniciado");
const discordToken = String(process.env.DISCORD_TOKEN || config.botToken || "").trim();
if (!discordToken) {
  console.error("DISCORD_TOKEN não configurado. Defina a variável de ambiente antes de iniciar o bot.");
  process.exitCode = 1;
} else {
  client.login(discordToken);
}

// ERROS GLOBAIS
process.on('unhandledRejection', (reason) => {
  console.log(`🚫 Erro Detectado:\n\n${reason?.stack || reason}`);
});

process.on('uncaughtException', (error) => {
  console.log(`🚫 Erro Detectado:\n\n${error.stack}`);
});

process.on('uncaughtExceptionMonitor', (error) => {
  console.log(`🚫 Erro Detectado:\n\n${error.stack}`);
});
