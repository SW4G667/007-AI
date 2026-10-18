"use strict";

// Textos usados pelo comando /projects-upgeral (src/slashCommands/deploy.js).
//
// Extraído para cá para reduzir o tamanho/quantidade de texto dentro do
// próprio arquivo do comando (suspeita de travamento por excesso de
// texto/caracteres). Nenhuma lógica foi alterada — são exatamente os mesmos
// textos que já existiam, só que centralizados aqui e importados por
// deploy.js.

const MESSAGES = {
  progressEmbed: {
    defaultTitle: (emoji) => `${emoji("rocket", "🚀")} Atualização em andamento`,
    description:
      "Estou enviando o novo ZIP para a CamposCloud, reiniciando a aplicação e validando se ela voltou online.",
    footer: "CamposCloud • Upload + restart + validação de status",
  },

  finalEmbed: {
    titleWithErrors: (emoji) => `${emoji("warn", "⚠️")} Atualização concluída com alertas`,
    titleSuccess: (emoji) => `${emoji("correct", "✅")} Atualização concluída com sucesso`,
    footer: "CamposCloud • Processo finalizado",
    failuresHeader: "**Resumo das falhas:**",
    warningsHeader: "**Avisos (uploads concluíram, mas com alertas):**",
    // Antes o embed tentava listar os erros/avisos direto na description
    // (até 15 linhas, cada uma podendo ter centenas de caracteres vindos da
    // resposta da CamposCloud). Isso estourava o limite de 4096 caracteres
    // do Discord em atualizações grandes com várias falhas, o que fazia o
    // Discord REJEITAR a mensagem — e como isso acontecia bem no finalzinho
    // do processo, parecia que "o bot travou e nunca mandou a mensagem de
    // concluído". Agora o embed final só aponta pro arquivo .txt anexado
    // (sem limite prático de tamanho), que sempre vem separado, nunca dentro
    // do embed/mensagem.
    detailsInFile: (count) =>
      `📄 ${count} alerta(s)/falha(s) encontrado(s) — veja os detalhes completos no arquivo \`.txt\` anexado abaixo.`,
    allSuccess: (emoji) =>
      `${emoji("correct", "✅")} Todas as aplicações foram atualizadas, reiniciadas e validadas com sucesso.`,
  },

  sendError: {
    title: (emoji) => `${emoji("wrong", "❌")} Não foi possível concluir a atualização`,
    footer: "CamposCloud • Erro durante o processo",
  },

  preparing: {
    title: (emoji) => `${emoji("cardbox", "📦")} Preparando atualização`,
    description: [
      "Estou baixando o ZIP enviado, validando os apps na CamposCloud e preparando o processo de atualização.",
      "",
      "Depois do upload, vou forçar restart/run da aplicação e verificar se ela voltou online.",
    ].join("\n"),
    footer: "CamposCloud • Iniciando processo",
  },

  slash: {
    commandDescription: "Atualiza bots na CamposCloud por app_id, produto ou todos do InfoApps",
    arquivoDescription: "Envie o arquivo ZIP do projeto",
    appIdDescription: "Um ou vários app_ids separados por vírgula",
    produtoDescription: "Atualiza apenas os bots desse produto (InfoApps.idproduto)",
  },

  autocomplete: {
    noPerms: "Sem permissão",
    noProduct: "Nenhum produto",
    noApp: "Nenhum app",
    noOption: "Nenhuma opção",
    error: "Erro",
  },

  errors: {
    noPermission: "❌ Você não tem permissão para usar este comando.",
    noApiKey:
      '❌ Token da CamposCloud não configurado. Defina `"camposcloud_token"` em `databases/config.json` ou configure `CAMPOSCLOUD_TOKEN`.',
    noFile: "❌ Nenhum arquivo enviado.",
    notZip: "❌ Essa rota exige um arquivo ZIP. Compacte o projeto em `.zip` e tente novamente.",
    onlyOneFilter: "❌ Use apenas um filtro por vez: `app_id` ou `produto`.",
    downloadFailed: (msg) => `❌ Erro ao baixar o arquivo enviado: ${msg}`,
    emptyFile: "❌ O arquivo enviado está vazio ou inválido.",
    noValidAppId: "❌ Nenhum `app_id` válido foi informado.",
    tooManyAppIds: (count, max) => `❌ Você informou ${count} app_ids. O limite é ${max} por comando.`,
    invalidAppIds: (list) => `❌ Alguns app_ids parecem inválidos:\n${list}`,
    noAppIdValidated: (invalidList) =>
      `❌ Nenhum app_id informado foi validado pela API.\n${invalidList}`,
    noProductAppValidated: (invalidList) =>
      `❌ Nenhum app da CamposCloud desse produto foi validado pela API.\n${
        invalidList || "Sem candidatos válidos."
      }`,
    noAppFoundAtAll: "❌ Nenhum appId da CamposCloud encontrado e validado pela API.",
    unexpected: (msg) => `❌ Erro inesperado ao executar o comando: ${msg}`,
  },

  upload: {
    cancelledNoBackup: (candidate, emoji, reason) =>
      `${candidate}: ${emoji(
        "wrong",
        "❌"
      )} ATUALIZAÇÃO_CANCELADA: não foi possível confirmar o backup de token/database antes do upload (${reason}). Nada foi enviado para este app — tente novamente.`,
  },
};

module.exports = { MESSAGES };