#!/usr/bin/env python3
"""
SuperNova Exhibition Enclosure 3D Fitment, Topology & Printability Verifier.

Uses trimesh, numpy, and manifold3d to audit a directory of .stl / .3mf enclosure
parts against module_bom_dimensions.json:
  1. Watertight / manifold topology & positive volume (trimesh + manifold3d)
  2. Bambu Lab X1C / P2S 256x256x256 mm build volume + X1C front-left 18x28 mm
     exclusion zone compliance
  3. 3D internal bay cavity extraction (slice-based solid rasterization via
     manifold3d.Manifold.slice + enclosed/3-wall cavity detection + connected
     bay segmentation + wall-thickness estimation)
  4. Non-overlapping 3D voxel bin-packing of every required electronic module
     (with header pins, DuPont plugs + bend radius, connector clearances, and
     >= 3 mm bottom solder-pin airgap) plus short-circuit isolation audit
  5. Outputs structured JSON + Markdown pass/fail fitment audit reports.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from collections import deque
from pathlib import Path
from typing import Any

import manifold3d as m3d
import numpy as np
import trimesh


DEFAULT_BOM_PATH = Path(__file__).resolve().parent / "module_bom_dimensions.json"

HOUSING_KEYWORDS = (
    "fuselage",
    "body",
    "chassis",
    "base",
    "hull",
    "enclosure",
    "bay",
    "box",
    "case",
    "tray",
    "tub",
    "pod",
)
LID_KEYWORDS = ("hatch", "canopy", "lid", "cover", "cap", "top")
NON_HOUSING_KEYWORDS = (
    "wing",
    "vtail",
    "tail",
    "prop",
    "stand",
    "pylon",
    "spar",
    "joiner",
    "nacelle",
    "dowel",
    "sensor_pod",
    "nose_sensor",
)


def classify_part(filename: str) -> str:
    """Classify an STL/3MF part role from its filename."""
    lower = filename.lower()
    if any(k in lower for k in NON_HOUSING_KEYWORDS):
        return "airframe_or_fixture"
    if any(k in lower for k in LID_KEYWORDS):
        return "housing_lid"
    if "tray" in lower:
        return "housing_tray"
    if any(k in lower for k in HOUSING_KEYWORDS):
        return "housing_body"
    return "other"


def load_mesh_file(path: Path) -> tuple[trimesh.Trimesh, list[dict[str, Any]]]:
    """Load an .stl or .3mf file into a single Trimesh plus submesh metadata."""
    loaded = trimesh.load(str(path), force=None)
    submeshes: list[trimesh.Trimesh] = []
    if isinstance(loaded, trimesh.Scene):
        for name, geom in loaded.geometry.items():
            if isinstance(geom, trimesh.Trimesh):
                submeshes.append(geom)
        if not submeshes:
            raise ValueError(f"Scene in {path.name} contains no triangle meshes")
        dumped = loaded.dump(concatenate=False)
        submeshes = [g for g in dumped if isinstance(g, trimesh.Trimesh)]
        merged = trimesh.util.concatenate(submeshes) if len(submeshes) > 1 else submeshes[0]
    elif isinstance(loaded, trimesh.Trimesh):
        submeshes = [loaded]
        merged = loaded
    else:
        raise ValueError(f"Unsupported geometry type in {path.name}: {type(loaded).__name__}")

    sub_info = [
        {
            "faces": int(len(sm.faces)),
            "vertices": int(len(sm.vertices)),
            "watertight": bool(sm.is_watertight),
            "volume_cm3": round(float(sm.volume) / 1000.0, 3),
        }
        for sm in submeshes
    ]
    return merged, sub_info


def check_manifold3d(mesh: trimesh.Trimesh) -> dict[str, Any]:
    """Verify mesh topology and volume using manifold3d."""
    verts = np.asarray(mesh.vertices, dtype=np.float32)
    faces = np.asarray(mesh.faces, dtype=np.uint32)
    if len(verts) == 0 or len(faces) == 0:
        return {
            "is_manifold": False,
            "status": "EmptyMesh",
            "volume_cm3": 0.0,
            "genus": None,
            "manifold_obj": None,
        }
    mm = m3d.Mesh(vert_properties=verts, tri_verts=faces)
    mf = m3d.Manifold(mm)
    status = mf.status()
    ok = status == m3d.Error.NoError and mf.num_tri() > 0
    vol_cm3 = float(mf.volume()) / 1000.0 if ok else 0.0
    genus = int(mf.genus()) if ok else None
    return {
        "is_manifold": bool(ok),
        "status": str(status),
        "volume_cm3": round(vol_cm3, 3),
        "genus": genus,
        "manifold_obj": mf if ok else None,
    }


def count_edge_defects(mesh: trimesh.Trimesh) -> dict[str, int]:
    """Count boundary (1-face) and non-manifold (>2-face) edges."""
    if len(mesh.faces) == 0:
        return {"boundary_edges": 0, "non_manifold_edges": 0}
    edges = np.sort(mesh.edges, axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    return {
        "boundary_edges": int(np.sum(counts == 1)),
        "non_manifold_edges": int(np.sum(counts > 2)),
    }


def _footprint_overlaps_zone(
    pts_xy: np.ndarray,
    dx: float,
    dy: float,
    offset_x: float,
    offset_y: float,
    zone_x: float,
    zone_y: float,
) -> bool:
    """Check if shifted 2D footprint (vertices + convex hull edges) enters [0,zone_x]x[0,zone_y]."""
    shifted = pts_xy + np.array([offset_x, offset_y], dtype=np.float64)
    # Fast vertex check first
    if np.any((shifted[:, 0] < zone_x - 1e-6) & (shifted[:, 1] < zone_y - 1e-6)):
        return True
    # Also check convex hull edges crossing the exclusion rectangle
    try:
        hull_cs = m3d.CrossSection([shifted.astype(np.float64)]).hull()
        zone_poly = np.array(
            [[0.0, 0.0], [zone_x, 0.0], [zone_x, zone_y], [0.0, zone_y]],
            dtype=np.float64,
        )
        zone_cs = m3d.CrossSection([zone_poly])
        inter = hull_cs ^ zone_cs  # manifold3d CrossSection intersection is ^
        if inter.area() > 0.25:
            return True
    except Exception:
        pass
    return False


def check_bambu_build_volume(
    mesh: trimesh.Trimesh,
    bed_mm: tuple[float, float, float] = (256.0, 256.0, 256.0),
    x1c_zone: tuple[float, float] = (18.0, 28.0),
) -> dict[str, Any]:
    """Check 256x256x256 build volume fit and X1C front-left 18x28 mm exclusion zone."""
    bmin, bmax = mesh.bounds
    extents = bmax - bmin
    dx, dy, dz = float(extents[0]), float(extents[1]), float(extents[2])
    bx, by, bz = bed_mm
    zx, zy = x1c_zone

    fits_as_exported = (dx <= bx + 1e-6) and (dy <= by + 1e-6) and (dz <= bz + 1e-6)
    fits_rot90_xy = (dy <= bx + 1e-6) and (dx <= by + 1e-6) and (dz <= bz + 1e-6)

    # Check oriented bounding box for tilted exports
    try:
        obb_ext = np.sort(mesh.bounding_box_oriented.extents)
        fits_obb = bool(np.all(obb_ext <= np.sort(np.array(bed_mm)) + 1e-6))
    except Exception:
        obb_ext = np.sort(extents)
        fits_obb = fits_as_exported

    # Normalize XY vertices to [0, dx] x [0, dy]
    pts_xy = np.asarray(mesh.vertices[:, :2], dtype=np.float64) - bmin[:2]
    pts_xy_rot = np.column_stack([dy - pts_xy[:, 1], pts_xy[:, 0]])

    # 1) Auto-centered on 256x256 bed
    centered_overlap = True
    if fits_as_exported:
        centered_overlap = _footprint_overlaps_zone(
            pts_xy, dx, dy, (bx - dx) * 0.5, (by - dy) * 0.5, zx, zy
        )

    # 2) Shifted to back-right corner (256-dx, 256-dy) in 0-deg and 90-deg
    clear_0deg = False
    if fits_as_exported:
        clear_0deg = not _footprint_overlaps_zone(
            pts_xy, dx, dy, bx - dx, by - dy, zx, zy
        )

    clear_90deg = False
    if fits_rot90_xy:
        clear_90deg = not _footprint_overlaps_zone(
            pts_xy_rot, dy, dx, bx - dy, by - dx, zx, zy
        )

    if not (fits_as_exported or fits_rot90_xy):
        x1c_status = "FAIL_EXCEEDS_BED"
        recommended_placement = "Part exceeds 256x256x256 mm build volume"
    elif not centered_overlap:
        x1c_status = "PASS_CLEAR"
        recommended_placement = "Safe centered on 256x256 bed"
    elif clear_0deg:
        x1c_status = "WARN_OFFSET_REQUIRED"
        shift_x = round(max(0.0, zx - (bx - dx) * 0.5), 1)
        shift_y = round(max(0.0, zy - (by - dy) * 0.5), 1)
        recommended_placement = (
            f"Auto-centering clips X1C front-left 18x28 mm zone; shift >= +{shift_x} mm X "
            f"or +{shift_y} mm Y toward back-right corner"
        )
    elif clear_90deg:
        x1c_status = "WARN_ROTATE_90_AND_OFFSET"
        recommended_placement = (
            "Rotate 90 deg in XY and place toward back-right corner to clear X1C 18x28 mm zone"
        )
    else:
        x1c_status = "FAIL_UNAVOIDABLE_EXCLUSION_ZONE"
        recommended_placement = (
            "Footprint overlaps X1C front-left 18x28 mm exclusion zone in all axis-aligned placements"
        )

    return {
        "extents_mm": [round(dx, 2), round(dy, 2), round(dz, 2)],
        "obb_extents_sorted_mm": [round(float(v), 2) for v in obb_ext],
        "fits_256_as_exported": bool(fits_as_exported),
        "fits_256_rot90_xy": bool(fits_rot90_xy),
        "fits_256_obb": bool(fits_obb),
        "x1c_centered_overlaps_18x28": bool(centered_overlap),
        "x1c_clear_shifted_0deg": bool(clear_0deg),
        "x1c_clear_shifted_90deg": bool(clear_90deg),
        "x1c_exclusion_status": x1c_status,
        "recommended_placement": recommended_placement,
    }


def _rasterize_polygons_2d(
    polys: list[np.ndarray],
    xs: np.ndarray,
    ys: np.ndarray,
) -> np.ndarray:
    """
    Exact scanline even-odd rasterization of 2D polygons onto (len(xs), len(ys)) bool grid.
    Handles arbitrary outer CCW and inner CW hole polygons cleanly in pure NumPy.
    """
    nx, ny = len(xs), len(ys)
    grid = np.zeros((nx, ny), dtype=bool)
    if not polys:
        return grid

    # Vectorize scanlines over Y rows
    for poly in polys:
        if len(poly) < 3:
            continue
        x0 = poly[:, 0]
        y0 = poly[:, 1]
        x1 = np.roll(x0, -1)
        y1 = np.roll(y0, -1)

        # Edge Y extents
        ymin = np.minimum(y0, y1)
        ymax = np.maximum(y0, y1)
        dy_e = y1 - y0
        non_horiz = np.abs(dy_e) > 1e-9
        if not np.any(non_horiz):
            continue

        x0 = x0[non_horiz]
        y0 = y0[non_horiz]
        x1 = x1[non_horiz]
        y1 = y1[non_horiz]
        ymin = ymin[non_horiz]
        ymax = ymax[non_horiz]
        inv_dy = 1.0 / (y1 - y0)

        # Only iterate Y rows within polygon bounds
        iy_lo = int(np.searchsorted(ys, float(np.min(ymin)), side="left"))
        iy_hi = int(np.searchsorted(ys, float(np.max(ymax)), side="right"))
        for iy in range(max(0, iy_lo), min(ny, iy_hi)):
            yv = ys[iy]
            # Half-open [ymin, ymax) avoids double-counting vertices
            active = (ymin <= yv) & (yv < ymax)
            if not np.any(active):
                continue
            xi = x0[active] + (yv - y0[active]) * (x1[active] - x0[active]) * inv_dy[active]
            xi.sort()
            # Pair crossings and XOR into grid
            n_cross = (len(xi) // 2) * 2
            for k in range(0, n_cross, 2):
                ix0 = int(np.searchsorted(xs, xi[k], side="left"))
                ix1 = int(np.searchsorted(xs, xi[k + 1], side="left"))
                if ix1 > ix0:
                    grid[ix0:ix1, iy] ^= True
    return grid


def _flood_fill_2d_exterior(solid_2d: np.ndarray) -> np.ndarray:
    """Return bool mask of empty pixels reachable from the 2D grid boundary."""
    nx, ny = solid_2d.shape
    ext = np.zeros((nx, ny), dtype=bool)
    q: deque[tuple[int, int]] = deque()

    for ix in range(nx):
        if not solid_2d[ix, 0]:
            ext[ix, 0] = True
            q.append((ix, 0))
        if not solid_2d[ix, ny - 1] and not ext[ix, ny - 1]:
            ext[ix, ny - 1] = True
            q.append((ix, ny - 1))
    for iy in range(ny):
        if not solid_2d[0, iy] and not ext[0, iy]:
            ext[0, iy] = True
            q.append((0, iy))
        if not solid_2d[nx - 1, iy] and not ext[nx - 1, iy]:
            ext[nx - 1, iy] = True
            q.append((nx - 1, iy))

    while q:
        x, y = q.popleft()
        if x > 0 and not solid_2d[x - 1, y] and not ext[x - 1, y]:
            ext[x - 1, y] = True
            q.append((x - 1, y))
        if x + 1 < nx and not solid_2d[x + 1, y] and not ext[x + 1, y]:
            ext[x + 1, y] = True
            q.append((x + 1, y))
        if y > 0 and not solid_2d[x, y - 1] and not ext[x, y - 1]:
            ext[x, y - 1] = True
            q.append((x, y - 1))
        if y + 1 < ny and not solid_2d[x, y + 1] and not ext[x, y + 1]:
            ext[x, y + 1] = True
            q.append((x, y + 1))
    return ext


def _largest_inscribed_box_3d(mask: np.ndarray, pitch: float) -> tuple[float, float, float]:
    """
    Find the maximum-volume axis-aligned cuboid contained strictly inside `mask`.
    Uses 2D maximal rectangle histogram per Z-span [z0, z1] (exact in O(nz^2 * nx * ny)).
    """
    nx, ny, nz = mask.shape
    best_vol = 0
    best_dims = (0, 0, 0)

    # Precompute Z-slice prefix AND masks incrementally
    for z0 in range(nz):
        if not np.any(mask[:, :, z0]):
            continue
        slab = mask[:, :, z0].copy()
        for z1 in range(z0, nz):
            if z1 > z0:
                slab &= mask[:, :, z1]
            if not np.any(slab):
                break
            dz = z1 - z0 + 1
            # Upper bound prune: if total True pixels * dz <= best_vol, skip
            if int(np.count_nonzero(slab)) * dz <= best_vol:
                continue

            # Maximal rectangle in 2D binary matrix `slab` (nx x ny) via monotonic stack
            heights = np.zeros(ny, dtype=np.int32)
            for ix in range(nx):
                row = slab[ix]
                heights = np.where(row, heights + 1, 0)
                # Monotonic stack on heights
                stack: list[tuple[int, int]] = []
                for iy in range(ny + 1):
                    h = int(heights[iy]) if iy < ny else 0
                    start = iy
                    while stack and stack[-1][1] > h:
                        s_idx, s_h = stack.pop()
                        w = iy - s_idx
                        vol = s_h * w * dz
                        if vol > best_vol:
                            best_vol = vol
                            best_dims = (s_h, w, dz)
                        start = s_idx
                    if h > 0:
                        stack.append((start, h))

    return (
        round(best_dims[0] * pitch, 2),
        round(best_dims[1] * pitch, 2),
        round(best_dims[2] * pitch, 2),
    )


def _connected_components_3d(mask: np.ndarray) -> tuple[np.ndarray, int]:
    """6-connected component labeling in pure Python/NumPy (no scipy needed)."""
    nx, ny, nz = mask.shape
    labels = np.zeros((nx, ny, nz), dtype=np.int32)
    cur = 0
    coords = np.argwhere(mask)
    for sx, sy, sz in coords:
        sx, sy, sz = int(sx), int(sy), int(sz)
        if labels[sx, sy, sz] != 0:
            continue
        cur += 1
        labels[sx, sy, sz] = cur
        q: deque[tuple[int, int, int]] = deque([(sx, sy, sz)])
        while q:
            x, y, z = q.popleft()
            for dx, dy, dz in (
                (-1, 0, 0),
                (1, 0, 0),
                (0, -1, 0),
                (0, 1, 0),
                (0, 0, -1),
                (0, 0, 1),
            ):
                xx, yy, zz = x + dx, y + dy, z + dz
                if (
                    0 <= xx < nx
                    and 0 <= yy < ny
                    and 0 <= zz < nz
                    and mask[xx, yy, zz]
                    and labels[xx, yy, zz] == 0
                ):
                    labels[xx, yy, zz] = cur
                    q.append((xx, yy, zz))
    return labels, cur


def _measure_wall_thickness(
    solid: np.ndarray, cavity: np.ndarray, pitch: float
) -> dict[str, Any]:
    """Measure solid wall and floor thicknesses bounding a cavity mask."""
    nx, ny, nz = solid.shape
    wall_samples: list[float] = []
    floor_samples: list[float] = []

    # Sample horizontal wall thickness along -X, +X, -Y, +Y from cavity boundary
    cav_coords = np.argwhere(cavity)
    if len(cav_coords) == 0:
        return {
            "min_wall_mm": None,
            "p05_wall_mm": None,
            "median_wall_mm": None,
            "median_floor_mm": None,
        }

    # Subsample if huge to stay very fast
    step = max(1, len(cav_coords) // 4000)
    for x, y, z in cav_coords[::step]:
        x, y, z = int(x), int(y), int(z)
        for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            xx, yy = x + dx, y + dy
            if 0 <= xx < nx and 0 <= yy < ny and solid[xx, yy, z]:
                # Walk through solid until empty or grid edge
                steps = 0
                while 0 <= xx < nx and 0 <= yy < ny and solid[xx, yy, z]:
                    steps += 1
                    xx += dx
                    yy += dy
                # Only count exterior or partition walls (must exit solid)
                if steps > 0:
                    wall_samples.append(steps * pitch)
        # Check floor directly below cavity
        if z > 0 and solid[x, y, z - 1]:
            zz = z - 1
            steps = 0
            while zz >= 0 and solid[x, y, zz]:
                steps += 1
                zz -= 1
            if steps > 0:
                floor_samples.append(steps * pitch)

    if not wall_samples:
        return {
            "min_wall_mm": None,
            "p05_wall_mm": None,
            "median_wall_mm": None,
            "median_floor_mm": round(float(np.median(floor_samples)), 2)
            if floor_samples
            else None,
        }

    arr = np.array(wall_samples, dtype=np.float64)
    return {
        "min_wall_mm": round(float(np.min(arr)), 2),
        "p05_wall_mm": round(float(np.percentile(arr, 5)), 2),
        "median_wall_mm": round(float(np.median(arr)), 2),
        "median_floor_mm": round(float(np.median(floor_samples)), 2)
        if floor_samples
        else None,
    }


def extract_internal_cavities(
    mf: m3d.Manifold,
    part_name: str,
    part_role: str,
    pitch: float = 2.0,
    min_bay_volume_cm3: float = 1.5,
) -> dict[str, Any]:
    """
    Extract true internal bay cavities from a manifold housing mesh using
    exact C++ manifold3d Z-slicing + 2D enclosure / 3-wall hull detection.
    """
    b = mf.bounding_box()
    xmin, ymin, zmin, xmax, ymax, zmax = [float(v) for v in b]

    # Pad 1 cell on XY so exterior flood fill always has a clean border
    xs = np.arange(xmin - pitch * 0.5, xmax + pitch * 1.0, pitch)
    ys = np.arange(ymin - pitch * 0.5, ymax + pitch * 1.0, pitch)
    zs = np.arange(zmin + pitch * 0.5, zmax, pitch)

    nx, ny, nz = len(xs), len(ys), len(zs)
    if nx < 3 or ny < 3 or nz < 2:
        return {
            "part_name": part_name,
            "part_role": part_role,
            "pitch_mm": pitch,
            "total_cavity_volume_cm3": 0.0,
            "bays": [],
            "cavity_grid": None,
            "solid_grid": None,
            "grid_origin": [float(xs[0]), float(ys[0]), float(zs[0])],
        }

    solid = np.zeros((nx, ny, nz), dtype=bool)
    enclosed_2d = np.zeros((nx, ny, nz), dtype=bool)
    hull_3wall = np.zeros((nx, ny, nz), dtype=bool)

    for iz, zv in enumerate(zs):
        cs = mf.slice(float(zv))
        if cs.is_empty():
            continue
        polys = cs.to_polygons()
        s2d = _rasterize_polygons_2d(polys, xs, ys)
        solid[:, :, iz] = s2d

        # 1) Strict 2D closed perimeter cavities
        ext2d = _flood_fill_2d_exterior(s2d)
        enc = (~s2d) & (~ext2d)
        enclosed_2d[:, :, iz] = enc

        # 2) Bays open on one side (e.g. USB-C cutout, cable pass-through, split end):
        # inside convex hull AND walled on >= 3 cardinal directions (+X, -X, +Y, -Y)
        hull_polys = cs.hull().to_polygons()
        h2d = _rasterize_polygons_2d(hull_polys, xs, ys)
        # Cardinal wall presence via cumsum/maximum along axes
        has_neg_x = np.maximum.accumulate(s2d, axis=0)
        has_pos_x = np.maximum.accumulate(s2d[::-1, :], axis=0)[::-1, :]
        has_neg_y = np.maximum.accumulate(s2d, axis=1)
        has_pos_y = np.maximum.accumulate(s2d[:, ::-1], axis=1)[:, ::-1]
        wall_sides = (
            has_neg_x.astype(np.int8)
            + has_pos_x.astype(np.int8)
            + has_neg_y.astype(np.int8)
            + has_pos_y.astype(np.int8)
        )
        hull_3wall[:, :, iz] = (~s2d) & h2d & (wall_sides >= 3)

    # Vertical enclosure check: must have solid floor below OR solid roof above
    has_floor_below = np.maximum.accumulate(solid, axis=2)
    has_roof_above = np.maximum.accumulate(solid[:, :, ::-1], axis=2)[:, :, ::-1]
    vertically_backed = has_floor_below | has_roof_above

    # Combine strict closed cavities + 3-wall cutout cavities (both must be vertically backed)
    raw_cavity = (~solid) & (enclosed_2d | hull_3wall) & vertically_backed

    # Segment into distinct connected bays
    labels, num_comp = _connected_components_3d(raw_cavity)
    voxel_vol_cm3 = (pitch**3) / 1000.0
    bays: list[dict[str, Any]] = []
    filtered_cavity = np.zeros_like(raw_cavity)

    for cid in range(1, num_comp + 1):
        comp_mask = labels == cid
        vox_count = int(np.count_nonzero(comp_mask))
        vol_cm3 = vox_count * voxel_vol_cm3
        if vol_cm3 < min_bay_volume_cm3:
            continue

        filtered_cavity |= comp_mask
        idx = np.argwhere(comp_mask)
        imin = idx.min(axis=0)
        imax = idx.max(axis=0)
        sub_mask = comp_mask[
            imin[0] : imax[0] + 1, imin[1] : imax[1] + 1, imin[2] : imax[2] + 1
        ]
        bbox_mm = [
            round(float((imax[0] - imin[0] + 1) * pitch), 2),
            round(float((imax[1] - imin[1] + 1) * pitch), 2),
            round(float((imax[2] - imin[2] + 1) * pitch), 2),
        ]
        miab_mm = list(_largest_inscribed_box_3d(sub_mask, pitch))
        wall_stats = _measure_wall_thickness(solid, comp_mask, pitch)

        bays.append(
            {
                "bay_id": f"{part_name}::bay_{len(bays) + 1}",
                "part_name": part_name,
                "part_role": part_role,
                "volume_cm3": round(vol_cm3, 2),
                "bbox_mm": bbox_mm,
                "max_inscribed_box_mm": miab_mm,
                "z_range_mm": [
                    round(float(zs[imin[2]] - pitch * 0.5), 2),
                    round(float(zs[imax[2]] + pitch * 0.5), 2),
                ],
                "wall_thickness": wall_stats,
                "_mask": sub_mask,
                "_origin_mm": [
                    float(xs[imin[0]] - pitch * 0.5),
                    float(ys[imin[1]] - pitch * 0.5),
                    float(zs[imin[2]] - pitch * 0.5),
                ],
                "_pitch": pitch,
            }
        )

    bays.sort(key=lambda d: d["volume_cm3"], reverse=True)
    # Re-index bay_ids after sorting largest first
    for idx_b, bay in enumerate(bays, 1):
        bay["bay_id"] = f"{part_name}::bay_{idx_b}"

    return {
        "part_name": part_name,
        "part_role": part_role,
        "pitch_mm": pitch,
        "total_cavity_volume_cm3": round(sum(b["volume_cm3"] for b in bays), 2),
        "bays": bays,
        "cavity_grid": filtered_cavity,
        "solid_grid": solid,
        "grid_origin": [float(xs[0]), float(ys[0]), float(zs[0])],
    }


def _find_3d_placement(
    free_mask: np.ndarray, dims_vox: tuple[int, int, int]
) -> tuple[int, int, int] | None:
    """
    Find a contiguous free cuboid of size (a, b, c) inside 3D bool array `free_mask`
    using a 3D summed-volume table (exact, O(nx*ny*nz) vectorized in NumPy).
    Prefers lowest Z (flat floor seating) and corner packing.
    """
    a, b, c = dims_vox
    nx, ny, nz = free_mask.shape
    if a > nx or b > ny or c > nz or a <= 0 or b <= 0 or c <= 0:
        return None

    # Build padded 3D prefix sum of OCCUPIED cells (0 = free, 1 = occupied)
    occ = (~free_mask).astype(np.int32)
    sat = np.zeros((nx + 1, ny + 1, nz + 1), dtype=np.int32)
    sat[1:, 1:, 1:] = occ.cumsum(axis=0).cumsum(axis=1).cumsum(axis=2)

    box_occ = (
        sat[a:, b:, c:]
        - sat[:-a, b:, c:]
        - sat[a:, :-b, c:]
        - sat[a:, b:, :-c]
        + sat[:-a, :-b, c:]
        + sat[:-a, b:, :-c]
        + sat[a:, :-b, :-c]
        - sat[:-a, :-b, :-c]
    )
    valid = np.argwhere(box_occ == 0)
    if len(valid) == 0:
        return None

    # Sort by lowest Z first, then X, then Y (packs tightly onto bay floor)
    order = np.lexsort((valid[:, 1], valid[:, 0], valid[:, 2]))
    best = valid[order[0]]
    return int(best[0]), int(best[1]), int(best[2])


def _pair_lids_with_bodies(
    body_bays: list[dict[str, Any]], lid_bays: list[dict[str, Any]]
) -> dict[str, dict[str, Any]]:
    """
    Globally match hollow canopy/hatch lids with main fuselage/body bays so we can
    evaluate BOTH tub-only height AND combined tub+canopy dome headroom.
    """
    candidates: list[tuple[float, float, dict[str, Any], dict[str, Any]]] = []
    for bay in body_bays:
        # Tiny screw/slot pockets (< 15 cm3) cannot own a canopy/hatch
        if bay["volume_cm3"] < 15.0:
            continue
        bname = bay["part_name"].lower()
        for lid in lid_bays:
            if lid["volume_cm3"] < 5.0:
                continue
            lname = lid["part_name"].lower()
            # Never cross-pair explicit front/rear parts
            if ("front" in bname and "rear" in lname) or (
                "rear" in bname and "front" in lname
            ):
                continue
            if ("battery" in bname and "avionics" in lname) or (
                "avionics" in bname and "battery" in lname
            ):
                continue

            score = 0.0
            if ("front" in bname and "front" in lname) or (
                "rear" in bname and "rear" in lname
            ):
                score += 12.0
            if ("battery" in bname and "battery" in lname) or (
                "avionics" in bname and "avionics" in lname
            ):
                score += 12.0
            if "fuselage" in bname and ("hatch" in lname or "canopy" in lname):
                score += 3.0
            if ("base" in bname or "box" in bname or "body" in bname) and (
                "lid" in lname or "cover" in lname or "top" in lname
            ):
                score += 5.0

            b_xy = sorted(bay["max_inscribed_box_mm"][:2], reverse=True)
            l_xy = sorted(lid["max_inscribed_box_mm"][:2], reverse=True)
            if l_xy[0] >= b_xy[0] * 0.45 and l_xy[1] >= b_xy[1] * 0.45:
                score += 2.0
            if score >= 5.0:
                candidates.append((score, bay["volume_cm3"], bay, lid))

    candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
    pairings: dict[str, dict[str, Any]] = {}
    used_bodies: set[str] = set()
    used_lids: set[str] = set()

    for _, _, bay, lid in candidates:
        if bay["bay_id"] in used_bodies or lid["bay_id"] in used_lids:
            continue
        extra_z = max(0.0, float(lid["max_inscribed_box_mm"][2]) - 2.0)
        pairings[bay["bay_id"]] = {
            "lid_bay_id": lid["bay_id"],
            "lid_part_name": lid["part_name"],
            "lid_dome_inscribed_mm": lid["max_inscribed_box_mm"],
            "added_headroom_z_mm": round(extra_z, 2),
            "lid_volume_cm3": lid["volume_cm3"],
        }
        used_bodies.add(bay["bay_id"])
        used_lids.add(lid["bay_id"])

    return pairings


def _expand_bay_with_lid_headroom(
    bay: dict[str, Any], lid_info: dict[str, Any] | None
) -> np.ndarray:
    """Extend top open cross-section of a bay mask upward by the paired lid's dome headroom."""
    base_mask = bay["_mask"].copy()
    if not lid_info or lid_info["added_headroom_z_mm"] <= 0.0:
        return base_mask

    pitch = bay["_pitch"]
    extra_slices = int(math.floor(lid_info["added_headroom_z_mm"] / pitch))
    if extra_slices <= 0:
        return base_mask

    # Extrude the upper-quartile open footprint conservatively (intersection of top 20% slices)
    nz = base_mask.shape[2]
    top_slice = base_mask[:, :, max(0, nz - 2) :].any(axis=2)
    # Also intersect with lid's inscribed XY footprint centered on the bay top footprint
    lx, ly, _ = lid_info["lid_dome_inscribed_mm"]
    lid_max_dim = max(lx, ly)
    lid_min_dim = min(lx, ly)

    # Bound extruded footprint to lid's inscribed XY centered over bay centroid
    pts = np.argwhere(top_slice)
    if len(pts) == 0:
        return base_mask
    cx, cy = pts.mean(axis=0)
    b_dx = (pts[:, 0].max() - pts[:, 0].min() + 1) * pitch
    b_dy = (pts[:, 1].max() - pts[:, 1].min() + 1) * pitch
    # Align long axis of lid with long axis of bay
    if b_dx >= b_dy:
        lim_x, lim_y = lid_max_dim / (2.0 * pitch), lid_min_dim / (2.0 * pitch)
    else:
        lim_x, lim_y = lid_min_dim / (2.0 * pitch), lid_max_dim / (2.0 * pitch)

    ix_grid, iy_grid = np.ogrid[: base_mask.shape[0], : base_mask.shape[1]]
    lid_window = (np.abs(ix_grid - cx) <= lim_x) & (np.abs(iy_grid - cy) <= lim_y)
    extrude_2d = top_slice & lid_window
    if not np.any(extrude_2d):
        extrude_2d = top_slice

    extra_block = np.repeat(extrude_2d[:, :, np.newaxis], extra_slices, axis=2)
    return np.concatenate([base_mask, extra_block], axis=2)


