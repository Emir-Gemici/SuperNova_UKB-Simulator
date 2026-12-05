import test from 'node:test';
import assert from 'node:assert/strict';
import { AIRFRAME_TEMPLATES } from './sim_airframe_calc.js';
import { VTailFlightSim } from './sim_physics.js';
import {
  VEHICLE_PROFILE_ID,
  ENGINE_VERSION,
  VALID_PROVENANCE_TAGS,
  VALID_VALIDATION_STATUSES,
  SUPERNOVA_PARAMETER_MANIFEST,
  SUPERNOVA_VV_STATUS,
  validateManifestCoverage,
  evaluateIsaAnalyticalVerification,
  evaluateAeroEquilibriumVerification,
  evaluateHoldoutPropulsionPoint,
} from './sim_vehicle_audit.js';

// ---------------------------------------------------------------------------
// 1. Manifest completeness & drift guard
// ---------------------------------------------------------------------------

test('[V&V] SuperNova parameter manifest covers all 35 nominal template keys + derived/model constants and guards drift', () => {
  assert.strictEqual(ENGINE_VERSION, 'v2.0');
  assert.strictEqual(VEHICLE_PROFILE_ID, 'supernova');

  const liveTemplate = AIRFRAME_TEMPLATES.supernova.params;
  const coverage = validateManifestCoverage(liveTemplate);
  assert.strictEqual(coverage.ok, true, `Manifest drift detected: ${JSON.stringify(coverage)}`);
  assert.strictEqual(coverage.templateKeyCount, 35);
  assert.ok(coverage.manifestEntryCount >= 60, `Expected >= 60 manifest entries, got ${coverage.manifestEntryCount}`);
  assert.deepStrictEqual(coverage.missingKeys, []);
  assert.deepStrictEqual(coverage.invalidEntries, []);
  assert.deepStrictEqual(coverage.valueMismatches, []);

  // Verify every manifest entry uses allowed provenance & validation tags (no fabricated physical validation)
  for (const [key, meta] of Object.entries(SUPERNOVA_PARAMETER_MANIFEST)) {
    assert.ok(VALID_PROVENANCE_TAGS.includes(meta.provenance), `Invalid provenance tag on ${key}: ${meta.provenance}`);
    assert.ok(
      VALID_VALIDATION_STATUSES.includes(meta.physicalValidationStatus),
      `Invalid physicalValidationStatus on ${key}: ${meta.physicalValidationStatus}`
    );
  }

  // Negative drift-detection check: modified value & unmapped key must both fail coverage
  const drifted = validateManifestCoverage({ ...liveTemplate, massKg: 6.25, undocumentedParam: 42 });
  assert.strictEqual(drifted.ok, false);
  assert.deepStrictEqual(drifted.missingKeys, ['undocumentedParam']);
  assert.strictEqual(drifted.valueMismatches.length, 1);
  assert.strictEqual(drifted.valueMismatches[0].key, 'massKg');
});

// ---------------------------------------------------------------------------
// 2. Open physical validation honesty guard
// ---------------------------------------------------------------------------

test('[V&V] Physical validation remains explicitly OPEN with required measurement packages & known discrepancies', () => {
  assert.strictEqual(SUPERNOVA_VV_STATUS.profileId, 'supernova');
  assert.strictEqual(SUPERNOVA_VV_STATUS.engineVersion, 'v2.0');
  assert.strictEqual(SUPERNOVA_VV_STATUS.softwareVerificationClosed, true);
  assert.strictEqual(SUPERNOVA_VV_STATUS.physicalValidationClosed, false);
  assert.ok(typeof SUPERNOVA_VV_STATUS.summary === 'string' && SUPERNOVA_VV_STATUS.summary.length > 40);

  assert.strictEqual(SUPERNOVA_VV_STATUS.requiredMeasurements.length, 3);
  assert.deepStrictEqual(
    SUPERNOVA_VV_STATUS.requiredMeasurements.map(m => m.id),
    ['airframe_mass_cg_geometry', 'static_propulsion_bench', 'civil_steady_glide_and_trim']
  );
  for (const pkg of SUPERNOVA_VV_STATUS.requiredMeasurements) {
    assert.ok(Array.isArray(pkg.fields) && pkg.fields.length >= 6, `${pkg.id}: missing measurement fields`);
    assert.ok(Array.isArray(pkg.metadataRequired) && pkg.metadataRequired.length >= 3, `${pkg.id}: missing metadataRequired`);
  }

  assert.ok(SUPERNOVA_VV_STATUS.knownDiscrepancies.length >= 3);
});

