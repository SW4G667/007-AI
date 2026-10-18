"""Aprovação, cargo e duplicidade da entrega manual sem chamadas externas."""

import copy
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from modules.loja.cart.manual_delivery import ManualDeliveryModal


class ManualDeliveryR27Tests(unittest.IsolatedAsyncioTestCase):
    async def test_paid_order_is_delivered_once(self):
        records = {
            "cargos": {"cargo_entrega_manual": 55},
            "loja_products": {"product": {"info": {"delivery_type": "manual"}}},
            "loja_data": {"carts": {"123": {
                "guild_id": 9, "thread_id": 123, "user_id": 44,
                "items": [{"product_id": "product"}],
                "status": "approved", "approval_processed_at": 100,
            }}},
        }

        def get_document(name):
            return copy.deepcopy(records.get(name, {}))

        def save_document(name, value):
            records[name] = copy.deepcopy(value)

        buyer = SimpleNamespace(send=AsyncMock(return_value=SimpleNamespace(id=999)))
        bot = SimpleNamespace(fetch_user=AsyncMock(return_value=buyer))
        guild = SimpleNamespace(id=9, get_thread=lambda _id: None)
        actor = SimpleNamespace(id=12, roles=[SimpleNamespace(id=55)])

        def interaction():
            return SimpleNamespace(
                guild=guild, author=actor, bot=bot,
                text_values={"delivery_text": "Código entregue"},
                response=SimpleNamespace(defer=AsyncMock()),
                followup=SimpleNamespace(send=AsyncMock()),
            )

        with patch("modules.loja.cart.manual_delivery.db.get_document", side_effect=get_document), \
             patch("modules.loja.cart.manual_delivery.db.save_document", side_effect=save_document):
            first = interaction()
            await ManualDeliveryModal("123").callback(first)
            self.assertEqual(records["loja_data"]["carts"]["123"]["manual_delivery_status"], "delivered")
            self.assertEqual(buyer.send.await_count, 1)

            second = interaction()
            await ManualDeliveryModal("123").callback(second)
            self.assertEqual(buyer.send.await_count, 1)
            self.assertIn("já foi iniciada ou concluída", second.followup.send.await_args.args[0])


if __name__ == "__main__":
    unittest.main()
