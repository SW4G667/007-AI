# Testes e limites R57

| Verificação | Resultado |
|---|---|
| Manager: suíte Node completa | 206 testes passaram em 33 arquivos; zero falhas |
| Manager: suíte Python de empacotamento e integração | 58 testes passaram |
| ValtrexSallers: suíte Python completa, `PYTHONPATH=.` | 190 testes passaram; 2 avisos antigos sobre `datetime.utcnow()` |
| ValtrexBuxx: suíte Node extraída com `NODE_PATH` configurado | 17 testes passaram |
| Instalador R57 | 7 testes: R55, R56, idempotência, rollback, arquivos privados e ZIP malicioso |
| `/canal-comandos` | Testa emoji `50035` em edição e envio, ausência de duplicação, permissão `50013` e limpeza desativada |
| Transporte | Testa API inválida, modos `api/sftp/auto`, falha combinada e códigos de diagnóstico antes do upload |
| Ticket Sallers | Testa troca de formato, rejeição definitiva por emoji e preservação do painel anterior |

Esses testes usam respostas Discord e hospedagem simuladas. O token mostrado no print foi rejeitado pelo Discord com HTTP 401; o patch detecta isso antes de novos envios, mas esse bot precisa de um token válido configurado pelo dono. Enzonic, XSystem e Altare dependem da disponibilidade real das rotas de arquivo e controle. Não houve teste de compra, upload ou login SFTP bem sucedido nesses provedores nesta revisão.
