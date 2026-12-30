"""SuperNova Civil 3D Flight Simulator — Device-Less Standalone HTTP Server (v2.0).

Pure Python 3 standard library entrypoint for civil pilotage training.
- Zero pySerial dependency, zero serial port access, zero serial threads.
- Zero UKB hardware configuration imports, endpoints, or file writes.
- Serves only the explicit civil simulator runtime allowlist under ``sim/``.
- Defaults to loopback (127.0.0.1:8765) with optional read-only ``--lan``.
"""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote
import json
import re
import socket
import sys

ENGINE_VERSION = "v2.0"
SIM_SCOPE = "civil"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765

# Explicit runtime asset allowlist for civil simulator mode (excludes ukb_rc_ui.js and *.test.mjs).
CIVIL_SIM_ASSETS: tuple[str, ...] = (
    "sim_aero.js",
    "sim_airfield.js",
    "sim_airframe_calc.js",
    "sim_atmosphere.js",
    "sim_audio.js",
    "sim_blackbox.js",
    "sim_calibration.js",
    "sim_clock.js",
    "sim_controls.js",
    "sim_controls_ui.js",
    "sim_debrief.js",
    "sim_gamepad.js",
    "sim_gear.js",
    "sim_physics.js",
    "sim_propulsion.js",
    "sim_realism.js",
    "sim_renderer.js",
    "sim_scenarios.js",
    "sim_session.js",
    "sim_styles.css",
    "sim_ui.js",
    "sim_vehicle_audit.js",
)
_CIVIL_SIM_ASSET_SET = frozenset(CIVIL_SIM_ASSETS)

SIM_DIR = (Path(__file__).resolve().parent / "sim").resolve()
MAPS_DIR = (Path(__file__).resolve().parent / "maps").resolve()
SIM_TYPES = {
    ".js": "application/javascript",
    ".mjs": "application/javascript",
    ".css": "text/css",
}
RTE_MAP_ALLOWLIST: frozenset[str] = frozenset({
    "meta.json",
    "heightmap.raw",
    "heightmap_16bit.png",
    "splatmap.png",
    "mta_friends_cutout.png",
    "m5_meeting_atlas.png",
    "supernova_logo_decal.png",
    "ground_ortho.jpg",
    "ground_ortho_core.jpg",
    "campus_geometry.bin",
    "campus_geometry_manifest.json",
    "campus_instances.bin",
    "campus_instances_manifest.json",
    "campus_mosque_geom.bin",
    "campus_mosque_manifest.json",
    "campus_landmarks.json",
    "campus_colliders.json",
    "data_manifest.json",
})
RTE_MAP_TYPES = {
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".bin": "application/octet-stream",
    ".raw": "application/octet-stream",
}
_ASSET_NAME_RE = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+")

_HARDWARE_DISABLED_ENDPOINTS = frozenset({
    "/data",
    "/ukb_config",
    "/ukb_config/export_hpp",
    "/ukb_config/reset",
    "/lan_ukb_policy",
    "/set_axes",
    "/calibrate",
    "/reset_cal",
    "/rc_cal_start",
    "/rc_cal_save",
    "/rc_cal_cancel",
    "/rc_cal_reset",
    "/reset_rc_minmax",
})

_HTML_CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "frame-ancestors 'none'"
)

SIM_ONLY_HTML_PAGE = """<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>SuperNova • Sivil 3D Uçuş Simülatörü (v2.0)</title>
<style>
  :root {
    --bg: #0f141b;
    --panel: #19212c;
    --panel-2: #121923;
    --panel-3: #0b1017;
    --border: #2b3748;
    --text: #e6edf5;
    --muted: #93a4b8;
    --ok: #4ade80;
    --warn: #fbbf24;
    --err: #f87171;
    --accent: #68b82e;
    --cyan: #22d3ee;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 14px 18px 26px;
    background: var(--bg);
    color: var(--text);
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .shell {
    width: 100%;
    max-width: 1180px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .toolbar {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .title {
    font-weight: 700;
    font-size: 15px;
    letter-spacing: 0.02em;
    color: #f8fafc;
  }
  .subtitle {
    font-size: 11.5px;
    color: var(--muted);
    background: var(--panel-2);
    border: 1px solid var(--border);
    padding: 3px 9px;
    border-radius: 6px;
    font-family: Consolas, monospace;
  }
  .status-cluster {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 11px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 700;
    font-family: Consolas, monospace;
    background: var(--panel-2);
    border: 1px solid var(--border);
    color: var(--text);
  }
  .pill-civil {
    color: #86efac;
    border-color: #2f6f1e;
    background: rgba(104, 184, 46, 0.14);
  }
  .pill-btn {
    color: #a7f3d0;
    cursor: pointer;
  }
  .section { display: flex; flex-direction: column; gap: 12px; }
  .hidden { display: none !important; }
  button {
    border: 1px solid #3c4d63;
    border-radius: 7px;
    padding: 6px 12px;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    color: #f8fafc;
    background: #263242;
  }
  button:hover { background: #314155; }
  canvas {
    display: block;
    border-radius: 6px;
    background: #0a1019;
    align-self: center;
  }
</style>
<link rel="stylesheet" href="/sim/sim_styles.css" />
</head>
<body data-sim-mode="sim-only" data-sim-scope="civil">
<div class="shell">
  <div class="toolbar">
    <div class="brand-row">
      <div class="title">SuperNova • Sivil 3D Uçuş Simülatörü (v2.0)</div>
      <div class="subtitle">Çevrimdışı WebGL2 • Klavye &amp; Oyun Kolu • Genel Pilotaj Eğitimi</div>
    </div>
    <div class="status-cluster">
      <button id="lanBadge" class="pill pill-btn" type="button" title="Simülatör erişim adresini kopyala">Yalnızca Yerel</button>
      <div id="simModeBadge" class="pill pill-civil">Aygıtsız Sivil Eğitim Kipi (Seri/UKB Kapalı)</div>
    </div>
  </div>

  <div id="secSim" class="section" data-sim-mode="sim-only" data-sim-scope="civil"></div>
</div>
<script type="module" src="/sim/sim_ui.js"></script>
</body>
</html>
"""


