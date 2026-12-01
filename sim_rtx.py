"""Start the local simulator in a separate, high-performance Chromium session."""

import os
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
URL = "http://127.0.0.1:8765"


def server_ready():
    try:
        with urlopen(URL + "/sim/sim_ui.js", timeout=1) as response:
            return response.status == 200
    except OSError:
        return False


def find_browser():
    for key in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
        directory = os.environ.get(key)
        if directory:
            for executable in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"):
                path = Path(directory) / executable
                if path.is_file():
                    return path
    sys.exit("Chrome veya Edge bulunamadı.")


def main():
    browser = find_browser()
    if not server_ready():
        server = subprocess.Popen([sys.executable, str(ROOT / "imu_web.py"), "COM7"],
                                  cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW)
        for _ in range(40):
            if server_ready():
                break
            if server.poll() is not None:
                sys.exit("Yerel simülasyon sunucusu başlatılamadı.")
            time.sleep(0.15)
        else:
            sys.exit("Yerel sunucu zamanında yanıt vermedi.")
    profile = Path(os.environ["LOCALAPPDATA"]) / "SuperNova" / "SimulatorBrowser"
    subprocess.Popen([str(browser), "--force-high-performance-gpu", "--disable-background-networking",
                      "--disable-sync", "--no-first-run", "--no-default-browser-check",
                      f"--user-data-dir={profile}", f"--app={URL}/#sim"])


if __name__ == "__main__":
    main()
