import contextlib
import io
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sim_rtx
import ukb_config


class FieldLauncherTests(unittest.TestCase):
    def launch(self, args, replies):
        with (patch.object(sys, 'argv', ['sim_rtx.py', *args]),
              patch.object(sim_rtx, 'network_info', side_effect=replies),
              patch.object(sim_rtx, 'find_browser', return_value=Path('test-chrome')),
              patch.dict(os.environ, LOCALAPPDATA=str(Path.cwd())),
              patch.object(sim_rtx.subprocess, 'Popen') as popen,
              contextlib.redirect_stdout(io.StringIO()) as output):
            sim_rtx.main()
            return [call.args[0] for call in popen.call_args_list], output.getvalue()

    def test_local_and_lan_flags_are_forwarded_and_effective_addresses_printed(self):
        for flag, lan in [('--local-only', False), ('--allow-lan-ukb', True)]:
            with self.subTest(flag=flag):
                info = dict(port=8921, lan_enabled=lan, allow_lan_ukb=lan, lan_ips=['192.168.1.5'])
                commands, output = self.launch([flag, '--url', 'http://localhost:8921'], [None, info])
                self.assertIn(flag, commands[0])
                self.assertIn('8921', commands[0])
                self.assertIn('--app=http://localhost:8921/#sim', commands[1])
                self.assertIn('127.0.0.1:8921', output)
                self.assertEqual('192.168.1.5:8921' in output, lan)

    def test_existing_url_preserves_view_and_rejects_incompatible_server(self):
        info = dict(port=8765, lan_enabled=True, allow_lan_ukb=False, lan_ips=[])
        commands, _ = self.launch(['--url', 'http://localhost:8765/?p=1#sim'], [info])
        self.assertEqual(len(commands), 1)
        self.assertIn('--app=http://localhost:8765/?p=1#sim', commands[0])
        for flag in ['--local-only', '--allow-lan-ukb']:
            with self.subTest(flag=flag), self.assertRaises(SystemExit):
                self.launch([flag], [info])

    def test_models_round_trip_and_invalid_model_cannot_be_exported_as_code(self):
        for name in ukb_config.MODEL_TYPES:
            cfg, errors = ukb_config.validate_ukb_config({'model_type': name})
            self.assertFalse(errors)
            self.assertIn(f'ModelType MODEL_TYPE = ModelType::{name};',
                          ukb_config.generate_config_hpp_snippet(cfg))
        _, errors = ukb_config.validate_ukb_config({'model_type': 'UNKNOWN_MODEL'})
        self.assertTrue(errors)
        self.assertEqual(ukb_config.validate_ukb_config({})[0]['model_type'], 'PLANE_FULL_HOUSE_V_TAIL')

    def test_startup_timeout_terminates_server_and_missing_localappdata_falls_back(self):
        class FakeProc:
            def __init__(self):
                self.terminated = False

            def poll(self):
                return None

            def terminate(self):
                self.terminated = True

            def wait(self, timeout=None):
                return 0

        proc = FakeProc()
        with (patch.object(sys, 'argv', ['sim_rtx.py', '--url', 'http://127.0.0.1:8922']),
              patch.object(sim_rtx, 'network_info', return_value=None),
              patch.object(sim_rtx, 'find_browser', return_value=Path('test-chrome')),
              patch.object(sim_rtx.time, 'sleep', return_value=None),
              patch.object(sim_rtx.subprocess, 'Popen', return_value=proc),
              self.assertRaises(SystemExit)):
            sim_rtx.main()
        self.assertTrue(proc.terminated)

        info = dict(port=8765, lan_enabled=True, allow_lan_ukb=False, lan_ips=[])
        clean_env = {k: v for k, v in os.environ.items() if k.upper() != 'LOCALAPPDATA'}
        with (patch.object(sys, 'argv', ['sim_rtx.py']),
              patch.object(sim_rtx, 'network_info', return_value=info),
              patch.object(sim_rtx, 'find_browser', return_value=Path('test-chrome')),
              patch.dict(os.environ, clean_env, clear=True),
              patch.object(sim_rtx.subprocess, 'Popen') as popen,
              contextlib.redirect_stdout(io.StringIO())):
            sim_rtx.main()
        self.assertEqual(len(popen.call_args_list), 1)
        self.assertTrue(any(str(Path.home()) in str(arg) for arg in popen.call_args_list[0].args[0]))
