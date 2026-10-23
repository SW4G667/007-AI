'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),crypto=require('node:crypto');
const {createRequire}=require('node:module'),Zip=require('adm-zip');
const owner='123456789012345678';
function load(storage){const file=path.resolve(__dirname,'../src/functions/sharedPteroApps.js'),actual=createRequire(file),module={exports:{}};
vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,require:n=>n==='./pterodactyl.js'?storage:n==='./sftpTransport.js'?{isConfigured:()=>false,dependencyAvailable:()=>false}:actual(n),process,Buffer,console,setTimeout,clearTimeout,__dirname:path.dirname(file)},{filename:file});return module.exports;}
for(const language of ['python','javascript'])test(`deploy ${language}: instalar/atualizar/falhar C preserva hashes e manifesto de A/B`,async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'r56-data-')),remote=path.join(root,'remote'),pack=path.join(root,'bot.zip');fs.mkdirSync(remote);
 const main=language==='python'?'bot.py':'index.js';let fail=false,powers=0;
 const target=f=>path.join(remote,String(f).replace(/^\//,''));
 const write=(f,data)=>{fs.mkdirSync(path.dirname(target(f)),{recursive:true});fs.writeFileSync(target(f),data);};
 const manifest={version:13,apps:{a:{ownerId:owner,desired:'running',runtime:language,entrypoint:main,generation:11},b:{ownerId:owner,desired:'running',runtime:language,entrypoint:main,generation:12}}};
 const state=Object.fromEntries(['a','b'].map((id,i)=>[id,JSON.stringify({products:Array.from({length:12},(_,n)=>({id:`${id}-${n}`,name:`Produto ${n}`,prices:[1+i,2+i,3+i],options:['Mensal','Anual'],stock:['private-fixture']})),receipts:[id],config:{name:id}})]));
 for(const id of ['a','b'])write(`/valtrex-apps/${id}/database/products.json`,state[id]);
 write('/.valtrex-supervisor.json',JSON.stringify(manifest));write('/.valtrex-supervisor-heartbeat.json','{}');
 const storage={getResources:async()=>({state:'running'}),
 listControlFiles:async(_s,d)=>fs.readdirSync(target(d),{withFileTypes:true}).map(e=>({name:e.name,type:e.isDirectory()?'directory':'file',isFile:e.isFile(),path:`${d}/${e.name}`})),
 readControlFile:async(_s,f)=>f==='/.valtrex-supervisor-heartbeat.json'?JSON.stringify({version:13,runtime:language,at:Date.now(),apps:['a','b']}):fs.readFileSync(target(f),'utf8'),
 writeControlFile:async(_s,f,data)=>write(f,data), remoteFileExists:async(_s,f)=>fs.existsSync(target(f)),
 uploadDirectoryAsArchive:async(_s,dir,dest)=>{for(const f of walk(dir)){write(`${dest}/${path.relative(dir,f)}`,fs.readFileSync(f));}if(fail)throw Object.assign(Error('uncertain upload'),{status:502,transient:true});},
 powerAndWait:async()=>{powers++;throw Error('no host restart');}};
 const shared=load(storage),slot={provider:'enzonic',serverId:'fixture',deployTransport:'api'};
 function walk(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);}
 function hashes(){return ['a','b'].map(id=>crypto.createHash('sha256').update(fs.readFileSync(target(`/valtrex-apps/${id}/database/products.json`))).digest('hex'));}
 const before=hashes();const assertOthers=()=>{assert.deepEqual(hashes(),before);const live=JSON.parse(fs.readFileSync(target('/.valtrex-supervisor.json')));assert.deepEqual(live.apps.a,manifest.apps.a);assert.deepEqual(live.apps.b,manifest.apps.b);assert.equal(powers,0);};
 try{const zip=new Zip();zip.addFile(main,Buffer.from(language==='python'?'print(1)':'console.log(1)'));zip.addFile('database/products.json',Buffer.from('{}'));zip.writeZip(pack);
 await shared.deploy(slot,pack,{appKey:'c',ownerId:owner,language,entrypoint:main});assertOthers();
 write('/valtrex-apps/c/database/products.json','{"customer":"preserved"}');
 await shared.deploy(slot,pack,{appKey:'c',ownerId:owner,language,entrypoint:main});assert.equal(fs.readFileSync(target('/valtrex-apps/c/database/products.json'),'utf8'),'{"customer":"preserved"}');assertOthers();
 fail=true;await assert.rejects(shared.deploy(slot,pack,{appKey:'c',ownerId:owner,language,entrypoint:main}));assertOthers();
 for(const key of ['..','../a','/a','a/b','__proto__',''])assert.throws(()=>shared.appDir(key),e=>e.code==='HOST_APP_ID_INVALID');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('supervisor R55 recebe arquivo R56 sem reinício do container ou dos bots',async()=>{
 const writes=[];const shared=load({readControlFile:async()=>JSON.stringify({version:12,runtime:'python',at:Date.now()}),writeControlFile:async(_s,p,v)=>writes.push([p,v]),powerAndWait:()=>{throw Error('não permitido')}});
 const result=await shared.ensureSupervisor({provider:'enzonic'},'python',{allowRestart:false});
 assert.equal(result.upgradeStaged,true);assert.equal(result.upgradePending,true);assert.equal(writes[0][0],'/.valtrex-supervisor.py');assert.match(writes[0][1],/manifestError/);
});

test('instalar template novo não autoriza atualização automática de bots existentes', async()=>{
 const file=path.resolve(__dirname,'../src/functions/managedProfiles.js'),actual=createRequire(file),module={exports:{}};
 let writes=0;
 const db={get:()=>null,set:()=>{writes++;throw Error('não pode gravar')},all:()=>[{ID:'app-a',data:{idproduto:'valtrex-sallers'}}]};
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,require:n=>n==='./databases.js'?{geral:db,infoapps:db,produto:db,expiracao:db}:actual(n),process:{env:{}},Buffer,console,setTimeout,clearTimeout,__dirname:path.dirname(file)},{filename:file});
 const result=await module.exports.syncManagedProfiles(['sales'],{auto:true,forceSource:false});
 assert.equal(result.skipped,true);assert.equal(result.pendingApproval,1);assert.equal(writes,0);
});
