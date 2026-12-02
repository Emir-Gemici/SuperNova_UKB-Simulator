// W3C standard layout used by DualSense, DualShock and Xbox controllers.
export class GamepadSource {
  reset() {
    this.device = null;
    this.crossHeld = true;
    this.armed = false;
  }

  constructor() { this.reset(); }

  read(pads) {
    const devices = Array.from(pads || []).filter(p => p?.connected && p.mapping === 'standard');
    const key = p => p.index + '/' + p.id;
    const pad = devices.find(p => key(p) === this.device) || devices[0];
    if (!pad || key(pad) !== this.device) {
      this.reset();
      if (pad) this.device = key(pad);
    }
    const stick = index => {
      const value = pad?.axes[index];
      if (!Number.isFinite(value)) return 0;
      return Math.sign(value) * Math.max(0, Math.min(1, (Math.abs(value) - 0.08) / 0.92));
    };
    const trigger = index => Math.max(0, Math.min(1, Number(pad?.buttons[index]?.value) || 0));
    const throttle = trigger(7);
    const cross = !!pad?.buttons[0]?.pressed;
    if (pad && cross && !this.crossHeld && (this.armed || throttle < 0.05)) this.armed = !this.armed;
    this.crossHeld = cross;
    return {name: pad?.id || '', roll: stick(2), pitch: -stick(3), yaw: stick(0),
      throttle, brake: trigger(6), armedSwitch: this.armed, failsafe: !pad, lostComms: !pad};
  }
}
