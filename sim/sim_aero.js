/**
 * 10-Station Blade-Element Wing & Coupled 2-Panel V-Tail Aerodynamics Engine
 * Pure ES Module — zero DOM / browser dependencies.
 */

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const CM_ALPHA = -0.36;

const STRIP_YNORM = [-0.9, -0.7, -0.5, -0.3, -0.1, 0.1, 0.3, 0.5, 0.7, 0.9];
const STRIP_CHORD_WEIGHTS = [0.82, 0.94, 1.04, 1.10, 1.10, 1.10, 1.10, 1.04, 0.94, 0.82];
const STRIP_WASHOUT_DEG = [-0.35, -0.15, 0.0, 0.15, 0.35, 0.35, 0.15, 0.0, -0.15, -0.35];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothStep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Continuous airfoil lift coefficient C_L(alpha) across [-180, +180] deg:
 * - Exact linear polar around trim without exceeding clAlpha slope
 * - Smooth peak rollover to profile clMax
 * - Smooth post-stall blend into flat-plate separated flow
 */
export function computeAirfoilCL(alphaRad, p, stallAlphaRad = p.stallAlphaDeg * DEG2RAD) {
  const absA = Math.abs(alphaRad);
  const minCl = -Math.min(1.05, p.clMax);
  const clLin = clamp(p.cl0 + p.clAlpha * alphaRad, minCl, p.clMax);

  const sign = alphaRad >= 0 ? 1 : -1;
  const peak = sign > 0 ? p.clMax : -minCl;
  const intercept = sign * p.cl0;
  const corner = (peak - intercept) / p.clAlpha;
  const width = Math.max(0, Math.min(2 * DEG2RAD, stallAlphaRad - corner, corner));
  let preShape = clLin;
  if (width > 0 && Math.abs(absA - corner) < width) {
    const distance = corner + width - absA;
    preShape = sign * (peak - (p.clAlpha * distance * distance) / (4 * width));
  }

  const postEnd = Math.max(stallAlphaRad + 5.5 * DEG2RAD, 20.5 * DEG2RAD);
  const postBlend = smoothStep(stallAlphaRad, postEnd, absA);
  const clFlat = 1.65 * Math.sin(alphaRad) * Math.cos(alphaRad) + 0.12 * Math.cos(alphaRad);
  return clamp(preShape * (1 - postBlend) + clFlat * postBlend, minCl, p.clMax);
}

/** Induced pre-stall polar seamlessly blended into 90-deg flat-plate separated drag. */
export function computeAirfoilCD(alphaRad, cl, kInduced, stallAlphaRad) {
  const postEnd = Math.max(stallAlphaRad + 5.5 * DEG2RAD, 20.5 * DEG2RAD);
  const postBlend = smoothStep(stallAlphaRad, postEnd, Math.abs(alphaRad));
  return (1 - postBlend) * kInduced * cl * cl + postBlend * 1.40 * Math.sin(alphaRad) ** 2;
}

/** Safe flow angle-of-attack with spanwise regularization when parked/taxying. */
export function airflowAlpha(u, v, w, onGround) {
  const speed = Math.hypot(u, v, w);
  if (speed < 0.5) return 0;
  if ((onGround || speed < 2) && Math.abs(u) <= 0.5 * Math.abs(v)) {
    return Math.atan2(w, Math.hypot(u, 0.5 * v, 0.25));
  }
  return Math.atan2(w, u);
}

export function createAeroState() {
  return { downwashRad: 0 };
}

