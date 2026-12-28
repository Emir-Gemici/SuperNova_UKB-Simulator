import test from 'node:test';
import assert from 'node:assert/strict';
import { FlightAudio } from './sim_audio.js';

function testContext({ throwOnBurstStop = false } = {}) {
  const param = () => ({
    value: 0,
    cancelScheduledValues() {},
    setValueAtTime(v) { this.value = v; },
    setTargetAtTime(v) { this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
  });
  const node = () => ({ connect(next) { return next; }, disconnect() {} });
  const sources = [], oscillators = [], compressors = [];
  return {
    sampleRate: 8000, currentTime: 0, state: 'suspended', destination: node(),
    sources, oscillators, compressors,
    async resume() { this.state = 'running'; }, async suspend() { this.state = 'suspended'; },
    createGain: () => ({ ...node(), gain: param() }),
    createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param() }),
    createDynamicsCompressor() {
      const comp = {
        ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
      };
      compressors.push(comp);
      return comp;
    },
    createBuffer: (_, length) => ({ getChannelData: () => new Float32Array(length) }),
    createOscillator() {
      const osc = {
        ...node(), type: 'sine', frequency: param(), detune: param(),
        started: false, stopped: false,
        start() { this.started = true; },
        stop() { this.stopped = true; },
      };
      oscillators.push(osc);
      return osc;
    },
    createBufferSource() {
      const source = {
        ...node(), started: false,
        start() { this.started = true; },
        stop(when) {
          if (throwOnBurstStop && when === undefined) {
            const err = new Error('InvalidStateError');
            err.name = 'InvalidStateError';
            throw err;
          }
        },
      };
      sources.push(source);
      return source;
    },
  };
}

test('Audio opens lazily with limiter + confirmation chime and produces boosted motor/wind levels', async () => {
  let creations = 0;
  const ctx = testContext();
  const audio = new FlightAudio(() => { creations++; return ctx; });
  const state = {
    status: { crashed: false, stalled: false },
    velocity: { airspeedMs: 25 },
    surfaces: { propRpm: 6000 },
    fc: { armed: false },
  };

  await audio.setActive(true);
  audio.update(state);
  assert.equal(creations, 0);

  await audio.setEnabled(true, { playConfirm: true });
  assert.equal(creations, 1);
  assert.equal(ctx.compressors.length, 1);
  assert.equal(audio.limiter, ctx.compressors[0]);
  assert.equal(ctx.oscillators.length, 6);
  assert.equal(ctx.sources.length, 1);
  assert.equal(ctx.sources[0].loop, true);
  assert.ok(Math.abs(audio.master.gain.value - 1.6) < 1e-9);

  audio.setVolume(0.5);
  assert.ok(Math.abs(audio.master.gain.value - 1.6 * 0.5) < 1e-9);

  audio.update(state);
  assert.deepEqual(audio.props.map(osc => osc.frequency.value), [200, 200]);
  assert.equal(audio.whine.frequency.value, 600);
  assert.ok(audio.motor.gain.value > 0.5, `expected boosted motor gain > 0.5, got ${audio.motor.gain.value}`);
  assert.ok(audio.wind.gain.value > 0.4, `expected boosted wind gain > 0.4, got ${audio.wind.gain.value}`);
});

test('Audio triggers ESC ARM/DISARM cues and boosted stall warning beep cadence', async () => {
  const ctx = testContext();
  const audio = new FlightAudio(() => ctx);
  await audio.setActive(true);
  await audio.setEnabled(true);
  const baseOscCount = ctx.oscillators.length;

  const state = {
    status: { crashed: false, stalled: false },
    velocity: { airspeedMs: 14 },
    surfaces: { propRpm: 0 },
    fc: { armed: false },
  };
  audio.update(state);
  assert.equal(ctx.oscillators.length, baseOscCount);

  state.fc.armed = true;
  audio.update(state);
  assert.equal(ctx.oscillators.length, baseOscCount + 2);

  state.fc.armed = false;
  audio.update(state);
  assert.equal(ctx.oscillators.length, baseOscCount + 4);

  ctx.currentTime = 0.05; // floor(0.3) = 0 -> on
  state.status.stalled = true;
  audio.update(state);
  assert.ok(audio.stallGain.gain.value >= 0.4);

  ctx.currentTime = 0.20; // floor(1.2) = 1 -> off
  audio.update(state);
  assert.equal(audio.stallGain.gain.value, 0);

  ctx.currentTime = 0.35; // floor(2.1) = 2, recovered -> off
  state.status.stalled = false;
  audio.update(state);
  assert.equal(audio.stallGain.gain.value, 0);
});

