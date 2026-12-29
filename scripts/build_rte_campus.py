#!/usr/bin/env python3
"""Build batched, slope-anchored campus geometry, landmarks & colliders for RTE Campus.

Reads Step 09 normalized offline files from ``maps/rte_kulliyesi/``:
  - meta.json
  - heightmap.raw (float32 LE, relative to originElevM)
  - campus_osm.json (local right-handed Y-up ENU: +X=East, +Y=Up, +Z=South)

Produces:
  - campus_landmarks.json          (real OSM name tags only; architectural preset assignment)
  - campus_geometry.bin            (interleaved f32 verts [px,py,pz,nx,ny,nz,u,v,r,g,b] + u32 indices)
  - campus_geometry_manifest.json  (128x128m or 256x256m chunk x preset batches, draw call report)
  - campus_colliders.json          (spatial hash + building AABB + 2D outer/inner polygon height bounds)

Zero fabricated names, coordinates, or buildings: if ``maps/rte_kulliyesi/`` data is missing,
exits cleanly with instructions to run ``scripts/fetch_rte_kulliyesi.py`` first.
Run ``python scripts/build_rte_campus.py --selftest`` to verify every geometric & collision
invariant offline in a temporary directory.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
import tempfile
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_DATA_DIR = REPO_ROOT / "maps" / "rte_kulliyesi"
DEFAULT_CONFIG_PATH = SCRIPT_DIR / "rte_kulliyesi_config.json"

# Architectural presets & albedo palettes (matching 01-03 shader conventions)
PRESET_PALETTES: dict[str, dict[str, tuple[float, float, float]]] = {
    "FACULTY_MODERN": {
        "wall": (0.80, 0.77, 0.71),
        "roof": (0.35, 0.37, 0.41),
        "skirt": (0.48, 0.46, 0.43),
    },
    "MOSQUE": {
        "wall": (0.86, 0.83, 0.76),
        "roof": (0.46, 0.49, 0.54),
        "skirt": (0.56, 0.53, 0.49),
    },
    "ADMIN_GLASS": {
        "wall": (0.52, 0.62, 0.70),
        "roof": (0.28, 0.33, 0.40),
        "skirt": (0.44, 0.46, 0.49),
    },
    "SPORTS": {
        "wall": (0.72, 0.74, 0.76),
        "roof": (0.32, 0.39, 0.48),
        "skirt": (0.46, 0.47, 0.48),
    },
    "UTILITY": {
        "wall": (0.68, 0.66, 0.62),
        "roof": (0.40, 0.40, 0.42),
        "skirt": (0.44, 0.43, 0.41),
    },
    "SURROUNDING": {
        "wall": (0.70, 0.66, 0.60),
        "roof": (0.44, 0.38, 0.34),
        "skirt": (0.45, 0.43, 0.40),
    },
}

SURFACE_COLORS: dict[str, tuple[float, float, float]] = {
    "ROAD_ASPHALT": (0.32, 0.32, 0.34),
    "WALKWAY": (0.66, 0.63, 0.58),
    "PARKING_PLAZA": (0.48, 0.47, 0.46),
    "SPORTS_PITCH": (0.24, 0.49, 0.25),
}

ROAD_WIDTHS_M: dict[str, float] = {
    "motorway": 10.5,
    "trunk": 10.0,
    "primary": 9.5,
    "secondary": 9.0,
    "tertiary": 8.0,
    "residential": 6.5,
    "unclassified": 6.0,
    "service": 6.0,
    "living_street": 5.5,
    "pedestrian": 4.0,
    "footway": 2.8,
    "path": 2.5,
    "cycleway": 2.6,
    "steps": 2.6,
}

ROAD_OFFSETS_M: dict[str, float] = {
    "ROAD_ASPHALT": 0.11,
    "WALKWAY": 0.07,
    "PARKING_PLAZA": 0.055,
    "SPORTS_PITCH": 0.06,
}


# ---------------------------------------------------------------------------
# Terrain Bilinear Sampling (exact match to Step 09 row-major float32 LE grid)
# ---------------------------------------------------------------------------

class TerrainSampler:
    def __init__(self, meta: dict[str, Any], heights_f32: np.ndarray) -> None:
        self.meta = meta
        self.grid = heights_f32.astype(np.float64)
        b = meta["boundsLocalM"]
        self.x_min = float(b["xMin"])
        self.x_max = float(b["xMax"])
        self.z_min = float(b["zMin"])
        self.z_max = float(b["zMax"])
        self.h, self.w = self.grid.shape
        self.grid_step_m = float(meta["gridStepM"])

    def get_height(self, x: float, z: float) -> float:
        span_x = max(self.x_max - self.x_min, 1e-9)
        span_z = max(self.z_max - self.z_min, 1e-9)
        u = (float(x) - self.x_min) / span_x * (self.w - 1)
        v = (float(z) - self.z_min) / span_z * (self.h - 1)
        uc = min(max(u, 0.0), float(self.w - 1))
        vc = min(max(v, 0.0), float(self.h - 1))
        x0 = int(math.floor(uc))
        y0 = int(math.floor(vc))
        x1 = min(x0 + 1, self.w - 1)
        y1 = min(y0 + 1, self.h - 1)
        fx = uc - x0
        fy = vc - y0
        g = self.grid
        q00 = float(g[y0, x0])
        q10 = float(g[y0, x1])
        q01 = float(g[y1, x0])
        q11 = float(g[y1, x1])
        return (q00 * (1.0 - fx) + q10 * fx) * (1.0 - fy) + (q01 * (1.0 - fx) + q11 * fx) * fy


# ---------------------------------------------------------------------------
# 2D Polygon Math, Ear-Clipping with Holes & Point-in-Polygon
# ---------------------------------------------------------------------------

def clean_ring(pts: list[list[float]], eps: float = 1e-4) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for p in pts:
        q = (float(p[0]), float(p[1]))
        if not out or math.hypot(q[0] - out[-1][0], q[1] - out[-1][1]) > eps:
            out.append(q)
    if len(out) >= 2 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) <= eps:
        out.pop()
    return out


def signed_area_xz(ring: list[tuple[float, float]]) -> float:
    """Shoelace area in (x, z). Negative => CCW when viewed from +Y (upward normal)."""
    n = len(ring)
    if n < 3:
        return 0.0
    s = 0.0
    for i in range(n):
        x0, z0 = ring[i]
        x1, z1 = ring[(i + 1) % n]
        s += x0 * z1 - x1 * z0
    return 0.5 * s


def ensure_upward_outer(ring: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return list(ring) if signed_area_xz(ring) < 0.0 else list(reversed(ring))


def ensure_hole_cw(ring: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return list(ring) if signed_area_xz(ring) > 0.0 else list(reversed(ring))


def point_in_ring_2d(px: float, pz: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if ((zi > pz) != (zj > pz)):
            x_int = (xj - xi) * (pz - zi) / (zj - zi) + xi
            if px < x_int:
                inside = not inside
        j = i
    return inside


def point_in_polygon_with_holes(
    px: float,
    pz: float,
    outer: list[tuple[float, float]],
    inners: list[list[tuple[float, float]]],
) -> bool:
    if not point_in_ring_2d(px, pz, outer):
        return False
    for hole in inners:
        if point_in_ring_2d(px, pz, hole):
            return False
    return True


def _point_to_segment_dist_sq_2d(
    px: float,
    pz: float,
    ax: float,
    az: float,
    bx: float,
    bz: float,
) -> float:
    dx = bx - ax
    dz = bz - az
    l2 = dx * dx + dz * dz
    if l2 <= 1e-12:
        ex = px - ax
        ez = pz - az
        return ex * ex + ez * ez
    t = ((px - ax) * dx + (pz - az) * dz) / l2
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    qx = ax + t * dx
    qz = az + t * dz
    ex = px - qx
    ez = pz - qz
    return ex * ex + ez * ez


def point_within_polygon_edge_distance(
    px: float,
    pz: float,
    outer: list[tuple[float, float]],
    inners: list[list[tuple[float, float]]],
    pad_m: float,
) -> bool:
    if pad_m <= 0.0:
        return False
    pad_sq = pad_m * pad_m
    for ring in (outer, *inners):
        n = len(ring)
        if n < 2:
            continue
        for i in range(n):
            ax, az = ring[i]
            bx, bz = ring[(i + 1) % n]
            if _point_to_segment_dist_sq_2d(px, pz, ax, az, bx, bz) <= pad_sq:
                return True
    return False


def _cross2(ax: float, ay: float, bx: float, by: float, cx: float, cy: float) -> float:
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)


def _point_in_tri_2d(px: float, py: float, a: tuple[float, float], b: tuple[float, float], c: tuple[float, float]) -> bool:
    eps = 1e-10
    c1 = _cross2(a[0], a[1], b[0], b[1], px, py)
    c2 = _cross2(b[0], b[1], c[0], c[1], px, py)
    c3 = _cross2(c[0], c[1], a[0], a[1], px, py)
    return c1 >= -eps and c2 >= -eps and c3 >= -eps


class _EarNode:
    """Circular doubly-linked ring node in standard CCW (x, u=-z) plane."""

    __slots__ = ("x", "y", "prev", "next")

    def __init__(self, x: float, y: float) -> None:
        self.x = x
        self.y = y
        self.prev: _EarNode = self
        self.next: _EarNode = self


def _ear_area(a: _EarNode, b: _EarNode, c: _EarNode) -> float:
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)


def _ear_eq(a: _EarNode, b: _EarNode, eps: float = 1e-8) -> bool:
    return abs(a.x - b.x) <= eps and abs(a.y - b.y) <= eps


def _locally_inside_ccw(a: _EarNode, b: _EarNode) -> bool:
    """Return True if segment a->b enters the interior of CCW ring at node a."""
    if _ear_area(a.prev, a, a.next) < 0.0:
        # Reflex vertex: interior spans >180 deg (left of either adjacent edge)
        return _ear_area(a.prev, a, b) >= 0.0 or _ear_area(a, a.next, b) >= 0.0
    # Convex vertex: interior is left of both incoming and outgoing edges
    return _ear_area(a.prev, a, b) >= 0.0 and _ear_area(a, a.next, b) >= 0.0


def _sector_contains_sector_ccw(m: _EarNode, p: _EarNode) -> bool:
    """Return True if interior sector at m strictly contains interior sector at p."""
    return _ear_area(m.prev, m, p.prev) > 0.0 and _ear_area(m, m.next, p.next) > 0.0


def _build_ear_ring(pts: list[tuple[float, float]]) -> _EarNode | None:
    if len(pts) < 3:
        return None
    head = _EarNode(pts[0][0], pts[0][1])
    last = head
    for x, y in pts[1:]:
        node = _EarNode(x, y)
        node.prev = last
        last.next = node
        last = node
    last.next = head
    head.prev = last
    if _ear_eq(head, last):
        head.prev = last.prev
        last.prev.next = head
    return head


def _filter_ear_points(start: _EarNode | None, end: _EarNode | None = None) -> _EarNode | None:
    """Collapse consecutive duplicate vertices and collinear zero-area spikes."""
    if start is None:
        return None
    if end is None:
        end = start
    p = start
    while True:
        again = False
        if _ear_eq(p, p.next) or abs(_ear_area(p.prev, p, p.next)) <= 1e-10:
            if p.next is p:
                return None
            p.prev.next = p.next
            p.next.prev = p.prev
            p = end = p.prev
            if p is p.next:
                return None
            again = True
        else:
            p = p.next
        if not again and p is end:
            break
    return end


def _get_rightmost_node(start: _EarNode) -> _EarNode:
    p = start
    rm = start
    while True:
        if p.x > rm.x or (p.x == rm.x and p.y < rm.y):
            rm = p
        p = p.next
        if p is start:
            break
    return rm


def _split_ear_polygon(a: _EarNode, b: _EarNode) -> _EarNode:
    """Insert a zero-width bridge between a and b (merges hole into outer or splits a ring)."""
    a2 = _EarNode(a.x, a.y)
    b2 = _EarNode(b.x, b.y)
    an = a.next
    bp = b.prev
    a.next = b
    b.prev = a
    a2.next = an
    an.prev = a2
    b2.next = a2
    a2.prev = b2
    bp.next = b2
    b2.prev = bp
    return b2


def _find_hole_bridge_ccw(hole_m: _EarNode, outer_node: _EarNode) -> _EarNode:
    """Eberly/Earcut bridge search in CCW (x, u=-z) plane with duplicate-vertex sector check."""
    hx, hy = hole_m.x, hole_m.y
    qx = float("inf")
    m: _EarNode | None = None
    p = outer_node
    while True:
        # Only upward edges (p.y <= hy <= p.next.y, p.next.y > p.y) face -X toward polygon interior
        if hy >= p.y - 1e-10 and hy <= p.next.y + 1e-10 and p.next.y > p.y + 1e-12:
            x = p.x + (hy - p.y) * (p.next.x - p.x) / (p.next.y - p.y)
            if x >= hx - 1e-9 and x <= qx + 1e-9:
                cand = p if p.x >= p.next.x else p.next
                if abs(hy - p.y) <= 1e-10 and p.x >= hx - 1e-9:
                    cand = p
                elif abs(hy - p.next.y) <= 1e-10 and p.next.x >= hx - 1e-9:
                    cand = p.next
                if x < qx - 1e-9:
                    qx = x
                    m = cand
                elif m is None or (cand.x > m.x + 1e-9) or (not _locally_inside_ccw(m, hole_m) and _locally_inside_ccw(cand, hole_m)):
                    qx = x
                    m = cand
        p = p.next
        if p is outer_node:
            break

    if m is None:
        best = outer_node
        best_d = float("inf")
        p = outer_node
        while True:
            d = math.hypot(p.x - hx, p.y - hy)
            if d < best_d and _locally_inside_ccw(p, hole_m):
                best_d = d
                best = p
            p = p.next
            if p is outer_node:
                break
        return best

    if _ear_eq(m, hole_m) and _locally_inside_ccw(m, hole_m.prev):
        return m

    stop = m
    mx, my = m.x, m.y
    tan_min = abs(hy - my) / max(mx - hx, 1e-12) if _locally_inside_ccw(m, hole_m) else float("inf")
    tri_a = (hx, hy)
    tri_b = (qx, hy)
    tri_c = (mx, my)
    if _cross2(tri_a[0], tri_a[1], tri_b[0], tri_b[1], tri_c[0], tri_c[1]) < 0.0:
        tri_b, tri_c = tri_c, tri_b

    p = m
    while True:
        if (
            p.x >= hx - 1e-9
            and p.x <= mx + 1e-9
            and not _ear_eq(p, hole_m)
            and _point_in_tri_2d(p.x, p.y, tri_a, tri_b, tri_c)
            and _locally_inside_ccw(p, hole_m)
        ):
            tan = abs(hy - p.y) / max(p.x - hx, 1e-12)
            if (
                tan < tan_min - 1e-9
                or (
                    abs(tan - tan_min) <= 1e-9
                    and (
                        p.x < m.x - 1e-9
                        or (abs(p.x - m.x) <= 1e-9 and _sector_contains_sector_ccw(m, p))
                    )
                )
            ):
                m = p
                tan_min = tan
        p = p.next
        if p is stop:
            break
    return m


def _seg_intersects_strict(a: _EarNode, b: _EarNode, c: _EarNode, d: _EarNode) -> bool:
    o1 = _ear_area(a, b, c)
    o2 = _ear_area(a, b, d)
    o3 = _ear_area(c, d, a)
    o4 = _ear_area(c, d, b)
    eps = 1e-9
    return ((o1 > eps and o2 < -eps) or (o1 < -eps and o2 > eps)) and ((o3 > eps and o4 < -eps) or (o3 < -eps and o4 > eps))


def _diag_intersects_ring(a: _EarNode, b: _EarNode) -> bool:
    p = a
    while True:
        if p is not a and p is not b and p.next is not a and p.next is not b:
            if not (_ear_eq(p, a) or _ear_eq(p, b) or _ear_eq(p.next, a) or _ear_eq(p.next, b)):
                if _seg_intersects_strict(a, b, p, p.next):
                    return True
        p = p.next
        if p is a:
            break
    return False


def _is_ear_ccw(ear: _EarNode) -> bool:
    a = ear.prev
    b = ear
    c = ear.next
    if _ear_area(a, b, c) <= 1e-9:
        return False
    min_x = min(a.x, b.x, c.x) - 1e-9
    max_x = max(a.x, b.x, c.x) + 1e-9
    min_y = min(a.y, b.y, c.y) - 1e-9
    max_y = max(a.y, b.y, c.y) + 1e-9
    ta, tb, tc = (a.x, a.y), (b.x, b.y), (c.x, c.y)
    p = c.next
    while p is not a:
        if min_x <= p.x <= max_x and min_y <= p.y <= max_y:
            if not (_ear_eq(p, a) or _ear_eq(p, b) or _ear_eq(p, c)):
                if _point_in_tri_2d(p.x, p.y, ta, tb, tc):
                    return False
        p = p.next
    return _locally_inside_ccw(a, c) and _locally_inside_ccw(c, a)


def _is_valid_diagonal_ccw(a: _EarNode, b: _EarNode) -> bool:
    if _ear_eq(a, b) or a.next is b or a.prev is b:
        return False
    if _ear_eq(a.next, b) or _ear_eq(a.prev, b):
        return False
    if not (_locally_inside_ccw(a, b) and _locally_inside_ccw(b, a)):
        return False
    if _diag_intersects_ring(a, b):
        return False
    mx, my = 0.5 * (a.x + b.x), 0.5 * (a.y + b.y)
    inside = False
    p = a
    while True:
        q = p.next
        if (p.y > my) != (q.y > my):
            x_int = (q.x - p.x) * (my - p.y) / (q.y - p.y) + p.x
            if mx < x_int:
                inside = not inside
        p = q
        if p is a:
            break
    return inside


def _earcut_linked_ccw(
    ear: _EarNode | None,
    tris: list[tuple[tuple[float, float], tuple[float, float], tuple[float, float]]],
    pass_num: int = 0,
    depth: int = 0,
) -> None:
    if ear is None or depth > 32:
        return
    stop = ear
    while ear.prev is not ear.next:
        prev = ear.prev
        nxt = ear.next
        if _is_ear_ccw(ear):
            tris.append(((prev.x, prev.y), (ear.x, ear.y), (nxt.x, nxt.y)))
            prev.next = nxt
            nxt.prev = prev
            ear = nxt.next
            stop = nxt.next
            continue
        ear = nxt
        if ear is stop:
            if pass_num == 0:
                ear = _filter_ear_points(ear)
                _earcut_linked_ccw(ear, tris, 1, depth)
            elif pass_num == 1:
                a = ear
                split_done = False
                while True:
                    b = a.next.next
                    while b is not a.prev:
                        if not _ear_eq(a, b) and _is_valid_diagonal_ccw(a, b):
                            c = _split_ear_polygon(a, b)
                            _earcut_linked_ccw(_filter_ear_points(a), tris, 0, depth + 1)
                            _earcut_linked_ccw(_filter_ear_points(c), tris, 0, depth + 1)
                            split_done = True
                            break
                        b = b.next
                    if split_done:
                        break
                    a = a.next
                    if a is ear:
                        break
            break


def earclip_triangulate_xu(poly: list[tuple[float, float]]) -> list[tuple[tuple[float, float], tuple[float, float], tuple[float, float]]]:
    """Robust linked-list Earcut triangulation on CCW polygon in (x, u=-z) plane."""
    ring = _filter_ear_points(_build_ear_ring(list(poly)))
    tris: list[tuple[tuple[float, float], tuple[float, float], tuple[float, float]]] = []
    _earcut_linked_ccw(ring, tris, 0, 0)
    return tris


def triangulate_polygon_xz(
    outer_xz: list[tuple[float, float]],
    inners_xz: list[list[tuple[float, float]]] | None = None,
) -> list[tuple[tuple[float, float], tuple[float, float], tuple[float, float]]]:
    """Triangulate (x, z) polygon with optional inner holes; every returned tri faces +Y."""
    outer = ensure_upward_outer(clean_ring(outer_xz))
    if len(outer) < 3:
        return []
    # Map (x, z) -> (x, u = -z): upward outer becomes standard CCW (+area), holes become CW (-area)
    outer_node = _filter_ear_points(_build_ear_ring([(x, -z) for (x, z) in outer]))
    if outer_node is None:
        return []
    hole_nodes: list[_EarNode] = []
    for hr in inners_xz or []:
        h = ensure_hole_cw(clean_ring(hr))
        if len(h) >= 3:
            hn = _filter_ear_points(_build_ear_ring([(x, -z) for (x, z) in h]))
            if hn is not None:
                hole_nodes.append(_get_rightmost_node(hn))
    hole_nodes.sort(key=lambda n: (-n.x, n.y))
    for hm in hole_nodes:
        bridge = _find_hole_bridge_ccw(hm, outer_node)
        outer_node = _split_ear_polygon(bridge, hm)
        outer_node = _filter_ear_points(outer_node)
        if outer_node is None:
            return []
    tris_xu: list[tuple[tuple[float, float], tuple[float, float], tuple[float, float]]] = []
    _earcut_linked_ccw(outer_node, tris_xu, 0, 0)
    # Map back (x, u) -> (x, z = -u); preserves upward +Y normal
    return [((a[0], -a[1]), (b[0], -b[1]), (c[0], -c[1])) for (a, b, c) in tris_xu]


# ---------------------------------------------------------------------------
# Architectural Preset & Height Classification (NO fabricated names!)
# ---------------------------------------------------------------------------

# Verified real OSM ID overrides for known main campus buildings missing
# semantic building=* tags (zero fabricated buildings or names).
CAMPUS_BUILDING_OVERRIDES: dict[str, dict[str, Any]] = {
    "r18072762": {"preset": "ADMIN_GLASS", "levels": 3.0},  # Yemekhane (OSM type=construction, 11.4 m est.)
    "w684465694": {"preset": "ADMIN_GLASS"},        # Prof. Dr. Asaf Ataseven Hastanesi (OSM type=hospital, levels missing -> 22.8 m / ~6 fl)
    "w1041524140": {"preset": "FACULTY_MODERN"},    # M5 (OSM type=yes, levels=3.0 already present -> 11.4 m)
    "w1041524136": {"preset": "FACULTY_MODERN"},    # T2 (OSM type=yes, levels=2.0 already present -> 7.6 m)
    "w1041524137": {"preset": "FACULTY_MODERN"},    # T4 (OSM type=yes, levels=2.0 already present -> 7.6 m)
    "w1134215291": {"preset": "UTILITY"},           # Öğrenci ve Misafir Girişi (OSM type=roof)
    "w1315895039": {"preset": "UTILITY"},           # Güney Kapısı (Aydınevler) (OSM levels=3.0 already present -> 11.4 m)
}


def classify_building_preset(b: dict[str, Any]) -> str:
    bid = str(b.get("id") or "")
    if bid in CAMPUS_BUILDING_OVERRIDES:
        return str(CAMPUS_BUILDING_OVERRIDES[bid]["preset"])
    name = (b.get("name") or "").lower()
    btype = (b.get("buildingType") or "").lower()
    if "cami" in name or "mosque" in name or btype == "mosque":
        return "MOSQUE"
    if any(k in name for k in ("rektörlük", "rektorluk", "kütüphane", "kutuphane", "kültür", "kultur", "idari", "kongre")):
        return "ADMIN_GLASS"
    if any(k in name for k in ("spor", "stadyum", "arena", "havuz", "gym")) or btype in ("sports_hall", "stadium"):
        return "SPORTS"
    is_sgk_or_center = any(k in name for k in ("sosyal güvenlik", "sosyal guvenlik", "güvenlik merkezi", "guvenlik merkezi"))
    if (
        (not is_sgk_or_center and any(k in name for k in ("güvenlik", "guvenlik", "nizamiye", "trafo", "depo", "bekçi", "bekci", "wc", "teknik")))
        or btype in ("guardhouse", "shed", "garage", "service", "transformer_tower", "kiosk")
    ):
        return "UTILITY"
    if any(k in name for k in ("fakülte", "fakulte", "enstitü", "enstitu", "yüksekokul", "yuksekokul", "laboratuvar", "derslik", "amfi", "bölüm", "bolum")) or btype in ("university", "college", "school", "faculty"):
        return "FACULTY_MODERN"
    return "SURROUNDING"


def resolve_building_height(b: dict[str, Any], preset: str) -> tuple[float, str]:
    # 1) Explicit height tag (raw OSM height already parsed if available)
    if b.get("heightSource") == "tag" and b.get("heightM") is not None and float(b["heightM"]) > 0.5:
        return float(b["heightM"]), "tag"
    # 2) building:levels * 3.8 m (exact Step 10 specification)
    if b.get("levels") is not None and float(b["levels"]) > 0:
        return float(b["levels"]) * 3.8, "levels_x3.8"
    # 2b) Conservative override for verified named campus buildings missing levels/height tags
    bid = str(b.get("id") or "")
    ov_lvl = CAMPUS_BUILDING_OVERRIDES.get(bid, {}).get("levels")
    if ov_lvl is not None and float(ov_lvl) > 0:
        return float(ov_lvl) * 3.8, "override_levels_x3.8"
    # 3) Preset default height
    defaults = {
        "FACULTY_MODERN": 19.0,  # ~5 floors
        "ADMIN_GLASS": 22.8,     # ~6 floors prominent
        "MOSQUE": 18.0,          # main hall body height
        "SPORTS": 12.0,
        "UTILITY": 3.8,          # 1 floor
        "SURROUNDING": 14.0,
    }
    return defaults.get(preset, 12.0), f"preset_default:{preset}"


# ---------------------------------------------------------------------------
# Batched Geometry Builder (11 floats/vert + uint32 indices)
# ---------------------------------------------------------------------------

class BatchBucket:
    def __init__(self, chunk_x: int, chunk_z: int, material: str) -> None:
        self.chunk_x = chunk_x
        self.chunk_z = chunk_z
        self.material = material
        self.verts: list[float] = []
        self.indices: list[int] = []
        self.min_pt = [float("inf"), float("inf"), float("inf")]
        self.max_pt = [float("-inf"), float("-inf"), float("-inf")]

    def push_vert(
        self,
        px: float, py: float, pz: float,
        nx: float, ny: float, nz: float,
        u: float, v: float,
        col: tuple[float, float, float],
    ) -> int:
        idx = len(self.verts) // 11
        self.verts.extend((px, py, pz, nx, ny, nz, u, v, col[0], col[1], col[2]))
        if px < self.min_pt[0]: self.min_pt[0] = px
        if py < self.min_pt[1]: self.min_pt[1] = py
        if pz < self.min_pt[2]: self.min_pt[2] = pz
        if px > self.max_pt[0]: self.max_pt[0] = px
        if py > self.max_pt[1]: self.max_pt[1] = py
        if pz > self.max_pt[2]: self.max_pt[2] = pz
        return idx

    def push_tri_checked(
        self,
        a: tuple[float, float, float],
        b: tuple[float, float, float],
        c: tuple[float, float, float],
        uva: tuple[float, float],
        uvb: tuple[float, float],
        uvc: tuple[float, float],
        col: tuple[float, float, float],
        expected_n: tuple[float, float, float],
    ) -> None:
        e1 = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
        e2 = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
        nx = e1[1] * e2[2] - e1[2] * e2[1]
        ny = e1[2] * e2[0] - e1[0] * e2[2]
        nz = e1[0] * e2[1] - e1[1] * e2[0]
        nl = math.sqrt(nx * nx + ny * ny + nz * nz)
        if nl < 1e-9:
            return
        nx /= nl; ny /= nl; nz /= nl
        if nx * expected_n[0] + ny * expected_n[1] + nz * expected_n[2] < 0.0:
            # Flip winding so geometric front-face normal agrees with expected outward normal
            b, c = c, b
            uvb, uvc = uvc, uvb
            nx, ny, nz = -nx, -ny, -nz
        i0 = self.push_vert(a[0], a[1], a[2], nx, ny, nz, uva[0], uva[1], col)
        i1 = self.push_vert(b[0], b[1], b[2], nx, ny, nz, uvb[0], uvb[1], col)
        i2 = self.push_vert(c[0], c[1], c[2], nx, ny, nz, uvc[0], uvc[1], col)
        self.indices.extend((i0, i1, i2))


def _chunk_coords(x: float, z: float, x_min: float, z_min: float, chunk_size_m: float) -> tuple[int, int]:
    return int(math.floor((x - x_min) / chunk_size_m)), int(math.floor((z - z_min) / chunk_size_m))


def _sample_footprint_terrain_minmax(
    terrain: TerrainSampler,
    outer: list[tuple[float, float]],
    inners: list[list[tuple[float, float]]],
) -> tuple[float, float]:
    xs = [p[0] for p in outer]
    zs = [p[1] for p in outer]
    min_x, max_x = min(xs), max(xs)
    min_z, max_z = min(zs), max(zs)
    ys = [terrain.get_height(x, z) for (x, z) in outer]
    for hole in inners:
        ys.extend(terrain.get_height(x, z) for (x, z) in hole)
    step = max(terrain.grid_step_m, 2.0)
    z = min_z
    while z <= max_z:
        x = min_x
        while x <= max_x:
            if point_in_polygon_with_holes(x, z, outer, inners):
                ys.append(terrain.get_height(x, z))
            x += step
        z += step
    return min(ys), max(ys)


def _subdivide_and_push_surface_tri(
    bucket: BatchBucket,
    terrain: TerrainSampler,
    a: tuple[float, float],
    b: tuple[float, float],
    c: tuple[float, float],
    offset_m: float,
    col: tuple[float, float, float],
    max_edge_m: float,
    depth: int = 0,
) -> None:
    d_ab = math.hypot(b[0] - a[0], b[1] - a[1])
    d_bc = math.hypot(c[0] - b[0], c[1] - b[1])
    d_ca = math.hypot(a[0] - c[0], a[1] - c[1])
    longest = max(d_ab, d_bc, d_ca)
    if longest > max_edge_m and depth < 5:
        if d_ab >= d_bc and d_ab >= d_ca:
            m = (0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]))
            _subdivide_and_push_surface_tri(bucket, terrain, a, m, c, offset_m, col, max_edge_m, depth + 1)
            _subdivide_and_push_surface_tri(bucket, terrain, m, b, c, offset_m, col, max_edge_m, depth + 1)
        elif d_bc >= d_ab and d_bc >= d_ca:
            m = (0.5 * (b[0] + c[0]), 0.5 * (b[1] + c[1]))
            _subdivide_and_push_surface_tri(bucket, terrain, a, b, m, offset_m, col, max_edge_m, depth + 1)
            _subdivide_and_push_surface_tri(bucket, terrain, a, m, c, offset_m, col, max_edge_m, depth + 1)
        else:
            m = (0.5 * (c[0] + a[0]), 0.5 * (c[1] + a[1]))
            _subdivide_and_push_surface_tri(bucket, terrain, a, b, m, offset_m, col, max_edge_m, depth + 1)
            _subdivide_and_push_surface_tri(bucket, terrain, m, b, c, offset_m, col, max_edge_m, depth + 1)
        return
    pa = (a[0], terrain.get_height(a[0], a[1]) + offset_m, a[1])
    pb = (b[0], terrain.get_height(b[0], b[1]) + offset_m, b[1])
    pc = (c[0], terrain.get_height(c[0], c[1]) + offset_m, c[1])
    bucket.push_tri_checked(
        pa, pb, pc,
        (a[0] * 0.25, a[1] * 0.25), (b[0] * 0.25, b[1] * 0.25), (c[0] * 0.25, c[1] * 0.25),
        col, (0.0, 1.0, 0.0),
    )


def _subdivide_polyline(pts: list[tuple[float, float]], max_seg_m: float) -> list[tuple[float, float]]:
    if len(pts) < 2:
        return pts
    out = [pts[0]]
    for i in range(len(pts) - 1):
        ax, az = pts[i]
        bx, bz = pts[i + 1]
        dist = math.hypot(bx - ax, bz - az)
        if dist < 1e-4:
            continue
        steps = max(1, int(math.ceil(dist / max_seg_m)))
        for s in range(1, steps + 1):
            t = s / steps
            out.append((ax + t * (bx - ax), az + t * (bz - az)))
    return out


# ---------------------------------------------------------------------------
# Spatial-Hash Collider & Takeoff-Pad Clearance Audit
# ---------------------------------------------------------------------------

def build_spatial_hash_colliders(
    collider_buildings: list[dict[str, Any]],
    cell_size_m: float = 32.0,
) -> dict[str, Any]:
    grid: dict[str, list[int]] = defaultdict(list)
    for idx, b in enumerate(collider_buildings):
        c0 = int(math.floor(b["minX"] / cell_size_m))
        c1 = int(math.floor(b["maxX"] / cell_size_m))
        r0 = int(math.floor(b["minZ"] / cell_size_m))
        r1 = int(math.floor(b["maxZ"] / cell_size_m))
        for cz in range(r0, r1 + 1):
            for cx in range(c0, c1 + 1):
                grid[f"{cx},{cz}"].append(idx)
    return {
        "cellSizeM": cell_size_m,
        "buildings": collider_buildings,
        "grid": dict(grid),
    }


def check_point_collision(
    colliders: dict[str, Any],
    x: float,
    y: float,
    z: float,
    pad_m: float = 0.0,
) -> dict[str, Any] | None:
    cs = float(colliders["cellSizeM"])
    pad = max(float(pad_m), 0.0)
    grid = colliders["grid"]
    c0 = int(math.floor((x - pad) / cs))
    c1 = int(math.floor((x + pad) / cs))
    r0 = int(math.floor((z - pad) / cs))
    r1 = int(math.floor((z + pad) / cs))
    seen: set[int] = set()
    buildings = colliders["buildings"]
    for cz in range(r0, r1 + 1):
        for cx in range(c0, c1 + 1):
            cand = grid.get(f"{cx},{cz}")
            if not cand:
                continue
            for idx in cand:
                if idx in seen:
                    continue
                seen.add(idx)
                b = buildings[idx]
                if (
                    x < b["minX"] - pad or x > b["maxX"] + pad
                    or z < b["minZ"] - pad or z > b["maxZ"] + pad
                    or y > b["roofY"] + pad or y < b["skirtY"]
                ):
                    continue
                outer = [(float(p[0]), float(p[1])) for p in b["outer"]]
                inners = [[(float(p[0]), float(p[1])) for p in hr] for hr in b.get("inners", [])]
                if point_in_polygon_with_holes(x, z, outer, inners):
                    return b
                if pad > 0.0 and point_within_polygon_edge_distance(x, z, outer, inners, pad):
                    return b
    return None


def find_clear_takeoff_pad(
    campus_osm: dict[str, Any],
    terrain: TerrainSampler,
    colliders: dict[str, Any],
    override_pad: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Select flattest unobstructed takeoff/landing site from real parking/square polygons."""
    def evaluate_candidate(cx: float, cz: float, heading_deg: float, source_label: str) -> dict[str, Any]:
        h_rad = math.radians(heading_deg)
        fx, fz = math.sin(h_rad), -math.cos(h_rad)
        rx, rz = math.cos(h_rad), math.sin(h_rad)
        # Check 60 m corridor (+/- 30 m along heading, +/- 8 m width)
        samples_y = []
        blocked = False
        for d_along in range(-30, 31, 6):
            for d_cross in (-6.0, 0.0, 6.0):
                px = cx + fx * d_along + rx * d_cross
                pz = cz + fz * d_along + rz * d_cross
                py = terrain.get_height(px, pz)
                samples_y.append(py)
                if check_point_collision(colliders, px, py + 2.0, pz, pad_m=2.0) is not None:
                    blocked = True
        max_slope_deg = 0.0
        for d_along in (-24.0, 0.0, 24.0):
            y0 = terrain.get_height(cx + fx * (d_along - 3.0), cz + fz * (d_along - 3.0))
            y1 = terrain.get_height(cx + fx * (d_along + 3.0), cz + fz * (d_along + 3.0))
            max_slope_deg = max(max_slope_deg, math.degrees(math.atan2(abs(y1 - y0), 6.0)))
        return {
            "x": round(cx, 3),
            "y": round(terrain.get_height(cx, cz), 3),
            "z": round(cz, 3),
            "headingDeg": round(heading_deg, 1),
            "source": source_label,
            "corridorClear": not blocked,
            "maxSlopeDeg": round(max_slope_deg, 2),
            "elevSpanM": round(max(samples_y) - min(samples_y), 3),
        }

    if override_pad is not None:
        return evaluate_candidate(
            float(override_pad["x"]),
            float(override_pad["z"]),
            float(override_pad.get("headingDeg", 0.0)),
            "config_override",
        )

    best: dict[str, Any] | None = None
    for grp in ("parking", "squares"):
        for feat in campus_osm.get(grp, []):
            outer = clean_ring(feat.get("outer", []))
            if len(outer) < 3:
                continue
            cx = sum(p[0] for p in outer) / len(outer)
            cz = sum(p[1] for p in outer) / len(outer)
            for hdg in (0.0, 45.0, 90.0, 135.0):
                cand = evaluate_candidate(cx, cz, hdg, f"{grp}:{feat.get('id')}")
                if not cand["corridorClear"]:
                    continue
                if best is None or (cand["maxSlopeDeg"], cand["elevSpanM"]) < (best["maxSlopeDeg"], best["elevSpanM"]):
                    best = cand
    return best


