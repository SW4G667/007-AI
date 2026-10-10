"""Exercise the real router without loading production web/model dependencies."""
import ast
import re
from pathlib import Path
from typing import Any


source = Path("hf-space/main_v16.py").read_text()
module = ast.parse(source)
nodes = [
    n for n in module.body
    if (isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id.endswith("_RE") for t in n.targets))
    or (isinstance(n, ast.FunctionDef) and n.name == "_classify")
]
namespace = {"re": re, "Any": Any, "_routing_meta": lambda job: job.get("meta", {})}
exec(compile(ast.Module(body=nodes, type_ignores=[]), "main_v16.py", "exec"), namespace)
route = namespace["_classify"]

assert route({"request": "Conversem entre vocês.", "meta": {}})[0] == "dialogue"
assert route({"request": "Conversem entre vocês. Cada agente deve responder ao anterior.", "meta": {}})[0] == "dialogue"
assert route({"request": "Equipe, criem um site e publiquem.", "meta": {}})[0] == "team"
assert route({"request": "Oi", "meta": {}})[0] == "simple"
assert route({"request": "Abra o Instagram.", "meta": {}})[0] == "browser_direct"
assert route({"request": "Equipe, crie uma conta no Instagram", "meta": {}})[0] == "browser_direct"
print("DIALOGUE_ROUTING_OK")
