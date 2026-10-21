# Operação e recuperação R52

1. Antes de aceitar um pedido, confirme `GET /api/client/servers/{id}` com HTTP 200 e runtime esperado. HTTP 401 requer nova Client API key; HTTP 404 nas rotas de arquivos requer SFTP funcional.
2. Para XSystems, confirme que o Manager principal já saiu do servidor e que o contêiner está dedicado ao Buxx. A proteção `HOST_OCCUPIED_BY_OTHER_PROCESS` evita substituir o startup do Manager.
   A mesma proteção vale para a Enzonic: um contêiner ligado sem heartbeat válido do supervisor não recebe deploy nem sincronização automática. Migre o bot legado fora do fluxo automático e confira a inicialização antes de liberar pedidos novos.
3. Verifique por SFTP a pasta `/valtrex-apps/<id>/`, o manifesto `/.valtrex-supervisor.json` e o arquivo de heartbeat da aplicação. Nunca interprete apenas o estado `running` do contêiner como bot online.
4. Ao falhar um upload, consulte `HOST_UPLOAD_FAILED`/`HOST_FILE_TRANSPORT_MISSING`; não repita POSTs sem confirmar o que foi gravado. A R52 evita cascatas de escritas depois de 401, 404 ou 5xx.
5. Ao vencer um plano, o bot deve parar. Se a API cair, confira `appStopped` e `lastStopRetryAt`; o stop é repetido a cada 60 segundos no máximo. A exclusão definitiva ocorre após sete dias e espera confirmação do provedor.
6. Substitua credenciais da Enzonic e da XSystems após o primeiro deploy bem sucedido. Nunca publique o ZIP completo ou o `.env` no GitHub.
