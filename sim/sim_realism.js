/**
 * Pilot-Training Realism Subsystems for SuperNova 3D UAV Simulator
 * Pure ES Module — zero DOM / browser dependencies.
 *
 * Implements:
 * - Component-buildup Moments of Inertia (Ixx, Iyy, Izz, Ixz)
 * - Low-Reynolds-Number & Surface-Roughness Aero Corrections (UIUC/NACA range 2e5-6e5)
 * - 50 Hz Servo PWM ZOH, First-Order Lag, Slew Limit & High-q Hinge Blowback
 * - Deterministic 1000 Hz Virtual MPU6050 (5 Hz 2nd-order DLPF, ±250 dps clip, noise) + 6-DOF Madgwick AHRS
 * - 20 ms SBUS RC Latency & 100 ms COMMS_TIME_OUT_PERIOD Buffer
 * - Electro-Thermal 1-RC Thevenin LiPo Battery Model + Arrhenius IR + Peukert + Voltage-Sag ESC LVC
 * - Per-Motor Copper Winding Thermal ODE & Dynamic Prop+Rotor Spin-Up Inertia ODE
 */

import {
  AIRFOIL_LIBRARY,
  FUSELAGE_TYPES,
  MOTOR_LAYOUTS,
  SURFACE_FINISHES,
  TAIL_TYPES,
  WING_PLANFORMS,
  computeLipoCellVoc,
  evalPropAerodynamics,
  motorNoLoadCurrentA,
} from './sim_airframe_calc.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const KINEMATIC_VISCOSITY_AIR = 1.48e-5;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function ownLookup(map, key, fallback) {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : fallback;
}

/**
 * Deterministic LCG pseudo-random generator producing zero-mean approximate Gaussian noise.
 * Ensures seeded repeatability across physics tests & telemetry replay.
 */
export function createDeterministicNoise(seed = 0x51A79001) {
  let state = seed >>> 0;
  const nextUniform = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state + 0.5) / 4294967296;
  };
  return {
    reset(nextSeed = seed) {
      state = nextSeed >>> 0;
    },
    normal() {
      const u1 = Math.max(1e-7, nextUniform());
      const u2 = nextUniform();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    },
  };
}

/**
 * Compute realistic rigid-body moments of inertia (Ixx, Iyy, Izz, Ixz) in kg*m^2
 * by summing central fuselage/battery, spanwise wing, twin/single motors, tail empennage,
 * and compact CG payload contributions.
 */
