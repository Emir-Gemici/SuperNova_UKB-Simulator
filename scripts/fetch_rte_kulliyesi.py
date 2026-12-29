#!/usr/bin/env python3
"""Fetch & normalize real-world GIS/DEM data for Marmara University RTE Campus.

Outputs offline cache files under ``maps/rte_kulliyesi/`` (configurable):
  - raw/nominatim.json               (raw Nominatim resolution)
  - raw/campus_overpass.json         (raw Overpass OSM JSON)
  - raw/terrarium/{z}/{x}/{y}.png    (raw AWS Terrain Tiles Terrarium PNG cache)
  - meta.json                        (origin, bbox, elevation bounds, chunk metadata, counts)
  - heightmap.raw                    (contiguous float32 LE grid, meters relative to originElevM)
  - heightmap_16bit.png              (16-bit grayscale heightmap mapped to [minRelYM, maxRelYM])
  - campus_osm.json                  (local right-handed Y-up ENU geometry: +X=East, +Y=Up, +Z=South)
  - splatmap.png                     (RGB mask: R=green/park/wood/pitch, G=road/parking/square, B=water)

Supports:
  - Online fetch (default):  python scripts/fetch_rte_kulliyesi.py
  - Offline normalize:       python scripts/fetch_rte_kulliyesi.py --from-local
  - Custom DEM/OSM files:    python scripts/fetch_rte_kulliyesi.py --from-local --osm-file ... --dem-file ...
  - Self-test (temp dir):    python scripts/fetch_rte_kulliyesi.py --selftest

Zero fabricated/guessed coordinates: ``overrideBbox`` and ``overrideOrigin`` are null by default
and resolved strictly from Nominatim or user-supplied local data.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import io
import json
import math
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw

# WGS84 ellipsoid constants (float64 geodesy)
WGS84_A = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = 2.0 * WGS84_F - WGS84_F * WGS84_F

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_CONFIG_PATH = SCRIPT_DIR / "rte_kulliyesi_config.json"


# ---------------------------------------------------------------------------
# WGS84 <-> ECEF <-> Local Right-Handed Y-Up ENU (+X=East, +Y=Up, +Z=South)
# ---------------------------------------------------------------------------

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
    """Convert WGS84 (lat, lon, elev) -> local right-handed Y-up (+X=East, +Y=Up, +Z=South)."""
    ox, oy, oz = geodetic_to_ecef(origin_lat_deg, origin_lon_deg, origin_elev_m)
    px, py, pz = geodetic_to_ecef(lat_deg, lon_deg, elev_m)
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


def local_yup_to_wgs84(
    x_east_m: float,
    z_south_m: float,
    origin_lat_deg: float,
    origin_lon_deg: float,
    y_up_m: float = 0.0,
    origin_elev_m: float = 0.0,
) -> tuple[float, float, float]:
    """Inverse local right-handed Y-up (+X=East, +Y=Up, +Z=South) -> WGS84 (lat, lon, elev)."""
    east = x_east_m
    north = -z_south_m
    up = y_up_m

    lat0 = math.radians(origin_lat_deg)
    lon0 = math.radians(origin_lon_deg)
    sin_lat0 = math.sin(lat0)
    cos_lat0 = math.cos(lat0)
    sin_lon0 = math.sin(lon0)
    cos_lon0 = math.cos(lon0)

    dx = -sin_lon0 * east - sin_lat0 * cos_lon0 * north + cos_lat0 * cos_lon0 * up
    dy = cos_lon0 * east - sin_lat0 * sin_lon0 * north + cos_lat0 * sin_lon0 * up
    dz = cos_lat0 * north + sin_lat0 * up

    ox, oy, oz = geodetic_to_ecef(origin_lat_deg, origin_lon_deg, origin_elev_m)
    px, py, pz = ox + dx, oy + dy, oz + dz

    # Bowring's iterative ECEF -> geodetic conversion (sub-micrometer accuracy)
    p = math.hypot(px, py)
    lon = math.atan2(py, px)
    lat = math.atan2(pz, p * (1.0 - WGS84_E2))
    for _ in range(6):
        sin_lat = math.sin(lat)
        n = WGS84_A / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
        h = p / max(math.cos(lat), 1e-12) - n
        lat_next = math.atan2(pz, p * (1.0 - WGS84_E2 * (n / (n + h))))
        if abs(lat_next - lat) < 1e-14:
            lat = lat_next
            break
        lat = lat_next
    sin_lat = math.sin(lat)
    n = WGS84_A / math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    h = p / max(math.cos(lat), 1e-12) - n
    return math.degrees(lat), math.degrees(lon), h


def local_yup_grid_to_wgs84_np(
    xs: np.ndarray,
    zs: np.ndarray,
    origin_lat_deg: float,
    origin_lon_deg: float,
    origin_elev_m: float = 0.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized inverse local Y-up (x=East, z=South, y=0) -> WGS84 (lat, lon)."""
    east = xs
    north = -zs
    lat0 = math.radians(origin_lat_deg)
    lon0 = math.radians(origin_lon_deg)
    sin_lat0 = math.sin(lat0)
    cos_lat0 = math.cos(lat0)
    sin_lon0 = math.sin(lon0)
    cos_lon0 = math.cos(lon0)

    dx = -sin_lon0 * east - sin_lat0 * cos_lon0 * north
    dy = cos_lon0 * east - sin_lat0 * sin_lon0 * north
    dz = cos_lat0 * north

    ox, oy, oz = geodetic_to_ecef(origin_lat_deg, origin_lon_deg, origin_elev_m)
    px = ox + dx
    py = oy + dy
    pz = oz + dz

    p = np.hypot(px, py)
    lon = np.arctan2(py, px)
    lat = np.arctan2(pz, p * (1.0 - WGS84_E2))
    for _ in range(5):
        sin_lat = np.sin(lat)
        n = WGS84_A / np.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
        h = p / np.maximum(np.cos(lat), 1e-12) - n
        lat = np.arctan2(pz, p * (1.0 - WGS84_E2 * (n / (n + h))))
    return np.degrees(lat), np.degrees(lon)


def pad_bbox_meters(
    bbox: dict[str, float],
    pad_north_m: float,
    pad_south_m: float,
    pad_east_m: float,
    pad_west_m: float,
) -> dict[str, float]:
    mid_lat = math.radians(0.5 * (bbox["south"] + bbox["north"]))
    sin_lat = math.sin(mid_lat)
    cos_lat = max(math.cos(mid_lat), 1e-6)
    denom = math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
    r_meridional = WGS84_A * (1.0 - WGS84_E2) / (denom ** 3)
    r_prime_vert = WGS84_A / denom
    m_per_deg_lat = r_meridional * (math.pi / 180.0)
    m_per_deg_lon = r_prime_vert * cos_lat * (math.pi / 180.0)
    return {
        "south": bbox["south"] - pad_south_m / m_per_deg_lat,
        "north": bbox["north"] + pad_north_m / m_per_deg_lat,
        "west": bbox["west"] - pad_west_m / m_per_deg_lon,
        "east": bbox["east"] + pad_east_m / m_per_deg_lon,
    }


# ---------------------------------------------------------------------------
# Web Mercator & Terrarium Tile Math
# ---------------------------------------------------------------------------

def latlon_to_tile_xy(lat_deg: float, lon_deg: float, zoom: int) -> tuple[float, float]:
    n = float(1 << zoom)
    lat_rad = math.radians(max(min(lat_deg, 85.05112878), -85.05112878))
    tx = (lon_deg + 180.0) / 360.0 * n
    ty = (1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) * 0.5 * n
    return tx, ty


def decode_terrarium_rgb(rgb: np.ndarray) -> np.ndarray:
    """Decode Terrarium RGB uint8 array (..., 3) into elevation meters float64."""
    arr = rgb.astype(np.float64)
    return (arr[..., 0] * 256.0 + arr[..., 1] + arr[..., 2] / 256.0) - 32768.0


def encode_terrarium_rgb(elev_m: np.ndarray) -> np.ndarray:
    """Encode elevation meters into Terrarium RGB uint8 array (used by --selftest)."""
    shifted = np.clip(elev_m.astype(np.float64) + 32768.0, 0.0, 65535.996)
    r = np.floor(shifted / 256.0)
    g = np.floor(shifted - r * 256.0)
    b = np.round((shifted - r * 256.0 - g) * 256.0)
    carry_g = (b >= 256.0).astype(np.float64)
    b -= carry_g * 256.0
    g += carry_g
    carry_r = (g >= 256.0).astype(np.float64)
    g -= carry_r * 256.0
    r = np.clip(r + carry_r, 0.0, 255.0)
    return np.stack([r, g, b], axis=-1).astype(np.uint8)


def sample_height_bilinear(grid: np.ndarray, u: float, v: float) -> float:
    """Bilinear sample on 2D array grid[row, col], u in [0, W-1], v in [0, H-1]."""
    h, w = grid.shape
    uc = min(max(float(u), 0.0), float(w - 1))
    vc = min(max(float(v), 0.0), float(h - 1))
    x0 = int(math.floor(uc))
    y0 = int(math.floor(vc))
    x1 = min(x0 + 1, w - 1)
    y1 = min(y0 + 1, h - 1)
    fx = uc - x0
    fy = vc - y0
    q00 = float(grid[y0, x0])
    q10 = float(grid[y0, x1])
    q01 = float(grid[y1, x0])
    q11 = float(grid[y1, x1])
    return (q00 * (1.0 - fx) + q10 * fx) * (1.0 - fy) + (q01 * (1.0 - fx) + q11 * fx) * fy


# ---------------------------------------------------------------------------
# HTTP Fetch Helpers (Nominatim, Overpass, Terrarium, Open-Elevation)
# ---------------------------------------------------------------------------

def http_get_bytes(url: str, user_agent: str, timeout_s: int) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": user_agent})
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        return resp.read()


