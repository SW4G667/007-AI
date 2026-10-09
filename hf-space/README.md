---
title: 007 AI Agent Runtime
emoji: 🤖
colorFrom: purple
colorTo: gray
sdk: gradio
app_file: main_v11.py
pinned: false
---

# 007 AI Agent Runtime

O dashboard público fica no Vercel. Este Space executa a API protegida do agente usando a infraestrutura disponível na conta.

## Runtime atual — Agent Core V3.2 Local Team

- FastAPI iniciado por `main_v11.py`;
- arquitetura local-only: nenhuma API de ChatGPT/OpenAI, Claude/Anthropic, Kimi/Moonshot ou Gemini/Google é usada ou necessária;
- `007 Team` coordena quatro agentes locais nomeados: Atlas, Vega, Nova e Sentinel;
- todos os agentes usam o mesmo engine Qwen local no próprio runtime, cada um com especialização e identidade próprias;
- o retorno do chat inclui mensagens individuais da equipe (`team_messages`) para o escritório mostrar a participação de todos;
- `GET /api/team/pulse` gera pulsos autônomos baseados em estado real do CRM, tarefas e navegador, permitindo conversas internas sem fingir provedores externos;
- Agent Core tool-first: navegador, CRM e construtor são executados antes da resposta quando a tarefa exige;
- follow-ups contextuais como `procure mais`, `continue` e `novamente` reutilizam o objetivo anterior;
- pesquisas seguintes no Maps registram fichas já analisadas por conversa, inclusive negócios que possuem site, reduzindo loops e repetições;
- rotação de área/região nas continuações para procurar resultados realmente diferentes;
- níveis de esforço `fast`, `balanced`, `deep` e `max`, com limites para permanecer dentro da janela do proxy;
- erros recuperáveis retornam texto legível e estrutura estável, nunca `[object Object]`;
- chat persistente com múltiplas conversas;
- memória e configurações do agente;
- Chromium/Playwright com preview por screenshot durante a execução;
- pesquisa visual real no Google Maps;
- captura e abertura de fichas de negócios para qualificação;
- detecção semântica do controle Website da própria ficha do Maps;
- extração semântica de telefone público quando disponível;
- priorização e persistência de prospects sem site próprio visível;
- nenhum fallback genérico de Bing/DDG para solicitação de Google Maps;
- preenchimento e envio de formulários somente quando aprovados;
- handoff humano para CAPTCHA, idade, KYC/documentos, consentimento e outras verificações;
- e-mail via senha de aplicativo armazenada criptografada;
- construtor de projetos para sites, bots e sistemas com entrega em ZIP;
- proteção contra hosts privados/SSRF;
- nenhum bypass de CAPTCHA, idade, KYC, consentimento ou controles de segurança.

## Secrets / Variables

- `AGENT_CONTROL_TOKEN`: segredo obrigatório para APIs privadas.
- `DASHBOARD_ORIGINS`: origem autorizada do dashboard.
- `LOCAL_MODEL`: modelo local.
- `MAX_NEW_TOKENS`: limite de resposta.
- `TEMPERATURE`: temperatura do modelo.
- `VAULT_SECRET`: opcional, chave usada para derivar a criptografia dos conectores.

## Endpoints principais

- `GET /health`
- `POST /api/chat`
- `GET /api/models`
- `GET /api/team`
- `GET /api/team/pulse`
- `GET /api/chat/history`
- `GET /api/chat/sessions`
- `POST /api/chat/sessions`
- `POST /api/agent/command`
- `GET /api/tasks`
- `GET /api/leads`
- `GET /api/browser/state`
- `POST /api/browser/action`
- `GET /api/email/status`
- `POST /api/email/config`
- `POST /api/email/test`
- `GET /api/projects`
- `POST /api/projects`
- `GET /api/projects/{id}/bundle`
- `GET /api/payments/status`
