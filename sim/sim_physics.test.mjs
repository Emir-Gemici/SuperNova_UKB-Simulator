import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_AIRCRAFT_PARAMS,
  AIRCRAFT_PARAMS,
  FLIGHT_STATES,
  WIND_PRESETS,
  computePerformanceMetrics,
  VTailFlightSim,
} from './sim_physics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DT = 1 / 60;

function stepFrames(sim, frames, dt = DT) {
  for (let i = 0; i < frames; i++) {
    sim.step(dt);
  }
}

function assertAllFinite(obj, prefix = 'state') {
  if (typeof obj === 'number') {
    assert.ok(Number.isFinite(obj), `${prefix} should be finite, got ${obj}`);
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, idx) => assertAllFinite(v, `${prefix}[${idx}]`));
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || typeof v === 'string' || typeof v === 'boolean') continue;
      assertAllFinite(v, `${prefix}.${k}`);
    }
  }
}

function signedYawDiffDeg(toDeg, fromDeg) {
  let d = (toDeg - fromDeg) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

function bodyRatesDegSFromPose(posePrev, poseNext, dt) {
  const d1 = [-posePrev.upVec[0], -posePrev.upVec[1], -posePrev.upVec[2]];
  const d2 = [-poseNext.upVec[0], -poseNext.upVec[1], -poseNext.upVec[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const pRad = (0.5 * (dot(d1, poseNext.right) - dot(posePrev.right, d2))) / dt;
  const qRad = (0.5 * (dot(posePrev.forward, d2) - dot(d1, poseNext.forward))) / dt;
  const rRad = (0.5 * (dot(posePrev.right, poseNext.forward) - dot(posePrev.forward, poseNext.right))) / dt;
  const rad2deg = 180 / Math.PI;
  return { rollDegS: pRad * rad2deg, pitchDegS: qRad * rad2deg, yawDegS: rRad * rad2deg };
}

describe('Suite 1: Zero-DOM Purity & Contract Shape', () => {
  it('sim_physics.js contains zero DOM or browser global dependencies', () => {
    const src = fs.readFileSync(path.join(__dirname, 'sim_physics.js'), 'utf8');
    const forbidden = /\b(window|document|navigator|HTMLElement|WebGL2RenderingContext)\b/;
    assert.equal(forbidden.test(src), false, 'sim_physics.js must not reference DOM globals');
  });

  it('exports exact DEFAULT_AIRCRAFT_PARAMS, AIRCRAFT_PARAMS, FLIGHT_STATES, WIND_PRESETS, and getState() schema', () => {
    assert.strictEqual(AIRCRAFT_PARAMS, DEFAULT_AIRCRAFT_PARAMS);
    const requiredParams = [
      'massKg', 'wingspanM', 'wingAreaM2', 'meanChordM', 'aspectRatio',
      'cruiseSpeedMs', 'maxThrustPerMotorN', 'totalMaxThrustN',
      'vTailDihedralDeg', 'vTailElevatorMix', 'vTailRudderMix', 'vTailMix', 'stallSpeed1gMs',
      'cl0', 'clAlpha', 'clMax', 'stallAlphaDeg', 'cd0', 'oswaldE',
    ];
    for (const key of requiredParams) {
      assert.ok(key in DEFAULT_AIRCRAFT_PARAMS, `DEFAULT_AIRCRAFT_PARAMS missing ${key}`);
    }
    assert.equal(AIRCRAFT_PARAMS.massKg, 6.0);
    assert.equal(AIRCRAFT_PARAMS.wingspanM, 1.4);
    assert.equal(AIRCRAFT_PARAMS.wingAreaM2, 0.35);
    assert.equal(AIRCRAFT_PARAMS.cruiseSpeedMs, 25.0);
    assert.equal(AIRCRAFT_PARAMS.maxThrustPerMotorN, 29.0);
    assert.equal(AIRCRAFT_PARAMS.totalMaxThrustN, 58.0);
    assert.equal(AIRCRAFT_PARAMS.vTailDihedralDeg, 45);
    assert.equal(AIRCRAFT_PARAMS.vTailElevatorMix, 0.5);
    assert.equal(AIRCRAFT_PARAMS.vTailRudderMix, 0.5);
    assert.deepEqual(AIRCRAFT_PARAMS.vTailMix, { elevator: 0.5, rudder: 0.5 });

    assert.deepEqual(FLIGHT_STATES, {
      PASS_THROUGH: 0,
      RATE: 1,
      SELF_LEVELLED: 2,
      WAITING_TO_DISARM: 5,
      DISARMED: 9,
      FAILSAFE: 10,
    });

    assert.deepEqual(Object.keys(WIND_PRESETS).sort(), ['calm', 'crosswind', 'light', 'moderate']);

    const sim = new VTailFlightSim('runway');
    const s = sim.getState();
    for (const group of ['pose', 'velocity', 'performance', 'surfaces', 'fc', 'status']) {
      assert.ok(s[group] && typeof s[group] === 'object', `missing ${group}`);
    }
    assertAllFinite(s);
    assert.equal(s.pose.north, -100);
    assert.equal(s.pose.east, 0);
    assert.equal(s.pose.up, 0.18);
    assert.equal(s.status.onGround, true);
    assert.equal(s.status.onRunway, true);
    assert.equal(s.status.crashed, false);
    assert.equal(s.status.landingEvent, null);
    assert.ok(s.status.distanceFromPilotM > 0);
    assert.equal(s.status.headingTowardPilot, false);
  });

  it('supports all 6 named presets and computes LOS pilot distance & headingTowardPilot accurately', () => {
    for (const preset of ['runway', 'airborne', 'los_fig8', 'stall_drill', 'approach', 'combat_lock']) {
      const sim = new VTailFlightSim(preset);
      assertAllFinite(sim.getState());
    }

    // Aircraft south-east of pilot (-110, -28) heading north-west directly toward pilot
    const simToward = new VTailFlightSim({
      north: -160, east: 22, up: 30, airspeedMs: 22, yawDeg: 315, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1,
    });
    const stToward = simToward.getState();
    assert.equal(stToward.status.headingTowardPilot, true);
    const expectedDist = Math.hypot(-160 - (-110), 22 - (-28), 30 - 1.7);
    assert.ok(Math.abs(stToward.status.distanceFromPilotM - expectedDist) < 1e-6);

    // Aircraft heading away from pilot
    const simAway = new VTailFlightSim({
      north: -160, east: 22, up: 30, airspeedMs: 22, yawDeg: 135, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1,
    });
    assert.equal(simAway.getState().status.headingTowardPilot, false);

    // Groundspeed <= 5 m/s -> headingTowardPilot must be false
    const simSlow = new VTailFlightSim({
      north: -160, east: 22, up: 30, airspeedMs: 3, yawDeg: 315, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1,
    });
    assert.equal(simSlow.getState().status.headingTowardPilot, false);
  });

  it('ignores non-finite or <= 0 dt and clamps dt > 0.05 cleanly', () => {
    const sim = new VTailFlightSim('airborne');
    const s0 = sim.getState();
    sim.step(0);
    sim.step(-0.1);
    sim.step(Number.NaN);
    sim.step(Number.POSITIVE_INFINITY);
    assert.deepEqual(sim.getState(), s0);

    sim.step(5.0);
    assert.ok(Math.abs(sim.getState().status.flightTimeS - 0.05) < 1e-6);
  });
});

describe('Suite 2: Level Cruise Equilibrium', () => {
  it('maintains ~25 m/s cruise speed and ~2.85 deg AoA over 5 seconds in calm air', () => {
    const sim = new VTailFlightSim('airborne');
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ armedSwitch: true, modePos: 1, throttle: sim.getTrimThrottle(25), roll: 0, pitch: 0, yaw: 0 });
    stepFrames(sim, 300);
    const s = sim.getState();
    assert.ok(s.velocity.airspeedMs >= 24.0 && s.velocity.airspeedMs <= 26.0, `airspeed=${s.velocity.airspeedMs}`);
    assert.ok(s.velocity.aoaDeg >= 2.3 && s.velocity.aoaDeg <= 3.4, `aoa=${s.velocity.aoaDeg}`);
    assert.ok(Math.abs(s.velocity.verticalSpeedMs) < 0.5, `vz=${s.velocity.verticalSpeedMs}`);
    assert.ok(Math.abs(s.pose.rollDeg) < 1.0, `roll=${s.pose.rollDeg}`);
    assert.ok(s.pose.up >= 57 && s.pose.up <= 63, `up=${s.pose.up}`);
  });
});

describe('Suite 3: Runway Takeoff Rotation & Liftoff', () => {
  it('accelerates on runway, lifts off cleanly on nose-up rotation, and climbs', () => {
    const sim = new VTailFlightSim('runway');
    sim.setWind({ preset: 'calm', gustEnabled: false });
    // Arm with low throttle first (PlainFlightController safety interlock), then advance to full throttle
    sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0, pitch: 0, roll: 0, yaw: 0 });
    sim.step(DT);
    sim.setInput({ throttle: 1.0 });

    let liftoffAirspeed = null;
    let rotated = false;
    let postLiftoffFrames = 0;

    for (let i = 0; i < 360; i++) {
      sim.step(DT);
      const s = sim.getState();
      if (s.velocity.airspeedMs < 14.0 && !rotated) {
        assert.equal(s.status.onGround, true, `should stay onGround below 14 m/s (v=${s.velocity.airspeedMs})`);
      }
      if (!rotated && s.velocity.airspeedMs >= 15.5) {
        rotated = true;
        sim.setInput({ pitch: -0.45 });
      }
      if (liftoffAirspeed === null && !s.status.onGround && s.pose.up > 0.5) {
        liftoffAirspeed = s.velocity.airspeedMs;
        // Neutralize pitch rate slightly after rotation so climb stays steady
        sim.setInput({ pitch: -0.05 });
      }
      if (liftoffAirspeed !== null) {
        postLiftoffFrames++;
        if (postLiftoffFrames === 90) break;
      }
    }

    assert.ok(liftoffAirspeed !== null, 'aircraft should lift off within 6s');
    assert.ok(liftoffAirspeed >= 15.5 && liftoffAirspeed <= 20.5, `liftoffAirspeed=${liftoffAirspeed}`);
    const sEnd = sim.getState();
    assert.ok(sEnd.pose.up > 3.0, `up=${sEnd.pose.up}`);
    assert.ok(sEnd.velocity.verticalSpeedMs > 1.0, `vz=${sEnd.velocity.verticalSpeedMs}`);
  });
});

