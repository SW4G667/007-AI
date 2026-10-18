"""Central AI client with provider/key/model failover.

Order:
1) OpenAI key 1
2) OpenAI key 2
3) xAI/Grok

For each key the configured model is tried first, then conservative fallback
models. The implementation uses the Responses API first and can fall back to
Chat Completions when a provider/model rejects the Responses endpoint.
Secrets are never written to logs or diagnostics.
"""

from __future__ import annotations

import asyncio
import os
import json
import time
from pathlib import Path
from dataclasses import dataclass
from typing import Any, Optional

import aiohttp

from functions.database import database as db

OPENAI_BASE_URL = "https://api.openai.com/v1"
XAI_BASE_URL = "https://api.x.ai/v1"

# Broadly available, large-context defaults. A user-selected model (including
# newer frontier models) is always attempted before these fallbacks.
DEFAULT_OPENAI_MODEL = "gpt-4.1-mini"
DEFAULT_XAI_MODEL = "grok-4-latest"
DEFAULT_MAX_OUTPUT_TOKENS = 12000
DEFAULT_SYSTEM_PROMPT = (
    "Voce e o assistente virtual deste servidor Discord. Responda de forma util, "
    "clara e objetiva. Nao invente informacoes sobre produtos, pagamentos ou "
    "regras que nao tenham sido fornecidas na conversa."
)

OPENAI_MODEL_FALLBACKS = (
    "gpt-4.1-mini",
    "gpt-4o-mini",
)
XAI_MODEL_FALLBACKS = (
    "grok-4-latest",
)

# Cooldown by logical slot, never by secret value.
_COOLDOWN_UNTIL: dict[str, float] = {}
_MODEL_CACHE: dict[str, tuple[float, set[str]]] = {}


def clear_ai_cooldowns() -> None:
    """Clear temporary provider cooldowns after config changes/manual tests."""
    _COOLDOWN_UNTIL.clear()
    _MODEL_CACHE.clear()


@dataclass(frozen=True)
class _Provider:
    slot: str
    label: str
    base_url: str
    api_key: str
    configured_model: str
    kind: str  # openai | xai


@dataclass
class _CallResult:
    text: str = ""
    error: str = ""
    http_status: int = 0
    model_related: bool = False
    endpoint_related: bool = False


def _clean(value: Any) -> str:
    value = str(value or "").strip()
    if value.lower() in {"none", "null", "nao configurado", "não configurado"}:
        return ""
    return value


def _clean_key(value: Any) -> str:
    """Remove espaços acidentais de chaves coladas em campos multilinha."""
    key = "".join(_clean(value).split())
    return key[6:] if key.lower().startswith("bearer") else key


def _first_key(cfg: dict[str, Any], names: tuple[str, ...], env_names: tuple[str, ...] = ()) -> str:
    """Lê formatos atuais/legados e, por último, variáveis de ambiente.

    Nunca registra o valor retornado. Isso permite atualizar bots antigos sem
    obrigar o cliente a colar novamente a chave depois de um redeploy.
    """
    for name in names:
        key = _clean_key(cfg.get(name))
        if key:
            return key
    for name in env_names:
        key = _clean_key(os.getenv(name))
        if key:
            return key
    return ""


def _normalizar_openai_modelo(value: Any) -> str:
    model = _clean(value)
    aliases = {
        "gpt-41-mini": "gpt-4.1-mini",
        "gpt4.1-mini": "gpt-4.1-mini",
        "gpt41-mini": "gpt-4.1-mini",
        # Typo emitted by an older panel build: migrate it to the current
        # default requested for this installation, then fall back automatically
        # if the account cannot access the frontier model.
        "gpt-4_1-mini": DEFAULT_OPENAI_MODEL,
        "gpt_4_1_mini": DEFAULT_OPENAI_MODEL,
        "gpt-4-1-mini": DEFAULT_OPENAI_MODEL,
        # Nomes de produto/modelo de interfaces antigas não devem ser enviados
        # diretamente à API. Se aparecerem em bancos legados, migre para um
        # modelo de fallback conhecido e deixe /models selecionar alternativas.
        "sol": DEFAULT_OPENAI_MODEL,
        "gpt5.6-sol": DEFAULT_OPENAI_MODEL,
        "luna": DEFAULT_OPENAI_MODEL,
        "gpt5.6-luna": DEFAULT_OPENAI_MODEL,
        "astra": DEFAULT_OPENAI_MODEL,
        "gpt6-astra": DEFAULT_OPENAI_MODEL,
        "gpt-6_astra": DEFAULT_OPENAI_MODEL,
    }
    return aliases.get(model.lower(), model) or DEFAULT_OPENAI_MODEL


