"use strict";

// Uma transição persistente por carrinho. O mesmo caminho atende o gateway,
// avisos bancários e a liberação manual; editar o painel é repetível após restart.
const { withKeyLock, mapLimit } = require("../asyncLocks.js");

function isApproved(cart) {
  return Boolean(cart?.approvalId) || /^approved(?:_|$)/.test(String(cart?.status || ""));
}

function createCartFinalizer({ carts, products, sales, recordSale, deliver, now = Date.now, log = console }) {
  if (!carts?.get || !carts?.set || typeof deliver !== "function") throw new TypeError("Dependências do checkout inválidas.");

  function saleExists(transactionId) {
    if (!transactionId || !sales?.get) return false;
    return Boolean(sales.get(`tx_${transactionId}`));
  }

  function ensureSale(cartId, cart) {
    if (cart.approvalOrigin === "manual" || cart.saleRecorded === true) return cart;
    const transactionId = String(cart.transactionId || "");
    if (!transactionId) {
      log.error(`[CART ${cartId}] Aprovação automática sem transactionId; venda precisa de conferência.`);
      return cart;
    }
    try {
      const registered = recordSale({
        tipo: "compra",
        produtoId: cart.productId,
        produtoNome: products?.get?.(`${cart.productId}.titulo`) || cart.productId,
        plano: cart.planLabel || cart.selectedPlan || null,
        valor: Number(cart.valor),
        buyerId: cart.buyerId,
        transactionId,
        metodo: cart.paymentMethod,
      });
      if (registered || saleExists(transactionId)) {
        const updated = { ...cart, saleRecorded: true };
        carts.set(cartId, updated);
        return updated;
      }
      log.error(`[CART ${cartId}] Pagamento confirmado, mas registro da venda falhou; nova tentativa ocorrerá no próximo ciclo.`);
    } catch (error) {
      log.error(`[CART ${cartId}] Erro ao registrar venda:`, error);
    }
    return cart;
  }

  async function approve({ cartId, method, actorId = "", reason = "", transactionId = "", receiptId = "" }) {
    const id = String(cartId || "");
    return withKeyLock(`cart:${id}`, async () => {
      const cart = carts.get(id);
      if (!cart?.productId || !cart?.buyerId) return { ok: false, reason: "missing" };
      if (isApproved(cart)) {
        ensureSale(id, cart);
        return { ok: true, newlyApproved: false, cart: carts.get(id) };
      }
      if (cart.status !== "pending_manual") return { ok: false, reason: "not_pending", status: cart.status };
      if (!["manual", "magnuspay", "wyvpay", "imap"].includes(method)) return { ok: false, reason: "method" };
      if (method === "manual" && !actorId) return { ok: false, reason: "actor" };
      if (method !== "manual" && cart.paymentMethod !== method) return { ok: false, reason: "method_changed" };
      if (method === "manual" && Number(cart.paymentExpiresAt || 0) > 0 && Number(cart.paymentExpiresAt) < now()) {
        return { ok: false, reason: "expired" };
      }
      if (method !== "manual" && (!transactionId || String(cart.transactionId) !== String(transactionId))) {
        return { ok: false, reason: "transaction_changed" };
      }
      const approvedAt = now();
      const approvalId = method === "manual" ? `manual:${id}` : `${method}:${transactionId}`;
      const updated = {
        ...cart,
        status: method === "manual" ? "approved_manual_sem_pagamento" : `approved_${method}`,
        approvalId,
        approvalOrigin: method,
        approvedBy: method === "manual" ? String(actorId) : method,
        approvedAt,
        approvedMotivo: method === "manual" ? String(reason || "Não informado").slice(0, 500) : undefined,
        approvedSemPagamento: method === "manual",
        paymentReceiptId: receiptId || cart.paymentReceiptId || undefined,
        approvalAudit: {
          id: approvalId,
          actorId: method === "manual" ? String(actorId) : method,
          origin: method,
          at: approvedAt,
          productId: cart.productId,
          plan: cart.planLabel || cart.selectedPlan || "",
          buyerId: cart.buyerId,
          amount: Number(cart.valor || 0),
          reason: method === "manual" ? String(reason || "Não informado").slice(0, 500) : "gateway",
          transactionId: String(cart.transactionId || ""),
        },
        deliveryPending: true,
        deliveryState: "pending",
        saleRecorded: method === "manual",
      };
      carts.set(id, updated);
      ensureSale(id, updated);
      return { ok: true, newlyApproved: true, cart: carts.get(id) };
    });
  }

  async function deliverApproved(cartId, client) {
    const id = String(cartId || "");
    return withKeyLock(`cart:${id}`, async () => {
      let cart = carts.get(id);
      if (!cart || !isApproved(cart)) return { ok: false, reason: "not_approved" };
      cart = ensureSale(id, cart);
      if (cart.deliveryPending === false && cart.deliveryState === "ready_for_setup") return { ok: true, alreadyDelivered: true };
      try {
        const done = await deliver(id, cart, client);
        if (!done) throw new Error("Painel do carrinho não pôde ser atualizado.");
        carts.set(id, { ...carts.get(id), deliveryPending: false, deliveryState: "ready_for_setup", deliveryError: "", deliveredAt: now() });
        return { ok: true, delivered: true };
      } catch (error) {
        carts.set(id, { ...carts.get(id), deliveryPending: true, deliveryState: "pending", deliveryError: String(error?.message || error).slice(0, 300), deliveryAttemptAt: now() });
        log.error(`[CART ${id}] Falha ao preparar entrega; será retomada:`, error);
        return { ok: false, reason: "delivery_failed", error };
      }
    });
  }

  async function finalize(input, client) {
    const approval = await approve(input);
    if (!approval.ok) return approval;
    const delivery = await deliverApproved(input.cartId, client);
    return { ...approval, delivery };
  }

  return { approve, deliverApproved, finalize, isApproved, ensureSale };
}

