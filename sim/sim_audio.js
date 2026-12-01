// Local Web Audio synthesis. The browser creates the context on the sound button gesture.
export class FlightAudio {
  constructor(createContext = () => new AudioContext()) {
    this.createContext = createContext;
    this.enabled = false;
    this.active = false;
    this.crashed = false;
  }

  build() {
    const ctx = this.ctx = this.createContext();
    const gain = output => {
      const node = ctx.createGain();
      node.gain.value = 0;
      node.connect(output);
      return node;
    };
    this.master = gain(ctx.destination);
    this.motor = gain(this.master);
    this.wind = gain(this.master);
    this.props = [0, 4].map(cents => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.detune.value = cents;
      osc.connect(this.motor);
      osc.start();
      return osc;
    });
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const samples = this.noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.Q.value = 0.6;
    const airflow = ctx.createBufferSource();
    airflow.buffer = this.noise;
    airflow.loop = true;
    airflow.connect(this.windFilter).connect(this.wind);
    airflow.start();
  }

  async setEnabled(value) {
    if (value && !this.ctx) this.build();
    this.enabled = value;
    await this.sync();
  }

  setActive(value) {
    this.active = value;
    return this.sync();
  }

  async sync() {
    if (!this.ctx) return;
    if (this.enabled && this.active) {
      await this.ctx.resume();
      if (this.enabled && this.active) this.master.gain.value = 0.65;
    } else {
      this.master.gain.value = 0;
      this.silence();
      await this.ctx.suspend();
    }
  }

  silence() {
    if (!this.ctx) return;
    for (const gain of [this.motor.gain, this.wind.gain]) {
      gain.cancelScheduledValues(this.ctx.currentTime);
      gain.setValueAtTime(0, this.ctx.currentTime);
    }
    this.burst?.stop();
    this.burst = null;
  }

  reset() {
    this.silence();
    this.crashed = false;
  }

  playImpact() {
    const ctx = this.ctx, t = ctx.currentTime;
    const burst = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter(), envelope = ctx.createGain();
    burst.buffer = this.noise;
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, t);
    filter.frequency.exponentialRampToValueAtTime(110, t + 0.65);
    envelope.gain.setValueAtTime(0.65, t);
    envelope.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    burst.connect(filter).connect(envelope).connect(this.master);
    this.burst = burst;
    burst.onended = () => {
      burst.disconnect(); filter.disconnect(); envelope.disconnect();
      if (this.burst === burst) this.burst = null;
    };
    burst.start(t);
    burst.stop(t + 0.72);
  }

  update(state) {
    const crashed = state.status.crashed;
    const firstImpact = crashed && !this.crashed;
    this.crashed = crashed;
    if (!this.enabled || !this.active || this.ctx?.state !== 'running') return;
    if (crashed) {
      if (firstImpact) { this.silence(); this.playImpact(); }
      return;
    }
    const t = this.ctx.currentTime, rpm = state.surfaces.propRpm;
    const speed = Math.min(1, Math.max(0, state.velocity.airspeedMs / 55));
    const power = Math.min(1, Math.max(0, rpm / 9500));
    for (const osc of this.props) osc.frequency.setTargetAtTime(Math.max(20, 2 * rpm / 60), t, 0.03);
    this.motor.gain.setTargetAtTime(0.13 * power, t, 0.03);
    this.windFilter.frequency.setTargetAtTime(350 + 2200 * speed, t, 0.12);
    this.wind.gain.setTargetAtTime(0.21 * speed ** 1.5, t, 0.12);
  }
}
