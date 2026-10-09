from __future__ import annotations

import asyncio
import hashlib
import hmac
import imaplib
import json
import os
import re
import time
import uuid
from email.header import decode_header, make_header
from typing import Any, Literal

import httpx
from fastapi import Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

import main_v11 as v11
import main_v2 as v2

v10 = v11.v10
legacy = v11.legacy
app = v11.app
runtime = v11.runtime

VERSION = "4.0.0"
v11.v5.VERSION = VERSION

# V6 is deliberately honest about what exists today: one local Qwen engine + real tools.
# Agent profiles are configurable roles over that engine. External providers are not advertised
# as active unless a real connector is configured later.
ROLE_RUNTIME_MODEL = {
    "planner": "core-local",
    "researcher": "scout-local",
    "builder": "forge-local",
    "reviewer": "audit-local",
}
ROLE_LABEL = {
    "planner": "Planejamento",
    "researcher": "Pesquisa",
    "builder": "Construção",
    "reviewer": "Verificação",
}
DEFAULT_TOOLS = {
    "planner": ["memory", "tasks", "projects"],
    "researcher": ["browser", "search", "crm"],
    "builder": ["projects", "files", "browser"],
    "reviewer": ["tasks", "logs", "browser"],
}
SECRET_RE = re.compile(r"(token|secret|password|cookie|authorization|api.?key|session)", re.I)
CORRELATION = re.compile(r"^[A-Za-z0-9_.:-]{6,96}$")


def _db():
    return legacy.db()


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _loads(value: Any, default: Any = None) -> Any:
    if not value:
        return default
    if isinstance(value, (dict, list)):
        return value
    try:
        return json.loads(value)
    except Exception:
        return default


def _redact(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: ("[REDACTED]" if SECRET_RE.search(str(k)) else _redact(v)) for k, v in value.items()}
    if isinstance(value, list):
        return [_redact(x) for x in value]
    if isinstance(value, str):
        # Basic bearer/API-token redaction in log strings.
        value = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9._~+\-/=]{12,}", r"\1[REDACTED]", value)
        value = re.sub(r"(?i)(magnus_[A-Za-z0-9._-]{8,})", "[REDACTED]", value)
        return value[:12000]
    return value


def _corr(value: str | None = None) -> str:
    if value and CORRELATION.match(value):
        return value
    return "c_" + uuid.uuid4().hex[:18]


