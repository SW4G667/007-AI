from __future__ import annotations

import asyncio
import json
import os
import re
import sqlite3
import time
import uuid
from contextlib import asynccontextmanager
from typing import Any, Literal

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from browser_runtime import BrowserRuntime
from core import AgentCore

DB_PATH = os.getenv("AGENT_DB_PATH", "/data/agent.db" if os.path.isdir("/data") else "agent.db")
CONTROL_TOKEN = os.getenv("AGENT_CONTROL_TOKEN", "")
DASHBOARD_ORIGINS = [x.strip() for x in os.getenv("DASHBOARD_ORIGINS", "*").split(",") if x.strip()]


def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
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
                id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT, niche TEXT,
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
            """
        )


def rowdict(row: sqlite3.Row) -> dict[str, Any]:
    return {k: row[k] for k in row.keys()}


def auth(token: str | None) -> None:
    if CONTROL_TOKEN and token != CONTROL_TOKEN:
        raise HTTPException(status_code=401, detail="Invalid agent token")


core = AgentCore(DB_PATH)
browser = BrowserRuntime()
worker_task: asyncio.Task | None = None


async def worker_loop() -> None:
    while True:
        try:
            with db() as conn:
                row = conn.execute(
                    "SELECT * FROM tasks WHERE status='queued' ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, created_at ASC LIMIT 1"
                ).fetchone()
                if row:
                    conn.execute("UPDATE tasks SET status='running', updated_at=? WHERE id=?", (time.time(), row["id"]))
                    conn.commit()
                    task = rowdict(row)
                else:
                    task = None
            if not task:
                await asyncio.sleep(1.2)
                continue
            try:
                result = await core.execute_task(task)
                with db() as conn:
                    conn.execute("UPDATE tasks SET status='done', result=?, updated_at=? WHERE id=?", (result, time.time(), task["id"]))
                    conn.commit()
            except Exception as exc:
                with db() as conn:
                    conn.execute("UPDATE tasks SET status='error', error=?, updated_at=? WHERE id=?", (str(exc)[:2000], time.time(), task["id"]))
                    conn.commit()
        except asyncio.CancelledError:
            break
        except Exception:
            await asyncio.sleep(2)


@asynccontextmanager
async def lifespan(_: FastAPI):
    global worker_task
    init_db()
    worker_task = asyncio.create_task(worker_loop())
    yield
    if worker_task:
        worker_task.cancel()
    await browser.close()


app = FastAPI(title="007 AI Agent Runtime", version="0.3.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=DASHBOARD_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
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
    lead_id: str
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


@app.get("/")
async def root():
    return {"name": "007 AI Agent Runtime", "status": "online", "version": "0.3.0"}


@app.get("/health")
async def health():
    return {"ok": True, "model": core.model_name, "model_loaded": core.model_loaded, "browser_ready": browser.ready, "db": DB_PATH}


@app.post("/chat")
async def chat(body: ChatIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    return {"reply": await core.chat(body.message, body.system)}


@app.post("/agent/command")
async def command(body: CommandIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    task_id = str(uuid.uuid4())
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO tasks(id,type,title,payload,status,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (task_id, "command", body.command[:180], json.dumps({"command": body.command}, ensure_ascii=False), "queued", body.priority, now, now),
        )
        conn.commit()
    return {"id": task_id, "status": "queued"}


@app.get("/tasks")
async def tasks(limit: int = 100, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?", (max(1, min(limit, 250)),)).fetchall()
    return [rowdict(x) for x in rows]


@app.post("/tasks/{task_id}/retry")
async def retry_task(task_id: str, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    with db() as conn:
        cur = conn.execute("UPDATE tasks SET status='queued', error=NULL, updated_at=? WHERE id=?", (time.time(), task_id))
        conn.commit()
    if not cur.rowcount:
        raise HTTPException(404, "Task not found")
    return {"ok": True}


@app.post("/leads/discover")
async def discover(body: DiscoverIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    leads = await core.discover_leads(body.query, body.niche, body.location, body.limit)
    return {"count": len(leads), "leads": leads}


@app.get("/leads")
async def list_leads(x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM leads ORDER BY score DESC, updated_at DESC").fetchall()
    return [rowdict(x) for x in rows]


@app.post("/leads")
async def add_lead(body: LeadIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    lead_id = str(uuid.uuid4())
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO leads(id,name,url,niche,contact,score,stage,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (lead_id, body.name, body.url, body.niche, body.contact, body.score, body.stage, body.notes, now, now),
        )
        conn.commit()
    return {"id": lead_id}


@app.post("/draft")
async def draft(body: DraftIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    with db() as conn:
        lead = conn.execute("SELECT * FROM leads WHERE id=?", (body.lead_id,)).fetchone()
    if not lead:
        raise HTTPException(404, "Lead not found")
    text = await core.draft_outreach(rowdict(lead), body.service, body.goal)
    approval_id = str(uuid.uuid4())
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO approvals(id,kind,payload,status,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            (approval_id, "outreach", json.dumps({"lead_id": body.lead_id, "text": text}, ensure_ascii=False), "pending", now, now),
        )
        conn.commit()
    return {"draft": text, "approval_id": approval_id, "status": "pending"}


@app.get("/approvals")
async def approvals(x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM approvals ORDER BY created_at DESC").fetchall()
    return [rowdict(x) for x in rows]


@app.post("/approvals/{approval_id}")
async def set_approval(approval_id: str, body: ApprovalIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    with db() as conn:
        cur = conn.execute("UPDATE approvals SET status=?, updated_at=? WHERE id=?", (body.status, time.time(), approval_id))
        conn.commit()
    if not cur.rowcount:
        raise HTTPException(404, "Approval not found")
    return {"ok": True, "status": body.status}


@app.post("/browser/open")
async def browser_open(body: BrowserOpenIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    if not re.match(r"^https?://", body.url, re.I):
        raise HTTPException(400, "Only http/https URLs are allowed")
    return await browser.open(body.url)


@app.post("/browser/action")
async def browser_action(body: BrowserActionIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    return await browser.action(body.model_dump())


@app.get("/memory")
async def memory(x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT key,value,updated_at FROM memory ORDER BY key").fetchall()
    return [rowdict(x) for x in rows]


@app.post("/memory")
async def set_memory(body: MemoryIn, x_agent_token: str | None = Header(default=None)):
    auth(x_agent_token)
    with db() as conn:
        conn.execute(
            "INSERT INTO memory(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (body.key, body.value, time.time()),
        )
        conn.commit()
    return {"ok": True}
