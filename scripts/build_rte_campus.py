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
import hashlib
import json
import math
import struct
import sys
import tempfile
from collections import defaultdict
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_DATA_DIR = REPO_ROOT / "maps" / "rte_kulliyesi"
DEFAULT_CONFIG_PATH = SCRIPT_DIR / "rte_kulliyesi_config.json"

# Architectural presets & albedo palettes (matching 01-03 shader conventions)
PRESET_PALETTES: dict[str, dict[str, tuple[float, float, float]]] = {
    "FACULTY_MODERN": {
        "wall": (0.67, 0.66, 0.63),
        "roof": (0.68, 0.71, 0.74),
        "skirt": (0.39, 0.40, 0.42),
    },
    "MOSQUE": {
        "wall": (0.86, 0.83, 0.76),
        "roof": (0.46, 0.49, 0.54),
        "skirt": (0.56, 0.53, 0.49),
    },
    "ADMIN_GLASS": {
        "wall": (0.90, 0.91, 0.92),
        "roof": (0.34, 0.37, 0.42),
        "skirt": (0.52, 0.53, 0.55),
    },
    "SPORTS": {
        "wall": (0.76, 0.77, 0.78),
        "roof": (0.36, 0.42, 0.49),
        "skirt": (0.50, 0.51, 0.52),
    },
    "UTILITY": {
        "wall": (0.74, 0.71, 0.66),
        "roof": (0.48, 0.47, 0.46),
        "skirt": (0.48, 0.46, 0.43),
    },
    "SURROUNDING": {
        "wall": (0.80, 0.76, 0.69),
        "roof": (0.62, 0.37, 0.28),
        "skirt": (0.50, 0.47, 0.43),
    },
    "FACULTY_TECH": {
        "wall": (0.84, 0.77, 0.65),
        "roof": (0.68, 0.69, 0.71),
        "skirt": (0.45, 0.42, 0.37),
    },
    "HANGAR_WORKSHOP": {
        "wall": (0.90, 0.89, 0.86),
        "roof": (0.42, 0.47, 0.50),
        "skirt": (0.36, 0.38, 0.41),
    },
    "MTA_HANGAR": {
        "wall": (0.58, 0.29, 0.21),
        "roof": (0.53, 0.56, 0.58),
        "skirt": (0.26, 0.28, 0.31),
    },
    "HEALTH_CHECKER": {
        "wall": (0.92, 0.94, 0.95),
        "roof": (0.76, 0.79, 0.82),
        "skirt": (0.50, 0.53, 0.56),
    },
    "DORMITORY": {
        "wall": (0.88, 0.85, 0.79),
        "roof": (0.70, 0.67, 0.62),
        "skirt": (0.48, 0.46, 0.43),
    },
    "CONSTRUCTION_YURT": {
        "wall": (0.62, 0.62, 0.60),
        "roof": (0.58, 0.58, 0.56),
        "skirt": (0.46, 0.46, 0.44),
    },
}

SURROUNDING_WALL_PALETTES: tuple[tuple[float, float, float], ...] = (
    (0.84, 0.80, 0.72),  # warm cream
    (0.79, 0.73, 0.64),  # sand plaster
    (0.85, 0.84, 0.81),  # off-white
    (0.82, 0.75, 0.62),  # soft ochre
    (0.75, 0.74, 0.71),  # warm grey
    (0.80, 0.70, 0.61),  # muted peach-terracotta
)

SURROUNDING_ROOF_PALETTES: tuple[tuple[float, float, float], ...] = (
    (0.62, 0.35, 0.27),
    (0.68, 0.40, 0.30),
    (0.56, 0.33, 0.25),
    (0.64, 0.42, 0.32),
    (0.52, 0.36, 0.30),
)

