"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const ptero = require("./pterodactyl.js");
const sftp = require("./sftpTransport.js");
const botHealth = require("./botHealth.js");
const { withKeyLock } = require("./asyncLocks.js");

const MANIFEST = "/.valtrex-supervisor.json";
const SUPERVISOR_HEARTBEAT = "/.valtrex-supervisor-heartbeat.json";
const SUPERVISOR_VERSION = 13;
const SUPERVISOR_MIN_VERSION = 12;
const SUPERVISOR_STALE_MS = 25000;
const MANAGED_EGG_REQUIREMENTS = "# VALTREX_SHARED_SUPERVISOR_REQUIREMENTS\n# Cada bot instala suas dependências a partir de valtrex-apps/<id>/requirements.txt.\n";
// Arquivo de espera criado pelo egg Python da Enzonic. A igualdade exata
// impede tratar um bot legado ou outro processo como um contêiner vazio.
const ENZONIC_IDLE_SOURCE = 'import time\nprint("[Enzonic] Discord.py Bot server ready. Upload your bot files to begin!", flush=True)\nwhile True:\n    time.sleep(3600)\n';
const IDLE_METADATA_FILES = new Set([".valtrex-canonical.json", "manager_runtime.json"]);
const verifiedIdleProofs = new WeakSet();
const controlListFiles = (slot, directory) =>
  (typeof ptero.listControlFiles === "function" ? ptero.listControlFiles : ptero.listFiles)(slot, directory);
const controlReadFile = (slot, filename, timeoutMs) =>
  (typeof ptero.readControlFile === "function" ? ptero.readControlFile : ptero.readFile)(slot, filename, timeoutMs);
const controlWriteFile = (slot, filename, content) =>
  (typeof ptero.writeControlFile === "function" ? ptero.writeControlFile : ptero.writeFile)(slot, filename, content);

function safeKey(v) {
  const key = String(v || "");
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}$/.test(key) || ["__proto__", "constructor", "prototype"].includes(key)) {
    throw Object.assign(new Error("Identificador da aplicação inválido."), { code: "HOST_APP_ID_INVALID" });
  }
  return key;
}

function appDir(key) {
  return `/valtrex-apps/${safeKey(key)}`;
}

function validDiscordOwner(value) {
  const id = String(value || "").trim();
  return /^\d{16,22}$/.test(id) ? id : "";
}

async function knownOwner(slot, key, entry) {
  const recorded = validDiscordOwner(entry?.ownerId);
  if (recorded) return recorded;
  try {
    const local = require("./databases.js").infoapps.get(key) || {};
    const owner = validDiscordOwner(local.owner || local.cliente);
    if (owner) return owner;
  } catch {}
  // Instalações anteriores não registravam o proprietário no manifesto.
  // A configuração original do bot é lida apenas em memória; tokens nunca
  // entram no manifesto, no diagnóstico ou nos logs do Manager.
  try {
    const config = JSON.parse(await controlReadFile(slot, `${appDir(key)}/config.json`, 5000));
    return validDiscordOwner(config?.bot?.owner || config?.ownerId || config?.owner);
  } catch {
    return "";
  }
}

async function enforceSingleOwner(slot, manifest, appKey, ownerId) {
  if (!["enzonic", "xsystem", "heaven", "monkey"].includes(slot?.provider)) return;
  const requested = validDiscordOwner(ownerId);
  if (!requested) {
    throw Object.assign(new Error("Proprietário Discord válido é obrigatório para hospedar nesta instância compartilhada."), { code: "HOST_OWNER_REQUIRED" });
  }
  for (const [key, app] of Object.entries(manifest?.apps || {})) {
    const existing = await knownOwner(slot, key, app);
    if (!existing || existing !== requested) {
      throw Object.assign(new Error("A instância compartilhada já contém bot de outro proprietário ou de proprietário não verificado. Use um servidor separado."), { code: "HOST_TENANT_ISOLATION_UNAVAILABLE" });
    }
  }
}

const registryLastWritten = new Map();
const registryPending = new Map();
let registryLastWarningAt = 0;
async function mirrorRegistry(slot, appKey, app, observed) {
  if (slot?.provider !== "enzonic" || !app) return observed;
  const factory = require("./supabaseRuntimeRegistry.js").createRegistry;
  if (typeof factory !== "function") return observed;
  const registry = factory();
  if (!registry.configured) return observed;
  const cacheKey = `${slot.serverId}:${appKey}`;
  const previous = registryLastWritten.get(cacheKey);
  if (previous && previous.state === observed.state && Date.now() - previous.at < 30000) return observed;
  try {
    const ownerId = await knownOwner(slot, appKey, app);
    if (!ownerId) return observed;
    const host = await ptero.getResources(slot, 3500);
    const runtime = app.runtime || (String(app.entrypoint || "").endsWith(".py") ? "python" : "javascript");
    await registry.syncHost({ slot, runtime, ownerId, state: host.state, resources: host.resources });
    await registry.syncBot({ slot, appId: appKey, ownerId, runtime,
      desiredState: app.desired, observedState: observed.state, generation: app.generation || 0,
      heartbeatAt: observed.state === "running" ? observed.heartbeat?.at : null,
      errorCode: observed.state === "error" ? "PROCESS_ERROR" : null,
      memoryUsedMb: observed.ramUsedMb ?? null });
    if (!previous || previous.state !== observed.state) {
      await registry.recordEvent({ appId: appKey, ownerId,
        eventCode: String(observed.state || "error").toUpperCase(), state: observed.state,
        memoryMb: observed.ramUsedMb ?? null });
    }
    registryLastWritten.set(cacheKey, { state: observed.state, at: Date.now() });
  } catch (error) {
    if (Date.now() - registryLastWarningAt > 60000) {
      registryLastWarningAt = Date.now();
      console.warn(`[ZENYX REGISTRY] Sincronização indisponível: ${String(error?.code || error?.name || "ERROR").slice(0, 60)}`);
    }
  }
  return observed;
}

function queueRegistryMirror(slot, appKey, app, observed) {
  // O registro externo pode levar até várias chamadas de rede; o comando ao
  // supervisor já foi persistido no manifesto e não deve aguardar Supabase.
  // Enquanto uma escrita está pendente, guardar só o estado mais recente evita
  // uma fila ilimitada se o banco externo estiver temporariamente indisponível.
  const key = `${slot.provider}:${slot.serverId}:${appKey}`;
  const next = { slot, appKey, app, observed };
  const existing = registryPending.get(key);
  if (existing) { existing.latest = next; return; }
  const pending = { latest: next };
  registryPending.set(key, pending);
  void (async () => {
    while (pending.latest) {
      const current = pending.latest;
      pending.latest = null;
      await mirrorRegistry(current.slot, current.appKey, current.app, current.observed);
    }
  })().catch(() => {}).finally(() => registryPending.delete(key));
}

function normalizeLanguage(language) {
  return String(language || "").toLowerCase().includes("py") ? "python" : "javascript";
}

function supervisorFile(language) {
  return normalizeLanguage(language) === "python" ? ".valtrex-supervisor.py" : ".valtrex-supervisor.js";
}

const CHILD_PRIVATE_ENV = ["BOT_TOKEN", "TOKEN", "DISCORD_TOKEN", "BOT_ID", "CLIENT_ID", "APPLICATION_CLIENT_ID", "OWNER_ID", "OWNERID", "OWNER", "BOT_OWNER", "BOT_SERVER_ID", "SERVER_ID", "GUILD_ID", "VULCANBOT_DATA_DIR", "SYSTEM_DATA_DIR", "PERSISTENT_DATA_DIR", "DATA_DIR", "CAMPOSCLOUD_DATA_DIR"];

