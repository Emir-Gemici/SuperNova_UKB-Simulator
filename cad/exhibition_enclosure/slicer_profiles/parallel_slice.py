#!/usr/bin/env python3
"""Parallel multi-process batch slicer for Bambu Lab X1 Carbon (BL-P001) & P2S (N7).

Slices a directory (or single file) of .stl / .3mf plates concurrently using
ThreadPoolExecutor driving isolated `bambu-studio.exe` subprocesses. Each job:
  1. Merges the base exhibition machine/process/filament JSONs with any matching
     plate-specific override preset into an isolated per-job temp working dir
     (keeping repository root free of stray `result.json` files).
  2. Executes `bambu-studio.exe --load-settings ... --load-filaments ... --slice 0 --export-3mf ...`.
  3. Injects and verifies `printer_model_id` (`BL-P001` for X1C, `N7` for P2S) in
     `Metadata/slice_info.config` inside the exported `.3mf`.
  4. Strictly verifies `return_code == 0`, `outside == "false"`, valid MD5 digest
     matching `Metadata/plate_1.gcode.md5`, and clean `Metadata/slice_info.config`.
  5. Writes a structured JSON summary report.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any


DEFAULT_BAMBU_EXE = Path(r"C:\Program Files\Bambu Studio\bambu-studio.exe")
DEFAULT_PROFILES_DIR = Path(__file__).resolve().parent

PRINTER_CONFIG: dict[str, dict[str, str]] = {
    "x1c": {
        "model_id": "BL-P001",
        "model_name": "Bambu Lab X1 Carbon",
        "machine": "x1c_machine_04.json",
        "process": "x1c_process_exhibition_pla.json",
        "filament": "x1c_filament_pla.json",
    },
    "p2s": {
        "model_id": "N7",
        "model_name": "Bambu Lab P2S",
        "machine": "p2s_machine_04.json",
        "process": "p2s_process_exhibition_pla.json",
        "filament": "p2s_filament_pla.json",
    },
}

DEFAULT_PRESET_ORDER = [
    "plate_fuselage.json",
    "plate_wings_vertical.json",
    "plate_stand_ironing.json",
    "plate_structural_precision.json",
]

# Advisory level-3 PLA bed-temp > 45C vitrification notice emitted by Bambu Studio on PEI plates
ADVISORY_WARNING_CODES = {"1000C001"}


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def load_plate_presets(profiles_dir: Path) -> dict[str, dict[str, Any]]:
    presets: dict[str, dict[str, Any]] = {}
    for fname in DEFAULT_PRESET_ORDER:
        p = profiles_dir / fname
        if p.exists():
            data = load_json(p)
            presets[data.get("preset_name", p.stem)] = data
    for p in sorted(profiles_dir.glob("plate_*.json")):
        data = load_json(p)
        name = data.get("preset_name", p.stem)
        if name not in presets:
            presets[name] = data
    return presets


def resolve_preset_for_file(
    input_path: Path,
    preset_arg: str,
    plate_map: dict[str, str],
    presets: dict[str, dict[str, Any]],
) -> tuple[str, dict[str, Any] | None]:
    # 1. Explicit plate map lookup (exact name or stem)
    if input_path.name in plate_map:
        mapped = plate_map[input_path.name]
    elif input_path.stem in plate_map:
        mapped = plate_map[input_path.stem]
    else:
        mapped = preset_arg

    if mapped in ("", "none", "base"):
        return "base", None

    # 2. Explicit JSON file path
    maybe_path = Path(mapped)
    if maybe_path.exists() and maybe_path.is_file():
        data = load_json(maybe_path)
        return data.get("preset_name", maybe_path.stem), data

    # 3. Named preset
    if mapped != "auto":
        if mapped in presets:
            return mapped, presets[mapped]
        alt = mapped.removesuffix(".json")
        if alt in presets:
            return alt, presets[alt]
        raise ValueError(f"Unknown preset '{mapped}'. Available: {sorted(presets)}")

    # 4. Auto keyword matching by stem
    stem_lower = input_path.stem.lower()
    for name, data in presets.items():
        for kw in data.get("match_keywords", []):
            if kw.lower() in stem_lower:
                return name, data
    return "base", None


def inject_printer_model_id(threemf_path: Path, expected_model_id: str) -> bool:
    """Ensure `Metadata/slice_info.config` carries `printer_model_id=<expected_model_id>`.

    Rewrites the 3MF archive atomically only if injection/update is needed.
    Returns True if the archive was updated, False if already matching.
    """
    with zipfile.ZipFile(threemf_path, "r") as zin:
        if "Metadata/slice_info.config" not in zin.namelist():
            raise RuntimeError("Missing Metadata/slice_info.config in exported 3MF")
        raw_xml = zin.read("Metadata/slice_info.config").decode("utf-8")

    pattern = re.compile(r'(<metadata\s+key="printer_model_id"\s+value=")([^"]*)(")')
    match = pattern.search(raw_xml)
    if match:
        if match.group(2) == expected_model_id:
            return False
        new_xml = pattern.sub(rf"\g<1>{expected_model_id}\g<3>", raw_xml)
    else:
        # Insert after `<metadata key="index" .../>` inside each `<plate>`
        new_xml = raw_xml.replace(
            '<metadata key="index" value="1"/>',
            f'<metadata key="index" value="1"/>\n    <metadata key="printer_model_id" value="{expected_model_id}"/>',
            1,
        )

    tmp_zip = threemf_path.with_suffix(".3mf.tmp")
    with zipfile.ZipFile(threemf_path, "r") as zin, zipfile.ZipFile(
        tmp_zip, "w", compression=zipfile.ZIP_DEFLATED
    ) as zout:
        for item in zin.infolist():
            if item.filename == "Metadata/slice_info.config":
                zout.writestr(item, new_xml.encode("utf-8"))
            else:
                zout.writestr(item, zin.read(item.filename))
    os.replace(tmp_zip, threemf_path)
    return True


def verify_3mf(threemf_path: Path, expected_model_id: str) -> dict[str, Any]:
    """Validate exported 3MF integrity, printer_model_id, outside flag, MD5, and XML warnings."""
    errors: list[str] = []
    advisory_warnings: list[dict[str, str]] = []
    hard_warnings: list[dict[str, str]] = []

    if not threemf_path.exists():
        return {"ok": False, "errors": [f"Output 3MF missing: {threemf_path}"]}

    with zipfile.ZipFile(threemf_path, "r") as zf:
        names = set(zf.namelist())
        required = {
            "Metadata/slice_info.config",
            "Metadata/plate_1.gcode",
            "Metadata/plate_1.gcode.md5",
            "Metadata/project_settings.config",
        }
        missing = sorted(required - names)
        if missing:
            return {"ok": False, "errors": [f"Missing 3MF entries: {missing}"]}

        # 1. MD5 check
        gcode_bytes = zf.read("Metadata/plate_1.gcode")
        recorded_md5 = zf.read("Metadata/plate_1.gcode.md5").decode("utf-8").strip().lower()
        computed_md5 = hashlib.md5(gcode_bytes).hexdigest().lower()
        md5_valid = bool(recorded_md5) and (recorded_md5 == computed_md5)
        if not md5_valid:
            errors.append(f"MD5 mismatch: recorded={recorded_md5!r} computed={computed_md5!r}")

        # 2. Parse slice_info.config
        slice_xml = zf.read("Metadata/slice_info.config").decode("utf-8")
        try:
            root = ET.fromstring(slice_xml)
        except ET.ParseError as exc:
            return {"ok": False, "errors": [f"Invalid slice_info.config XML: {exc}"]}

        plate_el = root.find("plate")
        if plate_el is None:
            return {"ok": False, "errors": ["Missing <plate> in slice_info.config"]}

        meta = {
            m.attrib["key"]: m.attrib.get("value", "")
            for m in plate_el.findall("metadata")
            if "key" in m.attrib
        }

        outside = meta.get("outside", "")
        if outside != "false":
            errors.append(f"Expected outside='false', got {outside!r}")

        actual_model_id = meta.get("printer_model_id", "")
        if actual_model_id != expected_model_id:
            errors.append(
                f"Expected printer_model_id={expected_model_id!r}, got {actual_model_id!r}"
            )

        for w in plate_el.findall("warning"):
            w_info = {
                "msg": w.attrib.get("msg", ""),
                "level": w.attrib.get("level", ""),
                "error_code": w.attrib.get("error_code", ""),
            }
            if w_info["error_code"] in ADVISORY_WARNING_CODES or w_info["level"] == "3":
                advisory_warnings.append(w_info)
            else:
                hard_warnings.append(w_info)
                errors.append(f"Hard slicer warning: {w_info}")

        # Layer count from layer_filament_lists or gcode header
        layer_count = None
        for line in gcode_bytes[:4096].decode("utf-8", errors="ignore").splitlines():
            if line.startswith("; total layer number:"):
                try:
                    layer_count = int(line.split(":", 1)[1].strip())
                except ValueError:
                    pass
                break

        # Effective project settings snapshot for auditability
        ps = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))

        return {
            "ok": len(errors) == 0,
            "errors": errors,
            "printer_model_id": actual_model_id,
            "outside": outside,
            "md5": computed_md5,
            "md5_valid": md5_valid,
            "prediction_sec": int(float(meta.get("prediction", "0") or 0)),
            "weight_g": float(meta.get("weight", "0") or 0.0),
            "support_used": meta.get("support_used", "false") == "true",
            "layer_count": layer_count,
            "advisory_warnings": advisory_warnings,
            "hard_warnings": hard_warnings,
            "effective_settings": {
                "curr_bed_type": ps.get("curr_bed_type"),
                "layer_height": ps.get("layer_height"),
                "wall_loops": ps.get("wall_loops"),
                "wall_generator": ps.get("wall_generator"),
                "outer_wall_speed": ps.get("outer_wall_speed"),
                "outer_wall_acceleration": ps.get("outer_wall_acceleration"),
                "seam_slope_type": ps.get("seam_slope_type"),
                "brim_type": ps.get("brim_type"),
                "brim_width": ps.get("brim_width"),
                "ironing_type": ps.get("ironing_type"),
                "enable_support": ps.get("enable_support"),
                "support_on_build_plate_only": ps.get("support_on_build_plate_only"),
                "support_top_z_distance": ps.get("support_top_z_distance"),
                "additional_cooling_fan_speed": ps.get("additional_cooling_fan_speed"),
                "first_x_layer_fan_speed": ps.get("first_x_layer_fan_speed"),
                "nozzle_temperature": ps.get("nozzle_temperature"),
                "textured_plate_temp": ps.get("textured_plate_temp"),
            },
        }


def slice_one_job(
    input_path: Path,
    printer: str,
    output_dir: Path,
    profiles_dir: Path,
    bambu_exe: Path,
    preset_name: str,
    preset_data: dict[str, Any] | None,
    arrange: int | None,
    orient: int | None,
    keep_temp: bool,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    cfg = PRINTER_CONFIG[printer]
    expected_model_id = cfg["model_id"]

    printer_out_dir = output_dir / printer
    printer_out_dir.mkdir(parents=True, exist_ok=True)
    out_3mf = printer_out_dir / f"{input_path.stem}_{printer}.3mf"

    tmp_parent = output_dir / "_tmp_slice"
    tmp_parent.mkdir(parents=True, exist_ok=True)
    job_tmp = Path(tempfile.mkdtemp(prefix=f"{input_path.stem}_{printer}_", dir=str(tmp_parent)))

    try:
        machine_src = profiles_dir / cfg["machine"]
        process_dict = load_json(profiles_dir / cfg["process"])
        filament_dict = load_json(profiles_dir / cfg["filament"])

        if preset_data:
            process_dict.update(preset_data.get("process_overrides", {}))
            fil_ov = preset_data.get("filament_overrides", {})
            if isinstance(fil_ov, dict):
                if "common" in fil_ov or printer in fil_ov:
                    filament_dict.update(fil_ov.get("common", {}))
                    filament_dict.update(fil_ov.get(printer, {}))
                else:
                    filament_dict.update(fil_ov)

        resolved_process = job_tmp / "process.json"
        resolved_filament = job_tmp / "filament.json"
        resolved_process.write_text(json.dumps(process_dict, indent=2), encoding="utf-8")
        resolved_filament.write_text(json.dumps(filament_dict, indent=2), encoding="utf-8")

        cmd = [
            str(bambu_exe),
            "--load-settings",
            f"{machine_src};{resolved_process}",
            "--load-filaments",
            str(resolved_filament),
        ]
        if arrange is not None:
            cmd.extend(["--arrange", str(arrange)])
        if orient is not None:
            cmd.extend(["--orient", str(orient)])
        cmd.extend(["--slice", "0", "--export-3mf", str(out_3mf), str(input_path)])

        proc = subprocess.run(cmd, cwd=str(job_tmp), capture_output=True, text=True)

        result_json_path = job_tmp / "result.json"
        slicer_result: dict[str, Any] = {}
        if result_json_path.exists():
            try:
                slicer_result = load_json(result_json_path)
            except Exception:
                slicer_result = {}

        if proc.returncode != 0 or slicer_result.get("return_code", proc.returncode) != 0:
            return {
                "input": str(input_path),
                "printer": printer,
                "expected_model_id": expected_model_id,
                "preset": preset_name,
                "output_3mf": str(out_3mf),
                "ok": False,
                "return_code": proc.returncode,
                "slicer_error": slicer_result.get("error_string") or proc.stderr[-500:],
                "elapsed_sec": round(time.perf_counter() - t0, 2),
            }

        injected = inject_printer_model_id(out_3mf, expected_model_id)
        verification = verify_3mf(out_3mf, expected_model_id)

        bbox = None
        plates = slicer_result.get("sliced_plates") or []
        if plates and plates[0].get("objects"):
            bbox = plates[0]["objects"][0].get("bbox")

        return {
            "input": str(input_path),
            "printer": printer,
            "expected_model_id": expected_model_id,
            "model_id_injected": injected,
            "preset": preset_name,
            "output_3mf": str(out_3mf),
            "return_code": proc.returncode,
            "elapsed_sec": round(time.perf_counter() - t0, 2),
            "bbox_mm": bbox,
            **verification,
        }
    except Exception as exc:
        return {
            "input": str(input_path),
            "printer": printer,
            "expected_model_id": expected_model_id,
            "preset": preset_name,
            "output_3mf": str(out_3mf),
            "ok": False,
            "return_code": -1,
            "errors": [str(exc)],
            "elapsed_sec": round(time.perf_counter() - t0, 2),
        }
    finally:
        if not keep_temp:
            shutil.rmtree(job_tmp, ignore_errors=True)


def collect_inputs(input_path: Path, patterns: list[str]) -> list[Path]:
    if input_path.is_file():
        return [input_path]
    if not input_path.is_dir():
        raise FileNotFoundError(f"Input path does not exist: {input_path}")
    files: list[Path] = []
    seen: set[Path] = set()
    for pat in patterns:
        for p in sorted(input_path.glob(pat.strip())):
            if p.is_file() and p not in seen:
                seen.add(p)
                files.append(p)
    return files


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Parallel batch slicer for Bambu Lab X1C (BL-P001) & P2S (N7) exhibition PLA."
    )
    parser.add_argument("--input", "-i", required=True, type=Path, help="Input STL/3MF file or folder")
    parser.add_argument("--output", "-o", required=True, type=Path, help="Output directory for sliced 3MFs")
    parser.add_argument(
        "--printers",
        choices=["x1c", "p2s", "both"],
        default="both",
        help="Target printer profile(s) (default: both)",
    )
    parser.add_argument(
        "--workers",
        "-w",
        type=int,
        default=min(os.cpu_count() or 4, 6),
        help="Concurrent bambu-studio.exe workers (default: min(cpu_count, 6))",
    )
    parser.add_argument(
        "--preset",
        default="auto",
        help="Plate preset: auto | base | plate_fuselage | plate_wings_vertical | plate_stand_ironing | plate_structural_precision | <path.json>",
    )
    parser.add_argument(
        "--plate-map",
        type=Path,
        default=None,
        help="Optional JSON mapping filename or stem -> preset name",
    )
    parser.add_argument(
        "--pattern",
        default="*.stl,*.3mf",
        help="Comma-separated glob patterns when --input is a folder (default: *.stl,*.3mf)",
    )
    parser.add_argument(
        "--profiles-dir",
        type=Path,
        default=DEFAULT_PROFILES_DIR,
        help="Directory containing x1c_*.json, p2s_*.json, plate_*.json",
    )
    parser.add_argument(
        "--bambu-exe",
        type=Path,
        default=DEFAULT_BAMBU_EXE,
        help="Path to bambu-studio.exe",
    )
    parser.add_argument(
        "--summary",
        type=Path,
        default=None,
        help="Summary JSON report path (default: <output>/slice_summary.json)",
    )
    parser.add_argument("--arrange", type=int, choices=[0, 1], default=None, help="Optional --arrange flag")
    parser.add_argument("--orient", type=int, choices=[0, 1], default=None, help="Optional --orient flag")
    parser.add_argument("--keep-temp", action="store_true", help="Keep per-job temp working folders")
    args = parser.parse_args()

    if not args.bambu_exe.exists():
        print(f"ERROR: bambu-studio.exe not found at {args.bambu_exe}", file=sys.stderr)
        return 2

    inputs = collect_inputs(args.input, [p for p in args.pattern.split(",") if p.strip()])
    if not inputs:
        print(f"ERROR: No matching input files found in {args.input}", file=sys.stderr)
        return 2

    presets = load_plate_presets(args.profiles_dir)
    plate_map: dict[str, str] = load_json(args.plate_map) if args.plate_map else {}
    target_printers = ["x1c", "p2s"] if args.printers == "both" else [args.printers]

    args.output.mkdir(parents=True, exist_ok=True)
    jobs: list[tuple[Path, str, str, dict[str, Any] | None]] = []
    for fpath in inputs:
        preset_name, preset_data = resolve_preset_for_file(fpath, args.preset, plate_map, presets)
        for printer in target_printers:
            jobs.append((fpath, printer, preset_name, preset_data))

    t_wall0 = time.perf_counter()
    results: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        future_map = {
            pool.submit(
                slice_one_job,
                fpath,
                printer,
                args.output,
                args.profiles_dir,
                args.bambu_exe,
                preset_name,
                preset_data,
                args.arrange,
                args.orient,
                args.keep_temp,
            ): (fpath, printer)
            for fpath, printer, preset_name, preset_data in jobs
        }
        for fut in concurrent.futures.as_completed(future_map):
            res = fut.result()
            results.append(res)
            status = "PASS" if res.get("ok") else "FAIL"
            mins = round(res.get("prediction_sec", 0) / 60.0, 1)
            wt = res.get("weight_g", 0.0)
            print(
                f"[{status}] {Path(res['input']).name} -> {res['printer'].upper()} "
                f"({res.get('printer_model_id', res['expected_model_id'])}, preset={res['preset']}) "
                f"| time={mins}m weight={wt:.2f}g outside={res.get('outside')} md5_ok={res.get('md5_valid')} "
                f"({res.get('elapsed_sec')}s)"
            )

    # Clean empty _tmp_slice directory when not keeping temps
    tmp_parent = args.output / "_tmp_slice"
    if not args.keep_temp and tmp_parent.exists():
        shutil.rmtree(tmp_parent, ignore_errors=True)

    results.sort(key=lambda r: (r["printer"], Path(r["input"]).name))
    passed = sum(1 for r in results if r.get("ok"))
    failed = len(results) - passed

    per_printer_totals: dict[str, dict[str, Any]] = {}
    for printer in target_printers:
        pr_res = [r for r in results if r["printer"] == printer]
        total_sec = sum(r.get("prediction_sec", 0) for r in pr_res if r.get("ok"))
        total_g = round(sum(r.get("weight_g", 0.0) for r in pr_res if r.get("ok")), 2)
        per_printer_totals[printer] = {
            "model_id": PRINTER_CONFIG[printer]["model_id"],
            "jobs": len(pr_res),
            "passed": sum(1 for r in pr_res if r.get("ok")),
            "failed": sum(1 for r in pr_res if not r.get("ok")),
            "total_print_time_sec": total_sec,
            "total_print_time_hr": round(total_sec / 3600.0, 2),
            "total_filament_g": total_g,
        }

    summary = {
        "wall_elapsed_sec": round(time.perf_counter() - t_wall0, 2),
        "bambu_exe": str(args.bambu_exe),
        "profiles_dir": str(args.profiles_dir),
        "total_jobs": len(results),
        "passed": passed,
        "failed": failed,
        "per_printer": per_printer_totals,
        "jobs": results,
    }

    summary_path = args.summary or (args.output / "slice_summary.json")
    summary_path.parent.mkdir(parents=True, exist_ok=True)
    summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"\nSummary written to {summary_path} (passed={passed}/{len(results)}, wall={summary['wall_elapsed_sec']}s)")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
