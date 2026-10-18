"""Exercita a lógica real de intenção do modelo de vendas sem iniciar Discord."""

import ast
import re
import unittest
import unicodedata
from pathlib import Path


SOURCE = Path(__file__).resolve().parents[1] / "src" / "sources" / "SAFE-BOT-VENDAS-NORMAL.zip"


def load_intent_class(source):
    tree = ast.parse(source)
    names = {"AI_KEYWORDS", "AI_COMPLETE_SYSTEMS"}
    methods = {"_normalize_ai_text", "_ai_scores", "_only_middleman", "_middleman_plan_looks_wrong", "_ai_wants_complete", "_append_unique", "_infer_ai_systems", "_fallback_role_ideas", "_fallback_ai_plan"}
    body = [node for node in tree.body if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in names for t in node.targets)]
    original = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "AutoSetupPanel")
    selected = [node for node in original.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in methods]
    klass = ast.ClassDef(name="Intent", bases=[], keywords=[], body=selected, decorator_list=[])
    module = ast.fix_missing_locations(ast.Module(body=body + [klass], type_ignores=[]))
    import json
    namespace = {"re": re, "unicodedata": unicodedata, "json": json}
    exec(compile(module, "auto_setup_intent", "exec"), namespace)
    return namespace["Intent"]()


class IntentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from zipfile import ZipFile
        with ZipFile(SOURCE) as archive:
            cls.intent = load_intent_class(archive.read("commands/admin/auto_setup.py").decode())

    def test_middleman_request_stays_middleman(self):
        scores = self.intent._ai_scores("servidor de mm")
        self.assertTrue(scores["middleman"])
        self.assertFalse(scores["loja"] or scores["vendas"])
        self.assertEqual(self.intent._infer_ai_systems({"systems": ["stock", "community"]}, "servidor de mm", "", scores), ["middleman", "security"])
        plan = self.intent._fallback_ai_plan("servidor de mm", "", scores)
        self.assertIn("ai_intermediacao", {item["key"] for item in plan["categories"]})
        self.assertIn("ai_painel_mm", {item["key"] for item in plan["channels"]})
        self.assertNotIn("stock", plan["systems"])

    def test_payment_and_complete_do_not_turn_mm_into_shop_or_everything(self):
        prompt = "servidor de mm completo com pix e cliente"
        scores = self.intent._ai_scores(prompt)
        self.assertFalse(self.intent._ai_wants_complete(self.intent._normalize_ai_text(prompt)))
        self.assertEqual(self.intent._infer_ai_systems({}, prompt, "", scores), ["middleman", "security"])

    def test_mm_abbreviation_needs_word_boundary(self):
        self.assertEqual(self.intent._ai_scores("servidor para commerce")["middleman"], 0)

    def test_wrong_ai_json_is_rejected_for_middleman(self):
        self.assertTrue(self.intent._middleman_plan_looks_wrong({"label": "Loja", "systems": ["stock"]}))
        self.assertTrue(self.intent._middleman_plan_looks_wrong({"label": "Middleman", "channels": [{"label": "estoque"}]}))
        self.assertFalse(self.intent._middleman_plan_looks_wrong({"label": "Middleman", "systems": ["middleman"], "channels": [{"label": "abrir-mm"}]}))


if __name__ == "__main__":
    unittest.main()
