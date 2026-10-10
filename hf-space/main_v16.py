from __future__ import annotations

import asyncio
import json
import os
import re
import threading
import time
import uuid
from typing import Any, AsyncIterator

from fastapi import Header

import main_v15 as v15
import vision_runtime

app = v15.app
v14 = v15.v14
v13 = v15.v13
v12 = v15.v12
v10 = v14.v10
legacy = v15.legacy
pool = v15.pool
VERSION = "6.2.0"
v12.VERSION = VERSION

# The old V8 worker treated every message as a team project. This layer keeps the
# durable queue/browser/database surface, but chooses the smallest execution path
# that can truthfully complete the request.
TEAM_RE = re.compile(r"\b(equipe|team|todos os agentes|v[aá]rios agentes|colabore|colabora[cç][aã]o|em paralelo)\b", re.I)
DIALOGUE_RE = re.compile(r"\b(conversem|conversar\s+entre\s+(voc[eê]s|si)|falem\s+entre\s+(voc[eê]s|si)|dialoguem|discutam\s+entre\s+(voc[eê]s|si))\b", re.I)
RESEARCH_ACTION_RE = re.compile(r"\b(pesquis|procure|busque|encontre|naveg|browser|google|site|url|fonte|not[ií]cia|hoje|agora|atual|lead|prospect|empresa|mercado|concorrent|crm)\w*\b", re.I)
BUILD_ACTION_RE = re.compile(r"\b(crie|construa|implemente|corrija|edite|altere|refator|c[oó]digo|frontend|backend|site|landing|app|bot|github|repo|commit|deploy|vercel|supabase|arquivo|projeto)\w*\b", re.I)
COMM_ACTION_RE = re.compile(r"\b(email|e-mail|gmail|enviar|responder|mensagem|notifica[cç][aã]o|pagamento|pix|magnus)\w*\b", re.I)
MULTI_STEP_RE = re.compile(r"\b(e depois|depois disso|em seguida|tamb[eé]m|al[eé]m disso|ao mesmo tempo|junto com|e pesquise|e publique|e faça deploy)\b", re.I)
GREETING_RE = re.compile(r"^\s*(oi+|ol[aá]+|opa+|e\s*a[ií]+|bom dia|boa tarde|boa noite|valeu|obrigad[oa]|thanks|hello|hi)[!?.\s]*$", re.I)
BROWSER_DIRECT_RE = re.compile(r"\b(abra|abrir|acesse|acessar|entre\s+no|v[aá]\s+ao|crie\s+(?:uma?\s+)?conta|cadastro|cadastrar)\b", re.I)
INSTAGRAM_RE = re.compile(r"\binstagram\b", re.I)
CONTINUE_BROWSER_RE = re.compile(r"^\s*(continue|continuar|pode\s+continuar|pronto|fiz\s+login|j[aá]\s+entrei|devolvi\s+o\s+controle)[.!\s]*$", re.I)


def _waiting_browser_job(job: dict[str, Any]) -> str | None:
    conversation = str(job.get("conversation_id") or job.get("session_id") or "default")
    with v12._db() as conn:
        rows = conn.execute("SELECT id,execution FROM platform_jobs WHERE conversation_id=? AND status='waiting_user' ORDER BY updated_at DESC LIMIT 5", (conversation,)).fetchall()
    for row in rows:
        execution = v12._loads(row["execution"], {}) or {}
        if execution.get("orchestrator") == "browser-direct":
            return str(row["id"])
    return None


def _routing_meta(job: dict[str, Any]) -> dict[str, Any]:
    try:
        return v12._loads(job.get("execution"), {}) or {}
    except Exception:
        return {}


