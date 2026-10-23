# Persistência e segregação R56

| Caminho lógico | Proprietário | Escrita/durabilidade | Backup/restauração | Upgrade |
|---|---|---|---|---|
| `valtrex-apps/<id>/database/system_data.sqlite3` e WAL/SHM | Sallers identificado por app/bot | SQLite; pasta por app, volume do provedor precisa ser persistente | Usar backup consistente SQLite; não copiar apenas o DB durante escrita com WAL | Arquivo não vem no pacote fonte e é excluído do upload de reparo |
| `database/persistent_documents_backup.<namespace>.json` | Coleção/bot identificado | JSON temporário + rename; namespace por coleção/app | Recupera somente a coleção correspondente, preservando documentos existentes | Protegido de sobrescrita pelo template |
| `database/**/*.json`, `DataBaseJson/**/*.json` | App cujo CWD é sua própria pasta | Catálogo, preços, variações, estoque, pedidos, cupons, tickets, sorteios, preferências e permissões | Backup específico do app; formato existente mantido | JSONs do pacote são omitidos em redeploy existente |
| `database/uploads`, `assets/uploads`, backups | Mesmo app | Imagens/arquivos salvos localmente | Copiar junto do backup privado do app | Diretórios de template não substituem uploads existentes |
| `config.json`, `.env`, `manager_runtime.json` de um bot existente | Mesmo app | Credenciais/identidade privadas | Backup privado; sem conteúdo nos relatórios | Preservados na atualização geral; alterações intencionais usam fluxo próprio |
| Manifesto raiz e heartbeat | Manager/supervisor da instância | Manifesto controla somente IDs validados; leitura incerta aborta mutação | Backup do host antes de migração; erro nunca vira manifesto vazio | Entrada de A/B preservada ao instalar C |
| `databases/*.json` do Manager | Instalação Manager | Estado operacional, pedidos, vencimentos e vínculo do cliente | Backup privado independente | Instalador não acessa nem altera esses arquivos |

Os testes com transporte em filesystem verificam hashes byte a byte dos dados e as entradas de A/B durante install, redeploy e upload falho de C. Testes de processos reais Python e JS verificam que inserir e reiniciar C preserva PIDs e hashes de A/B, e que reiniciar o supervisor preserva os dados. Isso não prova durabilidade do disco após uma recriação de contêiner pelo provedor.

O modelo usa pastas, CWD, ambiente, processo, geração e dependências por app. Compartilhar UID/container não oferece sandbox de sistema operacional contra código malicioso. A restrição existente de proprietário permanece: clientes de donos diferentes não recebem execução arbitrária no mesmo UID. Para esse caso são necessários slots/contêineres separados com isolamento fornecido pela hospedagem.

Um reinício físico do contêiner interrompe todos os processos nele. O supervisor restaura os apps desejados a partir do manifesto persistente. Reiniciar somente um bot altera sua geração e não usa power restart global. A perda de dados real relatada em produção ainda requer comparação com backup remoto; o patch não inventa produtos perdidos nem recria bancos vazios para mascarar o incidente.
