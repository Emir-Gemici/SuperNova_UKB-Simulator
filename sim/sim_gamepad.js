import { USB_RC_GAMEPAD_PRESET, applyAxisCalibration, normalizeSimControls } from './sim_controls.js';

// Supports both W3C standard gamepads (DualSense, DualShock, Xbox) and direct
// USB HID RC transmitters / flight-sim joysticks (mapping === '', 4-8 axes).
export class GamepadSource {
  constructor(config = null, options = {}) {
    this._deviceKind = options?.deviceKind || 'any';
    this.setConfig(config);
    this.reset();
  }

  setConfig(config) {
    if (this._deviceKind === 'usb_rc' || (config && typeof config === 'object' && Object.hasOwn(config, 'throttleAxis'))) {
      this._cfg = normalizeSimControls({ usbRc: config }).usbRc;
    } else {
      this._cfg = normalizeSimControls({ gamepad: config }).gamepad;
    }
  }

  getConfig() {
    return this._cfg;
  }

  reset() {
    this.device = null;
    this.detectedProfile = 'none';
    this.crossHeld = true;
    this.modeHeld = true;
    this.camHeld = true;
    this.resetHeld = true;
    this.armed = false;
    this._lastArmAxisZone = null;
    this._lastArmBtnState = null;
    this._armSwitchSawOff = false;
    this._lastThrottle = 0;
    this.lastRaw = null;
  }

  toggleArm(throttle = this._lastThrottle) {
    if (!this.device) return this.armed;
    if (this.armed || throttle < 0.05) {
      this.armed = !this.armed;
    }
    return this.armed;
  }

  _effectiveConfig(pad) {
    const gp = this._cfg;
    if (!pad) return { eff: gp, profile: 'none' };
    if (this._deviceKind === 'usb_rc') {
      return {
        profile: 'usb_rc',
        eff: {
          ...gp,
          throttleType: 'axis',
          throttleIndex: gp.throttleAxis ?? gp.throttleIndex ?? 2,
        },
      };
    }
    if (pad.mapping === 'standard') return { eff: gp, profile: 'standard' };
    const btnCount = pad.buttons?.length || 0;
    const isDefaultConsoleTriggers =
      gp.throttleType === 'button' &&
      gp.throttleIndex === 7 &&
      gp.rollAxis === 2 &&
      gp.pitchAxis === 3 &&
      gp.yawAxis === 0 &&
      btnCount <= 7;
    if (isDefaultConsoleTriggers) {
      return {
        profile: 'usb_rc_auto',
        eff: {
          ...gp,
          rollAxis: USB_RC_GAMEPAD_PRESET.rollAxis,
          rollInvert: USB_RC_GAMEPAD_PRESET.rollInvert,
          pitchAxis: USB_RC_GAMEPAD_PRESET.pitchAxis,
          pitchInvert: USB_RC_GAMEPAD_PRESET.pitchInvert,
          yawAxis: USB_RC_GAMEPAD_PRESET.yawAxis,
          yawInvert: USB_RC_GAMEPAD_PRESET.yawInvert,
          throttleType: 'axis',
          throttleIndex: USB_RC_GAMEPAD_PRESET.throttleIndex,
          throttleInvert: USB_RC_GAMEPAD_PRESET.throttleInvert,
          brakeType: 'button',
          brakeIndex: -1,
          armType: 'button',
          armButton: btnCount > 0 ? 0 : -1,
          modeType: 'button',
          modeCycleButton: btnCount > 1 ? 1 : -1,
          cameraCycleButton: btnCount > 2 ? 2 : -1,
          resetButton: btnCount > 3 ? 3 : -1,
          deadzone: Math.min(gp.deadzone, USB_RC_GAMEPAD_PRESET.deadzone),
        },
      };
    }
    return { eff: gp, profile: 'custom_hid' };
  }

