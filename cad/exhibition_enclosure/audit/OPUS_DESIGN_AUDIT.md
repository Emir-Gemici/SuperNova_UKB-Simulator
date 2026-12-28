# SuperNova Exhibition UAV PLA Enclosure — Independent Adversarial CAD, Fitment & Electrical-Safety Audit

- **Auditor:** `opus-auditor` (Independent Cross-Model Adversarial Design & Electrical-Safety Audit)
- **Audited Artifacts (Read-Only):**
  - `O:\SuperNova\cad\exhibition_enclosure\build_enclosure.py` (`1,256` lines, SHA-256 `B45B8C93B5D7F2BE32E26D1FF022B380EAA02755DBF70AEE05F2943C691F050C`, plus diff comparison against initial rev1 and `11:13` rev2 `F4A52A9C...`)
  - `O:\SuperNova\cad\exhibition_enclosure\cad_manifest.json` & `stl\01..17_*.stl`
  - `O:\SuperNova\cad\exhibition_enclosure\docs\X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md`
  - `O:\SuperNova\firmware_wifi\README.md` & `fitment_audit\module_bom_dimensions.json` (hardware ground truth)
- **Audit Method:** Exact 3D boolean `manifold3d` solid intersections, cross-sectional wall-thickness probing (`0.1 mm` slices), pairwise 17-part assembly collision matrix, real worst-case BOM + cable bend-radius solid checks, and rigid-body mass/CG tipping trigonometry.
- **Overall Audit Verdict:** **`FAIL — BLOCKED FOR FINAL PRODUCTION SLICING`** (`7` **P0 Blockers**, `6` **P1 Engineering/Safety Fixes**, `5` **P2 Polish Notes**; `2` prior P0s confirmed **RESOLVED** in `11:13` / `11:28` revisions).

---

## 0. Executive Summary Matrix

| Category | Status | Verified Metric / Finding |
|---|---|---|
| Historical `LiPo_Battery_Pack` `483.84 mm³` Collision | **RESOLVED (`11:13`)** | Exact root cause was `jst_wall` (`Y=14.0..19.0`) inside `38 mm` LiPo (`403.20 + 80.64 = 483.8400 mm³`); now `0.000 mm³` (`0.60 mm` Y-gap at `lines 506–510`). |
| Inverted Wing & V-Tail Print Orientation | **RESOLVED (`11:28`)** | `orient_for_printing` (`lines 1056–1069`) swapped `±90°` X-rotations so flat roots (`2,139 mm²` / `438 mm²`) sit on `Z=0` instead of razor tips (`158 mm²`). **Regenerate `stl/05..08` before slicing.** |
| **`fitment-auditor` `-23.0 mm` 3S 2200 mAh LiPo Deficit** | **FAIL (`P0-4`)** | **Confirmed:** Vault `X=24..136` is `112.0 mm` straight (`-23.0 mm` vs `135×38×28 mm` 3S 2200 mAh + XT60/JST bend); fits `≤90 mm` 3S 1300–1500 mAh packs ONLY unless extended. |
| **Dielectric Belly Chine Integrity (`01` & `02` Fuselage)** | **FAIL (`P0-1`)** | `bec_pocket`, `wroom_pocket`, and `avionics_cavity` blow **`1,206.0 mm³` of open holes (`0.00 mm` wall!)** through the 48° lower belly chines; `wroom_rail_r` & BEC ribs protrude **`408.58 mm³` outside OML**. |
| **Wing Lower Skin Over Spar Socket (`05` & `06` Wings)** | **FAIL (`P0-2`)** | Rectangular wing spar socket (`Z=26.9..37.5`) blows **`0.00 mm` through lower wing skin** across `Y=97..122 mm` (causes dark chevron artifact in renders). |
| **Part-to-Part Assembly Fit (`VTail`, `Spars`, `Stand`)** | **FAIL (`P0-3`)** | `07/08_VTail` collide **`8,915.8 mm³`** with curved tailcone; `48 mm` V-tail spars bottom out **`9.0 mm` short (`648 mm³/side`)**; `16_Display_Stand_Pylon` collides **`1,312.7 mm³`** with belly (`+0.15 mm` Z cutter shift). |
| **USB-C Service Access & Dual-USB-C `28 mm` S3 Fit** | **FAIL (`P0-5`)** | `28 mm` S3 fits (`0.0 mm³`), even w/ `35 mm` DuPont stack (`+30.4 mm` Z margin), **but** USB-C tunnel (`lines 571–572`) blocks inboard port & makes an impossible **90° blind L-turn**. |
| **RadioLink R8EF Vertical/Horizontal & Antenna Routing** | **FAIL (`P0-6`)** | Vertical (`+4.85 mm` canopy clearance) & horizontal (`0.0 mm³`) bodies fit, **but** `antenna_slot` (`line 570`) is **100% sealed in solid PLA** (`0.0 mm²` exit). |
| **Hatch & Canopy Magnet Pockets (`Ø6.3×3.2 mm`)** | **FAIL (`P0-7`)** | **90.5%–91.8%** of rear canopy magnet pockets and **65%–100%** of fuselage rim magnet pockets are carved **in empty air** inside hollow cavities (`2.8 mm` wall vs `5.2 mm` inset). |
| **ESP32-WROOM-32D RF Keepout & Perfboard Tray Isolation** | **PASS (w/ `P1-2/3`)** | Pure PLA roof (`+17.3 mm` above 34 mm DuPont stack), `16–31 mm` from metals, `67.2 mm` from R8EF; tray gives `2.4 mm` solid PLA + `4.0 mm` airgap (`6.4 mm` above `3.5 mm` belly). |
| **X1C `256×256×250` + `18×28 mm` Exclusion & Stand CG** | **PASS** | 17/17 watertight, `≤234 mm` XY, `≤226 mm` Z (`<250 mm` X1C limit), zero `18×28 mm` hits even w/ `10 mm` brim; stand tipping `24.1°–38.8°` once cradle ridge (`P0-3C`) is fixed. |

