# Valtrex Manager R57 — alterações

Patch de código cumulativo, aplicável sobre R55 ou R56. Mantém as correções de isolamento, persistência e painéis da R56.

- `/canal-comandos`: quando o Discord rejeita um emoji ou a personalização com `50035`, tenta uma versão válida do painel. A mensagem antiga só é excluída após a nova ser publicada e seu ID salvo. Desativar a limpeza agora surte efeito mesmo quando publicar falha. A resposta indica falta de permissão quando a API retorna `50013`.
- Emojis do Manager: inclui na sincronização prioritária os ícones usados por outras telas que ainda ficavam de fora. A publicação tem fallback Unicode quando um ID personalizado deixa de funcionar.
- Hospedagem: o preflight confere o transporte realmente escolhido (`api`, `sftp` ou `auto`), rejeita listas de arquivos inválidas, testa acesso à raiz SFTP e registra separadamente os códigos de API e SFTP. O deploy respeita a escolha explícita de SFTP e não tenta enviar pela API depois de sua falha.
- Token de bot: a compra exige confirmação válida do Discord antes de enviar arquivos. HTTP 401 identifica token recusado; timeout e indisponibilidade interrompem a tentativa com mensagem de nova tentativa, sem presumir identidade.
- ValtrexSallers: publicar painel de ticket em outro formato salva a mensagem nova antes de remover a antiga; `50035` causado por emoji inacessível recebe uma tentativa Unicode. A falha identifica a ação de ticket e não tenta redesenhar um painel que não foi publicado.
- Instalador R57: aceita somente hashes conhecidos da R55 ou R56, cria backup de código e permite rollback para a revisão que estava instalada.

O SFTP da Altare não pôde ser autenticado a partir deste ambiente, e não foi apresentado controle de processo para iniciar e verificar bots. [ALTARE-R57-DIAGNOSTICO.md](ALTARE-R57-DIAGNOSTICO.md) registra a evidência. Nenhum servidor Altare foi cadastrado ou alterado.