def _classify(job: dict[str, Any]) -> tuple[str, str]:
    text = str(job.get("request") or "").strip()
    meta = _routing_meta(job)
    explicit = meta.get("routing") == "explicit"
    if CONTINUE_BROWSER_RE.match(text) and _waiting_browser_job(job):
        return "browser_resume", "retomar Browser após intervenção"
    # Browser navigation is a tool action, even when the user selected a model
    # explicitly or mentioned the team. Never ask an LLM to simulate this step.
    if INSTAGRAM_RE.search(text) and BROWSER_DIRECT_RE.search(text):
        return "browser_direct", "navegação solicitada no Instagram"
    if explicit:
        action = bool(RESEARCH_ACTION_RE.search(text) or BUILD_ACTION_RE.search(text) or COMM_ACTION_RE.search(text))
        return ("normal" if action else "simple", "agente/modelo escolhido diretamente")
    # "Responder ao colega" is part of a dialogue, not a request to send a message
    # through an external integration. Route explicit conversation before team planning.
    external_action = re.search(r"\b(envie|enviar|publique|publicar|pagamento|pix|email|e-mail|gmail)\b", text, re.I)
    if DIALOGUE_RE.search(text) and not BUILD_ACTION_RE.search(text) and not external_action:
        return "dialogue", "conversa entre agentes solicitada"
    if TEAM_RE.search(text):
        return "team", "colaboração solicitada explicitamente"
    domains = sum(bool(rx.search(text)) for rx in (RESEARCH_ACTION_RE, BUILD_ACTION_RE, COMM_ACTION_RE))
    if domains >= 2 or (domains and MULTI_STEP_RE.search(text)) or len(text) > 1800:
        return "complex", "múltiplos domínios ou etapas dependentes"
    if domains == 1:
        return "normal", "uma especialidade com ferramentas quando necessário"
    if GREETING_RE.match(text) or len(text) <= 900:
        return "simple", "resposta direta sem ferramentas"
    return "normal", "uma especialidade é suficiente"


def _conversation_history(job: dict[str, Any], limit: int = 10) -> list[dict[str, str]]:
    conversation_id = str(job.get("conversation_id") or job.get("session_id") or "default")
    rows = v14._messages(conversation_id, max(20, limit + 4))
    out: list[dict[str, str]] = []
    for row in rows[-(limit + 2):]:
        role = str(row.get("role") or "")
        content = str(row.get("content") or "").strip()
        if role in {"user", "assistant"} and content:
            out.append({"role": role, "content": content[:4500]})
    # The current user message is already persisted before the worker starts; do not
    # duplicate it in the model prompt.
    if out and out[-1]["role"] == "user" and out[-1]["content"] == str(job.get("request") or "").strip()[:4500]:
        out.pop()
    return out[-limit:]


def _assign_agent(job_id: str, agent: dict[str, Any], role: str) -> None:
    with v12._db() as conn:
        conn.execute(
            "UPDATE platform_jobs SET role_key=?,agent_id=?,model=?,assigned_model=?,updated_at=? WHERE id=?",
            (role, agent["id"], agent["model"], agent["model"], time.time(), job_id),
        )
        conn.commit()


def _ensure_assistant_message(job: dict[str, Any], agent: dict[str, Any]) -> str:
    conversation_id = str(job.get("conversation_id") or job.get("session_id") or "default")
    with v12._db() as conn:
        row = conn.execute("SELECT id FROM messages_v8 WHERE job_id=? AND role='assistant'", (job["id"],)).fetchone()
        if row:
            return str(row["id"])
        mid = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO messages_v8(id,conversation_id,role,agent_id,model_id,content,status,job_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (mid, conversation_id, "assistant", agent["id"], agent["model"], "", "streaming", job["id"], time.time()),
        )
        conn.commit()
        return mid


def _update_assistant_message(message_id: str, content: str, status: str = "streaming") -> None:
    with v12._db() as conn:
        conn.execute("UPDATE messages_v8 SET content=?,status=? WHERE id=?", (content[:50000], status, message_id))
        conn.commit()


def _safe_visible(raw: str, *, final: bool = False) -> str:
    """Remove hidden-reasoning tags before anything reaches the browser.

    A short suffix is held while streaming so a split `<think>` tag cannot leak.
    The final pass removes any complete or unfinished reasoning block.
    """
    text = raw.replace("\r\n", "\n")
    while True:
        match = re.search(r"<think>.*?</think>", text, flags=re.I | re.S)
        if not match:
            break
        text = text[: match.start()] + text[match.end() :]
    start = re.search(r"<think>", text, flags=re.I)
    if start:
        text = text[: start.start()]
    text = re.sub(r"</?think>", "", text, flags=re.I)
    if not final:
        # Hold enough trailing text to catch a tag that is split across tokenizer chunks.
        text = text[:-8] if len(text) > 8 else ""
    return text.strip() if final else text


