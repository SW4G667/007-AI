"""Local, user-approved offline Python executor. No remote shell or host mounts."""
import getpass
import fcntl
from pathlib import Path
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
AUTO_TOOLS=False
TOOL_PACKAGES={"requests":"requests==2.32.5","pytest":"pytest==8.4.2","numpy":"numpy==2.2.6","rich":"rich==14.1.0","pandas":"pandas==2.2.3","pillow":"pillow==11.3.0","matplotlib":"matplotlib==3.10.3","scipy":"scipy==1.15.3","sympy":"sympy==1.14.0","httpx":"httpx==0.28.1","beautifulsoup4":"beautifulsoup4==4.13.4","openpyxl":"openpyxl==3.1.5","pydantic":"pydantic==2.11.7","flask":"flask==3.1.1","fastapi":"fastapi==0.115.12","python-docx":"python-docx==1.2.0","opencv-python-headless":"opencv-python-headless==4.11.0.86","lxml":"lxml==5.4.0","jinja2":"jinja2==3.1.6","python-pptx":"python-pptx==1.0.2","pypdf":"pypdf==5.4.0","networkx":"networkx==3.4.2","tqdm":"tqdm==4.67.1","scikit-learn":"scikit-learn==1.6.1"}
SYSTEM_TOOLS={"git":"git","curl":"curl","wget":"wget","jq":"jq","ffmpeg":"ffmpeg","nodejs":"nodejs","npm":"npm","ripgrep":"ripgrep","tree":"tree","unzip":"unzip","zip":"zip"}
INSTALLED_SYSTEM=set()
DIAGNOSTIC_CODE="import sys, os, platform, shutil\nprint('ATLAS_CODESPACE_OK')\nprint('Python:', sys.version.split()[0])\nprint('Sistema:',platform.system(),platform.machine())\nprint('CPU visível:',os.cpu_count())\nprint('Disco temporário:',shutil.disk_usage('/tmp').free)\nprint('Ambiente: contêiner isolado; métricas não representam todos os recursos do host')"
RUNTIME_CODE="import sys, pip\nprint('Python já instalado:',sys.version.split()[0])\nprint('pip:',pip.__version__)\nprint('Interpretador pronto para executar código e instalar bibliotecas.')"

def auto_tool_allowed(kind, spec):
    return kind in ("runtime","diagnostics") or (kind=="package" and spec in TOOL_PACKAGES.values()) or (kind=="system" and spec in SYSTEM_TOOLS.values())

def package_spec(value):
    if not isinstance(value,str) or len(value)>100: return None
    value=value.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}(?:==[0-9][a-z0-9.+-]{0,30})?",value): return None
    return value

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
client=urllib.request.build_opener(NoRedirect)

def api(token, path, data):
    req=urllib.request.Request(BASE+"/api/luxes/codespace/"+path,data=json.dumps(data).encode(),headers={"X-Runner-Token":token,"Content-Type":"application/json","X-Runner-Protocol":"6","X-Runner-Approval":"auto-tools" if AUTO_TOOLS else "web" if WEB_APPROVAL else "local"},method="POST")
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

