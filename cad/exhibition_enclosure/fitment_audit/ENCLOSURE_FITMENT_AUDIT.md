# SuperNova Exhibition Enclosure — 3D Fitment & Printability Audit Report

- **Overall Verdict:** **`PASS`**
- **Audited Directory:** `O:\SuperNova\cad\exhibition_enclosure\stl`
- **BOM Reference:** `O:\SuperNova\cad\exhibition_enclosure\fitment_audit\module_bom_dimensions.json`
- **Voxel Resolution:** `2.0 mm` | **Runtime:** `3.33 s`

## 1. Executive Summary

| Check | Result | Detail |
|---|---|---|
| Watertight / Manifold3D / +Volume | PASS | 17 parts checked |
| Bambu Lab 256×256×256 mm Bed Fit | PASS | All parts checked (0° & 90° XY) |
| Bambu X1C 18×28 mm Exclusion Zone | PASS | 0 hard fail(s), 0 offset warning(s) |
| Dielectric Wall Thickness (≥ 2.0 mm) | PASS | Verified on 8 body bay(s) |
| Separate Isolated Power/BEC Bay | PASS | Power (`power_isolated`) vs Avionics bay separation |
| Net Internal Housing Volume | 1328.59 cm³ | Body bays 1256.08 cm³ + paired lid headroom (raw lids 364.79 cm³); Mode A req 407.24 cm³ |
| Mode A Modular Fit (Full DuPont Bend) | PASS | 9/9 modules fitted |
| Mode A Low-Profile Fit (Socketed/90°) | PASS | 9/9 modules fitted |
| Mode B Perfboard Drop-In (70×90 mm) | PASS | 7/7 modules fitted (req 516.17 cm³) |

## 2. Per-Part Topology & Bambu Lab Bed Compliance

| Part | Role | Triangles | Vol (cm³) | Manifold | Extents X×Y×Z (mm) | 256³ Fit | X1C 18×28 Zone |
|---|---|---:|---:|---|---|---|
| `01_Fuselage_Front` | housing_body | 11810 | 468.36 | PASS | 238.0×120.0×64.5 | PASS | `PASS_CLEAR` |
| `02_Fuselage_Rear` | housing_body | 11022 | 656.33 | PASS | 234.0×152.0×62.2 | PASS | `PASS_CLEAR` |
| `03_Hatch_Front_Battery` | housing_lid | 2776 | 38.16 | PASS | 126.0×70.0×17.4 | PASS | `PASS_CLEAR` |
| `04_Canopy_Rear_Avionics` | housing_lid | 15962 | 98.72 | PASS | 226.0×96.5×30.0 | PASS | `PASS_CLEAR` |
| `05_Wing_Left` | airframe_or_fixture | 3908 | 299.99 | PASS | 154.1×34.6×226.0 | PASS | `PASS_CLEAR` |
| `06_Wing_Right` | airframe_or_fixture | 3908 | 299.99 | PASS | 154.1×34.6×226.0 | PASS | `PASS_CLEAR` |
| `07_VTail_Left` | airframe_or_fixture | 1780 | 40.78 | PASS | 78.0×9.7×126.0 | PASS | `PASS_CLEAR` |
| `08_VTail_Right` | airframe_or_fixture | 1780 | 40.78 | PASS | 78.0×9.7×126.0 | PASS | `PASS_CLEAR` |
| `09_Motor_Nacelle_Left` | airframe_or_fixture | 2584 | 30.70 | PASS | 31.2×31.2×69.0 | PASS | `PASS_CLEAR` |
| `10_Motor_Nacelle_Right` | airframe_or_fixture | 2580 | 30.70 | PASS | 31.2×31.2×69.0 | PASS | `PASS_CLEAR` |
| `11_Propeller_CW` | airframe_or_fixture | 2394 | 7.61 | PASS | 120.0×25.0×20.0 | PASS | `PASS_CLEAR` |
| `12_Propeller_CCW` | airframe_or_fixture | 2422 | 7.62 | PASS | 120.0×25.0×20.0 | PASS | `PASS_CLEAR` |
| `13_Avionics_Insulated_Tray` | housing_tray | 1244 | 28.74 | PASS | 109.0×79.0×11.0 | PASS | `PASS_CLEAR` |
| `14_Structural_Joiner_Spars` | airframe_or_fixture | 1328 | 35.16 | PASS | 134.0×64.8×10.0 | PASS | `PASS_CLEAR` |
| `15_Display_Stand_Base` | airframe_or_fixture | 2556 | 442.32 | PASS | 142.0×208.0×17.6 | PASS | `PASS_CLEAR` |
| `16_Display_Stand_Pylon` | airframe_or_fixture | 1600 | 289.19 | PASS | 108.0×99.5×132.3 | PASS | `PASS_CLEAR` |
| `17_Nose_Sensor_Pod` | airframe_or_fixture | 1104 | 3.72 | PASS | 13.6×18.2×28.9 | PASS | `PASS_CLEAR` |

