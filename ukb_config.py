"""Modular PlainFlightController Real-Flight UKB Configuration & Validation.

Pure Python stdlib module managing real-flight ESP32-S3 UKB channel/switch/mode
assignments independently from simulator training controls. Mirrors exact fixed-wing
(PLANE_FULL_HOUSE_V_TAIL) constraints in plainFlightController Config.hpp & DemandProcessor.cpp.
"""

from __future__ import annotations

import json
import math
import os
import tempfile
import threading
from pathlib import Path
from typing import Any

_CONFIG_LOCK = threading.RLock()

ALLOWED_AUX_CHANNELS = ("AUX1", "AUX2", "AUX3", "AUX4")
ALLOWED_OPTIONAL_CHANNELS = ("NONE",) + ALLOWED_AUX_CHANNELS
CHANNEL_LABELS = {
    "NONE": "Devre Dışı (NONE)",
    "AUX1": "CH5 (AUX1)",
    "AUX2": "CH6 (AUX2)",
    "AUX3": "CH7 (AUX3)",
    "AUX4": "CH8 (AUX4)",
}

MODEL_TYPES = (
    "PLANE_FULL_HOUSE_V_TAIL", "PLANE_FULL_HOUSE", "PLANE_V_TAIL", "PLANE_FLYING_WING",
    "PLANE_RUDDER_ELEVATOR", "PLANE_ADVANCED_RUDDER_ELEVATOR",
)

ALLOWED_FLIGHT_MODES = (
    "PASS_THROUGH",
    "RATE",
    "SELF_LEVELLED",
    "ACRO_TRAINER",
    "PROP_HANG",
)

MODE_META = {
    "PASS_THROUGH": {
        "state_id": 0,
        "label": "PASS_THROUGH",
        "desc": "Doğrudan manuel kontrol. Gyro/açı sınırlaması olmadan komutlar miksere aktarılır.",
    },
    "RATE": {
        "state_id": 1,
        "label": "RATE (Acro / Gyro)",
        "desc": "Açısal hız (deg/s) kontrolü. Rüzgar bozucularını sönümler, bırakıldığında açıyı korur.",
    },
    "SELF_LEVELLED": {
        "state_id": 2,
        "label": "SELF_LEVELLED",
        "desc": "Otomatik ufuk düzeltme (stabilize). Çubuklar merkezdeyken kanatları ve burnu toplar.",
    },
    "ACRO_TRAINER": {
        "state_id": 3,
        "label": "ACRO_TRAINER",
        "desc": "Çubuk hareketliyken RATE, merkezdeyken yumuşak kurtarma hızıyla düzeltme sağlar.",
    },
    "PROP_HANG": {
        "state_id": 4,
        "label": "PROP_HANG",
        "desc": "Deneysel yüksek alfa / askıda tutuş stabilize modu (sabit kanat kuyruk oturuşu).",
    },
}

DEFAULT_UKB_CONFIG: dict[str, Any] = {
    "model_type": MODEL_TYPES[0],
    "mode_channel": "AUX1",
    "arm_channel": "AUX3",
    "flaps_channel": "NONE",
    "heading_hold_channel": "NONE",
    "prop_hang_channel": "NONE",
    "pass_through_out7": "AUX2",
    "pass_through_out8": "AUX4",
    "mode_low": "PASS_THROUGH",
    "mode_mid": "RATE",
    "mode_high": "SELF_LEVELLED",
    "arm_threshold_us": 1750,
    "mode_low_us": 1250,
    "mode_high_us": 1750,
    "tx_deadband_norm": 10,
    "acro_trainer_level_rate": 90.0,
    "use_flaps": False,
    "use_differential_thrust": False,
    "use_heading_hold": False,
    "use_low_volts_cut_off": False,
    "use_acro_trainer": False,
    "use_prop_hang_mode": False,
    "prop_hang_tail_sitter_mode": False,
    "extend_servo_travel_range": True,
}


def get_config_path() -> Path:
    """Return runtime config file path outside the repository working tree."""
    override = os.environ.get("SUPERNOVA_UKB_CONFIG_PATH", "").strip()
    if override:
        return Path(override)
    base = os.environ.get("LOCALAPPDATA", "").strip() or str(Path.home())
    return Path(base) / "SuperNova" / "ukb_flight_config.json"


