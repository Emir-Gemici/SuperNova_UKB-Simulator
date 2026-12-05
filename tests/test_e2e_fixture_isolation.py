"""Regression tests for E2E fixture root, loopback, serial, and UKB isolation.

Verifies that `tests/e2e_lib.py` and `IsolatedImuServer`:
  1. Derive repo paths from `e2e_lib.py`'s own location (never hardcoded).
  2. Bind strictly to `127.0.0.1` on OS-assigned ephemeral ports (never `0.0.0.0`).
  3. Stub `discover_lan_ipv4s` and guard `serial.Serial` with zero serial opens
     and no `serial_reader_loop` thread.
  4. Isolate `SUPERNOVA_UKB_CONFIG_PATH` per server instance in a temporary
     directory outside `%LOCALAPPDATA%` and outside the repository, cleaning up
     both child processes and temporary directories on exit.
"""

from __future__ import annotations

import importlib.util
import os
import re
import shutil
import socket
import sys
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from typing import Any


SOURCE_ROOT = Path(__file__).resolve().parents[1]
SOURCE_E2E_LIB = SOURCE_ROOT / "tests" / "e2e_lib.py"
PROBE_ASSET_NAME = "_fixture_isolation_probe.js"


def _is_relative_to(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _load_e2e_lib_from(path: Path) -> tuple[str, Any]:
    mod_name = f"_supernova_e2e_lib_alt_{uuid.uuid4().hex}"
    spec = importlib.util.spec_from_file_location(mod_name, str(path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to build module spec for {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = module
    try:
        spec.loader.exec_module(module)
    except Exception:
        sys.modules.pop(mod_name, None)
        raise
    return mod_name, module


def _require_meta(meta: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in meta:
            return meta[key]
    raise AssertionError(f"Expected one of {keys!r} in child_meta, got keys: {sorted(meta.keys())}")


class TestE2EFixtureIsolation(unittest.TestCase):
    """Contract and live-isolation tests for `tests/e2e_lib.py`."""

    def _load_temp_e2e_lib(self, alt_e2e_path: Path) -> Any:
        mod_name, mod = _load_e2e_lib_from(alt_e2e_path)
        self.addCleanup(sys.modules.pop, mod_name, None)
        return mod

    def _assert_bootstrap_contract(self, bootstrap: str) -> None:
        low = bootstrap.lower()
        forbidden_win = "o:" + "\\supernova"
        forbidden_posix = "o:" + "/supernova"
        self.assertNotIn(
            forbidden_win,
            low,
            "_SERVER_BOOTSTRAP must not hardcode the primary Windows checkout path",
        )
        self.assertNotIn(
            forbidden_posix,
            low,
            "_SERVER_BOOTSTRAP must not hardcode the primary checkout path",
        )
        self.assertIn(
            "127.0.0.1",
            bootstrap,
            "_SERVER_BOOTSTRAP must explicitly bind loopback 127.0.0.1",
        )
        self.assertIsNone(
            re.search(r"ReusableThreadingHTTPServer\s*\(\s*\(\s*imu_web\.HOST\b", bootstrap),
            "_SERVER_BOOTSTRAP must bind 127.0.0.1 directly instead of imu_web.HOST",
        )
        self.assertRegex(
            bootstrap,
            r"discover_lan_ipv4s\s*=",
            "_SERVER_BOOTSTRAP must stub imu_web.discover_lan_ipv4s",
        )
        self.assertRegex(
            bootstrap,
            r"serial\.Serial\s*=",
            "_SERVER_BOOTSTRAP must guard serial.Serial against hardware opens",
        )

    def _create_alternate_checkout(self) -> tuple[Path, Path, Any, bytes]:
        self.assertFalse(
            (SOURCE_ROOT / "sim" / PROBE_ASSET_NAME).exists(),
            f"Source checkout must not contain {PROBE_ASSET_NAME}",
        )
        tmp_dir = tempfile.TemporaryDirectory(prefix="supernova_alt_checkout_")
        self.addCleanup(tmp_dir.cleanup)

        workspace_base = Path(tmp_dir.name).resolve()
        alt_root = workspace_base / "checkout"
        (alt_root / "tests").mkdir(parents=True, exist_ok=True)

        shutil.copy2(SOURCE_ROOT / "imu_web.py", alt_root / "imu_web.py")
        shutil.copy2(SOURCE_ROOT / "ukb_config.py", alt_root / "ukb_config.py")
        shutil.copytree(
            SOURCE_ROOT / "sim",
            alt_root / "sim",
            ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
        )
        shutil.copy2(SOURCE_E2E_LIB, alt_root / "tests" / "e2e_lib.py")

        token = uuid.uuid4().hex
        marker_bytes = (
            f"// fixture-isolation-probe:{token}\n"
            f"export const FIXTURE_ISOLATION_TOKEN = '{token}';\n"
        ).encode("utf-8")
        (alt_root / "sim" / PROBE_ASSET_NAME).write_bytes(marker_bytes)

        alt_e2e = self._load_temp_e2e_lib(alt_root / "tests" / "e2e_lib.py")
        # Safety gate: never spawn a child server if bootstrap still permits wildcard binding.
        self._assert_bootstrap_contract(str(alt_e2e._SERVER_BOOTSTRAP))
        return workspace_base, alt_root, alt_e2e, marker_bytes

    def _assert_port_refused(self, port: int, timeout: float = 2.0) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                    pass
            except OSError:
                return
            time.sleep(0.05)
        self.fail(f"Expected TCP connect to 127.0.0.1:{port} to be refused after shutdown")

    def _assert_no_serial_reader_thread(self, meta: dict[str, Any]) -> None:
        self.assertEqual(meta.get("serial_open_count"), 0, f"Unexpected serial opens: {meta}")
        checked_threads = False
        for key in ("threads", "thread_names"):
            if key in meta:
                threads = meta[key]
                self.assertIsInstance(threads, list, f"Expected list for child_meta[{key!r}]")
                self.assertFalse(
                    any("serial_reader_loop" in str(t) for t in threads),
                    f"serial_reader_loop thread must not run in IsolatedImuServer: {threads}",
                )
                checked_threads = True
        for key in ("serial_reader_loop_active", "has_serial_reader_thread"):
            if key in meta:
                self.assertFalse(meta[key], f"Expected child_meta[{key!r}] to be False: {meta}")
                checked_threads = True
        self.assertTrue(
            checked_threads,
            f"child_meta must report thread status (e.g. 'threads' or 'serial_reader_loop_active'): {sorted(meta.keys())}",
        )

    # ------------------------------------------------------------------
    # Socketless pre-fix characterization test (never opens any socket)
    # ------------------------------------------------------------------

    def test_socketless_root_derivation_and_loopback_bootstrap_contract(self) -> None:
        with tempfile.TemporaryDirectory(prefix="supernova_socketless_alt_") as td:
            alt_root = Path(td).resolve()
            alt_tests = alt_root / "tests"
            alt_tests.mkdir(parents=True, exist_ok=True)
            alt_e2e_path = alt_tests / "e2e_lib.py"
            shutil.copy2(SOURCE_E2E_LIB, alt_e2e_path)

            mod = self._load_temp_e2e_lib(alt_e2e_path)

            with self.subTest("ROOT_DIR derived from alternate e2e_lib location"):
                self.assertEqual(Path(mod.ROOT_DIR).resolve(), alt_root)
            with self.subTest("SIM_DIR derived from alternate root"):
                self.assertEqual(Path(mod.SIM_DIR).resolve(), alt_root / "sim")
            with self.subTest("IMU_WEB_PATH derived from alternate root"):
                self.assertEqual(Path(mod.IMU_WEB_PATH).resolve(), alt_root / "imu_web.py")
            with self.subTest("PFC_DIR derived from alternate root"):
                self.assertEqual(Path(mod.PFC_DIR).resolve(), alt_root / "plainFlightController")

            bootstrap = str(mod._SERVER_BOOTSTRAP)
            with self.subTest("_SERVER_BOOTSTRAP avoids hardcoded checkout path"):
                self.assertNotIn("o:" + "\\supernova", bootstrap.lower())
                self.assertNotIn("o:" + "/supernova", bootstrap.lower())
            with self.subTest("_SERVER_BOOTSTRAP binds 127.0.0.1 instead of imu_web.HOST"):
                self.assertIn("127.0.0.1", bootstrap)
                self.assertIsNone(
                    re.search(r"ReusableThreadingHTTPServer\s*\(\s*\(\s*imu_web\.HOST\b", bootstrap)
                )
            with self.subTest("_SERVER_BOOTSTRAP stubs discover_lan_ipv4s"):
                self.assertRegex(bootstrap, r"discover_lan_ipv4s\s*=")
            with self.subTest("_SERVER_BOOTSTRAP guards serial.Serial"):
                self.assertRegex(bootstrap, r"serial\.Serial\s*=")

    # ------------------------------------------------------------------
    # Full alternate-copy live isolation tests
    # ------------------------------------------------------------------

    def test_alternate_copy_root_assets_loopback_and_serial_isolation(self) -> None:
        _, alt_root, alt_e2e, marker_bytes = self._create_alternate_checkout()

        # Parent e2e_lib module paths must all resolve inside the alternate checkout.
        self.assertEqual(Path(alt_e2e.ROOT_DIR).resolve(), alt_root)
        self.assertEqual(Path(alt_e2e.SIM_DIR).resolve(), alt_root / "sim")
        self.assertEqual(Path(alt_e2e.IMU_WEB_PATH).resolve(), alt_root / "imu_web.py")
        self.assertEqual(Path(alt_e2e.PFC_DIR).resolve(), alt_root / "plainFlightController")

        proc = None
        bound_port = 0
        ukb_cfg_path: Path | None = None
        with alt_e2e.IsolatedImuServer() as srv:
            proc = srv.proc
            bound_port = srv.port
            self.assertIsNotNone(proc)
            self.assertGreater(bound_port, 0)
            self.assertEqual(srv.bind_host, "127.0.0.1")
            self.assertEqual(srv.base_url, f"http://127.0.0.1:{bound_port}")

            meta = srv.child_meta
            self.assertIsInstance(meta, dict)
            self.assertEqual(meta.get("bind_host"), "127.0.0.1")

            child_imu = Path(_require_meta(meta, "imu_web_file", "imu_web.__file__")).resolve()
            child_ukb = Path(_require_meta(meta, "ukb_config_file", "ukb_config.__file__")).resolve()
            child_sim = Path(_require_meta(meta, "sim_dir", "imu_web_sim_dir", "imu_web.SIM_DIR")).resolve()

            self.assertEqual(child_imu, (alt_root / "imu_web.py").resolve())
            self.assertEqual(child_ukb, (alt_root / "ukb_config.py").resolve())
            self.assertEqual(child_sim, (alt_root / "sim").resolve())
            self.assertFalse(_is_relative_to(child_imu, SOURCE_ROOT))
            self.assertFalse(_is_relative_to(child_ukb, SOURCE_ROOT))
            self.assertFalse(_is_relative_to(child_sim, SOURCE_ROOT))

            ukb_cfg_path = Path(srv.ukb_config_path).resolve()
            if "ukb_config_path" in meta:
                self.assertEqual(Path(meta["ukb_config_path"]).resolve(), ukb_cfg_path)

            # Static asset probe must come from the alternate copy, not the primary checkout.
            st_probe, hdrs_probe, body_probe = alt_e2e.http_request(srv.base_url, f"/sim/{PROBE_ASSET_NAME}")
            self.assertEqual(st_probe, 200)
            self.assertIn("javascript", hdrs_probe.get("content-type", "").lower())
            self.assertEqual(body_probe, marker_bytes)

            # /network_info must report strict loopback isolation with no LAN scan.
            st_net, _, net = alt_e2e.http_json(srv.base_url, "/network_info")
            self.assertEqual(st_net, 200)
            self.assertEqual(net["host"], "127.0.0.1")
            self.assertIs(net["lan_enabled"], False)
            self.assertEqual(net["lan_ips"], [])
            self.assertEqual(net["port"], bound_port)
            self.assertIs(net["is_local_client"], True)

            # Zero serial opens and no serial_reader_loop background thread.
            self._assert_no_serial_reader_thread(meta)

        # Teardown verification: child process exited, port refused, temp UKB dir removed.
        assert proc is not None and ukb_cfg_path is not None
        self.assertIsNotNone(proc.returncode, "IsolatedImuServer child process did not terminate on exit")
        self._assert_port_refused(bound_port)
        self.assertFalse(ukb_cfg_path.exists(), f"Temp UKB config file leaked: {ukb_cfg_path}")
        self.assertFalse(ukb_cfg_path.parent.exists(), f"Temp UKB directory leaked: {ukb_cfg_path.parent}")

    def test_concurrent_servers_distinct_ports_ukb_isolation_and_cleanup(self) -> None:
        workspace_base, alt_root, alt_e2e, _ = self._create_alternate_checkout()

        # Point LOCALAPPDATA at a sibling sentinel directory so we prove writes never touch
        # `%LOCALAPPDATA%` without ever risking or inspecting the host user's real profile.
        orig_localappdata = os.environ.get("LOCALAPPDATA")
        orig_ukb_override = os.environ.get("SUPERNOVA_UKB_CONFIG_PATH")
        sentinel_localappdata = workspace_base / "sentinel_localappdata"
        sentinel_localappdata.mkdir(parents=True, exist_ok=True)

        def _restore_env() -> None:
            if orig_localappdata is None:
                os.environ.pop("LOCALAPPDATA", None)
            else:
                os.environ["LOCALAPPDATA"] = orig_localappdata
            if orig_ukb_override is None:
                os.environ.pop("SUPERNOVA_UKB_CONFIG_PATH", None)
            else:
                os.environ["SUPERNOVA_UKB_CONFIG_PATH"] = orig_ukb_override

        self.addCleanup(_restore_env)
        os.environ["LOCALAPPDATA"] = str(sentinel_localappdata)
        os.environ.pop("SUPERNOVA_UKB_CONFIG_PATH", None)

        proc1 = proc2 = None
        port1 = port2 = 0
        cfg1: Path | None = None
        cfg2: Path | None = None
        sys_temp_root = Path(tempfile.gettempdir()).resolve()

        with alt_e2e.IsolatedImuServer() as srv1, alt_e2e.IsolatedImuServer() as srv2:
            proc1, proc2 = srv1.proc, srv2.proc
            port1, port2 = srv1.port, srv2.port
            cfg1 = Path(srv1.ukb_config_path).resolve()
            cfg2 = Path(srv2.ukb_config_path).resolve()

            # Distinct OS-assigned ephemeral ports on loopback.
            self.assertGreater(port1, 0)
            self.assertGreater(port2, 0)
            self.assertNotEqual(port1, port2)
            self.assertEqual(srv1.bind_host, "127.0.0.1")
            self.assertEqual(srv2.bind_host, "127.0.0.1")
            self.assertEqual(srv1.child_meta.get("bind_host"), "127.0.0.1")
            self.assertEqual(srv2.child_meta.get("bind_host"), "127.0.0.1")

            # Distinct fixture-scoped temporary UKB config paths outside repo & %LOCALAPPDATA%.
            self.assertNotEqual(cfg1, cfg2)
            self.assertNotEqual(cfg1.parent, cfg2.parent)
            for label, cfg_path in (("srv1", cfg1), ("srv2", cfg2)):
                self.assertNotEqual(
                    cfg_path.parent,
                    sys_temp_root,
                    f"{label} UKB config must live in its own fixture-scoped temp directory",
                )
                self.assertFalse(
                    _is_relative_to(cfg_path, SOURCE_ROOT),
                    f"{label} UKB config must be outside source repo: {cfg_path}",
                )
                self.assertFalse(
                    _is_relative_to(cfg_path, alt_root),
                    f"{label} UKB config must be outside alternate checkout: {cfg_path}",
                )
                self.assertFalse(
                    _is_relative_to(cfg_path, sentinel_localappdata),
                    f"{label} UKB config must be outside %LOCALAPPDATA%: {cfg_path}",
                )
                if orig_localappdata:
                    self.assertFalse(
                        _is_relative_to(cfg_path, Path(orig_localappdata).resolve() / "SuperNova"),
                        f"{label} UKB config must not reside in user %LOCALAPPDATA%\\SuperNova: {cfg_path}",
                    )

            # Serial isolation on both concurrent children.
            self._assert_no_serial_reader_thread(srv1.child_meta)
            self._assert_no_serial_reader_thread(srv2.child_meta)

            # Mutating UKB config on srv1 must not leak to srv2 or %LOCALAPPDATA%.
            st1_get, _, ukb1_before = alt_e2e.http_json(srv1.base_url, "/ukb_config")
            st2_get, _, ukb2_before = alt_e2e.http_json(srv2.base_url, "/ukb_config")
            self.assertEqual(st1_get, 200)
            self.assertEqual(st2_get, 200)
            default_model = ukb2_before["config"]["model_type"]
            default_mode_mid = ukb2_before["config"]["mode_mid"]

            updated = dict(ukb1_before["config"])
            updated["model_type"] = "PLANE_FLYING_WING"
            updated["mode_mid"] = "ACRO_TRAINER"
            updated["mode_low"] = "RATE"
            st1_post, _, res1 = alt_e2e.http_json(
                srv1.base_url,
                "/ukb_config",
                method="POST",
                body=updated,
            )
            self.assertEqual(st1_post, 200)
            self.assertTrue(res1["ok"])
            self.assertEqual(res1["config"]["model_type"], "PLANE_FLYING_WING")
            self.assertEqual(res1["config"]["mode_mid"], "ACRO_TRAINER")
            self.assertTrue(cfg1.is_file(), f"Expected srv1 UKB config persisted at {cfg1}")

            st1_after, _, ukb1_after = alt_e2e.http_json(srv1.base_url, "/ukb_config")
            st2_after, _, ukb2_after = alt_e2e.http_json(srv2.base_url, "/ukb_config")
            self.assertEqual(st1_after, 200)
            self.assertEqual(st2_after, 200)
            self.assertEqual(ukb1_after["config"]["model_type"], "PLANE_FLYING_WING")
            self.assertEqual(ukb1_after["config"]["mode_mid"], "ACRO_TRAINER")
            self.assertEqual(ukb2_after["config"]["model_type"], default_model)
            self.assertEqual(ukb2_after["config"]["mode_mid"], default_mode_mid)

            # Sentinel %LOCALAPPDATA% must remain completely empty.
            self.assertEqual(
                list(sentinel_localappdata.rglob("*")),
                [],
                "IsolatedImuServer unexpectedly wrote inside %LOCALAPPDATA%",
            )

        # Both child processes terminated, both ports refused, both temp UKB dirs cleaned up.
        assert proc1 is not None and proc2 is not None and cfg1 is not None and cfg2 is not None
        self.assertIsNotNone(proc1.returncode, "srv1 child process did not terminate on exit")
        self.assertIsNotNone(proc2.returncode, "srv2 child process did not terminate on exit")
        self._assert_port_refused(port1)
        self._assert_port_refused(port2)
        self.assertFalse(cfg1.exists(), f"srv1 temp UKB config leaked: {cfg1}")
        self.assertFalse(cfg1.parent.exists(), f"srv1 temp UKB dir leaked: {cfg1.parent}")
        self.assertFalse(cfg2.exists(), f"srv2 temp UKB config leaked: {cfg2}")
        self.assertFalse(cfg2.parent.exists(), f"srv2 temp UKB dir leaked: {cfg2.parent}")


if __name__ == "__main__":
    unittest.main()
