from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
import uuid
from typing import Any, Literal

from fastapi import Header, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

import main_v13 as v13

app = v13.app
v12 = v13.v12
legacy = v13.legacy
v10 = v13.v10
pool = v13.pool
VERSION = "6.0.0"
v12.VERSION = VERSION

WORKSPACE_ID = "default"
TERMINAL = {"completed", "failed", "canceled"}
ACTIVE = {"queued", "planning", "executing", "verifying", "recovered", "paused"}
RESEARCH_RE = re.compile(r"\b(cliente|clientes|lead|leads|prospect|prospects|pesquis|google\s*maps|empresa|empresas|mercado|concorrent|prospec)\w*\b", re.I)
BUILD_RE = re.compile(r"\b(site|landing|p[aá]gina|app|aplicativo|bot|c[oó]digo|program|projeto|build|constru|frontend|backend|dashboard)\w*\b", re.I)


def _table_exists(conn, name: str) -> bool:
    return bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone())


def _columns(conn, table: str) -> set[str]:
    return {str(row[1]) for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def _add_column(conn, table: str, column: str, ddl: str) -> None:
    if column not in _columns(conn, table):
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def _ensure_v8_schema() -> None:
    v12._ensure_schema()
    now = time.time()
    with v12._db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY,
                workspace_id TEXT NOT NULL DEFAULT 'default',
                owner_id TEXT NOT NULL DEFAULT 'owner',
                title TEXT NOT NULL DEFAULT 'Nova conversa',
                privacy TEXT NOT NULL DEFAULT 'private',
                archived_at REAL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_conversations_ws_updated ON conversations(workspace_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS messages_v8 (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL,
                agent_id TEXT,
                model_id TEXT,
                content TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'completed',
                job_id TEXT,
                created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_messages_v8_conv_created ON messages_v8(conversation_id, created_at ASC);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_v8_job_assistant ON messages_v8(job_id, role) WHERE job_id IS NOT NULL AND role='assistant';

            CREATE TABLE IF NOT EXISTS job_events (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                stage TEXT NOT NULL DEFAULT '',
                agent_id TEXT,
                model_id TEXT,
                detail TEXT NOT NULL DEFAULT '',
                progress INTEGER,
                correlation_id TEXT NOT NULL DEFAULT '',
                created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_job_events_job_created ON job_events(job_id, created_at ASC);
            CREATE INDEX IF NOT EXISTS idx_job_events_created ON job_events(created_at ASC);

            CREATE TABLE IF NOT EXISTS agent_runs (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                model_id TEXT NOT NULL,
                status TEXT NOT NULL,
                activity TEXT NOT NULL DEFAULT '',
                tool TEXT NOT NULL DEFAULT '',
                summary TEXT NOT NULL DEFAULT '',
                started_at REAL NOT NULL,
                updated_at REAL NOT NULL,
                finished_at REAL
            );
            CREATE INDEX IF NOT EXISTS idx_agent_runs_job ON agent_runs(job_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS coordination_events (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                from_agent_id TEXT NOT NULL,
                to_agent_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                summary TEXT NOT NULL,
                created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_coordination_job_created ON coordination_events(job_id, created_at ASC);

            CREATE TABLE IF NOT EXISTS browser_sessions (
                id TEXT PRIMARY KEY,
                workspace_id TEXT NOT NULL DEFAULT 'default',
                conversation_id TEXT,
                job_id TEXT,
                owner TEXT NOT NULL DEFAULT 'agent',
                status TEXT NOT NULL DEFAULT 'ready',
                viewport TEXT NOT NULL DEFAULT 'desktop',
                current_url TEXT NOT NULL DEFAULT '',
                current_title TEXT NOT NULL DEFAULT '',
                revision INTEGER NOT NULL DEFAULT 0,
                signature TEXT NOT NULL DEFAULT '',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS artifacts_v8 (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                job_id TEXT,
                project_id TEXT,
                kind TEXT NOT NULL,
                name TEXT NOT NULL,
                ref TEXT NOT NULL DEFAULT '',
                meta TEXT NOT NULL DEFAULT '{}',
                created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_artifacts_v8_conv_created ON artifacts_v8(conversation_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS idempotency_v8 (
                key TEXT PRIMARY KEY,
                resource_type TEXT NOT NULL,
                resource_id TEXT NOT NULL,
                created_at REAL NOT NULL
            );
            """
        )
        _add_column(conn, "platform_jobs", "conversation_id", "TEXT")
        _add_column(conn, "platform_jobs", "workspace_id", "TEXT NOT NULL DEFAULT 'default'")
        _add_column(conn, "platform_jobs", "assigned_model", "TEXT")
        _add_column(conn, "platform_jobs", "error_code", "TEXT")

        # Preserve the old chat history instead of replacing it. Old session IDs become
        # conversation IDs, so old jobs and messages still line up with the new UI.
        if _table_exists(conn, "chat_sessions"):
            for row in conn.execute("SELECT id,title,created_at,updated_at FROM chat_sessions").fetchall():
                conn.execute(
                    "INSERT OR IGNORE INTO conversations(id,workspace_id,owner_id,title,privacy,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                    (row["id"], WORKSPACE_ID, "owner", row["title"] or "Conversa", "private", row["created_at"] or now, row["updated_at"] or now),
                )
        if _table_exists(conn, "chat_messages"):
            for row in conn.execute("SELECT id,session_id,role,content,created_at FROM chat_messages ORDER BY created_at ASC").fetchall():
                conn.execute(
                    "INSERT OR IGNORE INTO messages_v8(id,conversation_id,role,content,status,created_at) VALUES(?,?,?,?,?,?)",
                    (row["id"], row["session_id"], row["role"], row["content"], "completed", row["created_at"] or now),
                )
        existing = conn.execute("SELECT id FROM conversations ORDER BY updated_at DESC LIMIT 1").fetchone()
        if not existing:
            conn.execute(
                "INSERT INTO conversations(id,workspace_id,owner_id,title,privacy,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                ("default", WORKSPACE_ID, "owner", "Nova conversa", "private", now, now),
            )
        conn.execute(
            "UPDATE platform_jobs SET conversation_id=COALESCE(conversation_id,session_id),workspace_id=COALESCE(NULLIF(workspace_id,''),'default'),assigned_model=COALESCE(assigned_model,model)"
        )
        bc = conn.execute("SELECT owner,viewport FROM browser_control_state WHERE id='default'").fetchone()
        conn.execute(
            "INSERT OR IGNORE INTO browser_sessions(id,workspace_id,owner,status,viewport,created_at,updated_at) VALUES('default','default',?,'ready',?,?,?)",
            ((bc["owner"] if bc else "agent"), (bc["viewport"] if bc else "desktop"), now, now),
        )
        conn.commit()


_ensure_v8_schema()


def _conversation(conversation_id: str) -> dict[str, Any]:
    with v12._db() as conn:
        row = conn.execute("SELECT * FROM conversations WHERE id=? AND archived_at IS NULL", (conversation_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Conversa não encontrada")
    return dict(row)


def _messages(conversation_id: str, limit: int = 300) -> list[dict[str, Any]]:
    with v12._db() as conn:
        rows = conn.execute(
            "SELECT * FROM messages_v8 WHERE conversation_id=? ORDER BY created_at ASC LIMIT ?",
            (conversation_id, limit),
        ).fetchall()
    return [dict(x) for x in rows]


def _job(job_id: str) -> dict[str, Any] | None:
    with v12._db() as conn:
        row = conn.execute("SELECT * FROM platform_jobs WHERE id=?", (job_id,)).fetchone()
    return v12._job_row(row) if row else None


def _emit_event(
    job_id: str,
    event_type: str,
    *,
    stage: str = "",
    agent_id: str | None = None,
    model_id: str | None = None,
    detail: Any = "",
    progress: int | None = None,
    correlation_id: str | None = None,
) -> str:
    eid = str(uuid.uuid4())
    safe = v12._redact(detail)
    if not isinstance(safe, str):
        safe = v12._json(safe)
    with v12._db() as conn:
        conn.execute(
            "INSERT INTO job_events(id,job_id,event_type,stage,agent_id,model_id,detail,progress,correlation_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (eid, job_id, event_type[:80], stage[:80], agent_id, model_id, safe[:12000], progress, correlation_id or "", time.time()),
        )
        conn.commit()
    return eid


def _set_run(job_id: str, agent: dict[str, Any], status: str, activity: str, *, tool: str = "", summary: str = "", finished: bool = False) -> None:
    now = time.time()
    model_id = str(agent.get("model") or "")
    with v12._db() as conn:
        row = conn.execute(
            "SELECT id FROM agent_runs WHERE job_id=? AND agent_id=? ORDER BY started_at DESC LIMIT 1",
            (job_id, agent["id"]),
        ).fetchone()
        if row:
            conn.execute(
                "UPDATE agent_runs SET model_id=?,status=?,activity=?,tool=?,summary=?,updated_at=?,finished_at=CASE WHEN ? THEN COALESCE(finished_at,?) ELSE finished_at END WHERE id=?",
                (model_id, status, activity[:180], tool[:80], summary[:5000], now, 1 if finished else 0, now, row["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO agent_runs(id,job_id,agent_id,model_id,status,activity,tool,summary,started_at,updated_at,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (str(uuid.uuid4()), job_id, agent["id"], model_id, status, activity[:180], tool[:80], summary[:5000], now, now, now if finished else None),
            )
        conn.commit()


def _coordinate(job_id: str, source: dict[str, Any], target: dict[str, Any], event_type: str, summary: str) -> None:
    text = str(summary or "").strip()
    if not text:
        return
    with v12._db() as conn:
        conn.execute(
            "INSERT INTO coordination_events(id,job_id,from_agent_id,to_agent_id,event_type,summary,created_at) VALUES(?,?,?,?,?,?,?)",
            (str(uuid.uuid4()), job_id, source["id"], target["id"], event_type[:80], text[:5000], time.time()),
        )
        conn.commit()


def _roles_for_request(request: str, fallback: str, explicit: bool = False) -> list[str]:
    if explicit:
        return [fallback]
    roles: list[str] = []
    if RESEARCH_RE.search(request):
        roles.append("researcher")
    if BUILD_RE.search(request):
        roles.append("builder")
    if not roles:
        roles.append(fallback if fallback in {"researcher", "builder"} else "researcher")
    return list(dict.fromkeys(roles))


def _sync_browser_session(snapshot: dict[str, Any], *, conversation_id: str | None = None, job_id: str | None = None) -> dict[str, Any]:
    url = str(snapshot.get("url") or "")[:3000]
    title = str(snapshot.get("title") or "")[:600]
    text = str(snapshot.get("text") or "")[:3500]
    signature = hashlib.sha1((url + "\n" + title + "\n" + text).encode("utf-8", "ignore")).hexdigest()
    now = time.time()
    with v12._db() as conn:
        row = conn.execute("SELECT * FROM browser_sessions WHERE id='default'").fetchone()
        old = dict(row) if row else {}
        revision = int(old.get("revision") or 0) + (1 if signature != old.get("signature") else 0)
        control = conn.execute("SELECT owner,viewport FROM browser_control_state WHERE id='default'").fetchone()
        owner = control["owner"] if control else old.get("owner", "agent")
        viewport = control["viewport"] if control else snapshot.get("viewport_mode", old.get("viewport", "desktop"))
        conv = conversation_id or old.get("conversation_id")
        jid = job_id or old.get("job_id")
        conn.execute(
            """INSERT INTO browser_sessions(id,workspace_id,conversation_id,job_id,owner,status,viewport,current_url,current_title,revision,signature,created_at,updated_at)
               VALUES('default','default',?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET conversation_id=excluded.conversation_id,job_id=excluded.job_id,owner=excluded.owner,status=excluded.status,
               viewport=excluded.viewport,current_url=excluded.current_url,current_title=excluded.current_title,revision=excluded.revision,signature=excluded.signature,updated_at=excluded.updated_at""",
            (conv, jid, owner, "ready", viewport, url, title, revision, signature, old.get("created_at") or now, now),
        )
        conn.commit()
        out = conn.execute("SELECT * FROM browser_sessions WHERE id='default'").fetchone()
    return dict(out) if out else {}


# Instrument the existing queue primitives once. Every real step/state transition now
# also becomes a durable event that the UI can rehydrate after a page/app restart.
if not getattr(v12, "_v8_instrumented", False):
    _orig_step = v12._step
    _orig_set_job = v12._set_job

    def _step_v8(job_id: str, kind: str, label: str, detail: str, status: str, position: int) -> None:
        _orig_step(job_id, kind, label, detail, status, position)
        job = _job(job_id) or {}
        role = "planner" if kind == "plan" else "reviewer" if kind == "verify" else str(job.get("role_key") or "researcher")
        agent = v13._agent_for_v7(role)
        _emit_event(job_id, "step", stage=kind, agent_id=agent["id"], model_id=agent["model"], detail={"label": label, "detail": detail, "status": status, "position": position}, progress=job.get("progress"), correlation_id=job.get("correlation_id"))

    def _set_job_v8(job_id: str, **kwargs) -> None:
        _orig_set_job(job_id, **kwargs)
        job = _job(job_id)
        if not job:
            return
        with v12._db() as conn:
            if job.get("conversation_id"):
                conn.execute("UPDATE conversations SET updated_at=? WHERE id=?", (time.time(), job["conversation_id"]))
                conn.commit()
        _emit_event(job_id, "job_state", stage=str(job.get("phase") or ""), agent_id=job.get("agent_id"), model_id=job.get("assigned_model") or job.get("model"), detail={"status": job.get("status"), "phase": job.get("phase")}, progress=int(job.get("progress") or 0), correlation_id=job.get("correlation_id"))

    v12._step = _step_v8
    v12._set_job = _set_job_v8
    v12._v8_instrumented = True


async def _execute_specialist(job: dict[str, Any], role: str, plan: str, position: int) -> dict[str, Any]:
    agent = v13._agent_for_v7(role)
    job_id = job["id"]
    conversation_id = job.get("conversation_id") or job.get("session_id")
    activity = "Pesquisando e usando o navegador" if role == "researcher" else "Construindo e validando o projeto"
    tool_name = "browser" if role == "researcher" else "projects"
    _set_run(job_id, agent, "running", activity, tool=tool_name)
    v12._step(job_id, f"specialist_{role}", f"{agent['display_model']} · {agent['role_label']}", activity, "running", position)
    _emit_event(job_id, "agent_started", stage=role, agent_id=agent["id"], model_id=agent["model"], detail=activity, progress=min(75, 25 + position * 13), correlation_id=job.get("correlation_id"))

    try:
        snap = await legacy.browser.state(include_screenshot=False)
        _sync_browser_session(snap, conversation_id=conversation_id, job_id=job_id)
    except Exception:
        pass

    focus = (
        "Foque em pesquisa pública verificável, navegador e CRM. Não invente leads; registre evidências reais."
        if role == "researcher"
        else "Foque em construir projeto/arquivos reais, testar o resultado e registrar o que foi realmente criado."
    )
    forwarded = v10.ChatV31In(
        message=job["request"],
        session_id=job["session_id"],
        system=(focus + "\n" + str(agent.get("instructions") or "")).strip(),
        effort="balanced" if job.get("autonomy") != "assisted" else "fast",
        model=v13.ROLE_RUNTIME_ALIAS.get(role, "qwen-local"),
        team_mode=False,
    )
    tool_result = await v10.chat_v31(forwarded, os.getenv("AGENT_CONTROL_TOKEN") or None)
    tool_actions = [x for x in tool_result.get("actions", []) if isinstance(x, dict)]
    tool_execution = dict(tool_result.get("execution") or {})
    tool_context = json.dumps(v12._redact({"plan": plan, "actions": tool_actions, "execution": tool_execution, "tool_reply": tool_result.get("reply", "")}), ensure_ascii=False)[:16000]
    reply, meta = await v13._run_model(
        agent["model"],
        "Entregue o resultado desta etapa usando somente evidências e ações realmente executadas.\n\nTarefa:\n" + job["request"],
        system=f"Você é {agent['display_model']}, especialista em {agent['role_label']}. {focus} Não use frases vazias.",
        tool_context=tool_context,
        max_new_tokens=560 if role == "builder" else 480,
    )
    ok = bool(tool_result.get("ok", True))
    status = "completed" if ok else "failed"
    _set_run(job_id, agent, status, "Etapa concluída" if ok else "Etapa falhou", tool=tool_name, summary=reply, finished=True)
    v12._step(job_id, f"specialist_{role}", f"{agent['display_model']} · {agent['role_label']}", reply[:7000], "done" if ok else "error", position)
    _emit_event(job_id, "agent_finished", stage=role, agent_id=agent["id"], model_id=agent["model"], detail={"ok": ok, "summary": reply[:2500], "tools": [x.get("type") for x in tool_actions]}, progress=min(78, 30 + position * 14), correlation_id=job.get("correlation_id"))
    return {"role": role, "agent": agent, "reply": reply, "meta": meta, "actions": tool_actions, "execution": tool_execution, "ok": ok, "error": tool_result.get("error")}


async def _execute_job_v8(job_id: str) -> None:
    job = _job(job_id)
    if not job:
        return
    if v12._cancel_requested(job_id):
        v12._set_job(job_id, status="canceled", phase="canceled", progress=0, finished=True)
        return

    planner = v13._agent_for_v7("planner")
    reviewer = v13._agent_for_v7("reviewer")
    cid = job.get("correlation_id") or v12._corr()
    explicit = False
    try:
        initial = v12._loads(job.get("execution"), {}) or {}
        explicit = initial.get("routing") == "explicit"
    except Exception:
        initial = {}

    try:
        v12._set_job(job_id, status="planning", phase="planning", progress=6)
        _set_run(job_id, planner, "running", "Planejando a execução", tool="planner")
        v12._step(job_id, "plan", f"{planner['display_model']} · Planejamento", "Organizando etapas, dependências e critérios de validação.", "running", 1)
        plan, plan_meta = await v13._run_model(
            planner["model"],
            "Crie um plano operacional curto e verificável para esta tarefa, sem expor cadeia de pensamento:\n\n" + job["request"],
            system="Retorne de 2 a 7 passos concretos. Use apenas browser, CRM, projetos, arquivos, tarefas e integrações realmente disponíveis.",
            max_new_tokens=360,
        )
        _set_run(job_id, planner, "completed", "Plano pronto", summary=plan, finished=True)
        v12._step(job_id, "plan", f"{planner['display_model']} · Planejamento", plan[:7000], "done", 1)

        roles = _roles_for_request(job["request"], str(job.get("role_key") or "researcher"), explicit=explicit)
        specialists = [v13._agent_for_v7(role) for role in roles]
        for specialist in specialists:
            _coordinate(job_id, planner, specialist, "delegation", plan)
            _emit_event(job_id, "coordination", stage="delegation", agent_id=planner["id"], model_id=planner["model"], detail={"from": planner["id"], "to": specialist["id"], "summary": plan[:1800]}, progress=18, correlation_id=cid)

        v12._set_job(job_id, status="executing", phase="executing", progress=22)
        results: list[dict[str, Any]] = []
        for idx, role in enumerate(roles, start=2):
            if v12._cancel_requested(job_id):
                v12._set_job(job_id, status="canceled", phase="canceled", progress=30, finished=True)
                return
            result = await _execute_specialist(job, role, plan, idx)
            results.append(result)
            _coordinate(job_id, result["agent"], planner, "result", result["reply"])
            if idx < len(roles) + 1:
                v12._set_job(job_id, progress=min(74, 30 + idx * 15))

        combined = "\n\n".join(f"[{r['agent']['display_model']} — {r['agent']['role_label']}]\n{r['reply']}" for r in results)
        for result in results:
            _coordinate(job_id, result["agent"], reviewer, "handoff", result["reply"])

        v12._set_job(job_id, status="verifying", phase="verifying", progress=84)
        _set_run(job_id, reviewer, "running", "Revisando evidências e consistência", tool="verification")
        v12._step(job_id, "verify", f"{reviewer['display_model']} · Verificação", "Conferindo o que foi realmente executado antes da entrega.", "running", 90)
        verification, verify_meta = await v13._run_model(
            reviewer["model"],
            "Revise os resultados abaixo contra a tarefa. Não invente evidências. Aponte pendências reais e inconsistências de forma curta.\n\nTarefa:\n" + job["request"][:5000] + "\n\nResultados:\n" + combined[:14000],
            system="Você é o revisor factual. Não exponha cadeia de pensamento; produza apenas validação observável.",
            max_new_tokens=320,
        )
        _set_run(job_id, reviewer, "completed", "Revisão concluída", summary=verification, finished=True)
        v12._step(job_id, "verify", f"{reviewer['display_model']} · Verificação", verification[:6000], "done", 90)

        final_reply, final_meta = await v13._run_model(
            planner["model"],
            "Produza a resposta final ao usuário com resultados concretos, entregas e pendências. Não diga que algo foi feito se não estiver nos resultados.\n\nTarefa:\n" + job["request"][:6000] + "\n\nResultados:\n" + combined[:16000] + "\n\nVerificação:\n" + verification[:5000],
            system="Você coordena a entrega final da equipe. Seja direto, útil e factual; não exponha raciocínio interno.",
            max_new_tokens=560,
        )

        all_ok = all(r.get("ok", False) for r in results)
        execution = {
            "platform": "v8",
            "orchestrator": "007-persistent-team",
            "roles": roles,
            "models_used": [plan_meta] + [r["meta"] for r in results] + [verify_meta, final_meta],
            "specialists": [{"role": r["role"], "agent": r["agent"]["id"], "model": r["agent"]["display_model"], "actions": [a.get("type") for a in r["actions"]], "ok": r["ok"]} for r in results],
            "verification": verification,
            "external_model_apis": False,
            "local_only": True,
            "correlation_id": cid,
        }
        with v12._db() as conn:
            existing = conn.execute("SELECT id FROM messages_v8 WHERE job_id=? AND role='assistant'", (job_id,)).fetchone()
            if not existing:
                conn.execute(
                    "INSERT INTO messages_v8(id,conversation_id,role,agent_id,model_id,content,status,job_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                    (str(uuid.uuid4()), job.get("conversation_id") or job["session_id"], "assistant", planner["id"], planner["model"], final_reply[:50000], "completed" if all_ok else "failed", job_id, time.time()),
                )
            conn.execute("UPDATE conversations SET updated_at=? WHERE id=?", (time.time(), job.get("conversation_id") or job["session_id"]))
            conn.commit()
        if all_ok:
            v12._set_job(job_id, status="completed", phase="completed", progress=100, result=final_reply, execution=execution, finished=True)
            v12._notify("task_completed", "Tarefa concluída", job["title"], "job", job_id)
            _emit_event(job_id, "message_created", stage="final", agent_id=planner["id"], model_id=planner["model"], detail={"role": "assistant"}, progress=100, correlation_id=cid)
        else:
            errors = [str(r.get("error") or "Etapa incompleta") for r in results if not r.get("ok")]
            error = "; ".join(errors)[:3000] or "Uma etapa não foi concluída"
            v12._set_job(job_id, status="failed", phase="failed", progress=100, result=final_reply, error=error, execution=execution, finished=True)
            v12._notify("task_failed", "Tarefa concluída com falha", error[:280], "job", job_id)
    except Exception as exc:
        error_code = "JOB_INTERRUPTED" if isinstance(exc, (asyncio.CancelledError, TimeoutError)) else "EXECUTION_FAILED"
        message = f"{type(exc).__name__}: {exc}"[:4000]
        with v12._db() as conn:
            conn.execute("UPDATE platform_jobs SET error_code=? WHERE id=?", (error_code, job_id))
            exists = conn.execute("SELECT id FROM messages_v8 WHERE job_id=? AND role='assistant'", (job_id,)).fetchone()
            if not exists:
                conn.execute(
                    "INSERT INTO messages_v8(id,conversation_id,role,content,status,job_id,created_at) VALUES(?,?,?,?,?,?,?)",
                    (str(uuid.uuid4()), job.get("conversation_id") or job["session_id"], "assistant", "A execução foi interrompida antes de concluir. Você pode reexecutar a tarefa; os dados já persistidos foram preservados.", "failed", job_id, time.time()),
                )
            conn.commit()
        v12._set_job(job_id, status="failed", phase="failed", progress=100, error=message, finished=True)
        _emit_event(job_id, "error", stage="failed", detail={"code": error_code, "message": "A execução foi interrompida", "recoverable": True, "action": "retry"}, progress=100, correlation_id=cid)
        v12._notify("task_failed", "Tarefa interrompida", "A execução pode ser tentada novamente.", "job", job_id)


v12._execute_job = _execute_job_v8


class ConversationCreateIn(BaseModel):
    title: str = Field(default="Nova conversa", min_length=1, max_length=140)
    privacy: Literal["private", "shared"] = "private"


class ConversationActionIn(BaseModel):
    action: Literal["rename", "archive", "delete"]
    title: str | None = Field(default=None, max_length=140)


class MessageCreateIn(BaseModel):
    message: str = Field(min_length=1, max_length=12000)
    model: str = Field(default="auto", max_length=80)
    agent_id: str | None = Field(default=None, max_length=60)
    autonomy: Literal["assisted", "balanced", "autonomous"] | None = None
    idempotency_key: str = Field(min_length=8, max_length=100)


@app.get("/api/v8/bootstrap")
async def bootstrap_v8(conversation_id: str | None = Query(default=None, max_length=100), x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()
    with v12._db() as conn:
        convs = [dict(x) for x in conn.execute("SELECT * FROM conversations WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT 100").fetchall()]
        active_jobs = [v12._job_row(x) for x in conn.execute("SELECT * FROM platform_jobs WHERE status IN ('queued','planning','executing','verifying','recovered','paused') ORDER BY created_at ASC LIMIT 50").fetchall()]
        runs = [dict(x) for x in conn.execute("SELECT * FROM agent_runs WHERE finished_at IS NULL OR updated_at>? ORDER BY updated_at DESC LIMIT 80", (time.time() - 3600,)).fetchall()]
        coordination = [dict(x) for x in conn.execute("SELECT * FROM coordination_events ORDER BY created_at DESC LIMIT 60").fetchall()]
        browser = conn.execute("SELECT * FROM browser_sessions WHERE id='default'").fetchone()
    selected = conversation_id if conversation_id and any(x["id"] == conversation_id for x in convs) else (convs[0]["id"] if convs else "default")
    return {
        "version": VERSION,
        "workspace": v12._workspace(),
        "conversations": convs,
        "active_conversation_id": selected,
        "messages": _messages(selected),
        "jobs": active_jobs,
        "agent_runs": runs,
        "coordination": coordination,
        "browser_session": dict(browser) if browser else {},
        "agents": v13._agents_v7(),
        "models": pool.registry(),
    }


@app.get("/api/v8/conversations")
async def conversations_v8(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with v12._db() as conn:
        rows = conn.execute("SELECT * FROM conversations WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT 100").fetchall()
    return [dict(x) for x in rows]


@app.post("/api/v8/conversations")
async def conversation_create_v8(body: ConversationCreateIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    cid = str(uuid.uuid4())
    now = time.time()
    with v12._db() as conn:
        conn.execute("INSERT INTO conversations(id,workspace_id,owner_id,title,privacy,created_at,updated_at) VALUES(?,?,?,?,?,?,?)", (cid, WORKSPACE_ID, "owner", body.title.strip(), body.privacy, now, now))
        # Keep compatibility with tools that still reference chat_sessions.
        if _table_exists(conn, "chat_sessions"):
            conn.execute("INSERT OR IGNORE INTO chat_sessions(id,title,created_at,updated_at) VALUES(?,?,?,?)", (cid, body.title.strip(), now, now))
        conn.commit()
    return _conversation(cid)


@app.post("/api/v8/conversations/{conversation_id}/action")
async def conversation_action_v8(conversation_id: str, body: ConversationActionIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    _conversation(conversation_id)
    now = time.time()
    with v12._db() as conn:
        if body.action == "rename":
            title = (body.title or "").strip()
            if not title:
                raise HTTPException(422, "Informe o novo nome")
            conn.execute("UPDATE conversations SET title=?,updated_at=? WHERE id=?", (title, now, conversation_id))
            if _table_exists(conn, "chat_sessions"):
                conn.execute("UPDATE chat_sessions SET title=?,updated_at=? WHERE id=?", (title, now, conversation_id))
        elif body.action == "archive":
            conn.execute("UPDATE conversations SET archived_at=?,updated_at=? WHERE id=?", (now, now, conversation_id))
        else:
            running = conn.execute("SELECT COUNT(*) FROM platform_jobs WHERE conversation_id=? AND status IN ('queued','planning','executing','verifying','paused')", (conversation_id,)).fetchone()[0]
            if running:
                raise HTTPException(409, "Pare as tarefas ativas antes de excluir esta conversa")
            conn.execute("DELETE FROM messages_v8 WHERE conversation_id=?", (conversation_id,))
            conn.execute("DELETE FROM conversations WHERE id=?", (conversation_id,))
        conn.commit()
    return {"ok": True, "action": body.action}


@app.get("/api/v8/conversations/{conversation_id}/messages")
async def conversation_messages_v8(conversation_id: str, limit: int = Query(default=300, ge=1, le=600), x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    _conversation(conversation_id)
    return {"conversation": _conversation(conversation_id), "messages": _messages(conversation_id, limit)}


@app.post("/api/v8/conversations/{conversation_id}/messages")
async def conversation_send_v8(conversation_id: str, body: MessageCreateIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()
    conv = _conversation(conversation_id)
    with v12._db() as conn:
        idem = conn.execute("SELECT resource_id FROM idempotency_v8 WHERE key=?", (body.idempotency_key,)).fetchone()
        if idem:
            existing = conn.execute("SELECT * FROM platform_jobs WHERE id=?", (idem["resource_id"],)).fetchone()
            if existing:
                return {"duplicate": True, "message": None, "job": v12._job_row(existing)}

    role = v13._role_for_model(body.model) or v12._intent_role(body.message)
    agent = v13._agent_for_v7(role)
    explicit = False
    if body.agent_id:
        for candidate in v13._agents_v7():
            if candidate["id"] == body.agent_id and candidate["enabled"]:
                agent = candidate
                role = candidate["role_key"]
                explicit = True
                break
    autonomy = body.autonomy or str(v12._workspace().get("autonomy") or "balanced")
    now = time.time()
    message_id = str(uuid.uuid4())
    job_id = str(uuid.uuid4())
    correlation_id = v12._corr()
    initial_execution = v12._json({"routing": "explicit" if explicit or body.model != "auto" else "auto"})
    with v12._db() as conn:
        conn.execute(
            "INSERT INTO messages_v8(id,conversation_id,role,content,status,created_at) VALUES(?,?,?,?,?,?)",
            (message_id, conversation_id, "user", body.message, "completed", now),
        )
        conn.execute(
            """INSERT INTO platform_jobs(id,session_id,conversation_id,workspace_id,title,request,status,phase,progress,role_key,agent_id,model,assigned_model,autonomy,execution,correlation_id,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (job_id, conversation_id, conversation_id, WORKSPACE_ID, body.message[:180], body.message, "queued", "queued", 0, role, agent["id"], agent["model"], agent["model"], autonomy, initial_execution, correlation_id, now, now),
        )
        conn.execute("INSERT INTO idempotency_v8(key,resource_type,resource_id,created_at) VALUES(?,?,?,?)", (body.idempotency_key, "job", job_id, now))
        title = conv["title"]
        if title in {"Nova conversa", "Conversa"}:
            title = body.message.strip().replace("\n", " ")[:70] or title
            conn.execute("UPDATE conversations SET title=?,updated_at=? WHERE id=?", (title, now, conversation_id))
        else:
            conn.execute("UPDATE conversations SET updated_at=? WHERE id=?", (now, conversation_id))
        conn.commit()
    _emit_event(job_id, "job_created", stage="queued", agent_id=agent["id"], model_id=agent["model"], detail={"conversation_id": conversation_id, "title": body.message[:180]}, progress=0, correlation_id=correlation_id)
    v12._audit("job.created.v8", actor="owner", resource_type="job", resource_id=job_id, detail={"conversation": conversation_id, "role": role, "agent": agent["id"], "model": agent["display_model"]}, correlation_id=correlation_id)
    return {
        "duplicate": False,
        "message": {"id": message_id, "conversation_id": conversation_id, "role": "user", "content": body.message, "status": "completed", "created_at": now},
        "job": {"id": job_id, "conversation_id": conversation_id, "status": "queued", "phase": "queued", "progress": 0, "agent_id": agent["id"], "assigned_model": agent["model"], "display_model": agent["display_model"], "correlation_id": correlation_id},
    }


@app.get("/api/v8/jobs/{job_id}/events")
async def job_events_v8(job_id: str, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with v12._db() as conn:
        events = [dict(x) for x in conn.execute("SELECT * FROM job_events WHERE job_id=? ORDER BY created_at ASC LIMIT 500", (job_id,)).fetchall()]
        runs = [dict(x) for x in conn.execute("SELECT * FROM agent_runs WHERE job_id=? ORDER BY started_at ASC", (job_id,)).fetchall()]
        coordination = [dict(x) for x in conn.execute("SELECT * FROM coordination_events WHERE job_id=? ORDER BY created_at ASC", (job_id,)).fetchall()]
    return {"job": _job(job_id), "events": events, "agent_runs": runs, "coordination": coordination}


@app.get("/api/v8/browser/live")
async def browser_live_v8(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    try:
        snapshot = await legacy.browser.state(include_screenshot=True)
        with v12._db() as conn:
            active = conn.execute("SELECT id,conversation_id FROM platform_jobs WHERE status IN ('planning','executing','verifying') ORDER BY updated_at DESC LIMIT 1").fetchone()
        session = _sync_browser_session(snapshot, conversation_id=(active["conversation_id"] if active else None), job_id=(active["id"] if active else None))
        return {"ok": True, "session": session, "browser": snapshot}
    except Exception as exc:
        return {"ok": False, "error": {"code": "BROWSER_SESSION_LOST", "message": "Sessão do navegador indisponível", "recoverable": True, "action": "reopen", "correlation_id": v12._corr()}, "browser": {}}


@app.post("/api/v8/browser/control")
async def browser_control_v8(body: v12.BrowserControlIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    result = await v12.browser_control(body, x_agent_token)
    browser = dict(result.get("browser") or {})
    with v12._db() as conn:
        active = conn.execute("SELECT id,conversation_id FROM platform_jobs WHERE status IN ('planning','executing','verifying','paused') ORDER BY updated_at DESC LIMIT 1").fetchone()
    session = _sync_browser_session(browser, conversation_id=(active["conversation_id"] if active else None), job_id=(active["id"] if active else None)) if browser else {}
    return {**result, "session": session}


@app.get("/api/v8/activity")
async def activity_v8(limit: int = Query(default=100, ge=1, le=300), x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with v12._db() as conn:
        events = [dict(x) for x in conn.execute("SELECT * FROM job_events ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()]
        coordination = [dict(x) for x in conn.execute("SELECT * FROM coordination_events ORDER BY created_at DESC LIMIT 80").fetchall()]
        runs = [dict(x) for x in conn.execute("SELECT * FROM agent_runs ORDER BY updated_at DESC LIMIT 80").fetchall()]
    return {"events": events, "coordination": coordination, "agent_runs": runs}


# Replace the old lightweight event stream with a durable V8 stream. It emits job,
# message and coordination changes plus a lightweight browser revision. Screenshots are
# fetched only when the revision changes, avoiding wasteful screenshot polling.
try:
    v13._remove("/api/v6/events", "GET")
except Exception:
    pass


@app.get("/api/v6/events")
async def events_v8(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()

    async def stream():
        last_event = 0.0
        last_message = 0.0
        last_job = 0.0
        last_coord = 0.0
        last_browser_revision = -1
        heartbeat = 0
        while True:
            try:
                with v12._db() as conn:
                    events = [dict(x) for x in conn.execute("SELECT * FROM job_events WHERE created_at>? ORDER BY created_at ASC LIMIT 80", (last_event,)).fetchall()]
                    messages = [dict(x) for x in conn.execute("SELECT * FROM messages_v8 WHERE created_at>? ORDER BY created_at ASC LIMIT 80", (last_message,)).fetchall()]
                    jobs = [v12._job_row(x) for x in conn.execute("SELECT * FROM platform_jobs WHERE updated_at>? ORDER BY updated_at ASC LIMIT 80", (last_job,)).fetchall()]
                    coordination = [dict(x) for x in conn.execute("SELECT * FROM coordination_events WHERE created_at>? ORDER BY created_at ASC LIMIT 80", (last_coord,)).fetchall()]
                    active = conn.execute("SELECT id,conversation_id FROM platform_jobs WHERE status IN ('planning','executing','verifying') ORDER BY updated_at DESC LIMIT 1").fetchone()
                if events:
                    last_event = max(float(x["created_at"]) for x in events)
                if messages:
                    last_message = max(float(x["created_at"]) for x in messages)
                if jobs:
                    last_job = max(float(x.get("updated_at") or 0) for x in jobs)
                if coordination:
                    last_coord = max(float(x["created_at"]) for x in coordination)

                browser_meta = None
                if active or heartbeat % 5 == 0:
                    try:
                        snapshot = await legacy.browser.state(include_screenshot=False)
                        browser_meta = _sync_browser_session(snapshot, conversation_id=(active["conversation_id"] if active else None), job_id=(active["id"] if active else None))
                        if int(browser_meta.get("revision") or 0) == last_browser_revision and not active:
                            browser_meta = None
                        elif browser_meta:
                            last_browser_revision = int(browser_meta.get("revision") or 0)
                    except Exception:
                        browser_meta = None

                payload = {"events": events, "messages": messages, "jobs": jobs, "coordination": coordination, "browser": browser_meta, "ts": time.time()}
                if events or messages or jobs or coordination or browser_meta or heartbeat % 15 == 0:
                    yield "event: update\ndata: " + v12._json(payload) + "\n\n"
                heartbeat += 1
                await asyncio.sleep(1.0)
            except asyncio.CancelledError:
                return
            except Exception:
                yield "event: error\ndata: " + v12._json({"code": "REALTIME_INTERRUPTED", "message": "Realtime reconectando"}) + "\n\n"
                await asyncio.sleep(2.0)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


# Update health/state truthfully.
try:
    v13._remove("/health", "GET")
    v13._remove("/health-v2", "GET")
except Exception:
    pass


@app.get("/health")
async def health_v8():
    base = await v13.health_v7()
    base.update({
        "version": VERSION,
        "agent_engine": "007-persistent-team-v8",
        "chat_persistent": True,
        "conversations_persistent": True,
        "job_events_persistent": True,
        "browser_live_revision": True,
        "agent_coordination_persistent": True,
    })
    base["capabilities"] = sorted(set(base.get("capabilities", []) + ["persistent_conversations", "message_rehydrate", "durable_job_events", "browser_live_revision", "coordination_events", "agent_runs"]))
    return base


@app.get("/health-v2")
async def health_v8_alias():
    return await health_v8()


v12._audit("platform.v8.loaded", detail={"version": VERSION, "engine": "007-persistent-team-v8"})
