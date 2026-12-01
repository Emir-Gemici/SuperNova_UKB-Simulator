import assert from 'node:assert/strict';
import test from 'node:test';
import { computePerformanceMetrics, VTailFlightSim } from './sim_physics.js';
import { computeHudTelemetryModel } from './sim_renderer.js';
import { FlightLesson } from './sim_scenarios.js';

function airborne(preset = {}, profile = null) {
  return new VTailFlightSim({
    north: 0, east: 0, up: 150, airspeedMs: 25, yawDeg: 0, rollDeg: 0, pitchDeg: 0,
    armed: true, modePos: 0, ...preset,
  }, profile);
}

function close(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);
}

function airfieldPass(overrides, hz = 60, profile = null) {
  const sim = airborne({ north: 30, east: 75, up: 16, airspeedMs: 35, ...overrides }, profile);
  const lesson = new FlightLesson('free', sim.getState());
  for (let i = 0; i < hz * 0.65; i++) {
    sim.step(1 / hz);
    lesson.step(sim.getState(), 1 / hz);
  }
  return { sim, lesson, state: sim.getState() };
}

test('Opposite V-tail commands produce opposite immediate linear and angular responses', () => {
  function pulse(pitch, yaw) {
    const sim = airborne();
    sim.setInput({pitch, yaw, throttle: 0});
    sim.step(0.0001);
    return sim.getState();
  }
  const up = pulse(-0.25, 0), down = pulse(0.25, 0);
  assert.ok(up.velocity.verticalSpeedMs < down.velocity.verticalSpeedMs);
  assert.ok(up.pose.pitchDeg > down.pose.pitchDeg);
  const left = pulse(0, -0.25), right = pulse(0, 0.25);
  assert.ok(left.pose.east > right.pose.east);
  assert.ok(left.pose.forward[0] < right.pose.forward[0]);
});

test('Rotor speed and thrust rise over time and wind down after closing the throttle', () => {
  const sim = airborne({up: 20, airspeedMs: 0});
  sim.setInput({throttle: 1});
  sim.step(0.0001);
  const first = sim.getState().surfaces;
  assert.ok(first.propRpm > 0 && first.propRpm < 500);
  assert.ok(first.motor1ThrustN < 0.1);
  sim.step(0.05);
  const full = sim.getState().surfaces;
  assert.ok(full.propRpm > 9000 && full.motor1ThrustN > 27);
  sim.setInput({throttle: 0});
  sim.step(0.05);
  const coast = sim.getState().surfaces;
  assert.ok(coast.propRpm > 0 && coast.propRpm < full.propRpm);
  assert.ok(coast.motor1ThrustN > 0 && coast.motor1ThrustN < full.motor1ThrustN);
  sim.setInput({failsafe: true});
  sim.step(0.001);
  assert.equal(sim.getState().surfaces.motor1ThrustN, 0);
});

test('Airborne load updates at the same simulation time when mass or wing area changes', () => {
  const sim = airborne(), initial = sim.getState();
  sim.setAircraftParams({massKg: 12});
  close(sim.getState().velocity.gForce, initial.velocity.gForce / 2, 1e-8);
  sim.setAircraftParams({wingAreaM2: 0.70});
  close(sim.getState().velocity.gForce, initial.velocity.gForce, 1e-8);
  assert.deepEqual(sim.getState().pose, initial.pose);
  assert.equal(sim.getState().status.flightTimeS, initial.status.flightTimeS);
});

test('Both facades stop the aircraft on first contact, with zero score until reset', () => {
  for (const [east, id] of [[75, 1], [100, 2]]) {
    for (const hz of [30, 60, 240]) {
      const { state: s, lesson, sim } = airfieldPass({ east, north: 5, airspeedMs: 115 }, hz);
      assert.equal(s.status.impact?.buildingId, id);
      assert.equal(s.status.crashed, true);
      assert.equal(s.status.onGround, false);
      assert.equal(s.status.landingEvent, null);
      close(s.status.impact.north, 34.36, 0.02);
      assert.ok(s.pose.north < s.status.impact.north);
      assert.equal(s.surfaces.motor1ThrustN + s.surfaces.motor2ThrustN, 0);
      assert.match(lesson.summary, /binaya çarpıldı.*0\/100/);
      const frozenTime = s.status.flightTimeS;
      sim.setInput({ throttle: 1 });
      sim.step(0.05);
      assert.equal(sim.getState().status.flightTimeS, frozenTime);
      sim.reset('runway');
      assert.equal(sim.getState().status.impact, null);
      assert.equal(sim.getState().status.crashed, false);
    }
  }
});

