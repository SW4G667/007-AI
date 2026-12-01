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
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
client=urllib.request.build_opener(NoRedirect)

def api(token, path, data):
    req=urllib.request.Request(BASE+"/api/luxes/codespace/"+path,data=json.dumps(data).encode(),headers={"X-Runner-Token":token,"Content-Type":"application/json"},method="POST")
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
        print("\nPedido Python recebido. Revise antes de executar:",flush=True)
        # Print repr so control characters in supplied code cannot alter the terminal.
        print(repr(task.get("code","")),flush=True)
        import select,sys
        print("Digite sim em até 60 segundos para executar sem rede e sem acesso aos arquivos do host: ",end="",flush=True)
        ready,_,_=select.select([sys.stdin],[],[],60)
        approved=bool(ready and sys.stdin.readline().strip().lower()=="sim")
        status,output=run_code(task) if approved else ("declined","Execução não aprovada no Codespace.")
        try:
            api(token,"result",{"id":task["id"],"status":status,"output":output})
            print("Resultado enviado:",status,flush=True)
        except Exception as exc: print("Resultado não confirmado:",type(exc).__name__,flush=True)

if __name__=="__main__":
    try:main()
    except KeyboardInterrupt:print("\nExecutor encerrado.")