## 3. Discovered Internal Bays & Wall Isolation

| Bay ID | Role | Raw Vol (cm³) | Cavity BBox (mm) | Max Inscribed Box (mm) | Wall p05 / Med (mm) | Floor Med (mm) |
|---|---|---:|---|---|---|---:|
| `01_Fuselage_Front::bay_1` | housing_body | 708.74 | 222.0×104.0×58.0 | 102.0×52.0×46.0 | 4.0 / 8.0 | 4.0 |
| `01_Fuselage_Front::bay_2` | housing_body | 2.56 | 10.0×20.0×14.0 | 8.0×20.0×14.0 | 4.0 / 4.0 | 12.0 |
| `01_Fuselage_Front::bay_3` | housing_body | 1.54 | 4.0×48.0×8.0 | 4.0×48.0×8.0 | 2.0 / 2.0 | 4.0 |
| `02_Fuselage_Rear::bay_1` | housing_body | 520.01 | 146.0×92.0×52.0 | 112.0×72.0×52.0 | 4.0 / 16.0 | 14.0 |
| `02_Fuselage_Rear::bay_2` | housing_body | 6.00 | 20.0×30.0×10.0 | 20.0×30.0×10.0 | 4.0 / 42.0 | 6.0 |
| `02_Fuselage_Rear::bay_3` | housing_body | 6.00 | 20.0×30.0×10.0 | 20.0×30.0×10.0 | 4.0 / 42.0 | 6.0 |
| `02_Fuselage_Rear::bay_4` | housing_body | 5.63 | 60.0×28.0×26.0 | 24.0×8.0×8.0 | 4.0 / 32.0 | 30.0 |
| `02_Fuselage_Rear::bay_5` | housing_body | 5.60 | 60.0×28.0×26.0 | 24.0×8.0×8.0 | 4.0 / 30.0 | 30.0 |
| `03_Hatch_Front_Battery::bay_1` | housing_lid | 60.31 | 120.0×66.0×10.0 | 64.0×50.0×10.0 | 2.0 / 4.0 | 4.0 |
| `04_Canopy_Rear_Avionics::bay_1` | housing_lid | 304.48 | 218.0×92.0×26.0 | 84.0×68.0×14.0 | 2.0 / 6.0 | 4.0 |
| `13_Avionics_Insulated_Tray::bay_1` | housing_tray | 41.90 | 106.0×74.0×8.0 | 28.0×68.0×4.0 | 2.0 / 4.0 | 2.0 |

### Lid / Canopy Headroom Pairings
- `01_Fuselage_Front::bay_1` + `03_Hatch_Front_Battery` -> **+8.0 mm** usable Z dome clearance (inscribed [64.0, 50.0, 10.0] mm)
- `02_Fuselage_Rear::bay_1` + `04_Canopy_Rear_Avionics` -> **+12.0 mm** usable Z dome clearance (inscribed [84.0, 68.0, 14.0] mm)

### Removable Insulated Tray Audit
- `13_Avionics_Insulated_Tray::bay_1`: recess bbox `[106.0, 74.0, 8.0] mm`, inscribed `[28.0, 68.0, 4.0] mm`, floor `2.0 mm`, fits 70×90 perfboard XY: `False`, ≥3 mm solder-pin airgap depth: `True`