export function computeComponentInertia(p, hubs = null) {
  const emptyMassKg = clamp(Number(p?.massKg) || 5.5, 0.25, 80);
  const payloadMassKg = clamp(Number(p?.payloadMassKg) || 0, 0, 40);
  const b = clamp(Number(p?.wingspanM) || 1.4, 0.4, 8);
  const c = clamp(Number(p?.meanChordM) || 0.25, 0.08, 1.5);
  const S = clamp(Number(p?.wingAreaM2) || (b * c), 0.05, 10);
  const planMeta = ownLookup(WING_PLANFORMS, p?.wingPlanform, WING_PLANFORMS.rectangular);
  const tailMeta = ownLookup(TAIL_TYPES, p?.tailType, TAIL_TYPES.v_tail);
  const fuseMeta = ownLookup(FUSELAGE_TYPES, p?.fuselageType, FUSELAGE_TYPES.streamlined);
  const finishMeta = ownLookup(SURFACE_FINISHES, p?.surfaceFinish, SURFACE_FINISHES.eps_foam);
  const tailArmRatio = clamp(Number.isFinite(p?.tailArmRatio) ? p.tailArmRatio : 1.0, 0.70, 1.45);
  const spanScale = b / 1.4;
  const chordScale = c / 0.25;
  const dihRad = clamp(Number(p?.wingDihedralDeg) || 0, -5, 20) * DEG2RAD;
  const mountZ = p?.wingMount === 'high' ? -0.040 : p?.wingMount === 'low' ? 0.032 : 0.0;

  // Empty airframe mass allocation calibrated to 5.5 kg foam/composite UAVs
  const wingFinishMassFactor = clamp(finishMeta.frictionScale * 0.9, 0.85, 1.15);
  const wingFrac = clamp(0.18 * (S / 0.35) * (5.5 / emptyMassKg) * wingFinishMassFactor, 0.10, 0.32);
  const tailFrac = tailMeta.id === 'flying_wing' ? 0.015 : 0.065;
  const motorCount = ownLookup(MOTOR_LAYOUTS, p?.motorLayout, MOTOR_LAYOUTS.twin_wing).motorCount;
  const motorFrac = clamp(0.042 * motorCount * (5.5 / emptyMassKg), 0.03, 0.14);
  const fuseFrac = Math.max(0.45, 1.0 - wingFrac - tailFrac - motorFrac);

  const mWing = emptyMassKg * wingFrac;
  const mTail = emptyMassKg * tailFrac;
  const mMotorTotal = emptyMassKg * motorFrac;
  const mFuse = emptyMassKg * fuseFrac;

  // 1) Wing distributed spanwise inertia (accounting for planform & dihedral z-raise)
  const ixxWing = mWing * ((b * b) / 12) * clamp(planMeta.ixxScale || 1.0, 0.75, 1.15) * Math.cos(dihRad) ** 2;
  const iyyWing = mWing * ((c * c) / 12 + mountZ * mountZ);
  const izzWing = ixxWing + mWing * ((c * c) / 12);

  // 2) Fuselage + concentrated central battery/avionics + foam shell inertia
  const fuseLen = (0.72 + 0.15 * chordScale) * clamp(spanScale, 0.6, 2.5);
  const fuseRad = 0.072 * clamp(Math.sqrt(spanScale * chordScale), 0.6, 2.2) * (fuseMeta.inertiaScale || 1.0);
  const kyFuse = 0.19 * fuseLen; // lumped core (LiPo + FC near CG) + hollow fuselage shell
  const ixxFuse = mFuse * (fuseRad * fuseRad * 0.85);
  const iyyFuse = mFuse * (kyFuse * kyFuse + fuseRad * fuseRad * 0.4);
  const izzFuse = mFuse * (kyFuse * kyFuse + fuseRad * fuseRad * 0.4);

  // 3) Empennage / V-tail at tailArm behind CG & above fuselage centerline (creates positive Ixz)
  const tailArm = 0.50 * Math.sqrt(spanScale * chordScale) * tailMeta.tailArmScale * tailArmRatio;
  const tailHeightZ = tailMeta.id === 'flying_wing' ? 0.02 : -0.14 * clamp(spanScale, 0.6, 2.5);
  const ixxTail = mTail * 0.012 * spanScale * spanScale;
  const iyyTail = mTail * (tailArm * tailArm + tailHeightZ * tailHeightZ);
  const izzTail = mTail * (tailArm * tailArm + 0.010 * spanScale * spanScale);
  const ixzTail = mTail * (-tailArm) * tailHeightZ; // (+) because x_t < 0 and z_t < 0

  // 4) Motor pods at exact geometric hubs
  let ixxMot = 0;
  let iyyMot = 0;
  let izzMot = 0;
  let ixzMot = 0;
  if (Array.isArray(hubs) && hubs.length > 0) {
    const mEach = mMotorTotal / hubs.length;
    for (const h of hubs) {
      const [hx, hy, hz] = h.posBody;
      ixxMot += mEach * (hy * hy + hz * hz);
      iyyMot += mEach * (hx * hx + hz * hz);
      izzMot += mEach * (hx * hx + hy * hy);
      ixzMot += mEach * hx * hz;
    }
  } else {
    const yMot = motorCount === 2 ? 0.28 * spanScale : 0;
    const xMot = motorCount === 1 ? 0.45 * spanScale : 0.21 * spanScale;
    const zMot = mountZ - Math.abs(yMot) * Math.sin(dihRad);
    ixxMot = mMotorTotal * (yMot * yMot + zMot * zMot);
    iyyMot = mMotorTotal * (xMot * xMot + zMot * zMot);
    izzMot = mMotorTotal * (xMot * xMot + yMot * yMot);
    ixzMot = mMotorTotal * xMot * zMot;
  }

  // 5) Compact payload carried close to CG
  const rPay = 0.075 * clamp(spanScale, 0.6, 2.2);
  const iPay = payloadMassKg * rPay * rPay;

  // Baseline central vertical battery/electronics slight positive Ixz asymmetry
  const ixzFuse = mFuse * 0.0028 * spanScale;

  const ixx = Math.max(0.01, ixxWing + ixxFuse + ixxTail + ixxMot + iPay);
  const iyy = Math.max(0.01, iyyWing + iyyFuse + iyyTail + iyyMot + iPay * 1.15);
  const izz = Math.max(0.015, izzWing + izzFuse + izzTail + izzMot + iPay * 1.15);
  const maxSafeIxz = 0.25 * Math.sqrt(ixx * izz);
  const ixz = clamp(ixzTail + ixzMot + ixzFuse, -maxSafeIxz, maxSafeIxz);

  return { ixx, iyy, izz, ixz };
}

/**
 * Low-Reynolds-number (UIUC 2e5–6e5) and EPS/EPO surface-roughness adjustments
 * for realistic 3D finite-wing CLmax, stall alpha, lift slope, and skin-friction CD0.
 */
export function computeLowReAeroAdjust(p, rho = 1.225, opts = null) {
  const finishMeta = ownLookup(SURFACE_FINISHES, p?.surfaceFinish, SURFACE_FINISHES.eps_foam);
  const airfoil = ownLookup(AIRFOIL_LIBRARY, p?.airfoilType, AIRFOIL_LIBRARY.naca_4412);
  const massKg = p?.totalMassKg ?? p?.massKg ?? 5.5;
  const gravity = p?.gravity ?? 9.80665;
  const S = Math.max(0.05, p?.wingAreaM2 ?? 0.35);
  const mac = Math.max(0.08, p?.meanChordM ?? 0.25);

  const clMaxBase = p?.clMax ?? airfoil.clMax;
  const vStallApprox = Math.sqrt((2 * massKg * gravity) / Math.max(0.1, rho * S * Math.max(0.5, clMaxBase)));
  const reStall = clamp((vStallApprox * mac) / KINEMATIC_VISCOSITY_AIR, 4e4, 5e6);

  const finishAlreadyApplied = Boolean(opts?.finishAlreadyApplied);
  const reLoss = (finishAlreadyApplied ? 0.055 : 0.095) * clamp(Math.log10(1e6 / reStall), 0, 1.4);
  const roughClFactor = finishAlreadyApplied
    ? (finishMeta.id === 'eps_foam' ? 0.975 : finishMeta.id === 'epo_foam' ? 0.985 : 1.0)
    : (finishMeta.id === 'eps_foam'
      ? 0.945
      : finishMeta.id === 'epo_foam'
        ? 0.965
        : finishMeta.id === 'composite_smooth'
          ? 1.00
          : 0.985);
  const clMax = clamp(clMaxBase * (1 - reLoss) * roughClFactor, 0.72, clMaxBase);
  const clAlphaScale = clamp((1 - 0.045 * clamp(Math.log10(1e6 / reStall), 0, 1.4)) * (0.96 + 0.04 * (2 - roughClFactor)), 0.85, 1.02);
  const clAlpha = clamp((p?.clAlpha ?? 4.4) * clAlphaScale, 2.2, 6.5);
  const stallDeltaDeg = finishAlreadyApplied
    ? (finishMeta.id === 'eps_foam' ? -0.8 : -0.4)
    : (finishMeta.id === 'eps_foam' ? -1.4 : finishMeta.id === 'epo_foam' ? -0.9 : -0.3);
  const stallAlphaDeg = clamp((p?.stallAlphaDeg ?? 15.5) + stallDeltaDeg, 9.0, 25.0);

  // Low-Re skin friction correction (without double-counting EPS finish drag when auto-derived)
  const reCruise = clamp(((p?.cruiseSpeedMs ?? 25) * mac) / KINEMATIC_VISCOSITY_AIR, 6e4, 6e6);
  const cfRatio = clamp((0.455 / Math.pow(Math.log10(reCruise), 2.58)) / (0.455 / Math.pow(Math.log10(5e5), 2.58)), 0.85, 1.45);
  const baseCd0 = p?.cd0 ?? 0.040;
  const cd0 = finishAlreadyApplied
    ? clamp(baseCd0 * (0.65 + 0.35 * cfRatio) + (finishMeta.id === 'eps_foam' ? 0.0012 : 0.0005), 0.015, 0.22)
    : clamp(baseCd0 * (0.30 + 0.70 * cfRatio) + (finishMeta.id === 'eps_foam' ? 0.0075 : finishMeta.id === 'epo_foam' ? 0.005 : 0.001), 0.015, 0.22);

  return { reStall, reCruise, clMax, clAlpha, stallAlphaDeg, cd0 };
}