---

## 1. Specific Audit of `LiPo_Battery_Pack` (`483.84 mm³` Historical Root Cause vs `-23.0 mm` 3S 2200 mAh Length Deficit)

### 1.1 Exact Analytical Root Cause of the `483.84 mm³` Interference (Resolved in `11:13` Revision)
- **Pre-`11:13` Geometry:** `LiPo_Battery_Pack` was modeled as `box_bounds(26.0, 131.0, -19.0, 19.0, 6.8, 36.8)` (`105×38×30 mm`), while the front-right JST-XH balance-plug partition `jst_wall` was placed inside `Y = +14.0..+28.0`:
  - Longitudinal wall `box_bounds(22.0, 41.0, 14.0, 16.4, 3.5, 18.0)` overlapped the LiPo across `X ∈ [26.0, 41.0]` (`15.0 mm`), `Y ∈ [14.0, 16.4]` (`2.4 mm`), `Z ∈ [6.8, 18.0]` (`11.2 mm`) = **`403.2000 mm³`**.
  - Transverse return wall `box_bounds(39.0, 41.4, 14.0, 28.0, 3.5, 18.0)` added non-overlapping area `[(41.0 - 39.0) × (19.0 - 16.4) + (41.4 - 41.0) × (19.0 - 14.0)] = 7.20 mm² × 11.2 mm` = **`80.6400 mm³`**.
  - Total boolean intersection: `403.2000 + 80.6400 =` **`483.8400 mm³`** (exact match to rev1 `cad_manifest.json`).
- **Verification of Current Fix (`build_enclosure.py:506-510, 999-1007`):**
  - `jst_wall` was moved outboard to `Y = +19.6..+21.8` (`X = 24.0..44.2`) inside the widened `Y = ±29.0 mm` vault (`lines 495–496`), and `LiPo_Battery_Pack` was shifted to `X = 28.0..133.0, Y = -19.0..+19.0, Z = 6.8..36.8`.
  - Verified boolean interference: **`0.0000 mm³`** for both `LiPo_Battery_Pack` and `JST_Balance_Plug`, with **`0.60 mm`** lateral clearance (`19.6 - 19.0 mm`).
  - **Residual Strap Note (`P1`):** A `1.5 mm`-thick Velcro strap wrapped around a `38 mm` pack (`Y = ±20.5 mm`) will rub `jst_wall` at `Y = +19.6 mm` unless the pack shifts `-2.5 mm` toward `-Y` (where `10.0 mm` of open floor exists between `Y = -19.0` and `Y = -29.0`). Adding a `2 mm` left guide rib at `Y = -23.5..-21.5` naturally centers the strapped pack at `Y = -1.5 mm` with `≥ 2.0 mm` clearance per side.

### 1.2 Direct Verification of `fitment-auditor`'s `-23.0 mm` Straight-Length Deficit (`[P0-4]`)
- **Exact CAD Vault Dimensions (`build_enclosure.py:42-44, 495-496, 513`):**
  - `BAY_FRONT_X0 = 24.0` to `BAY_FRONT_X1 = 136.0` (`FIREWALL_X1 = 140.0`) provides **`112.0 mm`** total straight length (`48.6 mm` clear width in `Y = -29.0..+19.6`; `58.0 mm` clear width aft of `X = 44.2`).
  - Top hatch insertion opening (`lines 480, 620–629`): fuselage cut is `X = 31.6..136.4` (`104.8 mm`), bay open cut starts at `X = 32.5` (`103.5 mm`), and `03_Hatch_Front_Battery` inner lip spans `X = 36.0..132.8` (`96.8 mm`), with `X = 24.0..32.5` tucked under a solid nose roof at `Z = 43.0 mm`.
  - Firewall cable saddle `xt60_pass` (`line 513`): `rounded_box_xy(135.0, 141.0, -27.0, -11.0, 26.0, 62.0, r=3.0)` has its **bottom sill at `Z = 26.0 mm`** (`19.5 mm` above the `Z = 6.5 mm` battery bed!).
- **Adversarial Verdict on `fitment-auditor` Claim:** **`CONFIRMED REAL BLOCKER FOR 3S 2200 mAh PACKS`**.
  - Against `module_bom_dimensions.json`'s `battery_exhibition_3s_lipo` (`106×35×25 mm` 3S 2200 mAh cell stack + `29 mm` XT60/JST-XH wire exit = `135.0×38.0×28.0 mm`), the `112.0 mm` bay has an exact **`-23.0 mm` straight-length deficit** (`6,247.7 mm³` solid collision; even a tight `+15 mm` wire bend = `121 mm` collides by `4,144.6 mm³` with the `X = 136..140` firewall).
  - While a bare `106×35×25 mm` brick (`0.0 mm³` collision) fits mathematically with `3.0 mm` front/rear gap, two stiff `12–14 AWG` silicone leads (`Ø4.2 mm` OD, `R_min ≈ 15 mm`) + 4-wire JST-XH harness **cannot** exit the end of a `106 mm` pack inside `6.0 mm` total longitudinal slack and climb to `Z = 26.0 mm` without severe kinking/insulation strain.
  - Conversely, a **3S 1300–1500 mAh / Profuse bench pack (`75–88 × 35 × 24 mm`)** fits effortlessly with `24–37 mm` of longitudinal wire-bend room.
