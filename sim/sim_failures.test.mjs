import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AIRFRAME_TEMPLATES,
  computeAirframeSummary,
  computeLipoCellVoc,
  solveBrushlessPropPoint,
} from './sim_airframe_calc.js';
import { VTailFlightSim } from './sim_physics.js';
import { CAMERA_MODES, VTailRenderer } from './sim_renderer.js';
import { FlightLesson } from './sim_scenarios.js';

function makeMockHudCanvas(w = 1280, h = 720) {
  const texts = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    stroke() {},
    fill() {},
    translate() {},
    rotate() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    setTransform() {},
    fillText(txt, x, y) { texts.push({ text: String(txt), x, y }); },
  };
  return {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    getBoundingClientRect: () => ({ width: w, height: h }),
    getContext: (type) => (type === '2d' ? ctx : null),
    _texts: texts,
  };
}

function makeMockGlCanvas(w = 1280, h = 720) {
  const stats = {
    drawCalls: 0,
    nonFiniteUniforms: [],
    errors: 0,
  };
  function checkFinite(name, v) {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) stats.nonFiniteUniforms.push([name, v]);
      return;
    }
    if (v && typeof v.length === 'number') {
      for (let i = 0; i < v.length; i++) {
        if (!Number.isFinite(v[i])) {
          stats.nonFiniteUniforms.push([name, i, v[i]]);
          break;
        }
      }
    }
  }
  const gl = {
    VERTEX_SHADER: 0x8B31,
    FRAGMENT_SHADER: 0x8B30,
    COMPILE_STATUS: 0x8B81,
    LINK_STATUS: 0x8B82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88E4,
    FLOAT: 0x1406,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    TRIANGLES: 0x0004,
    TEXTURE_2D: 0x0DE1,
    TEXTURE0: 0x84C0,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    CLAMP_TO_EDGE: 0x812F,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    DEPTH_TEST: 0x0B71,
    LEQUAL: 0x0203,
    BLEND: 0x0BE2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    POLYGON_OFFSET_FILL: 0x8037,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,

    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    useProgram: () => {},
    deleteProgram: () => {},
    getUniformLocation: (_p, name) => ({ name }),
    uniformMatrix4fv: (loc, _t, v) => checkFinite(loc?.name, v),
    uniformMatrix3fv: (loc, _t, v) => checkFinite(loc?.name, v),
    uniform3fv: (loc, v) => checkFinite(loc?.name, v),
    uniform4fv: (loc, v) => checkFinite(loc?.name, v),
    uniform1f: (loc, v) => checkFinite(loc?.name, v),
    uniform1i: () => {},
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    deleteVertexArray: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    deleteBuffer: () => {},
    createTexture: () => ({}),
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    generateMipmap: () => {},
    activeTexture: () => {},
    deleteTexture: () => {},
    enable: () => {},
    disable: () => {},
    depthFunc: () => {},
    depthMask: () => {},
    blendFunc: () => {},
    polygonOffset: () => {},
    clearColor: () => {},
    clear: () => {},
    viewport: () => {},
    drawElements: () => { stats.drawCalls++; },
    getError: () => stats.errors,
  };
  return {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    getBoundingClientRect: () => ({ width: w, height: h }),
    getContext: (type) => (type === 'webgl2' ? gl : null),
    _stats: stats,
  };
}

test('F1: SuperNova ESC safety factors (60A rated -> 72A burst, 81A hard OCP) and pitch-speed separation', () => {
  const base = { ...AIRFRAME_TEMPLATES.supernova.params, propulsionMode: 'hardware', aeroMode: 'auto' };
  const baseSummary = computeAirframeSummary(base);
  assert.ok(
    baseSummary.propPitchSpeedMs > baseSummary.maxLevelSpeedMs,
    `Expected propPitchSpeedMs (${baseSummary.propPitchSpeedMs}) > maxLevelSpeedMs (${baseSummary.maxLevelSpeedMs})`
  );
  assert.equal(baseSummary.escBurstCurrentA, 72);
  assert.ok(baseSummary.staticDemandPerMotorA < 60, `Expected 11x8.5 static < 60A, got ${baseSummary.staticDemandPerMotorA}`);

  // 11x10 pushes static current into the 60..72A burst zone -> Burst warning (not undersized)
  const burstSummary = computeAirframeSummary({ ...base, propPitchInHw: 10 });
  assert.ok(
    burstSummary.staticDemandPerMotorA > 60 && burstSummary.staticDemandPerMotorA <= 72,
    `Expected 11x10 static current in (60, 72] burst range, got ${burstSummary.staticDemandPerMotorA}`
  );
  assert.ok(burstSummary.warnings.some((w) => w.includes('Burst Bölgesinde')));
  assert.equal(burstSummary.warnings.some((w) => w.includes('ESC Kapasitesi Yetersiz')), false);

  // Small 35A ESC on 11x8.5 exceeds 42A burst limit -> ESC Kapasitesi Yetersiz
  const undersizedSummary = computeAirframeSummary({ ...base, escMaxCurrentA: 35 });
  assert.ok(undersizedSummary.warnings.some((w) => w.includes('ESC Kapasitesi Yetersiz')));

  // solveBrushlessPropPoint honors allowBurst true vs false
  const ptStrict = solveBrushlessPropPoint({ ...base, escMaxCurrentA: 45 }, 1.0, 0, 1.225, 2, { allowBurst: false });
  const ptBurst = solveBrushlessPropPoint({ ...base, escMaxCurrentA: 45 }, 1.0, 0, 1.225, 2, { allowBurst: true });
  assert.ok(ptStrict.currentPerMotorA <= 45.05);
  assert.ok(ptBurst.currentPerMotorA > 45.5 && ptBurst.currentPerMotorA <= 45 * 1.35 + 0.05);
  assert.equal(ptBurst.escOverloaded, true);
});