def _normalizar_xai_modelo(value: Any) -> str:
    model = _clean(value)
    aliases = {
        "grok": DEFAULT_XAI_MODEL,
        "grok-latest": DEFAULT_XAI_MODEL,
        "grok4.20": "grok-4.20",
        "grok4.7": "grok-4.7",
    }
    return aliases.get(model.lower(), model) or DEFAULT_XAI_MODEL


def _config() -> dict[str, Any]:
    try:
        value = db.get_document("ai_config") or {}
    except Exception as exc:
        print(f"[AI] Erro ao ler ai_config: {type(exc).__name__}")
        return {}
    if not isinstance(value, dict):
        return {}
    # Configurações antigas guardavam a chave mas deixavam enabled=False por
    # padrão. Migrar só uma vez; a opção Desativar passa a ser respeitada.
    has_key = bool(
        _first_key(value, ("openai_api_key_1", "api_key", "openai_key", "openai_api_key", "gpt_api_key"), ("OPENAI_API_KEY_1", "OPENAI_API_KEY"))
        or _first_key(value, ("openai_api_key_2", "openai_key_2"), ("OPENAI_API_KEY_2",))
        or _first_key(value, ("xai_api_key", "grok_api_key", "xai_key", "grok_key"), ("XAI_API_KEY", "GROK_API_KEY"))
    )
    if has_key and not value.get("enabled") and not value.get("ai_activation_migrated"):
        value["enabled"] = True
        value["ai_activation_migrated"] = True
        try:
            db.save_document("ai_config", value)
            print("[AI] Configuração antiga com chave ativada automaticamente")
        except Exception as exc:
            print(f"[AI] Não foi possível migrar ativação: {type(exc).__name__}")
    runtime_file = Path(__file__).resolve().parents[1] / "manager_runtime.json"
    if runtime_file.exists():
        try:
            runtime = json.loads(runtime_file.read_text(encoding="utf-8"))
            if isinstance(runtime, dict) and runtime.get("ai_enabled") is False:
                return {**value, "enabled": False, "manager_disabled": True}
        except (OSError, json.JSONDecodeError) as exc:
            print(f"[AI] Falha ao ler controle do Manager: {type(exc).__name__}: {exc}")
    return value


def _provider_chain(cfg: Optional[dict[str, Any]] = None) -> list[_Provider]:
    cfg = cfg or _config()
    if not cfg.get("enabled", False):
        return []

    openai_key_1 = _first_key(
        cfg,
        ("openai_api_key_1", "api_key", "openai_key", "openai_api_key", "gpt_api_key"),
        ("OPENAI_API_KEY_1", "OPENAI_API_KEY"),
    )
    openai_key_2 = _first_key(
        cfg,
        ("openai_api_key_2", "openai_key_2"),
        ("OPENAI_API_KEY_2",),
    )
    xai_key = _first_key(
        cfg,
        ("xai_api_key", "grok_api_key", "xai_key", "grok_key"),
        ("XAI_API_KEY", "GROK_API_KEY"),
    )
    openai_model = _normalizar_openai_modelo(cfg.get("openai_model") or cfg.get("model") or os.getenv("OPENAI_MODEL"))
    xai_model = _normalizar_xai_modelo(cfg.get("xai_model") or cfg.get("grok_model") or os.getenv("XAI_MODEL") or os.getenv("GROK_MODEL"))

    providers: list[_Provider] = []
    if openai_key_1:
        providers.append(_Provider("openai_1", "OpenAI 1", OPENAI_BASE_URL, openai_key_1, openai_model, "openai"))
    if openai_key_2 and openai_key_2 != openai_key_1:
        providers.append(_Provider("openai_2", "OpenAI 2", OPENAI_BASE_URL, openai_key_2, openai_model, "openai"))
    if xai_key:
        providers.append(_Provider("xai", "xAI/Grok", XAI_BASE_URL, xai_key, xai_model, "xai"))
    return providers


def _model_candidates(provider: _Provider) -> list[str]:
    raw = [provider.configured_model]
    raw.extend(OPENAI_MODEL_FALLBACKS if provider.kind == "openai" else XAI_MODEL_FALLBACKS)
    result: list[str] = []
    for model in raw:
        model = _clean(model)
        if model and model not in result:
            result.append(model)
    return result