// ---------------------------------------------------------------------------
// 3. Analytical Verification 1 — ISA 1976 Troposphere
// ---------------------------------------------------------------------------

test('[V&V] Analytical 1 — ISA 1976 troposphere stays within 0.005% across 0..5000 m & hot/high 1800 m @ 35 C', () => {
  const isa = evaluateIsaAnalyticalVerification();
  assert.strictEqual(isa.ok, true, `ISA analytical check failed: ${JSON.stringify(isa)}`);
  assert.strictEqual(isa.results.length, 6);

  let worstP = isa.results[0];
  let worstRho = isa.results[0];
  let worstA = isa.results[0];
  for (const r of isa.results) {
    assert.strictEqual(r.pass, true, `ISA failed at h=${r.h}m, t=${r.tC}C: ${JSON.stringify(r)}`);
    assert.ok(r.relPressurePct <= 0.005, `relPressurePct=${r.relPressurePct} > 0.005% at h=${r.h}`);
    assert.ok(r.relDensityPct <= 0.005, `relDensityPct=${r.relDensityPct} > 0.005% at h=${r.h}`);
    assert.ok(r.relSoundPct <= 0.005, `relSoundPct=${r.relSoundPct} > 0.005% at h=${r.h}`);
    if (r.relPressurePct > worstP.relPressurePct) worstP = r;
    if (r.relDensityPct > worstRho.relDensityPct) worstRho = r;
    if (r.relSoundPct > worstA.relSoundPct) worstA = r;
  }

  const fmtSigned = (v, d) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
  console.log(
    `[V&V ISA 0..5000m] max|Δp/p|=${worstP.relPressurePct.toFixed(5)}% (${fmtSigned(worstP.pressureResidualPa, 3)} Pa @ ${worstP.h}m) | ` +
    `max|Δρ/ρ|=${worstRho.relDensityPct.toFixed(5)}% (${fmtSigned(worstRho.densityResidualKgM3, 6)} kg/m³ @ ${worstRho.h}m) | ` +
    `max|Δa/a|=${worstA.relSoundPct.toFixed(5)}% (${fmtSigned(worstA.soundResidualMs, 5)} m/s @ ${worstA.h}m)`
  );
});

// ---------------------------------------------------------------------------
// 4. Analytical Verification 2 — 1g Stall Speed, AR, MAC & Trim Polar
// ---------------------------------------------------------------------------

test('[V&V] Analytical 2 — 1g stall speed, AR, MAC & trim polar match analytical equations (direct template & browser default)', () => {
  const cases = [
    ['direct_template', {}],
    ['browser_default_25ms', { cruiseSpeedMs: 25 }],
  ];

  for (const [label, override] of cases) {
    const res = evaluateAeroEquilibriumVerification(override);
    assert.strictEqual(res.ok, true, `${label} aero equilibrium failed: ${JSON.stringify(res)}`);
    assert.ok(Math.abs(res.residuals.macM) <= 1e-4, `${label} mac residual=${res.residuals.macM}`);
    assert.ok(Math.abs(res.residuals.aspectRatio) <= 1e-4, `${label} AR residual=${res.residuals.aspectRatio}`);
    assert.ok(Math.abs(res.residuals.stallSpeed1gMs) <= 0.01, `${label} Vs1 residual=${res.residuals.stallSpeed1gMs}`);
    assert.ok(res.derived.ldTrim > 5 && res.derived.ldTrim < 25, `${label} unexpected L/D=${res.derived.ldTrim}`);

    console.log(
      `[V&V Aero ${label}] Vcruise=${res.derived.cruiseSpeedMs}m/s cd0=${res.derived.cd0} | ` +
      `ΔMAC=${res.residuals.macM.toExponential(2)}m ΔAR=${res.residuals.aspectRatio.toExponential(2)} ` +
      `ΔVs1=${res.residuals.stallSpeed1gMs >= 0 ? '+' : ''}${res.residuals.stallSpeed1gMs.toFixed(6)}m/s ` +
      `(Vs1=${res.derived.stallSpeed1gMs}m/s, CL_trim=${res.derived.clTrim.toFixed(4)}, L/D=${res.derived.ldTrim.toFixed(2)})`
    );
  }
});