def http_post_bytes(url: str, data: bytes, content_type: str, user_agent: str, timeout_s: int) -> bytes:
    req = urllib.request.Request(
        url,
        data=data,
        headers={"User-Agent": user_agent, "Content-Type": content_type},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        return resp.read()


def resolve_bbox_nominatim(cfg: dict[str, Any]) -> tuple[dict[str, float], dict[str, float], dict[str, Any]]:
    queries = [cfg["nominatimQuery"]] + list(cfg.get("nominatimFallbackQueries", []))
    base_url = cfg.get("nominatimUrl", "https://nominatim.openstreetmap.org/search")
    ua = cfg["userAgent"]
    timeout_s = int(cfg.get("requestTimeoutSec", 30))

    last_err: Exception | None = None
    for idx, q in enumerate(queries):
        if idx > 0:
            time.sleep(1.1)  # Nominatim usage policy: max 1 req/sec
        params = urllib.parse.urlencode({"q": q, "format": "jsonv2", "limit": "5", "addressdetails": "1"})
        url = f"{base_url}?{params}"
        try:
            raw = http_get_bytes(url, ua, timeout_s)
            results = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            last_err = exc
            print(f"[Nominatim] Sorgu başarısız ({q!r}): {exc}", file=sys.stderr)
            continue
        if not results:
            continue
        # Prefer polygon/area entries (relation/way) over bare point nodes
        best = sorted(
            results,
            key=lambda r: (
                0 if r.get("osm_type") in ("relation", "way") else 1,
                -float(r.get("importance", 0.0) or 0.0),
            ),
        )[0]
        bb = best["boundingbox"]  # [south, north, west, east]
        bbox = {
            "south": float(bb[0]),
            "north": float(bb[1]),
            "west": float(bb[2]),
            "east": float(bb[3]),
        }
        origin = {"lat": float(best["lat"]), "lon": float(best["lon"])}
        return bbox, origin, {"query": q, "chosen": best, "results": results}

    raise RuntimeError(f"Nominatim külliye sınırını çözümleyemedi. Son hata: {last_err}")


def build_overpass_query(bbox: dict[str, float], timeout_s: int) -> str:
    s, w, n, e = bbox["south"], bbox["west"], bbox["north"], bbox["east"]
    bb = f"({s:.7f},{w:.7f},{n:.7f},{e:.7f})"
    return f"""[out:json][timeout:{timeout_s}];
(
  way["building"]{bb};
  relation["building"]{bb};
  way["amenity"="university"]{bb};
  way["highway"]{bb};
  way["amenity"="parking"]{bb};
  relation["amenity"="parking"]{bb};
  way["place"="square"]{bb};
  relation["place"="square"]{bb};
  way["highway"="pedestrian"]["area"="yes"]{bb};
  relation["highway"="pedestrian"]["area"="yes"]{bb};
  way["leisure"="pitch"]{bb};
  relation["leisure"="pitch"]{bb};
  way["leisure"="garden"]{bb};
  relation["leisure"="garden"]{bb};
  way["landuse"="grass"]{bb};
  relation["landuse"="grass"]{bb};
  way["natural"="wood"]{bb};
  relation["natural"="wood"]{bb};
  way["leisure"="park"]{bb};
  relation["leisure"="park"]{bb};
  node["natural"="tree"]{bb};
  way["natural"="tree_row"]{bb};
  way["natural"="water"]{bb};
  relation["natural"="water"]{bb};
  node["name"]{bb};
  way["name"]{bb};
  relation["name"]{bb};
);
out body;
>;
out skel qt;
"""


def _validate_overpass_payload(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise RuntimeError("Overpass yanıtı geçerli bir JSON nesnesi değil.")
    remark = str(data.get("remark") or "")
    remark_lc = remark.lower()
    if any(tok in remark_lc for tok in ("error", "timed out", "timeout", "out of memory")):
        raise RuntimeError(f"Overpass hata yanıtı (remark): {remark}")
    elements = data.get("elements")
    if not isinstance(elements, list) or not elements:
        suffix = f" ({remark})" if remark else ""
        raise RuntimeError(f"Overpass yanıtında boş veya eksik 'elements' alanı{suffix}.")
    return data


def fetch_overpass(cfg: dict[str, Any], bbox: dict[str, float]) -> dict[str, Any]:
    timeout_s = int(cfg.get("overpassTimeoutSec", 90))
    req_timeout = max(timeout_s + 15, int(cfg.get("requestTimeoutSec", 30)))
    query = build_overpass_query(bbox, timeout_s)
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")
    ua = cfg["userAgent"]
    last_err: Exception | None = None
    for endpoint in cfg.get("overpassEndpoints", []):
        try:
            print(f"[Overpass] İndiriliyor: {endpoint}")
            raw = http_post_bytes(
                endpoint,
                payload,
                "application/x-www-form-urlencoded; charset=UTF-8",
                ua,
                req_timeout,
            )
            data = json.loads(raw.decode("utf-8"))
            return _validate_overpass_payload(data)
        except Exception as exc:
            last_err = exc
            print(f"[Overpass] Uç nokta başarısız ({endpoint}): {exc}", file=sys.stderr)
    raise RuntimeError(f"Hiçbir Overpass uç noktası yanıt vermedi. Son hata: {last_err}")


def resolve_campus_ways_overpass(
    cfg: dict[str, Any],
    way_ids: list[int],
) -> tuple[dict[str, float], dict[str, float], dict[str, Any]]:
    """Resolve union bbox and primary campus boundary from explicit OSM way IDs."""
    ids_clause = ";\n  ".join(f"way({int(wid)})" for wid in way_ids)
    timeout_s = int(cfg.get("requestTimeoutSec", 30))
    query = f"[out:json][timeout:{timeout_s}];\n(\n  {ids_clause};\n);\nout body geom;\n"
    payload = urllib.parse.urlencode({"data": query}).encode("utf-8")
    ua = cfg["userAgent"]
    last_err: Exception | None = None
    data: dict[str, Any] | None = None
    for endpoint in cfg.get("overpassEndpoints", []):
        try:
            print(f"[Overpass Boundary] İndiriliyor: {endpoint}")
            raw = http_post_bytes(
                endpoint,
                payload,
                "application/x-www-form-urlencoded; charset=UTF-8",
                ua,
                timeout_s + 15,
            )
            data = _validate_overpass_payload(json.loads(raw.decode("utf-8")))
            break
        except Exception as exc:
            last_err = exc
            print(f"[Overpass Boundary] Uç nokta başarısız ({endpoint}): {exc}", file=sys.stderr)
    if data is None:
        raise RuntimeError(f"Kampüs sınır way'leri çözümlenemedi. Son hata: {last_err}")

    lats: list[float] = []
    lons: list[float] = []
    primary_lats: list[float] = []
    primary_lons: list[float] = []
    primary_id = int(way_ids[0])
    found_ids: list[int] = []
    for el in data.get("elements", []):
        if el.get("type") != "way":
            continue
        wid = int(el["id"])
        geom = el.get("geometry") or []
        if not geom:
            continue
        found_ids.append(wid)
        wlats = [float(p["lat"]) for p in geom]
        wlons = [float(p["lon"]) for p in geom]
        lats.extend(wlats)
        lons.extend(wlons)
        if wid == primary_id:
            primary_lats = wlats
            primary_lons = wlons
    if not lats or not lons:
        raise RuntimeError("Overpass sınır yanıtında geometri bulunamadı.")
    bbox = {"south": min(lats), "north": max(lats), "west": min(lons), "east": max(lons)}
    if primary_lats and primary_lons:
        origin = {
            "lat": 0.5 * (min(primary_lats) + max(primary_lats)),
            "lon": 0.5 * (min(primary_lons) + max(primary_lons)),
        }
    else:
        origin = {
            "lat": 0.5 * (bbox["south"] + bbox["north"]),
            "lon": 0.5 * (bbox["west"] + bbox["east"]),
        }
    payload_out = {
        "wayIdsRequested": [int(w) for w in way_ids],
        "wayIdsFound": found_ids,
        "bbox": bbox,
        "origin": origin,
        "elements": data.get("elements", []),
    }
    return bbox, origin, payload_out


def compute_academic_spine_origin(
    osm_data: dict[str, Any],
    primary_way_id: int,
    fallback_origin: dict[str, float],
) -> tuple[dict[str, float], str]:
    """Center local origin on the centroid of named academic buildings inside primary campus way."""
    nodes: dict[int, tuple[float, float]] = {}
    ways: dict[int, dict[str, Any]] = {}
    rels: list[dict[str, Any]] = []
    for el in osm_data.get("elements", []):
        t = el.get("type")
        if t == "node":
            nodes[int(el["id"])] = (float(el["lat"]), float(el["lon"]))
        elif t == "way":
            wid_int = int(el["id"])
            if wid_int not in ways or el.get("tags"):
                ways[wid_int] = el
        elif t == "relation":
            rels.append(el)

    primary_w = ways.get(primary_way_id)
    if not primary_w:
        return fallback_origin, "overpass_boundary_center"
    poly: list[tuple[float, float]] = []
    for nid in primary_w.get("nodes") or []:
        pt = nodes.get(int(nid))
        if pt is not None:
            poly.append((pt[1], pt[0]))  # (lon, lat)
    if len(poly) >= 2 and poly[0] == poly[-1]:
        poly.pop()
    if len(poly) < 3:
        return fallback_origin, "overpass_boundary_center"

    def pt_in_poly(lon: float, lat: float) -> bool:
        inside = False
        n = len(poly)
        j = n - 1
        for i in range(n):
            xi, yi = poly[i]
            xj, yj = poly[j]
            if (yi > lat) != (yj > lat):
                x_int = (xj - xi) * (lat - yi) / (yj - yi) + xi
                if lon < x_int:
                    inside = not inside
            j = i
        return inside

    academic_keys = (
        "m1", "m2", "m3", "m4", "m5",
        "t1", "t2", "t3", "t4",
        "aef", "iktisat", "işletme", "isletme", "siyasal", "yemekhane", "finansal", "teknoloji", "mühendislik", "muhendislik",
    )
    acad_lats: list[float] = []
    acad_lons: list[float] = []

    def check_building_name(name: str, b_pts: list[tuple[float, float]]) -> None:
        if not name or not b_pts:
            return
        nl = name.lower().strip()
        matched = nl in ("m1", "m2", "m3", "m4", "m5", "t1", "t2", "t3", "t4") or any(
            k in nl for k in ("aef", "iktisat", "işletme", "isletme", "siyasal", "yemekhane", "finansal", "teknoloji", "mühendislik", "muhendislik")
        )
        if not matched:
            return
        clat = sum(p[0] for p in b_pts) / len(b_pts)
        clon = sum(p[1] for p in b_pts) / len(b_pts)
        if pt_in_poly(clon, clat):
            acad_lats.append(clat)
            acad_lons.append(clon)

    for w in ways.values():
        t = w.get("tags") or {}
        if not t.get("building") or not t.get("name"):
            continue
        pts = [nodes[int(nid)] for nid in (w.get("nodes") or []) if int(nid) in nodes]
        check_building_name(str(t["name"]), pts)
    for rel in rels:
        t = rel.get("tags") or {}
        if not t.get("building") or not t.get("name"):
            continue
        pts: list[tuple[float, float]] = []
        for m in rel.get("members") or []:
            if m.get("type") == "way" and (m.get("role") or "outer") == "outer":
                mw = ways.get(int(m["ref"]))
                if mw:
                    pts.extend(nodes[int(nid)] for nid in (mw.get("nodes") or []) if int(nid) in nodes)
        check_building_name(str(t["name"]), pts)

    if len(acad_lats) >= 3:
        return {
            "lat": sum(acad_lats) / len(acad_lats),
            "lon": sum(acad_lons) / len(acad_lons),
        }, "academic_spine_centroid"
    return fallback_origin, "overpass_boundary_center"


def fetch_ortho_tiles(
    cfg: dict[str, Any],
    bbox: dict[str, float],
    tiles_dir: Path,
    zoom: int,
    skip_existing: bool = True,
    max_workers: int = 8,
) -> list[Path]:
    """Download open-licensed XYZ aerial tiles (EOX Sentinel-2 Cloudless 2024, CC BY 4.0) into tiles_dir."""
    ortho_cfg = cfg.get("ortho") or {}
    tmpl = ortho_cfg.get("urlTemplate")
    if not tmpl:
        raise RuntimeError("ortho.urlTemplate yapılandırması eksik.")
    ua = cfg["userAgent"]
    timeout_s = int(cfg.get("requestTimeoutSec", 30))
    x0, x1, y0, y1 = terrarium_tile_range(bbox, zoom)
    total = (x1 - x0 + 1) * (y1 - y0 + 1)
    paths: list[Path] = []
    todo: list[tuple[int, int, Path]] = []
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            out_path = tiles_dir / str(zoom) / str(tx) / f"{ty}.jpg"
            out_path.parent.mkdir(parents=True, exist_ok=True)
            if skip_existing and out_path.exists() and out_path.stat().st_size > 200:
                paths.append(out_path)
            else:
                todo.append((tx, ty, out_path))

    def _download_one(item: tuple[int, int, Path]) -> tuple[Path | None, int, int, Exception | None]:
        tx, ty, out_path = item
        url = tmpl.format(z=zoom, x=tx, y=ty)
        last_exc: Exception | None = None
        for attempt in range(3):
            try:
                raw = http_get_bytes(url, ua, timeout_s)
                Image.open(io.BytesIO(raw)).convert("RGB")
                out_path.write_bytes(raw)
                return out_path, tx, ty, None
            except Exception as exc:
                last_exc = exc
                time.sleep(0.35 * (attempt + 1))
        return None, tx, ty, last_exc

    fetched = 0
    if todo:
        with ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(todo)))) as pool:
            futs = [pool.submit(_download_one, item) for item in todo]
            for fut in as_completed(futs):
                ok_path, tx, ty, err = fut.result()
                if ok_path is not None:
                    paths.append(ok_path)
                    fetched += 1
                elif err is not None:
                    print(f"[Ortho] Karo atlandı z={zoom} x={tx} y={ty}: {err}", file=sys.stderr)
    print(f"[Ortho] Hazır z={zoom}: {len(paths)}/{total} karo (yeni indirilen: {fetched})")
    return paths


