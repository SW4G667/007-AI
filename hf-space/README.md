---
title: 007 AI Agent Runtime
emoji: 🤖
colorFrom: purple
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# 007 AI Agent Runtime

Runtime Docker do 007 AI. O dashboard público fica no Vercel; este Space executa somente a API protegida do agente.

## Runtime atual

- FastAPI;
- modelo local configurável (`Qwen/Qwen2.5-3B-Instruct` no deploy atual);
- chat persistente e memória;
- pesquisa pública e CRM;
- fila de tarefas;
- Chromium/Playwright com preview por screenshot;
- configuração de e-mail via senha de aplicativo armazenada de forma criptografada;
- construtor de projetos para sites, bots e sistemas com entrega em ZIP;
- aprovações e logs;
- proteção contra hosts privados/SSRF;
- criação automatizada de contas, CAPTCHA, códigos de verificação, idade/KYC e documentos não é suportada.

## Secrets / Variables

- `AGENT_CONTROL_TOKEN`: segredo obrigatório para APIs privadas.
- `DASHBOARD_ORIGINS`: origem autorizada do dashboard.
- `LOCAL_MODEL`: modelo local.
- `MAX_NEW_TOKENS`: limite de resposta.
- `TEMPERATURE`: temperatura do modelo.
- `VAULT_SECRET`: opcional, chave usada para derivar a criptografia dos conectores.

## Endpoints principais

- `GET /health-v2`
- `POST /api/chat`
- `GET /api/chat/history`
- `POST /api/agent/command`
- `GET /api/tasks`
- `POST /api/leads/discover`
- `GET /api/leads`
- `GET /api/browser/state`
- `POST /api/browser/action`
- `GET /api/email/status`
- `POST /api/email/config`
- `POST /api/email/test`
- `GET /api/projects`
- `POST /api/projects/fast`
- `GET /api/projects/{id}/bundle`
- `GET /api/payments/status`

As rotas privadas exigem `X-Agent-Token`. O navegador pode pesquisar e analisar páginas públicas; ações externas importantes permanecem sujeitas a aprovação.
