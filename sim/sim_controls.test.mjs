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