def _coerce_bool(val: Any, default: bool) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    if isinstance(val, str):
        low = val.strip().lower()
        if low in ("true", "1", "yes", "on"):
            return True
        if low in ("false", "0", "no", "off"):
            return False
    return default


def validate_ukb_config(raw: Any) -> tuple[dict[str, Any], list[str]]:
    """Validate and normalize UKB real-flight config against PlainFlightController rules."""
    errors: list[str] = []
    if not isinstance(raw, dict):
        return dict(DEFAULT_UKB_CONFIG), ["Yapılandırma JSON nesnesi olmalıdır."]

    cfg = dict(DEFAULT_UKB_CONFIG)
    model = raw.get("model_type", MODEL_TYPES[0])
    if model in MODEL_TYPES:
        cfg["model_type"] = model
    else:
        errors.append("Geçersiz MODEL_TYPE seçimi.")

    for key in ("mode_channel", "arm_channel"):
        val = str(raw.get(key, DEFAULT_UKB_CONFIG[key])).strip().upper()
        if val not in ALLOWED_AUX_CHANNELS:
            errors.append(f"{key} için izin verilen AUX kanallarından (AUX1..AUX4) biri seçilmelidir.")
        else:
            cfg[key] = val

    for bkey in (
        "use_flaps",
        "use_differential_thrust",
        "use_heading_hold",
        "use_low_volts_cut_off",
        "use_acro_trainer",
        "use_prop_hang_mode",
        "prop_hang_tail_sitter_mode",
        "extend_servo_travel_range",
    ):
        cfg[bkey] = _coerce_bool(raw.get(bkey, DEFAULT_UKB_CONFIG[bkey]), bool(DEFAULT_UKB_CONFIG[bkey]))

    for key in (
        "flaps_channel",
        "heading_hold_channel",
        "prop_hang_channel",
        "pass_through_out7",
        "pass_through_out8",
    ):
        val = str(raw.get(key, DEFAULT_UKB_CONFIG[key])).strip().upper()
        if val not in ALLOWED_OPTIONAL_CHANNELS:
            errors.append(f"{key} için geçersiz kanal seçimi: {val}")
        else:
            cfg[key] = val

    for pos in ("mode_low", "mode_mid", "mode_high"):
        val = str(raw.get(pos, DEFAULT_UKB_CONFIG[pos])).strip().upper()
        if val not in ALLOWED_FLIGHT_MODES:
            errors.append(f"{pos} için geçersiz uçuş modu: {val}")
        else:
            cfg[pos] = val

    int_bounds = {
        "arm_threshold_us": (1550, 1900),
        "mode_low_us": (1100, 1450),
        "mode_high_us": (1550, 1900),
        "tx_deadband_norm": (0, 50),
    }
    for key, (lo, hi) in int_bounds.items():
        raw_val = raw.get(key, DEFAULT_UKB_CONFIG[key])
        if isinstance(raw_val, bool):
            errors.append(f"{key} sayısal bir değer olmalıdır.")
            continue
        try:
            fval = float(raw_val)
            if not math.isfinite(fval):
                raise ValueError("non-finite")
            v = int(round(fval))
        except (TypeError, ValueError, OverflowError):
            errors.append(f"{key} sayısal bir değer olmalıdır.")
            continue
        if v < lo or v > hi:
            errors.append(f"{key} [{lo}..{hi}] aralığında olmalıdır.")
        else:
            cfg[key] = v

    if cfg["mode_low_us"] >= cfg["mode_high_us"] - 100:
        errors.append("mode_low_us, mode_high_us değerinden en az 100 us küçük olmalıdır.")

    raw_acro = raw.get("acro_trainer_level_rate", DEFAULT_UKB_CONFIG["acro_trainer_level_rate"])
    if isinstance(raw_acro, bool):
        errors.append("acro_trainer_level_rate sayısal bir değer olmalıdır.")
        acro_rate = float(DEFAULT_UKB_CONFIG["acro_trainer_level_rate"])
    else:
        try:
            acro_rate = float(raw_acro)
            if not math.isfinite(acro_rate):
                raise ValueError("non-finite")
        except (TypeError, ValueError, OverflowError):
            errors.append("acro_trainer_level_rate sayısal bir değer olmalıdır.")
            acro_rate = float(DEFAULT_UKB_CONFIG["acro_trainer_level_rate"])
    if not 30.0 <= acro_rate <= 180.0:
        errors.append("acro_trainer_level_rate [30..180] deg/s aralığında olmalıdır.")
    else:
        cfg["acro_trainer_level_rate"] = round(acro_rate, 1)

    if any(cfg[p] == "ACRO_TRAINER" for p in ("mode_low", "mode_mid", "mode_high")):
        cfg["use_acro_trainer"] = True
    if any(cfg[p] == "PROP_HANG" for p in ("mode_low", "mode_mid", "mode_high")) and not cfg["use_prop_hang_mode"]:
        cfg["use_prop_hang_mode"] = True

    flag_to_ch = (
        ("use_flaps", "flaps_channel", "Flap"),
        ("use_heading_hold", "heading_hold_channel", "Heading Hold"),
        ("use_prop_hang_mode", "prop_hang_channel", "Prop Hang"),
    )
    for flag_key, ch_key, label in flag_to_ch:
        if cfg[flag_key]:
            if cfg[ch_key] not in ALLOWED_AUX_CHANNELS:
                errors.append(f"{label} özelliği etkinken geçerli bir AUX kanalı seçilmelidir.")
        else:
            cfg[ch_key] = "NONE"

    if cfg["mode_channel"] == cfg["arm_channel"]:
        errors.append("MODE_CHANNEL (Uçuş Modu) ve ARM_CHANNEL (ARM/DISARM) aynı kanala atanamaz.")

    active_assignments: list[tuple[str, str]] = [
        ("MODE_CHANNEL", cfg["mode_channel"]),
        ("ARM_CHANNEL", cfg["arm_channel"]),
    ]
    if cfg["use_flaps"] and cfg["flaps_channel"] != "NONE":
        active_assignments.append(("FLAPS_CHANNEL", cfg["flaps_channel"]))
    if cfg["use_heading_hold"] and cfg["heading_hold_channel"] != "NONE":
        active_assignments.append(("HEADING_HOLD_CHANNEL", cfg["heading_hold_channel"]))
    if cfg["use_prop_hang_mode"] and cfg["prop_hang_channel"] != "NONE":
        active_assignments.append(("PROP_HANG_CHANNEL", cfg["prop_hang_channel"]))
    if cfg["pass_through_out7"] != "NONE":
        active_assignments.append(("OUT7_PASS_THROUGH", cfg["pass_through_out7"]))
    if cfg["pass_through_out8"] != "NONE":
        active_assignments.append(("OUT8_PASS_THROUGH", cfg["pass_through_out8"]))

    seen: dict[str, str] = {}
    for role, ch in active_assignments:
        if ch in seen:
            errors.append(f"Kanal çakışması: {CHANNEL_LABELS.get(ch, ch)} hem {seen[ch]} hem {role} için atandı.")
        else:
            seen[ch] = role

    return cfg, errors


