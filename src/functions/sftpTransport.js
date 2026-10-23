"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { setTimeout, clearTimeout } = require("timers");

let SftpClientCtor = null;
let moduleChecked = false;

function getClientCtor() {
  if (moduleChecked) return SftpClientCtor;
  moduleChecked = true;
  try {
    // Dependência opcional. O Manager continua funcionando pela API do painel
    // caso o host não a tenha instalado ainda.
    SftpClientCtor = require("ssh2-sftp-client");
  } catch (_) {
    SftpClientCtor = null;
  }
  return SftpClientCtor;
}

function normalizePort(value) {
  const n = Number(value || 2022);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : 2022;
}

function authFor(slot) {
  let host = String(slot?.sftpHost || "").trim();
  let port = normalizePort(slot?.sftpPort);
  // Hosting panels often show a complete sftp:// URL. ssh2 expects a plain
  // hostname, so accepting the copied URL verbatim caused DNS failures.
  if (/^sftp:\/\//i.test(host)) {
    let parsed;
    try { parsed = new URL(host); } catch { /* reported below */ }
    if (!parsed || parsed.protocol !== "sftp:" || !parsed.hostname || parsed.username || parsed.password ||
        (parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) {
      throw Object.assign(new Error("Endereço SFTP inválido."), { code: "SFTP_HOST_INVALID" });
    }
    if (!slot?.sftpPort && parsed.port) port = normalizePort(parsed.port);
    host = parsed.hostname;
  }
  const username = String(slot?.sftpUsername || "").trim();
  const password = String(slot?.sftpPassword || "");
  const privateKeyPath = String(slot?.sftpPrivateKeyPath || "").trim();
  let privateKey = "";
  if (privateKeyPath) {
    try {
      const resolved = path.isAbsolute(privateKeyPath)
        ? privateKeyPath
        : path.resolve(__dirname, "../..", privateKeyPath);
      privateKey = fs.readFileSync(resolved, "utf8");
    } catch (error) {
      const e = new Error(`Não foi possível ler a chave privada SFTP: ${error.message}`);
      e.code = "SFTP_PRIVATE_KEY_READ_FAILED";
      throw e;
    }
  }
  return { host, port, username, password, privateKey };
}

function isConfigured(slot) {
  try {
    const a = authFor(slot);
    return !!(a.host && a.username && (a.password || a.privateKey));
  } catch {
    return false;
  }
}

function dependencyAvailable() {
  return !!getClientCtor();
}

function forceClose(client) {
  // ssh2-sftp-client encapsula um cliente ssh2. Caso a promessa de close
  // trave após uma conexão interrompida, encerre também o socket subjacente.
  try { client.client?.end?.(); } catch (_) {}
  try { client.client?.destroy?.(); } catch (_) {}
}

async function closeClient(client) {
  let timer;
  let timedOut = false;
  try {
    await Promise.race([
      Promise.resolve().then(() => client.end()).catch(() => {}),
      new Promise(resolve => {
        timer = setTimeout(() => { timedOut = true; resolve(); }, 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (timedOut) forceClose(client);
  }
}

async function withClient(slot, runner, operationTimeoutMs = 600000) {
  const SftpClient = getClientCtor();
  if (!SftpClient) {
    const e = new Error("Módulo ssh2-sftp-client não instalado no Manager.");
    e.code = "SFTP_MODULE_MISSING";
    throw e;
  }
  const a = authFor(slot);
  if (!a.host || !a.username || (!a.password && !a.privateKey)) {
    const e = new Error("SFTP sem autenticação: informe username e password ou private key nas variáveis de SFTP do provedor.");
    e.code = "SFTP_AUTH_MISSING";
    throw e;
  }

  const client = new SftpClient(`valtrex-${slot?.provider || "host"}-${slot?.slot || 0}`);
  const prefix = String(slot?.provider || "enzonic").toUpperCase();
  const configuredReady = Number(process.env[`${prefix}_SFTP_CONNECT_TIMEOUT_MS`] || process.env.ENZONIC_SFTP_CONNECT_TIMEOUT_MS || 4500);
  const readyTimeout = Number.isFinite(configuredReady) ? Math.max(2500, configuredReady) : 4500;
  let connectTimer;
  let connectTimedOut = false;
  try {
    const connectPromise = Promise.resolve().then(() => client.connect({
      host: a.host,
      port: a.port,
      username: a.username,
      ...(a.password ? { password: a.password } : {}),
      ...(a.privateKey ? { privateKey: a.privateKey } : {}),
      readyTimeout,
      keepaliveInterval: 2500,
      keepaliveCountMax: 2,
    }));
    // readyTimeout do ssh2 cobre a negociação SSH, mas nem sempre uma
    // resolução DNS/TCP pendente. A tentativa inteira tem prazo próprio.
    connectPromise.then(() => {
      if (connectTimedOut) void closeClient(client);
    }, () => {});
    await Promise.race([connectPromise, new Promise((_, reject) => {
      connectTimer = setTimeout(() => {
        connectTimedOut = true;
        forceClose(client);
        reject(Object.assign(new Error("Timeout ao conectar por SFTP."), { code: "SFTP_CONNECT_TIMEOUT" }));
      }, readyTimeout + 2500);
    })]);
    clearTimeout(connectTimer);
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(() => runner(client)), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error("Timeout de operação SFTP."), { code: "SFTP_OPERATION_TIMEOUT" })), operationTimeoutMs);
        timer.unref?.();
      })]);
    } finally { clearTimeout(timer); }
  } finally {
    clearTimeout(connectTimer);
    await closeClient(client);
  }
}

