# Relatório R50 — 19/10/2026 UTC

## Correções desta revisão

| Problema | Correção implementada |
|---|---|
| Alterar token acessava a raiz do servidor compartilhado | Leitura, listagem e escrita agora usam `/valtrex-apps/<id>/`. Caminhos que saem da aplicação são recusados. |
| Troca de token anunciava sucesso com reinício malsucedido | Validação real no Discord antes de gravar; leitura de confirmação; nova identidade salva antes do reinício; resultado pendente explícito. |
| Configuração apagada após falha de escrita | Removido delete/create do fluxo. Restauração tenta somente os arquivos alterados e informa quando não consegue restaurar. |
| Reinício dependia de hotfix/atualização inteira | Controle de processo deixa de aguardar a sincronização de código. Atualizações continuam pela sincronização existente. |
| Timeout tratado como arquivo ausente | Falha de consulta não dispara reconstrução automática do bot. Reparo de arquivo realmente ausente inclui proprietário. |
| Enzonic 500/D1 gerava mensagem extensa e novas operações inúteis | Erro com código e status estáveis; corpo SQL/HTML interno omitido; uma repetição GET dentro do prazo total; POST não é repetido automaticamente. Falha transitória do upload ZIP não inicia centenas de gravações individuais. |
| Erro Enzonic perdia o status no checkout | O último erro Enzonic é preservado; cliente recebe motivo controlado; erro final não continua dizendo “aguarde”. |
| Qualquer 401 era atribuído ao token Discord | Diagnóstico exige evidência de falha de login Discord; 401 de pagamentos não recebe esse diagnóstico. |
| Manager pouco organizado | Home compacta com resumo operacional e 13 áreas em botões, mantendo rotas e permissões. Select antigo continua atendido. |

Fontes Sallers/Buxx mantidas na revisão canônica R49, incluindo painel de botões, divisão `/painel`/`panel` e `/botconfig`, recuperação de slash, proteção da central e emojis. A vitrine pública mantém imagem + select + dois botões. A versão de sincronização de fontes continua R49-CODE-SYNC porque este patch altera o Manager, não esses templates.

## Evidências reais desta execução

Consultas autenticadas foram feitas com o `.env` anexado, sem mostrar tokens nos relatórios.

| Verificação | Resultado |
|---|---|
| Client API Enzonic com chave do anexo | HTTP 200; os dois servidores foram listados. |
| Chave enviada separadamente anteriormente | HTTP 401; não usada para sobrescrever o `.env`. |
| Servidor Python `575d4dae` | Limites consultados: 4096 MB RAM, 15360 MB disco, CPU 200%. Contêiner em execução. |
| Servidor Node `edee8577` | Limites consultados: 3584 MB RAM, 5120 MB disco, CPU 200%. Contêiner em execução, manifesto sem bots. |
| Upload de ZIP, extração, leitura exata, alteração e releitura | Aprovados nos dois servidores, cerca de 20,5 s e 20,8 s para o conjunto completo de operações, não para iniciar um bot. |
| Limpeza e preservação | Pastas de teste removidas; manifestos dos bots permaneceram byte por byte iguais. |
| Aplicação `e1d18801-5e81-4ec1-87e9-eaca46d66a59` | Heartbeat recente e token aceito pelo Discord (HTTP 200). |
| Registro slash do bot ativo | HTTP 200; 41 comandos no servidor configurado, incluindo painel/panel/botconfig. Zero globais por usar registro no servidor. |
| Aplicações `79917bfc-5a16-4304-b451-5de0454837a1`, `c050ad3b-377c-4d65-88ad-bf5a6f81fc39`, `9cd15bda-0cff-4a15-ac9d-96306da1da00` | Tokens remotos conferidos: HTTP 401 no Discord. Logs locais desses processos registram LoginFailure; supervisor interrompeu o ciclo após cinco tentativas. |

O erro D1/SQL 500 nas capturas é da infraestrutura interna do painel Enzonic; não foi reproduzido durante as consultas bem-sucedidas desta execução. O patch trata sua ocorrência, mas não modifica o banco de dados do provedor. As três credenciais Discord rejeitadas precisam ser substituídas pelo dono de cada bot usando **Alterar token**. Não foram trocadas por tokens de outras aplicações.

## Testes automatizados

Os comandos, resultados e evidências resumidas estão em `R50-VERIFICACAO.json`:

- Suíte Node do Manager, incluindo publicação da central, checkout, fontes canônicas, permissões, supervisor, geração de heartbeat, arquivos isolados, token, falhas HTTP e painel.
- Suíte Python do Manager: 23 testes, incluindo controle de processos, dependências e integrações de fontes.
- Testes novos usam respostas HTTP simuladas para reproduzir 401/403/404/429/500 e falha de reinício sem executar ações em bots de clientes.

## Limites ainda presentes

Não houve novo login simultâneo de dois bots em produção nem restart real dos três bots rejeitados, pois faltam tokens válidos desses bots. O registro slash foi consultado na API; não equivale a clicar em cada comando em um cliente Discord. Não foram feitos pagamentos/entregas Robux reais nem ensaios de carga. Nenhum teste é apresentado como prova de funcionamento de todas as integrações externas.

O supervisor atual permite múltiplos processos do mesmo proprietário; diretórios e watchdog de RSS não fornecem isolamento de kernel nem cota rígida de CPU por bot. Hospedagem de código arbitrário de usuários diferentes na mesma instância continua bloqueada. Os limites consultados não garantem uma quantidade fixa de bots.

A arquitetura anterior permanece: Manager fora das instâncias, adaptadores de provedores, supervisor Enzonic, heartbeat Discord e registro Supabase opcional. Hugging Face gratuito/ZeroGPU permanece fora da admissão para hospedagem contínua. Não houve novo Space, migração Supabase em produção ou garantia de 24/7 nesta revisão. Acesso ao host XSystems do Manager não foi estabelecido; o pacote precisa ser aplicado lá.
