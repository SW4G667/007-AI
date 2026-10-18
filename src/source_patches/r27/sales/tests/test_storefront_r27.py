"""Regras que não dependem de uma conexão Discord real."""

import io
import unittest

from PIL import Image

from modules.loja.cart.manual_rules import (
    has_manual_items,
    member_has_delivery_role,
    payment_ready_for_manual_delivery,
)
from modules.loja.products.product.storefront import (
    automatic_delivery_emoji,
    button_label,
    is_automatic_delivery,
    options_hint,
)
from functions.receipt_generator import ReceiptGenerator


class StorefrontR27Tests(unittest.TestCase):
    def test_automatic_marker_uses_available_green_asset(self):
        emoji = automatic_delivery_emoji({
            "raioverde": "<:raioverde:123456789012345678>",
            "green": "<:green:123456789012345679>",
        })
        self.assertEqual(emoji, "<:raioverde:123456789012345678>")
        self.assertEqual(automatic_delivery_emoji({"raioverde": "broken"}), "🟢")
        self.assertFalse(is_automatic_delivery("manual"))

    def test_default_option_hint_is_exact_and_only_rendered(self):
        label = button_label("Comprar", 2)
        self.assertEqual(label, "Ver opções")
        self.assertEqual(options_hint(label), 'Clique no botão "Ver opções" para ver as variações disponíveis.')

    def test_manual_delivery_requires_approved_payment_and_role(self):
        cart = {"items": [{"product_id": "nitro"}], "status": "approved"}
        products = {"nitro": {"info": {"delivery_type": "manual"}}}
        self.assertTrue(has_manual_items(cart, products))
        self.assertFalse(payment_ready_for_manual_delivery(cart))
        cart["approval_processed_at"] = 123
        self.assertTrue(payment_ready_for_manual_delivery(cart))
        cart["status"] = "processing_approval"
        self.assertFalse(payment_ready_for_manual_delivery(cart))
        member = type("Member", (), {"roles": [type("Role", (), {"id": 456})()]})()
        self.assertTrue(member_has_delivery_role(member, "456"))
        self.assertFalse(member_has_delivery_role(member, "789"))
        self.assertFalse(member_has_delivery_role(member, None))

    def test_custom_receipt_background_and_avatar_are_rendered(self):
        picture = io.BytesIO()
        Image.new("RGB", (120, 120), (200, 40, 60)).save(picture, format="PNG")
        png = picture.getvalue()
        receipt = ReceiptGenerator().generate_receipt(
            user_name="Cliente", user_handle="cliente", items=[{"product_name": "Plano", "quantity": 1, "price": 5.11}],
            total_price=5.11, guild_name="Loja", background_image=png,
            user_avatar_image=png, guild_icon_image=png,
        )
        with Image.open(receipt) as rendered:
            self.assertEqual(rendered.size, (720, 390))
            self.assertEqual(rendered.format, "PNG")


if __name__ == "__main__":
    unittest.main()
