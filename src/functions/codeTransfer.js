"use strict";
const { gzipSync } = require("zlib");
const { createHash } = require("crypto");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function allowed(name) {
  if (!name || name.startsWith("/") || name.includes("\\") || name.includes("\0") || name.split("/").some(p => !p || p === "." || p === "..")) return false;
  if (/^Functions\/assets\/(?:cash|moneybag|valtrex_plus|cloud|gift|shield|paint|textc|embed)\.png$/.test(name)) return true;
  if (name.startsWith("database/")) return /^database\/emojis\/assets\/[A-Za-z0-9_#-]+\.(?:png|gif)$/i.test(name);
  if (name.startsWith("databases/") || name.split("/").some(p => /^(?:node_modules|\.deps|uploads|backups|config\.json|\.env)$/i.test(p))) return false;
  return /\.(?:js|cjs|mjs|py)$/.test(name) || ["requirements.txt", "package.json", "package-lock.json", ".valtrex-canonical.json"].includes(name);
}

function build(files, language) {
  const seen = new Set();
  const entries = files.map(item => {
    if (!allowed(item.name) || seen.has(item.name)) throw new Error(`Arquivo de código não permitido: ${item.name}`);
    seen.add(item.name);
    const data = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data));
    return { name: item.name, data: data.toString("base64"), sha: hash(data) };
  });
  const packed = gzipSync(Buffer.from(JSON.stringify(entries))), digest = hash(packed), text = packed.toString("base64");
  const parts = [];
  for (let i=0;i<text.length;i+=262144) parts.push({ name: `.valtrex-transfer-${digest.slice(0,20)}-${parts.length}.b64`, content: text.slice(i,i+262144) });
  const marker = `VALTREX_CODE_OK:${digest}`;
  const names = parts.map(p => p.name);
  let source;
  if (language === "python") {
    source = [
      "import pathlib,json,base64,gzip,hashlib,tempfile,shutil,os",
      `parts=${JSON.stringify(names)}`, `digest=${JSON.stringify(digest)}`,
      "root=pathlib.Path.cwd().resolve();stage=None",
      "try:",
      " packed=base64.b64decode(''.join(pathlib.Path(n).read_text() for n in parts),validate=True)",
      " if hashlib.sha256(packed).hexdigest()!=digest: raise ValueError('Transferência corrompida')",
      " entries=json.loads(gzip.decompress(packed));stage=pathlib.Path(tempfile.mkdtemp(prefix='.valtrex-code-',dir=root))",
      " for item in entries:",
      "  name=item['name'];target=root/name",
      "  if name.startswith('/') or any(p in ('','.','..') for p in name.split('/')) or not target.resolve().is_relative_to(root): raise ValueError('Caminho inseguro')",
      "  data=base64.b64decode(item['data'],validate=True)",
      "  if hashlib.sha256(data).hexdigest()!=item['sha']: raise ValueError('Arquivo corrompido')",
      "  out=stage/name;out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(data)",
      " entries.sort(key=lambda e: e['name'] in ('bot.py','index.js'))",
      " for item in entries:",
      "  target=root/item['name'];target.parent.mkdir(parents=True,exist_ok=True);os.replace(stage/item['name'],target)",
      "  if hashlib.sha256(target.read_bytes()).hexdigest()!=item['sha']: raise ValueError('Gravação não confirmada')",
      ` print(${JSON.stringify(marker)},flush=True)`,
      "finally:",
      " if stage is not None: shutil.rmtree(stage,ignore_errors=True)",
      " for name in parts:",
      "  try: pathlib.Path(name).unlink()",
      "  except FileNotFoundError: pass",
    ].join("\n");
  } else {
    source = [
      'const fs=require("fs"),path=require("path"),z=require("zlib"),c=require("crypto");',
      `const parts=${JSON.stringify(names)},digest=${JSON.stringify(digest)},root=fs.realpathSync(process.cwd());let stage;`,
      'const hash=b=>c.createHash("sha256").update(b).digest("hex");try{const packed=Buffer.from(parts.map(n=>fs.readFileSync(n,"utf8")).join(""),"base64");if(hash(packed)!==digest)throw Error("Transferência corrompida");const entries=JSON.parse(z.gunzipSync(packed));stage=fs.mkdtempSync(path.join(root,".valtrex-code-"));',
      'for(const e of entries){if(!e.name||e.name.startsWith("/")||e.name.split("/").some(p=>!p||p==="."||p===".."))throw Error("Caminho inseguro");let p=root;for(const segment of e.name.split("/")){p=path.join(p,segment);if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw Error("Link inseguro")}const b=Buffer.from(e.data,"base64");if(hash(b)!==e.sha)throw Error("Arquivo corrompido");const tmp=path.join(stage,e.name);fs.mkdirSync(path.dirname(tmp),{recursive:true});fs.writeFileSync(tmp,b)}',
      'entries.sort((a,b)=>Number(["bot.py","index.js"].includes(a.name))-Number(["bot.py","index.js"].includes(b.name)));for(const e of entries){const p=path.join(root,e.name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.renameSync(path.join(stage,e.name),p);if(hash(fs.readFileSync(p))!==e.sha)throw Error("Gravação não confirmada")}',
      `console.log(${JSON.stringify(marker)});`,
      '}finally{if(stage)fs.rmSync(stage,{recursive:true,force:true});for(const n of parts)fs.rmSync(n,{force:true})}',
    ].join("\n");
  }
  const quote = value => `'${value.replace(/'/g, `'"'"'`)}'`;
  return { parts, marker, digest, count: files.length, command: `${language === "python" ? "python3 -c" : "node -e"} ${quote(source)}` };
}
module.exports = { build, allowed };