def _extract_response_text(data: Any) -> str:
    if not isinstance(data, dict):
        return ""

    direct = data.get("output_text")
    if isinstance(direct, str) and direct.strip():
        return direct.strip()

    chunks: list[str] = []
    output = data.get("output")
    if isinstance(output, list):
        for item in output:
            if not isinstance(item, dict):
                continue
            content = item.get("content")
            if isinstance(content, list):
                for part in content:
                    if not isinstance(part, dict):
                        continue
                    text = part.get("text") or part.get("output_text")
                    if isinstance(text, dict):
                        text = text.get("value") or text.get("text")
                    if isinstance(text, str) and text.strip():
                        chunks.append(text.strip())
            elif isinstance(content, str) and content.strip():
                chunks.append(content.strip())
    if chunks:
        return "\n".join(chunks).strip()

    choices = data.get("choices")
    if isinstance(choices, list) and choices:
        first = choices[0] if isinstance(choices[0], dict) else {}
        message = first.get("message") if isinstance(first, dict) else {}
        content = message.get("content") if isinstance(message, dict) else ""
        if isinstance(content, list):
            parts = []
            for part in content:
                if isinstance(part, dict):
                    text = part.get("text")
                    if isinstance(text, str):
                        parts.append(text)
            content = "\n".join(parts)
        if isinstance(content, str) and content.strip():
            return content.strip()

    fallback = data.get("text") or data.get("response") or ""
    return str(fallback).strip()


def _safe_api_error(data: Any, status: int) -> str:
    message = ""
    if isinstance(data, dict):
        error = data.get("error")
        if isinstance(error, dict):
            message = str(error.get("message") or error.get("code") or error.get("type") or "")
        elif error:
            message = str(error)
        if not message:
            message = str(data.get("message") or data.get("detail") or "")
    message = " ".join(message.split())[:300]
    return f"HTTP {status}: {message}" if message else f"HTTP {status}"


def _error_flags(status: int, message: str) -> tuple[bool, bool]:
    low = message.lower()
    model_terms = (
        "model", "does not exist", "not found", "not available", "not supported",
        "access to", "permission", "unsupported model",
    )
    endpoint_terms = (
        "responses", "endpoint", "route", "method not allowed", "not implemented",
        "unknown url", "unsupported endpoint",
    )
    model_related = status in {400, 403, 404} and any(term in low for term in model_terms)
    endpoint_related = status in {404, 405, 501} or any(term in low for term in endpoint_terms)
    return model_related, endpoint_related


def _cooldown_seconds(status: int, error: str) -> int:
    low = error.lower()
    if status == 401:
        return 300
    if status == 429:
        # Rate-limit/quota should move traffic to the next key quickly.
        return 90
    if status >= 500 or "timeout" in low or "conexao" in low:
        return 30
    if status == 403 and "model" not in low:
        return 180
    return 10


def _max_output(cfg: dict[str, Any]) -> int:
    try:
        value = int(cfg.get("max_output_tokens") or DEFAULT_MAX_OUTPUT_TOKENS)
    except Exception:
        value = DEFAULT_MAX_OUTPUT_TOKENS
    # Discord replies are chunked; there is little value in requesting an
    # unbounded output. Large context is still available for the input.
    return max(256, min(value, 32000))


async def _read_json(resp: aiohttp.ClientResponse) -> Any:
    try:
        return await resp.json(content_type=None)
    except Exception:
        try:
            raw = await resp.text()
        except Exception:
            raw = ""
        return {"message": raw[:300]} if raw else {}


async def _post_responses(
    session: aiohttp.ClientSession,
    provider: _Provider,
    model: str,
    prompt: str,
    system_prompt: str,
    cfg: dict[str, Any],
) -> _CallResult:
    headers = {
        "Authorization": f"Bearer {provider.api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    payload: dict[str, Any] = {
        "model": model,
        "instructions": system_prompt,
        "input": prompt,
        "max_output_tokens": _max_output(cfg),
        "store": False,
    }
    if model.startswith(("gpt-5", "gpt-6")):
        payload["reasoning"] = {"effort": str(cfg.get("openai_reasoning_effort") or "medium")}
    elif provider.kind == "xai" and model.startswith("grok-"):
        payload["reasoning"] = {"effort": str(cfg.get("xai_reasoning_effort") or "high")}

    # Retry once with a minimal payload if optional fields are rejected.
    for variant in range(2):
        try:
            async with session.post(f"{provider.base_url}/responses", json=payload, headers=headers) as resp:
                data = await _read_json(resp)
                if 200 <= resp.status < 300:
                    text = _extract_response_text(data)
                    return _CallResult(text=text, error="" if text else "resposta vazia", http_status=resp.status)

                error = _safe_api_error(data, resp.status)
                low = error.lower()
                if variant == 0 and resp.status == 400 and any(
                    term in low for term in ("reasoning", "store", "instructions", "unknown parameter", "unsupported parameter")
                ):
                    payload = {
                        "model": model,
                        "input": f"{system_prompt}\n\n{prompt}",
                        "max_output_tokens": min(_max_output(cfg), 12000),
                    }
                    continue
                model_related, endpoint_related = _error_flags(resp.status, error)
                return _CallResult(error=error, http_status=resp.status, model_related=model_related, endpoint_related=endpoint_related)
        except asyncio.TimeoutError:
            return _CallResult(error="timeout")
        except aiohttp.ClientError as exc:
            return _CallResult(error=f"erro de conexao: {type(exc).__name__}")
        except Exception as exc:
            return _CallResult(error=f"erro inesperado: {type(exc).__name__}")
    return _CallResult(error="falha ao consultar Responses API")


