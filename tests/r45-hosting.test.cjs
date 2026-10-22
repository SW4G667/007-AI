'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm'),{createRequire}=require('module');
function load(relative,overrides,extra={}){const file=path.resolve(__dirname,'..',relative),actual=createRequire(file),module={exports:{}};vm.runInNewContext(fs.readFileSync(file,'utf8'),{require:n=>Object.hasOwn(overrides,n)?overrides[n]:actual(n),module,process,Buffer,console,AbortController,URL,URLSearchParams,ArrayBuffer,setTimeout,clearTimeout,__dirname:path.dirname(file),...extra},{filename:file});return module.exports}
function ptero(sftp,fetch){return load('src/functions/pterodactyl.js',{'./sftpTransport.js':{isConfigured:()=>true,dependencyAvailable:()=>true,...sftp},'./providerFetch.js':fetch,'./secrets.js':{get:(_k,f)=>f}})}
const slot={provider:'enzonic',slot:1,serverId:'server',serverUuid:'uuid',base:'https://example.invalid',token:'fake',deployTransport:'auto'};
test('Enzonic lê runtime por SFTP sem depender do HTTP do painel',async()=>{let api=0;const p=ptero({readText:async(_s,name)=>{assert.equal(name,'/valtrex-apps/a/manager_runtime.json');return '{"ok":true}'}},async()=>{api++;throw Error('não deveria conectar')});assert.equal(await p.readFile(slot,'valtrex-apps/a/manager_runtime.json'),'{"ok":true}');assert.equal(api,0)});
test('Enzonic grava binário correto em caminho absoluto e não perde bytes',async()=>{let sent;const p=ptero({writeFiles:async(_s,files)=>{sent=files;return 1}},()=>{throw Error('API não deveria ser usada')});const bytes=Buffer.from([0,255,10,23]);await p.writeFileBuffer(slot,'valtrex-apps/a/banner.png',bytes);assert.equal(sent[0].path,'/valtrex-apps/a/banner.png');assert.deepEqual(sent[0].data,bytes)});
test('SFTP indisponível usa API uma vez e evita repetir conexão SFTP por 60s',async()=>{let attempts=0,api=0;const p=ptero({readText:async()=>{attempts++;throw Error('connection refused')}},async()=>{api++;return {ok:true,headers:new Map(),text:async()=> 'runtime'}});assert.equal(await p.readFile(slot,'a.py'),'runtime');assert.equal(await p.readFile(slot,'b.py'),'runtime');assert.equal(attempts,1);assert.equal(api,2)});
test('arquivo inexistente e disco cheio não viram runtime vazio nem fallback destrutivo',async()=>{let api=0;const noApi=()=>{api++;throw Error('no')};const p=ptero({readText:async()=>{throw Object.assign(Error('no such file'),{code:2})},writeFiles:async()=>{throw Error('ENOSPC')}},noApi);await assert.rejects(p.readFile(slot,'missing.py'),e=>e.statusCode===404);await assert.rejects(p.writeFile(slot,'x.py','code'),/ENOSPC/);await assert.rejects(p.writeFile(slot,'../config.json','code'),/Caminho/);assert.equal(api,0)});
test('painel HTML com HTTP200 é rejeitado como conteúdo de arquivo',async()=>{const p=ptero({},async()=>({ok:true,headers:new Map([['content-type','text/html']]),text:async()=>'<html><body>Login</body></html>'}));await assert.rejects(p.readFile({...slot,deployTransport:'api'},'x.py'),/HTML|502/)});
test('429 diário: chamadas concorrentes da mesma credencial não continuam consumindo cota',async()=>{let requests=0;const host=load('src/functions/shardcloud.js',{axios:{create:()=>({request:async()=>{requests++;return {status:429,headers:{'retry-after':'7200'},data:{message:'Daily API request limit exceeded'}}}})},'./secrets.js':{get:(_k,f)=>f}});const results=await Promise.allSettled([host.getStatus('a',{token:'fake'}),host.getStatus('b',{token:'fake'})]);assert.equal(requests,1);assert.equal(results[0].reason.status,429);assert.equal(results[1].reason.code,'SHARDCLOUD_COOLDOWN');assert.ok(host.cooldownInfo('fake').remainingMs>7100000);assert.equal(host.cooldownInfo('different'),null)});
test('owner é relido do .env e usuários estranhos continuam recusados',()=>{let content='OWNER_ID="<@!123456789012345678>"\n';const auth=load('src/functions/adminAuth.js',{fs:{readFileSync:file=>String(file).endsWith('.env')?content:'{}'},'./databases.js':{geral:{get:()=>null},perms:{has:()=>false,all:()=>[]}}},{process:{env:{}}});assert.equal(auth.isAdminUser('123456789012345678'),true);assert.equal(auth.isAdminUser('222222222222222222'),false);content='OWNER_IDS=["222222222222222222", "333333333333333333"]\n';assert.equal(auth.isAdminUser('123456789012345678'),false);assert.equal(auth.isAdminUser('333333333333333333'),true)});
function fakeSftp({failWrite=false,corrupt=false}={}){
 const files=new Map([['/valtrex-apps/client/bot.py',Buffer.from('bot antigo')],['/valtrex-apps/client/modules/x.py',Buffer.from('modulo antigo')],['/valtrex-apps/client/.revision',Buffer.from('old')]]);
 class Client{
  async connect(){} async end(){} async mkdir(){} async exists(p){return files.has(p)?'-':[...files.keys()].some(name=>name.startsWith(p.replace(/\/$/,'')+'/'))?'d':false}
  async list(p){return [...files.keys()].filter(name=>name.startsWith(p.replace(/\/$/,'')+'/')).map(name=>({name:path.posix.basename(name),type:'-',size:files.get(name).length}))}
  async delete(p){files.delete(p)}
  async get(p){if(!files.has(p))throw Object.assign(Error('No such file'),{code:2});return corrupt&&p.includes('.valtrex-stage-')?Buffer.from('corrompido'):files.get(p)}
  async put(data,p){if(failWrite&&p.includes('/modules/'))throw Error('ENOSPC');files.set(p,Buffer.from(data))}
  async posixRename(a,b){if(!files.has(a))throw Error('missing staged file');files.set(b,files.get(a));files.delete(a)}
  async rmdir(p){for(const name of files.keys())if(name.startsWith(p+'/'))files.delete(name)}
 }
 const sftp=load('src/functions/sftpTransport.js',{'ssh2-sftp-client':Client});return {files,sftp};
}
const sftpSlot={provider:'enzonic',slot:1,sftpHost:'example.invalid',sftpUsername:'dummy',sftpPassword:'dummy'};
const payload=[{path:'/valtrex-apps/client/bot.py',data:Buffer.from('bot novo')},{path:'/valtrex-apps/client/modules/x.py',data:Buffer.from('modulo novo')}];
test('SFTP limita a conexão pendente e fecha uma sessão que conclui tarde', {timeout:8000}, async()=>{
 let active=false, closes=0;
 class SlowClient {
  constructor(){this.client={end(){active=false;closes++},destroy(){active=false;closes++}}}
  connect(){return new Promise(resolve=>setTimeout(()=>{active=true;resolve()},5200))}
  async end(){active=false;closes++}
  async exists(){return 'd'}
 }
 const sftp=load('src/functions/sftpTransport.js',{'ssh2-sftp-client':SlowClient},{process:{env:{...process.env,ENZONIC_SFTP_CONNECT_TIMEOUT_MS:'2500'}}});
 const started=Date.now();
 await assert.rejects(sftp.exists(sftpSlot,'/'),error=>error.code==='SFTP_CONNECT_TIMEOUT');
 assert.ok(Date.now()-started<5800,'a negociação não deve esperar indefinidamente');
 await new Promise(resolve=>setTimeout(resolve,350));
 assert.equal(active,false,'conexão concluída após timeout precisa ser encerrada');
 assert.ok(closes>=2);
});
for(const mode of ['failWrite','corrupt'])test(`SFTP ${mode}: erro antes da troca preserva código e marcador anteriores`,async()=>{
 const {files,sftp}=fakeSftp({[mode]:true});await assert.rejects(sftp.syncFiles(sftpSlot,payload,'/valtrex-apps/client/.revision','new'));
 assert.equal(files.get('/valtrex-apps/client/bot.py').toString(),'bot antigo');assert.equal(files.get('/valtrex-apps/client/modules/x.py').toString(),'modulo antigo');assert.equal(files.get('/valtrex-apps/client/.revision').toString(),'old');assert.equal([...files.keys()].some(k=>k.includes('.valtrex-stage-')),false);
});
test('SFTP confirma todos os temporários, troca código e grava marcador por último',async()=>{const {files,sftp}=fakeSftp();assert.equal(await sftp.syncFiles(sftpSlot,payload,'/valtrex-apps/client/.revision','new'),2);assert.equal(files.get('/valtrex-apps/client/bot.py').toString(),'bot novo');assert.equal(files.get('/valtrex-apps/client/.revision').toString(),'new');assert.equal(await sftp.syncFiles(sftpSlot,payload,'/valtrex-apps/client/.revision','new'),0)});
test('XSystems confirma, lista e exclui arquivo por SFTP quando Client API de arquivos responde 404',async()=>{
 const {files,sftp}=fakeSftp();let api=0;
 const host=ptero(sftp,async()=>{api++;throw Error('API de arquivos indisponível')});
 const x={...sftpSlot,provider:'xsystem',serverId:'7332630d',serverUuid:'7332630d',deployTransport:'sftp'};
 assert.equal(await host.remoteFileExists(x,'valtrex-apps/client/bot.py'),true);
 assert.ok((await host.listFiles(x,'/valtrex-apps/client')).some(item=>item.name==='bot.py'));
 await host.deletePath(x,'valtrex-apps/client/bot.py');
 assert.equal(files.has('/valtrex-apps/client/bot.py'),false);
 assert.equal(api,0);
});
test('credencial XSystems explícita no env prevalece sobre registro antigo',()=>{
 const env={XSYSTEM_1_API_BASE:'https://panel.example',XSYSTEM_1_API_TOKEN:'updated-fixture',XSYSTEM_1_SERVER_ID:'7332630d',XSYSTEM_1_RUNTIME:'javascript'};
 const host=load('src/functions/pterodactyl.js',{'./secrets.js':{get:(key,fallback)=>key.endsWith('.token')?'stale-fixture':fallback},'./providerFetch.js':async()=>{}},{process:{env}});
 const slot=host.getSlots('xsystem')[0];
 assert.equal(slot.token,'updated-fixture');
 assert.equal(slot.runtime,'javascript');
});
test('contêiner ligado sem supervisor confirmado recusa alteração em Enzonic e XSystems',async()=>{
 const shared=load('src/functions/sharedPteroApps.js',{'./pterodactyl.js':{
  getResources:async()=>({state:'running'}),
  listFiles:async()=>[],
  readFile:async()=>{throw Object.assign(Error('arquivo ausente'),{statusCode:404})},
 }});
 for(const provider of ['enzonic','xsystem']){
  await assert.rejects(shared.assertContainerAvailable({provider,slot:1},provider==='enzonic'?'python':'javascript'),error=>error.code==='HOST_OCCUPIED_BY_OTHER_PROCESS');
 }
});
test('contêiner desligado ou com supervisor confirmado pode receber bot',async()=>{
 let state='offline';
 const shared=load('src/functions/sharedPteroApps.js',{'./pterodactyl.js':{
  getResources:async()=>({state}),
  listFiles:async()=>[{name:'.valtrex-supervisor-heartbeat.json',type:'file',isFile:true}],
  readFile:async()=>JSON.stringify({at:Date.now(),version:12,runtime:'python',apps:[]}),
 }});
 assert.equal((await shared.assertContainerAvailable({provider:'enzonic',slot:1},'python')).state,'offline');
 state='running';
 assert.equal((await shared.assertContainerAvailable({provider:'enzonic',slot:1},'python')).state,'running');
});
const ENZONIC_IDLE_FIXTURE='import time\nprint("[Enzonic] Discord.py Bot server ready. Upload your bot files to begin!", flush=True)\nwhile True:\n    time.sleep(3600)\n';
const ENZONIC_ROOT_METADATA_FIXTURE=[
 {name:'.enzonic-install-outcome-ec518fa164f4c313562fb8d387002bc10a88ed09dd67b693',type:'file',isFile:true,size:0},
 {name:'.valtrex-legacy-requirements-0123456789abcdef.txt',type:'file',isFile:true,size:0},
];
function idleBootstrapFixture({content=ENZONIC_IDLE_FIXTURE,manifest=false,startup='python3 .valtrex-supervisor.py',extra=[]}={}){
 const reads=[];
 const root=[{name:'.valtrex-supervisor.py',type:'file',isFile:true,size:Buffer.byteLength(content)},...ENZONIC_ROOT_METADATA_FIXTURE,...extra];
 if(manifest)root.push({name:'.valtrex-supervisor.json',type:'file',isFile:true});
 const shared=load('src/functions/sharedPteroApps.js',{'./pterodactyl.js':{
  getResources:async()=>({state:'running'}),
  listFiles:async(_slot,directory)=>directory==='/'?root:[],
  readFile:async(_slot,file)=>{reads.push(file);if(file==='/.valtrex-supervisor.py')return content;throw Error('leitura inesperada: '+file)},
  getStartup:async()=>startup?{startup_command:startup}:null,
 }});
 return {shared,reads};
}
test('Enzonic aceita apenas o stub ocioso exato confirmado pelo startup',async()=>{
 const {shared,reads}=idleBootstrapFixture();
 const result=await shared.assertContainerAvailable({provider:'enzonic',slot:1,serverId:'example'},'python');
 assert.equal(result.state,'running');
 assert.equal(result.idleBootstrapProof.provider,'enzonic');
 assert.deepEqual(reads,['/.valtrex-supervisor.py']);
});
test('Enzonic recusa arquivo de mesmo tamanho com conteúdo diferente',async()=>{
 const content=ENZONIC_IDLE_FIXTURE.replace('Bot server ready','Bot server reAdy');
 assert.equal(Buffer.byteLength(content),Buffer.byteLength(ENZONIC_IDLE_FIXTURE));
 const {shared}=idleBootstrapFixture({content});
 await assert.rejects(shared.assertContainerAvailable({provider:'enzonic',slot:1},'python'),error=>error.code==='HOST_OCCUPIED_BY_OTHER_PROCESS');
});
test('Enzonic recusa o stub se existir manifesto de aplicações',async()=>{
 const {shared,reads}=idleBootstrapFixture({manifest:true});
 await assert.rejects(shared.assertContainerAvailable({provider:'enzonic',slot:1},'python'),error=>error.code==='HOST_OCCUPIED_BY_OTHER_PROCESS');
 assert.deepEqual(reads,[]);
});
for(const name of ['bot.py','config.json'])test(`Enzonic recusa stub ocioso quando ${name} existe na raiz`,async()=>{
 const {shared}=idleBootstrapFixture({extra:[{name,type:'file',isFile:true,size:10}]});
 await assert.rejects(shared.assertContainerAvailable({provider:'enzonic',slot:1},'python'),error=>error.code==='HOST_OCCUPIED_BY_OTHER_PROCESS');
});
test('Enzonic recusa migrar o stub sem confirmação do comando de startup',async()=>{
 const {shared}=idleBootstrapFixture({startup:''});
 await assert.rejects(shared.assertContainerAvailable({provider:'enzonic',slot:1},'python'),error=>error.code==='HOST_STARTUP_UNVERIFIED');
});
test('ausência de manifesto é confirmada pela listagem sem ler arquivo ausente',async()=>{
 const {shared,reads}=idleBootstrapFixture({extra:[{name:'valtrex-apps',type:'directory',isFile:false}]});
 const result=await shared.assertContainerAvailable({provider:'enzonic',slot:1},'python');
 assert.ok(result.idleBootstrapProof);
 assert.deepEqual(reads,['/.valtrex-supervisor.py']);
});
test('sincronização de emojis respeita Retry-After sem repetir chamadas bloqueadas',async()=>{
 const os=require('os'),root=fs.mkdtempSync(path.join(os.tmpdir(),'vtx-emojis-'));try{fs.mkdirSync(path.join(root,'assets'));fs.copyFileSync(path.join(__dirname,'../database/emojis/assets/settings.png'),path.join(root,'assets/settings.png'));let calls=0;const {syncEmojis}=require('../src/functions/emojis');const options={assetsPath:path.join(root,'assets'),dbPath:path.join(root,'emojis.json'),statePath:path.join(root,'state.json'),guildId:'222222222222222222',request:async()=>{calls++;return {status:429,headers:{'retry-after':'120'},body:{retry_after:120}}}};await assert.rejects(syncEmojis('unique-dummy-rate-token','123456789012345678',options),/429/);await assert.rejects(syncEmojis('unique-dummy-rate-token','123456789012345678',options),/429/);assert.equal(calls,1)}finally{fs.rmSync(root,{recursive:true,force:true})}
});
for(const provider of ['shardcloud','enzonic'])test(`runtime ${provider}: timeout de leitura não sobrescreve configuração nem reinicia`,async()=>{
 let writes=0,restarts=0;const info={idproduto:'safe-robux',provedor:provider,profileKey:'robux'};const error=Object.assign(Error('Timeout ao ler runtime.'),{status:504});const noWrite=async()=>{writes++};
 const profiles=load('src/functions/managedProfiles.js',{
  './databases.js':{infoapps:{get:()=>info,set:()=>{},delete:()=>{}},geral:{get:()=>null},produto:{get:()=>null},expiracao:{get:()=>null}},
  './shardcloud.js':{getTokenForSlot:()=>({token:'dummy'}),readFile:async()=>{throw error},writeFile:noWrite,setStatus:async()=>{restarts++}},
  './pterodactyl.js':{PROVIDERS:['enzonic'],slotBy:()=>({provider:'enzonic',slot:2}),writeFile:noWrite},
  './sharedPteroApps.js':{assertContainerAvailable:async()=>{},readAppFile:async()=>{throw error},action:async()=>{restarts++},appDir:id=>'/valtrex-apps/'+id},
  './sftpTransport.js':{},
 });await assert.rejects(profiles.syncManagedProfile('app'),/Timeout/);assert.equal(writes,0);assert.equal(restarts,0);
});
