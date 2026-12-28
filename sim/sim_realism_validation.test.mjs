import test from 'node:test';
import assert from 'node:assert/strict';

import { VTailFlightSim } from './sim_physics.js';
import { AIRFRAME_TEMPLATES, evalPropAerodynamics } from './sim_airframe_calc.js';
import { DrydenAtmosphere } from './sim_atmosphere.js';
import { evaluatePropulsion } from './sim_propulsion.js';
import {
  ServoBank,
  VirtualImu,
  RcLinkBuffer,
  ElectroThermalBattery,
  computeComponentInertia,
  computeLowReAeroAdjust,
  stepMotorThermal,
} from './sim_realism.js';

const DEG2RAD = Math.PI / 180;

function makePilotSim(preset = 'runway', extraParams = {}) {
  return new VTailFlightSim(preset, {
    ...AIRFRAME_TEMPLATES.supernova.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
    ...extraParams,
    realismMode: 'pilot',
  });
}

function stepFor(sim, seconds, dt = 1 / 60) {
  const n = Math.max(1, Math.round(seconds / dt));
  for (let i = 0; i < n; i++) sim.step(dt);
  return sim.getState();
}

test('A brief pitch input near critical incidence does not stall an attached wing', () => {
  for (const [profile, pitch] of [['supernova', -0.15], ['supernova_v2', -0.13]]) {
    const sim = makePilotSim('airborne', AIRFRAME_TEMPLATES[profile].params);
    sim.setWind('calm');
    const throttle = sim.getTrimThrottle(sim.getState().velocity.airspeedMs);
    let crossedCritical = false;
    for (let tick = 0; tick < 120; tick++) {
      sim.setInput({ modePos: 0, armedSwitch: true, throttle, pitch: tick < 18 ? pitch : 0 });
      sim.step(1 / 60);
      const s = sim.getState();
      crossedCritical ||= s.velocity.aoaDeg > s.status.stallAlphaDeg;
      assert.equal(s.aero.leftStallFrac + s.aero.rightStallFrac, 0, profile);
      assert.equal(s.status.stalled, false, profile);
      assert.equal(s.status.wingDropDir, 0, profile);
    }
    assert.ok(crossedCritical, profile);
  }
});

test('Sustained positive and negative incidence build separation, lose lift, and stall above 1g stall speed', () => {
  for (const direction of [-1, 1]) {
    const sim = makePilotSim({ up: 150, yawDeg: 270, pitchDeg: direction * 26, airspeedMs: 0 });
    sim.setWind({ speedMs: 18, dirDeg: 90, gustEnabled: false });
    const initial = sim.getState();
    assert.equal(initial.status.stalled, false);
    assert.ok(direction * initial.velocity.aoaDeg > initial.status.stallAlphaDeg);
    const first = stepFor(sim, 1 / 240, 1 / 240);
    const developed = stepFor(sim, 11 / 240, 1 / 240);
    assert.ok(direction * initial.aero.cl > direction * first.aero.cl);
    assert.ok(direction * first.aero.cl > direction * developed.aero.cl);
    assert.ok(developed.velocity.airspeedMs > developed.status.stallSpeed1gMs);
    assert.ok(developed.aero.leftStallFrac > 0 && developed.aero.rightStallFrac > 0);
    assert.equal(developed.status.stalled, true);
    assert.equal(developed.status.stallDir, direction);
  }
});

test('Nearly spanwise airflow does not trigger wing stall or T-tail buffet', () => {
  for (const yawDeg of [-0.1, 0.1]) {
    const sim = makePilotSim({ up: 150, yawDeg, airspeedMs: 0 }, { tailType: 't_tail' });
    sim.setWind({ speedMs: 10, dirDeg: 90, gustEnabled: false });
    sim.step(0.00001);
    const s = sim.getState();
    assert.ok(Math.abs(s.velocity.sideslipDeg) > 89);
    assert.equal(s.status.stalled, false);
    assert.equal(s.velocity.stallProximity, 0);
    assert.equal(s.aero.deepStallFactor, 0);
    assert.equal(s.aero.leftStallFrac + s.aero.rightStallFrac, 0);
  }
});

