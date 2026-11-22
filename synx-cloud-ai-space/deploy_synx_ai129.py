"""Publish reviewed inference files, then verify that exact running revision."""
import json
import os
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = 'china12n/synx-cloud-ai-27b'
BASE = 'https://china12n-synx-cloud-ai-27b.hf.space'
EXPECTED_PARENT = '971bc207a9bc07a669d243d797adedf172ba19e4'


def read_json(url):
    request = urllib.request.Request(url, headers={'User-Agent': 'SynxReleaseVerifier/1.0'})
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


def wait_for_runtime(api, revision, *, read=read_json, pause=time.sleep, attempts=60):
    for _ in range(attempts):
        try:
            info = api.space_info(REPO)
            if info.sha != revision:
                raise SystemExit('The Space changed during verification; inspect the newer revision.')
            runtime = info.runtime.raw if info.runtime else {}
            # The host can still serve the previous revision while the new image
            # starts. Its health (including an old error) is not release evidence.
            if runtime.get('sha') == revision:
                if runtime.get('stage') in {'BUILD_ERROR', 'RUNTIME_ERROR'}:
                    raise SystemExit('The target runtime failed; inspect Space logs.')
                health = read(BASE + '/health')
                if health.get('version') == 'R129':
                    print('MODEL_PHASE', health.get('phase'), 'INFERENCE_VERIFIED',
                          bool(health.get('inferenceVerified')), flush=True)
                    if health.get('phase') == 'error':
                        raise SystemExit('New inference warmup failed; inspect Space logs.')
                    if health.get('ready') and health.get('inferenceVerified'):
                        support = read(BASE + '/cloud-support/health')
                        if support.get('version') == 'R129' and support.get('state') == 'ready':
                            print('HF_RUNTIME_VERIFIED', json.dumps({
                                'revision': revision, 'version': 'R129',
                                'warmupSeconds': health.get('warmupSeconds'),
                                'model': health.get('model'),
                            }, ensure_ascii=False), flush=True)
                            return health
        except (OSError, ValueError):
            pass
        pause(8)
    raise SystemExit('The target runtime did not confirm inference before the verification deadline.')


def main():
    from huggingface_hub import HfApi, CommitOperationAdd, hf_hub_download
    token = os.environ.get('HF_TOKEN')
    if not token:
        raise SystemExit('The existing HF_TOKEN repository secret is unavailable.')
    api = HfApi(token=token)
    info = api.space_info(REPO)
    if info.sha != EXPECTED_PARENT:
        raise SystemExit('The Space changed after review. Refusing to replace a newer revision.')
    files = ['app.py', 'cloud_support.py', 'response_contract129.py', 'requirements.txt']
    operations = []
    for name in files:
        remote = Path(hf_hub_download(REPO, name, repo_type='space', revision=info.sha, token=token))
        if remote.read_bytes() != (ROOT / name).read_bytes():
            operations.append(CommitOperationAdd(path_in_repo=name, path_or_fileobj=str(ROOT / name)))
    revision = info.sha
    if operations:
        commit = api.create_commit(repo_id=REPO, repo_type='space', parent_commit=info.sha,
                                   operations=operations,
                                   commit_message='R137: ticket output, Portuguese and current ZeroGPU dependencies')
        revision = commit.oid
    print('HF_COMMIT', revision, 'CHANGED_FILES', len(operations), flush=True)
    wait_for_runtime(api, revision)


if __name__ == '__main__':
    main()
