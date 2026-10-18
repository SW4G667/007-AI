"use strict";

/**
 * Integração WyvPay.
 *
 * A URL base e a chave são configuráveis porque a API pública da WyvPay não
 * foi encontrada na documentação disponível durante a migração. Por padrão,
 * o módulo usa as rotas compatíveis com o contrato que o projeto já usava:
 *   POST /gateway, POST /status, POST /cashout e GET /health.
 * Se a conta WyvPay usar outras rotas, ajuste wyvpay_api_base e as variáveis
 * WYVPAY_*_PATH sem alterar os fluxos de compras/renovações do bot.
 */
const _config = require("../../../databases/config.json");

const WYVPAY_API_BASE = String(process.env.WYVPAY_API_BASE || _config.wyvpay_api_base || "").trim().replace(/\/$/, "");
const WYVPAY_HEALTH_URL = String(process.env.WYVPAY_HEALTH_URL || _config.wyvpay_health_url || (WYVPAY_API_BASE ? `${WYVPAY_API_BASE}/health` : "")).trim();
const WYVPAY_CREATE_PATH = String(process.env.WYVPAY_CREATE_PATH || _config.wyvpay_create_path || "/gateway").trim();
const WYVPAY_STATUS_PATH = String(process.env.WYVPAY_STATUS_PATH || _config.wyvpay_status_path || "/status").trim();
const WYVPAY_CASHOUT_PATH = String(process.env.WYVPAY_CASHOUT_PATH || _config.wyvpay_cashout_path || "/cashout").trim();
const WYVPAY_ERROR_MESSAGES = {
  400: "Parâmetros inválidos, ausentes ou transação não encontrada.",
  401: "Chave de API da WyvPay ausente, inválida ou revogada.",
  403: "Acesso não autorizado pela WyvPay.",
  404: "Recurso não encontrado na WyvPay.",
  405: "Método HTTP não permitido pela WyvPay.",
  409: "Já existe uma operação em andamento para esta conta.",
  422: "Saldo insuficiente ou regra de negócio bloqueou a operação.",
  429: "Rate limit excedido. Tente novamente em instantes.",
  500: "Erro interno do servidor da WyvPay.",
  502: "Provedor de saque indisponível no momento.",
};

const DEFAULT_WITHDRAW_FAVORECIDO_NAME = "Loja";
const DEFAULT_WITHDRAW_FAVORECIDO_CPF = "04623170136";
const WYVPAY_PIX_KEY_TYPE_MAP = {
  cpf: "CPF", cnpj: "CNPJ", email: "EMAIL", telefone: "TELEFONE", phone: "TELEFONE",
  aleatoria: "EVP", random: "EVP", evp: "EVP",
};
function normalizePixKeyType(tipo) {
  const key = String(tipo || "").trim().toLowerCase();
  return WYVPAY_PIX_KEY_TYPE_MAP[key] || String(tipo || "").trim().toUpperCase();
}
function getCredentials() {
  const apiKey = _config.wyvpay_secret_key || _config.wyvpay_api_key || process.env.WYVPAY_SECRET_KEY || process.env.WYVPAY_API_KEY || "";
  return { apiKey: String(apiKey).trim(), secretKey: String(apiKey).trim() };
}
function isConfigured() {
  const { apiKey } = getCredentials();
  return Boolean(apiKey && WYVPAY_API_BASE);
}
function onlyDigits(value) { return String(value || "").replace(/\D/g, ""); }
function isRetryableFetchError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return err?.name === "AbortError" || msg.includes("aborted") || msg.includes("fetch failed") || msg.includes("econnreset") || msg.includes("etimedout") || msg.includes("socket hang up") || msg.includes("headers timeout") || msg.includes("other side closed");
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
const WYVPAY_TIMEOUT_MS = 20 * 1000;
const WYVPAY_MAX_ATTEMPTS = 3;
function apiUrl(pathname) {
  if (!WYVPAY_API_BASE) throw new Error("URL base da WyvPay não configurada. Adicione wyvpay_api_base em databases/config.json ou WYVPAY_API_BASE.");
  return `${WYVPAY_API_BASE}/${String(pathname || "").replace(/^\/+/, "")}`;
}

