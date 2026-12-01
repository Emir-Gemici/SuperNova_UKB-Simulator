import test from 'node:test';
import assert from 'node:assert/strict';
import { FlightAudio } from './sim_audio.js';

function testContext() {
  const param = () => ({
    value: 0, cancelScheduledValues() {},
    setValueAtTime(v) { this.value = v; },
    setTargetAtTime(v) { this.value = v; },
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
      const osc = { ...node(), frequency: param(), detune: param(), start() {} };
      oscillators.push(osc); return osc;
    },
    createBufferSource() {
      const source = { ...node(), started: false, start() { this.started = true; }, stop() {} };
      sources.push(source); return source;
    },
  };
}

test('Audio opens on request, tracks blade frequency and plays one impact per flight', async () => {
  let creations = 0;
  const ctx = testContext(), audio = new FlightAudio(() => { creations++; return ctx; });
  const state = {status: {crashed: false}, velocity: {airspeedMs: 25}, surfaces: {propRpm: 6000}};
  await audio.setActive(true);
  audio.update(state);
  assert.equal(creations, 0);
  await audio.setEnabled(true);
  audio.update(state);
  assert.deepEqual(ctx.oscillators.map(osc => osc.frequency.value), [200,200]);
  assert.equal(ctx.sources.length, 1);
  assert.equal(ctx.sources[0].loop, true);
  state.status.crashed = true;
  audio.update(state); audio.update(state);
  assert.equal(ctx.sources.length, 2);
  assert.equal(ctx.sources[1].started, true);
  await audio.setActive(false);
  assert.equal(ctx.state, 'suspended');
  await audio.setActive(true);
  audio.update(state);
  assert.equal(ctx.sources.length, 2);
  audio.reset();
  audio.update(state);
  assert.equal(ctx.sources.length, 3);
  await audio.setEnabled(false);
  assert.equal(ctx.state, 'suspended');
  assert.equal(creations, 1);
});
