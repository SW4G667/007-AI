# Zenyx Application / Valtrex Manager — R47

## Instalação

1. Faça backup da instalação em uso. Pare apenas o processo do Manager.
2. Extraia `VALTREX_MANAGER_PATCH_R47.zip` ou `VALTREX_MANAGER_COMPLETO_R47.zip` na pasta que contém `index.js`, substituindo o código.
3. Preserve `.env`, `config.json`, `databases/`, estoques e dados de cada bot. Esses arquivos de produção não estão nos ZIPs. O ZIP completo é uma base de código, não um backup dos dados do cliente.
4. Use Node.js 22.19 ou superior no Manager, execute `npm ci --omit=dev --no-audit --no-fund` e inicie-o. A identificação esperada no console é `[VALTREX] R47`.
5. Para usar a Client API dos dois servidores Enzonic, defina `ENZONIC_SHARED_API_KEY` **no ambiente privado do Manager** com a chave de conta que realmente acessa ambos. Preserve as demais variáveis `.env`.
6. Para o registro opcional Supabase, coloque `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` e `ZENYX_RUNTIME_REGISTRY_ENABLED=true` no ambiente **privado do Manager**. Aplique as migrações em `supabase/migrations/` somente se ainda não existirem. A chave `service_role` nunca entra no bot cliente, no Space, no GitHub ou em código enviado ao navegador.

## Painéis dos bots

- Sallers e Buxx: `/painel` abre tarefas diárias; `/botconfig` abre loja, ticket, personalização, automações e configurações. As opções de categorias antigas continuam nas respectivas telas. No Buxx, `/panel` segue como alternativa.
- No Sallers, cada extensão carrega separadamente. A falha em uma extensão não desmonta `TicketConfigCog` nem as outras. A recuperação de uma categoria é limitada ao módulo correspondente e respeita o plano.
- O Buxx recebeu registro de ponto e resumos de pedidos. Os resumos não são saldo bancário.

## Execução em provedores

- Servidor Enzonic Python A: Python 3.12; cota observada de 4096 MB de RAM, 15360 MB de disco e 200% de CPU. Supervisor v12 instala dependências em pasta temporária do bot; o `/tmp` do contêiner tem apenas 100 MB e causava falha do `pip`.
- Servidor Enzonic JavaScript B: Node 24.21.0 observado; cota de 3584 MB de RAM, 5120 MB de disco e 200% de CPU. Supervisor v12 controla processos separados.
- Cada instância compartilhada aceita **um único proprietário Discord**. Mais de um bot do mesmo proprietário é permitido apenas enquanto houver recursos. Pastas e PIDs separados não são isolamento seguro entre clientes. A proteção de RAM é verificada periodicamente por RSS, sem limite rígido por kernel nem quota individual de CPU.
- Hugging Face gratuito: **desabilitado como host de bots gerenciados** nesta revisão. O Space ZeroGPU é destinado a demos Gradio e pode suspender. O conector desta sessão só permite leitura dos repositórios. O Space existente `china12n/007-ai-agent-runtime` serve outro aplicativo e foi preservado.

## Antes de criar outro Space no Hugging Face

Para hospedar bots Discord continuamente no plano gratuito mostrado nos prints, **não selecione nenhuma opção nem crie um novo Space**: Static não executa um servidor Python/Node, Docker está pago e Gradio/ZeroGPU não garante operação contínua. Se quiser apenas um laboratório de demonstração, use o nome `zenyx-bot-runner-lab`, selecione **Gradio → Blank → ZeroGPU**, visibilidade **Private**, Storage Bucket e Dev Mode desligados. Não coloque token Discord nesse laboratório nem o associe à hospedagem dos clientes.

A documentação oficial informa que contas gratuitas em boa situação podem hospedar até dois Spaces ZeroGPU, com cota de 5 minutos diários de uso de GPU por conta. O hardware CPU Basic aparece com preço horário zero, mas a criação de um Space Gradio/Docker em computação comum exige plano pago. Recursos da tabela CPU Basic não foram tratados como recursos garantidos do ZeroGPU. A suspensão do Space encerra seus processos; nenhuma rotina artificial de manutenção acordada foi implementada.

Fontes: [Spaces](https://huggingface.co/docs/hub/spaces), [Spaces Overview](https://huggingface.co/docs/hub/spaces-overview), [ZeroGPU](https://huggingface.co/docs/hub/spaces-zerogpu), [GPU Spaces](https://huggingface.co/docs/hub/spaces-gpus).

## Estado dos testes

O Sallers existente na Enzonic conectou ao Discord após o reparo da pasta temporária; o heartbeat tinha bot ID, horário recente e o PID do processo. Dois processos padrão foram iniciados simultaneamente em cada runtime; reinício e encerramento individuais foram verificados. Esses processos de teste não são dois bots Discord reais. A conexão real de um Buxx/JavaScript com um token próprio continua pendente.

O console do Sallers ainda registrou indisponibilidade da API WebSocket de pagamentos; isso não equivale a confirmação de pagamentos. O Manager externo não foi implantado nesta execução. A escrita automática no Supabase depende da configuração de servidor acima. Consulte `RELATORIO-R47.md` e `R47-VERIFICACAO.json` antes de anunciar a infraestrutura como pronta.
