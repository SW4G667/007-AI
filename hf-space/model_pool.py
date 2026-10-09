from __future__ import annotations

import asyncio
import gc
import os
import re
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ModelSpec:
    id: str
    name: str
    repo: str
    role: str
    accent: str
    max_new_tokens: int = 420


DEFAULT_SPECS: dict[str, ModelSpec] = {
    "qwen-planner": ModelSpec(
        id="qwen-planner",
        name="Qwen",
        repo=os.getenv("MODEL_QWEN_PLANNER", "Qwen/Qwen2.5-1.5B-Instruct"),
        role="Planejamento e coordenação",
        accent="#8b72ff",
        max_new_tokens=420,
    ),
    "deepseek-research": ModelSpec(
        id="deepseek-research",
        name="DeepSeek",
        repo=os.getenv("MODEL_DEEPSEEK_RESEARCH", "deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B"),
        role="Pesquisa, análise e prospecção",
        accent="#38c7a0",
        max_new_tokens=460,
    ),
    "qwen-coder": ModelSpec(
        id="qwen-coder",
        name="Qwen Coder",
        repo=os.getenv("MODEL_QWEN_CODER", "Qwen/Qwen2.5-Coder-1.5B-Instruct"),
        role="Código, projetos e construção",
        accent="#cf6de4",
        max_new_tokens=520,
    ),
    "smollm-review": ModelSpec(
        id="smollm-review",
        name="SmolLM",
        repo=os.getenv("MODEL_SMOLLM_REVIEW", "HuggingFaceTB/SmolLM2-1.7B-Instruct"),
        role="Revisão, verificação e qualidade",
        accent="#e5b95f",
        max_new_tokens=360,
    ),
}

ROLE_MODEL = {
    "planner": "qwen-planner",
    "researcher": "deepseek-research",
    "builder": "qwen-coder",
    "reviewer": "smollm-review",
}


def _clean_answer(answer: str) -> str:
    answer = re.sub(r"<think>.*?</think>", "", answer, flags=re.S | re.I).strip()
    answer = re.sub(r"\n{3,}", "\n\n", answer)
    return answer.strip() or "Não consegui produzir uma resposta útil nesta etapa."


class LocalModelPool:
    """Memory-bounded local model router.

    Only one heavyweight model is resident at a time. This is deliberate: the free
    Space can expose several *real* models without pretending they are all loaded
    simultaneously or keeping four copies in RAM. Model weights remain in HF cache,
    so later switches are much cheaper than the first download.
    """

    def __init__(self, specs: dict[str, ModelSpec] | None = None):
        self.specs = specs or DEFAULT_SPECS
        self._lock = asyncio.Lock()
        self._model_id: str | None = None
        self._model = None
        self._tokenizer = None
        self._last_error: dict[str, str] = {}

    @property
    def loaded_model_id(self) -> str | None:
        return self._model_id

    def registry(self) -> list[dict[str, Any]]:
        return [
            {
                "id": spec.id,
                "name": spec.name,
                "provider": "Local / Hugging Face",
                "repo": spec.repo,
                "role": spec.role,
                "accent": spec.accent,
                "available": True,
                "loaded": spec.id == self._model_id,
                "last_error": self._last_error.get(spec.id, ""),
                "kind": "local-model",
            }
            for spec in self.specs.values()
        ]

    def spec(self, model_id: str | None) -> ModelSpec:
        if model_id in self.specs:
            return self.specs[str(model_id)]
        return self.specs["qwen-planner"]

    def for_role(self, role_key: str) -> ModelSpec:
        return self.spec(ROLE_MODEL.get(role_key, "qwen-planner"))

    async def generate(
        self,
        model_id: str,
        message: str,
        *,
        system: str = "",
        history: list[dict[str, str]] | None = None,
        tool_context: str = "",
        max_new_tokens: int | None = None,
    ) -> str:
        async with self._lock:
            await asyncio.to_thread(self._ensure_loaded_sync, model_id)
            return await asyncio.to_thread(
                self._generate_sync,
                model_id,
                message,
                system,
                history or [],
                tool_context,
                max_new_tokens,
            )

    def _unload_sync(self) -> None:
        self._model = None
        self._tokenizer = None
        self._model_id = None
        gc.collect()
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass

    def _ensure_loaded_sync(self, model_id: str) -> None:
        spec = self.spec(model_id)
        if self._model_id == spec.id and self._model is not None and self._tokenizer is not None:
            return
        self._unload_sync()
        try:
            from transformers import AutoModelForCausalLM, AutoTokenizer

            tokenizer = AutoTokenizer.from_pretrained(
                spec.repo,
                trust_remote_code=True,
                use_fast=True,
            )
            model = AutoModelForCausalLM.from_pretrained(
                spec.repo,
                torch_dtype="auto",
                device_map="auto",
                low_cpu_mem_usage=True,
                trust_remote_code=True,
            )
            model.eval()
            self._tokenizer = tokenizer
            self._model = model
            self._model_id = spec.id
            self._last_error.pop(spec.id, None)
        except Exception as exc:
            self._last_error[spec.id] = f"{type(exc).__name__}: {exc}"[:500]
            self._unload_sync()
            raise

    def _generate_sync(
        self,
        model_id: str,
        message: str,
        system: str,
        history: list[dict[str, str]],
        tool_context: str,
        max_new_tokens: int | None,
    ) -> str:
        spec = self.spec(model_id)
        tokenizer = self._tokenizer
        model = self._model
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

        tokens = int(max_new_tokens or spec.max_new_tokens)
        output = model.generate(
            **inputs,
            max_new_tokens=max(80, min(tokens, 700)),
            do_sample=True,
            temperature=0.28,
            top_p=0.9,
            repetition_penalty=1.1,
            no_repeat_ngram_size=4,
            pad_token_id=tokenizer.eos_token_id,
            eos_token_id=tokenizer.eos_token_id,
        )
        generated = output[0][inputs["input_ids"].shape[1] :]
        return _clean_answer(tokenizer.decode(generated, skip_special_tokens=True))