def load_ukb_config() -> dict[str, Any]:
    """Load persisted UKB configuration from runtime storage, or factory defaults."""
    path = get_config_path()
    with _CONFIG_LOCK:
        try:
            if path.is_file():
                raw = json.loads(path.read_text(encoding="utf-8"))
                cfg, errs = validate_ukb_config(raw)
                if not errs:
                    return cfg
        except Exception:
            pass
    return dict(DEFAULT_UKB_CONFIG)


def save_ukb_config(cfg: dict[str, Any]) -> dict[str, Any]:
    """Persist validated UKB configuration atomically outside repository."""
    clean, errs = validate_ukb_config(cfg)
    if errs:
        raise ValueError("; ".join(errs))
    path = get_config_path()
    payload = json.dumps(clean, indent=2, ensure_ascii=False)
    with _CONFIG_LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=str(path.parent),
                prefix=f".{path.name}.",
                suffix=".tmp",
                delete=False,
            ) as tmp:
                tmp_path = Path(tmp.name)
                tmp.write(payload)
                tmp.flush()
            os.replace(tmp_path, path)
            tmp_path = None
        finally:
            if tmp_path is not None:
                tmp_path.unlink(missing_ok=True)
    return clean


def reset_ukb_config() -> dict[str, Any]:
    """Restore factory Config.hpp defaults and persist cleanly."""
    return save_ukb_config(dict(DEFAULT_UKB_CONFIG))


