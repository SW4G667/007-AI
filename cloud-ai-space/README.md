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

Bounded text generation for authorized Cloud applications. Uses the Qwen model pool of the existing running Space, mounted at `/cloud-support`. No browser, payment, shell, Discord or database tools are exposed to the model. Conversation context is supplied per request; no history is written to the database or disk. Successful results are cached in memory for up to three minutes to support safe retries.

`POST /api/cloud-ai/generate` requires a short-lived ES256 permit issued by the Cloud backend and bound to the complete request body. Public keys are retrieved only from the configured Cloud origin. Enabling a Space does not grant any tenant access; authorization remains in the Manager and Cloud database.

The existing Space may have a cold start or become unavailable. Requests are bounded and unavailable inference leaves ticket handling with the human team.
