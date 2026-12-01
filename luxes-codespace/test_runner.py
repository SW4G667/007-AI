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
    def test_snapshot_download_without_execution(self):
        import io, zipfile
        raw=io.BytesIO()
        with zipfile.ZipFile(raw,"w") as archive:
            archive.writestr("example/readme.txt","hello")
        with tempfile.TemporaryDirectory() as d, patch.object(runner,"state_directory",return_value=Path(d)), patch.object(runner.client,"open",return_value=io.BytesIO(raw.getvalue())), patch.object(runner.subprocess,"run") as execute:
            stages=[]
            status,output=runner.download_repository("psf/requests@"+"a"*40,stages.append)
            self.assertEqual(status,"ok",output)
            self.assertIn("SHA-256",output)
            self.assertIn("verify",stages)
            self.assertEqual(len(list((Path(d)/"sources").glob("*.zip"))),1)
            execute.assert_not_called()
        self.assertEqual(runner.download_repository("psf/requests@main",lambda s:None)[0],"unavailable")
if __name__=="__main__": unittest.main()