def generate_config_hpp_snippet(cfg: dict[str, Any]) -> str:
    """Generate Config.hpp Section 5/7/9 & mode-switch summary snippet for ESP32-S3."""
    clean, _ = validate_ukb_config(cfg)
    cpp_bool = lambda v: "true" if v else "false"
    lines = [
        "// SuperNova UKB v2.0 - PlainFlightController Config.hpp Onerilen Ayarlar",
        "// Asagidaki Section 5, 7 ve 9 sabitlerini plainFlightController/PlainFlightController/Config.hpp",
        "// dosyasindaki ilgili bolumlere aktarip ESP32-S3 kartina yukleyebilirsiniz.",
        "",
        f"static constexpr ModelType MODEL_TYPE = ModelType::{clean['model_type']};",
        "",
        f"// 3-Konumlu Ucus Modu Anahtari ({CHANNEL_LABELS[clean['mode_channel']]}):",
        f"//   LOW  (< {clean['mode_low_us']} us)  : {clean['mode_low']}",
        f"//   MID  ({clean['mode_low_us']}..{clean['mode_high_us']} us) : {clean['mode_mid']}",
        f"//   HIGH (> {clean['mode_high_us']} us)  : {clean['mode_high']}",
        f"// ARM Esigi ({CHANNEL_LABELS[clean['arm_channel']]}): > {clean['arm_threshold_us']} us",
        "",
        "// SECTION 4 - PASS_THROUGH_PINS:",
        "static constexpr PassThroughStruct PASS_THROUGH_PINS[] =",
        "{",
    ]
    pt_entries = []
    if clean["pass_through_out7"] != "NONE":
        pt_entries.append(f"  {{ESP32S3.OUTPUT_7, RcChannelName::{clean['pass_through_out7']}}}")
    if clean["pass_through_out8"] != "NONE":
        pt_entries.append(f"  {{ESP32S3.OUTPUT_8, RcChannelName::{clean['pass_through_out8']}}}")
    if not pt_entries:
        lines.append("  // Bos — aktif Pass-Through cikisi yok")
    else:
        lines.append(",\n".join(pt_entries))
    lines.extend([
        "};",
        "",
        "// SECTION 5 - RC FUNCTION ASSIGNMENT:",
        f"static constexpr RcChannelName ARM_CHANNEL          = RcChannelName::{clean['arm_channel']};",
        f"static constexpr RcChannelName MODE_CHANNEL         = RcChannelName::{clean['mode_channel']};",
        f"static constexpr RcChannelName FLAPS_CHANNEL        = RcChannelName::{clean['flaps_channel']};",
        f"static constexpr RcChannelName HEADING_HOLD_CHANNEL = RcChannelName::{clean['heading_hold_channel']};",
        f"static constexpr RcChannelName PROP_HANG_CHANNEL    = RcChannelName::{clean['prop_hang_channel']};",
        "",
        "// SECTION 6 - OUTPUT CONFIGURATION:",
        f"static constexpr bool EXTEND_SERVO_TRAVEL_RANGE     = {cpp_bool(clean['extend_servo_travel_range'])};",
        "",
        "// SECTION 7 - FEATURE FLAGS:",
        f"static constexpr bool USE_FLAPS                     = {cpp_bool(clean['use_flaps'])};",
        f"static constexpr bool USE_DIFFERENTIAL_THRUST       = {cpp_bool(clean['use_differential_thrust'])};",
        f"static constexpr bool USE_HEADING_HOLD              = {cpp_bool(clean['use_heading_hold'])};",
        f"static constexpr bool USE_LOW_VOLTS_CUT_OFF         = {cpp_bool(clean['use_low_volts_cut_off'])};",
        f"static constexpr bool USE_ACRO_TRAINER              = {cpp_bool(clean['use_acro_trainer'])};",
        f"static constexpr bool USE_PROP_HANG_MODE            = {cpp_bool(clean['use_prop_hang_mode'])};",
        f"static constexpr bool PROP_HANG_TAIL_SITTER_MODE    = {cpp_bool(clean['prop_hang_tail_sitter_mode'])};",
        "",
        "// SECTION 9 - FLIGHT CHARACTERISTICS:",
        f"static constexpr float ACRO_TRAINER_LEVEL_RATE      = {clean['acro_trainer_level_rate']:.2f}f;",
        f"static constexpr uint32_t TX_DEADBAND_NORM          = {clean['tx_deadband_norm']}U;",
        "",
    ])
    return "\n".join(lines)
