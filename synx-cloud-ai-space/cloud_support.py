"""Stateless, authorized text inference. User content never triggers tools."""
import asyncio
import base64
import hashlib
import io
import json
import os
import re
import time
from contextlib import asynccontextmanager
from collections import OrderedDict

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from PIL import Image, UnidentifiedImageError
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from response_contract129 import normalize_reply, is_structured_request

ORIGIN = os.getenv('CLOUD_AUTH_ORIGIN', 'https://valtrexapplications.vercel.app').rstrip('/')
# Keep the existing signed issuer; only public-key discovery moves away from
# quota-blocked Supabase. Deployments may override discovery independently.
KEY_URL = os.getenv('CLOUD_AUTH_KEY_URL128', 'https://synxpro.solutionapp.workers.dev/api/public/cloud-ai/key')
MODEL = os.getenv('CLOUD_AI_MODEL', 'Qwen/Qwen2.5-1.5B-Instruct')
REVISION = os.getenv('CLOUD_AI_MODEL_REVISION', 'main')
_key = None
_key_until = 0
_key_last_fetch = float('-inf')
_key_retry_at = 0
_key_lock = asyncio.Lock()
_model = None
_tokenizer = None
_model_error = False
_lock = asyncio.Lock()
_pending = 0
_seen = OrderedDict()
_inference_jobs = set()
QUEUE_WAIT_SECONDS = 20
_external_generate = None
_external_ready = None
MAX_IMAGE_BODY_BYTES = 4_300_000
MAX_IMAGE_SOURCE_BYTES = 3 * 1024 * 1024
MAX_IMAGE_OUTPUT_BYTES = 3 * 1024 * 1024
MAX_IMAGE_PIXELS = 4_000_000
_image_pending = 0
_image_jobs = set()
_image_seen = OrderedDict()

def configure_shared_generator(callback, ready, model):
    global _external_generate, _external_ready, MODEL
    _external_generate=callback; _external_ready=ready; MODEL=model

def b64(value):
    return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))

async def public_key(kid):
    global _key, _key_until, _key_last_fetch, _key_retry_at
    def cached(now):
        if _key and now < _key_until:
            if _key.get('kid') == kid:
                return _key['jwk']
            # Forged key IDs must not force a Cloudflare request each time.
            if now < _key_last_fetch + 30:
                raise HTTPException(401, 'Unknown authorization key')
        if now < _key_retry_at:
            raise HTTPException(503, 'Authorization service unavailable')
        return None
    prior = cached(time.time())
    if prior is not None:
        return prior
    async with _key_lock:
        prior = cached(time.time())
        if prior is not None:
            return prior
        _key_last_fetch = time.time()
        try:
            async with httpx.AsyncClient(timeout=8, follow_redirects=False) as client:
                response = await client.get(KEY_URL)
            response.raise_for_status()
            value = response.json()
            if not isinstance(value, dict) or not isinstance(value.get('jwk'), dict) or not re.fullmatch(r'[a-f0-9]{24}', str(value.get('kid', ''))):
                raise ValueError('Invalid key response')
            _key = value
            _key_until = time.time() + 300
            _key_retry_at = 0
        except Exception:
            _key_retry_at = time.time() + 10
            raise HTTPException(503, 'Authorization service unavailable')
        if _key.get('kid') != kid:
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


def _image_options(options):
    if not isinstance(options, dict):
        raise HTTPException(400, 'Image options are required')
    operation = options.get('operation')
    fields = {'grayscale': {'operation'}, 'invert': {'operation'},
              'brightness': {'operation', 'factor'}, 'rotate': {'operation', 'angle'},
              'resize': {'operation', 'width', 'height'}}
    if not isinstance(operation, str) or operation not in fields or set(options) != fields[operation]:
        raise HTTPException(400, 'Choose grayscale, invert, brightness, rotate or resize with its required options')
    if operation == 'brightness':
        factor = options['factor']
        if type(factor) not in (int, float) or not .25 <= factor <= 2:
            raise HTTPException(400, 'Brightness factor must be between 0.25 and 2')
    elif operation == 'rotate':
        if type(options['angle']) not in (int, float) or options['angle'] not in (90, 180, 270):
            raise HTTPException(400, 'Rotation must be 90, 180 or 270 degrees')
    elif operation == 'resize':
        width, height = options['width'], options['height']
        if (type(width) is not int or type(height) is not int or not 32 <= width <= 2048 or
                not 32 <= height <= 2048 or width * height > MAX_IMAGE_PIXELS):
            raise HTTPException(400, 'Resize dimensions must be 32 to 2048 pixels and at most 4 megapixels')
    return operation


class _ImageOutput(io.BytesIO):
    def write(self, chunk):
        if self.tell() + len(chunk) > MAX_IMAGE_OUTPUT_BYTES:
            raise HTTPException(413, 'Edited PNG exceeds 3 MiB; choose a smaller output size')
        return super().write(chunk)