const SERVO_AXES = Object.freeze(['leftAileron', 'rightAileron', 'leftTaileron', 'rightTaileron']);

/**
 * Physical RC servo bank with 50 Hz PWM ZOH (matching PlainFlightController SERVO_REFRESH_RATE = IS_50Hz),
 * first-order motor lag, transit slew-rate saturation, flap deploy speed, and high-q hinge blowback.
 */
export class ServoBank {
  constructor() {
    this.reset(0);
  }

  reset(initialFlap = 0) {
    this.zohTimerS = 0;
    this.held = {
      leftAileron: 0,
      rightAileron: 0,
      leftTaileron: 0,
      rightTaileron: 0,
      flapPos: clamp(initialFlap, 0, 1),
    };
    this.actual = { ...this.held };
  }

  /**
   * Step servo bank by dt seconds under dynamic pressure qBar (Pa).
   * Target surfaces are latched every 20 ms (50 Hz) before actuator lag & slew limiting.
   */
  step(dt, target, qBar = 0) {
    const dtSafe = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.zohTimerS += dtSafe;
    if (this.zohTimerS >= 0.020) {
      this.zohTimerS %= 0.020;
      this.held.leftAileron = clamp(target.leftAileron || 0, -1, 1);
      this.held.rightAileron = clamp(target.rightAileron || 0, -1, 1);
      this.held.leftTaileron = clamp(target.leftTaileron || 0, -1, 1);
      this.held.rightTaileron = clamp(target.rightTaileron || 0, -1, 1);
      this.held.flapPos = clamp(target.flapPos || 0, 0, 1);
    }

    // High-q hinge moment limits peak deflection above ~45 m/s (q > ~1240 Pa)
    const maxDefl = qBar > 900 ? clamp(1650 / Math.max(900, qBar), 0.42, 1.0) : 1.0;
    const airloadSlewScale = qBar > 700 ? clamp(1 - 0.35 * ((qBar - 700) / 1500), 0.55, 1.0) : 1.0;
    const maxSlew = 14.0 * airloadSlewScale; // ~0.14 s / 60 deg full -1..+1 transit
    const tau = 0.022;
    const alpha = dtSafe > 0 ? -Math.expm1(-dtSafe / tau) : 0;

    for (let i = 0; i < SERVO_AXES.length; i++) {
      const key = SERVO_AXES[i];
      const cmd = clamp(this.held[key], -maxDefl, maxDefl);
      const cur = this.actual[key];
      const desiredDelta = (cmd - cur) * alpha;
      const stepDelta = clamp(desiredDelta, -maxSlew * dtSafe, maxSlew * dtSafe);
      this.actual[key] = clamp(cur + stepDelta, -maxDefl, maxDefl);
    }

    // Flaps slew slowly at ~0.71 s full 0..1 stroke
    const flapDelta = clamp(this.held.flapPos - this.actual.flapPos, -1.4 * dtSafe, 1.4 * dtSafe);
    this.actual.flapPos = clamp(this.actual.flapPos + flapDelta, 0, 1);

    return { ...this.actual };
  }
}

/**
 * Deterministic 1st-order digital LPF at fs = 1000 Hz tuned to MPU-6050 DLPF_CFG=6 datasheet delay (~15-18 ms)
 * without 2nd-order Butterworth phase-margin collapse.
 */
function createDlpState(initVal = 0) {
  return { y: initVal };
}

const GYRO_DLPF_ALPHA_1KHZ = 1 - Math.exp(-0.001 / 0.015);
const ACC_DLPF_ALPHA_1KHZ = 1 - Math.exp(-0.001 / 0.032);

function stepDlpf1k(st, x, alpha) {
  st.y += (x - st.y) * alpha;
  return st.y;
}

/**
 * Virtual MPU6050 (5 Hz hardware DLPF, ±250 dps saturation, 16-bit quantization, prop vibration noise)
 * coupled to PlainFlightController's 6-DOF Madgwick AHRS (beta = 0.01) running at 1000 Hz.
 */
export class VirtualImu {
  constructor(seed = 0x51A79001) {
    this._noise = createDeterministicNoise(seed);
    this.reset(0, 0, 0);
  }

