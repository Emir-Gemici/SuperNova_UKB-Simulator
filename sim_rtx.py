"""Start the local simulator in a separate, high-performance Chromium session."""

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
URL = "http://127.0.0.1:8765"


def _gcs_available():
    return (ROOT / "imu_web.py").is_file() and importlib.util.find_spec("serial") is not None


def _probe_network_info(url):
    try:
        with urlopen(url + "/network_info", timeout=1.5) as response:
            info = json.load(response)
        if isinstance(info, dict) and {"port", "lan_enabled", "lan_ips", "allow_lan_ukb"} <= info.keys():
            return info
    except (OSError, ValueError):
        pass
    return None


def network_info(base):
    info = _probe_network_info(base)
    if info is not None:
        return info
    parsed = urlsplit(base)
    if (parsed.hostname or "").lower() == "localhost":
        netloc = f"127.0.0.1:{parsed.port}" if parsed.port else "127.0.0.1"
        fallback = urlunsplit((parsed.scheme, netloc, "", "", ""))
        return _probe_network_info(fallback)
    return None


def launcher_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    flags = parser.add_mutually_exclusive_group()
    flags.add_argument("--local-only", action="store_true", help="Sunucuyu yalnızca bu bilgisayara bağla")
    flags.add_argument("--allow-lan-ukb", action="store_true", help="LAN üzerinden UKB yazmayı aç")
    parser.add_argument("--sim-only", action="store_true", help="Aygıtsız sivil simülasyon kipinde başlat (seri port ve UKB kapalı)")
    parser.add_argument("--vsync-off", action="store_true", help="Donanım VSync sınırını kapat (--disable-gpu-vsync --disable-frame-rate-limit)")
    parser.add_argument(
        "--gpu",
        choices=("high-performance", "low-power", "default"),
        default="high-performance",
        help="Chromium GPU seçimi (varsayılan: high-performance)",
    )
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
            for executable in (
                "Google/Chrome/Application/chrome.exe",
                "Microsoft/Edge/Application/msedge.exe",
                "BraveSoftware/Brave-Browser/Application/brave.exe",
            ):
                path = Path(directory) / executable
                if path.is_file():
                    return path
    for cmd in ("chrome", "msedge", "google-chrome", "chromium", "chromium-browser", "brave"):
        found = shutil.which(cmd)
        if found:
            return Path(found)
    sys.exit("Chrome, Edge veya uyumlu bir Chromium tarayıcısı bulunamadı.")


def _open_launch_log(profile_base):
    try:
        log_dir = Path(profile_base) / "SuperNova"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_path = log_dir / "server_launch.log"
        return open(log_path, "w+", encoding="utf-8", errors="replace"), log_path
    except OSError:
        return tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace"), None


def _read_log_tail(log_file):
    if log_file is None:
        return ""
    try:
        log_file.flush()
        log_file.seek(0)
        lines = [line.strip() for line in log_file.read().splitlines() if line.strip()]
        return " | ".join(lines[-5:]) if lines else ""
    except OSError:
        return ""


_UKB_USB_VIDS = {0x0483, 0x303A, 0x1A86, 0x10C4, 0x0403}  # STMicro, Espressif, WCH CH34x, CP210x, FTDI
_UKB_DESC_HINTS = ("stmicroelectronics", "stm32", "esp32", "ch340", "ch343", "ch9102", "cp210", "usb-serial", "usb serial")


def detect_ukb_port(default="COM7"):
    try:
        from serial.tools import list_ports
        ports = list(list_ports.comports())
    except Exception:
        return default
    for p in ports:
        vid = getattr(p, "vid", None)
        desc = f"{getattr(p, 'description', '')} {getattr(p, 'manufacturer', '')}".lower()
        if vid in _UKB_USB_VIDS or any(h in desc for h in _UKB_DESC_HINTS):
            return p.device
    for p in ports:
        if getattr(p, "device", None) == default:
            return default
    return default


def _build_server_command(sim_only, port, local_only, allow_lan_ukb):
    if sim_only:
        command = [sys.executable, str(ROOT / "sim_server.py"), "--port", str(port)]
        if local_only:
            command.append("--local-only")
        return command
    serial_port = detect_ukb_port("COM7")
    command = [sys.executable, str(ROOT / "imu_web.py"), serial_port, "--port", str(port)]
    if local_only:
        command.append("--local-only")
    if allow_lan_ukb:
        command.append("--allow-lan-ukb")
    return command


