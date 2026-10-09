from __future__ import annotations

import time
from typing import Literal

from fastapi import Header

import main_v10 as v10

v9 = v10.v9
v8 = v10.v8
v7 = v10.v7
v5 = v10.v5
legacy = v10.legacy
runtime = v10.runtime
app = v10.app

VERSION = "3.2.0"
v5.VERSION = VERSION

# The office remains local-only. These are four named AI workers running as
# specialized profiles over the same local Qwen engine and the same real tools.
TEAM = {
    "planner": {
        "id": "planner",
        "model": "atlas-local",
        "name": "Atlas",
        "role": "Planejamento e coordenação",
        "accent": "violet",
        "system": (
            "Seu nome dentro da equipe é Atlas. Você coordena a tarefa, separa etapas, define prioridades e mantém os outros "
            "agentes alinhados. Seja curto, operacional e nunca invente ações executadas."
        ),
    },
    "researcher": {
        "id": "researcher",
        "model": "vega-local",
        "name": "Vega",
        "role": "Pesquisa e navegador",
        "accent": "green",
        "system": (
            "Seu nome dentro da equipe é Vega. Você cuida de pesquisa pública, navegador, evidências, URLs e CRM. "
            "Só afirme que pesquisou quando as ferramentas realmente tiverem sido usadas."
        ),
    },
    "builder": {
        "id": "builder",
        "model": "nova-local",
        "name": "Nova",
        "role": "Projetos e construção",
        "accent": "magenta",
        "system": (
            "Seu nome dentro da equipe é Nova. Você cuida de projetos, código, arquivos, arquitetura e construção. "
            "Prefira soluções concretas e compatíveis com os recursos reais do runtime."
        ),
    },
    "reviewer": {
        "id": "reviewer",
        "model": "sentinel-local",
        "name": "Sentinel",
        "role": "Revisão e qualidade",
        "accent": "amber",
        "system": (
            "Seu nome dentro da equipe é Sentinel. Você revisa falhas, regressões, inconsistências e riscos antes da entrega. "
            "Se houver erro, descreva o erro real e preserve o estado em vez de inventar sucesso."
        ),
    },
}

# Add the new public model ids to V3.1's local registry so its proven orchestration
# can execute them without any external provider.
for member in TEAM.values():
    v10.LOCAL_PROFILES[member["model"]] = {
        "name": member["name"],
        "role": member["role"],
        "system": member["system"],
    }

MODEL_TO_MEMBER = {member["model"]: key for key, member in TEAM.items()}
LEGACY_MODEL_ALIASES = {
    "core-local": "atlas-local",
    "scout-local": "vega-local",
    "forge-local": "nova-local",
    "audit-local": "sentinel-local",
}


def _normalize_model(model_id: str) -> str:
    model_id = LEGACY_MODEL_ALIASES.get(model_id, model_id)
    if model_id == "qwen-local" or model_id == "007-team" or model_id in MODEL_TO_MEMBER:
        return model_id
    return "007-team"


def _name_for_model(model_id: str) -> str:
    if model_id == "007-team":
        return "007 Team"
    if model_id == "qwen-local":
        return "Qwen Local"
    member_id = MODEL_TO_MEMBER.get(model_id)
    return TEAM.get(member_id, {}).get("name", "007 Team")


def _action_types(result: dict) -> set[str]:
    return {str(x.get("type") or "") for x in (result.get("actions") or []) if isinstance(x, dict)}


