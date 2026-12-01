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
BASE_IMAGE="python:3.12-slim"
IMAGE=BASE_IMAGE
INSTALLED={}
WEB_APPROVAL=False
def package_spec(value):
    if not isinstance(value,str) or len(value)>100: return None
    value=value.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}(?:==[0-9][a-z0-9.+-]{0,30})?",value): return None
    return value

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
client=urllib.request.build_opener(NoRedirect)

def api(token, path, data):
    req=urllib.request.Request(BASE+"/api/luxes/codespace/"+path,data=json.dumps(data).encode(),headers={"X-Runner-Token":token,"Content-Type":"application/json","X-Runner-Protocol":"3","X-Runner-Approval":"web" if WEB_APPROVAL else "local"},method="POST")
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
    spec=package_spec(package)
    if not spec: return "unavailable","Nome de pacote inválido."
    name=spec.split("==")[0]
    key=re.sub(r"[-_.]+","-",name)
    if key not in INSTALLED and len(INSTALLED)>=16: return "unavailable","Limite de 16 pacotes diretos nesta sessão."
    target="luxes-python:tools-"+os.urandom(8).hex()
    requested={**INSTALLED,key:spec}
    # Rebuild from clean image: no Python process after installing wheels while network is enabled.
    dockerfile="FROM "+BASE_IMAGE+"\nRUN python -m pip --isolated install --index-url https://pypi.org/simple --disable-pip-version-check --no-cache-dir --only-binary=:all: --quiet "+" ".join(requested.values())+"\n"
    try:
        p=subprocess.run(["docker","build","--pull=false","--tag",target,"-"],input=dockerfile,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=180)
        if p.returncode: return "error",p.stdout[-3500:]
        # Verify distribution metadata without importing package modules or using network.
        check=subprocess.run(["docker","run","--rm","--pull=never","--network","none","--cap-drop=ALL","--security-opt=no-new-privileges","--read-only","--user","65534:65534","--memory=512m","--cpus=1","--pids-limit=32",target,"python","-I","-S","-B","-c","import importlib.metadata as m,sysconfig; ds=m.distributions(path=[sysconfig.get_path('purelib'),sysconfig.get_path('platlib')]); import re; canon=lambda n:re.sub(r'[-_.]+','-',n.lower()); print(next(d.version for d in ds if canon(d.metadata['Name'])=="+repr(key)+"))"],capture_output=True,text=True,timeout=15)
        version=check.stdout.strip()
        if check.returncode or not package_spec(name+"=="+version) or ("==" in spec and version!=spec.split("==")[1]): return "error","Instalação não verificada."
        INSTALLED[key]=name+"=="+version
        IMAGE=target
        return "ok","Pacote instalado na imagem isolada: "+INSTALLED[key]+"\nDisponível para as próximas execuções desta sessão."
    except subprocess.TimeoutExpired:
        return "timeout","Tempo limite de instalação; nenhuma instalação confirmada."
    except OSError as exc:
        return "unavailable","Falha Docker: "+type(exc).__name__

def detach():
    # Token stays in process memory; private local log excludes code and tokens.
    from pathlib import Path
    state=Path.home()/".local/state/luxes"
    state.mkdir(mode=0o700,parents=True,exist_ok=True)
    os.chmod(state,0o700)
    pid=os.fork()
    if pid:
        print("Executor iniciado em segundo plano. PID: "+str(pid)+". Log: "+str(state/"runner.log"),flush=True)
        os._exit(0)
    os.setsid()
    os.umask(0o077)
    fd=os.open(state/"runner.log",os.O_WRONLY|os.O_CREAT|os.O_APPEND,0o600)
    os.fchmod(fd,0o600)
    null=os.open(os.devnull,os.O_RDONLY)
    os.dup2(null,0); os.dup2(fd,1); os.dup2(fd,2)
    os.close(fd); os.close(null)

def main():
    global WEB_APPROVAL
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--background",action="store_true",help="Executar separado do navegador; aprovações na Luxes")
    args=parser.parse_args()
    WEB_APPROVAL=args.background
    subprocess.run(["docker","image","inspect",IMAGE],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    token=getpass.getpass("Código de pareamento Luxes (não é a chave do GitHub): ").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,60}",token): raise SystemExit("Código de pareamento inválido.")
    if WEB_APPROVAL: detach()
    print("Conectando à Luxes. Nenhuma porta pública será aberta.",flush=True)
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
        if WEB_APPROVAL:
            approved=task.get("approved") is True
        else:
            print("\nPedido recebido. Revise antes de executar:",flush=True)
            print(("Instalar no Docker: "+package) if kind=="package" and package_spec(package) else repr(task.get("code","")),flush=True)
            import select,sys
            print("Digite sim em até 60 segundos para aprovar: ",end="",flush=True)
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