async def _post_chat_completions(
    session: aiohttp.ClientSession,
    provider: _Provider,
    model: str,
    prompt: str,
    system_prompt: str,
    cfg: dict[str, Any],
) -> _CallResult:
    headers = {
        "Authorization": f"Bearer {provider.api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    base_payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": prompt},
        ],
    }
    # OpenAI frontier models use max_completion_tokens. Some OpenAI-compatible
    # providers still expect max_tokens, so retry only when the first payload is
    # rejected for parameter compatibility.
    variants = [
        {**base_payload, "max_completion_tokens": min(_max_output(cfg), 16000)},
        {**base_payload, "max_tokens": min(_max_output(cfg), 16000)},
        base_payload,
    ]
    last = _CallResult(error="falha ao consultar Chat Completions")
    for index, payload in enumerate(variants):
        try:
            async with session.post(f"{provider.base_url}/chat/completions", json=payload, headers=headers) as resp:
                data = await _read_json(resp)
                if 200 <= resp.status < 300:
                    text = _extract_response_text(data)
                    return _CallResult(text=text, error="" if text else "resposta vazia", http_status=resp.status)
                error = _safe_api_error(data, resp.status)
                model_related, endpoint_related = _error_flags(resp.status, error)
                last = _CallResult(error=error, http_status=resp.status, model_related=model_related, endpoint_related=endpoint_related)
                low = error.lower()
                parameter_error = resp.status == 400 and any(term in low for term in (
                    "max_completion_tokens", "max_tokens", "unknown parameter",
                    "unsupported parameter", "unrecognized",
                ))
                if parameter_error and index < len(variants) - 1:
                    continue
                return last
        except asyncio.TimeoutError:
            return _CallResult(error="timeout")
        except aiohttp.ClientError as exc:
            return _CallResult(error=f"erro de conexao: {type(exc).__name__}")
        except Exception as exc:
            return _CallResult(error=f"erro inesperado: {type(exc).__name__}")
    return last


async def _available_models(session: aiohttp.ClientSession, provider: _Provider) -> Optional[set[str]]:
    """Best-effort model discovery. Failure never blocks the configured fallback chain."""
    now = time.time()
    cached = _MODEL_CACHE.get(provider.slot)
    if cached and now - cached[0] < 600:
        return cached[1]
    headers = {"Authorization": f"Bearer {provider.api_key}", "Accept": "application/json"}
    try:
        async with session.get(f"{provider.base_url}/models", headers=headers) as resp:
            if not (200 <= resp.status < 300):
                return None
            data = await _read_json(resp)
            items = data.get("data") if isinstance(data, dict) else None
            if not isinstance(items, list):
                return None
            models = {str(item.get("id")) for item in items if isinstance(item, dict) and item.get("id")}
            if models:
                _MODEL_CACHE[provider.slot] = (now, models)
                return models
    except Exception:
        return None
    return None


