"use strict";
module.exports = {
  name: 'clientReady', once: true,
  async execute(client) {
    const lifecycle = require('../../functions/subscriptionLifecycle').getService();
    const renewals = require('../../functions/payments/renewals').getService();
    const run = () => Promise.allSettled([lifecycle.sweep(client), renewals.sweep(client)]);
    await run();
    const timer = setInterval(run, 15000);
    timer.unref?.();
  },
};
