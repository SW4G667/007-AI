"""Regressões do instalador incremental R54, sem tocar no Manager real."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory
from io import BytesIO
import json
import unittest
from zipfile import ZipFile


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "apply-r54.py"
spec = spec_from_file_location("apply_r54", SCRIPT)
installer = module_from_spec(spec)
spec.loader.exec_module(installer)


def make_patch(path: Path, files: dict[str, bytes]):
    manifest = {
        "revision": "R54",
        "kind": "patch-code-only",
        "files": {name: installer.digest(content) for name, content in files.items()},
    }
    with ZipFile(path, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
        archive.writestr(installer.MANIFEST, json.dumps(manifest))


class R54InstallerTests(unittest.TestCase):
    def test_install_idempotence_and_rollback_preserve_state(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            root, backup = base / "manager", base / "backup"
            (root / "src").mkdir(parents=True)
            (root / "databases").mkdir()
            original = b"module.exports = 'antes';\n"
            (root / "src" / "example.js").write_bytes(original)
            state = {".env": b"SECRET=preserved\n", "config.json": b'{"ok":true}\n',
                     "databases/InfoApps.json": b'{"orders":[1]}\n'}
            for name, content in state.items():
                (root / name).write_bytes(content)
            patch = base / "patch.zip"
            files = {"src/example.js": b"module.exports = 'depois';\n",
                     "tests/new.test.cjs": b"'use strict';\n"}
            make_patch(patch, files)
            installer.install(root, patch, backup)
            self.assertEqual((root / "src/example.js").read_bytes(), files["src/example.js"])
            self.assertEqual((root / "tests/new.test.cjs").read_bytes(), files["tests/new.test.cjs"])
            self.assertIn("já instalado", installer.install(root, patch, backup))
            for name, content in state.items():
                self.assertEqual((root / name).read_bytes(), content)
            installer.rollback(root, backup)
            self.assertEqual((root / "src/example.js").read_bytes(), original)
            self.assertFalse((root / "tests/new.test.cjs").exists())
            for name, content in state.items():
                self.assertEqual((root / name).read_bytes(), content)

    def test_rejects_private_files_and_parent_traversal(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            for name in (".env", "databases/InfoApps.json", "../outside.txt"):
                with self.subTest(name=name):
                    patch = base / "patch.zip"
                    make_patch(patch, {name: b"private"})
                    with self.assertRaises(ValueError):
                        installer.load_patch(patch)

    def test_rollback_refuses_to_overwrite_changes_after_install(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            root, backup = base / "manager", base / "backup"
            root.mkdir()
            (root / "source.js").write_bytes(b"old")
            patch = base / "patch.zip"
            make_patch(patch, {"source.js": b"new"})
            installer.install(root, patch, backup)
            (root / "source.js").write_bytes(b"operator changes")
            with self.assertRaisesRegex(ValueError, "Arquivo alterado"):
                installer.rollback(root, backup)

    def test_rejects_unsafe_nested_bot_zip(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            nested = BytesIO()
            with ZipFile(nested, "w") as archive:
                archive.writestr("../outside.py", b"unsafe")
            patch = base / "patch.zip"
            make_patch(patch, {"src/sources/bot.zip": nested.getvalue()})
            with self.assertRaisesRegex(ValueError, "pacote de bot"):
                installer.load_patch(patch)

    def test_refuses_backup_inside_manager(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            root = base / "manager"
            root.mkdir()
            patch = base / "patch.zip"
            make_patch(patch, {"src/example.js": b"safe"})
            with self.assertRaisesRegex(ValueError, "fora do Manager"):
                installer.install(root, patch, root / "backups" / "r54")


if __name__ == "__main__":
    unittest.main()