function stepState(sim, dt = 0.01) {
  sim.step(dt);
  return sim.getState();
}

test('F2: Cool fast burst is tolerated while hot overload triggers thermal_cut and recovery', () => {
  const base = AIRFRAME_TEMPLATES.supernova.params;

  // Cool fast flight with 11x8.5 on 46A ESC at 18 m/s cruise -> load in (1.0, 1.2] burst region, airflow cools ESC
  const simBurst = new VTailFlightSim(
    { up: 120, airspeedMs: 18, pitchDeg: 2, armed: true, modePos: 2 },
    { ...base, escMaxCurrentA: 46, airTempC: 10 }
  );
  simBurst.setWind('calm');
  simBurst.setInput({ armedSwitch: true, modePos: 2, throttle: 0, roll: 0, pitch: 0, yaw: 0 });
  simBurst.step(0.02);
  simBurst.setInput({ throttle: 1.0 });
  let sawBurstState = false;
  for (let i = 0; i < 400; i++) {
    const st = stepState(simBurst, 0.05);
    if (st.damage.escStateL === 'burst') sawBurstState = true;
    assert.notEqual(st.damage.escStateL, 'thermal_cut', `Unexpected thermal_cut at t=${i * 0.05}s T=${st.damage.escTempL}`);
    assert.notEqual(st.damage.escStateL, 'burned', 'Burst flight must not burn ESC');
  }
  const burstEnd = simBurst.getState();
  assert.equal(sawBurstState, true, 'Expected burst state in cool high-throttle flight');
  assert.ok(burstEnd.damage.escTempL < 105, `Expected cool airflow equilibrium < 105C, got ${burstEnd.damage.escTempL}`);
  assert.equal(burstEnd.damage.motorL, 'ok');

  // Hot static heavy overload on ground (escMaxCurrentA=52 -> rawLoad ~1.28 on fresh 4.18V/cell 4S pack, airTempC=50C)
  // Heats through throttling (>=105C) into thermal_cut (>=120C), then recovers below 92C when throttle cut
  const simHot = new VTailFlightSim(
    { up: base.gearHeightM, airspeedMs: 0, pitchDeg: 0, armed: true, modePos: 0 },
    { ...base, motorLayout: 'twin_pusher', massKg: 18, gearType: 'belly_handlaunch', escMaxCurrentA: 52, airTempC: 50, batteryCellsS: 4, batteryCapacityMah: 20000 }
  );
  simHot.setWind('calm');
  simHot.setInput({ armedSwitch: true, modePos: 0, throttle: 0, roll: 0, pitch: 1.0, yaw: 0 });
  simHot.step(0.02);
  simHot.setInput({ throttle: 1.0, pitch: 1.0 });

  let sawThrottling = false;
  let sawThermalCut = false;
  let recovered = false;
  let cooling = false;
  for (let i = 0; i < 1600; i++) {
    const st = stepState(simHot, 0.05);
    if (st.damage.escStateL === 'throttling') sawThrottling = true;
    if (st.damage.escStateL === 'thermal_cut') {
      sawThermalCut = true;
      assert.equal(st.surfaces.motor1ThrustN, 0, 'Thermal cut must cut motor thrust');
      if (!cooling) {
        cooling = true;
        simHot.setInput({ armedSwitch: true, modePos: 0, throttle: 0, roll: 0, pitch: 0, yaw: 0 });
      }
    }
    if (cooling && st.damage.escStateL === 'ok' && st.damage.escTempL <= 92.1) {
      recovered = true;
      break;
    }
    assert.notEqual(st.damage.escStateL, 'burned', 'Thermal cut test should cool before hitting 135C burn');
  }
  assert.equal(sawThrottling, true, 'Expected throttling warning before thermal cut');
  assert.equal(sawThermalCut, true, 'Expected thermal_cut above 120C');
  assert.equal(recovered, true, 'Expected ESC to cool below 92C and recover from thermal_cut');

  simHot.setInput({ armedSwitch: true, modePos: 0, throttle: 0.6 });
  const afterRecovery = stepState(simHot, 0.05);
  assert.ok(afterRecovery.surfaces.motor1ThrustN > 5, 'Recovered ESC should produce thrust again');
});

