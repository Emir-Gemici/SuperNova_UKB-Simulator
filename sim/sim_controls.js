/**
 * Modular Simulator Control Remapping, Calibration & Curve Profiles
 * Pure ES Module — manages ONLY simulator education controls (keyboard, gamepad,
 * and sim-side RC stick mapping/calibration) separately from real-flight ESP32 UKB config.
 */

export const SIM_CONTROLS_STORAGE_KEY = 'supernova_sim_controls_v1';

export const GAMEPAD_AXIS_LABELS = Object.freeze({
  0: 'Eksen 0 (CH1 / Sol Yatay)',
  1: 'Eksen 1 (CH2 / Sol Dikey)',
  2: 'Eksen 2 (CH3 / Sağ Yatay)',
  3: 'Eksen 3 (CH4 / Sağ Dikey)',
  4: 'Eksen 4 (AUX1 / CH5)',
  5: 'Eksen 5 (AUX2 / CH6)',
  6: 'Eksen 6 (AUX3 / CH7)',
  7: 'Eksen 7 (AUX4 / CH8)',
});

export const USB_RC_AXIS_LABELS = Object.freeze({
  0: 'CH1 (Eksen 0)',
  1: 'CH2 (Eksen 1)',
  2: 'CH3 (Eksen 2)',
  3: 'CH4 (Eksen 3)',
  4: 'CH5 (Eksen 4 · AUX1)',
  5: 'CH6 (Eksen 5 · AUX2)',
  6: 'CH7 (Eksen 6 · AUX3)',
  7: 'CH8 (Eksen 7 · AUX4)',
});

export const USB_RC_BUTTON_LABELS = Object.freeze({
  '-1': 'Atanmamış',
  0: 'HID Anahtar 1 (SW1)',
  1: 'HID Anahtar 2 (SW2)',
  2: 'HID Anahtar 3 (SW3)',
  3: 'HID Anahtar 4 (SW4)',
  4: 'HID Anahtar 5 (SW5)',
  5: 'HID Anahtar 6 (SW6)',
  6: 'HID Anahtar 7 (SW7)',
  7: 'HID Anahtar 8 (SW8)',
});

export const USB_RC_GAMEPAD_PRESET = Object.freeze({
  rollAxis: 0,
  rollInvert: false,
  pitchAxis: 1,
  pitchInvert: false,
  yawAxis: 3,
  yawInvert: false,
  throttleType: 'axis',
  throttleIndex: 2,
  throttleAxis: 2,
  throttleInvert: false,
  brakeType: 'button',
  brakeIndex: -1,
  brakeInvert: false,
  armType: 'axis',
  armButton: -1,
  armAxis: 4,
  armInvert: false,
  modeType: 'axis',
  modeCycleButton: -1,
  modeAltButton: -1,
  modeAxis: 5,
  modeInvert: false,
  cameraCycleButton: -1,
  resetButton: -1,
  deadzone: 0.04,
  expo: 0.30,
  cal: Object.freeze(
    Array.from({ length: 8 }, () => Object.freeze({ min: -1, center: 0, max: 1 }))
  ),
});

export const USB_RC_PRESETS = Object.freeze({
  aetr: USB_RC_GAMEPAD_PRESET,
  taer: Object.freeze({
    ...USB_RC_GAMEPAD_PRESET,
    throttleAxis: 0,
    throttleIndex: 0,
    rollAxis: 1,
    pitchAxis: 2,
    yawAxis: 3,
  }),
});

export const GAMEPAD_BUTTON_LABELS = Object.freeze({
  '-1': 'Atanmamış',
  0: 'Alt Tuş (Çarpı / A)',
  1: 'Sağ Tuş (Daire / B)',
  2: 'Sol Tuş (Kare / X)',
  3: 'Üst Tuş (Üçgen / Y)',
  4: 'L1 / LB',
  5: 'R1 / RB',
  6: 'L2 / LT (Tetik)',
  7: 'R2 / RT (Tetik)',
  8: 'Share / Back',
  9: 'Options / Start',
  10: 'Sol Çubuk Basma (L3)',
  11: 'Sağ Çubuk Basma (R3)',
  12: 'D-Pad Yukarı',
  13: 'D-Pad Aşağı',
  14: 'D-Pad Sol',
  15: 'D-Pad Sağ',
});

