# Auditoria R57

| Item | Resultado | Evidência/limite |
|---|---|---|
| Publicação de `/canal-comandos` e fallback de emoji | CORRIGIDO E TESTADO | Edição conserva ID; rejeição `50035` tenta Unicode; falha de envio conserva publicação anterior. |
| Desativar limpeza do canal | CORRIGIDO E TESTADO | Opção é persistida antes da publicação; teste com envio recusado. |
| Emojis usados em outras telas do Manager | CORRIGIDO SEM VALIDAÇÃO EXTERNA | A lista prioritária contempla ícones antes omitidos; quota e IDs da aplicação dependem da API Discord em produção. |
| Painel de ticket do Sallers | CORRIGIDO E TESTADO | Troca de formato e falha `50035` verificadas localmente; a causa específica do print depende do traceback da interação. |
| Token de novo bot | CORRIGIDO E TESTADO | Validação HTTP 401, timeout e resposta inválida bloqueia o upload; token já rejeitado continua exigindo substituição válida. |
| Enzonic: API/SFTP de arquivos | CORRIGIDO SEM VALIDAÇÃO EXTERNA | Preflight e diagnósticos corrigidos; o print mostra transporte indisponível na instalação em execução. |
| XSystem: envio do Buxx | BLOQUEADO PELO PROVEDOR | Testes remotos anteriores: API de arquivos HTTP 404 e porta SFTP recusada deste ambiente. |
| Altare: servidor adicional do Sallers | REQUER DADO/ACESSO | SFTP não autenticou deste ambiente e falta canal comprovado para start/stop/status. Consulte o diagnóstico Altare. |
| Bot de vendas antigo com Discord HTTP 401 | REQUER DADO/ACESSO | O token daquele bot foi recusado pelo Discord. Um token válido deve ser aplicado pela ação de troca existente. |
| Estado privado de clientes | CORRIGIDO E TESTADO | Patch só contém código, instalador verifica hashes e rollback; testes de isolamento da R56 permanecem incluídos. |

Um reinício físico de contêiner compartilhado interrompe os processos dentro dele. A R56 evita reinício global em atualização individual, mas o limite físico continua existindo. Nenhum servidor remoto foi modificado nesta auditoria.