  reset(rollDeg = 0, pitchDeg = 0, yawDeg = 0, seed = null) {
    if (Number.isFinite(seed)) {
      this._noise = createDeterministicNoise(seed >>> 0);
    } else {
      this._noise.reset();
    }
    this._accumS = 0;
    const r = rollDeg * DEG2RAD;
    const p = pitchDeg * DEG2RAD;
    const y = yawDeg * DEG2RAD;
    const cr = Math.cos(r * 0.5);
    const sr = Math.sin(r * 0.5);
    const cp = Math.cos(p * 0.5);
    const sp = Math.sin(p * 0.5);
    const cy = Math.cos(y * 0.5);
    const sy = Math.sin(y * 0.5);
    // FRD quaternion matching IMU::Madgwick6DOF Euler signs (+roll right down, +pitch nose up)
    this._q0 = cr * cp * cy + sr * sp * sy;
    this._q1 = sr * cp * cy - cr * sp * sy;
    this._q2 = cr * sp * cy + sr * cp * sy;
    this._q3 = cr * cp * sy - sr * sp * cy;

    // Stationary upward reaction vector along body axes so steady startup sits at exact horizon
    const initAx = -Math.sin(p);
    const initAy = Math.cos(p) * Math.sin(r);
    const initAz = Math.cos(p) * Math.cos(r);
    this._lpfGx = createDlpState(0);
    this._lpfGy = createDlpState(0);
    this._lpfGz = createDlpState(0);
    this._lpfAx = createDlpState(initAx);
    this._lpfAy = createDlpState(initAy);
    this._lpfAz = createDlpState(initAz);

    this.gyroDps = [0, 0, 0];
    this.rollDeg = rollDeg;
    this.pitchDeg = pitchDeg;
    this.horizonDriftDeg = 0;
    this.gyroClipped = false;
  }

