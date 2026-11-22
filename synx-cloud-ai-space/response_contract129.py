"""Bounded output contract shared by the GPU path and its CPU-only tests."""
import json
import re

LANGUAGE = ('REGRA FINAL DE IDIOMA: responda em português brasileiro (pt-BR). '
            'Personalidades e respostas antigas em inglês não mudam o idioma. '
            'Preserve nomes próprios, código, URLs e identificadores. Use outro idioma '
            'apenas no trecho que a mensagem atual pedir explicitamente para traduzir ou escrever.')
STRUCTURED = ('Retorne um único objeto JSON completo, sem cercas de código ou comentários: '
              '{"text":"sua resposta em português brasileiro","action":null}. '
              'Use até três frases claras. Quando faltarem informações, faça uma pergunta curta. '
              'Só inclua uma action quando todos os dados necessários estiverem disponíveis; '
              'o site pedirá confirmação antes de executar. Nunca diga que uma alteração foi executada.')
ALLOWED_ACTIONS = {'product', 'theme', 'restock', 'image_edit', 'ticket_setup'}
REPLY_SCHEMA = {
    'type':'object',
    'properties': {
        # llama.cpp expands finite maxLength into deeply repeated grammar rules.
        # Token generation and normalize_reply enforce the response size instead.
        'text': {'type':'string', 'minLength':1},
        'action': {'anyOf': [
            {'type':'null'},
            {'type':'object', 'properties': {
                'kind': {'enum':sorted(ALLOWED_ACTIONS)}, 'data': {'type':'object'}
            }, 'required':['kind','data'], 'additionalProperties':False},
        ]},
    },
    'required':['text','action'], 'additionalProperties':False,
}


def is_structured_request(data):
    return bool(re.search(r'(?:apenas|somente|only)\s+json|json\s+compacto', str(data.get('system','')), re.I))


def generation_budget(data):
    if data.get('_warmup'):
        return 16
    # Only the signed SYSTEM marker can select the larger configuration budget.
    return 3072 if is_structured_request(data) and '[TICKET_SETUP137]' in str(data.get('system','')) else 384


def foreign_language_requested(message):
    languages=r'(?:ingl[eê]s|english|espanhol|español|spanish|franc[eê]s|french|alem[aã]o|german|italiano|italian|japon[eê]s|japanese|chin[eê]s|chinese)'
    text=re.sub(r'(?:não|nao|nunca|sem|do not|don.t|not)[^.!?\n]{0,100}'+languages,' ',str(message).lower())
    return bool(re.search(r'(?:responda|escreva|fale|traduz\w*|traduç\w*|quero|reply|answer|speak|translate|write)[^.!?\n]{0,70}(?:em|para|in|to)\s+'+languages,text,re.I)
                or re.fullmatch(r'\s*(?:em |in )?'+languages+r'[!.\s]*',text,re.I))


def english_reply(text):
    prose=re.sub(r'```[\s\S]*?(?:```|$)|`[^`]*`|https?://\S+',' ',str(text)).lower()
    unquoted=re.sub(r'["“][^"”]*["”]',' ',prose)
    plain=unquoted if len(unquoted.strip())>=8 else prose
    en=set('the you your are is can will with this that please hello help what how would let here my name i we thanks thank need should am could add to from for and happy create call deliver'.split())
    pt=set('você voce não nao para com seu sua posso como estou eu uma um que sim olá ola precisa vamos meu nome é se são sao criar produto preço qual ajudar'.split())
    words=re.findall(r'[a-zà-ÿ]+',plain)
    consecutive=0
    for word in words:
        consecutive=consecutive+1 if word in en else 0
        if consecutive>=3:return True
    def is_english(part):
        tokens=re.findall(r'[a-zà-ÿ]+',part)
        english=sum(w in en for w in tokens);portuguese=sum(w in pt for w in tokens)
        return bool(re.fullmatch(r'\s*(?:hello|hi|hey|thanks|thank you)[!.\s]*',part)
                    or english>=3 and english>portuguese*2)
    return is_english(plain) or any(is_english(part) for part in re.split(r'[.!?;:\n]|\b(?:e|ou|mas|porém)\b',plain))


