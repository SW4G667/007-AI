# Zenyx Application / Valtrex Manager — R49

## Instalação

1. Faça backup da instalação **antes** de extrair, principalmente do `.env`, `config.json`, `databases/`, estoques, certificados e diretórios dos bots. Pare o Manager.
2. Extraia `VALTREX_MANAGER_COMPLETO_R49.zip` na pasta do Manager que contém `index.js` somente quando for reconstruir uma instalação vazia a partir deste pacote. Este ZIP é privado: contém, na raiz, o `.env` anexado pelo proprietário **exatamente como foi recebido**, além de `config.json` e um retrato dos 17 bancos JSON disponíveis neste workspace. A extração **substitui** versões existentes desses arquivos; esse retrato pode estar mais antigo que o estado do host em produção. Para atualizar uma instalação ativa, use o patch de código e preserve os arquivos vivos.
3. Use Node.js 22.19 ou superior. Execute `npm ci --omit=dev --no-audit --no-fund` e inicie o Manager. O console deverá mostrar `[VALTREX] R49`.
4. Execute `node scripts/diagnostico-enzonic.cjs` **no mesmo host do Manager**, sem divulgar o `.env` ou a saída com segredos. Confira se os slots Python e Node são acessíveis e se cada bot passa a ter heartbeat do Discord. O estado `running` do contêiner sozinho não comprova conexão com o Discord.
5. Atualize as fontes dos bots gerenciados pelo Manager e verifique `/painel`, `/panel`, `/botconfig`, `/canal-comandos` e a lista de comandos slash no servidor Discord. O comando `/canal-comandos` atualiza a mensagem existente quando pode; uma instalação que ainda aponta para outra mensagem precisa ser conferida no canal.

O `VALTREX_MANAGER_PATCH_R49.zip` não inclui `.env` nem dados de produção. Ele serve para atualizar uma instalação R48 mantendo os bancos vivos. Se também quiser aplicar o `.env` enviado nesta conversa, extraia **apenas** o arquivo `.env` do ZIP completo depois de fazer backup do `.env` atual; não extraia os bancos do ZIP completo sobre uma instalação ativa. O pacote completo contém um retrato local dos dados privados para recuperação, mas não substitui um backup recente do host. **Não publique o ZIP completo em repositórios, canais ou links públicos.**

## Alterações principais

- A ação de iniciar não faz um segundo reinício apenas porque o bot ainda está no prazo normal de entrada no Discord. O estado é apresentado como `starting` enquanto a conexão não foi confirmada. A atualização de perfil evita chamadas remotas desnecessárias em cada clique.
- O Sallers carrega as credenciais locais/autorizadas quando a API comercial está indisponível e recupera o registro de comandos slash do servidor após falha transitória de sincronização. O Buxx verifica o registro de comandos do servidor e repete a operação quando necessário.
- `/painel`, `/panel` e `/botconfig` dos dois bots usam a home clássica compacta com botões por categoria. O painel público de planos continua como imagem, menu de planos e dois botões.
- A central de `/canal-comandos` edita a publicação existente e serializa atualizações concorrentes; os emojis de compra têm prioridade no carregamento.
- A versão gerenciada é `R49-CODE-SYNC`, incluindo o arquivo novo de sincronização do Sallers nas atualizações.

## Limites e validação

Os testes locais e suas contagens estão em `R49-VERIFICACAO.json`. Não houve nesta revisão comprovação de login real de dois bots simultâneos, compra/pagamento real nem validação de comandos no Discord de produção. Neste executor, a Client API Enzonic retornou 401/403 para as credenciais testadas, impedindo validar upload, start e restart remotos. O `.env` anexado não tem `ENZONIC_SHARED_API_KEY`; conserva as chaves por slot presentes no anexo. Confira a validade e o escopo dessas chaves no host da produção. O arquivo foi preservado sem alterações, conforme solicitado.

Cada instância Enzonic compartilhada admite apenas bots do mesmo proprietário Discord pelo supervisor atual. Diretórios e limites de RSS não fornecem isolamento seguro para código de clientes diferentes, nem cota rígida de CPU ou RAM por bot. A capacidade real depende de uso de RAM, disco, dependências e limites do provedor; não existe garantia de quantidade de bots ou disponibilidade 24/7. Hugging Face gratuito permanece fora da hospedagem durável de bots gerenciados.
