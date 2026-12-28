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

test('Direct USB RC HID controller (mapping="", 5 axes, 5 buttons like VID_1781&PID_0E56) works out-of-the-box', () => {
  const source = new GamepadSource();
  const buttons = Array.from({ length: 5 }, () => ({ value: 0, pressed: false }));
  const pad = {
    id: 'MS PC-oyun çubuğu sürücüsü (Vendor: 1781 Product: 0e56)',
    index: 0,
    connected: true,
    mapping: '',
    axes: [0.5, -0.5, 0.0, 0.25, -1.0],
    buttons,
  };
  const r1 = source.read([pad]);
  assert.equal(r1.failsafe, false);
  assert.equal(r1.profile, 'usb_rc_auto');
  assert.equal(source.lastRaw.axes.length, 5);
  assert.equal(source.lastRaw.buttonCount, 5);
  // AETR: axis 0=roll, 1=pitch, 2=throttle (smooth mid-stick=0.5, no deadzone), 3=yaw
  assert.ok(r1.roll > 0.45 && r1.roll < 0.55);
  assert.ok(r1.pitch < -0.45 && r1.pitch > -0.55);
  assert.equal(r1.throttle, 0.5);
  assert.ok(r1.yaw > 0.2 && r1.yaw < 0.3);

  // Throttle high blocks toggleArm(); throttle low allows toggleArm()
  assert.equal(source.toggleArm(), false);
  pad.axes[2] = -1.0;
  const rLow = source.read([pad]);
  assert.equal(rLow.throttle, 0);
  assert.equal(source.toggleArm(), true);
  assert.equal(source.read([pad]).armedSwitch, true);

  // Full throttle maps to 1.0
  pad.axes[2] = 1.0;
  assert.equal(source.read([pad]).throttle, 1.0);
});

test('USB RC AUX switch axes control ARM (with low-throttle interlock) and 3-position flight mode', () => {
  const source = new GamepadSource({
    rollAxis: 0,
    pitchAxis: 1,
    yawAxis: 3,
    throttleType: 'axis',
    throttleIndex: 2,
    armType: 'axis',
    armAxis: 4,
    modeType: 'axis',
    modeAxis: 5,
  });
  const pad = {
    id: 'EdgeTX USB Joystick',
    index: 0,
    connected: true,
    mapping: '',
    axes: [0, 0, 0.5, 0, 1.0, -1.0],
    buttons: [],
  };
  // High throttle -> AUX ARM axis > 0.3 must NOT arm
  let r = source.read([pad]);
  assert.equal(r.armedSwitch, false);
  assert.equal(r.modePosOverride, 0);

  // Lower throttle -> AUX ARM axis arms; mode axis 0 -> RATE (1); mode axis +1 -> SELF_LEVELLED (2)
  pad.axes[2] = -1.0;
  pad.axes[5] = 0.0;
  r = source.read([pad]);
  assert.equal(r.armedSwitch, true);
  assert.equal(r.modePosOverride, 1);

  pad.axes[5] = 1.0;
  assert.equal(source.read([pad]).modePosOverride, 2);

  // AUX ARM axis low disarms
  pad.axes[4] = -1.0;
  assert.equal(source.read([pad]).armedSwitch, false);
});

test('deviceKind isolates standard gamepad from USB RC (AT9S Pro VID_1781&PID_0E56)', () => {
  const gpSrc = new GamepadSource(null, { deviceKind: 'standard' });
  const usbSrc = new GamepadSource({ rollAxis: 0, pitchAxis: 1, throttleAxis: 2, yawAxis: 3, armType: 'axis', armAxis: 4, armInvert: true }, { deviceKind: 'usb_rc' });
  const at9s = {
    id: 'MS PC-oyun çubuğu sürücüsü (Vendor: 1781 Product: 0e56)',
    index: 0,
    connected: true,
    mapping: '',
    axes: [0.5, -0.5, -1.0, 0.25, -1.0],
    buttons: Array.from({ length: 5 }, () => ({ value: 0, pressed: false })),
  };
  const dualsense = {
    id: 'DualSense Wireless Controller',
    index: 1,
    connected: true,
    mapping: 'standard',
    axes: [0, 0, -0.5, 0.5],
    buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false })),
  };

  // Standard source picks DualSense only; USB RC source picks AT9S Pro only
  const gOut = gpSrc.read([at9s, dualsense]);
  const uOut = usbSrc.read([at9s, dualsense]);
  assert.equal(gOut.name, 'DualSense Wireless Controller');
  assert.equal(uOut.name, at9s.id);
  assert.equal(uOut.profile, 'usb_rc');
  // armInvert=true with axis[4]=-1.0 -> inverted +1.0 > 0.3 with low throttle (-1.0 -> 0%) -> ARMED
  assert.equal(uOut.throttle, 0);
  assert.equal(uOut.armedSwitch, true);
  // If only AT9S Pro is connected, standard GamepadSource stays disconnected (failsafe=true)
  assert.equal(gpSrc.read([at9s]).failsafe, true);
});

