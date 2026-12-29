#!/usr/bin/env python3
"""Evaluate RTE Kulliyesi model geometry against independent ground truth (F1, v2.0).

Pure Python 3 standard library module (zero external dependencies, zero network access).
Reads:
  - maps/rte_kulliyesi/ground_truth.json (independent control points & building heights)
  - maps/rte_kulliyesi/meta.json
  - maps/rte_kulliyesi/campus_osm.json
  - maps/rte_kulliyesi/campus_colliders.json
  - maps/rte_kulliyesi/heightmap.raw (float32 LE)

Enforces strict provenance: values derived from OSM, Terrarium, heightmap, campus_colliders,
or procedural estimates are rejected with acceptanceStatus = "FAIL_PROVENANCE".
Acceptance thresholds are NEVER relaxed: PASS requires >=15 measured control points with
horizontalRmseM <= 1.0 m AND >=10 measured building heights with heightMaxAbsErrM <= 1.0 m.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path
from typing import Any

# WGS84 ellipsoid constants matching scripts/fetch_rte_kulliyesi.py
WGS84_A = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = 2.0 * WGS84_F - WGS84_F * WGS84_F

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_DATA_DIR = REPO_ROOT / "maps" / "rte_kulliyesi"
DEFAULT_GT_PATH = DEFAULT_DATA_DIR / "ground_truth.json"

ALLOWED_DATA_TIERS: frozenset[str] = frozenset({
    "tier1_field_survey_gcp",
    "tier2_official_site_plan",
    "none_yet",
})

ALLOWED_INDEPENDENT_SOURCES: frozenset[str] = frozenset({
    "rtk_gnss",
    "gnss_field_survey",
    "total_station",
    "official_site_plan_dwg",
    "official_architectural_drawing",
    "uav_photogrammetry_gcp",
    "laser_rangefinder",
    "official_campus_cad",
    "field_tape_survey",
})

FORBIDDEN_MODEL_SOURCES: frozenset[str] = frozenset({
    "osm",
    "openstreetmap",
    "model",
    "campus_osm",
    "campus_colliders",
    "terrarium",
    "heightmap",
    "estimated",
    "tahmin",
    "auto",
    "procedural",
})

VALID_STATUSES: frozenset[str] = frozenset({"pending_measurement", "measured"})
VALID_CP_KINDS: frozenset[str] = frozenset({"building_corner", "road_intersection"})
VALID_CORNERS: frozenset[str] = frozenset({"NE", "NW", "SE", "SW", "N", "S", "E", "W"})

# Direction vectors in right-handed Y-up ENU (+X=East, +Z=South => North is -Z)
_CORNER_DIR_XZ: dict[str, tuple[float, float]] = {
    "NE": (1.0, -1.0),
    "NW": (-1.0, -1.0),
    "SE": (1.0, 1.0),
    "SW": (-1.0, 1.0),
    "N": (0.0, -1.0),
    "S": (0.0, 1.0),
    "E": (1.0, 0.0),
    "W": (-1.0, 0.0),
}

_ESTIMATE_HEIGHT_SOURCE_PREFIXES: tuple[str, ...] = (
    "preset_default:",
    "courtyard_plinth",
    "paired_faculty_wing",
    "override_",
)


def geodetic_to_ecef(lat_deg: float, lon_deg: float, h_m: float = 0.0) -> tuple[float, float, float]:
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    sin_lat = math.sin(lat)
    cos_lat = math.cos(lat)
    sin_lon = math.sin(lon)
    cos_lon = math.cos(lon)
    n = WGS84_A / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    x = (n + h_m) * cos_lat * cos_lon
    y = (n + h_m) * cos_lat * sin_lon
    z = (n * (1.0 - WGS84_E2) + h_m) * sin_lat
    return x, y, z


def wgs84_to_local_yup(
    lat_deg: float,
    lon_deg: float,
    origin_lat_deg: float,
    origin_lon_deg: float,
    elev_m: float = 0.0,
    origin_elev_m: float = 0.0,
) -> tuple[float, float, float]:
    """Convert WGS84 geodetic coordinates to local right-handed Y-up ENU (+X=East, +Y=Up, +Z=South)."""
    px, py, pz = geodetic_to_ecef(lat_deg, lon_deg, elev_m)
    ox, oy, oz = geodetic_to_ecef(origin_lat_deg, origin_lon_deg, origin_elev_m)
    dx, dy, dz = px - ox, py - oy, pz - oz

    lat0 = math.radians(origin_lat_deg)
    lon0 = math.radians(origin_lon_deg)
    sin_lat0 = math.sin(lat0)
    cos_lat0 = math.cos(lat0)
    sin_lon0 = math.sin(lon0)
    cos_lon0 = math.cos(lon0)

    east = -sin_lon0 * dx + cos_lon0 * dy
    north = -sin_lat0 * cos_lon0 * dx - sin_lat0 * sin_lon0 * dy + cos_lat0 * dz
    up = cos_lat0 * cos_lon0 * dx + cos_lat0 * sin_lon0 * dy + sin_lat0 * dz
    return east, up, -north


def sample_heightmap_raw(meta: dict[str, Any], raw_bytes: bytes, x: float, z: float) -> float:
    """Bilinear sample from float32 LE row-major heightmap.raw (relative Y meters)."""
    w = int(meta["gridWidth"])
    h = int(meta["gridHeight"])
    expected_bytes = w * h * 4
    if len(raw_bytes) < expected_bytes:
        raise ValueError(f"heightmap.raw truncated: got {len(raw_bytes)} bytes, expected {expected_bytes}")
    b = meta["boundsLocalM"]
    x_min = float(b["xMin"])
    x_max = float(b["xMax"])
    z_min = float(b["zMin"])
    z_max = float(b["zMax"])
    span_x = max(x_max - x_min, 1e-9)
    span_z = max(z_max - z_min, 1e-9)
    u = (float(x) - x_min) / span_x * (w - 1)
    v = (float(z) - z_min) / span_z * (h - 1)
    uc = min(max(u, 0.0), float(w - 1))
    vc = min(max(v, 0.0), float(h - 1))
    x0 = int(math.floor(uc))
    y0 = int(math.floor(vc))
    x1 = min(x0 + 1, w - 1)
    y1 = min(y0 + 1, h - 1)
    fx = uc - x0
    fy = vc - y0

    def _at(ix: int, iy: int) -> float:
        off = (iy * w + ix) * 4
        return float(struct.unpack_from("<f", raw_bytes, off)[0])

    q00 = _at(x0, y0)
    q10 = _at(x1, y0)
    q01 = _at(x0, y1)
    q11 = _at(x1, y1)
    return (q00 * (1.0 - fx) + q10 * fx) * (1.0 - fy) + (q01 * (1.0 - fx) + q11 * fx) * fy


def _is_finite_number(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val))


def _is_estimate_height_source(src: str | None) -> bool:
    if not src:
        return True
    s = str(src).strip().lower()
    if s in ("tag", "levels_x3.8"):
        return False
    return any(s.startswith(p) for p in _ESTIMATE_HEIGHT_SOURCE_PREFIXES) or s in ("unknown", "tahmin", "estimated")


def _check_source_provenance(item_id: str, src: Any, status: str, violations: list[str]) -> None:
    if src is not None:
        if not isinstance(src, str) or not src.strip():
            violations.append(f"{item_id}: measurementSource must be null or a non-empty string")
            return
        norm = src.strip().lower()
        if norm in FORBIDDEN_MODEL_SOURCES or any(tok in norm for tok in ("campus_osm", "campus_colliders", "terrarium", "openstreetmap")):
            violations.append(f"{item_id}: forbidden model-derived measurementSource '{src}'")
            return
        if status == "measured" and norm not in ALLOWED_INDEPENDENT_SOURCES:
            violations.append(f"{item_id}: measurementSource '{src}' is not in ALLOWED_INDEPENDENT_SOURCES")
            return
    elif status == "measured":
        violations.append(f"{item_id}: status='measured' requires a valid independent measurementSource")


def validate_ground_truth_schema(gt: Any) -> dict[str, Any]:
    """Validate ground_truth.json schema and anti-cheating provenance rules."""
    violations: list[str] = []
    if not isinstance(gt, dict):
        return {"valid": False, "violations": ["root must be a JSON object"]}

    if gt.get("schema") != "supernova.rte_ground_truth":
        violations.append(f"invalid schema: {gt.get('schema')!r}")
    if gt.get("schemaVersion") != 1:
        violations.append(f"unsupported schemaVersion: {gt.get('schemaVersion')!r}")
    if gt.get("mapId") != "RTE_KULLIYESI":
        violations.append(f"invalid mapId: {gt.get('mapId')!r}")
    if gt.get("dataTier") not in ALLOWED_DATA_TIERS:
        violations.append(f"invalid dataTier: {gt.get('dataTier')!r}")

    min_cfg = gt.get("minRequiredCounts") if isinstance(gt.get("minRequiredCounts"), dict) else {}
    min_cp = int(min_cfg.get("controlPoints", 15))
    min_bh = int(min_cfg.get("buildingHeights", 10))
    if min_cp < 15:
        violations.append(f"minRequiredCounts.controlPoints cannot be relaxed below 15 (got {min_cp})")
    if min_bh < 10:
        violations.append(f"minRequiredCounts.buildingHeights cannot be relaxed below 10 (got {min_bh})")

    thr_cfg = gt.get("acceptanceThresholdsM") if isinstance(gt.get("acceptanceThresholdsM"), dict) else {}
    h_thr = thr_cfg.get("horizontalRmseM", 1.0)
    z_thr = thr_cfg.get("buildingHeightMaxErrorM", 1.0)
    if not _is_finite_number(h_thr) or float(h_thr) > 1.0 or float(h_thr) <= 0.0:
        violations.append(f"acceptanceThresholdsM.horizontalRmseM must be in (0, 1.0] (got {h_thr!r})")
    if not _is_finite_number(z_thr) or float(z_thr) > 1.0 or float(z_thr) <= 0.0:
        violations.append(f"acceptanceThresholdsM.buildingHeightMaxErrorM must be in (0, 1.0] (got {z_thr!r})")

    cps = gt.get("controlPoints")
    if not isinstance(cps, list):
        violations.append("controlPoints must be a list")
        cps = []
    elif len(cps) < 15:
        violations.append(f"controlPoints count {len(cps)} < required minimum 15")

    bhs = gt.get("buildingHeights")
    if not isinstance(bhs, list):
        violations.append("buildingHeights must be a list")
        bhs = []
    elif len(bhs) < 10:
        violations.append(f"buildingHeights count {len(bhs)} < required minimum 10")

    seen_cp_ids: set[str] = set()
    for cp in cps:
        if not isinstance(cp, dict):
            violations.append("controlPoints entry must be an object")
            continue
        cid = str(cp.get("id") or "").strip()
        if not cid:
            violations.append("controlPoints entry missing id")
            continue
        if cid in seen_cp_ids:
            violations.append(f"duplicate controlPoint id: {cid}")
        seen_cp_ids.add(cid)

        kind = cp.get("kind")
        if kind not in VALID_CP_KINDS:
            violations.append(f"{cid}: invalid kind {kind!r}")
        status = cp.get("status")
        if status not in VALID_STATUSES:
            violations.append(f"{cid}: invalid status {status!r}")
            status = "pending_measurement"

        match = cp.get("targetModelMatch")
        if not isinstance(match, dict):
            violations.append(f"{cid}: targetModelMatch must be an object")
        elif kind == "building_corner":
            if not str(match.get("osmId") or "").strip():
                violations.append(f"{cid}: building_corner requires targetModelMatch.osmId")
            if match.get("cornerSelector") not in VALID_CORNERS:
                violations.append(f"{cid}: invalid cornerSelector {match.get('cornerSelector')!r}")
        elif kind == "road_intersection":
            rids = match.get("osmRoadIds")
            if not isinstance(rids, list) or len(rids) != 2 or not all(isinstance(r, str) and r.strip() for r in rids):
                violations.append(f"{cid}: road_intersection requires targetModelMatch.osmRoadIds with 2 IDs")

        ref = cp.get("referenceWgs84")
        if not isinstance(ref, dict):
            violations.append(f"{cid}: referenceWgs84 must be an object")
        else:
            lat = ref.get("lat")
            lon = ref.get("lon")
            elev = ref.get("elevM")
            if status == "measured":
                if not (_is_finite_number(lat) and -90.0 <= float(lat) <= 90.0):
                    violations.append(f"{cid}: measured controlPoint requires finite lat in [-90, 90]")
                if not (_is_finite_number(lon) and -180.0 <= float(lon) <= 180.0):
                    violations.append(f"{cid}: measured controlPoint requires finite lon in [-180, 180]")
                if elev is not None and not _is_finite_number(elev):
                    violations.append(f"{cid}: elevM must be null or finite number")
            else:
                if any(v is not None for v in (lat, lon, elev)):
                    violations.append(f"{cid}: pending_measurement must have null referenceWgs84 coordinates")

        _check_source_provenance(cid, cp.get("measurementSource"), status, violations)

    seen_bh_ids: set[str] = set()
    for bh in bhs:
        if not isinstance(bh, dict):
            violations.append("buildingHeights entry must be an object")
            continue
        bid = str(bh.get("id") or "").strip()
        if not bid:
            violations.append("buildingHeights entry missing id")
            continue
        if bid in seen_bh_ids:
            violations.append(f"duplicate buildingHeight id: {bid}")
        seen_bh_ids.add(bid)

        if not str(bh.get("osmId") or "").strip():
            violations.append(f"{bid}: missing osmId")
        status = bh.get("status")
        if status not in VALID_STATUSES:
            violations.append(f"{bid}: invalid status {status!r}")
            status = "pending_measurement"

        ref_h = bh.get("referenceHeightM")
        ref_wh = bh.get("referenceWingHeightM")
        if status == "measured":
            if not (_is_finite_number(ref_h) and float(ref_h) > 0.0):
                violations.append(f"{bid}: measured buildingHeight requires finite referenceHeightM > 0")
            if ref_wh is not None and not (_is_finite_number(ref_wh) and float(ref_wh) > 0.0):
                violations.append(f"{bid}: referenceWingHeightM must be null or > 0")
        else:
            if any(v is not None for v in (ref_h, ref_wh)):
                violations.append(f"{bid}: pending_measurement must have null referenceHeightM/referenceWingHeightM")

        _check_source_provenance(bid, bh.get("measurementSource"), status, violations)

    return {"valid": len(violations) == 0, "violations": violations}


def _select_building_corner(outer: list[list[float]], corner_selector: str) -> tuple[float, float] | None:
    if not outer or corner_selector not in _CORNER_DIR_XZ:
        return None
    dx_dir, dz_dir = _CORNER_DIR_XZ[corner_selector]
    cx = sum(float(p[0]) for p in outer) / len(outer)
    cz = sum(float(p[1]) for p in outer) / len(outer)
    best_pt: tuple[float, float] | None = None
    best_score = -float("inf")
    for p in outer:
        px, pz = float(p[0]), float(p[1])
        score = (px - cx) * dx_dir + (pz - cz) * dz_dir
        if score > best_score:
            best_score = score
            best_pt = (px, pz)
    return best_pt


def _find_road_intersection(
    road_a: dict[str, Any] | None,
    road_b: dict[str, Any] | None,
    tol_m: float = 0.5,
) -> tuple[float, float] | None:
    if not road_a or not road_b:
        return None
    pts_a = road_a.get("points") or []
    pts_b = road_b.get("points") or []
    best_dist = float("inf")
    best_mid: tuple[float, float] | None = None
    for pa in pts_a:
        ax, az = float(pa[0]), float(pa[1])
        for pb in pts_b:
            bx, bz = float(pb[0]), float(pb[1])
            d = math.hypot(ax - bx, az - bz)
            if d < best_dist:
                best_dist = d
                best_mid = (0.5 * (ax + bx), 0.5 * (az + bz))
    if best_mid is not None and best_dist <= tol_m:
        return best_mid
    return None


def _rmse(values: list[float]) -> float | None:
    if not values:
        return None
    return math.sqrt(sum(v * v for v in values) / len(values))


def evaluate_ground_truth(gt_path: Path, data_dir: Path) -> dict[str, Any]:
    gt = json.loads(Path(gt_path).read_text(encoding="utf-8"))
    validation = validate_ground_truth_schema(gt)

    data_dir = Path(data_dir)
    meta = json.loads((data_dir / "meta.json").read_text(encoding="utf-8"))
    osm = json.loads((data_dir / "campus_osm.json").read_text(encoding="utf-8"))
    colliders = json.loads((data_dir / "campus_colliders.json").read_text(encoding="utf-8"))
    raw_hm = (data_dir / str(meta.get("heightmapRawFile", "heightmap.raw"))).read_bytes()

    origin_lat = float(meta["originLat"])
    origin_lon = float(meta["originLon"])
    origin_elev = float(meta.get("originElevM", 0.0))

    bldg_by_id: dict[str, dict[str, Any]] = {str(b["id"]): b for b in colliders.get("buildings", [])}
    road_by_id: dict[str, dict[str, Any]] = {str(r["id"]): r for r in osm.get("roads", [])}

    cp_results: list[dict[str, Any]] = []
    horiz_errors: list[float] = []
    vert_errors: list[float] = []
    unresolved_targets: list[str] = []
    measured_cp_count = 0

    for cp in gt.get("controlPoints", []):
        if not isinstance(cp, dict):
            continue
        cid = str(cp.get("id", ""))
        kind = str(cp.get("kind", ""))
        status = str(cp.get("status", "pending_measurement"))
        match = cp.get("targetModelMatch") if isinstance(cp.get("targetModelMatch"), dict) else {}

        model_xz: tuple[float, float] | None = None
        if kind == "building_corner":
            b = bldg_by_id.get(str(match.get("osmId", "")))
            if b:
                model_xz = _select_building_corner(b.get("outer") or [], str(match.get("cornerSelector", "")))
        elif kind == "road_intersection":
            rids = match.get("osmRoadIds") or []
            if len(rids) == 2:
                model_xz = _find_road_intersection(road_by_id.get(str(rids[0])), road_by_id.get(str(rids[1])))

        if model_xz is None:
            unresolved_targets.append(cid)
            cp_results.append({
                "id": cid,
                "label": cp.get("label", ""),
                "kind": kind,
                "status": status,
                "targetResolved": False,
                "horizontalErrM": None,
                "verticalErrM": None,
            })
            continue

        mx, mz = model_xz
        my_rel = sample_heightmap_raw(meta, raw_hm, mx, mz)
        model_elev = origin_elev + my_rel

        row: dict[str, Any] = {
            "id": cid,
            "label": cp.get("label", ""),
            "kind": kind,
            "status": status,
            "targetResolved": True,
            "modelLocalXZ": [round(mx, 3), round(mz, 3)],
            "modelElevM": round(model_elev, 3),
            "dxM": None,
            "dzM": None,
            "horizontalErrM": None,
            "verticalErrM": None,
            "measurementSource": cp.get("measurementSource"),
        }

        if status == "measured" and validation["valid"]:
            ref = cp["referenceWgs84"]
            rlat = float(ref["lat"])
            rlon = float(ref["lon"])
            relev_raw = ref.get("elevM")
            relev = float(relev_raw) if _is_finite_number(relev_raw) else origin_elev
            rx, ry_rel, rz = wgs84_to_local_yup(rlat, rlon, origin_lat, origin_lon, relev, origin_elev)
            dx = mx - rx
            dz = mz - rz
            herr = math.hypot(dx, dz)
            row["dxM"] = round(dx, 4)
            row["dzM"] = round(dz, 4)
            row["horizontalErrM"] = round(herr, 4)
            horiz_errors.append(herr)
            measured_cp_count += 1
            if _is_finite_number(relev_raw):
                verr = model_elev - float(relev_raw)
                row["verticalErrM"] = round(verr, 4)
                vert_errors.append(verr)

        cp_results.append(row)

    bh_results: list[dict[str, Any]] = []
    height_errors: list[float] = []
    height_abs_errors: list[float] = []
    measured_bh_count = 0
    estimate_bh_count = 0

    for bh in gt.get("buildingHeights", []):
        if not isinstance(bh, dict):
            continue
        bid = str(bh.get("id", ""))
        osm_id = str(bh.get("osmId", ""))
        wing_id = bh.get("wingOsmId")
        status = str(bh.get("status", "pending_measurement"))

        b = bldg_by_id.get(osm_id)
        if b is None:
            unresolved_targets.append(bid)
            bh_results.append({
                "id": bid,
                "label": bh.get("label", ""),
                "osmId": osm_id,
                "status": status,
                "targetResolved": False,
                "absErrM": None,
            })
            continue

        wing_b = bldg_by_id.get(str(wing_id)) if wing_id else None
        model_h = float(b["heightM"])
        model_deck_h = round(float(b.get("deckY", b["roofY"])) - float(b["baseMaxY"]), 3)
        model_src = str(b.get("heightSource", "unknown"))
        is_est = _is_estimate_height_source(model_src)
        if is_est:
            estimate_bh_count += 1

        row = {
            "id": bid,
            "label": bh.get("label", ""),
            "osmId": osm_id,
            "wingOsmId": wing_id,
            "status": status,
            "targetResolved": True,
            "modelHeightM": round(model_h, 3),
            "modelDeckHeightM": model_deck_h,
            "modelWingHeightM": round(float(wing_b["heightM"]), 3) if wing_b else None,
            "modelHeightSource": model_src,
            "modelIsEstimate": is_est,
            "referenceHeightM": bh.get("referenceHeightM"),
            "signedErrM": None,
            "absErrM": None,
            "wingSignedErrM": None,
            "measurementSource": bh.get("measurementSource"),
        }

        if status == "measured" and validation["valid"]:
            ref_h = float(bh["referenceHeightM"])
            err = model_h - ref_h
            row["signedErrM"] = round(err, 4)
            row["absErrM"] = round(abs(err), 4)
            height_errors.append(err)
            height_abs_errors.append(abs(err))
            measured_bh_count += 1
            if bh.get("referenceWingHeightM") is not None and wing_b is not None:
                row["wingSignedErrM"] = round(float(wing_b["heightM"]) - float(bh["referenceWingHeightM"]), 4)

        bh_results.append(row)

    h_rmse = _rmse(horiz_errors)
    h_mean = (sum(horiz_errors) / len(horiz_errors)) if horiz_errors else None
    h_max = max(horiz_errors) if horiz_errors else None
    v_rmse = _rmse(vert_errors)
    bh_rmse = _rmse(height_errors)
    bh_mae = (sum(height_abs_errors) / len(height_abs_errors)) if height_abs_errors else None
    bh_max = max(height_abs_errors) if height_abs_errors else None

    if not validation["valid"]:
        acceptance_status = "FAIL_PROVENANCE"
    elif unresolved_targets:
        acceptance_status = "FAIL_UNRESOLVED_TARGETS"
    elif measured_cp_count == 0 and measured_bh_count == 0:
        acceptance_status = "INCOMPLETE_NO_GROUND_TRUTH"
    elif measured_cp_count < 15 or measured_bh_count < 10:
        acceptance_status = "INCOMPLETE_PARTIAL_GROUND_TRUTH"
    elif h_rmse is not None and bh_max is not None and h_rmse <= 1.0 and bh_max <= 1.0:
        acceptance_status = "PASS"
    else:
        acceptance_status = "FAIL_THRESHOLD"

    return {
        "schema": "supernova.rte_ground_truth_report",
        "schemaVersion": 1,
        "mapId": "RTE_KULLIYESI",
        "dataTier": gt.get("dataTier"),
        "terminology": "dijital ikiz" if gt.get("dataTier") in ("tier1_field_survey_gcp", "tier2_official_site_plan") else "coğrafi referanslı kampüs modeli",
        "validation": validation,
        "acceptanceStatus": acceptance_status,
        "acceptanceThresholdsM": {"horizontalRmseM": 1.0, "buildingHeightMaxErrorM": 1.0},
        "counts": {
            "totalControlPoints": len(cp_results),
            "measuredControlPoints": measured_cp_count,
            "pendingControlPoints": len(cp_results) - measured_cp_count,
            "totalBuildingHeights": len(bh_results),
            "measuredBuildingHeights": measured_bh_count,
            "pendingBuildingHeights": len(bh_results) - measured_bh_count,
            "estimateBuildingHeightsInModel": estimate_bh_count,
            "unresolvedTargetCount": len(unresolved_targets),
        },
        "unresolvedTargets": unresolved_targets,
        "metrics": {
            "horizontalRmseM": round(h_rmse, 4) if h_rmse is not None else None,
            "horizontalMeanErrM": round(h_mean, 4) if h_mean is not None else None,
            "horizontalMaxErrM": round(h_max, 4) if h_max is not None else None,
            "verticalRmseM": round(v_rmse, 4) if v_rmse is not None else None,
            "heightRmseM": round(bh_rmse, 4) if bh_rmse is not None else None,
            "heightMeanAbsErrM": round(bh_mae, 4) if bh_mae is not None else None,
            "heightMaxAbsErrM": round(bh_max, 4) if bh_max is not None else None,
        },
        "controlPoints": cp_results,
        "buildingHeights": bh_results,
    }


def _fmt_num(val: float | None, unit: str = "m") -> str:
    return f"{val:.3f} {unit}" if val is not None else "ölçülmedi"


def format_text_report(report: dict[str, Any]) -> str:
    c = report["counts"]
    m = report["metrics"]
    lines = [
        "=== RTE Külliyesi Ground Truth Hata Raporu (F1, v2.0) ===",
        f"Veri seviyesi   : {report['dataTier']} ({report['terminology']})",
        f"Kabul durumu    : {report['acceptanceStatus']}",
        f"Kontrol noktası : {c['measuredControlPoints']}/{c['totalControlPoints']} ölçüldü, {c['pendingControlPoints']} beklemede (eşik: >= 15, RMSE <= 1.0 m)",
        f"Bina yüksekliği : {c['measuredBuildingHeights']}/{c['totalBuildingHeights']} ölçüldü, {c['pendingBuildingHeights']} beklemede (modelde {c['estimateBuildingHeightsInModel']}/{c['totalBuildingHeights']} tahmin/ezilmiş; eşik: >= 10, max hata <= 1.0 m)",
        f"Eşleşmeyen hedef: {c['unresolvedTargetCount']}" + (f" ({', '.join(report['unresolvedTargets'])})" if report["unresolvedTargets"] else ""),
        f"Yatay RMSE      : {_fmt_num(m['horizontalRmseM'])} (ort: {_fmt_num(m['horizontalMeanErrM'])}, max: {_fmt_num(m['horizontalMaxErrM'])})",
        f"Düşey RMSE      : {_fmt_num(m['verticalRmseM'])}",
        f"Yükseklik hatası: RMSE={_fmt_num(m['heightRmseM'])}, MAE={_fmt_num(m['heightMeanAbsErrM'])}, Max={_fmt_num(m['heightMaxAbsErrM'])}",
    ]
    if report["validation"]["violations"]:
        lines.append("Doğrulama / Köken İhlalleri:")
        for v in report["validation"]["violations"]:
            lines.append(f"  - {v}")
    lines.append("\n--- Öncelikli Bina Yükseklikleri ---")
    for row in report["buildingHeights"]:
        tag = "tahmin/ezilmiş" if row.get("modelIsEstimate") else "osm_etiket"
        lines.append(
            f"  {row['id']:5s} | {row['osmId']:12s} | model={_fmt_num(row.get('modelHeightM'))} [{row.get('modelHeightSource')} / {tag}] "
            f"| ref={_fmt_num(row.get('referenceHeightM'))} | err={_fmt_num(row.get('absErrM'))} | {row['label']}"
        )
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Evaluate RTE Kulliyesi model against independent ground truth (F1).")
    parser.add_argument("--gt", type=Path, default=DEFAULT_GT_PATH, help="Path to ground_truth.json")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR, help="Path to maps/rte_kulliyesi directory")
    parser.add_argument("--json-out", type=Path, default=None, help="Optional path to write JSON report")
    parser.add_argument("--enforce-thresholds", action="store_true", help="Exit non-zero unless acceptanceStatus == PASS")
    args = parser.parse_args(argv)

    report = evaluate_ground_truth(args.gt, args.data_dir)
    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(format_text_report(report))

    if report["acceptanceStatus"] in ("FAIL_PROVENANCE", "FAIL_UNRESOLVED_TARGETS"):
        return 1
    if args.enforce_thresholds and report["acceptanceStatus"] != "PASS":
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
