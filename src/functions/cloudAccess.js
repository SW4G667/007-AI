"use strict";

// Compatibilidade: clientes antigos não possuem override e continuam com o
// padrão global. Um override booleano pertence à aplicação e sobrevive ao
// reinício do Manager no registro InfoApps.json.
function resolveCloudEnabled(appInfo, globalEnabled = false) {
  if (appInfo && typeof appInfo.cloudEnabled === "boolean") return appInfo.cloudEnabled;
  if (appInfo && typeof appInfo.cloud_enabled === "boolean") return appInfo.cloud_enabled;
  return globalEnabled === true;
}

module.exports = { resolveCloudEnabled };