describe('Suite 4: Stall, Wing Drop, Deepening & Recovery', () => {
  it('stalls with wing drop, worsens with nose-up input, and recovers with nose-down + throttle', () => {
    const sim = new VTailFlightSim('stall_drill');
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0, pitch: -0.8, roll: 0, yaw: 0 });

    let onsetState = null;
    for (let i = 0; i < 180; i++) {
      sim.step(DT);
      const s = sim.getState();
      if (
        s.status.stalled &&
        s.velocity.airspeedMs < AIRCRAFT_PARAMS.stallSpeed1gMs &&
        s.status.stallSeverity > 0.2 &&
        Math.abs(s.pose.rollDeg) > 5
      ) {
        onsetState = s;
        break;
      }
    }
    assert.ok(onsetState !== null, 'stall onset with severity > 0.2 and wing drop should occur');
    assert.equal(onsetState.status.stalled, true);
    assert.ok(onsetState.velocity.aoaDeg > 15.0 || onsetState.velocity.airspeedMs < 14.64);
    assert.ok(onsetState.status.wingDropDir !== 0);

    // Deepen stall by continuing to pull nose up with 0 throttle
    sim.setInput({ pitch: -1.0, throttle: 0 });
    stepFrames(sim, 48); // 0.8 s
    const deep = sim.getState();
    assert.equal(deep.status.stalled, true);
    assert.ok(deep.velocity.verticalSpeedMs < -2.5, `deepening vz=${deep.velocity.verticalSpeedMs}`);

    // Recover: nose down + full throttle, then level wings/flight path
    sim.setInput({ pitch: 0.75, throttle: 1.0 });
    stepFrames(sim, 36); // 0.6 s nose-down push to break AoA
    sim.setInput({ pitch: 0.25, modePos: 2 }); // gentle nose-down attitude in SELF_LEVELLED while accelerating
    stepFrames(sim, 90);
    sim.setInput({ pitch: 0, modePos: 2 }); // return to level flight
    stepFrames(sim, 84); // total 3.5 s
    const rec = sim.getState();
    assert.equal(rec.status.stalled, false, `should recover from stall (aoa=${rec.velocity.aoaDeg}, v=${rec.velocity.airspeedMs})`);
    assert.ok(rec.velocity.aoaDeg < 12.0, `aoa=${rec.velocity.aoaDeg}`);
    assert.ok(rec.velocity.airspeedMs > 17.0, `airspeed=${rec.velocity.airspeedMs}`);
  });
});

describe('Suite 5: Bank-to-Turn & Adverse Yaw', () => {
  it('exhibits initial adverse yaw opposite to aileron, then turns in direction of bank', () => {
    const sim = new VTailFlightSim('airborne');
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.30, roll: 0.6, pitch: 0, yaw: 0 });

    stepFrames(sim, 15); // 0.25 s
    const sAdverse = sim.getState();
    const adverseYawDelta = signedYawDiffDeg(sAdverse.pose.yawDeg, 0);
    assert.ok(adverseYawDelta < 0, `expected negative initial adverse yaw, got ${adverseYawDelta}`);

    // Continue until rollDeg >= 20, then neutralize roll and hold turn for 2.0 s
    for (let i = 0; i < 60 && sim.getState().pose.rollDeg < 20; i++) {
      sim.step(DT);
    }
    assert.ok(sim.getState().pose.rollDeg >= 20);
    sim.setInput({ roll: 0 });
    stepFrames(sim, 120); // 2.0 s

    const sTurn = sim.getState();
    const turnYawDelta = signedYawDiffDeg(sTurn.pose.yawDeg, 0);
    assert.ok(turnYawDelta > 5.0, `expected bank-to-turn yawDeg > +5, got ${turnYawDelta}`);
  });
});

describe('Suite 6: Ground Effect & Runway vs Grass Friction', () => {
  it('(a) ground effect slows airspeed decay and sink rate near ground (< 1.4m)', () => {
    const simGe = new VTailFlightSim({
      north: 0, east: 0, up: 0.55, airspeedMs: 19, yawDeg: 0, pitchDeg: 4, rollDeg: 0, armed: true, modePos: 1,
    });
    simGe.setWind({ preset: 'calm', gustEnabled: false });
    simGe.setInput({ throttle: 0 });

    const simFree = new VTailFlightSim({
      north: 0, east: 0, up: 50, airspeedMs: 19, yawDeg: 0, pitchDeg: 4, rollDeg: 0, armed: true, modePos: 1,
    });
    simFree.setWind({ preset: 'calm', gustEnabled: false });
    simFree.setInput({ throttle: 0 });

    assert.equal(simGe.getState().status.inGroundEffect, true);
    assert.equal(simFree.getState().status.inGroundEffect, false);

    stepFrames(simGe, 30); // 0.5 s
    stepFrames(simFree, 30);

    const sGe = simGe.getState();
    const sFree = simFree.getState();
    assert.equal(sGe.status.inGroundEffect, true);
    assert.equal(sFree.status.inGroundEffect, false);
    assert.ok(
      sGe.velocity.verticalSpeedMs > sFree.velocity.verticalSpeedMs,
      `GE sink (${sGe.velocity.verticalSpeedMs}) should be shallower than free air (${sFree.velocity.verticalSpeedMs})`
    );
  });

  it('(b) grass rolling friction decelerates faster than paved runway', () => {
    const simRunway = new VTailFlightSim({
      north: -100, east: 0, up: 0.18, airspeedMs: 18, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1,
    });
    simRunway.setWind({ preset: 'calm', gustEnabled: false });
    simRunway.setInput({ throttle: 0 });

    const simGrass = new VTailFlightSim({
      north: -100, east: 25, up: 0.18, airspeedMs: 18, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1,
    });
    simGrass.setWind({ preset: 'calm', gustEnabled: false });
    simGrass.setInput({ throttle: 0 });

    assert.equal(simRunway.getState().status.onRunway, true);
    assert.equal(simGrass.getState().status.onRunway, false);

    stepFrames(simRunway, 120); // 2.0 s
    stepFrames(simGrass, 120);

    const vRunway = simRunway.getState().velocity.groundspeedMs;
    const vGrass = simGrass.getState().velocity.groundspeedMs;
    assert.ok(vGrass < vRunway - 1.5, `grass (${vGrass}) should be < runway (${vRunway}) - 1.5`);
  });
});

describe('Suite 7: Wind Presets, Gusts & Crosswind Drift', () => {
  it('separates airspeed vs groundspeed, drifts and weathercocks in crosswind, and produces smooth gusts', () => {
    const sim = new VTailFlightSim('airborne');
    sim.setWind({ preset: 'light', gustEnabled: false });
    sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0.285 });
    stepFrames(sim, 30);
    const sLight = sim.getState();
    assert.ok(Math.abs(sLight.velocity.groundspeedMs - sLight.velocity.airspeedMs) > 1.5);

    // Crosswind (7 m/s East)
    const simCross = new VTailFlightSim('airborne');
    simCross.setWind({ preset: 'crosswind', gustEnabled: false });
    simCross.setInput({ armedSwitch: true, modePos: 0, throttle: 0.30 });
    stepFrames(simCross, 120); // 2.0 s
    const sCross = simCross.getState();
    assert.equal(sCross.velocity.windDirDeg, 90);
    assert.ok(Math.abs(sCross.velocity.windSpeedMs - 7.0) < 0.05);
    assert.ok(sCross.pose.east > 5.0, `expected east drift > 5m, got ${sCross.pose.east}`);
    assert.notEqual(sCross.pose.yawDeg, 0, 'expected weathercock yaw response');

    // Gusts smooth & finite
    const simGust = new VTailFlightSim('airborne');
    simGust.setWind({ preset: 'moderate', gustEnabled: true });
    simGust.setInput({ armedSwitch: true, modePos: 1, throttle: 0.285 });
    let prevW = simGust.getState().velocity.windSpeedMs;
    let minW = prevW;
    let maxW = prevW;
    let maxDelta = 0;
    for (let i = 0; i < 180; i++) {
      simGust.step(DT);
      const s = simGust.getState();
      assertAllFinite(s);
      const w = s.velocity.windSpeedMs;
      maxDelta = Math.max(maxDelta, Math.abs(w - prevW));
      minW = Math.min(minW, w);
      maxW = Math.max(maxW, w);
      prevW = w;
    }
    assert.ok(maxDelta < 1.0, `gust delta per frame too large: ${maxDelta}`);
    assert.ok(maxW - minW > 0.5, 'gust should vary windSpeedMs over 3s');
  });
});

