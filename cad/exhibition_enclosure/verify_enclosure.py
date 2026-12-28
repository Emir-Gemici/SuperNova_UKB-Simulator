#!/usr/bin/env python3
"""
SuperNova Exhibition UAV Enclosure — Comprehensive Automated Verification Suite
===============================================================================
Deeply verifies:
  1. All 17 STL meshes (watertightness, positive volume, finite vertices, 256x256x256 bounds)
  2. Exact 3D boolean electronics fit (0.000 mm3 collision for ALL 10 physical modules,
     including vertical RadioLink R8EF, ESP32-S3, MPU6050, perfboard + 3.5 mm solder clearance,
     ESP32-WROOM-32D + vertical DuPont jumpers, 5.17V BEC, XT60, LiPo + JST balance plug)
  3. Dielectric short-circuit firewall integrity (LiPo firewall, BEC/WROOM centerline divider,
     wing-spar-to-avionics wall separation, perfboard underside dielectric gap)
  4. All 6 build-plate layouts (strict bed margin + ZERO overlap with X1C [0..18, 0..28] exclusion
     zone even WITH outer brim halos!)
  5. All 12 real Bambu Studio sliced `.gcode.3mf` files (6 X1 Carbon BL-P001 + 6 P2S N7):
     ZIP integrity, exact MD5 checksum of plate_1.gcode, outside="false", official model_id,
     genuine printer start G-code, temperatures, layer heights, ironing, and aux fan settings
  6. Repository integrity (plainFlightController/ strictly untouched)
"""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys
import unittest
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import numpy as np
import trimesh

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent.parent
sys.path.insert(0, str(BASE_DIR))

import build_enclosure as cad
import slice_for_bambu as slicer


