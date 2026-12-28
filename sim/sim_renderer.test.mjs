import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AIRFIELD_MAPS,
  CAMERA_MODES,
  GRAPHICS_QUALITIES,
  computePapiLights,
  LOS_PILOT_POS,
  RUNWAY_SPEC,
  VTAIL_GEOMETRY,
  VERTEX_SHADER_SRC,
  FRAGMENT_SHADER_SRC,
  GROUND_VERTEX_SHADER_SRC,
  GROUND_SHADER_SRC,
  SKY_VERTEX_SHADER_SRC,
  SKY_SHADER_SRC,
  SHADOW_VERTEX_SHADER_SRC,
  SHADOW_SHADER_SRC,
  aerospaceToWebgl,
  mat4Identity,
  mat4Multiply,
  mat4Translate,
  mat4Scale,
  mat4RotateX,
  mat4RotateY,
  mat4RotateZ,
  mat4Perspective,
  mat4LookAt,
  transformPointMat4,
  projectWorldToScreen,
  buildAircraftBasisMatrix,
  getVTailHingeTransform,
  computeVTailSurfaceAnglesRad,
  computeWindsockTransform,
  computeGroundShadowParams,
  computeGroundShadowMatrix,
  computeLosFovDeg,
  computeCameraPose,
  computeHudTelemetryModel,
  computeLockHudModel,
  VTailRenderer,
} from './sim_renderer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SQRT1_2 = Math.SQRT1_2;

function mat4Det3(m) {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  return (
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20)
  );
}

function makeHudCanvasSpy(w = 1280, h = 720) {
  const calls = [];
  const ctx = {
    save() { calls.push(['save']); },
    restore() { calls.push(['restore']); },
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
    clearRect(x, y, cw, ch) { calls.push(['clearRect', x, y, cw, ch]); },
    fillRect(x, y, rw, rh) { calls.push(['fillRect', x, y, rw, rh]); },
    strokeRect() {},
    setTransform(...args) { calls.push(['setTransform', ...args]); },
    fillText(txt, x, y) { calls.push(['fillText', String(txt), x, y]); },
  };
  return {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    getBoundingClientRect: () => ({ width: w, height: h }),
    getContext: (type) => (type === '2d' ? ctx : null),
    _calls: calls,
  };
}

