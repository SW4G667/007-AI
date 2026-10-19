# Manutenção — R50

- Use o patch para atualizar uma instalação ativa. Mantenha backup de `.env`, bancos, configurações, estoque e certificados do host antes de qualquer extração. O ZIP completo inclui dados locais e credenciais privadas.
- HTTP 401 **Discord**: redefina o token no Developer Portal e use Alterar token na aplicação correta. Não use o token de outro bot para tentar corrigir.
- HTTP 401/403 **Enzonic**: verifique chave Client API e acesso ao servidor. A chave do anexo foi aceita durante esta execução, mas isso não garante validade futura.
- HTTP 500/D1/502/503: falha do provedor. A R50 limita a repetição de leitura e evita uploads individuais em cascata. Não repita compras nem reinícios continuamente.
- Se Alterar token mostrar reinício pendente, a credencial validada já foi gravada. Consulte estado/logs e use Reiniciar quando o provedor estiver disponível.
- Iniciar/Reiniciar não aplica hotfix de código antes da ação. Use a sincronização de perfis/fontes do Manager para atualizar bots, preservando suas configurações e bancos. Fontes canônicas continuam R49-CODE-SYNC.
- Contêiner running não significa bot conectado. Verifique heartbeat recente, bot ID, geração e PID quando disponíveis.
- Comandos do Sallers ativo estão registrados no servidor configurado. Se não aparecem em outro servidor, confira vínculo e escopo `applications.commands`, permissões do usuário e recarregue o Discord.
- Execute `node scripts/diagnostico-enzonic.cjs` no host do Manager para diagnosticar a rede usada em produção. Não divulgue tokens nem arquivos privados.
- Não exceda RAM/disco e não misture proprietários no supervisor atual. O servidor Node e o Python têm runtimes distintos. Não ative failover com o mesmo token sem confirmar que a instância anterior encerrou.
