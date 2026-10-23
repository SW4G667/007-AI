# Auditoria R56 sobre R55

## Base e integridade

Base: `VALTREX_MANAGER_COMPLETO_R55.zip`, SHA-256 `2e9a5d3cf753db5583eba2de1957b5151b644e4d9b42fc57702866d0dec7c835`. O hash foi comparado ao manifesto SHA256 R55 local antes da geração do delta. Os valores do `.env` e dos bancos privados da base não fazem parte desta auditoria ou do patch. Nenhum ZIP completo R56 é gerado.

## Defeitos e evidências

| Item | Causa/evidência | Estado |
|---|---|---|
| Queda coletiva por leitura temporária | Supervisor tratava erro de JSON como lista vazia e encerrava filhos; dois runtimes físicos reproduzidos | CORRIGIDO E TESTADO |
| Manifesto apagado após 404 | Conteúdo podia responder 404 apesar de a listagem confirmar arquivo; mutação agora aborta | CORRIGIDO E TESTADO |
| Integridade A/B ao instalar/reiniciar C | Hashes, PIDs e manifesto preservados nos fixtures de três bots, com upgrade e upload incerto | CORRIGIDO E TESTADO |
| Perda de produtos já ocorrida em produção | Não há snapshot/backups remotos atuais para comparar e restaurar o incidente | NÃO REPRODUZIDO em produção; REQUER DADO/ACESSO para recuperar dados reais |
| Isolamento forte entre donos | Mesmo UID não é sandbox; restrição existente não foi removida | FORA DO ESCOPO de um patch lógico; exige contêineres separados |
| Sync slash Sallers | Repetição limitada apenas em on_ready deixava bot conectado sem comandos; retry em background | CORRIGIDO E TESTADO localmente; CORRIGIDO SEM VALIDAÇÃO EXTERNA no bot novo |
| Comprar produto | Emoji recusado 50035 podia interromper o cartão e deixar estado parcial; retry seguro sem duplicar mensagem | CORRIGIDO E TESTADO em API simulada; erro real sem log novo NÃO REPRODUZIDO |
| Buxx imports slash | Rank/profile importavam bootstrap completo; agora usam serviço de estatísticas independente | CORRIGIDO E TESTADO: 20 comandos carregam sem iniciar Gateway |
| Painéis e teste | Payloads V2 4+3, seta superior/página extra, funções reais, fallback e registry validado | CORRIGIDO E TESTADO em serialização; CORRIGIDO SEM VALIDAÇÃO EXTERNA visual |
| Emojis | Inventário por item em EMOJIS-R56.json; assets/aliases/persistência anteriores preservados | Auditados localmente; validade da aplicação ativa REQUER DADO/ACESSO |
| XSystems Buxx | Chave fornecida autentica conta/servidor/recursos (200). Files, upload, startup e console respondem 404; SFTP TCP2022 recusado antes da senha. Recursos indicavam host offline | BLOQUEADO PELO PROVEDOR a partir deste ambiente; não houve upload/power live |
| Enzonic | Última leitura retornou WAF1010 antes da autenticação; abrir painel web não prova acesso API | BLOQUEADO PELO PROVEDOR neste ambiente; não diagnosticado como chave inválida |
| ShardCloud402/VCloud | Integrações preservadas, sem credenciais/ambiente sandbox novos para validar operação real | REQUER DADO/ACESSO; nenhuma API foi inventada ou contornada |
| Rollout involuntário ao trocar template | Job automático podia aplicar fonte nova e reiniciar cliente no boot do Manager; desativado por padrão, teste sem escritas | CORRIGIDO E TESTADO |
| Financeiro/expiração/canal-comandos | Regressões existentes mantidas e executadas na suíte | CORRIGIDO E TESTADO para cenários locais existentes; live não executado |

## Implantação e limitações

Não houve implantação em produção. Aplicar este patch altera o Manager e seus templates. Clientes já entregues exigem atualização de código com backup por app; supervisor antigo requer preparação do arquivo e manutenção planejada. Uma atualização do Manager não equivale à prova de que todo bot hospedado já recebeu o código novo.

A migração do supervisor não reinicia os apps saudáveis. Uma reinicialização física única ainda interrompe todos os processos do contêiner: a recuperação automática depende do manifesto e do disco persistentes. Não foi medida latência p95 de produção nem disponibilidade comercial de nenhum provedor. Nenhum valor pago foi criado ou aprovado para teste real.

## Artefatos e verificação

Veja `PATCH-MANIFEST.json`, `INSTALACAO-R56.md`, `ROLLBACK-R56.md`, `TESTES-R56.md`, `PERSISTENCIA-R56.md` e `R56-DRYRUN.json`. O instalador compara hashes da R55, recusa código local divergente e preserva dados privados. Não existe declaração de zero erros ou de sucesso live sem evidência.
