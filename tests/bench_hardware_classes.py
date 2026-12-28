"""Hardware-class WebGL2 FPS, 60 Hz clock-drift, input-latency & dual-client isolation benchmark.

Runs strictly against a freshly built and extracted standalone civil archive
(`civil_dist.py` -> `sim_server.py --port 0`, pyserial blocked) in a temporary directory.
Pre-declared thresholds are recorded BEFORE execution; unmeasured hardware/field classes
are reported explicitly as OPEN without fabricating data.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import statistics
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any

TESTS_DIR = Path(__file__).resolve().parent
ROOT_DIR = TESTS_DIR.parent
for p in (str(TESTS_DIR), str(ROOT_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import civil_dist
import e2e_lib

# Pre-declared usage-motivated thresholds recorded BEFORE running benchmarks.
PREDECLARED_THRESHOLDS: dict[str, dict[str, Any]] = {
    "hardware_d3d11": {
        "p50_fps_min": 55.0,
        "p95_frame_ms_max": 25.0,
        "max_gap_ms_max": 60.0,
        "abs_clock_drift_ms_max": 100.0,
        "input_latency_p95_ms_max": 40.0,
        "gl_error_eq": 0,
        "console_errors_eq": 0,
        "external_requests_eq": 0,
    },
    "software_swiftshader": {
        "p50_fps_min": 20.0,
        "max_gap_ms_max": 300.0,
        "abs_clock_drift_ms_max": 300.0,
        "input_latency_p95_ms_max": 120.0,
        "gl_error_eq": 0,
        "console_errors_eq": 0,
        "external_requests_eq": 0,
    },
}

OPEN_TARGET_CLASSES: dict[str, dict[str, Any]] = {
    "low_power_igpu_laptop": {
        "status": "OPEN",
        "predeclared_target": {"quality": "simple", "p50_fps_min": 30.0, "max_gap_ms_max": 80.0, "gl_error_eq": 0},
        "reason": "Bu makinede yalnizca harici RTX 5080 D3D11 ve CPU SwiftShader siniflari olculdu; dusuk guclu iGPU dizustu olcumu aciktir.",
    },
    "mobile_tablet_browser": {
        "status": "OPEN",
        "predeclared_target": {"quality": "simple", "p50_fps_min": 30.0, "max_gap_ms_max": 80.0, "gl_error_eq": 0},
        "reason": "Mobil/tablet tarayici ve dokunmatik/oyun kolu sinifi ayri fiziksel cihazda olculmedi.",
    },
    "physical_second_lan_host": {
        "status": "OPEN",
        "predeclared_target": {"second_host_http_200": True, "firewall_8765_tcp": True, "zero_cross_client_leak": True},
        "reason": "Ayni makinede cift tarayici baglami (same_host_dual_client) dogrulandi; ikinci fiziksel LAN bilgisayari aciktir.",
    },
    "physical_rc_gamepad_usb_latency": {
        "status": "OPEN",
        "predeclared_target": {"end_to_end_ms_max": 60.0},
        "reason": "Sentetik DOM-tus -> sim.setInput gecikmesi olculdu; fiziksel USB/SBUS kumanda-ekran gecikmesi aciktir.",
    },
    "human_instructor_pilot_study": {
        "status": "OPEN",
        "predeclared_target": {"civil_lessons_evaluated": 12, "predeclared_rubric": "VALIDATION_REPORT.md"},
        "reason": "Insan egitmen ve ogrenci pilot gozlem oturumlari henuz yurutulmedi.",
    },
}

_SIM_ONLY_BOOTSTRAP = r"""
import importlib.abc, json, os, sys, threading

class _BlockHardwareImports(importlib.abc.MetaPathFinder):
    _BLOCKED = frozenset({"serial", "ukb_config", "imu_web"})
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split(".", 1)[0] in self._BLOCKED:
            raise ModuleNotFoundError(f"Blocked in civil benchmark: {fullname}")
        return None

sys.meta_path.insert(0, _BlockHardwareImports())
root_dir = os.path.abspath(sys.argv[1])
sys.path = [root_dir] + [p for p in sys.path if p and os.path.abspath(p) != root_dir]

import sim_server

srv = sim_server.create_sim_server(host="127.0.0.1", port=0, sim_dir=os.path.join(root_dir, "sim"))
bind_host, bind_port = srv.server_address[:2]
print("READY:" + json.dumps({"host": bind_host, "port": int(bind_port)}), flush=True)
t = threading.Thread(target=srv.serve_forever, daemon=True)
t.start()
for _line in sys.stdin:
    break
