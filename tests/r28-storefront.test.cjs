"use strict";
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const {produto}=require('../src/functions/databases.js');
const {buildPublicPlanComponents,buildPublicPlanPayload}=require('../src/slashCommands/panel.js');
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
