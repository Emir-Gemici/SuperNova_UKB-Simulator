/**
 * 3-Wheel Tricycle Undercarriage & Coulomb Tire Contact Model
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
 * Evaluate 3-wheel tricycle strut normal loads, nose-wheel steering, service/parking
 * brakes, Coulomb tire cornering friction, and exact r x F body torques.
 * Returns zero force & zero torque whenever all struts are uncompressed or extending upward.
 */
export function evaluateTricycleGear({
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
}) {
  const up = -posNed[2];
  const scale = clamp(params.wingspanM / 1.4, 0.4, 3.0);
  if (up > params.gearHeightM) {
    return { fGearNed: [0, 0, 0], tauGearBody: [0, 0, 0], totalNormalUp: 0, anyContact: false };
  }

  const massRatio = params.massKg / 6.0;
  const kTotal = 2800 * massRatio;
  const cTotal = 194.4 * massRatio;

  // Static weight share satisfies x_n * w_n + x_m * (1 - w_n) = 0 -> zero pitch kick at rest.
  const xNose = 0.32 * scale;
  const xMain = -0.14 * scale;
  const yMain = 0.22 * scale;
  const wNose = -xMain / (xNose - xMain);
  const wMain = 0.5 * (1 - wNose);

  const wheels = [
    { posBody: [xNose, 0, params.gearHeightM], weight: wNose, steerable: true, braked: false },
    { posBody: [xMain, -yMain, params.gearHeightM], weight: wMain, steerable: false, braked: true },
    { posBody: [xMain, yMain, params.gearHeightM], weight: wMain, steerable: false, braked: true },
  ];

  const muRoll = onRunway ? 0.025 : 0.19;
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
    const penetration = posNed[2] + rNed[2];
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
    const steerAngle = w.steerable
      ? clamp(ctrl.uRud, -1, 1) * 22 * DEG2RAD * clamp(Math.abs(vFwdCG) / 0.5, 0, 1)
      : 0;
    const wn = Math.cos(heading + steerAngle);
    const we = Math.sin(heading + steerAngle);

    const vRoll = wn * vxN + we * vyE;
    const vSlide = -we * vxN + wn * vyE;
    const fExtRoll = (wn * fExtNed[0] + we * fExtNed[1]) * w.weight;
    const fExtSlide = (-we * fExtNed[0] + wn * fExtNed[1]) * w.weight;
    const effMass = params.massKg * w.weight;

    const stopChock = !parkChock && ctrl.throttleOut < 0.02 && Math.abs(vFwdCG) < 0.35;
    const brakeActive = parkChock || stopChock || (w.braked && serviceBrake > 0);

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
    const fTireSlide = clamp(-fExtSlide - (effMass * vSlide) / dtSub, -maxLat, maxLat);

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

  // Smooth gear-attitude alignment damper active ONLY when gear actually bears weight,
  // preserving crisp takeoff rotation past 6..12 m/s without premature rotation or chatter.
  if (anyContact && totalNormalUp > 0) {
    const [p, q, r] = omegaBody;
    const gearBlend = clamp(totalNormalUp / (0.25 * params.massKg * params.gravity), 0, 1);
    const pitchStiffness = euler.pitchDeg < 0 ? 45 : 25 - 17 * smoothStep(6, 12, airspeed);
    const extraRoll = (-34 * (euler.rollDeg * DEG2RAD) - 6.0 * p) * massRatio * gearBlend;
    const extraPitch = (-pitchStiffness * (euler.pitchDeg * DEG2RAD) - 8.0 * q) * massRatio * gearBlend;
    const yawDamp = Math.hypot(velNed[0], velNed[1]) < 1.0 ? 22.0 : 2.5;
    const extraYaw = (-yawDamp * r) * massRatio * gearBlend;
    const maxCap = totalNormalUp * 0.25;
    tauGearBody[0] = clamp(tauGearBody[0] + extraRoll, -maxCap, maxCap);
    tauGearBody[1] = clamp(tauGearBody[1] + extraPitch, -maxCap, maxCap);
    tauGearBody[2] = clamp(tauGearBody[2] + extraYaw, -maxCap, maxCap);
  }

  return { fGearNed, tauGearBody, totalNormalUp, anyContact };
}
