const { EmbedBuilder, AttachmentBuilder } = require("discord.js");
const { SlashCommandBuilder } = require("@discordjs/builders");
const fetch = require("node-fetch");
const path = require("path");
const fs = require("fs");
const AdmZip = require("adm-zip");

const { produto, infoapps, perms, geral } = require("../../src/functions/databases.js");
const { getEmoji } = require("../../src/functions/emojis.js");
const { isAdminUser } = require("../../src/functions/adminAuth.js");
const { createProgressMessenger } = require("../../src/functions/progressMessenger.js");
const { MESSAGES } = require("./messages.js");
const {
  CAMPOSCLOUD_API_BASE,
  getCamposCloudToken,
  requestResult,
  requestLegacyResult,
  readApplicationFile,
  uploadApplicationFile,
  extractStatus,
  extractApps,
} = require("../../src/functions/camposcloud.js");

// Retorna o emoji personalizado da aplicação (Application Emoji) se já estiver
// sincronizado; cai para o emoji comum como fallback caso ainda não exista
// (ex: bot recém-iniciado, antes do syncEmojis rodar no ready).
function emoji(name, fallback = "") {
  return getEmoji(name) || fallback;
}


const MAX_MULTI_APP_IDS = 100;
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1500;
// Pausa entre um app e o próximo, DENTRO DO MESMO WORKER. Isso existe
// especificamente porque atualizações em lote (produto/todos) faziam alguns
// apps falharem por rate limit acumulado da CamposCloud entre um app e outro
// — mesmo apps que, atualizados sozinhos (app_id manual, um só), funcionavam
// perfeitamente. Com APP_CONCURRENCY=1 (padrão atual) isso volta a ser,
// efetivamente, o delay fixo entre CADA app, igual era antes. Se no futuro
// APP_CONCURRENCY for aumentado, cada worker mantém essa pausa entre os
// apps que ELE processa, então o espaçamento contra rate limit continua
// valendo por worker, não só no início.
const BETWEEN_APPS_DELAY_MS = 2500;
// Pausa entre cada checagem de pré-validação (GET /apps/{id}) e entre
// candidatos de um mesmo registro. Sem isso, o precheck disparava um GET
// atrás do outro sem intervalo e batia rate limit da CamposCloud (429),
// derrubando apps válidos como "Too many requests" antes mesmo do upload.
const BETWEEN_PRECHECK_DELAY_MS = 600;
// (constante MAX_ERROR_LINES removida: a lista de erros não é mais cortada
// pra caber no embed, porque não fica mais dentro do embed — ver
// buildFinalEmbed + createErrorLogAttachment.)
// Antes: 10 tentativas * 3000ms = até 30s de teto, checando a cada 3s.
// Agora: 20 tentativas * 1500ms = MESMO teto de ~30s (não reduz a
// confiabilidade), mas checando 2x mais rápido — como a maioria dos apps
// fica "running" bem antes do teto, a detecção média fica bem mais rápida
// sem arriscar marcar como falha um app que só demorou um pouco mais pra
// subir.
const STATUS_MAX_ATTEMPTS = 20;
const STATUS_DELAY_MS = 1500;

// Retry específico para "Too many requests" (HTTP 429) nas chamadas de
// stop/restart/run. Sem isso, uma chamada de status (ex: "run" logo após
// "restart" falhar) que esbarrasse no rate limit da CamposCloud já derrubava
// o processo com "RUN_FAILED: Too many requests" sem nenhuma nova tentativa.
const RATE_LIMIT_STATUS_CODE = 429;
const MAX_RATE_LIMIT_RETRIES = 5;
const RATE_LIMIT_BASE_DELAY_MS = 2000;
// Pequena pausa entre "restart" e o fallback "run", para não bater na API
// duas vezes seguidas sem intervalo nenhum.
const BETWEEN_RESTART_ATTEMPTS_DELAY_MS = 1500;

function safeAll(db) {
  try {
    if (!db) return [];
    if (typeof db.all === "function") return db.all();
    if (Array.isArray(db)) return db;
    if (typeof db === "object") {
      return Object.entries(db).map(([ID, data]) => ({ ID, data }));
    }
    return [];
  } catch {
    return [];
  }
}

function safeDbGet(db, key, fallback = null) {
  try {
    if (!db || typeof db.get !== "function") return fallback;
    const value = db.get(key);
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

function safeDbSet(db, key, value) {
  try {
    if (!db || typeof db.set !== "function") return false;
    db.set(key, value);
    return true;
  } catch {
    return false;
  }
}

function normalizeId(value) {
  if (value == null) return null;
  const v = String(value).trim();
  return v.length ? v : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Timeout padrão pra qualquer chamada à CamposCloud. Sem isso, um fetch() que
// nunca recebe resposta (conexão travada do lado da API) ficava pendurado
// pra sempre, e como o processamento é sequencial (um app por vez), isso
// travava a fila inteira sem nunca cair em erro nem avançar.
const FETCH_TIMEOUT_MS = 20000;

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`Timeout: sem resposta da CamposCloud em ${timeoutMs}ms.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function uniq(arr) {
  return [...new Set(arr)];
}

// BUG DA CAMPOSCLOUD: a listagem de arquivos (GET /apps/{id}/files) devolve
// nomes/caminhos com caracteres acentuados "escapados" como texto literal
// "#Uxxxx" (ex: "extens#U00f6es.json" em vez de "extensões.json"), em vez do
// caractere UTF-8 real. Se a gente repassar esse caminho escapado pro
// endpoint de conteúdo (GET /file/content), a própria CamposCloud rejeita com
// "400 Invalid path: path contains invalid characters", porque o caminho
// escapado não bate com o arquivo de verdade — o que cancelava a atualização
// inteira do app (sempre, de forma determinística, mesmo tentando de novo)
// toda vez que ele tinha um arquivo de config/database com acento no nome.
// Aqui a gente desfaz o escape antes de montar o caminho, restaurando o
// caractere real.
function unmangleCamposCloudPath(value) {
  const s = String(value ?? "");
  if (!s.includes("#U")) return s;
  // Exatamente 4 dígitos hex (padrão \uXXXX). NÃO usar {4,6}/guloso aqui:
  // "e" e "f" também são dígitos hex válidos, então um range guloso comia
  // letras do nome REAL do arquivo logo depois do código (ex: em
  // "extens#U00f6es.json", ia capturar "00f6e" em vez de só "00f6",
  // devorando o "e" seguinte e gerando um caractere/codepoint errado).
  return s.replace(/#U([0-9a-fA-F]{4})/g, (match, hex) => {
    try {
      return String.fromCodePoint(parseInt(hex, 16));
    } catch {
      return match;
    }
  });
}

function shortenText(text, max = 1800) {
  const s = String(text || "");
  return s.length <= max ? s : `${s.slice(0, max - 3)}...`;
}

function appIdSafe(value) {
  return String(value || "").replace(/[`\\]/g, "");
}

function getProductLabel(p) {
  const data = p?.data || p?.value || p || {};
  return (
    data?.nomeproduto ||
    data?.nome ||
    data?.name ||
    p?.nomeproduto ||
    p?.nome ||
    p?.name ||
    p?.ID ||
    p?.id ||
    "Produto"
  );
}

function parseCommaSeparatedAppIds(input) {
  if (!input) return [];

  return uniq(
    String(input)
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => x.replace(/\s+/g, ""))
  );
}

function looksLikeLegacyNumericId(value) {
  return /^\d+$/.test(String(value || "").trim());
}

function isProbablyValidAppId(appId) {
  const value = String(appId || "").trim();
  if (!value) return false;
  if (value.length < 6) return false;
  // A CamposCloud usa IDs numéricos em alguns painéis e contas. Eles devem ser
  // validados pela API, não descartados localmente como IDs legados.
  return /^[A-Za-z0-9_-]+$/.test(value);
}

function readApiKeyFromConfigJson() {
  try {
    const possiblePaths = [
      path.resolve(process.cwd(), "databases/config.json"),
      path.resolve(process.cwd(), "./databases/config.json"),
      path.resolve(__dirname, "../../databases/config.json"),
      path.resolve(__dirname, "../databases/config.json"),
      path.resolve(__dirname, "../../../databases/config.json"),
    ];

    for (const filePath of possiblePaths) {
      if (!fs.existsSync(filePath)) continue;

      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw || "{}");
      const key = String(parsed?.apikey || "").trim();

      if (key) return key;
    }

    return "";
  } catch {
    return "";
  }
}

function getCamposCloudApiKey() {
  return String(
    getCamposCloudToken() ||
      readApiKeyFromConfigJson() ||
      safeDbGet(geral, "camposcloud_token", "") ||
      safeDbGet(geral, "camposcloud_api_key", "") ||
      safeDbGet(geral, "apikey", "") ||
      process.env.CAMPOSCLOUD_API_KEY ||
      ""
  ).trim();
}

function isZipAttachment(attachment) {
  const name = String(attachment?.name || "").toLowerCase();
  const contentType = String(attachment?.contentType || "").toLowerCase();

  return (
    name.endsWith(".zip") ||
    contentType.includes("zip") ||
    contentType === "application/x-zip-compressed" ||
    contentType === "application/zip" ||
    contentType === "multipart/x-zip"
  );
}

function sanitizeFilename(name) {
  const base = String(name || `update_${Date.now()}.zip`)
    .replace(/[^\w.\-]/g, "_")
    .trim();

  if (!base) return `update_${Date.now()}.zip`;
  if (!base.toLowerCase().endsWith(".zip")) return `${base}.zip`;
  return base;
}

function isCamposCloudProvider(data = {}) {
  const provider = String(data?.provedor || data?.provider || "")
    .toLowerCase()
    .trim();

  return !provider || provider === "camposcloud";
}

function parseResponseBodyTextSafe(text) {
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return { raw_text: shortenText(text, 3000) };
  }
}

function extractApiErrorMessage(result) {
  if (!result) return "Erro desconhecido.";

  const body = result.body || {};

  return (
    body.code ||
    body.message ||
    body.error ||
    body.msg ||
    body.raw_text ||
    shortenText(result.raw || "", 1000) ||
    `HTTP ${result.status}`
  );
}

function shouldRetryRequest(result) {
  const status = Number(result?.status || 0);
  return [429, 500, 502, 503, 504].includes(status);
}

function buildCandidateAppIds(data = {}, rowId = null) {
  const seen = new Set();
  const ordered = [];

  const push = (value) => {
    const v = normalizeId(value);
    if (!v || !isProbablyValidAppId(v) || seen.has(v)) return;
    seen.add(v);
    ordered.push(v);
  };

  const explicitIds = uniq(
    [
      data?.camposcloud_full_app_id,
      data?.camposcloud_app_id,
      data?.camposcloudAppId,
      data?.app_id,
      data?.appId,
      data?.idapp,
      data?.idApp,
      data?.id,
      data?.application_id,
      data?.applicationId,
    ]
      .map(normalizeId)
      .filter(Boolean)
  );

  for (const appId of explicitIds) push(appId);

  if (rowId) {
    push(rowId);
  }

  return ordered;
}

function extractSearchableAppIdsFromInfoApps(infoappsDb) {
  const set = new Set();
  const rows = safeAll(infoappsDb);

  for (const row of rows) {
    const data = row?.data ?? row?.value ?? row ?? {};
    if (!isCamposCloudProvider(data)) continue;

    const candidates = buildCandidateAppIds(data, null);
    for (const id of candidates) set.add(id);
  }

  return Array.from(set);
}

