'use strict';
function validateServerIdentity(serverId, botId) {
  const guild = String(serverId || '').trim();
  if (!/^\d{15,22}$/.test(guild)) throw new Error('Informe o ID do servidor Discord onde a loja será usada.');
  if (guild === String(botId || '').trim()) throw new Error('O ID informado é o do bot. Copie o ID do servidor Discord, não o ID da aplicação.');
  return guild;
}
module.exports = { validateServerIdentity };
