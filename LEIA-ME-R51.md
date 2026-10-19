# Zenyx Application / Valtrex Manager — R51

## Instalação no Manager existente

1. Faça backup do host e pare somente o processo do Manager.
2. Extraia `VALTREX_MANAGER_PATCH_R51.zip` sobre a pasta que contém `index.js`. O patch contém código e fontes Sallers/Buxx; não contém `.env`, `config.json` nem bancos de produção.
3. Use Node.js 22.19 ou superior. Execute `npm ci --omit=dev --no-audit --no-fund` se necessário e inicie o Manager. Procure `[VALTREX] R51` no log.
4. Aguarde a sincronização canônica `R51-CODE-SYNC` e confirme o status de cada bot. Atualize ou reinicie somente quando a operação anterior for confirmada. Um contêiner ativo não confirma conexão do bot ao Discord.
5. Em Sallers e Buxx, use `/painel` para a operação e `/botconfig` para configurar loja, tickets e sistemas. Sallers também mantém `/panel`.

## ZIP completo privado

`VALTREX_MANAGER_COMPLETO_R51.zip` contém exatamente os bytes do `.env` anexado pelo proprietário, mais o retrato local de `config.json`, bancos JSON, código, fontes e testes. Trate o arquivo como segredo. Para reconstruir uma instalação, extraia em pasta vazia e restaure os bancos e configurações **atuais** do backup do host antes de iniciar: o retrato local pode estar defasado. Não publique o ZIP completo nem o envie ao GitHub.

## O que mudou

- Sallers: `/painel`, `/panel` e `/botconfig` agora abrem um container Components V2 sem cor lateral. Operação e configuração têm botões próprios; banner configurado aparece via URL HTTPS sem bloquear o comando por download.
- Buxx: painéis próprios de Robux em Components V2, com categorias separadas, sem embed clássico nem `accent_color`.
- Emojis personalizados verificados continuam nos botões; caso o Discord recuse um ID, Sallers e Buxx repetem o painel com ícones Unicode. A lista nativa de comandos `/` não oferece ícone personalizado por comando, então há um ícone Unicode na descrição.
- O Manager conserva o painel público de compra com imagem, select de planos e dois botões. Correções anteriores R50 de token, envio e reinício permanecem.

## Verificação e limitações

Consulte `R51-VERIFICACAO.json` e `RELATORIO-R51.md` para os testes e limites. Este pacote **não foi instalado no XSystems**. A Client API consultada respondeu 200 para servidor/recursos, mas respondeu 404 para console, arquivos e startup. O servidor estar `running` não demonstra que o Manager ou os bots estão saudáveis. Três aplicações auditadas anteriormente têm tokens Discord rejeitados (HTTP 401); o código não pode recuperá-los sem credenciais novas válidas.
