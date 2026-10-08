from __future__ import annotations

import json
import time
import uuid

import gradio as gr
import spaces
from fastapi import Header
from pydantic import BaseModel, Field
from starlette.routing import Mount

import main_v2 as base


VERSION = "1.1.0"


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


# app.py ainda cria um mount Gradio legado quando é importado por main_v2.
# O dashboard real está no Vercel, então mantemos somente as rotas HTTP do agente.
legacy_routes = [
    route for route in base.base.api.router.routes if not isinstance(route, Mount)
]

# Gradio Server é um FastAPI completo e, diferente de iniciar uvicorn manualmente,
# usa o launcher que o SDK Gradio/ZeroGPU espera dentro do Hugging Face Spaces.
app = gr.Server(
    title="007 AI Agent Runtime",
    version=VERSION,
    lifespan=base.base.lifespan,
)

# Evita duplicar as rotas internas de documentação que o Server já registra.
_reserved = {"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"}
for route in legacy_routes:
    if getattr(route, "path", None) in _reserved:
        continue
    app.router.routes.append(route)


@app.get("/")
async def root_status():
    return {
        "ok": True,
        "service": "007 AI Agent Runtime",
        "version": VERSION,
        "dashboard": "https://v0-aa-delta-puce.vercel.app",
    }


@spaces.GPU(duration=10)
def gpu_diagnostic() -> dict:
    """Diagnóstico curto para registrar corretamente o Space no ZeroGPU."""
    import torch

    return {
        "cuda_available": bool(torch.cuda.is_available()),
        "device": str(torch.cuda.get_device_name(0)) if torch.cuda.is_available() else "cpu",
    }


# Registrar o diagnóstico na API do Gradio também garante que o launcher ZeroGPU
# veja uma função GPU válida, sem exigir GPU para health/CRM/browser.
app.api(name="gpu-diagnostic")(gpu_diagnostic)


if __name__ == "__main__":
    # Não use uvicorn.run() aqui: o SDK Gradio/ZeroGPU pode reexecutar o entrypoint
    # e criar um segundo listener. Server.launch() é o entrypoint suportado.
    app.launch(
        server_name="0.0.0.0",
        server_port=7860,
        show_error=True,
        quiet=False,
    )