describe('Suite 8: Landing Grading, Crash Freeze & reset()', () => {
  it('(a) grades gentle touchdown as soft', () => {
    const sim = new VTailFlightSim({
      north: -50, east: 0, up: 1.2, airspeedMs: 17, yawDeg: 0, pitchDeg: 3, rollDeg: 0, armed: true, modePos: 2,
    });
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ throttle: 0, pitch: -0.08 }); // gentle flare
    for (let i = 0; i < 240 && !sim.getState().status.landingEvent; i++) {
      sim.step(DT);
    }
    const s = sim.getState();
    assert.ok(s.status.landingEvent !== null, 'expected landingEvent');
    assert.equal(s.status.landingEvent.grade, 'soft');
    assert.equal(s.status.crashed, false);
    assert.equal(s.status.landingEvent.onRunway, true);
  });

  it('(b) grades firm touchdown as hard without crash', () => {
    const sim = new VTailFlightSim({
      north: -50, east: 0, up: 2.0, airspeedMs: 15, yawDeg: 0, pitchDeg: -2, rollDeg: 0, armed: true, modePos: 1,
    });
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ throttle: 0, pitch: 0 });
    for (let i = 0; i < 240 && !sim.getState().status.landingEvent; i++) {
      sim.step(DT);
    }
    const s = sim.getState();
    assert.ok(s.status.landingEvent !== null, 'expected landingEvent');
    assert.equal(s.status.landingEvent.grade, 'hard');
    assert.equal(s.status.crashed, false);
  });

  it('(c) detects crash, freezes simulation, and cleanly restores on reset()', () => {
    const sim = new VTailFlightSim({
      north: -50, east: 0, up: 3.0, airspeedMs: 26, yawDeg: 0, pitchDeg: -45, rollDeg: 0, armed: true, modePos: 1,
    });
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ throttle: 0 });
    for (let i = 0; i < 120 && !sim.getState().status.crashed; i++) {
      sim.step(DT);
    }
    const crashedState = sim.getState();
    assert.equal(crashedState.status.crashed, true);
    assert.equal(crashedState.status.landingEvent?.grade, 'crash');
    assert.ok(crashedState.status.crashReason.length > 0);
    assert.equal(crashedState.surfaces.motor1ThrustN, 0);
    assert.equal(crashedState.surfaces.motor2ThrustN, 0);

    // Attempt to step 60 frames with full throttle -> must stay frozen
    sim.setInput({ throttle: 1.0 });
    stepFrames(sim, 60);
    const frozenState = sim.getState();
    assert.deepEqual(frozenState.pose, crashedState.pose);
    assert.deepEqual(frozenState.velocity, crashedState.velocity);

    // Reset restores clean initial runway state
    sim.reset('runway');
    const resetState = sim.getState();
    assert.equal(resetState.status.crashed, false);
    assert.equal(resetState.status.landingEvent, null);
    assert.equal(resetState.status.flightTimeS, 0);
    assert.equal(resetState.pose.north, -100);
  });
});

describe('Suite 9: Quaternion +/-90 deg Pitch Loop (No Gimbal Lock)', () => {
  it('completes a vertical pitch loop smoothly with orthonormal basis vectors and zero NaN', () => {
    const sim = new VTailFlightSim({
      north: 0, east: 0, up: 150, airspeedMs: 32, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1,
    });
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ throttle: 1.0, pitch: -1.0 });

    let maxPitchDeg = -90;
    let minUpVecY = 1;

    for (let i = 0; i < 150; i++) {
      sim.step(DT);
      const s = sim.getState();
      assertAllFinite(s);
      maxPitchDeg = Math.max(maxPitchDeg, s.pose.pitchDeg);
      minUpVecY = Math.min(minUpVecY, s.pose.upVec[1]);

      const f = s.pose.forward;
      const r = s.pose.right;
      const u = s.pose.upVec;
      assert.ok(Math.abs(Math.hypot(f[0], f[1], f[2]) - 1) < 1e-5);
      assert.ok(Math.abs(Math.hypot(r[0], r[1], r[2]) - 1) < 1e-5);
      assert.ok(Math.abs(Math.hypot(u[0], u[1], u[2]) - 1) < 1e-5);
      assert.ok(Math.abs(f[0] * r[0] + f[1] * r[1] + f[2] * r[2]) < 1e-5);
      assert.ok(Math.abs(f[0] * u[0] + f[1] * u[1] + f[2] * u[2]) < 1e-5);
      assert.ok(Math.abs(r[0] * u[0] + r[1] * u[1] + r[2] * u[2]) < 1e-5);
    }

    assert.ok(maxPitchDeg > 85, `maxPitchDeg=${maxPitchDeg}`);
    assert.ok(minUpVecY < -0.5, `aircraft should pass inverted through loop, minUpVecY=${minUpVecY}`);
  });
});

