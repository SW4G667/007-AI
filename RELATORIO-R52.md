# Relatório técnico e verificação R52 — 21/10/2026

## Alterações verificadas no código

- Rotas dedicadas: Sallers → Enzonic/Python; Buxx → XSystems/JavaScript. Produtos genéricos deixam de ocupar os dois provedores dedicados.
- Cliente Pterodactyl aceita SFTP para ler, escrever, listar, confirmar e excluir arquivos quando as rotas de arquivos da Client API não estão disponíveis. O preflight testa a conexão SFTP real antes do upload. Upload de muitos arquivos usa concorrência limitada.
- Timeout explícito das consultas rápidas deixa de herdar o mínimo global de 15 segundos. O painel lê o heartbeat na pasta da aplicação; estado `Conexão não confirmada` substitui o falso `Erro` quando o processo está ligado sem prova do gateway Discord.
- Qualquer provedor Pterodactyl recusa upload, sincronização automática e alteração de startup quando o contêiner está ligado sem supervisor Valtrex confirmado. Isso protege o bot legado na Enzonic e o Manager atual na XSystems. O isolamento por proprietário passou a valer para todos os provedores Pterodactyl compartilhados.
- Sallers: `/painel` duplicado removido; `/panel` e `/botconfig` compactos; entrega em DM reorganizada com emojis personalizados e tentativa Unicode; recibo mostra nome do produto; divisor artificial removido da vitrine de embed normal.
- Buxx: cartões iniciais compactos, `/painel` duplicado retirado do registro slash, opção ValtrexCloud presente em Mais sistemas, lockfile de dependências corrigido para `npm ci`.
- Expiração: uma falha no primeiro stop não deixa o bot rodando até a exclusão final; o Manager tenta novamente, com intervalo mínimo de 60 segundos.

## Testes locais

Os resultados completos estão em `R52-VERIFICACAO.json`. Passaram os testes locais do Manager, Sallers e Buxx registrados nesse arquivo. A instalação `npm ci` do Buxx também completou com scripts nativos habilitados. O workflow privado do GitHub, execução `39558873462`, passou antes da proteção adicional de contêiner; uma nova execução será registrada após a publicação. Há testes de regressão para rota de produto, SFTP sem API de arquivos, proteção do contêiner ocupado, nome no recibo e fallback de emoji da DM. Estes testes simulam o Discord e a hospedagem; não equivalem a uma compra ou conexão real com o gateway.

## Provas de acesso real aos provedores

| Verificação | Resultado |
| --- | --- |
| Enzonic slot 1, Client API com credencial do `.env` original | HTTP 200; Python, ligado |
| Enzonic slot 1, API de arquivos | Listagem HTTP 200; escrita, leitura e exclusão de um arquivo temporário passaram; leitura do manifesto existente apresentou timeout/HTTP 502 em outras tentativas |
| Enzonic slot 1, upload pequeno isolado | Arquivo compactado com dois arquivos enviado, extraído, conferido e removido |
| Enzonic slot 1, ZIP completo do Sallers em pasta isolada | 1.301 arquivos de fonte enviados por archive; entrada principal conferida contra o arquivo local; pasta de teste removida e ausência confirmada em nova listagem |
| Enzonic slot 2, Client API com credencial do `.env` original | HTTP 200; JavaScript, desligado |
| Enzonic slot 2, API de arquivos/SFTP | Client API instável; preflight SFTP não completou |
| XSystems, Client API de conta/servidor/recursos | HTTP 200; 1 servidor, ligado, imagem Node.js 24 |
| XSystems, rotas de startup/arquivos/console | HTTP 404 |
| XSystems, SFTP direto | Conexão TCP recusada |
| XSystems, SFTP via proxy HTTP | CONNECT 200; handshake SSH expirou |

Os testes de upload usaram somente pastas temporárias separadas no slot 1 da Enzonic. Nenhum processo do bot foi iniciado, reiniciado ou alterado nesses testes. A instalação do Manager dispara sincronização automática após o login; na R52 ela é recusada antes de qualquer escrita se o contêiner ativo não tiver supervisor confirmado. Não foi possível verificar um bot conectado ao Discord, iniciar dois bots em paralelo, reiniciar um bot real, consultar logs remotos ou medir isolamento de CPU/RAM por bot. A infraestrutura live ainda tem bloqueios críticos: a API da Enzonic tem falhas intermitentes, o segundo slot não oferece Python, a XSystems não oferece transporte de arquivos alcançável deste ambiente e seu único contêiner está ocupado pelo Manager.

## Limitações

Um servidor Pterodactyl de 4 GB não vira várias instâncias isoladas. O supervisor aplica orçamento de memória por processo e backoff, mas não oferece limite rígido de CPU nem separação segura entre clientes. Por isso a R52 admite somente um proprietário por contêiner compartilhado. Os dois servidores Enzonic só poderão executar Sallers se ambos tiverem Python e API válida. O Buxx entregue é JavaScript; tratá-lo como Python faria o startup falhar.
