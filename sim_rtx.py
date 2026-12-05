"""Start the local simulator in a separate, high-performance Chromium session."""

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
URL = "http://127.0.0.1:8765"


def network_info(base):
    try:
        with urlopen(base + "/network_info", timeout=1) as response:
            info = json.load(response)
        if isinstance(info, dict) and {"port", "lan_enabled", "lan_ips", "allow_lan_ukb"} <= info.keys():
            return info
    except (OSError, ValueError):
        pass
    return None


def launcher_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    flags = parser.add_mutually_exclusive_group()
    flags.add_argument("--local-only", action="store_true", help="Sunucuyu yalnızca bu bilgisayara bağla")
    flags.add_argument("--allow-lan-ukb", action="store_true", help="LAN üzerinden UKB yazmayı aç")
    parser.add_argument("--sim-only", action="store_true", help="Aygıtsız sivil simülasyon kipinde başlat (seri port ve UKB kapalı)")
    parser.add_argument("--url", default=URL, help="Simülatörün HTTP(S) adresi")
    args = parser.parse_args(argv)
    if args.sim_only and args.allow_lan_ukb:
        parser.error("--sim-only kipi --allow-lan-ukb ile birlikte kullanılamaz.")
    try:
        target = urlsplit(args.url)
        if target.scheme not in ("http", "https") or not target.hostname or target.username is not None or target.port == 0:
            raise ValueError
    except ValueError:
        parser.error("Geçerli bir HTTP(S) simülatör adresi girin.")
    local = target.hostname in ("localhost", "127.0.0.1", "::1")
    if args.local_only and not local:
        parser.error("--local-only yerel bir adres gerektirir.")
    return args, target, local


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
    args, target, local = launcher_args()
    base = urlunsplit((target.scheme, target.netloc, "", "", ""))
    if args.sim_only:
        page = target._replace(path=target.path or "/").geturl()
    else:
        page = target._replace(path=target.path or "/", fragment=target.fragment or "sim").geturl()
    browser = find_browser()
    info = network_info(base)
    if info is None:
        if not local or target.scheme != "http" or target.hostname == "::1":
            sys.exit("Belirtilen adreste SuperNova sunucusuna ulaşılamadı.")
        if args.sim_only:
            command = [sys.executable, str(ROOT / "sim_server.py"), "--port", str(target.port or 80)]
            if args.local_only:
                command.append("--local-only")
        else:
            command = [sys.executable, str(ROOT / "imu_web.py"), "COM7", "--port", str(target.port or 80)]
            if args.local_only:
                command.append("--local-only")
            if args.allow_lan_ukb:
                command.append("--allow-lan-ukb")
        server = subprocess.Popen(
            command,
            cwd=ROOT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        for _ in range(40):
            info = network_info(base)
            if info is not None:
                break
            if server.poll() is not None:
                sys.exit("Yerel simülasyon sunucusu başlatılamadı.")
            time.sleep(0.15)
        else:
            try:
                server.terminate()
                server.wait(timeout=2)
            except Exception:
                try:
                    server.kill()
                except Exception:
                    pass
            sys.exit("Yerel sunucu zamanında yanıt vermedi.")
    scheme = "http:" + "/" + "/"
    if args.sim_only:
        if info.get("mode") != "sim-only" or info.get("serial_enabled") or info.get("ukb_write_enabled"):
            sys.exit("Çalışan sunucu aygıtsız sivil simülasyon kipinde değil.")
        if args.local_only and info["lan_enabled"]:
            sys.exit("Çalışan sunucunun LAN ayarı istenen bayrakla uyuşmuyor.")
        print("Kip", "Aygıtsız sivil simülasyon (Seri/UKB kapalı)")
        print("Simülatör", page)
        if local:
            print("Yerel erişim", f"{scheme}127.0.0.1:{info['port']}/")
        if info["lan_enabled"]:
            for ip in info["lan_ips"]:
                print("LAN erişimi", f"{scheme}{ip}:{info['port']}/")
        else:
            print("LAN erişimi kapalı")
    else:
        if (args.local_only and info["lan_enabled"]) or (args.allow_lan_ukb and not (info["lan_enabled"] and info["allow_lan_ukb"])):
            sys.exit("Çalışan sunucunun LAN ayarı istenen bayrakla uyuşmuyor.")
        print("Simülatör", page)
        if local:
            print("Yerel erişim", f"{scheme}127.0.0.1:{info['port']}/#sim")
        if info["lan_enabled"]:
            for ip in info["lan_ips"]:
                print("LAN erişimi", f"{scheme}{ip}:{info['port']}/#sim")
        else:
            print("LAN erişimi kapalı")
        print("LAN UKB yazma", "açık" if info["allow_lan_ukb"] else "kapalı")
    profile_base = os.environ.get("LOCALAPPDATA", "").strip() or str(Path.home())
    profile = Path(profile_base) / "SuperNova" / "SimulatorBrowser"
    subprocess.Popen([str(browser), "--force-high-performance-gpu", "--disable-background-networking",
                      "--disable-sync", "--no-first-run", "--no-default-browser-check",
                      f"--user-data-dir={profile}", f"--app={page}"])


if __name__ == "__main__":
    main()