describe('Suite 10: FC State Machine, PIDF Rates, +/-55 deg Clamp, CH2 & pitchInverted', () => {
  it('(a) honours CH2 nose-up/down signs, pitchInverted, physical V-tail mixer & strict <10 deadband', () => {
    const sim = new VTailFlightSim('airborne');
    sim.setInput({ armedSwitch: true, modePos: 0, ch: [0, -1024, -1024, 0, -1024, 0, 1024, 0], pitchInverted: false });
    sim.step(DT);
    let s = sim.getState();
    assert.ok(s.surfaces.leftTaileron > 0.4 && s.surfaces.rightTaileron > 0.4, 'ch[1]=-1024 pulls both tailerons TE UP');

    sim.setInput({ ch: [0, 1024, -1024, 0, -1024, 0, 1024, 0], pitchInverted: false });
    sim.step(DT);
    s = sim.getState();
    assert.ok(s.surfaces.leftTaileron < -0.4 && s.surfaces.rightTaileron < -0.4, 'ch[1]=+1024 pushes both tailerons TE DOWN');

    sim.setInput({ ch: [0, 1024, -1024, 0, -1024, 0, 1024, 0], pitchInverted: true });
    sim.step(DT);
    s = sim.getState();
    assert.ok(s.surfaces.leftTaileron > 0.4 && s.surfaces.rightTaileron > 0.4, 'pitchInverted reverses ch[1]');

    // Deadband strict < 10
    sim.setInput({ ch: [9, 0, -1024, 0, -1024, 0, 1024, 0], pitchInverted: false });
    sim.step(DT);
    assert.equal(sim.getState().surfaces.leftAileron, 0);

    sim.setInput({ ch: [10, 0, -1024, 0, -1024, 0, 1024, 0] });
    sim.step(DT);
    assert.notEqual(sim.getState().surfaces.leftAileron, 0);

    // Combined V-tail 50/50 mixer: nose UP (ch[1]=-1024 -> +1) + yaw RIGHT (ch[3]=+1024 -> +1)
    sim.setInput({ ch: [0, -1024, -1024, 1024, -1024, 0, 1024, 0] });
    sim.step(DT);
    s = sim.getState();
    assert.ok(Math.abs(s.surfaces.leftTaileron - 1.0) < 1e-6);
    assert.ok(Math.abs(s.surfaces.rightTaileron - 0.0) < 1e-6);
  });

  it('(b) enforces DISARMED -> WAITING_TO_DISARM on high throttle arming -> DISARMED -> armed mode', () => {
    const sim = new VTailFlightSim('runway');
    sim.step(DT);
    assert.equal(sim.getState().fc.state, FLIGHT_STATES.DISARMED);

    // Arm with throttle above LOW_THROTTLE_NORM (-922) -> WAITING_TO_DISARM (5)
    sim.setInput({ ch: [300, 0, -800, 0, 0, 0, 1024, 0] });
    sim.step(DT);
    let s = sim.getState();
    assert.equal(s.fc.state, FLIGHT_STATES.WAITING_TO_DISARM);
    assert.equal(s.surfaces.motor1ThrustN, 0);
    assert.equal(s.surfaces.motor2ThrustN, 0);
    assert.notEqual(s.surfaces.leftAileron, 0, 'surfaces still move while WAITING_TO_DISARM');

    // Lowering throttle while still armed stays in WAITING_TO_DISARM
    sim.setInput({ ch: [0, 0, -1024, 0, 0, 0, 1024, 0] });
    sim.step(DT);
    assert.equal(sim.getState().fc.state, FLIGHT_STATES.WAITING_TO_DISARM);

    // Disarm -> DISARMED (9)
    sim.setInput({ ch: [0, 0, -1024, 0, 0, 0, -1024, 0] });
    sim.step(DT);
    assert.equal(sim.getState().fc.state, FLIGHT_STATES.DISARMED);

    // Re-arm with low throttle -> RATE (1)
    sim.setInput({ ch: [0, 0, -1024, 0, 0, 0, 1024, 0] });
    sim.step(DT);
    assert.equal(sim.getState().fc.state, FLIGHT_STATES.RATE);
  });

  it('(c) RATE mode tracks ~200 deg/s roll/pitch and ~150 deg/s yaw via public pose', () => {
    // Roll rate measured from consecutive public getState().pose basis vectors
    const simR = new VTailFlightSim('airborne');
    simR.setWind({ preset: 'calm', gustEnabled: false });
    simR.setInput({ armedSwitch: true, modePos: 1, throttle: 0.35, roll: 1.0 });
    stepFrames(simR, 17);
    const poseR1 = simR.getState().pose;
    simR.step(DT);
    const poseR2 = simR.getState().pose;
    const rollRateDegS = bodyRatesDegSFromPose(poseR1, poseR2, DT).rollDegS;
    assert.ok(rollRateDegS >= 160 && rollRateDegS <= 215, `rollRate=${rollRateDegS}`);

    // Pitch rate (measure around 0.25s = 15 frames before extreme >45 deg AoA stall)
    const simP = new VTailFlightSim('airborne');
    simP.setWind({ preset: 'calm', gustEnabled: false });
    simP.setInput({ armedSwitch: true, modePos: 1, throttle: 0.35, pitch: -1.0 });
    stepFrames(simP, 14);
    const poseP1 = simP.getState().pose;
    simP.step(DT);
    const poseP2 = simP.getState().pose;
    const pitchRateDegS = bodyRatesDegSFromPose(poseP1, poseP2, DT).pitchDegS;
    assert.ok(pitchRateDegS >= 160 && pitchRateDegS <= 215, `pitchRate=${pitchRateDegS}`);

    // Yaw rate
    const simY = new VTailFlightSim('airborne');
    simY.setWind({ preset: 'calm', gustEnabled: false });
    simY.setInput({ armedSwitch: true, modePos: 1, throttle: 0.35, yaw: 1.0 });
    stepFrames(simY, 23);
    const poseY1 = simY.getState().pose;
    simY.step(DT);
    const poseY2 = simY.getState().pose;
    const yawRateDegS = bodyRatesDegSFromPose(poseY1, poseY2, DT).yawDegS;
    assert.ok(yawRateDegS >= 110 && yawRateDegS <= 165, `yawRate=${yawRateDegS}`);
  });

  it('(d) SELF_LEVELLED holds +/-55 deg max bank and auto-levels when sticks centered', () => {
    const sim = new VTailFlightSim('airborne');
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.45, roll: 1.0 });
    stepFrames(sim, 90); // 1.5 s
    const banked = sim.getState();
    assert.ok(banked.pose.rollDeg >= 45 && banked.pose.rollDeg <= 57, `rollDeg=${banked.pose.rollDeg}`);

    sim.setInput({ roll: 0, pitch: 0 });
    stepFrames(sim, 90);
    const leveled = sim.getState();
    assert.ok(Math.abs(leveled.pose.rollDeg) < 3.0, `leveled rollDeg=${leveled.pose.rollDeg}`);
  });

  it('(e) FAILSAFE auto-levels, cuts thrust, and requires disarm via WAITING_TO_DISARM on recovery', () => {
    const sim = new VTailFlightSim({
      north: 0, east: 0, up: 80, airspeedMs: 25, yawDeg: 0, pitchDeg: 10, rollDeg: 40, armed: true, modePos: 1,
    });
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0.8, failsafe: true });
    stepFrames(sim, 60); // 1.0 s
    const sFs = sim.getState();
    assert.equal(sFs.fc.state, FLIGHT_STATES.FAILSAFE);
    assert.equal(sFs.surfaces.motor1ThrustN, 0);
    assert.equal(sFs.surfaces.motor2ThrustN, 0);
    assert.ok(Math.abs(sFs.pose.rollDeg) < 10, `failsafe should auto-level roll, got ${sFs.pose.rollDeg}`);

    // Clear failsafe while still armed -> WAITING_TO_DISARM (5)
    sim.setInput({ failsafe: false });
    sim.step(DT);
    assert.equal(sim.getState().fc.state, FLIGHT_STATES.WAITING_TO_DISARM);

    // lostComms also triggers FAILSAFE (10)
    sim.setInput({ lostComms: true });
    sim.step(DT);
    assert.equal(sim.getState().fc.state, FLIGHT_STATES.FAILSAFE);
    assert.equal(sim.getState().fc.lostComms, true);
  });

  it('(f) raw ch[0..7] and normalized setInput produce identical FC & surface outputs', () => {
    const simCh = new VTailFlightSim('airborne');
    const simNorm = new VTailFlightSim('airborne');

    simCh.setInput({ ch: [512, -256, 0, 256, 1024, 0, 1024, 0] });
    simNorm.setInput({ roll: 0.5, pitch: -0.25, throttle: 0.5, yaw: 0.25, modePos: 2, armedSwitch: true });

    stepFrames(simCh, 30);
    stepFrames(simNorm, 30);

    assert.deepEqual(simCh.getState().fc, simNorm.getState().fc);
    assert.deepEqual(simCh.getState().surfaces, simNorm.getState().surfaces);
  });
});