test('F3: Extreme overcurrent permanently burns ESC while manual mode keeps ESC ok', () => {
  const base = AIRFRAME_TEMPLATES.supernova.params;
  const simBurn = new VTailFlightSim(
    'runway',
    { ...base, escMaxCurrentA: 30, airTempC: 25 }
  );
  simBurn.setWind('calm');
  simBurn.setInput({ armedSwitch: true, modePos: 1, throttle: 0, brake: 1 });
  simBurn.step(0.02);
  simBurn.setInput({ throttle: 1.0 });
  for (let i = 0; i < 60; i++) {
    simBurn.step(0.05);
  }
  const burnedState = simBurn.getState();
  assert.equal(burnedState.damage.escStateL, 'burned');
  assert.equal(burnedState.damage.motorL, 'esc_burned');
  assert.equal(burnedState.damage.escScaleL, 0);
  assert.equal(burnedState.surfaces.motor1ThrustN, 0);

  // Even after resting at zero throttle, burned ESC cannot recover until reset()
  simBurn.setInput({ armedSwitch: true, modePos: 1, throttle: 0, brake: 1 });
  for (let i = 0; i < 120; i++) simBurn.step(0.05);
  assert.equal(simBurn.getState().damage.escStateL, 'burned');
  assert.equal(simBurn.getState().damage.motorL, 'esc_burned');

  // Manual propulsion mode 290N/motor never triggers spurious ESC thermal damage
  const simManual = new VTailFlightSim(
    { up: 100, airspeedMs: 22, pitchDeg: 0, armed: true, modePos: 1 },
    { ...base, propulsionMode: 'manual', maxThrustPerMotorN: 290, escMaxCurrentA: 60 }
  );
  simManual.setWind('calm');
  simManual.setInput({ armedSwitch: true, modePos: 1, throttle: 1.0 });
  for (let i = 0; i < 120; i++) simManual.step(0.05);
  assert.equal(simManual.getState().damage.escStateL, 'ok');
  assert.equal(simManual.getState().damage.escStateR, 'ok');
  assert.equal(simManual.getState().damage.motorL, 'ok');
});

test('F4: Ground prop strike breaks only the struck motor in single_tractor and twin_wing', () => {
  const base = AIRFRAME_TEMPLATES.supernova.params;

  // Single tractor pitched nose-down near runway breaks motorL without crashing aircraft
  const simSingle = new VTailFlightSim(
    { up: 0.24, airspeedMs: 14, pitchDeg: -14, rollDeg: 0, armed: true, modePos: 0 },
    { ...base, motorLayout: 'single_tractor', propDiameterIn: 14, gearHeightM: 0.18 }
  );
  simSingle.setWind('calm');
  simSingle.setInput({ armedSwitch: true, modePos: 0, throttle: 0.7, pitch: 0.2 });
  const singleSt = stepState(simSingle, 0.01);
  assert.equal(singleSt.status.crashed, false, `Single prop strike must be non-fatal: ${singleSt.status.crashReason}`);
  assert.equal(singleSt.damage.motorL, 'prop_strike');
  assert.equal(singleSt.surfaces.motor1ThrustN, 0);

  // Twin wing banked +35 deg breaks only right (low-side) prop; left motor keeps running
  const simTwin = new VTailFlightSim(
    { up: 0.25, airspeedMs: 16, pitchDeg: 0, rollDeg: 35, armed: true, modePos: 0 },
    { ...base, motorLayout: 'twin_wing', wingDihedralDeg: 15, propDiameterIn: 18, gearHeightM: 0.18 }
  );
  simTwin.setWind('calm');
  simTwin.setInput({ armedSwitch: true, modePos: 0, throttle: 0.8 });
  let twinSt = stepState(simTwin, 0.01);
  assert.equal(twinSt.status.crashed, false, `Banked twin prop strike must be non-fatal: ${twinSt.status.crashReason}`);
  assert.equal(twinSt.damage.motorR, 'prop_strike');
  assert.equal(twinSt.damage.motorL, 'ok');
  assert.equal(twinSt.surfaces.motor2ThrustN, 0);
  // Allow rotor spinup dynamics on surviving opposite motor and confirm asymmetric thrust persists
  for (let i = 0; i < 15; i++) twinSt = stepState(simTwin, 0.01);
  assert.equal(twinSt.surfaces.motor2ThrustN, 0);
  assert.ok(twinSt.surfaces.motor1ThrustN > 5, `Opposite motor should keep thrust, got ${twinSt.surfaces.motor1ThrustN}`);
});

