"""Shared E2E test infrastructure for SuperNova V-Tail 3D Flight Simulator.

Pure Python 3.13 stdlib — zero external dependencies.
Provides:
  - Isolated ephemeral `imu_web.py` server launcher (port=0, dummy COM port, stdin state injection)
  - HTTP & raw-socket request helpers (raw socket preserves `..` path traversal sequences)
  - Zero-CDN / external-URL static scanner
  - `plainFlightController/` read-only protection verifier
  - Workspace Milestone Readiness probe (M1, M2, M2 Follow-up, M3)
"""

from __future__ import annotations

import http.client
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any


ROOT_DIR = Path(r"O:\SuperNova")
SIM_DIR = ROOT_DIR / "sim"
TESTS_DIR = Path(__file__).resolve().parent
PFC_DIR = ROOT_DIR / "plainFlightController"
IMU_WEB_PATH = ROOT_DIR / "imu_web.py"

PLAYWRIGHT_CHROMIUM_ARGS = [
    "--no-sandbox",
    "--disable-gpu-sandbox",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
]

# Exact 28 JSON keys returned by GET /data and all 8 POST endpoints in imu_web.py
EXPECTED_DATA_KEYS = frozenset({
    "armed",
    "ch",
    "ch_max",
    "ch_min",
    "connected",
    "failsafe",
    "has_rc",
    "hz",
    "imu_inv_pitch",
    "imu_inv_roll",
    "imu_swap_xy",
    "lost_comms",
    "mode_name",
    "mode_pos",
    "pitch",
    "pitch_offset",
    "port",
    "pwm",
    "raw_pitch",
    "raw_roll",
    "rc_cal_active",
    "rc_cal_saved",
    "roll",
    "roll_offset",
    "seq",
    "state",
    "state_name",
    "throttle_high",
})

# Bootstrap executed in a child process to host imu_web.py cleanly on port=0
_SERVER_BOOTSTRAP = r"""
import json, sys, threading
sys.path.insert(0, r"O:\SuperNova")
import imu_web

imu_web.PORT = "__TEST_DISCONNECTED_COM__"
server = imu_web.ReusableThreadingHTTPServer((imu_web.HOST, 0), imu_web.ImuHandler)
port = server.server_port

def _stdin_loop():
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except Exception:
            continue
        if isinstance(cmd, dict):
            if cmd.get("__action") == "shutdown":
                threading.Thread(target=server.shutdown, daemon=True).start()
                break
            patch = cmd.get("__patch", cmd)
            if isinstance(patch, dict):
                with imu_web.state_lock:
                    for k, v in patch.items():
                        if k in imu_web.state:
                            imu_web.state[k] = v

threading.Thread(target=_stdin_loop, daemon=True).start()
print(f"READY_PORT={port}", flush=True)
try:
    server.serve_forever()
finally:
    server.server_close()
"""


class IsolatedImuServer:
    """Context manager launching an isolated `imu_web.py` server on an ephemeral port."""

    def __init__(self, startup_timeout: float = 10.0) -> None:
        self.startup_timeout = startup_timeout
        self.proc: subprocess.Popen[str] | None = None
        self.port: int = 0
        self.base_url: str = ""

    def __enter__(self) -> "IsolatedImuServer":
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        self.proc = subprocess.Popen(
            [sys.executable, "-u", "-c", _SERVER_BOOTSTRAP],
            cwd=str(ROOT_DIR),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
        )
        deadline = time.monotonic() + self.startup_timeout
        ready_line = ""
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                err = self.proc.stderr.read() if self.proc.stderr else ""
                raise RuntimeError(f"Isolated imu_web server exited early ({self.proc.returncode}): {err}")
            line = self.proc.stdout.readline() if self.proc.stdout else ""
            if line.startswith("READY_PORT="):
                ready_line = line.strip()
                break
        if not ready_line:
            self.stop()
            raise TimeoutError("Timed out waiting for READY_PORT from isolated imu_web server")
        self.port = int(ready_line.split("=", 1)[1])
        self.base_url = f"http://127.0.0.1:{self.port}"
        return self

    def inject_state(self, patch: dict[str, Any]) -> None:
        """Push a partial state patch into `imu_web.state` under `state_lock`."""
        if not self.proc or not self.proc.stdin:
            raise RuntimeError("Isolated server not running")
        self.proc.stdin.write(json.dumps({"__patch": patch}) + "\n")
        self.proc.stdin.flush()
        time.sleep(0.02)

    def stop(self) -> None:
        if self.proc is None:
            return
        try:
            if self.proc.poll() is None and self.proc.stdin:
                self.proc.stdin.write(json.dumps({"__action": "shutdown"}) + "\n")
                self.proc.stdin.flush()
                self.proc.wait(timeout=3.0)
        except Exception:
            pass
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=2.0)
            except Exception:
                self.proc.kill()
        for pipe in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            if pipe:
                try:
                    pipe.close()
                except Exception:
                    pass
        self.proc = None

    def __exit__(self, exc_type, exc, tb) -> None:
        self.stop()