async function wyvpayRequest(method, pathname, { body } = {}) {
  const { apiKey } = getCredentials();
  if (!apiKey) throw new Error('Chave da WyvPay não configurada. Adicione "wyvpay_secret_key" em databases/config.json ou WYVPAY_SECRET_KEY.');
  const url = apiUrl(pathname);
  let lastErr;
  for (let attempt = 1; attempt <= WYVPAY_MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), WYVPAY_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeoutId);
      lastErr = err;
      if (isRetryableFetchError(err) && attempt < WYVPAY_MAX_ATTEMPTS) {
        console.warn(`[WyvPay] Tentativa ${attempt}/${WYVPAY_MAX_ATTEMPTS} falhou (${err.message}). Tentando novamente...`);
        await sleep(500 * attempt);
        continue;
      }
      throw new Error(`Falha de conexão com a API WyvPay: ${err.message}`);
    }
    clearTimeout(timeoutId);
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { throw new Error(`Resposta inválida da API WyvPay: ${text.slice(0, 200)}`); }
    if (!data || typeof data !== "object") data = {};
    if ((res.status === 429 || res.status >= 500) && attempt < WYVPAY_MAX_ATTEMPTS) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 700 * attempt;
      console.warn(`[WyvPay] HTTP ${res.status}; tentando novamente em ${waitMs}ms...`);
      await sleep(waitMs);
      continue;
    }
    return { status: res.status, data };
  }
  throw new Error(`Falha de conexão com a API WyvPay: ${lastErr?.message || "erro desconhecido"}`);
}

function nested(data, ...keys) {
  let value = data;
  for (const key of keys) value = value?.[key];
  return value;
}
function firstValue(data, keys) {
  for (const key of keys) {
    const value = key.split(".").reduce((acc, part) => acc?.[part], data);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
}

async function createPixCharge({ amount, payerName, payerDocument, payerEmail, description, externalReference, notificationUrl } = {}) {
  const value = Number(amount);
  if (!(value > 0)) throw new Error("Valor da cobrança deve ser maior que zero.");
  const body = {
    amount: Math.round(value * 100) / 100,
    method: "pix",
    client: { name: payerName || "Cliente", document: onlyDigits(payerDocument) || "00000000000" },
  };
  if (payerEmail) body.client.email = payerEmail;
  if (externalReference) body.external_reference = String(externalReference).slice(0, 120);
  if (notificationUrl) body.notification_url = notificationUrl;
  if (description) body.description = String(description).slice(0, 200);
  const { status, data } = await wyvpayRequest("POST", WYVPAY_CREATE_PATH, { body });
  if (status >= 400) throw new Error(`Erro na API WyvPay: ${data.message || data.error || WYVPAY_ERROR_MESSAGES[status] || `HTTP ${status}`}`);
  const transactionId = firstValue(data, ["idTransaction", "transactionId", "id", "data.idTransaction", "data.transactionId", "data.id", "transaction.id"]);
  const providerStatus = String(firstValue(data, ["status", "data.status", "transaction.status"]) || "").toLowerCase();
  if (["error", "failed", "rejected", "declined"].includes(providerStatus) || !transactionId) {
    throw new Error(`Erro na API WyvPay: ${data.message || "A WyvPay recusou a criação da cobrança."}`);
  }
  return {
    transactionId: String(transactionId),
    qrCodeBase64: firstValue(data, ["paymentCodeBase64", "qrCodeBase64", "qr_code_base64", "data.paymentCodeBase64", "data.qrCodeBase64"]),
    qrCodeUrl: firstValue(data, ["qrCodeUrl", "qr_code_url", "data.qrCodeUrl"]),
    copyPaste: firstValue(data, ["paymentCode", "copyPaste", "pixCode", "pix_copy_paste", "data.paymentCode", "data.copyPaste"]),
    paymentLink: firstValue(data, ["paymentLink", "payment_link", "data.paymentLink"]),
    status: "pending",
    amount: body.amount,
    fee: Number(firstValue(data, ["fee", "data.fee"]) || 0),
    netAmount: firstValue(data, ["netAmount", "net_amount", "data.netAmount"]),
    expiresAt: firstValue(data, ["expiresAt", "expires_at", "data.expiresAt"]),
    environment: firstValue(data, ["environment", "data.environment"]),
    raw: data,
  };
}

async function checkPixStatus(transactionId) {
  const { status, data } = await wyvpayRequest("POST", WYVPAY_STATUS_PATH, { body: { idtransaction: transactionId, transactionId } });
  if (status >= 400) throw new Error(`Erro na API WyvPay: ${data.error || data.message || WYVPAY_ERROR_MESSAGES[status] || `HTTP ${status}`}`);
  const rawStatus = String(firstValue(data, ["status", "data.status", "transaction.status"]) || "WAITING_FOR_APPROVAL").toUpperCase();
  const paid = ["PAID_OUT", "PAID", "APPROVED", "COMPLETED", "SUCCESS", "SUCCEEDED", "CONFIRMED"].includes(rawStatus);
  const failed = ["EXPIRED", "REFUNDED", "FAILED", "CANCELED", "CANCELLED", "REJECTED", "DECLINED"].includes(rawStatus);
  return { paid, failed, status: rawStatus, transactionId, raw: data };
}

async function requestCashout({ amount, keypix, tipoChave, name, cpf } = {}) {
  const value = Number(amount);
  if (!(value > 0)) throw new Error("Valor do saque deve ser maior que zero.");
  if (!keypix || !tipoChave) throw new Error("Informe a chave PIX e o tipo dela para solicitar o saque.");
  const body = { amount: Math.round(value * 100) / 100, name: name || DEFAULT_WITHDRAW_FAVORECIDO_NAME, cpf: onlyDigits(cpf) || DEFAULT_WITHDRAW_FAVORECIDO_CPF, keypix, tipo_chave: normalizePixKeyType(tipoChave) };
  const { status, data } = await wyvpayRequest("POST", WYVPAY_CASHOUT_PATH, { body });
  if (status >= 400 || data.success === false) {
    const message = data.message || WYVPAY_ERROR_MESSAGES[status] || `HTTP ${status}`;
    throw new Error(data.code ? `${message} (code: ${data.code})` : message);
  }
  return data;
}

async function getHealth() {
  if (!WYVPAY_HEALTH_URL) return false;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const { apiKey } = getCredentials();
    const res = await fetch(WYVPAY_HEALTH_URL, { headers: apiKey ? { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } : { Accept: "application/json" }, signal: controller.signal });
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : {}; } catch { return res.ok; }
    return Boolean(res.ok && (data?.ok === true || data?.success === true || data?.status === "ok"));
  } catch { return false; } finally { clearTimeout(timeoutId); }
}

