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

    def test_live_campus_new_presets_mosque_cranes_and_budget(self) -> None:
        data_dir = ROOT_DIR / "maps" / "rte_kulliyesi"
        col_path = data_dir / "campus_colliders.json"
        if not col_path.is_file():
            self.skipTest("local campus_colliders.json not present")
        col = json.loads(col_path.read_text(encoding="utf-8"))
        by_id = {b["id"]: b for b in col["buildings"]}

        # ADMIN_GLASS strictly reserved for Merkezi Yemekhane & Kütüphane (r18072762, 15.2 m)
        admin_ids = [b["id"] for b in col["buildings"] if b["preset"] == "ADMIN_GLASS"]
        self.assertEqual(admin_ids, ["r18072762"])
        self.assertAlmostEqual(by_id["r18072762"]["heightM"], 15.2, places=2)

        # FACULTY_TECH: T1-T4 hosts and paired roof wings
        for tid in ("w1041524152", "w1317068723", "w1041524136", "w1317068721",
                    "w1041524137", "w1317068724", "w1041524138", "w1317068722"):
            self.assertEqual(by_id[tid]["preset"], "FACULTY_TECH", msg=f"{tid} preset mismatch")

        # HANGAR_WORKSHOP: true gabled metal roof (visualTopY > roofY + 2.0), incl. restored İTAM row r18043735
        for hid in ("r18043735_2", "r18043735_1", "r18043735", "w1315495925", "w1315495924",
                    "w1134215292", "w1041524139", "w1041524151",
                    "w1085198661", "w1134215287", "w1134215295", "w1315895038"):
            self.assertEqual(by_id[hid]["preset"], "HANGAR_WORKSHOP", msg=f"{hid} preset mismatch")
            self.assertAlmostEqual(by_id[hid]["heightM"], 9.0, places=2)
            self.assertGreater(by_id[hid]["visualTopY"], by_id[hid]["roofY"] + 2.5)

        # MTA_HANGAR (verified official TÜBİTAK MTA360 GPS -> TH4 w1315495923, gable-accurate visualTopY = ridgeY)
        self.assertEqual(by_id["w1315495923"]["preset"], "MTA_HANGAR")
        self.assertAlmostEqual(by_id["w1315495923"]["heightM"], 9.0, places=2)
        self.assertAlmostEqual(by_id["w1315495923"]["visualTopY"], by_id["w1315495923"]["roofY"] + 2.0, places=2)
        self.assertIn("gable", by_id["w1315495923"])
        self.assertAlmostEqual(by_id["w1315495923"]["gable"]["eaveY"], by_id["w1315495923"]["roofY"], places=2)
        self.assertAlmostEqual(by_id["w1315495923"]["gable"]["ridgeY"], by_id["w1315495923"]["roofY"] + 2.0, places=2)

        # HEALTH_CHECKER
        for hid in ("r9495751", "w684465683", "w684465689", "w684465690", "w684465694", "w684465698"):
            self.assertEqual(by_id[hid]["preset"], "HEALTH_CHECKER", msg=f"{hid} preset mismatch")

        # DORMITORY vs CONSTRUCTION_YURT
        for did in ("w1300093028", "w1300093029", "w1300093030", "w1300093031", "w1300093032", "w1300093033"):
            self.assertEqual(by_id[did]["preset"], "DORMITORY", msg=f"{did} preset mismatch")
            self.assertAlmostEqual(by_id[did]["heightM"], 26.6, places=2)
        for cid in ("w1300093034", "w1300093035", "w1300093036", "w1300093037",
                    "w1383856194", "w1383856195", "w1415527482"):
            self.assertEqual(by_id[cid]["preset"], "CONSTRUCTION_YURT", msg=f"{cid} preset mismatch")
            self.assertGreaterEqual(by_id[cid]["heightM"], 15.0)
            self.assertLessEqual(by_id[cid]["heightM"], 23.0)

        # UTILITY shed strips
        for uid in ("w1454148399", "w1454148400", "w1454148401", "w1454148402", "w1454148403", "w1323583007"):
            self.assertEqual(by_id[uid]["preset"], "UTILITY", msg=f"{uid} preset mismatch")

        # Külliye Camii inside OSM parcel w1554439698
        self.assertIn("kulliye_camii_harim", by_id)
        self.assertIn("kulliye_camii_avlu", by_id)
        harim = by_id["kulliye_camii_harim"]
        avlu = by_id["kulliye_camii_avlu"]
        self.assertEqual(harim["preset"], "MOSQUE")
        self.assertEqual(avlu["preset"], "MOSQUE")
        self.assertAlmostEqual(harim["heightM"], 15.0, places=2)
        self.assertAlmostEqual(avlu["heightM"], 7.5, places=2)
        self.assertLessEqual(harim["skirtY"], 3.51)
        self.assertLessEqual(avlu["skirtY"], 3.51)
        self.assertEqual(len(avlu["inners"]), 1)

        # 4 minarets + dome + şadırvan + tower cranes in obstacles
        obs = col.get("obstacles") or []
        minarets = [o for o in obs if o.get("id", "").startswith("kulliye_camii_harim_minaret_")]
        self.assertEqual(len(minarets), 4)
        for m in minarets:
            self.assertGreater(m["maxY"] - harim["baseMaxY"], 52.0)
        crane_obs = [o for o in obs if o.get("kind") == "tower_crane"]
        self.assertGreaterEqual(len(crane_obs), 5)
        crest_obs = [o for o in obs if o.get("kind") == "mta_crest_sign"]
        self.assertEqual(len(crest_obs), 11)
        for co in crest_obs:
            self.assertLessEqual(co["radiusM"], 0.35)

        # towerCranes instance group
        im = json.loads((data_dir / "campus_instances_manifest.json").read_text(encoding="utf-8"))
        self.assertIn("towerCranes", im["groups"])
        self.assertGreaterEqual(im["groups"]["towerCranes"]["count"], 5)
        self.assertEqual(im["groups"]["towerCranes"]["count"], len(crane_obs))

        # Draw-call budget <= 175 & mtaSignage descriptor checks
        gm = json.loads((data_dir / "campus_geometry_manifest.json").read_text(encoding="utf-8"))
        self.assertLessEqual(gm["drawCallCount"], 175)
        mta_signs = gm.get("mtaSignage") or []
        self.assertGreaterEqual(len(mta_signs), 6)
        sign_ids = {s["id"] for s in mta_signs}
        for req_sid in ("roof_ne", "roof_sw", "crest_ne", "crest_sw", "facade_ne", "gable_nw", "gable_se"):
            self.assertIn(req_sid, sign_ids, msg=f"Missing MTA signage quad: {req_sid}")
        mta_cx = sum(p[0] for p in by_id["w1315495923"]["outer"]) / len(by_id["w1315495923"]["outer"])
        mta_cz = sum(p[1] for p in by_id["w1315495923"]["outer"]) / len(by_id["w1315495923"]["outer"])
        for s in mta_signs:
            sx, _, sz = s["center"]
            self.assertLessEqual(((sx - mta_cx) ** 2 + (sz - mta_cz) ** 2) ** 0.5, 35.0, msg=f"Sign {s['id']} too far from TH4")

        code_signs = gm.get("buildingCodeSigns") or []
        present_codes = {s["code"] for s in code_signs}
        for req_code in (
            "T1", "T2", "T3", "T4",
            "M1", "M2", "M3", "M4", "M5",
            "TH1", "TH2", "TH3", "TH5",
            "MH1", "MH2", "MH3",
            "A1", "A2", "A3", "A4", "A5",
            "K1", "K2", "I1", "I2", "S1", "B1",
            "İTAM", "NBUAM", "YEMEKHANE",
        ):
            self.assertIn(req_code, present_codes, msg=f"Missing building code sign: {req_code}")

        # Required landmarks
        lm = json.loads((data_dir / "campus_landmarks.json").read_text(encoding="utf-8"))["landmarks"]
        lm_names = {x["name"] for x in lm}
        for req_name in (
            "Külliye Camii (İnşaat)",
            "Millî Teknoloji Atölyesi (TH4)",
            "Teknoloji Hangarları (TH3)",
            "İTAM (İstanbul Tekstil Araştırmaları Merkezi)",
            "Merkezi Yemekhane & Kütüphane",
            "Yurt İnşaatı (KYK)",
            "Teknoloji Fakültesi (T1–T4)",
            "Mühendislik Fakültesi (M1–M5)",
        ):
            self.assertIn(req_name, lm_names, msg=f"Missing required landmark: {req_name}")

        # Verify data_manifest.json exists and matches campus_colliders.json building count
        dm = json.loads((data_dir / "data_manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(dm["buildingCount"], len(col["buildings"]))
        self.assertEqual(dm["obstacleCount"], len(obs))

    def test_injected_buildings_validation_rejects_missing_source(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            (tmp / "overrides.json").write_text(json.dumps({
                "schema": "supernova.rte_overrides",
                "schemaVersion": 1,
                "mapId": "RTE_KULLIYESI",
                "injectedBuildings": [{"id": "bad_inj", "centerXZ": [0, 0], "lengthAlongQiblaM": 20, "widthM": 20, "heightM": 10}],
                "buildings": {},
            }), encoding="utf-8")
            with self.assertRaises(ValueError):
                brc.load_injected_buildings(tmp)


if __name__ == "__main__":
    unittest.main()
