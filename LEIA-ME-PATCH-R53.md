# Patch R53 — inicialização na Enzonic

## Falha observada

O pedido chegava a “Verificando enzonic…” e terminava sem iniciar o bot. A API do servidor Python confirmou o contêiner ligado, com recursos livres, mas executando apenas o arquivo de espera criado pelo egg da Enzonic. Esse arquivo não gera o heartbeat do supervisor Valtrex. A proteção anterior recusava qualquer contêiner ligado sem esse heartbeat. O código `HST-...` mostrado ao cliente é uma referência para localizar o erro no log do Manager; sozinho, não informa a causa.

## Correção

- Reconhece o arquivo de espera **somente** quando seu conteúdo, tamanho, comando de startup e arquivos presentes no servidor correspondem ao estado ocioso esperado. Processos ou arquivos de bot desconhecidos continuam bloqueados.
- Transfere o bot, grava o manifesto e substitui o arquivo de espera pelo supervisor real. Confirma o heartbeat após reiniciar o contêiner antes de considerar o deploy aceito.
- Evita ler pela API da Enzonic arquivos sabidamente ausentes, pois esse endpoint pode expirar em vez de responder 404.
- Usa a Client API primeiro nas consultas e gravações do supervisor quando a Enzonic está em modo automático. Uma falha transitória ainda pode recorrer ao transporte anterior. A confirmação de inicialização aguarda o heartbeat real, sem confundir uma resposta lenta do SFTP com bot desligado.
- Mostra ao cliente um motivo específico quando o host está ocupado, sem recursos ou sem transporte de arquivos confirmado.
- No ValtrexSallers, **Loja → Produto → Editar → Preferências → Texto discreto** ativa ou desativa o prefixo `-#` na descrição, informações e rodapé da vitrine Components V2. O padrão atual continua ativado até o vendedor mudar a opção. Mensagens publicadas são sincronizadas após a mudança.

## Aplicação

O `VALTREX_MANAGER_PATCH_R53.zip` contém apenas os arquivos modificados do Manager, testes e este documento. Faça backup do Manager, pare o processo, extraia o patch na raiz do projeto do Manager e reinicie. O arquivo `.env` existente não é alterado pelo patch. O ZIP completo privado, quando fornecido, preserva o `.env` atual; trate esse arquivo como segredo.

Após atualizar o Manager, repita a implantação da aplicação que falhou. Um pedido antigo que não foi concluído não é marcado como hospedado automaticamente. Verifique no painel da Enzonic se apareceram o manifesto, o supervisor e o heartbeat; confira também a conexão real do bot com o Discord.

Para um ValtrexSallers já hospedado, sincronize a fonte pelo painel do Manager após atualizar o ZIP. O Manager deve preservar a configuração e os bancos do cliente durante a sincronização.

## Limite da verificação

Os testes locais cobrem a aceitação do estado ocioso conhecido e a recusa de estados diferentes. Na Enzonic real, o supervisor Python v12 iniciou e gerou heartbeat atualizado; um upload ZIP de teste foi confirmado e removido; a gravação de um manifesto vazio foi confirmada. Uma primeira validação retornou `HOST_SUPERVISOR_NOT_READY` apesar de o heartbeat surgir em seguida: o SFTP demorou cerca de 34 segundos/falhou enquanto a Client API respondeu em aproximadamente 2,5 segundos. Este patch corrige a prioridade dessa leitura. A consulta de disponibilidade com a correção levou cerca de 7,5 segundos no teste. O log do Manager do pedido `HST-MVIDWIQF` não estava disponível para confirmar sua exceção exata. Ainda falta repetir uma compra real com um token Discord válido no Manager atualizado para comprovar o fluxo completo.
