# Manutenção da infraestrutura Zenyx R47

## Rotina de verificação

1. No host privado do Manager, execute `node scripts/diagnostico-enzonic.cjs`. Ele consulta autenticação e estado sem imprimir credenciais. Confirme que os dois slots retornam a identidade e o runtime esperados.
2. No painel Enzonic, confira cotas, consumo e o estado do supervisor. Processo `running` no Pterodactyl não significa bot conectado: use o estado do app e o heartbeat do Discord.
3. Se um bot Python indicar `installing`, observe o uso da pasta `.pip-tmp` no próprio diretório do app. A instalação não deve usar o `/tmp` de 100 MB. Em falha, preserve `.deps` anterior e os bancos do cliente.
4. Se o estado for `error`, leia o código e o horário do app; não reinicie em loop. O supervisor já aplica backoff. Repetir a ação sem corrigir dependência, credencial ou cota só reproduz o erro.
5. Confira se o `ENZONIC_SHARED_API_KEY` privado continua válido e se o Supabase, quando habilitado, recebeu heartbeats recentes. Evite publicar logs brutos ou respostas da API com credenciais.

## Atualizações e restauração

- Faça backup de `.env`, `config.json`, `databases/`, arquivos de estoque, pasta dos bots e estados do provedor antes de atualizar.
- Atualize o código pelo ZIP R47 mantendo os dados do cliente. A fonte canônica do Sallers/Buxx nos ZIPs serve para novos bots e reparos; configurações vivas não devem ser repostas por templates vazios.
- O supervisor troca dependências em etapas e conserva a versão anterior se o `pip` ou o `npm` falhar. Há um backup do código anterior do Sallers no diretório do app Enzonic A; sua remoção futura depende de conferir o backup e a estabilidade real.
- Para rollback do Manager, pare o processo, reponha o código anterior e mantenha os mesmos dados de produção. As migrações Supabase R47 são aditivas e não exigem apagar tabelas para rollback do código.

## Disponibilidade e segurança

- Não hospede bots de proprietários diferentes na mesma instância Enzonic. Se um novo cliente não couber no servidor destinado ao runtime dele, use um servidor com isolamento próprio ou deixe a operação em espera. Não diminua os limites de RAM para fazer o cálculo parecer caber.
- Não execute ZIPs arbitrários enviados por clientes no supervisor compartilhado. O catálogo de fontes é administrado pelo operador. Pastas separadas e retirada de variáveis de ambiente não impedem acesso entre processos com o mesmo UID.
- Não use GitHub Actions ou ZeroGPU como servidor permanente. ZeroGPU pode suspender, e a documentação não garante que uma conexão WebSocket de saída para o Discord mantenha o Space ativo.
- Se um provedor ficar inacessível, marque o estado como incerto. Só ative um segundo processo com o mesmo token Discord depois de confirmar a parada ou implementar e testar um lease com fencing no agente antigo.
- A chave `service_role` do Supabase fica somente no Manager. As tabelas `zenyx_runtime_*` negam acesso de `anon` e `authenticated`. Não grave tokens Discord nem stdout de bots nelas.

## Sinais de sucesso

- Bot: heartbeat recente gerado no evento `ready` e PID presente no supervisor.
- Servidor: API de recursos responde, cota de RAM/disco não está saturada.
- Banco: operações e eventos novos aparecem somente quando o registro foi habilitado com credencial de servidor.
- Pagamentos: exigir teste de criação, confirmação e entrega com as APIs próprias; o aviso de WebSocket de pagamentos no Sallers precisa de diagnóstico separado.