def _round_channel(value):
    # Avoid floor(value + .5): floating-point addition can round a value just
    # below .5 up to 1, whereas JavaScript Math.round correctly returns 0.
    lower = int(value)
    return lower + int(value - lower >= .5)


def _nearest_image(image, width, height):
    # ImageScript 1.3 samples floor(x * ((1 / width) * source_width)). Pillow's
    # standard resize samples pixel centers, which shifts several boundary pixels.
    if image.size == (width, height):
        return image
    source = image.tobytes()
    x_offsets = [4 * int(x * ((1 / width) * image.width)) for x in range(width)]
    y_scale = (1 / height) * image.height
    output = bytearray(4 * width * height)
    previous_y, line = -1, b''
    for y in range(height):
        source_y = int(y * y_scale)
        if source_y != previous_y:
            start = 4 * source_y * image.width
            line = b''.join(source[start + x:start + x + 4] for x in x_offsets)
            previous_y = source_y
        output[4 * y * width:4 * (y + 1) * width] = line
    return Image.frombytes('RGBA', (width, height), bytes(output))


def _process_image(data):
    """CPU-only, in-memory processing. This function never fetches or writes files."""
    if not isinstance(data, dict) or set(data) != {'image', 'options'}:
        raise HTTPException(400, 'Send a base64 image and image options')
    operation = _image_options(data['options'])
    options, encoded = data['options'], data['image']
    if not isinstance(encoded, str) or not encoded:
        raise HTTPException(400, 'Image must be raw base64 PNG or JPG')
    if len(encoded) > 4 * ((MAX_IMAGE_SOURCE_BYTES + 2) // 3):
        raise HTTPException(413, 'Source image exceeds 3 MiB')
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, TypeError):
        raise HTTPException(400, 'Image must be raw base64 PNG or JPG')
    if len(raw) > MAX_IMAGE_SOURCE_BYTES:
        raise HTTPException(413, 'Source image exceeds 3 MiB')
    try:
        with Image.open(io.BytesIO(raw), formats=['PNG', 'JPEG']) as probe:
            if probe.format not in {'PNG', 'JPEG'}:
                raise HTTPException(400, 'Use a static PNG or JPG image')
            if probe.width < 1 or probe.height < 1 or probe.width * probe.height > MAX_IMAGE_PIXELS:
                raise HTTPException(413, 'Source image must be at most 4 megapixels')
            if getattr(probe, 'n_frames', 1) != 1:
                raise HTTPException(400, 'Use a static PNG or JPG image')
            probe.verify()
        with Image.open(io.BytesIO(raw), formats=['PNG', 'JPEG']) as source:
            source.load()
            # Build a fresh bitmap so EXIF/GPS, ICC, comments and PNG text chunks
            # are never propagated. Do not apply EXIF orientation: the previous
            # editor operated on the stored pixel orientation as well.
            image = Image.frombytes('RGBA', source.size, source.convert('RGBA').tobytes())
    except HTTPException:
        raise
    except Image.DecompressionBombError:
        raise HTTPException(413, 'Source image must be at most 4 megapixels')
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError):
        raise HTTPException(400, 'Invalid or incomplete PNG or JPG image')
    if operation == 'rotate':
        image = image.transpose({90: Image.Transpose.ROTATE_90, 180: Image.Transpose.ROTATE_180,
                                 270: Image.Transpose.ROTATE_270}[options['angle']])
    elif operation == 'resize':
        image = _nearest_image(image, options['width'], options['height'])
    elif operation == 'grayscale':
        pixels = bytearray(image.tobytes())
        for at in range(0, len(pixels), 4):
            # Rec.709 with the previous editor's double-precision arithmetic
            # and Math.round behavior; ImageOps.grayscale uses different weights.
            gray = _round_channel(pixels[at] * .2126 + pixels[at + 1] * .7152 + pixels[at + 2] * .0722)
            pixels[at] = pixels[at + 1] = pixels[at + 2] = gray
        image = Image.frombytes('RGBA', image.size, bytes(pixels))
    else:
        table = ([255 - value for value in range(256)] if operation == 'invert' else
                 [max(0, min(255, _round_channel(value * options['factor']))) for value in range(256)])
        image = image.point(table * 3 + list(range(256)))
    image.info.clear()
    output = _ImageOutput()
    image.save(output, format='PNG', compress_level=1)
    return output.getvalue()


async def _image_body(request):
    try:
        length = int(request.headers.get('content-length', '0') or 0)
    except ValueError:
        raise HTTPException(400, 'Invalid content length')
    if length < 0:
        raise HTTPException(400, 'Invalid content length')
    if length > MAX_IMAGE_BODY_BYTES:
        raise HTTPException(413, 'Image request exceeds 4.3 MB')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_IMAGE_BODY_BYTES:
            raise HTTPException(413, 'Image request exceeds 4.3 MB')
        raw.extend(chunk)
    return bytes(raw)


