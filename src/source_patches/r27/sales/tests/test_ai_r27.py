"""Fallback entre provedores e bloqueio pelo Manager sem rede."""

import unittest
from unittest.mock import AsyncMock, patch

from functions import ai_api


class AIR27Tests(unittest.IsolatedAsyncioTestCase):
    async def test_http_429_uses_next_configured_key(self):
        cfg = {"enabled": True, "openai_api_key_1": "test-key-one", "openai_api_key_2": "test-key-two"}
        calls = AsyncMock(side_effect=[
            ("", "Cota esgotada (HTTP 429)", "cota", 429),
            ("Resposta válida", "gpt-4.1-mini", "", 200),
        ])
        with patch.object(ai_api, "_config", return_value=cfg), \
             patch.object(ai_api, "_call_provider", calls), \
             patch.object(ai_api, "_COOLDOWN_UNTIL", {}):
            answer, details = await ai_api.chamar_ia_detalhada("Olá")
        self.assertEqual(answer, "Resposta válida")
        self.assertTrue(details["ok"])
        self.assertEqual(details["provider"], "OpenAI 2")
        self.assertEqual(calls.await_count, 2)

    async def test_manager_off_blocks_calls_without_erasing_keys(self):
        cfg = {"enabled": False, "manager_disabled": True, "openai_api_key_1": "saved-key"}
        with patch.object(ai_api, "_config", return_value=cfg), \
             patch.object(ai_api, "_call_provider", AsyncMock()) as call:
            answer, details = await ai_api.chamar_ia_detalhada("Olá")
        self.assertFalse(answer)
        self.assertIn("Manager", details["errors"][0])
        call.assert_not_awaited()
        self.assertEqual(cfg["openai_api_key_1"], "saved-key")


if __name__ == "__main__":
    unittest.main()
