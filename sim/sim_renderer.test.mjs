import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AIRFIELD_MAPS,
  MapRegistry,
  resolveMapId,
  RTE_TIME_OF_DAY_PRESETS,
  RTE_SCALE_PROFILE,
  RTE_PRESET_INDEX,
  computeCameraDepthProfile,
  extractFrustumPlanes,
  aabbIntersectsFrustum,
  transformedBoxVisible,
  buildRteTerrainIndices,
  sampleRteTerrainHeight,
  checkRtePointCollision,
  RTE_VERTEX_SHADER_SRC,
  RTE_FRAGMENT_SHADER_SRC,
  RTE_SIGN_VERTEX_SHADER_SRC,
  RTE_SIGN_FRAGMENT_SHADER_SRC,
  buildRteMtaSignGeometry,
  buildRteCodeSignGeometry,
  buildRteMtaFriendsGeometry,
  buildRteM5MeetingGeometry,
  ALBEDO_TEXTURE_TARGETS,
  CAMERA_MODES,
  WATER_POND_SPEC,
  DEFAULT_PLANAR_REFLECTION_CONFIG,
  computePondNormRadius,
  computePondDepthM,
  computePlanarReflectionCamera,
  linearizeDepthJs,
  computeWaterAbsorption,
  DEFAULT_CAUSTICS_CONFIG,
  computeCausticsPattern,
  computeRefractedCausticProjection,
  computeUnderwaterCausticFactor,
  DEFAULT_VOLUMETRIC_FOG_CONFIG,
  VOLUMETRIC_FOG_MAP_ZONES,
  VOLUMETRIC_FOG_GLSL_CHUNK,
  VOLUMETRIC_FOG_APPLY_FRAGMENT_SHADER_SRC,
  snapVolumetricFogSteps,
  interleavedGradientNoiseJs,
  computeVolumetricFogPhase,
  computeReflectionRayStartT,
  computeWakeClearFactor,
  computeVolumetricFogDensity,
  DEFAULT_BLOOM_CONFIG,
  FLARE_HDR_COLORS,
  evalBloomBrightPassJs,
  toneMapHdrColorPreservingJs,
  linearToSrgbJs,
  computeAircraftStrobeIntensity,
  computeFlarePointLight,
  BLOOM_BRIGHT_FRAGMENT_SHADER_SRC,
  BLOOM_DOWN_FRAGMENT_SHADER_SRC,
  BLOOM_UP_FRAGMENT_SHADER_SRC,
  HDR_COMPOSITE_FRAGMENT_SHADER_SRC,
  FXAA_FRAGMENT_SHADER_SRC,
  FLARE_VERTEX_SHADER_SRC,
  FLARE_FRAGMENT_SHADER_SRC,
  SCENE_BLIT_VERTEX_SHADER_SRC,
  SCENE_BLIT_FRAGMENT_SHADER_SRC,
  WATER_VERTEX_SHADER_SRC,
  WATER_SHADER_SRC,
  CSM_CASCADE_COUNT,
  DEFAULT_SHADOW_CONFIG,
  DEFAULT_SSS_CONFIG,
  GRAPHICS_QUALITIES,
  PBR_MATERIAL_PROFILES,
  balanceAlbedoPixels,
  generateTileableAlbedoPixels,
  generateNormalRoughnessFromAlbedo,
  computeMeshTangents,
  smoothnessAlphaToRoughness,
  computeWingThinness,
  computeCsmSplits,
  computeCsmCascadeMatrices,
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
    getContext: (type, opts) => {
      if (type !== 'webgl2') return null;
      stats.contextOpts = opts || null;
      return gl;
    },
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
  const closeUp = (state, previous, dt) =>
    computeCameraPose(CAMERA_MODES.CHASE, state, previous, dt, null, 1.4, 20, null, null, true);
  const prior = closeUp(startState, null, 1 / 60);
  const at30 = closeUp(movedState, prior, 1 / 30);
  const at144 = closeUp(movedState, prior, 1 / 144);
  assert.deepEqual(at30.eye, at144.eye);
  assert.deepEqual(at30.target, at144.target);
  assert.equal(at30.fovDeg, 48);
  assert.equal(at30.distanceM, prior.distanceM);
  assert.equal(chaseGround.fovDeg, 60);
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
  const vertexShaders = [
    VERTEX_SHADER_SRC,
    GROUND_VERTEX_SHADER_SRC,
    SKY_VERTEX_SHADER_SRC,
    SHADOW_VERTEX_SHADER_SRC,
    SCENE_BLIT_VERTEX_SHADER_SRC,
    WATER_VERTEX_SHADER_SRC,
    FLARE_VERTEX_SHADER_SRC,
    RTE_VERTEX_SHADER_SRC,
  ];
  const fragmentShaders = [
    FRAGMENT_SHADER_SRC,
    GROUND_SHADER_SRC,
    SKY_SHADER_SRC,
    SHADOW_SHADER_SRC,
    SCENE_BLIT_FRAGMENT_SHADER_SRC,
    WATER_SHADER_SRC,
    BLOOM_BRIGHT_FRAGMENT_SHADER_SRC,
    BLOOM_DOWN_FRAGMENT_SHADER_SRC,
    BLOOM_UP_FRAGMENT_SHADER_SRC,
    HDR_COMPOSITE_FRAGMENT_SHADER_SRC,
    FXAA_FRAGMENT_SHADER_SRC,
    FLARE_FRAGMENT_SHADER_SRC,
    RTE_FRAGMENT_SHADER_SRC,
  ];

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
  gl.UNSIGNED_INT = 0x1405;
  gl.NEAREST = 0x2600;
  gl.TEXTURE_2D_ARRAY = 0x8C1A;
  gl.DYNAMIC_DRAW = 0x88E8;
  gl.createFramebuffer = () => ({ id: ++fbosCreated });
  gl.bindFramebuffer = () => {};
  gl.texImage3D = () => {};
  gl.framebufferTextureLayer = () => {};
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

test('T19: 01 Texture albedo balancing, tileable generation, TEXTURE_ENABLED toggle & clean GL disposal', () => {
  // 1) Color balancing matches every target hex within +-2 and desaturates rock/roof/asphalt/carbon first
  const hexToRgb = (h) => {
    const n = parseInt(h.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const meanRgb = (buf) => {
    let r = 0, g = 0, b = 0;
    const n = buf.length / 4;
    for (let i = 0; i < n; i++) { r += buf[i * 4]; g += buf[i * 4 + 1]; b += buf[i * 4 + 2]; }
    return [r / n, g / n, b / n];
  };

  for (const [key, cfg] of Object.entries(ALBEDO_TEXTURE_TARGETS)) {
    // Deliberately blue-tinted input verifies desaturateFirst prevents blue drift on rock/roof/asphalt
    const buf = new Uint8Array([
      110, 125, 195, 128,
      125, 138, 210, 64,
      115, 130, 200, 0,
      130, 142, 215, 255,
    ]);
    balanceAlbedoPixels(buf, cfg.hex, { desaturateFirst: cfg.desaturateFirst });
    const [tr, tg, tb] = hexToRgb(cfg.hex);
    const [mr, mg, mb] = meanRgb(buf);
    assert.ok(Math.abs(mr - tr) <= 2, `${key} meanR ${mr} vs ${tr}`);
    assert.ok(Math.abs(mg - tg) <= 2, `${key} meanG ${mg} vs ${tg}`);
    assert.ok(Math.abs(mb - tb) <= 2, `${key} meanB ${mb} vs ${tb}`);
    // Alpha must always be opaque (255) — never treated as transparency in Step 01
    for (let i = 3; i < buf.length; i += 4) assert.equal(buf[i], 255);
  }

  // 2) All 9 procedural tileable textures generate finite opaque RGBA buffers matched to their target
  const texKinds = ['soil', 'dryGrass', 'gravel', 'drainStone', 'rock', 'concrete', 'roof', 'woodDoor', 'uavComposite'];
  for (const kind of texKinds) {
    const px = generateTileableAlbedoPixels(kind, 32);
    assert.equal(px.length, 32 * 32 * 4);
    const [tr, tg, tb] = hexToRgb(ALBEDO_TEXTURE_TARGETS[kind].hex);
    const [mr, mg, mb] = meanRgb(px);
    assert.ok(Math.abs(mr - tr) <= 3, `${kind} tile meanR ${mr} vs ${tr}`);
    assert.ok(Math.abs(mg - tg) <= 3, `${kind} tile meanG ${mg} vs ${tg}`);
    assert.ok(Math.abs(mb - tb) <= 3, `${kind} tile meanB ${mb} vs ${tb}`);
    assert.equal(px[3], 255);
  }

  // 3) TEXTURE_ENABLED runtime toggle, debug camera, classic invariance & full texture disposal
  const canvas = makeMockWebGL2Canvas(960, 540);
  const hud = makeHudCanvasSpy(960, 540);
  const renderer = new VTailRenderer(canvas, hud);
  assert.equal(renderer.getTextureEnabled(), true);
  assert.equal(renderer.getMetrics().textureEnabled, true);

  renderer.setMap('modern');
  renderer.setTextureEnabled(false);
  assert.equal(renderer.getTextureEnabled(), false);
  assert.equal(renderer.getMetrics().textureEnabled, false);
  renderer.render(makeSampleSimState(), 1 / 60);

  renderer.setTextureEnabled(true);
  renderer.setDebugCamera({ eye: [0, 3, 6], target: [0, 0.5, 0], fovDeg: 52 });
  renderer.render(makeSampleSimState(), 1 / 60);
  renderer.setDebugCamera(null);

  // Classic map ignores TEXTURE_ENABLED cleanly
  renderer.setMap('classic');
  renderer.setTextureEnabled(false);
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  const cOff = canvas._stats.drawCalls;
  renderer.setTextureEnabled(true);
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.equal(canvas._stats.drawCalls, cOff);

  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T20: 02 Shadow 4-cascade CSM splits, texel snapping, SHADOWS_ENABLED toggle & clean GL disposal', () => {
  assert.equal(CSM_CASCADE_COUNT, 4);
  assert.equal(DEFAULT_SHADOW_CONFIG.resolution, 4096);
  assert.equal(DEFAULT_SHADOW_CONFIG.maxDistance, 180);

  // 1) Monotonic split distances with cascade 0 in [10..18] and cascade 3 == maxDist
  const splits = computeCsmSplits(0.15, 180, 0.72, 4);
  assert.equal(splits.length, 4);
  assert.ok(splits[0] >= 10 && splits[0] <= 18, `Expected cascade 0 in [10..18], got ${splits[0]}`);
  for (let i = 1; i < 4; i++) assert.ok(splits[i] > splits[i - 1], `Split ${i} must exceed ${i - 1}`);
  assert.equal(splits[3], 180);

  // 2) Texel-snapped cascade matrices: finite values, increasing texelWorld, stable on tiny shift
  const baseArgs = {
    camEye: [0, 8, 12],
    camTarget: [0, 2, -10],
    camUp: [0, 1, 0],
    fovRad: (58 * Math.PI) / 180,
    aspect: 16 / 9,
    near: 0.15,
    sunDir: AIRFIELD_MAPS.modern.sunDir,
    splits,
    shadowSize: 4096,
  };
  const csmA = computeCsmCascadeMatrices(baseArgs);
  assert.equal(csmA.lightViewProjFlat.length, 64);
  assert.equal(csmA.texelWorld.length, 4);
  for (let i = 0; i < 64; i++) assert.ok(Number.isFinite(csmA.lightViewProjFlat[i]));
  for (let i = 0; i < 4; i++) assert.ok(csmA.texelWorld[i] > 0 && Number.isFinite(csmA.texelWorld[i]));
  for (let i = 1; i < 4; i++) assert.ok(csmA.texelWorld[i] > csmA.texelWorld[i - 1]);

  // Small sub-texel camera translation (< texelWorld/4) should keep cascade 3 radius/matrix identical
  const eps = csmA.texelWorld[3] * 0.1;
  const csmB = computeCsmCascadeMatrices({
    ...baseArgs,
    camEye: [eps, 8, 12],
    camTarget: [eps, 2, -10],
  });
  assert.equal(csmB.texelWorld[3], csmA.texelWorld[3]);
  const cached = csmA.lightViewProjFlat.slice();
  const texels = csmA.texelWorld.slice();
  const updated = { ...baseArgs, fovRad: 0.6, camEye: [10, 4, 16] };
  const reference = computeCsmCascadeMatrices(updated);
  computeCsmCascadeMatrices({
    ...updated, cascades: [0, 2], outLightViewProjFlat: cached, outTexelWorld: texels,
  });
  for (let c = 0; c < 4; c++) {
    const expected = c % 2 === 0 ? reference : csmA;
    assert.equal(texels[c], expected.texelWorld[c]);
    assert.deepEqual(cached.slice(c * 16, c * 16 + 16), expected.lightViewProjFlat.slice(c * 16, c * 16 + 16));
  }

  // 3) CSM-capable mock WebGL2 canvas verifying TEXTURE_2D_ARRAY, 4 layers attached, toggle & classic invariance
  const canvas = makeMockWebGL2Canvas(1280, 720);
  const gl = canvas.getContext('webgl2');
  let fbosCreated = 0;
  let fbosDeleted = 0;
  let tex3dCalls = 0;
  let lastTex3dArgs = null;
  const layersAttached = [];
  let polygonOffsetCalls = 0;
  let enabledPolygonOffset = 0;
  gl.FRAMEBUFFER = 0x8D40;
  gl.FRAMEBUFFER_COMPLETE = 0x8CD5;
  gl.DEPTH_ATTACHMENT = 0x8D00;
  gl.DEPTH_COMPONENT24 = 0x81A6;
  gl.DEPTH_COMPONENT = 0x1902;
  gl.UNSIGNED_INT = 0x1405;
  gl.NEAREST = 0x2600;
  gl.LINEAR = 0x2601;
  gl.TEXTURE_2D_ARRAY = 0x8C1A;
  gl.POLYGON_OFFSET_FILL = 0x8037;
  gl.MAX_TEXTURE_SIZE = 0x0D33;
  gl.DYNAMIC_DRAW = 0x88E8;
  gl.getParameter = (p) => (p === gl.MAX_TEXTURE_SIZE ? 4096 : null);
  gl.createFramebuffer = () => ({ id: ++fbosCreated });
  gl.bindFramebuffer = () => {};
  gl.texImage3D = (...args) => { tex3dCalls++; lastTex3dArgs = args; };
  gl.framebufferTextureLayer = (_target, _att, _tex, _level, layer) => { layersAttached.push(layer); };
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  gl.deleteFramebuffer = () => { fbosDeleted++; };
  gl.colorMask = () => {};
  gl.polygonOffset = () => { polygonOffsetCalls++; };
  const origEnable = gl.enable.bind(gl);
  gl.enable = (cap) => { if (cap === gl.POLYGON_OFFSET_FILL) enabledPolygonOffset++; return origEnable(cap); };
  gl.bufferSubData = () => {};

  const hud = makeHudCanvasSpy(1280, 720);
  const renderer = new VTailRenderer(canvas, hud);
  assert.equal(renderer._hasShadowFbo, true);
  assert.equal(renderer.getShadowsEnabled(), true);
  assert.equal(renderer.getMetrics().shadowsEnabled, true);
  assert.equal(renderer.getMetrics().shadowResolution, 4096);
  assert.equal(renderer.getMetrics().shadowMaxDistance, 180);
  assert.equal(renderer.getMetrics().hasCsm, true);
  assert.ok(tex3dCalls >= 1);
  assert.equal(lastTex3dArgs[3], 4096);
  assert.equal(lastTex3dArgs[4], 4096);
  assert.equal(lastTex3dArgs[5], 4);

  // Modern/advanced renders all 4 cascade layers with polygonOffset enabled
  renderer.setMap('modern');
  renderer.setGraphicsQuality('advanced');
  layersAttached.length = 0;
  polygonOffsetCalls = 0;
  enabledPolygonOffset = 0;
  renderer.render(makeSampleSimState({ pose: { north: 5, east: 0, up: 1.5, webglPos: [0, 1.5, -5] } }), 1 / 60);
  assert.deepEqual(layersAttached, [0, 1, 2, 3]);
  assert.ok(polygonOffsetCalls >= 1 && enabledPolygonOffset >= 1);

  // SHADOWS_ENABLED=false skips shadow pass cleanly
  renderer.setShadowsEnabled(false);
  assert.equal(renderer.getShadowsEnabled(), false);
  assert.equal(renderer.getMetrics().shadowsEnabled, false);
  layersAttached.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.deepEqual(layersAttached, []);

  // Re-enabling restores all 4 cascade layers
  renderer.setShadowsEnabled(true);
  layersAttached.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.deepEqual(layersAttached, [0, 1, 2, 3]);

  // Shadow config updates resize safely & clamp extremes
  const cfg = renderer.setShadowConfig({ resolution: 2048, maxDistance: 220, pcfRadius: 1.6 });
  assert.equal(cfg.resolution, 2048);
  assert.equal(cfg.maxDistance, 220);
  assert.equal(renderer.getMetrics().shadowResolution, 2048);
  assert.equal(renderer.getMetrics().shadowMaxDistance, 220);

  // Classic map ignores SHADOWS_ENABLED cleanly (0 shadow layers, identical draw calls)
  renderer.setMap('classic');
  renderer.setShadowsEnabled(false);
  layersAttached.length = 0;
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  const classicOffCalls = canvas._stats.drawCalls;
  assert.deepEqual(layersAttached, []);

  renderer.setShadowsEnabled(true);
  layersAttached.length = 0;
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.equal(canvas._stats.drawCalls, classicOffCalls);
  assert.deepEqual(layersAttached, []);

  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(fbosDeleted, fbosCreated);
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T21: 03 Normal Map & PBR material bands, mesh tangents, Sobel linear RGBA8 maps & toggle lifecycle', () => {
  // 1) Material roughness & metallic bands strictly match spec
  for (const k of ['soil', 'dryGrass', 'gravel', 'asphalt']) {
    const p = PBR_MATERIAL_PROFILES[k];
    assert.ok(p.roughnessMin >= 0.80 && p.roughnessMax <= 0.98, `${k} matte band`);
    assert.equal(p.metallic, 0.0);
  }
  for (const k of ['rock', 'concrete', 'roof']) {
    const p = PBR_MATERIAL_PROFILES[k];
    assert.ok(p.roughnessMin >= 0.65 && p.roughnessMax <= 0.90, `${k} medium-matte band`);
  }
  assert.ok(PBR_MATERIAL_PROFILES.uavComposite.roughnessMin >= 0.30 && PBR_MATERIAL_PROFILES.uavComposite.roughnessMax <= 0.50);
  assert.ok(PBR_MATERIAL_PROFILES.uavComposite.metallic >= 0.0 && PBR_MATERIAL_PROFILES.uavComposite.metallic <= 0.10);
  assert.ok(PBR_MATERIAL_PROFILES.uavMetal.roughnessMin >= 0.25 && PBR_MATERIAL_PROFILES.uavMetal.roughnessMax <= 0.45);
  assert.ok(PBR_MATERIAL_PROFILES.uavMetal.metallic >= 0.80 && PBR_MATERIAL_PROFILES.uavMetal.metallic <= 1.0);
  assert.ok(PBR_MATERIAL_PROFILES.glass.roughnessMin >= 0.05 && PBR_MATERIAL_PROFILES.glass.roughnessMax <= 0.15);

  // 2) Smoothness alpha -> linear roughness conversion
  assert.equal(smoothnessAlphaToRoughness(255), 0);
  assert.equal(smoothnessAlphaToRoughness(0), 1);
  assert.ok(Math.abs(smoothnessAlphaToRoughness(128) - (1 - 128 / 255)) < 1e-6);

  // 3) Mesh tangents: standard UV quad + degenerate constant UV fallback + existing tangent preservation
  const quad = {
    vCount: 4,
    pos: [0, 0, 0,  1, 0, 0,  1, 0, 1,  0, 0, 1],
    norm: [0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0],
    uv: [0, 0,  1, 0,  1, 1,  0, 1],
    idx: [0, 2, 1,  0, 3, 2],
  };
  const tQuad = computeMeshTangents(quad);
  assert.equal(tQuad.length, 16);
  for (let i = 0; i < 4; i++) {
    const tx = tQuad[i * 4], ty = tQuad[i * 4 + 1], tz = tQuad[i * 4 + 2], tw = tQuad[i * 4 + 3];
    assert.ok(Math.abs(Math.hypot(tx, ty, tz) - 1) < 1e-5);
    assert.ok(Math.abs(ty) < 1e-5, 'Tangent must be orthogonal to +Y normal');
    assert.ok(Math.abs(tx - 1) < 1e-5, 'Tangent must align with +U (+X)');
    assert.ok(tw === 1 || tw === -1);
  }
  const degen = {
    vCount: 3,
    pos: [0, 0, 0,  1, 0, 0,  0, 1, 0],
    norm: [0, 0, 1,  0, 0, 1,  0, 0, 1],
    uv: [0, 0,  0, 0,  0, 0],
    idx: [0, 1, 2],
  };
  const tDegen = computeMeshTangents(degen);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(Math.hypot(tDegen[i * 4], tDegen[i * 4 + 1], tDegen[i * 4 + 2]) - 1) < 1e-5);
    assert.ok(Math.abs(tDegen[i * 4 + 2]) < 1e-5, 'Fallback tangent orthogonal to +Z normal');
  }
  const prebuilt = new Float32Array(12).fill(0.5);
  assert.equal(computeMeshTangents({ ...degen, tangents: prebuilt }), prebuilt);

  // 4) Procedural Sobel normal+roughness maps stay strictly linear, unit-length, relieved & in-band
  const kinds = ['soil', 'dryGrass', 'gravel', 'drainStone', 'rock', 'concrete', 'roof', 'woodDoor', 'uavComposite'];
  for (const kind of kinds) {
    const alb = generateTileableAlbedoPixels(kind, 32);
    const nr = generateNormalRoughnessFromAlbedo(alb, 32, kind);
    assert.equal(nr.length, 32 * 32 * 4);
    const prof = PBR_MATERIAL_PROFILES[kind];
    let tiltSum = 0;
    for (let i = 0; i < 32 * 32; i++) {
      const o = i * 4;
      const nx = (nr[o] / 255) * 2 - 1;
      const ny = (nr[o + 1] / 255) * 2 - 1;
      const nz = (nr[o + 2] / 255) * 2 - 1;
      const r = nr[o + 3] / 255;
      assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 0.04, `${kind} unit normal`);
      assert.ok(nz > 0.05, `${kind} positive Z hemisphere normal`);
      assert.ok(r >= prof.roughnessMin - 0.01 && r <= prof.roughnessMax + 0.01, `${kind} roughness ${r} in [${prof.roughnessMin},${prof.roughnessMax}]`);
      tiltSum += Math.hypot(nx, ny);
    }
    assert.ok(tiltSum / (32 * 32) > 0.02, `${kind} must exhibit non-flat Sobel relief`);
  }

  // 5) Renderer linear RGBA8 upload, PBR_NORMAL_ENABLED toggle, classic invariance & full GL disposal
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const gl = canvas.getContext('webgl2');
  const RGBA8 = 0x8058;
  gl.RGBA8 = RGBA8;
  const internalFormats = [];
  const origTexImage2D = gl.texImage2D.bind(gl);
  gl.texImage2D = (...args) => {
    if (args.length >= 3) internalFormats.push(args[2]);
    return origTexImage2D(...args);
  };
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  assert.ok(internalFormats.filter(f => f === RGBA8).length >= 9, 'Expected 9 linear RGBA8 normal+roughness textures');
  assert.equal(renderer.getPbrNormalEnabled(), true);
  assert.equal(renderer.getMetrics().pbrNormalEnabled, true);

  renderer.setMap('modern');
  renderer.setPbrNormalEnabled(false);
  assert.equal(renderer.getPbrNormalEnabled(), false);
  assert.equal(renderer.getMetrics().pbrNormalEnabled, false);
  renderer.render(makeSampleSimState(), 1 / 60);

  renderer.setPbrNormalEnabled(true);
  renderer.render(makeSampleSimState(), 1 / 60);

  // Classic map ignores PBR_NORMAL_ENABLED cleanly
  renderer.setMap('classic');
  renderer.setPbrNormalEnabled(false);
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  const classicOff = canvas._stats.drawCalls;
  renderer.setPbrNormalEnabled(true);
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.equal(canvas._stats.drawCalls, classicOff);

  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T22: 04 Subsurface Scattering rib/spar thinness mask, self-shadow offset config, SSS_ENABLED toggle & clean GL disposal', () => {
  assert.ok(DEFAULT_SSS_CONFIG.intensity > 0 && DEFAULT_SSS_CONFIG.intensity <= 1.5);
  assert.ok(DEFAULT_SSS_CONFIG.offsetM >= 0.08 && DEFAULT_SSS_CONFIG.offsetM <= 0.16);

  // 1) Wing thinness mask: leading-edge D-box, main spar (cNorm=0.34 -> z=-0.025) & root are 0.0; ribs ~0.30-0.35; bay center ~1.0
  assert.equal(computeWingThinness(0.30, -0.105, false), 0.0, 'Leading edge must be opaque');
  assert.ok(computeWingThinness(0.30, -0.025, false) < 0.02, 'Main carbon spar must be opaque');
  assert.equal(computeWingThinness(0.03, 0.04, false), 0.0, 'Fuselage root must be opaque');
  const bayCenter = computeWingThinness(0.3325, 0.04, false); // 3.5 * 0.095 -> mid-bay
  const ribLine = computeWingThinness(0.285, 0.04, false);    // 3.0 * 0.095 -> on rib
  assert.ok(bayCenter >= 0.90 && bayCenter <= 1.0, `Expected bay center thinness ~1.0, got ${bayCenter}`);
  assert.ok(ribLine >= 0.25 && ribLine <= 0.40, `Expected rib thinness 0.25..0.40, got ${ribLine}`);

  // 2) V-tail thinness mask
  assert.equal(computeWingThinness(0.13, -0.062, true), 0.0, 'V-tail leading edge must be opaque');
  const tailBay = computeWingThinness(0.1625, -0.015, true); // 2.5 * 0.065 -> mid-bay
  const tailRib = computeWingThinness(0.13, -0.015, true);   // 2.0 * 0.065 -> on rib
  assert.ok(tailBay >= 0.90 && tailBay <= 1.0, `Expected tail bay ~1.0, got ${tailBay}`);
  assert.ok(tailRib >= 0.25 && tailRib <= 0.40, `Expected tail rib 0.25..0.40, got ${tailRib}`);

  // 3) Shader contains exact SSS backlit/two-sided logic & self-shadow offset
  assert.ok(FRAGMENT_SHADER_SRC.includes('uSssEnabled'));
  assert.ok(FRAGMENT_SHADER_SRC.includes('uSssOffsetM'));
  assert.ok(FRAGMENT_SHADER_SRC.includes('gl_FrontFacing'));
  assert.ok(FRAGMENT_SHADER_SRC.includes('pow(karsi, 6.0)'));

  // 4) Runtime toggle, config clamping, classic invariance & full GL disposal
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  assert.equal(renderer.getSssEnabled(), true);
  assert.equal(renderer.getMetrics().sssEnabled, true);
  assert.equal(renderer.setSssConfig({ intensity: 99, offsetM: 0.001 }).intensity, 2.5);
  assert.equal(renderer.getSssConfig().offsetM, 0.04);
  renderer.setSssConfig({ intensity: DEFAULT_SSS_CONFIG.intensity, offsetM: DEFAULT_SSS_CONFIG.offsetM });

  renderer.setMap('modern');
  renderer.setSssEnabled(false);
  assert.equal(renderer.getSssEnabled(), false);
  assert.equal(renderer.getMetrics().sssEnabled, false);
  renderer.render(makeSampleSimState(), 1 / 60);

  renderer.setSssEnabled(true);
  renderer.render(makeSampleSimState(), 1 / 60);

  renderer.setMap('classic');
  renderer.setSssEnabled(false);
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  const classicOff = canvas._stats.drawCalls;
  renderer.setSssEnabled(true);
  canvas._stats.drawCalls = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.equal(canvas._stats.drawCalls, classicOff);

  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});


