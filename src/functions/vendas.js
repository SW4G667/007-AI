"use strict";

/**
 * Ledger de vendas/renovações e saques — usado pelo /extrato.
 *
 * Por que existe: o projeto não tinha nenhum registro persistente e
 * consultável de vendas (só um log em canal do Discord, que não dá pra
 * somar/filtrar por período). Este módulo grava cada venda/renovação
 * aprovada em `databases/vendas.json` e cada saque bem-sucedido em
 * `databases/saques.json`, e oferece funções prontas para montar o
 * extrato (totais, hoje, mês) e calcular o saldo disponível para saque.
 *
 * IMPORTANTE sobre "saldo disponível": a WyvPay não expõe (nesta
 * integração) um endpoint de consulta de saldo em tempo real — só criação
 * de cobrança, consulta de status e solicitação de saque. Por isso o
 * saldo é calculado internamente como:
 *
 *   saldo = soma(valor de todas as vendas registradas) - soma(saques concluídos)
 *
 * Ou seja, é um saldo baseado no que o PRÓPRIO bot registrou, não uma
 * consulta ao vivo à WyvPay. Vendas feitas ANTES desta atualização não
 * entram nessa soma (não existia registro pra elas).
 */

const { vendas, saques } = require("./databases.js");

function safeAll(db) {
  try {
    if (!db) return [];
    if (typeof db.all === "function") return db.all();
    return [];
  } catch {
    return [];
  }
}

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function randomSuffix() {
  return Math.random().toString(36).slice(2, 8);
}

/**
 * Registra uma venda/renovação aprovada. Idempotente por transactionId:
 * se já existir um registro com o mesmo transactionId, não duplica (evita
 * contar a mesma venda duas vezes caso o callback de pagamento dispare
 * mais de uma vez).
 *
 * @param {Object} params
 * @param {"compra"|"renovacao"} params.tipo
 * @param {string} params.produtoId
 * @param {string} params.produtoNome
 * @param {string} [params.plano] - rótulo do plano (ex: "Mensal")
 * @param {number} params.valor
 * @param {string} params.buyerId - ID Discord do comprador
 * @param {string} [params.transactionId] - ID da transação (WyvPay etc.)
 * @param {string} [params.metodo] - "wyvpay" | "pix_manual" | etc.
 * @returns {boolean} true se registrou, false se já existia ou falhou
 */
function registrarVenda({
  tipo,
  produtoId,
  produtoNome,
  plano = null,
  valor,
  buyerId,
  transactionId = null,
  metodo = "wyvpay",
} = {}) {
  try {
    const valorNum = toNumber(valor);
    if (!(valorNum > 0)) return false;

    // Idempotência: se já existe uma venda com esse transactionId, não duplica.
    if (transactionId) {
      const already = safeAll(vendas).some(
        (row) => String(row?.data?.transactionId || row?.value?.transactionId || "") === String(transactionId)
      );
      if (already) return false;
    }

    const key = transactionId ? `tx_${transactionId}` : `${Date.now()}_${randomSuffix()}`;

    vendas.set(key, {
      tipo: tipo || "compra",
      produtoId: produtoId || null,
      produtoNome: produtoNome || "Produto",
      plano,
      valor: valorNum,
      buyerId: buyerId || null,
      transactionId,
      metodo,
      data: Date.now(),
    });

    return true;
  } catch (err) {
    console.error("[VENDAS] Erro ao registrar venda:", err?.message || err);
    return false;
  }
}

/**
 * Registra um saque concluído com sucesso (debita do saldo disponível).
 */
function registrarSaque({ valor, chave, tipo, adminId, transactionId = null, status = "ok" } = {}) {
  try {
    const valorNum = toNumber(valor);
    if (!(valorNum > 0)) return false;

    const key = `${Date.now()}_${randomSuffix()}`;

    saques.set(key, {
      valor: valorNum,
      chave: chave || null,
      tipo: tipo || null,
      adminId: adminId || null,
      transactionId,
      status,
      data: Date.now(),
    });

    return true;
  } catch (err) {
    console.error("[VENDAS] Erro ao registrar saque:", err?.message || err);
    return false;
  }
}

function getTotalFaturado() {
  return safeAll(vendas).reduce((acc, row) => acc + toNumber((row?.data ?? row?.value ?? row)?.valor), 0);
}

function getTotalSacado() {
  return safeAll(saques)
    .filter((row) => String((row?.data ?? row?.value ?? row)?.status || "ok") === "ok")
    .reduce((acc, row) => acc + toNumber((row?.data ?? row?.value ?? row)?.valor), 0);
}

/**
 * Saldo disponível para saque = tudo que já entrou (vendas registradas)
 * menos tudo que já foi sacado. Nunca retorna negativo.
 */
function getSaldoDisponivel() {
  const saldo = getTotalFaturado() - getTotalSacado();
  return saldo > 0 ? Math.round(saldo * 100) / 100 : 0;
}

function startOfDay(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfMonth(date = new Date()) {
  const d = new Date(date);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Monta o resumo completo usado pelo /extrato: totais gerais, hoje, últimos
 * 7 dias, mês atual, e um ranking simples dos produtos mais vendidos.
 */
function getResumoVendas() {
  const rows = safeAll(vendas).map((row) => row?.data ?? row?.value ?? row ?? {});

  const now = Date.now();
  const hojeInicio = startOfDay();
  const semanaInicio = now - 7 * 24 * 60 * 60 * 1000;
  const mesInicio = startOfMonth();

  const somar = (list) => list.reduce((acc, r) => acc + toNumber(r.valor), 0);

  const hoje = rows.filter((r) => toNumber(r.data) >= hojeInicio);
  const semana = rows.filter((r) => toNumber(r.data) >= semanaInicio);
  const mes = rows.filter((r) => toNumber(r.data) >= mesInicio);

  const porProduto = new Map();
  for (const r of rows) {
    const nome = r.produtoNome || r.produtoId || "Produto";
    const atual = porProduto.get(nome) || { qtd: 0, total: 0 };
    atual.qtd += 1;
    atual.total += toNumber(r.valor);
    porProduto.set(nome, atual);
  }

  const rankingProdutos = [...porProduto.entries()]
    .map(([nome, v]) => ({ nome, ...v }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 5);

  const compras = rows.filter((r) => r.tipo === "compra");
  const renovacoes = rows.filter((r) => r.tipo === "renovacao");

  return {
    totalVendas: rows.length,
    totalFaturamento: somar(rows),

    hojeVendas: hoje.length,
    hojeFaturamento: somar(hoje),

    semanaVendas: semana.length,
    semanaFaturamento: somar(semana),

    mesVendas: mes.length,
    mesFaturamento: somar(mes),

    comprasQtd: compras.length,
    comprasFaturamento: somar(compras),
    renovacoesQtd: renovacoes.length,
    renovacoesFaturamento: somar(renovacoes),

    rankingProdutos,

    totalSacado: getTotalSacado(),
    saldoDisponivel: getSaldoDisponivel(),
  };
}

module.exports = {
  registrarVenda,
  registrarSaque,
  getTotalFaturado,
  getTotalSacado,
  getSaldoDisponivel,
  getResumoVendas,
};