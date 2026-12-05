import assert from 'node:assert/strict';
import test from 'node:test';
import { computePerformanceMetrics, VTailFlightSim } from './sim_physics.js';
import { evaluateLandingGear } from './sim_gear.js';
import { buildingContact } from './sim_airfield.js';
import { evaluatePropulsion, propellerDiskArea, fullPitchSpeed, motorThrust } from './sim_propulsion.js';
import { computeHudTelemetryModel } from './sim_renderer.js';
import { FlightLesson } from './sim_scenarios.js';
import { measureFlight } from '../tests/flight_measurements.mjs';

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

const measured = measureFlight(VTailFlightSim);

test('V-tail forces grow across the entire stick range, dissipate energy and scale with geometry', () => {
  for (const values of [measured.pitch, measured.yaw]) {
    for (let i = 1; i < values.length; i++) assert.ok(values[i] - values[i - 1] > 0.005 * values.at(-1));
  }
  assert.ok(measured.deflectionPower < -0.1 && measured.rudderRoll < -1);
  assert.ok(measured.maxAoA.every(alpha => alpha > 15));
  for (const [i, angle] of [15, 45, 70].entries()) {
    const rad = angle * Math.PI / 180;
    close(measured.dihedral[i].pitch / measured.dihedral[1].pitch, 2 * Math.cos(rad) ** 2, 0.015);
    close(measured.dihedral[i].yaw / measured.dihedral[1].yaw, 2 * Math.sin(rad) ** 2, 0.015);
  }
});

test('Separated polar dissipates energy broadside and an unloaded wing is required for roll recovery', () => {
  assert.ok(measured.cd[0] < measured.cd[1] && measured.cd[1] < measured.cd[2]);
  close(measured.cd[2], 1.432, 0.01);
  for (let i = 1; i < measured.cl.length; i++) close(measured.cl[i] - measured.cl[i - 1], 3 * Math.PI / 180, 0.001);
  assert.ok(measured.stillStalled && measured.bankAfter >= measured.bankAtEntry);
});

function checkStallRecovery(maxThrustPerMotorN) {
  for (const modePos of [0, 1]) for (const rollDeg of [-15, 0, 15]) {
    for (const dwell of [0.5, 1.5, 2.5]) for (const action of ['release', 'level', 'unload']) {
      const sim = airborne({east: -70, up: 120, airspeedMs: 22, pitchDeg: 4.51973, rollDeg, modePos}, {maxThrustPerMotorN});
      sim.setInput({pitch: -0.8, throttle: 0});
      let entryFrames = 0;
      for (let i = 0; i < 360 && entryFrames < dwell * 60; i++) {
        sim.step(1/60);
        if (entryFrames || sim.getState().status.stalled) entryFrames++;
      }
      assert.equal(entryFrames, dwell * 60);
      const release = action === 'release';
      let stable = 0;
      for (let i = 0; i < 360 && stable < 45; i++) {
        sim.setInput({modePos: release ? 0 : 2, pitch: action === 'unload' && i < 60 ? 0.4 : 0,
          roll: 0, yaw: 0, throttle: release ? 0 : 1});
        sim.step(1/60);
        const s = sim.getState();
        if (s.status.crashed || s.status.onGround) break;
        const flying = !s.status.stalled && Math.abs(s.velocity.aoaDeg) < 13 && s.velocity.airspeedMs >= 17;
        stable = flying && (release || Math.abs(s.pose.rollDeg) < 30) ? stable + 1 : 0;
      }
      assert.equal(stable, 45, JSON.stringify({modePos, rollDeg, dwell, action}));
    }
  }
}

for (const thrust of [29, 290]) {
  test(`Short and prolonged stalls recover in both bank directions at ${thrust} N/motor`, () => checkStallRecovery(thrust));
}