test('T23: 05 Planar Reflection pond clearance, mirrored camera, Beer-Lambert absorption, RGBA16F FBO lifecycle & toggle', () => {
  // 1) Pond stays well clear of runway (|x|<=9, |z|<=120) and AIRFIELD_BUILDINGS (x=69.5..105.5, z=-46..-34)
  assert.ok(WATER_POND_SPEC.centerX - WATER_POND_SPEC.radiusX * 1.15 > 9.0, 'Pond west bank must clear runway');
  assert.ok(WATER_POND_SPEC.centerX + WATER_POND_SPEC.radiusX * 1.15 < 69.5, 'Pond east bank must clear buildings');
  assert.ok(WATER_POND_SPEC.centerZ - WATER_POND_SPEC.radiusZ * 1.15 > -34.0, 'Pond north bank must clear buildings');
  assert.equal(computePondDepthM(WATER_POND_SPEC.centerX, WATER_POND_SPEC.centerZ), WATER_POND_SPEC.maxDepthM);
  assert.equal(computePondDepthM(0, 0), 0.0);
  assert.ok(computePondNormRadius(WATER_POND_SPEC.centerX, WATER_POND_SPEC.centerZ) < 0.01);

  // 2) Mirrored reflection camera flips Y around waterHeight and inverts pitch
  const refl = computePlanarReflectionCamera([35, 3.0, 28], [43, 1.0, 12], [0, 1, 0], 0.0);
  assert.deepEqual(refl.eye, [35, -3.0, 28]);
  assert.deepEqual(refl.target, [43, -1.0, 12]);
  assert.deepEqual(refl.up, [0, 1, 0]);
  const mainView = mat4LookAt([35, 3.0, 28], [43, 1.0, 12], [0, 1, 0]);
  const reflView = mat4LookAt(refl.eye, refl.target, refl.up);
  assert.ok(Math.abs(mat4Det3(reflView) - 1) < 1e-4, 'Reflection view matrix must preserve det=+1');
  const proj = mat4Perspective((54 * Math.PI) / 180, 16 / 9, 0.15, 2500);
  const mainP = transformPointMat4(mat4Multiply(proj, mainView), [43, 0, 16]);
  const reflP = transformPointMat4(mat4Multiply(proj, reflView), [43, 0, 16]);
  assert.ok(Math.abs(mainP[0] - reflP[0]) < 1e-4, 'Water-plane point X NDC must match');
  assert.ok(Math.abs(mainP[1] + reflP[1]) < 1e-4, 'Water-plane point Y NDC must mirror across horizon');

  // 3) Depth linearization & Beer-Lambert absorption (red absorbed fastest)
  assert.ok(Math.abs(linearizeDepthJs(0.0, 0.15, 2500) - 0.15) < 1e-4);
  assert.ok(Math.abs(linearizeDepthJs(1.0, 0.15, 2500) - 2500) < 1.0);
  const [tr, tg, tb] = computeWaterAbsorption(2.0);
  assert.ok(tr < tg && tg < tb, `Expected red < green < blue transmission, got ${[tr, tg, tb]}`);

  // 4) Shader contract checks
  assert.ok(WATER_SHADER_SRC.includes('0.018') && WATER_SHADER_SRC.includes('0.038'));
  assert.ok(WATER_SHADER_SRC.includes('0.62') && WATER_SHADER_SRC.includes('0.21') && WATER_SHADER_SRC.includes('0.20'));
  assert.ok(WATER_SHADER_SRC.includes('0.14 + 0.86'));
  assert.ok(VERTEX_SHADER_SRC.includes('uClipPlane') && GROUND_VERTEX_SHADER_SRC.includes('uClipPlane'));
  assert.ok(SCENE_BLIT_FRAGMENT_SHADER_SRC.includes('gl_FragDepth'));

  // 5) Full RGBA16F WebGL2 FBO mock lifecycle, resize rebuild, toggle & clean disposal
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const gl = canvas.getContext('webgl2');
  let fbosCreated = 0;
  let fbosDeleted = 0;
  const clipPlanesSeen = [];
  gl.FRAMEBUFFER = 0x8D40;
  gl.FRAMEBUFFER_COMPLETE = 0x8CD5;
  gl.COLOR_ATTACHMENT0 = 0x8CE0;
  gl.DEPTH_ATTACHMENT = 0x8D00;
  gl.DEPTH_COMPONENT24 = 0x81A6;
  gl.DEPTH_COMPONENT = 0x1902;
  gl.UNSIGNED_INT = 0x1405;
  gl.RGBA16F = 0x881A;
  gl.RGBA8 = 0x8058;
  gl.HALF_FLOAT = 0x140B;
  gl.NEAREST = 0x2600;
  gl.LINEAR = 0x2601;
  gl.ALWAYS = 0x0207;
  gl.LEQUAL = 0x0203;
  gl.getExtension = (ext) => (ext === 'EXT_color_buffer_float' ? {} : null);
  gl.createFramebuffer = () => ({ id: ++fbosCreated });
  gl.bindFramebuffer = () => {};
  gl.framebufferTexture2D = () => {};
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  gl.deleteFramebuffer = () => { fbosDeleted++; };
  const origUniform4fv = gl.uniform4fv.bind(gl);
  gl.uniform4fv = (loc, val) => {
    if (loc?.name === 'uClipPlane' && val) clipPlanesSeen.push(Array.from(val));
    return origUniform4fv(loc, val);
  };

  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  assert.equal(renderer._hasWaterFbos, true);
  assert.equal(renderer.getMetrics().reflectionFormat, 'RGBA16F');
  assert.equal(renderer.getPlanarReflectionEnabled(), true);
  assert.equal(renderer.getPondEnabled(), true);

  // Modern map with camera above water runs reflection pass (uClipPlane.y === 1)
  renderer.setMap('modern');
  renderer.setDebugCamera({ eye: [34.5, 2.0, 29.0], target: [43.5, 0.35, 10.5], fovDeg: 54 });
  clipPlanesSeen.length = 0;
  renderer.render(makeSampleSimState({ pose: { north: -12, east: 43, up: 1.65, webglPos: [43, 1.65, 12] } }), 1 / 60);
  assert.ok(clipPlanesSeen.some(p => p[1] === 1), 'Reflection pass must set upward clip plane');

  // Turning PLANAR_REFLECTION_ENABLED OFF skips reflection pass
  renderer.setPlanarReflectionEnabled(false);
  clipPlanesSeen.length = 0;
  renderer.render(makeSampleSimState({ pose: { north: -12, east: 43, up: 1.65, webglPos: [43, 1.65, 12] } }), 1 / 60);
  assert.equal(clipPlanesSeen.some(p => p[1] === 1), false, 'OFF mode must not run reflection clip pass');

  // Changing resolutionScale rebuilds FBOs cleanly
  renderer.setPlanarReflectionEnabled(true);
  const cfg = renderer.setPlanarReflectionConfig({ resolutionScale: 0.5 });
  assert.equal(cfg.resolutionScale, 0.5);
  assert.deepEqual(renderer.getMetrics().reflectionResolution, [512, 320]);

  // Classic map ignores planar reflection
  renderer.setMap('classic');
  clipPlanesSeen.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.equal(clipPlanesSeen.some(p => p[1] === 1), false);

  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(fbosDeleted, fbosCreated, 'All water FBOs must be deleted on dispose');
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T24: 06 Water Caustics Voronoi web, Snell /1.33 projection, upward/depth/energy rules, auto-disable & toggle', () => {
  assert.equal(DEFAULT_CAUSTICS_CONFIG.ior, 1.33);
  assert.equal(DEFAULT_CAUSTICS_CONFIG.depthAtten, 0.35);
  assert.equal(DEFAULT_CAUSTICS_CONFIG.directDimFactor, 0.75);

  // 1) Animated dual-layer Voronoi edge web: bright thin filaments, dark troughs, evolves over time
  let maxVal = -Infinity;
  let minVal = Infinity;
  let diffSum = 0;
  let count = 0;
  for (let gz = 0; gz < 20; gz++) {
    for (let gx = 0; gx < 20; gx++) {
      const wx = 38.0 + gx * 0.23;
      const wz = 12.0 + gz * 0.23;
      const p1 = computeCausticsPattern(wx, wz, 1.2);
      const p2 = computeCausticsPattern(wx, wz, 3.5);
      if (p1 > maxVal) maxVal = p1;
      if (p1 < minVal) minVal = p1;
      diffSum += Math.abs(p2 - p1);
      count++;
    }
  }
  assert.ok(maxVal > 0.45, `Expected bright caustic filament peak > 0.45, got ${maxVal}`);
  assert.ok(minVal < 0.05, `Expected dark caustic trough < 0.05, got ${minVal}`);
  assert.ok(diffSum / count > 0.02, 'Caustic web must animate over time');

  // 2) Refracted sun projection (horizontal component / 1.33)
  const sunDir = [0.46, 0.58, -0.67];
  const p0 = computeRefractedCausticProjection([43, 0.0, 16], sunDir, 0.0);
  const p2 = computeRefractedCausticProjection([43, -2.0, 16], sunDir, 0.0);
  assert.equal(p0.depth, 0.0);
  assert.equal(p0.projX, 43.0);
  assert.equal(p0.projZ, 16.0);
  assert.ok(p2.projX > 43.0 && p2.projZ < 16.0, 'Refracted projection must shift along sunDir.xz / 1.33');
  const lenS = Math.hypot(...sunDir);
  const expectedRx = (sunDir[0] / lenS) / 1.33;
  const expectedRz = (sunDir[2] / lenS) / 1.33;
  const expectedRy = Math.sqrt(Math.max(1 - expectedRx * expectedRx - expectedRz * expectedRz, 0.16));
  assert.ok(Math.abs((p2.projX - 43.0) - expectedRx * (2.0 / expectedRy)) < 1e-6);
  assert.ok(Math.abs((p2.projZ - 16.0) - expectedRz * (2.0 / expectedRy)) < 1e-6);

  // 3) Upward mask, depth attenuation exp(-d*0.35), shadow extinguishing & 25% energy conservation
  const above = computeUnderwaterCausticFactor([43, 0.2, 16], [0, 1, 0], sunDir, 1.5, 0.0, 1.0);
  assert.equal(above.factor, 0);
  assert.equal(above.directScale, 1.0);

  const downFace = computeUnderwaterCausticFactor([43, -0.8, 16], [0, -1, 0], sunDir, 1.5, 0.0, 1.0);
  assert.equal(downFace.factor, 0);

  const shadowed = computeUnderwaterCausticFactor([43, -0.8, 16], [0, 1, 0], sunDir, 1.5, 0.0, 0.0);
  assert.equal(shadowed.factor, 0);

  const d05 = computeUnderwaterCausticFactor([43, -0.5, 16], [0, 1, 0], sunDir, 1.5, 0.0, 1.0);
  const d20 = computeUnderwaterCausticFactor([43, -2.0, 16], [0, 1, 0], sunDir, 1.5, 0.0, 1.0);
  assert.ok(Math.abs(d05.directScale - 0.75) < 1e-6, 'Underwater direct sun must dim by 25%');
  assert.ok(Math.abs(d20.depthFade / d05.depthFade - Math.exp(-1.5 * 0.35)) < 1e-6);

  // 4) GLSL shader source contract verification
  for (const [label, src] of [['FRAGMENT', FRAGMENT_SHADER_SRC], ['GROUND', GROUND_SHADER_SRC]]) {
    assert.ok(src.includes('uCausticsEnabled'), `${label} shader must declare uCausticsEnabled`);
    assert.ok(src.includes('(d2 - d1) * 1.35'), `${label} shader must use Voronoi d2-d1 * 1.35 edge formula`);
    assert.ok(src.includes('7.0'), `${label} shader must use pow(..., 7.0) sharpness`);
    assert.ok(src.includes('/ 1.33'), `${label} shader must refract horizontal sun direction by 1.33`);
    assert.ok(src.includes('* 0.35'), `${label} shader must attenuate with exp(-depth * 0.35)`);
    assert.ok(src.includes('0.75'), `${label} shader must dim direct underwater sun by 25%`);
    assert.ok(src.includes('2.2'), `${label} shader must include a * b * 2.2 cross-term`);
  }

  // 5) Runtime toggle, pond-disabled auto-disable, classic/simple auto-disable & clean GL disposal
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const gl = canvas.getContext('webgl2');
  const causticUniforms = [];
  const origUniform1f = gl.uniform1f.bind(gl);
  gl.uniform1f = (loc, val) => {
    if (loc?.name === 'uCausticsEnabled') causticUniforms.push(val);
    return origUniform1f(loc, val);
  };
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);

  assert.equal(renderer.getCausticsEnabled(), true);
  assert.equal(renderer.setCausticsConfig({ intensity: 99 }).intensity, 4.0);
  assert.equal(renderer.setCausticsConfig({ intensity: DEFAULT_CAUSTICS_CONFIG.intensity }).intensity, DEFAULT_CAUSTICS_CONFIG.intensity);

  // Modern with pond ON -> caustics active
  renderer.setMap('modern');
  renderer.setPondEnabled(true);
  assert.equal(renderer.getMetrics().causticsActive, true);
  causticUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(causticUniforms.length > 0 && causticUniforms.every(v => v === 1.0));

  // Modern with pond OFF -> automatically disabled
  renderer.setPondEnabled(false);
  assert.equal(renderer.getMetrics().causticsActive, false);
  causticUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(causticUniforms.length > 0 && causticUniforms.every(v => v === 0.0));

  // Explicit toggle OFF while pond ON -> disabled
  renderer.setPondEnabled(true);
  renderer.setCausticsEnabled(false);
  assert.equal(renderer.getMetrics().causticsActive, false);
  causticUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(causticUniforms.length > 0 && causticUniforms.every(v => v === 0.0));

  // Simple graphics -> automatically disabled
  renderer.setCausticsEnabled(true);
  renderer.setGraphicsQuality('simple');
  assert.equal(renderer.getMetrics().causticsActive, false);
  causticUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(causticUniforms.length > 0 && causticUniforms.every(v => v === 0.0));

  // Classic map -> automatically disabled
  renderer.setGraphicsQuality('advanced');
  renderer.setMap('classic');
  assert.equal(renderer.getMetrics().causticsActive, false);
  causticUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(causticUniforms.length > 0 && causticUniforms.every(v => v === 0.0));

  // Marmara map -> active
  renderer.setMap('marmara_kulliye');
  assert.equal(renderer.getMetrics().causticsActive, true);
  causticUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(causticUniforms.length > 0 && causticUniforms.every(v => v === 1.0));

  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T25: 07 Volumetric Fog shared GLSL chunk, height/zone/phase/IGN/wake/reflection math, step/halfRes config & toggle', () => {
  // 1) Shared GLSL include chunk is interpolated into ALL FOUR shaders
  assert.ok(VOLUMETRIC_FOG_GLSL_CHUNK.includes('InterleavedGradientNoise'));
  assert.ok(VOLUMETRIC_FOG_GLSL_CHUNK.includes('0.32 + 1.5'));
  assert.ok(VOLUMETRIC_FOG_GLSL_CHUNK.includes('7.0'));
  assert.ok(VOLUMETRIC_FOG_GLSL_CHUNK.includes('vec3(0.15, 0.17, 0.23)'));
  assert.ok(VOLUMETRIC_FOG_GLSL_CHUNK.includes('uFogMaxDist'));
  assert.ok(VOLUMETRIC_FOG_GLSL_CHUNK.includes('uFogBaseY'));
  assert.ok(VOLUMETRIC_FOG_GLSL_CHUNK.includes('uVolFogIsReflection'));
  assert.ok(VOLUMETRIC_FOG_GLSL_CHUNK.includes('uFogWakePts'));
  for (const [name, src] of [
    ['FRAGMENT', FRAGMENT_SHADER_SRC],
    ['GROUND', GROUND_SHADER_SRC],
    ['WATER', WATER_SHADER_SRC],
    ['SKY', SKY_SHADER_SRC],
  ]) {
    assert.ok(src.includes('evalVolumetricFog('), `${name} shader must call evalVolumetricFog`);
    assert.ok(src.includes('InterleavedGradientNoise('), `${name} shader must include shared IGN chunk`);
  }

  // 2) Phase function (forward scatter, sun color only)
  const pBack = computeVolumetricFogPhase([0, 0, 1], [0, 0, -1]);
  const pMid = computeVolumetricFogPhase([1, 0, 0], [0, 0, -1]);
  const pFwd = computeVolumetricFogPhase([0, 0, -1], [0, 0, -1]);
  assert.ok(Math.abs(pBack - 0.32) < 1e-6);
  assert.ok(Math.abs(pMid - 0.32) < 1e-6);
  assert.ok(Math.abs(pFwd - 1.82) < 1e-6);

  // 3) InterleavedGradientNoise dithering
  const ignSamples = new Set();
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const v = interleavedGradientNoiseJs(x, y);
      assert.ok(v >= 0 && v < 1);
      ignSamples.add(v.toFixed(4));
    }
  }
  assert.ok(ignSamples.size >= 12, 'IGN must vary across pixels to suppress banding');

  // 4) Reflection ray start at water-plane intersection
  assert.equal(computeReflectionRayStartT([35, -3.0, 28], [0, 0.5, -0.866], 0.0), 6.0);
  assert.equal(computeReflectionRayStartT([35, 3.0, 28], [0, -0.5, -0.866], 0.0), 0.0);
  assert.equal(computeReflectionRayStartT([35, -3.0, 28], [0, -0.2, -0.9], 0.0), Infinity);

  // 5) Height decay, regional density ratio (~10x zone vs runway head), wake clearing
  const dLow = computeVolumetricFogDensity([48, 0.0, -14], DEFAULT_VOLUMETRIC_FOG_CONFIG, [], 2.0, 'modern');
  const dHigh = computeVolumetricFogDensity([48, 35.0, -14], DEFAULT_VOLUMETRIC_FOG_CONFIG, [], 2.0, 'modern');
  const dRunwayHead = computeVolumetricFogDensity([0, 0.0, 110], DEFAULT_VOLUMETRIC_FOG_CONFIG, [], 2.0, 'modern');
  assert.ok(dLow > 0.008, `Expected dense fog in valley/pond zone, got ${dLow}`);
  assert.ok(dHigh < dLow * 0.01, 'High-altitude fog must fade out for clear flight visibility');
  assert.ok(dRunwayHead < dLow * 0.25, `Runway head must stay near 0.1x outside scale (${dRunwayHead} vs ${dLow})`);

  const wakePts = [[43, 1.5, 12], [43, 1.5, 13.5], [43, 1.5, 15.0], [43, 1.5, 16.5], [43, 1.5, 18.0], [43, 1.5, 19.5]];
  assert.ok(computeWakeClearFactor([43, 1.5, 12.2], wakePts) < 0.35, 'Wake center must clear fog');
  assert.equal(computeWakeClearFactor([60, 1.5, 12.2], wakePts), 1.0, 'Far from wake must be unchanged');

  // 6) Discrete step snapping (16 / 24 / 30)
  assert.equal(snapVolumetricFogSteps(18), 16);
  assert.equal(snapVolumetricFogSteps(22), 24);
  assert.equal(snapVolumetricFogSteps(29), 30);

  // 7) Runtime renderer toggle, step config, halfRes (HUD stays full-DPR), classic/simple auto-disable & clean GL disposal
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const gl = canvas.getContext('webgl2');
  const fogUniforms = [];
  const origUniform1f = gl.uniform1f.bind(gl);
  gl.uniform1f = (loc, val) => {
    if (loc?.name === 'uVolFogEnabled') fogUniforms.push(val);
    return origUniform1f(loc, val);
  };
  gl.uniform1i = () => {};
  gl.uniform2f = () => {};
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);

  assert.equal(renderer.getVolumetricFogEnabled(), true);
  assert.equal(renderer.getVolumetricFogConfig().steps, 30);
  assert.equal(renderer.getVolumetricFogConfig().maxDist, 170.0);
  assert.equal(renderer.setVolumetricFogConfig({ steps: 18 }).steps, 16);
  assert.equal(renderer.setVolumetricFogConfig({ steps: 24 }).steps, 24);
  assert.equal(renderer.setVolumetricFogConfig({ steps: 30 }).steps, 30);

  // halfRes halves WebGL buffer while HUD stays full resolution
  renderer.setVolumetricFogConfig({ halfRes: true });
  assert.equal(renderer.getMetrics().glWidth, 512);
  assert.equal(renderer.getMetrics().glHeight, 320);
  assert.equal(renderer.getMetrics().hudWidth, 1024);
  assert.equal(renderer.getMetrics().hudHeight, 640);
  renderer.setVolumetricFogConfig({ halfRes: false });
  assert.equal(renderer.getMetrics().glWidth, 1024);
  assert.equal(renderer.getMetrics().glHeight, 640);

  // Modern ON -> uploaded 1.0
  renderer.setMap('modern');
  assert.equal(renderer.getMetrics().volumetricFogActive, true);
  fogUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(fogUniforms.length > 0 && fogUniforms.every(v => v === 1.0));

  // Modern OFF -> uploaded 0.0
  renderer.setVolumetricFogEnabled(false);
  assert.equal(renderer.getMetrics().volumetricFogActive, false);
  fogUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(fogUniforms.length > 0 && fogUniforms.every(v => v === 0.0));

  // Classic & simple auto-disable
  renderer.setVolumetricFogEnabled(true);
  renderer.setMap('classic');
  assert.equal(renderer.getMetrics().volumetricFogActive, false);
  fogUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(fogUniforms.length > 0 && fogUniforms.every(v => v === 0.0));

  renderer.setMap('modern');
  renderer.setGraphicsQuality('simple');
  assert.equal(renderer.getMetrics().volumetricFogActive, false);
  fogUniforms.length = 0;
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(fogUniforms.length > 0 && fogUniforms.every(v => v === 0.0));

  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T26: 08 Emissive Bloom RGBA16F HDR pipeline, soft-knee bright-pass, color-preserving ACES, flare HDR colors & toggles', () => {
  assert.equal(DEFAULT_BLOOM_CONFIG.threshold, 1.1);
  assert.equal(DEFAULT_BLOOM_CONFIG.intensity, 1.4);
  assert.equal(DEFAULT_BLOOM_CONFIG.spread, 0.7);
  assert.equal(FLARE_HDR_COLORS.particleCount, 76);

  // 1) Soft-knee bright-pass: sky/asphalt/stone (<= 0.99) strictly zero; HDR (>1.1) preserved with hue
  assert.deepEqual(evalBloomBrightPassJs([0.85, 0.88, 0.95]), [0, 0, 0]);
  assert.deepEqual(evalBloomBrightPassJs([0.99, 0.99, 0.99]), [0, 0, 0]);
  const knee = evalBloomBrightPassJs([1.1, 0.2, 0.1]);
  assert.ok(knee[0] > 0 && knee[0] < 0.1, `Expected gentle soft-knee onset, got ${knee[0]}`);
  const hot = evalBloomBrightPassJs([5.2, 0.28, 0.16]);
  assert.ok(hot[0] > 3.8 && hot[0] > hot[1] * 10);

  // 2) Color-preserving ACES Filmic: flame core stays golden-yellow; red/green stay vivid (not flat white)
  const coreSrgb = linearToSrgbJs(toneMapHdrColorPreservingJs(FLARE_HDR_COLORS.core));
  assert.ok(coreSrgb[0] > coreSrgb[1] && coreSrgb[1] > coreSrgb[2] && coreSrgb[2] < 0.72, `Flame core must stay golden-yellow, got ${coreSrgb}`);
  const redSrgb = linearToSrgbJs(toneMapHdrColorPreservingJs([5.2, 0.28, 0.16]));
  assert.ok(redSrgb[0] > 0.90 && redSrgb[1] < 0.50, `Red nav light must stay vivid red, got ${redSrgb}`);
  const greenSrgb = linearToSrgbJs(toneMapHdrColorPreservingJs([0.22, 4.8, 0.55]));
  assert.ok(greenSrgb[1] > 0.90 && greenSrgb[0] < 0.45, `Green nav light must stay vivid green, got ${greenSrgb}`);

  // 3) Double-flash strobe & flickering orange flare point light
  assert.equal(computeAircraftStrobeIntensity(4.20), 1.0);
  assert.equal(computeAircraftStrobeIntensity(4.60), 0.0);
  assert.equal(computeFlarePointLight([0, 1, 0], [0, 1, 0], 1.0, false).active, false);
  const pl = computeFlarePointLight([0, 1, 0], [0, 1, 0], 1.0, true);
  assert.ok(pl.active && pl.color[0] > pl.color[1] && pl.color[1] > pl.color[2]);

  // 4) Flare shader contract: exact HDR colors + gl_FragDepth heat-front sorting
  assert.ok(FLARE_FRAGMENT_SHADER_SRC.includes('gl_FragDepth'));
  assert.ok(FLARE_FRAGMENT_SHADER_SRC.includes('vec3(0.85, 0.075, 0.012)'));
  assert.ok(FLARE_FRAGMENT_SHADER_SRC.includes('vec3(3.6, 0.95, 0.09)'));
  assert.ok(FLARE_FRAGMENT_SHADER_SRC.includes('vec3(7.0, 3.1, 0.45)'));
  assert.ok(HDR_COMPOSITE_FRAGMENT_SHADER_SRC.includes('pow(mapped, vec3(1.0 / 2.2))'));

  // 5) Full RGBA16F mock WebGL2 HDR + 5-mip bloom lifecycle, defaults, toggles & 100% disposal
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const gl = canvas.getContext('webgl2');
  let fbosCreated = 0;
  let fbosDeleted = 0;
  gl.FRAMEBUFFER = 0x8D40;
  gl.FRAMEBUFFER_COMPLETE = 0x8CD5;
  gl.COLOR_ATTACHMENT0 = 0x8CE0;
  gl.DEPTH_ATTACHMENT = 0x8D00;
  gl.DEPTH_COMPONENT24 = 0x81A6;
  gl.DEPTH_COMPONENT = 0x1902;
  gl.UNSIGNED_INT = 0x1405;
  gl.RGBA16F = 0x881A;
  gl.RGBA8 = 0x8058;
  gl.HALF_FLOAT = 0x140B;
  gl.NEAREST = 0x2600;
  gl.LINEAR = 0x2601;
  gl.ALWAYS = 0x0207;
  gl.LEQUAL = 0x0203;
  gl.uniform1i = () => {};
  gl.uniform2f = () => {};
  gl.getExtension = (ext) => (ext === 'EXT_color_buffer_float' ? {} : null);
  gl.createFramebuffer = () => ({ id: ++fbosCreated });
  gl.bindFramebuffer = () => {};
  gl.framebufferTexture2D = () => {};
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  gl.deleteFramebuffer = () => { fbosDeleted++; };

  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  const m = renderer.getMetrics();
  assert.equal(m.hasHdrFbos, true);
  assert.equal(m.hdrFormat, 'RGBA16F');
  assert.equal(m.bloomMipFormat, 'RGBA16F');
  assert.equal(m.bloomMipCount, 5);
  assert.equal(renderer.getBloomEnabled(), true);
  assert.equal(renderer.getFlareTestEnabled(), false, 'Flare test must default OFF for realistic electric UAV');

  renderer.setMap('modern');
  renderer.setBloomEnabled(true);
  renderer.setFlareTestEnabled(true);
  renderer.render(makeSampleSimState({ pose: { north: 12, east: -7.5, up: 0.4, webglPos: [-7.5, 0.4, -12] } }), 1 / 60);

  renderer.setBloomEnabled(false);
  assert.equal(renderer.getMetrics().bloomActive, false);
  renderer.render(makeSampleSimState(), 1 / 60);

  renderer.setFlareTestEnabled(false);
  renderer.setBloomEnabled(true);
  renderer.setMap('classic');
  assert.equal(renderer.getMetrics().bloomActive, false);
  renderer.render(makeSampleSimState(), 1 / 60);

  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(fbosDeleted, fbosCreated, 'All HDR/Bloom/Water FBOs must be deleted on dispose');
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T27: 09-11 RTE Külliyesi MapRegistry, bilinear terrain, spatial-hash courtyard collision, modular facade GLSL & toggles', () => {
  assert.equal(resolveMapId('DEFAULT'), 'modern');
  assert.equal(resolveMapId('RTE_KULLIYESI'), 'rte_kulliyesi');
  assert.equal(resolveMapId('rte_kulliyesi'), 'rte_kulliyesi');
  assert.equal(resolveMapId('unknown_map'), null);
  assert.equal(MapRegistry.DEFAULT, 'modern');
  assert.equal(MapRegistry.RTE_KULLIYESI, 'rte_kulliyesi');
  assert.equal(AIRFIELD_MAPS.rte_kulliyesi.mapStyle, 4);
  assert.ok(RTE_TIME_OF_DAY_PRESETS.noon && RTE_TIME_OF_DAY_PRESETS.golden && RTE_TIME_OF_DAY_PRESETS.dusk);

  // Zero forbidden GL4/DXSL tokens in RTE shaders
  for (const s of [RTE_VERTEX_SHADER_SRC, RTE_FRAGMENT_SHADER_SRC]) {
    assert.ok(s.startsWith('#version 300 es'));
    assert.ok(!/layout\s*\(\s*binding|image2D|glMultiDraw|saturate\s*\(|lerp\s*\(/.test(s));
  }

  // Exact bilinear height sampling
  const meta = {
    gridWidth: 2,
    gridHeight: 2,
    boundsLocalM: { xMin: 0, xMax: 10, zMin: 0, zMax: 10 },
  };
  const hm = new Float32Array([0, 10, 20, 30]);
  assert.ok(Math.abs(sampleRteTerrainHeight(meta, hm, 5, 5) - 15) < 1e-6);
  assert.ok(Math.abs(sampleRteTerrainHeight(meta, hm, 2.5, 7.5) - 17.5) < 1e-6);

  // Spatial-hash courtyard hole miss vs wing hit vs above-roof miss
  const colliders = {
    cellSizeM: 32,
    buildings: [{
      id: 'b1',
      minX: -20, maxX: 20, minZ: -20, maxZ: 20, skirtY: -2, roofY: 18,
      outer: [[-20, -20], [20, -20], [20, 20], [-20, 20]],
      inners: [[[-8, -8], [-8, 8], [8, 8], [8, -8]]],
    }],
    grid: { '-1,-1': [0], '0,-1': [0], '-1,0': [0], '0,0': [0] },
  };
  assert.equal(checkRtePointCollision(colliders, 0, 5, 0), null, 'Courtyard hole must not collide');
  assert.ok(checkRtePointCollision(colliders, 15, 5, 0) !== null, 'Solid wing must collide');
  assert.equal(checkRtePointCollision(colliders, 15, 22, 0), null, 'Above roof must not collide');

  const canvas = makeMockWebGL2Canvas(1024, 640);
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  assert.equal(renderer.setMap('RTE_KULLIYESI'), true);
  assert.equal(renderer.getMap(), 'rte_kulliyesi');
  assert.equal(renderer.getCampusPropsEnabled(), true);
  assert.equal(renderer.getCampusLabelsEnabled(), false);
  renderer.setCampusPropsEnabled(false);
  renderer.setCampusLabelsEnabled(true);
  assert.equal(renderer.setRteTimeOfDay('dusk'), true);
  assert.equal(renderer.getRteTimeOfDay(), 'dusk');
  assert.equal(renderer.setRteTimeOfDay('midnight_invalid'), false);
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.equal(canvas._stats.nonFiniteUniforms.length, 0);
  renderer.dispose();
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T28: 12 RTE scale profile (near/far, CSM 520m lambda 0.80, fog 900m, planar skip, AABB frustum cull & perf overlay)', () => {
  const defDepth = computeCameraDepthProfile('modern', 0.15, 2500);
  assert.equal(defDepth.near, 0.15);
  assert.equal(defDepth.far, 2500);
  const rteDepth = computeCameraDepthProfile('RTE_KULLIYESI', 0.15, 2500);
  assert.ok(rteDepth.near >= 0.25 && rteDepth.near <= 0.5);
  assert.ok(rteDepth.far >= 5000 && rteDepth.far <= 8000);
  assert.ok(RTE_SCALE_PROFILE.shadowMaxDistance >= 400 && RTE_SCALE_PROFILE.shadowMaxDistance <= 600);
  assert.ok(Math.abs(RTE_SCALE_PROFILE.shadowSplitLambda - 0.80) < 1e-6);
  assert.ok(RTE_SCALE_PROFILE.fogMaxDist >= 600 && RTE_SCALE_PROFILE.fogMaxDist <= 1200);

  // Unit identity frustum (NDC [-1..1]^3)
  const idVp = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  const planes = extractFrustumPlanes(idVp);
  assert.equal(aabbIntersectsFrustum([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5], planes), true);
  assert.equal(aabbIntersectsFrustum([2.0, 2.0, 0.0], [3.0, 3.0, 0.5], planes), false);

  const canvas = makeMockWebGL2Canvas(1024, 640);
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  renderer.setMap('RTE_KULLIYESI');
  renderer.setPerfOverlayEnabled(true);
  assert.equal(renderer.getPerfOverlayEnabled(), true);
  const mRte = renderer.getMetrics();
  assert.equal(mRte.planarReflectionActive, false);
  assert.equal(mRte.nearPlane, RTE_SCALE_PROFILE.near);
  assert.equal(mRte.farPlane, RTE_SCALE_PROFILE.far);
  assert.equal(mRte.activeShadowMaxDistance, RTE_SCALE_PROFILE.shadowMaxDistance);
  assert.equal(mRte.activeFogMaxDist, RTE_SCALE_PROFILE.fogMaxDist);
  renderer.render(makeSampleSimState(), 1 / 60);
  assert.ok(hud._calls.some(c => c[0] === 'fillText' && String(c[1]).startsWith('PERF ·')));

  // Presets A..E all return true
  for (const p of ['A', 'B', 'C', 'D', 'E']) {
    assert.equal(renderer.setRteCameraPreset(p), true, `Preset ${p}`);
  }
  // DEFAULT map remains completely unchanged
  renderer.setMap('DEFAULT');
  const mDef = renderer.getMetrics();
  assert.equal(mDef.nearPlane, 0.15);
  assert.equal(mDef.farPlane, 2500);
  assert.equal(mDef.activeShadowMaxDistance, 180);
  renderer.dispose();
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T29: Step 13 P0 fixes — single-pass effects, toggleable FXAA & removal of _resolveRteDrawState hack', async () => {
  assert.equal(typeof VTailRenderer.prototype._resolveRteDrawState, 'undefined', 'Temporary _resolveRteDrawState shift hack must be removed');
  assert.ok(FXAA_FRAGMENT_SHADER_SRC.startsWith('#version 300 es'));
  assert.ok(!/layout\s*\(\s*binding|image2D|glMultiDraw|saturate\s*\(|lerp\s*\(/.test(FXAA_FRAGMENT_SHADER_SRC));

  const canvas = makeMockWebGL2Canvas(1024, 640);
  const gl = canvas.getContext('webgl2');
  let fbosCreated = 0;
  let fbosDeleted = 0;
  gl.FRAMEBUFFER = 0x8D40;
  gl.FRAMEBUFFER_COMPLETE = 0x8CD5;
  gl.COLOR_ATTACHMENT0 = 0x8CE0;
  gl.DEPTH_ATTACHMENT = 0x8D00;
  gl.DEPTH_COMPONENT24 = 0x81A6;
  gl.DEPTH_COMPONENT = 0x1902;
  gl.UNSIGNED_INT = 0x1405;
  gl.RGBA16F = 0x881A;
  gl.RGBA8 = 0x8058;
  gl.HALF_FLOAT = 0x140B;
  gl.NEAREST = 0x2600;
  gl.LINEAR = 0x2601;
  gl.ALWAYS = 0x0207;
  gl.LEQUAL = 0x0203;
  gl.uniform1i = () => {};
  gl.uniform2f = () => {};
  gl.getExtension = (ext) => (ext === 'EXT_color_buffer_float' ? {} : null);
  gl.createFramebuffer = () => ({ id: ++fbosCreated });
  gl.bindFramebuffer = () => {};
  gl.framebufferTexture2D = () => {};
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  gl.deleteFramebuffer = () => { fbosDeleted++; };

  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);

  let effectCalls = 0;
  let scenarioCalls = 0;
  let crashCalls = 0;
  const origEffects = renderer._stepAndRenderEffects.bind(renderer);
  const origScenario = renderer._renderScenarioObjects.bind(renderer);
  const origCrash = renderer._drawCrashEffect.bind(renderer);
  renderer._stepAndRenderEffects = (...args) => { effectCalls++; return origEffects(...args); };
  renderer._renderScenarioObjects = (...args) => { scenarioCalls++; return origScenario(...args); };
  renderer._drawCrashEffect = (...args) => { crashCalls++; return origCrash(...args); };

  const crashedState = makeSampleSimState({
    status: { crashed: true, impact: { kind: 'ground', north: 0, east: 0, up: 0 } },
  });
  renderer.setMap('modern');
  renderer.setFxaaEnabled(true);
  assert.equal(renderer.getFxaaEnabled(), true);
  assert.equal(renderer.getMetrics().fxaaActive, true);
  renderer.render(crashedState, 1 / 60);
  assert.equal(effectCalls, 1, '_stepAndRenderEffects must run exactly once per frame');
  assert.equal(scenarioCalls, 1, '_renderScenarioObjects must run exactly once per frame');
  assert.equal(crashCalls, 1, '_drawCrashEffect must run exactly once per frame');

  renderer.setFxaaEnabled(false);
  assert.equal(renderer.getFxaaEnabled(), false);
  assert.equal(renderer.getMetrics().fxaaActive, false);
  effectCalls = 0; scenarioCalls = 0; crashCalls = 0;
  renderer.render(crashedState, 1 / 60);
  assert.equal(effectCalls, 1);
  assert.equal(scenarioCalls, 1);
  assert.equal(crashCalls, 1);

  // Verify resize() recreates _tonemappedFbo / _tonemappedTex at the new dimensions cleanly
  const tmFboBefore = renderer._tonemappedFbo;
  const rgba8Sizes = [];
  const origTexImage2D = gl.texImage2D?.bind(gl);
  gl.texImage2D = (...args) => {
    if (args[2] === gl.RGBA8) rgba8Sizes.push([args[3], args[4]]);
    return origTexImage2D ? origTexImage2D(...args) : undefined;
  };
  canvas.width = 1280;
  canvas.height = 720;
  canvas.clientWidth = 1280;
  canvas.clientHeight = 720;
  canvas.getBoundingClientRect = () => ({ width: 1280, height: 720 });
  renderer.resize();
  assert.notEqual(renderer._tonemappedFbo, tmFboBefore, 'resize() must recreate _tonemappedFbo');
  assert.ok(rgba8Sizes.some(([w, h]) => w === 1280 && h === 720), `Expected RGBA8 _tonemappedTex resized to 1280x720, got ${JSON.stringify(rgba8Sizes)}`);

  // Verify missing RTE data reverts cleanly to DEFAULT ('modern') with command warning
  const origFetch = globalThis.fetch;
  const origWarn = console.warn;
  let warnMsg = '';
  let errCallbackMsg = '';
  try {
    globalThis.fetch = async () => ({ ok: false, status: 404 });
    console.warn = (m) => { warnMsg = String(m); };
    renderer.setOnRteDataError((m) => { errCallbackMsg = String(m); });
    renderer.mapId = 'rte_kulliyesi';
    const ok = await renderer.loadRteCampusData('/maps/rte_kulliyesi');
    assert.equal(ok, false);
    assert.equal(renderer.getMap(), 'modern', 'Missing RTE data must revert to DEFAULT (modern)');
    assert.ok(errCallbackMsg.includes('fetch_rte_kulliyesi.py'), `Expected setup cmd in error callback: ${errCallbackMsg}`);
    assert.ok(warnMsg.includes('build_rte_details.py'), `Expected setup cmd in console.warn: ${warnMsg}`);
    // Subsequent setMap('RTE_KULLIYESI') resets 'error' -> retries loading and reverts to modern on 404 without throwing
    assert.equal(renderer.setMap('RTE_KULLIYESI'), true);
    await new Promise(r => setTimeout(r, 0));
    assert.equal(renderer.getMap(), 'modern');
    assert.equal(renderer.getMetrics().rteLoadState, 'error');
  } finally {
    globalThis.fetch = origFetch;
    console.warn = origWarn;
  }

  renderer.dispose();
  assert.equal(fbosDeleted, fbosCreated, 'All FBOs including FXAA tonemapped buffer must be deleted');
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});


test('T30: Visual glitch guards — periodic albedo wrap, sky far-plane clamp, NaN/INF sanitization & dry runway caustic exclusion', () => {
  // 1) All procedural albedo textures wrap seamlessly with zero X/Y boundary discontinuities
  const kinds = ['soil', 'dryGrass', 'gravel', 'drainStone', 'rock', 'concrete', 'roof', 'woodDoor', 'uavComposite'];
  const size = 64;
  for (const kind of kinds) {
    const px = generateTileableAlbedoPixels(kind, size);
    let xSeamSum = 0;
    let xIntSum = 0;
    let xIntMax = 0;
    let ySeamSum = 0;
    let yIntSum = 0;
    let yIntMax = 0;
    for (let y = 0; y < size; y++) {
      const i0 = (y * size + 0) * 4;
      const iLast = (y * size + (size - 1)) * 4;
      xSeamSum += (Math.abs(px[i0] - px[iLast]) + Math.abs(px[i0 + 1] - px[iLast + 1]) + Math.abs(px[i0 + 2] - px[iLast + 2])) / 3;
    }
    for (let x = 1; x < size; x++) {
      let colDiff = 0;
      for (let y = 0; y < size; y++) {
        const ia = (y * size + x) * 4;
        const ib = (y * size + (x - 1)) * 4;
        colDiff += (Math.abs(px[ia] - px[ib]) + Math.abs(px[ia + 1] - px[ib + 1]) + Math.abs(px[ia + 2] - px[ib + 2])) / 3;
      }
      colDiff /= size;
      xIntSum += colDiff;
      if (colDiff > xIntMax) xIntMax = colDiff;
    }
    for (let x = 0; x < size; x++) {
      const i0 = x * 4;
      const iLast = ((size - 1) * size + x) * 4;
      ySeamSum += (Math.abs(px[i0] - px[iLast]) + Math.abs(px[i0 + 1] - px[iLast + 1]) + Math.abs(px[i0 + 2] - px[iLast + 2])) / 3;
    }
    for (let y = 1; y < size; y++) {
      let rowDiff = 0;
      for (let x = 0; x < size; x++) {
        const ia = (y * size + x) * 4;
        const ib = ((y - 1) * size + x) * 4;
        rowDiff += (Math.abs(px[ia] - px[ib]) + Math.abs(px[ia + 1] - px[ib + 1]) + Math.abs(px[ia + 2] - px[ib + 2])) / 3;
      }
      rowDiff /= size;
      yIntSum += rowDiff;
      if (rowDiff > yIntMax) yIntMax = rowDiff;
    }
    const xSeam = xSeamSum / size;
    const xInt = Math.max(xIntSum / (size - 1), 1.0);
    const ySeam = ySeamSum / size;
    const yInt = Math.max(yIntSum / (size - 1), 1.0);
    const xLimit = Math.max(xInt * 2.5, xIntMax * 1.15);
    const yLimit = Math.max(yInt * 2.5, yIntMax * 1.15);
    assert.ok(xSeam <= xLimit, `${kind} X seam too sharp: ${xSeam.toFixed(2)} vs avg=${xInt.toFixed(2)} max=${xIntMax.toFixed(2)}`);
    assert.ok(ySeam <= yLimit, `${kind} Y seam too sharp: ${ySeam.toFixed(2)} vs avg=${yInt.toFixed(2)} max=${yIntMax.toFixed(2)}`);
  }

  // 2) Sky vertex shader clamps slightly inside far plane (no D3D11 clip.xyww clipping)
  assert.ok(SKY_VERTEX_SHADER_SRC.includes('0.999998'), 'SKY_VERTEX_SHADER_SRC must clamp z inside far plane');
  assert.equal(SKY_VERTEX_SHADER_SRC.includes('gl_Position = clip.xyww;'), false, 'Bare clip.xyww must be replaced');

  // 3) All HDR bloom/composite shaders guard against NaN and INF propagation
  for (const [name, src] of [
    ['BLOOM_BRIGHT', BLOOM_BRIGHT_FRAGMENT_SHADER_SRC],
    ['BLOOM_DOWN', BLOOM_DOWN_FRAGMENT_SHADER_SRC],
    ['BLOOM_UP', BLOOM_UP_FRAGMENT_SHADER_SRC],
    ['HDR_COMPOSITE', HDR_COMPOSITE_FRAGMENT_SHADER_SRC],
  ]) {
    assert.ok(src.includes('isnan(') && src.includes('isinf('), `${name} must sanitize NaN/INF`);
    assert.equal(/bvec[234]\s+\w+\s*=\s*isnan\([^)]+\)\s*\|\|/.test(src), false, `${name} must not apply scalar || directly to bvec3`);
  }

  // 4) RTE GGX guards half-vector normalization and clamps specular peak
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('length(LV)'), 'RTE_FRAGMENT_SHADER_SRC must guard normalize(L + V)');
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('vec3(16.0)'), 'RTE_FRAGMENT_SHADER_SRC must clamp GGX spec peak');

  // 5) Main fragment shader excludes dry runway from underwater caustics and underwater fog skip
  assert.ok(FRAGMENT_SHADER_SRC.includes('waterBoundsMaskMain'), 'FRAGMENT_SHADER_SRC must define waterBoundsMaskMain');
  assert.ok(FRAGMENT_SHADER_SRC.includes('causticsActive && uRunwayMaterial < 0.5 && vWorldPos.y < uWaterHeight && uwBoundsMain > 0.001'));
  assert.ok(FRAGMENT_SHADER_SRC.includes('uHasWater > 0.5 && uRunwayMaterial < 0.5 && vWorldPos.y < uWaterHeight - 0.005 && waterBoundsMaskMain(vWorldPos.xz) > 0.5'));

  // 6) Exact integer-lattice hashing (zero D3D11 FMA hash-wrap cuts) + distance-faded mountain triplanar normals
  for (const [name, src] of [
    ['SKY', SKY_SHADER_SRC],
    ['GROUND', GROUND_SHADER_SRC],
    ['FRAGMENT', FRAGMENT_SHADER_SRC],
    ['VOL_FOG', VOLUMETRIC_FOG_GLSL_CHUNK],
  ]) {
    assert.ok(src.includes('ivec2(floor(') && src.includes('uvec2('), `${name} must use exact integer-lattice hashing`);
  }
  assert.ok(FRAGMENT_SHADER_SRC.includes('rockNormFade'), 'FRAGMENT_SHADER_SRC must distance-fade mountain triplanar normals');
});

