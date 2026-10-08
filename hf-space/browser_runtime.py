from __future__ import annotations

import asyncio
import ipaddress
import os
import re
import socket
from typing import Any
from urllib.parse import quote_plus, urljoin, urlsplit

import httpx
from bs4 import BeautifulSoup
from fastapi import HTTPException


RISKY = re.compile(
    r"(enviar|send|submit|comprar|buy|pagar|pay|delete|excluir|confirmar|confirm|publicar|post|transferir|transfer|sign.?up|criar.?conta|cadastrar)",
    re.I,
)
MAX_BODY_BYTES = int(os.getenv("WEB_MAX_BODY_BYTES", "2097152"))
MAX_REDIRECTS = 5
BLOCKED_HOST_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home")


class BrowserRuntime:
    """Public-web navigator with optional remote interactive browser.

    The free Space can search, open, follow and extract public HTTP(S) pages. A real
    interactive browser (login/forms/clicks/screenshots) can be attached later through
    REMOTE_BROWSER_URL. Sensitive actions remain approval-gated.
    """

    def __init__(self):
        self.remote_url = os.getenv("REMOTE_BROWSER_URL", "").rstrip("/")
        self.remote_token = os.getenv("REMOTE_BROWSER_TOKEN", "")
        self.last_url = ""
        self.last_title = ""
        self.last_text = ""
        self.last_links: list[dict[str, str]] = []
        self.history: list[str] = []
        self.history_index = -1

    @property
    def ready(self) -> bool:
        return True

    @property
    def mode(self) -> str:
        return "remote-interactive" if self.remote_url else "public-web"

    async def _remote(self, endpoint: str, payload: dict[str, Any]) -> dict[str, Any]:
        headers = {"content-type": "application/json"}
        if self.remote_token:
            headers["authorization"] = f"Bearer {self.remote_token}"
        async with httpx.AsyncClient(timeout=60, follow_redirects=True) as client:
            response = await client.post(
                f"{self.remote_url}/{endpoint.lstrip('/')}", json=payload, headers=headers
            )
            response.raise_for_status()
            data = response.json()
            if not isinstance(data, dict):
                raise HTTPException(502, "Remote browser returned an invalid response")
            return data

    @staticmethod
    def _is_public_ip(value: str) -> bool:
        try:
            return ipaddress.ip_address(value).is_global
        except ValueError:
            return False

    async def _validate_public_url(self, url: str) -> str:
        try:
            parts = urlsplit(url)
        except ValueError as exc:
            raise HTTPException(400, "Invalid URL") from exc

        if parts.scheme.lower() not in {"http", "https"}:
            raise HTTPException(400, "Only http/https URLs are allowed")
        if not parts.hostname:
            raise HTTPException(400, "URL must include a hostname")
        if parts.username or parts.password:
            raise HTTPException(400, "Credentials in URLs are not allowed")

        host = parts.hostname.rstrip(".").lower()
        if host == "localhost" or host.endswith(BLOCKED_HOST_SUFFIXES):
            raise HTTPException(400, "Local or private hosts are not allowed")

        try:
            direct_ip = ipaddress.ip_address(host)
        except ValueError:
            direct_ip = None
        if direct_ip is not None:
            if not direct_ip.is_global:
                raise HTTPException(400, "Private, local or reserved addresses are not allowed")
            return url

        port = parts.port or (443 if parts.scheme.lower() == "https" else 80)
        try:
            infos = await asyncio.to_thread(
                socket.getaddrinfo, host, port, socket.AF_UNSPEC, socket.SOCK_STREAM
            )
        except socket.gaierror as exc:
            raise HTTPException(400, "Hostname could not be resolved") from exc

        addresses = {info[4][0].split("%", 1)[0] for info in infos if info and info[4]}
        if not addresses or any(not self._is_public_ip(address) for address in addresses):
            raise HTTPException(400, "Hostname resolves to a private, local or reserved address")
        return url

    def _push_history(self, url: str):
        if self.history_index >= 0 and self.history[self.history_index] == url:
            return
        if self.history_index < len(self.history) - 1:
            self.history = self.history[: self.history_index + 1]
        self.history.append(url)
        self.history = self.history[-40:]
        self.history_index = len(self.history) - 1

    async def _read_page(self, url: str, *, record_history: bool = True) -> dict[str, Any]:
        current = (url or "").strip()
        if not current:
            raise HTTPException(400, "URL is required")
        headers = {
            "User-Agent": "Mozilla/5.0 (compatible; 007AIAgent/0.7; +https://huggingface.co/)"
        }
        body = b""
        status_code = 0
        content_type = ""

        async with httpx.AsyncClient(timeout=25, follow_redirects=False, headers=headers) as client:
            for redirect_index in range(MAX_REDIRECTS + 1):
                await self._validate_public_url(current)
                async with client.stream("GET", current) as response:
                    status_code = response.status_code
                    if status_code in {301, 302, 303, 307, 308}:
                        location = response.headers.get("location")
                        if not location:
                            raise HTTPException(502, "Redirect response did not include a location")
                        if redirect_index >= MAX_REDIRECTS:
                            raise HTTPException(508, "Too many redirects")
                        current = urljoin(str(response.url), location)
                        continue

                    if status_code >= 400:
                        raise HTTPException(status_code, f"Website returned HTTP {status_code}")

                    content_type = response.headers.get("content-type", "").lower()
                    if content_type and not (
                        content_type.startswith("text/")
                        or "html" in content_type
                        or "xml" in content_type
                        or "json" in content_type
                    ):
                        raise HTTPException(415, "Only text-like public pages can be read")

                    chunks: list[bytes] = []
                    total = 0
                    async for chunk in response.aiter_bytes():
                        total += len(chunk)
                        if total > MAX_BODY_BYTES:
                            raise HTTPException(413, "Public page is too large to read safely")
                        chunks.append(chunk)
                    body = b"".join(chunks)
                    current = str(response.url)
                    break

        text = body.decode("utf-8", errors="replace")
        soup = BeautifulSoup(text, "html.parser")
        title = soup.title.get_text(" ", strip=True)[:500] if soup.title else ""

        links: list[dict[str, str]] = []
        seen: set[str] = set()
        for anchor in soup.find_all("a", href=True):
            raw = str(anchor.get("href") or "").strip()
            absolute = urljoin(current, raw)
            parts = urlsplit(absolute)
            if parts.scheme not in {"http", "https"} or not parts.hostname:
                continue
            absolute = absolute.split("#", 1)[0]
            if absolute in seen:
                continue
            seen.add(absolute)
            label = anchor.get_text(" ", strip=True) or parts.netloc
            links.append({"text": label[:180], "url": absolute[:1800]})
            if len(links) >= 80:
                break

        for node in soup(["script", "style", "noscript", "svg", "template"]):
            node.decompose()
        extracted = "\n".join(x.strip() for x in soup.stripped_strings if x.strip())[:40000]

        self.last_url = current
        self.last_title = title
        self.last_text = extracted
        self.last_links = links
        if record_history:
            self._push_history(current)
        return {
            "url": self.last_url,
            "title": self.last_title,
            "ready": True,
            "mode": self.mode,
            "status_code": status_code,
            "content_type": content_type[:160],
            "links": links[:30],
            "can_back": self.history_index > 0,
            "can_forward": 0 <= self.history_index < len(self.history) - 1,
        }

    async def search(self, query: str) -> dict[str, Any]:
        query = (query or "").strip()
        if not query:
            raise HTTPException(400, "Search query is required")
        url = "https://html.duckduckgo.com/html/?q=" + quote_plus(query)
        page = await self._read_page(url)
        soup_text = self.last_text
        # The extracted page text is useful, but explicit links make the UI much more browser-like.
        page["query"] = query
        page["text"] = soup_text
        return page

    async def open(self, url: str) -> dict[str, Any]:
        if self.remote_url:
            return await self._remote("open", {"url": url})
        return await self._read_page(url)

    async def action(self, data: dict[str, Any]) -> dict[str, Any]:
        action = str(data.get("action") or "")
        approved = bool(data.get("approved"))

        if self.remote_url:
            if action in {"click", "fill", "submit"} and not approved:
                text = f"{data.get('selector', '')} {data.get('value', '')}"
                if RISKY.search(text):
                    raise HTTPException(409, "This action requires approved=true")
            return await self._remote("action", data)

        if action == "goto":
            return await self._read_page(data.get("url") or "")
        if action == "search":
            return await self.search(data.get("value") or "")
        if action == "back":
            if self.history_index <= 0:
                return await self._read_page(self.last_url, record_history=False)
            self.history_index -= 1
            return await self._read_page(self.history[self.history_index], record_history=False)
        if action == "forward":
            if self.history_index >= len(self.history) - 1:
                return await self._read_page(self.last_url, record_history=False)
            self.history_index += 1
            return await self._read_page(self.history[self.history_index], record_history=False)
        if action == "extract":
            if not self.last_url:
                raise HTTPException(400, "Open a page first")
            return {
                "url": self.last_url,
                "title": self.last_title,
                "ready": True,
                "mode": self.mode,
                "text": self.last_text,
                "links": self.last_links,
                "can_back": self.history_index > 0,
                "can_forward": 0 <= self.history_index < len(self.history) - 1,
            }
        if action in {"click", "fill", "submit", "screenshot"}:
            raise HTTPException(
                409,
                "Esta ação exige um navegador remoto interativo. O Space gratuito continua disponível para pesquisa, navegação por links e leitura de páginas públicas.",
            )
        raise HTTPException(400, "Unsupported action")

    async def close(self):
        return None
