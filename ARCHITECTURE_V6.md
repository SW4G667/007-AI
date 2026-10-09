# 007 Platform V6 — Audit and migration plan

## Audit of the current repository

The pre-V6 product is a static Vercel dashboard forwarding authenticated server-side requests to a Hugging Face Space. The Space owns a SQLite database, a local Qwen model, a Playwright Chromium session, a small background task worker and several progressively layered FastAPI modules (`app.py`, `main_v2.py` … `main_v11.py`).

### What is real and must be preserved

- Persistent SQLite chat, CRM leads, approvals, schedules, activity and tasks.
- Local Qwen inference through Transformers.
- Real browser navigation/screenshots with SSRF protections.
- Google Maps prospecting/qualification and CRM persistence from the existing V7–V10 layers.
- Encrypted e-mail app-password storage plus SMTP test/send.
- Project records with generated files and ZIP bundle delivery.
- Vercel server-side proxy keeping `AGENT_CONTROL_TOKEN` out of the browser.

### Critical problems found

1. **Deployment drift** — the production Vercel deployment was serving a different old UI bundle than the current repository.
2. **Layered monkey-patching** — `main_v11.py` imports and overrides routes from ten previous modules. This is fragile and obscures endpoint ownership.
3. **Synthetic office activity** — V11 creates rotating Atlas/Vega/Nova/Sentinel messages and exposes them as if they were independent collaborators. They are all profiles over the same local Qwen engine.
4. **Hard-coded team identity** — team name and agent names are embedded in frontend/backend.
5. **Single-user security model** — there is one control token and one SQLite scope. There is no end-user auth, workspace isolation or RLS.
6. **Single global browser context** — safe enough for the current owner-only mode, but not acceptable for multiuser isolation.
7. **Long synchronous requests** — chat and project work can occupy a HTTP request until completion. This caused timeout risk.
8. **No job cancellation lifecycle** — legacy tasks can retry, but active jobs have no proper stop/pause state.
9. **No realtime channel** — the UI relies on polling.
10. **MagnusPay is status-only** — the old endpoint explicitly reports live payments disabled.
11. **Supabase is not connected** — no Supabase variables or database integration exists in the current 007 deployment.
12. **GitHub product integration is absent** — the ChatGPT development connector is not the same as a connector available to the deployed product.
13. **No secure human-control bridge** — the browser can automate approved form actions, but the user cannot take over the rendered session from mobile.
14. **Dead/legacy surface area** — multiple historical UI bundles and runtime versions remain in the repo, which increases accidental regressions.

## V6 changes in this branch

### Runtime

- `main_v12.py` adds a non-destructive V6 platform layer over the proven runtime while data migration is staged.
- Configurable workspace name/icon/accent/autonomy.
- Configurable agent profiles with custom name, role, tools and instructions.
- UI-visible model identity is truthful: `Qwen` is the real active model; `AUTO` is a router, not a fake provider.
- Persistent `platform_jobs` + `job_steps` queue with planning → execution → verification states.
- Restart recovery, cancel, retry, pause-before-run and resume.
- Notifications and redacted audit log with correlation IDs.
- No synthetic agent-to-agent chatter in the main product contract.
- Lightweight SSE channel for job/notification updates.

### Browser

- Persistent Playwright storage state on runtime disk.
- Mobile/desktop viewport switching.
- Human takeover with coordinate taps, direct text input, keypresses and scrolling.
- Text typed by the user is not logged and is not passed to the model.
- Agent automation still refuses CAPTCHA/KYC/age-verification automation; takeover is for the human to perform those personal steps.

### Integrations

- GitHub REST connector: encrypted token, validation, repos, branches, file reads/writes, commits, PR creation, issues, pull requests and compare/diff.
- E-mail IMAP inbox read on top of the existing encrypted SMTP/app-password connector.
- MagnusPay: encrypted API key, real PIX creation, transaction check, signed webhook forwarding, HMAC validation and idempotent event records.
- Supabase migration prepared, but deliberately **not applied** to an unrelated project.

### Frontend

- Compact dashboard-first layout.
- Optional professional office visualization with stations rather than cartoon characters.
- Actual custom agent name + `Qwen` shown on stations.
- Right-side work panel on desktop; bottom sheet on mobile.
- Tabs: Chat / Activity / Browser / Tasks.
- Real task progress, grouped activity, CRM, projects, files, automations, integrations and notifications.
- Browser full page with mobile manual control and keyboard input.
- Command palette / global search.
- Workspace and agent editors connected to backend APIs.
- No login screen is rendered until real Supabase auth exists; this avoids a fake auth experience.

## Supabase activation boundary

`supabase/migrations/001_platform_v6.sql` provides a dedicated schema and RLS policies for:

- profiles;
- workspaces and members;
- private/shared conversations;
- messages;
- jobs and job steps;
- agents;
- projects/files;
- CRM leads;
- automations;
- integration metadata;
- notifications;
- audit logs.

Private conversations remain creator-only even for workspace admins unless the creator explicitly changes visibility to `SHARED_WITH_TEAM`.

This migration must only be applied to a dedicated 007 Supabase project after the project is chosen/created. Existing unrelated Supabase projects must not be modified implicitly.

## Remaining architecture migration after V6 foundation

Once Supabase is linked, move identity/workspace data first, then job metadata and files. Keep the local Qwen/Playwright worker as a private execution service. At that point browser contexts can be keyed by user/workspace and durable storage can move to Supabase Storage. The legacy `main_v2…v11` chain can then be flattened after equivalence tests prove no working research/CRM functionality was lost.

## 24/7 note

V6 makes jobs recoverable after process restarts and preserves browser storage state, but software cannot guarantee continuous 24/7 execution if the hosting provider suspends or sleeps the runtime. A true 24/7 SLA requires always-on compute or a separate always-on worker/queue service.