def compute_ortho_core_bounds(
    osm_data: dict[str, Any],
    primary_way_id: int,
    origin_lat: float,
    origin_lon: float,
    xmin: float,
    xmax: float,
    zmin: float,
    zmax: float,
    padding_m: float = 90.0,
) -> tuple[dict[str, float], float, float, float, float]:
    """Compute tight inner academic-spine ENU bounds & WGS84 bbox for ultra-sharp z=18 orthoCore."""
    nodes: dict[int, tuple[float, float]] = {}
    ways: dict[int, dict[str, Any]] = {}
    rels: list[dict[str, Any]] = []
    primary_w: dict[str, Any] | None = None
    for el in osm_data.get("elements", []):
        t = el.get("type")
        if t == "node":
            nodes[int(el["id"])] = (float(el["lat"]), float(el["lon"]))
        elif t == "way":
            wid_int = int(el["id"])
            if wid_int not in ways or el.get("tags"):
                ways[wid_int] = el
            if int(el["id"]) == primary_way_id:
                primary_w = el
        elif t == "relation":
            rels.append(el)

    bnd_poly: list[tuple[float, float]] = []
    if primary_w is not None:
        for nid in primary_w.get("nodes") or []:
            pt = nodes.get(int(nid))
            if pt is not None:
                px, _, pz = wgs84_to_local_yup(pt[0], pt[1], origin_lat, origin_lon)
                bnd_poly.append((px, pz))
    if len(bnd_poly) >= 2 and bnd_poly[0] == bnd_poly[-1]:
        bnd_poly.pop()

    def _in_bnd(x: float, z: float) -> bool:
        if len(bnd_poly) < 3:
            return True
        inside = False
        n = len(bnd_poly)
        j = n - 1
        for i in range(n):
            xi, zi = bnd_poly[i]
            xj, zj = bnd_poly[j]
            if (zi > z) != (zj > z):
                x_int = (xj - xi) * (z - zi) / (zj - zi) + xi
                if x < x_int:
                    inside = not inside
            j = i
        return inside

    acad_xs: list[float] = []
    acad_zs: list[float] = []
    acad_count = 0
    acad_keys = (
        "aef", "iktisat", "işletme", "isletme", "siyasal", "yemekhane",
        "finansal", "teknoloji", "mühendislik", "muhendislik", "mescit", "cami",
    )

    def _collect_building(name: str, b_pts: list[tuple[float, float]]) -> None:
        nonlocal acad_count
        if not name or not b_pts:
            return
        nl = name.lower().strip()
        matched = nl in ("m1", "m2", "m3", "m4", "m5", "t1", "t2", "t3", "t4") or any(k in nl for k in acad_keys)
        if not matched:
            return
        xz = [wgs84_to_local_yup(p[0], p[1], origin_lat, origin_lon) for p in b_pts]
        cx = sum(v[0] for v in xz) / len(xz)
        cz = sum(v[2] for v in xz) / len(xz)
        if _in_bnd(cx, cz):
            acad_xs.extend(v[0] for v in xz)
            acad_zs.extend(v[2] for v in xz)
            acad_count += 1

    for w in ways.values():
        t = w.get("tags") or {}
        if not t.get("building") or not t.get("name"):
            continue
        pts = [nodes[int(nid)] for nid in (w.get("nodes") or []) if int(nid) in nodes]
        _collect_building(str(t["name"]), pts)
    for rel in rels:
        t = rel.get("tags") or {}
        if not t.get("building") or not t.get("name"):
            continue
        pts: list[tuple[float, float]] = []
        for m in rel.get("members") or []:
            if m.get("type") == "way" and (m.get("role") or "outer") == "outer":
                mw = ways.get(int(m["ref"]))
                if mw:
                    pts.extend(nodes[int(nid)] for nid in (mw.get("nodes") or []) if int(nid) in nodes)
        _collect_building(str(t["name"]), pts)

    eff_pad = max(padding_m, 140.0)
    if acad_count >= 3:
        # Include origin (0,0) and takeoff pad vicinity [-120..+120, -220..+120]
        acad_xs.extend([-120.0, 0.0, 120.0])
        acad_zs.extend([-220.0, 0.0, 120.0])
        cx_min = max(xmin, min(acad_xs) - eff_pad)
        cx_max = min(xmax, max(acad_xs) + eff_pad)
        cz_min = max(zmin, min(acad_zs) - eff_pad)
        cz_max = min(zmax, max(acad_zs) + eff_pad)
    elif len(bnd_poly) >= 3:
        bxs = [p[0] for p in bnd_poly]
        bzs = [p[1] for p in bnd_poly]
        cx_min = max(xmin, min(bxs) - padding_m)
        cx_max = min(xmax, max(bxs) + padding_m)
        cz_min = max(zmin, min(bzs) - padding_m)
        cz_max = min(zmax, max(bzs) + padding_m)
    else:
        cx_min = max(xmin, -520.0)
        cx_max = min(xmax, 520.0)
        cz_min = max(zmin, -680.0)
        cz_max = min(zmax, 620.0)

    lats: list[float] = []
    lons: list[float] = []
    for cx in (cx_min, cx_max):
        for cz in (cz_min, cz_max):
            lat, lon, _ = local_yup_to_wgs84(cx, cz, origin_lat, origin_lon)
            lats.append(lat)
            lons.append(lon)
    core_bbox = {
        "south": min(lats),
        "north": max(lats),
        "west": min(lons),
        "east": max(lons),
    }
    return core_bbox, cx_min, cx_max, cz_min, cz_max


def mosaic_ortho_tiles(bbox: dict[str, float], tiles_dir: Path, zoom: int) -> tuple[np.ndarray, int, int] | None:
    x0, x1, y0, y1 = terrarium_tile_range(bbox, zoom)
    tile_px = 256
    cols = x1 - x0 + 1
    rows = y1 - y0 + 1
    mosaic = np.zeros((rows * tile_px, cols * tile_px, 3), dtype=np.uint8)
    ok = 0
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            p = tiles_dir / str(zoom) / str(tx) / f"{ty}.jpg"
            if not p.exists():
                p = tiles_dir / str(zoom) / str(tx) / f"{ty}.png"
            if not p.exists():
                continue
            rgb = np.array(Image.open(p).convert("RGB"))
            if rgb.shape[:2] != (tile_px, tile_px):
                continue
            ry = (ty - y0) * tile_px
            rx = (tx - x0) * tile_px
            mosaic[ry : ry + tile_px, rx : rx + tile_px] = rgb
            ok += 1
    if ok == 0 or ok < (cols * rows) // 2:
        return None
    return mosaic, x0, y0


def build_ground_ortho(
    mosaic_rgb: np.ndarray,
    tile_x0: int,
    tile_y0: int,
    zoom: int,
    origin_lat: float,
    origin_lon: float,
    x_min: float,
    x_max: float,
    z_min: float,
    z_max: float,
    out_path: Path,
    max_output_size: int = 4096,
    jpeg_quality: int = 88,
) -> tuple[int, int]:
    """Reproject Web Mercator satellite mosaic onto exact ENU (xMin..xMax, zMin..zMax) bounds."""
    size_x = max(x_max - x_min, 1.0)
    size_z = max(z_max - z_min, 1.0)
    if size_x >= size_z:
        out_w = int(max_output_size)
        out_h = max(64, int(round(max_output_size * size_z / size_x)))
    else:
        out_h = int(max_output_size)
        out_w = max(64, int(round(max_output_size * size_x / size_z)))

    mh, mw, _ = mosaic_rgb.shape
    xs_row = np.linspace(x_min, x_max, out_w, dtype=np.float64)
    zs_all = np.linspace(z_min, z_max, out_h, dtype=np.float64)
    out = np.zeros((out_h, out_w, 3), dtype=np.uint8)
    n_zoom = float(1 << zoom)
    chunk_rows = 256
    for r0 in range(0, out_h, chunk_rows):
        r1 = min(r0 + chunk_rows, out_h)
        zg, xg = np.meshgrid(zs_all[r0:r1], xs_row, indexing="ij")
        lats, lons = local_yup_grid_to_wgs84_np(xg, zg, origin_lat, origin_lon)
        lats_c = np.clip(lats, -85.05112878, 85.05112878)
        lat_rad = np.radians(lats_c)
        tx = (lons + 180.0) / 360.0 * n_zoom
        ty = (1.0 - np.log(np.tan(lat_rad) + 1.0 / np.cos(lat_rad)) / math.pi) * 0.5 * n_zoom
        u = np.clip((tx - tile_x0) * 256.0 - 0.5, 0.0, float(mw - 1))
        v = np.clip((ty - tile_y0) * 256.0 - 0.5, 0.0, float(mh - 1))
        ix0 = np.floor(u).astype(np.int32)
        iy0 = np.floor(v).astype(np.int32)
        ix1 = np.minimum(ix0 + 1, mw - 1)
        iy1 = np.minimum(iy0 + 1, mh - 1)
        fx = (u - ix0)[..., None]
        fy = (v - iy0)[..., None]
        q00 = mosaic_rgb[iy0, ix0].astype(np.float32)
        q10 = mosaic_rgb[iy0, ix1].astype(np.float32)
        q01 = mosaic_rgb[iy1, ix0].astype(np.float32)
        q11 = mosaic_rgb[iy1, ix1].astype(np.float32)
        interp = (q00 * (1.0 - fx) + q10 * fx) * (1.0 - fy) + (q01 * (1.0 - fx) + q11 * fx) * fy
        out[r0:r1] = np.clip(np.round(interp), 0, 255).astype(np.uint8)

    Image.fromarray(out, mode="RGB").save(out_path, format="JPEG", quality=int(jpeg_quality), optimize=True)
    return out_w, out_h


def terrarium_tile_range(bbox: dict[str, float], zoom: int) -> tuple[int, int, int, int]:
    tx0, ty0 = latlon_to_tile_xy(bbox["north"], bbox["west"], zoom)
    tx1, ty1 = latlon_to_tile_xy(bbox["south"], bbox["east"], zoom)
    return int(math.floor(tx0)), int(math.floor(tx1)), int(math.floor(ty0)), int(math.floor(ty1))


