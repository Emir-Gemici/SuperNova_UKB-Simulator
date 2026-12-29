"""Tests for F1 RTE Kulliyesi ground-truth schema, anti-cheating provenance, error reporting & attribution."""

from __future__ import annotations

import json
import math
import re
import struct
import sys
import tempfile
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT_DIR / "scripts"
for p in (str(ROOT_DIR), str(SCRIPTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import eval_rte_ground_truth as ev  # noqa: E402
import fetch_rte_kulliyesi as fetch_rte  # noqa: E402


def _make_synthetic_dataset(tmp: Path, *, horiz_shift_east_m: float, height_bias_m: float, bad_source: str | None = None):
    origin_lat, origin_lon, origin_elev = 40.96, 29.13, 100.0
    # 4x4 flat heightmap at relY=0 spanning [-100, 100] x [-100, 100]
    w, h = 4, 4
    meta = {
        "originLat": origin_lat,
        "originLon": origin_lon,
        "originElevM": origin_elev,
        "gridWidth": w,
        "gridHeight": h,
        "boundsLocalM": {"xMin": -100.0, "xMax": 100.0, "zMin": -100.0, "zMax": 100.0},
        "heightmapRawFile": "heightmap.raw",
    }
    (tmp / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
    (tmp / "heightmap.raw").write_bytes(struct.pack("<" + "f" * (w * h), *([0.0] * (w * h))))

    buildings = []
    control_points = []
    building_heights = []
    for i in range(15):
        bx = -60.0 + (i % 5) * 25.0
        bz = -40.0 + (i // 5) * 25.0
        bid = f"w9000{i}"
        outer = [[bx - 5.0, bz - 5.0], [bx + 5.0, bz - 5.0], [bx + 5.0, bz + 5.0], [bx - 5.0, bz + 5.0]]
        model_h = 12.0 + height_bias_m
        buildings.append({
            "id": bid,
            "outer": outer,
            "heightM": model_h,
            "roofY": model_h,
            "deckY": model_h,
            "baseMaxY": 0.0,
            "heightSource": "preset_default:FACULTY_MODERN",
        })
        # NE corner in local Y-up ENU is (bx + 5.0, bz - 5.0)
        ref_x = bx + 5.0 - horiz_shift_east_m
        ref_z = bz - 5.0
        rlat, rlon, relev = fetch_rte.local_yup_to_wgs84(ref_x, ref_z, origin_lat, origin_lon, 0.0, origin_elev)
        control_points.append({
            "id": f"CP-{i+1:02d}",
            "kind": "building_corner",
            "label": f"Synthetic Corner {i+1}",
            "targetModelMatch": {"osmId": bid, "cornerSelector": "NE"},
            "referenceWgs84": {"lat": rlat, "lon": rlon, "elevM": relev},
            "measurementSource": bad_source or "rtk_gnss",
            "status": "measured",
        })
        if i < 10:
            building_heights.append({
                "id": f"BH-{i+1:02d}",
                "label": f"Synthetic Bldg {i+1}",
                "osmId": bid,
                "wingOsmId": None,
                "heightDefinition": "eave_above_highest_ground_m",
                "referenceHeightM": 12.0,
                "measurementSource": bad_source or "total_station",
                "status": "measured",
            })

    (tmp / "campus_colliders.json").write_text(json.dumps({"buildings": buildings}), encoding="utf-8")
    (tmp / "campus_osm.json").write_text(json.dumps({"roads": []}), encoding="utf-8")
    gt = {
        "schema": "supernova.rte_ground_truth",
        "schemaVersion": 1,
        "mapId": "RTE_KULLIYESI",
        "engineVersion": "v2.0",
        "dataTier": "tier1_field_survey_gcp",
        "acceptanceThresholdsM": {"horizontalRmseM": 1.0, "buildingHeightMaxErrorM": 1.0},
        "minRequiredCounts": {"controlPoints": 15, "buildingHeights": 10},
        "controlPoints": control_points,
        "buildingHeights": building_heights,
    }
    gt_path = tmp / "ground_truth.json"
    gt_path.write_text(json.dumps(gt), encoding="utf-8")
    return gt_path


class TestRteGroundTruthF1(unittest.TestCase):
    def test_repo_ground_truth_schema_and_live_report(self) -> None:
        data_dir = ROOT_DIR / "maps" / "rte_kulliyesi"
        gt_path = data_dir / "ground_truth.json"
        self.assertTrue(gt_path.is_file(), "ground_truth.json must exist")
        gt = json.loads(gt_path.read_text(encoding="utf-8"))
        val = ev.validate_ground_truth_schema(gt)
        self.assertTrue(val["valid"], msg=str(val["violations"]))
        self.assertGreaterEqual(len(gt["controlPoints"]), 15)
        self.assertGreaterEqual(len(gt["buildingHeights"]), 10)
        kinds = {cp["kind"] for cp in gt["controlPoints"]}
        self.assertEqual(kinds, {"building_corner", "road_intersection"})

        required = ("meta.json", "campus_osm.json", "campus_colliders.json", "heightmap.raw")
        if all((data_dir / fn).is_file() for fn in required):
            report = ev.evaluate_ground_truth(gt_path, data_dir)
            self.assertEqual(report["counts"]["unresolvedTargetCount"], 0, msg=str(report["unresolvedTargets"]))
            self.assertEqual(report["acceptanceStatus"], "INCOMPLETE_NO_GROUND_TRUTH")
            text = ev.format_text_report(report)
            self.assertIn("beklemede", text)
            self.assertIn("tahmin", text)
            self.assertIn("coğrafi referanslı kampüs modeli", report["terminology"])

    def test_synthetic_pass_within_1m_threshold(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            gt_path = _make_synthetic_dataset(tmp, horiz_shift_east_m=0.40, height_bias_m=0.50)
            report = ev.evaluate_ground_truth(gt_path, tmp)
            self.assertEqual(report["acceptanceStatus"], "PASS")
            self.assertAlmostEqual(report["metrics"]["horizontalRmseM"], 0.40, places=3)
            self.assertAlmostEqual(report["metrics"]["heightMaxAbsErrM"], 0.50, places=3)
            rc = ev.main(["--gt", str(gt_path), "--data-dir", str(tmp), "--enforce-thresholds"])
            self.assertEqual(rc, 0)

    def test_synthetic_fail_exceeding_1m_threshold(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            gt_path = _make_synthetic_dataset(tmp, horiz_shift_east_m=1.80, height_bias_m=2.40)
            report = ev.evaluate_ground_truth(gt_path, tmp)
            self.assertEqual(report["acceptanceStatus"], "FAIL_THRESHOLD")
            self.assertAlmostEqual(report["metrics"]["horizontalRmseM"], 1.80, places=3)
            self.assertAlmostEqual(report["metrics"]["heightMaxAbsErrM"], 2.40, places=3)
            rc = ev.main(["--gt", str(gt_path), "--data-dir", str(tmp), "--enforce-thresholds"])
            self.assertEqual(rc, 1)

    def test_anti_cheating_rejects_model_derived_provenance(self) -> None:
        for bad_src in ("osm", "campus_colliders", "model", "estimated"):
            with self.subTest(bad_src=bad_src), tempfile.TemporaryDirectory() as td:
                tmp = Path(td)
                gt_path = _make_synthetic_dataset(tmp, horiz_shift_east_m=0.1, height_bias_m=0.1, bad_source=bad_src)
                report = ev.evaluate_ground_truth(gt_path, tmp)
                self.assertEqual(report["acceptanceStatus"], "FAIL_PROVENANCE")
                self.assertFalse(report["validation"]["valid"])
                rc = ev.main(["--gt", str(gt_path), "--data-dir", str(tmp)])
                self.assertEqual(rc, 1)

    def test_wgs84_projection_matches_fetch_script(self) -> None:
        olat, olon, oelev = 40.95957418, 29.13358192, 96.916
        for lat, lon, elev in (
            (40.9612, 29.1355, 112.4),
            (40.9540, 29.1290, 68.0),
            (40.95957418, 29.13358192, 96.916),
        ):
            a = ev.wgs84_to_local_yup(lat, lon, olat, olon, elev, oelev)
            b = fetch_rte.wgs84_to_local_yup(lat, lon, olat, olon, elev, oelev)
            dist = math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))
            self.assertLess(dist, 1e-6)

    def test_sources_doc_and_ui_osm_attribution_contract(self) -> None:
        sources = (ROOT_DIR / "maps" / "rte_kulliyesi" / "SOURCES.md").read_text(encoding="utf-8")
        self.assertIn("ODbL", sources)
        self.assertIn("AWS Terrain Tiles", sources)
        self.assertIn("Esri World Imagery", sources)
        self.assertIn("Google Maps", sources)
        self.assertIn("Yandex", sources)

        sim_ui = (ROOT_DIR / "sim" / "sim_ui.js").read_text(encoding="utf-8")
        self.assertIn('id="simMapAttribution"', sim_ui)
        self.assertIn("© OpenStreetMap contributors", sim_ui)
        ext_urls = re.findall(r"https?://(?!127\.0\.0\.1|localhost\b)[^\s\"'<>]+", sim_ui)
        self.assertEqual(ext_urls, [], msg=f"Unexpected external URLs in sim_ui.js: {ext_urls}")


if __name__ == "__main__":
    unittest.main()
