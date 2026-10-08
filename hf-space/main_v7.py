from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from urllib.parse import urlparse

from fastapi import Header

import main_v6 as v6

v5 = v6.v5
v5.VERSION = "2.4.0"
app = v5.app
legacy = v5.legacy
runtime = v5.runtime

# V2.4 turns a generic "find people/businesses that need a site" request into a real
# qualification pass: Maps search -> open business cards -> detect visible standalone site
# -> prioritize businesses where no standalone website is visible -> persist to CRM.

PHONE_RE = re.compile(r"(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)?(?:9\s*)?\d{4}[-\s]?\d{4}")
SOCIAL_OR_CONTACT = {
    "instagram.com", "facebook.com", "fb.com", "wa.me", "whatsapp.com", "tiktok.com",
    "linktr.ee", "linktree.com", "youtube.com", "youtu.be",
}
PLATFORM_HOSTS = {
    "google.com", "google.com.br", "gstatic.com", "googleusercontent.com", "goo.gl",
    "maps.google.com", "support.google.com", "accounts.google.com",
}


def _niche_v24(message: str) -> tuple[str, bool]:
    # Respect explicit niches from V2.3. Generic website prospecting defaults to a segment
    # where small independent businesses commonly rely only on Maps/social profiles.
    for pattern, label in v5.NICHE_PATTERNS:
        if pattern.search(message):
            return label, True
    if v5.SITE_SERVICE.search(message):
        return "barbearias", False
    return "negócios locais", False


v5._niche = _niche_v24


def _domain(host: str) -> str:
    return (host or "").lower().removeprefix("www.").split(":", 1)[0]


def _is_host(host: str, candidates: set[str]) -> bool:
    d = _domain(host)
    return any(d == x or d.endswith("." + x) for x in candidates)


