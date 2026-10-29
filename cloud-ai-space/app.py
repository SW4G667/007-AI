"""Stateless, authorized text inference. User content never triggers tools."""
import asyncio
import base64
import hashlib
import json
import os
import re
import time
from contextlib import asynccontextmanager
from collections import OrderedDict

import httpx
from fastapi import FastAPI, HTTPException, Request
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

ORIGIN = os.getenv('CLOUD_AUTH_ORIGIN', 'https://valtrexapplications.vercel.app').rstrip('/')
MODEL = os.getenv('CLOUD_AI_MODEL', 'Qwen/Qwen2.5-1.5B-Instruct')
REVISION = os.getenv('CLOUD_AI_MODEL_REVISION', 'main')
_key = None
_key_until = 0
_model = None
_tokenizer = None
_model_error = False
_lock = asyncio.Lock()
_pending = 0
_seen = OrderedDict()
_external_generate = None
_external_ready = None

def configure_shared_generator(callback, ready, model):
    global _external_generate, _external_ready, MODEL
    _external_generate=callback; _external_ready=ready; MODEL=model

def b64(value):
    return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))

async def public_key(kid):
    global _key, _key_until
    if _key is None or time.time() > _key_until or _key.get('kid') != kid:
        try:
            async with httpx.AsyncClient(timeout=8, follow_redirects=False) as client:
                response = await client.get(ORIGIN + '/api/public/cloud-ai/key')
            response.raise_for_status()
            _key = response.json()
            _key_until = time.time() + 300
        except Exception:
            raise HTTPException(503, 'Authorization service unavailable')
    if not _key or _key.get('kid') != kid:
        raise HTTPException(401, 'Unknown authorization key')
    return _key['jwk']

async def verify_permit(token, raw):
    if not token or len(token) > 3000:
        raise HTTPException(401, 'Permit required')
    try:
        head, content, signature = token.split('.')
        header = json.loads(b64(head)); claims = json.loads(b64(content))
        if header.get('alg') != 'ES256' or not re.fullmatch(r'[a-f0-9]{24}', str(header.get('kid', ''))):
            raise ValueError()
        if claims.get('iss') != ORIGIN or claims.get('aud') != 'cloud-support' or not re.fullmatch(r'\d{15,22}', str(claims.get('tenant', ''))):
            raise ValueError()
        now = time.time()
        if not now - 70 <= claims['iat'] <= now + 5 or not now < claims['exp'] <= claims['iat'] + 70:
            raise ValueError()
        if claims.get('purpose') not in ('ticket', 'community', 'summary', 'preview'):
            raise ValueError()
        if claims.get('body_sha256') != hashlib.sha256(raw).hexdigest():
            raise ValueError()
        jwk = await public_key(header['kid'])
        if jwk.get('kty') != 'EC' or jwk.get('crv') != 'P-256':
            raise ValueError()
        key = ec.EllipticCurvePublicNumbers(int.from_bytes(b64(jwk['x']), 'big'), int.from_bytes(b64(jwk['y']), 'big'), ec.SECP256R1()).public_key()
        sig = b64(signature)
        if len(sig) != 64:
            raise ValueError()
        key.verify(encode_dss_signature(int.from_bytes(sig[:32], 'big'), int.from_bytes(sig[32:], 'big')), (head + '.' + content).encode(), ec.ECDSA(hashes.SHA256()))
        return claims
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(401, 'Invalid or expired permit')

def load_model():
    global _model, _tokenizer, _model_error
    try:
        import torch
        from transformers import AutoTokenizer, AutoModelForCausalLM
        torch.set_num_threads(2)
        _tokenizer = AutoTokenizer.from_pretrained(MODEL, revision=REVISION, trust_remote_code=False)
        _model = AutoModelForCausalLM.from_pretrained(MODEL, revision=REVISION, torch_dtype=torch.float32, low_cpu_mem_usage=True, trust_remote_code=False).eval()
        _model_error = False
    except Exception as error:
        _model_error = True
        print('CLOUD_AI_LOAD_ERROR', type(error).__name__, flush=True)

