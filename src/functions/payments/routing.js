"use strict";
function checkoutProvider(settings) {
  const value = settings.get('checkout_provider');
  return ['imap', 'manual', 'magnuspay', 'wyvpay'].includes(value) ? value : (settings.get('pay_imap_enabled') === true ? 'imap' : 'manual');
}
module.exports = { checkoutProvider };
