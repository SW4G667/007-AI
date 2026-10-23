# Rollback R57

Pare o processo do Manager e use o backup de código criado pela instalação:

```sh
python3 /tmp/valtrex-r57/scripts/apply-r57.py rollback --root /caminho/do/manager --backup /caminho/externo/backup-r57
```

O script verifica os hashes atuais antes de restaurar os arquivos. Reverte para o código R55 ou R56 que estava presente no momento da instalação; mantém `.env`, pedidos, estoques e demais dados privados. Se um arquivo de código foi editado depois do patch, o rollback interrompe para evitar sobrescrever essa edição.
