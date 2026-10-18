'use strict';
const fs=require('fs'),path=require('path'),base=path.resolve(__dirname,'..')+path.sep;require(base+'src/functions/envBootstrap').bootstrapEnv();
const fetch=require(base+'src/functions/providerFetch');const p=require(base+'src/functions/pterodactyl');const secrets=require(base+'src/functions/secrets');
(async()=>{
 const slots=p.getSlots('enzonic'),results=[];const tried=new Set();
 for(const slot of slots){
  const envToken=process.env[`ENZONIC_${slot.slot}_API_KEY`]||process.env[`ENZONIC_${slot.slot}_API_TOKEN`];
  const savedToken=secrets.get(`host.enzonic.slot_${slot.slot}.token`,'');
  const row={slot:slot.slot,runtime:slot.runtime,envCredentialPresent:!!envToken,savedCredentialPresent:!!savedToken,savedMatchesEnv:savedToken? savedToken===envToken:null,probes:[]};
  for(const [origin,token] of [['active',slot.token],['saved',savedToken]]){
   if(!token||tried.has(token+'#'+slot.serverId))continue;
   tried.add(token+'#'+slot.serverId);
   for(const route of ['/api/client','/api/client/servers/'+encodeURIComponent(slot.serverId),'/api/client/servers/'+encodeURIComponent(slot.serverId)+'/resources']){
    try{const r=await fetch(slot.base+route,{headers:{Authorization:'Bearer '+token,Accept:'Application/vnd.pterodactyl.v1+json'},signal:AbortSignal.timeout(15000),redirect:'manual'});const body=await r.text();let data;try{data=JSON.parse(body)}catch{};
     row.probes.push({credentialOrigin:origin,route:route.includes('/resources')?'resources':route==='/api/client'?'account':'server',status:r.status,json:!!data,redirect:r.status>=300&&r.status<400,errorCodes:Array.isArray(data?.errors)?data.errors.map(e=>String(e.code||'')).slice(0,4):[]});
    }catch(e){row.probes.push({credentialOrigin:origin,status:0,error:'timeout_or_network'})}
   }
  }
  results.push(row);
 }
 const report={at:new Date().toISOString(),sharedKeyConfigured:!!process.env.ENZONIC_SHARED_API_KEY,results,readOnly:true};
 console.log(JSON.stringify(report,null,2));
})().catch(()=>{console.error('Falha no diagnóstico; nenhum segredo registrado.');process.exitCode=1});