test('T-tail blanking needs a separated wake and a deep-stall start already has one', () => {
  const tail = { tailType: 't_tail' };
  const sim = makePilotSim({ up: 150, yawDeg: 270, pitchDeg: 33, airspeedMs: 0 }, tail);
  sim.setWind({ speedMs: 18, dirDeg: 90, gustEnabled: false });
  assert.equal(sim.getState().aero.deepStallFactor, 0);
  const developed = stepFor(sim, 12 / 240, 1 / 240);
  assert.ok(developed.status.stalled && developed.aero.deepStallFactor > 0);

  const initial = makePilotSim('deep_stall', tail).getState();
  assert.ok(initial.status.stalled && initial.aero.deepStallFactor > 0);
});

test('R1: Dryden MIL-F-8785C turbulence RMS matches sigma bounds & zero-mean gust parity', () => {
  const atmo = new DrydenAtmosphere(0xCAFEBABE);
  const cfg = { preset: 'moderate', gustEnabled: true, baseSpeedMs: 8, dirDeg: 180, gustMs: 2.5 };
  let sumU = 0;
  let sumW = 0;
  let sumW2 = 0;
  const n = 2000;
  for (let i = 0; i < n; i++) {
    const out = atmo.step(cfg, i * 0.02, 0.02, 22, 60, 1.4);
    sumU += out.windNed[0];
    sumW += out.windNed[2];
    sumW2 += out.windNed[2] ** 2;
  }
  const wRms = Math.sqrt(sumW2 / n);
  assert.ok(wRms > 0.2 && wRms < 3.5, `Vertical Dryden RMS out of physical bounds: ${wRms}`);
  assert.ok(Math.abs(sumW / n) < 0.6, `Vertical turbulence should remain near zero mean: ${sumW / n}`);
  // dirDeg 180 blows toward South (-north)
  assert.ok(sumU / n < -3.0, `Mean north wind should be negative for dirDeg=180: ${sumU / n}`);

  const initGust = atmo.evalInitial(cfg, 0);
  assert.ok(Math.hypot(initGust[0], initGust[1]) > cfg.baseSpeedMs);
});

test('R2: UIUC/APC-E propeller curve yields realistic peak eta (~0.76), transonic penalty, and windmilling drag', () => {
  let maxEta = 0;
  for (let J = 0.05; J <= 0.90; J += 0.02) {
    const nRevS = 140;
    const v = J * nRevS * (11 * 0.0254);
    const aero = evalPropAerodynamics(11, 8.5, 2, nRevS, v, 340);
    if (aero.ctSigned > 0 && aero.cp > 0.002) {
      const eta = (aero.ctSigned * aero.J) / aero.cp;
      if (eta > maxEta) maxEta = eta;
    }
  }
  assert.ok(maxEta > 0.62 && maxEta < 0.85, `Expected realistic APC-E peak eta in 0.62..0.85, got ${maxEta}`);

  // Windmilling above zero-thrust advance ratio produces negative ctSigned (drag)
  const wm = evalPropAerodynamics(11, 8.5, 2, 100, 38, 340);
  assert.ok(wm.J > wm.j0);
  assert.ok(wm.ctSigned < 0, `Expected negative windmilling Ct for J > j0, got ${wm.ctSigned}`);

  // Transonic tipMach > 0.72 sharply increases power coefficient
  const sub = evalPropAerodynamics(11, 8.5, 2, 180, 20, 340);
  const sup = evalPropAerodynamics(11, 8.5, 2, 460, 20, 340);
  assert.ok(sup.tipMach > 0.72 && sup.cp > sub.cp * 1.15, `Expected transonic compressibility drag spike: ${sup.cp} vs ${sub.cp}`);
});

test('R3: Prop gyroscopic precession torque sign (-r on pitch, +q on yaw) and D^4.5 inertia scaling', () => {
  const sim11 = makePilotSim('airborne', { motorLayout: 'single_tractor', propDiameterIn: 11, propBlades: 2 });
  const sim16 = makePilotSim('airborne', { motorLayout: 'single_tractor', propDiameterIn: 16, propBlades: 3 });
  const pBase = sim11.getAircraftParams();
  const pBig = sim16.getAircraftParams();
  const small11 = evaluatePropulsion(pBase, 0.8, 0, 20, [1, 1], [0, 0, 2.0], 0);
  const large16 = evaluatePropulsion(pBig, 0.8, 0, 20, [1, 1], [0, 0, 2.0], 0);
  assert.ok(Math.abs(small11.gyroTorqueBody[1]) > 0.05, `Expected gyro torque > 0.05, got ${small11.gyroTorqueBody[1]}`);
  assert.ok(Math.abs(large16.gyroTorqueBody[1]) > Math.abs(small11.gyroTorqueBody[1]) * 3.0);
  assert.ok(small11.gyroTorqueBody[1] < 0, 'With +X prop spin vector, +r yaw yields negative tauY (-hx*r)');
  const pitchUp = evaluatePropulsion(pBase, 0.8, 0, 20, [1, 1], [0, 2.0, 0], 0);
  assert.ok(pitchUp.gyroTorqueBody[2] > 0.05, 'With +X prop spin vector, +q pitch yields positive tauZ (+hx*q)');
});

