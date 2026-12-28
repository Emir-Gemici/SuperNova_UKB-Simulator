import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AIRFOIL_LIBRARY,
  TAIL_TYPES,
  MOTOR_LAYOUTS,
  WING_MOUNTS,
  GEAR_TYPES,
  WING_PLANFORMS,
  WINGTIP_TYPES,
  FUSELAGE_TYPES,
  SURFACE_FINISHES,
  VISUAL_MODELS,
  AIRFRAME_TEMPLATES,
  computeIsaAtmosphere,
  solveBrushlessPropPoint,
  deriveAeroFromGeometry,
  computeAirframeSummary,
} from './sim_airframe_calc.js';
import { buildAircraftParams, computePerformanceMetrics, VTailFlightSim } from './sim_physics.js';
import { VTailRenderer } from './sim_renderer.js';

function makeCompactMockGlCanvas(w = 1024, h = 576) {
  let errCount = 0;
  let drawCalls = 0;
  const nonFinite = [];
  const gl = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'VERTEX_SHADER') return 0x8b31;
      if (prop === 'FRAGMENT_SHADER') return 0x8b30;
      if (prop === 'COMPILE_STATUS' || prop === 'LINK_STATUS') return 0x8b81;
      if (prop === 'NO_ERROR') return 0;
      if (prop === 'getError') return () => (errCount ? 0x0502 : 0);
      if (prop === 'getParameter') return () => 'MockRTX-WebGL2';
      if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
      if (prop === 'getShaderInfoLog' || prop === 'getProgramInfoLog') return () => '';
      if (prop === 'createShader' || prop === 'createProgram' || prop === 'createVertexArray' || prop === 'createBuffer' || prop === 'createTexture') {
        return () => ({});
      }
      if (prop === 'getUniformLocation') return (_p, name) => ({ name });
      if (prop === 'drawElements') return () => { drawCalls++; };
      if (prop === 'uniformMatrix4fv' || prop === 'uniformMatrix3fv' || prop === 'uniform3fv' || prop === 'uniform4fv' || prop === 'uniform1f') {
        return (_loc, ...rest) => {
          const val = rest[rest.length - 1];
          if (typeof val === 'number' && !Number.isFinite(val)) nonFinite.push(val);
          else if (val && typeof val.length === 'number') {
            for (let i = 0; i < val.length; i++) {
              if (!Number.isFinite(val[i])) nonFinite.push(val[i]);
            }
          }
        };
      }
      return () => {};
    },
  });
  return {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    getBoundingClientRect: () => ({ width: w, height: h }),
    getContext: type => (type === 'webgl2' ? gl : null),
    _stats: () => ({ drawCalls, errCount, nonFinite }),
  };
}

function makeHudCanvasSpy(w = 1024, h = 576) {
  const ctx = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'measureText') return txt => ({ width: String(txt || '').length * 7 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop: () => {} });
      return () => {};
    },
    set() { return true; },
  });
  return {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    getBoundingClientRect: () => ({ width: w, height: h }),
    getContext: () => ctx,
  };
}

