import json
import unittest
from response_contract129 import normalize_reply


class NestedEnvelopeTests(unittest.TestCase):
    def test_truncated_nested_envelope_recovers_text_without_protocol_or_action(self):
        inner='{"text":"Qual será o preço?","action":{"kind":"product","data":'
        raw=json.dumps({'text':inner,'action':None})
        self.assertEqual(json.loads(normalize_reply(raw,structured=True)),{'text':'Qual será o preço?','action':None})

    def test_nested_protocol_text_is_not_shown_or_promoted_to_an_action(self):
        inner={'text':'Qual será o valor?','action':{'kind':'product','data':{'name':'Interno'}}}
        raw=json.dumps({'text':json.dumps(inner,ensure_ascii=False),'action':None})
        self.assertEqual(json.loads(normalize_reply(raw,structured=True)),{'text':'Qual será o valor?','action':None})


if __name__=='__main__':unittest.main()
