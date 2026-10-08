from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import time
import uuid
from typing import Any
from urllib.parse import urlparse

import httpx
from bs4 import BeautifulSoup


class AgentCore:
    def __init__(self, db_path: str):
        self.db_path = db_path
        self.model_name = os.getenv("LOCAL_MODEL", "Qwen/Qwen2.5-0.5B-Instruct")
        self.model_loaded = False
        self._tokenizer = None
        self._model = None
        self._model_lock = asyncio.Lock()

    def _db(self):
        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    async def _ensure_model(self):
        if self.model_loaded:
            return
        async with self._model_lock:
            if self.model_loaded:
                return
            await asyncio.to_thread(self._load_model_sync)

    def _load_model_sync(self):
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self._tokenizer = AutoTokenizer.from_pretrained(self.model_name, trust_remote_code=True)
        self._model = AutoModelForCausalLM.from_pretrained(
            self.model_name,
            torch_dtype="auto",
            device_map="cpu",
            low_cpu_mem_usage=True,
            trust_remote_code=True,
        )
        self._model.eval()
        self.model_loaded = True

    async def chat(self, message: str, system: str | None = None) -> str:
        await self._ensure_model()
        return await asyncio.to_thread(self._generate_sync, message, system)

    def _generate_sync(self, message: str, system: str | None = None) -> str:
        system = system or (
            "Você é o 007 AI Agent, um assistente comercial cuidadoso. "
            "Ajude a pesquisar oportunidades legítimas, analisar páginas públicas, organizar leads, "
            "criar propostas e rascunhos personalizados. Não invente dados. Evite spam. "
            "Qualquer envio externo, pagamento, contrato ou ação irreversível deve depender de aprovação humana. "
            "Responda em português do Brasil, de forma objetiva."
        )
        messages = [{"role": "system", "content": system}, {"role": "user", "content": message}]
        tok = self._tokenizer
        model = self._model
        text = tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = tok([text], return_tensors="pt")
        out = model.generate(
            **inputs,
            max_new_tokens=int(os.getenv("MAX_NEW_TOKENS", "320")),
            do_sample=True,
            temperature=float(os.getenv("TEMPERATURE", "0.65")),
            top_p=0.9,
            repetition_penalty=1.05,
        )
        generated = out[0][inputs.input_ids.shape[1]:]
        return tok.decode(generated, skip_special_tokens=True).strip()

    async def execute_task(self, task: dict[str, Any]) -> str:
        payload = json.loads(task.get("payload") or "{}")
        if task["type"] == "command":
            command = payload.get("command", task.get("title", ""))
            return await self.chat(
                "Analise esta instrução do operador. Produza um plano curto, execute apenas preparação que não exija ações externas e diga quais ações precisam de aprovação antes de serem feitas. Instrução: " + command
            )
        return await self.chat("Execute logicamente esta tarefa e retorne um resumo: " + task.get("title", ""))

    async def discover_leads(self, query: str, niche: str, location: str, limit: int) -> list[dict[str, Any]]:
        q = " ".join(x for x in [query, niche, location] if x).strip()
        results = await self._ddg_search(q, max(limit * 2, 8))
        saved: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in results:
            if len(saved) >= limit:
                break
            url = item.get("url", "")
            if not url or url in seen:
                continue
            seen.add(url)
            domain = urlparse(url).netloc.replace("www.", "")
            title = item.get("title") or domain
            snippet = item.get("snippet", "")
            score = self._score_lead(title, snippet, url)
            lead = {
                "id": str(uuid.uuid4()),
                "name": title[:280],
                "url": url[:1500],
                "niche": niche or query,
                "contact": "",
                "score": score,
                "stage": "Novo",
                "notes": snippet[:3000],
            }
            self._save_lead(lead)
            saved.append(lead)
        return saved

    async def _ddg_search(self, query: str, limit: int) -> list[dict[str, str]]:
        headers = {"User-Agent": "Mozilla/5.0 (compatible; 007AIAgent/0.3; +https://huggingface.co/)"}
        async with httpx.AsyncClient(timeout=18, headers=headers, follow_redirects=True) as client:
            r = await client.get("https://html.duckduckgo.com/html/", params={"q": query})
            r.raise_for_status()
        soup = BeautifulSoup(r.text, "html.parser")
        out = []
        for result in soup.select(".result"):
            a = result.select_one(".result__a")
            if not a:
                continue
            href = a.get("href", "")
            snippet_el = result.select_one(".result__snippet")
            out.append({
                "title": a.get_text(" ", strip=True),
                "url": href,
                "snippet": snippet_el.get_text(" ", strip=True) if snippet_el else "",
            })
            if len(out) >= limit:
                break
        return out

    def _score_lead(self, title: str, snippet: str, url: str) -> int:
        text = f"{title} {snippet} {url}".lower()
        score = 55
        if any(x in text for x in ["instagram", "facebook", "linktree"]):
            score += 8
        if any(x in text for x in ["whatsapp", "contato", "loja", "store", "serviços", "services"]):
            score += 7
        if any(x in text for x in ["github", "wikipedia", "youtube"]):
            score -= 18
        return max(0, min(100, score))

    def _save_lead(self, lead: dict[str, Any]):
        now = time.time()
        with self._db() as conn:
            existing = conn.execute("SELECT id FROM leads WHERE url=?", (lead["url"],)).fetchone()
            if existing:
                conn.execute(
                    "UPDATE leads SET name=?, niche=?, score=?, notes=?, updated_at=? WHERE id=?",
                    (lead["name"], lead["niche"], lead["score"], lead["notes"], now, existing["id"]),
                )
                lead["id"] = existing["id"]
            else:
                conn.execute(
                    "INSERT INTO leads(id,name,url,niche,contact,score,stage,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (lead["id"], lead["name"], lead["url"], lead["niche"], lead["contact"], lead["score"], lead["stage"], lead["notes"], now, now),
                )
            conn.commit()

    async def draft_outreach(self, lead: dict[str, Any], service: str, goal: str) -> str:
        prompt = f"""
Crie uma abordagem comercial curta e personalizada, sem pressão e sem spam.
Lead: {lead.get('name')}
Site: {lead.get('url') or 'não informado'}
Nicho: {lead.get('niche') or 'não informado'}
Observações públicas: {lead.get('notes') or 'nenhuma'}
Serviço oferecido: {service}
Objetivo: {goal}
Não afirme que viu algo que não esteja nas observações. Não invente nome de pessoa, faturamento ou problema.
Entregue apenas o texto da mensagem, em português do Brasil.
""".strip()
        return await self.chat(prompt)
