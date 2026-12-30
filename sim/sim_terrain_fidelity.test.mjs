import test from 'node:test';
import assert from 'node:assert/strict';
import { VTailFlightSim } from './sim_physics.js';
import { AIRFRAME_TEMPLATES } from './sim_airframe_calc.js';
import { evaluateLandingGear, sampleGearTerrain } from './sim_gear.js';
import { sampleRteTerrainHeight } from './sim_airfield.js';
import { createRteTerrainContextFromData } from './sim_session.js';
import { CAMPUS_TOUR_SECONDS, campusTourInput } from './sim_controls.js';
import { FIXED_PHYSICS_DT, FIXED_PHYSICS_HZ } from './sim_clock.js';

const profile = {
  ...AIRFRAME_TEMPLATES.supernova.params, realismMode: 'pilot',
  aeroMode: 'auto', propulsionMode: 'hardware', failuresEnabled: false,
};
const level = { forward: [1, 0, 0], right: [0, 1, 0], down: [0, 0, 1] };
const close = (a, b, tol = 1e-8) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b} ±${tol}`);
const plane = (north, east) => ({
  getTerrainHeight: (x, z) => -north * z + east * x,
  takeoffPad: { x: 0, z: 0, headingDeg: 0 },
  checkBuildingCollision: () => null, ignoreDefaultBuildings: true,
});

function structureContext(buildings, obstacles) {
  return createRteTerrainContextFromData({
    meta: { gridWidth: 2, gridHeight: 2, boundsLocalM: {xMin: -32, xMax: 32, zMin: -32, zMax: 32} },
    heights: new Float32Array(4),
    colliders: {
      cellSizeM: 32, buildings, grid: { '0,-1': buildings.map((_, i) => i) },
      obstacles, obstacleGrid: { '0,-1': obstacles.map((_, i) => i) },
    },
  });
}

test('Offline virtual pilot completes a minute of simulated flight with bounded sticks and no pose overrides', () => {
  const sim = new VTailFlightSim('airborne', profile);
  sim.setTerrainContext({ ...plane(0, 0), originElevM: 96.916 });
  sim.reset('airborne');
  let s = sim.getState(), maxBank = 0;
  for (let tick = 0; tick < CAMPUS_TOUR_SECONDS * FIXED_PHYSICS_HZ; tick++) {
    const input = campusTourInput(s);
    assert.ok(Math.abs(input.roll) <= 1 && Math.abs(input.pitch) <= 1);
    assert.ok(input.throttle >= 0 && input.throttle <= 1);
    sim.setInput(input);
    sim.step(FIXED_PHYSICS_DT);
    s = sim.getState();
    maxBank = Math.max(maxBank, Math.abs(s.pose.rollDeg));
    assert.ok(!s.status.crashed && !s.status.stalled);
    assert.ok(s.pose.agl > 45 && s.pose.agl < 100);
    assert.ok(s.velocity.airspeedMs > 18 && s.velocity.airspeedMs < 32);
  }
  close(s.status.flightTimeS, CAMPUS_TOUR_SECONDS, 1e-6);
  assert.ok(maxBank > 18 && maxBank < 38);
  assert.ok(s.propulsion.batteryRemainingPct < 100);
  assert.equal(campusTourInput({ ...s, status: { ...s.status, crashed: true } }).armedSwitch, false);
});

test('Swept mid-panel contact accounts for dihedral, sweep and a broken wing, even between substep endpoints', () => {
  const sim = new VTailFlightSim('runway', { ...profile, wingSweepDeg: 20 });
  const p = sim.getAircraftParams();
  const x = 0.56 * Math.cos(15 * Math.PI / 180);
  const setback = x * Math.tan(20 * Math.PI / 180);
  const ctx = structureContext([], [{ id: 0, name: 'Direk', x, z: -5, radiusM: 0.005, minY: 10.28, maxY: 11 }]);
  const query = ctx.checkBuildingCollision;
  let calls = 0;
  ctx.checkBuildingCollision = (...args) => { calls++; return query(...args); };
  sim.setTerrainContext(ctx);
  const probe = up => sim._checkTerrainBuilding([4, 0, -up], [7, 0, -up], level, level, p);
  assert.equal(probe(50), null);
  assert.equal(calls, 0, 'No point queries high above an obstacle');
  const hit = probe(10);
  assert.equal(hit.buildingId, 0);
  close(hit.east, x);
  close(hit.up, 10 + 0.04 + 0.56 * Math.sin(15 * Math.PI / 180));
  close(hit.fraction, (1 + setback - 0.155) / 3, 0.0001);
  sim._damage.wingR = 'broken';
  assert.equal(probe(10), null);
});

test('A conservative roof query includes the gable ridge, while narrow phase clears the eave and courtyard', () => {
  const rect = (lo, hi) => [[lo, -lo], [lo, -hi], [hi, -hi], [hi, -lo]];
  const ctx = structureContext([{
    id: 'roof', skirtY: -1, roofY: 3, minX: 0, maxX: 8, minZ: -8, maxZ: 0,
    outer: rect(0, 8), inners: [rect(3, 5)],
    gable: {cx: 4, cz: -4, vx: 1, vz: 0, halfV: 4, ridgeY: 6, eaveY: 3},
  }], []);
  assert.equal(ctx.mayHitStructure(2, 6, -1, 2), true);
  assert.equal(ctx.checkBuildingCollision(4, 5.99, -1, 0), ctx.checkBuildingCollision(4, 3, -1, 0));
  assert.equal(ctx.checkBuildingCollision(4, 5.99, -1, 0).id, 'roof');
  assert.equal(ctx.checkBuildingCollision(1, 5.99, -1, 0.15), null);
  assert.equal(ctx.checkBuildingCollision(4, 2, -4, 0.15), null);
});

test('The four DEM samples give the height and both signed N/E derivatives, including edge cells', () => {
  const meta = { gridWidth: 2, gridHeight: 2, boundsLocalM: { xMin: 0, xMax: 4, zMin: 0, zMax: 2 } };
  const heights = new Float32Array([0, 4, 4, 16]); // h = x + 2z + xz
  const slope = {};
  close(sampleRteTerrainHeight(meta, heights, 1, 1.5, slope), 5.5);
  close(slope.north, -3);
  close(slope.east, 2.5);
  close(sampleRteTerrainHeight(meta, heights, 4, 2, slope), 16);
  close(slope.east, 3);
  close(slope.north, -6);
  close(sampleRteTerrainHeight(meta, heights, 6, 1, slope), 10);
  close(slope.east, 0);
  close(slope.north, -6);
});

test('Pilot air density, corrected TAS stall threshold and blackbox CAS use a fixed altitude datum', () => {
  function state(ground, localUp, originElevM, overrides = {}) {
    const sim = new VTailFlightSim('runway', { ...profile, ...overrides });
    const meta = { originElevM, gridWidth: 2, gridHeight: 2,
      boundsLocalM: { xMin: -100, xMax: 100, zMin: -100, zMax: 100 } };
    sim.setTerrainContext(createRteTerrainContextFromData({meta, heights: new Float32Array(4).fill(ground)}));
    sim.reset({north: 0, east: 0, up: localUp, airspeedMs: 25, pitchDeg: 4});
    return { ...sim.getState(), row: sim.getBlackbox()[0] };
  }
  const valley = state(-75, 900, 100);
  const hill = state(700, 900, 100);
  const shifted = state(-150, -100, 1100);
  const sea = state(-25, 0, 0);
  for (const s of [valley, hill, shifted]) {
    close(s.aero.airDensityKgM3, 1.11164, 0.00006);
    close(s.aero.airTempC, 8.5);
    close(s.aero.dynamicPressurePa, 0.5 * 625 * s.aero.airDensityKgM3);
    close(s.row.altitudeMslM, 1000);
    close(s.row.casMs, valley.row.casMs);
    close(s.row.airDensityKgM3, s.aero.airDensityKgM3);
    close(s.status.stallSpeed1gMs ** 2 * s.aero.airDensityKgM3,
      sea.status.stallSpeed1gMs ** 2 * sea.aero.airDensityKgM3);
  }
  assert.ok(sea.row.casMs > hill.row.casMs);
  assert.equal(shifted.row.aglM, 50);
  assert.equal(shifted.row.altitudeM, -100);
  assert.notEqual(hill.pose.agl, valley.pose.agl);
  close(state(-25, 0, 100, {fieldElevationM: 1800}).aero.airDensityKgM3,
    state(-25, 0, 0, {fieldElevationM: 1800}).aero.airDensityKgM3);
  close(state(-25, 0, 100, {aeroMode: 'manual', rho: 1.12}).aero.airDensityKgM3, 1.12);
});

test('Strut loads use each wheel height, normal closing speed and dissipative tangent forces', () => {
  const params = new VTailFlightSim('runway', profile).getAircraftParams();
  const posNed = [0, 0, -params.gearHeightM];
  const ctx = {
    params, posNed, axes: level, omegaBody: [0,0,0], euler: {yawDeg:0, pitchDeg:0, rollDeg:0},
    fExtNed: [0,0,0], ctrl: {throttleOut: 0.5, uRud: 0}, brakeInput: 0, armed: true,
    fcState: 1, waitingState: 5, onRunway: true, landingEvent: null, flightTimeS: 0, airspeed: 10,
    dtSub: 1 / 240, pilotRealism: true,
  };
  const side = sampleGearTerrain(params, posNed, level, plane(0, 0.1));
  close(side.wheels[1].clearance, 0.022);
  close(side.wheels[2].clearance, -0.022);
  const load = evaluateLandingGear({...ctx, terrainContact: side, velNed: [0,0,0]});
  assert.ok(load.tauGearBody[0] < 0, 'raised right wheel lifts the right wing');
  close(load.fGearNed[1] / load.fGearNed[2], 0.1);
  const slope = sampleGearTerrain(params, posNed, level, plane(0.1, 0));
  const evalAt = velNed => evaluateLandingGear({...ctx, terrainContact: slope, velNed});
  const tangent = evalAt([10, 0, -1]);
  close(tangent.totalNormalUp, evalAt([0,0,0]).totalNormalUp);
  assert.ok(tangent.totalNormalUp < evalAt([10,0,0]).totalNormalUp);
  assert.ok(10 * tangent.fGearNed[0] - tangent.fGearNed[2] < 0, 'rolling resistance dissipates energy');
  assert.equal(evalAt([0,0,-10]).anyContact, false, 'unloaded strut cannot pull the aircraft down');
  for (const [gearType, count] of [['taildragger', 3], ['belly_handlaunch', 4]]) {
    const layout = sampleGearTerrain({...params, gearType}, posNed, level, plane(0.1, 0));
    assert.equal(layout.wheels.length, count);
    assert.ok(layout.wheels[0].clearance < layout.wheels.at(-1).clearance);
  }
});

test('Pilot aircraft settles across the slope with bounded suspension travel and no sustained drift', () => {
  for (const sign of [-1, 1]) {
    const sim = new VTailFlightSim('runway', profile);
    sim.setTerrainContext(plane(0.05, sign * 0.03));
    sim.reset('runway');
    for (let i = 0; i < 240; i++) sim.step(1 / 60);
    const s = sim.getState();
    assert.ok(s.status.onGround && !s.status.crashed);
    assert.ok(s.status.gearClearanceM < 0 && s.status.gearClearanceM > -0.04);
    close(s.pose.pitchDeg, Math.atan(0.05) * 180 / Math.PI, 0.5);
    close(s.pose.rollDeg, -sign * Math.atan(0.03) * 180 / Math.PI, 0.5);
    close(s.velocity.groundspeedMs, 0, 0.001);
    close(s.velocity.gForce, 1, 0.01);
  }
});