class TestSuperNovaExhibitionEnclosure(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.cad_manifest = json.loads((BASE_DIR / "cad_manifest.json").read_text(encoding="utf-8"))
        cls.slice_summary = json.loads((BASE_DIR / "slice_summary.json").read_text(encoding="utf-8"))

    # -------------------------------------------------------------------------
    # 1. MESH & 256x256x256 PRINTABILITY INTEGRITY
    # -------------------------------------------------------------------------
    def test_01_all_17_stls_watertight_and_within_256mm(self) -> None:
        expected_parts = {
            "01_Fuselage_Front", "02_Fuselage_Rear", "03_Hatch_Front_Battery",
            "04_Canopy_Rear_Avionics", "05_Wing_Left", "06_Wing_Right",
            "07_VTail_Left", "08_VTail_Right", "09_Motor_Nacelle_Left",
            "10_Motor_Nacelle_Right", "11_Propeller_CW", "12_Propeller_CCW",
            "13_Avionics_Insulated_Tray", "14_Structural_Joiner_Spars",
            "15_Display_Stand_Base", "16_Display_Stand_Pylon", "17_Nose_Sensor_Pod",
        }
        stl_files = {p.stem: p for p in (BASE_DIR / "stl").glob("*.stl")}
        self.assertEqual(set(stl_files.keys()), expected_parts, "Missing or unexpected STL files")

        for name, stl_path in sorted(stl_files.items()):
            tm = trimesh.load_mesh(str(stl_path), force="mesh")
            self.assertTrue(np.all(np.isfinite(tm.vertices)), f"{name}: non-finite vertices")
            self.assertTrue(tm.is_watertight, f"{name}: mesh is NOT watertight")
            self.assertTrue(tm.is_winding_consistent, f"{name}: inconsistent face winding")
            self.assertGreater(tm.volume, 100.0, f"{name}: degenerate volume {tm.volume}")

            extents = tm.extents
            self.assertLessEqual(extents[0], 254.0, f"{name}: X={extents[0]:.1f} > 254 mm")
            self.assertLessEqual(extents[1], 254.0, f"{name}: Y={extents[1]:.1f} > 254 mm")
            self.assertLessEqual(extents[2], 250.0, f"{name}: Z={extents[2]:.1f} > 250 mm")
            # Bottom must sit cleanly on Z=0
            self.assertAlmostEqual(float(tm.bounds[0][2]), 0.0, places=2, msg=f"{name}: not grounded on Z=0")

            # Verify tall vertical wings & V-tails stand on their WIDE FLAT ROOT (NOT upside-down on tip!)
            if name in ("05_Wing_Left", "06_Wing_Right", "07_VTail_Left", "08_VTail_Right"):
                v = tm.vertices
                z_max = float(v[:, 2].max())
                bot_pts = v[v[:, 2] <= 2.0]
                top_pts = v[v[:, 2] >= z_max - 4.0]
                bot_span_x = float(bot_pts[:, 0].max() - bot_pts[:, 0].min())
                top_span_x = float(top_pts[:, 0].max() - top_pts[:, 0].min())
                self.assertGreater(
                    bot_span_x, top_span_x * 1.4,
                    f"{name} appears UPSIDE DOWN! bottom X chord={bot_span_x:.1f} vs top X chord={top_span_x:.1f}",
                )

    # -------------------------------------------------------------------------
    # 2. EXACT 3D BOOLEAN ELECTRONICS FIT & SHORT-CIRCUIT ISOLATION PROOF
    # -------------------------------------------------------------------------
    def test_02_exact_3d_boolean_zero_interference_all_10_modules(self) -> None:
        parts = cad.build_fuselage_and_hatches()
        closed_shell = (
            parts["01_Fuselage_Front"]
            + parts["02_Fuselage_Rear"]
            + parts["03_Hatch_Front_Battery"]
            + parts["04_Canopy_Rear_Avionics"]
            + parts["13_Avionics_Insulated_Tray"]
        )
        electronics = cad.build_electronics_mockups()
        self.assertEqual(len(electronics), 10)

        for mod_name, (mod_geo, _, desc) in electronics.items():
            inter = closed_shell ^ mod_geo
            self.assertEqual(
                round(float(inter.volume()), 4), 0.0,
                f"3D collision detected for {mod_name} ({desc}): {inter.volume():.3f} mm3",
            )

        # Also prove NO two electronics modules overlap each other!
        names = list(electronics.keys())
        for i in range(len(names)):
            for j in range(i + 1, len(names)):
                n1, n2 = names[i], names[j]
                ov = electronics[n1][0] ^ electronics[n2][0]
                self.assertEqual(
                    round(float(ov.volume()), 4), 0.0,
                    f"Modules {n1} and {n2} overlap each other by {ov.volume():.3f} mm3!",
                )

    def test_03_short_circuit_dielectric_barriers_solid(self) -> None:
        parts = cad.build_fuselage_and_hatches()
        fuse_f = parts["01_Fuselage_Front"]
        fuse_r = parts["02_Fuselage_Rear"]
        tray = parts["13_Avionics_Insulated_Tray"]

        # 1) LiPo-to-Electronics Firewall at X=136..140 (solid right half Y=0..+24, Z=6..24 -> 4 mm thick!)
        fw_probe = cad.box_bounds(136.2, 139.8, 0.0, 22.0, 6.0, 24.0)
        fw_fill = (fuse_f ^ fw_probe).volume() / fw_probe.volume()
        self.assertGreater(fw_fill, 0.99, f"LiPo firewall not solid: fill={fw_fill:.3f}")

        # 2) BEC (Left) vs ESP32-WROOM-32D (Right) Centerline Insulating Wall at Y=-1.6..+1.6, X=144..192, Z=6..36
        div_probe = cad.box_bounds(144.0, 192.0, -1.4, 1.4, 6.0, 36.0)
        div_fill = (fuse_f ^ div_probe).volume() / div_probe.volume()
        self.assertGreater(div_fill, 0.99, f"BEC/WROOM divider wall not solid: fill={div_fill:.3f}")

        # 3) Dielectric Perfboard Tray Solid Floor Barrier beneath copper solder pins (Z=3.5..5.9)
        tray_probe = cad.box_bounds(240.0, 320.0, -30.0, 30.0, 3.6, 5.8)
        tray_fill = (tray ^ tray_probe).volume() / tray_probe.volume()
        self.assertGreater(tray_fill, 0.99, f"Avionics tray dielectric base not solid: fill={tray_fill:.3f}")

        # 4) Wing Spar Socket completely separated from Rear Avionics Bay by solid PLA wall (Y=42.5..46.0)
        spar_wall_probe = cad.box_bounds(264.0, 280.0, 42.6, 45.9, 26.0, 36.0)
        sw_fill = (fuse_r ^ spar_wall_probe).volume() / spar_wall_probe.volume()
        self.assertGreater(sw_fill, 0.99, f"Wing spar wall breaches avionics bay: fill={sw_fill:.3f}")

    # -------------------------------------------------------------------------
    # 3. ALL 6 BUILD PLATES COVERAGE, NON-OVERLAP & X1C EXCLUSION CLEARANCE
    # -------------------------------------------------------------------------
    def test_04_all_17_parts_scheduled_and_exclusion_clear(self) -> None:
        scheduled = []
        plate_layouts = self.slice_summary["plate_layouts"]
        self.assertEqual(len(plate_layouts), 6)

        ex0, ey0, ex1, ey1 = slicer.X1C_EXCLUDE_BOX
        for pid, boxes in plate_layouts.items():
            for b in boxes:
                scheduled.append(b["name"])
                br = b["brim_mm"]
                x0, x1 = b["xmin"] - br, b["xmax"] + br
                y0, y1 = b["ymin"] - br, b["ymax"] + br
                self.assertGreaterEqual(x0, 0.5, f"{pid}/{b['name']} off left bed edge")
                self.assertGreaterEqual(y0, 0.5, f"{pid}/{b['name']} off front bed edge")
                self.assertLessEqual(x1, 255.5, f"{pid}/{b['name']} off right bed edge")
                self.assertLessEqual(y1, 255.5, f"{pid}/{b['name']} off back bed edge")
                self.assertLessEqual(b["zmax"], 250.0, f"{pid}/{b['name']} exceeds Z height")
                overlaps_excl = not (x1 <= ex0 or x0 >= ex1 or y1 <= ey0 or y0 >= ey1)
                self.assertFalse(overlaps_excl, f"{pid}/{b['name']} (+brim) overlaps X1C exclusion zone!")

        self.assertEqual(len(scheduled), 17, "Not all 17 parts scheduled across plates")
        self.assertEqual(len(set(scheduled)), 17, "Duplicate part scheduled across plates")

    # -------------------------------------------------------------------------
    # 4. ALL 12 REAL BAMBU STUDIO SLICED `.gcode.3mf` FILES (X1C + P2S)
    # -------------------------------------------------------------------------
    def test_05_all_12_sliced_gcode_3mf_valid_for_x1c_and_p2s(self) -> None:
        specs = [
            ("x1_carbon", "BL-P001", "Bambu Lab X1 Carbon", "machine: X1-0.4", "30"),
            ("p2s", "N7", "Bambu Lab P2S", "M1015.3 S1", "35"),
        ]
        for skey, expected_model_id, expected_printer_name, gcode_sig, expected_aux in specs:
            pdata = self.slice_summary[skey]
            self.assertEqual(pdata["model_id"], expected_model_id)
            self.assertEqual(len(pdata["plates"]), 6)

            for pid, pinfo in pdata["plates"].items():
                f3mf = BASE_DIR / pinfo["file"]
                self.assertTrue(f3mf.exists(), f"Missing sliced 3MF: {f3mf}")
                self.assertGreater(f3mf.stat().st_size, 50_000, f"Suspiciously small sliced 3MF: {f3mf}")

                with zipfile.ZipFile(f3mf, "r") as zf:
                    names = set(zf.namelist())
                    self.assertIn("Metadata/plate_1.gcode", names)
                    self.assertIn("Metadata/plate_1.gcode.md5", names)
                    self.assertIn("Metadata/slice_info.config", names)
                    self.assertIn("Metadata/project_settings.config", names)

                    gcode_bytes = zf.read("Metadata/plate_1.gcode")
                    md5_recorded = zf.read("Metadata/plate_1.gcode.md5").decode("utf-8").strip().upper()
                    md5_actual = hashlib.md5(gcode_bytes).hexdigest().upper()
                    self.assertEqual(md5_actual, md5_recorded, f"MD5 mismatch in {f3mf.name}")

                    si_xml = ET.fromstring(zf.read("Metadata/slice_info.config").decode("utf-8"))
                    plate_el = si_xml.find("plate")
                    meta = {el.attrib["key"]: el.attrib["value"] for el in plate_el.findall("metadata")}
                    self.assertEqual(meta["printer_model_id"], expected_model_id)
                    self.assertEqual(meta["outside"], "false", f"Part outside bed in {f3mf.name}")
                    self.assertGreater(int(float(meta["prediction"])), 300)
                    self.assertGreater(float(meta["weight"]), 10.0)

                    ps = json.loads(zf.read("Metadata/project_settings.config").decode("utf-8"))
                    self.assertEqual(ps.get("printer_model"), expected_printer_name)
                    self.assertEqual(ps.get("curr_bed_type"), "Textured PEI Plate")
                    self.assertEqual(ps.get("additional_cooling_fan_speed")[0], expected_aux)
                    self.assertEqual(ps.get("textured_plate_temp")[0], "55")
                    self.assertEqual(ps.get("nozzle_temperature")[0], "215")
                    self.assertEqual(ps.get("nozzle_temperature_initial_layer")[0], "220")
                    self.assertEqual(ps.get("wall_generator"), "arachne")
                    self.assertEqual(ps.get("precise_outer_wall"), "1")
                    self.assertEqual(ps.get("sparse_infill_pattern"), "gyroid")
                    self.assertEqual(ps.get("seam_position"), "aligned")
                    self.assertEqual(ps.get("brim_type"), "outer_only")
                    if pid == "Plate5_Display_Stand_Base":
                        self.assertEqual(ps.get("layer_height"), "0.16")
                        self.assertEqual(ps.get("ironing_type"), "top")
                    else:
                        self.assertEqual(ps.get("layer_height"), "0.12")

                    # Verify genuine printer start G-code signature inside executable G-code
                    gcode_head = gcode_bytes[:65536].decode("utf-8", errors="ignore")
                    self.assertIn(gcode_sig, gcode_head, f"Missing genuine start G-code signature '{gcode_sig}' in {f3mf.name}")
                    self.assertIn("M140 S55", gcode_head, f"Missing 55C bed heat command in {f3mf.name}")
                    self.assertIn("M109 S220", gcode_head, f"Missing 220C initial nozzle heat in {f3mf.name}")

    # -------------------------------------------------------------------------
    # 5. REPOSITORY PROTECTION CHECK
    # -------------------------------------------------------------------------
    def test_06_plain_flight_controller_untouched(self) -> None:
        r = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "diff", "--stat", "--", "plainFlightController"],
            capture_output=True, text=True, check=True,
        )
        self.assertEqual(r.stdout.strip(), "", "plainFlightController/ must NEVER be modified!")


if __name__ == "__main__":
    unittest.main(verbosity=2)