let singleton;
function getService() {
  if (singleton) return singleton;
  const { carrinhos, produto, vendas } = require("../databases.js");
  const { registrarVenda } = require("../vendas.js");
  singleton = createCartFinalizer({
    carts: carrinhos, products: produto, sales: vendas, recordSale: registrarVenda,
    deliver: async (cartId, cart, client) => {
      if (!client) throw new Error("Discord ainda não está pronto.");
      const channel = await client.channels.fetch(cartId);
      if (!channel?.messages?.fetch) throw new Error("Tópico do carrinho não está disponível.");
      let message = cart.paymentMessageId ? await channel.messages.fetch(cart.paymentMessageId).catch(() => null) : null;
      if (!message) {
        const messages = await channel.messages.fetch({ limit: 50 });
        message = [...messages.values()].find(item => item.author?.id === client.user?.id && item.components?.length);
      }
      if (!message) throw new Error("Mensagem do carrinho não encontrada.");
      const { compraAprovada } = require("../../events/interactionCreate/compras.js");
      return compraAprovada(message, cart.productId, cart.buyerId, client, { channel });
    },
  });
  return singleton;
}

let sweepRunning = false;
async function sweep(client) {
  if (sweepRunning) return;
  sweepRunning = true;
  try {
    const { carrinhos } = require("../databases.js");
    const service = getService();
    const rows = (carrinhos.all() || []).filter(row => row?.data && (service.isApproved(row.data) || (row.data.status === "pending_manual" && ["magnuspay", "wyvpay"].includes(row.data.paymentMethod))));
    await mapLimit(rows, 3, async row => {
      const id = String(row.ID || row.id || "");
      const cart = carrinhos.get(id);
      if (!cart) return;
      if (service.isApproved(cart)) {
        if (cart.deliveryPending !== false || cart.deliveryState !== "ready_for_setup" || (cart.approvalOrigin !== "manual" && cart.saleRecorded !== true)) await service.deliverApproved(id, client);
        return;
      }
      if (!cart.transactionId || Number(cart.paymentCheckedAt || 0) > Date.now() - 25000) return;
      carrinhos.set(id, { ...cart, paymentCheckedAt: Date.now() });
      try {
        const gateway = cart.paymentMethod === "magnuspay" ? require("./magnuspay.js") : require("./wyvpay.js");
        const result = cart.paymentMethod === "magnuspay" ? await gateway.checkPayment(cart.transactionId) : await gateway.checkPixStatus(cart.transactionId);
        if (result.paid) await service.finalize({ cartId: id, method: cart.paymentMethod, transactionId: cart.transactionId }, client);
        else if (result.failed) {
          await withKeyLock(`cart:${id}`, async () => {
            const latest = carrinhos.get(id);
            if (latest?.status === "pending_manual" && latest.transactionId === cart.transactionId) carrinhos.set(id, { ...latest, status: "failed", paymentFailure: String(result.status || result.reason || "gateway_failed").slice(0, 100) });
          });
        }
      } catch (error) {
        console.error(`[CART ${id}] Falha ao consultar ${cart.paymentMethod}:`, error);
      }
    });
  } finally { sweepRunning = false; }
}

module.exports = { createCartFinalizer, getService, sweep, isApproved };
