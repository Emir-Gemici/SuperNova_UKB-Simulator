from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit
import json
import queue
import re
import socket
import sys
import threading
import time
import serial
import ukb_config

PORT = "COM7"
BAUD = 500000
HOST = "0.0.0.0"
HTTP_PORT = 8765
ALLOW_LAN_UKB = False
WIFI_GCS_HOST = "192.168.4.1"
WIFI_GCS_PORT = 14550
WIFI_CONNECT_TIMEOUT = 0.45
WIFI_IDLE_TIMEOUT = 2.5


def _is_loopback_host(host: str) -> bool:
    return host.strip().lower() in ("127.0.0.1", "localhost", "::1")


def parse_cli_args(argv: list[str]) -> tuple[str, str, int, bool]:
    """Parse optional positional COM port and LAN/port flags for CLI execution."""
    port_name = "COM7"
    host = "0.0.0.0"
    http_port = 8765
    allow_lan_ukb = False
    i = 0
    positional_done = False
    while i < len(argv):
        arg = argv[i]
        if arg == "--local-only":
            host = "127.0.0.1"
        elif arg == "--allow-lan-ukb":
            allow_lan_ukb = True
        elif arg == "--host":
            value = argv[i + 1].strip() if i + 1 < len(argv) else ""
            if not value or value.startswith("-"):
                raise ValueError("--host geçerli bir dinleme adresi gerektirir.")
            host = value
            i += 1
        elif arg == "--port":
            value = argv[i + 1] if i + 1 < len(argv) else ""
            if not re.fullmatch(r"[0-9]{1,5}", value) or not 1 <= int(value) <= 65535:
                raise ValueError("--port 1 ile 65535 arasında bir tam sayı olmalıdır.")
            http_port = int(value)
            i += 1
        elif not arg.startswith("-") and not positional_done:
            port_name = arg
            positional_done = True
        i += 1
    return port_name, host, http_port, allow_lan_ukb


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

GCS_PATTERN = re.compile(
    r"GCS\s+R:([-+]?\d+(?:\.\d+)?)\s+P:([-+]?\d+(?:\.\d+)?)\s+S:(\d+)\s+A:([01])\s+M:(\d+)\s+FS:([01])\s+LC:([01])\s+TH:([01])\s+CH:([-+]?\d+),([-+]?\d+),([-+]?\d+),([-+]?\d+),([-+]?\d+),([-+]?\d+),([-+]?\d+),([-+]?\d+)(?:\s+RT:([-+]?\d+(?:\.\d+)?)\s+PT:([-+]?\d+(?:\.\d+)?))?(?:\s+AX:([01]),([01]),([01]))?(?:\s+RC:([01]),([01]))?"
)
LEGACY_PATTERN = re.compile(r"Roll:\s*([-+]?\d+(?:\.\d+)?),\s*Pitch:\s*([-+]?\d+(?:\.\d+)?)")
tx_queue: queue.Queue[bytes] = queue.Queue()

FLIGHT_STATES = {
    0: "PASS_THROUGH",
    1: "RATE",
    2: "SELF_LEVELLED",
    3: "ACRO_TRAINER",
    4: "PROP_HANG",
    5: "WAITING_TO_DISARM",
    6: "AP_WIFI",
    7: "FAULTED",
    8: "CALIBRATE",
    9: "DISARMED",
    10: "FAILSAFE",
}

MODE_NAMES = {
    0: "PASS_THROUGH",
    1: "RATE",
    2: "SELF_LEVELLED",
}

state_lock = threading.Lock()
axes_hold_until = 0.0
local_imu_override = {
    "active": False,
    "roll_offset": 0.0,
    "pitch_offset": 0.0,
    "swap_xy": False,
    "inv_roll": False,
    "inv_pitch": False,
}
rc_command_cv = threading.Condition(state_lock)
rc_command = None
rc_late_acks = set()
RC_ACK = re.compile(r"(RC_CAL_(?:START|SAVE|CANCEL|RESET))_ACK:([01])")


def request_rc_command(name, timeout=1.6):
    global rc_command
    with rc_command_cv:
        if not state["connected"] or not state["has_rc"]:
            return "offline"
        if name != "RC_CAL_CANCEL" and (state["armed"] or state["lost_comms"] or state["failsafe"]):
            return "interlock"
        if rc_command is not None or name in rc_late_acks:
            return "busy"
        if name == "RC_CAL_SAVE" and not state["rc_cal_active"]:
            return "inactive"
        command = {"name": name, "sent": False, "result": None}
        rc_command = command
        rc_command_cv.notify_all()
        rc_command_cv.wait_for(lambda: command["result"] is not None, timeout)
        if command["sent"] and command["result"] is None:
            rc_late_acks.add(name)
        if rc_command is command:
            rc_command = None
        return command["result"] or "timeout"


def handle_rc_ack(line):
    match = RC_ACK.fullmatch(line)
    if not match:
        return False
    with rc_command_cv:
        rc_late_acks.discard(match[1])
        if rc_command and rc_command["sent"] and match[1] == rc_command["name"]:
            rc_command["result"] = "confirmed" if match[2] == "1" else "rejected"
            rc_command_cv.notify_all()
    return True


raw_roll_buf: deque[float] = deque(maxlen=12)
raw_pitch_buf: deque[float] = deque(maxlen=12)
minmax_initialized = False

state: dict[str, object] = {
    "raw_roll": 0.0,
    "raw_pitch": 0.0,
    "roll": 0.0,
    "pitch": 0.0,
    "roll_offset": 0.0,
    "pitch_offset": 0.0,
    "imu_swap_xy": False,
    "imu_inv_roll": False,
    "imu_inv_pitch": False,
    "rc_cal_active": False,
    "rc_cal_saved": False,
    "hz": 0.0,
    "connected": False,
    "port": PORT,
    "seq": 0,
    "has_rc": False,
    "state": 9,
    "state_name": "DISARMED",
    "armed": False,
    "mode_pos": 0,
    "mode_name": "PASS_THROUGH",
    "failsafe": False,
    "lost_comms": False,
    "throttle_high": False,
    "ch": [0] * 8,
    "pwm": [1500] * 8,
    "ch_min": [1500] * 8,
    "ch_max": [1500] * 8,
}