async def _stream_local_model(
    model_id: str,
    message: str,
    *,
    system: str,
    history: list[dict[str, str]],
    tool_context: str = "",
    max_new_tokens: int = 420,
) -> AsyncIterator[str]:
    """Real token streaming from the currently configured local HF model.

    The model stays under the existing pool lock, but generated text is yielded as
    soon as the tokenizer emits it. A stopping criterion lets cancellation stop the
    generation thread instead of leaving a hidden job running indefinitely.
    """
    from transformers import StoppingCriteria, StoppingCriteriaList, TextIteratorStreamer

    spec = pool.spec(model_id)
    stop_event = threading.Event()

    class StopRequested(StoppingCriteria):
        def __call__(self, input_ids, scores, **kwargs):  # type: ignore[override]
            return stop_event.is_set()

    async with pool._lock:  # Reuse the pool's single-resident-model invariant.
        await asyncio.to_thread(pool._ensure_loaded_sync, spec.id)
        tokenizer = pool._tokenizer
        model = pool._model
        if tokenizer is None or model is None:
            raise RuntimeError("Modelo não carregado")

        system_text = (system or "").strip()
        if tool_context:
            system_text += (
                "\n\nDADOS REAIS PRODUZIDOS PELAS FERRAMENTAS DESTA TAREFA. "
                "Use somente esses dados para afirmar ações/resultados; não invente execução:\n"
                + tool_context[:14000]
            )
        messages: list[dict[str, str]] = []
        if system_text:
            messages.append({"role": "system", "content": system_text[:12000]})
        for item in history[-10:]:
            role = str(item.get("role") or "")
            content = str(item.get("content") or "").strip()
            if role in {"user", "assistant"} and content:
                messages.append({"role": role, "content": content[:4500]})
        messages.append({"role": "user", "content": message[:10000]})

        if getattr(tokenizer, "chat_template", None):
            prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        else:
            prompt = "\n\n".join(f"{m['role'].upper()}: {m['content']}" for m in messages) + "\n\nASSISTANT:"

        inputs = tokenizer([prompt], return_tensors="pt")
        try:
            device = next(model.parameters()).device
            inputs = {k: v.to(device) for k, v in inputs.items()}
        except Exception:
            pass

        streamer = TextIteratorStreamer(tokenizer, skip_prompt=True, skip_special_tokens=True, timeout=1.0)
        errors: list[BaseException] = []
        max_seconds = max(8.0, min(float(os.getenv("MODEL_MAX_SECONDS", "45")), 90.0))

        def run() -> None:
            try:
                model.generate(
                    **inputs,
                    streamer=streamer,
                    max_new_tokens=max(80, min(int(max_new_tokens), 700)),
                    do_sample=True,
                    temperature=0.28,
                    top_p=0.9,
                    repetition_penalty=1.1,
                    no_repeat_ngram_size=4,
                    pad_token_id=tokenizer.eos_token_id,
                    eos_token_id=tokenizer.eos_token_id,
                    stopping_criteria=StoppingCriteriaList([StopRequested()]),
                    max_time=max_seconds,
                )
            except BaseException as exc:  # surfaced to async caller after the iterator closes
                errors.append(exc)

        thread = threading.Thread(target=run, name=f"007-stream-{spec.id}", daemon=True)
        thread.start()

        def next_chunk() -> tuple[bool, str]:
            try:
                return True, next(streamer)
            except StopIteration:
                return False, ""
            except Exception:
                if thread.is_alive():
                    return True, ""
                return False, ""

        try:
            while thread.is_alive():
                ok, chunk = await asyncio.to_thread(next_chunk)
                if not ok:
                    break
                if chunk:
                    yield chunk
                await asyncio.sleep(0)
            # Drain any buffered tail after generation finishes.
            for _ in range(4):
                ok, chunk = await asyncio.to_thread(next_chunk)
                if not ok:
                    break
                if chunk:
                    yield chunk
        finally:
            stop_event.set()
            await asyncio.to_thread(thread.join, 1.5)
        if errors:
            raise errors[0]