function monitorPixTransaction(transactionId, { onPaid, onExpired, onError, maxMs = 15 * 60 * 1000 } = {}) {
  const startedAt = Date.now();
  let cancelled = false;
  let timer = null;
  function intervalFor(elapsed) { if (elapsed < 2 * 60 * 1000) return 10000; if (elapsed < 5 * 60 * 1000) return 15000; return 30000; }
  async function tick() {
    if (cancelled) return;
    const elapsed = Date.now() - startedAt;
    if (elapsed >= maxMs) { try { await onExpired?.({ reason: "timeout" }); } catch (err) { console.error("[WyvPay] Erro no callback onExpired:", err); } return; }
    try {
      const result = await checkPixStatus(transactionId);
      if (result.paid) { try { await onPaid?.(result); } catch (err) { console.error("[WyvPay] Erro no callback onPaid:", err); } return; }
      if (result.failed) { try { await onExpired?.(result); } catch (err) { console.error("[WyvPay] Erro no callback onExpired:", err); } return; }
    } catch (err) {
      console.error(`[WyvPay] Erro ao consultar status de ${transactionId}:`, err.message);
      try { await onError?.(err); } catch {}
    }
    if (!cancelled) timer = setTimeout(tick, intervalFor(elapsed));
  }
  timer = setTimeout(tick, intervalFor(0));
  return function cancel() { cancelled = true; if (timer) clearTimeout(timer); };
}

module.exports = {
  WYVPAY_API_BASE,
  DEFAULT_WITHDRAW_FAVORECIDO_NAME,
  DEFAULT_WITHDRAW_FAVORECIDO_CPF,
  isConfigured,
  getCredentials,
  createPixCharge,
  checkPixStatus,
  requestCashout,
  getHealth,
  monitorPixTransaction,
  normalizePixKeyType,
};
