"""v1.1 Modular LAN Sharing & Real-Flight UKB Config Unit/API Tests."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
import sys

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
for p in (str(TESTS_DIR), str(ROOT_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import e2e_lib
import imu_web
import ukb_config


class DummyWfile:
    def __init__(self) -> None:
        self.buf = bytearray()

    def write(self, data: bytes) -> None:
        self.buf.extend(data)


def make_fake_handler(client_ip: str, path: str, body: dict | None = None):
    h = imu_web.ImuHandler.__new__(imu_web.ImuHandler)
    h.client_address = (client_ip, 51234)
    h.path = path
    raw = json.dumps(body).encode("utf-8") if body is not None else b"{}"
    h.headers = {"Content-Length": str(len(raw))}
    h.rfile = BytesIO(raw)
    h.wfile = DummyWfile()
    h.server = type("S", (), {"server_port": 8765})()
    h._status = 0
    h.send_response = lambda code: setattr(h, "_status", code)
    h.send_header = lambda _k, _v: None
    h.end_headers = lambda: None
    return h


class TestUkbConfigAndLan(unittest.TestCase):
    def setUp(self) -> None:
        fd, name = tempfile.mkstemp(suffix=".json")
        os.close(fd)
        self._config_file = Path(name)
        self._prev_env = os.environ.get("SUPERNOVA_UKB_CONFIG_PATH")
        os.environ["SUPERNOVA_UKB_CONFIG_PATH"] = str(self._config_file)

    def tearDown(self) -> None:
        if self._prev_env is None:
            os.environ.pop("SUPERNOVA_UKB_CONFIG_PATH", None)
        else:
            os.environ["SUPERNOVA_UKB_CONFIG_PATH"] = self._prev_env
        self._config_file.unlink(missing_ok=True)

    def test_validate_ukb_config_defaults_and_conflicts(self) -> None:
        cfg, errs = ukb_config.validate_ukb_config(ukb_config.DEFAULT_UKB_CONFIG)
        self.assertEqual(errs, [])
        self.assertEqual(cfg["mode_channel"], "AUX1")
        self.assertEqual(cfg["arm_channel"], "AUX3")

        bad = dict(ukb_config.DEFAULT_UKB_CONFIG)
        bad["arm_channel"] = "AUX1"
        _, errs2 = ukb_config.validate_ukb_config(bad)
        self.assertTrue(errs2, "Duplicate MODE/ARM channels must be rejected")

        acro = dict(ukb_config.DEFAULT_UKB_CONFIG)
        acro["mode_mid"] = "ACRO_TRAINER"
        acro["use_flaps"] = True
        acro["flaps_channel"] = "AUX2"
        acro["pass_through_out7"] = "NONE"
        clean, errs3 = ukb_config.validate_ukb_config(acro)
        self.assertEqual(errs3, [])
        self.assertTrue(clean["use_acro_trainer"])
        hpp = ukb_config.generate_config_hpp_snippet(clean)
        self.assertIn("FLAPS_CHANNEL        = RcChannelName::AUX2", hpp)
        self.assertIn("USE_ACRO_TRAINER              = true", hpp)

    def test_lan_write_lock_blocks_remote_ukb_writes_by_default(self) -> None:
        prev_allow = imu_web.ALLOW_LAN_UKB
        try:
            imu_web.ALLOW_LAN_UKB = False
            remote_cal = make_fake_handler("192.168.1.42", "/calibrate")
            remote_cal.do_POST()
            self.assertEqual(remote_cal._status, 403)
            self.assertIn(b"lan_ukb_locked", bytes(remote_cal.wfile.buf))

            remote_ukb = make_fake_handler("192.168.1.42", "/ukb_config/reset")
            remote_ukb.do_POST()
            self.assertEqual(remote_ukb._status, 403)

            imu_web.ALLOW_LAN_UKB = True
            remote_ukb_ok = make_fake_handler("192.168.1.42", "/ukb_config/reset")
            remote_ukb_ok.do_POST()
            self.assertEqual(remote_ukb_ok._status, 200)
        finally:
            imu_web.ALLOW_LAN_UKB = prev_allow

    def test_preview_validates_unsaved_form_without_writing_the_saved_profile(self) -> None:
        cfg = ukb_config.load_ukb_config()
        before = self._config_file.read_bytes()
        draft = dict(cfg, model_type="PLANE_V_TAIL", tx_deadband_norm=19)
        preview = make_fake_handler("192.168.1.42", "/ukb_config/export_hpp", draft)
        preview.do_POST()
        self.assertEqual(preview._status, 200)
        self.assertEqual(bytes(preview.wfile.buf).decode(), ukb_config.generate_config_hpp_snippet(draft))
        self.assertIn(b"SuperNova UKB v1.2", preview.wfile.buf)
        invalid = make_fake_handler("127.0.0.1", "/ukb_config/export_hpp", dict(draft, arm_channel=cfg["mode_channel"]))
        invalid.do_POST()
        self.assertEqual(invalid._status, 400)
        self.assertTrue(json.loads(invalid.wfile.buf)["errors"])
        self.assertEqual(self._config_file.read_bytes(), before)

    def test_invalid_body_lengths_return_before_reading(self) -> None:
        for value, status in [("abc", 400), ("-1", 400), ("65537", 413)]:
            with self.subTest(value=value):
                h = make_fake_handler("127.0.0.1", "/ukb_config/export_hpp")
                h.rfile = None
                h.headers["Content-Length"] = value
                h.do_POST()
                self.assertEqual(h._status, status)
        h = make_fake_handler("127.0.0.1", "/ukb_config/export_hpp")
        h.headers["Content-Length"] = "65536"
        h.rfile = BytesIO(b" " * 65536)
        self.assertEqual(len(h._read_body()), 65536)

    def test_policy_false_and_invalid_json_shape_and_reset_minmax_access(self) -> None:
        previous = imu_web.ALLOW_LAN_UKB
        self.addCleanup(setattr, imu_web, "ALLOW_LAN_UKB", previous)
        imu_web.ALLOW_LAN_UKB = True
        h = make_fake_handler("127.0.0.1", "/lan_ukb_policy", [])
        h.do_POST()
        self.assertEqual(h._status, 400)
        self.assertIs(imu_web.ALLOW_LAN_UKB, True)
        h = make_fake_handler("127.0.0.1", "/lan_ukb_policy", {"allow_lan_ukb": "false"})
        h.do_POST()
        self.assertEqual(h._status, 200)
        self.assertIs(json.loads(h.wfile.buf)["allow_lan_ukb"], False)
        remote = make_fake_handler("192.168.1.42", "/reset_rc_minmax")
        remote.do_POST()
        self.assertEqual(remote._status, 403)
        self.assertEqual(json.loads(remote.wfile.buf)["error"], "lan_ukb_locked")

    def test_port_boundaries_and_missing_or_invalid_values(self) -> None:
        for value in ("1", "8765", "65535"):
            self.assertEqual(imu_web.parse_cli_args(["COM7", "--port", value])[2], int(value))
        for args in (["--port"], ["--port", "0"], ["--port", "65536"], ["--port", "COM7"]):
            with self.assertRaisesRegex(ValueError, "--port"):
                imu_web.parse_cli_args(args)

    def test_http_network_info_and_ukb_config_endpoints(self) -> None:
        with e2e_lib.IsolatedImuServer() as srv:
            st, _, net = e2e_lib.http_json(srv.base_url, "/network_info")
            self.assertEqual(st, 200)
            self.assertEqual(net["port"], srv.port)
            self.assertTrue(net["is_local_client"])
            self.assertTrue(net["lan_enabled"])

            st2, _, ukb = e2e_lib.http_json(srv.base_url, "/ukb_config")
            self.assertEqual(st2, 200)
            self.assertIn("ACRO_TRAINER", ukb["allowed_modes"])

            updated = dict(ukb["config"])
            self.assertEqual(ukb["allowed_models"], list(ukb_config.MODEL_TYPES))
            updated["model_type"] = "PLANE_FLYING_WING"
            updated["mode_mid"] = "ACRO_TRAINER"
            updated["mode_low"] = "RATE"
            st3, _, res3 = e2e_lib.http_json(srv.base_url, "/ukb_config", method="POST", body=updated)
            self.assertEqual(st3, 200)
            self.assertTrue(res3["ok"])
            self.assertEqual(res3["config"]["mode_mid"], "ACRO_TRAINER")
            self.assertTrue(res3["config"]["use_acro_trainer"])

            st_hpp, _, hpp_bytes = e2e_lib.http_request(srv.base_url, "/ukb_config/export_hpp")
            self.assertEqual(st_hpp, 200)
            self.assertIn(b"ModelType MODEL_TYPE = ModelType::PLANE_FLYING_WING;", hpp_bytes)
            self.assertIn(b"USE_ACRO_TRAINER              = true", hpp_bytes)

            status, _, preview = e2e_lib.http_request(srv.base_url, "/ukb_config/export_hpp?model_type=PLANE_V_TAIL")
            self.assertEqual(status, 200)
            self.assertIn(b"ModelType::PLANE_V_TAIL;", preview)
            self.assertEqual(e2e_lib.http_json(srv.base_url, "/ukb_config")[2]["config"]["model_type"], "PLANE_FLYING_WING")
            self.assertEqual(e2e_lib.http_request(srv.base_url, "/ukb_config/export_hpp?model_type=bad")[0], 400)

            st_rst, _, res_rst = e2e_lib.http_json(srv.base_url, "/ukb_config/reset", method="POST", body={})
            self.assertEqual(st_rst, 200)
            self.assertEqual(res_rst["config"]["mode_mid"], "RATE")
            self.assertEqual(res_rst["config"]["model_type"], "PLANE_FULL_HOUSE_V_TAIL")


if __name__ == "__main__":
    unittest.main()
