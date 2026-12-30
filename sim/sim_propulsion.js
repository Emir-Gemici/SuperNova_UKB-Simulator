/**
 * Multi-Layout Actuator-Disk, BEMT & Brushless Electromechanical Propulsion Model
 * Supports twin-wing tractor, single nose tractor, single aft pusher & twin pusher.
 * Pure ES Module — zero DOM / browser dependencies.
 */

import { MOTOR_LAYOUTS, computeLipoCellVoc, solveBrushlessPropPoint } from './sim_airframe_calc.js';

const NOMINAL_MAX_RPM = 9500;
const NOMINAL_WING_AREA_M2 = 0.35;
const NOMINAL_SPAN_M = 1.4;
const NOMINAL_PACK_VOLTAGE_V = 22.2;
// Fixed-wing UAV propellers (P/D ~ 0.70-0.85, cambered airfoil zero-lift offset, unload in flight)
// reach zero-thrust advance speed V_pitch ~ 1.75 * v_e0 above static momentum efflux velocity v_e0.
const MATCHED_PITCH_TO_EFFLUX = 1.75;
// UIUC / APC wind-tunnel BEMT dynamic thrust lapse exponent: T(J) ~ T_static * (1 - (V / V_pitch)^1.75).
const BEMT_ADVANCE_EXPONENT = 1.75;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothStep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function ownLookup(map, key, fallback = null) {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : fallback;
}

/** Active motor count derived from configured motorLayout (1 or 2). */
export function getMotorCount(p) {
  const layout = ownLookup(MOTOR_LAYOUTS, p?.motorLayout);
  if (layout) return layout.motorCount;
  return Number.isFinite(p?.motorCount) ? clamp(Math.round(p.motorCount), 1, 2) : 2;
}

/** Per-motor swept propeller disk area (m^2), exact in hardware mode or scaled from wing area. */
export function propellerDiskArea(p) {
  if (p?.propulsionMode === 'hardware') {
    const r = clamp(Number(p.propDiameterIn) || 11, 3, 36) * 0.0254 * 0.5;
    return Math.PI * r * r;
  }
  return 0.06 * ((Number(p?.wingAreaM2) || NOMINAL_WING_AREA_M2) / NOMINAL_WING_AREA_M2);
}

function inducedVel(thrust, uPos, rhoDisk) {
  return 0.5 * (-uPos + Math.sqrt(uPos * uPos + (2 * Math.max(0, thrust)) / rhoDisk));
}

// Single-entry cache for hardware fullPitchSpeed(p) — avoids re-solving 28-iter bisection at 960 Hz.
let _hwPitchCache = null;

/**
 * Full-throttle pitch speed (m/s) where geometric blade advance yields zero net thrust.
 * Hardware mode solves the coupled LiPo-ESC-brushless-prop equilibrium directly.
 */
export function fullPitchSpeed(p) {
  if (p?.propulsionMode === 'hardware') {
    const mc = getMotorCount(p);
    const vCruise = p.cruiseSpeedMs || 25;
    const c = _hwPitchCache;
    if (
      c &&
      c.mc === mc &&
      c.vCruise === vCruise &&
      c.calibration === p.calibrationSummary &&
      c.rho === p.rho &&
      c.cells === p.batteryCellsS &&
      c.mAh === p.batteryCapacityMah &&
      c.kv === p.motorKv &&
      c.rm === p.motorRmOhm &&
      c.escMax === p.escMaxCurrentA &&
      c.dIn === p.propDiameterIn &&
      c.pIn === (p.propPitchInHw ?? p.propPitchIn) &&
      c.blades === p.propBlades &&
      c.tempC === p.airTempC
    ) {
      return c.val;
    }
    const pt = solveBrushlessPropPoint(p, 1, vCruise, p.rho, mc);
    const val = Math.max(5, pt.zeroThrustSpeedMs || 40);
    _hwPitchCache = {
      mc,
      vCruise,
      calibration: p.calibrationSummary,
      rho: p.rho,
      cells: p.batteryCellsS,
      mAh: p.batteryCapacityMah,
      kv: p.motorKv,
      rm: p.motorRmOhm,
      escMax: p.escMaxCurrentA,
      dIn: p.propDiameterIn,
      pIn: p.propPitchInHw ?? p.propPitchIn,
      blades: p.propBlades,
      tempC: p.airTempC,
      val,
    };
    return val;
  }
  if (p.propPitchIn > 0) {
    return (p.propPitchIn * 0.0254 * p.propMaxRpm) / 60;
  }
  const rpmRatio = p.propMaxRpm / NOMINAL_MAX_RPM;
  const vCruisePitch = 1.76 * p.cruiseSpeedMs * rpmRatio;
  const vStaticEfflux = Math.sqrt((2 * p.maxThrustPerMotorN) / (p.rho * propellerDiskArea(p)));
  const vMatchedPitch = MATCHED_PITCH_TO_EFFLUX * vStaticEfflux * rpmRatio;
  return Math.max(vCruisePitch, vMatchedPitch);
}

