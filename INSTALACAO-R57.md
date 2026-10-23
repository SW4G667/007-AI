# Instalação do patch R57

O arquivo `VALTREX_MANAGER_PATCH_R57.zip` é cumulativo sobre R55 e também aceita os arquivos da R56. Não contém `.env`, bancos ou dados dos clientes. Faça as operações em uma cópia do Manager e mantenha o backup fora da pasta instalada.

1. Pare apenas o processo do Manager pelo painel, preservando o diretório e os dados existentes. Faça backup da instalação completa pelo meio habitual da hospedagem.
2. Copie o patch para um diretório temporário e extraia seu conteúdo. Use o script extraído desse patch:

```sh
mkdir -p /tmp/valtrex-r57
cp VALTREX_MANAGER_PATCH_R57.zip /tmp/valtrex-r57/
unzip -q /tmp/valtrex-r57/VALTREX_MANAGER_PATCH_R57.zip -d /tmp/valtrex-r57
python3 /tmp/valtrex-r57/scripts/apply-r57.py verify --patch /tmp/valtrex-r57/VALTREX_MANAGER_PATCH_R57.zip
python3 /tmp/valtrex-r57/scripts/apply-r57.py dry-run --root /caminho/do/manager --patch /tmp/valtrex-r57/VALTREX_MANAGER_PATCH_R57.zip
python3 /tmp/valtrex-r57/scripts/apply-r57.py install --root /caminho/do/manager --patch /tmp/valtrex-r57/VALTREX_MANAGER_PATCH_R57.zip --backup /caminho/externo/backup-r57
```

3. Inicie o Manager e acompanhe o console. Teste `/canal-comandos` num canal de teste, o painel de tickets e um pedido de teste sem cobrança. Confira o estado de pelo menos dois bots já hospedados antes de atualizar qualquer bot de cliente.
4. Os ZIPs de fonte da R57 valem para novas entregas. A atualização de bot existente continua individual, com backup do estado de cada aplicação.

Se o `dry-run` recusar um hash, não substitua arquivos manualmente; há uma personalização ou base diferente que precisa ser reconciliada. A instalação do patch não configura nem testa um transporte remoto por si só.