- **Exact Line-Referenced Fix (`build_enclosure.py:42-46, 479-514`):**
  - **Option A (Hardware-truth full 3S 2200 mAh `106 mm` pack support):** Shift nose vault start `BAY_FRONT_X0 = 18.0` (`line 42`, capped at `Z = 37.0` under nose `X = 18..28`), shift firewall aft `BAY_FRONT_X1 = 146.0`, `FIREWALL_X1 = 150.0`, `MID_BAY_X0 = 150.0` (`lines 43–45` -> **`128.0 mm` vault** = `106 mm` pack + `22 mm` wire turn; `MID_BAY = 150..213 = 63.0 mm` still fits `58 mm` WROOM-32D if stops at `lines 530–531` move to `150.5..152.0` and `211.0..212.5`), extend hatch/canopy split from `136/138` to `146/148` (`lines 454, 479–486, 616–652`), and lower `xt60_pass` bottom sill (`line 513`) from `26.0` to **`12.0 mm`**.
  - **Option B (Keep `112 mm` bay for compact `≤ 90 mm` 3S 1300–1500 mAh exhibition pack):** Lower `xt60_pass` Z0 from `26.0` to **`12.0 mm`** (`line 513`: `rounded_box_xy(135.0, 141.0, -27.0, -11.0, 12.0, 44.0, r=3.0)`) so battery leads don't kink upward, and update `build_enclosure.py:1001`, `module_bom_dimensions.json`, and `docs/X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md` to specify **`Max LiPo Body Length ≤ 90.0 mm (3S 1300–1500 mAh)`**.

---

## 2. P0 Blockers — Must Fix Before Production Slicing

### `[P0-1]` Electrical Short-Circuit & Exterior Hull Breach: All Three Mid/Rear Bays Perforate the Lower Belly Chines (`1,206.0 mm³` Blow-Out, `0.00 mm` Wall) + Internal Rails Protrude `408.58 mm³` Outside OML
- **Location:** `build_enclosure.py:331-334` (`fuse_ring`), `519-531` (`bec_pocket`, `wroom_pocket`, BEC ribs, `wroom_rail_r`), `565-566` (`avionics_cavity`).
- **Root Cause & Boolean Proof:**
  - `fuse_ring` builds a 48° lower stealth chine starting from `flat_half = 0.62 * w` at `Z = 0` (`35.96 mm` at `X = 140`, `37.20 mm` at `X = 218..342`) with slope `dz/dy = 1.12`. Therefore, at `Z = FLOOR_Z = 3.5 mm`, the **exterior** hull half-width is only **`39.09 mm` (`X=140`) to `40.90 mm` (`X=330`)**.
  - Subtracting vertical-walled cavities down to `Z = 3.5 mm` cuts straight outside the hull skin:
    1. **Left 5.17V BEC Pocket (`Y = -44.0..-1.6, Z = 3.5..65.0`, `line 519`):** Exceeds exterior OML by `3.7–4.9 mm` (`512.25 mm³` breakout), slicing **five open exterior belly slots (`Z = 3.5..7.5 mm`, `tw = 0.00 mm`)** directly into the live 5.17V BEC under-board clearance zone! Meanwhile, the 4 BEC ribs (`Y = -43.5..-2.0, Z = 3.5..6.5`, `line 525`) poke **outside** the chine skin.
    2. **Right WROOM-32D Pocket (`Y = +1.6..+44.0, Z = 3.5..65.0`, `line 520`) & `wroom_rail_r` (`line 529`):** Blows **`512.51 mm³`** through the right chine (`tw = 0.00 mm` at `X = 140..145`, `208..212`, and `Z = 7.5..8.2`), while `wroom_rail_r` (`X = 145..208, Y = 38.0..43.5, Z = 3.5..7.5`) **protrudes `408.58 mm³` outside the exterior OML** as an external rectangular bar!
    3. **Rear Avionics Bay (`Y = -42.0..+42.0, Z = 3.5..70.0`, `line 565`):** Blows **`181.24 mm³`** (`tw = 0.00 mm` across `X = 227..333, Z = 3.5..5.1`, inboard of `Y = ±46.0 mm` BWB shoulders), opening **two `~106 × 1.6 mm` exterior belly slits** into the main avionics compartment!
  - *(Note: `verify_enclosure_stls.py` missed these slits because its `2.0 mm` voxel grid bridged the narrow diagonal chine openings.)*
- **Exact Fix (`build_enclosure.py:471, 519-532, 565`):**
  Construct an exact `2.8 mm`-inset inner dielectric boundary solid once in `build_fuselage_and_hatches()`:
  ```python
  fuse_inner_bound = loft_rings(
      [fuse_ring(float(x), n_pts=72, inset=2.8) for x in np.linspace(14.0, 410.0, 72)],
      cap_start=True, cap_end=True,
  )
  ```
  1. Intersect (`^`) `bec_pocket`, `wroom_pocket` (below `Z = 56.0`, or extend `fuse_inner_bound` top via a `+Z` cap above `DECK_RIM_Z`), and `avionics_cavity` with `fuse_inner_bound` (or bevel pocket bottoms above `Z = 3.5 + 1.12 * max(0, |Y| - 35.5)`), **and** intersect all internal ribs/rails (`lines 525, 528–531`) with `fuse_oml` (or `fuse_inner_bound`) so zero internal structure can ever pierce or protrude outside the `2.8 mm` dielectric shell.
  2. In `13_Avionics_Insulated_Tray` (`lines 685–687`), bevel or narrow `tray_base` bottom width from `81.4 mm` (`±40.7`) to **`74.0 mm` (`±37.0`) at `Z = 3.5..5.9`**, flaring at 45° to `81.4 mm` at `Z = 9.5 mm` so the removable tray still holds a full `96×74 mm` perfboard at `Z = 9.9 mm` while nesting cleanly inside the chine!

### `[P0-2]` Wing Rectangular Spar Socket Perforates Lower Wing Skin (`0.00 mm` Wall from `Y = 97..122 mm`)
- **Location:** `build_enclosure.py:587` (`build_fuselage_and_hatches`) & `711, 735-741` (`build_wings`).
- **Root Cause & Boolean Proof:**
  - The wing has `+6.0 mm` dihedral (`z_off = WING_ROOT_Z + f * 6.0`, `line 719`) and chord taper (`154 -> 94 mm`), causing the lower NACA 4412 skin to rise above `Z = 26.90 mm` (`SPAR_Z_CENTER - 5.30 mm`) outboard of `Y = 96 mm`.
  - Measured lower skin thickness under `wing_spar_sock`: `0.84 mm` at `Y = 76.5`, `0.43 mm` at `Y = 86.1`, `0.03 mm` at `Y = 95.7`, and **`0.00 mm` (complete through-hole!) across `Y = 97.0..122.0 mm`**, while upper skin has `9.0–9.8 mm` of solid plastic. (This perforation is also the exact cause of the dark chevron artifact seen in `03_internal_electronics_fit.png`.)
