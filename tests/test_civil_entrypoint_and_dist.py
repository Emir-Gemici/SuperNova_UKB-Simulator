"""Regression tests for the device-less civil simulator entrypoint & distribution boundary (v2.0)."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
for p in (str(TESTS_DIR), str(ROOT_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import civil_dist
import e2e_lib
import imu_web
import sim_rtx
import sim_server


_SIM_ONLY_CHILD_BOOTSTRAP = r"""
import importlib.abc, json, os, sys, threading

class _BlockHardwareImports(importlib.abc.MetaPathFinder):
    _BLOCKED = frozenset({"serial", "ukb_config", "imu_web"})
    def find_spec(self, fullname, path=None, target=None):
        root = fullname.split(".", 1)[0]
        if root in self._BLOCKED:
            raise ModuleNotFoundError(f"Blocked hardware module in sim-only test: {fullname}")
        return None

sys.meta_path.insert(0, _BlockHardwareImports())
root_dir = os.path.abspath(sys.argv[1])
sys.path = [root_dir] + [p for p in sys.path if p and os.path.abspath(p) != root_dir]

import sim_server

srv = sim_server.create_sim_server(host="127.0.0.1", port=0, sim_dir=os.path.join(root_dir, "sim"))
bind_host, bind_port = srv.server_address[:2]
meta = {
    "sim_server_file": os.path.abspath(sim_server.__file__),
    "sim_dir": str(srv.sim_dir),
    "bind_host": bind_host,
    "bind_port": int(bind_port),
    "serial_imported": "serial" in sys.modules,
    "ukb_config_imported": "ukb_config" in sys.modules,
    "imu_web_imported": "imu_web" in sys.modules,
    "threads": [t.name for t in threading.enumerate()],
}
print("SIM_ONLY_META:" + json.dumps(meta), flush=True)
t = threading.Thread(target=srv.serve_forever, daemon=True)
t.start()
for _line in sys.stdin:
    break
