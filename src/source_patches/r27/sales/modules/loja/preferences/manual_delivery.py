"""Configuração do cargo que pode concluir pedidos de entrega manual."""

import disnake
from disnake.ext import commands

from functions.database import database as db


class ManualDeliveryPreferences(commands.Cog):
    def __init__(self, bot):
        self.bot = bot

    @staticmethod
    def panel(inter):
        roles = db.get_document("cargos") or {}
        role_id = roles.get("cargo_entrega_manual")
        label = f"<@&{role_id}>" if role_id else "nenhum cargo configurado"
        return {"components": [
            disnake.ui.Container(
                disnake.ui.TextDisplay("## 📦 Entrega manual"),
                disnake.ui.Separator(),
                disnake.ui.TextDisplay(
                    f"**Cargo autorizado:** {label}\n"
                    "-# Só este cargo pode enviar a entrega de um pedido pago. "
                    "O botão Entregar fica no checkout e exige o pagamento confirmado."
                ),
                disnake.ui.ActionRow(disnake.ui.RoleSelect(
                    placeholder="Escolha o cargo responsável pela entrega",
                    custom_id="Loja_ManualDelivery_Role",
                    min_values=1,
                    max_values=1,
                )),
                disnake.ui.ActionRow(disnake.ui.Button(
                    label="Remover cargo", custom_id="Loja_ManualDelivery_Clear",
                    style=disnake.ButtonStyle.secondary,
                )),
            ),
            disnake.ui.ActionRow(disnake.ui.Button(
                label="Voltar", custom_id="Loja_Preferencias",
                style=disnake.ButtonStyle.secondary,
            )),
        ]}

    @commands.Cog.listener("on_dropdown")
    async def set_role(self, inter: disnake.MessageInteraction):
        if getattr(inter.component, "custom_id", "") != "Loja_ManualDelivery_Role":
            return
        if not inter.author.guild_permissions.administrator:
            await inter.response.send_message("Só um administrador pode definir esse cargo.", ephemeral=True)
            return
        selected = (inter.values or [None])[0]
        role_id = getattr(selected, "id", selected)
        if not role_id or not inter.guild.get_role(int(role_id)):
            await inter.response.send_message("Cargo não encontrado neste servidor.", ephemeral=True)
            return
        await inter.response.defer()
        roles = db.get_document("cargos") or {}
        roles["cargo_entrega_manual"] = int(role_id)
        db.save_document("cargos", roles)
        await inter.edit_original_message(**self.panel(inter), flags=disnake.MessageFlags(is_components_v2=True))

    @commands.Cog.listener("on_button_click")
    async def clear_role(self, inter: disnake.MessageInteraction):
        if getattr(inter.component, "custom_id", "") != "Loja_ManualDelivery_Clear":
            return
        if not inter.author.guild_permissions.administrator:
            await inter.response.send_message("Só um administrador pode remover esse cargo.", ephemeral=True)
            return
        await inter.response.defer()
        roles = db.get_document("cargos") or {}
        roles.pop("cargo_entrega_manual", None)
        db.save_document("cargos", roles)
        await inter.edit_original_message(**self.panel(inter), flags=disnake.MessageFlags(is_components_v2=True))


def setup(bot):
    bot.add_cog(ManualDeliveryPreferences(bot))
