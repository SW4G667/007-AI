"""Luxes 4.4: streaming, bounded Qwen generation and restart-aware result retention."""
from __future__ import annotations
import asyncio
import hashlib
import hmac
import json
import os
import re
import time
import uuid
from fastapi import Header, HTTPException, Request

REPO = "huihui-ai/Huihui-Qwen3-4B-abliterated-v2"
MODEL_ID = "luxes-qwen4b"
VERSION = "4.4.0"
SYSTEM = "Você é Luxes AI, um assistente profissional. Responda com clareza e precisão. Não afirme ações que não realizou."
EFFORT = {"fast": (96, 25, 2), "balanced": (256, 75, 4), "deep": (768, 180, 6)}
MODES = {"chat", "code", "write", "analysis"}
END = {"completed", "failed", "interrupted"}

def clean(text):
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S|re.I)
    if "<think>" in text.lower(): text = re.split(r"<think>", text, flags=re.I)[0]
    return text.strip()

def install(runtime):
    pool = runtime.v16.pool
    jobs = {}
    active = None
    initialized = False

    def authorize(token):
        expected = os.environ.get("AGENT_CONTROL_TOKEN", "")
        if not expected or not token or not hmac.compare_digest(expected, token):
            raise HTTPException(401, "Unauthorized")

    def db_init():
        nonlocal initialized
        if initialized: return
        with runtime.v12._db() as conn:
            conn.execute("CREATE TABLE IF NOT EXISTS luxes_jobs (id TEXT PRIMARY KEY, digest TEXT NOT NULL, state TEXT NOT NULL, payload TEXT NOT NULL, updated REAL NOT NULL)")
            conn.execute("DELETE FROM luxes_jobs WHERE updated < ?", (time.time()-86400,))
            # Previous process cannot be executing these jobs. Never replay automatically.
            for row in conn.execute("SELECT id,payload FROM luxes_jobs WHERE state IN ('queued','running')").fetchall():
                item = json.loads(row["payload"])
                item.update(status="interrupted", phase="interrupted", error="O runtime reiniciou. Envie a tarefa novamente.")
                conn.execute("UPDATE luxes_jobs SET state=?,payload=?,updated=? WHERE id=?", ("interrupted",json.dumps(item,ensure_ascii=False),time.time(),row["id"]))
            conn.commit()
        initialized = True

    def public(item):
        return {k:v for k,v in item.items() if k in ("id","status","phase","progress","result","partial","error","repo","mode","effort","limited")}

    def persist(item):
        with runtime.v12._db() as conn:
            conn.execute("INSERT INTO luxes_jobs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,payload=excluded.payload,updated=excluded.updated",(item["id"],item["digest"],item["status"],json.dumps(public(item),ensure_ascii=False),time.time()))
            conn.execute("DELETE FROM luxes_jobs WHERE updated < ?",(time.time()-86400,))
            conn.commit()

    def stored(key):
        with runtime.v12._db() as conn:
            row=conn.execute("SELECT digest,payload FROM luxes_jobs WHERE id=? AND updated>=?",(key,time.time()-86400)).fetchone()
            return ({**json.loads(row["payload"]),"digest":row["digest"]} if row else None)

    def cleanup():
        now=time.monotonic()
        for key in list(jobs):
            item=jobs[key]
            if item["status"] in END and now-item["updated"]>900: del jobs[key]

    def run_sync(item, message, history, prompt_extra, loop):
        import torch
        from transformers import AutoTokenizer, AutoModelForCausalLM, TextStreamer
        effort=item["effort"]; mode=item["mode"]
        tokens, seconds, turns=EFFORT[effort]
        if mode=="chat" and re.fullmatch(r"[\s!?.,]*(oi|olá|ola|bom dia|boa tarde|boa noite|tudo bem)[\s!?.,]*",message,re.I):
            tokens=min(tokens,48); seconds=min(seconds,20); history=[]
        if pool._model_id != MODEL_ID or pool._model is None:
            loop.call_soon_threadsafe(item.update, {"phase":"loading_model"})
            pool._unload_sync()
            try:
                tokenizer=AutoTokenizer.from_pretrained(REPO,trust_remote_code=False)
                model=AutoModelForCausalLM.from_pretrained(REPO,dtype=torch.bfloat16,device_map={"":"cpu"},low_cpu_mem_usage=True,trust_remote_code=False,use_safetensors=True).eval()
                pool._tokenizer,pool._model,pool._model_id=tokenizer,model,MODEL_ID
            except Exception:
                pool._unload_sync()
                raise
        tokenizer,model=pool._tokenizer,pool._model
        system=SYSTEM+"\n"+prompt_extra.strip()
        if mode=="code": system+="\nEntregue código em blocos Markdown fechados, com a linguagem. Forneça arquivos pequenos e completos quando possível. Não alegue ter executado ou testado código."
        elif mode=="write": system+="\nPriorize a qualidade e a organização do texto solicitado."
        elif mode=="analysis": system+="\nAnalise cuidadosamente e apresente conclusões e explicações verificáveis."
        if effort=="fast": system+="\nSeja breve."
        history=history[-turns:]
        while True:
            messages=[{"role":"system","content":system},*history,{"role":"user","content":message}]
            prompt=tokenizer.apply_chat_template(messages,tokenize=False,add_generation_prompt=True,enable_thinking=False)
            inputs=tokenizer(prompt,return_tensors="pt")
            if inputs["input_ids"].shape[1]<=4096: break
            if history: history=history[1:]
            else: raise ValueError("context too long")
        loop.call_soon_threadsafe(item.update,{"phase":"coding" if mode=="code" else "writing" if mode=="write" else "analyzing" if mode=="analysis" else "generating"})
        class PartialStreamer(TextStreamer):
            def __init__(self):
                super().__init__(tokenizer,skip_prompt=True,skip_special_tokens=True)
                self.text=""; self.last=0.0
            def on_finalized_text(self,text,stream_end=False):
                self.text+=text
                if stream_end or time.monotonic()-self.last>=0.25:
                    self.last=time.monotonic()
                    loop.call_soon_threadsafe(item.update,{"partial":clean(self.text)})
        streamer=PartialStreamer()
        began=time.monotonic()
        with torch.inference_mode():
            output=model.generate(**inputs,max_new_tokens=tokens,max_time=seconds,do_sample=False,pad_token_id=tokenizer.eos_token_id,streamer=streamer)
        generated=output[0][inputs["input_ids"].shape[1]:]
        result=clean(tokenizer.decode(generated,skip_special_tokens=True))
        if not result: raise ValueError("no final answer")
        eos=getattr(model.generation_config,"eos_token_id",None)
        eos_ids=eos if isinstance(eos,list) else [eos]
        limited=bool(len(generated) and int(generated[-1]) not in eos_ids and (len(generated)>=tokens or time.monotonic()-began>=seconds))
        return result,limited

    async def execute(item,message,history,prompt_extra):
        nonlocal active
        try:
            async with pool._lock:
                item.update(status="running",phase="preparing",progress=25,updated=time.monotonic())
                loop=asyncio.get_running_loop()
                task=asyncio.create_task(asyncio.to_thread(run_sync,item,message,history,prompt_extra,loop))
                try: result,limited=await asyncio.shield(task)
                except asyncio.CancelledError:
                    await task
                    raise
                item.update(status="completed",phase="completed",progress=100,result=result,partial="",limited=limited,updated=time.monotonic())
        except Exception as exc:
            item.update(status="failed",phase="failed",progress=100,error="Inferência Qwen indisponível ("+type(exc).__name__+").",updated=time.monotonic())
        finally:
            try: persist(item)
            finally: active=None

    @runtime.app.get("/api/luxes/model")
    async def metadata(x_agent_token: str|None=Header(default=None)):
        authorize(x_agent_token)
        return {"id":MODEL_ID,"name":"Huihui Qwen3 4B v2","repo":REPO,"loaded":pool.loaded_model_id==MODEL_ID,"busy":active is not None,"version":VERSION,"effort":list(EFFORT),"modes":sorted(MODES)}

    @runtime.app.post("/api/luxes/jobs")
    async def start(request: Request,x_agent_token: str|None=Header(default=None)):
        nonlocal active
        authorize(x_agent_token)
        raw=bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw)>32000: raise HTTPException(413,"Request too large")
        try:
            data=json.loads(raw)
            message=data["message"]; history=data.get("history",[]); key=str(uuid.UUID(data["idempotency"]))
            effort=data.get("effort","balanced"); mode=data.get("mode","chat"); prompt_extra=data.get("prompt","")
            if effort not in EFFORT or mode not in MODES: raise ValueError()
            if not isinstance(message,str) or not 0<len(message.strip())<=6000: raise ValueError()
            if not isinstance(prompt_extra,str) or len(prompt_extra)>1500: raise ValueError()
            if not isinstance(history,list) or len(history)>6: raise ValueError()
            if any(not isinstance(x,dict) or x.get("role") not in ("user","assistant") or not isinstance(x.get("content"),str) or len(x["content"])>500 for x in history): raise ValueError()
            history=[{"role":x["role"],"content":x["content"]} for x in history]
        except Exception: raise HTTPException(400,"Invalid request")
        db_init(); cleanup()
        digest=hashlib.sha256(json.dumps([message,history,effort,mode,prompt_extra],sort_keys=True).encode()).hexdigest()
        prior=jobs.get(key) or stored(key)
        if prior:
            if prior["digest"]!=digest: raise HTTPException(409,"Request conflict")
            return public(prior)
        if active is not None or len(jobs)>=32: raise HTTPException(429,"Inference busy")
        item={"id":key,"status":"queued","phase":"queued","progress":5,"repo":REPO,"mode":mode,"effort":effort,"digest":digest,"updated":time.monotonic()}
        persist(item); jobs[key]=item; active=key
        asyncio.create_task(execute(item,message,history,prompt_extra))
        return public(item)

    @runtime.app.get("/api/luxes/jobs/{job_id}")
    async def status(job_id: str,x_agent_token: str|None=Header(default=None)):
        authorize(x_agent_token); db_init(); cleanup()
        item=jobs.get(job_id) or stored(job_id)
        if not item: raise HTTPException(404,"Job not found")
        return public(item)
