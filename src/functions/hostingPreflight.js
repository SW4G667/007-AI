"use strict";

// A failed preflight happens before a bot is uploaded. Retrying only transient
// failures here cannot duplicate a deployment or charge the customer again.
function statusOf(error) {
  return Number(error?.statusCode || error?.status || 0);
}

function isTransient(error) {
  const status = statusOf(error);
  const code = String(error?.code || "").toUpperCase();
  return error?.transient === true ||
    [500, 502, 503, 504, 520, 521, 522, 523, 524].includes(status) ||
    ["HOST_PROVIDER_TIMEOUT", "HOST_PROVIDER_UNAVAILABLE", "SFTP_CONNECT_TIMEOUT",
      "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND"].includes(code);
}

async function checkSlotsWithRetry(slots, language, preflight, { pause = (ms) => new Promise(resolve => setTimeout(resolve, ms)), delayMs = 650 } = {}) {
  const first = await preflight(slots, language);
  if (first.some(check => check.ok)) return first;
  const retryable = first.filter(check => !check.ok && isTransient(check.error));
  if (!retryable.length) return first;
  await pause(delayMs);
  const second = await preflight(retryable.map(check => check.slot), language);
  const replacements = new Map(second.map(check => [`${check.slot?.provider}:${check.slot?.slot}`, check]));
  return first.map(check => replacements.get(`${check.slot?.provider}:${check.slot?.slot}`) || check);
}

function preflightFailure(checks, provider) {
  const failures = (checks || []).filter(check => !check.ok && check.error);
  if (!failures.length) return null;
  const waf = failures.find(check => check.error?.code === "HOST_PROVIDER_WAF_BLOCKED");
  if (waf) return Object.assign(waf.error, { noRemoteWrite: true });
  const denied = failures.find(check => [401, 403].includes(statusOf(check.error)));
  if (denied) {
    return Object.assign(new Error("A credencial Client API da hospedagem não tem acesso ao painel configurado."), {
      code: "HOST_CLIENT_API_DENIED",
      status: statusOf(denied.error),
      provider,
      noRemoteWrite: true,
    });
  }
  const transport = failures.find(check => ["HOST_FILE_TRANSPORT_UNAVAILABLE", "HOST_FILE_TRANSPORT_MISSING"].includes(String(check.error?.code || "")));
  if (transport) return Object.assign(transport.error, { noRemoteWrite: true });
  const capacity = failures.find(check => String(check.error?.code || "") === "HOST_CAPACITY_EXCEEDED");
  if (capacity) return Object.assign(capacity.error, { noRemoteWrite: true });
  const selected = failures.find(check => !isTransient(check.error))?.error || failures[0].error;
  return Object.assign(selected, { noRemoteWrite: true });
}

function requireHostingSelection({ chosen, appId, preflightError, lastError, providerErrors = [], remoteWriteAttempted = false }) {
  if (chosen && appId) return;
  const summary = providerErrors.join(" | ").slice(0, 1500);
  const error = new Error(`Falha no deploy pela hospedagem.${summary ? ` ${summary}` : ""}`);
  const cause = preflightError || lastError;
  error.code = cause?.code || "HOST_DEPLOY_FAILED";
  error.status = cause?.status || cause?.statusCode;
  // These fixed-size codes let support distinguish a blocked file API from
  // an unreachable SFTP port without carrying provider responses or secrets.
  error.fileApiCode = cause?.fileApiCode;
  error.fileApiStatus = cause?.fileApiStatus;
  error.transportCode = cause?.transportCode;
  error.provider = cause?.provider;
  error.noRemoteWrite = cause?.noRemoteWrite === true && !remoteWriteAttempted;
  throw error;
}

module.exports = { checkSlotsWithRetry, preflightFailure, requireHostingSelection, isTransient };
