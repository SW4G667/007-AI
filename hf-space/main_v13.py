from __future__ import annotations

import json
import os
import time
import uuid
from typing import Any, Literal

from fastapi import Header, HTTPException
from pydantic import BaseModel, Field

import main_v12 as v12
from model_pool import DEFAULT_SPECS, ROLE_MODEL, LocalModelPool

app = v12.app
legacy = v12.legacy
v10 = v12.v10
VERSION = "5.0.0"
v12.VERSION = VERSION

pool = LocalModelPool(DEFAULT_SPECS)

ROLE_DEFAULT_NAME = {
    "planner": "Qwen",
    "researcher": "DeepSeek",
    "builder": "Qwen Coder",
    "reviewer": "SmolLM",
}

ROLE_RUNTIME_ALIAS = {
    "planner": "core-local",
    "researcher": "scout-local",
    "builder": "forge-local",
    "reviewer": "audit-local",
}


def _remove(path: str, method: str) -> None:
    try:
        v12.v11.v5._remove(path, method)
    except Exception:
        pass


def _migrate_default_agents() -> None:
    """Move only untouched V6 defaults to distinct real local models.

    Custom agent names/instructions/tools are preserved. The migration changes the
    model assignment for the four built-in role IDs and renames only the original
    generic default names.
    """
    v12._ensure_schema()
    now = time.time()
    with v12._db() as conn:
        for role, model_id in ROLE_MODEL.items():
            spec = pool.spec(model_id)
            old_name = {
                "planner": "Planejador",
                "researcher": "Pesquisador",
                "builder": "Dev",
                "reviewer": "Revisor",
            }[role]
            conn.execute(
                """UPDATE agent_profiles
                   SET provider='local-hf', model=?,
                       name=CASE WHEN name=? THEN ? ELSE name END,
                       updated_at=?
                   WHERE id=? AND role_key=?""",
                (spec.id, old_name, ROLE_DEFAULT_NAME[role], now, role, role),
            )
        conn.commit()


_migrate_default_agents()


def _agents_v7() -> list[dict[str, Any]]:
    with v12._db() as conn:
        rows = conn.execute(
            "SELECT * FROM agent_profiles ORDER BY CASE role_key WHEN 'planner' THEN 1 WHEN 'researcher' THEN 2 WHEN 'builder' THEN 3 ELSE 4 END"
        ).fetchall()
    out: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        role = str(item.get("role_key") or "planner")
        model_id = str(item.get("model") or ROLE_MODEL.get(role, "qwen-planner"))
        if model_id not in DEFAULT_SPECS:
            model_id = ROLE_MODEL.get(role, "qwen-planner")
        spec = pool.spec(model_id)
        item["model"] = spec.id
        item["model_repo"] = spec.repo
        item["display_model"] = spec.name
        item["provider"] = "Local / Hugging Face"
        item["model_role"] = spec.role
        item["model_accent"] = spec.accent
        item["engine"] = spec.repo
        item["loaded"] = pool.loaded_model_id == spec.id
        item["tools"] = v12._loads(item.get("tools"), []) or []
        item["enabled"] = bool(item.get("enabled"))
        out.append(item)
    return out


def _agent_for_v7(role_key: str) -> dict[str, Any]:
    for item in _agents_v7():
        if item.get("role_key") == role_key and item.get("enabled"):
            return item
    spec = pool.for_role(role_key)
    return {
        "id": role_key,
        "name": ROLE_DEFAULT_NAME.get(role_key, spec.name),
        "role_key": role_key,
        "role_label": v12.ROLE_LABEL.get(role_key, spec.role),
        "provider": "Local / Hugging Face",
        "model": spec.id,
        "model_repo": spec.repo,
        "display_model": spec.name,
        "model_role": spec.role,
        "model_accent": spec.accent,
        "engine": spec.repo,
        "loaded": pool.loaded_model_id == spec.id,
        "tools": v12.DEFAULT_TOOLS.get(role_key, []),
        "autonomy": "balanced",
        "instructions": "",
        "enabled": True,
    }


# Make existing V6 helpers/jobs resolve the new registry too.
v12._agents = _agents_v7
v12._agent_for = _agent_for_v7