# ---------------------------------------------------------------------------
# Full Build Entry Point
# ---------------------------------------------------------------------------

def build_campus_geometry(
    data_dir: Path,
    chunk_size_m: float = 128.0,
    skirt_depth_m: float = 2.5,
    max_draw_calls: int = 200,
    takeoff_override: dict[str, Any] | None = None,
) -> dict[str, Any]:
    meta_path = data_dir / "meta.json"
    hm_path = data_dir / "heightmap.raw"
    osm_path = data_dir / "campus_osm.json"
    for p in (meta_path, hm_path, osm_path):
        if not p.exists():
            raise FileNotFoundError(
                f"Eksik Step 09 dosyası: {p}\n"
                "Önce internet bağlantılı makinede `python scripts/fetch_rte_kulliyesi.py` çalıştırın."
            )

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    campus_osm = json.loads(osm_path.read_text(encoding="utf-8"))
    w = int(meta["gridWidth"])
    h = int(meta["gridHeight"])
    heights = np.frombuffer(hm_path.read_bytes(), dtype="<f4").reshape((h, w))
    terrain = TerrainSampler(meta, heights)

    def assemble(curr_chunk_m: float) -> tuple[dict[tuple[int, int, str], BatchBucket], list[dict[str, Any]], list[dict[str, Any]], int, int]:
        buckets: dict[tuple[int, int, str], BatchBucket] = {}
        landmarks: list[dict[str, Any]] = []
        collider_buildings: list[dict[str, Any]] = []
        building_tris = 0
        surface_tris = 0

        def get_bucket(cx: int, cz: int, mat: str) -> BatchBucket:
            key = (cx, cz, mat)
            bkt = buckets.get(key)
            if bkt is None:
                bkt = BatchBucket(cx, cz, mat)
                buckets[key] = bkt
            return bkt

        # 1) Buildings (outer + inner courtyard holes + slope-anchored foundation skirt)
        for b in campus_osm.get("buildings", []):
            outer = ensure_upward_outer(clean_ring(b.get("outer", [])))
            if len(outer) < 3:
                continue
            inners = [ensure_hole_cw(clean_ring(hr)) for hr in b.get("inners", []) if len(clean_ring(hr)) >= 3]
            preset = classify_building_preset(b)
            height_m, h_source = resolve_building_height(b, preset)
            pal = PRESET_PALETTES[preset]

            min_y, max_y = _sample_footprint_terrain_minmax(terrain, outer, inners)
            roof_y = max_y + height_m
            skirt_y = min_y - skirt_depth_m

            cx_m = sum(p[0] for p in outer) / len(outer)
            cz_m = sum(p[1] for p in outer) / len(outer)
            ch_x, ch_z = _chunk_coords(cx_m, cz_m, terrain.x_min, terrain.z_min, curr_chunk_m)
            bkt = get_bucket(ch_x, ch_z, preset)

            # Roof triangles (ear-clipping preserving courtyard holes, +Y normal)
            roof_tris = triangulate_polygon_xz(outer, inners)
            for a, bpt, cpt in roof_tris:
                bkt.push_tri_checked(
                    (a[0], roof_y, a[1]),
                    (bpt[0], roof_y, bpt[1]),
                    (cpt[0], roof_y, cpt[1]),
                    (a[0] * 0.1, a[1] * 0.1),
                    (bpt[0] * 0.1, bpt[1] * 0.1),
                    (cpt[0] * 0.1, cpt[1] * 0.1),
                    pal["roof"],
                    (0.0, 1.0, 0.0),
                )
                building_tris += 1

            # Exterior walls (outer ring) + courtyard walls (inner rings) with skirt down to skirt_y
            def extrude_ring_walls(ring: list[tuple[float, float]]) -> None:
                nonlocal building_tris
                rn = len(ring)
                for i in range(rn):
                    p0 = ring[i]
                    p1 = ring[(i + 1) % rn]
                    ex = p1[0] - p0[0]
                    ez = p1[1] - p0[1]
                    elen = math.hypot(ex, ez)
                    if elen < 1e-4:
                        continue
                    # Right-handed Y-up outward normal for upward-CCW outer / CW inner = edge x (+Y)
                    nx = -ez / elen
                    nz = ex / elen
                    u1 = elen * 0.2
                    v_wall = (roof_y - max_y) * 0.2
                    v_skirt = (max_y - skirt_y) * 0.2
                    # Upper facade wall [max_y -> roof_y]
                    b0 = (p0[0], max_y, p0[1])
                    b1 = (p1[0], max_y, p1[1])
                    t1 = (p1[0], roof_y, p1[1])
                    t0 = (p0[0], roof_y, p0[1])
                    bkt.push_tri_checked(b0, b1, t1, (0.0, 0.0), (u1, 0.0), (u1, v_wall), pal["wall"], (nx, 0.0, nz))
                    bkt.push_tri_checked(b0, t1, t0, (0.0, 0.0), (u1, v_wall), (0.0, v_wall), pal["wall"], (nx, 0.0, nz))
                    # Foundation skirt [skirt_y -> max_y]
                    s0 = (p0[0], skirt_y, p0[1])
                    s1 = (p1[0], skirt_y, p1[1])
                    bkt.push_tri_checked(s0, s1, b1, (0.0, 0.0), (u1, 0.0), (u1, v_skirt), pal["skirt"], (nx, 0.0, nz))
                    bkt.push_tri_checked(s0, b1, b0, (0.0, 0.0), (u1, v_skirt), (0.0, v_skirt), pal["skirt"], (nx, 0.0, nz))
                    building_tris += 4

            extrude_ring_walls(outer)
            for hole in inners:
                extrude_ring_walls(hole)

            xs = [p[0] for p in outer]
            zs = [p[1] for p in outer]
            collider_buildings.append({
                "id": b.get("id"),
                "name": b.get("name"),
                "preset": preset,
                "minX": round(min(xs), 3),
                "maxX": round(max(xs), 3),
                "minZ": round(min(zs), 3),
                "maxZ": round(max(zs), 3),
                "baseMinY": round(min_y, 3),
                "baseMaxY": round(max_y, 3),
                "skirtY": round(skirt_y, 3),
                "roofY": round(roof_y, 3),
                "heightM": round(height_m, 3),
                "heightSource": h_source,
                "outer": [[round(p[0], 3), round(p[1], 3)] for p in outer],
                "inners": [[[round(p[0], 3), round(p[1], 3)] for p in hr] for hr in inners],
            })
            if b.get("name"):
                landmarks.append({
                    "id": b.get("id"),
                    "name": b["name"],
                    "preset": preset,
                    "buildingType": b.get("buildingType"),
                    "x": round(cx_m, 3),
                    "y": round(roof_y, 3),
                    "z": round(cz_m, 3),
                    "heightM": round(height_m, 3),
                })

        # 2) Named campus gates/POIs from OSM (never fabricate; deduplicate against buildings!)
        seen_landmark_ids = {str(lm.get("id")) for lm in landmarks if lm.get("id")}
        seen_landmark_keys = {
            (str(lm.get("name") or "").strip().lower(), round(float(lm["x"]), 1), round(float(lm["z"]), 1))
            for lm in landmarks
        }
        for poi in campus_osm.get("pois", []):
            cat = (poi.get("category") or "").lower()
            name = (poi.get("name") or "")
            if any(k in name.lower() for k in ("kapı", "kapi", "giriş", "giris", "gate", "nizamiye")):
                pid = str(poi.get("id") or "")
                px, pz = float(poi["x"]), float(poi["z"])
                key = (name.strip().lower(), round(px, 1), round(pz, 1))
                if (pid and pid in seen_landmark_ids) or key in seen_landmark_keys:
                    continue
                if pid:
                    seen_landmark_ids.add(pid)
                seen_landmark_keys.add(key)
                landmarks.append({
                    "id": poi.get("id"),
                    "name": name,
                    "preset": "GATE",
                    "buildingType": cat,
                    "x": round(px, 3),
                    "y": round(terrain.get_height(px, pz) + 3.0, 3),
                    "z": round(pz, 3),
                    "heightM": 3.0,
                })

        # 3) Roads (terrain-subdivided ribbons with positive z-fighting offset)
        max_seg_m = max(terrain.grid_step_m, 3.0)
        for rd in campus_osm.get("roads", []):
            hw = str(rd.get("highway", "service"))
            raw_pts = [(float(p[0]), float(p[1])) for p in rd.get("points", [])]
            if len(raw_pts) < 2:
                continue
            pts = _subdivide_polyline(raw_pts, max_seg_m)
            width_m = ROAD_WIDTHS_M.get(hw, 5.5)
            half_w = 0.5 * width_m
            mat = "WALKWAY" if hw in ("footway", "path", "pedestrian", "cycleway", "steps") else "ROAD_ASPHALT"
            off = ROAD_OFFSETS_M[mat]
            col = SURFACE_COLORS[mat]
            for i in range(len(pts) - 1):
                p0, p1 = pts[i], pts[i + 1]
                dx, dz = p1[0] - p0[0], p1[1] - p0[1]
                seg_l = math.hypot(dx, dz)
                if seg_l < 1e-4:
                    continue
                # Right perpendicular in (x, z)
                rx = -dz / seg_l * half_w
                rz = dx / seg_l * half_w
                mid_x, mid_z = 0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1])
                ch_x, ch_z = _chunk_coords(mid_x, mid_z, terrain.x_min, terrain.z_min, curr_chunk_m)
                bkt = get_bucket(ch_x, ch_z, mat)
                l0 = (p0[0] - rx, terrain.get_height(p0[0] - rx, p0[1] - rz) + off, p0[1] - rz)
                r0 = (p0[0] + rx, terrain.get_height(p0[0] + rx, p0[1] + rz) + off, p0[1] + rz)
                l1 = (p1[0] - rx, terrain.get_height(p1[0] - rx, p1[1] - rz) + off, p1[1] - rz)
                r1 = (p1[0] + rx, terrain.get_height(p1[0] + rx, p1[1] + rz) + off, p1[1] + rz)
                bkt.push_tri_checked(l0, r0, r1, (0.0, 0.0), (1.0, 0.0), (1.0, 1.0), col, (0.0, 1.0, 0.0))
                bkt.push_tri_checked(l0, r1, l1, (0.0, 0.0), (1.0, 1.0), (0.0, 1.0), col, (0.0, 1.0, 0.0))
                surface_tris += 2

        # 4) Parking, squares & sports pitches (terrain-subdivided ear-clipped polygons)
        max_poly_edge = max(terrain.grid_step_m * 2.5, 8.0)
        for grp, mat in (("parking", "PARKING_PLAZA"), ("squares", "PARKING_PLAZA"), ("pitches", "SPORTS_PITCH")):
            off = ROAD_OFFSETS_M[mat]
            col = SURFACE_COLORS[mat]
            for feat in campus_osm.get(grp, []):
                outer = ensure_upward_outer(clean_ring(feat.get("outer", [])))
                if len(outer) < 3:
                    continue
                inners = [ensure_hole_cw(clean_ring(hr)) for hr in feat.get("inners", []) if len(clean_ring(hr)) >= 3]
                cx_m = sum(p[0] for p in outer) / len(outer)
                cz_m = sum(p[1] for p in outer) / len(outer)
                ch_x, ch_z = _chunk_coords(cx_m, cz_m, terrain.x_min, terrain.z_min, curr_chunk_m)
                bkt = get_bucket(ch_x, ch_z, mat)
                tris = triangulate_polygon_xz(outer, inners)
                before = len(bkt.indices)
                for a, bpt, cpt in tris:
                    _subdivide_and_push_surface_tri(bkt, terrain, a, bpt, cpt, off, col, max_poly_edge)
                surface_tris += (len(bkt.indices) - before) // 3

        return buckets, landmarks, collider_buildings, building_tris, surface_tris

    chosen_chunk_m = chunk_size_m
    buckets, landmarks, collider_buildings, building_tris, surface_tris = assemble(chosen_chunk_m)
    if len(buckets) > max_draw_calls and chosen_chunk_m < 256.0:
        chosen_chunk_m = 256.0
        buckets, landmarks, collider_buildings, building_tris, surface_tris = assemble(chosen_chunk_m)
    if len(buckets) > max_draw_calls:
        # Global preset-merged fallback to guarantee draw call target < 200
        chosen_chunk_m = max(float(meta["sizeXM"]), float(meta["sizeZM"]), 256.0)
        buckets, landmarks, collider_buildings, building_tris, surface_tris = assemble(chosen_chunk_m)

    # Write packed binary buffer & manifest
    bin_bytes = bytearray()
    batches: list[dict[str, Any]] = []
    for (_, _, _), bkt in sorted(buckets.items(), key=lambda kv: (kv[0][2], kv[0][0], kv[0][1])):
        if not bkt.indices:
            continue
        v_off = len(bin_bytes)
        v_arr = np.array(bkt.verts, dtype="<f4")
        bin_bytes.extend(v_arr.tobytes())
        i_off = len(bin_bytes)
        i_arr = np.array(bkt.indices, dtype="<u4")
        bin_bytes.extend(i_arr.tobytes())
        batches.append({
            "chunkX": bkt.chunk_x,
            "chunkZ": bkt.chunk_z,
            "material": bkt.material,
            "vertexOffsetBytes": v_off,
            "vertexCount": len(bkt.verts) // 11,
            "indexOffsetBytes": i_off,
            "indexCount": len(bkt.indices),
            "triCount": len(bkt.indices) // 3,
            "boundsMin": [round(v, 3) for v in bkt.min_pt],
            "boundsMax": [round(v, 3) for v in bkt.max_pt],
        })

    colliders = build_spatial_hash_colliders(collider_buildings, cell_size_m=32.0)
    takeoff_pad = find_clear_takeoff_pad(campus_osm, terrain, colliders, override_pad=takeoff_override)

    geom_path = data_dir / "campus_geometry.bin"
    geom_path.write_bytes(bytes(bin_bytes))

    manifest = {
        "schema": "supernova.campus_geometry",
        "schemaVersion": 1,
        "mapId": meta.get("mapId", "RTE_KULLIYESI"),
        "binaryFile": "campus_geometry.bin",
        "vertexStrideFloats": 11,
        "vertexLayout": "pos3_norm3_uv2_color3_f32le",
        "indexType": "uint32_le",
        "chunkSizeM": chosen_chunk_m,
        "skirtDepthM": skirt_depth_m,
        "drawCallCount": len(batches),
        "buildingCount": len(collider_buildings),
        "buildingTriCount": building_tris,
        "surfaceTriCount": surface_tris,
        "totalTriCount": building_tris + surface_tris,
        "landmarksCount": len(landmarks),
        "takeoffPad": takeoff_pad,
        "batches": batches,
    }
    (data_dir / "campus_geometry_manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (data_dir / "campus_landmarks.json").write_text(
        json.dumps({"mapId": manifest["mapId"], "landmarks": landmarks}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    (data_dir / "campus_colliders.json").write_text(
        json.dumps(colliders, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    return manifest


def run_selftest() -> int:
    """Validate triangulation-with-holes, slope skirts, normals, z-fighting & colliders in temp dir."""
    with tempfile.TemporaryDirectory(prefix="rte_build_selftest_") as td:
        tmp = Path(td)
        w, h = 41, 41
        step = 5.0
        x_min, x_max = -100.0, 100.0
        z_min, z_max = -100.0, 100.0
        # Sloped hillside: rises northward (-Z) and gently eastward (+X)
        heights = np.zeros((h, w), dtype="<f4")
        for r in range(h):
            z = z_min + r * step
            for c in range(w):
                x = x_min + c * step
                heights[r, c] = 0.08 * (-z) + 0.03 * x
        (tmp / "heightmap.raw").write_bytes(heights.tobytes())
        meta = {
            "mapId": "SELFTEST",
            "boundsLocalM": {"xMin": x_min, "xMax": x_max, "zMin": z_min, "zMax": z_max},
            "sizeXM": x_max - x_min,
            "sizeZM": z_max - z_min,
            "gridWidth": w,
            "gridHeight": h,
            "gridStepM": step,
        }
        (tmp / "meta.json").write_text(json.dumps(meta), encoding="utf-8")

        osm_fixture = {
            "buildings": [
                {
                    "id": "r1",
                    "name": "Mühendislik Fakültesi",
                    "buildingType": "university",
                    "heightM": None,
                    "heightSource": "levels",
                    "levels": 5,
                    "outer": [[-40, -40], [-40, 0], [0, 0], [0, -40]],
                    "inners": [[[-30, -30], [-10, -30], [-10, -10], [-30, -10]]],
                },
                {
                    "id": "w2",
                    "name": "Külliye Camii",
                    "buildingType": "mosque",
                    "heightM": 21.0,
                    "heightSource": "tag",
                    "levels": None,
                    "outer": [[20, -30], [20, -10], [40, -10], [40, -30]],
                    "inners": [],
                },
                {
                    "id": "w3",
                    "name": None,
                    "buildingType": "guardhouse",
                    "heightM": None,
                    "heightSource": "unknown",
                    "levels": None,
                    "outer": [[-50, 20], [-50, 25], [-44, 25], [-44, 20]],
                    "inners": [],
                },
            ],
            "roads": [
                {"id": "hw1", "highway": "service", "points": [[-80, 15], [80, 15]]},
                {"id": "hw2", "highway": "footway", "points": [[-40, 5], [40, 5]]},
            ],
            "parking": [
                {"id": "p1", "outer": [[-75, 45], [-75, 85], [75, 85], [75, 45]], "inners": []},
            ],
            "squares": [],
            "pitches": [
                {"id": "sp1", "outer": [[48, -60], [48, -20], [80, -20], [80, -60]], "inners": []},
            ],
            "pois": [
                {"id": "n1", "name": "Ana Giriş Kapısı", "category": "amenity", "x": 0.0, "z": 90.0},
            ],
        }
        (tmp / "campus_osm.json").write_text(json.dumps(osm_fixture, ensure_ascii=False), encoding="utf-8")

        manifest = build_campus_geometry(tmp, chunk_size_m=128.0, skirt_depth_m=2.5, max_draw_calls=200)
        assert manifest["buildingCount"] == 3
        assert manifest["drawCallCount"] < 200
        assert manifest["takeoffPad"] is not None and manifest["takeoffPad"]["corridorClear"] is True

        # Verify landmarks: real names only (unnamed guardhouse excluded)
        lm = json.loads((tmp / "campus_landmarks.json").read_text(encoding="utf-8"))["landmarks"]
        names = [x["name"] for x in lm]
        assert "Mühendislik Fakültesi" in names and "Külliye Camii" in names and "Ana Giriş Kapısı" in names
        assert len(lm) == 3

        # Verify binary winding/normals, zero floating buildings, and zero sunken roads
        terrain = TerrainSampler(meta, heights)
        buf = (tmp / "campus_geometry.bin").read_bytes()
        for batch in manifest["batches"]:
            va = np.frombuffer(buf, dtype="<f4", count=batch["vertexCount"] * 11, offset=batch["vertexOffsetBytes"]).reshape((-1, 11))
            ia = np.frombuffer(buf, dtype="<u4", count=batch["indexCount"], offset=batch["indexOffsetBytes"]).reshape((-1, 3))
            is_surface = batch["material"] in SURFACE_COLORS
            for t in ia:
                p0, p1, p2 = va[t[0], :3], va[t[1], :3], va[t[2], :3]
                n0 = va[t[0], 3:6]
                fn = np.cross(p1 - p0, p2 - p0)
                fn_len = float(np.linalg.norm(fn))
                assert fn_len > 1e-8
                fn /= fn_len
                assert float(np.dot(fn, n0)) > 0.999, f"Flipped normal in {batch['material']}"
                if is_surface:
                    assert n0[1] > 0.9, f"Surface normal not up: {n0}"
                    for p in (p0, p1, p2):
                        ty = terrain.get_height(float(p[0]), float(p[2]))
                        assert float(p[1]) > ty + 0.04, f"Z-fighting risk: {p[1]} <= {ty}"

        # Verify building skirt anchoring & courtyard hole collision
        col = json.loads((tmp / "campus_colliders.json").read_text(encoding="utf-8"))
        fac = [b for b in col["buildings"] if b["id"] == "r1"][0]
        mosque = [b for b in col["buildings"] if b["id"] == "w2"][0]
        mosque_idx = next(i for i, b in enumerate(col["buildings"]) if b["id"] == "w2")
        assert abs(fac["heightM"] - 19.0) < 1e-3  # 5 * 3.8 m
        assert fac["skirtY"] <= fac["baseMinY"] - 2.49
        assert check_point_collision(col, -20.0, fac["baseMaxY"] + 5.0, -20.0) is None  # inside courtyard hole!
        assert check_point_collision(col, -35.0, fac["baseMaxY"] + 5.0, -20.0) is not None  # inside wall wing!
        assert check_point_collision(col, -35.0, fac["roofY"] + 1.0, -20.0) is None  # above roof!

        # Verify pad_m horizontal edge-distance & cross-cell spatial hash scanning
        # w2 covers x=[20..40], z=[-30..-10] (cell cz=-1 only; cell boundary is z=-32.0)
        assert mosque_idx not in col["grid"].get("0,-2", []), "Precondition: cell (0,-2) must not index w2"
        hit_cross = check_point_collision(col, 30.0, mosque["baseMaxY"] + 2.0, -32.2, pad_m=2.5)
        assert hit_cross is not None and hit_cross["id"] == "w2", "Cross-cell pad_m collision missed"
        assert check_point_collision(col, 30.0, mosque["baseMaxY"] + 2.0, -32.2, pad_m=2.0) is None
        # Same-cell outer edge distance (1.5 m east of w2 wall x=40.0)
        assert check_point_collision(col, 41.5, mosque["baseMaxY"] + 2.0, -20.0, pad_m=0.0) is None
        assert check_point_collision(col, 41.5, mosque["baseMaxY"] + 2.0, -20.0, pad_m=1.0) is None
        hit_outer = check_point_collision(col, 41.5, mosque["baseMaxY"] + 2.0, -20.0, pad_m=2.0)
        assert hit_outer is not None and hit_outer["id"] == "w2", "Outer edge pad_m collision missed"
        # Courtyard inner-wall edge distance (r1 hole x=[-30..-10], z=[-30..-10]; 1.5 m from x=-30)
        assert check_point_collision(col, -20.0, fac["baseMaxY"] + 2.0, -20.0, pad_m=2.5) is None
        assert check_point_collision(col, -28.5, fac["baseMaxY"] + 2.0, -20.0, pad_m=0.0) is None
        assert check_point_collision(col, -28.5, fac["baseMaxY"] + 2.0, -20.0, pad_m=1.0) is None
        hit_inner = check_point_collision(col, -28.5, fac["baseMaxY"] + 2.0, -20.0, pad_m=2.0)
        assert hit_inner is not None and hit_inner["id"] == "r1", "Inner courtyard edge pad_m collision missed"

        # Multi-hole courtyard triangulation regression tests (shared bridge vertex & stacked/concave holes)
        def _assert_tri_exact(label: str, o_ring: list[tuple[float, float]], h_rings: list[list[tuple[float, float]]]) -> None:
            o_clean = ensure_upward_outer(clean_ring(o_ring))
            h_clean = [ensure_hole_cw(clean_ring(hr)) for hr in h_rings]
            exp_area = abs(signed_area_xz(o_clean)) - sum(abs(signed_area_xz(hr)) for hr in h_clean)
            tris = triangulate_polygon_xz(o_clean, h_clean)
            got_area = 0.0
            for a, bpt, cpt in tris:
                xz_cross = (bpt[0] - a[0]) * (cpt[1] - a[1]) - (bpt[1] - a[1]) * (cpt[0] - a[0])
                assert xz_cross < -1e-9, f"{label}: inverted/degenerate roof triangle {(a, bpt, cpt)}"
                got_area += 0.5 * (-xz_cross)
                tcx, tcz = (a[0] + bpt[0] + cpt[0]) / 3.0, (a[1] + bpt[1] + cpt[1]) / 3.0
                assert point_in_polygon_with_holes(tcx, tcz, o_clean, h_clean), f"{label}: tri centroid outside solid {(tcx, tcz)}"
            assert abs(got_area - exp_area) < 1e-2, f"{label}: area mismatch got={got_area:.3f} exp={exp_area:.3f}"

        # Case A: Rotated 3-courtyard building (modeled on r9495751 where all 3 courtyards share one outer bridge vertex)
        _assert_tri_exact(
            "rotated_3_courtyards",
            [(174.235, -77.04), (129.256, -119.627), (121.233, -112.142), (53.97, -42.633), (95.74, 0.532)],
            [
                [(131.261, -95.418), (156.739, -70.631), (143.63, -57.871), (118.75, -82.802)],
                [(112.342, -76.572), (137.82, -51.785), (124.703, -39.025), (99.823, -63.956)],
                [(94.089, -56.904), (119.567, -32.117), (106.458, -19.357), (81.569, -44.288)],
            ],
        )
        # Case B: Concave L-shaped building with 5 staggered courtyards (rays hitting reflex vertices & prior holes)
        _assert_tri_exact(
            "concave_5_courtyards",
            [(0.0, 0.0), (100.0, 0.0), (100.0, -40.0), (45.0, -40.0), (45.0, -90.0), (0.0, -90.0)],
            [
                [(10.0, -10.0), (25.0, -10.0), (25.0, -25.0), (10.0, -25.0)],
                [(40.0, -10.0), (55.0, -10.0), (55.0, -25.0), (40.0, -25.0)],
                [(70.0, -10.0), (85.0, -10.0), (85.0, -25.0), (70.0, -25.0)],
                [(10.0, -45.0), (30.0, -45.0), (30.0, -60.0), (10.0, -60.0)],
                [(10.0, -70.0), (30.0, -70.0), (30.0, -82.0), (10.0, -82.0)],
            ],
        )

        print(
            "BUILD_SELFTEST_OK:",
            json.dumps({
                "drawCalls": manifest["drawCallCount"],
                "buildingTris": manifest["buildingTriCount"],
                "surfaceTris": manifest["surfaceTriCount"],
                "landmarks": manifest["landmarksCount"],
                "takeoffPad": manifest["takeoffPad"],
            }),
        )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build batched slope-anchored RTE Campus geometry & colliders.")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR, help="Directory with Step 09 meta.json/heightmap.raw/campus_osm.json.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH, help="JSON config path.")
    parser.add_argument("--chunk-size", type=float, default=128.0, help="Spatial chunk size in meters.")
    parser.add_argument("--skirt-depth", type=float, default=2.5, help="Foundation skirt depth below min footprint terrain height (m).")
    parser.add_argument("--max-draw-calls", type=int, default=200, help="Max draw call budget.")
    parser.add_argument("--selftest", action="store_true", help="Run synthetic offline pipeline verification in temp dir.")
    args = parser.parse_args(argv)

    if args.selftest:
        return run_selftest()

    cfg = json.loads(args.config.read_text(encoding="utf-8")) if args.config.exists() else {}
    takeoff_override = cfg.get("takeoffPad")
    manifest = build_campus_geometry(
        args.data_dir.resolve(),
        chunk_size_m=float(args.chunk_size),
        skirt_depth_m=float(args.skirt_depth),
        max_draw_calls=int(args.max_draw_calls),
        takeoff_override=takeoff_override,
    )
    print(f"[TAMAM] {args.data_dir}")
    print(f"  Binalar: {manifest['buildingCount']} ({manifest['buildingTriCount']} üçgen)")
    print(f"  Yüzeyler: {manifest['surfaceTriCount']} üçgen")
    print(f"  Toplam draw call: {manifest['drawCallCount']} (chunk={manifest['chunkSizeM']} m)")
    print(f"  Landmark: {manifest['landmarksCount']}, Kalkış noktası: {manifest['takeoffPad']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
