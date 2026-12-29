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
from PIL import Image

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
    point_in_ring_2d,
    write_rte_data_manifest,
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


def _min_dist_to_ring_edges(
    px: float,
    pz: float,
    outer: list[tuple[float, float]],
    inners: list[list[tuple[float, float]]],
) -> float:
    best = float("inf")
    for ring in (outer, *inners):
        n = len(ring)
        for i in range(n):
            ax, az = ring[i]
            bx, bz = ring[(i + 1) % n]
            d = _dist_point_to_seg_2d(px, pz, ax, az, bx, bz)
            if d < best:
                best = d
    return best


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
    smooth: bool = True,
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
        p00 = (cx + c0 * r0, y0, cz + s0 * r0)
        p10 = (cx + c1 * r0, y0, cz + s1 * r0)
        p11 = (cx + c1 * r1, y1, cz + s1 * r1)
        p01 = (cx + c0 * r1, y1, cz + s0 * r1)
        u0, u1 = i / segs, (i + 1) / segs
        if smooth:
            n0 = (c0 * nr_slope, ny_slope, s0 * nr_slope)
            n1 = (c1 * nr_slope, ny_slope, s1 * nr_slope)
            bkt.push_tri_smooth(p00, p10, p11, n0, n1, n1, (u0, 0.0), (u1, 0.0), (u1, 1.0), col)
            if r1 > 1e-4:
                bkt.push_tri_smooth(p00, p11, p01, n0, n1, n0, (u0, 0.0), (u1, 1.0), (u0, 1.0), col)
        else:
            cm, sm = math.cos(0.5 * (a0 + a1)), math.sin(0.5 * (a0 + a1))
            exp_n = (cm * nr_slope, ny_slope, sm * nr_slope)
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
    def _dome_normal(phi: float, ang: float) -> tuple[float, float, float]:
        # Exact outward normal for oblate ellipsoid (r = cos(phi)*R, y = sin(phi)*R*height_scale)
        cp = math.cos(phi)
        sp = math.sin(phi)
        nx = cp * math.cos(ang) * height_scale
        nz = cp * math.sin(ang) * height_scale
        ny = sp
        nl = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
        return (nx / nl, ny / nl, nz / nl)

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
            p00 = (cx + c0 * r0, y0, cz + s0 * r0)
            p10 = (cx + c1 * r0, y0, cz + s1 * r0)
            p11 = (cx + c1 * r1, y1, cz + s1 * r1)
            p01 = (cx + c0 * r1, y1, cz + s0 * r1)
            n00 = _dome_normal(phi0, a0)
            n10 = _dome_normal(phi0, a1)
            n11 = _dome_normal(phi1, a1)
            n01 = _dome_normal(phi1, a0)
            bkt.push_tri_smooth(p00, p10, p11, n00, n10, n11, (0.0, 0.0), (1.0, 0.0), (1.0, 1.0), col)
            if r1 > 1e-4:
                bkt.push_tri_smooth(p00, p11, p01, n00, n11, n01, (0.0, 0.0), (1.0, 1.0), (0.0, 1.0), col)


def build_obstacle_spatial_hash(
    obstacles: list[dict[str, Any]],
    cell_size_m: float = 32.0,
) -> dict[str, list[int]]:
    grid: dict[str, list[int]] = {}
    for idx, obs in enumerate(obstacles):
        ox, oz, r = float(obs["x"]), float(obs["z"]), float(obs["radiusM"])
        cx0 = math.floor((ox - r) / cell_size_m)
        cx1 = math.floor((ox + r) / cell_size_m)
        cz0 = math.floor((oz - r) / cell_size_m)
        cz1 = math.floor((oz + r) / cell_size_m)
        for cz in range(cz0, cz1 + 1):
            for cx in range(cx0, cx1 + 1):
                key = f"{cx},{cz}"
                grid.setdefault(key, []).append(idx)
    return grid


