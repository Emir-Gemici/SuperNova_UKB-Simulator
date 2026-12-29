"""Tests for F2 RTE Kulliyesi persistent overrides.json, geometry fixes, and open-license imagery."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT_DIR / "scripts"
for p in (str(ROOT_DIR), str(SCRIPTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import build_rte_campus as brc  # noqa: E402


class TestRteOverridesF2(unittest.TestCase):
    def test_repo_overrides_schema_and_mandatory_sources(self) -> None:
        ov_path = ROOT_DIR / "maps" / "rte_kulliyesi" / "overrides.json"
        self.assertTrue(ov_path.is_file(), "overrides.json must exist")
        raw = json.loads(ov_path.read_text(encoding="utf-8"))
        self.assertEqual(raw["schema"], "supernova.rte_overrides")
        self.assertEqual(raw["schemaVersion"], 1)
        self.assertEqual(raw["mapId"], "RTE_KULLIYESI")
        bldgs = raw["buildings"]
        self.assertIn("w361216012", bldgs)
        self.assertEqual(bldgs["w361216012"]["preset"], "SURROUNDING")
        self.assertTrue(bldgs["w1315895026"]["preserveOsmLevels"])
        self.assertTrue(bldgs["w1316170946"]["preserveOsmLevels"])
        for bid, entry in bldgs.items():
            self.assertIsInstance(entry.get("source"), str, msg=f"{bid} missing source")
            self.assertTrue(entry["source"].strip(), msg=f"{bid} empty source")

    def test_overrides_validation_rejects_missing_source(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            (tmp / "overrides.json").write_text(json.dumps({
                "schema": "supernova.rte_overrides",
                "schemaVersion": 1,
                "mapId": "RTE_KULLIYESI",
                "buildings": {"w123": {"preset": "FACULTY_MODERN", "heightM": 18.0}},
            }), encoding="utf-8")
            with self.assertRaises(ValueError):
                brc.load_building_overrides(tmp)

    def test_overrides_apply_and_persist_across_rebuilds(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            w, h = 16, 16
            heights = np.zeros((h, w), dtype="<f4")
            (tmp / "heightmap.raw").write_bytes(heights.tobytes())
            meta = {
                "mapId": "RTE_KULLIYESI",
                "originLat": 40.96,
                "originLon": 29.13,
                "originElevM": 100.0,
                "gridWidth": w,
                "gridHeight": h,
                "gridStepM": 10.0,
                "boundsLocalM": {"xMin": -75.0, "xMax": 75.0, "zMin": -75.0, "zMax": 75.0},
                "sizeXM": 150.0,
                "sizeZM": 150.0,
            }
            (tmp / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
            osm = {
                "campusBoundary": [[-70, -70], [70, -70], [70, 70], [-70, 70]],
                "healthCampusBoundary": [],
                "buildings": [
                    {
                        "id": "w991",
                        "name": "Cem Evi",
                        "buildingType": "yes",
                        "amenity": "place_of_worship",
                        "levels": None,
                        "heightM": None,
                        "heightSource": "unknown",
                        "outer": [[-10, -10], [10, -10], [10, 10], [-10, 10]],
                        "inners": [],
                    },
                    {
                        "id": "w992",
                        "name": "Host",
                        "buildingType": "yes",
                        "levels": 3.0,
                        "heightM": 11.4,
                        "heightSource": "levels",
                        "outer": [[20, -25], [60, -25], [60, 25], [20, 25]],
                        "inners": [],
                    },
                    {
                        "id": "w993",
                        "name": None,
                        "buildingType": "roof",
                        "layer": "1",
                        "levels": 5.0,
                        "heightM": 19.0,
                        "heightSource": "levels",
                        "outer": [[24, -20], [56, -20], [56, 20], [24, 20]],
                        "inners": [],
                    },
                ],
                "roads": [],
                "parking": [],
                "squares": [],
                "pitches": [],
                "pois": [],
            }
            (tmp / "campus_osm.json").write_text(json.dumps(osm), encoding="utf-8")
            (tmp / "overrides.json").write_text(json.dumps({
                "schema": "supernova.rte_overrides",
                "schemaVersion": 1,
                "mapId": "RTE_KULLIYESI",
                "buildings": {
                    "w991": {"preset": "SURROUNDING", "heightM": 9.5, "baseOffsetM": 0.5, "roofShape": "flat", "source": "unit_test"},
                    "w993": {"preset": "FACULTY_MODERN", "preserveOsmLevels": True, "source": "osm_levels_tag"},
                },
            }), encoding="utf-8")

            m1 = brc.build_campus_geometry(tmp)
            m2 = brc.build_campus_geometry(tmp)
            self.assertEqual(m1["overrideCount"], 2)
            self.assertEqual(m2["overrideCount"], 2)
            col = json.loads((tmp / "campus_colliders.json").read_text(encoding="utf-8"))
            by_id = {b["id"]: b for b in col["buildings"]}
            self.assertEqual(by_id["w991"]["preset"], "SURROUNDING")
            self.assertAlmostEqual(by_id["w991"]["heightM"], 9.5, places=3)
            self.assertAlmostEqual(by_id["w991"]["baseMaxY"], 0.5, places=3)
            self.assertEqual(by_id["w991"]["heightSource"], "override:unit_test")
            self.assertAlmostEqual(by_id["w993"]["heightM"], 19.0, places=3)
            self.assertEqual(by_id["w993"]["heightSource"], "levels_x3.8")

    def test_no_unlicensed_esri_url_in_config_or_fetch(self) -> None:
        cfg_raw = (ROOT_DIR / "scripts" / "rte_kulliyesi_config.json").read_text(encoding="utf-8")
        cfg_text = cfg_raw.lower()
        fetch_text = (ROOT_DIR / "scripts" / "fetch_rte_kulliyesi.py").read_text(encoding="utf-8").lower()
        self.assertNotIn("arcgisonline", cfg_text)
        self.assertNotIn("esri", cfg_text)
        self.assertNotIn("arcgisonline", fetch_text)
        self.assertNotIn("esri world imagery", fetch_text)
        cfg = json.loads(cfg_raw)
        self.assertIn("eox.at", cfg["ortho"]["urlTemplate"])
        self.assertFalse(cfg["orthoCore"]["enabled"])

    def test_live_campus_cemevi_and_m1_m2_wing_levels(self) -> None:
        col_path = ROOT_DIR / "maps" / "rte_kulliyesi" / "campus_colliders.json"
        if not col_path.is_file():
            self.skipTest("local campus_colliders.json not present")
        col = json.loads(col_path.read_text(encoding="utf-8"))
        by_id = {b["id"]: b for b in col["buildings"]}
        self.assertNotEqual(by_id["w361216012"]["preset"], "MOSQUE")
        self.assertEqual(by_id["w361216012"]["preset"], "SURROUNDING")
        self.assertAlmostEqual(by_id["w1315895026"]["heightM"], 19.0, places=2)
        self.assertAlmostEqual(by_id["w1316170946"]["heightM"], 19.0, places=2)
        self.assertEqual(by_id["w1315895026"]["heightSource"], "levels_x3.8")
        self.assertEqual(by_id["w1316170946"]["heightSource"], "levels_x3.8")


if __name__ == "__main__":
    unittest.main()
