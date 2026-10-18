"""Gera a distribuição completa R25 a partir da base R23/R24 fornecida.

Preserva os dados e credenciais presentes na base local. Não coleta dados vivos
dos servidores remotos; faça backup deles antes de substituir uma instalação.
"""

from __future__ import annotations

import hashlib
import os
import tempfile
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent
OUTPUT = WORKSPACE / "VALTREX-MANAGER-R25-COMPLETO.zip"
EXCLUDED_DIRS = {"node_modules", "__pycache__", ".pytest_cache", ".git", ".mypy_cache", ".ruff_cache", "tmp"}
EXCLUDED_FILES = {".deps_cache", "R23-BUILD-INFO.txt", "LEIA-ME-R24.txt", "INSTALACAO-R23.md", "SHA256SUMS.txt"}


def included(relative: Path) -> bool:
    return (
        not any(part in EXCLUDED_DIRS for part in relative.parts)
        and relative.name not in EXCLUDED_FILES
        and relative.suffix not in {".pyc", ".log", ".tmp"}
    )


def make_zip(target: Path, source: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix="valtrex-r25-", suffix=".zip", dir=target.parent)
    os.close(fd)
    temp = Path(temp_name)
    try:
        with zipfile.ZipFile(temp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for file in sorted(source.rglob("*")):
                if file.is_file():
                    relative = file.relative_to(source)
                    if included(relative):
                        archive.write(file, relative.as_posix())
        with zipfile.ZipFile(temp) as archive:
            invalid = archive.testzip()
            if invalid:
                raise RuntimeError(f"Arquivo ZIP corrompido: {invalid}")
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)


def validate() -> None:
    with zipfile.ZipFile(OUTPUT) as archive:
        names = set(archive.namelist())
        required = {
            "index.js", "package.json", "package-lock.json", ".env", "config.json",
            "src/slashCommands/panel.js", "src/slashCommands/banner_planos.js",
            "src/sources/SAFE-BOT-VENDAS-NORMAL.zip", "src/sources/SAFE-BOT-ROBUX.zip",
            "databases/InfoApps.json", "INSTALACAO-R25.md",
        }
        missing = required - names
        if missing:
            raise RuntimeError(f"Distribuição incompleta: {', '.join(sorted(missing))}")
        if any("node_modules/" in name or "__pycache__/" in name or ".pytest_cache/" in name for name in names):
            raise RuntimeError("O ZIP contém caches/dependências temporárias.")
        for child, entry in (("SAFE-BOT-VENDAS-NORMAL.zip", "bot.py"), ("SAFE-BOT-ROBUX.zip", "index.js")):
            with zipfile.ZipFile(ROOT / "src" / "sources" / child) as nested:
                if entry not in nested.namelist():
                    raise RuntimeError(f"Bot incompleto: {child} sem {entry}")


def main() -> None:
    for filename, directory in (
        ("SAFE-BOT-VENDAS-NORMAL.zip", WORKSPACE / "r24-sales-source"),
        ("SAFE-BOT-ROBUX.zip", WORKSPACE / "r24-robux-source"),
    ):
        if not directory.is_dir():
            raise RuntimeError(f"Fonte não encontrada: {directory}")
        make_zip(ROOT / "src" / "sources" / filename, directory)
    make_zip(OUTPUT, ROOT)
    validate()
    os.chmod(OUTPUT, 0o600)  # inclui o .env fornecido pelo usuário
    print(f"Distribuição R25 pronta: {OUTPUT} ({OUTPUT.stat().st_size} bytes)")
    print("SHA256:", hashlib.sha256(OUTPUT.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
