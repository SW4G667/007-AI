"""Offline regression checks for the customer's published product and private delivery."""

import ast
import io
import re
import unittest
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, List, Optional
from zipfile import ZipFile

import disnake


SOURCE = Path(__file__).resolve().parents[1] / "src/sources/SAFE-BOT-VENDAS-NORMAL.zip"


def archived_class_method(path, classname, method_name, namespace):
    with ZipFile(SOURCE) as archive:
        tree = ast.parse(archive.read(path).decode("utf-8"))
    cls = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == classname)
    method = next(node for node in cls.body if isinstance(node, ast.FunctionDef) and node.name == method_name)
    isolated = ast.fix_missing_locations(ast.Module(body=[ast.ClassDef(
        name=classname, bases=[], keywords=[], body=[method], decorator_list=[]
    )], type_ignores=[]))
    exec(compile(isolated, path, "exec"), namespace)
    return getattr(namespace[classname], method_name)


def archived_functions(path, names, namespace):
    with ZipFile(SOURCE) as archive:
        tree = ast.parse(archive.read(path).decode("utf-8"))
    selected = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
    exec(compile(ast.fix_missing_locations(ast.Module(body=selected, type_ignores=[])), path, "exec"), namespace)
    return namespace


class SalesVisualTests(unittest.TestCase):
    def test_normal_embed_removes_saved_rule_and_variation_counter(self):
        ns = {
            "disnake": disnake, "re": re, "Decimal": Decimal,
            "InvalidOperation": InvalidOperation,
            "db": SimpleNamespace(get_document=lambda _: {}),
            "StockManager": SimpleNamespace(get_available_stock=lambda *_: 1),
            "selectable_fields": lambda *_args, **_kwargs: {
                "a": {"price": "5.00"}, "b": {"price": "10.00"},
            },
            "product_emoji": lambda _: "", "product_accent": lambda *_: None,
            "storefront_visibility": lambda *_: (True, True),
            "is_automatic_delivery": lambda _: False,
            "banner_position": lambda _: "bottom",
            "wrap_text": lambda text, **_: text,
            "emoji": SimpleNamespace(dollar="💰"),
        }
        render = archived_class_method("modules/loja/products/product/send.py", "SendProduct", "_build_legacy_embed", ns)
        renderer = ns["SendProduct"]()
        renderer._format_price = lambda value: f"R$ {Decimal(value):.2f}".replace(".", ",")
        renderer._is_valid_image_url = lambda _: False
        guild = SimpleNamespace(name="Minha Loja", icon=None)
        product = {"name": "Teste", "info": {
            "description": "Oferta especial\n____________\nBoa compra!",
            "delivery_type": "manual", "display_preferences": {"show_options": True, "show_sales": False},
        }}
        embed = render(renderer, product, guild, product_id="test")
        self.assertEqual(embed.description, "Oferta especial\nBoa compra!")
        self.assertNotIn("Variações", [field.name for field in embed.fields])
        self.assertIn("Selecione uma opção", str(embed.fields))

    def test_private_delivery_has_reference_sections_and_copy_source(self):
        def document(name):
            if name == "custom_colors":
                return {"primary": "#5865F2"}
            if name == "loja_products":
                return {"p1": {"messages": [{"guild_id": 123, "channel_id": 456, "message_id": 789}]}}
            return {}

        ns = {
            "disnake": disnake, "io": io, "re": re, "datetime": datetime,
            "List": List, "Optional": Optional,
            "_CUSTOM_EMOJI": re.compile(r"<a?:[A-Za-z0-9_]{2,32}:[0-9]{15,22}>"),
            "emoji": SimpleNamespace(gift="<:gift:123456789012345678>"),
            "db": SimpleNamespace(get_document=document),
        }
        archived_functions("modules/loja/cart/delivery.py", {
            "_delivery_icon", "_create_stock_file", "_format_brl", "_discord_length",
            "_truncate_discord", "_cart_name", "_product_publication_url", "_delivery_message",
        }, ns)
        embed, attachment, rows = ns["_delivery_message"](
            user_id=42, product_name="Robux Premium", campo_name="Mensal", quantity=1,
            items=["PRIVATE-CODE"], instructions=None, product_id="p1", campo_id="c1",
            guild=SimpleNamespace(id=123, name="Loja"), order_id="SA-123", paid_amount="5.00",
        )
        self.assertTrue(embed.title.startswith("<:gift:123456789012345678>"))
        self.assertEqual([field.name for field in embed.fields], ["Carrinho", "Valor pago", "SEU PRODUTO ABAIXO"])
        self.assertEqual(embed.fields[1].value, "`R$ 5,00`")
        self.assertEqual(embed.fields[2].value, "PRIVATE-CODE")
        self.assertIsNone(attachment)
        self.assertEqual([button.label for button in rows[0].children], [
            "Copiar produto entregue", "Avisar reposição", "Comprar novamente",
        ])

        copy_ns = {}
        archived_functions("modules/loja/cart/copy_handler.py", {"_text_components", "_delivered_content"}, copy_ns)
        self.assertEqual(copy_ns["_delivered_content"](SimpleNamespace(embeds=[embed], components=[])), "PRIVATE-CODE")

    def test_receipt_uses_historical_name_before_current_catalog(self):
        current = {"id1": {"name": "Novo nome"}}
        ns = {"db": SimpleNamespace(get_document=lambda _: current)}
        archived_functions("modules/loja/cart/receipt_renderer.py", {"_product_name"}, ns)
        name = ns["_product_name"]
        order = {"product_id": "id1", "product_name": "Nome antigo 🌟"}
        self.assertEqual(name(order), "Nome antigo 🌟")
        current.clear()
        self.assertEqual(name(order), "Nome antigo 🌟")
        self.assertEqual(name({"product_id": "id1", "product_name": "id1"}), "Produto")

    def test_cart_snapshot_feeds_receipt_event_after_catalog_change(self):
        ns = {"Decimal": Decimal, "ROUND_HALF_UP": ROUND_HALF_UP, "Any": Any}
        archived_functions("modules/loja/cart/checkout.py", {
            "_money", "_cart_item_snapshot", "_receipt_event_items",
        }, ns)
        first = ns["_cart_item_snapshot"]("p1", "c1", "Nome antigo 🌟", "Mensal", 1, "5.00")
        second = ns["_cart_item_snapshot"]("p2", "c2", "Créditos 💜", "Pacote", 2, "7.50")
        catalog = {"p1": {"name": "Nome novo", "campos": {"c1": {"name": "Anual"}}}}
        event = ns["_receipt_event_items"]([first, second], catalog)
        self.assertEqual([row["product_name"] for row in event], ["Nome antigo 🌟", "Créditos 💜"])
        self.assertEqual([row["campo_name"] for row in event], ["Mensal", "Pacote"])
        catalog.clear()
        self.assertEqual(ns["_receipt_event_items"]([first], catalog)[0]["product_name"], "Nome antigo 🌟")


if __name__ == "__main__":
    unittest.main()
