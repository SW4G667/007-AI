from __future__ import annotations

import asyncio
import re
from urllib.parse import quote_plus, urlparse

import main_v5 as v5

v5.VERSION = "2.3.0"
app = v5.app
legacy = v5.legacy
runtime = v5.runtime

# V2.3 tightens the quality of the V2.2 tool-first orchestrator without duplicating it.
# chat_v5 resolves these functions through the main_v5 module at request time, so the
# overrides below are used by the existing /api/chat route.


def _default_location_v23() -> str:
    configured = str(legacy.get_config("default_location", "") or "").strip()
    if not configured:
        configured = str(legacy.get_memory_value("default_location", "") or "").strip()
    # A country-wide Maps query is too vague and tended to return directory/social aggregators.
    # Use a concrete commercial market only when the operator did not configure any location.
    return configured or "São Paulo, SP, Brasil"


async def _open_maps_search_v23(query: str) -> dict:
    target = "https://www.google.com/maps/search/?api=1&query=" + quote_plus(query)
    try:
        await legacy.browser.open(target)
        # Maps renders its place cards after DOMContentLoaded. Give the dynamic feed a moment
        # and take a fresh snapshot so place anchors and the screenshot are actually present.
        await asyncio.sleep(3.2)
        return v5.v4._human_gate(await legacy.browser.state(include_screenshot=True))
    except Exception:
        return await v5.v4._browser_search(query)


_original_business_filter = v5._is_business_web_result


def _is_business_web_result_v23(item: dict) -> bool:
    if not _original_business_filter(item):
        return False
    try:
        p = urlparse(v5._canonical_url(str(item.get("url") or "")))
        domain = p.netloc.lower().removeprefix("www.")
        segments = [x for x in p.path.split("/") if x]
        if domain.endswith("instagram.com"):
            # An Instagram business profile is exactly one path segment. Reject reels, posts,
            # popular/explore collections and nested pseudo-results.
            if len(segments) != 1:
                return False
            if segments[0].lower() in {"popular", "explore", "reels", "reel", "p", "stories"}:
                return False
        if domain.endswith("facebook.com") and segments and segments[0].lower() in {
            "watch", "reel", "reels", "groups", "marketplace", "events", "share"
        }:
            return False
    except Exception:
        return False
    return True


_original_cleanup = v5._cleanup_v21_test_noise


def _cleanup_v23_test_noise() -> None:
    _original_cleanup()
    # Exact rows created by the V2.2 verification pass before the stricter profile filter.
    exact_patterns = [
        "%instagram.com/restaurantesbroficial/%",
        "%instagram.com/restaurantes.brasil/%",
        "%instagram.com/restaurantesbr/%",
        "%instagram.com/panelinhasdobrasil/%",
        "%instagram.com/restaurantesbrasabrasil/reels/%",
        "%instagram.com/popular/melhores-restaurantes-brasil-2025/%",
    ]
    try:
        with legacy.db() as conn:
            for pattern in exact_patterns:
                conn.execute("DELETE FROM leads WHERE lower(url) LIKE lower(?)", (pattern,))
            conn.commit()
    except Exception:
        pass


_original_reply = v5._executed_research_reply


def _executed_research_reply_v23(
    compact: list[dict], used_maps: bool, browser_url: str, *, location: str, niche: str, explicit_niche: bool
) -> str:
    source = "Google Maps + pesquisa pública" if used_maps else "navegador + pesquisa pública"
    lines = [f"Pesquisa executada usando {source}."]
    if not explicit_niche and niche == "restaurantes":
        if location == "São Paulo, SP, Brasil":
            lines.append(
                "Como você não informou nicho nem cidade, usei restaurantes em São Paulo, SP como primeira varredura. "
                "Você pode definir outra localização nas configurações do agente."
            )
        else:
            lines.append(f"Como você não informou um nicho específico, usei restaurantes em {location} como primeira varredura.")
    lines.append(
        "São potenciais prospects públicos. Primeiro eu localizo negócios reais; depois verifico a presença digital antes de afirmar que um deles precisa de site."
    )
    if compact:
        lines += ["", f"Salvei {len(compact)} negócio(s) no CRM:"]
        for idx, lead in enumerate(compact[:6], 1):
            lines.append(f"{idx}. {lead.get('name','Prospect')} — score {lead.get('score',0)}/100 — {lead.get('url','')}")
        lines += [
            "",
            "Próximo passo: abrir os prospects, identificar quem não tem site próprio ou tem presença digital fraca e priorizar esses para uma abordagem individual.",
        ]
    else:
        lines += [
            "",
            "Não encontrei negócios confiáveis o bastante nessa varredura; não salvei artigos, tutoriais ou diretórios fingindo que eram clientes.",
        ]
    if browser_url:
        lines += ["", f"Navegador atual: {browser_url}"]
    return "\n".join(lines)


v5._default_location = _default_location_v23
v5._open_maps_search = _open_maps_search_v23
v5._is_business_web_result = _is_business_web_result_v23
v5._cleanup_v21_test_noise = _cleanup_v23_test_noise
v5._executed_research_reply = _executed_research_reply_v23


if __name__ == "__main__":
    import os
    import uvicorn

    legacy.init_db()
    try:
        runtime._zerogpu_startup()
    except Exception as exc:
        print(f"zerogpu startup warning: {exc}", flush=True)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("APP_PORT") or 7860))
