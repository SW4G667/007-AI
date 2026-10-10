"""Local SQLite with atomic snapshots on a private, mounted HF bucket.

Keep SQLite/WAL off the network filesystem. Only complete backup files cross
the mount; restart restores a verified snapshot before any app schema loads.
"""
import atexit
import hashlib
import logging
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import threading
import time


class DurableState:
    def __init__(self, database, directory=None):
        self.database = Path(database)
        self.directory = Path(directory) if directory else None
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.last_saved = 0.0
        self.last_error = None
        self.restored = False
        self.thread = None
        self.digest = None

    def restore(self):
        if not self.directory:
            return
        # Never silently fall back to ephemeral storage when a volume is expected.
        if not self.directory.is_dir():
            raise RuntimeError("Configured durable state volume is unavailable")
        self.database.parent.mkdir(parents=True, exist_ok=True)
        snapshot = self.directory / "agent.snapshot.sqlite"
        if self.database.exists() or not snapshot.exists():
            return
        temporary = self.database.with_suffix(".restoring")
        shutil.copyfile(snapshot, temporary)
        with sqlite3.connect(str(temporary)) as conn:
            if conn.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise RuntimeError("Durable state snapshot failed integrity validation")
        os.replace(temporary, self.database)
        self.restored = True

    def save(self):
        if not self.directory or not self.database.exists():
            return
        with self.lock:
            try:
                # SQLite's backup API captures committed WAL pages consistently.
                with tempfile.TemporaryDirectory(prefix="007-snapshot-") as folder:
                    local = Path(folder) / "agent.sqlite"
                    with sqlite3.connect(str(self.database), timeout=30) as src:
                        with sqlite3.connect(str(local)) as dst:
                            src.backup(dst)
                            dst.execute("PRAGMA journal_mode=DELETE")
                    digest = hashlib.sha256(local.read_bytes()).digest()
                    if digest == self.digest:
                        self.last_saved = time.time()
                        self.last_error = None
                        return
                    pending = self.directory / "agent.snapshot.pending"
                    with local.open("rb") as src, pending.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
                        dst.flush()
                        os.fsync(dst.fileno())
                    os.replace(pending, self.directory / "agent.snapshot.sqlite")
                    self.digest = digest
                self.last_saved = time.time()
                self.last_error = None
            except Exception as exc:
                self.last_error = type(exc).__name__
                logging.error("Durable snapshot failed: %s", self.last_error)
                raise

    def start(self):
        if not self.directory or self.thread:
            return
        self.save()
        def run():
            while not self.stop.wait(5):
                try:
                    self.save()
                except Exception:
                    pass  # Health exposes failures; retry without killing chat.
        self.thread = threading.Thread(target=run, name="007-durable-state", daemon=True)
        self.thread.start()
        atexit.register(self.close)

    def close(self):
        self.stop.set()
        if self.thread:
            self.thread.join(timeout=30)
        self.save()

    def status(self):
        return {"enabled": bool(self.directory), "restored": self.restored,
                "last_saved_at": self.last_saved, "error": self.last_error,
                "snapshot_interval_seconds": 5}


state = DurableState(os.getenv("AGENT_DB_PATH", "/data/agent.db" if os.path.isdir("/data") else "agent.db"), os.getenv("AGENT_SNAPSHOT_DIR"))