def fetch_terrarium_tiles(
    cfg: dict[str, Any],
    bbox: dict[str, float],
    tiles_dir: Path,
    zoom: int,
    skip_existing: bool = True,
) -> list[Path]:
    x0, x1, y0, y1 = terrarium_tile_range(bbox, zoom)
    tmpl = cfg["dem"]["terrariumUrlTemplate"]
    ua = cfg["userAgent"]
    timeout_s = int(cfg.get("requestTimeoutSec", 30))
    paths: list[Path] = []
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            out_path = tiles_dir / str(zoom) / str(tx) / f"{ty}.png"
            out_path.parent.mkdir(parents=True, exist_ok=True)
            if skip_existing and out_path.exists() and out_path.stat().st_size > 100:
                paths.append(out_path)
                continue
            url = tmpl.format(z=zoom, x=tx, y=ty)
            print(f"[Terrarium] İndiriliyor: z={zoom} x={tx} y={ty}")
            raw = http_get_bytes(url, ua, timeout_s)
            # Validate PNG before saving
            Image.open(io.BytesIO(raw)).convert("RGB")
            out_path.write_bytes(raw)
            paths.append(out_path)
    return paths


def fetch_open_elevation_grid(
    cfg: dict[str, Any],
    grid_lats: np.ndarray,
    grid_lons: np.ndarray,
) -> np.ndarray:
    url = cfg["dem"]["openElevationUrl"]
    ua = cfg["userAgent"]
    timeout_s = int(cfg.get("requestTimeoutSec", 30))
    h, w = grid_lats.shape
    flat_locs = [
        {"latitude": round(float(grid_lats[r, c]), 7), "longitude": round(float(grid_lons[r, c]), 7)}
        for r in range(h)
        for c in range(w)
    ]
    elevs: list[float] = []
    chunk = 250
    for i in range(0, len(flat_locs), chunk):
        body = json.dumps({"locations": flat_locs[i : i + chunk]}).encode("utf-8")
        raw = http_post_bytes(url, body, "application/json", ua, timeout_s)
        res = json.loads(raw.decode("utf-8")).get("results", [])
        if len(res) != len(flat_locs[i : i + chunk]):
            raise RuntimeError("Open-Elevation eksik sonuç döndürdü.")
        elevs.extend(float(item["elevation"]) for item in res)
    return np.array(elevs, dtype=np.float64).reshape((h, w))


def mosaic_terrarium_tiles(bbox: dict[str, float], tiles_dir: Path, zoom: int) -> tuple[np.ndarray, int, int]:
    x0, x1, y0, y1 = terrarium_tile_range(bbox, zoom)
    tile_px = 256
    cols = x1 - x0 + 1
    rows = y1 - y0 + 1
    mosaic = np.zeros((rows * tile_px, cols * tile_px), dtype=np.float64)
    missing: list[str] = []
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            p = tiles_dir / str(zoom) / str(tx) / f"{ty}.png"
            if not p.exists():
                missing.append(str(p))
                continue
            rgb = np.array(Image.open(p).convert("RGB"))
            if rgb.shape[:2] != (tile_px, tile_px):
                raise RuntimeError(f"Beklenmeyen Terrarium karo boyutu {rgb.shape}: {p}")
            ry = (ty - y0) * tile_px
            rx = (tx - x0) * tile_px
            mosaic[ry : ry + tile_px, rx : rx + tile_px] = decode_terrarium_rgb(rgb)
    if missing:
        raise FileNotFoundError(
            "Eksik Terrarium PNG karoları:\n  " + "\n  ".join(missing)
        )
    return mosaic, x0, y0


def sample_dem_to_enu_grid(
    bbox: dict[str, float],
    origin_lat: float,
    origin_lon: float,
    grid_step_m: float,
    dem_mosaic: np.ndarray | None = None,
    tile_x0: int = 0,
    tile_y0: int = 0,
    zoom: int = 14,
    dem_file: Path | None = None,
    open_elev_cfg: dict[str, Any] | None = None,
) -> tuple[np.ndarray, float, float, float, float]:
    """Sample DEM onto a uniform local (x=East, z=South) grid covering padded bbox.

    Returns (elev_grid_m[row, col], x_min, x_max, z_min, z_max).
    Row 0 corresponds to z_min (northmost edge); Row H-1 to z_max (southmost edge).
    Col 0 corresponds to x_min (westmost edge); Col W-1 to x_max (eastmost edge).
    """
    corners = [
        (bbox["north"], bbox["west"]),
        (bbox["north"], bbox["east"]),
        (bbox["south"], bbox["west"]),
        (bbox["south"], bbox["east"]),
    ]
    xs, zs = [], []
    for lat, lon in corners:
        x, _, z = wgs84_to_local_yup(lat, lon, origin_lat, origin_lon)
        xs.append(x)
        zs.append(z)
    x_min, x_max = min(xs), max(xs)
    z_min, z_max = min(zs), max(zs)

    w = max(2, int(math.ceil((x_max - x_min) / grid_step_m)) + 1)
    h = max(2, int(math.ceil((z_max - z_min) / grid_step_m)) + 1)
    x_max = x_min + (w - 1) * grid_step_m
    z_max = z_min + (h - 1) * grid_step_m

    grid = np.zeros((h, w), dtype=np.float64)
    if open_elev_cfg is not None:
        lats = np.zeros((h, w), dtype=np.float64)
        lons = np.zeros((h, w), dtype=np.float64)
        for r in range(h):
            z_m = z_min + r * grid_step_m
            for c in range(w):
                x_m = x_min + c * grid_step_m
                lat, lon, _ = local_yup_to_wgs84(x_m, z_m, origin_lat, origin_lon)
                lats[r, c] = lat
                lons[r, c] = lon
        grid = fetch_open_elevation_grid(open_elev_cfg, lats, lons)
        return grid, x_min, x_max, z_min, z_max

    if dem_file is not None:
        img = Image.open(dem_file)
        arr = np.array(img, dtype=np.float64)
        if arr.ndim == 3 and arr.shape[2] >= 3:
            # Terrarium RGB PNG mosaic passed directly
            src = decode_terrarium_rgb(arr[..., :3])
        else:
            src = arr
        sh, sw = src.shape
        for r in range(h):
            z_m = z_min + r * grid_step_m
            for c in range(w):
                x_m = x_min + c * grid_step_m
                lat, lon, _ = local_yup_to_wgs84(x_m, z_m, origin_lat, origin_lon)
                u = (lon - bbox["west"]) / max(bbox["east"] - bbox["west"], 1e-12) * (sw - 1)
                v = (bbox["north"] - lat) / max(bbox["north"] - bbox["south"], 1e-12) * (sh - 1)
                grid[r, c] = sample_height_bilinear(src, u, v)
        return grid, x_min, x_max, z_min, z_max

    if dem_mosaic is None:
        raise RuntimeError("DEM kaynağı belirtilmedi.")

    xs_row = x_min + np.arange(w, dtype=np.float64) * grid_step_m
    zs_col = z_min + np.arange(h, dtype=np.float64) * grid_step_m
    zg, xg = np.meshgrid(zs_col, xs_row, indexing="ij")
    lats, lons = local_yup_grid_to_wgs84_np(xg, zg, origin_lat, origin_lon)
    lats_c = np.clip(lats, -85.05112878, 85.05112878)
    lat_rad = np.radians(lats_c)
    n_zoom = float(1 << zoom)
    tx = (lons + 180.0) / 360.0 * n_zoom
    ty = (1.0 - np.log(np.tan(lat_rad) + 1.0 / np.cos(lat_rad)) / math.pi) * 0.5 * n_zoom
    mh, mw = dem_mosaic.shape
    u = np.clip((tx - tile_x0) * 256.0 - 0.5, 0.0, float(mw - 1))
    v = np.clip((ty - tile_y0) * 256.0 - 0.5, 0.0, float(mh - 1))
    ix0 = np.floor(u).astype(np.int32)
    iy0 = np.floor(v).astype(np.int32)
    ix1 = np.minimum(ix0 + 1, mw - 1)
    iy1 = np.minimum(iy0 + 1, mh - 1)
    fx = u - ix0
    fy = v - iy0
    q00 = dem_mosaic[iy0, ix0]
    q10 = dem_mosaic[iy0, ix1]
    q01 = dem_mosaic[iy1, ix0]
    q11 = dem_mosaic[iy1, ix1]
    grid = (q00 * (1.0 - fx) + q10 * fx) * (1.0 - fy) + (q01 * (1.0 - fx) + q11 * fx) * fy
    return grid, x_min, x_max, z_min, z_max


# ---------------------------------------------------------------------------
# OSM Geometry & Multipolygon Courtyard Assembly
# ---------------------------------------------------------------------------

def stitch_rings(segments: list[list[int]]) -> list[list[int]]:
    """Stitch unordered OSM way node-id sequences into closed polygon rings."""
    remaining = [list(seg) for seg in segments if len(seg) >= 2]
    rings: list[list[int]] = []
    while remaining:
        current = remaining.pop(0)
        if current[0] == current[-1]:
            if len(current) >= 4:
                rings.append(current[:-1])
            continue
        changed = True
        while changed and current[0] != current[-1]:
            changed = False
            head = current[0]
            tail = current[-1]
            for i, seg in enumerate(remaining):
                if seg[0] == tail:
                    current.extend(seg[1:])
                    remaining.pop(i)
                    changed = True
                    break
                if seg[-1] == tail:
                    current.extend(reversed(seg[:-1]))
                    remaining.pop(i)
                    changed = True
                    break
                if seg[-1] == head:
                    current = seg[:-1] + current
                    remaining.pop(i)
                    changed = True
                    break
                if seg[0] == head:
                    current = list(reversed(seg[1:])) + current
                    remaining.pop(i)
                    changed = True
                    break
        if len(current) >= 4 and current[0] == current[-1]:
            rings.append(current[:-1])
        elif len(current) >= 3:
            rings.append(current)
    return rings


def parse_height_m(tags: dict[str, Any]) -> tuple[float | None, str]:
    raw_h = tags.get("height")
    if isinstance(raw_h, str):
        m = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:m|meter|meters)?\s*$", raw_h, re.IGNORECASE)
        if m:
            return float(m.group(1)), "tag"
    elif isinstance(raw_h, (int, float)) and math.isfinite(float(raw_h)):
        return float(raw_h), "tag"
    raw_lvl = tags.get("building:levels")
    if raw_lvl is not None:
        m = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*$", str(raw_lvl))
        if m:
            return float(m.group(1)) * 3.8, "levels"
    return None, "unknown"


def parse_levels(tags: dict[str, Any]) -> float | None:
    raw_lvl = tags.get("building:levels")
    if raw_lvl is None:
        return None
    m = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*$", str(raw_lvl))
    return float(m.group(1)) if m else None