test('F5: Wingtip graze scrapes, moderate strike snaps outer panel, 90deg high-speed crashes, mid-air G breaks wing', () => {
  const base = AIRFRAME_TEMPLATES.supernova.params;

  // 1) Gentle low-speed graze (< 9 m/s, sink < 1.5 m/s) -> scraped (0.78 health), non-fatal
  const simGraze = new VTailFlightSim(
    { up: 0.42, airspeedMs: 6.5, pitchDeg: 0, rollDeg: 36, armed: true, modePos: 0 },
    { ...base, motorLayout: 'single_pusher', gearType: 'belly_handlaunch', gearHeightM: 0.08, wingDihedralDeg: 0 }
  );
  simGraze.setWind('calm');
  simGraze.setInput({ armedSwitch: true, modePos: 0, throttle: 0.3, roll: 0.2 });
  let grazed = false;
  for (let i = 0; i < 60; i++) {
    const st = stepState(simGraze, 0.01);
    assert.equal(st.status.crashed, false, `Gentle wingtip graze must not crash: ${st.status.crashReason}`);
    if (st.damage.wingR === 'scraped') {
      grazed = true;
      assert.ok(Math.abs(st.damage.wingRHealth - 0.78) < 1e-6);
      assert.equal(st.damage.wingL, 'ok');
      break;
    }
  }
  assert.equal(grazed, true, 'Expected gentle wingtip graze to set wingR=scraped');

  // 2) Moderate wingtip strike (9 <= airspeed < 18, roll < 45) -> broken (0.22 health), non-fatal & asymmetric
  const simBreak = new VTailFlightSim(
    { up: 0.42, airspeedMs: 13.5, pitchDeg: 1, rollDeg: 36, armed: true, modePos: 0 },
    { ...base, motorLayout: 'single_pusher', gearType: 'belly_handlaunch', gearHeightM: 0.08, wingDihedralDeg: 0 }
  );
  simBreak.setWind('calm');
  simBreak.setInput({ armedSwitch: true, modePos: 0, throttle: 0.6, roll: 0.25 });
  let broken = false;
  for (let i = 0; i < 80; i++) {
    const st = stepState(simBreak, 0.01);
    assert.equal(st.status.crashed, false, `Moderate wingtip strike must not crash: ${st.status.crashReason}`);
    if (st.damage.wingR === 'broken') {
      broken = true;
      assert.ok(Math.abs(st.damage.wingRHealth - 0.22) < 1e-6);
      break;
    }
  }
  assert.equal(broken, true, 'Expected moderate wingtip strike to break outer wing panel');
  // Continue flying level-stick and verify sustained roll/yaw asymmetry vs healthy wings
  simBreak.setInput({ armedSwitch: true, modePos: 0, throttle: 0.7, roll: 0, pitch: 0, yaw: 0 });
  const postHitStart = simBreak.getState().pose.rollDeg;
  for (let i = 0; i < 30; i++) simBreak.step(0.01);
  const postHitEnd = simBreak.getState();
  assert.equal(postHitEnd.status.crashed, false);
  assert.ok(
    Math.abs(postHitEnd.pose.rollDeg - postHitStart) > 5,
    `Broken right wing should induce significant roll asymmetry (delta=${(postHitEnd.pose.rollDeg - postHitStart).toFixed(2)} deg)`
  );

  // 3) High-speed 90 deg wing strike stays fatal crash
  const simFatal = new VTailFlightSim(
    { up: 0.55, airspeedMs: 24, pitchDeg: -5, rollDeg: 85, armed: true, modePos: 0 },
    { ...base, wingDihedralDeg: 0 }
  );
  simFatal.setWind('calm');
  simFatal.setInput({ armedSwitch: true, modePos: 0, throttle: 0.8, roll: 0.5 });
  for (let i = 0; i < 60; i++) {
    const st = stepState(simFatal, 0.01);
    if (st.status.crashed) break;
  }
  const fatalSt = simFatal.getState();
  assert.equal(fatalSt.status.crashed, true, 'High-speed 90 deg wingtip impact must remain fatal crash');
  assert.ok(fatalSt.status.crashReason.length > 0);

  // 4) Mid-air G-overload snaps one wing on EPO (> 11.0g) and EPS (> 9.5g) while composite (15.0g limit) survives
  const simG = new VTailFlightSim(
    { up: 300, airspeedMs: 60, pitchDeg: 0, rollDeg: 60, armed: true, modePos: 0 },
    { ...base, surfaceFinish: 'epo_foam', maxLevelSpeedMs: 70 }
  );
  simG.setWind('calm');
  simG.setInput({ armedSwitch: true, modePos: 0, throttle: 1.0, pitch: -0.22, roll: 0 });
  let peakG = 0;
  let gBroken = false;
  for (let i = 0; i < 80; i++) {
    const st = stepState(simG, 0.02);
    peakG = Math.max(peakG, Math.abs(st.velocity.gForce));
    if (st.damage.wingL === 'broken' || st.damage.wingR === 'broken') {
      gBroken = true;
      break;
    }
  }
  assert.ok(peakG > 11.0, `Expected pull-up maneuver to exceed 11.0g limit, got ${peakG.toFixed(2)}g`);
  assert.equal(gBroken, true, 'Sustained mid-air G overload must break one wing panel');
  assert.equal(simG.getState().status.crashed, false);

  // EPS foam snaps above 9.5g sustained overload (~12-13g) while composite (15.0g limit) holds cleanly
  const simEps = new VTailFlightSim(
    { up: 300, airspeedMs: 53, pitchDeg: 0, rollDeg: 60, armed: true, modePos: 0 },
    { ...base, surfaceFinish: 'eps_foam', maxLevelSpeedMs: 70 }
  );
  const simComp = new VTailFlightSim(
    { up: 300, airspeedMs: 53, pitchDeg: 0, rollDeg: 60, armed: true, modePos: 0 },
    { ...base, surfaceFinish: 'composite_smooth', maxLevelSpeedMs: 70 }
  );
  simEps.setWind('calm'); simComp.setWind('calm');
  simEps.setInput({ armedSwitch: true, modePos: 0, throttle: 1.0, pitch: -0.22, roll: 0 });
  simComp.setInput({ armedSwitch: true, modePos: 0, throttle: 1.0, pitch: -0.22, roll: 0 });
  let epsBroken = false;
  for (let i = 0; i < 80; i++) {
    const stE = stepState(simEps, 0.02);
    stepState(simComp, 0.02);
    if (stE.damage.wingL === 'broken' || stE.damage.wingR === 'broken') epsBroken = true;
  }
  assert.equal(epsBroken, true, 'EPS foam must break under sustained >9.5g overload');
  assert.equal(simComp.getState().damage.wingL, 'ok', 'Composite wing (15g limit) must survive ~13g turn');
  assert.equal(simComp.getState().damage.wingR, 'ok');
});

