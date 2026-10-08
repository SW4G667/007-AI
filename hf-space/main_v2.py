from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
import re
import smtplib
import ssl
import time
import uuid
import zipfile
from typing import Literal

from cryptography.fernet import Fernet
from fastapi import Header, HTTPException
from pydantic import BaseModel, Field

import app as base


# ---------- Extension storage ----------
with base.db() as conn:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            kind TEXT NOT NULL,
            prompt TEXT NOT NULL,
            status TEXT NOT NULL,
            files TEXT NOT NULL,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS secure_connectors (
            key TEXT PRIMARY KEY,
            encrypted_value TEXT NOT NULL,
            updated_at REAL NOT NULL
        );
        """
    )
    conn.commit()


def _fernet() -> Fernet:
    seed = (os.getenv("VAULT_SECRET") or base.CONTROL_TOKEN or "007-ai-local-vault").encode()
    key = base64.urlsafe_b64encode(hashlib.sha256(seed).digest())
    return Fernet(key)


def _save_secret(key: str, value: dict) -> None:
    raw = json.dumps(value, ensure_ascii=False).encode()
    encrypted = _fernet().encrypt(raw).decode()
    with base.db() as conn:
        conn.execute(
            "INSERT INTO secure_connectors(key,encrypted_value,updated_at) VALUES(?,?,?) "
            "ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value,updated_at=excluded.updated_at",
            (key, encrypted, time.time()),
        )
        conn.commit()


def _load_secret(key: str) -> dict | None:
    with base.db() as conn:
        row = conn.execute("SELECT encrypted_value FROM secure_connectors WHERE key=?", (key,)).fetchone()
    if not row:
        return None
    try:
        return json.loads(_fernet().decrypt(row["encrypted_value"].encode()).decode())
    except Exception:
        return None


# ---------- Dynamic agent identity ----------
_original_default_system = base.core.default_system


def _dynamic_default_system() -> str:
    text = _original_default_system()
    agent_name = str(base.get_config("agent_name", "007 AI Agent") or "007 AI Agent").strip()[:100]
    if agent_name and agent_name != "007 AI Agent":
        text = text.replace("007 AI Agent", agent_name)
    extra = str(base.get_config("agent_prompt", "") or "").strip()
    if extra:
        text += "\n\nInstruções adicionais configuradas pelo operador:\n" + extra[:8000]
    text += (
        "\n\nVocê deve executar pesquisa e usar CRM quando a solicitação pedir isso, em vez de apenas explicar como fazer. "
        "O navegador Chromium local pode abrir páginas e produzir preview. Não invente ferramentas ou resultados."
    )
    return text


base.core.default_system = _dynamic_default_system


# ---------- Models ----------
class EmailConfigIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    app_password: str = Field(min_length=4, max_length=320)
    sender_name: str = Field(default="", max_length=160)
    smtp_host: str = Field(default="smtp.gmail.com", max_length=255)
    smtp_port: int = Field(default=587, ge=1, le=65535)
    imap_host: str = Field(default="imap.gmail.com", max_length=255)


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    kind: Literal["site", "bot", "system"] = "site"
    prompt: str = Field(min_length=3, max_length=12000)


# ---------- Browser preview ----------
@base.api.get("/api/browser/state")
async def browser_state(x_agent_token: str | None = Header(default=None)):
    base.require_token(x_agent_token)
    return await base.browser.state(include_screenshot=True)


# ---------- Email with app password ----------
@base.api.get("/api/email/status")
async def email_status(x_agent_token: str | None = Header(default=None)):
    base.require_token(x_agent_token)
    cfg = _load_secret("email")
    if not cfg:
        return {"connected": False}
    return {
        "connected": True,
        "email": cfg.get("email", ""),
        "sender_name": cfg.get("sender_name", ""),
        "smtp_host": cfg.get("smtp_host", ""),
        "imap_host": cfg.get("imap_host", ""),
        "credential_type": "app-password",
    }


@base.api.post("/api/email/config")
async def email_config(body: EmailConfigIn, x_agent_token: str | None = Header(default=None)):
    base.require_token(x_agent_token)
    _save_secret("email", body.model_dump())
    base.add_activity("E-mail configurado", body.email, "OK")
    return {"ok": True, "email": body.email}


@base.api.post("/api/email/test")
async def email_test(x_agent_token: str | None = Header(default=None)):
    base.require_token(x_agent_token)
    cfg = _load_secret("email")
    if not cfg:
        raise HTTPException(400, "Configure o e-mail primeiro")

    def _test() -> None:
        host = str(cfg.get("smtp_host") or "smtp.gmail.com")
        port = int(cfg.get("smtp_port") or 587)
        if port == 465:
            with smtplib.SMTP_SSL(host, port, timeout=25, context=ssl.create_default_context()) as client:
                client.login(cfg["email"], cfg["app_password"])
        else:
            with smtplib.SMTP(host, port, timeout=25) as client:
                client.starttls(context=ssl.create_default_context())
                client.login(cfg["email"], cfg["app_password"])

    try:
        await asyncio.to_thread(_test)
    except Exception as exc:
        raise HTTPException(400, f"Falha ao autenticar SMTP: {str(exc)[:260]}") from exc
    base.add_activity("E-mail testado", str(cfg.get("email") or ""), "OK")
    return {"ok": True, "message": "Senha de app aceita pelo servidor SMTP"}


# ---------- Project builder ----------
def _slug(value: str) -> str:
    value = re.sub(r"[^a-zA-Z0-9._-]+", "-", value).strip("-.")
    return value[:80] or "projeto"


def _base_files(kind: str, name: str, prompt: str) -> dict[str, str]:
    if kind == "bot":
        pkg_name = _slug(name).lower()
        return {
            "package.json": json.dumps({
                "name": pkg_name,
                "version": "1.0.0",
                "type": "module",
                "scripts": {"start": "node src/index.js"},
                "dependencies": {"discord.js": "^14.18.0", "dotenv": "^16.4.7"},
            }, indent=2),
            ".env.example": "DISCORD_TOKEN=\n",
            "src/index.js": (
                "import 'dotenv/config';\n"
                "import { Client, GatewayIntentBits } from 'discord.js';\n"
                "const client = new Client({ intents: [GatewayIntentBits.Guilds] });\n"
                "client.once('ready', () => console.log(`Online: ${client.user.tag}`));\n"
                "client.login(process.env.DISCORD_TOKEN);\n"
            ),
            "README.md": f"# {name}\n\nBriefing: {prompt}\n",
        }
    if kind == "system":
        return {
            "requirements.txt": "fastapi\nuvicorn[standard]\n",
            "main.py": (
                "from fastapi import FastAPI\n\n"
                "app = FastAPI()\n\n"
                "@app.get('/health')\n"
                "def health():\n    return {'ok': True}\n"
            ),
            "README.md": f"# {name}\n\nBriefing: {prompt}\n",
        }
    escaped = name.replace("<", "&lt;").replace(">", "&gt;")
    return {
        "index.html": (
            "<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            f"<title>{escaped}</title><link rel='stylesheet' href='styles.css'></head>"
            "<body><header><nav><strong>" + escaped + "</strong><a href='#contato'>Contato</a></nav>"
            "<section class='hero'><p class='eyebrow'>PROJETO DIGITAL</p><h1>" + escaped + "</h1>"
            "<p>Uma experiência rápida, profissional e preparada para converter.</p>"
            "<button id='cta'>Conhecer projeto</button></section></header>"
            "<main><section><h2>Sobre</h2><p>" + prompt[:900].replace("<", "&lt;").replace(">", "&gt;") + "</p></section>"
            "<section id='contato'><h2>Contato</h2><p>Configure aqui o canal comercial do cliente.</p></section></main>"
            "<script src='app.js'></script></body></html>"
        ),
        "styles.css": (
            ":root{font-family:Inter,system-ui;color:#f7f8fb;background:#080a10}*{box-sizing:border-box}"
            "body{margin:0;background:radial-gradient(circle at 80% 15%,#6c48ff30,transparent 35%),#080a10}"
            "nav{display:flex;justify-content:space-between;align-items:center;max-width:1080px;margin:auto;padding:24px}"
            "a{color:#fff;text-decoration:none}.hero,main section{max-width:1080px;margin:auto;padding:76px 24px}"
            ".hero{min-height:68vh;display:flex;flex-direction:column;justify-content:center}.eyebrow{color:#9b86ff;font-weight:800;letter-spacing:.15em}"
            "h1{font-size:clamp(44px,8vw,92px);line-height:.95;margin:.15em 0}h2{font-size:32px}p{max-width:760px;color:#b9c0cf;line-height:1.7}"
            "button{width:max-content;border:0;border-radius:14px;padding:14px 20px;background:#7557ff;color:#fff;font-weight:800}"
        ),
        "app.js": "document.querySelector('#cta').onclick=()=>document.querySelector('main').scrollIntoView({behavior:'smooth'});\n",
        "README.md": f"# {name}\n\nBriefing original:\n{prompt}\n",
    }


async def _create_project(name: str, kind: str, prompt: str) -> dict:
    project_id = str(uuid.uuid4())
    files = _base_files(kind, name, prompt)
    ts = time.time()
    with base.db() as conn:
        conn.execute(
            "INSERT INTO projects(id,name,kind,prompt,status,files,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (project_id, name, kind, prompt, "building", json.dumps(files, ensure_ascii=False), ts, ts),
        )
        conn.commit()
    base.add_activity("Projeto iniciado", name)

    try:
        plan_prompt = (
            f"Crie um plano técnico profissional e específico para este projeto. Tipo: {kind}. Nome: {name}. "
            f"Briefing: {prompt}. Liste arquitetura, funcionalidades, UX, segurança, testes e entrega. "
            "Seja concreto e não invente APIs pagas obrigatórias."
        )
        plan = await base.core.chat(plan_prompt)
        files["PROJECT_PLAN.md"] = "# Plano técnico\n\n" + plan + "\n"
    except Exception as exc:
        files["PROJECT_PLAN.md"] = "# Plano técnico\n\n" + prompt + f"\n\nRefinamento por IA indisponível: {exc}\n"

    with base.db() as conn:
        conn.execute(
            "UPDATE projects SET status='ready',files=?,updated_at=? WHERE id=?",
            (json.dumps(files, ensure_ascii=False), time.time(), project_id),
        )
        conn.commit()
    base.add_activity("Projeto pronto", name, "OK")
    return {"id": project_id, "name": name, "kind": kind, "status": "ready", "file_count": len(files)}


@base.api.get("/api/projects")
async def projects(x_agent_token: str | None = Header(default=None)):
    base.require_token(x_agent_token)
    with base.db() as conn:
        rows = conn.execute(
            "SELECT id,name,kind,status,created_at,updated_at,files FROM projects ORDER BY created_at DESC"
        ).fetchall()
    out = []
    for row in rows:
        item = dict(row)
        try:
            item["file_count"] = len(json.loads(item.pop("files")))
        except Exception:
            item["file_count"] = 0
            item.pop("files", None)
        out.append(item)
    return out


@base.api.post("/api/projects")
async def create_project(body: ProjectIn, x_agent_token: str | None = Header(default=None)):
    base.require_token(x_agent_token)
    return await _create_project(body.name, body.kind, body.prompt)


@base.api.get("/api/projects/{project_id}/bundle")
async def project_bundle(project_id: str, x_agent_token: str | None = Header(default=None)):
    base.require_token(x_agent_token)
    with base.db() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Projeto não encontrado")
    data = dict(row)
    files = json.loads(data.get("files") or "{}")
    output = io.BytesIO()
    root = _slug(data["name"])
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as zf:
        for path, content in files.items():
            zf.writestr(f"{root}/{path}", str(content))
    return {
        "filename": f"{root}.zip",
        "mime": "application/zip",
        "base64": base64.b64encode(output.getvalue()).decode(),
    }


# ---------- Payment integration status ----------
@base.api.get("/api/payments/status")
async def payments_status(x_agent_token: str | None = Header(default=None)):
    base.require_token(x_agent_token)
    return {
        "provider": "MagnusPay",
        "docs": "https://magnuspay.com.br/docs",
        "live_enabled": False,
        "display_mode": "pix-copy-paste",
        "message": "A interface está preparada para PIX copia e cola, mas cobranças reais não estão habilitadas neste runtime.",
    }


app = base.app