// ---------------------------------------------------------------------------
// 5. Hold-Out Off-Design Operating Point (1800 m, 35 C, 22 m/s, th=0.75, 3.75 V/cell)
// ---------------------------------------------------------------------------

test('[V&V] Hold-out off-design propulsion point (1800 m, 35 C, 22 m/s, th=0.75, 3.75 V/cell) conserves electro-mechanical power & lapses thrust', () => {
  const holdout = evaluateHoldoutPropulsionPoint();
  assert.strictEqual(holdout.ok, true, `Hold-out propulsion failed: ${JSON.stringify(holdout)}`);
  assert.ok(Math.abs(holdout.residuals.shaftPowerW) <= 1e-3, `ΔP_shaft=${holdout.residuals.shaftPowerW}`);
  assert.ok(Math.abs(holdout.residuals.elecPowerW) <= 1e-3, `ΔP_elec=${holdout.residuals.elecPowerW}`);
  assert.ok(Math.abs(holdout.residuals.propEfficiency) <= 1e-6, `Δη=${holdout.residuals.propEfficiency}`);
  assert.ok(
    holdout.output.totalThrustN > 0 && holdout.output.totalThrustN < holdout.output.seaStaticTotalThrustN,
    `Expected hot/high cruise thrust (${holdout.output.totalThrustN} N) < sea-level static (${holdout.output.seaStaticTotalThrustN} N)`
  );

  console.log(
    `[V&V Hold-Out 1800m/35C/22ms/th0.75] rho=${holdout.operatingPoint.rho.toFixed(4)}kg/m³ ` +
    `rpm=${holdout.output.rpm} T=${holdout.output.totalThrustN.toFixed(3)}N (seaStatic=${holdout.output.seaStaticTotalThrustN.toFixed(3)}N) ` +
    `Vpack=${holdout.output.packVoltageV.toFixed(3)}V Ipack=${holdout.output.packCurrentA.toFixed(3)}A ` +
    `Pelec=${holdout.output.elecPowerW.toFixed(3)}W Pshaft=${holdout.output.shaftPowerW.toFixed(3)}W eta=${holdout.output.propEfficiency.toFixed(4)} | ` +
    `residuals: ΔPshaft=${holdout.residuals.shaftPowerW.toExponential(2)}W ΔPelec=${holdout.residuals.elecPowerW.toExponential(2)}W Δη=${holdout.residuals.propEfficiency.toExponential(2)}`
  );
});

// ---------------------------------------------------------------------------
// 6. Contact-free free-flight h, h/2, h/4 numerical convergence (1/30, 1/60, 1/120 s)
// ---------------------------------------------------------------------------

function runFreeFlightCruise({ realismMode, hz, durationS = 10, trimThrottle }) {
  const sim = new VTailFlightSim('airborne', {
    ...AIRFRAME_TEMPLATES.supernova.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
    realismMode,
    failuresEnabled: false,
  });
  sim.setWind({ preset: 'calm', speedMs: 0, dirDeg: 180, gustEnabled: false, shear: false, thermal: false });
  sim.reset('airborne');

  const dt = 1 / hz;
  const steps = Math.round(durationS * hz);
  const cmd = {
    roll: 0,
    pitch: 0,
    yaw: 0,
    throttle: trimThrottle,
    brake: 0,
    flapPos: 0,
    armedSwitch: true,
    modePos: 2, // SELF_LEVELLED
    failsafe: false,
    lostComms: false,
    pitchInverted: false,
  };

  let minAlt = Infinity;
  let anyGround = false;
  let anyCrash = false;

  for (let i = 0; i < steps; i++) {
    sim.setInput(cmd);
    sim.step(dt);
    const s = sim.getState();
    minAlt = Math.min(minAlt, s.pose.up);
    if (s.status.onGround) anyGround = true;
    if (s.status.crashed) anyCrash = true;
  }

  const finalState = sim.getState();
  return {
    hz,
    dt,
    steps,
    flightTimeS: finalState.status.flightTimeS,
    altM: finalState.pose.up,
    northM: finalState.pose.north,
    tasMs: finalState.velocity.airspeedMs,
    pitchDeg: finalState.pose.pitchDeg,
    rollDeg: finalState.pose.rollDeg,
    minAlt,
    anyGround,
    anyCrash,
  };
}

