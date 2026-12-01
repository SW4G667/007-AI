# Luxes Codespaces executor v4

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
