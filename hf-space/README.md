---
title: 007 AI Agent Runtime
emoji: 🤖
colorFrom: purple
colorTo: gray
sdk: gradio
app_file: main_v8.py
pinned: false
---

# 007 AI Agent Runtime

O dashboard público fica no Vercel. Este Space executa a API protegida do agente usando a infraestrutura Gradio/ZeroGPU disponível na conta.

## Runtime atual — V2.5

- FastAPI iniciado por `main_v8.py`;
- chat persistente com múltiplas conversas;
- memória e configurações do agente;
- orquestração de ferramentas com execução antes da resposta do modelo;
- Chromium/Playwright com preview por screenshot durante a execução;
- pesquisa visual real no Google Maps;
- captura de fichas de negócios após o carregamento dinâmico do Maps;
- abertura automática das fichas encontradas para qualificação;
- detecção semântica do controle Website da própria ficha do Maps, evitando confundir links de suporte/conta do Google com o site do negócio;
- extração semântica de telefone público quando disponível;
- priorização de negócios em que nenhum site próprio aparece na ficha;
- persistência somente dos prospects qualificados no CRM;
- nenhum fallback genérico de Bing/DDG para uma solicitação de Google Maps;
- filtro contra tutoriais, artigos, diretórios, reels e coleções falsas;
- localização configurável; sem configuração, a primeira varredura usa São Paulo, SP;
- resposta determinística para resultados de prospecção, reduzindo latência e evitando recusas falsas;
- preenchimento e envio de formulários somente quando aprovados;
- handoff humano para CAPTCHA, idade, KYC/documentos, consentimento e outras verificações;
- e-mail via senha de aplicativo armazenada criptografada, com teste SMTP + IMAP;
- construtor de projetos para sites, bots e sistemas com entrega em ZIP;
- integração do construtor com o chat;
- PWA/mobile dashboard;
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
- `GET /health-v2`
- `POST /api/chat`
- `GET /api/chat/history`
- `GET /api/chat/sessions`
- `POST /api/chat/sessions`
- `POST /api/chat/sessions/{id}`
- `POST /api/chat/sessions/{id}/delete`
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
- `POST /api/projects`
- `GET /api/projects/{id}/bundle`
- `GET /api/payments/status`
