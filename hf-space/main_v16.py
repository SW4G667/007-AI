from __future__ import annotations

import asyncio
import os
import re
import time
import uuid
from typing import Any

from fastapi import Header
from fastapi.responses import StreamingResponse

import main_v15 as v15
from streaming_model import generate_stream

app = v15.app
v14 = v15.v14
v13 = v15.v13
v12 = v15.v12
legacy = v15.legacy
pool = v15.pool

VERSION = "7.0.0"
v12.VERSION = VERSION

_SIMPLE_RE = re.compile(
    r"^\s*(?:oi+|ol[aá]|opa|e\s*a[ií]|eai|bom\s+dia|boa\s+tarde|boa\s+noite|"
    r"hello|hi|hey|obrigad[oa]|valeu|blz|beleza|ok|okay|teste|testando)"
    r"(?:\s*[!?.;,]+)?\s*$",
    re.I,
)
_TEAM_RE = re.compile(
    r"\b(?:equipe|time|team|todos\s+os\s+agentes|v[aá]rios\s+agentes|"
    r"em\s+paralelo|colabora(?:r|ção)|multiagente|multi-agent)\b",
    re.I,
)
_COMPLEX_RE = re.compile(
    r"\b(?:depois|em\s+seguida|ao\s+mesmo\s+tempo|end[- ]to[- ]end|"
    r"passo\s+a\s+passo|implemente\s+tudo|audite|refatore|migra(?:r|ção)|"
    r"deploy|publique|integre|integração)\b",
    re.I,
)


def _routing_class(job: dict[str, Any]) -> str:
    request = str(job.get("request") or "").strip()
    initial = v12._loads(job.get("execution"), {}) or {}
    if initial.get("routing") == "explicit":
        return "direct"
    if _SIMPLE_RE.fullmatch(request):
        return "simple"
    research = bool(v14.RESEARCH_RE.search(request))
    build = bool(v14.BUILD_RE.search(request))
    if _TEAM_RE.search(request) or (research and build):
        return "team"
    if research or build or _COMPLEX_RE.search(request) or len(request) > 1200:
        return "complex"
    return "normal"


def _history(conversation_id: str, current_job_id: str, limit: int = 10) -> list[dict[str, str]]:
    with v12._db() as conn:
        rows = conn.execute(
            """SELECT role,content,job_id FROM messages_v8
               WHERE conversation_id=? AND role IN ('user','assistant')
               ORDER BY created_at DESC LIMIT ?""",
            (conversation_id, max(2, limit + 2)),
        ).fetchall()
    items: list[dict[str, str]] = []
    for row in reversed(rows):
        if row["job_id"] == current_job_id and row["role"] == "user":
            continue
        items.append({"role": str(row["role"]), "content": str(row["content"])})
    return items[-limit:]


def _persist_assistant(
    job: dict[str, Any],
    agent: dict[str, Any],
    message_id: str,
    content: str,
    status: str = "completed",
) -> None:
    conversation_id = str(job.get("conversation_id") or job.get("session_id") or "default")
    now = time.time()
    with v12._db() as conn:
        conn.execute(
            """INSERT INTO messages_v8(id,conversation_id,role,agent_id,model_id,content,status,job_id,created_at)
               VALUES(?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET content=excluded.content,status=excluded.status""",
            (
                message_id,
                conversation_id,
                "assistant",
                agent.get("id"),
                agent.get("model"),
                content[:50000],
                status,
                job["id"],
                now,
            ),
        )
        if v14._table_exists(conn, "chat_messages"):
            conn.execute(
                "INSERT OR IGNORE INTO chat_messages(id,session_id,role,content,created_at) VALUES(?,?,?,?,?)",
                (message_id, conversation_id, "assistant", content[:50000], now),
            )
        conn.execute("UPDATE conversations SET updated_at=? WHERE id=?", (now, conversation_id))
        conn.commit()


def _route_event(job: dict[str, Any], route_class: str, agent: dict[str, Any] | None = None) -> None:
    v14._emit_event(
        job["id"],
        "routing",
        stage=route_class,
        agent_id=(agent or {}).get("id"),
        model_id=(agent or {}).get("model"),
        detail={
            "class": route_class,
            "summary": {
                "simple": "Resposta direta com um agente.",
                "normal": "Resposta direta com um agente.",
                "direct": "Agente selecionado diretamente.",
                "complex": "Tarefa complexa; orquestração ativada.",
                "team": "Tarefa de equipe; especialistas serão coordenados.",
            }.get(route_class, "Roteamento concluído."),
        },
        correlation_id=job.get("correlation_id"),
    )


