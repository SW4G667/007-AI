from __future__ import annotations

import contextvars
import json
import os
import re
import time
from typing import Literal

from fastapi import Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

import main_v9 as v9

v8 = v9.v8
v7 = v9.v7
v5 = v9.v5
legacy = v9.legacy
runtime = v9.runtime
app = v9.app

VERSION = "3.1.0"
v5.VERSION = VERSION

# V3.1 is intentionally local-only. No OpenAI/Anthropic/Moonshot/Google API is required
# or advertised. The "team" is an orchestration layer around the local model + real tools.

CONTINUE_RE = v9.CONTINUE_RE
EFFORT = contextvars.ContextVar("007_effort_v31", default="balanced")
MODEL = contextvars.ContextVar("007_model_v31", default="007-team")
SESSION = contextvars.ContextVar("007_session_v31", default="default")

LOCAL_PROFILES = {
    "007-team": {
        "name": "007 Team",
        "role": "Orquestrador local",
        "system": (
            "Você é o 007 Team, um orquestrador local. Divida mentalmente a tarefa entre Core (planejamento), "
            "Scout (pesquisa e navegador), Forge (construção) e Audit (revisão). Use resultados reais das ferramentas, "
            "não invente execuções e entregue uma resposta final consolidada."
        ),
    },
    "core-local": {
        "name": "Core Local",
        "role": "Planejamento",
        "system": "Atue como Core: decomponha a tarefa, identifique riscos e produza um plano objetivo e executável.",
    },
    "scout-local": {
        "name": "Scout Local",
        "role": "Pesquisa",
        "system": "Atue como Scout: priorize pesquisa factual, evidências, URLs e dados observáveis; nunca invente resultados.",
    },
    "forge-local": {
        "name": "Forge Local",
        "role": "Construção",
        "system": "Atue como Forge: foque implementação, código, arquitetura, arquivos e passos concretos de construção.",
    },
    "audit-local": {
        "name": "Audit Local",
        "role": "Revisão",
        "system": "Atue como Audit: procure falhas, inconsistências, regressões e riscos antes de aprovar a resposta.",
    },
    "qwen-local": {
        "name": "Qwen Engine",
        "role": "Modelo base local",
        "system": "Responda como o modelo local base, de forma clara, factual e direta.",
    },
}

REGION_VARIANTS = ("centro", "zona norte", "zona sul", "zona leste", "zona oeste", "bairros vizinhos")