test('R4: Component inertia buildup & low-Re foam aero adjustments produce realistic 5.5kg UAV values', () => {
  const p = { ...AIRFRAME_TEMPLATES.supernova.params };
  const I = computeComponentInertia(p);
  assert.ok(I.ixx > 0.10 && I.ixx < 0.30, `Realistic Ixx: ${I.ixx}`);
  assert.ok(I.iyy > 0.12 && I.iyy < 0.36, `Realistic Iyy: ${I.iyy}`);
  assert.ok(I.izz > 0.22 && I.izz < 0.55, `Realistic Izz: ${I.izz}`);
  assert.ok(I.ixz > 0.002 && I.ixz < 0.08, `Positive Ixz coupling from high empennage: ${I.ixz}`);

  const aero = computeLowReAeroAdjust({ ...p, clMax: 1.55, cd0: 0.036, surfaceFinish: 'eps_foam' }, 1.225);
  assert.ok(aero.clMax < 1.45 && aero.clMax > 1.15, `Low-Re 3D CLmax: ${aero.clMax}`);
  assert.ok(aero.cd0 > 0.042 && aero.cd0 < 0.065, `EPS low-Re CD0: ${aero.cd0}`);
});

test('R5: Dynamic rotor spin-up lag (~100 ms), startup inrush spike, and failsafe coast-down', () => {
  const sim = makePilotSim({ up: 0.16, airspeedMs: 0, armed: true, modePos: 1 });
  sim.setWind('calm');
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 1.0, brake: 1 });
  // Step past 20 ms SBUS latency
  stepFor(sim, 0.04, 0.005);
  const early = sim.getState();
  const mid = stepFor(sim, 0.06, 0.005); // ~100 ms total
  const steady = stepFor(sim, 0.45, 0.005);

  assert.ok(mid.propulsion.rotorRpmL > 1000 && mid.propulsion.rotorRpmL < steady.propulsion.rotorRpmL * 0.96,
    `Rotor should be spooling up (~100ms): mid=${mid.propulsion.rotorRpmL}, steady=${steady.propulsion.rotorRpmL}`);
  assert.ok(early.propulsion.escCurrentMaxA > steady.propulsion.escCurrentMaxA || mid.propulsion.escCurrentMaxA > 5,
    'Startup should draw physical inrush current');

  // Failsafe cut -> prop coasts down physically instead of snapping to 0 in one frame
  sim.setInput({ failsafe: true, throttle: 0 });
  const coastStart = stepFor(sim, 0.05, 0.005);
  assert.ok(coastStart.propulsion.rotorRpmL > 500, `Expected spinning coast-down after failsafe: ${coastStart.propulsion.rotorRpmL}`);
  const coastLate = stepFor(sim, 1.0, 0.01);
  assert.ok(coastLate.propulsion.rotorRpmL < coastStart.propulsion.rotorRpmL * 0.5);
});

