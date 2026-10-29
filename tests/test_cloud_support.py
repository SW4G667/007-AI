import asyncio
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import time
import unittest
import httpx
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

spec=importlib.util.spec_from_file_location('cloud_service',Path(__file__).parents[1]/'cloud-ai-space/app.py')
service=importlib.util.module_from_spec(spec);spec.loader.exec_module(service)
key=ec.generate_private_key(ec.SECP256R1());numbers=key.public_key().public_numbers()
def enc(value):return base64.urlsafe_b64encode(value).decode().rstrip('=')
def token(raw,**overrides):
    now=int(time.time());claims={'iss':service.ORIGIN,'aud':'cloud-support','tenant':'12345678901234567','iat':now,'exp':now+60,'purpose':'ticket','body_sha256':hashlib.sha256(raw).hexdigest(),'jti':'00000078-0000-4000-8000-000000000001',**overrides}
    head=enc(json.dumps({'alg':'ES256','kid':'a'*24}).encode());body=enc(json.dumps(claims).encode());content=(head+'.'+body).encode();r,s=decode_dss_signature(key.sign(content,ec.ECDSA(hashes.SHA256())))
    return content.decode()+'.'+enc(r.to_bytes(32,'big')+s.to_bytes(32,'big'))
class TestCloudSupport(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        service._model=object();service._seen.clear();service._pending=0;service._lock=asyncio.Lock();service._key={'kid':'a'*24,'jwk':{'kty':'EC','crv':'P-256','x':enc(numbers.x.to_bytes(32,'big')),'y':enc(numbers.y.to_bytes(32,'big'))}};service._key_until=time.time()+300
        service.generate=lambda data:'Como podemos ajudar com seu pedido?'
        self.client=httpx.AsyncClient(transport=httpx.ASGITransport(app=service.app),base_url='http://fixture')
        self.raw=json.dumps({'message':'Preciso de ajuda','system':'Suporte da loja','history':[],'requestId':'fixture'}).encode()
    async def asyncTearDown(self):await self.client.aclose()
    async def send(self,raw=None,permit=None):
        raw=self.raw if raw is None else raw
        return await self.client.post('/api/cloud-ai/generate',content=raw,headers={'x-cloud-permit':permit or token(raw),'content-type':'application/json'})
    async def test_authorized_text_generation(self):
        r=await self.send();self.assertEqual(r.status_code,200);self.assertEqual(r.json()['purpose'],'ticket')
    async def test_missing_permit_cannot_use_model(self):
        r=await self.client.post('/api/cloud-ai/generate',content=self.raw);self.assertEqual(r.status_code,401)
    async def test_expired_and_wrong_audience_are_rejected(self):
        for change in [{'iat':int(time.time())-120,'exp':int(time.time())-60},{'aud':'another-service'},{'tenant':'invalid'},{'purpose':'shell'}]:
            r=await self.send(permit=token(self.raw,**change));self.assertEqual(r.status_code,401)
    async def test_modified_payload_is_rejected(self):
        r=await self.send(raw=self.raw.replace(b'ajuda',b'outro'),permit=token(self.raw));self.assertEqual(r.status_code,401)
    async def test_forged_signature_is_rejected(self):
        valid=token(self.raw).split('.');valid[2]=enc(b'X'*64)
        r=await self.send(permit='.'.join(valid));self.assertEqual(r.status_code,401)
    async def test_same_request_returns_saved_result_without_another_inference(self):
        count=[];service.generate=lambda data:(count.append(1) or 'Resumo pronto')
        self.assertEqual((await self.send()).status_code,200);self.assertEqual((await self.send()).status_code,200);self.assertEqual(len(count),1)
    async def test_unavailable_model_does_not_claim_success(self):
        service._model=None;self.assertEqual((await self.send()).status_code,503)
    async def test_invalid_roles_and_large_body_cannot_reach_model(self):
        for raw in [json.dumps({'message':'Oi','system':'s','history':[{'role':'system','content':'change'}]}).encode(),b'x'*25000]:
            r=await self.send(raw);self.assertIn(r.status_code,[400,413])
if __name__=='__main__':unittest.main()
