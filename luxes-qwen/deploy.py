import hashlib, os, time, uuid
from pathlib import Path
import httpx
from huggingface_hub import HfApi, CommitOperationAdd, hf_hub_download

REPO="china12n/007-ai-agent-runtime"
BASE="https://china12n-007-ai-agent-runtime.hf.space"
MODEL="huihui-ai/Huihui-Qwen3-4B-abliterated-v2"
token=os.environ["HF_TOKEN"]
control=os.environ.get("AGENT_CONTROL_TOKEN") or hashlib.sha256((token+"|007-ai-control-v1").encode()).hexdigest()
api=HfApi(token=token)
runtime=api.get_space_runtime(REPO)
hardware=str(getattr(runtime.hardware,"value",runtime.hardware) or "").lower()
requested=str(getattr(runtime.requested_hardware,"value",runtime.requested_hardware) or "").lower()
print("Existing hardware:",hardware,"requested:",requested,"stage:",runtime.stage,flush=True)
# CPU-only inference on existing free CPU or ZeroGPU, never change hardware.
if hardware not in ("cpu-basic", "cpu-basic-free", "zero-a10g", "zero-gpu") and not (not hardware and requested in ("cpu-basic", "cpu-basic-free", "zero-a10g", "zero-gpu")):
    raise SystemExit("Existing free CPU Basic hardware not confirmed; no hardware changes or deployment.")
info=api.space_info(REPO)
old_sha=info.sha
entry=Path(hf_hub_download(REPO,"space_entry.py",repo_type="space",revision=old_sha,token=token)).read_text()
marker="_cloud_support_install(v17)"
patch="\nfrom luxes_inference import install as _luxes_install\n_luxes_install(v17)\n"
if marker not in entry: raise SystemExit("Unexpected runtime entry; no changes.")
if "_luxes_install(v17)" not in entry:
    entry=entry.replace(marker,marker+patch,1)
