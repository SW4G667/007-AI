const { SafeJsonDatabase: JsonDatabase } = require("./safeDatabase.js");
const path = require("path");
const dbPath = (name) => path.resolve(__dirname, "..", "..", "databases", name);
 
const produto = new JsonDatabase({ databasePath: dbPath("produtos.json") });
const carrinhos = new JsonDatabase({ databasePath: dbPath("carrinhos.json") });
const geral = new JsonDatabase({ databasePath: dbPath("config.json") });
const apps = new JsonDatabase({ databasePath: dbPath("Apps.json") });
const appsuser = new JsonDatabase({ databasePath: dbPath("AppsUsers.json") });
const infoapps = new JsonDatabase({ databasePath: dbPath("InfoApps.json") });
const expiracao = new JsonDatabase({ databasePath: dbPath("Expiracao.json") });
const perms = new JsonDatabase({ databasePath: dbPath("Perms.json") });
const freeplan = new JsonDatabase({ databasePath: dbPath("freeplan.json") });
// Ledger interno de vendas/renovações concluídas (usado pelo /extrato) e de
// saques já efetuados (usado para calcular o saldo disponível).
const vendas = new JsonDatabase({ databasePath: dbPath("vendas.json") });
const saques = new JsonDatabase({ databasePath: dbPath("saques.json") });


module.exports = {
  produto,
  carrinhos,
  geral,
  apps,
  freeplan,
  appsuser,
  infoapps,
  expiracao,
  perms,
  vendas,
  saques,
}
