'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const discord=require('discord.js'),Zip=require('adm-zip');
const source=new Zip(path.join(__dirname,'../src/sources/SAFE-BOT-ROBUX.zip'));
function load(file,req){const module={exports:{}};vm.runInNewContext(source.readAsText(file),{module,require:req,console,Date,Buffer,Map,Intl});return module.exports}
const safeComponents=load('FunctionEmojis/SafeComponents.js',n=>n==='discord.js'?discord:n==='../DataBaseJson'?{isVerifiedEmojiId:()=>false}:(()=>{throw Error(n)})());
const res=load('res.js',n=>n==='discord.js'?discord:n==='./FunctionEmojis/SafeComponents'?safeComponents:(()=>{throw Error(n)})());
function flatten(c){return [c,...(c.components||[]).flatMap(flatten)]}
test('Buxx: /panel e /botconfig têm categorias distintas e botões válidos',async()=>{
 const panel=load('Functions/Painel.js',n=>n==='discord.js'?discord:n==='../DataBaseJson'?{EmojisHelper:{get:()=>''}}:n==='node:fs'?{readFileSync:()=> '{}'}:(()=>{throw Error(n)})());let payload;
 const i={user:{id:'123456789012345678',toString:()=> 'Cliente'},reply:async p=>payload=p};const client={};
 await panel.Painel(i,client);let all=payload.components.map(c=>c.toJSON()).flatMap(flatten);const operation=all.filter(c=>c.custom_id).map(c=>c.custom_id);
 assert.ok(operation.includes('r47:clock:status'));assert.ok(operation.includes('formasdepagamentos'));assert.ok(operation.includes('painelpersonalizar'));assert.equal(operation.includes('painelconfigbv'),false);
 assert.ok(payload.flags&discord.MessageFlags.IsComponentsV2);assert.equal(payload.components[0].toJSON().accent_color,undefined);assert.ok(all.length<=25);
 await panel.BotConfig(i,client);all=payload.components.map(c=>c.toJSON()).flatMap(flatten);const config=all.filter(c=>c.custom_id).map(c=>c.custom_id);
 assert.ok(config.includes('painelconfigrobux'));assert.ok(config.includes('painelconfigticket'));assert.equal(config.includes('painelpersonalizar'),false);assert.equal(config.includes('r47:clock:status'),false);
 assert.ok(all.length<=40);assert.equal(all.some(c=>c.type===3),false);assert.equal(config.length,new Set(config).size);
});
test('Buxx: painel usa emojis próprios existentes antes do fallback Unicode',()=>{
 const confirmed={_pincel_emoji:'<:pincel:123456789012345678>',pix:'<:pix:223456789012345678>',ecloud:'<:ecloud:323456789012345678>'};
 const panel=load('Functions/Painel.js',n=>n==='discord.js'?discord:n==='../DataBaseJson'?{EmojisHelper:{get:key=>confirmed[key]||''}}:n==='node:fs'?{readFileSync:()=> '{}'}:(()=>{throw Error(n)})());
 const interaction={user:{id:'123456789012345678'}};
 const operation=panel.panelPayload(interaction,{},'operations',{}).components[0].toJSON();
 const buttons=flatten(operation).filter(item=>item.type===2);
 assert.equal(buttons.find(item=>item.custom_id==='formasdepagamentos').emoji.id,'223456789012345678');
 assert.equal(buttons.find(item=>item.custom_id==='painelpersonalizar').emoji.id,'123456789012345678');
 const extras=panel.panelPayload(interaction,{},'extras',{}).components[0].toJSON();
 assert.equal(flatten(extras).find(item=>item.custom_id==='sistemaauth').emoji.id,'323456789012345678');
});
function operations(){const data={};let allowed=true;
 class DB{get(k){return k.split('.').reduce((v,key)=>v?.[key],data)}set(k,value){const keys=k.split('.');let d=data;for(const key of keys.slice(0,-1))d=d[key]||= {};d[keys.at(-1)]=value}delete(k){const keys=k.split('.');let d=data;for(const key of keys.slice(0,-1))d=d?.[key];if(d)delete d[keys.at(-1)]}fetchAll(){return []}}
 const mod=load('Functions/PanelOperations.js',n=>n==='wio.db'?{JsonDatabase:DB}:n==='discord.js'?discord:n==='../res'?res:n==='./PermissionsCache'?{isPanelAdmin:async()=>allowed}:(()=>{throw Error(n)})());
 const payloads=[];const i=id=>({customId:id,guildId:'123456789012345678',user:{id:'223456789012345678'},message:{id:'333'},reply:async p=>payloads.push(p),update:async p=>payloads.push(p)});
 return {mod,data,i,payloads,setAllowed:v=>allowed=v};
}
test('Buxx: bate ponto persiste sessão, clique duplicado e encerramento único',async()=>{
 const f=operations();await Promise.all([f.mod.handle(f.i('r47:clock:start'),{}),f.mod.handle(f.i('r47:clock:start'),{})]);
 const active=f.data.active['123456789012345678']['223456789012345678'];assert.ok(active.startedAt);
 await Promise.all([f.mod.handle(f.i('r47:clock:stop'),{}),f.mod.handle(f.i('r47:clock:stop'),{})]);
 assert.equal(f.data.records['123456789012345678'].length,1);assert.equal(f.data.records['123456789012345678'][0].cancelled,false);assert.equal(f.data.active['123456789012345678']['223456789012345678'],undefined);
});
test('Buxx: cancelar não registra jornada concluída; usuário estranho não altera registros',async()=>{
 const f=operations();await f.mod.handle(f.i('r47:clock:start'),{});await f.mod.handle(f.i('r47:clock:cancel'),{});assert.equal(f.data.records['123456789012345678'][0].cancelled,true);
 f.setAllowed(false);await f.mod.handle(f.i('r47:clock:start'),{});assert.equal(f.data.active['123456789012345678']['223456789012345678'],undefined);assert.match(f.payloads.at(-1).content,/permissão/);
});
test('Buxx: resumos usam pedidos reais e não anunciam saldo bancário',async()=>{const f=operations();await f.mod.handle(f.i('r47:revenue'),{});const json=f.payloads[0].components[0].toJSON();assert.match(JSON.stringify(json),/não representa saldo disponível/)});
test('Buxx: /panel e /botconfig compartilham autorização e preservam o módulo legado interno',()=>{for(const file of ['ComandosSlash/Administracao/painel.js','ComandosSlash/Administracao/botconfig.js','ComandosSlash/Administracao/panel.js'])assert.ok(source.getEntry(file));assert.match(source.readAsText('ComandosSlash/Administracao/painel.js'),/isPanelAdmin/);assert.match(source.readAsText('ComandosSlash/Administracao/botconfig.js'),/runAdminPanel/)});
test('Buxx: /panel e /botconfig confirmam a interação antes de consultar autorização',async()=>{
 const calls=[];let allowed=true;
 const render={Painel:async()=>calls.push('panel'),BotConfig:async()=>calls.push('config')};
 const gate=load('ComandosSlash/Administracao/painel.js',n=>n==='discord.js'?discord:n==='../../Functions/Painel'?render:n==='../../Functions/PermissionsCache.js'?{isPanelAdmin:async()=>{calls.push('auth');return allowed}}:(()=>{throw Error(n)})());
 const panel=load('ComandosSlash/Administracao/panel.js',n=>n==='./painel.js'?gate:(()=>{throw Error(n)})());
 const config=load('ComandosSlash/Administracao/botconfig.js',n=>n==='discord.js'?discord:n==='../../Functions/Painel'?render:n==='./painel.js'?gate:(()=>{throw Error(n)})());
 function interaction(){return{user:{id:'123456789012345678'},deferred:false,replied:false,
   deferReply:async payload=>{calls.push('defer');assert.equal(payload.flags,discord.MessageFlags.Ephemeral)},
   editReply:async payload=>{calls.push('edit');return payload}}}
 await panel.run({},interaction());assert.deepEqual(calls,['defer','auth','panel']);
 calls.length=0;await config.run({},interaction());assert.deepEqual(calls,['defer','auth','config']);
 calls.length=0;allowed=false;const rejected=await config.run({},interaction());assert.deepEqual(calls,['defer','auth','edit']);assert.match(rejected.content,/permissão/);
});
test('Enzonic: chave compartilhada explícita é usada nos dois slots sem mudar IDs',()=>{
 const code=fs.readFileSync(path.join(__dirname,'../src/functions/pterodactyl.js'),'utf8');const module={exports:{}};
 const env={ENZONIC_1_PANEL_URL:'https://panel.invalid',ENZONIC_2_PANEL_URL:'https://panel.invalid',ENZONIC_1_API_KEY:'old-one',ENZONIC_2_API_KEY:'old-two',ENZONIC_SHARED_API_KEY:'shared-test',ENZONIC_1_SERVER_ID:'aaaa1111',ENZONIC_2_SERVER_ID:'bbbb2222'};
 vm.runInNewContext(code,{module,require:n=>n==='./secrets.js'?{get:(_k,f)=>f}:n==='path'?path:n==='fs'?fs:n==='adm-zip'?Zip:n==='./sftpTransport.js'?{}:n==='./providerFetch.js'?()=>{}:{},process:{env},console,Buffer,setTimeout,clearTimeout,AbortController});
 const slots=module.exports.getSlots('enzonic');assert.equal(slots.length,2);assert.ok(slots.every(s=>s.token==='shared-test'));assert.equal(slots[0].serverId,'aaaa1111');assert.equal(slots[1].serverId,'bbbb2222');
});
test('supervisor: parar ID ausente não cria aplicação fantasma nem grava manifesto',async()=>{
 let writes=0;const module={exports:{}};const code=fs.readFileSync(path.join(__dirname,'../src/functions/sharedPteroApps.js'),'utf8');
 vm.runInNewContext(code,{module,require:n=>n==='./pterodactyl.js'?{listFiles:async()=>[{name:'.valtrex-supervisor.json',type:'file',isFile:true}],readFile:async()=>'{"apps":{"existing":{"desired":"running"}}}',writeFile:async()=>writes++}:n==='./asyncLocks.js'?{withKeyLock:async(_k,f)=>f()}:n.startsWith('./')?{}:require(n),console,Buffer,Date,process,setTimeout,clearTimeout});
 await assert.rejects(module.exports.action({provider:'enzonic',serverId:'test'},'missing','stop'),e=>e.code==='HOST_APP_NOT_FOUND');assert.equal(writes,0);
});
test('provedores: ZeroGPU gratuito fica indisponível para bots e Enzonic exige runtime/cota',()=>{
 const c=require('../src/functions/providerCapabilities.js');
 const hf=c.describeHuggingFace({plan:'free',sdk:'gradio',hardware:'zerogpu'});
 assert.equal(hf.persistentBotHosting,false);assert.equal(hf.maxDistinctOwners,0);
 const enz=c.describeEnzonic({provider:'enzonic',serverId:'A',runtime:'python'},{limits:{memory:4096,disk:15360,cpu:200},resources:{memory_bytes:128*1048576,disk_bytes:900*1048576}});
 assert.equal(enz.maxDistinctOwners,1);assert.equal(enz.arbitraryUserCode,false);
 assert.equal(c.admitEnzonic(enz,{runtime:'javascript',ramMb:512}).code,'HOST_RUNTIME_UNSUPPORTED');
 assert.equal(c.admitEnzonic(enz,{runtime:'python',ramMb:512}).ok,true);
 assert.equal(c.admitEnzonic(enz,{runtime:'python',ramMb:4000}).code,'HOST_RAM_INSUFFICIENT');
});
test('Enzonic: cliente diferente não envia arquivos para instância de outro proprietário',async()=>{
 const code=fs.readFileSync(path.join(__dirname,'../src/functions/sharedPteroApps.js'),'utf8');
 const module={exports:{}};let uploads=0;
 const existing='223456789012345678',requester='123456789012345678';
 const ptero={getResources:async()=>({state:'offline'}),listFiles:async()=>[{name:'.valtrex-supervisor.json',type:'file',isFile:true}],readFile:async(_slot,file)=>file==='/.valtrex-supervisor.json'
   ?JSON.stringify({apps:{legacy:{desired:'running',entrypoint:'bot.py'}}})
   :JSON.stringify({bot:{owner:existing}}),uploadDirectoryFromLocal:async()=>uploads++};
 vm.runInNewContext(code,{module,require:n=>n==='./pterodactyl.js'?ptero:n==='./databases.js'?{infoapps:{get:()=>({})}}:n==='./asyncLocks.js'?{withKeyLock:async(_k,f)=>f()}:n.startsWith('./')?{}:require(n),console,Buffer,Date,process,setTimeout,clearTimeout});
 const zip=new Zip();zip.addFile('bot.py',Buffer.from('print(1)'));const file=path.join(require('os').tmpdir(),'r47-tenant-'+process.pid+'.zip');zip.writeZip(file);
 try{
  await assert.rejects(module.exports.deploy({provider:'enzonic',serverId:'test'},file,{appKey:'new-app',language:'python',entrypoint:'bot.py',ownerId:requester}),e=>e.code==='HOST_TENANT_ISOLATION_UNAVAILABLE');
  assert.equal(uploads,0);
 }finally{fs.unlinkSync(file)}
});
test('Supabase: replica estado operacional sem credenciais no payload e exige configuração explícita',async()=>{
 const {createRegistry}=require('../src/functions/supabaseRuntimeRegistry.js');
 const sent=[];const fetchImpl=async(url,options)=>{sent.push({url,body:JSON.parse(options.body),headers:options.headers});return {ok:true,status:201}};
 const env={ZENYX_RUNTIME_REGISTRY_ENABLED:'true',SUPABASE_URL:'https://example.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'private-test-key'};
 const registry=createRegistry({env,fetchImpl});
 const slot={provider:'enzonic',serverId:'575d4dae'};
 await registry.syncHost({slot,runtime:'python',ownerId:'123456789012345678',state:'running',resources:{memory_bytes:153*1048576,disk_bytes:1048*1048576,cpu_absolute:5.2}});
 await registry.syncBot({slot,appId:'e1d18801-5e81-4ec1-87e9-eaca46d66a59',ownerId:'123456789012345678',runtime:'python',desiredState:'running',observedState:'running',heartbeatAt:Date.now()});
 await registry.recordEvent({appId:'e1d18801-5e81-4ec1-87e9-eaca46d66a59',ownerId:'123456789012345678',eventCode:'RUNNING',state:'running',memoryMb:153});
 assert.equal(sent.length,3);assert.equal(sent[0].body.memory_used_mb,153);assert.equal(sent[1].body.observed_state,'running');assert.deepEqual(sent[2].body.detail,{memoryMb:153});
 assert.equal(JSON.stringify(sent.map(x=>x.body)).includes('private-test-key'),false);
 const disabled=createRegistry({env:{...env,ZENYX_RUNTIME_REGISTRY_ENABLED:'false'},fetchImpl});
 assert.equal((await disabled.syncHost({slot,runtime:'python'})).stored,false);assert.equal(sent.length,3);
});