function supervisorSource(language) {
  if (normalizeLanguage(language) === "python") {
    return [
      "import os, json, time, subprocess, signal, traceback, threading, hashlib, sys, shutil",
      "ROOT=os.path.dirname(os.path.abspath(__file__))",
      "import fcntl",
      "_lock=open(os.path.join(ROOT,'.valtrex-supervisor-python.lock'),'a+')",
      "try: fcntl.flock(_lock,fcntl.LOCK_EX|fcntl.LOCK_NB)",
      "except BlockingIOError: sys.exit(0)",
      "M=os.path.join(ROOT,'.valtrex-supervisor.json')",
      "HB=os.path.join(ROOT,'.valtrex-supervisor-heartbeat.json')",
      `VERSION=${SUPERVISOR_VERSION}`,
      "procs={}",
      "gens={}",
      "installing=set()",
      "install_processes={}",
      "install_failed={}",
      "crashes={}",
      "started_at={}",
      "install_lock=threading.Lock()",
      "stopping=False",
      "def group_ram_mb(pid):",
      "    total=0",
      "    try:",
      "        for child in os.listdir('/proc'):",
      "            if not child.isdigit(): continue",
      "            try:",
      "                with open('/proc/'+child+'/stat') as f: stat=f.read().rsplit(')',1)[1].split()",
      "                if int(stat[2])!=pid: continue",
      "                with open('/proc/'+child+'/status') as f:",
      "                    for line in f:",
      "                        if line.startswith('VmRSS:'): total+=int(line.split()[1]);break",
      "            except (OSError,ValueError,IndexError): pass",
      "        return total/1024.0",
      "    except OSError: return None",
      "def check_ram(apps):",
      "    for k,p in list(procs.items()):",
      "        try: limit=float(apps.get(k,{}).get('ramMb',0) or 0)",
      "        except (ValueError,TypeError): continue",
      "        if limit<=0 or p.poll() is not None: continue",
      "        used=group_ram_mb(p.pid)",
      "        if used is None: continue",
      "        if used>limit:",
      "            stop_app(k)",
      "            gen=str(apps.get(k,{}).get('generation',0))",
      "            crashes[k]=(gen,5,float('inf'))",
      "            app_state(k,state='error',error='RAM_BUDGET_EXCEEDED: processo pausado; ajuste a RAM e reinicie.',ramUsedMb=round(used,2),ramLimitMb=limit)",
      "def load_manifest():",
      "    try:",
      "        with open(M,'r',encoding='utf-8') as f:",
      "            data=json.load(f)",
      "            return data if isinstance(data,dict) and isinstance(data.get('apps'),dict) else None",
      "    except Exception:",
      "        return None",
      "def write_json(path,data):",
      "    try:",
      "        tmp=path+'.tmp'",
      "        with open(tmp,'w',encoding='utf-8') as f: json.dump(data,f,separators=(',',':'))",
      "        os.replace(tmp,path)",
      "    except Exception: pass",
      "def app_state(k, **extra):",
      "    d=os.path.join(ROOT,'valtrex-apps',k)",
      "    data={'at':int(time.time()*1000),'supervisorVersion':VERSION}",
      "    data.update(extra)",
      "    write_json(os.path.join(d,'.valtrex-supervisor-state.json'),data)",
      "def stop_app(k):",
      "    p=procs.pop(k,None)",
      "    gens.pop(k,None)",
      "    crashes.pop(k,None)",
      "    if p and p.poll() is None:",
      "        try:",
      "            os.killpg(os.getpgid(p.pid), signal.SIGTERM)",
      "            p.wait(timeout=5)",
      "        except Exception:",
      "            try: os.killpg(os.getpgid(p.pid), signal.SIGKILL)",
      "            except Exception: pass",
      "    app_state(k,state='offline')",
      "def prepare_app(k,d,requirements,digest,gen):",
      "    with install_lock:",
      "        try:",
      "            app_state(k,state='installing',generation=gen)",
      "            env=os.environ.copy()",
      `            for key in ${JSON.stringify(CHILD_PRIVATE_ENV)}: env.pop(key,None)`,
      "            for key in list(env):",
      "                if key.upper().startswith(('ENZONIC_','SHARDCLOUD_','HEAVEN_','XSYSTEM_','MONKEY_','SFTP_')) or key.upper().endswith(('_API_KEY','_API_TOKEN','_SECRET')): env.pop(key,None)",
      "            env['PIP_DISABLE_PIP_VERSION_CHECK']='1'",
      "            env['PIP_NO_CACHE_DIR']='1'",
      "            stage=os.path.join(d,'.deps.next');active=os.path.join(d,'.deps');previous=os.path.join(d,'.deps.previous')",
      "            tmpdir=os.path.join(d,'.pip-tmp')",
      "            shutil.rmtree(tmpdir,ignore_errors=True)",
      "            os.makedirs(tmpdir,exist_ok=True)",
      "            env['TMPDIR']=tmpdir",
      "            if not os.path.isdir(active) and os.path.isdir(previous): os.replace(previous,active)",
      "            shutil.rmtree(stage,ignore_errors=True)",
      "            os.makedirs(stage,exist_ok=True)",
      "            try:",
      "                child=subprocess.Popen([sys.executable,'-m','pip','install','--target','.deps.next','--no-cache-dir','--no-compile','--no-input','-r','requirements.txt'],cwd=d,env=env,start_new_session=True)",
      "                install_processes[k]=child",
      "                try:",
      "                    code=child.wait(timeout=600)",
      "                    if code!=0: raise RuntimeError('pip terminou com código '+str(code))",
      "                finally:",
      "                    install_processes.pop(k,None)",
      "                    if child.poll() is None:",
      "                        try: os.killpg(child.pid,signal.SIGKILL)",
      "                        except OSError: pass",
      "            except Exception:",
      "                shutil.rmtree(stage,ignore_errors=True)",
      "                raise",
      "            shutil.rmtree(previous,ignore_errors=True)",
      "            if os.path.isdir(active): os.replace(active,previous)",
      "            try:",
      "                os.replace(stage,active)",
      "                marker=os.path.join(d,'.valtrex-deps-ready')",
      "                with open(marker+'.tmp','w',encoding='utf-8') as f: f.write(digest)",
      "                os.replace(marker+'.tmp',marker)",
      "            except Exception:",
      "                shutil.rmtree(active,ignore_errors=True)",
      "                if os.path.isdir(previous): os.replace(previous,active)",
      "                raise",
      "            shutil.rmtree(previous,ignore_errors=True)",
      "        except Exception as e:",
      "            install_failed[k]=gen",
      "            app_state(k,state='error',error='Instalação Python falhou: '+str(e)[-400:])",
      "        finally:",
      "            shutil.rmtree(os.path.join(d,'.pip-tmp'),ignore_errors=True)",
      "            installing.discard(k)",
      "def start_app(k,a):",
      "    if not isinstance(k,str) or not k or k[0] not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-' or any(c not in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-' for c in k) or k in ('__proto__','constructor','prototype'): return",
      "    d=os.path.join(ROOT,'valtrex-apps',k)",
      "    if os.path.realpath(d)!=d: return",
      "    main=str(a.get('entrypoint') or 'bot.py')",
      "    if main.startswith('/') or chr(92) in main or chr(0) in main or any(p in ('','.','..') for p in main.split('/')):",
      "        app_state(k,state='error',error='Caminho principal inválido');return",
      "    target=os.path.join(d,main)",
      "    if os.path.commonpath([d,os.path.realpath(target)])!=d: return",
      "    if not os.path.isfile(target):",
      "        app_state(k,state='error',error='Arquivo principal não encontrado: '+main)",
      "        return",
      "    gen=str(a.get('generation',0))",
      "    if k in installing or install_failed.get(k)==gen: return",
      "    req=os.path.join(d,'requirements.txt')",
      "    if os.path.isfile(req):",
      "        with open(req,'rb') as f: digest=hashlib.sha256(f.read()).hexdigest()",
      "        marker=os.path.join(d,'.valtrex-deps-ready')",
      "        try:",
      "            with open(marker,'r',encoding='utf-8') as f: installed=f.read().strip()",
      "        except Exception: installed=''",
      "        if installed!=digest or not os.path.isdir(os.path.join(d,'.deps')):",
      "            installing.add(k)",
      "            threading.Thread(target=prepare_app,args=(k,d,req,digest,gen),daemon=True).start()",
      "            return",
      "    env=os.environ.copy()",
      `    for key in ${JSON.stringify(CHILD_PRIVATE_ENV)}: env.pop(key,None)`,
      "    for key in list(env):",
      "        if key.upper().startswith(('ENZONIC_','SHARDCLOUD_','HEAVEN_','XSYSTEM_','MONKEY_','SFTP_')) or key.upper().endswith(('_API_KEY','_API_TOKEN','_SECRET')): env.pop(key,None)",
      "    env['VALTREX_APP_KEY']=k",
      "    env['VULCANBOT_DATA_DIR']=os.path.join(d,'database')",
      "    env['PYTHONPATH']=os.pathsep.join(x for x in (os.path.join(d,'.deps'),ROOT,env.get('PYTHONPATH','')) if x)",
      "    try:",
      "        p=subprocess.Popen([sys.executable,main],cwd=d,env=env,start_new_session=True)",
      "        procs[k]=p",
      "        gens[k]=str(a.get('generation',0))",
      "        started_at[k]=time.time()",
      "        app_state(k,state='starting',pid=p.pid,entrypoint=main,generation=gens[k])",
      "    except Exception:",
      "        app_state(k,state='error',error=traceback.format_exc()[-3000:])",
      "def shutdown(*_):",
      "    global stopping",
      "    stopping=True",
      "signal.signal(signal.SIGTERM, shutdown)",
      "signal.signal(signal.SIGINT, shutdown)",
      "while not stopping:",
      "    cfg=load_manifest()",
      "    if cfg is None:",
      "        write_json(HB,{'at':int(time.time()*1000),'pid':os.getpid(),'version':VERSION,'runtime':'python','manifestError':'UNREADABLE','apps':list(procs.keys())})",
      "        time.sleep(1)",
      "        continue",
      "    apps=cfg['apps']",
      "    for k,child in list(install_processes.items()):",
      "        if str(apps.get(k,{}).get('desired','stopped'))!='running':",
      "            try: os.killpg(child.pid,signal.SIGTERM)",
      "            except OSError: pass",
      "    for k in list(procs):",
      "        p=procs.get(k)",
      "        a=apps.get(k)",
      "        desired=str((a or {}).get('desired','stopped'))",
      "        gen=str((a or {}).get('generation',0))",
      "        if not a or desired!='running' or gens.get(k)!=gen:",
      "            stop_app(k)",
      "        elif p and p.poll() is not None:",
      "            code=p.returncode",
      "            procs.pop(k,None)",
      "            duration=time.time()-started_at.get(k,0)",
      "            previous=crashes.get(k,(gen,0,0))",
      "            attempts=(previous[1] if previous[0]==gen and duration<60 else 0)+1",
      "            retry_at=time.time()+min(60,2**min(attempts,6))",
      "            crashes[k]=(gen,attempts,retry_at)",
      "            app_state(k,state='error' if attempts>=5 else 'exited',exitCode=code,attempts=attempts,retryAt=int(retry_at*1000),error='O processo encerrou repetidamente; verifique os logs.' if attempts>=5 else 'Processo encerrado; aguardando nova tentativa.')",
      "    for k,a in apps.items():",
      "        if str(a.get('desired','stopped'))!='running': continue",
      "        gen=str(a.get('generation',0))",
      "        failure=crashes.get(k)",
      "        if failure and failure[0]==gen and (failure[1]>=5 or time.time()<failure[2]): continue",
      "        if failure and failure[0]!=gen: crashes.pop(k,None)",
      "        p=procs.get(k)",
      "        if not p or p.poll() is not None:",
      "            start_app(k,a)",
      "    write_json(HB,{'at':int(time.time()*1000),'pid':os.getpid(),'version':VERSION,'runtime':'python','apps':list(procs.keys())})",
      "    if int(time.time())%5==0: check_ram(apps)",
      "    time.sleep(1)",
      "for child in list(install_processes.values()):",
      "    try: os.killpg(child.pid,signal.SIGTERM)",
      "    except OSError: pass",
      "for k in list(procs): stop_app(k)",
      "write_json(HB,{'at':int(time.time()*1000),'pid':os.getpid(),'version':VERSION,'runtime':'python','stopped':True,'apps':[]})",
      "",
    ].join("\n");
  }

  return [
    '"use strict";',
    "const fs=require('fs');",
    "const path=require('path');",
    "const {spawn}=require('child_process');",
    "const ROOT=__dirname;",
    "const LOCK=path.join(ROOT,'.valtrex-supervisor-js.lock');",
    "function acquire(){for(let n=0;n<2;n++){try{const fd=fs.openSync(LOCK,'wx');try{fs.writeFileSync(fd,String(process.pid))}finally{fs.closeSync(fd)}return true}catch(e){if(e.code!=='EEXIST')throw e;let pid;try{pid=Number(fs.readFileSync(LOCK,'utf8'));if(!pid)return false;process.kill(pid,0);return false}catch(err){if(err.code==='EPERM')return false;if(err.code!=='ESRCH'&&err.code!=='ENOENT')return false;try{fs.unlinkSync(LOCK)}catch{}}}}return false}",
    "if(!acquire())process.exit(0);",
    "process.once('exit',()=>{try{if(Number(fs.readFileSync(LOCK,'utf8'))===process.pid)fs.unlinkSync(LOCK)}catch{}});",
    "const M=path.join(ROOT,'.valtrex-supervisor.json');",
    "const HB=path.join(ROOT,'.valtrex-supervisor-heartbeat.json');",
    `const VERSION=${SUPERVISOR_VERSION};`,
    `const CHILD_PRIVATE_ENV=${JSON.stringify(CHILD_PRIVATE_ENV)};`,
    "const P=new Map();",
    "const G=new Map();",
    "const INSTALLING=new Set();",
    "const INSTALL_PROCS=new Map();",
    "const INSTALL_FAILED=new Map();",
    "const CRASHES=new Map();",
    "const STARTED=new Map();",
    "let installQueue=Promise.resolve();",
    "let stopping=false;",
    "function load(){try{const d=JSON.parse(fs.readFileSync(M,'utf8'));return d&&typeof d==='object'&&d.apps&&typeof d.apps==='object'&&!Array.isArray(d.apps)?d:null}catch{return null}}",
    "function writeJson(file,data){try{const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(data));fs.renameSync(tmp,file)}catch{}}",
    "function state(k,data){const d=path.join(ROOT,'valtrex-apps',k);writeJson(path.join(d,'.valtrex-supervisor-state.json'),{at:Date.now(),supervisorVersion:VERSION,...data})}",
    "function stopApp(k){const p=P.get(k);P.delete(k);G.delete(k);CRASHES.delete(k);STARTED.delete(k);if(p&&p.exitCode===null&&p.signalCode===null){try{process.kill(-p.pid,'SIGTERM')}catch{try{p.kill('SIGTERM')}catch{}}setTimeout(()=>{try{if(p.exitCode===null&&p.signalCode===null)process.kill(-p.pid,'SIGKILL')}catch{try{if(p.exitCode===null&&p.signalCode===null)p.kill('SIGKILL')}catch{}}},5000).unref()}state(k,{state:'offline'})}",
    "function recordCrash(k,gen,error){const before=CRASHES.get(k),duration=Date.now()-(STARTED.get(k)||0),attempts=(before&&before.gen===gen&&duration<60000?before.attempts:0)+1,retryAt=Date.now()+Math.min(60000,2**Math.min(attempts,6)*1000);CRASHES.set(k,{gen,attempts,retryAt});state(k,{state:attempts>=5?'error':'exited',attempts,retryAt,error:attempts>=5?'O processo encerrou repetidamente; verifique os logs.':String(error||'Processo encerrado.').slice(0,300)})}",
    "function childEnv(){const e={...process.env};for(const k of Object.keys(e))if(CHILD_PRIVATE_ENV.includes(k)||/^(ENZONIC_|SHARDCLOUD_|HEAVEN_|XSYSTEM_|MONKEY_|SFTP_)/i.test(k)||/(_API_KEY|_API_TOKEN|_SECRET)$/i.test(k))delete e[k];return e}",
    "function runApp(k,a,d,main){try{const env={...childEnv(),VALTREX_APP_KEY:k,NODE_PATH:[path.join(d,'node_modules'),path.join(ROOT,'node_modules'),process.env.NODE_PATH||''].filter(Boolean).join(path.delimiter)};for(const key of CHILD_PRIVATE_ENV)delete env[key];const p=spawn(process.execPath,[main],{cwd:d,env,stdio:'inherit',detached:true});P.set(k,p);G.set(k,String(a.generation||0));STARTED.set(k,Date.now());state(k,{state:'starting',pid:p.pid,entrypoint:main,generation:G.get(k)});p.on('exit',(code)=>{if(P.get(k)===p){P.delete(k);recordCrash(k,G.get(k),'Código de saída '+code)}});p.on('error',(e)=>{if(P.get(k)===p){P.delete(k);recordCrash(k,G.get(k),e&&e.message)}})}catch(e){recordCrash(k,String(a.generation||0),e&&e.message)}}",
    "function dependencyHash(d){const c=require('crypto').createHash('sha256');for(const n of ['package.json','package-lock.json']){const p=path.join(d,n);if(fs.existsSync(p))c.update(fs.readFileSync(p))}return c.digest('hex')}",
    "function prepareNode(k,a,d,main,gen,digest){INSTALLING.add(k);state(k,{state:'installing',entrypoint:main,generation:gen});installQueue=installQueue.catch(()=>{}).then(()=>new Promise(resolve=>{const stage=path.join(d,'.node-deps.next'),active=path.join(d,'node_modules'),previous=path.join(d,'.node-deps.previous');let complete=false;const fail=error=>{if(complete)return;complete=true;INSTALLING.delete(k);INSTALL_FAILED.set(k,gen);fs.rmSync(stage,{recursive:true,force:true});state(k,{state:'error',error:String(error).slice(0,300)});resolve()};try{if(!fs.existsSync(active)&&fs.existsSync(previous))fs.renameSync(previous,active);fs.rmSync(stage,{recursive:true,force:true});fs.mkdirSync(stage,{recursive:true});for(const n of ['package.json','package-lock.json'])if(fs.existsSync(path.join(d,n)))fs.copyFileSync(path.join(d,n),path.join(stage,n));const p=spawn('npm',['install','--omit=dev','--no-audit','--no-fund','--cache',path.join(stage,'.npm-cache')],{cwd:stage,env:childEnv(),stdio:'inherit',timeout:600000,detached:true});INSTALL_PROCS.set(k,p);p.on('error',e=>{INSTALL_PROCS.delete(k);fail('Falha ao iniciar npm: '+e.message)});p.on('exit',code=>{INSTALL_PROCS.delete(k);if(complete)return;if(code!==0)return fail('npm install falhou com código '+code);try{const built=path.join(stage,'node_modules');fs.mkdirSync(built,{recursive:true});fs.rmSync(previous,{recursive:true,force:true});if(fs.existsSync(active))fs.renameSync(active,previous);try{fs.renameSync(built,active);fs.writeFileSync(path.join(d,'.valtrex-node-deps-ready.tmp'),digest);fs.renameSync(path.join(d,'.valtrex-node-deps-ready.tmp'),path.join(d,'.valtrex-node-deps-ready'))}catch(e){fs.rmSync(active,{recursive:true,force:true});if(fs.existsSync(previous))fs.renameSync(previous,active);throw e}fs.rmSync(previous,{recursive:true,force:true});fs.rmSync(stage,{recursive:true,force:true});complete=true;INSTALLING.delete(k);const live=load()?.apps?.[k];if(live&&live.desired==='running'&&String(live.generation||0)===gen)runApp(k,a,d,main);resolve()}catch(e){fail(e.message)}})}catch(e){fail(e.message)}}))}",
    "function startApp(k,a){if(!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}$/.test(k)||['__proto__','constructor','prototype'].includes(k))return;const d=path.join(ROOT,'valtrex-apps',k),main=String(a.entrypoint||'index.js');try{if(fs.realpathSync(d)!==d||path.isAbsolute(main)||main.includes(String.fromCharCode(92))||main.split('/').some(p=>!p||p==='.'||p==='..')||!fs.realpathSync(path.join(d,main)).startsWith(d+path.sep))return}catch{return};if(!fs.existsSync(path.join(d,main))){state(k,{state:'error',error:'Arquivo principal não encontrado: '+main});return}const gen=String(a.generation||0);if(INSTALLING.has(k)||INSTALL_FAILED.get(k)===gen)return;if(fs.existsSync(path.join(d,'package.json'))){const digest=dependencyHash(d);let installed='';try{installed=fs.readFileSync(path.join(d,'.valtrex-node-deps-ready'),'utf8').trim()}catch{}if(installed!==digest||!fs.existsSync(path.join(d,'node_modules'))){prepareNode(k,a,d,main,gen,digest);return}}runApp(k,a,d,main)}",
    "function groupRamMb(pid){let total=0;try{for(const n of fs.readdirSync('/proc')){if(!/^\\d+$/.test(n))continue;try{const raw=fs.readFileSync('/proc/'+n+'/stat','utf8'),stat=raw.slice(raw.lastIndexOf(')')+1).trim().split(/\\s+/);if(Number(stat[2])!==pid)continue;const m=fs.readFileSync('/proc/'+n+'/status','utf8').match(/^VmRSS:\\s+(\\d+)/m);if(m)total+=Number(m[1])}catch{}}return total/1024}catch{return null}}",
    "let lastRamSample=0;function checkRam(apps){if(Date.now()-lastRamSample<5000)return;lastRamSample=Date.now();for(const [k,p] of P){const limit=Number(apps[k]?.ramMb||0);if(!(limit>0)||p.exitCode!==null)continue;const used=groupRamMb(p.pid);if(used!==null&&used>limit){stopApp(k);CRASHES.set(k,{gen:String(apps[k]?.generation||0),attempts:5,retryAt:Infinity});state(k,{state:'error',error:'RAM_BUDGET_EXCEEDED: processo pausado; ajuste a RAM e reinicie.',ramUsedMb:Math.round(used*100)/100,ramLimitMb:limit})}}}",
    "function tick(){const cfg=load();if(!cfg){writeJson(HB,{at:Date.now(),pid:process.pid,version:VERSION,runtime:'javascript',manifestError:'UNREADABLE',apps:[...P.keys()]});return}const apps=cfg.apps;for(const [k,p] of INSTALL_PROCS){if(apps[k]?.desired!=='running'){try{process.kill(-p.pid,'SIGTERM')}catch{try{p.kill('SIGTERM')}catch{}}}}for(const k of [...P.keys()]){const a=apps[k],p=P.get(k),desired=String(a&&a.desired||'stopped'),gen=String(a&&a.generation||0);if(!a||desired!=='running'||G.get(k)!==gen)stopApp(k);else if(p&&p.exitCode!==null){P.delete(k);recordCrash(k,G.get(k),'Código de saída '+p.exitCode)}}for(const [k,a] of Object.entries(apps)){if(String(a.desired||'stopped')!=='running')continue;const gen=String(a.generation||0),failure=CRASHES.get(k);if(failure&&failure.gen!==gen)CRASHES.delete(k);else if(failure&&(failure.attempts>=5||Date.now()<failure.retryAt))continue;const p=P.get(k);if(!p||p.exitCode!==null)startApp(k,a)}checkRam(apps);writeJson(HB,{at:Date.now(),pid:process.pid,version:VERSION,runtime:'javascript',apps:[...P.keys()]})}",
    "const timer=setInterval(tick,1000);timer.unref?.();tick();",
    "function shutdown(){if(stopping)return;stopping=true;clearInterval(timer);const children=[...P.values(),...INSTALL_PROCS.values()];for(const p of INSTALL_PROCS.values()){try{process.kill(-p.pid,'SIGTERM')}catch{try{p.kill('SIGTERM')}catch{}}}for(const k of [...P.keys()])stopApp(k);writeJson(HB,{at:Date.now(),pid:process.pid,version:VERSION,runtime:'javascript',stopped:true,apps:[]});const deadline=Date.now()+5500;const drain=setInterval(()=>{if(children.every(p=>p.exitCode!==null||p.signalCode!==null)||Date.now()>deadline){clearInterval(drain);process.exit(0)}},50)}",
    "process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);",
    "setInterval(()=>{},1<<30);",
    "",
  ].join("\n");
}