async def _run_model(
    model_id: str,
    message: str,
    *,
    system: str,
    tool_context: str = "",
    history: list[dict[str, str]] | None = None,
    max_new_tokens: int | None = None,
) -> tuple[str, dict[str, Any]]:
    spec = pool.spec(model_id)
    try:
        text = await pool.generate(
            spec.id,
            message,
            system=system,
            history=history or [],
            tool_context=tool_context,
            max_new_tokens=max_new_tokens,
        )
        return text, {
            "model_id": spec.id,
            "model": spec.name,
            "repo": spec.repo,
            "provider": "Local / Hugging Face",
            "fallback": False,
        }
    except Exception as exc:
        # A model download/load can fail transiently. Do not kill the user's task:
        # fall back to the proven local engine and report the fallback honestly.
        text = await legacy.core.chat(
            message,
            system=system,
            history=history or [],
            tool_context=tool_context or None,
        )
        return text, {
            "model_id": spec.id,
            "model": spec.name,
            "repo": spec.repo,
            "provider": "Local / Hugging Face",
            "fallback": True,
            "fallback_engine": legacy.core.model_name,
            "load_error": f"{type(exc).__name__}: {exc}"[:500],
        }


async def _planner_summary_v7(request: str, role: str) -> str:
    agent = _agent_for_v7("planner")
    text, _meta = await _run_model(
        agent["model"],
        "Crie um plano operacional curto, verificável e orientado a resultado para esta tarefa:\n\n" + request,
        system=(
            "Você é o planejador da equipe. Não exponha cadeia de pensamento. "
            "Retorne de 2 a 7 passos concretos e mencione somente ferramentas que existem no runtime: "
            "browser, CRM, projetos, arquivos, tarefas e e-mail quando conectado. "
            + str(agent.get("instructions") or "")
        ),
        max_new_tokens=340,
    )
    return text[:9000]


async def _verifier_summary_v7(request: str, reply: str, execution: dict[str, Any]) -> str:
    agent = _agent_for_v7("reviewer")
    text, _meta = await _run_model(
        agent["model"],
        (
            "Revise a entrega abaixo contra a tarefa. Diga apenas: o que foi concluído, o que ainda não foi executado "
            "e qualquer inconsistência observável. Máximo 5 linhas.\n\nTarefa:\n"
            + request[:5000]
            + "\n\nEntrega:\n"
            + reply[:9000]
        ),
        system="Você é o revisor factual da equipe. Não invente ações e não exponha raciocínio interno.",
        tool_context=json.dumps(v12._redact(execution), ensure_ascii=False)[:7000],
        max_new_tokens=300,
    )
    return text[:6000]


v12._planner_summary = _planner_summary_v7
v12._verifier_summary = _verifier_summary_v7


def _replace_latest_assistant(session_id: str, content: str) -> None:
    try:
        with v12._db() as conn:
            row = conn.execute(
                "SELECT id FROM chat_messages WHERE session_id=? AND role='assistant' ORDER BY created_at DESC LIMIT 1",
                (session_id,),
            ).fetchone()
            if row:
                conn.execute(
                    "UPDATE chat_messages SET content=? WHERE id=?",
                    (content[:50000], row["id"]),
                )
                conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?", (time.time(), session_id))
                conn.commit()
    except Exception:
        pass


