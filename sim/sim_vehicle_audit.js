// SuperNova vehicle parameter provenance manifest and independent software V&V evaluators.
// Pure zero-DOM ESM module; strictly v2.0; zero external URLs.
// Distinguishes Software Verification (analytical/conservation checks) from Physical Model Validation
// (explicitly OPEN until traceable physical weighing, thrust-bench, and glide-test measurements arrive).

import {
  AIRFRAME_TEMPLATES,
  computeIsaAtmosphere,
  evalPropAerodynamics,
  solveBrushlessPropPoint,
} from './sim_airframe_calc.js';
import { VTailFlightSim } from './sim_physics.js';

export const VEHICLE_PROFILE_ID = 'supernova';
export const ENGINE_VERSION = 'v2.0';

export const VALID_PROVENANCE_TAGS = Object.freeze([
  'nominal_profile_declaration',
  'derived_geometry',
  'standard_atmosphere_isa',
  'empirical_model_assumption',
  'calibration_reference',
]);

export const VALID_VALIDATION_STATUSES = Object.freeze([
  'analytical_verified',
  'unvalidated_nominal',
  'unvalidated_model_assumption',
]);

const entry = (
  value,
  unit,
  provenance,
  sourceFile,
  sourceSymbol,
  condition,
  uncertainty,
  assumption,
  physicalValidationStatus
) => Object.freeze({
  value,
  unit,
  provenance,
  sourceFile,
  sourceSymbol,
  condition,
  uncertainty,
  assumption,
  physicalValidationStatus,
});