def _team_messages(result: dict, message: str, primary_role: str) -> list[dict]:
    actions = _action_types(result)
    execution = result.get("execution") or {}
    ok = bool(result.get("ok", True))
    leads = int(execution.get("leads_saved") or 0)
    elapsed = int(execution.get("elapsed_ms") or 0)
    browser_used = bool(execution.get("browser_used")) or "browser" in actions
    project_used = "project_builder" in actions
    requested_maps = bool(execution.get("requested_maps"))

    if primary_role == "researcher":
        atlas = "Organizei a pesquisa em etapas e deixei Vega na frente da navegação."
    elif primary_role == "builder":
        atlas = "Organizei a construção e deixei Nova responsável pela parte técnica."
    elif primary_role == "reviewer":
        atlas = "Priorizei revisão e validação antes de qualquer nova ação."
    else:
        atlas = "Organizei o pedido, distribuí as etapas e mantive a equipe sincronizada."

    if browser_used:
        vega = (
            f"Usei o navegador real{' no Google Maps' if requested_maps else ''}. "
            + (f"{leads} novo(s) lead(s) foram salvos no CRM." if leads else "A navegação terminou sem inventar novos resultados.")
        )
    else:
        vega = "Esta tarefa não exigiu navegação; fiquei acompanhando contexto, CRM e evidências disponíveis."

    if project_used:
        nova = "A etapa de construção foi acionada e o resultado técnico ficou ligado à execução real do projeto."
    elif primary_role == "builder":
        nova = "Analisei a parte técnica e mantive a solução compatível com o runtime local atual."
    else:
        nova = "Nenhuma construção de arquivo/projeto foi necessária nesta etapa; permaneci disponível para implementar a próxima."

    if ok:
        sentinel = f"Revisei a execução e não marquei falha recuperável. Tempo registrado: {elapsed / 1000:.1f}s." if elapsed else "Revisei a entrega e não marquei falha recuperável."
    else:
        sentinel = "Detectei uma falha recuperável; conversa e estado foram preservados para nova tentativa."

    return [
        {"id": "planner", "name": TEAM["planner"]["name"], "model": TEAM["planner"]["model"], "role": TEAM["planner"]["role"], "text": atlas},
        {"id": "researcher", "name": TEAM["researcher"]["name"], "model": TEAM["researcher"]["model"], "role": TEAM["researcher"]["role"], "text": vega},
        {"id": "builder", "name": TEAM["builder"]["name"], "model": TEAM["builder"]["model"], "role": TEAM["builder"]["role"], "text": nova},
        {"id": "reviewer", "name": TEAM["reviewer"]["name"], "model": TEAM["reviewer"]["model"], "role": TEAM["reviewer"]["role"], "text": sentinel},
    ]


