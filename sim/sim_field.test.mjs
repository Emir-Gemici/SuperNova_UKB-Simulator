import test from 'node:test';
import assert from 'node:assert/strict';
import { VTailFlightSim } from './sim_physics.js';
import { FlightRecorder, blackboxCsv } from './sim_blackbox.js';
import { computeCameraPose, hangarAvailable } from './sim_renderer.js';
import { FlightLesson, SCENARIOS } from './sim_scenarios.js';
import { mountDebrief } from './sim_debrief.js';

test('Recorder wraps in time order, uses pressure for CAS, preserves contact and isolates exports', () => {
  const sim = new VTailFlightSim('airborne', {fieldElevationM: 2800});
  const s = sim.getState(), p = sim.getAircraftParams(), box = new FlightRecorder(3);
  for (const t of [0, 0.01, 0.1, 0.2, 0.3]) {
    s.status.flightTimeS = t;
    box.record(s, p);
  }
  assert.deepEqual(box.snapshot().map(row => row.timeS), [0.1, 0.2, 0.3]);
  s.status.flightTimeS = 0.301;
  s.status.landingEvent = {timestampS: 0.301, grade: 'soft', verticalSpeedMs: 0.6};
  box.record(s, p);
  const row = box.event.samples.at(-1);
  assert.ok(row.casMs < row.tasMs * 0.9 && row.casMs > row.tasMs * 0.7);
  assert.equal(row.contactSinkMs, 0.6);
  for (const key of ['altitudeM','aoaDeg','rollDeg','pitchDeg','nZ','currentA','voltageV','flapPos','rightAileron','uElev','throttle']) {
    assert.ok(Number.isFinite(row[key]), key);
  }
  const csv = blackboxCsv(box.event.samples).split('\r\n');
  assert.equal(csv.length, 4);
  assert.equal(csv[3].split(',')[csv[0].split(',').indexOf('contactSinkMs')], '0.6');
  box.snapshot()[2].aoaDeg = 400;
  assert.notEqual(box.event.samples.at(-1).aoaDeg, 400);
});

test('Physics retains a debrief on real impact and starts a new log on reset', () => {
  const sim = new VTailFlightSim({north: 0, east: 0, up: 8, airspeedMs: 22, pitchDeg: -40});
  for (let i = 0; i < 200 && !sim.getState().status.crashed; i++) sim.step(0.025);
  const report = sim.getDebrief();
  assert.equal(report.kind, 'crash');
  assert.ok(report.samples.length >= 3);
  assert.ok(report.samples.at(-1).contactSinkMs > 4);
  report.samples[0].timeS = -1;
  assert.equal(sim.getDebrief().samples[0].timeS, 0);
  sim.reset('runway');
  assert.equal(sim.getDebriefTime(), null);
  assert.equal(sim.getBlackbox().length, 1);
});