- **Exact Fix (`build_enclosure.py:587, 711, 736`):**
  1. Raise `SPAR_Z_CENTER` in **both** `line 587` and `line 711` from `WING_ROOT_Z + 1.2` (`32.2 mm`) to **`WING_ROOT_Z + 4.0`** (`35.0 mm`).
  2. Optionally tilt `wing_spar_sock` by the wing's `1.72°` dihedral or cap `y_r1 = sign * (WING_ROOT_Y + 45.5)` — at `SPAR_Z_CENTER = 35.0 mm`, minimum lower wing skin increases from `0.00 mm` to **`≥ 2.4 mm`** across the entire `46 mm` socket while upper skin stays **`≥ 6.2 mm`**.

### `[P0-3]` Three Hard Part-to-Part Mechanical Collisions (`10,876.6 mm³` Total Interference) Blocking Assembly & MPU6050 Level Seating
1. **`07/08_VTail` vs `02_Fuselage_Rear` (`4,456.9 mm³` Left + `4,458.9 mm³` Right = `8,915.8 mm³` collision) (`lines 783-798`):**
   - Flat-rooted V-tail fins are translated to `(Y = ±21.0, Z = 33.0)` at `±45°` without a matching flat pocket on the curved tailcone (`X = 368..432, |Y| = 17.6..38.2, Z = 29.6..50.1`). Printed V-tails hit the curved tailcone early and cannot seat.
   - **Exact Fix:** Keep the V-tail roots flat (essential for upright `Z=0` printing!) and subtract an expanded (`+0.30 mm` offset) shallow V-tail root seating pocket (`s = -2.5..+4.0 mm` along the 45° fin axis) from `fuse_rear` right after `line 613`.
2. **`14_Structural_Joiner_Spars` V-Tail Spars (`48.0 mm` long) Bottom Out `9.0 mm` Short (`648.0 mm³` collision/side) + `0.90 mm` Thin Fin Wall (`lines 609, 790, 879-880`):**
   - Tailcone socket (`line 609`: `cube([12.6, 30.0, 6.6], center=True).translate([0, sign*6.0, 0])`) extends only to `s = -9.0 mm` inside `02_Fuselage_Rear`. Fin socket (`line 790`) extends to `s = +30.0 mm`. **Total combined socket length is `39.0 mm`**, so the **`48.0 mm` V-tail spar** stops `9.0 mm` short (`9 × 12 × 6 = 648.0 mm³`)! Furthermore, at `s = +30.0 mm` in the tapered NACA 0012 fin, half-thickness is only `4.20 mm` vs `3.30 mm` socket half-height (`0.90 mm` thin skin!).
   - **Exact Fix:** In `line 790`, shorten fin socket depth from `30.0` to **`22.0 mm`** (`min_skin` improves to `≥ 1.35 mm`); in `line 609`, shift tailcone socket `.translate([0, sign * 2.0, 0])` (`s = -13.0..+17.0`, `13 mm` deep in solid tailcone, `0.0 mm³` breach into `tail_hollow`); and in `lines 879–880`, shorten V-tail joiner spars from `48.0 mm` (`82..130`) to **`33.5 mm`** (`82.0..115.5`, giving `1.5 mm` axial relief inside `35.0 mm` total socket depth).
3. **`16_Display_Stand_Pylon` vs `01_Fuselage_Front` (`470.20 mm³`) & `02_Fuselage_Rear` (`842.54 mm³`) = `1,312.74 mm³` Collision (`lines 328, 984-988`):**
   - `470.20 mm³` (`X = 186..218, Y = ±43.5, Z = 0..6.54`) is the stand cradle hitting the protruding front BEC ribs & `wroom_rail_r` (resolved by `[P0-1]`).
   - `842.54 mm³` (`X = 218..294, Y = ±37.8, Z = 0.0..0.57`) occurs because `fuse_ring(..., inset=-0.45)` (`line 328`) clamps `zb = 0.0` (`inset if inset > 0 else 0.0`), and `line 988` then calls `fuse_seat_cut.translate([0.0, 0.0, +0.15])` — **lifting** the cutter `+0.15 mm` *above* `Z = 0.0` (with polygon chord error up to `+0.57 mm`), leaving plastic ridges on the cradle floor that prevent the flat belly from resting at `0.0°` pitch/roll (corrupting MPU6050 bench level `≤ ±0.5°`)!
   - **Exact Fix (`line 988`):** Change `.translate([0.0, 0.0, 0.15])` to **`.translate([0.0, 0.0, -0.35])`** and subtract `box_bounds(STAND_CX - 56.0, STAND_CX + 56.0, -39.0, 39.0, -0.35, 16.0)` from `cradle` so the flat `Z = 0.0` belly seats dead-level (`0.00°` pitch/roll, `0.000 mm³` interference).

### `[P0-4]` Front LiPo Vault `-23.0 mm` Deficit for 3S 2200 mAh Pack + High `Z = 26.0 mm` XT60 Pass-Through Sill
- Detailed in **Section 1.2** above (`build_enclosure.py:42-45, 495-496, 513`). Apply Option A (`128 mm` vault + `Z = 12 mm` sill) or Option B (`Z = 12 mm` sill + `≤ 90 mm` 3S 1300–1500 mAh spec alignment).

