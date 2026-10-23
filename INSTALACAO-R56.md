# Instalação do patch R56 sobre R55

Este pacote é incremental sobre `VALTREX_MANAGER_COMPLETO_R55.zip`. Não contém `.env`, configurações do Manager, bancos ou dados de clientes. O manifesto registra o SHA-256 da base e os hashes anteriores e novos dos arquivos alterados. O instalador recusa código divergente; não use extração por cima para contornar essa recusa.

Requisitos: Python 3.10+ para instalação; Node 22.19+ para o Manager. Pare apenas o Manager durante a troca de código e guarde uma cópia independente. O backup abaixo deve estar fora da pasta do Manager.

```bash
PATCH=/caminho/VALTREX_MANAGER_PATCH_R56.zip
MANAGER=/caminho/manager
STAGE=/tmp/valtrex-r56
BACKUP=/caminho/seguro/backup-r56
mkdir -p "$STAGE"
unzip -p "$PATCH" scripts/apply-r56.py > "$STAGE/apply-r56.py"
python3 "$STAGE/apply-r56.py" verify --patch "$PATCH"
python3 "$STAGE/apply-r56.py" dry-run --patch "$PATCH" --root "$MANAGER"
python3 "$STAGE/apply-r56.py" install --patch "$PATCH" --root "$MANAGER" --backup "$BACKUP"
```

Reinicie o Manager e valide em um servidor Discord de teste antes de atualizar clientes. A segunda execução do instalador é idempotente. `SHA256SUMS-R56.txt` permite conferir o ZIP com `sha256sum -c`.

## Bots já entregues

Atualizar o Manager não autoriza atualizar ou reiniciar automaticamente os bots já online. A sincronização automática de fontes fica desativada por padrão; a opção legada exige opt-in explícito `VALTREX_AUTO_SOURCE_UPDATE=true`. Para esta implantação, use o fluxo administrativo explícito por aplicação, após backup e validação. Os dois ZIPs-fonte internos estão atualizados para novas instalações e para o fluxo autorizado de atualização de código. Faça backup consistente do SQLite/JSON e dos uploads da aplicação antes de atualizar um bot existente. Preserve a pasta `valtrex-apps/<appId>/database` ou `DataBaseJson`, configuração, tokens e customizações. Não extraia um template inteiro sobre uma aplicação em produção.

O supervisor R56 é versão 13. Ao gerenciar uma instância saudável versão 12, o Manager tenta preparar somente o arquivo novo em disco; mantém os processos atuais e informa internamente `upgradePending`. A mudança do processo supervisor entra no próximo reinício planejado do host. Falha no envio deixa a preparação pendente. Não há reinício global automático para aplicar o patch.

## Validação manual após instalar

1. Abrir `/panel` e `/botconfig` nos bots gerados, navegar com a seta superior e testar categorias como administrador e como usuário sem permissão.
2. Criar um produto de teste, comprar sem pagar e conferir que não entrega; usar somente gateway sandbox autorizado para aprovação e replay.
3. Em ambiente isolado, conferir produtos de A/B antes e depois de instalar/reiniciar C; verificar logs, PIDs e hashes.
4. Publicar `/canal-comandos`, atualizar e reconectar: a mensagem deve permanecer.
5. Resolver API/SFTP do provedor antes de testar novo provisionamento real. Não reutilizar uma tentativa com upload incerto sem conferir o estado remoto.
