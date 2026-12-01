"""Restricted educational Python evaluator. No eval, exec, imports, attributes or host callbacks."""
import ast
import math
import operator
import re

class Unsupported(Exception):
    pass

class Machine:
    def __init__(self):
        self.env={}
        self.output=[]
        self.steps=0

    def step(self):
        self.steps+=1
        if self.steps>10000: raise Unsupported("Limite de operações atingido.")

    def bounded(self,v):
        if type(v) is int and v.bit_length()>1024: raise Unsupported("Número muito grande.")
        if type(v) is float and not math.isfinite(v): raise Unsupported("Número não finito.")
        if type(v) is str and len(v)>4096: raise Unsupported("Texto muito grande.")
        if type(v) is list or type(v) is tuple:
            if len(v)>256: raise Unsupported("Coleção muito grande.")
            # Values only enter through checked expressions; prevent nested collection blowup.
            if any(type(x) not in (str,int,float,bool,type(None)) for x in v): raise Unsupported("Coleção aninhada não suportada.")
        if type(v) not in (int,float,str,bool,list,tuple,type(None)): raise Unsupported("Tipo não suportado.")
        return v

    def expr(self,n):
        self.step()
        if isinstance(n,ast.Constant): return self.bounded(n.value)
        if isinstance(n,ast.Name) and n.id in self.env: return self.env[n.id]
        if isinstance(n,(ast.List,ast.Tuple)):
            return self.bounded([self.expr(x) for x in n.elts])
        if isinstance(n,ast.UnaryOp):
            v=self.expr(n.operand)
            if isinstance(n.op,ast.Not): return not v
            if type(v) not in (int,float): raise Unsupported("Operando não suportado.")
            if isinstance(n.op,ast.USub): return self.bounded(-v)
            if isinstance(n.op,ast.UAdd): return v
        if isinstance(n,ast.BinOp):
            a,b=self.expr(n.left),self.expr(n.right)
            if isinstance(n.op,ast.Mult) and (type(a) in (str,list) or type(b) in (str,list)):
                seq,num=(a,b) if type(a) in (str,list) else (b,a)
                if type(num) is not int or len(seq)*max(0,num)>(4096 if type(seq) is str else 256): raise Unsupported("Multiplicação muito grande.")
            if isinstance(n.op,ast.Pow):
                if type(a) not in (int,float) or type(b) is not int or abs(b)>32: raise Unsupported("Potência fora do limite.")
            fn={ast.Add:operator.add,ast.Sub:operator.sub,ast.Mult:operator.mul,ast.Div:operator.truediv,ast.FloorDiv:operator.floordiv,ast.Mod:operator.mod,ast.Pow:operator.pow}.get(type(n.op))
            if fn:
                if isinstance(n.op,ast.Mod) and type(a) is str: raise Unsupported("Formatação não suportada.")
                return self.bounded(fn(a,b))
        if isinstance(n,ast.Compare):
            left=self.expr(n.left)
            for op,right in zip(n.ops,n.comparators):
                r=self.expr(right)
                fn={ast.Eq:operator.eq,ast.NotEq:operator.ne,ast.Lt:operator.lt,ast.LtE:operator.le,ast.Gt:operator.gt,ast.GtE:operator.ge,ast.In:lambda x,y:x in y,ast.NotIn:lambda x,y:x not in y}.get(type(op))
                if fn is None: raise Unsupported("Comparação não suportada.")
                if not fn(left,r): return False
                left=r
            return True
        if isinstance(n,ast.BoolOp):
            if isinstance(n.op,ast.And):
                value=True
                for part in n.values:
                    value=self.expr(part)
                    if not value: break
                return value
            if isinstance(n.op,ast.Or):
                value=False
                for part in n.values:
                    value=self.expr(part)
                    if value: break
                return value
        if isinstance(n,ast.Subscript):
            seq,idx=self.expr(n.value),self.expr(n.slice)
            if type(seq) in (list,str,tuple) and type(idx) is int: return self.bounded(seq[idx])
        if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and not n.keywords:
            name=n.func.id
            args=[self.expr(a) for a in n.args]
            if name=="print":
                line=" ".join(str(a) for a in args)
                if sum(len(x)+1 for x in self.output)+len(line)>4096: raise Unsupported("Saída excede 4 KB.")
                self.output.append(line)
                return None
            if name=="range":
                if not 1<=len(args)<=3 or any(type(x) is not int or abs(x)>10000 for x in args): raise Unsupported("Range fora do limite.")
                r=range(*args)
                if len(r)>256: raise Unsupported("Range muito grande.")
                return list(r)
            if name=="int" and len(args)==1 and type(args[0]) is str and len(args[0])>256: raise Unsupported("Número muito grande.")
            if name=="sorted" and len(args)==1 and type(args[0]) not in (list,tuple): raise Unsupported("Coleção não suportada.")
            fn={"len":len,"sum":sum,"min":min,"max":max,"abs":abs,"round":round,"str":str,"int":int,"float":float,"bool":bool,"sorted":sorted}.get(name)
            if fn is not None:
                if name=="round" and len(args)==2 and (type(args[1]) is not int or abs(args[1])>100): raise Unsupported("Precisão fora do limite.")
                return self.bounded(fn(*args))
        raise Unsupported("Expressão não suportada: "+type(n).__name__+".")

    def assign(self,target,v):
        if not isinstance(target,ast.Name) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,39}",target.id): raise Unsupported("Variável não suportada.")
        if len(self.env)>=100 and target.id not in self.env: raise Unsupported("Muitas variáveis.")
        self.env[target.id]=self.bounded(v)

    def block(self,stmts):
        for n in stmts:
            self.step()
            if isinstance(n,ast.Expr): self.expr(n.value)
            elif isinstance(n,ast.Assign) and len(n.targets)==1: self.assign(n.targets[0],self.expr(n.value))
            elif isinstance(n,ast.If): self.block(n.body if self.expr(n.test) else n.orelse)
            elif isinstance(n,ast.For) and not n.orelse:
                seq=self.expr(n.iter)
                if type(seq) not in (list,tuple,str) or len(seq)>256: raise Unsupported("Iteração não suportada.")
                for v in seq:
                    self.step(); self.assign(n.target,v); self.block(n.body)
            elif isinstance(n,ast.Assert):
                if not self.expr(n.test): raise AssertionError("assert falhou")
            elif isinstance(n,ast.Pass): pass
            else: raise Unsupported("Instrução não suportada: "+type(n).__name__+".")

