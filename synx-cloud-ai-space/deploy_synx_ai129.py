"""Publish only the reviewed inference files to the existing SYNX Space."""
import json
import os
import time
import urllib.request
from pathlib import Path
from huggingface_hub import HfApi, CommitOperationAdd

ROOT=Path(__file__).resolve().parent
REPO='china12n/synx-cloud-ai-27b'
EXPECTED_PARENT='404a500076a1678a789efc14179abefb5f9e103e'
token=os.environ.get('HF_TOKEN')
if not token:raise SystemExit('The existing HF_TOKEN repository secret is unavailable.')
api=HfApi(token=token)
info=api.space_info(REPO)
if info.sha!=EXPECTED_PARENT:
    raise SystemExit('The Space changed after review. Refusing to replace a newer revision.')
files=['app.py','cloud_support.py','response_contract129.py']
operations=[CommitOperationAdd(path_in_repo=name,path_or_fileobj=str(ROOT/name))for name in files]
commit=api.create_commit(repo_id=REPO,repo_type='space',parent_commit=info.sha,
                         operations=operations,commit_message='R129: Portuguese replies, valid output and recoverable inference')
print('HF_COMMIT',commit.oid,flush=True)
base='https://china12n-synx-cloud-ai-27b.hf.space'
for _ in range(60):
    try:
        req=urllib.request.Request(base+'/health',headers={'User-Agent':'SynxReleaseVerifier/1.0'})
        with urllib.request.urlopen(req,timeout=15)as response:health=json.load(response)
        if health.get('version')=='R129':
            print('MODEL_PHASE',health.get('phase'),'INFERENCE_VERIFIED',bool(health.get('inferenceVerified')),flush=True)
            if health.get('ready') and health.get('inferenceVerified'):
                with urllib.request.urlopen(base+'/cloud-support/health',timeout=15)as response:support=json.load(response)
                if support.get('version')=='R129'and support.get('state')=='ready':
                    print('HF_RUNTIME_VERIFIED',json.dumps({'revision':commit.oid,'version':'R129','warmupSeconds':health.get('warmupSeconds'),'model':health.get('model')},ensure_ascii=False),flush=True)
                    break
            if health.get('phase')=='error':raise SystemExit('New inference warmup failed; inspect Space logs.')
    except (OSError,ValueError):pass
    time.sleep(8)
else:raise SystemExit('The new runtime was uploaded but warmup was not confirmed before the verification deadline.')
