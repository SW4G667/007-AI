# Luxes Codespaces executor v2

Use somente no seu Codespace de desenvolvimento. Abra a Luxes, configurações, pareamento Codespaces, e gere um código temporário. No terminal:

```sh
git pull --ff-only
docker pull python:3.12-slim
python3 luxes-codespace/runner.py
```

Cole o código quando solicitado (não é o token GitHub). Aguarde LUXES_CODESPACE_CONNECTED. Mantenha o terminal aberto. Cada tarefa requer digitar sim após revisão. Não abra portas públicas. Expiração: duas horas; Ctrl+C encerra.

O Atlas pode gerar Python para tarefas explícitas, executar trechos fornecidos e instalar requests, pytest, numpy ou rich em uma imagem Docker exclusiva da sessão. A rede é usada somente durante a instalação aprovada de pacotes fixados; execução Python continua sem rede, sem credenciais, sem volumes do host e com limites de recursos. Não é um shell administrativo. Ao reiniciar o runner a imagem padrão é usada novamente. Limites de inatividade e cobrança do Codespaces continuam válidos.
