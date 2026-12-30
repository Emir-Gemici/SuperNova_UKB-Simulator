"""Build a local presentation EXE from the civil runtime and the RTE map."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from sim_server import CIVIL_SIM_ASSETS, ENGINE_VERSION, RTE_MAP_ALLOWLIST

OUTPUT = ROOT / "deliverables" / "Sunum_1030"
MAP = Path("maps/rte_kulliyesi")


def assets(root: Path) -> list[Path]:
    manifest = json.loads((root / MAP / "data_manifest.json").read_text(encoding="utf-8"))
    if manifest["engineVersion"] != ENGINE_VERSION or manifest["mapId"] != "RTE_KULLIYESI":
        raise ValueError("Harita veya motor sürümü uyuşmuyor")
    allowed = RTE_MAP_ALLOWLIST | {"overrides.json"}
    for name, digest in manifest["filesSha256"].items():
        if name not in allowed or hashlib.sha256((root / MAP / name).read_bytes()).hexdigest() != digest:
            raise ValueError(f"Harita doğrulanamadı — {name}")
    paths = [Path("sim") / name for name in CIVIL_SIM_ASSETS]
    for name in sorted(RTE_MAP_ALLOWLIST | {"SOURCES.md"}):
        if name == "ground_ortho_core.jpg" and not (root / MAP / name).is_file():
            continue
        paths.append(MAP / name)
    for path in paths:
        if not (root / path).is_file():
            raise FileNotFoundError(path)
    return paths


def main() -> None:
    build = ROOT / "tmp" / "sunum-pyi"
    build.mkdir(parents=True, exist_ok=True)
    files = assets(ROOT)
    command = [
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--onefile", "--console",
        "--noupx", "--name", "SuperNova_Sunum", "--distpath", str(OUTPUT),
        "--workpath", str(build / "work"), "--specpath", str(build), "--paths", str(ROOT),
        "--exclude-module", "serial", "--exclude-module", "imu_web", "--exclude-module", "ukb_config",
    ]
    for path in files:
        command.extend(["--add-data", f"{ROOT / path}{os.pathsep}{path.parent}"])
    command.append(str(ROOT / "scripts" / "sunum_baslat.py"))
    env = dict(os.environ, PYINSTALLER_CONFIG_DIR=str(build / "cache"))
    subprocess.run(command, cwd=ROOT, env=env, check=True)


if __name__ == "__main__":
    main()