test('Brushless motor-LiPo-ESC-prop solver scales RPM, thrust, current, and unloading physically', () => {
  const base = {
    motorLayout: 'twin_wing',
    batteryCellsS: 6,
    batteryCapacityMah: 6000,
    motorKv: 525,
    motorRmOhm: 0.050,
    escMaxCurrentA: 80,
    propDiameterIn: 11,
    propPitchInHw: 9,
    propBlades: 2,
  };
  const s4 = solveBrushlessPropPoint({ ...base, batteryCellsS: 4 }, 1, 0, 1.225, 2);
  const s6 = solveBrushlessPropPoint(base, 1, 0, 1.225, 2);
  const s8 = solveBrushlessPropPoint({ ...base, batteryCellsS: 8 }, 1, 0, 1.225, 2);
  assert.ok(s4.rpm < s6.rpm && s6.rpm < s8.rpm);
  assert.ok(s4.thrustPerMotorN < s6.thrustPerMotorN && s6.thrustPerMotorN < s8.thrustPerMotorN);
  assert.ok(s4.zeroThrustSpeedMs < s6.zeroThrustSpeedMs && s6.zeroThrustSpeedMs < s8.zeroThrustSpeedMs);

  const kvHigh = solveBrushlessPropPoint({ ...base, motorKv: 720 }, 1, 0, 1.225, 2);
  assert.ok(kvHigh.rpm > s6.rpm && kvHigh.thrustPerMotorN > s6.thrustPerMotorN);

  const bigProp = solveBrushlessPropPoint({ ...base, propDiameterIn: 13, propPitchInHw: 10, motorKv: 650, escMaxCurrentA: 45 }, 1, 0, 1.225, 1);
  assert.equal(bigProp.escLimited, true);
  assert.ok(bigProp.currentPerMotorA <= 45.05);

  const cruise = solveBrushlessPropPoint(base, 1, 25, 1.225, 2);
  assert.ok(cruise.rpm > s6.rpm, 'Forward inflow should unload motor and raise RPM');
  assert.ok(cruise.thrustPerMotorN < s6.thrustPerMotorN, 'Static thrust exceeds moving thrust below J0');
});

test('ISA atmosphere lowers air density at high elevation/temperature and increases stall speed & takeoff roll', () => {
  const sea = computeIsaAtmosphere(0, 15);
  assert.ok(Math.abs(sea.rho - 1.225) < 1e-4);

  const hotHigh = computeIsaAtmosphere(950, 35);
  assert.ok(hotHigh.rho < 1.08 && hotHigh.densityAltitudeM > 1400);

  const mSea = computePerformanceMetrics({ ...AIRFRAME_TEMPLATES.teknofest_twin_boom.params, propulsionMode: 'hardware', aeroMode: 'auto' });
  const mHigh = computePerformanceMetrics({ ...AIRFRAME_TEMPLATES.teknofest_twin_boom.params, fieldElevationM: 950, airTempC: 35, propulsionMode: 'hardware', aeroMode: 'auto' });
  assert.ok(mHigh.stallSpeed1gMs > mSea.stallSpeed1gMs + 0.5);
  assert.ok(mHigh.takeoffDistanceM > mSea.takeoffDistanceM);
});

test('deriveAeroFromGeometry matches calibrated SuperNova V-Tail baseline and computes all 6 Teknofest templates cleanly', () => {
  const defAero = deriveAeroFromGeometry(AIRFRAME_TEMPLATES.supernova_vtail.params);
  assert.equal(defAero.cl0, 0.22);
  assert.ok(Math.abs(defAero.clAlpha - 4.40) < 0.02);
  assert.equal(defAero.clMax, 1.28);
  assert.ok(Math.abs(defAero.cd0 - 0.032) < 1e-4);
  assert.ok(Math.abs(defAero.oswaldE - 0.78) < 0.01);
  assert.equal(defAero.staticMarginPct, 14);

  for (const [id, tpl] of Object.entries(AIRFRAME_TEMPLATES)) {
    const sim = new VTailFlightSim('airborne', { ...tpl.params, propulsionMode: 'hardware', aeroMode: 'auto' });
    const p = sim.getAircraftParams();
    const sum = computeAirframeSummary(p);
    assert.ok(sum.stallSpeed1gMs > 5 && sum.maxLevelSpeedMs > sum.stallSpeed1gMs, `${id} invalid speed envelope`);
    assert.ok(sum.estFlightTimeMin > 3 && sum.estRangeKm > 2, `${id} invalid endurance`);
    const st = sim.getState();
    assert.ok(Number.isFinite(st.propulsion.packVoltageV) && Number.isFinite(st.aero.staticMarginPct));
  }
});

