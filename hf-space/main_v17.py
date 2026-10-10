from __future__ import annotations

import asyncio
import time
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Header
from fastapi.responses import StreamingResponse
from durable_state import state as durable_state

import main_v16 as v16

app = v16.app
v12 = v16.v12
v14 = v16.v14
legacy = v16.legacy
VERSION = "6.2.2"
v12.VERSION = VERSION


# A short greeting in an old conversation must not inherit a large, unrelated task
# context. V16 already routes it to one agent; this layer also bounds what that agent
# receives and how much it is allowed to generate.
_ORIGINAL_HISTORY = v16._conversation_history
_ORIGINAL_GENERATE_STREAMED = v16._generate_streamed


def _bounded_conversation_history(job: dict[str, Any], limit: int = 10) -> list[dict[str, str]]:
    text = str(job.get("request") or "").strip()
    complexity, _ = v16._classify(job)
    if v16.GREETING_RE.match(text):
        return []
    if complexity == "simple":
        limit = min(limit, 4)
    elif complexity == "normal":
        limit = min(limit, 8)
    return _ORIGINAL_HISTORY(job, limit=limit)


async def _bounded_generate_streamed(
    job: dict[str, Any],
    agent: dict[str, Any],
    *,
    system: str,
    tool_context: str = "",
    max_new_tokens: int = 420,
):
    text = str(job.get("request") or "").strip()
    complexity, _ = v16._classify(job)
    if v16.GREETING_RE.match(text):
        max_new_tokens = min(max_new_tokens, 96)
        system = (
            "A mensagem atual é somente uma saudação. Responda em uma ou duas frases, "
            "de forma natural, sem retomar tarefas antigas, sem planejar e sem mencionar ferramentas.\n\n"
            + system
        )
    elif complexity == "simple":
        max_new_tokens = min(max_new_tokens, 280)
    return await _ORIGINAL_GENERATE_STREAMED(
        job,
        agent,
        system=system,
        tool_context=tool_context,
        max_new_tokens=max_new_tokens,
    )


v16._conversation_history = _bounded_conversation_history
v16._generate_streamed = _bounded_generate_streamed


# V8 started every SSE connection at timestamp 0. That replayed up to 80 historical
# events, messages, jobs and coordination rows on every page load/reconnect. The UI
# already hydrates persisted state before opening realtime, so the stream should only
# carry changes that happen after the connection is established.
try:
    v16.v15._remove("/api/v6/events", "GET")
except Exception:
    pass


def _initial_realtime_cursors() -> tuple[float, float, float, float]:
    with v12._db() as conn:
        event_ts = conn.execute("SELECT COALESCE(MAX(created_at),0) AS value FROM job_events").fetchone()["value"]
        message_ts = conn.execute("SELECT COALESCE(MAX(created_at),0) AS value FROM messages_v8").fetchone()["value"]
        job_ts = conn.execute("SELECT COALESCE(MAX(updated_at),0) AS value FROM platform_jobs").fetchone()["value"]
        coord_ts = conn.execute("SELECT COALESCE(MAX(created_at),0) AS value FROM coordination_events").fetchone()["value"]
    return float(event_ts or 0), float(message_ts or 0), float(job_ts or 0), float(coord_ts or 0)


