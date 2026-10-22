# Changelog R54

| Correção | Causa observada | Arquivos principais | Verificação |
| --- | --- | --- | --- |
| Informação de planos por produto | Resposta genérica para os dois bots | `src/slashCommands/panel.js`, `src/events/interactionCreate/compras.js` | `tests/r54-plan-info.test.cjs` |
| DM de entrega e vitrine normal | Layout da entrega verboso e regra visual indesejada | `src/sources/SAFE-BOT-VENDAS-NORMAL.zip` | `tests/test_r54_sales_visuals.py` |
| Nome no recibo | Carrinho guardava apenas ID interno; o checkout agora preserva o nome legível no snapshot | `src/sources/SAFE-BOT-VENDAS-NORMAL.zip` | Testes de snapshot e recibo dentro da fonte do bot |
| Comando `/painel` duplicado | Registro antigo continuava visível no Discord | ZIPs fonte do Sallers e do Buxx | `tests/r54-slash-cleanup.test.cjs` e testes internos |
| Interação expirada | Consultas de hospedagem começavam antes da confirmação da interação | `src/functions/managedProfiles.js`, fonte do Buxx | `tests/r47-panels.test.cjs` e testes internos |
| Expiração e erros de painel | Retentativa sem janela adequada e exceção técnica exposta na interação | `src/functions/expirationRetry.js`, `src/events/client/expiracao.event.js`, `src/events/interactionCreate/interactionCreate.js` | `tests/r54-expiration-retry.test.cjs`, `tests/r54-panel-error.test.cjs` |
| Latência de hospedagem | Leituras repetidas após falha externa e SFTP além do limite | `src/functions/pterodactyl.js`, `src/functions/sftpTransport.js` | `tests/r53-control-api.test.cjs`, `tests/r45-hosting.test.cjs` |
| Boost com tokens pessoais | Fluxo legado exigia credenciais de contas Discord e podia iniciar cobrança sem entrega comprovável | `src/sources/SAFE-BOT-VENDAS-NORMAL.zip` | `tests/test_r54_boost_disabled.py` |
| Aplicação reversível do patch | Extração direta do ZIP não guardava os arquivos substituídos | `scripts/apply-r54.py` | `tests/test_r54_installer.py`, `R54-DRYRUN.json` |
| Bootstrap Enzonic da R53 | Contêiner Python ocioso era confundido com host ocupado | `src/functions/sharedPteroApps.js`, `src/functions/pterodactyl.js` | `tests/r53-control-api.test.cjs` e suíte do Manager |

O ZIP não muda credenciais, bancos de dados nem assinaturas. Testes locais e validações externas devem ser relatados separadamente; a presença de uma linha acima não equivale a um teste de produção aprovado.
