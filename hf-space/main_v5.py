from __future__ import annotations

import json
import os
import re
import time
import uuid
from urllib.parse import quote_plus, unquote_plus, urlparse, urlunparse

import uvicorn
from fastapi import Header

import main_v4 as v4

VERSION = "2.2.0"
app = v4.app
legacy = v4.legacy
runtime = v4.runtime

# V5 keeps the existing integrations/build system while making tool execution deterministic.
# For public business prospecting the browser moves first, candidates are validated/saved,
# and the response is built from the verified tool result instead of asking a small model
# to decide whether it should execute the request.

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
SITE_SERVICE = re.compile(r"\b(site|website|landing\s*page|web\s*design|design\s*web)\b", re.I)

NICHE_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(restaurante|restaurantes|pizzaria|pizzarias|lanchonete|lanchonetes)\b", re.I), "restaurantes"),
    (re.compile(r"\b(barbearia|barbearias|barbeiro|barbeiros)\b", re.I), "barbearias"),
    (re.compile(r"\b(sal[aã]o|sal[oõ]es|cabeleireiro|cabeleireiros)\b", re.I), "salões de beleza"),
    (re.compile(r"\b(oficina|oficinas|mec[aâ]nica|mec[aâ]nicas)\b", re.I), "oficinas mecânicas"),
    (re.compile(r"\b(cl[ií]nica|cl[ií]nicas|dentista|dentistas)\b", re.I), "clínicas"),
    (re.compile(r"\b(imobili[aá]ria|imobili[aá]rias|corretor|corretores)\b", re.I), "imobiliárias"),
    (re.compile(r"\b(pet\s*shop|petshop|petshops)\b", re.I), "pet shops"),
    (re.compile(r"\b(academia|academias)\b", re.I), "academias"),
    (re.compile(r"\b(loja|lojas|com[eé]rcio|com[eé]rcios)\b", re.I), "lojas locais"),
]

INFO_TITLE = re.compile(
    r"\b(como\s+|guia\b|passo\s+a\s+passo|tutorial|aprenda|dicas?\b|o\s+que\s+[ée]\b|"
    r"base\s+de\s+dados|lista\s+de\s+empresas|como\s+aparecer|como\s+cadastrar|perfil\s+da\s+empresa)\b",
    re.I,
)
INFO_DOMAINS = {
    "youtube.com", "youtu.be", "wikipedia.org", "godaddy.com", "iblead.com",
    "cities.google", "support.google.com", "developers.google.com", "medium.com",
}
SOCIAL_DOMAINS = {"instagram.com", "facebook.com", "linktr.ee", "linktree.com"}
BUSINESS_SIGNAL = re.compile(
    r"\b(restaurante|pizzaria|lanchonete|barbearia|sal[aã]o|cl[ií]nica|dentista|oficina|"
    r"imobili[aá]ria|pet\s*shop|academia|loja|boutique|mercado|caf[eé]|padaria|hotel|pousada|"
    r"servi[cç]os?|whatsapp|contato|telefone|agendamento|delivery|reservas?)\b",
    re.I,
)

_previous_system = legacy.core.default_system


def _v5_system() -> str:
    return _previous_system() + (
        "\n\nRUNTIME 2.2 — EXECUÇÃO PRIMEIRO: prospecção comercial com informações públicas é uma tarefa normal deste agente. "
        "Quando o operador pedir potenciais clientes para site, bot, SEO, marketing ou outro serviço, use as ferramentas reais antes de responder. "
        "Um resultado do Maps é apenas um potencial prospect: nunca afirme que ele definitivamente precisa do serviço sem evidência. "
        "Priorize negócios reais e perfis comerciais, não tutoriais, artigos, diretórios ou ferramentas de geração de leads. "
        "Ações externas irreversíveis, spam, pagamentos e envio de mensagens continuam exigindo as aprovações existentes."
    )


legacy.core.default_system = _v5_system


def _remove(path: str, method: str | None = None) -> None:
    v4._remove_routes(path, method)


def _is_prospecting(message: str) -> bool:
    return bool(RESEARCH_INTENT.search(message) and (PROSPECT_INTENT.search(message) or SERVICE_INTENT.search(message)))


def _default_location() -> str:
    value = legacy.get_config("default_location", "")
    if not value:
        value = legacy.get_memory_value("default_location", "")
    return str(value or "").strip() or "Brasil"


def _niche(message: str) -> tuple[str, bool]:
    for pattern, label in NICHE_PATTERNS:
        if pattern.search(message):
            return label, True
    # Generic website prospecting needs a concrete Maps category. Restaurants are a broad,
    # contactable first pass; the reply explicitly tells the operator this default was used.
    if SITE_SERVICE.search(message):
        return "restaurantes", False
    return "negócios locais", False


def _maps_query(message: str, location: str) -> tuple[str, str, bool]:
    niche, explicit = _niche(message)
    return f"{niche} em {location}".strip(), niche, explicit


