---
title: Cloud Support AI
emoji: 💬
colorFrom: gray
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# Cloud Support AI

Bounded text generation for authorized Cloud applications. Runs Qwen locally on the free CPU tier. No browser, payment, shell, Discord or database tools are exposed to the model. Conversations are supplied per request and are not stored by this service.

`POST /api/cloud-ai/generate` requires a short-lived ES256 permit issued by the Cloud backend and bound to the complete request body. Public keys are retrieved only from the configured Cloud origin. Enabling a Space does not grant any tenant access; authorization remains in the Manager and Cloud database.

The free Space may sleep or have a cold start. Requests are bounded and unavailable inference leaves ticket handling with the human team.
