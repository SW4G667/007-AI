import base64
import json
from pathlib import Path

import requests
import disnake

from functions.database import database as db
from functions.message import message, embed_message


def identity_locked() -> bool:
    try:
        runtime = json.loads(Path("manager_runtime.json").read_text(encoding="utf-8"))
        return runtime.get("profile_locked") is True or str(runtime.get("managed_by") or "").lower() == "valtrex"
    except Exception:
        return False


class edit_info_bot_modal(disnake.ui.Modal):
    def __init__(self, default_name=None):
        components = [
            disnake.ui.TextInput(label="Nome do Bot", placeholder="Digite o novo nome do bot", value=default_name or "Bot", custom_id="nome_bot", required=False),
            disnake.ui.TextInput(label="URL do Avatar do Bot", placeholder="https://...", custom_id="avatar_bot", required=False),
            disnake.ui.TextInput(label="URL do Banner do Bot", placeholder="https://...", custom_id="banner_bot", required=False),
        ]
        super().__init__(title="Editar Informações do Bot", components=components)

    async def callback(self, inter: disnake.ModalInteraction):
        if identity_locked():
            await inter.response.send_message("Nome, avatar e bio deste bot são protegidos e só podem ser alterados pelo Manager.", ephemeral=True)
            return

        mode = (db.get_document("custom_mode") or {}).get("mode")
        if mode == "embed":
            await embed_message.wait(inter, send=True, ephemeral=True)
        else:
            await message.wait(inter, send=True, ephemeral=True)

        config = db.obter("config.json") or {}
        token = (config.get("bot") or {}).get("token") or config.get("botToken")
        headers = {"Authorization": f"Bot {token}"}
        payload = {}
        name = str(inter.text_values.get("nome_bot") or "").strip()[:32]
        if name:
            payload["username"] = name

        for field, target in (("avatar_bot", "avatar"), ("banner_bot", "banner")):
            url = str(inter.text_values.get(field) or "").strip()
            if not url:
                continue
            if not url.startswith("https://"):
                await message.error(inter, "Use somente URLs HTTPS para imagens.", send=False)
                return
            image = requests.get(url, timeout=12)
            image.raise_for_status()
            if len(image.content) > 8 * 1024 * 1024:
                await message.error(inter, "A imagem ultrapassa 8 MB.", send=False)
                return
            payload[target] = f"data:image/png;base64,{base64.b64encode(image.content).decode()}"

        response = requests.patch("https://discord.com/api/v10/users/@me", headers=headers, json=payload, timeout=15)
        if response.status_code in (200, 204):
            if mode == "embed":
                await embed_message.success(inter, "As alterações foram salvas com sucesso.", send=False)
            else:
                await message.success(inter, "As alterações foram salvas com sucesso.", send=False)
        elif mode == "embed":
            await embed_message.error(inter, f"Não foi possível atualizar as informações do bot: `{response.status_code}`", send=False)
        else:
            await message.error(inter, f"Não foi possível atualizar as informações do bot: `{response.status_code}`", send=False)