HTML_PAGE = """<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>PlainFlightController - Mission Planner GCS</title>
<style>
  :root {
    --bg: #0f141b;
    --panel: #19212c;
    --panel-2: #121923;
    --panel-3: #0b1017;
    --border: #2b3748;
    --text: #e6edf5;
    --muted: #93a4b8;
    --roll: #38bdf8;
    --pitch: #fbbf24;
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
  }
  .pill.arm-armed {
    background: rgba(104, 184, 46, 0.18);
    border-color: #68b82e;
    color: #86efac;
  }
  .pill.arm-disarmed {
    background: rgba(56, 189, 248, 0.12);
    border-color: #38bdf8;
    color: #7dd3fc;
  }
  .pill.arm-warn {
    background: rgba(251, 191, 36, 0.16);
    border-color: #fbbf24;
    color: #fde68a;
  }
  .pill.arm-err {
    background: rgba(248, 113, 113, 0.18);
    border-color: #f87171;
    color: #fca5a5;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--warn);
  }
  .tab-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 14px;
  }
  .tabs {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .tab-btn {
    border: 1px solid var(--border);
    border-radius: 7px;
    padding: 6px 13px;
    font-size: 12.5px;
    font-weight: 700;
    cursor: pointer;
    color: var(--muted);
    background: var(--panel-2);
    transition: all 0.15s ease;
  }
  .tab-btn:hover { color: var(--text); border-color: #475b75; }
  .tab-btn.active {
    background: #274a1c;
    border-color: #68b82e;
    color: #ecfccb;
  }
  .tab-meta {
    font-family: Consolas, monospace;
    font-size: 12px;
    color: var(--muted);
  }
  .section { display: flex; flex-direction: column; gap: 12px; }
  .hidden { display: none !important; }

  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 12px;
    font-weight: 700;
    color: var(--muted);
    letter-spacing: 0.04em;
  }
  .card-head strong { color: #e2e8f0; }

  button {
    border: 1px solid #3c4d63;
    border-radius: 7px;
    padding: 6px 12px;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    color: #f8fafc;
    background: #263242;
    transition: background 0.15s ease, transform 0.05s ease;
  }
  button:hover { background: #314155; }
  button:active { transform: translateY(1px); }
  button.primary {
    background: #2f6f1e;
    border-color: #4f9e36;
  }
  button.primary:hover { background: #3b8826; }
  button.small { padding: 4px 10px; font-size: 11.5px; }

  /* Flight Modes & ARM Grid */
  .fm-grid {
    display: grid;
    grid-template-columns: 1.45fr 1fr;
    gap: 12px;
  }
  @media (max-width: 960px) {
    .fm-grid { grid-template-columns: 1fr; }
  }
  .zone-bar-wrap {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .zone-bar {
    position: relative;
    height: 24px;
    border-radius: 6px;
    overflow: hidden;
    border: 1px solid var(--border);
    background: var(--panel-3);
    display: grid;
    grid-template-columns: 25fr 50fr 25fr;
  }
  .zone-seg {
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: Consolas, monospace;
    font-size: 10.5px;
    font-weight: 700;
    color: #94a3b8;
    border-right: 1px dashed rgba(255,255,255,0.2);
  }
  .zone-seg:last-child { border-right: none; }
  .zone-seg.z0 { background: rgba(56, 189, 248, 0.10); }
  .zone-seg.z1 { background: rgba(251, 191, 36, 0.10); }
  .zone-seg.z2 { background: rgba(104, 184, 46, 0.14); }
  .zone-needle {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 4px;
    margin-left: -2px;
    background: #ffffff;
    box-shadow: 0 0 8px #ffffff;
    left: 50%;
    transition: left 0.05s linear;
  }
  .mode-cards {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  @media (max-width: 720px) {
    .mode-cards { grid-template-columns: 1fr; }
  }
  .mode-card {
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 9px 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    transition: all 0.15s ease;
  }
  .mode-card.active-armed {
    background: rgba(104, 184, 46, 0.16);
    border-color: #68b82e;
    box-shadow: 0 0 0 1px rgba(104, 184, 46, 0.35);
  }
  .mode-card.active-preview {
    background: rgba(34, 211, 238, 0.10);
    border-color: #22d3ee;
    box-shadow: 0 0 0 1px rgba(34, 211, 238, 0.25);
  }
  .mode-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .mode-num {
    font-family: Consolas, monospace;
    font-size: 11px;
    font-weight: 700;
    color: var(--muted);
  }
  .mode-badge {
    font-family: Consolas, monospace;
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--panel-3);
    color: var(--muted);
    border: 1px solid var(--border);
  }
  .mode-card.active-armed .mode-badge {
    background: #68b82e;
    border-color: #84cc16;
    color: #081204;
  }
  .mode-card.active-preview .mode-badge {
    background: #0891b2;
    border-color: #22d3ee;
    color: #ecfeff;
  }
  .mode-title {
    font-weight: 700;
    font-size: 13px;
    color: #f8fafc;
  }
  .mode-desc {
    font-size: 11.5px;
    color: var(--muted);
    line-height: 1.35;
  }
  .mode-pwm-tag {
    font-family: Consolas, monospace;
    font-size: 11px;
    color: #93c5fd;
  }

  /* CH7 ARM Panel */
  .arm-status-box {
    border-radius: 8px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    background: var(--panel-2);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .arm-status-box.is-armed {
    background: rgba(104, 184, 46, 0.16);
    border-color: #68b82e;
  }
  .arm-status-box.is-disarmed {
    background: rgba(56, 189, 248, 0.10);
    border-color: #38bdf8;
  }
  .arm-status-box.is-warn {
    background: rgba(251, 191, 36, 0.14);
    border-color: #fbbf24;
  }
  .arm-status-box.is-err {
    background: rgba(248, 113, 113, 0.16);
    border-color: #f87171;
  }
  .arm-big {
    font-family: Consolas, monospace;
    font-size: 19px;
    font-weight: 800;
    letter-spacing: 0.04em;
  }
  .arm-sub {
    font-size: 11.5px;
    color: var(--muted);
  }
  .arm-bar {
    position: relative;
    height: 24px;
    background: var(--panel-3);
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
  }
  .arm-fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 0%;
    background: linear-gradient(90deg, #2563eb, #38bdf8);
    transition: width 0.05s linear;
  }
  .arm-fill.high {
    background: linear-gradient(90deg, #4f9e36, #68b82e);
  }
  .arm-thresh {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 75%;
    border-left: 2px dashed #ef4444;
    z-index: 2;
  }
  .arm-bar-lbl {
    position: relative;
    z-index: 3;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 8px;
    font-family: Consolas, monospace;
    font-size: 11.5px;
    font-weight: 700;
    text-shadow: 0 1px 2px #000;
  }
  .safety-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    font-size: 12px;
  }
  .safety-badge {
    font-family: Consolas, monospace;
    font-weight: 700;
    padding: 4px 9px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--panel-3);
  }
  .safety-badge.ok { color: #86efac; border-color: #2f6f1e; background: rgba(47, 111, 30, 0.25); }
  .safety-badge.warn { color: #fde68a; border-color: #b45309; background: rgba(180, 83, 9, 0.25); }

  /* Radio Calibration Section */
  .rc-grid {
    display: grid;
    grid-template-columns: 350px 1fr;
    gap: 12px;
    align-items: start;
  }
  @media (max-width: 980px) {
    .rc-grid { grid-template-columns: 1fr; }
  }
  .sticks-wrap {
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: center;
  }
  .sticks-row {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .stick-box {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px;
  }
  .stick-title {
    font-size: 11px;
    font-weight: 700;
    color: var(--muted);
    font-family: Consolas, monospace;
  }
  .ch-bars {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .ch-row {
    display: grid;
    grid-template-columns: 175px 1fr 118px;
    gap: 10px;
    align-items: center;
  }
  @media (max-width: 680px) {
    .ch-row { grid-template-columns: 1fr; gap: 4px; }
  }
  .ch-name {
    font-size: 12px;
    font-weight: 700;
    color: #e2e8f0;
    display: flex;
    flex-direction: column;
  }
  .ch-name small {
    font-size: 10.5px;
    font-weight: 400;
    color: var(--muted);
    font-family: Consolas, monospace;
  }
  .ch-track {
    position: relative;
    height: 20px;
    background: var(--panel-3);
    border: 1px solid var(--border);
    border-radius: 5px;
    overflow: hidden;
  }
  .ch-minmax-band {
    position: absolute;
    top: 3px;
    bottom: 3px;
    background: rgba(248, 113, 113, 0.14);
    border-left: 2px solid #ef4444;
    border-right: 2px solid #ef4444;
    z-index: 1;
  }
  .ch-fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    background: linear-gradient(90deg, #3e7d19, #68b82e);
    width: 50%;
    z-index: 0;
  }
  .ch-mid-line {
    position: absolute;
    left: 50%;
    top: 0;
    bottom: 0;
    border-left: 1px dashed rgba(255, 255, 255, 0.4);
    z-index: 2;
  }
  .ch-readout {
    font-family: Consolas, monospace;
    font-size: 11.5px;
    text-align: right;
    color: #e2e8f0;
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 3px 6px;
  }
  .note-banner {
    font-size: 11.5px;
    color: #fde68a;
    background: rgba(251, 191, 36, 0.10);
    border: 1px solid rgba(251, 191, 36, 0.35);
    border-radius: 7px;
    padding: 7px 10px;
    line-height: 1.4;
  }

  /* HUD & 3D Section */
  .controls {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
  }
  .btn-group {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .toggles {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
    font-size: 13px;
    color: var(--text);
  }
  .toggles label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    user-select: none;
  }
  .offset-readout {
    font-family: Consolas, monospace;
    font-size: 12px;
    color: var(--muted);
    padding: 4px 8px;
    border-radius: 6px;
    background: var(--panel-2);
    border: 1px solid var(--border);
  }
  .cal-flash {
    color: var(--ok);
    font-size: 12.5px;
    font-weight: 700;
    opacity: 0;
    transition: opacity 0.25s ease;
  }
  .cal-flash.show { opacity: 1; }
  .metrics-bar {
    display: grid;
    grid-template-columns: repeat(4, minmax(120px, 1fr));
    gap: 10px;
  }
  .stat-card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 14px;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
  }
  .stat-card span.lbl {
    font-size: 11.5px;
    font-weight: 700;
    color: var(--muted);
    letter-spacing: 0.06em;
  }
  .stat-card span.val {
    font-family: Consolas, monospace;
    font-size: 21px;
    font-weight: 700;
  }
  .main-grid {
    display: grid;
    grid-template-columns: 560px 1fr;
    gap: 12px;
    align-items: stretch;
  }
  .right-col {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  @media (max-width: 1040px) {
    .main-grid { grid-template-columns: 1fr; }
    .metrics-bar { grid-template-columns: repeat(2, 1fr); }
  }
  canvas {
    display: block;
    border-radius: 6px;
    background: #0a1019;
    align-self: center;
  }
</style>
<link rel="stylesheet" href="/sim/sim_styles.css" />
</head>
<body>
<div class="shell">
  <!-- TOP TOOLBAR -->
  <div class="toolbar">
    <div class="brand-row">
      <div class="title">PlainFlightController • Mission Planner GCS</div>
      <div class="subtitle">ESP32-S3 + MPU6050 + R8EF SBUS • Çift Motor V-Tail</div>
    </div>
    <div class="status-cluster">
      <button id="lanBadge" class="pill" type="button" style="color:#a7f3d0;cursor:pointer;" title="Ağdaki diğer cihazlar için simülatör adresini kopyala">LAN: yerel</button>
      <div id="armBadge" class="pill arm-disarmed">DISARMED (state: 9)</div>
      <div id="modeBadge" class="pill" style="color: #22d3ee;">MOD: PASS_THROUGH</div>
      <div id="statusPill" class="pill" style="color: #fbbf24;">
        <span id="statusDot" class="dot"></span>
        <span id="statusText">Bağlanıyor...</span>
      </div>
    </div>
  </div>

  <!-- VIEW TABS -->
  <div class="tab-bar">
    <div class="tabs">
      <button class="tab-btn active" data-tab="all">Tümü (GCS)</button>
      <button class="tab-btn" data-tab="rc">Modlar &amp; Kumanda</button>
      <button class="tab-btn" data-tab="hud">HUD &amp; 3D Model</button>
      <button class="tab-btn" data-tab="sim">3D Uçuş Simülatörü (V-Tail)</button>
    </div>
    <div id="tabMeta" class="tab-meta">CH5: 3-Mod (AUX1) • CH7: ARM/DISARM (AUX3) • FS: 0 • LC: 0</div>
  </div>

  <!-- SECTION: FLIGHT MODES (CH5) & ARM (CH7) -->
  <div id="secRc" class="section">
    <div class="fm-grid">
      <!-- CH5 Flight Modes -->
      <div class="card">
        <div class="card-head">
          <span><strong>MISSION PLANNER — UÇUŞ MODLARI (CH5 / AUX1)</strong></span>
          <span id="ch5Readout" style="font-family:Consolas,monospace;color:#7dd3fc;">1500 µs (0) • POS 0</span>
        </div>
        <div class="zone-bar-wrap">
          <div class="zone-bar">
            <div class="zone-seg z0">LOW &lt;1250 µs</div>
            <div class="zone-seg z1">MID 1250–1750 µs</div>
            <div class="zone-seg z2">HIGH &gt;1750 µs</div>
            <div id="ch5Needle" class="zone-needle"></div>
          </div>
        </div>
        <div class="mode-cards">
          <div id="modeCard0" class="mode-card">
            <div class="mode-top">
              <span class="mode-num">MOD 1 • CH5 LOW</span>
              <span id="modeBadge0" class="mode-badge">PASİF</span>
            </div>
            <div class="mode-title">PASS_THROUGH</div>
            <div class="mode-pwm-tag">&lt; 1250 µs • state: 0</div>
            <div class="mode-desc">Manuel kontrol. Kumanda sinyalleri gyro müdahalesi olmadan servolara gider.</div>
          </div>
          <div id="modeCard1" class="mode-card">
            <div class="mode-top">
              <span class="mode-num">MOD 2 • CH5 MID</span>
              <span id="modeBadge1" class="mode-badge">PASİF</span>
            </div>
            <div class="mode-title">RATE (Acro / Gyro)</div>
            <div class="mode-pwm-tag">1250–1750 µs • state: 1</div>
            <div class="mode-desc">Açısal hız sönümleme. Rüzgar etkisini bastırır, çubuk bırakılınca açıyı korur.</div>
          </div>
          <div id="modeCard2" class="mode-card">
            <div class="mode-top">
              <span class="mode-num">MOD 3 • CH5 HIGH</span>
              <span id="modeBadge2" class="mode-badge">PASİF</span>
            </div>
            <div class="mode-title">SELF_LEVELLED</div>
            <div class="mode-pwm-tag">&gt; 1750 µs • state: 2</div>
            <div class="mode-desc">Otomatik denge (Stabilize). Çubuklar bırakılınca uçağı düz uçuşa toplar.</div>
          </div>
        </div>
      </div>

      <!-- CH7 ARM / DISARM & Safety -->
      <div class="card">
        <div class="card-head">
          <span><strong>ARM / DISARM DURUMU (CH7 / AUX3)</strong></span>
          <span id="ch7Readout" style="font-family:Consolas,monospace;color:#e2e8f0;">1000 µs (-1024)</span>
        </div>
        <div id="armStatusBox" class="arm-status-box is-disarmed">
          <div>
            <div id="armBigText" class="arm-big" style="color:#7dd3fc;">DISARMED</div>
            <div id="armSubText" class="arm-sub">Motorlar kilitli • Servolar kumandayı izler</div>
          </div>
          <div id="armStateNum" style="font-family:Consolas,monospace;font-size:13px;font-weight:700;">state: 9</div>
        </div>
        <div class="arm-bar">
          <div id="ch7Fill" class="arm-fill"></div>
          <div class="arm-thresh" title="ARM Eşiği: 1750 µs (+512)"></div>
          <div class="arm-bar-lbl">
            <span>DISARM (&lt;1750 µs)</span>
            <span>ARM (&gt;1750 µs / +512)</span>
          </div>
        </div>
        <div class="safety-row">
          <span id="throttleSafetyBadge" class="safety-badge ok">Gaz En Altta ✓</span>
          <span id="linkSafetyBadge" class="safety-badge ok">SBUS Link OK ✓</span>
        </div>
        <div style="font-size:11px;color:var(--muted);line-height:1.35;">
          Güvenlik: Gaz yüksekken veya Failsafe sonrası ARM anahtarı açılırsa sistem <code>WAITING_TO_DISARM (5)</code> modunda motorları kilitlemeye devam eder.
        </div>
      </div>
    </div>

    <!-- RADIO CALIBRATION (CH1..CH8) -->
    <div class="card">
      <div class="card-head">
        <span><strong>MISSION PLANNER — RADIO CALIBRATION (T8FB + R8EF SBUS CH1..CH8)</strong></span>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span id="rcCalBadge" class="safety-badge" style="font-size:11px;padding:3px 8px;">Varsayılan SBUS</span>
          <button id="btnRcCalStart" class="small primary">Kalibrasyonu Başlat</button>
          <button id="btnRcCalSave" class="small primary hidden">Kaydet (ESP32 Flash)</button>
          <button id="btnRcCalCancel" class="small hidden">İptal</button>
          <button id="btnRcCalReset" class="small">Varsayılana Sıfırla (Default)</button>
          <button id="btnResetMinMax" class="small">Min/Max Temizle</button>
        </div>
      </div>
      <output id="rcCalNotice" role="status" aria-live="polite"></output>
      <div id="rcCalBanner" class="note-banner hidden">
        Tüm çubukları ve CH5/CH7 anahtarlarını uçtan uca hareket ettirin, ardından çubukları <strong>MERKEZE</strong> (Gaz <strong>en alta</strong>) bırakıp <strong>Kaydet (ESP32 Flash)</strong> butonuna basın (kalibrasyon sırasında ARM ve AP_WIFI kilitlidir).
        <div id="rcCalTravel"></div>
      </div>
      <div class="rc-grid">
        <div class="sticks-wrap">
          <div class="sticks-row">
            <div class="stick-box">
              <div class="stick-title">SOL ÇUBUK (Gaz CH3 / Yaw CH4)</div>
              <canvas id="stickLeftCanvas"></canvas>
            </div>
            <div class="stick-box">
              <div class="stick-title">SAĞ ÇUBUK (Pitch CH2 / Roll CH1)</div>
              <canvas id="stickRightCanvas"></canvas>
            </div>
          </div>
          <div class="note-banner">
            Not: <strong>DISARMED</strong> konumdayken gaz çubuğunu <strong>&gt;1750 µs (%75 üstü)</strong> itmek
            kartı <code>AP_WIFI</code> ayar moduna geçirir. Testte gazı düşük tutun veya gaz kontrolünü bilinçli yapın.
          </div>
        </div>
        <div id="chBarsContainer" class="ch-bars"></div>
      </div>
    </div>

    <div id="ukbRealFlightCard" class="card"></div>
  </div>

  <!-- SECTION: HUD & 3D MODEL -->
  <div id="secHud" class="section">
    <div class="controls">
      <div class="btn-group">
        <button id="btnCal" class="primary">Seviye Kalibre Et (ESP32 Flash)</button>
        <button id="btnResetCal">Varsayılana Sıfırla (Default)</button>
        <span id="offsetBox" class="offset-readout">Flash Trim: R +0.00° / P +0.00°</span>
        <span id="calFlash" class="cal-flash">Kalibre edildi!</span>
      </div>
      <div class="toggles">
        <label><input type="checkbox" id="chkInvRoll" /> Roll Ters (Flash)</label>
        <label><input type="checkbox" id="chkInvPitch" /> Pitch Ters (Flash)</label>
        <label><input type="checkbox" id="chkSwap" /> Roll ↔ Pitch Değiştir (Flash)</label>
      </div>
    </div>

    <div class="metrics-bar">
      <div class="stat-card"><span class="lbl">ROLL</span><span id="rollVal" class="val" style="color: var(--roll);">+0.00°</span></div>
      <div class="stat-card"><span class="lbl">PITCH</span><span id="pitchVal" class="val" style="color: var(--pitch);">+0.00°</span></div>
      <div class="stat-card"><span class="lbl">VERİ HIZI</span><span id="hzVal" class="val" style="color: #e2e8f0;">0.0 Hz</span></div>
      <div class="stat-card"><span class="lbl">PAKET NO</span><span id="seqVal" class="val" style="color: #94a3b8;">#0</span></div>
    </div>

    <div class="main-grid">
      <div class="card">
        <div class="card-head">
          <span>MISSION PLANNER HUD</span>
          <span id="hudModeBadge" style="color:#68b82e;">DISARMED • PASS_THROUGH</span>
        </div>
        <canvas id="hudCanvas"></canvas>
      </div>
      <div class="right-col">
        <div class="card">
          <div class="card-head">
            <span>3D MODEL YÖNELİMİ (ÇİFT MOTOR V-TAIL İHA)</span>
            <span style="color:#64748b;">PLANE_FULL_HOUSE_V_TAIL</span>
          </div>
          <canvas id="modelCanvas"></canvas>
        </div>
        <div class="card">
          <div class="card-head">
            <span>TELEMETRİ GRAFİĞİ (-90° .. +90°)</span>
            <div style="display:flex;align-items:center;gap:12px;">
              <span style="color:#38bdf8;">● Roll</span>
              <span style="color:#fbbf24;">● Pitch</span>
              <button id="btnClearChart" class="small">Temizle</button>
            </div>
          </div>
          <canvas id="chartCanvas"></canvas>
        </div>
      </div>
    </div>
  </div>
  <div id="secSim" class="section hidden"></div>
</div>

<script>
const hudCanvas = document.getElementById("hudCanvas");
const modelCanvas = document.getElementById("modelCanvas");
const chartCanvas = document.getElementById("chartCanvas");
const stickLeftCanvas = document.getElementById("stickLeftCanvas");
const stickRightCanvas = document.getElementById("stickRightCanvas");

const rollValEl = document.getElementById("rollVal");
const pitchValEl = document.getElementById("pitchVal");
const hzValEl = document.getElementById("hzVal");
const seqValEl = document.getElementById("seqVal");
const statusPillEl = document.getElementById("statusPill");
const statusDotEl = document.getElementById("statusDot");
const statusTextEl = document.getElementById("statusText");
const armBadgeEl = document.getElementById("armBadge");
const modeBadgeEl = document.getElementById("modeBadge");
const hudModeBadgeEl = document.getElementById("hudModeBadge");
const tabMetaEl = document.getElementById("tabMeta");
const offsetBoxEl = document.getElementById("offsetBox");
const calFlashEl = document.getElementById("calFlash");

const ch5ReadoutEl = document.getElementById("ch5Readout");
const ch5NeedleEl = document.getElementById("ch5Needle");
const ch7ReadoutEl = document.getElementById("ch7Readout");
const ch7FillEl = document.getElementById("ch7Fill");
const armStatusBoxEl = document.getElementById("armStatusBox");
const armBigTextEl = document.getElementById("armBigText");
const armSubTextEl = document.getElementById("armSubText");
const armStateNumEl = document.getElementById("armStateNum");
const throttleSafetyBadgeEl = document.getElementById("throttleSafetyBadge");
const linkSafetyBadgeEl = document.getElementById("linkSafetyBadge");

const chkInvRoll = document.getElementById("chkInvRoll");
const chkInvPitch = document.getElementById("chkInvPitch");
const chkSwap = document.getElementById("chkSwap");

const CHANNEL_DEFS = [
  { name: "CH1 • Roll (Aileron)", desc: "Sağ Çubuk Yatay" },
  { name: "CH2 • Pitch (Elevator)", desc: "Sağ Çubuk Dikey" },
  { name: "CH3 • Throttle (Gaz)", desc: "Sol Çubuk Dikey" },
  { name: "CH4 • Yaw (V-Tail Rudder)", desc: "Sol Çubuk Yatay" },
  { name: "CH5 • Uçuş Modu (AUX1)", desc: "3-Konumlu Anahtar" },
  { name: "CH6 • AUX2 (Out 7 Yedek)", desc: "Pass-Through P1" },
  { name: "CH7 • ARM / DISARM (AUX3)", desc: "ARM Güvenlik Anahtarı" },
  { name: "CH8 • AUX4 (Out 8 Yedek)", desc: "Pass-Through P2" },
];

const chBarsContainer = document.getElementById("chBarsContainer");
const chBarRefs = CHANNEL_DEFS.map((def, idx) => {
  const row = document.createElement("div");
  row.className = "ch-row";
  row.innerHTML = `
    <div class="ch-name"><span>${def.name}</span><small>${def.desc}</small></div>
    <div class="ch-track">
      <div class="ch-fill" id="chFill${idx}"></div>
      <div class="ch-minmax-band" id="chBand${idx}"></div>
      <div class="ch-mid-line"></div>
    </div>
    <div class="ch-readout" id="chVal${idx}">1500 µs (0)</div>
  `;
  chBarsContainer.appendChild(row);
  return {
    fill: document.getElementById(`chFill${idx}`),
    band: document.getElementById(`chBand${idx}`),
    val: document.getElementById(`chVal${idx}`),
  };
});

const MAX_SAMPLES = 150;
const rollHistory = [];
const pitchHistory = [];

const rcCalBadgeEl = document.getElementById("rcCalBadge");
const rcCalBannerEl = document.getElementById("rcCalBanner");
const btnRcCalStartEl = document.getElementById("btnRcCalStart");
const btnRcCalSaveEl = document.getElementById("btnRcCalSave");
const btnRcCalCancelEl = document.getElementById("btnRcCalCancel");
const btnRcCalResetEl = document.getElementById("btnRcCalReset");

let latestState = {
  raw_roll: 0, raw_pitch: 0, roll: 0, pitch: 0,
  roll_offset: 0, pitch_offset: 0, imu_swap_xy: false, imu_inv_roll: false, imu_inv_pitch: false,
  hz: 0, connected: false, port: "COM7", seq: 0,
  has_rc: false, state: 9, state_name: "DISARMED", armed: false,
  mode_pos: 0, mode_name: "PASS_THROUGH", failsafe: false, lost_comms: false, throttle_high: false,
  rc_cal_active: false, rc_cal_saved: false,
  ch: [0,0,0,0,0,0,0,0], pwm: [1500,1500,1500,1500,1500,1500,1500,1500],
  ch_min: [1500,1500,1500,1500,1500,1500,1500,1500], ch_max: [1500,1500,1500,1500,1500,1500,1500,1500]
};
let lastPushedSeq = -1;
let targetRoll = 0, targetPitch = 0;
let dispRoll = 0, dispPitch = 0;
let flashTimer = null;
let axesSyncLocked = false;

function setupHiDPI(canvas, w, h) {
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = w + "px";
  canvas.style.height = h + "px";
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

const hudCtx = setupHiDPI(hudCanvas, 540, 420);
const modCtx = setupHiDPI(modelCanvas, 440, 210);
const chCtx = setupHiDPI(chartCanvas, 440, 178);
const stickLCtx = setupHiDPI(stickLeftCanvas, 150, 150);
const stickRCtx = setupHiDPI(stickRightCanvas, 150, 150);

function fmtDeg(v) {
  return (v >= 0 ? "+" : "") + v.toFixed(2) + "°";
}

function pwmPct(pwm) {
  return Math.max(0, Math.min(100, ((pwm - 1000) / 1000) * 100));
}

function getTransformedAngles(r, p) {
  if (latestState.has_rc) {
    return [r, p];
  }
  let outR = chkSwap.checked ? p : r;
  let outP = chkSwap.checked ? r : p;
  if (chkInvRoll.checked) outR = -outR;
  if (chkInvPitch.checked) outP = -outP;
  return [outR, outP];
}

function drawStickBox(ctx, normX, normY, labelX, labelY) {
  const w = 150, h = 150, pad = 16;
  const cx = w / 2, cy = h / 2;
  const box = w - pad * 2;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "#0b1017";
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 1.2;
  ctx.fillRect(pad, pad, box, box);
  ctx.strokeRect(pad, pad, box, box);

  ctx.strokeStyle = "#1e293b";
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(cx, pad);
  ctx.lineTo(cx, h - pad);
  ctx.moveTo(pad, cy);
  ctx.lineTo(w - pad, cy);
  ctx.stroke();
  ctx.setLineDash([]);

  const nx = Math.max(-1, Math.min(1, normX / 1024));
  const ny = Math.max(-1, Math.min(1, normY / 1024));
  const dotX = cx + nx * (box / 2);
  const dotY = cy - ny * (box / 2);

  ctx.strokeStyle = "rgba(104, 184, 46, 0.45)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(dotX, dotY);
  ctx.stroke();

  ctx.fillStyle = "#68b82e";
  ctx.strokeStyle = "#ecfccb";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(dotX, dotY, 6.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.font = "10px Consolas, monospace";
  ctx.fillStyle = "#94a3b8";
  ctx.textAlign = "center";
  ctx.fillText(`${labelX}:${normX}  ${labelY}:${normY}`, cx, h - 4);
}

function drawMissionPlannerHUD(roll, pitch) {
  const ctx = hudCtx;
  const w = 540, h = 420;
  const cx = w / 2, cy = h / 2 + 12;
  const pxPerDeg = 3.2;

  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();

  const rad = (-roll * Math.PI) / 180;
  const pitchShift = Math.max(-190, Math.min(190, pitch * pxPerDeg));

  // Sky & Ground
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rad);

  const skyGrad = ctx.createLinearGradient(0, -320, 0, pitchShift);
  skyGrad.addColorStop(0, "#1557b8");
  skyGrad.addColorStop(0.65, "#2b7de0");
  skyGrad.addColorStop(1, "#7cc0f8");
  ctx.fillStyle = skyGrad;
  ctx.fillRect(-750, -750, 1500, 750 + pitchShift);

  const gndGrad = ctx.createLinearGradient(0, pitchShift, 0, 320);
  gndGrad.addColorStop(0, "#68982f");
  gndGrad.addColorStop(0.55, "#4c7520");
  gndGrad.addColorStop(1, "#324f14");
  ctx.fillStyle = gndGrad;
  ctx.fillRect(-750, pitchShift, 1500, 750);

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(-650, pitchShift);
  ctx.lineTo(650, pitchShift);
  ctx.stroke();

  ctx.font = "bold 11px Consolas, monospace";
  ctx.textBaseline = "middle";
  for (let deg = -40; deg <= 40; deg += 10) {
    if (deg === 0) continue;
    const ly = pitchShift - deg * pxPerDeg;
    const hw = deg % 20 === 0 ? 48 : 28;
    ctx.strokeStyle = "rgba(255,255,255,0.92)";
    ctx.lineWidth = 1.8;
    ctx.setLineDash(deg < 0 ? [6, 4] : []);
    ctx.beginPath();
    ctx.moveTo(-hw, ly);
    ctx.lineTo(-10, ly);
    ctx.moveTo(10, ly);
    ctx.lineTo(hw, ly);
    ctx.stroke();
    ctx.setLineDash([]);

    const tickDir = deg > 0 ? 5 : -5;
    ctx.beginPath();
    ctx.moveTo(-hw, ly);
    ctx.lineTo(-hw, ly + tickDir);
    ctx.moveTo(hw, ly);
    ctx.lineTo(hw, ly + tickDir);
    ctx.stroke();

    const lbl = (deg > 0 ? "+" : "") + deg;
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "right";
    ctx.fillText(lbl, -hw - 6, ly);
    ctx.textAlign = "left";
    ctx.fillText(lbl, hw + 6, ly);
  }
  ctx.restore();

  // Top Heading Ribbon
  ctx.fillStyle = "rgba(10, 16, 25, 0.72)";
  ctx.fillRect(0, 0, w, 34);
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, 34);
  ctx.lineTo(w, 34);
  ctx.stroke();

  const headingLabels = { "-90": "W", "-45": "NW", "0": "N", "45": "NE", "90": "E" };
  ctx.font = "bold 11px Consolas, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let d = -90; d <= 90; d += 15) {
    const x = cx + d * 2.4;
    if (x < 30 || x > w - 30) continue;
    const major = d % 45 === 0;
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = major ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(x, 34);
    ctx.lineTo(x, major ? 22 : 27);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = d === 0 ? "#facc15" : "#e2e8f0";
      ctx.fillText(headingLabels[String(d)], x, 13);
    }
  }
  ctx.fillStyle = "#ef4444";
  ctx.beginPath();
  ctx.moveTo(cx, 35);
  ctx.lineTo(cx - 5, 42);
  ctx.lineTo(cx + 5, 42);
  ctx.closePath();
  ctx.fill();

  // Semicircular bank arc
  const arcR = 136;
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(cx, cy, arcR, (-150 * Math.PI) / 180, (-30 * Math.PI) / 180);
  ctx.stroke();

  for (const deg of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const a = ((-90 + deg) * Math.PI) / 180;
    const len = deg === 0 || Math.abs(deg) === 30 || Math.abs(deg) === 60 ? 10 : 6;
    ctx.beginPath();
    ctx.moveTo(cx + (arcR - len) * Math.cos(a), cy + (arcR - len) * Math.sin(a));
    ctx.lineTo(cx + arcR * Math.cos(a), cy + arcR * Math.sin(a));
    ctx.stroke();
  }

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rad);
  ctx.fillStyle = "#facc15";
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(0, -(arcR - 11));
  ctx.lineTo(-7, -(arcR - 23));
  ctx.lineTo(7, -(arcR - 23));
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Aircraft Reticle
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 5.5;
  ctx.beginPath();
  ctx.moveTo(cx - 58, cy);
  ctx.lineTo(cx - 18, cy);
  ctx.lineTo(cx, cy + 12);
  ctx.lineTo(cx + 18, cy);
  ctx.lineTo(cx + 58, cy);
  ctx.stroke();

  ctx.strokeStyle = "#ff3b1f";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx - 58, cy);
  ctx.lineTo(cx - 18, cy);
  ctx.lineTo(cx, cy + 12);
  ctx.lineTo(cx + 18, cy);
  ctx.lineTo(cx + 58, cy);
  ctx.stroke();

  ctx.fillStyle = "#ff3b1f";
  ctx.beginPath();
  ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
  ctx.fill();

  // Classic Mission Planner center state watermark (DISARMED / FAILSAFE / ARMED)
  let overlayTxt = "";
  let overlayColor = "#f87171";
  const st = Number(latestState.state);
  if (st === 10 || latestState.failsafe || latestState.lost_comms) {
    overlayTxt = "FAILSAFE";
    overlayColor = "#ef4444";
  } else if (st === 7) {
    overlayTxt = "FAULTED";
    overlayColor = "#ef4444";
  } else if (st === 5) {
    overlayTxt = "WAITING TO DISARM";
    overlayColor = "#fbbf24";
  } else if (st === 8) {
    overlayTxt = "CALIBRATING GYRO";
    overlayColor = "#fbbf24";
  } else if (st === 6) {
    overlayTxt = "AP WIFI MODE";
    overlayColor = "#38bdf8";
  } else if (!latestState.armed || st === 9) {
    overlayTxt = "DISARMED";
    overlayColor = "#ef4444";
  } else {
    overlayTxt = "ARMED";
    overlayColor = "#4ade80";
  }

  ctx.font = "bold 20px Consolas, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(0,0,0,0.75)";
  ctx.strokeText(overlayTxt, cx, h - 72);
  ctx.fillStyle = overlayColor;
  ctx.fillText(overlayTxt, cx, h - 72);

  // Side Tapes
  drawSideTape(ctx, 0, 56, 74, h - 104, pitch, "PITCH", "left", "#fbbf24");
  drawSideTape(ctx, w - 74, 56, 74, h - 104, roll, "ROLL", "right", "#38bdf8");

  // Bottom HUD telemetry badges
  ctx.fillStyle = "rgba(10, 16, 25, 0.78)";
  ctx.fillRect(10, h - 38, 210, 28);
  ctx.fillRect(w - 204, h - 38, 194, 28);
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.strokeRect(10, h - 38, 210, 28);
  ctx.strokeRect(w - 204, h - 38, 194, 28);

  const hudModeLabel = latestState.armed
    ? `ARMED • ${latestState.mode_name || "MODE"}`
    : `${latestState.state_name || "DISARMED"} (${latestState.mode_name || "MANUAL"})`;

  ctx.font = "bold 11px Consolas, monospace";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = latestState.armed ? "#86efac" : "#7dd3fc";
  ctx.fillText(hudModeLabel, 18, h - 24);

  const calActive = Math.abs(latestState.roll_offset) > 0.005 || Math.abs(latestState.pitch_offset) > 0.005;
  ctx.textAlign = "right";
  ctx.fillStyle = latestState.connected ? "#e2e8f0" : "#fca5a5";
  ctx.fillText(
    `${latestState.port} ${latestState.hz.toFixed(1)}Hz ${calActive ? "CAL" : "RAW"}`,
    w - 18,
    h - 24
  );

  ctx.restore();
}

function drawSideTape(ctx, x, y, w, h, val, label, side, accentColor) {
  const cy = y + h / 2;
  ctx.save();
  ctx.fillStyle = "rgba(10, 16, 25, 0.52)";
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);

  ctx.beginPath();
  ctx.rect(x, y + 18, w, h - 22);
  ctx.clip();

  const pxPerDeg = 2.6;
  const minTick = Math.floor((val - 55) / 10) * 10;
  const maxTick = Math.ceil((val + 55) / 10) * 10;

  ctx.font = "10.5px Consolas, monospace";
  ctx.textBaseline = "middle";
  for (let t = minTick; t <= maxTick; t += 10) {
    const ty = cy - (t - val) * pxPerDeg;
    ctx.strokeStyle = "rgba(255,255,255,0.75)";
    ctx.lineWidth = 1.3;
    if (side === "left") {
      ctx.beginPath();
      ctx.moveTo(x + w - 10, ty);
      ctx.lineTo(x + w, ty);
      ctx.stroke();
      ctx.fillStyle = "#e2e8f0";
      ctx.textAlign = "right";
      ctx.fillText(String(t), x + w - 14, ty);
    } else {
      ctx.beginPath();
      ctx.moveTo(x, ty);
      ctx.lineTo(x + 10, ty);
      ctx.stroke();
      ctx.fillStyle = "#e2e8f0";
      ctx.textAlign = "left";
      ctx.fillText(String(t), x + 14, ty);
    }
  }
  ctx.restore();

  ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
  ctx.fillRect(x, y, w, 18);
  ctx.font = "bold 10px Consolas, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = accentColor;
  ctx.fillText(label, x + w / 2, y + 9);

  ctx.fillStyle = "#0b111a";
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 1.6;
  ctx.fillRect(x + 3, cy - 12, w - 6, 24);
  ctx.strokeRect(x + 3, cy - 12, w - 6, 24);
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 12px Consolas, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(val.toFixed(1) + "°", x + w / 2, cy);
}

function draw3DModel(roll, pitch) {
  const ctx = modCtx;
  const w = 440, h = 210;
  const cx = w / 2, cy = h / 2 + 8;
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = "#182334";
  ctx.lineWidth = 1;
  for (let gx = -180; gx <= 180; gx += 45) {
    ctx.beginPath();
    ctx.moveTo(cx + gx, h - 16);
    ctx.lineTo(cx + gx * 0.45, h - 68);
    ctx.stroke();
  }
  for (let gy = 0; gy <= 3; gy++) {
    const yy = h - 16 - gy * 17;
    const half = 180 - gy * 33;
    ctx.beginPath();
    ctx.moveTo(cx - half, yy);
    ctx.lineTo(cx + half, yy);
    ctx.stroke();
  }

  const rRad = (roll * Math.PI) / 180;
  const pRad = (pitch * Math.PI) / 180;
  const camYaw = -0.58;
  const camElev = 0.36;

  function xform(pt) {
    let [x, y, z] = pt;
    const cr = Math.cos(rRad), sr = Math.sin(rRad);
    let y1 = y * cr - z * sr;
    let z1 = y * sr + z * cr;
    let x1 = x;

    const cp = Math.cos(pRad), sp = Math.sin(pRad);
    let x2 = x1 * cp - z1 * sp;
    let z2 = x1 * sp + z1 * cp;
    let y2 = y1;

    const cyaw = Math.cos(camYaw), syaw = Math.sin(camYaw);
    let x3 = x2 * cyaw - y2 * syaw;
    let y3 = x2 * syaw + y2 * cyaw;
    let z3 = z2;

    const ce = Math.cos(camElev), se = Math.sin(camElev);
    const sx3 = y3;
    const sy3 = z3 * ce - x3 * se;
    const sz3 = z3 * se + x3 * ce;

    const dist = 420;
    const scale = dist / (dist + sz3);
    return {
      x: cx + sx3 * scale * 1.45,
      y: cy + sy3 * scale * 1.45,
      z: sz3
    };
  }

  const faces = [
    // Left wing
    { pts: [[14, -4, 0], [-10, -4, 0], [-22, -78, -2], [-2, -78, -2]], fill: "#2563eb", stroke: "#93c5fd" },
    // Right wing
    { pts: [[14, 4, 0], [-2, 78, -2], [-22, 78, -2], [-10, 4, 0]], fill: "#3b82f6", stroke: "#93c5fd" },
    // Wingtip accents
    { pts: [[-2, -78, -2], [-22, -78, -2], [-25, -90, -4], [-6, -90, -4]], fill: "#ef4444", stroke: "#fca5a5" },
    { pts: [[-2, 78, -2], [-6, 90, -4], [-25, 90, -4], [-22, 78, -2]], fill: "#22c55e", stroke: "#86efac" },
    // Twin Motor Nacelles & Propellers (Left & Right)
    { pts: [[24, -34, -2], [24, -28, -2], [10, -28, -1], [10, -34, -1]], fill: "#475569", stroke: "#cbd5e1" },
    { pts: [[24, 28, -2], [24, 34, -2], [10, 34, -1], [10, 28, -1]], fill: "#475569", stroke: "#cbd5e1" },
    { pts: [[26, -31, -11], [26, -21, -2], [26, -31, 7], [26, -41, -2]], fill: "rgba(250,204,21,0.35)", stroke: "#facc15" },
    { pts: [[26, 31, -11], [26, 41, -2], [26, 31, 7], [26, 21, -2]], fill: "rgba(250,204,21,0.35)", stroke: "#facc15" },
    // Fuselage
    { pts: [[56, 0, -2], [20, -6, -6], [-56, -3, -3], [-56, 3, -3], [20, 6, -6]], fill: "#e2e8f0", stroke: "#cbd5e1" },
    { pts: [[56, 0, 2], [20, 6, 5], [-56, 3, 3], [-56, -3, 3], [20, -6, 5]], fill: "#64748b", stroke: "#94a3b8" },
    { pts: [[56, 0, -2], [20, -6, -6], [-56, -3, -3], [-56, -3, 3], [20, -6, 5], [56, 0, 2]], fill: "#94a3b8", stroke: "#cbd5e1" },
    { pts: [[56, 0, -2], [56, 0, 2], [20, 6, 5], [-56, 3, 3], [-56, 3, -3], [20, 6, -6]], fill: "#cbd5e1", stroke: "#e2e8f0" },
    // V-Tail Left Fin (angled upward + left)
    { pts: [[-38, -2, -2], [-44, -28, -24], [-58, -28, -24], [-56, -2, -2]], fill: "#f59e0b", stroke: "#fde68a" },
    // V-Tail Right Fin (angled upward + right)
    { pts: [[-38, 2, -2], [-56, 2, -2], [-58, 28, -24], [-44, 28, -24]], fill: "#fbbf24", stroke: "#fde68a" },
  ];

  const projected = faces.map((f) => {
    const tpts = f.pts.map(xform);
    const avgZ = tpts.reduce((acc, p) => acc + p.z, 0) / tpts.length;
    return { tpts, avgZ, fill: f.fill, stroke: f.stroke };
  });

  projected.sort((a, b) => b.avgZ - a.avgZ);

  for (const face of projected) {
    ctx.beginPath();
    face.tpts.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.fillStyle = face.fill;
    ctx.fill();
    ctx.strokeStyle = face.stroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  ctx.font = "bold 11px Consolas, monospace";
  ctx.textAlign = "left";
  ctx.fillStyle = "#fca5a5";
  ctx.fillText("Sol Kanat / Motor 1", 12, 18);
  ctx.fillStyle = "#86efac";
  ctx.fillText("Sağ Kanat / Motor 2", 12, 34);
  ctx.fillStyle = "#fde68a";
  ctx.fillText("V-Kuyruk (Taileron)", 12, 50);
  ctx.textAlign = "right";
  ctx.fillStyle = "#94a3b8";
  ctx.fillText(`R:${roll.toFixed(1)}° P:${pitch.toFixed(1)}°`, w - 12, 18);
}

function drawChart() {
  const ctx = chCtx;
  const w = 440, h = 178;
  const padL = 44, padR = 12, padT = 10, padB = 14;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const degToY = (deg) => {
    const clamped = Math.max(-90, Math.min(90, deg));
    return padT + ((90 - clamped) / 180) * plotH;
  };

  ctx.clearRect(0, 0, w, h);
  ctx.font = "10.5px Consolas, monospace";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";

  for (const deg of [-90, -45, 0, 45, 90]) {
    const y = degToY(deg);
    ctx.strokeStyle = deg === 0 ? "#475569" : "#1e293b";
    ctx.lineWidth = 1;
    ctx.setLineDash(deg === 0 ? [] : [4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = "#94a3b8";
    ctx.fillText((deg > 0 ? "+" : "") + deg + "°", padL - 6, y);
  }

  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 1;
  ctx.strokeRect(padL, padT, plotW, plotH);

  if (rollHistory.length >= 2) {
    const step = plotW / (MAX_SAMPLES - 1);
    const offset = MAX_SAMPLES - rollHistory.length;

    const plotSeries = (arr, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const x = padL + (offset + i) * step;
        const y = degToY(arr[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };
    plotSeries(rollHistory, "#38bdf8");
    plotSeries(pitchHistory, "#fbbf24");
  }
}

function updateRcAndModesUI(d) {
  const st = Number(d.state);
  const armed = Boolean(d.armed);
  const modePos = Number(d.mode_pos || 0);
  const ch = d.ch || [0,0,0,0,0,0,0,0];
  const pwm = d.pwm || [1500,1500,1500,1500,1500,1500,1500,1500];
  const chMin = d.ch_min || pwm;
  const chMax = d.ch_max || pwm;

  // Top ARM & Mode pills
  armBadgeEl.textContent = `${d.state_name || (armed ? "ARMED" : "DISARMED")} (state: ${st})`;
  armBadgeEl.className = "pill " + (
    (st === 10 || st === 7 || d.failsafe || d.lost_comms) ? "arm-err" :
    (st === 5 || st === 8 || st === 6) ? "arm-warn" :
    armed ? "arm-armed" : "arm-disarmed"
  );

  modeBadgeEl.textContent = armed
    ? `MOD: ${d.mode_name} (AKTİF)`
    : `MOD: ${d.mode_name} (ÖNİZLEME)`;
  modeBadgeEl.style.color = armed ? "#86efac" : "#22d3ee";

  hudModeBadgeEl.textContent = `${d.state_name} • ${d.mode_name}`;
  hudModeBadgeEl.style.color = armed ? "#68b82e" : "#38bdf8";

  tabMetaEl.textContent = `CH5(MOD): ${pwm[4]}µs • CH7(ARM): ${pwm[6]}µs • FS:${d.failsafe ? 1 : 0} • LC:${d.lost_comms ? 1 : 0}`;

  // CH5 Zone Bar & 3 Mode Cards
  ch5ReadoutEl.textContent = `${pwm[4]} µs (${ch[4]}) • POS ${modePos}`;
  ch5NeedleEl.style.left = pwmPct(pwm[4]) + "%";

  for (let m = 0; m < 3; m++) {
    const card = document.getElementById(`modeCard${m}`);
    const badge = document.getElementById(`modeBadge${m}`);
    card.classList.remove("active-armed", "active-preview");
    if (m === modePos) {
      if (armed) {
        card.classList.add("active-armed");
        badge.textContent = "AKTİF (ARMED)";
      } else {
        card.classList.add("active-preview");
        badge.textContent = "SEÇİLİ (DISARMED)";
      }
    } else {
      badge.textContent = "PASİF";
    }
  }

  // CH7 ARM Box & Bar
  ch7ReadoutEl.textContent = `${pwm[6]} µs (${ch[6]})`;
  ch7FillEl.style.width = pwmPct(pwm[6]) + "%";
  ch7FillEl.classList.toggle("high", ch[6] > 512);

  armStatusBoxEl.className = "arm-status-box " + (
    (st === 10 || st === 7) ? "is-err" :
    (st === 5 || st === 8 || st === 6) ? "is-warn" :
    armed ? "is-armed" : "is-disarmed"
  );
  armBigTextEl.textContent = d.state_name || (armed ? "ARMED" : "DISARMED");
  armBigTextEl.style.color = (
    (st === 10 || st === 7) ? "#fca5a5" :
    (st === 5 || st === 8 || st === 6) ? "#fde68a" :
    armed ? "#86efac" : "#7dd3fc"
  );
  armStateNumEl.textContent = `state: ${st}`;

  if (st === 10) armSubTextEl.textContent = "Failsafe aktif! Sabit kanat kendini düzeltir (SELF_LEVELLED)";
  else if (st === 5) armSubTextEl.textContent = "Gaz yüksek veya Failsafe çıkışı! Motor kilidi için CH7'yi kapatın";
  else if (st === 6) armSubTextEl.textContent = "AP_WIFI yapılandırma modu aktif";
  else if (st === 8) armSubTextEl.textContent = "Gyro sıfır kalibrasyonu yapılıyor (kartı kıpırdatmayın)";
  else if (st === 7) armSubTextEl.textContent = "IMU okuma hatası (FAULTED)";
  else if (armed) armSubTextEl.textContent = `Aktif uçuş modu: ${d.mode_name} • Motor çıkışları açık`;
  else armSubTextEl.textContent = `Motorlar kilitli • CH5 seçimi: ${d.mode_name}`;

  if (d.throttle_high) {
    throttleSafetyBadgeEl.textContent = `Gaz Yüksek ⚠ (${pwm[2]} µs)`;
    throttleSafetyBadgeEl.className = "safety-badge warn";
  } else {
    throttleSafetyBadgeEl.textContent = `Gaz En Altta ✓ (${pwm[2]} µs)`;
    throttleSafetyBadgeEl.className = "safety-badge ok";
  }

  if (d.failsafe || d.lost_comms) {
    linkSafetyBadgeEl.textContent = d.lost_comms ? "SBUS Sinyal Kaybı ⚠" : "Alıcı Failsafe ⚠";
    linkSafetyBadgeEl.className = "safety-badge warn";
  } else {
    linkSafetyBadgeEl.textContent = "SBUS Link OK ✓";
    linkSafetyBadgeEl.className = "safety-badge ok";
  }

  const calAct = Boolean(d.rc_cal_active);
  const calSaved = Boolean(d.rc_cal_saved);
  rcCalBannerEl.classList.toggle("hidden", !calAct);
  if (calAct) {
    const missing = [0, 1, 2, 3, 4, 6].filter(i => chMax[i] - chMin[i] < 196);
    document.getElementById("rcCalTravel").textContent = missing.length
      ? "Henüz iki ucu görülmeyen kanallar: " + missing.map(i => "CH" + (i + 1)).join(", ") + ". Yetersiz hareket eden kanal için UKB varsayılan uçları kaydeder."
      : "Uçuş kanalları ve mod anahtarlarında yeterli hareket gözlendi.";
  }
  btnRcCalStartEl.classList.toggle("hidden", calAct);
  btnRcCalSaveEl.classList.toggle("hidden", !calAct);
  btnRcCalCancelEl.classList.toggle("hidden", !calAct);
  if (!d.connected || !d.has_rc) {
    rcCalBadgeEl.textContent = "Kumanda verisi bekleniyor";
    rcCalBadgeEl.className = "safety-badge warn";
  } else if (calAct) {
    rcCalBadgeEl.textContent = "KALİBRASYON AKTİF";
    rcCalBadgeEl.className = "safety-badge warn";
  } else if (calSaved) {
    rcCalBadgeEl.textContent = "Özel kanal kalibrasyonu etkin ✓";
    rcCalBadgeEl.className = "safety-badge ok";
  } else {
    rcCalBadgeEl.textContent = "Varsayılan SBUS";
    rcCalBadgeEl.className = "safety-badge";
  }

  // CH1..CH8 Bars & Red Min/Max Band
  for (let i = 0; i < 8; i++) {
    const p = pwmPct(pwm[i]);
    const pMin = pwmPct(chMin[i]);
    const pMax = pwmPct(chMax[i]);
    chBarRefs[i].fill.style.width = p + "%";
    chBarRefs[i].band.style.left = pMin + "%";
    chBarRefs[i].band.style.width = Math.max(0.5, pMax - pMin) + "%";
    chBarRefs[i].val.textContent = `${pwm[i]} µs (${ch[i]})`;
  }
}

function updateUIHeader(d, outR, outP) {
  rollValEl.textContent = fmtDeg(outR);
  pitchValEl.textContent = fmtDeg(outP);
  hzValEl.textContent = (Number(d.hz) || 0).toFixed(1) + " Hz";
  seqValEl.textContent = "#" + d.seq;
  offsetBoxEl.textContent = `Flash Trim: R ${fmtDeg(d.roll_offset || 0)} / P ${fmtDeg(d.pitch_offset || 0)}`;

  if (d.connected) {
    statusDotEl.style.background = "#4ade80";
    statusPillEl.style.color = "#4ade80";
    statusTextEl.textContent = `Bağlı • ${d.port} • ${(Number(d.hz) || 0).toFixed(1)}Hz`;
  } else {
    statusDotEl.style.background = "#f87171";
    statusPillEl.style.color = "#f87171";
    const waiting = String(d.port).startsWith("WIFI ") ? "Telemetri bekleniyor" : "Bağlantı bekleniyor";
    statusTextEl.textContent = `${waiting} • ${d.port}`;
  }

  updateRcAndModesUI(d);
  if (d.has_rc && !axesSyncLocked) {
    chkSwap.checked = Boolean(d.imu_swap_xy);
    chkInvRoll.checked = Boolean(d.imu_inv_roll);
    chkInvPitch.checked = Boolean(d.imu_inv_pitch);
  }
}

async function pollLoop() {
  try {
    const res = await fetch("/data", { cache: "no-store" });
    if (res.ok) {
      const d = await res.json();
      latestState = d;
      const [outR, outP] = getTransformedAngles(Number(d.roll) || 0, Number(d.pitch) || 0);
      targetRoll = outR;
      targetPitch = outP;

      if (d.seq !== lastPushedSeq && d.seq > 0) {
        lastPushedSeq = d.seq;
        rollHistory.push(outR);
        pitchHistory.push(outP);
        if (rollHistory.length > MAX_SAMPLES) rollHistory.shift();
        if (pitchHistory.length > MAX_SAMPLES) pitchHistory.shift();
      }
      updateUIHeader(d, outR, outP);
      window.__supernovaSim?.onTelemetry?.(d);
      window.__supernovaUkbRc?.onTelemetry?.(d);
    }
  } catch (_) {
    statusDotEl.style.background = "#f87171";
    statusPillEl.style.color = "#f87171";
    statusTextEl.textContent = "Sunucuya bağlanılamıyor";
  } finally {
    setTimeout(pollLoop, 50);
  }
}

function renderLoop() {
  dispRoll += (targetRoll - dispRoll) * 0.35;
  dispPitch += (targetPitch - dispPitch) * 0.35;
  drawMissionPlannerHUD(dispRoll, dispPitch);
  draw3DModel(dispRoll, dispPitch);
  drawChart();
  const ch = latestState.ch || [0,0,0,0,0,0,0,0];
  drawStickBox(stickLCtx, ch[3] || 0, ch[2] || 0, "Yaw", "Thr");
  drawStickBox(stickRCtx, ch[0] || 0, ch[1] || 0, "Rol", "Pit");
  requestAnimationFrame(renderLoop);
}

function flashCalMessage(msg) {
  calFlashEl.textContent = msg;
  calFlashEl.classList.add("show");
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => calFlashEl.classList.remove("show"), 2000);
}

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const tab = btn.dataset.tab;
    document.getElementById("secRc").classList.toggle("hidden", tab === "hud" || tab === "sim");
    document.getElementById("secHud").classList.toggle("hidden", tab === "rc" || tab === "sim");
    document.getElementById("secSim").classList.toggle("hidden", tab !== "sim");
    window.__supernovaSim?.onTabActive?.(tab === "sim");
  });
});

document.getElementById("btnCal").addEventListener("click", async () => {
  try {
    const res = await fetch("/calibrate", { method: "POST", cache: "no-store" });
    if (res.ok) {
      const d = await res.json();
      latestState = d;
      const [outR, outP] = getTransformedAngles(Number(d.roll) || 0, Number(d.pitch) || 0);
      targetRoll = outR;
      targetPitch = outP;
      dispRoll = outR;
      dispPitch = outP;
      updateUIHeader(d, outR, outP);
      flashCalMessage("Seviye sıfırlandı!");
    } else if (res.status === 403) {
      flashCalMessage("LAN yazma kilitli (yalnızca localhost)");
    }
  } catch (_) {}
});

document.getElementById("btnResetCal").addEventListener("click", async () => {
  try {
    const res = await fetch("/reset_cal", { method: "POST", cache: "no-store" });
    if (res.ok) {
      const d = await res.json();
      latestState = d;
      const [outR, outP] = getTransformedAngles(Number(d.roll) || 0, Number(d.pitch) || 0);
      targetRoll = outR;
      targetPitch = outP;
      dispRoll = outR;
      dispPitch = outP;
      updateUIHeader(d, outR, outP);
      flashCalMessage("IMU varsayılana sıfırlandı");
    } else if (res.status === 403) {
      flashCalMessage("LAN yazma kilitli (yalnızca localhost)");
    }
  } catch (_) {}
});

let rcActionPending = false;
async function postRcAction(url) {
  if (rcActionPending) return;
  rcActionPending = true;
  const notice = document.getElementById("rcCalNotice");
  notice.textContent = "ESP32 yanıtı bekleniyor…";
  try {
    const res = await fetch(url, { method: "POST", cache: "no-store" });
    if (res.status === 403) {
      const err = await res.json().catch(() => ({}));
      notice.textContent = err.message || "Güvenlik: LAN üzerinden UKB yazma kilitli.";
      return;
    }
    if (!res.ok) throw Error();
    const d = await res.json();
    latestState = d;
    updateRcAndModesUI(d);
    const messages = {
      confirmed: {"/rc_cal_save":"ESP32 kalibrasyonun flaşa yazıldığını onayladı.",
        "/rc_cal_start":"Ölçüm başladı.", "/rc_cal_cancel":"Ölçüm iptal edildi.",
        "/rc_cal_reset":"ESP32 fabrika kalibrasyonuna dönüşü onayladı."}[url],
      rejected:"ESP32 işlemi reddetti. Kanal hareket aralığını ve merkezleri kontrol edin.",
      inactive:"Önce kalibrasyonu başlatın.", busy:"Önceki komutun ESP32 yanıtı bekleniyor. Yanıt gelmezse seri bağlantıyı yeniden kurun.",
      offline:"Güncel kumanda verisi alınamıyor.", interlock:"ARM kapalı ve alıcı bağlantısı sağlıklı olmalı.",
      timeout:"ESP32 onayı gelmedi. Kayıt durumu belirsiz."
    };
    notice.textContent = messages[res.headers.get("X-RC-Calibration")] || "ESP32 onayı doğrulanamadı.";
  } catch { notice.textContent = "Sunucudan yanıt alınamadı."; }
  finally { rcActionPending = false; }
}

btnRcCalStartEl.addEventListener("click", () => postRcAction("/rc_cal_start"));
btnRcCalSaveEl.addEventListener("click", () => postRcAction("/rc_cal_save"));
btnRcCalCancelEl.addEventListener("click", () => postRcAction("/rc_cal_cancel"));
btnRcCalResetEl.addEventListener("click", () => postRcAction("/rc_cal_reset"));

document.getElementById("btnResetMinMax").addEventListener("click", async () => {
  try {
    const res = await fetch("/reset_rc_minmax", { method: "POST", cache: "no-store" });
    if (res.ok) {
      const d = await res.json();
      latestState = d;
      updateRcAndModesUI(d);
    }
  } catch (_) {}
});

document.getElementById("btnClearChart").addEventListener("click", () => {
  rollHistory.length = 0;
  pitchHistory.length = 0;
});

[chkInvRoll, chkInvPitch, chkSwap].forEach((el) => {
  el.addEventListener("change", async () => {
    if (latestState.has_rc) {
      axesSyncLocked = true;
      try {
        const res = await fetch("/set_axes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            swap_xy: chkSwap.checked,
            inv_roll: chkInvRoll.checked,
            inv_pitch: chkInvPitch.checked
          }),
          cache: "no-store"
        });
        if (res.ok) {
          const d = await res.json();
          latestState = d;
          const [outR, outP] = getTransformedAngles(Number(d.roll) || 0, Number(d.pitch) || 0);
          targetRoll = outR;
          targetPitch = outP;
          dispRoll = outR;
          dispPitch = outP;
          updateUIHeader(d, outR, outP);
          flashCalMessage("Eksenler ESP32 Flash'a kaydedildi!");
        } else if (res.status === 403) {
          chkSwap.checked = Boolean(latestState.imu_swap_xy);
          chkInvRoll.checked = Boolean(latestState.imu_inv_roll);
          chkInvPitch.checked = Boolean(latestState.imu_inv_pitch);
          flashCalMessage("LAN yazma kilitli (yalnızca localhost)");
        }
      } catch (_) {
      } finally {
        axesSyncLocked = false;
      }
      return;
    }
    const [outR, outP] = getTransformedAngles(Number(latestState.roll) || 0, Number(latestState.pitch) || 0);
    targetRoll = outR;
    targetPitch = outP;
    updateUIHeader(latestState, outR, outP);
  });
});

const lanBadgeEl = document.getElementById("lanBadge");
async function initLanBadge() {
  if (!lanBadgeEl) return;
  try {
    const res = await fetch("/network_info", { cache: "no-store" });
    if (!res.ok) return;
    const info = await res.json();
    const firstIp = (info.lan_ips && info.lan_ips[0]) || "localhost";
    const shareUrl = location.protocol + "/" + "/" + firstIp + ":" + info.port + "/#sim";
    if (!info.lan_enabled) {
      lanBadgeEl.textContent = "Yalnızca Yerel";
    } else if (info.lan_ips && info.lan_ips.length) {
      lanBadgeEl.textContent = "LAN: " + firstIp + ":" + info.port;
    } else {
      lanBadgeEl.textContent = "LAN Açık :" + info.port;
    }
    lanBadgeEl.dataset.shareUrl = shareUrl;
    lanBadgeEl.onclick = async () => {
      try {
        await navigator.clipboard?.writeText(shareUrl);
        const prev = lanBadgeEl.textContent;
        lanBadgeEl.textContent = "Kopyalandı ✓";
        setTimeout(() => { lanBadgeEl.textContent = prev; }, 1400);
      } catch (_) {}
    };
  } catch (_) {}
}
initLanBadge();
pollLoop();
requestAnimationFrame(renderLoop);
</script>
<script type="module" src="/sim/ukb_rc_ui.js"></script>
<script type="module" src="/sim/sim_ui.js"></script>
</body>
</html>
"""