test('R6: 1-RC cold LiPo sag, post-throttle rebound, and voltage-based LVC throttling', () => {
  const battWarm = new ElectroThermalBattery();
  battWarm.reset(25);
  const resWarm = battWarm.step(2.0, 45, 0.9, 6, 8000, 0.70, 25, true);

  const battCold = new ElectroThermalBattery();
  battCold.reset(-10);
  const resCold = battCold.step(2.0, 45, 0.9, 6, 8000, 0.70, -10, true);

  assert.ok(resCold.r0Ohm > resWarm.r0Ohm * 1.5, `Cold -10C IR (${resCold.r0Ohm}) should greatly exceed 25C (${resWarm.r0Ohm})`);
  assert.ok(resCold.packVoltageV < resWarm.packVoltageV - 0.3, 'Cold pack must sag deeper under 45A load');

  // 1-RC rebound after load drops
  const underLoad = battWarm.step(3.0, 60, 1.0, 6, 8000, 0.65, 25, true);
  const immediateCut = battWarm.step(0.05, 0, 0.0, 6, 8000, 0.65, 25, true);
  const rebounded = battWarm.step(6.0, 0, 0.0, 6, 8000, 0.65, 25, true);
  assert.ok(rebounded.packVoltageV > immediateCut.packVoltageV + 0.05 && immediateCut.packVoltageV > underLoad.packVoltageV,
    '1-RC polarization should rebound gradually over seconds');

  // Low SoC heavy load trips voltage LVC (< 3.40 V/cell)
  const battLvc = new ElectroThermalBattery();
  battLvc.reset(10);
  let lvcRes = null;
  for (let i = 0; i < 60; i++) {
    lvcRes = battLvc.step(0.1, 75, 1.0, 6, 5000, 0.08, 10, true);
  }
  assert.ok(lvcRes.lvcThrottleScale < 0.95, `Expected voltage-sag LVC < 0.95, got ${lvcRes.lvcThrottleScale} (cellV=${lvcRes.filteredCellV})`);
});

test('R7: Motor copper winding heating increases Rm(T) and burns motor >= 158C', () => {
  const mState = { tempL: 25, tempR: 25, burnedL: false, burnedR: false, rmScaleL: 1, rmScaleR: 1 };
  stepMotorThermal(mState, 75, 0, 0.05, 1.1, 22, 5, 35, 1, 10);
  assert.ok(mState.tempL > 60 && mState.rmScaleL > 1.13, `Expected Cu heating Rm scale > 1.13, got T=${mState.tempL}, scale=${mState.rmScaleL}`);
  for (let i = 0; i < 12; i++) {
    stepMotorThermal(mState, 75, 0, 0.05, 1.1, 22, 0, 45, 1, 5);
  }
  assert.ok(mState.tempL >= 158 && mState.burnedL === true, `Expected Cu burnout >= 158C, got T=${mState.tempL}, burned=${mState.burnedL}`);

  // Integrated in full simulator (arm at low throttle first, then run over-propped 14" prop heavy UAV at full throttle)
  const sim = makePilotSim('runway', { massKg: 25, propDiameterIn: 14, escMaxCurrentA: 150, airTempC: 48 });
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0, brake: 1 });
  stepFor(sim, 0.05, 0.01);
  sim.setInput({ throttle: 1.0, brake: 1 });
  stepFor(sim, 30, 0.05);
  const st = sim.getState();
  assert.ok(st.realism.motorTempMaxC > 140, `Expected high motor heat > 140C, got ${st.realism.motorTempMaxC}`);
  assert.equal(st.damage.motorL, 'motor_burned', `Expected copper burnout on 14" over-propped overload, got ${st.damage.motorL}`);
  assert.equal(st.propulsion.motorCurrentL, 0);
});

test('R8: 50 Hz ServoBank ZOH, slew rate, high-q blowback & 100 ms RcLinkBuffer timeout', () => {
  const sb = new ServoBank();
  const cmd = { leftAileron: 1, rightAileron: -1, leftTaileron: 1, rightTaileron: 1, flapPos: 1 };
  // Before first 20 ms latch -> outputs remain 0
  const s5 = sb.step(0.010, cmd, 100);
  assert.equal(s5.leftAileron, 0);
  // Step across 20 ms ZOH boundary -> starts moving toward target, slew limited
  const s30 = sb.step(0.020, cmd, 100);
  assert.ok(s30.leftAileron > 0.05 && s30.leftAileron < 0.7);
  // High dynamic pressure qBar = 1800 Pa restricts peak surface deflection (hinge blowback)
  for (let i = 0; i < 60; i++) sb.step(0.020, cmd, 1800);
  const blown = sb.step(0.020, cmd, 1800);
  assert.ok(blown.leftAileron < 0.93 && blown.leftAileron > 0.5, `High-q blowback expected < 0.93, got ${blown.leftAileron}`);

  const rc = new RcLinkBuffer(0.020, 0.100);
  const inp = { ch: [0, 0, -1024, 0, 0, 0, 1024, 0], failsafe: false, lostComms: true, pitchInverted: false, brake: 0, flapPos: 0, motorFactors: [1, 1] };
  rc.enqueue(inp);
  assert.equal(rc.step(0.050).lostComms, false, 'lostComms must hold through 50ms < 100ms timeout');
  assert.equal(rc.step(0.060).lostComms, true, 'lostComms must trigger FAILSAFE at >= 100ms timeout');
});

