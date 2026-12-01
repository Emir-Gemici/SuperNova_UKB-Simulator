# SuperNova V-Tail 3D Flight Simulator — E2E Test Infrastructure (`O:\SuperNova\TEST_INFRA.md`)

## 1. Methodology & Authoritative Sources
- **Opaque-Box Verification**: Every test case derives strictly from the frozen requirements and interface contracts in `ORIGINAL_REQUEST.md` (`R1`–`R4`, Acceptance Criteria, and Follow-up) and `PROJECT.md` (Features `F1`–`F12` and `§ Interface Contracts`). Tests never depend on private/internal helper functions.
- **Zero-CDN & Offline Guarantee**: All test tooling uses Python 3.13 stdlib (`unittest`, `http.client`, `urllib`, `socket`, `subprocess`, `ast`, `py_compile`), Node.js v26.4.0 (`node:test`, `node:assert/strict`), and locally installed Playwright 1.65.2 (`chromium-1255` with SwiftShader ANGLE). Zero external network access or CDN dependencies exist.
- **Non-Interference & Protection**:
  - `O:\SuperNova\plainFlightController\` is strictly read-only (`88` tracked files, zero edits permitted).
  - `O:\SuperNova\imu_web.py` is never modified by test infrastructure.
  - Ephemeral server isolation binds `ReusableThreadingHTTPServer((HOST, 0), ImuHandler)` in a child Python process with `imu_web.PORT = "__TEST_DISCONNECTED_COM__"`, guaranteeing zero interference with any live GCS server on port `8765` or real hardware on `COM7`.

## 2. Suite Architecture (`O:\SuperNova\tests\`)

| File | Runtime | Scope |
|---|---|---|
| `tests/e2e_lib.py` | Python 3.13 | Isolated `imu_web.py` launcher (`port=0` + stdin state injection), HTTP/raw-socket helpers, zero-CDN scanner, `plainFlightController/` protection checker, readiness probe |
| `tests/run_e2e.py` | Python 3.13 | Unified CLI runner (`--tier 1\|2\|3\|4\|all`, `--mode selfcheck\|full`, `--json`, `--port`, `--headed`, `--keep-going`) |
| `tests/test_server_api.py` | Python `unittest` | Server routes (`/`, `/data`, `/sim/*`), 28-key telemetry schema, all 8 legacy POST endpoints, path traversal security, concurrency, `plainFlightController/` & CLI checks |
| `tests/test_physics_e2e.mjs` | Node `node --test` | 6DOF V-Tail aerodynamics, 6 kg parameters, `computePerformanceMetrics`, `setAircraftParams`, PlainFlightController modes (`0,1,2,5,9,10`), wind & gusts, crash/landing |
| `tests/test_scenarios_e2e.mjs` | Node `node --test` | Scenario physics presets (`runway`, `airborne`, `los_fig8`, `stall_drill`, `approach`, `combat_lock`), `VTailRenderer` scene/camera/geometry/lock-on contracts, `sim_scenarios.js` offline & 6-scenario verification |
| `tests/test_browser_e2e.py` | Python `unittest` + Playwright | Headless Chromium WebGL2 E2E verification across all 4 tabs, 3 cameras, 6 scenarios, F12 editable aircraft profiles, E-M metrics, zero console/page/network errors |

## 3. 4-Tier Coverage Matrix (`F1`–`F12` = 146 Genuine Tests)

| Tier | Description | Count | Minimum (`N=12`) |
|---|---|---:|---:|
| **Tier 1** | Feature Coverage (`>= 5` per feature `F1`–`F12`) | **64** | 60 |
| **Tier 2** | Boundary & Corner Cases (`5` per feature `F1`–`F12`) | **60** | 60 |
| **Tier 3** | Cross-Feature Pairwise Interactions | **14** | 12 |
| **Tier 4** | Real-World Browser E2E Application Scenarios | **8** | 6 |
| **Total** | Full E2E Suite (`T1`–`T4`) | **146** | **138** |

## 4. Windows Sandbox & Headless WebGL2 Runbook

On Windows agent hosts, loopback client sockets (`127.0.0.1`) and Chromium child spawning require `BypassSandbox: true` (sandboxed runs encounter `WinError 10013` and Chromium launch hangs).

Playwright launches Chromium with verified SwiftShader WebGL2 flags:
```python
[
    "--no-sandbox",
    "--disable-gpu-sandbox",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
]
```
*(Fallback: `channel="msedge"` if Chromium is unavailable.)*

Note on CPU SwiftShader FPS: software WebGL2 rendering in headless Chromium runs at ~25–55 FPS rather than hardware-accelerated 60 FPS. `T4-03` verifies continuous `requestAnimationFrame` pacing (`>= 20 FPS`, max frame gap `< 500 ms`, `gl.getError() === 0`, active frame pixel mutation) and logs measured FPS.

## 5. CLI Usage

```powershell
# Parallel build readiness & baseline self-check (no fake passes for unbuilt M2/M3):
python O:\SuperNova\tests\run_e2e.py --mode selfcheck --json O:\SuperNova\tests\selfcheck_report.json

# Full E2E suite (M4 Phase 1 — requires M1, M2, M3 present):
python O:\SuperNova\tests\run_e2e.py --mode full --tier all --json O:\SuperNova\tests\full_report.json

# Individual tiers:
python O:\SuperNova\tests\run_e2e.py --mode full --tier 1
python O:\SuperNova\tests\run_e2e.py --mode full --tier 4 --headed
```

Exit codes:
- `0`: All executed tests/checks passed (in `selfcheck`, baseline checks + ready suites passed and awaiting milestones are clearly reported).
- `1`: One or more tests failed, protection/CDN violation detected, or required M1/M2/M3 artifacts missing in `--mode full`.
- `2`: Invalid CLI arguments or missing runtime prerequisite (Python/Node/Playwright).