test('A 290 N profile reaches the actuators and pitch speed independently limits level airspeed', () => {
  function bench(thrust) {
    const sim = airborne({airspeedMs: 0}, {maxThrustPerMotorN: thrust});
    sim.setInput({throttle: 1});
    for (let i = 0; i < 6; i++) sim.step(0.01);
    assert.equal(sim.getAircraftParams().maxThrustPerMotorN, thrust);
    return sim.getState();
  }
  const nominal = bench(29), high = bench(290);
  assert.ok(high.surfaces.motor1ThrustN > 275);
  assert.ok(high.velocity.groundspeedMs > 8 * nominal.velocity.groundspeedMs);
  const slow = computePerformanceMetrics(), strong = computePerformanceMetrics({maxThrustPerMotorN: 290});
  assert.ok(strong.propPitchSpeedMs > slow.propPitchSpeedMs + 30);
  assert.ok(slow.maxLevelSpeedMs < strong.maxLevelSpeedMs && strong.maxLevelSpeedMs > 70 && strong.maxLevelSpeedMs < strong.propPitchSpeedMs);
  const measuredProp = {propPitchIn: 9, propMaxRpm: 12000, maxThrustPerMotorN: 290};
  const custom = computePerformanceMetrics(measuredProp);
  close(custom.propPitchSpeedMs, 45.72, 1e-6);
  assert.ok(custom.maxLevelSpeedMs > slow.maxLevelSpeedMs && custom.maxLevelSpeedMs < custom.propPitchSpeedMs);
  const sim = airborne({airspeedMs: 0}, measuredProp);
  sim.setInput({throttle: 1});
  sim.step(0.05);
  assert.ok(sim.getState().surfaces.propRpm > 11500);
  assert.equal(computePerformanceMetrics({propPitchIn: 1, propMaxRpm: 500}).maxLevelSpeedMs, 0);
});

test('Aileron adverse yaw changes sign under negative wing lift', () => {
  function yaw(alpha, roll) {
    const sim = airborne({airspeedMs: 0, yawDeg: 270, pitchDeg: alpha});
    sim.setWind('crosswind');
    sim.setInput({roll});
    sim.step(0.0001);
    return sim.getState().pose.yawDeg;
  }
  assert.ok(yaw(10, 0.5) < yaw(10, 0));
  assert.ok(yaw(-12, 0.5) > yaw(-12, 0));
});

test('29 N to 59 N static thrust upgrade raises airborne thrust at 130 km/h and top level speed smoothly', () => {
  const s29 = new VTailFlightSim('airborne');
  const s59 = new VTailFlightSim('airborne', { maxThrustPerMotorN: 59 });
  const p29 = s29.getAircraftParams(), p59 = s59.getAircraftParams();
  const m29 = computePerformanceMetrics(p29), m59 = computePerformanceMetrics(p59);
  assert.ok(m29.maxLevelSpeedMs * 3.6 > 145, `29N vmax=${(m29.maxLevelSpeedMs * 3.6).toFixed(1)}`);
  assert.ok(m59.propPitchSpeedMs > m29.propPitchSpeedMs + 15);
  assert.ok(m59.maxLevelSpeedMs * 3.6 > 205, `59N vmax=${(m59.maxLevelSpeedMs * 3.6).toFixed(1)}`);
  const dThrust130 = 2 * motorThrust(p59, 1, 36.11) - 2 * motorThrust(p29, 1, 36.11);
  assert.ok(dThrust130 > 50, `Expected >50 N thrust gain at 130 km/h, got ${dThrust130.toFixed(1)} N`);

  for (const [sim, minKmh] of [[s29, 145], [s59, 200]]) {
    sim.setWind('calm');
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1, roll: 0, pitch: 0, yaw: 0 });
    for (let i = 0; i < 1800; i++) sim.step(1 / 60);
    const kmh = sim.getState().velocity.airspeedKmh;
    assert.ok(kmh > minKmh, `Expected >${minKmh} km/h in live RK4 flight, got ${kmh.toFixed(1)} km/h`);
  }
});

test('Cruise excess power and the sustained-turn envelope use the pitch-speed thrust curve', () => {
  const sim = airborne(), p = sim.getAircraftParams(), m = computePerformanceMetrics(p);
  const weight = p.massKg * p.gravity;
  const k = 1 / (Math.PI * p.aspectRatio * p.oswaldE);
  const qS = v => 0.5 * p.rho * v ** 2 * p.wingAreaM2;
  const available = v => 2 * motorThrust(p, 1, v);
  const v = p.cruiseSpeedMs, vPitch = fullPitchSpeed(p);
  const thrustRequired = qS(v) * p.cd0 + k * weight ** 2 / qS(v);
  close(m.specificExcessPowerCruiseMs, (available(v) - thrustRequired) * v / weight, 1e-7);
  // Independent fine speed sweep checks the displayed sustained extrema.
  let radius = Infinity, rate = 0;
  for (let speed = m.stallSpeed1gMs; speed <= vPitch; speed += 0.02) {
    const nSquared = Math.min(16, (speed / m.stallSpeed1gMs) ** 4,
      (available(speed) - qS(speed) * p.cd0) * qS(speed) / (k * weight ** 2));
    if (nSquared <= 1) continue;
    const omega = p.gravity * Math.sqrt(nSquared - 1) / speed;
    radius = Math.min(radius, speed / omega);
    rate = Math.max(rate, omega * 180 / Math.PI);
  }
  close(m.minTurnRadiusM, radius, 0.15);
  close(m.maxSustainedTurnRateDegS, rate, 0.65);
});