def run_python(source):
    if not isinstance(source,str) or not source.strip() or len(source)>12000:
        return {"status":"unsupported","output":"Informe código Python de até 12 KB."}
    machine=Machine()
    try:
        root=ast.parse(source)
        if sum(1 for _ in ast.walk(root))>1500: raise Unsupported("Código muito complexo.")
        # Validate the entire syntax tree even for unreachable statements.
        allowed=(ast.Module,ast.Expr,ast.Assign,ast.If,ast.For,ast.Assert,ast.Pass,ast.Constant,ast.Name,ast.Load,ast.Store,ast.List,ast.Tuple,ast.UnaryOp,ast.BinOp,ast.Compare,ast.BoolOp,ast.Subscript,ast.Call,ast.Not,ast.USub,ast.UAdd,ast.Add,ast.Sub,ast.Mult,ast.Div,ast.FloorDiv,ast.Mod,ast.Pow,ast.Eq,ast.NotEq,ast.Lt,ast.LtE,ast.Gt,ast.GtE,ast.In,ast.NotIn,ast.And,ast.Or)
        for n in ast.walk(root):
            if not isinstance(n,allowed): raise Unsupported("Construção não suportada: "+type(n).__name__+".")
            if isinstance(n,ast.Call) and (not isinstance(n.func,ast.Name) or n.func.id not in {"print","range","len","sum","min","max","abs","round","str","int","float","bool","sorted"} or n.keywords): raise Unsupported("Função não permitida.")
        machine.block(root.body)
        return {"status":"ok","output":"\n".join(machine.output) or "(sem saída)","steps":machine.steps}
    except Unsupported as e:
        return {"status":"unsupported","output":str(e)}
    except (SyntaxError,ValueError,TypeError,ArithmeticError,IndexError,AssertionError,RecursionError) as e:
        return {"status":"error","output":type(e).__name__+": "+str(e)[:220]}