test('Multi-motor layouts: single tractor produces roll torque and P-factor yaw, pushers have zero wing propwash', () => {
  const tractor = new VTailFlightSim({ north: 0, east: 0, up: 120, airspeedMs: 14, pitchDeg: 10, armed: true, modePos: 0 }, {
    ...AIRFRAME_TEMPLATES.classic_trainer.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
  });
  tractor.setWind('calm');
  tractor.setInput({ armedSwitch: true, modePos: 0, throttle: 1, roll: 0, pitch: 0, yaw: 0 });
  for (let i = 0; i < 15; i++) tractor.step(1 / 60);
  const stT = tractor.getState();
  assert.equal(stT.propulsion.motorCount, 1);
  assert.equal(stT.surfaces.motor2ThrustN, 0);
  assert.ok(stT.surfaces.motor1ThrustN > 15);
  assert.ok(stT.aero.propwashMs > 0.5);
  assert.ok(stT.pose.rollDeg < -0.1, `Expected left roll reaction torque, got ${stT.pose.rollDeg}`);
  assert.ok(stT.pose.yawDeg > 180 && stT.pose.yawDeg < 359.8, `Expected left P-factor/spiral yaw, got ${stT.pose.yawDeg}`);

  const pusher = new VTailFlightSim('airborne', {
    ...AIRFRAME_TEMPLATES.teknofest_twin_boom.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
  });
  pusher.setInput({ armedSwitch: true, modePos: 2, throttle: 1 });
  pusher.step(0.05);
  const stP = pusher.getState();
  assert.equal(stP.aero.propwashMs, 0);
  assert.equal(stP.propulsion.motorCount, 1);
  assert.equal(stP.surfaces.motor2ThrustN, 0);
});

test('All 6 tailTypes function physically: T-tail deep stall, flying wing elevons, twin boom, cruciform, conventional', () => {
  // 1) T-Tail experiences deepStallFactor elevation at very high AoA
  const ttail = new VTailFlightSim({ north: 0, east: 0, up: 250, airspeedMs: 14, pitchDeg: 32, armed: true, modePos: 0 }, {
    ...AIRFRAME_TEMPLATES.ttail_trainer.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
  });
  ttail.setWind('calm');
  ttail.setInput({ armedSwitch: true, modePos: 0, pitch: -1, throttle: 0.2 });
  let peakDeep = 0;
  for (let i = 0; i < 60; i++) {
    ttail.step(1 / 60);
    peakDeep = Math.max(peakDeep, ttail.getState().aero.deepStallFactor);
  }
  assert.ok(peakDeep > 0.35, `Expected T-tail deepStallFactor > 0.35, got ${peakDeep}`);

  // 2) Flying wing drives elevons via leftAileron/rightAileron while tailerons remain 0
  const fw = new VTailFlightSim('hand_launch', {
    ...AIRFRAME_TEMPLATES.flying_wing_delta.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
  });
  fw.setInput({ armedSwitch: true, modePos: 0, pitch: -0.8, roll: 0, throttle: 0.8 });
  fw.step(1 / 60);
  const sFw = fw.getState();
  assert.ok(sFw.surfaces.leftAileron > 0.4 && sFw.surfaces.rightAileron > 0.4);
  assert.equal(sFw.surfaces.leftTaileron, 0);
  assert.equal(sFw.surfaces.rightTaileron, 0);

  // 3) Every tail type runs 1 second airborne cleanly without NaN
  for (const tId of Object.keys(TAIL_TYPES)) {
    const sim = new VTailFlightSim('airborne', { tailType: tId, aeroMode: 'auto' });
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: sim.getTrimThrottle(25) });
    for (let i = 0; i < 60; i++) sim.step(1 / 60);
    const s = sim.getState();
    assert.ok(Number.isFinite(s.velocity.airspeedMs) && !s.status.crashed, `${tId} crashed prematurely`);
  }
});

