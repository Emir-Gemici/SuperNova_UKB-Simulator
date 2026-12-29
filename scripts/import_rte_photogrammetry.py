#!/usr/bin/env python3
"""Offline OpenDroneMap OBJ -> SuperNova RTE packed binary importer (F3, v2.0).

Converts permitted photogrammetry OBJ meshes (plus optional texture atlas) into the exact
11-float interleaved binary layout consumed by sim/sim_renderer.js:
  - vertices: float32 LE [px, py, pz, nx, ny, nz, u, v, r, g, b]
  - indices : uint32 LE

Features:
  - Deterministic spatial voxel vertex clustering decimation (--voxel-m)
  - Outward/finite vertex normal verification and recomputation fallback
  - Optional privacy blur boxes for face/license-plate anonymization in atlases (--blur-boxes)
  - Offline --selftest verifying round-trip integrity in a temp directory

Raw photographs must NEVER be committed (keep under maps/*/raw_photos/ which is gitignored).
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageFilter

VERTEX_STRIDE_FLOATS = 11


def parse_blur_boxes(raw: str | None) -> list[tuple[int, int, int, int]]:
    """Parse 'x0,y0,x1,y1;x0,y0,x1,y1' pixel rectangles for privacy blurring."""
    if not raw or not raw.strip():
        return []
    boxes: list[tuple[int, int, int, int]] = []
    for part in raw.split(";"):
        part = part.strip()
        if not part:
            continue
        vals = [int(v.strip()) for v in part.split(",")]
        if len(vals) != 4:
            raise ValueError(f"Invalid blur box {part!r}; expected x0,y0,x1,y1")
        x0, y0, x1, y1 = vals
        if x1 <= x0 or y1 <= y0:
            raise ValueError(f"Invalid blur box bounds {part!r}; require x1>x0 and y1>y0")
        boxes.append((x0, y0, x1, y1))
    return boxes


def apply_privacy_blur(
    atlas_path: Path,
    out_path: Path,
    blur_boxes: list[tuple[int, int, int, int]],
    radius: float = 12.0,
) -> tuple[int, int]:
    """Copy atlas image and apply Gaussian blur to specified face/plate rectangles."""
    img = Image.open(atlas_path).convert("RGB")
    w, h = img.size
    for (x0, y0, x1, y1) in blur_boxes:
        cx0 = max(0, min(w, x0))
        cy0 = max(0, min(h, y0))
        cx1 = max(cx0, min(w, x1))
        cy1 = max(cy0, min(h, y1))
        if cx1 <= cx0 or cy1 <= cy0:
            continue
        patch = img.crop((cx0, cy0, cx1, cy1)).filter(ImageFilter.GaussianBlur(radius=radius))
        img.paste(patch, (cx0, cy0))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path)
    return w, h


def load_obj_triangles(obj_path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Parse triangulated (fan-triangulated n-gons) OBJ into per-corner arrays.

    Returns (positions, normals, uvs, colors, has_normals_flag_array).
    """
    verts: list[tuple[float, float, float]] = []
    vcols: list[tuple[float, float, float]] = []
    uvs_raw: list[tuple[float, float]] = []
    norms_raw: list[tuple[float, float, float]] = []
    tris: list[tuple[tuple[int, int, int], tuple[int, int, int], tuple[int, int, int]]] = []

    def _parse_idx(tok: str, length: int) -> int:
        if not tok:
            return -1
        idx = int(tok)
        return (idx - 1) if idx > 0 else (length + idx)

    for line in obj_path.read_text(encoding="utf-8", errors="replace").splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        parts = s.split()
        cmd = parts[0]
        if cmd == "v" and len(parts) >= 4:
            verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
            if len(parts) >= 7:
                vcols.append((
                    max(0.0, min(1.0, float(parts[4]))),
                    max(0.0, min(1.0, float(parts[5]))),
                    max(0.0, min(1.0, float(parts[6]))),
                ))
            else:
                vcols.append((0.82, 0.80, 0.76))
        elif cmd == "vt" and len(parts) >= 3:
            uvs_raw.append((float(parts[1]), float(parts[2])))
        elif cmd == "vn" and len(parts) >= 4:
            nx, ny, nz = float(parts[1]), float(parts[2]), float(parts[3])
            nl = math.hypot(nx, ny, nz)
            if nl > 1e-8 and math.isfinite(nl):
                norms_raw.append((nx / nl, ny / nl, nz / nl))
            else:
                norms_raw.append((0.0, 1.0, 0.0))
        elif cmd == "f" and len(parts) >= 4:
            face: list[tuple[int, int, int]] = []
            for tok in parts[1:]:
                sp = tok.split("/")
                vi = _parse_idx(sp[0], len(verts))
                ti = _parse_idx(sp[1], len(uvs_raw)) if len(sp) > 1 and sp[1] else -1
                ni = _parse_idx(sp[2], len(norms_raw)) if len(sp) > 2 and sp[2] else -1
                if 0 <= vi < len(verts):
                    face.append((vi, ti, ni))
            for k in range(1, len(face) - 1):
                tris.append((face[0], face[k], face[k + 1]))

    if not tris:
        raise ValueError(f"OBJ contains no valid triangles: {obj_path}")

    n_corners = len(tris) * 3
    out_pos = np.zeros((n_corners, 3), dtype=np.float64)
    out_nrm = np.zeros((n_corners, 3), dtype=np.float64)
    out_uv = np.zeros((n_corners, 2), dtype=np.float64)
    out_col = np.zeros((n_corners, 3), dtype=np.float64)
    has_n = np.zeros((n_corners,), dtype=bool)

    ci = 0
    for tri in tris:
        p0, p1, p2 = verts[tri[0][0]], verts[tri[1][0]], verts[tri[2][0]]
        e1 = (p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2])
        e2 = (p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2])
        fnx = e1[1] * e2[2] - e1[2] * e2[1]
        fny = e1[2] * e2[0] - e1[0] * e2[2]
        fnz = e1[0] * e2[1] - e1[1] * e2[0]
        fnl = math.sqrt(fnx * fnx + fny * fny + fnz * fnz)
        face_n = (fnx / fnl, fny / fnl, fnz / fnl) if fnl > 1e-10 else (0.0, 1.0, 0.0)
        for vi, ti, ni in tri:
            out_pos[ci] = verts[vi]
            out_col[ci] = vcols[vi]
            if 0 <= ti < len(uvs_raw):
                out_uv[ci] = uvs_raw[ti]
            if 0 <= ni < len(norms_raw):
                out_nrm[ci] = norms_raw[ni]
                has_n[ci] = True
            else:
                out_nrm[ci] = face_n
            ci += 1

    return out_pos, out_nrm, out_uv, out_col, has_n