test('F6: Hard landing collapses tricycle gear non-fatally and reset() clears all damage', () => {
  const base = AIRFRAME_TEMPLATES.supernova.params;
  // Touchdown from ~0.8m at low airspeed yields ~3.2 m/s vertical sink (between 2.9 collapse and 4.2 crash):
  const simGear = new VTailFlightSim(
    { up: 0.80, airspeedMs: 6, pitchDeg: 2, rollDeg: 0, armed: false, modePos: 0 },
    base
  );
  simGear.setWind('calm');
  simGear.setInput({ armedSwitch: false, throttle: 0 });
  for (let i = 0; i < 80; i++) {
    const st = stepState(simGear, 0.01);
    if (st.damage.gear === 'collapsed' || st.status.crashed) break;
  }
  const gearSt = simGear.getState();
  assert.equal(gearSt.status.crashed, false, `3.5 m/s touchdown should collapse gear cleanly without fatal crash: ${gearSt.status.crashReason}`);
  assert.equal(gearSt.damage.gear, 'collapsed');
  assert.ok(gearSt.status.landingEvent && gearSt.status.landingEvent.grade === 'hard');

  simGear.reset('runway');
  const clean = simGear.getState();
  assert.equal(clean.damage.gear, 'ok');
  assert.equal(clean.damage.wingL, 'ok');
  assert.equal(clean.damage.wingR, 'ok');
  assert.equal(clean.damage.motorL, 'ok');
  assert.equal(clean.damage.motorR, 'ok');
  assert.equal(clean.damage.escStateL, 'ok');
  assert.equal(clean.damage.escStateR, 'ok');
  assert.equal(clean.damage.events.length, 0);
});

