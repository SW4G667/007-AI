"use strict";

/**
 * Integração VexoPay (https://www.vexopay.com.br)
 * Documentação: https://www.vexopay.com.br/docs
 * Autenticação: headers "ci" (client_id) e "cs" (client_secret)
 *
 * Este módulo cria cobranças PIX dinâmicas e permite consultar/monitorar
 * o status automaticamente, sem depender de aprovação manual.
 */

const _config = require("../../../databases/config.json");

const VEXOPAY_API_BASE = "https://www.vexopay.com.br/api";

const VEXOPAY_ERROR_MESSAGES = {
  400: "Parâmetros inválidos ou ausentes.",
  401: "Credenciais (ci/cs) inválidas.",
  403: "Conta suspensa ou IP bloqueado.",
  404: "Recurso não encontrado.",
  409: "Conflito de estado.",
  428: "Reautenticação obrigatória (PIN).",
  429: "Rate limit excedido. Tente novamente em instantes.",
  500: "Erro interno do servidor da VexoPay.",
  502: "Erro com o processador de pagamento da VexoPay.",
};

function getCredentials() {
  const clientId =
    _config.vexopay_client_id || process.env.VEXOPAY_CLIENT_ID || "";
  const clientSecret =
    _config.vexopay_client_secret || process.env.VEXOPAY_CLIENT_SECRET || "";
  return { clientId: String(clientId).trim(), clientSecret: String(clientSecret).trim() };
}

function isConfigured() {
  const { clientId, clientSecret } = getCredentials();
  return Boolean(clientId && clientSecret);
}

// Erros de rede/timeout que valem uma nova tentativa automática
// ("This operation was aborted" acontece quando a conexão trava/expira
// no meio do caminho — geralmente é passageiro e uma nova tentativa resolve).
function isRetryableFetchError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    err?.name === "AbortError" ||
    msg.includes("operation was aborted") ||
    msg.includes("aborted") ||
    msg.includes("fetch failed") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("socket hang up") ||
    msg.includes("headers timeout") ||
    msg.includes("other side closed")
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Timeout por tentativa (ms). A API costuma responder rápido; 20s já é
// bastante folga sem deixar o usuário esperando demais em caso de travamento.
const VEXOPAY_TIMEOUT_MS = 20 * 1000;
const VEXOPAY_MAX_ATTEMPTS = 3;

async function vexopayRequest(method, path, { body, params } = {}) {
  const { clientId, clientSecret } = getCredentials();
  if (!clientId || !clientSecret) {
    throw new Error(
      "Credenciais da VexoPay não configuradas. Adicione \"vexopay_client_id\" e \"vexopay_client_secret\" em databases/config.json."
    );
  }

  let url = `${VEXOPAY_API_BASE}${path}`;
  if (params) {
    const qs = new URLSearchParams(params).toString();
    url += `?${qs}`;
  }

  let lastErr;

  for (let attempt = 1; attempt <= VEXOPAY_MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), VEXOPAY_TIMEOUT_MS);

    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          ci: clientId,
          cs: clientSecret,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "BotManager/1.0 (+https://vexopay.com.br)",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeoutId);
      lastErr = err;

      if (isRetryableFetchError(err) && attempt < VEXOPAY_MAX_ATTEMPTS) {
        console.warn(
          `[VexoPay] Tentativa ${attempt}/${VEXOPAY_MAX_ATTEMPTS} falhou (${err.message}). Tentando novamente...`
        );
        await sleep(500 * attempt);
        continue;
      }

      throw new Error(`Falha de conexão com a API VexoPay: ${err.message}`);
    }
    clearTimeout(timeoutId);

    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`Resposta inválida da API VexoPay: ${text.slice(0, 200)}`);
    }

    if (!res.ok) {
      // 429 (rate limit) e 5xx também valem retry automático
      if ((res.status === 429 || res.status >= 500) && attempt < VEXOPAY_MAX_ATTEMPTS) {
        console.warn(
          `[VexoPay] Tentativa ${attempt}/${VEXOPAY_MAX_ATTEMPTS} retornou HTTP ${res.status}. Tentando novamente...`
        );
        await sleep(700 * attempt);
        continue;
      }

      const friendly = VEXOPAY_ERROR_MESSAGES[res.status];
      const apiError = data && (data.error || data.message);
      throw new Error(`Erro na API VexoPay: ${apiError || friendly || `HTTP ${res.status}`}`);
    }

    if (data && data.success === false) {
      throw new Error(`Erro na API VexoPay: ${data.error || data.message || "Erro desconhecido"}`);
    }

    return data;
  }

  throw new Error(`Falha de conexão com a API VexoPay: ${lastErr?.message || "erro desconhecido"}`);
}

/**
 * Cria uma cobrança PIX dinâmica (POST /gateway/pix-create).
 * payerName/payerDocument não precisam ser verídicos — servem só para preencher a cobrança.
 */
