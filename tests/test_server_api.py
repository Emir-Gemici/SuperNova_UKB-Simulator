"""Server, HTTP API, Security, Protection & CLI E2E Tests (Python unittest).

Covers:
  - Tier 1: T1-F1-01..06, T1-F2-01, T1-F11-01, T1-F11-05
  - Tier 2: T2-F1-01..05, T2-F11-01..05

Environment variables:
  - SUPERNOVA_E2E_TIER: 1 | 2 | all (default: all)
  - SUPERNOVA_BASE_URL: optional base URL of an already-running server;
                        if unset, launches an isolated port=0 server via e2e_lib.
  - SUPERNOVA_BASELINE_ONLY: if "1", skips tests requiring M3 `/sim/*` & `#secSim`
                             (used in `--mode selfcheck` when M3 is awaiting).
  - SUPERNOVA_E2E_CHILD: prevents recursive CLI invocation inside CLI contract tests.
"""

from __future__ import annotations

import concurrent.futures
from contextlib import redirect_stdout
import io
import json
import os
import py_compile
import re
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
for _p in (str(TESTS_DIR), str(ROOT_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import e2e_lib
import imu_web
import run_e2e


def cli_report_without_modules(mode: str) -> tuple[int, dict]:
    # A missing simulator directory exercises the real CLI/report path without
    # recursively running the HTTP or browser suites under test.
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as temp:
        report_path = Path(temp.name)
    try:
        with patch.object(e2e_lib, "SIM_DIR", report_path.with_suffix(".missing")), patch.object(
            e2e_lib, "check_playwright_webgl2", return_value={"ok": True, "fixture": True}
        ), redirect_stdout(io.StringIO()):
            code = run_e2e.main(["--mode", mode, "--tier", "3", "--keep-going", "--json", str(report_path)])
        return code, json.loads(report_path.read_text(encoding="utf-8"))
    finally:
        report_path.unlink(missing_ok=True)


def _selected_tier() -> str:
    return os.environ.get("SUPERNOVA_E2E_TIER", "all").strip().lower()


def _baseline_only() -> bool:
    return os.environ.get("SUPERNOVA_BASELINE_ONLY", "0").strip() == "1"


def _tier_matches(test_name: str, tier: str) -> bool:
    if tier == "all":
        return True
    if tier == "1":
        return test_name.startswith("test_T1_")
    if tier == "2":
        return test_name.startswith("test_T2_")
    if tier == "3":
        return test_name.startswith("test_T3_")
    if tier == "4":
        return test_name.startswith("test_T4_")
    return False


class TestServerAndApi(unittest.TestCase):
    server_ctx: e2e_lib.IsolatedImuServer | None = None
    base_url: str = ""
    host: str = "127.0.0.1"
    port: int = 0

    @classmethod
    def setUpClass(cls) -> None:
        ext_url = os.environ.get("SUPERNOVA_BASE_URL", "").strip()
        if ext_url:
            cls.base_url = ext_url.rstrip("/")
            host_port = cls.base_url.split("://", 1)[1].split("/", 1)[0]
            h, p = host_port.split(":", 1)
            cls.host = h
            cls.port = int(p)
        else:
            cls.server_ctx = e2e_lib.IsolatedImuServer()
            cls.server_ctx.__enter__()
            cls.base_url = cls.server_ctx.base_url
            cls.host = "127.0.0.1"
            cls.port = cls.server_ctx.port

    @classmethod
    def tearDownClass(cls) -> None:
        if cls.server_ctx is not None:
            cls.server_ctx.__exit__(None, None, None)
            cls.server_ctx = None

    def _require_m3(self) -> None:
        if _baseline_only():
            self.skipTest("M3 (/sim/* and #secSim) awaiting implementation in selfcheck baseline mode")

    # ------------------------------------------------------------------
    # Tier 1 — Feature Coverage
    # ------------------------------------------------------------------

    def test_T1_F1_01_plain_flight_controller_protected(self) -> None:
        res = e2e_lib.check_plain_flight_controller_protection()
        self.assertTrue(res["ok"], f"plainFlightController protection violation: {res}")
        self.assertGreaterEqual(res["tracked_count"], 88)
        self.assertEqual(res["untracked"], [])

    def test_T1_F1_02_root_html_preserves_legacy_tabs_and_sim_shell(self) -> None:
        status, hdrs, body = e2e_lib.http_request(self.base_url, "/")
        self.assertEqual(status, 200)
        self.assertIn("text/html", hdrs.get("content-type", ""))
        html = body.decode("utf-8", errors="replace")

        # Legacy tabs & sections must remain intact
        for token in (
            'data-tab="all"',
            'data-tab="rc"',
            'data-tab="hud"',
            'id="secRc"',
            'id="secHud"',
            'id="stickLeftCanvas"',
            'id="stickRightCanvas"',
            'id="hudCanvas"',
            'id="modelCanvas"',
            'id="chartCanvas"',
        ):
            self.assertIn(token, html, f"Missing legacy GCS token: {token}")

        if not _baseline_only():
            for sim_token in ('data-tab="sim"', 'id="secSim"', "/sim/sim_styles.css", "/sim/sim_ui.js"):
                self.assertIn(sim_token, html, f"Missing M3 simulator integration token: {sim_token}")

    def test_T1_F1_03_all_legacy_post_endpoints_and_get_data_200(self) -> None:
        # Exercise /set_axes, /calibrate, /reset_cal, /rc_cal_*, /reset_rc_minmax
        st, _, data = e2e_lib.http_json(
            self.base_url,
            "/set_axes",
            method="POST",
            body={"swap_xy": True, "inv_roll": True, "inv_pitch": False},
        )
        self.assertEqual(st, 200)
        self.assertEqual(set(data.keys()), e2e_lib.EXPECTED_DATA_KEYS)
        self.assertTrue(data["imu_swap_xy"])
        self.assertTrue(data["imu_inv_roll"])
        self.assertFalse(data["imu_inv_pitch"])

        for endpoint in (
            "/calibrate",
            "/rc_cal_start",
            "/rc_cal_save",
            "/rc_cal_cancel",
            "/rc_cal_reset",
            "/reset_rc_minmax",
        ):
            st_ep, hdrs_ep, payload_ep = e2e_lib.http_json(self.base_url, endpoint, method="POST", body={})
            self.assertEqual(st_ep, 200, f"POST {endpoint} failed with {st_ep}")
            self.assertIn("application/json", hdrs_ep.get("content-type", ""))
            self.assertEqual(set(payload_ep.keys()), e2e_lib.EXPECTED_DATA_KEYS)

        st_rst, _, rst_data = e2e_lib.http_json(self.base_url, "/reset_cal", method="POST", body={})
        self.assertEqual(st_rst, 200)
        self.assertFalse(rst_data["imu_swap_xy"])
        self.assertFalse(rst_data["imu_inv_roll"])
        self.assertFalse(rst_data["imu_inv_pitch"])

    def test_T1_F1_04_sim_js_modules_served_with_js_mime(self) -> None:
        self._require_m3()
        for fname in ("sim_physics.js", "sim_renderer.js", "sim_scenarios.js", "sim_ui.js"):
            st, hdrs, body = e2e_lib.http_request(self.base_url, f"/sim/{fname}")
            self.assertEqual(st, 200, f"GET /sim/{fname} returned {st}")
            ctype = hdrs.get("content-type", "").lower()
            self.assertTrue(
                "javascript" in ctype or "ecmascript" in ctype,
                f"Unexpected MIME for /sim/{fname}: {ctype}",
            )
            self.assertGreater(len(body), 100, f"/sim/{fname} appears empty")

    def test_T1_F1_05_sim_styles_css_served_and_scoped(self) -> None:
        self._require_m3()
        st, hdrs, body = e2e_lib.http_request(self.base_url, "/sim/sim_styles.css")
        self.assertEqual(st, 200)
        self.assertIn("text/css", hdrs.get("content-type", "").lower())
        css_text = body.decode("utf-8", errors="replace")
        self.assertIn("#secSim", css_text, "sim_styles.css must scope styles under #secSim")

    def test_T1_F1_06_zero_external_cdn_urls(self) -> None:
        targets = [e2e_lib.IMU_WEB_PATH]
        if e2e_lib.SIM_DIR.is_dir():
            targets.extend(sorted(p for p in e2e_lib.SIM_DIR.iterdir() if p.is_file()))
        targets.extend(sorted(p for p in TESTS_DIR.iterdir() if p.is_file() and p.suffix in {".py", ".mjs", ".js"}))
        violations = e2e_lib.scan_external_urls(targets)
        self.assertEqual(violations, [], f"External CDN/HTTP URLs detected: {violations}")

    def test_T1_F2_01_get_data_28_keys_and_types(self) -> None:
        st, hdrs, data = e2e_lib.http_json(self.base_url, "/data")
        self.assertEqual(st, 200)
        self.assertIn("application/json", hdrs.get("content-type", ""))
        self.assertEqual(set(data.keys()), e2e_lib.EXPECTED_DATA_KEYS)
        self.assertIsInstance(data["ch"], list)
        self.assertEqual(len(data["ch"]), 8)
        self.assertIsInstance(data["pwm"], list)
        self.assertEqual(len(data["pwm"]), 8)
        self.assertIsInstance(data["ch_min"], list)
        self.assertEqual(len(data["ch_min"]), 8)
        self.assertIsInstance(data["ch_max"], list)
        self.assertEqual(len(data["ch_max"]), 8)
        self.assertIsInstance(data["armed"], bool)
        self.assertIsInstance(data["connected"], bool)
        self.assertIsInstance(data["has_rc"], bool)
        self.assertIsInstance(data["failsafe"], bool)
        self.assertIsInstance(data["lost_comms"], bool)
        self.assertIsInstance(data["mode_pos"], int)
        self.assertIsInstance(data["state"], int)
        self.assertIsInstance(data["seq"], int)

    def test_T1_F11_01_python_files_py_compile_zero_errors(self) -> None:
        py_files = [e2e_lib.IMU_WEB_PATH] + sorted(TESTS_DIR.glob("*.py"))
        for pyf in py_files:
            with self.subTest(file=str(pyf)):
                py_compile.compile(str(pyf), doraise=True)

    def test_T1_F11_05_run_e2e_cli_selfcheck_json_contract(self) -> None:
        code, report = cli_report_without_modules("selfcheck")
        self.assertEqual(code, 0)
        self.assertEqual(report["mode"], "selfcheck")
        self.assertFalse(report["readiness"]["all_ready"])
        self.assertTrue(report["suites"])
        for suite in report["suites"]:
            self.assertTrue(suite["status"].startswith("AWAITING_"))
            self.assertEqual(suite["passed"], 0)

    # ------------------------------------------------------------------
    # Tier 2 — Boundary & Corner Cases
    # ------------------------------------------------------------------

    def test_T2_F1_01_raw_path_traversal_dotdot_rejected(self) -> None:
        self._require_m3()
        status, body = e2e_lib.raw_http_get(self.host, self.port, "/sim/../imu_web.py")
        self.assertIn(status, (400, 403, 404), f"Path traversal unexpectedly returned {status}")
        self.assertNotIn(b"ReusableThreadingHTTPServer", body)

    def test_T2_F1_02_encoded_and_backslash_traversal_rejected(self) -> None:
        self._require_m3()
        for target in ("/sim/%2e%2e/imu_web.py", "/sim/..%5cimu_web.py", "/sim/%2e%2e%2fplainFlightController"):
            status, body = e2e_lib.raw_http_get(self.host, self.port, target)
            self.assertIn(status, (400, 403, 404), f"Encoded traversal {target} returned {status}")
            self.assertNotIn(b"ReusableThreadingHTTPServer", body)

    def test_T2_F1_03_missing_sim_asset_returns_404(self) -> None:
        self._require_m3()
        status, _, _ = e2e_lib.http_request(self.base_url, "/sim/nonexistent_xyz_123.js")
        self.assertEqual(status, 404)

    def test_T2_F1_04_disallowed_extension_rejected(self) -> None:
        self._require_m3()
        for path in ("/sim/secret.py", "/sim/.env", "/sim/sim_physics.mjs.bak"):
            status, _, _ = e2e_lib.http_request(self.base_url, path)
            self.assertIn(status, (403, 404), f"Disallowed extension {path} returned {status}")

    def test_T2_F1_05_unknown_post_and_post_to_sim_rejected(self) -> None:
        for path in ("/nonexistent_endpoint", "/sim/sim_physics.js"):
            st, _, _ = e2e_lib.http_request(self.base_url, path, method="POST", body=b"{}")
            self.assertIn(st, (403, 404, 405), f"Unexpected status {st} for POST {path}")
        # Server must remain responsive after invalid POSTs
        st2, _, _ = e2e_lib.http_json(self.base_url, "/data")
        self.assertEqual(st2, 200)

    def test_T2_F1_06_rte_maps_allowlist_traversal_head_and_missing_dir(self) -> None:
        # Verify HEAD works on core GCS routes without crashing
        for route in ("/", "/data", "/network_info"):
            st_h, hdrs_h, body_h = e2e_lib.http_request(self.base_url, route, method="HEAD")
            self.assertEqual(st_h, 200, f"HEAD {route} returned {st_h}")
            self.assertEqual(body_h, b"")
            self.assertGreater(int(hdrs_h.get("content-length", "0")), 0)
            self.assertEqual(hdrs_h.get("x-content-type-options"), "nosniff")

        # Isolated temp maps_dir server tests (independent of repo maps/rte_kulliyesi/ state)
        with tempfile.TemporaryDirectory(prefix="supernova_imu_maps_test_") as td:
            tmp_dir = Path(td).resolve()
            maps_dir = tmp_dir / "maps"
            rte_dir = maps_dir / "rte_kulliyesi"
            (rte_dir / "raw").mkdir(parents=True, exist_ok=True)
            (maps_dir / "secret.json").write_bytes(b'{"secret":"outside_rte_dir"}')
            (rte_dir / "campus_osm.json").write_bytes(b'{"osm":"not_allowlisted"}')
            (rte_dir / "raw" / "nominatim.json").write_bytes(b'{"raw":"not_allowlisted"}')

            fixture_payloads: dict[str, bytes] = {}
            for idx, fname in enumerate(sorted(imu_web.RTE_MAP_ALLOWLIST)):
                suffix = Path(fname).suffix
                if suffix == ".json":
                    data = json.dumps({"file": fname, "idx": idx}).encode("utf-8")
                elif suffix == ".png":
                    data = b"\x89PNG\r\n\x1a\n" + bytes([idx]) * 24
                elif suffix == ".jpg":
                    data = b"\xff\xd8\xff\xe0" + bytes([idx]) * 24 + b"\xff\xd9"
                else:
                    data = bytes([(idx + i) % 256 for i in range(64)])
                (rte_dir / fname).write_bytes(data)
                fixture_payloads[fname] = data

            srv = imu_web.ReusableThreadingHTTPServer(
                ("127.0.0.1", 0),
                imu_web.ImuHandler,
                maps_dir=maps_dir,
            )
            port = int(srv.server_address[1])
            base = f"http://127.0.0.1:{port}"
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            try:
                # 1) Allowlist GET + MIME + nosniff
                for fname, expected in fixture_payloads.items():
                    st, hdrs, body = e2e_lib.http_request(base, f"/maps/rte_kulliyesi/{fname}")
                    self.assertEqual(st, 200, f"GET /maps/rte_kulliyesi/{fname} failed with {st}")
                    self.assertEqual(body, expected)
                    self.assertEqual(hdrs.get("content-type"), imu_web.RTE_MAP_TYPES[Path(fname).suffix])
                    self.assertEqual(hdrs.get("x-content-type-options"), "nosniff")

                # 2) HEAD 200 without reading full file body
                with patch.object(Path, "read_bytes", side_effect=AssertionError("HEAD must not read file body")):
                    for fname in ("meta.json", "campus_geometry.bin", "splatmap.png", "ground_ortho.jpg", "ground_ortho_core.jpg"):
                        st_h, hdrs_h, body_h = e2e_lib.http_request(
                            base, f"/maps/rte_kulliyesi/{fname}", method="HEAD"
                        )
                        self.assertEqual(st_h, 200, f"HEAD /maps/rte_kulliyesi/{fname} returned {st_h}")
                        self.assertEqual(body_h, b"")
                        self.assertEqual(hdrs_h.get("content-length"), str(len(fixture_payloads[fname])))
                        self.assertEqual(hdrs_h.get("content-type"), imu_web.RTE_MAP_TYPES[Path(fname).suffix])
                        self.assertEqual(hdrs_h.get("x-content-type-options"), "nosniff")
                    if not _baseline_only():
                        st_s, hdrs_s, body_s = e2e_lib.http_request(base, "/sim/sim_clock.js", method="HEAD")
                        self.assertEqual(st_s, 200)
                        self.assertEqual(body_s, b"")
                        self.assertGreater(int(hdrs_s.get("content-length", "0")), 0)

                # 3) Non-allowlisted files rejected with 404
                for blocked in (
                    "/maps/rte_kulliyesi/campus_osm.json",
                    "/maps/rte_kulliyesi/raw/nominatim.json",
                    "/maps/rte_kulliyesi/META.JSON",
                    "/maps/rte_kulliyesi/nonexistent.json",
                ):
                    st_b, _, _ = e2e_lib.http_request(base, blocked)
                    self.assertEqual(st_b, 404, f"Expected 404 for {blocked}")
                    st_bh, _, body_bh = e2e_lib.http_request(base, blocked, method="HEAD")
                    self.assertEqual(st_bh, 404)
                    self.assertEqual(body_bh, b"")

                # 4) Raw traversal rejected with 404
                for target in (
                    "/maps/rte_kulliyesi/../secret.json",
                    "/maps/rte_kulliyesi/%2e%2e/secret.json",
                    "/maps/rte_kulliyesi/..%5csecret.json",
                    "/maps/rte_kulliyesi/%2e%2e%2fmeta.json",
                ):
                    st_t, body_t = e2e_lib.raw_http_get("127.0.0.1", port, target)
                    self.assertEqual(st_t, 404, f"Traversal {target} returned {st_t}")
                    self.assertNotIn(b"outside_rte_dir", body_t)

                # 5) Directory symlink escape rejected (rte_dir.parent must equal maps_dir)
                outside_dir = tmp_dir / "outside_rte"
                outside_dir.mkdir(parents=True, exist_ok=True)
                (outside_dir / "meta.json").write_bytes(b'{"escaped":true}')
                sym_maps = tmp_dir / "sym_maps"
                sym_maps.mkdir(parents=True, exist_ok=True)
                sym_rte = sym_maps / "rte_kulliyesi"
                created_link = None
                try:
                    os.symlink(outside_dir, sym_rte, target_is_directory=True)
                    created_link = "symlink"
                except OSError:
                    if os.name == "nt":
                        mk = subprocess.run(
                            ["cmd", "/c", "mklink", "/J", str(sym_rte), str(outside_dir)],
                            capture_output=True,
                            text=True,
                        )
                        if mk.returncode == 0:
                            created_link = "junction"
                try:
                    if created_link is not None:
                        srv.maps_dir = sym_maps
                        st_sym, _, body_sym = e2e_lib.http_request(base, "/maps/rte_kulliyesi/meta.json")
                        self.assertEqual(st_sym, 404)
                        self.assertNotIn(b"escaped", body_sym)
                    else:
                        orig_resolve = Path.resolve

                        def _fake_resolve(path_self: Path, strict: bool = False) -> Path:
                            if path_self == sym_rte:
                                return outside_dir
                            return orig_resolve(path_self, strict=strict)

                        srv.maps_dir = sym_maps
                        with patch.object(Path, "resolve", _fake_resolve):
                            st_sym, _, body_sym = e2e_lib.http_request(base, "/maps/rte_kulliyesi/meta.json")
                        self.assertEqual(st_sym, 404)
                        self.assertNotIn(b"escaped", body_sym)
                finally:
                    if created_link == "symlink":
                        sym_rte.unlink(missing_ok=True)
                    elif created_link == "junction" and sym_rte.exists():
                        sym_rte.rmdir()

                # 6) Missing maps/ or missing rte_kulliyesi/ directory returns clean 404
                for missing_root in (tmp_dir / "no_such_maps_dir", tmp_dir / "empty_maps_dir"):
                    if missing_root.name == "empty_maps_dir":
                        missing_root.mkdir(parents=True, exist_ok=True)
                    srv.maps_dir = missing_root
                    for method in ("GET", "HEAD"):
                        st_m, _, body_m = e2e_lib.http_request(
                            base, "/maps/rte_kulliyesi/meta.json", method=method
                        )
                        self.assertEqual(st_m, 404, f"{method} on missing dir returned {st_m}")
                        if method == "HEAD":
                            self.assertEqual(body_m, b"")
            finally:
                srv.shutdown()
                srv.server_close()
                thread.join(timeout=5)

    def test_T2_F11_01_selfcheck_reports_honest_readiness_without_fake_pass(self) -> None:
        readiness = e2e_lib.probe_workspace_readiness()
        for key in ("m1", "m2", "m3"):
            self.assertIn(readiness[key]["status"], ("PRESENT", "AWAITING_IMPLEMENTATION"))
        # If any sim_ui.js or #secSim is missing, m3 MUST NOT be marked PRESENT
        if not (e2e_lib.SIM_DIR / "sim_ui.js").is_file():
            self.assertEqual(readiness["m3"]["status"], "AWAITING_IMPLEMENTATION")

    def test_T2_F11_02_invalid_tier_cli_exits_nonzero(self) -> None:
        res = subprocess.run(
            [sys.executable, str(TESTS_DIR / "run_e2e.py"), "--tier", "invalid_tier_99"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertNotEqual(res.returncode, 0)

    def test_T2_F11_03_ephemeral_port_isolation_while_8765_occupied(self) -> None:
        # Hold a dummy listener on 8765 if currently free (released in finally), and confirm IsolatedImuServer works
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        bound_8765 = False
        try:
            try:
                sock.bind(("127.0.0.1", 8765))
                sock.listen(1)
                bound_8765 = True
            except OSError:
                bound_8765 = False

            with e2e_lib.IsolatedImuServer() as srv:
                self.assertNotEqual(srv.port, 8765)
                st, _, data = e2e_lib.http_json(srv.base_url, "/data")
                self.assertEqual(st, 200)
                self.assertEqual(set(data.keys()), e2e_lib.EXPECTED_DATA_KEYS)
        finally:
            if bound_8765:
                sock.close()
            else:
                sock.close()

    def test_T2_F11_04_concurrent_get_data_stress(self) -> None:
        def _worker(_idx: int) -> bool:
            for _ in range(5):
                st, _, data = e2e_lib.http_json(self.base_url, "/data")
                if st != 200 or set(data.keys()) != e2e_lib.EXPECTED_DATA_KEYS:
                    return False
            return True

        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            results = list(pool.map(_worker, range(10)))
        self.assertTrue(all(results), f"Concurrent /data failure: {results}")

    def test_T2_F11_05_run_e2e_json_schema_fields(self) -> None:
        code, report = cli_report_without_modules("full")
        self.assertEqual(code, 1)
        self.assertEqual(report["exit_code"], code)
        for key in ("timestamp_utc", "mode", "tier", "readiness", "discovered_counts", "suites"):
            self.assertIn(key, report)
        self.assertGreater(report["discovered_counts"]["totals"]["T3"], 0)
        self.assertFalse(report["readiness"]["m3"]["ready"])
        self.assertTrue(all(s["ran"] == 0 for s in report["suites"]))


def load_tests(loader: unittest.TestLoader, tests: unittest.TestSuite, pattern: str) -> unittest.TestSuite:
    tier = _selected_tier()
    suite = unittest.TestSuite()
    for tc in loader.loadTestsFromTestCase(TestServerAndApi):
        if _tier_matches(tc._testMethodName, tier):
            suite.addTest(tc)
    return suite


if __name__ == "__main__":
    unittest.main()
