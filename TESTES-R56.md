# Testes R56

| Verificação | Comando/ambiente | Resultado |
|---|---|---|
| Manager completo, regressões R14–R56 | `npm test` / Node 24 | PASS: 199 testes, 33 arquivos |
| Python externo / instaladores / fontes | `python -m unittest discover -s tests -p 'test_*.py'` / Python 3.12 | PASS: 51 testes |
| Sallers completo extraído | `pytest -q tests` / disnake 2.12.2 | PASS: 185 testes; 2 avisos de depreciação existentes |
| Buxx extraído | `NODE_PATH=... node --test test/*.test.js` | PASS: 17 testes |
| Inicialização Sallers | `tests/runtime_smoke.py` (sem login) | PASS anterior desta revisão: 223 cogs, 37 slash e 3 comandos de contexto serializados |
| P0 transportes | `tests/r56-isolation.test.cjs` | PASS: instalar, repetir e falhar C preserva hashes/manifestações A/B; sem power restart |
| P0 processos Python/JS | `tests/r56-shared-restart.test.cjs` | PASS: C isolado, leitura inválida, recuperação e reinício do supervisor; hashes A/B intactos |
| Instalador R55 → R56 | `scripts/apply-r56.py verify/dry-run/install/rollback` | Resultado final em `R56-DRYRUN.json` |

Os testes financeiros anteriores de aprovação, divergência de valor, deduplicação, estoque e renovação permanecem na suíte do Manager/fontes. Nenhuma compra real, PIX, cobrança ou DM de produto foi enviada nesta revisão. Gateway/REST Discord de clientes é simulado nos testes de erro. A sincronização local de comandos não comprova a publicação no bot novo da Enzonic.

O catálogo combinatório do MD fornecido foi usado para selecionar cenários críticos; não foram executados milhares de casos. Não houve validação visual ao vivo nos clientes Discord Android/desktop/web. Asserções verificam payloads V2 válidos, 4+3 botões, navegação, IDs, limites, permissões e fallback.