# Only explicit operational requests; examples and questions about how to install are not actions.
TOOL_PACKAGES={"requests":"requests==2.32.5","pytest":"pytest==8.4.2","numpy":"numpy==2.2.6","rich":"rich==14.1.0","pandas":"pandas==2.2.3","pillow":"pillow==11.3.0","matplotlib":"matplotlib==3.10.3","scipy":"scipy==1.15.3","sympy":"sympy==1.14.0","httpx":"httpx==0.28.1","beautifulsoup4":"beautifulsoup4==4.13.4","openpyxl":"openpyxl==3.1.5","pydantic":"pydantic==2.11.7","flask":"flask==3.1.1","fastapi":"fastapi==0.115.12","python-docx":"python-docx==1.2.0","opencv-python-headless":"opencv-python-headless==4.11.0.86","lxml":"lxml==5.4.0","jinja2":"jinja2==3.1.6","python-pptx":"python-pptx==1.0.2","pypdf":"pypdf==5.4.0","networkx":"networkx==3.4.2","tqdm":"tqdm==4.67.1","scikit-learn":"scikit-learn==1.6.1"}
SYSTEM_TOOLS={"git":"git","curl":"curl","wget":"wget","jq":"jq","ffmpeg":"ffmpeg","nodejs":"nodejs","npm":"npm","ripgrep":"ripgrep","tree":"tree","unzip":"unzip","zip":"zip"}
TOOL_ALIASES={"bs4":"beautifulsoup4","beautiful soup":"beautifulsoup4","pil":"pillow","opencv":"opencv-python-headless","cv2":"opencv-python-headless","sklearn":"scikit-learn","docx":"python-docx","pptx":"python-pptx","node.js":"nodejs","node js":"nodejs","node":"nodejs","rg":"ripgrep"}
RUNTIME_NAMES={"python","python3","pip","pip3","python3.12"}
DIAGNOSTIC_CODE="import sys, os, platform, shutil\nprint('ATLAS_CODESPACE_OK')\nprint('Python:', sys.version.split()[0])\nprint('Sistema:',platform.system(),platform.machine())\nprint('CPU visível:',os.cpu_count())\nprint('Disco temporário:',shutil.disk_usage('/tmp').free)\nprint('Ambiente: contêiner isolado; métricas não representam todos os recursos do host')"
RUNTIME_CODE="import sys, pip\nprint('Python já instalado:',sys.version.split()[0])\nprint('pip:',pip.__version__)\nprint('Interpretador pronto para executar código e instalar bibliotecas.')"

def auto_tool_allowed(kind, spec):
    return kind in ("runtime","diagnostics") or (kind=="package" and spec in TOOL_PACKAGES.values()) or (kind=="system" and spec in SYSTEM_TOOLS.values())


def package_spec(value):
    if not isinstance(value,str) or len(value)>100: return None
    value=value.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}(?:==[0-9][a-z0-9.+-]{0,30})?",value): return None
    return value


def normalize_request(message):
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFKD",message.lower()) if not unicodedata.combining(c)).strip()

def installation_request(message):
    s=normalize_request(message)
    if re.search(r"\b(?:nao|nunca|jamais|sem)\s+(?:me\s+)?(?:instal\w*|baix\w*|abaix\w*)\b",s):
        return False
    if re.match(r"^(?:como|por que|porque|qual|o que|explique|ensine|me ensine|me mostre como)\b",s):
        return False
    return bool(re.search(r"\b(?:instal(?:e|a|ar)|a?baix(?:e|a|ar)|download|pip3?\s+install|apt(?:-get)?\s+install|npm\s+install)\b",s))

def resolve_named_tool(value):
    value=value.strip().lower()
    value=TOOL_ALIASES.get(value,value)
    spec=package_spec(value)
    if not spec: return None
    if spec.split("==")[0] in RUNTIME_NAMES:
        return ("runtime","")
    if spec in SYSTEM_TOOLS:
        return ("system",SYSTEM_TOOLS[spec])
    return ("package",spec)

