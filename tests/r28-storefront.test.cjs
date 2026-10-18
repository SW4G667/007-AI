"use strict";
const {test}=require('node:test');const assert=require('node:assert/strict');
const {produto}=require('../src/functions/databases.js');
const {buildPublicPlanComponents}=require('../src/slashCommands/panel.js');
function walk(c){return [c,...(c.components||[]).flatMap(walk)]}
test('planos públicos oferecem preço real e checkout por botão',()=>{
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
  const buttons=all.filter(c=>c.type===2&&c.custom_id?.startsWith('planpick:'));
  assert.ok(buttons.length);assert.ok(buttons.every(c=>c.label.includes('R$ 9,99')));
  assert.equal(all.some(c=>c.disabled),false);assert.ok(all.filter(c=>c.type===10).some(c=>c.content.includes('Confira o resumo')));
  assert.ok(all.length<=40);assert.equal(new Set(buttons.map(c=>c.custom_id)).size,buttons.length);
 }finally{produto.get=originalGet;}
});
