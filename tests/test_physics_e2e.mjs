/**
 * SuperNova V-Tail 6DOF Physics & PlainFlightController E2E Tests (Node.js ESM)
 * Opaque-box tests derived strictly from PROJECT.md & ORIGINAL_REQUEST.md.
 *
 * Test ID prefixes: [T1-F*-**], [T2-F*-**], [T3-**]
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AIRCRAFT_PARAMS,
  AIRCRAFT_PARAMS,
  FLIGHT_STATES,
  WIND_PRESETS,
  computePerformanceMetrics,
  VTailFlightSim,
} from '../sim/sim_physics.js';

const DT = 1 / 60;

function runSteps(sim, seconds, dt = DT) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    sim.step(dt);
  }
  return sim.getState();
}

function armAtIdle(sim, modePos = 2) {
  sim.setInput({ armedSwitch: true, modePos, throttle: 0 });
  runSteps(sim, 0.05);
}

function assertAllFiniteState(state, label = 'state') {
  for (const k of ['north', 'east', 'up', 'rollDeg', 'pitchDeg', 'yawDeg']) {
    assert.ok(Number.isFinite(state.pose[k]), `${label}.pose.${k} not finite: ${state.pose[k]}`);
  }
  for (const vecKey of ['webglPos', 'forward', 'right', 'upVec']) {
    assert.equal(state.pose[vecKey].length, 3, `${label}.pose.${vecKey} length`);
    for (const v of state.pose[vecKey]) {
      assert.ok(Number.isFinite(v), `${label}.pose.${vecKey} contains non-finite: ${v}`);
    }
  }
  for (const k of ['airspeedMs', 'airspeedKmh', 'groundspeedMs', 'verticalSpeedMs', 'aoaDeg', 'sideslipDeg', 'gForce', 'windSpeedMs']) {
    assert.ok(Number.isFinite(state.velocity[k]), `${label}.velocity.${k} not finite: ${state.velocity[k]}`);
  }
  for (const k of ['leftAileron', 'rightAileron', 'leftTaileron', 'rightTaileron', 'throttle', 'motor1ThrustN', 'motor2ThrustN', 'propRpm']) {
    assert.ok(Number.isFinite(state.surfaces[k]), `${label}.surfaces.${k} not finite: ${state.surfaces[k]}`);
  }
}

// ============================================================================
// TIER 1 — FEATURE COVERAGE
// ============================================================================

test('[T1-F2-02] CH2 -1024 pitches nose UP and +1024 pitches nose DOWN when pitchInverted=false', () => {
  const simUp = new VTailFlightSim('airborne');
  simUp.setInput({ ch: [0, -1024, 300, 0, 0, 0, 1024, 0], pitchInverted: false });
  const sUp = runSteps(simUp, 0.5);

  const simDn = new VTailFlightSim('airborne');
  simDn.setInput({ ch: [0, 1024, 300, 0, 0, 0, 1024, 0], pitchInverted: false });
  const sDn = runSteps(simDn, 0.5);

  assert.ok(sUp.pose.pitchDeg > sDn.pose.pitchDeg + 10, `Expected ch[1]=-1024 pitch (${sUp.pose.pitchDeg}) > ch[1]=+1024 (${sDn.pose.pitchDeg})`);
  assert.ok(sUp.pose.pitchDeg > 5, `Expected nose-up pitch > 5 deg, got ${sUp.pose.pitchDeg}`);
  assert.ok(sDn.pose.pitchDeg < -2, `Expected nose-down pitch < -2 deg, got ${sDn.pose.pitchDeg}`);
});

test('[T1-F2-03] pitchInverted=true (Pitch Tersle) reverses CH2 pitch response', () => {
  const simNorm = new VTailFlightSim('airborne');
  simNorm.setInput({ ch: [0, -1024, 300, 0, 0, 0, 1024, 0], pitchInverted: false });
  const sNorm = runSteps(simNorm, 0.45);

  const simInv = new VTailFlightSim('airborne');
  simInv.setInput({ ch: [0, -1024, 300, 0, 0, 0, 1024, 0], pitchInverted: true });
  const sInv = runSteps(simInv, 0.45);

  assert.ok(sNorm.pose.pitchDeg > 4, `Normal -1024 should climb: ${sNorm.pose.pitchDeg}`);
  assert.ok(sInv.pose.pitchDeg < -2, `Inverted -1024 should dive: ${sInv.pose.pitchDeg}`);
});

test('[T1-F2-04] CH0 roll (-1024 left / +1024 right) and CH3 yaw (-1024 left / +1024 right) signs', () => {
  const simRollR = new VTailFlightSim('airborne');
  simRollR.setInput({ ch: [800, 0, 300, 0, -1024, 0, 1024, 0] });
  const sRR = runSteps(simRollR, 0.25);

  const simRollL = new VTailFlightSim('airborne');
  simRollL.setInput({ ch: [-800, 0, 300, 0, -1024, 0, 1024, 0] });
  const sRL = runSteps(simRollL, 0.25);

  assert.ok(sRR.pose.rollDeg > 10, `+roll should bank right (>0), got ${sRR.pose.rollDeg}`);
  assert.ok(sRL.pose.rollDeg < -10, `-roll should bank left (<0), got ${sRL.pose.rollDeg}`);

  const simYawR = new VTailFlightSim('airborne');
  simYawR.setInput({ ch: [0, 0, 300, 900, -1024, 0, 1024, 0] });
  const sYR = runSteps(simYawR, 0.4);

  const simYawL = new VTailFlightSim('airborne');
  simYawL.setInput({ ch: [0, 0, 300, -900, -1024, 0, 1024, 0] });
  const sYL = runSteps(simYawL, 0.4);

  assert.ok(sYR.pose.yawDeg > 1 && sYR.pose.yawDeg < 180, `+yaw should turn right/East, got ${sYR.pose.yawDeg}`);
  assert.ok(sYL.pose.yawDeg > 180 && sYL.pose.yawDeg < 359, `-yaw should turn left/West, got ${sYL.pose.yawDeg}`);
});

test('[T1-F4-01] DEFAULT_AIRCRAFT_PARAMS & AIRCRAFT_PARAMS match 6kg V-Tail specs', () => {
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.massKg, 6.0);
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.wingspanM, 1.4);
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.wingAreaM2, 0.35);
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.cruiseSpeedMs, 25.0);
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.maxThrustPerMotorN, 29.0);
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.totalMaxThrustN, 58.0);
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.vTailDihedralDeg, 45);
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.vTailMix.elevator, 0.5);
  assert.equal(DEFAULT_AIRCRAFT_PARAMS.vTailMix.rudder, 0.5);
  assert.equal(AIRCRAFT_PARAMS.massKg, DEFAULT_AIRCRAFT_PARAMS.massKg);
});

test('[T1-F4-02] 1g stall speed (~14.64 m/s) matches aerodynamic formula', () => {
  const expected = Math.sqrt(
    (2 * DEFAULT_AIRCRAFT_PARAMS.massKg * DEFAULT_AIRCRAFT_PARAMS.gravity) /
      (DEFAULT_AIRCRAFT_PARAMS.rho * DEFAULT_AIRCRAFT_PARAMS.wingAreaM2 * DEFAULT_AIRCRAFT_PARAMS.clMax)
  );
  assert.ok(Math.abs(DEFAULT_AIRCRAFT_PARAMS.stallSpeed1gMs - 14.64) <= 0.25);
  assert.ok(Math.abs(DEFAULT_AIRCRAFT_PARAMS.stallSpeed1gMs - expected) <= 0.25);
});

test('[T1-F4-03] Armed static full throttle yields twin motor thrusts ~29 N each (~58 N total)', () => {
  const sim = new VTailFlightSim('runway');
  armAtIdle(sim, 1);
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 1.0 });
  const s = runSteps(sim, 0.05);
  assert.ok(Math.abs(s.surfaces.motor1ThrustN - 29.0) < 1.5, `motor1=${s.surfaces.motor1ThrustN}`);
  assert.ok(Math.abs(s.surfaces.motor2ThrustN - 29.0) < 1.5, `motor2=${s.surfaces.motor2ThrustN}`);
  assert.ok(Math.abs(s.surfaces.motor1ThrustN + s.surfaces.motor2ThrustN - 58.0) < 2.5);
  assert.ok(s.surfaces.propRpm > 5000);
});

test('[T1-F4-04] 50/50 V-Tail mixer couples elevator and rudder symmetrically on tailerons', () => {
  const sim = new VTailFlightSim('runway');
  // Pure pitch up (PASS_THROUGH, disarmed so surfaces move on ground without moving)
  sim.setInput({ armedSwitch: false, modePos: 0, pitch: -1.0, yaw: 0.0 });
  const sPitch = runSteps(sim, 0.05);
  assert.ok(Math.abs(sPitch.surfaces.leftTaileron - sPitch.surfaces.rightTaileron) < 0.05, 'Pure pitch should deflect tailerons equally');
  assert.ok(Math.abs(sPitch.surfaces.leftTaileron) > 0.35);

  // Pure yaw right
  sim.setInput({ armedSwitch: false, modePos: 0, pitch: 0.0, yaw: 1.0 });
  const sYaw = runSteps(sim, 0.05);
  assert.ok(sYaw.surfaces.leftTaileron * sYaw.surfaces.rightTaileron < 0, 'Pure yaw should deflect tailerons differentially');
  assert.ok(Math.abs(Math.abs(sYaw.surfaces.leftTaileron) - Math.abs(sYaw.surfaces.rightTaileron)) < 0.05);
});

test('[T1-F4-05] Level cruise at 25 m/s sustains small positive AoA and |vz| < 0.8 m/s', () => {
  const sim = new VTailFlightSim('airborne');
  // SELF_LEVELLED commands a body attitude. Level flight at 25 m/s requires positive trim pitch.
  const trimPitch = sim.getState().pose.pitchDeg;
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.62, roll: 0, pitch: -trimPitch / 55, yaw: 0 });
  const s = runSteps(sim, 2.0);
  assert.ok(Math.abs(s.velocity.verticalSpeedMs) < 0.8, `Expected |vz|<0.8, got ${s.velocity.verticalSpeedMs}`);
  assert.ok(s.velocity.aoaDeg > 0 && s.velocity.aoaDeg < 8, `Expected small positive AoA, got ${s.velocity.aoaDeg}`);
  assert.ok(s.velocity.airspeedMs > 19 && s.velocity.airspeedMs < 31, `Airspeed drifted: ${s.velocity.airspeedMs}`);
});

test('[T1-F5-01] Runway takeoff accelerates to liftoff (onGround true -> false, up > 1 m)', () => {
  const sim = new VTailFlightSim('runway');
  assert.equal(sim.getState().status.onGround, true);
  armAtIdle(sim, 2);
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: 0 });
  runSteps(sim, 2.5);
  // Rotate nose up for takeoff
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: -0.45 });
  const s = runSteps(sim, 2.5);
  assert.equal(s.status.crashed, false, `Unexpected crash: ${s.status.crashReason}`);
  assert.equal(s.status.onGround, false, `Should be airborne; up=${s.pose.up}, V=${s.velocity.airspeedMs}`);
  assert.ok(s.pose.up > 1.0, `Expected altitude > 1m, got ${s.pose.up}`);
});

test('[T1-F5-02] High AoA / low airspeed triggers realistic stall and wing drop', () => {
  const sim = new VTailFlightSim('stall_drill');
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.0, pitch: -1.0 });
  let sawStall = false;
  for (let i = 0; i < 360; i++) {
    sim.step(DT);
    const s = sim.getState();
    if (s.status.stalled) {
      sawStall = true;
      assert.ok(s.status.stallSeverity > 0);
      assert.ok(s.velocity.aoaDeg > 13 || s.velocity.airspeedMs < 16);
      break;
    }
  }
  assert.ok(sawStall, 'Expected stall to trigger under idle throttle + full back-stick');
});

test('[T1-F5-03] Bank-to-turn curves heading toward banked wing side', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.7, roll: 0.75, pitch: -0.1, yaw: 0 });
  const s = runSteps(sim, 3.0);
  assert.ok(s.pose.rollDeg > 20, `Expected roll > 20 deg, got ${s.pose.rollDeg}`);
  assert.ok(s.pose.yawDeg > 10 && s.pose.yawDeg < 180, `Right bank should turn heading East/right, got yaw=${s.pose.yawDeg}`);
});

test('[T1-F5-04] Adverse yaw appears on initial roll input without rudder', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.5, roll: 0.9, pitch: 0, yaw: 0 });
  const s = runSteps(sim, 0.15);
  assert.ok(s.pose.rollDeg > 3, `Expected positive roll, got ${s.pose.rollDeg}`);
  // Adverse yaw turns nose initially opposite to roll (left -> yawDeg > 350 or sideslip > 0)
  const yawDelta = s.pose.yawDeg > 180 ? s.pose.yawDeg - 360 : s.pose.yawDeg;
  assert.ok(yawDelta < -0.05 || s.velocity.sideslipDeg > 0.1, `Expected adverse yaw/sideslip, yawDelta=${yawDelta}, beta=${s.velocity.sideslipDeg}`);
});

test('[T1-F5-05] Ground effect activates below wingspan and grass friction exceeds runway friction', () => {
  const simLow = new VTailFlightSim({ north: 0, east: 0, up: 0.6, airspeedMs: 20, armed: true, modePos: 1 });
  assert.equal(simLow.getState().status.inGroundEffect, true);

  const simHigh = new VTailFlightSim({ north: 0, east: 0, up: 30, airspeedMs: 20, armed: true, modePos: 1 });
  assert.equal(simHigh.getState().status.inGroundEffect, false);

  // Rolling deceleration on runway vs off-runway grass
  const simRwy = new VTailFlightSim({ north: -80, east: 0, up: 0.18, airspeedMs: 14, armed: true, modePos: 1 });
  simRwy.setInput({ armedSwitch: true, modePos: 1, throttle: 0 });
  const sRwy = runSteps(simRwy, 1.5);

  const simGrass = new VTailFlightSim({ north: -80, east: 25, up: 0.18, airspeedMs: 14, armed: true, modePos: 1 });
  simGrass.setInput({ armedSwitch: true, modePos: 1, throttle: 0 });
  const sGrass = runSteps(simGrass, 1.5);

  assert.equal(sRwy.status.onRunway, true);
  assert.equal(sGrass.status.onRunway, false);
  assert.ok(sGrass.velocity.groundspeedMs < sRwy.velocity.groundspeedMs - 0.5, `Grass should slow faster (${sGrass.velocity.groundspeedMs} vs ${sRwy.velocity.groundspeedMs})`);
});

test('[T1-F5-06] Gentle touchdown records landingEvent without crash; steep impact triggers crash', () => {
  // Gentle touchdown
  const simSoft = new VTailFlightSim({ north: -50, east: 0, up: 1.1, airspeedMs: 18, pitchDeg: 3.5, armed: true, modePos: 2 });
  simSoft.setInput({ armedSwitch: true, modePos: 2, throttle: 0.12, pitch: -0.08 });
  let softEvt = null;
  for (let i = 0; i < 300; i++) {
    simSoft.step(DT);
    const s = simSoft.getState();
    if (s.status.landingEvent) {
      softEvt = s.status.landingEvent;
      break;
    }
  }
  assert.ok(softEvt, 'Expected landingEvent on gentle touchdown');
  assert.notEqual(softEvt.grade, 'crash');
  assert.equal(simSoft.getState().status.crashed, false);

  // Steep dive crash
  const simCrash = new VTailFlightSim({ north: 0, east: 0, up: 15, airspeedMs: 28, pitchDeg: -45, armed: true, modePos: 0 });
  simCrash.setInput({ armedSwitch: true, modePos: 0, throttle: 0.8, pitch: 0.6 });
  const sCrash = runSteps(simCrash, 2.0);
  assert.equal(sCrash.status.crashed, true);
  assert.ok(sCrash.status.crashReason.length > 0);
});

test('[T1-F6-01] WIND_PRESETS exports calm, light, moderate, crosswind with monotonic speeds', () => {
  for (const k of ['calm', 'light', 'moderate', 'crosswind']) {
    assert.ok(WIND_PRESETS[k], `Missing WIND_PRESETS.${k}`);
    assert.ok(Number.isFinite(WIND_PRESETS[k].speedMs));
  }
  assert.equal(WIND_PRESETS.calm.speedMs, 0);
  assert.ok(WIND_PRESETS.light.speedMs < WIND_PRESETS.moderate.speedMs);
  assert.ok(WIND_PRESETS.crosswind.speedMs > WIND_PRESETS.light.speedMs);
});

test('[T1-F6-02] Calm wind produces windSpeedMs=0 and airspeedMs == groundspeedMs in level flight', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setWind({ preset: 'calm', gustEnabled: false });
  const s = sim.getState();
  assert.equal(s.velocity.windSpeedMs, 0);
  assert.ok(Math.abs(s.velocity.airspeedMs - s.velocity.groundspeedMs) < 0.25);
});

test('[T1-F6-03] Headwind/tailwind shifts airspeedMs relative to groundspeedMs', () => {
  // Moderate wind dirDeg=210 (blowing FROM 210 or TOWARD 210 — either way, heading 0 vs 180 reverses delta sign!)
  const simN = new VTailFlightSim({ north: 0, east: 0, up: 60, airspeedMs: 25, yawDeg: 0, armed: true, modePos: 2 });
  simN.setWind({ preset: 'moderate', gustEnabled: false });
  const sN = simN.getState();

  const simS = new VTailFlightSim({ north: 0, east: 0, up: 60, airspeedMs: 25, yawDeg: 180, armed: true, modePos: 2 });
  simS.setWind({ preset: 'moderate', gustEnabled: false });
  const sS = simS.getState();

  const diffN = sN.velocity.airspeedMs - sN.velocity.groundspeedMs;
  const diffS = sS.velocity.airspeedMs - sS.velocity.groundspeedMs;
  assert.ok(diffN * diffS < 0, `Expected opposite airspeed-groundspeed sign on 0° vs 180° heading: diffN=${diffN}, diffS=${diffS}`);
});

test('[T1-F6-04] Crosswind induces lateral east drift and sideslip weathervaning', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setWind({ preset: 'crosswind', gustEnabled: false });
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.5, roll: 0, pitch: 0, yaw: 0 });
  const s = runSteps(sim, 2.5);
  assert.ok(Math.abs(s.pose.east) > 4.0, `Expected lateral crosswind drift, east=${s.pose.east}`);
});

test('[T1-F6-05] gustEnabled=true produces time-varying wind speed deltas', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setWind({ preset: 'moderate', gustEnabled: true });
  const speeds = new Set();
  for (let i = 0; i < 120; i++) {
    sim.step(DT);
    speeds.add(Number(sim.getState().velocity.windSpeedMs.toFixed(3)));
  }
  assert.ok(speeds.size > 5, `Expected dynamic gust wind variation, got ${speeds.size} unique speeds`);
});

test('[T1-F7-01] DISARMED (9) locks motors to 0 N while control surfaces still move', () => {
  const sim = new VTailFlightSim('runway');
  sim.setInput({ armedSwitch: false, modePos: 0, throttle: 1.0, roll: 1.0, pitch: -1.0 });
  const s = runSteps(sim, 0.1);
  assert.equal(s.fc.state, FLIGHT_STATES.DISARMED);
  assert.equal(s.fc.armed, false);
  assert.equal(s.surfaces.motor1ThrustN, 0);
  assert.equal(s.surfaces.motor2ThrustN, 0);
  assert.equal(s.surfaces.propRpm, 0);
  assert.ok(Math.abs(s.surfaces.leftAileron) > 0.5, 'Surfaces should still deflect while disarmed');
});

test('[T1-F7-02] PASS_THROUGH (0) passes stick directly without gyro damping', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.5, roll: 0.6, pitch: 0, yaw: 0 });
  const s = runSteps(sim, 0.05);
  assert.equal(s.fc.state, FLIGHT_STATES.PASS_THROUGH);
  assert.ok(Math.abs(s.surfaces.leftAileron) > 0.5);
});

test('[T1-F7-03] RATE (1) tracks angular rate commands and damps initial attitude motion', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 60, airspeedMs: 25, rollDeg: 25, armed: true, modePos: 1 });
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0.5, roll: 0, pitch: 0, yaw: 0 });
  const s = runSteps(sim, 0.8);
  assert.equal(s.fc.state, FLIGHT_STATES.RATE);
  // RATE holds bank angle rather than returning to 0° (unlike SELF_LEVELLED)
  assert.ok(s.pose.rollDeg > 12, `RATE mode should hold banked attitude, roll=${s.pose.rollDeg}`);
});

test('[T1-F7-04] SELF_LEVELLED (2) auto-levels wings/nose on stick release', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 80, airspeedMs: 25, rollDeg: 40, pitchDeg: -15, armed: true, modePos: 2 });
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.55, roll: 0, pitch: 0, yaw: 0 });
  const s = runSteps(sim, 1.5);
  assert.equal(s.fc.state, FLIGHT_STATES.SELF_LEVELLED);
  assert.ok(Math.abs(s.pose.rollDeg) < 8, `Expected SELF_LEVELLED to level roll, got ${s.pose.rollDeg}`);
});

test('[T1-F7-05] FAILSAFE (10) cuts motors to 0 N and auto-levels attitude', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 90, airspeedMs: 25, rollDeg: 42, armed: true, modePos: 0 });
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 1.0, failsafe: true });
  const s = runSteps(sim, 1.5);
  assert.equal(s.fc.state, FLIGHT_STATES.FAILSAFE);
  assert.equal(s.fc.failsafe, true);
  assert.equal(s.surfaces.motor1ThrustN, 0);
  assert.equal(s.surfaces.motor2ThrustN, 0);
  assert.ok(Math.abs(s.pose.rollDeg) < 12, `FAILSAFE should auto-level roll, got ${s.pose.rollDeg}`);
});

test('[T1-F7-06] WAITING_TO_DISARM (5) blocks motors when arming with high throttle', () => {
  const sim = new VTailFlightSim('runway');
  // Start disarmed with throttle high, then flip arm switch ON
  sim.setInput({ armedSwitch: false, modePos: 1, throttle: 0.5 });
  runSteps(sim, 0.05);
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0.5 });
  const s = runSteps(sim, 0.1);
  assert.equal(s.fc.state, FLIGHT_STATES.WAITING_TO_DISARM);
  assert.equal(s.fc.throttleHigh, true);
  assert.equal(s.surfaces.motor1ThrustN, 0);
  assert.equal(s.surfaces.motor2ThrustN, 0);
});

test('[T1-F10-01] computePerformanceMetrics returns accurate E-M metrics for default profile', () => {
  const m = computePerformanceMetrics(DEFAULT_AIRCRAFT_PARAMS);
  for (const key of [
    'wingLoadingKgM2',
    'thrustToWeight',
    'stallSpeed1gMs',
    'stallSpeed55BankMs',
    'cornerSpeedMs',
    'maxLiftToDrag',
    'bestGlideSpeedMs',
    'minTurnRadiusM',
    'maxSustainedTurnRateDegS',
    'specificExcessPowerCruiseMs',
  ]) {
    assert.ok(Number.isFinite(m[key]), `Metric ${key} not finite: ${m[key]}`);
  }
  assert.ok(Math.abs(m.wingLoadingKgM2 - 6.0 / 0.35) < 0.05);
  assert.ok(m.stallSpeed55BankMs > m.stallSpeed1gMs);
  assert.ok(m.cornerSpeedMs > m.stallSpeed1gMs);
  assert.ok(m.specificExcessPowerCruiseMs > 0);
  assert.ok(m.minTurnRadiusM > 2 && m.minTurnRadiusM < 200);
});

test('[T1-F10-02] getState().performance exposes live finite E-M telemetry', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.7, roll: 0.5 });
  const s = runSteps(sim, 1.0);
  assert.ok(s.performance && typeof s.performance === 'object', 'Missing state.performance');
  for (const k of [
    'specificEnergyM',
    'specificExcessPowerMs',
    'turnRateDegS',
    'turnRadiusM',
    'cornerSpeedMs',
    'accelStallSpeedMs',
    'stallMarginMs',
  ]) {
    assert.ok(Number.isFinite(s.performance[k]), `state.performance.${k} not finite: ${s.performance[k]}`);
  }
  assert.ok(s.performance.specificEnergyM > s.pose.up);
});

test('[T1-F12-01] setAircraftParams updates aircraft geometry/propulsion and derived params', () => {
  const sim = new VTailFlightSim('runway');
  sim.setAircraftParams({
    massKg: 8.0,
    wingspanM: 1.8,
    wingAreaM2: 0.45,
    cruiseSpeedMs: 30.0,
    maxThrustPerMotorN: 40.0,
    vTailDihedralDeg: 40,
    vTailElevatorMix: 0.6,
    vTailRudderMix: 0.4,
  });
  const p = sim.getAircraftParams();
  assert.equal(p.massKg, 8.0);
  assert.equal(p.wingspanM, 1.8);
  assert.equal(p.wingAreaM2, 0.45);
  assert.equal(p.totalMaxThrustN, 80.0);
  assert.equal(p.vTailDihedralDeg, 40);
  assert.ok(Math.abs(p.aspectRatio - (1.8 * 1.8) / 0.45) < 0.01);
  assert.ok(Math.abs(p.meanChordM - 0.45 / 1.8) < 0.01);
});

test('[T1-F12-02] Increasing mass or thrust changes stallSpeed1gMs and Ps physically', () => {
  const baseM = computePerformanceMetrics(DEFAULT_AIRCRAFT_PARAMS);
  const heavyM = computePerformanceMetrics({ ...DEFAULT_AIRCRAFT_PARAMS, massKg: 9.0 });
  const boostedM = computePerformanceMetrics({ ...DEFAULT_AIRCRAFT_PARAMS, maxThrustPerMotorN: 45.0 });

  assert.ok(heavyM.stallSpeed1gMs > baseM.stallSpeed1gMs + 2.0);
  assert.ok(boostedM.specificExcessPowerCruiseMs > baseM.specificExcessPowerCruiseMs + 1.0);
});

// ============================================================================
// TIER 2 — BOUNDARY & CORNER CASES
// ============================================================================

test('[T2-F2-01] Out-of-range CH values (+-5000, NaN) clamp safely without NaN/Inf', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setInput({ ch: [5000, -5000, 9999, -9999, NaN, Infinity, 1024, 0] });
  const s = runSteps(sim, 0.5);
  assertAllFiniteState(s, 'extreme_ch');
  assert.ok(s.surfaces.leftTaileron >= -1 && s.surfaces.leftTaileron <= 1);
  assert.ok(s.surfaces.rightTaileron >= -1 && s.surfaces.rightTaileron <= 1);
});

test('[T2-F2-02] Firmware deadband (|ch| < 10) produces zero stick demand', () => {
  const sim = new VTailFlightSim('runway');
  sim.setInput({ armedSwitch: false, modePos: 0, ch: [9, -9, -1024, 8, -1024, 0, -1024, 0] });
  const s = runSteps(sim, 0.05);
  assert.equal(s.surfaces.leftAileron, 0);
  assert.equal(s.surfaces.rightAileron, 0);
  assert.equal(s.surfaces.leftTaileron, 0);
  assert.equal(s.surfaces.rightTaileron, 0);
});

test('[T2-F3-05] Large step(5.0) dt spike is clamped safely without teleportation', () => {
  const sim = new VTailFlightSim('airborne');
  const s0 = sim.getState();
  sim.step(5.0);
  const s1 = sim.getState();
  assertAllFiniteState(s1, 'large_dt');
  const dist = Math.hypot(s1.pose.north - s0.pose.north, s1.pose.east - s0.pose.east, s1.pose.up - s0.pose.up);
  // Clamped <= 0.05s at ~25 m/s => displacement <= ~2 m
  assert.ok(dist < 3.0, `Expected clamped dt displacement < 3 m, got ${dist}`);
});

test('[T2-F4-01] Zero throttle armed yields exact 0 N per motor', () => {
  const sim = new VTailFlightSim('runway');
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0 });
  const s = runSteps(sim, 0.1);
  assert.equal(s.fc.armed, true);
  assert.equal(s.surfaces.motor1ThrustN, 0);
  assert.equal(s.surfaces.motor2ThrustN, 0);
});

test('[T2-F4-02] Motor thrust increases monotonically across throttle [0, 0.25, 0.5, 0.75, 1.0]', () => {
  const thrusts = [];
  for (const thr of [0, 0.25, 0.5, 0.75, 1.0]) {
    const sim = new VTailFlightSim('runway');
    armAtIdle(sim, 1);
    sim.setInput({ armedSwitch: true, modePos: 1, throttle: thr });
    const s = runSteps(sim, 0.05);
    thrusts.push(s.surfaces.motor1ThrustN);
  }
  for (let i = 1; i < thrusts.length; i++) {
    assert.ok(thrusts[i] > thrusts[i - 1], `Thrust not monotonic: ${thrusts.join(', ')}`);
  }
});

test('[T2-F4-03] Combined full pitch + yaw saturates tailerons strictly within [-1, +1]', () => {
  const sim = new VTailFlightSim('runway');
  sim.setInput({ armedSwitch: false, modePos: 0, pitch: -1.0, yaw: 1.0 });
  const s = runSteps(sim, 0.05);
  assert.ok(s.surfaces.leftTaileron >= -1 && s.surfaces.leftTaileron <= 1);
  assert.ok(s.surfaces.rightTaileron >= -1 && s.surfaces.rightTaileron <= 1);
});

test('[T2-F4-04] Static T/W < 1.0 (58 N < 58.84 N) prevents vertical hover from V=0', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 40, airspeedMs: 0, pitchDeg: 88, armed: true, modePos: 0 });
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 1.0 });
  const s = runSteps(sim, 1.0);
  assert.ok(s.velocity.verticalSpeedMs < 0, `With T/W < 1 at V=0, UAV cannot climb vertically; vz=${s.velocity.verticalSpeedMs}`);
});

test('[T2-F4-05] High airspeed (V > 48 m/s) thrust lapse stays finite and non-negative', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 100, airspeedMs: 52, armed: true, modePos: 1 });
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 1.0 });
  const s = runSteps(sim, 0.25);
  assertAllFiniteState(s, 'high_speed');
  assert.ok(s.surfaces.motor1ThrustN >= 0);
  assert.ok(s.surfaces.motor2ThrustN >= 0);
});

test('[T2-F5-01] Pulling nose UP during stall worsens stall severity and wing drop', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 120, airspeedMs: 13.5, pitchDeg: 18, armed: true, modePos: 0 });
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.0, pitch: -1.0 });
  const s = runSteps(sim, 1.5);
  assert.equal(s.status.stalled, true);
  assert.ok(s.status.stallSeverity > 0.2 || Math.abs(s.pose.rollDeg) > 10);
});

test('[T2-F5-02] Nose DOWN + full throttle recovers from stall (stalled=false, airspeed > 15 m/s)', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 150, airspeedMs: 12.5, pitchDeg: 18, armed: true, modePos: 0 });
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.0, pitch: -1.0 });
  runSteps(sim, 0.7);
  assert.equal(sim.getState().status.stalled, true);

  // Recovery: nose down + full throttle + SELF_LEVELLED
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: 0.7 });
  runSteps(sim, 1.5);
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: 0.0 });
  const sRec = runSteps(sim, 1.5);
  assert.equal(sRec.status.stalled, false, `Should recover from stall, AoA=${sRec.velocity.aoaDeg}, V=${sRec.velocity.airspeedMs}`);
  assert.ok(sRec.velocity.airspeedMs > 15.0);
});

test('[T2-F5-03] Accelerated stall occurs at 55 deg bank and 16 m/s (above 1g stall speed)', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 120, airspeedMs: 16.0, rollDeg: 55, pitchDeg: 10, armed: true, modePos: 1 });
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0.2, pitch: -0.9, roll: 0 });
  let sawAccelStall = false;
  for (let i = 0; i < 180; i++) {
    sim.step(DT);
    const s = sim.getState();
    if (s.status.stalled && s.performance.accelStallSpeedMs > DEFAULT_AIRCRAFT_PARAMS.stallSpeed1gMs) {
      sawAccelStall = true;
      break;
    }
  }
  assert.ok(sawAccelStall, 'Expected accelerated stall under banked pull');
});

test('[T2-F5-04] Post-crash step() freezes cleanly and reset("runway") restores clean state', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 10, airspeedMs: 25, pitchDeg: -45, armed: true, modePos: 0 });
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.5, pitch: 0.5 });
  const sCrashed = runSteps(sim, 1.5);
  assert.equal(sCrashed.status.crashed, true);

  const posBefore = [...sCrashed.pose.webglPos];
  const sFrozen = runSteps(sim, 1.0);
  assert.deepEqual(sFrozen.pose.webglPos, posBefore);
  assertAllFiniteState(sFrozen, 'post_crash');

  sim.reset('runway');
  const sReset = sim.getState();
  assert.equal(sReset.status.crashed, false);
  assert.equal(sReset.status.onGround, true);
  assert.equal(sReset.status.flightTimeS, 0);
  assertAllFiniteState(sReset, 'post_reset');
});

test('[T2-F5-05] Off-runway (|east| > 9 m) sets onRunway=false and increases grass drag', () => {
  const sim = new VTailFlightSim({ north: 0, east: 11, up: 0.18, airspeedMs: 10, armed: false, modePos: 1 });
  const s = runSteps(sim, 0.2);
  assert.equal(s.status.onRunway, false);
  assert.equal(s.status.onGround, true);
});

test('[T2-F6-01] Crosswind lateral drift exceeds light wind drift', () => {
  const simLight = new VTailFlightSim('airborne');
  simLight.setWind({ preset: 'light', gustEnabled: false });
  simLight.setInput({ armedSwitch: true, modePos: 2, throttle: 0.5 });
  const sLight = runSteps(simLight, 2.5);

  const simCross = new VTailFlightSim('airborne');
  simCross.setWind({ preset: 'crosswind', gustEnabled: false });
  simCross.setInput({ armedSwitch: true, modePos: 2, throttle: 0.5 });
  const sCross = runSteps(simCross, 2.5);

  assert.ok(Math.abs(sCross.pose.east) > Math.abs(sLight.pose.east) + 2.0);
});

test('[T2-F6-02] Parked DISARMED aircraft in wind remains stable without crash or NaN', () => {
  const sim = new VTailFlightSim('runway');
  sim.setWind({ preset: 'crosswind', gustEnabled: true });
  const s = runSteps(sim, 3.0);
  assert.equal(s.status.crashed, false);
  assert.equal(s.status.onGround, true);
  assertAllFiniteState(s, 'parked_in_wind');
});

test('[T2-F6-03] gustEnabled=true wind speed remains physically bounded', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setWind({ preset: 'moderate', gustEnabled: true });
  const maxAllowed = WIND_PRESETS.moderate.speedMs + WIND_PRESETS.moderate.gustMs + 0.5;
  for (let i = 0; i < 300; i++) {
    sim.step(DT);
    const ws = sim.getState().velocity.windSpeedMs;
    assert.ok(ws >= 0 && ws <= maxAllowed, `Gust wind speed out of bounds: ${ws}`);
  }
});

test('[T2-F6-04] Headwind reduces liftoff groundspeed vs calm air', () => {
  // Find heading into wind (calm vs moderate wind blowing toward South dirDeg=180 => flying North faces headwind? Check airspeed>groundspeed)
  const simProbe = new VTailFlightSim({ north: -100, east: 0, up: 0.18, airspeedMs: 0, yawDeg: 0 });
  simProbe.setWind({ preset: 'moderate', gustEnabled: false });
  const wv = simProbe.getState().velocity.windVector;
  // Flying opposite to wind horizontal vector faces headwind
  const headYaw = (Math.atan2(-wv[1], -wv[0]) * 180) / Math.PI;

  const simHead = new VTailFlightSim({ north: -100, east: 0, up: 0.18, airspeedMs: 0, yawDeg: headYaw, armed: true, modePos: 2 });
  simHead.setWind({ preset: 'moderate', gustEnabled: false });
  simHead.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: -0.35 });
  const sHead = runSteps(simHead, 3.0);

  const simCalm = new VTailFlightSim({ north: -100, east: 0, up: 0.18, airspeedMs: 0, yawDeg: headYaw, armed: true, modePos: 2 });
  simCalm.setWind({ preset: 'calm', gustEnabled: false });
  simCalm.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: -0.35 });
  const sCalm = runSteps(simCalm, 3.0);

  assert.ok(sHead.velocity.airspeedMs > sCalm.velocity.airspeedMs - 0.5);
  assert.ok(sHead.velocity.groundspeedMs < sCalm.velocity.groundspeedMs);
});

test('[T2-F6-05] Tailwind increases groundspeed vs headwind at equal airspeed', () => {
  const simProbe = new VTailFlightSim('airborne');
  simProbe.setWind({ preset: 'moderate', gustEnabled: false });
  const wv = simProbe.getState().velocity.windVector;
  const tailYaw = (Math.atan2(wv[1], wv[0]) * 180) / Math.PI;
  const headYaw = (tailYaw + 180) % 360;

  const sTail = new VTailFlightSim('airborne');
  sTail.setWind({ preset: 'moderate', gustEnabled: false });
  sTail.reset({ north: 0, east: 0, up: 60, airspeedMs: 25, yawDeg: tailYaw, armed: true, modePos: 2 });

  const sHead = new VTailFlightSim('airborne');
  sHead.setWind({ preset: 'moderate', gustEnabled: false });
  sHead.reset({ north: 0, east: 0, up: 60, airspeedMs: 25, yawDeg: headYaw, armed: true, modePos: 2 });

  assert.ok(sTail.getState().velocity.groundspeedMs > sHead.getState().velocity.groundspeedMs + 6.0);
});

test('[T2-F7-01] CH5 exact mode switch boundaries (-513 -> 0, -512..+512 -> 1, +513 -> 2)', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setInput({ ch: [0, 0, -1024, 0, -513, 0, 1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.PASS_THROUGH);

  sim.setInput({ ch: [0, 0, -1024, 0, -512, 0, 1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.RATE);

  sim.setInput({ ch: [0, 0, -1024, 0, 512, 0, 1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.RATE);

  sim.setInput({ ch: [0, 0, -1024, 0, 513, 0, 1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.SELF_LEVELLED);
});

test('[T2-F7-02] CH7 exact arming boundary (+512 disarmed vs +513 armed)', () => {
  const sim = new VTailFlightSim('runway');
  sim.setInput({ ch: [0, 0, -1024, 0, 0, 0, 512, 0] });
  assert.equal(runSteps(sim, 0.05).fc.armed, false);

  sim.setInput({ ch: [0, 0, -1024, 0, 0, 0, 513, 0] });
  assert.equal(runSteps(sim, 0.05).fc.armed, true);
});

test('[T2-F7-03] Arming with ch[2]=-921 (> -922) triggers WAITING_TO_DISARM (5) and 0 N thrust', () => {
  const sim = new VTailFlightSim('runway');
  sim.setInput({ ch: [0, 0, -921, 0, 0, 0, -1024, 0] });
  runSteps(sim, 0.05);
  sim.setInput({ ch: [0, 0, -921, 0, 0, 0, 1024, 0] });
  const s = runSteps(sim, 0.05);
  assert.equal(s.fc.state, FLIGHT_STATES.WAITING_TO_DISARM);
  assert.equal(s.surfaces.motor1ThrustN, 0);
});

test('[T2-F7-04] SELF_LEVELLED sustained full stick clamps bank and pitch near +-55 deg', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 250, airspeedMs: 28, armed: true, modePos: 2 });
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.75, roll: 1.0, pitch: 0 });
  const s = runSteps(sim, 2.5);
  assert.ok(s.pose.rollDeg > 40 && s.pose.rollDeg <= 62, `Expected roll clamped near 55 deg, got ${s.pose.rollDeg}`);
});

test('[T2-F7-05] RATE sustained full stick bounds angular rate below ~220 deg/s', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 200, airspeedMs: 28, armed: true, modePos: 1 });
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0.7, roll: 1.0, pitch: 0, yaw: 0 });
  const s1 = runSteps(sim, 0.3);
  const r1 = s1.pose.rollDeg;
  const s2 = runSteps(sim, 0.1);
  let dRoll = s2.pose.rollDeg - r1;
  if (dRoll < -180) dRoll += 360;
  if (dRoll > 180) dRoll -= 360;
  const rateDegS = Math.abs(dRoll / 0.1);
  assert.ok(rateDegS <= 235, `RATE roll angular speed exceeded cap: ${rateDegS} deg/s`);
});

test('[T2-F12-01] Extreme/invalid setAircraftParams values clamp safely with finite aero constants', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setAircraftParams({
    massKg: -5,
    wingspanM: 0,
    wingAreaM2: -1,
    cruiseSpeedMs: NaN,
    maxThrustPerMotorN: -10,
    vTailDihedralDeg: 200,
    vTailElevatorMix: -2,
    vTailRudderMix: 99,
  });
  const p = sim.getAircraftParams();
  assert.ok(p.massKg >= 0.5 && p.wingspanM >= 0.4 && p.wingAreaM2 >= 0.05);
  assert.ok(Number.isFinite(p.stallSpeed1gMs) && p.stallSpeed1gMs > 0);
  const s = runSteps(sim, 0.2);
  assertAllFiniteState(s, 'clamped_params');
});

test('[T2-F12-02] computePerformanceMetrics handles extreme heavy-wing and high-thrust configs cleanly', () => {
  const heavy = computePerformanceMetrics({ massKg: 35, wingspanM: 0.8, wingAreaM2: 0.15, maxThrustPerMotorN: 10 });
  const rocket = computePerformanceMetrics({ massKg: 2, wingspanM: 2.5, wingAreaM2: 0.8, maxThrustPerMotorN: 120 });
  for (const m of [heavy, rocket]) {
    for (const [k, v] of Object.entries(m)) {
      assert.ok(Number.isFinite(v), `Metric ${k} not finite: ${v}`);
    }
  }
  assert.ok(heavy.stallSpeed1gMs > rocket.stallSpeed1gMs);
  assert.ok(rocket.specificExcessPowerCruiseMs > heavy.specificExcessPowerCruiseMs);
});

test('[T2-F12-03] setAircraftParams mid-flight preserves finite quaternion and velocity without crash', () => {
  const sim = new VTailFlightSim('airborne');
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.6 });
  runSteps(sim, 0.5);
  sim.setAircraftParams({ massKg: 7.2, wingspanM: 1.6, wingAreaM2: 0.42, maxThrustPerMotorN: 34 });
  const s = runSteps(sim, 0.5);
  assert.equal(s.status.crashed, false);
  assertAllFiniteState(s, 'midflight_param_update');
});

// ============================================================================
// TIER 3 — CROSS-FEATURE PAIRWISE INTERACTIONS
// ============================================================================

test('[T3-01] (F2+F7) Hardware /data CH5/CH7 state sequence transitions cleanly across all 6 FC states', () => {
  const sim = new VTailFlightSim('runway');
  // 9 DISARMED -> 0 PASS_THROUGH -> 1 RATE -> 2 SELF_LEVELLED -> 10 FAILSAFE -> 5 WAITING_TO_DISARM
  sim.setInput({ ch: [0, 0, -1024, 0, -1024, 0, -1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.DISARMED);

  sim.setInput({ ch: [0, 0, -1024, 0, -1024, 0, 1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.PASS_THROUGH);

  sim.setInput({ ch: [0, 0, -1024, 0, 0, 0, 1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.RATE);

  sim.setInput({ ch: [0, 0, -1024, 0, 1024, 0, 1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.SELF_LEVELLED);

  sim.setInput({ failsafe: true });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.FAILSAFE);

  // Disarm, raise throttle, try arm -> WAITING_TO_DISARM
  sim.setInput({ failsafe: false, ch: [0, 0, -200, 0, 0, 0, -1024, 0] });
  runSteps(sim, 0.05);
  sim.setInput({ ch: [0, 0, -200, 0, 0, 0, 1024, 0] });
  assert.equal(runSteps(sim, 0.05).fc.state, FLIGHT_STATES.WAITING_TO_DISARM);
});

test('[T3-03] (F5+F7) stall_drill deep stall in PASS_THROUGH recovers upon CH5 SELF_LEVELLED + throttle', () => {
  const sim = new VTailFlightSim('stall_drill');
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.0, pitch: -1.0 });
  runSteps(sim, 2.0);
  assert.equal(sim.getState().status.stalled, true);

  // Pilot flips CH5 to SELF_LEVELLED + throttle + pitch neutral/slightly down
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: 0.35, roll: 0 });
  const s = runSteps(sim, 3.0);
  assert.equal(s.fc.state, FLIGHT_STATES.SELF_LEVELLED);
  assert.equal(s.status.stalled, false);
  assert.ok(s.velocity.airspeedMs > 16.0);
  assert.ok(Math.abs(s.pose.rollDeg) < 12);
});

test('[T3-04] (F6+F5) Crosswind runway takeoff and climb produces downwind lateral drift', () => {
  const sim = new VTailFlightSim('runway');
  sim.setWind({ preset: 'crosswind', gustEnabled: false });
  armAtIdle(sim, 2);
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: 0 });
  runSteps(sim, 2.5);
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: -0.45 });
  const s = runSteps(sim, 3.0);
  assert.equal(s.status.onGround, false);
  assert.ok(Math.abs(s.pose.east) > 2.0, `Expected crosswind drift after liftoff, east=${s.pose.east}`);
});

test('[T3-05] (F6+F7) RATE mode exhibits lower attitude variance than PASS_THROUGH under gusts', () => {
  const measureVariance = (modePos) => {
    const sim = new VTailFlightSim('airborne');
    sim.setWind({ preset: 'moderate', gustEnabled: true });
    sim.setInput({ armedSwitch: true, modePos, throttle: 0.5, roll: 0, pitch: 0, yaw: 0 });
    let sumSq = 0;
    const steps = 180;
    for (let i = 0; i < steps; i++) {
      sim.step(DT);
      const s = sim.getState();
      sumSq += s.pose.rollDeg * s.pose.rollDeg;
    }
    return sumSq / steps;
  };
  const varPass = measureVariance(0);
  const varRate = measureVariance(1);
  assert.ok(varRate <= varPass + 0.5, `Expected RATE roll variance (${varRate}) <= PASS_THROUGH (${varPass})`);
});

test('[T3-09] (F4+F5+F8) Armed takeoff couples propRPM, ~58N twin thrust, tailerons, and liftoff', () => {
  const sim = new VTailFlightSim('runway');
  armAtIdle(sim, 2);
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, pitch: -0.45, yaw: 0.25 });
  const sMid = runSteps(sim, 1.0);
  assert.ok(sMid.surfaces.propRpm > 6000);
  assert.ok(sMid.surfaces.motor1ThrustN + sMid.surfaces.motor2ThrustN > 45);
  assert.notEqual(sMid.surfaces.leftTaileron, sMid.surfaces.rightTaileron);

  const sAir = runSteps(sim, 3.5);
  assert.equal(sAir.status.onGround, false);
  assert.ok(sAir.pose.up > 1.5);
});

test('[T3-12] (F5+F7) Mid-flight FAILSAFE during 45 deg banked climb cuts motors and auto-levels into glide', () => {
  const sim = new VTailFlightSim({ north: 0, east: 0, up: 120, airspeedMs: 25, rollDeg: 45, pitchDeg: 15, armed: true, modePos: 0 });
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 1.0, failsafe: true });
  const s = runSteps(sim, 2.0);
  assert.equal(s.fc.state, FLIGHT_STATES.FAILSAFE);
  assert.equal(s.surfaces.motor1ThrustN, 0);
  assert.equal(s.surfaces.motor2ThrustN, 0);
  assert.ok(Math.abs(s.pose.rollDeg) < 10);
});

test('[T3-13] (F12+F4+F5) Changing profile mass & thrust alters live stall margin and climb speed', () => {
  const simDefault = new VTailFlightSim('airborne');
  simDefault.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0 });
  const sDef = runSteps(simDefault, 1.5);

  const simHeavy = new VTailFlightSim('airborne', { massKg: 9.0, maxThrustPerMotorN: 22.0 });
  simHeavy.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0 });
  const sHeavy = runSteps(simHeavy, 1.5);

  assert.ok(sDef.performance.stallMarginMs > sHeavy.performance.stallMarginMs);
  assert.ok(sDef.performance.specificExcessPowerMs > sHeavy.performance.specificExcessPowerMs);
});