def _norm_to_pwm(norm: int) -> int:
    return round(1500 + (norm / 1024.0) * 500)


def _snapshot_unlocked() -> dict[str, object]:
    snap = dict(state)
    snap["ch"] = list(state["ch"])
    snap["pwm"] = list(state["pwm"])
    snap["ch_min"] = list(state["ch_min"])
    snap["ch_max"] = list(state["ch_max"])
    return snap


def _drain_tx_queue() -> None:
    while True:
        try:
            tx_queue.get_nowait()
        except queue.Empty:
            break


def _parse_wifi_target(spec: str) -> tuple[str, int] | None:
    s = str(spec or "").strip()
    if not s:
        return None
    low = s.lower()
    if low == "wifi":
        return WIFI_GCS_HOST, WIFI_GCS_PORT
    if low.startswith("wifi:"):
        rest = s[5:].strip()
        if not rest:
            return WIFI_GCS_HOST, WIFI_GCS_PORT
        if ":" in rest:
            host, _, port_s = rest.rpartition(":")
            if host and port_s.isdigit() and 1 <= int(port_s) <= 65535:
                return host.strip(), int(port_s)
            return None
        return rest, WIFI_GCS_PORT
    if re.fullmatch(r"\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}", s):
        host, _, port_s = s.rpartition(":")
        if 1 <= int(port_s) <= 65535:
            return host, int(port_s)
    return None