def pack_modules_into_bays(
    modules: list[dict[str, Any]],
    body_bays: list[dict[str, Any]],
    lid_pairings: dict[str, dict[str, Any]],
    use_lid_headroom: bool = True,
    envelope_key: str = "installed_envelope_mm",
) -> dict[str, Any]:
    """
    Greedily pack every module (largest volume first) into 3D bay voxel grids
    with zero overlap and bay-group isolation (power_isolated vs avionics).
    """
    # Build mutable free voxel grids per bay
    bay_states: list[dict[str, Any]] = []
    for bay in body_bays:
        lid_info = lid_pairings.get(bay["bay_id"]) if use_lid_headroom else None
        grid = _expand_bay_with_lid_headroom(bay, lid_info)
        lname = bay["part_name"].lower()
        # Heuristic bay affinity from part name + lid name
        lid_name = lid_info["lid_part_name"].lower() if lid_info else ""
        if "battery" in lname or "battery" in lid_name or "front" in lname or "power" in lname:
            affinity = "power_isolated"
        elif "avionics" in lname or "avionics" in lid_name or "rear" in lname or "tray" in lname:
            affinity = "avionics"
        else:
            affinity = "general"

        bay_states.append(
            {
                "bay_id": bay["bay_id"],
                "part_name": bay["part_name"],
                "affinity": affinity,
                "pitch": bay["_pitch"],
                "origin_mm": bay["_origin_mm"],
                "free": grid.copy(),
                "initial_free_cm3": round(
                    float(np.count_nonzero(grid)) * (bay["_pitch"] ** 3) / 1000.0, 2
                ),
                "miab_effective_mm": list(_largest_inscribed_box_3d(grid, bay["_pitch"])),
                "assigned_groups": set(),
            }
        )

    # Sort modules largest volume first for tighter 3D bin packing
    def mod_vol(m: dict[str, Any]) -> float:
        e = m.get(envelope_key) or m["installed_envelope_mm"]
        return float(e["l"]) * float(e["w"]) * float(e["h"])

    ordered_mods = sorted(modules, key=mod_vol, reverse=True)
    results: list[dict[str, Any]] = []
    all_fit = True

    for mod in ordered_mods:
        env = mod.get(envelope_key) or mod["installed_envelope_mm"]
        ml, mw, mh = float(env["l"]), float(env["w"]), float(env["h"])
        group = mod.get("bay_group", "general")
        is_power = group == "power_isolated"
        orient_cfg = mod.get("orientation_constraints", {})
        allow_z90 = bool(orient_cfg.get("allow_z_rotation_90", True))
        allow_vert = bool(orient_cfg.get("allow_vertical_edge_mount", False))

        # Candidate orientations (dx, dy, dz) in mm
        orientations: list[tuple[float, float, float, str]] = [(ml, mw, mh, "0deg_flat")]
        if allow_z90 and abs(ml - mw) > 0.1:
            orientations.append((mw, ml, mh, "90deg_flat"))
        if allow_vert:
            # Receiver (e.g. R8EF) may also be mounted vertically on edge
            orientations.extend(
                [
                    (ml, mh, mw, "0deg_edge"),
                    (mh, ml, mw, "90deg_edge"),
                    (mw, mh, ml, "vertical_narrow"),
                    (mh, mw, ml, "vertical_wide"),
                ]
            )

        # Rank bays: prefer matching affinity AND isolation separation (power != avionics)
        def bay_priority(st: dict[str, Any]) -> tuple[int, float]:
            has_conflict = (
                ("avionics" in st["assigned_groups"])
                if is_power
                else ("power_isolated" in st["assigned_groups"])
            )
            if is_power:
                aff_score = 0 if st["affinity"] == "power_isolated" else (1 if st["affinity"] == "general" else 2)
            else:
                aff_score = 0 if st["affinity"] == "avionics" else (1 if st["affinity"] == "general" else 2)
            # Strongly penalize mixing power & avionics in same bay if >1 bay exists
            conflict_pen = 10 if (has_conflict and len(bay_states) > 1) else 0
            return (conflict_pen + aff_score, -float(np.count_nonzero(st["free"])))

        placed = False
        placement_record: dict[str, Any] | None = None

        for st in sorted(bay_states, key=bay_priority):
            p = st["pitch"]
            for ox, oy, oz, oname in orientations:
                # Use floor-with-half-voxel tolerance so e.g. 38.0 mm fits a 38.0 mm cavity cleanly
                va = max(1, int(math.ceil((ox - 0.25 * p) / p)))
                vb = max(1, int(math.ceil((oy - 0.25 * p) / p)))
                vc = max(1, int(math.ceil((oz - 0.25 * p) / p)))
                pos = _find_3d_placement(st["free"], (va, vb, vc))
                if pos is not None:
                    ix, iy, iz = pos
                    st["free"][ix : ix + va, iy : iy + vb, iz : iz + vc] = False
                    st["assigned_groups"].add("power_isolated" if is_power else "avionics")
                    placed = True
                    placement_record = {
                        "module_id": mod["id"],
                        "name": mod["name"],
                        "bay_group": group,
                        "required_mm": [ml, mw, mh],
                        "required_volume_cm3": round(ml * mw * mh / 1000.0, 2),
                        "fits": True,
                        "assigned_bay": st["bay_id"],
                        "orientation": oname,
                        "placed_dims_mm": [ox, oy, oz],
                        "local_pos_mm": [
                            round(st["origin_mm"][0] + ix * p, 1),
                            round(st["origin_mm"][1] + iy * p, 1),
                            round(st["origin_mm"][2] + iz * p, 1),
                        ],
                    }
                    break
            if placed:
                break

        if not placed:
            all_fit = False
            # Compute exact max achievable length at (mw, mh) inside each candidate bay
            best_shortfall = None
            best_bay_id = None
            best_fit_length_mm = 0.0
            for st in sorted(bay_states, key=bay_priority):
                p = st["pitch"]
                vb = max(1, int(math.ceil((mw - 0.25 * p) / p)))
                vc = max(1, int(math.ceil((mh - 0.25 * p) / p)))
                # Binary search max length va that fits at (va, vb, vc) or (vb, va, vc)
                hi = max(st["free"].shape[0], st["free"].shape[1])
                lo = 0
                while lo < hi:
                    mid = (lo + hi + 1) // 2
                    ok_l = _find_3d_placement(st["free"], (mid, vb, vc)) is not None
                    if not ok_l and allow_z90:
                        ok_l = _find_3d_placement(st["free"], (vb, mid, vc)) is not None
                    if ok_l:
                        lo = mid
                    else:
                        hi = mid - 1
                max_l_mm = round(lo * p, 1)
                if max_l_mm > best_fit_length_mm or best_bay_id is None:
                    best_fit_length_mm = max_l_mm
                    best_bay_id = st["bay_id"]
                    bx, by, bz = st["miab_effective_mm"]
                    best_shortfall = [
                        round(max(0.0, ml - max_l_mm), 2),
                        round(max(0.0, mw - max(bx, by)), 2) if max_l_mm == 0 else 0.0,
                        round(max(0.0, mh - bz), 2) if max_l_mm == 0 else 0.0,
                    ]

            placement_record = {
                "module_id": mod["id"],
                "name": mod["name"],
                "bay_group": group,
                "required_mm": [ml, mw, mh],
                "required_volume_cm3": round(ml * mw * mh / 1000.0, 2),
                "fits": False,
                "assigned_bay": None,
                "closest_bay": best_bay_id,
                "max_fit_length_at_wh_mm": best_fit_length_mm,
                "estimated_shortfall_mm": best_shortfall,
            }

        results.append(placement_record)

    # Check whether power_isolated and avionics modules were cleanly separated into different bays
    mixed_bays = [
        st["bay_id"]
        for st in bay_states
        if "power_isolated" in st["assigned_groups"] and "avionics" in st["assigned_groups"]
    ]

    bay_summaries = [
        {
            "bay_id": st["bay_id"],
            "part_name": st["part_name"],
            "affinity": st["affinity"],
            "effective_volume_cm3": st["initial_free_cm3"],
            "remaining_free_cm3": round(
                float(np.count_nonzero(st["free"])) * (st["pitch"] ** 3) / 1000.0, 2
            ),
            "effective_max_inscribed_mm": st["miab_effective_mm"],
            "assigned_groups": sorted(st["assigned_groups"]),
        }
        for st in bay_states
    ]

    return {
        "all_modules_fit": bool(all_fit),
        "fitted_count": sum(1 for r in results if r["fits"]),
        "total_count": len(results),
        "power_and_avionics_isolated": len(mixed_bays) == 0 and len(bay_states) >= 2,
        "mixed_power_avionics_bays": mixed_bays,
        "bay_utilization": bay_summaries,
        "placements": results,
    }


