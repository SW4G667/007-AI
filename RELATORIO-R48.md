# Relatório técnico R48 — Zenyx Application

## Arquitetura e escopo

O Manager continua separado dos provedores de execução. Ele seleciona um slot conforme runtime e capacidade, envia a fonte canônica, grava o manifesto e controla processos pelo supervisor da instância. A Enzonic A executa Python 3.12 com cota observada de 4096 MB de RAM e 15360 MB de disco. A Enzonic B executa Node 24 com cota observada de 3584 MB de RAM e 5120 MB de disco. Ambas reportaram 200% de CPU. O token Client API novo autenticou nas duas instâncias, mas fica apenas no ambiente privado do Manager; o valor não integra os artefatos.

```text
Manager externo
  ├── escolha de provedor e runtime
  ├── ShardCloud existente
  ├── Enzonic A (Python) e B (Node) via Client API Pterodactyl
  │    └── supervisor, manifesto, pastas e processos por bot do mesmo dono
  ├── Supabase opcional: registro operacional com service_role privado
  └── Hugging Face gratuito: sem admissão de bots gerenciados
```

O supervisor v12 controla múltiplos processos de um proprietário com fila, reinício e backoff. O limite configurável de memória é monitorado por RSS. A instância não oferece isolamento seguro de código arbitrário de proprietários distintos nem quota rígida individual de CPU; o Manager bloqueia essa mistura. Não há migração automática de um bot ativo entre provedores durante uma partição de rede, pois duas conexões simultâneas com o mesmo token precisam de um lease/fencing comprovado.

## Causas e correções do relato atual

| Sintoma | Causa observada | Alteração R48 |
|---|---|---|
| Upload do bot demora e o bot parece não iniciar | A fonte Sallers contém 1.298 arquivos; o caminho anterior fazia uma requisição de escrita para cada arquivo. Atualizações de perfil repetiam o padrão. | Envio de ZIP assinado e descompactação pela Client API, verificação do arquivo principal e marcador de revisão. Fallback antigo permanece para painéis sem upload assinado. |
| Ação de iniciar acusa `HOST_STARTUP_UNSUPPORTED` embora o bot esteja conectado | Uma leitura isolada do heartbeat falhou, e o Manager tentou reconfigurar o egg em execução. | Nova consulta do estado e espera curta por heartbeat antes da reconfiguração; nova leitura depois de gravar o supervisor. Teste de regressão reproduz uma leitura falha. |
| `[ChangeBio] ConnectionResetError` repetido e entrada lenta no Discord | Chamadas REST síncronas de bio antes do `bot.run` e repetição frequente sob falha de rede. | Sincronização de emojis e bio passam ao plano de fundo; bio usa timeout, exclusão mútua e backoff de rede. |
| Painel de planos ocupa uma mensagem grande | O painel R47 publicou cartão com texto e botões para cada plano. | Publicação com imagem, um select e dois botões. Imagem local é anexada também no comando de envio. |

O `backend.vulcanapps.com.br` e `payments.vulcanapps.com.br` não resolveram em consulta de rede nesta execução. Essa indisponibilidade externa continua separada do Gateway do bot e impede afirmar que o fluxo de pagamentos foi corrigido. O código não pode restaurar uma API externa sem acesso ao respectivo serviço e testes de transação. O bot agora evita repetir mudanças de bio agressivamente quando a rede falha.

## Evidência executada em 18/10/2026

| Ensaio | Resultado |
|---|---|
| API Client nos dois slots | Autenticação com a chave nova; A e B `running`, supervisor v12 com heartbeat recente. |
| Envio da fonte inteira | A fonte Sallers R48 tinha 1.298 arquivos, ~9,1 MB comprimidos. Envio ao diretório temporário da B em 14.479 ms; `bot.py`, `core/change_bio.py` e manifesto canônico coincidiram por SHA-256; diretório removido. Nenhum bot Python foi iniciado na B. |
| Atualização do Sallers real | Três arquivos de código atualizados na A, `config.json` e `manager_runtime.json` mantiveram hash; nova conexão Discord observada em 20.963 ms, com PID novo. O estado posterior foi `running`. |
| Ação de iniciar no supervisor ativo | Retornou `already-running` após a correção, sem reconfigurar o egg. |
| Processo Node de prova | Pequena aplicação Node provisionada na B em aproximadamente 30 s, PID observado, removida após o teste. Não usou token Discord. |
| Publicação de planos | Testes confirmam select, exatamente dois botões, ausência de cartão e anexo de banner local. |
| Suítes de regressão | 111 Node Manager, 23 Python Manager, 137 Python Sallers: 271 aprovações, zero falhas na suíte controlada. |
| Arquivos protegidos | 19 arquivos privados locais mantiveram SHA-256; ZIP foi inspecionado recursivamente contra segredos conhecidos e não inclui `.env`, configuração de produção ou banco do cliente. |

O primeiro ensaio de atualização na A encontrou o erro transitório do heartbeat; o rollback do código antigo ocorreu e o bot permaneceu conectado. Após corrigir o caminho, a segunda atualização concluiu e reconectou. Assim, a tabela usa a tentativa concluída, sem esconder a falha anterior.

**Verificação posterior às 18:06 UTC:** `bot.py` ainda continha a entrada em segundo plano R48 e `core/change_bio.py` ainda continha o backoff R48; o heartbeat Discord tinha bot ID e o estado era `running`. Porém, `.valtrex-canonical.json` voltou a declarar `patchRevision=R47` depois da atualização. Algum processo regravou esse marcador; a origem não foi confirmada nesta execução. A distribuição persistente da revisão R48 depende da instalação do Manager R48 no host principal e de nova observação após a sincronização. O marcador isolado não prova que os módulos de código foram revertidos, mas essa divergência impede declarar a atualização remota totalmente estabilizada.

## Verificações ainda necessárias em produção

- Manager instalado no host principal: este executor não tem controle desse processo; é preciso extrair o ZIP e colocar a chave Client API atual no `.env` privado. Os valores antigos de `.env` foram preservados.
- Bot JavaScript com token próprio: somente processos Node comuns foram testados remotamente. Não há prova de login real do Buxx na instância B.
- Dois bots Discord reais simultâneos, compra de Robux, pagamento Pix/IMAP e confirmação bancária: não testados de ponta a ponta nesta revisão.
- Persistência do registro Supabase pelo Manager implantado: esquema e políticas R47 foram testados, mas a escrita do processo real ainda depende da configuração privada de `service_role`.
- Hugging Face: Static não tem processo Python/Node no servidor, ZeroGPU/Gradio gratuito suspende e não serve como host durável, Docker não estava liberado na conta. O Space existente não foi apagado nem alterado.

O status `running` do contêiner Pterodactyl isoladamente não comprova que um bot esteja conectado ao Discord; o Manager consulta heartbeat de aplicação. Nenhum número fixo de bots ou disponibilidade permanente é garantido para as cotas compartilhadas.