async def _generate_streamed(
    job: dict[str, Any],
    agent: dict[str, Any],
    *,
    system: str,
    tool_context: str = "",
    max_new_tokens: int = 420,
) -> tuple[str, dict[str, Any]]:
    message_id = _ensure_assistant_message(job, agent)
    history = _conversation_history(job)
    raw = ""
    visible = ""
    last_flush = 0.0
    emitted = 0
    try:
        async for chunk in _stream_local_model(
            agent["model"],
            str(job.get("request") or ""),
            system=system,
            history=history,
            tool_context=tool_context,
            max_new_tokens=max_new_tokens,
        ):
            if v12._cancel_requested(job["id"]):
                raise asyncio.CancelledError()
            raw += chunk
            candidate = _safe_visible(raw, final=False)
            if len(candidate) <= emitted:
                continue
            visible = candidate
            now = time.monotonic()
            if now - last_flush >= 0.45 or len(visible) - emitted >= 120:
                _update_assistant_message(message_id, visible, "streaming")
                v14._emit_event(
                    job["id"],
                    "message_chunk",
                    stage="responding",
                    agent_id=agent["id"],
                    model_id=agent["model"],
                    detail={"message_id": message_id, "content": visible},
                    correlation_id=job.get("correlation_id"),
                )
                emitted = len(visible)
                last_flush = now
        final = _safe_visible(raw, final=True)
        if not final:
            final = "Não consegui produzir uma resposta útil nesta etapa."
        _update_assistant_message(message_id, final, "completed")
        v14._emit_event(
            job["id"],
            "message_chunk",
            stage="completed",
            agent_id=agent["id"],
            model_id=agent["model"],
            detail={"message_id": message_id, "content": final, "done": True},
            correlation_id=job.get("correlation_id"),
        )
        return final, {
            "model_id": agent["model"],
            "model": agent.get("display_model") or agent.get("name"),
            "provider": "Local / Hugging Face",
            "fallback": False,
            "streamed": True,
        }
    except asyncio.CancelledError:
        _update_assistant_message(message_id, visible or "Execução cancelada.", "canceled")
        raise
    except Exception as exc:
        # Existing fallback stays real: it uses the proven legacy local engine. We do
        # not pretend it streamed when the primary model failed.
        text, meta = await v13._run_model(
            agent["model"],
            str(job.get("request") or ""),
            system=system,
            history=history,
            tool_context=tool_context,
            max_new_tokens=max_new_tokens,
        )
        _update_assistant_message(message_id, text, "completed")
        v14._emit_event(
            job["id"],
            "model_fallback",
            stage="responding",
            agent_id=agent["id"],
            model_id=agent["model"],
            detail={"summary": "Modelo principal indisponível; resposta concluída pelo fallback local.", "error": type(exc).__name__},
            correlation_id=job.get("correlation_id"),
        )
        return text, {**meta, "streamed": False}