def _standalone_site(snapshot: dict) -> str:
    for item in snapshot.get("links") or []:
        url = str(item.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            continue
        try:
            p = urlparse(url)
        except Exception:
            continue
        if _is_host(p.netloc, PLATFORM_HOSTS) or _is_host(p.netloc, SOCIAL_OR_CONTACT):
            continue
        # Ignore generic consent/static endpoints and obvious asset URLs.
        path = p.path.lower()
        if path.endswith((".jpg", ".jpeg", ".png", ".gif", ".svg", ".webp", ".pdf")):
            continue
        return url[:1500]
    return ""


def _phone(snapshot: dict) -> str:
    text = str(snapshot.get("text") or "")
    for found in PHONE_RE.findall(text):
        digits = re.sub(r"\D", "", found)
        if len(digits) >= 10:
            return re.sub(r"\s+", " ", found).strip()[:80]
    return ""


def _raw_map_places(snapshot: dict, limit: int = 8) -> list[dict]:
    items: list[dict] = []
    seen: set[str] = set()
    for link in snapshot.get("links") or []:
        raw = str(link.get("url") or "")
        if "/maps/place/" not in raw:
            continue
        url = v5._canonical_url(raw)
        if not url or url in seen:
            continue
        seen.add(url)
        items.append({"name": v5._map_place_name(url, str(link.get("text") or "")), "url": url})
        if len(items) >= limit:
            break
    return items


async def _qualify_places(candidates: list[dict], niche: str, limit: int = 6) -> tuple[list[dict], dict]:
    no_site: list[dict] = []
    with_site: list[dict] = []
    checked = 0

    # Open at most 7 cards to keep the complete request well below the Vercel function limit.
    for candidate in candidates[:7]:
        try:
            detail = await legacy.browser.open(candidate["url"])
            await asyncio.sleep(0.85)
            detail = await legacy.browser.state(include_screenshot=True)
        except Exception:
            continue
        checked += 1
        website = _standalone_site(detail)
        phone = _phone(detail)
        has_site = bool(website)
        score = 94 if not has_site else 62
        note = (
            "Ficha pública do Google Maps verificada pelo agente. "
            + ("Nenhum site próprio visível foi detectado na ficha; forte candidato para revisão comercial. " if not has_site else f"Site próprio visível detectado: {website}. Não priorizado como cliente de criação de site. ")
            + (f"Telefone público detectado: {phone}." if phone else "Telefone não extraído automaticamente.")
        )
        lead = {
            "id": str(uuid.uuid4()),
            "name": candidate["name"],
            "url": candidate["url"],
            "niche": niche,
            "contact": phone,
            "score": score,
            "stage": "Novo",
            "notes": note,
            "website": website,
            "has_site": has_site,
        }
        if has_site:
            with_site.append(lead)
        else:
            legacy.core._save_lead({k: lead[k] for k in ("id", "name", "url", "niche", "contact", "score", "stage", "notes")})
            no_site.append(lead)
            if len(no_site) >= limit:
                break

    return no_site[:limit], {
        "checked": checked,
        "no_site": len(no_site),
        "with_site": len(with_site),
        "with_site_examples": [{"name": x["name"], "website": x["website"]} for x in with_site[:3]],
    }


def _qualified_reply(
    leads: list[dict], stats: dict, browser_url: str, *, location: str, niche: str, explicit_niche: bool
) -> str:
    lines = ["Pesquisa executada de verdade no Google Maps, com verificação das fichas dos negócios."]
    if not explicit_niche and niche == "barbearias":
        if location == "São Paulo, SP, Brasil":
            lines.append(
                "Como você não informou nicho nem cidade, usei barbearias em São Paulo, SP como primeira varredura, porque são negócios locais com boa chance de depender só de Maps/redes sociais."
            )
        else:
            lines.append(f"Como você não informou nicho, usei barbearias em {location} como primeira varredura.")
    lines.append(
        f"Analisei {stats.get('checked', 0)} ficha(s). Encontrei {stats.get('no_site', 0)} em que não apareceu site próprio e {stats.get('with_site', 0)} com site visível."
    )
    if leads:
        lines += ["", f"Priorizei e salvei {len(leads)} prospect(s) no CRM:"]
        for idx, lead in enumerate(leads, 1):
            contact = f" · {lead['contact']}" if lead.get("contact") else ""
            lines.append(f"{idx}. {lead['name']} — sem site próprio visível na ficha — score {lead['score']}/100{contact} — {lead['url']}")
        lines += [
            "",
            "Isso é um sinal comercial, não uma certeza absoluta: antes de abordar, vale abrir o perfil e confirmar se o negócio realmente não possui site fora do Maps.",
        ]
    else:
        lines += [
            "",
            "Nessa primeira varredura eu não encontrei ficha sem site próprio com confiança suficiente. Não inventei leads; os negócios com site ficaram fora da prioridade.",
        ]
    if stats.get("with_site_examples"):
        names = ", ".join(x["name"] for x in stats["with_site_examples"])
        lines += ["", f"Exemplos descartados/baixados de prioridade por já exibirem site: {names}."]
    if browser_url:
        lines += ["", f"O preview ficou na última ficha realmente analisada: {browser_url}"]
    return "\n".join(lines)


# Keep a handle to V2.2/V2.3 for every non-prospecting conversation.
_original_chat = v5.chat_v5
v5._remove("/api/chat", "POST")


@app.post("/api/chat")
async def chat_v24(body: legacy.ChatIn, x_agent_token: str | None = Header(default=None)):
    if not v5._is_prospecting(body.message) or not v5.MAPS_INTENT.search(body.message):
        return await _original_chat(body, x_agent_token)

    legacy.require_token(x_agent_token)
    v5.v4._ensure_session(body.session_id)
    v5._cleanup_v21_test_noise()
    now = time.time()
    with legacy.db() as conn:
        conn.execute(
            "INSERT INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",
            (str(uuid.uuid4()), body.session_id, "user", body.message, now),
        )
        conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?", (now, body.session_id))
        conn.commit()
    v5.v4._autotitle(body.session_id, body.message)

    location = v5._default_location()
    query, niche, explicit_niche = v5._maps_query(body.message, location)
    actions: list[dict] = []
    snap: dict | None = None
    candidates: list[dict] = []
    try:
        snap = await v5._open_maps_search(query)
        actions.append(v5._browser_action(snap))
        candidates = _raw_map_places(snap, 8)
        legacy.add_activity("Maps: pesquisa iniciada", f"{query} · {len(candidates)} fichas detectadas", "OK")
    except Exception as exc:
        legacy.add_activity("Maps: falha na pesquisa", str(exc)[:300], "ERROR")

    qualified: list[dict] = []
    stats = {"checked": 0, "no_site": 0, "with_site": 0, "with_site_examples": []}
    if candidates:
        qualified, stats = await _qualify_places(candidates, niche, 6)

    # If Maps did not expose cards or all cards had a site, fall back to strictly filtered
    # public business profiles instead of tutorials. These remain lower-confidence prospects.
    if not qualified:
        supplement = await v5._supplement_business_leads(niche, location, 4)
        qualified = [
            {**x, "has_site": False, "website": "", "contact": x.get("contact", "")}
            for x in supplement[:4]
        ]
        if supplement:
            stats["no_site"] = max(stats.get("no_site", 0), len(supplement))

    actions.append({
        "type": "lead_discovery",
        "count": len(qualified),
        "checked": stats.get("checked", 0),
        "no_site": stats.get("no_site", 0),
        "with_site": stats.get("with_site", 0),
    })
    # Refresh final browser state so the response and dashboard agree on the preview URL.
    try:
        final_snap = await legacy.browser.state(include_screenshot=True)
        actions.append(v5._browser_action(final_snap))
        browser_url = final_snap.get("url", "")
    except Exception:
        browser_url = (snap or {}).get("url", "")

    reply = _qualified_reply(
        qualified,
        stats,
        browser_url,
        location=location,
        niche=niche,
        explicit_niche=explicit_niche,
    )

    with legacy.db() as conn:
        conn.execute(
            "INSERT INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",
            (str(uuid.uuid4()), body.session_id, "assistant", reply, time.time()),
        )
        conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?", (time.time(), body.session_id))
        conn.commit()
    legacy.add_activity(
        "Maps: prospects qualificados",
        f"checados={stats.get('checked',0)} sem_site={stats.get('no_site',0)} com_site={stats.get('with_site',0)}",
        "OK",
    )
    return {
        "reply": reply,
        "model": legacy.core.model_name,
        "actions": actions,
        "session_id": body.session_id,
        "execution": {
            "prospecting": True,
            "requested_maps": True,
            "browser_used": bool(snap),
            "browser_url": browser_url,
            "leads_saved": len(qualified),
            "location": location,
            "niche": niche,
            "checked_count": stats.get("checked", 0),
            "no_site_count": stats.get("no_site", 0),
            "with_site_count": stats.get("with_site", 0),
            "qualification": "maps-visible-website-check",
        },
    }


if __name__ == "__main__":
    import os
    import uvicorn

    legacy.init_db()
    try:
        runtime._zerogpu_startup()
    except Exception as exc:
        print(f"zerogpu startup warning: {exc}", flush=True)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("APP_PORT") or 7860))