  /**
   * Advance virtual 1 kHz MPU6050 + Madgwick6DOF over dt seconds.
   * fSpecBody: specific aerodynamic+gear acceleration force in body NED-axes (m/s^2, i.e. accel - gravity).
   * At level rest fSpecBody = [0, 0, -g], so negated normalized vector is [0, 0, +1].
   */
  step(dt, omegaBodyRadS, fSpecBody, gravity, rpm, trueRollDeg, truePitchDeg) {
    const dtSafe = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this._accumS += dtSafe;
    const dt1k = 0.001;
    const g = Math.max(1.0, gravity || 9.80665);

    // Body specific reaction normalized as downward apparent gravity (-fSpec / g)
    const rawAx = clamp(-fSpecBody[0] / g, -16, 16);
    const rawAy = clamp(-fSpecBody[1] / g, -16, 16);
    const rawAz = clamp(-fSpecBody[2] / g, -16, 16);
    const rawGxDps = omegaBodyRadS[0] * RAD2DEG;
    const rawGyDps = omegaBodyRadS[1] * RAD2DEG;
    const rawGzDps = omegaBodyRadS[2] * RAD2DEG;

    const vibScale = rpm > 100 ? clamp(rpm / 10000, 0, 2.0) : 0;

    while (this._accumS >= dt1k - 1e-9) {
      this._accumS -= dt1k;

      // MPU6050 ±250 dps hard saturation, 0.05 dps RMS gyro noise + prop harmonic vib, 131 LSB/dps quantization
      const gNoisyX = clamp(rawGxDps + (0.05 + 0.12 * vibScale) * this._noise.normal(), -250, 250);
      const gNoisyY = clamp(rawGyDps + (0.05 + 0.12 * vibScale) * this._noise.normal(), -250, 250);
      const gNoisyZ = clamp(rawGzDps + (0.05 + 0.10 * vibScale) * this._noise.normal(), -250, 250);
      const aNoisyX = clamp(rawAx + (0.004 + 0.025 * vibScale) * this._noise.normal(), -16, 16);
      const aNoisyY = clamp(rawAy + (0.004 + 0.025 * vibScale) * this._noise.normal(), -16, 16);
      const aNoisyZ = clamp(rawAz + (0.004 + 0.030 * vibScale) * this._noise.normal(), -16, 16);

      const qGx = Math.round(gNoisyX * 131) / 131;
      const qGy = Math.round(gNoisyY * 131) / 131;
      const qGz = Math.round(gNoisyZ * 131) / 131;
      const qAx = Math.round(aNoisyX * 2048) / 2048;
      const qAy = Math.round(aNoisyY * 2048) / 2048;
      const qAz = Math.round(aNoisyZ * 2048) / 2048;

      this.gyroClipped = Math.abs(rawGxDps) > 250 || Math.abs(rawGyDps) > 250 || Math.abs(rawGzDps) > 250;

      // MPU-6050 DLPF_CFG=6 phase-calibrated 1 kHz smoothing
      const fgx = stepDlpf1k(this._lpfGx, qGx, GYRO_DLPF_ALPHA_1KHZ);
      const fgy = stepDlpf1k(this._lpfGy, qGy, GYRO_DLPF_ALPHA_1KHZ);
      const fgz = stepDlpf1k(this._lpfGz, qGz, GYRO_DLPF_ALPHA_1KHZ);
      const fax = stepDlpf1k(this._lpfAx, qAx, ACC_DLPF_ALPHA_1KHZ);
      const fay = stepDlpf1k(this._lpfAy, qAy, ACC_DLPF_ALPHA_1KHZ);
      const faz = stepDlpf1k(this._lpfAz, qAz, ACC_DLPF_ALPHA_1KHZ);

      this.gyroDps[0] = fgx;
      this.gyroDps[1] = fgy;
      this.gyroDps[2] = fgz;

      // Exact Madgwick 6-DOF AHRS update (beta = 0.01f matching IMU.hpp:54 & IMU.cpp:86-157)
      const gx = fgx * DEG2RAD;
      const gy = fgy * DEG2RAD;
      const gz = fgz * DEG2RAD;
      let q0 = this._q0;
      let q1 = this._q1;
      let q2 = this._q2;
      let q3 = this._q3;

      let qDot1 = 0.5 * (-q1 * gx - q2 * gy - q3 * gz);
      let qDot2 = 0.5 * (q0 * gx + q2 * gz - q3 * gy);
      let qDot3 = 0.5 * (q0 * gy - q1 * gz + q3 * gx);
      let qDot4 = 0.5 * (q0 * gz + q1 * gy - q2 * gx);

      const aMag = Math.hypot(fax, fay, faz);
      if (aMag > 1e-6) {
        const ax = fax / aMag;
        const ay = fay / aMag;
        const az = faz / aMag;
        const _2q0 = 2 * q0;
        const _2q1 = 2 * q1;
        const _2q2 = 2 * q2;
        const _2q3 = 2 * q3;
        const _4q0 = 4 * q0;
        const _4q1 = 4 * q1;
        const _4q2 = 4 * q2;
        const _8q1 = 8 * q1;
        const _8q2 = 8 * q2;
        const q0q0 = q0 * q0;
        const q1q1 = q1 * q1;
        const q2q2 = q2 * q2;
        const q3q3 = q3 * q3;

        let s0 = _4q0 * q2q2 + _2q2 * ax + _4q0 * q1q1 - _2q1 * ay;
        let s1 = _4q1 * q3q3 - _2q3 * ax + 4 * q0q0 * q1 - _2q0 * ay - _4q1 + _8q1 * q1q1 + _8q1 * q2q2 + _4q1 * az;
        let s2 = 4 * q0q0 * q2 + _2q0 * ax + _4q2 * q3q3 - _2q3 * ay - _4q2 + _8q2 * q1q1 + _8q2 * q2q2 + _4q2 * az;
        let s3 = 4 * q1q1 * q3 - _2q1 * ax + 4 * q2q2 * q3 - _2q2 * ay;
        const sNorm = Math.hypot(s0, s1, s2, s3);
        if (sNorm > 1e-9) {
          const beta = 0.01;
          s0 /= sNorm;
          s1 /= sNorm;
          s2 /= sNorm;
          s3 /= sNorm;
          qDot1 -= beta * s0;
          qDot2 -= beta * s1;
          qDot3 -= beta * s2;
          qDot4 -= beta * s3;
        }
      }

      q0 += qDot1 * dt1k;
      q1 += qDot2 * dt1k;
      q2 += qDot3 * dt1k;
      q3 += qDot4 * dt1k;
      const qNorm = Math.hypot(q0, q1, q2, q3) || 1;
      this._q0 = q0 / qNorm;
      this._q1 = q1 / qNorm;
      this._q2 = q2 / qNorm;
      this._q3 = q3 / qNorm;
    }

    this.rollDeg = Math.atan2(
      this._q0 * this._q1 + this._q2 * this._q3,
      0.5 - this._q1 * this._q1 - this._q2 * this._q2
    ) * RAD2DEG;
    const pitchSin = clamp(-2 * (this._q1 * this._q3 - this._q0 * this._q2), -0.999999, 0.999999);
    this.pitchDeg = Math.asin(pitchSin) * RAD2DEG;

    const rDiff = ((this.rollDeg - trueRollDeg + 540) % 360) - 180;
    const pDiff = this.pitchDeg - truePitchDeg;
    this.horizonDriftDeg = Math.hypot(rDiff, pDiff);

    return {
      pCdeg: this.gyroDps[0] * 100,
      qCdeg: this.gyroDps[1] * 100,
      rCdeg: this.gyroDps[2] * 100,
      rollDeg: this.rollDeg,
      pitchDeg: this.pitchDeg,
      horizonDriftDeg: this.horizonDriftDeg,
      gyroClipped: this.gyroClipped,
    };
  }
}

/**
 * SBUS RF Link Delay & 100 ms Timeout Hold Buffer (matching SBus.hpp COMMS_TIME_OUT_PERIOD = 100 ms).
 */
export class RcLinkBuffer {
  constructor(latencyS = 0.020, timeoutS = 0.100) {
    this.latencyS = latencyS;
    this.timeoutS = timeoutS;
    this.reset();
  }

  reset(initialInput = null) {
    this.timeS = 0;
    this._queue = [];
    this._lastUpdateS = 0;
    this.active = initialInput
      ? {
          ch: initialInput.ch.slice(0, 8),
          failsafe: Boolean(initialInput.failsafe),
          lostComms: Boolean(initialInput.lostComms),
          pitchInverted: Boolean(initialInput.pitchInverted),
          brake: Number(initialInput.brake) || 0,
          yawTrim: initialInput.yawTrim || 0,
          flapPos: Number(initialInput.flapPos) || 0,
          motorFactors: initialInput.motorFactors.slice(0, 2),
        }
      : {
          ch: [0, 0, -1024, 0, 0, 0, -1024, 0],
          failsafe: false,
          lostComms: false,
          pitchInverted: false,
          brake: 0,
          yawTrim: 0,
          flapPos: 0,
          motorFactors: [1, 1],
        };
    this._rawLostFlag = Boolean(this.active.lostComms);
    this._lostSinceS = this._rawLostFlag ? 0 : null;
  }

