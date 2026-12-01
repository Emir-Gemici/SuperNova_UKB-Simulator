/**
 * SuperNova 6DOF V-Tail Fixed-Wing Physics & PlainFlightController Emulator
 * Pure ES Module — zero DOM / browser global dependencies.
 */

import { buildingContact } from './sim_airfield.js';

export const DEFAULT_AIRCRAFT_PARAMS = Object.freeze({
  massKg: 6.0,
  wingspanM: 1.4,
  wingAreaM2: 0.35,
  meanChordM: 0.25,
  aspectRatio: 5.6,
  cruiseSpeedMs: 25.0,
  maxThrustPerMotorN: 29.0,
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
});

export const AIRCRAFT_PARAMS = DEFAULT_AIRCRAFT_PARAMS;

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
  los_fig8: { north: -40, east: 35, up: 45, airspeedMs: 24.0, yawDeg: 0, pitchDeg: 2.85, rollDeg: 0, armed: true, modePos: 1 },
  stall_drill: { north: -50, east: 0, up: 120, airspeedMs: 22.0, yawDeg: 0, pitchDeg: 3.0, rollDeg: 0, armed: true, modePos: 1 },
  approach: { north: -420, east: 0, up: 45, airspeedMs: 20.0, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 2 },
  combat_lock: { north: -120, east: 0, up: 85, airspeedMs: null, yawDeg: 0, pitchDeg: null, rollDeg: 0, armed: true, modePos: 1 },
});

const PILOT_POS = Object.freeze({ north: -110, east: -28, up: 1.7 });
const RUNWAY_NORTH_MIN = -120;
const RUNWAY_NORTH_MAX = 120;
const RUNWAY_HALF_WIDTH = 9;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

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

const CM_ALPHA = -0.36;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function buildAircraftParams(overrides, base = DEFAULT_AIRCRAFT_PARAMS) {
  const b = base && typeof base === 'object' ? base : DEFAULT_AIRCRAFT_PARAMS;
  const src = overrides && typeof overrides === 'object' ? overrides : {};

  const num = (key, lo, hi) => {
    const val = src[key];
    return Number.isFinite(val) ? clamp(val, lo, hi) : b[key];
  };

  const massKg = num('massKg', 0.5, 50.0);
  const wingspanM = num('wingspanM', 0.4, 6.0);
  const wingAreaM2 = num('wingAreaM2', 0.05, 5.0);
  const cruiseSpeedMs = num('cruiseSpeedMs', 8.0, 80.0);
  const maxThrustPerMotorN = num('maxThrustPerMotorN', 1.0, 200.0);
  const vTailDihedralDeg = num('vTailDihedralDeg', 10.0, 75.0);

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

  const cl0 = num('cl0', -0.5, 1.2);
  const clAlpha = num('clAlpha', 1.0, 8.0);
  const clMax = num('clMax', 0.5, 2.5);
  const stallAlphaDeg = num('stallAlphaDeg', 6.0, 30.0);
  const cd0 = num('cd0', 0.005, 0.25);
  const oswaldE = num('oswaldE', 0.3, 1.0);
  const rho = num('rho', 0.3, 2.0);
  const gravity = num('gravity', 1.0, 20.0);
  const gearHeightM = num('gearHeightM', 0.05, 1.0);

  const meanChordM = Number((wingAreaM2 / wingspanM).toFixed(4));
  const aspectRatio = Number(((wingspanM * wingspanM) / wingAreaM2).toFixed(4));
  const totalMaxThrustN = 2 * maxThrustPerMotorN;
  const stallSpeed1gRaw = Math.sqrt((2 * massKg * gravity) / (rho * wingAreaM2 * clMax));
  const stallSpeed1gMs = Number(stallSpeed1gRaw.toFixed(2));

  const massScale = massKg / DEFAULT_AIRCRAFT_PARAMS.massKg;
  const spanScale2 = Math.pow(wingspanM / DEFAULT_AIRCRAFT_PARAMS.wingspanM, 2);
  const ixx = DEFAULT_AIRCRAFT_PARAMS.ixx * massScale * spanScale2;
  const iyy = DEFAULT_AIRCRAFT_PARAMS.iyy * massScale * spanScale2;
  const izz = DEFAULT_AIRCRAFT_PARAMS.izz * massScale * spanScale2;

  return {
    massKg,
    wingspanM,
    wingAreaM2,
    meanChordM,
    aspectRatio,
    cruiseSpeedMs,
    maxThrustPerMotorN,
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
  };
}

function cloneAircraftParams(p) {
  return {
    ...p,
    vTailMix: { elevator: p.vTailElevatorMix, rudder: p.vTailRudderMix },
  };
}

function deriveAeroConstants(p) {
  const kInduced = 1 / (Math.PI * p.aspectRatio * p.oswaldE);
  const stallAlphaRad = p.stallAlphaDeg * DEG2RAD;
  const qCruise = 0.5 * p.rho * p.cruiseSpeedMs * p.cruiseSpeedMs;
  const clCruise = (p.massKg * p.gravity) / (qCruise * p.wingAreaM2);
  const alphaCruiseRad = (clCruise - p.cl0) / p.clAlpha;
  const alphaCruiseDeg = clamp(alphaCruiseRad * RAD2DEG, -5.0, p.stallAlphaDeg - 2.0);
  const cm0 = -CM_ALPHA * Math.sin(alphaCruiseRad);
  const dihedralRad = p.vTailDihedralDeg * DEG2RAD;
  const elevDihedralFactor = Math.cos(dihedralRad) / Math.SQRT1_2;
  const rudDihedralFactor = Math.sin(dihedralRad) / Math.SQRT1_2;
  return {
    kInduced,
    stallAlphaRad,
    alphaCruiseRad,
    alphaCruiseDeg,
    cm0,
    elevDihedralFactor,
    rudDihedralFactor,
  };
}