srv.shutdown()
srv.server_close()
"""


def _start_blocked_sim_server(root_dir: Path, ukb_path: Path):
    env = os.environ.copy()
    env["SUPERNOVA_UKB_CONFIG_PATH"] = str(ukb_path)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    proc = subprocess.Popen(
        [sys.executable, "-B", "-u", "-c", _SIM_ONLY_CHILD_BOOTSTRAP, str(root_dir)],
        cwd=str(root_dir),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    assert proc.stdout is not None
    line = proc.stdout.readline().strip()
    if not line.startswith("SIM_ONLY_META:"):
        stderr = proc.stderr.read() if proc.stderr else ""
        proc.kill()
        raise RuntimeError(f"sim_server child failed to start: stdout={line!r}, stderr={stderr!r}")
    meta = json.loads(line.split("SIM_ONLY_META:", 1)[1])
    return proc, meta


def _stop_child(proc: subprocess.Popen) -> None:
    try:
        if proc.stdin:
            proc.stdin.write("stop\n")
            proc.stdin.flush()
            proc.stdin.close()
    except OSError:
        pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)
    for stream in (proc.stdout, proc.stderr):
        if stream:
            try:
                stream.close()
            except OSError:
                pass


class TestCivilEntrypointAndDistribution(unittest.TestCase):
    def test_sim_server_cli_flags_and_fail_closed_rejections(self) -> None:
        self.assertEqual(sim_server.parse_cli_args([]), ("127.0.0.1", 8765))
        self.assertEqual(sim_server.parse_cli_args(["--local-only", "--port", "0"]), ("127.0.0.1", 0))
        self.assertEqual(sim_server.parse_cli_args(["--lan", "--port", "8890"]), ("0.0.0.0", 8890))
        self.assertEqual(sim_server.parse_cli_args(["--host", "127.0.0.1", "--port", "9001"]), ("127.0.0.1", 9001))

        for bad_args in (
            ["COM7"],
            ["--allow-lan-ukb"],
            ["--unknown-flag"],
            ["--host"],
            ["--host", "--port", "8765"],
            ["--port"],
            ["--port", "65536"],
            ["--port", "-1"],
        ):
            with self.subTest(bad_args=bad_args), self.assertRaises(ValueError):
                sim_server.parse_cli_args(bad_args)

    def test_sim_server_runs_without_pyserial_or_ukb_and_blocks_writes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ukb_path = Path(tmp) / "must_not_be_created.json"
            proc, meta = _start_blocked_sim_server(ROOT_DIR, ukb_path)
            try:
                self.assertEqual(meta["bind_host"], "127.0.0.1")
                self.assertGreater(meta["bind_port"], 0)
                self.assertFalse(meta["serial_imported"])
                self.assertFalse(meta["ukb_config_imported"])
                self.assertFalse(meta["imu_web_imported"])
                self.assertFalse(any("serial_reader_loop" in name for name in meta["threads"]))
                self.assertFalse(ukb_path.exists())

                base = f"http://127.0.0.1:{meta['bind_port']}"
                st, hdrs, html_bytes = e2e_lib.http_request(base, "/")
                self.assertEqual(st, 200)
                self.assertIn("text/html", hdrs.get("content-type", ""))
                self.assertIn("script-src 'self'", hdrs.get("content-security-policy", ""))
                self.assertEqual(hdrs.get("x-content-type-options"), "nosniff")
                html = html_bytes.decode("utf-8")
                self.assertIn('data-sim-mode="sim-only"', html)
                self.assertIn('data-sim-scope="civil"', html)
                self.assertIn("/sim/sim_ui.js", html)
                for forbidden_token in ("ukb_rc_ui.js", 'id="secRc"', 'id="secHud"', 'id="ukbRealFlightCard"', "/data"):
                    self.assertNotIn(forbidden_token, html)

                st_net, _, net = e2e_lib.http_json(base, "/network_info")
                self.assertEqual(st_net, 200)
                self.assertEqual(net["mode"], "sim-only")
                self.assertEqual(net["scope"], "civil")
                self.assertEqual(net["engine_version"], "v2.0")
                self.assertFalse(net["lan_enabled"])
                self.assertEqual(net["lan_ips"], [])
                self.assertFalse(net["serial_enabled"])
                self.assertFalse(net["ukb_write_enabled"])
                self.assertFalse(net["allow_lan_ukb"])
                self.assertFalse(net["lan_ukb_write_allowed"])

                for asset in sim_server.CIVIL_SIM_ASSETS:
                    st_a, _, body_a = e2e_lib.http_request(base, f"/sim/{asset}")
                    self.assertEqual(st_a, 200, f"Expected 200 for civil asset /sim/{asset}")
                    self.assertGreater(len(body_a), 50)

                for blocked_get in (
                    "/sim/ukb_rc_ui.js",
                    "/sim/sim_physics.test.mjs",
                    "/data",
                    "/ukb_config",
                    "/ukb_config/export_hpp",
                    "/lan_ukb_policy",
                ):
                    st_b, _, _ = e2e_lib.http_request(base, blocked_get)
                    self.assertEqual(st_b, 404, f"Expected 404 for {blocked_get}")

                for traversal in ("/sim/../sim_server.py", "/sim/%2e%2e/imu_web.py"):
                    st_t, body_t = e2e_lib.raw_http_get("127.0.0.1", meta["bind_port"], traversal)
                    self.assertEqual(st_t, 404)
                    self.assertNotIn(b"ReusableSimHTTPServer", body_t)
                    self.assertNotIn(b"ReusableThreadingHTTPServer", body_t)

                for write_ep in (
                    "/ukb_config",
                    "/ukb_config/reset",
                    "/lan_ukb_policy",
                    "/calibrate",
                    "/reset_cal",
                    "/set_axes",
                    "/rc_cal_start",
                    "/rc_cal_save",
                    "/reset_rc_minmax",
                ):
                    st_p, hdrs_p, body_p = e2e_lib.http_request(base, write_ep, method="POST", body={})
                    self.assertEqual(st_p, 405, f"Expected 405 for POST {write_ep}")
                    self.assertEqual(hdrs_p.get("allow"), "GET, HEAD")
                    self.assertEqual(json.loads(body_p)["error"], "write_disabled_in_sim_only_mode")

                self.assertFalse(ukb_path.exists())
            finally:
                _stop_child(proc)

    def test_sim_rtx_sim_only_launcher_contract(self) -> None:
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            sim_rtx.launcher_args(["--sim-only", "--allow-lan-ukb"])

        info_sim = {
            "port": 8931,
            "lan_enabled": False,
            "allow_lan_ukb": False,
            "lan_ips": [],
            "mode": "sim-only",
            "serial_enabled": False,
            "ukb_write_enabled": False,
        }
        with (
            patch.object(sys, "argv", ["sim_rtx.py", "--sim-only", "--url", "http://127.0.0.1:8931"]),
            patch.object(sim_rtx, "network_info", side_effect=[None, info_sim]),
            patch.object(sim_rtx, "find_browser", return_value=Path("test-chrome")),
            patch.dict(os.environ, LOCALAPPDATA=str(Path.cwd())),
            patch.object(sim_rtx.subprocess, "Popen") as popen,
            contextlib.redirect_stdout(io.StringIO()) as out,
        ):
            sim_rtx.main()
            cmds = [call.args[0] for call in popen.call_args_list]
        self.assertEqual(len(cmds), 2)
        self.assertTrue(any("sim_server.py" in str(arg) for arg in cmds[0]))
        self.assertFalse(any("imu_web.py" in str(arg) or arg == "COM7" for arg in cmds[0]))
        self.assertIn("--app=http://127.0.0.1:8931/", cmds[1])
        self.assertIn("Aygıtsız sivil simülasyon", out.getvalue())

        # Fail closed if target port already hosts a hardware GCS server
        info_gcs = {"port": 8765, "lan_enabled": True, "allow_lan_ukb": False, "lan_ips": []}
        with (
            patch.object(sys, "argv", ["sim_rtx.py", "--sim-only"]),
            patch.object(sim_rtx, "network_info", return_value=info_gcs),
            patch.object(sim_rtx, "find_browser", return_value=Path("test-chrome")),
            patch.object(sim_rtx.subprocess, "Popen") as popen_gcs,
            self.assertRaises(SystemExit),
        ):
            sim_rtx.main()
        self.assertEqual(len(popen_gcs.call_args_list), 0)

    def test_civil_archive_deterministic_sealed_tamper_rejected_and_boots_standalone(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            zip1 = tmp_dir / "civil_1.zip"
            zip2 = tmp_dir / "civil_2.zip"

            res1 = civil_dist.build_civil_archive(ROOT_DIR, zip1)
            res2 = civil_dist.build_civil_archive(ROOT_DIR, zip2)
            self.assertTrue(res1["ok"])
            self.assertEqual(res1["archiveSha256"], res2["archiveSha256"])
            self.assertEqual(res1["treeSha256"], res2["treeSha256"])
            self.assertEqual(res1["fileCount"], 26)
            with zipfile.ZipFile(zip1) as archive:
                self.assertIn("sim/sim_calibration.js", archive.namelist())

            ver = civil_dist.verify_civil_archive(zip1)
            self.assertTrue(ver["ok"], f"Civil archive verification failed: {ver}")
            self.assertEqual(ver["errors"], [])

            # Tampered / forbidden injection cases MUST fail closed
            for bad_member in (
                "build/PlainFlightController.ino.bin",
                "plainFlightController/PlainFlightController.ino",
                "imu_web.py",
                "sim/ukb_rc_ui.js",
            ):
                bad_zip = tmp_dir / f"bad_{bad_member.replace('/', '_')}.zip"
                with zipfile.ZipFile(zip1, "r") as src, zipfile.ZipFile(bad_zip, "w") as dst:
                    for item in src.infolist():
                        dst.writestr(item, src.read(item.filename))
                    dst.writestr(bad_member, b"injected")
                bad_ver = civil_dist.verify_civil_archive(bad_zip)
                self.assertFalse(bad_ver["ok"], f"Injection {bad_member} unexpectedly passed verification")

            # Byte corruption of a manifest file MUST fail closed
            corrupt_zip = tmp_dir / "corrupt.zip"
            with zipfile.ZipFile(zip1, "r") as src, zipfile.ZipFile(corrupt_zip, "w") as dst:
                for item in src.infolist():
                    data = src.read(item.filename)
                    if item.filename == "sim/sim_clock.js":
                        data = data + b"\n// tamper\n"
                    dst.writestr(item, data)
            corrupt_ver = civil_dist.verify_civil_archive(corrupt_zip)
            self.assertFalse(corrupt_ver["ok"])
            self.assertTrue(any("sha256_mismatch:sim/sim_clock.js" in e for e in corrupt_ver["errors"]))

            # Extract to an isolated standalone directory and boot sim_server.py with pyserial blocked
            extract_dir = tmp_dir / "standalone_civil"
            with zipfile.ZipFile(zip1, "r") as zf:
                zf.extractall(extract_dir)

            self.assertFalse((extract_dir / "imu_web.py").exists())
            self.assertFalse((extract_dir / "ukb_config.py").exists())
            self.assertFalse((extract_dir / "plainFlightController").exists())
            self.assertFalse((extract_dir / "build").exists())
            self.assertFalse((extract_dir / "sim" / "ukb_rc_ui.js").exists())

            ukb_path = tmp_dir / "standalone_ukb_absent.json"
            proc, meta = _start_blocked_sim_server(extract_dir, ukb_path)
            try:
                self.assertEqual(Path(meta["sim_server_file"]).resolve(), (extract_dir / "sim_server.py").resolve())
                self.assertEqual(Path(meta["sim_dir"]).resolve(), (extract_dir / "sim").resolve())
                base = f"http://127.0.0.1:{meta['bind_port']}"
                self.assertEqual(e2e_lib.http_request(base, "/")[0], 200)
                for asset in sim_server.CIVIL_SIM_ASSETS:
                    self.assertEqual(e2e_lib.http_request(base, f"/sim/{asset}")[0], 200)
                self.assertEqual(e2e_lib.http_request(base, "/sim/ukb_rc_ui.js")[0], 404)
                self.assertEqual(e2e_lib.http_request(base, "/ukb_config", method="POST", body={})[0], 405)
                self.assertFalse(ukb_path.exists())
            finally:
                _stop_child(proc)

    def test_version_lock_and_asset_contract_sn01_sn02_sn08(self) -> None:
        # Construct negative tokens dynamically at runtime (never embed literal forbidden tags in repo).
        allowed_v2 = "v" + "2.0"
        forbidden_v2 = "v" + "2." + "1"
        forbidden_v1 = "v" + "1." + "3"
        self.assertIsNone(civil_dist._UPPER_VERSION_RE.search(allowed_v2))
        self.assertIsNotNone(civil_dist._UPPER_VERSION_RE.search(forbidden_v2))
        self.assertIsNotNone(civil_dist._UPPER_VERSION_RE.search(forbidden_v1))

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            clean_zip = tmp_dir / "clean.zip"
            civil_dist.build_civil_archive(ROOT_DIR, clean_zip)
            self.assertTrue(civil_dist.verify_civil_archive(clean_zip)["ok"])

            # Injecting forbidden v2+ or historical upper-v1 token inside a packaged file MUST fail verification.
            for label, tok in (("v2_upper", forbidden_v2), ("v1_upper", forbidden_v1)):
                bad_zip = tmp_dir / f"bad_{label}.zip"
                with zipfile.ZipFile(clean_zip, "r") as src, zipfile.ZipFile(bad_zip, "w") as dst:
                    for item in src.infolist():
                        raw = src.read(item.filename)
                        if item.filename == "CIVIL_DISTRIBUTION.md":
                            raw = raw + f"\n{tok}\n".encode("utf-8")
                        dst.writestr(item, raw)
                ver = civil_dist.verify_civil_archive(bad_zip)
                self.assertFalse(ver["ok"], f"{label} unexpectedly passed verify_civil_archive")
                self.assertTrue(any("upper_version_tag:CIVIL_DISTRIBUTION.md" in e for e in ver["errors"]))

            # SN08: Removing any required module from a temp ZIP copy MUST fail verification.
            missing_zip = tmp_dir / "missing_mod.zip"
            with zipfile.ZipFile(clean_zip, "r") as src, zipfile.ZipFile(missing_zip, "w") as dst:
                for item in src.infolist():
                    if item.filename == "sim/sim_debrief.js":
                        continue
                    dst.writestr(item, src.read(item.filename))
            miss_ver = civil_dist.verify_civil_archive(missing_zip)
            self.assertFalse(miss_ver["ok"])
            self.assertTrue(any("missing_archive_files" in e for e in miss_ver["errors"]))

            # SN08: Source vs extracted archive HTTP 200, MIME type & SHA-256 parity for all allowlisted assets.
            import hashlib
            extract_dir = tmp_dir / "ext_parity"
            with zipfile.ZipFile(clean_zip, "r") as zf:
                zf.extractall(extract_dir)
            ukb_a = tmp_dir / "ukb_a.json"
            ukb_b = tmp_dir / "ukb_b.json"
            p_src, m_src = _start_blocked_sim_server(ROOT_DIR, ukb_a)
            p_ext, m_ext = _start_blocked_sim_server(extract_dir, ukb_b)
            try:
                b_src = f"http://127.0.0.1:{m_src['bind_port']}"
                b_ext = f"http://127.0.0.1:{m_ext['bind_port']}"
                for asset in sim_server.CIVIL_SIM_ASSETS:
                    st1, h1, body1 = e2e_lib.http_request(b_src, f"/sim/{asset}")
                    st2, h2, body2 = e2e_lib.http_request(b_ext, f"/sim/{asset}")
                    self.assertEqual((st1, st2), (200, 200), asset)
                    expected_mime = sim_server.SIM_TYPES[Path(asset).suffix]
                    self.assertTrue(h1.get("content-type", "").startswith(expected_mime), f"{asset}: {h1}")
                    self.assertTrue(h2.get("content-type", "").startswith(expected_mime), f"{asset}: {h2}")
                    self.assertEqual(hashlib.sha256(body1).hexdigest(), hashlib.sha256(body2).hexdigest(), asset)
                # Disallowed unlisted file MUST return 404 on both.
                self.assertEqual(e2e_lib.http_request(b_src, "/sim/not_in_allowlist.js")[0], 404)
                self.assertEqual(e2e_lib.http_request(b_ext, "/sim/not_in_allowlist.js")[0], 404)
            finally:
                _stop_child(p_src)
                _stop_child(p_ext)

    def test_sim_server_rte_maps_allowlist_traversal_head_symlink_and_missing_dir(self) -> None:
        with tempfile.TemporaryDirectory(prefix="supernova_sim_maps_test_") as td:
            tmp_dir = Path(td).resolve()
            maps_dir = tmp_dir / "maps"
            rte_dir = maps_dir / "rte_kulliyesi"
            (rte_dir / "raw").mkdir(parents=True, exist_ok=True)
            (maps_dir / "secret.json").write_bytes(b'{"secret":"outside_rte_dir"}')
            (rte_dir / "campus_osm.json").write_bytes(b'{"osm":"not_allowlisted"}')
            (rte_dir / "raw" / "nominatim.json").write_bytes(b'{"raw":"not_allowlisted"}')

            fixture_payloads: dict[str, bytes] = {}
            for idx, fname in enumerate(sorted(sim_server.RTE_MAP_ALLOWLIST)):
                suffix = Path(fname).suffix
                if suffix == ".json":
                    data = json.dumps({"file": fname, "idx": idx}).encode("utf-8")
                elif suffix == ".png":
                    data = b"\x89PNG\r\n\x1a\n" + bytes([idx]) * 32
                elif suffix == ".jpg":
                    data = b"\xff\xd8\xff\xe0" + bytes([idx]) * 32 + b"\xff\xd9"
                else:
                    data = bytes([(idx + i) % 256 for i in range(96)])
                (rte_dir / fname).write_bytes(data)
                fixture_payloads[fname] = data

            srv = sim_server.create_sim_server(host="127.0.0.1", port=0, maps_dir=maps_dir)
            port = int(srv.server_address[1])
            base = f"http://127.0.0.1:{port}"
            thread = threading.Thread(target=srv.serve_forever, daemon=True)
            thread.start()
            try:
                # 1) Allowlist GET + MIME + nosniff
                for fname, expected in fixture_payloads.items():
                    st, hdrs, body = e2e_lib.http_request(base, f"/maps/rte_kulliyesi/{fname}")
                    self.assertEqual(st, 200, f"GET /maps/rte_kulliyesi/{fname} returned {st}")
                    self.assertEqual(body, expected)
                    self.assertEqual(hdrs.get("content-type"), sim_server.RTE_MAP_TYPES[Path(fname).suffix])
                    self.assertEqual(hdrs.get("x-content-type-options"), "nosniff")

                # 2) HEAD 200 uses stat().st_size instead of reading file body
                with patch.object(Path, "read_bytes", side_effect=AssertionError("HEAD must not read file body")):
                    for fname in ("meta.json", "campus_geometry.bin", "heightmap_16bit.png", "ground_ortho.jpg", "ground_ortho_core.jpg", "heightmap.raw"):
                        st_h, hdrs_h, body_h = e2e_lib.http_request(
                            base, f"/maps/rte_kulliyesi/{fname}", method="HEAD"
                        )
                        self.assertEqual(st_h, 200, f"HEAD /maps/rte_kulliyesi/{fname} returned {st_h}")
                        self.assertEqual(body_h, b"")
                        self.assertEqual(hdrs_h.get("content-length"), str(len(fixture_payloads[fname])))
                        self.assertEqual(hdrs_h.get("content-type"), sim_server.RTE_MAP_TYPES[Path(fname).suffix])
                        self.assertEqual(hdrs_h.get("x-content-type-options"), "nosniff")
                    st_sim, hdrs_sim, body_sim = e2e_lib.http_request(base, "/sim/sim_clock.js", method="HEAD")
                    self.assertEqual(st_sim, 200)
                    self.assertEqual(body_sim, b"")
                    self.assertEqual(
                        hdrs_sim.get("content-length"),
                        str((sim_server.SIM_DIR / "sim_clock.js").stat().st_size),
                    )
                    self.assertEqual(hdrs_sim.get("x-content-type-options"), "nosniff")

                # 3) Non-allowlisted files rejected with 404
                for blocked in (
                    "/maps/rte_kulliyesi/campus_osm.json",
                    "/maps/rte_kulliyesi/raw/nominatim.json",
                    "/maps/rte_kulliyesi/META.JSON",
                    "/maps/rte_kulliyesi/secret.txt",
                ):
                    st_b, _, _ = e2e_lib.http_request(base, blocked)
                    self.assertEqual(st_b, 404, f"Expected 404 for {blocked}")

                # 4) Traversal (.., %2e%2e, backslash) rejected with 404
                for target in (
                    "/maps/rte_kulliyesi/../secret.json",
                    "/maps/rte_kulliyesi/%2e%2e/secret.json",
                    "/maps/rte_kulliyesi/..%5csecret.json",
                    "/maps/rte_kulliyesi/%2e%2e%2fmeta.json",
                ):
                    st_t, body_t = e2e_lib.raw_http_get("127.0.0.1", port, target)
                    self.assertEqual(st_t, 404, f"Traversal {target} returned {st_t}")
                    self.assertNotIn(b"outside_rte_dir", body_t)

                # 5) Directory symlink escape rejected (rte_dir.parent == maps_dir)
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

                # 6) Missing maps directory returns clean 404 for GET and HEAD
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

    def test_reference_gcs_defaults_preserved(self) -> None:
        self.assertEqual(imu_web.HOST, "0.0.0.0")
        self.assertEqual(imu_web.PORT, "COM7")
        self.assertEqual(imu_web.HTTP_PORT, 8765)
        self.assertFalse(imu_web.ALLOW_LAN_UKB)
        self.assertEqual(imu_web.parse_cli_args([]), ("COM7", "0.0.0.0", 8765, False))


if __name__ == "__main__":
    unittest.main()
