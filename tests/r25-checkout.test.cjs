"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createCartFinalizer } = require("../src/functions/payments/cartFinalization.js");

function db(initial = {}) {
  const rows = new Map(Object.entries(initial));
  return {
    get: key => rows.get(key),
    set: (key, value) => rows.set(key, structuredClone(value)),
    all: () => [...rows].map(([ID, data]) => ({ ID, data })),
  };
}

test("gateway e aprovação manual simultâneos finalizam um carrinho uma única vez", async () => {
  const carts = db({ topic: { productId: "sales", buyerId: "buyer", valor: 19.9, status: "pending_manual", paymentMethod: "magnuspay", transactionId: "tx123" } });
  const products = db({ "sales.titulo": "Vendas" });
  let sales = 0;
  let deliveries = 0;
  const service = createCartFinalizer({ carts, products, sales: db(), recordSale: () => { sales++; return true; }, deliver: async () => { deliveries++; return true; } });
  const results = await Promise.all([
    service.finalize({ cartId: "topic", method: "magnuspay", transactionId: "tx123" }, {}),
    service.finalize({ cartId: "topic", method: "manual", actorId: "admin", reason: "conferido" }, {}),
  ]);
  assert.equal(results.filter(result => result.newlyApproved).length, 1);
  assert.equal(deliveries, 1);
  assert.ok(sales <= 1);
  assert.equal(carts.get("topic").deliveryState, "ready_for_setup");
  assert.ok(carts.get("topic").approvalAudit.id);
});

test("entrega falha e pode ser retomada após uma nova tentativa", async () => {
  const carts = db({ topic: { productId: "robux", buyerId: "buyer", valor: 5, status: "pending_manual", paymentMethod: "wyvpay", transactionId: "tx456" } });
  let attempts = 0;
  const service = createCartFinalizer({ carts, products: db(), sales: db(), recordSale: () => true,
    deliver: async () => { attempts++; if (attempts === 1) throw new Error("Discord indisponível"); return true; },
    log: { error() {} } });
  const first = await service.finalize({ cartId: "topic", method: "wyvpay", transactionId: "tx456" }, {});
  assert.equal(first.delivery.ok, false);
  assert.equal(carts.get("topic").deliveryPending, true);
  const second = await service.deliverApproved("topic", {});
  assert.equal(second.ok, true);
  assert.equal(carts.get("topic").deliveryPending, false);
  assert.equal(attempts, 2);
});
