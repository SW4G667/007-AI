import importlib.util
import tempfile
from pathlib import Path
import unittest
import os
from unittest.mock import patch
spec=importlib.util.spec_from_file_location("runner",Path(__file__).with_name("runner.py"))
runner=importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
class RunnerTests(unittest.TestCase):
    def test_single_instance_lock(self):
        with tempfile.TemporaryDirectory() as d:
            state=Path(d)
            fd=runner.acquire_runner_lock(state)
            self.assertIsNotNone(fd)
            try:
                self.assertIsNone(runner.acquire_runner_lock(state))
            finally:
                os.close(fd)
            second=runner.acquire_runner_lock(state)
            self.assertIsNotNone(second)
            os.close(second)
    def test_state_no_token(self):
        with tempfile.TemporaryDirectory() as d:
            state=Path(d)
            runner.write_state(state,"connected")
            self.assertNotIn("token",(state/"status.json").read_text())
    def test_failed_pair_does_not_detach(self):
        import urllib.error
        with tempfile.TemporaryDirectory() as d, patch.object(runner,"state_directory",return_value=Path(d)), patch("sys.argv",["runner.py","--background","--auto-tools"]), patch.object(runner.subprocess,"run"), patch.object(runner.getpass,"getpass",return_value="a"*43), patch.object(runner,"api",side_effect=urllib.error.HTTPError("https://example.com",401,"Unauthorized",{},None)), patch.object(runner,"detach") as detach:
            with self.assertRaises(SystemExit): runner.main()
            detach.assert_not_called()
if __name__=="__main__": unittest.main()
