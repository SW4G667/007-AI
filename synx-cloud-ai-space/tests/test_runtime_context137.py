"""Use the actual Spaces ASGI adapter; no model, lease or network requests."""
import asyncio
import unittest
from unittest.mock import patch
from fastapi import FastAPI, Request
import httpx
from spaces.zero import ZeroGPUMiddleware
from spaces.zero import context


class RuntimeContext137(unittest.IsolatedAsyncioTestCase):
    async def test_native_request_headers_reach_worker_context_without_cross_request_leaks(self):
        app=FastAPI()
        app.add_middleware(ZeroGPUMiddleware,skip_zerogpu_startup=True)
        @app.get('/health')
        async def health(request:Request):
            await asyncio.sleep(0)
            return {'received':request.headers.get('x-test137'),'context':context.get().headers.get('x-test137')}
        with patch('spaces.zero.middleware.zerogpu_mode_enabled',return_value=True):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as client:
                responses=await asyncio.gather(*(client.get('/health',headers={'x-test137':str(i)}) for i in range(8)))
        self.assertEqual([r.status_code for r in responses],[200]*8)
        self.assertEqual([r.json() for r in responses],[{'received':str(i),'context':str(i)} for i in range(8)])
        self.assertNotIn('x-test137',context.get().headers)
