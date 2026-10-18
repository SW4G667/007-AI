'use strict';
const { test }=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const { spawn }=require('node:child_process'),{ setTimeout:delay }=require('node:timers/promises');
const { supervisorSource }=require('../src/functions/sharedPteroApps');
async function wait(check,ms=15000){const until=Date.now()+ms;while(Date.now()<until){try{if(check())return}catch{}await delay(100)}throw Error('Condição não confirmada no prazo')}
for(const language of ['python','javascript'])test(`supervisor ${language}: dois bots, reinício individual e proteção do ambiente`,{timeout:30000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'vtx-supervisor-')),extension=language==='python'?'py':'js';let proc;
 try{
  const file=path.join(root,'supervisor.'+extension);fs.writeFileSync(file,supervisorSource(language));
  const code=language==='python'?"import os,json,time\nopen('probe.json','w').write(json.dumps({'pid':os.getpid(),'key':os.getenv('VALTREX_APP_KEY'),'private':any(k in os.environ for k in ['BOT_TOKEN','ENZONIC_1_API_KEY','OPENAI_API_KEY'])}))\nwhile True: time.sleep(1)\n":"const fs=require('fs');fs.writeFileSync('probe.json',JSON.stringify({pid:process.pid,key:process.env.VALTREX_APP_KEY,private:['BOT_TOKEN','ENZONIC_1_API_KEY','OPENAI_API_KEY'].some(k=>k in process.env)}));setInterval(()=>{},1000);";
  for(const id of ['a','b']){const d=path.join(root,'valtrex-apps',id);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'bot.'+extension),code)}
  const manifest={apps:{a:{desired:'running',entrypoint:'bot.'+extension,generation:1},b:{desired:'running',entrypoint:'bot.'+extension,generation:1}}};
  function save(){fs.writeFileSync(path.join(root,'.valtrex-supervisor.json.tmp'),JSON.stringify(manifest));fs.renameSync(path.join(root,'.valtrex-supervisor.json.tmp'),path.join(root,'.valtrex-supervisor.json'))}
  save();proc=spawn(language==='python'?'python3':process.execPath,[file],{cwd:os.tmpdir(),env:{...process.env,BOT_TOKEN:'dummy-parent',ENZONIC_1_API_KEY:'dummy-host',OPENAI_API_KEY:'dummy-ai'},stdio:'pipe'});
  let errors='';proc.stderr.on('data',d=>errors+=d);
  const probe=id=>JSON.parse(fs.readFileSync(path.join(root,'valtrex-apps',id,'probe.json')));
  await wait(()=>probe('a').pid&&probe('b').pid);const a=probe('a'),b=probe('b');assert.notEqual(a.pid,b.pid);assert.equal(a.key,'a');assert.equal(b.key,'b');assert.equal(a.private,false);assert.equal(b.private,false);
  manifest.apps.a.generation=2;save();await wait(()=>probe('a').pid!==a.pid);assert.equal(probe('b').pid,b.pid,'reiniciar A não pode reiniciar B');
  manifest.apps.a.ramMb=1;save();await wait(()=>JSON.parse(fs.readFileSync(path.join(root,'valtrex-apps/a/.valtrex-supervisor-state.json'))).error?.startsWith('RAM_BUDGET_EXCEEDED'));assert.equal(probe('b').pid,b.pid);process.kill(b.pid,0);
  manifest.apps.a.ramMb=0;manifest.apps.a.generation=3;save();const restartedPid=probe('a').pid;await wait(()=>probe('a').pid!==restartedPid);
  manifest.apps.a.desired='stopped';save();await wait(()=>JSON.parse(fs.readFileSync(path.join(root,'valtrex-apps/a/.valtrex-supervisor-state.json'))).state==='offline');assert.equal(probe('b').pid,b.pid);
  proc.kill('SIGTERM');await wait(()=>proc.exitCode!==null||proc.signalCode!==null,8000);assert.equal(errors,'');
  assert.throws(()=>process.kill(b.pid,0));
 }finally{if(proc&&proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGTERM');await delay(200);fs.rmSync(root,{recursive:true,force:true})}
});
for(const language of ['python','javascript'])test(`supervisor ${language}: instalação com falha preserva dependências e outro bot`,{timeout:25000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'vtx-install-')),extension=language==='python'?'py':'js';let proc;
 try{
  const file=path.join(root,'supervisor.'+extension);fs.writeFileSync(file,supervisorSource(language));
  const d=path.join(root,'valtrex-apps','bad'),good=path.join(root,'valtrex-apps','good');fs.mkdirSync(d,{recursive:true});fs.mkdirSync(good,{recursive:true});
  const dependencyDir=language==='python'?'.deps':'node_modules';fs.mkdirSync(path.join(d,dependencyDir));fs.writeFileSync(path.join(d,dependencyDir,'preserved'),'old dependencies');
  fs.writeFileSync(path.join(d,'bot.'+extension),language==='python'?"raise RuntimeError('app inválido não deve iniciar')":"throw Error('app inválido não deve iniciar');");
  if(language==='python')fs.writeFileSync(path.join(d,'requirements.txt'),'./missing_package-0.0.1-py3-none-any.whl\n');else fs.writeFileSync(path.join(d,'package.json'),JSON.stringify({name:'bad-local-test',version:'1.0.0',dependencies:{'missing-local-test':'file:./missing-local-package'}}));
  fs.writeFileSync(path.join(good,'bot.'+extension),language==='python'?"import os,time\nopen('ready','w').write(str(os.getpid()))\nwhile True:time.sleep(1)":"require('fs').writeFileSync('ready',String(process.pid));setInterval(()=>{},1000);");
  fs.writeFileSync(path.join(root,'.valtrex-supervisor.json'),JSON.stringify({apps:{bad:{desired:'running',entrypoint:'bot.'+extension,generation:1},good:{desired:'running',entrypoint:'bot.'+extension,generation:1}}}));
  const installEnv={...process.env};
  if(language==='javascript'){const bin=path.join(root,'test-bin');fs.mkdirSync(bin);fs.writeFileSync(path.join(bin,'npm'),'#!/bin/sh\nexit 23\n',{mode:0o755});installEnv.PATH=bin+path.delimiter+process.env.PATH;}
  proc=spawn(language==='python'?'python3':process.execPath,[file],{cwd:root,env:installEnv,stdio:'pipe'});proc.stdout.resume();proc.stderr.resume();
  await wait(()=>fs.existsSync(path.join(good,'ready')));await wait(()=>JSON.parse(fs.readFileSync(path.join(d,'.valtrex-supervisor-state.json'))).state==='error');
  assert.equal(fs.readFileSync(path.join(d,dependencyDir,'preserved'),'utf8'),'old dependencies');assert.equal(fs.existsSync(path.join(d,language==='python'?'.deps.next':'.node-deps.next')),false);process.kill(Number(fs.readFileSync(path.join(good,'ready'),'utf8')),0);
  proc.kill('SIGTERM');await wait(()=>proc.exitCode!==null||proc.signalCode!==null,8000);
 }finally{if(proc&&proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGTERM');await delay(200);fs.rmSync(root,{recursive:true,force:true})}
});
