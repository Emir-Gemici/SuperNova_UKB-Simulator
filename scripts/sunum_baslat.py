"""Launch the offline, device-free SuperNova presentation on loopback."""
from __future__ import annotations

import argparse
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

if not getattr(sys, "frozen", False):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sim_rtx import _build_browser_command, find_browser
from sim_server import create_sim_server


def main() -> int:
    parser = argparse.ArgumentParser(description="SuperNova v2.0")
    parser.add_argument("--no-browser", action="store_true", help="Sadece yerel sunucuyu başlat")
    args = parser.parse_args()
    with create_sim_server(host="127.0.0.1", port=0) as server:
        url = f"http://127.0.0.1:{server.server_port}/?sunum=1"
        print(url, flush=True)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            if not args.no_browser:
                try:
                    browser = find_browser()
                    with tempfile.TemporaryDirectory(prefix="SuperNova-", ignore_cleanup_errors=True) as profile:
                        command = _build_browser_command(browser, profile, url)
                        command.extend(["--start-maximized", "--disable-background-mode"])
                        if subprocess.run(command).returncode == 0:
                            return 0
                except (SystemExit, OSError) as exc:
                    print(exc, file=sys.stderr)
            print("Adresi tarayicida acin. Sunucuyu kapatmak icin Enter'a basin.", flush=True)
            sys.stdin.readline()
        except KeyboardInterrupt:
            pass
        finally:
            server.shutdown()
            worker.join()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