async def _execute_single(job_id: str, complexity: str, reason: str) -> None:
    job = v14._job(job_id)
    if not job:
        return
    meta = _routing_meta(job)
    explicit = meta.get("routing") == "explicit"
    role = str(job.get("role_key") or "planner")
    # Simple AUTO conversation uses the fast generalist instead of defaulting to a
    # researcher just because the legacy intent router has only specialist roles.
    if complexity == "simple" and not explicit:
        role = "planner"
    agent = v13._agent_for_v7(role)
    _assign_agent(job_id, agent, role)
    job = v14._job(job_id) or job
    cid = job.get("correlation_id") or v12._corr()

    v14._emit_event(
        job_id,
        "route_selected",
        stage=complexity,
        agent_id=agent["id"],
        model_id=agent["model"],
        detail={"summary": reason, "complexity": complexity, "agent": agent.get("name"), "model": agent.get("display_model")},
        correlation_id=cid,
    )
    v12._set_job(job_id, status="executing", phase="responding" if complexity == "simple" else "executing", progress=0)
    v14._set_run(job_id, agent, "running", "Respondendo" if complexity == "simple" else "Executando a tarefa", tool="" if complexity == "simple" else "auto")

    tool_actions: list[dict[str, Any]] = []
    tool_execution: dict[str, Any] = {}
    tool_context = ""
    tool_error = ""

    if complexity == "normal":
        activity = "Usando as ferramentas necessárias"
        if role == "researcher":
            activity = "Pesquisando com fontes e navegador"
        elif role == "builder":
            activity = "Trabalhando no projeto e validando alterações"
        v14._set_run(job_id, agent, "running", activity, tool="browser" if role == "researcher" else "projects" if role == "builder" else "auto")
        v14._emit_event(job_id, "agent_started", stage=role, agent_id=agent["id"], model_id=agent["model"], detail={"summary": activity}, correlation_id=cid)
        forwarded = v10.ChatV31In(
            message=job["request"],
            session_id=job["session_id"],
            system=(str(agent.get("instructions") or "").strip() or None),
            effort="balanced" if job.get("autonomy") != "assisted" else "fast",
            model=v13.ROLE_RUNTIME_ALIAS.get(role, "qwen-local"),
            team_mode=False,
        )
        try:
            tool_timeout = max(15.0, min(float(os.getenv("TOOL_STEP_TIMEOUT_SECONDS", "75")), 120.0))
            tool_result = await asyncio.wait_for(v10.chat_v31(forwarded, os.getenv("AGENT_CONTROL_TOKEN") or None), timeout=tool_timeout)
            tool_actions = [x for x in tool_result.get("actions", []) if isinstance(x, dict)]
            tool_execution = dict(tool_result.get("execution") or {})
            tool_error = str(tool_result.get("error") or "")
            tool_context = json.dumps(
                v12._redact({"actions": tool_actions, "execution": tool_execution, "tool_reply": tool_result.get("reply", "")}),
                ensure_ascii=False,
            )[:14000]
        except asyncio.TimeoutError:
            tool_error = "A ferramenta excedeu o limite de tempo e foi interrompida."
            tool_context = json.dumps({"tool_timeout": True, "message": tool_error}, ensure_ascii=False)
            v14._emit_event(job_id, "error", stage="tool_timeout", agent_id=agent["id"], model_id=agent["model"], detail={"summary": tool_error, "recoverable": True}, correlation_id=cid)

    system = (
        f"Você é {agent.get('display_model') or agent.get('name')}, atuando como {agent.get('role_label') or role}. "
        "Responda diretamente ao usuário em português do Brasil. Não exponha cadeia de pensamento, rascunhos, raciocínio privado ou mensagens internas entre agentes. "
        "Não afirme que usou uma ferramenta, pesquisou, criou, enviou, publicou ou alterou algo sem evidência nos dados reais fornecidos. "
        "Você integra um runtime com navegador e ferramentas. Nunca se descreva como incapaz de acessar sites por ser um assistente de texto. "
        "Se o resultado de ferramenta não comprovar uma conta criada, login, contato enviado ou projeto publicado, diga precisamente o que ocorreu e o que falta. "
        "Não invente credenciais nem repita dados pessoais do histórico. Seja breve, natural e use português correto. "
        "Se uma ferramenta falhou ou expirou, diga isso de forma curta e útil. "
        + str(agent.get("instructions") or "")
    )
    reply, model_meta = await _generate_streamed(
        job,
        agent,
        system=system,
        tool_context=tool_context,
        max_new_tokens=520 if role == "builder" else 440,
    )

    if v12._cancel_requested(job_id):
        v12._set_job(job_id, status="canceled", phase="canceled", progress=0, finished=True)
        v14._set_run(job_id, agent, "canceled", "Execução cancelada", finished=True)
        return

    execution = {
        "platform": "v9-stability",
        "orchestrator": "single-agent-router",
        "complexity": complexity,
        "route_reason": reason,
        "agent_id": agent["id"],
        "agent_name": agent.get("name"),
        "display_model": agent.get("display_model"),
        "model": model_meta,
        "tools_used": [x.get("type") for x in tool_actions],
        "tool_execution": v12._redact(tool_execution),
        "tool_error": tool_error,
        "correlation_id": cid,
    }
    v14._set_run(job_id, agent, "completed", "Concluído", summary=reply[:4000], finished=True)
    v14._emit_event(job_id, "agent_finished", stage=role, agent_id=agent["id"], model_id=agent["model"], detail={"summary": "Resposta concluída", "tools": execution["tools_used"]}, correlation_id=cid)
    v12._set_job(job_id, status="completed", phase="completed", progress=100, result=reply, execution=execution, finished=True)
    v12._notify("task_completed", "Tarefa concluída", job["title"], "job", job_id)