async function readManifest(slot) {
  const hasManifest = (items) => Array.isArray(items) &&
    items.some(item => item.name === ".valtrex-supervisor.json" && item.isFile !== false);
  let rootListing = null;
  try {
    if (slot?.provider === "enzonic") {
      // Neste painel, /files/contents de um arquivo ausente pode expirar ou
      // responder 502. A listagem da raiz confirma a ausência sem inventar
      // um manifesto vazio quando o arquivo existente ficou ilegível.
      rootListing = await controlListFiles(slot, "/");
      if (!Array.isArray(rootListing)) throw new Error("Listagem do servidor inválida.");
      if (!hasManifest(rootListing)) {
        return { version: SUPERVISOR_VERSION, apps: {} };
      }
    }
    const parsed = JSON.parse(await controlReadFile(slot, MANIFEST, 5500));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
        parsed.apps && typeof parsed.apps === "object" && !Array.isArray(parsed.apps)) {
      for (const [key, app] of Object.entries(parsed.apps)) {
        safeKey(key);
        if (!app || typeof app !== "object" || Array.isArray(app)) throw new Error("Registro de aplicação inválido.");
      }
      return parsed;
    }
    throw new Error("Manifesto da hospedagem possui formato inválido.");
  } catch (error) {
    if (/Pterodactyl\s+404\b/i.test(String(error?.message || ""))) {
      // HTTP 404 pode significar rota de conteúdo indisponível mesmo quando o
      // arquivo existe. Só criar manifesto vazio depois de listar a raiz.
      try {
        rootListing = rootListing || await controlListFiles(slot, "/");
        if (Array.isArray(rootListing) && !hasManifest(rootListing)) {
          return { version: SUPERVISOR_VERSION, apps: {} };
        }
      } catch {}
    }
    const wrapped = new Error(`Não foi possível ler o manifesto de ${slot?.provider || "host"}#${slot?.slot || "?"}: ${String(error?.message || error).slice(0, 180)}`);
    wrapped.code = "HOST_MANIFEST_READ_FAILED";
    wrapped.cause = error;
    throw wrapped;
  }
}

