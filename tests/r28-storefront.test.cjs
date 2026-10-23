"use strict";
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const os=require('node:os');
const {produto,geral}=require('../src/functions/databases.js');
const {buildPublicPlanComponents,buildPublicPlanPayload,refreshPublishedPlanPanels}=require('../src/slashCommands/panel.js');
function walk(c){return [c,...(c.components||[]).flatMap(walk)]}
test('vitrine pública mantém select de preço e dois botões sem cartão',()=>{
 const id='valtrex-sallers';
 const fixture={mensal:9.99,profileKey:'sales'};
 const originalGet=produto.get;
 produto.get=function(key,...args){
  if(key===id)return fixture;
  if(key===`${id}.profileKey`)return fixture.profileKey;
  return originalGet.call(this,key,...args);
 };
 try{
  const all=buildPublicPlanComponents(id).map(c=>c.toJSON()).flatMap(walk);
  const menu=all.find(c=>c.type===3),buttons=all.filter(c=>c.type===2);
  assert.ok(menu?.custom_id.startsWith(`planbuy:${id}:`));
  assert.equal(menu.options.length,1);assert.equal(menu.options[0].description,'R$ 9,99');
  assert.equal(buttons.length,2);assert.equal(buttons[0].custom_id,`planinfo:${id}`);
  assert.equal(buttons[1].disabled,true);assert.equal(all.some(c=>c.type===17),false);
 }finally{produto.get=originalGet;}
});
for(const [id,profileKey] of [['valtrex-sallers','sales'],['valtrex-buxx','robux']])test(`${id} usa emojis da própria aplicação nos controles de compra`,()=>{
 const fixture={mensal:9.99,profileKey};
 const originalGet=produto.get;
 produto.get=function(key,...args){if(key===id)return fixture;if(key===`${id}.profileKey`)return fixture.profileKey;return originalGet.call(this,key,...args)};
 const emojis={cart:'<:cart:123456789012345678>',search:'<:search:123456789012345679>',image:'<:image:123456789012345680>'};
 try{
  const all=buildPublicPlanComponents(id,name=>emojis[name]||'').map(c=>c.toJSON()).flatMap(walk);
  const menu=all.find(c=>c.type===3),buttons=all.filter(c=>c.type===2);
  assert.equal(menu.options[0].emoji.id,'123456789012345678');
  assert.equal(buttons[0].emoji.id,'123456789012345679');
  assert.equal(buttons[1].emoji.id,'123456789012345680');
  assert.equal(all.some(c=>c.type===17),false);
 }finally{produto.get=originalGet;}
});
test('sincronização prioriza ícones da compra sem repetir uploads',async()=>{
 const {syncEmojis}=require('../src/functions/emojis.js');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'valtrex-plan-emojis-'));
 const assets=path.join(root,'assets'),posts=[];fs.mkdirSync(assets);
 for(const name of ['loading','cart','search','image','rocket']){
  const ext=name==='loading'?'gif':'png';
  fs.copyFileSync(path.join(__dirname,`../database/emojis/assets/${name}.${ext}`),path.join(assets,`${name}.${ext}`));
 }
 let nextId=123456789012345678n;
 const request=async(method,endpoint,token,body)=>{
  if(method==='GET')return {status:200,body:{items:[]},headers:{}};
  posts.push(body.name);
  return {status:201,body:{name:body.name,id:String(nextId++),animated:false},headers:{}};
 };
 try{
  const options={assetsPath:assets,dbPath:path.join(root,'emojis.json'),statePath:path.join(root,'state.json'),request};
  const report=await syncEmojis('offline-test-token','123456789012345678',options);
  assert.equal(report.priorityReady,5);
  assert.deepEqual(posts,['cart','search','image','loading','rocket']);
  assert.equal(new Set(posts).size,posts.length);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('banner local é anexado à publicação simples',()=>{
 const id='valtrex-sallers',file=path.join(__dirname,'../src/media/plan-banners/valtrex-plan-sales-main.png');
 const fixture={mensal:9.99,profileKey:'sales',banner:'valtrex-banner:sales:main:png'};
 const originalGet=produto.get,hadFile=fs.existsSync(file),previous=hadFile?fs.readFileSync(file):null;
 fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,Buffer.from('89504e470d0a1a0a','hex'));
 produto.get=function(key,...args){if(key===id)return fixture;if(key===`${id}.profileKey`)return fixture.profileKey;return originalGet.call(this,key,...args)};
 try{
  const payload=buildPublicPlanPayload(id),parts=payload.components.map(c=>c.toJSON()).flatMap(walk);
  assert.equal(payload.files?.length,1);assert.equal(payload.files[0].attachment,file);
  assert.equal(parts.find(c=>c.type===12)?.items?.[0]?.media?.url,'attachment://valtrex-plan-sales-main.png');
  assert.equal(parts.some(c=>c.type===17),false);
 }finally{produto.get=originalGet;if(hadFile)fs.writeFileSync(file,previous);else fs.unlinkSync(file);}
});
test('atualização automática de emojis preserva mensagem de outro autor',async()=>{
 const id='valtrex-sallers',values=new Map([['plan_channel_sales','channel'],['plan_message_sales','old']]);
 const originalGet=geral.get,originalSet=geral.set,originalProductGet=produto.get;
 geral.get=function(key){return values.get(key)};geral.set=function(key,value){values.set(key,value)};
 produto.get=function(key){return key===id?{mensal:9.99,profileKey:'sales'}:key===`${id}.profileKey`?'sales':null};
 let edited=0,deleted=0,sent=0;
 const old={id:'old',author:{id:'someone-else'},edit:async()=>edited++,delete:async()=>deleted++};
 const channel={client:{user:{id:'manager'}},messages:{fetch:async()=>old},send:async payload=>{payload.components.forEach(v=>v.toJSON());sent++;return {id:'new'}}};
 try{
  assert.equal(await refreshPublishedPlanPanels({channels:{fetch:async()=>channel}}),1);
  assert.equal(edited,0);assert.equal(deleted,0);assert.equal(sent,1);
  assert.equal(values.get('plan_message_sales'),'new');
 }finally{geral.get=originalGet;geral.set=originalSet;produto.get=originalProductGet;}
});
test('falha temporária ao atualizar vitrine mantém publicação e não duplica mensagem',async()=>{
 const id='valtrex-sallers',values=new Map([['plan_channel_sales','channel'],['plan_message_sales','old']]);
 const originalGet=geral.get,originalSet=geral.set,originalProductGet=produto.get;
 geral.get=function(key){return values.get(key)};geral.set=function(key,value){values.set(key,value)};
 produto.get=function(key){return key===id?{mensal:9.99,profileKey:'sales'}:key===`${id}.profileKey`?'sales':null};
 let sent=0,deleted=0;
 const old={id:'old',author:{id:'manager'},edit:async()=>{throw Object.assign(Error('Rate limit'),{code:429})},delete:async()=>deleted++};
 const channel={client:{user:{id:'manager'}},messages:{fetch:async()=>old},send:async()=>{sent++;return {id:'new'}}};
 try{
  assert.equal(await refreshPublishedPlanPanels({channels:{fetch:async()=>channel}}),0);
  assert.equal(sent,0);assert.equal(deleted,0);assert.equal(values.get('plan_message_sales'),'old');
 }finally{geral.get=originalGet;geral.set=originalSet;produto.get=originalProductGet;}
});
