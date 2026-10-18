const { GatewayIntentBits, Client, Collection, EmbedBuilder, Partials, Events, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
require('./FunctionEmojis/SafeComponents').installSafeComponentEmojis();
const { UploadEmojis } = require('./FunctionEmojis/EmojisFunction.js');
const { carregarCache } = require('./Handler/EmojiFunctions');
const { agendarRepostagem } = require('./Functions/repostagem');
const criarCanais = require('./Functions/CriarCanais.js');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.DirectMessages,
    ],
    partials: [
        Partials.Channel,
        Partials.Message,
        Partials.User,
        Partials.GuildMember,
    ],
    
    sweepers: {
        messages: {
            interval: 300, 
            lifetime: 600, 
        },
        users: {
            interval: 3600, 
            filter: () => user => user.bot && user.id !== client.user?.id,
        },
    },
});

const estatisticasStormInstance = require("./Functions/VariaveisEstatisticas");
const EstatisticasStorm = new estatisticasStormInstance();
module.exports = { EstatisticasStorm }

function getSaudacao() {
    const brazilTime = new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" });
    const hora = new Date(brazilTime).getHours();

    if (hora < 12) {
        return "Bom dia";
    } else if (hora < 18) {
        return "Boa tarde";
    } else {
        return "Boa noite";
    }
}

const config = require("./config.json");
const events = require("./Handler/events");
const slash = require("./Handler/slash");

client.slashCommands = new Collection();
slash.run(client);
events.run(client);

process.on("unhandledRejection", reason => console.error("[UNHANDLED REJECTION]", reason));
process.on("uncaughtException", error => console.error("[UNCAUGHT EXCEPTION]", error));

function readManagerRuntime() {
    try {
        const fs = require("fs");
        if (!fs.existsSync("./manager_runtime.json")) return {};
        const value = JSON.parse(fs.readFileSync("./manager_runtime.json", "utf8"));
        return value && typeof value === "object" ? value : {};
    } catch (_) { return {}; }
}

async function enforceManagerProfile() {
    const runtime = readManagerRuntime();
    const desiredName = String(runtime.bot_name || runtime.username || "").trim().slice(0, 32);
    const description = String(runtime.bio || runtime.description || "Bot dedicado a vendas de Robux.").trim().slice(0, 400);
    if (desiredName && client.user && client.user.username !== desiredName) {
        try {
            await client.user.setUsername(desiredName);
        } catch (error) {
            console.log(`[MANAGER PROFILE] Não foi possível aplicar o nome agora: ${error?.message || error}`);
        }
    }
    const serverId = String(runtime.server_id || config.server || config.guildId || "").trim();
    if (desiredName && serverId && client.user) {
        try {
            const guild = client.guilds.cache.get(serverId);
            const member = guild && (guild.members.me || await guild.members.fetchMe());
            if (member && member.nickname !== desiredName) {
                await member.setNickname(desiredName, "Nome configurado no Manager");
            }
        } catch (error) {
            console.log(`[MANAGER PROFILE] Apelido no servidor não aplicado: ${error?.message || error}`);
        }
    }
    if (config.token && description && Date.now() >= profileBioRejectedUntil) {
        try {
            const url = "https://discord.com/api/v10/applications/@me";
            const headers = { Authorization: `Bot ${config.token}`, "Content-Type": "application/json" };
            const current = await fetch(url, { headers });
            if ([401, 403].includes(current.status)) {
                profileBioRejectedUntil = Date.now() + 60 * 60 * 1000;
                throw new Error(`Discord recusou acesso à bio (HTTP ${current.status}); tentativa pausada por uma hora`);
            }
            const currentData = current.ok ? await current.json() : {};
            if (currentData.description !== description) {
                const response = await fetch(url, {
                    method: "PATCH", headers, body: JSON.stringify({ description })
                });
                if (!response.ok) {
                    if ([401, 403].includes(response.status)) profileBioRejectedUntil = Date.now() + 60 * 60 * 1000;
                    throw new Error(`Discord recusou a bio (HTTP ${response.status})`);
                }
            }
        } catch (error) {
            console.log(`[MANAGER PROFILE] Não foi possível aplicar a bio agora: ${error?.message || error}`);
        }
    }
}

let managerProfileTimer = null;
let profileBioRejectedUntil = 0;
let emojiSyncTimer = null;
let emojiSyncRunning = false;

async function syncApplicationEmojis() {
    if (emojiSyncRunning || !client.isReady()) return;
    emojiSyncRunning = true;
    try {
        const result = await UploadEmojis(client);
        const missing = Array.isArray(result?.missing) ? result.missing : [];
        if (missing.length) console.warn(`[Emojis] Sincronização parcial: ${missing.length} ainda pendente(s).`);
        else console.log('[Emojis] Emojis sincronizados.');
    } catch (err) {
        console.error('[Emojis] Falha na sincronização:', err?.message || err);
    } finally {
        emojiSyncRunning = false;
    }
}