def installation_intent(message):
    s=normalize_request(message)
    if not installation_request(message): return None
    # No flags, URLs, multiple commands or remote hosts in an installation request.
    if re.search(r"https?://|[;\x60|&<>]|\s--|\b(?:sudo|ssh|senha|credenciais|token)\b",s):
        return ("unsupported","install")
    if re.search(r"\b(?:apt(?:-get)?\s+install)\s+([a-z0-9.-]+)\b",s):
        name=re.search(r"\b(?:apt(?:-get)?\s+install)\s+([a-z0-9.-]+)\b",s).group(1)
        return ("system",name) if name in SYSTEM_TOOLS else ("unsupported","install")
    if re.search(r"\bnpm\s+install\b",s): return ("unsupported","install")
    explicit=re.search(r"\bpip3?\s+install\s+([a-z0-9][a-z0-9._-]*(?:==[a-z0-9.+-]+)?)\b",s)
    if explicit:
        name=explicit.group(1)
        if name.split("==")[0] in RUNTIME_NAMES: return ("runtime","")
        return ("package",name) if package_spec(name) else ("unsupported","install")
    m=re.search(r"\b(?:pacote|biblioteca|ferramenta)\s+(?:python|pypi)\s+([a-z0-9][a-z0-9._-]*(?:==[a-z0-9.+-]+)?)\b",s)
    if m and package_spec(m.group(1)):
        name=m.group(1)
        if name.split("==")[0] in RUNTIME_NAMES: return ("runtime","")
        return ("package",name)
    # Known aliases in a natural-language request. Do not guess when multiple tools are named.
    candidates=[]
    for name in sorted(set(TOOL_PACKAGES)|set(SYSTEM_TOOLS)|set(TOOL_ALIASES)|RUNTIME_NAMES,key=len,reverse=True):
        if re.search(r"(?<![\w.-])"+re.escape(name)+r"(?![\w.-])",s):
            candidate=resolve_named_tool(name)
            if candidate and candidate not in candidates: candidates.append(candidate)
    # "biblioteca Python pandas" refers to pandas, not the interpreter itself.
    specific=[x for x in candidates if x[0]!="runtime"]
    if specific: candidates=specific
    if len(candidates)==1: return candidates[0]
    if len(candidates)>1: return ("unsupported","multiple")
    return ("unsupported","install")

def action_intent(message):
    s=normalize_request(message)
    s=re.sub(r"^(?:por favor[, ]+|atlas[, ]+|pode |poderia |voce pode |quero que voce )+","",s)
    if re.match(r"^(?:como|por que|porque|qual|o que|explique|ensine|me ensine|me mostre como|nao)\b",s):
        return None
    operation=installation_intent(s)
    if operation: return operation
    if re.search(r"\b(?:codespaces?|vps|ambiente linux|computador)\b",s) and not re.search(r"\b(?:alterar|apagar|excluir|desligar|reiniciar|senha|token|instal\w*|baix\w*)\b",s):
        if re.search(r"\b(?:status|diagnostico|recursos|memoria|ram|cpu|disco|versao do python|conexao|conectad[oa]|paread[oa]|acesso|online|funcionando|comunicacao|ping|teste de conexao)\b",s):
            return ("diagnostics","")
    if re.match(r"^(?:execute|executar|roda|rode|rodar|calcule|calcular|teste|testa|testar|crie e execute|gere e execute|faca um teste|faca um calculo|simule|simular|processe|processar|compare com python|use python|utilize python)\b",s) and not re.search(r"\b(?:site|servidor externo|url|https?://|shell|bash|sudo|ssh|comando linux|token|credenciais)\b",s):
        return ("python","")
    return None

def extract_python(text):
    # No guessed or partial code: accept a complete, single Python block or a parseable raw program.
    text=text.strip()
    m=re.fullmatch(r"\x60\x60\x60(?:python|py)\s*\n([\s\S]+?)\n\x60\x60\x60",text,re.I)
    source=m.group(1) if m else text
    if "\x60\x60\x60" in source or not 0<len(source.encode())<=12000:
        raise ValueError("Código incompleto ou inválido")
    tree=ast.parse(source)
    if not tree.body or not any(isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=="print" for n in ast.walk(tree)):
        raise ValueError("Código sem saída verificável")
    return source


def wants_tool_plan(message):
    import unicodedata
    s="".join(c for c in unicodedata.normalize("NFKD",message.lower()) if not unicodedata.combining(c)).strip()
    if re.match(r"^(?:como|por que|porque|qual|o que|explique|ensine|nao|me ensine|me mostre como)\b",s):
        return False
    if re.search(r"\b(?:token|credenciais|senha|sudo|ssh|shell|bash|firewall|servidor externo|site|invasao|invadir)\b|https?://",s):
        return False
    return bool(re.search(r"\b(?:execute|executar|rode|rodar|test[ea]|testar|verifique|verificar|confira|conferir|cheque|checar|calcule|calcular|simule|simular|processe|processar|use|utilize|faca|realize|veja)\b",s) and re.search(r"\b(?:python|codespaces?|vps|computador|calculo|simulacao|teste|dados|numeros|programa|script|codigo|resultado)\b",s))