def _canonical_url(url: str) -> str:
    try:
        p = urlparse(url)
        if not p.scheme.startswith("http") or not p.netloc:
            return ""
        # Tracking query/fragment makes the same Maps result look different on every run.
        if "google." in p.netloc and "/maps/place/" in p.path:
            return urlunparse((p.scheme, p.netloc, p.path, "", "", ""))[:1500]
        return urlunparse((p.scheme, p.netloc, p.path, "", p.query, ""))[:1500]
    except Exception:
        return ""


def _map_place_name(url: str, anchor_text: str = "") -> str:
    text = re.sub(r"\s+", " ", str(anchor_text or "")).strip()
    if text and len(text) > 2 and not text.startswith("http"):
        return text[:220]
    try:
        path = unquote_plus(urlparse(url).path)
        match = re.search(r"/maps/place/([^/]+)", path)
        if match:
            return re.sub(r"\s+", " ", match.group(1).replace("+", " ")).strip()[:220]
    except Exception:
        pass
    return "Negócio encontrado no Google Maps"


def _extract_map_places(snapshot: dict, niche: str, limit: int = 6) -> list[dict]:
    out: list[dict] = []
    seen: set[str] = set()
    for item in snapshot.get("links") or []:
        raw = str(item.get("url") or "")
        if "/maps/place/" not in raw and "maps?cid=" not in raw:
            continue
        url = _canonical_url(raw)
        if not url or url in seen:
            continue
        seen.add(url)
        name = _map_place_name(url, str(item.get("text") or ""))
        lead = {
            "id": str(uuid.uuid4()),
            "name": name,
            "url": url,
            "niche": niche,
            "contact": "",
            "score": 78,
            "stage": "Novo",
            "notes": (
                "Prospect comercial público encontrado diretamente no Google Maps. "
                "A necessidade de um site não foi presumida; revisar presença digital/site antes de qualquer abordagem."
            ),
        }
        legacy.core._save_lead(lead)
        out.append(lead)
        if len(out) >= limit:
            break
    return out


def _is_business_web_result(item: dict) -> bool:
    url = _canonical_url(str(item.get("url") or ""))
    if not url:
        return False
    p = urlparse(url)
    domain = p.netloc.lower().removeprefix("www.")
    title = str(item.get("title") or "").strip()
    snippet = str(item.get("snippet") or "").strip()
    text = f"{title} {snippet}"
    if any(domain == bad or domain.endswith("." + bad) for bad in INFO_DOMAINS):
        return False
    if INFO_TITLE.search(text):
        return False
    if domain in SOCIAL_DOMAINS or any(domain.endswith("." + d) for d in SOCIAL_DOMAINS):
        # Keep profiles/pages, not posts/reels/videos.
        path = p.path.strip("/")
        if domain.endswith("instagram.com") and (not path or path.startswith(("p/", "reel/", "reels/", "stories/", "explore/"))):
            return False
        return True
    return bool(BUSINESS_SIGNAL.search(text))


async def _supplement_business_leads(niche: str, location: str, limit: int) -> list[dict]:
    if limit <= 0:
        return []
    queries = [
        f'site:instagram.com "{niche}" "{location}"',
        f'"{niche}" "{location}" whatsapp contato',
    ]
    saved: list[dict] = []
    seen: set[str] = set()
    for query in queries:
        try:
            results = await legacy.core._search_web(query, max(12, limit * 4))
        except Exception:
            results = []
        for item in results:
            if not _is_business_web_result(item):
                continue
            url = _canonical_url(str(item.get("url") or ""))
            if not url or url in seen:
                continue
            seen.add(url)
            title = re.sub(r"\s+", " ", str(item.get("title") or urlparse(url).netloc)).strip()[:220]
            snippet = re.sub(r"\s+", " ", str(item.get("snippet") or "")).strip()
            social = any(d in urlparse(url).netloc.lower() for d in SOCIAL_DOMAINS)
            lead = {
                "id": str(uuid.uuid4()),
                "name": title,
                "url": url,
                "niche": niche,
                "contact": "",
                "score": 82 if social else 72,
                "stage": "Novo",
                "notes": (
                    ("Perfil comercial/social público encontrado; " if social else "Negócio público encontrado; ")
                    + "revisar site e presença digital antes de contato. "
                    + snippet[:1800]
                ),
            }
            legacy.core._save_lead(lead)
            saved.append(lead)
            if len(saved) >= limit:
                return saved
    return saved


def _cleanup_v21_test_noise() -> None:
    # Remove only the exact false positives created by the V2.1 verification run.
    junk = [
        "%youtube.com/watch?v=dMB5rCGFdkU%",
        "%eamidiadigital.com.br/como-aparecer-no-google-maps%",
        "%iblead.com/pt%",
        "%cities.google/%google-business-profile%",
        "%solidzai.com.br/blog/como-aparecer-no-google-maps%",
        "%godaddy.com/resources/br/artigos/como-colocar-minha-empresa-no-google-maps%",
    ]
    try:
        with legacy.db() as conn:
            for pattern in junk:
                conn.execute("DELETE FROM leads WHERE lower(url) LIKE lower(?)", (pattern,))
            conn.commit()
    except Exception:
        pass


