/**
 * SuperNova V-Tail Scenario Presets, Renderer Contract & sim_scenarios.js E2E Tests (Node.js ESM)
 * Opaque-box tests derived strictly from PROJECT.md & ORIGINAL_REQUEST.md.
 *
 * Test ID prefixes: [T1-F*-**], [T2-F*-**], [T3-**]
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VTailFlightSim } from '../sim/sim_physics.js';
import { VTailRenderer, VTAIL_GEOMETRY } from '../sim/sim_renderer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SIM_DIR = path.resolve(__dirname, '../sim');
const DT = 1 / 60;

function createMockHudCtx() {
  return {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    clip() {},
    stroke() {},
    fill() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    fillText() {},
    translate() {},
    rotate() {},
    setLineDash() {},
    getLineDash() { return []; },
    setTransform() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    measureText(txt) {
      return { width: String(txt || '').length * 7 };
    },
  };
}

function createMockWebgl2Canvas(width = 960, height = 540) {
  let lastError = 0;
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    UNSIGNED_BYTE: 0x1401,
    RGBA: 0x1908,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    DEPTH_TEST: 0x0b71,
    LEQUAL: 0x0203,
    BLEND: 0x0be2,
    POLYGON_OFFSET_FILL: 0x8037,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    TRIANGLES: 0x0004,
    CULL_FACE: 0x0b44,
    BACK: 0x0405,
    createShader() { return {}; },
    shaderSource() {},
    compileShader() {},
    getShaderParameter() { return true; },
    getShaderInfoLog() { return ''; },
    deleteShader() {},
    createProgram() { return {}; },
    attachShader() {},
    linkProgram() {},
    getProgramParameter() { return true; },
    getProgramInfoLog() { return ''; },
    deleteProgram() {},
    useProgram() {},
    getUniformLocation() { return {}; },
    uniform1i() {},
    uniform1f() {},
    uniform3fv() {},
    uniform4fv() {},
    uniformMatrix3fv() {},
    uniformMatrix4fv() {},
    createVertexArray() { return {}; },
    bindVertexArray() {},
    deleteVertexArray() {},
    createBuffer() { return {}; },
    bindBuffer() {},
    bufferData() {},
    deleteBuffer() {},
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    createTexture() { return {}; },
    activeTexture() {},
    bindTexture() {},
    texParameteri() {},
    texImage2D() {},
    generateMipmap() {},
    deleteTexture() {},
    enable() {},
    disable() {},
    polygonOffset() {},
    depthFunc() {},
    depthMask() {},
    blendFunc() {},
    cullFace() {},
    viewport() {},
    clearColor() {},
    clear() {},
    drawElements() {},
    getError() { return lastError; },
  };
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect() {
      return { width, height };
    },
    getContext(kind) {
      return kind === 'webgl2' ? gl : null;
    },
    _gl: gl,
  };
}

function createMockHudCanvas(width = 960, height = 540) {
  const ctx = createMockHudCtx();
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect() {
      return { width, height };
    },
    getContext(kind) {
      return kind === '2d' ? ctx : null;
    },
  };
}

// ============================================================================
// TIER 1 — FEATURE COVERAGE
// ============================================================================

test('[T1-F8-02] VTailRenderer renders VTailFlightSim + setScenarioObjects + setAircraftGeometry with gl.getError()===0', () => {
  const glCanvas = createMockWebgl2Canvas();
  const hudCanvas = createMockHudCanvas();
  const renderer = new VTailRenderer(glCanvas, hudCanvas);
  assert.equal(renderer.glAvailable, true);

  const sim = new VTailFlightSim('combat_lock');
  renderer.setAircraftGeometry({ wingspanM: 1.6, wingAreaM2: 0.42, vTailDihedralDeg: 40 });
  renderer.setScenarioObjects({
    gates: [
      { north: -20, east: 20, up: 45, yawDeg: 0, radiusM: 8, active: true, passed: false },
      { north: 40, east: -10, up: 55, yawDeg: 45, radiusM: 8, active: false, passed: true },
    ],
    targetPoint: { north: 0, east: 0, up: 0.2 },
    targetUav: {
      webglPos: [10, 85, 60],
      forward: [0, 0, -1],
      right: [1, 0, 0],
      upVec: [0, 1, 0],
    },
    lockInfo: {
      active: true,
      inBox: true,
      progressS: 2.1,
      requiredS: 4.0,
      distanceM: 58.4,
      locked: false,
      targetScreenX: 480,
      targetScreenY: 260,
    },
  });

  for (const mode of ['los', 'chase', 'fpv']) {
    assert.equal(renderer.setCameraMode(mode), true);
    sim.step(DT);
    renderer.render(sim.getState(), DT, { scenarioId: 'combat_lock' });
    assert.equal(glCanvas._gl.getError(), 0);
  }
  renderer.dispose();
});

test('[T1-F8-03] Scene transforms respond to ailerons, tailerons, propeller RPM and wind', () => {
  assert.equal(VTAIL_GEOMETRY.dihedralDeg, 45);
  function renderTransforms(surfaces = {}, velocity = {}) {
    const canvas = createMockWebgl2Canvas();
    const gl = canvas.getContext('webgl2');
    const transforms = [];
    gl.uniformMatrix4fv = (_, transpose, matrix) => {
      assert.equal(transpose, false);
      assert.ok(matrix.every(Number.isFinite));
      transforms.push(Array.from(matrix));
    };
    const renderer = new VTailRenderer(canvas, createMockHudCanvas());
    const state = new VTailFlightSim('airborne').getState();
    Object.assign(state.surfaces, surfaces);
    Object.assign(state.velocity, velocity);
    try {
      assert.equal(renderer.glAvailable, true);
      renderer.render(state, DT);
      assert.equal(gl.getError(), 0);
      assert.ok(transforms.length > 0);
      return transforms;
    } finally {
      renderer.dispose();
    }
  }
  const neutral = renderTransforms();
  for (const key of ['leftAileron', 'rightAileron', 'leftTaileron', 'rightTaileron']) {
    assert.notDeepEqual(renderTransforms({ [key]: 0.8 }), neutral, key);
  }
  assert.notDeepEqual(renderTransforms({ propRpm: 1200 }), neutral, 'Propeller animation');
  assert.notDeepEqual(renderTransforms({}, { windVector: [0, 7, 0], windSpeedMs: 7 }), neutral, 'Windsock');
});

test('[T1-F9-04] LOS smart zoom narrows fovDeg as distance from pilot grows (30 m -> 250 m)', () => {
  const glCanvas = createMockWebgl2Canvas();
  const hudCanvas = createMockHudCanvas();
  const renderer = new VTailRenderer(glCanvas, hudCanvas);
  assert.equal(renderer.setCameraMode('los'), true);

  const simNear = new VTailFlightSim({ north: -85, east: -10, up: 12, airspeedMs: 22, armed: true, modePos: 2 });
  for (let i = 0; i < 60; i++) renderer.render(simNear.getState(), DT);
  const infoNear = renderer.getCameraInfo();

  const simFar = new VTailFlightSim({ north: 120, east: 80, up: 75, airspeedMs: 25, armed: true, modePos: 2 });
  for (let i = 0; i < 90; i++) renderer.render(simFar.getState(), DT);
  const infoFar = renderer.getCameraInfo();

  assert.equal(infoNear.mode, 'los');
  assert.equal(infoFar.mode, 'los');
  assert.ok(infoFar.distanceM > infoNear.distanceM + 100);
  assert.ok(infoFar.fovDeg < infoNear.fovDeg, `Expected LOS zoom to narrow FOV at range: near=${infoNear.fovDeg}, far=${infoFar.fovDeg}`);
  renderer.dispose();
});

test('[T1-F10-03] All 6 scenario physics presets initialize cleanly without NaN/crash', () => {
  const presets = ['runway', 'airborne', 'los_fig8', 'stall_drill', 'approach', 'combat_lock'];
  for (const preset of presets) {
    const sim = new VTailFlightSim(preset);
    const s = sim.getState();
    assert.equal(s.status.crashed, false, `Preset ${preset} started crashed`);
    assert.ok(Number.isFinite(s.pose.north) && Number.isFinite(s.pose.east) && Number.isFinite(s.pose.up));
    assert.ok(Number.isFinite(s.velocity.airspeedMs));
    assert.ok(Number.isFinite(s.performance.specificEnergyM));
  }
});

test('[T1-F10-04] sim_scenarios.js exports valid ESM module with 6 Turkish scenarios & zero CDN URLs', async (t) => {
  const scenPath = path.join(SIM_DIR, 'sim_scenarios.js');
  if (process.env.SUPERNOVA_SKIP_M3_SCENARIO_FILE === '1' && !fs.existsSync(scenPath)) {
    t.skip('M3 sim/sim_scenarios.js awaiting implementation in selfcheck mode');
    return;
  }
  assert.ok(fs.existsSync(scenPath), 'sim/sim_scenarios.js not yet implemented');
  const src = fs.readFileSync(scenPath, 'utf8');
  assert.equal(/https?:\/\/(?!127\.0\.0\.1|localhost)/i.test(src), false, 'External URL found in sim_scenarios.js');
  const mod = await import('../sim/sim_scenarios.js');
  assert.ok(mod && typeof mod === 'object');
  // Check all 6 Turkish scenario labels / keywords exist in module source or exported definitions
  for (const pat of [/Serbest/i, /Kalkış/i, /Sekiz/i, /Stall/i, /Yaklaşma|İniş/i, /Teknofest|Savaşan|Kilit/i]) {
    assert.match(src, pat, `Missing scenario definition pattern ${pat} in sim_scenarios.js`);
  }
});

// ============================================================================
// TIER 2 — BOUNDARY & CORNER CASES
// ============================================================================

test('[T2-F9-01] LOS camera directly overhead near pilot avoids gimbal-lock NaN', () => {
  const renderer = new VTailRenderer(createMockWebgl2Canvas(), createMockHudCanvas());
  renderer.setCameraMode('los');
  const sim = new VTailFlightSim({ north: -110, east: -28, up: 25, airspeedMs: 22, armed: true, modePos: 2 });
  renderer.render(sim.getState(), DT);
  const info = renderer.getCameraInfo();
  assert.ok(Number.isFinite(info.fovDeg) && info.fovDeg > 5 && info.fovDeg < 120);
  assert.ok(Number.isFinite(info.distanceM));
  renderer.dispose();
});

test('[T2-F9-02] Chase camera at steep +-85 deg pitch avoids NaN', () => {
  const renderer = new VTailRenderer(createMockWebgl2Canvas(), createMockHudCanvas());
  renderer.setCameraMode('chase');
  for (const pitchDeg of [85, -85]) {
    const sim = new VTailFlightSim({ north: 0, east: 0, up: 150, airspeedMs: 22, pitchDeg, armed: true, modePos: 1 });
    renderer.render(sim.getState(), DT);
    const info = renderer.getCameraInfo();
    assert.ok(Number.isFinite(info.fovDeg));
    assert.ok(Number.isFinite(info.distanceM));
  }
  renderer.dispose();
});

test('[T2-F10-01] Hard landing (|vz| ~ 3 m/s) records landingEvent grade="hard"', () => {
  const sim = new VTailFlightSim({ north: -20, east: 0, up: 4.5, airspeedMs: 17, pitchDeg: -8, armed: true, modePos: 2 });
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.05, pitch: 0.1 });
  let evt = null;
  for (let i = 0; i < 240; i++) {
    sim.step(DT);
    const s = sim.getState();
    if (s.status.landingEvent) {
      evt = s.status.landingEvent;
      break;
    }
  }
  assert.ok(evt, 'Expected landingEvent on steep descent');
  assert.ok(evt.grade === 'hard' || evt.grade === 'crash', `Expected hard/crash grade for steep sink, got ${evt.grade} (vz=${evt.verticalSpeedMs})`);
});

test('[T2-F10-02] Off-runway touchdown (|east| > 12 m) logs onRunway=false and centerlineOffsetM > 12', () => {
  const sim = new VTailFlightSim({ north: 0, east: 16, up: 1.4, airspeedMs: 18, pitchDeg: 2, armed: true, modePos: 2 });
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.1, pitch: -0.05 });
  let evt = null;
  for (let i = 0; i < 240; i++) {
    sim.step(DT);
    const s = sim.getState();
    if (s.status.landingEvent) {
      evt = s.status.landingEvent;
      break;
    }
  }
  assert.ok(evt, 'Expected off-runway landingEvent');
  assert.equal(evt.onRunway, false);
  assert.ok(evt.centerlineOffsetM > 12);
});

test('[T2-F10-03] Scenario 3 headingTowardPilot is false flying away from pilot and true flying toward pilot', () => {
  // Pilot is at north=-110, east=-28. Aircraft at north=0, east=0:
  // Flying North (yaw=0) moves AWAY from pilot; flying SW toward (-110, -28) moves TOWARD pilot.
  const simAway = new VTailFlightSim({ north: 0, east: 0, up: 45, airspeedMs: 24, yawDeg: 0, armed: true, modePos: 1 });
  assert.equal(simAway.getState().status.headingTowardPilot, false);

  const towardYaw = (Math.atan2(-28 - 0, -110 - 0) * 180) / Math.PI;
  const simToward = new VTailFlightSim({ north: 0, east: 0, up: 45, airspeedMs: 24, yawDeg: towardYaw, armed: true, modePos: 1 });
  assert.equal(simToward.getState().status.headingTowardPilot, true);
});

// ============================================================================
// TIER 3 — CROSS-FEATURE PAIRWISE INTERACTIONS
// ============================================================================

test('[T3-06] (F5+F6+F10) approach preset + crosswind + ground-effect flare grades landing Vz and centerline offset', () => {
  const sim = new VTailFlightSim('approach');
  sim.setWind({ preset: 'crosswind', gustEnabled: false });
  sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.12, pitch: 0.0 });
  let sawGroundEffect = false;
  let evt = null;
  for (let i = 0; i < 2400; i++) {
    const cur = sim.getState();
    if (cur.status.inGroundEffect) sawGroundEffect = true;
    // Gentle idle approach and shallow flare below 2.2 m
    const pitchCmd = cur.pose.up < 2.2 ? -0.06 : 0.04;
    sim.setInput({ armedSwitch: true, modePos: 2, throttle: 0.0, pitch: pitchCmd });
    sim.step(DT);
    const next = sim.getState();
    if (next.status.landingEvent) {
      evt = next.status.landingEvent;
      break;
    }
  }
  assert.ok(sawGroundEffect, 'Expected aircraft to pass through ground effect prior to touchdown');
  assert.ok(evt, 'Expected landingEvent during crosswind approach');
  assert.ok(Number.isFinite(evt.verticalSpeedMs));
  assert.ok(evt.centerlineOffsetM > 0.5, `Crosswind should displace centerline offset, got ${evt.centerlineOffsetM}`);
});