test('Named airborne starts balance lift and immediate wind changes update specific power', () => {
  for (const g of Object.values(measured.initialG)) close(g, 1, 0.01);
  close(measured.approachVz, 20 * Math.sin(-3 * Math.PI / 180), 1e-6);
  close(measured.windPower, measured.nextPower, 0.001);
});

test('Low-RPM propellers brake beyond pitch speed and independent thrust yaws toward the weak motor', () => {
  assert.equal(measured.thrust, 0);
  assert.ok(measured.speed > 39 && measured.rpm > 2000);
  function powered(speed, throttle, motorFactors) {
    const sim = airborne({airspeedMs: speed});
    sim.setInput({throttle, motorFactors});
    for (let i = 0; i < 15; i++) sim.step(0.01);
    return sim.getState();
  }
  const off = powered(40, 0, [1, 1]), windmill = powered(40, 0.15, [1, 1]);
  assert.ok(windmill.performance.specificExcessPowerMs < off.performance.specificExcessPowerMs - 0.1);
  const left = powered(16, 1, [1, 0]), right = powered(16, 1, [0, 1]);
  assert.equal(left.surfaces.motor2ThrustN, 0);
  assert.ok(left.surfaces.motor1ThrustN > 10 && left.pose.yawDeg > 1 && left.pose.yawDeg < 90);
  close(left.pose.yawDeg, 360 - right.pose.yawDeg, 0.05);
});

test('Armed idle rollout stops on the runway, with separate manual braking before touchdown history exists', () => {
  assert.ok(measured.stopDistance > 0 && measured.stopDistance <= 120);
  const speed = brake => {
    const sim = airborne({up: 0.18, airspeedMs: 10});
    sim.setInput({brake});
    for (let i = 0; i < 60; i++) sim.step(1/60);
    return sim.getState().velocity.groundspeedMs;
  };
  assert.ok(speed(1) < speed(0) - 1);
});

test('Light aircraft dissipates energy at high dynamic pressure and converges across frame rates', () => {
  const sample = hz => {
    const sim = airborne({up: 500, airspeedMs: 80, rollDeg: 10}, {massKg: 0.5});
    sim.setInput({roll: 0.02});
    let energy = sim.getState().performance.specificEnergyM;
    for (let i = 0; i < hz / 2; i++) {
      sim.step(1/hz);
      const next = sim.getState().performance.specificEnergyM;
      assert.ok(next < energy);
      energy = next;
    }
    return sim.getState();
  };
  const coarse = sample(30), fine = sample(480);
  close(coarse.velocity.airspeedMs, fine.velocity.airspeedMs, 0.04);
  close(coarse.pose.rollDeg, fine.pose.rollDeg, 0.06);
  close(Math.hypot(...coarse.pose.forward), 1, 1e-8);
  close(coarse.pose.forward.reduce((sum, x, i) => sum + x * coarse.pose.right[i], 0), 0, 1e-8);
});

test('10-strip Wieselsberger ground effect creates asymmetric restoring roll when banked near the runway', () => {
  const low = airborne({ up: 0.55, rollDeg: 18, airspeedMs: 22 });
  const high = airborne({ up: 100, rollDeg: 18, airspeedMs: 22 });
  low.setWind('calm');
  high.setWind('calm');
  for (let i = 0; i < 6; i++) {
    low.step(1 / 60);
    high.step(1 / 60);
  }
  assert.ok(low.getState().pose.rollDeg < high.getState().pose.rollDeg);
});