class _TcpGcsStream:
    """Serial-compatible line stream over ESP32-S3 Wi-Fi SoftAP TCP bridge."""

    def __init__(
        self,
        host: str,
        port: int,
        connect_timeout: float = WIFI_CONNECT_TIMEOUT,
        read_timeout: float = 0.05,
    ) -> None:
        self.host = host
        self.port = port
        self.connect_timeout = connect_timeout
        self.read_timeout = read_timeout
        self._sock: socket.socket | None = None
        self._buf = bytearray()
        self._last_rx = 0.0

    def open(self) -> None:
        sock = socket.create_connection((self.host, self.port), timeout=self.connect_timeout)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        sock.settimeout(self.read_timeout)
        self._sock = sock
        self._buf.clear()
        self._last_rx = time.monotonic()

    def readline(self) -> bytes:
        if self._sock is None:
            raise OSError("Wi-Fi TCP stream not open")
        nl = self._buf.find(b"\n")
        if nl != -1:
            line = bytes(self._buf[: nl + 1])
            del self._buf[: nl + 1]
            return line
        try:
            chunk = self._sock.recv(1024)
        except (socket.timeout, TimeoutError):
            if time.monotonic() - self._last_rx > WIFI_IDLE_TIMEOUT:
                raise OSError("Wi-Fi telemetry timeout")
            return b""
        if not chunk:
            raise OSError("Wi-Fi peer closed connection")
        self._last_rx = time.monotonic()
        self._buf.extend(chunk)
        nl = self._buf.find(b"\n")
        if nl != -1:
            line = bytes(self._buf[: nl + 1])
            del self._buf[: nl + 1]
            return line
        return b""

    def write(self, data: bytes) -> None:
        if self._sock is None:
            raise OSError("Wi-Fi TCP stream not open")
        self._sock.sendall(data)

    def flush(self) -> None:
        return

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._sock.close()
            except Exception:
                pass
            self._sock = None