/** Single-motor dynamic thrust (N) vs rotor speed ratio and axial forward airspeed. */
export function motorThrust(p, rotorRatio, forwardSpeed) {
  if (rotorRatio <= 0) return 0;
  if (p?.propulsionMode === 'hardware') {
    return solveBrushlessPropPoint(p, rotorRatio, forwardSpeed, p.rho, getMotorCount(p)).thrustPerMotorN;
  }
  const vPitch = Math.max(fullPitchSpeed(p) * rotorRatio, 1e-6);
  const advance = Math.max(0, forwardSpeed) / vPitch;
  if (advance >= 1) return 0;
  const loading = 1 - advance ** BEMT_ADVANCE_EXPONENT;
  return p.maxThrustPerMotorN * rotorRatio * rotorRatio * loading;
}

/**
 * Evaluate single or twin motor thrust, slipstream distribution, windmilling drag,
 * single-prop torque/P-factor/spiralling slipstream, gyroscopic precession, and power draw.
 */
export function evaluatePropulsion(
  p,
  ratioL,
  ratioR,
  forwardSpeed,
  factors = [1, 1],
  omegaBody = [0, 0, 0],
  alphaRad = 0,
  propOpts = null
) {
  const layoutId = ownLookup(MOTOR_LAYOUTS, p?.motorLayout) ? p.motorLayout : 'twin_wing';
  const motorCount = getMotorCount(p);
  const hwMode = p?.propulsionMode === 'hardware';
  const allowBurst = Boolean(propOpts?.allowBurst);
  const escThermalScale = propOpts?.escThermalScale || [1, 1];
  const brokenProps = propOpts?.brokenProps || [false, false];
  const batterySoc = Number.isFinite(propOpts?.batterySoc) ? clamp(propOpts.batterySoc, 0, 1) : null;
  const batteryDepleted = Boolean(propOpts?.batteryDepleted);
  const lvcScale = Number.isFinite(propOpts?.lvcScale) ? clamp(propOpts.lvcScale, 0, 1) : 1;
  const throttleCut = Boolean(propOpts?.throttleCut);
  const cellVocV = batterySoc !== null ? computeLipoCellVoc(batterySoc) : 3.85;
  const rBattScale = batterySoc !== null && batterySoc < 0.2
    ? 1 + 0.8 * ((0.2 - batterySoc) / 0.2) ** 2
    : 1.0;

  let scaleL = Number.isFinite(escThermalScale[0]) ? clamp(escThermalScale[0], 0, 1) : 1;
  let scaleR = Number.isFinite(escThermalScale[1]) ? clamp(escThermalScale[1], 0, 1) : 1;
  scaleL *= lvcScale;
  scaleR *= lvcScale;
  const fL = factors[0] ?? 1;
  const fR = motorCount === 1 ? 0 : (factors[1] ?? 1);
  const manScaleL = hwMode ? 1 : lvcScale;
  const manScaleR = hwMode ? 1 : lvcScale;
  const effRatioL = !batteryDepleted && fL > 0 && scaleL > 0.001 ? clamp(ratioL * manScaleL, 0, 1) : 0;
  const effRatioR = !batteryDepleted && motorCount === 2 && fR > 0 && scaleR > 0.001 ? clamp(ratioR * manScaleR, 0, 1) : 0;

  const disk = propellerDiskArea(p);
  const rhoDisk = p.rho * disk;
  const uPos = Math.max(0, forwardSpeed);
  const propDiamM = clamp(Number(p?.propDiameterIn) || 11, 3, 36) * 0.0254;

  let left = 0;
  let right = 0;
  let powerW = 0;
  let currentA = 0;
  const cells = clamp(Number(p?.batteryCellsS) || 6, 2, 14);
  const pilotRealism = Boolean(propOpts?.pilotRealism);
  let packVoltageV = Number.isFinite(propOpts?.vocPackV) ? propOpts.vocPackV : cells * cellVocV;
  let propEfficiency = 0;
  let escLimited = false;
  let tipMach = 0;
  let rpmL = 0;
  let rpmR = 0;
  let torqueL = 0;
  let torqueR = 0;
  let motorCurrentL = 0;
  let motorCurrentR = 0;
  let rawCurrentL = 0;
  let rawCurrentR = 0;
  let escOverloaded = false;
  const blades = clamp(Math.round(Number(p?.propBlades) || 2), 2, 4);
  const dynRotors = pilotRealism ? propOpts?.dynamicRotors : null;

  const capacityMah = clamp(Number(p?.batteryCapacityMah) || 6000, 500, 40000);
  const packResistance = Number.isFinite(propOpts?.rBattOhm)
    ? propOpts.rBattOhm
    : cells * 0.004 * (5000 / capacityMah) * rBattScale;

  if (hwMode && dynRotors) {
    const { ptL, ptR } = dynRotors;
    left = ptL ? fL * ptL.thrustPerMotorN : 0;
    right = ptR ? fR * ptR.thrustPerMotorN : 0;
    rpmL = ptL ? ptL.rpm : 0;
    rpmR = ptR ? ptR.rpm : 0;
    torqueL = ptL ? ptL.qProp : 0;
    torqueR = ptR ? ptR.qProp : 0;
    if (throttleCut || batteryDepleted) {
      currentA = 0;
      powerW = 0;
    } else {
      motorCurrentL = ptL ? ptL.currentPerMotorA : 0;
      motorCurrentR = ptR ? ptR.currentPerMotorA : 0;
      rawCurrentL = ptL ? ptL.rawCurrentPerMotorA : 0;
      rawCurrentR = ptR ? ptR.rawCurrentPerMotorA : 0;
      currentA = (ptL ? ptL.packCurrentPerMotorA : 0) + (ptR ? ptR.packCurrentPerMotorA : 0);
      powerW = packVoltageV * currentA;
      propEfficiency = Math.max(ptL?.propEfficiency ?? 0, ptR?.propEfficiency ?? 0);
      escLimited = Boolean(ptL?.escLimited || ptR?.escLimited);
      escOverloaded = Boolean(ptL?.escOverloaded || ptR?.escOverloaded);
    }
    tipMach = Math.max(ptL?.tipMach ?? 0, ptR?.tipMach ?? 0);
  } else if (hwMode) {
    const activeCount = Math.max(1, (effRatioL > 0.001 ? 1 : 0) + (effRatioR > 0.001 ? 1 : 0));
    const optsL = allowBurst || scaleL < 0.999 || batterySoc !== null
      ? { allowBurst, escThermalScale: scaleL, cellVocV, rBattScale }
      : null;
    const optsR = allowBurst || scaleR < 0.999 || batterySoc !== null
      ? { allowBurst, escThermalScale: scaleR, cellVocV, rBattScale }
      : null;
    const ptL = effRatioL > 0.001 ? solveBrushlessPropPoint(p, effRatioL, forwardSpeed, p.rho, activeCount, optsL) : null;
    const sameSide = effRatioR > 0.001 && effRatioR === effRatioL && scaleR === scaleL;
    const ptR = sameSide
      ? ptL
      : effRatioR > 0.001
        ? solveBrushlessPropPoint(p, effRatioR, forwardSpeed, p.rho, activeCount, optsR)
        : null;
    left = ptL ? fL * ptL.thrustPerMotorN : 0;
    right = ptR ? fR * ptR.thrustPerMotorN : 0;
    rpmL = ptL ? ptL.rpm : 0;
    rpmR = ptR ? ptR.rpm : 0;
    torqueL = ptL ? ptL.propTorqueNm : 0;
    torqueR = ptR ? ptR.propTorqueNm : 0;
    if (throttleCut || batteryDepleted) {
      currentA = 0;
      powerW = 0;
      packVoltageV = cells * cellVocV;
    } else {
      motorCurrentL = ptL ? ptL.currentPerMotorA : 0;
      motorCurrentR = ptR ? ptR.currentPerMotorA : 0;
      rawCurrentL = ptL ? ptL.rawCurrentPerMotorA : 0;
      rawCurrentR = ptR ? ptR.rawCurrentPerMotorA : 0;
      currentA = ((ptL?.packCurrentA ?? 0) + (ptR?.packCurrentA ?? 0)) / activeCount;
      packVoltageV = Math.max(2.8 * cells, cells * cellVocV - currentA * packResistance);
      powerW = packVoltageV * currentA;
      propEfficiency = Math.max(ptL?.propEfficiency ?? 0, ptR?.propEfficiency ?? 0);
      escLimited = Boolean(ptL?.escLimited || ptR?.escLimited);
      escOverloaded = Boolean(ptL?.escOverloaded || ptR?.escOverloaded);
    }
    tipMach = Math.max(ptL?.tipMach ?? 0, ptR?.tipMach ?? 0);
  } else {
    left = fL * motorThrust(p, effRatioL, forwardSpeed);
    right = fR * motorThrust(p, effRatioR, forwardSpeed);
    rpmL = effRatioL * p.propMaxRpm;
    rpmR = effRatioR * p.propMaxRpm;
    const slipApproxL = inducedVel(left, uPos, rhoDisk);
    const slipApproxR = inducedVel(right, uPos, rhoDisk);
    if (throttleCut || batteryDepleted || (effRatioL <= 0.001 && effRatioR <= 0.001)) {
      powerW = 0;
      currentA = 0;
      packVoltageV = cells * cellVocV;
    } else {
      const shaftW = left * (uPos + slipApproxL) + right * (uPos + slipApproxR);
      const profileW = (effRatioL ** 3 + effRatioR ** 3) * 0.08 * p.maxThrustPerMotorN * 12;
      powerW = shaftW / 0.74 + profileW;
      const vNoLoad = cells * cellVocV;
      packVoltageV = vNoLoad;
      for (let iter = 0; iter < 4; iter++) {
        currentA = powerW / Math.max(6, packVoltageV);
        packVoltageV = Math.max(2.8 * cells, vNoLoad - currentA * packResistance);
      }
      currentA = powerW / Math.max(6, packVoltageV);
      const activeSum = (effRatioL > 0.001 ? effRatioL : 0) + (effRatioR > 0.001 ? effRatioR : 0);
      if (activeSum > 1e-4) {
        motorCurrentL = effRatioL > 0.001 ? currentA * (effRatioL / activeSum) : 0;
        motorCurrentR = effRatioR > 0.001 ? currentA * (effRatioR / activeSum) : 0;
      }
    }
    const nRevL = Math.max(10, rpmL / 60);
    const nRevR = Math.max(10, rpmR / 60);
    torqueL = left > 0 ? (left * (uPos + slipApproxL + 6)) / (2 * Math.PI * nRevL * 0.65) : 0;
    torqueR = right > 0 ? (right * (uPos + slipApproxR + 6)) / (2 * Math.PI * nRevR * 0.65) : 0;
  }

  let vPitchLazy = null;
  const getVPitch = () => (vPitchLazy === null ? (vPitchLazy = fullPitchSpeed(p)) : vPitchLazy);
  const evalWindmill = (ratio, pt) => {
    if (pilotRealism) {
      if (pt) {
        if (pt.windmillingDragN > 0) return pt.windmillingDragN;
        if (pt.rpm >= 80) return 0; // Active BEMT rotor is producing zero/positive thrust, not windmilling
      }
      const cdDisk = 0.085 * (blades / 2);
      if (ratio <= 0.001 && (!pt || pt.rpm < 80)) return 0.5 * rhoDisk * cdDisk * uPos * uPos;
    }
    const stopped = 0.5 * rhoDisk * 0.016 * uPos * uPos;
    if (ratio <= 0) return stopped;
    const excess = Math.max(0, forwardSpeed - getVPitch() * ratio);
    const blend = smoothStep(0, 0.1, ratio);
    return 0.5 * rhoDisk * (0.016 + 0.035 * blend) * excess * excess;
  };
  const dragL = evalWindmill(effRatioL, dynRotors?.ptL) + (brokenProps[0] ? 0.5 * rhoDisk * 0.025 * uPos * uPos : 0);
  const dragR = motorCount === 2
    ? evalWindmill(effRatioR, dynRotors?.ptR) + (brokenProps[1] ? 0.5 * rhoDisk * 0.025 * uPos * uPos : 0)
    : 0;
  const drag = dragL + dragR;

  let slipstreamL = 0;
  let slipstreamR = 0;
  let slipstreamCenter = 0;
  let yawMomentNm = 0;
  let rollTorqueNm = 0;
  let pitchMomentNm = 0;

  if (motorCount === 1) {
    const thrust = left;
    const isPusher = layoutId === 'single_pusher';
    slipstreamCenter = isPusher ? 0 : inducedVel(thrust, uPos, rhoDisk);
    // Single-prop reaction roll torque, P-factor & spiralling tail slipstream (tractor pulls left)
    rollTorqueNm = (isPusher ? 0.85 : -1.0) * torqueL;
    const spinSign = isPusher ? -1 : 1;
    const pFactorYaw = -0.085 * spinSign * thrust * propDiamM * Math.sin(alphaRad);
    const spiralFactor = !isPusher && p?.tailType !== 'flying_wing'
      ? -0.032 * thrust * p.wingspanM * Math.max(0.25, 1 - uPos / 35)
      : 0;
    yawMomentNm = pFactorYaw + spiralFactor;
    pitchMomentNm = isPusher ? -thrust * 0.035 : thrust * 0.01;
  } else {
    const isTwinPusher = layoutId === 'twin_pusher';
    slipstreamL = isTwinPusher ? 0 : inducedVel(left, uPos, rhoDisk);
    slipstreamR = isTwinPusher ? 0 : inducedVel(right, uPos, rhoDisk);
    const yawArm = pilotRealism ? 0.20 * p.wingspanM : 0.24 * p.wingspanM;
    yawMomentNm = (left - right + dragR - dragL) * yawArm;
    rollTorqueNm = -(torqueL - torqueR);
    if (isTwinPusher) {
      pitchMomentNm = -(left + right) * 0.025;
    } else if (pilotRealism) {
      // High/mid/low-wing twin thrust vertical offset about CG with ~2 deg factory downthrust
      const mountY = p?.wingMount === 'high' ? 0.040 : p?.wingMount === 'low' ? -0.032 : 0.0;
      const dihRad = clamp(Number(p?.wingDihedralDeg) || 0, -5, 20) * (Math.PI / 180);
      const latY = 0.28 * (p.wingspanM / NOMINAL_SPAN_M);
      const upOff = mountY + 0.022 * Math.cos(dihRad) + latY * Math.sin(dihRad);
      pitchMomentNm = (left + right) * (-upOff * 0.65);
    } else {
      pitchMomentNm = 0;
    }
  }

  // Gyroscopic precession (+h_prop x omega = [0, -hx*r, +hx*q] on RHS of Euler equations)
  const propDIn = clamp(Number(p?.propDiameterIn) || 11, 3, 36);
  const iProp = 0.00010 * (propDIn / 11) ** 4.5 * (blades / 2);
  const netSpinRadS = (((rpmL - rpmR) * 2 * Math.PI) / 60);
  const hx = iProp * netSpinRadS;
  const gyroTorqueBody = [0, -hx * omegaBody[2], hx * omegaBody[1]];

  return {
    left,
    right,
    totalThrust: left + right,
    drag,
    slipstreamL,
    slipstreamR,
    slipstreamCenter,
    yawMomentNm,
    rollTorqueNm,
    pitchMomentNm,
    gyroTorqueBody,
    powerW,
    currentA,
    packVoltageV,
    propEfficiency,
    escLimited,
    escOverloaded,
    motorCurrentL,
    motorCurrentR,
    rawCurrentL,
    rawCurrentR,
    tipMach,
    rpmL,
    rpmR,
    motorCount,
  };
}

/** Backward-compatible alias preserved for existing tests and consumers. */
export const evaluateTwinPropulsion = evaluatePropulsion;

/** Bisection trim solver for 1g steady level flight at target airspeed (m/s). */
export function solveCruiseTrimThrottle(p, airspeedMs = p.cruiseSpeedMs) {
  const v = Math.max(1, airspeedMs);
  const qS = 0.5 * p.rho * v * v * p.wingAreaM2;
  const weightN = (p.totalMassKg ?? p.massKg) * p.gravity;
  const aspectRatio = (p.wingspanM * p.wingspanM) / p.wingAreaM2;
  const k = 1 / (Math.PI * aspectRatio * p.oswaldE);
  const cl = weightN / Math.max(qS, 1e-6);
  const dragReq = qS * (p.cd0 + k * cl * cl);
  const count = getMotorCount(p);

  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = 0.5 * (lo + hi);
    const ratio = mid ** 0.75;
    if (count * motorThrust(p, ratio, v) >= dragReq) hi = mid;
    else lo = mid;
  }
  return clamp(hi, 0, 1);
}
