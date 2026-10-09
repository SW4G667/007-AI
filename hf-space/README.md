---
title: 007 AI Agent Runtime
emoji: 🤖
colorFrom: purple
colorTo: gray
sdk: gradio
app_file: space_entry.py
pinned: false
---

# 007 Platform V6 Runtime

Private execution runtime used by the Vercel workspace.

## V6

- ZeroGPU-aware process entry point: `space_entry.py`, serving the FastAPI platform from `main_v12.py`;
- real active model: local Qwen (no external provider is presented as connected without a connector);
- configurable workspace and agent profiles;
- persistent job queue with plan → execute → verify state;
- restart recovery, cancel/retry and notifications;
- real Chromium preview with persistent storage state;
- mobile/desktop human takeover controls for manual login/2FA/CAPTCHA interaction;
- user-entered manual browser text is not sent to the model or audit logs;
- real CRM and Google Maps research preserved from the previous runtime;
- encrypted e-mail app-password connector plus IMAP inbox headers;
- encrypted GitHub token connector with repository/branch/file/PR operations;
- MagnusPay PIX creation/check plus HMAC webhook validation and idempotency;
- SSE updates for jobs and notifications;
- redacted audit log and correlation IDs;
- project/file bundle functionality preserved.

## Security boundary

`AGENT_CONTROL_TOKEN` protects private runtime APIs. Vercel keeps that token server-side. User/workspace multi-tenancy is **not** claimed in owner-only mode; it becomes available only after the dedicated Supabase schema/RLS migration is activated.

## Required secrets / variables

- `AGENT_CONTROL_TOKEN`
- `DASHBOARD_ORIGINS`
- `LOCAL_MODEL`
- `MAX_NEW_TOKENS`
- `TEMPERATURE`
- `VAULT_SECRET` (recommended)
- `AGENT_DB_PATH` (optional)
- `BROWSER_DATA_DIR` (optional)

GitHub, e-mail and MagnusPay account credentials are configured through encrypted runtime connectors and are never returned in plaintext.
