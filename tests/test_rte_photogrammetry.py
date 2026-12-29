"""Tests for F3 RTE Kulliyesi photogrammetry OBJ -> 11-float binary importer & privacy blur."""

from __future__ import annotations

import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT_DIR / "scripts"
for p in (str(ROOT_DIR), str(SCRIPTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import import_rte_photogrammetry as ipg  # noqa: E402


class TestRtePhotogrammetryF3(unittest.TestCase):
    def test_obj_to_binary_roundtrip_and_decimation(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            obj = tmp / "mesh.obj"
            # Two adjacent quads (4 triangles) with duplicate vertices close enough to cluster at 0.5m
            obj.write_text(
                "\n".join([
                    "v 0.0 0.0 0.0 0.5 0.6 0.7",
                    "v 2.0 0.0 0.0 0.5 0.6 0.7",
                    "v 2.0 3.0 0.0 0.5 0.6 0.7",
                    "v 0.0 3.0 0.0 0.5 0.6 0.7",
                    "v 0.1 0.0 0.1 0.5 0.6 0.7",
                    "v 2.05 0.0 0.05 0.5 0.6 0.7",
                    "v 2.05 3.0 0.05 0.5 0.6 0.7",
                    "vt 0 0", "vt 1 0", "vt 1 1", "vt 0 1",
                    "f 1/1 2/2 3/3 4/4",
                    "f 5/1 6/2 7/3",
                ]) + "\n",
                encoding="utf-8",
            )
            out = tmp / "out"
            m = ipg.convert_obj_to_binary(obj, out, name="bldg_pg", voxel_m=0.5, source_note="unit_test")
            self.assertEqual(m["vertexStrideFloats"], 11)
            self.assertEqual(m["vertexLayout"], "pos3_norm3_uv2_color3_f32le")
            self.assertEqual(m["indexType"], "uint32_le")
            self.assertEqual(m["originalTriCount"], 3)
            # The sliver triangle 5-6-7 collapses into 1-2-3 vertices -> 2 clean triangles left
            self.assertEqual(m["triCount"], 2)
            raw = (out / "bldg_pg.bin").read_bytes()
            expected_len = m["vertexCount"] * 11 * 4 + m["indexCount"] * 4
            self.assertEqual(len(raw), expected_len)
            verts = np.frombuffer(raw[:m["indexOffsetBytes"]], dtype="<f4").reshape((m["vertexCount"], 11))
            self.assertTrue(np.all(np.isfinite(verts)))
            norms = verts[:, 3:6]
            nlen = np.linalg.norm(norms, axis=1)
            self.assertTrue(np.allclose(nlen, 1.0, atol=1e-4))
            idxs = np.frombuffer(raw[m["indexOffsetBytes"]:], dtype="<u4")
            self.assertTrue(np.all(idxs < m["vertexCount"]))

    def test_privacy_blur_modifies_target_region_only(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            atlas = tmp / "raw_atlas.png"
            arr = np.zeros((100, 100, 3), dtype=np.uint8)
            arr[20:40, 20:40] = (255, 0, 0)  # face/plate mock inside blur box
            arr[75:85, 75:85] = (0, 255, 0)  # unrelated corner outside blur box
            Image.fromarray(arr).save(atlas)
            out_atlas = tmp / "clean_atlas.png"
            ipg.apply_privacy_blur(atlas, out_atlas, [(15, 15, 45, 45)], radius=5.0)
            after = np.asarray(Image.open(out_atlas))
            # Edge of red square blurred
            self.assertGreater(int(after[19, 30, 0]), 0)
            self.assertLess(int(after[20, 30, 0]), 255)
            # Distant green region untouched
            self.assertEqual(tuple(int(v) for v in after[80, 80]), (0, 255, 0))

    def test_gitignore_blocks_raw_photos(self) -> None:
        gi = (ROOT_DIR / ".gitignore").read_text(encoding="utf-8")
        self.assertIn("maps/*/raw_photos/", gi)
        self.assertIn("maps/*/photogrammetry_raw/", gi)


if __name__ == "__main__":
    unittest.main()