async function upload(slot, localPath, remotePath) {
  const remote = String(remotePath || "").replace(/\\/g, "/");
  if (!remote.startsWith("/")) throw new Error("Caminho SFTP remoto deve começar com /.");
  return await withClient(slot, async (client) => {
    await client.fastPut(localPath, remote, { concurrency: 8, chunkSize: 32768 });
    return true;
  });
}

async function readText(slot, remotePath) {
  return await withClient(slot, async (client) => {
    const data = await client.get(remotePath);
    return Buffer.isBuffer(data) ? data.toString("utf8") : String(data || "");
  }, 20000);
}

async function writeText(slot, remotePath, content) {
  return await withClient(slot, async (client) => {
    await client.put(Buffer.from(String(content ?? ""), "utf8"), remotePath);
    return true;
  });
}

async function writeBuffer(slot, remotePath, content) {
  return await withClient(slot, async (client) => {
    await client.put(Buffer.from(content), remotePath);
    return true;
  });
}

async function writeFiles(slot, files) {
  return await withClient(slot, async (client) => {
    const directories = new Set();
    for (const item of files) {
      const remotePath = String(item.path || "").replace(/\\/g, "/");
      if (!remotePath.startsWith("/") || remotePath.split("/").some((part) => part === ".." || part === ".") || remotePath.includes("\0")) throw new Error("Caminho SFTP inválido.");
      const parts = remotePath.slice(1).split("/");
      parts.pop();
      let directory = "";
      for (const part of parts) {
        directory += `/${part}`;
        directories.add(directory);
      }
    }
    for (const directory of directories) {
      if (await client.exists(directory) === "l") throw new Error("Diretório SFTP contém link simbólico; operação recusada.");
      try { await client.mkdir(directory, true); }
      catch (error) { if (!(await client.exists(directory).catch(() => false))) throw error; }
    }
    for (const item of files) {
      await client.put(Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data ?? ""), "utf8"), item.path);
    }
    return files.length;
  });
}

async function syncFiles(slot, files, markerPath, digest) {
  if (!/^\/[a-zA-Z0-9_./-]+$/.test(markerPath) || markerPath.split("/").includes("..")) throw new Error("Marcador SFTP inválido.");
  return await withClient(slot, async (client) => {
    const critical = files.filter((entry) => /\/(?:bot\.py|index\.js|modules\/cloud\/valtrex_cloud\.py|Functions\/ValtrexCloud\.js|products\/product\/(?:send|storefront)\.py|functions\/(?:perms|bot_identity|server_identity)\.py|core\/(?:create_bot|server_protection)\.py)$/.test(String(entry.path)));
    async function criticalFilesMatch() {
      for (const item of critical) {
        const actual = await client.get(item.path);
        const expected = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data ?? ""), "utf8");
        if (!Buffer.isBuffer(actual) || !actual.equals(expected)) return false;
      }
      return true;
    }
    try {
      const current = await client.get(markerPath);
      if (String(Buffer.isBuffer(current) ? current.toString("utf8") : current).trim() === digest) {
        const sentinel = files.find((item) => String(item.path).endsWith("/raioverde.png")) || files.at(-1);
        const entrypoint = files.find((item) => /\/(?:bot\.py|index\.js)$/.test(String(item.path)));
        if ((!sentinel || await client.exists(sentinel.path)) && (!entrypoint || await client.exists(entrypoint.path)) && await criticalFilesMatch()) return 0;
      }
    } catch (_) { /* primeira instalação */ }
    const directories = new Set();
    for (const item of [...files, { path: markerPath }]) {
      const remotePath = String(item.path || "").replace(/\\/g, "/");
      if (!remotePath.startsWith("/") || remotePath.split("/").some((part) => part === ".." || part === ".") || remotePath.includes("\0")) throw new Error("Caminho SFTP inválido.");
      const parts = remotePath.slice(1).split("/");
      parts.pop();
      let directory = "";
      for (const part of parts) {
        directory += `/${part}`;
        directories.add(directory);
      }
    }
    for (const directory of directories) {
      if (await client.exists(directory) === "l") throw new Error("Diretório SFTP contém link simbólico; operação recusada.");
      try { await client.mkdir(directory, true); }
      catch (error) { if (!(await client.exists(directory).catch(() => false))) throw error; }
    }
    const root = path.posix.dirname(markerPath);
    if (typeof client.posixRename !== "function") throw new Error("SFTP sem substituição atômica; código anterior preservado.");
    const stage = `${root}/.valtrex-stage-${randomUUID()}`;
    try {
      const staged = [];
      for (const item of files) {
        if (!String(item.path).startsWith(root + "/")) throw new Error("Arquivo fora da aplicação na sincronização SFTP.");
        const temp = `${stage}/${String(item.path).slice(root.length+1)}`;
        await client.mkdir(path.posix.dirname(temp), true);
        const expected = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data ?? ""), "utf8");
        await client.put(expected, temp);
        const actual = await client.get(temp);
        if (!Buffer.isBuffer(actual) || !actual.equals(expected)) throw new Error("SFTP não confirmou o arquivo temporário; código ativo preservado.");
        staged.push({ ...item, temp });
      }
      staged.sort((a,b) => Number(/\/(?:bot\.py|index\.js)$/.test(a.path))-Number(/\/(?:bot\.py|index\.js)$/.test(b.path)));
      for (const item of staged) await client.posixRename(item.temp, item.path);
      if (!(await criticalFilesMatch())) throw new Error("SFTP não confirmou o conteúdo do código enviado.");
      await client.put(Buffer.from(digest, "utf8"), `${stage}/marker`);
      await client.posixRename(`${stage}/marker`, markerPath);
    } finally {
      await client.rmdir(stage, true).catch(() => {});
    }
    return files.length;
  });
}

