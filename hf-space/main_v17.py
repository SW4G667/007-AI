from __future__ import annotations

import asyncio
import time

from fastapi import Header
from fastapi.responses import StreamingResponse

import main_v16 as v16

app = v16.app
v12 = v16.v12
v14 = v16.v14
legacy = v16.legacy
VERSION = "6.2.1"
v12.VERSION = VERSION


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


# Keep diagnostics truthful after layering the realtime stability fix over V16.
try:
    v16.v15._remove("/health", "GET")
    v16.v15._remove("/health-v2", "GET")
except Exception:
    pass


@app.get("/health")
async def health_v17():
    base = await v16.health_v9()
    base.update(
        {
            "version": VERSION,
            "realtime_engine": "incremental-no-history-replay",
            "realtime_backlog_replay": False,
            "realtime_responding_state": True,
        }
    )
    base["capabilities"] = sorted(
        set(
            base.get("capabilities", [])
            + ["incremental_realtime", "sse_heartbeat", "responding_state_realtime"]
        )
    )
    return base


@app.get("/health-v2")
async def health_v17_alias():
    return await health_v17()


v12._audit(
    "platform.v9.realtime.loaded",
    detail={"version": VERSION, "engine": "incremental-no-history-replay"},
)
