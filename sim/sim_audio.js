// Local Web Audio synthesis. Zero external assets; creates AudioContext lazily on user gesture.
function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export class FlightAudio {
  constructor(createContext = () => new (globalThis.AudioContext || globalThis.webkitAudioContext)()) {
    this.createContext = createContext;
    this.enabled = false;
    this.active = false;
    this.crashed = false;
    this.volume = 1.0;
    this.lastArmed = null;
    this.burst = null;
    this.wasOnGround = null;
  }

  build() {
    const ctx = this.ctx = this.createContext();
    const gain = output => {
      const node = ctx.createGain();
      node.gain.value = 0;
      node.connect(output);
      return node;
    };
    let outputNode = ctx.destination;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const limiter = this.limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -6;
      limiter.knee.value = 12;
      limiter.ratio.value = 6;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.12;
      limiter.connect(ctx.destination);
      outputNode = limiter;
    }
    this.master = gain(outputNode);
    this.motor = gain(this.master);
    this.propFilter = ctx.createBiquadFilter();
    this.propFilter.type = 'lowpass';
    this.propFilter.frequency.value = 550;
    this.propFilter.Q.value = 2.2;
    this.propFilter.connect(this.motor);
    this.props = [-5, 5].map(cents => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.detune.value = cents;
      osc.frequency.value = 40;
      osc.connect(this.propFilter);
      osc.start();
      return osc;
    });
    this.whineGain = gain(this.master);
    this.whine = ctx.createOscillator();
    this.whine.type = 'sine';
    this.whine.frequency.value = 120;
    this.whine.connect(this.whineGain);
    this.whine.start();
    this.wind = gain(this.master);
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const samples = this.noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 600;
    this.windFilter.Q.value = 0.9;
    const airflow = ctx.createBufferSource();
    airflow.buffer = this.noise;
    airflow.loop = true;
    airflow.connect(this.windFilter).connect(this.wind);
    airflow.start();
    this.stallGain = gain(this.master);
    this.stallOsc = ctx.createOscillator();
    this.stallOsc.type = 'triangle';
    this.stallOsc.frequency.value = 880;
    this.stallOsc.connect(this.stallGain);
    this.stallOsc.start();
  }

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1.0));
    if (this.ctx && this.enabled && this.active) {
      this.master.gain.value = 1.6 * this.volume;
    }
  }

  async setEnabled(value, { playConfirm = false } = {}) {
    const enable = Boolean(value);
    const wasEnabled = this.enabled;
    if (enable && !this.ctx) {
      if (typeof globalThis.AudioContext !== 'function' && typeof globalThis.webkitAudioContext !== 'function' && this.createContext.toString().includes('AudioContext')) {
        this.enabled = false;
        return;
      }
      try {
        this.build();
      } catch {
        this.enabled = false;
        return;
      }
    }
    this.enabled = enable;
    await this.sync();
    if (enable && !wasEnabled && playConfirm && this.enabled && this.active && this.ctx?.state === 'running') {
      this.playCue([520, 780], 0.065);
    }
  }

  setActive(value) {
    this.active = Boolean(value);
    return this.sync();
  }

  async sync() {
    if (!this.ctx) return;
    if (this.enabled && this.active) {
      await this.ctx.resume();
      if (this.enabled && this.active) this.master.gain.value = 1.6 * this.volume;
    } else {
      this.master.gain.value = 0;
      this.silence();
      await this.ctx.suspend();
    }
  }

  silence() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const gain of [this.motor.gain, this.whineGain.gain, this.wind.gain, this.stallGain.gain]) {
      gain.cancelScheduledValues(t);
      gain.setValueAtTime(0, t);
    }
    try { this.burst?.stop(); } catch {}
    this.burst = null;
  }

  reset() {
    this.silence();
    this.crashed = false;
    this.lastArmed = null;
    this.wasOnGround = null;
  }

  playCue(freqs, stepS = 0.065) {
    if (!this.ctx || !this.master || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    freqs.forEach((hz, i) => {
      const start = t0 + i * stepS;
      const stop = start + stepS * 0.92;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(hz, start);
      env.gain.setValueAtTime(0.001, start);
      env.gain.exponentialRampToValueAtTime(0.48, start + 0.01);
      env.gain.exponentialRampToValueAtTime(0.001, stop);
      osc.connect(env).connect(this.master);
      osc.onended = () => {
        osc.disconnect();
        env.disconnect();
      };
      osc.start(start);
      try { osc.stop?.(stop + 0.01); } catch {}
    });
  }

  playImpact() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const burst = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter(), envelope = ctx.createGain();
    burst.buffer = this.noise;
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(3200, t);
    filter.frequency.exponentialRampToValueAtTime(110, t + 0.75);
    envelope.gain.setValueAtTime(1.4, t);
    envelope.gain.exponentialRampToValueAtTime(0.001, t + 0.78);
    burst.connect(filter).connect(envelope).connect(this.master);
    this.burst = burst;
    burst.onended = () => {
      burst.disconnect(); filter.disconnect(); envelope.disconnect();
      if (this.burst === burst) this.burst = null;
    };
    burst.start(t);
    burst.stop(t + 0.8);
  }

  playTouchdown(sinkMs = 1.0) {
    if (!this.ctx || !this.master || !this.noise || this.ctx.state !== 'running') return;
    const ctx = this.ctx, t = ctx.currentTime;
    const sink = Math.abs(finiteOr(sinkMs, 1.0));
    const intensity = Math.min(1, Math.max(0.25, sink / 3.0));
    const burst = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter(), envelope = ctx.createGain();
    burst.buffer = this.noise;
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400 + 1200 * intensity, t);
    filter.frequency.exponentialRampToValueAtTime(180, t + 0.14);
    envelope.gain.setValueAtTime(0.001, t);
    envelope.gain.exponentialRampToValueAtTime(0.75 * intensity, t + 0.012);
    envelope.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    burst.connect(filter).connect(envelope).connect(this.master);
    burst.onended = () => {
      burst.disconnect(); filter.disconnect(); envelope.disconnect();
    };
    burst.start(t);
    try { burst.stop?.(t + 0.18); } catch {}
  }

  dispose() {
    this.enabled = false;
    this.active = false;
    if (!this.ctx) return;
    this.silence();
    for (const osc of (this.props || [])) { try { osc.stop?.(); osc.disconnect?.(); } catch {} }
    try { this.whine?.stop?.(); this.whine?.disconnect?.(); } catch {}
    try { this.stallOsc?.stop?.(); this.stallOsc?.disconnect?.(); } catch {}
    try { this.ctx.close?.(); } catch {}
    this.ctx = null;
  }

  update(state, { cameraMode = 'chase' } = {}) {
    const crashed = Boolean(state.status?.crashed);
    const firstImpact = crashed && !this.crashed;
    this.crashed = crashed;
    const armed = state.fc?.armed;
    const hasOnGround = state.status?.onGround !== undefined && state.status?.onGround !== null;
    const onGround = hasOnGround ? Boolean(state.status.onGround) : null;
    const prevGround = this.wasOnGround;
    if (hasOnGround) this.wasOnGround = onGround;
    if (!this.enabled || !this.active || this.ctx?.state !== 'running') {
      if (armed !== undefined) this.lastArmed = Boolean(armed);
      return;
    }
    if (armed !== undefined) {
      const armedBool = Boolean(armed);
      if (this.lastArmed !== null && armedBool !== this.lastArmed && !crashed) {
        this.playCue(armedBool ? [660, 990] : [520, 390], 0.065);
      }
      this.lastArmed = armedBool;
    }
    if (crashed) {
      if (firstImpact) { this.silence(); this.playImpact(); }
      return;
    }
    const t = this.ctx.currentTime;
    const rpm = Math.max(0, finiteOr(state.surfaces?.propRpm, 0));
    const airspeed = Math.max(0, finiteOr(state.velocity?.airspeedMs, 0));
    if (prevGround === false && onGround === true && airspeed > 4) {
      const eventSink = state.status?.landingEvent?.verticalSpeedMs;
      const sinkMs = Number.isFinite(eventSink) ? Math.abs(eventSink) : Math.abs(finiteOr(state.velocity?.verticalSpeedMs, 1.2));
      this.playTouchdown(sinkMs);
    }
    const maxRpm = Math.max(500, finiteOr(state.propulsion?.propMaxRpm, 9500));
    const blades = Math.max(2, finiteOr(state.propulsion?.propBlades, 2));
    const power = Math.min(1, rpm / maxRpm);
    const speed = Math.min(1, airspeed / 50);
    const stallProx = (hasOnGround && onGround) ? 0 : Math.min(1, Math.max(0, finiteOr(state.velocity?.stallProximity, 0)));
    const preStallBuffet = stallProx > 0.45 ? (stallProx - 0.45) / 0.55 : 0;
    const bladeHz = Math.max(25, blades * rpm / 60);
    const camGain = cameraMode === 'fpv' ? 0.85 : cameraMode === 'los' ? 0.72 : 1.0;
    const camLpOffset = cameraMode === 'fpv' ? -300 : cameraMode === 'los' ? -600 : 0;
    for (const osc of this.props) osc.frequency.setTargetAtTime(bladeHz, t, 0.03);
    this.propFilter.frequency.setTargetAtTime(Math.max(220, 550 + 3600 * power + camLpOffset), t, 0.04);
    this.motor.gain.setTargetAtTime((rpm > 10 ? 0.18 + 0.72 * power ** 0.85 : 0) * camGain, t, 0.03);
    this.whine.frequency.setTargetAtTime(Math.max(75, 3 * bladeHz), t, 0.03);
    this.whineGain.gain.setTargetAtTime((rpm > 10 ? 0.24 * power : 0) * camGain, t, 0.03);
    this.windFilter.frequency.setTargetAtTime(Math.max(150, 600 + 3800 * speed - preStallBuffet * 900 + camLpOffset * 0.5), t, 0.1);
    const baseWindGain = airspeed > 0.5 ? 1.15 * speed ** 1.2 * camGain : 0;
    this.wind.gain.setTargetAtTime(baseWindGain + preStallBuffet * 0.35 * (0.5 + 0.5 * Math.sin(t * 28)), t, 0.08);
    const stalled = Boolean(state.status?.stalled);
    const beepOn = stalled && (Math.floor(t * 6) % 2 === 0);
    this.stallGain.gain.setTargetAtTime(beepOn ? 0.45 : 0, t, 0.01);
  }
}
