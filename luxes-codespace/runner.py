"""Local, user-approved offline Python executor. No remote shell or host mounts."""
import getpass
import json
import os
import re
import selectors
import subprocess
import time
import urllib.request
import urllib.error

BASE="https://china12n-007-ai-agent-runtime.hf.space"
IMAGE="python:3.12-slim"
PACKAGES={"requests":"requests==2.32.5","pytest":"pytest==8.4.2","numpy":"numpy==2.2.6","rich":"rich==14.1.0"}
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
client=urllib.request.build_opener(NoRedirect)

def api(token, path, data):
    req=urllib.request.Request(BASE+"/api/luxes/codespace/"+path,data=json.dumps(data).encode(),headers={"X-Runner-Token":token,"Content-Type":"application/json","X-Runner-Protocol":"2"},method="POST")
    with client.open(req,timeout=15) as r:
        return json.loads(r.read(48000))

def run_code(task):
    code=task["code"]; ident=task["id"]
    if not re.fullmatch(r"[0-9a-f-]{36}",ident) or not isinstance(code,str) or not 0<len(code.encode())<=12000:
        return "unavailable","Tarefa inválida."
    name="luxes-python-"+ident
    args=["docker","run","--rm","--pull=never","--name",name,"-i","--network","none","--memory=512m","--memory-swap=512m","--cpus=1","--pids-limit=32","--cap-drop=ALL","--security-opt=no-new-privileges","--read-only","--user","65534:65534","--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=32m","--workdir","/tmp",IMAGE,"python","-I","-B","-"]
    output=bytearray()
    p=None
    try:
        p=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        p.stdin.write(code.encode());p.stdin.close()
        with selectors.DefaultSelector() as sel:
            sel.register(p.stdout,selectors.EVENT_READ)
            deadline=time.monotonic()+20
            while True:
                left=deadline-time.monotonic()
                if left<=0: return "timeout",output.decode(errors="replace")+"\nTempo de execução esgotado."
                for key,_ in sel.select(min(left,.25)):
                    chunk=os.read(key.fd,4096)
                    if not chunk:
                        p.wait(timeout=max(.1,left))
                        return ("ok" if p.returncode==0 else "error"),output.decode(errors="replace")
                    output.extend(chunk[:max(0,4000-len(output))])
                    if len(output)>=4000: return "error",output.decode(errors="replace")+"\nLimite de saída atingido."
    except Exception as exc:
        return "unavailable","Falha no executor: "+type(exc).__name__
    finally:
        if p is not None:
            if p.poll() is None:
                p.kill()
                try:p.wait(timeout=3)
                except subprocess.TimeoutExpired:pass
            try:subprocess.run(["docker","rm","-f",name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
            except Exception:pass

def install_package(package):
    global IMAGE
    if package not in PACKAGES: return "unavailable","Pacote não cadastrado."
    # Network only during installation of the fixed wheel; no repository context or host mounts.
    target="luxes-python:tools-"+os.urandom(8).hex()
    spec=PACKAGES[package]
    dockerfile="FROM "+IMAGE+"\nRUN python -m pip --isolated install --disable-pip-version-check --no-cache-dir --only-binary=:all: "+spec+"\nRUN python -c \"import importlib.metadata as m; print(m.version('"+package+"'))\"\n"
    try:
        p=subprocess.run(["docker","build","--pull=false","--tag",target,"-"],input=dockerfile,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=180)
        if p.returncode: return "error",p.stdout[-3500:]
        check=subprocess.run(["docker","run","--rm","--pull=never","--network","none","--cap-drop=ALL","--security-opt=no-new-privileges","--read-only","--user","65534:65534",target,"python","-I","-B","-c","import importlib.metadata as m; print(m.version("+repr(package)+"))"],capture_output=True,text=True,timeout=15)
        if check.returncode or check.stdout.strip()!=spec.split("==")[1]: return "error","Instalação não verificada."
        IMAGE=target
        return "ok","Pacote instalado na imagem isolada: "+spec+"\nVersão verificada: "+check.stdout.strip()+"\nDisponível para as próximas execuções desta sessão."
    except subprocess.TimeoutExpired:
        return "timeout","Tempo limite de instalação; nenhuma instalação confirmada."
    except OSError as exc:
        return "unavailable","Falha Docker: "+type(exc).__name__

def main():
    subprocess.run(["docker","image","inspect",IMAGE],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    token=getpass.getpass("Código de pareamento Luxes (não é a chave do GitHub): ").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,60}",token): raise SystemExit("Código de pareamento inválido.")
    print("Conectando à Luxes. Ctrl+C encerra. Nenhuma porta pública será aberta.",flush=True)
    connected=False
    while True:
        try: task=api(token,"poll",{})["task"]
        except urllib.error.HTTPError as e:
            if e.code==401: raise SystemExit("Pareamento expirado. Gere um novo código.")
            print("Conexão indisponível: HTTP",e.code,flush=True);time.sleep(5);continue
        except (OSError,ValueError,KeyError) as e:
            print("Falha temporária de conexão:",type(e).__name__,flush=True);time.sleep(5);continue
        if not connected:
            print("LUXES_CODESPACE_CONNECTED",flush=True);connected=True
        if not task:time.sleep(2);continue
        kind=task.get("kind","python")
        package=task.get("package","")
        print("\nPedido recebido. Revise antes de executar:",flush=True)
        print(("Instalar no Docker: "+PACKAGES[package]) if kind=="package" and package in PACKAGES else repr(task.get("code","")),flush=True)
        import select,sys
        print("Digite sim em até 60 segundos. "+("Rede apenas para baixar pacote cadastrado, sem arquivos do host: " if kind=="package" else "Python sem rede e sem arquivos do host: "),end="",flush=True)
        ready,_,_=select.select([sys.stdin],[],[],60)
        approved=bool(ready and sys.stdin.readline().strip().lower()=="sim")
        if not approved: status,output="declined","Execução não aprovada no Codespace."
        elif kind=="python": status,output=run_code(task)
        elif kind=="package": status,output=install_package(package)
        else: status,output="unavailable","Tipo de tarefa desconhecido."
        try:
            api(token,"result",{"id":task["id"],"status":status,"output":output})
            print("Resultado enviado:",status,flush=True)
        except Exception as exc: print("Resultado não confirmado:",type(exc).__name__,flush=True)

if __name__=="__main__":
    try:main()
    except KeyboardInterrupt:print("\nExecutor encerrado.")
