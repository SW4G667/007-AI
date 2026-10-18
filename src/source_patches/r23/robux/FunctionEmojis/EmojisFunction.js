const { EmojisHelper, setVerifiedEmojiIds } = require('../DataBaseJson');
const AllEmojis = require('./emojis.json');
const axios = require('axios');
const fs = require('fs');

const DATABASE_PATH = './DataBaseJson/emojis.json';
const CORE_EMOJIS = new Set([
    'negative', 'checker', 'info', 'loading', 'robux', 'ticketpanel',
    '_star_emoji', '_people_emoji', '_settings_emoji', '_back_emoji',
    '_pincel_emoji', '_money_emoji', '_ticket_emoji', 'epro', 'antena',
    'relogio', 'ligado', 'desligado', 'warn_emoji'
]);

function uniqueTemplateEmojis() {
    const byName = new Map();
    for (const item of Array.isArray(AllEmojis) ? AllEmojis : []) {
        const name = String(item?.name || '').trim();
        const image = String(item?.image || '').trim();
        if (!name || !image || byName.has(name)) continue;
        byName.set(name, { ...item, name, image });
    }
    return [...byName.values()];
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function mentionFor(emoji) {
    return emoji?.animated
        ? `<a:${emoji.name}:${emoji.id}>`
        : `<:${emoji.name}:${emoji.id}>`;
}

function syncLoadedEmojiObjects(data) {
    setVerifiedEmojiIds(data);
    try {
        const shared = require('../DataBaseJson/emojis.json');
        for (const key of Object.keys(shared)) delete shared[key];
        Object.assign(shared, data);
    } catch (_) {}
    EmojisHelper.reload();
}

function replaceEmojiDatabase(data) {
    fs.writeFileSync(DATABASE_PATH, JSON.stringify(data, null, 2));
    syncLoadedEmojiObjects(data);
}

function saveEmojiToDatabase(emojiName, emojiId, isAnimated) {
    let data = {};
    try { data = JSON.parse(fs.readFileSync(DATABASE_PATH, 'utf8')); } catch (_) {}
    data[emojiName] = isAnimated ? `<a:${emojiName}:${emojiId}>` : `<:${emojiName}:${emojiId}>`;
    replaceEmojiDatabase(data);
    return data[emojiName];
}

async function fetchEmojis(client) {
    const response = await axios.get(`https://discord.com/api/v10/applications/${client.user.id}/emojis`, {
        headers: { Authorization: `Bot ${client.token}` },
        timeout: 20000
    });
    return Array.isArray(response.data?.items) ? response.data.items : [];
}

async function createEmoji(client, item, attempt = 0) {
    try {
        const response = await axios.post(
            `https://discord.com/api/v10/applications/${client.user.id}/emojis`,
            { name: item.name, image: item.image },
            { headers: { Authorization: `Bot ${client.token}` }, timeout: 30000 }
        );
        saveEmojiToDatabase(item.name, response.data.id, Boolean(response.data.animated));
        return mentionFor(response.data);
    } catch (error) {
        const status = Number(error?.response?.status || 0);
        const retryAfter = Math.ceil(Number(error?.response?.data?.retry_after || 0) * 1000);
        if (attempt < 8 && (status === 429 || status >= 500)) {
            await sleep(Math.max(1200, retryAfter || Math.min(12000, 1600 * (attempt + 1))));
            return createEmoji(client, item, attempt + 1);
        }
        console.log(`\x1b[31m[Emojis]\x1b[0m Erro ao adicionar ${item.name}: ${error?.message || error}`);
        return null;
    }
}

async function GetEmoji(client, emojiName) {
    const emojis = await fetchEmojis(client);
    const existing = emojis.find(emoji => emoji.name === emojiName);
    if (existing) {
        saveEmojiToDatabase(existing.name, existing.id, Boolean(existing.animated));
        return mentionFor(existing);
    }
    const item = AllEmojis.find(emoji => emoji.name === emojiName);
    return item ? createEmoji(client, item) : null;
}

async function UploadEmojis(client) {
    // Nunca confie nos IDs distribuídos no ZIP: Application Emojis pertencem
    // à aplicação que os criou. Reconciliamos com a API do bot atual.
    let existing;
    try {
        existing = await fetchEmojis(client);
    } catch (error) {
        // Uma falha temporária da API não deve apagar o arquivo local. O guard
        // de componentes continuará omitindo IDs não verificados até uma sincronização válida.
        console.error(`[Emojis] Falha ao consultar emojis existentes: ${error?.message || error}`);
        throw error;
    }

    const template = uniqueTemplateEmojis();
    let current = Object.fromEntries(existing.map(emoji => [emoji.name, mentionFor(emoji)]));
    replaceEmojiDatabase(current);

    // Faz até 6 passagens. Isso corrige o caso em que alguns uploads recebem
    // rate limit/5xx, enquanto outros terminam e a função antiga considerava a
    // sincronização completa mesmo deixando emojis faltando.
    for (let pass = 1; pass <= 8; pass++) {
        const existingNames = new Set(Object.keys(current));
        const missing = template
            .filter(item => !existingNames.has(item.name))
            .sort((a, b) => Number(CORE_EMOJIS.has(b.name)) - Number(CORE_EMOJIS.has(a.name)));

        if (!missing.length) break;
        console.log(`[Emojis] Passagem ${pass}/8: ${missing.length} emoji(s) faltando.`);

        for (const item of missing) {
            await createEmoji(client, item);
            // Endpoint de Application Emojis é sensível a rajadas.
            await sleep(900);
        }

        if (pass < 8) await sleep(Math.min(10000, 2200 * pass));
        try {
            const refreshed = await fetchEmojis(client);
            current = Object.fromEntries(refreshed.map(emoji => [emoji.name, mentionFor(emoji)]));
            replaceEmojiDatabase(current);
        } catch (error) {
            console.warn(`[Emojis] Não foi possível reconciliar a passagem ${pass}: ${error?.message || error}`);
        }
    }

    // Uma leitura final garante que só IDs pertencentes à aplicação atual sejam
    // usados pelos painéis. Se a API falhar aqui, mantemos o último estado válido.
    try {
        const refreshed = await fetchEmojis(client);
        current = Object.fromEntries(refreshed.map(emoji => [emoji.name, mentionFor(emoji)]));
        replaceEmojiDatabase(current);
    } catch (error) {
        console.warn(`[Emojis] Reconciliação final indisponível: ${error?.message || error}`);
    }

    const remaining = template.filter(item => !Object.prototype.hasOwnProperty.call(current, item.name));
    if (remaining.length) {
        console.warn(`[Emojis] ${remaining.length} emoji(s) ainda faltando: ${remaining.slice(0, 20).map(item => item.name).join(', ')}${remaining.length > 20 ? ', ...' : ''}`);
    } else {
        console.log(`\x1b[36m[Emojis]\x1b[0m ${Object.keys(current).length} emojis personalizados sincronizados.`);
    }

    return { total: template.length, loaded: template.length - remaining.length, missing: remaining.map(item => item.name) };
}

module.exports = { GetEmoji, UploadEmojis, mentionFor, replaceEmojiDatabase, saveEmojiToDatabase };
