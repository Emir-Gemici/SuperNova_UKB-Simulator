/**
 * SuperNova v2.0 — 6DOF Multi-Airframe Fixed-Wing Physics & PlainFlightController Emulator
 * Pure ES Module — zero DOM / browser global dependencies.
 */

import { addBuildingWake, buildingContact, RUNWAY_SPEC } from './sim_airfield.js';
import {
  AIRFOIL_LIBRARY,
  TAIL_TYPES,
  MOTOR_LAYOUTS,
  WING_MOUNTS,
  GEAR_TYPES,
  WING_PLANFORMS,
  WINGTIP_TYPES,
  FUSELAGE_TYPES,
  SURFACE_FINISHES,
  VISUAL_MODELS,
  deriveAeroFromGeometry,
  computeAirframeSummary,
  solveBrushlessPropPoint,
  motorNoLoadCurrentA,
} from './sim_airframe_calc.js';
import { resolvePropulsionCalibration } from './sim_calibration.js';
import {
  getMotorCount,
  propellerDiskArea,
  fullPitchSpeed,
  motorThrust,
  evaluatePropulsion,
  evaluateTwinPropulsion,
  solveCruiseTrimThrottle,
} from './sim_propulsion.js';
import {
  CM_ALPHA,
  DEG2RAD,
  RAD2DEG,
  STALLED_SEPARATION,
  smoothStep,
  airflowAlpha,
  computeAirfoilCL,
  createAeroState,
  deriveAeroConstants,
  evaluateTailForce,
  evaluateAirframeAero,
} from './sim_aero.js';
import { DrydenAtmosphere } from './sim_atmosphere.js';
import { FlightRecorder } from './sim_blackbox.js';
import { evaluateLandingGear, sampleGearTerrain } from './sim_gear.js';
import {
  ServoBank,
  VirtualImu,
  RcLinkBuffer,
  ElectroThermalBattery,
  computeComponentInertia,
  computeLowReAeroAdjust,
  stepMotorThermal,
  stepDynamicRotors,
} from './sim_realism.js';

export const DEFAULT_AIRCRAFT_PARAMS = Object.freeze({
  massKg: 6.0,
  wingspanM: 1.4,
  wingAreaM2: 0.35,
  meanChordM: 0.25,
  aspectRatio: 5.6,
  cruiseSpeedMs: 25.0,
  maxThrustPerMotorN: 29.0,
  propMaxRpm: 9500,
  propPitchIn: 0, // Zero selects momentum-consistent cruise pitch estimate.
  totalMaxThrustN: 58.0,
  vTailDihedralDeg: 45,
  vTailElevatorMix: 0.5,
  vTailRudderMix: 0.5,
  vTailMix: Object.freeze({ elevator: 0.5, rudder: 0.5 }),
  stallSpeed1gMs: 14.64,
  cl0: 0.22,
  clAlpha: 4.40,
  clMax: 1.28,
  stallAlphaDeg: 15.0,
  cd0: 0.032,
  oswaldE: 0.78,
  // Physical constants
  rho: 1.225,
  gravity: 9.80665,
  ixx: 0.32,
  iyy: 0.48,
  izz: 0.72,
  gearHeightM: 0.18,
  // Multi-airframe geometry & hardware propulsion specs
  motorLayout: 'twin_wing',
  motorCount: 2,
  tailType: 'v_tail',
  wingMount: 'mid',
  airfoilType: 'naca_2412',
  gearType: 'tricycle',
  wingDihedralDeg: 0,
  wingSweepDeg: 0,
  hasFlaps: false,
  cgOffsetMacPct: 0,
  fieldElevationM: 0,
  airTempC: 15,
  batteryCellsS: 6,
  batteryCapacityMah: 6000,
  motorKv: 525,
  motorRmOhm: 0.050,
  escMaxCurrentA: 80,
  propDiameterIn: 11,
  propPitchInHw: 9,
  propBlades: 2,
  propulsionMode: 'manual',
  aeroMode: 'manual',
  staticMarginPct: 14.0,
  wingPlanform: 'tapered',
  wingtipType: 'standard',
  fuselageType: 'streamlined',
  surfaceFinish: 'monokote_film',
  visualModel: 'classic',
  wingWashoutDeg: 0,
  tailArmRatio: 1.0,
  aileronDiffPct: 0,
  payloadMassKg: 0,
  totalMassKg: 6.0,
  externalPodDrag: false,
  realismMode: 'standard',
  failuresEnabled: true,
  ixz: 0,
});

export const AIRCRAFT_PARAMS = DEFAULT_AIRCRAFT_PARAMS;
export const MAX_STATIC_THRUST_PER_MOTOR_N = 500;

export const FLIGHT_STATES = Object.freeze({
  PASS_THROUGH: 0,
  RATE: 1,
  SELF_LEVELLED: 2,
  WAITING_TO_DISARM: 5,
  DISARMED: 9,
  FAILSAFE: 10,
});

export const WIND_PRESETS = Object.freeze({
  calm: Object.freeze({ id: 'calm', label: 'Rüzgarsız', speedMs: 0.0, dirDeg: 180, gustMs: 0.0 }),
  light: Object.freeze({ id: 'light', label: 'Hafif', speedMs: 3.0, dirDeg: 200, gustMs: 1.0 }),
  moderate: Object.freeze({ id: 'moderate', label: 'Orta', speedMs: 6.5, dirDeg: 210, gustMs: 2.5 }),
  crosswind: Object.freeze({ id: 'crosswind', label: 'Yan Rüzgar', speedMs: 7.0, dirDeg: 90, gustMs: 2.5 }),
});

const STATE_NAMES = Object.freeze({
  [FLIGHT_STATES.PASS_THROUGH]: 'PASS_THROUGH',
  [FLIGHT_STATES.RATE]: 'RATE',
  [FLIGHT_STATES.SELF_LEVELLED]: 'SELF_LEVELLED',
  [FLIGHT_STATES.WAITING_TO_DISARM]: 'WAITING_TO_DISARM',
  [FLIGHT_STATES.DISARMED]: 'DISARMED',
  [FLIGHT_STATES.FAILSAFE]: 'FAILSAFE',
});

const MODE_NAMES = Object.freeze({
  0: 'PASS_THROUGH',
  1: 'RATE',
  2: 'SELF_LEVELLED',
});

const PRESET_CONFIGS = Object.freeze({
  runway: { north: -100, east: 0, up: null, airspeedMs: 0, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: false, modePos: 1 },
  airborne: { north: 0, east: 0, up: 60, airspeedMs: null, yawDeg: 0, pitchDeg: null, rollDeg: 0, armed: true, modePos: 1 },
  hand_launch: { north: -100, east: 0, up: 1.8, airspeedMs: 12.5, yawDeg: 0, pitchDeg: 14, rollDeg: 0, armed: true, modePos: 2 },
  los_fig8: { north: -40, east: 35, up: 45, airspeedMs: null, yawDeg: 0, pitchDeg: null, rollDeg: 0, armed: true, modePos: 1 },
  deep_stall: { north: -80, east: 0, up: 150, airspeedMs: null, yawDeg: 0, pitchDeg: null, rollDeg: 0, armed: true, modePos: 0 },
  stall_drill: { north: -50, east: 0, up: 120, airspeedMs: null, yawDeg: 0, pitchDeg: null, rollDeg: 0, armed: true, modePos: 1 },
  approach: { north: -420, east: 0, up: 45, airspeedMs: null, yawDeg: 0, pitchDeg: null, rollDeg: 0, armed: true, modePos: 2 },
  combat_lock: { north: -120, east: 0, up: 85, airspeedMs: null, yawDeg: 0, pitchDeg: null, rollDeg: 0, armed: true, modePos: 1 },
});

const PILOT_POS = Object.freeze({ north: -110, east: -28, up: 1.7 });

// PlainFlightController constants
const TX_DEADBAND_NORM = 10;
const SWITCH_HIGH_NORM = 512;
const SWITCH_LOW_NORM = -512;
const LOW_THROTTLE_NORM = -922;
const MAX_RATE_RP_CDEG = 20000;
const MAX_RATE_YAW_CDEG = 15000;
const MAX_ANGLE_RP_CDEG = 5500;
const I_WINDUP_LIMIT = 1000000;
const PIDF_TERM_DENOM = 100;
const PIDF_MAX_LIMIT = 10000;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function ownLookup(map, key, fallback) {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : fallback;
}

const HW_PROP_KEYS = [
  'batteryCellsS', 'batteryCapacityMah', 'motorKv', 'motorRmOhm',
  'escMaxCurrentA', 'propDiameterIn', 'propPitchInHw', 'propBlades',
];
const AERO_GEOM_KEYS = [
  'airfoilType', 'tailType', 'motorLayout', 'gearType', 'wingMount',
  'wingPlanform', 'wingtipType', 'fuselageType', 'surfaceFinish', 'externalPodDrag',
  'wingDihedralDeg', 'wingSweepDeg', 'tailArmRatio', 'fieldElevationM', 'airTempC',
];
const MANUAL_AERO_KEYS = ['cl0', 'clAlpha', 'clMax', 'stallAlphaDeg', 'cd0', 'oswaldE', 'rho', 'gearHeightM'];

export function buildAircraftParams(overrides, base = DEFAULT_AIRCRAFT_PARAMS) {
  const b = base && typeof base === 'object' ? base : DEFAULT_AIRCRAFT_PARAMS;
  const src = overrides && typeof overrides === 'object' ? overrides : {};

  const num = (key, lo, hi) => {
    const val = src[key];
    return Number.isFinite(val) ? clamp(val, lo, hi) : (b[key] ?? DEFAULT_AIRCRAFT_PARAMS[key]);
  };
  const pickEnum = (key, map, fallback) => {
    const val = src[key] !== undefined ? src[key] : b[key];
    return typeof val === 'string' && Object.hasOwn(map, val) ? val : fallback;
  };

  const massKg = num('massKg', 0.5, 50.0);
  const wingspanM = num('wingspanM', 0.4, 6.0);
  const wingAreaM2 = num('wingAreaM2', 0.05, 5.0);
  let cruiseSpeedMs = num('cruiseSpeedMs', 8.0, 80.0);
  let maxThrustPerMotorN = num('maxThrustPerMotorN', 1, MAX_STATIC_THRUST_PER_MOTOR_N);
  let propMaxRpm = num('propMaxRpm', 500, 60000);
  const propPitchIn = num('propPitchIn', 0, 60);
  const vTailDihedralDeg = num('vTailDihedralDeg', 10.0, 75.0);

  const motorLayout = pickEnum('motorLayout', MOTOR_LAYOUTS, 'twin_wing');
  const tailType = pickEnum('tailType', TAIL_TYPES, 'v_tail');
  const wingMount = pickEnum('wingMount', WING_MOUNTS, 'mid');
  const airfoilType = pickEnum('airfoilType', AIRFOIL_LIBRARY, 'naca_2412');
  const gearType = pickEnum('gearType', GEAR_TYPES, 'tricycle');
  const wingPlanform = pickEnum('wingPlanform', WING_PLANFORMS, 'tapered');
  const wingtipType = pickEnum('wingtipType', WINGTIP_TYPES, 'standard');
  const fuselageType = pickEnum('fuselageType', FUSELAGE_TYPES, 'streamlined');
  const surfaceFinish = pickEnum('surfaceFinish', SURFACE_FINISHES, 'monokote_film');
  const visualModel = pickEnum('visualModel', VISUAL_MODELS, 'classic');
  const motorCount = MOTOR_LAYOUTS[motorLayout].motorCount;

  const wingDihedralDeg = num('wingDihedralDeg', -5, 20);
  const wingSweepDeg = num('wingSweepDeg', 0, 35);
  const wingWashoutDeg = num('wingWashoutDeg', -2, 5);
  const tailArmRatio = num('tailArmRatio', 0.70, 1.45);
  const aileronDiffPct = num('aileronDiffPct', 0, 60);
  const payloadMassKg = num('payloadMassKg', 0, 25);
  const externalPodDrag = src.externalPodDrag !== undefined ? Boolean(src.externalPodDrag) : Boolean(b.externalPodDrag);
  const totalMassKg = Number((massKg + payloadMassKg).toFixed(3));
  const hasFlaps = src.hasFlaps !== undefined ? Boolean(src.hasFlaps) : Boolean(b.hasFlaps);
  const cgOffsetMacPct = num('cgOffsetMacPct', -10, 12);
  const fieldElevationM = num('fieldElevationM', -500, 6000);
  const airTempC = num('airTempC', -40, 55);
  const batteryCellsS = Math.round(num('batteryCellsS', 2, 14));
  const batteryCapacityMah = num('batteryCapacityMah', 500, 40000);
  const motorKv = num('motorKv', 100, 5000);
  const motorRmOhm = num('motorRmOhm', 0.005, 0.5);
  const escMaxCurrentA = num('escMaxCurrentA', 10, 300);
  const propDiameterIn = num('propDiameterIn', 3, 36);
  const propPitchInHw = num('propPitchInHw', 2, 30);
  const propBlades = Math.round(num('propBlades', 2, 4));

  const realismMode = src.realismMode === 'pilot' || src.realismMode === 'standard'
    ? src.realismMode
    : (b.realismMode || 'standard');
  const failuresEnabled = src.failuresEnabled !== undefined
    ? Boolean(src.failuresEnabled)
    : (b.failuresEnabled !== undefined ? Boolean(b.failuresEnabled) : true);

  const propulsionMode = src.propulsionMode === 'hardware' || src.propulsionMode === 'manual'
    ? src.propulsionMode
    : src.maxThrustPerMotorN !== undefined
      ? 'manual'
      : HW_PROP_KEYS.some(k => src[k] !== undefined)
        ? 'hardware'
        : (b.propulsionMode || 'manual');

  const aeroMode = src.aeroMode === 'auto' || src.aeroMode === 'manual'
    ? src.aeroMode
    : MANUAL_AERO_KEYS.some(k => src[k] !== undefined)
      ? 'manual'
      : AERO_GEOM_KEYS.some(k => src[k] !== undefined)
        ? 'auto'
        : (b.aeroMode || 'manual');

  const mixSrc = src.vTailMix && typeof src.vTailMix === 'object' ? src.vTailMix : {};
  const rawElevMix = Number.isFinite(src.vTailElevatorMix)
    ? src.vTailElevatorMix
    : Number.isFinite(mixSrc.elevator)
      ? mixSrc.elevator
      : b.vTailElevatorMix;
  const rawRudMix = Number.isFinite(src.vTailRudderMix)
    ? src.vTailRudderMix
    : Number.isFinite(mixSrc.rudder)
      ? mixSrc.rudder
      : b.vTailRudderMix;
  const vTailElevatorMix = clamp(rawElevMix, 0.1, 1.0);
  const vTailRudderMix = clamp(rawRudMix, 0.1, 1.0);

  const derivedAero = deriveAeroFromGeometry({
    massKg,
    payloadMassKg,
    wingspanM,
    wingAreaM2,
    tailType,
    motorLayout,
    wingMount,
    airfoilType,
    gearType,
    wingPlanform,
    wingtipType,
    fuselageType,
    surfaceFinish,
    visualModel,
    wingDihedralDeg,
    wingSweepDeg,
    wingWashoutDeg,
    tailArmRatio,
    aileronDiffPct,
    cgOffsetMacPct,
    externalPodDrag,
    fieldElevationM,
    airTempC,
  });

  let cl0 = aeroMode === 'auto' ? derivedAero.cl0 : num('cl0', -0.5, 1.2);
  let clAlpha = aeroMode === 'auto' ? derivedAero.clAlpha : num('clAlpha', 1.0, 8.0);
  let clMax = aeroMode === 'auto' ? derivedAero.clMax : num('clMax', 0.5, 2.5);
  let stallAlphaDeg = aeroMode === 'auto' ? derivedAero.stallAlphaDeg : num('stallAlphaDeg', 6.0, 30.0);
  let cd0 = aeroMode === 'auto' ? derivedAero.cd0 : num('cd0', 0.005, 0.25);
  const oswaldE = aeroMode === 'auto' ? derivedAero.oswaldE : num('oswaldE', 0.3, 1.0);
  const rho = aeroMode === 'auto' ? derivedAero.rho : num('rho', 0.3, 2.0);
  const gravity = num('gravity', 1.0, 20.0);
  const gearHeightM = aeroMode === 'auto' ? derivedAero.gearHeightM : num('gearHeightM', 0.05, 1.0);
  const staticMarginPct = derivedAero.staticMarginPct;

  const meanChordM = Number((wingAreaM2 / wingspanM).toFixed(4));
  const aspectRatio = Number(((wingspanM * wingspanM) / wingAreaM2).toFixed(4));

  const hardware = {
    motorLayout, batteryCellsS, batteryCapacityMah, motorKv, motorRmOhm,
    escMaxCurrentA, propDiameterIn, propPitchInHw, propBlades, airTempC,
  };
  const rawCalibration = Object.hasOwn(src, 'calibrationSummary') ? src.calibrationSummary : b.calibrationSummary;
  const calibrationSummary = propulsionMode === 'hardware'
    ? resolvePropulsionCalibration(hardware, rawCalibration) : null;
  if (propulsionMode === 'hardware') {
    const hwStatic = solveBrushlessPropPoint({ ...hardware, calibrationSummary }, 1, 0, rho, motorCount);
    maxThrustPerMotorN = Number(clamp(hwStatic.thrustPerMotorN, 1, MAX_STATIC_THRUST_PER_MOTOR_N).toFixed(2));
    propMaxRpm = clamp(hwStatic.rpm || 9500, 500, 60000);
  }

  if (aeroMode === 'auto' && src.cruiseSpeedMs === undefined && propulsionMode === 'hardware') {
    const autoCruise = computeAirframeSummary({
      massKg, payloadMassKg, totalMassKg, wingspanM, wingAreaM2, clMax, cd0, oswaldE, rho, gravity,
      tailType, motorLayout, motorCount, hasFlaps, cgOffsetMacPct, tailArmRatio, gearType,
      fieldElevationM, ...hardware, calibrationSummary,
      propulsionMode, maxThrustPerMotorN, propMaxRpm, propPitchIn, cruiseSpeedMs,
    }).optCruiseSpeedMs;
    cruiseSpeedMs = Number(clamp(autoCruise, 8.0, 80.0).toFixed(2));
  }

  if (realismMode === 'pilot' && aeroMode === 'auto') {
    const lowRe = computeLowReAeroAdjust({
      massKg, totalMassKg, gravity, wingspanM, wingAreaM2, meanChordM,
      airfoilType, surfaceFinish, clMax, clAlpha, stallAlphaDeg, cd0, cruiseSpeedMs,
    }, rho, { finishAlreadyApplied: true });
    clMax = Number(lowRe.clMax.toFixed(4));
    clAlpha = Number(lowRe.clAlpha.toFixed(4));
    stallAlphaDeg = Number(lowRe.stallAlphaDeg.toFixed(2));
    cd0 = Number(lowRe.cd0.toFixed(5));
  }

  const totalMaxThrustN = motorCount * maxThrustPerMotorN;
  const stallSpeed1gRaw = Math.sqrt((2 * totalMassKg * gravity) / (rho * wingAreaM2 * clMax));
  const stallSpeed1gMs = Number(stallSpeed1gRaw.toFixed(2));

  const massScale = (totalMassKg / DEFAULT_AIRCRAFT_PARAMS.massKg) *
    (derivedAero.fuseMeta?.inertiaScale ?? 1.0) * (derivedAero.planMeta?.ixxScale ?? 1.0);
  const spanScale2 = Math.pow(wingspanM / DEFAULT_AIRCRAFT_PARAMS.wingspanM, 2);
  let ixx = DEFAULT_AIRCRAFT_PARAMS.ixx * massScale * spanScale2;
  let iyy = DEFAULT_AIRCRAFT_PARAMS.iyy * massScale * spanScale2 * tailArmRatio;
  let izz = DEFAULT_AIRCRAFT_PARAMS.izz * massScale * spanScale2 * tailArmRatio;
  let ixz = 0;

  if (realismMode === 'pilot') {
    const compI = computeComponentInertia({
      massKg, payloadMassKg, wingspanM, wingAreaM2, meanChordM,
      tailType, motorLayout, wingMount, fuselageType, surfaceFinish,
      wingPlanform, wingDihedralDeg, tailArmRatio, propDiameterIn,
    }, getPropHubOffsets({
      motorLayout, wingspanM, meanChordM, wingMount, wingDihedralDeg, propDiameterIn, tailType,
    }));
    ixx = compI.ixx;
    iyy = compI.iyy;
    izz = compI.izz;
    ixz = compI.ixz;
  }

  return {
    massKg,
    wingspanM,
    wingAreaM2,
    meanChordM,
    aspectRatio,
    cruiseSpeedMs,
    maxThrustPerMotorN,
    propMaxRpm,
    propPitchIn,
    totalMaxThrustN,
    vTailDihedralDeg,
    vTailElevatorMix,
    vTailRudderMix,
    vTailMix: { elevator: vTailElevatorMix, rudder: vTailRudderMix },
    stallSpeed1gMs,
    cl0,
    clAlpha,
    clMax,
    stallAlphaDeg,
    cd0,
    oswaldE,
    rho,
    gravity,
    ixx,
    iyy,
    izz,
    gearHeightM,
    motorLayout,
    motorCount,
    tailType,
    wingMount,
    airfoilType,
    gearType,
    wingPlanform,
    wingtipType,
    fuselageType,
    surfaceFinish,
    visualModel,
    wingDihedralDeg,
    wingSweepDeg,
    wingWashoutDeg,
    tailArmRatio,
    aileronDiffPct,
    payloadMassKg,
    totalMassKg,
    externalPodDrag,
    hasFlaps,
    cgOffsetMacPct,
    fieldElevationM,
    airTempC,
    batteryCellsS,
    batteryCapacityMah,
    motorKv,
    motorRmOhm,
    escMaxCurrentA,
    propDiameterIn,
    propPitchInHw,
    propBlades,
    calibrationSummary,
    propulsionMode,
    aeroMode,
    staticMarginPct,
    realismMode,
    failuresEnabled,
    ixz,
  };
}

