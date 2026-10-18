# Manutenção — Zenyx Application R49

## Verificação após atualizar

1. Confirme `[VALTREX] R49` no log e execute `node scripts/diagnostico-enzonic.cjs` no host do Manager. Em 401/403, confira chave Client API, escopo e vínculo aos dois servidores; não imprima a chave.
2. Inicie um bot Python e um Node separadamente. Verifique heartbeat e ID do bot no Discord, não apenas `running` do contêiner. A primeira instalação de dependências pode demorar. Se o Manager mostrar `starting`, consulte o log do processo antes de repetir a ação.
3. Confira se os comandos slash aparecem no servidor alvo. O Sallers e o Buxx têm reconciliação de comandos, mas a publicação depende de token, permissões e alcance da API Discord. Confira `/painel`, `/panel` e `/botconfig` em ambos.
4. Publique a central com `/canal-comandos`, reinicie o Manager e confirme que a mesma mensagem continua no canal. Para a vitrine de planos, confirme imagem, menu de planos e dois botões, com emojis personalizados quando carregados.
5. Faça testes supervisionados de compra, pagamento e entrega antes de vender: o teste local de bot não substitui uma transação real.

## Quando um bot não inicia

- Consulte o diagnóstico Enzonic e o estado do supervisor. `401/403` significa que o Manager não tem acesso à API; corrigir código do bot não remove esse bloqueio.
- Confira se o runtime do servidor corresponde ao bot, se o pacote foi enviado inteiro, se há espaço de disco e se as dependências terminaram de instalar.
- Se a API comercial externa estiver fora do ar, o Sallers usa credenciais locais válidas; se não houver token/servidor configurados, ele não deve tentar login com valores vazios.
- Repetir o clique durante `starting` não acelera o processo. Observe o heartbeat e os logs; `error` exige leitura da causa.

## Dados e segurança

O ZIP completo R49 inclui o `.env` do anexo sem nenhuma linha removida ou reescrita, mais `config.json` e 17 bancos JSON do workspace. Esses dados podem estar defasados em relação ao host real. Use o patch para atualizar uma instalação ativa sem sobrescrever dados vivos; use o completo só para reconstrução após backup. Mantenha o ZIP completo privado e substitua/rotacione as chaves expostas na conversa depois de confirmar a instalação. Estoques e certificados vivos do host devem ser preservados separadamente. O patch não sobrescreve `.env`.

Os slots compartilhados não oferecem isolamento entre proprietários. Não hospede código arbitrário de clientes diferentes na mesma instância. RSS é monitorado, mas não é uma cota do kernel; acompanhe a RAM e o disco reais no painel do provedor. Não ligue automaticamente o mesmo token Discord em dois provedores sem confirmar o encerramento anterior.
