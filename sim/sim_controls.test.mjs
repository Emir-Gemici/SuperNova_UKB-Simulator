import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SIM_CONTROLS,
  SIM_CONTROLS_STORAGE_KEY,
  applyAxisCalibration,
  cloneDefaultControls,
  formatKeyCode,
  loadSimControls,
  mapRcChannelsForSim,
  measureUsbRcAxis,
  normalizeSimControls,
  saveSimControls,
} from './sim_controls.js';
import { GamepadSource } from './sim_gamepad.js';

function close(a, b, tol = 1e-6) {
  assert.ok(Math.abs(a - b) <= tol, `expected ${b} ± ${tol}, got ${a}`);
}

test('Default simulator control bindings match legacy DualSense, keyboard and RC layout', () => {
  assert.equal(DEFAULT_SIM_CONTROLS.keyboard.rollLeft, 'KeyA');
  assert.equal(DEFAULT_SIM_CONTROLS.keyboard.rollRight, 'KeyD');
  assert.equal(DEFAULT_SIM_CONTROLS.gamepad.rollAxis, 2);
  assert.equal(DEFAULT_SIM_CONTROLS.gamepad.pitchAxis, 3);
  assert.equal(DEFAULT_SIM_CONTROLS.gamepad.pitchInvert, true);
  assert.equal(DEFAULT_SIM_CONTROLS.gamepad.throttleIndex, 7);
  assert.equal(DEFAULT_SIM_CONTROLS.rc.rollCh, 0);
  assert.equal(DEFAULT_SIM_CONTROLS.rc.armCh, 6);
  assert.equal(DEFAULT_SIM_CONTROLS.rc.deadbandNorm, 0);
});

test('applyAxisCalibration handles offset centers, asymmetric bounds, deadzone and cubic expo', () => {
  const cal = { min: -0.6, center: 0.2, max: 0.8 };
  close(applyAxisCalibration(0.2, cal, { deadzone: 0.1 }), 0);
  close(applyAxisCalibration(0.8, cal, { deadzone: 0.1 }), 1);
  close(applyAxisCalibration(-0.6, cal, { deadzone: 0.1 }), -1);
  close(applyAxisCalibration(0.24, cal, { deadzone: 0.1 }), 0);
  const linHalf = applyAxisCalibration(0.5, { min: -1, center: 0, max: 1 }, { deadzone: 0, expo: 0 });
  const expHalf = applyAxisCalibration(0.5, { min: -1, center: 0, max: 1 }, { deadzone: 0, expo: 0.5 });
  close(linHalf, 0.5);
  close(expHalf, 0.3125);
  close(applyAxisCalibration(0.5, { min: -1, center: 0, max: 1 }, { invert: true }), -0.5);
});

test('USB stick calibration requires travel on both sides and accepts offset or unipolar HID axes', () => {
  assert.equal(measureUsbRcAxis(-1, 0, 0.01, true), null);
  assert.equal(measureUsbRcAxis(0, 0, 1, true), null);
  assert.equal(measureUsbRcAxis(0.2, NaN, 1, true), null);
  assert.deepEqual(measureUsbRcAxis(0.15, 0.65, 0.94, true), { min: 0.15, center: 0.65, max: 0.94 });
  assert.deepEqual(measureUsbRcAxis(0, 0, 1, false), { min: 0, center: 0.5, max: 1 });
});

test('Loading a legacy one-sided USB calibration repairs only the collapsed side of a mapped stick', () => {
  const valid = { min: -0.7, center: -0.1, max: 0.85 };
  const cfg = cloneDefaultControls();
  cfg.usbRc.rollAxis = 6;
  cfg.usbRc.cal[6] = { min: -0.05, center: 0, max: 0.8 };
  cfg.usbRc.cal[1] = valid;
  cfg.usbRc.expo = 0;
  const loaded = loadSimControls({ getItem: () => JSON.stringify(cfg) }).usbRc;
  assert.deepEqual(loaded.cal[6], { min: -1, center: 0, max: 0.8 });
  assert.deepEqual(loaded.cal[1], valid);
  assert.equal(loaded.expo, 0);
  const src = new GamepadSource(loaded, { deviceKind: 'usb_rc' });
  const pad = { id: 'RC', index: 0, mapping: '', connected: true, axes: [0, -0.1, -1, 0, -1, 0, -0.05], buttons: [] };
  close(src.read([pad]).roll, -(0.05 - 0.04) / 0.96);
});

