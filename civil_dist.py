"""SuperNova Civil Simulator Distribution Manifest, Deterministic Archiver & Verifier (v2.0).

Pure Python 3 standard library module.
Separates the device-less civil flight simulator runtime from:
  - ``build/`` compiled ESP32 firmware binaries (``.bin``, ``.elf``, ``flash_args``, ...)
  - ``plainFlightController/`` C++ firmware sources
  - ``imu_web.py``, ``ukb_config.py``, ``sim/ukb_rc_ui.js``, ``imu_viewer.py``, ``read_imu.py``
  - Developer test suites, audit docs, and out-of-scope non-civil promises.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path
from typing import Any

import sim_server

SCHEMA_ID = "supernova.civil_distribution"
SCHEMA_VERSION = 1
ENGINE_VERSION = sim_server.ENGINE_VERSION
SIM_SCOPE = sim_server.SIM_SCOPE

CIVIL_DIST_ROOT_FILES: tuple[str, ...] = (
    "sim_server.py",
    "sim_rtx.py",
    "CIVIL_DISTRIBUTION.md",
    "PHYSICS_AUDIT.md",
)

CIVIL_SCENARIO_IDS: tuple[str, ...] = (
    "free",
    "takeoff",
    "eight",
    "stall",
    "landing",
    "level",
    "dead_stick",
    "hand_launch_drill",
    "deep_stall_recovery",
    "single_engine_circuit",
    "single_engine_approach",
    "short_field_rto",
)

FORBIDDEN_DIST_PREFIXES: tuple[str, ...] = (
    "build/",
    "plainFlightController/",
    "docs/",
    "tests/",
    "tools/",
    "tmp/",
    ".arduino/",
    ".git/",
)

FORBIDDEN_DIST_FILES: frozenset[str] = frozenset({
    "imu_web.py",
    "ukb_config.py",
    "imu_viewer.py",
    "read_imu.py",
    "sim/ukb_rc_ui.js",
    "supernova-davet.ps1",
    "HANDOFF.md",
    "TEST_INFRA.md",
})

FORBIDDEN_DIST_SUFFIXES: tuple[str, ...] = (
    ".bin",
    ".elf",
    ".map",
    ".ino",
    ".cpp",
    ".hpp",
    ".h",
    ".test.mjs",
    ".pyc",
)

_FIXED_ZIP_DATE = (2026, 12, 4, 0, 0, 0)
_EXTERNAL_URL_RE = re.compile(r"https?://(?!127\.0\.0\.1|localhost\b)", re.IGNORECASE)
_UPPER_VERSION_RE = re.compile(r"\b(?:v1\.[3-9]|v2\.[1-9])\b", re.IGNORECASE)


def expected_civil_payload_paths() -> tuple[str, ...]:
    """Return the sorted POSIX relative paths included in a civil simulator distribution."""
    paths = list(CIVIL_DIST_ROOT_FILES) + [f"sim/{name}" for name in sim_server.CIVIL_SIM_ASSETS]
    return tuple(sorted(paths))


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _compute_tree_sha256(entries: list[dict[str, Any]]) -> str:
    """Audit §1 tree hash: ``path + NUL + hex(sha256(bytes)) + LF`` sorted by path."""
    h = hashlib.sha256()
    for item in sorted(entries, key=lambda x: str(x["path"])):
        h.update(f"{item['path']}\0{item['sha256']}\n".encode("utf-8"))
    return h.hexdigest()


def _check_forbidden_path(rel_path: str) -> str | None:
    norm = rel_path.replace("\\", "/")
    if norm.startswith("/") or ".." in norm.split("/"):
        return f"invalid_path:{norm}"
    if norm in FORBIDDEN_DIST_FILES:
        return f"forbidden_file:{norm}"
    for prefix in FORBIDDEN_DIST_PREFIXES:
        if norm.startswith(prefix):
            return f"forbidden_prefix:{norm}"
    lower = norm.lower()
    for suffix in FORBIDDEN_DIST_SUFFIXES:
        if lower.endswith(suffix):
            return f"forbidden_suffix:{norm}"
    return None


def collect_civil_manifest(source_root: Path | str | None = None) -> dict[str, Any]:
    """Collect the deterministic file manifest and SHA-256 tree seal for a civil distribution."""
    root = Path(source_root).resolve() if source_root is not None else Path(__file__).resolve().parent
    file_entries: list[dict[str, Any]] = []
    for rel in expected_civil_payload_paths():
        violation = _check_forbidden_path(rel)
        if violation:
            raise ValueError(f"Civil distribution allowlist violation: {violation}")
        full = (root / rel).resolve()
        if not full.is_file():
            raise FileNotFoundError(f"Missing required civil distribution file: {rel}")
        raw = full.read_bytes()
        file_entries.append({
            "path": rel,
            "sizeBytes": len(raw),
            "sha256": _sha256_bytes(raw),
        })

    tree_sha256 = _compute_tree_sha256(file_entries)
    return {
        "schema": SCHEMA_ID,
        "schemaVersion": SCHEMA_VERSION,
        "engineVersion": ENGINE_VERSION,
        "scope": SIM_SCOPE,
        "entryPoint": "sim_server.py",
        "launcher": "sim_rtx.py --sim-only",
        "hardwareRequired": False,
        "pyserialRequired": False,
        "physicalValidationClosed": False,
        "includedScenarios": list(CIVIL_SCENARIO_IDS),
        "excludedCategories": {
            "firmwareSource": ["plainFlightController/"],
            "firmwareBuildArtifacts": ["build/"],
            "gcsHardwareEntrypoints": [
                "imu_web.py",
                "ukb_config.py",
                "sim/ukb_rc_ui.js",
                "imu_viewer.py",
                "read_imu.py",
            ],
            "nonCivilScenarios": ["combat"],
            "devAndPrivateFiles": [
                "tests/",
                "docs/",
                "tools/",
                "tmp/",
                ".arduino/",
                "sim/*.test.mjs",
                "supernova-davet.ps1",
                "HANDOFF.md",
                "TEST_INFRA.md",
            ],
        },
        "hashAlgorithm": "sha256",
        "treeHashAlgorithm": "path + NUL + hex(sha256(bytes)) + LF -> sha256",
        "fileCount": len(file_entries),
        "treeSha256": tree_sha256,
        "files": file_entries,
    }


def _write_deterministic_member(zf: zipfile.ZipFile, arcname: str, data: bytes) -> None:
    info = zipfile.ZipInfo(filename=arcname, date_time=_FIXED_ZIP_DATE)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.create_system = 3
    info.external_attr = 0o644 << 16
    zf.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)


def build_civil_archive(source_root: Path | str, output_zip: Path | str) -> dict[str, Any]:
    """Build a reproducible, SHA-256 sealed civil simulator ZIP archive and verify it."""
    root = Path(source_root).resolve()
    out = Path(output_zip).resolve()
    manifest = collect_civil_manifest(root)
    manifest_bytes = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8")

    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        _write_deterministic_member(zf, "MANIFEST.json", manifest_bytes)
        for item in manifest["files"]:
            rel = str(item["path"])
            raw = (root / rel).read_bytes()
            _write_deterministic_member(zf, rel, raw)

    verification = verify_civil_archive(out)
    if not verification["ok"]:
        raise RuntimeError(f"Built civil archive failed self-verification: {verification['errors']}")
    return {
        "ok": True,
        "archivePath": str(out),
        "archiveSha256": verification["archiveSha256"],
        "treeSha256": manifest["treeSha256"],
        "fileCount": manifest["fileCount"],
    }


def verify_civil_archive(archive_path: Path | str) -> dict[str, Any]:
    """Verify archive integrity, SHA-256 manifest, civil boundaries, and offline hygiene."""
    arc = Path(archive_path).resolve()
    errors: list[str] = []
    if not arc.is_file():
        return {"ok": False, "archiveSha256": "", "treeSha256": "", "fileCount": 0, "errors": ["archive_not_found"]}

    archive_sha256 = _sha256_bytes(arc.read_bytes())
    tree_sha256 = ""
    file_count = 0

    try:
        with zipfile.ZipFile(arc, mode="r") as zf:
            names = zf.namelist()
            if len(names) != len(set(names)):
                errors.append("duplicate_archive_entries")
            if "MANIFEST.json" not in names:
                return {
                    "ok": False,
                    "archiveSha256": archive_sha256,
                    "treeSha256": "",
                    "fileCount": 0,
                    "errors": errors + ["missing_manifest"],
                }

            try:
                manifest = json.loads(zf.read("MANIFEST.json").decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                return {
                    "ok": False,
                    "archiveSha256": archive_sha256,
                    "treeSha256": "",
                    "fileCount": 0,
                    "errors": errors + [f"invalid_manifest_json:{exc}"],
                }

            if manifest.get("schema") != SCHEMA_ID:
                errors.append("invalid_manifest_schema")
            if manifest.get("schemaVersion") != SCHEMA_VERSION:
                errors.append("invalid_manifest_schema_version")
            if manifest.get("engineVersion") != ENGINE_VERSION:
                errors.append("invalid_engine_version")
            if manifest.get("scope") != SIM_SCOPE:
                errors.append("invalid_scope")
            if manifest.get("hardwareRequired") is not False or manifest.get("pyserialRequired") is not False:
                errors.append("hardware_requirement_flag_invalid")
            if manifest.get("physicalValidationClosed") is not False:
                errors.append("physical_validation_must_remain_open")
            if manifest.get("includedScenarios") != list(CIVIL_SCENARIO_IDS):
                errors.append("included_scenarios_mismatch")

            manifest_files = manifest.get("files")
            if not isinstance(manifest_files, list) or not manifest_files:
                errors.append("empty_manifest_files")
                manifest_files = []

            listed_paths = [str(item.get("path", "")) for item in manifest_files if isinstance(item, dict)]
            expected_paths = list(expected_civil_payload_paths())
            if sorted(listed_paths) != expected_paths:
                errors.append("manifest_allowlist_mismatch")

            archive_payload_names = sorted(n for n in names if n != "MANIFEST.json")
            for member_name in archive_payload_names:
                violation = _check_forbidden_path(member_name)
                if violation:
                    errors.append(violation)

            if archive_payload_names != sorted(listed_paths):
                extra = sorted(set(archive_payload_names) - set(listed_paths))
                missing = sorted(set(listed_paths) - set(archive_payload_names))
                if extra:
                    errors.append(f"unlisted_archive_files:{','.join(extra)}")
                if missing:
                    errors.append(f"missing_archive_files:{','.join(missing)}")

            recomputed_entries: list[dict[str, Any]] = []
            for item in manifest_files:
                if not isinstance(item, dict):
                    errors.append("invalid_file_entry")
                    continue
                rel = str(item.get("path", ""))
                if rel not in names:
                    continue
                raw = zf.read(rel)
                actual_size = len(raw)
                actual_sha = _sha256_bytes(raw)
                if actual_size != item.get("sizeBytes"):
                    errors.append(f"size_mismatch:{rel}")
                if actual_sha != item.get("sha256"):
                    errors.append(f"sha256_mismatch:{rel}")
                recomputed_entries.append({"path": rel, "sha256": actual_sha})

                if rel.endswith((".py", ".js", ".mjs", ".css", ".md")):
                    text = raw.decode("utf-8", errors="replace")
                    if _UPPER_VERSION_RE.search(text):
                        errors.append(f"upper_version_tag:{rel}")
                    if rel.endswith((".py", ".js", ".mjs", ".css")) and _EXTERNAL_URL_RE.search(text):
                        errors.append(f"external_url:{rel}")

            file_count = len(recomputed_entries)
            tree_sha256 = _compute_tree_sha256(recomputed_entries)
            if tree_sha256 != manifest.get("treeSha256"):
                errors.append("tree_sha256_mismatch")
    except zipfile.BadZipFile:
        errors.append("bad_zip_file")

    return {
        "ok": len(errors) == 0,
        "archiveSha256": archive_sha256,
        "treeSha256": tree_sha256,
        "fileCount": file_count,
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", default=str(Path(__file__).resolve().parent), help="Kaynak depo kökü")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--manifest", action="store_true", help="Sivil dağıtım manifestini JSON olarak yazdır")
    group.add_argument("--output", help="Deterministik sivil simülasyon ZIP arşivi oluştur")
    group.add_argument("--verify", help="Mevcut sivil simülasyon ZIP arşivini doğrula")
    args = parser.parse_args(argv)

    if args.manifest:
        manifest = collect_civil_manifest(args.source)
        print(json.dumps(manifest, indent=2, ensure_ascii=False))
        return 0
    if args.output:
        res = build_civil_archive(args.source, args.output)
        print(json.dumps(res, indent=2, ensure_ascii=False))
        return 0
    res = verify_civil_archive(args.verify)
    print(json.dumps(res, indent=2, ensure_ascii=False))
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
