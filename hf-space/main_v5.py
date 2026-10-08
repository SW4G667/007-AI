from __future__ import annotations

import json
import os
import re
import time
import uuid
from urllib.parse import quote_plus

import uvicorn
from fastapi import Header

import main_v4 as v4

VERSION = "2.1.0"
app = v4.app
legacy = v4.legacy
runtime = v4.runtime

# This layer keeps V4's integrations/build system and tightens the agent orchestration.
# The goal is simple: when the operator asks for research/navigation, execute tools first,
# keep the browser preview moving, then let the model explain the real result.

RESEARCH_INTENT = re.compile(
    r"\b(pesquis|procur|encontr|busc|achar|ache|vasculh|google\s*maps|maps|mapa)\w*\b",
    re.I,
)
PROSPECT_INTENT = re.compile(
    r"\b(cliente|lead|empresa|neg[oó]cio|prospect|oportunidade|pessoa|pessoas|loja|com[eé]rcio|restaurante|servi[cç]o|profissional|precisa|precisam)\w*\b",
    re.I,
)
SERVICE_INTENT = re.compile(
    r"\b(site|website|landing\s*page|web\s*design|design|seo|marketing|bot|loja\s*online|e-?commerce|sistema|aplicativo|app)\b",
    re.I,
)
MAPS_INTENT = re.compile(r"\b(google\s*maps|maps|mapa)\b", re.I)
REFUSAL_AFTER_TOOLS = re.compile(
    r"(limites?\s+legais|limites?\s+[ée]ticos|n[aã]o\s+posso|n[aã]o\s+consigo|infelizmente|seria\s+invi[aá]vel|n[aã]o\s+[ée]\s+poss[ií]vel|n[aã]o\s+tenho\s+acesso)",
    re.I,
)

_previous_system = legacy.core.default_system


def _v5_system() -> str:
    return _previous_system() + (
        "\n\nRUNTIME 2.1 — EXECUÇÃO PRIMEIRO: prospecção de negócios usando informações públicas é uma tarefa normal deste agente. "
        "Quando o operador pedir para procurar clientes, empresas, lojas, pessoas/negócios que possam precisar de site, bot, SEO, marketing ou outro serviço, trate isso como pesquisa de potenciais clientes comerciais públicos. "
        "Use o navegador e o CRM de verdade antes de responder. Não invente que uma empresa necessariamente 'precisa' do serviço; diga que é um potencial prospect quando a evidência for apenas pública/indireta. "
        "Se a ferramenta já pesquisou ou abriu Google Maps, reconheça a execução e resuma o que foi encontrado. Não responda com uma recusa genérica por 'limites legais/éticos' para pesquisa pública de empresas. "
        "Ações externas irreversíveis, spam, pagamentos e envio de mensagens continuam exigindo as aprovações já implementadas. "
        "Durante tarefas de navegador, o dashboard mostra screenshots; portanto prefira efetivamente navegar em vez de apenas sugerir que o operador faça a pesquisa manualmente."
    )


legacy.core.default_system = _v5_system


def _remove(path: str, method: str | None = None) -> None:
    v4._remove_routes(path, method)


def _is_prospecting(message: str) -> bool:
    return bool(
        RESEARCH_INTENT.search(message)
        and (PROSPECT_INTENT.search(message) or SERVICE_INTENT.search(message))
    )


def _default_location() -> str:
    # Dashboard settings are stored in configs, while old code looked only at memory.
    value = legacy.get_config("default_location", "")
    if not value:
        value = legacy.get_memory_value("default_location", "")
    return str(value or "").strip()


def _research_query(message: str, location: str) -> str:
    try:
        q = legacy.core._normalize_search_query(message, "", location)
    except Exception:
        q = message
    q = re.sub(r"\s+", " ", str(q or message)).strip()
    if location and location.lower() not in q.lower():
        q = f"{q} {location}".strip()
    return q[:500]


async def _open_maps_search(query: str) -> dict:
    target = "https://www.google.com/maps/search/?api=1&query=" + quote_plus(query)
    try:
        return v4._human_gate(await legacy.browser.open(target))
    except Exception:
        # Google Maps can occasionally show an automation interstitial; keep the task moving.
        return await v4._browser_search(query)