/** Precompute derived stability constants and 10 spanwise wing strips for active profile. */
export function deriveAeroConstants(p) {
  const kInduced = 1 / (Math.PI * p.aspectRatio * p.oswaldE);
  const stallAlphaRad = p.stallAlphaDeg * DEG2RAD;
  const qCruise = 0.5 * p.rho * p.cruiseSpeedMs * p.cruiseSpeedMs;
  const clCruise = (p.massKg * p.gravity) / (qCruise * p.wingAreaM2);
  const alphaCruiseRad = (clCruise - p.cl0) / p.clAlpha;
  const alphaCruiseDeg = clamp(alphaCruiseRad * RAD2DEG, -5.0, p.stallAlphaDeg - 2.0);
  const cm0 = -CM_ALPHA * Math.sin(alphaCruiseDeg * DEG2RAD);
  const dihedralRad = p.vTailDihedralDeg * DEG2RAD;
  const elevDihedralFactor = Math.cos(dihedralRad) / Math.SQRT1_2;
  const rudDihedralFactor = Math.sin(dihedralRad) / Math.SQRT1_2;

  const halfSpan = p.wingspanM * 0.5;
  const weightSum = STRIP_CHORD_WEIGHTS.reduce((acc, w) => acc + w, 0);
  // Zero area-weighted net washout so attached cruise/tunnel lift equals analytical polar exactly.
  const twistWeightedSum = STRIP_WASHOUT_DEG.reduce((acc, d, i) => acc + d * STRIP_CHORD_WEIGHTS[i], 0);
  const twistOffset = twistWeightedSum / weightSum;

  const strips = STRIP_YNORM.map((yn, i) => {
    const area = p.wingAreaM2 * (STRIP_CHORD_WEIGHTS[i] / weightSum);
    const absY = Math.abs(yn);
    return {
      y: yn * halfSpan,
      area,
      twistRad: (STRIP_WASHOUT_DEG[i] - twistOffset) * DEG2RAD,
      aileronWeight: absY >= 0.48 ? 1.0 : 0.0,
      aileronSign: yn < 0 ? -1 : 1,
      propSide: Math.abs(absY - 0.4) <= 0.12 ? (yn < 0 ? 0 : 1) : -1,
    };
  });

  // Calibrate analytical aileron strip gain against wing roll derivative dCl/d(uRoll) = 0.14.
  const aileronAreaArmSum = strips.reduce(
    (sum, s) => sum + s.aileronWeight * s.area * Math.abs(s.y),
    0
  );
  const aileronGeomGain = aileronAreaArmSum > 1e-6
    ? (0.14 * p.wingAreaM2 * p.wingspanM) / (p.clAlpha * aileronAreaArmSum)
    : 0.35;

  return {
    kInduced,
    tailArmM: 0.50 * Math.sqrt((p.wingspanM / 1.4) * (p.meanChordM / 0.25)),
    tailHeightM: 0.11 * Math.sqrt(p.wingAreaM2 / 0.35),
    panelAreaM2: (0.041 * p.wingAreaM2) / 0.35,
    stallAlphaRad,
    alphaCruiseRad,
    alphaCruiseDeg,
    cm0,
    elevDihedralFactor,
    rudDihedralFactor,
    strips,
    aileronGeomGain,
  };
}

/** Coupled 2-panel V-tail aerodynamic forces and deflection drag in Body FRD. */
export function evaluateTailForce(p, aero, surfaces, u, totalThrust) {
  const diskArea = (0.12 * p.wingAreaM2) / 0.35;
  const pressure = 0.5 * p.rho * (Math.max(0, u) ** 2 + (0.7 * totalThrust) / (p.rho * diskArea));
  const normalScale = pressure * aero.panelAreaM2;
  const collective = 0.5 * (surfaces.leftTaileron + surfaces.rightTaileron);
  const differential = 0.5 * (surfaces.leftTaileron - surfaces.rightTaileron);
  const panelCL = loading => loading / Math.sqrt(1 + (loading / 1.70) ** 2);
  const left = panelCL(7.70 * collective + 5.40 * differential);
  const right = panelCL(7.70 * collective - 5.40 * differential);
  const gamma = p.vTailDihedralDeg * DEG2RAD;
  return {
    down: normalScale * (left + right) * Math.cos(gamma),
    right: normalScale * (right - left) * Math.sin(gamma),
    drag: normalScale * (0.14 * (left * left + right * right) +
      0.025 * (surfaces.leftTaileron ** 2 + surfaces.rightTaileron ** 2)),
  };
}

/**
 * Evaluate full 6DOF airframe aerodynamic forces and moments using:
 * - 10 spanwise blade-element strips with propwash, Wieselsberger ground effect,
 *   organic adverse yaw, and post-stall autorotation
 * - Fuselage parasite & crossflow forces
 * - Coupled 2-panel V-tail with dihedral stability scaling and wing downwash lag
 */
