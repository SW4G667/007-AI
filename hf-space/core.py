from __future__ import annotations

import asyncio
import json
import os
import re
import sqlite3
import time
import uuid
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import httpx
from bs4 import BeautifulSoup


RESEARCH_INTENT = re.compile(
    r"\b(pesquis|procur|encontr|busc|achar|ache|lead|cliente|oportunidade|prospect|negócio|empresa)\w*\b",
    re.I,
)
EXTERNAL_ACTION = re.compile(
    r"\b(enviar|mandar mensagem|publicar|postar|pagar|comprar|assinar|contrato|transferir|excluir|criar conta|cadastrar)\b",
    re.I,
)


class AgentCore:
    def __init__(self, db_path: str):
        self.db_path = db_path
        # 1.5B is materially better than the old 0.5B while remaining realistic for a free Space.
        self.model_name = os.getenv("LOCAL_MODEL", "Qwen/Qwen2.5-1.5B-Instruct")
        self.model_loaded = False
        self._tokenizer = None
        self._model = None
        self._model_lock = asyncio.Lock()

    def _db(self):
        conn = sqlite3.connect(self.db_path, check_same_thread=False, timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=10000")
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

        self._tokenizer = AutoTokenizer.from_pretrained(
            self.model_name, trust_remote_code=True
        )
        self._model = AutoModelForCausalLM.from_pretrained(
            self.model_name,
            torch_dtype="auto",
            device_map="auto",
            low_cpu_mem_usage=True,
            trust_remote_code=True,
        )
        self._model.eval()
        self.model_loaded = True

    def _memory_context(self) -> str:
        try:
            with self._db() as conn:
                rows = conn.execute(
                    "SELECT key,value FROM memory ORDER BY updated_at DESC LIMIT 18"
                ).fetchall()
        except sqlite3.Error:
            return ""
        if not rows:
            return ""
        clean: list[str] = []
        for row in rows:
            key = str(row["key"] or "").strip()
            value = str(row["value"] or "").strip()
            if key and value and key != "agent_system_prompt":
                clean.append(f"- {key}: {value[:700]}")
        return "\n".join(clean)

    def _custom_system_prompt(self) -> str:
        try:
            with self._db() as conn:
                row = conn.execute(
                    "SELECT value FROM memory WHERE key='agent_system_prompt'"
                ).fetchone()
                if row and str(row["value"] or "").strip():
                    return str(row["value"]).strip()[:8000]
        except sqlite3.Error:
            pass
        return ""

    def default_system(self) -> str:
        custom = self._custom_system_prompt()
        base = (
            "Você é o 007 AI Agent, um operador comercial e de prospecção. "
            "Seu trabalho é agir de forma útil: pesquisar oportunidades públicas, organizar leads, analisar sites, "
            "qualificar prospects, criar propostas, rascunhos e follow-ups e manter o CRM organizado. "
            "Quando uma ferramenta já está disponível, não diga genericamente que não consegue fazer a tarefa: "
            "explique o que foi executado e o próximo passo. Não invente dados ou contatos. "
            "O navegador local do Space lê páginas públicas; navegação interativa depende de um navegador remoto conectado. "
            "E-mail e outros canais podem executar mensagens apenas quando o conector correspondente estiver configurado "
            "e houver aprovação humana explícita. Não faça spam, disparos em massa, pagamentos, contratos ou ações irreversíveis. "
            "Criação de contas só pode ocorrer em serviços que permitam a idade do operador e nunca deve contornar CAPTCHA, "
            "verificação, consentimento ou regras da plataforma. Responda em português do Brasil, com objetividade e iniciativa."
        )
        memory = self._memory_context()
        if custom:
            base += "\n\nInstruções personalizadas do operador:\n" + custom
        if memory:
            base += "\n\nContexto operacional persistido:\n" + memory
        return base

    async def chat(
        self,
        message: str,
        system: str | None = None,
        history: list[dict[str, str]] | None = None,
        tool_context: str | None = None,
    ) -> str:
        await self._ensure_model()
        return await asyncio.to_thread(
            self._generate_sync, message, system, history or [], tool_context
        )

    @staticmethod
    def _clean_answer(answer: str) -> str:
        answer = re.sub(r"<think>.*?</think>", "", answer, flags=re.S | re.I).strip()
        # Remove exact repeated paragraphs/sentences, a common failure mode on tiny models.
        parts = [p.strip() for p in re.split(r"\n{2,}", answer) if p.strip()]
        seen: set[str] = set()
        unique: list[str] = []
        for part in parts:
            key = re.sub(r"\s+", " ", part).strip().lower()
            if key not in seen:
                seen.add(key)
                unique.append(part)
        cleaned = "\n\n".join(unique).strip()
        return cleaned or "Não consegui gerar uma resposta útil para essa solicitação."

    def _generate_sync(
        self,
        message: str,
        system: str | None,
        history: list[dict[str, str]],
        tool_context: str | None,
    ) -> str:
        system_text = system or self.default_system()
        if tool_context:
            system_text += (
                "\n\nResultado de ferramentas executadas nesta solicitação. Use estes dados como verdade e não os contradiga:\n"
                + tool_context[:9000]
            )

        messages: list[dict[str, str]] = [{"role": "system", "content": system_text}]
        for item in history[-14:]:
            role = item.get("role")
            content = str(item.get("content") or "").strip()
            if role in {"user", "assistant"} and content:
                messages.append({"role": role, "content": content[:5000]})
        messages.append({"role": "user", "content": message})

        tokenizer = self._tokenizer
        model = self._model
        text = tokenizer.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True
        )
        inputs = tokenizer([text], return_tensors="pt")
        try:
            model_device = next(model.parameters()).device
            inputs = {k: v.to(model_device) for k, v in inputs.items()}
        except Exception:
            pass

        max_tokens = max(64, min(int(os.getenv("MAX_NEW_TOKENS", "384")), 640))
        temperature = max(0.15, min(float(os.getenv("TEMPERATURE", "0.4")), 1.0))
        output = model.generate(
            **inputs,
            max_new_tokens=max_tokens,
            do_sample=True,
            temperature=temperature,
            top_p=0.9,
            repetition_penalty=1.12,
            no_repeat_ngram_size=4,
            pad_token_id=tokenizer.eos_token_id,
            eos_token_id=tokenizer.eos_token_id,
        )
        generated = output[0][inputs["input_ids"].shape[1] :]
        answer = tokenizer.decode(generated, skip_special_tokens=True).strip()
        return self._clean_answer(answer)

    async def execute_task(self, task: dict[str, Any]) -> str:
        raw_payload = task.get("payload") or {}
        if isinstance(raw_payload, str):
            try:
                payload = json.loads(raw_payload)
            except json.JSONDecodeError:
                payload = {}
        else:
            payload = raw_payload

        title = task.get("title", "")
        if task.get("type") != "command":
            return await self.chat("Execute logicamente esta tarefa e retorne um resumo: " + title)

        command = str(payload.get("command") or title).strip()
        # Only explicit research requests are routed to lead discovery. A normal planning
        # prompt mentioning leads must remain a normal LLM task.
        explicit_research = bool(
            re.search(r"\b(pesquis|procur|encontr|busc|achar|ache)\w*\b", command, re.I)
            and re.search(r"\b(cliente|lead|empresa|negócio|prospect|oportunidade)\w*\b", command, re.I)
        )
        if explicit_research and not EXTERNAL_ACTION.search(command):
            leads = await self.discover_leads(command, "", "", 6)
            if leads:
                compact = [
                    {"name": x["name"], "url": x["url"], "score": x["score"]}
                    for x in leads[:6]
                ]
                return json.dumps(
                    {
                        "executed": "public_lead_research",
                        "count": len(compact),
                        "leads": compact,
                        "next": "Revise os leads no CRM e gere abordagens individualizadas para os relevantes.",
                    },
                    ensure_ascii=False,
                )

        return await self.chat(
            "Analise e execute mentalmente esta instrução do operador. Faça tudo que for seguro e possível com o contexto disponível. "
            "Se a instrução pedir pesquisa pública, sugira usar a busca de leads; se pedir envio externo, prepare o material e indique "
            "que o conector e a aprovação são necessários. Instrução: " + command
        )

    @staticmethod
    def _clean_result_url(href: str) -> str:
        href = (href or "").strip()
        if not href:
            return ""
        if href.startswith("//"):
            href = "https:" + href
        parsed = urlparse(href)
        if "duckduckgo.com" in parsed.netloc and parsed.path.startswith("/l/"):
            target = parse_qs(parsed.query).get("uddg", [""])[0]
            if target:
                href = unquote(target)
        parsed = urlparse(href)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            return ""
        return href

    async def discover_leads(
        self, query: str, niche: str, location: str, limit: int
    ) -> list[dict[str, Any]]:
        search_query = " ".join(x for x in [query, niche, location] if x).strip()
        if not search_query:
            return []
        results = await self._ddg_search(search_query, max(limit * 3, 10))
        saved: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in results:
            if len(saved) >= limit:
                break
            url = self._clean_result_url(item.get("url", ""))
            if not url or url in seen:
                continue
            seen.add(url)
            domain = urlparse(url).netloc.lower().removeprefix("www.")
            if not domain or domain.endswith("duckduckgo.com"):
                continue
            title = (item.get("title") or domain).strip()
            snippet = (item.get("snippet") or "").strip()
            score = self._score_lead(title, snippet, url)
            lead = {
                "id": str(uuid.uuid4()),
                "name": title[:280],
                "url": url[:1500],
                "niche": (niche or query)[:300],
                "contact": "",
                "score": score,
                "stage": "Novo",
                "notes": snippet[:3000],
            }
            self._save_lead(lead)
            saved.append(lead)
        return saved

    async def _ddg_search(self, query: str, limit: int) -> list[dict[str, str]]:
        headers = {
            "User-Agent": "Mozilla/5.0 (compatible; 007AIAgent/0.7; +https://huggingface.co/)"
        }
        async with httpx.AsyncClient(
            timeout=20, headers=headers, follow_redirects=True
        ) as client:
            response = await client.get(
                "https://html.duckduckgo.com/html/", params={"q": query}
            )
            response.raise_for_status()
        soup = BeautifulSoup(response.text, "html.parser")
        out: list[dict[str, str]] = []
        for result in soup.select(".result"):
            anchor = result.select_one(".result__a")
            if not anchor:
                continue
            href = self._clean_result_url(anchor.get("href", ""))
            if not href:
                continue
            snippet_el = result.select_one(".result__snippet")
            out.append(
                {
                    "title": anchor.get_text(" ", strip=True),
                    "url": href,
                    "snippet": snippet_el.get_text(" ", strip=True) if snippet_el else "",
                }
            )
            if len(out) >= limit:
                break
        return out

    def _score_lead(self, title: str, snippet: str, url: str) -> int:
        text = f"{title} {snippet} {url}".lower()
        score = 55
        if any(x in text for x in ["instagram", "facebook", "linktree"]):
            score += 5
        if any(
            x in text
            for x in ["whatsapp", "contato", "contact", "loja", "store", "serviços", "services"]
        ):
            score += 10
        if any(x in text for x in ["github", "wikipedia", "youtube", "pinterest"]):
            score -= 20
        if any(x in text for x in ["oficial", "empresa", "agência", "agency", "shop"]):
            score += 5
        return max(0, min(100, score))

    def _save_lead(self, lead: dict[str, Any]):
        now = time.time()
        with self._db() as conn:
            existing = conn.execute(
                "SELECT id FROM leads WHERE url=?", (lead["url"],)
            ).fetchone()
            if existing:
                conn.execute(
                    "UPDATE leads SET name=?, niche=?, score=?, notes=?, updated_at=? WHERE id=?",
                    (
                        lead["name"],
                        lead["niche"],
                        lead["score"],
                        lead["notes"],
                        now,
                        existing["id"],
                    ),
                )
                lead["id"] = existing["id"]
            else:
                conn.execute(
                    "INSERT INTO leads(id,name,url,niche,contact,score,stage,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (
                        lead["id"],
                        lead["name"],
                        lead["url"],
                        lead["niche"],
                        lead["contact"],
                        lead["score"],
                        lead["stage"],
                        lead["notes"],
                        now,
                        now,
                    ),
                )
            conn.commit()

    async def draft_outreach(
        self, lead: dict[str, Any], service: str, goal: str
    ) -> str:
        prompt = f"""
Crie uma abordagem comercial curta, humana e personalizada para contato individual.
Lead: {lead.get('name')}
Site: {lead.get('url') or 'não informado'}
Nicho: {lead.get('niche') or 'não informado'}
Observações públicas: {lead.get('notes') or 'nenhuma'}
Serviço oferecido: {service}
Objetivo: {goal}
Regras: não invente nome de pessoa, faturamento ou problema; não afirme ter visto algo que não esteja nas observações; não prometa resultado garantido; não use pressão ou spam. Entregue somente o texto da mensagem em português do Brasil.
""".strip()
        return await self.chat(prompt)
