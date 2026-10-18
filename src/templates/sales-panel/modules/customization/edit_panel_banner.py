import disnake
from urllib.parse import urlparse
from functions.database import database as db
from functions.perms import perms


class PanelBannerModal(disnake.ui.Modal):
    def __init__(self):
        config = db.get_document("panel_banner") or {}
        super().__init__(title="Banner do painel", components=[
            disnake.ui.TextInput(label="URL HTTPS da imagem (vazio remove)", custom_id="panel_banner_url",
                                 value=str(config.get("url") or ""), required=False, max_length=1000)
        ])

    async def callback(self, inter: disnake.ModalInteraction):
        if not await perms.check(inter.author.id):
            await inter.response.send_message("Você não tem permissão para alterar o painel.", ephemeral=True)
            return
        url = inter.text_values.get("panel_banner_url", "").strip()
        parsed = urlparse(url)
        if url and (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password):
            await inter.response.send_message("Informe uma URL HTTPS válida de imagem, ou deixe vazio para remover.", ephemeral=True)
            return
        db.save_document("panel_banner", {"url": url})
        await inter.response.send_message("Banner salvo. Abra o /panel novamente para ver a alteração." if url else "Banner removido. Abra o /panel novamente.", ephemeral=True)
