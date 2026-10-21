"""Testa a vitrine pública distribuída sem iniciar um bot Discord."""
import ast
import unittest
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZipFile

import disnake


SOURCE = Path(__file__).resolve().parents[1] / "src/sources/SAFE-BOT-VENDAS-NORMAL.zip"


def archived_method(filename, classname, method_name, namespace):
    with ZipFile(SOURCE) as archive:
        tree = ast.parse(archive.read(filename).decode("utf-8"))
    original = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == classname)
    method = next(node for node in original.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == method_name)
    isolated = ast.fix_missing_locations(ast.Module(body=[ast.ClassDef(
        name=classname, bases=[], keywords=[], body=[method], decorator_list=[]
    )], type_ignores=[]))
    exec(compile(isolated, filename, "exec"), namespace)
    return getattr(namespace[classname], method_name)


def text_values(components):
    values = []

    def walk(item):
        if isinstance(item, dict):
            if item.get("type") == 10:
                values.append(item.get("content", ""))
            for child in item.get("components", []):
                walk(child)
        elif isinstance(item, list):
            for child in item:
                walk(child)

    walk([component.to_component_dict() for component in components])
    return values


class SubtextStorefrontTests(unittest.TestCase):
    def test_public_product_text_can_be_read_normally_or_as_subtext(self):
        ns = {
            "disnake": disnake,
            "db": SimpleNamespace(get_document=lambda _key: {}),
            "StockManager": SimpleNamespace(get_available_stock=lambda *_: 0),
            "selectable_fields": lambda *_args, **_kwargs: {},
            "product_emoji": lambda _info: "",
            "storefront_visibility": lambda *_: (False, False),
            "banner_position": lambda _: "bottom",
            "is_automatic_delivery": lambda _: False,
            "product_accent": lambda *_: None,
            "storefront_button_label": lambda *_: "Comprar",
            "purchase_button_emoji": lambda *_: "🛒",
            "options_hint": lambda _: "-# Selecione uma opção",
            "wrap_text": lambda text, **_: text,
            "emoji": SimpleNamespace(db={}),
            "Decimal": __import__("decimal").Decimal,
            "InvalidOperation": __import__("decimal").InvalidOperation,
        }
        render = archived_method("modules/loja/products/product/send.py", "SendProduct", "_build_container", ns)
        renderer = ns["SendProduct"]()
        renderer._is_valid_image_url = lambda _: False
        renderer._format_price = lambda _: "R$ 0,00"
        base = {"name": "Teste", "info": {"description": "Descrição visível", "footer": "Rodapé", "delivery_type": "manual"}}
        for enabled in (True, False):
            product = {**base, "info": {**base["info"], "display_preferences": {"show_subtext": enabled}}}
            lines = text_values(render(renderer, product, product_id="123"))
            prefix = "-# " if enabled else ""
            self.assertIn(prefix + "Descrição visível", lines)
            self.assertIn(prefix + "Rodapé", lines)
            self.assertIn(prefix + "Cadastre uma opção para habilitar compras", lines)

    def test_preference_button_is_valid_in_components_v2(self):
        product = {"name": "Teste", "info": {"display_preferences": {"show_subtext": False}}}
        emoji = SimpleNamespace(s0="V", s1="A", s2="L", s3="T", s4="R", s5="E", s6="X", s7="", s8="",
                                information="ℹ️", dollar="💰", on="✅", off="❌", back="↩️", wrong="❌")
        ns = {"disnake": disnake, "get_product": lambda _: product, "safe_textdisplay": lambda value, _: value,
              "container_kwargs_for_product": lambda _: {}, "emoji": emoji}
        panel = archived_method("modules/loja/products/product/edit.py", "PreferencesPanel", "_panel_components", ns)
        payload = panel(SimpleNamespace(), "123")
        components = [component.to_component_dict() for component in payload["components"]]
        self.assertIn("Desativado", str(components))
        self.assertIn("Loja_EditarProduto_Pref_Subtext:123", str(components))


if __name__ == "__main__":
    unittest.main()