def _is_stm32_port(port_name: str) -> bool:
    if not port_name or str(port_name).startswith(("WIFI", "__TEST")):
        return False
    try:
        from serial.tools import list_ports

        target = str(port_name).strip().upper()
        for p in list_ports.comports():
            if str(p.device).strip().upper() == target:
                vid = getattr(p, "vid", None)
                desc = f"{getattr(p, 'description', '')} {getattr(p, 'manufacturer', '')}".lower()
                return vid == 0x0483 or "stmicroelectronics" in desc or "stm32" in desc
    except Exception:
        return False
    return False


def _transform_imu_angles(hud_roll: float, hud_pitch: float, swap_xy: bool, inv_roll: bool, inv_pitch: bool) -> tuple[float, float]:
    r = hud_pitch if swap_xy else hud_roll
    p = hud_roll if swap_xy else hud_pitch
    if inv_roll:
        r = -r
    if inv_pitch:
        p = -p
    return r, p


def _apply_local_imu_state_unlocked() -> None:
    r_raw, p_raw = _transform_imu_angles(
        float(state["raw_roll"]),
        float(state["raw_pitch"]),
        bool(local_imu_override["swap_xy"]),
        bool(local_imu_override["inv_roll"]),
        bool(local_imu_override["inv_pitch"]),
    )
    r_off = float(local_imu_override["roll_offset"])
    p_off = float(local_imu_override["pitch_offset"])
    state["roll_offset"] = round(r_off, 2)
    state["pitch_offset"] = round(p_off, 2)
    state["imu_swap_xy"] = bool(local_imu_override["swap_xy"])
    state["imu_inv_roll"] = bool(local_imu_override["inv_roll"])
    state["imu_inv_pitch"] = bool(local_imu_override["inv_pitch"])
    state["roll"] = round(r_raw - r_off, 2)
    state["pitch"] = round(p_raw - p_off, 2)


