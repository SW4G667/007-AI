# Luxes Codespaces executor v6

No seu Codespace, atualize o código e a imagem base:

```sh
git pull --ff-only
docker pull python:3.12-slim
python3 luxes-codespace/runner.py --background --auto-tools
```

Gere um novo código de pareamento na Luxes, cole quando solicitado. O processo fica separado do navegador e diagnósticos fixos e instalações do catálogo são previamente autorizados; outros pedidos exigem aprovação na Luxes. O código fica apenas na memória do processo. O log privado fica em ~/.local/state/luxes/runner.log. Para acompanhar: `tail -n 30 ~/.local/state/luxes/runner.log`. Não execute mais de um runner. Sem --background, o modo interativo continua disponível.

Python executa offline, com limite de recursos e sem montagem do host. Instalação de pacotes Python por nome exato (ex.: pip install pandas), apenas wheels do PyPI, sem URLs/flags arbitrários, com aprovação explícita. Pacotes instalados ficam na imagem da sessão, não no host.

O Codespace pode parar por inatividade, limite de vida ou cota. Não há keepalive artificial. Se o GitHub ou o backend parar, reinicie e faça novo pareamento. Pare o Codespace quando não precisar dele. Não é um servidor 24/7.

## Conexão confirmada

O executor agora valida o código antes de se separar do terminal, mostra `LUXES_CODESPACE_CONNECTED` somente após resposta do servidor e bloqueia instâncias duplicadas. Consulte o estado atual com `python3 luxes-codespace/runner.py --status`. Na migração de versões antigas, encerre os executores anteriores antes de iniciar o novo. Não cole o código de pareamento no prompt normal do shell.

## Instalação e progresso

A versão 5.7 interpreta pedidos naturais e separa Python/PyPI de ferramentas Debian cadastradas. O modo --auto-tools autoriza bibliotecas fixadas e ferramentas Linux cadastradas; outros pacotes exigem aprovação. A barra da Luxes mostra marcos do executor (preparo, download, instalação, verificação), não porcentagem de bytes. Não há shell arbitrário ou instalação no host.

## Pesquisa e logs

Atlas 5.8 consulta a API pública do GitHub e o PyPI. Snapshots GitHub de commits confirmados podem ser baixados (até 25 MiB, aprovação web, sem extrair ou executar). Veja atividades e etapas reais no terminal com `tail -f ~/.local/state/luxes/runner.log`. A aba do VSCode não precisa ficar aberta. O runtime não faz treinamento contínuo nem executa instruções de README automaticamente.