def normalize_osm(
    osm_data: dict[str, Any],
    origin_lat: float,
    origin_lon: float,
    campus_way_ids: list[int] | None = None,
) -> dict[str, Any]:
    elements = osm_data.get("elements", [])
    nodes: dict[int, tuple[float, float, dict[str, Any]]] = {}
    ways: dict[int, dict[str, Any]] = {}
    relations: list[dict[str, Any]] = []

    for el in elements:
        t = el.get("type")
        if t == "node":
            nodes[int(el["id"])] = (float(el["lat"]), float(el["lon"]), el.get("tags") or {})
        elif t == "way":
            wid_int = int(el["id"])
            if wid_int not in ways or el.get("tags"):
                ways[wid_int] = el
        elif t == "relation":
            relations.append(el)

    def node_to_xz(nid: int) -> list[float] | None:
        item = nodes.get(nid)
        if item is None:
            return None
        x, _, z = wgs84_to_local_yup(item[0], item[1], origin_lat, origin_lon)
        return [round(x, 3), round(z, 3)]

    def way_to_xz(way_el: dict[str, Any], closed: bool = False) -> list[list[float]]:
        pts = []
        nids = list(way_el.get("nodes") or [])
        if closed and len(nids) >= 2 and nids[0] == nids[-1]:
            nids = nids[:-1]
        for nid in nids:
            p = node_to_xz(int(nid))
            if p is not None:
                pts.append(p)
        return pts

    def ring_centroid(pts: list[list[float]]) -> tuple[float, float]:
        if not pts:
            return 0.0, 0.0
        sx = sum(p[0] for p in pts)
        sz = sum(p[1] for p in pts)
        n = float(len(pts))
        return round(sx / n, 3), round(sz / n, 3)

    buildings: list[dict[str, Any]] = []
    roads: list[dict[str, Any]] = []
    parking: list[dict[str, Any]] = []
    squares: list[dict[str, Any]] = []
    pitches: list[dict[str, Any]] = []
    gardens: list[dict[str, Any]] = []
    grass: list[dict[str, Any]] = []
    woods: list[dict[str, Any]] = []
    parks: list[dict[str, Any]] = []
    water: list[dict[str, Any]] = []
    trees: list[dict[str, Any]] = []
    tree_rows: list[dict[str, Any]] = []
    pois: list[dict[str, Any]] = []
    campus_boundary: list[list[float]] = []
    health_campus_boundary: list[list[float]] = []
    primary_wid = int(campus_way_ids[0]) if campus_way_ids else 179376032
    health_wid = int(campus_way_ids[1]) if (campus_way_ids and len(campus_way_ids) > 1) else 684465707
    if primary_wid in ways:
        pts_cb = way_to_xz(ways[primary_wid], closed=True)
        if len(pts_cb) >= 3:
            campus_boundary = pts_cb
    if health_wid in ways:
        pts_hb = way_to_xz(ways[health_wid], closed=True)
        if len(pts_hb) >= 3:
            health_campus_boundary = pts_hb

    def _building_meta(tags: dict[str, Any]) -> dict[str, Any]:
        raw_layer = tags.get("layer")
        layer_val: str | int | None = None
        if raw_layer is not None:
            s_layer = str(raw_layer).strip()
            try:
                layer_val = int(s_layer)
            except ValueError:
                layer_val = s_layer
        return {
            "layer": layer_val,
            "amenity": tags.get("amenity"),
            "religion": tags.get("religion"),
            "roofShape": tags.get("roof:shape"),
            "roofColour": tags.get("roof:colour"),
            "buildingColour": tags.get("building:colour"),
        }

    rel_member_ways: set[int] = set()
    for rel in relations:
        tags = rel.get("tags") or {}
        is_mp = tags.get("type") == "multipolygon"
        if not is_mp and not any(
            k in tags for k in ("building", "amenity", "place", "leisure", "landuse", "natural", "highway")
        ):
            continue
        outer_segs: list[list[int]] = []
        inner_segs: list[list[int]] = []
        outer_way_ids: list[int] = []
        for m in rel.get("members") or []:
            if m.get("type") != "way":
                continue
            wid = int(m["ref"])
            w = ways.get(wid)
            if w is None or not w.get("nodes"):
                continue
            role = (m.get("role") or "outer").strip()
            if role == "inner":
                inner_segs.append([int(n) for n in w["nodes"]])
            else:
                outer_segs.append([int(n) for n in w["nodes"]])
                outer_way_ids.append(wid)
        outer_rings_ids = stitch_rings(outer_segs)
        inner_rings_ids = stitch_rings(inner_segs)
        outer_rings = [[p for nid in r if (p := node_to_xz(nid)) is not None] for r in outer_rings_ids]
        inner_rings = [[p for nid in r if (p := node_to_xz(nid)) is not None] for r in inner_rings_ids]
        outer_rings = [r for r in outer_rings if len(r) >= 3]
        inner_rings = [r for r in inner_rings if len(r) >= 3]
        if not outer_rings:
            continue

        rel_id = f"r{rel['id']}"
        name = tags.get("name")
        emitted = False
        btag = str(tags.get("building") or "").strip().lower()
        if btag and btag not in ("no", "none", "ruins"):
            hm, hsrc = parse_height_m(tags)
            lvls = parse_levels(tags)
            bmeta = _building_meta(tags)
            for idx, outer in enumerate(outer_rings):
                # Attach inner rings whose centroid falls inside this outer ring's bbox
                xs = [p[0] for p in outer]
                zs = [p[1] for p in outer]
                matched_inners = []
                for ir in inner_rings:
                    icx, icz = ring_centroid(ir)
                    if min(xs) <= icx <= max(xs) and min(zs) <= icz <= max(zs):
                        matched_inners.append(ir)
                buildings.append({
                    "id": rel_id if idx == 0 else f"{rel_id}_{idx}",
                    "name": name,
                    "buildingType": str(tags.get("building")),
                    "heightM": hm,
                    "heightSource": hsrc,
                    "levels": lvls,
                    **bmeta,
                    "outer": outer,
                    "inners": matched_inners,
                })
            emitted = True
        elif tags.get("amenity") == "parking":
            for outer in outer_rings:
                parking.append({"id": rel_id, "name": name, "outer": outer, "inners": inner_rings})
            emitted = True
        elif tags.get("place") == "square" or (tags.get("highway") == "pedestrian" and tags.get("area") == "yes"):
            for outer in outer_rings:
                squares.append({"id": rel_id, "name": name, "outer": outer, "inners": inner_rings})
            emitted = True
        elif tags.get("leisure") == "pitch":
            for outer in outer_rings:
                pitches.append({"id": rel_id, "name": name, "sport": tags.get("sport"), "outer": outer, "inners": inner_rings})
            emitted = True
        elif tags.get("leisure") == "garden":
            for outer in outer_rings:
                gardens.append({"id": rel_id, "name": name, "outer": outer, "inners": inner_rings})
            emitted = True
        elif tags.get("landuse") == "grass":
            for outer in outer_rings:
                grass.append({"id": rel_id, "name": name, "outer": outer, "inners": inner_rings})
            emitted = True
        elif tags.get("natural") == "wood":
            for outer in outer_rings:
                woods.append({"id": rel_id, "name": name, "outer": outer, "inners": inner_rings})
            emitted = True
        elif tags.get("leisure") == "park":
            for outer in outer_rings:
                parks.append({"id": rel_id, "name": name, "outer": outer, "inners": inner_rings})
            emitted = True
        elif tags.get("natural") == "water":
            for outer in outer_rings:
                water.append({"id": rel_id, "name": name, "outer": outer, "inners": inner_rings})
            emitted = True

        if emitted:
            rel_member_ways.update(outer_way_ids)

        if name:
            cx, cz = ring_centroid(outer_rings[0])
            pois.append({"id": rel_id, "name": name, "category": next((k for k in ("building", "amenity", "leisure", "place", "natural", "landuse") if k in tags), "relation"), "x": cx, "z": cz})

    for wid, w in ways.items():
        tags = w.get("tags") or {}
        if not tags:
            continue
        w_id = f"w{wid}"
        name = tags.get("name")
        is_closed = len(w.get("nodes") or []) >= 4 and w["nodes"][0] == w["nodes"][-1]

        if tags.get("highway"):
            if not (tags.get("highway") == "pedestrian" and is_closed and tags.get("area") == "yes"):
                pts = way_to_xz(w, closed=False)
                if len(pts) >= 2:
                    roads.append({
                        "id": w_id,
                        "name": name,
                        "highway": str(tags.get("highway")),
                        "widthTag": tags.get("width"),
                        "lanes": tags.get("lanes"),
                        "surface": tags.get("surface"),
                        "points": pts,
                    })
        if tags.get("natural") == "tree_row":
            pts = way_to_xz(w, closed=False)
            if len(pts) >= 2:
                tree_rows.append({"id": w_id, "points": pts})
        if is_closed and wid not in rel_member_ways:
            pts = way_to_xz(w, closed=True)
            if len(pts) >= 3:
                btag = str(tags.get("building") or "").strip().lower()
                if btag and btag not in ("no", "none", "ruins"):
                    hm, hsrc = parse_height_m(tags)
                    buildings.append({
                        "id": w_id,
                        "name": name,
                        "buildingType": str(tags.get("building")),
                        "heightM": hm,
                        "heightSource": hsrc,
                        "levels": parse_levels(tags),
                        **_building_meta(tags),
                        "outer": pts,
                        "inners": [],
                    })
                elif tags.get("amenity") == "parking":
                    parking.append({"id": w_id, "name": name, "outer": pts, "inners": []})
                elif tags.get("place") == "square" or tags.get("highway") == "pedestrian":
                    squares.append({"id": w_id, "name": name, "outer": pts, "inners": []})
                elif tags.get("leisure") == "pitch":
                    pitches.append({"id": w_id, "name": name, "sport": tags.get("sport"), "outer": pts, "inners": []})
                elif tags.get("leisure") == "garden":
                    gardens.append({"id": w_id, "name": name, "outer": pts, "inners": []})
                elif tags.get("landuse") == "grass":
                    grass.append({"id": w_id, "name": name, "outer": pts, "inners": []})
                elif tags.get("natural") == "wood":
                    woods.append({"id": w_id, "name": name, "outer": pts, "inners": []})
                elif tags.get("leisure") == "park":
                    parks.append({"id": w_id, "name": name, "outer": pts, "inners": []})
                elif tags.get("natural") == "water":
                    water.append({"id": w_id, "name": name, "outer": pts, "inners": []})
        if name:
            pts = way_to_xz(w, closed=is_closed)
            if pts:
                cx, cz = ring_centroid(pts)
                cat = next((k for k in ("building", "highway", "amenity", "leisure", "place", "natural", "landuse") if k in tags), "way")
                pois.append({"id": w_id, "name": name, "category": cat, "x": cx, "z": cz})

    for nid, (lat, lon, tags) in nodes.items():
        if not tags:
            continue
        x, _, z = wgs84_to_local_yup(lat, lon, origin_lat, origin_lon)
        xr, zr = round(x, 3), round(z, 3)
        if tags.get("natural") == "tree":
            trees.append({
                "id": f"n{nid}",
                "x": xr,
                "z": zr,
                "leafType": tags.get("leaf_type"),
                "heightTag": tags.get("height"),
            })
        if tags.get("name"):
            cat = next((k for k in ("amenity", "building", "place", "leisure", "tourism", "natural", "highway") if k in tags), "node")
            pois.append({"id": f"n{nid}", "name": tags["name"], "category": cat, "x": xr, "z": zr})

    return {
        "coordinateSystem": {
            "name": "right_handed_y_up_enu",
            "x": "+East (meters)",
            "y": "+Up relative to originElevM (meters)",
            "z": "+South / -North (meters)",
        },
        "campusBoundary": campus_boundary,
        "healthCampusBoundary": health_campus_boundary,
        "buildings": buildings,
        "roads": roads,
        "parking": parking,
        "squares": squares,
        "pitches": pitches,
        "gardens": gardens,
        "grass": grass,
        "woods": woods,
        "parks": parks,
        "water": water,
        "trees": trees,
        "treeRows": tree_rows,
        "pois": pois,
    }