async def _execute_browser_direct(job_id: str, *, resume: bool = False) -> None:
    """Navigate first; hold identity, credentials and consent for the owner."""
    job = v14._job(job_id)
    if not job:
        return
    agent = v13._agent_for_v7("researcher")
    _assign_agent(job_id, agent, "researcher")
    cid = job.get("correlation_id") or v12._corr()
    tools = set(agent.get("tools") or [])
    if "browser" not in tools:
        v12._set_job(job_id, status="failed", phase="failed", progress=100, error="O agente de pesquisa não possui permissão Browser.", finished=True)
        return
    v12._set_job(job_id, status="executing", phase="browser", progress=20)
    v14._set_run(job_id, agent, "running", "Verificando sessão" if resume else "Abrindo Instagram", tool="browser")
    target = "https://www.instagram.com/accounts/emailsignup/" if re.search(r"\b(crie|criar|cadastro|cadastrar|registrar)\b", job["request"], re.I) else "https://www.instagram.com/"
    try:
        snapshot = await legacy.browser.state(include_screenshot=True) if resume else await legacy.browser.open(target)
        v14._sync_browser_session(snapshot, conversation_id=str(job.get("conversation_id") or job.get("session_id") or "default"), job_id=job_id)
        url = str(snapshot.get("url") or "")
        if not url.startswith("https://www.instagram.com/"):
            raise RuntimeError("O navegador não confirmou a página do Instagram")
        needs_owner = (not resume and "emailsignup" in target) or "login" in url.lower() or "emailsignup" in url.lower() or bool(re.search(r"\b(log\s*in|entrar|cadastre-se|sign\s*up)\b", str(snapshot.get("text") or "")[:1800], re.I))
        if needs_owner:
            reply = "A página do Instagram ainda pede autenticação/cadastro. Use Browser Preview → Assumir controle para senha, código e confirmação. Depois devolva o controle e peça para continuar. Não criei a conta nem enviei mensagens."
            status, phase, progress = "waiting_user", "authentication", 60
            v12._notify("user_action_required", "Instagram precisa da sua intervenção", "Abra Browser Preview e use Assumir controle.", "job", job_id)
        else:
            reply = "Verifiquei o Instagram no Browser Preview. A página está pronta para navegação; nenhuma mensagem foi enviada."
            status, phase, progress = "completed", "completed", 100
        mid = _ensure_assistant_message(job, agent)
        _update_assistant_message(mid, reply, "completed")
        v14._emit_event(job_id, "browser_navigation", stage=phase, agent_id=agent["id"], model_id=agent["model"], detail={"summary": reply, "url": url}, progress=progress, correlation_id=cid)
        v14._set_run(job_id, agent, "waiting_user" if needs_owner else "completed", "Aguardando autenticação" if needs_owner else "Página aberta", summary=reply, finished=not needs_owner)
        v12._set_job(job_id, status=status, phase=phase, progress=progress, result=reply, execution={"orchestrator":"browser-direct", "tool":"browser", "url":url, "account_created":False}, finished=not needs_owner)
        if resume and not needs_owner:
            previous = _waiting_browser_job(job)
            if previous and previous != job_id:
                v12._set_job(previous, status="completed", phase="completed", progress=100, result="Intervenção encerrada; sessão do Browser verificada.", finished=True)
    except Exception as exc:
        message = "Não consegui abrir o Instagram neste navegador: " + str(exc)[:240]
        mid = _ensure_assistant_message(job, agent)
        _update_assistant_message(mid, message, "completed")
        v12._set_job(job_id, status="failed", phase="browser", progress=100, error=message, finished=True)
        v14._set_run(job_id, agent, "failed", "Falha no Browser", summary=message, finished=True)


