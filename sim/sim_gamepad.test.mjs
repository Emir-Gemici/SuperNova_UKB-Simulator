import test from 'node:test';
import assert from 'node:assert/strict';
import { GamepadSource } from './sim_gamepad.js';

test('DualSense standard axes, triggers, dead zone and disconnect', () => {
  const source = new GamepadSource();
  const buttons = Array.from({length: 17}, () => ({value: 0, pressed: false}));
  const pad = {id: 'DualSense', index: 0, connected: true, mapping: 'standard', axes: [0.05, 0, 1, 1], buttons};
  buttons[7].value = 0.8;
  buttons[6].value = 0.3;
  let input = source.read([pad]);
  assert.deepEqual([input.roll, input.pitch, input.yaw, input.throttle, input.brake], [1, -1, 0, 0.8, 0.3]);
  buttons[0].pressed = true;
  assert.equal(source.read([pad]).armedSwitch, false);
  buttons[0].pressed = false;
  buttons[7].value = 0;
  source.read([pad]);
  buttons[0].pressed = true;
  assert.equal(source.read([pad]).armedSwitch, true);
  assert.equal(source.read([pad]).armedSwitch, true);
  input = source.read([null]);
  assert.deepEqual([input.armedSwitch, input.failsafe, input.throttle], [false, true, 0]);
  assert.equal(source.read([pad]).armedSwitch, false);
});
