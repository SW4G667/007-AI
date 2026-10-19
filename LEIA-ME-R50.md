# Zenyx Application / Valtrex Manager — R50

## Atualizar o Manager que já está em uso

1. Faça um backup recente do host e pare **somente o Manager**.
2. Extraia `VALTREX_MANAGER_PATCH_R50.zip` na pasta que contém `index.js`. Esse pacote não contém `.env`, `config.json` nem bancos de produção.
3. Use Node.js 22.19 ou superior. Execute `npm ci --omit=dev --no-audit --no-fund` se as dependências não estiverem instaladas e inicie o Manager. O log deve mostrar `[VALTREX] R50`.
4. Abra `/panel`: as áreas do Manager agora aparecem em botões. O painel público de compra continua com imagem, select de planos e dois botões.
5. Para os bots com token recusado, gere um token novo no Discord Developer Portal, abra a aplicação no Manager e use **Alterar token**. O novo fluxo valida no Discord antes de gravar, usa a pasta correta da aplicação e informa se o reinício ficou pendente.

## ZIP completo privado

`VALTREX_MANAGER_COMPLETO_R50.zip` inclui o `.env` anexado **byte por byte**, sem remover credenciais, além de `config.json`, bancos JSON locais, código, fontes Sallers/Buxx e testes. Não publique esse ZIP. Para reconstruir uma instalação, preserve primeiro o backup recente do host: os bancos locais incluídos podem estar mais antigos que os dados de produção. Extraia o completo numa pasta vazia e restaure os bancos/configurações atuais do seu backup antes de iniciar. Não substitua dados vivos pelo retrato local sem conferir.

A chave Enzonic do `.env` anexado respondeu HTTP 200 nesta verificação. A chave enviada separadamente antes dele retornou 401; ela não substituiu o anexo no ZIP.

## O que foi confirmado

- Envio compactado, leitura, alteração e limpeza de arquivos nos **dois servidores Enzonic**, preservando os manifestos dos bots existentes.
- No Sallers ativo, 41 comandos registrados no servidor configurado, incluindo `/painel`, `/panel` e `/botconfig`.
- Três outras aplicações têm tokens recusados pelo Discord com HTTP 401. Código novo não torna um token revogado válido.

O patch foi preparado e testado neste workspace. Não foi instalado automaticamente no host XSystems do Manager, cujo acesso operacional não foi estabelecido. Consulte `RELATORIO-R50.md` para testes, causas e limites.