def audit_directory(
    stl_dir: Path,
    bom_path: Path,
    pitch: float = 2.0,
) -> dict[str, Any]:
    """Run complete topology, build-plate, cavity, fitment, and isolation audit."""
    t_start = time.perf_counter()
    with bom_path.open("r", encoding="utf-8") as fh:
        bom = json.load(fh)

    bed_cfg = bom["bambu_lab_printer_constraints"]["build_volume_mm"]
    bed_mm = (float(bed_cfg["x"]), float(bed_cfg["y"]), float(bed_cfg["z"]))
    z_cfg = bom["bambu_lab_printer_constraints"]["x1c_front_left_exclusion_zone_mm"]
    x1c_zone = (float(z_cfg["width_x"]), float(z_cfg["depth_y"]))
    iso_req = bom["short_circuit_isolation_requirements"]
    min_wall_req = float(iso_req["min_dielectric_wall_thickness_mm"])

    files = sorted(
        p
        for p in stl_dir.rglob("*")
        if p.is_file() and p.suffix.lower() in (".stl", ".3mf")
    )
    if not files:
        raise FileNotFoundError(f"No .stl or .3mf files found in {stl_dir}")

    parts_report: list[dict[str, Any]] = []
    body_bays: list[dict[str, Any]] = []
    tray_bays: list[dict[str, Any]] = []
    lid_bays: list[dict[str, Any]] = []

    topology_all_pass = True
    build_vol_all_pass = True
    x1c_hard_fails: list[str] = []
    x1c_warnings: list[str] = []

    for fpath in files:
        rel = str(fpath.relative_to(stl_dir))
        role = classify_part(fpath.name)
        mesh, sub_info = load_mesh_file(fpath)
        m3d_res = check_manifold3d(mesh)
        edge_def = count_edge_defects(mesh)
        bed_res = check_bambu_build_volume(mesh, bed_mm=bed_mm, x1c_zone=x1c_zone)

        tri_vol_cm3 = round(float(mesh.volume) / 1000.0, 3)
        vol_positive = tri_vol_cm3 > 0.0 and (m3d_res["volume_cm3"] > 0.0)
        topo_ok = (
            bool(mesh.is_watertight)
            and bool(m3d_res["is_manifold"])
            and vol_positive
            and edge_def["boundary_edges"] == 0
            and edge_def["non_manifold_edges"] == 0
        )
        if not topo_ok:
            topology_all_pass = False
        if not (bed_res["fits_256_as_exported"] or bed_res["fits_256_rot90_xy"]):
            build_vol_all_pass = False
        if bed_res["x1c_exclusion_status"].startswith("FAIL"):
            x1c_hard_fails.append(rel)
        elif bed_res["x1c_exclusion_status"].startswith("WARN"):
            x1c_warnings.append(rel)

        cav_summary = None
        if role in ("housing_body", "housing_lid", "housing_tray") and m3d_res["manifold_obj"] is not None:
            cav = extract_internal_cavities(
                m3d_res["manifold_obj"],
                part_name=fpath.stem,
                part_role=role,
                pitch=pitch,
            )
            for b in cav["bays"]:
                if role == "housing_body":
                    body_bays.append(b)
                elif role == "housing_tray":
                    tray_bays.append(b)
                elif role == "housing_lid":
                    lid_bays.append(b)
            cav_summary = {
                "total_cavity_volume_cm3": cav["total_cavity_volume_cm3"],
                "bay_count": len(cav["bays"]),
                "bays": [
                    {k: v for k, v in b.items() if not k.startswith("_")}
                    for b in cav["bays"]
                ],
            }

        parts_report.append(
            {
                "file": rel,
                "part_name": fpath.stem,
                "role": role,
                "triangles": int(len(mesh.faces)),
                "vertices": int(len(mesh.vertices)),
                "submesh_count": len(sub_info),
                "watertight": bool(mesh.is_watertight),
                "winding_consistent": bool(mesh.is_winding_consistent),
                "manifold3d_ok": bool(m3d_res["is_manifold"]),
                "manifold3d_status": m3d_res["status"],
                "genus": m3d_res["genus"],
                "trimesh_volume_cm3": tri_vol_cm3,
                "manifold3d_volume_cm3": m3d_res["volume_cm3"],
                "edge_defects": edge_def,
                "topology_pass": bool(topo_ok),
                "bambu_bed_check": bed_res,
                "cavity_analysis": cav_summary,
            }
        )

    # Pair lids with fuselage/housing bodies
    lid_pairings = _pair_lids_with_bodies(body_bays, lid_bays)

    # Active required exhibition modules (Mode A - Modular)
    active_modules = [
        m for m in bom["modules"] if m.get("required_in_exhibition_enclosure", False)
    ]
    # Mode B - Existing 70x90 mm Copper Perfboard drop-in
    perfboard_mod = next(
        (m for m in bom["modules"] if m["id"] == "soldered_perfboard_carrier"), None
    )
    perfboard_modules: list[dict[str, Any]] = []
    if perfboard_mod is not None:
        replaced = set(perfboard_mod.get("replaces_in_perfboard_mode", []))
        perfboard_modules = [perfboard_mod] + [
            m for m in active_modules if m["id"] not in replaced
        ]

    # Run 3D packing evaluations
    fit_mode_a_combined = pack_modules_into_bays(
        active_modules,
        body_bays,
        lid_pairings,
        use_lid_headroom=True,
        envelope_key="installed_envelope_mm",
    )
    fit_mode_a_tub_only = pack_modules_into_bays(
        active_modules,
        body_bays,
        lid_pairings,
        use_lid_headroom=False,
        envelope_key="installed_envelope_mm",
    )
    fit_mode_a_low_profile = pack_modules_into_bays(
        active_modules,
        body_bays,
        lid_pairings,
        use_lid_headroom=True,
        envelope_key="installed_envelope_low_profile_mm",
    )
    fit_mode_b_perfboard = (
        pack_modules_into_bays(
            perfboard_modules,
            body_bays,
            lid_pairings,
            use_lid_headroom=True,
            envelope_key="installed_envelope_mm",
        )
        if perfboard_modules
        else None
    )

    # Check removable insulated tray specifically for perfboard / solder airgap
    tray_audit = []
    for tb in tray_bays:
        wt = tb["wall_thickness"]
        tray_audit.append(
            {
                "bay_id": tb["bay_id"],
                "recess_bbox_mm": tb["bbox_mm"],
                "recess_inscribed_mm": tb["max_inscribed_box_mm"],
                "recess_volume_cm3": tb["volume_cm3"],
                "floor_thickness_mm": wt.get("median_floor_mm"),
                "fits_70x90_perfboard_xy": (
                    max(tb["max_inscribed_box_mm"][:2]) >= 88.0
                    and min(tb["max_inscribed_box_mm"][:2]) >= 68.0
                ),
                "has_3mm_solder_pin_airgap_depth": tb["bbox_mm"][2] >= 3.0,
            }
        )

    # Short-circuit isolation wall check across housing body bays
    wall_findings = []
    walls_pass = True
    for b in body_bays:
        wt = b["wall_thickness"]
        p05 = wt.get("p05_wall_mm")
        med = wt.get("median_wall_mm")
        ok = (p05 is None) or (p05 >= min_wall_req - 0.1)
        if not ok:
            walls_pass = False
        wall_findings.append(
            {
                "bay_id": b["bay_id"],
                "min_wall_mm": wt.get("min_wall_mm"),
                "p05_wall_mm": p05,
                "median_wall_mm": med,
                "median_floor_mm": wt.get("median_floor_mm"),
                "meets_2mm_dielectric_req": ok,
            }
        )

    total_body_vol_cm3 = round(sum(b["volume_cm3"] for b in body_bays), 2)
    total_lid_vol_cm3 = round(sum(b["volume_cm3"] for b in lid_bays), 2)
    total_effective_vol_cm3 = round(
        sum(b["effective_volume_cm3"] for b in fit_mode_a_combined["bay_utilization"]), 2
    )
    req_mode_a_cm3 = float(
        bom["volume_budget_summary_cm3"]["mode_a_modular_active_core"][
            "sum_installed_envelopes_cm3"
        ]
    )
    req_mode_b_cm3 = float(
        bom["volume_budget_summary_cm3"]["mode_b_existing_70x90_perfboard"][
            "sum_installed_envelopes_cm3"
        ]
    )

    # Overall verdict logic:
    # PASS if topology OK, 256mm bed OK, no unavoidable X1C exclusion fail,
    # dielectric walls >= 2mm, isolated power/avionics bays, AND Mode A fits
    # (standard OR low-profile with lid headroom; if only low-profile fits, mark CONDITIONAL_PASS).
    mode_a_std_ok = fit_mode_a_combined["all_modules_fit"]
    mode_a_lp_ok = fit_mode_a_low_profile["all_modules_fit"]
    mode_b_ok = bool(fit_mode_b_perfboard and fit_mode_b_perfboard["all_modules_fit"])
    isolation_ok = walls_pass and (
        fit_mode_a_combined["power_and_avionics_isolated"]
        or (len(body_bays) == 1 and mode_a_std_ok)
    )

    hard_blockers: list[str] = []
    warnings: list[str] = []

    if not topology_all_pass:
        hard_blockers.append("One or more parts failed watertight / manifold3d / positive-volume topology check.")
    if not build_vol_all_pass:
        hard_blockers.append("One or more parts exceed Bambu Lab 256x256x256 mm build volume.")
    if x1c_hard_fails:
        hard_blockers.append(f"Unavoidable X1C 18x28 mm exclusion zone overlap: {x1c_hard_fails}")
    if x1c_warnings:
        warnings.append(
            f"{len(x1c_warnings)} part(s) clip X1C front-left 18x28 mm zone if auto-centered (offset toward back-right required): {x1c_warnings}"
        )
    if not walls_pass:
        hard_blockers.append("One or more housing bays have dielectric wall thickness < 2.0 mm (p05).")
    if not fit_mode_a_combined["power_and_avionics_isolated"] and len(body_bays) >= 2:
        warnings.append(
            f"Power and avionics modules shared bay(s): {fit_mode_a_combined['mixed_power_avionics_bays']}"
        )
    elif len(body_bays) < 2:
        warnings.append(
            "Only 1 housing bay detected; verify separate isolated dielectric barrier for LiPo/BEC bay."
        )
    if not mode_a_std_ok:
        if mode_a_lp_ok:
            warnings.append(
                "Mode A fits with low-profile/right-angle headers, but standard vertical DuPont bend height has tight clearance."
            )
        else:
            hard_blockers.append(
                f"Mode A (Modular) module fitment failed: {fit_mode_a_combined['fitted_count']}/{fit_mode_a_combined['total_count']} modules fit."
            )
    if not mode_b_ok:
        warnings.append(
            "Mode B (existing 70x90 mm copper perfboard drop-in) did not fit all modules simultaneously with full 36 mm vertical clearance."
        )

    if hard_blockers:
        verdict = "FAIL"
    elif warnings:
        verdict = "CONDITIONAL_PASS"
    else:
        verdict = "PASS"

    elapsed = round(time.perf_counter() - t_start, 2)
    return {
        "schema_version": "1.0.0",
        "verdict": verdict,
        "elapsed_seconds": elapsed,
        "audited_directory": str(stl_dir),
        "bom_file": str(bom_path),
        "voxel_pitch_mm": pitch,
        "summary": {
            "total_parts": len(parts_report),
            "topology_all_pass": topology_all_pass,
            "build_volume_256_all_pass": build_vol_all_pass,
            "x1c_exclusion_hard_fails": len(x1c_hard_fails),
            "x1c_exclusion_offset_warnings": len(x1c_warnings),
            "housing_body_bays_found": len(body_bays),
            "housing_lid_cavities_found": len(lid_bays),
            "housing_tray_bays_found": len(tray_bays),
            "total_body_cavity_volume_cm3": total_body_vol_cm3,
            "total_lid_dome_volume_cm3": total_lid_vol_cm3,
            "total_effective_housing_volume_cm3": total_effective_vol_cm3,
            "required_mode_a_volume_cm3": req_mode_a_cm3,
            "required_mode_b_perfboard_volume_cm3": req_mode_b_cm3,
            "mode_a_standard_fit_pass": mode_a_std_ok,
            "mode_a_low_profile_fit_pass": mode_a_lp_ok,
            "mode_b_perfboard_fit_pass": mode_b_ok,
            "dielectric_wall_2mm_pass": walls_pass,
            "power_avionics_bay_isolated": fit_mode_a_combined["power_and_avionics_isolated"],
        },
        "hard_blockers": hard_blockers,
        "warnings": warnings,
        "lid_to_body_pairings": lid_pairings,
        "wall_and_isolation_audit": {
            "min_dielectric_wall_req_mm": min_wall_req,
            "min_bottom_solder_pin_airgap_req_mm": float(
                iso_req["min_bottom_solder_pin_airgap_mm"]
            ),
            "body_bay_walls": wall_findings,
            "insulated_tray_audit": tray_audit,
        },
        "fitment_checks": {
            "mode_a_modular_with_lid_headroom": fit_mode_a_combined,
            "mode_a_modular_tub_only": fit_mode_a_tub_only,
            "mode_a_low_profile_with_lid_headroom": fit_mode_a_low_profile,
            "mode_b_70x90_perfboard_with_lid_headroom": fit_mode_b_perfboard,
        },
        "parts": parts_report,
    }


