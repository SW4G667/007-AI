'use strict';
const { test }=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const { execFileSync }=require('node:child_process');
const { build,allowed }=require('../src/functions/codeTransfer');
for(const language of ['python','javascript']){
 test(`transferência ${language}: código e PNG binários, configuração e dados preservados`,()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vtx-transfer-'));
  try{
   fs.writeFileSync(path.join(root,'config.json'),'config-privado');fs.mkdirSync(path.join(root,'database'));fs.writeFileSync(path.join(root,'database','stock.json'),'estoque');
   const files=[{name:language==='python'?'bot.py':'index.js',data:'// çã — UTF-8\n'},{name:'database/emojis/assets/preview.png',data:Buffer.from([0,255,127,10,0,15])},{name:language==='python'?'modules/cog.py':'Functions/module.js',data:'updated'}];
   const b=build(files,language);for(const part of b.parts)fs.writeFileSync(path.join(root,part.name),part.content);
   const out=execFileSync('bash',['-c',b.command],{cwd:root,encoding:'utf8'});assert.ok(out.includes(b.marker));
   for(const f of files)assert.deepEqual(fs.readFileSync(path.join(root,f.name)),Buffer.from(f.data));
   assert.equal(fs.readFileSync(path.join(root,'config.json'),'utf8'),'config-privado');assert.equal(fs.readFileSync(path.join(root,'database/stock.json'),'utf8'),'estoque');
   assert.equal(fs.readdirSync(root).filter(n=>n.startsWith('.valtrex-')).length,0);
  }finally{fs.rmSync(root,{recursive:true,force:true})}
 });
 test(`transferência ${language}: corrupção não altera o bot ativo`,()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vtx-corrupt-'));try{
   const name=language==='python'?'bot.py':'index.js';fs.writeFileSync(path.join(root,name),'antigo');
   const b=build([{name,data:'novo'}],language);for(const p of b.parts)fs.writeFileSync(path.join(root,p.name),'AAAA'+p.content.slice(4));
   assert.throws(()=>execFileSync('bash',['-c',b.command],{cwd:root,stdio:'pipe'}));assert.equal(fs.readFileSync(path.join(root,name),'utf8'),'antigo');
   assert.equal(fs.readdirSync(root).filter(n=>n.startsWith('.valtrex-')).length,0);
  }finally{fs.rmSync(root,{recursive:true,force:true})}
 });
 test(`transferência ${language}: link que sai do diretório é rejeitado`,()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'vtx-link-')),outside=fs.mkdtempSync(path.join(os.tmpdir(),'vtx-out-'));
  try{fs.symlinkSync(outside,path.join(root,'modules'));const b=build([{name:'modules/x.py',data:'x'}],language);for(const p of b.parts)fs.writeFileSync(path.join(root,p.name),p.content);assert.throws(()=>execFileSync('bash',['-c',b.command],{cwd:root,stdio:'pipe'}));assert.equal(fs.readdirSync(outside).length,0)}finally{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true})}
 });
}
test('transferência recusa credenciais, bancos, caminhos relativos e arquivos duplicados',()=>{
 for(const n of ['.env','../bot.py','/bot.py','x/../../bot.py','database/config.json','databases/InfoApps.json','config.json','x\\bot.py','node_modules/x.js','x\0.py']){assert.equal(allowed(n),false,n);assert.throws(()=>build([{name:n,data:'no'}],'python'))}
 assert.throws(()=>build([{name:'bot.py',data:'x'},{name:'bot.py',data:'y'}],'python'));
});
test('deploy preserva painel R46 e não aplica overlay antigo à fonte consolidada',()=>{
 const AdmZip=require('adm-zip'),{repairSalesPanel}=require('../src/functions/salesPanelRepair');
 const zip=new AdmZip(path.join(__dirname,'../src/sources/SAFE-BOT-VENDAS-NORMAL.zip'));
 const before=zip.readAsText('commands/admin/painel/components.py');assert.ok(before.includes('Central de operações'));
 assert.deepEqual(repairSalesPanel(zip),[]);assert.equal(zip.readAsText('commands/admin/painel/components.py'),before);
});
test('reparo legado usa painel canônico atual e preserva configurações do cliente',()=>{
 const AdmZip=require('adm-zip'),{repairSalesPanel}=require('../src/functions/salesPanelRepair');
 const zip=new AdmZip();zip.addFile('commands/admin/painel/image.py',Buffer.from('# old'));zip.addFile('modules/customization/cog.py',Buffer.from('class Personalizacao('));zip.addFile('config.json',Buffer.from('{"private":"preserved"}'));
 const changed=repairSalesPanel(zip);assert.ok(changed.includes('commands/admin/painel/components.py'));assert.equal(zip.getEntry('commands/admin/painel/freefire_bridge.py'),null);assert.ok(zip.readAsText('commands/admin/painel/components.py').includes('Central de operações'));assert.equal(zip.readAsText('config.json'),'{"private":"preserved"}');
});