test('Roofs, wingtip contact and the open space between buildings respect actual height and span', () => {
  for (const [east, height] of [[75,32], [100,40]]) {
    const { state } = airfieldPass({ north: 40, east, up: height + 3, pitchDeg: -85 });
    close(state.status.impact.up, height, 0.001);
  }
  assert.equal(airfieldPass({ east: 69.35 }).state.status.impact?.buildingId, 1);
  assert.equal(airfieldPass({ east: 69.35 }, 60, { wingspanM: 0.6 }).state.status.crashed, false);
  for (const path of [{east: 87.5}, {up: 34}, {east: 68.6}, {east: 0}]) {
    const { state } = airfieldPass(path);
    assert.ok(state.pose.north > 47);
    assert.equal(state.status.impact, null);
  }
});

test('A building crash supersedes points already awarded in the same flight', () => {
  const lesson = new FlightLesson('takeoff', airborne().getState());
  const climb = airborne({up: 34, pitchDeg: 2, airspeedMs: 36}).getState();
  lesson.step(climb, 0.01);
  assert.ok(lesson.score > 0);
  lesson.step(airfieldPass({}).state, 0.01);
  assert.equal(lesson.score, 0);
  assert.match(lesson.summary, /1\. binaya çarpıldı/);
});

test('A short approach records touchdown and gear load does not spike indicated stall speed', () => {
  for (const up of [0.42, 0.44]) {
    const sim = airborne({up, pitchDeg: -6, airspeedMs: 14, armed: false});
    for (let i = 0; i < 650; i++) sim.step(1/1000);
    assert.equal(sim.getState().status.landingEvent?.grade, 'hard');
  }
  const sim = airborne({up: 1.2, airspeedMs: 17, pitchDeg: 3, modePos: 2});
  sim.setInput({throttle: 0, pitch: -0.08});
  let peakG = 0;
  for (let i = 0; i < 1450; i++) {
    sim.step(0.001);
    const s = sim.getState();
    if (s.status.landingEvent) {
      peakG = Math.max(peakG, s.velocity.gForce);
      assert.ok(s.performance.accelStallSpeedMs < 20);
    }
  }
  assert.ok(peakG > 3);
});

test('Nose and tail contact stop airborne descents before the fuselage crosses the ground', () => {
  for (const [pitchDeg, airspeedMs] of [[-50, 8], [55, 0]]) {
    const sim = airborne({up: 0.7, pitchDeg, airspeedMs, armed: false});
    for (let i = 0; i < 500 && !sim.getState().status.crashed; i++) sim.step(0.001);
    const s = sim.getState();
    assert.match(s.status.crashReason, /Gövde/);
    const tipOffset = pitchDeg < 0 ? 0.52 : -0.58;
    const height = s.pose.up + tipOffset * s.pose.forward[1];
    assert.ok(height >= -0.001 && height < 0.06);
  }
});

test('Near-vertical orientation is continuous and reset gust direction matches the wind vector', () => {
  for (const pitchDeg of [88.18, 88.19, 89.95]) {
    const s = airborne({ pitchDeg, rollDeg: 35, yawDeg: 40 }).getState();
    close(s.pose.rollDeg, 35, 1e-6);
    close(s.pose.yawDeg, 40, 1e-6);
  }
  const sim = airborne();
  sim.setWind({preset: 'crosswind', gustEnabled: true});
  sim.reset('airborne');
  const v = sim.getState().velocity;
  close(v.windDirDeg, Math.atan2(v.windVector[1], v.windVector[0]) * 180 / Math.PI, 1e-6);
});

test('Landing brakes dissipate horizontal motion and unloaded gear produces no pitch kick', () => {
  function withWind(preset, initial) {
    const sim = airborne();
    sim.setWind(preset);
    sim.reset({north: 0, east: 0, modePos: 0, yawDeg: 270, ...initial});
    return sim;
  }
  const braking = withWind('crosswind', {up: 0.18, pitchDeg: -10, airspeedMs: 7});
  const before = braking.getState().velocity.groundspeedMs;
  braking.step(1e-5);
  assert.ok(braking.getState().velocity.groundspeedMs < before);
  const pitch = [0.18, 0.1801].map(up => {
    const sim = airborne({up, pitchDeg: 8, airspeedMs: 8, armed: false});
    sim.step(0.0001);
    return sim.getState().pose.pitchDeg;
  });
  close(pitch[0], pitch[1], 1e-9);
  for (const wind of ['calm','crosswind']) {
    const yaw = (up, input) => {
      const sim = withWind(wind, {up, airspeedMs: 3.5, armed: true});
      sim.setInput({yaw: input});
      sim.step(0.005);
      return sim.getState().pose.yawDeg;
    };
    const steering = yaw(0.18,1) - yaw(0.18,0) - yaw(0.183,1) + yaw(0.183,0);
    assert.equal(Math.sign(steering), wind === 'calm' ? 1 : -1);
  }
});