def _start_and_wait(command, base, profile_base):
    log_file, _ = _open_launch_log(profile_base)
    server = subprocess.Popen(
        command,
        cwd=ROOT,
        stdout=log_file,
        stderr=log_file,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    for _ in range(80):
        info = network_info(base)
        if info is not None:
            try:
                log_file.close()
            except OSError:
                pass
            return info, None, ""
        rc = server.poll()
        if rc is not None:
            tail = _read_log_tail(log_file)
            try:
                log_file.close()
            except OSError:
                pass
            return None, rc, tail
        time.sleep(0.15)
    tail = _read_log_tail(log_file)
    try:
        log_file.close()
    except OSError:
        pass
    try:
        server.terminate()
        server.wait(timeout=2)
    except Exception:
        try:
            server.kill()
        except Exception:
            pass
    return None, "timeout", tail


def _build_browser_command(browser, profile, page, *, gpu="high-performance", vsync_off=False, platform=None):
    plat = sys.platform if platform is None else platform
    cmd = [str(browser)]
    if gpu == "high-performance":
        cmd.append("--force-high-performance-gpu")
    elif gpu == "low-power":
        cmd.append("--force-low-power-gpu")
    cmd.append("--use-gl=angle")
    if str(plat).startswith("win"):
        cmd.extend(["--use-angle=d3d11", "--disable-direct-composition"])
    cmd.extend(["--enable-webgl", "--ignore-gpu-blocklist"])
    if vsync_off:
        cmd.extend(["--disable-gpu-vsync", "--disable-frame-rate-limit"])
    cmd.extend([
        "--disable-background-networking",
        "--disable-sync",
        "--no-first-run",
        "--no-default-browser-check",
        f"--user-data-dir={profile}",
        f"--app={page}",
    ])
    return cmd


def main():
    args, target, local = launcher_args()
    base = urlunsplit((target.scheme, target.netloc, "", "", ""))
    effective_sim_only = args.sim_only
    profile_base = os.environ.get("LOCALAPPDATA", "").strip() or str(Path.home())
    browser = find_browser()
    info = network_info(base)
    if info is None:
        if not local or target.scheme != "http" or target.hostname == "::1":
            sys.exit("Belirtilen adreste SuperNova sunucusuna ulaşılamadı.")
        if not effective_sim_only and not _gcs_available():
            if args.allow_lan_ukb:
                sys.exit("Donanım GCS (--allow-lan-ukb) için imu_web.py ve pyserial gereklidir (pip install -r requirements-gcs.txt).")
            if (ROOT / "sim_server.py").is_file():
                effective_sim_only = True
                print("Not: pyserial veya imu_web.py bulunamadı; aygıtsız sivil simülasyon kipine (sim_server.py) geçiliyor.")
        port = target.port or 80
        command = _build_server_command(effective_sim_only, port, args.local_only, args.allow_lan_ukb)
        info, err, tail = _start_and_wait(command, base, profile_base)
        if info is None and not effective_sim_only and not args.allow_lan_ukb and err != "timeout" and (ROOT / "sim_server.py").is_file():
            detail = f" ({tail})" if tail else ""
            print(f"Not: imu_web.py başlatılamadı{detail}; aygıtsız sivil simülasyon kipine (sim_server.py) geçiliyor.")
            effective_sim_only = True
            command = _build_server_command(True, port, args.local_only, False)
            info, err, tail = _start_and_wait(command, base, profile_base)
        if info is None:
            detail = f" Detay: {tail}" if tail else ""
            if err == "timeout":
                sys.exit(f"Yerel sunucu zamanında yanıt vermedi.{detail}")
            sys.exit(f"Yerel simülasyon sunucusu başlatılamadı (çıkış kodu {err}).{detail}")

    if effective_sim_only:
        page = target._replace(path=target.path or "/").geturl()
    else:
        page = target._replace(path=target.path or "/", fragment=target.fragment or "sim").geturl()

    scheme = "http:" + "/" + "/"
    if effective_sim_only:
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
    profile = Path(profile_base) / "SuperNova" / "SimulatorBrowser"
    subprocess.Popen(
        _build_browser_command(
            browser,
            profile,
            page,
            gpu=args.gpu,
            vsync_off=args.vsync_off,
        )
    )


if __name__ == "__main__":
    main()