test('Audio plays one impact per crash, suspends cleanly, and guards burst.stop() errors', async () => {
  const ctx = testContext({ throwOnBurstStop: true });
  const audio = new FlightAudio(() => ctx);
  const state = {
    status: { crashed: false, stalled: false },
    velocity: { airspeedMs: 25 },
    surfaces: { propRpm: 6000 },
    fc: { armed: true },
  };

  await audio.setActive(true);
  await audio.setEnabled(true);
  audio.update(state);

  state.status.crashed = true;
  audio.update(state);
  audio.update(state);
  assert.equal(ctx.sources.length, 2);
  assert.equal(ctx.sources[1].started, true);

  await audio.setActive(false);
  assert.equal(ctx.state, 'suspended');
  assert.equal(audio.master.gain.value, 0);

  await audio.setActive(true);
  audio.update(state);
  assert.equal(ctx.sources.length, 2);

  audio.reset();
  audio.update(state);
  assert.equal(ctx.sources.length, 3);

  await audio.setEnabled(false);
  assert.equal(ctx.state, 'suspended');
});

test('18,000 RPM three-blade profile changes blade passage frequency and power scaling', async () => {
  const audio = new FlightAudio(() => testContext());
  await audio.setActive(true);
  await audio.setEnabled(true);
  const state = {surfaces: {propRpm: 9000}, propulsion: {propMaxRpm: 18000, propBlades: 3}, status: {}, velocity: {}};
  audio.update(state);
  assert.deepEqual(audio.props.map(osc => osc.frequency.value), [450, 450]);
  assert.equal(audio.propFilter.frequency.value, 550 + 3600 * 0.5);
  state.surfaces.propRpm = 18000;
  audio.update(state);
  assert.equal(audio.props[0].frequency.value, 900);
  assert.equal(audio.whineGain.gain.value, 0.24);
});

test('Audio plays touchdown thump on landing, clamps low-speed pre-stall buffet frequency >= 150 Hz, and guards non-finite telemetry', async () => {
  const ctx = testContext();
  const audio = new FlightAudio(() => ctx);
  await audio.setActive(true);
  await audio.setEnabled(true);

  // Airborne low-speed deep stall: windFilter.frequency must stay >= 150 Hz (never negative)
  ctx.currentTime = 0.25;
  audio.update({
    status: { crashed: false, stalled: true, onGround: false },
    velocity: { airspeedMs: 1.5, verticalSpeedMs: -2.0, stallProximity: 1.0 },
    surfaces: { propRpm: 0 },
    fc: { armed: true },
  });
  assert.ok(audio.windFilter.frequency.value >= 150, `Expected positive windFilter freq >= 150 Hz, got ${audio.windFilter.frequency.value}`);
  assert.ok(audio.wind.gain.value > 0, 'Pre-stall buffet should modulate wind gain');

  // Touchdown transition triggers one burst source and uses landingEvent sink rate when present
  const beforeSources = ctx.sources.length;
  audio.update({
    status: { crashed: false, stalled: false, onGround: true, landingEvent: { verticalSpeedMs: 2.1 } },
    velocity: { airspeedMs: 16, verticalSpeedMs: 0.0, stallProximity: 0 },
    surfaces: { propRpm: 1500 },
    fc: { armed: true },
  });
  assert.equal(ctx.sources.length, beforeSources + 1);
  assert.equal(ctx.sources.at(-1).started, true);

  // Non-finite telemetry values must never pass Infinity/NaN to AudioParams
  audio.update({
    status: { crashed: false, stalled: false, onGround: false },
    velocity: { airspeedMs: Infinity, verticalSpeedMs: NaN, stallProximity: Infinity },
    surfaces: { propRpm: Infinity },
    propulsion: { propMaxRpm: Infinity, propBlades: NaN },
    fc: { armed: true },
  });
  assert.ok(Number.isFinite(audio.props[0].frequency.value));
  assert.ok(Number.isFinite(audio.windFilter.frequency.value) && audio.windFilter.frequency.value >= 150);
  assert.ok(Number.isFinite(audio.wind.gain.value));
});

test('Audio camera-mode modulation, missing AudioContext guard, and clean dispose', async () => {
  const ctx = testContext();
  let closed = false;
  ctx.close = async () => { closed = true; };
  const audio = new FlightAudio(() => ctx);
  await audio.setActive(true);
  await audio.setEnabled(true);

  const st = { status: { crashed: false, stalled: false, onGround: false }, velocity: { airspeedMs: 22 }, surfaces: { propRpm: 6000 }, fc: { armed: true } };
  audio.update(st, { cameraMode: 'chase' });
  const chaseMotor = audio.motor.gain.value;
  audio.update(st, { cameraMode: 'los' });
  assert.ok(audio.motor.gain.value < chaseMotor, 'LOS camera should attenuate motor gain');

  audio.dispose();
  assert.equal(closed, true);
  assert.equal(audio.ctx, null);
  assert.equal(audio.enabled, false);

  // Missing AudioContext fails gracefully without throwing
  const noCtxAudio = new FlightAudio(() => { throw new Error('No audio device'); });
  await noCtxAudio.setEnabled(true);
  assert.equal(noCtxAudio.enabled, false);
});