describe('Suite 11: Verifier Regression Tests (Wind-on-Ground Reset, Touch-and-Go, Low-Alt Crash, Defensive Guards)', () => {
  it('(a) setting crosswind or moderate wind (with/without gusts) before reset("runway") keeps parked aircraft stationary over 2s & 5s', () => {
    const sim = new VTailFlightSim('runway');

    for (const [preset, expectedBaseAirspeed] of [['crosswind', 7.0], ['moderate', 6.5]]) {
      for (const gustEnabled of [false, true]) {
        if (preset === 'moderate' && !gustEnabled) {
          // Also exercise string shorthand setWind('moderate')
          sim.setWind({ preset: 'calm', gustEnabled: false });
          sim.setWind('moderate');
        } else {
          sim.setWind({ preset, gustEnabled });
        }
        sim.reset('runway');

        const s0 = sim.getState();
        assert.equal(s0.velocity.groundspeedMs, 0);
        if (!gustEnabled) {
          assert.ok(
            Math.abs(s0.velocity.airspeedMs - expectedBaseAirspeed) < 1e-6,
            `${preset} expected ${expectedBaseAirspeed} airspeedMs, got ${s0.velocity.airspeedMs}`
          );
        }

        stepFrames(sim, 120); // 2.0 s parked disarmed on runway
        const s2 = sim.getState();
        const drift2 = Math.hypot(s2.pose.north + 100, s2.pose.east);
        assert.ok(drift2 < 0.1, `${preset} gust=${gustEnabled} 2s drift=${drift2}m (n=${s2.pose.north}, e=${s2.pose.east})`);
        assert.ok(s2.velocity.groundspeedMs < 0.05, `${preset} gust=${gustEnabled} 2s gs=${s2.velocity.groundspeedMs}`);
        assert.ok(Math.abs(signedYawDiffDeg(s2.pose.yawDeg, 0)) < 0.5, `${preset} gust=${gustEnabled} 2s yaw=${s2.pose.yawDeg}`);
        assert.equal(s2.status.onGround, true);

        stepFrames(sim, 180); // 5.0 s cumulative parked disarmed on runway
        const s5 = sim.getState();
        const drift5 = Math.hypot(s5.pose.north + 100, s5.pose.east);
        assert.ok(drift5 < 0.1, `${preset} gust=${gustEnabled} 5s drift=${drift5}m (n=${s5.pose.north}, e=${s5.pose.east})`);
        assert.ok(s5.velocity.groundspeedMs < 0.05, `${preset} gust=${gustEnabled} 5s gs=${s5.velocity.groundspeedMs}`);
        assert.ok(Math.abs(signedYawDiffDeg(s5.pose.yawDeg, 0)) < 0.5, `${preset} gust=${gustEnabled} 5s yaw=${s5.pose.yawDeg}`);
        assert.ok(Math.abs(s5.velocity.aoaDeg) < 12, `${preset} gust=${gustEnabled} 5s aoa=${s5.velocity.aoaDeg}`);
        assert.equal(s5.status.onGround, true);
      }
    }

    // Verify armed takeoff with throttle > 0.02 still accelerates normally in crosswind + gusts
    sim.setWind({ preset: 'crosswind', gustEnabled: true });
    sim.reset('runway');
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0 });
    sim.step(DT);
    sim.setInput({ throttle: 1.0 });
    stepFrames(sim, 90);
    assert.ok(sim.getState().velocity.groundspeedMs > 8.0, 'armed full throttle in crosswind must accelerate');
  });

  it('(b) negative initial up in reset() clamps cleanly to gearHeightM without spring launch', () => {
    const sim = new VTailFlightSim({
      north: -100, east: 0, up: -1.0, airspeedMs: 0, armed: false,
    });
    assert.equal(sim.getState().pose.up, DEFAULT_AIRCRAFT_PARAMS.gearHeightM);
    sim.step(DT);
    const s = sim.getState();
    assert.ok(s.pose.up <= DEFAULT_AIRCRAFT_PARAMS.gearHeightM + 0.02);
    assert.ok(Math.abs(s.velocity.verticalSpeedMs) < 0.5, `unexpected spring launch vz=${s.velocity.verticalSpeedMs}`);
  });

  it('(c) touch-and-go (soft landing -> climb -> dive crash) updates landingEvent to crash matching status.crashed', () => {
    const sim = new VTailFlightSim({
      north: -80, east: 0, up: 1.2, airspeedMs: 17, yawDeg: 0, pitchDeg: 3, rollDeg: 0, armed: true, modePos: 2,
    });
    sim.setWind({ preset: 'calm', gustEnabled: false });
    sim.setInput({ throttle: 0, pitch: -0.08 });

    for (let i = 0; i < 240 && !sim.getState().status.landingEvent; i++) {
      sim.step(DT);
    }
    const first = sim.getState();
    assert.equal(first.status.landingEvent?.grade, 'soft');
    assert.equal(first.status.crashed, false);

    // Take off again and climb above 2m
    sim.setInput({ throttle: 1.0, pitch: -0.35, modePos: 1 });
    for (let i = 0; i < 240 && sim.getState().pose.up < 4.0; i++) {
      sim.step(DT);
    }
    assert.ok(sim.getState().pose.up >= 4.0, 'aircraft should climb for touch-and-go');

    // Pitch steeply into the ground
    sim.setInput({ throttle: 0.5, pitch: 0.9, modePos: 1 });
    for (let i = 0; i < 300 && !sim.getState().status.crashed; i++) {
      sim.step(DT);
    }
    const afterCrash = sim.getState();
    assert.equal(afterCrash.status.crashed, true);
    assert.equal(afterCrash.status.landingEvent?.grade, 'crash');
  });

  it('(d) low-altitude (up = 0.40 m) nose-dive and 90 deg wingtip strike both trigger crash and landingEvent.grade="crash"', () => {
    const simDive = new VTailFlightSim({
      north: 0, east: 0, up: 0.40, airspeedMs: 25, yawDeg: 0, pitchDeg: -35, rollDeg: 0, armed: true, modePos: 1,
    });
    simDive.setWind({ preset: 'calm', gustEnabled: false });
    for (let i = 0; i < 60 && !simDive.getState().status.crashed; i++) {
      simDive.step(DT);
    }
    const diveState = simDive.getState();
    assert.equal(diveState.status.crashed, true);
    assert.equal(diveState.status.landingEvent?.grade, 'crash');

    const simWing = new VTailFlightSim({
      north: 0, east: 0, up: 0.40, airspeedMs: 25, yawDeg: 0, pitchDeg: 0, rollDeg: 90, armed: true, modePos: 1,
    });
    simWing.setWind({ preset: 'calm', gustEnabled: false });
    for (let i = 0; i < 60 && !simWing.getState().status.crashed; i++) {
      simWing.step(DT);
    }
    const wingState = simWing.getState();
    assert.equal(wingState.status.crashed, true);
    assert.equal(wingState.status.landingEvent?.grade, 'crash');
  });

  it('(e) setWind(null) and setWind(undefined) never throw', () => {
    const sim = new VTailFlightSim('runway');
    assert.doesNotThrow(() => sim.setWind(null));
    assert.doesNotThrow(() => sim.setWind(undefined));
    assert.doesNotThrow(() => sim.setWind(123));
    assertAllFinite(sim.getState());
  });
});

describe('Suite 12: Editable Aircraft Profile (setAircraftParams / getAircraftParams)', () => {
  it('(a) constructor & setAircraftParams update derived values and flight dynamics without mutating DEFAULT_AIRCRAFT_PARAMS', () => {
    const origDefaultSnapshot = JSON.stringify(DEFAULT_AIRCRAFT_PARAMS);

    const customSim = new VTailFlightSim('runway', {
      massKg: 9.0,
      wingspanM: 1.8,
      wingAreaM2: 0.45,
      maxThrustPerMotorN: 45.0,
      vTailDihedralDeg: 35,
      vTailElevatorMix: 0.7,
      vTailRudderMix: 0.4,
    });
    const p1 = customSim.getAircraftParams();
    assert.equal(p1.massKg, 9.0);
    assert.equal(p1.wingspanM, 1.8);
    assert.equal(p1.wingAreaM2, 0.45);
    assert.equal(p1.totalMaxThrustN, 90.0);
    assert.ok(Math.abs(p1.aspectRatio - (1.8 * 1.8) / 0.45) < 1e-3);
    assert.ok(Math.abs(p1.meanChordM - 0.45 / 1.8) < 1e-3);
    assert.equal(p1.vTailDihedralDeg, 35);
    assert.equal(p1.vTailElevatorMix, 0.7);
    assert.equal(p1.vTailRudderMix, 0.4);
    assert.deepEqual(p1.vTailMix, { elevator: 0.7, rudder: 0.4 });
    assert.ok(p1.stallSpeed1gMs > DEFAULT_AIRCRAFT_PARAMS.stallSpeed1gMs, 'higher wing loading increases stall speed');

    // Out-of-bounds clamping
    customSim.setAircraftParams({ massKg: 999, maxThrustPerMotorN: -5, vTailDihedralDeg: 5 });
    const pClamped = customSim.getAircraftParams();
    assert.equal(pClamped.massKg, 50.0);
    assert.equal(pClamped.maxThrustPerMotorN, 1.0);
    assert.equal(pClamped.vTailDihedralDeg, 10.0);

    // Mutating returned snapshot does not corrupt internal state
    pClamped.massKg = 12345;
    assert.equal(customSim.getAircraftParams().massKg, 50.0);

    // DEFAULT_AIRCRAFT_PARAMS remained completely untouched
    assert.equal(JSON.stringify(DEFAULT_AIRCRAFT_PARAMS), origDefaultSnapshot);
  });

  it('(b) thrust, V-tail mix, and V-tail dihedral edits genuinely affect acceleration & control authority', () => {
    const simLowThrust = new VTailFlightSim('runway', { maxThrustPerMotorN: 15 });
    const simHighThrust = new VTailFlightSim('runway', { maxThrustPerMotorN: 45 });
    for (const s of [simLowThrust, simHighThrust]) {
      s.setInput({ armedSwitch: true, modePos: 1, throttle: 0 });
      s.step(DT);
      s.setInput({ throttle: 1.0 });
    }
    stepFrames(simLowThrust, 60);
    stepFrames(simHighThrust, 60);
    assert.ok(
      simHighThrust.getState().velocity.airspeedMs > simLowThrust.getState().velocity.airspeedMs + 3.0,
      'higher motor thrust must produce higher runway acceleration'
    );

    // V-tail mix & dihedral test in PASS_THROUGH
    const simFlat = new VTailFlightSim('airborne', { vTailDihedralDeg: 25, vTailElevatorMix: 0.8, vTailRudderMix: 0.3 });
    const simSteep = new VTailFlightSim('airborne', { vTailDihedralDeg: 65, vTailElevatorMix: 0.4, vTailRudderMix: 0.8 });
    simFlat.setInput({ armedSwitch: true, modePos: 0, pitch: -0.5, yaw: 0 });
    simSteep.setInput({ armedSwitch: true, modePos: 0, pitch: -0.5, yaw: 0 });
    simFlat.step(DT);
    simSteep.step(DT);

    assert.ok(
      simFlat.getState().surfaces.leftTaileron > simSteep.getState().surfaces.leftTaileron,
      'higher vTailElevatorMix gives larger elevator taileron deflection'
    );
    const flatPitchAfter = simFlat.getState().pose.pitchDeg;
    const steepPitchAfter = simSteep.getState().pose.pitchDeg;
    assert.ok(flatPitchAfter > steepPitchAfter, 'flatter dihedral + higher elevator mix yields faster pitch-up');
  });
});

