"use strict";

// A central de clientes e as vitrines podem compartilhar o mesmo canal. IDs
// persistidos de versões antigas também podem apontar para outra mensagem.
// Identificar os botões da central antes de editar/apagar evita que uma rotina
// de vitrine substitua acidentalmente o painel de gerenciamento.
function componentIds(message) {
  const ids = new Set();
  const visit = (component) => {
    if (!component || typeof component !== "object") return;
    const id = component.customId || component.custom_id || component.data?.custom_id;
    if (id) ids.add(String(id));
    for (const child of component.components || []) visit(child);
  };
  for (const component of message?.components || []) visit(component);
  return ids;
}

function isCommandsPanelMessage(message) {
  const ids = componentIds(message);
  return ids.has("apps_open_user_apps") &&
    (ids.has("public_renovar") || ids.has("public_resgatar_key"));
}

function isProtectedCommandsPanel(message, channelId, settings) {
  if (!message?.id) return false;
  if (isCommandsPanelMessage(message)) return true;
  return String(settings?.get?.("canal_comandos_channel_id") || "") === String(channelId || "") &&
    String(settings?.get?.("canal_comandos_msg_id") || "") === String(message.id);
}

module.exports = { componentIds, isCommandsPanelMessage, isProtectedCommandsPanel };
