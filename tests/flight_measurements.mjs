// Run against either checkout: node tests/flight_measurements.mjs [path/to/sim_physics.js]
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function measureFlight(Sim) {
  const air = (config = {}, params = {}) => new Sim({
    north: -100, east: 0, up: 150, airspeedMs: 25, yawDeg: 0, pitchDeg: 0,
    rollDeg: 0, armed: true, modePos: 0, ...config
  }, params);
  const step = (sim, dt = 1/60) => { sim.step(dt); return sim.getState(); };
  const angle = deg => (deg + 540) % 360 - 180;
  const dt = 0.0001;
  // Four semi-implicit translation/rotation substeps starting at rest.
  const angleScale = 0.625 * dt ** 2;
  function pulse(control, value) {
    const sim = air();
    sim.setInput({[control]: value});
    const s = step(sim, dt);
    return {angle: control === 'yaw' ? angle(s.pose.yawDeg) : s.pose.pitchDeg,
      roll: s.pose.rollDeg, power: s.performance.specificExcessPowerMs};
  }
  function response(control) {
    const zero = pulse(control, 0).angle;
    return Array.from({length: 21}, (_, i) => Math.abs(pulse(control, i/20).angle - zero) / angleScale);
  }
  function windTunnel(alpha, beta = 0, params = {}) {
    const sim = air({airspeedMs: 0, yawDeg: 270 + beta, pitchDeg: alpha}, params);
    sim.setWind('crosswind');
    const s = step(sim, dt), p = sim.getAircraftParams();
    const qS = 0.5 * p.rho * 7 ** 2 * p.wingAreaM2;
    return {
      cd: -s.performance.specificExcessPowerMs * p.gravity * p.massKg / (qS * 7),
      cl: (s.velocity.verticalSpeedMs / dt + p.gravity) * p.massKg / qS,
      pitch: (s.pose.pitchDeg - alpha) / angleScale,
      yaw: angle(s.pose.yawDeg - 270 - beta) / angleScale,
    };
  }
  const dihedral = [15, 45, 70].map(vTailDihedralDeg => ({
    pitch: windTunnel(10, 0, {vTailDihedralDeg}).pitch,
    yaw: windTunnel(0, 10, {vTailDihedralDeg}).yaw,
  }));
  function maxPull(params) {
    const sim = air({}, params);
    sim.setInput({pitch: -1});
    let peak = 0;
    for (let i = 0; i < 120; i++) peak = Math.max(peak, step(sim).velocity.aoaDeg);
    return peak;
  }
  const spin = air({airspeedMs: 14, pitchDeg: 18, rollDeg: 5});
  spin.setInput({pitch: -1});
  let entry;
  for (let i = 0; i < 240; i++) {
    const s = step(spin);
    if (s.status.stalled && s.velocity.aoaDeg > 30 && Math.abs(s.pose.rollDeg) > 30) { entry = s; break; }
  }
  if (!entry) throw Error('No reproducible asymmetric stall entry');
  spin.setInput({roll: -Math.sign(entry.pose.rollDeg)});
  for (let i = 0; i < 30; i++) step(spin);
  const deep = spin.getState();
  const prop = air({airspeedMs: 40});
  prop.setInput({throttle: 0.15});
  for (let i = 0; i < 15; i++) step(prop, 0.01);
  const props = prop.getState();
  const wind = new Sim('airborne');
  wind.setWind('crosswind');
  const windPower = wind.getState().performance.specificExcessPowerMs;
  const nextPower = step(wind, 1e-7).performance.specificExcessPowerMs;
  const landing = air({north: -115, up: 1, airspeedMs: 17, pitchDeg: -3});
  let contact, stopDistance = null;
  for (let i = 0; i < 7200; i++) {
    const s = step(landing);
    if (s.status.crashed) break;
    if (s.status.landingEvent) contact ??= s.pose.north;
    if (contact !== undefined && s.velocity.groundspeedMs < 0.1) {
      stopDistance = s.pose.north - contact;
      break;
    }
  }
  return {
    pitch: response('pitch'), yaw: response('yaw'), rudderRoll: pulse('yaw', 0.5).roll / angleScale,
    deflectionPower: pulse('pitch', 1).power - pulse('pitch', 0).power, dihedral,
    thrust: props.surfaces.motor1ThrustN, rpm: props.surfaces.propRpm, speed: props.velocity.airspeedMs,
    cd: [45, 70, 88].map(a => windTunnel(a).cd),
    cl: [8, 9, 10].map(a => windTunnel(a, 0, {clAlpha: 3, stallAlphaDeg: 10, clMax: 1.28}).cl),
    maxAoA: [maxPull({}), maxPull({massKg: 30, wingAreaM2: 2, wingspanM: 3.5})],
    bankAtEntry: entry.pose.rollDeg, bankAfter: deep.pose.rollDeg, stillStalled: deep.status.stalled,
    initialG: Object.fromEntries(['airborne','los_fig8','stall_drill','approach','combat_lock'].map(
      name => [name, new Sim(name).getState().velocity.gForce])),
    approachVz: new Sim('approach').getState().velocity.verticalSpeedMs, windPower, nextPower, stopDistance,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const {VTailFlightSim} = await import(pathToFileURL(resolve(process.argv[2] || 'sim/sim_physics.js')));
  console.log(JSON.stringify(measureFlight(VTailFlightSim), null, 2));
}
