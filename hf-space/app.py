from __future__ import annotations

import asyncio
import hmac
import json
import os
import sqlite3
import time
import uuid
from contextlib import asynccontextmanager
from typing import Any, Literal

import gradio as gr
import uvicorn
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from browser_runtime import BrowserRuntime
from core import AgentCore

VERSION = "0.5.1"
DB_PATH = os.getenv("AGENT_DB_PATH", "/data/agent.db" if os.path.isdir("/data") else "agent.db")
CONTROL_TOKEN = os.getenv("AGENT_CONTROL_TOKEN", "").strip()
DASHBOARD_ORIGINS = [
    x.strip() for x in os.getenv("DASHBOARD_ORIGINS", "").split(",") if x.strip()
]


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
            CREATE INDEX IF NOT EXISTS idx_tasks_status_created ON tasks(status, created_at);
            CREATE INDEX IF NOT EXISTS idx_leads_score_updated ON leads(score DESC, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_approvals_status_created ON approvals(status, created_at DESC);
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


core = AgentCore(DB_PATH)
browser = BrowserRuntime()
worker_task: asyncio.Task | None = None
started_at = time.time()
draft_lock = asyncio.Lock()


async def worker_loop() -> None:
    while True:
        try:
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
            except Exception as exc:
                with db() as conn:
                    conn.execute(
                        "UPDATE tasks SET status='error', error=?, updated_at=? WHERE id=?",
                        (str(exc)[:2500], time.time(), task["id"]),
                    )
                    conn.commit()
        except asyncio.CancelledError:
            break
        except Exception:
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


class DraftIn(BaseModel):
    lead_id: str = Field(min_length=10, max_length=100)
    service: str = Field(min_length=1, max_length=1000)
    goal: str = Field(default="iniciar uma conversa comercial sem spam", max_length=1000)


class ApprovalIn(BaseModel):
    status: Literal["approved", "rejected"]


class BrowserOpenIn(BaseModel):
    url: str = Field(min_length=4, max_length=2000)


class BrowserActionIn(BaseModel):
    action: Literal["goto", "click", "fill", "extract", "screenshot"]
    selector: str | None = Field(default=None, max_length=1000)
    value: str | None = Field(default=None, max_length=5000)
    url: str | None = Field(default=None, max_length=2000)
    approved: bool = False


class MemoryIn(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    value: str = Field(max_length=10000)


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
            "approvals_pending": conn.execute("SELECT COUNT(*) FROM approvals WHERE status='pending'").fetchone()[0],
            "memory_items": conn.execute("SELECT COUNT(*) FROM memory").fetchone()[0],
        }


@api.post("/api/chat")
async def chat(body: ChatIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    reply = await core.chat(body.message, body.system)
    return {"reply": reply, "model": core.model_name}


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
            (
                task_id,
                "command",
                body.command[:180],
                payload_json,
                "queued",
                body.priority,
                now,
                now,
            ),
        )
        conn.commit()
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
    return {"ok": True, "status": "queued"}


@api.post("/api/leads/discover")
async def discover(body: DiscoverIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    leads = await core.discover_leads(body.query, body.niche, body.location, body.limit)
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
    return {"id": lead_id, "updated": False}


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
            if (
                old.get("lead_id") == body.lead_id
                and old.get("service") == body.service
                and old.get("goal") == body.goal
                and old.get("text")
            ):
                return {
                    "draft": old["text"],
                    "approval_id": row["id"],
                    "status": "pending",
                    "duplicate": True,
                }

        text = await core.draft_outreach(rowdict(lead), body.service, body.goal)
        approval_id = str(uuid.uuid4())
        payload = {
            "lead_id": body.lead_id,
            "service": body.service,
            "goal": body.goal,
            "text": text,
        }
        with db() as conn:
            conn.execute(
                "INSERT INTO approvals(id,kind,payload,status,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                (
                    approval_id,
                    "outreach",
                    json.dumps(payload, ensure_ascii=False),
                    "pending",
                    now,
                    now,
                ),
            )
            conn.commit()
        return {"draft": text, "approval_id": approval_id, "status": "pending", "duplicate": False}


@api.get("/api/approvals")
async def approvals(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM approvals ORDER BY created_at DESC").fetchall()
    return [rowdict(row) for row in rows]


@api.post("/api/approvals/{approval_id}")
async def set_approval(
    approval_id: str, body: ApprovalIn, x_agent_token: str | None = Header(default=None)
):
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
    return {"ok": True, "status": body.status, "duplicate": False}


@api.post("/api/browser/open")
async def browser_open(body: BrowserOpenIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    return await browser.open(body.url)


@api.post("/api/browser/action")
async def browser_action(
    body: BrowserActionIn, x_agent_token: str | None = Header(default=None)
):
    require_token(x_agent_token)
    return await browser.action(body.model_dump())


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
            "INSERT INTO memory(key,value,updated_at) VALUES(?,?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (body.key, body.value, time.time()),
        )
        conn.commit()
    return {"ok": True}


def public_status() -> str:
    return (
        "## 007 AI Agent Runtime\n"
        f"**Estado:** online  \n"
        f"**Versão:** `{VERSION}`  \n"
        f"**Modelo:** `{core.model_name}`  \n"
        f"**Navegação:** `{browser.mode}`  \n"
        f"**API protegida:** {'sim' if CONTROL_TOKEN else 'não configurada'}\n\n"
        "A interface pública é somente informativa. Chat, tarefas, CRM, memória e pesquisa "
        "são controlados pelo dashboard autenticado. Ações externas importantes continuam "
        "dependentes de aprovação humana."
    )


with gr.Blocks(title="007 AI Agent Runtime", theme=gr.themes.Soft()) as demo:
    status_box = gr.Markdown(public_status())
    refresh = gr.Button("Atualizar status")
    refresh.click(public_status, outputs=status_box)

app = gr.mount_gradio_app(api, demo, path="/")

if __name__ == "__main__":
    init_db()
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "7860")))