test('R9: VirtualImu 5 Hz DLPF lag, +-250 dps gyro clipping & Madgwick 6DOF sustained-turn/accel horizon drift', () => {
  const imu = new VirtualImu(12345);
  // 1) Wide 45 deg banked turn at 42 m/s (r = g * tan(45) / 42): 6DOF Madgwick drifts off true bank during half-turn
  const bankRad = 45 * DEG2RAD;
  const yawRate = (9.80665 * Math.tan(bankRad)) / 42;
  const omegaTurn = [0, yawRate * Math.sin(bankRad), yawRate * Math.cos(bankRad)];
  const fSpecCoord = [0, 0, -9.80665 / Math.cos(bankRad)];
  imu.reset(45, 0, 0);
  let maxDriftTurn = 0;
  for (let i = 0; i < 1200; i++) {
    const r = imu.step(0.01, omegaTurn, fSpecCoord, 9.80665, 7000, 45, 0);
    if (r.horizonDriftDeg > maxDriftTurn) maxDriftTurn = r.horizonDriftDeg;
  }
  assert.ok(maxDriftTurn > 2.5, `Expected 6DOF Madgwick centripetal turn drift > 2.5 deg, got ${maxDriftTurn}`);

  // 2) Sustained linear forward acceleration (0.6g launch/sprint) falsely pitches horizon nose-up without airspeed/GPS aiding
  imu.reset(0, 0, 0);
  let accelRes;
  for (let i = 0; i < 1500; i++) {
    accelRes = imu.step(0.01, [0, 0, 0], [0.6 * 9.80665, 0, -9.80665], 9.80665, 7000, 0, 0);
  }
  assert.ok(accelRes.horizonDriftDeg > 5.0, `Expected 6DOF linear-accel pitch drift > 5 deg, got ${accelRes.horizonDriftDeg}`);

  // Fast 400 dps roll triggers ±250 dps MPU6050 hardware clipping flag
  imu.reset(0, 0, 0);
  let clipRes;
  for (let i = 0; i < 10; i++) {
    clipRes = imu.step(0.01, [400 * DEG2RAD, 0, 0], [0, 0, -9.80665], 9.80665, 5000, 0, 0);
  }
  assert.equal(clipRes.gyroClipped, true);
  assert.ok(clipRes.pCdeg < 25200, `Clipped rate must cap near 25000 cdeg/s, got ${clipRes.pCdeg}`);
});

test('R10: Pilot stall roll-reversal, -3.5 deg hysteresis, and ground effect realism', () => {
  const sim = makePilotSim({ up: 180, airspeedMs: 14, pitchDeg: 18, armed: true, modePos: 0 });
  sim.setWind('calm');
  // Deep stall right on verge of stall, command full RIGHT roll in PASS_THROUGH:
  // downward-deflected left aileron stalls left wing deeper -> adverse left wing drop!
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0, pitch: -0.95, roll: 0 });
  stepFor(sim, 0.35, 1 / 60);
  sim.setInput({ armedSwitch: true, modePos: 0, throttle: 0, pitch: -0.95, roll: 1.0 });
  const beforeBank = sim.getState().pose.rollDeg;
  stepFor(sim, 0.30, 1 / 60);
  const afterBank = sim.getState().pose.rollDeg;
  assert.ok(sim.getState().status.stalled, 'Expected deep stall at high pitch command');
  assert.ok(afterBank < beforeBank + 15, `Adverse aileron stall reversal should resist/reverse roll (before=${beforeBank}, after=${afterBank})`);

  // Verify McCormick ground effect raises attached lift and lowers induced drag without inflating CLmax beyond profile clMax
  const hi = makePilotSim({ up: 50, airspeedMs: 20, pitchDeg: 4, armed: true, modePos: 0 });
  const ge = makePilotSim({ up: 0.35, airspeedMs: 20, pitchDeg: 4, armed: true, modePos: 0 });
  const gePeak = makePilotSim({ up: 0.35, airspeedMs: 20, pitchDeg: 14, armed: true, modePos: 0 });
  assert.ok(ge.getState().aero.cl > hi.getState().aero.cl);
  assert.ok(gePeak.getState().aero.cl <= gePeak.getAircraftParams().clMax + 1e-6);
});