test('T31: Performance guards — CSM cascade round-robin caching & planar reflection frustum culling', () => {
  // 1) CSM cascade round-robin caching: full [0,1,2,3] on init/dirty/jump, [0,1]/[0,2]/[0,3] when steady
  const canvas = makeMockWebGL2Canvas(1280, 720);
  const gl = canvas.getContext('webgl2');
  let fbosCreated = 0;
  let fbosDeleted = 0;
  const layersAttached = [];
  const clipPlanesSeen = [];
  gl.FRAMEBUFFER = 0x8D40;
  gl.FRAMEBUFFER_COMPLETE = 0x8CD5;
  gl.COLOR_ATTACHMENT0 = 0x8CE0;
  gl.DEPTH_ATTACHMENT = 0x8D00;
  gl.DEPTH_COMPONENT24 = 0x81A6;
  gl.DEPTH_COMPONENT = 0x1902;
  gl.UNSIGNED_INT = 0x1405;
  gl.RGBA16F = 0x881A;
  gl.RGBA8 = 0x8058;
  gl.HALF_FLOAT = 0x140B;
  gl.NEAREST = 0x2600;
  gl.LINEAR = 0x2601;
  gl.ALWAYS = 0x0207;
  gl.LEQUAL = 0x0203;
  gl.TEXTURE_2D_ARRAY = 0x8C1A;
  gl.POLYGON_OFFSET_FILL = 0x8037;
  gl.MAX_TEXTURE_SIZE = 0x0D33;
  gl.DYNAMIC_DRAW = 0x88E8;
  gl.getExtension = (ext) => (ext === 'EXT_color_buffer_float' ? {} : null);
  gl.getParameter = (p) => (p === gl.MAX_TEXTURE_SIZE ? 4096 : null);
  gl.createFramebuffer = () => ({ id: ++fbosCreated });
  gl.bindFramebuffer = () => {};
  gl.texImage3D = () => {};
  gl.framebufferTexture2D = () => {};
  gl.framebufferTextureLayer = (_target, _att, _tex, _level, layer) => { layersAttached.push(layer); };
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  gl.deleteFramebuffer = () => { fbosDeleted++; };
  gl.colorMask = () => {};
  gl.polygonOffset = () => {};
  gl.bufferSubData = () => {};
  const origUniform4fv = gl.uniform4fv.bind(gl);
  gl.uniform4fv = (loc, val) => {
    if (loc?.name === 'uClipPlane' && val) clipPlanesSeen.push(Array.from(val));
    return origUniform4fv(loc, val);
  };

  const hud = makeHudCanvasSpy(1280, 720);
  const renderer = new VTailRenderer(canvas, hud);
  renderer.setMap('modern');
  renderer.setGraphicsQuality('advanced');

  // Frame 1: full refresh
  renderer.setDebugCamera({ eye: [0, 5, -50], target: [0, 5, -150], fovDeg: 54 });
  layersAttached.length = 0;
  clipPlanesSeen.length = 0;
  renderer.render(makeSampleSimState({ pose: { north: 60, east: 0, up: 5, webglPos: [0, 5, -60] } }), 1 / 60);
  assert.deepEqual(layersAttached, [0, 1, 2, 3], 'Initial frame must render all 4 CSM cascades');
  assert.equal(clipPlanesSeen.some(p => p[1] === 1), false, 'Pond behind camera must skip planar reflection pass');

  // Steady frames 2, 3, 4: tiny 0.05m movement rotates far cascade 1 -> 2 -> 3
  const expected = [[0, 1], [0, 2], [0, 3]];
  for (let i = 0; i < 3; i++) {
    const zOff = (i + 1) * 0.05;
    renderer._debugCamera = { eye: [0, 5, -50 + zOff], target: [0, 5, -150 + zOff], fovDeg: 54 };
    layersAttached.length = 0;
    renderer.render(makeSampleSimState({ pose: { north: 60, east: 0, up: 5, webglPos: [0, 5, -60] } }), 1 / 60);
    assert.deepEqual(layersAttached, expected[i], `Steady frame ${i + 2} should update cascades ${JSON.stringify(expected[i])}`);
  }

  // Camera jump (> 10 m) pointing directly at pond forces full CSM refresh AND enables planar reflection
  renderer._debugCamera = { eye: [34.5, 2.0, 29.0], target: [43.5, 0.35, 10.5], fovDeg: 54 };
  layersAttached.length = 0;
  clipPlanesSeen.length = 0;
  renderer.render(makeSampleSimState({ pose: { north: -12, east: 43, up: 1.65, webglPos: [43, 1.65, 12] } }), 1 / 60);
  assert.deepEqual(layersAttached, [0, 1, 2, 3], 'Large camera jump must force all 4 CSM cascades');
  assert.ok(clipPlanesSeen.some(p => p[1] === 1), 'Pond inside frustum must run planar reflection pass');

  renderer.dispose();
  assert.equal(fbosDeleted, fbosCreated);
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);
});

