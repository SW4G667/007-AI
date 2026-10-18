# Relatório técnico R47 — Zenyx Application

## Arquitetura efetivamente viável

```text
Manager (hospedagem externa, controlada pelo operador)
  ├── API ShardCloud existente: aplicações independentes do provedor
  ├── API Client Pterodactyl autenticada
  │     ├── Enzonic A: Python 3.12, supervisor v12, somente um proprietário
  │     └── Enzonic B: Node 24, supervisor v12, somente um proprietário
  ├── Supabase: registro operacional opcional, acesso apenas do Manager
  └── Hugging Face Spaces gratuitos: sem admissão para bots Discord
```

O Manager escolhe slots Enzonic pelo runtime real e pelos recursos. `providerCapabilities.js` declara compatibilidade, cotas, isolamento e limites de cada candidato. A verificação no momento do deploy lê o manifesto remoto dentro do bloqueio de atualização e impede que outro proprietário entre numa instância compartilhada. Configurações legadas sem proprietário verificável bloqueiam novos clientes. A escolha de host para um cliente existente continua vinculada ao provedor salvo, preservando ações e licenças.

Os supervisores mantêm processos, diretórios, dependências e estados separados. Instalam Python em `.deps.next` e Node em `.node-deps.next` antes de trocar a versão ativa. Fazem backoff de falhas e interrompem processos que ultrapassam o orçamento RSS configurado. **Não há isolamento por contêiner para cada bot, limite rígido individual de CPU, nem hospedagem segura de código arbitrário de vários clientes no mesmo servidor.** Por isso, Enzonic aceita um único proprietário por instância. Dependências e logs brutos emitidos pelo processo ainda compartilham o contêiner; os eventos estruturados do registro contêm somente códigos e métricas.

## Hugging Face: verificação de conta e produto

Identidade conectada: `china12n`, conta sem PRO. Permissões OAuth do conector: `read-repos`, `read-mcp`, `profile`, `openid`, `jobs`; **sem escrita em repositórios**. A conta tem um Space público visível: `china12n/007-ai-agent-runtime`, Gradio/ZeroGPU, ativo e com bucket ligado. Seu README descreve um runtime de outro aplicativo, com estado persistente; ele não foi alterado nem apagado.

| Opção exibida | Execução real | Admissão de bots nesta conta |
|---|---|---|
| Static | HTML/JavaScript no navegador, sem servidor de bot | Não |
| Gradio + ZeroGPU | Python para app Gradio e funções GPU com cota | Não para hospedagem durável |
| Docker | Poderia empacotar Python e Node, mas aparece pago na conta | Indisponível sem plano compatível |
| CPU Basic | 2 vCPU, 16 GB RAM e 50 GB efêmeros na tabela geral; criação de novo Gradio/Docker requer plano pago | Desabilitado na captura |

