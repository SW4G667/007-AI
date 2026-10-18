# Relatório técnico R49 — Zenyx Application

## Escopo

A revisão R49 parte do código R48 e das fontes canônicas Sallers (Python) e Buxx (Node). Mantém a arquitetura existente: Manager externo, escolha de provedor compatível, supervisor por instância Enzonic, fonte por aplicação, heartbeat do bot, Supabase opcional para registro e Hugging Face gratuito sem admissão para hospedagem contínua.

## Causas tratadas

| Sintoma | Causa observada no código | Correção |
|---|---|---|
| Bot leva tempo para iniciar ou reinicia sem conectar | Após um primeiro start, uma espera curta podia provocar outro restart enquanto o Discord ainda iniciava. | Uma ação gera uma única transição; heartbeat/geração são verificados e o estado continua `starting` até confirmação. |
| Sallers online sem comandos slash | A sincronização inicial podia falhar ou publicar em escopo diferente do servidor. | Verificação e reconciliação dos comandos no servidor configurado, com tentativas limitadas. |
| Sallers demora para entrar no Discord | Configuração dependia de API comercial externa mesmo com credenciais locais autorizadas. | Fallback local e timeout menor na consulta externa. |
| Buxx sem comandos slash | Registro global ou guild sem conferência posterior. | Descoberta do servidor vinculado, consulta, verificação e repetição limitada. |
| Central de gerenciamento some do canal | Publicações concorrentes de inicialização e comando podiam trocar a mensagem salva. | Serialização, edição da mensagem do bot e gravação segura de substituição. |
| Emoji de plano aparece como texto ou demora | Emojis de compra eram sincronizados tarde na fila e a inicialização aguardava o lote todo. | Prioridade aos emojis usados na vitrine e sincronização em segundo plano, com atualização após conclusão. |
| Painéis administrativos confusos | Homes extensas ou formato Components V2 na entrada. | Embed clássico compacto com botões de categoria em `/painel`, `/panel` e `/botconfig` de Sallers e Buxx. |

## Evidência e limites

O arquivo `R49-VERIFICACAO.json` lista comandos de teste, contagens e o que permaneceu sem ensaio real. Os testes locais reproduzem caminhos de registro, painel, publicação e supervisor, mas não demonstram login do bot Discord em produção.

A Client API Enzonic respondeu 401/403 neste executor com as chaves disponíveis, logo não foi possível certificar envio de arquivos, start, restart ou dois bots simultâneos na instância real. A causa exata da negativa requer inspeção da chave e permissão no host/provedor. A revisão não modifica permissões da conta Enzonic. APIs comerciais e pagamentos externos também não foram certificados ponta a ponta nesta revisão.

O Manager não pode garantir capacidade fixa para “vários bots” só com limites anunciados do contêiner. Supervisor e diretórios separam processos do **mesmo proprietário**, mas não são isolamento seguro para usuários diferentes. O limite configurável de RAM é watchdog de RSS e a CPU individual não possui limite rígido. O status `running` do contêiner não prova conexão do Discord. Disponibilidade 24/7, sincronização imediata dos comandos e pagamentos sem falha dependem de provedores externos.
