import test from 'node:test';
import assert from 'node:assert/strict';
import { VTailFlightSim } from './sim_physics.js';
import { FlightLesson, SCENARIOS } from './sim_scenarios.js';

function start(id) {
  const spec = SCENARIOS.find(s => s.id === id);
  const sim = new VTailFlightSim(spec.preset);
  const state = sim.getState();
  return { lesson: new FlightLesson(id, state), sim, state };
}

test('İrtifa ve istikamet alıştırması kesintisiz dört saniye gerektirir', () => {
  const { lesson, state } = start('level');
  const step = (alt, heading, ticks) => {
    for (let i = 0; i < ticks; i++) {
      lesson.step({ ...state, pose: { ...state.pose, up: alt, yawDeg: heading } }, 0.125);
    }
  };
  assert.equal(lesson.objects().gates.length, 3);
  step(60, 0, 8);
  lesson.step({...state, pose: {...state.pose, east: 6}}, 0.125);
  assert.equal(lesson.score, 0);
  step(60, 358, 31);
  assert.equal(lesson.summary, '');
  step(68, 0, 1);
  assert.equal(lesson.score, 0);
  step(60, 0, 24);
  step(60, 15, 1);
  assert.equal(lesson.score, 0);
  step(60, 359, 31);
  assert.equal(lesson.summary, '');
  step(60, 359, 1);
  assert.match(lesson.summary, /100\/100 puan/);
  const steady = start('level');
  for (let i = 0; i < 240; i++) steady.lesson.step(steady.state, 1/60);
  assert.match(steady.lesson.summary, /100\/100 puan/);
});

test('LOS kapıları doğru yönde çember içinden geçildiğinde sırayla ilerler', () => {
  const { state, lesson } = start('eight');
  const move = (gate, along, upOffset=0) => {
    const angle = gate.yawDeg * Math.PI / 180;
    lesson.step({ ...state, pose: { ...state.pose, north: gate.north + along * Math.cos(angle),
      east: gate.east + along * Math.sin(angle), up: gate.up + upOffset } }, 1/60);
  };
  const first = lesson.objects().gates[0];
  move(first, -3, 20);
  move(first, 3, 20);
  assert.equal(lesson.gate, 0);
  move(first, -3);
  assert.equal(lesson.gate, 0);
  for (const gate of lesson.objects().gates) {
    assert.equal(gate.active, true);
    move(gate, -3);
    move(gate, 3);
    assert.equal(gate.passed, true);
  }
  assert.equal(lesson.objects().targetPoint, null);
  assert.match(lesson.summary, /100\/100/);
});

test('Kalkış puanı yerde tamamlanmaz ve tırmanışta fizik durumuyla doğrulanır', () => {
  const { sim, lesson } = start('takeoff');
  sim.setInput({ armedSwitch:true, throttle:0, modePos:1 });
  sim.step(1/60);
  let rotated = false, lifted = false;
  for (let i=0; i<1200 && !lesson.summary; i++) {
    const s = sim.getState();
    if (s.velocity.airspeedMs >= 15.5) rotated = true;
    if (s.pose.up > 0.6) lifted = true;
    sim.setInput({throttle:1, modePos:lifted ? 2 : 1, pitch: lifted ? -0.32 : rotated ? -0.45 : 0});
    sim.step(1/60);
    lesson.step(sim.getState(), 1/60);
  }
  assert.match(lesson.summary, /Güvenli tırmanış tamamlandı/);
  assert.ok(sim.getState().pose.up >= 30);
});

test('Stall uyarısı, kurtarma modu ve pozitif hız marjı ayrı ayrı gereklidir', () => {
  const { lesson, state } = start('stall');
  const s = structuredClone(state);
  s.performance.stallMarginMs = 8;
  s.velocity.verticalSpeedMs = 1;
  s.fc.state = 2;
  lesson.step(s, 0.02);
  assert.equal(lesson.summary, '');
  s.status.stalled = true;
  lesson.step(s, 0.02);
  assert.match(lesson.coach, /STALL UYARISI/);
  s.status.stalled = false;
  s.fc.state = 1;
  lesson.step(s, 0.02);
  assert.equal(lesson.summary, '');
  s.fc.state = 2;
  lesson.step(s, 0.02);
  assert.match(lesson.summary, /kurtarması tamamlandı/);
});

test('İniş özeti darbe ve merkez sapmasını içerir, sonuç sonraki karelerde sabittir', () => {
  const { lesson, state } = start('landing');
  state.status.landingEvent = { grade:'hard', onRunway:true, verticalSpeedMs:2.5, centerlineOffsetM:4 };
  lesson.step(state,1/60);
  assert.match(lesson.summary, /SERT İNİŞ.*Vz 2.5 m\/s.*Merkez sapması 4.0 m/);
  assert.ok(lesson.score > 0 && lesson.score < 100);
  const result = lesson.summary;
  lesson.step(start('landing').state,1/60);
  assert.equal(lesson.summary,result);
});

test('Serbest uçuşta düşük hız, ters geliş ve kırım için farklı geri bildirim verilir', () => {
  const { lesson } = start('free');
  const state = new VTailFlightSim('airborne').getState();
  state.performance.stallMarginMs = 1;
  lesson.step(state, 1/60);
  assert.match(lesson.coach, /HIZ DÜŞÜK/);
  state.performance.stallMarginMs = 5;
  state.status.headingTowardPilot = true;
  lesson.step(state, 1/60);
  assert.match(lesson.coach, /TERS GELİŞ/);
  state.status.crashed = true;
  lesson.step(state, 1/60);
  assert.equal(lesson.score, 0);
  assert.match(lesson.summary, /0\/100/);
});

test('Takeoff score uses initial gear height; level gates identify exactly one active successor', () => {
  const parked = new VTailFlightSim('runway', {gearHeightM: 0.35}).getState();
  const takeoff = new FlightLesson('takeoff', parked);
  takeoff.step(parked, 0.1);
  assert.equal(takeoff.score, 0);
  takeoff.step({...parked, pose: {...parked.pose, up: 1.36}}, 0.1);
  assert.equal(takeoff.score, 3);
  const {lesson, state} = start('level');
  const gates = lesson.objects().gates;
  for (let next = 0; next <= gates.length; next++) {
    assert.equal(lesson.gate, next);
    assert.deepEqual(gates.map(g => g.active), gates.map((_, i) => i === next));
    assert.deepEqual(gates.map(g => g.passed), gates.map((_, i) => i < next));
    if (next < gates.length) lesson.step({...state, pose: {...state.pose, north: gates[next].north + 1}}, 0.1);
  }
});

test('Field landing crash grade always scores zero, including out-of-sync crash flags', () => {
  for (const id of ['dead_stick','single_engine_circuit']) {
    for (const crashed of [false,true]) {
      const {lesson, state} = start(id);
      const status = {...state.status, crashed, landingEvent: {grade: 'crash', onRunway: true}};
      lesson.step({...state, status}, 0.01);
      assert.equal(lesson.score, 0);
      assert.match(lesson.summary, /KIRIM/);
      assert.ok(lesson.summary.includes(lesson.lesson.label));
    }
  }
});