test('F7: VTailRenderer renders damaged wings, burned ESC, broken props, collapsed gear and HUD warnings', () => {
  const glCanvas = makeMockGlCanvas();
  const hudCanvas = makeMockHudCanvas();
  const renderer = new VTailRenderer(glCanvas, hudCanvas);
  const p = AIRFRAME_TEMPLATES.supernova.params;
  renderer.setAircraftGeometry({
    wingspanM: p.wingspanM,
    wingAreaM2: p.wingAreaM2,
    gearType: p.gearType,
    motorLayout: p.motorLayout,
  });
  renderer.setCameraMode(CAMERA_MODES.CHASE);

  const sim = new VTailFlightSim('cruise', p);
  const baseState = sim.getState();

  glCanvas._stats.drawCalls = 0;
  hudCanvas._texts.length = 0;
  renderer.render(baseState, 1 / 60);
  const healthyCalls = glCanvas._stats.drawCalls;

  const damagedState = {
    ...baseState,
    damage: {
      ...baseState.damage,
      wingL: 'broken',
      wingLHealth: 0.22,
      motorL: 'prop_strike',
      escStateR: 'burned',
      escTempR: 138,
      gear: 'collapsed',
      events: [{ t: 10, kind: 'wing_L', text: 'Sol kanat çarpma ile kırıldı!' }],
      lastEvent: { t: 10, kind: 'wing_L', text: 'Sol kanat çarpma ile kırıldı!' },
    },
  };

  glCanvas._stats.drawCalls = 0;
  hudCanvas._texts.length = 0;
  renderer.render(damagedState, 1 / 60);
  const damagedCalls = glCanvas._stats.drawCalls;

  // Collapsed gear (3 wheels hidden) + broken left wing (aileron/nav/winglet hidden) reduces draw calls cleanly
  assert.ok(damagedCalls < healthyCalls, `Expected fewer draw calls when gear & wing parts hidden (${damagedCalls} < ${healthyCalls})`);
  assert.equal(glCanvas._stats.nonFiniteUniforms.length, 0, 'Damaged render produced non-finite uniforms');
  assert.equal(glCanvas._stats.errors, 0);
  assert.ok(
    hudCanvas._texts.some((t) => t.text.includes('KANAT HASARI')),
    'Expected Chase HUD to display KANAT HASARI warning pill'
  );

  // Check FPV HUD renders ESC thermal cut warning cleanly too
  renderer.setCameraMode(CAMERA_MODES.FPV);
  hudCanvas._texts.length = 0;
  renderer.render({
    ...baseState,
    damage: {
      ...baseState.damage,
      escStateL: 'thermal_cut',
      escTempL: 122,
    },
  }, 1 / 60);
  assert.ok(
    hudCanvas._texts.some((t) => t.text.includes('ESC TERMAL KESME')),
    'Expected FPV HUD to display ESC TERMAL KESME warning pill'
  );

  renderer.dispose();
});

test('F8: LiPo voltage curve, soft LVC derating, and 0% battery motor cutoff into unpowered glide', () => {
  assert.ok(computeLipoCellVoc(1.0) > computeLipoCellVoc(0.5));
  assert.ok(computeLipoCellVoc(0.2) > computeLipoCellVoc(0.0));
  assert.ok(Math.abs(computeLipoCellVoc(1.0) - 4.18) < 1e-6);

  const base = AIRFRAME_TEMPLATES.supernova.params;
  // Minimum 500 mAh pack with SuperNova 4S motors drains quickly through LVC (< 5%) into 0% depletion
  const sim = new VTailFlightSim(
    { up: 220, airspeedMs: 22, pitchDeg: 2, armed: true, modePos: 2 },
    { ...base, propulsionMode: 'hardware', aeroMode: 'auto', batteryCapacityMah: 500, batteryCellsS: 4, escMaxCurrentA: 200 }
  );
  sim.setWind('calm');
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0, roll: 0, pitch: 0, yaw: 0 });

  const initialV = sim.getState().propulsion.packVoltageV;
  let sawLow = false;
  let depletedAt = null;
  for (let i = 0; i < 3000; i++) {
    const st = stepState(sim, 0.025);
    if (st.damage.battery === 'low') sawLow = true;
    if (st.damage.battery === 'depleted' || st.propulsion.batteryDepleted) {
      depletedAt = i;
      break;
    }
    if (st.status.crashed) break;
  }
  assert.equal(sawLow, true, 'Expected low-voltage LVC warning below 5% SoC before depletion');
  assert.ok(depletedAt !== null, 'Expected finite 500 mAh pack to deplete completely');

  // Step 2s after depletion: thrust=0, current=0, RPM=0, battery=0%, aircraft descends in glide
  let post = null;
  for (let i = 0; i < 40; i++) post = stepState(sim, 0.05);
  assert.equal(post.propulsion.batteryRemainingPct, 0);
  assert.equal(post.propulsion.batteryDepleted, true);
  assert.equal(post.propulsion.totalThrustN, 0);
  assert.equal(post.propulsion.currentA, 0);
  assert.equal(post.surfaces.propRpm, 0);
  assert.ok(post.velocity.verticalSpeedMs < -0.5, `Depleted aircraft must descend/glide, vz=${post.velocity.verticalSpeedMs}`);
  assert.ok(post.propulsion.packVoltageV < initialV, 'Depleted pack voltage must sag below initial fresh voltage');

  // Reset restores 100% battery cleanly
  sim.reset('airborne');
  const fresh = sim.getState();
  assert.equal(fresh.propulsion.batteryRemainingPct, 100);
  assert.equal(fresh.damage.battery, 'ok');
});