client.on("ready", async () => {
    console.log("Bot online!");
    enforceManagerProfile().catch(error => console.log(`[MANAGER PROFILE] ${error?.message || error}`));
    if (!managerProfileTimer) managerProfileTimer = setInterval(() => enforceManagerProfile().catch(error => console.error('[MANAGER PROFILE]', error)), 60 * 1000);

    
    try {
        const fs = require('fs');
        const permsPath = './DataBaseJson/perms.json';
        const config = require('./config.json');
        let permsData = {};
        
        if (fs.existsSync(permsPath)) {
            permsData = JSON.parse(fs.readFileSync(permsPath, 'utf8'));
        }
        
        const ownerId = config.owner;
        
        
        if (ownerId && !permsData[ownerId]) {
            permsData[ownerId] = ownerId;
            fs.writeFileSync(permsPath, JSON.stringify(permsData, null, 2));
            console.log(`\x1b[36m[Permissões]\x1b[35m Owner (${ownerId}) adicionado automaticamente às permissões.`);
        }
    } catch (error) {
        console.error('\x1b[31m[Permissões]\x1b[0m Erro ao adicionar owner:', error);
    }

    const runtime = readManagerRuntime();
    const activities = [{ name: String(runtime.activity || runtime.bot_name || "Vendas de Robux").slice(0, 128), type: 1, url: "https://www.twitch.tv/discord" }];

    let i = 0;
    setInterval(() => {
        if (i >= activities.length) i = 0;
        client.user.setActivity(activities[i]);
        i++;
    }, 60 * 1000); 

    
    // Não bloqueia o evento ready enquanto dezenas de emojis são enviados. O bot
    // fica utilizável imediatamente e a reconciliação continua em background.
    setTimeout(() => syncApplicationEmojis().catch(() => {}), 1000).unref?.();
    // Reconciliador frequente: se o Discord aplicar rate limit em alguns uploads,
    // os emojis pendentes são reparados sem reiniciar o bot. Quando já está tudo
    // sincronizado a rotina faz apenas a leitura de conferência.
    if (!emojiSyncTimer) {
        emojiSyncTimer = setInterval(() => {
            syncApplicationEmojis().catch(() => {});
        }, 2 * 60 * 1000);
        emojiSyncTimer.unref?.();
    }
        console.log(`\x1b[36m[Log Principal]\x1b[35m ${client.user.tag} Iniciado Atualmente em ${client.guilds.cache.size} servidores, ${client.channels.cache.size} canais e ${client.guilds.cache.reduce((a, b) => a + b.memberCount, 0)} usuários`);

    
    carregarCache();
});

client.on(Events.MessageCreate, async (message) => {
     if (message.author.bot) return;

    
    try {
        const { ProcessarSugestao } = require("./Functions/SistemaSugestoes.js");
        await ProcessarSugestao(message, client);
    } catch (e) {}

    const mencionouBot = message.mentions.has(client.user);
    if (mencionouBot) {
        const embed = new EmbedBuilder()
            .setColor("#000000")
            .setDescription(`**bot exclusivo** do servidor \`${message.guild.name}\`\nVersao do **zOS** \`0.3.4\`\nDesenvolvido por [Valtrex](https://discord.gg/ERrd28Bp8u)`);

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setLabel("Servidor de Suporte")
                .setStyle(ButtonStyle.Link)
                .setURL("https://discord.gg/ERrd28Bp8u") 
        );

        const reply = await message.channel.send({ embeds: [embed], components: [row] });

        setTimeout(() => {
            reply.delete().catch(() => {});
        }, 10_000);
    }
});
client.on("interactionCreate", async (interaction) => {
    if (!interaction.isButton()) return;

    
    if (interaction.customId === "criarcanaisfds") {
        const embed = new EmbedBuilder()
            .setAuthor({ name: `Valtrex - Auto Config`, iconURL: "https://i.ibb.co/J3rR09C/Gif-Bot-Cyans.gif" })
            .setDescription(`-# Olá Senhor(a) ${interaction.user}, este comando irá criar uma categoria no fundo do seu servidor e irá criar os canais e auto configurar automaticamente. Deseja continuar com a ação?`)
            .setColor("#2F3136");

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId("confirmarCriacao")
                .setLabel("Confirmar")
                .setStyle(3),
            new ButtonBuilder()
                .setCustomId("cancelarCriacao")
                .setLabel("Cancelar")
                .setStyle(ButtonStyle.Danger)
        );

        return interaction.reply({ embeds: [embed], components: [row], ephemeral: true });
    }

    
    if (interaction.customId === "confirmarCriacao") {
        criarCanais.criarCanais(interaction);
    }

    
    if (interaction.customId === "cancelarCriacao") {
        return interaction.update({ content: '❌ Criação de canais cancelada!', embeds: [], components: [] });
    }
});

client.on("interactionCreate", async (interaction) => {
    if (!interaction.isButton()) return;

    if (interaction.customId === "editarmensagemboasvindas") {
        const modalaAA = new ModalBuilder()
            .setCustomId("sdaju111idsjjsdua")
            .setTitle("Editar Boas Vindas");

        const newnameboteN = new TextInputBuilder()
            .setCustomId("tokenMP")
            .setLabel("Mensagem")
            .setPlaceholder("Insira aqui sua mensagem, use {member} para mencionar o membro e {guildname} para o servidor.")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(1000);

        const newnameboteN2 = new TextInputBuilder()
            .setCustomId("tokenMP2")
            .setLabel("TEMPO PARA APAGAR A MENSAGEM")
            .setPlaceholder("Insira aqui a quantidade em segundos.")
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(6);

        const newnameboteN3 = new TextInputBuilder()
            .setCustomId("qualcanal")
            .setLabel("QUAL CANAL VAI SER ENVIADO?")
            .setPlaceholder("Insira aqui o ID do canal que vai enviar. (ID, ID, ID)")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false);

        const firstActionRow3 = new ActionRowBuilder().addComponents(newnameboteN);
        const firstActionRow4 = new ActionRowBuilder().addComponents(newnameboteN2);
        const firstActionRow5 = new ActionRowBuilder().addComponents(newnameboteN3);

        modalaAA.addComponents(firstActionRow3, firstActionRow4, firstActionRow5);

        await interaction.showModal(modalaAA);
    }
});

if (!config.token) { throw new Error("Token não configurado no config.json."); }
client.login(config.token);