def build_tools(target,dockerfile,report):
    from collections import deque
    output=deque(maxlen=80)
    p=None
    try:
        p=subprocess.Popen(["docker","build","--progress=plain","--pull=false","--tag",target,"-"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        p.stdin.write(dockerfile.encode());p.stdin.close()
        buffer=b""
        deadline=time.monotonic()+220
        report("download")
        with selectors.DefaultSelector() as sel:
            sel.register(p.stdout,selectors.EVENT_READ)
            while True:
                remaining=deadline-time.monotonic()
                if remaining<=0: raise subprocess.TimeoutExpired("docker build",220)
                for key,_ in sel.select(min(remaining,.5)):
                    chunk=os.read(key.fd,4096)
                    if not chunk:
                        if buffer: output.append(buffer.decode(errors="replace")[-500:])
                        return p.wait(timeout=max(.1,remaining)),"\n".join(output)
                    buffer+=chunk
                    lines=buffer.split(b"\n");buffer=lines.pop()[-8192:]
                    for raw in lines:
                        line=raw.decode(errors="replace")
                        output.append(line[-500:])
                        print("[Docker] "+line[-500:].encode("unicode_escape").decode("ascii"),flush=True)
                        # Match emitted marker, not the Dockerfile command in the build header.
                        if re.search(r"^\s*#\d+\s+[\d.]+\s+LUXES_DOWNLOAD_COMPLETE\s*$",line):
                            report("downloaded")
                        if re.search(r"^\s*#\d+\s+[\d.]+\s+LUXES_INSTALL_START\s*$",line):
                            report("install")
    finally:
        if p is not None and p.poll() is None:
            p.kill()
            try:p.wait(timeout=3)
            except subprocess.TimeoutExpired:pass

def install_package(package,report=lambda stage:None,system_tool=False):
    global IMAGE
    spec=package_spec(package)
    if not spec: return "unavailable","Nome de ferramenta inválido."
    name=spec.split("==")[0]
    if name in ("python","python3","python3.12","pip","pip3"):
        return "unavailable","Python e pip já fazem parte da imagem."
    if system_tool and spec not in SYSTEM_TOOLS.values(): return "unavailable","Ferramenta Linux não cadastrada."
    key=re.sub(r"[-_.]+","-",name)
    if system_tool and spec in INSTALLED_SYSTEM:
        return "ok","Ferramenta Linux já verificada nesta sessão: "+spec
    if not system_tool and key in INSTALLED and ("==" not in spec or INSTALLED[key]==spec):
        return "ok","Pacote já verificado nesta sessão: "+INSTALLED[key]
    if not system_tool and key not in INSTALLED and len(INSTALLED)>=24:
        return "unavailable","Limite de 24 bibliotecas diretas nesta sessão."
    target="luxes-python:tools-"+os.urandom(8).hex()
    requested=dict(INSTALLED)
    linux=set(INSTALLED_SYSTEM)
    if system_tool: linux.add(spec)
    else: requested[key]=spec
    dockerfile="FROM "+BASE_IMAGE+"\n"
    if linux:
        names=" ".join(sorted(linux))
        # Trusted repository packages only; no arbitrary user flags or host mounts.
        dockerfile+="RUN rm -f /etc/apt/apt.conf.d/docker-clean && apt-get update -qq && apt-get install --download-only -y --no-install-recommends "+names+" && echo LUXES_DOWNLOAD_COMPLETE\n"
        dockerfile+="RUN --network=none echo LUXES_INSTALL_START && apt-get install --no-download -y --no-install-recommends "+names+" && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb\n"
    if requested:
        names=" ".join(requested.values())
        dockerfile+="RUN python -m pip --isolated download --index-url https://pypi.org/simple --disable-pip-version-check --no-cache-dir --only-binary=:all: --dest /tmp/luxes-wheels "+names+" && echo LUXES_DOWNLOAD_COMPLETE\n"
        dockerfile+="RUN --network=none echo LUXES_INSTALL_START && python -m pip --isolated install --no-index --find-links=/tmp/luxes-wheels --disable-pip-version-check --no-cache-dir --only-binary=:all: "+names+" && rm -rf /tmp/luxes-wheels\n"
    try:
        report("prepare")
        rc,output=build_tools(target,dockerfile,report)
        if rc: return "error",output[-3500:]
        report("verify")
        isolation=["docker","run","--rm","--pull=never","--network","none","--cap-drop=ALL","--security-opt=no-new-privileges","--read-only","--user","65534:65534","--memory=512m","--cpus=1","--pids-limit=32",target]
        if system_tool:
            check=subprocess.run(isolation+["dpkg-query","-W","-f=${Status} ${Version}",spec],capture_output=True,text=True,timeout=15)
            if check.returncode or not check.stdout.startswith("install ok installed "): return "error","Instalação Linux não verificada."
            version=check.stdout.strip().removeprefix("install ok installed ")
            INSTALLED_SYSTEM.add(spec)
            label=spec+" · "+version
        else:
            check=subprocess.run(isolation+["python","-I","-S","-B","-c","import importlib.metadata as m,sysconfig; ds=m.distributions(path=[sysconfig.get_path('purelib'),sysconfig.get_path('platlib')]); import re; canon=lambda n:re.sub(r'[-_.]+','-',n.lower()); print(next(d.version for d in ds if canon(d.metadata['Name'])=="+repr(key)+"))"],capture_output=True,text=True,timeout=15)
            version=check.stdout.strip()
            if check.returncode or not package_spec(name+"=="+version) or ("==" in spec and version!=spec.split("==")[1]): return "error","Instalação não verificada."
            INSTALLED[key]=name+"=="+version
            label=INSTALLED[key]
        previous=IMAGE
        IMAGE=target
        if previous.startswith("luxes-python:tools-"):
            try: subprocess.run(["docker","image","rm",previous],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10)
            except (OSError,subprocess.TimeoutExpired): pass
        return "ok","Ferramenta instalada e verificada no Docker: "+label+"\nDisponível para as próximas execuções desta sessão."
    except subprocess.TimeoutExpired:
        return "timeout","Tempo limite de instalação; nenhuma instalação confirmada."
    except OSError as exc:
        return "unavailable","Falha Docker: "+type(exc).__name__

def download_repository(spec,report):
    m=re.fullmatch(r"([A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100})@([a-f0-9]{40})",spec or "")
    if not m or m.group(1).split("/")[1] in (".",".."): return "unavailable","Repositório inválido."
    owner_name,sha=m.groups()
    root=state_directory()/"sources"
    root.mkdir(mode=0o700,exist_ok=True)
    os.chmod(root,0o700)
    target=root/(owner_name.replace("/","--")+"-"+sha+".zip")
    tmp=root/(target.name+".part-"+os.urandom(6).hex())
    try:
        report("prepare")
        req=urllib.request.Request("https://codeload.github.com/"+owner_name+"/zip/"+sha,headers={"User-Agent":"Luxes-Atlas/5.8"})
        import hashlib
        digest=hashlib.sha256()
        count=0
        report("download")
        with client.open(req,timeout=20) as response, open(tmp,"xb") as out:
            os.chmod(tmp,0o600)
            deadline=time.monotonic()+120
            while True:
                if time.monotonic()>deadline: raise TimeoutError()
                chunk=response.read(65536)
                if not chunk: break
                count+=len(chunk)
                if count>25*1024*1024: raise ValueError("Archive too large")
                digest.update(chunk);out.write(chunk)
        report("downloaded")
        report("verify")
        import zipfile
        if not zipfile.is_zipfile(tmp): raise ValueError("Not a ZIP archive")
        os.replace(tmp,target)
        return "ok","Snapshot baixado, sem extração ou execução: "+target.name+"\nBytes: "+str(count)+"\nSHA-256: "+digest.hexdigest()+"\nPasta privada: "+str(root)
    except Exception as exc:
        return "error","Download não concluído: "+type(exc).__name__
    finally:
        try: tmp.unlink(missing_ok=True)
        except OSError: pass

def state_directory():
    state=Path.home()/".local/state/luxes"
    state.mkdir(mode=0o700,parents=True,exist_ok=True)
    os.chmod(state,0o700)
    return state

def acquire_runner_lock(state):
    fd=os.open(state/"runner.lock",os.O_RDWR|os.O_CREAT,0o600)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        return None
    return fd

def write_state(state, status):
    # Never persist the pairing token or task content.
    tmp=state/"status.tmp"
    tmp.write_text(json.dumps({"status":status,"pid":os.getpid(),"updated":time.time(),"automatic":AUTO_TOOLS}))
    os.chmod(tmp,0o600)
    os.replace(tmp,state/"status.json")

def show_status(state):
    fd=acquire_runner_lock(state)
    if fd is not None:
        os.close(fd)
        print("Executor parado. Inicie novamente se necessário.")
        return
    try:
        v=json.loads((state/"status.json").read_text())
        age=max(0,int(time.time()-v["updated"]))
        status=v["status"]
        if status=="connected" and age<=15:
            print("LUXES_CODESPACE_CONNECTED · conexão confirmada há "+str(age)+" s")
        elif status=="working":
            print("Executor ocupado com uma tarefa.")
        else:
            print("Executor ativo; conexão ainda não confirmada ou desatualizada.")
        print("PID:",v["pid"],"· ferramentas automáticas:", "sim" if v.get("automatic") else "não")
    except (OSError,ValueError,KeyError):
        print("Executor iniciando; consulte novamente.")

def detach(state):
    # Token stays in process memory; private local log excludes code and tokens.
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
    global WEB_APPROVAL,AUTO_TOOLS
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--status",action="store_true",help="Exibe a situação atual do executor")
    parser.add_argument("--background",action="store_true",help="Executar separado do navegador; aprovações na Luxes")
    parser.add_argument("--auto-tools",action="store_true",help="Autoriza previamente diagnósticos fixos e bibliotecas cadastradas, sem aprovação repetida")
    args=parser.parse_args()
    if args.auto_tools and not args.background: parser.error("--auto-tools requer --background")
    state=state_directory()
    if args.status:
        show_status(state)
        return
    lock=acquire_runner_lock(state)
    if lock is None:
        show_status(state)
        print("Não foi iniciado outro executor.")
        return
    WEB_APPROVAL=args.background
    AUTO_TOOLS=args.auto_tools
    subprocess.run(["docker","image","inspect",IMAGE],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    token=getpass.getpass("Código de pareamento Luxes (não é a chave do GitHub): ").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,60}",token): raise SystemExit("Código de pareamento inválido.")
    print("Validando código de pareamento com a Luxes…",flush=True)
    try:
        first=api(token,"poll",{})
        if not isinstance(first,dict) or "task" not in first:
            raise ValueError("Resposta inválida")
    except urllib.error.HTTPError as e:
        if e.code==401: raise SystemExit("Código expirado ou recusado pelo servidor. Gere um novo código na Luxes e tente novamente.")
        raise SystemExit("Não conectado: HTTP "+str(e.code)+". Nenhum executor iniciado.")
    except (OSError,ValueError,KeyError):
        raise SystemExit("Não conectado: falha de comunicação. Nenhum executor iniciado.")
    print("LUXES_CODESPACE_CONNECTED",flush=True)
    if AUTO_TOOLS:
        print("Modo automático: diagnósticos fixos e bibliotecas cadastradas; outras ações exigem aprovação na Luxes.",flush=True)
    if WEB_APPROVAL: detach(state)
    print("LUXES_CODESPACE_CONNECTED",flush=True)
    write_state(state,"connected")
    connected=True
    while True:
        try:
            if first is not None:
                task=first["task"]; first=None
            else:
                task=api(token,"poll",{})["task"]
            write_state(state,"connected")
        except urllib.error.HTTPError as e:
            write_state(state,"disconnected")
            if e.code==401: raise SystemExit("Pareamento expirado. Gere um novo código.")
            print("Conexão indisponível: HTTP",e.code,flush=True);time.sleep(5);continue
        except (OSError,ValueError,KeyError) as e:
            write_state(state,"disconnected")
            print("Falha temporária de conexão:",type(e).__name__,flush=True);time.sleep(5);continue
        if not connected:
            print("LUXES_CODESPACE_CONNECTED",flush=True);connected=True
        if not task:time.sleep(2);continue
        write_state(state,"working")
        kind=task.get("kind","python")
        package=task.get("package","")
        if WEB_APPROVAL:
            approved=task.get("approved") is True
            if task.get("automatic") and not (AUTO_TOOLS and auto_tool_allowed(kind,package)):
                approved=False
        else:
            print("\nPedido recebido. Revise antes de executar:",flush=True)
            print(("Instalar no Docker: "+package) if kind=="package" and package_spec(package) else repr(task.get("code","")),flush=True)
            import select,sys
            print("Digite sim em até 60 segundos para aprovar: ",end="",flush=True)
            ready,_,_=select.select([sys.stdin],[],[],60)
            approved=bool(ready and sys.stdin.readline().strip().lower()=="sim")
        print("[Atlas] Tarefa "+str(task.get("id",""))+" · "+str(kind)+" · "+(str(package) if kind in ("package","system","repo") else "Python isolado"),flush=True)
        if not approved: status,output="declined","Execução não aprovada no Codespace."
        elif kind in ("runtime","diagnostics"):
            status,output=run_code({**task,"code":RUNTIME_CODE if kind=="runtime" else DIAGNOSTIC_CODE})
        elif kind=="python": status,output=run_code(task)
        elif kind in ("package","system","repo"):
            import threading
            finished=threading.Event()
            progress={"stage":"prepare"}
            def report(stage):
                progress["stage"]=stage
                print("[Atlas] Etapa: "+stage,flush=True)
                try: api(token,"progress",{"id":task["id"],"stage":stage})
                except Exception: pass
            def heartbeat():
                while not finished.wait(5):
                    try: api(token,"progress",{"id":task["id"],"stage":progress["stage"]})
                    except Exception: pass
            thread=threading.Thread(target=heartbeat,daemon=True)
            thread.start()
            try:
                status,output=download_repository(package,report) if kind=="repo" else install_package(package,report,system_tool=kind=="system")
            finally:
                finished.set()
        else: status,output="unavailable","Tipo de tarefa desconhecido."
        try:
            api(token,"result",{"id":task["id"],"status":status,"output":output})
            print("Resultado enviado:",status,flush=True)
        except Exception as exc: print("Resultado não confirmado:",type(exc).__name__,flush=True)

if __name__=="__main__":
    try:main()
    except KeyboardInterrupt:print("\nExecutor encerrado.")