describe('Suite 13: Teknofest E-M Performance Metrics & combat_lock Preset', () => {
  it('(a) computePerformanceMetrics returns finite, physically consistent metrics and responds to edits', () => {
    const mDef = computePerformanceMetrics(DEFAULT_AIRCRAFT_PARAMS);
    assertAllFinite(mDef);
    assert.ok(Math.abs(mDef.wingLoadingKgM2 - 6.0 / 0.35) < 1e-6);
    assert.ok(Math.abs(mDef.thrustToWeight - 58.0 / (6.0 * 9.80665)) < 1e-6);
    assert.ok(Math.abs(mDef.stallSpeed1gMs - 14.643) < 0.02);
    assert.ok(Math.abs(mDef.stallSpeed55BankMs - mDef.stallSpeed1gMs * Math.sqrt(1 / Math.cos((55 * Math.PI) / 180))) < 1e-5);
    assert.ok(Math.abs(mDef.cornerSpeedMs - mDef.stallSpeed1gMs * 2.0) < 1e-5);
    assert.ok(mDef.maxLiftToDrag > 9 && mDef.maxLiftToDrag < 13);
    assert.ok(mDef.bestGlideSpeedMs > mDef.stallSpeed1gMs && mDef.bestGlideSpeedMs < DEFAULT_AIRCRAFT_PARAMS.cruiseSpeedMs);
    assert.ok(mDef.minTurnRadiusM > 10 && mDef.minTurnRadiusM < 45);
    assert.ok(mDef.maxSustainedTurnRateDegS > 40 && mDef.maxSustainedTurnRateDegS < 120);
    assert.ok(mDef.specificExcessPowerCruiseMs > 10);

    // Heavier airframe with same wing & motors -> higher wing loading, higher stall speed, lower T/W & Ps
    const mHeavy = computePerformanceMetrics({ ...DEFAULT_AIRCRAFT_PARAMS, massKg: 9.0 });
    assertAllFinite(mHeavy);
    assert.ok(mHeavy.wingLoadingKgM2 > mDef.wingLoadingKgM2);
    assert.ok(mHeavy.stallSpeed1gMs > mDef.stallSpeed1gMs);
    assert.ok(mHeavy.thrustToWeight < mDef.thrustToWeight);
    assert.ok(mHeavy.specificExcessPowerCruiseMs < mDef.specificExcessPowerCruiseMs);
  });

  it('(b) getState().performance tracks real-time E-M telemetry & accelerated stall margin', () => {
    const sim = new VTailFlightSim('combat_lock');
    const s0 = sim.getState();
    assertAllFinite(s0.performance);
    assert.equal(s0.pose.north, -120);
    assert.equal(s0.pose.up, 85);
    assert.ok(Math.abs(s0.velocity.airspeedMs - 25.0) < 0.05);
    assert.ok(s0.performance.specificEnergyM > 110);
    assert.ok(s0.performance.stallMarginMs > 8.0);

    // Bank to ~55 deg then pull a high-g turn in RATE mode -> gForce & accelStallSpeedMs rise, turnRadiusM tightens
    sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0.9, roll: 0.55 });
    for (let i = 0; i < 90 && sim.getState().pose.rollDeg < 55; i++) sim.step(DT);
    assert.ok(sim.getState().pose.rollDeg >= 55);
    sim.setInput({ roll: 0, pitch: -0.3 });
    stepFrames(sim, 40);
    const sTurn = sim.getState();
    assertAllFinite(sTurn.performance);
    assert.ok(Math.abs(sTurn.performance.turnRateDegS) > 20, `expected active turnRateDegS, got ${sTurn.performance.turnRateDegS}`);
    assert.ok(sTurn.performance.turnRadiusM > 5 && sTurn.performance.turnRadiusM < 120, `turnRadiusM=${sTurn.performance.turnRadiusM}`);
    assert.ok(sTurn.performance.accelStallSpeedMs > DEFAULT_AIRCRAFT_PARAMS.stallSpeed1gMs + 5.0);
    assert.ok(sTurn.performance.stallMarginMs < s0.performance.stallMarginMs);

    // Custom cruise speed is honoured by combat_lock preset
    sim.setAircraftParams({ cruiseSpeedMs: 32.0 });
    sim.reset('combat_lock');
    assert.ok(Math.abs(sim.getState().velocity.airspeedMs - 32.0) < 0.05);
  });
});