function makeMockWebGL2Canvas(w = 1280, h = 720) {
  const stats = {
    shadersCreated: 0,
    shadersDeleted: 0,
    programsCreated: 0,
    programsDeleted: 0,
    vaosCreated: 0,
    vaosDeleted: 0,
    buffersCreated: 0,
    buffersDeleted: 0,
    texturesCreated: 0,
    texturesDeleted: 0,
    drawCalls: 0,
    viewports: [],
    uniform1iCalls: [],
    nonFiniteUniforms: [],
  };

  function recordNonFinite(name, val) {
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) stats.nonFiniteUniforms.push([name, val]);
      return;
    }
    if (val && typeof val.length === 'number') {
      for (let i = 0; i < val.length; i++) {
        if (!Number.isFinite(val[i])) {
          stats.nonFiniteUniforms.push([name, i, val[i]]);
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

    createShader: () => ({ id: ++stats.shadersCreated }),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => { stats.shadersDeleted++; },

    createProgram: () => ({ id: ++stats.programsCreated }),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    useProgram: () => {},
    deleteProgram: () => { stats.programsDeleted++; },

    getUniformLocation: (_p, name) => ({ name }),
    uniformMatrix4fv: (loc, _t, v) => { recordNonFinite(loc?.name, v); },
    uniformMatrix3fv: (loc, _t, v) => { recordNonFinite(loc?.name, v); },
    uniform3fv: (loc, v) => { recordNonFinite(loc?.name, v); },
    uniform4fv: (loc, v) => { recordNonFinite(loc?.name, v); },
    uniform1f: (loc, v) => { recordNonFinite(loc?.name, v); },
    uniform1i: (loc, v) => { stats.uniform1iCalls.push([loc?.name, v]); },

    createVertexArray: () => ({ id: ++stats.vaosCreated }),
    bindVertexArray: () => {},
    deleteVertexArray: () => { stats.vaosDeleted++; },

    createBuffer: () => ({ id: ++stats.buffersCreated }),
    bindBuffer: () => {},
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    deleteBuffer: () => { stats.buffersDeleted++; },

    createTexture: () => ({ id: ++stats.texturesCreated }),
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    generateMipmap: () => {},
    activeTexture: () => {},
    deleteTexture: () => { stats.texturesDeleted++; },

    enable: () => {},
    disable: () => {},
    depthFunc: () => {},
    depthMask: () => {},
    blendFunc: () => {},
    polygonOffset: () => {},
    clearColor: () => {},
    clear: () => {},
    viewport: (x, y, vw, vh) => { stats.viewports.push([x, y, vw, vh]); },
    drawElements: () => { stats.drawCalls++; },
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

function makeSampleSimState(overrides = {}) {
  const base = {
    pose: {
      north: -100,
      east: 0,
      up: 0.18,
      rollDeg: 0,
      pitchDeg: 0,
      yawDeg: 0,
      webglPos: [0, 0.18, 100],
      forward: [0, 0, -1],
      right: [1, 0, 0],
      upVec: [0, 1, 0],
    },
    velocity: {
      airspeedMs: 25.0,
      airspeedKmh: 90.0,
      groundspeedMs: 25.0,
      verticalSpeedMs: 0.5,
      aoaDeg: 3.0,
      sideslipDeg: 0,
      gForce: 1.0,
      windVector: [0, 0, 0],
      windSpeedMs: 0,
      windDirDeg: 180,
    },
    surfaces: {
      leftAileron: 0,
      rightAileron: 0,
      leftTaileron: 0,
      rightTaileron: 0,
      throttle: 0.6,
      motor1ThrustN: 15,
      motor2ThrustN: 15,
      propRpm: 6200,
    },
    fc: {
      state: 1,
      stateName: 'RATE',
      armed: true,
      modePos: 1,
      modeName: 'RATE',
      failsafe: false,
      lostComms: false,
      throttleHigh: true,
    },
    status: {
      onGround: false,
      onRunway: false,
      inGroundEffect: false,
      stalled: false,
      stallSeverity: 0,
      wingDropDir: 0,
      crashed: false,
      crashReason: '',
      flightTimeS: 12.5,
      distanceFromPilotM: 30,
      headingTowardPilot: false,
      landingEvent: null,
    },
  };
  return {
    pose: { ...base.pose, ...(overrides.pose || {}) },
    velocity: { ...base.velocity, ...(overrides.velocity || {}) },
    surfaces: { ...base.surfaces, ...(overrides.surfaces || {}) },
    fc: { ...base.fc, ...(overrides.fc || {}) },
    status: { ...base.status, ...(overrides.status || {}) },
  };
}

test('T0: Pure offline module guarantees (no CDN URLs, no static import of sim_physics.js or sim_session.js)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'sim_renderer.js'), 'utf8');
  assert.equal(/https?:\/\//i.test(src), false, 'Must not contain external CDN URLs');
  assert.equal(/^\s*import\b.*sim_physics/im.test(src), false, 'Must not statically import sim_physics.js');
  assert.equal(/^\s*import\b.*sim_session/im.test(src), false, 'Must not statically import sim_session.js');
  assert.deepEqual(CAMERA_MODES, { LOS: 'los', CHASE: 'chase', FPV: 'fpv', HANGAR: 'hangar', ORBIT: 'orbit', FREE: 'free' });
  assert.deepEqual(LOS_PILOT_POS.webglPos, [-28, 1.7, 110]);
  assert.equal(RUNWAY_SPEC.lengthM, 240);
  assert.equal(RUNWAY_SPEC.widthM, 18);
  assert.equal(VTAIL_GEOMETRY.dihedralDeg, 45);
});

test('T1: Aerospace to WebGL coordinate mapping', () => {
  assert.deepEqual(aerospaceToWebgl({ north: -120, east: 9, up: 0.18 }), [9, 0.18, 120]);
  assert.deepEqual(aerospaceToWebgl({ north: 100, east: 25, up: 12 }), [25, 12, -100]);
  assert.deepEqual(aerospaceToWebgl([-110, -28, 1.7]), [-28, 1.7, 110]);
  assert.deepEqual(aerospaceToWebgl({ north: 0, east: 0, up: 0 }), [0, 0, 0]);
});

test('T2: Aircraft basis matrix orthonormality, det=+1, and gimbal-lock safety at ±90° pitch / 180° roll', () => {
  // Level North
  const mLevel = buildAircraftBasisMatrix({ north: 0, east: 0, up: 50, yawDeg: 0, pitchDeg: 0, rollDeg: 0 });
  assert.ok(Math.abs(mat4Det3(mLevel) - 1) < 1e-6);
  assert.deepEqual(transformPointMat4(mLevel, [0, 0, -1]), [0, 50, -1]); // nose -> +North (-Z)
  assert.deepEqual(transformPointMat4(mLevel, [1, 0, 0]), [1, 50, 0]);   // right wing -> +East (+X)

  // Yaw 90° East
  const mEast = buildAircraftBasisMatrix({ north: 0, east: 0, up: 10, yawDeg: 90, pitchDeg: 0, rollDeg: 0 });
  const noseEast = transformPointMat4(mEast, [0, 0, -1]);
  assert.ok(Math.abs(noseEast[0] - 1) < 1e-5 && Math.abs(noseEast[2]) < 1e-5);

  // Roll +90° (right wing down -> [0, -1, 0])
  const mRoll90 = buildAircraftBasisMatrix({ north: 0, east: 0, up: 0, yawDeg: 0, pitchDeg: 0, rollDeg: 90 });
  const rightWing = transformPointMat4(mRoll90, [1, 0, 0]);
  assert.ok(Math.abs(rightWing[1] - (-1)) < 1e-5);

  // Quaternion basis vectors at +90° pitch, -90° pitch, and 180° inverted roll
  const extremePoses = [
    { webglPos: [0, 80, 0], forward: [0, 1, 0], right: [1, 0, 0], upVec: [0, 0, 1] },
    { webglPos: [5, 80, -20], forward: [0, -1, 0], right: [1, 0, 0], upVec: [0, 0, -1] },
    { webglPos: [-10, 60, 15], forward: [0, 0, -1], right: [-1, 0, 0], upVec: [0, -1, 0] },
    { north: 10, east: -5, up: 40, yawDeg: 220, pitchDeg: 85, rollDeg: 135 },
  ];
  for (const p of extremePoses) {
    const m = buildAircraftBasisMatrix(p);
    for (let i = 0; i < 16; i++) assert.ok(Number.isFinite(m[i]));
    assert.ok(Math.abs(mat4Det3(m) - 1) < 1e-5, `det should be +1, got ${mat4Det3(m)}`);
    const c0 = [m[0], m[1], m[2]];
    const c1 = [m[4], m[5], m[6]];
    const c2 = [m[8], m[9], m[10]];
    assert.ok(Math.abs(Math.hypot(...c0) - 1) < 1e-5);
    assert.ok(Math.abs(Math.hypot(...c1) - 1) < 1e-5);
    assert.ok(Math.abs(Math.hypot(...c2) - 1) < 1e-5);
    assert.ok(Math.abs(c0[0]*c1[0] + c0[1]*c1[1] + c0[2]*c1[2]) < 1e-5);
    assert.ok(Math.abs(c1[0]*c2[0] + c1[1]*c2[1] + c1[2]*c2[2]) < 1e-5);
    assert.ok(Math.abs(c0[0]*c2[0] + c0[1]*c2[1] + c0[2]*c2[2]) < 1e-5);
  }
});

test('T3: Perspective, LookAt pole safety, and world-to-screen projection', () => {
  const proj = mat4Perspective((60 * Math.PI) / 180, 16 / 9, 0.5, 2500);
  const view = mat4LookAt([0, 2, 10], [0, 2, 0], [0, 1, 0]);
  const vp = mat4Multiply(proj, view);

  const center = projectWorldToScreen([0, 2, 0], vp, 1280, 720);
  assert.equal(center.inFront, true);
  assert.equal(center.visible, true);
  assert.ok(Math.abs(center.x - 640) < 1e-3);
  assert.ok(Math.abs(center.y - 360) < 1e-3);

  const rightUp = projectWorldToScreen([2, 3, 0], vp, 1280, 720);
  assert.ok(rightUp.x > 640 && rightUp.y < 360);

  const behind = projectWorldToScreen([0, 2, 20], vp, 1280, 720);
  assert.equal(behind.inFront, false);
  assert.equal(behind.visible, false);

  // Collinear pole lookAt (straight down)
  const poleView = mat4LookAt([0, 10, 0], [0, 0, 0], [0, 1, 0]);
  for (let i = 0; i < 16; i++) assert.ok(Number.isFinite(poleView[i]));
});

test('T4: LOS smart zoom FOV is monotonically decreasing and clamped in [8, 52]', () => {
  const f1 = computeLosFovDeg(5);
  const f30 = computeLosFovDeg(30);
  const f50 = computeLosFovDeg(50);
  const f100 = computeLosFovDeg(100);
  const f200 = computeLosFovDeg(200);
  const f500 = computeLosFovDeg(500);

  assert.equal(f1, 52);
  assert.ok(f30 > f50 && f50 > f100 && f100 > f200);
  assert.equal(f500, 8);
});

test('T5: Chase damping, ground clamping, teleport snap, and FPV camera alignment', () => {
  // Ground clamp in chase
  const groundState = makeSampleSimState({
    pose: { webglPos: [0, 0.18, 100], forward: [0, -0.3, -0.95], right: [1, 0, 0], upVec: [0, 0.95, -0.3] },
  });
  const chaseGround = computeCameraPose(CAMERA_MODES.CHASE, groundState, null, 1 / 60);
  assert.ok(chaseGround.eye[1] >= 0.45, `Chase eye Y clamped >= 0.45, got ${chaseGround.eye[1]}`);

  // Frame-rate invariance (4 steps at 60Hz vs 8 steps at 120Hz)
  const startState = makeSampleSimState({ pose: { webglPos: [0, 50, 0], forward: [0, 0, -1], right: [1, 0, 0], upVec: [0, 1, 0] } });
  const movedState = makeSampleSimState({ pose: { webglPos: [0, 52, -4], forward: [0, 0, -1], right: [1, 0, 0], upVec: [0, 1, 0] } });
  let cam60 = computeCameraPose(CAMERA_MODES.CHASE, startState, null, 1 / 60);
  for (let i = 0; i < 4; i++) cam60 = computeCameraPose(CAMERA_MODES.CHASE, movedState, cam60, 1 / 60);

  let cam120 = computeCameraPose(CAMERA_MODES.CHASE, startState, null, 1 / 120);
  for (let i = 0; i < 8; i++) cam120 = computeCameraPose(CAMERA_MODES.CHASE, movedState, cam120, 1 / 120);

  assert.ok(Math.abs(cam60.eye[2] - cam120.eye[2]) < 1e-4, '60Hz vs 120Hz chase damping should match');

  // Teleport snap (> 25m reset)
  const farState = makeSampleSimState({ pose: { webglPos: [100, 80, -200], forward: [0, 0, -1], right: [1, 0, 0], upVec: [0, 1, 0] } });
  const snapped = computeCameraPose(CAMERA_MODES.CHASE, farState, cam60, 1 / 60);
  assert.ok(Math.hypot(snapped.eye[0] - 100, snapped.eye[2] - (-200)) < 10);

  // FPV alignment
  const bankedState = makeSampleSimState({
    pose: { webglPos: [10, 40, -50], forward: [0.6, 0, -0.8], right: [0.48, -0.8, 0.36], upVec: [0.64, 0.6, 0.48] },
  });
  const fpv = computeCameraPose(CAMERA_MODES.FPV, bankedState, null, 1 / 60);
  const lookDir = [fpv.target[0] - fpv.eye[0], fpv.target[1] - fpv.eye[1], fpv.target[2] - fpv.eye[2]];
  const lLen = Math.hypot(...lookDir);
  const dotF = (lookDir[0] * 0.6 + lookDir[2] * -0.8) / lLen;
  assert.ok(dotF > 0.9999);
  assert.ok(Math.hypot(fpv.up[0] - 0.64, fpv.up[1] - 0.6, fpv.up[2] - 0.48) < 1e-5);
  assert.equal(fpv.fovDeg, 72);
});

test('T6: 45° V-tail hinge invariance, surface deflection signs, ground shadow & windsock', () => {
  // Hinge invariance on both fins across deflection angles
  for (const side of ['left', 'right']) {
    const m0 = getVTailHingeTransform(side, 0);
    const mPos = getVTailHingeTransform(side, 0.45);
    const mNeg = getVTailHingeTransform(side, -0.45);

    const hingePt0 = transformPointMat4(m0, [0.12, 0, VTAIL_GEOMETRY.tailHingeZLocal]);
    const hingePtPos = transformPointMat4(mPos, [0.12, 0, VTAIL_GEOMETRY.tailHingeZLocal]);
    const hingePtNeg = transformPointMat4(mNeg, [0.12, 0, VTAIL_GEOMETRY.tailHingeZLocal]);

    assert.ok(Math.hypot(hingePt0[0] - hingePtPos[0], hingePt0[1] - hingePtPos[1], hingePt0[2] - hingePtPos[2]) < 1e-5);
    assert.ok(Math.hypot(hingePt0[0] - hingePtNeg[0], hingePt0[1] - hingePtNeg[1], hingePt0[2] - hingePtNeg[2]) < 1e-5);

    // Check 45° fin normal in aircraft space
    const finNormal = [m0[4], m0[5], m0[6]];
    const expectedX = side === 'right' ? -SQRT1_2 : SQRT1_2;
    assert.ok(Math.abs(finNormal[0] - expectedX) < 1e-5);
    assert.ok(Math.abs(finNormal[1] - SQRT1_2) < 1e-5);
  }

  // Control surface sign consistency with sim_physics.js (+ = TE UP)
  const rollRight = computeVTailSurfaceAnglesRad({ leftAileron: -1, rightAileron: 1, leftTaileron: 0, rightTaileron: 0 });
  assert.ok(rollRight.leftAileronRad > 0, 'Left aileron TE DOWN uses +Rx');
  assert.ok(rollRight.rightAileronRad < 0, 'Right aileron TE UP uses -Rx');

  const pitchUp = computeVTailSurfaceAnglesRad({ leftAileron: 0, rightAileron: 0, leftTaileron: 0.5, rightTaileron: 0.5 });
  assert.ok(pitchUp.leftTaileronRad < 0 && pitchUp.rightTaileronRad < 0, 'Both tailerons deflect UP (-Rx)');

  const yawRight = computeVTailSurfaceAnglesRad({ leftAileron: 0, rightAileron: 0, leftTaileron: 0.5, rightTaileron: -0.5 });
  assert.ok(yawRight.leftTaileronRad < 0 && yawRight.rightTaileronRad > 0, 'Yaw right pushes both tailerons toward +X right');

  // Ground shadow y=0.03 and AGL scaling/alpha
  const sLow = computeGroundShadowParams({ webglPos: [12, 0.5, -40], forward: [0, 0, -1], yawDeg: 0 });
  const sHigh = computeGroundShadowParams({ webglPos: [12, 40, -40], forward: [0, 0, -1], yawDeg: 0 });
  assert.deepEqual(sLow.positionWebgl, [12, 0.03, -40]);
  assert.ok(sHigh.scale > sLow.scale);
  assert.ok(sHigh.blur > sLow.blur);
  assert.ok(sHigh.alpha < sLow.alpha);
  const shadowMat = computeGroundShadowMatrix({ north: 40, east: 12, up: 0.5, yawDeg: 0 });
  assert.ok(Math.abs(shadowMat[13] - 0.03) < 1e-6);

  // Windsock wind vector alignment and speed droop monotonicity
  const wsEast = computeWindsockTransform({ windVector: [0, 7, 0], windSpeedMs: 7, windDirDeg: 90 }, 0);
  const wsEastDirOnly = computeWindsockTransform({ windSpeedMs: 7, windDirDeg: 90 }, 0);
  assert.ok(Math.abs(wsEast.yawRad - Math.PI / 2) < 1e-5);
  assert.ok(Math.abs(wsEastDirOnly.yawRad - Math.PI / 2) < 1e-5);

  const wsCalm = computeWindsockTransform({ windVector: [0, 0, 0], windSpeedMs: 0 }, 0);
  const wsStrong = computeWindsockTransform({ windVector: [-12, 0, 0], windSpeedMs: 12 }, 0);
  assert.ok(wsCalm.droopRad > wsStrong.droopRad);

  // Infinity/-Infinity wind inputs must never produce NaN in windsock transform
  const wsInf = computeWindsockTransform(
    { windVector: [Infinity, -Infinity, 0], windSpeedMs: Infinity, windDirDeg: -Infinity },
    Infinity
  );
  assert.ok(Number.isFinite(wsInf.yawRad), `yawRad must be finite, got ${wsInf.yawRad}`);
  assert.ok(Number.isFinite(wsInf.droopRad), `droopRad must be finite, got ${wsInf.droopRad}`);
  assert.ok(Number.isFinite(wsInf.windSpeedMs), `windSpeedMs must be finite, got ${wsInf.windSpeedMs}`);
  assert.ok(Number.isFinite(wsInf.normWind), `normWind must be finite, got ${wsInf.normWind}`);
  for (let i = 0; i < wsInf.segmentAnglesRad.length; i++) {
    assert.ok(
      Number.isFinite(wsInf.segmentAnglesRad[i]),
      `segmentAnglesRad[${i}] must be finite, got ${wsInf.segmentAnglesRad[i]}`
    );
  }
});

test('T7: HUD telemetry model wrapping, speed conversion & stall alerts', () => {
  const state = makeSampleSimState({
    pose: { north: -100, east: 0, up: 35, yawDeg: 350, pitchDeg: 18, rollDeg: -10 },
    velocity: { airspeedMs: 13.5, airspeedKmh: 13.5 * 3.6, aoaDeg: 16.2, windSpeedMs: 4.5, windDirDeg: 90 },
    status: { stalled: true, headingTowardPilot: true, onGround: false, inGroundEffect: false },
  });

  const hud = computeHudTelemetryModel(
    state,
    { targetPoint: { north: 100, east: 35.2654, up: 0 } }, // ~10° bearing from (-100, 0)
    { mode: CAMERA_MODES.LOS, fovDeg: 25, distanceM: 90 },
    {}
  );

  assert.ok(Math.abs(hud.airspeedKmh - 13.5 * 3.6) < 1e-4);
  assert.ok(hud.targetRelBearingDeg > 15 && hud.targetRelBearingDeg < 25, `Wrapped bearing 350->10 = +20, got ${hud.targetRelBearingDeg}`);
  assert.equal(hud.stalled, true);
  assert.ok(hud.stallWarningText.includes('STALL'));
  assert.ok(hud.reverseCueText.includes('TERS GELİŞ'));
});

test('T8: GLSL ES 3.00 shader completeness and balanced braces', () => {
  const vertexShaders = [VERTEX_SHADER_SRC, GROUND_VERTEX_SHADER_SRC, SKY_VERTEX_SHADER_SRC, SHADOW_VERTEX_SHADER_SRC];
  const fragmentShaders = [FRAGMENT_SHADER_SRC, GROUND_SHADER_SRC, SKY_SHADER_SRC, SHADOW_SHADER_SRC];

  for (const src of [...vertexShaders, ...fragmentShaders]) {
    assert.ok(src.startsWith('#version 300 es'), 'Shader must start with #version 300 es');
    assert.ok(src.includes('void main()'), 'Shader must declare void main()');
    const opens = (src.match(/\{/g) || []).length;
    const closes = (src.match(/\}/g) || []).length;
    assert.equal(opens, closes, 'Shader braces must be balanced');
  }
  for (const fsSrc of fragmentShaders) {
    assert.ok(fsSrc.includes('precision highp float;'), 'Fragment shader must declare precision highp float;');
  }
  assert.ok(GROUND_SHADER_SRC.includes('fwidth('), 'Ground shader must use fwidth() anti-aliasing');
});

test('T9: VTailRenderer graceful WebGL2 fallback, 0x0 guard, and full mock-GL lifecycle', () => {
  // 1. Missing WebGL2 fallback
  const hudFallback = makeHudCanvasSpy(800, 600);
  const noGlCanvas = {
    width: 800,
    height: 600,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
    getContext: () => null,
  };
  const fallbackRenderer = new VTailRenderer(noGlCanvas, hudFallback);
  assert.equal(fallbackRenderer.glAvailable, false);
  assert.ok(hudFallback._calls.some((c) => c[0] === 'fillText' && c[1].includes('WebGL2 Kullanılamıyor')));
  fallbackRenderer.render(makeSampleSimState(), 1 / 60);
  assert.equal(fallbackRenderer.setCameraMode('fpv'), true);
  assert.equal(fallbackRenderer.setCameraMode('invalid'), false);
  assert.equal(fallbackRenderer.getCameraInfo().mode, 'fpv');
  fallbackRenderer.dispose();
  fallbackRenderer.dispose(); // idempotent

  // 2. Hidden tab 0x0 resize guard
  const zeroCanvas = {
    width: 0,
    height: 0,
    clientWidth: 0,
    clientHeight: 0,
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    getContext: () => null,
  };
  const hiddenRenderer = new VTailRenderer(zeroCanvas, makeHudCanvasSpy(0, 0));
  assert.equal(hiddenRenderer.resize(), false);
  hiddenRenderer.dispose();

  // 3. Full mock WebGL2 render lifecycle across all 3 cameras & scenario objects
  const glCanvas = makeMockWebGL2Canvas(1024, 576);
  const hudCanvas = makeHudCanvasSpy(1024, 576);
  const renderer = new VTailRenderer(glCanvas, hudCanvas);
  assert.equal(renderer.glAvailable, true);

  renderer.setScenarioObjects({
    gates: [
      { north: -20, east: 0, up: 35, yawDeg: 0, radiusM: 8, active: true, passed: false },
      { north: 60, east: 30, up: 45, yawDeg: 45, radiusM: 8, active: false, passed: true },
    ],
    targetPoint: { north: -120, east: 0, up: 0 },
  });

  const simState = makeSampleSimState({ status: { headingTowardPilot: true } });
  for (const mode of [CAMERA_MODES.CHASE, CAMERA_MODES.LOS, CAMERA_MODES.FPV]) {
    assert.equal(renderer.setCameraMode(mode), true);
    renderer.render(simState, 1 / 60, { bannerText: 'Test' });
    const info = renderer.getCameraInfo();
    assert.equal(info.mode, mode);
    assert.ok(Number.isFinite(info.fovDeg) && info.fovDeg > 0);
    assert.ok(Number.isFinite(info.distanceM));
  }

  assert.ok(glCanvas._stats.drawCalls > 20, `Expected multiple WebGL2 drawCalls, got ${glCanvas._stats.drawCalls}`);

  renderer.dispose();
  renderer.dispose(); // idempotent
  assert.equal(glCanvas._stats.programsDeleted, glCanvas._stats.programsCreated);
  assert.equal(glCanvas._stats.vaosDeleted, glCanvas._stats.vaosCreated);
  assert.equal(glCanvas._stats.buffersDeleted, glCanvas._stats.buffersCreated);
  assert.equal(glCanvas._stats.texturesDeleted, glCanvas._stats.texturesCreated);
});

test('High-performance GPU request, adapter reporting and one-shot crash effect in all cameras', () => {
  for (const camera of Object.values(CAMERA_MODES)) {
    const canvas = makeMockWebGL2Canvas();
    const gl = canvas.getContext('webgl2');
    gl.getExtension = name => name === 'WEBGL_debug_renderer_info' ? {UNMASKED_RENDERER_WEBGL: 0x9246} : null;
    gl.getParameter = param => param === 0x9246 ? 'Test adapter' : null;
    canvas.getContext = (name, opts) => {
      assert.equal(name, 'webgl2');
      assert.equal(opts.powerPreference, 'high-performance');
      return gl;
    };
    const hud = makeHudCanvasSpy();
    const renderer = new VTailRenderer(canvas, hud);
    assert.equal(renderer.gpuName, 'Test adapter');
    renderer.setCameraMode(camera);
    const crash = makeSampleSimState({ status: { crashed: true, crashReason: 'KIRIM · 1. binaya çarpıldı',
      impact: {kind:'building', buildingId:1, north:34.36, east:75, up:16} } });
    const draws = state => {
      const before = canvas._stats.drawCalls;
      renderer.render(state, 0.1);
      return canvas._stats.drawCalls - before;
    };
    const flash = draws(crash);
    for (let i = 0; i < 17; i++) draws(crash);
    const after = draws(crash);
    assert.ok(flash > after);
    assert.ok(hud._calls.some(c => c[0] === 'fillText' && c[1].includes('binaya çarpıldı')));
    draws(makeSampleSimState());
    assert.equal(draws(crash), flash);
    assert.deepEqual(canvas._stats.nonFiniteUniforms, []);
    renderer.dispose();
    assert.equal(canvas._stats.buffersCreated, canvas._stats.buffersDeleted);
  }
});

test('T10: buildAircraftBasisMatrix handles degenerate collinear/non-orthogonal inputs with det=+1', () => {
  const degeneratePoses = [
    // 1. Collinear upVec with forward (horizontal)
    { webglPos: [1, 2, 3], forward: [0, 0, -1], upVec: [0, 0, -1] },
    // 1b. Collinear upVec with forward (vertical nose-up where world +Y is also collinear)
    { webglPos: [0, 50, 0], forward: [0, 1, 0], upVec: [0, 1, 0] },
    // 1c. Collinear upVec with valid non-collinear right fallback
    { webglPos: [2, 10, -5], forward: [0, 0, -1], upVec: [0, 0, 1], right: [0, 1, 0] },
    // 2. Missing upVec + non-orthogonal right vector
    { webglPos: [0, 15, 0], forward: [0, 0, -1], right: [1, 0.5, 0.5] },
    // 3. Collinear right-only (horizontal & vertical)
    { webglPos: [-4, 20, 8], forward: [0, 0, -1], right: [0, 0, 1] },
    { webglPos: [0, 80, 0], forward: [0, -1, 0], right: [0, 1, 0] },
    // 4. Forward-only (neither upVec nor right)
    { webglPos: [3, 4, 5], forward: [0.6, 0.8, 0] },
  ];

  for (const pose of degeneratePoses) {
    const m = buildAircraftBasisMatrix(pose);
    for (let i = 0; i < 16; i++) {
      assert.ok(Number.isFinite(m[i]), `Matrix entry ${i} must be finite`);
    }
    const det = mat4Det3(m);
    assert.ok(Math.abs(det - 1) < 1e-5, `Expected det=+1, got ${det}`);

    const c0 = [m[0], m[1], m[2]];
    const c1 = [m[4], m[5], m[6]];
    const c2 = [m[8], m[9], m[10]];
    assert.ok(Math.abs(Math.hypot(...c0) - 1) < 1e-5, '|c0| must be 1');
    assert.ok(Math.abs(Math.hypot(...c1) - 1) < 1e-5, '|c1| must be 1');
    assert.ok(Math.abs(Math.hypot(...c2) - 1) < 1e-5, '|c2| must be 1');
    assert.ok(Math.abs(c0[0]*c1[0] + c0[1]*c1[1] + c0[2]*c1[2]) < 1e-5, 'c0·c1 must be 0');
    assert.ok(Math.abs(c1[0]*c2[0] + c1[1]*c2[1] + c1[2]*c2[2]) < 1e-5, 'c1·c2 must be 0');
    assert.ok(Math.abs(c0[0]*c2[0] + c0[1]*c2[1] + c0[2]*c2[2]) < 1e-5, 'c0·c2 must be 0');
  }

  // Verify non-orthogonal right-only case preserves bZ = -forward and re-orthogonalizes bX
  const mNonOrtho = buildAircraftBasisMatrix({
    webglPos: [0, 0, 0],
    forward: [0, 0, -1],
    right: [1, 0.5, 0.5],
  });
  assert.ok(Math.abs(mNonOrtho[10] - 1) < 1e-5);
  assert.ok(Math.abs(mNonOrtho[2]) < 1e-5, 'bX.z must be 0 (orthogonal to bZ=[0,0,1])');
});

test('T11: Infinity/NaN telemetry safety (no hang), uTex binding on init, and responsive narrow minimal HUD', () => {
  const infState = makeSampleSimState({
    pose: {
      north: Infinity,
      east: -Infinity,
      up: NaN,
      yawDeg: Infinity,
      pitchDeg: -Infinity,
      rollDeg: NaN,
      webglPos: [Infinity, NaN, -Infinity],
    },
    velocity: {
      airspeedMs: Infinity,
      airspeedKmh: NaN,
      verticalSpeedMs: -Infinity,
      aoaDeg: Infinity,
      windVector: [Infinity, -Infinity, 0],
      windSpeedMs: Infinity,
      windDirDeg: -Infinity,
    },
    surfaces: {
      throttle: Infinity,
      propRpm: Infinity,
    },
  });

  const hudModel = computeHudTelemetryModel(
    infState,
    { targetPoint: { north: 0, east: 0, up: Infinity } },
    { mode: CAMERA_MODES.FPV, fovDeg: Infinity, distanceM: NaN },
    {}
  );
  for (const key of [
    'airspeedMs', 'airspeedKmh', 'altitudeAglM', 'verticalSpeedMs',
    'aoaDeg', 'rollDeg', 'pitchDeg', 'yawDeg', 'windSpeedMs', 'windDirDeg',
    'throttlePct', 'targetBearingDeg', 'targetRelBearingDeg', 'targetDistanceM',
    'fovDeg', 'distanceM',
  ]) {
    assert.ok(Number.isFinite(hudModel[key]), `HUD field ${key} must be finite, got ${hudModel[key]}`);
  }

  // Render in FPV with Infinity telemetry -> must complete cleanly without hanging
  const glCanvas = makeMockWebGL2Canvas(480, 360);
  const hudCanvas = makeHudCanvasSpy(480, 360);
  const renderer = new VTailRenderer(glCanvas, hudCanvas);

  // uTex must be explicitly bound to 0 right after _progMain link (before first render)
  assert.ok(
    glCanvas._stats.uniform1iCalls.some(([name, val]) => name === 'uTex' && val === 0),
    'uTex must be initialized to 0 during _initWebGL2'
  );

  renderer.setCameraMode(CAMERA_MODES.FPV);
  renderer.render(infState, 1 / 60);
  assert.ok(hudCanvas._calls.some((c) => c[0] === 'fillText'));
  assert.deepEqual(
    glCanvas._stats.nonFiniteUniforms,
    [],
    `FPV render with Infinity wind/telemetry must emit zero NaN uniforms, got ${JSON.stringify(glCanvas._stats.nonFiniteUniforms)}`
  );

  // Responsive narrow viewport (< 544 px) in CHASE mode (with Infinity state): zero NaN uniforms & top pills must NOT overlap
  hudCanvas._calls.length = 0;
  renderer.setCameraMode(CAMERA_MODES.CHASE);
  renderer.render(infState, 1 / 60);
  assert.deepEqual(
    glCanvas._stats.nonFiniteUniforms,
    [],
    `CHASE render with Infinity wind/telemetry must emit zero NaN uniforms, got ${JSON.stringify(glCanvas._stats.nonFiniteUniforms)}`
  );

  hudCanvas._calls.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  const topRects = hudCanvas._calls
    .filter((c) => c[0] === 'fillRect' && c[2] < 60 && c[3] >= 120)
    .map((c) => ({ x: c[1], y: c[2], w: c[3], h: c[4] }));
  assert.ok(topRects.length >= 2, 'Expected at least 2 top HUD pill fillRect calls');
  const [p1, p2] = topRects;
  const overlapX = p1.x < p2.x + p2.w && p1.x + p1.w > p2.x;
  const overlapY = p1.y < p2.y + p2.h && p1.y + p1.h > p2.y;
  assert.equal(overlapX && overlapY, false, 'Top HUD pills must not overlap on 480px viewport');

  renderer.dispose();

  // Narrow 440px viewport in FPV mode: bottom telemetry badges & AoA bar must stack cleanly with zero overlap
  const glNarrow = makeMockWebGL2Canvas(440, 360);
  const hudNarrow = makeHudCanvasSpy(440, 360);
  const rNarrow = new VTailRenderer(glNarrow, hudNarrow);
  rNarrow.setCameraMode(CAMERA_MODES.FPV);
  rNarrow.render(makeSampleSimState(), 1 / 60);
  const fpvBottomRects = hudNarrow._calls
    .filter((c) => c[0] === 'fillRect' && c[2] >= 360 - 90 && c[3] >= 120 && c[4] >= 20)
    .map((c) => ({ x: c[1], y: c[2], w: c[3], h: c[4] }));
  assert.equal(fpvBottomRects.length, 3, `Expected AoA bar + 2 bottom badges, got ${fpvBottomRects.length}`);
  for (let i = 0; i < fpvBottomRects.length; i++) {
    const a = fpvBottomRects[i];
    assert.ok(a.x >= 0 && a.x + a.w <= 440, `Bottom HUD rect ${i} must fit within 440px width`);
    assert.ok(a.y >= 0 && a.y + a.h <= 360, `Bottom HUD rect ${i} must fit within 360px height`);
    for (let j = i + 1; j < fpvBottomRects.length; j++) {
      const b = fpvBottomRects[j];
      const ox = a.x < b.x + b.w && a.x + a.w > b.x;
      const oy = a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(ox && oy, false, `FPV narrow HUD rects ${i} and ${j} must not overlap at w=440`);
    }
  }
  rNarrow.dispose();
});

test('T12: setAircraftGeometry updates geometry snapshot, 30° V-tail hinge normal, and ground shadow scale', () => {
  const glCanvas = makeMockWebGL2Canvas(1024, 576);
  const hudCanvas = makeHudCanvasSpy(1024, 576);
  const renderer = new VTailRenderer(glCanvas, hudCanvas);

  // Verify default 1.4 / 0.35 / 45°
  const defGeom = renderer.getAircraftGeometry();
  assert.equal(defGeom.wingspanM, 1.4);
  assert.equal(defGeom.wingAreaM2, 0.35);
  assert.equal(defGeom.meanChordM, 0.25);
  assert.equal(defGeom.vTailDihedralDeg, 45);
  assert.equal(defGeom.spanScale, 1.0);
  assert.equal(defGeom.chordScale, 1.0);

  // Update geometry: wingspan 2.1m, wingArea 0.70m², dihedral 30°
  const updated = renderer.setAircraftGeometry({
    wingspanM: 2.1,
    wingAreaM2: 0.70,
    vTailDihedralDeg: 30,
  });
  assert.equal(updated.wingspanM, 2.1);
  assert.equal(updated.wingAreaM2, 0.70);
  assert.ok(Math.abs(updated.meanChordM - (0.70 / 2.1)) < 1e-6);
  assert.equal(updated.vTailDihedralDeg, 30);
  assert.ok(Math.abs(updated.spanScale - 1.5) < 1e-6);
  assert.ok(Math.abs(updated.chordScale - ((0.70 / 2.1) / 0.25)) < 1e-6);

  // V-tail 30° hinge normal check
  for (const side of ['left', 'right']) {
    const m30 = getVTailHingeTransform(side, 0, 30);
    const finNormal = [m30[4], m30[5], m30[6]];
    const expectedX = (side === 'right' ? -1 : 1) * Math.sin(30 * Math.PI / 180);
    const expectedY = Math.cos(30 * Math.PI / 180);
    assert.ok(Math.abs(finNormal[0] - expectedX) < 1e-5);
    assert.ok(Math.abs(finNormal[1] - expectedY) < 1e-5);
  }

  // Ground shadow scales with updated wingspan/wingArea
  const pose = { webglPos: [0, 5, 0], forward: [0, 0, -1], yawDeg: 0 };
  const sDefault = computeGroundShadowParams(pose);
  const sScaled = computeGroundShadowParams(pose, updated);
  assert.ok(Math.abs(sScaled.scaleX - sDefault.scaleX * 1.5) < 1e-5);
  assert.ok(sScaled.scale > sDefault.scale);
  assert.ok(sScaled.scaleZ > sDefault.scaleZ);

  const mShadowScaled = computeGroundShadowMatrix(pose, updated);
  assert.ok(Math.abs(Math.hypot(mShadowScaled[0], mShadowScaled[1], mShadowScaled[2]) - sScaled.scaleX) < 1e-5);

  // Verify safe clamping
  const clamped = renderer.setAircraftGeometry({ wingspanM: 99, wingAreaM2: 0.01, vTailDihedralDeg: 5 });
  assert.equal(clamped.wingspanM, 5.0);
  assert.equal(clamped.wingAreaM2, 0.1);
  assert.equal(clamped.vTailDihedralDeg, 15);

  // Render with modified geometry and reset to defaults
  renderer.setAircraftGeometry({ wingspanM: 2.1, wingAreaM2: 0.70, vTailDihedralDeg: 30 });
  renderer.setCameraMode(CAMERA_MODES.CHASE);
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(glCanvas._stats.drawCalls > 15);

  const resetGeom = renderer.setAircraftGeometry();
  assert.equal(resetGeom.wingspanM, 1.4);
  assert.equal(resetGeom.wingAreaM2, 0.35);
  assert.equal(resetGeom.vTailDihedralDeg, 45);

  renderer.dispose();
});

test('T13: Teknofest targetUav & lockInfo rendering, computeLockHudModel, and clean dispose', () => {
  // 1. Pure computeLockHudModel unit checks (inBox tracking, locked, and off-screen projection)
  const proj = mat4Perspective((72 * Math.PI) / 180, 1280 / 720, 0.15, 2500);
  const view = mat4LookAt([0, 60, 0], [0, 60, -50], [0, 1, 0]);
  const vp = mat4Multiply(proj, view);

  const trackingModel = computeLockHudModel(
    { active: true, inBox: true, progressS: 2.5, requiredS: 4.0, distanceM: 42, locked: false },
    { webglPos: [0, 60, -42] },
    vp,
    1280,
    720
  );
  assert.equal(trackingModel.active, true);
  assert.equal(trackingModel.inBox, true);
  assert.equal(trackingModel.locked, false);
  assert.equal(trackingModel.boxColor, '#facc15');
  assert.ok(Math.abs(trackingModel.progressRatio - 0.625) < 1e-5);
  assert.ok(trackingModel.statusLabel.includes('KİLİTLENİYOR'));
  assert.equal(trackingModel.targetIndicator.onScreen, true);
  assert.ok(Math.abs(trackingModel.targetIndicator.x - 640) < 1);
  assert.ok(Math.abs(trackingModel.targetIndicator.y - 360) < 1);

  const behindModel = computeLockHudModel(
    { active: true, inBox: false, progressS: 0, requiredS: 4.0, distanceM: 85, locked: false },
    { webglPos: [20, 60, 40] },
    vp,
    1280,
    720
  );
  assert.equal(behindModel.boxColor, '#38bdf8');
  assert.equal(behindModel.targetIndicator.offScreen, true);
  assert.equal(behindModel.targetIndicator.inFront, false);
  // Behind & right -> right half of screen (drawX > 640), arrow pointing right (|angle| < PI/2)
  assert.ok(behindModel.targetIndicator.drawX > 640, `Expected drawX > 640, got ${behindModel.targetIndicator.drawX}`);
  assert.ok(
    Math.abs(behindModel.targetIndicator.arrowAngleRad) < Math.PI / 2,
    `Expected |arrowAngleRad| < PI/2, got ${behindModel.targetIndicator.arrowAngleRad}`
  );

  // Behind & above -> top half of screen (drawY < 360), arrow pointing up (angle < 0)
  const behindAbove = computeLockHudModel(
    { active: true, inBox: false, progressS: 0, requiredS: 4.0, distanceM: 45, locked: false },
    { webglPos: [0, 80, 40] },
    vp,
    1280,
    720
  );
  assert.equal(behindAbove.targetIndicator.inFront, false);
  assert.ok(behindAbove.targetIndicator.drawY < 360, `Expected drawY < 360, got ${behindAbove.targetIndicator.drawY}`);
  assert.ok(behindAbove.targetIndicator.arrowAngleRad < 0, `Expected arrowAngleRad < 0, got ${behindAbove.targetIndicator.arrowAngleRad}`);

  // Behind & right & above (cam [0,50,0] looking [0,50,-50], target [25,60,50]) -> top-right quadrant
  const vp50 = mat4Multiply(proj, mat4LookAt([0, 50, 0], [0, 50, -50], [0, 1, 0]));
  const behindRightAbove = computeLockHudModel(
    { active: true, inBox: false, progressS: 0, requiredS: 4.0, distanceM: 57, locked: false },
    { webglPos: [25, 60, 50] },
    vp50,
    1280,
    720
  );
  assert.equal(behindRightAbove.targetIndicator.inFront, false);
  assert.ok(behindRightAbove.targetIndicator.drawX > 640, `Expected drawX > 640, got ${behindRightAbove.targetIndicator.drawX}`);
  assert.ok(behindRightAbove.targetIndicator.drawY < 360, `Expected drawY < 360, got ${behindRightAbove.targetIndicator.drawY}`);

  // 90° abeam continuity across z = -0.1 (just in front) to z = +0.1 (just behind)
  const justInFront = computeLockHudModel(
    { active: true, inBox: false, progressS: 0, requiredS: 4.0, distanceM: 20, locked: false },
    { webglPos: [20, 60, -0.1] },
    vp,
    1280,
    720
  );
  const justBehind = computeLockHudModel(
    { active: true, inBox: false, progressS: 0, requiredS: 4.0, distanceM: 20, locked: false },
    { webglPos: [20, 60, 0.1] },
    vp,
    1280,
    720
  );
  assert.equal(justInFront.targetIndicator.inFront, true);
  assert.equal(justBehind.targetIndicator.inFront, false);
  assert.ok(justInFront.targetIndicator.drawX > 1200 && justBehind.targetIndicator.drawX > 1200);
  assert.ok(Math.abs(justInFront.targetIndicator.drawX - justBehind.targetIndicator.drawX) < 1e-3);
  assert.ok(Math.abs(justInFront.targetIndicator.drawY - justBehind.targetIndicator.drawY) < 1.0);
  assert.ok(Math.abs(justInFront.targetIndicator.arrowAngleRad) < 0.05);
  assert.ok(Math.abs(justBehind.targetIndicator.arrowAngleRad) < 0.05);

  const lockedModel = computeLockHudModel(
    { active: true, inBox: true, progressS: 4.0, requiredS: 4.0, distanceM: 35, locked: true, targetScreenX: 640, targetScreenY: 360 },
    null,
    vp,
    1280,
    720
  );
  assert.equal(lockedModel.locked, true);
  assert.equal(lockedModel.boxColor, '#4ade80');
  assert.ok(lockedModel.statusLabel.includes('KİLİTLENDİ'));

  // 2. VTailRenderer FPV render: targetUav must still be drawn in FPV & lock-on HUD drawn on Canvas2D
  const glCanvas = makeMockWebGL2Canvas(1280, 720);
  const hudCanvas = makeHudCanvasSpy(1280, 720);
  const renderer = new VTailRenderer(glCanvas, hudCanvas);
  const simState = makeSampleSimState({
    pose: { north: 0, east: 0, up: 60, webglPos: [0, 60, 0], forward: [0, 0, -1], right: [1, 0, 0], upVec: [0, 1, 0] },
  });

  renderer.setCameraMode(CAMERA_MODES.FPV);
  renderer.setScenarioObjects({ gates: [], targetPoint: null, targetUav: null, lockInfo: null });
  renderer.render(simState, 1 / 60);
  const fpvCallsWithoutTarget = glCanvas._stats.drawCalls;

  glCanvas._stats.drawCalls = 0;
  hudCanvas._calls.length = 0;
  renderer.setScenarioObjects({
    gates: [{ north: 40, east: 0, up: 60, yawDeg: 0, radiusM: 8, active: true, passed: false }],
    targetPoint: { north: 50, east: 0, up: 60 },
    targetUav: {
      webglPos: [0, 60, -45],
      forward: [0, 0, -1],
      right: [1, 0, 0],
      upVec: [0, 1, 0],
    },
    lockInfo: {
      active: true,
      inBox: true,
      progressS: 4.0,
      requiredS: 4.0,
      distanceM: 45,
      locked: true,
    },
  });
  renderer.render(simState, 1 / 60);
  const fpvCallsWithTarget = glCanvas._stats.drawCalls;

  assert.ok(
    fpvCallsWithTarget > fpvCallsWithoutTarget + 2,
    `Expected targetUav + shadow + gates draw calls in FPV (${fpvCallsWithTarget} > ${fpvCallsWithoutTarget})`
  );
  assert.ok(
    hudCanvas._calls.some((c) => c[0] === 'fillText' && c[1].includes('KİLİTLENME KUTUSU')),
    'HUD must draw KİLİTLENME KUTUSU'
  );
  assert.ok(
    hudCanvas._calls.some((c) => c[0] === 'fillText' && c[1].includes('KİLİTLENDİ')),
    'HUD must draw KİLİTLENDİ status label'
  );
  assert.ok(
    hudCanvas._calls.some((c) => c[0] === 'fillText' && c[1].includes('45 m')),
    'HUD must draw target distance readout'
  );

  renderer.dispose();
  assert.equal(glCanvas._stats.programsDeleted, glCanvas._stats.programsCreated);
  assert.equal(glCanvas._stats.vaosDeleted, glCanvas._stats.vaosCreated);
  assert.equal(glCanvas._stats.buffersDeleted, glCanvas._stats.buffersCreated);
  assert.equal(glCanvas._stats.texturesDeleted, glCanvas._stats.texturesCreated);
});

test('Renderer draws only installed wheels, sweeps both wingtips aft and uses the aircraft FPV stall band', () => {
  const canvas = makeMockWebGL2Canvas(), hud = makeHudCanvasSpy();
  const renderer = new VTailRenderer(canvas, hud);
  const gl = canvas.getContext('webgl2'), state = makeSampleSimState({pose: {webglPos: [0,5,0]}});
  let model, vao, draws;
  gl.uniformMatrix4fv = (loc, _, data) => { if (loc.name === 'uModel') model = Array.from(data); };
  gl.bindVertexArray = v => { vao = v; };
  gl.drawElements = () => { if (model && vao) draws.push({vao, x: model[12], y: model[13], z: model[14]}); };
  function render(gearType, wingSweepDeg = 0) {
    draws = [];
    renderer.setAircraftGeometry({wingspanM: 1.4, wingAreaM2: 0.35, gearType, wingSweepDeg});
    renderer.render(state, 1/60);
    return draws;
  }
  const tri = render('tricycle'), belly = render('belly_handlaunch'), tail = render('taildragger');
  const wheelDraws = tri.filter(d => !belly.some(b => b.vao === d.vao));
  assert.equal(wheelDraws.length, 3);
  const mains = wheelDraws.filter(d => Math.abs(Math.abs(d.x) - 0.22) < 1e-5);
  assert.equal(mains.length, 2);
  const aftGear = tail.filter(d => !belly.some(b => b.vao === d.vao));
  assert.equal(aftGear.length, 3);
  assert.ok(aftGear.every(d => d.vao === mains[0].vao));
  assert.ok(aftGear.some(d => Math.abs(d.z - 0.50) < 1e-5));
  const swept = render('tricycle', 25);
  for (const x of [-0.7, 0.7]) {
    const tip = tri.find(d => Math.abs(d.x - x) < 1e-6);
    const after = swept.find(d => d.vao === tip.vao);
    assert.ok(Math.abs(after.z - tip.z - Math.abs(x) * Math.tan(25 * Math.PI / 180)) < 1e-5);
  }
  renderer.setCameraMode('fpv');
  function band(stallSpeed1gMs) {
    state.status.stallSpeed1gMs = stallSpeed1gMs;
    hud._calls.length = 0;
    renderer.render(state, 1/60);
    return hud._calls.find(c => c[0] === 'fillRect' && c[1] === 87 && c[3] === 7)[2];
  }
  assert.ok(Math.abs(band(12) - band(24) - 12 * 3.6) < 1e-5);
  assert.ok(Math.abs(band(undefined) - band(14.64)) < 1e-8);
  renderer.dispose();
});

test('Selectable maps preserve classic map intact, switch to modern/marmara_kulliye/valley cleanly, and drive PAPI glideslope', () => {
  assert.ok(AIRFIELD_MAPS.classic && AIRFIELD_MAPS.modern && AIRFIELD_MAPS.valley && AIRFIELD_MAPS.marmara_kulliye);
  assert.ok(GRAPHICS_QUALITIES.advanced && GRAPHICS_QUALITIES.simple);
  assert.equal(AIRFIELD_MAPS.classic.mapStyle, 0);
  assert.equal(AIRFIELD_MAPS.classic.modernShading, 0);
  assert.equal(AIRFIELD_MAPS.modern.mapStyle, 1);
  assert.equal(AIRFIELD_MAPS.modern.modernShading, 1);
  assert.equal(AIRFIELD_MAPS.valley.mapStyle, 2);
  assert.equal(AIRFIELD_MAPS.marmara_kulliye.mapStyle, 3);
  assert.equal(AIRFIELD_MAPS.marmara_kulliye.modernShading, 1);

  // PAPI glideslope indicator transitions cleanly (4 RED below 2.6 deg -> 2R/2W near 3.5 deg -> 4 WHITE >= 4.3 deg)
  assert.deepEqual(computePapiLights({ north: -182, east: 0, up: 2.0 }), [false, false, false, false]);
  assert.deepEqual(computePapiLights({ north: -182, east: 0, up: 6.1 }), [false, false, true, true]);
  assert.deepEqual(computePapiLights({ north: -182, east: 0, up: 9.0 }), [true, true, true, true]);
  assert.equal(computePapiLights({ north: Infinity, east: NaN, up: Infinity }).length, 4);

  const canvas = makeMockWebGL2Canvas(1280, 720);
  const hud = makeHudCanvasSpy(1280, 720);
  const renderer = new VTailRenderer(canvas, hud);
  assert.equal(renderer.getMap(), 'classic');
  assert.equal(renderer.setMap('nonexistent_map'), false);
  assert.equal(renderer.getGraphicsQuality(), 'advanced');
  assert.equal(renderer.setGraphicsQuality('ultra_fake'), false);
  assert.equal(renderer.getGraphicsQuality(), 'advanced');

  const drawCountByMap = {};
  for (const mapId of ['classic', 'modern', 'marmara_kulliye', 'valley']) {
    assert.equal(renderer.setMap(mapId), true);
    assert.equal(renderer.getMap(), mapId);
    canvas._stats.drawCalls = 0;
    renderer.render(makeSampleSimState({ pose: { north: -182, east: 0, up: 6.1, webglPos: [0, 6.1, 182] } }), 1 / 60);
    drawCountByMap[mapId] = canvas._stats.drawCalls;
    assert.deepEqual(canvas._stats.nonFiniteUniforms, []);
    // Infinity telemetry safety across all maps
    renderer.render(makeSampleSimState({ pose: { north: Infinity, east: NaN, up: Infinity, webglPos: [Infinity, NaN, -Infinity] } }), 1 / 60);
    assert.deepEqual(canvas._stats.nonFiniteUniforms, []);
  }
  assert.ok(drawCountByMap.modern > drawCountByMap.classic, 'Modern map adds PAPI/radar/hangar/forest VAOs while preserving classic map');
  assert.ok(drawCountByMap.marmara_kulliye > drawCountByMap.classic, 'Marmara Kulliyesi map renders campus/mosque/faculties/sports while preserving classic map');
  assert.ok(drawCountByMap.valley > drawCountByMap.classic, 'Valley map adds alpine mountains/chalet/PAPI while preserving classic map');

  // Verify Graphics Quality toggle ('simple' skips forests/textured passes vs 'advanced')
  assert.equal(renderer.setGraphicsQuality('simple'), true);
  assert.equal(renderer.getGraphicsQuality(), 'simple');
  for (const mapId of ['classic', 'modern', 'marmara_kulliye', 'valley']) {
    renderer.setMap(mapId);
    canvas._stats.drawCalls = 0;
    renderer.render(makeSampleSimState({ pose: { north: -182, east: 0, up: 6.1, webglPos: [0, 6.1, 182] } }), 1 / 60);
    const simpleCalls = canvas._stats.drawCalls;
    assert.deepEqual(canvas._stats.nonFiniteUniforms, []);
    if (mapId === 'classic') {
      assert.equal(simpleCalls, drawCountByMap.classic, 'Classic map draw path remains identical across quality modes');
    } else {
      assert.ok(simpleCalls < drawCountByMap[mapId], `Simple graphics mode skips tree/heavy passes on ${mapId} (${simpleCalls} < ${drawCountByMap[mapId]})`);
    }
  }
  assert.equal(renderer.setGraphicsQuality('advanced'), true);
  renderer.setMap('marmara_kulliye');
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState({ pose: { north: -182, east: 0, up: 6.1, webglPos: [0, 6.1, 182] } }), 1 / 60);
  assert.equal(canvas._stats.drawCalls, drawCountByMap.marmara_kulliye, 'Restoring advanced graphics restores full draw passes');

  renderer.dispose();
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});
test('T14: Prototype-property guards, gForce wingtip/touchdown FX, FPV HUD non-overlap, and Shadow FBO dispose', () => {
  const canvas = makeMockWebGL2Canvas(845, 368);
  const gl = canvas.getContext('webgl2');
  let fbosCreated = 0;
  let fbosDeleted = 0;
  let bufferSubDataCalls = 0;
  gl.FRAMEBUFFER = 0x8D40;
  gl.FRAMEBUFFER_COMPLETE = 0x8CD5;
  gl.DEPTH_ATTACHMENT = 0x8D00;
  gl.DEPTH_COMPONENT24 = 0x81A6;
  gl.DEPTH_COMPONENT = 0x1902;
  gl.NEAREST = 0x2600;
  gl.DYNAMIC_DRAW = 0x88E8;
  gl.createFramebuffer = () => ({ id: ++fbosCreated });
  gl.bindFramebuffer = () => {};
  gl.framebufferTexture2D = () => {};
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  gl.deleteFramebuffer = () => { fbosDeleted++; };
  gl.colorMask = () => {};
  gl.bufferSubData = () => { bufferSubDataCalls++; };

  const hud = makeHudCanvasSpy(845, 368);
  const rectCalls = [];
  hud.getContext('2d').rect = (x, y, w, h) => { rectCalls.push([x, y, w, h]); };
  const renderer = new VTailRenderer(canvas, hud);

  // Prototype-property keys must be rejected by setMap & setGraphicsQuality
  for (const bad of ['toString', 'constructor', 'valueOf', '__proto__']) {
    assert.equal(renderer.setMap(bad), false);
    assert.equal(renderer.setGraphicsQuality(bad), false);
  }
  assert.equal(renderer.getMap(), 'classic');
  assert.equal(renderer.getGraphicsQuality(), 'advanced');

  // Switch to modern advanced and verify wingtip vortex spawns via velocity.gForce > 1.8 & touchdown puff spawns
  assert.equal(renderer.setMap('modern'), true);
  renderer.setCameraMode(CAMERA_MODES.CHASE);
  const highGState = makeSampleSimState({
    pose: { north: 0, east: 0, up: 45, webglPos: [0, 45, 0] },
    velocity: { airspeedMs: 28, aoaDeg: 3.0, gForce: 2.4, stallProximity: 0.1 },
    status: { onGround: false },
  });
  for (let i = 0; i < 4; i++) renderer.render(highGState, 0.02);
  assert.ok(bufferSubDataCalls >= 1, `Expected high-G wingtip vortex bufferSubData upload, got ${bufferSubDataCalls}`);

  const beforeTouchdown = bufferSubDataCalls;
  const touchdownState = makeSampleSimState({
    pose: { north: 10, east: 0, up: 0.18, webglPos: [0, 0.18, -10] },
    velocity: { airspeedMs: 16, aoaDeg: 2.0, gForce: 1.0, stallProximity: 0 },
    status: { onGround: true },
  });
  renderer.render(touchdownState, 1 / 60);
  assert.ok(bufferSubDataCalls > beforeTouchdown, 'Expected touchdown puff particle upload');
  assert.deepEqual(canvas._stats.nonFiniteUniforms, []);

  // FPV HUD clip bounds at 845x368: pitch ladder strictly below bank roll arc & above AoA bar (h - 84 = 284)
  rectCalls.length = 0;
  hud._calls.length = 0;
  renderer.setCameraMode(CAMERA_MODES.FPV);
  renderer.render(highGState, 1 / 60);
  assert.ok(rectCalls.length >= 2, 'Expected pitch ladder + FPV clip rects');
  const [ladderRect, fpvRect] = rectCalls;
  const cy = 368 * 0.5 + 8;
  const arcR = 368 * 0.31;
  assert.ok(ladderRect[1] >= Math.round(cy - arcR + 24), `Pitch ladder clip top (${ladderRect[1]}) must clear bank roll arc`);
  assert.ok(ladderRect[1] + ladderRect[3] <= 368 - 84 - 4, 'Pitch ladder clip bottom must stay above AoA bar');
  assert.ok(fpvRect[1] >= 72, 'FPV vector clip top must clear PİST pill');
  assert.ok(fpvRect[1] + fpvRect[3] <= 368 - 84 - 4, 'FPV vector clip bottom must stay above AoA bar');

  // Verify zero bottom-badge overlap at w=500 (compact) and w=530 (non-compact)
  for (const testW of [500, 530]) {
    const cW = makeMockWebGL2Canvas(testW, 368);
    const hW = makeHudCanvasSpy(testW, 368);
    const rW = new VTailRenderer(cW, hW);
    rW.setCameraMode(CAMERA_MODES.FPV);
    rW.render(makeSampleSimState({ velocity: { windSpeedMs: 7.0, headwindMs: 2.0, crosswindMs: 6.5 } }), 1 / 60);
    const bottomBadges = hW._calls
      .filter((c) => c[0] === 'fillRect' && c[2] >= 368 - 65 && c[3] >= 120 && c[4] >= 20)
      .map((c) => ({ x: c[1], y: c[2], w: c[3], h: c[4] }));
    assert.equal(bottomBadges.length, 2, `Expected 2 bottom FPV badges at w=${testW}, got ${bottomBadges.length}`);
    const [a, b] = bottomBadges;
    const ox = a.x < b.x + b.w && a.x + a.w > b.x;
    const oy = a.y < b.y + b.h && a.y + a.h > b.y;
    assert.equal(ox && oy, false, `Bottom FPV badges must not overlap at w=${testW}`);
    rW.dispose();
  }

  // Verify 100% WebGL2 resource cleanup including Shadow FBO and shaders
  renderer.dispose();
  assert.ok(fbosCreated >= 1, 'Expected Shadow FBO creation');
  assert.equal(fbosDeleted, fbosCreated);
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});
test('T15: SuperNova v2 and v3 CAD visual models render cleanly in Hangar/Chase across qualities with full WebGL2 disposal', () => {
  const canvas = makeMockWebGL2Canvas(1280, 720);
  const hud = makeHudCanvasSpy(1280, 720);
  const renderer = new VTailRenderer(canvas, hud);

  const configs = [
    { visualModel: 'classic', wingspanM: 1.4, wingAreaM2: 0.35, wingtipType: 'standard', gearType: 'tricycle', tailArmRatio: 1.0 },
    { visualModel: 'supernova_v2', wingspanM: 1.45, wingAreaM2: 0.35, wingtipType: 'winglet', gearType: 'belly_handlaunch', tailArmRatio: 0.72, wingSweepDeg: 14, vTailDihedralDeg: 42 },
    { visualModel: 'supernova_v3', wingspanM: 1.80, wingAreaM2: 0.43, wingtipType: 'hoerner', gearType: 'belly_handlaunch', tailArmRatio: 1.05, wingSweepDeg: 3.5, vTailDihedralDeg: 38 },
  ];

  for (const cfg of configs) {
    const applied = renderer.setAircraftGeometry(cfg);
    assert.equal(applied.visualModel, cfg.visualModel);
    assert.equal(renderer.getAircraftGeometry().visualModel, cfg.visualModel);

    for (const quality of ['advanced', 'classic']) {
      renderer.setGraphicsQuality(quality);
      for (const cam of [CAMERA_MODES.HANGAR, CAMERA_MODES.CHASE]) {
        renderer.setCameraMode(cam);
        renderer.render(makeSampleSimState({
          aero: { tailType: 'v_tail', wingMount: 'mid', wingSweepDeg: cfg.wingSweepDeg || 0, wingDihedralDeg: 2 },
          propulsion: { motorLayout: 'twin_wing', motorCount: 2, rotorRpmL: 9200, rotorRpmR: 9200 },
        }), 1 / 60);
      }
    }
  }

  // Resetting geometry resets visualModel back to classic
  assert.equal(renderer.setAircraftGeometry(null).visualModel, 'classic');
  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  assert.ok(canvas._stats.drawCalls > 100);

  renderer.dispose();
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T16: SN05 deterministic sceneTimeS replay, resetTemporalState invariance, and review-only cameras', () => {
  const canvas = makeMockWebGL2Canvas(1280, 720);
  const hud = makeHudCanvasSpy(1280, 720);
  const renderer = new VTailRenderer(canvas, hud);
  renderer.setMap('modern');

  // Review-only cameras MUST fall back safely to CHASE during live flight
  renderer.setCameraMode(CAMERA_MODES.ORBIT);
  renderer.render(makeSampleSimState(), 1 / 60, { reviewMode: false });
  assert.equal(renderer.getCameraInfo().mode, CAMERA_MODES.CHASE);

  // In review mode, ORBIT & FREE stay active and sceneTimeS drives deterministic state
  renderer.setCameraMode(CAMERA_MODES.ORBIT);
  renderer.setReviewCamera({ yawDeg: 45, pitchDeg: 25, distanceM: 6 });
  const stateA = makeSampleSimState({ pose: { north: 10, east: 2, up: 12, yawDeg: 15, pitchDeg: 3, rollDeg: -5 } });
  const stateB = makeSampleSimState({ pose: { north: 80, east: -30, up: 40, yawDeg: 120, pitchDeg: -8, rollDeg: 18 } });

  renderer.render(stateA, 0.5, { reviewMode: true, sceneTimeS: 4.2, resetTemporal: true });
  const mA1 = renderer.getMetrics();
  const camA1 = { ...renderer.getCameraInfo(), eye: [...renderer._camState.eye] };

  renderer.render(stateB, 0.9, { reviewMode: true, sceneTimeS: 9.8 });
  renderer.render(stateA, 0.016, { reviewMode: true, sceneTimeS: 4.2 });
  const mA2 = renderer.getMetrics();
  const camA2 = { ...renderer.getCameraInfo(), eye: [...renderer._camState.eye] };

  assert.equal(mA1.sceneTimeS, 4.2);
  assert.equal(mA2.sceneTimeS, 4.2);
  assert.equal(camA1.mode, CAMERA_MODES.ORBIT);
  assert.deepEqual(camA1.eye, camA2.eye);

  renderer.dispose();
});

test('T17: SN06 renderScale decouples WebGL buffer from full-DPR crisp HUD canvas', () => {
  const prevWin = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    const canvas = makeMockWebGL2Canvas(1000, 600);
    const hud = makeHudCanvasSpy(1000, 600);
    const renderer = new VTailRenderer(canvas, hud);
    renderer.setRenderScale(0.75);
    const m = renderer.getMetrics();
    assert.equal(m.hudWidth, 2000);
    assert.equal(m.hudHeight, 1200);
    assert.equal(m.glWidth, 1500);
    assert.equal(m.glHeight, 900);
    assert.equal(canvas.width, 1500);
    assert.equal(hud.width, 2000);
    renderer.dispose();
  } finally {
    globalThis.window = prevWin;
  }
});

test('T18: WebGL context loss/recovery re-inits cleanly and classic ignores visual weather/clay flags', () => {
  const listeners = new Map();
  const canvas = makeMockWebGL2Canvas(800, 500);
  canvas.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  };
  canvas.removeEventListener = (type, fn) => {
    listeners.get(type)?.delete(fn);
  };
  const hud = makeHudCanvasSpy(800, 500);
  const renderer = new VTailRenderer(canvas, hud);

  let restoredNotified = false;
  renderer.onContextRestored = () => { restoredNotified = true; };

  assert.equal(listeners.get('webglcontextlost')?.size, 1);
  assert.equal(listeners.get('webglcontextrestored')?.size, 1);

  let prevented = false;
  for (const fn of listeners.get('webglcontextlost')) fn({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(renderer.glAvailable, false);
  assert.equal(renderer.getMetrics().contextLost, true);

  for (const fn of listeners.get('webglcontextrestored')) fn({});
  assert.equal(restoredNotified, true);
  assert.equal(renderer.glAvailable, true);
  assert.equal(renderer.getMetrics().contextLost, false);

  // Classic map ignores visual weather & clay mode (identical draw calls)
  renderer.setMap('classic');
  renderer.setVisualEnvironment({ weather: 'clear', wetness: 0 });
  renderer.setDiagnosticMode('final');
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  const classicClear = canvas._stats.drawCalls;

  renderer.setVisualEnvironment({ weather: 'rain', wetness: 1.0 });
  renderer.setDiagnosticMode('clay');
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.equal(canvas._stats.drawCalls, classicClear);

  renderer.dispose();
  assert.equal(listeners.get('webglcontextlost')?.size, 0);
  assert.equal(listeners.get('webglcontextrestored')?.size, 0);
});