def _find_esp32_serial_port(exclude: str = "") -> str | None:
    try:
        from serial.tools import list_ports

        ex = exclude.strip().upper()
        for p in list_ports.comports():
            if getattr(p, "vid", None) in (0x303A, 0x0483) and p.device.upper() != ex:
                return str(p.device)
    except Exception:
        return None
    return None


def _open_gcs_stream() -> tuple[object, str]:
    wifi_target = _parse_wifi_target(PORT)
    if wifi_target is not None:
        stream = _TcpGcsStream(*wifi_target)
        stream.open()
        return stream, f"WIFI {wifi_target[0]}:{wifi_target[1]}"

    try:
        s = serial.Serial(baudrate=BAUD, timeout=0.05, write_timeout=0.3)
        s.port = PORT
        s.rts = False
        s.dtr = True
        s.open()
        return s, PORT
    except Exception as serial_err:
        if str(PORT).startswith("__TEST"):
            raise serial_err
        alt_port = _find_esp32_serial_port(exclude=str(PORT))
        if alt_port:
            try:
                s2 = serial.Serial(baudrate=BAUD, timeout=0.05, write_timeout=0.3)
                s2.port = alt_port
                s2.rts = False
                s2.dtr = True
                s2.open()
                return s2, alt_port
            except Exception:
                pass
        try:
            stream = _TcpGcsStream(WIFI_GCS_HOST, WIFI_GCS_PORT)
            stream.open()
            return stream, f"WIFI {WIFI_GCS_HOST}:{WIFI_GCS_PORT}"
        except Exception:
            raise serial_err