test('3-stage flaps lower stall speed & raise C_L; aft CG lowers static margin; taildragger, belly gear & hand_launch behave physically', () => {
  // Flaps
  const fSim = new VTailFlightSim('airborne', {
    ...AIRFRAME_TEMPLATES.classic_trainer.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
  });
  fSim.setWind('calm');
  fSim.setInput({ flapPos: 0, armedSwitch: true, modePos: 0, throttle: 0 });
  fSim.step(1 / 60);
  const cl0 = fSim.getState().aero.cl;
  fSim.setInput({ flapPos: 1.0 });
  fSim.step(1 / 60);
  const cl1 = fSim.getState().aero.cl;
  assert.ok(cl1 > cl0 + 0.18, `Expected inboard 40%-span flap CL increase > 0.18, got ${cl1 - cl0}`);
  const mF = computeAirframeSummary(fSim.getAircraftParams());
  assert.ok(mF.stallSpeedFlapMs < mF.stallSpeed1gMs - 0.8);

  // Aft CG static margin & warning
  const mAft = computeAirframeSummary({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, cgOffsetMacPct: 12, aeroMode: 'auto' });
  assert.ok(mAft.staticMarginPct < 3.0);
  assert.ok(mAft.warnings.some(w => w.includes('Statik Marj')));

  // Taildragger nose-up ground posture & hand_launch start
  const td = new VTailFlightSim('runway', { ...AIRFRAME_TEMPLATES.acro_taildragger.params, propulsionMode: 'hardware', aeroMode: 'auto' });
  for (let i = 0; i < 60; i++) td.step(1 / 60);
  const tdState = td.getState();
  assert.ok(tdState.pose.pitchDeg > 4.5 && tdState.pose.pitchDeg < 11, `Expected taildragger nose-up sit, got ${tdState.pose.pitchDeg}`);

  const hl = new VTailFlightSim('hand_launch', { ...AIRFRAME_TEMPLATES.flying_wing_delta.params, propulsionMode: 'hardware', aeroMode: 'auto' });
  const hlState = hl.getState();
  assert.ok(hlState.pose.up >= 1.5 && hlState.pose.pitchDeg > 10 && hlState.velocity.airspeedMs >= 12);
});

test('VTailRenderer renders all 7 tailTypes, 4 motorLayouts, wingtips, flaps and 3 gearTypes with gl.getError() === 0', () => {
  const glCanvas = makeCompactMockGlCanvas();
  const hudCanvas = makeHudCanvasSpy();
  const renderer = new VTailRenderer(glCanvas, hudCanvas);

  const sampleState = (tailType, motorLayout, hasFlaps) => ({
    pose: { north: 0, east: 0, up: 40, rollDeg: 5, pitchDeg: 3, yawDeg: 45, webglPos: [0, 40, 0], forward: [0.7, 0.05, -0.7], right: [0.7, 0, 0.7], upVec: [0, 1, 0] },
    velocity: { airspeedMs: 25, airspeedKmh: 90, groundspeedMs: 25, verticalSpeedMs: 0.2, aoaDeg: 3, sideslipDeg: 0, gForce: 1, windVector: [0, 0, 0], windSpeedMs: 0, windDirDeg: 180 },
    performance: { specificEnergyM: 70, specificExcessPowerMs: 2, turnRateDegS: 0, turnRadiusM: null, cornerSpeedMs: 29, accelStallSpeedMs: 14.6, stallMarginMs: 10 },
    propulsion: { totalThrustN: 20, propPitchSpeedMs: 45, powerW: 600, currentA: 28, packVoltageV: 22.1, batteryRemainingPct: 92, motorCount: MOTOR_LAYOUTS[motorLayout].motorCount, motorLayout, rotorRpmL: 8500, rotorRpmR: MOTOR_LAYOUTS[motorLayout].motorCount === 2 ? 0 : 0 },
    aero: { cl: 0.5, cd: 0.04, leftStallFrac: 0, rightStallFrac: 0, deepStallFactor: 0, tailType, wingMount: 'high', flapPos: hasFlaps ? 0.5 : 0 },
    surfaces: { leftAileron: 0.2, rightAileron: -0.2, leftTaileron: 0.15, rightTaileron: -0.1, flapPos: hasFlaps ? 0.5 : 0, propRpm: 8500 },
    fc: { state: 2, stateName: 'SELF_LEVELLED', armed: true, modePos: 2, modeName: 'SELF_LEVELLED', failsafe: false, lostComms: false },
    status: { onGround: false, onRunway: false, inGroundEffect: false, stalled: false, stallAlphaDeg: 15, stallSeverity: 0, crashed: false, flightTimeS: 5, distanceFromPilotM: 120, headingTowardPilot: false },
  });

  const tipIds = Object.keys(WINGTIP_TYPES);
  let idx = 0;
  for (const tailType of Object.keys(TAIL_TYPES)) {
    for (const motorLayout of Object.keys(MOTOR_LAYOUTS)) {
      for (const gearType of Object.keys(GEAR_TYPES)) {
        const hasFlaps = tailType !== 'flying_wing';
        renderer.setAircraftGeometry({
          wingspanM: 1.6, wingAreaM2: 0.4, tailType, motorLayout,
          wingMount: Object.keys(WING_MOUNTS)[idx % 3],
          wingtipType: tipIds[idx % tipIds.length],
          wingDihedralDeg: idx % 2 ? 15 : 0,
          tailArmRatio: 1.15,
          hasFlaps, gearType, propDiameterIn: 13,
        });
        idx++;
        renderer.render(sampleState(tailType, motorLayout, hasFlaps), 1 / 60);
      }
    }
  }
  const stats = glCanvas._stats();
  assert.equal(stats.errCount, 0);
  assert.equal(stats.nonFinite.length, 0);
  assert.ok(stats.drawCalls > 120);
  renderer.dispose();
});