test('T32: RTE sloped-terrain camera/LOS, AGL telemetry, integer runway grain hash, dead GLSL removal & blob shadow groundY', () => {
  // 1) computeCameraPose CHASE/ORBIT/FREE follow negative valley (-30 m) and clamp above hillside (+60 m)
  const valleyOpts = { getTerrainHeight: () => -30 };
  const valleyLowState = makeSampleSimState({
    pose: { north: -180, east: 20, up: -29.8, webglPos: [20, -29.8, 180], pitchDeg: 18, rollDeg: 0, yawDeg: 0 },
  });
  const chaseValley = computeCameraPose(CAMERA_MODES.CHASE, valleyLowState, null, 1 / 60, null, 1.4, 20, null, valleyOpts);
  assert.ok(chaseValley.eye[1] < 0, `CHASE must descend into negative valley, got y=${chaseValley.eye[1]}`);
  assert.ok(chaseValley.eye[1] >= -30 + 0.45 - 1e-9, `CHASE must stay >= valley ground + 0.45, got ${chaseValley.eye[1]}`);

  const orbitValley = computeCameraPose(
    CAMERA_MODES.ORBIT,
    valleyLowState,
    null,
    1 / 60,
    null,
    1.4,
    20,
    { reviewMode: true, yawDeg: 30, pitchDeg: -5, distanceM: 8 },
    valleyOpts
  );
  assert.ok(orbitValley.eye[1] < 0, `ORBIT must descend into negative valley, got y=${orbitValley.eye[1]}`);
  assert.ok(Math.abs(orbitValley.eye[1] - (-30 + 0.35)) < 1e-6, `ORBIT must clamp to valley ground + 0.35, got ${orbitValley.eye[1]}`);

  const freeValley = computeCameraPose(
    CAMERA_MODES.FREE,
    valleyLowState,
    null,
    1 / 60,
    null,
    1.4,
    20,
    { reviewMode: true, offsetEast: 6, offsetUp: -2, offsetNorth: -6 },
    valleyOpts
  );
  assert.ok(freeValley.eye[1] < 0, `FREE must descend into negative valley, got y=${freeValley.eye[1]}`);
  assert.ok(Math.abs(freeValley.eye[1] - (-30 + 0.4)) < 1e-6, `FREE must clamp to valley ground + 0.4, got ${freeValley.eye[1]}`);

  // Spatially sloped hillside (+60 m base + 0.25 m/m east) verifies eye X/Z is queried
  const hillHeight = (x) => 60 + 0.25 * (x - 100);
  const hillOpts = { getTerrainHeight: (x) => hillHeight(x) };
  const hillState = makeSampleSimState({
    pose: { north: 0, east: 100, up: 60.2, webglPos: [100, 60.2, 0], pitchDeg: 15, rollDeg: 0, yawDeg: 270 },
  });
  const chaseHill = computeCameraPose(CAMERA_MODES.CHASE, hillState, null, 1 / 60, null, 1.4, 20, null, hillOpts);
  const expectedChaseFloor = hillHeight(chaseHill.eye[0]) + 0.45;
  assert.ok(chaseHill.eye[1] >= expectedChaseFloor - 1e-9, `CHASE must clamp above sloped hillside (${expectedChaseFloor}), got ${chaseHill.eye[1]}`);
  // Damped step also clamps at interpolated eye X/Z
  const prevBelowHill = {
    ...chaseHill,
    eye: [chaseHill.eye[0], 10, chaseHill.eye[2]],
    target: [...chaseHill.target],
    up: [...chaseHill.up],
    lastAircraftPos: [100, 60.2, 0],
  };
  const chaseHillDamped = computeCameraPose(CAMERA_MODES.CHASE, hillState, prevBelowHill, 1 / 60, null, 1.4, 20, null, hillOpts);
  assert.ok(chaseHillDamped.eye[1] >= hillHeight(chaseHillDamped.eye[0]) + 0.45 - 1e-9);

  const orbitHill = computeCameraPose(
    CAMERA_MODES.ORBIT,
    hillState,
    null,
    1 / 60,
    null,
    1.4,
    20,
    { reviewMode: true, yawDeg: 90, pitchDeg: -5, distanceM: 12 },
    hillOpts
  );
  assert.ok(Math.abs(orbitHill.eye[1] - (hillHeight(orbitHill.eye[0]) + 0.35)) < 1e-6);

  const freeHill = computeCameraPose(
    CAMERA_MODES.FREE,
    hillState,
    null,
    1 / 60,
    null,
    1.4,
    20,
    { reviewMode: true, offsetEast: 12, offsetUp: -2, offsetNorth: 0 },
    hillOpts
  );
  assert.ok(Math.abs(freeHill.eye[1] - (hillHeight(112) + 0.4)) < 1e-6, `FREE must query hillHeight at eye.x=112 (${hillHeight(112) + 0.4}), got ${freeHill.eye[1]}`);

  // RTE LOS pilot stands beside takeoffPad above ground; null terrainOpts keeps LOS_PILOT_POS unchanged
  const pad = { x: 107.3, y: 6.3, z: 190.3 };
  const rteLosOpts = {
    getTerrainHeight: (x, z) => (Math.hypot(x - (pad.x + 14), z - pad.z) < 0.01 ? 8.5 : 6.3),
    takeoffPad: pad,
  };
  const losRte = computeCameraPose(CAMERA_MODES.LOS, valleyLowState, null, 1 / 60, null, 1.4, 20, null, rteLosOpts);
  assert.ok(Math.abs(losRte.eye[0] - (pad.x + 14)) < 1e-6);
  assert.ok(Math.abs(losRte.eye[1] - (8.5 + 1.7)) < 1e-6);
  assert.ok(Math.abs(losRte.eye[2] - pad.z) < 1e-6);

  const losDefault = computeCameraPose(CAMERA_MODES.LOS, valleyLowState, null, 1 / 60);
  assert.deepEqual(losDefault.eye, Array.from(LOS_PILOT_POS.webglPos));

  // 2) computeHudTelemetryModel reads pose.agl when present and falls back to pose.up when absent
  const hudWithAgl = computeHudTelemetryModel(makeSampleSimState({
    pose: { north: -180, east: 20, up: -18.5, agl: 14.2, webglPos: [20, -18.5, 180] },
  }));
  assert.equal(hudWithAgl.altitudeAglM, 14.2);

  const hudNegAgl = computeHudTelemetryModel(makeSampleSimState({
    pose: { north: 0, east: 0, up: 10, agl: -0.5, webglPos: [0, 10, 0] },
  }));
  assert.equal(hudNegAgl.altitudeAglM, 0);

  const hudNoAgl = computeHudTelemetryModel(makeSampleSimState({
    pose: { north: 0, east: 0, up: 27.5, webglPos: [0, 27.5, 0] },
  }));
  assert.equal(hudNoAgl.altitudeAglM, 27.5);

  const hudNullAgl = computeHudTelemetryModel(makeSampleSimState({
    pose: { north: 0, east: 0, up: 22.0, agl: null, webglPos: [0, 22.0, 0] },
  }));
  assert.equal(hudNullAgl.altitudeAglM, 22.0);

  // 3) FRAGMENT_SHADER_SRC uses mainHashInt for rwyGrain; dead GLSL hashes removed
  assert.ok(FRAGMENT_SHADER_SRC.startsWith('#version 300 es'));
  assert.ok(SKY_SHADER_SRC.startsWith('#version 300 es'));
  assert.ok(FRAGMENT_SHADER_SRC.includes('ivec2 iuvI = ivec2(floor(rwyTexel));'), 'rwyGrain must quantize with ivec2(floor(rwyTexel))');
  assert.ok(FRAGMENT_SHADER_SRC.includes('mainHashInt(iuvI)'), 'rwyGrain must use exact integer mainHashInt');
  assert.equal(FRAGMENT_SHADER_SRC.includes('hash21Safe(iuv)'), false, 'rwyGrain must not use float hash21Safe(iuv)');
  assert.equal(VOLUMETRIC_FOG_GLSL_CHUNK.includes('volFogHash21'), false, 'Dead volFogHash21 must be removed');
  assert.equal(SKY_SHADER_SRC.includes('skyHashSafe'), false, 'Dead skyHashSafe must be removed');
  assert.equal(SKY_SHADER_SRC.includes('float hash21('), false, 'Dead sky hash21 must be removed');

  // 4) computeGroundShadowParams & computeGroundShadowMatrix respect groundY
  const hillPose = { webglPos: [100, 65, 180], forward: [0, 0, -1], yawDeg: 0 };
  const sHill = computeGroundShadowParams(hillPose, null, 60);
  assert.equal(sHill.altAGL, 5);
  assert.deepEqual(sHill.positionWebgl, [100, 60.03, 180]);
  const sFlatRef = computeGroundShadowParams({ webglPos: [100, 5, 180], forward: [0, 0, -1], yawDeg: 0 });
  assert.equal(sHill.alpha, sFlatRef.alpha);
  assert.equal(sHill.blur, sFlatRef.blur);
  assert.equal(sHill.scaleX, sFlatRef.scaleX);

  const valleyPose = { webglPos: [20, -28, 180], forward: [0, 0, -1], yawDeg: 0 };
  const sValley = computeGroundShadowParams(valleyPose, null, -30);
  assert.equal(sValley.altAGL, 2);
  assert.ok(Math.abs(sValley.positionWebgl[1] - (-29.97)) < 1e-9);

  const matHill = computeGroundShadowMatrix(hillPose, null, new Float32Array(16), 60);
  assert.ok(Math.abs(matHill[13] - 60.03) < 1e-5, `Shadow matrix Y translation should be 60.03, got ${matHill[13]}`);
  const matDefault = computeGroundShadowMatrix(hillPose);
  assert.ok(Math.abs(matDefault[13] - 0.03) < 1e-5, 'Default groundY=0 must remain backwards-compatible');
});

