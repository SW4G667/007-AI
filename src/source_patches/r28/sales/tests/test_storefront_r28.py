"""Layout único da vitrine e migração dos modos antigos."""

import copy
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from modules.loja.products.product.edit import sync_product_messages_silently
from modules.loja.products.product.send import SendProduct
from modules.loja.products.product.storefront import PUBLIC_LAYOUT_MODE, is_current_public_layout


class StorefrontLayoutR28Tests(unittest.TestCase):
    def test_inside_and_outside_now_render_the_same_single_card(self):
        product = {
            "name": "Ultra Pack",
            "info": {
                "description": "Servidor com mais de 400 canais.\nAcesso vitalício.",
                "delivery_type": "automatic",
                "banner": "https://cdn.discordapp.com/attachments/1/2/banner.png",
                "hex_color": "#ff6500",
                "buy_button": {},
            },
            "campos": {"complete": {"name": "Completo", "price": 5.11}},
        }
        with patch("modules.loja.products.product.send.selectable_fields", return_value=product["campos"]):
            sender = SendProduct(None)
            outside = [item.to_component_dict() for item in sender._build_container(product, False, "ultra")]
            inside = [item.to_component_dict() for item in sender._build_container(product, True, "ultra")]
        self.assertEqual(outside, inside)
        self.assertEqual(len(inside), 1)
        rendered = str(inside)
        self.assertIn("Entrega Automática!", rendered)
        self.assertIn('Clique no botão "Ver opções" para ver as variações disponíveis.', rendered)
        self.assertIn("banner.png", rendered)

    def test_manual_product_has_no_automatic_badge(self):
        product = {
            "name": "Entrega pelo suporte",
            "info": {"delivery_type": "manual", "description": "Enviado pela equipe."},
            "campos": {"one": {"name": "Plano", "price": 1}},
        }
        with patch("modules.loja.products.product.send.selectable_fields", return_value=product["campos"]):
            rendered = str([item.to_component_dict() for item in SendProduct(None)._build_container(product, True, "manual")])
        self.assertNotIn("Entrega Automática!", rendered)
        self.assertTrue(is_current_public_layout(PUBLIC_LAYOUT_MODE))
        self.assertFalse(is_current_public_layout("legacy"))


class StorefrontMigrationR28Tests(unittest.IsolatedAsyncioTestCase):
    async def test_legacy_message_is_replaced_and_record_is_updated(self):
        storage = {
            "p1": {
                "name": "Produto",
                "info": {"delivery_type": "manual"},
                "campos": {"c1": {"name": "Opção", "price": 2}},
                "messages": [{"message_id": 10, "channel_id": 20, "guild_id": 30, "mode": "legacy"}],
            }
        }
        old_message = SimpleNamespace(delete=AsyncMock())
        replacement = SimpleNamespace(id=11, delete=AsyncMock())
        channel = SimpleNamespace(fetch_message=AsyncMock(return_value=old_message), send=AsyncMock(return_value=replacement))
        guild = SimpleNamespace(get_channel=lambda _id: channel)
        bot = SimpleNamespace(
            get_guild=lambda _id: guild,
            get_channel=lambda _id: channel,
            fetch_channel=AsyncMock(return_value=channel),
        )

        def load():
            return copy.deepcopy(storage)

        def save(value):
            storage.clear()
            storage.update(copy.deepcopy(value))

        with patch("modules.loja.products.product.edit.get_products", side_effect=load), \
             patch("modules.loja.products.product.edit.save_products", side_effect=save), \
             patch.object(SendProduct, "_build_container", return_value=[SimpleNamespace()]):
            result = await sync_product_messages_silently(bot, "p1")

        self.assertEqual(result, {"updated": 1, "replaced": 1, "failed": 0})
        self.assertEqual(storage["p1"]["messages"][0]["message_id"], 11)
        self.assertEqual(storage["p1"]["messages"][0]["mode"], PUBLIC_LAYOUT_MODE)
        old_message.delete.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
