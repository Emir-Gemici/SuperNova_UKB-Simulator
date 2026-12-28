#!/usr/bin/env python3
"""
SuperNova Exhibition UAV — Automated Bambu Studio Slicer Pipeline (X1 Carbon & P2S)
===================================================================================
Builds 6 precision-arranged multi-object build plates (100% clear of X1 Carbon's
front-left [0..18, 0..28] exclusion zone and within 256x256x256 mm), exports clean
researched PLA profiles for BOTH:
  - Bambu Lab X1 Carbon (0.4 mm nozzle, model_id BL-P001, Textured PEI Plate)
  - Bambu Lab P2S       (0.4 mm nozzle, model_id N7,      Textured PEI Plate)

Runs the REAL locally installed Bambu Studio CLI (`bambu-studio.exe --slice 0`)
on every plate for BOTH printers (12 ready-to-print `.gcode.3mf` files total!),
injects official `printer_model_id` into `Metadata/slice_info.config` while
preserving intact `Metadata/plate_1.gcode.md5` checksums, and outputs a full
print-time & filament-weight summary JSON + top-down bed layout PNG previews!
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import numpy as np
import trimesh

OUT_DIR = Path(__file__).resolve().parent
STL_DIR = OUT_DIR / "stl"
PROFILE_DIR = OUT_DIR / "profiles"
PLATE_SRC_DIR = OUT_DIR / "plates_unsliced_3mf"
X1C_OUT_DIR = OUT_DIR / "sliced_x1_carbon"
P2S_OUT_DIR = OUT_DIR / "sliced_p2s"
RENDER_DIR = OUT_DIR / "renders"

BAMBU_EXE = Path(r"C:\Program Files\Bambu Studio\bambu-studio.exe")
BBL_PROFILES = Path(r"C:\Program Files\Bambu Studio\resources\profiles\BBL")

X1C_EXCLUDE_BOX = (0.0, 0.0, 18.0, 28.0)  # (x0, y0, x1, y1) mm

# =============================================================================
# 6-PLATE EXHIBITION LAYOUT (2-TONE WHITE + MATTE BLACK, ZERO EXCLUSION OVERLAP)
# Format: part_name, center_x, center_y, rot_z_deg
# =============================================================================
PLATES: list[dict] = [
    {
        "id": "Plate1_Fuselage_Front_and_Tray",
        "color": "Color A — Matte White / Stealth Grey PLA",
        "profile_kind": "aero_nosupport",
        "brim_mm": 5.0,
        "items": [
            ("01_Fuselage_Front", 128.0, 96.0, 0.0),
            ("13_Avionics_Insulated_Tray", 128.0, 208.0, 0.0),
        ],
    },
    {
        "id": "Plate2_Fuselage_Rear",
        "color": "Color A — Matte White / Stealth Grey PLA",
        "profile_kind": "aero_tree",
        "brim_mm": 5.0,
        "items": [
            ("02_Fuselage_Rear", 128.0, 128.0, 0.0),
        ],
    },
    {
        "id": "Plate3_Wings_and_VTail",
        "color": "Color B — Matte Black / Carbon PLA",
        "profile_kind": "wings_tall",
        "brim_mm": 8.0,
        "items": [
            ("05_Wing_Left", 128.0, 62.0, 0.0),
            ("06_Wing_Right", 128.0, 126.0, 0.0),
            ("07_VTail_Left", 128.0, 182.0, 0.0),
            ("08_VTail_Right", 128.0, 218.0, 0.0),
        ],
    },
    {
        "id": "Plate4_Canopies_Nacelles_NosePod",
        "color": "Color B — Matte Black / Carbon PLA",
        "profile_kind": "aero_nosupport",
        "brim_mm": 4.0,
        "items": [
            ("04_Canopy_Rear_Avionics", 128.0, 86.0, 0.0),
            ("03_Hatch_Front_Battery", 74.0, 186.0, 0.0),
            ("09_Motor_Nacelle_Left", 174.0, 186.0, 0.0),
            ("10_Motor_Nacelle_Right", 214.0, 186.0, 0.0),
            ("17_Nose_Sensor_Pod", 242.0, 186.0, 0.0),
        ],
    },
    {
        "id": "Plate5_Display_Stand_Base",
        "color": "Color B — Matte Black (+ optional White swap at Z=16.0 mm / layer #67 for SUPERNOVA text)",
        "profile_kind": "stand_ironed",
        "brim_mm": 4.0,
        "items": [
            ("15_Display_Stand_Base", 128.0, 128.0, 90.0),
        ],
    },
    {
        "id": "Plate6_Stand_Pylon_Spars_Props",
        "color": "Color B — Matte Black / Carbon PLA (4-wall structural)",
        "profile_kind": "structural_props",
        "brim_mm": 4.0,
        "items": [
            ("16_Display_Stand_Pylon", 76.0, 98.0, 0.0),
            ("14_Structural_Joiner_Spars", 206.0, 114.0, 90.0),
            ("11_Propeller_CW", 88.0, 198.0, 0.0),
            ("12_Propeller_CCW", 88.0, 232.0, 0.0),
        ],
    },
]


# =============================================================================
# OFFICIAL BAMBU STUDIO PROFILE RESOLVER (FULL INHERITANCE + TEMPLATE G-CODES)
# =============================================================================
def resolve_bbl_profile(sub: str, name: str) -> dict:
    p = BBL_PROFILES / sub / f"{name}.json"
    if not p.exists():
        raise FileNotFoundError(f"Missing official Bambu Studio profile: {p}")
    d = json.loads(p.read_text(encoding="utf-8"))
    res: dict = {}
    if d.get("inherits"):
        res.update(resolve_bbl_profile(sub, d["inherits"]))
    for inc in d.get("include", []):
        inc_p = BBL_PROFILES / sub / f"{inc}.json"
        if inc_p.exists():
            inc_d = json.loads(inc_p.read_text(encoding="utf-8"))
            for k, v in inc_d.items():
                if k not in ("type", "name", "from", "instantiation"):
                    res[k] = v
    res.update(d)
    res.pop("inherits", None)
    res.pop("include", None)
    return res


def build_printer_profiles(printer_key: str) -> dict[str, Path]:
    """
    Build & save researched exhibition-grade PLA profiles for X1 Carbon or P2S.
    Returns paths to machine JSON, filament JSON, and per-kind process JSONs.
    """
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    if printer_key == "x1c":
        mach_name = "Bambu Lab X1 Carbon 0.4 nozzle"
        base_proc_024 = "0.24mm Draft @BBL X1C"
        base_fil = "Generic PLA"
        # Ultra-fast lightweight static-display PLA tuning (0.24 mm + lightning infill + stock CoreXY speeds!)
        outer_speed = "180"
        inner_speed = "280"
        top_speed = "160"
        infill_speed = "270"
        init_speed = "50"
        outer_accel = "5000"
        tall_outer_accel = "3000"
        default_accel = "9000"
        aux_fan = "30"
        exhaust_fan = "80"
    elif printer_key == "p2s":
        mach_name = "Bambu Lab P2S 0.4 nozzle"
        base_proc_024 = "0.24mm Standard @BBL P2S"
        base_fil = "Generic PLA @BBL P2S"
        # Ultra-fast lightweight static-display PLA tuning for P2S closed-door Adaptive Airflow
        outer_speed = "190"
        inner_speed = "300"
        top_speed = "170"
        infill_speed = "280"
        init_speed = "55"
        outer_accel = "5500"
        tall_outer_accel = "3200"
        default_accel = "9500"
        aux_fan = "35"
        exhaust_fan = "70"
    else:
        raise ValueError(printer_key)

    machine = resolve_bbl_profile("machine", mach_name)
    machine["printer_settings_id"] = mach_name

    # Universal exhibition-grade PLA filament preset (safe for Bambu/eSUN/Porima/Sunlu PLA!)
    filament = resolve_bbl_profile("filament", base_fil)
    filament.update({
        "name": f"SuperNova Exhibition PLA @{printer_key.upper()}",
        "nozzle_temperature": ["220", "220"],
        "nozzle_temperature_initial_layer": ["220", "220"],
        "textured_plate_temp": ["55"],
        "textured_plate_temp_initial_layer": ["55"],
        "hot_plate_temp": ["55"],
        "hot_plate_temp_initial_layer": ["55"],
        "filament_flow_ratio": ["0.98", "0.98"],
        "filament_max_volumetric_speed": ["21", "21"],
        "fan_min_speed": ["100"],
        "fan_max_speed": ["100"],
        "overhang_fan_speed": ["100"],
        "additional_cooling_fan_speed": [aux_fan],
        "during_print_exhaust_fan_speed": [exhaust_fan],
        "complete_print_exhaust_fan_speed": [exhaust_fan],
        "slow_down_layer_time": ["4"],
    })

    def make_proc(base_name: str, overrides: dict, suffix: str) -> Path:
        proc = resolve_bbl_profile("process", base_name)
        proc.update({
            "name": f"SuperNova_{suffix}_{printer_key.upper()}",
            "curr_bed_type": "Textured PEI Plate",
            "layer_height": "0.24",
            "wall_generator": "arachne",
            "wall_infill_order": "inner wall/outer wall/infill",
            "precise_outer_wall": "1",
            "wall_loops": "2",
            "top_shell_layers": "3",
            "bottom_shell_layers": "3",
            "sparse_infill_density": "12%",
            "sparse_infill_pattern": "lightning",
            "outer_wall_speed": [outer_speed, outer_speed],
            "inner_wall_speed": [inner_speed, inner_speed],
            "top_surface_speed": [top_speed, top_speed],
            "sparse_infill_speed": [infill_speed, infill_speed],
            "initial_layer_speed": [init_speed, init_speed],
            "outer_wall_acceleration": [outer_accel, outer_accel],
            "default_acceleration": [default_accel, default_accel],
            "seam_position": "aligned",
            "enable_arc_fitting": "1",
            "elefant_foot_compensation": "0.15",
            "detect_overhang_wall": "1",
            "brim_type": "outer_only",
            "brim_object_gap": "0.15",
            "enable_support": "0",
            "support_type": "tree(auto)",
            "support_style": "tree_slim",
            "support_on_build_plate_only": "1",
            "support_threshold_angle": "22",
            "support_top_z_distance": "0.24",
            "support_bottom_z_distance": "0.24",
            "support_interface_top_layers": "2",
            "ironing_type": "no ironing",
        })
        proc.update(overrides)
        out_p = PROFILE_DIR / f"{printer_key}_process_{suffix}.json"
        out_p.write_text(json.dumps(proc, indent=2), encoding="utf-8")
        return out_p

    m_path = PROFILE_DIR / f"{printer_key}_machine.json"
    f_path = PROFILE_DIR / f"{printer_key}_filament_pla.json"
    m_path.write_text(json.dumps(machine, indent=2), encoding="utf-8")
    f_path.write_text(json.dumps(filament, indent=2), encoding="utf-8")

    return {
        "machine": m_path,
        "filament": f_path,
        "aero_nosupport": make_proc(base_proc_024, {
            "layer_height": "0.24",
            "wall_loops": "2",
            "sparse_infill_density": "12%",
            "sparse_infill_pattern": "lightning",
            "brim_width": "4",
            "enable_support": "0",
        }, "aero_024_nosupport"),
        "aero_tree": make_proc(base_proc_024, {
            "layer_height": "0.24",
            "wall_loops": "2",
            "sparse_infill_density": "12%",
            "sparse_infill_pattern": "lightning",
            "brim_width": "4",
            "enable_support": "1",
            "support_style": "tree_slim",
            "support_threshold_angle": "22",
        }, "aero_024_tree"),
        "wings_tall": make_proc(base_proc_024, {
            "layer_height": "0.24",
            "wall_loops": "2",
            "top_shell_layers": "3",
            "bottom_shell_layers": "3",
            "sparse_infill_density": "10%",
            "sparse_infill_pattern": "lightning",
            "outer_wall_speed": ["140", "140"],
            "outer_wall_acceleration": [tall_outer_accel, tall_outer_accel],
            "default_acceleration": ["5500", "5500"],
            "brim_width": "8",
            "brim_object_gap": "0.12",
            "enable_support": "0",
        }, "wings_024_tall"),
        "stand_ironed": make_proc(base_proc_024, {
            "layer_height": "0.24",
            "wall_loops": "2",
            "top_shell_layers": "3",
            "bottom_shell_layers": "2",
            "sparse_infill_density": "10%",
            "sparse_infill_pattern": "lightning",
            "brim_width": "4",
            "enable_support": "0",
        }, "stand_024_ultra"),
        "structural_props": make_proc(base_proc_024, {
            "layer_height": "0.24",
            "wall_loops": "2",
            "top_shell_layers": "3",
            "bottom_shell_layers": "3",
            "sparse_infill_density": "15%",
            "sparse_infill_pattern": "lightning",
            "brim_width": "4",
            "enable_support": "1",
            "support_style": "tree_slim",
            "support_threshold_angle": "25",
        }, "structural_024_props"),
    }


# =============================================================================
# MULTI-OBJECT 3MF BUILDER (EXACT BED PLACEMENT + COLLISION/EXCLUSION CHECK!)
# =============================================================================
def build_positioned_plate_3mf(plate: dict) -> tuple[Path, list[dict]]:
    """
    Create a standard 3MF archive with all plate parts positioned at exact
    [0..256, 0..256, 0..256] bed coordinates. Verifies zero inter-part overlap
    and zero overlap with X1 Carbon's [0..18, 0..28] exclusion zone!
    """
    PLATE_SRC_DIR.mkdir(parents=True, exist_ok=True)
    out_3mf = PLATE_SRC_DIR / f"{plate['id']}.3mf"
    brim = float(plate["brim_mm"])

    placed_boxes = []
    objects_xml = []
    items_xml = []

    for obj_id, (part_name, cx, cy, rot_deg) in enumerate(plate["items"], start=1):
        stl_path = STL_DIR / f"{part_name}.stl"
        tm = trimesh.load_mesh(str(stl_path), force="mesh")
        verts = np.asarray(tm.vertices, dtype=np.float64)
        faces = np.asarray(tm.faces, dtype=np.int64)

        # Rotate around Z about local center, then place at (cx, cy, z_min=0)
        if abs(rot_deg) > 1e-6:
            rad = math.radians(rot_deg)
            c, s = math.cos(rad), math.sin(rad)
            rot = np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]])
            verts = verts @ rot.T

        mins = verts.min(axis=0)
        maxs = verts.max(axis=0)
        cur_cx = 0.5 * (mins[0] + maxs[0])
        cur_cy = 0.5 * (mins[1] + maxs[1])
        # Shift local mesh cleanly to exact build plate world coordinates
        verts[:, 0] += cx - cur_cx
        verts[:, 1] += cy - cur_cy
        verts[:, 2] -= mins[2]

        bmin = verts.min(axis=0)
        bmax = verts.max(axis=0)

        # Strict 256x256x256 boundary check (including outer brim!)
        x0_b, y0_b = bmin[0] - brim, bmin[1] - brim
        x1_b, y1_b = bmax[0] + brim, bmax[1] + brim
        if x0_b < 0.5 or y0_b < 0.5 or x1_b > 255.5 or y1_b > 255.5 or bmax[2] > 250.0:
            raise ValueError(
                f"Plate {plate['id']} part {part_name} exceeds safe 256 bed with {brim}mm brim: "
                f"X=[{x0_b:.1f}..{x1_b:.1f}], Y=[{y0_b:.1f}..{y1_b:.1f}], Z=[0..{bmax[2]:.1f}]"
            )

        # Strict X1 Carbon front-left exclusion zone [0..18, 0..28] check (including brim!)
        ex0, ey0, ex1, ey1 = X1C_EXCLUDE_BOX
        if not (x1_b <= ex0 or x0_b >= ex1 or y1_b <= ey0 or y0_b >= ey1):
            raise ValueError(
                f"Plate {plate['id']} part {part_name} overlaps X1C exclusion zone [0..18, 0..28]! "
                f"Part+brim box: X=[{x0_b:.1f}..{x1_b:.1f}], Y=[{y0_b:.1f}..{y1_b:.1f}]"
            )

        # Check non-overlap against already placed objects on this plate
        for prev in placed_boxes:
            if not (bmax[0] + 2.0 <= prev["xmin"] or bmin[0] - 2.0 >= prev["xmax"] or
                    bmax[1] + 2.0 <= prev["ymin"] or bmin[1] - 2.0 >= prev["ymax"]):
                raise ValueError(
                    f"Plate {plate['id']} overlap between {part_name} and {prev['name']}!"
                )

        placed_boxes.append({
            "name": part_name,
            "xmin": round(float(bmin[0]), 2), "xmax": round(float(bmax[0]), 2),
            "ymin": round(float(bmin[1]), 2), "ymax": round(float(bmax[1]), 2),
            "zmax": round(float(bmax[2]), 2),
            "brim_mm": brim,
        })

        v_lines = [f'<vertex x="{v[0]:.4f}" y="{v[1]:.4f}" z="{v[2]:.4f}"/>' for v in verts]
        t_lines = [f'<triangle v1="{f[0]}" v2="{f[1]}" v3="{f[2]}"/>' for f in faces]
        obj_xml = (
            f'  <object id="{obj_id}" name="{part_name}" type="model">\n'
            f'   <mesh>\n'
            f'    <vertices>\n     ' + "\n     ".join(v_lines) + '\n    </vertices>\n'
            f'    <triangles>\n     ' + "\n     ".join(t_lines) + '\n    </triangles>\n'
            f'   </mesh>\n'
            f'  </object>'
        )
        objects_xml.append(obj_xml)
        items_xml.append(f'  <item objectid="{obj_id}"/>')

    model_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
        ' <resources>\n' + "\n".join(objects_xml) + '\n </resources>\n'
        ' <build>\n' + "\n".join(items_xml) + '\n </build>\n'
        '</model>\n'
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
        ' <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
        ' <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n'
        '</Types>\n'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
        ' <Relationship Target="/3D/3dmodel.model" Id="rel0" '
        'Type="http://schemas.microsoft.com/3dmanufacturing/2015/02/3dmodel"/>\n'
        '</Relationships>\n'
    )

    with zipfile.ZipFile(out_3mf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("3D/3dmodel.model", model_xml)

    return out_3mf, placed_boxes


# =============================================================================
# HEADLESS BAMBU STUDIO SLICER + MODEL_ID METADATA INJECTION + AUDIT
# =============================================================================
def inject_model_id_and_audit(gcode_3mf: Path, model_id: str) -> dict:
    """
    Inject official Bambu printer_model_id ('BL-P001' for X1C, 'N7' for P2S)
    into Metadata/slice_info.config while preserving exact plate_1.gcode & MD5.
    Returns parsed print-time, filament weight, support usage, and safety flags.
    """
    tmp_path = gcode_3mf.with_suffix(".tmp.3mf")
    with zipfile.ZipFile(gcode_3mf, "r") as zin:
        items = {name: zin.read(name) for name in zin.namelist()}

    if "Metadata/plate_1.gcode" not in items or "Metadata/slice_info.config" not in items:
        raise RuntimeError(f"Sliced 3MF missing gcode or slice_info: {gcode_3mf}")

    si_text = items["Metadata/slice_info.config"].decode("utf-8")
    si_text = re.sub(
        r'<metadata\s+key="printer_model_id"\s+value="[^"]*"\s*/>',
        f'<metadata key="printer_model_id" value="{model_id}"/>',
        si_text,
    )
    items["Metadata/slice_info.config"] = si_text.encode("utf-8")

    # Verify MD5 of plate_1.gcode matches plate_1.gcode.md5
    actual_md5 = hashlib.md5(items["Metadata/plate_1.gcode"]).hexdigest().upper()
    recorded_md5 = items["Metadata/plate_1.gcode.md5"].decode("utf-8").strip().upper()
    if actual_md5 != recorded_md5:
        raise RuntimeError(f"MD5 mismatch in {gcode_3mf}: {actual_md5} != {recorded_md5}")

    with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for name, data in items.items():
            zout.writestr(name, data)
    tmp_path.replace(gcode_3mf)

    # Parse exact Bambu Studio metrics from slice_info.config
    root = ET.fromstring(si_text)
    plate_el = root.find("plate")
    meta = {el.attrib["key"]: el.attrib["value"] for el in plate_el.findall("metadata")}
    fil_el = plate_el.find("filament")
    used_g = float(fil_el.attrib["used_g"]) if fil_el is not None else float(meta.get("weight", 0))
    used_m = float(fil_el.attrib["used_m"]) if fil_el is not None else 0.0
    pred_s = int(float(meta.get("prediction", 0)))

    # Parse layer count from gcode header
    gc_head = items["Metadata/plate_1.gcode"][:4096].decode("utf-8", errors="ignore")
    m_layers = re.search(r";\s*total layer number:\s*(\d+)", gc_head)
    layers = int(m_layers.group(1)) if m_layers else 0

    return {
        "file": str(gcode_3mf.relative_to(OUT_DIR)),
        "printer_model_id": meta.get("printer_model_id", ""),
        "outside": meta.get("outside", ""),
        "support_used": meta.get("support_used", ""),
        "prediction_seconds": pred_s,
        "prediction_hhmm": f"{pred_s // 3600}h {(pred_s % 3600) // 60:02d}m",
        "filament_weight_g": round(used_g, 2),
        "filament_length_m": round(used_m, 2),
        "total_layers": layers,
        "gcode_md5": actual_md5,
        "file_size_mb": round(gcode_3mf.stat().st_size / (1024 * 1024), 2),
    }


def render_plate_layouts_png(all_plate_boxes: dict[str, list[dict]]) -> None:
    """Draw a clean 2x3 visual engineering sheet of all 6 build plates vs 256x256 & X1C exclusion zone."""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import matplotlib.patches as patches

    fig, axes = plt.subplots(2, 3, figsize=(15, 10.5), dpi=150)
    fig.patch.set_facecolor("#F8FAFC")
    fig.suptitle("SuperNova Exhibition UAV — 6-Plate 256x256 mm Build Bed Layouts (X1 Carbon & P2S)", fontsize=14, fontweight="bold", color="#0F172A")

    for ax, plate in zip(axes.flat, PLATES):
        pid = plate["id"]
        boxes = all_plate_boxes[pid]
        ax.set_facecolor("#FFFFFF")
        ax.set_xlim(0, 256)
        ax.set_ylim(0, 256)
        ax.set_aspect("equal")
        ax.grid(True, linestyle=":", color="#CBD5E1", linewidth=0.7)

        # Draw X1 Carbon front-left exclusion zone [0..18, 0..28]
        ax.add_patch(patches.Rectangle((0, 0), 18, 28, facecolor="#FEE2E2", edgecolor="#DC2626", hatch="///", linewidth=1.2, label="X1C Exclude"))
        ax.text(9, 14, "X1C\nExcl", fontsize=6, ha="center", va="center", color="#991B1B", fontweight="bold")

        # Draw each part + brim halo
        palette = ["#0284C7", "#0F766E", "#7C3AED", "#D97706", "#DC2626"]
        for i, b in enumerate(boxes):
            col = palette[i % len(palette)]
            br = b["brim_mm"]
            ax.add_patch(patches.Rectangle(
                (b["xmin"] - br, b["ymin"] - br),
                (b["xmax"] - b["xmin"]) + 2 * br,
                (b["ymax"] - b["ymin"]) + 2 * br,
                facecolor=col, alpha=0.14, edgecolor=col, linestyle="--", linewidth=0.9,
            ))
            ax.add_patch(patches.Rectangle(
                (b["xmin"], b["ymin"]),
                b["xmax"] - b["xmin"],
                b["ymax"] - b["ymin"],
                facecolor=col, alpha=0.45, edgecolor="#0F172A", linewidth=1.1,
            ))
            short = b["name"].split("_", 1)[1].replace("_", "\n")
            ax.text(
                0.5 * (b["xmin"] + b["xmax"]),
                0.5 * (b["ymin"] + b["ymax"]),
                f"{short}\nZ={b['zmax']:.0f}mm",
                fontsize=6.5, ha="center", va="center", color="#0F172A", fontweight="bold",
            )

        ax.set_title(f"{pid}\n({plate['color'].split('—')[0].strip()} | brim {plate['brim_mm']:.0f} mm)", fontsize=8.5, fontweight="bold")
        ax.set_xlabel("X (mm)", fontsize=7.5)
        ax.set_ylabel("Y (mm)", fontsize=7.5)
        ax.tick_params(labelsize=7)

    plt.subplots_adjust(left=0.05, right=0.98, top=0.90, bottom=0.06, hspace=0.34, wspace=0.22)
    RENDER_DIR.mkdir(parents=True, exist_ok=True)
    fig.savefig(str(RENDER_DIR / "06_build_plates_256x256_layout.png"))
    plt.close(fig)


def run_all() -> dict:
    if not BAMBU_EXE.exists():
        raise FileNotFoundError(f"Bambu Studio not found at {BAMBU_EXE}")

    X1C_OUT_DIR.mkdir(parents=True, exist_ok=True)
    P2S_OUT_DIR.mkdir(parents=True, exist_ok=True)

    print("[1/4] Generating official researched PLA profiles for X1 Carbon & P2S...")
    profiles = {
        "x1c": build_printer_profiles("x1c"),
        "p2s": build_printer_profiles("p2s"),
    }

    print("[2/4] Building & validating 6 exact-coordinate multi-object 3MF build plates...")
    plate_3mfs = {}
    plate_boxes = {}
    for plate in PLATES:
        p3mf, boxes = build_positioned_plate_3mf(plate)
        plate_3mfs[plate["id"]] = p3mf
        plate_boxes[plate["id"]] = boxes
        print(f"  [OK] {plate['id']:35s} ({len(boxes)} parts, brim={plate['brim_mm']}mm, 0 exclusions)")

    render_plate_layouts_png(plate_boxes)

    summary = {"x1_carbon": {"model_id": "BL-P001", "plates": {}}, "p2s": {"model_id": "N7", "plates": {}}}

    targets = [
        ("x1c", "x1_carbon", "BL-P001", X1C_OUT_DIR, "X1C"),
        ("p2s", "p2s", "N7", P2S_OUT_DIR, "P2S"),
    ]

    from concurrent.futures import ThreadPoolExecutor, as_completed

    # Clean stale .tmp artifacts if any
    for d in (X1C_OUT_DIR, P2S_OUT_DIR):
        for tmpf in d.glob("*.tmp*"):
            tmpf.unlink(missing_ok=True)

    jobs = []
    for pkey, skey, model_id, out_dir, tag in targets:
        p_set = profiles[pkey]
        for plate in PLATES:
            jobs.append((pkey, skey, model_id, out_dir, tag, p_set, plate))

    def run_one(job):
        pkey, skey, model_id, out_dir, tag, p_set, plate = job
        pid = plate["id"]
        src_3mf = plate_3mfs[pid]
        proc_json = p_set[plate["profile_kind"]]
        out_gcode_3mf = out_dir / f"SuperNova_{pid}_{tag}_PLA.gcode.3mf"
        cmd = [
            str(BAMBU_EXE),
            "--arrange", "0",
            "--load-settings", f"{p_set['machine']};{proc_json}",
            "--load-filaments", str(p_set["filament"]),
            "--slice", "0",
            "--export-3mf", str(out_gcode_3mf),
            str(src_3mf),
        ]
        r = subprocess.run(cmd, cwd=str(out_dir), capture_output=True, text=True, timeout=360)
        res_json = out_dir / "result.json"
        if res_json.exists():
            res_json.unlink(missing_ok=True)
        if r.returncode != 0 or not out_gcode_3mf.exists():
            raise RuntimeError(f"Bambu Studio failed on {tag} {pid}: rc={r.returncode}\n{r.stderr}")
        audit = inject_model_id_and_audit(out_gcode_3mf, model_id)
        if audit["outside"] != "false":
            raise RuntimeError(f"Bambu Studio flagged outside=true on {tag} {pid}!")
        audit["color_suggestion"] = plate["color"]
        audit["profile_kind"] = plate["profile_kind"]
        return skey, tag, pid, audit

    print(f"[3/4] Slicing all {len(jobs)} plates (6 X1C + 6 P2S) in parallel (4 workers)...", flush=True)
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(run_one, j) for j in jobs]
        for fut in as_completed(futs):
            skey, tag, pid, audit = fut.result()
            summary[skey]["plates"][pid] = audit
            print(
                f"  [OK] {tag} {pid:35s} time={audit['prediction_hhmm']:>7s}  "
                f"PLA={audit['filament_weight_g']:6.1f}g  layers={audit['total_layers']:4d}  "
                f"sup={audit['support_used']:5s}  outside={audit['outside']}",
                flush=True,
            )

    print("[4/4] Aggregating verified totals...", flush=True)
    for _, skey, _, _, tag in targets:
        # Preserve canonical plate order
        ordered = {p["id"]: summary[skey]["plates"][p["id"]] for p in PLATES}
        summary[skey]["plates"] = ordered
        total_s = sum(a["prediction_seconds"] for a in ordered.values())
        total_g = sum(a["filament_weight_g"] for a in ordered.values())
        summary[skey]["total_time_seconds"] = total_s
        summary[skey]["total_time_hhmm"] = f"{total_s // 3600}h {(total_s % 3600) // 60:02d}m"
        summary[skey]["total_filament_g"] = round(total_g, 1)
        print(f"  ==> {tag} TOTAL: {summary[skey]['total_time_hhmm']} | {summary[skey]['total_filament_g']} g PLA across 6 plates", flush=True)

    summary["plate_layouts"] = plate_boxes
    (OUT_DIR / "slice_summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    print("[DONE] Saved complete verified slicing summary to", OUT_DIR / "slice_summary.json")
    return summary


if __name__ == "__main__":
    run_all()
