"""Contract tests for the LofyPay client shipped inside the sales template."""

import ast
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile


SOURCE = Path(__file__).resolve().parents[1] / "src/sources/SAFE-BOT-VENDAS-NORMAL.zip"


class FakeDatabase:
    def __init__(self, entry):
        self.entry = entry

    def get_document(self, name):
        assert name == "payment_configs"
        return {"lofypay": self.entry}


def load_client(entry):
    with ZipFile(SOURCE) as archive:
        tree = ast.parse(archive.read("functions/payments/lofypay.py"))
    tree.body = [node for node in tree.body if not (
        isinstance(node, ast.ImportFrom) and node.module == "functions.database"
    )]
    namespace = {"__name__": "lofy_contract_test", "db": FakeDatabase(entry)}
    exec(compile(ast.fix_missing_locations(tree), "lofypay.py", "exec"), namespace)
    return namespace


class LofyPayTests(unittest.IsolatedAsyncioTestCase):
    async def test_create_uses_pix_contract_and_stable_idempotency(self):
        client = load_client({"api_key": "sk_live_example", "sandbox_enabled": False})
        calls = []

        async def fake_post(path, body, key, **kwargs):
            calls.append((path, body, key, kwargs))
            return {"status": "success", "idTransaction": "txn-123", "paymentCode": "000201code"}

        client["_post"] = fake_post
        payment = await client["create_lofypay_payment_from_settings"](
            7.5, payer_name="Comprador", external_reference="pedido-123"
        )
        self.assertEqual(calls[0][0], "gateway")
        self.assertEqual(calls[0][1], {"amount": 7.5, "method": "pix", "client": {"name": "Comprador"}, "external_reference": "pedido-123", "expiration": 1800})
        self.assertEqual(calls[0][2], "sk_live_example")
        self.assertEqual(calls[0][3]["idempotency_key"], "pedido-123")
        self.assertEqual(payment["payment_id"], "txn-123")
        self.assertEqual(payment["copy_paste"], "000201code")
        self.assertEqual(payment["_environment"], "production")

    async def test_sandbox_key_and_only_paid_out_approves(self):
        client = load_client({"sandbox_api_key": "sk_test_example", "sandbox_enabled": True})
        calls = []

        async def fake_post(path, body, key, **kwargs):
            calls.append((path, body, key))
            if path == "gateway":
                return {"status": "OK", "idTransaction": "test-1", "paymentCode": "pix"}
            return {"status": "PAID_OUT" if len(calls) == 3 else "WAITING_FOR_APPROVAL"}

        client["_post"] = fake_post
        payment = await client["create_lofypay_payment_from_settings"](1, payer_name="Teste", external_reference="order-test")
        self.assertEqual(payment["_environment"], "sandbox")
        self.assertEqual((await client["check_lofypay_payment_from_settings"]("test-1", environment="sandbox"))["status"], "pending")
        self.assertEqual((await client["check_lofypay_payment_from_settings"]("test-1", environment="sandbox"))["status"], "approved")
        self.assertEqual(calls[1], ("status", {"idtransaction": "test-1"}, "sk_test_example"))

    async def test_provider_error_and_wrong_environment_rejected(self):
        client = load_client({"api_key": "sk_live_example"})

        async def fake_post(*args, **kwargs):
            return {"status": "error", "message": "bad transaction"}

        client["_post"] = fake_post
        with self.assertRaises(client["LofyPayError"]):
            await client["create_lofypay_payment_from_settings"](1, payer_name="Teste", external_reference="order-1")
        with self.assertRaises(client["LofyPayError"]):
            await client["check_lofypay_payment_from_settings"]("txn", environment="sandbox")

    async def test_http_authorization_and_idempotency_header(self):
        client = load_client({"api_key": "sk_live_example"})
        requests = []

        class Response:
            status = 200
            headers = {}

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            async def json(self, **kwargs):
                return {"status": "success"}

        class Session:
            def __init__(self, **kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            def post(self, url, **kwargs):
                requests.append((url, kwargs))
                return Response()

        async def no_pace():
            pass

        client["_pace"] = no_pace
        with patch.object(client["aiohttp"], "ClientSession", Session):
            result = await client["_post"]("gateway", {"amount": 1}, "sk_live_example", idempotency_key="order-2")
        self.assertEqual(result["status"], "success")
        self.assertEqual(requests[0][0], "https://app.lofypay.com/api/v1/gateway")
        self.assertEqual(requests[0][1]["headers"]["Authorization"], "Bearer sk_live_example")
        self.assertEqual(requests[0][1]["headers"]["Idempotency-Key"], "order-2")


if __name__ == "__main__":
    unittest.main()
