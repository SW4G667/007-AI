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
  const host = String(slot?.sftpHost || "").trim();
  const port = normalizePort(slot?.sftpPort);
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

async function withClient(slot, runner, operationTimeoutMs = 600000) {
  const SftpClient = getClientCtor();
  if (!SftpClient) {
    const e = new Error("Módulo ssh2-sftp-client não instalado no Manager.");
    e.code = "SFTP_MODULE_MISSING";
    throw e;
  }
  const a = authFor(slot);
  if (!a.host || !a.username || (!a.password && !a.privateKey)) {
    const e = new Error("SFTP sem autenticação: informe username e password ou private key nas variáveis ENZONIC_*_SFTP_*.");
    e.code = "SFTP_AUTH_MISSING";
    throw e;
  }

  const client = new SftpClient(`valtrex-${slot?.provider || "host"}-${slot?.slot || 0}`);
  const readyTimeout = Math.max(2500, Number(process.env.ENZONIC_SFTP_CONNECT_TIMEOUT_MS || 4500));
  try {
    await client.connect({
      host: a.host,
      port: a.port,
      username: a.username,
      ...(a.password ? { password: a.password } : {}),
      ...(a.privateKey ? { privateKey: a.privateKey } : {}),
      readyTimeout,
      keepaliveInterval: 2500,
      keepaliveCountMax: 2,
    });
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(() => runner(client)), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error("Timeout de operação SFTP."), { code: "SFTP_OPERATION_TIMEOUT" })), operationTimeoutMs);
        timer.unref?.();
      })]);
    } finally { clearTimeout(timer); }
  } finally {
    try { await client.end(); } catch (_) {}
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
    await ensureRemote(remoteRoot);
    async function walk(local, remote) {
      const entries = fs.readdirSync(local, { withFileTypes: true });
      for (const entry of entries) {
        const lp = path.join(local, entry.name);
        const rp = `${remote}/${entry.name}`.replace(/\/+/g, "/");
        if (entry.isDirectory()) { await ensureRemote(rp); await walk(lp, rp); }
        else if (entry.isFile()) await client.fastPut(lp, rp, { concurrency: 4, chunkSize: 32768 });
      }
    }
    await walk(root, remoteRoot);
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
  removeStrict,
  remove,
};