@app.get("/api/v6/events")
async def events_v9(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()

    async def stream():
        last_event, last_message, last_job, last_coord = _initial_realtime_cursors()
        last_browser_revision = -1
        heartbeat = 0

        # Flush response headers immediately. This is an SSE comment, not a fake
        # product event, so the frontend does not render it as activity.
        yield ": connected\n\n"

        while True:
            try:
                with v12._db() as conn:
                    events = [
                        dict(x)
                        for x in conn.execute(
                            "SELECT * FROM job_events WHERE created_at>? ORDER BY created_at ASC LIMIT 100",
                            (last_event,),
                        ).fetchall()
                    ]
                    messages = [
                        dict(x)
                        for x in conn.execute(
                            "SELECT * FROM messages_v8 WHERE created_at>? ORDER BY created_at ASC LIMIT 100",
                            (last_message,),
                        ).fetchall()
                    ]
                    jobs = [
                        v12._job_row(x)
                        for x in conn.execute(
                            "SELECT * FROM platform_jobs WHERE updated_at>? ORDER BY updated_at ASC LIMIT 100",
                            (last_job,),
                        ).fetchall()
                    ]
                    coordination = [
                        dict(x)
                        for x in conn.execute(
                            "SELECT * FROM coordination_events WHERE created_at>? ORDER BY created_at ASC LIMIT 100",
                            (last_coord,),
                        ).fetchall()
                    ]
                    active = conn.execute(
                        "SELECT id,conversation_id FROM platform_jobs "
                        "WHERE status IN ('planning','executing','responding','verifying') "
                        "ORDER BY updated_at DESC LIMIT 1"
                    ).fetchone()

                if events:
                    last_event = max(float(x["created_at"]) for x in events)
                if messages:
                    last_message = max(float(x["created_at"]) for x in messages)
                if jobs:
                    last_job = max(float(x.get("updated_at") or 0) for x in jobs)
                if coordination:
                    last_coord = max(float(x["created_at"]) for x in coordination)

                browser_meta = None
                if active or heartbeat % 5 == 0:
                    try:
                        snapshot = await legacy.browser.state(include_screenshot=False)
                        browser_meta = v14._sync_browser_session(
                            snapshot,
                            conversation_id=(active["conversation_id"] if active else None),
                            job_id=(active["id"] if active else None),
                        )
                        revision = int(browser_meta.get("revision") or 0) if browser_meta else -1
                        if revision == last_browser_revision and not active:
                            browser_meta = None
                        elif browser_meta:
                            last_browser_revision = revision
                    except Exception:
                        browser_meta = None

                if events or messages or jobs or coordination or browser_meta:
                    payload = {
                        "events": events,
                        "messages": messages,
                        "jobs": jobs,
                        "coordination": coordination,
                        "browser": browser_meta,
                        "ts": time.time(),
                    }
                    yield "event: update\ndata: " + v12._json(payload) + "\n\n"
                elif heartbeat % 15 == 0:
                    yield ": heartbeat\n\n"

                heartbeat += 1
                await asyncio.sleep(1.0)
            except asyncio.CancelledError:
                return
            except Exception:
                # Keep the stream alive and give the client a recoverable signal. No
                # raw exception/secret is exposed through the user-facing channel.
                yield "event: error\ndata: " + v12._json(
                    {"code": "REALTIME_INTERRUPTED", "message": "Realtime reconectando"}
                ) + "\n\n"
                await asyncio.sleep(2.0)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


# Keep diagnostics truthful after layering the realtime/context stability fixes over V16.
try:
    v16.v15._remove("/health", "GET")
    v16.v15._remove("/health-v2", "GET")
except Exception:
    pass


@app.get("/health")
async def health_v17():
    base = await v16.health_v9()
    base["durable_storage"] = durable_state.status()
    base.update(
        {
            "version": VERSION,
            "realtime_engine": "incremental-no-history-replay",
            "realtime_backlog_replay": False,
            "realtime_responding_state": True,
            "bounded_context": True,
            "greeting_context_reset": True,
            "simple_generation_budget": True,
        }
    )
    base["capabilities"] = sorted(
        set(
            base.get("capabilities", [])
            + [
                "incremental_realtime",
                "sse_heartbeat",
                "responding_state_realtime",
                "bounded_conversation_context",
                "short_greeting_path",
            ]
        )
    )
    return base


@app.get("/health-v2")
async def health_v17_alias():
    return await health_v17()


_original_lifespan = app.router.lifespan_context


@asynccontextmanager
async def durable_lifespan(application):
    async with _original_lifespan(application):
        await asyncio.to_thread(durable_state.start)
        try:
            yield
        finally:
            await asyncio.to_thread(durable_state.close)


app.router.lifespan_context = durable_lifespan


@app.post("/api/storage/checkpoint")
async def checkpoint_state(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await asyncio.to_thread(durable_state.save)
    return durable_state.status()


v12._audit(
    "platform.v9.realtime.loaded",
    detail={
        "version": VERSION,
        "engine": "incremental-no-history-replay",
        "bounded_context": True,
    },
)
