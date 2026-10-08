from __future__ import annotations

import asyncio
import base64
import ipaddress
import os
import re
import shutil
import socket
from typing import Any
from urllib.parse import quote_plus, urlsplit

from fastapi import HTTPException
from playwright.async_api import Browser, BrowserContext, Page, Playwright, async_playwright


BLOCKED_HOST_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home")
RISKY = re.compile(
    r"(enviar|send|submit|comprar|buy|pagar|pay|delete|excluir|confirmar|confirm|publicar|post|transferir|transfer)",
    re.I,
)
ACCOUNT_OR_BYPASS = re.compile(
    r"(sign.?up|register|criar.?conta|cadastrar|captcha|verification.?code|c[oó]digo.?de.?verifica|kyc|verifica[cç][aã]o.?de.?idade|documento|cpf)",
    re.I,
)


class BrowserRuntime:
    """Chromium real no Space, com preview por screenshot e proteções de navegação."""

    def __init__(self):
        self._pw: Playwright | None = None
        self._browser: Browser | None = None
        self._context: BrowserContext | None = None
        self._page: Page | None = None
        self._lock = asyncio.Lock()
        self.last_text = ""
        self.last_links: list[dict[str, str]] = []

    @property
    def remote_url(self) -> str:
        return ""

    @property
    def ready(self) -> bool:
        return True

    @property
    def mode(self) -> str:
        return "local-playwright"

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
            raise HTTPException(400, "URL inválida") from exc
        if parts.scheme.lower() not in {"http", "https"}:
            raise HTTPException(400, "Apenas URLs http/https são permitidas")
        if not parts.hostname:
            raise HTTPException(400, "A URL precisa ter um host")
        if parts.username or parts.password:
            raise HTTPException(400, "Credenciais dentro da URL não são permitidas")
        host = parts.hostname.rstrip(".").lower()
        if host == "localhost" or host.endswith(BLOCKED_HOST_SUFFIXES):
            raise HTTPException(400, "Hosts locais/privados não são permitidos")
        try:
            direct_ip = ipaddress.ip_address(host)
        except ValueError:
            direct_ip = None
        if direct_ip is not None:
            if not direct_ip.is_global:
                raise HTTPException(400, "Endereço privado/local não é permitido")
            return url
        port = parts.port or (443 if parts.scheme.lower() == "https" else 80)
        try:
            infos = await asyncio.to_thread(
                socket.getaddrinfo, host, port, socket.AF_UNSPEC, socket.SOCK_STREAM
            )
        except socket.gaierror as exc:
            raise HTTPException(400, "Não foi possível resolver o domínio") from exc
        addresses = {info[4][0].split("%", 1)[0] for info in infos if info and info[4]}
        if not addresses or any(not self._is_public_ip(address) for address in addresses):
            raise HTTPException(400, "O domínio resolve para endereço privado/local/reservado")
        return url

    def _chromium_path(self) -> str | None:
        configured = os.getenv("CHROMIUM_PATH", "").strip()
        if configured and os.path.exists(configured):
            return configured
        for name in ("chromium", "chromium-browser", "google-chrome", "google-chrome-stable"):
            found = shutil.which(name)
            if found:
                return found
        return None

    async def _ensure(self) -> Page:
        if self._page and not self._page.is_closed():
            return self._page
        async with self._lock:
            if self._page and not self._page.is_closed():
                return self._page
            self._pw = await async_playwright().start()
            kwargs: dict[str, Any] = {
                "headless": True,
                "args": [
                    "--no-sandbox",
                    "--disable-setuid-sandbox",
                    "--disable-dev-shm-usage",
                    "--disable-gpu",
                    "--disable-software-rasterizer",
                ],
            }
            executable = self._chromium_path()
            if executable:
                kwargs["executable_path"] = executable
            try:
                self._browser = await self._pw.chromium.launch(**kwargs)
            except Exception as exc:
                raise HTTPException(
                    503,
                    f"Chromium não iniciou no runtime: {str(exc)[:260]}",
                ) from exc
            self._context = await self._browser.new_context(
                viewport={"width": 1280, "height": 720},
                user_agent=(
                    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
                ),
                locale="pt-BR",
            )
            self._page = await self._context.new_page()
            self._page.set_default_timeout(15000)
            try:
                await self._page.goto("https://www.google.com/", wait_until="domcontentloaded", timeout=25000)
            except Exception:
                await self._page.goto("https://example.com/", wait_until="domcontentloaded", timeout=25000)
            return self._page

    async def _extract(self, page: Page) -> None:
        try:
            self.last_text = (await page.locator("body").inner_text(timeout=8000))[:40000]
        except Exception:
            self.last_text = ""
        try:
            links = await page.locator("a[href]").evaluate_all(
                "els => els.slice(0,80).map(a => ({text:(a.innerText||a.textContent||'').trim(), url:a.href}))"
            )
            seen: set[str] = set()
            cleaned: list[dict[str, str]] = []
            for item in links:
                url = str(item.get("url") or "")
                if not url.startswith(("http://", "https://")) or url in seen:
                    continue
                seen.add(url)
                cleaned.append({"text": str(item.get("text") or url)[:180], "url": url[:1800]})
            self.last_links = cleaned
        except Exception:
            self.last_links = []

    async def _snapshot(self, *, include_screenshot: bool = True) -> dict[str, Any]:
        page = await self._ensure()
        await self._extract(page)
        data: dict[str, Any] = {
            "ready": True,
            "mode": self.mode,
            "url": page.url,
            "title": (await page.title())[:500],
            "text": self.last_text,
            "links": self.last_links[:35],
            "can_back": True,
            "can_forward": True,
        }
        if include_screenshot:
            try:
                shot = await page.screenshot(type="jpeg", quality=58, full_page=False)
                data["screenshot"] = base64.b64encode(shot).decode("ascii")
                data["screenshot_mime"] = "image/jpeg"
            except Exception:
                data["screenshot"] = ""
        return data

    async def state(self, include_screenshot: bool = True) -> dict[str, Any]:
        return await self._snapshot(include_screenshot=include_screenshot)

    async def search(self, query: str) -> dict[str, Any]:
        query = (query or "").strip()
        if not query:
            raise HTTPException(400, "Digite algo para pesquisar")
        page = await self._ensure()
        target = "https://www.google.com/search?q=" + quote_plus(query)
        try:
            await self._validate_public_url(target)
            await page.goto(target, wait_until="domcontentloaded", timeout=30000)
        except Exception:
            fallback = "https://duckduckgo.com/?q=" + quote_plus(query)
            await self._validate_public_url(fallback)
            await page.goto(fallback, wait_until="domcontentloaded", timeout=30000)
        return await self._snapshot()

    async def open(self, url: str) -> dict[str, Any]:
        return await self.action({"action": "goto", "url": url})

    async def action(self, data: dict[str, Any]) -> dict[str, Any]:
        page = await self._ensure()
        action = str(data.get("action") or "").lower()
        approved = bool(data.get("approved"))
        selector = str(data.get("selector") or "")
        value = str(data.get("value") or "")
        combined = f"{selector} {value}"

        if ACCOUNT_OR_BYPASS.search(combined):
            raise HTTPException(
                403,
                "Automação de criação de contas, CAPTCHA, códigos de verificação, idade ou KYC não é permitida.",
            )

        if action == "goto":
            url = str(data.get("url") or "").strip()
            await self._validate_public_url(url)
            await page.goto(url, wait_until="domcontentloaded", timeout=30000)
            return await self._snapshot()
        if action == "search":
            return await self.search(value or str(data.get("query") or ""))
        if action == "back":
            try:
                await page.go_back(wait_until="domcontentloaded", timeout=20000)
            except Exception:
                pass
            return await self._snapshot()
        if action == "forward":
            try:
                await page.go_forward(wait_until="domcontentloaded", timeout=20000)
            except Exception:
                pass
            return await self._snapshot()
        if action == "extract":
            return await self._snapshot(include_screenshot=False)
        if action == "screenshot":
            return await self._snapshot(include_screenshot=True)
        if action == "click":
            if RISKY.search(combined) and not approved:
                raise HTTPException(409, "Essa ação externa precisa de aprovação explícita")
            await page.locator(selector).first.click(timeout=15000)
            try:
                await page.wait_for_load_state("domcontentloaded", timeout=12000)
            except Exception:
                pass
            return await self._snapshot()
        if action == "fill":
            if not approved:
                raise HTTPException(409, "Preenchimento de formulários precisa de aprovação explícita")
            if ACCOUNT_OR_BYPASS.search(combined):
                raise HTTPException(403, "Esse tipo de formulário não pode ser automatizado")
            await page.locator(selector).first.fill(value, timeout=15000)
            return await self._snapshot()
        if action == "submit":
            if not approved:
                raise HTTPException(409, "Envio de formulário precisa de aprovação explícita")
            if ACCOUNT_OR_BYPASS.search(combined):
                raise HTTPException(403, "Esse tipo de envio não pode ser automatizado")
            if selector:
                await page.locator(selector).first.click(timeout=15000)
            else:
                await page.keyboard.press("Enter")
            try:
                await page.wait_for_load_state("domcontentloaded", timeout=12000)
            except Exception:
                pass
            return await self._snapshot()
        raise HTTPException(400, "Ação de navegador não suportada")

    async def close(self):
        try:
            if self._context:
                await self._context.close()
        except Exception:
            pass
        try:
            if self._browser:
                await self._browser.close()
        except Exception:
            pass
        try:
            if self._pw:
                await self._pw.stop()
        except Exception:
            pass
        self._page = None
        self._context = None
        self._browser = None
        self._pw = None