def _is_loopback_host(host: str) -> bool:
    return host.strip().lower() in ("127.0.0.1", "localhost", "::1")


def discover_lan_ipv4s() -> list[str]:
    """Discover local non-loopback IPv4 addresses using stdlib sockets only."""
    found: set[str] = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                found.add(ip)
    except OSError:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("10.255.255.255", 1))
            ip = probe.getsockname()[0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                found.add(ip)
    except OSError:
        pass
    return sorted(found)


def parse_cli_args(argv: list[str]) -> tuple[str, int]:
    """Parse CLI arguments for the device-less civil simulator server.

    Fail-closed on unknown flags, positional COM ports, or UKB write flags.
    """
    host = DEFAULT_HOST
    http_port = DEFAULT_PORT
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--local-only":
            host = "127.0.0.1"
        elif arg == "--lan":
            host = "0.0.0.0"
        elif arg == "--host":
            value = argv[i + 1].strip() if i + 1 < len(argv) else ""
            if not value or value.startswith("-"):
                raise ValueError("--host geçerli bir dinleme adresi gerektirir.")
            host = value
            i += 1
        elif arg == "--port":
            value = argv[i + 1] if i + 1 < len(argv) else ""
            if not re.fullmatch(r"[0-9]{1,5}", value) or not 0 <= int(value) <= 65535:
                raise ValueError("--port 0 ile 65535 arasında bir tam sayı olmalıdır.")
            http_port = int(value)
            i += 1
        elif arg == "--allow-lan-ukb":
            raise ValueError("--allow-lan-ukb aygıtsız simülasyon kipinde desteklenmez.")
        else:
            raise ValueError(f"Aygıtsız simülasyon sunucusu için desteklenmeyen argüman: {arg}")
        i += 1
    return host, http_port


class SimOnlyHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 15.0

    def log_message(self, format: str, *args: object) -> None:
        return

    def _is_local_client(self) -> bool:
        ip = self.client_address[0] if self.client_address else ""
        return ip in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def _network_info_payload(self) -> dict[str, object]:
        bind_host = str(getattr(self.server, "bind_host", DEFAULT_HOST))
        srv_port = int(getattr(self.server, "server_port", DEFAULT_PORT))
        lan_enabled = not _is_loopback_host(bind_host)
        return {
            "host": bind_host,
            "port": srv_port,
            "lan_enabled": lan_enabled,
            "lan_ips": discover_lan_ipv4s() if lan_enabled else [],
            "client_ip": self.client_address[0] if self.client_address else "",
            "is_local_client": self._is_local_client(),
            "allow_lan_ukb": False,
            "lan_ukb_write_allowed": False,
            "mode": "sim-only",
            "scope": SIM_SCOPE,
            "engine_version": ENGINE_VERSION,
            "serial_enabled": False,
            "ukb_write_enabled": False,
        }

    def _send_headers(
        self,
        code: int,
        content_type: str,
        content_length: int,
        *,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(content_length))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()

    def _send_bytes(
        self,
        code: int,
        content_type: str,
        body: bytes,
        *,
        head_only: bool = False,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self._send_headers(code, content_type, len(body), extra_headers=extra_headers)
        if not head_only:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.close_connection = True

    def _send_file(
        self,
        asset: Path,
        content_type: str,
        *,
        head_only: bool = False,
    ) -> None:
        if head_only:
            self._send_headers(200, content_type, asset.stat().st_size)
        else:
            self._send_bytes(200, content_type, asset.read_bytes(), head_only=False)

    def _handle_read(self, *, head_only: bool = False) -> None:
        endpoint = self.path.partition("?")[0]
        if endpoint in ("/", "/index.html"):
            self._send_bytes(
                200,
                "text/html; charset=utf-8",
                SIM_ONLY_HTML_PAGE.encode("utf-8"),
                head_only=head_only,
                extra_headers={"Content-Security-Policy": _HTML_CSP},
            )
            return

        if endpoint == "/network_info":
            payload = json.dumps(self._network_info_payload()).encode("utf-8")
            self._send_bytes(200, "application/json", payload, head_only=head_only)
            return

        if endpoint in _HARDWARE_DISABLED_ENDPOINTS:
            payload = json.dumps({
                "error": "hardware_endpoint_disabled",
                "mode": "sim-only",
            }).encode("utf-8")
            self._send_bytes(404, "application/json", payload, head_only=head_only)
            return

        if endpoint.startswith("/sim/"):
            name = unquote(endpoint[5:])
            if name in _CIVIL_SIM_ASSET_SET and _ASSET_NAME_RE.fullmatch(name):
                sim_dir = Path(getattr(self.server, "sim_dir", SIM_DIR)).resolve()
                try:
                    asset = (sim_dir / name).resolve(strict=True)
                    mime = SIM_TYPES.get(asset.suffix)
                    if (
                        mime
                        and asset.suffix == Path(name).suffix
                        and asset.parent == sim_dir
                        and asset.name == name
                        and asset.is_file()
                    ):
                        self._send_file(asset, mime + "; charset=utf-8", head_only=head_only)
                        return
                except (OSError, RuntimeError):
                    pass

        if endpoint.startswith("/maps/rte_kulliyesi/"):
            name = unquote(endpoint[len("/maps/rte_kulliyesi/"):])
            if name in RTE_MAP_ALLOWLIST and _ASSET_NAME_RE.fullmatch(name):
                maps_dir = Path(getattr(self.server, "maps_dir", MAPS_DIR)).resolve()
                try:
                    rte_dir = (maps_dir / "rte_kulliyesi").resolve(strict=True)
                    if rte_dir.parent == maps_dir and rte_dir.name == "rte_kulliyesi" and rte_dir.is_dir():
                        asset = (rte_dir / name).resolve(strict=True)
                        mime = RTE_MAP_TYPES.get(asset.suffix)
                        if (
                            mime
                            and asset.suffix == Path(name).suffix
                            and asset.parent == rte_dir
                            and asset.name == name
                            and asset.is_file()
                        ):
                            self._send_file(asset, mime, head_only=head_only)
                            return
                except (OSError, RuntimeError):
                    pass

        self._send_bytes(404, "text/plain; charset=utf-8", b"Not Found", head_only=head_only)

    def _reject_write(self) -> None:
        payload = json.dumps({"error": "write_disabled_in_sim_only_mode"}).encode("utf-8")
        self._send_bytes(
            405,
            "application/json",
            payload,
            extra_headers={"Allow": "GET, HEAD"},
        )

    def do_GET(self) -> None:
        self._handle_read(head_only=False)

    def do_HEAD(self) -> None:
        self._handle_read(head_only=True)

    def do_POST(self) -> None:
        self._reject_write()

    def do_PUT(self) -> None:
        self._reject_write()

    def do_DELETE(self) -> None:
        self._reject_write()

    def do_PATCH(self) -> None:
        self._reject_write()


class ReusableSimHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        server_address: tuple[str, int],
        handler_cls: type[BaseHTTPRequestHandler] = SimOnlyHandler,
        *,
        sim_dir: Path | str | None = None,
        maps_dir: Path | str | None = None,
    ) -> None:
        self.bind_host = server_address[0]
        self.sim_dir = Path(sim_dir).resolve() if sim_dir is not None else SIM_DIR
        self.maps_dir = Path(maps_dir).resolve() if maps_dir is not None else MAPS_DIR
        super().__init__(server_address, handler_cls)


def create_sim_server(
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    sim_dir: Path | str | None = None,
    maps_dir: Path | str | None = None,
) -> ReusableSimHTTPServer:
    """Create a device-less civil simulator HTTP server (no serial or UKB)."""
    return ReusableSimHTTPServer((host, port), SimOnlyHandler, sim_dir=sim_dir, maps_dir=maps_dir)


def main(argv: list[str] | None = None) -> None:
    host, http_port = parse_cli_args(sys.argv[1:] if argv is None else argv)
    server = create_sim_server(host=host, port=http_port)
    actual_port = int(server.server_port)
    scheme = "http:" + "/" + "/"
    print(
        f"SuperNova Civil 3D Simulator ({ENGINE_VERSION}) running "
        f"(mode=sim-only, scope={SIM_SCOPE}, serial=disabled, ukb=disabled, bind={host}:{actual_port})",
        flush=True,
    )
    print(f"  Local     : {scheme}127.0.0.1:{actual_port}/", flush=True)
    if not _is_loopback_host(host):
        for ip in discover_lan_ipv4s():
            print(f"  LAN (Wi-Fi): {scheme}{ip}:{actual_port}/", flush=True)
        print("  UKB/Serial: DISABLED (Civil Sim-Only Mode)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
