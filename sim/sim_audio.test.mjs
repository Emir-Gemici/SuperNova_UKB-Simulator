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
  const sources = [], oscillators = [];
  return {
    sampleRate: 8000, currentTime: 0, state: 'suspended', destination: node(), sources, oscillators,
    async resume() { this.state = 'running'; }, async suspend() { this.state = 'suspended'; },
    createGain: () => ({ ...node(), gain: param() }),
    createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param() }),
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

test('Audio opens lazily with confirmation chime, tracks motor/whine/wind and setVolume cleanly', async () => {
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
  // 2 twin props + 1 whine + 1 stallOsc + 2 confirmation chirp notes = 6
  assert.equal(ctx.oscillators.length, 6);
  assert.equal(ctx.sources.length, 1);
  assert.equal(ctx.sources[0].loop, true);

  audio.setVolume(0.5);
  assert.ok(Math.abs(audio.master.gain.value - 0.85 * 0.5) < 1e-9);

  audio.update(state);
  assert.deepEqual(audio.props.map(osc => osc.frequency.value), [200, 200]);
  assert.equal(audio.whine.frequency.value, 600);
  assert.ok(audio.motor.gain.value > 0.15, `expected audible motor gain, got ${audio.motor.gain.value}`);
  assert.ok(audio.wind.gain.value > 0.10, `expected audible wind gain, got ${audio.wind.gain.value}`);
});

test('Audio triggers ESC ARM/DISARM cues and stall warning beep cadence', async () => {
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
  // First sample initializes lastArmed without firing an arm cue
  audio.update(state);
  assert.equal(ctx.oscillators.length, baseOscCount);

  // ARM transition triggers 2-tone ascending cue
  state.fc.armed = true;
  audio.update(state);
  assert.equal(ctx.oscillators.length, baseOscCount + 2);

  // DISARM transition triggers 2-tone descending cue
  state.fc.armed = false;
  audio.update(state);
  assert.equal(ctx.oscillators.length, baseOscCount + 4);

  // Stall pulse toggles with floor(t * 6) % 2 === 0 and turns off when recovered
  ctx.currentTime = 0.05; // floor(0.3) = 0 (even -> on)
  state.status.stalled = true;
  audio.update(state);
  assert.ok(audio.stallGain.gain.value > 0.1);

  ctx.currentTime = 0.20; // floor(1.2) = 1 (odd -> off)
  audio.update(state);
  assert.equal(audio.stallGain.gain.value, 0);

  ctx.currentTime = 0.35; // floor(2.1) = 2 (even), but stalled=false -> off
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

  // Should not throw even when Mock/WebAudio throws InvalidStateError on burst.stop()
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