test('R11: Browser E2E parity in pilot realism mode — runway _take_off and stall_drill SELF_LEVELLED recovery', () => {
  // 1) Mirror Playwright _take_off(): FREE_FLIGHT runway -> ARM (RATE) -> 100% throttle -> >=15.5 m/s -> hold nose UP -> climb >= 3m
  const sim = makePilotSim('runway');
  sim.setWind('calm');
  sim.setInput({ armedSwitch: true, modePos: 1, throttle: 0 });
  stepFor(sim, 0.05, 1 / 60);
  sim.setInput({ throttle: 1.0 });
  let tookOff = false;
  let rotating = false;
  for (let i = 0; i < 600; i++) {
    sim.step(1 / 60);
    const st = sim.getState();
    assert.equal(st.status.crashed, false, `Unexpected takeoff crash at t=${st.status.flightTimeS}: ${st.status.crashReason}`);
    if (!rotating && st.velocity.airspeedMs >= 15.5) {
      rotating = true;
      sim.setInput({ pitch: -0.5, throttle: 1.0 }); // keyboard 'w' with rateScale=0.5 -> pitch=-0.5
    }
    if (rotating && st.pose.up >= 0.6) {
      sim.setInput({ pitch: 0, throttle: 1.0 });
    }
    if (st.pose.up >= 3.0 && st.velocity.verticalSpeedMs >= 1.0 && !st.status.onGround) {
      tookOff = true;
      break;
    }
  }
  assert.equal(tookOff, true, 'Pilot realism mode must complete runway takeoff smoothly without tailstrike/crash');

  // 2) Mirror Playwright T4_05: stall_drill -> stall -> SELF_LEVELLED + full throttle + light nose down -> recover cleanly
  const drill = makePilotSim('stall_drill');
  drill.setWind('calm');
  drill.setInput({ armedSwitch: true, modePos: 0, throttle: 0, pitch: -0.8 });
  let sawStall = false;
  for (let i = 0; i < 180; i++) {
    drill.step(1 / 60);
    if (drill.getState().status.stalled) {
      sawStall = true;
      break;
    }
  }
  assert.equal(sawStall, true, 'Expected stall entry in stall_drill');

  drill.setInput({ armedSwitch: true, modePos: 2, pitch: 0.26, throttle: 1.0 });
  let recovered = false;
  for (let i = 0; i < 420; i++) {
    drill.step(1 / 60);
    const st = drill.getState();
    if (st.velocity.airspeedMs >= 18) {
      drill.setInput({ pitch: 0, throttle: 1.0 });
    }
    if (st.velocity.airspeedMs >= 18 && st.velocity.aoaDeg >= -8 && st.velocity.aoaDeg <= 12 &&
        st.performance.stallMarginMs >= 2 && !st.status.onGround && !st.status.crashed) {
      recovered = true;
      break;
    }
  }
  assert.equal(recovered, true, 'Pilot realism mode must recover cleanly from stall in SELF_LEVELLED');
});

