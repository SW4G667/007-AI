---
title: 007 AI Agent Runtime
emoji: 🕵️
colorFrom: purple
colorTo: gray
sdk: docker
pinned: false
---

# 007 AI Agent Runtime

Backend do painel 007 AI Agent. Ele roda um modelo local pequeno por padrão (`Qwen/Qwen2.5-0.5B-Instruct`), mantém fila de tarefas/CRM em SQLite e disponibiliza um navegador Chromium headless controlável pela API.

## Variáveis recomendadas

- `AGENT_CONTROL_TOKEN`: segredo usado pelo dashboard no header `X-Agent-Token`.
- `DASHBOARD_ORIGINS`: origem do dashboard Vercel, por exemplo `https://seu-projeto.vercel.app`.
- `LOCAL_MODEL`: modelo local do Hugging Face. Padrão: `Qwen/Qwen2.5-0.5B-Instruct`.
- `AGENT_DB_PATH`: use `/data/agent.db` quando houver storage persistente.

## Endpoints principais

- `GET /health`
- `POST /chat`
- `POST /agent/command`
- `GET /tasks`
- `POST /leads/discover`
- `GET /leads`
- `POST /draft`
- `GET /approvals`
- `POST /browser/open`
- `POST /browser/action`

O runtime pesquisa, qualifica e prepara rascunhos. Mensagens externas, pagamentos, contratos e ações irreversíveis devem passar por aprovação.
