import importlib.util
import sys
import tempfile
import types
import pathlib
import os
import json
import asyncio
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]

class BannerTest(unittest.TestCase):
    def test_empty_custom_and_manager_banner(self):
        local = {}
        sys.modules['aiohttp'] = types.SimpleNamespace()
        sys.modules['disnake'] = types.SimpleNamespace(File=type('File', (), {}))
        sys.modules['functions'] = types.ModuleType('functions')
        sys.modules['functions.database'] = types.SimpleNamespace(database=types.SimpleNamespace(get_document=lambda _: local))
        spec = importlib.util.spec_from_file_location('panel_image', ROOT/'src/templates/sales-panel/commands/admin/painel/image.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        before = os.getcwd()
        with tempfile.TemporaryDirectory() as directory:
            os.chdir(directory)
            try:
                self.assertEqual(module.configured_banner(), '')
                self.assertIsNone(asyncio.run(module.load_panel_image_file()))
                pathlib.Path('manager_runtime.json').write_text(json.dumps({'panel_banner':'https://example.org/banner.png'}))
                self.assertEqual(module.configured_banner(), 'https://example.org/banner.png')
                local['url'] = ''
                self.assertIsNone(asyncio.run(module.load_panel_image_file()))
                local['url'] = 'https://example.org/custom.png'
                self.assertEqual(module.configured_banner(), local['url'])
            finally:
                os.chdir(before)
        for path in (ROOT/'src/templates/sales-panel').rglob('*.py'):
            compile(path.read_text(), str(path), 'exec')

if __name__ == '__main__': unittest.main()
