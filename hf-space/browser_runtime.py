from __future__ import annotations

import os
import re
from typing import Any

import httpx
from bs4 import BeautifulSoup
from fastapi import HTTPException


RISKY = re.compile(
    r"(enviar|send|submit|comprar|buy|pagar|pay|delete|excluir|confirmar|confirm|publicar|post|transferir|transfer)",
    re.I,
)


class BrowserRuntime:
    """Browser adapter for the free Gradio Space.

    Without a remote browser provider it works in safe read-only mode using HTTP.
    If REMOTE_BROWSER_URL is configured, requests are forwarded to that service.
    """

    def __init__(self):
        self.remote_url = os.getenv("REMOTE_BROWSER_URL", "").rstrip("/")
        self.remote_token = os.getenv("REMOTE_BROWSER_TOKEN", "")
        self.last_url = ""
        self.last_title = ""
        self.last_text = ""

    @property
    def ready(self) -> bool:
        return True

    @property
    def mode(self) -> str:
        return "remote" if self.remote_url else "read-only-http"

    async def _remote(self, endpoint: str, payload: dict[str, Any]) -> dict[str, Any]:
        headers = {"content-type": "application/json"}
        if self.remote_token:
            headers["authorization"] = f"Bearer {self.remote_token}"
        async with httpx.AsyncClient(timeout=45, follow_redirects=True) as client:
            r = await client.post(f"{self.remote_url}/{endpoint.lstrip('/')}", json=payload, headers=headers)
            r.raise_for_status()
            return r.json()

    async def _read_page(self, url: str) -> dict[str, Any]:
        if not re.match(r"^https?://", url, re.I):
            raise HTTPException(400, "Only http/https URLs are allowed")
        headers = {"User-Agent": "Mozilla/5.0 (compatible; 007AIAgent/0.4; +https://huggingface.co/)"}
        async with httpx.AsyncClient(timeout=25, follow_redirects=True, headers=headers) as client:
            r = await client.get(url)
            r.raise_for_status()
        soup = BeautifulSoup(r.text, "html.parser")
        for node in soup(["script", "style", "noscript", "svg"]):
            node.decompose()
        self.last_url = str(r.url)
        self.last_title = soup.title.get_text(" ", strip=True)[:500] if soup.title else ""
        self.last_text = "\n".join(x.strip() for x in soup.stripped_strings if x.strip())[:30000]
        return {
            "url": self.last_url,
            "title": self.last_title,
            "ready": True,
            "mode": self.mode,
            "status_code": r.status_code,
        }

    async def open(self, url: str) -> dict[str, Any]:
        if self.remote_url:
            return await self._remote("open", {"url": url})
        return await self._read_page(url)

    async def action(self, data: dict[str, Any]) -> dict[str, Any]:
        action = data.get("action")
        approved = bool(data.get("approved"))

        if self.remote_url:
            if action in {"click", "fill"} and not approved:
                text = f"{data.get('selector', '')} {data.get('value', '')}"
                if RISKY.search(text):
                    raise HTTPException(409, "This action requires approved=true")
            return await self._remote("action", data)

        if action == "goto":
            return await self._read_page(data.get("url") or "")
        if action == "extract":
            if not self.last_url:
                raise HTTPException(400, "Open a page first")
            return {
                "url": self.last_url,
                "title": self.last_title,
                "ready": True,
                "mode": self.mode,
                "text": self.last_text,
            }
        if action in {"click", "fill", "screenshot"}:
            raise HTTPException(
                409,
                "Interactive browser actions need REMOTE_BROWSER_URL. Free Space stays in safe read-only mode.",
            )
        raise HTTPException(400, "Unsupported action")

    async def close(self):
        return None