test('Stall stays active until wheel contact and mirrored entries drop opposite wings', () => {
  for (const up of [0.2199,0.2201]) {
    const sim = airborne({up, yawDeg: 270, pitchDeg: 17, airspeedMs: 0});
    sim.setWind('crosswind');
    sim.step(1e-6);
    assert.equal(sim.getState().status.onGround, false);
    assert.equal(sim.getState().status.stalled, true);
  }
  for (const side of [-1,1]) {
    const sim = airborne({rollDeg: side * 5, airspeedMs: 14});
    sim.setInput({pitch: -1, yaw: side * 0.08});
    for (let i = 0; i < 240 && !sim.getState().status.stalled; i++) sim.step(1/240);
    assert.equal(sim.getState().status.wingDropDir, side);
  }
});

test('Near-spanwise flow has vanishing drag sensitivity to wing efficiency', () => {
  const forces = [0.4,1].map(oswaldE => {
    const sim = airborne({yawDeg: -0.01, airspeedMs: 0}, {cl0: 0.8, oswaldE});
    sim.setWind('crosswind');
    sim.step(1e-8);
    return sim.getState().velocity.groundspeedMs * sim.getAircraftParams().massKg / 1e-8;
  });
  close(forces[0], forces[1], 1e-5);
});

test('High sink rate is recorded before ground compression at each frame rate', () => {
  for (const hz of [30, 60, 120, 240]) {
    const sim = airborne({ up: 0.60, airspeedMs: 70, pitchDeg: -17 });
    for (let i = 0; i < hz / 2 && !sim.getState().status.crashed; i++) sim.step(1 / hz);
    const s = sim.getState();
    assert.equal(s.status.landingEvent?.grade, 'crash');
    close(s.status.landingEvent.verticalSpeedMs, 19.85, 0.1);
    close(s.pose.up, sim.getAircraftParams().gearHeightM, 1e-6);
  }
});

test('Wingtip contact is detected before gear contact, for either bank and different spans', () => {
  for (const bank of [90, -90]) {
    const sim = airborne({ up: 0.45, rollDeg: bank });
    sim.step(1 / 240);
    assert.match(sim.getState().status.crashReason, /Kanat/);
    assert.equal(sim.getState().status.onGround, true);
    const narrow = airborne({ up: 0.45, rollDeg: bank }, { wingspanM: 0.6 });
    narrow.step(1 / 240);
    assert.equal(narrow.getState().status.crashed, false);
  }
});

test('Runway event and lesson use the contact point, with the peak sampled gear load', () => {
  for (const north of [-50, 300]) {
    const sim = airborne({ north, up: 1.2, airspeedMs: 17, pitchDeg: 3, modePos: 2 });
    sim.setInput({ throttle: 0, pitch: -0.08 });
    const lesson = new FlightLesson('landing', sim.getState());
    let peak = 0;
    for (let i = 0; i < 1600; i++) {
      sim.step(0.001);
      const s = sim.getState();
      lesson.step(s, 0.001);
      const event = s.status.landingEvent;
      if (event && s.status.flightTimeS - event.timestampS <= 0.15) peak = Math.max(peak, s.velocity.gForce);
    }
    const event = sim.getState().status.landingEvent;
    assert.equal(event?.grade, 'soft');
    assert.equal(event.onRunway, north < 0);
    assert.ok(peak > 3);
    close(event.gForce, peak, 0.15);
    if (north < 0) assert.ok(lesson.score >= 80);
    else { assert.equal(lesson.score, 0); assert.match(lesson.summary, /Pist dışı/); }
  }
});

test('Airborne starts along the level flight path and runway starts at profile gear height', () => {
  const cruise = new VTailFlightSim('airborne').getState();
  close(cruise.velocity.verticalSpeedMs, 0, 1e-8);
  close(cruise.velocity.aoaDeg, 2.85, 0.03);
  close(cruise.velocity.gForce, 1, 0.02);
  assert.equal(cruise.performance.turnRadiusM, null);
  for (const gearHeightM of [0.05, 0.10, 0.25]) {
    const sim = new VTailFlightSim('runway', { gearHeightM });
    const s = sim.getState();
    assert.equal(s.status.onGround, true);
    assert.equal(s.pose.up, gearHeightM);
    sim.step(1 / 60);
    assert.equal(sim.getState().status.landingEvent, null);
  }
});

