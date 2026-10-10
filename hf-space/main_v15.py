from __future__ import annotations

import time
import uuid
from typing import Any, Literal

from fastapi import Header, HTTPException, Query
from pydantic import BaseModel, Field

import main_v14 as v14
import vision_runtime

app = v14.app
v13 = v14.v13
v12 = v14.v12
legacy = v14.legacy
pool = v14.pool
VERSION = "6.1.0"
v12.VERSION = VERSION


def _remove(path: str, method: str) -> None:
    try:
        v13._remove(path, method)
    except Exception:
        pass


def _ensure_conversation(conversation_id: str, title: str = "Nova conversa") -> dict[str, Any]:
    conversation_id = (conversation_id or "default")[:100]
    now = time.time()
    with v12._db() as conn:
        row = conn.execute("SELECT * FROM conversations WHERE id=?", (conversation_id,)).fetchone()
        if not row:
            conn.execute(
                "INSERT INTO conversations(id,workspace_id,owner_id,title,privacy,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                (conversation_id, v14.WORKSPACE_ID, "owner", title[:140] or "Nova conversa", "private", now, now),
            )
        if v14._table_exists(conn, "chat_sessions"):
            conn.execute(
                "INSERT OR IGNORE INTO chat_sessions(id,title,created_at,updated_at) VALUES(?,?,?,?)",
                (conversation_id, title[:140] or "Nova conversa", now, now),
            )
        conn.commit()
        out = conn.execute("SELECT * FROM conversations WHERE id=?", (conversation_id,)).fetchone()
    return dict(out) if out else {"id": conversation_id, "title": title}


def _compat_message(row: Any) -> dict[str, Any]:
    item = dict(row)
    item["session_id"] = item.get("conversation_id")
    return item


def _enrich_job(row: Any) -> dict[str, Any]:
    job = v12._job_row(row)
    jid = job["id"]
    with v12._db() as conn:
        runs = [dict(x) for x in conn.execute(
            "SELECT * FROM agent_runs WHERE job_id=? ORDER BY started_at ASC", (jid,)
        ).fetchall()]
        coordination = [dict(x) for x in conn.execute(
            "SELECT * FROM coordination_events WHERE job_id=? ORDER BY created_at ASC", (jid,)
        ).fetchall()]
        events = [dict(x) for x in conn.execute(
            "SELECT * FROM job_events WHERE job_id=? ORDER BY created_at ASC LIMIT 300", (jid,)
        ).fetchall()]
    job["steps"] = v12._job_steps(jid)
    job["agent_runs"] = runs
    job["coordination"] = coordination
    job["events"] = events
    try:
        agent = v13._agent_for_v7(str(job.get("role_key") or "researcher"))
        job["display_model"] = agent.get("display_model") or agent.get("name")
    except Exception:
        pass
    return job


class CompatSessionCreateIn(BaseModel):
    title: str = Field(default="Nova conversa", min_length=1, max_length=140)
    privacy: Literal["private", "shared"] = "private"


class CompatSessionUpdateIn(BaseModel):
    title: str | None = Field(default=None, max_length=140)
    action: Literal["rename", "archive"] | None = None


class CompatJobCreateIn(BaseModel):
    message: str = Field(min_length=1, max_length=12000)
    session_id: str = Field(default="default", min_length=1, max_length=100)
    agent_id: str | None = Field(default=None, max_length=60)
    model: str = Field(default="auto", min_length=1, max_length=80)
    autonomy: Literal["assisted", "balanced", "autonomous"] | None = None
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=120)
    client_request_id: str | None = Field(default=None, min_length=8, max_length=120)
    image_base64: str | None = None


# ---------------------------------------------------------------------------
# Conversation compatibility surface.
# The currently deployed Vercel bridge already knows these legacy routes. By
# backing them with V8 tables, the live app gets durable conversations without
# exposing the runtime control token or waiting for a Vercel account migration.
# ---------------------------------------------------------------------------
for _path, _method in [
    ("/api/chat/sessions", "GET"),
    ("/api/chat/sessions", "POST"),
    ("/api/chat/history", "GET"),
    ("/api/v6/jobs", "GET"),
    ("/api/v6/jobs", "POST"),
]:
    _remove(_path, _method)


