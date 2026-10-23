# Alterações R56

- Supervisor: falha temporária de leitura/JSON preserva processos; erro é sinalizado no heartbeat. HTTP 404 não autoriza zerar um manifesto cuja existência foi confirmada.
- Persistência: atualização de C preserva dados mutáveis e entradas de A/B; controles individuais não reiniciam o contêiner com outros bots. Identificadores inválidos são recusados em vez de normalizados para um caminho diferente; entrypoints e links são verificados pelo supervisor.
- Migração: supervisor versão 13 pode ser preparado em disco sem parar uma versão 12 saudável; ativação no próximo reinício planejado.
- Sallers: `/panel` e `/botconfig` mantêm funções distintas, saudação e botões em Components V2 sem cor lateral. Configuração distribui categorias em 4+3, navegação superior e página adicional. Nenhuma categoria existente foi removida.
- Sallers: falhas de sync slash são reconciliadas com backoff enquanto o Gateway continua conectado. `/painel` duplicado continua removido.
- Compra: carrinho reenvia uma vez com Unicode quando o Discord recusa emoji; falhas incertas preservam mensagem e não criam carrinho duplicado.
- Buxx: configuração 4+3 com navegação superior; estatísticas foram separadas do bootstrap para que carregar `/rank` e `/profile` não inicialize o Gateway por importação circular.
- Manager: painel de teste usa emojis do registry validado, prioridade inclui information/sparkles; gerenciamento apresenta identificação e recursos disponíveis sem campos vazios extensos.
- Atualizações de clientes: trocar a fonte no Manager não dispara rollout automático por padrão; sincronização/reinício de cliente exige ação administrativa explícita.
- Instalador: patch estritamente incremental sobre R55, dry-run, hashes da base, proteção contra overwrite divergente, instalação idempotente e rollback somente de código.
