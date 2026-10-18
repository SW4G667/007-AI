"use strict";
const {test}=require('node:test');const assert=require('node:assert/strict');
const {produto}=require('../src/functions/databases.js');
const {buildPublicPlanComponents}=require('../src/slashCommands/panel.js');
function walk(c){return [c,...(c.components||[]).flatMap(walk)]}
test('planos públicos oferecem preço real e checkout por botão',()=>{
 const row=(produto.all?.()||[]).find(item=>item.data.mensal>0||item.data.valor>0);assert.ok(row?.ID);
 const all=buildPublicPlanComponents(row.ID).map(c=>c.toJSON()).flatMap(walk);
 const buttons=all.filter(c=>c.type===2&&c.custom_id?.startsWith('planpick:'));
 assert.ok(buttons.length);assert.ok(buttons.every(c=>c.label.includes('R$')));
 assert.equal(all.some(c=>c.disabled),false);assert.ok(all.filter(c=>c.type===10).some(c=>c.content.includes('Confira o resumo')));
 assert.ok(all.length<=40);assert.equal(new Set(buttons.map(c=>c.custom_id)).size,buttons.length);
});