test('USB center response is monotone across its range and leaves throttle, switches and full stick travel intact', () => {
  const pad = { id: 'RC', index: 0, mapping: '', connected: true, axes: [0, 0, -1, 0, 1, -1], buttons: [] };
  for (const expo of [0.8, 0.3, 0, -0.5]) {
    const src = new GamepadSource({ deadzone: 0, expo, pitchInvert: true }, { deviceKind: 'usb_rc' });
    pad.axes[2] = -1;
    assert.equal(src.read([pad]).armedSwitch, true);
    let previous = -Infinity;
    for (let i = -100; i <= 100; i++) {
      const x = i / 100;
      pad.axes[0] = pad.axes[1] = pad.axes[3] = x;
      pad.axes[2] = 0.2;
      const result = src.read([pad]);
      assert.ok(result.roll > previous);
      previous = result.roll;
      close(result.roll, x * (1 - expo) + x ** 3 * expo);
      close(result.pitch, -result.roll);
      close(result.yaw, result.roll);
      close(result.throttle, 0.6);
      assert.equal(result.modePosOverride, 0);
      if (i === 0 || Math.abs(i) === 100) close(result.roll, x);
    }
  }
});

test('mapRcChannelsForSim preserves identity on defaults and remaps/calibrates channels for sim only', () => {
  const id = mapRcChannelsForSim([256, -512, 512, 0, 1024, 0, 1024, 0]);
  close(id.roll, 0.25);
  close(id.pitch, -0.5);
  close(id.throttle, 0.75);
  close(id.yaw, 0);

  const custom = cloneDefaultControls().rc;
  custom.rollCh = 3;
  custom.yawCh = 0;
  custom.rollInvert = true;
  custom.armCh = 7;
  custom.modeCh = 5;
  const out = mapRcChannelsForSim([512, 0, -1024, 512, 0, 1024, -1024, 1024], custom);
  close(out.roll, -0.5);
  close(out.yaw, 0.5);
  assert.equal(out.ch[4], 1024);
  assert.equal(out.armRawNorm, 1024);
});

test('GamepadSource supports axis-based throttle and mode/camera/reset edge triggers', () => {
  const gpCfg = cloneDefaultControls().gamepad;
  gpCfg.throttleType = 'axis';
  gpCfg.throttleIndex = 1;
  gpCfg.throttleInvert = true;
  gpCfg.modeCycleButton = 3;
  gpCfg.cameraCycleButton = 2;
  gpCfg.resetButton = 9;
  const src = new GamepadSource(gpCfg);

  const buttons = Array.from({ length: 17 }, () => ({ value: 0, pressed: false }));
  const pad = { id: 'Xbox Pad', index: 0, connected: true, mapping: 'standard', axes: [0, -1, 0, 0], buttons };
  // First read latches button-held edge guards on connect (prevents phantom edges)
  src.read([pad]);

  buttons[3].pressed = true;
  buttons[2].pressed = true;
  buttons[9].pressed = true;
  const r2 = src.read([pad]);
  close(r2.throttle, 1.0);
  assert.equal(r2.modeCyclePressed, true);
  assert.equal(r2.cameraCyclePressed, true);
  assert.equal(r2.resetPressed, true);

  // Held buttons should not fire second edge
  const r3 = src.read([pad]);
  assert.equal(r3.modeCyclePressed, false);
  assert.equal(r3.cameraCyclePressed, false);
  assert.equal(r3.resetPressed, false);
});

test('loadSimControls / saveSimControls guard corrupt storage gracefully', () => {
  const store = new Map();
  const mockStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  store.set(SIM_CONTROLS_STORAGE_KEY, '{INVALID_JSON');
  const recovered = loadSimControls(mockStorage);
  assert.equal(recovered.keyboard.rollLeft, 'KeyA');

  const cfg = normalizeSimControls({ keyboard: { rollLeft: 'KeyJ' } });
  saveSimControls(mockStorage, cfg);
  assert.equal(loadSimControls(mockStorage).keyboard.rollLeft, 'KeyJ');

  // F1 XSS & prototype-key hardening: HTML metacharacters are rejected and Object.prototype keys return plain text
  const xssCfg = normalizeSimControls({
    keyboard: {
      rollLeft: '<img src=x>',
      rollRight: 'KeyA" onclick=1',
      pitchUp: '123Invalid',
      yawLeft: 'ArrowLeft',
    },
  });
  assert.equal(xssCfg.keyboard.rollLeft, DEFAULT_SIM_CONTROLS.keyboard.rollLeft);
  assert.equal(xssCfg.keyboard.rollRight, DEFAULT_SIM_CONTROLS.keyboard.rollRight);
  assert.equal(xssCfg.keyboard.pitchUp, DEFAULT_SIM_CONTROLS.keyboard.pitchUp);
  assert.equal(xssCfg.keyboard.yawLeft, 'ArrowLeft');
  assert.equal(formatKeyCode('toString'), 'toString');
  assert.equal(formatKeyCode('constructor'), 'constructor');
  assert.equal(formatKeyCode(123), 'Atanmamış');
});