def generate(data):
    import torch
    messages = [{'role':'system', 'content':data['system']}]
    messages.extend(data['history'])
    messages.append({'role':'user', 'content':data['message']})
    source = _tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = _tokenizer(source, return_tensors='pt', truncation=True, max_length=3072)
    with torch.inference_mode():
        output = _model.generate(**inputs, max_new_tokens=160, do_sample=False, repetition_penalty=1.1, pad_token_id=_tokenizer.eos_token_id)
    text = _tokenizer.decode(output[0][inputs['input_ids'].shape[1]:], skip_special_tokens=True).strip()
    text = re.sub(r'<think>.*?</think>', '', text, flags=re.S).strip()
    if not text:
        raise ValueError('Empty generation')
    return text[:1700]

@asynccontextmanager
async def lifespan(_):
    task = asyncio.create_task(asyncio.to_thread(load_model))
    yield
    if not task.done(): task.cancel()

app = FastAPI(title='Cloud Support AI', docs_url=None, redoc_url=None, lifespan=lifespan)

@app.get('/health')
async def health():
    ready=_external_ready() if _external_ready else _model is not None
    return {'service':'cloud-support-ai', 'version':'R78', 'state':'ready' if ready else 'error' if _model_error else 'loading', 'model':MODEL, 'pending':_pending, 'storesConversations':False}

@app.post('/api/cloud-ai/generate')
async def infer(request: Request):
    global _pending
    if int(request.headers.get('content-length', '0') or 0) > 24000:
        raise HTTPException(413, 'Request too large')
    raw = await request.body()
    if len(raw) > 24000: raise HTTPException(413, 'Request too large')
    claims = await verify_permit(request.headers.get('x-cloud-permit'), raw)
    try:
        data = json.loads(raw)
        if not isinstance(data['message'], str) or not 1 <= len(data['message']) <= 8000 or not isinstance(data['system'], str) or len(data['system']) > 6000:
            raise ValueError()
        history = data.get('history', [])
        if not isinstance(history, list) or len(history) > 8 or any(not isinstance(m, dict) or m.get('role') not in ('user', 'assistant') or not isinstance(m.get('content'), str) or len(m['content']) > 1200 for m in history):
            raise ValueError()
        data['history'] = history
    except Exception:
        raise HTTPException(400, 'Invalid conversation')
    now = time.time()
    while _seen and next(iter(_seen.values()))['until'] < now: _seen.popitem(last=False)
    nonce = str(claims.get('jti', ''))
    if not re.fullmatch(r'[a-f0-9-]{36}', nonce): raise HTTPException(401, 'Invalid request identity')
    prior = _seen.get(nonce)
    if prior:
        if prior.get('result'): return prior['result']
        raise HTTPException(409, 'Request already running')
    if _model is None and _external_generate is None: raise HTTPException(503, 'Model is not ready')
    if _pending >= 4 or len(_seen) >= 512: raise HTTPException(429, 'Inference queue full')
    _seen[nonce] = {'until':now + 180}
    _pending += 1
    acquired = False
    try:
        try: await asyncio.wait_for(_lock.acquire(), timeout=8)
        except asyncio.TimeoutError: raise HTTPException(429, 'Model busy')
        acquired = True
        # Cancellation must keep the lock until the CPU thread actually stops.
        job = asyncio.create_task(_external_generate(data) if _external_generate else asyncio.to_thread(generate, data))
        try: text = await asyncio.shield(job)
        except asyncio.CancelledError:
            await job
            raise
        result = {'text':text, 'model':MODEL, 'requestId':data.get('requestId'), 'purpose':claims['purpose']}
        _seen[nonce]['result'] = result
        return result
    except HTTPException:
        _seen.pop(nonce, None)
        raise
    except Exception:
        raise HTTPException(503, 'Inference unavailable')
    finally:
        _pending -= 1
        if acquired: _lock.release()

if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='0.0.0.0', port=7860, access_log=False)