async function exists(slot, remotePath) {
  return await withClient(slot, async (client) => {
    return !!(await client.exists(remotePath));
  });
}

async function list(slot, remotePath) {
  return await withClient(slot, async (client) => client.list(remotePath), 20000);
}

async function removePath(slot, remotePath) {
  const normalized = String(remotePath || "").replace(/\\/g, "/");
  if (!normalized.startsWith("/") || normalized === "/" || normalized.split("/").some((part) => part === "." || part === "..")) {
    throw new Error("Caminho SFTP inválido para exclusão.");
  }
  return await withClient(slot, async (client) => {
    const kind = await client.exists(normalized);
    if (!kind) return false;
    if (kind === "d") await client.rmdir(normalized, true);
    else await client.delete(normalized);
    return true;
  }, 30000);
}

async function removeStrict(slot, remotePath) {
  return await withClient(slot, async (client) => {
    await client.delete(remotePath);
    return true;
  });
}

async function remove(slot, remotePath) {
  return await withClient(slot, async (client) => {
    try { await client.delete(remotePath); } catch (_) {}
    return true;
  });
}

async function uploadDirectory(slot, localDir, remoteDir) {
  const root = path.resolve(String(localDir || ""));
  const remoteRoot = String(remoteDir || "").replace(/\\/g, "/").replace(/\/$/, "");
  if (!remoteRoot.startsWith("/")) throw new Error("Diretório SFTP remoto deve começar com /.");
  return await withClient(slot, async (client) => {
    async function ensureRemote(dir) {
      try { await client.mkdir(dir, true); } catch (e) {
        const exists = await client.exists(dir).catch(() => false);
        if (!exists) throw e;
      }
    }
    const directories = [remoteRoot], files = [];
    function walk(local, remote) {
      for (const entry of fs.readdirSync(local, { withFileTypes: true })) {
        const lp = path.join(local, entry.name);
        const rp = `${remote}/${entry.name}`.replace(/\/+/g, "/");
        if (entry.isDirectory()) { directories.push(rp); walk(lp, rp); }
        else if (entry.isFile()) files.push([lp, rp]);
        else throw new Error("Pacote SFTP contém tipo de arquivo não permitido.");
      }
    }
    walk(root, remoteRoot);
    for (const directory of directories) await ensureRemote(directory);
    // Uma conexão SFTP aceita transferências independentes em paralelo. O
    // limite pequeno reduz a latência de centenas de arquivos sem saturar o nó.
    const workers = Math.min(files.length, Math.max(1, Math.min(6, Number(process.env.VALTREX_SFTP_UPLOAD_WORKERS) || 4)));
    let next = 0, failure = null;
    await Promise.all(Array.from({ length: workers }, async () => {
      while (!failure && next < files.length) {
        const [local, remote] = files[next++];
        try { await client.fastPut(local, remote, { concurrency: 4, chunkSize: 32768 }); }
        catch (error) { failure = error; }
      }
    }));
    if (failure) throw failure;
    return true;
  });
}

module.exports = {
  async clearPipCache(slot) {
    return withClient(slot, async client => {
      const target = "/.cache/pip", kind = await client.exists(target);
      if (kind === "d") await client.rmdir(target, true);
      else if (kind) await client.delete(target);
      return Boolean(kind);
    }, 30000);
  },
  dependencyAvailable,
  isConfigured,
  upload,
  uploadDirectory,
  readText,
  writeText,
  writeBuffer,
  writeFiles,
  syncFiles,
  exists,
  list,
  removePath,
  removeStrict,
  remove,
};
