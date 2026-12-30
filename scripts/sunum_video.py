"""Capture a silent H.264 fallback directly from the offline simulator."""
from __future__ import annotations

import argparse
import base64
from pathlib import Path
import subprocess
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from sim_server import create_sim_server

SHOTS = (("A", 5), ("B", 4), ("E", 4), ("C", 3), ("follow", 9), ("fpv", 5), ("wing", 8), ("D", 4))
FPS = 30


def capture(url, preview):
    out = ROOT / "tmp" / "sunum-video"
    out.mkdir(parents=True, exist_ok=True)
    target = ROOT / "deliverables/Sunum_1030/SuperNova_Ucus.mp4"
    target.parent.mkdir(parents=True, exist_ok=True)
    width = 960 if preview else 1920
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=[
            "--use-gl=angle", "--use-angle=d3d11", "--force-high-performance-gpu",
        ])
        page = browser.new_page(viewport={"width": width, "height": int(width * 9 / 16)})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))

        def local(route):
            if route.request.url == url:
                route.fulfill(content_type="text/html", body=(
                    "<style>body{margin:0}canvas{display:block;width:100vw;height:100vh}</style><canvas></canvas>"
                ))
            elif route.request.url.startswith(url):
                route.continue_()
            else:
                errors.append(route.request.url)
                route.abort()

        page.route("**/*", local)
        page.goto(url)
        page.evaluate(Path(__file__).with_suffix(".js").read_text(encoding="utf-8"))
        page.wait_for_load_state("networkidle")
        encoder = None
        if not preview:
            encoder = subprocess.Popen([
                "ffmpeg", "-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", str(FPS),
                "-vcodec", "mjpeg", "-i", "-", "-an", "-c:v", "libx264", "-preset", "fast",
                "-vf", "scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p",
                "-colorspace", "bt709", "-color_trc", "bt709", "-color_primaries", "bt709", "-color_range", "tv",
                "-crf", "18", "-movflags", "+faststart", str(out / "capture.mp4"),
            ], stdin=subprocess.PIPE)
        try:
            elapsed, flight = 0, 0
            for shot, duration in SHOTS:
                airborne = shot in ("follow", "fpv", "wing")
                frames = FPS * duration
                print(shot, elapsed, flush=True)
                for i in ([frames // 2] if preview else range(frames)):
                    jpeg = base64.b64decode(page.evaluate("cfg => window.captureFrame(cfg)", {
                        "shot": shot, "u": i / (frames - 1), "seconds": elapsed + i / FPS,
                        "flightTime": flight + i / FPS if airborne else None,
                    }))
                    if errors:
                        raise RuntimeError(errors)
                    if i == frames // 2:
                        (out / f"{shot}.jpg").write_bytes(jpeg)
                    if encoder:
                        encoder.stdin.write(jpeg)
                elapsed += duration
                if airborne:
                    flight += duration
        finally:
            browser.close()
            if encoder:
                encoder.stdin.close()
                if encoder.wait() != 0:
                    raise RuntimeError("ffmpeg")
        if not preview:
            (out / "capture.mp4").replace(target)
            print(target, elapsed, "s")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true")
    args = parser.parse_args()
    with create_sim_server(host="127.0.0.1", port=0) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            capture(f"http://127.0.0.1:{server.server_port}/", args.preview)
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