def rasterize_splatmap(
    campus_osm: dict[str, Any],
    x_min: float,
    x_max: float,
    z_min: float,
    z_max: float,
    size: int = 1024,
) -> Image.Image:
    """Rasterize RGB terrain splatmap: R=green/park/wood/pitch, G=road/parking/square, B=water."""
    img = Image.new("RGB", (size, size), (0, 0, 0))
    span_x = max(x_max - x_min, 1.0)
    span_z = max(z_max - z_min, 1.0)

    def to_px(pt: list[float]) -> tuple[float, float]:
        u = (pt[0] - x_min) / span_x * (size - 1)
        v = (pt[1] - z_min) / span_z * (size - 1)
        return u, v

    r_mask = Image.new("L", (size, size), 0)
    g_mask = Image.new("L", (size, size), 0)
    b_mask = Image.new("L", (size, size), 0)
    dr = ImageDraw.Draw(r_mask)
    dg = ImageDraw.Draw(g_mask)
    db = ImageDraw.Draw(b_mask)

    for grp in ("grass", "woods", "parks", "gardens", "pitches"):
        for feat in campus_osm.get(grp, []):
            dr.polygon([to_px(p) for p in feat["outer"]], fill=255)
            for inner in feat.get("inners", []):
                dr.polygon([to_px(p) for p in inner], fill=0)

    for grp in ("parking", "squares"):
        for feat in campus_osm.get(grp, []):
            dg.polygon([to_px(p) for p in feat["outer"]], fill=255)
            for inner in feat.get("inners", []):
                dg.polygon([to_px(p) for p in inner], fill=0)

    px_per_m = (size - 1) / max(span_x, span_z)
    width_by_hw = {
        "motorway": 12.0, "trunk": 10.0, "primary": 9.0, "secondary": 8.0,
        "tertiary": 7.0, "residential": 6.0, "service": 4.5, "unclassified": 5.5,
        "footway": 2.2, "path": 1.8, "pedestrian": 4.0, "steps": 2.0, "cycleway": 2.2,
    }
    for rd in campus_osm.get("roads", []):
        pts = [to_px(p) for p in rd["points"]]
        hw = rd.get("highway", "")
        wm = width_by_hw.get(hw, 4.0)
        wpx = max(1, int(round(wm * px_per_m)))
        dg.line(pts, fill=255, width=wpx)

    for feat in campus_osm.get("water", []):
        db.polygon([to_px(p) for p in feat["outer"]], fill=255)
        for inner in feat.get("inners", []):
            db.polygon([to_px(p) for p in inner], fill=0)

    img = Image.merge("RGB", (r_mask, g_mask, b_mask))
    return img


# ---------------------------------------------------------------------------
# End-to-End Normalize Pipeline & Report
# ---------------------------------------------------------------------------

