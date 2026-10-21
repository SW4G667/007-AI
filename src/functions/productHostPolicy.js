"use strict";

// O produto canônico determina o destino. O runtime é o do código entregue,
// não o nome comercial ou a linguagem que se supõe instalada no painel.
function canonicalProfile(productId, product = {}) {
  const declared = String(product.profileKey || "").trim().toLowerCase();
  if (["sales", "robux"].includes(declared)) return declared;
  const id = String(productId || "").trim().toLowerCase();
  if (["valtrex-sallers", "safe-vendas"].includes(id)) return "sales";
  if (["valtrex-buxx", "safe-robux"].includes(id)) return "robux";
  return "";
}

function route(productId, product = {}, language) {
  const profile = canonicalProfile(productId, product);
  if (!profile) return null;
  const expectedLanguage = profile === "sales" ? "python" : "javascript";
  if (String(language || "").toLowerCase() !== expectedLanguage) {
    const error = new Error(`O produto ${profile === "sales" ? "Sallers" : "Buxx"} precisa do runtime ${expectedLanguage}; o ZIP enviado foi detectado como ${language || "desconhecido"}.`);
    error.code = "HOST_PRODUCT_RUNTIME_MISMATCH";
    throw error;
  }
  return { profile, provider: profile === "sales" ? "enzonic" : "xsystem", language: expectedLanguage };
}

module.exports = { canonicalProfile, route };