### `[P0-5]` USB-C Service Port Tunnel Blocks Inboard Dual-USB-C Port & Forms an Unusable 90° Blind L-Turn
- **Location:** `build_enclosure.py:571-572` (`usbc_channel`, `usbc_side_exit`), `699` (`tray_usbc_cut`), `1044` (`ESP32_S3_N16R8`).
- **Root Cause & Geometry Proof:**
  - Real dual-USB-C `ESP32-S3-DevKitC-1 N16R8` clones measure **`69.0 × 28.0 mm`** (`26.0 mm` modeled at `line 1044`). On the `90×70 mm` perfboard (`Y = 0..28 mm`, `Z_pcb ≈ 20.0 mm`), its two aft-facing (`+X`) USB-C receptacles (`UART0` CH343 + native `USB-CDC`, both used per `firmware_wifi/README.md:49, 89, 101`) sit at `X = 315.0 mm`, centered at **`Y ≈ +8.5 mm` and `Y ≈ +19.5 mm`**.
  - `usbc_channel` (`X = 334..362, Y = 12.0..28.0, Z = 18..32`) and `tray_usbc_cut` (`Y = 10.0..30.0`):
    1. **Block the inboard USB-C port (`Y ≈ +8.5 mm`)**, whose `12.5 mm`-wide cable overmold requires clearance down to `Y = +2.0 mm`.
    2. Terminate in a **blind dead-end wall at `X = 362.0 mm`** inside the tailcone, branching 90° sideways into `usbc_side_exit` (`X = 346..362` = `16.0 mm` wide, `Y = 22..62`). A rigid USB-C plug (`24–30 mm` overmold + `15 mm` bend radius + `7 mm` unplug stroke) **cannot** negotiate a 90° turn inside a `16×14 mm` pocket nor be plugged in from outside! Meanwhile `usbc_side_exit` leaves an unsealed `16×14 mm` hole through the right fuselage flank.
- **Exact Fix (`build_enclosure.py:571-572, 699, 1044`):**
  - Update `ESP32_S3_N16R8` mockup width to `28.0 mm` (`box_bounds(246.0, 315.0, 0.0, 28.0, ...)`, `line 1044`) and widen `tray_usbc_cut` to `Y = 0.0..31.0` (`line 699`).
  - Either **(A)** provide true external plug-in access by rotating the carrier/S3 `90°` so both USB-C ports face `+Y` at `Y ≈ +36 mm` aligned with a straight `32 × 12 mm` right-side service port + printable snap-in blanking cap (matching `docs/X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md:70-71`), **or (B)** remove `usbc_side_exit` (`line 572`, sealing the exterior hull for IP2X safety), widen `usbc_channel` to `Y = 1.0..30.0, X = 334..358` (`line 571`) for open-canopy right-angle/ribbon USB-C bench diagnostics, and update `docs:70-71` to reflect top-canopy service access.

### `[P0-6]` RadioLink R8EF Antenna Guide Slot Is a 100% Sealed Blind Pocket (`0.0 mm²` Exit)
- **Location:** `build_enclosure.py:570` (`antenna_slot = box_bounds(334.0, 344.0, -34.0, -24.0, 38.0, 48.0)`).
- **Boolean Proof:** `antenna_slot` penetrates `8.0 mm` aft of `AVIONICS_X1 = 336.0` at `Y = -34..-24` and terminates in **100.0% solid PLA** (`0.0 mm³` intersection with `tail_hollow` at `Y = -20..+20`, and `0.0 mm³` breakout through exterior OML at `Y ≈ -55 mm`). The R8EF `150 mm` coaxial antenna has no exit path.
- **Exact Fix (`build_enclosure.py:570`):**
  Connect `antenna_slot` smoothly into `tail_hollow` (`box_bounds(334.0, 345.0, -28.0, -14.0, 38.0, 45.0)`) **and** drill two `Ø3.2 mm` 90°-V diversity antenna exit tubes out of the upper-left/upper-right dielectric tailcone at `X = 362.0` (`≥ 67 mm` from WROOM-32D, zero metal/carbon proximity, matching `docs:65-66`).

### `[P0-7]` Non-Functional Magnet Pockets (`91%` in Empty Air on Rear Canopy, `65%–100%` in Empty Air on Fuselage Rim)
- **Location:** `build_enclosure.py:644-647` (Front Hatch magnets), `650, 671-682` (Rear Canopy magnets).
- **Root Cause & Boolean Proof:**
  - `04_Canopy_Rear_Avionics` has a `2.8 mm` shell thickness (`inset=2.8`, `line 650`), so solid canopy rim material at `Z = 56.0 mm` only exists across `|Y| ∈ [w_rim - 2.8, w_rim]`.
  - Lines `671–682` drill `Ø6.3 × 3.2 mm` pockets centered at `my_safe = w_rim - 5.2` (`|Y| = 38.65, 42.68, 42.94, 41.20 mm`). Result: **90.5%–91.8% of every canopy magnet cylinder is subtracted from empty air inside the canopy dome!**
  - Simultaneously, on `01_Fuselage_Front` and `02_Fuselage_Rear`, `wroom_pocket` (`|Y| ≤ 44.0`) and `avionics_cavity` (`|Y| ≤ 42.0`) extend outboard past `my_safe`, so **65%–100% of the mating fuselage magnet pockets (`101.7 / 102.9 mm³` at `X=156`!) are also drilled in empty cavity air!** Front hatch pockets (`line 644`, `my = ±30.0`) similarly sit `48%–55%` in air and breach `29.6 mm³` into `lipo_cavity_open`.
- **Exact Fix (`build_enclosure.py:644-647, 671-682`):**
  Before subtracting the `r = 3.15 mm` magnet holes (and shifting alignment tabs clear of `mx`), union solid **`r = 5.4 mm` (`Ø10.8 × 4.5 mm`) internal magnet bosses** onto both the lid inner wall and fuselage upper deck wall (intersected with `canopy_outer` / `fuse_oml` so zero external surface dimple occurs):
  ```python
  boss_lid  = (cyl_z(mx, sy * my_safe, DECK_RIM_Z, DECK_RIM_Z + 4.4, 5.4, 28) ^ canopy_outer)
  boss_fuse = (cyl_z(mx, sy * my_safe, DECK_RIM_Z - 4.5, DECK_RIM_Z, 5.4, 28) ^ fuse_oml)
  ```
  Apply the identical `r = 5.4 mm` internal boss pair at `FRONT_HATCH_Z = 47.0` for `03_Hatch_Front_Battery` & `01_Fuselage_Front`.