test('T33: Deep audit renderer/GLSL/UI invariants (#1, #2, #5, #6, #7, #8, #10, #11, #14)', async () => {
  // Helper: full-feature WebGL2 mock with FBO/CSM/HDR/program-use spies
  const makeFullMockEnv = (w = 1024, h = 640) => {
    const listeners = new Map();
    const canvas = makeMockWebGL2Canvas(w, h);
    canvas.addEventListener = (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    };
    canvas.removeEventListener = (type, fn) => { listeners.get(type)?.delete(fn); };
    const gl = canvas.getContext('webgl2');
    const state = { fbosCreated: 0, fbosDeleted: 0, layersAttached: [], usedPrograms: [] };
    gl.FRAMEBUFFER = 0x8D40;
    gl.FRAMEBUFFER_COMPLETE = 0x8CD5;
    gl.COLOR_ATTACHMENT0 = 0x8CE0;
    gl.DEPTH_ATTACHMENT = 0x8D00;
    gl.DEPTH_COMPONENT24 = 0x81A6;
    gl.DEPTH_COMPONENT = 0x1902;
    gl.UNSIGNED_INT = 0x1405;
    gl.RGBA16F = 0x881A;
    gl.RGBA8 = 0x8058;
    gl.HALF_FLOAT = 0x140B;
    gl.NEAREST = 0x2600;
    gl.LINEAR = 0x2601;
    gl.ALWAYS = 0x0207;
    gl.LEQUAL = 0x0203;
    gl.TEXTURE_2D_ARRAY = 0x8C1A;
    gl.POLYGON_OFFSET_FILL = 0x8037;
    gl.MAX_TEXTURE_SIZE = 0x0D33;
    gl.DYNAMIC_DRAW = 0x88E8;
    gl.getExtension = (ext) => (ext === 'EXT_color_buffer_float' ? {} : null);
    gl.getParameter = (p) => (p === gl.MAX_TEXTURE_SIZE ? 4096 : null);
    gl.createFramebuffer = () => ({ id: ++state.fbosCreated });
    gl.bindFramebuffer = () => {};
    gl.texImage3D = () => {};
    gl.framebufferTexture2D = () => {};
    gl.framebufferTextureLayer = (_t, _a, _tex, _l, layer) => { state.layersAttached.push(layer); };
    gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
    gl.deleteFramebuffer = () => { state.fbosDeleted++; };
    gl.colorMask = () => {};
    gl.polygonOffset = () => {};
    gl.bufferSubData = () => {};
    gl.uniform1i = () => {};
    gl.uniform2f = () => {};
    const origUseProgram = gl.useProgram.bind(gl);
    gl.useProgram = (prog) => {
      state.usedPrograms.push(prog);
      return origUseProgram(prog);
    };
    const hud = makeHudCanvasSpy(w, h);
    const renderer = new VTailRenderer(canvas, hud);
    return { canvas, gl, hud, renderer, listeners, state };
  };

  // (#1) WebGL2 context-loss recovery rebuilds _progDepth, Water/HDR/Bloom/VolFog FBOs & clears/reloads RTE GPU state
  {
    const { renderer, listeners } = makeFullMockEnv(1024, 640);
    assert.equal(renderer.getMetrics().hasCsm, true);
    assert.equal(renderer.getMetrics().hasWaterFbos, true);
    assert.equal(renderer.getMetrics().hasHdrFbos, true);
    const prevProgDepth = renderer._progDepth;
    const prevHdrFbo = renderer._hdrSceneFbo;
    assert.ok(prevProgDepth, '_progDepth must exist before context loss');

    // Simulate active RTE map with GPU handles before loss
    renderer.mapId = 'rte_kulliyesi';
    renderer._rteLoadState = 'ready';
    renderer._rteLoadedGl = true;
    renderer._rteTerrainChunks = [{ vao: { stale: true } }];
    renderer._rteBatches = [{ vao: { stale: true } }];
    renderer._rteSplatTex = { stale: true };

    const origFetch = globalThis.fetch;
    const origWarn = console.warn;
    let fetchCalls = 0;
    try {
      globalThis.fetch = async () => { fetchCalls++; return { ok: false, status: 404 }; };
      console.warn = () => {};
      for (const fn of listeners.get('webglcontextlost')) fn({ preventDefault() {} });
      assert.equal(renderer.glAvailable, false);
      for (const fn of listeners.get('webglcontextrestored')) fn({});
      assert.equal(renderer.glAvailable, true);
      assert.ok(renderer._progDepth && renderer._progDepth !== prevProgDepth, '_progDepth must be recreated on context restore');
      assert.equal(renderer.getMetrics().hasCsm, true, 'CSM FBO must recover on context restore');
      assert.equal(renderer.getMetrics().hasWaterFbos, true, 'Water FBOs must recover on context restore');
      assert.equal(renderer.getMetrics().hasHdrFbos, true, 'HDR/Bloom/VolFog FBOs must recover on context restore');
      assert.notEqual(renderer._hdrSceneFbo, prevHdrFbo, 'HDR FBO must be newly created after restore');
      assert.equal(renderer._rteLoadedGl, false, 'Stale RTE GPU flag must clear on restore');
      assert.equal(renderer._rteTerrainChunks.length, 0, 'Stale RTE terrain VAOs must clear on restore');
      assert.equal(renderer._rteBatches.length, 0, 'Stale RTE building VAOs must clear on restore');
      assert.equal(renderer._rteSplatTex, null, 'Stale RTE splatmap texture must clear on restore');
      assert.ok(fetchCalls > 0, 'Restore on rte_kulliyesi must re-trigger loadRteCampusData');
      await new Promise(r => setTimeout(r, 0));
    } finally {
      globalThis.fetch = origFetch;
      console.warn = origWarn;
    }
    renderer.dispose();
  }

  // (#2) Zero inverted smoothstep(hi, lo, x) and zero negative-base rain pow() / unclamped Fresnel pow() across ALL shaders
  const allShaders = [
    ['VERTEX', VERTEX_SHADER_SRC],
    ['FRAGMENT', FRAGMENT_SHADER_SRC],
    ['GROUND_VERTEX', GROUND_VERTEX_SHADER_SRC],
    ['GROUND', GROUND_SHADER_SRC],
    ['RTE_VERTEX', RTE_VERTEX_SHADER_SRC],
    ['RTE_FRAGMENT', RTE_FRAGMENT_SHADER_SRC],
    ['SKY_VERTEX', SKY_VERTEX_SHADER_SRC],
    ['SKY', SKY_SHADER_SRC],
    ['SHADOW_VERTEX', SHADOW_VERTEX_SHADER_SRC],
    ['SHADOW', SHADOW_SHADER_SRC],
    ['WATER_VERTEX', WATER_VERTEX_SHADER_SRC],
    ['WATER', WATER_SHADER_SRC],
    ['BLOOM_BRIGHT', BLOOM_BRIGHT_FRAGMENT_SHADER_SRC],
    ['BLOOM_DOWN', BLOOM_DOWN_FRAGMENT_SHADER_SRC],
    ['BLOOM_UP', BLOOM_UP_FRAGMENT_SHADER_SRC],
    ['HDR_COMPOSITE', HDR_COMPOSITE_FRAGMENT_SHADER_SRC],
    ['FXAA', FXAA_FRAGMENT_SHADER_SRC],
    ['FLARE_VERTEX', FLARE_VERTEX_SHADER_SRC],
    ['FLARE_FRAGMENT', FLARE_FRAGMENT_SHADER_SRC],
    ['SCENE_BLIT_VERTEX', SCENE_BLIT_VERTEX_SHADER_SRC],
    ['SCENE_BLIT_FRAGMENT', SCENE_BLIT_FRAGMENT_SHADER_SRC],
  ];
  for (const [name, src] of allShaders) {
    assert.ok(src.startsWith('#version 300 es'), `${name} must remain GLSL ES 3.00`);
    for (const m of src.matchAll(/smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g)) {
      const e0 = parseFloat(m[1]), e1 = parseFloat(m[2]);
      assert.ok(e0 < e1, `${name} contains inverted smoothstep(${m[1]}, ${m[2]}, ...)`);
    }
  }
  assert.equal(FRAGMENT_SHADER_SRC.includes('exp(-pow((rDist'), false, 'Rain ripple must not pass negative base to pow()');
  assert.ok(FRAGMENT_SHADER_SRC.includes('exp(-(rArg * rArg))'), 'Rain ripple must square rArg directly');
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('pow(clamp(1.0 - ndv, 0.0, 1.0), 5.0)'), 'RTE window Fresnel must clamp pow base');
  assert.ok(WATER_SHADER_SRC.includes('pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 2.3)'), 'Water Fresnel must clamp pow base');

  // (#5) CSM invalidations (setReviewCamera, setRteCameraPreset, temporal seek, FOV), per-cascade drift & LOS aircraft cascade
  {
    const { renderer, state } = makeFullMockEnv(1280, 720);
    renderer.setMap('modern');
    renderer.setGraphicsQuality('advanced');
    const baseState = makeSampleSimState({ pose: { north: 60, east: 0, up: 5, webglPos: [0, 5, -60] } });

    // Initial frame -> [0,1,2,3]
    renderer.setDebugCamera({ eye: [0, 5, -50], target: [0, 5, -150], fovDeg: 54 });
    state.layersAttached.length = 0;
    renderer.render(baseState, 1 / 60, { sceneTimeS: 1.0 });
    assert.deepEqual(state.layersAttached, [0, 1, 2, 3]);

    // setReviewCamera invalidates CSM
    const rightOnly = { ...baseState, propulsion: { ...baseState.propulsion, rotorRpmL: 0, rotorRpmR: 3500 } };
    renderer.render(rightOnly, 1 / 60, { sceneTimeS: 1.0 });
    state.layersAttached.length = 0;
    renderer.render(rightOnly, 1 / 60, { sceneTimeS: 1.0 });
    assert.equal(state.layersAttached.length, 0, 'A stationary view at the same time must reuse shadow depth');
    renderer.render(rightOnly, 1 / 60, { sceneTimeS: 1.01 });
    assert.ok(state.layersAttached.includes(0), 'A rotating right prop alone invalidates the near shadow');
    renderer.setReviewCamera({ yawDeg: 45 });
    state.layersAttached.length = 0;
    renderer.render(baseState, 1 / 60, { sceneTimeS: 1.016 });
    assert.deepEqual(state.layersAttached, [0, 1, 2, 3], 'setReviewCamera must force full CSM refresh');

    // setRteCameraPreset invalidates CSM
    renderer.setRteCameraPreset('A');
    state.layersAttached.length = 0;
    renderer.render(baseState, 1 / 60, { sceneTimeS: 1.032 });
    assert.deepEqual(state.layersAttached, [0, 1, 2, 3], 'setRteCameraPreset must force full CSM refresh');

    // Temporal seek (>0.25 s jump) invalidates CSM
    state.layersAttached.length = 0;
    renderer.render(baseState, 1 / 60, { sceneTimeS: 5.0 });
    assert.deepEqual(state.layersAttached, [0, 1, 2, 3], 'sceneTimeS seek jump must force full CSM refresh');

    // FOV change invalidates CSM
    renderer._debugCamera = { eye: [0, 5, -50], target: [0, 5, -150], fovDeg: 54 };
    renderer.render(baseState, 1 / 60, { sceneTimeS: 5.016 });
    renderer._debugCamera = { eye: [0, 5, -50], target: [0, 5, -150], fovDeg: 66 };
    state.layersAttached.length = 0;
    renderer.render(baseState, 1 / 60, { sceneTimeS: 5.032 });
    assert.deepEqual(state.layersAttached, [0, 1, 2, 3], 'FOV change must force full CSM refresh');

    // Per-cascade baseline prevents cumulative drift: 3 steps x 2.5 m = 7.5 m (> 6.0 m) refreshes stale cascade 3
    renderer.setDebugCamera({ eye: [0, 5, -50], target: [0, 5, -150], fovDeg: 54 });
    renderer.render(baseState, 1 / 60, { sceneTimeS: 5.048 });
    renderer._csmFrameCounter = 0;
    for (let step = 1; step <= 3; step++) {
      const z = -50 - step * 2.5;
      renderer._debugCamera = { eye: [0, 5, z], target: [0, 5, z - 100], fovDeg: 54 };
      state.layersAttached.length = 0;
      renderer.render(makeSampleSimState({ pose: { north: -(z - 10), east: 0, up: 5, webglPos: [0, 5, z - 10] } }), 1 / 60, { sceneTimeS: 5.048 + step * 0.016 });
      if (step === 3) {
        assert.ok(state.layersAttached.includes(3), `Drifted cascade 3 (7.5 m) must refresh, got ${JSON.stringify(state.layersAttached)}`);
      }
    }

    // LOS aircraft at 22 m (inside cascade 1 [13.3..29.0 m]) refreshes cascade 1 every steady frame
    renderer.setDebugCamera({ eye: [0, 5, 0], target: [0, 5, -100], fovDeg: 54 });
    const losPlane1 = makeSampleSimState({ pose: { north: 22, east: 0, up: 5, webglPos: [0, 5, -22] } });
    renderer.render(losPlane1, 1 / 60, { sceneTimeS: 6.0 });
    for (let f = 0; f < 3; f++) {
      state.layersAttached.length = 0;
      renderer.render(losPlane1, 1 / 60, { sceneTimeS: 6.0 + (f + 1) * 0.016 });
      assert.ok(state.layersAttached.includes(1), `Aircraft cascade 1 must refresh on LOS frame ${f}, got ${JSON.stringify(state.layersAttached)}`);
    }
    // LOS aircraft at 40 m (inside cascade 2 [29.0..59.8 m]) refreshes cascade 2 every steady frame
    const losPlane2 = makeSampleSimState({ pose: { north: 40, east: 0, up: 5, webglPos: [0, 5, -40] } });
    for (let f = 0; f < 3; f++) {
      state.layersAttached.length = 0;
      renderer.render(losPlane2, 1 / 60, { sceneTimeS: 6.1 + (f + 1) * 0.016 });
      assert.ok(state.layersAttached.includes(2), `Aircraft cascade 2 must refresh on LOS frame ${f}, got ${JSON.stringify(state.layersAttached)}`);
    }
    renderer.dispose();
  }

  // (#6) Diagnostic modes gate VolFog (effDiag===0) & HDR composite (effDiag<=1) + RTE uDiagMode
  {
    assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('uniform float uDiagMode;'), 'RTE shader must declare uDiagMode');
    assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('uDiagMode > 1.5 && uDiagMode < 2.5'), 'RTE shader must support albedo diag mode');
    assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('uDiagMode > 2.5 && uDiagMode < 3.5'), 'RTE shader must support normal diag mode');
    assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('uDiagMode > 3.5'), 'RTE shader must support shadow diag mode');

    const { renderer, state } = makeFullMockEnv(1024, 640);
    renderer.setMap('modern');
    renderer.setGraphicsQuality('advanced');
    renderer.setVolumetricFogEnabled(true);
    renderer.setBloomEnabled(true);
    const st = makeSampleSimState();

    state.usedPrograms.length = 0;
    renderer.setDiagnosticMode('final');
    renderer.render(st, 1 / 60);
    assert.ok(state.usedPrograms.includes(renderer._progHdrComposite), 'final mode must run HDR composite');
    assert.ok(state.usedPrograms.includes(renderer._progVolFog), 'final mode must run post VolFog');

    state.usedPrograms.length = 0;
    renderer.setDiagnosticMode('clay');
    renderer.render(st, 1 / 60);
    assert.ok(state.usedPrograms.includes(renderer._progHdrComposite), 'clay mode may run HDR composite');
    assert.equal(state.usedPrograms.includes(renderer._progVolFog), false, 'clay mode must skip post VolFog');

    for (const dm of ['albedo', 'normal', 'shadow']) {
      state.usedPrograms.length = 0;
      renderer.setDiagnosticMode(dm);
      renderer.render(st, 1 / 60);
      assert.equal(state.usedPrograms.includes(renderer._progHdrComposite), false, `${dm} diag mode must bypass HDR tone-map/bloom`);
      assert.equal(state.usedPrograms.includes(renderer._progVolFog), false, `${dm} diag mode must bypass post VolFog`);
    }
    renderer.dispose();
  }

  // (#7) RTE rteSampleCsm uses view-Z depth, surface normal offset & 4-branch rteProjectCsmLayer; GROUND uses vWorldNormal on RTE
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('vec4 rteProjectCsmLayer(int layer, vec3 p)'), 'RTE shader must use 4-branch rteProjectCsmLayer');
  assert.equal(RTE_FRAGMENT_SHADER_SRC.includes('uLightViewProj[casc]'), false, 'RTE shader must not dynamically index uLightViewProj[casc]');
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('float viewDepth = dot(wp - uShadowCamPos, normalize(uCamForward));'), 'rteSampleCsm must use view-Z depth');
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('normalize(worldN)'), 'rteSampleCsm must offset along surface normal');
  assert.ok(GROUND_SHADER_SRC.includes('(uMapStyle > 3.5) ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0)'), 'GROUND CSM must use vWorldNormal on RTE');

  // (#8) Both uBuildings analytic shadow loops in GROUND_SHADER_SRC are guarded by uMapStyle < 3.5
  const uBuildMatches = [...GROUND_SHADER_SRC.matchAll(/uBuildings\[2\*i\]/g)];
  assert.equal(uBuildMatches.length, 2, 'Expected 2 analytic uBuildings shadow loops in GROUND_SHADER_SRC');
  for (const m of uBuildMatches) {
    const before = GROUND_SHADER_SRC.slice(Math.max(0, m.index - 220), m.index);
    assert.ok(before.includes('uMapStyle < 3.5'), 'Each uBuildings shadow loop must be guarded by uMapStyle < 3.5');
  }

  // (#10) RTE missing-data race does not stomp a newly selected map, and setMap retries after error
  {
    const { renderer } = makeFullMockEnv(800, 500);
    const origFetch = globalThis.fetch;
    const origWarn = console.warn;
    let errFired = 0;
    let fetchCount = 0;
    try {
      let resolvePending;
      globalThis.fetch = () => {
        fetchCount++;
        return new Promise(r => { resolvePending = () => r({ ok: false, status: 404 }); });
      };
      console.warn = () => {};
      renderer.setOnRteDataError(() => { errFired++; });
      assert.equal(renderer.setMap('rte_kulliyesi'), true);
      // User immediately switches to valley before 404 resolves
      assert.equal(renderer.setMap('valley'), true);
      resolvePending();
      await new Promise(r => setTimeout(r, 0));
      assert.equal(renderer.getMap(), 'valley', 'Stale RTE 404 must not overwrite newly selected valley map');
      assert.equal(errFired, 0, 'Stale RTE 404 must not fire UI error callback after map switch');

      // Retry after error state must re-invoke fetch
      const beforeRetry = fetchCount;
      globalThis.fetch = async () => { fetchCount++; return { ok: false, status: 404 }; };
      assert.equal(renderer.setMap('rte_kulliyesi'), true);
      await new Promise(r => setTimeout(r, 0));
      assert.ok(fetchCount > beforeRetry, 'setMap(rte_kulliyesi) after error must retry fetch');
      assert.equal(renderer.getMap(), 'modern');
      assert.equal(errFired, 1);
    } finally {
      globalThis.fetch = origFetch;
      console.warn = origWarn;
    }
    renderer.dispose();
  }

  // (#11) sim/sim_ui.js runs handleCaptureKey before Alt+* toggles and guards AltGr (!e.ctrlKey && !e.shiftKey)
  {
    const uiSrc = fs.readFileSync(path.join(__dirname, 'sim_ui.js'), 'utf8');
    const captureIdx = uiSrc.indexOf('controlsUi.handleCaptureKey(e)');
    const altKeyTIdx = uiSrc.indexOf("e.code === 'KeyT'");
    assert.ok(captureIdx > 0 && altKeyTIdx > captureIdx, 'controlsUi.handleCaptureKey(e) must run before Alt+T visual hotkeys');
    assert.ok(uiSrc.includes('if (e.altKey && !e.ctrlKey && !e.shiftKey)'), 'Alt+* visual hotkeys must exclude Ctrl+Alt (AltGr) and Shift+Alt');
  }

  // (#14) RTE takeoffPad default PİST target in computeHudTelemetryModel & computeFlarePointLight groundY
  {
    const pad = { x: 107.3, y: 6.3, z: 190.3 };
    const atPadState = makeSampleSimState({
      pose: { north: -190.3, east: 107.3, up: 6.3, agl: 0, webglPos: [107.3, 6.3, 190.3] },
    });
    const hudRte = computeHudTelemetryModel(atPadState, null, null, { takeoffPad: pad });
    assert.equal(hudRte.targetLabel, 'PİST');
    assert.ok(hudRte.targetDistanceM < 1e-6, `Expected 0 m to RTE takeoffPad, got ${hudRte.targetDistanceM}`);

    const hudFlat = computeHudTelemetryModel(atPadState, null, null, null);
    assert.equal(hudFlat.targetLabel, 'PİST');
    assert.ok(hudFlat.targetDistanceM > 100, 'Without takeoffPad, default PİST remains flat runway threshold');

    const hudWp = computeHudTelemetryModel(atPadState, { targetPoint: { north: 0, east: 0, up: 20 } }, null, { takeoffPad: pad });
    assert.equal(hudWp.targetLabel, 'HEDEF');
    assert.ok(hudWp.targetDistanceM > 100, 'Explicit scenario targetPoint must override takeoffPad');

    const plValley = computeFlarePointLight([20, -29.9, 180], [0, 0, 1], 1.0, true, -30);
    assert.ok(plValley.active && Math.abs(plValley.pos[1] - (-29.72)) < 1e-6, `Valley flare light must clamp to groundY+0.28 (-29.72), got ${plValley.pos[1]}`);
    const plDefault = computeFlarePointLight([20, 0.1, 180], [0, 0, 1], 1.0, true);
    assert.ok(plDefault.active && Math.abs(plDefault.pos[1] - 0.28) < 1e-6, `Flat default flare light must clamp to 0.28, got ${plDefault.pos[1]}`);
  }
});