async def _direct_job(job: dict[str, Any], route_class: str) -> None:
    job_id = str(job["id"])
    conversation_id = str(job.get("conversation_id") or job.get("session_id") or "default")
    initial = v12._loads(job.get("execution"), {}) or {}
    explicit = initial.get("routing") == "explicit"

    if explicit:
        agent = v13._agent_for_v7(str(job.get("role_key") or "planner"))
    else:
        agent = v13._agent_for_v7("planner")

    _route_event(job, route_class, agent)
    v12._set_job(job_id, status="executing", phase="responding", progress=0)
    v14._set_run(job_id, agent, "running", "Respondendo", tool="")
    v14._emit_event(
        job_id,
        "agent_started",
        stage="responding",
        agent_id=agent["id"],
        model_id=agent["model"],
        detail={"summary": "Gerando uma resposta direta."},
        correlation_id=job.get("correlation_id"),
    )

    message_id = str(uuid.uuid4())
    v14._emit_event(
        job_id,
        "message_stream_started",
        stage="answer",
        agent_id=agent["id"],
        model_id=agent["model"],
        detail={"message_id": message_id, "conversation_id": conversation_id},
        correlation_id=job.get("correlation_id"),
    )

    first_chunk_at: float | None = None
    started = time.monotonic()
    pending = ""
    last_flush = 0.0

    async def emit_delta(delta: str, force: bool = False) -> None:
        nonlocal pending, last_flush, first_chunk_at
        if delta:
            pending += delta
        now = time.monotonic()
        if not pending:
            return
        if not force and len(pending) < 48 and now - last_flush < 0.09:
            return
        if first_chunk_at is None:
            first_chunk_at = now
        chunk = pending
        pending = ""
        last_flush = now
        v14._emit_event(
            job_id,
            "message_chunk",
            stage="answer",
            agent_id=agent["id"],
            model_id=agent["model"],
            detail={"message_id": message_id, "conversation_id": conversation_id, "delta": chunk},
            correlation_id=job.get("correlation_id"),
        )

    async def reset_stream(reason: str) -> None:
        nonlocal pending, first_chunk_at
        pending = ""
        first_chunk_at = None
        v14._emit_event(
            job_id,
            "message_stream_reset",
            stage="answer",
            agent_id=agent["id"],
            model_id=agent["model"],
            detail={"message_id": message_id, "conversation_id": conversation_id, "summary": reason[:180]},
            correlation_id=job.get("correlation_id"),
        )

    done = asyncio.Event()

    async def heartbeat() -> None:
        while not done.is_set():
            try:
                await asyncio.wait_for(done.wait(), timeout=5.0)
            except TimeoutError:
                v14._emit_event(
                    job_id,
                    "heartbeat",
                    stage="responding",
                    agent_id=agent["id"],
                    model_id=agent["model"],
                    detail={"summary": "A resposta continua em execução."},
                    correlation_id=job.get("correlation_id"),
                )

    heartbeat_task = asyncio.create_task(heartbeat())
    history = _history(conversation_id, job_id)
    final_reply = ""
    meta: dict[str, Any] = {}
    last_error: Exception | None = None

    try:
        for attempt in (1, 2):
            try:
                final_reply, meta = await generate_stream(
                    pool,
                    agent["model"],
                    str(job.get("request") or ""),
                    system=(
                        f"Você é {agent['name']}, um assistente direto e competente. "
                        "Responda somente com a resposta final útil ao usuário. "
                        "Não exponha raciocínio interno, cadeia de pensamento ou notas privadas. "
                        "Não alegue ter usado ferramentas se nenhuma ferramenta foi executada. "
                        + str(agent.get("instructions") or "")
                    ),
                    history=history,
                    max_new_tokens=420 if route_class != "simple" else 220,
                    on_delta=emit_delta,
                    cancel_check=lambda: v12._cancel_requested(job_id),
                    timeout_seconds=float(os.getenv("DIRECT_MODEL_TIMEOUT_SECONDS", "90")),
                )
                await emit_delta("", force=True)
                meta["attempt"] = attempt
                break
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                last_error = exc
                await reset_stream("Tentando novamente com o modelo principal." if attempt == 1 else "Usando fallback local.")
                v14._emit_event(
                    job_id,
                    "model_retry" if attempt == 1 else "model_fallback",
                    stage="answer",
                    agent_id=agent["id"],
                    model_id=agent["model"],
                    detail={
                        "summary": "O modelo principal demorou ou falhou; a execução continuará de forma controlada.",
                        "attempt": attempt,
                        "error_type": type(exc).__name__,
                    },
                    correlation_id=job.get("correlation_id"),
                )
                if attempt == 1:
                    try:
                        await asyncio.to_thread(pool._unload_sync)
                    except Exception:
                        pass
                    continue

                fallback = await legacy.core.chat(
                    str(job.get("request") or ""),
                    system="Responda somente com a resposta final. Não exponha raciocínio interno e não invente ações de ferramentas.",
                    history=history,
                )
                final_reply = str(fallback or "").strip()
                if not final_reply:
                    raise RuntimeError("Fallback local não produziu resposta") from exc
                await emit_delta(final_reply, force=True)
                meta = {
                    "model_id": agent["model"],
                    "model": agent.get("display_model") or agent.get("name"),
                    "provider": "Local fallback",
                    "fallback": True,
                    "attempt": attempt,
                    "primary_error": type(exc).__name__,
                }

        if v12._cancel_requested(job_id):
            raise asyncio.CancelledError()
        if not final_reply:
            raise last_error or RuntimeError("Resposta vazia")

        _persist_assistant(job, agent, message_id, final_reply, "completed")
        duration = round(time.monotonic() - started, 3)
        ttft = round(first_chunk_at - started, 3) if first_chunk_at is not None else None
        execution = {
            **initial,
            "platform": "v9",
            "orchestrator": "007-adaptive-router",
            "routing_class": route_class,
            "agent_id": agent["id"],
            "display_model": agent.get("display_model") or agent.get("name"),
            "model_meta": meta,
            "streaming": True,
            "metrics": {"task_duration_seconds": duration, "time_to_first_token_seconds": ttft},
            "external_model_apis": False,
            "local_only": True,
            "correlation_id": job.get("correlation_id"),
        }
        v14._set_run(job_id, agent, "completed", "Resposta concluída", summary=final_reply, finished=True)
        v12._set_job(job_id, status="completed", phase="completed", progress=100, result=final_reply, execution=execution, finished=True)
        v14._emit_event(
            job_id,
            "message_stream_completed",
            stage="answer",
            agent_id=agent["id"],
            model_id=agent["model"],
            detail={
                "message_id": message_id,
                "conversation_id": conversation_id,
                "summary": "Resposta concluída.",
                "time_to_first_token_seconds": ttft,
            },
            correlation_id=job.get("correlation_id"),
        )
        v12._notify("task_completed", "Resposta concluída", str(job.get("title") or "")[:180], "job", job_id)

    except asyncio.CancelledError:
        v14._set_run(job_id, agent, "canceled", "Execução cancelada", finished=True)
        v12._set_job(job_id, status="canceled", phase="canceled", progress=0, finished=True)
        v14._emit_event(
            job_id,
            "message_stream_canceled",
            stage="answer",
            agent_id=agent["id"],
            model_id=agent["model"],
            detail={"message_id": message_id, "conversation_id": conversation_id, "summary": "Execução cancelada."},
            correlation_id=job.get("correlation_id"),
        )
    except Exception as exc:
        friendly = "Não consegui concluir esta resposta. A tarefa foi preservada e pode ser tentada novamente."
        _persist_assistant(job, agent, message_id, friendly, "failed")
        v14._set_run(job_id, agent, "failed", "Falha controlada", summary=friendly, finished=True)
        v12._set_job(
            job_id,
            status="failed",
            phase="failed",
            progress=100,
            error=f"{type(exc).__name__}: {exc}"[:3000],
            result=friendly,
            execution={
                **initial,
                "platform": "v9",
                "orchestrator": "007-adaptive-router",
                "routing_class": route_class,
                "streaming": True,
                "error_type": type(exc).__name__,
            },
            finished=True,
        )
        v14._emit_event(
            job_id,
            "error",
            stage="failed",
            agent_id=agent["id"],
            model_id=agent["model"],
            detail={"code": "DIRECT_RESPONSE_FAILED", "message": friendly, "recoverable": True, "action": "retry"},
            correlation_id=job.get("correlation_id"),
        )
        v12._notify("task_failed", "Resposta interrompida", friendly, "job", job_id)
    finally:
        done.set()
        heartbeat_task.cancel()
        try:
            await heartbeat_task
        except (asyncio.CancelledError, Exception):
            pass