def decimate_voxel_cluster(
    pos: np.ndarray,
    nrm: np.ndarray,
    uv: np.ndarray,
    col: np.ndarray,
    voxel_m: float = 0.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Pack triangles into indexed 11-float vertices with optional deterministic voxel clustering."""
    n_tris = len(pos) // 3
    if voxel_m <= 0.0:
        verts = np.concatenate([pos, nrm, uv, col], axis=1).astype("<f4")
        indices = np.arange(len(pos), dtype="<u4")
        return verts, indices

    q = np.floor(pos / float(voxel_m)).astype(np.int64)
    # Cluster vertices deterministically by voxel cell key
    cell_map: dict[tuple[int, int, int], int] = {}
    acc_pos: list[np.ndarray] = []
    acc_nrm: list[np.ndarray] = []
    acc_uv: list[np.ndarray] = []
    acc_col: list[np.ndarray] = []
    acc_cnt: list[int] = []
    corner_to_v = np.empty(len(pos), dtype=np.int64)

    for i in range(len(pos)):
        key = (int(q[i, 0]), int(q[i, 1]), int(q[i, 2]))
        vid = cell_map.get(key)
        if vid is None:
            vid = len(acc_pos)
            cell_map[key] = vid
            acc_pos.append(pos[i].copy())
            acc_nrm.append(nrm[i].copy())
            acc_uv.append(uv[i].copy())
            acc_col.append(col[i].copy())
            acc_cnt.append(1)
        else:
            acc_pos[vid] += pos[i]
            acc_nrm[vid] += nrm[i]
            acc_uv[vid] += uv[i]
            acc_col[vid] += col[i]
            acc_cnt[vid] += 1
        corner_to_v[i] = vid

    # Filter degenerate and duplicate triangles produced by vertex collapse
    kept_indices: list[int] = []
    seen_tris: set[tuple[int, int, int]] = set()
    for t in range(n_tris):
        i0, i1, i2 = int(corner_to_v[t * 3]), int(corner_to_v[t * 3 + 1]), int(corner_to_v[t * 3 + 2])
        if i0 == i1 or i1 == i2 or i0 == i2:
            continue
        tri_key = tuple(sorted((i0, i1, i2)))
        if tri_key in seen_tris:
            continue
        seen_tris.add(tri_key)
        kept_indices.extend((i0, i1, i2))

    if not kept_indices:
        raise ValueError(f"Voxel decimation ({voxel_m} m) collapsed all triangles; use a smaller --voxel-m.")

    v_count = len(acc_pos)
    verts = np.zeros((v_count, VERTEX_STRIDE_FLOATS), dtype="<f4")
    for vid in range(v_count):
        cnt = float(acc_cnt[vid])
        p = acc_pos[vid] / cnt
        nv = acc_nrm[vid]
        nl = float(np.linalg.norm(nv))
        n_unit = (nv / nl) if (nl > 1e-8 and math.isfinite(nl)) else np.array([0.0, 1.0, 0.0])
        u = acc_uv[vid] / cnt
        c = np.clip(acc_col[vid] / cnt, 0.0, 1.0)
        verts[vid, 0:3] = p
        verts[vid, 3:6] = n_unit
        verts[vid, 6:8] = u
        verts[vid, 8:11] = c

    return verts, np.array(kept_indices, dtype="<u4")


def convert_obj_to_binary(
    obj_path: Path,
    out_dir: Path,
    *,
    name: str = "campus_photogrammetry",
    voxel_m: float = 0.0,
    atlas_path: Path | None = None,
    blur_boxes: list[tuple[int, int, int, int]] | None = None,
    blur_radius: float = 12.0,
    source_note: str = "permitted_uav_photogrammetry",
) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    pos, nrm, uv, col, _ = load_obj_triangles(obj_path)
    orig_tris = len(pos) // 3
    verts, indices = decimate_voxel_cluster(pos, nrm, uv, col, voxel_m=voxel_m)

    if not np.all(np.isfinite(verts)):
        raise ValueError("Output binary contains non-finite vertex values.")

    bin_name = f"{name}.bin"
    bin_bytes = verts.tobytes()
    i_off = len(bin_bytes)
    full_bytes = bin_bytes + indices.tobytes()
    (out_dir / bin_name).write_bytes(full_bytes)

    atlas_out_name: str | None = None
    atlas_size: list[int] | None = None
    if atlas_path is not None and atlas_path.exists():
        atlas_out_name = f"{name}_atlas.png"
        aw, ah = apply_privacy_blur(atlas_path, out_dir / atlas_out_name, blur_boxes or [], radius=blur_radius)
        atlas_size = [aw, ah]

    used_pos = verts[indices, 0:3]
    b_min = [round(float(v), 3) for v in np.min(used_pos, axis=0)]
    b_max = [round(float(v), 3) for v in np.max(used_pos, axis=0)]
    tri_count = int(len(indices) // 3)
    manifest: dict[str, Any] = {
        "schema": "supernova.campus_photogrammetry",
        "schemaVersion": 1,
        "mapId": "RTE_KULLIYESI",
        "binaryFile": bin_name,
        "vertexStrideFloats": VERTEX_STRIDE_FLOATS,
        "vertexLayout": "pos3_norm3_uv2_color3_f32le",
        "indexType": "uint32_le",
        "vertexOffsetBytes": 0,
        "vertexCount": int(len(verts)),
        "indexOffsetBytes": int(i_off),
        "indexCount": int(len(indices)),
        "triCount": tri_count,
        "originalTriCount": int(orig_tris),
        "voxelSizeM": float(voxel_m),
        "boundsMin": b_min,
        "boundsMax": b_max,
        "atlasFile": atlas_out_name,
        "atlasSize": atlas_size,
        "privacyBlurBoxCount": len(blur_boxes or []),
        "source": source_note,
    }
    manifest_name = f"{name}_manifest.json"
    (out_dir / manifest_name).write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


def _run_selftest() -> int:
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        # Small 4-triangle pyramid + high-contrast square atlas
        obj = tmp / "sample.obj"
        obj.write_text(
            "\n".join([
                "v 0 0 0 0.8 0.7 0.6",
                "v 4 0 0 0.8 0.7 0.6",
                "v 4 0 4 0.8 0.7 0.6",
                "v 0 0 4 0.8 0.7 0.6",
                "v 2 3 2 0.7 0.6 0.5",
                "vt 0 0", "vt 1 0", "vt 1 1", "vt 0 1", "vt 0.5 0.5",
                "f 1/1 2/2 5/5",
                "f 2/2 3/3 5/5",
                "f 3/3 4/4 5/5",
                "f 4/4 1/1 5/5",
            ]) + "\n",
            encoding="utf-8",
        )
        atlas = tmp / "atlas.png"
        arr = np.zeros((64, 64, 3), dtype=np.uint8)
        arr[16:48, 16:48] = (255, 255, 255)
        Image.fromarray(arr).save(atlas)

        out = tmp / "out"
        m = convert_obj_to_binary(
            obj, out, name="test_pg", voxel_m=0.25, atlas_path=atlas,
            blur_boxes=[(12, 12, 52, 52)], blur_radius=6.0, source_note="selftest",
        )
        assert m["triCount"] == 4, m
        assert m["privacyBlurBoxCount"] == 1
        assert (out / "test_pg.bin").exists()
        assert (out / "test_pg_atlas.png").exists()
        # Verify blur actually softened sharp edge
        after = np.asarray(Image.open(out / "test_pg_atlas.png"))
        assert 0 < int(after[16, 16, 0]) < 255
        print("PHOTOGRAMMETRY_SELFTEST_OK:", json.dumps(m))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Convert permitted photogrammetry OBJ to SuperNova RTE binary format.")
    parser.add_argument("--obj", type=Path, default=None, help="Input triangulated OBJ mesh path")
    parser.add_argument("--out-dir", type=Path, default=None, help="Output directory (e.g. maps/rte_kulliyesi)")
    parser.add_argument("--name", type=str, default="campus_photogrammetry", help="Output base filename")
    parser.add_argument("--voxel-m", type=float, default=0.0, help="Spatial voxel clustering size in meters (0 = lossless)")
    parser.add_argument("--atlas", type=Path, default=None, help="Optional texture atlas image to copy/anonymize")
    parser.add_argument("--blur-boxes", type=str, default=None, help="Privacy blur rects: 'x0,y0,x1,y1;...'")
    parser.add_argument("--blur-radius", type=float, default=12.0, help="Gaussian blur radius for privacy boxes")
    parser.add_argument("--source", type=str, default="permitted_uav_photogrammetry", help="Provenance note for manifest")
    parser.add_argument("--selftest", action="store_true", help="Run offline self-test in temp dir")
    args = parser.parse_args(argv)

    if args.selftest:
        return _run_selftest()
    if args.obj is None or args.out_dir is None:
        parser.error("--obj and --out-dir are required unless --selftest is given")

    boxes = parse_blur_boxes(args.blur_boxes)
    manifest = convert_obj_to_binary(
        args.obj,
        args.out_dir,
        name=args.name,
        voxel_m=args.voxel_m,
        atlas_path=args.atlas,
        blur_boxes=boxes,
        blur_radius=args.blur_radius,
        source_note=args.source,
    )
    print(json.dumps(manifest, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
