"""Checks that configured legacy AI keys work while an explicit off stays off."""

import ast
import unittest
import tempfile
from pathlib import Path
from zipfile import ZipFile


SOURCE = Path(__file__).resolve().parents[1] / "src" / "sources" / "SAFE-BOT-VENDAS-NORMAL.zip"


class FakeDb:
    def __init__(self, data):
        self.data = data.copy()
        self.saved = 0

    def get_document(self, _):
        return self.data.copy()

    def save_document(self, _, data):
        self.data = data.copy()
        self.saved += 1


def load_config(db):
    with ZipFile(SOURCE) as archive:
        tree = ast.parse(archive.read("functions/ai_api.py").decode())
    methods = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in {"_clean", "_clean_key", "_first_key", "_config"}]
    module = ast.fix_missing_locations(ast.Module(body=methods, type_ignores=[]))
    namespace = {"db": db, "Any": object, "Path": Path, "__file__": str(Path(tempfile.gettempdir()) / "r45-no-runtime" / "functions" / "ai_api.py")}
    exec(compile(module, "functions/ai_api.py", "exec"), namespace)
    return namespace["_config"]


class AIActivationTests(unittest.TestCase):
    def test_legacy_key_is_activated_once(self):
        db = FakeDb({"enabled": False, "openai_api_key_1": "fake-key"})
        config = load_config(db)
        self.assertTrue(config()["enabled"])
        self.assertTrue(db.data["ai_activation_migrated"])
        self.assertEqual(db.saved, 1)
        config()
        self.assertEqual(db.saved, 1)

    def test_explicit_off_is_respected(self):
        db = FakeDb({"enabled": False, "openai_api_key_1": "fake-key", "ai_activation_migrated": True})
        self.assertFalse(load_config(db)()["enabled"])
        self.assertEqual(db.saved, 0)


if __name__ == "__main__":
    unittest.main()
