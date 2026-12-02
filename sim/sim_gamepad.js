import { applyAxisCalibration, normalizeSimControls } from './sim_controls.js';

// W3C standard layout used by DualSense, DualShock and Xbox controllers.
export class GamepadSource {
  constructor(config = null) {
    this._cfg = normalizeSimControls({ gamepad: config }).gamepad;
    this.reset();
  }

  setConfig(config) {
    this._cfg = normalizeSimControls({ gamepad: config }).gamepad;
  }

  getConfig() {
    return this._cfg;
  }

  reset() {
    this.device = null;
    this.crossHeld = true;
    this.modeHeld = true;
    this.camHeld = true;
    this.resetHeld = true;
    this.armed = false;
    this.lastRaw = null;
  }

  read(pads) {
    const devices = Array.from(pads || []).filter(p => p?.connected && p.mapping === 'standard');
    const key = p => p.index + '/' + p.id;
    const pad = devices.find(p => key(p) === this.device) || devices[0];
    if (!pad || key(pad) !== this.device) {
      this.reset();
      if (pad) this.device = key(pad);
    }

    const gp = this._cfg;
    const axisVal = (idx, invert) => {
      const value = pad?.axes?.[idx];
      if (!Number.isFinite(value)) return 0;
      return applyAxisCalibration(value, gp.cal[idx], {
        deadzone: gp.deadzone,
        expo: gp.expo,
        invert,
      });
    };

    const btnVal = idx => {
      if (idx < 0) return 0;
      return Math.max(0, Math.min(1, Number(pad?.buttons?.[idx]?.value) || 0));
    };

    const btnPressed = idx => (idx >= 0 ? Boolean(pad?.buttons?.[idx]?.pressed) : false);

    const readTriggerOrAxis = (type, index, invert) => {
      if (type === 'axis') {
        const signed = axisVal(index, invert);
        return Math.max(0, Math.min(1, (signed + 1) * 0.5));
      }
      const val = btnVal(index);
      return invert ? 1 - val : val;
    };

    const throttle = readTriggerOrAxis(gp.throttleType, gp.throttleIndex, gp.throttleInvert);
    const brake = readTriggerOrAxis(gp.brakeType, gp.brakeIndex, gp.brakeInvert);

    const armDown = btnPressed(gp.armButton);
    if (pad && armDown && !this.crossHeld && (this.armed || throttle < 0.05)) this.armed = !this.armed;
    this.crossHeld = armDown;

    const modeDown = btnPressed(gp.modeCycleButton);
    const modeCyclePressed = Boolean(pad && modeDown && !this.modeHeld);
    this.modeHeld = modeDown;

    const camDown = btnPressed(gp.cameraCycleButton);
    const cameraCyclePressed = Boolean(pad && camDown && !this.camHeld);
    this.camHeld = camDown;

    const resetDown = btnPressed(gp.resetButton);
    const resetPressed = Boolean(pad && resetDown && !this.resetHeld);
    this.resetHeld = resetDown;

    this.lastRaw = pad
      ? {
          connected: true,
          id: pad.id || '',
          axes: Array.from({ length: Math.min(4, pad.axes?.length || 0) }, (_, i) => Number(pad.axes[i]) || 0),
          buttons: Array.from({ length: Math.min(17, pad.buttons?.length || 0) }, (_, i) => Number(pad.buttons[i]?.value) || 0),
        }
      : null;

    return {
      name: pad?.id || '',
      roll: axisVal(gp.rollAxis, gp.rollInvert),
      pitch: axisVal(gp.pitchAxis, gp.pitchInvert),
      yaw: axisVal(gp.yawAxis, gp.yawInvert),
      throttle,
      brake,
      armedSwitch: this.armed,
      failsafe: !pad,
      lostComms: !pad,
      modeCyclePressed,
      cameraCyclePressed,
      resetPressed,
    };
  }
}