function manifestLockKey(slot) {
  return `host-manifest:${slot.provider}:${slot.serverUuid || slot.serverId}`;
}

async function writeManifest(slot, manifest) {
  const next = manifest && typeof manifest === "object" ? manifest : {};
  next.version = SUPERVISOR_VERSION;
  next.updatedAt = Date.now();
  next.apps = next.apps && typeof next.apps === "object" ? next.apps : {};
  await controlWriteFile(slot, MANIFEST, JSON.stringify(next, null, 2));
}

async function readSupervisorHeartbeat(slot, { confirmExists = false } = {}) {
  try {
    if (confirmExists && slot?.provider === "enzonic") {
      const root = await controlListFiles(slot, "/");
      if (!root.some(item => item.name === ".valtrex-supervisor-heartbeat.json" && item.isFile !== false)) return null;
    }
    const parsed = JSON.parse(await controlReadFile(slot, SUPERVISOR_HEARTBEAT, 5500));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function supervisorHeartbeatFresh(heartbeat, language) {
  if (!heartbeat) return false;
  const at = Number(heartbeat.at || 0);
  if (!at || Date.now() - at > SUPERVISOR_STALE_MS) return false;
  if (Number(heartbeat.version || 0) < SUPERVISOR_MIN_VERSION) return false;
  const runtime = String(heartbeat.runtime || "").toLowerCase();
  return !runtime || runtime === normalizeLanguage(language);
}

async function verifiedEnzonicIdleBootstrap(slot, language, root, appKey = "") {
  if (slot?.provider !== "enzonic" || normalizeLanguage(language) !== "python") return null;
  // O stub do egg pode coexistir com arquivos de um bot legado na raiz. Só os
  // arquivos inertes observados no bootstrap da Enzonic autorizam a migração.
  const expectedRootItem = (item) => {
    const name = String(item?.name || "");
    if ([".local", "valtrex-apps"].includes(name)) return item.type === "directory";
    if ([".valtrex-supervisor.py", "requirements.txt"].includes(name)) return item.type === "file";
    if (/^\.enzonic-install-outcome-[0-9a-f]{48}$/.test(name)) return item.type === "file";
    if (/^\.valtrex-legacy-requirements-[0-9a-f]{16}\.txt$/.test(name)) return item.type === "file";
    return false;
  };
  if (!Array.isArray(root) || root.some(item => !expectedRootItem(item))) return null;
  if (root.some(item => [".valtrex-supervisor.json", ".valtrex-supervisor-heartbeat.json"].includes(item.name))) return null;
  const stub = root.find(item => item.name === ".valtrex-supervisor.py" && item.isFile !== false);
  if (!stub || Number(stub.size) !== Buffer.byteLength(ENZONIC_IDLE_SOURCE)) return null;
  const content = await controlReadFile(slot, "/.valtrex-supervisor.py", 5000);
  if (content !== ENZONIC_IDLE_SOURCE) return null;
  let startup = await ptero.getStartup(slot);
  if (!startup) startup = await ptero.getStartup(slot);
  if (!startup) {
    const error = new Error("A Enzonic não confirmou o comando de inicialização do contêiner. Tente novamente.");
    error.code = "HOST_STARTUP_UNVERIFIED";
    throw error;
  }
  if (!/python3?\s+\.valtrex-supervisor\.py(?:\s|[;"']|$)/.test(JSON.stringify(startup))) return null;

  // Pastas deixadas por tentativas incompletas só podem conter metadados
  // inertes. Um bot ou configuração privada bloqueia a migração automática.
  const appRoot = root.some(item => item.name === "valtrex-apps")
    ? await controlListFiles(slot, "/valtrex-apps") : [];
  for (const item of appRoot) {
    if (item.type !== "directory") return null;
    if (appKey && item.name === safeKey(appKey)) continue;
    const children = await controlListFiles(slot, item.path);
    if (children.some(child => child.type !== "file" || !IDLE_METADATA_FILES.has(child.name))) return null;
  }

  const proof = Object.freeze({ provider: slot.provider, serverId: slot.serverId,
    serverUuid: String(slot.serverUuid || ""), base: String(slot.base || "").replace(/\/+$/, ""),
    verifiedAt: Date.now() });
  verifiedIdleProofs.add(proof);
  return proof;
}

async function assertContainerAvailable(slot, language, { appKey = "" } = {}) {
  const resources = await ptero.getResources(slot, 5500);
  if (String(resources?.state || "").toLowerCase() !== "running") return resources;
  if (slot?.provider === "enzonic" && normalizeLanguage(language) === "python") {
    const root = await controlListFiles(slot, "/");
    if (root.some(item => item.name === ".valtrex-supervisor-heartbeat.json")) {
      const heartbeat = await readSupervisorHeartbeat(slot);
      if (supervisorHeartbeatFresh(heartbeat, language)) return resources;
    } else {
      const idleBootstrapProof = await verifiedEnzonicIdleBootstrap(slot, language, root, appKey);
      if (idleBootstrapProof) return { ...resources, idleBootstrapProof };
    }
  } else {
    const heartbeat = await readSupervisorHeartbeat(slot);
    if (supervisorHeartbeatFresh(heartbeat, language)) return resources;
  }
  // Um contêiner ligado sem supervisor confirmado pode estar executando um
  // Manager ou bot legado. Nem upload automático nem alteração de startup são
  // seguros até a migração explícita desse processo.
  const error = new Error("Servidor ligado sem supervisor Valtrex confirmado. Migre ou desligue o processo existente antes de dedicar o contêiner aos bots gerenciados.");
  error.code = "HOST_OCCUPIED_BY_OTHER_PROCESS";
  throw error;
}

async function waitSupervisorReady(slot, language, timeoutMs = 9000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readSupervisorHeartbeat(slot, { confirmExists: true });
    if (supervisorHeartbeatFresh(last, language)) return { ok: true, heartbeat: last };
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
  return { ok: false, heartbeat: last };
}

function aliasSource(language, file) {
  if (normalizeLanguage(language) === "python") {
    return [
      "# VALTREX_SHARED_SUPERVISOR_BOOT",
      "import runpy",
      `runpy.run_path(${JSON.stringify(file)}, run_name='__main__')`,
      "",
    ].join("\n");
  }
  return [
    "// VALTREX_SHARED_SUPERVISOR_BOOT",
    `require(${JSON.stringify(`./${file}`)});`,
    "",
  ].join("\n");
}

async function ensureStartupBinding(slot, language, file) {
  const configured = await ptero.configureStartupForProject(slot, { language, entrypoint: file });
  if (configured?.matched) return { ...configured, mode: "variable" };

  const hardcoded = String(configured?.hardcodedEntrypoint || "").replace(/^\/+/, "");
  if (hardcoded) {
    if (hardcoded !== file) {
      const existing = await ptero.readFile(slot, hardcoded, 3000).catch(() => "");
      if (existing && !String(existing).includes("VALTREX_SHARED_SUPERVISOR_BOOT")) {
        const ext = normalizeLanguage(language) === "python" ? ".py" : ".js";
        const backup = `.valtrex-legacy-startup-${normalizeLanguage(language)}${ext}`;
        const already = await ptero.remoteFileExists(slot, backup).catch(() => false);
        if (!already) await ptero.writeFile(slot, backup, existing).catch(() => {});
      }
      await ptero.writeFile(slot, hardcoded, aliasSource(language, file));
    }
    return { ...configured, matched: true, mode: "hardcoded-alias", hardcodedEntrypoint: hardcoded };
  }

  const startupText = String(configured?.startupCommand || "");
  if (startupText.includes(file)) return { ...configured, matched: true, mode: "already-bound" };

  const error = new Error(
    "O egg da hospedagem não expõe uma variável de arquivo principal e o comando de startup não contém um .js/.py substituível. O supervisor não pode ser ligado com segurança."
  );
  error.code = "HOST_STARTUP_UNSUPPORTED";
  throw error;
}

function wrapPowerError(error, action, state) {
  const raw = String(error?.message || error || "Falha desconhecida ao controlar o servidor.");
  const memory = /insufficient\s+ram|not enough memory|insufficient memory|cannot allocate memory|mem[oó]ria insuficiente|sem ram/i.test(raw);
  const wrapped = new Error(
    memory
      ? `A Enzonic recusou o ${String(action).toUpperCase()} do container antes do supervisor iniciar: ${raw}`
      : `A Enzonic recusou o ${String(action).toUpperCase()} do container: ${raw}`
  );
  wrapped.code = memory ? "HOST_NODE_MEMORY_REJECTED" : "HOST_POWER_REJECTED";
  wrapped.statusCode = error?.statusCode;
  wrapped.hostState = state || "unknown";
  wrapped.uploadCompleted = true;
  wrapped.cause = error;
  return wrapped;
}

function isMissingRemoteFile(error) {
  return /Pterodactyl\s+404\b/i.test(String(error?.message || error || ""));
}

/**
 * O egg Python pode executar `pip install -r requirements.txt` antes do script
 * de startup. Em um servidor compartilhado esse arquivo da raiz é legado: os
 * requisitos reais ficam em valtrex-apps/<id>/requirements.txt. Preservamos
 * seu conteúdo antes de trocar a lista global por uma lista vazia. Assim um
 * egg com requirements.txt fixo também não reinstala pacotes de bots antigos.
 */
async function preparePythonEggRequirements(slot, storage = ptero) {
  if (slot?.provider !== "enzonic") return { changed: false, skipped: true };
  let previous;
  try {
    previous = await storage.readFile(slot, "/requirements.txt", 4000);
  } catch (error) {
    if (!isMissingRemoteFile(error)) throw error;
    previous = "";
  }
  if (previous === MANAGED_EGG_REQUIREMENTS) {
    return { changed: false, backup: null };
  }

  if (typeof storage.deletePath === "function") await storage.deletePath(slot, ".cache/pip").catch(() => {});
  let backup = null;
  if (String(previous).trim()) {
    const digest = crypto.createHash("sha256").update(previous).digest("hex").slice(0, 16);
    backup = `/.valtrex-legacy-requirements-${digest}.txt`;
    let saved = null;
    try { saved = await storage.readFile(slot, backup, 4000); }
    catch (error) { if (!isMissingRemoteFile(error)) throw error; }
    if (saved === null) await storage.writeFile(slot, backup, previous);
    else if (saved !== previous) throw new Error("Backup do requirements.txt da Enzonic diverge do original; nenhuma alteração foi feita.");
  }

  try {
    await storage.writeFile(slot, "/requirements.txt", MANAGED_EGG_REQUIREMENTS);
  } catch (error) {
    const raw = String(error?.message || error);
    if (/ENOSPC|No space left|disk quota|Pterodactyl\s+507/i.test(raw)) {
      // A própria gravação mínima pode falhar quando um pip anterior deixou
      // downloads no cache. Esse diretório é descartável; pedidos/bancos não.
      if (typeof storage.deletePath === "function") {
        try {
          await storage.deletePath(slot, ".cache/pip");
          await storage.writeFile(slot, "/requirements.txt", MANAGED_EGG_REQUIREMENTS);
          return { changed: true, backup, recoveredCache: true };
        } catch {}
      }
      const diskError = new Error("A Enzonic está sem espaço até para preparar o runtime. Libere espaço ou aumente a cota de disco no painel; os dados e o requirements.txt anterior foram preservados.");
      diskError.code = "HOST_DISK_FULL";
      diskError.cause = error;
      throw diskError;
    }
    throw error;
  }

  // Cache de downloads do pip é descartável. Uma instalação interrompida por
  // ENOSPC pode ocupá-lo; nenhuma pasta de bot ou de banco é removida aqui.
  if (typeof storage.deletePath === "function") {
    await storage.deletePath(slot, ".cache/pip").catch(() => {});
  }
  return { changed: true, backup };
}

async function ensureSupervisor(slot, language, options = {}) {
  const lang = normalizeLanguage(language);
  const file = supervisorFile(lang);
  const allowRestart = options.allowRestart !== false;
  const proof = options.idleBootstrapProof;
  const proofAge = Date.now() - Number(proof?.verifiedAt || 0);
  const verifiedIdle = !!(slot?.provider === "enzonic" && lang === "python" &&
    proof && verifiedIdleProofs.has(proof) && proof.provider === slot.provider &&
    proof.serverId === slot.serverId && proof.serverUuid === String(slot.serverUuid || "") &&
    proof.base === String(slot.base || "").replace(/\/+$/, "") &&
    proofAge >= 0 && proofAge < 90000);

  const active = verifiedIdle ? null : await readSupervisorHeartbeat(slot);
  if (supervisorHeartbeatFresh(active, lang)) {
    const upgradePending = Number(active.version || 0) < SUPERVISOR_VERSION;
    let upgradeStaged = false;
    if (upgradePending) {
      // Atualiza apenas o arquivo em disco: o processo atual segue servindo os
      // bots e a versão nova entra no próximo reinício planejado do host.
      try { await controlWriteFile(slot, `/${file}`, supervisorSource(lang)); upgradeStaged = true; }
      catch (error) { console.warn("[SUPERVISOR] Atualização adiada:", error?.code || "HOST_WRITE_FAILED"); }
    }
    return { ok: true, file, binding: { matched: true, mode: "active-supervisor" }, bootMode: "already-running", heartbeat: active, upgradePending, upgradeStaged };
  }

  // Uma leitura isolada do arquivo de heartbeat pode falhar enquanto o Wings
  // processa a escrita seguinte. Não reconfigure o egg de um container ligado
  // até confirmar que o supervisor realmente parou.
  if (!active && !verifiedIdle) {
    const resources = await ptero.getResources(slot, 3000).catch(() => null);
    if (String(resources?.state || "").toLowerCase() === "running") {
      const recovered = await waitSupervisorReady(slot, lang, 5500);
      if (recovered.ok) {
        return { ok: true, file, binding: { matched: true, mode: "active-supervisor" }, bootMode: "already-running", heartbeat: recovered.heartbeat };
      }
    }
  }

  if (!verifiedIdle) await assertContainerAvailable(slot, lang);

  if (lang === "python") await preparePythonEggRequirements(slot);
  await ptero.writeFile(slot, `/${file}`, supervisorSource(lang));
  const resumed = verifiedIdle ? null : await readSupervisorHeartbeat(slot);
  if (supervisorHeartbeatFresh(resumed, lang)) {
    return { ok: true, file, binding: { matched: true, mode: "active-supervisor" }, bootMode: "already-running", heartbeat: resumed };
  }
  // A prova do egg ocioso já confirmou que o startup executa exatamente este
  // arquivo. Reconsultar /startup aqui cria outro ponto de falha na Enzonic.
  const binding = verifiedIdle
    ? { matched: true, changed: false, mode: "verified-idle-bootstrap" }
    : await ensureStartupBinding(slot, lang, file);

  let resources = verifiedIdle ? { state: "running" } : await ptero.getResources(slot, 3000).catch(() => ({ state: "unknown" }));
  let state = String(resources?.state || "unknown").toLowerCase();

  if (state === "running") {
    const live = verifiedIdle ? null : await readSupervisorHeartbeat(slot);
    if (supervisorHeartbeatFresh(live, lang)) {
      return { ok: true, file, binding, bootMode: "already-running", heartbeat: live };
    }

    // A rota Wings da Enzonic pode executar o comando no container já ligado.
    // Isso evita reiniciar todos os bots só para migrar/recuperar o supervisor.
    if (!verifiedIdle) try {
      if (live && Date.now() - Number(live.at || 0) < SUPERVISOR_STALE_MS) throw new Error("Supervisor anterior ativo; reinício necessário para atualizar.");
      await ptero.launchProjectCommand(slot, { language: lang, entrypoint: file });
      const commandReady = await waitSupervisorReady(slot, lang, 12000);
      if (commandReady.ok) {
        return { ok: true, file, binding, bootMode: "wings-command", heartbeat: commandReady.heartbeat };
      }
    } catch (error) {
      console.warn(`[VALTREX SUPERVISOR COMMAND] ${slot.provider}#${slot.slot}:`, error?.message || error);
    }

    if (!allowRestart) {
      const error = new Error("O servidor está ligado, mas o supervisor Valtrex não está executando.");
      error.code = "HOST_SUPERVISOR_NOT_RUNNING";
      throw error;
    }

    try {
      await ptero.powerAndWait(slot, "restart");
    } catch (error) {
      resources = await ptero.getResources(slot, 2600).catch(() => ({ state: "unknown" }));
      state = String(resources?.state || "unknown").toLowerCase();
      if (state !== "running") throw wrapPowerError(error, "restart", state);
    }
  } else {
    try {
      await ptero.powerAndWait(slot, "start");
    } catch (error) {
      resources = await ptero.getResources(slot, 2600).catch(() => ({ state: "unknown" }));
      state = String(resources?.state || "unknown").toLowerCase();
      if (state !== "running") throw wrapPowerError(error, "start", state);
    }
  }

  let ready = await waitSupervisorReady(slot, lang, verifiedIdle ? 45000 : 22000);
  if (!ready.ok && !verifiedIdle) {
    // Última tentativa sem reiniciar novamente: executa o supervisor explicitamente.
    try {
      await ptero.launchProjectCommand(slot, { language: lang, entrypoint: file });
      ready = await waitSupervisorReady(slot, lang, 12000);
    } catch (error) {
      console.warn(`[VALTREX SUPERVISOR FALLBACK] ${slot.provider}#${slot.slot}:`, error?.message || error);
    }
  }

  if (!ready.ok) {
    const error = new Error(
      "O container está ligado, mas o supervisor Valtrex não confirmou execução. O Manager não vai fingir que os bots estão online."
    );
    error.code = "HOST_SUPERVISOR_NOT_READY";
    throw error;
  }

  return { ok: true, file, binding, bootMode: "power", heartbeat: ready.heartbeat };
}

async function appFileExists(slot, appKey, file) {
  const filename = String(file || "").replace(/^\/+/, "");
  if (slot?.provider === "enzonic" && String(slot.deployTransport || "auto").toLowerCase() === "auto") {
    const remote = `${appDir(appKey)}/${filename}`;
    const directory = remote.slice(0, remote.lastIndexOf("/")) || "/";
    const basename = remote.slice(remote.lastIndexOf("/") + 1);
    const files = await controlListFiles(slot, directory);
    return files.some(item => item.name === basename && item.isFile !== false);
  }
  return ptero.remoteFileExists(slot, `${appDir(appKey)}/${filename}`);
}

async function hasExistingAppData(slot, key, manifest, listRemoteFiles = controlListFiles) {
  if (Object.prototype.hasOwnProperty.call(manifest?.apps || {}, key)) return true;
  try {
    // O endpoint de listagem de uma pasta inexistente na Enzonic pode expirar
    // em vez de retornar 404. A pasta pai permite descartar essa hipótese.
    const parent = await listRemoteFiles(slot, "/valtrex-apps");
    if (!parent.some(item => item.name === key && item.type === "directory")) return false;
    return (await listRemoteFiles(slot, appDir(key))).length > 0;
  } catch (error) {
    if (Number(error?.statusCode) === 404) return false;
    throw error;
  }
}

function preserveExistingData(localRoot) {
  const skipped = [];
  function walk(directory, relative = "") {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = relative ? `${relative}/${item.name}` : item.name;
      const full = path.join(directory, item.name);
      const normalized = name.replace(/\\/g, "/").toLowerCase();
      if (item.isDirectory()) {
        if (/^(?:node_modules|\.deps|\.lib|\.cache|\.pytest_cache|__pycache__|database\/uploads|assets\/uploads|database\/backups|backups)(?:\/|$)/.test(normalized)) {
          fs.rmSync(full, { recursive: true, force: true });
          skipped.push(name);
        } else walk(full, name);
      } else if (item.isFile() && (
        /^(?:\.env(?:\..*)?|config\.json|token\.json|manager_runtime\.json|carrinhos\.json|valtrex-health\.json|valtrex-startup-error\.json)$/.test(normalized) ||
        /^(?:database|databasejson)\/.*\.(?:json|sqlite3?|sqlite3-(?:wal|shm)|db|db-(?:wal|shm))$/.test(normalized) ||
        /\.(?:sqlite3?|sqlite3-(?:wal|shm)|db|db-(?:wal|shm))$/.test(normalized)
      )) {
        fs.rmSync(full, { force: true });
        skipped.push(name);
      }
    }
  }
  walk(localRoot);
  return skipped;
}

async function deploy(slot, zipPath, { appKey, language, entrypoint, ramMb = 0, ownerId = "" }) {
  const key = safeKey(appKey);
  const dir = appDir(key);
  const lang = normalizeLanguage(language);
  await assertContainerAvailable(slot, lang, { appKey: key });
  const main = String(entrypoint || (lang === "python" ? "bot.py" : "index.js")).replace(/^\/+/, "");
  if (!main || main.includes("\\") || main.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Arquivo principal inválido para hospedagem.");
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "valtrex-app-"));

  try {
    const source = new AdmZip(zipPath);
    const entries = source.getEntries();
    if (entries.length > 5000 || entries.reduce((sum, item) => sum + Number(item.header?.size || 0), 0) > 128 * 1048576) {
      throw new Error("Pacote da aplicação excede o limite seguro de arquivos ou tamanho.");
    }
    for (const entry of entries) {
      const name = String(entry.entryName || "");
      if (!name || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name) ||
          name.split("/").some((part) => part === "." || part === "..")) {
        throw new Error("Pacote contém caminho de arquivo inválido.");
      }
      if (((Number(entry.header?.fileAttr || 0) >>> 16) & 0o170000) === 0o120000) {
        throw new Error("Pacote contém link simbólico, que não é permitido.");
      }
    }
    source.extractAllTo(tmp, true);

    // Um reparo deve atualizar o código sem repor os JSONs vazios do template
    // sobre configurações, carrinhos e estoque já salvos pelo cliente.
    const existingManifest = await readManifest(slot);
    await enforceSingleOwner(slot, existingManifest, key, ownerId);
    // O manifesto pode ter sido perdido enquanto os dados remotos continuaram.
    const existingApp = await hasExistingAppData(slot, key, existingManifest);
    const preserved = existingApp ? preserveExistingData(tmp) : [];

    let uploadMode = "";
    let sftpError = null;
    let archiveError = null;
    const transport = String(slot?.deployTransport || process.env.ENZONIC_DEPLOY_TRANSPORT || "auto").trim().toLowerCase();

    const sftpReady = sftp.isConfigured(slot) && sftp.dependencyAvailable();
    if (transport === "sftp" && !sftpReady) {
      throw Object.assign(new Error("Transporte SFTP configurado, mas não está disponível neste slot."), {
        code: "HOST_FILE_TRANSPORT_UNAVAILABLE", transportCode: "SFTP_NOT_CONFIGURED",
      });
    }
    async function trySftp() {
      try {
        await sftp.uploadDirectory(slot, tmp, dir);
        uploadMode = "sftp";
      } catch (error) {
        sftpError = error;
        console.warn(`[VALTREX DEPLOY] SFTP ${slot.provider}#${slot.slot} falhou:`, error?.code || error?.name || "ERROR");
      }
    }

    // O painel XSystems desta instalação expõe recursos, mas não as rotas de
    // arquivos da Client API. Quando há autenticação SFTP, use-a diretamente.
    if (sftpReady && (transport === "sftp" || (slot.provider === "xsystem" && transport !== "api"))) await trySftp();

    // O modo explícito não autoriza usar a API como transporte alternativo.
    // Essa falha ocorre antes de atualizar o manifesto ou iniciar o processo.
    if (transport === "sftp" && !uploadMode) {
      throw Object.assign(new Error("O servidor SFTP não confirmou o envio dos arquivos."), {
        code: "HOST_FILE_TRANSPORT_UNAVAILABLE",
        transportCode: String(sftpError?.code || sftpError?.name || "SFTP_UPLOAD_FAILED"),
      });
    }

    if (!uploadMode) {
      try {
        await ptero.uploadDirectoryAsArchive(slot, tmp, dir);
        uploadMode = "api-archive";
      } catch (error) {
        archiveError = error;
        if (sftpReady && transport !== "api" && !sftpError) await trySftp();
        if (uploadMode) {
          // O upload SFTP único foi confirmado; não inicia a cascata de PUTs.
        } else if (slot.provider === "xsystem" && Number(error?.statusCode || error?.status) === 404) {
          throw Object.assign(new Error("API de arquivos XSystems indisponível (HTTP 404). Configure a senha/chave SFTP para este slot."), { code: "HOST_FILE_TRANSPORT_MISSING" });
        } else if (error?.transient || [401, 403, 429, 500, 502, 503, 504].includes(Number(error?.statusCode || error?.status))) {
          throw error; // Não tentar centenas de gravações após falha incerta.
        } else {
          console.warn(`[VALTREX DEPLOY] Arquivo compactado indisponível em ${slot.provider}#${slot.slot}; tentando transferência direta:`, error?.code || error?.name || "ERROR");
        }
      }
    }

    if (!uploadMode) {
      try {
        await ptero.uploadDirectoryFromLocal(slot, tmp, dir);
        uploadMode = "api-direct";
      } catch (apiError) {
        const error = new Error(
          `Falha ao enviar arquivos para ${slot.provider}#${slot.slot}. ` +
          `${sftpError ? `SFTP: ${String(sftpError.message || sftpError).slice(0, 220)}. ` : ""}` +
          `${archiveError ? `ZIP: ${String(archiveError.message || archiveError).slice(0, 220)}. ` : ""}` +
          `API: ${String(apiError.message || apiError).slice(0, 260)}`
        );
        error.code = "HOST_UPLOAD_FAILED";
        error.sftpCause = sftpError || undefined;
        error.apiCause = apiError;
        throw error;
      }
    }

    const exists = await appFileExists(slot, key, main).catch(() => false);
    if (!exists) {
      const error = new Error(`Upload ${uploadMode} terminou, mas ${dir}/${main} não apareceu no servidor.`);
      error.code = "HOST_UPLOAD_NOT_CONFIRMED";
      throw error;
    }

    // O contêiner pode ter sido iniciado por outro processo durante o upload.
    // Reconfirme antes de adicionar a aplicação ao manifesto de execução.
    const availability = await assertContainerAvailable(slot, lang, { appKey: key });

    // O manifesto vem ANTES do start do container. Assim, se o host estava
    // desligado, o supervisor já encontra o bot assim que o terminal abre.
    let hadManagedApps = false;
    await withKeyLock(manifestLockKey(slot), async () => {
      const manifest = await readManifest(slot);
      await enforceSingleOwner(slot, manifest, key, ownerId);
      // Já existe aplicação neste contêiner: uma falha de heartbeat durante
      // o novo deploy não autoriza reiniciar as demais aplicações.
      hadManagedApps = Object.keys(manifest.apps).length > 0;
      manifest.apps[key] = {
        ...(manifest.apps[key] || {}),
        ownerId: validDiscordOwner(ownerId) || manifest.apps[key]?.ownerId,
        desired: "running",
        entrypoint: main,
        runtime: lang,
        ramMb: Math.max(0, Number(ramMb || manifest.apps[key]?.ramMb || 0)),
        generation: Date.now(),
        startRequestedAt: Date.now(),
        deployedAt: Date.now(),
        updatedAt: Date.now(),
        uploadMode,
      };
      await writeManifest(slot, manifest);
    });

    try {
      const supervisor = await ensureSupervisor(slot, lang, {
        idleBootstrapProof: availability.idleBootstrapProof,
        allowRestart: !hadManagedApps,
      });
      queueRegistryMirror(slot, key, { ownerId, desired: "running", runtime: lang, entrypoint: main, generation: Date.now() }, { state: "starting" });
      return { ok: true, appKey: key, appDir: dir, supervisor, uploadMode, preserved };
    } catch (error) {
      error.uploadCompleted = true;
      error.uploadMode = uploadMode;
      error.appKey = key;
      error.appDir = dir;
      throw error;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function action(slot, appKey, actionName, entrypoint) {
  if (!["start", "restart", "stop"].includes(actionName)) {
    throw Object.assign(new Error("Ação de hospedagem inválida."), { code: "HOST_ACTION_INVALID" });
  }
  const key = safeKey(appKey);
  const requestedAt = Date.now();
  const current = await withKeyLock(manifestLockKey(slot), async () => {
    const manifest = await readManifest(slot);
    if (!manifest.apps[key] && actionName === "stop") {
      throw Object.assign(new Error("Aplicação ausente do manifesto; nenhum processo foi alterado."), { code: "HOST_APP_NOT_FOUND" });
    }
    if (!manifest.apps[key] && slot?.provider === "enzonic") {
      throw Object.assign(new Error("Aplicação ausente do manifesto; use o provisionamento autorizado antes de iniciar."), { code: "HOST_APP_NOT_FOUND" });
    }
    const app = manifest.apps[key] || {
      entrypoint: String(entrypoint || "index.js").replace(/^\/+/, ""),
    };
    if (entrypoint) app.entrypoint = String(entrypoint).replace(/^\/+/, "");
    app.runtime = app.runtime || (String(app.entrypoint).endsWith(".py") ? "python" : "javascript");
    let recoverFailedStart = false;
    if (actionName === "start" && app.desired === "running" && app.generation) {
      try {
        const state = JSON.parse(await readAppFile(slot, key, ".valtrex-supervisor-state.json"));
        recoverFailedStart = (!state.generation || String(state.generation) === String(app.generation)) &&
          ["error", "exited", "offline"].includes(String(state.state || "").toLowerCase());
      } catch {}
    }
    if (actionName === "stop") app.desired = "stopped";
    else {
      const wasRunning = app.desired === "running";
      app.desired = "running";
      if (actionName === "restart" || !wasRunning || !app.generation || recoverFailedStart) {
        // O heartbeat antigo não prova que a nova geração conectou ao Discord.
        const now = Date.now();
        const previousGeneration = Number(app.generation || 0);
        app.generation = Number.isSafeInteger(previousGeneration) ? Math.max(now, previousGeneration + 1) : now;
        app.startRequestedAt = now;
      }
    }
    app.updatedAt = Date.now();
    manifest.apps[key] = app;
    await writeManifest(slot, manifest);
    return app;
  });

  if (actionName === "stop") {
    // Confirmar o processo evita marcar plano vencido como desligado enquanto
    // o supervisor não conseguiu ler o manifesto.
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      const supervisor = await readSupervisorHeartbeat(slot);
      if (supervisorHeartbeatFresh(supervisor, current.runtime) && Array.isArray(supervisor.apps) && !supervisor.apps.includes(key)) {
        queueRegistryMirror(slot, key, current, { state: "offline" });
        return { ok: true, state: "offline", confirmedBy: "supervisor" };
      }
      try {
        const state = JSON.parse(await readAppFile(slot, key, ".valtrex-supervisor-state.json"));
        if (state.state === "offline" && Number(state.at || 0) >= requestedAt - 1000) {
          queueRegistryMirror(slot, key, current, { state: "offline" });
          return { ok: true, state: "offline", confirmedBy: "process" };
        }
      } catch {}
      const host = await ptero.getResources(slot, 2600).catch(() => null);
      if (["offline", "stopped"].includes(String(host?.state || "").toLowerCase())) {
        queueRegistryMirror(slot, key, current, { state: "offline" });
        return { ok: true, state: "offline", confirmedBy: "host" };
      }
      await new Promise(resolve => setTimeout(resolve, 650));
    }
    const error = new Error("O supervisor não confirmou que o processo foi desligado. O Manager tentará novamente; verifique os logs da hospedagem.");
    error.code = "HOST_STOP_UNCONFIRMED";
    throw error;
  }

  // START/RESTART de um bot só altera sua geração no manifesto. Nunca use
  // power restart do servidor compartilhado para cumprir uma ação individual.
  const supervisor = await ensureSupervisor(slot, current.runtime, { allowRestart: false });
  queueRegistryMirror(slot, key, current, { state: "starting" });
  return { ok: true, state: "starting", generation: current.generation, supervisor };
}

async function setRamBudget(slot, appKey, ramMb) {
  const value = Number(ramMb);
  if (!Number.isInteger(value) || value < 64 || value > 131072) throw new Error("RAM deve ser inteira, entre 64 e 131072 MB.");
  const key = safeKey(appKey);
  return withKeyLock(manifestLockKey(slot), async () => {
    const manifest = await readManifest(slot);
    if (!manifest.apps[key]) throw new Error("Aplicação não encontrada no supervisor; nenhum limite foi alterado.");
    manifest.apps[key].ramMb = value;
    await writeManifest(slot, manifest);
    return { ramMb: value, mode: "rss-watchdog", requiresSupervisorVersion: SUPERVISOR_VERSION };
  });
}

async function readAppFile(slot, appKey, file) {
  return controlReadFile(slot, `${appDir(appKey)}/${String(file || "").replace(/^\/+/, "")}`, 5500);
}

async function deleteAppFile(slot, appKey, file) {
  const key = safeKey(appKey);
  const target = `valtrex-apps/${key}/${String(file || "").replace(/^\/+/, "")}`;
  return ptero.deletePath(slot, target);
}

async function deleteManagedApp(slot, appKey) {
  // Cada bot ocupa somente sua pasta no servidor compartilhado. Nunca apagar
  // o diretório valtrex-apps inteiro nem alterar o manifesto de outro bot.
  const key = safeKey(appKey);
  if (key !== String(appKey) || (!/^\d{15,22}$/.test(key) &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key))) {
    throw new Error("ID de aplicação inválido para exclusão.");
  }
  await action(slot, key, "stop");
  return withKeyLock(manifestLockKey(slot), async () => {
    const manifest = await readManifest(slot);
    if (!Object.prototype.hasOwnProperty.call(manifest.apps, key)) {
      throw new Error("Aplicação ausente do manifesto; exclusão automática suspensa.");
    }
    const previous = manifest.apps[key];
    delete manifest.apps[key];
    await writeManifest(slot, manifest);
    try {
      await ptero.deletePath(slot, `valtrex-apps/${key}`);
    } catch (error) {
      // A pasta permanece recuperável caso a API de arquivos falhe. O próximo
      // ciclo repetirá somente esta exclusão, sem perder o registro local.
      manifest.apps[key] = { ...previous, desired: "stopped", updatedAt: Date.now() };
      await writeManifest(slot, manifest);
      throw error;
    }
    return { ok: true, deleted: true };
  });
}

async function status(slot, appKey, { botId = "", nonce = null, skipRegistry = false } = {}) {
  const key = safeKey(appKey);
  const manifest = await readManifest(slot);
  const app = manifest.apps?.[key];
  if (!app || app.desired !== "running") return { state: "offline" };
  const observed = (state) => {
    if (!skipRegistry) queueRegistryMirror(slot, key, app, state);
    return state;
  };

  const supervisor = await readSupervisorHeartbeat(slot);
  const supervisorReady = supervisorHeartbeatFresh(supervisor, app.runtime || (String(app.entrypoint).endsWith(".py") ? "python" : "javascript"));
  let processState = null;
  try {
    const state = JSON.parse(await readAppFile(slot, key, ".valtrex-supervisor-state.json"));
    if (Date.now() - Number(state.at || 0) < SUPERVISOR_STALE_MS) processState = state;
  } catch {}
  if (processState && Number(app.startRequestedAt || 0) > 0 &&
      Number(processState.at || 0) < Number(app.startRequestedAt)) processState = null;
  if (processState?.generation && String(processState.generation) !== String(app.generation || 0)) processState = null;
  if (processState && ["error", "exited"].includes(String(processState.state || "").toLowerCase())) {
    return observed({ state: "error", reason: String(processState.error || processState.state || "process_exited").slice(0, 300) });
  }
  if (processState && String(processState.state || "").toLowerCase() === "installing") {
    return observed({ state: "installing", reason: "installing_dependencies" });
  }
  if (supervisorReady && Array.isArray(supervisor.apps) && !supervisor.apps.includes(key)) {
    return observed({ state: "starting", reason: "process_not_started" });
  }

  try {
    // O instrumentador R19 grava o arquivo visível sem ponto. Mantemos fallback
    // para o nome legado para não quebrar bots antigos já hospedados.
    let raw = "";
    try { raw = await readAppFile(slot, key, "valtrex-health.json"); }
    catch { raw = await readAppFile(slot, key, ".valtrex-health.json"); }
    const heartbeat = botHealth.parseHeartbeat(raw);
    const generationReady = !app.startRequestedAt || (processState?.generation &&
      String(processState.generation) === String(app.generation || 0) &&
      ["starting", "running"].includes(String(processState.state || "").toLowerCase()));
    const pidReady = !app.startRequestedAt || !processState?.pid || !heartbeat?.pid ||
      String(processState.pid) === String(heartbeat.pid);
    if (supervisorReady && generationReady && pidReady &&
        botHealth.checkHeartbeat(raw, botId, { nonce, after: Number(app.startRequestedAt || 0) })) {
      return observed({ state: "running", heartbeat });
    }
  } catch {}
  if (!supervisorReady) {
    return observed({ state: "starting", reason: "supervisor_not_ready" });
  }
  return observed({ state: "starting", reason: "waiting_discord" });
}

module.exports = {
  supervisorSource,
  setRamBudget,
  safeKey,
  appDir,
  appFileExists,
  hasExistingAppData,
  deploy,
  action,
  readAppFile,
  deleteAppFile,
  deleteManagedApp,
  status,
  ensureSupervisor,
  preparePythonEggRequirements,
  readSupervisorHeartbeat,
  assertContainerAvailable,
  waitSupervisorReady,
};