As [regras de criação](https://huggingface.co/docs/hub/spaces-overview) dizem que a conta gratuita em boa situação pode hospedar até dois Spaces Gradio/ZeroGPU. A [documentação ZeroGPU](https://huggingface.co/docs/hub/spaces-zerogpu) limita o uso gratuito de GPU a cinco minutos por dia e descreve execução dinâmica de funções decoradas; isso não concede uma GPU ou máquina dedicada a bots permanentes. As [regras de rede e ciclo de vida](https://huggingface.co/docs/hub/spaces-overview) permitem saída nas portas 80, 443 e 8080 e dizem que hardware gratuito dorme e para de executar se ficar sem uso. O estado atual do Space existente expôs `gcTimeout=172800` segundos (48 h), mas a documentação não declara que WebSockets de saída para o Discord reiniciem o contador de atividade. Não há mecanismo oficial gratuito comprovado de execução contínua. Não foi criada rotina de keepalive.

## Enzonic: evidências remotas

O último token de conta fornecido pelo usuário autenticou na Client API e listou **ambos** os servidores. Os valores antigos do `.env` não foram modificados. A nova variável `ENZONIC_SHARED_API_KEY` permite configurar esse acesso no Manager instalado, sem incluir o segredo nos ZIPs.

| Servidor | Runtime medido | Cota da API | Resultado |
|---|---|---|---|
| A `575d4dae` | Python 3.12.15 | 4096 MB RAM, 15360 MB disco, 200% CPU | Dois processos de teste simultâneos e reinício individual; Sallers real conectou ao Discord após correção do `pip` |
| B `edee8577` | Node 24.21.0 | 3584 MB RAM, 5120 MB disco, 200% CPU | Dois processos de teste simultâneos e reinício individual; sem token de um bot JS de teste para validar Gateway real |

O erro `No space left on device` era do `/tmp` montado com **100 MB**, não da cota de disco de 15 GB. O supervisor v12 define `TMPDIR` dentro do diretório da aplicação e limpa essa pasta após instalar. A instalação seguinte concluiu e o Sallers produziu heartbeat recente com bot ID e PID 58; a API reportou 153 MB de RAM, 1048 MB de disco e 5,248% de CPU no contêiner. `config.json` e `manager_runtime.json` remotos foram preservados por hash durante o envio do código. O aviso `[PaymentWS] API indisponivel (Connection error)` apareceu após o bot iniciar; a conexão de pagamentos depende dessa API externa e segue sem validação ponta a ponta.

O código remoto do Sallers foi enviado por URL assinada da API e descompactado após backup do código antigo. O servidor B foi atualizado para a imagem Node 24 permitida pelo painel. O SFTP não pôde ser usado neste executor por falta de acesso TCP; a API HTTPS de arquivos funcionou. Nenhum projeto Hugging Face foi editado.

No servidor B com supervisor v12, um teste adicional iniciou dois processos do mesmo proprietário, recusou um terceiro com proprietário diferente **antes do upload**, reiniciou o primeiro sem trocar o PID do segundo e removeu os dois processos de teste. O erro de recusa foi `HOST_TENANT_ISOLATION_UNAVAILABLE`.

## Supabase e proteção de dados

O projeto existente `zx-sparkle-cart` (`nrtsagqxlsmtkijetnya`) já possui tabelas `valtrex_*`; por isso a migração foi feita nele sem criar um projeto pago. Duas migrações **aditivas** foram aplicadas: servidores, bots, operações, eventos e métricas de recursos. As quatro tabelas novas têm RLS ativo, sem leitura para `anon`/`authenticated` e com privilégios de servidor apenas para `service_role`. Não foi feita alteração em tabelas comerciais ou dados existentes.

Uma transação SQL de teste criou um servidor, bot, operação e evento, confirmou quatro linhas e foi revertida. Consulta posterior confirmou zero linhas de teste. O adaptador `supabaseRuntimeRegistry.js` replica estado e eventos somente quando `ZENYX_RUNTIME_REGISTRY_ENABLED=true` e as duas variáveis de servidor estão presentes. Neste executor não havia uma credencial `service_role` para o processo do Manager; logo **a escrita real do Manager em produção ainda não foi testada**. O adaptador não envia token de bot, conteúdo de `.env` ou logs brutos; erros de sincronização não derrubam o bot.

## Matriz de testes e limites

| Teste solicitado | Resultado verificável |
|---|---|
| Python real no Discord | Aprovado para o Sallers existente no servidor A: heartbeat `ready` recente após instalação |
| Estado do bot no Manager | Consulta real `sharedPteroApps.status()` retornou `running` em 18/10/2026 08:23:41 UTC; heartbeat tinha 6,49 s e PID 58. É uma observação pontual, não garantia de disponibilidade contínua |
| JavaScript real no Discord | Pendente: processo Node real e dependências Buxx testadas, mas não há token de bot JS de teste livre |
| Dois bots Discord simultâneos | Pendente; dois processos comuns por runtime foram testados, sem afirmar dois Gateways |
| Logs | Console remoto consultado por WebSocket autenticado; eventos estruturados separados por app no Supabase apenas após configurar o Manager |
| Reiniciar e encerrar | Aprovado em processos de teste em ambos os servidores; segundo PID não mudou no reinício do primeiro |
| Falha e backoff | Testes locais; simulação remota de queda de bot de cliente não executada |
| Indisponibilidade do provedor | Pré-verificação e erro honesto no Manager; migração automática de bot já ativo ainda não habilitada |
| Reconexão | Sallers voltou ao Gateway depois do reinício controlado do supervisor A; failover entre provedores não comprovado |
| Manager → provedor | Client API autenticada, deploy e controle reais; o app Sallers remoto testado não consta no banco local desta cópia do Manager, então o fluxo de cliente ponta a ponta permanece pendente |
| Supabase | Schema, RLS e transação de teste aprovados; adaptador testado com resposta HTTP simulada; escrita do Manager real pendente de chave privada |
| Segredos | ZIPs verificados por varredura recursiva de valores conhecidos; probes remotas não herdaram chaves de infraestrutura; não há prova de que todo código de cliente nunca imprima seu próprio token |
| RAM/CPU/disco | Cotas e métricas do contêiner lidas da API. Não há garantia de quantidade fixa de bots nem limite rígido individual de CPU |

Nos testes offline R47: **109 testes Node do Manager/Buxx, 23 Python do Manager e 135 do Sallers; 267 aprovados e zero falhas na suíte controlada**. O smoke do Sallers carregou 223 cogs, 37 comandos slash e 32 listeners; uma falha injetada em `modules.cloud` não desmontou tickets. O Buxx carregou comandos e eventos até o login interceptado, sem Gateway real. Testes IMAP de integração externos à pasta `tests/` exigem serviço/credenciais de teste e não foram tratados como aprovados.

O teste da vitrine antes dependia de preços no banco privado; agora usa uma amostra em memória. A suíte do Manager passou também em uma extração limpa do ZIP, sem `.env` ou banco de clientes. O workflow `.github/workflows/zenyx-r47.yml` executa os testes Node e Python do Manager na branch privada `zenyx-manager-r47`, sem receber segredos; [a execução remota 39111778604 passou](https://github.com/SW4G667/007-AI/actions/runs/39111778604) com 109 testes Node e 23 Python. Os 135 testes do Sallers não fazem parte do CI. GitHub Actions não executa bots permanentemente.

## Disponibilidade e próximos marcos reais

Sem um runtime gratuito e contínuo confirmado no Hugging Face, o provedor HF permanece indisponível para bots. O Manager não ativa failover de bot já conectado durante partição de rede: iniciar a mesma credencial Discord em dois servidores sem confirmar a parada do anterior cria conflito. Um protocolo de lease/fencing no agente, monitor de falhas e teste com dois tokens próprios serão necessários antes de habilitar migração automática. A capacidade gratuita da Enzonic também depende da cota e disponibilidade do provedor.

As tabelas do Supabase estão prontas. Para verificar persistência real, a hospedagem privada do Manager precisa receber `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY`. A conta Hugging Face conectada precisa de permissão de escrita para qualquer novo Space, embora essa permissão sozinha não torne ZeroGPU uma hospedagem 24/7. O Manager principal e o Buxx de cliente não foram implantados nesta execução. Nenhum recurso pago foi ativado.
