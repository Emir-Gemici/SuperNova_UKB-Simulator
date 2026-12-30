"""Exercise the real presentation server and browser, optionally from the frozen EXE."""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def verify(url: str, args: argparse.Namespace) -> None:
    errors = []
    out = ROOT / "tmp" / "sunum-check"
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            headless=True, channel=args.channel,
            args=["--use-gl=angle", "--use-angle=d3d11", "--force-high-performance-gpu"],
        )
        page = browser.new_page(viewport={"width": args.width, "height": args.height})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda e: errors.append(e.text) if e.type == "error" else None)
        page.on("response", lambda r: errors.append(f"{r.status} {r.url}") if r.status >= 400 else None)
        origin = urlsplit(url).netloc

        def local_only(route):
            if urlsplit(route.request.url).netloc == origin:
                route.continue_()
            else:
                errors.append(route.request.url)
                route.abort()

        page.route("**/*", local_only)
        try:
            page.goto(url)
            page.wait_for_selector('#simTour [data-campus-view="A"][aria-pressed="true"]', timeout=45000)
            page.wait_for_load_state("networkidle")
            assert page.locator("#simMap").input_value() == "rte_kulliyesi"
            assert page.locator("#simMapNotice").is_hidden()
            assert page.locator("#simMapAttribution").is_visible()
            print("GPU", page.locator("#simGpu").inner_text(), flush=True)
            for key in "ABECD":
                button = page.locator(f'[data-campus-view="{key}"]')
                button.click()
                assert button.get_attribute("aria-pressed") == "true"
                page.wait_for_timeout(350)
                page.screenshot(path=out / f"{key}.png")
            page.locator("#simShowFull").click()
            page.locator("#secSim:fullscreen").wait_for()
            assert page.evaluate("document.fullscreenElement?.id") == "secSim"
            page.locator("#simShowFull").click()
            page.locator("#secSim:fullscreen").wait_for(state="detached")
            assert page.evaluate("document.fullscreenElement === null")
            page.locator("#simDemoFlight").click()
            page.locator("#speed").filter(has_text=re.compile(r"^[1-9]\d+")).wait_for()
            start = page.evaluate("window.__supernovaSim.getDebugState().tickIndex")
            assert page.locator("#simStart").input_value() == "airborne"
            assert page.evaluate("window.__supernovaSim.getRteTimeOfDay()") == page.locator("#simRteTimeOfDay").input_value()
            assert page.locator('[data-camera="chase"]').get_attribute("aria-pressed") == "true"
            for i in range(args.seconds):
                page.wait_for_timeout(1000)
                values = page.evaluate("""() => ({
                  tick: window.__supernovaSim.getDebugState().tickIndex,
                  speed: +document.querySelector('#speed').value, alt: +document.querySelector('#alt').value,
                  status: document.querySelector('#simDamageStatus')?.textContent,
                  fps: window.__supernovaSim.getRendererMetrics().perfStats?.fps
                })""")
                print(json.dumps(values, ensure_ascii=True), flush=True)
                assert values["tick"] > start and values["speed"] > 5 and values["alt"] > 1
                start = values["tick"]
                if i == 0:
                    page.screenshot(path=out / "flight.png")
                if i == 2:
                    page.keyboard.press("3")
                    assert page.evaluate("window.__supernovaSim.getDebugState().camera") == "fpv"
                if i == 3:
                    page.screenshot(path=out / "fpv.png")
                    page.keyboard.press("2")
            page.locator("#simAutoTour").click()
            page.locator("#simTourStatus").filter(has_text="Sanal pilot").wait_for()
            page.wait_for_timeout(5000)
            page.screenshot(path=out / "tour.png")
            if args.full_tour:
                page.wait_for_selector('[data-campus-view="A"][aria-pressed="true"]', timeout=95000)
                assert page.locator("#simStart").input_value() == "runway"
                assert page.locator("#simAutoTour").get_attribute("aria-pressed") == "false"
            else:
                page.keyboard.press("a")
                assert page.locator("#simAutoTour").get_attribute("aria-pressed") == "false"
            page.locator("#simShowAll").click()
            page.select_option("#simStart", "runway")
            page.locator('[data-campus-view="A"]').click()
            page.select_option("#simMap", "modern")
            assert page.locator("#simTour").is_hidden()
            assert page.locator("#simMapAttribution").is_hidden()
            page.wait_for_timeout(400)
            page.screenshot(path=out / "modern.png")
            assert not errors, errors
        except Exception:
            print("Errors", errors, "Notice", page.locator("#simMapNotice").all_text_contents())
            page.screenshot(path=out / "failure.png")
            raise
        finally:
            browser.close()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", type=Path)
    parser.add_argument("--channel")
    parser.add_argument("--width", type=int, default=1600)
    parser.add_argument("--height", type=int, default=900)
    parser.add_argument("--seconds", type=int, default=6)
    parser.add_argument("--full-tour", action="store_true")
    args = parser.parse_args()
    command = [str(args.exe.resolve())] if args.exe else [sys.executable, str(ROOT / "scripts/sunum_baslat.py")]
    with tempfile.TemporaryDirectory(prefix="SuperNova-test-") as work:
        with subprocess.Popen([*command, "--no-browser"], cwd=work, stdout=subprocess.PIPE,
                              stdin=subprocess.PIPE, text=True) as proc:
            try:
                url = proc.stdout.readline().strip()
                assert url.startswith("http://127.0.0.1:") and url.endswith("/?sunum=1"), url
                verify(url, args)
            finally:
                proc.communicate(input="\n", timeout=20)
            assert proc.returncode == 0, proc.returncode
    print("Sunum OK")


if __name__ == "__main__":
    main()
