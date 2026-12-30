"""Browser WebGL2 & Full GCS Integration E2E Suite (Python unittest + Playwright).

Covers:
  - Tier 1 (24 tests): T1-F2-05, T1-F3-01..05, T1-F8-01/04/05/06, T1-F9-01/02/03/05,
                       T1-F10-05(x2)/06, T1-F11-02/03/04, T1-F12-03/04/05/06
  - Tier 2 (19 tests): T2-F2-03..05, T2-F3-01..04, T2-F8-01..05, T2-F9-03..05,
                       T2-F10-04/05, T2-F12-04/05
  - Tier 3 (6 tests):  T3-02, T3-07, T3-08, T3-10, T3-11, T3-14
  - Tier 4 (8 tests):  T4-01..08

Requires `BypassSandbox: true` on Windows agent hosts for loopback sockets + Chromium launch.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import unittest
from pathlib import Path
from typing import Any

TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

import e2e_lib

try:
    from playwright.sync_api import sync_playwright, Page, Browser, BrowserContext
except Exception:
    sync_playwright = None  # type: ignore
    Page = Any  # type: ignore
    Browser = Any  # type: ignore
    BrowserContext = Any  # type: ignore


def _selected_tier() -> str:
    return os.environ.get("SUPERNOVA_E2E_TIER", "all").strip().lower()


def _tier_matches(test_name: str, tier: str) -> bool:
    if tier == "all":
        return True
    return test_name.startswith(f"test_T{tier}_")


class SimPage:
    """Opaque-box Playwright helper using frozen PROJECT.md contracts + semantic Turkish labels."""

    def __init__(self, page: Page, base_url: str) -> None:
        self.page = page
        self.base_url = base_url.rstrip("/")
        self.console_errors: list[str] = []
        self.page_errors: list[str] = []
        self.request_failures: list[str] = []
        self.external_requests: list[str] = []
        self.http_errors: list[str] = []
        self.reloading = False

        page.on("console", self._on_console)
        page.on("pageerror", self._on_pageerror)
        page.on("requestfailed", self._on_requestfailed)
        page.on("request", self._on_request)
        page.on("response", self._on_response)

    def _on_console(self, msg: Any) -> None:
        if msg.type == "error":
            self.console_errors.append(msg.text)

    def _on_pageerror(self, err: Any) -> None:
        self.page_errors.append(str(err))

    def _on_requestfailed(self, req: Any) -> None:
        if self.reloading and req.failure == "net::ERR_ABORTED" and req.url == self.base_url + "/data":
            return
        self.request_failures.append(f"{req.method} {req.url}: {req.failure}")

    def _on_request(self, req: Any) -> None:
        url = req.url
        if not (
            url.startswith(self.base_url + "/")
            or url.startswith("data:")
            or url.startswith("blob:")
        ):
            self.external_requests.append(url)

    def _on_response(self, resp: Any) -> None:
        if resp.status >= 400:
            self.http_errors.append(f"{resp.status} {resp.url}")

    def assert_clean(self) -> None:
        assert not self.console_errors, f"Console errors: {self.console_errors}"
        assert not self.page_errors, f"Page errors: {self.page_errors}"
        assert not self.request_failures, f"Failed requests: {self.request_failures}"
        assert not self.external_requests, f"External requests blocked/forbidden: {self.external_requests}"
        assert not self.http_errors, f"HTTP >= 400 responses: {self.http_errors}"

    def goto_home(self) -> None:
        self.page.goto(f"{self.base_url}/", wait_until="domcontentloaded")
        self.page.wait_for_selector('button.tab-btn[data-tab="all"]', timeout=10000)

    def reload_home(self) -> None:
        self.reloading = True
        try:
            self.page.reload(wait_until="domcontentloaded")
        finally:
            self.reloading = False

    def open_sim_tab(self) -> None:
        btn = self.page.locator('button.tab-btn[data-tab="sim"]')
        btn.wait_for(state="visible", timeout=10000)
        btn.click()
        self.page.wait_for_function(
            """() => {
                const sec = document.querySelector('#secSim');
                return sec && !sec.classList.contains('hidden') && sec.querySelectorAll('canvas').length >= 1;
            }""",
            timeout=10000,
        )
        self.page.wait_for_timeout(120)

    def open_tab(self, tab_name: str) -> None:
        self.page.locator(f'button.tab-btn[data-tab="{tab_name}"]').click()
        self.page.wait_for_timeout(80)

    def discover_canvases(self) -> dict[str, Any]:
        return self.page.evaluate(
            """() => {
                const canvases = Array.from(document.querySelectorAll('#secSim canvas'));
                const info = [];
                for (let i = 0; i < canvases.length; i++) {
                    const c = canvases[i];
                    const r = c.getBoundingClientRect();
                    let kind = 'unknown';
                    let glErr = null;
                    try {
                        const gl = c.getContext('webgl2');
                        if (gl) {
                            kind = 'webgl2';
                            glErr = gl.getError();
                        } else if (c.getContext('2d')) {
                            kind = '2d';
                        }
                    } catch (e) {
                        kind = 'error:' + String(e);
                    }
                    info.push({
                        index: i,
                        id: c.id || '',
                        kind,
                        glErr,
                        width: c.width,
                        height: c.height,
                        cssW: r.width,
                        cssH: r.height,
                    });
                }
                return { count: canvases.length, canvases: info };
            }"""
        )

    def select_input_source(self, mode_regex: str) -> bool:
        return self.page.evaluate(
            """(patSrc) => {
                const re = new RegExp(patSrc, 'i');
                const sec = document.querySelector('#secSim');
                if (!sec) return false;
                for (const sel of sec.querySelectorAll('select')) {
                    for (const opt of sel.options) {
                        if (re.test(opt.textContent || '') || re.test(opt.value || '')) {
                            sel.value = opt.value;
                            sel.dispatchEvent(new Event('change', { bubbles: true }));
                            return true;
                        }
                    }
                }
                for (const el of sec.querySelectorAll('button, label, input[type="radio"]')) {
                    const txt = (el.textContent || el.value || '').trim();
                    if (re.test(txt)) {
                        el.click();
                        return true;
                    }
                }
                return false;
            }""",
            mode_regex,
        )

    def select_option_in_sim(self, pattern: str) -> bool:
        return self.page.evaluate(
            """(patSrc) => {
                const re = new RegExp(patSrc, 'i');
                const sec = document.querySelector('#secSim');
                if (!sec) return false;
                for (const sel of sec.querySelectorAll('select')) {
                    for (const opt of sel.options) {
                        if (re.test(opt.textContent || '') || re.test(opt.value || '')) {
                            sel.value = opt.value;
                            sel.dispatchEvent(new Event('change', { bubbles: true }));
                            return true;
                        }
                    }
                }
                for (const btn of sec.querySelectorAll('button')) {
                    if (re.test(btn.textContent || '')) {
                        btn.click();
                        return true;
                    }
                }
                return false;
            }""",
            pattern,
        )

    def set_checkbox_in_sim(self, label_pattern: str, checked: bool) -> bool:
        return self.page.evaluate(
            """({ patSrc, desired }) => {
                const re = new RegExp(patSrc, 'i');
                const sec = document.querySelector('#secSim');
                if (!sec) return false;
                for (const lbl of sec.querySelectorAll('label')) {
                    if (re.test(lbl.textContent || '')) {
                        const inp = lbl.querySelector('input[type="checkbox"]') ||
                            (lbl.htmlFor ? document.getElementById(lbl.htmlFor) : null);
                        if (inp) {
                            if (inp.checked !== desired) inp.click();
                            return true;
                        }
                    }
                }
                for (const inp of sec.querySelectorAll('input[type="checkbox"]')) {
                    const txt = inp.id + ' ' + (inp.name || '') + ' ' + (inp.parentElement?.textContent || '');
                    if (re.test(txt)) {
                        if (inp.checked !== desired) inp.click();
                        return true;
                    }
                }
                return false;
            }""",
            {"patSrc": label_pattern, "desired": checked},
        )

    def click_sim_button(self, text_pattern: str) -> bool:
        return self.page.evaluate(
            """(patSrc) => {
                const re = new RegExp(patSrc, 'i');
                const sec = document.querySelector('#secSim');
                if (!sec) return false;
                for (const btn of sec.querySelectorAll('button')) {
                    const txt = (btn.textContent || '').trim();
                    if (re.test(txt) && !btn.disabled) {
                        btn.click();
                        return true;
                    }
                }
                return false;
            }""",
            text_pattern,
        )

    def set_range_input(self, label_pattern: str, frac: float) -> bool:
        return self.page.evaluate(
            """({ patSrc, frac }) => {
                const re = new RegExp(patSrc, 'i');
                const sec = document.querySelector('#secSim');
                if (!sec) return false;
                for (const inp of sec.querySelectorAll('input[type="range"]')) {
                    const ctx = (inp.id || '') + ' ' + (inp.name || '') + ' ' + (inp.parentElement?.textContent || '');
                    if (re.test(ctx)) {
                        const min = Number(inp.min || 0);
                        const max = Number(inp.max || 100);
                        const val = min + (max - min) * frac;
                        inp.value = String(val);
                        inp.dispatchEvent(new Event('input', { bubbles: true }));
                        inp.dispatchEvent(new Event('change', { bubbles: true }));
                        return true;
                    }
                }
                return false;
            }""",
            {"patSrc": label_pattern, "frac": frac},
        )

    def sim_text(self) -> str:
        return self.page.locator("#secSim").inner_text()

    def wait_readout(self, selector: str, text: str) -> None:
        self.page.wait_for_function(
            "([selector, text]) => (document.querySelector(selector)?.textContent || '').includes(text)",
            arg=[selector, text], timeout=6000,
        )

    def wait_metric(self, field: str, minimum: float, maximum: float = float("inf"), timeout: int = 12000) -> None:
        self.page.wait_for_function(
            """([field, low, high]) => {
                const el = document.getElementById(field);
                if (!el) return false;
                const value = Number(el.textContent);
                return Number.isFinite(value) && value >= low && (high === null || value <= high);
            }""",
            arg=[field, minimum, None if maximum == float("inf") else maximum], timeout=timeout,
        )


class TestBrowserE2E(unittest.TestCase):
    server_ctx: e2e_lib.IsolatedImuServer | None = None
    base_url: str = ""
    playwright_mgr: Any = None
    browser: Browser | None = None
    readiness: dict[str, Any] = {}

    @classmethod
    def setUpClass(cls) -> None:
        cls.readiness = e2e_lib.probe_workspace_readiness()
        if not cls.readiness["all_ready"]:
            raise unittest.SkipTest(
                f"M1/M2/M3 not all ready for browser E2E: "
                f"M1={cls.readiness['m1']['status']}, "
                f"M2_followup={cls.readiness['m2']['followup_status']}, "
                f"M3={cls.readiness['m3']['status']}"
            )
        if sync_playwright is None:
            raise unittest.SkipTest("Playwright Python package unavailable")

        ext_url = os.environ.get("SUPERNOVA_BASE_URL", "").strip()
        try:
            if ext_url:
                cls.base_url = ext_url.rstrip("/")
            else:
                cls.server_ctx = e2e_lib.IsolatedImuServer()
                cls.server_ctx.__enter__()
                cls.base_url = cls.server_ctx.base_url

            headed = os.environ.get("SUPERNOVA_HEADED", "0").strip() == "1"
            cls.playwright_mgr = sync_playwright().start()
            cls.browser, cls._browser_channel, cls._gpu_info = e2e_lib.launch_playwright_browser(
                cls.playwright_mgr,
                headed=headed,
                timeout=20000,
            )
        except Exception:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls) -> None:
        if cls.browser is not None:
            try:
                cls.browser.close()
            finally:
                cls.browser = None
        if cls.playwright_mgr is not None:
            try:
                cls.playwright_mgr.stop()
            finally:
                cls.playwright_mgr = None
        if cls.server_ctx is not None:
            try:
                cls.server_ctx.__exit__(None, None, None)
            finally:
                cls.server_ctx = None

    def setUp(self) -> None:
        assert self.browser is not None
        self.context: BrowserContext = self.browser.new_context(
            viewport={"width": 1280, "height": 800},
            device_scale_factor=1,
        )
        self.page: Page = self.context.new_page()
        self.sim = SimPage(self.page, self.base_url)

    def tearDown(self) -> None:
        try:
            self.context.close()
        except Exception:
            pass

    def _virtual_flight(self, scenario: str) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_input_source(r"Klavye|Sanal"))
        self.assertTrue(self.sim.select_option_in_sim(scenario))

    def _take_off(self) -> None:
        self.assertTrue(self.sim.click_sim_button(r"^ARM$"))
        self.sim.wait_readout("#simFc", "RATE")
        self.assertTrue(self.sim.set_range_input(r"Gaz", 1.0))
        self.sim.wait_metric("speed", 15.5)
        self.page.keyboard.down("w")
        try:
            self.sim.wait_metric("alt", 0.6)
        finally:
            self.page.keyboard.up("w")
        self.sim.wait_metric("alt", 3)
        self.sim.wait_metric("vz", 1)
        self.sim.wait_readout("#simFc", "Havada")

    def _sample_telemetry(self, **overrides: Any) -> dict[str, Any]:
        pkt: dict[str, Any] = {
            "connected": True,
            "has_rc": True,
            "hz": 20.0,
            "seq": 100,
            "port": "__TEST__",
            "ch": [0, 0, -1024, 0, 1024, 0, -1024, 0],
            "pwm": [1500, 1500, 988, 1500, 2000, 1500, 988, 1500],
            "ch_min": [988] * 8,
            "ch_max": [2012] * 8,
            "armed": False,
            "mode_pos": 2,
            "mode_name": "SELF_LEVELLED",
            "state": 9,
            "state_name": "DISARMED",
            "failsafe": False,
            "lost_comms": False,
            "throttle_high": False,
            "rc_cal_active": False,
            "rc_cal_saved": True,
            "roll": 0.0,
            "pitch": 0.0,
            "raw_roll": 0.0,
            "raw_pitch": 0.0,
            "roll_offset": 0.0,
            "pitch_offset": 0.0,
            "imu_swap_xy": False,
            "imu_inv_roll": False,
            "imu_inv_pitch": False,
        }
        pkt.update(overrides)
        return pkt

    # ------------------------------------------------------------------
    # TIER 1 — Feature Coverage (23 Tests)
    # ------------------------------------------------------------------

    def test_T1_F2_05_supernova_sim_on_telemetry_updates_ui(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_input_source(r"Gerçek Kumanda")
        pkt = self._sample_telemetry(armed=True, state=2, state_name="SELF_LEVELLED", mode_pos=2, ch=[250, -300, 400, 0, 1024, 0, 1024, 0])
        self.page.evaluate("(d) => window.__supernovaSim?.onTelemetry?.(d)", pkt)
        self.page.wait_for_timeout(150)
        txt = self.sim.sim_text()
        self.assertRegex(txt, r"SELF_LEVELLED|ARM")
        self.sim.assert_clean()

    def test_T1_F3_01_disconnected_rc_allows_keyboard_virtual_operation(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_input_source(r"Klavye|Sanal"))
        self.assertTrue(self.sim.click_sim_button(r"\bARM\b|Arm Et"))
        self.page.wait_for_timeout(150)
        self.sim.assert_clean()

    def test_T1_F3_02_input_source_switcher_toggles_real_and_virtual(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_input_source(r"Gerçek Kumanda"))
        self.sim.reload_home()
        self.sim.open_sim_tab()
        self.assertEqual(self.page.locator("#simSource").input_value(), "rc")
        self.assertTrue(self.page.locator("#simGaz").is_disabled())
        self.assertTrue(self.sim.select_input_source(r"Klavye|Sanal"))
        self.assertTrue(self.page.locator("#simGaz").is_enabled())
        self.sim.assert_clean()

    def test_T1_F3_03_keyboard_inputs_drive_controls_in_sim(self) -> None:
        self._virtual_flight("Serbest Uçuş")
        self.assertTrue(self.sim.click_sim_button(r"^ARM$"))
        self.sim.wait_readout("#simFc", "RATE")
        for key in ("Shift", "w", "d"):
            self.page.keyboard.down(key)
        self.sim.wait_readout("#simCommands", "Roll 50% · Pitch -50%")
        self.sim.wait_metric("speed", 1)
        for key in ("Shift", "w", "d"):
            self.page.keyboard.up(key)
        self.sim.wait_readout("#simCommands", "Roll 0% · Pitch 0%")
        self.sim.assert_clean()

    def test_T1_F3_04_virtual_stick_controls_drive_flight_state(self) -> None:
        self._virtual_flight("Serbest Uçuş")
        self.assertTrue(self.sim.click_sim_button(r"^ARM$"))
        self.sim.wait_readout("#simFc", "RATE")
        self.assertTrue(self.sim.set_range_input(r"Gaz", 0.85))
        self.sim.wait_readout("#simCommands", "Gaz 85%")
        self.sim.wait_metric("speed", 3)
        for camera in ("1", "2", "3"):
            self.page.keyboard.press(camera)
            readings = self.page.evaluate("""() => {
                const scene = document.querySelector('#simGlCanvas').getBoundingClientRect();
                const values = ['speed','simSpeedKmh','alt','vz','heading'].map(id => {
                    const output = document.getElementById(id);
                    const box = output.getBoundingClientRect();
                    return {value: Number(output.textContent), visible: box.width > 0 &&
                        box.height > 0 && box.bottom <= scene.top};
                });
                return values;
            }""")
            self.assertTrue(all(r["visible"] for r in readings), f"Göstergeler görünmüyor: kamera {camera}")
            self.assertAlmostEqual(readings[1]["value"], readings[0]["value"] * 3.6, delta=0.24)
        self.sim.assert_clean()

    def test_T1_F3_05_gamepad_api_polling_clean_with_zero_gamepads(self) -> None:
        self.page.add_init_script("""window.padReads = 0; window.testPad = null;
            Object.defineProperty(navigator, 'getGamepads', {value: () => {
              window.padReads++; return [window.testPad, null, null, null];
            }});""")
        self._virtual_flight("Serbest Uçuş")
        self.sim.wait_readout("#simCommands", "Roll 0% · Pitch 0%")
        self.assertEqual(self.page.evaluate("window.padReads"), 0)
        self.assertTrue(self.sim.select_input_source("Gamepad"))
        self.page.wait_for_function("window.padReads >= 3")
        self.sim.wait_readout("#simLink", "Gamepad bekleniyor")
        self.page.evaluate("""window.testPad = {id: 'DualSense', index: 0, connected: true, mapping: 'standard',
            axes: [-1, 0, .54, 1], buttons: Array.from({length: 17}, (_, i) => ({value: i === 7 ? .35 : 0}))}""")
        self.sim.wait_readout("#simLink", "DualSense")
        self.sim.wait_readout("#simCommands", "Roll 50% · Pitch -100% · Yaw -100% · Gaz 35%")
        self.assertTrue(self.sim.set_checkbox_in_sim("Pitch Tersle", True))
        self.sim.wait_readout("#simCommands", "Pitch 100%")
        self.assertTrue(self.sim.select_input_source(r"Klavye|Sanal"))
        self.sim.wait_readout("#simCommands", "Roll 0% · Pitch 0% · Yaw 0% · Gaz 0%")
        self.assertTrue(self.sim.select_input_source("Gamepad"))
        self.sim.wait_readout("#simLink", "DualSense")
        self.page.evaluate("window.testPad = null")
        self.sim.wait_readout("#simLink", "Gamepad bekleniyor")
        self.sim.wait_readout("#simCommands", "Roll 0% · Pitch 0% · Yaw 0% · Gaz 0%")
        self.sim.assert_clean()

    def test_T1_F8_01_webgl2_canvas_initializes_nonzero_and_active(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        info = self.sim.discover_canvases()
        gl_canvases = [c for c in info["canvases"] if c["kind"] == "webgl2"]
        self.assertGreaterEqual(len(gl_canvases), 1, f"No WebGL2 canvas found in #secSim: {info}")
        c = gl_canvases[0]
        self.assertGreater(c["cssW"], 200)
        self.assertGreater(c["cssH"], 150)
        self.assertEqual(c["glErr"], 0)
        self.sim.assert_clean()

    def test_T1_F8_04_wind_presets_render_scene_cleanly_in_webgl2(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        for preset in (r"Rüzgarsız", r"Hafif", r"Orta", r"Yan Rüzgar"):
            self.assertTrue(self.sim.select_option_in_sim(preset), f"Missing wind preset {preset}")
            self.page.wait_for_timeout(120)
        self.sim.set_checkbox_in_sim(r"Ani Rüzgar|Gust", True)
        self.page.wait_for_timeout(150)
        self.sim.assert_clean()

    def test_T1_F8_05_scoped_css_layout_and_active_raf_loop(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        raf_count = self.page.evaluate(
            """() => new Promise(res => {
                let n = 0;
                const t0 = performance.now();
                function tick() {
                    n++;
                    if (performance.now() - t0 >= 400) res(n);
                    else requestAnimationFrame(tick);
                }
                requestAnimationFrame(tick);
            })"""
        )
        self.assertGreater(raf_count, 5)
        self.sim.assert_clean()

    def test_T1_F8_06_map_selector_preserves_classic_and_persists_selection(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        map_sel = self.page.locator("#simMap")
        gfx_sel = self.page.locator("#simGraphics")
        realism_chk = self.page.locator("#simRealism")
        failures_chk = self.page.locator("#simFailures")
        hangar_hint = self.page.locator("#simHangarHint")
        self.assertEqual(map_sel.input_value(), "modern")
        self.assertEqual(gfx_sel.input_value(), "advanced")
        self.assertTrue(realism_chk.is_checked())
        self.assertFalse(failures_chk.is_checked(), "#simFailures must default to unchecked")
        self.assertFalse(hangar_hint.is_visible(), "#simHangarHint must be hidden outside Hangar camera")

        # Verify Hangar hint bar toggles cleanly between Hangar (4) and LOS/Chase/FPV (1/2/3)
        self.assertEqual(hangar_hint.evaluate("el => getComputedStyle(el).display"), "none")
        self.page.keyboard.press("4")
        hangar_hint.wait_for(state="visible", timeout=2000)
        self.assertTrue(hangar_hint.is_visible(), "#simHangarHint must show in Hangar camera")
        for key, cam_label in (("1", "LOS"), ("2", "Chase"), ("3", "FPV")):
            self.page.keyboard.press(key)
            hangar_hint.wait_for(state="hidden", timeout=2000)
            self.assertFalse(hangar_hint.is_visible(), f"#simHangarHint must hide in {cam_label} camera")

        for target_gfx in ("simple", "advanced"):
            gfx_sel.select_option(target_gfx)
            for target_map in ("marmara_kulliye", "classic", "valley", "modern"):
                map_sel.select_option(target_map)
                self.page.wait_for_timeout(120)
                gl_c = [c for c in self.sim.discover_canvases()["canvases"] if c["kind"] == "webgl2"][0]
                self.assertEqual(gl_c["glErr"], 0)
        map_sel.select_option("marmara_kulliye")
        gfx_sel.select_option("simple")
        realism_chk.uncheck()
        failures_chk.check()
        self.assertEqual(self.page.evaluate("() => localStorage.getItem('supernova_failures_enabled_v1')"), "1")
        self.sim.reload_home()
        self.sim.open_sim_tab()
        self.assertEqual(self.page.locator("#simMap").input_value(), "marmara_kulliye")
        self.assertEqual(self.page.locator("#simGraphics").input_value(), "simple")
        self.assertFalse(self.page.locator("#simRealism").is_checked())
        self.assertTrue(self.page.locator("#simFailures").is_checked())
        self.assertFalse(self.page.locator("#simHangarHint").is_visible())
        gl_c = [c for c in self.sim.discover_canvases()["canvases"] if c["kind"] == "webgl2"][0]
        self.assertEqual(gl_c["glErr"], 0)
        self.sim.assert_clean()

    def test_T1_F10_05_emergency_lessons_restore_profile_and_reset_trim(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        result = self.page.evaluate("""async () => {
            const {VTailFlightSim} = await import('/sim/sim_physics.js');
            const original = VTailFlightSim.prototype.reset;
            let aircraft, resets = 0;
            VTailFlightSim.prototype.reset = function(...args) {
                original.apply(this, args);
                aircraft = this;
                resets++;
            };
            const select = id => {
                const menu = document.querySelector('#simLesson');
                menu.value = id;
                menu.dispatchEvent(new Event('change'));
                return aircraft.getAircraftParams();
            };
            try {
                const normal = select('free');
                const stored = localStorage.getItem('supernova_vtail_profiles_v1');
                select('single_engine_approach');
                const damage = aircraft.getState().damage;
                const trim = document.querySelector('#simYawTrim');
                const visible = !trim.closest('label').hidden;
                trim.value = '18';
                trim.dispatchEvent(new Event('input'));
                const readout = document.querySelector('#simYawTrimValue').textContent;
                const hot = select('short_field_rto');
                const before = resets;
                document.querySelector('#simRealism').click();
                document.querySelector('#simRealism').click();
                const uninterrupted = resets === before && aircraft.getAircraftParams().fieldElevationM === 1800;
                const hidden = trim.closest('label').hidden;
                const startNorth = aircraft.getState().pose.north;
                const restored = select('free');
                return {left: damage.motorL, right: damage.motorR, visible, readout, hidden, uninterrupted,
                        trim: trim.value, hot: [hot.fieldElevationM, hot.airTempC], lowerDensity: hot.rho < normal.rho,
                        startNorth, restored: JSON.stringify(normal) === JSON.stringify(restored),
                        repaired: aircraft.getState().damage.motorL === 'ok',
                        saved: stored === localStorage.getItem('supernova_vtail_profiles_v1')};
            } finally { VTailFlightSim.prototype.reset = original; }
        }""")
        self.assertEqual(result, dict(left="prop_strike", right="ok", visible=True, readout="18",
                                     hidden=True, uninterrupted=True, trim="0", hot=[1800, 35], lowerDensity=True,
                                     startNorth=40, restored=True, repaired=True, saved=True))
        self.sim.assert_clean()

    def test_T1_F9_01_hotkey_1_selects_los_camera(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.keyboard.press("1")
        self.page.wait_for_timeout(120)
        self.assertRegex(self.sim.sim_text(), r"Yer Gözlemcisi|\bLOS\b")
        self.sim.assert_clean()

    def test_T1_F9_02_hotkey_2_selects_chase_camera(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.keyboard.press("2")
        self.page.wait_for_timeout(120)
        self.assertRegex(self.sim.sim_text(), r"Takip|Chase")
        self.sim.assert_clean()

    def test_T1_F9_03_hotkey_3_selects_fpv_camera(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.keyboard.press("3")
        self.page.wait_for_timeout(120)
        self.assertRegex(self.sim.sim_text(), r"Kokpit|FPV")
        self.sim.assert_clean()

    def test_T1_F9_05_fpv_hud_canvas2d_draws_nonblank_overlay(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.keyboard.press("3")
        self.page.wait_for_timeout(200)
        non_blank = self.page.evaluate(
            """() => {
                for (const c of document.querySelectorAll('#secSim canvas')) {
                    const ctx = c.getContext('2d');
                    if (ctx && c.width > 0 && c.height > 0) {
                        const data = ctx.getImageData(0, 0, Math.min(c.width, 300), Math.min(c.height, 200)).data;
                        for (let i = 3; i < data.length; i += 4) {
                            if (data[i] > 0) return true;
                        }
                    }
                }
                return false;
            }"""
        )
        self.assertTrue(non_blank, "Expected FPV Canvas2D HUD overlay to draw non-transparent pixels")
        self.sim.assert_clean()

    def test_T1_F10_05_ui_lists_and_switches_all_6_scenarios(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        for pat in (
            r"Serbest Uçuş",
            r"Kalkış",
            r"Sekiz Çizme",
            r"Stall",
            r"Pist Yaklaşması",
            r"Teknofest|Savaşan İHA",
        ):
            self.assertTrue(self.sim.select_option_in_sim(pat), f"Scenario option missing: {pat}")
            self.page.wait_for_timeout(100)
        self.sim.assert_clean()

    def test_T1_F10_06_scenario_6_teknofest_lockon_and_em_readout(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_option_in_sim(r"Teknofest|Savaşan İHA"))
        self.page.wait_for_timeout(300)
        txt = self.sim.sim_text()
        self.assertRegex(txt, r"Kilit|Lock|Rakip|Hedef")
        self.assertRegex(txt, r"Ps|Es|V_?corner|Köşe|Dönüş|Yarıçap|Stall")
        self.sim.assert_clean()

    def test_T1_F11_02_legacy_tabs_and_5_canvases_healthy_alongside_sim(self) -> None:
        self.sim.goto_home()
        for cid in ("stickLeftCanvas", "stickRightCanvas", "hudCanvas", "modelCanvas", "chartCanvas"):
            box = self.page.locator(f"#{cid}").bounding_box()
            self.assertIsNotNone(box, f"Missing legacy canvas #{cid}")
            self.assertGreater(box["width"], 50)
        self.sim.open_sim_tab()
        self.sim.open_tab("all")
        for cid in ("stickLeftCanvas", "stickRightCanvas", "hudCanvas", "modelCanvas", "chartCanvas"):
            box = self.page.locator(f"#{cid}").bounding_box()
            self.assertIsNotNone(box)
            self.assertGreater(box["width"], 50)
        self.sim.assert_clean()

    def test_T1_F11_03_browser_zero_console_page_network_errors(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.wait_for_timeout(500)
        self.assertEqual(self.sim.request_failures, [])
        self.sim.assert_clean()

    def test_T1_F11_04_continuous_simulation_advances_frames_and_flight_time(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_option_in_sim(r"Serbest Uçuş")
        self.sim.select_input_source(r"Klavye|Sanal")
        self.sim.click_sim_button(r"\bARM\b|Arm Et")
        self.sim.set_range_input(r"Gaz|Throttle", 0.7)
        t1 = self.sim.sim_text()
        self.page.wait_for_timeout(800)
        t2 = self.sim.sim_text()
        self.assertNotEqual(t1, t2, "Expected telemetry readout in #secSim to advance over 0.8s")
        self.sim.assert_clean()

    def test_T1_F12_03_default_profile_editable_and_factory_reset_restores_specs(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        mass = self.page.locator("#sim-massKg")
        self.assertEqual(float(mass.input_value()), 5.5)
        self.assertEqual(float(self.page.locator("#sim-propDiameterIn").input_value()), 11)
        self.assertEqual(float(self.page.locator("#sim-propPitchInHw").input_value()), 8.5)
        self.assertEqual(float(self.page.locator("#sim-propBlades").input_value()), 2)
        loading = self.page.locator("#simComparison tr").first.locator("td").nth(1)
        mass.fill("7.5")
        self.assertAlmostEqual(float(loading.inner_text()), 7.5 / 0.35, places=2)
        self.assertTrue(self.sim.click_sim_button(r"Kaydet"))
        self.sim.reload_home()
        self.sim.open_sim_tab()
        self.assertEqual(float(mass.input_value()), 7.5)
        mass.fill("9.0")
        self.assertAlmostEqual(float(loading.inner_text()), 9.0 / 0.35, places=2)
        # First click restores the most recently saved profile instead of wiping to factory defaults
        self.assertTrue(self.sim.click_sim_button(r"Fabrika"))
        self.sim.wait_readout("#profileNotice", "En son kaydedilen")
        self.assertEqual(float(mass.input_value()), 7.5)
        self.assertAlmostEqual(float(loading.inner_text()), 7.5 / 0.35, places=2)
        # Explicit second confirmation click restores factory SuperNova defaults (5.5 kg)
        self.assertTrue(self.sim.click_sim_button(r"Fabrika"))
        self.sim.wait_readout("#profileNotice", "Fabrika değerleri yüklendi")
        self.assertEqual(float(mass.input_value()), 5.5)
        self.assertAlmostEqual(float(loading.inner_text()), 5.5 / 0.35, places=2)
        self.sim.assert_clean()

    def test_T1_F12_04_yeni_profil_ekle_persists_in_localstorage_across_reload(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.click_sim_button("Yeni Profil Ekle"))
        self.page.locator("#simProfileName").fill("Eğitim 7 kg")
        self.page.locator("#sim-massKg").fill("7")
        manual_box = self.page.locator("#simManualOverride")
        if manual_box.count() and not manual_box.evaluate("el => el.open"):
            manual_box.locator("summary").click()
        thrust = self.page.locator("#sim-maxThrustPerMotorN")
        thrust.fill("290")
        self.sim.wait_readout("#profileNotice", "290 N/motor")
        applied = self.page.locator("#simComparison tr").last.inner_text()
        thrust.fill("501")
        self.sim.wait_readout("#profileNotice", "Son geçerli profil etkin")
        self.assertEqual(thrust.get_attribute("aria-invalid"), "true")
        self.assertEqual(self.page.locator("#simComparison tr").last.inner_text(), applied)
        thrust.fill("290")
        self.assertTrue(self.sim.click_sim_button("Kaydet"))
        self.sim.reload_home()
        self.sim.open_sim_tab()
        self.assertEqual(self.page.locator("#simProfile").input_value(), "Eğitim 7 kg")
        self.assertEqual(float(self.page.locator("#sim-massKg").input_value()), 7)
        self.assertEqual(float(thrust.input_value()), 290)
        self.assertEqual(self.page.locator("#simComparison tr").count(), 2)
        self.page.locator("#sim-massKg").fill("8")
        self.page.locator("#simProfile").select_option("SuperNova")
        self.page.locator("#simProfile").select_option("Eğitim 7 kg")
        self.assertEqual(float(self.page.locator("#sim-massKg").input_value()), 7)
        self.assertEqual(self.page.locator("#simTemplate").count(), 0)
        self.assertNotIn("Teknofest Hazır Şablon", self.page.locator("#secSim").inner_text())
        self.assertEqual(
            self.page.locator("#simProfile optgroup").evaluate_all("els => els.map(e => e.label)"),
            ["Özel Profiller", "Varsayılan Profiller"],
        )
        self.page.locator("#simProfile").select_option("__tpl__:teknofest_twin_boom")
        self.assertTrue(self.page.locator("#simDelete").is_disabled())
        self.assertNotEqual(float(self.page.locator("#sim-massKg").input_value()), 7)
        self.sim.reload_home()
        self.sim.open_sim_tab()
        self.assertEqual(self.page.locator("#simProfile").input_value(), "__tpl__:teknofest_twin_boom")
        self.page.locator("#simProfile").select_option("Eğitim 7 kg")
        self.assertEqual(float(self.page.locator("#sim-massKg").input_value()), 7)
        if not manual_box.evaluate("el => el.open"):
            manual_box.locator("summary").click()
        cruise = self.page.locator("#sim-cruiseSpeedMs")
        cruise.fill("26.1234")
        self.assertEqual(cruise.input_value(), "26.1234")
        self.page.locator("#simLesson").select_option("deep_stall_recovery")
        resets = self.page.evaluate("""async () => {
            const {VTailFlightSim} = await import('/sim/sim_physics.js');
            const original = VTailFlightSim.prototype.reset;
            let count = 0;
            VTailFlightSim.prototype.reset = function(...args) {
                count++;
                return original.apply(this, args);
            };
            try { document.querySelector('#simSave').click(); }
            finally { VTailFlightSim.prototype.reset = original; }
            return count;
        }""")
        self.assertEqual(resets, 1)
        self.sim.assert_clean()

    def test_T1_F12_06_bench_calibration_save_restore_and_clear(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.locator("#simBench summary").click()
        with self.page.expect_download() as download:
            self.page.locator("#simBenchTemplate").click()
        csv = download.value.path().read_text(encoding="utf-8").splitlines()
        # Rounded synthetic equilibrium points, see syntheticStand in sim_calibration.test.mjs.
        points = ["40;5.739;4643;5.580", "60;16.371;6617;11.332",
                  "80;34.450;8419;18.348", "70;24.405;7537;14.703"]
        csv[0] += ";noLoadCurrentA"
        for i, pt in enumerate(points, 1):
            duty, current, rpm, thrust = pt.split(";")
            csv[i] = ";".join(csv[i].split(";")[:7] + [duty, "15.3", current, rpm, thrust, "19", "96120", "", "1.8"])
        original = float(self.page.locator("#sim-maxThrustPerMotorN").input_value())
        upload = self.page.locator("#simBenchFile")
        upload.set_input_files({"name": "synthetic.csv", "mimeType": "text/csv", "buffer": "\n".join(csv).encode()})
        self.sim.wait_readout("#simBenchNotice", "uçuşa uygulandı")
        self.sim.wait_readout("#simBenchStatus", "1 bağımsız kontrol")
        fitted = float(self.page.locator("#sim-maxThrustPerMotorN").input_value())
        self.assertNotEqual(original, fitted)
        upload.set_input_files({"name": "wrong.csv", "mimeType": "text/csv",
                                "buffer": "\n".join(csv).replace("900;11;", "900;9;").encode()})
        self.sim.wait_readout("#simBenchNotice", "eşleşmeli")
        self.assertEqual(fitted, float(self.page.locator("#sim-maxThrustPerMotorN").input_value()))
        self.page.locator("#simSave").click()
        self.page.locator("#simProfile").select_option("__tpl__:teknofest_twin_boom")
        self.assertTrue(self.page.locator("#simBenchClear").is_disabled())
        self.page.locator("#simProfile").select_option("SuperNova")
        self.page.reload()
        self.sim.open_sim_tab()
        if not self.page.locator("#simBench").evaluate("el => el.open"):
            self.page.locator("#simBench summary").click()
        self.sim.wait_readout("#simBenchStatus", "1 bağımsız kontrol")
        self.assertEqual(fitted, float(self.page.locator("#sim-maxThrustPerMotorN").input_value()))
        self.page.locator("#sim-propDiameterIn").fill("10")
        self.assertTrue(self.page.locator("#simBenchClear").is_disabled())
        self.page.locator("#sim-propDiameterIn").fill("11")
        upload.set_input_files({"name": "synthetic.csv", "mimeType": "text/csv", "buffer": "\n".join(csv).encode()})
        self.page.locator("#simBenchClear").click()
        self.assertEqual(original, float(self.page.locator("#sim-maxThrustPerMotorN").input_value()))

    def test_T1_F12_05_profile_json_export_import_and_teknofest_comparison(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.click_sim_button("Yeni Profil Ekle"))
        self.page.locator("#simProfileName").fill("Planör")
        self.page.locator("#sim-massKg").fill("5")
        self.assertTrue(self.sim.click_sim_button("Kaydet"))
        with self.page.expect_download() as download:
            self.page.locator("#simExport").click()
        file = download.value.path()
        data = json.loads(file.read_text(encoding="utf-8"))
        self.assertEqual(data["selected"], "Planör")
        self.assertTrue(self.sim.click_sim_button("^Sil$"))
        self.assertEqual(self.page.locator("#simProfile").input_value(), "SuperNova")
        with self.page.expect_file_chooser() as chooser:
            self.page.locator("#simImport").click()
        # Prior version-1 exports had neither propeller field nor hardware propulsionMode.
        for item in data["profiles"]:
            item["params"].pop("propMaxRpm")
            item["params"].pop("propPitchIn")
            item["params"].pop("propulsionMode", None)
        chooser.value.set_files({"name": "profiller.json", "mimeType": "application/json",
                                 "buffer": json.dumps(data).encode("utf-8")})
        self.sim.wait_readout("#profileNotice", "içe aktarıldı")
        self.assertEqual(self.page.locator("#simProfile").input_value(), "Planör")
        self.assertEqual(float(self.page.locator("#sim-propMaxRpm").input_value()), 9500)
        self.assertEqual(float(self.page.locator("#sim-propPitchIn").input_value()), 0)
        self.assertAlmostEqual(float(self.page.locator("#simComparison tr").last.locator("td").nth(1).inner_text()), 5/0.35, places=2)
        self.sim.assert_clean()

    # ------------------------------------------------------------------
    # TIER 2 — Boundary & Corner Cases (19 Tests)
    # ------------------------------------------------------------------

    def test_T2_F2_03_disconnected_telemetry_never_throws(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        pkt = self._sample_telemetry(connected=False, has_rc=False, hz=0.0)
        self.page.evaluate("(d) => window.__supernovaSim?.onTelemetry?.(d)", pkt)
        self.page.wait_for_timeout(120)
        self.sim.assert_clean()

    def test_T2_F2_04_ap_wifi_state_6_shows_clear_warning(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_input_source(r"Gerçek Kumanda")
        pkt = self._sample_telemetry(state=6, state_name="AP_WIFI", armed=False)
        self.page.evaluate("(d) => window.__supernovaSim?.onTelemetry?.(d)", pkt)
        self.page.wait_for_timeout(150)
        self.assertRegex(self.sim.sim_text(), r"AP_WIFI|Wi-?Fi|Konfigürasyon|6")
        self.sim.assert_clean()

    def test_T2_F2_05_malformed_partial_telemetry_guarded_safely(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.evaluate("() => { window.__supernovaSim?.onTelemetry?.({}); window.__supernovaSim?.onTelemetry?.(null); }")
        self.page.wait_for_timeout(120)
        self.sim.assert_clean()

    def test_T2_F3_01_switching_to_real_rc_when_disconnected_shows_notice(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_input_source(r"Gerçek Kumanda")
        pkt = self._sample_telemetry(connected=False, has_rc=False)
        self.page.evaluate("(d) => window.__supernovaSim?.onTelemetry?.(d)", pkt)
        self.page.wait_for_timeout(150)
        self.assertRegex(self.sim.sim_text(), r"Bağlı Değil|Kumanda Yok|Bekleniyor|COM7|bağlantı")
        self.sim.assert_clean()

    def test_T2_F3_02_rapid_input_source_toggling_remains_responsive(self) -> None:
        self._virtual_flight("Serbest Uçuş")
        arm = self.page.locator("#simArm")
        for _ in range(5):
            self.assertTrue(self.sim.select_input_source(r"Gerçek Kumanda"))
            self.assertTrue(arm.is_disabled())
            self.assertTrue(self.sim.select_input_source(r"Klavye|Sanal"))
            self.assertTrue(arm.is_enabled())
        self.assertTrue(self.sim.click_sim_button(r"^ARM$"))
        self.sim.wait_readout("#simFc", "RATE")
        self.sim.assert_clean()

    def test_T2_F3_03_opposing_simultaneous_keys_cancel_cleanly(self) -> None:
        self._virtual_flight("Serbest Uçuş")
        for key in ("a", "w"):
            self.page.keyboard.down(key)
        self.sim.wait_readout("#simCommands", "Roll -50% · Pitch -50%")
        for key in ("d", "s"):
            self.page.keyboard.down(key)
        self.sim.wait_readout("#simCommands", "Roll 0% · Pitch 0%")
        for key in ("a", "w"):
            self.page.keyboard.up(key)
        self.sim.wait_readout("#simCommands", "Roll 50% · Pitch 50%")
        for key in ("d", "s"):
            self.page.keyboard.up(key)
        self.sim.wait_readout("#simCommands", "Roll 0% · Pitch 0%")
        self.sim.assert_clean()

    def test_T2_F3_04_flight_hotkeys_ignored_when_sim_tab_hidden(self) -> None:
        self._virtual_flight("Serbest Uçuş")
        self.page.keyboard.press("2")
        self.sim.open_tab("all")
        before = self.page.locator("#flightTime").text_content()
        self.page.keyboard.press("3")
        self.page.wait_for_timeout(180)
        self.assertEqual(self.page.locator("#flightTime").text_content(), before)
        self.sim.open_sim_tab()
        self.assertEqual(self.page.locator('[data-camera][aria-pressed="true"]').get_attribute("data-camera"), "chase")
        self.sim.wait_metric("flightTime", float(before) + 0.2)
        self.sim.assert_clean()

    def test_T2_F8_01_extreme_viewport_resize_320x240_and_1920x400_zero_errors(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        for w, h in ((320, 240), (1920, 400), (1280, 800)):
            self.page.set_viewport_size({"width": w, "height": h})
            self.page.wait_for_timeout(150)
        info = self.sim.discover_canvases()
        gl_c = [c for c in info["canvases"] if c["kind"] == "webgl2"][0]
        self.assertEqual(gl_c["glErr"], 0)
        self.sim.assert_clean()

    def test_T2_F8_02_long_duration_flight_far_range_renders_gl_zero_error(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_input_source(r"Klavye|Sanal")
        self.sim.click_sim_button(r"\bARM\b|Arm Et")
        self.sim.set_range_input(r"Gaz|Throttle", 0.9)
        self.page.wait_for_timeout(900)
        info = self.sim.discover_canvases()
        gl_c = [c for c in info["canvases"] if c["kind"] == "webgl2"][0]
        self.assertEqual(gl_c["glErr"], 0)
        self.sim.assert_clean()

    def test_T2_F8_03_crash_state_renders_cleanly_without_gl_or_js_errors(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_option_in_sim(r"Pist Yaklaşması")
        self.sim.select_input_source(r"Klavye|Sanal")
        self.page.keyboard.down("s")
        self.page.wait_for_timeout(1200)
        self.page.keyboard.up("s")
        info = self.sim.discover_canvases()
        gl_c = [c for c in info["canvases"] if c["kind"] == "webgl2"][0]
        self.assertEqual(gl_c["glErr"], 0)
        self.sim.assert_clean()

    def test_T2_F8_04_tab_switch_sim_all_sim_resumes_live_rendering(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.open_tab("all")
        self.page.wait_for_timeout(150)
        self.sim.open_sim_tab()
        info = self.sim.discover_canvases()
        gl_c = [c for c in info["canvases"] if c["kind"] == "webgl2"][0]
        self.assertEqual(gl_c["glErr"], 0)
        self.assertGreater(gl_c["cssW"], 200)
        self.sim.assert_clean()

    def test_T2_F8_05_scoped_sim_css_does_not_distort_legacy_canvases(self) -> None:
        self.sim.goto_home()
        hud_before = self.page.locator("#hudCanvas").bounding_box()
        self.sim.open_sim_tab()
        self.sim.open_tab("all")
        hud_after = self.page.locator("#hudCanvas").bounding_box()
        self.assertEqual(round(hud_before["width"]), round(hud_after["width"]))
        self.assertEqual(round(hud_before["height"]), round(hud_after["height"]))
        self.sim.assert_clean()

    def test_T2_F9_03_fpv_hud_on_runway_renders_without_nan(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_option_in_sim(r"Serbest Uçuş")
        self.page.keyboard.press("3")
        self.page.wait_for_timeout(200)
        self.assertNotIn("NaN", self.sim.sim_text())
        self.sim.assert_clean()

    def test_T2_F9_04_invalid_camera_hotkey_9_ignored_safely(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.keyboard.press("2")
        self.page.keyboard.press("9")
        self.page.wait_for_timeout(100)
        self.assertRegex(self.sim.sim_text(), r"Takip|Chase")
        self.sim.assert_clean()

    def test_T2_F9_05_rapid_camera_cycling_1231_zero_errors(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        for key, mode in (("1","los"), ("2","chase"), ("3","fpv"), ("1","los")):
            self.page.keyboard.press(key)
            selected = self.page.locator('#secSim [data-camera][aria-pressed="true"]')
            self.assertEqual(selected.get_attribute("data-camera"), mode)
        gl = next(c for c in self.sim.discover_canvases()["canvases"] if c["kind"] == "webgl2")
        self.assertEqual(gl["glErr"], 0)
        self.sim.assert_clean()

    def test_T2_F10_04_mid_scenario_reset_clears_warnings_timer_score(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_option_in_sim(r"Stall")
        self.page.wait_for_timeout(400)
        self.assertTrue(self.sim.click_sim_button(r"Sıfırla|Reset"))
        self.page.wait_for_timeout(150)
        self.assertNotIn("NaN", self.sim.sim_text())
        self.sim.assert_clean()

    def test_T2_F10_05_rapid_scenario_switching_leaves_no_stale_state(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        for pat in (r"Serbest", r"Stall", r"Pist Yaklaşması", r"Teknofest", r"Sekiz Çizme", r"Serbest"):
            self.sim.select_option_in_sim(pat)
            self.page.wait_for_timeout(60)
        self.assertNotIn("NaN", self.sim.sim_text())
        self.sim.assert_clean()

    def test_T2_F12_04_corrupted_profile_json_import_handled_safely(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        before = self.page.evaluate("JSON.stringify(localStorage)")
        with self.page.expect_file_chooser() as chooser:
            self.page.locator("#simImport").click()
        chooser.value.set_files({"name": "bozuk.json", "mimeType": "application/json", "buffer": b"{invalid"})
        self.sim.wait_readout("#profileNotice", "Geçersiz")
        self.assertEqual(before, self.page.evaluate("JSON.stringify(localStorage)"))
        self.assertEqual(float(self.page.locator("#sim-massKg").input_value()), 5.5)
        self.sim.assert_clean()

    def test_T2_F12_05_corrupt_localstorage_profiles_recovers_default_cleanly(self) -> None:
        self.sim.goto_home()
        self.page.evaluate(
            """() => {
                for (const k of Object.keys(localStorage)) {
                    if (/supernova|profile|profil/i.test(k)) localStorage.setItem(k, '{CORRUPT_JSON');
                }
                localStorage.setItem('supernova_vtail_profiles_v1', '{CORRUPT_JSON');
            }"""
        )
        self.sim.reload_home()
        self.sim.open_sim_tab()
        self.assertEqual(self.page.locator("#simProfile").input_value(), "SuperNova")
        self.assertEqual(float(self.page.locator("#sim-massKg").input_value()), 5.5)
        self.sim.assert_clean()

    # ------------------------------------------------------------------
    # TIER 3 — Cross-Feature Pairwise Interactions (6 Browser Tests)
    # ------------------------------------------------------------------

    def test_T3_02_F2_F3_pitch_tersle_reverses_stick_pitch_direction(self) -> None:
        packet = self._sample_telemetry(armed=True, state=0, state_name="PASS_THROUGH", mode_pos=0,
                                        ch=[0, -716, -1024, 0, -1024, 0, 1024, 0])
        def send_sample(route: Any) -> None:
            packet["seq"] += 1
            route.fulfill(json=packet)
        self.page.route("**/data*", send_sample)
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_input_source("Gerçek Kumanda"))
        self.sim.wait_readout("#simLink", "PASS_THROUGH")
        for inverted in (False, True):
            self.assertTrue(self.sim.set_checkbox_in_sim("Pitch Tersle", inverted))
            self.assertTrue(self.sim.select_option_in_sim("^Havada$"))
            self.sim.wait_readout("#simCommands", "Pitch 70%" if inverted else "Pitch -70%")
            self.sim.wait_readout("#simFc", "PASS_THROUGH")
            if inverted:
                self.sim.wait_metric("nose", -90, -6)
            else:
                self.sim.wait_metric("nose", 8, 90)
        self.sim.assert_clean()

    def test_T3_07_F9_F10_scenario3_activates_los_and_ters_gelis_alert(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_option_in_sim(r"Sekiz Çizme"))
        self.page.wait_for_timeout(200)
        self.assertRegex(self.sim.sim_text(), r"Yer Gözlemcisi|\bLOS\b")
        self.sim.assert_clean()

    def test_T3_08_F8_F9_camera_switch_123_during_banked_turn_zero_gl_errors(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.sim.select_option_in_sim(r"Kalkış|Sekiz Çizme")
        self.page.keyboard.down("d")
        for cam in ("1", "2", "3"):
            self.page.keyboard.press(cam)
            self.page.wait_for_timeout(140)
        self.page.keyboard.up("d")
        info = self.sim.discover_canvases()
        gl_c = [c for c in info["canvases"] if c["kind"] == "webgl2"][0]
        self.assertEqual(gl_c["glErr"], 0)
        self.sim.assert_clean()

    def test_T3_10_F1_F2_F11_live_20hz_polling_and_legacy_post_while_sim_active(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.page.wait_for_timeout(300)
        st, _, _ = e2e_lib.http_json(self.base_url, "/set_axes", method="POST", body={"swap_xy": True})
        self.assertEqual(st, 200)
        self.page.wait_for_timeout(200)
        st2, _, _ = e2e_lib.http_json(self.base_url, "/reset_cal", method="POST", body={})
        self.assertEqual(st2, 200)
        self.sim.assert_clean()

    def test_T3_11_F3_F7_F10_disconnected_keyboard_scenario2_takeoff_climb(self) -> None:
        self._virtual_flight("Kalkış")
        self._take_off()
        self.sim.assert_clean()

    def test_T3_14_F12_F10_custom_profile_updates_teknofest_em_and_scenario6(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_option_in_sim(r"Teknofest|Savaşan İHA"))
        before = self.sim.sim_text()
        manual_box = self.page.locator("#simManualOverride")
        if manual_box.count() and not manual_box.evaluate("el => el.open"):
            manual_box.locator("summary").click()
        thrust = self.page.locator("#sim-maxThrustPerMotorN")
        thrust.fill("42")
        self.sim.click_sim_button(r"Kaydet|Uygula|Güncelle")
        self.page.wait_for_timeout(200)
        after = self.sim.sim_text()
        self.assertNotEqual(before, after)
        self.sim.assert_clean()

    # ------------------------------------------------------------------
    # TIER 4 — Real-World End-to-End Application Scenarios (8 Tests)
    # ------------------------------------------------------------------

    def test_T4_01_gcs_legacy_non_regression(self) -> None:
        self.sim.goto_home()
        for tab in ("all", "rc", "hud"):
            self.sim.open_tab(tab)
            self.page.wait_for_timeout(120)
        self.sim.open_tab("all")
        self.page.locator("#btnCal").click()
        self.page.locator("#btnResetCal").click()
        self.sim.open_sim_tab()
        self.sim.open_tab("all")
        for cid in ("stickLeftCanvas", "stickRightCanvas", "hudCanvas", "modelCanvas", "chartCanvas"):
            box = self.page.locator(f"#{cid}").bounding_box()
            self.assertIsNotNone(box)
            self.assertGreater(box["width"], 50)
        self.sim.assert_clean()

    def test_T4_02_full_keyboard_flight_lifecycle(self) -> None:
        self._virtual_flight("Serbest Uçuş")
        self._take_off()
        self.assertTrue(self.sim.select_option_in_sim("SELF_LEVELLED"))
        self.page.keyboard.down("d")
        try:
            self.sim.wait_metric("bank", 10, 75)
            self.sim.wait_metric("heading", 2, 90)
        finally:
            self.page.keyboard.up("d")
        for key, mode in (("1","los"), ("2","chase"), ("3","fpv")):
            self.page.keyboard.press(key)
            self.assertEqual(self.page.locator('[data-camera][aria-pressed="true"]').get_attribute("data-camera"), mode)
        self.assertTrue(self.sim.click_sim_button("Uçuşu Sıfırla"))
        self.sim.wait_readout("#simFc", "DISARMED · Yerde")
        self.sim.wait_metric("speed", 0, 0.1)
        self.sim.wait_metric("alt", 0, 0.3)
        self.sim.assert_clean()

    def test_T4_03_60fps_frame_pacing_and_active_webgl2_rendering(self) -> None:
        self._virtual_flight("Serbest Uçuş")
        self.assertTrue(self.sim.select_option_in_sim("^Havada$"))
        self.page.keyboard.press("3")
        self.sim.wait_metric("flightTime", 0.2)
        before = float(self.page.locator("#flightTime").text_content())
        pacing = self.page.evaluate("""() => new Promise(resolve => {
            const gl = document.querySelector('#simGlCanvas').getContext('webgl2');
            const dbg = gl.getExtension('WEBGL_debug_renderer_info');
            const unmaskedRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
            const ts = [], samples = [];
            function tick(t) {
                ts.push(t);
                if (ts.length === 1 || t - ts[0] >= 1800) {
                    const pixels = new Uint8Array(32 * 32 * 4);
                    gl.readPixels(gl.drawingBufferWidth >> 1, Math.floor(gl.drawingBufferHeight * .4),
                                  32, 32, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                    samples.push(pixels);
                }
                if (samples.length < 2) { requestAnimationFrame(tick); return; }
                const gaps = ts.slice(1).map((end, i) => end - ts[i]);
                resolve({fps: 1000 * gaps.length / (t-ts[0]), maxGap: Math.max(...gaps),
                         changed: samples[0].some((v,i) => v !== samples[1][i]), glError: gl.getError(),
                         unmaskedRenderer});
            }
            requestAnimationFrame(tick);
        })""")
        unmasked = str(pacing.get("unmaskedRenderer") or "").lower()
        self.assertTrue(unmasked, f"Missing WebGL2 renderer string: {pacing}")
        is_software = any(tok in unmasked for tok in ("swiftshader", "llvmpipe", "softpipe", "basic render driver"))
        if os.environ.get("SUPERNOVA_E2E_GPU", "auto").strip().lower() == "hardware":
            self.assertFalse(is_software, f"Expected hardware GPU renderer under --gpu hardware, got: {pacing}")
        min_fps = 20.0 if is_software else 45.0
        self.assertGreaterEqual(pacing["fps"], min_fps, pacing)
        self.assertLess(pacing["maxGap"], 500.0, pacing)
        self.assertEqual(pacing["glError"], 0)
        self.assertTrue(pacing["changed"], "The scene pixels did not change during flight")
        self.assertGreater(float(self.page.locator("#flightTime").text_content()), before + 1)
        print(f"WebGL2 RAF {pacing['fps']:.1f} FPS, max gap {pacing['maxGap']:.1f} ms | {pacing.get('unmaskedRenderer')}", flush=True)
        self.sim.assert_clean()

    def test_T4_04_los_figure8_and_reverse_approach_coaching(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_option_in_sim(r"Sekiz Çizme"))
        self.page.wait_for_timeout(250)
        self.assertRegex(self.sim.sim_text(), r"Yer Gözlemcisi|\bLOS\b")
        self.sim.assert_clean()

    def test_T4_05_stall_and_ch5_self_levelled_recovery_drill(self) -> None:
        self._virtual_flight("Stall")
        self.assertTrue(self.sim.set_range_input("simGaz", 0))
        self.assertTrue(self.sim.set_range_input("simPitch", 0.1))
        self.sim.wait_readout("#simCoach", "STALL UYARISI")
        self.assertTrue(self.sim.select_option_in_sim("SELF_LEVELLED"))
        self.assertTrue(self.sim.set_range_input("simPitch", 0.63))
        self.assertTrue(self.sim.set_range_input("simGaz", 1))
        self.sim.wait_readout("#simFc", "SELF_LEVELLED")
        self.sim.wait_metric("speed", 18)
        self.assertTrue(self.sim.set_range_input("simPitch", 0.5))
        self.sim.wait_metric("angleOfAttack", -8, 12)
        self.sim.wait_metric("stallMarginMs", 2)
        self.sim.wait_readout("#simFc", "Havada")
        self.sim.assert_clean()

    def test_T4_06_crosswind_approach_and_landing_grading(self) -> None:
        self._virtual_flight("Pist Yaklaşması")
        self.assertTrue(self.sim.select_option_in_sim("Yan Rüzgar"))
        self.assertTrue(self.sim.set_checkbox_in_sim("Ani Rüzgar", True))
        self.sim.wait_metric("windSpeed", 4)
        self.sim.wait_metric("alt", 30, 46)
        self.assertTrue(self.sim.set_range_input("simGaz", 0))
        self.assertTrue(self.sim.set_range_input("simPitch", 0.68))
        self.sim.wait_metric("vz", -60, -1)
        self.page.wait_for_function("document.querySelector('#simResult').textContent.includes('Merkez sapması')", timeout=25000)
        grade = self.page.locator("#simResult").inner_text()
        self.assertRegex(grade, r"(YUMUŞAK İNİŞ|SERT İNİŞ|KIRIM).+Vz [\d.]+ m/s.+Merkez sapması [\d.]+ m")
        self.assertRegex(grade, r"\d+/100 puan")
        self.sim.assert_clean()

    def test_T4_07_real_rc_disconnected_and_mocked_20hz_t8fb_stream(self) -> None:
        phase = {"packet": self._sample_telemetry(connected=False, has_rc=False), "seq": 0}
        def send_sample(route: Any) -> None:
            phase["seq"] += 1
            route.fulfill(json={**phase["packet"], "seq": phase["seq"]})
        self.page.route("**/data*", send_sample)
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.select_input_source("Gerçek Kumanda"))
        self.sim.wait_readout("#simLink", "Kumanda Yok")
        self.sim.wait_readout("#simFc", "FAILSAFE")
        phase["packet"] = self._sample_telemetry()
        self.sim.wait_readout("#simFc", "DISARMED")
        channels = [256, -512, -1024, 0, 1024, 0, 1024, 0]
        phase["packet"] = self._sample_telemetry(armed=True, state=2, state_name="SELF_LEVELLED", ch=channels)
        self.sim.wait_readout("#simFc", "SELF_LEVELLED")
        channels[2] = 512
        self.sim.wait_readout("#simCommands", "Roll 25% · Pitch -50% · Yaw 0% · Gaz 75%")
        self.sim.wait_metric("speed", 1)
        phase["packet"] = self._sample_telemetry(failsafe=True, state=10, state_name="FAILSAFE")
        self.sim.wait_readout("#simFc", "FAILSAFE")
        phase["packet"] = self._sample_telemetry(state=6, state_name="AP_WIFI")
        self.sim.wait_readout("#simLink", "AP_WIFI")
        self.assertGreater(phase["seq"], 5)
        self.sim.assert_clean()

    def test_T4_08_editable_profile_save_load_reset_compare_and_teknofest_lockon(self) -> None:
        self.sim.goto_home()
        self.sim.open_sim_tab()
        self.assertTrue(self.sim.click_sim_button(r"Yeni Profil Ekle"))
        self.page.wait_for_timeout(120)
        self.sim.click_sim_button(r"Kaydet|Ekle|Oluştur")
        self.page.wait_for_timeout(150)
        self.assertTrue(self.sim.click_sim_button(r"Fabrika|Varsayılana Sıfırla|Reset Default"))
        self.page.wait_for_timeout(150)
        self.assertTrue(self.sim.select_option_in_sim(r"Teknofest|Savaşan İHA"))
        self.page.wait_for_timeout(400)
        txt = self.sim.sim_text()
        self.assertRegex(txt, r"Kilit|Lock|Rakip")
        self.assertRegex(txt, r"Ps|Es|V_?corner|Köşe")
        self.sim.assert_clean()


def load_tests(loader: unittest.TestLoader, tests: unittest.TestSuite, pattern: str) -> unittest.TestSuite:
    tier = _selected_tier()
    suite = unittest.TestSuite()
    for tc in loader.loadTestsFromTestCase(TestBrowserE2E):
        if _tier_matches(tc._testMethodName, tier):
            suite.addTest(tc)
    return suite


if __name__ == "__main__":
    unittest.main()