---

## 3. Real Module Envelopes, RF Keepout & Electrical Short-Circuit Safety Audit (`P1` Items & Verified Clearances)

### 3.1 Module-by-Module Envelope & Jumper Bend-Radius Verification

| Hardware Module (`firmware_wifi/README.md` + BOM) | Real Worst-Case Envelope (mm) | Modeled Mockup (`lines 999–1052`) | Exact 3D Boolean Result & Clearance Margin |
|---|---|---|---|
| **ESP32-S3-DevKitC-1 N16R8** (Dual-USB-C + headers/DuPont) | `69×28` bare; `72×31×35` w/ vertical DuPont + 10 mm bend (`72×31×22` socketed) | `69×26×17.5` (`Z=18.9..36.4`) | **`0.000 mm³` collision** at real `28 mm` width AND full `35 mm` vertical DuPont stack (`Z_top=46.6 mm` vs `Z_ceiling=77.0 mm` -> **`+30.4 mm` vertical headroom**). Fix USB-C access per `[P0-5]`. |
| **MPU6050 (GY-521)** (`GPIO9/10` I2C, `3.3V`) | `20.8×15.6×3.1` bare; `23×18×30` straight DuPont; `23×38×14` 90° header | `21×16×6` under S3 (`Z=11.9..17.9`) | **Under-S3 fits (`1.0–2.1 mm` Z gap) ONLY if direct male-pin soldered flat (`≤7 mm` tall, zero DuPont).** If using DuPont jumpers (`30 mm`), mount beside S3 at `Y=-32..-14` (`+36 mm` canopy headroom, `0.000 mm³` collision). Verify `+X=RIGHT, +Y=FRONT` (`Config.hpp`). |
| **RadioLink R8EF SBUS** (`GPIO18` `Serial2`) | Vertical: `22×12×62` on header; Horizontal: `74×23×15` (incl. JR plug + 10 mm bend) | Vertical `22×12×62` (`Z=11.9..73.9`, `Y=-24..-12`) | **Both fit (`0.000 mm³`)!** Note true min vertical canopy clearance at `Y=-24` is **`+4.85 mm`** (`Z_ceil=78.75 mm`, not `+10 mm` in `line 54` comment; moving to `Y=-16..-4` yields `+8.5 mm`). Fix sealed antenna exit per `[P0-6]`. |
| **ESP32-WROOM-32D Wi-Fi Relay** (`GPIO16/17` 500k UART, `8.5 dBm` SoftAP) | `58×28.5` bare; `60×30.5×34` w/ bottom pins + top DuPont + 10 mm bend | `55×28×29` (`Z=7.8..36.8`) | **`0.000 mm³` collision** even at full `60.0×30.5×34.0 mm` BOM envelope (`Z_top=41.5 mm`, **`+17.3 mm` below canopy**; rails `Y=8..38` = `30.0 mm` trench w/ `4.0 mm` bottom pin airgap, stops `X=146.5..206.5` = `60.0 mm`). |
| **WROOM-32D 2.4 GHz PCB Antenna RF Keepout** | `≥10 mm` from metals/LiPo/perfboard; `≥20 mm` from R8EF; pure PLA dome | Right Mid-Bay (`X=149..204, Y=9..37`) | **PASS:** 100% dielectric PLA roof/wall; if antenna faces **`-X` (front)**: `16.0 mm` to LiPo, `22.0 mm` to BEC, `36.3 mm` to XT60, `91 mm` to R8EF; if **`+X` (aft)**: `31.0 mm` to Perfboard, `22.0 mm` to BEC, `67.2 mm` to R8EF, `22.8 mm` to wire notch. (`-X` orientation avoids `X=196..212` jumper bundle.) |
| **5.17V BEC + Mated XT60 + Power Switch** | BEC `73×23×12` (incl. 30 mm wire bends); XT60 `64×20×12.5`; KCD1 switch `23×17×26` | BEC `50×26×16`; XT60 `38×17×17`; **Switch omitted** | `72.0×42.4 mm` Left Mid-Bay fits BEC (`50 mm` body + `22 mm` flexible wire slack) + XT60 above on `3.0 mm` dielectric ribs (`3.2 mm` center PLA firewall to WROOM, `12.0 mm` dual bulkhead to Avionics). **See `[P1-1]` for missing KCD1 switch.** |
| **Copper Perfboard + Under-Board Solder Tails** | `90×70×1.6 mm` + `≤3.0 mm` solder pins (`≥4.0 mm` airgap req) + `65×40×15` bus | `90×70×1.6` at `Z=10.0..11.6`, well `Z=6.4..9.9` | **PASS:** `13_Avionics_Insulated_Tray` (`lines 684–703`) provides `2.4 mm` solid PLA base (`Z=3.5..5.9`) + **`4.0 mm` open solder-pin air well (`92×68.4 mm`)** above `3.5 mm` fuselage belly (`6.4 mm` total tray dielectric stack, `9.9 mm` above table). |

### 3.2 Electrical Safety & Mechanical Polish Issues (`P1-1` through `P1-6`)

- **`[P1-1]` Missing Main Power Cutoff Switch (`power_isolation_switch`) Panel Cutout:**
  - `module_bom_dimensions.json:296-326` requires an external safe cutoff switch (`KCD1-101` mini rocker, `19.2 × 13.0 mm` panel cutout, `23×17×26 mm` envelope) between LiPo/XT60 and 5.17V BEC so operators don't have to pop the hatch to kill power in an emergency. Add a recessed `19.4 × 13.2 mm` mount pocket (plus a printable snap-in blanking plug for switchless builds) on the upper left BEC bay flank (`X = 172..191.4, Z = 34..47`, replacing 2 louvers).
