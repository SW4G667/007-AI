"""Banner opcional: nenhum banner padrão é gerado."""
import io
import json
from pathlib import Path
import aiohttp
import disnake
from functions.database import database as db

PANEL_FILENAME = "painel_sistema.png"


def _runtime_config() -> dict:
    try:
        data = json.loads(Path("manager_runtime.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def configured_banner():
    # Quando o bot é gerenciado pelo Manager, o valor do runtime é a fonte de
    # verdade, inclusive quando está vazio. Isso permite REMOVER um banner
    # antigo salvo localmente sem ele reaparecer no /painel.
    runtime = _runtime_config()
    if runtime.get("managed_by") == "Valtrex" or runtime.get("profile_locked") is True:
        return str(runtime.get("panel_banner") or "").strip()

    local = db.get_document("panel_banner") or {}
    if "url" in local:
        return str(local.get("url") or "").strip()
    return str(runtime.get("panel_banner") or "").strip()


async def load_panel_image_file() -> disnake.File | None:
    url = configured_banner()
    if not url.startswith("https://"):
        return None
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
            async with session.get(url, allow_redirects=False) as response:
                if response.status != 200 or not response.headers.get("Content-Type", "").lower().startswith("image/"):
                    return None
                data = bytearray()
                async for chunk in response.content.iter_chunked(65536):
                    data.extend(chunk)
                    if len(data) > 8 * 1024 * 1024:
                        return None
                return disnake.File(io.BytesIO(data), filename=PANEL_FILENAME) if data else None
    except Exception as error:
        print(f"[PAINEL] Banner indisponível: {type(error).__name__}")
        return None
