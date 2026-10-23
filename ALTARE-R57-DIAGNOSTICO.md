# Altare: diagnóstico para hospedagem do ValtrexSallers

Em 23/10/2026, o endereço SFTP informado para a Altare resolveu no DNS. A conexão TCP direta à porta 2022 foi recusada a partir deste ambiente. Pelo proxy de rede, o túnel respondeu `HTTP/1.1 200 OK`, mas não apresentou um banner SSH durante 7 segundos. Assim, não houve sessão SFTP autenticada, leitura de arquivos ou alteração remota. Essas observações descrevem o acesso **deste ambiente**; não provam que o serviço esteja indisponível para outros clientes.

O Manager atual exige duas capacidades para admitir um servidor: transferência verificada dos arquivos **e** controle/consulta do processo que executa o bot. A integração Pterodactyl usa a Client API para consultar recursos e startup, enviar `start`/`stop`/`restart` e confirmar o estado. SFTP oferece acesso a arquivos, mas não oferece por si só esses comandos nem confirma que a aplicação entrou no Discord. As credenciais fornecidas não incluem um canal de controle de processo, e a Altare foi descrita como sem API. Por isso, cadastrar este destino como servidor apto agora faria um pagamento aprovado terminar numa implantação impossível de confirmar.

Para habilitar a Altare com segurança, é necessário comprovar uma das seguintes rotas:

1. Canal autorizado de controle de processo, como Client API, SSH com execução de comandos no contêiner, ou outra interface oficial de start/stop/status; **ou**
2. Um supervisor já instalado, em execução contínua, que leia instruções de um manifesto enviado por SFTP, com o comando de inicialização do servidor configurado para reiniciá-lo após reinício físico. Mesmo nessa rota, a recuperação quando o servidor inteiro estiver desligado depende de uma forma separada de ligá-lo.

Depois, validar em teste controlado: login SFTP; escrita e leitura confirmada de um arquivo de teste; inicialização de uma aplicação de teste; confirmação de conexão ao Discord; reinício apenas dessa aplicação sem afetar outra; persistência de dados e retorno após reinício do contêiner. Não se deve usar um produto pago como primeiro teste.

Nenhuma credencial está neste documento. Nenhum servidor foi alterado nesta investigação.