test('Dryden MIL-F-8785C turbulence stays bounded and resets deterministically', () => {
  const collect = () => {
    const sim = airborne();
    sim.setWind({ preset: 'crosswind', gustEnabled: true });
    const samples = [];
    for (let i = 0; i < 120; i++) {
      sim.step(1 / 60);
      const s = sim.getState();
      assert.ok(s.velocity.windSpeedMs >= 0 && s.velocity.windSpeedMs <= 9.5 + 0.5);
      samples.push(s.velocity.windVector);
    }
    return samples;
  };
  const run1 = collect();
  const run2 = collect();
  assert.deepEqual(run1, run2);
  assert.notDeepEqual(run1[0], run1[60]);
});

test('3-wheel tricycle gear holds static parked equilibrium without pitch creep', () => {
  const sim = new VTailFlightSim('runway');
  const p = sim.getAircraftParams();
  for (let i = 0; i < 60; i++) sim.step(1 / 60);
  const settledUp = sim.getState().pose.up;
  const expectedSag = (p.massKg * p.gravity) / (2800 * (p.massKg / 6.0));
  close(settledUp, p.gearHeightM - expectedSag, 0.001);
  for (let i = 0; i < 120; i++) {
    sim.step(1 / 60);
    const s = sim.getState();
    assert.equal(s.status.crashed, false);
    close(s.pose.up, settledUp, 1e-4);
    assert.ok(Math.abs(s.pose.pitchDeg) < 0.05);
    assert.ok(Math.abs(s.pose.rollDeg) < 0.05);
  }
});

test('getTrimThrottle sustains steady RK4 cruise speed without energy collapse', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setWind('calm');
  const trim = sim.getTrimThrottle(25);
  assert.ok(trim > 0.45 && trim < 0.85);
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: trim });
  for (let i = 0; i < 240; i++) sim.step(1 / 60);
  const v = sim.getState().velocity.airspeedMs;
  assert.ok(Math.abs(v - 25) <= 1.5, `Expected cruise airspeed near 25 m/s, got ${v}`);
});

test('Asymmetric single-engine failure halves electrical power, stops dead rotor, and yaws toward failed side', () => {
  const twin = airborne({ airspeedMs: 22 });
  const single = airborne({ airspeedMs: 22 });
  twin.setInput({ throttle: 1, motorFactors: [1, 1] });
  single.setInput({ throttle: 1, motorFactors: [0, 1] });
  for (let i = 0; i < 20; i++) {
    twin.step(1 / 60);
    single.step(1 / 60);
  }
  const st = twin.getState(), ss = single.getState();
  assert.equal(ss.propulsion.rotorRpmL, 0);
  assert.ok(ss.propulsion.rotorRpmR > 3000);
  assert.ok(ss.propulsion.powerW > 100 && ss.propulsion.powerW < st.propulsion.powerW * 0.6);
  assert.ok(ss.propulsion.currentA > 4 && ss.propulsion.currentA < st.propulsion.currentA * 0.6);
  assert.ok(ss.pose.yawDeg > 180 && ss.pose.yawDeg < 359);
});

