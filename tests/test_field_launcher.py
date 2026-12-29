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

    def test_missing_pyserial_or_imu_web_falls_back_to_sim_server_and_blocks_allow_lan_ukb(self):
        info_sim = dict(
            mode='sim-only',
            serial_enabled=False,
            ukb_write_enabled=False,
            port=8935,
            lan_enabled=False,
            allow_lan_ukb=False,
            lan_ips=[],
        )
        with (patch.object(sim_rtx, '_gcs_available', return_value=False)):
            commands, output = self.launch(['--url', 'http://127.0.0.1:8935'], [None, info_sim])
        self.assertEqual(len(commands), 2)
        self.assertTrue(any('sim_server.py' in str(arg) for arg in commands[0]))
        self.assertFalse(any('imu_web.py' in str(arg) for arg in commands[0]))
        self.assertIn('--app=http://127.0.0.1:8935/', commands[1])
        self.assertIn('sim_server.py', output)

        # --allow-lan-ukb must fail closed with clear message when GCS/pyserial is unavailable
        with (patch.object(sim_rtx, '_gcs_available', return_value=False),
              self.assertRaises(SystemExit) as cm):
            self.launch(['--allow-lan-ukb', '--url', 'http://127.0.0.1:8936'], [None])
        self.assertIn('pyserial', str(cm.exception))

    def test_localhost_network_info_falls_back_to_ipv4_loopback(self):
        info = dict(port=8765, lan_enabled=False, allow_lan_ukb=False, lan_ips=[])
        seen = []

        def fake_probe(url):
            seen.append(url)
            return info if '127.0.0.1' in url else None

        with patch.object(sim_rtx, '_probe_network_info', side_effect=fake_probe):
            res = sim_rtx.network_info('http://localhost:8765')
        self.assertEqual(res, info)
        self.assertEqual(seen, ['http://localhost:8765', 'http://127.0.0.1:8765'])

    def test_early_exit_fallback_from_imu_web_to_sim_server(self):
        class DeadProc:
            def poll(self):
                return 1

        class LiveProc:
            def poll(self):
                return None

        info_sim = dict(
            mode='sim-only',
            serial_enabled=False,
            ukb_write_enabled=False,
            port=8937,
            lan_enabled=False,
            allow_lan_ukb=False,
            lan_ips=[],
        )
        procs = [DeadProc(), LiveProc(), LiveProc()]
        with (patch.object(sys, 'argv', ['sim_rtx.py', '--url', 'http://127.0.0.1:8937']),
              patch.object(sim_rtx, '_gcs_available', return_value=True),
              patch.object(sim_rtx, 'network_info', side_effect=[None, None, info_sim]),
              patch.object(sim_rtx, 'find_browser', return_value=Path('test-chrome')),
              patch.object(sim_rtx.time, 'sleep', return_value=None),
              patch.dict(os.environ, LOCALAPPDATA=str(Path.cwd())),
              patch.object(sim_rtx.subprocess, 'Popen', side_effect=procs) as popen,
              contextlib.redirect_stdout(io.StringIO()) as output):
            sim_rtx.main()
        cmds = [call.args[0] for call in popen.call_args_list]
        self.assertTrue(any('imu_web.py' in str(arg) for arg in cmds[0]))
        self.assertTrue(any('sim_server.py' in str(arg) for arg in cmds[1]))
        self.assertIn('--app=http://127.0.0.1:8937/', cmds[2])
        self.assertIn('sim_server.py', output.getvalue())

    def test_rtx_browser_flags_default_vsync_on_rtss_and_optional_vsync_off_and_gpu(self):
        info = dict(port=8765, lan_enabled=False, allow_lan_ukb=False, lan_ips=[])

        # Default launch: ANGLE D3D11 + DirectComposition off for RTSS OSD, high-perf GPU, VSync ON, sandbox intact
        commands, _ = self.launch([], [info])
        self.assertEqual(len(commands), 1)
        browser_cmd = commands[0]
        self.assertIn('--force-high-performance-gpu', browser_cmd)
        self.assertIn('--use-gl=angle', browser_cmd)
        self.assertIn('--enable-webgl', browser_cmd)
        self.assertIn('--ignore-gpu-blocklist', browser_cmd)
        if sys.platform.startswith('win'):
            self.assertIn('--use-angle=d3d11', browser_cmd)
            self.assertIn('--disable-direct-composition', browser_cmd)
        for forbidden in ('--disable-gpu-vsync', '--disable-frame-rate-limit', '--no-sandbox', '--disable-gpu-sandbox'):
            self.assertNotIn(forbidden, browser_cmd)

        # --vsync-off adds VSync-disable flags while keeping Chrome sandbox intact
        commands_uncapped, _ = self.launch(['--vsync-off'], [info])
        cmd_off = commands_uncapped[0]
        self.assertIn('--disable-gpu-vsync', cmd_off)
        self.assertIn('--disable-frame-rate-limit', cmd_off)
        self.assertNotIn('--no-sandbox', cmd_off)
        self.assertNotIn('--disable-gpu-sandbox', cmd_off)

        # --gpu low-power switches GPU forcing flag cleanly
        commands_lp, _ = self.launch(['--gpu', 'low-power'], [info])
        cmd_lp = commands_lp[0]
        self.assertIn('--force-low-power-gpu', cmd_lp)
        self.assertNotIn('--force-high-performance-gpu', cmd_lp)
        self.assertNotIn('--disable-gpu-vsync', cmd_lp)

        # --gpu default omits both GPU forcing flags
        commands_def, _ = self.launch(['--gpu', 'default'], [info])
        cmd_def = commands_def[0]
        self.assertNotIn('--force-high-performance-gpu', cmd_def)
        self.assertNotIn('--force-low-power-gpu', cmd_def)

        # Invalid --gpu choice fails closed
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            sim_rtx.launcher_args(['--gpu', 'invalid-gpu'])
