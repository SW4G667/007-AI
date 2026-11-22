"""The requested GGUF on a leased GPU. Inference requires a signed site permit."""
import asyncio
import hashlib
import json
import os
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import gradio as gr
import spaces
from fastapi import FastAPI, HTTPException, Request
from huggingface_hub import hf_hub_download

import cloud_support
from response_contract129 import (conversation_prompt, is_structured_request,
                                  normalize_reply, english_reply,
                                  foreign_language_requested, generation_budget, REPLY_SCHEMA)

SPEC = json.loads(Path(__file__).with_name('model100.json').read_text())
state = {'phase': 'starting', 'ready': False}
weights_path = None


def prepare_weights():
    global weights_path
    try:
        state['phase'] = 'downloading'
        name = hf_hub_download(repo_id=SPEC['repository'], filename=SPEC['filename'],
                               revision=SPEC['revision'], cache_dir='/tmp/synx-model', token=False)
        path = Path(name)
        state['phase'] = 'verifying'
        if path.stat().st_size != SPEC['bytes']:
            raise ValueError('Unexpected model size')
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b''):
                digest.update(chunk)
        if digest.hexdigest() != SPEC['sha256']:
            raise ValueError('Unexpected model checksum')
        weights_path = str(path)
        state['phase'] = 'warming'
        result = gpu_generate({'system': 'Responda APENAS JSON compacto: {"text":"Olá!","action":null}. Sua fala deve ser apenas Olá!', 'message': 'Oi', 'history': [], '_warmup': True})
        state.update(phase='ready', ready=True, inferenceVerified=True,
                     warmupSeconds=result['elapsedSeconds'])
    except Exception as error:
        state.update(phase='error', ready=False, error=type(error).__name__)
        print('SYNX_MODEL_PREPARE_FAILED', type(error).__name__, flush=True)


def gpu_duration(data):
    return (45 if generation_budget(data)>384 else 30) if state.get('inferenceVerified') else 90


@spaces.GPU(duration=gpu_duration)
def gpu_generate(data):
    # Import CUDA libraries only in the worker after a GPU lease is granted.
    from llama_cpp import Llama, LlamaGrammar, llama_supports_gpu_offload
    import torch
    if not llama_supports_gpu_offload() or not torch.cuda.is_available():
        raise RuntimeError('A compatible GPU was not allocated')
    start = time.monotonic()
    model = Llama(model_path=weights_path, n_ctx=8192, n_gpu_layers=-1, n_threads=4,
                  n_batch=512, flash_attn=True, verbose=False)
    try:
        structured = is_structured_request(data)
        options = {'grammar': LlamaGrammar.from_json_schema(json.dumps(REPLY_SCHEMA), verbose=False)} if structured else {}
        result = model.create_completion(prompt=conversation_prompt(data),
                                         max_tokens=generation_budget(data),
                                         temperature=0.3, top_p=0.9, repeat_penalty=1.08,
                                         stop=['<|im_end|>', '<|endoftext|>'], **options)
        choice = result['choices'][0]
        text = normalize_reply(choice['text'], structured=structured,
                               finish_reason=choice.get('finish_reason'))
        display = json.loads(text)['text'] if structured else text
        if english_reply(display) and not foreign_language_requested(data['message']):
            # Reuse this already-loaded model and GPU lease. Sending the repair
            # back through HTTP would load the 13 GB model a second time.
            if time.monotonic() - start > 24:
                raise ValueError('A IA não concluiu a resposta em português. Tente novamente.')
            repair = {'system': 'Traduza o texto fornecido para português brasileiro. Retorne apenas a tradução, sem JSON e sem ações. Preserve nomes próprios, código, preços e URLs.',
                      'message': display, 'history': []}
            translated = model.create_completion(prompt=conversation_prompt(repair), max_tokens=256,
                                                  temperature=0.1, top_p=0.9, repeat_penalty=1.08,
                                                  stop=['<|im_end|>', '<|endoftext|>'])
            display = normalize_reply(translated['choices'][0]['text'], structured=False,
                                      finish_reason=translated['choices'][0].get('finish_reason'))
            if english_reply(display):
                raise ValueError('A IA não confirmou uma resposta em português. Tente novamente.')
            if structured:
                envelope = json.loads(text); envelope['text'] = display
                text = json.dumps(envelope, ensure_ascii=False, separators=(',', ':'))
            else:
                text = display
    finally:
        model.close()
    return {'text': text, 'elapsedSeconds': round(time.monotonic() - start, 3),
            'gpu': torch.cuda.get_device_name(0), 'usage': result.get('usage', {})}


async def generate(data):
    if not weights_path or state['phase'] == 'warming':
        raise RuntimeError('The model weights are not ready')
    result = await asyncio.to_thread(gpu_generate, data)
    state.update(phase='ready', ready=True, inferenceVerified=True)
    state['lastGenerationSeconds'] = result['elapsedSeconds']
    return result['text']


@asynccontextmanager
async def lifespan(_):
    from spaces.zero import startup as zero_startup
    zero_startup()
    threading.Thread(target=prepare_weights, daemon=True).start()
    yield


cloud_support.configure_shared_generator(generate, lambda: state['ready'], SPEC['repository'])
app = FastAPI(title='Synx CLOUD AI', docs_url=None, redoc_url=None, lifespan=lifespan)


@app.middleware('http')
async def gpu_request_context(request: Request, call_next):
    # Preserve the real HF proxy request for quota accounting. Never create or
    # alter an identity token or bypass the provider's GPU quotas.
    from spaces.utils import gradio_request_var
    context = gradio_request_var()
    reset = context.set(gr.Request(request=request))
    try:
        return await call_next(request)
    finally:
        context.reset(reset)


@app.get('/health')
async def health():
    return {'service': 'cloud-support-ai', 'version': 'R129', 'release':'R137', 'model': SPEC['repository'],
            'backend': 'llama-cpp-python-zeroGPU', **state}


app.mount('/cloud-support', cloud_support.app)

if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='0.0.0.0', port=7860, access_log=False)
