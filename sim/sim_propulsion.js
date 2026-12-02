/**
 * Twin-Motor Actuator-Disk & Advance-Ratio Propulsion Model
 * Pure ES Module — zero DOM / browser dependencies.
 */

const NOMINAL_MAX_RPM = 9500;
const NOMINAL_WING_AREA_M2 = 0.35;
const NOMINAL_SPAN_M = 1.4;
const NOMINAL_PACK_VOLTAGE_V = 22.2;
// Fixed-wing UAV propellers (P/D ~ 0.70-0.85, cambered airfoil zero-lift offset, unload in flight)
// reach zero-thrust advance speed V_pitch ~ 1.75 * v_e0 above static momentum efflux velocity v_e0.
const MATCHED_PITCH_TO_EFFLUX = 1.75;
// UIUC / APC wind-tunnel BEMT dynamic thrust lapse exponent: T(J) ~ T_static * (1 - (V / V_pitch)^1.75).
const BEMT_ADVANCE_EXPONENT = 1.75;

function smoothStep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Per-motor swept propeller disk area (m^2), scaled with airframe wing area. */
export function propellerDiskArea(p) {
  return 0.06 * (p.wingAreaM2 / NOMINAL_WING_AREA_M2);
}

/**
 * Full-throttle pitch speed (m/s) where geometric blade advance yields zero net thrust.
 * Automatic mode (`propPitchIn === 0`) scales matched pitch speed consistently with
 * Rankine-Froude static actuator-disk efflux so thrust upgrades translate into airspeed.
 */
export function fullPitchSpeed(p) {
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
  const vPitch = Math.max(fullPitchSpeed(p) * rotorRatio, 1e-6);
  const advance = Math.max(0, forwardSpeed) / vPitch;
  if (advance >= 1) return 0;
  const loading = 1 - advance ** BEMT_ADVANCE_EXPONENT;
  return p.maxThrustPerMotorN * rotorRatio * rotorRatio * loading;
}

/**
 * Evaluate independent left/right motor thrust, actuator-disk induced slipstream,
 * windmilling drag past pitch speed, differential yaw moment, counter-rotating
 * gyroscopic precession torque, and electrical power/current draw.
 */
export function evaluateTwinPropulsion(p, ratioL, ratioR, forwardSpeed, factors = [1, 1], omegaBody = [0, 0, 0]) {
  const fL = factors[0] ?? 1;
  const fR = factors[1] ?? 1;
  const left = fL * motorThrust(p, ratioL, forwardSpeed);
  const right = fR * motorThrust(p, ratioR, forwardSpeed);
  const vPitch = fullPitchSpeed(p);
  const disk = propellerDiskArea(p);
  const uPos = Math.max(0, forwardSpeed);

  const inducedVel = thrust => 0.5 * (-uPos + Math.sqrt(uPos * uPos + (2 * Math.max(0, thrust)) / (p.rho * disk)));
  const slipstreamL = inducedVel(left);
  const slipstreamR = inducedVel(right);

  const windmillDrag = ratio => {
    if (ratio <= 0) return 0;
    const excess = Math.max(0, forwardSpeed - vPitch * ratio);
    return 0.5 * p.rho * disk * 0.035 * excess * excess * smoothStep(0, 0.1, ratio);
  };
  const drag = windmillDrag(ratioL) + windmillDrag(ratioR);

  const yawMomentNm = (left - right) * (0.24 * p.wingspanM);

  // Counter-rotating props (+omega_x left, -omega_x right) cancel at equal RPM and
  // induce realistic gyroscopic precession (-h_prop x omega) on asymmetric failure.
  const iProp = 0.00018 * (p.wingspanM / NOMINAL_SPAN_M) ** 2;
  const netSpinRadS = ((ratioL - ratioR) * p.propMaxRpm * 2 * Math.PI) / 60;
  const hx = iProp * netSpinRadS;
  const gyroTorqueBody = [0, hx * omegaBody[2], -hx * omegaBody[1]];

  const shaftW = left * (uPos + slipstreamL) + right * (uPos + slipstreamR);
  const profileW = (ratioL ** 3 + ratioR ** 3) * 0.08 * p.maxThrustPerMotorN * 12;
  const powerW = shaftW / 0.74 + profileW;
  const currentA = powerW / NOMINAL_PACK_VOLTAGE_V;

  return {
    left,
    right,
    totalThrust: left + right,
    drag,
    slipstreamL,
    slipstreamR,
    yawMomentNm,
    gyroTorqueBody,
    powerW,
    currentA,
  };
}

/** Bisection trim solver for 1g steady level flight at target airspeed (m/s). */
export function solveCruiseTrimThrottle(p, airspeedMs = p.cruiseSpeedMs) {
  const v = Math.max(1, airspeedMs);
  const qS = 0.5 * p.rho * v * v * p.wingAreaM2;
  const weightN = p.massKg * p.gravity;
  const aspectRatio = (p.wingspanM * p.wingspanM) / p.wingAreaM2;
  const k = 1 / (Math.PI * aspectRatio * p.oswaldE);
  const cl = weightN / Math.max(qS, 1e-6);
  const dragReq = qS * (p.cd0 + k * cl * cl);

  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = 0.5 * (lo + hi);
    const ratio = mid ** 0.75;
    if (2 * motorThrust(p, ratio, v) >= dragReq) hi = mid;
    else lo = mid;
  }
  return Math.max(0, Math.min(1, hi));
}