  enqueue(input) {
    const snap = {
      ch: input.ch.slice(0, 8),
      failsafe: Boolean(input.failsafe),
      lostComms: Boolean(input.lostComms),
      pitchInverted: Boolean(input.pitchInverted),
      brake: Number(input.brake) || 0,
      yawTrim: input.yawTrim || 0,
      flapPos: Number(input.flapPos) || 0,
      motorFactors: input.motorFactors.slice(0, 2),
    };
    if (snap.lostComms) {
      if (this._lostSinceS === null) this._lostSinceS = this.timeS;
    } else {
      this._lostSinceS = null;
      this._lastUpdateS = this.timeS;
    }
    this._rawLostFlag = snap.lostComms;
    const at = this.timeS + this.latencyS;
    const qLen = this._queue.length;
    if (qLen > 0 && this._queue[qLen - 1].at === at) {
      this._queue[qLen - 1].input = snap;
    } else {
      if (qLen >= 128) this._queue.shift();
      this._queue.push({ at, input: snap });
    }
  }

  step(dt) {
    const dtSafe = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.timeS += dtSafe;
    while (this._queue.length > 0 && this._queue[0].at <= this.timeS + 1e-9) {
      const item = this._queue.shift();
      this.active = item.input;
    }
    const lostTimedOut = this._rawLostFlag && this._lostSinceS !== null && (this.timeS - this._lostSinceS) >= this.timeoutS - 1e-9;
    return {
      ...this.active,
      lostComms: lostTimedOut,
    };
  }
}

/**
 * Stateful 1-RC Thevenin LiPo battery model with realistic cell + harness IR, Arrhenius temperature
 * scaling, Peukert capacity weighting, avionics quiescent load, and voltage-based ESC LVC.
 */
export class ElectroThermalBattery {
  constructor() {
    this.reset(15);
  }

  reset(ambientTempC = 15) {
    this.vpV = 0;
    this.battTempC = clamp(Number.isFinite(ambientTempC) ? ambientTempC : 15, -30, 85);
    this.filteredCellV = 4.18;
    this.lvcCutLatched = false;
  }

  /** Compute realistic pack resistance (ohms) including cell + harness IR & piecewise temperature/SoC scaling. */
  computePackResistance(cells, capacityMah, soc, battTempC) {
    const cellIr25 = 0.0028 * Math.pow(5000 / clamp(capacityMah, 500, 40000), 0.65);
    const harnessIr = 0.003;
    const tK = clamp(battTempC, -30, 85) + 273.15;
    const warmScale = Math.exp(1200 * (1 / tK - 1 / 298.15));
    const coldKnee = tK < 283.15 ? Math.exp(2200 * (1 / tK - 1 / 283.15)) : 1.0;
    const tempScale = clamp(warmScale * coldKnee, 0.75, 3.4);
    const socScale = soc < 0.25 ? 1 + 0.9 * ((0.25 - soc) / 0.25) ** 2 : 1.0;
    return (cells * cellIr25 + harnessIr) * tempScale * socScale;
  }

  /** Step 1-RC polarization & thermal state and return live pack voltage, IR, Peukert delta & LVC scale. */
  step(dt, propulsionCurrentA, throttleCmd, cells, capacityMah, soc, airTempC, powered, lvcEnabled = true) {
    const dtSafe = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const vocCell = computeLipoCellVoc(soc);
    const vocPack = cells * vocCell;

    const r0 = this.computePackResistance(cells, capacityMah, soc, this.battTempC);
    const rp = 0.35 * r0;
    const avionicsDrawA = powered && soc > 0.0005 ? 0.70 : 0;
    const totalCurrentA = Math.max(0, propulsionCurrentA + avionicsDrawA);

    // 1-RC polarization capacitor (tau = 4.0 s: deeper sustained climb sag & post-throttle rebound)
    if (dtSafe > 0) {
      const alphaVp = -Math.expm1(-dtSafe / 4.0);
      this.vpV = clamp(this.vpV + (totalCurrentA * rp - this.vpV) * alphaVp, 0, cells * 0.6);

      // Gentle self-heating in high-C discharge (~140 J/K per Ah scale -> ~300 J/K for 8 Ah)
      const capAh = clamp(capacityMah, 500, 40000) * 0.001;
      const cTherm = 40 * capAh + 60;
      const qHeatW = totalCurrentA * totalCurrentA * (r0 + rp * 0.5);
      const qCoolW = 2.8 * (this.battTempC - airTempC);
      this.battTempC = clamp(this.battTempC + ((qHeatW - qCoolW) / cTherm) * dtSafe, -30, 80);
    }

    const packVoltageV = Math.max(2.7 * cells, vocPack - totalCurrentA * r0 - this.vpV);
    const cellVoltageV = packVoltageV / cells;

    if (dtSafe > 0) {
      const alphaV = -Math.expm1(-dtSafe / 0.35);
      this.filteredCellV += (cellVoltageV - this.filteredCellV) * alphaV;
    } else {
      this.filteredCellV = cellVoltageV;
    }

    // Real ESC LVC acts on filtered loaded terminal voltage and releases only after throttle drops near zero
    let lvcThrottleScale = 1.0;
    if (lvcEnabled) {
      if (throttleCmd <= 0.05 && this.filteredCellV > 3.45) {
        this.lvcCutLatched = false;
      }
      if (this.filteredCellV < 3.10) {
        this.lvcCutLatched = true;
      }
      lvcThrottleScale = this.lvcCutLatched || soc <= 0.0002
        ? 0
        : this.filteredCellV < 3.40
          ? clamp((this.filteredCellV - 3.10) / 0.30, 0.25, 1.0)
          : 1.0;
    } else {
      this.lvcCutLatched = false;
    }

    // Peukert effective Ah consumption (k = 1.05 relative to 1C reference rate)
    const i1C = Math.max(0.5, capacityMah * 0.001);
    const peukertMul = totalCurrentA > i1C ? Math.pow(totalCurrentA / i1C, 0.05) : 1.0;
    const mahDelta = (totalCurrentA * peukertMul * dtSafe * 1000) / 3600;

    return {
      vocCellV: vocCell,
      r0Ohm: r0,
      rpOhm: rp,
      vpV: this.vpV,
      packVoltageV,
      cellVoltageV,
      filteredCellV: this.filteredCellV,
      totalCurrentA,
      mahDelta,
      lvcThrottleScale,
      battTempC: this.battTempC,
      depleted: lvcEnabled && soc <= 0.0002,
    };
  }
}

