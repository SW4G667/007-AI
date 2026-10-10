import importlib.util
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("durable_state", Path(__file__).parents[1] / "hf-space/durable_state.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DurableStateTests(unittest.TestCase):
    def test_committed_wal_survives_new_container(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            volume = root / "volume"
            volume.mkdir()
            db = root / "old.sqlite"
            conn = sqlite3.connect(db)
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("CREATE TABLE messages(content TEXT)")
            conn.execute("INSERT INTO messages VALUES('persisted')")
            conn.commit()
            store = module.DurableState(db, volume)
            store.save()
            # An uncommitted write must not leak into the backup.
            conn.execute("INSERT INTO messages VALUES('not committed')")
            recovered = module.DurableState(root / "new-container/db.sqlite", volume)
            recovered.restore()
            with sqlite3.connect(recovered.database) as read:
                self.assertEqual(read.execute("SELECT content FROM messages").fetchall(), [('persisted',)])
            self.assertTrue(recovered.restored)
            conn.rollback()
            conn.close()

    def test_missing_or_corrupt_volume_fails_closed(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            with self.assertRaises(RuntimeError):
                module.DurableState(root / "db", root / "missing").restore()
            (root / "agent.snapshot.sqlite").write_text("corrupt")
            with self.assertRaises(sqlite3.DatabaseError):
                module.DurableState(root / "db", root).restore()
            self.assertFalse((root / "db").exists())


if __name__ == '__main__':
    unittest.main()
