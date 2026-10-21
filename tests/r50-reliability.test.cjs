'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const {createRequire}=require('node:module');
function load(file,overrides={}) {
 const absolute=path.resolve(__dirname,'..',file), actual=createRequire(absolute), module={exports:{}};
 vm.runInNewContext(fs.readFileSync(absolute,'utf8'),{require:n=>Object.hasOwn(overrides,n)?overrides[n]:actual(n),module,process,Buffer,console,AbortController,setTimeout,clearTimeout,__dirname:path.dirname(absolute)});
 return module.exports;
}
const slot={provider:'enzonic',serverId:'test',base:'https://host.invalid',token:'test-secret',deployTransport:'api'};
function response(status,body='',headers={}) {return {ok:status>=200&&status<300,status,headers:new Map(Object.entries(headers)),text:async()=>body};}
function ptero(fetch){return load('src/functions/pterodactyl.js',{'./providerFetch.js':fetch});}

test('D1 500: GET repete uma vez, recupera e nunca repete POST',async()=>{
 let calls=0; const p=ptero(async()=>++calls===1?response(500,'SQL private detail'):response(200,'{"attributes":{"current_state":"running"}}'));
 assert.equal((await p.getResources(slot)).state,'running');assert.equal(calls,2);
 calls=0; const bad=ptero(async()=>{calls++;return response(500,'SQL password=secret internal database URL')});
 await assert.rejects(bad.writeFile(slot,'probe.txt','content'),e=>e.code==='HOST_PROVIDER_UNAVAILABLE'&&e.statusCode===500&&!/secret|database|SQL/.test(e.message));
 assert.equal(calls,1);
 await assert.rejects(bad.getResources(slot),e=>e.status===500); assert.equal(calls,3);
});
test('401, 403, 404 e 429 não são repetidos; Retry-After é preservado',async()=>{
 for(const status of [401,403,404,429]){let calls=0;const p=ptero(async()=>{calls++;return response(status,'private',{ 'retry-after':'60'})});
 await assert.rejects(p.getResources(slot),e=>e.status===status&&e.retryAfter==='60');assert.equal(calls,1);}
});
test('leitura de JSON remoto preserva texto e erros não expõem corpo interno',async()=>{
 const text='{"token":"synthetic"}\n';assert.equal(await ptero(async()=>response(200,text)).readFile(slot,'config.json'),text);
 await assert.rejects(ptero(async()=>response(500,'internal private URL SQL')).readFile(slot,'config.json'),e=>e.status===500&&!/private|SQL/.test(e.message));
});
test('troca de token acessa somente a pasta da aplicação, inclusive configs e listagem',async()=>{
 const accesses=[];
 const remote={listFiles:async(_s,dir)=>{accesses.push(dir);return [{path:dir+'/config.json',name:'config.json'}]},readFile:async(_s,f)=>{accesses.push(f);return 'config'},writeFile:async(_s,f)=>accesses.push(f),deletePath:async(_s,f)=>accesses.push(f)};
 const a=load('src/functions/managedAppFiles.js',{'./pterodactyl.js':remote});
 const files=await a.list(slot,'bot-a','/configs');assert.equal(files[0].path,'/configs/config.json');
 await a.read(slot,'bot-a',files[0].path);await a.write(slot,'bot-b','/config.json','new');await a.remove(slot,'bot-b','/.old');
 assert.deepEqual(accesses,['/valtrex-apps/bot-a/configs','/valtrex-apps/bot-a/configs/config.json','/valtrex-apps/bot-b/config.json','/valtrex-apps/bot-b/.old']);
 for(const f of ['../bot-b/config.json','a/../../config.json','a\\b','a\0b']) assert.throws(()=>a.appPath('bot-a',f),/inválido/);
});
const tokens=require('../src/functions/managedTokenUpdate.js');
test('token recusado pelo Discord não modifica arquivos nem banco nem reinicia',async()=>{
 let writes=0;await assert.rejects(tokens.replaceManagedToken({token:'synthetic',validate:t=>tokens.validateDiscordBotToken(t,async()=>({status:401,ok:false})),patch:()=>writes++,persist:()=>writes++,restart:()=>writes++}),e=>e.code==='DISCORD_TOKEN_INVALID');assert.equal(writes,0);
});
test('troca valida bot real, grava antes de reiniciar e reporta reinício pendente',async()=>{
 const identity=await tokens.validateDiscordBotToken('synthetic',async()=>({status:200,ok:true,json:async()=>({id:'123456789012345678',bot:true})}));
 for(const runtime of [{ok:true},{ok:false,pending:true},null]){
 const order=[];const result=await tokens.replaceManagedToken({token:'synthetic',validate:async()=>{order.push('validate');return identity},patch:async()=>{order.push('patch');return {}},persist:async({identity:i})=>{assert.equal(i.id,identity.id);order.push('persist')},restart:async()=>{order.push('restart');if(runtime===null)throw Error('unavailable');return runtime}});
 assert.deepEqual(order,['validate','patch','persist','restart']);assert.equal(result.restartConfirmed,runtime?.ok===true);
 }
 await assert.rejects(tokens.validateDiscordBotToken('synthetic',async()=>({ok:true,status:200,json:async()=>({id:'123456789012345678',bot:false})})),e=>e.code==='DISCORD_TOKEN_INVALID');
});
test('falha de gravação não persiste token novo nem reinicia',async()=>{
 let sideEffects=0;await assert.rejects(tokens.replaceManagedToken({token:'synthetic',validate:async()=>({id:'123456789012345678'}),patch:async()=>{throw Error('write failed')},persist:()=>sideEffects++,restart:()=>sideEffects++}),/write failed/);assert.equal(sideEffects,0);
});
test('401 de pagamento não é diagnosticado como token Discord inválido',()=>{
 const health=require('../src/functions/botHealth.js');
 const error=message=>JSON.stringify({at:Date.now(),message});
 assert.doesNotMatch(health.diagnoseStartup(error('Payment API HTTP 401 Unauthorized')),/recusado pelo Discord/);
 for(const msg of ['discord.errors.LoginFailure: Improper token has been passed.','Error [TokenInvalid]: An invalid token was provided.'])assert.match(health.diagnoseStartup(error(msg)),/recusado pelo Discord/);
});
test('controle não depende de hotfix remoto e timeout não reconstrói aplicação existente',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../src/events/interactionCreate/interactionCreate.js'),'utf8');
 const flow=source.slice(source.indexOf('async function updateCamposCloudAppStatus'),source.indexOf('async function startCamposCloudApp'));
 assert.doesNotMatch(flow,/await syncManagedProfile/);assert.match(flow,/isSuspended/);
 assert.match(source,/appFileExists\(pslot, appId, actualEntrypoint\)\.catch\(error/);
 assert.doesNotMatch(source,/appFileExists\(pslot, appId, actualEntrypoint\)\.catch\(\(\) => false/);
 const patch=source.slice(source.indexOf('async function patchAppConfigFiles'),source.indexOf('async function getRemoteRuntimeInfo'));
 assert.doesNotMatch(patch,/deleteCamposCloudPath/);assert.match(patch,/String\(confirmed\) !== nextContent/);
});

test('queda do upload compactado não dispara centenas de gravações nem inicia processo',async()=>{
 const Zip=require('adm-zip'),os=require('os');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r50-outage-'));const file=path.join(dir,'bot.zip');
 const zip=new Zip();zip.addFile('index.js',Buffer.from('console.log("fixture")'));zip.writeZip(file);
 let direct=0,writes=0;
 const shared=load('src/functions/sharedPteroApps.js',{'./pterodactyl.js':{
  getResources:async()=>({state:'offline'}),
  readFile:async()=>'{"apps":{}}',listFiles:async()=>[],uploadDirectoryAsArchive:async()=>{throw Object.assign(Error('host down'),{statusCode:500,transient:true})},
  uploadDirectoryFromLocal:async()=>{direct++},writeFile:async()=>{writes++},
 }});
 try{await assert.rejects(shared.deploy(slot,file,{appKey:'new-test',language:'javascript',entrypoint:'index.js',ownerId:'123456789012345678'}),e=>e.statusCode===500);assert.equal(direct,0);assert.equal(writes,0);}
 finally{fs.rmSync(dir,{recursive:true,force:true})}
});