test('AT9S Pro 5-axis USB RC defaults to CH5 ARM without locking mode on missing CH6 axis', () => {
  const usbSrc = new GamepadSource(null, { deviceKind: 'usb_rc' });
  const at9s = {
    id: 'MS PC-oyun çubuğu sürücüsü (Vendor: 1781 Product: 0e56)',
    index: 0,
    connected: true,
    mapping: '',
    axes: [0, 0, -1.0, 0, -1.0],
    buttons: Array.from({ length: 5 }, () => ({ value: 0, pressed: false })),
  };

  // Initial connect: CH5 low (-1) -> disarmed; missing axis[5] must NOT lock modePosOverride
  let out = usbSrc.read([at9s]);
  assert.equal(out.armedSwitch, false);
  assert.equal(out.modePosOverride, null);

  // High throttle + CH5 high -> interlock blocks arming
  at9s.axes[2] = 0.5;
  at9s.axes[4] = 1.0;
  out = usbSrc.read([at9s]);
  assert.equal(out.armedSwitch, false);

  // Lower throttle with CH5 high -> ARMED
  at9s.axes[2] = -1.0;
  out = usbSrc.read([at9s]);
  assert.equal(out.armedSwitch, true);

  // Flip CH5 low -> immediately DISARMED
  at9s.axes[4] = -1.0;
  out = usbSrc.read([at9s]);
  assert.equal(out.armedSwitch, false);

  // On-screen toggleArm() works while CH5 stays steady low, and flipping CH5 high->low disarms cleanly
  assert.equal(usbSrc.toggleArm(), true);
  assert.equal(usbSrc.read([at9s]).armedSwitch, true);
  at9s.axes[4] = 1.0;
  assert.equal(usbSrc.read([at9s]).armedSwitch, true);
  at9s.axes[4] = -1.0;
  assert.equal(usbSrc.read([at9s]).armedSwitch, false);
});

test('3-position mode switches work across unipolar [0, 0.5, 1] axis, trimmed bipolar axis, and dual-button HID switches', () => {
  // 1) Unipolar [0.0, 0.5, 1.0] axis after span calibration { min: 0, center: 0.5, max: 1 }
  const uniCal = Array.from({ length: 8 }, () => ({ min: -1, center: 0, max: 1 }));
  uniCal[4] = { min: 0.0, center: 0.5, max: 1.0 };
  const uniSrc = new GamepadSource({ modeType: 'axis', modeAxis: 4, armType: 'button', armButton: -1, cal: uniCal }, { deviceKind: 'usb_rc' });
  const pad = { id: 'AT9S Pro', index: 0, connected: true, mapping: '', axes: [0, 0, -1, 0, 0.0], buttons: Array.from({ length: 5 }, () => ({ value: 0, pressed: false })) };
  assert.equal(uniSrc.read([pad]).modePosOverride, 0);
  pad.axes[4] = 0.5;
  assert.equal(uniSrc.read([pad]).modePosOverride, 1);
  pad.axes[4] = 1.0;
  assert.equal(uniSrc.read([pad]).modePosOverride, 2);

  // 2) Asymmetric/trimmed bipolar [-0.85, +0.35, +0.90] stays cleanly 3-position with +-0.45 band
  const biSrc = new GamepadSource({ modeType: 'axis', modeAxis: 4, armType: 'button', armButton: -1 }, { deviceKind: 'usb_rc' });
  pad.axes[4] = -0.85;
  assert.equal(biSrc.read([pad]).modePosOverride, 0);
  pad.axes[4] = 0.35;
  assert.equal(biSrc.read([pad]).modePosOverride, 1);
  pad.axes[4] = 0.90;
  assert.equal(biSrc.read([pad]).modePosOverride, 2);

  // 3) Dual-button 3-position HID switch (SW1=pos0, neither=pos1, SW2=pos2) + invert
  const dualSrc = new GamepadSource({ modeType: 'button', modeCycleButton: 0, modeAltButton: 1, modeInvert: false }, { deviceKind: 'usb_rc' });
  pad.buttons[0].pressed = true; pad.buttons[1].pressed = false;
  assert.equal(dualSrc.read([pad]).modePosOverride, 0);
  pad.buttons[0].pressed = false; pad.buttons[1].pressed = false;
  assert.equal(dualSrc.read([pad]).modePosOverride, 1);
  pad.buttons[0].pressed = false; pad.buttons[1].pressed = true;
  assert.equal(dualSrc.read([pad]).modePosOverride, 2);

  dualSrc.setConfig({ modeType: 'button', modeCycleButton: 0, modeAltButton: 1, modeInvert: true });
  pad.buttons[0].pressed = true; pad.buttons[1].pressed = false;
  assert.equal(dualSrc.read([pad]).modePosOverride, 2);
  pad.buttons[0].pressed = false; pad.buttons[1].pressed = true;
  assert.equal(dualSrc.read([pad]).modePosOverride, 0);
});