// Complete provenance registry covering all 35 nominal SuperNova template keys + key derived/model constants.
export const SUPERNOVA_PARAMETER_MANIFEST = Object.freeze({
  // --- 35 Nominal Template Parameters (AIRFRAME_TEMPLATES.supernova.params) ---
  massKg: entry(5.5, 'kg', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.massKg', 'Dry takeoff mass incl. battery, 0 kg payload', 'unknown_unmeasured', 'Nominal airframe build target; no calibrated scale log in repo', 'unvalidated_nominal'),
  payloadMassKg: entry(0, 'kg', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.payloadMassKg', 'Clean baseline training flight', 'exact_config_input', 'Zero removable payload installed by default', 'unvalidated_nominal'),
  wingspanM: entry(1.4, 'm', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.wingspanM', 'Tip-to-tip span', 'unknown_unmeasured', 'Nominal wing geometry; no tape/jig inspection record in repo', 'unvalidated_nominal'),
  wingAreaM2: entry(0.35, 'm^2', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.wingAreaM2', 'Projected planform reference area', 'unknown_unmeasured', 'Rectangular 1.4 m x 0.25 m reference wing', 'unvalidated_nominal'),
  tailType: entry('v_tail', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.tailType', 'Airframe empennage layout', 'exact_config_input', '45 deg upright V-tail ruddervator mixer', 'unvalidated_nominal'),
  motorLayout: entry('twin_wing', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.motorLayout', 'Propulsion layout', 'exact_config_input', 'Two wing-mounted tractor motors', 'unvalidated_nominal'),
  wingMount: entry('high', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.wingMount', 'Fuselage-wing attachment', 'exact_config_input', 'High-wing mount contributing dihedral effect bonus', 'unvalidated_nominal'),
  airfoilType: entry('naca_4412', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.airfoilType', 'Main wing airfoil section', 'unknown_unmeasured', 'Uses empirical NACA 4412 table; actual foam-cut section tolerance unmeasured', 'unvalidated_nominal'),
  wingPlanform: entry('rectangular', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.wingPlanform', 'Wing planform shape', 'exact_config_input', 'Constant-chord rectangular wing', 'unvalidated_nominal'),
  wingtipType: entry('standard', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.wingtipType', 'Wingtip geometry', 'exact_config_input', 'Standard flat/rounded tip without winglets', 'unvalidated_nominal'),
  fuselageType: entry('streamlined', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.fuselageType', 'Fuselage drag/inertia class', 'unknown_unmeasured', 'Assumes streamlined drag multiplier; fuselage drag unmeasured', 'unvalidated_nominal'),
  surfaceFinish: entry('eps_foam', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.surfaceFinish', 'Airframe skin/material class', 'unknown_unmeasured', 'EPS foam roughness & 9.5 g structural limit assumption (matches README.md)', 'unvalidated_nominal'),
  gearType: entry('tricycle', 'enum', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.gearType', 'Landing gear layout', 'exact_config_input', 'Tricycle gear with nosewheel steering and 0.18 m nominal clearance', 'unvalidated_nominal'),
  wingDihedralDeg: entry(15, 'deg', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.wingDihedralDeg', 'Geometric wing dihedral', 'unknown_unmeasured', '15 deg nominal dihedral; no inclinometer measurement in repo', 'unvalidated_nominal'),
  wingSweepDeg: entry(0, 'deg', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.wingSweepDeg', 'Quarter-chord sweep', 'exact_config_input', 'Unswept wing', 'unvalidated_nominal'),
  wingWashoutDeg: entry(0, 'deg', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.wingWashoutDeg', 'Tip geometric washout', 'exact_config_input', 'No built-in geometric washout', 'unvalidated_nominal'),
  tailArmRatio: entry(1.0, 'dimensionless', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.tailArmRatio', 'Tail arm scale relative to 0.50 m baseline', 'unknown_unmeasured', 'Maps to 0.50 m tail moment arm in sim_aero.js', 'unvalidated_nominal'),
  aileronDiffPct: entry(0, '%', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.aileronDiffPct', 'Aileron differential linkage', 'exact_config_input', 'Symmetric aileron travel', 'unvalidated_nominal'),
  hasFlaps: entry(false, 'boolean', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.hasFlaps', 'Trailing-edge flaps installed', 'exact_config_input', 'No flaps on baseline SuperNova training config', 'unvalidated_nominal'),
  externalPodDrag: entry(false, 'boolean', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.externalPodDrag', 'External camera/payload pod', 'exact_config_input', 'Clean fuselage without external pod drag increment', 'unvalidated_nominal'),
  cgOffsetMacPct: entry(0, '% MAC', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.cgOffsetMacPct', 'CG shift relative to nominal 14% static margin', 'unknown_unmeasured', 'Assumes CG balanced at design point; no balance-jig record in repo', 'unvalidated_nominal'),
  vTailDihedralDeg: entry(45, 'deg', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.vTailDihedralDeg', 'V-tail fin dihedral angle', 'unknown_unmeasured', '45 deg V-tail projection (cos=sin=0.7071)', 'unvalidated_nominal'),
  vTailElevatorMix: entry(0.5, 'dimensionless', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.vTailElevatorMix', 'V-tail elevator mixer weight', 'exact_config_input', 'Matches PlainFlightController V-tail 50/50 mix', 'unvalidated_nominal'),
  vTailRudderMix: entry(0.5, 'dimensionless', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.vTailRudderMix', 'V-tail rudder mixer weight', 'exact_config_input', 'Matches PlainFlightController V-tail 50/50 mix', 'unvalidated_nominal'),
  fieldElevationM: entry(0, 'm MSL', 'standard_atmosphere_isa', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.fieldElevationM', 'ISA sea-level baseline', 'exact_config_input', 'Standard sea-level runway reference', 'analytical_verified'),
  airTempC: entry(15, 'degC', 'standard_atmosphere_isa', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.airTempC', 'ISA sea-level temperature', 'exact_config_input', 'Standard 15 degC ISA baseline', 'analytical_verified'),
  batteryCellsS: entry(4, 'cells', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.batteryCellsS', 'LiPo series cell count', 'exact_config_input', '4S LiPo pack (14.8 V nominal / 16.72 V full)', 'unvalidated_nominal'),
  batteryCapacityMah: entry(8000, 'mAh', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.batteryCapacityMah', 'LiPo pack capacity', 'unknown_unmeasured', 'Nominal pack label; actual usable capacity/age unmeasured', 'unvalidated_nominal'),
  motorKv: entry(900, 'RPM/V', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.motorKv', '3115 brushless motor KV rating', 'unknown_unmeasured', 'Manufacturer nominal KV; bench no-load RPM/V unmeasured', 'unvalidated_nominal'),
  motorRmOhm: entry(0.060, 'ohm', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.motorRmOhm', 'Phase-to-phase equivalent motor resistance at 25 degC', 'unknown_unmeasured', 'Nominal winding resistance; 4-wire milliohm measurement absent', 'unvalidated_nominal'),
  escMaxCurrentA: entry(60, 'A', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.escMaxCurrentA', 'Per-motor continuous ESC current rating', 'unknown_unmeasured', '60 A rated / 72 A burst / 81 A OCP model thresholds', 'unvalidated_nominal'),
  propDiameterIn: entry(11, 'in', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.propDiameterIn', 'Propeller diameter', 'unknown_unmeasured', '11 in nominal 11x8.5 propeller (matches factory code and README.md)', 'unvalidated_nominal'),
  propPitchInHw: entry(8.5, 'in', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.propPitchInHw', 'Propeller geometric pitch', 'unknown_unmeasured', '8.5 in nominal 11x8.5 propeller (matches factory code and README.md)', 'unvalidated_nominal'),
  propBlades: entry(2, 'blades', 'nominal_profile_declaration', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.propBlades', 'Propeller blade count', 'exact_config_input', '2-blade tractor propeller', 'unvalidated_nominal'),
  gravity: entry(9.80665, 'm/s^2', 'standard_atmosphere_isa', 'sim/sim_airframe_calc.js', 'AIRFRAME_TEMPLATES.supernova.params.gravity', 'Standard Earth gravity', 'exact_standard_constant', 'ISO 80000-3 standard gravity', 'analytical_verified'),

  // --- Key Derived & Empirical Model Parameters (Resolved SuperNova Pilot Default) ---
  cl0: entry(0.38, 'dimensionless', 'empirical_model_assumption', 'sim/sim_airframe_calc.js', 'AIRFOIL_LIBRARY.naca_4412.cl0', 'Zero-AoA lift coeff (NACA 4412)', 'unknown_unmeasured', 'Empirical 2D airfoil table entry without 3D wind-tunnel polar for this wing', 'unvalidated_model_assumption'),
  clAlpha: entry(4.2737, '1/rad', 'derived_geometry', 'sim/sim_physics.js', 'buildAircraftParams -> computeLowReAeroAdjust', '3D finite-wing lift slope (AR=5.6, pilot low-Re)', 'unknown_unmeasured', 'Helmbold AR correction + low-Re factor; unverified on physical wing', 'unvalidated_model_assumption'),
  clMax: entry(1.3908, 'dimensionless', 'derived_geometry', 'sim/sim_physics.js', 'buildAircraftParams -> computeLowReAeroAdjust', 'Clean 3D max lift coeff (pilot low-Re)', 'unknown_unmeasured', 'NACA 4412 1.48 scaled by low-Re factor; actual stall CL unmeasured', 'unvalidated_model_assumption'),
  stallAlphaDeg: entry(15.2, 'deg', 'empirical_model_assumption', 'sim/sim_physics.js', 'buildAircraftParams -> computeLowReAeroAdjust', 'Clean 1g stall angle of attack (pilot EPS)', 'unknown_unmeasured', '15.5 + 0.5 rect - 0.8 EPS roughness; flight stall AoA unmeasured', 'unvalidated_model_assumption'),
  cd0: entry(0.04198, 'dimensionless', 'empirical_model_assumption', 'sim/sim_physics.js', 'buildAircraftParams -> computeLowReAeroAdjust', 'Parasitic drag coeff (browser pilot @ 25 m/s; 0.04204 direct @ 24.45 m/s)', 'unknown_unmeasured', 'Component buildup * 1.24 EPS roughness + low-Re Re-scaling; glide polar unmeasured', 'unvalidated_model_assumption'),
  oswaldE: entry(0.7488, 'dimensionless', 'empirical_model_assumption', 'sim/sim_airframe_calc.js', 'deriveAeroFromGeometry', 'Span efficiency factor (Raymer/Shevell)', 'unknown_unmeasured', 'Empirical rectangular-wing span efficiency', 'unvalidated_model_assumption'),
  rho: entry(1.224978, 'kg/m^3', 'standard_atmosphere_isa', 'sim/sim_airframe_calc.js', 'computeIsaAtmosphere(0, 15)', 'ISA sea-level air density (R=287.058)', 'analytical_0.0018pct_vs_icao', 'Uses R=287.058 J/(kg*K) vs ICAO 287.05287 (-0.00179% on rho)', 'analytical_verified'),
  stallSpeed1gMs: entry(13.45, 'm/s', 'derived_geometry', 'sim/sim_physics.js', 'buildAircraftParams', '1g level stall speed sqrt(2mg / (rho*S*CLmax))', 'analytical_rounded_0.01', 'Exact analytical formula rounded to 2 decimals; depends on unmeasured m & CLmax', 'analytical_verified'),
  cruiseSpeedMs: entry(25, 'm/s', 'calibration_reference', 'sim/sim_ui.js', 'RESOLVED_SUPERNOVA_DEFAULT', 'Browser default cruise reference (24.45 m/s direct autoCruise)', 'unknown_unmeasured', 'Spreading DEFAULT_AIRCRAFT_PARAMS passes 25 m/s; direct template solves optCruise=24.45 m/s', 'unvalidated_model_assumption'),
  staticMarginPct: entry(14, '% MAC', 'empirical_model_assumption', 'sim/sim_airframe_calc.js', 'deriveAeroFromGeometry', 'Nominal longitudinal static margin at cgOffsetMacPct=0', 'unknown_unmeasured', 'Design assumption (0.14 * tailArmRatio); actual neutral point unmeasured', 'unvalidated_model_assumption'),
  maxThrustPerMotorN: entry(23.88, 'N', 'empirical_model_assumption', 'sim/sim_airframe_calc.js', 'solveBrushlessPropPoint', 'Static sea-level equilibrium thrust per motor (3.85 V/cell)', 'unknown_unmeasured', 'Semi-empirical BEMT equilibrium; no thrust-stand data for 3115 900KV + 11x8.5', 'unvalidated_model_assumption'),
  propMaxRpm: entry(9701, 'RPM', 'empirical_model_assumption', 'sim/sim_airframe_calc.js', 'solveBrushlessPropPoint', 'Static sea-level equilibrium RPM (3.85 V/cell)', 'unknown_unmeasured', 'Rounded to nearest integer RPM; optical tachometer bench data absent', 'unvalidated_model_assumption'),
  ixx: entry(0.2464, 'kg*m^2', 'derived_geometry', 'sim/sim_realism.js', 'computeComponentInertia', 'Roll moment of inertia (pilot component buildup)', 'unknown_unmeasured', 'Lumped mass-element estimate; bifilar pendulum inertia test absent', 'unvalidated_model_assumption'),
  iyy: entry(0.2386, 'kg*m^2', 'derived_geometry', 'sim/sim_realism.js', 'computeComponentInertia', 'Pitch moment of inertia (pilot component buildup)', 'unknown_unmeasured', 'Lumped mass-element estimate; bifilar pendulum inertia test absent', 'unvalidated_model_assumption'),
  izz: entry(0.4432, 'kg*m^2', 'derived_geometry', 'sim/sim_realism.js', 'computeComponentInertia', 'Yaw moment of inertia (pilot component buildup)', 'unknown_unmeasured', 'Lumped mass-element estimate; bifilar pendulum inertia test absent', 'unvalidated_model_assumption'),
  ixz: entry(0.0218, 'kg*m^2', 'derived_geometry', 'sim/sim_realism.js', 'computeComponentInertia', 'Roll-yaw product of inertia (pilot component buildup)', 'unknown_unmeasured', 'Estimated from high-wing + V-tail vertical offset; unmeasured', 'unvalidated_model_assumption'),
  cellIr25Ohm: entry(0.00206, 'ohm/cell', 'empirical_model_assumption', 'sim/sim_realism.js', 'ElectroThermalBattery.computePackResistance', 'Per-cell DC IR at 25 degC for 8000 mAh (0.0028*(5000/8000)^0.65)', 'unknown_unmeasured', 'Empirical LiPo scaling; actual pack IR not measured', 'unvalidated_model_assumption'),
  harnessIrOhm: entry(0.003, 'ohm', 'empirical_model_assumption', 'sim/sim_realism.js', 'ElectroThermalBattery.computePackResistance', 'Pack connector/harness resistance', 'unknown_unmeasured', 'Nominal XT90/wiring resistance estimate', 'unvalidated_model_assumption'),
  escROhm: entry(0.0025, 'ohm', 'empirical_model_assumption', 'sim/sim_realism.js', 'evalLiveRotorOperatingPoint', 'Per-ESC MOSFET on-resistance in pilot live rotor (0 in static solver)', 'unknown_unmeasured', 'Nominal 60 A ESC Rds(on) estimate', 'unvalidated_model_assumption'),
  motorCThermJK: entry(64.0, 'J/K', 'empirical_model_assumption', 'sim/sim_realism.js', 'stepMotorThermal', '3115 stator copper+iron lumped thermal capacitance', 'unknown_unmeasured', 'Lumped thermal model; no IR-camera / thermocouple bench heating curve', 'unvalidated_model_assumption'),
  servoRateHz: entry(50, 'Hz', 'empirical_model_assumption', 'sim/sim_realism.js', 'ServoBank', 'Control surface PWM update ZOH rate', 'exact_config_input', 'Standard 50 Hz RC servo frame assumption (tau=22 ms, slew=14 /s)', 'unvalidated_model_assumption'),
  imuSampleHz: entry(1000, 'Hz', 'calibration_reference', 'sim/sim_realism.js', 'VirtualImu', 'Virtual MPU6050 + Madgwick6DOF update rate', 'exact_config_input', 'Matches PlainFlightController 1 kHz IMU loop; 1st-order DLPF tau_g=15 ms, tau_a=32 ms', 'unvalidated_model_assumption'),
  rcDelayS: entry(0.020, 's', 'empirical_model_assumption', 'sim/sim_physics.js', 'VTailFlightSim -> RcLinkBuffer', 'Simulated RF link transport latency (timeout 0.100 s)', 'unknown_unmeasured', 'Nominal 20 ms RC link latency; physical TX-RX latency unmeasured', 'unvalidated_model_assumption'),
  wingStructGLimitG: entry(9.5, 'g', 'empirical_model_assumption', 'sim/sim_physics.js', 'wingStructGLimit', 'Positive wing structural failure limit (eps_foam; neg 5.51 g)', 'unknown_unmeasured', 'Material-class heuristic only; does NOT certify real airframe structural safety', 'unvalidated_model_assumption'),
  propCt0: entry(0.122398, 'dimensionless', 'empirical_model_assumption', 'sim/sim_airframe_calc.js', 'evalPropAerodynamics', 'Static thrust coeff for 11x8.5 2-blade (P/D=0.7727)', 'unknown_unmeasured', 'Semi-empirical APC-E family curve; not a measured wind-tunnel series for this prop', 'unvalidated_model_assumption'),
  propCp0: entry(0.068836, 'dimensionless', 'empirical_model_assumption', 'sim/sim_airframe_calc.js', 'evalPropAerodynamics', 'Static power coeff for 11x8.5 2-blade (P/D=0.7727)', 'unknown_unmeasured', 'Semi-empirical APC-E family curve; not a measured wind-tunnel series for this prop', 'unvalidated_model_assumption'),
  propJ0: entry(0.896364, 'dimensionless', 'empirical_model_assumption', 'sim/sim_airframe_calc.js', 'evalPropAerodynamics', 'Zero-thrust advance ratio for 11x8.5 (1.16 * P/D)', 'unknown_unmeasured', 'Semi-empirical advance ratio pitch factor; unmeasured in wind tunnel', 'unvalidated_model_assumption'),
});

export const SUPERNOVA_VV_STATUS = Object.freeze({
  profileId: VEHICLE_PROFILE_ID,
  engineVersion: ENGINE_VERSION,
  softwareVerificationClosed: true,
  physicalValidationClosed: false,
  summary:
    'Analytical ISA, 1g stall/polar equilibrium, electro-mechanical conservation, and free-flight numerical convergence are verified in software. Physical model validation remains OPEN because no traceable physical SuperNova weighing, thrust-stand, or civil glide dataset exists in the repository.',
  knownDiscrepancies: Object.freeze([
    {
      id: 'readme_prop_material_mismatch',
      description: 'Resolved in v2.0: README.md matches factory AIRFRAME_TEMPLATES.supernova.params (11x8.5 / eps_foam); earlier v1.x docs had cited 12x6 / EPO.',
    },
    {
      id: 'synthetic_flight_measurements_probe',
      description: 'tests/flight_measurements.mjs (including windTunnel helper) is a software self-probe of VTailFlightSim, not physical wind-tunnel data.',
    },
    {
      id: 'browser_vs_template_cruise_speed',
      description: 'Browser default RESOLVED_SUPERNOVA_DEFAULT spreads DEFAULT_AIRCRAFT_PARAMS (cruiseSpeedMs=25 m/s, cd0=0.04198), whereas direct template resolution solves autoCruise=24.45 m/s (cd0=0.04204).',
    },
  ]),
  requiredMeasurements: Object.freeze([
    {
      id: 'airframe_mass_cg_geometry',
      title: 'Airframe Mass, CG & Geometry Inspection',
      fields: ['dryMassKg', 'batteryMassKg', 'wingspanM', 'meanChordM', 'wingAreaM2', 'cgFromLeM', 'vTailDihedralDeg', 'wingDihedralDeg'],
      metadataRequired: ['dateUtc', 'airframeSerial', 'instrumentResolution', 'repeatCount'],
    },
    {
      id: 'static_propulsion_bench',
      title: 'Static Thrust-Stand Bench Dataset (3115 900KV + 11x8.5 + 4S 8000mAh)',
      fields: ['throttlePct', 'thrustN', 'rpm', 'packVoltageV', 'packCurrentA', 'ambientTempC', 'ambientPressurePa', 'cellTempC'],
      metadataRequired: ['dateUtc', 'propBrandAndModel', 'loadCellResolutionN', 'tachResolutionRpm', 'calibrationVsHoldoutSplit'],
    },
    {
      id: 'civil_steady_glide_and_trim',
      title: 'Civil Steady Unpowered Glide & Level Cruise Flight Log',
      fields: ['iasMs', 'tasMs', 'sinkRateMs', 'altitudeMslM', 'ambientTempC', 'ambientPressurePa', 'windSpeedMs', 'windDirDeg', 'flapPos', 'cgOffsetMacPct'],
      metadataRequired: ['dateUtc', 'airframeSerial', 'pitotCalibrationUncertainty', 'repeatRuns'],
    },
  ]),
});

export function validateManifestCoverage(templateParams = AIRFRAME_TEMPLATES.supernova.params) {
  const missingKeys = [];
  const invalidEntries = [];
  const valueMismatches = [];

  for (const key of Object.keys(templateParams)) {
    if (!Object.hasOwn(SUPERNOVA_PARAMETER_MANIFEST, key)) {
      missingKeys.push(key);
      continue;
    }
    const meta = SUPERNOVA_PARAMETER_MANIFEST[key];
    if (meta.value !== templateParams[key]) {
      valueMismatches.push({ key, manifest: meta.value, live: templateParams[key] });
    }
  }

  for (const [key, meta] of Object.entries(SUPERNOVA_PARAMETER_MANIFEST)) {
    if (
      !meta ||
      typeof meta.unit !== 'string' || !meta.unit.trim() ||
      !VALID_PROVENANCE_TAGS.includes(meta.provenance) ||
      typeof meta.sourceFile !== 'string' || !meta.sourceFile.trim() ||
      typeof meta.sourceSymbol !== 'string' || !meta.sourceSymbol.trim() ||
      typeof meta.condition !== 'string' || !meta.condition.trim() ||
      typeof meta.uncertainty !== 'string' || !meta.uncertainty.trim() ||
      typeof meta.assumption !== 'string' || !meta.assumption.trim() ||
      !VALID_VALIDATION_STATUSES.includes(meta.physicalValidationStatus)
    ) {
      invalidEntries.push(key);
    }
  }

  return {
    ok: missingKeys.length === 0 && invalidEntries.length === 0 && valueMismatches.length === 0,
    templateKeyCount: Object.keys(templateParams).length,
    manifestEntryCount: Object.keys(SUPERNOVA_PARAMETER_MANIFEST).length,
    missingKeys,
    invalidEntries,
    valueMismatches,
  };
}

export function evaluateIsaAnalyticalVerification(points = [
  { h: 0, tC: 15 },
  { h: 1000, tC: 8.5 },
  { h: 1800, tC: 3.3 },
  { h: 1800, tC: 35.0 },
  { h: 3000, tC: -4.5 },
  { h: 5000, tC: -17.5 },
]) {
  // Exact ICAO Doc 7488 troposphere constants (model uses R = 287.058 -> known +0.00179% R offset)
  const p0 = 101325.0;
  const t0 = 288.15;
  const L = 0.0065;
  const g0 = 9.80665;
  const R_ICAO = 287.05287;
  const GAMMA = 1.4;
  const tolerances = { relPressurePct: 0.005, relDensityPct: 0.005, relSoundPct: 0.005 };

  const results = points.map(({ h, tC }) => {
    const model = computeIsaAtmosphere(h, tC);
    const tStd = t0 - L * h;
    const tK = tC + 273.15;
    const pExact = p0 * Math.pow(tStd / t0, g0 / (R_ICAO * L));
    const rhoExact = pExact / (R_ICAO * tK);
    const aExact = Math.sqrt(GAMMA * R_ICAO * tK);

    const dP = model.pressurePa - pExact;
    const dRho = model.rho - rhoExact;
    const dA = model.speedOfSoundMs - aExact;
    const relP = Math.abs(dP / pExact) * 100;
    const relRho = Math.abs(dRho / rhoExact) * 100;
    const relA = Math.abs(dA / aExact) * 100;

    return {
      h,
      tC,
      pressureResidualPa: dP,
      densityResidualKgM3: dRho,
      soundResidualMs: dA,
      relPressurePct: relP,
      relDensityPct: relRho,
      relSoundPct: relA,
      pass: relP <= tolerances.relPressurePct && relRho <= tolerances.relDensityPct && relA <= tolerances.relSoundPct,
    };
  });

  return {
    tolerances,
    ok: results.every(r => r.pass),
    results,
  };
}

export function evaluateAeroEquilibriumVerification(paramsOverride = {}) {
  const sim = new VTailFlightSim('runway', {
    ...AIRFRAME_TEMPLATES.supernova.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
    realismMode: 'pilot',
    failuresEnabled: false,
    ...paramsOverride,
  });
  const p = sim.getAircraftParams();
  const expectedMac = p.wingAreaM2 / p.wingspanM;
  const expectedAr = (p.wingspanM * p.wingspanM) / p.wingAreaM2;
  const expectedStall1g = Math.sqrt((2 * p.totalMassKg * p.gravity) / (p.rho * p.wingAreaM2 * p.clMax));
  const expectedK = 1 / (Math.PI * p.oswaldE * expectedAr);
  const vRef = p.cruiseSpeedMs;
  const qRef = 0.5 * p.rho * vRef * vRef;
  const clTrim = (p.totalMassKg * p.gravity) / (qRef * p.wingAreaM2);
  const cdTrim = p.cd0 + expectedK * clTrim * clTrim;
  const ldTrim = clTrim / cdTrim;

  const tolerances = {
    macAbsM: 1e-4,
    arAbs: 1e-4,
    stallAbsMs: 0.01, // buildAircraftParams rounds stallSpeed1gMs to .toFixed(2)
  };
  const residuals = {
    macM: p.meanChordM - expectedMac,
    aspectRatio: p.aspectRatio - expectedAr,
    stallSpeed1gMs: p.stallSpeed1gMs - expectedStall1g,
  };
  const ok =
    Math.abs(residuals.macM) <= tolerances.macAbsM &&
    Math.abs(residuals.aspectRatio) <= tolerances.arAbs &&
    Math.abs(residuals.stallSpeed1gMs) <= tolerances.stallAbsMs &&
    Number.isFinite(ldTrim) && ldTrim > 5 && ldTrim < 25;

  return {
    ok,
    tolerances,
    residuals,
    derived: {
      meanChordM: p.meanChordM,
      aspectRatio: p.aspectRatio,
      stallSpeed1gMs: p.stallSpeed1gMs,
      clMax: p.clMax,
      cd0: p.cd0,
      oswaldE: p.oswaldE,
      kInduced: expectedK,
      cruiseSpeedMs: vRef,
      clTrim,
      cdTrim,
      ldTrim,
    },
  };
}

export function evaluateHoldoutPropulsionPoint({
  elevationM = 1800,
  tempC = 35,
  airspeedMs = 22,
  throttle = 0.75,
  cellVocV = 3.75,
} = {}) {
  const base = AIRFRAME_TEMPLATES.supernova.params;
  const atmo = computeIsaAtmosphere(elevationM, tempC);
  const motorCount = 2;
  const pt = solveBrushlessPropPoint(
    {
      motorLayout: base.motorLayout,
      batteryCellsS: base.batteryCellsS,
      batteryCapacityMah: base.batteryCapacityMah,
      motorKv: base.motorKv,
      motorRmOhm: base.motorRmOhm,
      escMaxCurrentA: base.escMaxCurrentA,
      propDiameterIn: base.propDiameterIn,
      propPitchInHw: base.propPitchInHw,
      propBlades: base.propBlades,
      airTempC: tempC,
    },
    throttle,
    airspeedMs,
    atmo.rho,
    motorCount,
    { cellVocV }
  );

  const aero = evalPropAerodynamics(
    base.propDiameterIn,
    base.propPitchInHw,
    base.propBlades,
    pt.nRevS,
    airspeedMs,
    atmo.speedOfSoundMs
  );
  const D = base.propDiameterIn * 0.0254;
  const qPropOne = (aero.cp * atmo.rho * pt.nRevS * pt.nRevS * Math.pow(D, 5)) / (2 * Math.PI);
  const shaftExpectedW = 2 * Math.PI * pt.nRevS * qPropOne * motorCount;
  const elecExpectedW = pt.packVoltageV * pt.packCurrentA;
  const etaExpected = shaftExpectedW > 1 ? Math.max(0, Math.min(0.92, (pt.totalThrustN * airspeedMs) / shaftExpectedW)) : 0;

  // Sea-level static reference for physical lapse direction check
  const seaAtmo = computeIsaAtmosphere(0, 15);
  const seaStatic = solveBrushlessPropPoint(
    {
      motorLayout: base.motorLayout,
      batteryCellsS: base.batteryCellsS,
      batteryCapacityMah: base.batteryCapacityMah,
      motorKv: base.motorKv,
      motorRmOhm: base.motorRmOhm,
      escMaxCurrentA: base.escMaxCurrentA,
      propDiameterIn: base.propDiameterIn,
      propPitchInHw: base.propPitchInHw,
      propBlades: base.propBlades,
      airTempC: 15,
    },
    1.0,
    0,
    seaAtmo.rho,
    motorCount,
    { cellVocV: 3.85 }
  );

  const tolerances = {
    shaftPowerResidualW: 1e-3,
    elecPowerResidualW: 1e-3,
    propEtaResidual: 1e-6,
  };
  const residuals = {
    shaftPowerW: pt.shaftPowerW - shaftExpectedW,
    elecPowerW: pt.elecPowerW - elecExpectedW,
    propEfficiency: pt.propEfficiency - etaExpected,
  };

  const ok =
    Math.abs(residuals.shaftPowerW) <= tolerances.shaftPowerResidualW &&
    Math.abs(residuals.elecPowerW) <= tolerances.elecPowerResidualW &&
    Math.abs(residuals.propEfficiency) <= tolerances.propEtaResidual &&
    pt.totalThrustN > 0 &&
    pt.totalThrustN < seaStatic.totalThrustN &&
    pt.propEfficiency > 0.3 &&
    pt.propEfficiency < 0.92;

  return {
    ok,
    note: 'Software electro-mechanical conservation check on an off-design operating point (NOT physical thrust-stand validation).',
    operatingPoint: { elevationM, tempC, airspeedMs, throttle, cellVocV, rho: atmo.rho, densityAltitudeM: atmo.densityAltitudeM },
    tolerances,
    residuals,
    output: {
      rpm: pt.rpm,
      nRevS: pt.nRevS,
      totalThrustN: pt.totalThrustN,
      seaStaticTotalThrustN: seaStatic.totalThrustN,
      packVoltageV: pt.packVoltageV,
      packCurrentA: pt.packCurrentA,
      elecPowerW: pt.elecPowerW,
      shaftPowerW: pt.shaftPowerW,
      propEfficiency: pt.propEfficiency,
    },
  };
}
