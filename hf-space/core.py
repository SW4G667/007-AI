from __future__ import annotations

import asyncio
import json
import os
import re
import sqlite3
import time
import uuid
from typing import Any
from urllib.parse import parse_qs, quote_plus, unquote, urlparse

import httpx
from bs4 import BeautifulSoup


EXTERNAL_ACTION = re.compile(
    r"\b(enviar|mandar mensagem|publicar|postar|pagar|comprar|assinar|contrato|transferir|excluir|criar conta|cadastrar)\b",
    re.I,
)


class AgentCore:
    def __init__(self, db_path: str):
        self.db_path = db_path
        self.model_name = os.getenv("LOCAL_MODEL", "Qwen/Qwen2.5-3B-Instruct")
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

        self._tokenizer = AutoTokenizer.from_pretrained(self.model_name, trust_remote_code=True)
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
        items: list[str] = []
        for row in rows:
            key = str(row["key"] or "").strip()
            value = str(row["value"] or "").strip()
            if key and value and key != "agent_system_prompt":
                items.append(f"- {key}: {value[:700]}")
        return "\n".join(items)

    def _custom_system_prompt(self) -> str:
        try:
            with self._db() as conn:
                row = conn.execute(
                    "SELECT value FROM memory WHERE key='agent_system_prompt'"
                ).fetchone()
            return str(row["value"]).strip()[:8000] if row and row["value"] else ""
        except sqlite3.Error:
            return ""

    def default_system(self) -> str:
        base = (
            "Seu nome exato é 007 AI Agent. Nunca se apresente como outra agência, empresa, personagem ou operador. "
            "Você é um agente comercial conectado às ferramentas deste sistema. Seu trabalho é agir: pesquisar oportunidades "
            "em páginas públicas, salvar e qualificar leads no CRM, analisar sites, organizar tarefas, criar propostas, "
            "rascunhos e follow-ups e orientar o próximo passo. Quando o contexto de ferramenta disser que uma pesquisa foi "
            "executada, reconheça que ela foi executada; jamais diga que não tem internet ou CRM se a ferramenta acabou de usar "
            "esses recursos. Não invente nomes, contatos, problemas ou resultados. Não prometa venda garantida. "
            "O navegador público consegue pesquisar, abrir páginas, seguir links e extrair texto. Login, cliques e formulários "
            "exigem um navegador remoto quando ele estiver conectado. E-mail pode ser enviado individualmente somente quando o "
            "conector estiver configurado e o rascunho tiver aprovação humana explícita. Não faça spam, disparos em massa, "
            "pagamentos, contratos ou ações irreversíveis automaticamente. Criação de contas só pode ocorrer em serviços que "
            "permitam a idade do operador e nunca pode contornar CAPTCHA, verificação, consentimento ou regras da plataforma. "
            "Responda em português do Brasil, de forma útil, concreta e sem repetir frases."
        )
        custom = self._custom_system_prompt()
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
        parts = [p.strip() for p in re.split(r"\n{2,}", answer) if p.strip()]
        seen: set[str] = set()
        unique: list[str] = []
        for part in parts:
            key = re.sub(r"\s+", " ", part).strip().lower()
            if key not in seen:
                seen.add(key)
                unique.append(part)
        return "\n\n".join(unique).strip() or "Não consegui gerar uma resposta útil para essa solicitação."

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
                "\n\nRESULTADO DE FERRAMENTAS DESTA SOLICITAÇÃO. Estes dados são reais dentro do sistema; "
                "use-os e não contradiga sua existência:\n" + tool_context[:10000]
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
        text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = tokenizer([text], return_tensors="pt")
        try:
            model_device = next(model.parameters()).device
            inputs = {k: v.to(model_device) for k, v in inputs.items()}
        except Exception:
            pass

        output = model.generate(
            **inputs,
            max_new_tokens=max(80, min(int(os.getenv("MAX_NEW_TOKENS", "448")), 700)),
            do_sample=True,
            temperature=max(0.1, min(float(os.getenv("TEMPERATURE", "0.32")), 0.9)),
            top_p=0.9,
            repetition_penalty=1.13,
            no_repeat_ngram_size=4,
            pad_token_id=tokenizer.eos_token_id,
            eos_token_id=tokenizer.eos_token_id,
        )
        generated = output[0][inputs["input_ids"].shape[1] :]
        return self._clean_answer(tokenizer.decode(generated, skip_special_tokens=True).strip())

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
        explicit_research = bool(
            re.search(r"\b(pesquis|procur|encontr|busc|achar|ache)\w*\b", command, re.I)
            and re.search(r"\b(cliente|lead|empresa|negócio|prospect|oportunidade)\w*\b", command, re.I)
        )
        if explicit_research and not EXTERNAL_ACTION.search(command):
            leads = await self.discover_leads(command, "", "", 6)
            compact = [
                {"name": x["name"], "url": x["url"], "score": x["score"]}
                for x in leads[:6]
            ]
            return json.dumps(
                {
                    "executed": "public_lead_research",
                    "count": len(compact),
                    "leads": compact,
                    "next": "Revise os leads no CRM e gere abordagens individualizadas para os relevantes."
                    if compact
                    else "A pesquisa pública foi executada, mas não retornou leads úteis. Tente um nicho ou local mais específico.",
                },
                ensure_ascii=False,
            )

        return await self.chat(
            "Analise esta instrução e faça tudo que for seguro com as ferramentas disponíveis. Se pedir pesquisa pública, "
            "oriente o uso da pesquisa/CRM; se pedir envio externo, prepare o material e explique qual conector e aprovação "
            "são necessários. Instrução: " + command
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

    @staticmethod
    def _normalize_search_query(query: str, niche: str, location: str) -> str:
        raw = " ".join(x for x in [query, niche, location] if x).strip()
        if not raw:
            return ""
        text = re.sub(
            r"\b(encontre|encontrar|pesquise|pesquisar|procure|procurar|busque|buscar|ache|achar|salve|salvar|os|as|melhores|no|na|meu|minha|crm|públicos?|publicos?|clientes?|leads?)\b",
            " ",
            raw,
            flags=re.I,
        )
        text = re.sub(r"\b\d+\b", " ", text)
        text = re.sub(r"\s+", " ", text).strip(" ,.-")
        # Keep the intent but bias toward actual businesses/contactable pages rather than tutorials.
        if re.search(r"cria[cç][aã]o de sites?|site profissional|website", raw, re.I):
            loc = location or ("Brasil" if re.search(r"\bbrasil\b", raw, re.I) else "")
            return f"pequenas empresas lojas serviços {loc} contato".strip()
        return text or raw

    async def discover_leads(
        self, query: str, niche: str, location: str, limit: int
    ) -> list[dict[str, Any]]:
        primary = self._normalize_search_query(query, niche, location)
        if not primary:
            return []
        loc = location or ("Brasil" if re.search(r"\bbrasil\b", query, re.I) else "")
        candidates = [
            primary,
            f"{primary} empresa contato",
            f"lojas serviços {loc} contato".strip(),
        ]
        results: list[dict[str, str]] = []
        seen_urls: set[str] = set()
        for q in candidates:
            if not q:
                continue
            for item in await self._search_web(q, max(limit * 3, 12)):
                url = self._clean_result_url(item.get("url", ""))
                if url and url not in seen_urls:
                    seen_urls.add(url)
                    results.append(item)
            if len(results) >= max(limit * 2, 8):
                break

        saved: list[dict[str, Any]] = []
        for item in results:
            if len(saved) >= limit:
                break
            url = self._clean_result_url(item.get("url", ""))
            if not url:
                continue
            domain = urlparse(url).netloc.lower().removeprefix("www.")
            if not domain or any(domain.endswith(x) for x in ["duckduckgo.com", "bing.com", "google.com"]):
                continue
            title = (item.get("title") or domain).strip()
            snippet = (item.get("snippet") or "").strip()
            score = self._score_lead(title, snippet, url)
            lead = {
                "id": str(uuid.uuid4()),
                "name": title[:280],
                "url": url[:1500],
                "niche": (niche or self._normalize_search_query(query, "", ""))[:300],
                "contact": "",
                "score": score,
                "stage": "Novo",
                "notes": snippet[:3000],
            }
            self._save_lead(lead)
            saved.append(lead)
        return saved

    async def _search_web(self, query: str, limit: int) -> list[dict[str, str]]:
        ddg = await self._ddg_search(query, limit)
        if len(ddg) >= min(4, limit):
            return ddg
        bing = await self._bing_search(query, limit)
        merged = ddg[:]
        seen = {self._clean_result_url(x.get("url", "")) for x in merged}
        for item in bing:
            url = self._clean_result_url(item.get("url", ""))
            if url and url not in seen:
                seen.add(url)
                merged.append(item)
            if len(merged) >= limit:
                break
        return merged

    async def _ddg_search(self, query: str, limit: int) -> list[dict[str, str]]:
        headers = {"User-Agent": "Mozilla/5.0 (compatible; 007AIAgent/0.8; +https://huggingface.co/)"}
        try:
            async with httpx.AsyncClient(timeout=20, headers=headers, follow_redirects=True) as client:
                response = await client.get("https://html.duckduckgo.com/html/", params={"q": query})
                response.raise_for_status()
        except Exception:
            return []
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
            out.append({
                "title": anchor.get_text(" ", strip=True),
                "url": href,
                "snippet": snippet_el.get_text(" ", strip=True) if snippet_el else "",
            })
            if len(out) >= limit:
                break
        return out

    async def _bing_search(self, query: str, limit: int) -> list[dict[str, str]]:
        headers = {
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
            "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.7",
        }
        try:
            async with httpx.AsyncClient(timeout=20, headers=headers, follow_redirects=True) as client:
                response = await client.get("https://www.bing.com/search", params={"q": query, "count": limit})
                response.raise_for_status()
        except Exception:
            return []
        soup = BeautifulSoup(response.text, "html.parser")
        out: list[dict[str, str]] = []
        for result in soup.select("li.b_algo"):
            anchor = result.select_one("h2 a")
            if not anchor:
                continue
            href = self._clean_result_url(anchor.get("href", ""))
            if not href:
                continue
            snippet_el = result.select_one(".b_caption p")
            out.append({
                "title": anchor.get_text(" ", strip=True),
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
            score += 5
        if any(x in text for x in ["whatsapp", "contato", "contact", "loja", "store", "serviços", "services"]):
            score += 10
        if any(x in text for x in ["github", "wikipedia", "youtube", "pinterest", "notícia", "news"]):
            score -= 20
        if any(x in text for x in ["oficial", "empresa", "agência", "agency", "shop"]):
            score += 5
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