## 4. Module Fitment — Mode A (Modular, Full DuPont Bend + Paired Canopy Headroom)

Result: **PASS** (9/9 fitted) | Power/Avionics Isolated: **True**

| Module | Group | Required L×W×H (mm) | Vol (cm³) | Fit | Assigned Bay / Shortfall |
|---|---|---|---:|---|---|
| `battery_exhibition_3s_lipo` | power_isolated | 135.0×38.0×28.0 | 143.64 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `esp32_s3_devkitc_1_n16r8` | avionics_logic | 72.0×31.0×35.0 | 78.12 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `esp32_wroom_32d_wifi_relay` | avionics_rf | 60.0×30.5×34.0 | 62.22 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `wire_harness_and_insulated_bus` | avionics_routing | 65.0×40.0×15.0 | 39.00 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `radiolink_r8ef_receiver` | avionics_rf | 74.0×23.0×15.0 | 25.53 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `power_bec_5v_regulator` | power_isolated | 73.0×23.0×12.0 | 20.15 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `xt60_connector_pair` | power_isolated | 64.0×20.0×12.5 | 16.00 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `mpu6050_gy521_imu` | avionics_logic | 23.0×18.0×30.0 | 12.42 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `power_isolation_switch` | power_isolated | 23.0×17.0×26.0 | 10.17 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |

## 5. Module Fitment — Mode A (Low-Profile / Socketed Headers + Paired Canopy Headroom)

Result: **PASS** (9/9 fitted) | Power/Avionics Isolated: **True**

| Module | Group | Required L×W×H (mm) | Vol (cm³) | Fit | Assigned Bay / Shortfall |
|---|---|---|---:|---|---|
| `battery_exhibition_3s_lipo` | power_isolated | 135.0×38.0×28.0 | 143.64 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `esp32_s3_devkitc_1_n16r8` | avionics_logic | 72.0×31.0×22.0 | 49.10 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `esp32_wroom_32d_wifi_relay` | avionics_rf | 60.0×30.5×20.0 | 36.60 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `radiolink_r8ef_receiver` | avionics_rf | 74.0×23.0×15.0 | 25.53 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `wire_harness_and_insulated_bus` | avionics_routing | 60.0×35.0×12.0 | 25.20 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `power_bec_5v_regulator` | power_isolated | 65.0×23.0×12.0 | 17.94 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `xt60_connector_pair` | power_isolated | 55.0×20.0×12.5 | 13.75 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `mpu6050_gy521_imu` | avionics_logic | 23.0×38.0×14.0 | 12.24 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `power_isolation_switch` | power_isolated | 23.0×17.0×22.0 | 8.60 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |

## 6. Module Fitment — Mode B (Existing 70×90 mm Copper Perfboard Drop-In)

Result: **PASS** (7/7 fitted) | Power/Avionics Isolated: **False**

| Module | Group | Required L×W×H (mm) | Vol (cm³) | Fit | Assigned Bay / Shortfall |
|---|---|---|---:|---|---|
| `soldered_perfboard_carrier` | avionics_logic | 92.0×72.0×36.0 | 238.46 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `battery_exhibition_3s_lipo` | power_isolated | 135.0×38.0×28.0 | 143.64 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `esp32_wroom_32d_wifi_relay` | avionics_rf | 60.0×30.5×34.0 | 62.22 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `radiolink_r8ef_receiver` | avionics_rf | 74.0×23.0×15.0 | 25.53 | PASS | `02_Fuselage_Rear::bay_1` (0deg_flat) |
| `power_bec_5v_regulator` | power_isolated | 73.0×23.0×12.0 | 20.15 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `xt60_connector_pair` | power_isolated | 64.0×20.0×12.5 | 16.00 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
| `power_isolation_switch` | power_isolated | 23.0×17.0×26.0 | 10.17 | PASS | `01_Fuselage_Front::bay_1` (0deg_flat) |
