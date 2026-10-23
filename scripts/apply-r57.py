#!/usr/bin/env python3
"""Instala ou reverte apenas os arquivos de código do patch R57.

O ZIP completo privado não é aceito. O backup guarda somente os arquivos que
serão substituídos, deixando .env, bancos e dados de clientes intocados.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import stat
import tempfile
from zipfile import ZipFile


MANIFEST = "PATCH-MANIFEST.json"
BACKUP_MANIFEST = "r57-backup.json"
MAX_FILE_BYTES = 256 * 1024 * 1024
MAX_TOTAL_BYTES = 512 * 1024 * 1024


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def safe_name(name: str) -> bool:
    parts = name.split("/")
    return bool(
        name
        and not name.startswith("/")
        and "\\" not in name
        and ":" not in parts[0]
        and all(part not in ("", ".", "..") for part in parts)
        and not any(ord(char) < 32 for char in name)
        and PurePosixPath(name).as_posix() == name
    )


def permitted_code_name(name: str) -> bool:
    if not safe_name(name):
        return False
    parts = PurePosixPath(name).parts
    return not (
        any(part.startswith(".env") for part in parts)
        or any(part in ("node_modules", "__pycache__", "backups") for part in parts)
        or PurePosixPath(name).suffix.lower() in (".db", ".sqlite", ".sqlite3", ".pem", ".key", ".pyc")
        or "databases" in parts
        or parts[0] == "database"
        or name == "config.json"
    )


def validate_nested_zip(data: bytes) -> None:
    with ZipFile(io.BytesIO(data)) as archive:
        names = [entry.filename for entry in archive.infolist()]
        if len(names) != len(set(names)):
            raise ValueError("O pacote de bot contém nomes duplicados")
        total = 0
        for entry in archive.infolist():
            name = entry.filename.rstrip("/")
            if not safe_name(name):
                raise ValueError("O pacote de bot contém caminho inválido")
            if stat.S_IFMT(entry.external_attr >> 16) == stat.S_IFLNK:
                raise ValueError("O pacote de bot contém link simbólico")
            if PurePosixPath(name).name.startswith(".env") or PurePosixPath(name).suffix.lower() in (".db", ".sqlite", ".sqlite3", ".pem", ".key", ".pyc"):
                raise ValueError("O pacote de bot contém .env")
            total += entry.file_size
            if entry.file_size > MAX_FILE_BYTES or total > MAX_TOTAL_BYTES:
                raise ValueError("O pacote de bot excede o limite de tamanho")
        if archive.testzip() is not None:
            raise ValueError("O pacote de bot está corrompido")


def load_patch(patch: Path) -> tuple[dict[str, bytes], dict[str, str]]:
    with ZipFile(patch) as archive:
        entries = archive.infolist()
        names = [entry.filename for entry in entries]
        if len(names) != len(set(names)):
            raise ValueError("O ZIP contém nomes duplicados")
        total = 0
        for entry in entries:
            if not safe_name(entry.filename) or entry.is_dir():
                raise ValueError("O ZIP contém caminho inválido")
            if stat.S_IFMT(entry.external_attr >> 16) == stat.S_IFLNK:
                raise ValueError("O ZIP contém link simbólico")
            total += entry.file_size
            if entry.file_size > MAX_FILE_BYTES or total > MAX_TOTAL_BYTES:
                raise ValueError("O ZIP excede o limite de tamanho")
        if MANIFEST not in names:
            raise ValueError("Manifesto R57 ausente: use o ZIP de patch")
        manifest = json.loads(archive.read(MANIFEST))
        if manifest.get("revision") != "R57" or manifest.get("kind") != "patch-code-only":
            raise ValueError("O ZIP não é o patch de código R57")
        expected = manifest.get("files")
        if not isinstance(expected, dict) or not expected:
            raise ValueError("Manifesto de arquivos inválido")
        if set(names) != set(expected) | {MANIFEST}:
            raise ValueError("Arquivos do ZIP divergem do manifesto")
        baseline = manifest.get("base_files")
        if not isinstance(baseline, dict) or set(baseline) != set(expected):
            raise ValueError("Hashes da base R55 ausentes")
        predecessor = manifest.get("previous_files")
        if not isinstance(predecessor, dict) or set(predecessor) != set(expected):
            raise ValueError("Hashes da revisão R56 ausentes")
        if manifest.get("base", {}).get("revision") != "R55":
            raise ValueError("A base esperada não é R55")
        for checksum in baseline.values():
            if checksum is not None and (not isinstance(checksum, str) or len(checksum) != 64):
                raise ValueError("Hash de base inválido")
        for checksum in predecessor.values():
            if checksum is not None and (not isinstance(checksum, str) or len(checksum) != 64):
                raise ValueError("Hash da revisão R56 inválido")
        files = {}
        for name, checksum in expected.items():
            if not permitted_code_name(name) or not isinstance(checksum, str):
                raise ValueError("O patch tenta alterar arquivo privado ou inválido")
            data = archive.read(name)
            if digest(data) != checksum:
                raise ValueError(f"Checksum inválido: {name}")
            if name.lower().endswith(".zip"):
                validate_nested_zip(data)
            files[name] = data
        return files, expected


def target_path(root: Path, name: str) -> Path:
    path = root
    for part in PurePosixPath(name).parts:
        path = path / part
        if path.is_symlink():
            raise ValueError(f"Link simbólico no destino: {name}")
    return path


def atomic_write(path: Path, data: bytes, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".r57-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def dry_run(root: Path, patch: Path) -> str:
    files, expected = load_patch(patch)
    if not root.is_dir():
        raise ValueError("Diretório do Manager ausente")
    with ZipFile(patch) as archive:
        manifest = json.loads(archive.read(MANIFEST))
    for name, checksum in manifest.get("base_anchors", {}).items():
        if not permitted_code_name(name):
            raise ValueError("Âncora de base inválida")
        target = target_path(root, name)
        if not target.is_file() or digest(target.read_bytes()) != checksum:
            raise ValueError(f"Base diferente da R55: {name}")
    for name in files:
        target = target_path(root, name)
        if target.exists() and not target.is_file():
            raise ValueError(f"Destino não é arquivo: {name}")
        current = digest(target.read_bytes()) if target.exists() else None
        if current not in (manifest["base_files"][name], manifest["previous_files"][name], expected[name]):
            raise ValueError(f"Arquivo divergente da R55/R56; atualização recusada: {name}")
    return f"Dry-run R57 aprovado; {len(files)} arquivo(s), dados privados preservados."


def install(root: Path, patch: Path, backup: Path) -> str:
    dry_run(root, patch)
    files, expected = load_patch(patch)
    if not root.is_dir():
        raise ValueError("Diretório do Manager ausente")
    if backup == root or root in backup.parents:
        raise ValueError("Backup deve ficar fora do Manager")
    current: dict[str, dict] = {}
    for name in sorted(files):
        target = target_path(root, name)
        if target.exists() and not target.is_file():
            raise ValueError(f"Destino não é arquivo: {name}")
        content = target.read_bytes() if target.exists() else None
        current[name] = {
            "existed": content is not None,
            "original_sha256": digest(content) if content is not None else None,
            "installed_sha256": expected[name],
            "mode": stat.S_IMODE(target.stat().st_mode) if content is not None else 0o644,
            "content": content,
        }
    if all(record["original_sha256"] == expected[name] for name, record in current.items()):
        return "Patch R57 já instalado; nenhum arquivo alterado."
    if backup.exists():
        raise ValueError("Diretório de backup já existe; use um caminho novo")

    backup.mkdir(parents=True, mode=0o700)
    metadata = {"revision": "R57", "files": {}}
    for name, record in current.items():
        metadata["files"][name] = {key: value for key, value in record.items() if key != "content"}
        if record["existed"]:
            atomic_write(backup / "originals" / name, record["content"], 0o600)
    atomic_write(backup / BACKUP_MANIFEST, json.dumps(metadata, indent=2).encode(), 0o600)
    try:
        for name, content in files.items():
            target = target_path(root, name)
            atomic_write(target, content, current[name]["mode"])
    except Exception:
        rollback(root, backup)
        raise
    return f"Patch R57 instalado; {len(files)} arquivo(s) verificado(s). Backup: {backup}"


def rollback(root: Path, backup: Path) -> str:
    if backup == root or root in backup.parents:
        raise ValueError("Backup deve ficar fora do Manager")
    metadata = json.loads((backup / BACKUP_MANIFEST).read_text())
    if metadata.get("revision") != "R57" or not isinstance(metadata.get("files"), dict):
        raise ValueError("Manifesto de backup inválido")
    records = metadata["files"]
    for name, record in records.items():
        if not permitted_code_name(name):
            raise ValueError("Caminho inválido no backup")
        target = target_path(root, name)
        if target.exists() and digest(target.read_bytes()) not in (
            record["installed_sha256"], record["original_sha256"]
        ):
            raise ValueError(f"Arquivo alterado após o patch; rollback recusado: {name}")
        if record["existed"]:
            source = target_path(backup / "originals", name)
            if not source.is_file() or digest(source.read_bytes()) != record["original_sha256"]:
                raise ValueError(f"Backup inválido: {name}")
    for name, record in records.items():
        target = target_path(root, name)
        if record["existed"]:
            atomic_write(target, (backup / "originals" / name).read_bytes(), record["mode"])
        elif target.exists():
            target.unlink()
    return f"Rollback R57 concluído; {len(records)} arquivo(s) restaurado(s). Dados preservados."


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("verify", "dry-run", "install", "rollback"))
    parser.add_argument("--root", type=Path)
    parser.add_argument("--patch", type=Path)
    parser.add_argument("--backup", type=Path)
    args = parser.parse_args()
    if args.action == "verify":
        if args.patch is None:
            parser.error("--patch obrigatório para verify")
        files, _ = load_patch(args.patch)
        print(f"Patch R57 válido: {len(files)} arquivo(s), checksums confirmados.")
        return
    if args.action == "dry-run":
        if args.root is None or args.patch is None:
            parser.error("--root e --patch são obrigatórios para dry-run")
        print(dry_run(args.root.resolve(), args.patch))
        return
    if args.root is None or args.backup is None:
        parser.error("--root e --backup são obrigatórios")
    root = args.root.resolve()
    backup = args.backup.resolve()
    if args.action == "install":
        if args.patch is None:
            parser.error("--patch obrigatório para install")
        print(install(root, args.patch, backup))
    else:
        print(rollback(root, backup))


if __name__ == "__main__":
    main()