export function computePerformanceMetrics(params = DEFAULT_AIRCRAFT_PARAMS) {
  const p = buildAircraftParams(params, DEFAULT_AIRCRAFT_PARAMS);
  const weightN = p.massKg * p.gravity;
  const wingLoadingKgM2 = p.massKg / p.wingAreaM2;
  const thrustToWeight = p.totalMaxThrustN / weightN;
  const stallSpeed1gMs = Math.sqrt((2 * weightN) / (p.rho * p.wingAreaM2 * p.clMax));
  const nBank55 = 1 / Math.cos(55 * DEG2RAD);
  const stallSpeed55BankMs = stallSpeed1gMs * Math.sqrt(nBank55);
  const nMax = 4.0;
  const cornerSpeedMs = stallSpeed1gMs * Math.sqrt(nMax);

  const k = 1 / (Math.PI * p.aspectRatio * p.oswaldE);
  const clBestGlide = Math.min(p.clMax, Math.sqrt(p.cd0 / k));
  const maxLiftToDrag = clBestGlide / (p.cd0 + k * clBestGlide ** 2);
  const bestGlideSpeedMs = Math.sqrt((2 * weightN) / (p.rho * p.wingAreaM2 * clBestGlide));

  // Specific excess power at cruise speed (accounting for motor efflux lapse)
  const qCruise = 0.5 * p.rho * p.cruiseSpeedMs * p.cruiseSpeedMs;
  const clCruise = weightN / (qCruise * p.wingAreaM2);
  const cdCruise = p.cd0 + k * clCruise * clCruise;
  const dragCruiseN = qCruise * p.wingAreaM2 * cdCruise;
  const lapseCruise = Math.max(0.2, 1.0 - 0.012 * p.cruiseSpeedMs);
  const thrustCruiseN = p.totalMaxThrustN * lapseCruise;
  const specificExcessPowerCruiseMs = ((thrustCruiseN - dragCruiseN) * p.cruiseSpeedMs) / weightN;

  // Sustained & corner turn envelope scan
  const vMaxScan = Math.max(80, p.cruiseSpeedMs * 3.0);
  let maxSustainedTurnRateRadS = 0;
  let minTurnRadiusM = Number.POSITIVE_INFINITY;

  for (let v = stallSpeed1gMs; v <= vMaxScan; v += 0.25) {
    const q = 0.5 * p.rho * v * v;
    const nAero = Math.min(nMax, Math.pow(v / stallSpeed1gMs, 2));
    const lapse = Math.max(0.2, 1.0 - 0.012 * v);
    const thrustAvail = p.totalMaxThrustN * lapse;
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
    // Fallback instantaneous turn radius at corner speed if thrust < level-flight drag
    const nInst = Math.min(nMax, Math.pow(cornerSpeedMs / stallSpeed1gMs, 2));
    minTurnRadiusM = nInst > 1.01
      ? (cornerSpeedMs * cornerSpeedMs) / (p.gravity * Math.sqrt(nInst * nInst - 1))
      : 9999;
  }

  return {
    wingLoadingKgM2,
    thrustToWeight,
    stallSpeed1gMs,
    stallSpeed55BankMs,
    cornerSpeedMs,
    maxLiftToDrag,
    bestGlideSpeedMs,
    minTurnRadiusM,
    maxSustainedTurnRateDegS: maxSustainedTurnRateRadS * RAD2DEG,
    specificExcessPowerCruiseMs,
  };
}