function findInfoAppsRecordByResolvedAppId(db, appId) {
  try {
    const target = String(appId || "").trim();
    const rows = safeAll(db);

    for (const row of rows) {
      const data = row?.data ?? row?.value ?? row ?? {};
      const candidates = buildCandidateAppIds(data, row?.ID);

      if (candidates.some((candidate) => String(candidate).trim() === target)) {
        return {
          key: row?.ID ? String(row.ID) : target,
          value: data,
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

async function saveResolvedAppId(appId, details = null) {
  try {
    const found = findInfoAppsRecordByResolvedAppId(infoapps, appId);
    if (!found?.key) return false;

    const previous = found.value || {};
    const app = details?.body?.app || details?.app || {};

    return safeDbSet(infoapps, found.key, {
      ...previous,
      provedor: "camposcloud",
      provider: "camposcloud",
      camposcloud_full_app_id: appId,
      camposcloud_app_id: appId,
      id: previous?.id || app?.id || appId,
      appId: previous?.appId || app?.id || appId,
      updatedAt: Date.now(),
    });
  } catch (err) {
    console.error(`[CAMPOSCLOUD][CACHE][ERRO] ${appId}`, err);
    return false;
  }
}

async function saveUploadStatus(appId, result) {
  try {
    const found = findInfoAppsRecordByResolvedAppId(infoapps, appId);
    if (!found?.key) return false;

    const previous = found.value || {};

    return safeDbSet(infoapps, found.key, {
      ...previous,
      provedor: "camposcloud",
      provider: "camposcloud",
      camposcloud_full_app_id: appId,
      camposcloud_app_id: appId,
      id: previous?.id || appId,
      appId: previous?.appId || appId,
      lastUpload: {
        at: Date.now(),
        ok: !!result.ok,
        status: result.status,
        body: result.body,
        provider: "camposcloud",
        route: "/v1/apps/{id}/upload",
      },
      updatedAt: Date.now(),
    });
  } catch (err) {
    console.error(`[CAMPOSCLOUD][SAVE_UPLOAD][ERRO] ${appId}`, err);
    return false;
  }
}

async function downloadAttachmentBuffer(url) {
  const res = await fetchWithTimeout(url, {}, FETCH_TIMEOUT_MS);

  if (!res.ok) {
    throw new Error(`Falha ao baixar arquivo enviado (HTTP ${res.status}).`);
  }

  if (typeof res.buffer === "function") {
    return await res.buffer();
  }

  const arrayBuffer = await res.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

/**
 * Reempacota o ZIP recebido para garantir upload limpo na CamposCloud.
 *
 * Problemas resolvidos:
 *  - Remove pasta raiz do ZIP (ex: "meubot/" dentro do zip), evitando que
 *    a CamposCloud coloque os arquivos em subpasta errada.
 *  - Preserva arquivos de dados do bot já instalado (token, guild_id, etc.)
 *    que são passados via existingConfigFiles (mapa nome->Buffer).
 *
 * @param {Buffer} zipBuffer - Buffer do ZIP original enviado pelo usuário
 * @param {Object} existingConfigFiles - Map de { "caminho/no/zip": Buffer } com arquivos a preservar
 * @returns {Buffer} Novo Buffer do ZIP reempacotado
 */
/**
 * Gera o conteúdo do script de bootstrap que a CamposCloud vai executar como bot.py.
 *
 * Esse script:
 *  1. Limpa TODOS os arquivos/pastas de /app (exceto .env e o próprio bootstrap)
 *  2. Extrai o ZIP do bot real embutido em base64
 *  3. Lança o bot.py real
 *
 * Assim, não importa o que estava em /app antes — o ambiente fica 100% limpo.
 */
function buildBootstrapScript(realBotZipBase64) {
  return `import os, sys, shutil, base64, zipfile, io, json

# A CamposCloud pode executar o bootstrap fora de /app. Descobre a pasta real
# a partir do próprio arquivo bot.py para funcionar em qualquer imagem/runner.
APP_DIR = os.path.dirname(os.path.abspath(__file__))

# ── Pastas/arquivos que nunca devem ser apagados durante a limpeza ─────────────
# Apenas pastas de infraestrutura — configs do cliente são tratadas separadamente
KEEP_DIRS = {".lib", ".cache"}

# ── Arquivos soltos de config do cliente que devem ser preservados (token, guild_id, etc.)
# IMPORTANTE: cada produto pode usar um nome de arquivo de credenciais diferente
# (ex: "config.json" na maioria, mas "token.json" no Bot Apostados FF). Todos os
# nomes conhecidos ficam listados aqui explicitamente...
CONFIG_FILES = [
    "config.json",
    "token.json",
    ".env",
    "settings.json",
]

# ── Chaves que, se encontradas em QUALQUER outro .json solto na raiz (não listado
# acima), indicam que o arquivo guarda credenciais do cliente (token, owner, etc.)
# e portanto também deve ser preservado. Isso cobre produtos futuros/desconhecidos
# sem precisar atualizar CONFIG_FILES manualmente toda vez.
CREDENTIAL_KEY_HINTS = {
    "token", "bottoken", "bot_token", "owner", "ownerid", "owner_id",
    "cliente", "dono", "server", "serverid", "server_id", "guild", "guildid", "guild_id",
}

# ── Pastas de dados do cliente que devem ser preservadas INTEIRAS (estoque, produtos,
# pagamentos, tickets, automations, etc.) — não apenas um config.json dentro delas.
DATA_DIRS = [
    "database",
    "databases",
]

def _has_credential_keys(obj, depth=0):
    if depth > 3 or not isinstance(obj, dict):
        return False
    for k, v in obj.items():
        if str(k).lower() in CREDENTIAL_KEY_HINTS:
            return True
        if isinstance(v, dict) and _has_credential_keys(v, depth + 1):
            return True
    return False

def backup_client_configs():
    """Le e retorna o conteudo dos arquivos/pastas de dados do cliente antes da limpeza.

    BUG CORRIGIDO: antes esta funcao so olhava a RAIZ de /app (rel_path in
    CONFIG_FILES, os.listdir("/app"), DATA_DIRS so no primeiro nivel). Produtos
    que guardam token.json/config.json ou a pasta database/databases dentro de
    uma subpasta (ex: "src/database/", "data/token.json") tinham esses dados
    APAGADOS pelo clean_app_dir() e nunca restaurados, porque o backup nunca
    os capturou. Agora a busca e recursiva em /app inteiro (exceto KEEP_DIRS,
    .git e node_modules), igual ja era feito no lado Node.js (repackZipClean).
    """
    backed_up = {}
    SKIP_DIR_NAMES = KEEP_DIRS | {".git", "node_modules", "__pycache__"}

    for root, dirs, files in os.walk(APP_DIR):
        rel_root = os.path.relpath(root, APP_DIR)
        rel_root = "" if rel_root == "." else rel_root.replace(os.sep, "/")

        # nao desce em pastas de infraestrutura/lixo
        dirs[:] = [d for d in dirs if d not in SKIP_DIR_NAMES]

        # Se algum segmento do caminho atual e uma DATA_DIR (database/databases),
        # a pasta inteira e dado do cliente - preserva tudo.
        path_segments = rel_root.split("/") if rel_root else []
        inside_data_dir = any(seg in DATA_DIRS for seg in path_segments)

        for fname in files:
            full = os.path.join(root, fname)
            rel_path = f"{rel_root}/{fname}" if rel_root else fname

            is_known_config = fname in CONFIG_FILES
            is_data_dir_file = inside_data_dir

            should_backup = is_known_config or is_data_dir_file

            if not should_backup and fname.lower().endswith(".json"):
                try:
                    with open(full, "r", encoding="utf-8") as f:
                        parsed = json.load(f)
                    if _has_credential_keys(parsed):
                        should_backup = True
                except Exception:
                    pass

            if not should_backup:
                continue

            try:
                with open(full, "rb") as f:
                    backed_up[rel_path] = f.read()
                print(f"[BOOTSTRAP] Dado do cliente salvo: {rel_path}")
            except Exception as e:
                print(f"[BOOTSTRAP] Aviso ao ler {rel_path}: {e}")

    return backed_up

def restore_client_configs(backed_up):
    """Restaura os arquivos de config do cliente após extrair o novo bot."""
    for rel_path, data in backed_up.items():
        full = os.path.join(APP_DIR, rel_path)
        try:
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "wb") as f:
                f.write(data)
            os.chmod(full, 0o644)
            print(f"[BOOTSTRAP] Config restaurada: {rel_path}")
        except Exception as e:
            print(f"[BOOTSTRAP] Aviso ao restaurar config {rel_path}: {e}")

def clean_app_dir():
    app = APP_DIR
    for name in os.listdir(app):
        if name in KEEP_DIRS:
            continue
        full = os.path.join(app, name)
        try:
            if os.path.isdir(full):
                shutil.rmtree(full, ignore_errors=True)
            else:
                os.remove(full)
        except Exception as e:
            print(f"[BOOTSTRAP] Aviso ao remover {full}: {e}")

def extract_bot():
    zip_b64 = """${realBotZipBase64}"""
    zip_bytes = base64.b64decode(zip_b64)
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        names = [n for n in zf.namelist() if not n.endswith("/")]
        root = ""
        if names:
            parts = [n.split("/")[0] for n in names]
            if all(p == parts[0] for p in parts) and any("/" in n for n in names):
                potential = parts[0] + "/"
                if all(n.startswith(potential) for n in names):
                    root = potential
        for item in zf.infolist():
            target = item.filename
            if root and target.startswith(root):
                target = target[len(root):]
            if not target or target.endswith("/"):
                continue
            dest = os.path.join(APP_DIR, target)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            try:
                with zf.open(item) as src, open(dest, "wb") as dst:
                    dst.write(src.read())
                os.chmod(dest, 0o644)
            except Exception as e:
                print(f"[BOOTSTRAP] Erro ao extrair {target}: {e}")

# ── Sequência correta ─────────────────────────────────────────────────────────
# 1. Salva configs do cliente (token, guild_id, etc.) ANTES de limpar
print("[BOOTSTRAP] Salvando configs do cliente...")
client_configs = backup_client_configs()

# 2. Limpa a pasta real da aplicação (arquivos do bot antigo)
print(f"[BOOTSTRAP] Limpando {APP_DIR}...")
clean_app_dir()

# 3. Extrai o novo bot
print("[BOOTSTRAP] Extraindo novo bot...")
extract_bot()

# 4. Restaura configs do cliente POR CIMA do que foi extraído
print("[BOOTSTRAP] Restaurando configs do cliente...")
restore_client_configs(client_configs)

# 5. Lança o bot real com .lib no path
print("[BOOTSTRAP] Iniciando bot.py...")
lib_path = os.path.join(APP_DIR, ".lib")
if lib_path not in sys.path:
    sys.path.insert(0, lib_path)
os.chdir(APP_DIR)
import runpy
runpy.run_path(os.path.join(APP_DIR, "bot.py"), run_name="__main__")
`;
}

// Pastas de dados do cliente que devem ser preservadas INTEIRAS entre atualizações
// (estoque, produtos, pagamentos, tickets, automations, etc.), não apenas um config.json.
//
// IMPORTANTE: antes isso só era detectado quando a pasta ficava na RAIZ do zip
// ("database/..." ou "databases/..."). Produtos como o "ap.zip" (Apostados FF)
// guardam dados também em "src/database/...", e essa pasta aninhada não batia
// com o "startsWith" antigo — o que fazia o "atualizar" apagar esses dados.
// Agora comparamos por SEGMENTO de pasta (em qualquer nível do caminho), então
// "database/x.json", "src/database/x.json", "algumapasta/databases/y.json"
// etc. são todos reconhecidos como dado do cliente, em qualquer produto.
const DATA_DIR_NAMES = new Set(["database", "databases"]);

function isDataDirPath(entryPath) {
  const lower = entryPath.toLowerCase();
  if (lower.startsWith("node_modules/") || lower.includes("/node_modules/")) return false;

  const segments = lower.split("/");
  segments.pop(); // remove o nome do arquivo, sobram só as pastas do caminho
  return segments.some((seg) => DATA_DIR_NAMES.has(seg));
}

// Nomes de arquivo de config/credenciais CONHECIDOS que devem ser preservados
// do bot já instalado, não importa em qual pasta estejam dentro do zip (ex:
// "token.json" na raiz, "data/config.json" no produto Middlemen, "src/config.json"
// em outros, etc.) — o nome do arquivo é comparado sozinho (basename), não o
// caminho inteiro, então cobre qualquer profundidade automaticamente.
//
// ANTES: cada lista (aqui e em fetchExistingConfigFiles) exigia o CAMINHO
// EXATO ("config.json", "src/config.json"...) e não incluía "token.json" —
// por isso produtos que usam "token.json" como arquivo de credenciais (ex:
// Apostados com Salas) tinham esse arquivo sobrescrito/perdido a cada
// atualização, mesmo com o mecanismo de preservação "funcionando".
const KNOWN_CONFIG_BASENAMES = new Set([
  "token.json",
  "config.json",
  "settings.json",
  ".env",
]);

// Chaves que, se encontradas em QUALQUER outro .json solto (que não bata em
// KNOWN_CONFIG_BASENAMES acima), indicam que o arquivo guarda credenciais do
// cliente (token, owner, guild, api key, etc.). Isso cobre produtos futuros/
// desconhecidos que usem um nome de arquivo diferente, sem precisar editar
// esse código de novo toda vez — o mesmo princípio já usado no bootstrap
// Python (buildBootstrapScript), agora replicado aqui pro caminho Node.js.
const CREDENTIAL_KEY_HINTS = new Set([
  "token", "bottoken", "bot_token",
  "owner", "ownerid", "owner_id",
  "cliente", "dono",
  "server", "serverid", "server_id",
  "guild", "guildid", "guild_id",
  "apikey", "api_key", "partnerkey", "partner_key",
]);

function hasCredentialKeys(obj, depth = 0) {
  if (depth > 3 || !obj || typeof obj !== "object") return false;

  for (const [key, value] of Object.entries(obj)) {
    if (CREDENTIAL_KEY_HINTS.has(String(key).toLowerCase())) return true;
    if (value && typeof value === "object" && hasCredentialKeys(value, depth + 1)) return true;
  }

  return false;
}

/**
 * Decide se um arquivo (fora de database/databases, que já é tratado à parte
 * por isDataDirPath) deve ser preservado do bot já instalado ao invés de
 * sobrescrito pela nova versão: nome conhecido (token.json, config.json,
 * .env, settings.json — em QUALQUER pasta) OU conteúdo com cara de
 * credencial (auto-detecção, cobre nomes de arquivo desconhecidos/futuros
 * de qualquer produto).
 *
 * @param {string} entryPath Caminho já normalizado (sem pasta raiz do zip)
 * @param {() => Buffer} getBuffer Função que devolve o conteúdo do arquivo (lazy, só lido se precisar)
 */
function isPreservableConfigEntry(entryPath, getBuffer) {
  const lower = entryPath.toLowerCase();
  if (lower.startsWith("node_modules/") || lower.includes("/node_modules/")) return false;

  const segments = lower.split("/");
  const basename = segments[segments.length - 1];

  if (KNOWN_CONFIG_BASENAMES.has(basename)) return true;

  if (!basename.endsWith(".json")) return false;

  // Só faz sentido escanear o CONTEÚDO de arquivos "soltos" perto da raiz
  // (config do cliente costuma ficar aí) — evita abrir/parsear centenas de
  // .json de dependências (node_modules já é filtrado acima, mas isso
  // também evita coisas tipo "database/x.json", que de qualquer forma já
  // é tratado por isDataDirPath antes desta função ser chamada).
  if (segments.length > 3) return false;

  try {
    const parsed = JSON.parse(getBuffer().toString("utf8"));
    return hasCredentialKeys(parsed);
  } catch {
    return false;
  }
}

function repackZipClean(zipBuffer, existingConfigFiles = {}) {
  let zip;
  try {
    zip = new AdmZip(zipBuffer);
  } catch (err) {
    throw new Error(`Erro ao ler o ZIP enviado: ${err.message}`);
  }

  const entries = zip.getEntries();

  if (!entries || entries.length === 0) {
    throw new Error("O ZIP enviado está vazio.");
  }

  // Detecta se há uma pasta raiz comum (ex: todos os arquivos começam com "meubot/")
  const entryNames = entries
    .filter((e) => !e.isDirectory)
    .map((e) => e.entryName.replace(/\\/g, "/"));

  let rootPrefix = "";
  if (entryNames.length > 0) {
    const firstParts = entryNames.map((n) => n.split("/")[0]);
    const allSameRoot = firstParts.every((p) => p === firstParts[0]);
    if (allSameRoot && firstParts[0] && entryNames.some((n) => n.includes("/"))) {
      const potentialRoot = firstParts[0] + "/";
      const allHaveRoot = entryNames.every((n) => n.startsWith(potentialRoot));
      if (allHaveRoot) {
        rootPrefix = potentialRoot;
        console.log(`[REPACK] Detectada pasta raiz no ZIP: "${rootPrefix}" — será removida.`);
      }
    }
  }

  // Verifica se o bot usa Python (tem bot.py ou main.py)
  const hasBotPy = entryNames.some((n) => {
    const clean = rootPrefix && n.startsWith(rootPrefix) ? n.slice(rootPrefix.length) : n;
    return clean === "bot.py" || clean === "main.py";
  });

  if (hasBotPy) {
    // ── Estratégia Bootstrap para bots Python ─────────────────────────────────
    // Em vez de extrair o ZIP normalmente (que ficaria misturado com arquivos antigos),
    // criamos um ZIP que contém APENAS o _bootstrap.py.
    // O _bootstrap.py ao rodar: limpa /app, extrai o ZIP real (embutido em base64), e lança o bot.
    //
    // A CamposCloud roda o arquivo definido em camposcloud.config (geralmente bot.py).
    // Precisamos que esse entry point seja o bootstrap.
    //
    // Detecta o entry point real do camposcloud.config se existir no zip
    let entryPoint = "bot.py";
    const camposcloudEntry = entries.find((e) => {
      const p = e.entryName.replace(/\\/g, "/");
      const clean = rootPrefix && p.startsWith(rootPrefix) ? p.slice(rootPrefix.length) : p;
      return clean === "camposcloud.config";
    });
    if (camposcloudEntry) {
      try {
        const camposcloudText = camposcloudEntry.getData().toString("utf8");
        const mainMatch = camposcloudText.match(/^MAIN\s*=\s*(.+)$/im);
        if (mainMatch) entryPoint = mainMatch[1].trim();
      } catch (_) {}
    }

    // Converte o ZIP original para base64 para embutir no bootstrap
    const zipBase64 = zipBuffer.toString("base64");

    const bootstrapCode = buildBootstrapScript(zipBase64);
    const bootstrapBuffer = Buffer.from(bootstrapCode, "utf8");

    // Monta ZIP que só contém o bootstrap no lugar do entry point
    // e preserva configs sensíveis do bot antigo
    const bootstrapZip = new AdmZip();
    bootstrapZip.addFile(entryPoint, bootstrapBuffer);

    // Injeta configs preservadas (token, .env, etc.)
    for (const [configPath, configBuffer] of Object.entries(existingConfigFiles)) {
      bootstrapZip.addFile(configPath, configBuffer);
      console.log(`[REPACK][BOOTSTRAP] Config injetada: ${configPath}`);
    }

    console.log(`[REPACK][BOOTSTRAP] ZIP bootstrap gerado. Entry point: ${entryPoint}. Tamanho do ZIP real embutido: ${(zipBase64.length / 1024).toFixed(1)} KB`);
    return bootstrapZip.toBuffer();
  }

  // ── Estratégia padrão para bots Node.js / outros ──────────────────────────
  const newZip = new AdmZip();

  for (const entry of entries) {
    if (entry.isDirectory) continue;

    let entryPath = entry.entryName.replace(/\\/g, "/");

    if (rootPrefix && entryPath.startsWith(rootPrefix)) {
      entryPath = entryPath.slice(rootPrefix.length);
    }

    if (!entryPath) continue;

    const isConfigFile = isPreservableConfigEntry(entryPath, () => entry.getData());
    // Qualquer arquivo dentro de database/ ou databases/ (em qualquer nível do
    // caminho, não só na raiz) é dado do cliente (estoque, produtos, pagamentos,
    // tickets, etc.) e deve ser preservado inteiro, se já existir.
    const isPreservedData = isDataDirPath(entryPath);

    if ((isConfigFile || isPreservedData) && existingConfigFiles[entryPath]) {
      console.log(`[REPACK] Preservando dado do bot existente: ${entryPath}`);
      newZip.addFile(entryPath, existingConfigFiles[entryPath]);
    } else {
      newZip.addFile(entryPath, entry.getData());
    }
  }

  for (const [configPath, configBuffer] of Object.entries(existingConfigFiles)) {
    const alreadyAdded = newZip
      .getEntries()
      .some((e) => e.entryName.replace(/\\/g, "/") === configPath);
    if (!alreadyAdded) {
      // Arquivo existia no bot antigo (ex: estoque.json de um produto específico) mas não
      // veio no ZIP novo — precisa ser injetado de volta para não perder o dado.
      console.log(`[REPACK] Injetando dado ausente do bot existente: ${configPath}`);
      newZip.addFile(configPath, configBuffer);
    }
  }

  return newZip.toBuffer();
}

// Pastas que nunca interessa varrer ao listar a estrutura de um app (nada de
// config/dado de cliente mora aqui, e entrar nelas só desperdiça chamadas de
// API e aumenta o risco de rate limit em apps com muita dependência).
const SKIP_LISTING_DIR_NAMES = new Set([
  "node_modules", ".git", ".lib", ".cache", "__pycache__", ".venv", "venv",
  "dist", "build", ".next", ".turbo", "coverage", ".npm", ".yarn", "vendor",
  ".pytest_cache", ".mypy_cache",
]);

// Limites de segurança pra listagem recursiva de arquivos (ver
// listAppFilesRecursive). Sem isso, um app com uma árvore de pastas muito
// grande (ou uma resposta anormal da API) travava o comando inteiro em
// "Atualização em andamento" pra sempre, sem nunca falhar.
const LIST_FILES_MAX_TIME_MS = 45000;
const LIST_FILES_MAX_DIRS = 150;

/**
 * GET /apps/{app_id}/files?path=... — lista o conteúdo de UMA pasta do app
 * na CamposCloud (não é recursivo; a recursão é feita por quem chama). Usa o
 * mesmo retry com backoff em 429 já usado nas outras rotas.
 */
async function listAppFolder(appId, apiKey, dirPath = "/") {
  const safeAppId = encodeURIComponent(String(appId || "").trim());
  const query = encodeURIComponent(dirPath || "/");

  return await requestWithRateLimitRetry(
    () =>
      camposcloudRequest(`${CAMPOSCLOUD_API_BASE}/v1/apps/${safeAppId}/files?path=${query}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
      }),
    { label: `list-folder(${appId}:${dirPath})` }
  );
}

/**
 * GET /apps/{app_id}/file/content?path=... — baixa o CONTEÚDO BINÁRIO de um
 * único arquivo do app na CamposCloud. Não usa camposcloudRequest (que sempre
 * lê a resposta como texto) porque o conteúdo pode ser binário; lê via
 * res.buffer()/arrayBuffer() como as outras rotas de arquivo do código.
 */
async function getAppFileContent(appId, apiKey, filePath) {
  const raw = await readApplicationFile(appId, filePath);
  return Buffer.from(String(raw || ""), "utf8");
}

/**
 * Varre recursivamente a árvore de arquivos do app na CamposCloud (via
 * /files) e devolve a lista achatada de arquivos encontrados, pulando
 * pastas irrelevantes (node_modules, .git, etc). Lança erro se a LISTAGEM
 * DA RAIZ falhar (isso sim é motivo pra cancelar a atualização — sem
 * conseguir nem listar o que existe, não dá pra garantir preservação).
 * Erro ao listar uma subpasta específica só gera um aviso no console e
 * aquela subpasta é pulada (evita que um único diretório problemático
 * derrube o backup inteiro).
 */
async function listAppFilesRecursive(appId, apiKey, startPath = "/", timeBudgetMs = LIST_FILES_MAX_TIME_MS, dirBudget = LIST_FILES_MAX_DIRS) {
  const files = [];
  const queue = [startPath];
  const visited = new Set();
  let isFirst = true;
  let dirsVisited = 0;

  const startedAt = Date.now();

  while (queue.length) {
    // Trava de segurança: sem isso, um app com muitas pastas (ex:
    // node_modules já instalado no servidor, ou alguma estrutura anormal
    // devolvida pela API) fazia a listagem rodar por tempo indeterminado —
    // o comando ficava preso pra sempre em "Atualização em andamento",
    // sem nunca falhar nem terminar. Agora, ao estourar o limite de tempo
    // ou de pastas visitadas, a função desiste e lança erro — isso cancela
    // só a atualização DESSE app (como qualquer outra falha de backup),
    // em vez de travar o comando inteiro.
    if (Date.now() - startedAt > timeBudgetMs) {
      throw new Error(
        `Listagem de "${startPath}" demorou mais que ${timeBudgetMs / 1000}s (${dirsVisited} pasta(s) visitada(s)) — abortando para não travar o processo.`
      );
    }
    if (dirsVisited > dirBudget) {
      throw new Error(
        `Listagem de "${startPath}" excedeu ${dirBudget} pastas visitadas — estrutura parece grande/anormal demais para escanear com segurança.`
      );
    }

    const dirPath = queue.shift();
    if (visited.has(dirPath)) continue;
    visited.add(dirPath);
    dirsVisited++;

    let listResult;
    try {
      listResult = await listAppFolder(appId, apiKey, dirPath);
    } catch (err) {
      if (isFirst) throw err;
      console.log(`[REPACK] Aviso: falha de rede ao listar "${dirPath}" do app ${appId}: ${err?.message || err} — pulando subpasta.`);
      continue;
    } finally {
      isFirst = false;
    }

    if (!listResult.ok) {
      const detail = extractApiErrorMessage(listResult);
      if (dirPath === startPath) {
        throw new Error(`HTTP ${listResult.status} ao listar "${startPath}" — resposta da CamposCloud: ${detail}`);
      }
      console.log(`[REPACK] Aviso: falha ao listar "${dirPath}" do app ${appId} (HTTP ${listResult.status}: ${detail}) — pulando subpasta.`);
      continue;
    }

    const entries = Array.isArray(listResult.body) ? listResult.body : [];

    for (const entry of entries) {
      const name = unmangleCamposCloudPath(String(entry?.name || "").trim());
      // Ignora entradas "." / ".." (auto-referência) — algumas APIs de
      // listagem de diretório incluem isso, e sem esse filtro a pasta
      // acabava sendo enfileirada de novo indefinidamente.
      if (!name || name === "." || name === "..") continue;

      const entryPath = unmangleCamposCloudPath(
        String(entry?.path || (dirPath === "/" ? `/${name}` : `${dirPath}/${name}`))
      );

      // Outra proteção contra auto-referência: se o caminho calculado for
      // igual ou "pai" do diretório que já estamos processando, ignora.
      if (entryPath === dirPath) continue;

      const type = String(entry?.type || "").toLowerCase();
      const isDir = type === "directory" || type === "dir" || type === "folder";

      if (isDir) {
        if (SKIP_LISTING_DIR_NAMES.has(name.toLowerCase())) continue;
        if (!visited.has(entryPath)) queue.push(entryPath);
      } else {
        files.push({ path: entryPath, name });
      }
    }
  }

  return files;
}

/**
 * Reconstrói o mapa { "caminho relativo": Buffer } varrendo a árvore de
 * arquivos do app via /files (listagem) + /file/content (download por
 * arquivo). Mais lento que baixar o ZIP inteiro de uma vez, mas funciona
 * mesmo quando o app não tem um ZIP implantado disponível pra download
 * direto (ver fetchConfigFilesFromWholeZip acima). Por isso essa função só
 * é usada como FALLBACK — e usa busca DIRECIONADA (discoverPreservableFiles)
 * em vez de varrer a árvore inteira, pra terminar rápido mesmo em bots com
 * muitas pastas de código (comandos, eventos, assets etc).
 */
// Tempo/pastas reservados pra varredura FOCADA (root + 1 nível de
// profundidade em toda pasta, e recursão completa só dentro de pastas já
// confirmadas como database/databases). Bem menor que o limite "de
// segurança" geral porque aqui já sabemos exatamente o que procurar.
//
// Aumentado de 25s/60 pastas para 100s/300 pastas: apps com muitas
// subpastas dentro de database/ (ex: uma pasta por usuário/sessão)
// estouravam o teto antigo de forma 100% determinística — ou seja,
// NUNCA conseguiam ser atualizados por esse caminho, em nenhuma
// tentativa, porque o teto de tempo é sempre atingido antes de
// terminar de varrer tudo. Preservar os dados do cliente corretamente
// é mais importante do que terminar rápido aqui.
const TARGETED_SCAN_TIME_MS = 180000;
const TARGETED_SCAN_DIR_BUDGET = 500;
const DATA_DIR_NAMES_LOWER = new Set(["database", "databases"]);

/**
 * Busca DIRECIONADA pelos arquivos de config/dados do cliente, em vez de
 * varrer a árvore inteira do app às cegas.
 *
 * BUG CORRIGIDO: a primeira versão do fallback (listAppFilesRecursive a
 * partir da raiz, sem direção) varria TODAS as pastas do app — comandos,
 * eventos, funções, assets de emoji, etc — pra só no final filtrar o que
 * interessava. Num bot real isso facilmente passava de 33+ pastas sem
 * terminar dentro do limite de tempo, e o comando cancelava a atualização
 * mesmo em apps sem nada de anormal. Agora a busca é guiada pelo que
 * realmente precisamos:
 *   1. Lista a raiz do app (1 chamada).
 *   2. Pra cada arquivo solto na raiz: se for config conhecido (token.json,
 *      config.json, .env, settings.json) ou um .json qualquer, vira
 *      candidato.
 *   3. Pra cada PASTA na raiz:
 *      - Se já se chama "database"/"databases": entra e varre TUDO dentro
 *        dela (recursão completa, mas contida a essa subárvore).
 *      - Senão (ex: "src", "commands", "data"): dá só UMA espiada de 1
 *        nível dentro dela (1 chamada) — o suficiente pra achar os casos
 *        conhecidos tipo "src/database" ou "data/config.json" — sem descer
 *        mais fundo que isso.
 * Isso troca "varrer a árvore inteira" por um número de chamadas
 * proporcional ao número de pastas de PRIMEIRO NÍVEL do app (tipicamente
 * poucas dezenas), o que deve terminar em poucos segundos na maioria dos bots.
 */
async function discoverPreservableFiles(appId, apiKey) {
  const candidateFiles = []; // { path, kind: 'known-config' | 'candidate-json' | 'data-dir' }
  const dataDirsToExpand = [];

  const pushFileEntry = (entryPath, name, depthSegments) => {
    const basename = name.toLowerCase();
    if (KNOWN_CONFIG_BASENAMES.has(basename)) {
      candidateFiles.push({ path: entryPath, kind: "known-config" });
    } else if (basename.endsWith(".json") && depthSegments <= 3) {
      candidateFiles.push({ path: entryPath, kind: "candidate-json" });
    }
  };

  const rootList = await listAppFolder(appId, apiKey, "/");
  if (!rootList.ok) {
    throw new Error(`HTTP ${rootList.status} ao listar a raiz do app — resposta da CamposCloud: ${extractApiErrorMessage(rootList)}`);
  }

  const rootEntries = Array.isArray(rootList.body) ? rootList.body : [];

  for (const entry of rootEntries) {
    const name = unmangleCamposCloudPath(String(entry?.name || "").trim());
    if (!name || name === "." || name === "..") continue;

    const entryPath = unmangleCamposCloudPath(String(entry?.path || `/${name}`));
    const type = String(entry?.type || "").toLowerCase();
    const isDir = type === "directory" || type === "dir" || type === "folder";

    if (!isDir) {
      pushFileEntry(entryPath, name, 1);
      continue;
    }

    const lname = name.toLowerCase();
    if (SKIP_LISTING_DIR_NAMES.has(lname)) continue;

    if (DATA_DIR_NAMES_LOWER.has(lname)) {
      dataDirsToExpand.push(entryPath);
      continue;
    }

    // Espiada rasa (1 nível) dentro de pastas comuns do bot (src, data,
    // commands, etc) — só pra achar "database"/"databases" ou configs
    // aninhados conhecidos, sem descer mais fundo que isso.
    let subList;
    try {
      subList = await listAppFolder(appId, apiKey, entryPath);
    } catch (err) {
      console.log(`[REPACK] Aviso: falha ao espiar "${entryPath}" do app ${appId}: ${err?.message || err} — pulando.`);
      continue;
    }
    if (!subList.ok) {
      console.log(`[REPACK] Aviso: falha ao espiar "${entryPath}" do app ${appId} (HTTP ${subList.status}) — pulando.`);
      continue;
    }

    const subEntries = Array.isArray(subList.body) ? subList.body : [];
    for (const sub of subEntries) {
      const sname = unmangleCamposCloudPath(String(sub?.name || "").trim());
      if (!sname || sname === "." || sname === "..") continue;

      const subPath = unmangleCamposCloudPath(String(sub?.path || `${entryPath}/${sname}`));
      const stype = String(sub?.type || "").toLowerCase();
      const sIsDir = stype === "directory" || stype === "dir" || stype === "folder";

      if (!sIsDir) {
        pushFileEntry(subPath, sname, 2);
        continue;
      }

      const slname = sname.toLowerCase();
      if (SKIP_LISTING_DIR_NAMES.has(slname)) continue;
      if (DATA_DIR_NAMES_LOWER.has(slname)) {
        dataDirsToExpand.push(subPath);
      }
      // Outras subpastas em profundidade 2 não são exploradas mais fundo —
      // mantém a busca rápida e cobre os casos documentados no código
      // (database/, databases/, src/database/, data/config.json etc).
    }
  }

  // Extensões que quase sempre são ASSET ESTÁTICO bundlado com o código
  // (ícones, imagens, fontes, mídia) — não são "dado do cliente" que muda
  // com o uso do bot, então não precisam (e não devem) ser baixadas
  // individualmente da CamposCloud pra preservar. O novo ZIP enviado já traz
  // esses mesmos arquivos. Baixar centenas de .png um por um (a ~2s cada
  // por causa de rate limit) era o que deixava o processo extremamente
  // lento em bots com pastas tipo "database/emojis/assets/*.png" — sem
  // nenhum ganho real, já que o arquivo do ZIP novo seria usado de qualquer
  // forma se a preservação fosse pulada.
  const STATIC_ASSET_EXTENSIONS = new Set([
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svg",
    ".mp3", ".mp4", ".wav", ".ogg", ".woff", ".woff2", ".ttf", ".otf",
  ]);
  const isStaticAssetPath = (p) => {
    const dot = p.lastIndexOf(".");
    if (dot === -1) return false;
    return STATIC_ASSET_EXTENSIONS.has(p.slice(dot).toLowerCase());
  };

  // Recursão completa (mas contida) dentro de cada pasta database/databases
  // encontrada — aqui sim precisamos de TODOS os arquivos, não só uma amostra.
  for (const dataDir of dataDirsToExpand) {
    let filesInDir;
    try {
      filesInDir = await listAppFilesRecursive(appId, apiKey, dataDir, TARGETED_SCAN_TIME_MS, TARGETED_SCAN_DIR_BUDGET);
    } catch (err) {
      throw new Error(`Falha ao varrer "${dataDir}" (dados do cliente) do app: ${err?.message || err}`);
    }
    for (const f of filesInDir) {
      if (isStaticAssetPath(f.path)) {
        console.log(`[REPACK] Pulando asset estático (não é dado do cliente): ${f.path}`);
        continue;
      }
      candidateFiles.push({ path: f.path, kind: "data-dir" });
    }
  }

  return candidateFiles;
}

// A CamposCloud rejeita (HTTP 400) qualquer caminho de arquivo com acento /
// caractere não-ASCII no endpoint /file/content, mesmo quando o caminho
// enviado é exatamente o real (confirmado: mesmo depois de desfazer o
// escape "#Uxxxx" da listagem, o download continua falhando com "Invalid
// path: path contains invalid characters"). Isso é uma limitação do lado
// da CamposCloud, não um problema de encoding nosso — não existe retry nem
// forma de encoding que resolva. Se tratássemos isso como falha fatal (como
// qualquer outra falha de rede), um app que tenha QUALQUER arquivo com
// acento dentro de database/ nunca mais conseguiria ser atualizado, mesmo
// tentando pra sempre. Por isso esse tipo específico de erro é tratado como
// aviso (pula só aquele arquivo, preserva o resto) em vez de cancelar o app
// inteiro.
function isCamposCloudNonAsciiPathError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    msg.includes("invalid path") ||
    msg.includes("invalid characters") ||
    msg.includes("path contains invalid")
  );
}

async function fetchConfigFilesByListing(appId, apiKey) {
  const normalized = String(appId || "").trim();

  let candidates;
  try {
    candidates = await discoverPreservableFiles(normalized, apiKey);
  } catch (err) {
    const reason = err?.message || String(err);
    console.log(`[REPACK] Não foi possível localizar os arquivos do app ${appId} (${reason}).`);
    return { files: {}, ok: false, reason };
  }

  const result = {};
  const nonAsciiWarnings = [];

  for (const candidate of candidates) {
    const relPath = candidate.path.replace(/^\/+/, "");
    if (!relPath) continue;

    const lowerRel = relPath.toLowerCase();
    if (lowerRel.startsWith("node_modules/") || lowerRel.includes("/node_modules/")) continue;

    const isDataDir = candidate.kind === "data-dir";
    const isKnownConfigName = candidate.kind === "known-config";
    const isCandidateJson = candidate.kind === "candidate-json";

    let buffer;
    try {
      buffer = await getAppFileContent(normalized, apiKey, candidate.path);
    } catch (err) {
      if (isDataDir || isKnownConfigName) {
        if (isCamposCloudNonAsciiPathError(err)) {
          // Falha PERMANENTE do lado da CamposCloud (caminho com acento) —
          // nunca vai funcionar por retry. Pula só esse arquivo, preserva o
          // resto do database/ normalmente, e avisa o admin no final.
          const warning = `"${candidate.path}" não pôde ser baixado (a CamposCloud rejeita caminhos com acento/caractere especial nesse endpoint) — esse arquivo específico NÃO foi preservado. Renomeie-o sem acentos na CamposCloud para resolver definitivamente.`;
          nonAsciiWarnings.push(warning);
          console.log(`[REPACK] Aviso (permanente, CamposCloud): ${warning}`);
          continue;
        }
        // Não conseguimos confirmar o backup de um arquivo que É dado do
        // cliente (database/ ou config conhecido) — mais seguro cancelar
        // a atualização desse app do que arriscar perder esse dado.
        const reason = `Falha ao baixar "${candidate.path}" (${err?.message || err})`;
        console.log(`[REPACK] ${reason} — abortando backup do app ${appId}.`);
        return { files: {}, ok: false, reason };
      }
      // Para .json "candidato" (auto-detecção), uma falha pontual não é
      // fatal — só significa que esse arquivo específico não será
      // preservado por auto-detecção.
      console.log(`[REPACK] Aviso: falha ao baixar "${candidate.path}" do app ${appId} para checagem: ${err?.message || err}`);
      continue;
    }

    if (isDataDir || isKnownConfigName) {
      result[relPath] = buffer;
      console.log(`[REPACK] Dado preservado do app ${appId}: ${relPath}`);
    } else if (isCandidateJson) {
      try {
        const parsed = JSON.parse(buffer.toString("utf8"));
        if (hasCredentialKeys(parsed)) {
          result[relPath] = buffer;
          console.log(`[REPACK] Config extra detectada e preservada do app ${appId}: ${relPath}`);
        }
      } catch {
        // Não é JSON válido — ignora, não é config.
      }
    }
  }

  const dataFileCount = Object.keys(result).filter((p) => isDataDirPath(p)).length;
  const warningReason = nonAsciiWarnings.length ? nonAsciiWarnings.join(" | ") : null;

  if (dataFileCount === 0) {
    // Não é necessariamente um erro (app pode ser novo, sem dados ainda),
    // mas é importante o admin saber que nada de database/databases foi encontrado.
    return {
      files: result,
      ok: true,
      reason: warningReason
        ? `Nenhum arquivo em database/ ou databases/ foi preservado. ${warningReason}`
        : "Nenhum arquivo em database/ ou databases/ encontrado no app atual (via listagem)",
    };
  }

  return { files: result, ok: true, reason: warningReason };
}

/**
 * Baixa o ZIP atual completo do app (GET /apps/{id}/file) e extrai dele os
 * arquivos de config/dados do cliente. Esse é o caminho RÁPIDO — funciona
 * pra maioria dos apps (uma chamada só) — mas alguns apps (ex: importados
 * de um jeito diferente, ou sem ZIP "consolidado" disponível pra download)
 * respondem 404 nessa rota mesmo existindo e tendo arquivos. Quando isso
 * acontece, quem chama cai pro fallback (fetchConfigFilesByListing).
 */
async function fetchConfigFilesFromWholeZip(appId, apiKey) {
  // A CamposCloud não documenta um endpoint de ZIP consolidado equivalente ao
  // `/apps/{id}/file` da CamposCloud. O fallback via explorer abaixo preserva
  // os arquivos de configuração e os dados do cliente de forma suportada.
  return {
    files: {},
    ok: false,
    reason: "ZIP consolidado indisponível na API pública; usando listagem e download por arquivo da CamposCloud",
  };

  const normalized = String(appId || "").trim();
  const safeAppId = encodeURIComponent(normalized);

  let res;
  let attempt = 0;
  while (true) {
    attempt++;
    try {
      res = await fetchWithTimeout(
        `${CAMPOSCLOUD_API_BASE}/v1/apps/${safeAppId}/download`,
        { method: "GET", headers: { Authorization: `Bearer ${apiKey}` } },
        FETCH_TIMEOUT_MS
      );
    } catch (fetchErr) {
      if (attempt >= MAX_RATE_LIMIT_RETRIES) throw fetchErr;
      await sleep(RATE_LIMIT_BASE_DELAY_MS * attempt);
      continue;
    }

    if (res.status === RATE_LIMIT_STATUS_CODE && attempt < MAX_RATE_LIMIT_RETRIES) {
      const retryAfterHeader = res.headers?.get?.("retry-after");
      const retryAfterMs = retryAfterHeader && !Number.isNaN(Number(retryAfterHeader))
        ? Number(retryAfterHeader) * 1000
        : RATE_LIMIT_BASE_DELAY_MS * attempt;
      await sleep(retryAfterMs);
      continue;
    }

    break;
  }

  if (!res.ok) {
    let bodyDetail = "";
    try {
      const rawBody = await res.text();
      if (rawBody) {
        const parsedBody = parseResponseBodyTextSafe(rawBody);
        bodyDetail =
          parsedBody?.code ||
          parsedBody?.message ||
          parsedBody?.error ||
          parsedBody?.msg ||
          parsedBody?.raw_text ||
          shortenText(rawBody, 300);
      }
    } catch {}

    const reason = `HTTP ${res.status} ao baixar ZIP existente (após ${attempt} tentativa(s))${bodyDetail ? ` — resposta da CamposCloud: ${bodyDetail}` : ""}`;
    return { files: {}, ok: false, reason };
  }

  let existingZipBuffer;
  if (typeof res.buffer === "function") {
    existingZipBuffer = await res.buffer();
  } else {
    existingZipBuffer = Buffer.from(await res.arrayBuffer());
  }

  if (!existingZipBuffer || !existingZipBuffer.length) {
    return { files: {}, ok: false, reason: "ZIP existente veio vazio" };
  }

  const existingZip = new AdmZip(existingZipBuffer);
  const result = {};

  const existingEntryNames = existingZip
    .getEntries()
    .filter((e) => !e.isDirectory)
    .map((e) => e.entryName.replace(/\\/g, "/"));

  let existingRootPrefix = "";
  if (existingEntryNames.length > 0) {
    const firstParts = existingEntryNames.map((n) => n.split("/")[0]);
    const allSameRoot = firstParts.every((p) => p === firstParts[0]);
    if (allSameRoot && firstParts[0] && existingEntryNames.some((n) => n.includes("/"))) {
      const potentialRoot = firstParts[0] + "/";
      const allHaveRoot = existingEntryNames.every((n) => n.startsWith(potentialRoot));
      if (allHaveRoot) existingRootPrefix = potentialRoot;
    }
  }

  for (const entry of existingZip.getEntries()) {
    if (entry.isDirectory) continue;

    let entryPath = entry.entryName.replace(/\\/g, "/");
    if (existingRootPrefix && entryPath.startsWith(existingRootPrefix)) {
      entryPath = entryPath.slice(existingRootPrefix.length);
    }
    if (!entryPath) continue;

    const isFixedConfig = isPreservableConfigEntry(entryPath, () => entry.getData());
    if (isFixedConfig || isDataDirPath(entryPath)) {
      result[entryPath] = entry.getData();
      console.log(`[REPACK] Dado preservado do app ${appId} (via ZIP): ${entryPath}`);
    }
  }

  const dataFileCount = Object.keys(result).filter((p) => isDataDirPath(p)).length;
  if (dataFileCount === 0) {
    return { files: result, ok: true, reason: "Nenhum arquivo em database/ ou databases/ encontrado no ZIP atual do app" };
  }

  return { files: result, ok: true, reason: null };
}

/**
 * Preserva token/database de um app antes do upload novo. Tenta primeiro o
 * caminho RÁPIDO (baixar o ZIP inteiro já implantado, via
 * fetchConfigFilesFromWholeZip) — é o que sempre funcionou pra maioria dos
 * bots. Só cai no fallback mais lento (fetchConfigFilesByListing, arquivo
 * por arquivo via /files + /file/content) quando esse caminho rápido falha
 * de verdade para aquele app específico (ex: 404 mesmo o app tendo
 * arquivos — caso observado com o Bot Apostados).
 *
 * BUG CORRIGIDO: uma versão anterior forçava SEMPRE o caminho lento
 * (listagem arquivo por arquivo) pra todo app, mesmo os que já baixavam o
 * ZIP inteiro sem problema — isso deixou o comando lento e, em apps com
 * estrutura de pastas maior, quase travado. Agora o caminho rápido é
 * tentado primeiro sempre.
 */
async function fetchExistingConfigFiles(appId, apiKey) {
  try {
    const viaZip = await fetchConfigFilesFromWholeZip(appId, apiKey);
    if (viaZip.ok) return viaZip;

    console.log(
      `[REPACK] Download do ZIP inteiro falhou para o app ${appId} (${viaZip.reason}) — tentando fallback via listagem de arquivos.`
    );

    const viaListing = await fetchConfigFilesByListing(appId, apiKey);
    if (viaListing.ok) return viaListing;

    return {
      files: {},
      ok: false,
      reason: `ZIP: ${viaZip.reason} | Listagem: ${viaListing.reason}`,
    };
  } catch (err) {
    console.log(
      `[REPACK] Erro ao buscar configs existentes do app ${appId}: ${err.message} — prosseguindo sem preservar.`
    );
    return { files: {}, ok: false, reason: err?.message || String(err) };
  }
}

async function camposcloudRequest(url, options = {}) {
  return requestLegacyResult(url, {
    ...options,
    token: options.token || getCamposCloudApiKey(),
  });
}

function parseRetryAfterMs(result) {
  try {
    const headers = result?.headers;
    if (!headers) return null;

    const headerVal =
      typeof headers.get === "function"
        ? headers.get("retry-after")
        : headers["retry-after"] || headers["Retry-After"];

    if (!headerVal) return null;

    const asSeconds = Number(headerVal);
    if (!Number.isNaN(asSeconds)) return Math.max(0, asSeconds * 1000);

    const asDate = new Date(headerVal).getTime();
    if (!Number.isNaN(asDate)) return Math.max(0, asDate - Date.now());

    return null;
  } catch {
    return null;
  }
}

/**
 * Repete uma chamada à API da CamposCloud enquanto ela responder 429 (Too many
 * requests), com espera crescente entre as tentativas (respeitando o header
 * Retry-After quando a API mandar). Para qualquer outro status (ok ou erro
 * que não seja rate limit), devolve o resultado direto, sem re-tentar aqui —
 * quem chamou decide o que fazer.
 */
async function requestWithRateLimitRetry(
  requestFn,
  { maxRetries = MAX_RATE_LIMIT_RETRIES, baseDelay = RATE_LIMIT_BASE_DELAY_MS, label = "request" } = {}
) {
  let lastResult = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const result = await requestFn();
    lastResult = result;

    if (result.ok || result.status !== RATE_LIMIT_STATUS_CODE) {
      return result;
    }

    if (attempt >= maxRetries) {
      console.log(`[CAMPOSCLOUD][RATE_LIMIT] ${label}: esgotou as ${maxRetries} tentativas, ainda recebendo 429.`);
      return result;
    }

    const retryAfterMs = parseRetryAfterMs(result);
    const backoffMs = retryAfterMs ?? baseDelay * attempt;

    console.log(
      `[CAMPOSCLOUD][RATE_LIMIT] ${label}: recebeu 429 (tentativa ${attempt}/${maxRetries}), aguardando ${backoffMs}ms antes de tentar de novo.`
    );

    await sleep(backoffMs);
  }

  return lastResult;
}

async function listCamposCloudApps(apiKey) {
  return await requestResult("GET", `${CAMPOSCLOUD_API_BASE}/v1/apps`, {
    token: apiKey,
    headers: {
      Accept: "application/json",
    },
    throwOnError: false,
  });
}

async function getCamposCloudApp(appId, apiKey) {
  const normalized = String(appId || "").trim();
  const safeAppId = encodeURIComponent(normalized);

  console.log("[CAMPOSCLOUD][CHECK][APP_ID]", normalized);

  // Antes: chamada direta via camposcloudRequest, sem retry. Um 429 aqui
  // já marcava o app como inválido na pré-validação ("Too many requests"),
  // mesmo quando o app existia e estava normal. Agora usa o mesmo
  // requestWithRateLimitRetry usado no restart/run, com backoff.
  return await requestWithRateLimitRetry(
    () =>
      requestResult("GET", `${CAMPOSCLOUD_API_BASE}/v1/apps/${safeAppId}`, {
        token: apiKey,
        headers: {
          Accept: "application/json",
        },
        throwOnError: false,
      }),
    { label: `check(${normalized})` }
  );
}

async function getCamposCloudAppStatus(appId, apiKey) {
  const normalized = String(appId || "").trim();
  const safeAppId = encodeURIComponent(normalized);
  const result = await requestResult("GET", `${CAMPOSCLOUD_API_BASE}/v1/apps/${safeAppId}`, {
    token: apiKey,
    headers: {
      Accept: "application/json",
    },
    throwOnError: false,
  });
  if (result.ok) result.body = extractStatus(result.body);
  return result;
}

async function deploySingleCamposCloudUpload(appId, uploadBuffer, uploadFilename, apiKey, existingConfigFiles = {}) {
  const normalized = String(appId || "").trim();
  let finalBuffer = uploadBuffer;
  try {
    finalBuffer = repackZipClean(uploadBuffer, existingConfigFiles);
    console.log(`[REPACK][APP_ID=${normalized}] ZIP reempacotado com sucesso. Tamanho: ${finalBuffer.length} bytes`);
  } catch (repackErr) {
    console.warn(`[REPACK][APP_ID=${normalized}] Falha no repack, usando ZIP original: ${repackErr.message}`);
    finalBuffer = uploadBuffer;
  }
  const zip = new AdmZip(finalBuffer);
  const entries = zip.getEntries().filter((entry) => !entry.isDirectory && entry.entryName);
  if (!entries.length) {
    return { ok: false, status: 400, body: { message: "O ZIP não contém arquivos para enviar." }, transport: "multipart-files" };
  }
  const uploaded = [];
  console.log(`[CAMPOSCLOUD][UPLOAD][APP_ID=${normalized}] Enviando ${entries.length} arquivo(s) pela API v1.`);
  for (const entry of entries) {
    const entryPath = entry.entryName.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!entryPath) continue;
    const directory = path.posix.dirname(entryPath);
    const fileName = path.posix.basename(entryPath);
    const result = await requestWithRateLimitRetry(async () => {
      try {
        const body = await uploadApplicationFile(normalized, {
          fileBuffer: entry.getData(),
          fileName,
          directory: directory === "." ? "" : `/${directory}`,
          token: apiKey,
        });
        return { ok: true, status: 200, body };
      } catch (error) {
        return {
          ok: false,
          status: Number(error?.status || 500),
          body: error?.body || { message: error?.message || String(error) },
          raw: error?.raw || "",
          headers: error?.headers || null,
        };
      }
    }, { label: `upload(${normalized}:${entryPath})` });
    if (!result?.ok) {
      return {
        ...result,
        transport: "multipart-files",
        route: `/v1/apps/${normalized}/upload`,
        uploaded,
        failedFile: entryPath,
      };
    }
    uploaded.push(entryPath);
  }
  return {
    ok: true,
    status: 200,
    body: { uploaded: uploaded.length, files: uploaded },
    transport: "multipart-files",
    route: `/v1/apps/${normalized}/upload`,
  };
}
async function updateCamposCloudAppStatus(appId, apiKey, status) {
  const normalized = String(appId || "").trim();
  const route = String(status || "").toLowerCase() === "restart"
    ? "restart"
    : (String(status || "").toLowerCase() === "stop" ? "stop" : "start");

  // A API v1 da CamposCloud usa uma rota POST própria para cada ação.
  return await requestResult("POST", `${CAMPOSCLOUD_API_BASE}/v1/apps/${encodeURIComponent(normalized)}/${route}`, {
    token: apiKey,
    headers: {
      Accept: "application/json",
    },
    throwOnError: false,
  });
}

async function restartOrStartCamposCloudApp(appId, apiKey) {
  const restartResult = await requestWithRateLimitRetry(
    () => updateCamposCloudAppStatus(appId, apiKey, "restart"),
    { label: `restart(${appId})` }
  );

  if (restartResult.ok) {
    return {
      ok: true,
      mode: "restart",
      result: restartResult,
    };
  }

  // Pequena pausa antes do fallback "run", pra não bater na API duas vezes
  // seguidas sem intervalo (isso é o que causava "RUN_FAILED: Too many requests").
  await sleep(BETWEEN_RESTART_ATTEMPTS_DELAY_MS);

  const startResult = await requestWithRateLimitRetry(
    () => updateCamposCloudAppStatus(appId, apiKey, "run"),
    { label: `run(${appId})` }
  );

  return {
    ok: startResult.ok,
    mode: "run",
    result: startResult,
    previous: restartResult,
  };
}

function getStatusText(result) {
  const body = result?.body ?? result?.data ?? result ?? {};
  const candidates = Array.isArray(body)
    ? [body[0]]
    : [
        body?.app,
        body?.application,
        body?.statusData,
        body?.data?.app,
        body?.data,
        body,
      ];

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    if (typeof candidate.online === "boolean") return candidate.online ? "running" : "stopped";

    const value =
      candidate.container ||
      candidate.state ||
      candidate.appStatus ||
      candidate.statusText ||
      (candidate.status && candidate.status !== "ok" ? candidate.status : "");

    if (value) return String(value).trim().toLowerCase();
  }

  return "";
}

function isStoppedStatus(statusText) {
  const normalized = String(statusText || "").trim().toLowerCase();
  return new Set([
    "stopped",
    "offline",
    "down",
    "exited",
    "terminated",
    "killed",
    "dead",
    "inactive",
  ]).has(normalized) || /^(stopped|offline|down|exited|terminated|killed|dead|inactive)\b/.test(normalized);
}

function collectResultText(value, depth = 0) {
  if (value == null || depth > 4) return [];
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectResultText(item, depth + 1));
  }
  if (typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => [key, ...collectResultText(item, depth + 1)]);
  }
  return [];
}

function responseSearchText(result) {
  return collectResultText(result).join(" ").trim().toLowerCase();
}

function isAlreadyStoppedResponse(result) {
  const message = responseSearchText(result);
  return /já está desligado|ja esta desligado|already stopped|already offline|not running|not started|app is stopped|application is stopped/.test(message);
}

function isProcessRunningUploadError(value) {
  const message = responseSearchText(value);
  return /já possui um processo de execução|ja possui um processo de execucao|already has a running process|process.*already running|process.*running|application.*running/.test(message);
}

async function waitForStoppedStatus(appId, apiKey, maxAttempts = STATUS_MAX_ATTEMPTS, delayMs = STATUS_DELAY_MS) {
  let lastStatus = null;

  for (let i = 0; i < maxAttempts; i++) {
    const statusResult = await getCamposCloudAppStatus(appId, apiKey);
    lastStatus = statusResult;
    const statusText = getStatusText(statusResult);

    if (statusResult.ok && isStoppedStatus(statusText)) {
      return {
        ok: true,
        stopped: true,
        statusResult,
      };
    }

    if (i < maxAttempts - 1) {
      await sleep(delayMs);
    }
  }

  return {
    ok: false,
    stopped: false,
    statusResult: lastStatus,
  };
}

function isRunningStatus(statusText) {
  const normalized = String(statusText || "").trim().toLowerCase();
  return new Set(["running", "online", "up", "started"]).has(normalized) ||
    /^(running|online|up|started)\b/.test(normalized);
}

async function waitForRunningStatus(appId, apiKey, maxAttempts = STATUS_MAX_ATTEMPTS, delayMs = STATUS_DELAY_MS) {
  let lastStatus = null;

  for (let i = 0; i < maxAttempts; i++) {
    const statusResult = await getCamposCloudAppStatus(appId, apiKey);
    lastStatus = statusResult;

    const statusText = getStatusText(statusResult);

    if (statusResult.ok && isRunningStatus(statusText)) {
      return {
        ok: true,
        running: true,
        statusResult,
      };
    }

    if (i < maxAttempts - 1) {
      await sleep(delayMs);
    }
  }

  return {
    ok: false,
    running: false,
    statusResult: lastStatus,
  };
}

async function resolveWorkingAppFromRecord(data, rowId, apiKey) {
  const candidates = buildCandidateAppIds(data, rowId);

  if (!candidates.length) {
    return {
      ok: false,
      appId: null,
      candidates: [],
      lastCheck: null,
    };
  }

  let lastCheck = null;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      const check = await getCamposCloudApp(candidate, apiKey);
      lastCheck = check;

      if (check.ok) {
        await saveResolvedAppId(candidate, check);

        return {
          ok: true,
          appId: candidate,
          candidates,
          check,
        };
      }
    } catch (err) {
      lastCheck = {
        ok: false,
        status: 0,
        body: { message: err.message || String(err) },
        raw: String(err),
      };
    }

    if (i < candidates.length - 1) {
      await sleep(BETWEEN_PRECHECK_DELAY_MS);
    }
  }

  return {
    ok: false,
    appId: null,
    candidates,
    lastCheck,
  };
}

async function resolveAppsFromInfoAppsByProduct(infoappsDb, produtoId, apiKey) {
  const produtoKey = normalizeId(produtoId);
  const rows = safeAll(infoappsDb);

  const resolved = [];
  const invalid = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const data = row?.data ?? row?.value ?? row ?? {};
    if (!isCamposCloudProvider(data)) continue;

    const idproduto = normalizeId(
      data.idproduto ??
        data.idProduto ??
        data.produto ??
        data.product ??
        data.productId
    );

    if (idproduto !== produtoKey) continue;

    const found = await resolveWorkingAppFromRecord(data, row?.ID, apiKey);

    if (found.ok && found.appId) {
      resolved.push({
        rowKey: row?.ID ? String(row.ID) : null,
        data,
        appId: found.appId,
        candidates: found.candidates || [found.appId],
        check: found.check,
      });
    } else {
      invalid.push({
        rowKey: row?.ID ? String(row.ID) : null,
        candidates: found.candidates || [],
        lastError: extractApiErrorMessage(found.lastCheck),
      });
    }

    if (i < rows.length - 1) {
      await sleep(BETWEEN_PRECHECK_DELAY_MS);
    }
  }

  return { resolved, invalid };
}

function extractAppIdFromCamposCloudRow(value) {
  const app = value?.app ?? value?.data?.app ?? value?.data ?? value ?? {};
  return normalizeId(
    app?._id ??
      app?.id ??
      app?.appId ??
      app?.appID ??
      app?.applicationId ??
      app?.applicationID ??
      app?.app_id ??
      value?._id ??
      value?.id ??
      value?.appId ??
      value?.appID ??
      value?.applicationId ??
      value?.applicationID ??
      value?.app_id
  );
}

async function resolveAllAppsFromInfoApps(infoappsDb, apiKey) {
  const rows = safeAll(infoappsDb);

  const resolved = [];
  const invalid = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const data = row?.data ?? row?.value ?? row ?? {};
    if (!isCamposCloudProvider(data)) continue;

    const found = await resolveWorkingAppFromRecord(data, row?.ID, apiKey);

    if (found.ok && found.appId) {
      resolved.push({
        rowKey: row?.ID ? String(row.ID) : null,
        data,
        appId: found.appId,
        candidates: found.candidates || [found.appId],
        check: found.check,
      });
    } else {
      invalid.push({
        rowKey: row?.ID ? String(row.ID) : null,
        candidates: found.candidates || [],
        lastError: extractApiErrorMessage(found.lastCheck),
      });
    }

    if (i < rows.length - 1) {
      await sleep(BETWEEN_PRECHECK_DELAY_MS);
    }
  }

  return { resolved, invalid };
}

function buildProgressEmbed({
  title = MESSAGES.progressEmbed.defaultTitle(emoji),
  modeLabel,
  total,
  success,
  failed,
  currentAppId = null,
  currentIndex = null,
}) {
  const pending = Math.max(total - success - failed, 0);

  const lines = [
    MESSAGES.progressEmbed.description,
    "",
    `**Filtro:** ${modeLabel}`,
    `**Total de aplicações:** ${total}`,
    `**Concluídas com sucesso:** ${success}`,
    `**Falhas:** ${failed}`,
    `**Pendentes:** ${pending}`,
  ];

  if (currentAppId) {
    lines.push(`**Aplicação atual:** \`${appIdSafe(currentAppId)}\``);
  }

  if (currentIndex != null && total > 0) {
    lines.push(`**Progresso:** ${currentIndex}/${total}`);
  }

  return new EmbedBuilder()
    .setColor("#5865F2")
    .setTitle(title)
    .setDescription(lines.join("\n"))
    .setFooter({ text: MESSAGES.progressEmbed.footer })
    .setTimestamp();
}

function buildFinalEmbed({ modeLabel, total, success, failed, errors }) {
  // BUG CORRIGIDO: antes "hasErrors" só considerava `failed` (apps que o
  // upload/restart falhou de verdade). Isso fazia o embed final mostrar
  // "✅ Atualização concluída com sucesso" mesmo quando `errors` tinha avisos
  // de PRESERVAÇÃO_DE_DADOS (ex: não deu pra confirmar que token/database
  // foram mantidos) — o aviso ficava só no .txt anexado, fácil de passar
  // batido. Agora qualquer entrada em `errors` (falha ou aviso) já marca o
  // resultado como "com alertas", pra garantir que o admin sempre note.
  const hasFailures = failed > 0;
  const hasWarnings = !hasFailures && errors.length > 0;
  const hasErrors = hasFailures || hasWarnings;

  const desc = [
    `**Filtro aplicado:** ${modeLabel}`,
    `**Total processado:** ${total}`,
    `**Atualizações concluídas:** ${success}`,
    `**Falhas encontradas:** ${failed}`,
    "",
  ];

  if (hasErrors) {
    desc.push(hasFailures ? MESSAGES.finalEmbed.failuresHeader : MESSAGES.finalEmbed.warningsHeader);
    // A lista completa de erros/avisos NUNCA entra aqui no embed — vai só no
    // arquivo .txt anexado (ver createErrorLogAttachment), que não tem o
    // limite de 4096 caracteres do Discord. Isso evita que a mensagem de
    // conclusão falhe silenciosamente em atualizações grandes com muitas
    // falhas.
    desc.push(MESSAGES.finalEmbed.detailsInFile(errors.length));
  } else {
    desc.push(MESSAGES.finalEmbed.allSuccess(emoji));
  }

  return new EmbedBuilder()
    .setColor(hasErrors ? "#FFAA00" : "#00C853")
    .setTitle(hasErrors ? MESSAGES.finalEmbed.titleWithErrors(emoji) : MESSAGES.finalEmbed.titleSuccess(emoji))
    .setDescription(desc.join("\n"))
    .setFooter({ text: MESSAGES.finalEmbed.footer })
    .setTimestamp();
}

function createErrorLogAttachment(errors) {
  const content = [
    "RELATORIO DE FALHAS - CAMPOSCLOUD",
    `Gerado em: ${new Date().toISOString()}`,
    "",
    ...errors.map((line, index) => `${index + 1}. ${line}`),
    "",
  ].join("\n");

  return new AttachmentBuilder(Buffer.from(content, "utf8"), {
    name: `falhas-camposcloud-${Date.now()}.txt`,
  });
}

async function safeReply(interaction, payload) {
  try {
    return await interaction.reply(payload);
  } catch {
    return null;
  }
}

async function safeEditReply(interaction, payload) {
  try {
    return await interaction.editReply(payload);
  } catch {
    // O token da interação do Discord só permite editReply/followUp por ~15
    // minutos. Passado isso, editReply falha pra sempre e o embed fica
    // "travado" visualmente mesmo com o processo continuando por trás.
    // Como fallback, manda (ou edita) a mensagem por DM pro usuário — assim
    // continua privado, sem precisar mencionar ninguém no canal.
    try {
      const { flags, ...rest } = payload || {};

      if (interaction.__fallbackMsg) {
        return await interaction.__fallbackMsg.edit(rest);
      }

      const dmChannel = await interaction.user?.createDM?.();
      if (dmChannel) {
        const msg = await dmChannel.send(rest);
        interaction.__fallbackMsg = msg;
        return msg;
      }
    } catch {
      return null;
    }
    return null;
  }
}

async function sendError(interaction, message) {
  try {
    // Cada call site ainda escreve "❌ ..." por legibilidade no código-fonte;
    // aqui a gente troca isso pelo emoji personalizado da aplicação de forma
    // centralizada, sem precisar editar cada chamada de sendError().
    const cleanMessage = String(message || "").replace(/^\s*❌\s*/, "");

    const embed = new EmbedBuilder()
      .setColor("#FF0000")
      .setTitle(MESSAGES.sendError.title(emoji))
      .setDescription(shortenText(`${emoji("wrong", "❌")} ${cleanMessage}`, 3800))
      .setFooter({ text: MESSAGES.sendError.footer })
      .setTimestamp();

    if (interaction.replied || interaction.deferred) {
      await interaction.editReply({ embeds: [embed] }).catch(async () => {
        await interaction.followUp({ embeds: [embed], flags: 64 }).catch(async () => {
          // Token expirado (>15min): followUp também usa o mesmo token e
          // falha. Último recurso: DM pro usuário (privado, sem menção).
          try {
            const dmChannel = await interaction.user?.createDM?.();
            if (dmChannel) {
              await dmChannel.send({ embeds: [embed] });
            }
          } catch {}
        });
      });
    } else {
      await interaction.reply({ embeds: [embed], flags: 64 }).catch(() => {});
    }
  } catch (e) {
    console.error("sendError falhou:", e);
  }
}

async function tryUploadWithCandidates({
  candidates,
  uploadBuffer,
  uploadFilename,
  apiKey,
}) {
  const usableCandidates = uniq((candidates || []).filter(isProbablyValidAppId));
  const attemptErrors = [];

  for (const candidate of usableCandidates) {
    let precheck;
    try {
      precheck = await getCamposCloudApp(candidate, apiKey);
    } catch (err) {
      attemptErrors.push(`${candidate}: PRECHECK_FAILED: ${err?.message || String(err)}`);
      continue;
    }

    if (!precheck.ok) {
      attemptErrors.push(`${candidate}: PRECHECK_FAILED: ${extractApiErrorMessage(precheck)}`);
      continue;
    }

    // Baixa os arquivos de config do bot já instalado para preservar token, guild_id, etc.
    let existingConfigFiles = {};
    let preserveWarning = null;
    // BUG CORRIGIDO: antes, se o download de proteção falhasse de verdade
    // (erro de rede, HTTP de erro mesmo após retries, ZIP vazio), o código só
    // registrava um "aviso" e SEGUIA em frente com o upload — o que
    // sobrescrevia token.json/database/ do bot com os arquivos "de fábrica"
    // do ZIP novo, apagando os dados reais do cliente (foi o que aconteceu
    // com o Bot Apostados FF). Agora, quando a falha é real (não apenas "app
    // novo sem dados ainda"), a atualização desse app específico é CANCELADA
    // — melhor pular uma atualização do que perder token/database do cliente.
    let hardFetchFailure = false;
    try {
      const fetched = await fetchExistingConfigFiles(candidate, apiKey);
      existingConfigFiles = fetched.files || {};
      if (!fetched.ok) {
        hardFetchFailure = true;
        preserveWarning = fetched.reason || "Falha desconhecida ao buscar dados existentes";
      } else if (fetched.reason) {
        // ok:true mas com aviso (ex: app novo, sem database/ ainda) — não é
        // motivo pra abortar, só pra avisar o admin.
        preserveWarning = fetched.reason;
      }
    } catch (err) {
      hardFetchFailure = true;
      preserveWarning = err?.message || String(err);
      console.log(`[UPLOAD][APP_ID=${candidate}] Falha ao buscar configs existentes (${preserveWarning}) — abortando atualização deste app para não perder dados.`);
    }

    if (hardFetchFailure) {
      attemptErrors.push(
        MESSAGES.upload.cancelledNoBackup(candidate, emoji, preserveWarning)
      );
      continue;
    }

    // Backup local de segurança: mesmo se o repack/upload der certo, guarda uma cópia
    // em disco de tudo que foi baixado do app antes de mexer nele. Se algo der errado
    // do lado da CamposCloud, ainda dá pra restaurar manualmente a partir daqui.
    if (Object.keys(existingConfigFiles).length) {
      try {
        const backupDir = path.resolve(
          "backups_vertra",
          `${new Date().toISOString().replace(/[:.]/g, "-")}_${candidate}`
        );
        for (const [relPath, buf] of Object.entries(existingConfigFiles)) {
          const destPath = path.join(backupDir, relPath);
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.writeFileSync(destPath, buf);
        }
        console.log(`[BACKUP][APP_ID=${candidate}] Backup local salvo em ${backupDir}`);
      } catch (backupErr) {
        console.log(`[BACKUP][APP_ID=${candidate}] Falha ao salvar backup local: ${backupErr?.message || backupErr}`);
      }
    }

    if (preserveWarning) {
      attemptErrors.push(`${candidate}: ${emoji("warn", "⚠️")} PRESERVAÇÃO_DE_DADOS: ${preserveWarning}`);
    }

    // A CamposCloud rejeita commit enquanto há processo de execução. A parada
    // precisa ser confirmada antes de enviar o ZIP; não fazemos mais upload
    // em modo "best effort" quando a API não confirmou o estado parado.
    console.log(`[UPLOAD][APP_ID=${candidate}] Verificando estado antes do upload...`);
    let stopFlow = { ok: false, statusResult: null, stopResult: null };

    try {
      const currentStatus = await requestWithRateLimitRetry(
        () => getCamposCloudAppStatus(candidate, apiKey),
        { label: `status-before-stop(${candidate})` }
      );
      const currentStatusText = getStatusText(currentStatus);

      if (currentStatus.ok && isStoppedStatus(currentStatusText)) {
        stopFlow = {
          ok: true,
          alreadyStopped: true,
          statusResult: currentStatus,
          stopResult: null,
        };
      } else {
        const stopResult = await requestWithRateLimitRetry(
          () => updateCamposCloudAppStatus(candidate, apiKey, "stop"),
          { label: `stop(${candidate})` }
        );
        const alreadyStopped = isAlreadyStoppedResponse(stopResult);
        stopFlow = {
          // A CamposCloud responde erro lógico quando o app já está desligado.
          // Esse estado é seguro para commit e deve ser tratado como sucesso.
          ok: stopResult.ok || alreadyStopped,
          alreadyStopped,
          statusResult: currentStatus,
          stopResult,
        };

        if (stopResult.ok || alreadyStopped) {
          // Mesmo no erro lógico "já desligado", a CamposCloud pode ainda estar
          // finalizando o processo internamente. Aguarde/pesquise o estado antes
          // do commit para não competir com o processo de encerramento.
          const stoppedStatus = await waitForStoppedStatus(candidate, apiKey);
          stopFlow = {
            ...stopFlow,
            ...stoppedStatus,
            // "já desligado" continua sendo um estado seguro mesmo se a rota de
            // status não retornar um formato reconhecível nesta conta.
            ok: stoppedStatus.ok || alreadyStopped,
            alreadyStopped,
            statusResult: stoppedStatus.statusResult || currentStatus,
          };
        }
      }
    } catch (err) {
      stopFlow = {
        ok: false,
        statusResult: null,
        stopResult: null,
        error: err,
      };
      console.log(`[UPLOAD][APP_ID=${candidate}] Erro/timeout ao parar app: ${err?.message || err}`);
    }

    if (!stopFlow.ok) {
      const stopError = extractApiErrorMessage(
        stopFlow.stopResult || stopFlow.statusResult || stopFlow.error
      );
      attemptErrors.push(`${candidate}: STOP_FAILED: ${stopError || "A CamposCloud não confirmou que o app parou"}`);
      console.log(`[UPLOAD][APP_ID=${candidate}] Upload cancelado porque o app não foi confirmado como parado.`);
      continue;
    }

    console.log(
      `[UPLOAD][APP_ID=${candidate}] App confirmado como parado${stopFlow.alreadyStopped ? " (já estava parado)" : ""}. Aguardando 2s antes do upload...`
    );
    await sleep(2000);

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const uploadResult = await deploySingleCamposCloudUpload(
          candidate,
          uploadBuffer,
          uploadFilename,
          apiKey,
          existingConfigFiles
        );

        await saveUploadStatus(candidate, uploadResult);

        if (!uploadResult.ok) {
          const apiError = String(extractApiErrorMessage(uploadResult) || "Erro desconhecido");

          if (isProcessRunningUploadError(uploadResult) && attempt < MAX_RETRIES) {
            console.log(
              `[UPLOAD][APP_ID=${candidate}] A CamposCloud ainda detectou processo ativo. Repetindo stop e aguardando antes da tentativa ${attempt + 1}...`
            );

            let canRetryAfterStop = false;
            try {
              const retryStop = await requestWithRateLimitRetry(
                () => updateCamposCloudAppStatus(candidate, apiKey, "stop"),
                { label: `retry-stop(${candidate})` }
              );
              const alreadyStopped = isAlreadyStoppedResponse(retryStop);

              if (retryStop.ok || alreadyStopped) {
                // A resposta "já desligado" não deve pular a janela de
                // encerramento: confirme/pesquise o estado e só então repita o
                // commit. Se o endpoint de status vier em formato desconhecido,
                // a própria resposta idempotente ainda permite a nova tentativa
                // após a pausa de estabilização.
                const stoppedStatus = await waitForStoppedStatus(candidate, apiKey);
                canRetryAfterStop = stoppedStatus.ok || alreadyStopped;
              }
            } catch (stopError) {
              console.log(
                `[UPLOAD][APP_ID=${candidate}] Falha no stop de recuperação: ${stopError?.message || stopError}`
              );
            }

            if (canRetryAfterStop) {
              await sleep(4000);
              continue;
            }
          }

          if (shouldRetryRequest(uploadResult) && attempt < MAX_RETRIES) {
            await sleep(RETRY_DELAY_MS);
            continue;
          }

          throw new Error(`UPLOAD_FAILED: ${apiError}`);
        }

        const restartFlow = await restartOrStartCamposCloudApp(candidate, apiKey);

        if (!restartFlow.ok) {
          const restartError = extractApiErrorMessage(restartFlow.result);
          throw new Error(`${restartFlow.mode.toUpperCase()}_FAILED: ${restartError}`);
        }

        const waitResult = await waitForRunningStatus(candidate, apiKey);

        if (!waitResult.ok) {
          const waitError = extractApiErrorMessage(waitResult.statusResult);
          throw new Error(`STATUS_NOT_RUNNING: ${waitError}`);
        }

        return {
          ok: true,
          appId: candidate,
          uploadResult,
          restartMode: restartFlow.mode,
          restartResult: restartFlow.result,
          statusResult: waitResult.statusResult,
          errors: attemptErrors,
        };
      } catch (err) {
        const message = err?.message || String(err);

        if (attempt >= MAX_RETRIES) {
          attemptErrors.push(`${candidate}: ${message}`);
        } else {
          await sleep(RETRY_DELAY_MS);
        }
      }
    }
  }

  return {
    ok: false,
    appId: null,
    uploadResult: null,
    restartResult: null,
    statusResult: null,
    errors: attemptErrors,
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("projects-upgeral")
    .setDescription(MESSAGES.slash.commandDescription)
    .addAttachmentOption((opt) =>
      opt
        .setName("arquivo")
        .setDescription(MESSAGES.slash.arquivoDescription)
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("app_id")
        .setDescription(MESSAGES.slash.appIdDescription)
        .setRequired(false)
        .setAutocomplete(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("produto")
        .setDescription(MESSAGES.slash.produtoDescription)
        .setRequired(false)
        .setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    try {
      if (!isAdminUser(interaction.user.id)) {
        return interaction.respond([{ name: MESSAGES.autocomplete.noPerms, value: "no-perms" }]);
      }

      const focused = interaction.options.getFocused() || "";
      const focusedData = interaction.options.getFocused(true);
      const focusedName = focusedData?.name;

      if (focusedName === "produto") {
        const q = String(focused).toLowerCase();
        const allProducts = safeAll(produto);

        const choices = allProducts
          .map((p) => {
            const nome = getProductLabel(p);
            const id = String(p.ID ?? p.id ?? nome);
            return {
              name: String(nome).slice(0, 100),
              value: id.slice(0, 100),
            };
          })
          .filter(
            (c) =>
              c.name.toLowerCase().includes(q) ||
              c.value.toLowerCase().includes(q)
          )
          .slice(0, 25);

        return interaction.respond(
          choices.length ? choices : [{ name: MESSAGES.autocomplete.noProduct, value: "none" }]
        );
      }

      if (focusedName === "app_id") {
        const raw = String(focused);
        const parts = raw.split(",");
        const lastPart = (parts[parts.length - 1] || "").trim().toLowerCase();
        const prefix = parts.slice(0, -1).map((x) => x.trim()).filter(Boolean);

        const ids = extractSearchableAppIdsFromInfoApps(infoapps).filter(isProbablyValidAppId);
        const used = new Set(prefix.map((x) => x.toLowerCase()));

        const choices = ids
          .filter((id) => !used.has(String(id).toLowerCase()))
          .filter((id) => String(id).toLowerCase().includes(lastPart))
          .slice(0, 25)
          .map((id) => {
            const finalValue = [...prefix, id].join(",");
            return {
              name: `App ID: ${id}`.slice(0, 100),
              value: finalValue.slice(0, 100),
            };
          });

        return interaction.respond(
          choices.length
            ? choices
            : [{ name: MESSAGES.autocomplete.noApp, value: raw.slice(0, 100) || "none" }]
        );
      }

      return interaction.respond([{ name: MESSAGES.autocomplete.noOption, value: "none" }]);
    } catch (err) {
      console.error("Autocomplete failed:", err);
      return interaction.respond([{ name: MESSAGES.autocomplete.error, value: "err" }]);
    }
  },

  async execute(interaction) {
    try {
      if (!isAdminUser(interaction.user.id)) {
        return sendError(interaction, MESSAGES.errors.noPermission);
      }

      const camposcloudCloudApiKey = getCamposCloudApiKey();
      if (!camposcloudCloudApiKey) {
        return sendError(interaction, MESSAGES.errors.noApiKey);
      }

      const arquivo = interaction.options.getAttachment("arquivo");
      const appIdOption = interaction.options.getString("app_id");
      const produtoOption = interaction.options.getString("produto");

      if (!arquivo) {
        return sendError(interaction, MESSAGES.errors.noFile);
      }

      if (!isZipAttachment(arquivo)) {
        return sendError(interaction, MESSAGES.errors.notZip);
      }

      if (appIdOption && produtoOption) {
        return sendError(interaction, MESSAGES.errors.onlyOneFilter);
      }

      await safeReply(interaction, {
        embeds: [
          new EmbedBuilder()
            .setColor("#5865F2")
            .setTitle(MESSAGES.preparing.title(emoji))
            .setDescription(MESSAGES.preparing.description)
            .setFooter({ text: MESSAGES.preparing.footer })
            .setTimestamp(),
        ],
        flags: 64,
      });

      let uploadBuffer;
      try {
        uploadBuffer = await downloadAttachmentBuffer(arquivo.url);
      } catch (err) {
        return sendError(
          interaction,
          MESSAGES.errors.downloadFailed(err.message || err)
        );
      }

      if (!uploadBuffer || !Buffer.isBuffer(uploadBuffer) || !uploadBuffer.length) {
        return sendError(interaction, MESSAGES.errors.emptyFile);
      }

      const uploadFilename = sanitizeFilename(
        arquivo.name || `update_${Date.now()}.zip`
      );

      let finalApps = [];
      let modeLabel = "todos (InfoApps / CamposCloud)";
      let invalidPrecheck = [];

      if (appIdOption) {
        const ids = parseCommaSeparatedAppIds(appIdOption);
        modeLabel = "app_id manual";

        if (!ids.length) {
          return sendError(interaction, MESSAGES.errors.noValidAppId);
        }

        if (ids.length > MAX_MULTI_APP_IDS) {
          return sendError(
            interaction,
            MESSAGES.errors.tooManyAppIds(ids.length, MAX_MULTI_APP_IDS)
          );
        }

        const invalidIds = ids.filter((id) => !isProbablyValidAppId(id));
        if (invalidIds.length) {
          return sendError(
            interaction,
            MESSAGES.errors.invalidAppIds(
              invalidIds
                .slice(0, 10)
                .map((x) => `• ${x}`)
                .join("\n")
            )
          );
        }

        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          try {
            const check = await getCamposCloudApp(id, camposcloudCloudApiKey);

            if (check.ok) {
              finalApps.push({
                rowKey: null,
                data: null,
                appId: id,
                candidates: [id],
                check,
              });
            } else {
              invalidPrecheck.push(`${id}: ${extractApiErrorMessage(check)}`);
            }
          } catch (err) {
            invalidPrecheck.push(`${id}: ${err?.message || String(err)}`);
          }

          if (i < ids.length - 1) {
            await sleep(BETWEEN_PRECHECK_DELAY_MS);
          }
        }

        if (!finalApps.length) {
          return sendError(
            interaction,
            MESSAGES.errors.noAppIdValidated(invalidPrecheck.join("\n"))
          );
        }
      } else if (produtoOption) {
        modeLabel = `produto (${produtoOption})`;

        const resolved = await resolveAppsFromInfoAppsByProduct(infoapps, produtoOption, camposcloudCloudApiKey);
        finalApps = resolved.resolved;
        invalidPrecheck = resolved.invalid.map(
          (x) =>
            `${x.rowKey || "sem-chave"} => ${
              x.candidates.length ? x.candidates.join(", ") : "sem candidatos"
            } | ${x.lastError || "sem detalhe"}`
        );

        if (!finalApps.length) {
          return sendError(
            interaction,
            MESSAGES.errors.noProductAppValidated(invalidPrecheck.join("\n"))
          );
        }
      } else {
        const resolved = await resolveAllAppsFromInfoApps(infoapps, camposcloudCloudApiKey);
        finalApps = resolved.resolved;
        invalidPrecheck = resolved.invalid.map(
          (x) =>
            `${x.rowKey || "sem-chave"} => ${
              x.candidates.length ? x.candidates.join(", ") : "sem candidatos"
            } | ${x.lastError || "sem detalhe"}`
        );

        // O banco local pode estar vazio após a migração, mesmo quando existem
        // aplicações na conta da CamposCloud. Nesse caso, usa a listagem oficial
        // como fonte dos IDs e permite que o deploy prossiga.
        if (!finalApps.length) {
          const remoteResult = await listCamposCloudApps(camposcloudCloudApiKey);
          const remotePayload = remoteResult?.body ?? remoteResult;
          const remoteRows = Array.isArray(remotePayload)
            ? remotePayload
            : extractApps(remotePayload);

          finalApps = uniq(
            (Array.isArray(remoteRows) ? remoteRows : [remoteRows])
              .map(extractAppIdFromCamposCloudRow)
              .filter(isProbablyValidAppId)
          ).map((appId) => ({
            rowKey: null,
            data: null,
            appId,
            candidates: [appId],
            check: { ok: true, status: 200, body: { id: appId } },
          }));
          invalidPrecheck = [];
        }

        if (!finalApps.length) {
          return sendError(interaction, MESSAGES.errors.noAppFoundAtAll);
        }
      }

      finalApps = uniq(finalApps.map((x) => (x.candidates || [x.appId]).join("|"))).map((key) => {
        return finalApps.find((x) => (x.candidates || [x.appId]).join("|") === key);
      });

      // Processo pode passar de 15 apps/15min facilmente (upload + restart +
      // validação de status por app, com retries). O messenger detecta
      // quando o token da interação está perto de expirar e abre uma
      // mensagem nova no canal pra continuar o progresso, quantas vezes for
      // preciso, até o processo terminar.
      const messenger = createProgressMessenger(interaction);

      await messenger.send({
        embeds: [
          buildProgressEmbed({
            title: `${emoji("rocket", "🚀")} Atualizações iniciadas`,
            modeLabel,
            total: finalApps.length,
            success: 0,
            failed: 0,
          }),
        ],
      });

      let successCount = 0;
      let failedCount = 0;
      let processedCount = 0;
      const errors = [];

      // Fila serializada de atualizações de progresso: com vários apps
      // rodando em paralelo, várias conclusões podem chegar quase juntas.
      // Sem isso, chamadas concorrentes a messenger.send() (que faz
      // editReply/edit no Discord) podiam se sobrepor ou aparecer fora de
      // ordem. Aqui cada envio espera o anterior terminar antes de disparar
      // o próximo.
      let progressQueue = Promise.resolve();
      function queueProgressUpdate(currentLabel) {
        progressQueue = progressQueue
          .then(() =>
            messenger.send({
              embeds: [
                buildProgressEmbed({
                  modeLabel,
                  total: finalApps.length,
                  success: successCount,
                  failed: failedCount,
                  currentAppId: currentLabel,
                  currentIndex: processedCount,
                }),
              ],
            })
          )
          .catch((err) =>
            console.error("[PROGRESS] Falha ao atualizar mensagem de progresso:", err)
          );
        return progressQueue;
      }

      // Processa vários apps em PARALELO (pool de concorrência) em vez de um
      // por vez. Cada app, individualmente, continua respeitando todos os
      // deleys/retries de rate-limit já existentes dentro de
      // tryUploadWithCandidates (precheck, backup, upload com retry, restart
      // com fallback, waitForRunningStatus) — nada disso mudou. A única coisa
      // que muda é que o comando não fica mais parado esperando um app
      // terminar do início ao fim (que sozinho já pode levar dezenas de
      // segundos por causa do waitForRunningStatus) antes de sequer começar o
      // próximo.
      //
      // CORRIGIDO: ficou em 2 por engano (sobra de um teste anterior) e não
      // foi revertido junto com a reintrodução do BETWEEN_APPS_DELAY_MS. Com
      // 2 workers rodando ao mesmo tempo, a CamposCloud passou a devolver
      // "Error 502: Bad gateway — origin is overloaded" em massa (a própria
      // API deles sobrecarregando, não é nem rate limit comum). Voltando pra
      // 1 = totalmente sequencial, um app de cada vez, com o
      // BETWEEN_APPS_DELAY_MS entre eles.
      const APP_CONCURRENCY = 1;

      async function processApp(current) {
        const currentCandidates = uniq(
          (current.candidates || [current.appId]).filter(isProbablyValidAppId)
        );
        const currentLabel = currentCandidates[0] || current.appId;

        const uploadAttempt = await tryUploadWithCandidates({
          candidates: currentCandidates,
          uploadBuffer,
          uploadFilename,
          apiKey: camposcloudCloudApiKey,
        });

        processedCount++;

        if (uploadAttempt.ok) {
          successCount++;
          // Mesmo com sucesso, pode ter havido aviso de preservação de dados
          // (ex: não foi possível confirmar que database/databases foi mantido).
          if (uploadAttempt.errors?.length) {
            errors.push(...uploadAttempt.errors);
          }
        } else {
          failedCount++;
          errors.push(
            ...(
              uploadAttempt.errors?.length
                ? uploadAttempt.errors
                : [`${currentLabel}: Falha sem detalhe no upload/restart/status.`]
            )
          );
        }

        queueProgressUpdate(currentLabel);
      }

      let nextIndex = 0;
      async function worker(startOffsetMs) {
        // Pequeno espaçamento no INÍCIO de cada worker, só pra não disparar
        // todas as primeiras chamadas (precheck de vários apps) exatamente
        // no mesmo instante — suaviza a rajada inicial contra a CamposCloud.
        if (startOffsetMs) await sleep(startOffsetMs);

        let isFirstForThisWorker = true;
        while (nextIndex < finalApps.length) {
          const idx = nextIndex++;

          if (!isFirstForThisWorker) {
            // Pausa entre um app e o próximo PROCESSADO POR ESTE WORKER —
            // é o que evita o rate limit acumulado da CamposCloud em
            // atualizações em lote (ver comentário de BETWEEN_APPS_DELAY_MS
            // no topo do arquivo).
            await sleep(BETWEEN_APPS_DELAY_MS);
          }
          isFirstForThisWorker = false;

          await processApp(finalApps[idx]);
        }
      }

      const workerCount = Math.min(APP_CONCURRENCY, finalApps.length);
      await Promise.all(
        Array.from({ length: workerCount }, (_, i) => worker(i * 400))
      );

      // Garante que a última atualização de progresso (com os contadores
      // finais corretos) já foi enviada antes de montar o embed final.
      await progressQueue;

      if (invalidPrecheck.length) {
        errors.unshift(
          `Pré-validação ignorou ${invalidPrecheck.length} registro(s): ${invalidPrecheck
            .slice(0, 5)
            .join(" | ")}${invalidPrecheck.length > 5 ? " ..." : ""}`
        );
      }

      const finalEmbed = buildFinalEmbed({
        modeLabel,
        total: finalApps.length,
        success: successCount,
        failed: failedCount,
        errors,
      });

      if (errors.length > 0) {
        const txt = createErrorLogAttachment(errors);
        await messenger.send({
          embeds: [finalEmbed],
          files: [txt],
        });
      } else {
        await messenger.send({
          embeds: [finalEmbed],
        });
      }
    } catch (err) {
      console.error("Erro inesperado no projects-upgeral:", err);
      return sendError(interaction, MESSAGES.errors.unexpected(err.message || err));
    }
  },
};