async function createPixCharge({ amount, payerName, payerDocument, description } = {}) {
  const value = Number(amount);
  if (!(value >= 2)) {
    throw new Error("Valor mínimo para cobrança VexoPay é R$ 2,00.");
  }

  const payerDocumentClean = String(payerDocument || "").replace(/\D/g, "") || "00000000000";

  const body = {
    amount: value,
    payerName: payerName || "Cliente",
    payerDocument: payerDocumentClean,
  };
  if (description) body.description = String(description).slice(0, 120);

  const data = await vexopayRequest("POST", "/gateway/pix-create", { body });
  const d = (data && data.data) || {};

  return {
    transactionId: d.transactionId,
    qrCodeBase64: d.qrCodeBase64 || null,
    qrCodeUrl: d.qrCodeUrl || null,
    copyPaste: d.copyPaste || null,
    paymentLink: d.paymentLink || null,
    status: d.status || "pending",
    amount: d.amount ?? value,
    fee: d.fee ?? 0,
    netAmount: d.netAmount ?? null,
    expiresAt: d.expiresAt || null,
    raw: data,
  };
}

/**
 * Consulta o status de uma cobrança (GET /gateway/pix-status).
 */
async function checkPixStatus(transactionId) {
  const data = await vexopayRequest("GET", "/gateway/pix-status", {
    params: { transactionId },
  });
  const d = (data && data.data) || {};
  const status = String(d.status || "pending").toLowerCase();

  return {
    paid: status === "paid",
    failed: status === "failed" || status === "expired",
    status,
    transactionId: d.transactionId || transactionId,
    amount: d.amount,
    fee: d.fee,
    netAmount: d.netAmount,
    payerName: d.payerName,
    createdAt: d.createdAt,
    raw: data,
  };
}

/**
 * Consulta o saldo da conta VexoPay (GET /gateway/balance).
 */
async function getBalance() {
  const data = await vexopayRequest("GET", "/gateway/balance");
  const d = (data && data.data) || {};
  return {
    balance: Number(d.balance || 0),
    totalReceived: Number(d.totalReceived || 0),
    totalWithdrawn: Number(d.totalWithdrawn || 0),
    totalFees: Number(d.totalFees || 0),
    transactionsCount: Number(d.transactionsCount || 0),
    currency: d.currency || "BRL",
    raw: data,
  };
}

/**
 * Monitora uma cobrança PIX em segundo plano com intervalo progressivo,
 * e aprova automaticamente assim que o pagamento cair na conta VexoPay
 * (sem precisar de nenhuma aprovação manual).
 *
 * onPaid(result)    -> chamado quando o pagamento é confirmado
 * onExpired(result) -> chamado quando expira/falha ou estoura o tempo máximo
 * onError(err)      -> chamado quando uma consulta individual falha (não para o loop)
 *
 * Retorna uma função `cancel()` para parar o monitoramento manualmente.
 */
function monitorPixTransaction(
  transactionId,
  { onPaid, onExpired, onError, maxMs = 15 * 60 * 1000 } = {}
) {
  const startedAt = Date.now();
  let cancelled = false;
  let timer = null;

  function intervalFor(elapsed) {
    if (elapsed < 2 * 60 * 1000) return 10 * 1000; // 0-2min: a cada 10s
    if (elapsed < 5 * 60 * 1000) return 15 * 1000; // 2-5min: a cada 15s
    return 30 * 1000; // 5min+: a cada 30s
  }

  async function tick() {
    if (cancelled) return;
    const elapsed = Date.now() - startedAt;

    if (elapsed >= maxMs) {
      try {
        await onExpired?.({ reason: "timeout" });
      } catch (err) {
        console.error("[VexoPay] Erro no callback onExpired:", err);
      }
      return;
    }

    try {
      const result = await checkPixStatus(transactionId);

      if (result.paid) {
        try {
          await onPaid?.(result);
        } catch (err) {
          console.error("[VexoPay] Erro no callback onPaid:", err);
        }
        return;
      }

      if (result.failed) {
        try {
          await onExpired?.(result);
        } catch (err) {
          console.error("[VexoPay] Erro no callback onExpired:", err);
        }
        return;
      }
    } catch (err) {
      console.error(`[VexoPay] Erro ao consultar status de ${transactionId}:`, err.message);
      try {
        await onError?.(err);
      } catch {}
    }

    if (!cancelled) {
      timer = setTimeout(tick, intervalFor(elapsed));
    }
  }

  timer = setTimeout(tick, intervalFor(0));

  return function cancel() {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };
}

module.exports = {
  VEXOPAY_API_BASE,
  isConfigured,
  getCredentials,
  createPixCharge,
  checkPixStatus,
  getBalance,
  monitorPixTransaction,
};