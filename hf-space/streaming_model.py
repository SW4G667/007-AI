from __future__ import annotations

import asyncio
import queue
import re
import threading
import time
from typing import Awaitable, Callable

from model_pool import _clean_answer


DeltaCallback = Callable[[str], Awaitable[None]]
CancelCheck = Callable[[], bool]


def _visible_answer(raw: str) -> str:
    """Hide model-only <think> sections before anything reaches the UI."""
    text = raw or ""
    text = re.sub(r"<think\b[^>]*>.*?</think\s*>", "", text, flags=re.I | re.S)
    lower = text.lower()
    open_pos = lower.rfind("<think")
    close_pos = lower.rfind("</think")
    if open_pos > close_pos:
        text = text[:open_pos]
    text = re.sub(r"</?think\b[^>]*>", "", text, flags=re.I)
    return text


def _next_stream_item(streamer):
    try:
        return next(streamer), False
    except StopIteration:
        return None, True
    except queue.Empty:
        return None, False


async def generate_stream(
    pool,
    model_id: str,
    message: str,
    *,
    system: str = "",
    history: list[dict[str, str]] | None = None,
    tool_context: str = "",
    max_new_tokens: int | None = None,
    on_delta: DeltaCallback,
    cancel_check: CancelCheck | None = None,
    timeout_seconds: float = 90.0,
) -> tuple[str, dict]:
    """Generate one user-visible answer while emitting safe text deltas.

    The model pool lock is held for the complete generation, preserving the
    existing one-heavy-model-at-a-time memory contract.
    """
    from transformers import StoppingCriteria, StoppingCriteriaList, TextIteratorStreamer

    history = history or []
    started = time.monotonic()
    stop_event = threading.Event()
    timed_out = False

    class RuntimeStop(StoppingCriteria):
        def __call__(self, input_ids, scores, **kwargs):
            nonlocal timed_out
            if stop_event.is_set():
                return True
            if timeout_seconds > 0 and time.monotonic() - started >= timeout_seconds:
                timed_out = True
                stop_event.set()
                return True
            return False

    async with pool._lock:
        await asyncio.to_thread(pool._ensure_loaded_sync, model_id)
        spec = pool.spec(model_id)
        tokenizer = pool._tokenizer
        model = pool._model
        if tokenizer is None or model is None:
            raise RuntimeError("Modelo não carregado")

        system_text = (system or "").strip()
        if tool_context:
            system_text += (
                "\n\nDADOS REAIS PRODUZIDOS PELAS FERRAMENTAS DESTA TAREFA. "
                "Use apenas estes dados para afirmar ações/resultados e não invente execução:\n"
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

        streamer = TextIteratorStreamer(
            tokenizer,
            skip_prompt=True,
            skip_special_tokens=True,
            timeout=0.25,
        )
        tokens = int(max_new_tokens or spec.max_new_tokens)
        kwargs = {
            **inputs,
            "streamer": streamer,
            "stopping_criteria": StoppingCriteriaList([RuntimeStop()]),
            "max_new_tokens": max(80, min(tokens, 700)),
            "do_sample": True,
            "temperature": 0.28,
            "top_p": 0.9,
            "repetition_penalty": 1.1,
            "no_repeat_ngram_size": 4,
            "pad_token_id": tokenizer.eos_token_id,
            "eos_token_id": tokenizer.eos_token_id,
        }

        generation = asyncio.create_task(asyncio.to_thread(model.generate, **kwargs))
        raw = ""
        visible = ""
        chunks = 0

        while True:
            if cancel_check and cancel_check():
                stop_event.set()

            chunk, stream_done = await asyncio.to_thread(_next_stream_item, streamer)
            if chunk:
                raw += chunk
                safe = _visible_answer(raw)
                if safe.startswith(visible):
                    delta = safe[len(visible):]
                else:
                    visible = ""
                    delta = safe
                if delta:
                    visible += delta
                    chunks += 1
                    await on_delta(delta)

            if stream_done:
                break
            if generation.done():
                await generation
                break

        await generation

        if cancel_check and cancel_check():
            raise asyncio.CancelledError()
        if timed_out:
            raise TimeoutError(f"Geração excedeu {int(timeout_seconds)}s")

        final = _clean_answer(_visible_answer(raw))
        return final, {
            "model_id": spec.id,
            "model": spec.name,
            "repo": spec.repo,
            "provider": "Local / Hugging Face",
            "streamed": True,
            "chunks": chunks,
            "latency_seconds": round(time.monotonic() - started, 3),
        }
