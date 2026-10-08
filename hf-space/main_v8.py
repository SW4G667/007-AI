from __future__ import annotations

import asyncio
import re
import time
import uuid
from urllib.parse import parse_qs, unquote, urlparse

import main_v7 as v7

v5 = v7.v5
v5.VERSION = "2.5.0"
app = v5.app
legacy = v5.legacy
runtime = v5.runtime

# V2.5 fixes the two remaining prospecting problems:
# 1) Maps website detection is semantic (the business Website control), not "any external link".
# 2) Generic web-search fallback is disabled for Maps qualification, so articles/Bing redirects
#    can never be saved as if they were prospects.


def _unwrap_google_url(raw: str) -> str:
    raw = str(raw or "").strip()
    if not raw.startswith(("http://", "https://")):
        return ""
    try:
        parsed = urlparse(raw)
        host = parsed.netloc.lower().removeprefix("www.")
        if host.startswith("google.") and parsed.path in {"/url", "/local_url"}:
            qs = parse_qs(parsed.query)
            for key in ("q", "url", "u"):
                if qs.get(key):
                    candidate = unquote(qs[key][0]).strip()
                    if candidate.startswith(("http://", "https://")):
                        return candidate[:1500]
        return raw[:1500]
    except Exception:
        return raw[:1500]


async def _attr(locator, name: str) -> str:
    try:
        value = await locator.get_attribute(name)
        return str(value or "").strip()
    except Exception:
        return ""


async def _maps_semantic_website() -> str:
    """Return only the website attached to the selected Google Maps business card."""
    page = getattr(legacy.browser, "_page", None)
    if page is None:
        return ""

    selectors = (
        'a[data-item-id="authority"]',
        'button[data-item-id="authority"]',
        '[data-item-id="authority"]',
        'a[aria-label^="Website" i]',
        'button[aria-label^="Website" i]',
        'a[aria-label^="Site" i]',
        'button[aria-label^="Site" i]',
    )
    for selector in selectors:
        try:
            loc = page.locator(selector)
            count = await loc.count()
        except Exception:
            continue
        for index in range(min(count, 3)):
            try:
                item = loc.nth(index)
                href = _unwrap_google_url(await _attr(item, "href"))
                if href:
                    host = urlparse(href).netloc.lower()
                    if host and not v7._is_host(host, v7.PLATFORM_HOSTS) and not v7._is_host(host, v7.SOCIAL_OR_CONTACT):
                        return href

                # Some Maps builds expose the domain in aria-label/title rather than href.
                labels = " ".join(
                    x for x in (
                        await _attr(item, "aria-label"),
                        await _attr(item, "title"),
                        await _attr(item, "data-tooltip"),
                    ) if x
                )
                match = re.search(r"https?://[^\s]+", labels, re.I)
                if match:
                    href = _unwrap_google_url(match.group(0).rstrip(".,);]"))
                    if href:
                        host = urlparse(href).netloc.lower()
                        if host and not v7._is_host(host, v7.PLATFORM_HOSTS) and not v7._is_host(host, v7.SOCIAL_OR_CONTACT):
                            return href
            except Exception:
                continue
    return ""


async def _maps_semantic_phone(snapshot: dict) -> str:
    page = getattr(legacy.browser, "_page", None)
    if page is not None:
        selectors = (
            '[data-item-id^="phone:tel:"]',
            'button[aria-label^="Phone" i]',
            'button[aria-label^="Telefone" i]',
            'a[href^="tel:"]',
        )
        for selector in selectors:
            try:
                loc = page.locator(selector)
                count = await loc.count()
            except Exception:
                continue
            for index in range(min(count, 3)):
                item = loc.nth(index)
                values = [
                    await _attr(item, "data-item-id"),
                    await _attr(item, "aria-label"),
                    await _attr(item, "href"),
                ]
                for value in values:
                    match = v7.PHONE_RE.search(str(value or ""))
                    if match:
                        return re.sub(r"\s+", " ", match.group(0)).strip()[:80]
    return v7._phone(snapshot)


async def _qualify_places_v25(candidates: list[dict], niche: str, limit: int = 6) -> tuple[list[dict], dict]:
    no_site: list[dict] = []
    with_site: list[dict] = []
    checked = 0

    for candidate in candidates[:7]:
        try:
            await legacy.browser.open(candidate["url"])
            # Allow the selected Maps card controls to hydrate before inspecting data-item-id.
            await asyncio.sleep(1.05)
            detail = await legacy.browser.state(include_screenshot=True)
        except Exception as exc:
            legacy.add_activity("Maps: ficha não abriu", str(exc)[:220], "ERROR")
            continue

        website = await _maps_semantic_website()
        phone = await _maps_semantic_phone(detail)
        checked += 1
        has_site = bool(website)
        score = 94 if not has_site else 62
        note = (
            "Ficha pública do Google Maps verificada pelo agente. "
            + (
                "Nenhum site próprio visível foi detectado no controle Website da ficha; forte candidato para revisão comercial. "
                if not has_site
                else f"Site próprio visível no controle Website da ficha: {website}. Não priorizado para criação de site. "
            )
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
            legacy.add_activity("Maps: site detectado", f"{candidate['name']} · {website}"[:300], "OK")
        else:
            legacy.core._save_lead({k: lead[k] for k in ("id", "name", "url", "niche", "contact", "score", "stage", "notes")})
            no_site.append(lead)
            legacy.add_activity("Maps: prospect sem site visível", candidate["name"][:220], "OK")
            if len(no_site) >= limit:
                break

    return no_site[:limit], {
        "checked": checked,
        "no_site": len(no_site),
        "with_site": len(with_site),
        "with_site_examples": [{"name": x["name"], "website": x["website"]} for x in with_site[:3]],
    }


async def _no_maps_fallback(*_args, **_kwargs) -> list[dict]:
    # A Maps request must never silently turn into broad Bing/DDG prospecting. If the selected
    # Maps cards all have sites, returning zero qualified leads is more correct than fake leads.
    return []


_previous_cleanup = v5._cleanup_v21_test_noise


def _cleanup_v25_noise() -> None:
    _previous_cleanup()
    try:
        with legacy.db() as conn:
            conn.execute(
                "DELETE FROM leads WHERE name IN (?, ?) AND lower(url) LIKE ?",
                ("Consumo - Mundo Educação", "Consumo - Toda Matéria", "%bing.com/ck/%"),
            )
            conn.commit()
    except Exception:
        pass


# chat_v24 resolves these globals/module members at request time.
v7._qualify_places = _qualify_places_v25
v5._supplement_business_leads = _no_maps_fallback
v5._cleanup_v21_test_noise = _cleanup_v25_noise


if __name__ == "__main__":
    import os
    import uvicorn

    legacy.init_db()
    try:
        runtime._zerogpu_startup()
    except Exception as exc:
        print(f"zerogpu startup warning: {exc}", flush=True)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("APP_PORT") or 7860))