srv.shutdown()
srv.server_close()
"""


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = (len(ordered) - 1) * (pct / 100.0)
    lo = int(math.floor(idx))
    hi = min(len(ordered) - 1, lo + 1)
    frac = idx - lo
    return ordered[lo] * (1.0 - frac) + ordered[hi] * frac


def _start_extracted_server(extract_dir: Path) -> tuple[subprocess.Popen, str, int]:
    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    proc = subprocess.Popen(
        [sys.executable, "-B", "-u", "-c", _SIM_ONLY_BOOTSTRAP, str(extract_dir)],
        cwd=str(extract_dir),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    assert proc.stdout is not None
    line = proc.stdout.readline().strip()
    if not line.startswith("READY:"):
        err = proc.stderr.read() if proc.stderr else ""
        proc.kill()
        raise RuntimeError(f"Extracted sim_server failed to start: {line!r} | {err!r}")
    info = json.loads(line.split("READY:", 1)[1])
    port = int(info["port"])
    return proc, f"http://127.0.0.1:{port}", port


def _stop_server(proc: subprocess.Popen) -> None:
    try:
        if proc.stdin:
            proc.stdin.write("stop\n")
            proc.stdin.flush()
            proc.stdin.close()
    except OSError:
        pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)
    for s in (proc.stdout, proc.stderr):
        if s:
            try:
                s.close()
            except OSError:
                pass


def _measure_single_config(
    playwright: Any,
    base_url: str,
    gpu_class: str,
    chromium_args: list[str],
    quality: str,
    duration_ms: int = 3000,
    width: int = 1280,
    height: int = 800,
    dpr: float = 1.0,
    warmup_ms: int = 500,
    map_name: str = "modern",
    run_index: int = 1,
) -> dict[str, Any]:
    launch_args = list(chromium_args) + [f"--window-size={width},{height}"]
    browser = playwright.chromium.launch(headless=True, args=launch_args)
    try:
        context = browser.new_context(
            viewport={"width": width, "height": height},
            device_scale_factor=dpr,
        )
        # Pre-seed stale 'rc' source in localStorage to verify simOnlyMode rejects it cleanly.
        context.add_init_script("localStorage.setItem('supernova_input_source', 'rc');")
        page = context.new_page()

        console_errors: list[str] = []
        page_errors: list[str] = []
        failed_requests: list[str] = []
        external_requests: list[str] = []
        forbidden_endpoints: list[str] = []

        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on("requestfailed", lambda req: failed_requests.append(req.url))

        def _on_request(req: Any) -> None:
            url = str(req.url)
            if not (url.startswith(base_url) or url.startswith("data:") or url.startswith("blob:")):
                external_requests.append(url)
            if "/data" in url or "/ukb_config" in url or "ukb_rc_ui.js" in url:
                forbidden_endpoints.append(url)

        page.on("request", _on_request)
        page.goto(base_url + "/", wait_until="networkidle", timeout=20000)
        page.wait_for_selector("#simGlCanvas", timeout=10000)

        # Configure map, quality and civil landing lesson.
        page.locator("#simMap").select_option(map_name)
        page.locator("#simGraphics").select_option(quality)
        page.locator("#simLesson").select_option("landing")
        page.wait_for_timeout(max(0, warmup_ms))

        sample = page.evaluate(
            """async (durationMs) => {
                const { VTailFlightSim } = await import('/sim/sim_physics.js');
                const origStep = VTailFlightSim.prototype.step;
                const origSetInput = VTailFlightSim.prototype.setInput;
                let stepCount = 0;
                let lastRoll = 0;
                let latencyStart = null;
                let latencyResolve = null;

                VTailFlightSim.prototype.step = function(...args) {
                    stepCount++;
                    return origStep.apply(this, args);
                };
                VTailFlightSim.prototype.setInput = function(inp, ...rest) {
                    const rollVal = inp ? Number(inp.roll) || 0 : 0;
                    lastRoll = rollVal;
                    if (latencyStart !== null && rollVal > 0.005) {
                        const dtMs = performance.now() - latencyStart;
                        latencyStart = null;
                        const fn = latencyResolve;
                        latencyResolve = null;
                        if (fn) fn(dtMs);
                    }
                    return origSetInput.apply(this, [inp, ...rest]);
                };

                try {
                    // 1) Measure RAF frame deltas + fixed-step 60 Hz clock drift over durationMs.
                    const deltas = [];
                    stepCount = 0;
                    const t0 = performance.now();
                    let prev = t0;
                    await new Promise((resolve) => {
                        function onFrame(now) {
                            deltas.push(now - prev);
                            prev = now;
                            if (now - t0 >= durationMs) {
                                resolve();
                            } else {
                                requestAnimationFrame(onFrame);
                            }
                        }
                        requestAnimationFrame(onFrame);
                    });
                    const wallElapsedMs = prev - t0;
                    const measuredSteps = stepCount;

                    // 2) Warm up one-time lazy AudioContext on first flight key, then measure
                    //    10 steady-state DOM keydown ('KeyD') -> sim.setInput(roll > 0.005) trials.
                    const stage = document.querySelector('.sim-stage');
                    stage?.focus({ preventScroll: true });
                    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', bubbles: true }));
                    await new Promise(r => setTimeout(r, 60));
                    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD', bubbles: true }));
                    await new Promise(r => setTimeout(r, 200));

                    const latencies = [];
                    for (let i = 0; i < 10; i++) {
                        const waitStart = performance.now();
                        while (Math.abs(lastRoll) > 0.002 && performance.now() - waitStart < 300) {
                            await new Promise(r => setTimeout(r, 15));
                        }
                        await new Promise(r => setTimeout(r, 20));
                        const lat = await new Promise((resolve) => {
                            const timer = setTimeout(() => {
                                latencyStart = null;
                                latencyResolve = null;
                                resolve(null);
                            }, 500);
                            latencyResolve = (ms) => {
                                clearTimeout(timer);
                                resolve(ms);
                            };
                            latencyStart = performance.now();
                            window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', bubbles: true }));
                        });
                        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD', bubbles: true }));
                        if (lat !== null) latencies.push(lat);
                    }

                    const glCanvas = document.querySelector('#simGlCanvas');
                    const hudCanvas = document.querySelector('#simHudCanvas');
                    const gl = glCanvas?.getContext('webgl2');
                    const glError = gl ? gl.getError() : -1;
                    return {
                        deltas,
                        wallElapsedMs,
                        measuredSteps,
                        latencies,
                        glError,
                        drawingBufferWidth: glCanvas ? glCanvas.width : 0,
                        drawingBufferHeight: glCanvas ? glCanvas.height : 0,
                        hudWidth: hudCanvas ? hudCanvas.width : 0,
                        hudHeight: hudCanvas ? hudCanvas.height : 0,
                        actualDpr: window.devicePixelRatio || 1,
                        browserVersion: navigator.userAgent || '',
                        gpuName: document.querySelector('#simGpu')?.textContent?.trim() || '',
                        simSourceValue: document.querySelector('#simSource')?.value || '',
                        lessonCount: document.querySelectorAll('#simLesson option').length,
                    };
                } finally {
                    VTailFlightSim.prototype.step = origStep;
                    VTailFlightSim.prototype.setInput = origSetInput;
                }
            }""",
            duration_ms,
        )

        deltas = [float(d) for d in sample["deltas"] if float(d) > 0.0]
        fps_list = [1000.0 / d for d in deltas]
        latencies = [float(x) for x in sample["latencies"]]
        wall_s = float(sample["wallElapsedMs"]) / 1000.0
        sim_s = int(sample["measuredSteps"]) / 60.0
        clock_drift_ms = (sim_s - wall_s) * 1000.0
        effective_hz = int(sample["measuredSteps"]) / max(wall_s, 1e-6)
        n_frames = len(deltas)
        over_16 = sum(1 for d in deltas if d > 16.67)
        over_33 = sum(1 for d in deltas if d > 33.33)
        lat_p50 = round(_percentile(latencies, 50), 2)
        lat_p95 = round(_percentile(latencies, 95), 2)
        lat_max = round(max(latencies) if latencies else 0.0, 2)

        metrics = {
            "run_index": run_index,
            "gpu_class": gpu_class,
            "map": map_name,
            "quality": quality,
            "gpu_name": sample["gpuName"],
            "browser_version": sample["browserVersion"],
            "css_width": width,
            "css_height": height,
            "dpr": float(sample["actualDpr"]),
            "drawing_buffer_width": int(sample["drawingBufferWidth"]),
            "drawing_buffer_height": int(sample["drawingBufferHeight"]),
            "hud_width": int(sample["hudWidth"]),
            "hud_height": int(sample["hudHeight"]),
            "warmup_ms": warmup_ms,
            "duration_ms": duration_ms,
            "frames": n_frames,
            "mean_fps": round(n_frames / max(wall_s, 1e-6), 2),
            "p50_fps": round(_percentile(fps_list, 50), 2),
            "p95_fps": round(_percentile(fps_list, 95), 2),
            "p99_fps": round(_percentile(fps_list, 99), 2),
            "min_fps": round(min(fps_list) if fps_list else 0.0, 2),
            "p50_frame_ms": round(_percentile(deltas, 50), 2),
            "p95_frame_ms": round(_percentile(deltas, 95), 2),
            "p99_frame_ms": round(_percentile(deltas, 99), 2),
            "max_gap_ms": round(max(deltas) if deltas else 0.0, 2),
            "frames_over_16_67ms": over_16,
            "frames_over_16_67ms_pct": round((100.0 * over_16 / n_frames) if n_frames else 0.0, 2),
            "frames_over_33_33ms": over_33,
            "frames_over_33_33ms_pct": round((100.0 * over_33 / n_frames) if n_frames else 0.0, 2),
            "frames_over_33ms": over_33,
            "frames_over_50ms": sum(1 for d in deltas if d > 50.0),
            "wall_elapsed_s": round(wall_s, 4),
            "sim_elapsed_s": round(sim_s, 4),
            "step_count": int(sample["measuredSteps"]),
            "effective_hz": round(effective_hz, 2),
            "clock_drift_ms": round(clock_drift_ms, 2),
            "synthetic_dom_to_setInput_p50_ms": lat_p50,
            "synthetic_dom_to_setInput_p95_ms": lat_p95,
            "synthetic_dom_to_setInput_max_ms": lat_max,
            "input_latency_trials": len(latencies),
            "input_latency_p50_ms": lat_p50,
            "input_latency_p95_ms": lat_p95,
            "input_latency_max_ms": lat_max,
            "gl_error": int(sample["glError"]),
            "stale_rc_sanitized_to_virtual": sample["simSourceValue"] == "virtual",
            "lesson_count": int(sample["lessonCount"]),
            "console_errors": len(console_errors),
            "page_errors": len(page_errors),
            "failed_requests": len(failed_requests),
            "external_requests": len(external_requests),
            "forbidden_endpoints": len(forbidden_endpoints),
        }

        th = PREDECLARED_THRESHOLDS[gpu_class]
        failures: list[str] = []
        if metrics["p50_fps"] < th["p50_fps_min"]:
            failures.append(f"p50_fps={metrics['p50_fps']}<{th['p50_fps_min']}")
        if "p95_frame_ms_max" in th and metrics["p95_frame_ms"] > th["p95_frame_ms_max"]:
            failures.append(f"p95_frame_ms={metrics['p95_frame_ms']}>{th['p95_frame_ms_max']}")
        if metrics["max_gap_ms"] > th["max_gap_ms_max"]:
            failures.append(f"max_gap_ms={metrics['max_gap_ms']}>{th['max_gap_ms_max']}")
        if abs(metrics["clock_drift_ms"]) > th["abs_clock_drift_ms_max"]:
            failures.append(f"|clock_drift_ms|={abs(metrics['clock_drift_ms'])}>{th['abs_clock_drift_ms_max']}")
        if metrics["input_latency_trials"] < 8:
            failures.append(f"input_latency_trials={metrics['input_latency_trials']}<8")
        if metrics["input_latency_p95_ms"] > th["input_latency_p95_ms_max"]:
            failures.append(f"input_latency_p95_ms={metrics['input_latency_p95_ms']}>{th['input_latency_p95_ms_max']}")
        if metrics["gl_error"] != th["gl_error_eq"]:
            failures.append(f"gl_error={metrics['gl_error']}")
        if not metrics["stale_rc_sanitized_to_virtual"]:
            failures.append("stale_rc_not_sanitized")
        if metrics["lesson_count"] != 12:
            failures.append(f"lesson_count={metrics['lesson_count']}!=12")
        if metrics["console_errors"] or metrics["page_errors"] or metrics["failed_requests"] or metrics["external_requests"] or metrics["forbidden_endpoints"]:
            failures.append("runtime_or_network_error")

        metrics["pass"] = len(failures) == 0
        metrics["failures"] = failures
        return metrics
    finally:
        browser.close()


def _verify_dual_client_isolation(playwright: Any, base_url: str) -> dict[str, Any]:
    browser = playwright.chromium.launch(headless=True, args=e2e_lib.PLAYWRIGHT_GPU_HARDWARE_ARGS)
    try:
        ctx_a = browser.new_context(viewport={"width": 1280, "height": 800})
        ctx_b = browser.new_context(viewport={"width": 1280, "height": 800})
        page_a = ctx_a.new_page()
        page_b = ctx_b.new_page()

        errors: list[str] = []
        external: list[str] = []
        forbidden: list[str] = []

        for label, p in (("A", page_a), ("B", page_b)):
            p.on("console", lambda m, lbl=label: errors.append(f"{lbl}:console:{m.text}") if m.type == "error" else None)
            p.on("pageerror", lambda e, lbl=label: errors.append(f"{lbl}:page:{e}"))
            p.on(
                "request",
                lambda req, lbl=label: (
                    external.append(f"{lbl}:{req.url}")
                    if not (str(req.url).startswith(base_url) or str(req.url).startswith("data:") or str(req.url).startswith("blob:"))
                    else None,
                    forbidden.append(f"{lbl}:{req.url}")
                    if ("/data" in str(req.url) or "/ukb_config" in str(req.url) or "ukb_rc_ui.js" in str(req.url))
                    else None,
                ),
            )

        page_a.goto(base_url + "/", wait_until="networkidle", timeout=20000)
        page_b.goto(base_url + "/", wait_until="networkidle", timeout=20000)

        page_a.locator("#simLesson").select_option("landing")
        page_b.locator("#simLesson").select_option("takeoff")
        page_a.evaluate("localStorage.setItem('supernova_dual_probe', 'client_a_only')")
        page_a.wait_for_timeout(1000)

        state_a = page_a.evaluate(
            "() => ({ lesson: document.querySelector('#simLesson')?.value, flightTime: parseFloat(document.querySelector('#flightTime')?.textContent || '0'), probe: localStorage.getItem('supernova_dual_probe') })"
        )
        state_b = page_b.evaluate(
            "() => ({ lesson: document.querySelector('#simLesson')?.value, flightTime: parseFloat(document.querySelector('#flightTime')?.textContent || '0'), probe: localStorage.getItem('supernova_dual_probe') })"
        )

        ok = (
            len(errors) == 0
            and len(external) == 0
            and len(forbidden) == 0
            and state_a["lesson"] == "landing"
            and state_b["lesson"] == "takeoff"
            and state_a["flightTime"] > 0.2
            and state_a["probe"] == "client_a_only"
            and state_b["probe"] is None
        )
        return {
            "scope": "same_host_dual_client",
            "ok": ok,
            "client_a": state_a,
            "client_b": state_b,
            "errors": errors,
            "external_requests": external,
            "forbidden_endpoints": forbidden,
        }
    finally:
        browser.close()


def run_benchmark(
    duration_ms: int = 3000,
    width: int = 1280,
    height: int = 800,
    dpr: float = 1.0,
    warmup_ms: int = 500,
    runs: int = 1,
    map_name: str = "modern",
    qualities: list[str] | None = None,
    gpu_classes: list[str] | None = None,
    skip_dual: bool = False,
) -> dict[str, Any]:
    from playwright.sync_api import sync_playwright

    gpu_arg_map = {
        "hardware_d3d11": e2e_lib.PLAYWRIGHT_GPU_HARDWARE_ARGS,
        "software_swiftshader": e2e_lib.PLAYWRIGHT_GPU_SWIFTSHADER_ARGS,
    }
    selected_qualities = qualities or ["advanced", "simple"]
    selected_gpus = gpu_classes or ["hardware_d3d11", "software_swiftshader"]
    runs = max(1, int(runs))

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        zip_path = tmp_dir / "supernova_civil_bench.zip"
        build_res = civil_dist.build_civil_archive(ROOT_DIR, zip_path)
        ver_res = civil_dist.verify_civil_archive(zip_path)
        if not ver_res["ok"]:
            raise RuntimeError(f"Civil archive failed verification: {ver_res}")

        extract_dir = tmp_dir / "extracted"
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(extract_dir)

        proc, base_url, port = _start_extracted_server(extract_dir)
        try:
            measurements: list[dict[str, Any]] = []
            with sync_playwright() as pw:
                for gpu_class in selected_gpus:
                    args = gpu_arg_map[gpu_class]
                    for quality in selected_qualities:
                        for run_idx in range(1, runs + 1):
                            measurements.append(
                                _measure_single_config(
                                    pw,
                                    base_url,
                                    gpu_class,
                                    args,
                                    quality,
                                    duration_ms=duration_ms,
                                    width=width,
                                    height=height,
                                    dpr=dpr,
                                    warmup_ms=warmup_ms,
                                    map_name=map_name,
                                    run_index=run_idx,
                                )
                            )
                dual_client = (
                    {"scope": "same_host_dual_client", "skipped": True, "ok": True}
                    if skip_dual
                    else _verify_dual_client_isolation(pw, base_url)
                )
        finally:
            _stop_server(proc)

    summary: list[dict[str, Any]] = []
    for gpu_class in selected_gpus:
        for quality in selected_qualities:
            group = [m for m in measurements if m["gpu_class"] == gpu_class and m["quality"] == quality]
            if not group:
                continue
            summary.append({
                "gpu_class": gpu_class,
                "map": map_name,
                "quality": quality,
                "css_width": width,
                "css_height": height,
                "dpr": group[0]["dpr"],
                "runs": len(group),
                "median_mean_fps": round(float(statistics.median(m["mean_fps"] for m in group)), 2),
                "median_p50_fps": round(float(statistics.median(m["p50_fps"] for m in group)), 2),
                "median_p95_frame_ms": round(float(statistics.median(m["p95_frame_ms"] for m in group)), 2),
                "median_p99_frame_ms": round(float(statistics.median(m["p99_frame_ms"] for m in group)), 2),
                "median_max_gap_ms": round(float(statistics.median(m["max_gap_ms"] for m in group)), 2),
                "median_clock_drift_ms": round(float(statistics.median(m["clock_drift_ms"] for m in group)), 2),
                "median_input_latency_p95_ms": round(float(statistics.median(m["input_latency_p95_ms"] for m in group)), 2),
                "all_runs_pass": all(m["pass"] for m in group),
            })

    all_measured_pass = all(m["pass"] for m in measurements) and dual_client["ok"]
    return {
        "engine_version": civil_dist.ENGINE_VERSION,
        "archive": {
            "archiveSha256": build_res["archiveSha256"],
            "treeSha256": build_res["treeSha256"],
            "fileCount": build_res["fileCount"],
        },
        "predeclared_thresholds": PREDECLARED_THRESHOLDS,
        "summary": summary,
        "measurements": measurements,
        "dual_client_isolation": dual_client,
        "open_target_classes": OPEN_TARGET_CLASSES,
        "ok": all_measured_pass,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--duration-ms", type=int, default=3000, help="Steady-state measurement window per config (ms)")
    parser.add_argument("--width", type=int, default=1280, help="Viewport CSS width")
    parser.add_argument("--height", type=int, default=800, help="Viewport CSS height")
    parser.add_argument("--dpr", type=float, default=1.0, help="Device pixel ratio")
    parser.add_argument("--warmup-ms", type=int, default=500, help="Warmup duration before measurement (ms)")
    parser.add_argument("--runs", type=int, default=1, help="Number of runs per (gpu_class, quality) config")
    parser.add_argument("--map", dest="map_name", default="modern", help="Airfield map id")
    parser.add_argument("--qualities", default="advanced,simple", help="Comma-separated graphics qualities")
    parser.add_argument("--gpu-classes", default="hardware_d3d11,software_swiftshader", help="Comma-separated GPU classes")
    parser.add_argument("--skip-dual", action="store_true", help="Skip dual-client isolation check")
    parser.add_argument("--json", dest="json_path", default="", help="Optional output path for JSON report")
    args = parser.parse_args(argv)

    qualities = [q.strip() for q in args.qualities.split(",") if q.strip()]
    gpu_classes = [g.strip() for g in args.gpu_classes.split(",") if g.strip()]
    report = run_benchmark(
        duration_ms=max(1000, args.duration_ms),
        width=max(320, args.width),
        height=max(240, args.height),
        dpr=max(0.5, args.dpr),
        warmup_ms=max(0, args.warmup_ms),
        runs=max(1, args.runs),
        map_name=args.map_name,
        qualities=qualities,
        gpu_classes=gpu_classes,
        skip_dual=args.skip_dual,
    )
    rendered = json.dumps(report, indent=2, ensure_ascii=False)
    if args.json_path:
        out_p = Path(args.json_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