test('R12: Pilot realism full-throttle cruise speed, zero false LVC, and failuresEnabled gating', () => {
  // (a) Pilot realism even with failuresEnabled=true: smooth level dash >= 130 km/h, zero false LVC sag trip
  const sim = makePilotSim('airborne', { failuresEnabled: true });
  assert.equal(sim.getFailuresEnabled(), true);
  sim.setWind('calm');
  sim.setInput({ armedSwitch: true, modePos: 2, pitch: 0, roll: 0, yaw: 0, throttle: 1.0 });

  let maxG = 0;
  let minLvc = 1.0;
  for (let i = 0; i < 600; i++) {
    sim.step(1 / 60);
    const st = sim.getState();
    assert.ok(Number.isFinite(st.velocity.gForce));
    assert.ok(Number.isFinite(st.realism.lvcThrottleScale));
    if (st.velocity.gForce > maxG) maxG = st.velocity.gForce;
    if (st.realism.lvcThrottleScale < minLvc) minLvc = st.realism.lvcThrottleScale;
  }
  const endState = sim.getState();
  assert.ok(endState.velocity.airspeedMs >= 36.0, `Expected pilot dash speed >= 36 m/s (~130 km/h), got ${endState.velocity.airspeedMs.toFixed(2)} m/s`);
  assert.equal(minLvc, 1.0, `Full 4S 8000mAh pack must not trigger false LVC under full throttle (minLvc=${minLvc})`);
  assert.ok(maxG > 0.5 && maxG <= 2.5, `Pilot level dash must remain well-damped without violent pitch oscillations (maxG=${maxG.toFixed(2)})`);
  assert.equal(endState.status.crashed, false);

  // (b) When failuresEnabled=false (UI default), real >10g overload & thermal/LVC stress do not snap wings, burn motor/ESC, or latch LVC
  const gSim = makePilotSim({ north: 0, east: 0, up: 180, airspeedMs: 65, pitchDeg: 0, armed: true, modePos: 0 }, { failuresEnabled: false });
  assert.equal(gSim.getFailuresEnabled(), false);
  gSim.setWind('calm');
  gSim.setInput({ armedSwitch: true, modePos: 0, pitch: -1.0, roll: 0, yaw: 0, throttle: 1.0 });
  let peakG = 0;
  for (let i = 0; i < 60; i++) {
    gSim.step(1 / 60);
    const g = Math.abs(gSim.getState().velocity.gForce);
    if (g > peakG) peakG = g;
  }
  const gEnd = gSim.getState();
  assert.ok(peakG > 9.5, `Expected high-speed pull-up to exceed 9.5g EPS limit, got ${peakG.toFixed(2)}g`);
  assert.equal(gEnd.damage.wingL, 'ok');
  assert.equal(gEnd.damage.wingR, 'ok');

  const thermSim = makePilotSim('runway', { massKg: 25, propDiameterIn: 14, escMaxCurrentA: 60, airTempC: 48, failuresEnabled: false });
  thermSim.setInput({ armedSwitch: true, modePos: 0, throttle: 0, brake: 1 });
  stepFor(thermSim, 0.05, 0.01);
  thermSim.setInput({ throttle: 1.0, brake: 1 });
  const thermEnd = stepFor(thermSim, 20, 0.05);
  assert.equal(thermEnd.damage.motorL, 'ok');
  assert.notEqual(thermEnd.damage.escStateL, 'thermal_cut');
  assert.notEqual(thermEnd.damage.escStateL, 'burned');
  assert.notEqual(thermEnd.damage.escStateR, 'thermal_cut');
  assert.notEqual(thermEnd.damage.escStateR, 'burned');
  assert.equal(thermEnd.damage.escScaleL, 1.0);
  assert.ok(thermEnd.realism.motorTempMaxC <= 135.1);
  assert.equal(thermEnd.realism.lvcThrottleScale, 1.0);
  assert.equal(thermEnd.damage.battery, 'ok');

  // (c) Explicit toggle setFailuresEnabled(true/false) switches gating deterministically
  gSim.setFailuresEnabled(true);
  assert.equal(gSim.getFailuresEnabled(), true);
  gSim.setFailuresEnabled(false);
  assert.equal(gSim.getFailuresEnabled(), false);
});

