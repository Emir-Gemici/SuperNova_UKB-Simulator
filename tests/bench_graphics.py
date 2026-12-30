"""Offline WebGL2 benchmark for built-in maps or a local RTE campus. Requires Playwright."""

from __future__ import annotations

import argparse
import json
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from sim_server import create_sim_server


BOOT = """
async builtin => {
  const { VTailRenderer } = await import('/sim/sim_renderer.js');
  const { VTailFlightSim } = await import('/sim/sim_physics.js');
  const { AIRFRAME_TEMPLATES } = await import('/sim/sim_airframe_calc.js');
  const { createRteTerrainContextFromData } = await import('/sim/sim_session.js');
  const canvas = document.querySelector('canvas');
  const r = new VTailRenderer(canvas, null);
  if (!r.glAvailable) throw Error(String(r.glError || 'WebGL2 unavailable'));
  r.setResolutionTarget({width: innerWidth, height: innerHeight});
  const gl = r.gl;
  const start = performance.now();
  const sim = new VTailFlightSim('runway', {...AIRFRAME_TEMPLATES.supernova.params, realismMode:'pilot'});
  if (!builtin) {
    if (!await r.loadRteCampusData()) throw Error(r._rteWarningMsg || 'Missing local RTE data');
    r.setMap('rte_kulliyesi');
    sim.setTerrainContext(createRteTerrainContextFromData(r.getRtePhysicsDataBundle()));
  }
  sim.reset('runway');
  // Count submitted instances independently, including on earlier renderer builds.
  const counters = { instances: 0, triangles: 0 };
  const drawInstances = gl.drawElementsInstanced.bind(gl);
  gl.drawElementsInstanced = (mode, count, type, offset, n) => {
    counters.instances += n;
    counters.triangles += n * count / 3;
    drawInstances(mode, count, type, offset, n);
  };
  window.bench = { r, gl, state: sim.getState(), counters };
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    gpu: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    size: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    loadMs: performance.now() - start, buffers: r.getMetrics().buffers,
    map: builtin ? 'builtin' : r.getRteMapDataDescriptor(),
  };
}
"""

MEASURE = """
async ({quality, camera, warmup, frames, map}) => {
  const {r, gl, state, counters} = window.bench;
  r.setRteTimeOfDay('noon');
  if (!r.setGraphicsQuality(quality)) throw Error('Unknown graphics mode');
  if (map === 'rte_kulliyesi') {
    if (!r.setRteCameraPreset(camera === 'pan' ? 'B' : camera)) throw Error('Unknown campus camera');
  } else {
    r.setMap(map);
    r.setDebugCamera({eye:[0, 7, 118], target:[0, 2, -8], fovDeg: 53});
  }
  const startX = r._debugCamera.eye[0];
  const gaps = [], submit = [], triangles = [], draws = [], instances = [], propTris = [], uploads = [];
  let previous = 0;
  for (let i = -warmup; i < frames; i++) {
    const t = await new Promise(requestAnimationFrame);
    if (camera === 'pan') r._debugCamera.eye[0] = startX + 60 * Math.sin(i * 2 * Math.PI / frames);
    counters.instances = counters.triangles = 0;
    const start = performance.now();
    r.render(state, 1 / 60, { sceneTimeS: 10 });
    if (i >= 0) {
      submit.push(performance.now() - start);
      gaps.push(t - previous);
      const p = r.getMetrics().perfStats;
      triangles.push(p.triangles);
      draws.push(p.drawCalls);
      if (p.visibleInstances !== undefined && p.visibleInstances !== counters.instances) {
        throw Error('Instance counter disagrees with submitted WebGL draws');
      }
      instances.push(counters.instances);
      propTris.push(counters.triangles);
      uploads.push(p.instanceUploadBytes ?? 0);
    }
    previous = t;
  }
  const mean = xs => xs.reduce((a,b) => a + b, 0) / xs.length;
  const p95 = xs => xs.sort((a,b) => a-b)[Math.ceil(xs.length * 0.95) - 1];
  return {map, quality, camera, frames, fps: 1000 / mean(gaps), frameP95Ms: p95(gaps),
    submitP95Ms: p95(submit), meanTriangles: mean(triangles), meanDraws: mean(draws),
    meanInstances: mean(instances), meanPropTriangles: mean(propTris), meanUploadBytes: mean(uploads),
    glError: gl.getError(), contextLost: gl.isContextLost()};
}
"""