def serial_reader_loop() -> None:
    global minmax_initialized
    rx_times: deque[float] = deque(maxlen=40)
    while True:
        ser = None
        try:
            ser, active_port = _open_gcs_stream()
            rc_expires_at = None
            rx_times.clear()
            _drain_tx_queue()
            with state_lock:
                # An AP can accept TCP even while the UART is silent.
                # Only a parsed frame below confirms Wi-Fi telemetry.
                state["connected"] = not isinstance(ser, _TcpGcsStream)
                state["hz"] = 0.0
                state["has_rc"] = False
                state["port"] = active_port
                local_imu_override["active"] = _is_stm32_port(active_port)

            while True:
                outgoing = None
                with rc_command_cv:
                    if rc_command and not rc_command["sent"] and rc_command["result"] is None:
                        if not state["has_rc"] or (rc_expires_at is not None and time.monotonic() >= rc_expires_at):
                            rc_command["result"] = "offline"
                            rc_command_cv.notify_all()
                        elif rc_command["name"] != "RC_CAL_CANCEL" and (state["armed"] or state["failsafe"] or state["lost_comms"]):
                            rc_command["result"] = "interlock"
                            rc_command_cv.notify_all()
                        else:
                            rc_command["sent"] = True
                            outgoing = rc_command["name"]
                if outgoing:
                    try:
                        ser.write((outgoing + "\n").encode("ascii"))
                        if hasattr(ser, "flush"):
                            ser.flush()
                    except serial.SerialTimeoutException:
                        with rc_command_cv:
                            if rc_command and rc_command["name"] == outgoing:
                                rc_command["result"] = "offline"
                                rc_command_cv.notify_all()
                while True:
                    try:
                        cmd = tx_queue.get_nowait()
                    except queue.Empty:
                        break
                    try:
                        ser.write(cmd)
                        if hasattr(ser, "flush"):
                            ser.flush()
                    except serial.SerialTimeoutException:
                        txt = cmd.decode("ascii", errors="ignore").strip()
                        with state_lock:
                            if txt.startswith("SET_AXES "):
                                parts = txt.split()
                                if len(parts) == 4:
                                    local_imu_override["active"] = True
                                    local_imu_override["swap_xy"] = bool(int(parts[1]))
                                    local_imu_override["inv_roll"] = bool(int(parts[2]))
                                    local_imu_override["inv_pitch"] = bool(int(parts[3]))
                            elif txt == "CAL_LEVEL":
                                local_imu_override["active"] = True
                                if raw_roll_buf:
                                    local_imu_override["roll_offset"] = sum(raw_roll_buf) / len(raw_roll_buf)
                                    local_imu_override["pitch_offset"] = sum(raw_pitch_buf) / len(raw_pitch_buf)
                                else:
                                    local_imu_override["roll_offset"] = float(state["raw_roll"])
                                    local_imu_override["pitch_offset"] = float(state["raw_pitch"])
                            elif txt == "RESET_IMU_ALL":
                                local_imu_override["active"] = False
                                local_imu_override["roll_offset"] = 0.0
                                local_imu_override["pitch_offset"] = 0.0
                                local_imu_override["swap_xy"] = False
                                local_imu_override["inv_roll"] = False
                                local_imu_override["inv_pitch"] = False

                raw = ser.readline()
                received_at = time.monotonic()
                if rc_expires_at is not None and received_at >= rc_expires_at:
                    with state_lock:
                        state["has_rc"] = False
                    rc_expires_at = None
                if not raw:
                    continue
                text = raw.decode("utf-8", errors="replace").strip()
                if handle_rc_ack(text):
                    continue
                gcs_match = GCS_PATTERN.search(text)
                if gcs_match:
                    rc_expires_at = received_at + 0.75
                    rx_times.append(received_at)
                    hz = 0.0
                    if len(rx_times) >= 2:
                        span = rx_times[-1] - rx_times[0]
                        if span > 0:
                            hz = (len(rx_times) - 1) / span
                    raw_r = float(gcs_match.group(1))
                    raw_p = float(gcs_match.group(2))
                    hud_roll = raw_r
                    hud_pitch = -raw_p
                    st_num = int(gcs_match.group(3))
                    armed_flag = bool(int(gcs_match.group(4)))
                    mode_pos = int(gcs_match.group(5))
                    fs_flag = bool(int(gcs_match.group(6)))
                    lc_flag = bool(int(gcs_match.group(7)))
                    th_flag = bool(int(gcs_match.group(8)))
                    ch_vals = [int(gcs_match.group(9 + i)) for i in range(8)]
                    pwm_vals = [_norm_to_pwm(v) for v in ch_vals]
                    rt_val = float(gcs_match.group(17)) if gcs_match.group(17) is not None else 0.0
                    pt_val = -float(gcs_match.group(18)) if gcs_match.group(18) is not None else 0.0
                    ax_s = bool(int(gcs_match.group(19))) if gcs_match.group(19) is not None else False
                    ax_r = bool(int(gcs_match.group(20))) if gcs_match.group(20) is not None else False
                    ax_p = bool(int(gcs_match.group(21))) if gcs_match.group(21) is not None else False
                    rc_act = bool(int(gcs_match.group(22))) if gcs_match.group(22) is not None else False
                    rc_svd = bool(int(gcs_match.group(23))) if gcs_match.group(23) is not None else False

                    with state_lock:
                        raw_roll_buf.append(hud_roll)
                        raw_pitch_buf.append(hud_pitch)
                        state["raw_roll"] = round(hud_roll, 2)
                        state["raw_pitch"] = round(hud_pitch, 2)
                        if local_imu_override["active"]:
                            _apply_local_imu_state_unlocked()
                        else:
                            state["roll"] = round(hud_roll, 2)
                            state["pitch"] = round(hud_pitch, 2)
                            state["roll_offset"] = round(rt_val, 2)
                            state["pitch_offset"] = round(pt_val, 2)
                            if gcs_match.group(19) is not None and time.monotonic() >= axes_hold_until:
                                state["imu_swap_xy"] = ax_s
                                state["imu_inv_roll"] = ax_r
                                state["imu_inv_pitch"] = ax_p
                        if gcs_match.group(22) is not None:
                            state["rc_cal_active"] = rc_act
                            state["rc_cal_saved"] = rc_svd
                        state["hz"] = round(hz, 1)
                        state["connected"] = True
                        state["has_rc"] = True
                        state["state"] = st_num
                        state["state_name"] = FLIGHT_STATES.get(st_num, f"STATE_{st_num}")
                        state["armed"] = armed_flag
                        state["mode_pos"] = mode_pos
                        state["mode_name"] = MODE_NAMES.get(mode_pos, f"MODE_{mode_pos}")
                        state["failsafe"] = fs_flag
                        state["lost_comms"] = lc_flag
                        state["throttle_high"] = th_flag
                        state["ch"] = ch_vals
                        state["pwm"] = pwm_vals
                        if not minmax_initialized:
                            state["ch_min"] = list(pwm_vals)
                            state["ch_max"] = list(pwm_vals)
                            minmax_initialized = True
                        else:
                            cur_min = state["ch_min"]
                            cur_max = state["ch_max"]
                            state["ch_min"] = [min(cur_min[i], pwm_vals[i]) for i in range(8)]
                            state["ch_max"] = [max(cur_max[i], pwm_vals[i]) for i in range(8)]
                        state["seq"] = int(state["seq"]) + 1
                    continue

                legacy_match = LEGACY_PATTERN.search(text)
                if legacy_match:
                    rx_times.append(received_at)
                    hz = 0.0
                    if len(rx_times) >= 2:
                        span = rx_times[-1] - rx_times[0]
                        if span > 0:
                            hz = (len(rx_times) - 1) / span
                    raw_r = float(legacy_match.group(1))
                    raw_p = float(legacy_match.group(2))
                    with state_lock:
                        raw_roll_buf.append(raw_r)
                        raw_pitch_buf.append(raw_p)
                        state["raw_roll"] = round(raw_r, 2)
                        state["raw_pitch"] = round(raw_p, 2)
                        state["roll"] = round(raw_r - float(state["roll_offset"]), 2)
                        state["pitch"] = round(raw_p - float(state["pitch_offset"]), 2)
                        state["hz"] = round(hz, 1)
                        state["connected"] = True
                        state["seq"] = int(state["seq"]) + 1
        except Exception:
            rx_times.clear()
            _drain_tx_queue()
            with rc_command_cv:
                minmax_initialized = False
                rc_late_acks.clear()
                state["connected"] = False
                state["has_rc"] = False
                state["rc_cal_active"] = False
                state["rc_cal_saved"] = False
                if rc_command and rc_command["result"] is None:
                    rc_command["result"] = "offline"
                    rc_command_cv.notify_all()
                state["hz"] = 0.0
            time.sleep(1.0)
        finally:
            if ser is not None:
                try:
                    ser.close()
                except Exception:
                    pass


SIM_DIR = (Path(__file__).resolve().parent / "sim").resolve()
MAPS_DIR = (Path(__file__).resolve().parent / "maps").resolve()
SIM_TYPES = {".js": "application/javascript", ".mjs": "application/javascript",
             ".css": "text/css", ".html": "text/html", ".json": "application/json"}
