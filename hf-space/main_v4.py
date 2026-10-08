from __future__ import annotations

import asyncio
import imaplib
import json
import os
import re
import smtplib
import ssl
import time
import uuid
from urllib.parse import quote_plus

import uvicorn
from fastapi import Header, HTTPException
from pydantic import BaseModel, Field

import main_v3 as runtime
import browser_runtime as browser_runtime_module

VERSION = "2.0.0"
ext = runtime.base
legacy = ext.base
app = runtime.app


def _remove_routes(path: str, method: str | None = None) -> None:
    kept=[]; wanted=method.upper() if method else None
    for route in app.router.routes:
        if getattr(route,"path",None)!=path:
            kept.append(route); continue
        methods={str(x).upper() for x in (getattr(route,"methods",None) or set())}
        if wanted and wanted not in methods: kept.append(route)
    app.router.routes[:]=kept


# ---------- Multi-chat ----------
with legacy.db() as conn:
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at REAL NOT NULL,updated_at REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated ON chat_sessions(updated_at DESC);
    """)
    now=time.time()
    conn.execute("INSERT OR IGNORE INTO chat_sessions(id,title,created_at,updated_at) VALUES(?,?,?,?)",("default","Conversa principal",now,now))
    conn.commit()

class ChatSessionCreate(BaseModel):
    title:str=Field(default="Nova conversa",min_length=1,max_length=120)
class ChatSessionUpdate(BaseModel):
    title:str=Field(min_length=1,max_length=120)

def _ensure_session(session_id:str,title:str|None=None)->None:
    now=time.time(); clean=(title or "Nova conversa").strip()[:120] or "Nova conversa"
    with legacy.db() as conn:
        row=conn.execute("SELECT id FROM chat_sessions WHERE id=?",(session_id,)).fetchone()
        if row: conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?",(now,session_id))
        else: conn.execute("INSERT INTO chat_sessions(id,title,created_at,updated_at) VALUES(?,?,?,?)",(session_id,clean,now,now))
        conn.commit()

def _autotitle(session_id:str,message:str)->None:
    title=re.sub(r"\s+"," ",message).strip()
    if not title:return
    title=title[:58]+("…" if len(title)>58 else "")
    with legacy.db() as conn:
        row=conn.execute("SELECT title FROM chat_sessions WHERE id=?",(session_id,)).fetchone()
        if row and row["title"] in {"Nova conversa","Conversa principal"}:
            conn.execute("UPDATE chat_sessions SET title=?,updated_at=? WHERE id=?",(title,time.time(),session_id));conn.commit()

@app.get("/api/chat/sessions")
async def chat_sessions(x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token)
    with legacy.db() as conn: rows=conn.execute("SELECT id,title,created_at,updated_at FROM chat_sessions ORDER BY updated_at DESC LIMIT 100").fetchall()
    return [dict(r) for r in rows]

@app.post("/api/chat/sessions")
async def create_chat_session(body:ChatSessionCreate,x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token);sid=str(uuid.uuid4());now=time.time();title=body.title.strip()[:120]
    with legacy.db() as conn: conn.execute("INSERT INTO chat_sessions(id,title,created_at,updated_at) VALUES(?,?,?,?)",(sid,title,now,now));conn.commit()
    legacy.add_activity("Conversa criada",title,"OK");return {"id":sid,"title":title,"created_at":now,"updated_at":now}

@app.post("/api/chat/sessions/{session_id}")
async def rename_chat_session(session_id:str,body:ChatSessionUpdate,x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token);title=body.title.strip()[:120]
    with legacy.db() as conn: cur=conn.execute("UPDATE chat_sessions SET title=?,updated_at=? WHERE id=?",(title,time.time(),session_id));conn.commit()
    if not cur.rowcount: raise HTTPException(404,"Conversa não encontrada")
    return {"ok":True,"id":session_id,"title":title}

@app.post("/api/chat/sessions/{session_id}/delete")
async def delete_chat_session(session_id:str,x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token)
    with legacy.db() as conn:
        conn.execute("DELETE FROM chat_messages WHERE session_id=?",(session_id,));cur=conn.execute("DELETE FROM chat_sessions WHERE id=?",(session_id,));conn.commit()
    if not cur.rowcount: raise HTTPException(404,"Conversa não encontrada")
    return {"ok":True}


# ---------- Agent capability grounding ----------
_previous_system=legacy.core.default_system
def _v4_system()->str:
    return _previous_system()+(
      "\n\nRUNTIME 2.0: o Chromium local está conectado e consegue abrir páginas, pesquisar, clicar, preencher e enviar formulários quando isso foi explicitamente solicitado/aprovado. "
      "Você pode conduzir fluxos normais de cadastro em serviços permitidos e elegíveis, mas deve pausar em CAPTCHA, verificação de idade, KYC/documentos, código de verificação, consentimento ou qualquer desafio que exija a pessoa. Nunca tente contornar esses controles. "
      "O operador pode concluir a etapa humana e mandar continuar. O dashboard mostra preview do navegador durante a execução. O construtor também gera sites, bots e sistemas com ZIP. "
      "Nunca diga que não possui navegador, CRM ou construtor quando essas ferramentas estiverem ativas. Priorize execução real e depois relate o resultado."
    )
legacy.core.default_system=_v4_system

URL_TOKEN=re.compile(r"(?P<url>https?://[^\s]+|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:/[^\s]*)?)",re.I)
BROWSER_INTENT=re.compile(r"\b(abra|abrir|acesse|acessar|navegue|navegar|pesquise\s+na\s+internet|procure\s+no\s+navegador|browser)\b",re.I)
PROJECT_INTENT=re.compile(r"\b(crie|criar|fa[cç]a|fazer|monte|montar|build|buildar|desenvolva|desenvolver)\b",re.I)
PROJECT_KIND=re.compile(r"\b(site|landing\s*page|loja|dashboard|bot|sistema|api|app|aplicativo)\b",re.I)
CAPTCHA_RE=re.compile(r"captcha|recaptcha|hcaptcha|turnstile|verify you are human|n[aã]o sou um rob[oô]|tr[aá]fego incomum",re.I)
ACCOUNT_FLOW=re.compile(r"\b(criar conta|cadastro|cadastrar|sign\s*up|registrar|registro)\b",re.I)

# Signup can proceed, but security/identity challenges remain human-only.
browser_runtime_module.ACCOUNT_OR_BYPASS=re.compile(r"(captcha|recaptcha|hcaptcha|turnstile|verification.?code|c[oó]digo.?de.?verifica|kyc|verifica[cç][aã]o.?de.?idade|documento|cpf)",re.I)

def _normalize_url(value:str)->str:
    value=(value or "").strip().strip(".,;)")
    if value and not re.match(r"^https?://",value,re.I):value="https://"+value
    return value

def _human_gate(snapshot:dict)->dict:
    text=f"{snapshot.get('title','')}\n{snapshot.get('text','')}"[:45000]
    if CAPTCHA_RE.search(text):
        snapshot["human_action_required"]=True;snapshot["human_action_reason"]="captcha";snapshot["human_action_message"]="CAPTCHA detectado. Resolva manualmente e depois use Continuar."
    else:snapshot["human_action_required"]=False
    return snapshot

async def _browser_search(query:str)->dict:
    # Use DuckDuckGo first to avoid Google's automated-traffic interstitial.
    return _human_gate(await legacy.browser.open("https://duckduckgo.com/?q="+quote_plus(query.strip())))

_remove_routes("/api/browser/action","POST")
@app.post("/api/browser/action")
async def browser_action_v4(body:legacy.BrowserActionIn,x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token);data=body.model_dump();action=body.action
    if action=="search":result=await _browser_search(body.value or "")
    elif action=="goto":
        data["url"]=_normalize_url(body.url or body.value or "");result=_human_gate(await legacy.browser.action(data))
    else:result=_human_gate(await legacy.browser.action(data))
    if action in {"goto","search","back","forward","click","submit"}:legacy.add_activity("Navegação web",f"{action}: {result.get('url','')}")
    return result


# ---------- Smarter chat orchestration ----------
_remove_routes("/api/chat","POST")
def _project_request(message:str)->dict|None:
    if not(PROJECT_INTENT.search(message) and PROJECT_KIND.search(message)):return None
    low=message.lower();kind="bot" if "bot" in low else "system" if re.search(r"\b(sistema|api|app|aplicativo)\b",low) else "site"
    q=re.search(r"[\"“']([^\"”']{3,80})[\"”']",message)
    name=q.group(1).strip() if q else {"site":"Site criado pelo Agente","bot":"Bot criado pelo Agente","system":"Sistema criado pelo Agente"}[kind]
    return {"type":"project_request","kind":kind,"name":name[:120],"prompt":re.sub(r"\s+"," ",message).strip()[:12000]}

@app.post("/api/chat")
async def chat_v4(body:legacy.ChatIn,x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token);_ensure_session(body.session_id);now=time.time()
    with legacy.db() as conn:
        conn.execute("INSERT INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",(str(uuid.uuid4()),body.session_id,"user",body.message,now));conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?",(now,body.session_id));conn.commit()
    _autotitle(body.session_id,body.message);previous=legacy._chat_rows(body.session_id,22)[:-1];actions=[];contexts=[]
    if legacy.RESEARCH_CHAT.search(body.message) and legacy.LEAD_CHAT.search(body.message):
        leads=await legacy.core.discover_leads(body.message,"",legacy.get_memory_value("default_location",""),6);compact=[{"id":x["id"],"name":x["name"],"url":x["url"],"score":x["score"]} for x in leads[:6]]
        if compact:actions.append({"type":"lead_discovery","count":len(compact)});contexts.append({"tool":"lead_discovery","saved_to_crm":True,"leads":compact});legacy.add_activity("Leads pesquisados pelo chat",f"{len(compact)} salvos")
    match=URL_TOKEN.search(body.message);snap=None
    try:
        if match and (BROWSER_INTENT.search(body.message) or ACCOUNT_FLOW.search(body.message)):snap=_human_gate(await legacy.browser.open(_normalize_url(match.group("url"))))
        elif BROWSER_INTENT.search(body.message):
            query=re.sub(BROWSER_INTENT," ",body.message);query=re.sub(r"\s+"," ",query).strip(" .,:;") or body.message;snap=await _browser_search(query)
    except Exception as exc:contexts.append({"tool":"browser","error":str(exc)[:500]})
    if snap:
        actions.append({"type":"browser","url":snap.get("url",""),"title":snap.get("title",""),"human_action_required":bool(snap.get("human_action_required")),"human_action_reason":snap.get("human_action_reason")});contexts.append({"tool":"browser","url":snap.get("url",""),"title":snap.get("title",""),"text":str(snap.get("text",""))[:9000],"human_action_required":bool(snap.get("human_action_required"))});legacy.add_activity("Navegador usado pelo chat",snap.get("url",""),"OK")
    req=_project_request(body.message)
    if req:actions.append(req);contexts.append({"tool":"project_builder","status":"ready_to_build","kind":req["kind"],"name":req["name"]})
    reply=await legacy.core.chat(body.message,body.system,history=previous,tool_context=json.dumps(contexts,ensure_ascii=False) if contexts else None)
    with legacy.db() as conn:
        conn.execute("INSERT INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",(str(uuid.uuid4()),body.session_id,"assistant",reply,time.time()));conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?",(time.time(),body.session_id));conn.commit()
    legacy.add_activity("Chat respondido",body.message[:180]);return {"reply":reply,"model":legacy.core.model_name,"actions":actions,"session_id":body.session_id}


# ---------- Email: app-password normalization + SMTP/IMAP diagnostics ----------
_remove_routes("/api/email/config","POST");_remove_routes("/api/email/test","POST")
@app.post("/api/email/config")
async def email_config_v4(body:ext.EmailConfigIn,x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token);data=body.model_dump();email=str(data.get("email") or "").strip();password=str(data.get("app_password") or "")
    if email.lower().endswith("@gmail.com") or "gmail" in str(data.get("smtp_host") or "").lower():password=re.sub(r"\s+","",password)
    data["email"]=email;data["app_password"]=password;ext._save_secret("email",data);legacy.add_activity("E-mail configurado",email,"OK");return {"ok":True,"email":email,"credential_type":"app-password"}

@app.post("/api/email/test")
async def email_test_v4(x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token);cfg=ext._load_secret("email")
    if not cfg:raise HTTPException(400,"Configure o e-mail primeiro")
    def smtp_test():
        host=str(cfg.get("smtp_host") or "smtp.gmail.com");port=int(cfg.get("smtp_port") or 587)
        if port==465:
            with smtplib.SMTP_SSL(host,port,timeout=25,context=ssl.create_default_context()) as c:c.login(cfg["email"],cfg["app_password"])
        else:
            with smtplib.SMTP(host,port,timeout=25) as c:c.ehlo();c.starttls(context=ssl.create_default_context());c.ehlo();c.login(cfg["email"],cfg["app_password"])
    def imap_test():
        host=str(cfg.get("imap_host") or "imap.gmail.com")
        with imaplib.IMAP4_SSL(host,993,ssl_context=ssl.create_default_context(),timeout=25) as c:
            status,_=c.login(cfg["email"],cfg["app_password"])
            if status!="OK":raise RuntimeError("IMAP recusou a autenticação")
    se=ie=None
    try:await asyncio.to_thread(smtp_test)
    except Exception as exc:se=str(exc)[:300]
    try:await asyncio.to_thread(imap_test)
    except Exception as exc:ie=str(exc)[:300]
    if se or ie:
        parts=[]
        if se:parts.append("SMTP: "+se)
        if ie:parts.append("IMAP: "+ie)
        raise HTTPException(400," | ".join(parts)+" Verifique se você usou uma senha de aplicativo válida, não a senha normal da conta.")
    legacy.add_activity("E-mail testado",str(cfg.get("email") or ""),"OK");return {"ok":True,"message":"SMTP e IMAP autenticados com sucesso","smtp":True,"imap":True}


# ---------- Integrations + health ----------
_remove_routes("/api/integrations/status","GET")
@app.get("/api/integrations/status")
async def integrations_v4(x_agent_token:str|None=Header(default=None)):
    legacy.require_token(x_agent_token);email=ext._load_secret("email")
    return {"browser":{"connected":True,"provider":"Chromium","mode":legacy.browser.mode},"email":{"connected":bool(email),"provider":"E-mail","mode":"SMTP + IMAP / senha de aplicativo"},"supabase":{"connected":False,"provider":"Supabase","mode":"Disponível por projeto/navegador"},"github":{"connected":False,"provider":"GitHub","mode":"Conector opcional"},"vercel":{"connected":False,"provider":"Vercel","mode":"Deploy opcional"},"discord":{"connected":False,"provider":"Discord","mode":"Conector opcional"},"telegram":{"connected":False,"provider":"Telegram","mode":"Conector opcional"},"magnuspay":{"connected":False,"provider":"MagnusPay","mode":"PIX preparado; produção desativada"}}

for hp in ("/health","/health-v2"):_remove_routes(hp,"GET")
async def _health():
    return {"ok":True,"version":VERSION,"model":legacy.core.model_name,"model_loaded":legacy.core.model_loaded,"agent_engine":"tool-augmented","browser_ready":legacy.browser.ready,"browser_mode":legacy.browser.mode,"control_token_configured":bool(legacy.CONTROL_TOKEN),"uptime_seconds":int(time.time()-legacy.started_at),"capabilities":["multi_chat","persistent_memory","agentic_research","lead_discovery","crm","browser_preview","browser_navigation","approved_form_actions","human_verification_handoff","email_app_password","project_builder","project_zip_delivery","pwa_dashboard"]}
@app.get("/health")
async def health_v4():return await _health()
@app.get("/health-v2")
async def health_v4_alias():return await _health()

if __name__=="__main__":
    legacy.init_db()
    try:runtime._zerogpu_startup()
    except Exception as exc:print(f"zerogpu startup warning: {exc}",flush=True)
    uvicorn.run(app,host="0.0.0.0",port=int(os.environ.get("APP_PORT") or 7860))