describe('Suite: RTE Külliyesi Sloped Terrain & Building Collision', () => {
  it('(a) sloped terrain ground contact settles at real getTerrainHeight (not y=0)', () => {
    const slope = (x, z) => 12.0 + 0.04 * x - 0.03 * z;
    const sim = new VTailFlightSim('runway');
    sim.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: { x: 100, y: slope(100, 150), z: 150, headingDeg: 135 },
      getTerrainHeight: slope,
      checkBuildingCollision: () => null,
    });
    sim.reset('runway');
    const padGroundY = slope(100, 150);
    const s0 = sim.getState();
    assert.equal(s0.pose.east, 100);
    assert.equal(s0.pose.north, -150);
    assert.ok(Math.abs(s0.pose.up - (padGroundY + DEFAULT_AIRCRAFT_PARAMS.gearHeightM)) < 1e-4);
    assert.equal(s0.status.onGround, true);

    stepFrames(sim, 60);
    const s1 = sim.getState();
    assert.equal(s1.status.crashed, false);
    assert.equal(s1.status.onGround, true);
    assert.ok(s1.pose.up > padGroundY && s1.pose.up < padGroundY + 0.35, `Expected resting on slope ${padGroundY}, got ${s1.pose.up}`);
    assert.ok(Math.abs(s1.pose.up - (slope(s1.pose.east, -s1.pose.north) + DEFAULT_AIRCRAFT_PARAMS.gearHeightM)) < 0.12);

    // Dropping from 1.2 m AGL on a steeper spot settles onto that spot's slope height, not 0
    const dropX = 40;
    const dropZ = -20;
    const dropGround = slope(dropX, dropZ);
    sim.reset({ north: -dropZ, east: dropX, up: dropGround + 1.2, airspeedMs: 0, armed: false });
    stepFrames(sim, 120);
    const sDrop = sim.getState();
    assert.ok(sDrop.pose.up > dropGround - 0.05 && sDrop.pose.up < dropGround + 0.5, `drop up=${sDrop.pose.up}, ground=${dropGround}`);
    assert.ok(sDrop.pose.up > 5.0, 'Must never fall through to y=0');
  });

  it('(b) aircraft entering an RTE building collider triggers building crash impact', () => {
    const bldg = { id: 'w_test_faculty', name: 'M1' };
    const sim = new VTailFlightSim('runway');
    sim.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: () => 10.0,
      checkBuildingCollision: (x, y, z, padM) => {
        if (x + padM >= -10 && x - padM <= 10 && z + padM >= -30 && z - padM <= -10 && y >= 7.5 && y <= 25.0) {
          return bldg;
        }
        return null;
      },
    });
    // Spawn 4 m south of building (z = -6, north = +6) flying north toward -Z at 20 m/s
    sim.reset({ north: 6, east: 0, up: 16.0, airspeedMs: 20.0, yawDeg: 0, armed: true, modePos: 2 });
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.65 });
    for (let i = 0; i < 60 && !sim.getState().status.crashed; i++) sim.step(DT);
    const s = sim.getState();
    assert.equal(s.status.crashed, true, 'Entering RTE building collider must crash');
    assert.equal(s.status.impact?.kind, 'building');
    assert.equal(s.status.impact?.buildingId, 'w_test_faculty');
  });

  it('(c) clearing terrain context restores flat y=0 ground behavior', () => {
    const sim = new VTailFlightSim('runway');
    sim.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: { x: 100, y: 15, z: 150, headingDeg: 90 },
      getTerrainHeight: () => 15.0,
      checkBuildingCollision: () => null,
    });
    sim.reset('runway');
    assert.ok(sim.getState().pose.up > 15.0);
    sim.setTerrainContext(null);
    sim.reset('runway');
    const s = sim.getState();
    assert.equal(s.pose.north, -100);
    assert.equal(s.pose.east, 0);
    assert.ok(Math.abs(s.pose.up - DEFAULT_AIRCRAFT_PARAMS.gearHeightM) < 1e-4);
  });

  it('(d) hand_launch and hand_launch_drill spawn at takeoffPad at groundUp + 1.8 m clear of buildings at (0, 100..110)', () => {
    const slope = (x, z) => 14.0 + 0.03 * x - 0.02 * z;
    const pad = { x: 100, y: slope(100, 150), z: 150, headingDeg: 135 };
    const padGroundY = slope(pad.x, pad.z);
    const sim = new VTailFlightSim('runway');
    sim.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: pad,
      getTerrainHeight: slope,
      checkBuildingCollision: (x, y, z, padM) => {
        if (x + padM >= -15 && x - padM <= 15 && z + padM >= 90 && z - padM <= 120 && y >= 0 && y <= 40) {
          return { id: 'w684465694', name: 'w684465694' };
        }
        return null;
      },
    });

    // Runway still spawns at takeoffPad at groundUp + gearHeightM
    sim.reset('runway');
    const sRwy = sim.getState();
    assert.equal(sRwy.pose.east, pad.x);
    assert.equal(sRwy.pose.north, -pad.z);
    assert.ok(Math.abs(sRwy.pose.up - (padGroundY + DEFAULT_AIRCRAFT_PARAMS.gearHeightM)) < 1e-4);
    assert.ok(Math.abs(sRwy.pose.agl - DEFAULT_AIRCRAFT_PARAMS.gearHeightM) < 1e-4);

    for (const preset of ['hand_launch', 'hand_launch_drill']) {
      sim.reset(preset);
      const s0 = sim.getState();
      assert.equal(s0.pose.east, pad.x, `${preset} east`);
      assert.equal(s0.pose.north, -pad.z, `${preset} north`);
      assert.ok(Math.abs(s0.pose.yawDeg - pad.headingDeg) < 1e-4, `${preset} yaw=${s0.pose.yawDeg}`);
      assert.ok(Math.abs(s0.pose.up - (padGroundY + 1.8)) < 1e-4, `${preset} up=${s0.pose.up}, expected=${padGroundY + 1.8}`);
      assert.ok(Math.abs(s0.pose.agl - 1.8) < 1e-4, `${preset} agl=${s0.pose.agl}`);
      assert.equal(s0.status.crashed, false, `${preset} must not crash on spawn`);
      assert.equal(s0.status.onGround, false, `${preset} must spawn airborne above pad`);

      sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, roll: 0, pitch: 0, yaw: 0 });
      stepFrames(sim, 30);
      const s1 = sim.getState();
      assert.equal(s1.status.crashed, false, `${preset} must stay clear of buildings after launch (${s1.status.crashReason})`);
    }
  });

  it('(e) pose.agl equals pose.up - groundUp on positive/negative sloped terrain and equals pose.up when terrain context is null', () => {
    const sim = new VTailFlightSim('airborne');

    // Positive hillside groundUp
    const hill = (x, z) => 28.0 + 0.05 * x + 0.04 * z;
    sim.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: hill,
      checkBuildingCollision: () => null,
    });
    const hillGround = hill(50, -40);
    sim.reset({ north: 40, east: 50, up: hillGround + 12.5, airspeedMs: 22, armed: true, modePos: 2 });
    const sHill0 = sim.getState();
    assert.ok(Math.abs(sHill0.pose.agl - 12.5) < 1e-6);
    assert.ok(Math.abs(sHill0.pose.agl - (sHill0.pose.up - hillGround)) < 1e-6);
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.65 });
    stepFrames(sim, 15);
    const sHill1 = sim.getState();
    const hillGround1 = hill(sHill1.pose.east, -sHill1.pose.north);
    assert.ok(Math.abs(sHill1.pose.agl - (sHill1.pose.up - hillGround1)) < 1e-6);

    // Negative valley groundUp (-25 m) with both negative and positive pose.up
    const valley = (x, z) => -25.0 + 0.02 * x - 0.01 * z;
    sim.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: valley,
      checkBuildingCollision: () => null,
    });
    sim.reset({ north: 0, east: 0, up: -10.0, airspeedMs: 22, armed: true, modePos: 2 });
    const sValNeg = sim.getState();
    assert.ok(sValNeg.pose.up < 0, `expected negative pose.up in valley, got ${sValNeg.pose.up}`);
    assert.ok(Math.abs(sValNeg.pose.agl - 15.0) < 1e-6, `expected agl=15, got ${sValNeg.pose.agl}`);
    assert.ok(Math.abs(sValNeg.pose.agl - (sValNeg.pose.up - valley(0, 0))) < 1e-6);

    sim.reset({ north: 0, east: 0, up: 5.0, airspeedMs: 22, armed: true, modePos: 2 });
    const sValPos = sim.getState();
    assert.ok(Math.abs(sValPos.pose.agl - 30.0) < 1e-6, `expected agl=30, got ${sValPos.pose.agl}`);
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.65 });
    stepFrames(sim, 15);
    const sValStep = sim.getState();
    const valGroundStep = valley(sValStep.pose.east, -sValStep.pose.north);
    assert.ok(Math.abs(sValStep.pose.agl - (sValStep.pose.up - valGroundStep)) < 1e-6);

    // Null terrain context -> agl === up and default flat-map spawn preserved
    sim.setTerrainContext(null);
    for (const preset of ['runway', 'hand_launch', 'airborne']) {
      sim.reset(preset);
      const sFlat = sim.getState();
      assert.equal(sFlat.pose.agl, sFlat.pose.up, `${preset} flat map agl must equal up`);
    }
    sim.reset('hand_launch');
    const sFlatHl = sim.getState();
    assert.equal(sFlatHl.pose.north, -100);
    assert.equal(sFlatHl.pose.east, 0);
    assert.equal(sFlatHl.pose.up, 1.8);
    assert.equal(sFlatHl.pose.agl, 1.8);
  });

  it('(f) sloped-terrain impact closing speed crashes on 30 deg hillside; wingtips and prop hubs sample local terrain height', () => {
    // 1) Flying 22 m/s level head-on into a 30 deg hillside MUST crash (never soft-land or teleport uphill)
    const tan30 = Math.tan((30 * Math.PI) / 180);
    const hill30 = (_x, z) => {
      const north = -z;
      return north > 20 ? (north - 20) * tan30 : 0;
    };
    const simHill = new VTailFlightSim('runway');
    simHill.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: hill30,
      checkBuildingCollision: () => null,
    });
    simHill.reset({ north: 10, east: 0, up: 4.5, airspeedMs: 22.0, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 2 });
    simHill.setInput({ armedSwitch: true, modePos: 2, throttle: 0.65, pitch: 0, roll: 0, yaw: 0 });
    for (let i = 0; i < 120 && !simHill.getState().status.crashed; i++) simHill.step(DT);
    const sHill = simHill.getState();
    assert.equal(sHill.status.crashed, true, '22 m/s into 30 deg slope must crash');
    assert.equal(sHill.status.landingEvent?.grade, 'crash', `expected crash grade, got ${sHill.status.landingEvent?.grade}`);
    assert.ok(sHill.status.landingEvent.verticalSpeedMs > 8.0, `expected steep closing speed > 8 m/s, got ${sHill.status.landingEvent.verticalSpeedMs}`);

    // 2) Wingtip sampling local side-slope terrain height (CG stays clear while right wingtip clips side embankment)
    // Both crossing into a rising side-slope and already-embedded side-slope tip must trigger contact/crash
    const sideBank = (x, z) => (-z > 1.0 && x > 0.25 ? (x - 0.25) * 1.5 : 0);
    const simWing = new VTailFlightSim('runway', { failuresEnabled: true });
    simWing.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: sideBank,
      checkBuildingCollision: () => null,
    });
    simWing.reset({ north: 0, east: 0, up: 0.50, airspeedMs: 18.0, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1 });
    simWing.setInput({ armedSwitch: true, modePos: 1, throttle: 0.5, roll: 0, pitch: 0, yaw: 0 });
    stepFrames(simWing, 10);
    const sWing = simWing.getState();
    assert.ok(
      sWing.status.crashed || sWing.damage.wingR !== 'ok',
      `expected right wingtip side-slope contact/crash, got crashed=${sWing.status.crashed}, wingR=${sWing.damage.wingR}`
    );

    const staticSideBank = (x, _z) => (x > 0.25 ? (x - 0.25) * 1.5 : 0);
    simWing.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: staticSideBank,
      checkBuildingCollision: () => null,
    });
    simWing.reset({ north: 0, east: 0, up: 0.50, airspeedMs: 18.0, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1 });
    simWing.setInput({ armedSwitch: true, modePos: 1, throttle: 0.5, roll: 0, pitch: 0, yaw: 0 });
    simWing.step(DT);
    const sWingEmb = simWing.getState();
    assert.ok(
      sWingEmb.status.crashed || sWingEmb.damage.wingR !== 'ok',
      `expected embedded right wingtip side-slope contact/crash, got crashed=${sWingEmb.status.crashed}, wingR=${sWingEmb.damage.wingR}`
    );

    // 3) Prop hub sampling local terrain height directly under spinning propeller (CG clear, right prop hits mound)
    const rightPropMound = (x, _z) => (x > 0.20 ? 0.35 : 0);
    const simProp = new VTailFlightSim('runway', { failuresEnabled: true, motorLayout: 'twin_wing' });
    simProp.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: rightPropMound,
      checkBuildingCollision: () => null,
    });
    simProp.reset({ north: 0, east: 0, up: 0.35, airspeedMs: 12.0, yawDeg: 0, pitchDeg: 0, rollDeg: 0, armed: true, modePos: 1 });
    simProp.setInput({ armedSwitch: true, modePos: 1, throttle: 0.7 });
    stepFrames(simProp, 5);
    const sProp = simProp.getState();
    assert.equal(sProp.damage.motorR, 'prop_strike', `expected right prop_strike on local mound, got ${sProp.damage.motorR}`);
    assert.equal(sProp.damage.motorL, 'ok', 'left prop over flat terrain must remain intact');
  });

  it('(g) RTE pad centerlineOffsetM, AGL wind shear/thermal, RTE pilot position, building crash name, and valley specificEnergyM', () => {
    const pad = { x: 107.288, y: 6.313, z: 190.31, headingDeg: 135 };
    const flatAtPad = () => pad.y;
    const sim = new VTailFlightSim('runway');
    sim.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: pad,
      getTerrainHeight: flatAtPad,
      checkBuildingCollision: () => null,
    });

    // 1) Dead-center touchdown on RTE pad -> onRunway=true and centerlineOffsetM near 0 (not 107.3 m)
    sim.reset({ north: -pad.z, east: pad.x, up: pad.y + 0.55, airspeedMs: 16, yawDeg: pad.headingDeg, pitchDeg: 2, armed: true, modePos: 2 });
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0, pitch: -0.05 });
    for (let i = 0; i < 180 && !sim.getState().status.landingEvent; i++) sim.step(DT);
    const sLand = sim.getState();
    assert.ok(sLand.status.landingEvent, 'expected touchdown event on RTE pad');
    assert.equal(sLand.status.landingEvent.onRunway, true);
    assert.ok(sLand.status.landingEvent.centerlineOffsetM < 1.0, `expected centerlineOffsetM < 1 m, got ${sLand.status.landingEvent.centerlineOffsetM}`);

    // Touchdown 5 m perpendicular to pad heading -> centerlineOffsetM ~ 5 m
    const hdgRad = (pad.headingDeg * Math.PI) / 180;
    const offN = -pad.z + (-5 * Math.sin(hdgRad));
    const offE = pad.x + (5 * Math.cos(hdgRad));
    sim.reset({ north: offN, east: offE, up: pad.y + 0.55, airspeedMs: 16, yawDeg: pad.headingDeg, pitchDeg: 2, armed: true, modePos: 2 });
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0, pitch: -0.05 });
    for (let i = 0; i < 180 && !sim.getState().status.landingEvent; i++) sim.step(DT);
    const sOff = sim.getState();
    assert.ok(sOff.status.landingEvent, 'expected offset touchdown event');
    assert.ok(Math.abs(sOff.status.landingEvent.centerlineOffsetM - 5.0) < 0.8, `expected ~5 m offset, got ${sOff.status.landingEvent.centerlineOffsetM}`);

    // 2) RTE pilot position matches takeoffPad (north: -pad.z, east: pad.x + 14, up: ground + 1.7)
    const pilotN = -pad.z;
    const pilotE = pad.x + 14;
    const pilotU = pad.y + 1.7;
    sim.reset({ north: pilotN + 40, east: pilotE, up: pilotU, airspeedMs: 20, yawDeg: 180, armed: true, modePos: 2 });
    const sToward = sim.getState();
    assert.ok(Math.abs(sToward.status.distanceFromPilotM - 40) < 0.5, `distanceFromPilotM=${sToward.status.distanceFromPilotM}`);
    assert.equal(sToward.status.headingTowardPilot, true);
    sim.reset({ north: pilotN + 40, east: pilotE, up: pilotU, airspeedMs: 20, yawDeg: 0, armed: true, modePos: 2 });
    assert.equal(sim.getState().status.headingTowardPilot, false);

    // 3) AGL wind shear & thermal on valley (-35 m) and hilltop (+80 m)
    const simValley = new VTailFlightSim('airborne');
    simValley.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: () => -35.0,
      checkBuildingCollision: () => null,
    });
    // At up = 0 m over -35 m valley -> agl = 35 m -> full shear (100%) & full thermal
    simValley.reset({ north: 0, east: 45, up: 0.0, airspeedMs: 22, armed: true, modePos: 2 });
    simValley.setWind({ speedMs: 10, dirDeg: 90, shear: true, thermal: true });
    const wValley = simValley.getState().velocity.windVector;
    assert.ok(Math.abs(wValley[1] - 10.0) < 0.1, `valley 35 m AGL must get full wind, got ${wValley[1]}`);
    assert.ok(wValley[2] > 2.9, `valley 35 m AGL must get full thermal, got ${wValley[2]}`);

    // Hilltop +80 m at up = 82 m -> agl = 2 m -> strong shear reduction (< 50% of 10 m/s)
    simValley.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: () => 80.0,
      checkBuildingCollision: () => null,
    });
    simValley.reset({ north: 0, east: 45, up: 82.0, airspeedMs: 22, armed: true, modePos: 2 });
    simValley.setWind({ speedMs: 10, dirDeg: 90, shear: true, thermal: true });
    const wHill = simValley.getState().velocity.windVector;
    assert.ok(wHill[1] < 5.0, `hilltop 2 m AGL must apply surface shear (<5 m/s), got ${wHill[1]}`);
    assert.ok(wHill[2] < 0.3, `hilltop 2 m AGL must damp thermal near ground, got ${wHill[2]}`);

    // 4) Negative valley specificEnergyM does not clamp potential energy to 0
    simValley.setTerrainContext({
      mapId: 'rte_kulliyesi',
      ignoreDefaultBuildings: true,
      takeoffPad: null,
      getTerrainHeight: () => -40.0,
      checkBuildingCollision: () => null,
    });
    simValley.setWind('calm');
    simValley.reset({ north: 0, east: 0, up: -25.0, airspeedMs: 20.0, armed: true, modePos: 2 });
    const eLow = simValley.getState().performance.specificEnergyM;
    simValley.reset({ north: 0, east: 0, up: -10.0, airspeedMs: 20.0, armed: true, modePos: 2 });
    const eHigh = simValley.getState().performance.specificEnergyM;
    assert.ok(Math.abs((eHigh - eLow) - 15.0) < 0.05, `expected +15 m specificEnergyM in valley, got ${eHigh - eLow}`);

    // 5) Building crash reason prefers building.name and avoids leaking raw OSM IDs
    for (const [bldg, expectPat, forbidPat] of [
      [{ id: 'w684465694', name: 'M1 Mühendislik' }, /M1 Mühendislik binasına çarpıldı/, /w684465694/],
      [{ id: 'w684465694', name: '' }, /Kampüs binasına çarpıldı/, /w684465694/],
    ]) {
      const simB = new VTailFlightSim('runway');
      simB.setTerrainContext({
        mapId: 'rte_kulliyesi',
        ignoreDefaultBuildings: true,
        takeoffPad: null,
        getTerrainHeight: () => 10.0,
        checkBuildingCollision: (x, y, z, padM) => (
          x + padM >= -10 && x - padM <= 10 && z + padM >= -30 && z - padM <= -10 && y >= 7.5 && y <= 25.0 ? bldg : null
        ),
      });
      simB.reset({ north: 6, east: 0, up: 16.0, airspeedMs: 20.0, yawDeg: 0, armed: true, modePos: 2 });
      simB.setInput({ armedSwitch: true, modePos: 2, throttle: 0.65 });
      for (let i = 0; i < 60 && !simB.getState().status.crashed; i++) simB.step(DT);
      const sb = simB.getState();
      assert.equal(sb.status.crashed, true);
      assert.equal(sb.status.impact?.buildingId, 'w684465694');
      assert.match(sb.status.crashReason, expectPat);
      assert.doesNotMatch(sb.status.crashReason, forbidPat);
    }

    // 6) F4 5-point airframe envelope: wingtip grazing visible wall collides, flying 1.1 m clear does not
    const wallHit = (x, y, z, padM) => (
      x + padM >= 10.0 && x - padM <= 20.0 && z + padM >= -40.0 && z - padM <= -10.0 && y >= -2.0 && y <= 20.0
        ? { id: 'w_side', name: 'Yan Blok' }
        : null
    );
    const simTip = new VTailFlightSim('runway');
    simTip.setTerrainContext({ mapId: 'rte_kulliyesi', ignoreDefaultBuildings: true, takeoffPad: null, getTerrainHeight: () => 0, checkBuildingCollision: wallHit });
    simTip.reset({ north: 15, east: 9.45, up: 8.0, airspeedMs: 18.0, yawDeg: 0, armed: true, modePos: 2 });
    simTip.setInput({ armedSwitch: true, modePos: 2, throttle: 0.65 });
    for (let i = 0; i < 4; i++) simTip.step(DT);
    assert.equal(simTip.getState().status.crashed, true, 'right wingtip (east ~10.15 m) must collide with wall at east=10 m');

    const simClear = new VTailFlightSim('runway');
    simClear.setTerrainContext({ mapId: 'rte_kulliyesi', ignoreDefaultBuildings: true, takeoffPad: null, getTerrainHeight: () => 0, checkBuildingCollision: wallHit });
    simClear.reset({ north: 15, east: 8.15, up: 8.0, airspeedMs: 18.0, yawDeg: 0, armed: true, modePos: 2 });
    simClear.setInput({ armedSwitch: true, modePos: 2, throttle: 0.65 });
    for (let i = 0; i < 6; i++) simClear.step(DT);
    assert.equal(simClear.getState().status.crashed, false, 'wingtip ~1.15 m clear of wall must not collide');
  });
});