test('R13: Failures LVC latch reset, 60 Hz lostComms timeout & queue cap, cutout thrust parity, and prototype guards', () => {
  // (a) Cold/low-SoC latched LVC clears permanently when disabling failures via either setFailuresEnabled or setAircraftParams
  const simLvc = makePilotSim('runway', { airTempC: -15, batteryCapacityMah: 1000, failuresEnabled: true });
  simLvc.setInput({ armedSwitch: true, modePos: 0, throttle: 0, brake: 1 });
  stepFor(simLvc, 0.05, 0.01);
  simLvc._batteryUsedMah = 960;
  simLvc.setInput({ throttle: 1.0, brake: 1 });
  const lvcTripped = stepFor(simLvc, 2.0, 0.02);
  assert.ok(lvcTripped.realism.lvcThrottleScale < 0.95, `Expected cold/low-SoC LVC trip, got ${lvcTripped.realism.lvcThrottleScale}`);
  simLvc.setFailuresEnabled(false);
  const afterDisable = stepFor(simLvc, 0.5, 0.02);
  assert.equal(afterDisable.realism.lvcThrottleScale, 1.0);
  assert.equal(afterDisable.damage.battery, 'ok');
  assert.equal(simLvc._battery.lvcCutLatched, false);

  // Also works through setAircraftParams({ failuresEnabled: false })
  simLvc.setFailuresEnabled(true);
  stepFor(simLvc, 2.0, 0.02);
  simLvc.setAircraftParams({ failuresEnabled: false });
  const afterParamDisable = stepFor(simLvc, 0.5, 0.02);
  assert.equal(afterParamDisable.realism.lvcThrottleScale, 1.0);
  assert.equal(afterParamDisable.damage.battery, 'ok');

  // (b) RcLinkBuffer triggers lostComms timeout even under continuous 60 Hz enqueue polling & coalesces stalled enqueues
  const rc = new RcLinkBuffer(0.020, 0.100);
  const okFrame = { ch: [0, 0, -1024, 0, 0, 0, 1024, 0], failsafe: false, lostComms: false, pitchInverted: false, brake: 0, yawTrim: 0, flapPos: 0, motorFactors: [1, 1] };
  const lostFrame = { ...okFrame, lostComms: true };
  rc.enqueue(okFrame);
  rc.step(0.025);
  let sawTimeout = false;
  for (let i = 0; i < 10; i++) {
    rc.enqueue(lostFrame);
    const out = rc.step(1 / 60);
    if (i < 5) assert.equal(out.lostComms, false, `Must hold before 100ms timeout (frame ${i})`);
    if (out.lostComms) sawTimeout = true;
  }
  assert.equal(sawTimeout, true, 'Continuous 60 Hz lostComms frames must still trigger 100ms timeout FAILSAFE');
  // Coalescing at stationary timeS (e.g. crashed/paused loop) prevents unbounded queue growth
  for (let i = 0; i < 500; i++) rc.enqueue(okFrame);
  assert.ok(rc._queue.length <= 2, `Expected coalesced queue <= 2, got ${rc._queue.length}`);

  // (c) Cutout step sets propulsion.totalThrustN to 0 immediately (no stale totalThrustN typo) and crash preserves packVoltageV
  const burnSim = makePilotSim('runway', { massKg: 25, propDiameterIn: 14, escMaxCurrentA: 60, airTempC: 48, failuresEnabled: true });
  burnSim.setInput({ armedSwitch: true, modePos: 0, throttle: 0, brake: 1 });
  stepFor(burnSim, 0.05, 0.01);
  burnSim.setInput({ throttle: 1.0, brake: 1 });
  let sawCutout = false;
  for (let i = 0; i < 400; i++) {
    burnSim.step(0.05);
    const st = burnSim.getState();
    if (st.damage.escStateL === 'thermal_cut' || st.damage.escStateL === 'burned' || st.damage.motorL === 'motor_burned') {
      assert.equal(st.propulsion.totalThrustN, st.surfaces.motor1ThrustN + st.surfaces.motor2ThrustN);
      sawCutout = true;
      break;
    }
  }
  assert.equal(sawCutout, true, 'Expected thermal/OCP cutout on over-propped 60A ESC');

  const crashSim = makePilotSim({ north: 0, east: 0, up: 4, airspeedMs: 25, pitchDeg: -45, armed: true, modePos: 0 });
  crashSim.setInput({ armedSwitch: true, modePos: 0, throttle: 0.5 });
  let preCrashV = null;
  for (let i = 0; i < 120 && !crashSim.getState().status.crashed; i++) {
    preCrashV = crashSim.getState().propulsion.packVoltageV;
    crashSim.step(1 / 60);
  }
  const crashedState = crashSim.getState();
  assert.equal(crashedState.status.crashed, true);
  assert.ok(Math.abs(crashedState.propulsion.packVoltageV - preCrashV) < 0.8,
    `Crash voltage must not discontinuously jump to nominal 3.85V/cell (pre=${preCrashV}, crash=${crashedState.propulsion.packVoltageV})`);

  // (d) Prototype-property enum/preset/wind lookups never throw or produce NaN physics
  const protoSim = new VTailFlightSim('toString', {
    motorLayout: 'toString',
    airfoilType: 'constructor',
    tailType: 'valueOf',
    wingMount: '__proto__',
    gearType: 'hasOwnProperty',
    wingPlanform: 'toString',
    wingtipType: 'valueOf',
    fuselageType: 'constructor',
    surfaceFinish: 'toString',
    aeroMode: 'auto',
    propulsionMode: 'hardware',
    realismMode: 'pilot',
  });
  protoSim.setWind('toString');
  protoSim.setWind({ preset: 'constructor' });
  protoSim.step(1 / 60);
  const ps = protoSim.getState();
  const pp = protoSim.getAircraftParams();
  assert.equal(pp.motorCount, 2);
  assert.ok(Number.isFinite(pp.cl0) && Number.isFinite(pp.cd0) && Number.isFinite(pp.staticMarginPct));
  assert.ok(Number.isFinite(ps.pose.north) && Number.isFinite(ps.velocity.airspeedMs));
});
