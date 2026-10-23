'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
function central(getEmoji=()=>null){const data=new Map([['canal_comandos_channel_id','chan'],['canal_comandos_msg_id','old']]);const db={get:k=>data.get(k),set:(k,v)=>data.set(k,v),all:()=>[],has:()=>false};const module={exports:{}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/slashCommands/canal-comandos.js'),'utf8'),{module,require:n=>{if(n==='discord.js')return require(n);if(n==='node-fetch')return ()=>{throw Error('Sem rede neste teste')};if(n.includes('databases'))return Object.fromEntries(['geral','perms','produto','apps','appsuser','infoapps','expiracao'].map(k=>[k,db]));if(n.includes('emojis'))return {getEmoji};if(n.includes('adminAuth'))return {isAdminUser:()=>true};if(n.includes('appOwnership'))return {getOwnedAppIds:()=>[]};if(n.includes('publicPanelIdentity'))return {isCommandsPanelMessage:m=>m.notCentral!==true};return {};},console,Buffer,process,setTimeout,clearTimeout,URL});return {api:module.exports,db,data}}
function fixture(old,send){const channel={id:'chan',type:0,guild:{},messages:{fetch:async()=>old},send};return {channel,client:{user:{id:'manager'},channels:{fetch:async()=>channel}}}}
test('painel de outro autor é substituído sem editar ou apagar a mensagem alheia',async()=>{const c=central();let edited=0,deleted=0,published=0;const {client}=fixture({id:'old',author:{id:'other'},edit:async()=>edited++,delete:async()=>deleted++},async p=>{published++;p.components.forEach(v=>v.toJSON());return {id:'new'}});assert.equal(await c.api.refreshConfiguredPanel(client),true);assert.equal(published,1);assert.equal(edited,0);assert.equal(deleted,0);assert.equal(c.db.get('canal_comandos_msg_id'),'new')});
test('falha ao enviar substituição preserva painel e ID anteriores',async()=>{const c=central();let deleted=0;const {client}=fixture({id:'old',author:{id:'manager'},edit:async()=>{throw Object.assign(Error('Formato antigo'),{code:50035})},delete:async()=>deleted++},async()=>{throw Error('Sem permissão SEND_MESSAGES')});assert.equal(await c.api.refreshConfiguredPanel(client),false);assert.equal(deleted,0);assert.equal(c.db.get('canal_comandos_msg_id'),'old')});
test('novo painel só apaga o anterior depois de publicar e salvar o novo ID',async()=>{const c=central();const order=[];const {client}=fixture({id:'old',author:{id:'manager'},edit:async()=>{throw Object.assign(Error('Formato'),{code:50035})},delete:async()=>{assert.equal(c.db.get('canal_comandos_msg_id'),'new');order.push('delete')}},async()=>{order.push('send');return {id:'new'}});assert.equal(await c.api.refreshConfiguredPanel(client),true);assert.deepEqual(order,['send','delete'])});
test('limpador não remove mensagens de bots ou webhooks mesmo quando está ativo',async()=>{let deleted=0;const db={get:k=>k==='canal_comandos_cleanup'?true:k==='canal_comandos_channel_id'?'chan':'old'};const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/events/client/canalComandosClean.event.js'),'utf8'),{module,require:n=>n.includes('databases')?{geral:db}:{isUploadSessionActive:()=>false},console});const base={guild:{},channel:{},channelId:'chan',id:'new',delete:async()=>deleted++,client:{user:{id:'manager'}}};await module.exports.execute({...base,author:{id:'bot',bot:true}});await module.exports.execute({...base,author:{id:'wh',bot:false},webhookId:'wh'});assert.equal(deleted,0);await module.exports.execute({...base,author:{id:'human',bot:false}});assert.equal(deleted,1)});
test('/canal-comandos edita a central existente e mantém o mesmo ID',async()=>{
 const c=central();let edited=0,sent=0,deleted=0;
 const old={id:'old',author:{id:'manager'},edit:async payload=>{payload.components.forEach(v=>v.toJSON());edited++},delete:async()=>deleted++};
 const {client,channel}=fixture(old,async()=>{sent++;throw Error('Não deveria reenviar')});
 const interaction={user:{id:'admin'},client,channel,options:{getChannel:()=>null,getBoolean:()=>false},deferReply:async()=>{},editReply:async()=>{}};
 await Promise.all([c.api.refreshConfiguredPanel(client),c.api.execute(interaction)]);
 assert.equal(edited,2);assert.equal(sent,0);assert.equal(deleted,0);
 assert.equal(c.db.get('canal_comandos_msg_id'),'old');
});
test('/canal-comandos substitui formato antigo uma vez e não apaga o painel novo',async()=>{
 const c=central();let sent=0,oldDeleted=0,newDeleted=0,newEdited=0;
 const old={id:'old',author:{id:'manager'},edit:async()=>{throw Object.assign(Error('Formato legado'),{code:50035})},delete:async()=>oldDeleted++};
 const fresh={id:'new',author:{id:'manager'},edit:async()=>newEdited++,delete:async()=>newDeleted++};
 const channel={id:'chan',type:0,guild:{},messages:{fetch:async id=>id==='old'?old:id==='new'?fresh:null},send:async payload=>{payload.components.forEach(v=>v.toJSON());sent++;return fresh}};
 const client={user:{id:'manager'},channels:{fetch:async()=>channel}};
 const interaction={user:{id:'admin'},client,channel,options:{getChannel:()=>null,getBoolean:()=>false},deferReply:async()=>{},editReply:async()=>{}};
 await c.api.execute(interaction);
 assert.equal(c.db.get('canal_comandos_msg_id'),'new');assert.equal(sent,1);assert.equal(oldDeleted,1);
 await c.api.refreshConfiguredPanel(client);
 assert.equal(sent,1);assert.equal(newDeleted,0);assert.equal(newEdited,1);
});
test('falha transitória de edição não publica outra central nem perde o ID',async()=>{
 const c=central();let sent=0,deleted=0;
 const old={id:'old',author:{id:'manager'},edit:async()=>{throw Object.assign(Error('Rate limit'),{code:429})},delete:async()=>deleted++};
 const {client}=fixture(old,async()=>{sent++;return {id:'new'}});
 assert.equal(await c.api.refreshConfiguredPanel(client),false);
 assert.equal(c.db.get('canal_comandos_msg_id'),'old');assert.equal(sent,0);assert.equal(deleted,0);
});
test('emoji rejeitado ao editar usa Unicode e preserva a mensagem existente',async()=>{
 const c=central(()=>'<:stale:123456789012345678>');let edits=0,sends=0,deleted=0;
 const old={id:'old',author:{id:'manager'},edit:async payload=>{
  edits++;const json=payload.components[0].toJSON();
  if(edits===1){assert.match(JSON.stringify(json),/123456789012345678/);throw Object.assign(Error('Invalid emoji'),{code:50035});}
  assert.doesNotMatch(JSON.stringify(json),/123456789012345678/);
 },delete:async()=>deleted++};
 const {client}=fixture(old,async()=>{sends++;return {id:'new'}});
 assert.equal(await c.api.refreshConfiguredPanel(client),true);
 assert.equal(edits,2);assert.equal(sends,0);assert.equal(deleted,0);
 assert.equal(c.db.get('canal_comandos_msg_id'),'old');
});
test('emoji rejeitado ao enviar tem uma tentativa segura antes de salvar o novo ID',async()=>{
 const c=central(()=>'<:stale:123456789012345678>');let sends=0,deleted=0;
 const old={id:'old',author:{id:'another-user'},delete:async()=>deleted++};
 const {client}=fixture(old,async payload=>{
  sends++;const json=payload.components[0].toJSON();
  if(sends===1){assert.match(JSON.stringify(json),/123456789012345678/);throw Object.assign(Error('Invalid emoji'),{code:50035});}
  assert.doesNotMatch(JSON.stringify(json),/123456789012345678/);
  return {id:'new'};
 });
 assert.equal(await c.api.refreshConfiguredPanel(client),true);
 assert.equal(sends,2);assert.equal(deleted,0);
 assert.equal(c.db.get('canal_comandos_msg_id'),'new');
});
test('desativar limpeza persiste mesmo quando o painel não pode ser enviado',async()=>{
 const c=central();c.db.set('canal_comandos_cleanup',true);
 const {client,channel}=fixture({id:'old',author:{id:'other'}},async()=>{throw Object.assign(Error('Missing permissions'),{code:50013})});
 const replies=[];const interaction={user:{id:'admin'},client,channel,options:{getChannel:()=>null,getBoolean:()=>false},deferReply:async()=>{},editReply:async payload=>replies.push(payload)};
 await c.api.execute(interaction);
 assert.equal(c.db.get('canal_comandos_cleanup'),false);
 assert.equal(c.db.get('canal_comandos_msg_id'),'old');
 assert.match(replies[0].content,/permissões/);
});
test('limpador preserva ID da central mesmo com autor incompleto',async()=>{
 let deleted=0;const db={get:k=>k==='canal_comandos_cleanup'?true:k==='canal_comandos_channel_id'?'chan':'saved'};
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/events/client/canalComandosClean.event.js'),'utf8'),{module,require:n=>n.includes('databases')?{geral:db}:{isUploadSessionActive:()=>false},console});
 await module.exports.execute({guild:{},channel:{},channelId:'chan',id:'saved',author:{id:'human',bot:false},client:{user:{id:'manager'}},delete:async()=>deleted++});
 assert.equal(deleted,0);
});
test('ID antigo apontando para outra mensagem do Manager não é editado nem apagado',async()=>{
 const c=central();let edited=0,deleted=0,sent=0;
 const unrelated={id:'old',author:{id:'manager'},notCentral:true,edit:async()=>edited++,delete:async()=>deleted++};
 const {client}=fixture(unrelated,async()=>{sent++;return {id:'new'}});
 assert.equal(await c.api.refreshConfiguredPanel(client),true);
 assert.equal(sent,1);assert.equal(edited,0);assert.equal(deleted,0);
 assert.equal(c.db.get('canal_comandos_msg_id'),'new');
});
test('limpador só apaga mensagem com autor humano confirmado',async()=>{
 let deleted=0;const db={get:k=>k==='canal_comandos_cleanup'?true:k==='canal_comandos_channel_id'?'chan':'old'};
 const module={exports:{}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/events/client/canalComandosClean.event.js'),'utf8'),{module,require:n=>n.includes('databases')?{geral:db}:{isUploadSessionActive:()=>false},console});
 const base={guild:{},channel:{},channelId:'chan',id:'new',delete:async()=>deleted++,client:{user:{id:'manager'}}};
 await module.exports.execute({...base,author:{id:'manager'}});
 await module.exports.execute({...base,author:null});
 await module.exports.execute({...base,author:{id:'human',bot:false}});
 assert.equal(deleted,1);
});
function readyFixture(sync){
 const calls=[],module={exports:{}},warnings=[];
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/events/client/ready.event.js'),'utf8'),{
  module,require:name=>{
   if(name==='discord.js')return {ActivityType:{Streaming:1}};
   if(name.includes('/emojis.js'))return {syncEmojis:()=>{calls.push('emoji');return sync}};
   if(name.includes('/compras.js'))return {cleanupCartsOnStartup:async()=>calls.push('carts')};
   if(name.includes('/communitySystems.js'))return {initGiveawayScheduler:async()=>calls.push('giveaways')};
   if(name.endsWith('/config.json'))return {botToken:'offline-token'};
   if(name.includes('/databases.js'))return {geral:{get:()=>null}};
   if(name.includes('/canal-comandos.js'))return {refreshConfiguredPanel:async()=>calls.push('central')};
   if(name.includes('/slashCommands/panel.js'))return {refreshPublishedPlanPanels:async()=>calls.push('plans')};
   if(name.includes('/testegratis.js'))return {refreshConfiguredTrialPanel:async()=>calls.push('trial')};
   throw Error(name);
  },process:{env:{}},setInterval:()=>({unref(){}}),console:{log(){},warn:(...v)=>warnings.push(v),error:(...v)=>warnings.push(v)},
 });
 const client={user:{id:'123456789012345678',username:'Offline',setPresence(){}},guilds:{cache:{first:()=>({id:'223456789012345678'})}},rest:{patch:async()=>{}},isReady:()=>true};
 return {api:module.exports,client,calls,warnings};
}
test('upload lento de emoji não bloqueia restauração e atualiza a central ao terminar',async()=>{
 let release;const slow=new Promise(resolve=>{release=resolve}),f=readyFixture(slow);
 const finished=await Promise.race([f.api.execute(f.client).then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),100))]);
 try{
  assert.equal(finished,true);
  assert.deepEqual(f.calls.slice(0,5),['carts','emoji','giveaways','central','trial']);
  assert.equal(f.calls.filter(v=>v==='central').length,1);
 }finally{release({priorityReady:3});}
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.calls.filter(v=>v==='central').length,2);
 assert.equal(f.calls.filter(v=>v==='plans').length,1);
});
test('falha de emoji em segundo plano não interrompe startup nem republica central',async()=>{
 let rejectUpload;const pending=new Promise((resolve,reject)=>{rejectUpload=reject}),f=readyFixture(pending);
 await f.api.execute(f.client);
 rejectUpload(Object.assign(Error('falha controlada'),{status:429}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.calls.filter(v=>v==='central').length,1);
 assert.equal(f.calls.filter(v=>v==='plans').length,0);
 assert.equal(f.warnings.length,1);assert.equal(f.warnings[0].at(-1),429);
});
