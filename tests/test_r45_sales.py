"""Offline tests: no Discord login, model billing or live customer database."""
import asyncio, ast, importlib.util, json, os, sys, tempfile, types, unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

ROOT=Path(__file__).resolve().parents[1]
SOURCE=ROOT/'src/sources/SAFE-BOT-VENDAS-NORMAL.zip'

class FakeDb:
    @staticmethod
    def get_document(_): return {}
    @staticmethod
    def obter(_): return {}
    @staticmethod
    def save_document(*args): pass

DB=types.ModuleType('functions.database'); DB.database=FakeDb
COMPONENT_EMOJI=types.ModuleType('functions.component_emoji')
with ZipFile(SOURCE) as archive: exec(archive.read('functions/component_emoji.py').decode(), COMPONENT_EMOJI.__dict__)

class Response:
    def __init__(self,status,data): self.status,self.data=status,data;self.headers={}
    async def __aenter__(self): return self
    async def __aexit__(self,*args): pass
    async def json(self,**kw): return self.data
    async def text(self): return json.dumps(self.data)

class Session:
    def __init__(self,responses): self.responses=list(responses);self.calls=[]
    def post(self,url,**kw):
        self.calls.append((url,kw));return Response(*self.responses.pop(0))

class SalesTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        with ZipFile(SOURCE) as z: cls.ai_source=z.read('functions/ai_api.py').decode();cls.panel_source=z.read('commands/admin/painel/components.py').decode();cls.emoji_source=z.read('functions/emojis/__init__.py').decode();cls.upload_source=z.read('functions/emojis/upload.py').decode()
    def setUp(self):
        name='r45_ai_runtime';spec=importlib.util.spec_from_loader(name,loader=None);self.ai=importlib.util.module_from_spec(spec);sys.modules[name]=self.ai
        with patch.dict(sys.modules,{'functions.database':DB}):exec(compile(self.ai_source,'ai_api.py','exec'),self.ai.__dict__)
    def provider(self,kind='openai',model='gpt-4.1-mini'):
        return self.ai._Provider('test',kind,'https://api.invalid/v1','dummy-secret',model,kind)
    async def test_route_404_falls_back_to_chat_without_changing_model(self):
        s=Session([(404,{'error':{'message':'Unknown endpoint /responses'}}),(200,{'choices':[{'message':{'content':'Resposta correta'}}]})])
        text,model,error,_=await self.ai._call_provider(s,self.provider(),'pergunta','sistema',{})
        self.assertEqual(text,'Resposta correta');self.assertEqual(model,'gpt-4.1-mini');self.assertEqual(error,'');self.assertEqual(len(s.calls),2);self.assertTrue(s.calls[1][0].endswith('/chat/completions'))
    async def test_groq_model_404_uses_next_model_and_small_output(self):
        s=Session([(404,{'error':{'code':'model_not_found','message':'model does not exist'}}),(200,{'choices':[{'message':{'content':'ok'}}]})])
        text,model,*_=await self.ai._call_provider(s,self.provider('groq','invalid-old-model'),'p','s',{'max_output_tokens':32000})
        self.assertEqual(text,'ok');self.assertEqual(model,'llama-3.1-8b-instant');self.assertEqual(len(s.calls),2)
        self.assertTrue(all(c[0].endswith('/chat/completions') for c in s.calls));self.assertTrue(all(c[1]['json']['max_completion_tokens']<=1024 for c in s.calls))
    async def test_unsupported_parameter_keeps_output_cap(self):
        s=Session([(400,{'error':{'code':'unsupported_parameter','message':'Unsupported parameter max_completion_tokens'}}),(200,{'choices':[{'message':{'content':'ok'}}]})])
        r=await self.ai._post_chat_completions(s,self.provider('groq','llama-3.1-8b-instant'),'llama-3.1-8b-instant','p','s',{})
        self.assertEqual(r.text,'ok');self.assertEqual(s.calls[1][1]['json']['max_tokens'],1024)
    async def test_quota_moves_to_next_provider_and_does_not_expose_secret(self):
        providers=[self.provider(),self.ai._Provider('backup','groq','https://api.invalid/v1','second-dummy','llama-3.1-8b-instant','groq')]
        s=Session([(429,{'error':{'code':'insufficient_quota','message':'dummy-secret https://private.invalid'}}),(200,{'choices':[{'message':{'content':'fallback funcionou'}}]})])
        class Client:
            async def __aenter__(self):return s
            async def __aexit__(self,*args):pass
        with patch.object(self.ai,'_config',return_value={'enabled':True}),patch.object(self.ai,'_provider_chain',return_value=providers),patch.object(self.ai.aiohttp,'ClientSession',return_value=Client()):
            text,diag=await self.ai.chamar_ia_detalhada('pergunta')
        self.assertEqual(text,'fallback funcionou');self.assertTrue(diag['ok']);self.assertIn('quota_esgotada',str(diag));self.assertNotIn('dummy-secret',str(diag));self.assertNotIn('private.invalid',str(diag));self.assertIn('test',self.ai._COOLDOWN_UNTIL)
    async def test_credential_rejection_does_not_retry_all_models(self):
        s=Session([(401,{'error':{'message':'bad secret'}})])
        text,_,error,status=await self.ai._call_provider(s,self.provider(),'p','s',{})
        self.assertEqual(text,'');self.assertEqual(status,401);self.assertEqual(len(s.calls),1);self.assertNotIn('bad secret',error)
    async def test_truncated_response_is_not_reported_as_success(self):
        s=Session([(200,{'choices':[{'message':{'content':'parcial'},'finish_reason':'length'}]})])
        r=await self.ai._post_chat_completions(s,self.provider('groq'),'llama-3.1-8b-instant','p','s',{})
        self.assertEqual(r.text,'');self.assertEqual(r.error,'resposta_incompleta')
    def test_freefire_removed_from_module_loader_and_panels(self):
        with ZipFile(SOURCE) as z:
            self.assertNotIn('commands/admin/painel/freefire_bridge.py',z.namelist())
            for name in ('commands/admin/painel/components.py','commands/admin/painel/legacy.py','modules/__init__.py'):
                text=z.read(name).decode().lower()
                self.assertNotIn('freefire',text);self.assertNotIn('apostadoff',text);self.assertNotIn('filasapostas',text)

    def test_main_panel_has_buttons_and_all_additional_areas_remain_reachable(self):
        import disnake
        mods={'functions.database':DB,'functions.component_emoji':COMPONENT_EMOJI,'functions.emoji':types.SimpleNamespace(emoji=types.SimpleNamespace()),'functions.display_mode':types.SimpleNamespace(get_panel_layout=lambda:'both',normalize_panel_layout=lambda v:v),'functions.plan':types.SimpleNamespace(should_enable_panel_button=lambda *a:True)}
        ns={}
        with patch.dict(sys.modules,mods):exec(self.panel_source,ns)
        rows=ns['_config_panel_button_rows'](ns['get_panel_button_states']())
        self.assertEqual(len(rows),2);self.assertEqual(sum(len(row.children) for row in rows),7)
        self.assertFalse(any(isinstance(c,disnake.ui.StringSelect) for row in rows for c in row.children))
        ids={c.custom_id for row in rows for c in row.children}
        self.assertIn('Painel_Loja',ids);self.assertIn('PainelGrupo_Mais',{c.custom_id for row in ns['_config_panel_button_rows'](ns['get_panel_button_states'](),1) for c in row.children})
        self.assertIn('Painel_Rendimentos',{v[1] for v in ns['PANEL_GROUPS']['PainelGrupo_Vendas']['items']})
        for group in ns['PANEL_GROUP_IDS']:
            group_rows=ns['_group_button_rows'](group,ns['get_panel_button_states']())
            self.assertLessEqual(len(group_rows),5)
            self.assertEqual(group_rows[-1].children[0].custom_id,'BotConfigInicial')

    def test_panel_embed_and_v2_have_valid_component_counts(self):
        import disnake
        emoji=types.ModuleType('functions.emoji');emoji.emoji=types.SimpleNamespace()
        mode=types.ModuleType('functions.display_mode');mode.get_panel_layout=lambda:'both';mode.normalize_panel_layout=lambda value:value or 'both'
        plan=types.ModuleType('functions.plan');plan.should_enable_panel_button=lambda *args:True
        ns={}
        with patch.dict(sys.modules,{'functions.database':DB,'functions.component_emoji':COMPONENT_EMOJI,'functions.emoji':emoji,'functions.display_mode':mode,'functions.plan':plan}):exec(self.panel_source,ns)
        inter=types.SimpleNamespace(user=types.SimpleNamespace(display_name='Cliente',name='Cliente'),bot=types.SimpleNamespace(latency=.025,start_time=None,user=None))
        def walk(c):
            out=[c]
            for child in c.get('components',[]):out+=walk(child)
            return out
        for layout in ('both','buttons','select'):
            embed,rows=ns['PainelEmbed'](inter,panel_layout=layout);self.assertLessEqual(len(rows),5);self.assertEqual(embed.title,'Central de operações');self.assertIn('Selecione uma opção',embed.description)
            self.assertTrue(all(len(r.children)<=5 for r in rows));self.assertTrue(all(len(c.options)<=25 for row in rows for c in row.children if isinstance(c,disnake.ui.StringSelect)))
            components=ns['PainelComponents'](inter,panel_layout=layout);items=[c for v in components for c in walk(v.to_component_dict())];self.assertLessEqual(len(items),40)
            ids=[c['custom_id'] for c in items if 'custom_id' in c];self.assertEqual(len(ids),len(set(ids)))
    def test_large_emoji_payloads_fit_discord_without_modifying_assets(self):
        import io, hashlib
        from PIL import Image
        ns={};exec(self.upload_source,ns)
        tested=0
        with tempfile.TemporaryDirectory() as directory, ZipFile(SOURCE) as archive:
            for item in archive.infolist():
                if not item.filename.startswith('database/emojis/assets/') or not item.filename.endswith(('.png','.gif')) or item.file_size <= 256*1024: continue
                original=archive.read(item);p=Path(directory)/Path(item.filename).name;p.write_bytes(original)
                payload,ext=ns['emoji_image_payload'](p)
                self.assertLessEqual(len(payload),256*1024)
                with Image.open(io.BytesIO(payload)) as image: image.verify()
                self.assertEqual(hashlib.sha256(p.read_bytes()).digest(),hashlib.sha256(original).digest());tested+=1
        self.assertGreater(tested,0)

    def test_full_emoji_sync_delegates_to_non_destructive_reconciliation(self):
        tree=ast.parse(self.emoji_source);cls=next(n for n in tree.body if isinstance(n,ast.ClassDef) and n.name=='emojis');method=next(n for n in cls.body if isinstance(n,ast.AsyncFunctionDef) and n.name=='sync_all_async')
        code=ast.unparse(method);self.assertIn('sync_add_missing_async',code);self.assertNotIn('delete_emoji',code);self.assertNotIn('execv',code)

if __name__=='__main__': unittest.main()
