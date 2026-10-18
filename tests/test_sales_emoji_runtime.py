"""Regression tests for custom emoji refresh and Discord upload throttling."""

import ast
import asyncio
import base64
import io
import os
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile


SOURCE = Path(__file__).resolve().parents[1] / "src" / "sources" / "SAFE-BOT-VENDAS-NORMAL.zip"


def extract(filename, names, namespace):
    with ZipFile(SOURCE) as archive:
        tree = ast.parse(archive.read(filename).decode())
    body = [node for node in tree.body if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in names]
    module = ast.fix_missing_locations(ast.Module(body=body, type_ignores=[]))
    exec(compile(module, filename, "exec"), namespace)
    return namespace


class EmojiRefreshTests(unittest.TestCase):
    def test_reload_reads_new_ids_even_when_generic_cache_is_stale(self):
        current = {"cart": "🛒"}
        namespace = extract("functions/emoji.py", {"emoji", "reload_emoji_class"}, {"load_emojis": lambda: current.copy()})
        self.assertEqual(namespace["emoji"].cart, "🛒")
        current["cart"] = "<:cart:123456789012345678>"
        namespace["reload_emoji_class"]()
        self.assertEqual(namespace["emoji"].cart, current["cart"])


class FakeResponse:
    def __init__(self, status, payload, headers=None):
        self.status, self.payload, self.headers = status, payload, headers or {}

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False

    async def json(self, **_):
        return self.payload

    async def text(self):
        return str(self.payload)


class FakeSession:
    def __init__(self):
        self.responses = [FakeResponse(429, {"retry_after": 0.01}), FakeResponse(201, {"id": "123456789012345678"})]
        self.calls = 0

    def post(self, *_args, **_kwargs):
        self.calls += 1
        return self.responses.pop(0)


class EmojiUploadTests(unittest.IsolatedAsyncioTestCase):
    async def test_429_is_retried_without_losing_the_emoji(self):
        class FastAsyncio:
            @staticmethod
            async def to_thread(fn, *args):
                return fn(*args)

            @staticmethod
            async def sleep(_):
                pass

        namespace = extract("functions/emojis/upload.py", {"upload_emoji_async", "emoji_image_payload"}, {
            "os": os, "base64": base64, "io": io, "asyncio": FastAsyncio,
            "EmojiAuthError": type("EmojiAuthError", (Exception,), {}),
        })
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cart.png"
            path.write_bytes(b"small image")
            session = FakeSession()
            emoji_id = await namespace["upload_emoji_async"](session, "cart", str(path), "app", "fake-token")
        self.assertEqual(emoji_id, "123456789012345678")
        self.assertEqual(session.calls, 2)


if __name__ == "__main__":
    unittest.main()
