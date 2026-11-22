import ast
import json
import sys
import time
import types
import unittest
from pathlib import Path
from unittest.mock import patch
import response_contract129 as contract


class GPUGenerationTests(unittest.TestCase):
    def run_generation(self, outputs, message='Quero criar um produto.', warmup=False):
        calls=[];models=[]
        class Model:
            def __init__(self,**kwargs): self.options=kwargs;self.closed=False;models.append(self)
            def create_completion(self,**kwargs):
                calls.append(kwargs);value=outputs.pop(0)
                return {'choices':[{'text':value,'finish_reason':'length' if warmup else 'stop'}], 'usage':{'completion_tokens':20}}
            def close(self): self.closed=True
        class Grammar:
            @staticmethod
            def from_json_schema(schema,verbose=False): return {'schema':json.loads(schema)}
        llama=types.SimpleNamespace(Llama=Model,LlamaGrammar=Grammar,llama_supports_gpu_offload=lambda:True)
        torch=types.SimpleNamespace(cuda=types.SimpleNamespace(is_available=lambda:True,get_device_name=lambda n:'fixture-gpu'))
        tree=ast.parse(Path('app.py').read_text())
        function=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='gpu_generate');function.decorator_list=[]
        namespace={'weights_path':'fixture.gguf','time':time,'json':json,'state':{'inferenceVerified':True},'conversation_prompt':contract.conversation_prompt, 'is_structured_request':contract.is_structured_request,'normalize_reply':contract.normalize_reply,'english_reply':contract.english_reply,'foreign_language_requested':contract.foreign_language_requested,'REPLY_SCHEMA':contract.REPLY_SCHEMA,'generation_budget':contract.generation_budget}
        exec(compile(ast.Module(body=[function],type_ignores=[]),'app.py','exec'),namespace)
        data={'system':'Responda APENAS JSON compacto: {"text":"resposta","action":null}', 'message':message,'history':[{'role':'assistant','content':'I am your assistant.'}], '_warmup':warmup}
        with patch.dict(sys.modules,{'llama_cpp':llama,'torch':torch}):result=namespace['gpu_generate'](data)
        return result,calls,models

    def test_english_repair_reuses_one_gpu_model_and_returns_portuguese(self):
        result,calls,models=self.run_generation(['{"text":"I am happy to help you. What should we call it?","action":null}','Posso ajudar! Qual será o nome do produto?'])
        self.assertEqual(json.loads(result['text'])['text'],'Posso ajudar! Qual será o nome do produto?')
        self.assertEqual(len(models),1);self.assertEqual(len(calls),2);self.assertTrue(models[0].closed)
        self.assertIn('grammar',calls[0]);self.assertIn('português brasileiro',calls[1]['prompt'])

    def test_structured_reply_is_normalized_before_crossing_the_http_boundary(self):
        raw='{"text":"Qual é o preço?","action":{"kind":"product","data":'
        result,calls,models=self.run_generation([raw])
        self.assertEqual(json.loads(result['text']),{'text':'Qual é o preço?','action':None})
        self.assertTrue(models[0].closed)

    def test_explicit_english_request_does_not_trigger_another_generation(self):
        result,calls,_=self.run_generation(['{"text":"I can help you with this.","action":null}'],message='Escreva uma saudação em inglês.')
        self.assertEqual(len(calls),1);self.assertEqual(json.loads(result['text'])['text'],'I can help you with this.')

    def test_warmup_is_bounded_to_a_short_reply(self):
        _,calls,_=self.run_generation(['{"text":"Olá!","action":null}'],warmup=True)
        self.assertLessEqual(calls[0]['max_tokens'],16)

    def test_second_wrong_language_fails_instead_of_leaking_english(self):
        with self.assertRaisesRegex(ValueError,'português'):
            self.run_generation(['{"text":"I am here to help you.","action":null}','I am still here to help you.'])


if __name__=='__main__':unittest.main()