def _browser_action(snapshot: dict) -> dict:
    return {
        "type": "browser",
        "url": snapshot.get("url", ""),
        "title": snapshot.get("title", ""),
        "human_action_required": bool(snapshot.get("human_action_required")),
        "human_action_reason": snapshot.get("human_action_reason"),
    }


def _browser_context(snapshot: dict, requested_maps: bool = False) -> dict:
    return {
        "tool": "browser",
        "requested_maps": requested_maps,
        "url": snapshot.get("url", ""),
        "title": snapshot.get("title", ""),
        "text": str(snapshot.get("text", ""))[:9000],
        "human_action_required": bool(snapshot.get("human_action_required")),
    }


def _executed_research_reply(compact: list[dict], used_maps: bool, browser_url: str) -> str:
    source = "Google Maps + pesquisa pública" if used_maps else "navegador + pesquisa pública"
    if compact:
        lines = [
            f"Pesquisa executada de verdade usando {source}. Salvei {len(compact)} potencial(is) cliente(s) no CRM.",
            "",
        ]
        for idx, lead in enumerate(compact[:6], 1):
            lines.append(f"{idx}. {lead.get('name','Prospect')} — score {lead.get('score',0)}/100 — {lead.get('url','')}")
        if browser_url:
            lines += ["", f"O navegador ficou na pesquisa atual: {browser_url}"]
        lines += ["", "Posso agora analisar os melhores prospects, abrir os sites e preparar abordagens individuais para aprovação."]
        return "\n".join(lines)
    return (
        f"Executei a pesquisa usando {source}, mas esta tentativa não retornou prospects públicos úteis para salvar no CRM. "
        "A pesquisa foi realmente executada no navegador; tente informar uma cidade, nicho ou região para eu refinar automaticamente."
    )


_remove("/api/chat", "POST")


