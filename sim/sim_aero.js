/**
 * 10-Station Blade-Element Wing & Multi-Tail Aerodynamics Engine
 * Supports V-Tail, Inverted V-Tail (TB2), T-Tail (Deep Stall), Conventional,
 * Cruciform, Twin-Boom H-Tail & Flying Wing, plus Planform, Wingtips, Washout & Fuselage.
 * Pure ES Module — zero DOM / browser dependencies.
 */

import {
  TAIL_TYPES,
  WING_MOUNTS,
  WING_PLANFORMS,
  WINGTIP_TYPES,
  FUSELAGE_TYPES,
} from './sim_airframe_calc.js';

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const CM_ALPHA = -0.36;
export const PILOT_PROPWASH_FACTOR = 0.42;
export const STANDARD_PROPWASH_FACTOR = 0.28;
// Existing pilot-model criterion for a separated section, also used for the loaded wing.
export const STALLED_SEPARATION = 0.35;

const STRIP_YNORM = [-0.9, -0.7, -0.5, -0.3, -0.1, 0.1, 0.3, 0.5, 0.7, 0.9];
const STRIP_CHORD_WEIGHTS = [0.82, 0.94, 1.04, 1.10, 1.10, 1.10, 1.10, 1.04, 0.94, 0.82];
const STRIP_WASHOUT_DEG = [-0.35, -0.15, 0.0, 0.15, 0.35, 0.35, 0.15, 0.0, -0.15, -0.35];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothStep(edge0, edge1, x) {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function panelCL(loading) {
  return loading / Math.sqrt(1 + (loading / 1.70) ** 2);
}

function attachedAirfoilCL(alphaRad, p, stallAlphaRad) {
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

  return preShape;
}

/** Static polar used by the standard model. */
export function computeAirfoilCL(alphaRad, p, stallAlphaRad = p.stallAlphaDeg * DEG2RAD) {
  const minCl = -Math.min(1.05, p.clMax);
  const preShape = attachedAirfoilCL(alphaRad, p, stallAlphaRad);
  const postEnd = Math.max(stallAlphaRad + 5.5 * DEG2RAD, 20.5 * DEG2RAD);
  const postBlend = smoothStep(stallAlphaRad, postEnd, Math.abs(alphaRad));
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
  // Spanwise velocity alone cannot define incidence in the chord-normal plane.
  const chordSpeed = Math.hypot(u, w);
  if (chordSpeed < 0.5) return 0;
  const speed = Math.hypot(chordSpeed, v);
  if ((onGround || speed < 2) && Math.abs(u) <= 0.5 * Math.abs(v)) {
    return Math.atan2(w, Math.hypot(u, 0.5 * v, 0.25));
  }
  return Math.atan2(w, u);
}

export function createAeroState() {
  return {
    downwashRad: 0,
    // The sign records which side separated during a positive or negative incidence excursion.
    stripSep: Array(STRIP_YNORM.length).fill(0),
    stripSepTarget: Array(STRIP_YNORM.length).fill(0),
  };
}

function ownLookup(map, key, fallback) {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : fallback;
}

/** Precompute derived stability constants and 10 spanwise wing strips for active profile. */
export function deriveAeroConstants(p) {
  const tailMeta = ownLookup(TAIL_TYPES, p?.tailType, TAIL_TYPES.v_tail);
  const mountMeta = ownLookup(WING_MOUNTS, p?.wingMount, WING_MOUNTS.mid);
  const planMeta = ownLookup(WING_PLANFORMS, p?.wingPlanform, WING_PLANFORMS.tapered);
  const tipMeta = ownLookup(WINGTIP_TYPES, p?.wingtipType, WINGTIP_TYPES.standard);
  const fuseMeta = ownLookup(FUSELAGE_TYPES, p?.fuselageType, FUSELAGE_TYPES.streamlined);

  const wingDihedralDeg = clamp(Number.isFinite(p?.wingDihedralDeg) ? p.wingDihedralDeg : 0, -5, 20);
  const wingSweepDeg = clamp(Number.isFinite(p?.wingSweepDeg) ? p.wingSweepDeg : 0, 0, 35);
  const wingWashoutDeg = clamp(Number.isFinite(p?.wingWashoutDeg) ? p.wingWashoutDeg : 0, -2, 5);
  const tailArmRatio = clamp(Number.isFinite(p?.tailArmRatio) ? p.tailArmRatio : 1.0, 0.70, 1.45);
  const aileronDiffPct = clamp(Number.isFinite(p?.aileronDiffPct) ? p.aileronDiffPct : 0, 0, 60);
  const cgOffsetMacPct = clamp(Number.isFinite(p?.cgOffsetMacPct) ? p.cgOffsetMacPct : 0, -10, 12);

  const mEff = p.totalMassKg ?? p.massKg;
  const effectiveAR = p.aspectRatio * (1 + tipMeta.arBonus);
  const kInduced = 1 / (Math.PI * p.aspectRatio * p.oswaldE);
  const stallAlphaRad = p.stallAlphaDeg * DEG2RAD;
  const qCruise = 0.5 * p.rho * p.cruiseSpeedMs * p.cruiseSpeedMs;
  const clCruise = (mEff * p.gravity) / (qCruise * p.wingAreaM2);
  const alphaCruiseRad = (clCruise - p.cl0) / p.clAlpha;
  const alphaCruiseDeg = clamp(alphaCruiseRad * RAD2DEG, -5.0, p.stallAlphaDeg - 2.0);
  const cmAlphaEff = CM_ALPHA * clamp((tailMeta.baseStaticMargin * tailArmRatio - cgOffsetMacPct / 100) / 0.14, -0.4, 2.5);
  const cm0 = -cmAlphaEff * Math.sin(alphaCruiseDeg * DEG2RAD);
  const dihedralRad = p.vTailDihedralDeg * DEG2RAD;
  const isAnyV = tailMeta.id === 'v_tail' || tailMeta.id === 'inverted_v_tail';
  const elevDihedralFactor = isAnyV ? Math.cos(dihedralRad) / Math.SQRT1_2 : 1.0;
  const rudDihedralFactor = isAnyV ? Math.sin(dihedralRad) / Math.SQRT1_2 : 1.0;

  const halfSpan = p.wingspanM * 0.5;
  const chordWeights = planMeta.chordWeights || STRIP_CHORD_WEIGHTS;
  const weightSum = chordWeights.reduce((acc, w) => acc + w, 0);
  const rawTwist = STRIP_YNORM.map((yn, i) => STRIP_WASHOUT_DEG[i] - wingWashoutDeg * (Math.abs(yn) - 0.45));
  const twistWeightedSum = rawTwist.reduce((acc, d, i) => acc + d * chordWeights[i], 0);
  const twistOffset = twistWeightedSum / weightSum;

  const isSingleTractor = p?.motorLayout === 'single_tractor';
  const isPusher = p?.motorLayout === 'single_pusher' || p?.motorLayout === 'twin_pusher';
  const strips = STRIP_YNORM.map((yn, i) => {
    const area = p.wingAreaM2 * (chordWeights[i] / weightSum);
    const absY = Math.abs(yn);
    const propSide = isPusher
      ? -1
      : isSingleTractor
        ? (absY <= 0.35 ? 2 : -1)
        : (Math.abs(absY - 0.4) <= 0.12 ? (yn < 0 ? 0 : 1) : -1);
    return {
      y: yn * halfSpan,
      area,
      twistRad: (rawTwist[i] - twistOffset) * DEG2RAD,
      aileronWeight: absY >= 0.48 ? 1.0 : 0.0,
      flapWeight: absY < 0.48 ? 1.0 : 0.0,
      aileronSign: yn < 0 ? -1 : 1,
      propSide,
    };
  });

  const aileronAreaArmSum = strips.reduce((sum, s) => sum + s.aileronWeight * s.area * Math.abs(s.y), 0);
  const aileronGeomGain = aileronAreaArmSum > 1e-6
    ? (0.14 * p.wingAreaM2 * p.wingspanM) / (p.clAlpha * aileronAreaArmSum)
    : 0.35;

  const pilot = p?.realismMode === 'pilot';
  const clBeta = pilot
    ? -0.02 - 0.011 * wingDihedralDeg + (mountMeta.clBetaBonus || 0) * 1.4 - 0.0018 * wingSweepDeg + (tipMeta.clBetaBonus || 0)
    : -0.06 - 0.003 * wingDihedralDeg + (mountMeta.clBetaBonus || 0) - 0.0015 * wingSweepDeg + (tipMeta.clBetaBonus || 0);
  const cnBetaBase = pilot
    ? 0.095
    : 0.032 + 0.0035 * Math.max(0, wingDihedralDeg);
  const baseTailArm = 0.50 * Math.sqrt((p.wingspanM / 1.4) * (p.meanChordM / 0.25));

  return {
    kInduced,
    effectiveAR,
    tailMeta,
    planMeta,
    tipMeta,
    fuseMeta,
    tailType: tailMeta.id,
    tailArmRatio,
    aileronDiffPct,
    tailArmM: baseTailArm * tailMeta.tailArmScale * tailArmRatio,
    tailHeightM: 0.11 * Math.sqrt(p.wingAreaM2 / 0.35),
    panelAreaM2: (0.041 * p.wingAreaM2) / 0.35,
    stallAlphaRad,
    alphaCruiseRad,
    alphaCruiseDeg,
    cmAlphaEff,
    cm0,
    clBeta,
    cnBetaBase,
    elevDihedralFactor,
    rudDihedralFactor,
    strips,
    aileronGeomGain,
  };
}

/** Multi-tail aerodynamic control forces, inverted-V geometry, deep-stall blanking & drag. */
export function evaluateTailForce(p, aero, surfaces, u, totalThrust, prop = null, alphaRad = 0, separatedWake = 1) {
  const tailType = aero.tailType || 'v_tail';
  const pilot = p?.realismMode === 'pilot';
  const diskArea = (0.12 * p.wingAreaM2) / 0.35;
  let qBoost = 0;
  if (p?.motorLayout !== 'single_pusher' && p?.motorLayout !== 'twin_pusher') {
    if (p?.motorLayout === 'single_tractor' && prop?.slipstreamCenter) {
      const slipScale = pilot ? 1.35 : 1.0;
      const vs = prop.slipstreamCenter * slipScale;
      qBoost = 2 * Math.max(0, u) * vs + vs * vs;
    } else {
      // Twin wing-mounted motors sit outboard; partial slipstream washes V-tail tips
      qBoost = ((pilot ? 0.22 : 0.7) * totalThrust) / (p.rho * diskArea);
    }
  }
  const pressure = 0.5 * p.rho * (Math.max(0, u) ** 2 + qBoost);
  const normalScale = pressure * aero.panelAreaM2;

  if (tailType === 'flying_wing') {
    const uElev = clamp(surfaces.uElev ?? 0.5 * ((surfaces.leftTaileron || 0) + (surfaces.rightTaileron || 0)), -1, 1);
    return {
      down: normalScale * 0.25 * uElev,
      right: 0,
      drag: normalScale * 0.03 * uElev * uElev,
      deepStallFactor: 0,
    };
  }

  if (tailType === 'v_tail' || tailType === 'inverted_v_tail') {
    const collective = 0.5 * (surfaces.leftTaileron + surfaces.rightTaileron);
    const differential = 0.5 * (surfaces.leftTaileron - surfaces.rightTaileron);
    // Pilot mode drives 100%/100% additive V-tail mix with calibrated elevator/rudder slope
    const eSlope = pilot ? 3.55 : 7.70;
    const rSlope = pilot ? 2.15 : 5.40;
    const left = panelCL(eSlope * collective + rSlope * differential);
    const right = panelCL(eSlope * collective - rSlope * differential);
    const sign = tailType === 'inverted_v_tail' ? -1 : 1;
    const gamma = sign * p.vTailDihedralDeg * DEG2RAD;
    return {
      down: normalScale * (left + right) * Math.cos(gamma),
      right: normalScale * (right - left) * Math.sin(gamma),
      drag: normalScale * (0.14 * (left * left + right * right) +
        0.025 * (surfaces.leftTaileron ** 2 + surfaces.rightTaileron ** 2)),
      deepStallFactor: 0,
    };
  }

  const uElev = clamp(surfaces.uElev ?? (surfaces.leftTaileron + surfaces.rightTaileron), -1, 1);
  const uRud = clamp(surfaces.uRud ?? (surfaces.leftTaileron - surfaces.rightTaileron), -1, 1);
  const alphaDeg = alphaRad * RAD2DEG;
  let deepStallFactor = 0;
  let elevEff = 1.0;
  if (tailType === 't_tail') {
    deepStallFactor = separatedWake * smoothStep(p.stallAlphaDeg + 4.0, p.stallAlphaDeg + 20.0, alphaDeg);
    elevEff = 1 - 0.78 * deepStallFactor;
  } else if (tailType === 'cruciform') {
    deepStallFactor = separatedWake * smoothStep(p.stallAlphaDeg + 8.0, p.stallAlphaDeg + 26.0, alphaDeg);
    elevEff = 1 - 0.35 * deepStallFactor;
  }
  const endPlate = aero.tailMeta?.endPlateFactor ?? 1.0;
  const eGain = pilot ? 3.2 : 7.70;
  const rGain = pilot ? -2.4 : -5.40;
  const cElev = panelCL(eGain * uElev * elevEff) * Math.SQRT1_2 * 2;
  const cRud = panelCL(rGain * uRud * endPlate * 0.88) * Math.SQRT1_2 * 2;
  return {
    down: normalScale * cElev,
    right: normalScale * cRud,
    drag: normalScale * (0.09 * (cElev * cElev + cRud * cRud) + 0.025 * (uElev * uElev + uRud * uRud)),
    deepStallFactor,
  };
}

/** Evaluate full 6DOF airframe aerodynamic forces and moments across wing, fuselage & tail. */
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
  downwashRad,
  wingHealth = null,
  stripSep = null,
  stripSepTarget = null
) {
  const halfSpanM = Math.max(0.1, p.wingspanM * 0.5);
  const pilot = p?.realismMode === 'pilot';
  let separation = pilot ? 0
    : stallInfo.stallSeverity * smoothStep(aero.stallAlphaRad, aero.stallAlphaRad + 34 * DEG2RAD, Math.abs(alphaRad));
  const aileronEff = pilot ? 1.0 : 1 - 0.94 * separation;
  const aileronDeltaAlpha = aero.aileronGeomGain * aileronEff;
  const flapPos = p?.hasFlaps ? clamp(Number(ctrl.flapPos) || 0, 0, 1) : 0;
  const diffFrac = (aero.aileronDiffPct || 0) / 100;
  const mountZ = p?.wingMount === 'high' ? -0.040 : p?.wingMount === 'low' ? 0.032 : 0.0;
  const dihRad = clamp(Number(p?.wingDihedralDeg) || 0, -5, 20) * DEG2RAD;
  const propWashFactor = pilot ? PILOT_PROPWASH_FACTOR : STANDARD_PROPWASH_FACTOR;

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
  let wingPressureArea = 0;
  let separatedLoad = 0;
  let signedSeparatedLoad = 0;

  for (let i = 0; i < aero.strips.length; i++) {
    const strip = aero.strips[i];
    const signedHistory = pilot && stripSep ? stripSep[i] : 0;
    const sepStrip = Math.abs(signedHistory);
    const propWash = strip.propSide === 0
      ? propWashFactor * prop.slipstreamL
      : strip.propSide === 1
        ? propWashFactor * prop.slipstreamR
        : strip.propSide === 2
          ? propWashFactor * (prop.slipstreamCenter || 0)
          : 0;
    if (strip.propSide >= 0) {
      propwashSum += propWash;
      propwashCount++;
    }

    const yawCoupling = pilot ? (0.45 + 0.55 * sepStrip) : 0.28;
    const uStrip = u - yawCoupling * omegaEff[2] * strip.y + propWash;
    const rollCoupling = pilot
      ? (0.62 + 0.38 * sepStrip)
      : 0.62 * (1 - 0.45 * separation);
    const wStrip = w + rollCoupling * omegaEff[0] * strip.y;
    const chordSpeed = Math.hypot(uStrip, wStrip);
    const qStrip = 0.5 * p.rho * chordSpeed * chordSpeed * strip.area;

    const upStrip = pilot
      ? Math.max(0.02, up - axes.right[2] * strip.y - axes.down[2] * (mountZ - Math.abs(strip.y) * Math.sin(dihRad)))
      : Math.max(0, up - axes.right[2] * strip.y);
    const hbStrip = upStrip / Math.max(0.2, p.wingspanM);
    const phiGe = hbStrip < 1.0 ? clamp((16 * hbStrip * hbStrip) / (1 + 16 * hbStrip * hbStrip), 0.22, 1.0) : 1.0;
    const ge = pilot ? 1 - phiGe : clamp(1 - upStrip / p.wingspanM, 0, 1);

    const alphaFlow = airflowAlpha(uStrip, v, wStrip, inGearContact);
    const twistScale = Math.abs(p?.wingWashoutDeg || 0) > 0.01
      ? 1.0
      : smoothStep(aero.stallAlphaRad + 0.05 * DEG2RAD, aero.stallAlphaRad + 5.0 * DEG2RAD, Math.abs(alphaFlow));
    let aileronDelta = -aileronDeltaAlpha * strip.aileronSign * strip.aileronWeight * ctrl.uRoll;
    if (aileronDelta > 0 && diffFrac > 0) {
      aileronDelta *= 1 - diffFrac;
    }
    const hSide = strip.y < 0 ? (wingHealth?.left ?? 1) : (wingHealth?.right ?? 1);
    const outerDamaged = hSide < 0.999 && Math.abs(strip.y) >= 0.42 * halfSpanM;
    const ailDamScale = outerDamaged ? (hSide < 0.5 ? 0.15 : hSide) : 1;

    const geAlphaShift = pilot ? ge * 0.048 * Math.sign(alphaFlow || 1) : 0;
    const flapStallShift = pilot ? flapPos * strip.flapWeight * (2.5 * DEG2RAD) : 0;
    const stripStallAlpha = Math.max(6 * DEG2RAD, aero.stallAlphaRad - flapStallShift);
    const flapLift = flapPos * strip.flapWeight * 0.85;
    const cdFlap = flapPos > 0 ? strip.flapWeight * 0.055 * (flapPos ** 1.4) : 0;
    const minClStrip = -Math.min(1.05, p.clMax);

    let clStrip;
    let cdWingStrip;
    let alphaSec;
    if (pilot) {
      // Apply aileron effective camber AoA shift directly inside alphaSec -> authentic stall roll-reversal!
      alphaSec = alphaFlow + strip.twistRad * twistScale + geAlphaShift + aileronDelta * ailDamScale;
      const clPotential = attachedAirfoilCL(alphaSec, p, stripStallAlpha);
      const clSeparated = 1.42 * Math.sin(alphaSec) * Math.cos(alphaSec) + 0.24 * aileronDelta * ailDamScale * Math.cos(alphaSec);
      // Share this section's incidence between the unsteady force law and its equilibrium target.
      // Only the first force evaluation of a substep writes targets. RK stages read the state.
      const side = Math.sign(alphaSec);
      let sepTotal = Math.max(0, signedHistory * side);
      if (stripSepTarget || !stripSep) {
        const hysteresis = sepTotal > STALLED_SEPARATION ? 3.5 * DEG2RAD : 0;
        const onset = Math.max(4 * DEG2RAD, stripStallAlpha - hysteresis);
        const target = chordSpeed <= 1 ? 0
          : smoothStep(onset, onset + 6.5 * DEG2RAD, Math.abs(alphaSec));
        if (stripSepTarget) stripSepTarget[i] = side * target;
        if (!stripSep) sepTotal = target;
      }
      const clFlap = flapLift * (1 - 0.5 * sepTotal);
      clStrip = clamp(clPotential * (1 - sepTotal) + clSeparated * sepTotal + clFlap, minClStrip, p.clMax + clFlap);
      const kStrip = aero.kInduced * phiGe;
      cdWingStrip = (1 - sepTotal) * kStrip * clStrip * clStrip + sepTotal * 1.38 * Math.sin(alphaSec) ** 2 + cdFlap;
      wingPressureArea += qStrip;
      if (chordSpeed > 1.0) {
        separatedLoad += qStrip * sepTotal;
        signedSeparatedLoad += qStrip * sepTotal * side;
        if (sepTotal > STALLED_SEPARATION) {
          if (strip.y < 0) leftStalled++;
          else rightStalled++;
        }
      }
    } else {
      alphaSec = alphaFlow + strip.twistRad * twistScale;
      const clFlap = flapLift * (1 - 0.5 * separation);
      const clAil = p.clAlpha * aileronDelta * (1 - 0.88 * separation) * ailDamScale;
      if (Math.abs(alphaSec) > aero.stallAlphaRad && chordSpeed > 1.0) {
        if (strip.y < 0) leftStalled++;
        else rightStalled++;
      }
      clStrip = clamp(
        computeAirfoilCL(alphaSec, p, stripStallAlpha) * (1 + 0.14 * ge) + clAil + clFlap,
        minClStrip * 1.15,
        (p.clMax + clFlap) * 1.15
      );
      const kStrip = aero.kInduced * (1 - 0.45 * ge);
      cdWingStrip = computeAirfoilCD(alphaFlow, clStrip, kStrip, stripStallAlpha) + cdFlap;
    }

    if (outerDamaged) {
      clStrip *= hSide;
      cdWingStrip += (1 - hSide) * 0.14;
    }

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
  const signedWingSeparation = wingPressureArea > 0 ? signedSeparatedLoad / wingPressureArea : 0;
  if (pilot && wingPressureArea > 0) separation = separatedLoad / wingPressureArea;
  const cdMean = p.cd0 + cdAreaSum / p.wingAreaM2;

  const qArea = 0.5 * p.rho * airspeed * airspeed * p.wingAreaM2;
  const sideFlow = Math.sin(betaRad);
  const fzFuseDrag = qArea * (p.cd0 + 0.75 * sideFlow * sideFlow);
  const fuseDragPerV = airspeed > 0 ? fzFuseDrag / airspeed : 0;
  const sideScale = aero.fuseMeta?.sideForceScale ?? 1.0;

  const fxAero = fxWing - fuseDragPerV * u;
  const sideCoeff = pilot ? (aero.tailType === 'flying_wing' ? 0.22 : 0.52) : 1.05;
  const fyAero = -fuseDragPerV * v - qArea * sideCoeff * sideScale * sideFlow * Math.cos(betaRad);
  const fzAero = fzWing - fuseDragPerV * w;

  const tail = evaluateTailForce(p, aero, ctrl, u, prop.totalThrust, prop, alphaRad,
    pilot ? Math.max(0, signedWingSeparation) : 1);
  const propDragPerV = airspeed > 0 ? prop.drag / airspeed : 0;
  const fxBody = prop.totalThrust + fxAero - u * propDragPerV - tail.drag;
  const fyBody = fyAero + tail.right - v * propDragPerV;
  const fzBody = fzAero + tail.down - w * propDragPerV;

  const qBar = 0.5 * p.rho * airspeed * airspeed;
  const qSb = qBar * p.wingAreaM2 * p.wingspanM;
  const qSc = qBar * p.wingAreaM2 * p.meanChordM;
  const vEff = Math.max(airspeed, 0.25);
  const inv2V = airspeed > 2.0 ? 1 / (2 * airspeed) : 0;
  const pHat = omegaEff[0] * p.wingspanM * inv2V;
  const qHat = omegaEff[1] * p.meanChordM * inv2V;
  const rHat = omegaEff[2] * p.wingspanM * inv2V;

  const liftRatio = clMean / 0.44;
  const axialPressureFraction = 1 - separation * (1 - (Math.max(0, u) / vEff) ** 2);

  const lowSpeedDropFactor = pilot
    ? 1.0
    : clamp((p.cruiseSpeedMs * 0.88 - airspeed) / Math.max(2.0, p.stallSpeed1gMs * 0.48), 0.12, 1.0);
  // In pilot mode each section's lift loss already contributes its rolling moment.
  const onsetDrop = pilot ? 0
    : stallInfo.wingDropDir * stallInfo.stallSeverity * Math.exp(-stallInfo.stallTimeS / 0.8);
  const tailRollArm = aero.tailType === 'inverted_v_tail' ? -aero.tailHeightM : aero.tailHeightM;
  const rollSpinBrake = pilot ? -0.08 * pHat : -0.9 * Math.abs(pHat) * pHat;
  const lExtra = qSb * (aero.clBeta * betaRad + rollSpinBrake) +
    tailRollArm * tail.right +
    onsetDrop * lowSpeedDropFactor * 0.035 * qSb;
  const lAero = lWing + lExtra + (prop.rollTorqueNm || 0);

  const downwashTargetRad = clamp((2 * clMean) / (Math.PI * (aero.effectiveAR || p.aspectRatio)), -0.35, 0.35);
  const downwashLagRad = downwashTargetRad - downwashRad;
  const downwashDamp = -0.85 * downwashLagRad * clamp(Math.max(0, u) / vEff, 0, 1);
  const tTailStallLoss = aero.tailType === 't_tail' ? 1 - 0.50 * (tail.deepStallFactor || 0) : 1.0;
  const stallNoseDrop = aero.tailType === 't_tail' && (tail.deepStallFactor || 0) > 0.35
    ? -0.10 * separation * Math.sin(alphaRad)
    : -0.45 * separation * Math.sin(alphaRad);
  const cmqBase = pilot ? 9.2 : 11.5;
  const cmqFactor = (aero.tailMeta?.cmqFactor ?? 1.0) * tTailStallLoss;
  const tailArmSq = (aero.tailArmRatio || 1.0) ** 2;
  const elevonPitch = aero.tailType === 'flying_wing' ? 0.36 * clamp(ctrl.uElev ?? 0, -1, 1) : 0;
  const flapPitch = -0.06 * flapPos;
  const cmPitch = aero.elevDihedralFactor ** 2 *
    (aero.cm0 + aero.cmAlphaEff * tTailStallLoss * Math.sin(alphaRad) - cmqBase * cmqFactor * tailArmSq * qHat + downwashDamp) +
    stallNoseDrop + elevonPitch + flapPitch;
  const hbBody = clamp(up / Math.max(0.2, p.wingspanM), 0.05, 1.5);
  const phiGeTail = hbBody < 1.0 ? clamp((16 * hbBody * hbBody) / (1 + 16 * hbBody * hbBody), 0.25, 1.0) : 1.0;
  const gePitchDown = pilot ? -0.028 * (1 - phiGeTail) * clMean * qSc : 0;
  const mAero = qSc * cmPitch + aero.tailArmM * tail.down + (prop.pitchMomentNm || 0) + gePitchDown;

  const profileAdverseYaw = pilot
    ? -0.003 * (1 - 1.5 * diffFrac) * axialPressureFraction * ctrl.uRoll
    : -0.015 * (1 - 0.65 * diffFrac) * liftRatio * axialPressureFraction * (1 + 0.6 * separation) * ctrl.uRoll;
  const dirFactor = (aero.tailMeta?.endPlateFactor ?? 1.0) * (aero.tailArmRatio || 1.0);
  const cnBetaTip = aero.tipMeta?.cnBetaBonus ?? 0;
  const cnrBase = pilot ? 0.115 * (aero.tailArmRatio || 1.0) : 0.19;
  const stallWeathercock = pilot ? 0 : 0.22 * stallInfo.stallSeverity * Math.abs(sideFlow);
  const yawSpinBrake = pilot ? -0.07 * rHat : -0.65 * separation * Math.abs(rHat) * rHat;
  const cnYaw =
    dirFactor * aero.rudDihedralFactor ** 2 *
      (((aero.cnBetaBase ?? 0.032) + cnBetaTip + stallWeathercock) * sideFlow - cnrBase * rHat) +
    yawSpinBrake +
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
    signedWingSeparation,
    leftStallFrac: leftStalled / 5,
    rightStallFrac: rightStalled / 5,
    downwashTargetRad,
    propwashMs: propwashCount > 0 ? propwashSum / propwashCount : 0,
    deepStallFactor: tail.deepStallFactor || 0,
  };
}