async def _execute_dialogue(job_id: str) -> None:
    job = v14._job(job_id)
    if not job:
        return
    agents = [v13._agent_for_v7(role) for role in ("planner", "researcher", "reviewer")]
    cid = job.get("correlation_id") or v12._corr()
    _assign_agent(job_id, agents[0], "planner")
    v12._set_job(job_id, status="executing", phase="conversando", progress=5)
    previous = ""
    turns: list[str] = []
    topic = str(job.get("request") or "").strip()
    if len(topic) < 45:
        topic += " Tema: o escritório virtual 007 AI, fluxo de tarefas e próximos passos verificáveis."
    for index, agent in enumerate(agents):
        if v12._cancel_requested(job_id):
            v12._set_job(job_id, status="canceled", phase="canceled", progress=0, finished=True)
            return
        target = agents[(index + 1) % len(agents)]
        v14._set_run(job_id, agent, "running", "Conversando com a equipe", tool="conversation")
        prompt = (f"Pedido do usuário: {topic[:1000]}\n" +
                  (f"Mensagem anterior de {agents[index-1]['name']}: {previous[:650]}\n" if previous else "") +
                  f"Dirija uma resposta a {target['name']} em até duas frases, acrescentando algo útil e específico.")
        reply, _ = await v13._run_model(
            agent["model"], prompt,
            system=f"Você é {agent['name']} ({agent.get('role_label') or agent['role_key']}) no escritório VIRTUAL 007 AI. Converse naturalmente em português com o próximo agente. Você conhece somente este pedido e a fala anterior; não conhece o estado físico de um prédio nem resultados de tarefas anteriores. Não invente ações, dados ou resultados; se faltar evidência, diga o que precisa ser conferido. Apenas a fala deste agente, sem simular outros personagens.",
            history=[], max_new_tokens=120,
        )
        reply = _safe_visible(reply, final=True).strip()[:500]
        if not reply:
            reply = "Precisamos verificar as tarefas reais antes de decidir o próximo passo."
        v14._coordinate(job_id, agent, target, "conversation", reply)
        v14._emit_event(job_id, "coordination", stage="conversation", agent_id=agent["id"], model_id=agent["model"], detail={"from": agent["id"], "to": target["id"], "summary": reply}, progress=25+index*25, correlation_id=cid)
        v14._set_run(job_id, agent, "completed", "Conversa concluída", summary=reply, finished=True)
        v12._set_job(job_id, progress=25+index*25)
        turns.append(f"{agent['name']}: {reply}")
        previous = reply
    result = "\n\n".join(turns)
    mid = _ensure_assistant_message(job, agents[0])
    _update_assistant_message(mid, result, "completed")
    with v12._db() as conn:
        conn.execute("UPDATE conversations SET updated_at=? WHERE id=?", (time.time(), job.get("conversation_id") or job["session_id"]))
        conn.commit()
    v14._emit_event(job_id, "message_created", stage="final", agent_id=agents[0]["id"], model_id=agents[0]["model"], detail={"role": "assistant", "message_id": mid}, progress=100, correlation_id=cid)
    v12._set_job(job_id, status="completed", phase="completed", progress=100, result=result, execution={"orchestrator": "bounded-agent-dialogue", "agents": [a["id"] for a in agents], "real_model_calls": len(turns)}, finished=True)
    v12._notify("task_completed", "Conversa concluída", job["title"], "job", job_id)


async def _execute_vision(job: dict[str, Any], image: bytes) -> None:
    """Use an actual multimodal model; expose only its bounded observations."""
    job_id = job["id"]
    agent = v13._agent_for_v7("planner")
    _assign_agent(job_id, agent, "planner")
    mid = _ensure_assistant_message(job, agent)
    cid = job.get("correlation_id") or v12._corr()
    v12._set_job(job_id, status="executing", phase="vision", progress=15)
    v14._set_run(job_id, agent, "running", "Analisando imagem", tool="vision")
    try:
        observations = await vision_runtime.inspect(pool, image, job["request"])
        if not observations:
            raise RuntimeError("O modelo de visão não descreveu a imagem")
        v14._emit_event(job_id, "vision_analyzed", stage="vision", agent_id=agent["id"],
                         model_id=vision_runtime.MODEL_REPO, detail={"summary": "Imagem inspecionada pelo modelo multimodal"},
                         progress=70, correlation_id=cid)
        reply = await pool.generate(
            "qwen-planner", job["request"],
            system=("Responda em português brasileiro, de modo curto e claro, usando SOMENTE as observações "
                    "visuais fornecidas. Não invente texto ou detalhes não observados. Se pedirem correção de "
                    "código, indique o que se vê e peça acesso ou identificação do projeto quando necessário; "
                    "não diga que corrigiu algo sem edição real. Nunca exponha raciocínio privado."),
            tool_context="OBSERVAÇÕES DO MODELO MULTIMODAL SOBRE A IMAGEM: " + observations,
            max_new_tokens=300,
        )
        _update_assistant_message(mid, reply, "completed")
        v14._set_run(job_id, agent, "completed", "Imagem analisada", summary=reply[:1000], finished=True)
        v12._set_job(job_id, status="completed", phase="completed", progress=100, result=reply,
                      execution={"orchestrator": "vision-router", "vision_model": vision_runtime.MODEL_REPO,
                                 "response_model": "qwen-planner", "attachment_count": 1}, finished=True)
    except Exception as exc:
        # No silent text-only fallback: the user must know vision did not run.
        reply = "Não consegui analisar a imagem agora. O modelo de visão está indisponível; tente novamente em instantes."
        _update_assistant_message(mid, reply, "completed")
        v14._set_run(job_id, agent, "failed", "Visão indisponível", summary=reply, finished=True)
        v12._set_job(job_id, status="failed", phase="vision", progress=100,
                      error=f"VISION_FAILED: {type(exc).__name__}: {str(exc)[:240]}", result=reply, finished=True)
        v14._emit_event(job_id, "error", stage="vision", detail={"summary": reply}, correlation_id=cid)