def _ensure_schema() -> None:
    with _db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS workspace_settings (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                icon TEXT NOT NULL DEFAULT '✦',
                accent TEXT NOT NULL DEFAULT '#7c5cff',
                autonomy TEXT NOT NULL DEFAULT 'balanced',
                updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS agent_profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                role_key TEXT NOT NULL,
                role_label TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                avatar TEXT NOT NULL DEFAULT '',
                instructions TEXT NOT NULL DEFAULT '',
                tools TEXT NOT NULL DEFAULT '[]',
                autonomy TEXT NOT NULL DEFAULT 'balanced',
                memory_scope TEXT NOT NULL DEFAULT 'workspace',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_role ON agent_profiles(role_key);
            CREATE TABLE IF NOT EXISTS platform_jobs (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                title TEXT NOT NULL,
                request TEXT NOT NULL,
                status TEXT NOT NULL,
                phase TEXT NOT NULL,
                progress INTEGER NOT NULL DEFAULT 0,
                role_key TEXT NOT NULL,
                agent_id TEXT,
                model TEXT NOT NULL,
                autonomy TEXT NOT NULL,
                result TEXT,
                error TEXT,
                execution TEXT,
                correlation_id TEXT NOT NULL,
                cancel_requested INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL,
                started_at REAL,
                finished_at REAL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_platform_jobs_status_created ON platform_jobs(status, created_at);
            CREATE INDEX IF NOT EXISTS idx_platform_jobs_session_created ON platform_jobs(session_id, created_at DESC);
            CREATE TABLE IF NOT EXISTS job_steps (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                label TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                position INTEGER NOT NULL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_job_steps_job_position ON job_steps(job_id, position);
            CREATE TABLE IF NOT EXISTS notifications (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL DEFAULT '',
                resource_type TEXT NOT NULL DEFAULT '',
                resource_id TEXT NOT NULL DEFAULT '',
                read_at REAL,
                created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);
            CREATE TABLE IF NOT EXISTS audit_log_v6 (
                id TEXT PRIMARY KEY,
                actor TEXT NOT NULL,
                action TEXT NOT NULL,
                resource_type TEXT NOT NULL DEFAULT '',
                resource_id TEXT NOT NULL DEFAULT '',
                result TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                correlation_id TEXT NOT NULL,
                created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_audit_v6_created ON audit_log_v6(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_audit_v6_corr ON audit_log_v6(correlation_id);
            CREATE TABLE IF NOT EXISTS payment_records (
                id TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                provider_transaction_id TEXT UNIQUE,
                plan_key TEXT NOT NULL DEFAULT '',
                amount REAL NOT NULL,
                status TEXT NOT NULL,
                copy_paste TEXT NOT NULL DEFAULT '',
                payment_link TEXT NOT NULL DEFAULT '',
                expires_at REAL,
                provider_payload TEXT NOT NULL DEFAULT '{}',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL,
                completed_at REAL
            );
            CREATE TABLE IF NOT EXISTS payment_events (
                id TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                event_key TEXT UNIQUE NOT NULL,
                event_type TEXT NOT NULL,
                transaction_id TEXT NOT NULL DEFAULT '',
                payload TEXT NOT NULL,
                processed_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_payment_events_transaction ON payment_events(transaction_id);
            CREATE TABLE IF NOT EXISTS browser_control_state (
                id TEXT PRIMARY KEY,
                owner TEXT NOT NULL DEFAULT 'agent',
                viewport TEXT NOT NULL DEFAULT 'desktop',
                updated_at REAL NOT NULL
            );
            """
        )
        now = time.time()
        conn.execute(
            "INSERT OR IGNORE INTO workspace_settings(id,name,description,icon,accent,autonomy,updated_at) VALUES('default','Minha Equipe','Workspace de agentes autônomos','✦','#7c5cff','balanced',?)",
            (now,),
        )
        defaults = [
            ("planner", "Planejador", "planner", "Planejamento e coordenação"),
            ("researcher", "Pesquisador", "researcher", "Pesquisa e prospecção"),
            ("builder", "Dev", "builder", "Projetos e construção"),
            ("reviewer", "Revisor", "reviewer", "Verificação e qualidade"),
        ]
        for aid, name, role_key, role_label in defaults:
            conn.execute(
                """INSERT OR IGNORE INTO agent_profiles
                (id,name,role_key,role_label,provider,model,avatar,instructions,tools,autonomy,memory_scope,enabled,created_at,updated_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    aid,
                    name,
                    role_key,
                    role_label,
                    "local",
                    "Qwen/Qwen2.5-3B-Instruct",
                    "",
                    "",
                    _json(DEFAULT_TOOLS[role_key]),
                    "balanced",
                    "workspace",
                    1,
                    now,
                    now,
                ),
            )
        conn.execute(
            "INSERT OR IGNORE INTO browser_control_state(id,owner,viewport,updated_at) VALUES('default','agent','desktop',?)",
            (now,),
        )
        # Jobs interrupted by process restart become recoverable, not silently lost.
        conn.execute(
            "UPDATE platform_jobs SET status='queued',phase='recovered',progress=5,updated_at=? WHERE status IN ('planning','executing','verifying','running')",
            (now,),
        )
        conn.commit()


def _audit(action: str, *, actor: str = "system", resource_type: str = "", resource_id: str = "", result: str = "ok", detail: Any = "", correlation_id: str | None = None) -> str:
    cid = _corr(correlation_id)
    safe = _redact(detail)
    if not isinstance(safe, str):
        safe = _json(safe)
    try:
        with _db() as conn:
            conn.execute(
                "INSERT INTO audit_log_v6(id,actor,action,resource_type,resource_id,result,detail,correlation_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (str(uuid.uuid4()), actor[:120], action[:180], resource_type[:80], resource_id[:140], result[:40], safe[:12000], cid, time.time()),
            )
            conn.commit()
    except Exception:
        pass
    return cid


def _notify(kind: str, title: str, body: str = "", resource_type: str = "", resource_id: str = "") -> str:
    nid = str(uuid.uuid4())
    try:
        with _db() as conn:
            conn.execute(
                "INSERT INTO notifications(id,kind,title,body,resource_type,resource_id,created_at) VALUES(?,?,?,?,?,?,?)",
                (nid, kind[:80], title[:200], body[:3000], resource_type[:80], resource_id[:140], time.time()),
            )
            conn.commit()
    except Exception:
        pass
    return nid


def _workspace() -> dict[str, Any]:
    with _db() as conn:
        row = conn.execute("SELECT * FROM workspace_settings WHERE id='default'").fetchone()
    return dict(row) if row else {}


def _agents() -> list[dict[str, Any]]:
    with _db() as conn:
        rows = conn.execute("SELECT * FROM agent_profiles ORDER BY CASE role_key WHEN 'planner' THEN 1 WHEN 'researcher' THEN 2 WHEN 'builder' THEN 3 ELSE 4 END").fetchall()
    out = []
    for row in rows:
        item = dict(row)
        item["tools"] = _loads(item.get("tools"), []) or []
        item["enabled"] = bool(item.get("enabled"))
        item["engine"] = legacy.core.model_name
        item["display_model"] = "Qwen"
        out.append(item)
    return out


def _agent_for(role_key: str) -> dict[str, Any]:
    for item in _agents():
        if item["role_key"] == role_key and item["enabled"]:
            return item
    return {
        "id": role_key,
        "name": ROLE_LABEL.get(role_key, role_key.title()),
        "role_key": role_key,
        "role_label": ROLE_LABEL.get(role_key, role_key.title()),
        "provider": "local",
        "model": legacy.core.model_name,
        "display_model": "Qwen",
        "tools": DEFAULT_TOOLS.get(role_key, []),
        "autonomy": "balanced",
        "instructions": "",
    }


def _intent_role(text: str) -> str:
    return v10._intent_role(text)


def _job_row(row: Any) -> dict[str, Any]:
    item = dict(row)
    item["execution"] = _loads(item.get("execution"), {}) or {}
    item["cancel_requested"] = bool(item.get("cancel_requested"))
    return item


def _job_steps(job_id: str) -> list[dict[str, Any]]:
    with _db() as conn:
        rows = conn.execute("SELECT * FROM job_steps WHERE job_id=? ORDER BY position", (job_id,)).fetchall()
    return [dict(x) for x in rows]


def _set_job(job_id: str, *, status: str | None = None, phase: str | None = None, progress: int | None = None, result: str | None = None, error: str | None = None, execution: Any | None = None, finished: bool = False) -> None:
    fields = ["updated_at=?"]
    values: list[Any] = [time.time()]
    if status is not None:
        fields.append("status=?"); values.append(status)
    if phase is not None:
        fields.append("phase=?"); values.append(phase)
    if progress is not None:
        fields.append("progress=?"); values.append(max(0, min(100, int(progress))))
    if result is not None:
        fields.append("result=?"); values.append(result[:50000])
    if error is not None:
        fields.append("error=?"); values.append(error[:12000])
    if execution is not None:
        fields.append("execution=?"); values.append(_json(_redact(execution)))
    if finished:
        fields.append("finished_at=?"); values.append(time.time())
    values.append(job_id)
    with _db() as conn:
        conn.execute(f"UPDATE platform_jobs SET {', '.join(fields)} WHERE id=?", values)
        conn.commit()


def _step(job_id: str, kind: str, label: str, detail: str, status: str, position: int) -> None:
    now = time.time()
    with _db() as conn:
        existing = conn.execute("SELECT id FROM job_steps WHERE job_id=? AND position=?", (job_id, position)).fetchone()
        if existing:
            conn.execute("UPDATE job_steps SET kind=?,label=?,detail=?,status=?,updated_at=? WHERE id=?", (kind, label[:180], detail[:5000], status, now, existing["id"]))
        else:
            conn.execute("INSERT INTO job_steps(id,job_id,kind,label,detail,status,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)", (str(uuid.uuid4()), job_id, kind[:80], label[:180], detail[:5000], status, position, now, now))
        conn.commit()


def _cancel_requested(job_id: str) -> bool:
    with _db() as conn:
        row = conn.execute("SELECT cancel_requested,status FROM platform_jobs WHERE id=?", (job_id,)).fetchone()
    return bool(row and (row["cancel_requested"] or row["status"] == "canceled"))


async def _planner_summary(request: str, role: str) -> str:
    agent = _agent_for("planner")
    prompt = (
        "Produza um plano OPERACIONAL curto para a tarefa abaixo. Não exponha raciocínio interno. "
        "Use de 2 a 7 passos verificáveis, mencione apenas ferramentas realmente disponíveis no runtime (browser, CRM, projetos, arquivos, tarefas, e-mail quando conectado). "
        "Se a tarefa for simples, retorne um único passo.\n\nTarefa: " + request
    )
    system = "Você é um planejador de execução. Responda em PT-BR, apenas com plano factual. " + str(agent.get("instructions") or "")
    try:
        return (await legacy.core.chat(prompt, system=system))[:9000]
    except Exception as exc:
        return f"Plano automático indisponível; seguir execução direta para {ROLE_LABEL.get(role, role)}. ({type(exc).__name__})"


async def _verifier_summary(request: str, reply: str, execution: dict[str, Any]) -> str:
    prompt = (
        "Revise a consistência da ENTREGA abaixo contra a tarefa. Não revele raciocínio interno. "
        "Retorne no máximo 4 linhas: o que foi realmente concluído, o que não foi executado e qualquer risco observável. "
        "Não invente ações. Metadados de execução: " + _json(_redact(execution))[:5000] +
        "\n\nTarefa: " + request[:5000] + "\n\nEntrega: " + reply[:9000]
    )
    try:
        return (await legacy.core.chat(prompt, system="Você é um verificador de execução factual."))[:6000]
    except Exception as exc:
        return f"Verificação textual indisponível ({type(exc).__name__}); os metadados da execução foram preservados."


async def _execute_job(job_id: str) -> None:
    with _db() as conn:
        row = conn.execute("SELECT * FROM platform_jobs WHERE id=?", (job_id,)).fetchone()
    if not row:
        return
    job = _job_row(row)
    cid = job["correlation_id"]
    if _cancel_requested(job_id):
        _set_job(job_id, status="canceled", phase="canceled", progress=0, finished=True)
        return
    try:
        with _db() as conn:
            conn.execute("UPDATE platform_jobs SET status='planning',phase='planning',progress=8,started_at=COALESCE(started_at,?),updated_at=? WHERE id=?", (time.time(), time.time(), job_id))
            conn.commit()
        _step(job_id, "plan", "Planejamento", "Organizando subtarefas sem expor raciocínio interno.", "running", 1)
        plan = await _planner_summary(job["request"], job["role_key"])
        _step(job_id, "plan", "Planejamento", plan, "done", 1)
        _set_job(job_id, phase="executing", status="executing", progress=28)
        if _cancel_requested(job_id):
            _set_job(job_id, status="canceled", phase="canceled", progress=28, finished=True)
            return

        agent = _agent_for(job["role_key"])
        _step(job_id, "execute", f"{agent['name']} · Qwen", "Executando com ferramentas reais autorizadas.", "running", 2)
        runtime_model = ROLE_RUNTIME_MODEL.get(job["role_key"], "qwen-local")
        body = v10.ChatV31In(
            message=job["request"],
            session_id=job["session_id"],
            system=(str(agent.get("instructions") or "").strip() or None),
            effort="balanced" if job["autonomy"] != "assisted" else "fast",
            model=runtime_model,
            team_mode=True,
        )
        result = await v10.chat_v31(body, os.getenv("AGENT_CONTROL_TOKEN") or None)
        reply = str(result.get("reply") or "A execução terminou sem resposta textual.")
        execution = dict(result.get("execution") or {})
        execution.update({
            "platform": "v6",
            "agent_id": agent["id"],
            "agent_name": agent["name"],
            "display_model": "Qwen",
            "engine": legacy.core.model_name,
            "correlation_id": cid,
            "tools_used": [x.get("type") for x in result.get("actions", []) if isinstance(x, dict)],
        })
        _step(job_id, "execute", f"{agent['name']} · Qwen", _json({"actions": result.get("actions", []), "summary": reply[:1000]}), "done", 2)
        _set_job(job_id, phase="verifying", status="verifying", progress=78, result=reply, execution=execution)
        if _cancel_requested(job_id):
            _set_job(job_id, status="canceled", phase="canceled", progress=78, finished=True)
            return
        _step(job_id, "verify", "Verificação", "Conferindo consistência, estado e evidências observáveis.", "running", 3)
        verification = await _verifier_summary(job["request"], reply, execution)
        execution["verification"] = verification
        _step(job_id, "verify", "Verificação", verification, "done", 3)
        ok = bool(result.get("ok", True))
        if ok:
            _set_job(job_id, status="completed", phase="completed", progress=100, result=reply, execution=execution, finished=True)
            _notify("task_completed", "Tarefa concluída", job["title"], "job", job_id)
            _audit("job.completed", actor=agent["name"], resource_type="job", resource_id=job_id, result="ok", detail={"verification": verification}, correlation_id=cid)
        else:
            message = str(result.get("error") or "Execução interrompida")
            _set_job(job_id, status="failed", phase="failed", progress=100, result=reply, error=message, execution=execution, finished=True)
            _notify("task_failed", "Tarefa falhou", message[:280], "job", job_id)
            _audit("job.failed", actor=agent["name"], resource_type="job", resource_id=job_id, result="error", detail=message, correlation_id=cid)
    except Exception as exc:
        message = str(exc)[:8000]
        _set_job(job_id, status="failed", phase="failed", progress=100, error=message, finished=True)
        _step(job_id, "error", "Falha controlada", message, "error", 99)
        _notify("task_failed", "Tarefa falhou", message[:280], "job", job_id)
        _audit("job.failed", resource_type="job", resource_id=job_id, result="error", detail=message, correlation_id=cid)


_job_worker: asyncio.Task | None = None
_job_lock = asyncio.Lock()


async def _worker_loop() -> None:
    while True:
        try:
            with _db() as conn:
                row = conn.execute("SELECT id FROM platform_jobs WHERE status='queued' ORDER BY created_at ASC LIMIT 1").fetchone()
            if not row:
                await asyncio.sleep(0.8)
                continue
            await _execute_job(str(row["id"]))
        except asyncio.CancelledError:
            return
        except Exception as exc:
            _audit("worker.error", result="error", detail=str(exc))
            await asyncio.sleep(1.5)


async def _ensure_worker() -> None:
    global _job_worker
    if _job_worker and not _job_worker.done():
        return
    async with _job_lock:
        if _job_worker and not _job_worker.done():
            return
        _job_worker = asyncio.create_task(_worker_loop(), name="007-platform-v6-worker")


class WorkspaceIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)
    icon: str = Field(default="✦", max_length=16)
    accent: str = Field(default="#7c5cff", pattern=r"^#[0-9A-Fa-f]{6}$")
    autonomy: Literal["assisted", "balanced", "autonomous"] = "balanced"


class AgentIn(BaseModel):
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]{1,50}$")
    name: str = Field(min_length=1, max_length=100)
    role_key: Literal["planner", "researcher", "builder", "reviewer"]
    role_label: str = Field(min_length=1, max_length=160)
    avatar: str = Field(default="", max_length=400)
    instructions: str = Field(default="", max_length=8000)
    tools: list[str] = Field(default_factory=list, max_length=30)
    autonomy: Literal["assisted", "balanced", "autonomous"] = "balanced"
    memory_scope: Literal["user", "workspace", "project", "task"] = "workspace"
    enabled: bool = True


class JobCreateIn(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    session_id: str = Field(default="default", min_length=1, max_length=100)
    agent_id: str | None = Field(default=None, max_length=60)
    autonomy: Literal["assisted", "balanced", "autonomous"] | None = None


class JobControlIn(BaseModel):
    action: Literal["cancel", "retry", "pause", "resume"]


class BrowserControlIn(BaseModel):
    action: Literal["takeover", "release", "tap", "type", "key", "scroll", "viewport", "snapshot", "goto"]
    x: float | None = None
    y: float | None = None
    text: str | None = Field(default=None, max_length=5000)
    key: str | None = Field(default=None, max_length=40)
    delta_y: float | None = None
    mode: Literal["mobile", "desktop"] | None = None
    url: str | None = Field(default=None, max_length=2000)


class GithubConfigIn(BaseModel):
    token: str = Field(min_length=20, max_length=500)


class GithubActionIn(BaseModel):
    action: Literal["repos", "branches", "read_file", "create_branch", "write_file", "create_pr", "issues", "pulls", "compare"]
    repo: str | None = Field(default=None, max_length=220)
    branch: str | None = Field(default=None, max_length=180)
    path: str | None = Field(default=None, max_length=600)
    content: str | None = Field(default=None, max_length=120000)
    message: str | None = Field(default=None, max_length=500)
    sha: str | None = Field(default=None, max_length=120)
    base: str | None = Field(default=None, max_length=180)
    head: str | None = Field(default=None, max_length=180)
    title: str | None = Field(default=None, max_length=300)
    body: str | None = Field(default=None, max_length=10000)


class MagnusConfigIn(BaseModel):
    api_key: str = Field(min_length=8, max_length=500)
    webhook_secret: str | None = Field(default=None, max_length=500)


class MagnusCreateIn(BaseModel):
    amount: float = Field(gt=0, le=100000)
    description: str = Field(default="Assinatura", max_length=300)
    plan_key: str = Field(default="", max_length=80)
    payer_name: str | None = Field(default=None, max_length=160)
    payer_document: str | None = Field(default=None, max_length=40)
    fee_to_customer: bool = False


class MagnusCheckIn(BaseModel):
    payment_id: str = Field(min_length=8, max_length=120)


class ChatV6In(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    session_id: str = Field(default="default", min_length=1, max_length=100)
    effort: Literal["fast", "balanced", "deep", "max"] = "balanced"
    model: str = Field(default="auto", max_length=100)
    team_mode: bool = True


_ensure_schema()

# ---------- health + core state ----------
for p in ("/health", "/health-v2"):
    try:
        v11.v5._remove(p, "GET")
    except Exception:
        pass


@app.get("/health")
async def health_v6():
    await _ensure_worker()
    base = await v10.health_v31()
    base.update({
        "version": VERSION,
        "agent_engine": "007-platform-v6",
        "local_only": True,
        "external_model_apis": False,
        "actual_model": legacy.core.model_name,
        "jobs_persistent": True,
        "browser_takeover": True,
        "workspace_configurable": True,
        "team_names_hardcoded": False,
    })
    caps = set(base.get("capabilities") or [])
    caps.update(["persistent_jobs", "job_cancel", "browser_takeover", "mobile_browser_control", "workspace_settings", "agent_profiles", "audit_log", "notifications", "github_connector", "magnuspay_connector"])
    base["capabilities"] = sorted(caps)
    return base


@app.get("/health-v2")
async def health_v6_alias():
    return await health_v6()


@app.get("/api/v6/state")
async def state_v6(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await _ensure_worker()
    with _db() as conn:
        counts = {
            "jobs_running": conn.execute("SELECT COUNT(*) FROM platform_jobs WHERE status IN ('planning','executing','verifying')").fetchone()[0],
            "jobs_waiting": conn.execute("SELECT COUNT(*) FROM platform_jobs WHERE status='queued'").fetchone()[0],
            "leads": conn.execute("SELECT COUNT(*) FROM leads").fetchone()[0],
            "notifications": conn.execute("SELECT COUNT(*) FROM notifications WHERE read_at IS NULL").fetchone()[0],
            "projects": conn.execute("SELECT COUNT(*) FROM projects").fetchone()[0] if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").fetchone() else 0,
        }
        bc = conn.execute("SELECT owner,viewport,updated_at FROM browser_control_state WHERE id='default'").fetchone()
    return {
        "version": VERSION,
        "workspace": _workspace(),
        "agents": _agents(),
        "counts": counts,
        "browser_control": dict(bc) if bc else {"owner": "agent", "viewport": "desktop"},
        "runtime": {"provider": "local", "model": "Qwen", "engine": legacy.core.model_name},
        "auth": {"mode": "single-owner", "supabase_configured": False, "multiuser_ready": False},
    }


# ---------- workspace + agents ----------
@app.get("/api/v6/workspace")
async def workspace_get(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    return _workspace()


@app.post("/api/v6/workspace")
async def workspace_set(body: WorkspaceIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with _db() as conn:
        conn.execute("UPDATE workspace_settings SET name=?,description=?,icon=?,accent=?,autonomy=?,updated_at=? WHERE id='default'", (body.name, body.description, body.icon, body.accent, body.autonomy, time.time()))
        conn.commit()
    _audit("workspace.updated", actor="owner", resource_type="workspace", resource_id="default", detail={"name": body.name, "autonomy": body.autonomy})
    return _workspace()


@app.get("/api/v6/agents")
async def agents_get(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    return {"agents": _agents(), "actual_engine": legacy.core.model_name, "actual_model": "Qwen", "external_providers_active": []}


@app.post("/api/v6/agents")
async def agents_set(body: AgentIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    now = time.time()
    with _db() as conn:
        # One active profile per role in current local runtime.
        existing = conn.execute("SELECT id FROM agent_profiles WHERE role_key=?", (body.role_key,)).fetchone()
        target = existing["id"] if existing else body.id
        conn.execute(
            """INSERT INTO agent_profiles(id,name,role_key,role_label,provider,model,avatar,instructions,tools,autonomy,memory_scope,enabled,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,role_key=excluded.role_key,role_label=excluded.role_label,avatar=excluded.avatar,instructions=excluded.instructions,tools=excluded.tools,autonomy=excluded.autonomy,memory_scope=excluded.memory_scope,enabled=excluded.enabled,updated_at=excluded.updated_at""",
            (target, body.name, body.role_key, body.role_label, "local", legacy.core.model_name, body.avatar, body.instructions, _json(sorted(set(body.tools))), body.autonomy, body.memory_scope, 1 if body.enabled else 0, now, now),
        )
        conn.commit()
    _audit("agent.updated", actor="owner", resource_type="agent", resource_id=body.role_key, detail={"name": body.name, "tools": body.tools, "autonomy": body.autonomy})
    return {"ok": True, "agent": _agent_for(body.role_key)}


# ---------- truthful model registry ----------
try:
    v11.v5._remove("/api/models", "GET")
except Exception:
    pass


@app.get("/api/models")
async def models_v6(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    return {
        "active": "auto",
        "local_only": True,
        "external_model_apis": False,
        "engine": legacy.core.model_name,
        "models": [
            {"id": "auto", "name": "AUTO", "provider": "007 Router", "available": True, "kind": "router", "engine": legacy.core.model_name, "role": "Roteia para o perfil adequado", "note": "Escolhe o agente conforme a tarefa; o modelo real disponível agora é Qwen local."},
            {"id": "qwen-local", "name": "Qwen", "provider": "Local / Hugging Face", "available": True, "kind": "local-engine", "engine": legacy.core.model_name, "role": "Modelo real ativo", "note": "Executa no runtime local. Nenhum provedor externo é mostrado como conectado sem integração real."},
        ],
        "agents": _agents(),
    }


# ---------- compatibility chat without synthetic team chatter ----------
try:
    v11.v5._remove("/api/chat", "POST")
except Exception:
    pass


@app.post("/api/chat")
async def chat_v6(body: ChatV6In, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    role = _intent_role(body.message) if body.model in {"auto", "qwen-local", "007-team"} else (body.model if body.model in ROLE_RUNTIME_MODEL else _intent_role(body.message))
    agent = _agent_for(role)
    forwarded = v10.ChatV31In(
        message=body.message,
        session_id=body.session_id,
        effort=body.effort,
        model=ROLE_RUNTIME_MODEL.get(role, "qwen-local"),
        team_mode=body.team_mode,
        system=(agent.get("instructions") or None),
    )
    result = await v10.chat_v31(forwarded, x_agent_token)
    execution = result.setdefault("execution", {})
    execution.update({"orchestrator": "007-platform-v6", "agent_id": agent["id"], "agent_name": agent["name"], "display_model": "Qwen", "engine": legacy.core.model_name})
    result.pop("team_messages", None)
    result["responded_by"] = f"{agent['name']} · Qwen"
    result["activity_summary"] = {
        "agent": agent["name"],
        "model": "Qwen",
        "actions": [x.get("type") for x in result.get("actions", []) if isinstance(x, dict)],
        "leads_saved": int(execution.get("leads_saved") or 0),
    }
    return result


# ---------- persistent async jobs ----------
@app.post("/api/v6/jobs")
async def jobs_create(body: JobCreateIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await _ensure_worker()
    role = _intent_role(body.message)
    agent = _agent_for(role)
    if body.agent_id:
        for candidate in _agents():
            if candidate["id"] == body.agent_id and candidate["enabled"]:
                agent = candidate; role = candidate["role_key"]; break
    autonomy = body.autonomy or str(_workspace().get("autonomy") or "balanced")
    job_id = str(uuid.uuid4())
    cid = _corr()
    now = time.time()
    with _db() as conn:
        conn.execute(
            "INSERT INTO platform_jobs(id,session_id,title,request,status,phase,progress,role_key,agent_id,model,autonomy,correlation_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (job_id, body.session_id, body.message[:180], body.message, "queued", "queued", 0, role, agent["id"], legacy.core.model_name, autonomy, cid, now, now),
        )
        conn.commit()
    _audit("job.created", actor="owner", resource_type="job", resource_id=job_id, detail={"role": role, "agent": agent["name"]}, correlation_id=cid)
    return {"id": job_id, "status": "queued", "phase": "queued", "progress": 0, "agent": agent, "display_model": "Qwen", "correlation_id": cid}


@app.get("/api/v6/jobs")
async def jobs_list(limit: int = Query(default=50, ge=1, le=200), x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await _ensure_worker()
    with _db() as conn:
        rows = conn.execute("SELECT * FROM platform_jobs ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
    return [{**_job_row(r), "steps": _job_steps(r["id"])} for r in rows]


@app.get("/api/v6/jobs/{job_id}")
async def job_get(job_id: str, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await _ensure_worker()
    with _db() as conn:
        row = conn.execute("SELECT * FROM platform_jobs WHERE id=?", (job_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Tarefa não encontrada")
    return {**_job_row(row), "steps": _job_steps(job_id)}


@app.post("/api/v6/jobs/{job_id}/control")
async def job_control(job_id: str, body: JobControlIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with _db() as conn:
        row = conn.execute("SELECT status FROM platform_jobs WHERE id=?", (job_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Tarefa não encontrada")
        if body.action == "cancel":
            conn.execute("UPDATE platform_jobs SET cancel_requested=1,status='canceled',phase='canceled',updated_at=?,finished_at=COALESCE(finished_at,?) WHERE id=?", (time.time(), time.time(), job_id))
        elif body.action == "retry":
            conn.execute("UPDATE platform_jobs SET cancel_requested=0,status='queued',phase='queued',progress=0,result=NULL,error=NULL,execution=NULL,started_at=NULL,finished_at=NULL,updated_at=? WHERE id=?", (time.time(), job_id))
            conn.execute("DELETE FROM job_steps WHERE job_id=?", (job_id,))
        elif body.action == "pause":
            if row["status"] == "queued":
                conn.execute("UPDATE platform_jobs SET status='paused',phase='paused',updated_at=? WHERE id=?", (time.time(), job_id))
            else:
                raise HTTPException(409, "Só é possível pausar antes da etapa ativa terminar; use Parar para interromper a execução atual")
        elif body.action == "resume":
            if row["status"] == "paused":
                conn.execute("UPDATE platform_jobs SET status='queued',phase='queued',updated_at=? WHERE id=?", (time.time(), job_id))
            else:
                raise HTTPException(409, "A tarefa não está pausada")
        conn.commit()
    if body.action == "cancel":
        try:
            await legacy.browser.close()
        except Exception:
            pass
    await _ensure_worker()
    _audit(f"job.{body.action}", actor="owner", resource_type="job", resource_id=job_id)
    return {"ok": True, "action": body.action}


# ---------- browser: mobile takeover / manual keyboard ----------
def _browser_control_state(owner: str | None = None, viewport: str | None = None) -> dict[str, Any]:
    with _db() as conn:
        row = conn.execute("SELECT * FROM browser_control_state WHERE id='default'").fetchone()
        current = dict(row) if row else {"id": "default", "owner": "agent", "viewport": "desktop"}
        owner = owner or current.get("owner", "agent")
        viewport = viewport or current.get("viewport", "desktop")
        conn.execute("INSERT INTO browser_control_state(id,owner,viewport,updated_at) VALUES('default',?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,viewport=excluded.viewport,updated_at=excluded.updated_at", (owner, viewport, time.time()))
        conn.commit()
    return {"owner": owner, "viewport": viewport}


@app.post("/api/v6/browser/control")
async def browser_control(body: BrowserControlIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    action = body.action
    # These are user-driven actions; typed text is intentionally never logged or passed to a model.
    if action == "takeover":
        state = _browser_control_state("user", body.mode or "mobile")
        snap = await legacy.browser.manual_action({"action": "viewport", "mode": state["viewport"]})
        _audit("browser.takeover", actor="owner", resource_type="browser", detail={"viewport": state["viewport"]})
        return {"ok": True, "control": state, "browser": snap}
    if action == "release":
        state = _browser_control_state("agent", body.mode)
        _audit("browser.release", actor="owner", resource_type="browser", detail={"viewport": state["viewport"]})
        return {"ok": True, "control": state, "browser": await legacy.browser.state(include_screenshot=True)}
    with _db() as conn:
        state_row = conn.execute("SELECT owner,viewport FROM browser_control_state WHERE id='default'").fetchone()
    state = dict(state_row) if state_row else {"owner": "agent", "viewport": "desktop"}
    if action in {"tap", "type", "key", "scroll", "viewport"} and state.get("owner") != "user":
        raise HTTPException(409, "Assuma o controle do navegador antes de interagir manualmente")
    payload: dict[str, Any] = {"action": action}
    if action == "tap": payload.update({"x": body.x, "y": body.y})
    elif action == "type": payload["text"] = body.text or ""
    elif action == "key": payload["key"] = body.key or "Enter"
    elif action == "scroll": payload["delta_y"] = body.delta_y or 420
    elif action == "viewport":
        payload["mode"] = body.mode or "mobile"; _browser_control_state("user", payload["mode"])
    elif action == "goto": payload["url"] = body.url or ""
    result = await legacy.browser.manual_action(payload)
    if action != "type":
        _audit(f"browser.{action}", actor="owner", resource_type="browser", detail={k: v for k, v in payload.items() if k != "text"})
    return {"ok": True, "control": _browser_control_state(), "browser": result}


# ---------- integrations ----------
async def _gh_request(method: str, path: str, *, body: dict | None = None, params: dict | None = None) -> Any:
    cfg = v2._load_secret("github")
    if not cfg or not cfg.get("token"):
        raise HTTPException(409, "GitHub desconectado")
    headers = {"Accept": "application/vnd.github+json", "Authorization": f"Bearer {cfg['token']}", "X-GitHub-Api-Version": "2022-11-28"}
    async with httpx.AsyncClient(timeout=35, headers=headers, follow_redirects=True) as client:
        res = await client.request(method, "https://api.github.com" + path, json=body, params=params)
    if res.status_code >= 400:
        detail = ""
        try: detail = str(res.json().get("message") or "")
        except Exception: detail = res.text[:400]
        raise HTTPException(res.status_code if res.status_code < 500 else 502, f"GitHub: {detail or 'falha na API'}")
    return res.json() if res.text else {}


@app.get("/api/v6/integrations")
async def integrations_v6(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    email = v2._load_secret("email") or {}
    gh = v2._load_secret("github") or {}
    magnus = v2._load_secret("magnuspay") or {}
    return {
        "browser": {"connected": True, "provider": "Playwright Chromium", "mode": legacy.browser.mode, "status": "ready"},
        "email": {"connected": bool(email.get("email") and email.get("app_password")), "provider": "SMTP + IMAP", "account": email.get("email", "")},
        "github": {"connected": bool(gh.get("token")), "provider": "GitHub REST API", "account": gh.get("login", "")},
        "magnuspay": {"connected": bool(magnus.get("api_key")), "provider": "MagnusPay", "mode": "PIX real" if magnus.get("api_key") else "desconectado"},
        "supabase": {"connected": False, "provider": "Supabase", "mode": "migration pronta; projeto ainda não vinculado"},
        "google_drive": {"connected": False, "provider": "Google Drive", "mode": "não configurado"},
        "webhook": {"connected": True, "provider": "HTTP", "mode": "MagnusPay webhook endpoint disponível após configurar secret"},
    }


@app.post("/api/v6/github/config")
async def github_config(body: GithubConfigIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    token = body.token.strip()
    headers = {"Accept": "application/vnd.github+json", "Authorization": f"Bearer {token}", "X-GitHub-Api-Version": "2022-11-28"}
    async with httpx.AsyncClient(timeout=25, headers=headers) as client:
        res = await client.get("https://api.github.com/user")
    if res.status_code != 200:
        raise HTTPException(400, "Token do GitHub inválido ou sem acesso à conta")
    me = res.json()
    v2._save_secret("github", {"token": token, "login": me.get("login", "")})
    _audit("integration.github.connected", actor="owner", resource_type="integration", resource_id="github", detail={"login": me.get("login")})
    return {"ok": True, "login": me.get("login", "")}


@app.post("/api/v6/github/action")
async def github_action(body: GithubActionIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    action = body.action
    repo = (body.repo or "").strip()
    if action == "repos":
        data = await _gh_request("GET", "/user/repos", params={"per_page": 100, "sort": "updated", "affiliation": "owner,collaborator,organization_member"})
        return {"repos": [{"full_name": x.get("full_name"), "private": x.get("private"), "default_branch": x.get("default_branch"), "updated_at": x.get("updated_at")} for x in data]}
    if not re.match(r"^[^/\s]+/[^/\s]+$", repo):
        raise HTTPException(400, "Repo deve estar no formato owner/repo")
    if action == "branches":
        return {"branches": await _gh_request("GET", f"/repos/{repo}/branches", params={"per_page": 100})}
    if action == "read_file":
        if not body.path: raise HTTPException(400, "Informe o caminho do arquivo")
        params = {"ref": body.branch} if body.branch else None
        return await _gh_request("GET", f"/repos/{repo}/contents/{body.path.lstrip('/')}", params=params)
    if action == "create_branch":
        if not body.branch: raise HTTPException(400, "Informe a nova branch")
        base = body.base or "main"
        ref = await _gh_request("GET", f"/repos/{repo}/git/ref/heads/{base}")
        sha = ((ref.get("object") or {}).get("sha") or "")
        if not sha: raise HTTPException(409, "Não consegui resolver a branch base")
        data = await _gh_request("POST", f"/repos/{repo}/git/refs", body={"ref": f"refs/heads/{body.branch}", "sha": sha})
        _audit("github.branch.created", actor="owner", resource_type="github", resource_id=repo, detail={"branch": body.branch, "base": base})
        return data
    if action == "write_file":
        import base64
        if not body.path or body.content is None or not body.branch or not body.message:
            raise HTTPException(400, "write_file requer path, content, branch e message")
        payload = {"message": body.message, "content": base64.b64encode(body.content.encode()).decode(), "branch": body.branch}
        if body.sha: payload["sha"] = body.sha
        data = await _gh_request("PUT", f"/repos/{repo}/contents/{body.path.lstrip('/')}", body=payload)
        _audit("github.file.written", actor="owner", resource_type="github", resource_id=repo, detail={"path": body.path, "branch": body.branch, "commit": (data.get("commit") or {}).get("sha")})
        return data
    if action == "create_pr":
        if not body.head or not body.base or not body.title: raise HTTPException(400, "create_pr requer head, base e title")
        data = await _gh_request("POST", f"/repos/{repo}/pulls", body={"title": body.title, "head": body.head, "base": body.base, "body": body.body or ""})
        _audit("github.pr.created", actor="owner", resource_type="github", resource_id=repo, detail={"number": data.get("number"), "head": body.head, "base": body.base})
        return data
    if action == "issues":
        return {"issues": await _gh_request("GET", f"/repos/{repo}/issues", params={"state": "all", "per_page": 50})}
    if action == "pulls":
        return {"pulls": await _gh_request("GET", f"/repos/{repo}/pulls", params={"state": "all", "per_page": 50})}
    if action == "compare":
        if not body.base or not body.head: raise HTTPException(400, "compare requer base e head")
        return await _gh_request("GET", f"/repos/{repo}/compare/{body.base}...{body.head}")
    raise HTTPException(400, "Ação GitHub não suportada")


@app.get("/api/v6/email/inbox")
async def email_inbox(limit: int = Query(default=20, ge=1, le=50), x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    cfg = v2._load_secret("email")
    if not cfg:
        raise HTTPException(409, "E-mail desconectado")
    def _read() -> list[dict[str, Any]]:
        host = str(cfg.get("imap_host") or "imap.gmail.com")
        client = imaplib.IMAP4_SSL(host, 993)
        try:
            client.login(cfg["email"], cfg["app_password"])
            client.select("INBOX", readonly=True)
            typ, data = client.search(None, "ALL")
            ids = (data[0].split() if typ == "OK" and data else [])[-limit:]
            out = []
            for mid in reversed(ids):
                typ, msgdata = client.fetch(mid, "(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)])")
                if typ != "OK" or not msgdata: continue
                raw = b"".join(x[1] for x in msgdata if isinstance(x, tuple))
                text = raw.decode("utf-8", errors="replace")
                fields = {}
                for line in text.replace("\r\n\t", " ").splitlines():
                    if ":" in line:
                        k, v = line.split(":", 1); fields[k.lower()] = v.strip()
                try: subject = str(make_header(decode_header(fields.get("subject", ""))))
                except Exception: subject = fields.get("subject", "")
                out.append({"id": mid.decode(errors="ignore"), "from": fields.get("from", ""), "subject": subject[:500], "date": fields.get("date", ""), "message_id": fields.get("message-id", "")})
            return out
        finally:
            try: client.logout()
            except Exception: pass
    try:
        messages = await asyncio.to_thread(_read)
    except Exception as exc:
        raise HTTPException(502, f"Falha ao ler IMAP: {str(exc)[:240]}") from exc
    _audit("email.inbox.read", actor="owner", resource_type="integration", resource_id="email", detail={"count": len(messages)})
    return {"messages": messages}


# ---------- MagnusPay real connector (only active with an actual key) ----------
async def _magnus(method: str, path: str, *, body: dict | None = None) -> dict[str, Any]:
    cfg = v2._load_secret("magnuspay")
    if not cfg or not cfg.get("api_key"):
        raise HTTPException(409, "MagnusPay desconectado")
    headers = {"X-API-Key": cfg["api_key"], "Accept": "application/json", "Content-Type": "application/json"}
    async with httpx.AsyncClient(timeout=35, headers=headers) as client:
        res = await client.request(method, "https://api.magnuspay.com.br" + path, json=body)
    try: data = res.json()
    except Exception: data = {"success": False, "message": res.text[:500]}
    if res.status_code >= 400 or data.get("success") is False:
        raise HTTPException(502, "MagnusPay: " + str(data.get("message") or f"HTTP {res.status_code}"))
    return data


@app.post("/api/v6/payments/config")
async def magnus_config(body: MagnusConfigIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    # Validate the key with a documented, non-destructive endpoint.
    headers = {"X-API-Key": body.api_key, "Accept": "application/json"}
    async with httpx.AsyncClient(timeout=25, headers=headers) as client:
        res = await client.get("https://api.magnuspay.com.br/wallet/balance")
    if res.status_code >= 400:
        raise HTTPException(400, "Não foi possível validar a chave da MagnusPay")
    v2._save_secret("magnuspay", {"api_key": body.api_key, "webhook_secret": body.webhook_secret or body.api_key})
    _audit("integration.magnuspay.connected", actor="owner", resource_type="integration", resource_id="magnuspay")
    return {"ok": True, "connected": True}


try:
    v11.v5._remove("/api/payments/status", "GET")
except Exception:
    pass


@app.get("/api/payments/status")
async def payments_status_v6(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    cfg = v2._load_secret("magnuspay") or {}
    with _db() as conn:
        latest = conn.execute("SELECT id,provider_transaction_id,plan_key,amount,status,expires_at,created_at,updated_at FROM payment_records ORDER BY created_at DESC LIMIT 10").fetchall()
    return {"provider": "MagnusPay", "connected": bool(cfg.get("api_key")), "live_enabled": bool(cfg.get("api_key")), "display_mode": "pix-copy-paste", "payments": [dict(x) for x in latest]}


@app.post("/api/v6/payments/create")
async def payment_create(body: MagnusCreateIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    payload: dict[str, Any] = {"amount": round(float(body.amount), 2), "description": body.description, "feeToCustomer": body.fee_to_customer}
    if body.payer_name: payload["payerName"] = body.payer_name
    if body.payer_document: payload["payerDocument"] = body.payer_document
    data = await _magnus("POST", "/transactions/create", body=payload)
    info = data.get("data") or {}
    tx = str(info.get("transactionId") or info.get("id") or "")
    if not tx or not info.get("copyPaste"):
        raise HTTPException(502, "MagnusPay não retornou transactionId/copyPaste")
    pid = str(uuid.uuid4())
    now = time.time(); expires = now + 15 * 60
    with _db() as conn:
        conn.execute("INSERT INTO payment_records(id,provider,provider_transaction_id,plan_key,amount,status,copy_paste,payment_link,expires_at,provider_payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", (pid, "MagnusPay", tx, body.plan_key, float(info.get("amount") or body.amount), "PENDING", str(info.get("copyPaste") or ""), str(info.get("paymentLink") or ""), expires, _json(_redact(info)), now, now))
        conn.commit()
    _audit("payment.created", actor="owner", resource_type="payment", resource_id=pid, detail={"transaction_id": tx, "amount": body.amount, "plan": body.plan_key})
    return {"id": pid, "transaction_id": tx, "amount": info.get("amount", body.amount), "copy_paste": info.get("copyPaste"), "payment_link": info.get("paymentLink", ""), "status": "PENDING", "expires_at": expires}


@app.post("/api/v6/payments/check")
async def payment_check(body: MagnusCheckIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with _db() as conn:
        row = conn.execute("SELECT * FROM payment_records WHERE id=? OR provider_transaction_id=?", (body.payment_id, body.payment_id)).fetchone()
    if not row: raise HTTPException(404, "Pagamento não encontrado")
    tx = str(row["provider_transaction_id"])
    data = await _magnus("POST", "/transactions/check", body={"transactionId": tx})
    info = data.get("data") or {}
    status = str(info.get("status") or row["status"]).upper()
    completed = time.time() if status == "COMPLETED" else None
    with _db() as conn:
        conn.execute("UPDATE payment_records SET status=?,provider_payload=?,updated_at=?,completed_at=COALESCE(completed_at,?) WHERE id=?", (status, _json(_redact(info)), time.time(), completed, row["id"]))
        conn.commit()
    if status == "COMPLETED":
        _notify("payment_confirmed", "Pagamento confirmado", f"R$ {float(row['amount']):.2f}", "payment", row["id"])
    return {"id": row["id"], "transaction_id": tx, "status": status, "amount": info.get("amount", row["amount"]), "completed_at": info.get("completedAt")}


@app.post("/api/v6/payments/webhook")
async def payment_webhook(request: Request, x_agent_token: str | None = Header(default=None), x_mc_signature: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    raw = await request.body()
    cfg = v2._load_secret("magnuspay") or {}
    secret = str(cfg.get("webhook_secret") or cfg.get("api_key") or "")
    if not secret: raise HTTPException(409, "MagnusPay não configurada")
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    if not x_mc_signature or not hmac.compare_digest(expected, x_mc_signature):
        _audit("payment.webhook.invalid_signature", resource_type="payment", result="denied")
        raise HTTPException(401, "Assinatura de webhook inválida")
    try: payload = json.loads(raw.decode("utf-8"))
    except Exception: raise HTTPException(400, "Payload inválido")
    event_type = str(payload.get("event") or "")
    data = payload.get("data") or {}
    tx = str(data.get("id") or data.get("transactionId") or "")
    event_key = hashlib.sha256(raw).hexdigest()
    now = time.time()
    with _db() as conn:
        exists = conn.execute("SELECT id FROM payment_events WHERE event_key=?", (event_key,)).fetchone()
        if exists:
            return {"received": True, "duplicate": True}
        conn.execute("INSERT INTO payment_events(id,provider,event_key,event_type,transaction_id,payload,processed_at) VALUES(?,?,?,?,?,?,?)", (str(uuid.uuid4()), "MagnusPay", event_key, event_type, tx, _json(_redact(payload)), now))
        row = conn.execute("SELECT id,amount FROM payment_records WHERE provider_transaction_id=?", (tx,)).fetchone()
        if row:
            status = str(data.get("status") or ("COMPLETED" if event_type == "transaction.completed" else "FAILED" if event_type == "transaction.failed" else "PENDING")).upper()
            conn.execute("UPDATE payment_records SET status=?,provider_payload=?,updated_at=?,completed_at=CASE WHEN ?='COMPLETED' THEN COALESCE(completed_at,?) ELSE completed_at END WHERE provider_transaction_id=?", (status, _json(_redact(data)), now, status, now, tx))
        conn.commit()
    if event_type == "transaction.completed" and tx:
        _notify("payment_confirmed", "Pagamento confirmado", f"Transação {tx[:10]}…", "payment", tx)
    _audit("payment.webhook.processed", resource_type="payment", resource_id=tx, detail={"event": event_type, "duplicate": False})
    return {"received": True, "duplicate": False}




# ---------- project/file workspace over the existing real project store ----------
@app.get("/api/v6/projects")
async def projects_v6(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with _db() as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").fetchone():
            return []
        rows = conn.execute("SELECT id,name,kind,prompt,status,files,created_at,updated_at FROM projects ORDER BY created_at DESC").fetchall()
    out = []
    for row in rows:
        item = dict(row); files = _loads(item.pop("files", "{}"), {}) or {}
        item["file_count"] = len(files); item["files"] = [{"path": path, "size": len(str(content).encode("utf-8"))} for path, content in files.items()]
        out.append(item)
    return out


@app.get("/api/v6/projects/{project_id}")
async def project_v6(project_id: str, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with _db() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
    if not row: raise HTTPException(404, "Projeto não encontrado")
    item = dict(row); files = _loads(item.get("files"), {}) or {}
    item["files"] = [{"path": path, "content": str(content), "size": len(str(content).encode("utf-8"))} for path, content in files.items()]
    return item



# ---------- lightweight realtime stream (jobs + notifications) ----------
@app.get("/api/v6/events")
async def events_v6(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await _ensure_worker()

    async def stream():
        last_job = 0.0
        last_notification = 0.0
        heartbeat = 0
        while True:
            try:
                with _db() as conn:
                    jobs = [dict(x) for x in conn.execute(
                        "SELECT id,status,phase,progress,updated_at,agent_id,title FROM platform_jobs WHERE updated_at>? ORDER BY updated_at ASC LIMIT 50",
                        (last_job,),
                    ).fetchall()]
                    notes = [dict(x) for x in conn.execute(
                        "SELECT id,kind,title,body,created_at,read_at FROM notifications WHERE created_at>? ORDER BY created_at ASC LIMIT 50",
                        (last_notification,),
                    ).fetchall()]
                if jobs:
                    last_job = max(float(x.get("updated_at") or 0) for x in jobs)
                if notes:
                    last_notification = max(float(x.get("created_at") or 0) for x in notes)
                payload = {"jobs": jobs, "notifications": notes, "ts": time.time()}
                if jobs or notes or heartbeat % 15 == 0:
                    yield "event: update\ndata: " + _json(payload) + "\n\n"
                heartbeat += 1
                await asyncio.sleep(1.0)
            except asyncio.CancelledError:
                return
            except Exception as exc:
                yield "event: error\ndata: " + _json({"message": type(exc).__name__}) + "\n\n"
                await asyncio.sleep(2.0)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})

# ---------- notifications, audit and search ----------
@app.get("/api/v6/notifications")
async def notifications_v6(limit: int = Query(default=50, ge=1, le=200), x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with _db() as conn:
        rows = conn.execute("SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
    return [dict(x) for x in rows]


@app.post("/api/v6/notifications/{notification_id}/read")
async def notification_read(notification_id: str, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with _db() as conn:
        conn.execute("UPDATE notifications SET read_at=COALESCE(read_at,?) WHERE id=?", (time.time(), notification_id)); conn.commit()
    return {"ok": True}


@app.get("/api/v6/audit")
async def audit_v6(limit: int = Query(default=100, ge=1, le=300), x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with _db() as conn:
        rows = conn.execute("SELECT * FROM audit_log_v6 ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
    return [dict(x) for x in rows]


@app.get("/api/v6/search")
async def search_v6(q: str = Query(min_length=1, max_length=180), x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    like = "%" + q.replace("%", "") + "%"
    with _db() as conn:
        jobs = [dict(x) for x in conn.execute("SELECT id,title,status,created_at FROM platform_jobs WHERE title LIKE ? OR request LIKE ? ORDER BY created_at DESC LIMIT 12", (like, like)).fetchall()]
        leads = [dict(x) for x in conn.execute("SELECT id,name,url,stage,updated_at FROM leads WHERE name LIKE ? OR notes LIKE ? ORDER BY updated_at DESC LIMIT 12", (like, like)).fetchall()]
        projects = []
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").fetchone():
            projects = [dict(x) for x in conn.execute("SELECT id,name,kind,status,updated_at FROM projects WHERE name LIKE ? OR prompt LIKE ? ORDER BY updated_at DESC LIMIT 12", (like, like)).fetchall()]
        chats = [dict(x) for x in conn.execute("SELECT session_id,content,created_at FROM chat_messages WHERE content LIKE ? ORDER BY created_at DESC LIMIT 12", (like,)).fetchall()]
    return {"jobs": jobs, "leads": leads, "projects": projects, "conversations": chats}


# Startup audit: this call is idempotent and keeps main_v11 legacy data intact.
_audit("platform.v6.loaded", detail={"version": VERSION, "engine": legacy.core.model_name})

if __name__ == "__main__":
    import uvicorn
    legacy.init_db()
    _ensure_schema()
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "7860")))