test('Inverted V-tail commands right yaw cleanly with opposite roll coupling vs upright V-tail', () => {
  const pulse = tailType => {
    const sim = new VTailFlightSim({ north: 0, east: 0, up: 120, airspeedMs: 25, armed: true, modePos: 0 }, { tailType, aeroMode: 'auto' });
    sim.setWind('calm');
    sim.setInput({ armedSwitch: true, modePos: 0, yaw: 1.0, roll: 0, pitch: 0, throttle: 0 });
    sim.step(0.02);
    return sim.getState();
  };
  const upright = pulse('v_tail');
  const inverted = pulse('inverted_v_tail');
  assert.ok(upright.pose.yawDeg > 0 && upright.pose.yawDeg < 20, `upright yaw=${upright.pose.yawDeg}`);
  assert.ok(inverted.pose.yawDeg > 0 && inverted.pose.yawDeg < 20, `inverted yaw=${inverted.pose.yawDeg}`);
  assert.ok(inverted.pose.rollDeg > 0 && upright.pose.rollDeg < 0, `Expected opposite roll coupling: inv=${inverted.pose.rollDeg}, up=${upright.pose.rollDeg}`);
});

test('Planform, wingtip, fuselage, finish, pod drag, washout, tailArm, aileron diff & payload physics behave accurately', () => {
  const ellip = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, wingPlanform: 'elliptical' });
  const taper = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, wingPlanform: 'tapered' });
  const rect = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, wingPlanform: 'rectangular' });
  const delta = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, wingPlanform: 'delta' });
  assert.ok(ellip.oswaldE > taper.oswaldE && taper.oswaldE > rect.oswaldE);
  assert.ok(delta.stallAlphaDeg > taper.stallAlphaDeg + 3);

  const mStd = computePerformanceMetrics({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, wingtipType: 'standard', aeroMode: 'auto' });
  const mWinglet = computePerformanceMetrics({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, wingtipType: 'winglet', aeroMode: 'auto' });
  assert.ok(mWinglet.maxLiftToDrag > mStd.maxLiftToDrag, `Expected winglet L/D ${mWinglet.maxLiftToDrag} > ${mStd.maxLiftToDrag}`);

  const fStream = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, fuselageType: 'streamlined' });
  const fBox = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, fuselageType: 'boxy_trainer' });
  const fPod = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, externalPodDrag: true });
  const fSmooth = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, surfaceFinish: 'composite_smooth' });
  const fFoam = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, surfaceFinish: 'epo_foam' });
  const fEps = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, surfaceFinish: 'eps_foam' });
  assert.ok(fBox.cd0 > fStream.cd0 && fPod.cd0 > fStream.cd0);
  assert.ok(fEps.cd0 > fFoam.cd0 && fFoam.cd0 > fStream.cd0 && fStream.cd0 > fSmooth.cd0);

  // Tail arm ratio scales static margin
  const mShort = computeAirframeSummary({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, tailArmRatio: 0.85, aeroMode: 'auto' });
  const mLong = computeAirframeSummary({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, tailArmRatio: 1.35, aeroMode: 'auto' });
  assert.ok(mLong.staticMarginPct > mShort.staticMarginPct + 5);

  // Wing washout delays tip stall relative to flat wing
  const simFlat = new VTailFlightSim({ north: 0, east: 0, up: 120, airspeedMs: 18, pitchDeg: 14, armed: true, modePos: 0 }, { wingWashoutDeg: 0, aeroMode: 'auto' });
  const simWash = new VTailFlightSim({ north: 0, east: 0, up: 120, airspeedMs: 18, pitchDeg: 14, armed: true, modePos: 0 }, { wingWashoutDeg: 4, aeroMode: 'auto' });
  simFlat.setWind('calm'); simWash.setWind('calm');
  simFlat.setInput({ pitch: -0.15 }); simWash.setInput({ pitch: -0.15 });
  for (let i = 0; i < 6; i++) { simFlat.step(1 / 60); simWash.step(1 / 60); }
  assert.ok(simWash.getState().aero.leftStallFrac <= simFlat.getState().aero.leftStallFrac);

  // Aileron differential reduces adverse yaw magnitude on pure roll impulse
  const rollImpulse = diff => {
    const s = new VTailFlightSim({ north: 0, east: 0, up: 150, airspeedMs: 25, pitchDeg: 4, armed: true, modePos: 0 }, { aileronDiffPct: diff, aeroMode: 'auto' });
    s.setWind('calm');
    s.setInput({ roll: 0.8 });
    s.step(0.02);
    const y = s.getState().pose.yawDeg;
    return y > 180 ? y - 360 : y;
  };
  assert.ok(Math.abs(rollImpulse(50)) < Math.abs(rollImpulse(0)));

  // Payload mass increases stall speed, reduces T/W, without overwriting dry massKg
  const mEmpty = computePerformanceMetrics({ ...AIRFRAME_TEMPLATES.tb2_inverted_v.params, propulsionMode: 'hardware', aeroMode: 'auto' });
  const mLoaded = computePerformanceMetrics({ ...AIRFRAME_TEMPLATES.tb2_inverted_v.params, payloadMassKg: 2.5, propulsionMode: 'hardware', aeroMode: 'auto' });
  assert.equal(mLoaded.effectiveMassKg, 7.5);
  assert.ok(mLoaded.stallSpeed1gMs > mEmpty.stallSpeed1gMs + 1.5);
  assert.ok(mLoaded.thrustToWeight < mEmpty.thrustToWeight);
});

