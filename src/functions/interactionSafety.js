"use strict";
const { MessageFlags } = require("discord.js");
function errCode(e){ return Number(e?.code || e?.rawError?.code || 0); }
function expired(e){ return [10062,40060].includes(errCode(e)) || /unknown interaction|already been acknowledged/i.test(String(e?.message||"")); }
function normalize(payload={}, {ephemeral=false, v2}={}){
  const out={...payload}; delete out.ephemeral;
  let flags=Number(out.flags||0);
  if(v2 ?? (Array.isArray(out.components)&&out.components.length)) flags |= MessageFlags.IsComponentsV2;
  if(ephemeral) flags |= MessageFlags.Ephemeral;
  if(flags) out.flags=flags; else delete out.flags;
  return out;
}
async function ack(i,{ephemeral=true}={}){ if(i.deferred||i.replied) return true; try{await i.deferReply({flags:ephemeral?MessageFlags.Ephemeral:undefined});return true;}catch(e){if(!expired(e)) console.error('[InteractionSafety][ack]',e?.message||e);return false;} }
async function reply(i,payload,{ephemeral=true}={}){
  try{
    if(i.deferred) { const p=normalize(payload,{ephemeral:false}); delete p.flags; return await i.editReply(p); }
    if(i.replied) return await i.followUp(normalize(payload,{ephemeral}));
    return await i.reply(normalize(payload,{ephemeral}));
  }catch(e){ if(!expired(e)) console.error('[InteractionSafety][reply]',e?.message||e); return null; }
}
async function update(i,payload){
  const p=normalize(payload,{ephemeral:false});
  try{
    if(!i.deferred&&!i.replied && (i.isButton?.()||i.isAnySelectMenu?.())) return await i.update(p);
    if(i.deferred||i.replied){ delete p.flags; return await i.editReply(p); }
    return await i.reply(normalize(payload,{ephemeral:true}));
  }catch(e){ if(expired(e)) return null; try{return await reply(i,payload,{ephemeral:true});}catch{return null;} }
}
module.exports={ack,reply,update,normalize,expired};