test('F9: Current draw accuracy during high-speed unloading, zero-throttle coasting, and manual/hardware parity', () => {
  const base = AIRFRAME_TEMPLATES.supernova.params;

  // True overspeed windmilling past zero-thrust advance speed (~70 m/s @ th=1.0 for 11x8.5) unloads to pure no-load draw (< 100 W)
  const windmillPt = solveBrushlessPropPoint(base, 1.0, 72, 1.225, 2, { allowBurst: true });
  assert.equal(windmillPt.thrustPerMotorN, 0);
  assert.ok(windmillPt.elecPowerW < 100, `Zero-thrust windmilling draw should unload cleanly, got ${windmillPt.elecPowerW.toFixed(1)} W`);

  // Zero-throttle coast-down after full throttle must draw exact 0 A immediately even while props spin down
  const sim = new VTailFlightSim('airborne', { ...base, propulsionMode: 'hardware', aeroMode: 'auto' });
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 1.0 });
  for (let i = 0; i < 10; i++) sim.step(1 / 60);
  assert.ok(sim.getState().propulsion.currentA > 20);
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0 });
  const coastSt = stepState(sim, 1 / 60);
  assert.equal(coastSt.propulsion.currentA, 0);
  assert.equal(coastSt.propulsion.powerW, 0);
  assert.ok(coastSt.surfaces.propRpm > 0, 'Propeller inertia should still be coasting down');

  // Power == PackVoltage * Current holds in manual mode too with LiPo sag
  const simManual = new VTailFlightSim('airborne', { ...base, propulsionMode: 'manual' });
  simManual.setInput({ armedSwitch: true, modePos: 2, throttle: 0.7 });
  const manSt = stepState(simManual, 0.05);
  assert.ok(manSt.propulsion.currentA > 1);
  assert.ok(Math.abs(manSt.propulsion.powerW - manSt.propulsion.packVoltageV * manSt.propulsion.currentA) < 1e-6);
});

test('F10: stall_drill speed scales dynamically with profile stallSpeed1gMs and combat lock requires active tracking', () => {
  const base = AIRFRAME_TEMPLATES.supernova.params;

  const lightSim = new VTailFlightSim('stall_drill', { ...base, massKg: 2.5, aeroMode: 'auto', propulsionMode: 'hardware' });
  const heavySim = new VTailFlightSim('stall_drill', { ...base, massKg: 14.0, aeroMode: 'auto', propulsionMode: 'hardware' });
  const lightSt = lightSim.getState();
  const heavySt = heavySim.getState();

  assert.ok(lightSt.status.stallSpeed1gMs < 11);
  assert.ok(heavySt.status.stallSpeed1gMs > 19);
  assert.ok(Math.abs(lightSt.velocity.airspeedMs - lightSt.status.stallSpeed1gMs * 1.06) < 0.15);
  assert.ok(Math.abs(heavySt.velocity.airspeedMs - heavySt.status.stallSpeed1gMs * 1.06) < 0.15);
  assert.equal(lightSt.status.stalled, false);
  assert.equal(heavySt.status.stalled, false);

  // Cutting throttle & mild pull stalls light aircraft reliably (would never happen at old hardcoded 22 m/s)
  lightSim.setInput({ armedSwitch: true, modePos: 1, throttle: 0, pitch: -0.3 });
  let lightStalled = false;
  for (let i = 0; i < 60; i++) {
    if (stepState(lightSim, 0.05).status.stalled) { lightStalled = true; break; }
  }
  assert.equal(lightStalled, true, 'Light aircraft in stall_drill must enter stall cleanly when throttle cut');

  // Combat lock-on starts offset outside +-10/+-8 deg envelope and resets lockProgressS on > 0.15s miss
  const combatSim = new VTailFlightSim('combat_lock', base);
  const lesson = new FlightLesson('combat', combatSim.getState(), undefined, combatSim.getAircraftParams().cruiseSpeedMs);
  assert.equal(lesson.objects().lockInfo.inBox, false);
  lesson.step(combatSim.getState(), 0.05);
  assert.equal(lesson.objects().lockInfo.progressS, 0);
});

