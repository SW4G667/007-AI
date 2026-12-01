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
TOOL_PACKAGES={"requests":"requests==2.32.5","pytest":"pytest==8.4.2","numpy":"numpy==2.2.6","rich":"rich==14.1.0","pandas":"pandas==2.2.3","pillow":"pillow==11.3.0","matplotlib":"matplotlib==3.10.3","scipy":"scipy==1.15.3","sympy":"sympy==1.14.0","httpx":"httpx==0.28.1","beautifulsoup4":"beautifulsoup4==4.13.4","openpyxl":"openpyxl==3.1.5","pydantic":"pydantic==2.11.7","flask":"flask==3.1.1","fastapi":"fastapi==0.115.12","python-docx":"python-docx==1.2.0"}
RUNTIME_NAMES={"python","python3","pip","pip3","python3.12"}
DIAGNOSTIC_CODE="import sys, os, platform, shutil\nprint('ATLAS_CODESPACE_OK')\nprint('Python:', sys.version.split()[0])\nprint('Sistema:',platform.system(),platform.machine())\nprint('CPU visível:',os.cpu_count())\nprint('Disco temporário:',shutil.disk_usage('/tmp').free)\nprint('Ambiente: contêiner isolado; métricas não representam todos os recursos do host')"
RUNTIME_CODE="import sys, pip\nprint('Python já instalado:',sys.version.split()[0])\nprint('pip:',pip.__version__)\nprint('Interpretador pronto para executar código e instalar bibliotecas.')"

def auto_tool_allowed(kind, spec):
    return kind in ("runtime","diagnostics") or (kind=="package" and spec in TOOL_PACKAGES.values())


def package_spec(value):
    if not isinstance(value,str) or len(value)>100: return None
    value=value.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}(?:==[0-9][a-z0-9.+-]{0,30})?",value): return None
    return value


def action_intent(message):
    import unicodedata
    s="".join(c for c in unicodedata.normalize("NFKD",message.lower()) if not unicodedata.combining(c)).strip()
    s=re.sub(r"^(?:por favor[, ]+|atlas[, ]+|pode |poderia |voce pode |quero que voce )+", "", s)
    if re.match(r"^(?:como|por que|porque|qual|o que|explique|ensine|me ensine|me mostre como|nao)\b",s):
        return None
    if re.match(r"^(?:instal(?:e|ar|a)|baix(?:e|ar|a))\s+(?:o\s+)?python\s+3(?:\.12)?(?:[.!]?|\s+(?:no|na|em)\s+.+)$",s):
        return ("runtime","")
    if re.match(r"^(?:instal(?:e|ar|a)|baix(?:e|ar|a)|download|pip(?:3)?\s+install)\b",s):
        s=re.sub(r"[, ]+(?:por favor|para mim|por gentileza)[.!]?$","",s)
        s=re.sub(r"\s+(?:no|na|em)\s+(?:meu |minha |seu |sua |o |a )?(?:codespaces?(?: do github)?|python|ambiente(?: linux)?|vps|computador(?: atlas)?)[.!]?$","",s)
        m=re.fullmatch(r"pip(?:3)?\s+install\s+([a-z0-9._+-]+(?:==[a-z0-9.+-]+)?)[.!]?",s)
        if not m:
            m=re.fullmatch(r"(?:instal(?:e|ar|a)|baix(?:e|ar|a))\s+(?:(?:o|a)\s+)?(?:pacote|biblioteca|ferramenta)\s+(?:python|pypi)\s+([a-z0-9._+-]+(?:==[a-z0-9.+-]+)?)[.!]?",s)
        if m:
            spec=package_spec(m.group(1).rstrip("."))
            return ("runtime","") if spec and spec.split("==")[0] in RUNTIME_NAMES else ("package",spec) if spec else ("unsupported","install")
        m=re.fullmatch(r"(?:instal(?:e|ar|a)|baix(?:e|ar|a))\s+(?:(?:o|a|pacote|biblioteca|ferramenta)\s+)*([a-z0-9._-]+)[.!]?",s)
        if m and m.group(1).rstrip(".") in RUNTIME_NAMES:
            return ("runtime","")
        if m and m.group(1).rstrip(".") in TOOL_PACKAGES:
            return ("package",m.group(1).rstrip("."))
        return ("unsupported","install")
    if re.fullmatch(r"(?:instal(?:e|ar|a)|baix(?:e|ar|a))\s+(?:o\s+)?python(?:\s+3(?:\.12)?)?[.!]?",s):
        return ("runtime","")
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
