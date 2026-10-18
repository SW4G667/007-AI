# Zenyx Application / Valtrex Manager — R48

## Instalação do ZIP completo

1. Faça backup da instalação atual, especialmente `.env`, `config.json`, `databases/`, estoques e pastas dos bots. Pare somente o Manager.
2. Extraia `VALTREX_MANAGER_COMPLETO_R48.zip` **sobre a pasta do Manager que contém `index.js`**, substituindo o código. O arquivo completo contém a base inteira do Manager e as fontes canônicas de Sallers e Buxx. Ele não contém `.env`, credenciais nem bancos de clientes; a extração não os apaga.
3. No `.env` privado dessa instalação, adicione ou atualize `ENZONIC_SHARED_API_KEY` com a chave Client API fornecida pelo proprietário. Mantenha as demais linhas. O ZIP não transporta a chave. Os slots `ENZONIC_1_*` e `ENZONIC_2_*` devem continuar apontando para os servidores Python e JavaScript corretos.
4. Use Node.js 22.19 ou superior. Execute `npm ci --omit=dev --no-audit --no-fund` e inicie o Manager. O console deve mostrar `[VALTREX] R48`. Execute `node scripts/diagnostico-enzonic.cjs` no mesmo ambiente para conferir ambos os slots sem imprimir tokens.
5. Publique novamente a mensagem de planos no canal de vendas. O formato R48 usa somente **imagem, menu de planos, Saiba Mais e Demonstração Visual**. Configure um banner HTTPS ou imagem local e pelo menos um plano com preço. Se não houver URL de demonstração válida, o segundo botão aparece desativado.

Uma instalação nova, sem `.env` e bancos existentes, precisa receber esses dados privados por seus canais de configuração normais. O ZIP é código completo, não backup de produção.

## Correções desta revisão

- O envio de bots à Enzonic usa um único ZIP pela Client API e descompactação no diretório da aplicação, com validação de caminhos e leitura de confirmação. Atualização de código e assets também usa um pacote. O modo SFTP explícito permanece disponível.
- Um heartbeat momentaneamente indisponível não faz o Manager reconfigurar o startup de um supervisor que já está ativo. A ação de iniciar foi verificada novamente na instância Python.
- O Sallers não bloqueia a entrada no Discord com duas chamadas de bio e sincronização de emojis antes do `bot.run`. A atualização de bio usa timeout e intervalo crescente quando a rede falha.
- O painel público de planos voltou ao formato compacto solicitado. Imagens locais são anexadas durante o envio ao canal.
- A versão da fonte gerenciada passa a `R48-CODE-SYNC`, para que instalações antigas recebam o código novo quando o Manager sincronizar o perfil.

## O que foi verificado

- Enzonic A: atualização controlada de três arquivos do Sallers existente, hash dos arquivos privados preservado e novo heartbeat do Discord em aproximadamente 21 segundos. Na verificação posterior, o app continuava `running` com as duas correções R48 no código, mas o marcador `.valtrex-canonical.json` apareceu novamente como R47. A origem dessa gravação ainda não foi confirmada; instale o Manager R48 antes de considerar a sincronização estável.
- Enzonic B: upload completo de 1.298 arquivos da fonte Sallers numa pasta temporária em cerca de 14,5 segundos, comparação de três arquivos por hash e remoção da pasta. Um processo Node de teste foi iniciado separadamente; isso não prova login de um bot JavaScript no Discord.
- Suítes locais: 111 testes Node do Manager, 23 testes Python do Manager e 137 testes Python do Sallers; 271 aprovados.

O Manager principal não foi implantado nesta execução. A API externa `backend.vulcanapps.com.br` e a API de pagamentos `payments.vulcanapps.com.br` não resolveram no teste de rede; pagamentos e apresentação dependentes desses serviços não foram validados. Não há promessa de funcionamento sem falhas, disponibilidade 24/7 ou quantidade fixa de bots por instância. Consulte `RELATORIO-R48.md` e `R48-VERIFICACAO.json`.

## Limites dos provedores

Cada Enzonic executa processos separados, mas só aceita bots de **um mesmo proprietário Discord** na instância compartilhada. Diretórios e processos separados não oferecem isolamento seguro entre proprietários. O limite de RAM por bot é um watchdog de RSS, não uma cota rígida do kernel; não existe controle individual rígido de CPU nessa instância.

Hugging Face Static não executa um bot no servidor. Gradio/ZeroGPU gratuito pode suspender e não garante bots contínuos; Docker aparece pago na conta mostrada. Não crie um Space ZeroGPU para hospedar clientes do Manager. O Space existente foi preservado. As migrações Supabase R47 são aditivas e continuam opcionais, com `service_role` somente no Manager.