function cloneAircraftParams(p) {
  return {
    ...p,
    vTailMix: { elevator: p.vTailElevatorMix, rudder: p.vTailRudderMix },
  };
}

export function computePerformanceMetrics(params = DEFAULT_AIRCRAFT_PARAMS) {
  const p = buildAircraftParams(params, DEFAULT_AIRCRAFT_PARAMS);
  const summary = computeAirframeSummary(p);
  const mEff = p.totalMassKg ?? p.massKg;
  const weightN = mEff * p.gravity;
  const stallSpeed1gMs = summary.stallSpeed1gMs;
  const nMax = 4.0;
  const k = 1 / (Math.PI * p.aspectRatio * p.oswaldE);
  const cornerSpeedMs = summary.cornerSpeedMs;

  const propCruise = evaluatePropulsion(p, 1, 1, p.cruiseSpeedMs);
  const thrustCruiseN = propCruise.totalThrust - propCruise.drag;
  const qCruise = 0.5 * p.rho * p.cruiseSpeedMs * p.cruiseSpeedMs;
  const clCruise = weightN / (qCruise * p.wingAreaM2);
  const dragCruiseN = qCruise * p.wingAreaM2 * (p.cd0 + k * clCruise * clCruise);
  const specificExcessPowerCruiseMs = ((thrustCruiseN - dragCruiseN) * p.cruiseSpeedMs) / weightN;

  const motorCount = getMotorCount(p);
  const propPitchSpeedMs = fullPitchSpeed(p);
  const vMaxScan = Math.max(propPitchSpeedMs, stallSpeed1gMs + 2);
  let maxSustainedTurnRateRadS = 0;
  let minTurnRadiusM = Number.POSITIVE_INFINITY;

  for (let v = stallSpeed1gMs; v <= vMaxScan; v += 0.25) {
    const q = 0.5 * p.rho * v * v;
    const nAero = Math.min(nMax, Math.pow(v / stallSpeed1gMs, 2));
    const thrustAvail = motorCount * motorThrust(p, 1, v);
    const d0 = q * p.wingAreaM2 * p.cd0;
    const excessForLift = thrustAvail - d0;
    const nSustSq = excessForLift > 0 ? (q * p.wingAreaM2 * excessForLift) / (k * weightN * weightN) : 0;
    const nSust = Math.sqrt(Math.max(0, nSustSq));
    const nEff = Math.min(nAero, nSust);

    if (nEff > 1.005) {
      const omega = (p.gravity * Math.sqrt(nEff * nEff - 1)) / v;
      const radius = v / omega;
      if (omega > maxSustainedTurnRateRadS) maxSustainedTurnRateRadS = omega;
      if (radius < minTurnRadiusM) minTurnRadiusM = radius;
    }
  }

  if (!Number.isFinite(minTurnRadiusM)) {
    const nInst = Math.min(nMax, Math.pow(cornerSpeedMs / stallSpeed1gMs, 2));
    minTurnRadiusM = nInst > 1.01
      ? (cornerSpeedMs * cornerSpeedMs) / (p.gravity * Math.sqrt(nInst * nInst - 1))
      : 9999;
  }

  const { escLimited: _esc, warnings: _warn, limitAudit: _limitAudit, ...numericSummary } = summary;
  return {
    ...numericSummary,
    escLimitedFlag: _esc ? 1 : 0,
    limitViolationCount: Array.isArray(_limitAudit?.violations) ? _limitAudit.violations.length : 0,
    propPitchSpeedMs,
    minTurnRadiusM,
    maxSustainedTurnRateDegS: maxSustainedTurnRateRadS * RAD2DEG,
    specificExcessPowerCruiseMs,
  };
}

function normAngleDeg360(deg) {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function eulerToQuat(rollDeg, pitchDeg, yawDeg) {
  const hr = 0.5 * rollDeg * DEG2RAD;
  const hp = 0.5 * pitchDeg * DEG2RAD;
  const hy = 0.5 * yawDeg * DEG2RAD;

  const cr = Math.cos(hr);
  const sr = Math.sin(hr);
  const cp = Math.cos(hp);
  const sp = Math.sin(hp);
  const cy = Math.cos(hy);
  const sy = Math.sin(hy);

  return [
    cr * cp * cy + sr * sp * sy,
    sr * cp * cy - cr * sp * sy,
    cr * sp * cy + sr * cp * sy,
    cr * cp * sy - sr * sp * cy,
  ];
}

function normalizeQuat(q) {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 1e-12) return [1, 0, 0, 0];
  const inv = 1 / len;
  return [q[0] * inv, q[1] * inv, q[2] * inv, q[3] * inv];
}

function advanceQuat(q, omega, dt) {
  const [qw, qx, qy, qz] = q;
  const [wp, wq, wr] = omega;
  const rate = Math.hypot(wp, wq, wr);
  const halfAngle = rate * dt * 0.5;
  const c = Math.cos(halfAngle);
  const k = rate > 1e-10 ? Math.sin(halfAngle) / rate : dt * 0.5;
  return normalizeQuat([
    c * qw - k * (qx * wp + qy * wq + qz * wr),
    c * qx + k * (qw * wp + qy * wr - qz * wq),
    c * qy + k * (qw * wq - qx * wr + qz * wp),
    c * qz + k * (qw * wr + qx * wq - qy * wp),
  ]);
}

function quatToAxesNed(q) {
  const [w, x, y, z] = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;

  const forward = [1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy)];
  const right = [2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx)];
  const down = [2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy)];
  return { forward, right, down };
}

function nedToBody(axes, vNed) {
  const { forward, right, down } = axes;
  return [
    forward[0] * vNed[0] + forward[1] * vNed[1] + forward[2] * vNed[2],
    right[0] * vNed[0] + right[1] * vNed[1] + right[2] * vNed[2],
    down[0] * vNed[0] + down[1] * vNed[1] + down[2] * vNed[2],
  ];
}

function bodyToNed(axes, vBody) {
  const { forward, right, down } = axes;
  return [
    forward[0] * vBody[0] + right[0] * vBody[1] + down[0] * vBody[2],
    forward[1] * vBody[0] + right[1] * vBody[1] + down[1] * vBody[2],
    forward[2] * vBody[0] + right[2] * vBody[1] + down[2] * vBody[2],
  ];
}

function nedToWebgl(vNed) {
  return [vNed[1], -vNed[2], -vNed[0]];
}

function createPidState() {
  return { iTerm: 0, dLastError: 0 };
}

function resetPidState(pid) {
  pid.iTerm = 0;
  pid.dLastError = 0;
}

function stepPidf(pid, setPointCdeg, actualCdeg, kp, ki, kd, kff, dtSub, allowWindup = false) {
  const error = setPointCdeg - actualCdeg;
  const pTerm = error * kp;
  const dTerm = clamp((error - pid.dLastError) * kd, -500000, 500000);
  pid.dLastError = error;
  const fTerm = setPointCdeg * kff;
  const maxUnits = PIDF_MAX_LIMIT * PIDF_TERM_DENOM;
  const preRaw = pTerm + pid.iTerm + dTerm + fTerm;
  const saturated = !allowWindup && ((preRaw > maxUnits && error > 0) || (preRaw < -maxUnits && error < 0));
  if (!saturated) {
    pid.iTerm = clamp(pid.iTerm + error * ki * dtSub, -I_WINDUP_LIMIT, I_WINDUP_LIMIT);
  }
  const raw = (pTerm + pid.iTerm + dTerm + fTerm) / PIDF_TERM_DENOM;
  return clamp(raw, -PIDF_MAX_LIMIT, PIDF_MAX_LIMIT) / PIDF_MAX_LIMIT;
}

function angularAccel(tauX, tauY, tauZ, omega, P) {
  const [p, q, r] = omega;
  const ixz = P.ixz || 0;
  if (Math.abs(ixz) < 1e-9) {
    return [
      (tauX - (P.izz - P.iyy) * q * r) / P.ixx,
      (tauY - (P.ixx - P.izz) * r * p) / P.iyy,
      (tauZ - (P.iyy - P.ixx) * p * q) / P.izz,
    ];
  }
  const invDet = 1 / Math.max(1e-6, P.ixx * P.izz - ixz * ixz);
  const txp = tauX - (P.izz - P.iyy) * q * r + ixz * p * q;
  const typ = tauY - (P.ixx - P.izz) * r * p - ixz * (p * p - r * r);
  const tzp = tauZ - (P.iyy - P.ixx) * p * q - ixz * q * r;
  return [
    (P.izz * txp + ixz * tzp) * invDet,
    typ / P.iyy,
    (ixz * txp + P.ixx * tzp) * invDet,
  ];
}

function modePosToCh4(modePos) {
  if (modePos === 0) return -1024;
  if (modePos === 2) return 1024;
  return 0;
}

function onPavedRunway(north, east) {
  return north >= RUNWAY_SPEC.northMin && north <= RUNWAY_SPEC.northMax && Math.abs(east) <= RUNWAY_SPEC.widthM / 2;
}

function contactFraction(before, after) {
  if (before <= 0) return 0;
  return after <= 0 ? before / (before - after) : Infinity;
}

// Interpolate each contact separately. The lowest wheel may change during a
// bank, so interpolating the two minima can give a fictitious touchdown.
function terrainGearHit(before, after, dt) {
  let fraction = Infinity, sinkMs = 0;
  for (let i = 0; i < before.wheels.length; i++) {
    const a = before.wheels[i], b = after.wheels[i];
    const t = contactFraction(a.clearance, b.clearance);
    if (!Number.isFinite(t) || t > fraction) continue;
    const cosSlope = a.normalScale + t * (b.normalScale - a.normalScale);
    const closing = Math.max(0, (a.clearance - b.clearance) * cosSlope / dt);
    sinkMs = t < fraction ? closing : Math.max(sinkMs, closing);
    fraction = t;
  }
  return { fraction, sinkMs };
}

function wingMountDown(p) {
  return p.wingMount === 'high' ? -0.040 : p.wingMount === 'low' ? 0.032 : 0;
}

// Same span, sweep shear and dihedral convention as the rendered panels.
function wingOffset(p, side, length) {
  const angle = p.wingDihedralDeg * DEG2RAD;
  const lateral = length * Math.cos(angle);
  return [-lateral * Math.tan(p.wingSweepDeg * DEG2RAD), side * lateral, wingMountDown(p) - length * Math.sin(angle)];
}

function fuselageClearance(up, axes, params, gearCollapsed = false) {
  const pitch = Math.asin(clamp(-axes.forward[2], -1, 1)) * RAD2DEG;
  const roll = Math.atan2(axes.right[2], axes.down[2]) * RAD2DEG;
  const supported = ((params.gearType === 'belly_handlaunch' || gearCollapsed) && pitch >= -10 && pitch <= 18) ||
    (params.gearType === 'taildragger' && !gearCollapsed && pitch >= 0 && pitch <= 14);
  // The skid or tailwheel supports the fuselage throughout a normal flare.
  if (supported && Math.abs(roll) < 25) return up;
  const scale = clamp(params.wingspanM / 1.4, 0.4, 3);
  const f = axes.forward[2], d = axes.down[2], r = axes.right[2];
  const nose = 0.52 * f + 0.015 * Math.hypot(r, d);
  const tail = -0.58 * f - 0.02 * d + 0.026 * Math.hypot(r, d);
  return up - scale * Math.max(nose, tail);
}

function getPropHubOffsets(params) {
  const layout = params.motorLayout || 'twin_wing';
  const scale = clamp(params.wingspanM / 1.4, 0.4, 3.0);
  const chordScale = clamp((params.meanChordM || 0.25) / 0.25, 0.3, 4.0);
  const mountY = params.wingMount === 'high' ? 0.040 : params.wingMount === 'low' ? -0.032 : 0.0;
  const dihRad = clamp(params.wingDihedralDeg || 0, -5, 20) * DEG2RAD;
  const radius = clamp(Number(params.propDiameterIn) || 11, 3, 36) * 0.0254 * 0.5;
  if (layout === 'single_tractor') {
    return [{ key: 'L', posBody: [0.555 * scale, 0, 0], radius, sideSign: 0 }];
  }
  if (layout === 'single_pusher') {
    const pushBack = (params.tailType === 'twin_boom' ? 0.31 : 0.64) * scale;
    const pushUp = params.tailType === 'twin_boom' ? 0.035 : 0.025;
    return [{ key: 'L', posBody: [-pushBack, 0, -pushUp], radius, sideSign: 0 }];
  }
  const latY = 0.28 * scale;
  const upOffset = mountY + 0.022 * Math.cos(dihRad) + latY * Math.sin(dihRad);
  const xFwd = layout === 'twin_pusher'
    ? -(0.25 + 0.08 * (chordScale - 1)) * scale
    : (0.215 + 0.11 * (chordScale - 1)) * scale;
  return [
    { key: 'L', posBody: [xFwd, -latY, -upOffset], radius, sideSign: -1 },
    { key: 'R', posBody: [xFwd, latY, -upOffset], radius, sideSign: 1 },
  ];
}

function wingStructGLimit(surfaceFinish) {
  if (surfaceFinish === 'composite_smooth') return 15.0;
  if (surfaceFinish === 'monokote_film') return 12.0;
  if (surfaceFinish === 'epo_foam') return 11.0;
  if (surfaceFinish === 'eps_foam') return 9.5;
  return 11.0;
}

export class VTailFlightSim {
  constructor(initialPreset = 'runway', aircraftParams = null) {
    this._params = buildAircraftParams(aircraftParams, DEFAULT_AIRCRAFT_PARAMS);
    this._pEff = { ...this._params };
    this._aero = deriveAeroConstants(this._params);
    this._aeroState = createAeroState();
    this._atmosphere = new DrydenAtmosphere(0x5EED1234);
    this._seeds = { atmosphere: 0x5EED1234, imu: 0x51A79001 };
    this._recorder = new FlightRecorder();
    this._perfStatic = computePerformanceMetrics(this._params);
    this._wind = {
      preset: 'calm',
      gustEnabled: false,
      baseSpeedMs: 0,
      dirDeg: 180,
      gustMs: 0,
    };
    this._input = {
      ch: [0, 0, -1024, 0, 0, 0, -1024, 0],
      failsafe: false,
      lostComms: false,
      pitchInverted: false,
      brake: 0,
      flapPos: 0,
      motorFactors: [1, 1],
    };
    this._pids = {
      roll: createPidState(),
      pitch: createPidState(),
      yaw: createPidState(),
    };
    this._servos = new ServoBank();
    this._imu = new VirtualImu(0x51A79001);
    this._rcLink = new RcLinkBuffer(0.020, 0.100);
    this._battery = new ElectroThermalBattery();
    this._rotorDyn = { omegaL: 0, omegaR: 0 };
    this._motorTherm = { tempL: 15, tempR: 15, burnedL: false, burnedR: false, rmScaleL: 1, rmScaleR: 1 };
    this._fcAccumS = 0;
    this._lastFcOut = null;
    this._imuState = { pCdeg: 0, qCdeg: 0, rCdeg: 0, rollDeg: 0, pitchDeg: 0, horizonDriftDeg: 0, gyroClipped: false };
    this._battState = null;
    this._lastDynRotors = null;
    this._terrainCtx = null;
    this.reset(initialPreset);
  }

  setTerrainContext(ctx) {
    if (ctx && typeof ctx === 'object' && typeof ctx.getTerrainHeight === 'function') {
      this._terrainCtx = ctx;
      return true;
    }
    this._terrainCtx = null;
    return false;
  }

  getTerrainContext() {
    return this._terrainCtx;
  }

  _groundUpAt(north, east) {
    if (!this._terrainCtx) return 0;
    const h = Number(this._terrainCtx.getTerrainHeight(east, -north));
    return Number.isFinite(h) ? h : 0;
  }

