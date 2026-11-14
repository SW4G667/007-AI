"""A previous instance must never decide whether the new deployment passed."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest

path = Path(__file__).resolve().parents[2] / 'deploy_synx_ai129.py'
if not path.exists():
    path = Path(__file__).resolve().parents[1] / 'deploy_synx_ai129.py'
spec = importlib.util.spec_from_file_location('synx_release129', path)
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def info(running='new', head='new'):
    return SimpleNamespace(sha=head, runtime=SimpleNamespace(raw={'sha': running, 'stage': 'RUNNING'}))


class ReleaseVerificationTests(unittest.TestCase):
    def test_waits_for_target_revision_before_reading_health(self):
        states = iter([info('old'), info()])
        api = SimpleNamespace(space_info=lambda _: next(states))
        calls = []
        def read(url):
            calls.append(url)
            return {'version': 'R129', 'state': 'ready', 'ready': True, 'inferenceVerified': True}
        release.wait_for_runtime(api, 'new', read=read, pause=lambda _: None, attempts=2)
        self.assertEqual(len(calls), 2)

    def test_old_ready_instance_is_not_accepted(self):
        api = SimpleNamespace(space_info=lambda _: info('old'))
        with self.assertRaisesRegex(SystemExit, 'deadline'):
            release.wait_for_runtime(api, 'new', read=lambda _: self.fail('Read old health'),
                                     pause=lambda _: None, attempts=1)

    def test_target_warmup_failure_is_reported(self):
        api = SimpleNamespace(space_info=lambda _: info())
        with self.assertRaisesRegex(SystemExit, 'warmup failed'):
            release.wait_for_runtime(api, 'new', read=lambda _: {'version': 'R129', 'phase': 'error'},
                                     pause=lambda _: None, attempts=1)

    def test_does_not_accept_a_concurrent_change(self):
        api = SimpleNamespace(space_info=lambda _: info(head='someone-elses-change'))
        with self.assertRaisesRegex(SystemExit, 'changed during verification'):
            release.wait_for_runtime(api, 'new', read=lambda _: self.fail('Read wrong revision'),
                                     pause=lambda _: None, attempts=1)
