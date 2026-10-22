"use strict";

const { isApproved } = require("./payments/cartFinalization.js");

function validatePaidSetup(cart, userId, productId) {
  if (!cart || String(cart.buyerId || "") !== String(userId || "") ||
      String(cart.productId || "") !== String(productId || "")) {
    return { ok: false, reason: "order_missing" };
  }
  if (!isApproved(cart)) return { ok: false, reason: "payment_pending" };
  if (cart.hostedAppId || cart.hostingState === "deployed") {
    return { ok: false, reason: "already_deployed", appId: String(cart.hostedAppId || "") };
  }
  if (cart.hostingState === "deploying") {
    return { ok: false, reason: "review_required" };
  }
  // A failed deployment may have written files or started a process remotely.
  // Only preflight failures are safe for the customer to repeat unattended.
  if (cart.hostingState === "failed" && cart.hostingRetrySafe !== true) {
    return { ok: false, reason: "review_required" };
  }
  return { ok: true };
}

function afterHostingStart(cart) {
  return {
    ...cart,
    hostingState: "deploying",
    hostingRetrySafe: false,
    hostingStartedAt: Date.now(),
    hostingErrorCode: "",
  };
}

function afterHostingFailure(cart, error) {
  return {
    ...cart,
    hostingState: "failed",
    hostingRetrySafe: error?.noRemoteWrite === true && cart?.hostingState !== "deploying",
    hostingFailedAt: Date.now(),
    hostingErrorCode: String(error?.code || "HOST_DEPLOY_FAILED").replace(/[^A-Z0-9_]/gi, "").slice(0, 48),
  };
}

function afterHostingSuccess(cart, appId) {
  return {
    ...cart,
    hostingState: "deployed",
    hostingRetrySafe: false,
    hostedAppId: String(appId),
    hostedAt: Date.now(),
    hostingErrorCode: "",
  };
}

function hasCompleteHostingRecords({ appId, ownerId, orderChannelId, appMarker, userApps, appInfo, expiresAt }) {
  const id = String(appId || "");
  return Boolean(id &&
    String(appMarker || "") === id &&
    Array.isArray(userApps) && userApps.some(value => String(value) === id) &&
    String(appInfo?.id || "") === id &&
    String(appInfo?.cliente || "") === String(ownerId || "") &&
    String(appInfo?.orderChannelId || "") === String(orderChannelId || "") &&
    Number(expiresAt) > 0);
}

module.exports = { validatePaidSetup, afterHostingStart, afterHostingFailure, afterHostingSuccess, hasCompleteHostingRecords };
