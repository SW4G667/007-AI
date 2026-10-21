# Zenyx Application / Manager — R52

Este pacote contém o Manager, as fontes completas do ValtrexSallers (Python) e do ValtrexBuxx (JavaScript), além dos arquivos de estado existentes. O ZIP `COMPLETO` inclui o `.env` privado atualizado com os dados XSystems informados nesta conversa; mantenha-o em local privado. O ZIP `PATCH` contém código e exemplos, sem `.env` nem bancos de dados.

## Instalação

1. Faça backup da instalação atual do Manager. Instale o Manager em um serviço **separado** das instâncias usadas para os bots.
2. Extraia o ZIP completo somente no host privado do Manager. Preserve `.env`, `config.json` e `databases/` ao atualizar uma instalação em produção.
3. Mantenha as chaves Enzonic originais do seu `.env`: após restaurá-las, a Client API dos dois servidores respondeu HTTP 200. No slot 1, o upload isolado do ZIP completo do Sallers e a leitura do arquivo principal passaram. A API ainda teve falhas intermitentes ao ler o manifesto existente; acompanhe esse comportamento antes de aceitar pedidos. Como esse contêiner já está ligado, migre o bot legado de modo controlado antes de habilitar novos pedidos; a proteção `HOST_OCCUPIED_BY_OTHER_PROCESS` impede que a sincronização automática substitua um processo sem supervisor confirmado.
4. Configure o segundo servidor Enzonic com egg Python antes de habilitá-lo para Sallers. O slot 2 atual está marcado como JavaScript e não é selecionado para um ZIP Python.
5. Libere SFTP TCP/2022 do host do Manager para `eu4-node.xsystemshosting.com`. Nesta execução a conexão direta foi recusada e o túnel HTTP não completou o handshake SSH. Teste uma listagem SFTP e a gravação de um arquivo temporário antes de aceitar pedidos Buxx.
6. O único servidor XSystems visto pela API está **ligado** e as capturas mostram o Manager nele. A R52 recusa substituir o processo ativo por um supervisor de bots. Migre/desligue o Manager antigo desse servidor antes de dedicá-lo ao Buxx.
7. Inicie o Manager no serviço separado e verifique os logs de sincronização slash. Reinicie os bots clientes para registrar `/panel` e `/botconfig` e retirar `/painel`.

O Manager tenta sincronizar as fontes dos bots já cadastrados 15 segundos após conectar ao Discord. Em contêineres ligados, a R52 exige heartbeat válido do supervisor antes de gravar arquivos ou reiniciar. O teste de upload isolado não autoriza substituir o processo legado ativo.

## Rotas

| Produto | Código entregue | Servidor aceito |
| --- | --- | --- |
| ValtrexSallers | Python | Enzonic com runtime Python |
| ValtrexBuxx | JavaScript | XSystems com runtime Node.js |
| Outros produtos | Conforme ZIP | Fluxo compartilhado já existente, sem consumir os slots dedicados |

Cada instância Pterodactyl compartilhada aceita bots de **um único proprietário Discord**. Processos no mesmo contêiner não isolam clientes diferentes. O Manager não inicia um bot se o runtime ou a rota comercial divergir.

## Uso e manutenção

- O painel do cliente usa `/panel` para operação e `/botconfig` para loja e sistemas. Ambos usam cartões compactos Components V2, com alternativa Unicode quando o Discord rejeita um emoji de botão.
- A entrega automática do Sallers mantém estoque e conteúdo em DM privada. O recibo resolve o nome do produto salvo antes de desenhar a imagem.
- O Buxx mantém as rotas de entrega Game Pass, grupo e Roblox Plus assistido. A automação real exige configuração válida da conta Roblox e confirmação de pagamento; não foi testada com compra real nesta sessão.
- Aplicações vencidas são suspensas no vencimento e preservadas por sete dias para recuperação. A R52 repete a tentativa de desligamento se a API falhar. A exclusão definitiva ao fim do prazo só remove o cadastro local depois que o provedor confirma a operação.
- Consulte `RELATORIO-R52.md` para resultados e limitações. O projeto não deve ser descrito como implantado até que os bloqueios acima sejam resolvidos e os testes de bot no Discord sejam executados.
