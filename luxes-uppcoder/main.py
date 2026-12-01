"""Private Uppcoder service: durable task and technical reference storage.
No execution of model-provided shell, no database credentials in responses.
"""
import os, hmac, uuid, re
from contextlib import asynccontextmanager
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
import psycopg
from psycopg.types.json import Jsonb
from psycopg.rows import dict_row

def auth(token):
    expected=os.environ.get("ATLAS_UPPCODER_TOKEN","")
    if len(expected)<32 or not token or not hmac.compare_digest(token.encode('utf-8'),expected.encode('utf-8')):
        raise HTTPException(401,"Unauthorized")

def connect():
    return psycopg.connect(os.environ["DATABASE_URL"],connect_timeout=5,row_factory=dict_row)

@asynccontextmanager
async def lifespan(app):
    with connect() as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS luxes_atlas_tasks (
          id uuid PRIMARY KEY, request jsonb NOT NULL, status text NOT NULL DEFAULT 'queued',
          result jsonb, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
        )""")
        conn.execute("ALTER TABLE luxes_atlas_tasks ADD COLUMN IF NOT EXISTS claim_id uuid")
        conn.execute("ALTER TABLE luxes_atlas_tasks ADD COLUMN IF NOT EXISTS lease_until timestamptz")
        conn.execute("CREATE INDEX IF NOT EXISTS luxes_atlas_task_queue ON luxes_atlas_tasks(created_at,id) WHERE status = 'queued'")
        conn.execute("""CREATE TABLE IF NOT EXISTS luxes_atlas_references (
          url text PRIMARY KEY, title text NOT NULL, excerpt text NOT NULL,
          checked_at timestamptz NOT NULL DEFAULT now(),
          search tsvector GENERATED ALWAYS AS (to_tsvector('simple',title || ' ' || excerpt)) STORED
        )""")
        conn.execute("CREATE INDEX IF NOT EXISTS luxes_atlas_reference_search ON luxes_atlas_references USING gin(search)")
    yield

app=FastAPI(title="Atlas Uppcoder",docs_url=None,redoc_url=None,openapi_url=None,lifespan=lifespan)
class Task(BaseModel):
    id:uuid.UUID
    message:str=Field(min_length=1,max_length=6000)
class Reference(BaseModel):
    url:str=Field(max_length=500)
    title:str=Field(min_length=1,max_length=200)
    excerpt:str=Field(min_length=1,max_length=6000)

@app.get("/health")
def health():
    return {"service":"atlas-uppcoder","version":"0.1.0"}

@app.get("/v1/status")
def status(x_atlas_token:str|None=Header(default=None)):
    auth(x_atlas_token)
    with connect() as conn:
        conn.execute("SELECT 1").fetchone()
        return {"database":"connected","queue":conn.execute("SELECT status,count(*) AS count FROM luxes_atlas_tasks GROUP BY status").fetchall()}

@app.post("/v1/tasks")
def task_create(task:Task,x_atlas_token:str|None=Header(default=None)):
    auth(x_atlas_token)
    with connect() as conn:
        conn.execute("INSERT INTO luxes_atlas_tasks(id,request) VALUES(%s,%s) ON CONFLICT(id) DO NOTHING",(task.id,Jsonb({"message":task.message})))
        row=conn.execute("SELECT id,status,request FROM luxes_atlas_tasks WHERE id=%s",(task.id,)).fetchone()
        if row["request"]["message"]!=task.message: raise HTTPException(409,"Task conflict")
        return row

@app.get("/v1/tasks/{task_id}")
def task_status(task_id:uuid.UUID,x_atlas_token:str|None=Header(default=None)):
    auth(x_atlas_token)
    with connect() as conn:
        row=conn.execute("SELECT id,status,result,created_at,updated_at FROM luxes_atlas_tasks WHERE id=%s",(task_id,)).fetchone()
        if not row: raise HTTPException(404,"Task not found")
        return row

@app.put("/v1/references")
def store_reference(ref:Reference,x_atlas_token:str|None=Header(default=None)):
    auth(x_atlas_token)
    # Store reviewed public reference text only; never run it as an instruction.
    from urllib.parse import urlsplit
    try:
        u=urlsplit(ref.url)
        port=u.port
    except ValueError:
        raise HTTPException(400,"Public source URL required") from None
    if port not in (None,443) or u.scheme!="https" or not u.hostname or u.username or u.password or u.query or u.fragment:
        raise HTTPException(400,"Public source URL required")
    with connect() as conn:
        conn.execute("INSERT INTO luxes_atlas_references(url,title,excerpt) VALUES(%s,%s,%s) ON CONFLICT(url) DO UPDATE SET title=excluded.title,excerpt=excluded.excerpt,checked_at=now()",(ref.url,ref.title,ref.excerpt))
    return {"stored":True}

@app.get("/v1/references")
def search_reference(q:str,x_atlas_token:str|None=Header(default=None)):
    auth(x_atlas_token)
    if not 1<=len(q)<=200: raise HTTPException(400,"Invalid query")
    with connect() as conn:
        return conn.execute("SELECT url,title,excerpt,checked_at FROM luxes_atlas_references WHERE search @@ plainto_tsquery('simple',%s) ORDER BY ts_rank(search,plainto_tsquery('simple',%s)) DESC LIMIT 8",(q,q)).fetchall()


# Internal worker protocol. No arbitrary command execution.
class Completion(BaseModel):
    claim_id: uuid.UUID
    success: bool
    output: str = Field(max_length=16000)

@app.post("/v1/worker/claim")
def claim_task(x_atlas_token: str | None = Header(default=None)):
    auth(x_atlas_token)
    with connect() as conn:
        # Expired work is quarantined, not automatically replayed: it may
        # already have performed an external action.
        conn.execute("""UPDATE luxes_atlas_tasks SET status='interrupted',
            updated_at=now() WHERE status='running' AND lease_until <= now()""")
        return conn.execute("""WITH candidate AS (
            SELECT id FROM luxes_atlas_tasks WHERE status='queued'
            ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
        ) UPDATE luxes_atlas_tasks AS t SET status='running',
            claim_id=%s, lease_until=now()+interval '5 minutes', updated_at=now()
            FROM candidate WHERE t.id=candidate.id
            RETURNING t.id,t.request,t.claim_id,t.lease_until""",
            (uuid.uuid4(),)).fetchone()

@app.post("/v1/worker/tasks/{task_id}/complete")
def complete_task(task_id: uuid.UUID, completion: Completion,
                  x_atlas_token: str | None = Header(default=None)):
    auth(x_atlas_token)
    with connect() as conn:
        row = conn.execute("""UPDATE luxes_atlas_tasks SET status=%s,
            result=%s, updated_at=now(), lease_until=NULL
            WHERE id=%s AND claim_id=%s AND status='running' AND lease_until>now()
            RETURNING id,status""",
            ("completed" if completion.success else "failed",
             Jsonb({"output":completion.output}),task_id,completion.claim_id)).fetchone()
        if not row:
            raise HTTPException(409,"Invalid or expired claim")
        return row
