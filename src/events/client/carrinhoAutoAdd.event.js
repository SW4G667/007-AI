// ==========================================================================
// Tópicos (threads) de carrinho: qualquer usuário mencionado (@usuário)
// dentro do próprio tópico já é automaticamente adicionado ao tópico pelo
// próprio Discord ao ser mencionado — não é necessário (e nem desejado)
// chamar thread.members.add() manualmente aqui.
//
// Chamar members.add() explicitamente gera a mensagem de sistema
// "Fulano adicionou Ciclano ao tópico", que é o comportamento que
// queremos evitar (igual ao fluxo do /teste-gratis, que só menciona).
// Por isso este handler não faz mais nenhuma ação — mencionar já basta.
// ==========================================================================

module.exports = {
  name: "messageCreate",
  async execute(_message) {
    // Intencionalmente vazio: mencionar um usuário em um tópico já o
    // adiciona automaticamente, sem gerar mensagem de sistema.
  },
};