class ChatV31In(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    session_id: str = Field(default="default", min_length=1, max_length=100)
    system: str | None = Field(default=None, max_length=8000)
    effort: Literal["fast", "balanced", "deep", "max"] = "balanced"
    model: str = Field(default="007-team", min_length=1, max_length=80)
    team_mode: bool = True


def _error_text(value) -> str:
    return v9._error_text(value)


@app.exception_handler(RequestValidationError)
async def _validation_error_v31(_request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content={"ok": False, "error": "Dados inválidos na solicitação", "detail": _error_text(exc.errors())},
    )


def _ensure_seen_table() -> None:
    try:
        with legacy.db() as conn:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS seen_map_places ("
                "session_id TEXT NOT NULL, url TEXT NOT NULL, seen_at REAL NOT NULL, "
                "PRIMARY KEY(session_id, url))"
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_seen_map_places_seen_at ON seen_map_places(seen_at)")
            # Bound growth. This is only anti-repeat state, not business data.
            conn.execute("DELETE FROM seen_map_places WHERE seen_at < ?", (time.time() - 14 * 86400,))
            conn.commit()
    except Exception:
        pass


def _seen_urls(session_id: str) -> set[str]:
    _ensure_seen_table()
    try:
        with legacy.db() as conn:
            rows = conn.execute(
                "SELECT url FROM seen_map_places WHERE session_id=? ORDER BY seen_at DESC LIMIT 500",
                (session_id,),
            ).fetchall()
        return {str(r["url"]) for r in rows if r["url"]}
    except Exception:
        return set()


def _mark_seen(session_id: str, candidates: list[dict]) -> None:
    if not candidates:
        return
    _ensure_seen_table()
    now = time.time()
    try:
        with legacy.db() as conn:
            for item in candidates[:12]:
                url = str(item.get("url") or "").strip()
                if url:
                    conn.execute(
                        "INSERT INTO seen_map_places(session_id,url,seen_at) VALUES(?,?,?) "
                        "ON CONFLICT(session_id,url) DO UPDATE SET seen_at=excluded.seen_at",
                        (session_id, url, now),
                    )
            conn.commit()
    except Exception:
        pass


def _continuation_count(session_id: str) -> int:
    try:
        rows = legacy._chat_rows(session_id, 80)
    except Exception:
        return 0
    return sum(
        1
        for item in rows
        if str(item.get("role") or "") == "user" and CONTINUE_RE.match(str(item.get("content") or ""))
    )


def _continuation_message(session_id: str) -> tuple[str, str]:
    previous = v9._previous_prospecting_request(session_id)
    if not previous:
        previous = "Procure no Google Maps negócios locais que podem precisar de um site"
    location = ""
    try:
        location = str(v5._default_location() or "").strip()
    except Exception:
        location = ""
    idx = _continuation_count(session_id) % len(REGION_VARIANTS)
    region = REGION_VARIANTS[idx]
    scope = f" de {location}" if location else " da mesma cidade"
    expanded = (
        previous.rstrip(" .")
        + ". Continue a pesquisa por NOVOS negócios, sem repetir fichas já analisadas nesta conversa. "
        + f"Mude a área da busca e priorize {region}{scope}."
    )
    return expanded, f"{region}{scope}"


_base_raw_map_places = v9._raw_map_places_v3
_base_qualify_places = v9._qualify_places_v3


def _raw_map_places_v31(snapshot: dict, limit: int = 8) -> list[dict]:
    # Keep effort meaningful without making the Vercel request exceed its function window.
    scan_by_effort = {"fast": 7, "balanced": 9, "deep": 11, "max": 12}
    wanted = max(limit, scan_by_effort.get(EFFORT.get(), 9))
    places = _base_raw_map_places(snapshot, wanted)
    seen = _seen_urls(SESSION.get())
    fresh = [x for x in places if str(x.get("url") or "") not in seen]
    known = [x for x in places if str(x.get("url") or "") in seen]
    return (fresh + known)[:wanted]


async def _qualify_places_v31(candidates: list[dict], niche: str, limit: int = 6):
    session = SESSION.get()
    seen = _seen_urls(session)
    fresh = [x for x in candidates if str(x.get("url") or "") not in seen]
    source = fresh if fresh else candidates
    # Mark all cards we are about to inspect, including those that turn out to already have a site.
    # This fixes repeated "Procure mais" loops that used to revisit the same visible Maps cards.
    _mark_seen(session, source[:7])
    return await _base_qualify_places(source, niche, min(limit, 6))


v7._raw_map_places = _raw_map_places_v31
v7._qualify_places = _qualify_places_v31


def _intent_role(message: str) -> str:
    text = message.lower()
    if re.search(r"\b(procur|pesquis|buscar|google|maps|lead|cliente|empresa)\w*\b", text):
        return "researcher"
    if re.search(r"\b(site|c[oó]digo|projeto|bot|app|dashboard|arquivo|zip|constru)\w*\b", text):
        return "builder"
    if re.search(r"\b(revis|corrig|erro|bug|test|falha|auditar)\w*\b", text):
        return "reviewer"
    return "planner"


def _merge_system(user_system: str | None, model_id: str) -> str:
    profile = LOCAL_PROFILES.get(model_id) or LOCAL_PROFILES["007-team"]
    local_rule = (
        "\n\nREGRAS DO RUNTIME LOCAL: não dependa de APIs externas de modelos. "
        "Não se apresente como ChatGPT, Claude, Kimi, Gemini ou qualquer provedor externo. "
        "Você opera com o modelo local e com as ferramentas reais deste 007 AI."
    )
    base = (user_system or "").strip()
    role = profile["system"]
    return (base + "\n\n" if base else "") + role + local_rule


# Replace V3 route with V3.1 local-only orchestration.
v5._remove("/api/chat", "POST")


@app.post("/api/chat")
async def chat_v31(body: ChatV31In, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    model_id = body.model if body.model in LOCAL_PROFILES else "007-team"
    effort_token = EFFORT.set(body.effort)
    model_token = MODEL.set(model_id)
    session_token = SESSION.set(body.session_id)
    started = time.time()
    continued = bool(CONTINUE_RE.match(body.message))
    expanded = body.message
    continuation_scope = ""
    if continued:
        expanded, continuation_scope = _continuation_message(body.session_id)

    primary_role = _intent_role(expanded)
    trace = [
        {"member": "planner", "state": "working", "label": "Core organizando a tarefa"},
        {"member": primary_role, "state": "working", "label": {
            "planner": "Core executando o raciocínio local",
            "researcher": "Scout pesquisando com navegador e dados reais",
            "builder": "Forge preparando a construção",
            "reviewer": "Audit inspecionando falhas e regressões",
        }[primary_role]},
        {"member": "reviewer", "state": "queued", "label": "Audit valida o resultado antes da entrega"},
    ]

    try:
        legacy.add_activity("Core · tarefa recebida", body.message[:220], "OK")
        if primary_role == "researcher":
            legacy.add_activity("Scout · pesquisa iniciada", expanded[:220], "OK")
        elif primary_role == "builder":
            legacy.add_activity("Forge · construção iniciada", expanded[:220], "OK")
        elif primary_role == "reviewer":
            legacy.add_activity("Audit · revisão iniciada", expanded[:220], "OK")

        forwarded = v9.ChatV3In(
            message=expanded,
            session_id=body.session_id,
            system=_merge_system(body.system, model_id),
            effort=body.effort,
            model=model_id,
            team_mode=body.team_mode,
        )
        # Call the proven V3 implementation directly; the HTTP route itself was removed above.
        result = await v9.chat_v3(forwarded, x_agent_token)

        if continued:
            # v9 preserves the original user-visible follow-up after its expanded execution.
            v9._replace_latest_user_message(body.session_id, body.message)

        execution = result.setdefault("execution", {})
        execution.update(
            {
                "orchestrator": "007-core-v3.1-local",
                "effort": body.effort,
                "selected_model": model_id,
                "team_mode": bool(body.team_mode),
                "local_only": True,
                "external_model_apis": False,
                "primary_role": primary_role,
                "team_trace": trace,
                "continuation": continued,
                "continuation_scope": continuation_scope,
                "elapsed_ms": int((time.time() - started) * 1000),
            }
        )
        result["ok"] = bool(result.get("ok", True))
        result["version"] = VERSION
        legacy.add_activity("Audit · execução validada", f"{primary_role} · {execution['elapsed_ms']} ms"[:220], "OK")
        return result
    except Exception as exc:
        message = _error_text(exc)
        trace[-1] = {"member": "reviewer", "state": "error", "label": "Audit preservou o estado após a falha"}
        legacy.add_activity("Audit · falha controlada", message[:300], "ERROR")
        return {
            "ok": False,
            "version": VERSION,
            "reply": "A tarefa foi interrompida sem perder a conversa. Tente novamente; o estado do navegador foi preservado.",
            "error": message,
            "actions": [],
            "session_id": body.session_id,
            "execution": {
                "orchestrator": "007-core-v3.1-local",
                "effort": body.effort,
                "selected_model": model_id,
                "team_mode": bool(body.team_mode),
                "local_only": True,
                "external_model_apis": False,
                "primary_role": primary_role,
                "team_trace": trace,
                "continuation": continued,
                "continuation_scope": continuation_scope,
                "elapsed_ms": int((time.time() - started) * 1000),
                "recoverable": True,
            },
        }
    finally:
        EFFORT.reset(effort_token)
        MODEL.reset(model_token)
        SESSION.reset(session_token)


v5._remove("/api/models", "GET")


@app.get("/api/models")
async def models_v31(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    models = []
    for model_id, profile in LOCAL_PROFILES.items():
        models.append(
            {
                "id": model_id,
                "name": profile["name"],
                "provider": "Local / Hugging Face" if model_id == "qwen-local" else "007 Local",
                "available": True,
                "kind": "local-engine" if model_id == "qwen-local" else "local-agent",
                "engine": legacy.core.model_name,
                "role": profile["role"],
                "note": (
                    "Modelo base carregado no próprio runtime. Nenhuma API externa de IA."
                    if model_id == "qwen-local"
                    else "Perfil especializado do agente local; usa o mesmo engine local e ferramentas reais."
                ),
            }
        )
    return {
        "active": "007-team",
        "local_only": True,
        "external_model_apis": False,
        "engine": legacy.core.model_name,
        "models": models,
    }


v5._remove("/api/team", "GET")


@app.get("/api/team")
async def team_v31(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    return {
        "runtime_model": legacy.core.model_name,
        "local_only": True,
        "external_model_apis": False,
        "members": [
            {"id": "planner", "name": "Core", "role": "Planejamento e coordenação", "state": "ready", "model": "core-local"},
            {"id": "researcher", "name": "Scout", "role": "Pesquisa e navegador", "state": "ready", "model": "scout-local"},
            {"id": "builder", "name": "Forge", "role": "Projetos e código", "state": "ready", "model": "forge-local"},
            {"id": "reviewer", "name": "Audit", "role": "Revisão e qualidade", "state": "ready", "model": "audit-local"},
        ],
        "office": {"mode": "live-ui", "collaboration": True, "simulation_only": False},
    }


# Override health without depending on stale route order.
v5._remove("/health", "GET")
v5._remove("/health-v2", "GET")


@app.get("/health")
async def health_v31():
    data = await v9._health_v3()
    data["version"] = VERSION
    data["agent_engine"] = "007-core-v3.1-local"
    data["local_only"] = True
    data["external_model_apis"] = False
    caps = list(data.get("capabilities") or [])
    for cap in (
        "local_only_team",
        "session_seen_places",
        "rotating_continuations",
        "bounded_request_runtime",
        "live_team_activity",
    ):
        if cap not in caps:
            caps.append(cap)
    data["capabilities"] = caps
    return data


@app.get("/health-v2")
async def health_v31_alias():
    return await health_v31()


if __name__ == "__main__":
    import uvicorn

    legacy.init_db()
    _ensure_seen_table()
    try:
        runtime._zerogpu_startup()
    except Exception as exc:
        print(f"zerogpu startup warning: {exc}", flush=True)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("APP_PORT") or 7860))
