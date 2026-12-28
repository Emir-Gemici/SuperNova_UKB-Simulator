# SuperNova Exhibition PLA Slicing Specification — Bambu Lab X1 Carbon vs. P2S

> **Validated Against:** Bambu Studio `02.07.01.62` native BBL profiles (`C:\Program Files\Bambu Studio\resources\profiles\BBL\`)  
> **Target Material:** Exhibition-grade PLA (Matte PLA recommended for display fuselage/wings; Basic/Tough PLA for internal structural spars & tray)  
> **Design Priority:** Print time is **not** limited. Parameters prioritize sleek gallery-grade aerodynamic finish, minimal layer lines & VFA (Vertical Fine Artifacts), invisible scarf Z-seams, crisp overhangs, tight interlocking joint tolerances, and zero corner warping on long thin wings/fuselages.

---

## 1. Profile Inventory (`slicer_profiles/`)

All base JSON profiles are **fully flattened standalone CLI profiles** (recursively resolving Bambu Studio's `inherits` chains and `include` G-code templates). Testing with `bambu-studio.exe --load-settings` proved that unflattened system profiles silently fall back to 0.20 mm layers, 200×200 mm bed bounds, `0` filament density, and generic `G28` start G-code in CLI mode.

| File | Printer / Scope | Purpose |
|---|---|---|
| `x1c_machine_04.json` | X1 Carbon (`BL-P001`, `GM001`) | 0.4 mm hardened steel nozzle, 256×256×250 mm, front-left `18×28 mm` cutter exclusion zone, Micro Lidar enabled, full X1C G-code templates |
| `x1c_process_exhibition_pla.json` | X1 Carbon (`BL-P001`) | 0.12 mm exhibition PLA process profile (`55 mm/s` outer wall, `1500 mm/s²` outer accel, scarf seam `external`, `xy_hole_compensation: 0.04 mm`, `support_top_z_distance: 0.22 mm`) |
| `x1c_filament_pla.json` | X1 Carbon (`BL-P001`) | Exhibition PLA thermal & cooling (`215/210 °C` nozzle, `60/58 °C` Textured PEI, `30%` left aux fan, X1C `M106 P3` + `M142 P1` chamber exhaust G-code) |
| `p2s_machine_04.json` | P2S (`N7`, `GM049`) | 0.4 mm hardened steel nozzle, 256×256×256 mm, `bed_exclude_area: []`, `wrapping_exclude_area`, right-side aux fan, full P2S G-code templates including `M145 P0` Adaptive Airflow |
| `p2s_process_exhibition_pla.json` | P2S (`N7`) | 0.12 mm exhibition PLA process profile (`60 mm/s` outer wall, `1800 mm/s²` outer accel, `smooth_coefficient: 1`, `monotonic_travel_into_wall: 45.0`, scarf seam `external`, `xy_hole_compensation: 0.02 mm`, `support_top_z_distance: 0.20 mm`) |
| `p2s_filament_pla.json` | P2S (`N7`) | Exhibition PLA thermal & cooling (`215/210 °C` nozzle, `60/58 °C` Textured PEI, `first_x_layer_fan_speed: 0%`, `25%` right fresh-air aux floor ramping layers 3→8, clean `filament_start_gcode` preserving `M145 P0`) |
| `plate_fuselage.json` | Fuselage / Canopy / Hatch | Selective `outer_only` 6 mm brim (`234 + 12 = 246 mm < 256 mm`), build-plate-only `tree_organic` supports (**zero** interior cable-channel supports) |
| `plate_wings_vertical.json` | Vertical Wings (226 mm Z) & V-Tails (9.7 mm base) | Wide `10 mm` tight (`0.08 mm` gap) `outer_only` brim, zero supports, `45 mm/s` outer wall, `1000 mm/s²` outer accel, progressive `enable_height_slowdown` (80→230 mm), ultra-low aux fan (`20%` X1C / `15%` P2S) |
| `plate_stand_ironing.json` | Display Stand Base & Pylon | Top-surface `zig-zag` ironing (`30 mm/s`, `12%` flow, `0.15 mm` spacing), 4 walls + 25% Gyroid infill for low-CG weight, 6 mm `outer_only` brim |
| `plate_structural_precision.json` | Avionics Tray, Joiner Spars, Nacelles, Props, Nose Pod | 4 walls + 30% Gyroid strength, `tree_slim` build-plate-only supports, `8 s` min layer time for tiny aerodynamic tips |
| `parallel_slice.py` | Batch Automation | Concurrent `ThreadPoolExecutor` slicer for X1C & P2S with preset merging, `printer_model_id` injection, strict `outside="false"` + MD5 verification, and JSON summary |

---

## 2. Exact X1 Carbon (`BL-P001`) vs. P2S (`N7`) Hardware & Slicing Differences

Every difference below is anchored directly in Bambu Studio `02.07.01.62`'s official BBL machine/process/filament definitions and firmware G-code templates.

| Parameter / Subsystem | Bambu Lab X1 Carbon (`BL-P001`) | Bambu Lab P2S (`N7`) | Engineering Rationale |
|---|---|---|---|
| **Model ID / Setting ID** | `BL-P001` / `GM001` | `N7` / `GM049` | Required in `Metadata/slice_info.config` for Bambu Handy / LAN printer validation (`parallel_slice.py` injects & verifies post-slice because CLI leaves `printer_model_id=""`). |
| **Usable Build Volume & Exclusion Zones** | `256 × 256 × 250 mm`; front-left cutter keepout `["0x0","18x0","18x28","0x28"]`; `extruder_offset: 0x2` | `256 × 256 × 256 mm`; `bed_exclude_area: []`; rear `wrapping_exclude_area: 153..216 × 235..256` | X1C reserves front-left `18×28 mm` for the mechanical filament cutter arm and caps `printable_height` at 250 mm; P2S clears the full 256 mm Z height. |
| **Chamber Cooling & Venting Architecture** | **Passive enclosed chamber + rear exhaust fan.** `filament_start_gcode` runs `M106 P3 S200` (bed > 55 °C) / `S150` (> 50 °C) + `M142 P1 R35 S40`. **Operator MUST prop top glass or crack front door for multi-hour PLA prints.** | **Adaptive Airflow System (automated external fresh-air intake flap).** `machine_start_gcode` checks `min_vitrification_temperature <= 50` and engages `M145 P0` (Cooling Mode: draws ambient air outside the enclosure) + `M142 P6 R30 S40 U0.3 V0.8`. `filament_start_gcode` stays empty so it does not clobber the airduct state machine. Prints reliably with door/lid closed. | **Critical Pitfall:** Never raise `temperature_vitrification` above `50 °C` to silence Bambu's level-3 `1000C001` notice—doing so forces P2S into `M145 P1` (heating recirculation mode) and causes PLA heat creep/jams! |
| **Auxiliary Fan Location & Draft Profile** | **Left wall** (`fan_direction: "left"`), recirculating warmer internal chamber air. Tuned to **`30%`** base (`20%` on vertical wings), off for first `4` layers. | **Right wall** (`fan_direction: "right"`), intaking **colder outside ambient air**. Stock P2S blasts `first_x_layer_fan_speed: 40%` on layer 1! Tuned to **`0%`** initial layers, gentle ramp layers `3 → 8` to **`25%`** floor (`15%` on vertical wings), after which `M142 P1 R30 S40 U{floor} V1.0` modulates automatically if chamber rises above 30 °C. | High side-fan drafts chill the facing edge of 200+ mm PLA wings/fuselages asymmetrically, causing corner lift right through a brim. Because P2S blows cooler outside air, its aux floor is set 5% lower than X1C and ramped gently over 5 layers. |
| **Bed Plate Support & Temps** | Textured PEI: **`60 °C` init / `58 °C` body**. Smooth PEI: `60 / 58 °C`. SuperTack: **`45 °C`**. Engineering Plate: `0 °C` (not used for PLA). Supports Cool Plate (`35 °C`). | Textured PEI: **`60 °C` init / `58 °C` body**. Smooth PEI: `60 / 58 °C`. SuperTack: **`40 °C`** (factory P2S calibration). Engineering Plate: **`55 °C`**. `not_support_bed_type: "Cool Plate"`. | `60 °C` initial layer locks narrow wing roots and 234 mm fuselage corners firmly onto Textured PEI; `58 °C` body sustains grip without softening bottom layers. |
| **Outer Wall Speed & Acceleration (VFA Control)** | Outer wall: **`55 mm/s`**, accel **`1500 mm/s²`**; travel `400 mm/s`; `smooth_coefficient: 150`; `monotonic_travel_into_wall: 0.0` | Outer wall: **`60 mm/s`**, accel **`1800 mm/s²`**; travel `450 mm/s`; `smooth_coefficient: 1`; `monotonic_travel_into_wall: 45.0`; `print_in_clockwise: 1` | Both machines show GT2 belt / stepper VFA resonance around 100–160 mm/s and ringing above 2500 mm/s². Slowing outer walls to 55–60 mm/s with `z_direction_outwall_speed_continuous: 1` eliminates gloss banding and ghosting. P2S's PMSM servo extruder + `M982.2 S1` cog noise reduction + stiffer frame tolerates +5 mm/s and +300 mm/s² at equivalent surface smoothness. |
| **Flow Calibration & First-Layer Scan** | Micro Lidar (`scan_first_layer: 1`) for flow dynamics & first-layer inspection. | Eddy-current Active Flowrate Compensation + 1080p AI camera (`scan_first_layer: 0`). | Keep `filament_flow_ratio: 0.98` on both so native hardware flow calibration starts from Bambu's nominal PLA baseline. |
| **Dimensional & Hole Compensation** | `elefant_foot_compensation: 0.15 mm`, `xy_contour_compensation: 0`, **`xy_hole_compensation: 0.04 mm`** | `elefant_foot_compensation: 0.15 mm`, `xy_contour_compensation: 0`, **`xy_hole_compensation: 0.02 mm`** | BBL's P2S filament profile already incorporates tighter factory hole-compensation coefficients (`hole_coef_2: -0.0028` vs X1C `-0.008`) plus active eddy-current flowrate control. Using `+0.04 mm` on X1C and `+0.02 mm` on P2S yields consistent snap/dowel/M2.5 fit across both printers. |
| **Overhang & Bridge Speeds** | `overhang_1..4`: `45 / 25 / 15 / 10 mm/s`; bridge: `35 mm/s` | `overhang_1..4`: `50 / 30 / 20 / 10 mm/s`; bridge: `40 mm/s` | P2S's fresh-air intake solidifies steep curved fuselage belly overhangs slightly faster; both remain far slower than stock for crisp gallery-grade undersides. |
| **Support Top Z-Distance** | **`0.22 mm`** (`support_bottom_z_distance: 0.20 mm`) | **`0.20 mm`** (`support_bottom_z_distance: 0.20 mm`) | Stock 0.12 mm HQ uses `0.12 mm` Z-gap, which fuses onto curved PLA skins. `0.20–0.22 mm` with 3 dense interface layers (`0.25 mm` spacing, `60 mm/s`) peels off cleanly. X1C uses +0.02 mm extra gap to offset its warmer passive chamber. |

---

## 3. Shared Exhibition Quality Rationale

1. **Layer Height (`0.12 mm` / `0.20 mm` first layer) & Curve Resolution (`0.008 mm` + Arc Fitting):**  
   0.12 mm renders aerodynamic fuselage lofts virtually smooth without the overhang curling or 0.08 mm thin-wall clog risk on long prints. Tightening `resolution` from `0.012` to `0.008 mm` with `enable_arc_fitting: 1` eliminates faceted chord shading on sleek BWB fuselages.
2. **Walls (`3` loops, `arachne`, `precise_outer_wall: 1`, `inner wall/outer wall/infill`):**  
   Three perimeters completely block 15% Gyroid infill from telegraphing through curved skins. Arachne cleanly prints tapered wing trailing edges without gap-fill vibration. Inner-before-outer anchors curved aircraft overhangs safely while `precise_outer_wall: 1` removes inner-wall pressure bleed for tight assembly tolerances.
3. **Scarf Joint Seam (`seam_slope_type: "external"`, `20 mm` length, `10` steps, conditional `155°`):**  
   > **CLI Note:** Bambu Studio `02.07.01.62` expects the enum value `"external"` (displayed as *"Contour"* in GUI) or `"all"` (*"Contour and hole"*). Passing `"contour"` silently reverts to `"none"`.  
   Conditional 20 mm scarf seams erase the Z-seam bump across curved fuselage/airfoil contours while preserving crisp sharp panel corners (`< 155°`), and `seam_placement_away_from_overhangs: 1` prevents seam blobs on undersides.
4. **Nozzle Temperature (`215 °C` first layer / `210 °C` body) & Volumetric Cap (`15 mm³/s`):**  
   Factory `220 °C` is tuned for 200–300 mm/s draft speeds. At 55–60 mm/s exhibition speeds, `210 °C` eliminates stringing, sharpens overhang edges, and stabilizes Matte/Basic PLA sheen, while `215 °C` on layer 1 maximizes Textured PEI adhesion.
5. **Gyroid Infill (`15%` base / `25%` stand / `30%` structural) + `reduce_crossing_wall: 1`:**  
   Gyroid never crosses itself within a layer, eliminating nozzle-strike knockovers on 226 mm tall wings (`05/06_Wing_*`) and 9.7 mm thin V-tails (`07/08_VTail_*`).

---

## 4. Plate-Specific Override Strategy

| Preset | Matched SuperNova Parts | Key Overrides | Why |
|---|---|---|---|
| `plate_fuselage.json` | `01_Fuselage_Front`, `02_Fuselage_Rear`, `03_Hatch_Front_Battery`, `04_Canopy_Rear_Avionics` | `brim_type: outer_only`, `brim_width: 6 mm`, `enable_support: 1`, `support_type: tree(auto)`, `support_style: tree_organic`, `support_on_build_plate_only: 1`, `seam_position: back`, aux `25%` X1C / `20%` P2S | `02_Fuselage_Rear` is 234 mm long (`234 + 2×6 = 246 mm`, safely inside 256 mm). `support_on_build_plate_only: 1` guarantees **zero** supports inside internal wire tunnels or avionics compartments. |
| `plate_wings_vertical.json` | `05_Wing_Left`, `06_Wing_Right`, `07_VTail_Left`, `08_VTail_Right` | `brim_width: 10 mm`, `brim_object_gap: 0.08 mm`, `enable_support: 0`, `outer_wall_speed: 45 mm/s`, `outer_wall_acceleration: 1000 mm/s²`, `travel_acceleration: 4000 mm/s²`, `enable_height_slowdown: 1` (`80→230 mm` tapering to `25 mm/s` & `600 mm/s²`), aux `20%` X1C / `15%` P2S | Anchors 226 mm tall wings and razor-thin 9.74 mm V-tails rock-solidly while progressive height slowdown eliminates upper-Z sway/ringing and minimal aux fan prevents root warping. |
| `plate_stand_ironing.json` | `15_Display_Stand_Base`, `16_Display_Stand_Pylon` | `ironing_type: top`, `ironing_pattern: zig-zag`, `ironing_speed: 30 mm/s`, `ironing_flow: 12%`, `ironing_spacing: 0.15 mm`, `wall_loops: 4`, `sparse_infill_density: 25%`, `top_shell_layers: 7`, `brim_width: 6 mm`, `enable_support: 0` | Produces an injection-molded display plaque finish on the 208×142 mm base and adds low-CG mass so the mounted aircraft is rock steady. |
| `plate_structural_precision.json` | `09/10_Motor_Nacelle_*`, `11/12_Propeller_*`, `13_Avionics_Insulated_Tray`, `14_Structural_Joiner_Spars`, `17_Nose_Sensor_Pod` | `wall_loops: 4`, `sparse_infill_density: 30%`, `support_style: tree_slim`, `support_on_build_plate_only: 1`, `brim_width: 5 mm`, `slow_down_layer_time: 8 s` | Maximizes structural stiffness for joiner spars & dielectric tray walls while preventing thermal mushing on thin propeller blades and the nose sensor pod. |

---

## 5. Batch Slicing Usage (`parallel_slice.py`)

```powershell
# Slice all STLs in a directory for BOTH X1C (BL-P001) and P2S (N7) concurrently,
# auto-matching plate presets by filename:
python O:\SuperNova\cad\exhibition_enclosure\slicer_profiles\parallel_slice.py `
  --input O:\SuperNova\cad\exhibition_enclosure\stl `
  --output O:\SuperNova\cad\exhibition_enclosure\sliced_output `
  --printers both `
  --workers 6

# Slice a single plate with an explicit preset for P2S only:
python O:\SuperNova\cad\exhibition_enclosure\slicer_profiles\parallel_slice.py `
  --input O:\SuperNova\cad\exhibition_enclosure\stl\05_Wing_Left.stl `
  --output O:\SuperNova\cad\exhibition_enclosure\sliced_output `
  --printers p2s `
  --preset plate_wings_vertical
```

**Automated Post-Slice Verification Gates (`parallel_slice.py`):**
1. Subprocess `return_code == 0` and isolated `result.json` reports `"Success."` (no stray `O:\SuperNova\result.json`).
2. `Metadata/slice_info.config` updated and verified for `printer_model_id == "BL-P001"` (X1C) or `"N7"` (P2S).
3. `outside == "false"` (strictly inside printable bed & exclusion zones).
4. `Metadata/plate_1.gcode.md5` matches the live MD5 digest of `Metadata/plate_1.gcode`.
5. Zero hard warnings (`level < 3`) in `Metadata/slice_info.config` (only expected advisory `level="3"` code `1000C001` for PLA Textured PEI temp > 45 °C is permitted and logged).