test('T34: RTE aerial orthophoto wiring, context-loss cleanup, pitched-roof guard & Marmara facade/solar roofs', () => {
  // Ground shader declares uRteOrthoTex / uRteHasOrtho and samples on unit 11
  assert.ok(GROUND_SHADER_SRC.includes('uniform sampler2D uRteOrthoTex;'));
  assert.ok(GROUND_SHADER_SRC.includes('uniform float uRteHasOrtho;'));
  assert.ok(GROUND_SHADER_SRC.includes('texture(uRteOrthoTex, spUv).rgb'));
  const src = fs.readFileSync(path.join(__dirname, 'sim_renderer.js'), 'utf8');
  assert.ok(src.includes("gl.uniform1i(this._uGround.rteOrthoTex, 11);"));
  assert.ok(src.includes('this._rteOrthoTex = null;'));
  assert.ok(src.includes("meta?.groundOrthoFile"));
  assert.ok(src.includes('this._rteOrthoTex = otex;'));

  // RTE shader keeps sloped pitched roofs free of facade windows (N.y > 0.35), uses wall-local UVs & anti-aliased solar panels
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('if (N.y > 0.35)'), 'Roof threshold must be N.y > 0.35 so pitched roofs never draw windows');
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('float wallRelY = vUv.y * 5.0;'), 'RTE facade shader must read wall-local height from vUv.y * 5.0');
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('solarFade'), 'FACULTY_MODERN shader must distance-fade anti-aliased photovoltaic solar-panel rows');

  // Crisp RTE scale profile keeps fogMaxDist inside [600, 1200] with lower haze density
  assert.ok(RTE_SCALE_PROFILE.fogMaxDist >= 600 && RTE_SCALE_PROFILE.fogMaxDist <= 1200);
  assert.ok(RTE_SCALE_PROFILE.fogBaseDensity <= 0.002);

  // _resetGlTracking clears _rteOrthoTex on context loss
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  renderer.mapId = 'rte_kulliyesi';
  renderer._rteOrthoTex = { fake: true };
  renderer._resetGlTracking();
  assert.equal(renderer._rteOrthoTex, null, '_resetGlTracking must clear _rteOrthoTex');
  renderer.dispose();
});

