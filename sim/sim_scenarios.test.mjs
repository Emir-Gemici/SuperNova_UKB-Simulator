import test from 'node:test';
import assert from 'node:assert/strict';
import { VTailFlightSim } from './sim_physics.js';
import { CIVIL_SCENARIOS, FlightLesson, SCENARIOS, STALL_RECOVERY_CRITERIA, evaluateStallWarning, getScenariosForScope } from './sim_scenarios.js';
import { computeHudTelemetryModel } from './sim_renderer.js';
import { AIRFRAME_TEMPLATES } from './sim_airframe_calc.js';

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

test('Stall uyarısı, kurtarma modu, kararlı tutuş ve pozitif hız marjı ayrı ayrı gereklidir', () => {
  const { lesson, state } = start('stall');
  const s = structuredClone(state);
  s.performance.stallMarginMs = 8;
  s.velocity.verticalSpeedMs = 1;
  s.pose.rollDeg = 4;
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
  // Single tick must NOT complete recovery
  lesson.step(s, 0.02);
  assert.equal(lesson.summary, '');
  // Sustained 1.5 s wings-level airborne positive climb passes training rubric
  for (let i = 0; i < 80 && !lesson.summary; i++) lesson.step(s, 0.02);
  assert.equal(lesson.passed, true);
  assert.equal(lesson.outcome, 'passed');
  assert.ok(lesson.score >= STALL_RECOVERY_CRITERIA.minTrainingPassScore);
  assert.match(lesson.summary, /Stall kurtarması başarılı/);
});