def _image_finished(job):
    global _image_pending
    _image_jobs.discard(job)
    _image_pending -= 1
    # Retrieve exceptions when an HTTP caller has disconnected so asyncio never
    # logs an unobserved exception that could contain decoder input details.
    if not job.cancelled():
        job.exception()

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
    return {'service':'cloud-support-ai', 'version':'R129', 'state':'ready' if ready else 'error' if _model_error else 'loading', 'model':MODEL, 'pending':_pending, 'storesConversations':False}

@app.post('/api/cloud-ai/image/edit')
async def edit_image(request: Request):
    global _image_pending
    raw = await _image_body(request)
    claims = await verify_permit(request.headers.get('x-cloud-permit'), raw)
    if claims.get('purpose') != 'preview':
        raise HTTPException(403, 'A preview permit is required for image editing')
    if request.headers.get('content-type', '').split(';', 1)[0].strip().lower() != 'application/json':
        raise HTTPException(415, 'Send an application/json image request')
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeError):
        raise HTTPException(400, 'Invalid image request JSON')
    now = time.time()
    while _image_seen and next(iter(_image_seen.values())) < now:
        _image_seen.popitem(last=False)
    nonce = str(claims.get('jti', ''))
    if not re.fullmatch(r'[a-f0-9-]{36}', nonce):
        raise HTTPException(401, 'Invalid request identity')
    if nonce in _image_seen:
        raise HTTPException(409, 'Image request already used')
    if _image_pending >= 2 or len(_image_seen) >= 512:
        raise HTTPException(429, 'Image editor busy; try again shortly')
    # There is no await between checking the counter and reserving a slot.
    # No waiting queue or customer image/result cache is retained.
    _image_pending += 1
    _image_seen[nonce] = now + 180
    job = asyncio.create_task(asyncio.to_thread(_process_image, data))
    _image_jobs.add(job)
    job.add_done_callback(_image_finished)
    try:
        png = await asyncio.shield(job)
    except HTTPException:
        raise
    except asyncio.CancelledError:
        # The independent job and its completion callback own the slot. Any
        # number of caller cancellations cannot release it before the CPU stops.
        raise
    except Exception:
        raise HTTPException(503, 'Image editing is unavailable; try again shortly')
    return Response(png, media_type='image/png', headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})

async def _run_inference(data, claims, nonce):
    # This task owns capacity until the actual model call finishes. A browser
    # disconnect cannot release a thread/ZeroGPU lease that is still running.
    global _pending
    acquired = False
    try:
        try: await asyncio.wait_for(_lock.acquire(), timeout=QUEUE_WAIT_SECONDS)
        except asyncio.TimeoutError: raise HTTPException(429, 'A IA está ocupada. Tente novamente em instantes.', headers={'Retry-After':'3'})
        acquired = True
        text = await (_external_generate(data) if _external_generate else asyncio.to_thread(generate, data))
        text = normalize_reply(text, structured=is_structured_request(data))
        result = {'text':text, 'model':MODEL, 'requestId':data.get('requestId'), 'purpose':claims['purpose']}
        _seen[nonce]['result'] = result
        return result
    except HTTPException:
        _seen.pop(nonce, None)
        raise
    except asyncio.CancelledError:
        _seen.pop(nonce, None)
        raise
    except Exception as error:
        # A failed generation must not poison its identity for three minutes.
        # Keep diagnostic codes only; prompts and provider details stay private.
        _seen.pop(nonce, None)
        print('CLOUD_AI_INFERENCE_FAILED', type(error).__name__, flush=True)
        raise HTTPException(503, 'A IA não conseguiu concluir a resposta. Tente novamente em instantes.', headers={'Retry-After':'3'})
    finally:
        _pending -= 1
        if acquired: _lock.release()


def _inference_finished(job):
    _inference_jobs.discard(job)
    # Consume failures even if the requesting browser disconnected. Awaiting the
    # task still receives its HTTPException; no customer content is logged.
    if not job.cancelled():job.exception()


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
    while _seen:
        first=next(iter(_seen.values()))
        if first['until']>=now or first.get('job') in _inference_jobs:break
        _seen.popitem(last=False)
    nonce = str(claims.get('jti', ''))
    if not re.fullmatch(r'[a-f0-9-]{36}', nonce): raise HTTPException(401, 'Invalid request identity')
    prior = _seen.get(nonce)
    if prior:
        if prior.get('result'): return prior['result']
        raise HTTPException(409, 'Request already running', headers={'Retry-After':'3'})
    if _model is None and _external_generate is None: raise HTTPException(503, 'Model is not ready')
    if _pending >= 4 or len(_seen) >= 512: raise HTTPException(429, 'A IA está atendendo outras conversas. Aguarde um instante.', headers={'Retry-After':'3'})
    _seen[nonce] = {'until':now + 180}
    _pending += 1
    job=asyncio.create_task(_run_inference(data,claims,nonce))
    _seen[nonce]['job']=job;_inference_jobs.add(job);job.add_done_callback(_inference_finished)
    return await asyncio.shield(job)

if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='0.0.0.0', port=7860, access_log=False)

