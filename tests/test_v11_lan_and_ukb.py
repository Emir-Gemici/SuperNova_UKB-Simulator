"""v1.1 Modular LAN Sharing & Real-Flight UKB Config Unit/API Tests."""

from __future__ import annotations

import concurrent.futures
import email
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
        self.assertIn(b"SuperNova UKB v2.0", preview.wfile.buf)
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
            self.assertEqual(net["host"], "127.0.0.1")
            self.assertEqual(net["port"], srv.port)
            self.assertTrue(net["is_local_client"])
            self.assertFalse(net["lan_enabled"])
            self.assertEqual(net["lan_ips"], [])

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

            st_bad_data, hdrs_data, _ = e2e_lib.http_request(srv.base_url, "/database")
            self.assertEqual(st_bad_data, 404)
            self.assertEqual(hdrs_data.get("x-content-type-options"), "nosniff")
            st_data_q, hdrs_data_q, _ = e2e_lib.http_json(srv.base_url, "/data?t=1")
            self.assertEqual(st_data_q, 200)
            self.assertEqual(hdrs_data_q.get("x-content-type-options"), "nosniff")

            # Live TCP wire checks for CSRF boundary and malformed /set_axes JSON
            st_csrf, hdrs_csrf, body_csrf = e2e_lib.http_request(
                srv.base_url,
                "/lan_ukb_policy",
                method="POST",
                body={"allow_lan_ukb": True},
                headers={"Origin": "http://127.0.0.1:9999"},
            )
            self.assertEqual(st_csrf, 403)
            self.assertEqual(hdrs_csrf.get("connection"), "close")
            self.assertEqual(json.loads(body_csrf)["error"], "cross_origin_forbidden")

            st_same, _, _ = e2e_lib.http_request(
                srv.base_url,
                "/lan_ukb_policy",
                method="POST",
                body={"allow_lan_ukb": False},
                headers={"Origin": srv.base_url, "Sec-Fetch-Site": "same-origin"},
            )
            self.assertEqual(st_same, 200)

            st_axes_bad, _, body_axes_bad = e2e_lib.http_request(
                srv.base_url,
                "/set_axes",
                method="POST",
                body=b"[]",
                headers={"Content-Type": "application/json"},
            )
            self.assertEqual(st_axes_bad, 400)
            self.assertEqual(json.loads(body_axes_bad)["error"], "expected_object")

    def test_cross_origin_csrf_rejected_while_same_origin_allowed(self) -> None:
        previous = imu_web.ALLOW_LAN_UKB
        self.addCleanup(setattr, imu_web, "ALLOW_LAN_UKB", previous)
        imu_web.ALLOW_LAN_UKB = False

        rejected_cases = [
            {"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:9999"},
            {"Host": "127.0.0.1:8765", "Origin": "http://localhost:8765"},
            {"Host": "127.0.0.1:8765", "Origin": "null"},
            {"Origin": "http://127.0.0.1:8765"},
            {"Host": "127.0.0.1:8765", "Sec-Fetch-Site": "cross-site"},
            {"Host": "127.0.0.1:8765", "Sec-Fetch-Site": "same-site"},
        ]
        for extra_hdrs in rejected_cases:
            with self.subTest(headers=extra_hdrs):
                h = make_fake_handler("127.0.0.1", "/lan_ukb_policy", {"allow_lan_ukb": True})
                h.headers.update(extra_hdrs)
                h.do_POST()
                self.assertEqual(h._status, 403)
                self.assertEqual(json.loads(h.wfile.buf)["error"], "cross_origin_forbidden")
                self.assertTrue(getattr(h, "close_connection", False))
                self.assertIs(imu_web.ALLOW_LAN_UKB, False)

        for ok_hdrs in (
            {"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:8765", "Sec-Fetch-Site": "same-origin"},
            {"Host": "127.0.0.1:80", "Origin": "http://127.0.0.1", "Sec-Fetch-Site": "same-origin"},
        ):
            with self.subTest(ok_headers=ok_hdrs):
                h = make_fake_handler("127.0.0.1", "/lan_ukb_policy", {"allow_lan_ukb": True})
                h.headers.update(ok_hdrs)
                h.do_POST()
                self.assertEqual(h._status, 200)
                self.assertIs(imu_web.ALLOW_LAN_UKB, True)
                imu_web.ALLOW_LAN_UKB = False

    def test_set_axes_validation_and_body_framing_hardening(self) -> None:
        with imu_web.state_lock:
            prev_axes = (imu_web.state["imu_swap_xy"], imu_web.state["imu_inv_roll"], imu_web.state["imu_inv_pitch"], imu_web.state["has_rc"])
        def _restore_axes() -> None:
            with imu_web.state_lock:
                imu_web.state["imu_swap_xy"], imu_web.state["imu_inv_roll"], imu_web.state["imu_inv_pitch"], imu_web.state["has_rc"] = prev_axes
        self.addCleanup(_restore_axes)

        with imu_web.state_lock:
            imu_web.state["has_rc"] = False
            imu_web.state["imu_swap_xy"] = True

        for bad_raw in (b"[]", b"null", b"{bad-json"):
            with self.subTest(raw=bad_raw):
                h = make_fake_handler("127.0.0.1", "/set_axes")
                h.headers["Content-Length"] = str(len(bad_raw))
                h.rfile = BytesIO(bad_raw)
                h.do_POST()
                self.assertEqual(h._status, 400)
                self.assertEqual(json.loads(h.wfile.buf)["error"], "expected_object")
                self.assertIs(imu_web.state["imu_swap_xy"], True)

        h_bool = make_fake_handler("127.0.0.1", "/set_axes", {"swap_xy": "false", "inv_roll": "true", "inv_pitch": 0})
        h_bool.do_POST()
        self.assertEqual(h_bool._status, 200)
        res = json.loads(h_bool.wfile.buf)
        self.assertFalse(res["imu_swap_xy"])
        self.assertTrue(res["imu_inv_roll"])
        self.assertFalse(res["imu_inv_pitch"])

        # Transfer-Encoding rejected before reading body and closes connection
        h_te = make_fake_handler("127.0.0.1", "/ukb_config/export_hpp")
        h_te.rfile = None
        h_te.headers["Transfer-Encoding"] = "chunked"
        h_te.do_POST()
        self.assertEqual(h_te._status, 501)
        self.assertTrue(getattr(h_te, "close_connection", False))

        # Truncated body rejected with 400
        h_short = make_fake_handler("127.0.0.1", "/set_axes")
        h_short.headers["Content-Length"] = "12"
        h_short.rfile = BytesIO(b"{}")
        h_short.do_POST()
        self.assertEqual(h_short._status, 400)
        self.assertEqual(json.loads(h_short.wfile.buf)["error"], "incomplete_body")
        self.assertTrue(getattr(h_short, "close_connection", False))

        # Duplicate Content-Length headers rejected with 400
        h_dup = make_fake_handler("127.0.0.1", "/set_axes")
        h_dup.rfile = None
        h_dup.headers = email.message_from_string("Content-Length: 2\r\nContent-Length: 2\r\n\r\n")
        h_dup.do_POST()
        self.assertEqual(h_dup._status, 400)
        self.assertTrue(getattr(h_dup, "close_connection", False))

    def test_host_cli_validation_and_ukb_numeric_and_atomic_persistence(self) -> None:
        for bad_args in (["--host"], ["--host", "--port", "8765"], ["--host", ""]):
            with self.subTest(args=bad_args), self.assertRaisesRegex(ValueError, "--host"):
                imu_web.parse_cli_args(bad_args)
        self.assertEqual(imu_web.parse_cli_args(["--host", "127.0.0.1"])[1], "127.0.0.1")

        prev_host = imu_web.HOST
        self.addCleanup(setattr, imu_web, "HOST", prev_host)
        for loopback in ("127.0.0.1", "localhost", "::1"):
            imu_web.HOST = loopback
            h = make_fake_handler("127.0.0.1", "/network_info")
            self.assertFalse(h._network_info_payload()["lan_enabled"])

        # OverflowError and bool-as-number protection in ukb_config
        _, errs_big = ukb_config.validate_ukb_config({"acro_trainer_level_rate": 10**400, "tx_deadband_norm": True})
        self.assertGreaterEqual(len(errs_big), 2)
        _, errs_bool = ukb_config.validate_ukb_config({"acro_trainer_level_rate": True})
        self.assertTrue(errs_bool)

        # Concurrent atomic save/load stress test
        def _rw(idx: int) -> bool:
            model = ukb_config.MODEL_TYPES[idx % len(ukb_config.MODEL_TYPES)]
            cfg = dict(ukb_config.DEFAULT_UKB_CONFIG, model_type=model, tx_deadband_norm=10 + (idx % 10))
            ukb_config.save_ukb_config(cfg)
            loaded = ukb_config.load_ukb_config()
            return loaded["model_type"] in ukb_config.MODEL_TYPES and 10 <= loaded["tx_deadband_norm"] <= 19

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            self.assertTrue(all(pool.map(_rw, range(24))))

    def test_production_lan_default_and_network_info_policy(self) -> None:
        """Production imu_web.py keeps 0.0.0.0 LAN defaults and reports lan_enabled=True without needing wildcard test binds."""
        from unittest import mock

        self.assertEqual(imu_web.HOST, "0.0.0.0")
        self.assertEqual(imu_web.parse_cli_args([]), ("COM7", "0.0.0.0", 8765, False))
        self.assertEqual(imu_web.parse_cli_args(["--local-only"]), ("COM7", "127.0.0.1", 8765, False))

        prev_host = imu_web.HOST
        prev_allow = imu_web.ALLOW_LAN_UKB
        self.addCleanup(setattr, imu_web, "HOST", prev_host)
        self.addCleanup(setattr, imu_web, "ALLOW_LAN_UKB", prev_allow)

        imu_web.HOST = "0.0.0.0"
        with mock.patch.object(imu_web, "discover_lan_ipv4s", return_value=["192.168.1.50"]):
            imu_web.ALLOW_LAN_UKB = False
            local_net = make_fake_handler("127.0.0.1", "/network_info")._network_info_payload()
            self.assertEqual(local_net["host"], "0.0.0.0")
            self.assertTrue(local_net["lan_enabled"])
            self.assertEqual(local_net["lan_ips"], ["192.168.1.50"])
            self.assertTrue(local_net["is_local_client"])
            self.assertFalse(local_net["allow_lan_ukb"])
            self.assertTrue(local_net["lan_ukb_write_allowed"])

            remote_locked = make_fake_handler("192.168.1.42", "/network_info")._network_info_payload()
            self.assertTrue(remote_locked["lan_enabled"])
            self.assertFalse(remote_locked["is_local_client"])
            self.assertFalse(remote_locked["lan_ukb_write_allowed"])

            imu_web.ALLOW_LAN_UKB = True
            remote_unlocked = make_fake_handler("192.168.1.42", "/network_info")._network_info_payload()
            self.assertTrue(remote_unlocked["lan_enabled"])
            self.assertTrue(remote_unlocked["allow_lan_ukb"])
            self.assertTrue(remote_unlocked["lan_ukb_write_allowed"])


if __name__ == "__main__":
    unittest.main()