def write_normalized_outputs(
    cfg: dict[str, Any],
    out_dir: Path,
    padded_bbox: dict[str, float],
    origin_lat: float,
    origin_lon: float,
    origin_source: str,
    elev_grid_m: np.ndarray,
    x_min: float,
    x_max: float,
    z_min: float,
    z_max: float,
    osm_data: dict[str, Any],
    dem_source_label: str,
    osm_source_label: str,
    ortho_info: tuple[str, int, int] | None = None,
    ortho_core_info: tuple[str, int, int, dict[str, float]] | None = None,
) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    h, w = elev_grid_m.shape
    grid_step_m = float(cfg["dem"]["gridStepMeters"])
    chunk_size_m = float(cfg["dem"]["chunkSizeMeters"])

    # Origin elevation sampled bilinearly at (x=0, z=0)
    u0 = (0.0 - x_min) / max(x_max - x_min, 1e-9) * (w - 1)
    v0 = (0.0 - z_min) / max(z_max - z_min, 1e-9) * (h - 1)
    origin_elev_m = sample_height_bilinear(elev_grid_m, u0, v0)
    rel_y_f32 = (elev_grid_m - origin_elev_m).astype("<f4")

    min_elev = float(np.min(elev_grid_m))
    max_elev = float(np.max(elev_grid_m))
    min_rel_y = float(np.min(rel_y_f32))
    max_rel_y = float(np.max(rel_y_f32))

    # 1) heightmap.raw (float32 LE)
    raw_hm_path = out_dir / "heightmap.raw"
    raw_hm_path.write_bytes(rel_y_f32.tobytes(order="C"))

    # 2) heightmap_16bit.png
    span_y = max(max_rel_y - min_rel_y, 1e-6)
    u16 = np.clip(np.round((rel_y_f32.astype(np.float64) - min_rel_y) / span_y * 65535.0), 0, 65535).astype("<u2")
    hm_png_path = out_dir / "heightmap_16bit.png"
    Image.fromarray(u16.astype(np.uint16)).save(hm_png_path)

    # 3) campus_osm.json (local ENU right-handed Y-up)
    campus_way_ids = cfg.get("campusOsmWayIds") or [179376032, 684465707]
    campus_osm = normalize_osm(osm_data, origin_lat, origin_lon, campus_way_ids=campus_way_ids)
    osm_json_path = out_dir / "campus_osm.json"
    osm_json_path.write_text(json.dumps(campus_osm, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # 4) splatmap.png
    splat_size = int(cfg.get("splatmapSize", 1024))
    splat_img = rasterize_splatmap(campus_osm, x_min, x_max, z_min, z_max, size=splat_size)
    splat_path = out_dir / "splatmap.png"
    splat_img.save(splat_path)

    counts = {
        "buildings": len(campus_osm["buildings"]),
        "buildingHoles": sum(len(b["inners"]) for b in campus_osm["buildings"]),
        "roads": len(campus_osm["roads"]),
        "parking": len(campus_osm["parking"]),
        "squares": len(campus_osm["squares"]),
        "pitches": len(campus_osm["pitches"]),
        "gardens": len(campus_osm["gardens"]),
        "grass": len(campus_osm["grass"]),
        "woods": len(campus_osm["woods"]),
        "parks": len(campus_osm["parks"]),
        "water": len(campus_osm["water"]),
        "trees": len(campus_osm["trees"]),
        "treeRows": len(campus_osm["treeRows"]),
        "pois": len(campus_osm["pois"]),
        "campusBoundaryCount": len(campus_osm["campusBoundary"]),
        "healthCampusBoundaryCount": len(campus_osm["healthCampusBoundary"]),
    }

    size_x_m = x_max - x_min
    size_z_m = z_max - z_min
    meta = {
        "schema": "supernova.terrain_scene",
        "schemaVersion": 1,
        "mapId": cfg.get("mapId", "RTE_KULLIYESI"),
        "displayName": cfg.get("displayName", "Marmara Üniversitesi Recep Tayyip Erdoğan Külliyesi"),
        "originLat": round(origin_lat, 8),
        "originLon": round(origin_lon, 8),
        "originElevM": round(origin_elev_m, 3),
        "originSource": origin_source,
        "paddedBboxWgs84": {k: round(v, 7) for k, v in padded_bbox.items()},
        "paddingMeters": cfg["paddingMeters"],
        "coordinateSystem": {
            "name": "right_handed_y_up_enu",
            "x": "+East",
            "y": "+Up",
            "z": "+South (-North)",
        },
        "boundsLocalM": {
            "xMin": round(x_min, 3),
            "xMax": round(x_max, 3),
            "zMin": round(z_min, 3),
            "zMax": round(z_max, 3),
        },
        "sizeXM": round(size_x_m, 2),
        "sizeZM": round(size_z_m, 2),
        "gridWidth": int(w),
        "gridHeight": int(h),
        "gridStepM": grid_step_m,
        "chunkSizeM": chunk_size_m,
        "chunksX": int(math.ceil(size_x_m / chunk_size_m)),
        "chunksZ": int(math.ceil(size_z_m / chunk_size_m)),
        "minElevM": round(min_elev, 3),
        "maxElevM": round(max_elev, 3),
        "minRelYM": round(min_rel_y, 3),
        "maxRelYM": round(max_rel_y, 3),
        "heightmapRawFile": "heightmap.raw",
        "heightmapRawDtype": "float32_le",
        "heightmapPngFile": "heightmap_16bit.png",
        "heightmapPngRangeM": [round(min_rel_y, 4), round(max_rel_y, 4)],
        "splatmapFile": "splatmap.png",
        "splatmapSize": splat_size,
        "groundOrthoFile": ortho_info[0] if ortho_info else None,
        "groundOrthoSize": [ortho_info[1], ortho_info[2]] if ortho_info else None,
        "groundOrthoProvider": (cfg.get("ortho") or {}).get("provider") if ortho_info else None,
        "groundOrthoLicense": (cfg.get("ortho") or {}).get("license") if ortho_info else None,
        "groundOrthoCoreFile": ortho_core_info[0] if ortho_core_info else None,
        "groundOrthoCoreSize": [ortho_core_info[1], ortho_core_info[2]] if ortho_core_info else None,
        "groundOrthoCoreBoundsLocalM": ortho_core_info[3] if ortho_core_info else None,
        "osmJsonFile": "campus_osm.json",
        "campusBoundaryCount": counts["campusBoundaryCount"],
        "demSource": dem_source_label,
        "osmSource": osm_source_label,
        "counts": counts,
    }
    (out_dir / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    return meta


def parse_bbox_arg(raw: str) -> dict[str, float]:
    parts = [float(p.strip()) for p in raw.split(",")]
    if len(parts) != 4:
        raise ValueError("--bbox biçimi: south,west,north,east")
    south, west, north, east = parts
    if not (south < north and west < east):
        raise ValueError("--bbox sınırları geçersiz (south<north ve west<east olmalı).")
    return {"south": south, "west": west, "north": north, "east": east}


def infer_bbox_from_osm(osm_data: dict[str, Any]) -> tuple[dict[str, float], dict[str, float]]:
    lats = [float(el["lat"]) for el in osm_data.get("elements", []) if el.get("type") == "node" and "lat" in el]
    lons = [float(el["lon"]) for el in osm_data.get("elements", []) if el.get("type") == "node" and "lon" in el]
    if not lats or not lons:
        raise RuntimeError("OSM dosyasında düğüm koordinatı bulunamadı.")
    bbox = {"south": min(lats), "north": max(lats), "west": min(lons), "east": max(lons)}
    origin = {"lat": 0.5 * (bbox["south"] + bbox["north"]), "lon": 0.5 * (bbox["west"] + bbox["east"])}
    return bbox, origin


def run_selftest() -> int:
    """Verify geodesy, Terrarium decode, multipolygon stitching, bilinear sampling & outputs in temp dir."""
    with tempfile.TemporaryDirectory(prefix="rte_fetch_selftest_") as td:
        tmp = Path(td)
        # 1) WGS84 <-> local Y-up round-trip (sub-micrometer)
        lat0, lon0 = 40.0, 29.0
        for dlat, dlon, dh in [(0.004, -0.005, 35.2), (-0.006, 0.007, -12.8)]:
            x, y, z = wgs84_to_local_yup(lat0 + dlat, lon0 + dlon, lat0, lon0, dh, 0.0)
            rlat, rlon, rh = local_yup_to_wgs84(x, z, lat0, lon0, y, 0.0)
            assert abs(rlat - (lat0 + dlat)) < 1e-9, (rlat, lat0 + dlat)
            assert abs(rlon - (lon0 + dlon)) < 1e-9, (rlon, lon0 + dlon)
            assert abs(rh - dh) < 1e-5, (rh, dh)
        # Axis signs: north -> -Z, east -> +X
        x_e, _, z_e = wgs84_to_local_yup(lat0, lon0 + 0.001, lat0, lon0)
        x_n, _, z_n = wgs84_to_local_yup(lat0 + 0.001, lon0, lat0, lon0)
        assert x_e > 50.0 and abs(z_e) < 0.1
        assert z_n < -50.0 and abs(x_n) < 0.1

        # 2) Terrarium encode/decode round-trip (< 0.004 m)
        sample_h = np.array([[-15.5, 0.0, 42.125], [100.375, 185.75, 250.0]], dtype=np.float64)
        decoded = decode_terrarium_rgb(encode_terrarium_rgb(sample_h))
        assert np.max(np.abs(decoded - sample_h)) < 0.004, f"Terrarium err: {np.max(np.abs(decoded - sample_h))}"

        # 3) Multipolygon courtyard stitching (outer + inner with reversed segment)
        bbox = {"south": 39.998, "north": 40.002, "west": 28.998, "east": 29.002}
        zoom = 14
        x0, x1, y0, y1 = terrarium_tile_range(bbox, zoom)
        tiles_dir = tmp / "raw" / "terrarium"
        for ty in range(y0, y1 + 1):
            for tx in range(x0, x1 + 1):
                p = tiles_dir / str(zoom) / str(tx) / f"{ty}.png"
                p.parent.mkdir(parents=True, exist_ok=True)
                ys = np.linspace(120.0, 40.0, 256)[:, None]
                xs = np.linspace(0.0, 10.0, 256)[None, :]
                tile_rgb = encode_terrarium_rgb(ys + xs)
                Image.fromarray(tile_rgb).save(p)

        osm_fixture = {
            "elements": [
                {"type": "node", "id": 1, "lat": 39.999, "lon": 28.999},
                {"type": "node", "id": 2, "lat": 39.999, "lon": 29.001},
                {"type": "node", "id": 3, "lat": 40.001, "lon": 29.001},
                {"type": "node", "id": 4, "lat": 40.001, "lon": 28.999},
                {"type": "node", "id": 5, "lat": 39.9996, "lon": 28.9996},
                {"type": "node", "id": 6, "lat": 39.9996, "lon": 29.0004},
                {"type": "node", "id": 7, "lat": 40.0004, "lon": 29.0004},
                {"type": "node", "id": 8, "lat": 40.0004, "lon": 28.9996},
                {"type": "node", "id": 9, "lat": 40.0000, "lon": 29.0000, "tags": {"natural": "tree"}},
                {"type": "node", "id": 10, "lat": 40.0001, "lon": 29.0001, "tags": {"name": "Test POI", "amenity": "university"}},
                {"type": "way", "id": 101, "nodes": [1, 2, 3]},
                {"type": "way", "id": 102, "nodes": [1, 4, 3]},  # reversed segment to test stitching
                {"type": "way", "id": 103, "nodes": [5, 6, 7, 8, 5]},
                {"type": "way", "id": 104, "nodes": [1, 4], "tags": {"highway": "service", "name": "Test Road"}},
                {
                    "type": "relation",
                    "id": 201,
                    "tags": {"type": "multipolygon", "building": "university", "building:levels": "4", "name": "Test Courtyard"},
                    "members": [
                        {"type": "way", "ref": 101, "role": "outer"},
                        {"type": "way", "ref": 102, "role": "outer"},
                        {"type": "way", "ref": 103, "role": "inner"},
                    ],
                },
            ]
        }
        cfg = json.loads(DEFAULT_CONFIG_PATH.read_text(encoding="utf-8"))
        cfg["dem"]["gridStepMeters"] = 10.0
        cfg["splatmapSize"] = 128
        mosaic, tx0, ty0 = mosaic_terrarium_tiles(bbox, tiles_dir, zoom)
        grid, xmin, xmax, zmin, zmax = sample_dem_to_enu_grid(
            bbox, lat0, lon0, 10.0, dem_mosaic=mosaic, tile_x0=tx0, tile_y0=ty0, zoom=zoom
        )
        out_dir = tmp / "out"
        meta = write_normalized_outputs(
            cfg, out_dir, bbox, lat0, lon0, "selftest",
            grid, xmin, xmax, zmin, zmax, osm_fixture,
            "selftest_terrarium", "selftest_osm",
        )
        assert meta["counts"]["buildings"] == 1
        assert meta["counts"]["buildingHoles"] == 1
        assert meta["counts"]["roads"] == 1
        assert meta["counts"]["trees"] == 1
        assert meta["counts"]["pois"] >= 3
        hm_bytes = (out_dir / "heightmap.raw").read_bytes()
        expected_bytes = meta["gridWidth"] * meta["gridHeight"] * 4
        assert len(hm_bytes) == expected_bytes
        hm16 = np.array(Image.open(out_dir / "heightmap_16bit.png"))
        assert hm16.dtype == np.uint16 and hm16.shape == (meta["gridHeight"], meta["gridWidth"])
        splat = np.array(Image.open(out_dir / "splatmap.png"))
        assert splat.shape == (128, 128, 3)
        assert np.max(splat[..., 1]) == 255  # road rasterized into G
        b_out = json.loads((out_dir / "campus_osm.json").read_text(encoding="utf-8"))["buildings"][0]
        assert len(b_out["outer"]) == 4 and len(b_out["inners"]) == 1
        assert b_out["heightM"] == 15.2 and b_out["heightSource"] == "levels"

        # 4) Bilinear interpolation check
        slope = np.array([[0.0, 10.0], [20.0, 30.0]], dtype=np.float64)
        assert abs(sample_height_bilinear(slope, 0.5, 0.5) - 15.0) < 1e-9
        assert abs(sample_height_bilinear(slope, 0.25, 0.75) - 17.5) < 1e-9

        # 5) Overpass HTTP 200 empty/error payload rejection + fallback verification
        for bad_payload in (
            {"elements": []},
            {"elements": [], "remark": "runtime error: Query timed out in \"query\"."},
            {"elements": [{"type": "node", "id": 1}], "remark": "runtime error: Query ran out of memory"},
        ):
            try:
                _validate_overpass_payload(bad_payload)
                raise AssertionError(f"Expected RuntimeError for {bad_payload!r}")
            except RuntimeError:
                pass
        calls: list[str] = []
        orig_post = globals()["http_post_bytes"]
        try:
            def _fake_post(url: str, _data: bytes, _ctype: str, _ua: str, _timeout: int) -> bytes:
                calls.append(url)
                if len(calls) == 1:
                    return json.dumps({"elements": [], "remark": "runtime error: Query timed out"}).encode("utf-8")
                return json.dumps({"elements": [{"type": "node", "id": 1, "lat": 40.0, "lon": 29.0}]}).encode("utf-8")

            globals()["http_post_bytes"] = _fake_post
            fb_res = fetch_overpass(
                {"userAgent": "selftest", "overpassEndpoints": ["http://127.0.0.1:1/a", "http://127.0.0.1:1/b"]},
                bbox,
            )
            assert len(calls) == 2 and len(fb_res["elements"]) == 1
        finally:
            globals()["http_post_bytes"] = orig_post

        # 6) Unemitted relation outer ways must NOT be suppressed from standalone way emission
        unemitted_osm = {
            "elements": [
                {"type": "node", "id": 1, "lat": 39.999, "lon": 28.999},
                {"type": "node", "id": 2, "lat": 39.999, "lon": 29.001},
                {"type": "node", "id": 3, "lat": 40.001, "lon": 29.001},
                {"type": "node", "id": 4, "lat": 40.001, "lon": 28.999},
                {"type": "way", "id": 301, "nodes": [1, 2, 3, 4, 1], "tags": {"landuse": "grass"}},
                {
                    "type": "relation",
                    "id": 401,
                    "tags": {"type": "multipolygon", "amenity": "university"},
                    "members": [{"type": "way", "ref": 301, "role": "outer"}],
                },
            ]
        }
        norm_unemitted = normalize_osm(unemitted_osm, lat0, lon0)
        assert len(norm_unemitted["grass"]) == 1, "Outer way of unemitted relation was wrongly suppressed"

        # 7) building=no filtering, layer preservation, gardens & campusBoundary extraction
        extra_osm = {
            "elements": [
                {"type": "node", "id": 1, "lat": 39.999, "lon": 28.999},
                {"type": "node", "id": 2, "lat": 39.999, "lon": 29.001},
                {"type": "node", "id": 3, "lat": 40.001, "lon": 29.001},
                {"type": "node", "id": 4, "lat": 40.001, "lon": 28.999},
                {"type": "way", "id": 500, "nodes": [1, 2, 3, 4, 1], "tags": {"amenity": "university"}},
                {"type": "way", "id": 501, "nodes": [1, 2, 3, 4, 1], "tags": {"building": "no", "name": "Courts"}},
                {"type": "way", "id": 502, "nodes": [1, 2, 3, 4, 1], "tags": {"building": "roof", "layer": "1"}},
                {"type": "way", "id": 503, "nodes": [1, 2, 3, 4, 1], "tags": {"leisure": "garden"}},
                {"type": "way", "id": 504, "nodes": [1, 2, 3, 4, 1], "tags": {"highway": "pedestrian", "area": "yes"}},
            ]
        }
        norm_extra = normalize_osm(extra_osm, lat0, lon0, campus_way_ids=[500])
        assert len(norm_extra["buildings"]) == 1 and norm_extra["buildings"][0]["id"] == "w502"
        assert norm_extra["buildings"][0]["layer"] == 1
        assert len(norm_extra["gardens"]) == 1
        assert len(norm_extra["squares"]) == 1
        assert len(norm_extra["campusBoundary"]) == 4
        print("SELFTEST_OK:", json.dumps(meta["counts"]))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch & normalize Marmara University RTE Campus GIS/DEM data.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH, help="JSON config path.")
    parser.add_argument("--from-local", action="store_true", help="Normalize offline from local raw/ files (zero internet).")
    parser.add_argument("--osm-file", type=Path, default=None, help="Override path to Overpass JSON export.")
    parser.add_argument("--dem-file", type=Path, default=None, help="Override path to DEM image (16-bit PNG or Terrarium RGB).")
    parser.add_argument("--tiles-dir", type=Path, default=None, help="Override path to Terrarium {z}/{x}/{y}.png directory.")
    parser.add_argument("--bbox", type=str, default=None, help="Manual bbox override: south,west,north,east (degrees).")
    parser.add_argument("--zoom", type=int, default=None, help="Override Terrarium tile zoom level (14 or 15).")
    parser.add_argument("--dem-provider", choices=("terrarium", "open-elevation"), default=None)
    parser.add_argument("--no-cache", action="store_true", help="Re-download existing Terrarium tiles.")
    parser.add_argument("--fetch-ortho", action="store_true", help="Download missing ortho/orthoCore tiles even with --from-local.")
    parser.add_argument("--selftest", action="store_true", help="Run offline synthetic pipeline self-test in temp dir.")
    args = parser.parse_args(argv)

    if args.selftest:
        return run_selftest()

    cfg = json.loads(args.config.read_text(encoding="utf-8"))
    if args.zoom is not None:
        cfg["dem"]["zoom"] = int(args.zoom)
    zoom = int(cfg["dem"]["zoom"])
    dem_provider = args.dem_provider or cfg["dem"].get("provider", "terrarium")

    out_dir = Path(cfg.get("outputDir", "maps/rte_kulliyesi"))
    if not out_dir.is_absolute():
        out_dir = (REPO_ROOT / out_dir).resolve()
    raw_dir = out_dir / "raw"
    raw_osm_path = args.osm_file.resolve() if args.osm_file else (raw_dir / "campus_overpass.json")
    raw_nom_path = raw_dir / "nominatim.json"
    raw_boundary_path = raw_dir / "campus_boundary.json"
    tiles_dir = args.tiles_dir.resolve() if args.tiles_dir else (raw_dir / "terrarium")
    ortho_cfg = cfg.get("ortho") or {}
    ortho_dir = raw_dir / str(ortho_cfg.get("tileCacheSubdir") or "ortho_s2_2024")
    campus_way_ids = [int(w) for w in (cfg.get("campusOsmWayIds") or [])]

    pad = cfg["paddingMeters"]
    override_bbox = parse_bbox_arg(args.bbox) if args.bbox else cfg.get("overrideBbox")
    override_origin = cfg.get("overrideOrigin")

    if args.from_local:
        if not raw_osm_path.exists():
            raise FileNotFoundError(
                f"Yerel OSM dosyası bulunamadı: {raw_osm_path}\n"
                "Önce internet bağlantılı bir makinede script'i çalıştırın veya Overpass JSON çıktısını bu yola koyun."
            )
        osm_data = json.loads(raw_osm_path.read_text(encoding="utf-8"))
        if override_bbox:
            padded_bbox = override_bbox
            origin = override_origin or {
                "lat": 0.5 * (padded_bbox["south"] + padded_bbox["north"]),
                "lon": 0.5 * (padded_bbox["west"] + padded_bbox["east"]),
            }
            origin_source = "config_override" if override_origin else "override_bbox_center"
        elif raw_boundary_path.exists():
            bnd = json.loads(raw_boundary_path.read_text(encoding="utf-8"))
            base_bbox = bnd["bbox"]
            padded_bbox = pad_bbox_meters(base_bbox, pad["north"], pad["south"], pad["east"], pad["west"])
            origin, origin_source = compute_academic_spine_origin(
                osm_data,
                campus_way_ids[0] if campus_way_ids else 179376032,
                override_origin or bnd["origin"],
            )
            if override_origin:
                origin = override_origin
                origin_source = "config_override"
        elif raw_nom_path.exists():
            nom = json.loads(raw_nom_path.read_text(encoding="utf-8"))
            bb = nom["chosen"]["boundingbox"]
            base_bbox = {"south": float(bb[0]), "north": float(bb[1]), "west": float(bb[2]), "east": float(bb[3])}
            padded_bbox = pad_bbox_meters(base_bbox, pad["north"], pad["south"], pad["east"], pad["west"])
            origin = override_origin or {"lat": float(nom["chosen"]["lat"]), "lon": float(nom["chosen"]["lon"])}
            origin_source = "nominatim_cache"
        else:
            base_bbox, inferred_origin = infer_bbox_from_osm(osm_data)
            padded_bbox = base_bbox
            origin = override_origin or inferred_origin
            origin_source = "osm_bbox_center"

        if args.dem_file is not None:
            dem_file = args.dem_file.resolve()
            if not dem_file.exists():
                raise FileNotFoundError(f"DEM dosyası bulunamadı: {dem_file}")
            grid, xmin, xmax, zmin, zmax = sample_dem_to_enu_grid(
                padded_bbox, origin["lat"], origin["lon"], float(cfg["dem"]["gridStepMeters"]),
                dem_file=dem_file,
            )
            dem_label = f"local_file:{dem_file.name}"
        else:
            mosaic, tx0, ty0 = mosaic_terrarium_tiles(padded_bbox, tiles_dir, zoom)
            grid, xmin, xmax, zmin, zmax = sample_dem_to_enu_grid(
                padded_bbox, origin["lat"], origin["lon"], float(cfg["dem"]["gridStepMeters"]),
                dem_mosaic=mosaic, tile_x0=tx0, tile_y0=ty0, zoom=zoom,
            )
            dem_label = f"local_terrarium_z{zoom}"
        osm_label = f"local_overpass:{raw_osm_path.name}"
    else:
        raw_dir.mkdir(parents=True, exist_ok=True)
        if override_bbox:
            base_bbox = override_bbox
            origin = override_origin or {
                "lat": 0.5 * (base_bbox["south"] + base_bbox["north"]),
                "lon": 0.5 * (base_bbox["west"] + base_bbox["east"]),
            }
            origin_source = "config_override"
        elif campus_way_ids:
            try:
                base_bbox, origin, bnd_payload = resolve_campus_ways_overpass(cfg, campus_way_ids)
                raw_boundary_path.write_text(json.dumps(bnd_payload, indent=2, ensure_ascii=False), encoding="utf-8")
                origin_source = "overpass_boundary_center"
            except Exception as exc:
                print(f"[Boundary] Overpass way IDs başarısız, Nominatim'e düşülüyor: {exc}", file=sys.stderr)
                base_bbox, origin, nom_payload = resolve_bbox_nominatim(cfg)
                raw_nom_path.write_text(json.dumps(nom_payload, indent=2, ensure_ascii=False), encoding="utf-8")
                origin_source = "nominatim"
        else:
            base_bbox, origin, nom_payload = resolve_bbox_nominatim(cfg)
            raw_nom_path.write_text(json.dumps(nom_payload, indent=2, ensure_ascii=False), encoding="utf-8")
            origin_source = "nominatim"

        padded_bbox = pad_bbox_meters(base_bbox, pad["north"], pad["south"], pad["east"], pad["west"])
        osm_data = fetch_overpass(cfg, padded_bbox)
        raw_osm_path.write_text(json.dumps(osm_data, ensure_ascii=False), encoding="utf-8")
        osm_label = "overpass_api"

        if override_origin:
            origin = override_origin
            origin_source = "config_override"
        elif campus_way_ids:
            origin, origin_source = compute_academic_spine_origin(osm_data, campus_way_ids[0], origin)

        if dem_provider == "terrarium":
            fetch_terrarium_tiles(cfg, padded_bbox, tiles_dir, zoom, skip_existing=not args.no_cache)
            mosaic, tx0, ty0 = mosaic_terrarium_tiles(padded_bbox, tiles_dir, zoom)
            grid, xmin, xmax, zmin, zmax = sample_dem_to_enu_grid(
                padded_bbox, origin["lat"], origin["lon"], float(cfg["dem"]["gridStepMeters"]),
                dem_mosaic=mosaic, tile_x0=tx0, tile_y0=ty0, zoom=zoom,
            )
            dem_label = f"aws_terrarium_z{zoom}"
        else:
            grid, xmin, xmax, zmin, zmax = sample_dem_to_enu_grid(
                padded_bbox, origin["lat"], origin["lon"], float(cfg["dem"]["gridStepMeters"]),
                open_elev_cfg=cfg,
            )
            dem_label = "open_elevation_api"

    ortho_info: tuple[str, int, int] | None = None
    ortho_core_info: tuple[str, int, int, dict[str, float]] | None = None
    want_ortho_fetch = (not args.from_local) or bool(args.fetch_ortho)
    if ortho_cfg.get("enabled"):
        o_zoom = int(ortho_cfg.get("zoom", 16))
        if want_ortho_fetch:
            try:
                fetch_ortho_tiles(cfg, padded_bbox, ortho_dir, o_zoom, skip_existing=not args.no_cache)
            except Exception as exc:
                print(f"[Ortho] İndirme başarısız (devam ediliyor): {exc}", file=sys.stderr)
        o_mosaic = mosaic_ortho_tiles(padded_bbox, ortho_dir, o_zoom)
        if o_mosaic is not None:
            o_arr, o_tx0, o_ty0 = o_mosaic
            out_dir.mkdir(parents=True, exist_ok=True)
            ow, oh = build_ground_ortho(
                o_arr, o_tx0, o_ty0, o_zoom,
                float(origin["lat"]), float(origin["lon"]),
                xmin, xmax, zmin, zmax,
                out_dir / "ground_ortho.jpg",
                max_output_size=int(ortho_cfg.get("maxOutputSize", 4096)),
                jpeg_quality=int(ortho_cfg.get("jpegQuality", 88)),
            )
            ortho_info = ("ground_ortho.jpg", ow, oh)
            print(f"[Ortho] Üretildi: ground_ortho.jpg ({ow}x{oh})")
        else:
            print("[Ortho] Yerel karo bulunamadı; splatmap fallback kullanılacak.")

    ortho_core_cfg = cfg.get("orthoCore") or {}
    if ortho_core_cfg.get("enabled"):
        c_zoom = int(ortho_core_cfg.get("zoom", 18))
        c_pad = float(ortho_core_cfg.get("paddingMeters", 90.0))
        core_bbox, cx_min, cx_max, cz_min, cz_max = compute_ortho_core_bounds(
            osm_data,
            campus_way_ids[0] if campus_way_ids else 179376032,
            float(origin["lat"]), float(origin["lon"]),
            xmin, xmax, zmin, zmax,
            padding_m=c_pad,
        )
        if want_ortho_fetch:
            try:
                fetch_ortho_tiles(cfg, core_bbox, ortho_dir, c_zoom, skip_existing=not args.no_cache)
            except Exception as exc:
                print(f"[OrthoCore] İndirme başarısız (devam ediliyor): {exc}", file=sys.stderr)
        c_mosaic = mosaic_ortho_tiles(core_bbox, ortho_dir, c_zoom)
        if c_mosaic is not None:
            c_arr, c_tx0, c_ty0 = c_mosaic
            out_dir.mkdir(parents=True, exist_ok=True)
            cw, ch = build_ground_ortho(
                c_arr, c_tx0, c_ty0, c_zoom,
                float(origin["lat"]), float(origin["lon"]),
                cx_min, cx_max, cz_min, cz_max,
                out_dir / "ground_ortho_core.jpg",
                max_output_size=int(ortho_core_cfg.get("maxOutputSize", 4096)),
                jpeg_quality=int(ortho_core_cfg.get("jpegQuality", 90)),
            )
            c_bounds = {
                "xMin": round(cx_min, 3),
                "xMax": round(cx_max, 3),
                "zMin": round(cz_min, 3),
                "zMax": round(cz_max, 3),
            }
            ortho_core_info = ("ground_ortho_core.jpg", cw, ch, c_bounds)
            print(f"[OrthoCore] Üretildi: ground_ortho_core.jpg ({cw}x{ch}) bounds={c_bounds}")
        else:
            print("[OrthoCore] Yerel karo bulunamadı; z=16 ortofoto kullanılacak.")
    else:
        stale_core = out_dir / "ground_ortho_core.jpg"
        if stale_core.exists():
            stale_core.unlink()

    meta = write_normalized_outputs(
        cfg, out_dir, padded_bbox, float(origin["lat"]), float(origin["lon"]), origin_source,
        grid, xmin, xmax, zmin, zmax, osm_data, dem_label, osm_label,
        ortho_info=ortho_info,
        ortho_core_info=ortho_core_info,
    )
    print(f"[TAMAM] {out_dir}")
    print(f"  Merkez: ({meta['originLat']}, {meta['originLon']}), kaynak={meta['originSource']}, rakım={meta['originElevM']} m")
    print(f"  Alan:   {meta['sizeXM']} m x {meta['sizeZM']} m ({meta['gridWidth']}x{meta['gridHeight']} @ {meta['gridStepM']} m)")
    print(f"  Rakım:  min={meta['minElevM']} m, max={meta['maxElevM']} m")
    if ortho_info:
        print(f"  Ortho:  {ortho_info[0]} ({ortho_info[1]}x{ortho_info[2]})")
    if ortho_core_info:
        print(f"  Core:   {ortho_core_info[0]} ({ortho_core_info[1]}x{ortho_core_info[2]})")
    print(f"  Sayılar: {meta['counts']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
