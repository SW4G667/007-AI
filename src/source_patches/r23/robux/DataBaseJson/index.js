const {
  JsonDatabase,
} = require("wio.db");
const fs = require('fs');
const path = require('path');
const templateEmojis = require('../FunctionEmojis/emojis.json');


const emojisPath = path.join(__dirname, 'emojis.json');
let emojisCache = null;
let lastEmojisLoad = 0;
const EMOJI_CACHE_TTL = 60000; 
// IDs antigos do template não são válidos para a aplicação do cliente. Somente
// emojis confirmados pela API desta aplicação podem entrar em componentes.
let verifiedEmojiIds = new Set();
const setVerifiedEmojiIds = data => {
  verifiedEmojiIds = new Set(Object.values(data || {}).map(value =>
    String(value || "").match(/^<a?:[A-Za-z0-9_]+:(\d+)>$/)?.[1]
  ).filter(Boolean));
};
const isVerifiedEmojiId = id => verifiedEmojiIds.has(String(id || ""));

const getEmojis = () => {
  const now = Date.now();
  
  if (!emojisCache || (now - lastEmojisLoad) > EMOJI_CACHE_TTL) {
    try {
      const fresh = JSON.parse(fs.readFileSync(emojisPath, 'utf8'));
      const shared = require('./emojis.json');
      for (const key of Object.keys(shared)) delete shared[key];
      for (const [key, value] of Object.entries(fresh)) {
        const id = String(value || '').match(/^<a?:[A-Za-z0-9_]+:(\d+)>$/)?.[1];
        // IDs de outra aplicação não podem ser usados em componentes. Enquanto
        // o upload do emoji correto não termina, o componente fica SEM emoji em
        // vez de trocar silenciosamente por Unicode genérico.
        shared[key] = id && !isVerifiedEmojiId(id) ? '' : value;
      }
      for (const item of templateEmojis) {
        if (!Object.prototype.hasOwnProperty.call(shared, item.name)) shared[item.name] = '';
      }
      emojisCache = shared;
      lastEmojisLoad = now;
    } catch {
      emojisCache = emojisCache || {};
    }
  }
  return emojisCache;
};


// O ZIP não distribui IDs da aplicação de origem. Até a sincronização terminar,
// o layout simplesmente omite o emoji. Isso evita os símbolos Unicode genéricos
// que deixavam o painel diferente do design configurado.

const EmojisHelper = {
  get: (name) => {
    const emojis = getEmojis();
    const value = String(emojis[name] || "");
    const match = value.match(/^<a?:[A-Za-z0-9_]+:(\d+)>$/);
    return match && isVerifiedEmojiId(match[1]) ? value : "";
  },
  getAll: () => getEmojis(),
  reload: () => {
    lastEmojisLoad = 0;
    return getEmojis();
  }
};

const produtos = new JsonDatabase({
  databasePath: "./DataBaseJson/produtos.json"
});

const buttons = new JsonDatabase({
  databasePath: "./DataBaseJson/buttons.json"
});

const carrinhos = new JsonDatabase({
  databasePath: "./DataBaseJson/carrinhos.json"
});

const pagamentos = new JsonDatabase({
  databasePath: "./DataBaseJson/pagamentos.json"
});

const pedidos = new JsonDatabase({
  databasePath: "./DataBaseJson/pedidos.json"
});

const estatisticas = new JsonDatabase({
  databasePath: "./DataBaseJson/estatisticas.json"
});

const configuracao = new JsonDatabase({
  databasePath: "./DataBaseJson/configuracao.json"
});

const tickets = new JsonDatabase({
  databasePath: "./DataBaseJson/tickets.json"
});

const perms = new JsonDatabase({
  databasePath: "./DataBaseJson/perms.json"
});

const msgsauto = new JsonDatabase({
  databasePath: "./DataBaseJson/msgsauto.json"
});

const entregaslog = new JsonDatabase({
  databasePath: "./DataBaseJson/entregaslog.json"
});
const SystemMod = new JsonDatabase({
  databasePath: "./DataBaseJson/SystemMod.json"
});
const Temporario = new JsonDatabase({
  databasePath: "./DataBaseJson/Temporario.json"
});
const Convites = new JsonDatabase({
  databasePath: "./DataBaseJson/Convites.json"
});
const GuildsInvites = new JsonDatabase({
  databasePath: "./DataBaseJson/GuildsInvites.json"
});
// Todos os consumidores usam a mesma leitura dinâmica. Assim os IDs criados
// para esta aplicação ficam disponíveis sem reiniciar os módulos já carregados.
const Emojis = EmojisHelper;
const refounds = new JsonDatabase({
  databasePath: "./DataBaseJson/refounds.json"
});
const Compras = new JsonDatabase({
  databasePath: "./DataBaseJson/Compras.json"
});
const BackupStorage = new JsonDatabase({
  databasePath: "./DataBaseJson/BackupStorage.json"
});

const autolock = new JsonDatabase({
  databasePath: "./DataBaseJson/autolock.json"
});

const configuracaorobux = new JsonDatabase({
  databasePath: "./DataBaseJson/configuracaorobux.json"
});

const mensagemrobux = new JsonDatabase({
  databasePath: "./DataBaseJson/mensagemrobux.json"
});

const carrinhosrobux = new JsonDatabase({
  databasePath: "./DataBaseJson/carrinhosrobux.json"
});

const sorteios = new JsonDatabase({
  databasePath: "./DataBaseJson/sorteios.json"
});

const sugestao = new JsonDatabase({
  databasePath: "./DataBaseJson/sugestao.json"
});

const transcript = new JsonDatabase({
  databasePath: "./DataBaseJson/transcript.json"
});

// Sanitize template IDs before any event handler builds a Discord component.
EmojisHelper.reload();

module.exports = {
  setVerifiedEmojiIds,
  isVerifiedEmojiId,
  produtos,
  buttons,
  carrinhos,
  pagamentos,
  pedidos,
  configuracao,
  estatisticas,
  GuildsInvites,
  tickets,
  perms,
  msgsauto,
  entregaslog,
  SystemMod,
  Temporario,
  Convites,
  Emojis,
  EmojisHelper,
  refounds,
  Compras,
  BackupStorage,
  autolock,
  configuracaorobux,
  mensagemrobux,
  carrinhosrobux,
  sorteios,
  sugestao,
  transcript
}
