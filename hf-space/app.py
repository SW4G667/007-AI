from __future__ import annotations

import asyncio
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


def require_token(token: str | None) -> None:
    if not CONTROL_TOKEN:
        raise HTTPException(status_code=503, detail="Set AGENT_CONTROL_TOKEN in Space Secrets before using external control API")
    if token != CONTROL_TOKEN:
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
                await asyncio.sleep(1.0)
                continue
            try:
                result = await core.execute_task(task)
                with db() as conn:
                    conn.execute("UPDATE tasks SET status='done', result=?, updated_at=? WHERE id=?", (result, time.time(), task["id"]))
                    conn.commit()
            except Exception as exc:
                with db() as conn:
                    conn.execute("UPDATE tasks SET status='error', error=?, updated_at=? WHERE id=?", (str(exc)[:2500], time.time(), task["id"]))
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


api = FastAPI(title="007 AI Agent Runtime", version="0.4.0", lifespan=lifespan)
api.add_middleware(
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


@api.get("/health")
async def health():
    return {
        "ok": True,
        "version": "0.4.0",
        "model": core.model_name,
        "model_loaded": core.model_loaded,
        "browser_ready": browser.ready,
        "browser_mode": browser.mode,
        "control_token_configured": bool(CONTROL_TOKEN),
        "db": DB_PATH,
    }


@api.post("/api/chat")
async def chat(body: ChatIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    return {"reply": await core.chat(body.message, body.system)}


@api.post("/api/agent/command")
async def command(body: CommandIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    task_id = str(uuid.uuid4())
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO tasks(id,type,title,payload,status,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (task_id, "command", body.command[:180], json.dumps({"command": body.command}, ensure_ascii=False), "queued", body.priority, now, now),
        )
        conn.commit()
    return {"id": task_id, "status": "queued"}


@api.get("/api/tasks")
async def tasks(limit: int = 100, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?", (max(1, min(limit, 250)),)).fetchall()
    return [rowdict(x) for x in rows]


@api.post("/api/tasks/{task_id}/retry")
async def retry_task(task_id: str, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        cur = conn.execute("UPDATE tasks SET status='queued', error=NULL, updated_at=? WHERE id=?", (time.time(), task_id))
        conn.commit()
    if not cur.rowcount:
        raise HTTPException(404, "Task not found")
    return {"ok": True}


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
    return [rowdict(x) for x in rows]


@api.post("/api/leads")
async def add_lead(body: LeadIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    lead_id = str(uuid.uuid4())
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO leads(id,name,url,niche,contact,score,stage,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (lead_id, body.name, body.url, body.niche, body.contact, body.score, body.stage, body.notes, now, now),
        )
        conn.commit()
    return {"id": lead_id}


@api.post("/api/draft")
async def draft(body: DraftIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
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


@api.get("/api/approvals")
async def approvals(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT * FROM approvals ORDER BY created_at DESC").fetchall()
    return [rowdict(x) for x in rows]


@api.post("/api/approvals/{approval_id}")
async def set_approval(approval_id: str, body: ApprovalIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        cur = conn.execute("UPDATE approvals SET status=?, updated_at=? WHERE id=?", (body.status, time.time(), approval_id))
        conn.commit()
    if not cur.rowcount:
        raise HTTPException(404, "Approval not found")
    return {"ok": True, "status": body.status}


@api.post("/api/browser/open")
async def browser_open(body: BrowserOpenIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    return await browser.open(body.url)


@api.post("/api/browser/action")
async def browser_action(body: BrowserActionIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    return await browser.action(body.model_dump())


@api.get("/api/memory")
async def memory(x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        rows = conn.execute("SELECT key,value,updated_at FROM memory ORDER BY key").fetchall()
    return [rowdict(x) for x in rows]


@api.post("/api/memory")
async def set_memory(body: MemoryIn, x_agent_token: str | None = Header(default=None)):
    require_token(x_agent_token)
    with db() as conn:
        conn.execute(
            "INSERT INTO memory(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            (body.key, body.value, time.time()),
        )
        conn.commit()
    return {"ok": True}


def enqueue_ui(command_text: str, priority: str):
    text = (command_text or "").strip()
    if not text:
        return "Digite uma instrução."
    task_id = str(uuid.uuid4())
    now = time.time()
    with db() as conn:
        conn.execute(
            "INSERT INTO tasks(id,type,title,payload,status,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (task_id, "command", text[:180], json.dumps({"command": text}, ensure_ascii=False), "queued", priority, now, now),
        )
        conn.commit()
    return f"Tarefa criada: {task_id}"


def task_rows():
    init_db()
    with db() as conn:
        rows = conn.execute("SELECT title,status,priority,result,error FROM tasks ORDER BY created_at DESC LIMIT 50").fetchall()
    return [[r["title"], r["status"], r["priority"], (r["result"] or r["error"] or "")[:500]] for r in rows]


def lead_rows():
    init_db()
    with db() as conn:
        rows = conn.execute("SELECT name,url,niche,score,stage,notes FROM leads ORDER BY score DESC, updated_at DESC LIMIT 100").fetchall()
    return [[r["name"], r["url"] or "", r["niche"] or "", r["score"], r["stage"], (r["notes"] or "")[:400]] for r in rows]


async def ui_chat(message: str, history):
    text = (message or "").strip()
    if not text:
        return "Digite uma mensagem."
    return await core.chat(text)


async def ui_discover(query: str, niche: str, location: str, limit: int):
    if not (query or "").strip():
        return [], "Digite uma pesquisa."
    found = await core.discover_leads(query.strip(), (niche or "").strip(), (location or "").strip(), int(limit))
    rows = [[x["name"], x["url"], x["niche"], x["score"], x["stage"], x["notes"][:300]] for x in found]
    return rows, f"{len(found)} lead(s) salvo(s)."


async def ui_open_url(url: str):
    try:
        state = await browser.open((url or "").strip())
        extracted = await browser.action({"action": "extract"})
        return json.dumps(state, ensure_ascii=False, indent=2), extracted.get("text", "")[:12000]
    except Exception as exc:
        return f"Erro: {exc}", ""


def status_md():
    token_status = "configurado" if CONTROL_TOKEN else "não configurado"
    return (
        f"**Runtime:** online  \n"
        f"**Modelo:** `{core.model_name}` ({'carregado' if core.model_loaded else 'carrega no primeiro uso'})  \n"
        f"**Browser:** `{browser.mode}`  \n"
        f"**Token da API:** {token_status}  \n"
        f"**Banco:** `{DB_PATH}`"
    )


with gr.Blocks(title="007 AI Agent Runtime", theme=gr.themes.Soft()) as demo:
    gr.Markdown("# 007 AI Agent Runtime\nPainel técnico do cérebro do agente. O dashboard principal pode controlar este runtime pela API.")
    with gr.Tab("Status"):
        status = gr.Markdown(status_md())
        refresh_status = gr.Button("Atualizar status")
        refresh_status.click(status_md, outputs=status)
        gr.Markdown("Ações externas importantes continuam dependentes de aprovação. O Space gratuito usa navegação HTTP somente leitura até um navegador remoto ser configurado.")
    with gr.Tab("Chat"):
        chat = gr.ChatInterface(fn=ui_chat, type="messages", title="Falar com o agente")
    with gr.Tab("Comandos"):
        cmd = gr.Textbox(label="Objetivo", lines=5, placeholder="Ex.: pesquise oportunidades legítimas e organize os melhores leads")
        prio = gr.Dropdown(["low", "normal", "high"], value="normal", label="Prioridade")
        cmd_out = gr.Textbox(label="Resultado")
        cmd_btn = gr.Button("Adicionar à fila", variant="primary")
        cmd_btn.click(enqueue_ui, [cmd, prio], cmd_out)
        tasks_table = gr.Dataframe(headers=["Tarefa", "Status", "Prioridade", "Resultado"], interactive=False)
        gr.Button("Atualizar tarefas").click(task_rows, outputs=tasks_table)
    with gr.Tab("Prospecção"):
        q = gr.Textbox(label="Pesquisa", placeholder="lojas pequenas com presença digital")
        niche = gr.Textbox(label="Nicho", placeholder="e-commerce")
        location = gr.Textbox(label="Local opcional", placeholder="Brasil")
        lim = gr.Slider(1, 12, value=6, step=1, label="Máximo de leads")
        research_btn = gr.Button("Pesquisar e qualificar", variant="primary")
        research_status = gr.Textbox(label="Status")
        research_table = gr.Dataframe(headers=["Nome", "URL", "Nicho", "Score", "Etapa", "Observações"], interactive=False)
        research_btn.click(ui_discover, [q, niche, location, lim], [research_table, research_status])
        all_leads = gr.Dataframe(headers=["Nome", "URL", "Nicho", "Score", "Etapa", "Observações"], interactive=False)
        gr.Button("Atualizar CRM").click(lead_rows, outputs=all_leads)
    with gr.Tab("Leitor Web"):
        gr.Markdown("No plano gratuito, esta ferramenta lê páginas públicas sem clicar ou preencher formulários. Um navegador remoto poderá ser conectado depois.")
        web_url = gr.Textbox(label="URL pública", placeholder="https://example.com")
        web_btn = gr.Button("Abrir e ler")
        web_state = gr.Code(label="Estado", language="json")
        web_text = gr.Textbox(label="Texto extraído", lines=18)
        web_btn.click(ui_open_url, web_url, [web_state, web_text])
    with gr.Tab("API"):
        gr.Markdown(
            "Configure o Secret `AGENT_CONTROL_TOKEN` no Space antes de ligar o dashboard. "
            "O dashboard envia esse valor no header `X-Agent-Token`. Endpoints principais: "
            "`/health`, `/api/chat`, `/api/agent/command`, `/api/tasks`, `/api/leads/discover`, `/api/leads`, `/api/draft`, `/api/approvals`."
        )

app = gr.mount_gradio_app(api, demo, path="/")

if __name__ == "__main__":
    init_db()
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "7860")))
