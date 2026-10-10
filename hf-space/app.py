from __future__ import annotations

import asyncio
import hmac
import json
import os
import re
import smtplib
import sqlite3
import time
import uuid
from contextlib import asynccontextmanager
from email.message import EmailMessage
from typing import Any, Literal

import gradio as gr
import uvicorn
from fastapi import FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from browser_runtime import BrowserRuntime
from core import AgentCore
from durable_state import state as durable_state

durable_state.restore()

VERSION = "0.7.0"
DB_PATH = os.getenv("AGENT_DB_PATH", "/data/agent.db" if os.path.isdir("/data") else "agent.db")
CONTROL_TOKEN = os.getenv("AGENT_CONTROL_TOKEN", "").strip()
DASHBOARD_ORIGINS = [x.strip() for x in os.getenv("DASHBOARD_ORIGINS", "").split(",") if x.strip()]

RESEARCH_CHAT = re.compile(r"\b(pesquis|procur|encontr|busc|achar|ache)\w*\b", re.I)
LEAD_CHAT = re.compile(r"\b(cliente|lead|empresa|negócio|prospect|oportunidade)\w*\b", re.I)
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def init_db() -> None:
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    with db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL,
                payload TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL,
                result TEXT, error TEXT, created_at REAL NOT NULL, updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS leads (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT UNIQUE, niche TEXT,
                contact TEXT, score INTEGER NOT NULL DEFAULT 50,
                stage TEXT NOT NULL DEFAULT 'Novo', notes TEXT,
                created_at REAL NOT NULL, updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS approvals (
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending', created_at REAL NOT NULL, updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS memory (
                key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS configs (
                key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS chat_messages (
                id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL,
                content TEXT NOT NULL, created_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS schedules (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, command TEXT NOT NULL,
                priority TEXT NOT NULL DEFAULT 'normal', interval_minutes INTEGER NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1, last_run REAL, next_run REAL NOT NULL,
                created_at REAL NOT NULL, updated_at REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS activity (
                id TEXT PRIMARY KEY, level TEXT NOT NULL, event TEXT NOT NULL,
                detail TEXT NOT NULL, created_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_tasks_status_created ON tasks(status, created_at);
            CREATE INDEX IF NOT EXISTS idx_leads_score_updated ON leads(score DESC, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_approvals_status_created ON approvals(status, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_chat_session_created ON chat_messages(session_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run);
            CREATE INDEX IF NOT EXISTS idx_activity_created ON activity(created_at DESC);
            """
        )
        conn.commit()


def rowdict(row: sqlite3.Row) -> dict[str, Any]:
    out = {key: row[key] for key in row.keys()}
    for key in ("payload",):
        value = out.get(key)
        if isinstance(value, str):
            try:
                out[key] = json.loads(value)
            except json.JSONDecodeError:
                pass
    return out


def require_token(token: str | None) -> None:
    if not CONTROL_TOKEN:
        raise HTTPException(503, "Agent control token is not configured")
    if not token or not hmac.compare_digest(token, CONTROL_TOKEN):
        raise HTTPException(401, "Invalid agent token")


def add_activity(event: str, detail: str = "", level: str = "INFO") -> None:
    try:
        with db() as conn:
            conn.execute(
                "INSERT INTO activity(id,level,event,detail,created_at) VALUES(?,?,?,?,?)",
                (str(uuid.uuid4()), level[:20], event[:160], detail[:5000], time.time()),
            )
            conn.execute(
                "DELETE FROM activity WHERE id IN (SELECT id FROM activity ORDER BY created_at DESC LIMIT -1 OFFSET 600)"
            )
            conn.commit()
    except sqlite3.Error:
        pass


def get_config(key: str, default: Any = None) -> Any:
    try:
        with db() as conn:
            row = conn.execute("SELECT value FROM configs WHERE key=?", (key,)).fetchone()
        if not row:
            return default
        try:
            return json.loads(row["value"])
        except json.JSONDecodeError:
            return row["value"]
    except sqlite3.Error:
        return default


def get_memory_value(key: str, default: str = "") -> str:
    try:
        with db() as conn:
            row = conn.execute("SELECT value FROM memory WHERE key=?", (key,)).fetchone()
        return str(row["value"]) if row else default
    except sqlite3.Error:
        return default


core = AgentCore(DB_PATH)
browser = BrowserRuntime()
worker_task: asyncio.Task | None = None
started_at = time.time()
draft_lock = asyncio.Lock()


def enqueue_due_schedules() -> None:
    now = time.time()
    with db() as conn:
        rows = conn.execute(
            "SELECT * FROM schedules WHERE enabled=1 AND next_run<=? ORDER BY next_run ASC LIMIT 8",
            (now,),
        ).fetchall()
        for row in rows:
            task_id = str(uuid.uuid4())
            conn.execute(
                "INSERT INTO tasks(id,type,title,payload,status,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                (
                    task_id,
                    "command",
                    f"[Agenda] {row['name']}"[:180],
                    json.dumps({"command": row["command"], "schedule_id": row["id"]}, ensure_ascii=False),
                    "queued",
                    row["priority"],
                    now,
                    now,
                ),
            )
            next_run = now + max(30, int(row["interval_minutes"])) * 60
            conn.execute(
                "UPDATE schedules SET last_run=?,next_run=?,updated_at=? WHERE id=?",
                (now, next_run, now, row["id"]),
            )
            add_activity("Agenda executada", row["name"])
        conn.commit()


async def worker_loop() -> None:
    next_schedule_check = 0.0
    while True:
        try:
            now = time.time()
            if now >= next_schedule_check:
                enqueue_due_schedules()
                next_schedule_check = now + 20
            with db() as conn:
                row = conn.execute(
                    "SELECT * FROM tasks WHERE status='queued' "
                    "ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, created_at ASC LIMIT 1"
                ).fetchone()
                task = rowdict(row) if row else None
                if row:
                    conn.execute(
                        "UPDATE tasks SET status='running', updated_at=? WHERE id=?",
                        (time.time(), row["id"]),
                    )
                    conn.commit()
            if not task:
                await asyncio.sleep(1)
                continue
            try:
                result = await core.execute_task(task)
                with db() as conn:
                    conn.execute(
                        "UPDATE tasks SET status='done', result=?, error=NULL, updated_at=? WHERE id=?",
                        (result, time.time(), task["id"]),
                    )
                    conn.commit()
                add_activity("Tarefa concluída", task.get("title", ""), "OK")
            except Exception as exc:
                with db() as conn:
                    conn.execute(
                        "UPDATE tasks SET status='error', error=?, updated_at=? WHERE id=?",
                        (str(exc)[:2500], time.time(), task["id"]),
                    )
                    conn.commit()
                add_activity("Erro em tarefa", str(exc), "ERROR")
        except asyncio.CancelledError:
            break
        except Exception as exc:
            add_activity("Erro no worker", str(exc), "ERROR")
            await asyncio.sleep(2)


@asynccontextmanager
async def lifespan(_: FastAPI):
    global worker_task
    init_db()
    with db() as conn:
        conn.execute(
            "UPDATE tasks SET status='queued', updated_at=? WHERE status='running'",
            (time.time(),),
        )
        conn.commit()
    add_activity("Runtime iniciado", f"007 AI v{VERSION}", "OK")
    worker_task = asyncio.create_task(worker_loop(), name="007-agent-worker")
    yield
    if worker_task:
        worker_task.cancel()
        try:
            await worker_task
        except asyncio.CancelledError:
            pass
    await browser.close()


api = FastAPI(title="007 AI Agent Runtime", version=VERSION, lifespan=lifespan)
if DASHBOARD_ORIGINS:
    api.add_middleware(
        CORSMiddleware,
        allow_origins=DASHBOARD_ORIGINS,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "X-Agent-Token"],
    )


class CommandIn(BaseModel):
    command: str = Field(min_length=2, max_length=6000)
    priority: Literal["low", "normal", "high"] = "normal"


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    session_id: str = Field(default="default", min_length=1, max_length=100)
    system: str | None = Field(default=None, max_length=8000)


class DiscoverIn(BaseModel):
    query: str = Field(min_length=2, max_length=500)
    niche: str = Field(default="", max_length=200)
    location: str = Field(default="", max_length=200)
    limit: int = Field(default=6, ge=1, le=12)


class LeadIn(BaseModel):
    name: str = Field(min_length=1, max_length=300)
    url: str | None = Field(default=None, max_length=1500)
    niche: str = Field(default="", max_length=300)
    contact: str = Field(default="", max_length=500)
    score: int = Field(default=50, ge=0, le=100)
    stage: str = Field(default="Novo", max_length=100)
    notes: str = Field(default="", max_length=5000)


class LeadUpdateIn(BaseModel):
    contact: str | None = Field(default=None, max_length=500)
    score: int | None = Field(default=None, ge=0, le=100)
    stage: str | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=5000)


class DraftIn(BaseModel):
    lead_id: str = Field(min_length=10, max_length=100)
    service: str = Field(min_length=1, max_length=1000)
    goal: str = Field(default="iniciar uma conversa comercial sem spam", max_length=1000)


class ApprovalIn(BaseModel):
    status: Literal["approved", "rejected"]


class BrowserOpenIn(BaseModel):
    url: str = Field(min_length=4, max_length=2000)


class BrowserActionIn(BaseModel):
    action: Literal["goto", "search", "back", "forward", "extract", "click", "fill", "submit", "screenshot"]
    selector: str | None = Field(default=None, max_length=1000)
    value: str | None = Field(default=None, max_length=5000)
    url: str | None = Field(default=None, max_length=2000)
    approved: bool = False


class MemoryIn(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    value: str = Field(max_length=10000)


class ConfigIn(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    value: Any


class ScheduleIn(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    command: str = Field(min_length=2, max_length=6000)
    priority: Literal["low", "normal", "high"] = "normal"
    interval_minutes: int = Field(default=1440, ge=30, le=43200)
    enabled: bool = True


class ScheduleUpdateIn(BaseModel):
    enabled: bool


class EmailSendIn(BaseModel):
    approval_id: str = Field(min_length=10, max_length=100)
    to: str = Field(min_length=3, max_length=320)
    subject: str = Field(min_length=1, max_length=300)


@api.get("/health")
async def health():
    return {
        "ok": True,
        "version": VERSION,
        "model": core.model_name,
        "model_loaded": core.model_loaded,
        "browser_ready": browser.ready,
        "browser_mode": browser.mode,
        "control_token_configured": bool(CONTROL_TOKEN),
        "uptime_seconds": int(time.time() - started_at),
        "capabilities": [
            "persistent_chat",
            "public_web_search",
            "lead_discovery",
            "crm",
            "drafts",
            "approvals",
            "schedules",
            "analytics",
            "pwa_dashboard",
        ],
    }


@api.get("/api/metrics")
async def metrics(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        return {
            "tasks": conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0],
            "queued": conn.execute("SELECT COUNT(*) FROM tasks WHERE status='queued'").fetchone()[0],
            "running": conn.execute("SELECT COUNT(*) FROM tasks WHERE status='running'").fetchone()[0],
            "errors": conn.execute("SELECT COUNT(*) FROM tasks WHERE status='error'").fetchone()[0],
            "leads": conn.execute("SELECT COUNT(*) FROM leads").fetchone()[0],
            "qualified": conn.execute("SELECT COUNT(*) FROM leads WHERE score>=70").fetchone()[0],
            "approvals_pending": conn.execute("SELECT COUNT(*) FROM approvals WHERE status='pending'").fetchone()[0],
            "memory_items": conn.execute("SELECT COUNT(*) FROM memory").fetchone()[0],
            "chat_messages": conn.execute("SELECT COUNT(*) FROM chat_messages").fetchone()[0],
            "schedules_enabled": conn.execute("SELECT COUNT(*) FROM schedules WHERE enabled=1").fetchone()[0],
        }


def _chat_rows(session_id: str, limit: int = 200) -> list[dict[str, Any]]:
    with db() as conn:
        rows = conn.execute(
            "SELECT id,session_id,role,content,created_at FROM chat_messages WHERE session_id=? ORDER BY created_at DESC LIMIT ?",
            (session_id, max(1, min(limit, 500))),
        ).fetchall()
    return [rowdict(row) for row in reversed(rows)]


@api.get("/api/chat/history")
async def chat_history(
    session_id: str = Query(default="default", max_length=100),
    limit: int = Query(default=200, ge=1, le=500),
    x_agent_token: str | None = Header(default=None),
):
    require_token(x_agent_token)
    return _chat_rows(session_id, limit)


@api.post("/api/chat")
async def chat(body: ChatIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    now = time.time()
    user_id = str(uuid.uuid4())
    with db() as conn:
        conn.execute(
            "INSERT INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",
            (user_id, body.session_id, "user", body.message, now),
        )
        conn.commit()

    previous = _chat_rows(body.session_id, 16)[:-1]
    tool_context = ""
    actions: list[dict[str, Any]] = []
    if RESEARCH_CHAT.search(body.message) and LEAD_CHAT.search(body.message):
        default_location = get_memory_value("default_location", "")
        leads = await core.discover_leads(body.message, "", default_location, 6)
        if leads:
            compact = [
                {"id": x["id"], "name": x["name"], "url": x["url"], "score": x["score"]}
                for x in leads[:6]
            ]
            tool_context = json.dumps(
                {"tool": "lead_discovery", "count": len(compact), "saved_to_crm": True, "leads": compact},
                ensure_ascii=False,
            )
            actions.append({"type": "lead_discovery", "count": len(compact)})
            add_activity("Leads pesquisados pelo chat", f"{len(compact)} salvos")

    reply = await core.chat(body.message, body.system, history=previous, tool_context=tool_context or None)
    assistant_id = str(uuid.uuid4())
    with db() as conn:
        conn.execute(
            "INSERT INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",
            (assistant_id, body.session_id, "assistant", reply, time.time()),
        )
        conn.commit()
    add_activity("Chat respondido", body.message[:180])
    return {"reply": reply, "model": core.model_name, "actions": actions}


@api.post("/api/agent/command")
async def command(body: CommandIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    now = time.time()
    payload_obj = {"command": body.command}
    payload_json = json.dumps(payload_obj, ensure_ascii=False)
    with db() as conn:
        recent = conn.execute(
            "SELECT id,payload,status,priority FROM tasks WHERE type='command' AND created_at>? ORDER BY created_at DESC LIMIT 20",
            (now - 12,),
        ).fetchall()
        for row in recent:
            try:
                old_payload = json.loads(row["payload"])
            except (TypeError, json.JSONDecodeError):
                old_payload = {}
            if old_payload.get("command") == body.command and row["priority"] == body.priority:
                return {"id": row["id"], "status": row["status"], "duplicate": True}
        task_id = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO tasks(id,type,title,payload,status,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (task_id, "command", body.command[:180], payload_json, "queued", body.priority, now, now),
        )
        conn.commit()
    add_activity("Tarefa criada", body.command[:240])
    return {"id": task_id, "status": "queued", "duplicate": False}


@api.get("/api/tasks")
async def tasks(limit: int = 100, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute(
            "SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?", (max(1, min(limit, 250)),)
        ).fetchall()
    return [rowdict(row) for row in rows]


@api.get("/api/tasks/{task_id}")
async def get_task(task_id: str, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Task not found")
    return rowdict(row)


@api.post("/api/tasks/{task_id}/retry")
async def retry_task(task_id: str, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        cur = conn.execute(
            "UPDATE tasks SET status='queued', result=NULL, error=NULL, updated_at=? WHERE id=?",
            (time.time(), task_id),
        )
        conn.commit()
    if not cur.rowcount:
        raise HTTPException(404, "Task not found")
    add_activity("Tarefa reenviada", task_id)
    return {"ok": True, "status": "queued"}


@api.post("/api/leads/discover")
async def discover(body: DiscoverIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    leads = await core.discover_leads(body.query, body.niche, body.location, body.limit)
    add_activity("Pesquisa de leads", f"{len(leads)} resultado(s): {body.query[:180]}")
    return {"count": len(leads), "leads": leads}


@api.get("/api/leads")
async def list_leads(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM leads ORDER BY score DESC, updated_at DESC").fetchall()
    return [rowdict(row) for row in rows]


@api.post("/api/leads")
async def add_lead(body: LeadIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    lead_id = str(uuid.uuid4())
    now = time.time()
    with db() as conn:
        if body.url:
            existing = conn.execute("SELECT id FROM leads WHERE url=?", (body.url,)).fetchone()
            if existing:
                conn.execute(
                    "UPDATE leads SET name=?, niche=?, contact=?, score=?, stage=?, notes=?, updated_at=? WHERE id=?",
                    (body.name, body.niche, body.contact, body.score, body.stage, body.notes, now, existing["id"]),
                )
                conn.commit()
                return {"id": existing["id"], "updated": True}
        conn.execute(
            "INSERT INTO leads(id,name,url,niche,contact,score,stage,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (lead_id, body.name, body.url, body.niche, body.contact, body.score, body.stage, body.notes, now, now),
        )
        conn.commit()
    add_activity("Lead adicionado", body.name)
    return {"id": lead_id, "updated": False}


@api.post("/api/leads/{lead_id}")
async def update_lead(lead_id: str, body: LeadUpdateIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    updates: list[str] = []
    values: list[Any] = []
    for field in ("contact", "score", "stage", "notes"):
        value = getattr(body, field)
        if value is not None:
            updates.append(f"{field}=?")
            values.append(value)
    if not updates:
        return {"ok": True, "unchanged": True}
    values.extend([time.time(), lead_id])
    with db() as conn:
        cur = conn.execute(
            f"UPDATE leads SET {', '.join(updates)}, updated_at=? WHERE id=?",
            values,
        )
        conn.commit()
    if not cur.rowcount:
        raise HTTPException(404, "Lead not found")
    add_activity("Lead atualizado", lead_id)
    return {"ok": True}


@api.post("/api/draft")
async def draft(body: DraftIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    async with draft_lock:
        now = time.time()
        with db() as conn:
            lead = conn.execute("SELECT * FROM leads WHERE id=?", (body.lead_id,)).fetchone()
            recent = conn.execute(
                "SELECT * FROM approvals WHERE kind='outreach' AND status='pending' AND created_at>? ORDER BY created_at DESC LIMIT 30",
                (now - 180,),
            ).fetchall()
        if not lead:
            raise HTTPException(404, "Lead not found")
        for row in recent:
            try:
                old = json.loads(row["payload"])
            except (TypeError, json.JSONDecodeError):
                old = {}
            if old.get("lead_id") == body.lead_id and old.get("service") == body.service and old.get("goal") == body.goal and old.get("text"):
                return {"draft": old["text"], "approval_id": row["id"], "status": "pending", "duplicate": True}

        text = await core.draft_outreach(rowdict(lead), body.service, body.goal)
        approval_id = str(uuid.uuid4())
        payload = {"lead_id": body.lead_id, "service": body.service, "goal": body.goal, "text": text}
        with db() as conn:
            conn.execute(
                "INSERT INTO approvals(id,kind,payload,status,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                (approval_id, "outreach", json.dumps(payload, ensure_ascii=False), "pending", now, now),
            )
            conn.commit()
        add_activity("Rascunho comercial criado", rowdict(lead).get("name", ""))
        return {"draft": text, "approval_id": approval_id, "status": "pending", "duplicate": False}


@api.get("/api/approvals")
async def approvals(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM approvals ORDER BY created_at DESC").fetchall()
    return [rowdict(row) for row in rows]


@api.post("/api/approvals/{approval_id}")
async def set_approval(approval_id: str, body: ApprovalIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        row = conn.execute("SELECT status FROM approvals WHERE id=?", (approval_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Approval not found")
        if row["status"] == body.status:
            return {"ok": True, "status": body.status, "duplicate": True}
        if row["status"] != "pending":
            raise HTTPException(409, f"Approval already finalized as {row['status']}")
        conn.execute(
            "UPDATE approvals SET status=?, updated_at=? WHERE id=? AND status='pending'",
            (body.status, time.time(), approval_id),
        )
        conn.commit()
    add_activity("Aprovação atualizada", f"{approval_id}: {body.status}")
    return {"ok": True, "status": body.status, "duplicate": False}


@api.post("/api/browser/open")
async def browser_open(body: BrowserOpenIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    result = await browser.open(body.url)
    add_activity("Navegador abriu página", result.get("url", body.url))
    return result


@api.post("/api/browser/action")
async def browser_action(body: BrowserActionIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    result = await browser.action(body.model_dump())
    if body.action in {"goto", "search", "back", "forward"}:
        add_activity("Navegação web", f"{body.action}: {result.get('url', '')}")
    return result


@api.get("/api/memory")
async def memory(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT key,value,updated_at FROM memory ORDER BY key").fetchall()
    return [rowdict(row) for row in rows]


@api.post("/api/memory")
async def set_memory(body: MemoryIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        conn.execute(
            "INSERT INTO memory(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (body.key, body.value, time.time()),
        )
        conn.commit()
    add_activity("Memória atualizada", body.key)
    return {"ok": True}


@api.get("/api/config")
async def configs(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT key,value,updated_at FROM configs ORDER BY key").fetchall()
    out = []
    for row in rows:
        item = rowdict(row)
        try:
            item["value"] = json.loads(item["value"])
        except (TypeError, json.JSONDecodeError):
            pass
        out.append(item)
    return out


@api.post("/api/config")
async def set_config(body: ConfigIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    value = json.dumps(body.value, ensure_ascii=False)
    with db() as conn:
        conn.execute(
            "INSERT INTO configs(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (body.key, value, time.time()),
        )
        conn.commit()
    add_activity("Configuração salva", body.key)
    return {"ok": True}


@api.get("/api/schedules")
async def schedules(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM schedules ORDER BY created_at DESC").fetchall()
    return [rowdict(row) for row in rows]


@api.post("/api/schedules")
async def create_schedule(body: ScheduleIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    now = time.time()
    schedule_id = str(uuid.uuid4())
    next_run = now + body.interval_minutes * 60
    with db() as conn:
        conn.execute(
            "INSERT INTO schedules(id,name,command,priority,interval_minutes,enabled,last_run,next_run,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (schedule_id, body.name, body.command, body.priority, body.interval_minutes, 1 if body.enabled else 0, None, next_run, now, now),
        )
        conn.commit()
    add_activity("Agenda criada", body.name)
    return {"id": schedule_id, "next_run": next_run}


@api.post("/api/schedules/{schedule_id}")
async def update_schedule(schedule_id: str, body: ScheduleUpdateIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        cur = conn.execute(
            "UPDATE schedules SET enabled=?,updated_at=? WHERE id=?",
            (1 if body.enabled else 0, time.time(), schedule_id),
        )
        conn.commit()
    if not cur.rowcount:
        raise HTTPException(404, "Schedule not found")
    add_activity("Agenda atualizada", f"{schedule_id}: {'on' if body.enabled else 'off'}")
    return {"ok": True, "enabled": body.enabled}


@api.get("/api/analytics")
async def analytics(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        task_rows = conn.execute("SELECT status,COUNT(*) AS c FROM tasks GROUP BY status").fetchall()
        stage_rows = conn.execute("SELECT stage,COUNT(*) AS c FROM leads GROUP BY stage").fetchall()
        avg_score = conn.execute("SELECT COALESCE(AVG(score),0) FROM leads").fetchone()[0]
        top_leads = conn.execute("SELECT name,url,score,stage FROM leads ORDER BY score DESC LIMIT 8").fetchall()
    return {
        "tasks_by_status": {row["status"]: row["c"] for row in task_rows},
        "leads_by_stage": {row["stage"]: row["c"] for row in stage_rows},
        "average_lead_score": round(float(avg_score or 0), 1),
        "top_leads": [rowdict(row) for row in top_leads],
    }


@api.get("/api/activity")
async def activity(limit: int = 100, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute(
            "SELECT * FROM activity ORDER BY created_at DESC LIMIT ?", (max(1, min(limit, 300)),)
        ).fetchall()
    return [rowdict(row) for row in rows]


@api.get("/api/integrations/status")
async def integration_status(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    smtp_host = os.getenv("SMTP_HOST", "").strip()
    smtp_user = os.getenv("SMTP_USER", "").strip()
    smtp_password = os.getenv("SMTP_PASSWORD", "").strip()
    smtp_from = os.getenv("SMTP_FROM", smtp_user).strip()
    return {
        "email": {
            "connected": bool(smtp_host and smtp_user and smtp_password and smtp_from),
            "provider": "SMTP" if smtp_host else "not-configured",
            "from": smtp_from if smtp_from else "",
        },
        "browser": {"connected": bool(browser.remote_url), "mode": browser.mode},
        "discord": {"connected": bool(os.getenv("DISCORD_BOT_TOKEN", "").strip())},
        "telegram": {"connected": bool(os.getenv("TELEGRAM_BOT_TOKEN", "").strip())},
    }


def _send_email_sync(to: str, subject: str, body: str) -> None:
    host = os.getenv("SMTP_HOST", "").strip()
    user = os.getenv("SMTP_USER", "").strip()
    password = os.getenv("SMTP_PASSWORD", "").strip()
    from_addr = os.getenv("SMTP_FROM", user).strip()
    port = int(os.getenv("SMTP_PORT", "465"))
    if not all([host, user, password, from_addr]):
        raise RuntimeError("E-mail SMTP não está configurado no Space")
    msg = EmailMessage()
    msg["From"] = from_addr
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(body)
    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=30) as client:
            client.login(user, password)
            client.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=30) as client:
            client.starttls()
            client.login(user, password)
            client.send_message(msg)


@api.post("/api/email/send-approved")
async def send_approved_email(body: EmailSendIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    if not EMAIL_RE.match(body.to):
        raise HTTPException(400, "Invalid e-mail address")
    with db() as conn:
        row = conn.execute("SELECT * FROM approvals WHERE id=?", (body.approval_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Approval not found")
    if row["status"] != "approved":
        raise HTTPException(409, "The draft must be explicitly approved before sending")
    try:
        payload = json.loads(row["payload"])
    except (TypeError, json.JSONDecodeError):
        payload = {}
    text = str(payload.get("text") or "").strip()
    if not text:
        raise HTTPException(409, "Approved item has no message text")
    await asyncio.to_thread(_send_email_sync, body.to, body.subject, text)
    add_activity("E-mail aprovado enviado", body.to, "OK")
    return {"ok": True, "to": body.to}


def public_status() -> str:
    return (
        "## 007 AI Agent Runtime\n"
        f"**Estado:** online  \n"
        f"**Versão:** `{VERSION}`  \n"
        f"**Modelo:** `{core.model_name}`  \n"
        f"**Navegação:** `{browser.mode}`  \n"
        f"**API protegida:** {'sim' if CONTROL_TOKEN else 'não configurada'}\n\n"
        "O dashboard controla chat persistente, tarefas, CRM, pesquisa web, rascunhos, aprovações, agendas e integrações."
    )


with gr.Blocks(title="007 AI Agent Runtime", theme=gr.themes.Soft()) as demo:
    status_box = gr.Markdown(public_status())
    refresh = gr.Button("Atualizar status")
    refresh.click(public_status, outputs=status_box)

app = gr.mount_gradio_app(api, demo, path="/")

if __name__ == "__main__":
    init_db()
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "7860")))
