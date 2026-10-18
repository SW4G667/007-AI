# Manutenção — Zenyx Application R48

## Verificação após instalar

1. Confirme `[VALTREX] R48` no console do Manager e execute `node scripts/diagnostico-enzonic.cjs` no host do Manager. O diagnóstico deve identificar a instância Python e a instância JavaScript. A chave Client API atual precisa estar em `ENZONIC_SHARED_API_KEY` no `.env` privado; mantenha todas as outras credenciais e linhas.
2. No painel do bot gerenciado, confira estado `running` e horário do heartbeat Discord. O estado `running` do contêiner Enzonic sozinho não basta. Se aparecer `starting`, aguarde a instalação de dependências e veja o estado específico do processo.
   Confira também `.valtrex-canonical.json`: o marcador do Sallers voltou a R47 numa leitura posterior, apesar de o código R48 continuar ativo. Após instalar o Manager R48, confirme que a próxima sincronização fixa o marcador em R48; se ele voltar a mudar, investigue outro processo de atualização antes de repetir o deploy.
3. Publique novamente o painel de planos no canal oficial. A mensagem deve conter apenas imagem, select e dois botões. Com banner local, confirme que o anexo aparece. A publicação requer pelo menos um plano válido.
4. Para pagamento, execute uma transação de teste supervisionada e confira a resposta real da API de pagamentos. O Gateway do Discord não confirma pagamento. Os domínios externos de `vulcanapps.com.br` não resolveram durante a verificação R48.

## Problemas comuns

| Sinal | Ação |
|---|---|
| `401`/`403` da Client API | Confira se a chave nova foi aplicada no **Manager instalado**, seu escopo Client API e se ambos os servidores estão na mesma conta. Não publique o valor em logs. |
| Upload começa, mas arquivo principal não aparece | Confira espaço de disco, permissão de upload assinado e a resposta de descompactação da Client API. Não inicie um bot com pacote parcial; a revisão só deve avançar após confirmação do arquivo. |
| `HOST_STARTUP_UNSUPPORTED` | Confira primeiro se o heartbeat do supervisor continua recente. A R48 evita reconfiguração após uma leitura falha; se o supervisor realmente parou, o egg precisa expor um startup compatível. |
| Bot `installing` ou `error` | Leia a causa da dependência e a cota do contêiner. O Python usa pasta temporária da própria aplicação porque `/tmp` tem cota pequena. O supervisor já aplica backoff; não reinicie em loop. |
| `[ChangeBio]`/API externa falha | Confirme DNS, conexão HTTPS, validade do token do serviço e disponibilidade do servidor externo. A R48 espaça tentativas de bio sob falha de rede. |
| Bot marcado `starting` com servidor ligado | Consulte manifesto, estado do processo e heartbeat Discord. Não marque `online` com base apenas no contêiner. |

## Preservação e rollback

- O ZIP R48 exclui `.env`, `config.json`, `databases/`, estoques e dados privados. Faça backup antes de extrair e mantenha esses arquivos no lugar. O conteúdo do ZIP completo substitui código, fontes canônicas e scripts, sem apagar arquivos ausentes do ZIP.
- Para rollback, pare o Manager, recoloque a versão anterior do código e preserve o mesmo banco e `.env`. Se um bot já recebeu a fonte R48, restaure apenas arquivos de código do backup correspondente; não sobrescreva `config.json`, `manager_runtime.json` nem estoques.
- O upload R48 usa arquivo compactado temporário e apaga o pacote remoto após descompactar. Se houver interrupção, verifique apenas pacotes `valtrex-*.zip` temporários antes de limpar; não apague `valtrex-apps/` nem diretórios de outros bots.
- Slots Enzonic compartilhados aceitam somente bots do mesmo proprietário Discord, sujeito à RAM/disco disponível. Watchdog RSS não equivale a isolamento de kernel; não hospede código arbitrário de clientes diferentes ali.
- Não use Hugging Face ZeroGPU ou GitHub Actions para prometer hospedagem contínua. Para indisponibilidade de provedor, mantenha o estado incerto até confirmar o processo anterior parado; não ligue automaticamente o mesmo token em dois hosts.