test('Touchdown snapshot survives rollout, plots all three traces and downloads both formats', async t => {
  const sim = new VTailFlightSim({north: -50, east: 0, up: 1.2, airspeedMs: 17, pitchDeg: 3, armed: true, modePos: 2});
  sim.setInput({throttle: 0, pitch: -0.08});
  for (let i = 0; i < 240 && sim.getDebriefTime() === null; i++) sim.step(1 / 60);
  const report = sim.getDebrief();
  assert.equal(report.reason, 'soft');
  for (let i = 0; i < 30; i++) sim.step(1 / 60);
  assert.deepEqual(sim.getDebrief(), report);

  const strokes = [], links = [], blobs = [];
  const ctx = {setTransform() {}, fillText() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() { strokes.push(this.strokeStyle); }, measureText() { return {width: 40}; }};
  const canvas = {getContext: () => ctx, getBoundingClientRect: () => ({width: 600})};
  const output = {}, buttons = ['json','csv'].map(format => ({dataset: {format}}));
  const panel = {querySelector: tag => tag === 'canvas' ? canvas : output, querySelectorAll: () => buttons};
  const oldGlobals = new Map();
  for (const [key, value] of Object.entries({
    window: {devicePixelRatio: 2}, ResizeObserver: class { observe() {} },
    document: {createElement: () => ({click() { links.push(this.download); }})},
  })) {
    oldGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {value, configurable: true});
  }
  t.after(() => {
    for (const [key, descriptor] of oldGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  t.mock.method(URL, 'createObjectURL', blob => { blobs.push(blob); return 'blob:flight'; });
  t.mock.method(globalThis, 'setTimeout', callback => callback());
  const display = mountDebrief(panel);
  display(report);
  assert.deepEqual(strokes, ['#79dfc1', '#8fbafa', '#ffbf73']);
  assert.match(output.textContent, /Yumuşak iniş/);
  buttons.forEach(button => button.onclick());
  assert.match(links[0], /\.json$/);
  assert.match(links[1], /\.csv$/);
  assert.deepEqual(JSON.parse(await blobs[0].text()), report);
  assert.equal(await blobs[1].text(), blackboxCsv(report.samples));
  display({...report, kind: 'crash', reason: 'Kanat ucu zemine çarptı', samples: Array(160000).fill(report.samples[0])});
  assert.match(output.textContent, /Kırım · Kanat ucu zemine çarptı/);
  display({...report, samples: []});
  assert.equal(panel.hidden, true);
  buttons[0].onclick();
  assert.equal(links.length, 2);
  display(null);
  assert.equal(panel.hidden, true);
});

test('Optional shear and thermal vary with height and position, custom wind clamps, presets restore', () => {
  const wind = (up, east, opts) => {
    const sim = new VTailFlightSim({north: 0, east, up, airspeedMs: 25});
    sim.setWind(opts);
    const first = sim.getState().velocity.windVector;
    sim.step(0.001);
    assert.ok(Math.abs(sim.getState().velocity.windVector[2] - first[2]) < 0.02);
    return first;
  };
  const opts = {speedMs: 30, dirDeg: 90, shear: true, thermal: true};
  const low = wind(2, 45, opts), high = wind(40, 45, opts);
  assert.ok(low[1] < high[1] / 2 && Math.abs(high[1] - 18) < 1e-6);
  assert.ok(high[2] > 2.99 && low[2] < 0.2 && wind(40, 300, opts)[2] < 0.01);
  const sim = new VTailFlightSim('airborne');
  sim.setWind({speedMs: 2, dirDeg: 720});
  assert.ok(Math.abs(sim.getState().velocity.windDirDeg - 359) < 1e-6);
  sim.setWind('calm');
  assert.equal(sim.getState().velocity.windSpeedMs, 0);
});

test('Hangar respects runway and arming, shows differential travel and three flap stages', () => {
  const sim = new VTailFlightSim('runway', {aileronDiffPct: 40, hasFlaps: true});
  const parked = sim.getState();
  assert.ok(hangarAvailable(parked));
  const near = computeCameraPose('hangar', parked);
  const reverse = computeCameraPose('hangar', parked, null, 0, null, 1.4, -160);
  assert.ok(Math.hypot(near.eye[0] - reverse.eye[0], near.eye[2] - reverse.eye[2]) > 2.7);
  assert.ok(near.distanceM < computeCameraPose('chase', parked).distanceM);
  assert.ok(computeCameraPose('hangar', parked, null, 0, null, 3).distanceM > 2 * near.distanceM);
  for (const flapPos of [0, 0.5, 1]) {
    sim.setInput({roll: 1, flapPos, armedSwitch: false});
    sim.step(0.01);
    const { surfaces } = sim.getState();
    assert.equal(surfaces.flapPos, flapPos);
    assert.equal(surfaces.leftAileron, -0.6);
    assert.equal(surfaces.rightAileron, 1);
    assert.equal(surfaces.throttle, 0);
  }
  sim.reset('airborne');
  assert.equal(computeCameraPose('hangar', sim.getState()).mode, 'chase');
  assert.equal(hangarAvailable({...parked, status: {...parked.status, onRunway: false}}), false);
});

test('Four field lessons follow the original seven and require the actual training outcome', () => {
  assert.deepEqual(SCENARIOS.slice(7).map(x => x.id), ['dead_stick','hand_launch_drill','deep_stall_recovery','single_engine_circuit']);
  const t = new VTailFlightSim('deep_stall', {tailType: 't_tail'}).getState();
  assert.ok(t.aero.deepStallFactor > 0.8);
  const deep = new FlightLesson('deep_stall_recovery', t);
  const level = new VTailFlightSim('airborne', {tailType: 't_tail'}).getState();
  for (let i = 0; i < 5; i++) deep.step(level, 1);
  assert.equal(deep.summary, '');
  deep.step(t, 0.1);
  for (let i = 0; i < 4; i++) deep.step(level, 1);
  assert.equal(deep.score, 100);

  const launch = new FlightLesson('hand_launch_drill', new VTailFlightSim('hand_launch_drill').getState());
  launch.step(level, 1);
  assert.equal(launch.summary, '');
  launch.step({...level, status: {...level.status, stalled: true}}, 1);
  assert.ok(launch.summary && launch.score === 0);
  const clean = new FlightLesson('hand_launch_drill', level);
  for (let i = 0; i < 3; i++) clean.step(level, 1);
  assert.equal(clean.score, 100);

  const landed = onRunway => ({...level, status: {...level.status, onGround: true,
    landingEvent: {grade: 'soft', onRunway, verticalSpeedMs: 0.5}}});
  level.propulsion.motorFactors = [0, 0];
  for (const paved of [true, false]) {
    const glide = new FlightLesson('dead_stick', level, level.velocity.airspeedMs);
    glide.step(level, 1);
    glide.step(landed(paved), 0.05);
    assert.equal(glide.score, paved ? 100 : 0);
  }
  level.propulsion.motorFactors = [0, 1];
  const circuit = new FlightLesson('single_engine_circuit', level);
  for (const g of circuit.objects().gates) {
    const a = g.yawDeg * Math.PI / 180;
    for (const d of [-2, 2]) circuit.step({...level, pose: {...level.pose,
      up: g.up, north: g.north + d * Math.cos(a), east: g.east + d * Math.sin(a)}}, 0.1);
  }
  assert.equal(circuit.summary, '');
  circuit.step(landed(true), 0.1);
  assert.equal(circuit.score, 100);
  const shortcut = new FlightLesson('single_engine_circuit', level);
  shortcut.step(landed(true), 0.1);
  assert.equal(shortcut.score, 0);
});

test('T-tail recovery and hand launch can be completed in the running physics engine', () => {
  for (const [id, preset] of [['deep_stall_recovery','deep_stall'], ['hand_launch_drill','hand_launch_drill']]) {
    const sim = new VTailFlightSim(preset, {tailType: 't_tail'});
    const lesson = new FlightLesson(id, sim.getState());
    for (let i = 0; i < 60 * 20 && !lesson.summary; i++) {
      const aoa = sim.getState().velocity.aoaDeg;
      const pitch = id === 'hand_launch_drill' ? -0.25 : (aoa > 16 ? 0.25 : -0.16);
      sim.setInput({armedSwitch: true, modePos: 2, throttle: 0.85, pitch});
      sim.step(1 / 60);
      lesson.step(sim.getState(), 1 / 60);
    }
    assert.equal(sim.getState().status.crashed, false);
    assert.equal(lesson.score, 100, id);
  }
});

test('CAS drops at constant TAS as the aircraft climbs above the field', () => {
  const sim = new VTailFlightSim('airborne', {fieldElevationM: 600, airTempC: 20});
  const s = sim.getState(), box = new FlightRecorder();
  for (const [i, up] of [0,1000].entries()) {
    box.record({...s, pose: {...s.pose, up}, status: {...s.status, flightTimeS: i}}, sim.getAircraftParams());
  }
  const [low, high] = box.snapshot();
  assert.equal(high.tasMs, low.tasMs);
  assert.ok(high.casMs < low.casMs * 0.965 && high.casMs > low.casMs * 0.94);
});