async def _open_maps_search(query: str) -> dict:
    target = "https://www.google.com/maps/search/?api=1&query=" + quote_plus(query)
    try:
        return v4._human_gate(await legacy.browser.open(target))
    except Exception:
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


def _executed_research_reply(
    compact: list[dict], used_maps: bool, browser_url: str, *, location: str, niche: str, explicit_niche: bool
) -> str:
    source = "Google Maps + pesquisa pública" if used_maps else "navegador + pesquisa pública"
    lines = [f"Pesquisa executada usando {source}."]
    if not explicit_niche and niche == "restaurantes":
        lines.append(f"Como você não informou um nicho específico, usei restaurantes em {location} como primeira varredura.")
    lines.append(
        "Os resultados abaixo são potenciais prospects públicos; eu não afirmo que precisam de um site sem revisar a presença digital de cada um."
    )
    if compact:
        lines += ["", f"Salvei {len(compact)} negócio(s) no CRM:"]
        for idx, lead in enumerate(compact[:6], 1):
            lines.append(f"{idx}. {lead.get('name','Prospect')} — score {lead.get('score',0)}/100 — {lead.get('url','')}")
        lines += ["", "Próximo passo útil: abrir cada prospect, verificar se já possui site e priorizar quem tem presença digital fraca ou apenas rede social."]
    else:
        lines += ["", "Esta varredura não produziu negócios suficientemente confiáveis para salvar; não gravei tutoriais ou artigos como se fossem clientes."]
    if browser_url:
        lines += ["", f"Navegador atual: {browser_url}"]
    return "\n".join(lines)


_remove("/api/chat", "POST")


@app.post("/api/chat")
async def chat_v5(body: legacy.ChatIn, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    v4._ensure_session(body.session_id)
    _cleanup_v21_test_noise()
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
    location = _default_location()
    niche = ""
    explicit_niche = True

    if prospecting:
        query, niche, explicit_niche = _maps_query(body.message, location)
        try:
            # Move the actual browser before any slower discovery work. The dashboard polls this state.
            snap = await (_open_maps_search(query) if requested_maps else v4._browser_search(query))
            actions.append(_browser_action(snap))
            contexts.append(_browser_context(snap, requested_maps=requested_maps))
            legacy.add_activity("Pesquisa visual pelo chat", snap.get("url", ""), "OK")
        except Exception as exc:
            contexts.append({"tool": "browser", "requested_maps": requested_maps, "error": str(exc)[:500]})
            legacy.add_activity("Falha na pesquisa visual", str(exc)[:300], "ERROR")

        # Prefer actual Google Maps place links. They represent real businesses, unlike generic
        # web-search tutorials that caused the old false-positive CRM entries.
        if requested_maps and snap:
            compact.extend(_extract_map_places(snap, niche, 6))

        # If Maps exposes too few place anchors, supplement only with strongly business-like
        # public results (social business profiles / local-business signals).
        if len(compact) < 6:
            supplement = await _supplement_business_leads(niche, location, 6 - len(compact))
            existing = {x.get("url") for x in compact}
            compact.extend(x for x in supplement if x.get("url") not in existing)

        compact = [
            {"id": x["id"], "name": x["name"], "url": x["url"], "score": x["score"]}
            for x in compact[:6]
        ]
        actions.append({"type": "lead_discovery", "count": len(compact)})
        contexts.append({"tool": "lead_discovery", "count": len(compact), "saved_to_crm": bool(compact), "leads": compact})
        legacy.add_activity("Prospects validados pelo chat", f"{len(compact)} salvos", "OK")

        # Do not wait for the 3B model for a factual tool-result summary. This keeps the request
        # comfortably below the Vercel function timeout and eliminates hallucinated refusals.
        reply = _executed_research_reply(
            compact,
            requested_maps,
            (snap or {}).get("url", ""),
            location=location,
            niche=niche,
            explicit_niche=explicit_niche,
        )
    else:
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
            contexts.append({"tool": "project_builder", "status": "ready_to_build", "kind": req["kind"], "name": req["name"]})

        reply = await legacy.core.chat(
            body.message,
            body.system,
            history=previous,
            tool_context=json.dumps(contexts, ensure_ascii=False) if contexts else None,
        )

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
            "browser_url": (snap or {}).get("url", ""),
            "leads_saved": len(compact),
            "location": location if prospecting else "",
            "niche": niche if prospecting else "",
        },
    }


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
            "multi_chat", "persistent_memory", "live_browser_preview", "google_maps_visual_research",
            "validated_public_business_prospecting", "lead_discovery", "crm", "browser_navigation",
            "approved_form_actions", "human_verification_handoff", "email_app_password",
            "project_builder", "project_zip_delivery", "pwa_dashboard",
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
