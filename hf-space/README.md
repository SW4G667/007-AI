---
title: 007 AI Agent Runtime
emoji: 🤖
colorFrom: purple
colorTo: gray
sdk: gradio
sdk_version: 5.49.1
app_file: space_entry.py
pinned: false
---

# 007 AI Agent Runtime

Runtime do agente para Hugging Face Spaces usando o SDK Gradio gratuito. Ele oferece uma interface técnica e uma API FastAPI no mesmo processo.

## O que já funciona

- chat com modelo local pequeno (`Qwen/Qwen2.5-0.5B-Instruct` por padrão);
- fila de tarefas e worker em background;
- CRM em SQLite;
- prospecção e qualificação de leads a partir de páginas públicas;
- criação de rascunhos comerciais;
- fila de aprovações;
- memória simples;
- leitura de páginas públicas em modo seguro;
- API para o dashboard externo.

## Navegador

No Space gratuito o runtime usa `read-only-http`: consegue abrir e extrair texto de páginas públicas, mas não executa cliques, preenchimentos ou screenshots locais. Para navegação interativa, configure depois um serviço remoto usando:

- `REMOTE_BROWSER_URL`
- `REMOTE_BROWSER_TOKEN`

## Secrets / Variables recomendados

- `AGENT_CONTROL_TOKEN`: segredo obrigatório para o dashboard controlar a API externa.
- `DASHBOARD_ORIGINS`: domínio do dashboard, por exemplo `https://seu-dashboard.vercel.app`.
- `LOCAL_MODEL`: modelo local. Padrão: `Qwen/Qwen2.5-0.5B-Instruct`.
- `MAX_NEW_TOKENS`: padrão `320`.
- `TEMPERATURE`: padrão `0.65`.
- `AGENT_DB_PATH`: caminho do SQLite. Sem storage persistente, dados podem ser perdidos quando o Space reiniciar.

## Endpoints

- `GET /health`
- `POST /api/chat`
- `POST /api/agent/command`
- `GET /api/tasks`
- `POST /api/leads/discover`
- `GET /api/leads`
- `POST /api/leads`
- `POST /api/draft`
- `GET /api/approvals`
- `POST /api/approvals/{id}`
- `POST /api/browser/open`
- `POST /api/browser/action`
- `GET /api/memory`
- `POST /api/memory`

Todas as rotas de controle exigem `X-Agent-Token` quando usadas externamente. O `/health` é público.

## Segurança operacional

O agente pesquisa, organiza e prepara trabalho. Mensagens externas, preço final, pagamentos, contratos e ações irreversíveis devem permanecer sujeitos à aprovação humana.