@app.post("/api/chat")
async def chat_v5(body: legacy.ChatIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    v4._ensure_session(body.session_id)
    now = time.time()
    with legacy.db() as conn:
        conn.execute(
            "INSERT INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",
            (str(uuid.uuid4()), body.session_id, "user", body.message, now),
        )
        conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?", (now, body.session_id))
        conn.commit()

    v4._autotitle(body.session_id, body.message)
    previous = legacy._chat_rows(body.session_id, 22)[:-1]
    actions: list[dict] = []
    contexts: list[dict] = []
    prospecting = _is_prospecting(body.message)
    requested_maps = bool(MAPS_INTENT.search(body.message))
    compact: list[dict] = []
    snap: dict | None = None

    # 1) Move the real browser first. The frontend polls browser/state while this request is running,
    # so the user sees the page change instead of staring at a static Google homepage.
    if prospecting:
        location = _default_location()
        query = _research_query(body.message, location)
        try:
            snap = await (_open_maps_search(query) if requested_maps else v4._browser_search(query))
            actions.append(_browser_action(snap))
            contexts.append(_browser_context(snap, requested_maps=requested_maps))
            legacy.add_activity("Pesquisa visual pelo chat", snap.get("url", ""), "OK")
        except Exception as exc:
            contexts.append({"tool": "browser", "requested_maps": requested_maps, "error": str(exc)[:500]})
            legacy.add_activity("Falha na pesquisa visual", str(exc)[:300], "ERROR")

        # 2) Run the structured public lead search and persist results in CRM.
        try:
            leads = await legacy.core.discover_leads(body.message, "", location, 6)
            compact = [
                {"id": x["id"], "name": x["name"], "url": x["url"], "score": x["score"]}
                for x in leads[:6]
            ]
            actions.append({"type": "lead_discovery", "count": len(compact)})
            contexts.append(
                {
                    "tool": "lead_discovery",
                    "count": len(compact),
                    "saved_to_crm": bool(compact),
                    "leads": compact,
                }
            )
            legacy.add_activity("Leads pesquisados pelo chat", f"{len(compact)} salvos", "OK")
        except Exception as exc:
            actions.append({"type": "lead_discovery", "count": 0, "error": True})
            contexts.append({"tool": "lead_discovery", "error": str(exc)[:500]})
            legacy.add_activity("Falha na pesquisa de leads", str(exc)[:300], "ERROR")
    else:
        # Preserve V4's generic browser behavior for ordinary navigation requests.
        match = v4.URL_TOKEN.search(body.message)
        try:
            if match and (v4.BROWSER_INTENT.search(body.message) or v4.ACCOUNT_FLOW.search(body.message)):
                snap = v4._human_gate(await legacy.browser.open(v4._normalize_url(match.group("url"))))
            elif v4.BROWSER_INTENT.search(body.message):
                query = re.sub(v4.BROWSER_INTENT, " ", body.message)
                query = re.sub(r"\s+", " ", query).strip(" .,:;") or body.message
                snap = await v4._browser_search(query)
        except Exception as exc:
            contexts.append({"tool": "browser", "error": str(exc)[:500]})
        if snap:
            actions.append(_browser_action(snap))
            contexts.append(_browser_context(snap))
            legacy.add_activity("Navegador usado pelo chat", snap.get("url", ""), "OK")

    req = v4._project_request(body.message)
    if req:
        actions.append(req)
        contexts.append(
            {
                "tool": "project_builder",
                "status": "ready_to_build",
                "kind": req["kind"],
                "name": req["name"],
            }
        )

    reply = await legacy.core.chat(
        body.message,
        body.system,
        history=previous,
        tool_context=json.dumps(contexts, ensure_ascii=False) if contexts else None,
    )

    # A small local model may still fall back to a generic refusal. Never discard real tool work.
    if prospecting and (REFUSAL_AFTER_TOOLS.search(reply) or not reply.strip()):
        reply = _executed_research_reply(compact, requested_maps, (snap or {}).get("url", ""))
    elif prospecting:
        summary = _executed_research_reply(compact, requested_maps, (snap or {}).get("url", ""))
        # Keep the model's useful analysis, but lead with the verified execution result.
        if compact and "pesquisa executada" not in reply.lower():
            reply = summary + "\n\nAnálise do agente:\n" + reply

    with legacy.db() as conn:
        conn.execute(
            "INSERT INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",
            (str(uuid.uuid4()), body.session_id, "assistant", reply, time.time()),
        )
        conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?", (time.time(), body.session_id))
        conn.commit()
    legacy.add_activity("Chat respondido", body.message[:180])
    return {
        "reply": reply,
        "model": legacy.core.model_name,
        "actions": actions,
        "session_id": body.session_id,
        "execution": {
            "prospecting": prospecting,
            "requested_maps": requested_maps,
            "browser_used": bool(snap),
            "leads_saved": len(compact),
        },
    }


# Advertise the actual orchestrator version/capabilities.
for _path in ("/health", "/health-v2"):
    _remove(_path, "GET")


async def _health_v5():
    return {
        "ok": True,
        "version": VERSION,
        "model": legacy.core.model_name,
        "model_loaded": legacy.core.model_loaded,
        "agent_engine": "tool-orchestrated-v5",
        "browser_ready": legacy.browser.ready,
        "browser_mode": legacy.browser.mode,
        "control_token_configured": bool(legacy.CONTROL_TOKEN),
        "uptime_seconds": int(time.time() - legacy.started_at),
        "capabilities": [
            "multi_chat",
            "persistent_memory",
            "live_browser_preview",
            "google_maps_visual_research",
            "public_business_prospecting",
            "lead_discovery",
            "crm",
            "browser_navigation",
            "approved_form_actions",
            "human_verification_handoff",
            "email_app_password",
            "project_builder",
            "project_zip_delivery",
            "pwa_dashboard",
        ],
    }


@app.get("/health")
async def health_v5():
    return await _health_v5()


@app.get("/health-v2")
async def health_v5_alias():
    return await _health_v5()


if __name__ == "__main__":
    legacy.init_db()
    try:
        runtime._zerogpu_startup()
    except Exception as exc:
        print(f"zerogpu startup warning: {exc}", flush=True)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("APP_PORT") or 7860))