for (const realismMode of ['standard', 'pilot']) {
  test(`[V&V] Contact-free free-flight h, h/2, h/4 numerical convergence (${realismMode}: 1/30, 1/60, 1/120 s over 10 s)`, () => {
    const refSim = new VTailFlightSim('airborne', {
      ...AIRFRAME_TEMPLATES.supernova.params,
      propulsionMode: 'hardware',
      aeroMode: 'auto',
      realismMode,
      failuresEnabled: false,
    });
    const trimThrottle = refSim.getTrimThrottle();
    assert.ok(Number.isFinite(trimThrottle) && trimThrottle > 0.1 && trimThrottle < 0.95, `Invalid trimThrottle=${trimThrottle}`);

    const r30 = runFreeFlightCruise({ realismMode, hz: 30, trimThrottle });
    const r60 = runFreeFlightCruise({ realismMode, hz: 60, trimThrottle });
    const r120 = runFreeFlightCruise({ realismMode, hz: 120, trimThrottle });

    for (const r of [r30, r60, r120]) {
      assert.strictEqual(r.anyGround, false, `${realismMode}/${r.hz}Hz unexpectedly touched ground (minAlt=${r.minAlt})`);
      assert.strictEqual(r.anyCrash, false, `${realismMode}/${r.hz}Hz unexpectedly crashed`);
      assert.ok(r.minAlt > 5, `${realismMode}/${r.hz}Hz dropped too close to ground: minAlt=${r.minAlt}`);
      assert.ok(Number.isFinite(r.altM) && Number.isFinite(r.tasMs) && Number.isFinite(r.northM) && Number.isFinite(r.pitchDeg));
      assert.ok(Math.abs(r.flightTimeS - 10) < 1e-9, `${realismMode}/${r.hz}Hz flightTimeS=${r.flightTimeS}`);
    }

    const dAltCoarse = Math.abs(r30.altM - r60.altM);
    const dAltFine = Math.abs(r60.altM - r120.altM);
    const dTasCoarse = Math.abs(r30.tasMs - r60.tasMs);
    const dTasFine = Math.abs(r60.tasMs - r120.tasMs);

    assert.ok(dAltFine < 0.05, `${realismMode} |alt(h/2) - alt(h/4)|=${dAltFine} m >= 0.05 m`);
    assert.ok(dTasFine < 0.05, `${realismMode} |tas(h/2) - tas(h/4)|=${dTasFine} m/s >= 0.05 m/s`);

    console.log(
      `[V&V Free-Flight ${realismMode}] th=${trimThrottle.toFixed(4)} | ` +
      `alt(30/60/120)=[${r30.altM.toFixed(6)}, ${r60.altM.toFixed(6)}, ${r120.altM.toFixed(6)}]m ` +
      `(|Δ30-60|=${(dAltCoarse * 1000).toFixed(3)}mm, |Δ60-120|=${(dAltFine * 1000).toFixed(3)}mm) | ` +
      `tas(30/60/120)=[${r30.tasMs.toFixed(6)}, ${r60.tasMs.toFixed(6)}, ${r120.tasMs.toFixed(6)}]m/s ` +
      `(|Δ30-60|=${(dTasCoarse * 1000).toFixed(3)}mm/s, |Δ60-120|=${(dTasFine * 1000).toFixed(3)}mm/s)`
    );
  });
}