- **`[P1-2]` IP2X Probe/Drop Hazard — Unglazed `26 × 14 mm` Top LED Skylight & `3.5–4.0 mm` Wide Louvers (`lines 534, 577, 663, 667`):**
  - `led_viewport` (`rounded_box_xy(266.0, 292.0, -7.0, 7.0, 78.0, 92.0, r=3.0)`, `line 663`) cuts a **`26.0 × 14.0 mm` open hole directly over live `ESP32-S3` `5V`/`3.3V`/GPIO headers**! Any dropped staple, screw, or metal pen tip falls straight onto the powered flight controller. **Fix:** Replace with three **`2.2 × 12.0 mm` IP2X-compliant sight slits** (or a `Ø4.5 mm` WS2812 viewport over `GPIO48` with an internal clear filament/PETG window slot).
  - Narrow BEC side louvers (`4.0 mm -> 2.4 mm`, `line 534`), rear canopy louvers (`3.5 mm -> 2.4 mm`, `line 667`, raising `Z0` from `62.0` to `69.0 mm` to eliminate the 4 sharp internal hanging ceiling teeth flagged in `04_xray_side_clearance.png`), and tailcone louvers (`3.5 mm -> 2.4 mm`, `line 577`) to meet **`≤ 3.0 mm` IP2X** finger/probe safety (`module_bom_dimensions.json:45`).
- **`[P1-3]` Front Bulkhead Alignment Pin Holes Breach `41.0 mm³` Into BEC/WROOM Bays & Open Top Wire Notch (`lines 537, 550-553`):**
  - Lower alignment pin sockets `(±44.0, 20.0)` (`X = 207.5..228.5, r = 2.70 mm`, `line 551`) pierce **`4.5 mm` (`41.0 mm³`)** into the rear outer corners of `bec_pocket` and `wroom_pocket` (`X = 140..212`)! **Fix:** Move lower pin Y-coordinates outboard to `(±48.5, 24.0)` (inside the solid `Y = 44..58` fuselage flank) or reduce pin socket depth to `5.5 mm/side` (`10.0 mm` pins).
  - `center_wire_notch` (`box_bounds(196.0, 212.0, -3.0, 3.0, 40.0, 60.0)`, `line 537`) is open through `DECK_RIM_Z = 56.0`, allowing 5.17V/GND wires to pinch under `04_Canopy_Rear_Avionics`! **Fix:** Cap at `Z = 42.0..51.5` (`9.5 × 6.0 mm` **closed** dielectric tunnel with `4.5 mm` solid top bridge; note `wire_tunnel` at `line 547` is already properly closed `28 × 22 mm` at `Z = 16..38`).
- **`[P1-4]` Print-Bed Rim Floating Overhang on `03_Hatch_Front_Battery` & `04_Canopy_Rear_Avionics` (`lines 620-629, 654-660, 1055`):**
  - Because `04_Canopy_Rear_Avionics` has `4.0 mm` downward guide tabs (`Z = 52..56`, `lines 656–659`) and `03_Hatch_Front_Battery` has a `3.5 mm` downward step lip (`Z = 43.5..47`, `line 622`), `orient_for_printing` places the **bottom of those thin internal tabs** at `Z = 0.0`, leaving the entire visible outer flush perimeter rim of both lids floating `3.5–4.0 mm` in mid-air! With `plate_fuselage.json` (`tree_organic` supports), that forces support interface scarring along the entire visible flush fuselage mating seam.
  - **Fix:** Chamfer the bottom of the inner guide tabs at 45° and either **(a)** print the guide tabs as separate drop-in/glued alignment keys (or put upward inner guide lips on the fuselage bays instead of downward lips on the lids so both lids sit **100% flat on `Z = DECK_RIM_Z / FRONT_HATCH_Z` with zero perimeter supports!**) — putting the `3.5 mm` raised inner lip on `01/02_Fuselage` instead of `03/04` eliminates **100%** of lid rim supports while improving dust/drip sealing!
- **`[P1-5]` Joint Tolerance Tuning (`17_Nose_Sensor_Pod` & `16_Display_Stand_Pylon` Tenon):**
  - All primary structural joints use clean PLA tolerances (`0.20–0.38 mm/side`): Wing spars `0.30 mm/side` (`74.0 mm` in `75.5 mm` socket), Wing anti-rotation D-pins `0.25 mm/side` (`32.0 mm` in `38.0 mm`), Bulkhead pins `0.20 mm/side` (`19.0 mm` in `21.0 mm`), Bulkhead tongue/groove `0.40 mm/side`, Nacelle pins `0.25 mm/side` (`12.5 mm` in `14.0 mm`), Prop bore `0.25 mm/side` (`Ø6.10` on `Ø5.60`).
  - However, `17_Nose_Sensor_Pod` plug (`17.8×13.2 mm` in `18.6×14.0 mm` socket, `lines 540, 889`) has `0.40 mm/side` (`0.80 mm` total slop -> droops without glue; tighten to **`0.18–0.20 mm/side`**), and `16_Display_Stand_Pylon` base tenon (`0.30 mm/side`, `lines 955–967`) benefits from tightening to **`0.15–0.20 mm/side`** so the `1.13 kg` aircraft doesn't rock `~1.4°` in the stand mortise if Dry-Assembled without glue.