/**
 * Step copper winding temperatures and compute live resistance scaling (Rm(T) = Rm25*(1+0.00393*(T-25))).
 * Burnout triggers above 158 C continuous copper core temperature.
 */
export function stepMotorThermal(motorState, iMotL, iMotR, rm25, i0, packVoltageV, airspeed, airTempC, motorCount, dt) {
  const dtSafe = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const cool = 0.58 + 0.078 * Math.max(0, airspeed);
  const cTherm = 64.0; // ~135g 3115 stator+bell+copper thermal mass (J/K)
  const stepOne = (tempC, burned, iMot) => {
    const rmScale = clamp(1 + 0.00393 * (tempC - 25), 0.78, 1.80);
    const pCu = iMot * iMot * rm25 * rmScale;
    const pCore = iMot > 0.2 ? 0.45 * i0 * packVoltageV : 0;
    const dT = (pCu + pCore - cool * (tempC - airTempC)) / cTherm;
    const nextT = clamp(tempC + dT * dtSafe, Math.min(airTempC, -30), 220);
    const nextBurn = burned || nextT >= 158;
    const nextScale = clamp(1 + 0.00393 * (nextT - 25), 0.78, 1.80);
    return [nextT, nextBurn, nextScale];
  };

  const [tL, bL, sL] = stepOne(motorState.tempL, motorState.burnedL, iMotL);
  let tR = airTempC;
  let bR = false;
  let sR = 1.0;
  if (motorCount === 2) {
    [tR, bR, sR] = stepOne(motorState.tempR, motorState.burnedR, iMotR);
  }
  motorState.tempL = tL;
  motorState.tempR = tR;
  motorState.burnedL = bL;
  motorState.burnedR = bR;
  motorState.rmScaleL = sL;
  motorState.rmScaleR = sR;
  return motorState;
}

/**
 * Solve live instantaneous electromechanical torque, current & thrust at a given rotor angular speed
 * nRevS (rev/s), duty throttle [0..1], and pack parameters. Models high startup inrush current spikes
 * when rotor speed lags demanded back-EMF, as well as windmilling braking torque above zero-thrust J.
 */
export function evalLiveRotorOperatingPoint(cfg, throttleDuty, nRevS, forwardSpeedMs, rho = 1.225, activeMotorCount = 2, opts = null) {
  const cells = clamp(Number(cfg?.batteryCellsS) || 6, 2, 14);
  const mAh = clamp(Number(cfg?.batteryCapacityMah) || 6000, 500, 40000);
  const kv = clamp(Number(cfg?.motorKv) || 525, 100, 5000);
  const rm = clamp(Number(cfg?.motorRmOhm) || 0.050, 0.005, 0.5);
  const escMaxA = clamp(Number(cfg?.escMaxCurrentA) || 80, 10, 300);
  const escBurstA = escMaxA * 1.20;
  const escHardA = escMaxA * 1.35;
  const escThermalScale = Number.isFinite(opts?.escThermalScale) ? clamp(opts.escThermalScale, 0, 1) : 1;
  const dIn = clamp(Number(cfg?.propDiameterIn) || 11, 3, 36);
  const pIn = clamp(Number(cfg?.propPitchInHw ?? cfg?.propPitchIn) || 9, 2, 30);
  const blades = clamp(Math.round(Number(cfg?.propBlades) || 2), 2, 4);
  const motorCount = clamp(Math.round(activeMotorCount), 1, 4);
  const rhoSafe = clamp(Number(rho) || 1.225, 0.25, 2.0);
  const th = clamp(throttleDuty, 0, 1);
  const v = Math.max(0, forwardSpeedMs);
  const tempC = Number.isFinite(cfg?.airTempC) ? cfg.airTempC : 15;
  const speedOfSound = Math.sqrt(1.4 * 287.058 * (clamp(tempC, -40, 55) + 273.15));

  const voc = Number.isFinite(opts?.vocPackV) ? Math.max(2.7 * cells, opts.vocPackV) : 3.85 * cells;
  const rBatt = Number.isFinite(opts?.rBattOhm) ? opts.rBattOhm : (cells * 0.0028 * Math.pow(5000 / mAh, 0.65) + 0.003);
  const cal = cfg?.calibrationSummary;
  const rmHot = rm * (Number.isFinite(opts?.rmScale) ? clamp(opts.rmScale, 0.7, 2.2) : 1.0);
  const rmEff = Math.max(0.005, rmHot + (cal?.effRmDeltaOhm ?? 0));
  // A fitted terminal-voltage drop already includes the stand's ESC losses.
  const rEsc = Number.isFinite(opts?.rEscOhm) ? Math.max(0, opts.rEscOhm) : (cal ? 0 : 0.0025);
  const kt = 30 / (Math.PI * kv);
  const i0 = motorNoLoadCurrentA(cfg, kv);

  const aero = evalPropAerodynamics(dIn, pIn, blades, nRevS, v, speedOfSound);
  const qProp = (rhoSafe * nRevS * nRevS * Math.pow(aero.D, 5) * aero.cp * (cal?.cpScale ?? 1)) / (2 * Math.PI);
  const ct = aero.ctSigned > 0 ? aero.ctSigned * (cal?.ctScale ?? 1) : aero.ctSigned;
  const thrustSignedN = rhoSafe * nRevS * nRevS * Math.pow(aero.D, 4) * ct;

  let iMot = 0;
  let iRaw = 0;
  let qMot = 0;
  let packCurrentPerMotorA = 0;
  if (th > 0.001 && escThermalScale > 0.001) {
    const backEmf = (nRevS * 60) / kv;
    const rEff = rmEff + rEsc + th * th * motorCount * rBatt;
    iRaw = Math.max(0, (th * voc - backEmf) / Math.max(1e-4, rEff));
    const capA = escHardA * escThermalScale;
    iMot = Math.min(capA, iRaw);
    qMot = kt * Math.max(0, iMot - i0);
    // Preserve the same pack-current convention used to infer torque on the stand.
    packCurrentPerMotorA = iMot * th * (cal ? 1 : 1 + 0.04 * (1 - th));
  } else if (nRevS > 0.1) {
    // Passive windmilling aerodynamic bearing/commutation drag at zero ESC drive
    qMot = -kt * 0.15 * i0 * clamp(nRevS / 30, 0, 1);
  }

  const escOverloaded = iRaw > escMaxA;
  const escLimited = iRaw > escHardA * escThermalScale || escThermalScale < 0.995;
  const usefulPowerW = Math.max(0, thrustSignedN) * v;
  const shaftPowerW = 2 * Math.PI * nRevS * qProp;
  const propEfficiency = v > 0.2 && shaftPowerW > 1 ? clamp(usefulPowerW / shaftPowerW, 0, 0.92) : 0;

  return {
    nRevS,
    rpm: Math.round(nRevS * 60),
    thrustPerMotorN: Math.max(0, thrustSignedN),
    windmillingDragN: thrustSignedN < 0 ? -thrustSignedN : 0,
    currentPerMotorA: iMot,
    rawCurrentPerMotorA: iRaw,
    packCurrentPerMotorA,
    qMot,
    qProp,
    propEfficiency,
    zeroThrustSpeedMs: nRevS * aero.D * aero.j0,
    tipMach: aero.tipMach,
    escLimited,
    escOverloaded,
    escBurstCurrentA: escBurstA,
    escHardLimitA: escHardA,
    escLoadRatio: escMaxA > 0 ? iRaw / escMaxA : 0,
    advanceRatio: aero.J,
  };
}

