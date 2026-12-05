/**
 * Modular Simulator Control Remapping, Calibration & Curve Profiles
 * Pure ES Module — manages ONLY simulator education controls (keyboard, gamepad,
 * and sim-side RC stick mapping/calibration) separately from real-flight ESP32 UKB config.
 */

export const SIM_CONTROLS_STORAGE_KEY = 'supernova_sim_controls_v1';

export const GAMEPAD_AXIS_LABELS = Object.freeze({
  0: 'Eksen 0 (Sol Çubuk Yatay)',
  1: 'Eksen 1 (Sol Çubuk Dikey)',
  2: 'Eksen 2 (Sağ Çubuk Yatay)',
  3: 'Eksen 3 (Sağ Çubuk Dikey)',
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
    armButton: 0,
    modeCycleButton: 3,
    cameraCycleButton: 2,
    resetButton: 9,
    deadzone: 0.08,
    expo: 0.0,
    cal: Object.freeze([
      Object.freeze({ min: -1, center: 0, max: 1 }),
      Object.freeze({ min: -1, center: 0, max: 1 }),
      Object.freeze({ min: -1, center: 0, max: 1 }),
      Object.freeze({ min: -1, center: 0, max: 1 }),
    ]),
  }),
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
  def.gamepad.rollAxis = validIdx(gpSrc.rollAxis, 0, 3, def.gamepad.rollAxis);
  def.gamepad.pitchAxis = validIdx(gpSrc.pitchAxis, 0, 3, def.gamepad.pitchAxis);
  def.gamepad.yawAxis = validIdx(gpSrc.yawAxis, 0, 3, def.gamepad.yawAxis);
  def.gamepad.rollInvert = typeof gpSrc.rollInvert === 'boolean' ? gpSrc.rollInvert : def.gamepad.rollInvert;
  def.gamepad.pitchInvert = typeof gpSrc.pitchInvert === 'boolean' ? gpSrc.pitchInvert : def.gamepad.pitchInvert;
  def.gamepad.yawInvert = typeof gpSrc.yawInvert === 'boolean' ? gpSrc.yawInvert : def.gamepad.yawInvert;
  def.gamepad.throttleType = gpSrc.throttleType === 'axis' ? 'axis' : 'button';
  def.gamepad.throttleIndex = validIdx(
    gpSrc.throttleIndex,
    0,
    def.gamepad.throttleType === 'axis' ? 3 : 16,
    def.gamepad.throttleIndex
  );
  def.gamepad.throttleInvert = typeof gpSrc.throttleInvert === 'boolean' ? gpSrc.throttleInvert : false;
  def.gamepad.brakeType = gpSrc.brakeType === 'axis' ? 'axis' : 'button';
  def.gamepad.brakeIndex = validIdx(
    gpSrc.brakeIndex,
    0,
    def.gamepad.brakeType === 'axis' ? 3 : 16,
    def.gamepad.brakeIndex
  );
  def.gamepad.brakeInvert = typeof gpSrc.brakeInvert === 'boolean' ? gpSrc.brakeInvert : false;
  def.gamepad.armButton = validIdx(gpSrc.armButton, -1, 16, def.gamepad.armButton);
  def.gamepad.modeCycleButton = validIdx(gpSrc.modeCycleButton, -1, 16, def.gamepad.modeCycleButton);
  def.gamepad.cameraCycleButton = validIdx(gpSrc.cameraCycleButton, -1, 16, def.gamepad.cameraCycleButton);
  def.gamepad.resetButton = validIdx(gpSrc.resetButton, -1, 16, def.gamepad.resetButton);
  if (Number.isFinite(gpSrc.deadzone)) def.gamepad.deadzone = clamp(gpSrc.deadzone, 0, 0.35);
  if (Number.isFinite(gpSrc.expo)) def.gamepad.expo = clamp(gpSrc.expo, 0, 0.8);
  if (Array.isArray(gpSrc.cal)) {
    def.gamepad.cal = def.gamepad.cal.map((d, i) => normalizeCalEntry(gpSrc.cal[i], -1, 1));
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

  const expo = clamp(Number.isFinite(opts.expo) ? opts.expo : 0, 0, 0.9);
  if (expo > 0 && shaped !== 0) {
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