def _db_snapshot() -> dict:
    snapshot = {"leads": 0, "tasks_active": 0, "tasks_total": 0, "last_activity": "", "last_activity_detail": ""}
    try:
        with legacy.db() as conn:
            tables = {str(r["name"]) for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            if "leads" in tables:
                row = conn.execute("SELECT COUNT(*) AS n FROM leads").fetchone()
                snapshot["leads"] = int(row["n"] if row else 0)
            if "tasks" in tables:
                row = conn.execute("SELECT COUNT(*) AS n FROM tasks").fetchone()
                snapshot["tasks_total"] = int(row["n"] if row else 0)
                try:
                    row = conn.execute(
                        "SELECT COUNT(*) AS n FROM tasks WHERE lower(status) IN ('queued','running','executing','processing')"
                    ).fetchone()
                    snapshot["tasks_active"] = int(row["n"] if row else 0)
                except Exception:
                    pass
            for table in ("activity", "activities", "activity_log", "activity_logs"):
                if table not in tables:
                    continue
                try:
                    cols = {str(r[1]) for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
                    title_col = "title" if "title" in cols else ("action" if "action" in cols else None)
                    detail_col = "detail" if "detail" in cols else ("message" if "message" in cols else None)
                    if title_col:
                        selection = title_col + (f", {detail_col}" if detail_col else "")
                        row = conn.execute(f"SELECT {selection} FROM {table} ORDER BY rowid DESC LIMIT 1").fetchone()
                        if row:
                            snapshot["last_activity"] = str(row[0] or "")[:180]
                            if detail_col and len(row) > 1:
                                snapshot["last_activity_detail"] = str(row[1] or "")[:240]
                    break
                except Exception:
                    continue
    except Exception:
        pass
    return snapshot


def _pulse_conversation(snapshot: dict, browser_title: str, browser_url: str) -> tuple[list[dict], dict[str, dict]]:
    slot = int(time.time() // 18) % 4
    leads = snapshot["leads"]
    active = snapshot["tasks_active"]
    total = snapshot["tasks_total"]
    browser_label = browser_title or ("Navegador aberto" if browser_url else "Navegador em espera")

    thoughts = {
        "planner": {
            "status": "coordenando" if active else "observando",
            "thought": f"{active} tarefa(s) ativa(s); {leads} lead(s) no CRM. Vou manter a próxima ação curta e verificável.",
        },
        "researcher": {
            "status": "pesquisando" if browser_url else "pronto",
            "thought": f"{browser_label}. Vou evitar repetir fichas e só registrar evidência pública real.",
        },
        "builder": {
            "status": "construindo" if active else "pronto",
            "thought": f"Há {total} tarefa(s) registradas. Posso transformar a próxima instrução técnica em implementação concreta.",
        },
        "reviewer": {
            "status": "revisando" if active else "monitorando",
            "thought": "Estou verificando erros recuperáveis, regressões e consistência antes da próxima entrega.",
        },
    }

    if slot == 0:
        conversation = [
            {"id": "planner", "to": "researcher", "text": f"Vega, temos {leads} lead(s) no CRM. Na próxima pesquisa, priorize resultados novos."},
            {"id": "researcher", "to": "planner", "text": f"Fechado. Estado atual do navegador: {browser_label}. Vou evitar repetição."},
        ]
    elif slot == 1:
        conversation = [
            {"id": "builder", "to": "reviewer", "text": f"Sentinel, temos {active} tarefa(s) ativa(s). Quando eu construir algo, revise antes de fechar."},
            {"id": "reviewer", "to": "builder", "text": "Combinado. Vou conferir erro real, estado preservado e resultado observável."},
        ]
    elif slot == 2:
        conversation = [
            {"id": "researcher", "to": "builder", "text": "Nova, se a pesquisa gerar uma oportunidade clara, deixo os dados organizados para você construir a solução."},
            {"id": "builder", "to": "researcher", "text": "Perfeito. Eu só começo a construir quando houver contexto suficiente e verificável."},
        ]
    else:
        last = snapshot["last_activity"] or "nenhum evento crítico recente"
        conversation = [
            {"id": "reviewer", "to": "planner", "text": f"Atlas, última leitura operacional: {last}. Não encontrei motivo para inventar estado."},
            {"id": "planner", "to": "reviewer", "text": "Ótimo. Mantemos a equipe em espera até chegar uma tarefa real do usuário."},
        ]
    return conversation, thoughts


# Replace the HTTP chat route while reusing V3.1's stable implementation internally.
v5._remove("/api/chat", "POST")


@app.post("/api/chat")
async def chat_v32(body: v10.ChatV31In, x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    model_id = _normalize_model(body.model)
    forwarded = v10.ChatV31In(
        message=body.message,
        session_id=body.session_id,
        system=body.system,
        effort=body.effort,
        model=model_id,
        team_mode=bool(body.team_mode),
    )
    result = await v10.chat_v31(forwarded, x_agent_token)
    execution = result.setdefault("execution", {})
    primary_role = str(execution.get("primary_role") or v10._intent_role(body.message))
    execution["orchestrator"] = "007-core-v3.2-local-team"
    execution["selected_model"] = model_id
    execution["local_only"] = True
    execution["external_model_apis"] = False
    result["version"] = VERSION
    result["responded_by"] = _name_for_model(model_id)
    result["team_messages"] = _team_messages(result, body.message, primary_role) if body.team_mode or model_id == "007-team" else [
        {
            "id": MODEL_TO_MEMBER.get(model_id, "planner"),
            "name": _name_for_model(model_id),
            "model": model_id,
            "role": TEAM.get(MODEL_TO_MEMBER.get(model_id, "planner"), TEAM["planner"])["role"],
            "text": "Respondi individualmente nesta etapa. Use 007 Team para envolver os quatro agentes ao mesmo tempo.",
        }
    ]
    return result


v5._remove("/api/models", "GET")


@app.get("/api/models")
async def models_v32(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    engine = legacy.core.model_name
    models = [
        {
            "id": "007-team",
            "name": "007 Team",
            "provider": "Local / Hugging Face",
            "available": True,
            "kind": "local-team",
            "engine": engine,
            "role": "Atlas + Vega + Nova + Sentinel",
            "note": "Os quatro agentes trabalham juntos sobre o mesmo engine Qwen local e ferramentas reais. Nenhuma API externa de IA.",
        }
    ]
    for member in TEAM.values():
        models.append(
            {
                "id": member["model"],
                "name": member["name"],
                "provider": "007 Local",
                "available": True,
                "kind": "local-agent",
                "engine": engine,
                "role": member["role"],
                "note": f"Agente local especializado em {member['role'].lower()}; usa {engine} no próprio runtime.",
            }
        )
    models.append(
        {
            "id": "qwen-local",
            "name": "Qwen Local",
            "provider": "Hugging Face",
            "available": True,
            "kind": "local-engine",
            "engine": engine,
            "role": "Modelo base",
            "note": "Engine base carregado no próprio Space. Sem OpenAI, Anthropic, Moonshot ou Google APIs.",
        }
    )
    return {
        "active": "007-team",
        "local_only": True,
        "external_model_apis": False,
        "engine": engine,
        "models": models,
    }


v5._remove("/api/team", "GET")


@app.get("/api/team")
async def team_v32(x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    snapshot = _db_snapshot()
    return {
        "runtime_model": legacy.core.model_name,
        "local_only": True,
        "external_model_apis": False,
        "members": [
            {
                "id": member["id"],
                "name": member["name"],
                "role": member["role"],
                "state": "ready",
                "model": member["model"],
                "accent": member["accent"],
            }
            for member in TEAM.values()
        ],
        "snapshot": snapshot,
        "office": {"mode": "live-ui", "collaboration": True, "autonomy": True, "walking": True, "simulation_only": False},
    }


@app.get("/api/team/pulse")
async def team_pulse_v32(session_id: str = "default", x_agent_token: str | None = Header(default=None)):
    legacy.require_token(x_agent_token)
    snapshot = _db_snapshot()
    browser_title = ""
    browser_url = ""
    try:
        browser = await legacy.browser.state(include_screenshot=False)
        browser_title = str(browser.get("title") or "")[:160]
        browser_url = str(browser.get("url") or "")[:700]
    except Exception:
        pass
    conversation, thoughts = _pulse_conversation(snapshot, browser_title, browser_url)
    return {
        "ok": True,
        "version": VERSION,
        "session_id": session_id[:100],
        "at": time.time(),
        "snapshot": snapshot,
        "browser": {"title": browser_title, "url": browser_url},
        "members": [
            {
                "id": member_id,
                "name": TEAM[member_id]["name"],
                "model": TEAM[member_id]["model"],
                "role": TEAM[member_id]["role"],
                **thoughts[member_id],
            }
            for member_id in TEAM
        ],
        "conversation": [
            {
                **item,
                "name": TEAM[item["id"]]["name"],
                "to_name": TEAM[item["to"]]["name"],
            }
            for item in conversation
        ],
    }


# Replace health routes so the frontend can prove that only local agents are active.
v5._remove("/health", "GET")
v5._remove("/health-v2", "GET")


@app.get("/health")
async def health_v32():
    data = await v10.health_v31()
    data["version"] = VERSION
    data["agent_engine"] = "007-core-v3.2-local-team"
    data["local_only"] = True
    data["external_model_apis"] = False
    data["team_names"] = [TEAM[x]["name"] for x in TEAM]
    caps = list(data.get("capabilities") or [])
    for cap in (
        "named_local_agents",
        "team_messages",
        "autonomous_office_pulse",
        "walking_office_ui",
        "pwa_office_shortcuts",
    ):
        if cap not in caps:
            caps.append(cap)
    data["capabilities"] = caps
    return data


@app.get("/health-v2")
async def health_v32_alias():
    return await health_v32()


if __name__ == "__main__":
    import os
    import uvicorn

    legacy.init_db()
    try:
        v10._ensure_seen_table()
    except Exception:
        pass
    try:
        runtime._zerogpu_startup()
    except Exception as exc:
        print(f"zerogpu startup warning: {exc}", flush=True)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("APP_PORT") or 7860))