test('Teknofest combat lock-on scenario tracks evasive opponent UAV and requires active pursuit', () => {
  // 1) Hands-off straight flight must NOT achieve lock-on
  const handsOff = new VTailFlightSim('combat_lock');
  handsOff.setWind('calm');
  const trim0 = handsOff.getTrimThrottle(handsOff.getState().velocity.airspeedMs);
  const lessonOff = new FlightLesson('combat', handsOff.getState(), undefined, handsOff.getAircraftParams().cruiseSpeedMs);
  assert.ok(lessonOff.objects().targetUav && lessonOff.objects().lockInfo?.active);
  assert.equal(lessonOff.objects().lockInfo.inBox, false);
  handsOff.setInput({ armedSwitch: true, modePos: 2, throttle: trim0 });
  for (let i = 0; i < 420; i++) {
    handsOff.step(1 / 60);
    lessonOff.step(handsOff.getState(), 1 / 60);
  }
  assert.equal(lessonOff.objects().lockInfo.locked, false);

  // 2) Active pursuit controller tracks evasive opponent within +-10/+-8 deg, 20-130 m for 4.0 s
  const sim = new VTailFlightSim('combat_lock');
  sim.setWind('calm');
  const lesson = new FlightLesson('combat', sim.getState(), undefined, sim.getAircraftParams().cruiseSpeedMs);
  for (let i = 0; i < 1800 && !lesson.summary; i++) {
    const s = sim.getState();
    const tgt = lesson.objects().targetUav;
    const dx = tgt.east - s.pose.webglPos[0];
    const dy = tgt.up - s.pose.webglPos[1];
    const dz = -tgt.north - s.pose.webglPos[2];
    const dist = Math.hypot(dx, dy, dz);
    const zFwd = Math.max(1e-3, dx * s.pose.forward[0] + dy * s.pose.forward[1] + dz * s.pose.forward[2]);
    const xRgt = dx * s.pose.right[0] + dy * s.pose.right[1] + dz * s.pose.right[2];
    const yUp = dx * s.pose.upVec[0] + dy * s.pose.upVec[1] + dz * s.pose.upVec[2];
    const azRad = Math.atan2(xRgt, zFwd);
    const elRad = Math.atan2(yUp, zFwd);
    // Project relative bearing onto world horizontal & vertical pursuit demands for SELF_LEVELLED (mode 2)
    const bearingYaw = Math.atan2(tgt.east - s.pose.east, tgt.north - s.pose.north);
    const curYaw = (s.pose.yawDeg * Math.PI) / 180;
    let yawErr = bearingYaw - curYaw;
    while (yawErr > Math.PI) yawErr -= 2 * Math.PI;
    while (yawErr < -Math.PI) yawErr += 2 * Math.PI;
    const horizDist = Math.hypot(tgt.north - s.pose.north, tgt.east - s.pose.east);
    const elWorld = Math.atan2(tgt.up - s.pose.up, Math.max(1, horizDist));
    const pitchCmd = Math.max(-0.9, Math.min(0.9, -2.5 * (elWorld + 0.04 - (s.pose.pitchDeg * Math.PI) / 180)));
    const rollCmd = Math.max(-0.95, Math.min(0.95, 2.2 * yawErr));
    const yawCmd = Math.max(-0.6, Math.min(0.6, 1.4 * azRad));
    const thrCmd = Math.max(0.25, Math.min(1.0, 0.58 + (dist - 65) * 0.012));
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: thrCmd, roll: rollCmd, pitch: pitchCmd, yaw: yawCmd + (Math.abs(elRad) > 1 ? 0 : 0) });
    sim.step(1 / 60);
    lesson.step(sim.getState(), 1 / 60);
  }
  assert.equal(lesson.objects().lockInfo.locked, true, `Active pursuit should lock on (progress=${lesson.objects().lockInfo.progressS.toFixed(2)}, dist=${lesson.objects().lockInfo.distanceM.toFixed(1)})`);
  assert.match(lesson.summary, /KİLİTLENDİ.*100\/100/);
});

test('Payload increases trim throttle; stopped prop drag and yaw follow physical motor layout', () => {
  const baseline = airborne();
  const loaded = airborne({}, {payloadMassKg: 3});
  assert.ok(loaded.getTrimThrottle(25) > baseline.getTrimThrottle(25));
  const p = baseline.getAircraftParams(), drag = 0.5 * p.rho * propellerDiskArea(p) * 0.016 * 20 ** 2;
  close(evaluatePropulsion(p, 0, 0, 20).drag, 2 * drag, 1e-9);
  const left = evaluatePropulsion(p, 1, 0, 20);
  close(left.yawMomentNm, (left.left + drag) * 0.24 * p.wingspanM, 1e-8);
  for (const [layout, sign] of [['single_tractor', -1], ['single_pusher', 1]]) {
    const single = airborne({}, {motorLayout: layout, tailType: 'flying_wing'}).getAircraftParams();
    close(evaluatePropulsion(single, 0, 0, 20).drag, 0.5 * single.rho * propellerDiskArea(single) * 0.016 * 20 ** 2, 1e-9);
    assert.equal(Math.sign(evaluatePropulsion(single, 1, 0, 20, [1,1], [0,0,0], 0.2).yawMomentNm), sign);
  }
});

test('Dihedral tip, belly skid and tailwheel allow a normal touchdown', () => {
  for (const [gearType, gearHeightM, wingDihedralDeg, rollDeg, pitchDeg, up] of [
    ['tricycle', 0.18, 15, 15, 0, 0.181], ['belly_handlaunch', 0.08, 0, 0, 8, 0.083],
    ['taildragger', 0.19, 0, 0, 14, 0.21],
  ]) {
    const sim = airborne({up, rollDeg, pitchDeg, airspeedMs: 0, armed: false}, {gearType, gearHeightM, wingDihedralDeg});
    for (let i = 0; i < 300; i++) sim.step(1 / 240);
    assert.equal(sim.getState().status.crashed, false, gearType);
    assert.equal(sim.getState().status.landingEvent.grade, 'soft', gearType);
  }
});

