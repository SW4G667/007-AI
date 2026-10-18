"use strict";
const fetch = require('node-fetch');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { getProxyForUrl } = require('proxy-from-env');

// node-fetch v2 ignora HTTPS_PROXY/NO_PROXY. Respeitar a rede configurada
// permite o mesmo diagnóstico em runtime local e na hospedagem.
module.exports = function providerFetch(url, options = {}) {
  const proxy = getProxyForUrl(String(url));
  return fetch(url, proxy && !options.agent
    ? { ...options, agent: new HttpsProxyAgent(proxy) }
    : options);
};
