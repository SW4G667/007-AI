"use strict";

// Gera um bootstrap autocontido para o servidor do bot filho. O código gerado
// não depende dos arquivos do Manager depois do deploy.
function nodeBootstrapSource(entrypoint) {
  const main = String(entrypoint || "index.js").replace(/\\/g, "/").replace(/^\/+/, "");
  return [
    "'use strict';",
    "const fs=require('fs'); const path=require('path'); const crypto=require('crypto'); const {spawn,spawnSync}=require('child_process');",
    `const MAIN=${JSON.stringify(main)}; const STATUS='.valtrex-boot-status.json';`,
    "const status=(phase,error='')=>{try{fs.writeFileSync(STATUS,JSON.stringify({phase,error:String(error||'').slice(0,1200),at:Date.now()}));}catch{}};",
    "const depsHash=()=>{try{const f=fs.existsSync('package-lock.json')?'package-lock.json':'package.json';return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')}catch{return ''}};",
    "const npm=process.platform==='win32'?'npm.cmd':'npm';",
    "function runNpm(args){const r=spawnSync(npm,args,{stdio:'inherit',timeout:args[0]==='install-scripts'?10000:240000,env:{...process.env,npm_config_ignore_scripts:'false'}});return r.status===0}",
    "function nativeReady(name){try{if(name==='better-sqlite3'){const Database=require('better-sqlite3');const db=new Database(':memory:');db.close();return true}if(name==='canvas'){require('canvas').createCanvas(1,1);return true}return true}catch{return false}}",
    "function repairNative(name){",
    "  console.warn('[VALTREX BOOT] Reparando módulo nativo: '+name);",
    "  // npm novo exige aprovação explícita; versões antigas podem não ter este comando.",
    "  runNpm(['install-scripts','approve',name]);",
    "  runNpm(['rebuild',name,'--foreground-scripts','--no-audit','--no-fund']);",
    "  if(nativeReady(name))return;",
    "  // Se o painel bloqueou scripts do npm, tenta baixar o prebuild diretamente.",
    "  const dir=path.resolve('node_modules',name);",
    "  try{const cli=require.resolve('prebuild-install/bin.js',{paths:[dir]});spawnSync(process.execPath,[cli],{cwd:dir,stdio:'inherit',timeout:180000});}catch(e){console.warn('[VALTREX BOOT] Prebuild indisponível: '+String(e.message||e))}",
    "  if(!nativeReady(name))throw new Error('Módulo '+name+' sem binário compatível. Libere scripts de instalação ou use uma imagem Node com compilador e reinicie.');",
    "}",
    "function ensureDeps(){",
    "  if(!fs.existsSync('package.json'))return;",
    "  const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));const declared={...pkg.dependencies,...pkg.optionalDependencies};",
    "  const hash=depsHash(),stamp='.valtrex-node-deps';let old='';try{old=fs.readFileSync(stamp,'utf8').trim()}catch{}",
    "  if(!fs.existsSync('node_modules')||!hash||old!==hash||['better-sqlite3','canvas'].some(name=>declared[name]&&!fs.existsSync(path.join('node_modules',name)))){",
    "    status('installing_dependencies');",
    "    let ok=fs.existsSync('package-lock.json')&&runNpm(['ci','--omit=dev','--no-audit','--no-fund','--foreground-scripts']);",
    "    if(!ok)ok=runNpm(['install','--omit=dev','--no-audit','--no-fund','--foreground-scripts']);",
    "    if(!ok)throw new Error('npm install falhou; consulte o log da hospedagem');",
    "  }",
    "  for(const name of ['better-sqlite3','canvas'])if(declared[name]){status('checking_native_dependencies');if(!nativeReady(name)){status('repairing_native_dependencies',name);repairNative(name)}}",
    "  if(hash)try{fs.writeFileSync(stamp,hash)}catch{}",
    "}",
    "try{",
    "  status('preparing');ensureDeps();",
    "  if(!fs.existsSync(MAIN))throw new Error('Arquivo principal não encontrado: '+MAIN);",
    "  status('launching');const child=spawn(process.execPath,[MAIN],{stdio:'inherit',env:process.env});",
    "  const forward=s=>{try{child.kill(s)}catch{}};process.on('SIGTERM',()=>forward('SIGTERM'));process.on('SIGINT',()=>forward('SIGINT'));",
    "  child.on('error',e=>{status('error',e&&e.stack||e);console.error(e);process.exitCode=1});",
    "  child.on('exit',(code,signal)=>{status('child_exit',`code=${code} signal=${signal||''}`);process.exit(code==null?1:code)});",
    "}catch(e){status('error',e&&e.stack||e);console.error('[VALTREX BOOT]',e);process.exitCode=1}",
    "",
  ].join("\n");
}

module.exports = { nodeBootstrapSource };