test('NACA 4412 airfoil and real SuperNova 5.5kg 4S 900KV 11x8.5 15deg-dihedral template yield accurate physics and 3D render', () => {
  const sn = AIRFRAME_TEMPLATES.supernova.params;
  const snAero = deriveAeroFromGeometry(sn);
  const a4412Only = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, airfoilType: 'naca_4412' });
  const a2412 = deriveAeroFromGeometry(AIRFRAME_TEMPLATES.supernova_vtail.params);
  const a4415 = deriveAeroFromGeometry({ ...AIRFRAME_TEMPLATES.supernova_vtail.params, airfoilType: 'naca_4415' });

  assert.equal(snAero.airfoil.id, 'naca_4412');
  assert.equal(snAero.cl0, 0.38);
  assert.equal(snAero.clMax, 1.48);
  assert.equal(snAero.stallAlphaDeg, 16.0);
  assert.equal(a4412Only.stallAlphaDeg, 15.5);
  assert.equal(snAero.wingDihedralDeg, 15);
  assert.ok(a4412Only.cd0 > a2412.cd0 && a4412Only.cd0 < a4415.cd0);

  const pSn = new VTailFlightSim('airborne', { ...sn, propulsionMode: 'hardware', aeroMode: 'auto' }).getAircraftParams();
  const sumSn = computeAirframeSummary(pSn);
  assert.equal(pSn.massKg, 5.5);
  assert.equal(pSn.wingDihedralDeg, 15);
  assert.equal(pSn.wingPlanform, 'rectangular');
  assert.equal(pSn.surfaceFinish, 'eps_foam');
  assert.equal(pSn.gearType, 'tricycle');
  assert.equal(pSn.hasFlaps, false);
  assert.equal(pSn.propDiameterIn, 11);
  assert.equal(pSn.propPitchInHw, 8.5);
  assert.equal(pSn.propBlades, 2);
  assert.equal(sumSn.escLimited, false);
  assert.ok(sumSn.stallSpeed1gMs < 13.5 && sumSn.stallSpeed1gMs > 12.5);
  assert.ok(sumSn.thrustToWeight > 0.80 && sumSn.thrustToWeight < 1.0 && sumSn.maxLevelSpeedMs > 36);

  const glCanvas = makeCompactMockGlCanvas();
  const hudCanvas = makeHudCanvasSpy();
  const renderer = new VTailRenderer(glCanvas, hudCanvas);
  renderer.setAircraftGeometry(pSn);
  assert.equal(renderer.getAircraftGeometry().wingDihedralDeg, 15);
  renderer.render(new VTailFlightSim('runway', pSn).getState(), 1 / 60);
  assert.equal(glCanvas._stats().errCount, 0);
  renderer.dispose();
});

