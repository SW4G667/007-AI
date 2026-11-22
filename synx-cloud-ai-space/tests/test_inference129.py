import asyncio
import json
import threading
import unittest
from uuid import uuid4
from unittest.mock import patch
import httpx
import cloud_support as support


class InferenceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        support._lock=asyncio.Lock();support._pending=0;support._seen.clear()
        support._model=None;support._external_ready=lambda:True
        self.nonce=str(uuid4())
        async def permit(token,raw):return {'jti':self.nonce,'purpose':'preview'}
        self.auth=patch.object(support,'verify_permit',permit);self.auth.start()
        self.client=httpx.AsyncClient(transport=httpx.ASGITransport(app=support.app),base_url='http://test')

    async def asyncTearDown(self):
        await self.client.aclose();self.auth.stop();support._external_generate=None

    async def send(self):
        return await self.client.post('/api/cloud-ai/generate',json={'requestId':'fixture','system':'Responda APENAS JSON compacto.','message':'Olá!','history':[]},headers={'x-cloud-permit':'fixture'})

    async def test_failed_generation_can_be_retried_with_same_authorized_identity(self):
        calls=0
        async def generator(data):
            nonlocal calls
            calls+=1
            if calls==1:raise RuntimeError('private internal detail must not leak')
            return '{"text":"Olá! Como posso ajudar?","action":null}'
        support._external_generate=generator
        first=await self.send();self.assertEqual(first.status_code,503)
        self.assertNotIn('private internal',first.text)
        second=await self.send();self.assertEqual(second.status_code,200,second.text)
        self.assertEqual(calls,2);self.assertEqual(support._pending,0)

    async def test_http_boundary_repairs_a_truncated_envelope_before_returning_it(self):
        async def generator(data):return '{"text":"Qual é o preço do produto?","action":{"kind":"product","data":'
        support._external_generate=generator
        response=await self.send();self.assertEqual(response.status_code,200)
        try: parsed=json.loads(response.json()['text'])
        except json.JSONDecodeError: parsed=None
        self.assertEqual(parsed,{'text':'Qual é o preço do produto?','action':None},'the HTTP reply must be valid JSON with no incomplete action')

    async def test_successful_retry_reuses_result_without_a_second_generation(self):
        calls=0
        async def generator(data):
            nonlocal calls
            calls+=1;return '{"text":"Posso ajudar!","action":null}'
        support._external_generate=generator
        first=await self.send();second=await self.send()
        self.assertEqual(first.json(),second.json());self.assertEqual(calls,1)

    async def test_repeated_client_cancellation_cannot_release_a_running_gpu_job(self):
        release=threading.Event();started=threading.Event();calls=0
        def generation():
            nonlocal calls
            calls+=1;started.set();release.wait(2)
            return '{"text":"Resposta concluída.","action":null}'
        async def generator(data):return await asyncio.to_thread(generation)
        support._external_generate=generator
        request=asyncio.create_task(self.send())
        try:
            for _ in range(100):
                if started.is_set():break
                await asyncio.sleep(.005)
            self.assertTrue(started.is_set());request.cancel();await asyncio.sleep(.01);request.cancel()
            try:await request
            except asyncio.CancelledError:pass
            self.assertTrue(support._lock.locked(),'GPU work still owns the inference lock')
            self.assertEqual(support._pending,1)
            retry=await self.send();self.assertEqual(retry.status_code,409);self.assertEqual(calls,1)
        finally:
            release.set()
            for _ in range(100):
                if support._pending==0:break
                await asyncio.sleep(.005)
        self.assertEqual(support._pending,0)
        retry=await self.send();self.assertEqual(retry.status_code,200);self.assertEqual(calls,1)


if __name__=='__main__':unittest.main()