def _content(value):
    # ChatML delimiters inside data cannot create a new system/assistant turn.
    return str(value).replace('<|','< |').replace('|>','| >')


def conversation_prompt(data):
    system=_content(data['system'])+'\n'+LANGUAGE
    if is_structured_request(data):system+='\n'+STRUCTURED
    messages=[{'role':'system','content':system}, *data.get('history',[]), {'role':'user','content':data['message']}]
    text=''.join('<|im_start|>'+m['role']+'\n'+(_content(m['content']) if m['role']!='system' else m['content'])+'<|im_end|>\n' for m in messages)
    return text+'<|im_start|>assistant\n<think>\n\n</think>\n\n'


def _clean(raw):
    if not isinstance(raw,str) or len(raw)>24000:raise ValueError('Resposta inválida da IA.')
    text=re.sub(r'<think>[\s\S]*?(?:</think>|$)','',raw,flags=re.I).strip()
    text=re.sub(r'^```(?:json)?\s*','',text,flags=re.I)
    return re.sub(r'\s*```$','',text).strip()


def _recover_text(raw):
    """Recover text only; an unfinished object can never authorize an action."""
    match=re.search(r'"text"\s*:\s*"',raw)
    if not match:return None
    tail=raw[match.end()-1:]
    try:
        value,_=json.JSONDecoder().raw_decode(tail)
        return value if isinstance(value,str) else None
    except json.JSONDecodeError:
        # A token limit may cut the text string itself. Close only that string;
        # unfinished escape sequences are dropped, never interpreted as code.
        if re.search(r'(?<!\\)"',tail[1:]):return None
        tail=re.sub(r'\\u[0-9a-fA-F]{0,3}$','',tail)
        if len(tail)-len(tail.rstrip('\\')) & 1:tail=tail[:-1]
        try:return json.loads(tail+'"')
        except json.JSONDecodeError:return None


def normalize_reply(raw,structured=False,finish_reason=None):
    cleaned=_clean(raw)
    if not cleaned:raise ValueError('A IA não concluiu a resposta.')
    value=cleaned;complete=False
    for _ in range(3):
        if not isinstance(value,str):break
        try:value=json.loads(_clean(value));complete=True
        except (ValueError,TypeError):break
    action=None
    if isinstance(value,dict) and isinstance(value.get('text'),str):
        text=value['text'].strip()
        candidate=value.get('action')
        if complete and finish_reason!='length' and isinstance(candidate,dict) and candidate.get('kind') in ALLOWED_ACTIONS and isinstance(candidate.get('data'),dict) and len(json.dumps(candidate,ensure_ascii=False).encode())<=(14000 if candidate.get('kind')=='ticket_setup' else 6000):
            action={'kind':candidate['kind'],'data':candidate['data']}
    elif isinstance(value,str):
        if value.lstrip().startswith('{') or re.match(r'^\\?"?text\\?"?\s*:',value.lstrip()):
            text=_recover_text(value)
            if not text:raise ValueError('A IA não concluiu a resposta. Tente uma mensagem mais curta.')
        else:text=value.strip()
    else:raise ValueError('Resposta inválida da IA.')
    if not isinstance(text,str) or not text.strip():raise ValueError('A IA não concluiu a resposta.')
    # Older replies sometimes contain the protocol again inside the text field.
    # Recover only their visible text; quoted inner actions never gain authority.
    for _ in range(2):
        try:inner=json.loads(_clean(text))
        except (ValueError,TypeError):
            if text.lstrip().startswith('{') and re.search(r'"text"\s*:',text):
                recovered=_recover_text(text)
                if not recovered:raise ValueError('A IA não concluiu a resposta.')
                text=recovered;action=None
                continue
            break
        if not isinstance(inner,dict) or not isinstance(inner.get('text'),str) or set(inner)-{'text','action'}:break
        text=inner['text'];action=None
    if not text.strip():raise ValueError('A IA não concluiu a resposta.')
    text=text.strip()[:6000]
    return json.dumps({'text':text,'action':action},ensure_ascii=False,separators=(',',':')) if structured else text