def build_mosque_silhouettes(
    colliders: dict[str, Any],
) -> tuple[BatchBucket, list[list[float]], list[list[float]], list[dict[str, Any]]]:
    """Generate footprint-proportional domes, kasnak drums, semi-domes & twin minarets."""
    stone_light = (0.85, 0.82, 0.75)
    stone_trim = (0.70, 0.66, 0.59)
    lead_dome = (0.47, 0.50, 0.55)
    gold_finial = (0.92, 0.74, 0.22)

    bkt = BatchBucket(0, 0, "MOSQUE_DETAILS")
    mosque_lights: list[list[float]] = []
    beacons: list[list[float]] = []
    obstacles: list[dict[str, Any]] = []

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

        # Monumental Külliye Camii (injected inside real OSM parcel w1554439698)
        role = str(b.get("role") or "STANDARD")
        if role == "MOSQUE_AVLU":
            # Open courtyard arcade: central octagonal şadırvan inside hole + 4 low corner portico cupolas
            inner_rings = b.get("inners") or []
            if inner_rings:
                ir = ensure_upward_outer(clean_ring(inner_rings[0]))
                scx = sum(p[0] for p in ir) / len(ir)
                scz = sum(p[1] for p in ir) / len(ir)
                sy0 = float(b["baseMaxY"])
                _push_cylinder_or_cone(bkt, scx, sy0 - 0.5, sy0 + 1.1, scz, 3.4, 3.2, 8, stone_trim, smooth=False)
                _push_cylinder_or_cone(bkt, scx, sy0 + 1.1, sy0 + 4.0, scz, 3.0, 2.9, 8, stone_light, smooth=False)
                _push_hemisphere_dome(bkt, scx, sy0 + 4.0, scz, 3.7, 8, 20, lead_dome, height_scale=0.68)
                _push_cylinder_or_cone(bkt, scx, sy0 + 6.5, sy0 + 7.5, scz, 0.14, 0.04, 8, gold_finial, cap_top=False)
                obstacles.append({
                    "id": f"{b.get('id')}_sadirvan",
                    "kind": "mosque_sadirvan",
                    "name": "Şadırvan",
                    "x": round(scx, 3),
                    "z": round(scz, 3),
                    "radiusM": 3.4,
                    "minY": round(sy0 - 0.5, 3),
                    "maxY": round(sy0 + 7.5, 3),
                })
            for su in (-0.36 * len_u, 0.36 * len_u):
                for sv in (-0.38 * len_v, 0.38 * len_v):
                    px = cx + ux * su + vx * sv
                    pz = cz + uz * su + vz * sv
                    _push_hemisphere_dome(bkt, px, roof_y + 0.15, pz, 2.6, 8, 18, lead_dome, height_scale=0.72)
            continue

        if role == "MOSQUE_HARIM":
            # Monumental Ottoman-Seljuk main dome (R=12.5 m) on tall windowed drum + 4 semi-domes + 4 corner cupolas + 4x 54 m minarets
            drum_r = 12.5
            drum_h = 4.2
            _push_cylinder_or_cone(bkt, cx, roof_y, roof_y + drum_h, cz, drum_r, drum_r * 0.985, 40, stone_light)
            _push_cylinder_or_cone(bkt, cx, roof_y + drum_h - 0.35, roof_y + drum_h + 0.15, cz, drum_r * 1.01, drum_r * 1.01, 40, stone_trim)
            _push_hemisphere_dome(bkt, cx, roof_y + drum_h, cz, drum_r * 0.985, 14, 40, lead_dome, height_scale=0.84)
            apex_y = roof_y + drum_h + drum_r * 0.985 * 0.84
            _push_cylinder_or_cone(bkt, cx, apex_y, apex_y + 3.2, cz, 0.24, 0.06, 12, gold_finial, cap_top=False)
            obstacles.append({
                "id": f"{b.get('id')}_dome",
                "kind": "mosque_dome",
                "name": str(b.get("name") or "Külliye Camii Kubbesi"),
                "x": round(cx, 3),
                "z": round(cz, 3),
                "radiusM": round(drum_r, 3),
                "minY": round(roof_y, 3),
                "maxY": round(apex_y + 3.2, 3),
            })
            # 4 stepped semi-domes (front/back/left/right)
            semi_r = 6.2
            for dx_s, dz_s in ((ux, uz), (-ux, -uz), (vx, vz), (-vx, -vz)):
                sx = cx + dx_s * 10.6
                sz = cz + dz_s * 10.6
                _push_hemisphere_dome(bkt, sx, roof_y + 0.35, sz, semi_r, 10, 24, lead_dome, height_scale=0.72)
            # 4 smaller corner cupolas
            for su in (-1.0, 1.0):
                for sv in (-1.0, 1.0):
                    px = cx + ux * (su * 12.2) + vx * (sv * 15.8)
                    pz = cz + uz * (su * 12.2) + vz * (sv * 15.8)
                    _push_hemisphere_dome(bkt, px, roof_y + 0.25, pz, 3.2, 8, 18, lead_dome, height_scale=0.78)
            # 4 slender 54 m limestone minarets with double şerefeler + conical lead caps + colliders
            # Orient corner offsets strictly relative to OBB axes (half_u ~ 27 m width, half_v ~ 20 m depth)
            min_total_h = 54.0
            cap_h = 8.8
            finial_h = 2.0
            base_ground_y = float(b["baseMaxY"])
            min_top_y = base_ground_y + min_total_h - cap_h - finial_h
            u_off = max(len_u * 0.5 - 2.3, 12.0)
            v_off = max(len_v * 0.5 - 2.3, 12.0)
            r_base, r_shaft = 1.65, 1.15
            for idx_m, (su, sv) in enumerate(((-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0))):
                mx = cx + ux * (su * u_off) + vx * (sv * v_off)
                mz = cz + uz * (su * u_off) + vz * (sv * v_off)
                _push_cylinder_or_cone(bkt, mx, base_min_y, roof_y + 3.2, mz, r_base, r_base * 0.86, 16, stone_trim)
                _push_cylinder_or_cone(bkt, mx, roof_y + 3.2, min_top_y, mz, r_shaft, r_shaft * 0.78, 20, stone_light)
                for frac in (0.48, 0.79):
                    sy = roof_y + 3.2 + (min_top_y - (roof_y + 3.2)) * frac
                    _push_cylinder_or_cone(bkt, mx, sy - 0.35, sy + 0.45, mz, r_shaft * 1.38, r_shaft * 1.48, 20, stone_trim)
                    mosque_lights.append([round(mx, 3), round(sy + 0.65, 3), round(mz, 3), 0.0, 1.0, 0.0])
                _push_cylinder_or_cone(bkt, mx, min_top_y, min_top_y + cap_h, mz, r_shaft * 0.84, 0.07, 20, lead_dome, cap_top=False)
                _push_cylinder_or_cone(bkt, mx, min_top_y + cap_h, min_top_y + cap_h + finial_h, mz, 0.14, 0.04, 12, gold_finial, cap_top=False)
                beacons.append([round(mx, 3), round(min_top_y + cap_h + finial_h + 0.25, 3), round(mz, 3), 0.0, 1.0, 1.0])
                obstacles.append({
                    "id": f"{b.get('id')}_minaret_{idx_m + 1}",
                    "kind": "mosque_minaret",
                    "name": f"Külliye Camii Minaresi {idx_m + 1}",
                    "x": round(mx, 3),
                    "z": round(mz, 3),
                    "radiusM": round(max(r_base, r_shaft * 1.15), 3),
                    "minY": round(base_min_y, 3),
                    "maxY": round(min_top_y + cap_h + finial_h, 3),
                })
            continue

        # Kasnak drum + main dome + alem finial (standard OSM mosques & Mescit)
        h_m = float(b["heightM"])
        is_small_mescit = h_m <= 10.5 or span < 14.0
        drum_r = min(span * 0.34, 5.2 if is_small_mescit else 11.5)
        drum_h = max(drum_r * 0.28, 1.4 if is_small_mescit else 2.2)
        _push_cylinder_or_cone(bkt, cx, roof_y, roof_y + drum_h, cz, drum_r, drum_r * 0.98, 20, stone_trim)
        _push_hemisphere_dome(bkt, cx, roof_y + drum_h, cz, drum_r * 0.98, 8, 20, lead_dome, height_scale=0.80)
        apex_y = roof_y + drum_h + drum_r * 0.98 * 0.80
        _push_cylinder_or_cone(bkt, cx, apex_y, apex_y + (1.5 if is_small_mescit else 2.2), cz, 0.18, 0.05, 8, gold_finial)
        obstacles.append({
            "id": f"{b.get('id')}_dome",
            "kind": "mosque_dome",
            "name": str(b.get("name") or "Cami Kubbesi"),
            "x": round(cx, 3),
            "z": round(cz, 3),
            "radiusM": round(drum_r, 3),
            "minY": round(roof_y, 3),
            "maxY": round(apex_y + (1.5 if is_small_mescit else 2.2), 3),
        })

        if not is_small_mescit:
            # Two stepped semi-domes along principal axis for full mosques
            semi_r = drum_r * 0.52
            for side in (-1.0, 1.0):
                sx = cx + ux * side * (drum_r * 0.86)
                sz = cz + uz * side * (drum_r * 0.86)
                _push_hemisphere_dome(bkt, sx, roof_y + 0.3, sz, semi_r, 6, 14, lead_dome, height_scale=0.72)

        # Proportional minarets: 1 slender minaret for small Mescit, twin proportional for full mosques
        if is_small_mescit:
            min_h = max(h_m * 1.6, 15.0)
            sides = (1.0,)
            r_base, r_shaft, cap_h = 0.95, 0.72, 4.2
        else:
            min_h = min(max(h_m * 1.65, 22.0), 32.0)
            sides = (-1.0, 1.0)
            r_base, r_shaft, cap_h = 1.40, 1.02, 6.4
        min_top_y = roof_y + max(min_h * 0.76, 6.0)
        for side in sides:
            mx = cx + vx * side * (span * 0.44) + ux * (len_u * 0.32)
            mz = cz + vz * side * (span * 0.44) + uz * (len_u * 0.32)
            _push_cylinder_or_cone(bkt, mx, base_min_y, roof_y + 2.5, mz, r_base, r_base * 0.88, 10, stone_trim)
            _push_cylinder_or_cone(bkt, mx, roof_y + 2.5, min_top_y, mz, r_shaft, r_shaft * 0.80, 12, stone_light)
            balcony_fracs = (0.72,) if is_small_mescit else (0.55, 0.84)
            for frac in balcony_fracs:
                sy = roof_y + 2.5 + (min_top_y - (roof_y + 2.5)) * frac
                _push_cylinder_or_cone(bkt, mx, sy - 0.30, sy + 0.40, mz, r_shaft * 1.32, r_shaft * 1.40, 12, stone_trim)
                mosque_lights.append([round(mx, 3), round(sy + 0.55, 3), round(mz, 3), 0.0, 1.0, 0.0])
            # Conical lead cap (külah) + finial + aviation beacon
            _push_cylinder_or_cone(bkt, mx, min_top_y, min_top_y + cap_h, mz, r_shaft * 0.85, 0.06, 12, lead_dome, cap_top=False)
            _push_cylinder_or_cone(bkt, mx, min_top_y + cap_h, min_top_y + cap_h + 1.2, mz, 0.12, 0.04, 8, gold_finial, cap_top=False)
            beacons.append([round(mx, 3), round(min_top_y + cap_h + 1.35, 3), round(mz, 3), 0.0, 1.0, 1.0])
            obstacles.append({
                "id": f"{b.get('id')}_minaret_{'L' if side < 0 else 'R'}",
                "kind": "mosque_minaret",
                "name": str(b.get("name") or "Minare"),
                "x": round(mx, 3),
                "z": round(mz, 3),
                "radiusM": round(max(r_base, r_shaft * 1.15), 3),
                "minY": round(base_min_y, 3),
                "maxY": round(min_top_y + cap_h + 1.2, 3),
            })

    return bkt, mosque_lights, beacons, obstacles