test('USB RC latched ARM switch (HID button and unipolar/3-pos axis) disarms on a single flip OFF and honors armInvert', () => {
  // 1) HID latched toggle switch (SW1 / button 0): OFF -> ON arms, single flip OFF disarms even at high throttle
  const btnSrc = new GamepadSource({ armType: 'button', armButton: 0, armInvert: false }, { deviceKind: 'usb_rc' });
  const pad = {
    id: 'AT9S Pro',
    index: 0,
    connected: true,
    mapping: '',
    axes: [0, 0, -1.0, 0, 0.0],
    buttons: Array.from({ length: 5 }, () => ({ value: 0, pressed: false })),
  };
  assert.equal(btnSrc.read([pad]).armedSwitch, false);
  pad.buttons[0].pressed = true;
  assert.equal(btnSrc.read([pad]).armedSwitch, true);
  // Raise throttle and flip switch OFF ONCE -> immediate DISARM (no close-open-close!)
  pad.axes[2] = 0.8;
  pad.buttons[0].pressed = false;
  assert.equal(btnSrc.read([pad]).armedSwitch, false);

  // 2) Connect with switch ALREADY ON -> safety interlock stays disarmed until cycled OFF -> ON
  const freshSrc = new GamepadSource({ armType: 'button', armButton: 0, armInvert: false }, { deviceKind: 'usb_rc' });
  pad.axes[2] = -1.0;
  pad.buttons[0].pressed = true;
  assert.equal(freshSrc.read([pad]).armedSwitch, false);
  pad.buttons[0].pressed = false;
  assert.equal(freshSrc.read([pad]).armedSwitch, false);
  pad.buttons[0].pressed = true;
  assert.equal(freshSrc.read([pad]).armedSwitch, true);

  // 3) armInvert: true on HID switch (pressed=OFF, released=ON)
  const invSrc = new GamepadSource({ armType: 'button', armButton: 0, armInvert: true }, { deviceKind: 'usb_rc' });
  pad.buttons[0].pressed = true; // OFF
  assert.equal(invSrc.read([pad]).armedSwitch, false);
  pad.buttons[0].pressed = false; // ON
  assert.equal(invSrc.read([pad]).armedSwitch, true);
  pad.buttons[0].pressed = true; // single flip OFF -> immediate DISARM
  assert.equal(invSrc.read([pad]).armedSwitch, false);

  // 4) Unipolar / 3-pos analog CH5: +1.0 -> 0.0 disarms immediately on single flip
  const axSrc = new GamepadSource({ armType: 'axis', armAxis: 4 }, { deviceKind: 'usb_rc' });
  pad.axes[4] = 0.0;
  assert.equal(axSrc.read([pad]).armedSwitch, false);
  pad.axes[4] = 1.0;
  assert.equal(axSrc.read([pad]).armedSwitch, true);
  pad.axes[4] = 0.0;
  assert.equal(axSrc.read([pad]).armedSwitch, false);
});