test('Strut supports flared aircraft above gear datum; wind cannot drive tailwheel ground loop', () => {
  const p = airborne({}, {gearType: 'taildragger'}).getAircraftParams();
  const a = 15 * Math.PI / 180;
  const axes = {forward: [Math.cos(a),0,-Math.sin(a)], right: [0,1,0], down: [Math.sin(a),0,Math.cos(a)]};
  const ctx = {params: p, posNed: [0,0,-(p.gearHeightM + 0.01)], velNed: [0,0,0], omegaBody: [0,0,0],
    axes, euler: {rollDeg: 0, pitchDeg: 15, yawDeg: 0}, fExtNed: [0,0,0], ctrl: {throttleOut: 0,uRud: 0},
    armed: true, fcState: 0, waitingState: 7, brakeInput: 0, onRunway: true, flightTimeS: 1, dtSub: 0.001};
  const gear = (airspeed, velNed) => evaluateLandingGear({...ctx, airspeed, velNed});
  assert.ok(gear(8, [0,0,0]).totalNormalUp > 0);
  for (const v of [[0,0,0], [1,0.6,0], [6,0.6,0]]) {
    close(gear(8,v).tauGearBody[2], gear(0,v).tauGearBody[2], 1e-10);
  }
  assert.equal(evaluateLandingGear({...ctx, posNed: [0,0,-1], airspeed: 8}).anyContact, false);
});

test('Flying-wing pitch stays symmetric with differential roll; source disarm consumes no flight time', () => {
  const sim = airborne({}, {tailType: 'flying_wing', aileronDiffPct: 50});
  sim.setInput({pitch: 1, roll: 0, modePos: 0});
  sim.step(0.01);
  const s = sim.getState().surfaces;
  close(s.leftAileron, -0.65, 1e-10);
  assert.equal(s.leftAileron, s.rightAileron);
  sim.setInput({roll: 1, pitch: 0});
  sim.step(0.01);
  close(sim.getState().surfaces.leftAileron, -0.325, 1e-10);
  const time = sim.getState().status.flightTimeS, log = sim.getBlackbox();
  sim.disarm();
  assert.equal(sim.getState().fc.stateName, 'DISARMED');
  assert.equal(sim.getState().status.flightTimeS, time);
  assert.deepEqual(sim.getBlackbox(), log);
});

test('A source handover discards pending failsafe frames before the new transmitter arms', () => {
  const sim = new VTailFlightSim('runway', {realismMode: 'pilot'});
  sim.setInput({failsafe: true, lostComms: true, armedSwitch: false});
  sim.step(0.01);
  sim.disarm();
  sim.setInput({armedSwitch: true, modePos: 1, throttle: 0});
  for (let i = 0; i < 8; i++) {
    sim.step(0.005);
    assert.ok(['DISARMED', 'RATE'].includes(sim.getState().fc.stateName));
  }
  assert.equal(sim.getState().fc.stateName, 'RATE');
  sim.setInput({failsafe: true});
  sim.step(0.03);
  assert.equal(sim.getState().fc.stateName, 'FAILSAFE');
});

test('Building contact uses only the installed motors and empennage', () => {
  const p = {wingspanM: 1.4, meanChordM: 0.25, gearHeightM: 0.08, gearType: 'belly_handlaunch', vTailDihedralDeg: 45};
  function hit(east, up, bankSign, motorLayout, tailType, extra = {}) {
    const pos = [40,east,-up], axes = {forward: [1,0,0], right: [0,bankSign,0], down: [0,0,bankSign]};
    return Boolean(buildingContact(pos, pos, axes, axes, {...p, motorLayout, tailType, ...extra}));
  }
  assert.ok(hit(69.45, 32.07, 1, 'twin_wing', 'v_tail'));
  assert.equal(hit(69.45, 32.07, 1, 'single_tractor', 'v_tail'), false);
  assert.ok(hit(69.54, 32.12, -1, 'single_tractor', 'v_tail'));
  assert.equal(hit(69.54, 32.12, -1, 'single_tractor', 'flying_wing'), false);
  assert.ok(hit(69.54, 32.12, 1, 'single_tractor', 'inverted_v_tail'));
  assert.equal(hit(69.45, 32.07, 1, 'twin_wing', 'v_tail', {wingDihedralDeg: 15}), false);
});