function normAngleDeg360(deg) {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

/**
 * Aerospace 3-2-1 Euler (yaw Z_ned, pitch Y_body, roll X_body) -> unit quaternion [w, x, y, z]
 * yawDeg: 0=+North, 90=+East
 * pitchDeg: + = nose up
 * rollDeg: + = right wing down
 */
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

/**
 * Rotation matrix columns (Body FRD -> World NED) from unit quaternion q=[w,x,y,z]
 */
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

function stepPidf(pid, setPointCdeg, actualCdeg, kp, ki, kd, kff, dtSub) {
  const error = setPointCdeg - actualCdeg;
  const pTerm = error * kp;
  pid.iTerm = clamp(pid.iTerm + error * ki * dtSub, -I_WINDUP_LIMIT, I_WINDUP_LIMIT);
  const dTerm = clamp((error - pid.dLastError) * kd, -500000, 500000);
  pid.dLastError = error;
  const fTerm = setPointCdeg * kff;
  const raw = (pTerm + pid.iTerm + dTerm + fTerm) / PIDF_TERM_DENOM;
  return clamp(raw, -PIDF_MAX_LIMIT, PIDF_MAX_LIMIT) / PIDF_MAX_LIMIT;
}

function modePosToCh4(modePos) {
  if (modePos === 0) return -1024;
  if (modePos === 2) return 1024;
  return 0;
}

function smoothStep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Continuous airfoil lift curve C_L(alpha):
 * - Matches cl0 + clAlpha * alpha in linear flight (-11°..+11°)
 * - Rounds smoothly to clMax (1.28) at stallAlphaDeg (15°)
 * - Drops sharply post-stall toward flat-plate curve
 */
function computeCL(alphaRad, p = DEFAULT_AIRCRAFT_PARAMS, stallAlphaRad = p.stallAlphaDeg * DEG2RAD) {
  const absA = Math.abs(alphaRad);

  // Linear region (exact cl0 + clAlpha*alpha around cruise 2.85 deg)
  const minCl = -Math.min(1.05, p.clMax);
  const clLin = clamp(p.cl0 + p.clAlpha * alphaRad, minCl, p.clMax);

  // Smoothly round off to clMax at stallAlphaDeg, then drop post-stall
  const preStart = Math.min(11.0 * DEG2RAD, stallAlphaRad * 0.75);
  const preBlend = smoothStep(preStart, stallAlphaRad, absA);
  const clAtPeak = alphaRad >= 0 ? p.clMax : minCl;
  const preShape = clLin * (1 - preBlend) + clAtPeak * preBlend;

  const postEnd = Math.max(stallAlphaRad + 5.5 * DEG2RAD, 20.5 * DEG2RAD);
  const postBlend = smoothStep(stallAlphaRad, postEnd, absA);
  const clFlat = 1.65 * Math.sin(alphaRad) * Math.cos(alphaRad) + 0.12 * Math.cos(alphaRad);

  return clamp(preShape * (1 - postBlend) + clFlat * postBlend, minCl, p.clMax);
}

function airflowAlpha(u, v, w, onGround) {
  const speed = Math.hypot(u, v, w);
  if (speed < 0.5) return 0;
  // Regularize the angle in nearly spanwise flow at parking speeds.
  if ((onGround || speed < 2) && Math.abs(u) <= 0.5 * Math.abs(v)) {
    return Math.atan2(w, Math.hypot(u, 0.5 * v, 0.25));
  }
  return Math.atan2(w, u);
}

function onPavedRunway(north, east) {
  return north >= RUNWAY_NORTH_MIN && north <= RUNWAY_NORTH_MAX && Math.abs(east) <= RUNWAY_HALF_WIDTH;
}

function airframeForce(p, aero, up, u, v, w, speed, alpha, beta, stallSeverity) {
  const groundEffect = clamp(1 - up / p.wingspanM, 0, 1);
  const cl = computeCL(alpha, p, aero.stallAlphaRad) * (1 + 0.14 * groundEffect);
  const k = aero.kInduced * (1 - 0.45 * groundEffect);
  const chordSpeed = Math.hypot(u, w);
  const qWing = 0.5 * p.rho * chordSpeed ** 2 * p.wingAreaM2;
  const qArea = 0.5 * p.rho * speed ** 2 * p.wingAreaM2;
  const drag = qArea * (p.cd0 + 0.35 * stallSeverity + 0.25 * beta ** 2) + qWing * k * cl ** 2;
  const dragPerSpeed = speed > 0 ? drag / speed : 0;
  const liftPerSpeed = chordSpeed > 0 ? qWing * cl / chordSpeed : 0;
  return [-dragPerSpeed * u + liftPerSpeed * w, -dragPerSpeed * v - qArea * 1.05 * beta,
    -dragPerSpeed * w - liftPerSpeed * u];
}

function motorThrust(p, rotorRatio, forwardSpeed) {
  const lapse = Math.max(0.2, 1 - 0.012 * Math.max(0, forwardSpeed));
  return p.maxThrustPerMotorN * rotorRatio ** 2 * lapse;
}

// Effective control forces at the centre of the modelled V-tail, 0.50 m aft of the CG.
const TAIL_ARM_M = 0.50;
function tailForce(p, aero, surfaces, u, totalThrust) {
  const pressure = 0.5 * p.rho * (Math.max(0, u) ** 2 + 0.7 * totalThrust / (p.rho * 0.12));
  const pressureArea = pressure * p.wingAreaM2;
  const elevator = (surfaces.leftTaileron + surfaces.rightTaileron) * aero.elevDihedralFactor;
  const rudder = (surfaces.leftTaileron - surfaces.rightTaileron) * aero.rudDihedralFactor;
  const right = -pressureArea * p.wingspanM * 0.16 * rudder / TAIL_ARM_M;
  const down = pressureArea * p.meanChordM * 1.28 * elevator / TAIL_ARM_M;
  const rad = p.vTailDihedralDeg * DEG2RAD;
  const sin = Math.sin(rad), cos = Math.cos(rad);
  // Planform of one fixed fin plus its hinged taileron.
  const limit = pressure * (0.26 * 0.10 + 0.25 * 0.06) * p.clMax;
  const symmetric = down / (2 * cos), differential = right / (2 * sin);
  const peakPanel = Math.max(Math.abs(symmetric + differential), Math.abs(symmetric - differential));
  const scale = peakPanel > limit ? limit / peakPanel : 1;
  return { right: right * scale, down: down * scale };
}

// Fraction of this integration interval at first ground contact.
function contactFraction(before, after) {
  if (before <= 0) return 0;
  return after <= 0 ? before / (before - after) : Infinity;
}

// Nose and tail cross sections of the rendered fuselage in body FRD.
function fuselageClearance(up, axes) {
  const f = axes.forward[2], d = axes.down[2], r = axes.right[2];
  const nose = 0.52 * f + 0.015 * Math.hypot(r, d);
  const tail = -0.58 * f - 0.02 * d + 0.026 * Math.hypot(r, d);
  return up - Math.max(nose, tail);
}

export class VTailFlightSim {
  constructor(initialPreset = 'runway', aircraftParams = null) {
    this._params = buildAircraftParams(aircraftParams, DEFAULT_AIRCRAFT_PARAMS);
    this._aero = deriveAeroConstants(this._params);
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
    };
    this._pids = {
      roll: createPidState(),
      pitch: createPidState(),
      yaw: createPidState(),
    };
    this.reset(initialPreset);
  }

  setAircraftParams(params) {
    if (!params || typeof params !== 'object') {
      return this.getAircraftParams();
    }
    this._params = buildAircraftParams(params, this._params);
    this._aero = deriveAeroConstants(this._params);
    this._perfStatic = computePerformanceMetrics(this._params);
    if (this._posNed && this._quat) {
      const axes = quatToAxesNed(this._quat);
      this._refreshAirborneLoads(axes);
      this._recomputeDerivedTelemetry(axes);
    }
    return this.getAircraftParams();
  }

  getAircraftParams() {
    return cloneAircraftParams(this._params);
  }

  reset(preset = 'runway') {
    const P = this._params;
    let rawCfg;
    if (typeof preset === 'string') {
      rawCfg = PRESET_CONFIGS[preset] || PRESET_CONFIGS.runway;
    } else if (preset && typeof preset === 'object') {
      rawCfg = {
        north: Number.isFinite(preset.north) ? preset.north : -100,
        east: Number.isFinite(preset.east) ? preset.east : 0,
        up: Number.isFinite(preset.up) ? preset.up : P.gearHeightM,
        airspeedMs: Number.isFinite(preset.airspeedMs) ? preset.airspeedMs : 0,
        yawDeg: Number.isFinite(preset.yawDeg) ? preset.yawDeg : 0,
        pitchDeg: Number.isFinite(preset.pitchDeg) ? preset.pitchDeg : 0,
        rollDeg: Number.isFinite(preset.rollDeg) ? preset.rollDeg : 0,
        armed: preset.armed !== undefined ? Boolean(preset.armed) : false,
        modePos: preset.modePos !== undefined ? clamp(Math.round(preset.modePos), 0, 2) : 1,
      };
    } else {
      rawCfg = PRESET_CONFIGS.runway;
    }

    const upInit = Math.max(P.gearHeightM, rawCfg.up ?? P.gearHeightM);
    const airspeedInit = Number.isFinite(rawCfg.airspeedMs) ? rawCfg.airspeedMs : P.cruiseSpeedMs;
    const pitchInit = Number.isFinite(rawCfg.pitchDeg) ? rawCfg.pitchDeg : this._aero.alphaCruiseDeg;
    const cfg = {
      ...rawCfg,
      up: upInit,
      airspeedMs: airspeedInit,
      pitchDeg: pitchInit,
    };

    this._posNed = [cfg.north, cfg.east, -cfg.up];
    this._quat = normalizeQuat(eulerToQuat(cfg.rollDeg, cfg.pitchDeg, cfg.yawDeg));
    const axes = quatToAxesNed(this._quat);

    const onGroundInit = cfg.up <= P.gearHeightM;
    const windNow = this._evalWindVector(0);
    if (onGroundInit && cfg.airspeedMs === 0) {
      // Stationary on ground: zero inertial ground velocity regardless of wind
      this._velNed = [0, 0, 0];
    } else if (preset === 'airborne') {
      // Trim pitch sets the angle of attack; the air-relative flight path is level.
      const yaw = cfg.yawDeg * DEG2RAD;
      this._velNed = [cfg.airspeedMs * Math.cos(yaw) + windNow[0],
        cfg.airspeedMs * Math.sin(yaw) + windNow[1], windNow[2]];
    } else {
      // Airborne or moving start: inertial velocity along body forward + wind so initial airspeed matches cfg.airspeedMs
      this._velNed = [
        axes.forward[0] * cfg.airspeedMs + windNow[0],
        axes.forward[1] * cfg.airspeedMs + windNow[1],
        axes.forward[2] * cfg.airspeedMs + windNow[2],
      ];
    }
    this._omegaBody = [0, 0, 0];

    // Reset RC & FC state cleanly matching preset armed/modePos
    this._input.ch = [0, 0, -1024, 0, modePosToCh4(cfg.modePos), 0, cfg.armed ? 1024 : -1024, 0];
    this._input.failsafe = false;
    this._input.lostComms = false;

    resetPidState(this._pids.roll);
    resetPidState(this._pids.pitch);
    resetPidState(this._pids.yaw);

    const initFcState = cfg.armed ? cfg.modePos : FLIGHT_STATES.DISARMED;
    this._fcState = initFcState;
    this._lastFcState = initFcState;

    this._flightTimeS = 0;
    this._crashed = false;
    this._crashReason = '';
    this._impact = null;
    this._landingEvent = null;
    this._wasOnGround = onGroundInit;
    this._stalled = false;
    this._stallSeverity = 0;
    this._wingDropDir = 0;
    this._gForce = 1.0;
    this._wingNormalN = 0;
    this._landingArmed = !onGroundInit;
    this._rotorRatio = 0;

    this._accelNed = [0, 0, 0];

    this._lastSurfaces = {
      leftAileron: 0,
      rightAileron: 0,
      leftTaileron: 0,
      rightTaileron: 0,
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
        ? normAngleDeg360(Math.atan2(windNow[1], windNow[0]) * RAD2DEG) : this._wind.dirDeg,
    };
    this._refreshAirborneLoads(axes);
    this._recomputeDerivedTelemetry(axes);
  }

  _refreshAirborneLoads(axes) {
    const p = this._params, up = -this._posNed[2];
    if (this._crashed || up <= p.gearHeightM) return;
    const wind = this._lastWind.windVector;
    const [u, v, w] = nedToBody(axes, [
      this._velNed[0] - wind[0], this._velNed[1] - wind[1], this._velNed[2] + wind[2],
    ]);
    const speed = Math.hypot(u, v, w);
    const beta = speed > 0.5 ? Math.asin(clamp(v / speed, -1, 1)) : 0;
    const force = airframeForce(p, this._aero, up, u, v, w, speed, airflowAlpha(u,v,w,false), beta, this._stallSeverity);
    this._wingNormalN = -force[2];
    const thrust = this._fcState < FLIGHT_STATES.WAITING_TO_DISARM ? motorThrust(p, this._rotorRatio, u) : 0;
    const tail = tailForce(p, this._aero, this._lastSurfaces, u, 2 * thrust);
    force[1] += tail.right;
    force[2] += tail.down;
    this._gForce = -force[2] / (p.massKg * p.gravity);
    this._lastSurfaces.motor1ThrustN = this._lastSurfaces.motor2ThrustN = thrust;
    force[0] += 2 * thrust;
    this._accelNed = bodyToNed(axes, force.map(f => f / p.massKg));
    this._accelNed[2] += p.gravity;
  }

  setWind(opts = {}) {
    let cfg = opts;
    if (typeof cfg === 'string' && WIND_PRESETS[cfg]) {
      cfg = { preset: cfg };
    } else if (!cfg || typeof cfg !== 'object') {
      return;
    }
    const { preset, gustEnabled } = cfg;
    if (preset !== undefined && WIND_PRESETS[preset]) {
      const p = WIND_PRESETS[preset];
      this._wind.preset = p.id;
      this._wind.baseSpeedMs = p.speedMs;
      this._wind.dirDeg = p.dirDeg;
      this._wind.gustMs = p.gustMs;
    }
    if (gustEnabled !== undefined) {
      this._wind.gustEnabled = Boolean(gustEnabled);
    }
    const windNow = this._evalWindVector(this._flightTimeS);
    this._lastWind = {
      windVector: [windNow[0], windNow[1], -windNow[2]],
      windSpeedMs: Math.hypot(windNow[0], windNow[1]),
      windDirDeg: normAngleDeg360(
        Math.hypot(windNow[0], windNow[1]) > 0.01
          ? Math.atan2(windNow[1], windNow[0]) * RAD2DEG
          : this._wind.dirDeg
      ),
    };
    this._recomputeDerivedTelemetry(quatToAxesNed(this._quat));
  }

  setInput(input = {}) {
    if (!input || typeof input !== 'object') return;
    const ch = this._input.ch;

    if (Array.isArray(input.ch)) {
      for (let i = 0; i < 8; i++) {
        if (Number.isFinite(input.ch[i])) {
          ch[i] = clamp(input.ch[i], -1024, 1024);
        }
      }
    }
    if (Number.isFinite(input.roll)) {
      ch[0] = clamp(input.roll, -1, 1) * 1024;
    }
    if (Number.isFinite(input.pitch)) {
      ch[1] = clamp(input.pitch, -1, 1) * 1024;
    }
    if (Number.isFinite(input.throttle)) {
      ch[2] = (clamp(input.throttle, 0, 1) * 2 - 1) * 1024;
    }
    if (Number.isFinite(input.yaw)) {
      ch[3] = clamp(input.yaw, -1, 1) * 1024;
    }
    if (Number.isFinite(input.modePos)) {
      const mp = clamp(Math.round(input.modePos), 0, 2);
      ch[4] = modePosToCh4(mp);
    }
    if (input.armedSwitch !== undefined) {
      ch[6] = input.armedSwitch ? 1024 : -1024;
    }
    if (input.failsafe !== undefined) {
      this._input.failsafe = Boolean(input.failsafe);
    }
    if (input.lostComms !== undefined) {
      this._input.lostComms = Boolean(input.lostComms);
    }
    if (input.pitchInverted !== undefined) {
      this._input.pitchInverted = Boolean(input.pitchInverted);
    }
  }

  _evalWindVector(t) {
    const base = this._wind.baseSpeedMs;
    const dirRad = this._wind.dirDeg * DEG2RAD;
    if (!this._wind.gustEnabled || this._wind.gustMs <= 0) {
      return [base * Math.cos(dirRad), base * Math.sin(dirRad), 0];
    }
    // Smooth deterministic multi-sine gust envelope
    const gustFactor =
      0.55 * Math.sin(0.95 * t + 0.4) +
      0.30 * Math.sin(2.15 * t + 1.3) +
      0.15 * Math.sin(3.80 * t + 2.7);
    const speed = Math.max(0, base + this._wind.gustMs * (0.5 + 0.5 * gustFactor));
    const dirDelta = (8.0 * Math.sin(0.75 * t + 1.1)) * DEG2RAD;
    const wDir = dirRad + dirDelta;
    const wU = 0.15 * this._wind.gustMs * Math.sin(1.7 * t + 0.2);
    return [speed * Math.cos(wDir), speed * Math.sin(wDir), -wU];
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
      // Near vertical (+/-90 deg pitch): derive heading safely from right vector
      rollRad = 0;
      yawRad = Math.atan2(-right[0], right[1]);
    }
    return {
      rollDeg: rollRad * RAD2DEG,
      pitchDeg: pitchRad * RAD2DEG,
      yawDeg: normAngleDeg360(yawRad * RAD2DEG),
    };
  }

  _stepFlightController(euler, dtSub) {
    const ch = this._input.ch;
    const armed = ch[6] > SWITCH_HIGH_NORM;
    const throttleHigh = ch[2] > LOW_THROTTLE_NORM;

    let demandedModePos = 1;
    if (ch[4] < SWITCH_LOW_NORM) demandedModePos = 0;
    else if (ch[4] > SWITCH_HIGH_NORM) demandedModePos = 2;

    // Exact PlainFlightController decodeOperatingMode state transitions
    let nextState;
    if (this._input.failsafe || this._input.lostComms) {
      nextState = FLIGHT_STATES.FAILSAFE;
    } else if (
      (this._lastFcState === FLIGHT_STATES.FAILSAFE ||
        this._fcState === FLIGHT_STATES.WAITING_TO_DISARM) &&
      armed
    ) {
      nextState = FLIGHT_STATES.WAITING_TO_DISARM;
    } else if (armed) {
      if (throttleHigh && this._lastFcState > 4) {
        nextState = FLIGHT_STATES.WAITING_TO_DISARM;
      } else {
        nextState = demandedModePos;
      }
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

    // Apply TX_DEADBAND_NORM = 10 (strict < 10 -> 0) to roll, pitch, yaw (not throttle)
    const rawRoll = Math.abs(ch[0]) < TX_DEADBAND_NORM ? 0 : ch[0];
    const pitchInput = this._input.pitchInverted ? -ch[1] : ch[1];
    const rawPitch = Math.abs(pitchInput) < TX_DEADBAND_NORM ? 0 : pitchInput;
    const rawYaw = Math.abs(ch[3]) < TX_DEADBAND_NORM ? 0 : ch[3];

    const stickRoll = rawRoll / 1024;
    // ch[1] = -1024 -> NOSE UP; +1024 -> NOSE DOWN
    const stickElevUp = -rawPitch / 1024;
    const stickYaw = rawYaw / 1024;
    const stickThrottle = clamp((ch[2] + 1024) / 2048, 0, 1);

    let uRoll = 0;
    let uElev = 0;
    let uRud = 0;
    let throttleOut = 0;

    const pCdeg = this._omegaBody[0] * RAD2DEG * 100;
    const qCdeg = this._omegaBody[1] * RAD2DEG * 100;
    const rCdeg = this._omegaBody[2] * RAD2DEG * 100;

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
      const rollSet = stickRoll * MAX_RATE_RP_CDEG;
      const pitchSet = stickElevUp * MAX_RATE_RP_CDEG;
      const yawSet = stickYaw * MAX_RATE_YAW_CDEG;
      uRoll = stepPidf(this._pids.roll, rollSet, pCdeg, 25, 50, 0, 18, dtSub);
      uElev = stepPidf(this._pids.pitch, pitchSet, qCdeg, 25, 50, 0, 18, dtSub);
      uRud = stepPidf(this._pids.yaw, yawSet, rCdeg, 25, 0, 0, 10, dtSub);
      throttleOut = stickThrottle;
    } else if (nextState === FLIGHT_STATES.SELF_LEVELLED) {
      const targetRollCdeg = stickRoll * MAX_ANGLE_RP_CDEG;
      const targetPitchCdeg = stickElevUp * MAX_ANGLE_RP_CDEG;
      const rollErrCdeg = targetRollCdeg - euler.rollDeg * 100;
      const pitchErrCdeg = targetPitchCdeg - euler.pitchDeg * 100;
      const rollSet = clamp((rollErrCdeg / MAX_ANGLE_RP_CDEG) * MAX_RATE_RP_CDEG, -MAX_RATE_RP_CDEG, MAX_RATE_RP_CDEG);
      const pitchSet = clamp((pitchErrCdeg / MAX_ANGLE_RP_CDEG) * MAX_RATE_RP_CDEG, -MAX_RATE_RP_CDEG, MAX_RATE_RP_CDEG);
      const yawSet = stickYaw * MAX_RATE_YAW_CDEG;
      uRoll = stepPidf(this._pids.roll, rollSet, pCdeg, 25, 50, 0, 18, dtSub);
      uElev = stepPidf(this._pids.pitch, pitchSet, qCdeg, 25, 50, 0, 18, dtSub);
      uRud = stepPidf(this._pids.yaw, yawSet, rCdeg, 25, 0, 0, 10, dtSub);
      throttleOut = stickThrottle;
    } else if (nextState === FLIGHT_STATES.FAILSAFE) {
      // Auto-level toward 0 deg roll/pitch, 0 yaw rate, 0 throttle
      const rollErrCdeg = 0 - euler.rollDeg * 100;
      const pitchErrCdeg = 0 - euler.pitchDeg * 100;
      const rollSet = clamp((rollErrCdeg / MAX_ANGLE_RP_CDEG) * MAX_RATE_RP_CDEG, -MAX_RATE_RP_CDEG, MAX_RATE_RP_CDEG);
      const pitchSet = clamp((pitchErrCdeg / MAX_ANGLE_RP_CDEG) * MAX_RATE_RP_CDEG, -MAX_RATE_RP_CDEG, MAX_RATE_RP_CDEG);
      uRoll = stepPidf(this._pids.roll, rollSet, pCdeg, 25, 50, 0, 18, dtSub);
      uElev = stepPidf(this._pids.pitch, pitchSet, qCdeg, 25, 50, 0, 18, dtSub);
      uRud = stepPidf(this._pids.yaw, 0, rCdeg, 25, 0, 0, 10, dtSub);
      throttleOut = 0;
    }

    this._lastFc = {
      state: nextState,
      stateName: STATE_NAMES[nextState] || 'DISARMED',
      armed,
      modePos: demandedModePos,
      modeName: MODE_NAMES[demandedModePos],
      failsafe: this._input.failsafe,
      lostComms: this._input.lostComms,
      throttleHigh,
    };

    // Physical trailing-edge-UP convention (+ = TE UP, [-1..1]), avoid -0
    const elevMix = this._params.vTailElevatorMix;
    const rudMix = this._params.vTailRudderMix;
    const leftAileron = clamp(-uRoll, -1, 1) || 0;
    const rightAileron = clamp(uRoll, -1, 1) || 0;
    const leftTaileron = clamp(elevMix * uElev + rudMix * uRud, -1, 1) || 0;
    const rightTaileron = clamp(elevMix * uElev - rudMix * uRud, -1, 1) || 0;

    return { uRoll, uElev, uRud, throttleOut, leftAileron, rightAileron, leftTaileron, rightTaileron };
  }

  step(dtSeconds) {
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return;
    if (this._crashed) return;

    const dt = Math.min(dtSeconds, 0.05);
    const substeps = Math.max(4, Math.ceil(dt * 240));
    const dtSub = dt / substeps;

    for (let s = 0; s < substeps; s++) {
      if (this._crashed) break;
      this._stepSub(dtSub);
    }

    const axes = quatToAxesNed(this._quat);
    this._recomputeDerivedTelemetry(axes);
  }

  _stepSub(dtSub) {
    const P = this._params;
    const A = this._aero;
    const startQuat = this._quat;
    const startPos = this._posNed;
    const axes = quatToAxesNed(startQuat);
    const euler = this._extractEulerDeg(axes);
    const ctrl = this._stepFlightController(euler, dtSub);

    const windNed = this._evalWindVector(this._flightTimeS);
    const windSpeed = Math.hypot(windNed[0], windNed[1]);
    this._lastWind = {
      windVector: [windNed[0], windNed[1], -windNed[2]], // [wN, wE, wU]
      windSpeedMs: windSpeed,
      windDirDeg: normAngleDeg360(windSpeed > 0.01 ? Math.atan2(windNed[1], windNed[0]) * RAD2DEG : this._wind.dirDeg),
    };

    const up = -this._posNed[2];
    const inGearContact = up <= P.gearHeightM;
    if (up > P.gearHeightM + 0.25) this._landingArmed = true;

    // Relative air velocity in Body FRD
    const vRelNed = [
      this._velNed[0] - windNed[0],
      this._velNed[1] - windNed[1],
      this._velNed[2] - windNed[2],
    ];
    const [u, v, w] = nedToBody(axes, vRelNed);
    const airspeed = Math.hypot(u, v, w);
    const vEff = Math.max(airspeed, 0.25);

    const alphaRad = airflowAlpha(u, v, w, inGearContact);
    const alphaDeg = alphaRad * RAD2DEG;
    const betaRad = airspeed > 0.5 ? Math.asin(clamp(v / vEff, -1, 1)) : 0;

    // Stall state with slight hysteresis
    if (inGearContact) {
      this._stalled = false;
      this._stallSeverity = 0;
      this._wingDropDir = 0;
    } else {
      const wasStalled = this._stalled;
      if (!wasStalled && Math.abs(alphaDeg) > P.stallAlphaDeg && airspeed > 1.0) {
        this._stalled = true;
        this._wingDropDir = Math.sign(euler.rollDeg * DEG2RAD + betaRad);
      } else if (wasStalled && Math.abs(alphaDeg) < Math.max(4.0, P.stallAlphaDeg - 1.5)) {
        this._stalled = false;
        this._wingDropDir = 0;
      }
      // A symmetric accelerated entry can retain level wings. Apply the trainer's
      // low-speed wing-drop cue if separation persists below its 1 g stall speed.
      if (this._stalled && !this._wingDropDir && airspeed < P.stallSpeed1gMs) {
        this._wingDropDir = Math.sign(euler.rollDeg * DEG2RAD + betaRad) || 1;
      }
      this._stallSeverity = this._stalled ? clamp((Math.abs(alphaDeg) - (P.stallAlphaDeg - 0.5)) / 8.0, 0.05, 1.0) : 0;
    }

    // Twin motor thrust with realistic efflux lapse
    // Nominal ESC response estimates. The 50 ms static-thrust acceptance point
    // constrains spin-up; coast-down is slower with the throttle closed.
    const demandedRatio = ctrl.throttleOut ** 0.75;
    const rotorTau = demandedRatio > this._rotorRatio ? 0.012 : 0.12;
    this._rotorRatio += (demandedRatio - this._rotorRatio) * -Math.expm1(-dtSub / rotorTau);
    const thrustPerMotor = this._fcState < FLIGHT_STATES.WAITING_TO_DISARM ? motorThrust(P, this._rotorRatio, u) : 0;
    const totalThrust = 2 * thrustPerMotor;

    const qBar = 0.5 * P.rho * airspeed * airspeed;
    const tail = tailForce(P, A, ctrl, u, totalThrust);

    // Aerodynamic forces in stability/wind -> Body FRD
    const [fxAero, fyAero, fzAero] = airframeForce(P, A, up, u, v, w, airspeed, alphaRad, betaRad, this._stallSeverity);
    this._wingNormalN = -fzAero;

    const fxBody = totalThrust + fxAero;
    const fyBody = fyAero + tail.right;
    const fzBody = fzAero + tail.down;

    // Rotate aerodynamic+thrust force to NED and add gravity
    const fTotalNed = bodyToNed(axes, [fxBody, fyBody, fzBody]);
    fTotalNed[2] += P.massKg * P.gravity;

    // Ground contact, gear spring-damper, friction, landing & crash detection
    const vUpBefore = -this._velNed[2];
    const north = this._posNed[0];
    const east = this._posNed[1];
    const onRunway = onPavedRunway(north, east);

    let groundTorqueBody = [0, 0, 0];
    let fNormalUp = 0;

    if (inGearContact) {
      const massRatio = P.massKg / 6.0;
      const penetration = P.gearHeightM - up;
      const kGear = 2800 * massRatio;
      const cGear = 194.4 * massRatio;
      fNormalUp = Math.max(0, kGear * penetration - cGear * vUpBefore);
      fTotalNed[2] -= fNormalUp;

      // Ground rolling, parking brake / chock, & Coulomb lateral tire friction
      const heading = euler.yawDeg * DEG2RAD;
      const n = Math.cos(heading), e = Math.sin(heading);
      const vFwdGnd = n * this._velNed[0] + e * this._velNed[1];
      const vRightGnd = -e * this._velNed[0] + n * this._velNed[1];
      const fExtFwd = n * fTotalNed[0] + e * fTotalNed[1];
      const fExtRight = -e * fTotalNed[0] + n * fTotalNed[1];
      const muRoll = onRunway ? 0.025 : 0.19;
      const muLat = onRunway ? 0.85 : 0.65;
      const brakeEngaged =
        !this._lastFc.armed ||
        this._fcState === FLIGHT_STATES.WAITING_TO_DISARM ||
        (ctrl.throttleOut < 0.02 && Math.abs(vFwdGnd) < 0.35);

      let fRoll;
      if (brakeEngaged) {
        const muBrake = (!this._lastFc.armed || this._fcState === FLIGHT_STATES.WAITING_TO_DISARM) ? 0.55 : 0.25;
        const fMaxBrake = muBrake * fNormalUp;
        fRoll = clamp(-fExtFwd - P.massKg * (vFwdGnd / dtSub), -fMaxBrake, fMaxBrake);
      } else {
        fRoll = -muRoll * fNormalUp * clamp(vFwdGnd / 0.8, -1, 1);
      }

      const fMaxLat = muLat * fNormalUp;
      const fLat = clamp(-fExtRight - P.massKg * (vRightGnd / dtSub), -fMaxLat, fMaxLat);
      fTotalNed[0] += n * fRoll - e * fLat;
      fTotalNed[1] += e * fRoll + n * fLat;

      // Gear attitude restoring springs (keeps level on runway, allows pitch rotation at takeoff speed)
      const [p, q, r] = this._omegaBody;
      const rollTorque = (-38.0 * (euler.rollDeg * DEG2RAD) - 6.0 * p) * massRatio;
      const pitchFloor = Math.max(-2 * DEG2RAD, 0);
      const pitchRestoring = euler.pitchDeg < 0
        ? -45.0 * (euler.pitchDeg * DEG2RAD - pitchFloor)
        : (airspeed < 10 ? -25.0 * (euler.pitchDeg * DEG2RAD) : -8.0 * (euler.pitchDeg * DEG2RAD));
      const pitchTorque = (pitchRestoring - 8.0 * q) * massRatio;
      // Nose/tail wheel steering & static tire yaw grip at standstill
      const steerSpeedFactor = clamp(vFwdGnd / 6.0, -1, 1);
      const yawDamp = Math.abs(vFwdGnd) < 1.0 ? 22.0 : 3.5;
      const yawSteerTorque = (2.4 * steerSpeedFactor * ctrl.uRud - yawDamp * r) * massRatio;
      // The contact force can only exert a moment through the gear footprint.
      const maxGearMoment = fNormalUp * 0.25;
      groundTorqueBody = [rollTorque, pitchTorque, yawSteerTorque].map(t => clamp(t, -maxGearMoment, maxGearMoment));
    }


    // Aerodynamic moments in Body FRD
    const [p, q, r] = this._omegaBody;
    const inv2V = airspeed > 2.0 ? 1 / (2 * airspeed) : 0;
    const qSb = qBar * P.wingAreaM2 * P.wingspanM;
    const qSc = qBar * P.wingAreaM2 * P.meanChordM;

    const aileronAuth = 1 - 0.45 * this._stallSeverity;
    const pHat = p * P.wingspanM * inv2V;
    const qHat = q * P.meanChordM * inv2V;
    const rHat = r * P.wingspanM * inv2V;

    // Roll moment (L): ailerons + dihedral + roll damping + low-speed stall wing drop
    const lowSpeedDropFactor = clamp(
      (P.cruiseSpeedMs * 0.88 - airspeed) / Math.max(2.0, P.stallSpeed1gMs * 0.48),
      0.12,
      1.0
    );
    const clRoll =
      0.14 * aileronAuth * ctrl.uRoll -
      0.06 * betaRad -
      0.45 * pHat +
      0.09 * rHat;
    const lAero =
      qSb * clRoll +
      this._wingDropDir * this._stallSeverity * lowSpeedDropFactor * 0.055 * qSb;

    // Pitch moment (M): natural cruise trim cm0 + stability + damping + elevator (with propwash)
    const stallNoseDrop = this._stalled ? -0.04 * this._stallSeverity : 0;
    const cmPitch = A.cm0 + CM_ALPHA * Math.sin(alphaRad) - 11.5 * qHat + stallNoseDrop;
    const mAero = qSc * cmPitch + TAIL_ARM_M * tail.down;

    // Yaw moment (N): weathercock + adverse yaw + yaw damping + rudder (with propwash)
    const cnYaw =
      0.035 * betaRad -
      0.035 * ctrl.uRoll -
      0.28 * rHat -
      0.02 * pHat;
    const nAero = qSb * cnYaw - TAIL_ARM_M * tail.right;

    const tauX = lAero + groundTorqueBody[0];
    const tauY = mAero + groundTorqueBody[1];
    let tauZ = nAero + groundTorqueBody[2];
    if (inGearContact && Math.hypot(this._velNed[0], this._velNed[1]) < 1.0 && fNormalUp > 0.2 * P.massKg * P.gravity) {
      const tireYawGrip = 0.45 * fNormalUp * 0.25;
      tauZ -= clamp(nAero, -tireYawGrip, tireYawGrip);
    }

    // Euler rotational equations (principal axes)
    const pDot = (tauX - (P.izz - P.iyy) * q * r) / P.ixx;
    const qDot = (tauY - (P.ixx - P.izz) * r * p) / P.iyy;
    const rDot = (tauZ - (P.iyy - P.ixx) * p * q) / P.izz;

    this._omegaBody = [
      clamp(p + pDot * dtSub, -12, 12),
      clamp(q + qDot * dtSub, -12, 12),
      clamp(r + rDot * dtSub, -12, 12),
    ];

    // Quaternion kinematics: q_dot = 0.5 * q (*) [0, p, q, r]
    const [qw, qx, qy, qz] = this._quat;
    const [wp, wq, wr] = this._omegaBody;
    const qDotW = 0.5 * (-qx * wp - qy * wq - qz * wr);
    const qDotX = 0.5 * (qw * wp + qy * wr - qz * wq);
    const qDotY = 0.5 * (qw * wq - qx * wr + qz * wp);
    const qDotZ = 0.5 * (qw * wr + qx * wq - qy * wp);

    this._quat = normalizeQuat([
      qw + qDotW * dtSub,
      qx + qDotX * dtSub,
      qy + qDotY * dtSub,
      qz + qDotZ * dtSub,
    ]);

    // Linear kinematics
    const accNed = [
      fTotalNed[0] / P.massKg,
      fTotalNed[1] / P.massKg,
      fTotalNed[2] / P.massKg,
    ];
    this._accelNed = accNed;
    this._velNed = [
      this._velNed[0] + accNed[0] * dtSub,
      this._velNed[1] + accNed[1] * dtSub,
      this._velNed[2] + accNed[2] * dtSub,
    ];
    if (inGearContact && !this._lastFc.armed && fNormalUp > 0.2 * P.massKg * P.gravity) {
      if (Math.hypot(this._velNed[0], this._velNed[1]) < 0.015) {
        this._velNed[0] = 0;
        this._velNed[1] = 0;
      }
    }
    this._posNed = [
      this._posNed[0] + this._velNed[0] * dtSub,
      this._posNed[1] + this._velNed[1] * dtSub,
      this._posNed[2] + this._velNed[2] * dtSub,
    ];

    // Load factor (g-force along -Z body axis: specific non-gravitational lift + gear normal)
    const fSpecificNed = [
      fTotalNed[0],
      fTotalNed[1],
      fTotalNed[2] - P.massKg * P.gravity,
    ];
    const fSpecificBody = nedToBody(axes, fSpecificNed);
    this._gForce = -fSpecificBody[2] / (P.massKg * P.gravity);

    this._lastSurfaces = {
      leftAileron: ctrl.leftAileron,
      rightAileron: ctrl.rightAileron,
      leftTaileron: ctrl.leftTaileron,
      rightTaileron: ctrl.rightTaileron,
      throttle: ctrl.throttleOut,
      motor1ThrustN: thrustPerMotor,
      motor2ThrustN: thrustPerMotor,
      propRpm: Math.round(9500 * this._rotorRatio),
    };
    const nextUp = -this._posNed[2];
    const gearHit = contactFraction(up - P.gearHeightM, nextUp - P.gearHeightM);
    const halfSpan = P.wingspanM / 2;
    // The vertical projection of the span gives the lower of the two wingtips.
    const endAxes = quatToAxesNed(this._quat);
    const wingHit = contactFraction(up - halfSpan * Math.abs(axes.right[2]),
      nextUp - halfSpan * Math.abs(endAxes.right[2]));
    const bodyClearance = fuselageClearance(nextUp, endAxes);
    const bodyHit = this._landingArmed ? contactFraction(fuselageClearance(up, axes), bodyClearance) : Infinity;
    const newContact = !this._wasOnGround;
    const badAttitude = euler.pitchDeg < -18 || euler.pitchDeg > 55 || Math.abs(euler.rollDeg) > 45;
    const verticalSpeedAt = t => Math.max(0, -vUpBefore + t * (this._velNed[2] + vUpBefore));
    const gearCrash = Number.isFinite(gearHit) && ((badAttitude && (newContact || airspeed > 5)) ||
      verticalSpeedAt(gearHit) > (newContact ? 4.2 : 4.5));
    const fatalHit = Math.min(bodyHit, wingHit, gearCrash ? gearHit : Infinity);
    const building = buildingContact(startPos, this._posNed, axes, endAxes, P);
    if (Number.isFinite(fatalHit) || Number.isFinite(gearHit)) {
      const crash = Number.isFinite(fatalHit);
      const fraction = crash ? fatalHit : gearHit;
      const impactVz = verticalSpeedAt(fraction);
      if ((!building || fraction <= building.fraction) &&
          (crash || (newContact && this._landingArmed))) {
        const point = startPos.map((x, i) => x + fraction * (this._posNed[i] - x));
        this._landingEvent = {
          grade: crash ? 'crash' : impactVz > 1.8 ? 'hard' : 'soft',
          verticalSpeedMs: Number(impactVz.toFixed(3)),
          gForce: null, // filled by the contact-force samples below, if available
          centerlineOffsetM: Number(Math.abs(point[1]).toFixed(2)),
          onRunway: onPavedRunway(point[0], point[1]),
          timestampS: this._flightTimeS + fraction * dtSub,
        };
        this._landingArmed = false;
        if (crash) {
          this._crashReason = fatalHit === bodyHit ? 'Gövde zemine çarptı' : fatalHit === wingHit ? 'Kanat ucu zemine çarptı' :
            badAttitude ? 'Kontrolsüz çarpma (aşırı yatış veya yunuslama)' :
              `Sert çarpma (${impactVz.toFixed(1)} m/s dikey hız)`;
          this._impact = { kind: 'ground', north: point[0], east: point[1], up: 0 };
          this._stopAtImpact(startPos, startQuat, fraction, dtSub);
          return;
        }
      }
    }
    if (building) {
      const { fraction, ...contact } = building;
      this._impact = { kind: 'building', ...contact };
      this._crashReason = 'KIRIM · ' + building.buildingId + '. binaya çarpıldı';
      this._landingEvent = null;
      this._stopAtImpact(startPos, startQuat, fraction, dtSub);
      return;
    }
    // During ground roll a slow nose/tail scrape supports the aircraft.
    if (bodyClearance < 0) {
      const arm = endAxes.forward[2] > 0 ? 0.52 : -0.58;
      const pitchArm = -arm * endAxes.down[2], yawArm = arm * endAxes.right[2];
      const closing = this._velNed[2] + pitchArm * this._omegaBody[1] + yawArm * this._omegaBody[2];
      const impulse = Math.max(0, closing) / (1 / P.massKg + pitchArm**2 / P.iyy + yawArm**2 / P.izz);
      this._posNed[2] += bodyClearance;
      this._velNed[2] -= impulse / P.massKg;
      this._omegaBody[1] -= impulse * pitchArm / P.iyy;
      this._omegaBody[2] -= impulse * yawArm / P.izz;
    }
    this._wasOnGround = nextUp <= P.gearHeightM;
    this._flightTimeS += dtSub;
    if (inGearContact && this._landingEvent && this._flightTimeS - this._landingEvent.timestampS <= 0.15) {
      this._landingEvent.gForce = Math.max(this._landingEvent.gForce ?? 0, this._gForce);
    }
    // Limit strut compression only after the incoming impact velocity has been sampled.
    const compressionLimit = Math.min(0.08, P.gearHeightM);
    if (nextUp < P.gearHeightM - compressionLimit) {
      this._posNed[2] = -(P.gearHeightM - compressionLimit);
      if (this._velNed[2] > 0) this._velNed[2] = 0;
    }
  }

  _stopAtImpact(startPos, startQuat, fraction, dtSub) {
    this._crashed = true;
    this._rotorRatio = 0;
    this._posNed = startPos.map((x, i) => x + fraction * (this._posNed[i] - x));
    this._quat = normalizeQuat(startQuat.map((x, i) => x + fraction * (this._quat[i] - x)));
    this._velNed = [0, 0, 0];
    this._omegaBody = [0, 0, 0];
    this._accelNed = [0, 0, 0];
    Object.assign(this._lastSurfaces, { throttle: 0, motor1ThrustN: 0, motor2ThrustN: 0, propRpm: 0 });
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
    const onGround = this._impact?.kind === 'ground' || up <= P.gearHeightM + 1e-8;
    const airspeedMs = Math.hypot(u, v, w);
    const groundspeedMs = Math.hypot(this._velNed[0], this._velNed[1]);
    const verticalSpeedMs = -this._velNed[2];
    const aoaDeg = airflowAlpha(u, v, w, up <= P.gearHeightM) * RAD2DEG;
    const sideslipDeg = airspeedMs > 0.5 ? Math.asin(clamp(v / Math.max(airspeedMs, 0.25), -1, 1)) * RAD2DEG : 0;
    const onRunway = onPavedRunway(north, east);
    const inGroundEffect = up < P.wingspanM;

    const distanceFromPilotM = Math.hypot(
      north - PILOT_POS.north,
      east - PILOT_POS.east,
      up - PILOT_POS.up
    );

    const toPilotN = PILOT_POS.north - north;
    const toPilotE = PILOT_POS.east - east;
    const horizDist = Math.hypot(toPilotN, toPilotE);
    const fHoriz = Math.hypot(axes.forward[0], axes.forward[1]);
    let headingTowardPilot = false;
    if (groundspeedMs > 5 && horizDist > 0.5 && fHoriz > 0.05) {
      const dot = (axes.forward[0] * toPilotN + axes.forward[1] * toPilotE) / (fHoriz * horizDist);
      headingTowardPilot = dot > 0.4;
    }

    const upVecNed = [-axes.down[0], -axes.down[1], -axes.down[2]];

    // Real-time Energy-Maneuverability (E-M) & turn envelope telemetry
    // Time derivative of atan2(vEast, vNorth), in the ground reference frame.
    const [aN, aE, aD] = this._accelNed;
    const turnRateRadS = groundspeedMs > 0.05
      ? (this._velNed[0] * aE - this._velNed[1] * aN) / groundspeedMs ** 2 : 0;
    const turnRateDegS = turnRateRadS * RAD2DEG;
    const turnRadiusM = Math.abs(turnRateRadS) > 1e-8 ? groundspeedMs / Math.abs(turnRateRadS) : null;
    const specificEnergyM = Math.max(0, up) + (airspeedMs * airspeedMs) / (2 * P.gravity);
    // Non-gravitational force dotted with air-relative velocity, per unit weight.
    const specificExcessPowerMs = (aN * vRelNed[0] + aE * vRelNed[1] + (aD - P.gravity) * vRelNed[2]) / P.gravity;
    const cornerSpeedMs = this._perfStatic.cornerSpeedMs;
    const wingLoad = this._wingNormalN / (P.massKg * P.gravity);
    const clLimit = wingLoad >= 0 ? P.clMax : Math.min(1.05, P.clMax);
    const accelStallSpeedMs = P.stallSpeed1gMs * Math.sqrt(Math.abs(wingLoad) * P.clMax / clLimit);
    const stallMarginMs = airspeedMs - accelStallSpeedMs;

    this._cachedState = {
      pose: {
        north,
        east,
        up,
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
        verticalSpeedMs,
        aoaDeg,
        sideslipDeg,
        gForce: this._gForce,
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
      surfaces: { ...this._lastSurfaces },
      fc: { ...this._lastFc },
      status: {
        onGround,
        onRunway,
        inGroundEffect,
        stalled: this._stalled,
        stallAlphaDeg: P.stallAlphaDeg,
        stallSeverity: this._stallSeverity,
        wingDropDir: this._wingDropDir,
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
      surfaces: { ...s.surfaces },
      fc: { ...s.fc },
      status: {
        ...s.status,
        impact: s.status.impact ? { ...s.status.impact } : null,
        landingEvent: s.status.landingEvent ? { ...s.status.landingEvent } : null,
      },
    };
  }
}