@app.get("/api/chat/sessions")
async def chat_sessions_v81(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with v12._db() as conn:
        rows = conn.execute(
            "SELECT id,title,privacy,created_at,updated_at FROM conversations WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT 100"
        ).fetchall()
    return [dict(x) for x in rows]


@app.post("/api/chat/sessions")
async def chat_session_create_v81(body: CompatSessionCreateIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    sid = str(uuid.uuid4())
    now = time.time()
    title = body.title.strip() or "Nova conversa"
    with v12._db() as conn:
        conn.execute(
            "INSERT INTO conversations(id,workspace_id,owner_id,title,privacy,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
            (sid, v14.WORKSPACE_ID, "owner", title, body.privacy, now, now),
        )
        if v14._table_exists(conn, "chat_sessions"):
            conn.execute(
                "INSERT OR IGNORE INTO chat_sessions(id,title,created_at,updated_at) VALUES(?,?,?,?)",
                (sid, title, now, now),
            )
        conn.commit()
    return {"id": sid, "title": title, "privacy": body.privacy, "created_at": now, "updated_at": now}


# The old proxy uses this exact POST route for rename. It can also carry
# action=archive, so archiving does not need a new public proxy operation.
_remove("/api/chat/sessions/{session_id}", "POST")


@app.post("/api/chat/sessions/{session_id}")
async def chat_session_update_v81(session_id: str, body: CompatSessionUpdateIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    _ensure_conversation(session_id)
    now = time.time()
    with v12._db() as conn:
        if body.action == "archive":
            active = conn.execute(
                "SELECT COUNT(*) FROM platform_jobs WHERE conversation_id=? AND status IN ('queued','planning','executing','verifying','recovered','paused')",
                (session_id,),
            ).fetchone()[0]
            if active:
                raise HTTPException(409, "Pare as tarefas ativas antes de arquivar esta conversa")
            conn.execute("UPDATE conversations SET archived_at=?,updated_at=? WHERE id=?", (now, now, session_id))
            conn.commit()
            return {"ok": True, "id": session_id, "action": "archive"}
        title = (body.title or "").strip()[:140]
        if not title:
            raise HTTPException(422, "Informe o novo nome")
        conn.execute("UPDATE conversations SET title=?,updated_at=? WHERE id=?", (title, now, session_id))
        if v14._table_exists(conn, "chat_sessions"):
            conn.execute("UPDATE chat_sessions SET title=?,updated_at=? WHERE id=?", (title, now, session_id))
        conn.commit()
    return {"ok": True, "id": session_id, "title": title}


_remove("/api/chat/sessions/{session_id}/delete", "POST")


@app.post("/api/chat/sessions/{session_id}/delete")
async def chat_session_delete_v81(session_id: str, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    with v12._db() as conn:
        active = conn.execute(
            "SELECT COUNT(*) FROM platform_jobs WHERE COALESCE(conversation_id,session_id)=? AND status IN ('queued','planning','executing','verifying','recovered','paused')",
            (session_id,),
        ).fetchone()[0]
        if active:
            raise HTTPException(409, "Pare as tarefas ativas antes de excluir esta conversa")
        job_ids = [x["id"] for x in conn.execute(
            "SELECT id FROM platform_jobs WHERE COALESCE(conversation_id,session_id)=?", (session_id,)
        ).fetchall()]
        for jid in job_ids:
            conn.execute("DELETE FROM job_events WHERE job_id=?", (jid,))
            conn.execute("DELETE FROM agent_runs WHERE job_id=?", (jid,))
            conn.execute("DELETE FROM coordination_events WHERE job_id=?", (jid,))
            conn.execute("DELETE FROM job_steps WHERE job_id=?", (jid,))
        conn.execute("DELETE FROM platform_jobs WHERE COALESCE(conversation_id,session_id)=?", (session_id,))
        conn.execute("DELETE FROM artifacts_v8 WHERE conversation_id=?", (session_id,))
        conn.execute("DELETE FROM messages_v8 WHERE conversation_id=?", (session_id,))
        conn.execute("DELETE FROM conversations WHERE id=?", (session_id,))
        if v14._table_exists(conn, "chat_messages"):
            conn.execute("DELETE FROM chat_messages WHERE session_id=?", (session_id,))
        if v14._table_exists(conn, "chat_sessions"):
            conn.execute("DELETE FROM chat_sessions WHERE id=?", (session_id,))
        conn.commit()
    return {"ok": True}


@app.get("/api/chat/history")
async def chat_history_v81(
    session_id: str = Query(default="default", max_length=100),
    limit: int = Query(default=300, ge=1, le=600),
    x_agent_token: str | None = Header(default=None),
):
    legacy.require_token(x_agent_token)
    _ensure_conversation(session_id)
    with v12._db() as conn:
        rows = conn.execute(
            "SELECT * FROM messages_v8 WHERE conversation_id=? ORDER BY created_at ASC LIMIT ?",
            (session_id, limit),
        ).fetchall()
    return [_compat_message(x) for x in rows]


# ---------------------------------------------------------------------------
# V8 persistent message -> job bridge on the existing /api/v6/jobs endpoint.
# The user message and job are committed in one SQLite transaction before the
# worker begins. Repeating the same client idempotency key returns the same job.
# ---------------------------------------------------------------------------
@app.post("/api/v6/jobs")
async def jobs_create_v81(body: CompatJobCreateIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()
    conv = _ensure_conversation(body.session_id)
    idem_key = (body.idempotency_key or body.client_request_id or "").strip()

    if idem_key:
        with v12._db() as conn:
            idem = conn.execute("SELECT resource_id FROM idempotency_v8 WHERE key=?", (idem_key,)).fetchone()
            if idem:
                row = conn.execute("SELECT * FROM platform_jobs WHERE id=?", (idem["resource_id"],)).fetchone()
                if row:
                    out = _enrich_job(row)
                    out["duplicate"] = True
                    return out

    image = vision_runtime.decode_image(body.image_base64) if body.image_base64 else None

    role = v13._role_for_model(body.model) or v12._intent_role(body.message)
    agent = v13._agent_for_v7(role)
    explicit = body.model != "auto"
    if body.agent_id:
        for candidate in v13._agents_v7():
            if candidate["id"] == body.agent_id and candidate.get("enabled"):
                agent = candidate
                role = candidate["role_key"]
                explicit = True
                break

    autonomy = body.autonomy or str(v12._workspace().get("autonomy") or "balanced")
    now = time.time()
    message_id = str(uuid.uuid4())
    job_id = str(uuid.uuid4())
    correlation_id = v12._corr()
    initial_execution = v12._json({"routing": "explicit" if explicit else "auto", "compat_bridge": "v8.1"})

    with v12._db() as conn:
        if image:
            vision_runtime.save(conn, job_id, body.session_id, image)
        conn.execute(
            "INSERT INTO messages_v8(id,conversation_id,role,content,status,job_id,created_at) VALUES(?,?,?,?,?,?,?)",
            (message_id, body.session_id, "user", body.message, "completed", job_id, now),
        )
        # Keep legacy readers/tools coherent while the V8 table remains canonical.
        if v14._table_exists(conn, "chat_messages"):
            conn.execute(
                "INSERT OR IGNORE INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",
                (message_id, body.session_id, "user", body.message, now),
            )
        conn.execute(
            """INSERT INTO platform_jobs(
                id,session_id,conversation_id,workspace_id,title,request,status,phase,progress,
                role_key,agent_id,model,assigned_model,autonomy,execution,correlation_id,created_at,updated_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                job_id, body.session_id, body.session_id, v14.WORKSPACE_ID, body.message[:180], body.message,
                "queued", "queued", 0, role, agent["id"], agent["model"], agent["model"], autonomy,
                initial_execution, correlation_id, now, now,
            ),
        )
        if idem_key:
            conn.execute(
                "INSERT OR IGNORE INTO idempotency_v8(key,resource_type,resource_id,created_at) VALUES(?,?,?,?)",
                (idem_key, "job", job_id, now),
            )
        title = str(conv.get("title") or "Nova conversa")
        if title in {"Nova conversa", "Conversa", "Novo chat"}:
            title = body.message.strip().replace("\n", " ")[:70] or title
            conn.execute("UPDATE conversations SET title=?,updated_at=? WHERE id=?", (title, now, body.session_id))
            if v14._table_exists(conn, "chat_sessions"):
                conn.execute("UPDATE chat_sessions SET title=?,updated_at=? WHERE id=?", (title, now, body.session_id))
        else:
            conn.execute("UPDATE conversations SET updated_at=? WHERE id=?", (now, body.session_id))
            if v14._table_exists(conn, "chat_sessions"):
                conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?", (now, body.session_id))
        conn.commit()

    v14._emit_event(
        job_id,
        "job_created",
        stage="queued",
        agent_id=agent["id"],
        model_id=agent["model"],
        detail={"conversation_id": body.session_id, "title": body.message[:180], "compat_bridge": True},
        progress=0,
        correlation_id=correlation_id,
    )
    v12._audit(
        "job.created.v81",
        actor="owner",
        resource_type="job",
        resource_id=job_id,
        detail={"conversation": body.session_id, "role": role, "agent": agent["id"], "model": agent["display_model"]},
        correlation_id=correlation_id,
    )
    row = None
    with v12._db() as conn:
        row = conn.execute("SELECT * FROM platform_jobs WHERE id=?", (job_id,)).fetchone()
    out = _enrich_job(row)
    out["message"] = {
        "id": message_id,
        "conversation_id": body.session_id,
        "session_id": body.session_id,
        "role": "user",
        "content": body.message,
        "status": "completed",
        "job_id": job_id,
        "created_at": now,
    }
    out["display_model"] = agent["display_model"]
    out["duplicate"] = False
    return out


@app.get("/api/v6/jobs")
async def jobs_list_v81(
    limit: int = Query(default=80, ge=1, le=200),
    x_agent_token: str | None = Header(default=None),
):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()
    with v12._db() as conn:
        rows = conn.execute("SELECT * FROM platform_jobs ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
    return [_enrich_job(x) for x in rows]


# Health is intentionally explicit about the bridge so diagnostics can distinguish
# a current V8.1 runtime from an old V7 frontend deployment.
_remove("/health", "GET")
_remove("/health-v2", "GET")


@app.get("/health")
async def health_v81():
    base = await v14.health_v8()
    base.update({
        "version": VERSION,
        "agent_engine": "007-persistent-team-v8.1",
        "legacy_proxy_compat": True,
        "message_persist_before_job": True,
        "jobs_enriched_with_agent_runs": True,
    })
    base["capabilities"] = sorted(set(base.get("capabilities", []) + [
        "legacy_proxy_compat",
        "atomic_message_job_create",
        "idempotent_job_create",
        "conversation_archive",
        "enriched_job_rehydrate",
    ]))
    return base


@app.get("/health-v2")
async def health_v81_alias():
    return await health_v81()


v12._audit("platform.v8.1.loaded", detail={"version": VERSION, "engine": "007-persistent-team-v8.1"})
