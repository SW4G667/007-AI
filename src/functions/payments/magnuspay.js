"use strict";
const secrets = require("../secrets.js");
const BASE = "https://api.magnuspay.com.br";
function apiKey(scope = "checkout"){ return String(scope === "renewal" ? (process.env.MAGNUSPAY_RENEWAL_API_KEY || secrets.get("magnus.renewal_api_key", "") || process.env.MAGNUSPAY_API_KEY || secrets.get("magnus.api_key", "")) : (process.env.MAGNUSPAY_API_KEY || secrets.get("magnus.api_key", ""))).trim(); }
function isConfigured(scope){ return !!apiKey(scope); }
async function request(method, pathname, body, scope = "checkout"){
  const key=apiKey(scope); if(!key) throw new Error("MagnusPay não configurada.");
  const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),15000);
  try{
    const res=await fetch(`${BASE}${pathname}`,{method,headers:{"X-API-Key":key,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,signal:controller.signal});
    const txt=await res.text(); let data={}; try{data=txt?JSON.parse(txt):{};}catch{data={message:txt};}
    if(!res.ok || data?.success===false) throw new Error(data?.message || `MagnusPay HTTP ${res.status}`);
    return data?.data ?? data;
  } finally { clearTimeout(timer); }
}
async function createPayment({amount,payerName="Cliente",payerDocument="",description="Pagamento Valtrex",feeToCustomer=false,scope="checkout"}={}){
  const data=await request("POST","/transactions/create",{amount:Number(amount),payerName,payerDocument:payerDocument||undefined,description,feeToCustomer:Boolean(feeToCustomer)},scope);
  return { transactionId:String(data.transactionId||data.id||""), copyPaste:data.copyPaste||"", qrCodeBase64:data.qrCodeBase64||"", qrCodeUrl:data.qrcodeUrl||data.qrCodeUrl||"", paymentLink:data.paymentLink||"", raw:data };
}
async function checkPayment(transactionId, {scope="checkout"}={}){ const data=await request("POST","/transactions/check",{transactionId},scope); const status=String(data.status||"").toUpperCase(); return {paid:status==="COMPLETED",failed:["EXPIRED","FAILED"].includes(status),status,raw:data}; }
async function getBalance({scope="checkout"}={}){ const data=await request("GET","/wallet/balance",undefined,scope); return Number(data.balance||0); }
async function withdraw({amount,pixKey,pixKeyType}){ return request("POST","/wallet/withdraw",{amount:Number(amount),pixKey:String(pixKey),pixKeyType:String(pixKeyType).toUpperCase()}); }
function monitorPayment(transactionId,{onPaid,onExpired,intervalMs=5000,maxMs=15*60*1000}={}){ let stopped=false; const started=Date.now(); (async()=>{while(!stopped&&Date.now()-started<maxMs){await new Promise(r=>setTimeout(r,intervalMs)); if(stopped)break; try{const s=await checkPayment(transactionId); if(s.paid){stopped=true; await onPaid?.(s); return;} if(s.failed){stopped=true; await onExpired?.(s); return;}}catch(e){console.warn("[MagnusPay monitor]",e.message);}} if(!stopped){stopped=true; await onExpired?.({status:"TIMEOUT"});}})(); return ()=>{stopped=true;}; }
module.exports={BASE,isConfigured,createPayment,checkPayment,getBalance,withdraw,monitorPayment};
