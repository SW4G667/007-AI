# Relatório R54 — auditoria, testes e limites

## Mudanças verificadas no código

- As respostas privadas de **Saiba mais** distinguem ValtrexBuxx e ValtrexSallers, respeitam o texto comercial personalizado e preservam a vitrine pública com imagem, seleção e dois botões.
- O ValtrexSallers apresenta a entrega em DM com conteúdo e valor legíveis. A ação de copiar mostra o produto ao comprador para seleção manual; o bot não afirma copiar para a área de transferência.
- A vitrine Embed Normal retira o separador visual indesejado e o texto técnico sobre variações; Components V2 mantém o layout próprio.
- A fonte dos bots remove apenas o registro duplicado `/painel`; `/panel` e `/botconfig` permanecem. O checkout grava o nome legível no snapshot do pedido para o recibo manter a identidade do produto após edições.
- As ações de gerenciamento confirmam a interação ao Discord antes das consultas de hospedagem potencialmente lentas.
- A lógica de expiração limita retentativas e confirma o resultado do provedor antes de concluir a parada. Erros técnicos de hospedagem passam a ser sanitizados na resposta ao usuário.
- O transporte da Enzonic evita repetir imediatamente leituras indisponíveis e respeita o tempo limite do SFTP. A R53 já incluída verifica o estado ocioso do servidor Python antes de instalar o supervisor.
- A extensão Boost baseada em tokens pessoais fica indisponível; o fluxo bloqueia novos tokens e cobranças e deixa de iniciar a ponte antiga. A extensão não deve ser anunciada como funcional até existir integração oficial permitida.

## Evidências locais

| Área | Verificação | Resultado |
| --- | --- | --- |
| Manager | `npm test` | Suíte completa terminou com código 0, incluindo os testes R54 |
| ValtrexSallers | `python -m unittest tests.test_r54_sales_visuals tests.test_r53_subtext tests.test_r45_sales` no ambiente com dependências do bot | 17 testes passaram após a correção do snapshot |
| Boost legado | `python -m unittest tests.test_r54_boost_disabled` no mesmo ambiente | 6 testes passaram; nenhuma nova cobrança ou aceitação de token pessoal |
| Sintaxe JavaScript | `node --check` nos seis arquivos JavaScript alterados | 6 arquivos passaram |
| Instalador | `python -m unittest tests.test_r54_installer -v` | 5 testes passaram; instalação, repetição, rollback e bloqueios de caminho privado/caminho inválido |
| Patch cumulativo | Geração da R54 em cópia isolada da R52 `0a9c51b` | Consulte `R54-DRYRUN.json`; o gerador compara os hashes antes, depois e após rollback |
| Integridade | Manifesto SHA-256, ZIP externo e ZIPs fonte internos | Consulte `SHA256SUMS-R54.txt`; o gerador rejeita caminhos perigosos, links simbólicos, nomes duplicados e `.env` nos ZIPs de bots |

Os testes automatizados verificam a lógica local e contratos simulados. Eles não substituem uma compra real ou a validação de conexão ao Discord.

## Validação externa pendente

- **R54 não foi instalada em produção.** Ainda não houve compra real, pagamento confirmado, entrega por DM, sincronização dos comandos slash e execução simultânea dos dois bots com esta revisão.
- Na revisão R53, a Enzonic real confirmou a inicialização do supervisor Python, heartbeat, leitura via API e teste de upload. Isso não comprova o fluxo completo de contratação pela R54.
- Em consulta **somente leitura em 22/10/2026**, os slots 1 e 2 da Enzonic responderam `HOST_PROVIDER_TIMEOUT` após 8 segundos ao consultar recursos. Nenhuma alteração foi feita nesses servidores. Este resultado indica indisponibilidade da API naquele momento; é distinto do teste positivo de heartbeat realizado na R53.
- Uma consulta **somente leitura** à XSystems confirmou o servidor em execução no endpoint de recursos. As rotas consultadas de WebSocket e arquivos responderam HTTP 404; a conexão SFTP expirou. Por isso, os logs do console não ficaram disponíveis nessa verificação e nenhum arquivo foi transferido por esse acesso.
- A latência real de descoberta, transferência, inicialização e reinício só pode ser medida com o Manager atualizado no servidor. Não há promessa de disponibilidade contínua em hospedagem gratuita ou sujeita a suspensão.
- Falhas 5xx/429, indisponibilidade do gateway de pagamento e permissões do Discord continuam dependentes dos provedores. Em produção, registre o código de correlação e o tempo de cada etapa para separar falha externa de regressão local.

O patch não modifica `.env`, dados de pedidos, estoque ou assinaturas. O ZIP completo privado preserva o `.env` atual e deve permanecer fora de repositórios públicos.