test('F11: Realistic structural G-limits, ground-speed contact, no double-tap wing snap, stub-span accuracy and soft tailstrike flare', () => {
  const base = { ...AIRFRAME_TEMPLATES.supernova.params, propulsionMode: 'hardware', aeroMode: 'auto' };

  // 1) Normal full-speed SuperNova pull-up (SELF_LEVELLED) & 60 deg combat turn survive cleanly (~7-8.9g < 9.5g EPS spar limit)
  for (const [speed, mode, pitchIn, rollIn] of [[40, 2, -1.0, 0], [42, 1, -0.45, 0], [42, 2, -0.6, 1.0]]) {
    const simMan = new VTailFlightSim(
      { up: 150, airspeedMs: speed, pitchDeg: 0, rollDeg: 0, armed: true, modePos: mode },
      base
    );
    simMan.setWind('calm');
    simMan.setInput({ armedSwitch: true, modePos: mode, throttle: 1.0, pitch: pitchIn, roll: rollIn });
    for (let i = 0; i < 120; i++) simMan.step(0.02);
    const st = simMan.getState();
    assert.equal(st.damage.wingL, 'ok', `Normal maneuver @${speed}m/s must not snap left wing`);
    assert.equal(st.damage.wingR, 'ok', `Normal maneuver @${speed}m/s must not snap right wing`);
  }

  // 2) Repeated gentle low-speed wingtip graze stays scraped and never escalates to broken or crash
  const simSlowGraze = new VTailFlightSim(
    { up: 0.42, airspeedMs: 5.5, pitchDeg: 0, rollDeg: 36, armed: true, modePos: 0 },
    { ...base, motorLayout: 'single_pusher', wingDihedralDeg: 0, gearType: 'belly_handlaunch', gearHeightM: 0.08 }
  );
  simSlowGraze.setWind('calm');
  simSlowGraze.setInput({ armedSwitch: true, modePos: 0, throttle: 0.2, roll: 0.35 });
  for (let i = 0; i < 150; i++) simSlowGraze.step(0.01);
  const slowSt = simSlowGraze.getState();
  assert.equal(slowSt.status.crashed, false, `Repeated gentle 5.5 m/s graze must not crash: ${slowSt.status.crashReason}`);
  assert.equal(slowSt.damage.wingR, 'scraped');

  // 3) 14 m/s headwind with low ground speed (~5 m/s) gentle wingtip touch uses ground speed -> scraped, not broken/crash
  const simHeadwind = new VTailFlightSim(
    'airborne',
    { ...base, motorLayout: 'single_pusher', wingDihedralDeg: 0, gearType: 'belly_handlaunch', gearHeightM: 0.08 }
  );
  simHeadwind.setWind({ speedMs: 14, dirDeg: 180, gustEnabled: false });
  simHeadwind.reset({ up: 0.42, airspeedMs: 19, pitchDeg: 0, rollDeg: 36, armed: true, modePos: 0 });
  simHeadwind.setInput({ armedSwitch: true, modePos: 0, throttle: 0, roll: 0.25 });
  for (let i = 0; i < 80; i++) {
    simHeadwind.step(0.01);
    if (simHeadwind.getState().damage.wingR !== 'ok') break;
  }
  const hwSt = simHeadwind.getState();
  assert.equal(hwSt.status.crashed, false, `Headwind 5 m/s ground-speed tip touch must not crash: ${hwSt.status.crashReason}`);
  assert.equal(hwSt.damage.wingR, 'scraped');

  // 4) Already-broken right wing uses reduced stub span (0.45*halfSpan) -> no phantom full-span tip strike at up=0.42, roll=38
  const simStub = new VTailFlightSim(
    { up: 0.42, airspeedMs: 14, pitchDeg: 0, rollDeg: 38, armed: true, modePos: 0 },
    { ...base, wingDihedralDeg: 0, gearType: 'belly_handlaunch', gearHeightM: 0.08 }
  );
  simStub._damage.wingR = 'broken';
  simStub._damage.wingRHealth = 0.22;
  simStub.setWind('calm');
  simStub.setInput({ armedSwitch: true, modePos: 0, throttle: 0, roll: 0.1 });
  for (let i = 0; i < 40; i++) simStub.step(0.01);
  assert.equal(simStub.getState().status.crashed, false, 'Broken wing stub must not trigger phantom full-span tip crash');

  // 5) Gentle tricycle +21 deg tailstrike flare survives cleanly without false fatal body crash
  const simFlare = new VTailFlightSim(
    { up: 0.35, airspeedMs: 14, pitchDeg: 21, rollDeg: 0, armed: true, modePos: 0 },
    base
  );
  simFlare._landingArmed = true;
  simFlare._velNed = [13.2, 0, 1.8];
  simFlare.setWind('calm');
  simFlare.setInput({ armedSwitch: true, modePos: 0, throttle: 0, pitch: -0.2 });
  for (let i = 0; i < 120; i++) {
    simFlare.step(0.01);
    if (simFlare.getState().status.crashed) break;
  }
  assert.equal(simFlare.getState().status.crashed, false, `Gentle +21 deg flare must not fatally crash: ${simFlare.getState().status.crashReason}`);

  // 6) Strong 14 m/s wind while parked disarmed on runway must never trigger false prop_strike or gear crash
  const simParked = new VTailFlightSim('runway', base);
  simParked.setWind({ speedMs: 14, dirDeg: 180, gustEnabled: false });
  simParked.setInput({ armedSwitch: false, modePos: 0, throttle: 0 });
  for (let i = 0; i < 100; i++) simParked.step(0.02);
  const parkSt = simParked.getState();
  assert.equal(parkSt.status.crashed, false);
  assert.equal(parkSt.damage.motorL, 'ok');
  assert.equal(parkSt.damage.motorR, 'ok');
});
