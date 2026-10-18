'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const discord=require('discord.js'),AdmZip=require('adm-zip');
const zip=new AdmZip(path.join(__dirname,'../src/sources/SAFE-BOT-ROBUX.zip'));
function load(file,requireFn){const module={exports:{}};vm.runInNewContext(zip.readAsText(file),{module,require:requireFn,Buffer,Date,console,setTimeout:fn=>{fn();return 0},__dirname:'/isolated/FunctionEmojis'});return module.exports}
function delivery(overrides={}){
 const files=new Map(),settings=new Map([['config.delivery.mode','auto']]);let posts=0;
 const fileApi={mkdirSync(){},chmodSync(){},existsSync:p=>files.has(p),writeFileSync:(p,v)=>files.set(p,v),readFileSync:p=>files.get(p)};
 const quote={TargetId:456,ProductType:'Game Pass',AssetId:0,AssetTypeId:0,ProductId:987,PriceInRobux:500,Creator:{Id:123,CreatorTargetId:123,CreatorType:'User'},IsForSale:true};
 const axios={get:async url=>url.includes('/authenticated')?{data:{id:100,name:'Loja'}}:{data:{...quote,...overrides.quote}},post:async(...args)=>{posts++;return overrides.post?overrides.post(...args):{status:200,data:{purchased:true}}}};
 const mod=load('Functions/RobuxAutoDelivery.js',n=>{
  if(n==='node:crypto')return crypto;if(n==='node:fs')return fileApi;if(n==='node:path')return path;if(n==='axios')return axios;if(n==='discord.js')return discord;
  if(n==='wio.db')return {JsonDatabase:class{get(k){return settings.get(k)}set(k,v){settings.set(k,v)}}};
  if(n==='../DataBaseJson')return {perms:{get:()=>null}};if(n==='../config.json')return {owner:'owner',token:'fake-bot'};if(n==='./RobuxImages')return {storedImage:()=>null};throw Error(n);
 });mod.saveCookie('fake-store-cookie');const orders=new Map();const order={aprovadoEm:Date.now(),carrinho:{gamepassSelecionado:{id:456,price:500},robloxUser:{id:123}}};orders.set('order',order);
 return {mod,orders,order,settings,axios,get posts(){return posts}};
}
test('Game Pass: aceita TargetId/ProductType com AssetId zerado',async()=>{const f=delivery();assert.equal((await f.mod.gamepassQuote(456)).productId,987);assert.equal((await f.mod.attemptAutoPurchase('order',f.order,f.orders)).state,'purchase_confirmed');assert.equal(f.posts,1);assert.equal(f.orders.get('order').entregue,true)});
for(const [label,quote] of [['ID divergente',{TargetId:789}],['venda desabilitada',{IsForSale:false}],['criador grupo',{Creator:{Id:123,CreatorTargetId:456,CreatorType:'Group'}}],['tipo divergente',{ProductType:'Asset'}]])test(`Game Pass: recusa ${label} antes da compra`,async()=>{const f=delivery({quote});assert.equal((await f.mod.attemptAutoPurchase('order',f.order,f.orders)).state,'manual_review');assert.equal(f.posts,0)});
test('Game Pass: chamadas simultâneas fazem um único POST',async()=>{const f=delivery();const results=await Promise.all([f.mod.attemptAutoPurchase('order',f.order,f.orders),f.mod.attemptAutoPurchase('order',f.order,f.orders)]);assert.equal(f.posts,1);assert.equal(results.filter(v=>v.state==='purchase_confirmed').length,1);assert.ok(results.some(v=>v.repeated))});
test('Game Pass: só repete POST para CSRF e mantém valor/vendedor',async()=>{const calls=[];const f=delivery({post:async(url,body,config)=>{calls.push({body,config});return calls.length===1?{status:403,headers:{'x-csrf-token':'csrf-test'}}:{status:200,data:{purchased:true}}}});assert.equal((await f.mod.attemptAutoPurchase('order',f.order,f.orders)).state,'purchase_confirmed');assert.equal(calls.length,2);assert.deepEqual(calls[0].body,calls[1].body);assert.equal(calls[1].config.headers['X-CSRF-TOKEN'],'csrf-test')});
test('Game Pass: timeout fica em revisão inclusive após recarregar módulo',async()=>{const f=delivery({post:async()=>{throw Object.assign(Error('network'),{isAxiosError:true,config:{headers:{Cookie:'private'}}})}});assert.equal((await f.mod.attemptAutoPurchase('order',f.order,f.orders)).state,'needs_review');const again=delivery();assert.equal((await again.mod.attemptAutoPurchase('order',f.order,f.orders)).repeated,true);assert.equal(again.posts,0);assert.equal(f.posts,1)});
test('pedido legado já entregue não dispara compra ou payout',async()=>{const f=delivery();const done={...f.order,entregue:true};f.orders.set('order',done);assert.equal((await f.mod.attemptAutoPurchase('order',done,f.orders)).state,'already_delivered');assert.equal((await f.mod.attemptGroupPayout('order',done,f.orders)).state,'already_delivered');assert.equal(f.posts,0)});
function emojiFixture({rateLimit=false,invalidList=false}={}){
 const files=new Map([['./DataBaseJson/emojis.json','{"old":"<:old:123>"}']]);const shared={};let get=0,post=0,verified={},reloads=0;
 const fsApi={existsSync:()=>false,writeFileSync:(p,v)=>files.set(p,v),readFileSync:p=>files.get(p),renameSync:(a,b)=>{files.set(b,files.get(a));files.delete(a)},unlinkSync:p=>files.delete(p)};
 const api=load('FunctionEmojis/EmojisFunction.js',n=>{
  if(n==='fs')return fsApi;if(n==='path')return path;
  if(n==='../DataBaseJson')return {EmojisHelper:{reload(){reloads++}},setVerifiedEmojiIds:data=>{verified={...data}}};
  if(n==='../DataBaseJson/emojis.json')return shared;
  if(n==='./emojis.json')return [{name:'robux',image:'data:image/png;base64,test'},{name:'ticketpanel',image:'data:image/png;base64,test'}];
  if(n==='axios')return {get:async()=>{get++;return {data:invalidList?{}:{items:[{name:'robux',id:'100'}]}}},post:async()=>{post++;if(rateLimit)throw {response:{status:429,data:{retry_after:3600}}};return {data:{name:'ticketpanel',id:'200',animated:false}}}};
  throw Error(n);
 });return {api,files,get get(){return get},get post(){return post},get verified(){return verified},get reloads(){return reloads}};
}
test('emojis: uploads confirmados disponíveis e sincronizações simultâneas compartilhadas',async()=>{const f=emojiFixture(),client={user:{id:'bot'},token:'fake'};const results=await Promise.all([f.api.UploadEmojis(client),f.api.UploadEmojis(client)]);assert.equal(f.get,1);assert.equal(f.post,1);assert.equal(results[0].loaded,2);assert.equal(f.verified.ticketpanel,'<:ticketpanel:200>');assert.ok(f.reloads>=2);assert.equal(f.files.has('./DataBaseJson/emojis.json.next'),false)});
test('emojis: 429 bloqueia nova consulta até Retry-After',async()=>{const f=emojiFixture({rateLimit:true}),client={user:{id:'bot'},token:'fake'};const first=await f.api.UploadEmojis(client);assert.equal(first.deferred,true);assert.equal(first.loaded,1);await f.api.UploadEmojis(client);assert.equal(f.get,1);assert.equal(f.post,1);assert.match(f.verified.robux,/:100>/)});
test('emojis: listagem malformada não apaga cache',async()=>{const f=emojiFixture({invalidList:true});await assert.rejects(f.api.UploadEmojis({user:{id:'bot'},token:'fake'}),/Consulta/);assert.equal(f.files.get('./DataBaseJson/emojis.json'),'{"old":"<:old:123>"}');assert.equal(f.post,0)});
test('Buxx: categorias serializam sem select e resposta deferida é editada',async()=>{
 const res=load('res.js',n=>n==='discord.js'?discord:n==='./DataBaseJson'?{isVerifiedEmojiId:()=>false}:(()=>{throw Error(n)})());
 const panel=load('Functions/Painel.js',n=>n==='discord.js'?discord:n==='../DataBaseJson'?{EmojisHelper:{get:()=>''}}:n==='../res'?res:n==='fs'?{readFileSync:()=>'{"bot_name":"Minha loja"}'}:(()=>{throw Error(n)})());
 let payload;await panel.Painel({user:'Cliente',deferred:true,editReply:async p=>payload=p},{user:{username:'Bot'},ws:{ping:-1}});
 const json=payload.components.map(c=>typeof c.toJSON==='function'?c.toJSON():c);const walk=c=>[c,...(c.components||[]).flatMap(walk)];const all=json.flatMap(walk);
 assert.equal(all.filter(c=>c.type===2).length,8);assert.equal(all.some(c=>c.type===3),false);assert.ok(all.some(c=>c.content?.includes('Central de operações')));assert.equal(all.some(c=>c.content?.includes('Components V2')),false);
});
test('grupo: falha de leitura após POST aceito preserva conciliação sem novo envio',async()=>{
 const f=delivery({post:async()=>({status:200,data:{status:0}})});f.settings.set('config.delivery.groupId',987);f.settings.set('config.delivery.groupEnabled',true);
 const order={...f.order,carrinho:{...f.order.carrinho,deliveryMethod:'group',robuxFinal:500}};f.orders.set('order',order);let history=0,available=false;
 f.axios.get=async url=>{
  if(url.includes('/authenticated'))return {data:{id:100}};
  if(url.includes('/groups/roles'))return {data:{data:[{group:{id:987}}]}};
  if(url.endsWith('/payout-restriction'))return {data:{canUseOneTimePayout:true}};
  if(url.endsWith('/currency'))return {data:{robux:1000}};
  if(url.includes('/transactions')){history++;if(history>2&&!available)throw Object.assign(Error('timeout'),{isAxiosError:true});return {data:{data:available?[{id:'new',agent:{id:123,type:'User'},currency:{amount:500,type:'Robux'},isPending:false,created:new Date().toISOString()}]:[]}}}
  throw Error(url);
 };
 assert.equal((await f.mod.attemptAutoPurchase('order',order,f.orders)).state,'payout_accepted_unverified');assert.equal(f.posts,1);
 available=true;assert.equal((await f.mod.attemptAutoPurchase('order',order,f.orders)).state,'payout_confirmed');assert.equal(f.orders.get('order').entregue,true);assert.equal(f.posts,1);
});
test('planos excedentes continuam acessíveis e respeitam limites Discord',()=>{
 const {produto}=require('../src/functions/databases.js'),{buildPublicPlanComponents}=require('../src/slashCommands/panel.js');
 const id='r46-offline-fixture';produto.set(id,{mensal:7,planosExtras:Array.from({length:23},(_,i)=>({nome:`Plano ${i}`,dias:i+2,valor:i+1}))});
 try{const walk=c=>[c,...(c.components||[]).flatMap(walk)];const a=buildPublicPlanComponents(id).map(c=>c.toJSON()).flatMap(walk),b=buildPublicPlanComponents(id).map(c=>c.toJSON()).flatMap(walk);
 const menu=a.find(c=>c.type===3),second=b.find(c=>c.type===3);assert.ok(menu);assert.equal(menu.options.length,24);assert.notEqual(menu.custom_id,second.custom_id);assert.equal(a.filter(c=>c.custom_id?.startsWith('planpick:')).length,0);assert.equal(a.filter(c=>c.type===2).length,2);assert.ok(a.length<=40);
 }finally{produto.delete(id)}
});
test('Buxx: owner local autorizado, revogação imediata e usuário estranho recusado',async()=>{
 let config={owner:'123456789012345678'},perms={'223456789012345678':true};
 const mod=load('Functions/PermissionsCache.js',n=>n==='node:path'?path:n==='node:fs'?{readFileSync:p=>JSON.stringify(p.endsWith('/config.json')?config:perms)}:(()=>{throw Error(n)})());
 assert.equal(await mod.isPanelAdmin('123456789012345678'),true);assert.equal(await mod.isPanelAdmin('223456789012345678'),true);assert.equal(await mod.isPanelAdmin('323456789012345678'),false);
 perms={};assert.equal(await mod.isPanelAdmin('223456789012345678'),false);
 config={owner_id:'<@!323456789012345678>'};assert.equal(await mod.isPanelAdmin('323456789012345678'),true);assert.equal(await mod.isPanelAdmin('123456789012345678'),false);
});
test('Buxx: entrada de categoria administrativa recusa comprador sem permissão',async()=>{
 const event=load('Eventos/Sistema De Configuracao/painel.js',n=>n==='discord.js'?discord:n==='../../Functions/PermissionsCache'?{isPanelAdmin:async()=>false}:{});
 let response;await event.run({customId:'painelconfigrobux',user:{id:'323456789012345678'},reply:async p=>response=p},{});assert.equal(response.ephemeral,true);assert.match(response.content,/permissão/);
});
test('checkout: clique duplo cria um tópico com plano/preço corretos, plano removido é recusado',async()=>{
 const {produto,carrinhos}=require('../src/functions/databases.js');const compras=require('../src/events/interactionCreate/compras.js');
 const product='r46-checkout-fixture',threadId='923456789012345678',buyer='823456789012345678';produto.set(product,{titulo:'Plano de teste',mensal:7.99});let created=0,sent=0,replies=0;
 const thread={id:threadId,url:`https://discord.com/channels/723456789012345678/${threadId}`,archived:false,members:{add:async()=>{}},send:async p=>{p.components.forEach(c=>c.toJSON());sent++}};
 const guild={id:'723456789012345678',channels:{fetch:async id=>id===threadId?thread:null},roles:{fetch:async()=>null}};
 const channel={type:discord.ChannelType.GuildText,threads:{create:async()=>{created++;return thread}}};
 function click(plan){return {customId:`planpick:${product}:${plan}`,user:{id:buyer,username:'Offline',tag:'Offline'},guild,channel,isButton:()=>true,isStringSelectMenu:()=>false,isModalSubmit:()=>false,deferReply:async function(){this.deferred=true},editReply:async p=>{replies++;p.components.forEach(c=>c.toJSON())}}}
 try{
  await Promise.all([compras.execute(click('mensal'),{}),compras.execute(click('mensal'),{})]);
  assert.equal(created,1);assert.equal(sent,1);assert.equal(replies,2);assert.equal(carrinhos.get(`${threadId}.selectedPlan`),'mensal');assert.equal(carrinhos.get(`${threadId}.valor`),7.99);
  await compras.execute(click('extra_99'),{});assert.equal(created,1);assert.equal(replies,3);
 }finally{produto.delete(product);carrinhos.delete(threadId)}
});
