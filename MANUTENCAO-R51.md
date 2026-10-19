# Manutenção R51

- Mantenha backups de `.env`, bancos, configurações, estoque e certificados antes de instalar o patch. O ZIP completo inclui dados locais e credenciais privadas; o patch é a opção para instalação ativa.
- Confirme a linha `[VALTREX] R51`, sincronização de perfil `R51-CODE-SYNC`, heartbeat recente e comando `/painel` no servidor Discord correto. Se slash não aparecer, confira guild, convite com `applications.commands` e o registro na API do Discord.
- Um token Discord com HTTP 401 exige redefinição no Developer Portal e uso de **Alterar token** na aplicação correspondente. O Manager valida o novo token antes de gravar.
- Para erro 401/403 Enzonic, confira chave Client API e acesso ao servidor. Para 500/D1, timeout ou quota, aguarde recuperação do provedor; não repita uploads ou reinícios em sequência.
- Se um emoji personalizado deixar de existir, sincronize os assets dessa aplicação. Os painéis principais usam Unicode de reserva para manter os botões acionáveis.
- O servidor Node e o Python têm runtimes distintos. A quantidade de bots simultâneos depende de RAM, CPU, disco, API e tokens válidos. O supervisor não fornece isolamento de kernel entre proprietários; não habilite multiusuário arbitrário na mesma instância.
- Não rode duas cópias do mesmo token no failover sem confirmar que a anterior parou. Um contêiner `running` não é prova de login Discord.
- O acesso XSystems disponível nesta execução permite ler o estado e os recursos, mas os endpoints de console e arquivos testados retornaram 404. Para diagnóstico de produção, obtenha os logs no painel do host.
