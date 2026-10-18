"use strict";
module.exports = { name: 'clientReady', once: true, async execute(client) {
  const imap = require('../../functions/payments/imapReceipts');
  const carts = require('../../functions/payments/cartFinalization');
  const run = async () => {
    const outcomes = await Promise.allSettled([imap.sweep(client), carts.sweep(client)]);
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'rejected') console.error(`[CHECKOUT SWEEP ${index === 0 ? 'IMAP' : 'GATEWAY'}]`, outcome.reason);
    });
  };
  await run();
  const timer = setInterval(run, 30000);
  timer.unref?.();
} };
