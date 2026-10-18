"""Entrega manual com cargo explícito e estado persistido no carrinho."""

import asyncio
import logging
from datetime import datetime, timezone

import disnake
from disnake.ext import commands

from functions.database import database as db
from .manual_rules import has_manual_items, member_has_delivery_role, payment_ready_for_manual_delivery

log = logging.getLogger(__name__)
_reservation_lock = asyncio.Lock()


def _configured_role_id():
    return (db.get_document("cargos") or {}).get("cargo_entrega_manual")


class ManualDeliveryModal(disnake.ui.Modal):
    def __init__(self, cart_id: str):
        self.cart_id = str(cart_id)
        super().__init__(
            title="Entregar pedido manual",
            custom_id=f"manual_delivery_modal:{self.cart_id}",
            components=[disnake.ui.TextInput(
                label="Produto, código ou instruções de entrega",
                custom_id="delivery_text",
                style=disnake.TextInputStyle.paragraph,
                min_length=1,
                max_length=1800,
            )],
        )

    async def callback(self, inter: disnake.ModalInteraction):
        await inter.response.defer(ephemeral=True)
        try:
            role_id = _configured_role_id()
        except Exception:
            log.exception("Falha ao consultar cargo de entrega cart=%s", self.cart_id)
            await inter.followup.send("Não consegui consultar o cargo de entrega. Tente novamente e consulte os logs se persistir.", ephemeral=True)
            return
        if not inter.guild or not member_has_delivery_role(inter.author, role_id):
            await inter.followup.send("Você precisa do cargo configurado para entregas manuais.", ephemeral=True)
            return
        text = str(inter.text_values.get("delivery_text") or "").strip()
        if not text:
            await inter.followup.send("Informe o conteúdo da entrega.", ephemeral=True)
            return

        # A segunda confirmação usa um lock local e relê o banco. Dois modais
        # enviados juntos não podem reservar o mesmo pedido duas vezes.
        try:
            async with _reservation_lock:
                data = db.get_document("loja_data") or {}
                cart = (data.get("carts") or {}).get(self.cart_id)
                if not cart or str(cart.get("guild_id")) != str(inter.guild.id) or str(cart.get("thread_id")) != self.cart_id:
                    rejection = "Pedido não encontrado neste servidor."
                else:
                    products = db.get_document("loja_products") or {}
                    if not has_manual_items(cart, products):
                        rejection = "Este pedido não contém produto de entrega manual."
                    elif not payment_ready_for_manual_delivery(cart):
                        rejection = "O pagamento ainda não foi confirmado e processado."
                    elif cart.get("manual_delivery_status") in {"processing", "delivered"}:
                        rejection = "A entrega já foi iniciada ou concluída. Confira o histórico do pedido."
                    else:
                        rejection = None
                        # Reservar antes da chamada ao Discord. Em caso de queda,
                        # processing exige revisão humana e impede reenvio cego.
                        cart["manual_delivery_status"] = "processing"
                        cart["manual_delivery_by"] = inter.author.id
                        cart["manual_delivery_started_at"] = datetime.now(timezone.utc).isoformat()
                        data["carts"][self.cart_id] = cart
                        db.save_document("loja_data", data)
            if rejection:
                await inter.followup.send(rejection, ephemeral=True)
                return
        except Exception:
            log.exception("Falha ao reservar entrega manual cart=%s", self.cart_id)
            await inter.followup.send("Não consegui verificar ou reservar este pedido. Consulte os logs e tente novamente.", ephemeral=True)
            return

        destination = "dm"
        try:
            user = await inter.bot.fetch_user(int(cart["user_id"]))
            try:
                message = await user.send(f"📦 **Entrega do pedido** `{cart.get('order_id') or self.cart_id}`\n\n{text}", allowed_mentions=disnake.AllowedMentions.none())
            except disnake.Forbidden:
                thread = inter.guild.get_thread(int(cart["thread_id"]))
                if thread is None or not isinstance(thread, disnake.Thread) or thread.type != disnake.ChannelType.private_thread:
                    raise RuntimeError("DM bloqueada e tópico privado indisponível")
                message = await thread.send(f"📦 **Entrega do pedido de <@{cart['user_id']}>**\n\n{text}", allowed_mentions=disnake.AllowedMentions(users=True, everyone=False, roles=False))
                destination = "private_thread"
        except Exception as exc:
            log.exception("Falha ao enviar entrega manual cart=%s", self.cart_id)
            latest = db.get_document("loja_data") or {}
            current = (latest.get("carts") or {}).get(self.cart_id)
            if current and current.get("manual_delivery_status") == "processing":
                current["manual_delivery_status"] = "pending"
                current["manual_delivery_error"] = type(exc).__name__
                db.save_document("loja_data", latest)
            await inter.followup.send("Não consegui entregar por DM nem no tópico privado. Consulte os logs e tente novamente.", ephemeral=True)
            return

        try:
            latest = db.get_document("loja_data") or {}
            current = (latest.get("carts") or {}).get(self.cart_id)
            if not current:
                raise RuntimeError("carrinho removido após envio")
            current["manual_delivery_status"] = "delivered"
            current["manual_delivery_at"] = datetime.now(timezone.utc).isoformat()
            current["manual_delivery_message_id"] = message.id
            current["manual_delivery_destination"] = destination
            db.save_document("loja_data", latest)
        except Exception:
            log.exception("Entrega enviada, mas registro falhou cart=%s message=%s", self.cart_id, message.id)
            await inter.followup.send("A entrega foi enviada, mas não consegui salvar a confirmação. Avise a equipe; não reenvie o pedido.", ephemeral=True)
            return
        try:
            thread = inter.guild.get_thread(int(cart["thread_id"]))
            if thread:
                await thread.send(f"✅ Entrega manual concluída por {inter.author.mention}. Destino: {'DM' if destination == 'dm' else 'tópico privado'}.")
            from .checkout import _build_approved_checkout_message
            target = await thread.fetch_message(int(cart.get("approved_message_id") or cart.get("cart_message_id"))) if thread else None
            if target and current:
                mode = (db.get_document("custom_mode") or {}).get("mode", "embed")
                embed, components, _ = _build_approved_checkout_message(
                    current, current.get("items") or [], products, False, 1, mode,
                )
                if mode == "embed":
                    await target.edit(embed=embed, components=components)
                else:
                    await target.edit(embed=None, components=components, flags=disnake.MessageFlags(is_components_v2=True))
        except Exception:
            log.exception("Entrega salva, mas não foi possível atualizar painel cart=%s", self.cart_id)
        await inter.followup.send("Entrega registrada e enviada ao cliente.", ephemeral=True)