test('PWM winding current, DC pack voltage, cruise endurance and integrated charge agree', () => {
  const sim = new VTailFlightSim('airborne', {...AIRFRAME_TEMPLATES.supernova.params, propulsionMode: 'hardware', aeroMode: 'auto'});
  const p = sim.getAircraftParams();
  const resistance = p.batteryCellsS * 0.004 * 5000 / p.batteryCapacityMah;
  for (const duty of [0, 0.3, 0.6, 1]) {
    const pt = solveBrushlessPropPoint(p, duty, 15, p.rho, 2);
    assert.equal(pt.packCurrentA, duty * pt.totalCurrentA);
    assert.equal(pt.packVoltageV, Math.max(2.8 * p.batteryCellsS, 3.85 * p.batteryCellsS - resistance * pt.packCurrentA));
    assert.equal(pt.elecPowerW, pt.packVoltageV * pt.packCurrentA);
  }
  const estimate = computeAirframeSummary(p);
  const cruise = solveBrushlessPropPoint(p, sim.getTrimThrottle(p.cruiseSpeedMs) ** 0.75, p.cruiseSpeedMs, p.rho, 2);
  assert.ok(Math.abs(estimate.cruiseCurrentA - cruise.packCurrentA) < 0.02);
  assert.ok(Math.abs(estimate.estFlightTimeMin - 0.048 * p.batteryCapacityMah / estimate.cruiseCurrentA) < 1e-6);
  sim.setInput({throttle: 0.55, modePos: 2});
  let mah = 0;
  for (let i = 0; i < 600; i++) {
    sim.step(1/600);
    const v = sim.getState().propulsion;
    assert.ok(Math.abs(v.currentA - v.powerW / v.packVoltageV) < 1e-8);
    mah += (v.powerW / v.packVoltageV) / 2160;
  }
  const used = (100 - sim.getState().propulsion.batteryRemainingPct) * p.batteryCapacityMah / 100;
  assert.ok(mah > 0.5 && Math.abs(mah - used) / mah < 0.005);
});