# ---------------------------------------------------------------------------
# Instanced Props Placement (Trees, Lamps, HVAC, Skylights, Cars, Flags)
# ---------------------------------------------------------------------------

def _sample_ortho_rgb(
    ortho_arr: np.ndarray | None,
    meta: dict[str, Any],
    x: float,
    z: float,
) -> tuple[float, float, float] | None:
    if ortho_arr is None:
        return None
    oh, ow = ortho_arr.shape[:2]
    b = meta["boundsLocalM"]
    x_min, x_max = float(b["xMin"]), float(b["xMax"])
    z_min, z_max = float(b["zMin"]), float(b["zMax"])
    u = int(round((x - x_min) / max(x_max - x_min, 1e-6) * (ow - 1)))
    v = int(round((z - z_min) / max(z_max - z_min, 1e-6) * (oh - 1)))
    if not (0 <= u < ow and 0 <= v < oh):
        return None
    px = ortho_arr[v, u]
    return float(px[0]), float(px[1]), float(px[2])


def build_campus_instances(
    meta: dict[str, Any],
    terrain: TerrainSampler,
    campus_osm: dict[str, Any],
    colliders: dict[str, Any],
    landmarks: list[dict[str, Any]],
    takeoff_pad: dict[str, Any] | None,
    seed: int = 20260911,
    ortho_arr: np.ndarray | None = None,
    roof_sign_centers: list[tuple[float, float]] | None = None,
) -> dict[str, list[list[float]]]:
    rng = random.Random(seed)
    roof_sign_centers = roof_sign_centers or []
    roads = campus_osm.get("roads", [])
    pitches = campus_osm.get("pitches", [])
    parkings = campus_osm.get("parking", [])
    squares = campus_osm.get("squares", [])
    gardens = campus_osm.get("gardens", [])
    main_bnd = ensure_upward_outer(clean_ring(campus_osm.get("campusBoundary", [])))
    health_bnd = ensure_upward_outer(clean_ring(campus_osm.get("healthCampusBoundary", [])))
    has_main_bnd = len(main_bnd) >= 3
    has_health_bnd = len(health_bnd) >= 3
    max_total_trees = 9500

    groups: dict[str, list[list[float]]] = {
        "trees": [],
        "treesConifer": [],
        "treesPurple": [],
        "lamps": [],
        "hvac": [],
        "skylights": [],
        "solarRacks": [],
        "cars": [],
        "flagpoles": [],
        "beacons": [],
        "gateCanopies": [],
        "towerCranes": [],
    }

    # Spatial hash for O(1) organic Poisson spacing checks
    tree_cell = 10.0
    tree_grid: dict[tuple[int, int], list[tuple[float, float]]] = {}

    def _total_trees() -> int:
        return len(groups["trees"]) + len(groups["treesConifer"]) + len(groups["treesPurple"])

    def _register_tree(x: float, z: float, scale: float, variant: float, conifer: bool = False, purple: bool = False) -> None:
        ty = terrain.get_height(x, z)
        if purple:
            target_key = "treesPurple"
            eff_scale = rng.uniform(0.68, 1.05)
        elif conifer:
            target_key = "treesConifer"
            eff_scale = rng.uniform(0.90, 1.45)
        else:
            target_key = "trees"
            eff_scale = scale
        groups[target_key].append([
            round(x, 3), round(ty, 3), round(z, 3),
            round(rng.uniform(0.0, math.tau), 3),
            round(eff_scale, 3),
            float(variant),
        ])
        key = (int(math.floor(x / tree_cell)), int(math.floor(z / tree_cell)))
        tree_grid.setdefault(key, []).append((x, z))

    def _too_close_tree(x: float, z: float, min_dist: float) -> bool:
        md2 = min_dist * min_dist
        cx = int(math.floor(x / tree_cell))
        cz = int(math.floor(z / tree_cell))
        rad = int(math.ceil(min_dist / tree_cell))
        for dz in range(-rad, rad + 1):
            for dx in range(-rad, rad + 1):
                for ox, oz in tree_grid.get((cx + dx, cz + dz), ()):
                    if (x - ox) * (x - ox) + (z - oz) * (z - oz) < md2:
                        return True
        return False

    def _in_poly_list(px: float, pz: float, feats: list[dict[str, Any]]) -> bool:
        for feat in feats:
            outer = clean_ring(feat.get("outer", []))
            if len(outer) < 3:
                continue
            inners = [clean_ring(hr) for hr in feat.get("inners", []) if len(clean_ring(hr)) >= 3]
            if point_in_polygon_with_holes(px, pz, outer, inners):
                return True
        return False

    def _in_campus(x: float, z: float) -> bool:
        return (has_main_bnd and point_in_ring_2d(x, z, main_bnd)) or (has_health_bnd and point_in_ring_2d(x, z, health_bnd))

    def can_place_tree(x: float, z: float, pad_m: float = 2.5) -> bool:
        y = terrain.get_height(x, z)
        if _is_in_takeoff_corridor(x, z, takeoff_pad, half_width_m=14.0, half_len_m=48.0):
            return False
        if _is_near_road(x, z, roads, extra_margin_m=2.2):
            return False
        if _is_in_pitches(x, z, pitches):
            return False
        if check_point_collision(colliders, x, y + 1.5, z, pad_m=pad_m) is not None:
            return False
        return True

    def is_ortho_green_woodland(x: float, z: float, strict_dark: bool = False) -> bool:
        rgb = _sample_ortho_rgb(ortho_arr, meta, x, z)
        if rgb is None:
            return not strict_dark
        r, g, b = rgb
        luma = 0.299 * r + 0.587 * g + 0.114 * b
        if strict_dark:
            return g > r * 1.04 and g > b * 1.12 and luma < 0.36
        return g >= r * 0.95 and g >= b * 1.03 and luma < 0.56

    # 1) Trees from OSM natural=tree nodes & natural=tree_row
    for t in campus_osm.get("trees", []):
        if _total_trees() >= max_total_trees:
            break
        tx, tz = float(t["x"]), float(t["z"])
        if not can_place_tree(tx, tz, pad_m=2.5):
            continue
        is_purp = _in_campus(tx, tz) and rng.random() < 0.35
        _register_tree(tx, tz, rng.uniform(0.84, 1.38), float(rng.choice((1, 2))), conifer=(not is_purp and rng.random() < 0.22), purple=is_purp)

    for tr in campus_osm.get("treeRows", []):
        pts = tr.get("points") or []
        for i in range(len(pts) - 1):
            ax, az = float(pts[i][0]), float(pts[i][1])
            bx, bz = float(pts[i + 1][0]), float(pts[i + 1][1])
            seg = math.hypot(bx - ax, bz - az)
            steps = max(1, int(seg / 9.0))
            for s in range(steps + 1):
                if _total_trees() >= max_total_trees:
                    break
                frac = s / steps
                tx = ax + (bx - ax) * frac + rng.uniform(-0.8, 0.8)
                tz = az + (bz - az) * frac + rng.uniform(-0.8, 0.8)
                if not _too_close_tree(tx, tz, 6.0) and can_place_tree(tx, tz, pad_m=2.5):
                    is_purp = _in_campus(tx, tz) and rng.random() < 0.35
                    _register_tree(tx, tz, rng.uniform(0.85, 1.35), float(rng.choice((0, 1, 2))), conifer=(not is_purp and rng.random() < 0.22), purple=is_purp)

    # 2) Organic jittered Poisson/clumped trees inside natural=wood & leisure=park
    for grp_name, min_sp, max_sp, density_scale in (
        ("woods", 6.5, 9.5, 1.15),
        ("parks", 9.0, 13.5, 0.72),
    ):
        for feat in campus_osm.get(grp_name, []):
            if _total_trees() >= max_total_trees:
                break
            outer = clean_ring(feat.get("outer", []))
            if len(outer) < 3:
                continue
            inners = [clean_ring(hr) for hr in feat.get("inners", []) if len(clean_ring(hr)) >= 3]
            xs = [p[0] for p in outer]
            zs = [p[1] for p in outer]
            min_x, max_x = min(xs), max(xs)
            min_z, max_z = min(zs), max(zs)
            area_est = max((max_x - min_x) * (max_z - min_z), 100.0)
            target_tries = min(int(area_est / (min_sp * min_sp) * density_scale), 4500)
            for _ in range(target_tries):
                if _total_trees() >= max_total_trees:
                    break
                jx = rng.uniform(min_x, max_x)
                jz = rng.uniform(min_z, max_z)
                if not point_in_polygon_with_holes(jx, jz, outer, inners):
                    continue
                if not is_ortho_green_woodland(jx, jz, strict_dark=False):
                    continue
                local_min = rng.uniform(min_sp, max_sp)
                if _too_close_tree(jx, jz, local_min):
                    continue
                if not can_place_tree(jx, jz, pad_m=2.5):
                    continue
                is_purp = _in_campus(jx, jz) and rng.random() < 0.35
                is_con = (not is_purp) and (rng.random() < (0.28 if grp_name == "woods" else 0.22))
                var = 0.0 if (grp_name == "woods" and rng.random() < 0.62) else (1.0 if rng.random() < 0.55 else 2.0)
                _register_tree(jx, jz, rng.uniform(0.78, 1.55), var, conifer=is_con, purple=is_purp)

    # 2b) Satellite-guided scenic hillside forest (Istanbul dark-green pine canopy on Başıbüyük ridges)
    if ortho_arr is not None and _total_trees() < max_total_trees:
        b = meta["boundsLocalM"]
        x_min, x_max = float(b["xMin"]), float(b["xMax"])
        z_min, z_max = float(b["zMin"]), float(b["zMax"])
        area_total = max((x_max - x_min) * (z_max - z_min), 1.0)
        hillside_tries = min(int(area_total / 95.0), 42000)
        for _ in range(hillside_tries):
            if _total_trees() >= max_total_trees:
                break
            jx = rng.uniform(x_min + 12.0, x_max - 12.0)
            jz = rng.uniform(z_min + 12.0, z_max - 12.0)
            if not is_ortho_green_woodland(jx, jz, strict_dark=True):
                continue
            local_min = rng.uniform(11.0, 15.0)
            if _too_close_tree(jx, jz, local_min):
                continue
            if _in_poly_list(jx, jz, parkings) or _in_poly_list(jx, jz, squares) or _in_poly_list(jx, jz, gardens):
                continue
            if not can_place_tree(jx, jz, pad_m=3.5):
                continue
            var = 0.0 if rng.random() < 0.68 else 1.0
            _register_tree(jx, jz, rng.uniform(0.82, 1.50), var, conifer=(rng.random() < 0.28))

    # 3) Marmara boulevard & main granite promenade saucer lamps (vali_2.jpg)
    major_outside_hw = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified"}
    skip_lamp_hw = {"steps", "path", "cycleway", "track", "bridleway"}
    for rd in roads:
        hw = str(rd.get("highway", ""))
        if hw in skip_lamp_hw:
            continue
        pts = rd.get("points") or []
        if len(pts) < 2:
            continue
        mid_p = pts[len(pts) // 2]
        in_camp = _in_campus(float(mid_p[0]), float(mid_p[1])) if (has_main_bnd or has_health_bnd) else True
        total_len = sum(
            math.hypot(float(pts[i + 1][0]) - float(pts[i][0]), float(pts[i + 1][1]) - float(pts[i][1]))
            for i in range(len(pts) - 1)
        )
        if hw in ("pedestrian", "footway"):
            if not in_camp or total_len < 40.0:
                continue
        elif hw == "service" and total_len < 55.0:
            continue
        if not in_camp and hw not in major_outside_hw:
            continue
        lamp_spacing_m = 26.0 if in_camp else 65.0
        half_w = 0.5 * ROAD_WIDTHS_M.get(hw, 5.5) + (0.85 if hw in ("pedestrian", "footway") else 1.2)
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
                    and not _in_poly_list(lx, lz, parkings)
                    and not _in_poly_list(lx, lz, squares)
                    and check_point_collision(colliders, lx, ly + 2.0, lz, pad_m=1.2) is None
                ):
                    groups["lamps"].append([round(lx, 3), round(ly, 3), round(lz, 3), round(yaw, 3), 1.0, 0.0])
                dist += lamp_spacing_m
            acc = dist - seg

    # 4) Clean contiguous 3D PV solar banks on Engineering & Technology roofs only, plus HVAC/skylights/beacons
    max_solar_racks = 320
    per_bldg_solar_cap = 24
    for b in colliders.get("buildings", []):
        if b.get("role") == "COURTYARD_PLINTH":
            continue
        preset = b.get("preset", "SURROUNDING")
        roof_y = float(b["roofY"])
        deck_y = float(b.get("deckY", roof_y))
        h_m = float(b["heightM"])
        outer = clean_ring(b.get("outer", []))
        inners = [clean_ring(hr) for hr in b.get("inners", []) if len(clean_ring(hr)) >= 3]
        if len(outer) < 3:
            continue
        cx, cz, theta, len_u, len_v = _footprint_frame(outer)
        area_est = 0.5 * abs(sum(
            outer[i][0] * outer[(i + 1) % len(outer)][1] - outer[(i + 1) % len(outer)][0] * outer[i][1]
            for i in range(len(outer))
        ))
        nm_lc = str(b.get("name") or "").lower().strip()
        is_eng_or_tech = nm_lc in ("m1", "m2", "m3", "m4", "m5", "t1", "t2", "t3", "t4") or any(
            k in nm_lc for k in ("mühendislik", "muhendislik", "teknoloji")
        )
        placed_solar_here = 0
        if (
            b.get("inMainCampus") is True
            and preset in ("FACULTY_MODERN", "FACULTY_TECH")
            and is_eng_or_tech
            and area_est >= 400.0
            and len(groups["solarRacks"]) < max_solar_racks
        ):
            ux, uz = math.cos(theta), math.sin(theta)
            vx, vz = -uz, ux
            du_step, dv_step = 7.6, 5.4
            u_lim = 0.5 * len_u
            v_lim = 0.5 * len_v
            du = -u_lim + 3.0
            while du <= u_lim - 3.0 and placed_solar_here < per_bldg_solar_cap and len(groups["solarRacks"]) < max_solar_racks:
                dv = -v_lim + 3.0
                while dv <= v_lim - 3.0 and placed_solar_here < per_bldg_solar_cap and len(groups["solarRacks"]) < max_solar_racks:
                    px = cx + ux * du + vx * dv
                    pz = cz + uz * du + vz * dv
                    if (
                        point_in_polygon_with_holes(px, pz, outer, inners)
                        and _min_dist_to_ring_edges(px, pz, outer, inners) >= 5.2
                        and not any(math.hypot(px - sx, pz - sz) < 8.0 for (sx, sz) in roof_sign_centers)
                    ):
                        groups["solarRacks"].append([round(px, 3), round(deck_y + 0.04, 3), round(pz, 3), round(theta, 3), 1.0, 0.0])
                        placed_solar_here += 1
                    dv += dv_step
                du += du_step

        if placed_solar_here == 0 and preset in ("FACULTY_MODERN", "FACULTY_TECH", "ADMIN_GLASS", "SPORTS") and len_u > 14.0 and len_v > 10.0:
            ux, uz = math.cos(theta), math.sin(theta)
            vx, vz = -uz, ux
            for du in (-0.28 * len_u, 0.0, 0.28 * len_u):
                for dv in (-0.20 * len_v, 0.20 * len_v):
                    px = cx + ux * du + vx * dv
                    pz = cz + uz * du + vz * dv
                    if (
                        point_in_polygon_with_holes(px, pz, outer, inners)
                        and _min_dist_to_ring_edges(px, pz, outer, inners) >= 3.8
                        and not any(math.hypot(px - sx, pz - sz) < 8.0 for (sx, sz) in roof_sign_centers)
                    ):
                        target = "skylights" if abs(du) < 1e-3 and preset == "ADMIN_GLASS" else "hvac"
                        groups[target].append([round(px, 3), round(deck_y, 3), round(pz, 3), round(theta, 3), 1.0, float(rng.randrange(2))])
        if h_m >= 18.0:
            # Corner/apex blinking red aviation warning beacons seated flush on parapet/roof
            bx, bz = outer[0][0], outer[0][1]
            beacon_y = (roof_y + 0.52) if preset in ("HEALTH_CHECKER", "DORMITORY") else deck_y
            groups["beacons"].append([round(bx, 3), round(beacon_y, 3), round(bz, 3), 0.0, 1.0, 0.0])

    # 5) Low-poly parked cars inside real parking polygons (clear of takeoff corridor)
    for feat in parkings:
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
            if _is_in_takeoff_corridor(px, pz, takeoff_pad, half_width_m=30.0, half_len_m=60.0):
                continue
            py = terrain.get_height(px, pz)
            groups["cars"].append([round(px, 3), round(py, 3), round(pz, 3), round(theta, 3), 1.0, float(rng.randrange(4))])
            placed += 1

    # 6) Flagpoles on main square & gate canopy anchors on real OSM GATE landmarks
    if squares:
        sq = clean_ring(squares[0].get("outer", []))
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

    # 7) Tower cranes beside active CONSTRUCTION_YURT clusters and Külliye Camii (w1554439698)
    crane_anchors: list[tuple[str, float, float, float]] = []  # (label, x, z, preferred_scale)
    crane_by_id: dict[str, dict[str, Any]] = {str(b.get("id") or ""): b for b in colliders.get("buildings", [])}

    def _place_crane_near(bld: dict[str, Any], prefer_dx: float, prefer_dz: float, yaw_deg: float, scale: float, variant: float) -> bool:
        bx = 0.5 * (float(bld["minX"]) + float(bld["maxX"]))
        bz = 0.5 * (float(bld["minZ"]) + float(bld["maxZ"]))
        half_span = 0.5 * max(float(bld["maxX"]) - float(bld["minX"]), float(bld["maxZ"]) - float(bld["minZ"]))
        base_ang = math.atan2(prefer_dz, prefer_dx)
        for ang_off in (0.0, 30.0, -30.0, 60.0, -60.0, 90.0, -90.0, 125.0, -125.0, 155.0, -155.0, 180.0):
            ang = base_ang + math.radians(ang_off)
            ux, uz = math.cos(ang), math.sin(ang)
            for extra in (7.0, 12.0, 18.0, 25.0, 32.0):
                cx = bx + ux * (half_span + extra)
                cz = bz + uz * (half_span + extra)
                cy = terrain.get_height(cx, cz)
                if _is_near_road(cx, cz, roads, extra_margin_m=4.5):
                    continue
                if check_point_collision(colliders, cx, cy + 4.0, cz, pad_m=3.0) is not None:
                    continue
                if _is_in_takeoff_corridor(cx, cz, takeoff_pad, half_width_m=20.0, half_len_m=55.0):
                    continue
                if any(math.hypot(cx - ox, cz - oz) < 35.0 for (_, ox, oz, _) in crane_anchors):
                    continue
                groups["towerCranes"].append([
                    round(cx, 3), round(cy, 3), round(cz, 3),
                    round(math.radians(yaw_deg), 3), round(scale, 3), float(variant),
                ])
                groups["beacons"].append([round(cx, 3), round(cy + 44.5 * scale, 3), round(cz, 3), 0.0, 1.0, 0.0])
                crane_anchors.append((str(bld.get("id") or ""), cx, cz, scale))
                return True
        return False

    yurt_crane_specs = (
        ("w1300093034", 1.0, -0.4, 215.0, 1.05, 0.0),
        ("w1300093036", 0.3, -1.0, 165.0, 1.00, 1.0),
        ("w1300093037", 0.35, 0.95, 35.0, 0.95, 0.0),
        ("w1383856194", 0.9, 0.5, 290.0, 1.02, 1.0),
        ("w1415527482", -0.7, -0.7, 130.0, 1.08, 0.0),
    )
    for bid_c, dx_c, dz_c, yaw_c, sc_c, var_c in yurt_crane_specs:
        bld_c = crane_by_id.get(bid_c)
        if bld_c is not None:
            _place_crane_near(bld_c, dx_c, dz_c, yaw_c, sc_c, var_c)

    # 1 hero crane beside Külliye Camii (w1554439698, matching real_9.jpg)
    harim_bld = crane_by_id.get("kulliye_camii_harim")
    if harim_bld is not None:
        _place_crane_near(harim_bld, -0.85, 0.35, 118.0, 1.15, 0.0)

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

    ortho_arr: np.ndarray | None = None
    ortho_name = meta.get("groundOrthoFile")
    if ortho_name:
        ortho_path = data_dir / str(ortho_name)
        if ortho_path.exists():
            ortho_arr = np.asarray(Image.open(ortho_path).convert("RGB"), dtype=np.float32) / 255.0

    mosque_bkt, mosque_lights, mosque_beacons, mosque_obstacles = build_mosque_silhouettes(colliders)
    roof_sign_centers = [
        (float(s["center"][0]), float(s["center"][2]))
        for s in (geom_manifest.get("buildingCodeSigns") or [])
        if s.get("kind") == "roof" and isinstance(s.get("center"), list) and len(s["center"]) >= 3
    ]
    inst_groups = build_campus_instances(
        meta, terrain, campus_osm, colliders, landmarks, geom_manifest.get("takeoffPad"),
        seed=seed, ortho_arr=ortho_arr, roof_sign_centers=roof_sign_centers,
    )
    inst_groups["mosqueLights"] = mosque_lights
    inst_groups["beacons"].extend(mosque_beacons)

    # Visual-aligned cylindrical obstacle colliders (mosque domes/minarets, MTA rooftop crest sign, tower cranes, gate canopies, main-campus trees)
    obstacles: list[dict[str, Any]] = list(mosque_obstacles)
    obstacles.extend(geom_manifest.get("mtaCrestObstacles") or [])
    for ci, tc in enumerate(inst_groups.get("towerCranes", [])):
        tx, ty, tz, _, tscale = float(tc[0]), float(tc[1]), float(tc[2]), float(tc[3]), float(tc[4])
        obstacles.append({
            "id": f"tower_crane_{ci}",
            "kind": "tower_crane",
            "name": "Kule Vinç",
            "x": round(tx, 3),
            "z": round(tz, 3),
            "radiusM": 1.45,
            "minY": round(ty - 0.5, 3),
            "maxY": round(ty + 44.5 * max(0.5, tscale), 3),
        })
    for gi, gc in enumerate(inst_groups.get("gateCanopies", [])):
        obstacles.append({
            "id": f"gate_canopy_{gi}",
            "kind": "gate_canopy",
            "name": "Giriş Saçağı",
            "x": round(float(gc[0]), 3),
            "z": round(float(gc[2]), 3),
            "radiusM": 4.2,
            "minY": round(float(gc[1]), 3),
            "maxY": round(float(gc[1]) + 5.2, 3),
        })
    main_bnd = ensure_upward_outer(clean_ring(campus_osm.get("campusBoundary", [])))
    has_main_bnd = len(main_bnd) >= 3
    for t_grp in ("trees", "treesConifer", "treesPurple"):
        for ti, tr in enumerate(inst_groups.get(t_grp, [])):
            tx, ty, tz, _, tscale = float(tr[0]), float(tr[1]), float(tr[2]), float(tr[3]), float(tr[4])
            if has_main_bnd and not point_in_ring_2d(tx, tz, main_bnd):
                continue
            rad = 1.65 * max(0.5, tscale)
            obstacles.append({
                "id": f"{t_grp}_{ti}",
                "kind": "campus_tree",
                "name": "Kampüs Ağacı",
                "x": round(tx, 3),
                "z": round(tz, 3),
                "radiusM": round(rad, 3),
                "minY": round(ty, 3),
                "maxY": round(ty + 8.5 * max(0.5, tscale), 3),
            })
    obs_cell_m = float(colliders.get("cellSizeM") or 32.0)
    colliders["obstacles"] = obstacles
    colliders["obstacleGrid"] = build_obstacle_spatial_hash(obstacles, cell_size_m=obs_cell_m)
    (data_dir / "campus_colliders.json").write_text(
        json.dumps(colliders, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )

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
    data_manifest = write_rte_data_manifest(data_dir)
    return {"instances": inst_meta, "mosqueTris": mosque_manifest["triCount"], "physicsDataSha256": data_manifest["physicsDataSha256"]}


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
        assert "treesConifer" in im["groups"] and "treesPurple" in im["groups"] and "solarRacks" in im["groups"] and "towerCranes" in im["groups"]
        tg = im["groups"]["trees"]
        tcg = im["groups"]["treesConifer"]
        tpg = im["groups"]["treesPurple"]
        trees = np.frombuffer(ib, dtype="<f4", count=tg["count"] * 6, offset=tg["offsetBytes"]).reshape((-1, 6)) if tg["count"] > 0 else np.zeros((0, 6), dtype="<f4")
        trees_c = np.frombuffer(ib, dtype="<f4", count=tcg["count"] * 6, offset=tcg["offsetBytes"]).reshape((-1, 6)) if tcg["count"] > 0 else np.zeros((0, 6), dtype="<f4")
        trees_p = np.frombuffer(ib, dtype="<f4", count=tpg["count"] * 6, offset=tpg["offsetBytes"]).reshape((-1, 6)) if tpg["count"] > 0 else np.zeros((0, 6), dtype="<f4")
        assert tg["count"] + tcg["count"] + tpg["count"] > 0
        for row in np.vstack([trees, trees_c, trees_p]):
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
            avg_vn = va[t[0], 3:6] + va[t[1], 3:6] + va[t[2], 3:6]
            avg_vn /= max(float(np.linalg.norm(avg_vn)), 1e-8)
            assert float(np.dot(fn, avg_vn)) > 0.85
            assert float(np.dot(fn, va[t[0], 3:6])) > 0.5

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
