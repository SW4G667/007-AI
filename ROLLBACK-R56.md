# Rollback R56

Pare o Manager e execute o mesmo instalador extraído na instalação:

```bash
python3 /tmp/valtrex-r56/apply-r56.py rollback --root /caminho/manager --backup /caminho/seguro/backup-r56
```

O rollback restaura somente código substituído, remove somente arquivos de código adicionados pelo patch e preserva `.env`, bancos e dados dos clientes. Se o código foi modificado após instalar, a reversão recusa sobrescrevê-lo. Concilie esse arquivo com seu backup.

A reversão local do Manager não reverte automaticamente código já enviado a um bot hospedado ou o arquivo supervisor preparado no host. Essas alterações exigem o backup específico da aplicação e manutenção planejada. Nunca restaure JSON vazio de template sobre estoque ou histórico.
