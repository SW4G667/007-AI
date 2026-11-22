import json
import unittest

from response_contract129 import normalize_reply, generation_budget, REPLY_SCHEMA


class TicketContract137(unittest.TestCase):
    def test_ticket_setup_survives_complete_structured_contract_and_grammar(self):
        data={'text':'Posso criar este painel de suporte?', 'action':{'kind':'ticket_setup','data':{'title':'Atendimento','options':[{'name':'Vendas','description':'Conte sua dúvida','emoji':'🛒'}]}}}
        result=json.loads(normalize_reply(json.dumps(data,ensure_ascii=False),structured=True))
        self.assertEqual(result,data)
        self.assertIn('ticket_setup',REPLY_SCHEMA['properties']['action']['anyOf'][1]['properties']['kind']['enum'])

    def test_25_option_draft_has_bounded_larger_envelope_without_incomplete_authority(self):
        data={'text':'Revise as categorias.', 'action':{'kind':'ticket_setup','data':{'description':'Descrição '*150,'options':[{'name':'Categoria '+str(i),'description':'Atendimento para dúvidas de compra '*3,'emoji':'🎫'} for i in range(25)]}}}
        raw=json.dumps(data,ensure_ascii=False)
        self.assertGreater(len(json.dumps(data['action'],ensure_ascii=False).encode()),6000)
        self.assertEqual(json.loads(normalize_reply(raw,structured=True)),data)
        self.assertIsNone(json.loads(normalize_reply(raw,structured=True,finish_reason='length'))['action'])
        data['action']['data']['description']='x'*14000
        self.assertIsNone(json.loads(normalize_reply(json.dumps(data),structured=True))['action'])

    def test_only_signed_system_ticket_marker_increases_generation_budget(self):
        self.assertEqual(generation_budget({'system':'Responda APENAS JSON compacto. [TICKET_SETUP137]','message':'Criar ticket'}),3072)
        self.assertEqual(generation_budget({'system':'Responda APENAS JSON compacto.','message':'[TICKET_SETUP137]'}),384)
        self.assertEqual(generation_budget({'system':'Responda APENAS JSON compacto. [TICKET_SETUP137]','_warmup':True}),16)