RTE_MAP_ALLOWLIST = frozenset({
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


class ImuHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 15.0

    def log_message(self, format: str, *args: object) -> None:
        return

    def _get_header(self, name: str, default: str = "") -> str:
        headers = getattr(self, "headers", None)
        if not headers:
            return default
        if hasattr(headers, "get_all"):
            val = headers.get(name)
            return default if val is None else str(val)
        lower = name.lower()
        for k, v in headers.items():
            if str(k).lower() == lower:
                return str(v)
        return default

    @staticmethod
    def _normalize_host(netloc: str, scheme: str = "http") -> str:
        host = netloc.strip().lower()
        if scheme == "http" and host.endswith(":80"):
            return host[:-3]
        if scheme == "https" and host.endswith(":443"):
            return host[:-4]
        return host

    def _check_same_origin(self) -> bool:
        sec_fetch_site = self._get_header("Sec-Fetch-Site", "").strip().lower()
        if sec_fetch_site and sec_fetch_site not in ("same-origin", "none"):
            self.close_connection = True
            self._send_bytes(403, "application/json", b'{"error":"cross_origin_forbidden"}')
            return False
        origin = self._get_header("Origin", "").strip()
        if not origin:
            return True
        if origin.lower() == "null":
            self.close_connection = True
            self._send_bytes(403, "application/json", b'{"error":"cross_origin_forbidden"}')
            return False
        parsed = urlsplit(origin)
        host = self._get_header("Host", "").strip()
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.netloc
            or parsed.path
            or parsed.query
            or parsed.fragment
            or not host
        ):
            self.close_connection = True
            self._send_bytes(403, "application/json", b'{"error":"cross_origin_forbidden"}')
            return False
        if self._normalize_host(parsed.netloc, parsed.scheme) != self._normalize_host(host, parsed.scheme):
            self.close_connection = True
            self._send_bytes(403, "application/json", b'{"error":"cross_origin_forbidden"}')
            return False
        return True

    def _send_headers(
        self,
        code: int,
        content_type: str,
        content_length: int,
        rc_result: str | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(content_length))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if getattr(self, "close_connection", False):
            self.send_header("Connection", "close")
        if rc_result:
            self.send_header("X-RC-Calibration", rc_result)
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()

    def _send_bytes(
        self,
        code: int,
        content_type: str,
        body: bytes,
        rc_result: str | None = None,
        extra_headers: dict[str, str] | None = None,
        *,
        head_only: bool = False,
    ) -> None:
        self._send_headers(code, content_type, len(body), rc_result=rc_result, extra_headers=extra_headers)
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

    def _read_body(self) -> bytes | None:
        headers = getattr(self, "headers", None)
        if self._get_header("Transfer-Encoding", "").strip():
            self.close_connection = True
            self._send_bytes(501, "application/json", b'{"error":"transfer_encoding_not_supported"}')
            return None
        if headers is not None and hasattr(headers, "get_all"):
            if len(headers.get_all("Content-Length") or []) > 1:
                self.close_connection = True
                self._send_bytes(400, "application/json", b'{"error":"invalid_content_length"}')
                return None
        value = self._get_header("Content-Length", "0").strip()
        if not re.fullmatch(r"[0-9]+", value):
            self.close_connection = True
            self._send_bytes(400, "application/json", b'{"error":"invalid_content_length"}')
            return None
        digits = value.lstrip("0") or "0"
        if len(digits) > 5 or int(digits) > 65536:
            self.close_connection = True
            self._send_bytes(413, "application/json", b'{"error":"body_too_large"}')
            return None
        length = int(digits)
        if length == 0:
            return b""
        data = self.rfile.read(length)
        if len(data) < length:
            self.close_connection = True
            self._send_bytes(400, "application/json", b'{"error":"incomplete_body"}')
            return None
        return data

    def _send_serial_cmd(self, cmd: bytes) -> None:
        with state_lock:
            start_seq = int(state["seq"])
        tx_queue.put(cmd)
        deadline = time.monotonic() + 0.8
        while time.monotonic() < deadline:
            with state_lock:
                if int(state["seq"]) >= start_seq + 3:
                    break
            time.sleep(0.04)

    def _reset_visual_minmax(self) -> None:
        with state_lock:
            cur_pwm = list(state["pwm"])
            state["ch_min"] = list(cur_pwm)
            state["ch_max"] = list(cur_pwm)

    def _is_local_client(self) -> bool:
        ip = self.client_address[0] if self.client_address else ""
        return ip in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def _access_flags(self) -> dict[str, bool]:
        local = self._is_local_client()
        with state_lock:
            allowed = ALLOW_LAN_UKB
        return {"is_local_client": local, "lan_ukb_write_allowed": allowed or local, "allow_lan_ukb": allowed}

    def _require_ukb_write_access(self) -> bool:
        if self._access_flags()["lan_ukb_write_allowed"]:
            return True
        err = {
            "error": "lan_ukb_locked",
            "message": "Güvenlik: UKB donanım ve gerçek uçuş ayarları varsayılan olarak yalnızca yerel bilgisayardan değiştirilebilir.",
        }
        self._send_bytes(403, "application/json", json.dumps(err).encode("utf-8"))
        return False

    def _network_info_payload(self) -> dict[str, object]:
        srv_port = int(getattr(self.server, "server_port", HTTP_PORT))
        return {
            "host": HOST,
            "port": srv_port,
            "lan_enabled": not _is_loopback_host(HOST),
            "lan_ips": discover_lan_ipv4s(),
            "client_ip": self.client_address[0] if self.client_address else "",
            **self._access_flags(),
        }

    def _handle_read(self, *, head_only: bool = False) -> None:
        endpoint, _, query = self.path.partition("?")
        if endpoint == "/":
            self._send_bytes(200, "text/html; charset=utf-8", HTML_PAGE.encode("utf-8"), head_only=head_only)
            return

        if endpoint == "/data":
            with state_lock:
                payload = json.dumps(_snapshot_unlocked()).encode("utf-8")
            self._send_bytes(200, "application/json", payload, head_only=head_only)
            return

        if endpoint == "/network_info":
            payload = json.dumps(self._network_info_payload()).encode("utf-8")
            self._send_bytes(200, "application/json", payload, head_only=head_only)
            return

        if endpoint == "/ukb_config":
            cfg = ukb_config.load_ukb_config()
            body = {
                "config": cfg,
                "allowed_models": list(ukb_config.MODEL_TYPES),
                "allowed_modes": list(ukb_config.ALLOWED_FLIGHT_MODES),
                "allowed_channels": list(ukb_config.ALLOWED_AUX_CHANNELS),
                "allowed_optional_channels": list(ukb_config.ALLOWED_OPTIONAL_CHANNELS),
                "channel_labels": ukb_config.CHANNEL_LABELS,
                "mode_meta": ukb_config.MODE_META,
                **self._access_flags(),
            }
            self._send_bytes(200, "application/json", json.dumps(body).encode("utf-8"), head_only=head_only)
            return

        if endpoint == "/ukb_config/export_hpp":
            cfg = ukb_config.load_ukb_config()
            models = parse_qs(query, keep_blank_values=True).get("model_type")
            if models is not None:
                if len(models) != 1 or models[0] not in ukb_config.MODEL_TYPES:
                    self._send_bytes(400, "text/plain; charset=utf-8", b"Invalid MODEL_TYPE", head_only=head_only)
                    return
                cfg["model_type"] = models[0]
            snippet = ukb_config.generate_config_hpp_snippet(cfg).encode("utf-8")
            self._send_bytes(
                200,
                "text/plain; charset=utf-8",
                snippet,
                extra_headers={"Content-Disposition": 'attachment; filename="SuperNova_UKB_Config_Snippet.hpp"'},
                head_only=head_only,
            )
            return

        if endpoint.startswith("/sim/"):
            name = unquote(endpoint[5:])
            if re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+", name):
                raw_sim_dir = getattr(self.server, "sim_dir", None)
                sim_dir = Path(raw_sim_dir).resolve() if raw_sim_dir is not None else SIM_DIR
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
            if name in RTE_MAP_ALLOWLIST and re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+", name):
                raw_maps_dir = getattr(self.server, "maps_dir", None)
                maps_dir = Path(raw_maps_dir).resolve() if raw_maps_dir is not None else MAPS_DIR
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

        self._send_bytes(404, "text/plain", b"Not Found", head_only=head_only)

    def do_GET(self) -> None:
        self._handle_read(head_only=False)

    def do_HEAD(self) -> None:
        self._handle_read(head_only=True)

    def do_POST(self) -> None:
        global ALLOW_LAN_UKB
        raw_body = self._read_body()
        if raw_body is None:
            return
        if not self._check_same_origin():
            return
        endpoint = self.path.partition("?")[0]
        if endpoint == "/lan_ukb_policy":
            if not self._is_local_client():
                self._send_bytes(403, "application/json", json.dumps({"error": "localhost_only"}).encode("utf-8"))
                return
            try:
                req_data = json.loads(raw_body.decode("utf-8") or "{}")
            except (ValueError, UnicodeError):
                req_data = None
            if not isinstance(req_data, dict):
                self._send_bytes(400, "application/json", b'{"error":"expected_object"}')
                return
            with state_lock:
                ALLOW_LAN_UKB = ukb_config._coerce_bool(req_data.get("allow_lan_ukb"), False)
            payload = json.dumps(self._network_info_payload()).encode("utf-8")
            self._send_bytes(200, "application/json", payload)
            return

        if endpoint in ("/ukb_config", "/ukb_config/export_hpp"):
            preview = endpoint == "/ukb_config/export_hpp"
            if not preview and not self._require_ukb_write_access():
                return
            try:
                req_data = json.loads(raw_body.decode("utf-8") or "{}")
            except Exception:
                self._send_bytes(400, "application/json", json.dumps({"ok": False, "errors": ["Geçersiz JSON verisi."]}).encode("utf-8"))
                return
            clean, errs = ukb_config.validate_ukb_config(req_data)
            if errs:
                self._send_bytes(400, "application/json", json.dumps({"ok": False, "errors": errs}).encode("utf-8"))
                return
            if preview:
                snippet = ukb_config.generate_config_hpp_snippet(clean)
                self._send_bytes(200, "text/plain; charset=utf-8", snippet.encode("utf-8"))
                return
            saved = ukb_config.save_ukb_config(clean)
            self._send_bytes(200, "application/json", json.dumps({"ok": True, "config": saved}).encode("utf-8"))
            return

        if endpoint == "/ukb_config/reset":
            if not self._require_ukb_write_access():
                return
            saved = ukb_config.reset_ukb_config()
            self._send_bytes(200, "application/json", json.dumps({"ok": True, "config": saved}).encode("utf-8"))
            return

        if endpoint == "/set_axes":
            if not self._require_ukb_write_access():
                return
            try:
                req_data = json.loads(raw_body.decode("utf-8") or "{}")
            except (ValueError, UnicodeError):
                req_data = None
            if not isinstance(req_data, dict):
                self._send_bytes(400, "application/json", b'{"error":"expected_object"}')
                return
            swap_xy = ukb_config._coerce_bool(req_data.get("swap_xy"), False)
            inv_roll = ukb_config._coerce_bool(req_data.get("inv_roll"), False)
            inv_pitch = ukb_config._coerce_bool(req_data.get("inv_pitch"), False)
            global axes_hold_until
            with state_lock:
                has_rc = bool(state["has_rc"])
                use_local = bool(local_imu_override["active"]) or not has_rc
                axes_hold_until = time.monotonic() + 0.6
                if use_local:
                    changed = (
                        bool(local_imu_override["swap_xy"]) != swap_xy
                        or bool(local_imu_override["inv_roll"]) != inv_roll
                        or bool(local_imu_override["inv_pitch"]) != inv_pitch
                    )
                    local_imu_override["swap_xy"] = swap_xy
                    local_imu_override["inv_roll"] = inv_roll
                    local_imu_override["inv_pitch"] = inv_pitch
                    if changed and local_imu_override["active"]:
                        local_imu_override["roll_offset"] = 0.0
                        local_imu_override["pitch_offset"] = 0.0
                    _apply_local_imu_state_unlocked()
                else:
                    state["imu_swap_xy"] = swap_xy
                    state["imu_inv_roll"] = inv_roll
                    state["imu_inv_pitch"] = inv_pitch
            if not use_local:
                cmd = f"SET_AXES {int(swap_xy)} {int(inv_roll)} {int(inv_pitch)}\n".encode("ascii")
                self._send_serial_cmd(cmd)
            with state_lock:
                payload = json.dumps(_snapshot_unlocked()).encode("utf-8")
            self._send_bytes(200, "application/json", payload)
            return

        if endpoint == "/calibrate":
            if not self._require_ukb_write_access():
                return
            with state_lock:
                has_rc = bool(state["has_rc"])
                use_local = bool(local_imu_override["active"]) or not has_rc
                if use_local:
                    if raw_roll_buf:
                        avg_r = sum(raw_roll_buf) / len(raw_roll_buf)
                        avg_p = sum(raw_pitch_buf) / len(raw_pitch_buf)
                    else:
                        avg_r = float(state["raw_roll"])
                        avg_p = float(state["raw_pitch"])
                    r_off, p_off = _transform_imu_angles(
                        avg_r,
                        avg_p,
                        bool(local_imu_override["swap_xy"]),
                        bool(local_imu_override["inv_roll"]),
                        bool(local_imu_override["inv_pitch"]),
                    )
                    local_imu_override["roll_offset"] = r_off
                    local_imu_override["pitch_offset"] = p_off
                    _apply_local_imu_state_unlocked()
            if not use_local:
                self._send_serial_cmd(b"CAL_LEVEL\n")
            with state_lock:
                payload = json.dumps(_snapshot_unlocked()).encode("utf-8")
            self._send_bytes(200, "application/json", payload)
            return

        if endpoint == "/reset_cal":
            if not self._require_ukb_write_access():
                return
            with state_lock:
                has_rc = bool(state["has_rc"])
                use_local = bool(local_imu_override["active"]) or not has_rc
                if use_local:
                    local_imu_override["roll_offset"] = 0.0
                    local_imu_override["pitch_offset"] = 0.0
                    local_imu_override["swap_xy"] = False
                    local_imu_override["inv_roll"] = False
                    local_imu_override["inv_pitch"] = False
                    _apply_local_imu_state_unlocked()
            if not use_local:
                self._send_serial_cmd(b"RESET_IMU_ALL\n")
            with state_lock:
                payload = json.dumps(_snapshot_unlocked()).encode("utf-8")
            self._send_bytes(200, "application/json", payload)
            return

        if endpoint in ("/rc_cal_start", "/rc_cal_save", "/rc_cal_cancel", "/rc_cal_reset"):
            if not self._require_ukb_write_access():
                return
            action = endpoint[1:].upper()
            result = request_rc_command(action)
            if result == "confirmed" and action in ("RC_CAL_START", "RC_CAL_RESET"):
                self._reset_visual_minmax()
            with state_lock:
                payload = json.dumps(_snapshot_unlocked()).encode("utf-8")
            self._send_bytes(200, "application/json", payload, rc_result=result)
            return

        if endpoint == "/reset_rc_minmax":
            if not self._require_ukb_write_access():
                return
            self._reset_visual_minmax()
            with state_lock:
                payload = json.dumps(_snapshot_unlocked()).encode("utf-8")
            self._send_bytes(200, "application/json", payload)
            return

        self._send_bytes(404, "text/plain", b"Not Found")


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        server_address: tuple[str, int],
        handler_cls: type[BaseHTTPRequestHandler] = ImuHandler,
        *,
        sim_dir: Path | str | None = None,
        maps_dir: Path | str | None = None,
    ) -> None:
        self.sim_dir = Path(sim_dir).resolve() if sim_dir is not None else None
        self.maps_dir = Path(maps_dir).resolve() if maps_dir is not None else None
        super().__init__(server_address, handler_cls)


def main() -> None:
    global PORT, HOST, HTTP_PORT, ALLOW_LAN_UKB
    PORT, HOST, HTTP_PORT, ALLOW_LAN_UKB = parse_cli_args(sys.argv[1:])
    state["port"] = PORT
    threading.Thread(target=serial_reader_loop, daemon=True).start()
    server = ReusableThreadingHTTPServer((HOST, HTTP_PORT), ImuHandler)
    scheme = "http:" + "/" + "/"
    print(f"Mission Planner GCS & 3D Simulator running (serial={PORT}, bind={HOST}:{HTTP_PORT})", flush=True)
    print(f"  Wi-Fi AP  : SSID 'SuperNova-FC' (sifre: 12345678) -> {WIFI_GCS_HOST}:{WIFI_GCS_PORT} (USB yokken otomatik)", flush=True)
    print(f"  Local     : {scheme}127.0.0.1:{HTTP_PORT}/   (Sim: {scheme}127.0.0.1:{HTTP_PORT}/#sim)", flush=True)
    if not _is_loopback_host(HOST):
        for ip in discover_lan_ipv4s():
            print(f"  LAN (Wi-Fi): {scheme}{ip}:{HTTP_PORT}/   (Sim: {scheme}{ip}:{HTTP_PORT}/#sim)", flush=True)
        print(f"  LAN UKB Hardware Write Access: {'ALLOWED' if ALLOW_LAN_UKB else 'LOCALHOST ONLY (Safe)'}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