export function evaluateAirframeAero(
  p,
  aero,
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
  stallInfo,
  inGearContact,
  downwashRad
) {
  const separation = stallInfo.stallSeverity * smoothStep(
    aero.stallAlphaRad,
    aero.stallAlphaRad + 34 * DEG2RAD,
    Math.abs(alphaRad)
  );
  const aileronEff = 1 - 0.94 * separation;
  const aileronDeltaAlpha = aero.aileronGeomGain * aileronEff;

  let fxWing = 0;
  let fzWing = 0;
  let lWing = 0;
  let nWing = 0;
  let clAreaSum = 0;
  let cdAreaSum = 0;
  let propwashSum = 0;
  let propwashCount = 0;
  let leftStalled = 0;
  let rightStalled = 0;

  for (let i = 0; i < aero.strips.length; i++) {
    const strip = aero.strips[i];
    const propWash = strip.propSide === 0
      ? 0.28 * prop.slipstreamL
      : strip.propSide === 1
        ? 0.28 * prop.slipstreamR
        : 0;
    if (strip.propSide >= 0) {
      propwashSum += propWash;
      propwashCount++;
    }

    // Prandtl finite-wing spanwise velocity coupling (~0.28 gives analytical Cl_r = CL/4) and finite roll damping.
    const uStrip = u - 0.28 * omegaEff[2] * strip.y + propWash;
    const rollCoupling = 0.62 * (1 - 0.45 * separation);
    const wStrip = w + rollCoupling * omegaEff[0] * strip.y;
    const chordSpeed = Math.hypot(uStrip, wStrip);

    const upStrip = Math.max(0, up - axes.right[2] * strip.y);
    const ge = clamp(1 - upStrip / p.wingspanM, 0, 1);

    const alphaFlow = airflowAlpha(uStrip, v, wStrip, inGearContact);
    const twistScale = smoothStep(
      aero.stallAlphaRad + 0.05 * DEG2RAD,
      aero.stallAlphaRad + 5.0 * DEG2RAD,
      Math.abs(alphaFlow)
    );
    const alphaSec = alphaFlow + strip.twistRad * twistScale;
    const aileronDelta = -aileronDeltaAlpha * strip.aileronSign * strip.aileronWeight * ctrl.uRoll;
    const clAil = p.clAlpha * aileronDelta * (1 - 0.88 * separation);

    if (Math.abs(alphaSec) > aero.stallAlphaRad && airspeed > 1.0) {
      if (strip.y < 0) leftStalled++;
      else rightStalled++;
    }

    const minClStrip = -Math.min(1.05, p.clMax);
    const clStrip = clamp(
      computeAirfoilCL(alphaSec, p, aero.stallAlphaRad) * (1 + 0.14 * ge) + clAil,
      minClStrip * 1.15,
      p.clMax * 1.15
    );
    const kStrip = aero.kInduced * (1 - 0.45 * ge);
    const cdWingStrip = computeAirfoilCD(alphaFlow, clStrip, kStrip, aero.stallAlphaRad);

    const qStrip = 0.5 * p.rho * chordSpeed * chordSpeed * strip.area;
    const liftPerV = chordSpeed > 1e-6 ? (qStrip * clStrip) / chordSpeed : 0;
    const dragPerV = chordSpeed > 1e-6 ? (qStrip * cdWingStrip) / chordSpeed : 0;

    const dX = -dragPerV * uStrip + liftPerV * wStrip;
    const dZ = -dragPerV * wStrip - liftPerV * uStrip;
    fxWing += dX;
    fzWing += dZ;
    lWing += strip.y * dZ;
    nWing += -strip.y * dX;

    clAreaSum += clStrip * strip.area;
    cdAreaSum += cdWingStrip * strip.area;
  }

  const clMean = clAreaSum / p.wingAreaM2;
  const cdMean = p.cd0 + cdAreaSum / p.wingAreaM2;

  // Airframe fuselage & profile parasite drag along velocity vector + sideforce
  const qArea = 0.5 * p.rho * airspeed * airspeed * p.wingAreaM2;
  const sideFlow = Math.sin(betaRad);
  const fzFuseDrag = qArea * (p.cd0 + 0.75 * sideFlow * sideFlow);
  const fuseDragPerV = airspeed > 0 ? fzFuseDrag / airspeed : 0;

  const fxAero = fxWing - fuseDragPerV * u;
  const fyAero = -fuseDragPerV * v - qArea * 1.05 * sideFlow * Math.cos(betaRad);
  const fzAero = fzWing - fuseDragPerV * w;

  // Tail forces & coupled moments
  const tail = evaluateTailForce(p, aero, ctrl, u, prop.totalThrust);
  const fxBody = prop.totalThrust + fxAero - prop.drag - tail.drag;
  const fyBody = fyAero + tail.right;
  const fzBody = fzAero + tail.down;

  const qBar = 0.5 * p.rho * airspeed * airspeed;
  const qSb = qBar * p.wingAreaM2 * p.wingspanM;
  const qSc = qBar * p.wingAreaM2 * p.meanChordM;
  const vEff = Math.max(airspeed, 0.25);
  const inv2V = airspeed > 2.0 ? 1 / (2 * airspeed) : 0;
  const pHat = omegaEff[0] * p.wingspanM * inv2V;
  const qHat = omegaEff[1] * p.meanChordM * inv2V;
  const rHat = omegaEff[2] * p.wingspanM * inv2V;

  // Linearized axial inflow scaling keeps lift-induced cross-couplings physical at high AoA
  const liftRatio = clMean / 0.44;
  const axialPressureFraction = 1 - separation * (1 - (Math.max(0, u) / vEff) ** 2);

  // Wing roll moment comes organically from 10 strips (Cl_p, Cl_r) + dihedral stability + nonlinear spin damping
  const lowSpeedDropFactor = clamp(
    (p.cruiseSpeedMs * 0.88 - airspeed) / Math.max(2.0, p.stallSpeed1gMs * 0.48),
    0.12,
    1.0
  );
  const onsetDrop = stallInfo.wingDropDir * stallInfo.stallSeverity * Math.exp(-stallInfo.stallTimeS / 0.8);
  const lExtra = qSb * (
    -0.06 * betaRad -
    0.9 * Math.abs(pHat) * pHat
  ) + aero.tailHeightM * tail.right + onsetDrop * lowSpeedDropFactor * 0.035 * qSb;
  const lAero = lWing + lExtra;

  // Pitch moment includes lagged wing downwash hitting the V-tail (cm_alphaDot effect)
  const downwashTargetRad = clamp((2 * clMean) / (Math.PI * p.aspectRatio), -0.35, 0.35);
  const downwashLagRad = downwashTargetRad - downwashRad;
  const downwashDamp = -0.85 * downwashLagRad * clamp((Math.max(0, u) / vEff), 0, 1);
  const stallNoseDrop = -0.45 * separation * Math.sin(alphaRad);
  const cmPitch = aero.elevDihedralFactor ** 2 *
    (aero.cm0 + CM_ALPHA * Math.sin(alphaRad) - 11.5 * qHat + downwashDamp) + stallNoseDrop;
  const mAero = qSc * cmPitch + aero.tailArmM * tail.down;

  // Organic strip adverse yaw + calibrated aileron-profile adverse yaw proportional to wing C_L
  // (nWing already supplies organic Cn_p and wing yaw damping)
  const profileAdverseYaw = -0.015 * liftRatio * axialPressureFraction * (1 + 0.6 * separation) * ctrl.uRoll;
  const cnYaw =
    aero.rudDihedralFactor ** 2 *
      ((0.032 + 0.22 * stallInfo.stallSeverity * Math.abs(sideFlow)) * sideFlow - 0.19 * rHat) -
    0.65 * separation * Math.abs(rHat) * rHat +
    profileAdverseYaw;
  const nAero = nWing + qSb * cnYaw - aero.tailArmM * tail.right + prop.yawMomentNm;

  return {
    fxBody,
    fyBody,
    fzBody,
    wingNormalN: -fzAero,
    lAero,
    mAero,
    nAero,
    tail,
    clMean,
    cdMean,
    leftStallFrac: leftStalled / 5,
    rightStallFrac: rightStalled / 5,
    downwashTargetRad,
    propwashMs: propwashCount > 0 ? propwashSum / propwashCount : 0,
  };
}
