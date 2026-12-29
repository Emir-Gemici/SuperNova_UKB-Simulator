#!/usr/bin/env python3
"""Build instanced environment details & Mosque silhouettes for RTE Campus (Step 11).

Reads Step 09 & Step 10 normalized offline files from ``maps/rte_kulliyesi/``:
  - meta.json, heightmap.raw, campus_osm.json
  - campus_colliders.json, campus_geometry_manifest.json, campus_landmarks.json

Produces (ready for WebGL2 ``drawElementsInstanced`` & Steps 01-04 / 08 shaders):
  - campus_instances.bin            (packed f32 instance transforms: [x,y,z,yawRad,scale,variant])
  - campus_instances_manifest.json  (byte offsets/counts for trees, lamps, hvac, skylights,
                                     cars, flagpoles, beacons, mosqueLights, gateCanopies)
  - campus_mosque_geom.bin          (procedural domes, drum, stepped semi-domes & minarets
                                     strictly built from real OSM MOSQUE footprints)
  - campus_mosque_manifest.json     (indexed batch descriptor, vertex layout = pos3_norm3_uv2_col3)

Zero fabricated names, coordinates, or buildings: if no ``MOSQUE`` building exists in real OSM
data, zero mosque meshes are emitted. Run ``--selftest`` to verify placement rules in a temp dir.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import struct
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_DATA_DIR = REPO_ROOT / "maps" / "rte_kulliyesi"

if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from build_rte_campus import (
    ROAD_WIDTHS_M,
    BatchBucket,
    TerrainSampler,
    check_point_collision,
    clean_ring,
    ensure_upward_outer,
    point_in_polygon_with_holes,
)

INSTANCE_FLOATS = 6  # [x, y, z, yawRad, scale, variant]


# ---------------------------------------------------------------------------
# 2D Distance & Clearance Helpers
# ---------------------------------------------------------------------------

def _dist_point_to_seg_2d(px: float, pz: float, ax: float, az: float, bx: float, bz: float) -> float:
    dx, dz = bx - ax, bz - az
    l2 = dx * dx + dz * dz
    if l2 < 1e-12:
        return math.hypot(px - ax, pz - az)
    t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / l2))
    return math.hypot(px - (ax + t * dx), pz - (az + t * dz))


def _is_near_road(px: float, pz: float, roads: list[dict[str, Any]], extra_margin_m: float = 2.0) -> bool:
    for rd in roads:
        pts = rd.get("points") or []
        hw = str(rd.get("highway", "service"))
        half_w = 0.5 * ROAD_WIDTHS_M.get(hw, 5.5) + extra_margin_m
        for i in range(len(pts) - 1):
            ax, az = float(pts[i][0]), float(pts[i][1])
            bx, bz = float(pts[i + 1][0]), float(pts[i + 1][1])
            if (
                px < min(ax, bx) - half_w or px > max(ax, bx) + half_w
                or pz < min(az, bz) - half_w or pz > max(az, bz) + half_w
            ):
                continue
            if _dist_point_to_seg_2d(px, pz, ax, az, bx, bz) <= half_w:
                return True
    return False


def _is_in_pitches(px: float, pz: float, pitches: list[dict[str, Any]]) -> bool:
    for feat in pitches:
        outer = clean_ring(feat.get("outer", []))
        if len(outer) < 3:
            continue
        inners = [clean_ring(hr) for hr in feat.get("inners", []) if len(clean_ring(hr)) >= 3]
        if point_in_polygon_with_holes(px, pz, outer, inners):
            return True
    return False


def _is_in_takeoff_corridor(px: float, pz: float, takeoff_pad: dict[str, Any] | None, half_width_m: float = 12.0, half_len_m: float = 42.0) -> bool:
    if not takeoff_pad:
        return False
    cx, cz = float(takeoff_pad["x"]), float(takeoff_pad["z"])
    hr = math.radians(float(takeoff_pad.get("headingDeg", 0.0)))
    fx, fz = math.sin(hr), -math.cos(hr)
    rx, rz = math.cos(hr), math.sin(hr)
    dx, dz = px - cx, pz - cz
    along = dx * fx + dz * fz
    cross = dx * rx + dz * rz
    return abs(along) <= half_len_m and abs(cross) <= half_width_m


# ---------------------------------------------------------------------------
# Principal Orientation & Mosque Silhouette Builder (Footprint-Proportional)
# ---------------------------------------------------------------------------

def _footprint_frame(outer: list[tuple[float, float]]) -> tuple[float, float, float, float, float]:
    """Return (cx, cz, yawRad, lenU, lenV) via 2D covariance PCA of footprint vertices."""
    cx = sum(p[0] for p in outer) / len(outer)
    cz = sum(p[1] for p in outer) / len(outer)
    sxx = sum((p[0] - cx) ** 2 for p in outer)
    szz = sum((p[1] - cz) ** 2 for p in outer)
    sxz = sum((p[0] - cx) * (p[1] - cz) for p in outer)
    theta = 0.5 * math.atan2(2.0 * sxz, sxx - szz)
    ux, uz = math.cos(theta), math.sin(theta)
    vx, vz = -uz, ux
    us = [(p[0] - cx) * ux + (p[1] - cz) * uz for p in outer]
    vs = [(p[0] - cx) * vx + (p[1] - cz) * vz for p in outer]
    return cx, cz, theta, max(us) - min(us), max(vs) - min(vs)


def _push_cylinder_or_cone(
    bkt: BatchBucket,
    cx: float, y0: float, y1: float, cz: float,
    r0: float, r1: float,
    segs: int,
    col: tuple[float, float, float],
    cap_top: bool = True,
) -> None:
    dr = r0 - r1
    dy = y1 - y0
    inv_len = 1.0 / max(math.hypot(dy, dr), 1e-6)
    ny_slope = dr * inv_len
    nr_slope = dy * inv_len
    for i in range(segs):
        a0 = (i / segs) * math.tau
        a1 = ((i + 1) / segs) * math.tau
        c0, s0 = math.cos(a0), math.sin(a0)
        c1, s1 = math.cos(a1), math.sin(a1)
        cm, sm = math.cos(0.5 * (a0 + a1)), math.sin(0.5 * (a0 + a1))
        exp_n = (cm * nr_slope, ny_slope, sm * nr_slope)
        p00 = (cx + c0 * r0, y0, cz + s0 * r0)
        p10 = (cx + c1 * r0, y0, cz + s1 * r0)
        p11 = (cx + c1 * r1, y1, cz + s1 * r1)
        p01 = (cx + c0 * r1, y1, cz + s0 * r1)
        u0, u1 = i / segs, (i + 1) / segs
        bkt.push_tri_checked(p00, p10, p11, (u0, 0.0), (u1, 0.0), (u1, 1.0), col, exp_n)
        if r1 > 1e-4:
            bkt.push_tri_checked(p00, p11, p01, (u0, 0.0), (u1, 1.0), (u0, 1.0), col, exp_n)
        if cap_top and r1 > 1e-4:
            bkt.push_tri_checked(
                (cx, y1, cz), p01, p11,
                (0.5, 0.5), (c0 * 0.5 + 0.5, s0 * 0.5 + 0.5), (c1 * 0.5 + 0.5, s1 * 0.5 + 0.5),
                col, (0.0, 1.0, 0.0),
            )


def _push_hemisphere_dome(
    bkt: BatchBucket,
    cx: float, base_y: float, cz: float,
    radius: float,
    stacks: int,
    slices: int,
    col: tuple[float, float, float],
    height_scale: float = 0.85,
) -> None:
    for st in range(stacks):
        phi0 = (st / stacks) * (math.pi * 0.5)
        phi1 = ((st + 1) / stacks) * (math.pi * 0.5)
        r0, y0 = math.cos(phi0) * radius, base_y + math.sin(phi0) * radius * height_scale
        r1, y1 = math.cos(phi1) * radius, base_y + math.sin(phi1) * radius * height_scale
        for sl in range(slices):
            a0 = (sl / slices) * math.tau
            a1 = ((sl + 1) / slices) * math.tau
            c0, s0 = math.cos(a0), math.sin(a0)
            c1, s1 = math.cos(a1), math.sin(a1)
            am = 0.5 * (a0 + a1)
            pm = 0.5 * (phi0 + phi1)
            exp_n = (math.cos(pm) * math.cos(am), math.sin(pm), math.cos(pm) * math.sin(am))
            p00 = (cx + c0 * r0, y0, cz + s0 * r0)
            p10 = (cx + c1 * r0, y0, cz + s1 * r0)
            p11 = (cx + c1 * r1, y1, cz + s1 * r1)
            p01 = (cx + c0 * r1, y1, cz + s0 * r1)
            bkt.push_tri_checked(p00, p10, p11, (0.0, 0.0), (1.0, 0.0), (1.0, 1.0), col, exp_n)
            if r1 > 1e-4:
                bkt.push_tri_checked(p00, p11, p01, (0.0, 0.0), (1.0, 1.0), (0.0, 1.0), col, exp_n)


def build_mosque_silhouettes(
    colliders: dict[str, Any],
) -> tuple[BatchBucket, list[list[float]], list[list[float]]]:
    """Generate footprint-proportional domes, kasnak drums, semi-domes & twin minarets."""
    stone_light = (0.85, 0.82, 0.75)
    stone_trim = (0.70, 0.66, 0.59)
    lead_dome = (0.47, 0.50, 0.55)
    gold_finial = (0.92, 0.74, 0.22)

    bkt = BatchBucket(0, 0, "MOSQUE_DETAILS")
    mosque_lights: list[list[float]] = []
    beacons: list[list[float]] = []

    for b in colliders.get("buildings", []):
        if b.get("preset") != "MOSQUE":
            continue
        outer = ensure_upward_outer(clean_ring(b.get("outer", [])))
        if len(outer) < 3:
            continue
        cx, cz, theta, len_u, len_v = _footprint_frame(outer)
        span = max(min(len_u, len_v), 8.0)
        roof_y = float(b["roofY"])
        base_min_y = float(b["baseMinY"]) - 2.0
        ux, uz = math.cos(theta), math.sin(theta)
        vx, vz = -uz, ux

        # Kasnak drum + main dome + alem finial
        drum_r = min(span * 0.36, 13.0)
        drum_h = max(drum_r * 0.30, 2.2)
        _push_cylinder_or_cone(bkt, cx, roof_y, roof_y + drum_h, cz, drum_r, drum_r * 0.98, 20, stone_trim)
        _push_hemisphere_dome(bkt, cx, roof_y + drum_h, cz, drum_r * 0.98, 8, 20, lead_dome, height_scale=0.82)
        apex_y = roof_y + drum_h + drum_r * 0.98 * 0.82
        _push_cylinder_or_cone(bkt, cx, apex_y, apex_y + 2.4, cz, 0.22, 0.05, 8, gold_finial)

        # Two stepped semi-domes along principal axis
        semi_r = drum_r * 0.54
        for side in (-1.0, 1.0):
            sx = cx + ux * side * (drum_r * 0.88)
            sz = cz + uz * side * (drum_r * 0.88)
            _push_hemisphere_dome(bkt, sx, roof_y + 0.3, sz, semi_r, 6, 14, lead_dome, height_scale=0.72)

        # Twin slender minarets placed near corners along transverse axis
        min_h = max(float(b["heightM"]) * 1.95, 28.0)
        min_top_y = roof_y + min_h * 0.78
        for side in (-1.0, 1.0):
            mx = cx + vx * side * (span * 0.44) + ux * (len_u * 0.32)
            mz = cz + vz * side * (span * 0.44) + uz * (len_u * 0.32)
            _push_cylinder_or_cone(bkt, mx, base_min_y, roof_y + 3.0, mz, 1.55, 1.35, 10, stone_trim)
            _push_cylinder_or_cone(bkt, mx, roof_y + 3.0, min_top_y, mz, 1.15, 0.92, 12, stone_light)
            # Şerefe balconies (two rings + emissive halo anchor)
            for frac in (0.58, 0.86):
                sy = roof_y + 3.0 + (min_top_y - (roof_y + 3.0)) * frac
                _push_cylinder_or_cone(bkt, mx, sy - 0.35, sy + 0.45, mz, 1.52, 1.62, 12, stone_trim)
                mosque_lights.append([round(mx, 3), round(sy + 0.6, 3), round(mz, 3), 0.0, 1.0, 0.0])
            # Conical lead cap (külah) + finial + aviation beacon
            _push_cylinder_or_cone(bkt, mx, min_top_y, min_top_y + 7.2, mz, 0.98, 0.06, 12, lead_dome, cap_top=False)
            _push_cylinder_or_cone(bkt, mx, min_top_y + 7.2, min_top_y + 8.6, mz, 0.14, 0.04, 8, gold_finial, cap_top=False)
            beacons.append([round(mx, 3), round(min_top_y + 8.75, 3), round(mz, 3), 0.0, 1.0, 1.0])

    return bkt, mosque_lights, beacons


# ---------------------------------------------------------------------------
# Instanced Props Placement (Trees, Lamps, HVAC, Skylights, Cars, Flags)
# ---------------------------------------------------------------------------

def build_campus_instances(
    meta: dict[str, Any],
    terrain: TerrainSampler,
    campus_osm: dict[str, Any],
    colliders: dict[str, Any],
    landmarks: list[dict[str, Any]],
    takeoff_pad: dict[str, Any] | None,
    seed: int = 20260911,
) -> dict[str, list[list[float]]]:
    rng = random.Random(seed)
    roads = campus_osm.get("roads", [])
    pitches = campus_osm.get("pitches", [])
    groups: dict[str, list[list[float]]] = {
        "trees": [],
        "lamps": [],
        "hvac": [],
        "skylights": [],
        "cars": [],
        "flagpoles": [],
        "beacons": [],
        "gateCanopies": [],
    }

    def can_place_tree(x: float, z: float) -> bool:
        y = terrain.get_height(x, z)
        if _is_in_takeoff_corridor(x, z, takeoff_pad, half_width_m=14.0, half_len_m=48.0):
            return False
        if _is_near_road(x, z, roads, extra_margin_m=2.2):
            return False
        if _is_in_pitches(x, z, pitches):
            return False
        if check_point_collision(colliders, x, y + 1.5, z, pad_m=2.5) is not None:
            return False
        return True

    # 1) Trees from OSM natural=tree nodes
    placed_trees_xy: list[tuple[float, float]] = []
    for t in campus_osm.get("trees", []):
        tx, tz = float(t["x"]), float(t["z"])
        if not can_place_tree(tx, tz):
            continue
        ty = terrain.get_height(tx, tz)
        groups["trees"].append([
            round(tx, 3), round(ty, 3), round(tz, 3),
            round(rng.uniform(0.0, math.tau), 3),
            round(rng.uniform(0.82, 1.32), 3),
            float(rng.randrange(3)),
        ])
        placed_trees_xy.append((tx, tz))

    # 2) Jittered Poisson-like trees inside natural=wood & leisure=park
    min_spacing = 8.5
    for grp_name in ("woods", "parks"):
        step = 9.0 if grp_name == "woods" else 13.5
        for feat in campus_osm.get(grp_name, []):
            outer = clean_ring(feat.get("outer", []))
            if len(outer) < 3:
                continue
            inners = [clean_ring(hr) for hr in feat.get("inners", []) if len(clean_ring(hr)) >= 3]
            xs = [p[0] for p in outer]
            zs = [p[1] for p in outer]
            z = min(zs) + step * 0.5
            while z < max(zs):
                x = min(xs) + step * 0.5
                while x < max(xs):
                    jx = x + rng.uniform(-0.35 * step, 0.35 * step)
                    jz = z + rng.uniform(-0.35 * step, 0.35 * step)
                    if point_in_polygon_with_holes(jx, jz, outer, inners) and can_place_tree(jx, jz):
                        too_close = any((jx - ox) ** 2 + (jz - oz) ** 2 < min_spacing ** 2 for (ox, oz) in placed_trees_xy[-120:])
                        if not too_close:
                            jy = terrain.get_height(jx, jz)
                            groups["trees"].append([
                                round(jx, 3), round(jy, 3), round(jz, 3),
                                round(rng.uniform(0.0, math.tau), 3),
                                round(rng.uniform(0.75, 1.35), 3),
                                float(rng.randrange(3)),
                            ])
                            placed_trees_xy.append((jx, jz))
                    x += step
                z += step

    # 3) Street / campus lamps every 27 m along roads
    lamp_spacing_m = 27.0
    for rd in roads:
        hw = str(rd.get("highway", ""))
        if hw in ("steps", "path"):
            continue
        pts = rd.get("points") or []
        if len(pts) < 2:
            continue
        half_w = 0.5 * ROAD_WIDTHS_M.get(hw, 5.5) + 1.2
        acc = lamp_spacing_m * 0.5
        for i in range(len(pts) - 1):
            ax, az = float(pts[i][0]), float(pts[i][1])
            bx, bz = float(pts[i + 1][0]), float(pts[i + 1][1])
            seg = math.hypot(bx - ax, bz - az)
            if seg < 1e-3:
                continue
            tx_d, tz_d = (bx - ax) / seg, (bz - az) / seg
            rx_d, rz_d = -tz_d, tx_d
            yaw = math.atan2(rx_d, rz_d)
            dist = acc
            while dist <= seg:
                lx = ax + tx_d * dist + rx_d * half_w
                lz = az + tz_d * dist + rz_d * half_w
                ly = terrain.get_height(lx, lz)
                if (
                    not _is_in_takeoff_corridor(lx, lz, takeoff_pad, half_width_m=9.0, half_len_m=36.0)
                    and check_point_collision(colliders, lx, ly + 2.0, lz, pad_m=1.0) is None
                ):
                    groups["lamps"].append([round(lx, 3), round(ly, 3), round(lz, 3), round(yaw, 3), 1.0, 0.0])
                dist += lamp_spacing_m
            acc = dist - seg

    # 4) Rooftop HVAC units, skylights & red aviation obstruction beacons
    for b in colliders.get("buildings", []):
        preset = b.get("preset", "SURROUNDING")
        roof_y = float(b["roofY"])
        h_m = float(b["heightM"])
        outer = clean_ring(b.get("outer", []))
        inners = [clean_ring(hr) for hr in b.get("inners", []) if len(clean_ring(hr)) >= 3]
        if len(outer) < 3:
            continue
        cx, cz, theta, len_u, len_v = _footprint_frame(outer)
        if preset in ("FACULTY_MODERN", "ADMIN_GLASS", "SPORTS") and len_u > 14.0 and len_v > 10.0:
            ux, uz = math.cos(theta), math.sin(theta)
            vx, vz = -uz, ux
            for du in (-0.28 * len_u, 0.0, 0.28 * len_u):
                for dv in (-0.20 * len_v, 0.20 * len_v):
                    px = cx + ux * du + vx * dv
                    pz = cz + uz * du + vz * dv
                    if point_in_polygon_with_holes(px, pz, outer, inners):
                        target = "skylights" if abs(du) < 1e-3 and preset == "ADMIN_GLASS" else "hvac"
                        groups[target].append([round(px, 3), round(roof_y, 3), round(pz, 3), round(theta, 3), 1.0, float(rng.randrange(2))])
        if h_m >= 18.0:
            # Corner/apex blinking red aviation warning beacons
            bx, bz = outer[0][0], outer[0][1]
            groups["beacons"].append([round(bx, 3), round(roof_y + 0.65, 3), round(bz, 3), 0.0, 1.0, 0.0])

    # 5) Low-poly parked cars inside real parking polygons (clear of takeoff corridor)
    for feat in campus_osm.get("parking", []):
        outer = clean_ring(feat.get("outer", []))
        if len(outer) < 3:
            continue
        inners = [clean_ring(hr) for hr in feat.get("inners", []) if len(clean_ring(hr)) >= 3]
        cx, cz, theta, _, _ = _footprint_frame(outer)
        xs = [p[0] for p in outer]
        zs = [p[1] for p in outer]
        placed = 0
        for _ in range(40):
            if placed >= 8:
                break
            px = rng.uniform(min(xs) + 3.0, max(xs) - 3.0)
            pz = rng.uniform(min(zs) + 3.0, max(zs) - 3.0)
            if not point_in_polygon_with_holes(px, pz, outer, inners):
                continue
            if _is_in_takeoff_corridor(px, pz, takeoff_pad, half_width_m=14.0, half_len_m=42.0):
                continue
            py = terrain.get_height(px, pz)
            groups["cars"].append([round(px, 3), round(py, 3), round(pz, 3), round(theta, 3), 1.0, float(rng.randrange(4))])
            placed += 1

    # 6) Flagpoles on main square & gate canopy anchors on real OSM GATE landmarks
    if campus_osm.get("squares"):
        sq = clean_ring(campus_osm["squares"][0].get("outer", []))
        if len(sq) >= 3:
            scx = sum(p[0] for p in sq) / len(sq)
            scz = sum(p[1] for p in sq) / len(sq)
            for off in (-4.0, 0.0, 4.0):
                fx, fz = scx + off, scz
                groups["flagpoles"].append([round(fx, 3), round(terrain.get_height(fx, fz), 3), round(fz, 3), 0.0, 1.0, 0.0 if off != 0.0 else 1.0])

    for lm in landmarks:
        lm_name = str(lm.get("name") or "").lower()
        if lm.get("preset") == "GATE" or any(k in lm_name for k in ("kapı", "kapi", "giriş", "giris", "gate", "nizamiye")):
            gx, gz = float(lm["x"]), float(lm["z"])
            groups["gateCanopies"].append([round(gx, 3), round(terrain.get_height(gx, gz), 3), round(gz, 3), 0.0, 1.0, 0.0])

    return groups


def build_rte_details(data_dir: Path, seed: int = 20260911) -> dict[str, Any]:
    req = ("meta.json", "heightmap.raw", "campus_osm.json", "campus_colliders.json", "campus_geometry_manifest.json", "campus_landmarks.json")
    for name in req:
        p = data_dir / name
        if not p.exists():
            raise FileNotFoundError(f"Eksik giriş dosyası: {p}. Önce fetch_rte_kulliyesi.py ve build_rte_campus.py çalıştırın.")

    meta = json.loads((data_dir / "meta.json").read_text(encoding="utf-8"))
    campus_osm = json.loads((data_dir / "campus_osm.json").read_text(encoding="utf-8"))
    colliders = json.loads((data_dir / "campus_colliders.json").read_text(encoding="utf-8"))
    geom_manifest = json.loads((data_dir / "campus_geometry_manifest.json").read_text(encoding="utf-8"))
    landmarks = json.loads((data_dir / "campus_landmarks.json").read_text(encoding="utf-8")).get("landmarks", [])
    w, h = int(meta["gridWidth"]), int(meta["gridHeight"])
    heights = np.frombuffer((data_dir / "heightmap.raw").read_bytes(), dtype="<f4").reshape((h, w))
    terrain = TerrainSampler(meta, heights)

    mosque_bkt, mosque_lights, mosque_beacons = build_mosque_silhouettes(colliders)
    inst_groups = build_campus_instances(
        meta, terrain, campus_osm, colliders, landmarks, geom_manifest.get("takeoffPad"), seed=seed
    )
    inst_groups["mosqueLights"] = mosque_lights
    inst_groups["beacons"].extend(mosque_beacons)

    # Pack instance binary
    inst_bytes = bytearray()
    inst_meta: dict[str, dict[str, int]] = {}
    for key, rows in inst_groups.items():
        off = len(inst_bytes)
        if rows:
            inst_bytes.extend(np.array(rows, dtype="<f4").tobytes())
        inst_meta[key] = {"offsetBytes": off, "count": len(rows), "strideFloats": INSTANCE_FLOATS}

    (data_dir / "campus_instances.bin").write_bytes(bytes(inst_bytes))
    manifest = {
        "schema": "supernova.campus_instances",
        "schemaVersion": 1,
        "mapId": meta.get("mapId", "RTE_KULLIYESI"),
        "binaryFile": "campus_instances.bin",
        "layout": "x_y_z_yawRad_scale_variant_f32le",
        "groups": inst_meta,
    }
    (data_dir / "campus_instances_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    # Pack mosque silhouette binary
    mb = bytearray()
    v_off = 0
    if mosque_bkt.indices:
        mb.extend(np.array(mosque_bkt.verts, dtype="<f4").tobytes())
    i_off = len(mb)
    if mosque_bkt.indices:
        mb.extend(np.array(mosque_bkt.indices, dtype="<u4").tobytes())
    (data_dir / "campus_mosque_geom.bin").write_bytes(bytes(mb))
    mosque_manifest = {
        "schema": "supernova.campus_mosque",
        "schemaVersion": 1,
        "binaryFile": "campus_mosque_geom.bin",
        "vertexOffsetBytes": v_off,
        "vertexCount": len(mosque_bkt.verts) // 11,
        "indexOffsetBytes": i_off,
        "indexCount": len(mosque_bkt.indices),
        "triCount": len(mosque_bkt.indices) // 3,
    }
    (data_dir / "campus_mosque_manifest.json").write_text(json.dumps(mosque_manifest, indent=2), encoding="utf-8")
    return {"instances": inst_meta, "mosqueTris": mosque_manifest["triCount"]}


def run_selftest() -> int:
    """Verify placement invariants (no trees in road/building/pitch/takeoff, mosque winding, etc.)."""
    from build_rte_campus import build_campus_geometry

    with tempfile.TemporaryDirectory(prefix="rte_details_selftest_") as td:
        tmp = Path(td)
        w, h, step = 41, 41, 5.0
        heights = np.zeros((h, w), dtype="<f4")
        for r in range(h):
            for c in range(w):
                heights[r, c] = 0.05 * (-(-100.0 + r * step))
        (tmp / "heightmap.raw").write_bytes(heights.tobytes())
        meta = {
            "mapId": "SELFTEST",
            "boundsLocalM": {"xMin": -100.0, "xMax": 100.0, "zMin": -100.0, "zMax": 100.0},
            "sizeXM": 200.0, "sizeZM": 200.0, "gridWidth": w, "gridHeight": h, "gridStepM": step,
        }
        (tmp / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
        osm_fixture = {
            "buildings": [
                {
                    "id": "r1", "name": "Mühendislik Fakültesi", "buildingType": "university",
                    "heightM": None, "heightSource": "levels", "levels": 5,
                    "outer": [[-60, -60], [-60, -20], [-20, -20], [-20, -60]],
                    "inners": [[[-50, -50], [-30, -50], [-30, -30], [-50, -30]]],
                },
                {
                    "id": "w2", "name": "Külliye Camii", "buildingType": "mosque",
                    "heightM": 18.0, "heightSource": "tag", "levels": None,
                    "outer": [[20, -40], [20, -10], [50, -10], [50, -40]],
                    "inners": [],
                },
            ],
            "roads": [{"id": "hw1", "highway": "primary", "points": [[-90, 10], [90, 10]]}],
            "parking": [{"id": "pk1", "outer": [[-70, 35], [-70, 80], [70, 80], [70, 35]], "inners": []}],
            "squares": [{"id": "sq1", "outer": [[-10, -45], [-10, -10], [15, -10], [15, -45]], "inners": []}],
            "pitches": [{"id": "pt1", "outer": [[55, -80], [55, -45], [85, -45], [85, -80]], "inners": []}],
            "woods": [{"id": "wd1", "outer": [[-95, -95], [-95, 95], [95, 95], [95, -95]], "inners": []}],
            "parks": [],
            "trees": [{"id": "t_bad", "x": 0.0, "z": 10.0}],  # intentionally inside road -> must be rejected!
            "pois": [{"id": "g1", "name": "Ana Giriş Kapısı", "category": "amenity", "x": 0.0, "z": 90.0}],
        }
        (tmp / "campus_osm.json").write_text(json.dumps(osm_fixture, ensure_ascii=False), encoding="utf-8")
        gm = build_campus_geometry(tmp)
        res = build_rte_details(tmp)

        col = json.loads((tmp / "campus_colliders.json").read_text(encoding="utf-8"))
        im = json.loads((tmp / "campus_instances_manifest.json").read_text(encoding="utf-8"))
        ib = (tmp / "campus_instances.bin").read_bytes()
        tg = im["groups"]["trees"]
        trees = np.frombuffer(ib, dtype="<f4", count=tg["count"] * 6, offset=tg["offsetBytes"]).reshape((-1, 6))
        assert tg["count"] > 0
        for row in trees:
            tx, ty, tz = float(row[0]), float(row[1]), float(row[2])
            assert not _is_near_road(tx, tz, osm_fixture["roads"], 1.5), f"Tree inside road: {(tx, tz)}"
            assert not _is_in_pitches(tx, tz, osm_fixture["pitches"]), f"Tree inside pitch: {(tx, tz)}"
            assert not _is_in_takeoff_corridor(tx, tz, gm["takeoffPad"], 12.0, 42.0), f"Tree in takeoff corridor: {(tx, tz)}"
            assert check_point_collision(col, tx, ty + 1.5, tz, pad_m=1.5) is None, f"Tree inside building: {(tx, tz)}"

        # Mosque silhouette normals check
        mm = json.loads((tmp / "campus_mosque_manifest.json").read_text(encoding="utf-8"))
        mb = (tmp / "campus_mosque_geom.bin").read_bytes()
        assert mm["triCount"] > 100
        va = np.frombuffer(mb, dtype="<f4", count=mm["vertexCount"] * 11, offset=mm["vertexOffsetBytes"]).reshape((-1, 11))
        ia = np.frombuffer(mb, dtype="<u4", count=mm["indexCount"], offset=mm["indexOffsetBytes"]).reshape((-1, 3))
        for t in ia:
            p0, p1, p2 = va[t[0], :3], va[t[1], :3], va[t[2], :3]
            fn = np.cross(p1 - p0, p2 - p0)
            fn /= max(float(np.linalg.norm(fn)), 1e-8)
            assert float(np.dot(fn, va[t[0], 3:6])) > 0.99

        # HVAC must never be placed inside courtyard hole of r1 ([-50..-30, -50..-30])
        hg = im["groups"]["hvac"]
        if hg["count"] > 0:
            hvacs = np.frombuffer(ib, dtype="<f4", count=hg["count"] * 6, offset=hg["offsetBytes"]).reshape((-1, 6))
            for row in hvacs:
                hx, hz = float(row[0]), float(row[2])
                assert not (-50.0 < hx < -30.0 and -50.0 < hz < -30.0), f"HVAC in courtyard hole: {(hx, hz)}"

        assert im["groups"]["lamps"]["count"] >= 4
        assert im["groups"]["beacons"]["count"] >= 2
        assert im["groups"]["gateCanopies"]["count"] == 1
        assert im["groups"]["flagpoles"]["count"] == 3
        print("DETAILS_SELFTEST_OK:", json.dumps({k: v["count"] for k, v in res["instances"].items()} | {"mosqueTris": res["mosqueTris"]}))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build instanced RTE Campus props & mosque silhouettes.")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    parser.add_argument("--seed", type=int, default=20260911)
    parser.add_argument("--selftest", action="store_true")
    args = parser.parse_args(argv)
    if args.selftest:
        return run_selftest()
    res = build_rte_details(args.data_dir.resolve(), seed=int(args.seed))
    print(f"[TAMAM] {args.data_dir}")
    print("  Instance sayıları:", json.dumps({k: v["count"] for k, v in res["instances"].items()}))
    print(f"  Cami silueti: {res['mosqueTris']} üçgen")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
