/**
 * Multi-Configuration Undercarriage & Coulomb Ground Contact Model
 * Supports Tricycle, Taildragger (nose-up sit & ground-loop), and Belly Skid / Hand-Launch.
 * Pure ES Module — zero DOM / browser dependencies.
 */

const DEG2RAD = Math.PI / 180;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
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

function nedToBody(axes, vNed) {
  const { forward, right, down } = axes;
  return [
    forward[0] * vNed[0] + forward[1] * vNed[1] + forward[2] * vNed[2],
    right[0] * vNed[0] + right[1] * vNed[1] + right[2] * vNed[2],
    down[0] * vNed[0] + down[1] * vNed[1] + down[2] * vNed[2],
  ];
}

function smoothStep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Evaluate landing gear / belly skid contact forces, braking, wheel steering,
 * taildragger ground-loop tendency, and exact r x F body torques.
 */
export function evaluateLandingGear(ctx) {
  const {
    params,
    posNed,
    velNed,
    omegaBody,
    axes,
    euler,
    fExtNed,
    ctrl,
    brakeInput,
    armed,
    fcState,
    waitingState,
    onRunway,
    landingEvent,
    flightTimeS,
    airspeed,
    dtSub,
  } = ctx;

  const groundDown = Number.isFinite(ctx.groundDown) ? ctx.groundDown : 0;
  const up = -posNed[2] + groundDown;
  const scale = clamp(params.wingspanM / 1.4, 0.4, 3.0);
  if (up > params.gearHeightM + 0.60 * scale) {
    return { fGearNed: [0, 0, 0], tauGearBody: [0, 0, 0], totalNormalUp: 0, anyContact: false };
  }

  const effMassTotal = params.totalMassKg ?? params.massKg;
  const pilotRealism = Boolean(ctx.pilotRealism);
  const gearType = params.gearType || 'tricycle';
  const gearCollapsed = Boolean(ctx.gearCollapsed);
  const effGearType = gearCollapsed ? 'belly_handlaunch' : gearType;
  const effGearH = gearCollapsed ? Math.min(params.gearHeightM, 0.08) : params.gearHeightM;
  const massRatio = effMassTotal / 6.0;
  const kTotal = 2800 * massRatio;
  const cTotal = (pilotRealism ? 85.0 : 194.4) * massRatio;
  const yMain = 0.22 * scale;

  let wheels;
  let targetGroundPitchDeg = 0;
  let isBelly = false;
  if (effGearType === 'taildragger') {
    const xMain = 0.14 * scale;
    const xTail = -0.52 * scale;
    const wTail = xMain / (xMain - xTail);
    const wMain = 0.5 * (1 - wTail);
    targetGroundPitchDeg = 7.5;
    wheels = [
      { posBody: [xMain, -yMain, effGearH], weight: wMain, steerable: false, braked: true },
      { posBody: [xMain, yMain, effGearH], weight: wMain, steerable: false, braked: true },
      { posBody: [xTail, 0, effGearH * 0.45], weight: wTail, steerable: true, braked: false },
    ];
  } else if (effGearType === 'belly_handlaunch') {
    isBelly = true;
    const ySkid = pilotRealism ? 0.07 * scale : 0;
    wheels = [
      { posBody: [0.22 * scale, -ySkid, effGearH], weight: 0.25, steerable: false, braked: true },
      { posBody: [0.22 * scale, ySkid, effGearH], weight: 0.25, steerable: false, braked: true },
      { posBody: [-0.22 * scale, -ySkid, effGearH], weight: 0.25, steerable: false, braked: true },
      { posBody: [-0.22 * scale, ySkid, effGearH], weight: 0.25, steerable: false, braked: true },
    ];
  } else {
    const xNose = 0.32 * scale;
    const xMain = -0.14 * scale;
    const wNose = -xMain / (xNose - xMain);
    const wMain = 0.5 * (1 - wNose);
    wheels = [
      { posBody: [xNose, 0, effGearH], weight: wNose, steerable: true, braked: false },
      { posBody: [xMain, -yMain, effGearH], weight: wMain, steerable: false, braked: true },
      { posBody: [xMain, yMain, effGearH], weight: wMain, steerable: false, braked: true },
    ];
  }

  const muRoll = isBelly ? (onRunway ? 0.36 : 0.48) : (onRunway ? 0.025 : 0.19);
  const muLat = onRunway ? 0.85 : 0.65;
  const autoBrake = landingEvent && ctrl.throttleOut < 0.02
    ? smoothStep(0, 1.2, flightTimeS - landingEvent.timestampS)
    : 0;
  const serviceBrake = Math.max(autoBrake, brakeInput);
  const parkChock = !armed || fcState === waitingState;

  const heading = euler.yawDeg * DEG2RAD;
  const hn = Math.cos(heading);
  const he = Math.sin(heading);

  const fGearNed = [0, 0, 0];
  const tauGearBody = [0, 0, 0];
  let totalNormalUp = 0;
  let anyContact = false;

  for (const w of wheels) {
    const rNed = bodyToNed(axes, w.posBody);
    const penetration = posNed[2] + rNed[2] - groundDown;
    if (penetration <= 0) continue;

    const vRotNed = bodyToNed(axes, cross(omegaBody, w.posBody));
    const vxN = velNed[0] + vRotNed[0];
    const vyE = velNed[1] + vRotNed[1];
    const vzD = velNed[2] + vRotNed[2];

    const fUp = Math.max(0, w.weight * (kTotal * penetration + cTotal * vzD));
    if (fUp <= 0) continue;

    anyContact = true;
    totalNormalUp += fUp;

    const vFwdCG = hn * velNed[0] + he * velNed[1];
    const steerSign = effGearType === 'taildragger' ? -1 : 1;
    const maxSteerDeg = pilotRealism ? 22 / (1 + (Math.abs(vFwdCG) / 10) ** 2) : 22;
    const steerAngle = w.steerable
      ? steerSign * clamp(ctrl.uRud, -1, 1) * maxSteerDeg * DEG2RAD * clamp(Math.abs(vFwdCG) / 0.5, 0, 1)
      : 0;
    const wn = Math.cos(heading + steerAngle);
    const we = Math.sin(heading + steerAngle);

    const vRoll = wn * vxN + we * vyE;
    const vSlide = -we * vxN + wn * vyE;
    const fExtRoll = (wn * fExtNed[0] + we * fExtNed[1]) * w.weight;
    const fExtSlide = (-we * fExtNed[0] + wn * fExtNed[1]) * w.weight;
    const effMass = effMassTotal * w.weight;

    const stopChock = !parkChock && ctrl.throttleOut < 0.02 && Math.abs(vFwdCG) < 0.35;
    const brakeActive = parkChock || stopChock || (w.braked && serviceBrake > 0 && !isBelly);

    let fTireRoll;
    if (brakeActive) {
      const muBrake = parkChock
        ? 0.55
        : Math.max(w.braked ? 0.25 * serviceBrake : 0, stopChock ? 0.25 : muRoll);
      const maxBrake = muBrake * fUp;
      fTireRoll = clamp(-fExtRoll - (effMass * vRoll) / dtSub, -maxBrake, maxBrake);
    } else {
      fTireRoll = -muRoll * fUp * clamp(vRoll / 0.8, -1, 1);
    }

    const maxLat = muLat * fUp;
    const fTireSlide = pilotRealism && Math.abs(vFwdCG) > 0.30
      ? -maxLat * Math.tanh(vSlide / (0.16 * Math.max(Math.abs(vRoll), 1.0)))
      : clamp(-fExtSlide - (effMass * vSlide) / dtSub, -maxLat, maxLat);

    const fn = wn * fTireRoll - we * fTireSlide;
    const fe = we * fTireRoll + wn * fTireSlide;
    const fd = -fUp;
    fGearNed[0] += fn;
    fGearNed[1] += fe;
    fGearNed[2] += fd;

    const fWheelBody = nedToBody(axes, [fn, fe, fd]);
    const tauWheel = cross(w.posBody, fWheelBody);
    const maxWheelMoment = fUp * 0.45 * scale;
    tauGearBody[0] += clamp(tauWheel[0], -maxWheelMoment, maxWheelMoment);
    tauGearBody[1] += clamp(tauWheel[1], -maxWheelMoment, maxWheelMoment);
    tauGearBody[2] += clamp(tauWheel[2], -maxWheelMoment, maxWheelMoment);
  }

  if (anyContact && totalNormalUp > 0) {
    const [p, q, r] = omegaBody;
    const gearBlend = clamp(totalNormalUp / (0.25 * effMassTotal * params.gravity), 0, 1);
    const pitchErrRad = (euler.pitchDeg - targetGroundPitchDeg) * DEG2RAD;
    const pitchStiffness = euler.pitchDeg < targetGroundPitchDeg ? 45 : 25 - 17 * smoothStep(6, 12, airspeed);
    // In pilot realism mode rely on physical 3-point r x F gear geometry instead of fake attitude springs
    const extraRoll = pilotRealism ? 0 : (-34 * (euler.rollDeg * DEG2RAD) - 6.0 * p) * massRatio * gearBlend;
    const extraPitch = pilotRealism ? 0 : (-pitchStiffness * pitchErrRad - 8.0 * q) * massRatio * gearBlend;
    const groundSpeed = Math.hypot(velNed[0], velNed[1]);
    const yawDamp = groundSpeed < 1.0 ? 22.0 : 2.5;
    // Taildragger ground-loop tendency above 4 m/s when yawed/drifting
    const vLat = nedToBody(axes, velNed)[1];
    const groundLoop = effGearType === 'taildragger' && groundSpeed > 4.0
      ? -Math.sign(vLat) * Math.min(2.2, Math.abs(vLat) * 0.6) * 0.08 * groundSpeed * massRatio
      : 0;
    const extraYaw = (-yawDamp * r + groundLoop) * massRatio * gearBlend;
    const maxCap = totalNormalUp * (pilotRealism ? 0.65 * scale : 0.25);
    tauGearBody[0] = clamp(tauGearBody[0] + extraRoll, -maxCap, maxCap);
    tauGearBody[1] = clamp(tauGearBody[1] + extraPitch, -maxCap, maxCap);
    tauGearBody[2] = clamp(tauGearBody[2] + extraYaw, -maxCap, maxCap);
  }

  return { fGearNed, tauGearBody, totalNormalUp, anyContact };
}

/** Backward-compatible alias preserved for existing imports. */
export const evaluateTricycleGear = evaluateLandingGear;