test('T35: dual-layer z=18 core orthophoto (unit 12), sphericalized 2-species trees, solarRacks, interior parallax & trim guard', () => {
  // Ground shader declares uRteOrthoCoreTex / uRteCoreBounds / uRteHasOrthoCore / uRteTakeoffPad
  assert.ok(GROUND_SHADER_SRC.includes('uniform sampler2D uRteOrthoCoreTex;'));
  assert.ok(GROUND_SHADER_SRC.includes('uniform vec4 uRteCoreBounds;'));
  assert.ok(GROUND_SHADER_SRC.includes('uniform float uRteHasOrthoCore;'));
  assert.ok(GROUND_SHADER_SRC.includes('uniform vec4 uRteTakeoffPad;'));
  assert.ok(GROUND_SHADER_SRC.includes('texture(uRteOrthoCoreTex, clamp(cUv, 0.0, 1.0)).rgb'));

  const src = fs.readFileSync(path.join(__dirname, 'sim_renderer.js'), 'utf8');
  assert.ok(src.includes('gl.uniform1i(this._uGround.rteOrthoCoreTex, 12);'));
  assert.ok(src.includes("rteTakeoffPad: gl.getUniformLocation(this._progGround, 'uRteTakeoffPad')"));
  assert.ok(src.includes('this._rteOrthoCoreTex = null;'));
  assert.ok(src.includes('meta?.groundOrthoCoreFile'));
  assert.ok(src.includes('this._rteOrthoCoreTex = ctex;'));
  assert.ok(src.includes("['treesConifer', 'treeConifer', 20]"));
  assert.ok(src.includes("['treesPurple', 'treePurple', 26]"));
  assert.ok(src.includes("['solarRacks', 'solarRack', 25]"));

  // RTE shader has pure 3D trim guard, perforated lattice screen, checkerboard health campus, glass towers, interior parallax, solarRack branch & GLSL ES 3.00 hygiene
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('wallRelY < -1200.0'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('wallRelY < -100.0'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('isGlassTower'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('isHealthChecker'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('roomDepth'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('isTealEave'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('uRtePreset > 24.5 && uRtePreset < 25.5'));
  assert.ok(!/layout\s*\(\s*binding\s*=/.test(RTE_FRAGMENT_SHADER_SRC));
  assert.ok(!/layout\s*\(\s*binding\s*=/.test(GROUND_SHADER_SRC));
  assert.ok(!/\b(?:saturate|lerp|tex2D)\s*\(/.test(RTE_FRAGMENT_SHADER_SRC));

  // _buildRtePropMesh produces valid finite vertices & unit normals for tree, treeConifer, lamp, solarRack
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  renderer.mapId = 'rte_kulliyesi';
  renderer._rteOrthoCoreTex = { fake: true };
  renderer._resetGlTracking();
  assert.equal(renderer._rteOrthoCoreTex, null, '_resetGlTracking must clear _rteOrthoCoreTex');

  for (const kind of ['tree', 'treeConifer', 'treePurple', 'lamp', 'solarRack', 'gateCanopy']) {
    const m = renderer._buildRtePropMesh(renderer.gl, kind);
    assert.ok(m.pos.length > 0 && m.idx.length > 0, `${kind} mesh must be non-empty`);
    assert.equal(m.pos.length, m.norm.length, `${kind} pos/norm length mismatch`);
    for (let i = 0; i < m.pos.length; i++) {
      assert.ok(Number.isFinite(m.pos[i]), `${kind} non-finite pos[${i}]`);
    }
    for (let i = 0; i < m.norm.length; i += 3) {
      const len = Math.hypot(m.norm[i], m.norm[i + 1], m.norm[i + 2]);
      assert.ok(len >= 0.95 && len <= 1.05, `${kind} non-unit normal len=${len}`);
    }
    const vCount = m.pos.length / 3;
    for (let i = 0; i < m.idx.length; i++) {
      assert.ok(m.idx[i] < vCount, `${kind} index out of bounds`);
    }
  }
  renderer.dispose();
});

test('T36: F4 visual-aligned collision (eaves, visualTopY, obstacles, multi-cell) and terrain LOD dispose', () => {
  const col = {
    cellSizeM: 32.0,
    buildings: [{
      id: 'b_eave',
      name: 'Eave Test Block',
      minX: 28, maxX: 44, minZ: -8, maxZ: 8,
      skirtY: -2, roofY: 12.0, deckY: 13.2, visualTopY: 13.2,
      eaveOutsetM: 1.95, eaveMinY: 12.0, eaveMaxY: 12.4,
      outer: [[28, -8], [44, -8], [44, 8], [28, 8]],
      inners: [],
    }],
    grid: { '0,-1': [0], '0,0': [0], '1,-1': [0], '1,0': [0] },
    obstacles: [{
      id: 'm1_minaret',
      kind: 'mosque_minaret',
      name: 'Minare',
      x: -20, z: 10, radiusM: 1.4, minY: 0, maxY: 28,
    }],
    obstacleGrid: { '-1,0': [0] },
  };
  // 1) Above roofY (12.0) but inside visualTopY / deckY (13.2) MUST collide
  assert.ok(checkRtePointCollision(col, 36, 12.8, 0, 0), 'deckY band must collide');
  assert.equal(checkRtePointCollision(col, 36, 13.6, 0, 0), null, 'clear above visualTopY must not collide');
  // 2) Cantilever eave (1.95 m outside wall) collides in eave height band, NOT cleanly below
  assert.ok(checkRtePointCollision(col, 26.5, 12.2, 0, 0), 'cantilever eave must collide at roof band');
  assert.equal(checkRtePointCollision(col, 26.5, 6.0, 0, 0), null, 'air underneath cantilever eave must stay clear');
  // 3) Clear 1.0 m outside wall at mid-height does NOT collide (no phantom invisible wall)
  assert.equal(checkRtePointCollision(col, 27.0, 6.0, 0, 0.15), null, '1.0 m clear outside wall must not collide');
  // 4) Cylindrical mosque minaret obstacle collides
  assert.ok(checkRtePointCollision(col, -19.2, 18.0, 10.0, 0.15), 'mosque minaret cylinder must collide');
  assert.equal(checkRtePointCollision(col, -19.2, 31.0, 10.0, 0.15), null, 'above minaret cap must not collide');

  // 5) Three LOD index ranges per chunk; all GL objects released on disposal.
  const canvas = makeMockWebGL2Canvas(1024, 640);
  const hud = makeHudCanvasSpy(1024, 640);
  const renderer = new VTailRenderer(canvas, hud);
  renderer._rteMeta = {
    gridWidth: 17, gridHeight: 17, chunkSizeM: 128,
    boundsLocalM: { xMin: -64, xMax: 64, zMin: -64, zMax: 64 },
  };
  renderer._rteHeights = new Float32Array(17 * 17);
  const chunks = renderer._buildRteTerrainChunks(renderer.gl);
  assert.ok(chunks.length >= 1, 'should build terrain chunks');
  assert.equal(chunks[0].lods.length, 3, 'each chunk must have 3 LOD levels');
  assert.ok(chunks[0].lods[0].triCount > chunks[0].lods[1].triCount, 'LOD1 must reduce triangles vs LOD0');
  assert.ok(chunks[0].lods[1].triCount > chunks[0].lods[2].triCount, 'LOD2 must reduce triangles vs LOD1');
  const bufBefore = canvas._stats.buffersCreated;
  const vaoBefore = canvas._stats.vaosCreated;
  renderer.dispose();
  assert.equal(canvas._stats.buffersDeleted, bufBefore, 'all LOD buffers must be disposed');
  assert.equal(canvas._stats.vaosDeleted, vaoBefore, 'all LOD VAOs must be disposed');
});

test('Local mesh bounds preserve a partially visible mirrored, sheared wing in each view', () => {
  const ident = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const planes = extractFrustumPlanes(ident);
  const wing = [1, 0, 0, 1, 0.1, 0.1];
  const model = [-1,0,0.5,0, 0,1,0,0, 0,0,1,0, 2.9,0,0,1];
  assert.equal(transformedBoxVisible(wing, model, planes), true);
  model[12] = 3.1;
  assert.equal(transformedBoxVisible(wing, model, planes), false);
  const otherView = ident.slice();
  otherView[12] = -2;
  assert.equal(transformedBoxVisible(wing, model, extractFrustumPlanes(otherView)), true);
});

test('RTE terrain LOD meshes tile the entire rectangle with the same fine boundary', () => {
  assert.throws(() => buildRteTerrainIndices(4.2, 6, 2), RangeError);
  assert.throws(() => buildRteTerrainIndices(4, NaN, 2), RangeError);
  for (const [rows, cols] of [[65, 65], [13, 65], [10, 12], [6, 7], [3, 17], [17, 2]]) {
    for (const step of [1, 2, 4]) {
      const idx = buildRteTerrainIndices(rows, cols, step);
      const edges = new Set();
      let area2 = 0;
      for (let i = 0; i < idx.length; i += 3) {
        const a = idx[i], b = idx[i + 1], c = idx[i + 2];
        assert.ok(Math.max(a, b, c) < rows * cols);
        const ax = a % cols, az = Math.floor(a / cols);
        const signed = (Math.floor(b / cols) - az) * (c % cols - ax) -
          (Math.floor(c / cols) - az) * (b % cols - ax);
        assert.ok(signed > 0, 'all triangles face up and have area');
        area2 += signed;
        for (const [p, q] of [[a,b], [b,c], [c,a]]) {
          if (!edges.delete(q * 65536 + p)) edges.add(p * 65536 + q);
        }
      }
      assert.equal(area2, 2 * (rows - 1) * (cols - 1));
      assert.equal(edges.size, 2 * (rows + cols - 2));
      for (const key of edges) {
        const a = Math.floor(key / 65536), b = key % 65536;
        const x = a % cols, z = Math.floor(a / cols);
        assert.ok((Math.abs(b - a) === cols && (x === 0 || x === cols - 1)) ||
          (Math.abs(b - a) === 1 && (z === 0 || z === rows - 1)), 'no cracks or T-junctions');
      }
    }
  }
});

test('RTE equal-sized chunks share one index buffer and use a single VAO per chunk', () => {
  const canvas = makeMockWebGL2Canvas(800, 600);
  const r = new VTailRenderer(canvas, makeHudCanvasSpy(800, 600));
  r._rteMeta = { gridWidth: 33, gridHeight: 33, chunkSizeM: 16,
    boundsLocalM: { xMin: 0, xMax: 32, zMin: 0, zMax: 32 } };
  r._rteHeights = new Float32Array(33 * 33);
  const before = r.getMetrics();
  const chunks = r._buildRteTerrainChunks(r.gl);
  assert.equal(chunks.length, 4);
  assert.equal(r.getMetrics().buffers - before.buffers, 5);
  assert.equal(r.getMetrics().vaos - before.vaos, 4);
  const [a,b,c] = chunks[0].lods;
  assert.equal(a.byteOffset, 0);
  assert.equal(b.byteOffset, a.count * 2);
  assert.equal(c.byteOffset, (a.count + b.count) * 2);
  r.dispose();
  assert.equal(canvas._stats.buffersCreated, canvas._stats.buffersDeleted);
});

test('RTE compaction keeps partial meshes, rejects hidden instances and uploads only changed slots', () => {
  const canvas = makeMockWebGL2Canvas(800, 600);
  const r = new VTailRenderer(canvas, makeHudCanvasSpy(800, 600));
  const gl = r.gl;
  const data = new Float32Array([
    -100, 0, 0, 0, 1, 0,  // entirely behind the left plane
    -5, 0, 0, 1, 2, 1,    // scaled crown still intersects
    10, 0, 0, 2, 1, 2,
    1451, 0, 0, 3, 1, 3,  // beyond tree range
  ]);
  const g = r._createInstancedRteGroup(gl, 'tree', data.buffer, {count: 4, offsetBytes: 0});
  g.preset = 20;
  const gpu = new Float32Array(data.length);
  let uploads = 0;
  gl.bufferSubData = (target, bytes, arr, start, length) => {
    uploads++;
    gpu.set(arr.subarray(start, start + length), bytes / 4);
  };
  const planes = new Float32Array(24);
  planes[0] = 1;
  const select = x => r._prepareRteInstances(gl, g, [x, 0, 0], planes);
  assert.equal(select(0), 2);
  assert.deepEqual(gpu.slice(0, 12), data.slice(6, 18));
  assert.equal(select(0), 2);
  assert.equal(select(0.1), 2);
  assert.equal(uploads, 1);
  assert.equal(select(2), 3);
  assert.deepEqual(gpu.slice(0, 18), data.slice(6));
  assert.equal(r.getMetrics().perfStats.instanceUploadBytes, 3 * 24);
  planes[3] = -100;
  assert.equal(select(2), 1);
  assert.deepEqual(gpu.slice(0, 6), data.slice(18));
  assert.equal(select(0), 0);
  planes[3] = 200;
  assert.equal(select(2), 4);
  assert.deepEqual(gpu, data);
  r.dispose();
});

test('T37: RTE architectural presets 6/7/8/9/14/15, towerCrane prop, quarter-res VolFog, powerPreference & setResolutionTarget', () => {
  // 1) Locked RTE_PRESET_INDEX contract matches campus builder
  assert.equal(RTE_PRESET_INDEX.FACULTY_MODERN, 0);
  assert.equal(RTE_PRESET_INDEX.ADMIN_GLASS, 1);
  assert.equal(RTE_PRESET_INDEX.SURROUNDING, 2);
  assert.equal(RTE_PRESET_INDEX.SPORTS, 3);
  assert.equal(RTE_PRESET_INDEX.UTILITY, 4);
  assert.equal(RTE_PRESET_INDEX.MOSQUE, 5);
  assert.equal(RTE_PRESET_INDEX.FACULTY_TECH, 6);
  assert.equal(RTE_PRESET_INDEX.HANGAR_WORKSHOP, 7);
  assert.equal(RTE_PRESET_INDEX.MTA_HANGAR, 8);
  assert.equal(RTE_PRESET_INDEX.HEALTH_CHECKER, 9);
  assert.equal(RTE_PRESET_INDEX.ROAD_ASPHALT, 10);
  assert.equal(RTE_PRESET_INDEX.WALKWAY, 11);
  assert.equal(RTE_PRESET_INDEX.PARKING_PLAZA, 11);
  assert.equal(RTE_PRESET_INDEX.SPORTS_PITCH, 12);
  assert.equal(RTE_PRESET_INDEX.MOSQUE_DETAILS, 13);
  assert.equal(RTE_PRESET_INDEX.DORMITORY, 14);
  assert.equal(RTE_PRESET_INDEX.CONSTRUCTION_YURT, 15);

  // 2) RTE shader covers all new presets cleanly, removes ADMIN_GLASS health hack, adds crane & far-tree cutout skip
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('bool isRteBuilding = (uRtePreset < 9.5) || (uRtePreset > 13.5 && uRtePreset < 15.5);'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('bool isFacTech = (uRtePreset > 5.5 && uRtePreset < 6.5);'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('bool isHangarWork = (uRtePreset > 6.5 && uRtePreset < 7.5);'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('bool isMtaHangar = (uRtePreset > 7.5 && uRtePreset < 8.5);'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('bool isHealthChecker = (uRtePreset > 8.5 && uRtePreset < 9.5);'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('bool isDormitory = (uRtePreset > 13.5 && uRtePreset < 14.5);'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('bool isConstYurt = (uRtePreset > 14.5 && uRtePreset < 15.5);'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('uRtePreset > 26.5 && uRtePreset < 27.5'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('isGreenRoof'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('inLouver'));
  assert.ok(RTE_FRAGMENT_SHADER_SRC.includes('camDist <= 260.0'));
  assert.ok(VOLUMETRIC_FOG_APPLY_FRAGMENT_SHADER_SRC.includes('uFogTexelSize'));
  assert.equal(snapVolumetricFogSteps(12), 12);

  // 3) towerCrane mesh geometry validity, instanced group AABB extent & clean GL disposal
  const srcRenderer = fs.readFileSync(path.join(__dirname, 'sim_renderer.js'), 'utf8');
  assert.ok(srcRenderer.includes("['towerCranes', 'towerCrane', 27]"));
  assert.equal(/\bv2\.[1-9]\b/i.test(srcRenderer), false, 'sim_renderer.js must stay strictly v2.0');

  const canvas = makeMockWebGL2Canvas(1920, 1080);
  const gl = canvas.getContext('webgl2');
  let fbosCreated = 0;
  let fbosDeleted = 0;
  gl.FRAMEBUFFER = 0x8D40;
  gl.FRAMEBUFFER_COMPLETE = 0x8CD5;
  gl.COLOR_ATTACHMENT0 = 0x8CE0;
  gl.DEPTH_ATTACHMENT = 0x8D00;
  gl.DEPTH_COMPONENT24 = 0x81A6;
  gl.DEPTH_COMPONENT = 0x1902;
  gl.UNSIGNED_INT = 0x1405;
  gl.RGBA16F = 0x881A;
  gl.RGBA8 = 0x8058;
  gl.HALF_FLOAT = 0x140B;
  gl.NEAREST = 0x2600;
  gl.LINEAR = 0x2601;
  gl.ALWAYS = 0x0207;
  gl.LEQUAL = 0x0203;
  gl.CULL_FACE = 0x0B44;
  gl.BACK = 0x0405;
  gl.cullFace = () => {};
  gl.uniform1i = () => {};
  gl.uniform2f = () => {};
  gl.getExtension = (ext) => (ext === 'EXT_color_buffer_float' ? {} : null);
  gl.createFramebuffer = () => ({ id: ++fbosCreated });
  gl.bindFramebuffer = () => {};
  gl.framebufferTexture2D = () => {};
  gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
  gl.deleteFramebuffer = () => { fbosDeleted++; };

  const hud = makeHudCanvasSpy(1920, 1080);
  const renderer = new VTailRenderer(canvas, hud);

  // Quarter-res VolFog FBO at 1920x1080 -> 480x270
  assert.deepEqual(renderer.getMetrics().volFogResolution, [480, 270], '1080p VolFog must be quarter-res 480x270');

  const craneMesh = renderer._buildRtePropMesh(renderer.gl, 'towerCrane');
  assert.ok(craneMesh.pos.length > 300 && craneMesh.idx.length > 300, 'towerCrane must have recognizable lattice geometry');
  assert.equal(craneMesh.pos.length, craneMesh.norm.length);
  let maxY = -Infinity, maxX = -Infinity, minX = Infinity, hasBeaconRed = false;
  for (let i = 0; i < craneMesh.pos.length; i += 3) {
    const x = craneMesh.pos[i], y = craneMesh.pos[i + 1], z = craneMesh.pos[i + 2];
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z));
    if (y > maxY) maxY = y;
    if (x > maxX) maxX = x;
    if (x < minX) minX = x;
    const nLen = Math.hypot(craneMesh.norm[i], craneMesh.norm[i + 1], craneMesh.norm[i + 2]);
    assert.ok(nLen >= 0.95 && nLen <= 1.05, `towerCrane normal must be unit length, got ${nLen}`);
    if (craneMesh.col[i] > 0.90 && craneMesh.col[i + 1] < 0.25 && craneMesh.col[i + 2] < 0.20) hasBeaconRed = true;
  }
  assert.ok(maxY >= 44.0, `towerCrane mast/apex height expected >=44m, got ${maxY}`);
  assert.ok(maxX >= 35.0 && minX <= -12.0, `towerCrane jib/counter-jib span expected [-12..35], got [${minX}..${maxX}]`);
  assert.equal(hasBeaconRed, true, 'towerCrane must include red aviation warning beacon tips');

  const instArr = new Float32Array([10, 5, -20, 0.5, 1.0, 0.0]);
  const grp = renderer._createInstancedRteGroup(renderer.gl, 'towerCrane', instArr.buffer, { count: 1, offsetBytes: 0 });
  assert.ok(grp && grp.instanceCount === 1);
  assert.ok(grp.boundsMax[1] >= 50, `towerCrane instanced AABB must cover full mast+apex height, got ${grp.boundsMax[1]}`);
  grp.preset = 27;
  gl.bufferSubData = () => {};
  const planes = new Float32Array(24);
  planes[1] = 1; planes[3] = -50; // apex visible, crane origin below the frustum
  assert.equal(renderer._prepareRteInstances(gl, grp, [10, 5, 2380], planes), 1);
  assert.equal(renderer._prepareRteInstances(gl, grp, [10, 5, 2381], planes), 0);

  // 4) setResolutionTarget resizes GL & offscreen FBOs while keeping HUD at native DPR
  const fixedRes = renderer.setResolutionTarget({ width: 2560, height: 1600 });
  assert.deepEqual(fixedRes, { width: 2560, height: 1600 });
  assert.equal(renderer.getMetrics().glWidth, 2560);
  assert.equal(renderer.getMetrics().glHeight, 1600);
  assert.deepEqual(renderer.getMetrics().volFogResolution, [480, 300], '1600p VolFog must cap at 480x300 for <=4.16 ms budget');
  assert.equal(renderer.getMetrics().hudWidth, 1920, 'HUD width must stay native DPR');
  assert.equal(renderer.getMetrics().hudHeight, 1080, 'HUD height must stay native DPR');
  assert.equal(renderer.setResolutionTarget(null), null);
  assert.equal(renderer.getMetrics().glWidth, 1920);
  assert.equal(renderer.getMetrics().glHeight, 1080);

  renderer.dispose();
  assert.equal(fbosDeleted, fbosCreated, 'All FBOs including quarter-res VolFog must be deleted on dispose');
  assert.equal(canvas._stats.shadersDeleted, canvas._stats.shadersCreated);
  assert.equal(canvas._stats.programsDeleted, canvas._stats.programsCreated);
  assert.equal(canvas._stats.vaosDeleted, canvas._stats.vaosCreated);
  assert.equal(canvas._stats.buffersDeleted, canvas._stats.buffersCreated);
  assert.equal(canvas._stats.texturesDeleted, canvas._stats.texturesCreated);

  // 5) powerPreference constructor option is forwarded to getContext('webgl2', ...)
  for (const [inputPref, expectedPref] of [
    [undefined, 'high-performance'],
    ['high-performance', 'high-performance'],
    ['low-power', 'low-power'],
    ['default', 'default'],
    ['invalid_pref', 'high-performance'],
  ]) {
    const c = makeMockWebGL2Canvas(1024, 640);
    const h = makeHudCanvasSpy(1024, 640);
    const r = new VTailRenderer(c, h, inputPref !== undefined ? { powerPreference: inputPref } : undefined);
    assert.equal(r.getPowerPreference(), expectedPref);
    assert.equal(r.getMetrics().powerPreference, expectedPref);
    assert.equal(c._stats.contextOpts?.powerPreference, expectedPref);
    r.dispose();
  }

  // 6) sim_ui.js exposes unique display controls, 60->240 Hz pose interpolation, and zero external URLs / post-v2.0 tags
  const srcUi = fs.readFileSync(path.join(__dirname, 'sim_ui.js'), 'utf8');
  assert.equal(/https?:\/\//i.test(srcUi), false, 'sim_ui.js must stay 100% offline');
  assert.equal(/\bv2\.[1-9]\b/i.test(srcUi), false, 'sim_ui.js must stay strictly v2.0');
  assert.equal((srcUi.match(/id="simFpsLimit"/g) || []).length, 1, '#simFpsLimit must be unique in sim_ui.js');
  assert.equal((srcUi.match(/id="simVsync"/g) || []).length, 1, '#simVsync must be unique in sim_ui.js');
  assert.equal((srcUi.match(/id="simGpuPref"/g) || []).length, 1, '#simGpuPref must be unique in sim_ui.js');
  assert.equal((srcUi.match(/id="simResolution"/g) || []).length, 1, '#simResolution must be unique in sim_ui.js');
  assert.ok(srcUi.includes('function interpolateVisualState('));
  for (const api of ['setVsync(', 'setFpsLimit(', 'setGpuPreference(', 'setResolutionPreset(']) {
    assert.ok(srcUi.includes(api), `window.__supernovaSim must expose ${api}`);
  }
});

test('T38: MTA (TH4) signage shader hygiene, CCW outward winding & non-mirrored UV layout', () => {
  // 1) WebGL2 GLSL ES 3.00 strict hygiene (no GL4, no HLSL, no external URLs)
  for (const [label, src] of [
    ['RTE_SIGN_VERTEX_SHADER_SRC', RTE_SIGN_VERTEX_SHADER_SRC],
    ['RTE_SIGN_FRAGMENT_SHADER_SRC', RTE_SIGN_FRAGMENT_SHADER_SRC],
  ]) {
    assert.ok(src.trimStart().startsWith('#version 300 es'), `${label} must be #version 300 es`);
    assert.equal(/https?:\/\//i.test(src), false, `${label} must not contain URLs`);
    assert.equal(/\b(saturate|lerp|SV_Depth|tex2D|float[234]|half[234]|layout\s*\(\s*binding|image2D|glClipControl)\b/.test(src), false, `${label} contains forbidden GL4/HLSL token`);
  }
  assert.match(RTE_SIGN_VERTEX_SHADER_SRC, /layout\s*\(\s*location\s*=\s*2\s*\)\s*in\s+vec3\s+aColor\s*;/, 'location=2 must bind aColor to match _uploadMesh');
  assert.match(RTE_SIGN_VERTEX_SHADER_SRC, /layout\s*\(\s*location\s*=\s*3\s*\)\s*in\s+vec2\s+aUv\s*;/, 'location=3 must bind aUv to match _uploadMesh');

  // 2) Geometry winding & outward normal check against live campus_geometry_manifest.json (fallback synthetic)
  const manifestPath = path.join(__dirname, '..', 'maps', 'rte_kulliyesi', 'campus_geometry_manifest.json');
  const specs = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')).mtaSignage
    : [
      { id: 'crest_ne', region: 'banner', center: [0, 12, 0], up: [0, 1, 0], normal: [0.68, 0, -0.73], width: 20, height: 3, emissiveDusk: 1.0 },
      { id: 'facade_ne', region: 'facade', center: [8, 3, -2], up: [0, 1, 0], normal: [0.68, 0, -0.73], width: 15, height: 3.8, emissiveDusk: 0.35 },
    ];
  assert.ok(Array.isArray(specs) && specs.length >= 2);
  const geom = buildRteMtaSignGeometry(specs);
  assert.ok(geom && geom.quadCount === specs.length && geom.triCount === specs.length * 2);

  for (let t = 0; t < geom.triCount; t++) {
    const i0 = geom.idx[t * 3] * 3;
    const i1 = geom.idx[t * 3 + 1] * 3;
    const i2 = geom.idx[t * 3 + 2] * 3;
    const e1x = geom.pos[i1] - geom.pos[i0], e1y = geom.pos[i1 + 1] - geom.pos[i0 + 1], e1z = geom.pos[i1 + 2] - geom.pos[i0 + 2];
    const e2x = geom.pos[i2] - geom.pos[i0], e2y = geom.pos[i2 + 1] - geom.pos[i0 + 1], e2z = geom.pos[i2 + 2] - geom.pos[i0 + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const dotN = cx * geom.norm[i0] + cy * geom.norm[i0 + 1] + cz * geom.norm[i0 + 2];
    assert.ok(dotN > 0, `Triangle ${t} has inverted winding (dotN=${dotN})`);
  }
  // Check top/bottom atlas UV isolation margin around v = 0.5
  for (let q = 0; q < geom.quadCount; q++) {
    const vTL = geom.uv[q * 8 + 1];
    const vBL = geom.uv[q * 8 + 3];
    assert.ok(vTL < vBL, `Quad ${q} V coordinate must run top->bottom`);
    assert.ok((vTL <= 0.01 && vBL <= 0.499) || (vTL >= 0.501 && vBL <= 0.999), `Quad ${q} UV crosses atlas split at v=0.5`);
  }
});

test('T39: Exact gable slope collision above TH4 MTA roof, tight crest obstacles & building code plaques', () => {
  const colPath = path.join(__dirname, '..', 'maps', 'rte_kulliyesi', 'campus_colliders.json');
  const gmPath = path.join(__dirname, '..', 'maps', 'rte_kulliyesi', 'campus_geometry_manifest.json');
  if (fs.existsSync(colPath) && fs.existsSync(gmPath)) {
    const col = JSON.parse(fs.readFileSync(colPath, 'utf8'));
    const gm = JSON.parse(fs.readFileSync(gmPath, 'utf8'));
    const mta = col.buildings.find(b => b.id === 'w1315495923');
    assert.ok(mta && mta.gable, 'TH4 MTA building must carry exact gable slope bounds');
    const g = mta.gable;
    assert.equal(mta.visualTopY, g.ridgeY, 'TH4 visualTopY must match ridgeY (NOT inflated by signboard height)');

    // 1) Flying 1.2 m above the sloped NE/SW roof (previously crashed at 15.21 m forcefield!) must be CLEAR
    for (const side of [1, -1]) {
      const sv = side * 0.65 * g.halfV;
      const sx = g.cx + g.vx * sv;
      const sz = g.cz + g.vz * sv;
      const slopeY = g.ridgeY - (Math.abs(sv) / g.halfV) * (g.ridgeY - g.eaveY);
      assert.equal(checkRtePointCollision(col, sx, slopeY + 1.2, sz, 0.15), null, `Low flyover 1.2 m above sloped roof (side=${side}) must NOT crash`);
      // Dipping inside the actual sloped roof MUST hit w1315495923
      const hitIn = checkRtePointCollision(col, sx, slopeY - 0.6, sz, 0.0);
      assert.equal(hitIn?.id, 'w1315495923', `Point inside sloped roof (side=${side}) must hit TH4`);
    }
    // 2) Flying 0.8 m above ridge away from the narrow signboard (u=+18 m along ridge) must be CLEAR
    const rx = g.cx - g.vz * 18.0;
    const rz = g.cz + g.vx * 18.0;
    assert.equal(checkRtePointCollision(col, rx, g.ridgeY + 0.8, rz, 0.15), null, 'Flyover 0.8 m above ridge end must be CLEAR');

    // 3) Tight signboard spine MUST hit mta_crest_sign_*, while 1.5 m in front of it is CLEAR
    const crest = col.obstacles.find(o => o.id === 'mta_crest_sign_5');
    assert.ok(crest, 'mta_crest_sign_5 obstacle must exist');
    const hitSign = checkRtePointCollision(col, crest.x, (crest.minY + crest.maxY) * 0.5, crest.z, 0.0);
    assert.equal(hitSign?.kind, 'mta_crest_sign', 'Direct hit on signboard spine must collide');
    assert.equal(checkRtePointCollision(col, crest.x + g.vx * 1.5, (crest.minY + crest.maxY) * 0.5, crest.z + g.vz * 1.5, 0.15), null, 'Flying 1.5 m in front of signboard must be CLEAR');

    // 4) Campus building code plaques (T1-T4, M1-M5, TH*, MH*, etc.): CCW outward normals & isolated tile UVs
    const codeSpecs = gm.buildingCodeSigns || [];
    assert.ok(codeSpecs.length >= 60, `Expected >=60 building code plaques, got ${codeSpecs.length}`);
    const cg = buildRteCodeSignGeometry(codeSpecs);
    assert.ok(cg && cg.quadCount === codeSpecs.length && cg.entries.length >= 25);
    for (let t = 0; t < cg.triCount; t++) {
      const i0 = cg.idx[t * 3] * 3, i1 = cg.idx[t * 3 + 1] * 3, i2 = cg.idx[t * 3 + 2] * 3;
      const e1x = cg.pos[i1] - cg.pos[i0], e1y = cg.pos[i1 + 1] - cg.pos[i0 + 1], e1z = cg.pos[i1 + 2] - cg.pos[i0 + 2];
      const e2x = cg.pos[i2] - cg.pos[i0], e2y = cg.pos[i2 + 1] - cg.pos[i0 + 1], e2z = cg.pos[i2 + 2] - cg.pos[i0 + 2];
      const dotN = (e1y * e2z - e1z * e2y) * cg.norm[i0] + (e1z * e2x - e1x * e2z) * cg.norm[i0 + 1] + (e1x * e2y - e1y * e2x) * cg.norm[i0 + 2];
      assert.ok(dotN > 0, `Code sign triangle ${t} has inverted winding (dotN=${dotN})`);
    }
    for (let q = 0; q < cg.quadCount; q++) {
      const uL = cg.uv[q * 8], vT = cg.uv[q * 8 + 1], uR = cg.uv[q * 8 + 4], vB = cg.uv[q * 8 + 3];
      assert.ok(uL >= 0 && uR <= 1 && uL < uR && vT >= 0 && vB <= 1 && vT < vB, `Code sign quad ${q} invalid UV`);
      // Flat roof quads (normal.y > 0.99) must keep all 4 corners strictly horizontal (no 0||1 up-vector tilt bug!)
      if (cg.norm[q * 12 + 1] > 0.99) {
        const y0 = cg.pos[q * 12 + 1];
        for (let k = 1; k < 4; k++) {
          assert.ok(Math.abs(cg.pos[q * 12 + k * 3 + 1] - y0) < 1e-3, `Flat roof code sign quad ${q} is tilted off horizontal`);
        }
      }
    }
  }
});

test('T40: MTA forecourt photo cutout geometry has real human scale, CCW winding & zero emissive', () => {
  const facadeSign = {
    id: 'facade_ne',
    center: [7.1817, 3.1926, -3.9717],
    normal: [0.677796, 0.0, -0.73525],
    up: [0.0, 1.0, 0.0],
    width: 15.6,
    height: 3.9,
  };
  const groundY = 0.71;
  const g = buildRteMtaFriendsGeometry(facadeSign, groundY, 350, 708);
  assert.ok(g && g.cutout && g.shadow);
  assert.ok(g.totalHeightM >= 2.85 && g.totalHeightM <= 3.05, `Expected 1.5x cutout height (~2.94 m), got ${g.totalHeightM}`);
  assert.ok(Math.abs(g.totalWidthM / g.totalHeightM - 350 / 708) < 1e-4, 'Aspect ratio must match source cutout 1:1');
  assert.equal(g.cutout.quadCount, 2);
  assert.equal(g.cutout.triCount, 4);
  for (let i = 0; i < g.cutout.col.length; i++) {
    assert.equal(g.cutout.col[i], 0, 'Photo cutout must have zero dusk emissive glow');
  }
  const checkCCW = (mesh, label) => {
    for (let t = 0; t < mesh.triCount; t++) {
      const i0 = mesh.idx[t * 3] * 3, i1 = mesh.idx[t * 3 + 1] * 3, i2 = mesh.idx[t * 3 + 2] * 3;
      const e1x = mesh.pos[i1] - mesh.pos[i0], e1y = mesh.pos[i1 + 1] - mesh.pos[i0 + 1], e1z = mesh.pos[i1 + 2] - mesh.pos[i0 + 2];
      const e2x = mesh.pos[i2] - mesh.pos[i0], e2y = mesh.pos[i2 + 1] - mesh.pos[i0 + 1], e2z = mesh.pos[i2 + 2] - mesh.pos[i0 + 2];
      const dotN = (e1y * e2z - e1z * e2y) * mesh.norm[i0] + (e1z * e2x - e1x * e2z) * mesh.norm[i0 + 1] + (e1x * e2y - e1y * e2x) * mesh.norm[i0 + 2];
      assert.ok(dotN > 0, `${label} tri ${t} inverted winding dotN=${dotN}`);
    }
  };
  checkCCW(g.cutout, 'friends_cutout');
  checkCCW(g.shadow, 'friends_shadow');
  // Front UVs non-mirrored (uL < uR), back UVs mirrored (uL > uR) so silhouette aligns pixel-for-pixel
  assert.ok(g.cutout.uv[0] < g.cutout.uv[4], 'Front face UV must not be mirrored');
  assert.ok(g.cutout.uv[8] > g.cutout.uv[12], 'Back face UV must be mirrored to match silhouette');
  const pngPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'maps', 'rte_kulliyesi', 'mta_friends_cutout.png');
  assert.ok(fs.existsSync(pngPath), 'maps/rte_kulliyesi/mta_friends_cutout.png must exist');
});

test('T41: M5 4-person meeting circle & SuperNova asphalt logo decal geometry, CCW winding & assets', () => {
  const m5Fac = {
    id: 'w1316170949_fac_1',
    center: [-91.3817, -10.6435, 544.5983],
    normal: [0.882991, 0.0, 0.46939],
  };
  const m = buildRteM5MeetingGeometry(m5Fac, (x, z) => -27.5 + (x + 71.6) * 0.02 + (z - 555.1) * 0.01);
  assert.ok(m && m.decal && Array.isArray(m.members) && m.members.length === 4);
  assert.ok(m.figSizeM >= 2.8 && m.figSizeM <= 3.1, `Expected full-body 1.5x figureSizeM ~2.95, got ${m.figSizeM}`);
  const checkCCW = (mesh, label) => {
    for (let t = 0; t < mesh.triCount; t++) {
      const i0 = mesh.idx[t * 3] * 3, i1 = mesh.idx[t * 3 + 1] * 3, i2 = mesh.idx[t * 3 + 2] * 3;
      const e1x = mesh.pos[i1] - mesh.pos[i0], e1y = mesh.pos[i1 + 1] - mesh.pos[i0 + 1], e1z = mesh.pos[i1 + 2] - mesh.pos[i0 + 2];
      const e2x = mesh.pos[i2] - mesh.pos[i0], e2y = mesh.pos[i2 + 1] - mesh.pos[i0 + 1], e2z = mesh.pos[i2 + 2] - mesh.pos[i0 + 2];
      const dotN = (e1y * e2z - e1z * e2y) * mesh.norm[i0] + (e1z * e2x - e1x * e2z) * mesh.norm[i0 + 1] + (e1x * e2y - e1y * e2x) * mesh.norm[i0 + 2];
      assert.ok(dotN > 0, `${label} tri ${t} inverted winding dotN=${dotN}`);
    }
  };
  checkCCW(m.decal, 'm5_logo_decal');
  assert.ok(m.decal.norm[1] > 0.95, 'SuperNova logo decal must face upward');
  for (let i = 0; i < 4; i++) {
    checkCCW(m.members[i].mesh, `m5_member_${i}`);
    checkCCW(m.members[i].shadow, `m5_shadow_${i}`);
    const d = Math.hypot(m.members[i].anchor[0] - m.center[0], m.members[i].anchor[2] - m.center[2]);
    assert.ok(Math.abs(d - m.ringRadiusM) < 1e-3, `Member ${i} must sit on meeting circle`);
  }
  const baseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'maps', 'rte_kulliyesi');
  assert.ok(fs.existsSync(path.join(baseDir, 'm5_meeting_atlas.png')));
  assert.ok(fs.existsSync(path.join(baseDir, 'supernova_logo_decal.png')));
});