async def _execute_job_v9(job_id: str) -> None:
    job = v14._job(job_id)
    if not job:
        return
    with v12._db() as conn:
        image = vision_runtime.read(conn, job_id)
    if image:
        await _execute_vision(job, image)
        return
    complexity, reason = _classify(job)
    if complexity == "browser_direct":
        await _execute_browser_direct(job_id)
        return
    if complexity == "browser_resume":
        await _execute_browser_direct(job_id, resume=True)
        return
    if complexity == "dialogue":
        try:
            await _execute_dialogue(job_id)
        except Exception as exc:
            v12._set_job(job_id, status="failed", phase="failed", progress=100, error=f"{type(exc).__name__}: {exc}"[:3000], finished=True)
        return
    if complexity in {"complex", "team"}:
        v14._emit_event(
            job_id,
            "route_selected",
            stage=complexity,
            agent_id=job.get("agent_id"),
            model_id=job.get("assigned_model") or job.get("model"),
            detail={"summary": reason, "complexity": complexity},
            correlation_id=job.get("correlation_id"),
        )
        await v14._execute_job_v8(job_id)
        return
    try:
        await _execute_single(job_id, complexity, reason)
    except asyncio.CancelledError:
        v12._set_job(job_id, status="canceled", phase="canceled", progress=0, finished=True)
    except Exception as exc:
        current = v14._job(job_id) or job
        message = f"{type(exc).__name__}: {exc}"[:3000]
        with v12._db() as conn:
            conn.execute("UPDATE platform_jobs SET error_code=? WHERE id=?", ("EXECUTION_FAILED", job_id))
            conn.commit()
        v12._set_job(job_id, status="failed", phase="failed", progress=100, error=message, finished=True)
        v14._emit_event(job_id, "error", stage="failed", detail={"summary": "A execução foi interrompida.", "recoverable": True, "action": "retry"}, correlation_id=current.get("correlation_id"))
        v12._notify("task_failed", "Tarefa interrompida", "A execução pode ser tentada novamente.", "job", job_id)


# The persistent queue resolves this symbol at runtime. Existing complex/team tasks
# keep the old durable pipeline; simple/normal tasks take the new lower-latency path.
v12._execute_job = _execute_job_v9

# Truthful health surface for diagnostics.
try:
    v15._remove("/health", "GET")
    v15._remove("/health-v2", "GET")
except Exception:
    pass


@app.get("/health")
async def health_v9():
    base = await v15.health_v81()
    base.update(
        {
            "version": VERSION,
            "agent_engine": "007-latency-aware-router",
            "complexity_router": True,
            "simple_single_agent": True,
            "safe_message_stream": True,
            "raw_chain_of_thought_exposed": False,
        }
    )
    base["capabilities"] = sorted(
        set(base.get("capabilities", []) + ["complexity_router", "single_agent_simple", "message_chunk_stream", "safe_activity_summaries"])
    )
    return base


@app.get("/health-v2")
async def health_v9_alias():
    return await health_v9()


v12._audit("platform.v9.stability.loaded", detail={"version": VERSION, "engine": "007-latency-aware-router"})