async def _execute_job_v7(job_id: str) -> None:
    with v12._db() as conn:
        row = conn.execute("SELECT * FROM platform_jobs WHERE id=?", (job_id,)).fetchone()
    if not row:
        return
    job = v12._job_row(row)
    cid = job["correlation_id"]
    if v12._cancel_requested(job_id):
        v12._set_job(job_id, status="canceled", phase="canceled", progress=0, finished=True)
        return

    planner = _agent_for_v7("planner")
    executor = _agent_for_v7(job["role_key"])
    reviewer = _agent_for_v7("reviewer")
    model_trace: list[dict[str, Any]] = []

    try:
        with v12._db() as conn:
            conn.execute(
                "UPDATE platform_jobs SET status='planning',phase='planning',progress=8,started_at=COALESCE(started_at,?),updated_at=? WHERE id=?",
                (time.time(), time.time(), job_id),
            )
            conn.commit()

        v12._step(job_id, "plan", f"{planner['display_model']} · Planejamento", "Montando subtarefas verificáveis.", "running", 1)
        plan, plan_meta = await _run_model(
            planner["model"],
            "Planeje esta tarefa sem expor raciocínio interno:\n\n" + job["request"],
            system="Produza apenas um plano operacional curto, de 2 a 7 passos, usando ferramentas realmente disponíveis.",
            max_new_tokens=340,
        )
        model_trace.append({"stage": "planning", **plan_meta})
        v12._step(job_id, "plan", f"{planner['display_model']} · Planejamento", plan[:7000], "done", 1)
        v12._set_job(job_id, phase="executing", status="executing", progress=27)
        if v12._cancel_requested(job_id):
            v12._set_job(job_id, status="canceled", phase="canceled", progress=27, finished=True)
            return

        v12._step(
            job_id,
            "tools",
            f"{executor['display_model']} · Ferramentas",
            "Executando browser/CRM/projeto conforme a tarefa. O driver de ferramentas não é exibido como um modelo da equipe.",
            "running",
            2,
        )
        forwarded = v10.ChatV31In(
            message=job["request"],
            session_id=job["session_id"],
            system=(str(executor.get("instructions") or "").strip() or None),
            effort="balanced" if job["autonomy"] != "assisted" else "fast",
            model=ROLE_RUNTIME_ALIAS.get(job["role_key"], "qwen-local"),
            team_mode=False,
        )
        tool_result = await v10.chat_v31(forwarded, os.getenv("AGENT_CONTROL_TOKEN") or None)
        tool_reply = str(tool_result.get("reply") or "")
        tool_execution = dict(tool_result.get("execution") or {})
        tool_actions = [x for x in tool_result.get("actions", []) if isinstance(x, dict)]
        tool_context = json.dumps(
            v12._redact({
                "plan": plan,
                "tool_reply": tool_reply,
                "actions": tool_actions,
                "execution": tool_execution,
            }),
            ensure_ascii=False,
        )[:14000]

        v12._step(
            job_id,
            "execute",
            f"{executor['display_model']} · {executor['role_label']}",
            "Analisando o resultado real das ferramentas e produzindo a entrega da etapa.",
            "running",
            3,
        )
        final_reply, exec_meta = await _run_model(
            executor["model"],
            (
                "Produza a entrega final desta etapa para o usuário. Use somente os resultados reais fornecidos pelas ferramentas; "
                "não diga que pesquisou, criou, enviou ou publicou algo se isso não estiver nos dados. Seja objetivo e útil.\n\nTarefa:\n"
                + job["request"]
            ),
            system=(
                f"Você é {executor['display_model']}, responsável por {executor['role_label']}. "
                "Trabalhe como colaborador competente, sem frases vazias como 'recebi' ou 'encaminhei'. "
                + str(executor.get("instructions") or "")
            ),
            tool_context=tool_context,
            max_new_tokens=520 if job["role_key"] == "builder" else 440,
        )
        model_trace.append({"stage": "execution", **exec_meta})
        _replace_latest_assistant(job["session_id"], final_reply)
        v12._step(job_id, "tools", f"{executor['display_model']} · Ferramentas", json.dumps({"actions": tool_actions}, ensure_ascii=False)[:5000], "done", 2)
        v12._step(job_id, "execute", f"{executor['display_model']} · {executor['role_label']}", final_reply[:7000], "done", 3)

        execution = {
            **tool_execution,
            "platform": "v7",
            "orchestrator": "007-local-multimodel",
            "agent_id": executor["id"],
            "agent_name": executor["name"],
            "display_model": executor["display_model"],
            "model_repo": executor["model_repo"],
            "correlation_id": cid,
            "tools_used": [x.get("type") for x in tool_actions],
            "models_used": model_trace,
            "external_model_apis": False,
            "local_only": True,
        }
        v12._set_job(job_id, phase="verifying", status="verifying", progress=82, result=final_reply, execution=execution)
        if v12._cancel_requested(job_id):
            v12._set_job(job_id, status="canceled", phase="canceled", progress=82, finished=True)
            return

        v12._step(job_id, "verify", f"{reviewer['display_model']} · Verificação", "Validando consistência e evidências da entrega.", "running", 4)
        verification, verify_meta = await _run_model(
            reviewer["model"],
            (
                "Revise a entrega contra a tarefa. Máximo 5 linhas; destaque somente conclusão real, pendências e inconsistências.\n\n"
                "Tarefa:\n" + job["request"][:5000] + "\n\nEntrega:\n" + final_reply[:9000]
            ),
            system="Você é o revisor factual. Não invente evidências e não exponha cadeia de pensamento.",
            tool_context=json.dumps(v12._redact(execution), ensure_ascii=False)[:8000],
            max_new_tokens=300,
        )
        model_trace.append({"stage": "verification", **verify_meta})
        execution["models_used"] = model_trace
        execution["verification"] = verification
        v12._step(job_id, "verify", f"{reviewer['display_model']} · Verificação", verification, "done", 4)

        ok = bool(tool_result.get("ok", True))
        if ok:
            v12._set_job(job_id, status="completed", phase="completed", progress=100, result=final_reply, execution=execution, finished=True)
            v12._notify("task_completed", "Tarefa concluída", job["title"], "job", job_id)
            v12._audit(
                "job.completed",
                actor=executor["display_model"],
                resource_type="job",
                resource_id=job_id,
                result="ok",
                detail={"models": [m.get("model") for m in model_trace], "verification": verification},
                correlation_id=cid,
            )
        else:
            message = str(tool_result.get("error") or "Execução interrompida")
            v12._set_job(job_id, status="failed", phase="failed", progress=100, result=final_reply, error=message, execution=execution, finished=True)
            v12._notify("task_failed", "Tarefa falhou", message[:280], "job", job_id)
            v12._audit("job.failed", actor=executor["display_model"], resource_type="job", resource_id=job_id, result="error", detail=message, correlation_id=cid)
    except Exception as exc:
        message = f"{type(exc).__name__}: {exc}"[:8000]
        v12._set_job(job_id, status="failed", phase="failed", progress=100, error=message, execution={"models_used": model_trace}, finished=True)
        v12._step(job_id, "error", "Falha controlada", message, "error", 99)
        v12._notify("task_failed", "Tarefa falhou", message[:280], "job", job_id)
        v12._audit("job.failed", resource_type="job", resource_id=job_id, result="error", detail=message, correlation_id=cid)