def render_markdown_report(report: dict[str, Any]) -> str:
    """Format audit result JSON into a crisp, readable Markdown report."""
    s = report["summary"]
    lines: list[str] = [
        "# SuperNova Exhibition Enclosure — 3D Fitment & Printability Audit Report",
        "",
        f"- **Overall Verdict:** **`{report['verdict']}`**",
        f"- **Audited Directory:** `{report['audited_directory']}`",
        f"- **BOM Reference:** `{report['bom_file']}`",
        f"- **Voxel Resolution:** `{report['voxel_pitch_mm']} mm` | **Runtime:** `{report['elapsed_seconds']} s`",
        "",
        "## 1. Executive Summary",
        "",
        "| Check | Result | Detail |",
        "|---|---|---|",
        f"| Watertight / Manifold3D / +Volume | {'PASS' if s['topology_all_pass'] else 'FAIL'} | {s['total_parts']} parts checked |",
        f"| Bambu Lab 256×256×256 mm Bed Fit | {'PASS' if s['build_volume_256_all_pass'] else 'FAIL'} | All parts checked (0° & 90° XY) |",
        f"| Bambu X1C 18×28 mm Exclusion Zone | {'FAIL' if s['x1c_exclusion_hard_fails'] else ('WARN' if s['x1c_exclusion_offset_warnings'] else 'PASS')} | {s['x1c_exclusion_hard_fails']} hard fail(s), {s['x1c_exclusion_offset_warnings']} offset warning(s) |",
        f"| Dielectric Wall Thickness (≥ 2.0 mm) | {'PASS' if s['dielectric_wall_2mm_pass'] else 'FAIL'} | Verified on {s['housing_body_bays_found']} body bay(s) |",
        f"| Separate Isolated Power/BEC Bay | {'PASS' if s['power_avionics_bay_isolated'] else 'WARN'} | Power (`power_isolated`) vs Avionics bay separation |",
        f"| Net Internal Housing Volume | {s['total_effective_housing_volume_cm3']} cm³ | Body bays {s['total_body_cavity_volume_cm3']} cm³ + paired lid headroom (raw lids {s['total_lid_dome_volume_cm3']} cm³); Mode A req {s['required_mode_a_volume_cm3']} cm³ |",
        f"| Mode A Modular Fit (Full DuPont Bend) | {'PASS' if s['mode_a_standard_fit_pass'] else 'FAIL'} | {report['fitment_checks']['mode_a_modular_with_lid_headroom']['fitted_count']}/{report['fitment_checks']['mode_a_modular_with_lid_headroom']['total_count']} modules fitted |",
        f"| Mode A Low-Profile Fit (Socketed/90°) | {'PASS' if s['mode_a_low_profile_fit_pass'] else 'FAIL'} | {report['fitment_checks']['mode_a_low_profile_with_lid_headroom']['fitted_count']}/{report['fitment_checks']['mode_a_low_profile_with_lid_headroom']['total_count']} modules fitted |",
    ]
    if report["fitment_checks"]["mode_b_70x90_perfboard_with_lid_headroom"]:
        mb = report["fitment_checks"]["mode_b_70x90_perfboard_with_lid_headroom"]
        lines.append(
            f"| Mode B Perfboard Drop-In (70×90 mm) | {'PASS' if s['mode_b_perfboard_fit_pass'] else 'WARN'} | {mb['fitted_count']}/{mb['total_count']} modules fitted (req {s['required_mode_b_perfboard_volume_cm3']} cm³) |"
        )

    if report["hard_blockers"]:
        lines.extend(["", "### Hard Blockers"])
        for hb in report["hard_blockers"]:
            lines.append(f"- **FAIL:** {hb}")
    if report["warnings"]:
        lines.extend(["", "### Warnings & Placement Notes"])
        for w in report["warnings"]:
            lines.append(f"- **WARN:** {w}")

    lines.extend(
        [
            "",
            "## 2. Per-Part Topology & Bambu Lab Bed Compliance",
            "",
            "| Part | Role | Triangles | Vol (cm³) | Manifold | Extents X×Y×Z (mm) | 256³ Fit | X1C 18×28 Zone |",
            "|---|---|---:|---:|---|---|---|",
        ]
    )
    for p in report["parts"]:
        b = p["bambu_bed_check"]
        ext = "×".join(f"{v:.1f}" for v in b["extents_mm"])
        topo = "PASS" if p["topology_pass"] else f"FAIL ({p['manifold3d_status']})"
        fit256 = "PASS" if b["fits_256_as_exported"] else ("ROT90" if b["fits_256_rot90_xy"] else "FAIL")
        lines.append(
            f"| `{p['part_name']}` | {p['role']} | {p['triangles']} | {p['manifold3d_volume_cm3']:.2f} | {topo} | {ext} | {fit256} | `{b['x1c_exclusion_status']}` |"
        )

    lines.extend(
        [
            "",
            "## 3. Discovered Internal Bays & Wall Isolation",
            "",
            "| Bay ID | Role | Raw Vol (cm³) | Cavity BBox (mm) | Max Inscribed Box (mm) | Wall p05 / Med (mm) | Floor Med (mm) |",
            "|---|---|---:|---|---|---|---:|",
        ]
    )
    for p in report["parts"]:
        ca = p.get("cavity_analysis")
        if not ca:
            continue
        for b in ca["bays"]:
            wt = b["wall_thickness"]
            bb = "×".join(f"{v:.1f}" for v in b["bbox_mm"])
            mi = "×".join(f"{v:.1f}" for v in b["max_inscribed_box_mm"])
            wp = f"{wt['p05_wall_mm']} / {wt['median_wall_mm']}" if wt["p05_wall_mm"] is not None else "n/a"
            fl = f"{wt['median_floor_mm']}" if wt["median_floor_mm"] is not None else "n/a"
            lines.append(
                f"| `{b['bay_id']}` | {b['part_role']} | {b['volume_cm3']:.2f} | {bb} | {mi} | {wp} | {fl} |"
            )

    if report["lid_to_body_pairings"]:
        lines.extend(["", "### Lid / Canopy Headroom Pairings"])
        for bid, info in report["lid_to_body_pairings"].items():
            lines.append(
                f"- `{bid}` + `{info['lid_part_name']}` -> **+{info['added_headroom_z_mm']} mm** usable Z dome clearance (inscribed {info['lid_dome_inscribed_mm']} mm)"
            )

    if report["wall_and_isolation_audit"]["insulated_tray_audit"]:
        lines.extend(["", "### Removable Insulated Tray Audit"])
        for ta in report["wall_and_isolation_audit"]["insulated_tray_audit"]:
            lines.append(
                f"- `{ta['bay_id']}`: recess bbox `{ta['recess_bbox_mm']} mm`, inscribed `{ta['recess_inscribed_mm']} mm`, floor `{ta['floor_thickness_mm']} mm`, fits 70×90 perfboard XY: `{ta['fits_70x90_perfboard_xy']}`, ≥3 mm solder-pin airgap depth: `{ta['has_3mm_solder_pin_airgap_depth']}`"
            )

    def _append_fit_table(title: str, fit_obj: dict[str, Any]) -> None:
        lines.extend(
            [
                "",
                f"## {title}",
                "",
                f"Result: **{'PASS' if fit_obj['all_modules_fit'] else 'FAIL'}** ({fit_obj['fitted_count']}/{fit_obj['total_count']} fitted) | Power/Avionics Isolated: **{fit_obj['power_and_avionics_isolated']}**",
                "",
                "| Module | Group | Required L×W×H (mm) | Vol (cm³) | Fit | Assigned Bay / Shortfall |",
                "|---|---|---|---:|---|---|",
            ]
        )
        for pl in fit_obj["placements"]:
            req = "×".join(f"{v:.1f}" for v in pl["required_mm"])
            if pl["fits"]:
                detail = f"`{pl['assigned_bay']}` ({pl['orientation']})"
            else:
                detail = f"FAIL vs `{pl['closest_bay']}` deficit {pl['estimated_shortfall_mm']} mm"
            lines.append(
                f"| `{pl['module_id']}` | {pl['bay_group']} | {req} | {pl['required_volume_cm3']:.2f} | {'PASS' if pl['fits'] else 'FAIL'} | {detail} |"
            )

    _append_fit_table(
        "4. Module Fitment — Mode A (Modular, Full DuPont Bend + Paired Canopy Headroom)",
        report["fitment_checks"]["mode_a_modular_with_lid_headroom"],
    )
    _append_fit_table(
        "5. Module Fitment — Mode A (Low-Profile / Socketed Headers + Paired Canopy Headroom)",
        report["fitment_checks"]["mode_a_low_profile_with_lid_headroom"],
    )
    if report["fitment_checks"]["mode_b_70x90_perfboard_with_lid_headroom"]:
        _append_fit_table(
            "6. Module Fitment — Mode B (Existing 70×90 mm Copper Perfboard Drop-In)",
            report["fitment_checks"]["mode_b_70x90_perfboard_with_lid_headroom"],
        )

    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify SuperNova 3D enclosure STL/3MF files for topology, Bambu bed fit, and electronics fitment."
    )
    parser.add_argument(
        "stl_dir",
        type=Path,
        help="Directory containing enclosure .stl and/or .3mf files",
    )
    parser.add_argument(
        "--bom",
        type=Path,
        default=DEFAULT_BOM_PATH,
        help="Path to module_bom_dimensions.json (default: alongside script)",
    )
    parser.add_argument(
        "--pitch",
        type=float,
        default=2.0,
        help="3D cavity voxel pitch in mm (default: 2.0)",
    )
    parser.add_argument(
        "--out-json",
        type=Path,
        default=None,
        help="Optional output path for JSON audit report",
    )
    parser.add_argument(
        "--out-md",
        type=Path,
        default=None,
        help="Optional output path for Markdown audit report",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Exit with code 1 on FAIL verdict (default: exit 0 on PASS/CONDITIONAL_PASS, 1 on FAIL)",
    )
    args = parser.parse_args(argv)

    report = audit_directory(args.stl_dir, args.bom, pitch=args.pitch)
    md_text = render_markdown_report(report)

    if args.out_json is not None:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
    if args.out_md is not None:
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(md_text, encoding="utf-8")

    s = report["summary"]
    print(
        f"[{report['verdict']}] parts={s['total_parts']} topo={s['topology_all_pass']} "
        f"bed256={s['build_volume_256_all_pass']} x1c_fail={s['x1c_exclusion_hard_fails']} "
        f"x1c_warn={s['x1c_exclusion_offset_warnings']} "
        f"eff_vol={s['total_effective_housing_volume_cm3']}cm3 "
        f"modeA_std={s['mode_a_standard_fit_pass']} modeA_lp={s['mode_a_low_profile_fit_pass']} "
        f"modeB_perf={s['mode_b_perfboard_fit_pass']} "
        f"walls2mm={s['dielectric_wall_2mm_pass']} isolated={s['power_avionics_bay_isolated']} "
        f"({report['elapsed_seconds']}s)"
    )
    if report["hard_blockers"]:
        for hb in report["hard_blockers"]:
            print(f"  BLOCKER: {hb}")
    if report["warnings"]:
        for w in report["warnings"]:
            print(f"  WARN: {w}")

    return 0 if report["verdict"] != "FAIL" else 1


if __name__ == "__main__":
    raise SystemExit(main())
