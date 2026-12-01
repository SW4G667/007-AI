"""Dedicated Luxes text-only inference using the existing 007 single-model lock."""
from __future__ import annotations
import asyncio
import hashlib
import hmac
import os
import time
import uuid
import re
from fastapi import Header, HTTPException, Request
from model_pool import ModelSpec

REPO = "huihui-ai/Huihui-Qwen3-4B-abliterated-v2"
MODEL_ID = "luxes-qwen4b"
SYSTEM = "Você é Luxes AI, um assistente profissional. Responda em português brasileiro com clareza, precisão e competência. Não afirme ações que não realizou."

def install(runtime):
    pool = runtime.v16.pool
    # Do not alter any role assignment, defaults, connector, or cloud-support model.
    pool.specs = dict(pool.specs)
    jobs = {}
    active = None
    def authorize(token):
        expected = os.environ.get("AGENT_CONTROL_TOKEN", "")
        if not expected or not token or not hmac.compare_digest(expected, token):
            raise HTTPException(401, "Unauthorized")
    def cleanup():
        now = time.monotonic()
        for key in list(jobs):
            item = jobs[key]
            if item["status"] in ("completed", "failed") and now-item["updated"] > 900:
                del jobs[key]
    def public(item):
        return {k:v for k,v in item.items() if k in ("id","status","progress","result","error","repo")}
    def run_sync(message, history):
        import torch
        from transformers import AutoTokenizer, AutoModelForCausalLM
        if pool._model_id != MODEL_ID or pool._model is None:
            pool._unload_sync()
            try:
                tokenizer = AutoTokenizer.from_pretrained(REPO, trust_remote_code=False)
                model = AutoModelForCausalLM.from_pretrained(REPO, dtype=torch.bfloat16,
                    device_map={"": "cpu"}, low_cpu_mem_usage=True, trust_remote_code=False,
                    use_safetensors=True).eval()
                pool._tokenizer, pool._model, pool._model_id = tokenizer, model, MODEL_ID
            except Exception:
                pool._unload_sync()
                raise
        tokenizer, model = pool._tokenizer, pool._model
        messages = [{"role":"system","content":SYSTEM}, *history, {"role":"user","content":message}]
        prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=False)
        inputs = tokenizer(prompt, return_tensors="pt")
        if inputs["input_ids"].shape[1] > 2048:
            raise ValueError("context too long")
        with torch.inference_mode():
            output = model.generate(**inputs, max_new_tokens=160, max_time=75.0,
                do_sample=False, pad_token_id=tokenizer.eos_token_id)
        result = tokenizer.decode(output[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True)
        result = re.sub(r"<think>.*?</think>", "", result, flags=re.S|re.I).strip()
        if "<think>" in result or not result: raise ValueError("no final answer")
        return result
    async def execute(item, message, history):
        nonlocal active
        try:
            async with pool._lock:
                item.update(status="running", progress=25, updated=time.monotonic())
                task = asyncio.create_task(asyncio.to_thread(run_sync, message, history))
                try: result = await asyncio.shield(task)
                except asyncio.CancelledError:
                    await task
                    raise
                item.update(status="completed", progress=100, result=result, updated=time.monotonic())
        except Exception as exc:
            item.update(status="failed", progress=100, error="Inferência Qwen indisponível ("+type(exc).__name__+").", updated=time.monotonic())
        finally:
            active = None
    @runtime.app.get("/api/luxes/model")
    async def metadata(x_agent_token: str | None = Header(default=None)):
        authorize(x_agent_token)
        return {"id":MODEL_ID,"name":"Huihui Qwen3 4B v2","repo":REPO,"loaded":pool.loaded_model_id==MODEL_ID,"busy":active is not None}
    @runtime.app.post("/api/luxes/jobs")
    async def start(request: Request, x_agent_token: str | None = Header(default=None)):
        nonlocal active
        authorize(x_agent_token)
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw)>12000: raise HTTPException(413, "Request too large")
        import json
        try:
            data=json.loads(raw)
            message=data["message"]
            history=data.get("history",[])
            key=str(uuid.UUID(data["idempotency"]))
            if not isinstance(message,str) or not 0<len(message.strip())<=1500: raise ValueError()
            if not isinstance(history,list) or len(history)>6: raise ValueError()
            if any(not isinstance(x,dict) or x.get("role") not in ("user","assistant") or not isinstance(x.get("content"),str) or len(x["content"])>500 for x in history): raise ValueError()
            history=[{"role":x["role"],"content":x["content"]} for x in history]
        except Exception: raise HTTPException(400,"Invalid request")
        cleanup()
        digest=hashlib.sha256(json.dumps([message,history],sort_keys=True).encode()).hexdigest()
        if key in jobs:
            if jobs[key]["digest"]!=digest: raise HTTPException(409,"Request conflict")
            return public(jobs[key])
        if active is not None or len(jobs)>=32: raise HTTPException(429,"Inference busy")
        item={"id":key,"status":"queued","progress":5,"repo":REPO,"digest":digest,"updated":time.monotonic()}
        jobs[key]=item
        active=key
        asyncio.create_task(execute(item,message,history))
        return public(item)
    @runtime.app.get("/api/luxes/jobs/{job_id}")
    async def status(job_id: str, x_agent_token: str | None = Header(default=None)):
        authorize(x_agent_token)
        cleanup()
        if job_id not in jobs: raise HTTPException(404,"Job not found")
        return public(jobs[job_id])