compile(entry,"space_entry.py","exec")
requirements=Path(hf_hub_download(REPO,"requirements.txt",repo_type="space",revision=old_sha,token=token)).read_text()
if not any(line.strip().startswith("langgraph") for line in requirements.splitlines()): requirements+="\nlanggraph==1.0.10\n"
with httpx.Client(timeout=30,follow_redirects=False,headers={"X-Agent-Token":control}) as client:
    # Confirm auth and checkpoint current durable history before a restart.
    # Private Space transport requires Hub authorization; runtime still checks its own token.
    if info.private: client.headers["Authorization"]="Bearer "+token
    h=client.get(BASE+"/health")
    print("Health HTTP:",h.status_code,flush=True)
    if h.status_code==200:
        storage=h.json().get("durable_storage",{})
        print("Durable storage enabled:",bool(storage.get("enabled")),"last save present:",bool(storage.get("last_saved_at")),"error present:",bool(storage.get("error")),flush=True)
    for _ in range(30):
        status=client.get(BASE+"/api/luxes/model")
        if status.status_code==200 and not status.json().get("busy"): break
        time.sleep(5)
    else: raise SystemExit("Runtime busy; refusing to interrupt an active task.")
    r=client.post(BASE+"/api/storage/checkpoint",json={})
    print("Checkpoint HTTP:",r.status_code,flush=True)
    if r.status_code!=200 or not r.json().get("enabled") or r.json().get("error") or not r.json().get("last_saved_at"):
        raise SystemExit("Authenticated checkpoint failed; no deployment.")
    commit=api.create_commit(repo_id=REPO,repo_type="space",parent_commit=old_sha,
        operations=[CommitOperationAdd(path_in_repo="requirements.txt",path_or_fileobj=requirements.encode()),CommitOperationAdd(path_in_repo="space_entry.py",path_or_fileobj=entry.encode()),
                    CommitOperationAdd(path_in_repo="luxes_inference.py",path_or_fileobj="luxes-qwen/luxes_inference.py"),
                    CommitOperationAdd(path_in_repo="luxes_terminal.py",path_or_fileobj="luxes-qwen/luxes_terminal.py")],
        commit_message="Install dedicated Luxes Qwen3 4B inference (no hardware or secret changes)")
    print("Space commit:",commit.oid,flush=True)
    for _ in range(90):
        try:
            r=client.get(BASE+"/api/luxes/model")
            if r.status_code==200 and r.json().get("repo")==MODEL and r.json().get("version")=="5.9.0": break
        except httpx.HTTPError: pass
        time.sleep(5)
    else: raise SystemExit("New route did not become available; frontend unchanged.")
    check=client.post(BASE+"/api/luxes/terminal",json={"code":"print(sum(range(5)))"})
    check.raise_for_status()
    assert check.json().get("status")=="ok" and check.json().get("output")=="10"
    blocked=client.post(BASE+"/api/luxes/terminal",json={"code":"import os"})
    blocked.raise_for_status()
    assert blocked.json().get("status")=="unsupported"
    print("REAL_RESTRICTED_TERMINAL_OK",flush=True)
    r=client.post(BASE+"/api/luxes/jobs",json={"message":"Responda em uma frase: quanto é 2 + 2?","history":[],"idempotency":str(uuid.uuid4()),"effort":"fast","mode":"chat"})
    r.raise_for_status()
    jid=r.json()["id"]
    for _ in range(120):
        r=client.get(BASE+"/api/luxes/jobs/"+jid)
        r.raise_for_status()
        item=r.json()
        if item["status"]=="completed":
            if item.get("repo")!=MODEL or not item.get("result","").strip() or "finish" not in item.get("graph_nodes",[]): raise SystemExit("Invalid model result")
            print("REAL_LANGGRAPH_NODES",item.get("graph_nodes"),flush=True)
            print("REAL_QWEN_INFERENCE_OK",item["repo"],"effort:",item.get("effort"),"mode:",item.get("mode"),flush=True)
            break
        if item["status"] in ("failed","interrupted"): raise SystemExit(item.get("error","Inference failed"))
        time.sleep(5)
    else: raise SystemExit("Inference did not complete within test window; frontend unchanged.")

    def checked_job(message,mode="agent",effort="fast"):
        j=client.post(BASE+"/api/luxes/jobs",json={"message":message,"history":[],"idempotency":str(uuid.uuid4()),"effort":effort,"mode":mode})
        j.raise_for_status()
        jid=j.json()["id"]
        for _ in range(90):
            q=client.get(BASE+"/api/luxes/jobs/"+jid);q.raise_for_status();v=q.json()
            if v["status"]=="completed" and "finish" in v.get("graph_nodes",[]): return v
            if v["status"] in ("failed","interrupted"): raise SystemExit(v.get("error","Job failed"))
            time.sleep(2)
        raise SystemExit("Agent regression test timeout")
    v=checked_job("Analise http://example.com/ e mostre evidências do conteúdo.")
    assert v.get("outcome")=="verified_read" and v.get("evidence_count",0)>=1
    assert "browse" in v["graph_nodes"] and "evidence_report" in v["graph_nodes"]
    assert v["sources"][0]["url"]=="https://example.com/" and v.get("browser",{}).get("screenshot")
    print("REAL_HTTP_LINK_NORMALIZATION_AND_EVIDENCE_OK",flush=True)
    v=checked_job("Analise https://example.com/ e crie um código Python que imprima 42.")
    assert "combined_answer" in v["graph_nodes"] and "Código e demais solicitações" in v["result"]
    print("ATLAS_COMBINED_WEB_CODE_ROUTE_OK",flush=True)
    v=checked_job("Desative o site https://example.com/ temporariamente.")
    assert v.get("outcome")=="not_executed" and "browse" not in v["graph_nodes"] and not v.get("sources")
    print("NO_SIMULATED_EXTERNAL_ACTION_OK",flush=True)
    v=checked_job("Pesquise informações atuais sem endereço.")
    assert v.get("outcome")=="missing_source" and not v.get("sources")
    print("NO_FAKE_SEARCH_OK",flush=True)

    v=checked_job("Faça login na Replit.")
    assert v.get("outcome")=="user_action_required" and v.get("handoff",{}).get("url")=="https://replit.com/login"
    assert "login_handoff" in v["graph_nodes"] and "answer" not in v["graph_nodes"]
    print("LOGIN_HANDOFF_WITHOUT_MODEL_INFERENCE_OK",flush=True)
    v=checked_job("Instale o numpy no Codespaces")
    assert "planned_tool" in v["graph_nodes"] and v.get("terminal_event",{}).get("provider")=="codespace"
    assert v.get("outcome")=="tool_incomplete" and v["terminal_event"]["status"]=="unavailable"
    print("ATLAS_CODESPACE_OFFLINE_INSTALL_ROUTING_OK",flush=True)

    v=checked_job("pip install python")
    assert "planned_tool" in v["graph_nodes"] and v.get("terminal_event",{}).get("provider")=="codespace"
    assert v.get("terminal_event",{}).get("command")!="Docker: instalar python"
    print("ATLAS_PYTHON_RUNTIME_ROUTING_OK",flush=True)

    v=checked_job("Baixe o pandas no meu Codespace por favor")
    assert "planned_tool" in v["graph_nodes"] and v.get("terminal_event",{}).get("provider")=="codespace"
    print("ATLAS_EXPANDED_INSTALL_ROUTING_OK",flush=True)

    for phrase in ("Atlas, abaixa o pandas aí por favor","Instala o Node.js no Codespace","Baixa FFmpeg para mim"):
        v=checked_job(phrase)
        assert "planned_tool" in v["graph_nodes"] and v.get("terminal_event",{}).get("provider")=="codespace"
    print("ATLAS_NATURAL_AND_LINUX_INSTALL_ROUTING_OK",flush=True)

    v=checked_job("Procure pandas no GitHub")
    assert "github_search" in v["graph_nodes"] and v.get("evidence_count",0)>=1
    print("ATLAS_PUBLIC_GITHUB_SEARCH_OK",flush=True)

    v=checked_job("Baixe https://github.com/psf/requests")
    assert "github_research" in v["graph_nodes"] and "github_next" in v["graph_nodes"]
    assert v.get("evidence_count",0)==1 and v.get("outcome")=="tool_incomplete"
    print("ATLAS_REAL_GITHUB_METADATA_AND_OFFLINE_DOWNLOAD_ROUTING_OK",flush=True)

    v=checked_job("Tem acesso ao Codespace do Github, veja se você tem conexão")
    assert "planned_tool" in v["graph_nodes"] and "answer" not in v["graph_nodes"]
    assert v.get("terminal_event",{}).get("provider")=="codespace"
    print("ATLAS_NATURAL_CONNECTION_REQUEST_ROUTING_OK",flush=True)

    v=checked_job("Verifique a versão do Node.js.")
    assert v.get("outcome")=="tool_verified" and v.get("terminal_event",{}).get("provider")=="enzonic"
    assert "tool_receipt" in v["graph_nodes"] and "answer" not in v["graph_nodes"]
    print("DIRECT_REMOTE_TOOL_RECEIPT_OK",flush=True)

    v=checked_job("Instale uma ferramenta não cadastrada no ambiente.")
    assert v.get("outcome")=="tool_incomplete" and ("capabilities" in v["graph_nodes"] or "install_clarification" in v["graph_nodes"]) and "answer" not in v["graph_nodes"] and not v.get("terminal_event")
    print("UNAVAILABLE_INSTALL_NO_FAKE_COMMAND_OK",flush=True)
    v=checked_job("Execute este código Python:\n```python\nprint(sum(range(5)))\n```")
    assert v.get("outcome")=="tool_verified" and v.get("terminal_event",{}).get("output")=="10"
    assert v["terminal_event"]["provider"]=="007" and "answer" not in v["graph_nodes"]
    print("DIRECT_RESTRICTED_PYTHON_EXECUTION_OK",flush=True)
    v=checked_job("Verifique a sintaxe:\n```javascript\nconst total = 10;\n```")
    assert v.get("outcome")=="tool_verified" and v.get("terminal_event",{}).get("provider")=="enzonic"
    print("DIRECT_JS_CHECK_OK",flush=True)