# Worker loop in main_v12 resolves this module global at runtime, so replacing the
# function upgrades persistent jobs without duplicating queue infrastructure.
v12._execute_job = _execute_job_v7


class AgentV7In(BaseModel):
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]{1,50}$")
    name: str = Field(min_length=1, max_length=100)
    role_key: Literal["planner", "researcher", "builder", "reviewer"]
    role_label: str = Field(min_length=1, max_length=160)
    model: str = Field(min_length=1, max_length=80)
    avatar: str = Field(default="", max_length=400)
    instructions: str = Field(default="", max_length=8000)
    tools: list[str] = Field(default_factory=list, max_length=30)
    autonomy: Literal["assisted", "balanced", "autonomous"] = "balanced"
    memory_scope: Literal["user", "workspace", "project", "task"] = "workspace"
    enabled: bool = True


class JobCreateV7In(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    session_id: str = Field(default="default", min_length=1, max_length=100)
    agent_id: str | None = Field(default=None, max_length=60)
    model: str = Field(default="auto", min_length=1, max_length=80)
    autonomy: Literal["assisted", "balanced", "autonomous"] | None = None


class ChatV7In(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    session_id: str = Field(default="default", min_length=1, max_length=100)
    effort: Literal["fast", "balanced", "deep", "max"] = "balanced"
    model: str = Field(default="auto", min_length=1, max_length=80)
    team_mode: bool = True


def _role_for_model(model_id: str) -> str | None:
    for role, mid in ROLE_MODEL.items():
        if mid == model_id:
            return role
    return None


# -------- health/state/model registry --------
for _path, _method in [
    ("/health", "GET"),
    ("/health-v2", "GET"),
    ("/api/v6/state", "GET"),
    ("/api/v6/agents", "GET"),
    ("/api/v6/agents", "POST"),
    ("/api/models", "GET"),
    ("/api/chat", "POST"),
    ("/api/v6/jobs", "POST"),
]:
    _remove(_path, _method)


@app.get("/health")
async def health_v7():
    try:
        browser_state = await legacy.browser.state(include_screenshot=False)
        browser_ready = bool(browser_state.get("ready") or browser_state.get("url"))
    except Exception:
        browser_ready = False
    registry = pool.registry()
    return {
        "ok": True,
        "version": VERSION,
        "agent_engine": "007-local-multimodel",
        "local_only": True,
        "external_model_apis": False,
        "actual_model": pool.spec(pool.loaded_model_id).name if pool.loaded_model_id else "AUTO",
        "loaded_model": pool.loaded_model_id,
        "models": registry,
        "browser_ready": browser_ready,
        "jobs_persistent": True,
        "browser_takeover": True,
        "mobile_browser_control": True,
        "workspace_configurable": True,
        "capabilities": [
            "local_multimodel",
            "model_routing",
            "planner_executor_reviewer",
            "persistent_jobs",
            "job_cancel",
            "browser_takeover",
            "mobile_browser_control",
            "workspace_settings",
            "agent_profiles",
            "audit_log",
            "notifications",
            "github_connector",
            "magnuspay_connector",
        ],
    }


@app.get("/health-v2")
async def health_v7_alias():
    return await health_v7()


@app.get("/api/v6/state")
async def state_v7(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()
    with v12._db() as conn:
        counts = {
            "jobs_running": conn.execute("SELECT COUNT(*) FROM platform_jobs WHERE status IN ('planning','executing','verifying')").fetchone()[0],
            "jobs_waiting": conn.execute("SELECT COUNT(*) FROM platform_jobs WHERE status='queued'").fetchone()[0],
            "leads": conn.execute("SELECT COUNT(*) FROM leads").fetchone()[0],
            "notifications": conn.execute("SELECT COUNT(*) FROM notifications WHERE read_at IS NULL").fetchone()[0],
            "projects": conn.execute("SELECT COUNT(*) FROM projects").fetchone()[0] if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").fetchone() else 0,
        }
        bc = conn.execute("SELECT owner,viewport,updated_at FROM browser_control_state WHERE id='default'").fetchone()
    return {
        "version": VERSION,
        "workspace": v12._workspace(),
        "agents": _agents_v7(),
        "models": pool.registry(),
        "counts": counts,
        "browser_control": dict(bc) if bc else {"owner": "agent", "viewport": "desktop"},
        "runtime": {
            "provider": "Local / Hugging Face",
            "model": pool.spec(pool.loaded_model_id).name if pool.loaded_model_id else "AUTO",
            "engine": "007-local-multimodel",
            "loaded_model": pool.loaded_model_id,
            "model_count": len(DEFAULT_SPECS),
        },
        "auth": {"mode": "single-owner", "supabase_configured": False, "multiuser_ready": False},
    }


@app.get("/api/models")
async def models_v7(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    return {
        "active": "auto",
        "local_only": True,
        "external_model_apis": False,
        "router": {"id": "auto", "name": "AUTO", "available": True, "kind": "router"},
        "models": pool.registry(),
        "agents": _agents_v7(),
    }


# -------- agents --------
@app.get("/api/v6/agents")
async def agents_get_v7(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    return {"agents": _agents_v7(), "models": pool.registry(), "external_providers_active": []}


@app.post("/api/v6/agents")
async def agents_set_v7(body: AgentV7In, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    if body.model not in DEFAULT_SPECS:
        raise HTTPException(422, "Modelo local desconhecido")
    now = time.time()
    with v12._db() as conn:
        existing = conn.execute("SELECT id FROM agent_profiles WHERE role_key=?", (body.role_key,)).fetchone()
        target = existing["id"] if existing else body.id
        conn.execute(
            """INSERT INTO agent_profiles(id,name,role_key,role_label,provider,model,avatar,instructions,tools,autonomy,memory_scope,enabled,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET name=excluded.name,role_key=excluded.role_key,role_label=excluded.role_label,
               provider=excluded.provider,model=excluded.model,avatar=excluded.avatar,instructions=excluded.instructions,
               tools=excluded.tools,autonomy=excluded.autonomy,memory_scope=excluded.memory_scope,enabled=excluded.enabled,
               updated_at=excluded.updated_at""",
            (
                target,
                body.name,
                body.role_key,
                body.role_label,
                "local-hf",
                body.model,
                body.avatar,
                body.instructions,
                v12._json(sorted(set(body.tools))),
                body.autonomy,
                body.memory_scope,
                1 if body.enabled else 0,
                now,
                now,
            ),
        )
        conn.commit()
    v12._audit("agent.updated", actor="owner", resource_type="agent", resource_id=body.role_key, detail={"name": body.name, "model": body.model, "tools": body.tools})
    return {"ok": True, "agent": _agent_for_v7(body.role_key)}


# -------- direct chat compatibility --------
@app.post("/api/chat")
async def chat_v7(body: ChatV7In, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    role = _role_for_model(body.model) or v12._intent_role(body.message)
    agent = _agent_for_v7(role)
    if body.model in DEFAULT_SPECS:
        # Explicit model choice maps to the matching specialist.
        agent = _agent_for_v7(_role_for_model(body.model) or role)
    forwarded = v10.ChatV31In(
        message=body.message,
        session_id=body.session_id,
        effort=body.effort,
        model=ROLE_RUNTIME_ALIAS.get(role, "qwen-local"),
        team_mode=False,
        system=(agent.get("instructions") or None),
    )
    tool_result = await v10.chat_v31(forwarded, x_agent_token)
    context = json.dumps(v12._redact({"actions": tool_result.get("actions", []), "execution": tool_result.get("execution", {}), "tool_reply": tool_result.get("reply", "")}), ensure_ascii=False)[:14000]
    reply, meta = await _run_model(
        agent["model"],
        "Responda ao usuário usando somente os resultados reais das ferramentas quando existirem.\n\n" + body.message,
        system=f"Você é {agent['display_model']}, responsável por {agent['role_label']}. Seja natural, direto e competente.",
        tool_context=context,
    )
    _replace_latest_assistant(body.session_id, reply)
    execution = dict(tool_result.get("execution") or {})
    execution.update({"orchestrator": "007-local-multimodel", "agent_id": agent["id"], "display_model": agent["display_model"], "model_repo": agent["model_repo"], "model_meta": meta, "external_model_apis": False})
    return {**tool_result, "reply": reply, "execution": execution, "responded_by": f"{agent['name']} · {agent['display_model']}"}


# -------- job creation with functional model selector --------
@app.post("/api/v6/jobs")
async def jobs_create_v7(body: JobCreateV7In, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    await v12._ensure_worker()
    role = _role_for_model(body.model) or v12._intent_role(body.message)
    agent = _agent_for_v7(role)
    if body.agent_id:
        for candidate in _agents_v7():
            if candidate["id"] == body.agent_id and candidate["enabled"]:
                agent = candidate
                role = candidate["role_key"]
                break
    autonomy = body.autonomy or str(v12._workspace().get("autonomy") or "balanced")
    job_id = str(uuid.uuid4())
    cid = v12._corr()
    now = time.time()
    with v12._db() as conn:
        conn.execute(
            "INSERT INTO platform_jobs(id,session_id,title,request,status,phase,progress,role_key,agent_id,model,autonomy,correlation_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (job_id, body.session_id, body.message[:180], body.message, "queued", "queued", 0, role, agent["id"], agent["model"], autonomy, cid, now, now),
        )
        conn.commit()
    v12._audit("job.created", actor="owner", resource_type="job", resource_id=job_id, detail={"role": role, "agent": agent["name"], "model": agent["display_model"]}, correlation_id=cid)
    return {"id": job_id, "status": "queued", "phase": "queued", "progress": 0, "agent": agent, "display_model": agent["display_model"], "correlation_id": cid}