/**
 * Integrate real physical rotor+propeller rotational inertia J_tot * d(omega)/dt = Q_mot - Q_prop
 * with J_tot scaled to prop diameter^4.5 and blade count (~1.4e-4 kg*m^2 for 11" 2-blade -> tau_up ~100 ms).
 */
export function stepDynamicRotors(rotorState, thL, thR, p, forwardSpeedMs, rho, activeCount, dt, optsL, optsR) {
  const dtSafe = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const dIn = clamp(Number(p?.propDiameterIn) || 11, 3, 36);
  const blades = clamp(Math.round(Number(p?.propBlades) || 2), 2, 4);
  const jProp = 8.8e-5 * Math.pow(dIn / 11, 4.5) * (blades / 2);
  const jRotor = 1.2e-5;
  const jTotal = jProp + jRotor;

  const integrateAxis = (omega, th, opts, enabled) => {
    if (!enabled) return { omega: 0, pt: evalLiveRotorOperatingPoint(p, 0, 0, forwardSpeedMs, rho, activeCount, opts) };
    // Substep slightly if dt is coarse to keep stiff electrical/prop ODE unconditionally stable
    const subCount = Math.max(1, Math.ceil(dtSafe / 0.005));
    const h = dtSafe / subCount;
    let w = Math.max(0, omega);
    for (let s = 0; s < subCount; s++) {
      const n1 = w / (2 * Math.PI);
      const pt1 = evalLiveRotorOperatingPoint(p, th, n1, forwardSpeedMs, rho, activeCount, opts);
      const dw1 = (pt1.qMot - pt1.qProp) / jTotal;
      const wMid = Math.max(0, w + 0.5 * h * dw1);
      const pt2 = evalLiveRotorOperatingPoint(p, th, wMid / (2 * Math.PI), forwardSpeedMs, rho, activeCount, opts);
      const dw2 = (pt2.qMot - pt2.qProp) / jTotal;
      w = Math.max(0, w + h * dw2);
    }
    const pt = evalLiveRotorOperatingPoint(p, th, w / (2 * Math.PI), forwardSpeedMs, rho, activeCount, opts);
    return { omega: w, pt };
  };

  const motorCount = ownLookup(MOTOR_LAYOUTS, p?.motorLayout, MOTOR_LAYOUTS.twin_wing).motorCount;
  const initOmegaL = rotorState.omegaL;
  const initOmegaR = rotorState.omegaR;
  const resL = integrateAxis(initOmegaL, thL, optsL, optsL?.motorOk !== false);
  rotorState.omegaL = resL.omega;

  let resR = { omega: 0, pt: null };
  if (motorCount === 2) {
    const symmetric =
      initOmegaR === initOmegaL &&
      thR === thL &&
      (optsR?.motorOk !== false) === (optsL?.motorOk !== false) &&
      optsR?.escThermalScale === optsL?.escThermalScale &&
      optsR?.rmScale === optsL?.rmScale &&
      optsR?.vocPackV === optsL?.vocPackV &&
      optsR?.rBattOhm === optsL?.rBattOhm;
    resR = symmetric ? resL : integrateAxis(initOmegaR, thR, optsR, optsR?.motorOk !== false);
    rotorState.omegaR = resR.omega;
  } else {
    rotorState.omegaR = 0;
  }
  return { ptL: resL.pt, ptR: resR.pt, jTotal };
}