test('Headwind and tailwind both push an unpowered stationary aircraft downwind', () => {
  for (const yawDeg of [90, 270]) {
    const sim = airborne({ airspeedMs: 0, yawDeg });
    sim.setWind('crosswind');
    sim.step(1 / 60);
    assert.ok(sim.getState().pose.east > 0);
  }
});

test('Lift and optimum glide stay within the usable profile polar', () => {
  for (const alpha of [8, 10, 12, 15, 18]) {
    const sim = airborne({ airspeedMs: 0, yawDeg: 270, pitchDeg: alpha }, { clMax: 0.8 });
    sim.setWind('crosswind');
    const before = sim.getState(), p = sim.getAircraftParams(), dt = 1e-6;
    sim.step(dt);
    const aUp = (sim.getState().velocity.verticalSpeedMs - before.velocity.verticalSpeedMs) / dt;
    const cl = 2 * p.massKg * (aUp + p.gravity) / (p.rho * before.velocity.airspeedMs ** 2 * p.wingAreaM2);
    assert.ok(cl <= p.clMax + 1e-4);
    if (alpha === 15) close(cl, p.clMax, 1e-4);
  }
  const perf = computePerformanceMetrics({ cd0: 0.12, clMax: 1.0 });
  close(perf.bestGlideSpeedMs, perf.stallSpeed1gMs, 1e-6);
});

test('Recovery follows angle of attack even below 1 g stall speed', () => {
  const sim = airborne({ airspeedMs: 14 });
  sim.setInput({ pitch: -0.5, throttle: 0 });
  let sawStall = false, recovery = null;
  for (let i = 1; i <= 400; i++) {
    if (i === 36) sim.setInput({ pitch: 0.1 });
    sim.step(1 / 240);
    const s = sim.getState();
    if (s.status.stalled) sawStall = true;
    else if (sawStall) { recovery = s; break; }
  }
  assert.ok(recovery);
  assert.ok(recovery.velocity.airspeedMs < sim.getAircraftParams().stallSpeed1gMs);
  assert.ok(Math.abs(recovery.velocity.aoaDeg) < 14);
});

test('HUD respects profile stall angle and uses the same stall margin as the coach', () => {
  const sim = airborne({ airspeedMs: 18 }, { stallAlphaDeg: 25 });
  sim.setInput({ pitch: -0.8, throttle: 0.25 });
  let checked = false;
  for (let i = 0; i < 60; i++) {
    sim.step(1 / 60);
    const s = sim.getState(), hud = computeHudTelemetryModel(s);
    if (s.velocity.aoaDeg > 16 && s.velocity.aoaDeg < 22 && !s.status.stalled) {
      assert.equal(hud.stallAlphaDeg, 25);
      assert.equal(hud.stallWarningText, '');
      assert.equal(hud.lowSpeed, s.performance.stallMarginMs < 2);
      checked = true;
      break;
    }
  }
  assert.ok(checked);
  const unloaded = airborne();
  unloaded.step(1e-5);
  const s = unloaded.getState();
  close(s.velocity.gForce, 0.501, 0.002);
  close(s.performance.accelStallSpeedMs, 10.36, 0.03);
  close(s.performance.stallMarginMs, s.velocity.airspeedMs - s.performance.accelStallSpeedMs, 1e-8);
});

test('Reported turn is measured in the ground track', () => {
  const sim = airborne({ pitchDeg: 25 });
  sim.setInput({ roll: 0.7, throttle: 0.35 });
  const dt = 1 / 1200;
  let previous = sim.getState(), previousTrack = 0;
  for (let i = 1; i <= 200; i++) {
    sim.step(dt);
    const s = sim.getState();
    const track = Math.atan2(s.pose.east - previous.pose.east, s.pose.north - previous.pose.north);
    if (i === 200) {
      const rate = (track - previousTrack) / dt;
      close(s.performance.turnRateDegS, rate * 180 / Math.PI, 0.1);
      close(s.performance.turnRadiusM * Math.abs(rate), s.velocity.groundspeedMs, 1);
    }
    previous = s;
    previousTrack = track;
  }
});

test('In calm air, motor-off specific power agrees with energy loss both straight and slipping', () => {
  for (const yaw of [0, 0.15]) {
    const sim = airborne(), dt = 0.0005;
    sim.setInput({ yaw, throttle: 0 });
    let previous;
    for (let i = 0; i < 600; i++) { previous = sim.getState(); sim.step(dt); }
    const s = sim.getState();
    if (yaw) assert.ok(Math.abs(s.velocity.sideslipDeg) > 8);
    const loss = (s.performance.specificEnergyM - previous.performance.specificEnergyM) / dt;
    assert.ok(loss < 0);
    close(s.performance.specificExcessPowerMs, loss, 0.03);
  }
});