test('RC throttle and arm midpoint survive remapping, missing and nonfinite inputs use the safe endpoints', () => {
  const rc = {...DEFAULT_SIM_CONTROLS.rc, throttleCh: 5, armCh: 7};
  for (const [raw, throttle, arm] of [[-1, 0.5 - 1/2048, -1], [0, 0.5, 0], [1, 0.5 + 1/2048, 1],
    [undefined, 0, -1024], [Infinity, 0, -1024]]) {
    const channels = Array(8).fill(0);
    channels[5] = channels[7] = raw;
    const s = mapRcChannelsForSim(channels, rc);
    close(s.throttle, throttle);
    assert.equal(s.ch[2], Math.round((2 * throttle - 1) * 1024));
    assert.equal(s.ch[6], arm);
    assert.equal(s.armRawNorm, arm);
  }
});

test('usbRc settings normalize and persist independently of gamepad settings', () => {
  const cfg = normalizeSimControls({
    gamepad: { rollAxis: 2, pitchInvert: true, deadzone: 0.1 },
    usbRc: { rollAxis: 1, pitchAxis: 2, throttleAxis: 0, yawAxis: 3, armType: 'axis', armAxis: 4, armInvert: true, deadzone: 0.03 },
  });
  // Gamepad untouched
  assert.equal(cfg.gamepad.rollAxis, 2);
  assert.equal(cfg.gamepad.pitchInvert, true);
  assert.equal(cfg.gamepad.throttleType, 'button');
  // USB RC independent
  assert.equal(cfg.usbRc.rollAxis, 1);
  assert.equal(cfg.usbRc.pitchAxis, 2);
  assert.equal(cfg.usbRc.throttleAxis, 0);
  assert.equal(cfg.usbRc.throttleIndex, 0);
  assert.equal(cfg.usbRc.throttleType, 'axis');
  assert.equal(cfg.usbRc.armType, 'axis');
  assert.equal(cfg.usbRc.armAxis, 4);
  assert.equal(cfg.usbRc.armInvert, true);
  assert.equal(cfg.usbRc.deadzone, 0.03);
  assert.equal(cfg.usbRc.cal.length, 8);
});

test('usbRc defaults to CH5 ARM / CH6 Mode (no gamepad buttons) and auto-migrates legacy gamepad-button usbRc storage', () => {
  const def = DEFAULT_SIM_CONTROLS.usbRc;
  assert.equal(def.rollAxis, 0);
  assert.equal(def.pitchAxis, 1);
  assert.equal(def.throttleAxis, 2);
  assert.equal(def.yawAxis, 3);
  assert.equal(def.armType, 'axis');
  assert.equal(def.armAxis, 4);
  assert.equal(def.armButton, -1);
  assert.equal(def.modeType, 'axis');
  assert.equal(def.modeAxis, 5);
  assert.equal(def.modeCycleButton, -1);
  assert.equal(def.cameraCycleButton, -1);
  assert.equal(def.resetButton, -1);

  // Old untouched localStorage preset with button:0 ARM -> migrates to CH5 axis while keeping calibration
  const migrated = normalizeSimControls({
    usbRc: {
      rollAxis: 0,
      pitchAxis: 1,
      throttleAxis: 2,
      yawAxis: 3,
      armType: 'button',
      armButton: 0,
      armAxis: -1,
      modeType: 'button',
      modeCycleButton: 1,
      modeAxis: -1,
      cameraCycleButton: 2,
      resetButton: 3,
      deadzone: 0.06,
      cal: [{ min: -0.9, center: 0.05, max: 0.92 }],
    },
  });
  assert.equal(migrated.usbRc.armType, 'axis');
  assert.equal(migrated.usbRc.armAxis, 4);
  assert.equal(migrated.usbRc.armButton, -1);
  assert.equal(migrated.usbRc.modeType, 'axis');
  assert.equal(migrated.usbRc.modeAxis, 5);
  assert.equal(migrated.usbRc.cameraCycleButton, -1);
  assert.equal(migrated.usbRc.resetButton, -1);
  close(migrated.usbRc.cal[0].center, 0.05);
  close(migrated.usbRc.deadzone, 0.06);

  // modeAltButton normalizes and persists on both usbRc and gamepad
  const dual = normalizeSimControls({
    usbRc: { modeType: 'button', modeCycleButton: 0, modeAltButton: 1 },
    gamepad: { modeType: 'button', modeCycleButton: 3, modeAltButton: 4 },
  });
  assert.equal(dual.usbRc.modeAltButton, 1);
  assert.equal(dual.gamepad.modeAltButton, 4);
});