  read(pads) {
    const allDevices = Array.from(pads || []).filter(
      p => p?.connected && ((p.axes?.length || 0) > 0 || (p.buttons?.length || 0) > 0)
    );
    let devices = allDevices;
    if (this._deviceKind === 'standard') {
      devices = allDevices.filter(p => p.mapping === 'standard');
    } else if (this._deviceKind === 'usb_rc') {
      const nonStd = allDevices.filter(p => p.mapping !== 'standard');
      devices = nonStd.length ? nonStd : allDevices;
    }
    const key = p => p.index + '/' + p.id;
    const pad = devices.find(p => key(p) === this.device) || devices[0];
    if (!pad || key(pad) !== this.device) {
      this.reset();
      if (pad) this.device = key(pad);
    }

    const { eff, profile } = this._effectiveConfig(pad);
    this.detectedProfile = profile;

    const axisVal = (idx, invert, opts = null) => {
      if (idx < 0) return 0;
      const value = pad?.axes?.[idx];
      if (!Number.isFinite(value)) return 0;
      return applyAxisCalibration(value, eff.cal[idx], {
        deadzone: opts ? opts.deadzone : eff.deadzone,
        expo: opts ? opts.expo : eff.expo,
        invert,
      });
    };

    const btnVal = idx => {
      if (idx < 0) return 0;
      return Math.max(0, Math.min(1, Number(pad?.buttons?.[idx]?.value) || 0));
    };

    const btnPressed = idx => (idx >= 0 ? Boolean(pad?.buttons?.[idx]?.pressed) : false);

    const readTriggerOrAxis = (type, index, invert) => {
      if (index < 0) return 0;
      if (type === 'axis') {
        const signed = axisVal(index, invert, { deadzone: 0, expo: 0 });
        return Math.max(0, Math.min(1, (signed + 1) * 0.5));
      }
      const val = btnVal(index);
      return invert ? 1 - val : val;
    };

    const throttle = readTriggerOrAxis(eff.throttleType, eff.throttleIndex, eff.throttleInvert);
    const brake = readTriggerOrAxis(eff.brakeType, eff.brakeIndex, eff.brakeInvert);
    this._lastThrottle = throttle;

    const axisCount = pad?.axes?.length || 0;
    const hasAxis = idx => Boolean(pad && idx >= 0 && idx < axisCount && Number.isFinite(pad.axes[idx]));

    if (eff.armType === 'axis') {
      if (hasAxis(eff.armAxis)) {
        const armAx = axisVal(eff.armAxis, eff.armInvert, { deadzone: 0, expo: 0 });
        const switchOn = armAx > 0.3;
        if (switchOn) {
          if (this.armed || throttle < 0.05) this.armed = true;
        } else if (this._lastArmAxisZone === 1) {
          this.armed = false;
        }
        this._lastArmAxisZone = switchOn ? 1 : -1;
      } else {
        this._lastArmAxisZone = null;
      }
      this.crossHeld = false;
      this._lastArmBtnState = null;
      this._armSwitchSawOff = false;
    } else if (this._deviceKind === 'usb_rc' && eff.armButton >= 0) {
      const rawDown = btnPressed(eff.armButton);
      const switchOn = eff.armInvert ? !rawDown : rawDown;
      if (pad) {
        if (!switchOn) {
          if (this._lastArmBtnState === true) this.armed = false;
          this._lastArmBtnState = false;
          this._armSwitchSawOff = true;
        } else {
          if (this.armed || (this._armSwitchSawOff && throttle < 0.05)) this.armed = true;
          this._lastArmBtnState = true;
        }
      }
      this.crossHeld = rawDown;
      this._lastArmAxisZone = null;
    } else {
      const armDown = btnPressed(eff.armButton);
      if (pad && armDown && !this.crossHeld && (this.armed || throttle < 0.05)) this.armed = !this.armed;
      this.crossHeld = armDown;
      this._lastArmAxisZone = null;
      this._lastArmBtnState = null;
      this._armSwitchSawOff = false;
    }

    let modeCyclePressed = false;
    let modePosOverride = null;
    if (eff.modeType === 'axis') {
      if (hasAxis(eff.modeAxis)) {
        const modeAx = axisVal(eff.modeAxis, eff.modeInvert, { deadzone: 0, expo: 0 });
        modePosOverride = modeAx < -0.45 ? 0 : modeAx > 0.45 ? 2 : 1;
      }
      this.modeHeld = false;
    } else if (
      pad &&
      eff.modeCycleButton >= 0 &&
      eff.modeAltButton >= 0 &&
      eff.modeAltButton !== eff.modeCycleButton
    ) {
      const btnA = btnPressed(eff.modeCycleButton);
      const btnB = btnPressed(eff.modeAltButton);
      if (btnA && !btnB) modePosOverride = eff.modeInvert ? 2 : 0;
      else if (btnB && !btnA) modePosOverride = eff.modeInvert ? 0 : 2;
      else modePosOverride = 1;
      this.modeHeld = false;
    } else {
      const modeDown = btnPressed(eff.modeCycleButton);
      modeCyclePressed = Boolean(pad && modeDown && !this.modeHeld);
      this.modeHeld = modeDown;
    }

    const camDown = btnPressed(eff.cameraCycleButton);
    const cameraCyclePressed = Boolean(pad && camDown && !this.camHeld);
    this.camHeld = camDown;

    const resetDown = btnPressed(eff.resetButton);
    const resetPressed = Boolean(pad && resetDown && !this.resetHeld);
    this.resetHeld = resetDown;

    const sticks = {
      roll: axisVal(eff.rollAxis, eff.rollInvert),
      pitch: axisVal(eff.pitchAxis, eff.pitchInvert),
      yaw: axisVal(eff.yawAxis, eff.yawInvert),
    };
    this.lastRaw = pad
      ? {
          connected: true,
          id: pad.id || '',
          index: pad.index,
          sticks,
          mapping: pad.mapping || '',
          profile,
          axisCount: pad.axes?.length || 0,
          buttonCount: pad.buttons?.length || 0,
          axes: Array.from({ length: Math.min(8, pad.axes?.length || 0) }, (_, i) => Number(pad.axes[i]) || 0),
          buttons: Array.from({ length: Math.min(17, pad.buttons?.length || 0) }, (_, i) => Number(pad.buttons[i]?.value) || 0),
        }
      : null;

    return {
      name: pad?.id || '',
      profile,
      ...sticks,
      throttle,
      brake,
      armedSwitch: this.armed,
      failsafe: !pad,
      lostComms: !pad,
      modeCyclePressed,
      modePosOverride,
      cameraCyclePressed,
      resetPressed,
    };
  }
}