class ManualDelivery(commands.Cog):
    def __init__(self, bot):
        self.bot = bot

    @commands.Cog.listener("on_button_click")
    async def handle_button(self, inter: disnake.MessageInteraction):
        custom_id = getattr(inter.component, "custom_id", "") or ""
        if not custom_id.startswith("manual_deliver:"):
            return
        cart_id = custom_id.split(":", 1)[1]
        try:
            role_id = _configured_role_id()
            data = db.get_document("loja_data") or {}
        except Exception:
            log.exception("Falha ao consultar pedido para entrega manual cart=%s", cart_id)
            await inter.response.send_message("Não consegui consultar este pedido. Tente novamente e consulte os logs se persistir.", ephemeral=True)
            return
        if not inter.guild or not member_has_delivery_role(inter.author, role_id):
            await inter.response.send_message("Você precisa do cargo configurado para entregas manuais.", ephemeral=True)
            return
        cart = (data.get("carts") or {}).get(cart_id)
        if not cart or str(cart.get("guild_id")) != str(inter.guild.id) or str(cart.get("thread_id")) != cart_id:
            await inter.response.send_message("Pedido não encontrado neste servidor.", ephemeral=True)
            return
        if not payment_ready_for_manual_delivery(cart):
            await inter.response.send_message("O pagamento ainda não foi confirmado e processado.", ephemeral=True)
            return
        if cart.get("manual_delivery_status") in {"processing", "delivered"}:
            await inter.response.send_message("A entrega já foi iniciada ou concluída.", ephemeral=True)
            return
        await inter.response.send_modal(ManualDeliveryModal(cart_id))


def setup(bot):
    bot.add_cog(ManualDelivery(bot))
