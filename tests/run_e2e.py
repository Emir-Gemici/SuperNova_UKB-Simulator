r"""Unified E2E Test Runner for SuperNova V-Tail 3D Flight Simulator.

Usage:
  python O:\SuperNova\tests\run_e2e.py --mode selfcheck --json O:\SuperNova\tests\selfcheck_report.json
  python O:\SuperNova\tests\run_e2e.py --mode full --tier all --json O:\SuperNova\tests\full_report.json
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import py_compile
import re
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Any

TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

import e2e_lib


_MJS_TEST_RE = re.compile(r"""^\s*test\(\s*['"]\[(T\d)[^'"]*\]""", re.MULTILINE)
_PY_TEST_RE = re.compile(r"""^\s*def\s+(test_(T\d)_[A-Za-z0-9_]+)\s*\(""", re.MULTILINE)
_PERF_RE = re.compile(r"WebGL2 RAF\s+([\d.]+)\s+FPS,\s+max gap\s+([\d.]+)\s+ms(?:\s*\|\s*(.+))?")


def discover_test_counts() -> dict[str, Any]:
    """Count genuine tests across all 4 suites broken down by Tier 1..4."""
    by_suite: dict[str, dict[str, int]] = {}
    totals = {"T1": 0, "T2": 0, "T3": 0, "T4": 0, "total": 0}

    for py_name in ("test_server_api.py", "test_browser_e2e.py"):
        p = TESTS_DIR / py_name
        counts = {"T1": 0, "T2": 0, "T3": 0, "T4": 0, "total": 0}
        if p.is_file():
            txt = p.read_text(encoding="utf-8", errors="replace")
            for m in _PY_TEST_RE.finditer(txt):
                t = m.group(2)
                if t in counts:
                    counts[t] += 1
                    counts["total"] += 1
        by_suite[py_name] = counts
        for k in totals:
            totals[k] += counts[k]

    for mjs_name in ("test_physics_e2e.mjs", "test_scenarios_e2e.mjs"):
        p = TESTS_DIR / mjs_name
        counts = {"T1": 0, "T2": 0, "T3": 0, "T4": 0, "total": 0}
        if p.is_file():
            txt = p.read_text(encoding="utf-8", errors="replace")
            for m in _MJS_TEST_RE.finditer(txt):
                t = m.group(1)
                if t in counts:
                    counts[t] += 1
                    counts["total"] += 1
        by_suite[mjs_name] = counts
        for k in totals:
            totals[k] += counts[k]

    return {"by_suite": by_suite, "totals": totals}


def _run_py_unittest(
    script_name: str,
    tier: str,
    base_url: str | None,
    baseline_only: bool,
    gpu_mode: str | None = None,
    headed: bool = False,
) -> dict[str, Any]:
    env = os.environ.copy()
    env["SUPERNOVA_E2E_TIER"] = tier
    env["PYTHONIOENCODING"] = "utf-8"
    if gpu_mode:
        env["SUPERNOVA_E2E_GPU"] = gpu_mode
    if headed:
        env["SUPERNOVA_HEADED"] = "1"
    if base_url:
        env["SUPERNOVA_BASE_URL"] = base_url
    else:
        env.pop("SUPERNOVA_BASE_URL", None)
    if baseline_only:
        env["SUPERNOVA_BASELINE_ONLY"] = "1"
    else:
        env.pop("SUPERNOVA_BASELINE_ONLY", None)

    cmd = [sys.executable, str(TESTS_DIR / script_name), "-v"]
    proc = subprocess.run(
        cmd,
        cwd=str(e2e_lib.ROOT_DIR),
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        timeout=420,
    )
    combined = (proc.stdout or "") + "\n" + (proc.stderr or "")

    ran_m = re.search(r"Ran\s+(\d+)\s+test", combined)
    ran = int(ran_m.group(1)) if ran_m else 0
    skipped_m = re.search(r"skipped=(\d+)", combined)
    skipped = int(skipped_m.group(1)) if skipped_m else 0
    failed_m = re.search(r"failures=(\d+)", combined)
    failures = int(failed_m.group(1)) if failed_m else 0
    errors_m = re.search(r"errors=(\d+)", combined)
    errors = int(errors_m.group(1)) if errors_m else 0
    passed = max(0, ran - skipped - failures - errors)

    result: dict[str, Any] = {
        "suite": script_name,
        "ok": proc.returncode == 0,
        "returncode": proc.returncode,
        "ran": ran,
        "passed": passed,
        "skipped": skipped,
        "failed": failures + errors,
        "output_tail": "\n".join(combined.strip().splitlines()[-25:]),
    }
    perf_m = _PERF_RE.search(combined)
    if perf_m:
        result["perf"] = {
            "webgl2_fps": float(perf_m.group(1)),
            "max_frame_gap_ms": float(perf_m.group(2)),
            "unmasked_renderer": (perf_m.group(3) or "").strip(),
        }
    return result


def _run_node_suite(script_name: str, tier: str, exclude_scen_import: bool = False) -> dict[str, Any]:
    cmd = ["node", "--test", "--test-isolation=none", "--test-reporter=tap"]
    if tier != "all":
        cmd.append(f"--test-name-pattern=^\\[T{tier}")
    cmd.append(str(TESTS_DIR / script_name))

    env = os.environ.copy()
    if exclude_scen_import:
        env["SUPERNOVA_SKIP_M3_SCENARIO_FILE"] = "1"
    else:
        env.pop("SUPERNOVA_SKIP_M3_SCENARIO_FILE", None)

    proc = subprocess.run(cmd, cwd=str(e2e_lib.ROOT_DIR), capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=120)
    out = (proc.stdout or "") + "\n" + (proc.stderr or "")

    ok_lines = re.findall(r"^ok \d+ - \[T\d.*$", out, re.MULTILINE)
    skipped = sum(1 for ln in ok_lines if "# SKIP" in ln)
    passed = len(ok_lines) - skipped
    failed_tests = re.findall(r"^not ok \d+ - (\[T\d[^\]]*\][^\n]*)", out, re.MULTILINE)
    failed = len(failed_tests)
    ran = passed + skipped + failed

    return {
        "suite": script_name,
        "ok": proc.returncode == 0 and failed == 0,
        "returncode": proc.returncode,
        "ran": ran,
        "passed": passed,
        "skipped": skipped,
        "failed": failed,
        "failed_tests": failed_tests,
        "output_tail": "\n".join(out.strip().splitlines()[-25:]),
    }


def _run_static_checks() -> dict[str, Any]:
    errors: list[str] = []

    # 1. Python compilation
    py_targets = [e2e_lib.IMU_WEB_PATH] + sorted(TESTS_DIR.glob("*.py"))
    for p in py_targets:
        try:
            py_compile.compile(str(p), doraise=True)
        except Exception as exc:
            errors.append(f"py_compile failed for {p}: {exc}")

    # 2. Node syntax checks on tests/*.mjs and any existing sim/*.js|*.mjs
    js_targets = sorted(TESTS_DIR.glob("*.mjs"))
    if e2e_lib.SIM_DIR.is_dir():
        js_targets.extend(sorted(p for p in e2e_lib.SIM_DIR.iterdir() if p.suffix in {".js", ".mjs"}))
    for p in js_targets:
        res = subprocess.run(
            ["node", "--check", str(p)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
        )
        if res.returncode != 0:
            errors.append(f"node --check failed for {p}: {res.stderr.strip()}")

    # 3. plainFlightController protection
    pfc = e2e_lib.check_plain_flight_controller_protection()
    if not pfc["ok"]:
        errors.extend(pfc["errors"])

    # 4. Zero-CDN scan
    scan_targets = [e2e_lib.IMU_WEB_PATH] + sorted(TESTS_DIR.glob("*"))
    if e2e_lib.SIM_DIR.is_dir():
        scan_targets.extend(sorted(e2e_lib.SIM_DIR.glob("*")))
    cdn_violations = e2e_lib.scan_external_urls([p for p in scan_targets if p.suffix in {".py", ".js", ".mjs", ".css", ".html"}])
    if cdn_violations:
        errors.append(f"External URL violations: {cdn_violations}")

    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "py_checked": len(py_targets),
        "js_checked": len(js_targets),
        "pfc_tracked_files": pfc.get("tracked_count", 0),
        "cdn_violations": len(cdn_violations),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="SuperNova V-Tail 3D Flight Simulator E2E Runner")
    parser.add_argument("--tier", choices=["1", "2", "3", "4", "all"], default="all")
    parser.add_argument("--mode", choices=["selfcheck", "full"], default="full")
    parser.add_argument("--json", dest="json_path", default=None, help="Write structured JSON report to path")
    parser.add_argument("--port", type=int, default=0, help="Target existing server port (>0) or 0 for isolated server")
    parser.add_argument("--gpu", choices=["auto", "hardware", "swiftshader"], default="auto", help="WebGL2 GPU backend selection")
    parser.add_argument("--headed", action="store_true", help="Launch Chromium headed instead of headless")
    parser.add_argument("--keep-going", action="store_true", help="Run all eligible suites even after a failure")
    args = parser.parse_args(argv)

    base_url = f"http://127.0.0.1:{args.port}" if args.port > 0 else None
    readiness = e2e_lib.probe_workspace_readiness()
    discovered = discover_test_counts()
    static_res = _run_static_checks()
    pw_probe = e2e_lib.check_playwright_webgl2(gpu_mode=args.gpu)

    suites: list[dict[str, Any]] = []
    overall_ok = bool(static_res["ok"])

    if args.mode == "full" and not readiness["all_ready"]:
        overall_ok = False

    run_server = args.tier in ("1", "2", "all")
    run_physics = args.tier in ("1", "2", "3", "all")
    run_scenarios = args.tier in ("1", "2", "3", "all")
    run_browser = True  # Browser suite covers T1, T2, T3, and T4

    # 1. Server & API suite
    if run_server and (overall_ok or args.keep_going):
        baseline_only = args.mode == "selfcheck" and not readiness["m3"]["ready"]
        res = _run_py_unittest(
            "test_server_api.py",
            args.tier,
            base_url,
            baseline_only=baseline_only,
            gpu_mode=args.gpu,
            headed=args.headed,
        )
        suites.append(res)
        if not res["ok"]:
            overall_ok = False

    # 2. Physics Node suite
    if run_physics and (overall_ok or args.keep_going):
        if readiness["m1"]["ready"]:
            res = _run_node_suite("test_physics_e2e.mjs", args.tier)
            suites.append(res)
            if not res["ok"]:
                overall_ok = False
        else:
            suites.append({"suite": "test_physics_e2e.mjs", "status": "AWAITING_M1", "ok": args.mode == "selfcheck", "ran": 0, "passed": 0, "skipped": 0, "failed": 0})
            if args.mode == "full":
                overall_ok = False

    # 3. Scenarios & Renderer Node suite
    if run_scenarios and (overall_ok or args.keep_going):
        if readiness["m1"]["ready"] and readiness["m2"]["ready"]:
            exclude_m3 = args.mode == "selfcheck" and not (e2e_lib.SIM_DIR / "sim_scenarios.js").is_file()
            res = _run_node_suite("test_scenarios_e2e.mjs", args.tier, exclude_scen_import=exclude_m3)
            suites.append(res)
            if not res["ok"]:
                overall_ok = False
        else:
            suites.append({"suite": "test_scenarios_e2e.mjs", "status": "AWAITING_M1_M2", "ok": args.mode == "selfcheck", "ran": 0, "passed": 0, "skipped": 0, "failed": 0})
            if args.mode == "full":
                overall_ok = False

    # 4. Browser WebGL2 E2E suite
    if run_browser and not pw_probe.get("ok"):
        count = discovered["by_suite"]["test_browser_e2e.py"]["total" if args.tier == "all" else f"T{args.tier}"]
        suites.append({
            "suite": "test_browser_e2e.py", "status": "BLOCKED_PLAYWRIGHT",
            "ok": False, "ran": 0, "passed": 0, "failed": 0, "skipped": 0,
            "not_run": count, "error": pw_probe.get("error"),
        })
        overall_ok = False
    elif run_browser and (overall_ok or args.keep_going):
        if readiness["all_ready"]:
            res = _run_py_unittest(
                "test_browser_e2e.py",
                args.tier,
                base_url,
                baseline_only=False,
                gpu_mode=args.gpu,
                headed=args.headed,
            )
            suites.append(res)
            if not res["ok"]:
                overall_ok = False
        else:
            suites.append({
                "suite": "test_browser_e2e.py",
                "status": "AWAITING_M3_INTEGRATION",
                "ok": args.mode == "selfcheck",
                "ran": 0,
                "passed": 0,
                "skipped": discovered["by_suite"]["test_browser_e2e.py"]["total"],
                "failed": 0,
            })
            if args.mode == "full":
                overall_ok = False

    expected = discovered["totals"]["total" if args.tier == "all" else f"T{args.tier}"]
    totals = {key: sum(s[key] for s in suites) for key in ("ran", "passed", "failed", "skipped")}
    totals["not_run"] = expected - totals["ran"]
    if args.mode == "full" and totals["passed"] != expected:
        overall_ok = False
    exit_code = 0 if overall_ok else 1
    report = {
        "timestamp_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mode": args.mode,
        "tier": args.tier,
        "gpu_mode": args.gpu,
        "exit_code": exit_code,
        "readiness": readiness,
        "static_checks": static_res,
        "playwright_probe": pw_probe,
        "discovered_counts": discovered,
        "totals": totals,
        "suites": suites,
    }

    if args.json_path:
        jp = Path(args.json_path)
        jp.parent.mkdir(parents=True, exist_ok=True)
        jp.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

    # Human-readable console summary
    print("=" * 72)
    print(f"SuperNova V-Tail E2E Runner | mode={args.mode} | tier={args.tier} | exit={exit_code}")
    print("-" * 72)
    print("Milestone Readiness:")
    print(f"  M1 (sim_physics.js)          : {readiness['m1']['status']}")
    print(f"  M2 (sim_renderer.js core)    : {readiness['m2']['status']}")
    print(f"  M2 Follow-up (geom/lock-on)  : {readiness['m2']['followup_status']}")
    print(f"  M3 (scenarios/ui/css/imu_web): {readiness['m3']['status']}")
    print("-" * 72)
    t = discovered["totals"]
    print(f"Discovered Tests: T1={t['T1']} T2={t['T2']} T3={t['T3']} T4={t['T4']} | TOTAL={t['total']}")
    print(f"Static Checks   : ok={static_res['ok']} py={static_res['py_checked']} js={static_res['js_checked']} cdn_violations={static_res['cdn_violations']}")
    if static_res["errors"]:
        for err in static_res["errors"]:
            print(f"  [STATIC ERROR] {err}")
    gl_info = pw_probe.get("webgl2") or {}
    unmasked = gl_info.get("unmaskedRenderer") or gl_info.get("renderer") or pw_probe.get("error", "child")
    print(f"Playwright GL2  : ok={pw_probe.get('ok')} gpu={args.gpu} renderer={unmasked}")
    print("-" * 72)
    for s in suites:
        status_tag = s.get("status", "PASS" if s["ok"] else "FAIL")
        print(f"  {s['suite']:26s} | {status_tag:22s} | ran={s['ran']:3d} pass={s['passed']:3d} fail={s['failed']:2d} skip={s['skipped']:2d}")
        if s.get("perf"):
            p = s["perf"]
            print(f"    WebGL2 RAF: {p['webgl2_fps']:.1f} FPS | max gap {p['max_frame_gap_ms']:.1f} ms | {p.get('unmasked_renderer', '')}")
        if not s["ok"] and s.get("output_tail"):
            print("    --- output tail ---")
            for ln in s["output_tail"].splitlines():
                print(f"    {ln}")
    print(f"Executed {totals['ran']}/{expected} | passed={totals['passed']} | failed={totals['failed']} | not run={totals['not_run']}")
    print("=" * 72)

    return exit_code


if __name__ == "__main__":
    sys.exit(main())