test('S3: Stall grading rejects steep bank, zero climb, ground contact, crash, and separates high-loss recovery from training pass', () => {
  const makePostStall = () => {
    const { lesson, state } = start('stall');
    const s = structuredClone(state);
    s.status.stalled = true;
    lesson.step(s, 1 / 60);
    s.status.stalled = false;
    s.fc.state = 2;
    s.performance.stallMarginMs = 8;
    s.velocity.verticalSpeedMs = 1.2;
    s.pose.rollDeg = 3;
    return { lesson, s };
  };

  // 1) Steep 82 deg bank must NOT pass even over 2 seconds
  const steep = makePostStall();
  steep.s.pose.rollDeg = 82;
  for (let i = 0; i < 120; i++) steep.lesson.step(steep.s, 1 / 60);
  assert.equal(steep.lesson.summary, '');
  assert.equal(steep.lesson.passed, false);

  // 2) Zero vertical speed (vz = 0) must NOT pass
  const flat = makePostStall();
  flat.s.velocity.verticalSpeedMs = 0;
  for (let i = 0; i < 120; i++) flat.lesson.step(flat.s, 1 / 60);
  assert.equal(flat.lesson.summary, '');
  assert.equal(flat.lesson.passed, false);

  // 3) Ground contact during stall drill fails immediately with 0/100
  const ground = makePostStall();
  ground.s.status.onGround = true;
  ground.s.pose.up = 0.2;
  ground.s.velocity.verticalSpeedMs = 0;
  ground.lesson.step(ground.s, 1 / 60);
  assert.equal(ground.lesson.score, 0);
  assert.equal(ground.lesson.passed, false);
  assert.equal(ground.lesson.outcome, 'failed');
  assert.match(ground.lesson.summary, /Yer teması/);

  // 4) Crash during stall drill fails immediately with 0/100
  const crash = makePostStall();
  crash.s.status.crashed = true;
  crash.lesson.step(crash.s, 1 / 60);
  assert.equal(crash.lesson.score, 0);
  assert.equal(crash.lesson.passed, false);
  assert.equal(crash.lesson.outcome, 'failed');
  assert.match(crash.lesson.summary, /KIRIM/);

  // 5) High altitude loss (120 m -> 18.23 m) separates physical recovery from training pass
  const deepLoss = makePostStall();
  deepLoss.s.pose.up = 18.23;
  deepLoss.lesson.step(deepLoss.s, 1 / 60);
  deepLoss.s.pose.up = 20.0;
  deepLoss.s.velocity.verticalSpeedMs = 1.24;
  for (let i = 0; i < 100 && !deepLoss.lesson.summary; i++) deepLoss.lesson.step(deepLoss.s, 1 / 60);
  assert.equal(deepLoss.lesson.outcome, 'recovered_below_rubric');
  assert.equal(deepLoss.lesson.passed, false);
  assert.ok(deepLoss.lesson.score < 80);
  assert.match(deepLoss.lesson.summary, /Eğitim hedefi sağlanamadı/);
  assert.doesNotMatch(deepLoss.lesson.summary, /başarılı/);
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

test('Civil scope exposes 12 civil pilotage lessons and excludes legacy combat scenario', () => {
  assert.equal(SCENARIOS.length, 13);
  assert.equal(CIVIL_SCENARIOS.length, 12);
  assert.equal(CIVIL_SCENARIOS.some(s => s.id === 'combat'), false);
  assert.ok(CIVIL_SCENARIOS.every(s => s.scope === 'civil'));
  assert.equal(getScenariosForScope('civil'), CIVIL_SCENARIOS);
  assert.equal(getScenariosForScope('all'), SCENARIOS);
  assert.equal(SCENARIOS.find(s => s.id === 'combat')?.scope, 'legacy_competition');
});

test('S1+S2: Unified stall warning respects negative AoA, hysteresis, dead_stick unpowered, and T-tail deep stall in both coach and HUD', () => {
  const snParams = {
    ...AIRFRAME_TEMPLATES.supernova.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
    realismMode: 'pilot',
    failuresEnabled: false,
  };

  // 1) Negative stall (push nose down, pitch=+1.0, throttle=0, PASS_THROUGH)
  const negSim = new VTailFlightSim('stall_drill', snParams);
  const negLesson = new FlightLesson('stall', negSim.getState());
  let negEntry = null;
  let negHysteresis = null;
  let negExited = false;
  for (let i = 0; i < 120; i++) {
    const push = negEntry ? 0 : 1.0;
    negSim.setInput({ armedSwitch: true, modePos: 0, throttle: 0, pitch: push, roll: 0, yaw: 0 });
    negSim.step(1 / 60);
    const s = negSim.getState();
    negLesson.step(s, 1 / 60);
    const hud = computeHudTelemetryModel(s, { mode: 'chase', fovDeg: 60, distanceM: 12 }, null, { scenarioId: 'stall', showStallOverlay: true });
    if (s.status.stalled && !negEntry) {
      negEntry = { aoaDeg: s.velocity.aoaDeg, stallDir: s.status.stallDir, coach: negLesson.coach, hudText: hud.stallWarningText, kind: hud.stallWarningKind };
    } else if (negEntry && s.status.stalled && Math.abs(s.velocity.aoaDeg) < s.status.stallAlphaDeg && !negHysteresis) {
      negHysteresis = { aoaDeg: s.velocity.aoaDeg, stallDir: s.status.stallDir, coach: negLesson.coach, hudText: hud.stallWarningText };
    } else if (negEntry && !s.status.stalled) {
      negExited = true;
      assert.equal(s.status.stallDir, 0);
      assert.equal(hud.stallWarningText, '');
      break;
    }
  }
  assert.ok(negEntry, 'Expected negative stall entry');
  assert.ok(negEntry.aoaDeg < -15, `Expected negative AoA < -15 deg, got ${negEntry.aoaDeg}`);
  assert.equal(negEntry.stallDir, -1);
  assert.equal(negEntry.coach, negEntry.hudText);
  assert.match(negEntry.coach, /NEGATİF STALL/);
  assert.match(negEntry.coach, /İTİŞİ BIRAK|BURNU TOPLA/);
  assert.doesNotMatch(negEntry.coach, /BURNU İNDİR/);
  if (negHysteresis) {
    assert.equal(negHysteresis.stallDir, -1);
    assert.equal(negHysteresis.coach, negHysteresis.hudText);
    assert.doesNotMatch(negHysteresis.coach, /BURNU İNDİR/);
  }
  assert.ok(negExited, 'Expected neutral stick to exit negative stall cleanly');

  // 2) Positive stall (pull nose up, pitch=-0.8, throttle=0, PASS_THROUGH)
  const posSim = new VTailFlightSim('stall_drill', snParams);
  const posLesson = new FlightLesson('stall', posSim.getState());
  let posEntry = null;
  for (let i = 0; i < 120; i++) {
    posSim.setInput({ armedSwitch: true, modePos: 0, throttle: 0, pitch: -0.8, roll: 0, yaw: 0 });
    posSim.step(1 / 60);
    const s = posSim.getState();
    posLesson.step(s, 1 / 60);
    if (s.status.stalled) {
      const hud = computeHudTelemetryModel(s, { mode: 'chase', fovDeg: 60, distanceM: 12 }, null, { scenarioId: 'stall', showStallOverlay: true });
      posEntry = { aoaDeg: s.velocity.aoaDeg, stallDir: s.status.stallDir, coach: posLesson.coach, hudText: hud.stallWarningText };
      break;
    }
  }
  assert.ok(posEntry);
  assert.ok(posEntry.aoaDeg > 15);
  assert.equal(posEntry.stallDir, 1);
  assert.equal(posEntry.coach, posEntry.hudText);
  assert.match(posEntry.coach, /STALL UYARISI — BURNU İNDİR \+ GAZ VER!/);

  // 3) S2: Unpowered dead_stick stall -> HUD and coach MUST match and NEVER say GAZ VER
  const dsSim = new VTailFlightSim('approach', snParams);
  const dsLesson = new FlightLesson('dead_stick', dsSim.getState());
  let dsEntry = null;
  for (let i = 0; i < 240; i++) {
    dsSim.setInput({ armedSwitch: true, modePos: 0, throttle: 0, pitch: -0.9, roll: 0, yaw: 0, motorFactors: [0, 0] });
    dsSim.step(1 / 60);
    const s = dsSim.getState();
    dsLesson.step(s, 1 / 60);
    if (s.status.stalled) {
      const hud = computeHudTelemetryModel(s, { mode: 'chase', fovDeg: 60, distanceM: 12 }, null, { scenarioId: 'dead_stick', showStallOverlay: true });
      dsEntry = { coach: dsLesson.coach, hudText: hud.stallWarningText, thrustAvailable: s.propulsion.thrustAvailable };
      break;
    }
  }
  assert.ok(dsEntry, 'Expected dead_stick stall entry');
  assert.equal(dsEntry.thrustAvailable, false);
  assert.equal(dsEntry.coach, dsEntry.hudText);
  assert.match(dsEntry.coach, /MOTORSUZ/);
  assert.match(dsEntry.coach, /SÜZÜLÜŞ/);
  assert.doesNotMatch(dsEntry.coach, /GAZ VER/);

  // 4) Negative unpowered + T-tail deep stall powered/unpowered + failsafe
  const negUnpow = evaluateStallWarning({
    status: { stalled: true, stallDir: -1, onGround: false, crashed: false },
    velocity: { aoaDeg: -19 },
    propulsion: { thrustAvailable: false },
  });
  assert.equal(negUnpow.kind, 'negative_unpowered');
  assert.doesNotMatch(negUnpow.hudText, /BURNU İNDİR|GAZ VER/);

  const deepPow = evaluateStallWarning({
    status: { stalled: true, stallDir: 1, onGround: false, crashed: false },
    velocity: { aoaDeg: 24 },
    aero: { deepStallFactor: 0.6 },
    propulsion: { thrustAvailable: true },
  });
  assert.equal(deepPow.kind, 'deep_stall');
  assert.match(deepPow.hudText, /DERİN STALL \(T-KUYRUK\)/);

  const deepUnpow = evaluateStallWarning({
    status: { stalled: true, stallDir: 1, onGround: false, crashed: false },
    velocity: { aoaDeg: 24 },
    aero: { deepStallFactor: 0.6 },
    fc: { failsafe: true, state: 10 },
  });
  assert.equal(deepUnpow.kind, 'deep_stall_unpowered');
  assert.doesNotMatch(deepUnpow.hudText, /GAZ VER/);
});

test('R3: DISARMED and WAITING_TO_DISARM airborne stall warnings never say GAZ VER while armed idle keeps GAZ VER', () => {
  const snParams = {
    ...AIRFRAME_TEMPLATES.supernova.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
    realismMode: 'pilot',
    failuresEnabled: false,
  };

  // 1) All 4 lockout combinations: {DISARMED, WAITING_TO_DISARM} x {positive, negative}
  const cases = [
    { name: 'disarmed_pos', lock: 'disarmed', pitch: -0.8, expectedFc: 'DISARMED', expectNeg: false, expectCue: /DISARMED/ },
    { name: 'disarmed_neg', lock: 'disarmed', pitch: 1.0, expectedFc: 'DISARMED', expectNeg: true, expectCue: /DISARMED/ },
    { name: 'interlock_pos', lock: 'arm-interlock', pitch: -0.8, expectedFc: 'WAITING_TO_DISARM', expectNeg: false, expectCue: /GAZ KİLİDİ/ },
    { name: 'interlock_neg', lock: 'arm-interlock', pitch: 1.0, expectedFc: 'WAITING_TO_DISARM', expectNeg: true, expectCue: /GAZ KİLİDİ/ },
  ];

  for (const c of cases) {
    const sim = new VTailFlightSim('stall_drill', snParams);
    sim.setWind({ preset: 'calm', speedMs: 0, dirDeg: 180, gustEnabled: false, shear: false, thermal: false });
    sim.reset('stall_drill', { atmosphereSeed: 0x13579BDF, imuSeed: 0x2468ACE0 });
    const lesson = new FlightLesson('stall', sim.getState());
    let hit = null;
    for (let i = 1; i <= 240; i++) {
      const arm = c.lock === 'disarmed' ? false : i > 35;
      const throttle = i <= 15 ? 0 : 1.0;
      const pitch = i <= 15 ? 0 : c.pitch;
      sim.setInput({ armedSwitch: arm, modePos: 0, throttle, pitch, roll: 0, yaw: 0 });
      sim.step(1 / 60);
      const s = sim.getState();
      lesson.step(s, 1 / 60);
      if (s.status.stalled && s.fc.stateName === c.expectedFc) {
        const hud = computeHudTelemetryModel(s, { mode: 'chase', fovDeg: 60, distanceM: 12 }, null, { scenarioId: 'stall', showStallOverlay: true });
        hit = {
          fc: s.fc.stateName,
          aoaDeg: s.velocity.aoaDeg,
          thrustAvailable: s.propulsion.thrustAvailable,
          coach: lesson.coach,
          hudText: hud.stallWarningText,
        };
        break;
      }
    }
    assert.ok(hit, `${c.name}: expected airborne stall in ${c.expectedFc}`);
    assert.equal(hit.fc, c.expectedFc);
    assert.equal(hit.thrustAvailable, false, `${c.name}: propulsion.thrustAvailable must be false`);
    assert.equal(hit.coach, hit.hudText, `${c.name}: coach and HUD must match`);
    assert.match(hit.coach, /STALL UYARISI/, `${c.name}: must include STALL UYARISI`);
    assert.match(hit.coach, c.expectCue, `${c.name}: must include actionable lock cue`);
    assert.doesNotMatch(hit.coach, /GAZ VER/, `${c.name}: must NEVER say GAZ VER when throttle is locked`);
    if (c.expectNeg) {
      assert.ok(hit.aoaDeg < 0);
      assert.match(hit.coach, /NEGATİF/);
      assert.doesNotMatch(hit.coach, /BURNU İNDİR/);
    } else {
      assert.ok(hit.aoaDeg > 0);
      assert.doesNotMatch(hit.coach, /NEGATİF/);
      assert.match(hit.coach, /BURNU İNDİR/);
    }
  }

  // 2) Matched throttle A/B: DISARMED & WAITING_TO_DISARM -> 0 N delta; armed control -> > 45 N delta; armed idle keeps GAZ VER
  function flyAB(mode, throttle) {
    const sim = new VTailFlightSim('stall_drill', snParams);
    sim.setWind({ preset: 'calm', speedMs: 0, dirDeg: 180, gustEnabled: false, shear: false, thermal: false });
    sim.reset('stall_drill', { atmosphereSeed: 0x13579BDF, imuSeed: 0x2468ACE0 });
    const rows = [];
    for (let i = 1; i <= 180; i++) {
      const arm = mode === 'disarmed' ? false : mode === 'armed' ? true : i > 35;
      const cmd = i <= 15 ? 0 : (mode === 'arm-interlock' && i <= 70 ? 1 : throttle);
      sim.setInput({ armedSwitch: arm, pitch: i > 15 ? 1 : 0, throttle: cmd, modePos: 0, roll: 0, yaw: 0 });
      sim.step(1 / 60);
      const s = sim.getState();
      rows.push({
        cmd,
        fc: s.fc.stateName,
        available: s.propulsion.thrustAvailable,
        force: s.surfaces.motor1ThrustN + s.surfaces.motor2ThrustN,
        stalled: s.status.stalled,
      });
    }
    return rows;
  }

  for (const mode of ['armed', 'disarmed', 'arm-interlock']) {
    const high = flyAB(mode, 1);
    const low = flyAB(mode, mode === 'arm-interlock' ? 0.65 : 0);
    const pairs = high.map((h, i) => [h, low[i]]).filter(([a, b]) => a.cmd !== b.cmd && a.fc === b.fc);
    const maxDiff = Math.max(...pairs.map(([a, b]) => Math.abs(a.force - b.force)));
    if (mode === 'armed') {
      assert.ok(maxDiff > 45, `armed control must respond strongly to throttle, got ${maxDiff} N`);
      assert.ok(low.some(r => r.stalled && r.cmd === 0 && r.available === true), 'armed idle (throttle=0) must keep thrustAvailable=true');
    } else {
      assert.equal(maxDiff, 0, `${mode} must have 0 N throttle delta, got ${maxDiff} N`);
      assert.ok(pairs.every(([a, b]) => a.available === false && b.available === false), `${mode} must report thrustAvailable=false`);
    }
  }
});

test('RTE Külliyesi pad anchoring: short_field_rto, landing, hand_launch_drill, and takeoff work from angled elevated takeoffPad', () => {
  const pad = { x: 107.288, y: 6.313, z: 190.31, headingDeg: 135 };
  const makeRteCtx = (groundY = pad.y) => ({
    mapId: 'rte_kulliyesi',
    ignoreDefaultBuildings: true,
    takeoffPad: { ...pad, y: groundY },
    getTerrainHeight: () => groundY,
    checkBuildingCollision: (x, y, z, padM) => {
      // Building w684465696 sitting on flat-map short_field_rto default (north=40 -> z=-40, x=0)
      if (x + padM >= -15 && x - padM <= 15 && z + padM >= -55 && z - padM <= -25 && y >= 0 && y <= 40) {
        return { id: 'w684465696', name: 'Rektörlük' };
      }
      return null;
    },
  });

  // 1) short_field_rto spawns on RTE takeoffPad (clear of w684465696 at north=40), does not fail, and scores 100 on RTO abort
  const rtoSpec = SCENARIOS.find(s => s.id === 'short_field_rto');
  const rtoSim = new VTailFlightSim('runway');
  rtoSim.setTerrainContext(makeRteCtx());
  rtoSim.reset(rtoSpec.preset);
  const rto0 = rtoSim.getState();
  assert.equal(rto0.status.crashed, false);
  assert.equal(rto0.status.onRunway, true);
  assert.ok(Math.abs(rto0.pose.east - pad.x) < 1e-4);
  assert.ok(Math.abs(rto0.pose.north - (-pad.z)) < 1e-4);
  const rtoLesson = new FlightLesson('short_field_rto', rto0);
  let braking = false;
  for (let i = 0; i < 600 && !rtoLesson.summary; i++) {
    const s = rtoSim.getState();
    braking ||= s.velocity.groundspeedMs >= 7.5;
    rtoSim.setInput({ armedSwitch: true, modePos: 2, throttle: i < 15 || braking ? 0 : 1, brake: Number(braking) });
    rtoSim.step(1 / 60);
    rtoLesson.step(rtoSim.getState(), 1 / 60);
  }
  assert.equal(rtoSim.getState().status.crashed, false);
  assert.equal(rtoLesson.score, 100, `RTE short_field_rto RTO failed: ${rtoLesson.summary || rtoLesson.coach}`);

  // 2) Dead-center RTE pad landing scores >= 80/100 with ~0 m centerline offset (not 107.3 m -> 0/100)
  const landSim = new VTailFlightSim('runway');
  landSim.setTerrainContext(makeRteCtx());
  landSim.reset({ north: -pad.z, east: pad.x, up: pad.y + 0.55, airspeedMs: 16, yawDeg: pad.headingDeg, pitchDeg: 2, armed: true, modePos: 2 });
  const landLesson = new FlightLesson('landing', landSim.getState());
  landSim.setInput({ armedSwitch: true, modePos: 2, throttle: 0, pitch: -0.05 });
  for (let i = 0; i < 180 && !landLesson.summary; i++) {
    landSim.step(1 / 60);
    landLesson.step(landSim.getState(), 1 / 60);
  }
  assert.ok(landLesson.score >= 80, `Expected RTE pad landing >= 80, got ${landLesson.score} (${landLesson.summary})`);
  assert.match(landLesson.summary, /YUMUŞAK İNİŞ.*Merkez sapması 0\.[0-5] m/);

  // 3) hand_launch_drill anchored to RTE pad heading (135 deg) & groundUp (6.313 m)
  const hlSim = new VTailFlightSim('runway');
  hlSim.setTerrainContext(makeRteCtx());
  hlSim.reset('hand_launch_drill');
  const hl0 = hlSim.getState();
  const hlLesson = new FlightLesson('hand_launch_drill', hl0);
  const hdgRad = (pad.headingDeg * Math.PI) / 180;
  const climbState = {
    ...hl0,
    pose: {
      ...hl0.pose,
      north: -pad.z + 40 * Math.cos(hdgRad),
      east: pad.x + 40 * Math.sin(hdgRad),
      up: pad.y + 22,
      agl: 22,
      rollDeg: 0,
      yawDeg: pad.headingDeg,
    },
    velocity: { ...hl0.velocity, groundTrackDeg: pad.headingDeg, verticalSpeedMs: 1.5 },
    performance: { ...hl0.performance, stallMarginMs: 6.0 },
    status: { ...hl0.status, onGround: false, stalled: false, landingEvent: null },
  };
  for (let i = 0; i < 3; i++) hlLesson.step(climbState, 1.0);
  assert.equal(hlLesson.score, 100, `RTE hand_launch_drill failed: ${hlLesson.summary || hlLesson.coach}`);

  // 4) takeoff on elevated +40 m RTE pad does not instant-complete at spawn and scores 100/100 along 135 deg heading
  const toSim = new VTailFlightSim('runway');
  toSim.setTerrainContext(makeRteCtx(40.0));
  toSim.reset('runway');
  const to0 = toSim.getState();
  const toLesson = new FlightLesson('takeoff', to0);
  // 5 m above +40 m pad (MSL 45 m) must NOT finish takeoff (needs >= 30 m above pad!)
  toLesson.step({
    ...to0,
    pose: { ...to0.pose, up: 45, agl: 5, rollDeg: 0 },
    velocity: { ...to0.velocity, verticalSpeedMs: 2.0 },
    performance: { ...to0.performance, stallMarginMs: 6.0 },
    status: { ...to0.status, onGround: false },
  }, 0.1);
  assert.equal(toLesson.summary, '', 'takeoff on +40 m hill must not complete at 5 m AGL');
  // Climbing 32 m above +40 m pad along 135 deg heading -> 100/100 (zero lateral east penalty)
  toLesson.step({
    ...to0,
    pose: {
      ...to0.pose,
      north: -pad.z + 80 * Math.cos(hdgRad),
      east: pad.x + 80 * Math.sin(hdgRad),
      up: 72,
      agl: 32,
      rollDeg: 0,
    },
    velocity: { ...to0.velocity, verticalSpeedMs: 2.5 },
    performance: { ...to0.performance, stallMarginMs: 6.0 },
    status: { ...to0.status, onGround: false },
  }, 0.1);
  assert.equal(toLesson.score, 100, `Expected 100/100 on RTE takeoff along pad heading, got ${toLesson.score} (${toLesson.summary})`);
});