def http_request(
    base_url: str,
    path: str,
    method: str = "GET",
    body: bytes | dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 5.0,
) -> tuple[int, dict[str, str], bytes]:
    """Perform HTTP request returning (status, lowercased_headers, body_bytes)."""
    req_headers = dict(headers or {})
    data: bytes | None = None
    if isinstance(body, dict):
        data = json.dumps(body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    elif isinstance(body, bytes):
        data = body
    elif method.upper() == "POST":
        data = b""

    req = urllib.request.Request(
        f"{base_url.rstrip('/')}{path}",
        data=data,
        headers=req_headers,
        method=method.upper(),
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, hdrs, resp.read()
    except urllib.error.HTTPError as exc:
        hdrs = {k.lower(): v for k, v in exc.headers.items()} if exc.headers else {}
        return exc.code, hdrs, exc.read()


def http_json(
    base_url: str,
    path: str,
    method: str = "GET",
    body: bytes | dict[str, Any] | None = None,
    timeout: float = 5.0,
) -> tuple[int, dict[str, str], Any]:
    status, hdrs, raw = http_request(base_url, path, method=method, body=body, timeout=timeout)
    payload = json.loads(raw.decode("utf-8"))
    return status, hdrs, payload


def raw_http_get(host: str, port: int, raw_target: str, timeout: float = 5.0) -> tuple[int, bytes]:
    """Send raw HTTP/1.1 GET over TCP without client-side path normalization."""
    req = f"GET {raw_target} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n".encode("ascii")
    chunks: list[bytes] = []
    with socket.create_connection((host, port), timeout=timeout) as sock:
        sock.sendall(req)
        while True:
            buf = sock.recv(4096)
            if not buf:
                break
            chunks.append(buf)
    raw = b"".join(chunks)
    header_end = raw.find(b"\r\n\r\n")
    head = raw[:header_end] if header_end != -1 else raw
    body = raw[header_end + 4:] if header_end != -1 else b""
    first_line = head.split(b"\r\n", 1)[0].decode("ascii", errors="replace")
    parts = first_line.split(" ", 2)
    status = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
    return status, body


_URL_RE = re.compile(r"""(?:https?:)?//[^\s"'`<>()\\]+""", re.IGNORECASE)
_ALLOWED_LOCAL_URL_RE = re.compile(
    r"""^https?://(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\{HOST\})(?:[:/]|$)""",
    re.IGNORECASE,
)


def scan_external_urls(paths: list[Path]) -> list[dict[str, Any]]:
    """Scan files for external HTTP/HTTPS or protocol-relative CDN URLs.

    Ignores JS/C-style `//` comments and local `127.0.0.1` / `localhost` URLs.
    Returns list of violations: `{file, line, url, text}`.
    """
    violations: list[dict[str, Any]] = []
    for path in paths:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        for lineno, line in enumerate(text.splitlines(), start=1):
            stripped = line.lstrip()
            # Ignore single-line comments or JSDoc lines unless they look like HTML tag imports
            for m in _URL_RE.finditer(line):
                url = m.group(0)
                if url.startswith("//"):
                    # Only flag protocol-relative URLs inside HTML/CSS/string quotes (e.g. "//cdn...")
                    before = line[: m.start()]
                    if not before.endswith(('"', "'", "(", "src=", "href=")):
                        continue
                if _ALLOWED_LOCAL_URL_RE.match(url):
                    continue
                if stripped.startswith(("//", "/*", "*", "#")) and "http" not in url.lower():
                    continue
                # Ignore standard XML/SVG namespace if ever used in inline SVG
                if url.startswith("http://www.w3.org/"):
                    continue
                violations.append({
                    "file": str(path),
                    "line": lineno,
                    "url": url,
                    "text": line.strip()[:160],
                })
    return violations


def check_plain_flight_controller_protection() -> dict[str, Any]:
    """Verify `O:\\SuperNova\\plainFlightController` was not modified during simulator work."""
    errors: list[str] = []
    if not PFC_DIR.is_dir():
        return {"ok": False, "errors": [f"Missing directory: {PFC_DIR}"], "tracked_count": 0}

    ino_path = PFC_DIR / "PlainFlightController" / "PlainFlightController.ino"
    if not ino_path.is_file():
        errors.append(f"Missing firmware entrypoint: {ino_path}")

    tracked_count = 0
    untracked: list[str] = []
    try:
        ls_res = subprocess.run(
            ["git", "-C", str(PFC_DIR), "ls-files"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if ls_res.returncode != 0:
            errors.append(f"git ls-files failed: {ls_res.stderr.strip()}")
        else:
            tracked_files = [ln for ln in ls_res.stdout.splitlines() if ln.strip()]
            tracked_count = len(tracked_files)
            if tracked_count < 80:
                errors.append(f"Unexpected tracked firmware file count: {tracked_count}")

        st_res = subprocess.run(
            ["git", "-C", str(PFC_DIR), "status", "--porcelain", "--", "."],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if st_res.returncode != 0:
            errors.append(f"git status failed: {st_res.stderr.strip()}")
        else:
            for ln in st_res.stdout.splitlines():
                if ln.startswith("??"):
                    untracked.append(ln)
            if untracked:
                errors.append(f"Untracked files created inside plainFlightController: {untracked}")
    except Exception as exc:
        errors.append(f"git check failed: {exc}")

    # Verify no file inside plainFlightController was modified after simulator/test artifacts began
    pfc_mtimes = [p.stat().st_mtime for p in PFC_DIR.rglob("*") if p.is_file() and ".git" not in p.parts]
    max_pfc_mtime = max(pfc_mtimes) if pfc_mtimes else 0.0

    ref_files = []
    if SIM_DIR.is_dir():
        ref_files.extend([p for p in SIM_DIR.iterdir() if p.is_file()])
    if TESTS_DIR.is_dir():
        ref_files.extend([p for p in TESTS_DIR.iterdir() if p.is_file()])
    min_ref_mtime = min((p.stat().st_mtime for p in ref_files), default=float("inf"))

    if max_pfc_mtime > min_ref_mtime:
        newer = [
            str(p)
            for p in PFC_DIR.rglob("*")
            if p.is_file() and ".git" not in p.parts and p.stat().st_mtime > min_ref_mtime
        ]
        errors.append(f"plainFlightController files modified after simulator/test creation: {newer}")

    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "tracked_count": tracked_count,
        "untracked": untracked,
        "max_pfc_mtime": max_pfc_mtime,
    }


def probe_workspace_readiness() -> dict[str, Any]:
    """Inspect presence of M1, M2, M2_followup, and M3 artifacts without guessing."""
    physics_path = SIM_DIR / "sim_physics.js"
    renderer_path = SIM_DIR / "sim_renderer.js"
    scenarios_path = SIM_DIR / "sim_scenarios.js"
    ui_path = SIM_DIR / "sim_ui.js"
    styles_path = SIM_DIR / "sim_styles.css"

    imu_text = IMU_WEB_PATH.read_text(encoding="utf-8", errors="replace") if IMU_WEB_PATH.is_file() else ""
    renderer_text = renderer_path.read_text(encoding="utf-8", errors="replace") if renderer_path.is_file() else ""
    physics_text = physics_path.read_text(encoding="utf-8", errors="replace") if physics_path.is_file() else ""

    m1_ready = (
        physics_path.is_file()
        and "VTailFlightSim" in physics_text
        and "computePerformanceMetrics" in physics_text
        and "setAircraftParams" in physics_text
    )
    m2_core_ready = renderer_path.is_file() and "VTailRenderer" in renderer_text
    m2_followup_ready = (
        m2_core_ready
        and "setAircraftGeometry" in renderer_text
        and "targetUav" in renderer_text
        and "lockInfo" in renderer_text
    )
    m3_files_ready = all(p.is_file() for p in (scenarios_path, ui_path, styles_path))
    m3_imu_ready = (
        'data-tab="sim"' in imu_text
        and "secSim" in imu_text
        and "/sim/" in imu_text
        and "__supernovaSim" in imu_text
    )
    m3_ready = m3_files_ready and m3_imu_ready

    return {
        "m1": {
            "status": "PRESENT" if m1_ready else "AWAITING_IMPLEMENTATION",
            "ready": m1_ready,
            "files": {"sim_physics.js": physics_path.is_file()},
        },
        "m2": {
            "status": "PRESENT" if m2_core_ready else "AWAITING_IMPLEMENTATION",
            "ready": m2_core_ready,
            "followup_status": "PRESENT" if m2_followup_ready else "AWAITING_IMPLEMENTATION",
            "followup_ready": m2_followup_ready,
            "files": {"sim_renderer.js": renderer_path.is_file()},
        },
        "m3": {
            "status": "PRESENT" if m3_ready else "AWAITING_IMPLEMENTATION",
            "ready": m3_ready,
            "files": {
                "sim_scenarios.js": scenarios_path.is_file(),
                "sim_ui.js": ui_path.is_file(),
                "sim_styles.css": styles_path.is_file(),
                "imu_web_sim_integration": m3_imu_ready,
            },
        },
        "all_ready": bool(m1_ready and m2_core_ready and m2_followup_ready and m3_ready),
    }


def check_playwright_webgl2() -> dict[str, Any]:
    """Verify Playwright import, Chromium binary, and WebGL2 SwiftShader launch."""
    try:
        from playwright.sync_api import sync_playwright
    except Exception as exc:
        return {"ok": False, "error": f"Playwright import failed: {exc}"}

    try:
        with sync_playwright() as p:
            browser = None
            channel_used = "chromium"
            try:
                browser = p.chromium.launch(headless=True, args=PLAYWRIGHT_CHROMIUM_ARGS, timeout=15000)
            except Exception:
                channel_used = "msedge"
                browser = p.chromium.launch(
                    headless=True, channel="msedge", args=PLAYWRIGHT_CHROMIUM_ARGS, timeout=15000
                )
            try:
                page = browser.new_page(viewport={"width": 1280, "height": 800})
                info = page.evaluate(
                    """() => {
                        const c = document.createElement('canvas');
                        const gl = c.getContext('webgl2');
                        if (!gl) return { hasWebGL2: false };
                        return {
                            hasWebGL2: true,
                            version: gl.getParameter(gl.VERSION),
                            renderer: gl.getParameter(gl.RENDERER),
                        };
                    }"""
                )
                return {
                    "ok": bool(info.get("hasWebGL2")),
                    "channel": channel_used,
                    "webgl2": info,
                }
            finally:
                if browser:
                    browser.close()
    except Exception as exc:
        return {"ok": False, "error": f"Playwright WebGL2 launch failed: {exc}"}