def parse_tool_plan(text):
    import json
    value=json.loads(text.strip())
    if not isinstance(value,dict) or set(value)!={"action"} or value["action"] not in ("python","diagnostics","none"):
        raise ValueError("Plano inválido")
    return None if value["action"]=="none" else (value["action"],"")


def parse_install_plan(text,message):
    import json
    value=json.loads(text.strip())
    if not isinstance(value,dict) or set(value)!={"name","ecosystem"}: return None
    name=value["name"]
    if not isinstance(name,str) or not package_spec(name) or name.lower() in {"ferramenta","pacote","biblioteca","ambiente","sistema","programa","aplicativo","install","download","python","pypi","debian","linux","codespace","codespaces","github","uma","alguma","nao","cadastrada"}: return None
    normalized=normalize_request(message)
    # Model may extract an explicit name, never silently choose a new dependency.
    if not re.search(r"(?<![\w.-])"+re.escape(name.lower())+r"(?![\w.-])",normalized): return None
    if value["ecosystem"]=="pypi" and name.split("==")[0] not in RUNTIME_NAMES:
        return ("package",name)
    if value["ecosystem"]=="debian" and name in SYSTEM_TOOLS: return ("system",name)
    return None

def github_repository(value):
    from urllib.parse import urlsplit
    if not isinstance(value,str): return None
    try: u=urlsplit(value)
    except ValueError: return None
    if u.scheme!="https" or u.netloc!="github.com" or u.query or u.fragment: return None
    parts=u.path.strip("/").split("/")
    if len(parts)!=2: return None
    owner,name=parts
    if name.endswith(".git"): name=name[:-4]
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}",owner) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}",name) or name in (".",".."): return None
    if owner.lower() in ("topics","search","settings","marketplace","orgs","users","features"): return None
    return owner+"/"+name

def repository_snapshot(value):
    if not isinstance(value,str): return None
    m=re.fullmatch(r"([A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100})@([a-f0-9]{40})",value)
    if not m or github_repository("https://github.com/"+m.group(1))!=m.group(1): return None
    return m.group(1),m.group(2)

def dependency_from_error(output,source):
    # Resolve only imports present in the actual reviewed program and in the fixed catalog.
    m=re.search(r"ModuleNotFoundError: No module named ['\"]([a-zA-Z0-9_]+)['\"]",output or "")
    if not m: return None
    name=m.group(1)
    try:
        tree=ast.parse(source)
        imports={a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n,ast.Import) for a in n.names}
        imports.update(n.module.split(".")[0] for n in ast.walk(tree) if isinstance(n,ast.ImportFrom) and n.module and n.level==0)
    except SyntaxError: return None
    if name not in imports: return None
    package=TOOL_ALIASES.get(name.lower(),name.lower())
    return package if package in TOOL_PACKAGES else None


def github_lookup(message):
    s=normalize_request(message)
    if not re.search(r"\bgithub\b",s) or re.search(r"\b(?:nao|nunca|jamais)\s+(?:procure|pesquise|busque|baix\w*|instal\w*)\b",s): return None,None
    if not re.search(r"\b(?:procure|pesquise|busque|encontre|ache|instal(?:e|ar|a)|a?baix(?:e|ar|a)|download)\b",s): return None,None
    if re.search(r"https?://|[;|&<>]|\b(?:token|senha|credenciais)\b",s): return None,None
    m=re.search(r"(?<![\w./-])([a-z0-9][a-z0-9-]{0,38}/[a-z0-9_.-]{1,100})(?![\w./-])",s)
    if m:
        repo=github_repository("https://github.com/"+m.group(1).rstrip("."))
        if repo: return repo,None
    m=re.search(r"\b(?:procure|pesquise|busque|encontre|ache|instal(?:e|ar|a)|a?baix(?:e|ar|a)|download)\s+(?:(?:a|o|uma|um|ferramenta|biblioteca|repositorio|projeto|sobre)\s+)*(.{2,100}?)\s+(?:no|do|pelo|na)\s+github\b",s)
    if not m: return None,None
    query=m.group(1).strip()
    if not re.fullmatch(r"[a-z0-9][a-z0-9 ._+-]{1,99}",query): return None,None
    return None,query
