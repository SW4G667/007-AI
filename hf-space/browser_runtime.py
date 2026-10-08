from __future__ import annotations

import asyncio
import base64
import re
from typing import Any

from fastapi import HTTPException


RISKY = re.compile(r"(enviar|send|submit|comprar|buy|pagar|pay|delete|excluir|confirmar|confirm|publicar|post|transferir|transfer)", re.I)


class BrowserRuntime:
    def __init__(self):
        self._pw = None
        self._browser = None
        self._context = None
        self._page = None
        self._lock = asyncio.Lock()

    @property
    def ready(self) -> bool:
        return self._page is not None

    async def _ensure(self):
        if self._page:
            return
        async with self._lock:
            if self._page:
                return
            from playwright.async_api import async_playwright
            self._pw = await async_playwright().start()
            self._browser = await self._pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])
            self._context = await self._browser.new_context(viewport={"width": 1280, "height": 800})
            self._page = await self._context.new_page()

    async def open(self, url: str) -> dict[str, Any]:
        await self._ensure()
        await self._page.goto(url, wait_until="domcontentloaded", timeout=30000)
        return await self._state()

    async def action(self, data: dict[str, Any]) -> dict[str, Any]:
        await self._ensure()
        action = data["action"]
        selector = data.get("selector")
        approved = bool(data.get("approved"))
        if action == "goto":
            url = data.get("url")
            if not url or not re.match(r"^https?://", url, re.I):
                raise HTTPException(400, "A valid http/https URL is required")
            await self._page.goto(url, wait_until="domcontentloaded", timeout=30000)
        elif action == "fill":
            if not selector:
                raise HTTPException(400, "selector is required")
            await self._page.locator(selector).first.fill(data.get("value") or "")
        elif action == "click":
            if not selector:
                raise HTTPException(400, "selector is required")
            loc = self._page.locator(selector).first
            try:
                text = (await loc.inner_text(timeout=2500))[:200]
            except Exception:
                text = ""
            try:
                typ = await loc.get_attribute("type") or ""
            except Exception:
                typ = ""
            if not approved and (typ.lower() == "submit" or RISKY.search(text)):
                raise HTTPException(409, "This click can cause an external or irreversible action and requires approved=true")
            await loc.click(timeout=10000)
            await self._page.wait_for_timeout(500)
        elif action == "extract":
            text = await self._page.locator(selector or "body").first.inner_text(timeout=10000)
            return {**(await self._state()), "text": text[:20000]}
        elif action == "screenshot":
            raw = await self._page.screenshot(full_page=False)
            return {**(await self._state()), "png_base64": base64.b64encode(raw).decode()}
        else:
            raise HTTPException(400, "Unsupported action")
        return await self._state()

    async def _state(self) -> dict[str, Any]:
        return {"url": self._page.url, "title": await self._page.title(), "ready": True}

    async def close(self):
        try:
            if self._context:
                await self._context.close()
            if self._browser:
                await self._browser.close()
            if self._pw:
                await self._pw.stop()
        finally:
            self._page = self._context = self._browser = self._pw = None
