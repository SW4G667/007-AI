from __future__ import annotations

import json
import os
import time
import uuid

import uvicorn
from fastapi import Header
from pydantic import BaseModel, Field
from starlette.routing import Mount

import main_v2 as base


VERSION = "1.0.1"


class FastProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    kind: str = Field(default="site", pattern="^(site|bot|system)$")
    prompt: str = Field(min_length=3, max_length=12000)


@base.base.api.get("/health-v2")
async def health_v2():
    return {
        "ok": True,
        "version": VERSION,
        "model": base.base.core.model_name,
        "model_loaded": base.base.core.model_loaded,
        "browser_ready": base.base.browser.ready,
        "browser_mode": base.base.browser.mode,
        "control_token_configured": bool(base.base.CONTROL_TOKEN),
        "capabilities": [
            "persistent_chat",
            "agentic_research",
            "lead_discovery",
            "crm",
            "interactive_browser_preview",
            "email_app_password",
            "project_builder",
            "project_zip_delivery",
            "pwa_dashboard",
        ],
    }


@base.base.api.get("/api/integrations/status-v2")
async def integrations_v2(x_agent_token: str | None = Header(default=None)):
    base.base.require_token(x_agent_token)
    email_cfg = base._load_secret("email")
    return {
        "email": {
            "connected": bool(email_cfg),
            "mode": "SMTP/IMAP com senha de aplicativo",
            "provider": (email_cfg or {}).get("email", "Gmail/SMTP"),
        },
        "browser": {
            "connected": True,
            "mode": base.base.browser.mode,
            "provider": "Chromium/Playwright",
        },
        "discord": {
            "connected": False,
            "mode": "conector preparado",
            "provider": "Discord",
        },
        "telegram": {
            "connected": False,
            "mode": "conector preparado",
            "provider": "Telegram",
        },
        "magnuspay": {
            "connected": False,
            "mode": "produção desativada",
            "provider": "MagnusPay",
        },
    }


@base.base.api.post("/api/projects/fast")
async def create_project_fast(body: FastProjectIn, x_agent_token: str | None = Header(default=None)):
    base.base.require_token(x_agent_token)
    project_id = str(uuid.uuid4())
    files = base._base_files(body.kind, body.name, body.prompt)
    files["PROJECT_PLAN.md"] = (
        f"# Plano técnico — {body.name}\n\n"
        f"Tipo: {body.kind}\n\n"
        f"## Briefing\n{body.prompt}\n\n"
        "## Entrega inicial\n"
        "- Estrutura funcional pronta para edição.\n"
        "- Segredos ficam fora do código e devem entrar por variáveis de ambiente.\n"
        "- Validar responsividade, acessibilidade e fluxo principal antes da publicação.\n"
        "- O agente pode continuar refinando o projeto em novas tarefas sem bloquear o download inicial.\n"
    )
    ts = time.time()
    with base.base.db() as conn:
        conn.execute(
            "INSERT INTO projects(id,name,kind,prompt,status,files,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (
                project_id,
                body.name,
                body.kind,
                body.prompt,
                "ready",
                json.dumps(files, ensure_ascii=False),
                ts,
                ts,
            ),
        )
        conn.commit()
    base.base.add_activity("Projeto pronto", body.name, "OK")
    return {
        "id": project_id,
        "name": body.name,
        "kind": body.kind,
        "status": "ready",
        "file_count": len(files),
    }


# O runtime legado montava Gradio em '/'. Como o dashboard está no Vercel,
# removemos apenas mounts de UI e mantemos todas as rotas FastAPI diretamente.
base.base.api.router.routes[:] = [
    route for route in base.base.api.router.routes if not isinstance(route, Mount)
]
app = base.base.api


if __name__ == "__main__":
    base.base.init_db()
    # Em Gradio/ZeroGPU, a variável PORT pode apontar para a porta do proxy
    # interno do Space. O app público deve escutar na porta 7860.
    # APP_PORT continua disponível como override explícito para testes.
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("APP_PORT", "7860")))
