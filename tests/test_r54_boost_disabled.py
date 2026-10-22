"""Regression checks for disabling the legacy personal-token Boost flow."""

import ast
import asyncio
import unittest
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZipFile

import disnake


SOURCE = Path(__file__).resolve().parents[1] / "src/sources/SAFE-BOT-VENDAS-NORMAL.zip"


def archived_method(path, class_name, method_name, namespace):
    with ZipFile(SOURCE) as archive:
        tree = ast.parse(archive.read(path).decode("utf-8"))
    owner = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == class_name)
    method = next(node for node in owner.body if isinstance(node, ast.AsyncFunctionDef) and node.name == method_name)
    method.decorator_list = []
    isolated = ast.fix_missing_locations(ast.Module(body=[ast.ClassDef(
        name=class_name, bases=[], keywords=[], body=[method], decorator_list=[]
    )], type_ignores=[]))
    exec(compile(isolated, path, "exec"), namespace)
    return getattr(namespace[class_name], method_name)


class BoostDisabledTests(unittest.TestCase):
    def test_submission_returns_without_network_or_account_tokens(self):
        ns = {"BOOST_UNAVAILABLE": "Integração indisponível"}
        send = archived_method("commands/extensions/boost.py", "BoostCommands", "_send_boost_request", ns)
        result = asyncio.run(send(object(), ["SECRET"], "discord.gg/example"))
        self.assertEqual(result["success"], False)
        self.assertEqual(result["status_code"], 503)
        self.assertNotIn("SECRET", str(result))

    def test_new_purchase_is_blocked_without_creating_a_charge(self):
        ns = {"disnake": disnake}
        create = archived_method("modules/settings/extensions/cog.py", "ExtensionsPanel", "_create_boost_payment", ns)
        sent = []

        class Subject:
            async def _safe_response_send(self, _inter, content, **options):
                sent.append((content, options))

        asyncio.run(create(Subject(), SimpleNamespace(author=SimpleNamespace(id=123))))
        self.assertEqual(len(sent), 1)
        self.assertIn("nenhuma cobrança nova", sent[0][0])
        self.assertTrue(sent[0][1]["ephemeral"])

    def test_old_token_modal_does_not_read_or_save_submitted_value(self):
        calls = []

        async def unavailable(_inter):
            calls.append("rejected")

        ns = {"_boost_unavailable": unavailable, "disnake": disnake}
        process = archived_method("modules/settings/extensions/boost/cog.py", "BoostExtension", "_process_add_stock", ns)
        submitted = SimpleNamespace(text_values={"tokens": "PERSONAL-TOKEN"})
        asyncio.run(process(object(), submitted))
        self.assertEqual(calls, ["rejected"])

    def test_startup_does_not_connect_to_legacy_boost_bridge(self):
        with ZipFile(SOURCE) as archive:
            text = archive.read("events/on_ready.py").decode("utf-8")
            legacy_event = archive.read("events/boost_websocket_ready.py").decode("utf-8")
        self.assertNotIn("asyncio.create_task(self._initialize_boost_websocket())", text)
        self.assertNotIn("get_websocket_manager", legacy_event)

    def test_payment_manager_rejects_boost_before_gateway_call(self):
        with ZipFile(SOURCE) as archive:
            tree = ast.parse(archive.read("modules/settings/extensions/subscription_manager.py"))
        method = next(node for node in tree.body if isinstance(node, ast.AsyncFunctionDef) and node.name == "create_payment")
        isolated = ast.fix_missing_locations(ast.Module(body=[method], type_ignores=[]))
        namespace = {}
        exec(compile(isolated, "subscription_manager.py", "exec"), namespace)
        result = asyncio.run(namespace["create_payment"]("boost", "123"))
        self.assertFalse(result["success"])
        self.assertIn("indisponível", result["error"])

    def test_legacy_panels_have_no_token_instructions_or_exports(self):
        with ZipFile(SOURCE) as archive:
            panel = archive.read("modules/settings/extensions/boost/cog.py").decode("utf-8")
            command = archive.read("commands/extensions/boost.py").decode("utf-8")
        self.assertNotIn("Token Checker", panel)
        self.assertNotIn("stock.json", panel)
        self.assertNotIn("stock.json", command)
        self.assertNotIn("aiohttp", command)


if __name__ == "__main__":
    unittest.main()