test('Integrated flap lift agrees with the profile stall-speed increment; ground roll uses unloaded wheels', () => {
  function atFlap(flapPos) {
    const sim = new VTailFlightSim('airborne', {hasFlaps: true});
    sim.setInput({flapPos, modePos: 0});
    sim.step(0.00001);
    return sim.getState().aero.cl;
  }
  const p = new VTailFlightSim('runway', {hasFlaps: true}).getAircraftParams();
  const m = computeAirframeSummary(p);
  const delta = p.clMax * ((m.stallSpeed1gMs / m.stallSpeedFlapMs) ** 2 - 1);
  assert.ok(Math.abs(delta - 0.38) < 1e-8);
  assert.ok(Math.abs(atFlap(1) - atFlap(0) - delta) < 0.02);
  const vh = 1.15 * m.stallSpeed1gMs, v = 0.7 * vh;
  const qS = 0.5 * p.rho * v ** 2 * p.wingAreaM2;
  const weight = m.effectiveMassKg * p.gravity;
  const drag = qS * (p.cd0 + p.cl0 ** 2 / (Math.PI * m.aspectRatio * p.oswaldE));
  const thrust = m.motorCount * m.staticThrustPerMotorN * Math.max(0, 1 - (v / m.propPitchSpeedMs) ** 1.75);
  const accel = (thrust - drag - 0.035 * Math.max(0, weight - qS * p.cl0)) / m.effectiveMassKg;
  assert.ok(Math.abs(m.takeoffDistanceM - vh ** 2 / (2 * accel)) < 0.01);
});

test('SuperNova v2 and v3 CAD templates have valid parameters, zero warnings, stable flight, and preserve SuperNova v1 35-key manifest', () => {
  assert.ok(Object.hasOwn(VISUAL_MODELS, 'classic'));
  assert.ok(Object.hasOwn(VISUAL_MODELS, 'supernova_v2'));
  assert.ok(Object.hasOwn(VISUAL_MODELS, 'supernova_v3'));

  // SuperNova v1 manifest must stay untouched at 35 keys without visualModel
  assert.equal(Object.hasOwn(AIRFRAME_TEMPLATES.supernova.params, 'visualModel'), false);
  assert.equal(Object.keys(AIRFRAME_TEMPLATES.supernova.params).length, 35);

  const ids = Object.keys(AIRFRAME_TEMPLATES);
  assert.equal(ids[0], 'supernova');
  assert.equal(ids[1], 'supernova_v2');
  assert.equal(ids[2], 'supernova_v3');

  for (const [id, expectedVm] of [['supernova_v2', 'supernova_v2'], ['supernova_v3', 'supernova_v3']]) {
    const tpl = AIRFRAME_TEMPLATES[id];
    assert.ok(tpl, `Missing template ${id}`);
    assert.equal(tpl.params.visualModel, expectedVm);
    assert.equal(tpl.params.gearType, 'belly_handlaunch');
    assert.equal(tpl.params.tailType, 'v_tail');
    assert.equal(tpl.params.motorLayout, 'twin_wing');
    assert.equal(tpl.params.surfaceFinish, 'composite_smooth');

    for (const realismMode of ['standard', 'pilot']) {
      const params = buildAircraftParams({ ...tpl.params, propulsionMode: 'hardware', aeroMode: 'auto', realismMode });
      assert.equal(params.visualModel, expectedVm);
      const summary = computeAirframeSummary(params);
      assert.deepEqual(summary.warnings, [], `${id} (${realismMode}) produced warnings: ${summary.warnings.join('; ')}`);
      assert.ok(summary.thrustToWeight > 1.0, `${id} T/W=${summary.thrustToWeight}`);
      assert.ok(summary.maxLiftToDrag > 11, `${id} L/D=${summary.maxLiftToDrag}`);

      const sim = new VTailFlightSim('airborne', { ...tpl.params, propulsionMode: 'hardware', aeroMode: 'auto', realismMode });
      sim.setWind('calm');
      sim.setInput({ armedSwitch: true, modePos: 2, throttle: sim.getTrimThrottle(params.cruiseSpeedMs) });
      for (let i = 0; i < 180; i++) sim.step(1 / 60);
      const st = sim.getState();
      assert.equal(st.status.crashed, false, `${id} (${realismMode}) crashed during 3s cruise`);
      assert.ok(Number.isFinite(st.velocity.airspeedMs) && st.velocity.airspeedMs > summary.stallSpeed1gMs);
    }
  }
});