def run(args: argparse.Namespace, url: str) -> dict:
    flags = ["--use-gl=angle", f"--use-angle={args.backend}"]
    flags.append("--enable-unsafe-swiftshader" if args.backend == "swiftshader" else "--force-high-performance-gpu")
    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=flags)
        page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)

        def route_local(route):
            req = route.request.url
            if req == url:
                route.fulfill(content_type="text/html", body=(
                    '<style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style><canvas></canvas>'
                ))
            elif args.source_sim and req.startswith(url + "sim/") and req.endswith(".js"):
                route.fulfill(path=args.source_sim / req.rsplit("/", 1)[1], content_type="text/javascript")
            elif req.startswith(url):
                route.continue_()
            else:
                errors.append(f"Unexpected request {req}")
                route.abort()

        page.route("**/*", route_local)
        page.goto(url)
        result = page.evaluate(BOOT, args.builtin)
        page.wait_for_load_state("networkidle")
        if not args.builtin:
            page.wait_for_function("() => !!(bench.r._rteOrthoTex && bench.r._rteSplatTex)")
        scenes = ([(m, c) for m in ("classic", "modern", "valley", "marmara_kulliye") for c in ("runway", "pan")]
                  if args.builtin else [("rte_kulliyesi", c) for c in args.cameras])
        result.update(samples=[], errors=errors, browser=browser.version)
        for quality in args.qualities:
            for map_id, camera in scenes:
                sample = page.evaluate(MEASURE, dict(quality=quality, camera=camera, map=map_id,
                                                    frames=args.frames, warmup=args.warmup))
                if sample["glError"] or sample["contextLost"]:
                    errors.append(f"WebGL error in {quality}/{camera}")
                result["samples"].append(sample)
                if args.screenshots:
                    args.screenshots.mkdir(parents=True, exist_ok=True)
                    prefix = f"{map_id}-" if args.builtin else ""
                    page.screenshot(path=str(args.screenshots / f"{prefix}{quality}-{camera}.png"))
        page.evaluate("bench.r.dispose()")
        browser.close()
        return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", choices=("d3d11", "swiftshader"), default="d3d11" if sys.platform == "win32" else "swiftshader")
    parser.add_argument("--width", type=int, default=1920)
    parser.add_argument("--height", type=int, default=1080)
    parser.add_argument("--frames", type=int, default=120)
    parser.add_argument("--warmup", type=int, default=30)
    parser.add_argument("--builtin", action="store_true", help="Use four included airfields instead of the local RTE data")
    parser.add_argument("--source-sim", type=Path, help="Use JS from another local sim directory for a baseline")
    parser.add_argument("--qualities", nargs="+", choices=("advanced", "simple"), default=["advanced", "simple"])
    parser.add_argument("--cameras", nargs="+", choices=("A", "B", "C", "D", "E", "pan"), default=["A", "B", "C", "pan"])
    parser.add_argument("--screenshots", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if min(args.width, args.height, args.frames, args.warmup) < 1:
        parser.error("Dimensions, frames and warmup must be positive")
    with create_sim_server(host="127.0.0.1", port=0) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            result = run(args, f"http://127.0.0.1:{server.server_port}/")
        finally:
            server.shutdown()
            thread.join()
    report = json.dumps(result, indent=2, allow_nan=False)
    print(report)
    if args.output:
        args.output.write_text(report + "\n", encoding="utf-8")
    return int(bool(result["errors"]))


if __name__ == "__main__":
    raise SystemExit(main())