async def _execute_job_v9(job_id: str) -> None:
    job = v14._job(job_id)
    if not job:
        return
    if v12._cancel_requested(job_id):
        v12._set_job(job_id, status="canceled", phase="canceled", progress=0, finished=True)
        return

    route_class = _routing_class(job)
    if route_class in {"simple", "normal", "direct"}:
        await _direct_job(job, route_class)
        return

    _route_event(job, route_class)
    await v14._execute_job_v8(job_id)


v12._execute_job = _execute_job_v9

try:
    v13._remove("/api/v6/events", "GET")
except Exception:
    pass


@app.get("/api/v6/events")
async def events_v9(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()

    async def stream():
        last_event = 0.0
        last_message = 0.0
        last_job = 0.0
        last_coord = 0.0
        last_browser_revision = -1
        tick = 0

        while True:
            try:
                with v12._db() as conn:
                    events = [dict(x) for x in conn.execute("SELECT * FROM job_events WHERE created_at>? ORDER BY created_at ASC LIMIT 160", (last_event,)).fetchall()]
                    messages = [dict(x) for x in conn.execute("SELECT * FROM messages_v8 WHERE created_at>? ORDER BY created_at ASC LIMIT 80", (last_message,)).fetchall()]
                    job_rows = conn.execute("SELECT * FROM platform_jobs WHERE updated_at>? ORDER BY updated_at ASC LIMIT 80", (last_job,)).fetchall()
                    jobs = [v15._enrich_job(x) for x in job_rows]
                    coordination = [dict(x) for x in conn.execute("SELECT * FROM coordination_events WHERE created_at>? ORDER BY created_at ASC LIMIT 80", (last_coord,)).fetchall()]
                    active = conn.execute("SELECT id,conversation_id FROM platform_jobs WHERE status IN ('planning','executing','verifying') ORDER BY updated_at DESC LIMIT 1").fetchone()

                if events:
                    last_event = max(float(x["created_at"]) for x in events)
                if messages:
                    last_message = max(float(x["created_at"]) for x in messages)
                if jobs:
                    last_job = max(float(x.get("updated_at") or 0) for x in jobs)
                if coordination:
                    last_coord = max(float(x["created_at"]) for x in coordination)

                browser_meta = None
                sample_browser = (active and tick % 4 == 0) or (not active and tick % 20 == 0)
                if sample_browser:
                    try:
                        snapshot = await legacy.browser.state(include_screenshot=False)
                        browser_meta = v14._sync_browser_session(
                            snapshot,
                            conversation_id=(active["conversation_id"] if active else None),
                            job_id=(active["id"] if active else None),
                        )
                        if int(browser_meta.get("revision") or 0) == last_browser_revision and not active:
                            browser_meta = None
                        elif browser_meta:
                            last_browser_revision = int(browser_meta.get("revision") or 0)
                    except Exception:
                        browser_meta = None

                payload = {"events": events, "messages": messages, "jobs": jobs, "coordination": coordination, "browser": browser_meta, "ts": time.time()}
                if events or messages or jobs or coordination or browser_meta or tick % 60 == 0:
                    yield "event: update\ndata: " + v12._json(payload) + "\n\n"

                tick += 1
                await asyncio.sleep(0.25)
            except asyncio.CancelledError:
                return
            except Exception:
                yield "event: error\ndata: " + v12._json({"code": "REALTIME_INTERRUPTED", "message": "Realtime reconectando"}) + "\n\n"
                await asyncio.sleep(1.0)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


try:
    v13._remove("/health", "GET")
    v13._remove("/health-v2", "GET")
except Exception:
    pass


@app.get("/health")
async def health_v9():
    base = await v15.health_v81()
    base.update(
        {
            "version": VERSION,
            "agent_engine": "007-adaptive-router-v9",
            "adaptive_complexity_router": True,
            "simple_single_agent": True,
            "message_streaming": True,
            "stream_event_interval_ms": 250,
            "external_model_apis": False,
        }
    )
    base["capabilities"] = sorted(
        set(
            base.get("capabilities", [])
            + [
                "adaptive_complexity_router",
                "simple_single_agent",
                "safe_message_streaming",
                "stream_retry_fallback",
                "execution_heartbeat",
            ]
        )
    )
    return base


@app.get("/health-v2")
async def health_v9_alias():
    return await health_v9()


v12._audit("platform.v9.loaded", detail={"version": VERSION, "engine": "007-adaptive-router-v9"})
