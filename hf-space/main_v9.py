from __future__ import annotations

import contextvars
import os
import re
import time
from typing import Literal

from fastapi import Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

import main_v8 as v8

v7 = v8.v7
v5 = v8.v5
legacy = v8.legacy
runtime = v8.runtime
app = v8.app

v5.VERSION = "3.0.0"

# Agent Core V3: tool-first orchestration. Common operational requests are handled by
# deterministic tools first; the local LLM is a reasoning/fallback layer rather than a
# requirement for every action. This keeps the browser/CRM path responsive and avoids a
# model cold-start breaking short follow-ups such as "procure mais".

CONTINUE_RE = re.compile(
    r"^\s*(?:procure|pesquise|busque|ache|encontre)?\s*(?:mais|outros?|outras?|continue|continua|de novo|novamente)\s*[.!?]*\s*$",
    re.I,
)
EFFORT = contextvars.ContextVar("007_effort", default="balanced")
MODEL = contextvars.ContextVar("007_model", default="007-team")

AREAS_SP = [
    "Jardim Paulista", "Vila Mariana", "Pinheiros", "Moema", "Tatuapé", "Santana",
    "Lapa", "Perdizes", "Saúde", "Ipiranga", "Brooklin", "Bela Vista",
]


class ChatV3In(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    session_id: str = Field(default="default", min_length=1, max_length=100)
    system: str | None = Field(default=None, max_length=8000)
    effort: Literal["fast", "balanced", "deep", "max"] = "balanced"
    model: str = Field(default="007-team", min_length=1, max_length=80)
    team_mode: bool = True


def _error_text(value) -> str:
    if value is None:
        return "Falha desconhecida"
    if isinstance(value, str):
        return value.strip() or "Falha desconhecida"
    if isinstance(value, list):
        parts = [_error_text(x) for x in value]
        return "; ".join(x for x in parts if x)[:900]
    if isinstance(value, dict):
        for key in ("msg", "message", "detail", "error"):
            if key in value:
                return _error_text(value[key])
        return "; ".join(f"{k}: {_error_text(v)}" for k, v in list(value.items())[:6])[:900]
    return str(value)[:900]


@app.exception_handler(RequestValidationError)
async def _validation_error(_request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content={"error": "Dados inválidos na solicitação", "detail": _error_text(exc.errors())},
    )


def _previous_prospecting_request(session_id: str) -> str:
    try:
        rows = legacy._chat_rows(session_id, 40)
    except Exception:
        return ""
    for item in reversed(rows):
        if str(item.get("role") or "") != "user":
            continue
        text = str(item.get("content") or "").strip()
        if text and (v5._is_prospecting(text) or (v5.MAPS_INTENT.search(text) and v5.SITE_SERVICE.search(text))):
            return text
    return ""


def _lead_count() -> int:
    try:
        with legacy.db() as conn:
            row = conn.execute("SELECT COUNT(*) AS n FROM leads").fetchone()
            return int(row["n"] if row else 0)
    except Exception:
        return 0


def _existing_urls() -> set[str]:
    try:
        with legacy.db() as conn:
            rows = conn.execute("SELECT url FROM leads WHERE url IS NOT NULL AND url<>''").fetchall()
        return {str(r["url"]) for r in rows if r["url"]}
    except Exception:
        return set()


def _continuation_message(session_id: str) -> tuple[str, str]:
    previous = _previous_prospecting_request(session_id)
    if not previous:
        previous = "Procure no Google Maps negócios locais que podem precisar de um site"
    index = _lead_count() % len(AREAS_SP)
    area = AREAS_SP[index]
    expanded = (
        previous.rstrip(" .")
        + f". Continue a pesquisa procurando NOVOS resultados, sem repetir os já salvos no CRM. "
          f"Para variar a busca, priorize agora a região de {area}."
    )
    return expanded, area


def _replace_latest_user_message(session_id: str, original: str) -> None:
    try:
        with legacy.db() as conn:
            row = conn.execute(
                "SELECT id FROM chat_messages WHERE session_id=? AND role='user' ORDER BY created_at DESC LIMIT 1",
                (session_id,),
            ).fetchone()
            if row:
                conn.execute("UPDATE chat_messages SET content=? WHERE id=?", (original, row["id"]))
                conn.commit()
    except Exception:
        pass


_original_raw_map_places = v7._raw_map_places


def _raw_map_places_v3(snapshot: dict, limit: int = 8) -> list[dict]:
    scan_by_effort = {"fast": 8, "balanced": 12, "deep": 16, "max": 20}
    wanted = max(limit, scan_by_effort.get(EFFORT.get(), 12))
    places = _original_raw_map_places(snapshot, wanted)
    existing = _existing_urls()
    fresh = [item for item in places if item.get("url") not in existing]
    # Keep already-known entries only after fresh ones. This prevents repeated searches from
    # getting stuck on the same first cards while still allowing the verifier to inspect them.
    return (fresh + [x for x in places if x.get("url") in existing])[:wanted]


async def _qualify_places_v3(candidates: list[dict], niche: str, limit: int = 6):
    existing = _existing_urls()
    fresh = [c for c in candidates if c.get("url") not in existing]
    # If every visible card is already known, pass through the original set so the response can
    # honestly report zero new prospects instead of crashing or inventing new ones.
    source = fresh if fresh else candidates
    return await v8._qualify_places_v25(source, niche, limit)


v7._raw_map_places = _raw_map_places_v3
v7._qualify_places = _qualify_places_v3


# Keep the existing V2.5 route implementation, but place a context-aware orchestration layer in
# front of it. The underlying Maps qualification remains semantic and tested.
_previous_chat = v7.chat_v24
v5._remove("/api/chat", "POST")


@app.post("/api/chat")
async def chat_v3(body: ChatV3In, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    effort_token = EFFORT.set(body.effort)
    model_token = MODEL.set(body.model)
    started = time.time()
    continued = bool(CONTINUE_RE.match(body.message))
    expanded = body.message
    area = ""
    if continued:
        expanded, area = _continuation_message(body.session_id)

    try:
        forwarded = legacy.ChatIn(message=expanded, session_id=body.session_id, system=body.system)
        result = await _previous_chat(forwarded, x_agent_token)
        if continued:
            _replace_latest_user_message(body.session_id, body.message)
        execution = result.setdefault("execution", {})
        execution.update(
            {
                "orchestrator": "007-core-v3",
                "effort": body.effort,
                "selected_model": body.model,
                "team_mode": body.team_mode,
                "continuation": continued,
                "continuation_area": area,
                "elapsed_ms": int((time.time() - started) * 1000),
            }
        )
        result["ok"] = True
        result["version"] = "3.0.0"
        return result
    except Exception as exc:
        message = _error_text(exc)
        legacy.add_activity("Falha controlada do Agent Core V3", message[:300], "ERROR")
        # Return a stable JSON shape so the dashboard never renders [object Object]. A 200 here is
        # intentional: the chat can display the recoverable failure and offer Retry without losing
        # the conversation or browser state.
        return {
            "ok": False,
            "version": "3.0.0",
            "reply": "A execução foi interrompida antes de concluir. O navegador e a conversa foram preservados; tente novamente.",
            "error": message,
            "actions": [],
            "session_id": body.session_id,
            "execution": {
                "orchestrator": "007-core-v3",
                "effort": body.effort,
                "selected_model": body.model,
                "team_mode": body.team_mode,
                "continuation": continued,
                "elapsed_ms": int((time.time() - started) * 1000),
                "recoverable": True,
            },
        }
    finally:
        EFFORT.reset(effort_token)
        MODEL.reset(model_token)


@app.get("/api/models")
async def models_v3(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    return {
        "active": "007-team",
        "models": [
            {
                "id": "007-team",
                "name": "007 Team",
                "provider": "007",
                "available": True,
                "kind": "orchestrator",
                "note": "Planner + Researcher + Builder + Reviewer usando ferramentas reais e o modelo local quando necessário.",
            },
            {
                "id": "qwen-local",
                "name": "Qwen Local",
                "provider": "Hugging Face",
                "available": True,
                "kind": "local",
                "model": legacy.core.model_name,
                "note": "Modelo local atual do runtime.",
            },
            {
                "id": "openai",
                "name": "ChatGPT / OpenAI",
                "provider": "OpenAI",
                "available": False,
                "kind": "connector",
                "note": "Slot de provedor preparado; requer integração/API antes de executar.",
            },
            {
                "id": "claude",
                "name": "Claude",
                "provider": "Anthropic",
                "available": False,
                "kind": "connector",
                "note": "Slot de provedor preparado; requer integração/API antes de executar.",
            },
            {
                "id": "kimi",
                "name": "Kimi",
                "provider": "Moonshot",
                "available": False,
                "kind": "connector",
                "note": "Slot de provedor preparado; requer integração/API antes de executar.",
            },
            {
                "id": "gemini",
                "name": "Gemini",
                "provider": "Google",
                "available": False,
                "kind": "connector",
                "note": "Slot de provedor preparado; requer integração/API antes de executar.",
            },
        ],
    }


@app.get("/api/team")
async def team_v3(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    return {
        "runtime_model": legacy.core.model_name,
        "members": [
            {"id": "planner", "name": "Core", "role": "Planejamento", "state": "ready"},
            {"id": "researcher", "name": "Scout", "role": "Pesquisa & navegador", "state": "ready"},
            {"id": "builder", "name": "Forge", "role": "Projetos & código", "state": "ready"},
            {"id": "reviewer", "name": "Audit", "role": "Revisão & qualidade", "state": "ready"},
        ],
        "office": {"mode": "live-ui", "collaboration": True},
    }


_previous_health = v5._health_v5


async def _health_v3():
    data = await _previous_health()
    data["version"] = "3.0.0"
    data["agent_engine"] = "007-core-v3"
    caps = list(data.get("capabilities") or [])
    for cap in ("contextual_followups", "recoverable_errors", "effort_levels", "team_office", "model_registry"):
        if cap not in caps:
            caps.append(cap)
    data["capabilities"] = caps
    return data


v5._health_v5 = _health_v3


if __name__ == "__main__":
    import uvicorn

    legacy.init_db()
    try:
        runtime._zerogpu_startup()
    except Exception as exc:
        print(f"zerogpu startup warning: {exc}", flush=True)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("APP_PORT") or 7860))
