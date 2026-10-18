"""Build the two child sources and one complete R19 distribution."""

from __future__ import annotations

import os
import tempfile
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent
EXCLUDED_DIRS = {"__pycache__", "node_modules", ".git", ".pytest_cache"}


def include(path: Path) -> bool:
    return not any(part in EXCLUDED_DIRS for part in path.parts) and path.suffix != ".pyc"


def refresh_source(filename: str, source_dir: Path) -> None:
    target = ROOT / "src" / "sources" / filename
    fd, tmp_name = tempfile.mkstemp(prefix="valtrex-source-", suffix=".zip", dir=target.parent)
    os.close(fd)
    tmp = Path(tmp_name)
    try:
        with zipfile.ZipFile(target) as old, zipfile.ZipFile(tmp, "w") as new:
            seen: set[str] = set()
            for info in old.infolist():
                name = info.filename
                seen.add(name)
                if not include(Path(name)):
                    continue
                if info.is_dir():
                    new.writestr(info, b"")
                    continue
                local = source_dir / name
                new.writestr(info, local.read_bytes() if local.is_file() else old.read(info))
            for local in sorted(source_dir.rglob("*")):
                if not local.is_file():
                    continue
                name = local.relative_to(source_dir).as_posix()
                if name in seen or not include(Path(name)):
                    continue
                new.write(local, name, compress_type=zipfile.ZIP_DEFLATED)
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)


def build_full() -> Path:
    target = WORKSPACE / "VALTREX-MANAGER-R19-COMPLETO.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for local in sorted(ROOT.rglob("*")):
            if not local.is_file():
                continue
            name = local.relative_to(ROOT).as_posix()
            if not include(Path(name)) or (local.name.startswith("PATCH-R") and local.suffix == ".txt"):
                continue
            if local.name.startswith("INSTALACAO-R") and local.name != "INSTALACAO-R19.md":
                continue
            archive.write(local, name)
    os.chmod(target, 0o600)
    return target


if __name__ == "__main__":
    refresh_source("SAFE-BOT-ROBUX.zip", WORKSPACE / "r19-robux-source")
    refresh_source("SAFE-BOT-VENDAS-NORMAL.zip", WORKSPACE / "r19-sales-source")
    output = build_full()
    print(f"R19: {output} ({output.stat().st_size} bytes)")
