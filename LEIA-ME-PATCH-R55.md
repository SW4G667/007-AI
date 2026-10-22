# Patch R55 — estado da aplicação e canal de comandos

Este patch é cumulativo a partir da R52 e inclui as revisões R53 e R54. Use `VALTREX_MANAGER_PATCH_R55.zip` para atualizar apenas código, testes e documentação. Esse arquivo não contém `.env`, `config.json`, bancos, pedidos, estoque nem assinaturas.

O arquivo `VALTREX_MANAGER_COMPLETO_R55.zip` é uma cópia privada da instalação preparada para recuperação e contém o `.env` atual. Mantenha esse arquivo fora de repositórios e compartilhamentos públicos.

## Correções desta revisão

- O painel de gerenciamento distingue falta temporária de resposta da hospedagem de falha comprovada do bot. Uma consulta lenta ao provedor não deve transformar, sozinha, um bot online em **Erro**.
- A publicação de `/canal-comandos` mantém o painel público e evita excluir a mensagem recém-enviada. Rotinas de vitrine reconhecem os componentes da central antes de editar ou remover um ID antigo que por engano aponte para ela; a limpeza opcional de mensagens de usuários continua separada da mensagem do Manager.
- O ValtrexBuxx valida emojis personalizados antes de usá-los em componentes e mantém um símbolo compatível quando o emoji não está disponível para aquela aplicação.
- O ValtrexSallers ajusta o aviso de reposição para Components V2 compacto, com imagem e botões próprios. A configuração aceita imagem local PNG, JPEG ou WebP de até 8 MB, valida cor HEX, oferece prévia, redefinição e posição das estatísticas.
- A solicitação de estoque apresenta ajuda e prévia em Components V2 e não registra pedido pendente quando a publicação falha. As preferências do recibo aceitam imagem local, posição do recorte, cor, título e rodapé, com prévia e retorno ao layout padrão caso a imagem falhe.
- Os painéis de ticket substituem emoji personalizado indisponível por alternativa compatível. Sorteios passam a rotear Participar, Detalhes, Minha participação e Estatísticas, com contagem e prazo atualizados.
- Para hospedagem após pagamento, o pedido aprovado continua no mesmo carrinho, sem abrir outra cobrança ao reenviar os dados. Antes de tocar o servidor remoto, o estado de implantação é salvo; se houver incerteza sobre uma escrita remota, uma nova tentativa automática fica bloqueada para conferência. Falhas comprovadamente anteriores ao upload permitem tentar novamente. O pedido só é marcado como implantado depois de confirmar que os índices da aplicação e do proprietário foram gravados.
- A pré-verificação de hospedagem distingue bloqueio do WAF, acesso negado, transporte de arquivos indisponível e timeout transitório. Apenas falhas transitórias recebem uma segunda consulta limitada antes do upload. O teste grátis explica o fluxo em Components V2 e libera nova tentativa quando há confirmação de que nenhum upload ocorreu.

As revisões anteriores permanecem incluídas: painéis `/panel` e `/botconfig`, apresentação de compra e entrega, nome legível no recibo, ajuste de latência e expiração, preferência de texto discreto, VCloud e bloqueio do fluxo Boost baseado em tokens pessoais. Consulte `CHANGELOG-R54.md` e `RELATORIO-R54.md` para esses detalhes.

## Instalação

Use Python 3.10 ou mais recente para o instalador e Node.js 22.19 ou mais recente para executar o Manager. Pare o Manager e guarde uma cópia independente da instalação. O instalador faz também um backup dos arquivos de código substituídos em diretório externo ao Manager.

```bash
PATCH=/caminho/VALTREX_MANAGER_PATCH_R55.zip
ROOT=/caminho/do/manager
BACKUP=/caminho/seguro/valtrex-r55-backup
STAGE=/tmp/valtrex-r55-installer
mkdir -p "$STAGE"
unzip -p "$PATCH" scripts/apply-r55.py > "$STAGE/apply-r55.py"
python3 "$STAGE/apply-r55.py" verify --patch "$PATCH"
python3 "$STAGE/apply-r55.py" install --patch "$PATCH" --root "$ROOT" --backup "$BACKUP"
```

Se os ZIPs estiverem na mesma pasta do manifesto, confira `sha256sum -c SHA256SUMS-R55.txt` antes da instalação. Se tiver apenas o patch, use `sha256sum -c --ignore-missing SHA256SUMS-R55.txt`.

Reinicie o Manager. Em um servidor Discord de teste, publique `/canal-comandos`, confirme que a mensagem permanece no canal após atualizar e reconectar, e abra o painel de um bot online enquanto a API de hospedagem estiver indisponível. O patch não instala os bots hospedados nem realiza compra real sozinho.

## Rollback

Pare o Manager e execute:

```bash
python3 "$STAGE/apply-r55.py" rollback --root "$ROOT" --backup "$BACKUP"
```

O rollback restaura apenas os arquivos de código originais; ele preserva `.env`, bancos, pedidos, estoque e arquivos de clientes. Se um arquivo de código tiver sido modificado depois da atualização, o instalador recusa sobrescrevê-lo e mantém o backup para conciliação manual.

## Limites

Os testes locais verificam a lógica do Manager e a reversibilidade do patch. O estado real do Discord e a disponibilidade das APIs de hospedagem exigem conferência após a instalação. A Enzonic bloqueou as consultas deste ambiente no Cloudflare WAF antes da autenticação; isso impede validar a chave mais recente aqui. Consulte `RELATORIO-R55.md` para os resultados e limites observados.
