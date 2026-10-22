# Changelog R55

| Correção | Objetivo | Verificação |
| --- | --- | --- |
| Estado no painel de aplicação | Separar timeout ou indisponibilidade da API de hospedagem de falha comprovada do processo ou conexão do bot | Testes de status R55 e revisão dos estados persistidos |
| Publicação de `/canal-comandos` | Identificar a central por seus componentes e ID salvo antes de editar ou apagar uma suposta vitrine antiga no mesmo canal | `tests/r55-central-preservation.test.cjs` e regressões R45 |
| Emojis do ValtrexBuxx | Evitar componentes inválidos quando um emoji personalizado não é acessível pela aplicação | Teste interno `test/safe-emojis-r55.test.js` no ZIP fonte |
| Aviso de reposição e estoque | Componentes V2 compactos, imagem local validada, prévia e ausência de solicitação pendente após falha ao publicar | Testes internos do ValtrexSallers |
| Recibo personalizado | Fundo local validado, controle de recorte/cor/texto e fallback do renderizador | `tests/test_receipt_upload_r55.py` no ZIP fonte |
| Ticket e sorteio | Emojis inválidos recebem alternativa compatível; ações de sorteio e estatísticas ficam roteadas | `tests/test_ticket_giveaway_r55.py` no ZIP fonte |
| Pedido aprovado e implantação | Persistir o estado antes de escrita remota, reaproveitar o pedido pago e bloquear reenvio quando o resultado remoto é incerto | `tests/r55-provisioning.test.cjs` |
| Registro da aplicação | Confirmar a persistência nos índices de aplicações e proprietários antes de marcar o pedido como implantado | `tests/r55-provisioning.test.cjs` |
| Pré-verificação de hospedagem | Separar WAF 1010, permissão, transporte e timeout; repetir somente consulta transitória antes do upload | `tests/r55-provisioning.test.cjs` |
| Teste grátis | Painel V2 com explicação e nova tentativa apenas após falha sem escrita remota | `tests/r55-provisioning.test.cjs` |
| Patch cumulativo e reversível | Incluir R53 e R54 sem alterar credenciais ou dados privados | Instalador R55, teste de idempotência e rollback em cópia da R52 |

O código preserva VCloud e os ajustes anteriores de apresentação, recibo, expiração e transporte. A validação em produção depende da instalação do R55 e do acesso aos provedores externos.
