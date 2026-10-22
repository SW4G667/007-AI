# Patch R54 — informação dos planos e apresentação da entrega

Este patch é cumulativo a partir da R52. Ele inclui as correções de inicialização da R53 e os ajustes de apresentação da R54. O arquivo `VALTREX_MANAGER_PATCH_R54.zip` contém somente código, testes e documentação: não contém `.env`, `config.json`, bancos, assinaturas, pedidos nem estoque. Há também um ZIP **completo e privado** para recuperação da instalação, que preserva o `.env` atual e não deve ser publicado ou enviado a terceiros.

## Escopo

- A resposta de **Saiba mais** descreve separadamente ValtrexSallers e ValtrexBuxx. O painel público de compra mantém sua imagem, seleção e botões.
- A DM de entrega do ValtrexSallers segue a organização visual da referência Lyze, com produto, opção, valor pago e item entregue legíveis. Um botão do Discord não tem acesso à área de transferência do usuário; a ação de cópia apresenta o conteúdo em mensagem privada para seleção manual.
- O Embed Normal da vitrine não deve exibir a linha decorativa indesejada nem informação técnica redundante sobre variações. Components V2 e seu menu funcional são mantidos.
- Os dois pacotes fonte deixam de registrar somente o comando duplicado `/painel`; `/panel` e `/botconfig` continuam. O checkout grava o nome legível no snapshot do pedido para que o recibo continue correto se o produto mudar depois.
- As ações de gerenciamento respondem à interação do Discord antes de iniciar consultas de hospedagem demoradas, reduzindo erros de interação expirada no painel e no ValtrexBuxx.
- A expiração passa a respeitar o intervalo de retentativa e a confirmar a parada no provedor antes de encerrar o processo local. Erros de infraestrutura exibidos em interações públicas são sanitizados.
- As chamadas Pterodactyl/SFTP evitam repetir consultas imediatamente após falhas externas e respeitam os limites de conexão para reduzir esperas desnecessárias. O tempo real ainda depende da rede e do provedor.
- A extensão Boost que dependia de tokens pessoais fica indisponível: não aceita novos tokens, não cria novas cobranças e não conecta à ponte antiga. A interface informa a indisponibilidade em vez de prometer a entrega de impulsos.
- A R53 já incluída corrige a inicialização a partir do contêiner Python ocioso reconhecido da Enzonic e a preferência **Texto discreto** da vitrine.

As descrições comerciais mencionam apenas recursos existentes no código e não garantem disponibilidade contínua. Serviços de terceiros, autorização de pagamentos e conexão Discord exigem validação real após instalar.

## Pré-requisitos e instalação

Use Python 3.10 ou mais recente para o instalador. O runtime do Manager permanece Node.js 22.19 ou mais recente. Pare o Manager pelo painel do provedor durante a atualização e faça uma cópia independente de toda a instalação para sua rotina de recuperação. O instalador abaixo também salva, em um diretório separado, a versão original de cada arquivo de código que substituir.

Defina os caminhos para sua instalação. O backup deve ficar fora da pasta do Manager:

```bash
PATCH=/caminho/VALTREX_MANAGER_PATCH_R54.zip
ROOT=/caminho/do/manager
BACKUP=/caminho/seguro/valtrex-r54-backup
STAGE=/tmp/valtrex-r54-installer
mkdir -p "$STAGE"
unzip -p "$PATCH" scripts/apply-r54.py > "$STAGE/apply-r54.py"
python3 "$STAGE/apply-r54.py" verify --patch "$PATCH"
python3 "$STAGE/apply-r54.py" install --patch "$PATCH" --root "$ROOT" --backup "$BACKUP"
```

Se os dois ZIPs estiverem na mesma pasta que `SHA256SUMS-R54.txt`, confira a integridade antes da instalação com `sha256sum -c SHA256SUMS-R54.txt`. Se só o patch estiver disponível, use `sha256sum -c --ignore-missing SHA256SUMS-R54.txt`. O manifesto dentro do ZIP também é verificado pelo instalador. A instalação repetida do mesmo patch não altera arquivos. Ela recusa caminhos suspeitos, links simbólicos e tentativas de mudar `.env` ou dados privados.

Reinicie o Manager e verifique os comandos e a compra em um servidor Discord de teste. Para atualizar um ValtrexSallers já hospedado, sincronize a fonte do bot pelo fluxo do Manager e confira o resultado no servidor de execução. O patch não implanta bots nem realiza cobrança sozinho.

## Rollback

Pare o Manager e execute:

```bash
python3 "$STAGE/apply-r54.py" rollback --root "$ROOT" --backup "$BACKUP"
```

O rollback restaura os arquivos de código originais e mantém `.env`, bancos, pedidos, estoque e arquivos de clientes. Se um arquivo de código tiver sido modificado depois da instalação, o instalador recusa sobrescrevê-lo; faça a conciliação manual usando a cópia em `BACKUP/originals/`. Se o processo da hospedagem não iniciar, restaure também a cópia independente da instalação conforme sua rotina operacional.

## Verificação e limites

Os testes automatizados cobrem apresentação, segurança do instalador e regressões do Manager. A suíte `npm test` e os testes Python direcionados passaram localmente. A geração do ZIP aplica o patch em uma cópia isolada da R52, aplica novamente para verificar idempotência e realiza rollback comparando todos os arquivos. Consulte `R54-DRYRUN.json`, `SHA256SUMS-R54.txt` e `RELATORIO-R54.md` para resultados objetivos.

Uma compra real e uma entrega por DM precisam ser repetidas com o Manager atualizado e os dois bots online. Nenhum teste local comprova que a API externa, o gateway de pagamento ou o Discord estará disponível em produção.