  _onPavedSurface(north, east) {
    if (this._terrainCtx?.takeoffPad) {
      const pad = this._terrainCtx.takeoffPad;
      return Math.hypot(east - pad.x, -north - pad.z) <= 25;
    }
    return onPavedRunway(north, east);
  }

  _centerlineOffsetAt(north, east) {
    const pad = this._terrainCtx?.takeoffPad;
    if (pad && Number.isFinite(pad.x) && Number.isFinite(pad.z)) {
      const hdgRad = (Number.isFinite(pad.headingDeg) ? pad.headingDeg : 0) * DEG2RAD;
      const dN = north + pad.z;
      const dE = east - pad.x;
      return Math.abs(-dN * Math.sin(hdgRad) + dE * Math.cos(hdgRad));
    }
    return Math.abs(east);
  }

  _checkTerrainBuilding(startPos, endPos, axes, endAxes, params) {
    const ctx = this._terrainCtx;
    if (typeof ctx?.checkBuildingCollision !== 'function') return null;
    const pad = 0.15;
    const span = params.wingspanM * 0.5;
    const scale = clamp(params.wingspanM / 1.4, 0.4, 3);
    const dn = endPos[0] - startPos[0], de = endPos[1] - startPos[1], dd = endPos[2] - startPos[2];
    if (ctx.mayHitStructure) {
      // 35° maximum sweep, 4 cm mount offset. Include the entire substep
      // even if both CG endpoints lie in empty grid cells.
      const radius = Math.max(1.23 * span + 0.04, 0.58 * scale) + pad + 0.5 * Math.hypot(dn, de, dd);
      if (!ctx.mayHitStructure(startPos[1] + de / 2, -startPos[2] - dd / 2, -startPos[0] - dn / 2, radius)) return null;
    }
    let first = null;
    const startFrame = axes || endAxes, endFrame = endAxes || axes;
    // Sweep overlapping probes along each panel and fuselage. Interpolate
    // each probe's world-space endpoints, including rotation during the step.
    const sweep = body => {
      const a = startFrame ? bodyToNed(startFrame, body) : body;
      const b = endFrame ? bodyToNed(endFrame, body) : body;
      const x = startPos[1] + a[1], y = -startPos[2] - a[2], z = -startPos[0] - a[0];
      const dx = de + b[1] - a[1], dy = -dd - b[2] + a[2], dz = -dn - b[0] + a[0];
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / pad));
      const check = t => ctx.checkBuildingCollision(x + t * dx, y + t * dy, z + t * dz, pad);
      for (let i = 0; i <= steps && (!first || (i - 1) / steps < first.fraction); i++) {
        let t = i / steps;
        let hit = check(t);
        if (!hit) continue;
        if (i > 0) {
          let lo = (i - 1) / steps;
          for (let j = 0; j < 10; j++) {
            const mid = (lo + t) * 0.5;
            const earlier = check(mid);
            if (earlier) { t = mid; hit = earlier; }
            else lo = mid;
          }
        }
        if (!first || t < first.fraction) {
          const name = typeof hit.name === 'string' ? hit.name.trim() : '';
          first = {
            buildingId: hit.id ?? (name || 'rte'), name, fraction: t,
            north: -z - t * dz, east: x + t * dx, up: y + t * dy,
          };
        }
        return;
      }
    };
    sweep([0, 0, 0]);
    if (!startFrame || first?.fraction === 0) return first;
    for (const sign of [-1, 1]) {
      const tip = wingOffset(params, sign, span * (this._damage[sign < 0 ? 'wingL' : 'wingR'] === 'broken' ? 0.42 : 1));
      const rootZ = wingMountDown(params);
      const n = Math.ceil(Math.hypot(tip[0], tip[1], tip[2] - rootZ) / pad);
      for (let j = 1; j <= n; j++) {
        const u = j / n;
        sweep([tip[0] * u, tip[1] * u, rootZ + (tip[2] - rootZ) * u]);
        if (first?.fraction === 0) return first;
      }
      const arm = (sign > 0 ? 0.52 : -0.58) * scale;
      const count = Math.ceil(Math.abs(arm) / pad);
      for (let j = 1; j <= count; j++) {
        sweep([arm * j / count, 0, 0]);
        if (first?.fraction === 0) return first;
      }
    }
    return first;
  }

  setRealismMode(mode) {
    const prev = this._params.realismMode || 'standard';
    const next = mode === 'pilot' ? 'pilot' : 'standard';
    const res = this.setAircraftParams({ realismMode: next });
    if (next === 'pilot' && prev !== 'pilot' && this._quat) {
      const euler = this._extractEulerDeg(quatToAxesNed(this._quat));
      const tAmb = clamp(this._params.airTempC ?? 15, -20, 55);
      this._imu.reset(euler.rollDeg, euler.pitchDeg, euler.yawDeg);
      this._rcLink.reset(this._input);
      this._servos.reset(this._input.flapPos || 0);
      this._fcAccumS = 0;
      this._lastFcOut = null;
      this._imuState = {
        pCdeg: this._omegaBody[0] * RAD2DEG * 100,
        qCdeg: this._omegaBody[1] * RAD2DEG * 100,
        rCdeg: this._omegaBody[2] * RAD2DEG * 100,
        rollDeg: euler.rollDeg,
        pitchDeg: euler.pitchDeg,
        horizonDriftDeg: 0,
        gyroClipped: false,
      };
      if (!this._battState) {
        this._battery.reset(tAmb);
      }
      const rpmInitL = this._lastProp?.rpmL ?? (this._params.propMaxRpm * this._rotorRatioL);
      const rpmInitR = this._lastProp?.rpmR ?? (this._params.propMaxRpm * this._rotorRatioR);
      this._rotorDyn = {
        omegaL: (rpmInitL / 60) * 2 * Math.PI,
        omegaR: this._params.motorCount === 2 ? (rpmInitR / 60) * 2 * Math.PI : 0,
      };
    }
    return res;
  }

  getRealismMode() {
    return this._params.realismMode || 'standard';
  }

  // The profile's density and temperature are reference conditions. A
  // georeferenced map supplies its datum for automatic sea-level profiles.
  // Explicit elevated-field lessons and manual rho retain their own datum.
  _effectiveParams(localUp) {
    const P = this._params;
    if (P.realismMode !== 'pilot') return P;
    const origin = this._terrainCtx?.originElevM;
    const useMap = P.aeroMode === 'auto' && P.fieldElevationM === 0 && Number.isFinite(origin);
    const dh = clamp(localUp + (useMap ? origin : 0), -1000, 11000 - P.fieldElevationM);
    const L = 0.0065;
    const eff = this._pEff;
    eff.airTempC = P.airTempC - L * dh;
    const ratio = (eff.airTempC + 273.15) / (P.airTempC + 273.15);
    eff.rho = P.rho * Math.pow(ratio, 9.80665 / (287.058 * L) - 1);
    return eff;
  }

  _clearTransientFailures() {
    if (this._damage) {
      if (this._damage.battery === 'low' || this._damage.battery === 'warn' || this._damage.battery === 'depleted') {
        this._damage.battery = 'ok';
      }
      if (this._damage.escStateL === 'throttling' || this._damage.escStateL === 'thermal_cut') {
        this._damage.escStateL = 'ok';
        this._damage.escScaleL = 1.0;
      }
      if (this._damage.escStateR === 'throttling' || this._damage.escStateR === 'thermal_cut') {
        this._damage.escStateR = 'ok';
        this._damage.escScaleR = 1.0;
      }
      this._damage.escOverloadTimeL = 0;
      this._damage.escOverloadTimeR = 0;
      this._damage.gOverloadTimeS = 0;
    }
    if (this._battery) this._battery.lvcCutLatched = false;
    if (this._battState) {
      this._battState.lvcThrottleScale = 1.0;
      this._battState.depleted = false;
    }
  }

  setFailuresEnabled(enabled) {
    const next = Boolean(enabled);
    return this.setAircraftParams({ failuresEnabled: next });
  }

  getFailuresEnabled() {
    return this._params.failuresEnabled !== false;
  }

  getTrimThrottle(airspeedMs = this._params.cruiseSpeedMs) {
    return solveCruiseTrimThrottle(this._effectiveParams(-this._posNed[2]), airspeedMs);
  }

  setAircraftParams(params) {
    if (!params || typeof params !== 'object') {
      return this.getAircraftParams();
    }
    const previousRealism = this._params.realismMode;
    this._params = buildAircraftParams(params, this._params);
    this._pEff = { ...this._params };
    if (this._params.failuresEnabled === false) {
      this._clearTransientFailures();
    }
    this._aero = deriveAeroConstants(this._params);
    this._perfStatic = computePerformanceMetrics(this._params);
    if (this._posNed && this._quat) {
      const axes = quatToAxesNed(this._quat);
      const enteringPilot = previousRealism !== 'pilot' && this._params.realismMode === 'pilot';
      this._refreshAirborneLoads(axes, enteringPilot);
      this._recomputeDerivedTelemetry(axes);
    }
    return this.getAircraftParams();
  }

  getAircraftParams() {
    return cloneAircraftParams(this._params);
  }

  reset(preset = 'runway', { brokenLeftProp = false, atmosphereSeed, imuSeed } = {}) {
    const P = this._params;
    const A = this._aero;
    let rawCfg;
    if (typeof preset === 'string') {
      const presetKey = preset === 'hand_launch_drill' ? 'hand_launch' : preset;
      rawCfg = ownLookup(PRESET_CONFIGS, presetKey, PRESET_CONFIGS.runway);
    } else if (preset && typeof preset === 'object') {
      rawCfg = {
        north: Number.isFinite(preset.north) ? preset.north : -100,
        east: Number.isFinite(preset.east) ? preset.east : 0,
        up: Number.isFinite(preset.up) ? preset.up : P.gearHeightM,
        airspeedMs: Number.isFinite(preset.airspeedMs) ? Math.max(0, preset.airspeedMs) : 0,
        yawDeg: Number.isFinite(preset.yawDeg) ? preset.yawDeg : 0,
        pitchDeg: Number.isFinite(preset.pitchDeg) ? preset.pitchDeg : 0,
        rollDeg: Number.isFinite(preset.rollDeg) ? preset.rollDeg : 0,
        armed: preset.armed !== undefined ? Boolean(preset.armed) : false,
        modePos: preset.modePos !== undefined ? clamp(Math.round(preset.modePos), 0, 2) : 1,
      };
    } else {
      rawCfg = PRESET_CONFIGS.runway;
    }

    const isStringPreset = typeof preset === 'string';
    const isHandLaunch = preset === 'hand_launch' || preset === 'hand_launch_drill';
    const isPadSpawnPreset = (isStringPreset && (preset === 'runway' || isHandLaunch)) ||
      (preset && typeof preset === 'object' && preset.padSpawn === true);
    let spawnNorth = rawCfg.north;
    let spawnEast = rawCfg.east;
    let spawnYawDeg = rawCfg.yawDeg;
    if (this._terrainCtx?.takeoffPad && isPadSpawnPreset) {
      const pad = this._terrainCtx.takeoffPad;
      if (Number.isFinite(pad.x) && Number.isFinite(pad.z)) {
        spawnNorth = -pad.z;
        spawnEast = pad.x;
        spawnYawDeg = Number.isFinite(pad.headingDeg) ? pad.headingDeg : 0;
      }
    }
    const groundUpInit = this._groundUpAt(spawnNorth, spawnEast);
    const relUpCfg = rawCfg.up ?? P.gearHeightM;
    const upInit = this._terrainCtx
      ? (isStringPreset || isPadSpawnPreset || preset?.upIsAgl === true
          ? groundUpInit + Math.max(P.gearHeightM, relUpCfg)
          : Math.max(groundUpInit + P.gearHeightM, relUpCfg))
      : Math.max(P.gearHeightM, relUpCfg);
    const aglInit = upInit - groundUpInit;
    const initialAir = this._effectiveParams(upInit);
    const vs1 = Math.max(4, P.stallSpeed1gMs * Math.sqrt(P.rho / initialAir.rho));
    let airspeedInit;
    if (isHandLaunch) {
      airspeedInit = Math.max(12.5, vs1 * (preset === 'hand_launch_drill' ? 1.25 : 0.92));
    } else if (preset === 'stall_drill') {
      airspeedInit = vs1 * 1.06;
    } else if (preset === 'deep_stall') {
      airspeedInit = vs1 * 1.12;
    } else if (preset === 'approach') {
      airspeedInit = Math.max(12, 20 * (vs1 / 14.64));
    } else if (preset === 'los_fig8') {
      airspeedInit = Math.max(12, 24 * (vs1 / 14.64));
    } else {
      airspeedInit = Number.isFinite(rawCfg.airspeedMs) ? rawCfg.airspeedMs : P.cruiseSpeedMs;
    }
    const namedAirStart = isStringPreset && !isHandLaunch && aglInit > P.gearHeightM;
    const gamma = preset === 'approach' ? -3 * DEG2RAD : 0;
    const trimCL = ((P.totalMassKg ?? P.massKg) * P.gravity * Math.cos(gamma)) /
      (0.5 * initialAir.rho * Math.max(1, airspeedInit) ** 2 * P.wingAreaM2);
    const trimDeg = clamp(((trimCL - P.cl0) / P.clAlpha) * RAD2DEG, -5, P.stallAlphaDeg - 1.5);
    const groundTailSit = aglInit <= P.gearHeightM && P.gearType === 'taildragger' && rawCfg.pitchDeg === 0 ? 7.5 : null;
    const pitchInit = preset === 'deep_stall'
      ? P.stallAlphaDeg + 18
      : namedAirStart
        ? trimDeg + gamma * RAD2DEG
        : (groundTailSit ?? rawCfg.pitchDeg ?? 0);
    const trimmed = namedAirStart ||
      (!isHandLaunch && aglInit > P.gearHeightM && Math.abs(pitchInit - trimDeg) < 0.01);
    const cfg = {
      ...rawCfg,
      north: spawnNorth,
      east: spawnEast,
      yawDeg: spawnYawDeg,
      up: upInit,
      airspeedMs: airspeedInit,
      pitchDeg: pitchInit,
    };

    const atmoSeed = Number.isFinite(atmosphereSeed) ? (atmosphereSeed >>> 0) : 0x5EED1234;
    const imuSeedVal = Number.isFinite(imuSeed) ? (imuSeed >>> 0) : 0x51A79001;
    this._seeds = { atmosphere: atmoSeed, imu: imuSeedVal };
    this._atmosphere.reset(atmoSeed);
    this._aeroState = createAeroState();
    this._posNed = [cfg.north, cfg.east, -cfg.up];
    this._quat = normalizeQuat(eulerToQuat(cfg.rollDeg, cfg.pitchDeg, cfg.yawDeg));
    const axes = quatToAxesNed(this._quat);

    const onGroundInit = aglInit <= P.gearHeightM + 1e-6;
    this._flightTimeS = 0;
    const windNow = this._fieldWind(this._atmosphere.evalInitial(this._wind, 0));
    if (onGroundInit && cfg.airspeedMs === 0) {
      this._velNed = [0, 0, 0];
    } else if (trimmed) {
      const yaw = cfg.yawDeg * DEG2RAD;
      const horizontal = cfg.airspeedMs * Math.cos(gamma);
      this._velNed = [
        horizontal * Math.cos(yaw) + windNow[0],
        horizontal * Math.sin(yaw) + windNow[1],
        windNow[2] - cfg.airspeedMs * Math.sin(gamma),
      ];
    } else {
      this._velNed = [
        axes.forward[0] * cfg.airspeedMs + windNow[0],
        axes.forward[1] * cfg.airspeedMs + windNow[1],
        axes.forward[2] * cfg.airspeedMs + windNow[2],
      ];
    }
    this._omegaBody = [0, 0, 0];

    this._input.ch = [0, 0, -1024, 0, modePosToCh4(cfg.modePos), -1024, cfg.armed ? 1024 : -1024, 0];
    this._input.brake = 0;
    this._input.yawTrim = 0;
    this._input.flapPos = 0;
    this._input.motorFactors = [1, 1];
    this._input.failsafe = false;
    this._input.lostComms = false;

    resetPidState(this._pids.roll);
    resetPidState(this._pids.pitch);
    resetPidState(this._pids.yaw);

    const initFcState = cfg.armed ? cfg.modePos : FLIGHT_STATES.DISARMED;
    this._fcState = initFcState;
    this._lastFcState = initFcState;

    const tAmb = clamp(initialAir.airTempC, -20, 55);
    this._servos.reset(0);
    this._imu.reset(cfg.rollDeg, cfg.pitchDeg, cfg.yawDeg, imuSeedVal);
    this._rcLink.reset(this._input);
    this._battery.reset(tAmb);
    this._motorTherm = { tempL: tAmb, tempR: tAmb, burnedL: false, burnedR: false, rmScaleL: 1, rmScaleR: 1 };
    this._fcAccumS = 0;
    this._lastFcOut = null;
    this._imuState = {
      pCdeg: 0, qCdeg: 0, rCdeg: 0, rollDeg: cfg.rollDeg, pitchDeg: cfg.pitchDeg,
      horizonDriftDeg: 0, gyroClipped: false,
    };
    this._lastDynRotors = null;
    this._battState = {
      vocCellV: 4.18, r0Ohm: 0.024, vpV: 0, packVoltageV: P.batteryCellsS * 4.18,
      cellVoltageV: 4.18, filteredCellV: 4.18, totalCurrentA: 0, mahDelta: 0,
      lvcThrottleScale: 1, battTempC: tAmb, depleted: false,
    };
    let initOmegaProp = 0;
    if (P.realismMode === 'pilot' && cfg.armed && trimmed && cfg.airspeedMs > 0 && P.propulsionMode === 'hardware') {
      const thTrim = clamp(solveCruiseTrimThrottle(initialAir, cfg.airspeedMs), 0, 1);
      const ptTrim = solveBrushlessPropPoint(initialAir, thTrim, cfg.airspeedMs, initialAir.rho, P.motorCount, { cellVocV: 4.18 });
      initOmegaProp = (ptTrim.nRevS || 0) * 2 * Math.PI;
    }
    this._rotorDyn = { omegaL: brokenLeftProp ? 0 : initOmegaProp, omegaR: P.motorCount === 2 ? initOmegaProp : 0 };
    this._damage = {
      motorL: brokenLeftProp ? 'prop_strike' : 'ok',
      motorR: 'ok',
      wingL: 'ok',
      wingR: 'ok',
      wingLHealth: 1.0,
      wingRHealth: 1.0,
      gear: 'ok',
      battery: 'ok',
      escTempL: tAmb,
      escTempR: tAmb,
      escStateL: 'ok',
      escStateR: 'ok',
      escScaleL: 1.0,
      escScaleR: 1.0,
      escOverloadTimeL: 0,
      escOverloadTimeR: 0,
      gOverloadTimeS: 0,
      events: [],
      lastEvent: null,
    };

    if (brokenLeftProp) this._recordDamageEvent('motor_L', 'Ders başlangıcı · Sol pervane kırık');
    this._batteryUsedMah = 0;
    this._crashed = false;
    this._crashReason = '';
    this._impact = null;
    this._landingEvent = null;
    this._wasOnGround = onGroundInit;
    this._weightOnWheels = onGroundInit;
    this._stalled = false;
    this._stallDir = 0;
    this._stallTimeS = 0;
    this._stallSeverity = 0;
    this._wingDropDir = 0;
    this._gForce = 1.0;
    this._wingNormalN = 0;
    this._landingArmed = !onGroundInit;
    this._strutDeltaV = 0;
    this._entrySinkMs = null;
    this._rotorRatioL = 0;
    this._rotorRatioR = 0;

    this._accelNed = [0, 0, 0];
    this._lastProp = {
      totalThrust: 0, powerW: 0, currentA: 0, drag: 0,
      slipstreamL: 0, slipstreamR: 0, slipstreamCenter: 0,
      packVoltageV: P.batteryCellsS * 3.85, escLimited: false, tipMach: 0,
      rpmL: 0, rpmR: 0, motorCount: P.motorCount,
    };
    this._lastAero = {
      clMean: 0, cdMean: P.cd0, leftStallFrac: 0, rightStallFrac: 0,
      propwashMs: 0, deepStallFactor: 0,
    };

    // Initialize steady downwash state so steady trim starts free of transient pitch wake error.
    const [u0, v0, w0] = nedToBody(axes, [
      this._velNed[0] - windNow[0],
      this._velNed[1] - windNow[1],
      this._velNed[2] - windNow[2],
    ]);
    const alpha0 = airflowAlpha(u0, v0, w0, onGroundInit);
    const cl0Init = computeAirfoilCL(alpha0, P, A.stallAlphaRad);
    this._aeroState.downwashRad = clamp((2 * cl0Init) / (Math.PI * (A.effectiveAR || P.aspectRatio)), -0.35, 0.35);

    this._lastSurfaces = {
      leftAileron: 0,
      uRoll: 0,
      rightAileron: 0,
      leftTaileron: 0,
      rightTaileron: 0,
      uElev: 0,
      uRud: 0,
      flapPos: 0,
      throttle: 0,
      motor1ThrustN: 0,
      motor2ThrustN: 0,
      propRpm: 0,
    };
    this._lastFc = {
      state: initFcState,
      stateName: STATE_NAMES[initFcState] || 'DISARMED',
      armed: cfg.armed,
      modePos: cfg.modePos,
      modeName: MODE_NAMES[cfg.modePos],
      failsafe: false,
      lostComms: false,
      throttleHigh: false,
    };
    this._lastWind = {
      windVector: [windNow[0], windNow[1], -windNow[2]],
      windSpeedMs: Math.hypot(windNow[0], windNow[1]),
      windDirDeg: Math.hypot(windNow[0], windNow[1]) > 0.01
        ? normAngleDeg360(Math.atan2(windNow[1], windNow[0]) * RAD2DEG)
        : this._wind.dirDeg,
    };
    this._refreshAirborneLoads(axes, true);
    this._recomputeDerivedTelemetry(axes);
    this._recorder.clear();
    this._recorder.record(this._cachedState, P);
  }

  _batteryStatus() {
    const cap = Math.max(500, Number(this._params.batteryCapacityMah) || 6000);
    const soc = clamp(1 - this._batteryUsedMah / cap, 0, 1);
    if (this._params.failuresEnabled === false) {
      return { soc, depleted: false, lvcScale: 1.0 };
    }
    const depleted = soc <= 0;
    const lvcScale = this._params.realismMode === 'pilot' && this._battState
      ? this._battState.lvcThrottleScale
      : depleted
        ? 0
        : soc < 0.05
          ? clamp(0.25 + 0.75 * (soc / 0.05), 0.25, 1.0)
          : 1.0;
    return { soc, depleted, lvcScale };
  }

  _effectiveMotorFactors() {
    const u = this._input.motorFactors;
    const d = this._damage;
    const battOk = !this._batteryStatus().depleted;
    return [
      battOk ? (u[0] ?? 1) * (d.motorL === 'ok' ? 1 : 0) * (d.escScaleL > 0.001 ? 1 : 0) : 0,
      battOk && this._params.motorCount === 2
        ? (u[1] ?? 1) * (d.motorR === 'ok' ? 1 : 0) * (d.escScaleR > 0.001 ? 1 : 0)
        : 0,
    ];
  }

  _canAcceptThrottleCommand(fcState = this._lastFc?.state ?? this._fcState) {
    const batt = this._batteryStatus();
    const fcAllowsThrottle =
      fcState < FLIGHT_STATES.WAITING_TO_DISARM &&
      !this._lastFc?.failsafe &&
      !this._lastFc?.lostComms;
    return (
      fcAllowsThrottle &&
      !batt.depleted &&
      batt.lvcScale > 0.001 &&
      this._effectiveMotorFactors().some(f => f > 0.001)
    );
  }

  _propOpts(throttleCut = false) {
    const d = this._damage;
    const batt = this._batteryStatus();
    const pilotRealism = this._params.realismMode === 'pilot';
    return {
      allowBurst: true,
      escThermalScale: [d.escScaleL, d.escScaleR],
      brokenProps: [d.motorL === 'prop_strike', d.motorR === 'prop_strike'],
      batterySoc: batt.soc,
      batteryDepleted: batt.depleted,
      lvcScale: batt.lvcScale,
      throttleCut: Boolean(throttleCut),
      pilotRealism,
      dynamicRotors: pilotRealism ? this._lastDynRotors : null,
      vocPackV: pilotRealism && this._battState ? this._battState.packVoltageV : undefined,
      rBattOhm: pilotRealism && this._battState ? this._battState.r0Ohm : undefined,
    };
  }

  _wingHealth() {
    return { left: this._damage.wingLHealth, right: this._damage.wingRHealth };
  }

  _recordDamageEvent(part, reason) {
    this._damage.events.push({ timeS: Number(this._flightTimeS.toFixed(2)), part, reason });
    if (this._damage.events.length > 20) this._damage.events.shift();
    this._damage.lastEvent = reason;
  }

  _stepEscThermal(dtSub, prop, airspeed, ambientC) {
    const P = this._params;
    if (P.propulsionMode !== 'hardware') return;
    const tAmb = clamp(ambientC ?? P.airTempC ?? 15, -20, 55);
    const escMaxA = clamp(P.escMaxCurrentA || 80, 10, 300);
    const count = P.motorCount === 2 ? 2 : 1;
    const isPusher = P.motorLayout === 'single_pusher' || P.motorLayout === 'twin_pusher';

    for (let idx = 0; idx < count; idx++) {
      const sideTag = idx === 0 ? 'L' : 'R';
      const label = count === 1 ? 'ESC' : (idx === 0 ? 'Sol ESC' : 'Sağ ESC');
      const mKey = 'motor' + sideTag;
      const tKey = 'escTemp' + sideTag;
      const sKey = 'escState' + sideTag;
      const scKey = 'escScale' + sideTag;
      const ovKey = 'escOverloadTime' + sideTag;

      const d = this._damage;
      const wash = isPusher ? 0 : count === 1 ? (prop.slipstreamCenter || 0) : (idx === 0 ? prop.slipstreamL : prop.slipstreamR);
      const coolFlow = 0.55 + 0.45 * clamp((airspeed + 0.35 * wash) / 18, 0, 1.6);

      if (d[sKey] === 'burned' || d[mKey] !== 'ok') {
        const dT = (-coolFlow * (d[tKey] - tAmb)) / 16.0;
        d[tKey] = clamp(d[tKey] + dT * dtSub, tAmb, 220);
        if (d[sKey] === 'burned') d[scKey] = 0;
        continue;
      }

      const iMot = idx === 0 ? (prop.motorCurrentL || 0) : (prop.motorCurrentR || 0);
      const iRaw = idx === 0 ? (prop.rawCurrentL || 0) : (prop.rawCurrentR || 0);
      const load = iMot / escMaxA;
      const rawLoad = iRaw / escMaxA;
      if (P.failuresEnabled === false) {
        const safeDeltaT = (35 * load * load - coolFlow * (d[tKey] - tAmb)) / 16.0;
        d[tKey] = clamp(d[tKey] + safeDeltaT * dtSub, tAmb, 98);
        d[ovKey] = 0;
        d[sKey] = load > 1.0 ? 'burst' : 'ok';
        d[scKey] = 1.0;
        continue;
      }
      const thDuty = clamp(this._lastSurfaces?.throttle || 0, 0, 1);
      const switchingLoss = P.realismMode === 'pilot' ? 18 * thDuty * (1 - thDuty) * load : 0;
      const extraLoss = load > 1.20 ? 140 * Math.pow(load - 1.20, 1.6) : 0;
      const dT = (62 * load * load + extraLoss + switchingLoss - coolFlow * (d[tKey] - tAmb)) / 16.0;
      d[tKey] = clamp(d[tKey] + dT * dtSub, tAmb, 220);

      // Monitor extreme OCP MOSFET overload when unthrottled (>1.40x) or dead short (>1.85x)
      if (((d[scKey] >= 0.999 && rawLoad > 1.40) || rawLoad > 1.85) && iMot > 1.0) d[ovKey] += dtSub;
      else d[ovKey] = Math.max(0, d[ovKey] - 2.0 * dtSub);

      const prev = d[sKey];
      const temp = d[tKey];
      if (temp >= 135 || d[ovKey] >= 1.2) {
        d[sKey] = 'burned';
        d[scKey] = 0;
        d[mKey] = 'esc_burned';
        this._recordDamageEvent('esc_' + sideTag, `${label} aşırı akımdan yandı!`);
      } else if (temp >= 120 || (prev === 'thermal_cut' && temp > 92)) {
        d[sKey] = 'thermal_cut';
        d[scKey] = 0;
        if (prev !== 'thermal_cut') this._recordDamageEvent('esc_' + sideTag, `${label} termal koruma kesmesi!`);
      } else if (temp >= 105) {
        d[sKey] = 'throttling';
        d[scKey] = clamp(1 - (0.28 * (temp - 105)) / 15, 0.72, 1.0);
        if (prev !== 'throttling' && prev !== 'thermal_cut') {
          this._recordDamageEvent('esc_' + sideTag, `${label} aşırı ısınma — güç kısılıyor`);
        }
      } else if (load > 1.0) {
        d[sKey] = 'burst';
        d[scKey] = 1.0;
      } else {
        d[sKey] = 'ok';
        d[scKey] = 1.0;
      }
    }
  }

  _checkPropStrikes(nextUp, endAxes, airspeed, vNed, rpmL, rpmR, terrainRiseRate = 0) {
    const P = this._params;
    const hubs = getPropHubOffsets(P);
    const groundSpeed = Math.hypot(vNed[0], vNed[1], vNed[2]);
    for (let idx = 0; idx < hubs.length; idx++) {
      const hub = hubs[idx];
      const mKey = 'motor' + hub.key;
      if (this._damage[mKey] !== 'ok') continue;
      const rpm = hub.key === 'L' ? rpmL : rpmR;
      const bx = hub.posBody[0];
      const by = hub.posBody[1];
      const bz = hub.posBody[2];
      const rNedZ =
        endAxes.forward[2] * bx +
        endAxes.right[2] * by +
        endAxes.down[2] * bz;
      const radialDrop = hub.radius * Math.hypot(endAxes.right[2], endAxes.down[2]);
      let hubUp = nextUp;
      if (this._terrainCtx) {
        const hubNorth = this._posNed[0] + endAxes.forward[0] * bx + endAxes.right[0] * by + endAxes.down[0] * bz;
        const hubEast = this._posNed[1] + endAxes.forward[1] * bx + endAxes.right[1] * by + endAxes.down[1] * bz;
        hubUp = -this._posNed[2] - this._groundUpAt(hubNorth, hubEast);
      }
      const clearance = hubUp - (rNedZ + radialDrop);
      if (clearance > -0.005) continue;

      const isBelly = P.gearType === 'belly_handlaunch' || this._damage.gear === 'collapsed';
      const spinning = rpm > (isBelly ? 600 : 400);
      const hardContact = !isBelly && (groundSpeed > 3.5 || (vNed[2] + terrainRiseRate) > 1.5);
      if (!spinning && !hardContact) continue;

      this._damage[mKey] = 'prop_strike';
      if (hub.key === 'L') this._rotorRatioL = 0;
      else this._rotorRatioR = 0;
      if (hub.sideSign !== 0) {
        this._omegaBody[2] = clamp(this._omegaBody[2] + hub.sideSign * 0.45, -12, 12);
        this._omegaBody[0] = clamp(this._omegaBody[0] - hub.sideSign * 0.35, -12, 12);
      }
      const msg = hubs.length === 1
        ? 'Motor/pervane yere çarptı — motor devre dışı'
        : `${hub.key === 'L' ? 'Sol' : 'Sağ'} motor/pervane yere çarptı — motor devre dışı`;
      this._recordDamageEvent('motor_' + hub.key, msg);
    }
  }

  _refreshAirborneLoads(axes, initialFlow = false) {
    const p = this._params;
    const up = -this._posNed[2] - this._groundUpAt(this._posNed[0], this._posNed[1]);
    if (this._crashed || up <= p.gearHeightM) return;
    const wind = this._lastWind.windVector;
    const [u, v, w] = nedToBody(axes, [
      this._velNed[0] - wind[0],
      this._velNed[1] - wind[1],
      this._velNed[2] + wind[2],
    ]);
    const speed = Math.hypot(u, v, w);
    const alpha = airflowAlpha(u, v, w, false);
    const beta = speed > 0.5 ? Math.asin(clamp(v / speed, -1, 1)) : 0;

    if (this._flightTimeS === 0) {
      const clInit = computeAirfoilCL(alpha, p, this._aero.stallAlphaRad);
      this._aeroState.downwashRad = clamp((2 * clInit) / (Math.PI * p.aspectRatio), -0.35, 0.35);
    }

    const armedOk = this._fcState < FLIGHT_STATES.WAITING_TO_DISARM;
    const pEff = this._effectiveParams(-this._posNed[2]);
    const prop = evaluatePropulsion(
      pEff,
      armedOk ? this._rotorRatioL : 0,
      armedOk ? this._rotorRatioR : 0,
      u,
      this._effectiveMotorFactors(),
      this._omegaBody,
      alpha,
      this._propOpts((this._lastSurfaces.throttle || 0) <= 0.001)
    );
    const ctrlStub = {
      uRoll: this._lastSurfaces.uRoll,
      uElev: this._lastSurfaces.uElev ?? 0,
      uRud: this._lastSurfaces.uRud ?? 0,
      flapPos: this._input.flapPos || 0,
      leftTaileron: this._lastSurfaces.leftTaileron,
      rightTaileron: this._lastSurfaces.rightTaileron,
    };
    const aeroOut = evaluateAirframeAero(
      pEff,
      this._aero,
      axes,
      up,
      u,
      v,
      w,
      speed,
      alpha,
      beta,
      this._omegaBody,
      ctrlStub,
      prop,
      {
        stallSeverity: this._stallSeverity,
        wingDropDir: this._wingDropDir,
        stallTimeS: this._stallTimeS,
      },
      false,
      this._aeroState.downwashRad,
      this._wingHealth(),
      initialFlow ? null : this._aeroState.stripSep,
      initialFlow ? this._aeroState.stripSep : null
    );
    const mEff = p.totalMassKg ?? p.massKg;
    this._wingNormalN = aeroOut.wingNormalN;
    this._gForce = -aeroOut.fzBody / (mEff * p.gravity);
    this._lastSurfaces.motor1ThrustN = prop.left;
    this._lastSurfaces.motor2ThrustN = prop.right;
    this._lastProp = prop;
    this._lastAero = aeroOut;
    if (p.realismMode === 'pilot') this._updatePilotStall(aeroOut);
    this._accelNed = bodyToNed(axes, [
      aeroOut.fxBody / mEff,
      aeroOut.fyBody / mEff,
      aeroOut.fzBody / mEff,
    ]);
    this._accelNed[2] += p.gravity;
  }

  _updatePilotStall(aero) {
    const separation = aero.signedWingSeparation;
    this._stallTimeS = 0; // Used only by the standard model's transient roll moment.
    this._stalled = !this._weightOnWheels && Math.abs(separation) > STALLED_SEPARATION;
    this._stallSeverity = this._stalled ? Math.abs(separation) : 0;
    this._stallDir = this._stalled ? Math.sign(separation) : 0;
    this._wingDropDir = this._stallDir * Math.sign(aero.rightStallFrac - aero.leftStallFrac) || 0;
  }

  _updateStandardStall(onGround, alphaDeg, betaRad, rollDeg, chordSpeed, airspeed, dt) {
    const p = this._params;
    const absAlpha = Math.abs(alphaDeg);
    const wasStalled = this._stalled;
    this._stalled = !onGround && chordSpeed > 1 && (wasStalled
      ? absAlpha >= Math.max(4, p.stallAlphaDeg - 1.5)
      : absAlpha > p.stallAlphaDeg);
    this._stallTimeS = this._stalled ? this._stallTimeS + dt : 0;
    if (!this._stalled) {
      this._stallDir = 0;
      this._stallSeverity = 0;
      this._wingDropDir = 0;
      return;
    }
    this._stallDir = Math.sign(alphaDeg);
    this._stallSeverity = clamp((absAlpha - (p.stallAlphaDeg - 0.5)) / 8, 0.05, 1);
    const asymmetry = rollDeg * DEG2RAD + betaRad;
    if (!wasStalled) this._wingDropDir = Math.abs(asymmetry) > 0.002 ? Math.sign(asymmetry) : 0;
    if (!this._wingDropDir && airspeed < p.stallSpeed1gMs) this._wingDropDir = Math.sign(asymmetry) || 1;
  }

  getBlackbox() { return this._recorder.snapshot(); }

  getSeeds() { return { ...this._seeds }; }

  getWindConfig() {
    if (this._wind.preset && this._wind.preset !== 'custom' && Object.hasOwn(WIND_PRESETS, this._wind.preset)) {
      return {
        preset: this._wind.preset,
        gustEnabled: this._wind.gustEnabled,
        shear: this._wind.shear,
        thermal: this._wind.thermal,
      };
    }
    return {
      preset: 'custom',
      speedMs: this._wind.baseSpeedMs,
      dirDeg: this._wind.dirDeg,
      gustEnabled: this._wind.gustEnabled,
      shear: this._wind.shear,
      thermal: this._wind.thermal,
    };
  }

  getDebriefTime() { return this._recorder.event?.contactTime ?? null; }

  getDebrief() {
    const event = this._recorder.event;
    return event ? { ...event, samples: event.samples.map(row => ({ ...row })) } : null;
  }

  _fieldWind(windNed) {
    const [north, east, down] = this._posNed;
    const needAgl = this._wind.shear || this._wind.thermal ||
      (this._params.realismMode === 'pilot' && !this._terrainCtx?.ignoreDefaultBuildings);
    const agl = needAgl ? (-down - this._groundUpAt(north, east)) : 0;
    if (this._wind.shear) {
      // A smooth surface layer reduces horizontal flow below 30 m AGL.
      const fraction = 0.35 + 0.65 * smoothStep(0, 30, agl);
      windNed[0] *= fraction;
      windNed[1] *= fraction;
    }
    if (this._wind.thermal) {
      const core = Math.exp(-((north / 75) ** 2 + ((east - 45) / 55) ** 2));
      windNed[2] -= 3 * core * smoothStep(0, 15, agl);
    }
    if (this._params.realismMode === 'pilot' && !this._terrainCtx?.ignoreDefaultBuildings) {
      addBuildingWake(windNed, north, east, agl, this._flightTimeS);
    }
    return windNed;
  }

  setWind(opts = {}) {
    let cfg = opts;
    if (typeof cfg === 'string' && Object.hasOwn(WIND_PRESETS, cfg)) {
      cfg = { preset: cfg };
    } else if (!cfg || typeof cfg !== 'object') {
      return;
    }
    const { preset, gustEnabled } = cfg;
    if (typeof preset === 'string' && Object.hasOwn(WIND_PRESETS, preset)) {
      const p = WIND_PRESETS[preset];
      this._wind.preset = p.id;
      this._wind.baseSpeedMs = p.speedMs;
      this._wind.dirDeg = p.dirDeg;
      this._wind.gustMs = p.gustMs;
    }
    if (Number.isFinite(cfg.speedMs) || Number.isFinite(cfg.dirDeg)) {
      this._wind.preset = 'custom';
      if (Number.isFinite(cfg.speedMs)) this._wind.baseSpeedMs = clamp(cfg.speedMs, 0, 18);
      if (Number.isFinite(cfg.dirDeg)) this._wind.dirDeg = clamp(cfg.dirDeg, 0, 359);
      this._wind.gustMs = 0.25 * this._wind.baseSpeedMs;
    }
    if (cfg.shear !== undefined) this._wind.shear = Boolean(cfg.shear);
    if (cfg.thermal !== undefined) this._wind.thermal = Boolean(cfg.thermal);
    if (gustEnabled !== undefined) {
      this._wind.gustEnabled = Boolean(gustEnabled);
    }
    const windNow = this._fieldWind(this._atmosphere.evalInitial(this._wind, this._flightTimeS));
    this._lastWind = {
      windVector: [windNow[0], windNow[1], -windNow[2]],
      windSpeedMs: Math.hypot(windNow[0], windNow[1]),
      windDirDeg: normAngleDeg360(
        Math.hypot(windNow[0], windNow[1]) > 0.01
          ? Math.atan2(windNow[1], windNow[0]) * RAD2DEG
          : this._wind.dirDeg
      ),
    };
    const axes = quatToAxesNed(this._quat);
    this._refreshAirborneLoads(axes);
    this._recomputeDerivedTelemetry(axes);
  }

  disarm() {
    this.setInput({armedSwitch: false, throttle: 0, failsafe: false, lostComms: false});
    // A source handover must not deliver delayed frames from the previous transmitter.
    this._rcLink.reset(this._input);
    this._lastFcOut = null;
    const axes = quatToAxesNed(this._quat);
    this._stepFlightController(this._extractEulerDeg(axes), 0);
    this._lastSurfaces.throttle = 0;
    this._refreshAirborneLoads(axes);
    this._recomputeDerivedTelemetry(axes);
  }

  setInput(input = {}) {
    if (!input || typeof input !== 'object') return;
    const ch = this._input.ch;

    if (Number.isFinite(input.brake)) this._input.brake = clamp(input.brake, 0, 1);
    if (Number.isFinite(input.yawTrim)) this._input.yawTrim = clamp(input.yawTrim, -0.5, 0.5);
    if (Number.isFinite(input.flapPos)) {
      this._input.flapPos = clamp(input.flapPos, 0, 1);
    } else if (Array.isArray(input.ch) && Number.isFinite(input.ch[5]) && this._params.hasFlaps) {
      const ch5 = clamp(input.ch[5], -1024, 1024);
      this._input.flapPos = ch5 > 512 ? 1.0 : ch5 > -200 ? 0.5 : 0.0;
    }
    if (Array.isArray(input.motorFactors) && input.motorFactors.length === 2 && input.motorFactors.every(Number.isFinite)) {
      this._input.motorFactors = input.motorFactors.map(factor => clamp(factor, 0, 1));
    }
    if (Array.isArray(input.ch)) {
      for (let i = 0; i < 8; i++) {
        if (Number.isFinite(input.ch[i])) {
          ch[i] = clamp(input.ch[i], -1024, 1024);
        }
      }
    }
    if (Number.isFinite(input.roll)) ch[0] = clamp(input.roll, -1, 1) * 1024;
    if (Number.isFinite(input.pitch)) ch[1] = clamp(input.pitch, -1, 1) * 1024;
    if (Number.isFinite(input.throttle)) ch[2] = (clamp(input.throttle, 0, 1) * 2 - 1) * 1024;
    if (Number.isFinite(input.yaw)) ch[3] = clamp(input.yaw, -1, 1) * 1024;
    if (Number.isFinite(input.modePos)) ch[4] = modePosToCh4(clamp(Math.round(input.modePos), 0, 2));
    if (input.armedSwitch !== undefined) ch[6] = input.armedSwitch ? 1024 : -1024;
    if (input.failsafe !== undefined) this._input.failsafe = Boolean(input.failsafe);
    if (input.lostComms !== undefined) this._input.lostComms = Boolean(input.lostComms);
    if (input.pitchInverted !== undefined) this._input.pitchInverted = Boolean(input.pitchInverted);
    if (this._params.realismMode === 'pilot') {
      this._rcLink.enqueue(this._input);
    }
  }

  _extractEulerDeg(axes) {
    const { forward, right, down } = axes;
    const sinPitch = clamp(-forward[2], -1, 1);
    const pitchRad = Math.asin(sinPitch);
    let rollRad = 0;
    let yawRad = 0;

    if (Math.hypot(forward[0], forward[1]) > 1e-8) {
      rollRad = Math.atan2(right[2], down[2]);
      yawRad = Math.atan2(forward[1], forward[0]);
    } else {
      rollRad = 0;
      yawRad = Math.atan2(-right[0], right[1]);
    }
    return {
      rollDeg: rollRad * RAD2DEG,
      pitchDeg: pitchRad * RAD2DEG,
      yawDeg: normAngleDeg360(yawRad * RAD2DEG),
    };
  }

  _stepFlightController(euler, dtSub, activeInput = this._input, pilotRealism = false, onGround = false) {
    const ch = activeInput.ch;
    const armed = ch[6] > SWITCH_HIGH_NORM;
    const throttleHigh = ch[2] > LOW_THROTTLE_NORM;

    let demandedModePos = 1;
    if (ch[4] < SWITCH_LOW_NORM) demandedModePos = 0;
    else if (ch[4] > SWITCH_HIGH_NORM) demandedModePos = 2;

    let nextState;
    if (activeInput.failsafe || activeInput.lostComms) {
      nextState = FLIGHT_STATES.FAILSAFE;
    } else if (
      (this._lastFcState === FLIGHT_STATES.FAILSAFE ||
        this._fcState === FLIGHT_STATES.WAITING_TO_DISARM) &&
      armed
    ) {
      nextState = FLIGHT_STATES.WAITING_TO_DISARM;
    } else if (armed) {
      nextState = throttleHigh && this._lastFcState > 4 ? FLIGHT_STATES.WAITING_TO_DISARM : demandedModePos;
    } else {
      nextState = FLIGHT_STATES.DISARMED;
    }

    if (nextState !== this._lastFcState) {
      resetPidState(this._pids.roll);
      resetPidState(this._pids.pitch);
      resetPidState(this._pids.yaw);
      this._lastFcState = nextState;
    }
    this._fcState = nextState;

    const rawRoll = Math.abs(ch[0]) < TX_DEADBAND_NORM ? 0 : ch[0];
    const pitchInput = activeInput.pitchInverted ? -ch[1] : ch[1];
    const rawPitch = Math.abs(pitchInput) < TX_DEADBAND_NORM ? 0 : pitchInput;
    const rawYaw = Math.abs(ch[3]) < TX_DEADBAND_NORM ? 0 : ch[3];

    const stickRoll = rawRoll / 1024;
    const stickElevUp = -rawPitch / 1024;
    const stickYaw = rawYaw / 1024;
    const stickThrottle = clamp((ch[2] + 1024) / 2048, 0, 1);

    let uRoll = 0;
    let uElev = 0;
    let uRud = 0;
    let throttleOut = 0;

    // Pilot mode feeds noisy/filtered MPU6050 ±250 dps & Madgwick 6DOF angles instead of truth state
    const pCdeg = pilotRealism ? this._imuState.pCdeg : this._omegaBody[0] * RAD2DEG * 100;
    const qCdeg = pilotRealism ? this._imuState.qCdeg : this._omegaBody[1] * RAD2DEG * 100;
    const rCdeg = pilotRealism ? this._imuState.rCdeg : this._omegaBody[2] * RAD2DEG * 100;
    const fbRollDeg = pilotRealism ? this._imuState.rollDeg : euler.rollDeg;
    const fbPitchDeg = pilotRealism ? this._imuState.pitchDeg : euler.pitchDeg;
    const allowWindup = pilotRealism && !onGround;

    if (nextState === FLIGHT_STATES.DISARMED || nextState === FLIGHT_STATES.WAITING_TO_DISARM) {
      uRoll = stickRoll;
      uElev = stickElevUp;
      uRud = stickYaw;
      throttleOut = 0;
    } else if (nextState === FLIGHT_STATES.PASS_THROUGH) {
      uRoll = stickRoll;
      uElev = stickElevUp;
      uRud = stickYaw;
      throttleOut = stickThrottle;
    } else if (nextState === FLIGHT_STATES.RATE) {
      uRoll = stepPidf(this._pids.roll, stickRoll * MAX_RATE_RP_CDEG, pCdeg, 25, 50, 0, 18, dtSub, allowWindup);
      uElev = stepPidf(this._pids.pitch, stickElevUp * MAX_RATE_RP_CDEG, qCdeg, 25, 50, 0, 18, dtSub, allowWindup);
      uRud = stepPidf(this._pids.yaw, stickYaw * MAX_RATE_YAW_CDEG, rCdeg, 25, 0, 0, 10, dtSub, allowWindup);
      throttleOut = stickThrottle;
    } else if (nextState === FLIGHT_STATES.SELF_LEVELLED) {
      const rollErrCdeg = stickRoll * MAX_ANGLE_RP_CDEG - fbRollDeg * 100;
      const pitchErrCdeg = stickElevUp * MAX_ANGLE_RP_CDEG - fbPitchDeg * 100;
      const rollSet = clamp((rollErrCdeg / MAX_ANGLE_RP_CDEG) * MAX_RATE_RP_CDEG, -MAX_RATE_RP_CDEG, MAX_RATE_RP_CDEG);
      const pitchSet = clamp((pitchErrCdeg / MAX_ANGLE_RP_CDEG) * MAX_RATE_RP_CDEG, -MAX_RATE_RP_CDEG, MAX_RATE_RP_CDEG);
      uRoll = stepPidf(this._pids.roll, rollSet, pCdeg, 25, 50, 0, 18, dtSub, allowWindup);
      uElev = stepPidf(this._pids.pitch, pitchSet, qCdeg, 25, 50, 0, 18, dtSub, allowWindup);
      uRud = stepPidf(this._pids.yaw, stickYaw * MAX_RATE_YAW_CDEG, rCdeg, 25, 0, 0, 10, dtSub, allowWindup);
      throttleOut = stickThrottle;
    } else if (nextState === FLIGHT_STATES.FAILSAFE) {
      const rollSet = clamp((-fbRollDeg * 100 / MAX_ANGLE_RP_CDEG) * MAX_RATE_RP_CDEG, -MAX_RATE_RP_CDEG, MAX_RATE_RP_CDEG);
      const pitchSet = clamp((-fbPitchDeg * 100 / MAX_ANGLE_RP_CDEG) * MAX_RATE_RP_CDEG, -MAX_RATE_RP_CDEG, MAX_RATE_RP_CDEG);
      uRoll = stepPidf(this._pids.roll, rollSet, pCdeg, 25, 50, 0, 18, dtSub, allowWindup);
      uElev = stepPidf(this._pids.pitch, pitchSet, qCdeg, 25, 50, 0, 18, dtSub, allowWindup);
      uRud = stepPidf(this._pids.yaw, 0, rCdeg, 25, 0, 0, 10, dtSub, allowWindup);
      throttleOut = 0;
    }

    this._lastFc = {
      state: nextState,
      stateName: STATE_NAMES[nextState] || 'DISARMED',
      armed,
      modePos: demandedModePos,
      modeName: MODE_NAMES[demandedModePos],
      failsafe: activeInput.failsafe,
      lostComms: activeInput.lostComms,
      throttleHigh,
    };

    // PlainFlightController PlaneFullHouseVTail uses 100%/100% additive mix; PlaneFlyingWing uses 100%/100%
    const useFullFwMix = pilotRealism && Math.abs(this._params.vTailElevatorMix - 0.5) < 1e-4 && Math.abs(this._params.vTailRudderMix - 0.5) < 1e-4;
    const elevMix = useFullFwMix ? 1.0 : this._params.vTailElevatorMix;
    const rudMix = useFullFwMix ? 1.0 : this._params.vTailRudderMix;
    const tailType = this._params.tailType || 'v_tail';
    const yawTrim = tailType === 'v_tail' && nextState <= FLIGHT_STATES.SELF_LEVELLED ? activeInput.yawTrim || 0 : 0;
    uRud = clamp(uRud + yawTrim, -1, 1);
    const flapPos = this._params.hasFlaps ? clamp(activeInput.flapPos || 0, 0, 1) : 0;

    let leftAileron;
    let rightAileron;
    let leftTaileron;
    let rightTaileron;
    const downTravel = 1 - this._params.aileronDiffPct / 100;
    if (tailType === 'flying_wing') {
      const wingScale = pilotRealism ? 1.0 : 0.65;
      const differential = roll => roll < 0 ? roll * downTravel : roll;
      leftAileron = clamp(wingScale * (uElev + differential(-uRoll)), -1, 1) || 0;
      rightAileron = clamp(wingScale * (uElev + differential(uRoll)), -1, 1) || 0;
      leftTaileron = 0;
      rightTaileron = 0;
    } else if (tailType === 'v_tail') {
      leftAileron = clamp(-uRoll, -1, 1) || 0;
      rightAileron = clamp(uRoll, -1, 1) || 0;
      leftTaileron = clamp(elevMix * uElev + rudMix * uRud, -1, 1) || 0;
      rightTaileron = clamp(elevMix * uElev - rudMix * uRud, -1, 1) || 0;
    } else if (tailType === 'inverted_v_tail') {
      leftAileron = clamp(-uRoll, -1, 1) || 0;
      rightAileron = clamp(uRoll, -1, 1) || 0;
      leftTaileron = clamp(elevMix * uElev - rudMix * uRud, -1, 1) || 0;
      rightTaileron = clamp(elevMix * uElev + rudMix * uRud, -1, 1) || 0;
    } else {
      leftAileron = clamp(-uRoll, -1, 1) || 0;
      rightAileron = clamp(uRoll, -1, 1) || 0;
      leftTaileron = clamp(uElev, -1, 1) || 0;
      rightTaileron = clamp(uRud, -1, 1) || 0;
    }

    if (tailType !== 'flying_wing') {
      if (leftAileron < 0) leftAileron *= downTravel;
      if (rightAileron < 0) rightAileron *= downTravel;
    }
    return { uRoll, uElev, uRud, yawTrim, throttleOut, flapPos, leftAileron, rightAileron, leftTaileron, rightTaileron };
  }

  _evalAirborneDerivative(pos, vel, quat, omega, windNed, omegaGustBody, ctrl, ratioL, ratioR, inGearContact, stripSepTarget = null) {
    const P = this._params;
    const A = this._aero;
    const axes = quatToAxesNed(quat);
    const up = -pos[2] - this._groundUpAt(pos[0], pos[1]);
    const pEff = this._effectiveParams(-pos[2]);
    const [u, v, w] = nedToBody(axes, [
      vel[0] - windNed[0],
      vel[1] - windNed[1],
      vel[2] - windNed[2],
    ]);
    const airspeed = Math.hypot(u, v, w);
    const vEff = Math.max(airspeed, 0.25);
    const alphaRad = airflowAlpha(u, v, w, inGearContact);
    const betaRad = airspeed > 0.5 ? Math.asin(clamp(v / vEff, -1, 1)) : 0;

    const prop = evaluatePropulsion(
      pEff,
      ratioL,
      ratioR,
      u,
      this._effectiveMotorFactors(),
      omega,
      alphaRad,
      this._propOpts((ctrl.throttleOut || 0) <= 0.001)
    );
    const omegaEff = [
      omega[0] + omegaGustBody[0],
      omega[1] + omegaGustBody[1],
      omega[2] + omegaGustBody[2],
    ];
    const aeroOut = evaluateAirframeAero(
      pEff,
      A,
      axes,
      up,
      u,
      v,
      w,
      airspeed,
      alphaRad,
      betaRad,
      omegaEff,
      ctrl,
      prop,
      {
        stallSeverity: this._stallSeverity,
        wingDropDir: this._wingDropDir,
        stallTimeS: this._stallTimeS,
      },
      inGearContact,
      this._aeroState.downwashRad,
      this._wingHealth(),
      this._aeroState.stripSep,
      stripSepTarget
    );

    const mEff = P.totalMassKg ?? P.massKg;
    const accNed = bodyToNed(axes, [
      aeroOut.fxBody / mEff,
      aeroOut.fyBody / mEff,
      aeroOut.fzBody / mEff,
    ]);
    accNed[2] += P.gravity;

    const tauX = aeroOut.lAero + prop.gyroTorqueBody[0];
    const tauY = aeroOut.mAero + prop.gyroTorqueBody[1];
    const tauZ = aeroOut.nAero + prop.gyroTorqueBody[2];
    const [pDot, qDot, rDot] = angularAccel(tauX, tauY, tauZ, omega, P);

    return {
      posDot: vel,
      velDot: accNed,
      omega,
      omegaDot: [pDot, qDot, rDot],
      aeroOut,
      prop,
    };
  }

  step(dtSeconds) {
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return;
    if (this._crashed) return;

    const dt = Math.min(dtSeconds, 0.05);
    const P = this._params;
    const A = this._aero;
    const speed = this._cachedState.velocity.airspeedMs;
    const dampingRate = 0.25 * P.rho * speed * P.wingAreaM2 * Math.max(
      (0.45 * P.wingspanM ** 2) / P.ixx,
      (11.5 * A.elevDihedralFactor ** 2 * P.meanChordM ** 2) / P.iyy,
      (0.28 * A.rudDihedralFactor ** 2 * P.wingspanM ** 2) / P.izz
    );
    const substeps = Math.max(4, Math.ceil(dt * clamp(2 * dampingRate, 240, 4800)));
    const dtSub = dt / substeps;

    for (let s = 0; s < substeps; s++) {
      if (this._crashed) break;
      this._stepSub(dtSub);
    }

    const axes = quatToAxesNed(this._quat);
    this._recomputeDerivedTelemetry(axes);
    this._recorder.record(this._cachedState, P);
  }

  _stepSub(dtSub) {
    const P = this._params;
    const A = this._aero;
    const pilotRealism = P.realismMode === 'pilot';
    const startQuat = this._quat;
    const startPos = this._posNed;
    const startVel = this._velNed;
    const startOmega = this._omegaBody;
    const axes = quatToAxesNed(startQuat);
    const euler = this._extractEulerDeg(axes);
    const effGearH = this._damage.gear === 'collapsed' ? Math.min(P.gearHeightM, 0.08) : P.gearHeightM;
    const groundUpStart = this._groundUpAt(startPos[0], startPos[1]);
    const up = -startPos[2] - groundUpStart;
    const pEff = this._effectiveParams(-startPos[2]);
    const ambientC = pEff.airTempC;
    const gearScale = clamp(P.wingspanM / 1.4, 0.4, 3);
    const gearProbeHeight = P.gearHeightM + 0.60 * gearScale;
    const collapsed = this._damage.gear === 'collapsed';
    const gearStart = this._terrainCtx && up <= gearProbeHeight
      ? sampleGearTerrain(P, startPos, axes, this._terrainCtx, collapsed) : null;
    const inGearContact = gearStart ? gearStart.minClearance <= 1e-8 : up <= effGearH;
    if (up > P.gearHeightM + 0.25) this._landingArmed = true;

    const vRelApprox = [
      startVel[0] - this._lastWind.windVector[0],
      startVel[1] - this._lastWind.windVector[1],
      startVel[2] + this._lastWind.windVector[2],
    ];
    const speedEst = Math.hypot(vRelApprox[0], vRelApprox[1], vRelApprox[2]);
    const atmo = this._atmosphere.step(this._wind, this._flightTimeS, dtSub, speedEst, up, P.wingspanM);
    const windNed = this._fieldWind(atmo.windNed);
    const windSpeed = Math.hypot(windNed[0], windNed[1]);
    this._lastWind = {
      windVector: [windNed[0], windNed[1], -windNed[2]],
      windSpeedMs: windSpeed,
      windDirDeg: normAngleDeg360(windSpeed > 0.01 ? Math.atan2(windNed[1], windNed[0]) * RAD2DEG : this._wind.dirDeg),
    };

    const vRelNed = [
      startVel[0] - windNed[0],
      startVel[1] - windNed[1],
      startVel[2] - windNed[2],
    ];
    const [u, v, w] = nedToBody(axes, vRelNed);
    const airspeed = Math.hypot(u, v, w);
    const vEff = Math.max(airspeed, 0.25);

    let activeInput = this._input;
    let ctrl;
    if (pilotRealism) {
      activeInput = this._rcLink.step(dtSub);
      const fSpecPrev = nedToBody(axes, [this._accelNed[0], this._accelNed[1], this._accelNed[2] - P.gravity]);
      const prevRpm = Math.max(this._lastProp?.rpmL || 0, this._lastProp?.rpmR || 0);
      this._imuState = this._imu.step(dtSub, startOmega, fSpecPrev, P.gravity, prevRpm, euler.rollDeg, euler.pitchDeg);

      this._fcAccumS += dtSub;
      if (!this._lastFcOut && this._fcAccumS < 0.001 - 1e-9) {
        this._lastFcOut = this._stepFlightController(euler, dtSub, activeInput, true, inGearContact);
      }
      while (this._fcAccumS >= 0.001 - 1e-9) {
        this._fcAccumS -= 0.001;
        this._lastFcOut = this._stepFlightController(euler, 0.001, activeInput, true, inGearContact);
      }

      const qBar = 0.5 * pEff.rho * airspeed * airspeed;
      const serv = this._servos.step(dtSub, this._lastFcOut, qBar);
      const tailType = P.tailType || 'v_tail';
      let uRollAct;
      let uElevAct;
      let uRudAct;
      if (tailType === 'flying_wing') {
        uElevAct = clamp(0.5 * (serv.leftAileron + serv.rightAileron), -1, 1);
        uRollAct = clamp(0.5 * (serv.rightAileron - serv.leftAileron), -1, 1);
        uRudAct = 0;
      } else {
        uRollAct = serv.rightAileron > 0 && serv.rightAileron >= serv.leftAileron
          ? serv.rightAileron
          : serv.leftAileron > 0
            ? -serv.leftAileron
            : 0.5 * (serv.rightAileron - serv.leftAileron);
        if (tailType === 'v_tail' || tailType === 'inverted_v_tail') {
          uElevAct = clamp(0.5 * (serv.leftTaileron + serv.rightTaileron), -1, 1);
          const sign = tailType === 'inverted_v_tail' ? -0.5 : 0.5;
          uRudAct = clamp(sign * (serv.leftTaileron - serv.rightTaileron), -1, 1);
        } else {
          uElevAct = serv.leftTaileron;
          uRudAct = serv.rightTaileron;
        }
      }
      ctrl = {
        ...this._lastFcOut,
        uRoll: uRollAct,
        uElev: uElevAct,
        uRud: uRudAct,
        leftAileron: serv.leftAileron,
        rightAileron: serv.rightAileron,
        leftTaileron: serv.leftTaileron,
        rightTaileron: serv.rightTaileron,
        flapPos: serv.flapPos,
      };
    } else {
      ctrl = this._stepFlightController(euler, dtSub, this._input, false, inGearContact);
    }

    const alphaRad = airflowAlpha(u, v, w, inGearContact);
    const alphaDeg = alphaRad * RAD2DEG;
    const betaRad = airspeed > 0.5 ? Math.asin(clamp(v / vEff, -1, 1)) : 0;

    if (!pilotRealism) this._updateStandardStall(inGearContact, alphaDeg, betaRad, euler.rollDeg, Math.hypot(u, w), airspeed, dtSub);

    const batt = this._batteryStatus();
    if (P.failuresEnabled !== false) {
      if (batt.depleted || (pilotRealism && this._battState?.lvcThrottleScale === 0 && batt.soc < 0.08)) {
        if (this._damage.battery !== 'depleted') {
          this._damage.battery = batt.depleted ? 'depleted' : 'low';
          if (batt.depleted) {
            this._recordDamageEvent('battery', 'Batarya tükendi (%0) — motorlar kesildi, acil süzülüşe geçin!');
          }
        }
      } else if (batt.soc <= 0.05 || (pilotRealism && this._battState && this._battState.lvcThrottleScale < 0.99)) {
        if (this._damage.battery !== 'low' && this._damage.battery !== 'depleted') {
          this._damage.battery = 'low';
          this._recordDamageEvent('battery', 'Kritik batarya (LVC) — motor gücü kısılıyor, hemen inin!');
        }
      } else if (batt.soc <= 0.15) {
        if (this._damage.battery === 'ok') this._damage.battery = 'warn';
      }
    }

    const factors = this._effectiveMotorFactors();
    let activeL;
    let activeR;
    if (pilotRealism && P.propulsionMode === 'hardware') {
      const armedOk = this._fcState < FLIGHT_STATES.WAITING_TO_DISARM && !batt.depleted;
      const thBase = armedOk ? clamp((ctrl.throttleOut || 0) * batt.lvcScale, 0, 1) : 0;
      const thL = factors[0] > 0 ? thBase * factors[0] : 0;
      const thR = P.motorCount === 2 && factors[1] > 0 ? thBase * factors[1] : 0;
      const activeCount = Math.max(1, (thL > 0.001 ? 1 : 0) + (thR > 0.001 ? 1 : 0));
      const cells = clamp(Number(P.batteryCellsS) || 6, 2, 14);
      const vocThev = this._battState
        ? Math.max(2.7 * cells, cells * this._battState.vocCellV - this._battState.vpV)
        : cells * 4.18;
      const optsCommon = {
        vocPackV: vocThev,
        rBattOhm: this._battState?.r0Ohm,
      };
      this._lastDynRotors = stepDynamicRotors(
        this._rotorDyn,
        thL,
        thR,
        pEff,
        Math.max(0, u),
        pEff.rho,
        activeCount,
        dtSub,
        {
          ...optsCommon,
          escThermalScale: this._damage.escScaleL,
          rmScale: this._motorTherm.rmScaleL,
          motorOk: this._damage.motorL === 'ok',
        },
        {
          ...optsCommon,
          escThermalScale: this._damage.escScaleR,
          rmScale: this._motorTherm.rmScaleR,
          motorOk: this._damage.motorR === 'ok',
        }
      );
      const refRpm = Math.max(1, P.propMaxRpm || 9500);
      this._rotorRatioL = clamp((this._lastDynRotors.ptL?.rpm || 0) / refRpm, 0, 1.5);
      this._rotorRatioR = P.motorCount === 2 ? clamp((this._lastDynRotors.ptR?.rpm || 0) / refRpm, 0, 1.5) : 0;
      activeL = this._rotorRatioL;
      activeR = this._rotorRatioR;
    } else {
      // Independent left/right spool dynamics (12 ms spin-up, 120 ms coast-down)
      const demandedBase = batt.depleted ? 0 : ctrl.throttleOut ** 0.75;
      const dL = factors[0] > 0 ? demandedBase : 0;
      const dR = P.motorCount === 2 && factors[1] > 0 ? demandedBase : 0;
      const advanceRatio = (cur, target) => {
        const tau = target > cur ? 0.012 : 0.12;
        return cur + (target - cur) * -Math.expm1(-dtSub / tau);
      };
      this._rotorRatioL = advanceRatio(this._rotorRatioL, dL);
      this._rotorRatioR = P.motorCount === 2 ? advanceRatio(this._rotorRatioR, dR) : 0;
      activeL = this._fcState < FLIGHT_STATES.WAITING_TO_DISARM ? this._rotorRatioL : 0;
      activeR = P.motorCount === 2 && this._fcState < FLIGHT_STATES.WAITING_TO_DISARM ? this._rotorRatioR : 0;
    }

    const vUpBefore = -startVel[2];
    const onRunway = this._onPavedSurface(startPos[0], startPos[1]);

    const mEff = P.totalMassKg ?? P.massKg;
    // Determine active strut contact up-front and reuse kProbe / probeGear across both branches.
    let kProbe = null;
    let fExtProbeNed = null;
    let probeGear = { fGearNed: [0, 0, 0], tauGearBody: [0, 0, 0], totalNormalUp: 0, anyContact: false };
    if (up <= gearProbeHeight) {
      kProbe = this._evalAirborneDerivative(
        startPos, startVel, startQuat, startOmega,
        windNed, atmo.omegaGustBody, ctrl, activeL, activeR, inGearContact, this._aeroState.stripSepTarget
      );
      fExtProbeNed = [kProbe.velDot[0] * mEff, kProbe.velDot[1] * mEff, kProbe.velDot[2] * mEff];
      probeGear = evaluateLandingGear({
        params: P,
        posNed: startPos,
        velNed: startVel,
        omegaBody: startOmega,
        axes,
        euler,
        fExtNed: fExtProbeNed,
        ctrl,
        brakeInput: pilotRealism ? activeInput.brake : this._input.brake,
        armed: this._lastFc.armed,
        fcState: this._fcState,
        waitingState: FLIGHT_STATES.WAITING_TO_DISARM,
        onRunway,
        landingEvent: this._landingEvent,
        flightTimeS: this._flightTimeS,
        airspeed,
        gearCollapsed: this._damage.gear === 'collapsed',
        pilotRealism,
        groundDown: -groundUpStart,
        terrainContact: gearStart,
        dtSub,
      });
    }
    const purelyAirborne = !probeGear.anyContact;
    this._weightOnWheels = probeGear.anyContact;
    if (purelyAirborne || !this._landingArmed) {
      this._strutDeltaV = 0;
      this._entrySinkMs = null;
    } else {
      this._entrySinkMs ??= Math.max(0, startVel[2]);
    }

    let finalProp;
    let finalAero;
    let fTotalNed;
    let gearNormalUp = probeGear.totalNormalUp;

    if (purelyAirborne) {
      // 4th-Order Lie-Group Runge-Kutta (RK4 + exact SO(3) quaternion exponential map)
      const k1 = kProbe || this._evalAirborneDerivative(
        startPos, startVel, startQuat, startOmega,
        windNed, atmo.omegaGustBody, ctrl, activeL, activeR, inGearContact, this._aeroState.stripSepTarget
      );

      const hdt = 0.5 * dtSub;
      const p2 = [startPos[0] + hdt * k1.posDot[0], startPos[1] + hdt * k1.posDot[1], startPos[2] + hdt * k1.posDot[2]];
      const v2 = [startVel[0] + hdt * k1.velDot[0], startVel[1] + hdt * k1.velDot[1], startVel[2] + hdt * k1.velDot[2]];
      const w2 = [
        clamp(startOmega[0] + hdt * k1.omegaDot[0], -12, 12),
        clamp(startOmega[1] + hdt * k1.omegaDot[1], -12, 12),
        clamp(startOmega[2] + hdt * k1.omegaDot[2], -12, 12),
      ];
      const q2 = advanceQuat(startQuat, k1.omega, hdt);
      const k2 = this._evalAirborneDerivative(p2, v2, q2, w2, windNed, atmo.omegaGustBody, ctrl, activeL, activeR, inGearContact);

      const p3 = [startPos[0] + hdt * k2.posDot[0], startPos[1] + hdt * k2.posDot[1], startPos[2] + hdt * k2.posDot[2]];
      const v3 = [startVel[0] + hdt * k2.velDot[0], startVel[1] + hdt * k2.velDot[1], startVel[2] + hdt * k2.velDot[2]];
      const w3 = [
        clamp(startOmega[0] + hdt * k2.omegaDot[0], -12, 12),
        clamp(startOmega[1] + hdt * k2.omegaDot[1], -12, 12),
        clamp(startOmega[2] + hdt * k2.omegaDot[2], -12, 12),
      ];
      const q3 = advanceQuat(startQuat, k2.omega, hdt);
      const k3 = this._evalAirborneDerivative(p3, v3, q3, w3, windNed, atmo.omegaGustBody, ctrl, activeL, activeR, inGearContact);

      const p4 = [startPos[0] + dtSub * k3.posDot[0], startPos[1] + dtSub * k3.posDot[1], startPos[2] + dtSub * k3.posDot[2]];
      const v4 = [startVel[0] + dtSub * k3.velDot[0], startVel[1] + dtSub * k3.velDot[1], startVel[2] + dtSub * k3.velDot[2]];
      const w4 = [
        clamp(startOmega[0] + dtSub * k3.omegaDot[0], -12, 12),
        clamp(startOmega[1] + dtSub * k3.omegaDot[1], -12, 12),
        clamp(startOmega[2] + dtSub * k3.omegaDot[2], -12, 12),
      ];
      const q4 = advanceQuat(startQuat, k3.omega, dtSub);
      const k4 = this._evalAirborneDerivative(p4, v4, q4, w4, windNed, atmo.omegaGustBody, ctrl, activeL, activeR, inGearContact);

      const wAvg = [
        (k1.omega[0] + 2 * k2.omega[0] + 2 * k3.omega[0] + k4.omega[0]) / 6,
        (k1.omega[1] + 2 * k2.omega[1] + 2 * k3.omega[1] + k4.omega[1]) / 6,
        (k1.omega[2] + 2 * k2.omega[2] + 2 * k3.omega[2] + k4.omega[2]) / 6,
      ];
      this._quat = advanceQuat(startQuat, wAvg, dtSub);
      this._omegaBody = [
        clamp(startOmega[0] + (dtSub / 6) * (k1.omegaDot[0] + 2 * k2.omegaDot[0] + 2 * k3.omegaDot[0] + k4.omegaDot[0]), -12, 12),
        clamp(startOmega[1] + (dtSub / 6) * (k1.omegaDot[1] + 2 * k2.omegaDot[1] + 2 * k3.omegaDot[1] + k4.omegaDot[1]), -12, 12),
        clamp(startOmega[2] + (dtSub / 6) * (k1.omegaDot[2] + 2 * k2.omegaDot[2] + 2 * k3.omegaDot[2] + k4.omegaDot[2]), -12, 12),
      ];
      this._velNed = [
        startVel[0] + (dtSub / 6) * (k1.velDot[0] + 2 * k2.velDot[0] + 2 * k3.velDot[0] + k4.velDot[0]),
        startVel[1] + (dtSub / 6) * (k1.velDot[1] + 2 * k2.velDot[1] + 2 * k3.velDot[1] + k4.velDot[1]),
        startVel[2] + (dtSub / 6) * (k1.velDot[2] + 2 * k2.velDot[2] + 2 * k3.velDot[2] + k4.velDot[2]),
      ];
      this._posNed = [
        startPos[0] + (dtSub / 6) * (k1.posDot[0] + 2 * k2.posDot[0] + 2 * k3.posDot[0] + k4.posDot[0]),
        startPos[1] + (dtSub / 6) * (k1.posDot[1] + 2 * k2.posDot[1] + 2 * k3.posDot[1] + k4.posDot[1]),
        startPos[2] + (dtSub / 6) * (k1.posDot[2] + 2 * k2.posDot[2] + 2 * k3.posDot[2] + k4.posDot[2]),
      ];

      this._accelNed = [
        (k1.velDot[0] + 2 * k2.velDot[0] + 2 * k3.velDot[0] + k4.velDot[0]) / 6,
        (k1.velDot[1] + 2 * k2.velDot[1] + 2 * k3.velDot[1] + k4.velDot[1]) / 6,
        (k1.velDot[2] + 2 * k2.velDot[2] + 2 * k3.velDot[2] + k4.velDot[2]) / 6,
      ];
      finalProp = k1.prop;
      finalAero = k1.aeroOut;
      this._wingNormalN = finalAero.wingNormalN;
      fTotalNed = [this._accelNed[0] * mEff, this._accelNed[1] * mEff, this._accelNed[2] * mEff];
    } else {
      // Near-ground / runway regime: sub-stepped semi-implicit Euler + 3-wheel tricycle gear
      const prop = kProbe.prop;
      const aeroOut = kProbe.aeroOut;
      const gear = probeGear;
      this._wingNormalN = aeroOut.wingNormalN;
      finalProp = prop;
      finalAero = aeroOut;

      fTotalNed = [
        fExtProbeNed[0] + gear.fGearNed[0],
        fExtProbeNed[1] + gear.fGearNed[1],
        fExtProbeNed[2] + gear.fGearNed[2],
      ];
      gearNormalUp = gear.totalNormalUp;

      const tauX = aeroOut.lAero + prop.gyroTorqueBody[0] + gear.tauGearBody[0];
      const tauY = aeroOut.mAero + prop.gyroTorqueBody[1] + gear.tauGearBody[1];
      let tauZ = aeroOut.nAero + prop.gyroTorqueBody[2] + gear.tauGearBody[2];
      if (gear.anyContact && Math.hypot(startVel[0], startVel[1]) < 1.0 && gearNormalUp > 0.2 * mEff * P.gravity) {
        const tireYawGrip = 0.45 * gearNormalUp * 0.25;
        tauZ -= clamp(aeroOut.nAero, -tireYawGrip, tireYawGrip);
      }

      const [p, q, r] = startOmega;
      const [pDot, qDot, rDot] = angularAccel(tauX, tauY, tauZ, startOmega, P);
      this._omegaBody = [
        clamp(p + pDot * dtSub, -12, 12),
        clamp(q + qDot * dtSub, -12, 12),
        clamp(r + rDot * dtSub, -12, 12),
      ];
      this._quat = advanceQuat(startQuat, this._omegaBody, dtSub);

      const accNed = [fTotalNed[0] / mEff, fTotalNed[1] / mEff, fTotalNed[2] / mEff];
      this._accelNed = accNed;
      this._velNed = [
        startVel[0] + accNed[0] * dtSub,
        startVel[1] + accNed[1] * dtSub,
        startVel[2] + accNed[2] * dtSub,
      ];
      if (gear.anyContact && !this._lastFc.armed && gearNormalUp > 0.2 * mEff * P.gravity) {
        if (Math.hypot(this._velNed[0], this._velNed[1]) < 0.015) {
          this._velNed[0] = 0;
          this._velNed[1] = 0;
        }
      }
      this._posNed = [
        startPos[0] + this._velNed[0] * dtSub,
        startPos[1] + this._velNed[1] * dtSub,
        startPos[2] + this._velNed[2] * dtSub,
      ];
    }

    // Update lagged wing-to-tail downwash state
    const tauWash = Math.max(0.015, A.tailArmM / Math.max(airspeed, 4.0));
    this._aeroState.downwashRad += (finalAero.downwashTargetRad - this._aeroState.downwashRad) *
      -Math.expm1(-dtSub / tauWash);

    // Advance the same section separation used for lift, drag and stall indications once per substep.
    if (pilotRealism) {
      const { stripSep, stripSepTarget } = this._aeroState;
      const tauSep = inGearContact || airspeed < 1.0
        ? 0.04
        : clamp((4.5 * P.meanChordM) / Math.max(airspeed, 4.0), 0.03, 0.35);
      const response = -Math.expm1(-dtSub / tauSep);
      for (let i = 0; i < stripSep.length; i++) {
        stripSep[i] += (stripSepTarget[i] - stripSep[i]) * response;
      }
    }

    const fSpecificNed = [fTotalNed[0], fTotalNed[1], fTotalNed[2] - mEff * P.gravity];
    const fSpecificBody = nedToBody(axes, fSpecificNed);
    this._gForce = -fSpecificBody[2] / (mEff * P.gravity);

    // Mid-air structural G-overload wing failure using pure aerodynamic load factor
    const aeroG = -finalAero.fzBody / (mEff * P.gravity);
    if (P.failuresEnabled !== false && !inGearContact && up > effGearH + 2.0 && airspeed > P.stallSpeed1gMs * 1.5) {
      const gLim = wingStructGLimit(P.surfaceFinish);
      const gMax = aeroG >= 0 ? gLim : gLim * 0.58;
      const overRatio = (Math.abs(aeroG) - gMax) / gMax;
      if (overRatio > 0) {
        this._damage.gOverloadTimeS += dtSub * Math.min(3.0, overRatio + 10.0 * overRatio * overRatio);
        if (this._damage.gOverloadTimeS >= 0.10 && (this._damage.wingL !== 'broken' || this._damage.wingR !== 'broken')) {
          const breakSide = this._damage.wingL !== 'broken' && (this._omegaBody[0] >= 0 || this._damage.wingR === 'broken')
            ? 'left'
            : 'right';
          if (breakSide === 'left') {
            this._damage.wingL = 'broken';
            this._damage.wingLHealth = 0.20;
          } else {
            this._damage.wingR = 'broken';
            this._damage.wingRHealth = 0.20;
          }
          this._damage.gOverloadTimeS = 0;
          this._recordDamageEvent(
            breakSide === 'left' ? 'wing_L' : 'wing_R',
            `Aşırı G yükü (${Math.abs(aeroG).toFixed(1)}g): ${breakSide === 'left' ? 'Sol' : 'Sağ'} kanat havada kırıldı!`
          );
        }
      } else {
        this._damage.gOverloadTimeS = Math.max(0, this._damage.gOverloadTimeS - 0.6 * dtSub);
      }
    } else {
      this._damage.gOverloadTimeS = Math.max(0, this._damage.gOverloadTimeS - 2.0 * dtSub);
    }

    this._stepEscThermal(dtSub, finalProp, airspeed, ambientC);

    let battStep = null;
    if (pilotRealism) {
      const tAmb = clamp(ambientC, -20, 55);
      battStep = this._battery.step(
        dtSub,
        finalProp.currentA,
        ctrl.throttleOut,
        P.batteryCellsS,
        P.batteryCapacityMah,
        batt.soc,
        tAmb,
        !this._crashed,
        P.failuresEnabled !== false
      );
      this._battState = battStep;
      if (P.propulsionMode === 'hardware') {
        const kv = clamp(Number(P.motorKv) || 525, 100, 5000);
        const rm25 = clamp(Number(P.motorRmOhm) || 0.050, 0.005, 0.5);
        const i0 = motorNoLoadCurrentA(P, kv);
        stepMotorThermal(
          this._motorTherm,
          finalProp.motorCurrentL || 0,
          finalProp.motorCurrentR || 0,
          rm25,
          i0,
          battStep.packVoltageV,
          airspeed,
          tAmb,
          P.motorCount,
          dtSub
        );
        if (P.failuresEnabled === false) {
          this._motorTherm.tempL = Math.min(135, this._motorTherm.tempL);
          this._motorTherm.tempR = Math.min(135, this._motorTherm.tempR);
          this._motorTherm.burnedL = false;
          this._motorTherm.burnedR = false;
          this._motorTherm.rmScaleL = clamp(1 + 0.00393 * (this._motorTherm.tempL - 25), 0.78, 1.80);
          this._motorTherm.rmScaleR = clamp(1 + 0.00393 * (this._motorTherm.tempR - 25), 0.78, 1.80);
        }
        if (P.failuresEnabled !== false && this._motorTherm.burnedL && this._damage.motorL === 'ok') {
          this._damage.motorL = 'motor_burned';
          this._recordDamageEvent('motor_L', P.motorCount === 2 ? 'Sol motor sargısı aşırı ısındı ve yandı!' : 'Motor sargısı aşırı ısındı ve yandı!');
        }
        if (P.failuresEnabled !== false && P.motorCount === 2 && this._motorTherm.burnedR && this._damage.motorR === 'ok') {
          this._damage.motorR = 'motor_burned';
          this._recordDamageEvent('motor_R', 'Sağ motor sargısı aşırı ısındı ve yandı!');
        }
      }
    }

    const effNow = this._effectiveMotorFactors();
    const cutL = effNow[0] <= 0 && (this._damage.escStateL === 'thermal_cut' || this._damage.escStateL === 'burned' || this._damage.motorL === 'motor_burned');
    const cutR = effNow[1] <= 0 && (this._damage.escStateR === 'thermal_cut' || this._damage.escStateR === 'burned' || this._damage.motorR === 'motor_burned');
    let reportedProp = finalProp;
    if (cutL || cutR) {
      const nextL = cutL ? 0 : finalProp.left;
      const nextR = cutR ? 0 : finalProp.right;
      const curL = cutL ? 0 : (finalProp.motorCurrentL || 0);
      const curR = cutR ? 0 : (finalProp.motorCurrentR || 0);
      const prevMotSum = (finalProp.motorCurrentL || 0) + (finalProp.motorCurrentR || 0);
      const packCur = (cutL && (P.motorCount === 1 || cutR)) || prevMotSum <= 1e-6
        ? 0
        : (finalProp.currentA || 0) * ((curL + curR) / prevMotSum);
      reportedProp = {
        ...finalProp,
        left: nextL,
        right: nextR,
        totalThrust: nextL + nextR,
        motorCurrentL: curL,
        motorCurrentR: curR,
        escCurrentMaxA: Math.max(curL, curR),
        currentA: packCur,
        powerW: (finalProp.packVoltageV || 0) * packCur,
        rpmL: cutL ? 0 : (finalProp.rpmL || 0),
        rpmR: cutR ? 0 : (finalProp.rpmR || 0),
      };
    }
    if (battStep) {
      const adjCurrentA = (cutL || cutR)
        ? Math.max(0, battStep.totalCurrentA - (finalProp.currentA || 0) + (reportedProp.currentA || 0))
        : battStep.totalCurrentA;
      reportedProp = {
        ...reportedProp,
        packVoltageV: battStep.packVoltageV,
        currentA: adjCurrentA,
        powerW: battStep.packVoltageV * adjCurrentA,
      };
    }
    const rL = P.propulsionMode === 'hardware'
      ? Math.round(reportedProp.rpmL || 0)
      : Math.round(P.propMaxRpm * (effNow[0] > 0 ? activeL : 0));
    const rR = P.motorCount === 2
      ? (P.propulsionMode === 'hardware'
          ? Math.round(reportedProp.rpmR || 0)
          : Math.round(P.propMaxRpm * (effNow[1] > 0 ? activeR : 0)))
      : 0;
    const activeRpm = P.motorCount === 1
      ? rL
      : (rL > 0 && rR > 0 ? Math.round(0.5 * (rL + rR)) : Math.max(rL, rR));
    this._batteryUsedMah += battStep ? battStep.mahDelta : (finalProp.currentA * dtSub * 1000) / 3600;
    this._lastProp = reportedProp;
    this._lastAero = finalAero;
    if (pilotRealism) this._updatePilotStall(finalAero);
    this._lastSurfaces = {
      leftAileron: ctrl.leftAileron,
      uRoll: ctrl.uRoll,
      rightAileron: ctrl.rightAileron,
      leftTaileron: ctrl.leftTaileron,
      rightTaileron: ctrl.rightTaileron,
      uElev: ctrl.uElev,
      uRud: ctrl.uRud,
      yawTrim: ctrl.yawTrim,
      flapPos: ctrl.flapPos,
      throttle: ctrl.throttleOut,
      motor1ThrustN: reportedProp.left,
      motor2ThrustN: reportedProp.right,
      propRpm: activeRpm,
    };

    const groundUpEnd = this._groundUpAt(this._posNed[0], this._posNed[1]);
    const nextUp = -this._posNed[2] - groundUpEnd;
    const terrainRiseRate = this._terrainCtx ? (groundUpEnd - groundUpStart) / dtSub : 0;
    const halfSpan = P.wingspanM / 2;
    const endAxes = quatToAxesNed(this._quat);
    const gearEnd = this._terrainCtx && (gearStart || nextUp <= gearProbeHeight)
      ? sampleGearTerrain(P, this._posNed, endAxes, this._terrainCtx, collapsed) : null;
    const contact = gearEnd ? terrainGearHit(
      gearStart ?? sampleGearTerrain(P, startPos, axes, this._terrainCtx, collapsed), gearEnd, dtSub
    ) : null;
    const gearHit = contact ? contact.fraction : contactFraction(up - effGearH, nextUp - effGearH);
    if (P.failuresEnabled !== false) {
      this._checkPropStrikes(nextUp, endAxes, airspeed, this._velNed, rL, rR, terrainRiseRate);
    }
    const spanL = halfSpan * (this._damage.wingL === 'broken' ? 0.42 : 1.0);
    const spanR = halfSpan * (this._damage.wingR === 'broken' ? 0.42 : 1.0);
    const tipUp = (pos, h, ax, offset) => {
      const r = bodyToNed(ax, offset);
      if (!this._terrainCtx) return h - r[2];
      return -pos[2] - r[2] - this._groundUpAt(pos[0] + r[0], pos[1] + r[1]);
    };
    const leftTip = wingOffset(P, -1, spanL);
    const rightTip = wingOffset(P, 1, spanR);
    const wingLBefore = tipUp(startPos, up, axes, leftTip);
    const wingLAfter = tipUp(this._posNed, nextUp, endAxes, leftTip);
    const wingRBefore = tipUp(startPos, up, axes, rightTip);
    const wingRAfter = tipUp(this._posNed, nextUp, endAxes, rightTip);
    const wingHitL = contactFraction(wingLBefore, wingLAfter);
    const wingHitR = contactFraction(wingRBefore, wingRAfter);
    const hitRight = wingHitR <= wingHitL;
    const wingHit = hitRight ? wingHitR : wingHitL;
    const wingBefore = hitRight ? wingRBefore : wingLBefore;
    const wingAfter = hitRight ? wingRAfter : wingLAfter;
    const hitSpan = hitRight ? spanR : spanL;
    const bodyClearance = fuselageClearance(nextUp, endAxes, P, this._damage.gear === 'collapsed');
    const bodyHit = this._landingArmed
      ? contactFraction(fuselageClearance(up, axes, P, this._damage.gear === 'collapsed'), bodyClearance)
      : Infinity;
    const newContact = !this._wasOnGround;
    const badAttitude = euler.pitchDeg < -18 || euler.pitchDeg > 55 || Math.abs(euler.rollDeg) > 45;
    const verticalSpeedAt = t => Math.max(0, -vUpBefore + t * (this._velNed[2] + vUpBefore) + terrainRiseRate);
    // Grade the incident descent at the gear reference plane before suspension braking.
    const strutStep = this._landingArmed ? gearNormalUp * dtSub / mEff : 0;
    const gearSinkAt = t => {
      if (contact) return contact.sinkMs;
      const sink = verticalSpeedAt(t);
      return Math.max(sink, Math.min(this._entrySinkMs ?? sink, sink + this._strutDeltaV + t * strutStep));
    };
    const vGroundHoriz = Math.hypot(this._velNed[0], this._velNed[1]);
    const endEuler = this._extractEulerDeg(endAxes);
    const absRoll = Math.max(Math.abs(euler.rollDeg), Math.abs(endEuler.rollDeg));
    // Clearance change includes signed slope, pitch and roll at the actual
    // contacting panel. A descending flight path parallel to a grade has zero closure.
    const vTipDown = !Number.isFinite(wingHit) ? 0 : this._terrainCtx
      ? Math.max(0, (wingBefore - wingAfter) / dtSub)
      : verticalSpeedAt(wingHit) + Math.abs(this._omegaBody[0]) * hitSpan * Math.abs(Math.cos(absRoll * DEG2RAD));
    const vTipTotal = Math.hypot(vGroundHoriz, vTipDown);
    const gearCrash = Number.isFinite(gearHit) && (
      (badAttitude && (newContact || vGroundHoriz > 5)) ||
      gearSinkAt(gearHit) > (newContact ? 4.2 : 4.5)
    );
    const wingFatal = Number.isFinite(wingHit) && (
      (absRoll >= 75 && vTipTotal >= 8) ||
      (absRoll >= 58 && (vGroundHoriz >= 14 || vTipDown >= 3.5)) ||
      (absRoll >= 42 && (vGroundHoriz >= 22 || vTipDown >= 4.5)) ||
      vTipDown >= 5.5
    );
    const bodyFatal = Number.isFinite(bodyHit) && (
      euler.pitchDeg < -14 ||
      euler.pitchDeg > 28 ||
      endEuler.pitchDeg < -14 ||
      endEuler.pitchDeg > 28 ||
      absRoll >= 35 ||
      endAxes.down[2] < 0.3 ||
      verticalSpeedAt(bodyHit) > 3.5
    );
    const building = this._terrainCtx?.checkBuildingCollision
      ? this._checkTerrainBuilding(startPos, this._posNed, axes, endAxes, P)
      : buildingContact(startPos, this._posNed, axes, endAxes, P);

    if (Number.isFinite(wingHit) && !wingFatal && (wingBefore > 0 || (this._terrainCtx && wingAfter < 0)) && wingAfter <= 0 && (!building || wingHit <= building.fraction)) {
      const hitSign = hitRight ? 1 : -1;
      const wKey = hitRight ? 'wingR' : 'wingL';
      const hKey = hitRight ? 'wingRHealth' : 'wingLHealth';
      const sideLabel = hitRight ? 'Sağ' : 'Sol';
      const hardBreak = vTipDown >= 2.2 || (vGroundHoriz >= 13.0 && absRoll >= 34) || vGroundHoriz >= 18.0;
      if (P.failuresEnabled !== false) {
        if (hardBreak) {
          if (this._damage[wKey] !== 'broken') {
            this._damage[wKey] = 'broken';
            this._damage[hKey] = 0.22;
            this._recordDamageEvent(hitRight ? 'wing_R' : 'wing_L', `${sideLabel} kanat çarpma ile kırıldı!`);
          }
        } else if (this._damage[wKey] === 'ok') {
          this._damage[wKey] = 'scraped';
          this._damage[hKey] = 0.78;
          this._recordDamageEvent(hitRight ? 'wing_R' : 'wing_L', `${sideLabel} kanat ucu yere sürttü`);
        }
      }
      const tipPen = -wingAfter;
      this._posNed[2] -= tipPen + 0.006;
      if (this._velNed[2] > 0) this._velNed[2] = -0.20 * this._velNed[2];
      this._omegaBody[0] = clamp(this._omegaBody[0] - hitSign * Math.min(2.6, 0.16 * vGroundHoriz + 0.40 * vTipDown), -12, 12);
      this._omegaBody[2] = clamp(this._omegaBody[2] + hitSign * Math.min(1.8, 0.07 * vGroundHoriz), -12, 12);
    }

    const fatalHit = Math.min(bodyFatal ? bodyHit : Infinity, wingFatal ? wingHit : Infinity, gearCrash ? gearHit : Infinity);

    if (Number.isFinite(fatalHit) || Number.isFinite(gearHit)) {
      const crash = Number.isFinite(fatalHit);
      const fraction = crash ? fatalHit : gearHit;
      const impactVz = fraction === gearHit ? gearSinkAt(fraction) : verticalSpeedAt(fraction);
      if ((!building || fraction <= building.fraction) && (crash || (newContact && this._landingArmed))) {
        const point = startPos.map((x, i) => x + fraction * (this._posNed[i] - x));
        this._landingEvent = {
          grade: crash ? 'crash' : impactVz > 1.8 ? 'hard' : 'soft',
          verticalSpeedMs: Number(impactVz.toFixed(3)),
          gForce: null,
          centerlineOffsetM: Number(this._centerlineOffsetAt(point[0], point[1]).toFixed(2)),
          onRunway: this._onPavedSurface(point[0], point[1]),
          timestampS: this._flightTimeS + fraction * dtSub,
        };
        this._landingArmed = false;
        if (P.failuresEnabled !== false && !crash && impactVz > 2.9 && P.gearType !== 'belly_handlaunch' && this._damage.gear === 'ok') {
          this._damage.gear = 'collapsed';
          this._recordDamageEvent('gear', 'Sert inişte iniş takımı kırıldı — gövde üzerinde sürükleniyor');
        }
        if (crash) {
          if (P.failuresEnabled !== false) {
            if (fatalHit === wingHit) {
              this._damage[hitRight ? 'wingR' : 'wingL'] = 'broken';
              this._damage[hitRight ? 'wingRHealth' : 'wingLHealth'] = 0.15;
            } else if (fatalHit === gearHit && P.gearType !== 'belly_handlaunch') {
              this._damage.gear = 'collapsed';
            }
          }
          this._crashReason = fatalHit === bodyHit
            ? 'Gövde zemine çarptı'
            : fatalHit === wingHit
              ? 'Kanat ucu zemine çarptı'
              : badAttitude
                ? 'Kontrolsüz çarpma (aşırı yatış veya yunuslama)'
                : `Sert çarpma (${impactVz.toFixed(1)} m/s dikey hız)`;
          const impactGroundUp = this._groundUpAt(point[0], point[1]);
          this._impact = { kind: 'ground', north: point[0], east: point[1], up: impactGroundUp };
          this._stopAtImpact(startPos, startQuat, fraction, dtSub);
          return;
        }
      }
    }

    if (building) {
      const { fraction, ...contact } = building;
      this._impact = { kind: 'building', ...contact, verticalSpeedMs: verticalSpeedAt(fraction) };
      const bName = typeof building.name === 'string' ? building.name.trim() : '';
      this._crashReason = bName
        ? `KIRIM · ${bName} binasına çarpıldı`
        : typeof building.buildingId === 'number'
          ? `KIRIM · ${building.buildingId}. binaya çarpıldı`
          : 'KIRIM · Kampüs binasına çarpıldı';
      this._landingEvent = null;
      this._stopAtImpact(startPos, startQuat, fraction, dtSub);
      return;
    }

    if (bodyClearance < 0) {
      const arm = gearScale * (endAxes.forward[2] > 0 ? 0.52 : -0.58);
      const pitchArm = -arm * endAxes.down[2];
      const yawArm = arm * endAxes.right[2];
      const closing = this._velNed[2] + pitchArm * this._omegaBody[1] + yawArm * this._omegaBody[2];
      const impulse = Math.max(0, closing) / (1 / mEff + (pitchArm * pitchArm) / P.iyy + (yawArm * yawArm) / P.izz);
      this._posNed[2] += bodyClearance;
      this._velNed[2] -= impulse / mEff;
      this._omegaBody[1] -= (impulse * pitchArm) / P.iyy;
      this._omegaBody[2] -= (impulse * yawArm) / P.izz;
    }

    const posUpAfter = -this._posNed[2] - groundUpEnd;
    const effGearAfter = this._damage.gear === 'collapsed' ? Math.min(P.gearHeightM, 0.08) : P.gearHeightM;
    this._strutDeltaV = Math.min(this._entrySinkMs ?? 0, this._strutDeltaV + strutStep);
    this._wasOnGround = gearEnd && collapsed === (this._damage.gear === 'collapsed')
      ? gearEnd.minClearance <= 1e-8 : posUpAfter <= effGearAfter;
    this._flightTimeS += dtSub;
    if (inGearContact && this._landingEvent && this._flightTimeS - this._landingEvent.timestampS <= 0.15) {
      this._landingEvent.gForce = Math.max(this._landingEvent.gForce ?? 0, this._gForce);
    }
    const compressionLimit = Math.min(0.08, effGearAfter);
    if (posUpAfter < effGearAfter - compressionLimit) {
      this._posNed[2] = -(groundUpEnd + effGearAfter - compressionLimit);
      if (this._velNed[2] > 0) this._velNed[2] = 0;
    }
  }

  _stopAtImpact(startPos, startQuat, fraction, dtSub) {
    this._crashed = true;
    this._rotorRatioL = 0;
    this._rotorRatioR = 0;
    if (this._rotorDyn) {
      this._rotorDyn.omegaL = 0;
      this._rotorDyn.omegaR = 0;
    }
    this._posNed = startPos.map((x, i) => x + fraction * (this._posNed[i] - x));
    this._quat = normalizeQuat(startQuat.map((x, i) => x + fraction * (this._quat[i] - x)));
    this._velNed = [0, 0, 0];
    this._omegaBody = [0, 0, 0];
    this._accelNed = [0, 0, 0];
    Object.assign(this._lastSurfaces, { throttle: 0, motor1ThrustN: 0, motor2ThrustN: 0, propRpm: 0 });
    this._lastProp = {
      totalThrust: 0,
      powerW: 0,
      currentA: 0,
      motorCurrentL: 0,
      motorCurrentR: 0,
      drag: 0,
      slipstreamL: 0,
      slipstreamR: 0,
      slipstreamCenter: 0,
      packVoltageV: this._lastProp?.packVoltageV ?? this._params.batteryCellsS * 3.85,
      escLimited: false,
      escOverloaded: false,
      tipMach: 0,
      rpmL: 0,
      rpmR: 0,
      motorCount: this._params.motorCount,
    };
    this._flightTimeS += fraction * dtSub;
  }

  _recomputeDerivedTelemetry(axes) {
    const P = this._params;
    const euler = this._extractEulerDeg(axes);
    const north = this._posNed[0];
    const east = this._posNed[1];
    const up = -this._posNed[2];

    const windNed = [
      this._lastWind.windVector[0],
      this._lastWind.windVector[1],
      -this._lastWind.windVector[2],
    ];
    const vRelNed = [
      this._velNed[0] - windNed[0],
      this._velNed[1] - windNed[1],
      this._velNed[2] - windNed[2],
    ];
    const [u, v, w] = nedToBody(axes, vRelNed);
    const effGroundH = this._damage.gear === 'collapsed' ? Math.min(P.gearHeightM, 0.08) : P.gearHeightM;
    const groundUp = this._groundUpAt(north, east);
    const agl = up - groundUp;
    const gearClearance = this._terrainCtx && agl <= P.gearHeightM + 0.60 * clamp(P.wingspanM / 1.4, 0.4, 3)
      ? sampleGearTerrain(P, this._posNed, axes, this._terrainCtx, this._damage.gear === 'collapsed').minClearance
      : agl - effGroundH;
    const onGround = this._impact?.kind === 'ground' || gearClearance <= 1e-8;
    const airspeedMs = Math.hypot(u, v, w);
    const groundspeedMs = Math.hypot(this._velNed[0], this._velNed[1]);
    const verticalSpeedMs = -this._velNed[2];
    const aoaDeg = airflowAlpha(u, v, w, onGround) * RAD2DEG;
    const sideslipDeg = airspeedMs > 0.5 ? Math.asin(clamp(v / Math.max(airspeedMs, 0.25), -1, 1)) * RAD2DEG : 0;
    const onRunway = this._onPavedSurface(north, east);
    const inGroundEffect = agl < P.wingspanM;

    let pilotNorth = PILOT_POS.north;
    let pilotEast = PILOT_POS.east;
    let pilotUp = PILOT_POS.up;
    const pad = this._terrainCtx?.takeoffPad;
    if (pad && Number.isFinite(pad.x) && Number.isFinite(pad.z)) {
      pilotNorth = -pad.z;
      pilotEast = pad.x + 14;
      pilotUp = this._groundUpAt(pilotNorth, pilotEast) + 1.7;
    }

    const distanceFromPilotM = Math.hypot(
      north - pilotNorth,
      east - pilotEast,
      up - pilotUp
    );

    const toPilotN = pilotNorth - north;
    const toPilotE = pilotEast - east;
    const horizDist = Math.hypot(toPilotN, toPilotE);
    const fHoriz = Math.hypot(axes.forward[0], axes.forward[1]);
    let headingTowardPilot = false;
    if (groundspeedMs > 5 && horizDist > 0.5 && fHoriz > 0.05) {
      const dot = (axes.forward[0] * toPilotN + axes.forward[1] * toPilotE) / (fHoriz * horizDist);
      headingTowardPilot = dot > 0.4;
    }

    const upVecNed = [-axes.down[0], -axes.down[1], -axes.down[2]];

    const [aN, aE, aD] = this._accelNed;
    const turnRateRadS = groundspeedMs > 0.05
      ? (this._velNed[0] * aE - this._velNed[1] * aN) / (groundspeedMs * groundspeedMs)
      : 0;
    const turnRateDegS = turnRateRadS * RAD2DEG;
    const turnRadiusM = Math.abs(turnRateRadS) > 1e-8 ? groundspeedMs / Math.abs(turnRateRadS) : null;
    const potentialAltM = this._terrainCtx ? up : Math.max(0, up);
    const specificEnergyM = potentialAltM + (airspeedMs * airspeedMs) / (2 * P.gravity);
    const specificExcessPowerMs = (aN * vRelNed[0] + aE * vRelNed[1] + (aD - P.gravity) * vRelNed[2]) / P.gravity;
    const air = this._effectiveParams(up);
    const tasScale = Math.sqrt(P.rho / air.rho);
    const stallSpeed1gMs = P.stallSpeed1gMs * tasScale;
    const cornerSpeedMs = this._perfStatic.cornerSpeedMs * tasScale;
    const wingLoad = this._wingNormalN / ((P.totalMassKg ?? P.massKg) * P.gravity);
    const clLimit = wingLoad >= 0 ? P.clMax : Math.min(1.05, P.clMax);
    const accelStallSpeedMs = stallSpeed1gMs * Math.sqrt((Math.abs(wingLoad) * P.clMax) / clLimit);
    const stallMarginMs = airspeedMs - accelStallSpeedMs;
    const groundTrackDeg = normAngleDeg360(Math.atan2(this._velNed[1], this._velNed[0]) * RAD2DEG);
    const flightPathPitchDeg = groundspeedMs > 1.0 ? Math.atan2(verticalSpeedMs, groundspeedMs) * RAD2DEG : euler.pitchDeg;
    const flightPathDriftDeg = groundspeedMs > 1.0 ? (((groundTrackDeg - euler.yawDeg + 540) % 360) - 180) : 0;
    const fwdHorizLen = Math.max(1e-6, Math.hypot(axes.forward[0], axes.forward[1]));
    const fwdHn = axes.forward[0] / fwdHorizLen;
    const fwdHe = axes.forward[1] / fwdHorizLen;
    const headwindMs = -(windNed[0] * fwdHn + windNed[1] * fwdHe);
    const crosswindMs = windNed[0] * (-fwdHe) + windNed[1] * fwdHn;
    const stallCuesEnabled = !onGround && !this._crashed && !this._weightOnWheels;
    const stallProximity = stallCuesEnabled ? clamp((Math.abs(aoaDeg) - (P.stallAlphaDeg - 3.5)) / 3.5, 0, 1) : 0;

    this._cachedState = {
      pose: {
        north,
        east,
        up,
        agl,
        altitudeMslM: up + (Number.isFinite(this._terrainCtx?.originElevM) ? this._terrainCtx.originElevM : P.fieldElevationM),
        rollDeg: euler.rollDeg,
        pitchDeg: euler.pitchDeg,
        yawDeg: euler.yawDeg,
        webglPos: nedToWebgl(this._posNed),
        forward: nedToWebgl(axes.forward),
        right: nedToWebgl(axes.right),
        upVec: nedToWebgl(upVecNed),
      },
      velocity: {
        airspeedMs,
        airspeedKmh: airspeedMs * 3.6,
        groundspeedMs,
        groundTrackDeg,
        verticalSpeedMs,
        aoaDeg,
        sideslipDeg,
        gForce: this._gForce,
        flightPathPitchDeg,
        flightPathDriftDeg,
        headwindMs,
        crosswindMs,
        stallProximity,
        windVector: [...this._lastWind.windVector],
        windSpeedMs: this._lastWind.windSpeedMs,
        windDirDeg: this._lastWind.windDirDeg,
      },
      performance: {
        specificEnergyM,
        specificExcessPowerMs,
        turnRateDegS,
        turnRadiusM,
        cornerSpeedMs,
        accelStallSpeedMs,
        stallMarginMs,
      },
      propulsion: {
        totalThrustN: this._lastProp.totalThrust,
        propPitchSpeedMs: fullPitchSpeed(P),
        powerW: this._lastProp.powerW,
        currentA: this._lastProp.currentA,
        motorCurrentL: this._lastProp.motorCurrentL ?? 0,
        motorCurrentR: this._lastProp.motorCurrentR ?? 0,
        escCurrentMaxA: P.motorCount === 2
          ? Math.max(this._lastProp.motorCurrentL ?? 0, this._lastProp.motorCurrentR ?? 0)
          : (this._lastProp.motorCurrentL ?? 0),
        packVoltageV: this._lastProp.packVoltageV ?? P.batteryCellsS * 3.85,
        cellVoltageV: (this._lastProp.packVoltageV ?? P.batteryCellsS * 3.85) / Math.max(1, P.batteryCellsS || 6),
        batteryRemainingPct: clamp(100 * (1 - this._batteryUsedMah / Math.max(500, P.batteryCapacityMah)), 0, 100),
        batteryDepleted: this._damage.battery === 'depleted',
        escLimited: Boolean(this._lastProp.escLimited),
        escOverloaded: Boolean(this._lastProp.escOverloaded),
        escTempMaxC: Number((P.motorCount === 2
          ? Math.max(this._damage.escTempL, this._damage.escTempR)
          : this._damage.escTempL).toFixed(1)),
        tipMach: this._lastProp.tipMach || 0,
        motorCount: P.motorCount,
        motorLayout: P.motorLayout,
        motorFactors: [...this._input.motorFactors],
        effectiveMotorFactors: this._effectiveMotorFactors(),
        thrustAvailable: this._canAcceptThrottleCommand(this._lastFc.state),
        propMaxRpm: P.propMaxRpm,
        propBlades: P.propBlades,
        rotorRpmL: P.propulsionMode === 'hardware'
          ? Math.round(this._lastProp.rpmL || 0)
          : Math.round(P.propMaxRpm * (this._lastFc.state < FLIGHT_STATES.WAITING_TO_DISARM ? this._rotorRatioL : 0)),
        rotorRpmR: P.motorCount === 2
          ? (P.propulsionMode === 'hardware'
              ? Math.round(this._lastProp.rpmR || 0)
              : Math.round(P.propMaxRpm * (this._lastFc.state < FLIGHT_STATES.WAITING_TO_DISARM ? this._rotorRatioR : 0)))
          : 0,
      },
      aero: {
        airDensityKgM3: air.rho,
        airTempC: air.airTempC,
        dynamicPressurePa: 0.5 * air.rho * airspeedMs * airspeedMs,
        cl: this._lastAero.clMean,
        cd: this._lastAero.cdMean,
        leftStallFrac: this._lastAero.leftStallFrac,
        rightStallFrac: this._lastAero.rightStallFrac,
        downwashDeg: this._aeroState.downwashRad * RAD2DEG,
        propwashMs: this._lastAero.propwashMs,
        deepStallFactor: stallCuesEnabled ? this._lastAero.deepStallFactor || 0 : 0,
        staticMarginPct: P.staticMarginPct ?? 14.0,
        flapPos: this._lastSurfaces.flapPos || 0,
        tailType: P.tailType,
        wingDihedralDeg: P.wingDihedralDeg,
        wingSweepDeg: P.wingSweepDeg,
        wingMount: P.wingMount,
      },
      surfaces: { yawTrim: 0, ...this._lastSurfaces },
      fc: { ...this._lastFc },
      damage: {
        ...this._damage,
        events: this._damage.events.map(e => ({ ...e })),
      },
      realism: {
        mode: P.realismMode || 'standard',
        imuRollDeg: this._imuState?.rollDeg ?? euler.rollDeg,
        imuPitchDeg: this._imuState?.pitchDeg ?? euler.pitchDeg,
        horizonDriftDeg: this._imuState?.horizonDriftDeg ?? 0,
        gyroClipped: Boolean(this._imuState?.gyroClipped),
        motorTempL: Number((this._motorTherm?.tempL ?? (P.airTempC ?? 15)).toFixed(1)),
        motorTempR: Number((this._motorTherm?.tempR ?? (P.airTempC ?? 15)).toFixed(1)),
        motorTempMaxC: Number((P.motorCount === 2
          ? Math.max(this._motorTherm?.tempL ?? 15, this._motorTherm?.tempR ?? 15)
          : (this._motorTherm?.tempL ?? 15)).toFixed(1)),
        battTempC: Number((this._battState?.battTempC ?? (P.airTempC ?? 15)).toFixed(1)),
        lvcThrottleScale: P.failuresEnabled === false ? 1 : (this._battState?.lvcThrottleScale ?? 1),
      },
      status: {
        onGround,
        gearClearanceM: gearClearance,
        onRunway,
        inGroundEffect,
        stalled: stallCuesEnabled && this._stalled,
        stallDir: stallCuesEnabled ? this._stallDir : 0,
        stallAlphaDeg: P.stallAlphaDeg,
        stallSpeed1gMs,
        stallSeverity: stallCuesEnabled ? this._stallSeverity : 0,
        wingDropDir: stallCuesEnabled ? this._wingDropDir : 0,
        crashed: this._crashed,
        crashReason: this._crashReason,
        impact: this._impact,
        flightTimeS: this._flightTimeS,
        distanceFromPilotM,
        headingTowardPilot,
        landingEvent: this._landingEvent ? { ...this._landingEvent } : null,
      },
    };
  }

  getState() {
    const s = this._cachedState;
    return {
      pose: {
        ...s.pose,
        webglPos: [...s.pose.webglPos],
        forward: [...s.pose.forward],
        right: [...s.pose.right],
        upVec: [...s.pose.upVec],
      },
      velocity: {
        ...s.velocity,
        windVector: [...s.velocity.windVector],
      },
      performance: { ...s.performance },
      propulsion: { ...s.propulsion, motorFactors: [...s.propulsion.motorFactors] },
      aero: { ...s.aero },
      surfaces: { ...s.surfaces },
      fc: { ...s.fc },
      damage: s.damage
        ? {
            ...s.damage,
            events: Array.isArray(s.damage.events) ? s.damage.events.map(e => ({ ...e })) : [],
          }
        : null,
      realism: s.realism ? { ...s.realism } : null,
      status: {
        ...s.status,
        impact: s.status.impact ? { ...s.status.impact } : null,
        landingEvent: s.status.landingEvent ? { ...s.status.landingEvent } : null,
      },
    };
  }
}