export const DEFAULT_SIM_CONTROLS = Object.freeze({
  version: 1,
  keyboard: Object.freeze({
    rollLeft: 'KeyA',
    rollRight: 'KeyD',
    pitchUp: 'KeyW',
    pitchUpAlt: 'ArrowUp',
    pitchDown: 'KeyS',
    pitchDownAlt: 'ArrowDown',
    yawLeft: 'KeyQ',
    yawRight: 'KeyE',
    throttleUp: 'ShiftLeft',
    throttleUpAlt: 'ShiftRight',
    throttleDown: 'ControlLeft',
    throttleDownAlt: 'ControlRight',
    brake: 'KeyB',
    armToggle: 'KeyT',
    resetFlight: 'KeyR',
    camLos: 'Digit1',
    camChase: 'Digit2',
    camFpv: 'Digit3',
    camHangar: 'Digit4',
    flapUp: 'KeyF',
    flapDown: 'KeyG',
    rateScale: 0.5,
    throttleRatePctS: 90,
  }),
  gamepad: Object.freeze({
    rollAxis: 2,
    rollInvert: false,
    pitchAxis: 3,
    pitchInvert: true,
    yawAxis: 0,
    yawInvert: false,
    throttleType: 'button',
    throttleIndex: 7,
    throttleInvert: false,
    brakeType: 'button',
    brakeIndex: 6,
    brakeInvert: false,
    armType: 'button',
    armButton: 0,
    armAxis: -1,
    armInvert: false,
    modeType: 'button',
    modeCycleButton: 3,
    modeAltButton: -1,
    modeAxis: -1,
    modeInvert: false,
    cameraCycleButton: 2,
    resetButton: 9,
    deadzone: 0.08,
    expo: 0.0,
    cal: Object.freeze(
      Array.from({ length: 8 }, () => Object.freeze({ min: -1, center: 0, max: 1 }))
    ),
  }),
  usbRc: USB_RC_GAMEPAD_PRESET,
  rc: Object.freeze({
    rollCh: 0,
    pitchCh: 1,
    throttleCh: 2,
    yawCh: 3,
    modeCh: 4,
    armCh: 6,
    rollInvert: false,
    pitchInvert: false,
    throttleInvert: false,
    yawInvert: false,
    deadbandNorm: 0,
    expo: 0.0,
    cal: Object.freeze(
      Array.from({ length: 8 }, () => Object.freeze({ min: -1024, center: 0, max: 1024 }))
    ),
  }),
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// A virtual pilot for the offline campus demonstration only. The reference
// altitude is relative to the map origin. Feed these sticks through the regular
// simulator input path so the flight dynamics and the session log stay active.
export const CAMPUS_TOUR_SECONDS = 60;
export function campusTourInput({ pose, velocity, status }) {
  const bankIn = clamp((status.flightTimeS - 0.8) / 3, 0, 1);
  const bank = -31 * bankIn - 0.55 * pose.rollDeg;
  const pitch = 4 + 0.36 * (83 - pose.up) - 1.1 * velocity.verticalSpeedMs - 0.45 * pose.pitchDeg;
  return {
    roll: clamp(bank / 55, -0.75, 0),
    pitch: clamp(-pitch / 55, -0.42, 0.18),
    throttle: clamp(0.56 + (25 - velocity.airspeedMs) * 0.014, 0, 1),
    yaw: 0, brake: 0, flapPos: 0, modePos: 2, armedSwitch: !status.crashed,
    pitchInverted: false, failsafe: false, lostComms: false, yawTrim: 0,
  };
}

export function cloneDefaultControls() {
  return structuredClone(DEFAULT_SIM_CONTROLS);
}

const VALID_KEY_CODE_RE = /^[A-Za-z][A-Za-z0-9]{0,23}$/;

function validCode(code, fallback) {
  return typeof code === 'string' && VALID_KEY_CODE_RE.test(code) ? code : fallback;
}

function validIdx(n, lo, hi, fallback) {
  return Number.isInteger(n) && n >= lo && n <= hi ? n : fallback;
}

function normalizeCalEntry(entry, loDefault, hiDefault) {
  const min = Number.isFinite(entry?.min) ? entry.min : loDefault;
  const center = Number.isFinite(entry?.center) ? entry.center : 0;
  const max = Number.isFinite(entry?.max) ? entry.max : hiDefault;
  const safeMin = Math.min(min, center - 0.05 * Math.abs(loDefault || 1));
  const safeMax = Math.max(max, center + 0.05 * Math.abs(hiDefault || 1));
  return { min: safeMin, center: clamp(center, safeMin, safeMax), max: safeMax };
}

export function usbRcStickAxis(cfg, index) {
  return cfg.rollAxis === index || cfg.pitchAxis === index || cfg.yawAxis === index;
}

// Older USB calibrations padded an unmeasured half-axis to exactly 0.05 HID units.
// A stick needs travel on both sides of neutral before either endpoint can replace a saved one.
const USB_MIN_HALF_SPAN = 0.05;
export function measureUsbRcAxis(min, neutral, max, isStick) {
  if (![min, max].every(Number.isFinite) || max - min < 0.25) return null;
  const center = isStick ? neutral : (min + max) / 2;
  if (!Number.isFinite(center) || center - min <= USB_MIN_HALF_SPAN || max - center <= USB_MIN_HALF_SPAN) return null;
  return { min, center, max };
}

function normalizeUsbStickCal(entry) {
  const full = { min: -1, center: 0, max: 1 };
  if (!Number.isFinite(entry?.center) || Math.abs(entry.center) >= 1) return full;
  const { center } = entry;
  const min = Number.isFinite(entry.min) ? clamp(entry.min, -1, 1) : -1;
  const max = Number.isFinite(entry.max) ? clamp(entry.max, -1, 1) : 1;
  return {
    min: center - min <= USB_MIN_HALF_SPAN + Number.EPSILON ? -1 : min,
    center,
    max: max - center <= USB_MIN_HALF_SPAN + Number.EPSILON ? 1 : max,
  };
}

export function normalizeSimControls(raw) {
  const def = cloneDefaultControls();
  if (!raw || typeof raw !== 'object') return def;

  const kbSrc = raw.keyboard && typeof raw.keyboard === 'object' ? raw.keyboard : {};
  for (const key of [
    'rollLeft', 'rollRight', 'pitchUp', 'pitchUpAlt', 'pitchDown', 'pitchDownAlt',
    'yawLeft', 'yawRight', 'throttleUp', 'throttleUpAlt', 'throttleDown', 'throttleDownAlt',
    'brake', 'armToggle', 'resetFlight', 'camLos', 'camChase', 'camFpv', 'camHangar', 'flapUp', 'flapDown',
  ]) {
    def.keyboard[key] = validCode(kbSrc[key], def.keyboard[key]);
  }
  if (Number.isFinite(kbSrc.rateScale)) def.keyboard.rateScale = clamp(kbSrc.rateScale, 0.2, 1.0);
  if (Number.isFinite(kbSrc.throttleRatePctS)) def.keyboard.throttleRatePctS = clamp(kbSrc.throttleRatePctS, 30, 180);

  const gpSrc = raw.gamepad && typeof raw.gamepad === 'object' ? raw.gamepad : {};
  def.gamepad.rollAxis = validIdx(gpSrc.rollAxis, 0, 7, def.gamepad.rollAxis);
  def.gamepad.pitchAxis = validIdx(gpSrc.pitchAxis, 0, 7, def.gamepad.pitchAxis);
  def.gamepad.yawAxis = validIdx(gpSrc.yawAxis, 0, 7, def.gamepad.yawAxis);
  def.gamepad.rollInvert = typeof gpSrc.rollInvert === 'boolean' ? gpSrc.rollInvert : def.gamepad.rollInvert;
  def.gamepad.pitchInvert = typeof gpSrc.pitchInvert === 'boolean' ? gpSrc.pitchInvert : def.gamepad.pitchInvert;
  def.gamepad.yawInvert = typeof gpSrc.yawInvert === 'boolean' ? gpSrc.yawInvert : def.gamepad.yawInvert;
  def.gamepad.throttleType = gpSrc.throttleType === 'axis' ? 'axis' : 'button';
  def.gamepad.throttleIndex = validIdx(
    gpSrc.throttleIndex,
    def.gamepad.throttleType === 'axis' ? 0 : -1,
    def.gamepad.throttleType === 'axis' ? 7 : 16,
    def.gamepad.throttleIndex
  );
  def.gamepad.throttleInvert = typeof gpSrc.throttleInvert === 'boolean' ? gpSrc.throttleInvert : false;
  def.gamepad.brakeType = gpSrc.brakeType === 'axis' ? 'axis' : 'button';
  def.gamepad.brakeIndex = validIdx(
    gpSrc.brakeIndex,
    -1,
    def.gamepad.brakeType === 'axis' ? 7 : 16,
    def.gamepad.brakeIndex
  );
  def.gamepad.brakeInvert = typeof gpSrc.brakeInvert === 'boolean' ? gpSrc.brakeInvert : false;
  def.gamepad.armType = gpSrc.armType === 'axis' ? 'axis' : 'button';
  def.gamepad.armButton = validIdx(gpSrc.armButton, -1, 16, def.gamepad.armButton);
  def.gamepad.armAxis = validIdx(gpSrc.armAxis, -1, 7, def.gamepad.armAxis);
  def.gamepad.armInvert = typeof gpSrc.armInvert === 'boolean' ? gpSrc.armInvert : false;
  def.gamepad.modeType = gpSrc.modeType === 'axis' ? 'axis' : 'button';
  def.gamepad.modeCycleButton = validIdx(gpSrc.modeCycleButton, -1, 16, def.gamepad.modeCycleButton);
  def.gamepad.modeAltButton = validIdx(gpSrc.modeAltButton, -1, 16, def.gamepad.modeAltButton);
  def.gamepad.modeAxis = validIdx(gpSrc.modeAxis, -1, 7, def.gamepad.modeAxis);
  def.gamepad.modeInvert = typeof gpSrc.modeInvert === 'boolean' ? gpSrc.modeInvert : false;
  def.gamepad.cameraCycleButton = validIdx(gpSrc.cameraCycleButton, -1, 16, def.gamepad.cameraCycleButton);
  def.gamepad.resetButton = validIdx(gpSrc.resetButton, -1, 16, def.gamepad.resetButton);
  if (Number.isFinite(gpSrc.deadzone)) def.gamepad.deadzone = clamp(gpSrc.deadzone, 0, 0.35);
  if (Number.isFinite(gpSrc.expo)) def.gamepad.expo = clamp(gpSrc.expo, 0, 0.8);
  if (Array.isArray(gpSrc.cal)) {
    def.gamepad.cal = def.gamepad.cal.map((d, i) => normalizeCalEntry(gpSrc.cal[i], -1, 1));
  }

  const usbSrc = raw.usbRc && typeof raw.usbRc === 'object' ? raw.usbRc : {};
  def.usbRc.rollAxis = validIdx(usbSrc.rollAxis, 0, 7, def.usbRc.rollAxis);
  def.usbRc.pitchAxis = validIdx(usbSrc.pitchAxis, 0, 7, def.usbRc.pitchAxis);
  def.usbRc.yawAxis = validIdx(usbSrc.yawAxis, 0, 7, def.usbRc.yawAxis);
  def.usbRc.throttleAxis = validIdx(usbSrc.throttleAxis ?? usbSrc.throttleIndex, 0, 7, def.usbRc.throttleAxis);
  def.usbRc.throttleType = 'axis';
  def.usbRc.throttleIndex = def.usbRc.throttleAxis;
  def.usbRc.rollInvert = typeof usbSrc.rollInvert === 'boolean' ? usbSrc.rollInvert : def.usbRc.rollInvert;
  def.usbRc.pitchInvert = typeof usbSrc.pitchInvert === 'boolean' ? usbSrc.pitchInvert : def.usbRc.pitchInvert;
  def.usbRc.yawInvert = typeof usbSrc.yawInvert === 'boolean' ? usbSrc.yawInvert : def.usbRc.yawInvert;
  def.usbRc.throttleInvert = typeof usbSrc.throttleInvert === 'boolean' ? usbSrc.throttleInvert : def.usbRc.throttleInvert;
  def.usbRc.brakeType = usbSrc.brakeType === 'axis' ? 'axis' : 'button';
  def.usbRc.brakeIndex = validIdx(
    usbSrc.brakeIndex,
    -1,
    def.usbRc.brakeType === 'axis' ? 7 : 16,
    def.usbRc.brakeIndex
  );
  def.usbRc.brakeInvert = typeof usbSrc.brakeInvert === 'boolean' ? usbSrc.brakeInvert : false;
  const isLegacyGamepadUsbRc =
    usbSrc.armType === 'button' &&
    usbSrc.armButton === 0 &&
    (usbSrc.armAxis === -1 || usbSrc.armAxis === undefined) &&
    usbSrc.modeType === 'button' &&
    usbSrc.modeCycleButton === 1 &&
    (usbSrc.modeAxis === -1 || usbSrc.modeAxis === undefined) &&
    usbSrc.cameraCycleButton === 2 &&
    usbSrc.resetButton === 3;
  if (isLegacyGamepadUsbRc) {
    def.usbRc.armType = 'axis';
    def.usbRc.armAxis = 4;
    def.usbRc.armButton = -1;
    def.usbRc.modeType = 'axis';
    def.usbRc.modeAxis = 5;
    def.usbRc.modeCycleButton = -1;
    def.usbRc.modeAltButton = -1;
    def.usbRc.cameraCycleButton = -1;
    def.usbRc.resetButton = -1;
  } else {
    def.usbRc.armType = usbSrc.armType === 'axis' || usbSrc.armType === 'button' ? usbSrc.armType : def.usbRc.armType;
    def.usbRc.armButton = validIdx(usbSrc.armButton, -1, 16, def.usbRc.armButton);
    def.usbRc.armAxis = validIdx(usbSrc.armAxis, -1, 7, def.usbRc.armAxis);
    def.usbRc.modeType = usbSrc.modeType === 'axis' || usbSrc.modeType === 'button' ? usbSrc.modeType : def.usbRc.modeType;
    def.usbRc.modeCycleButton = validIdx(usbSrc.modeCycleButton, -1, 16, def.usbRc.modeCycleButton);
    def.usbRc.modeAltButton = validIdx(usbSrc.modeAltButton, -1, 16, def.usbRc.modeAltButton);
    def.usbRc.modeAxis = validIdx(usbSrc.modeAxis, -1, 7, def.usbRc.modeAxis);
    def.usbRc.cameraCycleButton = validIdx(usbSrc.cameraCycleButton, -1, 16, def.usbRc.cameraCycleButton);
    def.usbRc.resetButton = validIdx(usbSrc.resetButton, -1, 16, def.usbRc.resetButton);
  }
  def.usbRc.armInvert = typeof usbSrc.armInvert === 'boolean' ? usbSrc.armInvert : false;
  def.usbRc.modeInvert = typeof usbSrc.modeInvert === 'boolean' ? usbSrc.modeInvert : false;
  if (Number.isFinite(usbSrc.deadzone)) def.usbRc.deadzone = clamp(usbSrc.deadzone, 0, 0.35);
  if (Number.isFinite(usbSrc.expo)) def.usbRc.expo = clamp(usbSrc.expo, -0.5, 0.8);
  if (Array.isArray(usbSrc.cal)) {
    def.usbRc.cal = def.usbRc.cal.map((d, i) => usbRcStickAxis(def.usbRc, i)
      ? normalizeUsbStickCal(usbSrc.cal[i])
      : normalizeCalEntry(usbSrc.cal[i], -1, 1));
  }

  const rcSrc = raw.rc && typeof raw.rc === 'object' ? raw.rc : {};
  for (const chKey of ['rollCh', 'pitchCh', 'throttleCh', 'yawCh', 'modeCh', 'armCh']) {
    def.rc[chKey] = validIdx(rcSrc[chKey], 0, 7, def.rc[chKey]);
  }
  for (const invKey of ['rollInvert', 'pitchInvert', 'throttleInvert', 'yawInvert']) {
    if (typeof rcSrc[invKey] === 'boolean') def.rc[invKey] = rcSrc[invKey];
  }
  if (Number.isFinite(rcSrc.deadbandNorm)) def.rc.deadbandNorm = clamp(Math.round(rcSrc.deadbandNorm), 0, 60);
  if (Number.isFinite(rcSrc.expo)) def.rc.expo = clamp(rcSrc.expo, 0, 0.8);
  if (Array.isArray(rcSrc.cal)) {
    def.rc.cal = def.rc.cal.map((d, i) => normalizeCalEntry(rcSrc.cal[i], -1024, 1024));
  }
  return def;
}

export function loadSimControls(storage = null) {
  try {
    const raw = storage?.getItem?.(SIM_CONTROLS_STORAGE_KEY);
    if (raw) return normalizeSimControls(JSON.parse(raw));
  } catch {}
  return cloneDefaultControls();
}

export function saveSimControls(storage, cfg) {
  const clean = normalizeSimControls(cfg);
  try {
    storage?.setItem?.(SIM_CONTROLS_STORAGE_KEY, JSON.stringify(clean));
  } catch {}
  return clean;
}

/**
 * Normalize a raw signed axis value via piecewise min/center/max calibration,
 * symmetric deadzone rescaling, optional invert, and cubic expo shaping.
 */
export function applyAxisCalibration(raw, cal = { min: -1, center: 0, max: 1 }, opts = {}) {
  if (!Number.isFinite(raw)) return 0;
  const center = Number.isFinite(cal?.center) ? cal.center : 0;
  const minVal = Number.isFinite(cal?.min) ? cal.min : -1;
  const maxVal = Number.isFinite(cal?.max) ? cal.max : 1;

  let norm;
  if (raw >= center) {
    const span = Math.max(1e-4, maxVal - center);
    norm = (raw - center) / span;
  } else {
    const span = Math.max(1e-4, center - minVal);
    norm = (raw - center) / span;
  }
  norm = clamp(norm, -1, 1);

  const dz = clamp(Number.isFinite(opts.deadzone) ? opts.deadzone : 0, 0, 0.95);
  const absN = Math.abs(norm);
  let shaped = absN <= dz ? 0 : Math.sign(norm) * ((absN - dz) / (1 - dz));
  shaped = clamp(shaped, -1, 1);

  // -0.5 is the strongest center boost for which the cubic stays monotone at both ends.
  const expo = clamp(Number.isFinite(opts.expo) ? opts.expo : 0, -0.5, 0.9);
  if (expo !== 0 && shaped !== 0) {
    shaped = shaped * (1 - expo) + expo * shaped * shaped * shaped;
  }
  if (opts.invert) shaped = -shaped;
  return shaped || 0;
}

/**
 * Remap and calibrate raw ESP32/T8FB ch[0..7] values for simulator training ONLY,
 * leaving ESP32 flash hardware calibration untouched.
 */
export function mapRcChannelsForSim(rawCh, rcCfg = DEFAULT_SIM_CONTROLS.rc) {
  const src = Array.isArray(rawCh) && rawCh.length >= 8 ? rawCh : [0, 0, -1024, 0, 0, 0, -1024, 0];
  const cfg = normalizeSimControls({ rc: rcCfg }).rc;
  const dzNorm = cfg.deadbandNorm / 1024;

  const rawOr = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  const mapSigned = (chIdx, invert) => applyAxisCalibration(
    rawOr(src[chIdx], 0),
    cfg.cal[chIdx],
    { deadzone: dzNorm, expo: cfg.expo, invert }
  );

  const roll = mapSigned(cfg.rollCh, cfg.rollInvert);
  const pitch = mapSigned(cfg.pitchCh, cfg.pitchInvert);
  const yaw = mapSigned(cfg.yawCh, cfg.yawInvert);
  const thrSigned = applyAxisCalibration(
    rawOr(src[cfg.throttleCh], -1024),
    cfg.cal[cfg.throttleCh],
    { deadzone: 0, expo: 0, invert: cfg.throttleInvert }
  );
  const throttle = clamp((thrSigned + 1) * 0.5, 0, 1);

  const chOut = src.slice(0, 8).map(v => clamp(Math.round(rawOr(v, 0)), -1024, 1024));
  chOut[0] = Math.round(roll * 1024);
  chOut[1] = Math.round(pitch * 1024);
  chOut[2] = Math.round((throttle * 2 - 1) * 1024);
  chOut[3] = Math.round(yaw * 1024);
  chOut[4] = clamp(Math.round(rawOr(src[cfg.modeCh], 0)), -1024, 1024);
  chOut[6] = clamp(Math.round(rawOr(src[cfg.armCh], -1024)), -1024, 1024);

  return { roll, pitch, throttle, yaw, ch: chOut, armRawNorm: chOut[6], modeRawNorm: chOut[4] };
}

export function formatKeyCode(code) {
  if (typeof code !== 'string' || !code) return 'Atanmamış';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  const names = {
    ArrowUp: '↑ Yukarı',
    ArrowDown: '↓ Aşağı',
    ArrowLeft: '← Sol',
    ArrowRight: '→ Sağ',
    ShiftLeft: 'Sol Shift',
    ShiftRight: 'Sağ Shift',
    ControlLeft: 'Sol Ctrl',
    ControlRight: 'Sağ Ctrl',
    Space: 'Boşluk',
  };
  return Object.hasOwn(names, code) ? names[code] : code;
}