SURFACE_COLORS: dict[str, tuple[float, float, float]] = {
    "ROAD_ASPHALT": (0.24, 0.25, 0.27),
    "WALKWAY": (0.74, 0.76, 0.78),
    "PARKING_PLAZA": (0.48, 0.47, 0.46),
    "SPORTS_PITCH": (0.21, 0.47, 0.36),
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

def _building_hash_01(bid: str, salt: int = 0) -> float:
    h = (2166136261 + salt * 16777619) & 0xFFFFFFFF
    for ch in bid:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return (h & 0xFFFFFF) / float(0xFFFFFF)


def sample_footprint_ortho_rgb(
    ortho_arr: np.ndarray | None,
    meta: dict[str, Any],
    outer: list[tuple[float, float]],
    inners: list[list[tuple[float, float]]],
) -> tuple[float, float, float] | None:
    """Sample median roof RGB from reprojected ground_ortho.jpg inside footprint."""
    if ortho_arr is None or not outer:
        return None
    oh, ow = ortho_arr.shape[:2]
    b = meta["boundsLocalM"]
    x_min, x_max = float(b["xMin"]), float(b["xMax"])
    z_min, z_max = float(b["zMin"]), float(b["zMax"])
    span_x = max(x_max - x_min, 1e-6)
    span_z = max(z_max - z_min, 1e-6)
    xs = [p[0] for p in outer]
    zs = [p[1] for p in outer]
    min_x, max_x = min(xs), max(xs)
    min_z, max_z = min(zs), max(zs)
    # Sample up to ~64 interior points (8x8 grid inside AABB filtered by polygon-with-holes)
    n_side = 8
    samples: list[np.ndarray] = []
    for rz in range(n_side):
        pz = min_z + (rz + 0.5) / n_side * (max_z - min_z)
        for rx in range(n_side):
            px = min_x + (rx + 0.5) / n_side * (max_x - min_x)
            if point_in_polygon_with_holes(px, pz, outer, inners):
                u = int(round((px - x_min) / span_x * (ow - 1)))
                v = int(round((pz - z_min) / span_z * (oh - 1)))
                if 0 <= u < ow and 0 <= v < oh:
                    samples.append(ortho_arr[v, u])
    if not samples:
        cx = sum(xs) / len(xs)
        cz = sum(zs) / len(zs)
        u = int(round((cx - x_min) / span_x * (ow - 1)))
        v = int(round((cz - z_min) / span_z * (oh - 1)))
        if 0 <= u < ow and 0 <= v < oh:
            samples.append(ortho_arr[v, u])
    if not samples:
        return None
    arr = np.stack(samples, axis=0)
    luma = 0.299 * arr[:, 0] + 0.587 * arr[:, 1] + 0.114 * arr[:, 2]
    lit = arr[luma >= 0.12]
    use = lit if len(lit) >= max(2, len(arr) // 4) else arr
    med = np.median(use, axis=0)
    return (float(np.clip(med[0], 0.08, 0.96)), float(np.clip(med[1], 0.08, 0.96)), float(np.clip(med[2], 0.08, 0.96)))


def _ring_centroid_2d(ring: list[tuple[float, float]]) -> tuple[float, float]:
    n = max(len(ring), 1)
    return sum(p[0] for p in ring) / n, sum(p[1] for p in ring) / n


def _is_star_shaped_for_pitched_roof(outer: list[tuple[float, float]]) -> tuple[bool, tuple[float, float]]:
    """Verify ring (upward-CCW in x,z) is safe for a centroid-apex hipped roof."""
    if not (3 <= len(outer) <= 8):
        return False, (0.0, 0.0)
    cx, cz = _ring_centroid_2d(outer)
    for i in range(len(outer)):
        a = outer[i]
        b = outer[(i + 1) % len(outer)]
        # For upward-CCW outer in (x,z), signed_area_xz((a, b, c)) < 0
        tri_area_2 = (b[0] - a[0]) * (cz - a[1]) - (b[1] - a[1]) * (cx - a[0])
        if tri_area_2 >= -1e-2:
            return False, (cx, cz)
    return True, (cx, cz)


def pair_faculty_courtyard_wings(
    buildings: list[dict[str, Any]],
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Pair OSM U-shaped `building=roof, layer=1` wings with enclosing host faculty squares.

    Returns (host_info_by_id, wing_info_by_id).
    """
    candidates: list[tuple[int, dict[str, Any], list[tuple[float, float]], float]] = []
    for idx, b in enumerate(buildings):
        btype = str(b.get("buildingType") or "").strip().lower()
        if btype in ("no", "none", "ruins", "roof"):
            continue
        outer = ensure_upward_outer(clean_ring(b.get("outer", [])))
        if len(outer) < 3:
            continue
        area = abs(signed_area_xz(outer))
        candidates.append((idx, b, outer, area))

    host_info: dict[str, dict[str, Any]] = {}
    wing_info: dict[str, dict[str, Any]] = {}
    for w_b in buildings:
        btype = str(w_b.get("buildingType") or "").strip().lower()
        if btype != "roof" or str(w_b.get("layer", "")).strip() != "1":
            continue
        w_outer = ensure_upward_outer(clean_ring(w_b.get("outer", [])))
        if len(w_outer) < 3:
            continue
        w_area = abs(signed_area_xz(w_outer))
        if w_area < 250.0:
            continue
        wcx, wcz = _ring_centroid_2d(w_outer)
        best_host = None
        best_host_area = float("inf")
        for _, h_b, h_outer, h_area in candidates:
            if h_area <= w_area * 1.05:
                continue
            h_inners = [ensure_hole_cw(clean_ring(hr)) for hr in h_b.get("inners", []) if len(clean_ring(hr)) >= 3]
            hits = sum(1 for (vx, vz) in w_outer if point_in_polygon_with_holes(vx, vz, h_outer, h_inners))
            if point_in_polygon_with_holes(wcx, wcz, h_outer, h_inners) or hits >= max(3, len(w_outer) // 2):
                if h_area < best_host_area:
                    best_host_area = h_area
                    best_host = h_b
        if best_host is not None:
            hid = str(best_host.get("id") or "")
            wid = str(w_b.get("id") or "")
            host_levels = best_host.get("levels")
            wing_levels = w_b.get("levels")
            try:
                hl = float(host_levels) if host_levels is not None else 0.0
            except (TypeError, ValueError):
                hl = 0.0
            try:
                wl = float(wing_levels) if wing_levels is not None else 0.0
            except (TypeError, ValueError):
                wl = 0.0
            # Authentic Marmara two-tier pavilions: 2-story courtyard plinth (7.2 m) + 4-story U-wings (15.2 m)
            eff_levels = max(hl, wl, 4.0)
            wing_h = min(eff_levels * 3.8, 15.2)
            host_info[hid] = {
                "role": "COURTYARD_PLINTH",
                "heightM": 7.2,
                "wingId": wid,
            }
            wing_info[wid] = {
                "role": "FACULTY_WING",
                "hostId": hid,
                "inheritedName": best_host.get("name"),
                "heightM": round(wing_h, 3),
                "preset": "FACULTY_MODERN",
            }
    return host_info, wing_info


SLATE_TEAL_ROOF: tuple[float, float, float] = (0.66, 0.69, 0.72)
CREAM_ROOF_DECK: tuple[float, float, float] = (0.87, 0.86, 0.82)


def _segs_intersect_2d(
    a: tuple[float, float], b: tuple[float, float],
    c: tuple[float, float], d: tuple[float, float],
) -> bool:
    def _orient(p: tuple[float, float], q: tuple[float, float], r: tuple[float, float]) -> float:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    o1 = _orient(a, b, c)
    o2 = _orient(a, b, d)
    o3 = _orient(c, d, a)
    o4 = _orient(c, d, b)
    eps = 1e-8
    return ((o1 > eps and o2 < -eps) or (o1 < -eps and o2 > eps)) and ((o3 > eps and o4 < -eps) or (o3 < -eps and o4 > eps))


def _inset_ring_xz(ring: list[tuple[float, float]], inset_m: float) -> list[tuple[float, float]] | None:
    """Compute a safe inward mitered offset for an upward-CCW ring in (x, z); None if degenerate."""
    n = len(ring)
    if n < 3:
        return None
    out: list[tuple[float, float]] = []
    for i in range(n):
        p_prev = ring[(i - 1) % n]
        p_cur = ring[i]
        p_next = ring[(i + 1) % n]
        e1x, e1z = p_cur[0] - p_prev[0], p_cur[1] - p_prev[1]
        e2x, e2z = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
        l1 = math.hypot(e1x, e1z)
        l2 = math.hypot(e2x, e2z)
        if l1 < 0.2 or l2 < 0.2:
            return None
        n1x, n1z = e1z / l1, -e1x / l1
        n2x, n2z = e2z / l2, -e2x / l2
        bx, bz = n1x + n2x, n1z + n2z
        bl = math.hypot(bx, bz)
        if bl < 1e-4:
            out.append((p_cur[0] + n1x * inset_m, p_cur[1] + n1z * inset_m))
            continue
        bx /= bl
        bz /= bl
        cos_half = bx * n1x + bz * n1z
        if cos_half < 0.35:
            return None
        dist = min(inset_m / cos_half, inset_m * 2.2)
        out.append((p_cur[0] + bx * dist, p_cur[1] + bz * dist))
    # Edge-direction inversion guard (prevents collapsed/reversed edges on thin concave U-wings)
    for i in range(n):
        ox0, oz0 = ring[i]
        ox1, oz1 = ring[(i + 1) % n]
        nx0, nz0 = out[i]
        nx1, nz1 = out[(i + 1) % n]
        if (ox1 - ox0) * (nx1 - nx0) + (oz1 - oz0) * (nz1 - nz0) <= 0.0:
            return None
    # Non-adjacent edge self-intersection guard
    for i in range(n):
        a, b = out[i], out[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            if _segs_intersect_2d(a, b, out[j], out[(j + 1) % n]):
                return None
    orig_area = abs(signed_area_xz(ring))
    new_area = signed_area_xz(out)
    if new_area >= 0.0 or abs(new_area) >= orig_area * 0.999 or abs(new_area) < orig_area * 0.06:
        return None
    return out


def _try_inset_ring_xz(
    ring: list[tuple[float, float]],
    distances: tuple[float, ...] = (3.2, 2.4, 1.7),
) -> list[tuple[float, float]] | None:
    """Return the first valid inward-offset ring from candidate inset distances."""
    for d in distances:
        res = _inset_ring_xz(ring, d)
        if res is not None:
            return res
    return None


def _push_wall_box_extrusion(
    bkt: BatchBucket,
    p0: tuple[float, float],
    p1: tuple[float, float],
    nx: float,
    nz: float,
    y0: float,
    y1: float,
    depth_m: float,
    col: tuple[float, float, float],
    uv_v: float = -200.0,
) -> int:
    """Emit a 3D outward architectural projection (10 tris, v=-200.0 trim marker, zero windows)."""
    ex, ez = p1[0] - p0[0], p1[1] - p0[1]
    elen = math.hypot(ex, ez)
    if elen < 1e-4 or y1 <= y0 + 1e-4 or depth_m < 1e-4:
        return 0
    tx, tz = ex / elen, ez / elen
    q0 = (p0[0] + nx * depth_m, p0[1] + nz * depth_m)
    q1 = (p1[0] + nx * depth_m, p1[1] + nz * depth_m)
    u1 = elen * 0.2
    du = depth_m * 0.2
    # Front vertical face
    bkt.push_tri_checked((q0[0], y0, q0[1]), (q1[0], y0, q1[1]), (q1[0], y1, q1[1]), (0.0, uv_v), (u1, uv_v), (u1, uv_v), col, (nx, 0.0, nz))
    bkt.push_tri_checked((q0[0], y0, q0[1]), (q1[0], y1, q1[1]), (q0[0], y1, q0[1]), (0.0, uv_v), (u1, uv_v), (0.0, uv_v), col, (nx, 0.0, nz))
    # Left cheek (-t)
    bkt.push_tri_checked((p0[0], y0, p0[1]), (q0[0], y0, q0[1]), (q0[0], y1, q0[1]), (0.0, uv_v), (du, uv_v), (du, uv_v), col, (-tx, 0.0, -tz))
    bkt.push_tri_checked((p0[0], y0, p0[1]), (q0[0], y1, q0[1]), (p0[0], y1, p0[1]), (0.0, uv_v), (du, uv_v), (0.0, uv_v), col, (-tx, 0.0, -tz))
    # Right cheek (+t)
    bkt.push_tri_checked((q1[0], y0, q1[1]), (p1[0], y0, p1[1]), (p1[0], y1, p1[1]), (0.0, uv_v), (du, uv_v), (du, uv_v), col, (tx, 0.0, tz))
    bkt.push_tri_checked((q1[0], y0, q1[1]), (p1[0], y1, p1[1]), (q1[0], y1, q1[1]), (0.0, uv_v), (du, uv_v), (0.0, uv_v), col, (tx, 0.0, tz))
    # Top cap (+Y)
    bkt.push_tri_checked((p0[0], y1, p0[1]), (p1[0], y1, p1[1]), (q1[0], y1, q1[1]), (0.0, uv_v), (u1, uv_v), (u1, uv_v), col, (0.0, 1.0, 0.0))
    bkt.push_tri_checked((p0[0], y1, p0[1]), (q1[0], y1, q1[1]), (q0[0], y1, q0[1]), (0.0, uv_v), (u1, uv_v), (0.0, uv_v), col, (0.0, 1.0, 0.0))
    # Bottom soffit (-Y)
    bkt.push_tri_checked((p0[0], y0, p0[1]), (q0[0], y0, q0[1]), (q1[0], y0, q1[1]), (0.0, uv_v), (0.0, uv_v), (u1, uv_v), col, (0.0, -1.0, 0.0))
    bkt.push_tri_checked((p0[0], y0, p0[1]), (q1[0], y0, q1[1]), (p1[0], y0, p1[1]), (0.0, uv_v), (u1, uv_v), (u1, uv_v), col, (0.0, -1.0, 0.0))
    return 10


def _outset_ring_xz(ring: list[tuple[float, float]], outset_m: float) -> list[tuple[float, float]] | None:
    """Compute a safe outward mitered offset for an upward-CCW ring in (x, z); None if degenerate."""
    n = len(ring)
    if n < 3:
        return None
    out: list[tuple[float, float]] = []
    for i in range(n):
        p_prev = ring[(i - 1) % n]
        p_cur = ring[i]
        p_next = ring[(i + 1) % n]
        e1x, e1z = p_cur[0] - p_prev[0], p_cur[1] - p_prev[1]
        e2x, e2z = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
        l1 = math.hypot(e1x, e1z)
        l2 = math.hypot(e2x, e2z)
        if l1 < 0.2 or l2 < 0.2:
            return None
        # Outward normal for upward-CCW ring in (x, z)
        n1x, n1z = -e1z / l1, e1x / l1
        n2x, n2z = -e2z / l2, e2x / l2
        bx, bz = n1x + n2x, n1z + n2z
        bl = math.hypot(bx, bz)
        if bl < 1e-4:
            out.append((p_cur[0] + n1x * outset_m, p_cur[1] + n1z * outset_m))
            continue
        bx /= bl
        bz /= bl
        cos_half = bx * n1x + bz * n1z
        if cos_half < 0.35:
            return None
        dist = min(outset_m / cos_half, outset_m * 2.0)
        out.append((p_cur[0] + bx * dist, p_cur[1] + bz * dist))
    orig_area = abs(signed_area_xz(ring))
    new_area = signed_area_xz(out)
    if new_area >= 0.0 or abs(new_area) <= orig_area * 1.001 or abs(new_area) > orig_area * 2.2:
        return None
    return out


def _try_outset_ring_xz(
    ring: list[tuple[float, float]],
    distances: tuple[float, ...] = (1.95, 1.45, 0.95),
) -> list[tuple[float, float]] | None:
    """Return the first valid outward-offset ring from candidate cantilever distances."""
    for d in distances:
        res = _outset_ring_xz(ring, d)
        if res is not None:
            return res
    return None


def _footprint_obb_xz(outer: list[tuple[float, float]]) -> tuple[float, float, float, float, float, float, float, float]:
    """Return (cx, cz, ux, uz, vx, vz, half_u, half_v) aligned to PCA long axis of footprint."""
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
    u_min, u_max = min(us), max(us)
    v_min, v_max = min(vs), max(vs)
    cu = 0.5 * (u_min + u_max)
    cv = 0.5 * (v_min + v_max)
    # Re-center on OBB midpoint (handles slightly asymmetric polygons cleanly)
    ocx = cx + ux * cu + vx * cv
    ocz = cz + uz * cu + vz * cv
    half_u = 0.5 * (u_max - u_min)
    half_v = 0.5 * (v_max - v_min)
    # Ensure u is ALWAYS the long axis (ridge runs along u)
    if half_v > half_u:
        ux, uz, vx, vz = vx, vz, -ux, -uz
        half_u, half_v = half_v, half_u
    return ocx, ocz, ux, uz, vx, vz, half_u, half_v


def _push_gabled_hangar_roof(
    bkt: BatchBucket,
    outer: list[tuple[float, float]],
    eave_y: float,
    ridge_rise_m: float,
    overhang_m: float,
    roof_col: tuple[float, float, float],
    gable_wall_col: tuple[float, float, float],
    fascia_col: tuple[float, float, float],
    trim_accent_cols: tuple[tuple[float, float, float], ...] | None = None,
    ridge_axis_xz: tuple[float, float] | None = None,
    overhang_pos_v: float | None = None,
    overhang_neg_v: float | None = None,
) -> tuple[int, float]:
    """Build true 3D low-slope gabled standing-seam metal roof aligned to PCA or locked seam axis.

    Per-side overhangs (``overhang_pos_v`` / ``overhang_neg_v``) default to ``overhang_m``;
    set a touching neighbor side to ``0.0`` so adjacent hangars never clip each other's walls.
    Returns (tris_added, ridge_y).
    """
    if ridge_axis_xz is not None:
        rax, raz = float(ridge_axis_xz[0]), float(ridge_axis_xz[1])
        rl = math.hypot(rax, raz) or 1.0
        ux, uz = rax / rl, raz / rl
        vx, vz = -uz, ux
        # Keep +v consistently pointing toward +X (matching touching seam ordering _2 -> _1 -> r18043735)
        if vx < 0.0:
            vx, vz = -vx, -vz
        us = [p[0] * ux + p[1] * uz for p in outer]
        vs = [p[0] * vx + p[1] * vz for p in outer]
        u_min, u_max = min(us), max(us)
        v_min, v_max = min(vs), max(vs)
        cu = 0.5 * (u_min + u_max)
        cv = 0.5 * (v_min + v_max)
        ocx = ux * cu + vx * cv
        ocz = uz * cu + vz * cv
        half_u = 0.5 * (u_max - u_min)
        half_v = 0.5 * (v_max - v_min)
    else:
        ocx, ocz, ux, uz, vx, vz, half_u, half_v = _footprint_obb_xz(outer)
    if half_u < 1.0 or half_v < 1.0:
        return 0, eave_y
    ov_pos_v = overhang_m if overhang_pos_v is None else max(0.0, float(overhang_pos_v))
    ov_neg_v = overhang_m if overhang_neg_v is None else max(0.0, float(overhang_neg_v))
    hu = half_u + overhang_m
    hv_pos = half_v + ov_pos_v
    hv_neg = half_v + ov_neg_v
    ridge_y = eave_y + ridge_rise_m
    tris = 0

    def _pt(su: float, sv: float, y: float) -> tuple[float, float, float]:
        return (ocx + ux * su + vx * sv, y, ocz + uz * su + vz * sv)

    # Ridge ends & eave corners (asymmetric per-side overhangs prevent clipping touching hangars)
    r_neg = _pt(-hu, 0.0, ridge_y)
    r_pos = _pt(+hu, 0.0, ridge_y)
    e_nn = _pt(-hu, -hv_neg, eave_y)
    e_pn = _pt(+hu, -hv_neg, eave_y)
    e_np = _pt(-hu, +hv_pos, eave_y)
    e_pp = _pt(+hu, +hv_pos, eave_y)

    slope_len_pos = math.hypot(hv_pos, ridge_rise_m) or 1.0
    slope_len_neg = math.hypot(hv_neg, ridge_rise_m) or 1.0
    n_up_pos = (vx * (ridge_rise_m / slope_len_pos), hv_pos / slope_len_pos, vz * (ridge_rise_m / slope_len_pos))
    n_up_neg = (-vx * (ridge_rise_m / slope_len_neg), hv_neg / slope_len_neg, -vz * (ridge_rise_m / slope_len_neg))
    u_len = (2.0 * hu) * 0.25
    v_len_pos = slope_len_pos * 0.25
    v_len_neg = slope_len_neg * 0.25

    # Two gabled standing-seam roof slopes (+v and -v)
    bkt.push_tri_checked(e_np, e_pp, r_pos, (0.0, 0.0), (u_len, 0.0), (u_len, v_len_pos), roof_col, n_up_pos)
    bkt.push_tri_checked(e_np, r_pos, r_neg, (0.0, 0.0), (u_len, v_len_pos), (0.0, v_len_pos), roof_col, n_up_pos)
    bkt.push_tri_checked(e_pn, e_nn, r_neg, (0.0, 0.0), (u_len, 0.0), (u_len, v_len_neg), roof_col, n_up_neg)
    bkt.push_tri_checked(e_pn, r_neg, r_pos, (0.0, 0.0), (u_len, v_len_neg), (0.0, v_len_neg), roof_col, n_up_neg)
    tris += 4

    # Under-soffits only on sides that actually overhang
    soffit_col = (0.30, 0.33, 0.36)
    if ov_pos_v > 0.02:
        e_in_np = _pt(-hu, +half_v, eave_y)
        e_in_pp = _pt(+hu, +half_v, eave_y)
        bkt.push_tri_checked(e_in_np, e_np, e_pp, (0.0, -200.0), (0.0, -200.0), (u_len, -200.0), soffit_col, (0.0, -1.0, 0.0))
        bkt.push_tri_checked(e_in_np, e_pp, e_in_pp, (0.0, -200.0), (u_len, -200.0), (u_len, -200.0), soffit_col, (0.0, -1.0, 0.0))
        tris += 2
    if ov_neg_v > 0.02:
        e_in_nn = _pt(-hu, -half_v, eave_y)
        e_in_pn = _pt(+hu, -half_v, eave_y)
        bkt.push_tri_checked(e_in_pn, e_pn, e_nn, (0.0, -200.0), (0.0, -200.0), (u_len, -200.0), soffit_col, (0.0, -1.0, 0.0))
        bkt.push_tri_checked(e_in_pn, e_nn, e_in_nn, (0.0, -200.0), (u_len, -200.0), (u_len, -200.0), soffit_col, (0.0, -1.0, 0.0))
        tris += 2

    # Triangular gable end walls flush with building body (+/- half_u, v=-200.0 clean cladding)
    g_n0 = _pt(-half_u, -half_v, eave_y)
    g_n1 = _pt(-half_u, +half_v, eave_y)
    g_na = _pt(-half_u, 0.0, ridge_y)
    g_p0 = _pt(+half_u, -half_v, eave_y)
    g_p1 = _pt(+half_u, +half_v, eave_y)
    g_pa = _pt(+half_u, 0.0, ridge_y)
    bkt.push_tri_checked(g_n0, g_n1, g_na, (0.0, -200.0), (half_v * 0.4, -200.0), (half_v * 0.2, -200.0), gable_wall_col, (-ux, 0.0, -uz))
    bkt.push_tri_checked(g_p1, g_p0, g_pa, (0.0, -200.0), (half_v * 0.4, -200.0), (half_v * 0.2, -200.0), gable_wall_col, (ux, 0.0, uz))
    tris += 2

    # Crisp standing-seam ridge cap bar
    rc_half = 0.22
    rc_n0 = _pt(-hu, -rc_half, ridge_y + 0.08)
    rc_p0 = _pt(+hu, -rc_half, ridge_y + 0.08)
    rc_p1 = _pt(+hu, +rc_half, ridge_y + 0.08)
    rc_n1 = _pt(-hu, +rc_half, ridge_y + 0.08)
    bkt.push_tri_checked(rc_n0, rc_p0, rc_p1, (0.0, -200.0), (u_len, -200.0), (u_len, -200.0), fascia_col, (0.0, 1.0, 0.0))
    bkt.push_tri_checked(rc_n0, rc_p1, rc_n1, (0.0, -200.0), (u_len, -200.0), (0.0, -200.0), fascia_col, (0.0, 1.0, 0.0))
    tris += 2

    # Eave fascia trim boxes ONLY on exposed overhanging eaves (zero clipping into touching neighbors!)
    fascia_y0 = eave_y - 0.38
    fascia_y1 = eave_y + 0.14
    if ov_pos_v > 0.02:
        p_a = (ocx - ux * hu + vx * hv_pos, ocz - uz * hu + vz * hv_pos)
        p_b = (ocx + ux * hu + vx * hv_pos, ocz + uz * hu + vz * hv_pos)
        tris += _push_wall_box_extrusion(bkt, p_a, p_b, vx, vz, fascia_y0, fascia_y1, 0.18, fascia_col, -200.0)
        if trim_accent_cols:
            y_band = eave_y - 0.72
            band_h = 0.34 / float(len(trim_accent_cols))
            for idx_c, ac_col in enumerate(trim_accent_cols):
                by0 = y_band + idx_c * band_h
                tris += _push_wall_box_extrusion(bkt, p_a, p_b, vx, vz, by0, by0 + band_h, 0.24, ac_col, -200.0)
    if ov_neg_v > 0.02:
        p_a = (ocx - ux * hu - vx * hv_neg, ocz - uz * hu - vz * hv_neg)
        p_b = (ocx + ux * hu - vx * hv_neg, ocz + uz * hu - vz * hv_neg)
        tris += _push_wall_box_extrusion(bkt, p_b, p_a, -vx, -vz, fascia_y0, fascia_y1, 0.18, fascia_col, -200.0)
        if trim_accent_cols:
            y_band = eave_y - 0.72
            band_h = 0.34 / float(len(trim_accent_cols))
            for idx_c, ac_col in enumerate(trim_accent_cols):
                by0 = y_band + idx_c * band_h
                tris += _push_wall_box_extrusion(bkt, p_b, p_a, -vx, -vz, by0, by0 + band_h, 0.24, ac_col, -200.0)

    # Gable rake fascia strips on +/- hu ends (clipped to exact hv_neg / hv_pos!)
    for su_sign in (-1.0, 1.0):
        su_edge = su_sign * hu
        p_neg = _pt(su_edge, -hv_neg, eave_y)
        p_mid = _pt(su_edge, 0.0, ridge_y)
        p_pos = _pt(su_edge, +hv_pos, eave_y)
        n_end = (su_sign * ux, 0.0, su_sign * uz)
        drop = 0.34
        rake_col = trim_accent_cols[0] if trim_accent_cols else fascia_col
        bkt.push_tri_checked((p_neg[0], p_neg[1] - drop, p_neg[2]), (p_mid[0], p_mid[1] - drop, p_mid[2]), p_mid, (0.0, -200.0), (1.0, -200.0), (1.0, -200.0), rake_col, n_end)
        bkt.push_tri_checked((p_neg[0], p_neg[1] - drop, p_neg[2]), p_mid, p_neg, (0.0, -200.0), (1.0, -200.0), (0.0, -200.0), rake_col, n_end)
        bkt.push_tri_checked((p_mid[0], p_mid[1] - drop, p_mid[2]), (p_pos[0], p_pos[1] - drop, p_pos[2]), p_pos, (0.0, -200.0), (1.0, -200.0), (1.0, -200.0), rake_col, n_end)
        bkt.push_tri_checked((p_mid[0], p_mid[1] - drop, p_mid[2]), p_pos, p_mid, (0.0, -200.0), (1.0, -200.0), (0.0, -200.0), rake_col, n_end)
        tris += 4
        if trim_accent_cols:
            # Clean navy/crimson fascia band right across the exposed gable wall under the peak
            ga = (ocx + ux * (su_sign * half_u) - vx * half_v, ocz + uz * (su_sign * half_u) - vz * half_v)
            gb = (ocx + ux * (su_sign * half_u) + vx * half_v, ocz + uz * (su_sign * half_u) + vz * half_v)
            y_band = eave_y - 0.72
            band_h = 0.36 / float(len(trim_accent_cols))
            for idx_c, ac_col in enumerate(trim_accent_cols):
                by0 = y_band + idx_c * band_h
                if su_sign > 0.0:
                    tris += _push_wall_box_extrusion(bkt, gb, ga, ux, uz, by0, by0 + band_h, 0.24, ac_col, -200.0)
                else:
                    tris += _push_wall_box_extrusion(bkt, ga, gb, -ux, -uz, by0, by0 + band_h, 0.24, ac_col, -200.0)

    return tris, ridge_y


def _vec3_norm(v: tuple[float, float, float]) -> tuple[float, float, float]:
    ln = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) or 1.0
    return (v[0] / ln, v[1] / ln, v[2] / ln)


def _vec3_cross(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _make_sign_descriptor(
    sign_id: str,
    region: str,
    center: tuple[float, float, float],
    up: tuple[float, float, float],
    normal: tuple[float, float, float],
    width: float,
    height: float,
    emissive_dusk: float,
) -> dict[str, Any]:
    n = _vec3_norm(normal)
    u0 = _vec3_norm(up)
    r = _vec3_norm(_vec3_cross(u0, n))
    u = _vec3_norm(_vec3_cross(n, r))
    return {
        "id": sign_id,
        "region": region,
        "center": [round(center[0], 4), round(center[1], 4), round(center[2], 4)],
        "right": [round(r[0], 6), round(r[1], 6), round(r[2], 6)],
        "up": [round(u[0], 6), round(u[1], 6), round(u[2], 6)],
        "normal": [round(n[0], 6), round(n[1], 6), round(n[2], 6)],
        "width": round(float(width), 3),
        "height": round(float(height), 3),
        "emissiveDusk": round(float(emissive_dusk), 3),
    }


def _push_mta_architectural_scope(
    bkt: BatchBucket,
    walkway_bkt: BatchBucket | None,
    terrain: TerrainSampler,
    outer: list[tuple[float, float]],
    max_y: float,
    eave_y: float,
    ridge_y: float,
    ridge_rise: float,
) -> tuple[int, int, float, list[dict[str, Any]]]:
    """Build real TH4 Millî Teknoloji Atölyesi 3D scope & return exact right-handed signage quads.

    Adds: 2 roof skylight monitor strips, 3D rooftop standing logo frame & struts,
    NE courtyard entrance canopy (flush posts anchored into sloped terrain),
    and an interlocking grey paver forecourt apron (in WALKWAY surface bucket).
    Returns (building_tris_added, surface_tris_added, visual_top_y, sign_descriptors).
    """
    ocx, ocz, ux, uz, vx, vz, half_u, half_v = _footprint_obb_xz(outer)
    # Lock u = NW->SE (ux > 0) and v = SW->NE courtyard entrance (vx > 0, vz < 0)
    if ux < 0.0:
        ux, uz = -ux, -uz
        vx, vz = -vx, -vz
    if vz > 0.0:
        vx, vz = -vx, -vz
    if half_u < 8.0 or half_v < 5.0:
        return 0, 0, ridge_y, []

    def _pt(su: float, sv: float, y: float) -> tuple[float, float, float]:
        return (ocx + ux * su + vx * sv, y, ocz + uz * su + vz * sv)

    def _roof_y_at(sv: float) -> float:
        return ridge_y - (abs(sv) / max(half_v, 1e-4)) * ridge_rise

    b_tris = 0
    s_tris = 0
    dark_steel = (0.11, 0.13, 0.16)
    red_rail = (0.89, 0.04, 0.08)
    skylight_glass = (0.28, 0.42, 0.56)
    zinc_trim = (0.48, 0.51, 0.54)
    paver_col = SURFACE_COLORS["WALKWAY"]

    # 1) 2 longitudinal skylight light-monitor strips flush on both roof slopes near the ridge
    sl_len = min(22.0, half_u * 0.72)
    sl_half_w = 1.05
    sl_sv = 2.05
    sl_h = 0.34
    for side in (-1.0, 1.0):
        sv_c = side * sl_sv
        ry = _roof_y_at(sv_c)
        pa = (ocx - ux * sl_len + vx * sv_c, ocz - uz * sl_len + vz * sv_c)
        pb = (ocx + ux * sl_len + vx * sv_c, ocz + uz * sl_len + vz * sv_c)
        b_tris += _push_wall_box_extrusion(bkt, pa, pb, vx * side, vz * side, ry - 0.18, ry + sl_h, sl_half_w, zinc_trim, -200.0)
        b_tris += _push_wall_box_extrusion(bkt, pa, pb, vx * side, vz * side, ry + sl_h, ry + sl_h + 0.16, sl_half_w - 0.12, skylight_glass, -200.0)

    # 2) 3D Rooftop Standing Signboard Frame & Struts (NE side of ridge, centered on sb_sv, zero floating)
    sb_half_u = 11.2
    sb_sv = 2.8
    sb_y0 = ridge_y + 0.35
    sb_y1 = ridge_y + 3.65
    sb_thick = 0.28
    sb_base_y = _roof_y_at(sb_sv) - 0.25
    pa_s = (ocx - ux * sb_half_u + vx * (sb_sv - 0.5 * sb_thick), ocz - uz * sb_half_u + vz * (sb_sv - 0.5 * sb_thick))
    pb_s = (ocx + ux * sb_half_u + vx * (sb_sv - 0.5 * sb_thick), ocz + uz * sb_half_u + vz * (sb_sv - 0.5 * sb_thick))
    b_tris += _push_wall_box_extrusion(bkt, pa_s, pb_s, vx, vz, sb_y0, sb_y1, sb_thick, dark_steel, -200.0)
    # Close -v back face explicitly so both sides are solid dark steel under CCW back-face culling
    b_tris += _push_wall_box_extrusion(bkt, pb_s, pa_s, -vx, -vz, sb_y0, sb_y1, 0.04, dark_steel, -200.0)
    # Crisp flag-red #E30613 top & bottom trim rails centered symmetrically on sb_sv
    rail_thick = sb_thick + 0.08
    pa_r = (ocx - ux * sb_half_u + vx * (sb_sv - 0.5 * rail_thick), ocz - uz * sb_half_u + vz * (sb_sv - 0.5 * rail_thick))
    pb_r = (ocx + ux * sb_half_u + vx * (sb_sv - 0.5 * rail_thick), ocz + uz * sb_half_u + vz * (sb_sv - 0.5 * rail_thick))
    b_tris += _push_wall_box_extrusion(bkt, pa_r, pb_r, vx, vz, sb_y1 - 0.14, sb_y1 + 0.04, rail_thick, red_rail, -200.0)
    b_tris += _push_wall_box_extrusion(bkt, pa_r, pb_r, vx, vz, sb_y0 - 0.04, sb_y0 + 0.14, rail_thick, red_rail, -200.0)
    # 5 dark steel vertical I-post struts anchored cleanly down into the roof slope
    for k in range(5):
        su_p = -sb_half_u + 0.9 + k * ((2.0 * sb_half_u - 1.8) / 4.0)
        p_a = (ocx + ux * (su_p - 0.16) + vx * (sb_sv - 0.12), ocz + uz * (su_p - 0.16) + vz * (sb_sv - 0.12))
        p_b = (ocx + ux * (su_p + 0.16) + vx * (sb_sv - 0.12), ocz + uz * (su_p + 0.16) + vz * (sb_sv - 0.12))
        b_tris += _push_wall_box_extrusion(bkt, p_a, p_b, vx, vz, sb_base_y, sb_y0 + 0.10, 0.24, dark_steel, -200.0)
    visual_top_y = ridge_y
    crest_obstacles: list[dict[str, Any]] = []
    for k in range(11):
        su_o = -10.5 + k * (21.0 / 10.0)
        ox = ocx + ux * su_o + vx * sb_sv
        oz = ocz + uz * su_o + vz * sb_sv
        crest_obstacles.append({
            "id": f"mta_crest_sign_{k}",
            "kind": "mta_crest_sign",
            "name": "Millî Teknoloji Atölyesi (TH4)",
            "x": round(ox, 3),
            "z": round(oz, 3),
            "radiusM": 0.28,
            "minY": round(ridge_y + 0.15, 3),
            "maxY": round(sb_y1 + 0.04, 3),
        })

    # 3) Sleek 3D Entrance Canopy (saçak) on the NE courtyard facade above SE entrance bay
    # Placed over u in [+10.5, +19.5] so facade logo plaque (u in [-6.8, +8.8]) stays 100% unobstructed
    can_u0, can_u1 = 10.5, 19.5
    can_proj = 2.05
    can_y0 = max_y + 4.82
    can_y1 = max_y + 5.18
    cp_a = (ocx + ux * can_u0 + vx * (half_v + 0.5 * can_proj), ocz + uz * can_u0 + vz * (half_v + 0.5 * can_proj))
    cp_b = (ocx + ux * can_u1 + vx * (half_v + 0.5 * can_proj), ocz + uz * can_u1 + vz * (half_v + 0.5 * can_proj))
    b_tris += _push_wall_box_extrusion(bkt, cp_a, cp_b, vx, vz, can_y0, can_y1, can_proj, dark_steel, -200.0)
    cf_a = (ocx + ux * can_u0 + vx * (half_v + can_proj), ocz + uz * can_u0 + vz * (half_v + can_proj))
    cf_b = (ocx + ux * can_u1 + vx * (half_v + can_proj), ocz + uz * can_u1 + vz * (half_v + can_proj))
    b_tris += _push_wall_box_extrusion(bkt, cf_a, cf_b, vx, vz, can_y0 + 0.04, can_y1 + 0.02, 0.12, red_rail, -200.0)
    # Support posts seated cleanly below sloped terrain (zero floating!)
    for su_post in (can_u0 + 0.35, can_u1 - 0.35):
        sv_post = half_v + can_proj - 0.18
        px, pz = ocx + ux * su_post + vx * sv_post, ocz + uz * su_post + vz * sv_post
        py_bot = terrain.get_height(px, pz) - 0.50
        p_a = (ocx + ux * (su_post - 0.12) + vx * sv_post, ocz + uz * (su_post - 0.12) + vz * sv_post)
        p_b = (ocx + ux * (su_post + 0.12) + vx * sv_post, ocz + uz * (su_post + 0.12) + vz * sv_post)
        b_tris += _push_wall_box_extrusion(bkt, p_a, p_b, vx, vz, py_bot, can_y0 + 0.08, 0.22, dark_steel, -200.0)

    # 4) Interlocking Light-Grey Paver Entrance Forecourt Apron along NE wall (subdivided to hug terrain)
    if walkway_bkt is not None:
        ap_u0, ap_u1 = -16.0, 24.0
        ap_v0, ap_v1 = half_v + 0.05, half_v + 3.40
        nu = 10
        nv = 2
        off_y = 0.06
        for iu in range(nu):
            su0 = ap_u0 + (ap_u1 - ap_u0) * (iu / nu)
            su1 = ap_u0 + (ap_u1 - ap_u0) * ((iu + 1) / nu)
            for iv in range(nv):
                sv0 = ap_v0 + (ap_v1 - ap_v0) * (iv / nv)
                sv1 = ap_v0 + (ap_v1 - ap_v0) * ((iv + 1) / nv)
                q00 = _pt(su0, sv0, 0.0)
                q10 = _pt(su1, sv0, 0.0)
                q11 = _pt(su1, sv1, 0.0)
                q01 = _pt(su0, sv1, 0.0)
                p00 = (q00[0], terrain.get_height(q00[0], q00[2]) + off_y, q00[2])
                p10 = (q10[0], terrain.get_height(q10[0], q10[2]) + off_y, q10[2])
                p11 = (q11[0], terrain.get_height(q11[0], q11[2]) + off_y, q11[2])
                p01 = (q01[0], terrain.get_height(q01[0], q01[2]) + off_y, q01[2])
                walkway_bkt.push_tri_checked(p00, p10, p11, (0.0, su0), (1.0, su0), (1.0, su1), paver_col, (0.0, 1.0, 0.0))
                walkway_bkt.push_tri_checked(p00, p11, p01, (0.0, su0), (1.0, su1), (0.0, su1), paver_col, (0.0, 1.0, 0.0))
                s_tris += 2

    # 5) Exact 7 right-handed mtaSignage quads (verified zero mirror, zero z-fighting)
    slope_len = math.hypot(half_v, ridge_rise) or 1.0
    n_pos = _vec3_norm((vx * (ridge_rise / slope_len), half_v / slope_len, vz * (ridge_rise / slope_len)))
    n_neg = _vec3_norm((-vx * (ridge_rise / slope_len), half_v / slope_len, -vz * (ridge_rise / slope_len)))
    # Up the slope toward ridge:
    up_pos = _vec3_norm((-vx * (half_v / slope_len), ridge_rise / slope_len, -vz * (half_v / slope_len)))
    up_neg = _vec3_norm((vx * (half_v / slope_len), ridge_rise / slope_len, vz * (half_v / slope_len)))

    sv_roof = 0.56 * half_v
    y_roof_c = _roof_y_at(sv_roof)
    c_rne = _pt(0.0, +sv_roof, y_roof_c)
    c_rsw = _pt(0.0, -sv_roof, y_roof_c)
    c_rne_off = (c_rne[0] + n_pos[0] * 0.10, c_rne[1] + n_pos[1] * 0.10, c_rne[2] + n_pos[2] * 0.10)
    c_rsw_off = (c_rsw[0] + n_neg[0] * 0.10, c_rsw[1] + n_neg[1] * 0.10, c_rsw[2] + n_neg[2] * 0.10)

    sb_mid_y = 0.5 * (sb_y0 + sb_y1)
    half_thick_lift = 0.5 * sb_thick + 0.09
    c_cne = _pt(0.0, sb_sv + half_thick_lift, sb_mid_y)
    c_csw = _pt(0.0, sb_sv - half_thick_lift, sb_mid_y)

    # Courtyard NE brick wall logo plaque + 3 institutional plates (1.7 m clear of canopy at u=10.5)
    c_fac = _pt(1.0, half_v + 0.12, max_y + 2.68)
    # NW gable end (faces takeoffPad!) and SE gable end (faces Teknoloji Fakültesi T1/T3/TH5!)
    c_gnw = _pt(-(half_u + 0.14), 0.0, max_y + 5.75)
    c_gse = _pt(+(half_u + 0.14), 0.0, max_y + 5.75)

    sign_descs = [
        _make_sign_descriptor("roof_ne", "banner", c_rne_off, up_pos, n_pos, 32.0, 8.0, 0.25),
        _make_sign_descriptor("roof_sw", "banner", c_rsw_off, up_neg, n_neg, 32.0, 8.0, 0.25),
        _make_sign_descriptor("crest_ne", "banner", c_cne, (0.0, 1.0, 0.0), (vx, 0.0, vz), 21.6, 3.05, 1.0),
        _make_sign_descriptor("crest_sw", "banner", c_csw, (0.0, 1.0, 0.0), (-vx, 0.0, -vz), 21.6, 3.05, 1.0),
        _make_sign_descriptor("facade_ne", "facade", c_fac, (0.0, 1.0, 0.0), (vx, 0.0, vz), 15.6, 3.9, 0.35),
        _make_sign_descriptor("gable_nw", "banner", c_gnw, (0.0, 1.0, 0.0), (-ux, 0.0, -uz), 16.0, 4.0, 0.70),
        _make_sign_descriptor("gable_se", "banner", c_gse, (0.0, 1.0, 0.0), (ux, 0.0, uz), 16.0, 4.0, 0.70),
    ]
    return b_tris, s_tris, visual_top_y, sign_descs, crest_obstacles


def _make_building_code_signs(
    bid: str,
    code: str,
    subtitle: str,
    style: str,
    preset: str,
    outer: list[tuple[float, float]],
    inners: list[list[tuple[float, float]]],
    max_y: float,
    roof_y: float,
    actual_deck_y: float,
    gable_info: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    """Generate right-handed 2:1 building code sign descriptors (roof + facade/gable)."""
    signs: list[dict[str, Any]] = []
    if gable_info is not None:
        ocx, ocz, ux, uz, vx, vz, half_u, half_v = _footprint_obb_xz(outer)
        gvx, gvz = float(gable_info["vx"]), float(gable_info["vz"])
        # Align (vx, vz) to match gable_info and (ux, uz) orthogonal to it
        vx, vz = gvx, gvz
        ux, uz = -vz, vx
        if ux < 0.0:
            ux, uz = -ux, -uz
        us = [(p[0] - float(gable_info["cx"])) * ux + (p[1] - float(gable_info["cz"])) * uz for p in outer]
        vs = [(p[0] - float(gable_info["cx"])) * vx + (p[1] - float(gable_info["cz"])) * vz for p in outer]
        ocx = float(gable_info["cx"])
        ocz = float(gable_info["cz"])
        half_u = 0.5 * (max(us) - min(us))
        half_v = float(gable_info["halfV"])
        eave_y = float(gable_info["eaveY"])
        ridge_y = float(gable_info["ridgeY"])
        rise = max(0.0, ridge_y - eave_y)
        slope_len = math.hypot(half_v, rise) or 1.0
        sv_r = 0.52 * half_v
        y_r = ridge_y - (sv_r / max(half_v, 1e-4)) * rise
        n_pos = _vec3_norm((vx * (rise / slope_len), half_v / slope_len, vz * (rise / slope_len)))
        n_neg = _vec3_norm((-vx * (rise / slope_len), half_v / slope_len, -vz * (rise / slope_len)))
        up_pos = _vec3_norm((-vx * (half_v / slope_len), rise / slope_len, -vz * (half_v / slope_len)))
        up_neg = _vec3_norm((vx * (half_v / slope_len), rise / slope_len, vz * (half_v / slope_len)))
        rw = min(13.0, max(8.0, half_u * 0.65))
        rh = rw * 0.5
        c_pos = (ocx + vx * sv_r + n_pos[0] * 0.12, y_r + n_pos[1] * 0.12, ocz + vz * sv_r + n_pos[2] * 0.12)
        c_neg = (ocx - vx * sv_r + n_neg[0] * 0.12, y_r + n_neg[1] * 0.12, ocz - vz * sv_r + n_neg[2] * 0.12)
        for tag, c, up_v, n_v in (("roof_p", c_pos, up_pos, n_pos), ("roof_n", c_neg, up_neg, n_neg)):
            d = _make_sign_descriptor(f"{bid}_{tag}", "code", c, up_v, n_v, rw, rh, 0.25)
            d.update({"code": code, "subtitle": subtitle, "style": style, "kind": "roof"})
            signs.append(d)
        gw = min(8.8, max(6.0, half_v * 0.72))
        gh = gw * 0.5
        gy = max_y + min(5.7, max(4.2, (eave_y - max_y) * 0.63))
        c_gn = (ocx - ux * (half_u + 0.16), gy, ocz - uz * (half_u + 0.16))
        c_gp = (ocx + ux * (half_u + 0.16), gy, ocz + uz * (half_u + 0.16))
        for tag, c, n_v in (("gable_n", c_gn, (-ux, 0.0, -uz)), ("gable_p", c_gp, (ux, 0.0, uz))):
            d = _make_sign_descriptor(f"{bid}_{tag}", "code", c, (0.0, 1.0, 0.0), n_v, gw, gh, 0.55)
            d.update({"code": code, "subtitle": subtitle, "style": style, "kind": "facade"})
            signs.append(d)
        return signs

    # Exterior outward edges (outer is CCW in XZ => outward normal is (-ez/len, ex/len), verified by sample probe)
    cx_m, cz_m = _ring_centroid_2d(outer)
    ext_edges: list[tuple[float, float, float, float, float, float, float]] = []
    rn = len(outer)
    for i in range(rn):
        p0, p1 = outer[i], outer[(i + 1) % rn]
        ex, ez = p1[0] - p0[0], p1[1] - p0[1]
        elen = math.hypot(ex, ez)
        if elen < 18.0:
            continue
        nx, nz = -ez / elen, ex / elen
        mx, mz = 0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1])
        # Verify true outward direction (flip if sample lands inside outer)
        if point_in_ring_2d(mx + nx * 1.5, mz + nz * 1.5, outer):
            nx, nz = -nx, -nz
        ext_edges.append((elen, mx, mz, nx, nz, ex / elen, ez / elen))
    ext_edges.sort(key=lambda t: t[0], reverse=True)

    is_yemek = bid == "r18072762"
    fw = 10.0 if is_yemek else 7.6
    fh = fw * 0.5
    fy = (roof_y - 3.0) if is_yemek else (roof_y - 2.35)
    f_off = 0.48
    chosen_edges: list[tuple[float, float, float, float, float, float, float]] = []
    for e in ext_edges:
        if len(chosen_edges) >= 2:
            break
        # Prefer distinct facing sides (avoid duplicate coplanar segments)
        if any(e[3] * c[3] + e[4] * c[4] > 0.85 for c in chosen_edges):
            continue
        chosen_edges.append(e)
    if not chosen_edges and ext_edges:
        chosen_edges = ext_edges[:1]

    for idx_e, (elen, mx, mz, nx, nz, tx, tz) in enumerate(chosen_edges):
        eff_fw = min(fw, max(5.6, elen * 0.58))
        eff_fh = eff_fw * 0.5
        c_fac = (mx + nx * f_off, fy, mz + nz * f_off)
        d = _make_sign_descriptor(f"{bid}_fac_{idx_e}", "code", c_fac, (0.0, 1.0, 0.0), (nx, 0.0, nz), eff_fw, eff_fh, 0.55)
        d.update({"code": code, "subtitle": subtitle, "style": style, "kind": "facade"})
        signs.append(d)

    # Aerial rooftop code badge (strictly skip Yemekhane green skylight roof!)
    if not is_yemek and chosen_edges:
        rw_r, rh_r = 11.0, 5.5
        hrx, hrz = 0.5 * rw_r, 0.5 * rh_r
        placed_roof = False
        for (_, mx, mz, nx, nz, tx, tz) in ext_edges:
            if placed_roof:
                break
            for inward in (5.5, 6.5, 7.5, 4.5, 8.5, 3.8):
                rcx = mx - nx * inward
                rcz = mz - nz * inward
                corners_ok = True
                for su in (-hrx, hrx):
                    for sv in (-hrz, hrz):
                        px = rcx + tx * su - nx * sv
                        pz = rcz + tz * su - nz * sv
                        if not point_in_polygon_with_holes(px, pz, outer, inners):
                            corners_ok = False
                            break
                    if not corners_ok:
                        break
                if corners_ok:
                    # up points inward (-n) so standing outside facing the building reads the roof badge upright!
                    d = _make_sign_descriptor(
                        f"{bid}_roof", "code", (rcx, actual_deck_y + 0.14, rcz),
                        (-nx, 0.0, -nz), (0.0, 1.0, 0.0), rw_r, rh_r, 0.25,
                    )
                    d.update({"code": code, "subtitle": subtitle, "style": style, "kind": "roof"})
                    signs.append(d)
                    placed_roof = True
                    break
        if not placed_roof and point_in_polygon_with_holes(cx_m, cz_m, outer, inners):
            d = _make_sign_descriptor(
                f"{bid}_roof", "code", (cx_m, actual_deck_y + 0.14, cz_m),
                (0.0, 0.0, -1.0), (0.0, 1.0, 0.0), 8.0, 4.0, 0.25,
            )
            d.update({"code": code, "subtitle": subtitle, "style": style, "kind": "roof"})
            signs.append(d)
    return signs


def _qibla_rect_ring_xz(
    cx: float,
    cz: float,
    azimuth_deg: float,
    length_m: float,
    width_m: float,
) -> list[list[float]]:
    rad = math.radians(azimuth_deg)
    fx, fz = math.sin(rad), -math.cos(rad)
    rx, rz = -fz, fx
    hf = 0.5 * length_m
    hr = 0.5 * width_m
    return [
        [round(cx + s1 * hf * fx + s2 * hr * rx, 3), round(cz + s1 * hf * fz + s2 * hr * rz, 3)]
        for s1, s2 in ((-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0))
    ]


# Verified real OSM ID overrides for known main campus buildings missing
# semantic building=* tags (zero fabricated buildings or names).
CAMPUS_BUILDING_OVERRIDES: dict[str, dict[str, Any]] = {
    "r18072762": {"preset": "ADMIN_GLASS", "levels": 4.0},  # Merkezi Yemekhane & Kütüphane (15.2 m)
    "w1041524140": {"preset": "FACULTY_MODERN"},    # M5 (OSM type=yes, levels=3.0 already present -> 11.4 m)
    "w1134215291": {"preset": "UTILITY"},           # Öğrenci ve Misafir Girişi (OSM type=roof)
    "w1315895039": {"preset": "UTILITY"},           # Güney Kapısı (Aydınevler) (OSM levels=3.0 already present -> 11.4 m)
}


def load_injected_buildings(data_dir: Path) -> list[dict[str, Any]]:
    """Load transparently documented injected buildings (e.g. Külliye Camii inside w1554439698)."""
    ov_path = Path(data_dir) / "overrides.json"
    if not ov_path.exists():
        return []
    raw = json.loads(ov_path.read_text(encoding="utf-8"))
    items = raw.get("injectedBuildings") or []
    if not isinstance(items, list):
        raise ValueError("overrides.json 'injectedBuildings' must be a list")
    out: list[dict[str, Any]] = []
    for entry in items:
        if not isinstance(entry, dict):
            raise ValueError("Each injectedBuildings entry must be an object")
        bid = str(entry.get("id") or "").strip()
        src = str(entry.get("source") or "").strip()
        if not bid or not src:
            raise ValueError(f"injectedBuildings entry requires non-empty 'id' and 'source': {entry!r}")
        cx, cz = float(entry["centerXZ"][0]), float(entry["centerXZ"][1])
        az = float(entry.get("qiblaAzimuthDeg", 0.0))
        l_m = float(entry["lengthAlongQiblaM"])
        w_m = float(entry["widthM"])
        outer = _qibla_rect_ring_xz(cx, cz, az, l_m, w_m)
        inners: list[list[list[float]]] = []
        if entry.get("innerLengthM") and entry.get("innerWidthM"):
            inners.append(_qibla_rect_ring_xz(cx, cz, az, float(entry["innerLengthM"]), float(entry["innerWidthM"])))
        out.append({
            "id": bid,
            "name": entry.get("name"),
            "buildingType": "mosque" if entry.get("preset") == "MOSQUE" else "yes",
            "amenity": "place_of_worship" if entry.get("preset") == "MOSQUE" else None,
            "levels": None,
            "heightM": float(entry["heightM"]),
            "heightSource": f"override:{src}",
            "outer": outer,
            "inners": inners,
            "_injected": True,
            "_overrideEntry": dict(entry),
        })
    return out


def load_building_overrides(data_dir: Path) -> dict[str, dict[str, Any]]:
    """Load persistent per-building overrides from overrides.json (mandatory source field)."""
    merged: dict[str, dict[str, Any]] = {k: dict(v) for k, v in CAMPUS_BUILDING_OVERRIDES.items()}
    ov_path = Path(data_dir) / "overrides.json"
    if not ov_path.exists():
        return merged
    raw = json.loads(ov_path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"overrides.json must be a JSON object: {ov_path}")
    if raw.get("schema") != "supernova.rte_overrides" or raw.get("schemaVersion") != 1:
        raise ValueError(f"Unsupported overrides.json schema/version: {raw.get('schema')!r} v{raw.get('schemaVersion')!r}")
    bldgs = raw.get("buildings")
    if not isinstance(bldgs, dict):
        raise ValueError("overrides.json 'buildings' must be an object keyed by OSM ID")
    for bid, entry in bldgs.items():
        if not isinstance(entry, dict):
            raise ValueError(f"overrides.json entry for {bid!r} must be an object")
        src = entry.get("source")
        if not isinstance(src, str) or not src.strip():
            raise ValueError(f"overrides.json entry for {bid!r} requires a non-empty 'source' string")
        merged[str(bid)] = dict(entry)
    return merged


def classify_building_preset(
    b: dict[str, Any],
    in_main_campus: bool = False,
    in_health_campus: bool = False,
    area_m2: float = 0.0,
    overrides_map: dict[str, dict[str, Any]] | None = None,
) -> str:
    ov = overrides_map if overrides_map is not None else CAMPUS_BUILDING_OVERRIDES
    bid = str(b.get("id") or "")
    if bid in ov and ov[bid].get("preset"):
        return str(ov[bid]["preset"])
    name = (b.get("name") or "").lower()
    btype = (b.get("buildingType") or "").lower()
    amenity = (b.get("amenity") or "").lower()
    if amenity == "place_of_worship" or "mescit" in name or "cami" in name or "mosque" in name or btype == "mosque":
        return "MOSQUE"
    if any(k in name for k in ("rektörlük", "rektorluk", "kütüphane", "kutuphane", "kültür", "kultur", "idari", "kongre")):
        return "ADMIN_GLASS"
    if any(k in name for k in ("spor", "stadyum", "arena", "havuz", "gym")) or btype in ("sports_hall", "stadium"):
        return "SPORTS"
    is_sgk_or_center = any(k in name for k in ("sosyal güvenlik", "sosyal guvenlik", "güvenlik merkezi", "guvenlik merkezi"))
    if (
        (not is_sgk_or_center and any(k in name for k in ("güvenlik", "guvenlik", "nizamiye", "trafo", "depo", "bekçi", "bekci", "wc", "teknik", "giriş", "giris", "kapı", "kapi")))
        or btype in ("guardhouse", "shed", "garage", "service", "transformer_tower", "kiosk", "roof")
    ):
        return "UTILITY"
    if in_main_campus:
        if btype == "dormitory":
            return "DORMITORY"
        if area_m2 > 0.0 and area_m2 < 140.0:
            return "UTILITY"
        return "FACULTY_MODERN"
    if in_health_campus:
        if any(k in name for k in ("tıp", "tip", "diş", "dis", "hemşire", "hemsire", "eczac", "gastro", "hastane", "fakülte", "fakulte", "enstitü", "enstitu")) or btype == "hospital":
            return "HEALTH_CHECKER"
        if area_m2 > 0.0 and area_m2 < 140.0:
            return "UTILITY"
        return "HEALTH_CHECKER"
    if any(k in name for k in ("fakülte", "fakulte", "enstitü", "enstitu", "yüksekokul", "yuksekokul", "laboratuvar", "derslik", "amfi", "bölüm", "bolum")) or btype in ("university", "college", "school", "faculty"):
        return "FACULTY_MODERN"
    return "SURROUNDING"


def resolve_building_height(
    b: dict[str, Any],
    preset: str,
    in_main_campus: bool = False,
    area_m2: float = 0.0,
    overrides_map: dict[str, dict[str, Any]] | None = None,
) -> tuple[float, str]:
    ov = overrides_map if overrides_map is not None else CAMPUS_BUILDING_OVERRIDES
    name = (b.get("name") or "").lower()
    btype = (b.get("buildingType") or "").lower()
    bid = str(b.get("id") or "")
    entry = ov.get(bid) or {}
    ov_src = str(entry.get("source") or "").strip()
    # 0) Explicit per-building override heightM (highest priority when provided)
    if entry.get("heightM") is not None and float(entry["heightM"]) > 0.5:
        return float(entry["heightM"]), (f"override:{ov_src}" if ov_src else "override:heightM")
    # 1) Explicit height tag (raw OSM height already parsed if available)
    if b.get("heightSource") == "tag" and b.get("heightM") is not None and float(b["heightM"]) > 0.5:
        return float(b["heightM"]), "tag"
    # 2) building:levels * 3.8 m (exact Step 10 specification)
    if b.get("levels") is not None and float(b["levels"]) > 0:
        return float(b["levels"]) * 3.8, "levels_x3.8"
    # 2b) Conservative override for verified named campus buildings missing levels/height tags
    ov_lvl = entry.get("levels")
    if ov_lvl is not None and float(ov_lvl) > 0:
        return float(ov_lvl) * 3.8, "override_levels_x3.8"
    # 2c) Modest scale for campus Mescit / small mosques & Mimar Sinan dorms
    if preset == "MOSQUE" and ("mescit" in name or (area_m2 > 0.0 and area_m2 < 400.0)):
        return 8.5, "preset_default:MESCIT"
    if in_main_campus and btype == "dormitory":
        return 19.0, "preset_default:DORMITORY"
    # 3) Preset default height
    defaults = {
        "FACULTY_MODERN": 14.5 if in_main_campus else 19.0,
        "FACULTY_TECH": 15.2,
        "ADMIN_GLASS": 15.2,
        "MOSQUE": 15.0,          # main hall body height
        "SPORTS": 12.0,
        "UTILITY": 4.2,          # 1 floor
        "HANGAR_WORKSHOP": 9.0,
        "MTA_HANGAR": 9.0,
        "HEALTH_CHECKER": 22.8 if ("hastane" in name or btype == "hospital") else 19.0,
        "DORMITORY": 26.6,
        "CONSTRUCTION_YURT": 19.0,
        "SURROUNDING": 13.5,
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

    def push_tri_smooth(
        self,
        a: tuple[float, float, float],
        b: tuple[float, float, float],
        c: tuple[float, float, float],
        na: tuple[float, float, float],
        nb: tuple[float, float, float],
        nc: tuple[float, float, float],
        uva: tuple[float, float],
        uvb: tuple[float, float],
        uvc: tuple[float, float],
        col: tuple[float, float, float],
    ) -> None:
        e1 = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
        e2 = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
        fnx = e1[1] * e2[2] - e1[2] * e2[1]
        fny = e1[2] * e2[0] - e1[0] * e2[2]
        fnz = e1[0] * e2[1] - e1[1] * e2[0]
        if fnx * fnx + fny * fny + fnz * fnz < 1e-18:
            return
        avg_x = na[0] + nb[0] + nc[0]
        avg_y = na[1] + nb[1] + nc[1]
        avg_z = na[2] + nb[2] + nc[2]
        if fnx * avg_x + fny * avg_y + fnz * avg_z < 0.0:
            b, c = c, b
            nb, nc = nc, nb
            uvb, uvc = uvc, uvb
        i0 = self.push_vert(a[0], a[1], a[2], na[0], na[1], na[2], uva[0], uva[1], col)
        i1 = self.push_vert(b[0], b[1], b[2], nb[0], nb[1], nb[2], uvb[0], uvb[1], col)
        i2 = self.push_vert(c[0], c[1], c[2], nc[0], nc[1], nc[2], uvc[0], uvc[1], col)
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
                top_y = float(b.get("visualTopY", b["roofY"]))
                g_info = b.get("gable")
                if g_info is not None:
                    d_ridge = abs((x - float(g_info["cx"])) * float(g_info["vx"]) + (z - float(g_info["cz"])) * float(g_info["vz"]))
                    t_slope = min(1.0, d_ridge / max(float(g_info["halfV"]), 0.1))
                    top_y = float(g_info["ridgeY"]) - t_slope * (float(g_info["ridgeY"]) - float(g_info["eaveY"]))
                if (
                    x < b["minX"] - pad or x > b["maxX"] + pad
                    or z < b["minZ"] - pad or z > b["maxZ"] + pad
                    or y > top_y + pad or y < b["skirtY"]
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
    """Select flattest unobstructed takeoff/landing site from real parking/square polygons.

    Strictly prioritizes pads inside ``campusBoundary`` (way 179376032) closest to the
    named academic heart of Marmara RTE Külliyesi, falling back to outside only if none clear.
    """
    campus_boundary = ensure_upward_outer(clean_ring(campus_osm.get("campusBoundary", [])))
    has_boundary = len(campus_boundary) >= 3
    # Academic heart centroid (default (0,0) since fetch centers origin on academic spine)
    acad_xs: list[float] = []
    acad_zs: list[float] = []
    for b in colliders.get("buildings", []):
        nm = str(b.get("name") or "").lower().strip()
        if not nm:
            continue
        if nm in ("m1", "m2", "m3", "m4", "m5", "t1", "t2", "t3", "t4") or any(
            k in nm for k in ("aef", "iktisat", "işletme", "isletme", "siyasal", "yemekhane", "finansal", "teknoloji", "mühendislik", "muhendislik")
        ):
            acad_xs.append(0.5 * (float(b["minX"]) + float(b["maxX"])))
            acad_zs.append(0.5 * (float(b["minZ"]) + float(b["maxZ"])))
    heart_x = sum(acad_xs) / len(acad_xs) if acad_xs else 0.0
    heart_z = sum(acad_zs) / len(acad_zs) if acad_zs else 0.0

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
        dist_heart = math.hypot(cx - heart_x, cz - heart_z)
        return {
            "x": round(cx, 3),
            "y": round(terrain.get_height(cx, cz), 3),
            "z": round(cz, 3),
            "headingDeg": round(heading_deg, 1),
            "source": source_label,
            "corridorClear": not blocked,
            "maxSlopeDeg": round(max_slope_deg, 2),
            "elevSpanM": round(max(samples_y) - min(samples_y), 3),
            "distToAcademicHeartM": round(dist_heart, 1),
        }

    if override_pad is not None:
        return evaluate_candidate(
            float(override_pad["x"]),
            float(override_pad["z"]),
            float(override_pad.get("headingDeg", 0.0)),
            "config_override",
        )

    inside_candidates: list[dict[str, Any]] = []
    outside_candidates: list[dict[str, Any]] = []
    for grp in ("parking", "squares"):
        for feat in campus_osm.get(grp, []):
            outer = clean_ring(feat.get("outer", []))
            if len(outer) < 3:
                continue
            cx = sum(p[0] for p in outer) / len(outer)
            cz = sum(p[1] for p in outer) / len(outer)
            is_in = has_boundary and point_in_ring_2d(cx, cz, campus_boundary)
            for hdg in (0.0, 45.0, 90.0, 135.0, 180.0, 225.0, 270.0, 315.0):
                cand = evaluate_candidate(cx, cz, hdg, f"{grp}:{feat.get('id')}")
                if not cand["corridorClear"]:
                    continue
                if is_in:
                    inside_candidates.append(cand)
                else:
                    outside_candidates.append(cand)

    def _score(cand: dict[str, Any]) -> tuple[int, float, float, float]:
        # Prefer flat (<= 4.5 deg) pads closest to the academic heart, oriented toward the heart!
        hdg_rad = math.radians(cand["headingDeg"])
        fx, fz = math.sin(hdg_rad), -math.cos(hdg_rad)
        vx, vz = heart_x - cand["x"], heart_z - cand["z"]
        vl = math.hypot(vx, vz) or 1.0
        align = (fx * vx + fz * vz) / vl  # +1 means facing academic spine
        flat_tier = 0 if cand["maxSlopeDeg"] <= 4.5 else 1
        return (flat_tier, round(cand["distToAcademicHeartM"] / 60.0), -align, cand["maxSlopeDeg"])

    if inside_candidates:
        inside_candidates.sort(key=_score)
        best = inside_candidates[0]
        best["insideMainCampus"] = True
        return best
    if outside_candidates:
        outside_candidates.sort(key=lambda c: (c["maxSlopeDeg"], c["elevSpanM"], c["distToAcademicHeartM"]))
        best = outside_candidates[0]
        best["insideMainCampus"] = False
        return best
    return None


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

    ortho_arr: np.ndarray | None = None
    ortho_name = meta.get("groundOrthoFile")
    if ortho_name:
        ortho_path = data_dir / str(ortho_name)
        if ortho_path.exists():
            ortho_arr = np.asarray(Image.open(ortho_path).convert("RGB"), dtype=np.float32) / 255.0

    main_boundary = ensure_upward_outer(clean_ring(campus_osm.get("campusBoundary", [])))
    health_boundary = ensure_upward_outer(clean_ring(campus_osm.get("healthCampusBoundary", [])))
    has_main_bnd = len(main_boundary) >= 3
    has_health_bnd = len(health_boundary) >= 3

    raw_buildings = list(campus_osm.get("buildings", []))
    overrides_map = load_building_overrides(data_dir)
    injected_buildings = load_injected_buildings(data_dir)
    existing_ids = {str(b.get("id") or "") for b in raw_buildings}
    for ib in injected_buildings:
        if str(ib["id"]) not in existing_ids:
            raw_buildings.append(ib)
            existing_ids.add(str(ib["id"]))
    ov_file_path = data_dir / "overrides.json"
    ov_file_ids: set[str] = set()
    if ov_file_path.exists():
        ov_raw = json.loads(ov_file_path.read_text(encoding="utf-8"))
        ov_file_ids = set(str(k) for k in (ov_raw.get("buildings") or {}).keys())
    host_info_map, wing_info_map = pair_faculty_courtyard_wings(raw_buildings)

    def assemble(curr_chunk_m: float) -> tuple[dict[tuple[int, int, str], BatchBucket], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], int, int, int, int, int]:
        buckets: dict[tuple[int, int, str], BatchBucket] = {}
        landmarks: list[dict[str, Any]] = []
        collider_buildings: list[dict[str, Any]] = []
        mta_signage: list[dict[str, Any]] = []
        mta_crest_obstacles: list[dict[str, Any]] = []
        building_code_signs: list[dict[str, Any]] = []
        building_tris = 0
        surface_tris = 0
        paired_wings = 0
        pitched_roofs = 0
        override_count = 0

        def get_bucket(cx: int, cz: int, mat: str) -> BatchBucket:
            key = (cx, cz, mat)
            bkt = buckets.get(key)
            if bkt is None:
                bkt = BatchBucket(cx, cz, mat)
                buckets[key] = bkt
            return bkt

        # 1) Buildings (outer + inner courtyard holes + U-shaped wings + pitched roofs + skirts)
        for b in raw_buildings:
            btype_lc = str(b.get("buildingType") or "").strip().lower()
            if btype_lc in ("no", "none", "ruins"):
                continue
            outer = ensure_upward_outer(clean_ring(b.get("outer", [])))
            if len(outer) < 3:
                continue
            inners = [ensure_hole_cw(clean_ring(hr)) for hr in b.get("inners", []) if len(clean_ring(hr)) >= 3]
            area_m2 = abs(signed_area_xz(outer)) - sum(abs(signed_area_xz(hr)) for hr in inners)
            cx_m, cz_m = _ring_centroid_2d(outer)
            in_main = has_main_bnd and point_in_ring_2d(cx_m, cz_m, main_boundary)
            in_health = has_health_bnd and point_in_ring_2d(cx_m, cz_m, health_boundary)

            bid = str(b.get("id") or "")
            ov_entry = b.get("_overrideEntry") or overrides_map.get(bid)
            if bid in ov_file_ids or b.get("_injected"):
                override_count += 1
            h_info = host_info_map.get(bid)
            w_info = wing_info_map.get(bid)
            role = str(ov_entry.get("role") or "STANDARD") if (ov_entry and b.get("_injected")) else "STANDARD"
            b_name = (ov_entry.get("name") if (ov_entry and "name" in ov_entry) else b.get("name"))
            if w_info is not None:
                role = "FACULTY_WING"
                host_ov = overrides_map.get(str(w_info.get("hostId") or "")) or {}
                preset = (
                    str(ov_entry["preset"]) if (ov_entry and ov_entry.get("preset"))
                    else (str(host_ov["preset"]) if host_ov.get("preset") else w_info["preset"])
                )
                if ov_entry and ov_entry.get("heightM") is not None:
                    height_m = float(ov_entry["heightM"])
                    h_source = f"override:{ov_entry.get('source', 'overrides.json')}"
                elif ov_entry and ov_entry.get("preserveOsmLevels") and b.get("levels") is not None and float(b["levels"]) > 0:
                    height_m = float(b["levels"]) * 3.8
                    h_source = "levels_x3.8"
                else:
                    height_m = float(w_info["heightM"])
                    h_source = "paired_faculty_wing"
                if not b_name:
                    b_name = w_info.get("inheritedName")
                paired_wings += 1
            elif h_info is not None:
                role = "COURTYARD_PLINTH"
                preset = classify_building_preset(b, in_main, in_health, area_m2, overrides_map=overrides_map)
                if ov_entry and ov_entry.get("heightM") is not None:
                    height_m = float(ov_entry["heightM"])
                    h_source = f"override:{ov_entry.get('source', 'overrides.json')}"
                elif ov_entry and ov_entry.get("preserveOsmLevels") and b.get("levels") is not None and float(b["levels"]) > 0:
                    height_m = float(b["levels"]) * 3.8
                    h_source = "levels_x3.8"
                else:
                    height_m = float(h_info["heightM"])
                    h_source = "courtyard_plinth"
            else:
                if b.get("_injected") and ov_entry and ov_entry.get("preset"):
                    preset = str(ov_entry["preset"])
                    height_m = float(ov_entry["heightM"])
                    h_source = f"override:{ov_entry.get('source', 'overrides.json')}"
                else:
                    preset = classify_building_preset(b, in_main, in_health, area_m2, overrides_map=overrides_map)
                    height_m, h_source = resolve_building_height(b, preset, in_main, area_m2, overrides_map=overrides_map)

            pal = PRESET_PALETTES[preset]
            rnd_col = _building_hash_01(bid, 11)
            if preset == "SURROUNDING":
                wall_col = SURROUNDING_WALL_PALETTES[int(rnd_col * len(SURROUNDING_WALL_PALETTES)) % len(SURROUNDING_WALL_PALETTES)]
            elif bid == "r18072762":
                # Merkezi Yemekhane & Kütüphane: warm honey-travertine walls (yem_1.jpg & real_9.jpg)
                wall_col = (0.84, 0.72, 0.56)
            elif preset == "FACULTY_MODERN":
                shift = 0.96 + 0.07 * rnd_col
                wall_col = (min(pal["wall"][0] * shift, 0.80), min(pal["wall"][1] * shift, 0.79), min(pal["wall"][2] * shift, 0.76))
            elif preset == "FACULTY_TECH":
                shift = 0.97 + 0.05 * rnd_col
                wall_col = (min(pal["wall"][0] * shift, 0.90), min(pal["wall"][1] * shift, 0.84), min(pal["wall"][2] * shift, 0.72))
            else:
                wall_col = pal["wall"]

            skirt_col = pal["skirt"]
            if role == "COURTYARD_PLINTH":
                roof_col = (0.76, 0.72, 0.65)
            elif bid == "r18072762":
                # Lush landscaped green roof matching real_9.jpg
                roof_col = (0.36, 0.50, 0.25)
            elif preset in ("HANGAR_WORKSHOP", "MTA_HANGAR", "HEALTH_CHECKER", "DORMITORY", "CONSTRUCTION_YURT", "MOSQUE"):
                roof_col = pal["roof"]
            else:
                ortho_rgb = sample_footprint_ortho_rgb(ortho_arr, meta, outer, inners)
                if ortho_rgb is not None:
                    roof_col = ortho_rgb
                elif preset == "SURROUNDING":
                    r_idx = int(_building_hash_01(bid, 29) * len(SURROUNDING_ROOF_PALETTES)) % len(SURROUNDING_ROOF_PALETTES)
                    roof_col = SURROUNDING_ROOF_PALETTES[r_idx]
                else:
                    roof_col = pal["roof"]

            min_y, max_y = _sample_footprint_terrain_minmax(terrain, outer, inners)
            base_offset_m = float(ov_entry.get("baseOffsetM", 0.0)) if ov_entry else 0.0
            max_y += base_offset_m
            roof_y = max_y + height_m
            actual_deck_y = roof_y
            visual_top_y = roof_y
            gable_info: dict[str, Any] | None = None
            eave_outset_m = 0.0
            eave_min_y = roof_y
            eave_max_y = roof_y
            skirt_y = min_y - skirt_depth_m
            if ov_entry and ov_entry.get("skirtFloorMaxY") is not None:
                skirt_y = min(skirt_y, float(ov_entry["skirtFloorMaxY"]))

            ch_x, ch_z = _chunk_coords(cx_m, cz_m, terrain.x_min, terrain.z_min, curr_chunk_m)
            bkt = get_bucket(ch_x, ch_z, preset)

            # Determine roof shape: gable (hangars), hipped pitched (surrounding), cantilever flat (faculties/yemekhane), or flat parapet
            ov_roof_shape = str(ov_entry.get("roofShape") or "").strip().lower() if ov_entry else ""
            is_hangar_gable = preset in ("HANGAR_WORKSHOP", "MTA_HANGAR") or ov_roof_shape == "gable"
            use_pitched = False
            apex_xz = (cx_m, cz_m)
            is_fac_preset = preset in ("FACULTY_MODERN", "FACULTY_TECH")
            is_fac_terracotta = (
                is_fac_preset
                and role != "COURTYARD_PLINTH"
                and roof_col[0] > roof_col[2] + 0.08
                and not inners
            )
            if not is_hangar_gable:
                if ov_roof_shape == "pitched" and not inners:
                    use_pitched, apex_xz = _is_star_shaped_for_pitched_roof(outer)
                elif ov_roof_shape not in ("flat", "cantilever_flat") and (
                    (preset == "SURROUNDING" and not inners and 35.0 <= area_m2 <= 1000.0) or is_fac_terracotta
                ):
                    use_pitched, apex_xz = _is_star_shaped_for_pitched_roof(outer)

            if is_hangar_gable and not inners:
                ridge_rise = float(ov_entry.get("ridgeRiseM", 2.0 if preset == "MTA_HANGAR" else 2.8)) if ov_entry else (2.0 if preset == "MTA_HANGAR" else 2.8)
                hangar_overhang = 0.55
                ov_ridge_axis = None
                ov_pos_v = None
                ov_neg_v = None
                if ov_entry:
                    ra = ov_entry.get("ridgeAxisXZ")
                    if isinstance(ra, list) and len(ra) == 2:
                        ov_ridge_axis = (float(ra[0]), float(ra[1]))
                    if ov_entry.get("overhangPosV") is not None:
                        ov_pos_v = float(ov_entry["overhangPosV"])
                    if ov_entry.get("overhangNegV") is not None:
                        ov_neg_v = float(ov_entry["overhangNegV"])
                fascia_col = (0.49, 0.52, 0.54) if preset == "MTA_HANGAR" else (0.28, 0.31, 0.35)
                accent_cols = ((0.14, 0.16, 0.19), (0.89, 0.04, 0.08)) if preset == "MTA_HANGAR" else None
                g_tris, ridge_y = _push_gabled_hangar_roof(
                    bkt, outer, roof_y, ridge_rise, hangar_overhang,
                    pal["roof"], wall_col, fascia_col, trim_accent_cols=accent_cols,
                    ridge_axis_xz=ov_ridge_axis,
                    overhang_pos_v=ov_pos_v,
                    overhang_neg_v=ov_neg_v,
                )
                building_tris += g_tris
                eff_ov = max(
                    hangar_overhang if ov_pos_v is None else ov_pos_v,
                    hangar_overhang if ov_neg_v is None else ov_neg_v,
                )
                eave_outset_m = eff_ov
                eave_min_y = roof_y - 0.38
                eave_max_y = roof_y + 0.14
                visual_top_y = max(visual_top_y, ridge_y)
                # Compute exact OBB matching _push_gabled_hangar_roof for true slope-accurate collision
                if ov_ridge_axis is not None:
                    rax, raz = float(ov_ridge_axis[0]), float(ov_ridge_axis[1])
                    rl = math.hypot(rax, raz) or 1.0
                    gux, guz = rax / rl, raz / rl
                    gvx, gvz = -guz, gux
                    if gvx < 0.0:
                        gvx, gvz = -gvx, -gvz
                    gus = [p[0] * gux + p[1] * guz for p in outer]
                    gvs = [p[0] * gvx + p[1] * gvz for p in outer]
                    gcu = 0.5 * (min(gus) + max(gus))
                    gcv = 0.5 * (min(gvs) + max(gvs))
                    gocx = gux * gcu + gvx * gcv
                    gocz = guz * gcu + gvz * gcv
                    ghv = 0.5 * (max(gvs) - min(gvs))
                else:
                    gocx, gocz, _, _, gvx, gvz, _, ghv = _footprint_obb_xz(outer)
                gable_info = {
                    "cx": round(gocx, 3),
                    "cz": round(gocz, 3),
                    "vx": round(gvx, 6),
                    "vz": round(gvz, 6),
                    "halfV": round(ghv, 3),
                    "eaveY": round(roof_y, 3),
                    "ridgeY": round(ridge_y, 3),
                }
                if preset == "MTA_HANGAR":
                    wk_cx, wk_cz = _chunk_coords(cx_m, cz_m, terrain.x_min, terrain.z_min, 512.0 if has_main_bnd else curr_chunk_m)
                    wk_bkt = get_bucket(wk_cx, wk_cz, "WALKWAY")
                    mta_bt, mta_st, mta_top, mta_signs, mta_obs = _push_mta_architectural_scope(
                        bkt, wk_bkt, terrain, outer, max_y, roof_y, ridge_y, ridge_rise
                    )
                    building_tris += mta_bt
                    surface_tris += mta_st
                    visual_top_y = max(visual_top_y, mta_top)
                    mta_signage.extend(mta_signs)
                    mta_crest_obstacles.extend(mta_obs)
                pitched_roofs += 1
            elif use_pitched:
                eave_ring = _outset_ring_xz(outer, 0.55) if is_fac_terracotta else None
                if eave_ring is not None:
                    eave_outset_m = 0.55
                    eave_min_y = roof_y - 0.1
                    eave_max_y = roof_y + 0.35
                base_ring = eave_ring if eave_ring is not None else outer
                if eave_ring is not None:
                    soffit_col = (0.34, 0.31, 0.28)
                    rn = len(outer)
                    for i in range(rn):
                        o0, o1 = outer[i], outer[(i + 1) % rn]
                        e0, e1 = eave_ring[i], eave_ring[(i + 1) % rn]
                        bkt.push_tri_checked(
                            (o0[0], roof_y, o0[1]), (e0[0], roof_y, e0[1]), (e1[0], roof_y, e1[1]),
                            (0.0, 0.0), (0.0, 0.1), (0.2, 0.1), soffit_col, (0.0, -1.0, 0.0),
                        )
                        bkt.push_tri_checked(
                            (o0[0], roof_y, o0[1]), (e1[0], roof_y, e1[1]), (o1[0], roof_y, o1[1]),
                            (0.0, 0.0), (0.2, 0.1), (0.2, 0.0), soffit_col, (0.0, -1.0, 0.0),
                        )
                        building_tris += 2
                ridge_h = (2.2 if is_fac_terracotta else 1.8) + 0.8 * _building_hash_01(bid, 47)
                apex = (apex_xz[0], roof_y + ridge_h, apex_xz[1])
                visual_top_y = max(visual_top_y, roof_y + ridge_h)
                rn = len(base_ring)
                for i in range(rn):
                    p0 = base_ring[i]
                    p1 = base_ring[(i + 1) % rn]
                    a3 = (p0[0], roof_y, p0[1])
                    b3 = (p1[0], roof_y, p1[1])
                    e1 = (b3[0] - a3[0], b3[1] - a3[1], b3[2] - a3[2])
                    e2 = (apex[0] - a3[0], apex[1] - a3[1], apex[2] - a3[2])
                    nx = e1[1] * e2[2] - e1[2] * e2[1]
                    ny = e1[2] * e2[0] - e1[0] * e2[2]
                    nz = e1[0] * e2[1] - e1[1] * e2[0]
                    if ny < 0.0:
                        nx, ny, nz = -nx, -ny, -nz
                    nl = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                    exp_n = (nx / nl, ny / nl, nz / nl)
                    bkt.push_tri_checked(
                        a3, b3, apex,
                        (p0[0] * 0.15, p0[1] * 0.15),
                        (p1[0] * 0.15, p1[1] * 0.15),
                        (apex_xz[0] * 0.15, apex_xz[1] * 0.15),
                        roof_col,
                        exp_n,
                    )
                    building_tris += 1
                pitched_roofs += 1
            elif role == "COURTYARD_PLINTH":
                # Authentic Marmara 2-story courtyard plinth with floating silver-grey cantilever canopy (vali_3.jpg)
                c_eave = _try_outset_ring_xz(outer, (1.95, 1.45, 0.95))
                c_deck_ring = c_eave if c_eave is not None else outer
                c_eave_top = roof_y + 0.38
                c_inset = _try_inset_ring_xz(outer, (2.6, 1.8)) if (not inners and area_m2 >= 180.0) else None
                if c_eave is not None:
                    eave_outset_m = max(math.hypot(c_eave[0][0] - outer[0][0], c_eave[0][1] - outer[0][1]), 0.95)
                    eave_min_y = roof_y
                    eave_max_y = c_eave_top
                    soffit_col = (0.84, 0.85, 0.86)
                    fascia_col = (0.32, 0.34, 0.37)
                    rn = len(outer)
                    for i in range(rn):
                        o0, o1 = outer[i], outer[(i + 1) % rn]
                        e0, e1 = c_eave[i], c_eave[(i + 1) % rn]
                        ex, ez = e1[0] - e0[0], e1[1] - e0[1]
                        elen = math.hypot(ex, ez)
                        if elen < 1e-4:
                            continue
                        enx, enz = -ez / elen, ex / elen
                        bkt.push_tri_checked(
                            (o0[0], roof_y, o0[1]), (e0[0], roof_y, e0[1]), (e1[0], roof_y, e1[1]),
                            (0.0, -200.0), (0.0, -200.0), (elen * 0.2, -200.0), soffit_col, (0.0, -1.0, 0.0),
                        )
                        bkt.push_tri_checked(
                            (o0[0], roof_y, o0[1]), (e1[0], roof_y, e1[1]), (o1[0], roof_y, o1[1]),
                            (0.0, -200.0), (elen * 0.2, -200.0), (elen * 0.2, -200.0), soffit_col, (0.0, -1.0, 0.0),
                        )
                        bkt.push_tri_checked(
                            (e0[0], roof_y, e0[1]), (e1[0], roof_y, e1[1]), (e1[0], c_eave_top, e1[1]),
                            (0.0, -200.0), (elen * 0.2, -200.0), (elen * 0.2, -200.0), fascia_col, (enx, 0.0, enz),
                        )
                        bkt.push_tri_checked(
                            (e0[0], roof_y, e0[1]), (e1[0], c_eave_top, e1[1]), (e0[0], c_eave_top, e0[1]),
                            (0.0, -200.0), (elen * 0.2, -200.0), (0.0, -200.0), fascia_col, (enx, 0.0, enz),
                        )
                        building_tris += 4
                if c_inset is not None:
                    c_deck_y = c_eave_top + 0.55
                    rn = len(outer)
                    for i in range(rn):
                        d0, d1 = c_deck_ring[i], c_deck_ring[(i + 1) % rn]
                        i0, i1 = c_inset[i], c_inset[(i + 1) % rn]
                        a3, b3 = (d0[0], c_eave_top, d0[1]), (d1[0], c_eave_top, d1[1])
                        c3, e3 = (i1[0], c_deck_y, i1[1]), (i0[0], c_deck_y, i0[1])
                        e1v = (b3[0] - a3[0], b3[1] - a3[1], b3[2] - a3[2])
                        e2v = (c3[0] - a3[0], c3[1] - a3[1], c3[2] - a3[2])
                        nx = e1v[1] * e2v[2] - e1v[2] * e2v[1]
                        ny = e1v[2] * e2v[0] - e1v[0] * e2v[2]
                        nz = e1v[0] * e2v[1] - e1v[1] * e2v[0]
                        if ny < 0.0:
                            nx, ny, nz = -nx, -ny, -nz
                        nl = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                        en = (nx / nl, ny / nl, nz / nl)
                        bkt.push_tri_checked(a3, b3, c3, (d0[0] * 0.1, d0[1] * 0.1), (d1[0] * 0.1, d1[1] * 0.1), (i1[0] * 0.1, i1[1] * 0.1), SLATE_TEAL_ROOF, en)
                        bkt.push_tri_checked(a3, c3, e3, (d0[0] * 0.1, d0[1] * 0.1), (i1[0] * 0.1, i1[1] * 0.1), (i0[0] * 0.1, i0[1] * 0.1), SLATE_TEAL_ROOF, en)
                        building_tris += 2
                    court_col = (0.76, 0.77, 0.78)
                    for a, bpt, cpt in triangulate_polygon_xz(c_inset, []):
                        bkt.push_tri_checked(
                            (a[0], c_deck_y, a[1]), (bpt[0], c_deck_y, bpt[1]), (cpt[0], c_deck_y, cpt[1]),
                            (a[0] * 0.1, a[1] * 0.1), (bpt[0] * 0.1, bpt[1] * 0.1), (cpt[0] * 0.1, cpt[1] * 0.1),
                            court_col, (0.0, 1.0, 0.0),
                        )
                        building_tris += 1
                    actual_deck_y = c_deck_y
                else:
                    actual_deck_y = c_eave_top
                    for a, bpt, cpt in triangulate_polygon_xz(c_deck_ring, inners):
                        bkt.push_tri_checked(
                            (a[0], c_eave_top, a[1]), (bpt[0], c_eave_top, bpt[1]), (cpt[0], c_eave_top, cpt[1]),
                            (a[0] * 0.1, a[1] * 0.1), (bpt[0] * 0.1, bpt[1] * 0.1), (cpt[0] * 0.1, cpt[1] * 0.1),
                            (0.76, 0.77, 0.78), (0.0, 1.0, 0.0),
                        )
                        building_tris += 1
            elif preset in ("FACULTY_MODERN", "FACULTY_TECH", "ADMIN_GLASS") and area_m2 >= 180.0:
                # Authentic Marmara floating horizontal cantilever canopy + Yemekhane bright ivory cornice & green roof
                is_yemekhane = (bid == "r18072762")
                is_fac_any = preset in ("FACULTY_MODERN", "FACULTY_TECH")
                eave_ring = _try_outset_ring_xz(outer, (1.95, 1.45, 0.95)) if (in_main and is_fac_any) else _outset_ring_xz(outer, 1.35 if is_yemekhane else 0.95)
                eave_top = roof_y + (0.68 if is_yemekhane else 0.38)
                soffit_col = (0.93, 0.91, 0.87) if is_yemekhane else (0.84, 0.85, 0.86)
                fascia_col = (0.93, 0.91, 0.87) if is_yemekhane else ((0.32, 0.34, 0.37) if is_fac_any else (0.44, 0.47, 0.51))
                if eave_ring is not None:
                    eave_outset_m = min(1.95, max(0.55, math.hypot(eave_ring[0][0] - outer[0][0], eave_ring[0][1] - outer[0][1])))
                    eave_min_y = roof_y
                    eave_max_y = eave_top
                    rn = len(outer)
                    for i in range(rn):
                        o0, o1 = outer[i], outer[(i + 1) % rn]
                        e0, e1 = eave_ring[i], eave_ring[(i + 1) % rn]
                        ex, ez = e1[0] - e0[0], e1[1] - e0[1]
                        elen = math.hypot(ex, ez)
                        if elen < 1e-4:
                            continue
                        enx, enz = -ez / elen, ex / elen
                        bkt.push_tri_checked(
                            (o0[0], roof_y, o0[1]), (e0[0], roof_y, e0[1]), (e1[0], roof_y, e1[1]),
                            (0.0, -200.0), (0.0, -200.0), (elen * 0.2, -200.0), soffit_col, (0.0, -1.0, 0.0),
                        )
                        bkt.push_tri_checked(
                            (o0[0], roof_y, o0[1]), (e1[0], roof_y, e1[1]), (o1[0], roof_y, o1[1]),
                            (0.0, -200.0), (elen * 0.2, -200.0), (elen * 0.2, -200.0), soffit_col, (0.0, -1.0, 0.0),
                        )
                        bkt.push_tri_checked(
                            (e0[0], roof_y, e0[1]), (e1[0], roof_y, e1[1]), (e1[0], eave_top, e1[1]),
                            (0.0, -200.0), (elen * 0.2, -200.0), (elen * 0.2, -200.0), fascia_col, (enx, 0.0, enz),
                        )
                        bkt.push_tri_checked(
                            (e0[0], roof_y, e0[1]), (e1[0], eave_top, e1[1]), (e0[0], eave_top, e0[1]),
                            (0.0, -200.0), (elen * 0.2, -200.0), (0.0, -200.0), fascia_col, (enx, 0.0, enz),
                        )
                        building_tris += 4
                deck_ring = eave_ring if eave_ring is not None else outer
                inset_bevel = _try_inset_ring_xz(outer, (3.2, 2.4, 1.7)) if (not inners and area_m2 >= 260.0) else None
                if inset_bevel is not None:
                    is_main_fac = (in_main and is_fac_any)
                    deck_y = eave_top + (0.85 if is_main_fac else 0.95)
                    eave_slope_col = SLATE_TEAL_ROOF if is_main_fac else roof_col
                    deck_col = (
                        (0.75 * CREAM_ROOF_DECK[0] + 0.25 * roof_col[0],
                         0.75 * CREAM_ROOF_DECK[1] + 0.25 * roof_col[1],
                         0.75 * CREAM_ROOF_DECK[2] + 0.25 * roof_col[2])
                        if is_main_fac else roof_col
                    )
                    rn = len(outer)
                    for i in range(rn):
                        d0, d1 = deck_ring[i], deck_ring[(i + 1) % rn]
                        i0, i1 = inset_bevel[i], inset_bevel[(i + 1) % rn]
                        a3, b3 = (d0[0], eave_top, d0[1]), (d1[0], eave_top, d1[1])
                        c3, e3 = (i1[0], deck_y, i1[1]), (i0[0], deck_y, i0[1])
                        e1v = (b3[0] - a3[0], b3[1] - a3[1], b3[2] - a3[2])
                        e2v = (c3[0] - a3[0], c3[1] - a3[1], c3[2] - a3[2])
                        nx = e1v[1] * e2v[2] - e1v[2] * e2v[1]
                        ny = e1v[2] * e2v[0] - e1v[0] * e2v[2]
                        nz = e1v[0] * e2v[1] - e1v[1] * e2v[0]
                        if ny < 0.0:
                            nx, ny, nz = -nx, -ny, -nz
                        nl = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                        en = (nx / nl, ny / nl, nz / nl)
                        bkt.push_tri_checked(a3, b3, c3, (d0[0] * 0.1, d0[1] * 0.1), (d1[0] * 0.1, d1[1] * 0.1), (i1[0] * 0.1, i1[1] * 0.1), eave_slope_col, en)
                        bkt.push_tri_checked(a3, c3, e3, (d0[0] * 0.1, d0[1] * 0.1), (i1[0] * 0.1, i1[1] * 0.1), (i0[0] * 0.1, i0[1] * 0.1), eave_slope_col, en)
                        building_tris += 2
                        if is_main_fac:
                            ex, ez = i1[0] - i0[0], i1[1] - i0[1]
                            elen = math.hypot(ex, ez)
                            if elen > 0.25:
                                enx, enz = -ez / elen, ex / elen
                                coping_col = (0.76, 0.77, 0.78)
                                building_tris += _push_wall_box_extrusion(bkt, i0, i1, enx, enz, deck_y, deck_y + 0.22, 0.24, coping_col, -200.0)
                    for a, bpt, cpt in triangulate_polygon_xz(inset_bevel, []):
                        bkt.push_tri_checked(
                            (a[0], deck_y, a[1]), (bpt[0], deck_y, bpt[1]), (cpt[0], deck_y, cpt[1]),
                            (a[0] * 0.1, a[1] * 0.1), (bpt[0] * 0.1, bpt[1] * 0.1), (cpt[0] * 0.1, cpt[1] * 0.1),
                            deck_col, (0.0, 1.0, 0.0),
                        )
                        building_tris += 1
                    actual_deck_y = deck_y
                else:
                    # Clean flat roof at eave_top inside overhanging fascia (preserves inner holes!)
                    actual_deck_y = eave_top
                    for a, bpt, cpt in triangulate_polygon_xz(deck_ring, inners):
                        bkt.push_tri_checked(
                            (a[0], eave_top, a[1]), (bpt[0], eave_top, bpt[1]), (cpt[0], eave_top, cpt[1]),
                            (a[0] * 0.1, a[1] * 0.1), (bpt[0] * 0.1, bpt[1] * 0.1), (cpt[0] * 0.1, cpt[1] * 0.1),
                            roof_col, (0.0, 1.0, 0.0),
                        )
                        building_tris += 1
                    # 3D angled reflective glass skylight lanterns over the 11 inner holes on Yemekhane
                    if preset == "ADMIN_GLASS" and (bid == "r18072762" or len(inners) >= 4):
                        sky_col = (0.34, 0.56, 0.68)
                        frame_col = (0.93, 0.91, 0.87)
                        for hole in inners:
                            h_ccw = ensure_upward_outer(hole)
                            h_area = abs(signed_area_xz(h_ccw))
                            if h_area >= 250.0:
                                continue
                            h_ok, h_apex_xz = _is_star_shaped_for_pitched_roof(h_ccw)
                            if not h_ok:
                                continue
                            h_apex = (h_apex_xz[0], eave_top + 1.85, h_apex_xz[1])
                            hn = len(h_ccw)
                            for i in range(hn):
                                p0, p1 = h_ccw[i], h_ccw[(i + 1) % hn]
                                # Crisp ivory skylight curb collar rising 0.45 m above green roof
                                ex, ez = p1[0] - p0[0], p1[1] - p0[1]
                                elen = math.hypot(ex, ez)
                                if elen > 0.2:
                                    enx, enz = -ez / elen, ex / elen
                                    building_tris += _push_wall_box_extrusion(bkt, p0, p1, enx, enz, eave_top, eave_top + 0.42, 0.20, frame_col, -200.0)
                                a3, b3 = (p0[0], eave_top + 0.40, p0[1]), (p1[0], eave_top + 0.40, p1[1])
                                e1v = (b3[0] - a3[0], b3[1] - a3[1], b3[2] - a3[2])
                                e2v = (h_apex[0] - a3[0], h_apex[1] - a3[1], h_apex[2] - a3[2])
                                nx = e1v[1] * e2v[2] - e1v[2] * e2v[1]
                                ny = e1v[2] * e2v[0] - e1v[0] * e2v[2]
                                nz = e1v[0] * e2v[1] - e1v[1] * e2v[0]
                                if ny < 0.0:
                                    nx, ny, nz = -nx, -ny, -nz
                                nl = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                                bkt.push_tri_checked(
                                    a3, b3, h_apex,
                                    (0.0, -200.0), (1.0, -200.0), (0.5, -200.0),
                                    sky_col, (nx / nl, ny / nl, nz / nl),
                                )
                                building_tris += 1
                            visual_top_y = max(visual_top_y, eave_top + 1.85)
            else:
                # Flat roof triangles (ear-clipping preserving courtyard holes, +Y normal)
                roof_tris = triangulate_polygon_xz(outer, inners)
                for a, bpt, cpt in roof_tris:
                    bkt.push_tri_checked(
                        (a[0], roof_y, a[1]),
                        (bpt[0], roof_y, bpt[1]),
                        (cpt[0], roof_y, cpt[1]),
                        (a[0] * 0.1, a[1] * 0.1),
                        (bpt[0] * 0.1, bpt[1] * 0.1),
                        (cpt[0] * 0.1, cpt[1] * 0.1),
                        roof_col,
                        (0.0, 1.0, 0.0),
                    )
                    building_tris += 1

            # Exterior walls (outer ring) + courtyard walls (inner rings) with exact wall-local UV
            # Upper facade: v in [0, +height*0.2]; foundation skirt: v in [-skirt*0.2, 0] (no windows on skirt!)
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
                    nx = -ez / elen
                    nz = ex / elen
                    u1 = elen * 0.2
                    v_wall = (roof_y - max_y) * 0.2
                    v_skirt_neg = -(max_y - skirt_y) * 0.2
                    b0 = (p0[0], max_y, p0[1])
                    b1 = (p1[0], max_y, p1[1])
                    t1 = (p1[0], roof_y, p1[1])
                    t0 = (p0[0], roof_y, p0[1])
                    bkt.push_tri_checked(b0, b1, t1, (0.0, 0.0), (u1, 0.0), (u1, v_wall), wall_col, (nx, 0.0, nz))
                    bkt.push_tri_checked(b0, t1, t0, (0.0, 0.0), (u1, v_wall), (0.0, v_wall), wall_col, (nx, 0.0, nz))
                    s0 = (p0[0], skirt_y, p0[1])
                    s1 = (p1[0], skirt_y, p1[1])
                    bkt.push_tri_checked(s0, s1, b1, (0.0, v_skirt_neg), (u1, v_skirt_neg), (u1, 0.0), skirt_col, (nx, 0.0, nz))
                    bkt.push_tri_checked(s0, b1, b0, (0.0, v_skirt_neg), (u1, 0.0), (0.0, 0.0), skirt_col, (nx, 0.0, nz))
                    building_tris += 4

            extrude_ring_walls(outer)
            for hole in inners:
                extrude_ring_walls(hole)

            # True 3D architectural relief per locked preset contract
            if in_main and preset in ("FACULTY_MODERN", "FACULTY_TECH", "ADMIN_GLASS") and height_m >= 6.5:
                is_yem = (bid == "r18072762")
                is_fac_any = preset in ("FACULTY_MODERN", "FACULTY_TECH")
                ledge_col = (0.93, 0.91, 0.87) if is_yem else ((0.88, 0.83, 0.74) if preset == "FACULTY_TECH" else ((0.76, 0.76, 0.74) if is_fac_any else (0.76, 0.78, 0.81)))
                pil_col = (0.24, 0.26, 0.29) if is_yem else ((0.35, 0.34, 0.32) if preset == "FACULTY_TECH" else ((0.38, 0.40, 0.43) if is_fac_any else (0.70, 0.73, 0.77)))
                rn = len(outer)
                best_edge_idx = -1
                best_edge_len = 0.0
                for i in range(rn):
                    p0, p1 = outer[i], outer[(i + 1) % rn]
                    ex, ez = p1[0] - p0[0], p1[1] - p0[1]
                    elen = math.hypot(ex, ez)
                    if elen < 4.0:
                        continue
                    tx, tz = ex / elen, ez / elen
                    nx, nz = -ez / elen, ex / elen
                    if elen > best_edge_len:
                        best_edge_len = elen
                        best_edge_idx = i
                    # 1) Crisp stone horizontal floor slab ledges / cornices
                    for fl_off in (3.8, 7.6, 11.4):
                        ly = max_y + fl_off
                        if ly < roof_y - 0.8:
                            l_depth = 0.46 if is_yem else 0.28
                            l_half_h = 0.24 if is_yem else 0.17
                            building_tris += _push_wall_box_extrusion(bkt, p0, p1, nx, nz, ly - l_half_h, ly + l_half_h, l_depth, ledge_col, -200.0)
                    # 2) Yemekhane recessed floor-2 dark-glass colonnade gallery (yem_1.jpg & real_9.jpg)
                    if is_yem:
                        if roof_y >= max_y + 7.6:
                            glass_band_col = (0.11, 0.15, 0.20)
                            building_tris += _push_wall_box_extrusion(bkt, p0, p1, nx, nz, max_y + 3.95, max_y + 7.36, 0.06, glass_band_col, -200.0)
                            n_cols = max(2, int(round((elen - 1.6) / 5.5)))
                            for k in range(n_cols + 1):
                                t_pos = 0.8 + (elen - 1.6) * (k / n_cols)
                                s0_c = max(0.0, t_pos - 0.34)
                                s1_c = min(elen, t_pos + 0.34)
                                if s1_c - s0_c < 0.2:
                                    continue
                                cp0 = (p0[0] + tx * s0_c, p0[1] + tz * s0_c)
                                cp1 = (p0[0] + tx * s1_c, p0[1] + tz * s1_c)
                                building_tris += _push_wall_box_extrusion(bkt, cp0, cp1, nx, nz, max_y, max_y + 7.6, 0.42, pil_col, -200.0)
                    elif elen >= 10.0:
                        # Dark charcoal-basalt structural corner & flanking piers (vali_3.jpg & real_4.jpg)
                        pil_w = 1.15
                        n_bays = max(1, int(round((elen - 1.2) / 7.5)))
                        for k in range(n_bays + 1):
                            t_pos = 0.6 + (elen - 1.2) * (k / n_bays)
                            s0_d = max(0.0, t_pos - 0.5 * pil_w)
                            s1_d = min(elen, t_pos + 0.5 * pil_w)
                            if s1_d - s0_d < 0.2:
                                continue
                            pp0 = (p0[0] + tx * s0_d, p0[1] + tz * s0_d)
                            pp1 = (p0[0] + tx * s1_d, p0[1] + tz * s1_d)
                            building_tris += _push_wall_box_extrusion(bkt, pp0, pp1, nx, nz, max_y, roof_y, 0.30, pil_col, -200.0)
                # 3) Iconic Marmara perforated stone lattice screen + 5-tier stepped-pyramid dark glass entrance (vali_3.jpg & real_4.jpg)
                if is_fac_any and area_m2 >= 320.0 and best_edge_idx >= 0 and best_edge_len >= 16.0:
                    p0, p1 = outer[best_edge_idx], outer[(best_edge_idx + 1) % rn]
                    ex, ez = p1[0] - p0[0], p1[1] - p0[1]
                    tx, tz = ex / best_edge_len, ez / best_edge_len
                    nx, nz = -ez / best_edge_len, ex / best_edge_len
                    mid_s = 0.5 * best_edge_len
                    p_top = min(max_y + 7.0, roof_y)
                    lattice_stone = (0.86, 0.80, 0.69) if preset == "FACULTY_TECH" else (0.78, 0.78, 0.76)
                    pyr_glass = (0.14, 0.17, 0.22)
                    def _seg_at(s_a: float, s_b: float) -> tuple[tuple[float, float], tuple[float, float]]:
                        return (p0[0] + tx * s_a, p0[1] + tz * s_a), (p0[0] + tx * s_b, p0[1] + tz * s_b)
                    sp0, sp1 = _seg_at(mid_s - 5.25, mid_s + 5.25)
                    building_tris += _push_wall_box_extrusion(bkt, sp0, sp1, nx, nz, max_y, p_top, 0.42, lattice_stone, -300.0)
                    pyr_max_h = max(3.6, min(6.4, roof_y - max_y - 0.3))
                    tier_widths = (5.4, 4.3, 3.2, 2.1, 1.1)
                    tier_h = pyr_max_h / float(len(tier_widths))
                    for ti, tw in enumerate(tier_widths):
                        ty0 = max_y + ti * tier_h
                        ty1 = max_y + (ti + 1) * tier_h
                        tp0, tp1 = _seg_at(mid_s - 0.5 * tw, mid_s + 0.5 * tw)
                        building_tris += _push_wall_box_extrusion(bkt, tp0, tp1, nx, nz, ty0, ty1, 0.54, pyr_glass, -200.0)
            elif preset in ("HANGAR_WORKSHOP", "MTA_HANGAR"):
                # Dark slate industrial corner pilasters ONLY (NO faculty cantilever/lattice portals!)
                corner_col = (0.34, 0.37, 0.41)
                rn = len(outer)
                for i in range(rn):
                    p0, p1 = outer[i], outer[(i + 1) % rn]
                    ex, ez = p1[0] - p0[0], p1[1] - p0[1]
                    elen = math.hypot(ex, ez)
                    if elen < 3.0:
                        continue
                    tx, tz = ex / elen, ez / elen
                    nx, nz = -ez / elen, ex / elen
                    pw = min(0.95, 0.14 * elen)
                    building_tris += _push_wall_box_extrusion(bkt, p0, (p0[0] + tx * pw, p0[1] + tz * pw), nx, nz, max_y, roof_y, 0.24, corner_col, -200.0)
                    building_tris += _push_wall_box_extrusion(bkt, (p1[0] - tx * pw, p1[1] - tz * pw), p1, nx, nz, max_y, roof_y, 0.24, corner_col, -200.0)
            elif preset in ("HEALTH_CHECKER", "DORMITORY"):
                # Clean flat parapet coping trim (zero faculty cantilever or lattice portal)
                coping_col = (0.86, 0.89, 0.91) if preset == "HEALTH_CHECKER" else (0.79, 0.76, 0.71)
                rn = len(outer)
                for i in range(rn):
                    p0, p1 = outer[i], outer[(i + 1) % rn]
                    ex, ez = p1[0] - p0[0], p1[1] - p0[1]
                    elen = math.hypot(ex, ez)
                    if elen < 1.5:
                        continue
                    nx, nz = -ez / elen, ex / elen
                    building_tris += _push_wall_box_extrusion(bkt, p0, p1, nx, nz, roof_y - 0.15, roof_y + 0.55, 0.24, coping_col, -200.0)
                visual_top_y = max(visual_top_y, roof_y + 0.55)
            elif preset == "CONSTRUCTION_YURT":
                # Raw concrete slab ledges every 3.8 m + open perimeter columns on top incomplete story + core box
                slab_col = (0.54, 0.54, 0.52)
                col_col = (0.60, 0.60, 0.58)
                void_col = (0.19, 0.20, 0.22)
                rn = len(outer)
                for i in range(rn):
                    p0, p1 = outer[i], outer[(i + 1) % rn]
                    ex, ez = p1[0] - p0[0], p1[1] - p0[1]
                    elen = math.hypot(ex, ez)
                    if elen < 1.5:
                        continue
                    tx, tz = ex / elen, ez / elen
                    nx, nz = -ez / elen, ex / elen
                    fl_y = max_y + 3.8
                    while fl_y <= roof_y + 0.05:
                        building_tris += _push_wall_box_extrusion(bkt, p0, p1, nx, nz, fl_y - 0.24, fl_y + 0.12, 0.34, slab_col, -200.0)
                        fl_y += 3.8
                    if roof_y >= max_y + 7.6 and elen >= 4.0:
                        building_tris += _push_wall_box_extrusion(bkt, p0, p1, nx, nz, roof_y - 3.65, roof_y - 0.26, 0.06, void_col, -200.0)
                        n_cols = max(1, int(round(elen / 6.0)))
                        for k in range(n_cols + 1):
                            t_pos = elen * (k / n_cols)
                            s0_c = max(0.0, t_pos - 0.28)
                            s1_c = min(elen, t_pos + 0.28)
                            if s1_c - s0_c < 0.2:
                                continue
                            cp0 = (p0[0] + tx * s0_c, p0[1] + tz * s0_c)
                            cp1 = (p0[0] + tx * s1_c, p0[1] + tz * s1_c)
                            building_tris += _push_wall_box_extrusion(bkt, cp0, cp1, nx, nz, roof_y - 3.68, roof_y + 0.12, 0.36, col_col, -200.0)
                # Subtle concrete elevator/rebar core rising on top unfinished slab
                ocx_c, ocz_c, ux_c, uz_c, vx_c, vz_c, hu_c, hv_c = _footprint_obb_xz(outer)
                cw_u = min(3.8, hu_c * 0.45)
                cw_v = min(2.8, hv_c * 0.45)
                core_h = 2.6
                cp_a = (ocx_c - ux_c * cw_u + vx_c * cw_v, ocz_c - uz_c * cw_u + vz_c * cw_v)
                cp_b = (ocx_c + ux_c * cw_u + vx_c * cw_v, ocz_c + uz_c * cw_u + vz_c * cw_v)
                building_tris += _push_wall_box_extrusion(bkt, cp_a, cp_b, -vx_c, -vz_c, roof_y, roof_y + core_h, 2.0 * cw_v, slab_col, -200.0)
                visual_top_y = max(visual_top_y, roof_y + core_h)

            xs = [p[0] for p in outer]
            zs = [p[1] for p in outer]
            visual_top_y = max(visual_top_y, actual_deck_y, roof_y)
            b_rec: dict[str, Any] = {
                "id": b.get("id"),
                "name": b_name,
                "preset": preset,
                "role": role,
                "inMainCampus": bool(in_main),
                "minX": round(min(xs), 3),
                "maxX": round(max(xs), 3),
                "minZ": round(min(zs), 3),
                "maxZ": round(max(zs), 3),
                "baseMinY": round(min_y, 3),
                "baseMaxY": round(max_y, 3),
                "skirtY": round(skirt_y, 3),
                "roofY": round(roof_y, 3),
                "deckY": round(actual_deck_y, 3),
                "visualTopY": round(visual_top_y, 3),
                "eaveOutsetM": round(eave_outset_m, 3),
                "eaveMinY": round(eave_min_y, 3),
                "eaveMaxY": round(eave_max_y, 3),
                "heightM": round(height_m, 3),
                "heightSource": h_source,
                "outer": [[round(p[0], 3), round(p[1], 3)] for p in outer],
                "inners": [[[round(p[0], 3), round(p[1], 3)] for p in hr] for hr in inners],
            }
            if gable_info is not None:
                b_rec["gable"] = gable_info
            collider_buildings.append(b_rec)
            if ov_entry and ov_entry.get("buildingCode"):
                building_code_signs.extend(_make_building_code_signs(
                    bid=bid,
                    code=str(ov_entry["buildingCode"]),
                    subtitle=str(ov_entry.get("codeSubtitle") or ""),
                    style=str(ov_entry.get("codeStyle") or "faculty"),
                    preset=preset,
                    outer=outer,
                    inners=inners,
                    max_y=max_y,
                    roof_y=roof_y,
                    actual_deck_y=actual_deck_y,
                    gable_info=gable_info,
                ))
            # Avoid duplicating landmark label on the lowered plinth when its U-wing carries the full name
            if b_name and role != "COURTYARD_PLINTH":
                landmarks.append({
                    "id": b.get("id"),
                    "name": b_name,
                    "preset": preset,
                    "role": role,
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

        # 2b) Ensure grouped Mühendislik Fakültesi (M1–M5) landmark exists when M1–M5 are present
        m_blocks = [lm for lm in landmarks if str(lm.get("name") or "").strip().upper() in ("M1", "M2", "M3", "M4", "M5")]
        if len(m_blocks) >= 3 and not any("mühendislik fakültesi (m1" in str(lm.get("name") or "").lower() for lm in landmarks):
            mcx = sum(float(lm["x"]) for lm in m_blocks) / len(m_blocks)
            mcz = sum(float(lm["z"]) for lm in m_blocks) / len(m_blocks)
            mcy = max(float(lm["y"]) for lm in m_blocks)
            landmarks.append({
                "id": "group_muhendislik_m1_m5",
                "name": "Mühendislik Fakültesi (M1–M5)",
                "preset": "FACULTY_MODERN",
                "role": "LANDMARK_GROUP",
                "buildingType": "university",
                "x": round(mcx, 3),
                "y": round(mcy, 3),
                "z": round(mcz, 3),
                "heightM": 19.0,
            })

        # 3-4) Roads/walkways/pitches ribbons:
        #   - When ortho is unavailable: emit ALL roads/parking/squares/pitches.
        #   - When ortho is active: hybrid crisp 3D granite walkways, asphalt roads & sports courts
        #     strictly INSIDE main_boundary (512 m coarse chunks -> low draw calls), keeping parking &
        #     Seljuk 8-pointed star squares rendered by razor-sharp z=18 ground_ortho_core.jpg!
        if ortho_arr is None:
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
        elif has_main_bnd:
            surf_chunk_m = 512.0
            max_seg_m = max(terrain.grid_step_m, 3.0)
            pre_colliders = build_spatial_hash_colliders(collider_buildings, cell_size_m=32.0)
            pre_pad = find_clear_takeoff_pad(campus_osm, terrain, pre_colliders, override_pad=takeoff_override)
            takeoff_parking_outer: list[tuple[float, float]] | None = None
            takeoff_parking_inners: list[list[tuple[float, float]]] = []
            if pre_pad and str(pre_pad.get("source") or "").startswith("parking:"):
                pid_sel = str(pre_pad["source"]).split(":", 1)[1]
                for pf in campus_osm.get("parking", []):
                    if str(pf.get("id") or "") == pid_sel:
                        p_out = ensure_upward_outer(clean_ring(pf.get("outer", [])))
                        if len(p_out) >= 3:
                            takeoff_parking_outer = p_out
                            takeoff_parking_inners = [ensure_hole_cw(clean_ring(hr)) for hr in pf.get("inners", []) if len(clean_ring(hr)) >= 3]
                        break

            for rd in campus_osm.get("roads", []):
                hw = str(rd.get("highway", "service"))
                raw_pts = [(float(p[0]), float(p[1])) for p in rd.get("points", [])]
                if len(raw_pts) < 2:
                    continue
                mid_rd = raw_pts[len(raw_pts) // 2]
                if not point_in_ring_2d(mid_rd[0], mid_rd[1], main_boundary):
                    continue
                pts = _subdivide_polyline(raw_pts, max_seg_m)
                width_m = ROAD_WIDTHS_M.get(hw, 5.5)
                half_w = 0.5 * width_m
                is_walk = hw in ("footway", "path", "pedestrian", "cycleway", "steps")
                mat = "WALKWAY" if is_walk else "ROAD_ASPHALT"
                off = 0.08 if is_walk else 0.11
                col = SURFACE_COLORS[mat]
                acc_len = 0.0
                for i in range(len(pts) - 1):
                    p0, p1 = pts[i], pts[i + 1]
                    dx, dz = p1[0] - p0[0], p1[1] - p0[1]
                    seg_l = math.hypot(dx, dz)
                    if seg_l < 1e-4:
                        continue
                    mid_x, mid_z = 0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1])
                    if not point_in_ring_2d(mid_x, mid_z, main_boundary):
                        acc_len += seg_l
                        continue
                    if (
                        not is_walk
                        and takeoff_parking_outer is not None
                        and point_in_polygon_with_holes(mid_x, mid_z, takeoff_parking_outer, takeoff_parking_inners)
                    ):
                        acc_len += seg_l
                        continue
                    rx = -dz / seg_l * half_w
                    rz = dx / seg_l * half_w
                    ch_x, ch_z = _chunk_coords(mid_x, mid_z, terrain.x_min, terrain.z_min, surf_chunk_m)
                    bkt = get_bucket(ch_x, ch_z, mat)
                    l0 = (p0[0] - rx, terrain.get_height(p0[0] - rx, p0[1] - rz) + off, p0[1] - rz)
                    r0 = (p0[0] + rx, terrain.get_height(p0[0] + rx, p0[1] + rz) + off, p0[1] + rz)
                    l1 = (p1[0] - rx, terrain.get_height(p1[0] - rx, p1[1] - rz) + off, p1[1] - rz)
                    r1 = (p1[0] + rx, terrain.get_height(p1[0] + rx, p1[1] + rz) + off, p1[1] + rz)
                    v0, v1 = acc_len, acc_len + seg_l
                    bkt.push_tri_checked(l0, r0, r1, (0.0, v0), (1.0, v0), (1.0, v1), col, (0.0, 1.0, 0.0))
                    bkt.push_tri_checked(l0, r1, l1, (0.0, v0), (1.0, v1), (0.0, v1), col, (0.0, 1.0, 0.0))
                    surface_tris += 2
                    acc_len += seg_l

            max_poly_edge = max(terrain.grid_step_m * 2.5, 8.0)
            off_park = ROAD_OFFSETS_M["PARKING_PLAZA"]
            col_park = SURFACE_COLORS["PARKING_PLAZA"]
            for grp in ("parking", "squares"):
                for feat in campus_osm.get(grp, []):
                    outer = ensure_upward_outer(clean_ring(feat.get("outer", [])))
                    if len(outer) < 3:
                        continue
                    cx_m = sum(p[0] for p in outer) / len(outer)
                    cz_m = sum(p[1] for p in outer) / len(outer)
                    if not point_in_ring_2d(cx_m, cz_m, main_boundary):
                        continue
                    inners = [ensure_hole_cw(clean_ring(hr)) for hr in feat.get("inners", []) if len(clean_ring(hr)) >= 3]
                    ch_x, ch_z = _chunk_coords(cx_m, cz_m, terrain.x_min, terrain.z_min, surf_chunk_m)
                    bkt = get_bucket(ch_x, ch_z, "PARKING_PLAZA")
                    tris = triangulate_polygon_xz(outer, inners)
                    before = len(bkt.indices)
                    for a, bpt, cpt in tris:
                        _subdivide_and_push_surface_tri(bkt, terrain, a, bpt, cpt, off_park, col_park, max_poly_edge)
                    surface_tris += (len(bkt.indices) - before) // 3

            off_p = 0.09
            col_p = SURFACE_COLORS["SPORTS_PITCH"]
            for feat in campus_osm.get("pitches", []):
                outer = ensure_upward_outer(clean_ring(feat.get("outer", [])))
                if len(outer) < 3:
                    continue
                cx_m = sum(p[0] for p in outer) / len(outer)
                cz_m = sum(p[1] for p in outer) / len(outer)
                if not point_in_ring_2d(cx_m, cz_m, main_boundary):
                    continue
                inners = [ensure_hole_cw(clean_ring(hr)) for hr in feat.get("inners", []) if len(clean_ring(hr)) >= 3]
                ch_x, ch_z = _chunk_coords(cx_m, cz_m, terrain.x_min, terrain.z_min, surf_chunk_m)
                bkt = get_bucket(ch_x, ch_z, "SPORTS_PITCH")
                tris = triangulate_polygon_xz(outer, inners)
                before = len(bkt.indices)
                for a, bpt, cpt in tris:
                    _subdivide_and_push_surface_tri(bkt, terrain, a, bpt, cpt, off_p, col_p, max_poly_edge)
                surface_tris += (len(bkt.indices) - before) // 3

        return buckets, landmarks, collider_buildings, mta_signage, mta_crest_obstacles, building_code_signs, building_tris, surface_tris, paired_wings, pitched_roofs, override_count

    chosen_chunk_m = chunk_size_m
    buckets, landmarks, collider_buildings, mta_signage, mta_crest_obstacles, building_code_signs, building_tris, surface_tris, paired_wings, pitched_roofs, override_count = assemble(chosen_chunk_m)
    for step_chunk_m in (256.0, 384.0, 512.0):
        if len(buckets) <= max_draw_calls:
            break
        if chosen_chunk_m < step_chunk_m:
            chosen_chunk_m = step_chunk_m
            buckets, landmarks, collider_buildings, mta_signage, mta_crest_obstacles, building_code_signs, building_tris, surface_tris, paired_wings, pitched_roofs, override_count = assemble(chosen_chunk_m)
    if len(buckets) > max_draw_calls:
        chosen_chunk_m = max(float(meta["sizeXM"]), float(meta["sizeZM"]), 512.0)
        buckets, landmarks, collider_buildings, mta_signage, mta_crest_obstacles, building_code_signs, building_tris, surface_tris, paired_wings, pitched_roofs, override_count = assemble(chosen_chunk_m)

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
        "pairedFacultyWings": paired_wings,
        "pitchedRoofCount": pitched_roofs,
        "overrideCount": override_count,
        "usedOrthoSurfaceMode": ortho_arr is not None,
        "landmarksCount": len(landmarks),
        "takeoffPad": takeoff_pad,
        "mtaSignage": mta_signage,
        "mtaCrestObstacles": mta_crest_obstacles,
        "buildingCodeSigns": building_code_signs,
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
    write_rte_data_manifest(data_dir)
    return manifest


RTE_DATA_VERSION = "rte-data-1"


def _sha256_bytes_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _fmt_q(val: float, scale: int = 1000) -> str:
    """Canonical integer-scaled half-away-from-zero formatter matching JS _fmtQ bit-for-bit."""
    v = float(val)
    if not math.isfinite(v):
        return "0"
    n = int(math.floor(abs(v) * scale + 0.5))
    if n == 0:
        return "0"
    return f"-{n}" if v < 0.0 else str(n)


def compute_rte_physics_data_sha256(
    data_version: str,
    meta: dict[str, Any],
    raw_hm_bytes: bytes,
    colliders: dict[str, Any],
) -> str:
    """Compute canonical SHA-256 of physics-affecting RTE terrain & collider data (matches JS 1:1)."""
    b = meta["boundsLocalM"]
    meta_canon = (
        f"gridWidth={int(meta['gridWidth'])}|gridHeight={int(meta['gridHeight'])}"
        f"|xMin={_fmt_q(b['xMin'])}|xMax={_fmt_q(b['xMax'])}"
        f"|zMin={_fmt_q(b['zMin'])}|zMax={_fmt_q(b['zMax'])}"
        f"|originLat={_fmt_q(meta.get('originLat', 0.0), 100000000)}"
        f"|originLon={_fmt_q(meta.get('originLon', 0.0), 100000000)}"
        f"|originElevM={_fmt_q(meta.get('originElevM', 0.0))}"
    )
    meta_hash = _sha256_bytes_hex(meta_canon.encode("utf-8"))
    hm_hash = _sha256_bytes_hex(raw_hm_bytes)

    parts = [f"cell={_fmt_q(colliders.get('cellSizeM', 32.0))}"]
    for bld in colliders.get("buildings", []):
        outer_s = ";".join(f"{_fmt_q(p[0])},{_fmt_q(p[1])}" for p in (bld.get("outer") or []))
        inners_s = "/".join(
            ";".join(f"{_fmt_q(p[0])},{_fmt_q(p[1])}" for p in hr)
            for hr in (bld.get("inners") or [])
        )
        deck_y = bld.get("deckY", bld["roofY"])
        vtop = bld["visualTopY"] if bld.get("visualTopY") is not None else max(float(bld["roofY"]), float(deck_y))
        g_info = bld.get("gable")
        g_suffix = (
            f"|G:{_fmt_q(g_info['cx'])},{_fmt_q(g_info['cz'])},{_fmt_q(g_info['vx'], 10000)},{_fmt_q(g_info['vz'], 10000)},{_fmt_q(g_info['halfV'])},{_fmt_q(g_info['eaveY'])},{_fmt_q(g_info['ridgeY'])}"
            if (g_info is not None and g_info.get("eaveY") is not None and g_info.get("ridgeY") is not None)
            else ""
        )
        parts.append(
            f"B|{bld.get('id', '')}|{_fmt_q(bld['minX'])},{_fmt_q(bld['maxX'])},{_fmt_q(bld['minZ'])},{_fmt_q(bld['maxZ'])}"
            f"|{_fmt_q(bld['skirtY'])},{_fmt_q(bld['roofY'])},{_fmt_q(deck_y)},{_fmt_q(vtop)}"
            f"|{_fmt_q(bld.get('eaveOutsetM', 0.0))},{_fmt_q(bld.get('eaveMinY', bld['roofY']))},{_fmt_q(bld.get('eaveMaxY', bld['roofY']))}"
            f"|{outer_s}|{inners_s}{g_suffix}"
        )
    for obs in colliders.get("obstacles", []):
        parts.append(
            f"O|{obs.get('id', '')}|{_fmt_q(obs['x'])},{_fmt_q(obs['z'])},{_fmt_q(obs['radiusM'])}"
            f",{_fmt_q(obs['minY'])},{_fmt_q(obs['maxY'])}"
        )
    col_hash = _sha256_bytes_hex("\n".join(parts).encode("utf-8"))
    combined = f"{data_version}\0{hm_hash}\0{col_hash}\0{meta_hash}".encode("utf-8")
    return _sha256_bytes_hex(combined)


def write_rte_data_manifest(data_dir: Path, data_version: str = RTE_DATA_VERSION) -> dict[str, Any]:
    """Write maps/rte_kulliyesi/data_manifest.json with per-file and canonical physics SHA-256."""
    data_dir = Path(data_dir)
    meta = json.loads((data_dir / "meta.json").read_text(encoding="utf-8"))
    raw_hm = (data_dir / str(meta.get("heightmapRawFile", "heightmap.raw"))).read_bytes()
    colliders = json.loads((data_dir / "campus_colliders.json").read_text(encoding="utf-8"))
    phys_sha = compute_rte_physics_data_sha256(data_version, meta, raw_hm, colliders)

    tracked_files = (
        "meta.json",
        "heightmap.raw",
        "campus_colliders.json",
        "campus_geometry.bin",
        "campus_geometry_manifest.json",
        "campus_instances.bin",
        "campus_mosque_geom.bin",
        "overrides.json",
    )
    files_sha: dict[str, str] = {}
    for fn in tracked_files:
        p = data_dir / fn
        if p.is_file():
            files_sha[fn] = _sha256_bytes_hex(p.read_bytes())

    manifest = {
        "schema": "supernova.rte_data_manifest",
        "schemaVersion": 1,
        "mapId": "RTE_KULLIYESI",
        "engineVersion": "v2.0",
        "dataVersion": data_version,
        "physicsDataSha256": phys_sha,
        "buildingCount": len(colliders.get("buildings", [])),
        "obstacleCount": len(colliders.get("obstacles", [])),
        "filesSha256": files_sha,
    }
    (data_dir / "data_manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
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

        # Case C: U-shaped `building=roof, layer=1` courtyard wing pairing + pitched roof normals
        pair_tmp = tmp / "pair_test"
        pair_tmp.mkdir()
        (pair_tmp / "heightmap.raw").write_bytes(heights.tobytes())
        (pair_tmp / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
        pair_osm = {
            "campusBoundary": [[-90, -90], [-90, 90], [90, 90], [90, -90]],
            "buildings": [
                {
                    "id": "w_host", "name": "M1", "buildingType": "university", "levels": 4,
                    "outer": [[-30, -30], [-30, 30], [30, 30], [30, -30]], "inners": [],
                },
                {
                    "id": "w_wing", "name": None, "buildingType": "roof", "layer": 1, "levels": 4,
                    "outer": [[-26, -26], [-26, 26], [26, 26], [26, 10], [-8, 10], [-8, -10], [26, -10], [26, -26]],
                    "inners": [],
                },
                {
                    "id": "w_no", "name": "Fake Court", "buildingType": "no",
                    "outer": [[40, -10], [40, 10], [60, 10], [60, -10]], "inners": [],
                },
                {
                    "id": "w_surr", "name": None, "buildingType": "apartments",
                    "outer": [[45, 45], [45, 65], [65, 65], [65, 45]], "inners": [],
                },
            ],
            "roads": [], "parking": [], "squares": [], "pitches": [], "pois": [],
        }
        (pair_tmp / "campus_osm.json").write_text(json.dumps(pair_osm, ensure_ascii=False), encoding="utf-8")
        pm = build_campus_geometry(pair_tmp, chunk_size_m=256.0, skirt_depth_m=2.5, max_draw_calls=200)
        assert pm["buildingCount"] == 3, f"Expected w_no skipped, got {pm['buildingCount']}"
        assert pm["pairedFacultyWings"] == 1
        assert pm["pitchedRoofCount"] == 0  # w_surr is inside campusBoundary -> FACULTY_MODERN
        pcol = json.loads((pair_tmp / "campus_colliders.json").read_text(encoding="utf-8"))
        by_id = {b["id"]: b for b in pcol["buildings"]}
        assert by_id["w_host"]["role"] == "COURTYARD_PLINTH" and abs(by_id["w_host"]["heightM"] - 7.2) < 1e-3
        assert by_id["w_wing"]["role"] == "FACULTY_WING" and by_id["w_wing"]["name"] == "M1"
        assert abs(by_id["w_wing"]["heightM"] - 15.2) < 1e-3

        # Case D: Outside campusBoundary -> pitched hipped roof with upward normals
        pair_osm["campusBoundary"] = [[-90, -90], [-90, -50], [-50, -50], [-50, -90]]
        (pair_tmp / "campus_osm.json").write_text(json.dumps(pair_osm, ensure_ascii=False), encoding="utf-8")
        pm2 = build_campus_geometry(pair_tmp, chunk_size_m=256.0, skirt_depth_m=2.5, max_draw_calls=200)
        assert pm2["pitchedRoofCount"] == 1
        pbuf = (pair_tmp / "campus_geometry.bin").read_bytes()
        for batch in pm2["batches"]:
            if batch["material"] != "SURROUNDING":
                continue
            va = np.frombuffer(pbuf, dtype="<f4", count=batch["vertexCount"] * 11, offset=batch["vertexOffsetBytes"]).reshape((-1, 11))
            ia = np.frombuffer(pbuf, dtype="<u4", count=batch["indexCount"], offset=batch["indexOffsetBytes"]).reshape((-1, 3))
            for t in ia:
                p0, p1, p2 = va[t[0], :3], va[t[1], :3], va[t[2], :3]
                fn = np.cross(p1 - p0, p2 - p0)
                fn /= max(float(np.linalg.norm(fn)), 1e-8)
                assert float(np.dot(fn, va[t[0], 3:6])) > 0.999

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
    print(f"  Binalar: {manifest['buildingCount']} ({manifest['buildingTriCount']} üçgen, {manifest.get('pairedFacultyWings', 0)} U-avlu kanat, {manifest.get('pitchedRoofCount', 0)} kırma çatı)")
    print(f"  Yüzeyler: {manifest['surfaceTriCount']} üçgen (ortho={manifest.get('usedOrthoSurfaceMode', False)})")
    print(f"  Toplam draw call: {manifest['drawCallCount']} (chunk={manifest['chunkSizeM']} m)")
    print(f"  Landmark: {manifest['landmarksCount']}, Kalkış noktası: {manifest['takeoffPad']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