- **`[P1-6]` Five Documentation vs. CAD Inconsistencies (`docs/X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md` vs `build_enclosure.py` & `slicer_profiles/`):**
  1. **USB-C Port Alignment & Blanking Plug (`docs:70-71`):** Guide states S3 USB-C aligns directly with a side-wall opening (`5 mm` margin + exhibition blanking cap `tapa/mat kapak`); CAD points S3 `+X` into a 90° tailcone pocket and exports no blanking cap STL (`[P0-5]`).
  2. **R8EF 90°-V External Antennas (`docs:65-66`):** Guide instructs routing R8EF antennas outside in a 90° V (`≥3 cm` from ESP32); CAD has a single sealed blind pocket (`[P0-6]`).
  3. **WROOM-32D Antenna Facing Outward (`docs:64`):** Guide states card end faces outward near enclosure wall; CAD mounts WROOM longitudinally (`±X`).
  4. **M2/M2.5 Brass Heat-Set Inserts (`docs:24, 90`):** Guide references screw bosses / M2–M2.5 brass inserts; CAD uses magnet-only retention (with broken magnet bosses `[P0-7]`).
  5. **Wing Print Orientation & Slicer Preset Values (`docs:16, 22-24` vs `slicer_profiles/`):** Guide recommends horizontal/diagonal wing layout (`4–5 mm` brim, `0.16–0.20 mm` layer, `30–50%` aux fan), whereas `plate_wings_vertical.json` slices wings **vertically (`226 mm` Z)** at `0.12 mm` layer height with a `10 mm` tight brim and `15–20%` aux fan. *(Hardware wiring table in `docs:49-61` is **100% faithful** to `firmware_wifi/README.md`.)*

---

## 4. Bambu Lab X1C / P2S Bed Compliance & Display Stand CG Balance Verification

- **Build Volume & X1C Front-Left `[0..18] × [0..28] mm` Exclusion Zone (`PASS`):**
  - All `17/17` STLs are strictly 2-manifold watertight (`manifold3d` `NoError`), positive volume, and fit comfortably inside both **P2S (`256×256×256 mm`)** and **X1C (`256×256×250 mm` effective Z limit)**:
    - Largest XY part: `02_Fuselage_Rear` (`234.0 × 152.0 × 62.2 mm` -> `22.0 mm` X margin, `104.0 mm` Y margin).
    - Tallest Z part: `05/06_Wing` (`154.09 × 34.65 × 226.00 mm` -> **`24.0 mm` Z headroom** below X1C `250 mm` ceiling).
  - **Exclusion Zone Check (`[0..18] × [0..28] mm`):** Tested all 17 parts centered at `(128, 128)` at both `0°` and `90°` rotations with `0 mm`, `6 mm`, and `10 mm` brims -> **`0` overlaps** (widest part `02_Fuselage_Rear` w/ `6 mm` brim spans `X = 5.0..251.0`, `Y = 46.0..210.0`, clearing `Y = 28.0` by `+18.0 mm`). *Multi-part plate packer in `parallel_slice.py` must continue enforcing `!(x < 18 && y < 28)` including brim.*
- **Display Stand CG & Static Tipping Stability (`PASS` once `[P0-3C]` ridge is removed):**
  - Computed 3D mass & center-of-gravity from exact shell surface area (`3–4` walls) + `15%` (`25%` stand) Gyroid infill (`ρ_PLA = 1.24 g/cm³`):
    - Printed airframe: **`866 g`** at `CG_airframe = (257.0, 0.0, 36.5) mm`; Stand (`15_Base` `197 g` + `16_Pylon` `101 g`): **`298 g`** centered on `STAND_CX = 240.0 mm` (`142 × 208 mm` base footprint: `X ∈ [169.0, 311.0]`, `Y ∈ [-104.0, +104.0]`, `Z_table = -124.0 mm`).
    - **Loaded w/ 150 g LiPo + all electronics (`1,429 g` total):** `X_cg = 232.8 mm`, `Z_cg = 130.3 mm` above table -> **`+63.8 mm` front margin (`26.1°` fwd tip)**, **`+78.2 mm` rear margin (`31.0°` aft tip)**, **`38.5°` roll tip**.
    - **Loaded w/ heavy 200 g 3S 2200 mAh LiPo (`1,479 g` total):** `X_cg = 227.6 mm` -> **`24.1°` fwd tip**, **`32.5°` aft tip**, **`38.3°` roll tip**.
    - **Unloaded / LiPo removed for service (`1,279 g` total):** `X_cg = 250.6 mm` -> **`32.4°` fwd tip**, **`25.2°` aft tip**, **`38.8°` roll tip**.

---

## 5. P2 Minor Polish & Printability Notes

1. **`[P2-1]` Fragile Cantilevered Pitot Tip (`17_Nose_Sensor_Pod`, `line 907`):** `Ø2.30 mm × 10.5 mm` PLA Pitot probe (`r = 1.15 mm`) snaps easily during exhibition handling; thicken to `r = 1.55 mm` (`Ø3.1 mm`) with a `3.0 mm` base fillet cone.
2. **`[P2-2]` Tray Zip-Tie Slots Pierce `tray_base` (`13_Avionics_Insulated_Tray`, `line 702`):** Zip-tie slots cut down to `FLOOR_Z - 0.5`, piercing the `2.4 mm` tray floor (`3.5 mm` fuselage floor underneath still maintains full external dielectric isolation, but threading a zip-tie requires lifting the tray out — expected and fine, just add `2.0 mm` underside horizontal bridge channels at `Z = 3.5..5.0` so zip-ties sit flush under `tray_base` without rocking the tray `+1.5 mm`!).
3. **`[P2-3]` Asymmetric Left-Only Fuselage Louvers (`line 534`):** Left BEC bay has 5 flank louvers while Right WROOM bay is smooth; adding shallow `1.2 mm` blind cosmetic matching recesses on `+Y` balances top-planform symmetry without exposing WROOM to dust/probes.
4. **`[P2-4]` Stand Nameplate Single-Color Contrast (`lines 945-949`):** Embossed `1.4–1.8 mm` `SUPERNOVA` text on `15_Display_Stand_Base` has crisp Z-separation (`Z = 15.8..17.6 mm`), ideal for a filament pause/AMS color swap at `Z = 16.20 mm` (document exact layer `#135` at `0.12 mm` in `docs/`).
5. **`[P2-5]` Fuselage Longitudinal Loft Sampling (`lines 371-377`):** Increasing longitudinal stations in `build_fuselage_oml_solid()` from `~98` to `~150` (`n_pts = 96`) eliminates subtle chordal faceting under `0.12 mm` Arachne outer walls while keeping STL size `< 1.2 MB`.