async def _call_provider(
    session: aiohttp.ClientSession,
    provider: _Provider,
    prompt: str,
    system_prompt: str,
    cfg: dict[str, Any],
) -> tuple[str, str, str, int]:
    """Return (text, model_used, error, http_status)."""
    last_error = "falha desconhecida"
    last_status = 0

    discovered = await _available_models(session, provider)
    candidates = _model_candidates(provider)
    if discovered:
        supported = [model for model in candidates if model in discovered]
        # Some compatible APIs omit aliases from /models. Preserve configured model
        # when it is the only user choice and discovery looks incomplete.
        candidates = supported or candidates

    for model in candidates:
        # xAI é OpenAI-compatible e historicamente tem compatibilidade mais
        # previsível no endpoint /chat/completions. OpenAI mantém /responses como
        # caminho principal. Em ambos os casos existe fallback cruzado.
        if provider.kind == "xai":
            primary = await _post_chat_completions(session, provider, model, prompt, system_prompt, cfg)
            secondary_call = _post_responses
        else:
            primary = await _post_responses(session, provider, model, prompt, system_prompt, cfg)
            secondary_call = _post_chat_completions

        if primary.text:
            return primary.text, model, "", primary.http_status

        last_error = primary.error or "resposta vazia"
        last_status = primary.http_status

        should_try_secondary = (
            primary.endpoint_related
            or primary.error == "resposta vazia"
            or primary.http_status in {0, 400, 404, 405, 501}
        )
        if should_try_secondary:
            secondary = await secondary_call(session, provider, model, prompt, system_prompt, cfg)
            if secondary.text:
                return secondary.text, model, "", secondary.http_status
            last_error = secondary.error or last_error
            last_status = secondary.http_status or last_status
            if secondary.model_related:
                continue
            if secondary.http_status in {401, 429} or secondary.http_status >= 500:
                break

        if primary.model_related:
            continue
        if primary.http_status in {401, 429} or primary.http_status >= 500:
            break
        if primary.http_status == 403 and not primary.model_related:
            break
        if primary.error.startswith(("timeout", "erro de conexao")):
            break
        break

    return "", provider.configured_model, last_error, last_status


async def chamar_ia_detalhada(conteudo: str, module_name: str = "IA") -> tuple[str, dict[str, Any]]:
    """Consult the failover chain and return (text, safe diagnostics)."""
    prompt = _clean(conteudo)
    cfg = _config()
    if not prompt:
        return "", {"ok": False, "errors": ["Pergunta vazia."]}
    if not cfg.get("enabled", False):
        reason = "IA desativada pelo Manager." if cfg.get("manager_disabled") else "Sistema IA desativado."
        return "", {"ok": False, "errors": [reason]}

    providers = _provider_chain(cfg)
    if not providers:
        return "", {"ok": False, "errors": ["Nenhuma API Key de IA configurada."]}

    system_prompt = _clean(cfg.get("system_prompt")) or DEFAULT_SYSTEM_PROMPT
    timeout = aiohttp.ClientTimeout(total=90, connect=15, sock_read=75)
    errors: list[str] = []

    async with aiohttp.ClientSession(timeout=timeout) as session:
        for provider in providers:
            now = time.monotonic()
            until = _COOLDOWN_UNTIL.get(provider.slot, 0.0)
            if until > now:
                errors.append(f"{provider.label}: em cooldown temporario")
                continue

            text, model_used, error, http_status = await _call_provider(
                session, provider, prompt, system_prompt, cfg
            )
            if text:
                return text, {
                    "ok": True,
                    "provider": provider.label,
                    "model": model_used,
                    "errors": errors,
                }

            safe_error = error or "sem resposta"
            errors.append(f"{provider.label}: {safe_error}")
            print(f"[AI] {provider.label} falhou em {module_name}: {safe_error}")
            cooldown = _cooldown_seconds(http_status, safe_error)
            if cooldown > 0:
                _COOLDOWN_UNTIL[provider.slot] = time.monotonic() + cooldown

    return "", {"ok": False, "errors": errors}


async def chamar_ia(conteudo: str, module_name: str = "IA") -> str:
    answer, _ = await chamar_ia_detalhada(conteudo, module_name)
    return answer


def get_ai_status() -> dict[str, Any]:
    cfg = _config()
    providers = _provider_chain(cfg) if cfg.get("enabled", False) else []
    return {
        "enabled": bool(cfg.get("enabled", False)),
        "manager_disabled": bool(cfg.get("manager_disabled", False)),
        "openai_1": bool(_first_key(cfg, ("openai_api_key_1", "api_key", "openai_key", "openai_api_key", "gpt_api_key"), ("OPENAI_API_KEY_1", "OPENAI_API_KEY"))),
        "openai_2": bool(_first_key(cfg, ("openai_api_key_2", "openai_key_2"), ("OPENAI_API_KEY_2",))),
        "xai": bool(_first_key(cfg, ("xai_api_key", "grok_api_key", "xai_key", "grok_key"), ("XAI_API_KEY", "GROK_API_KEY"))),
        "openai_model": _normalizar_openai_modelo(cfg.get("openai_model") or cfg.get("model")),
        "xai_model": _normalizar_xai_modelo(cfg.get("xai_model") or cfg.get("grok_model")),
        "provider_count": len(providers),
    }
