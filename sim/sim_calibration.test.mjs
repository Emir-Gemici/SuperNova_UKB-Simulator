import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAircraftParams, VTailFlightSim } from './sim_physics.js';
import { evalLiveRotorOperatingPoint } from './sim_realism.js';
import { fullPitchSpeed } from './sim_propulsion.js';
import { SessionRecorder, recomputeFlightSession } from './sim_session.js';
import {
  AIRFRAME_TEMPLATES,
  BATTERY_CHEMISTRIES,
  computeBatteryCellVoc,
  computeAirframeSummary,
  evaluatePowertrainLimits,
  solveBrushlessPropPoint,
} from './sim_airframe_calc.js';
import {
  CALIBRATION_LEVELS,
  DATA_PROVENANCE,
  benchCsvTemplate,
  calibratePropulsionFromReference,
  comparePropulsionReference,
  exportReferenceJson,
  normalizeReferenceDataset,
  parseReferenceCsv,
  parseReferenceJson,
  preparePropulsionCalibration,
  resolvePropulsionCalibration,
} from './sim_calibration.js';

const SUPERNOVA_CFG = {
  ...AIRFRAME_TEMPLATES.supernova.params,
  propulsionMode: 'hardware',
  aeroMode: 'auto',
};

function syntheticStand() {
  const voltage = 15.3;
  const cfg = { ...SUPERNOVA_CFG, motorNoLoadCurrentA: 1.8, airTempC: 19 };
  const rho = 96120 / (287.058 * (273.15 + cfg.airTempC));
  const rows = [40, 60, 80, 70].map((pct, i) => {
    const pt = solveBrushlessPropPoint(cfg, pct / 100, 0, rho, 1, {
      terminalVoltageV: voltage, allowBurst: true,
      ctScale: 1.09, cpScale: 1.04, effRmDeltaOhm: 0.007,
    });
    return {
      role: i === 3 ? 'holdout' : 'fit',
      packVoltageV: pt.packVoltageV, packCurrentA: pt.packCurrentA,
      rpm: pt.nRevS * 60, thrustN: pt.thrustPerMotorN, throttlePct: pct,
      ambientTempC: cfg.airTempC, ambientPressurePa: 96120,
    };
  });
  return {
    motorKv: cfg.motorKv, propDiameterIn: cfg.propDiameterIn, propPitchIn: cfg.propPitchInHw,
    propBlades: cfg.propBlades, noLoadCurrentA: cfg.motorNoLoadCurrentA, rows,
    dataSource: 'Synthetic software probe', provenance: DATA_PROVENANCE.MEASURED,
  };
}

test('Terminal voltage, pack current and measured P/T recover synthetic stand coefficients with no holdout leakage', () => {
  const ds = syntheticStand();
  const { summary, report } = preparePropulsionCalibration(SUPERNOVA_CFG, ds);
  assert.ok(Object.isFrozen(summary));
  assert.equal(report.pointCount, 3);
  assert.equal(report.holdout.pointCount, 1);
  assert.equal(summary.ctScale, 1.09);
  assert.equal(summary.cpScale, 1.04);
  assert.equal(summary.effRmDeltaOhm, 0.007);
  assert.equal(summary.holdoutMaePct, 0);
  assert.equal(summary.holdoutCurrentRmseA, 0);
  assert.ok(comparePropulsionReference(SUPERNOVA_CFG, ds).residuals.thrustMaePct > 1);
  const cfg = { ...SUPERNOVA_CFG, calibrationSummary: summary };
  assert.equal(comparePropulsionReference(cfg, ds).residuals.thrustMaePct, 0);
  ds.rows[3].thrustN += 1;
  const changed = preparePropulsionCalibration(cfg, ds);
  assert.deepEqual(changed.report.residuals, report.residuals);
  assert.equal(changed.summary.ctScale, summary.ctScale);
  assert.equal(changed.summary.holdoutBiasN, -1);
  assert.equal(changed.summary.holdoutRmseN, 1);
  ds.rows[3].thrustN *= 2;
  assert.throws(() => preparePropulsionCalibration(cfg, ds), /uyumu/);
});

test('Profile template has no synthetic observations and rejects mixed hardware or ambiguous current sources', () => {
  const csv = benchCsvTemplate(SUPERNOVA_CFG);
  assert.equal(parseReferenceCsv(csv), null);
  const rows = csv.trim().split('\r\n');
  const data = syntheticStand();
  for (let i = 1; i < rows.length; i++) {
    const r = data.rows[i - 1];
    rows[i] = rows[i].split(';').slice(0, 7).concat([
      r.throttlePct, r.packVoltageV, r.packCurrentA, r.rpm, r.thrustN, r.ambientTempC, r.ambientPressurePa, 24,
    ]).join(';');
  }
  assert.equal(preparePropulsionCalibration(SUPERNOVA_CFG, parseReferenceCsv(rows.join('\n'))).summary.fitCount, 3);
  rows[1] = rows[1].replace('900;', '800;');
  assert.throws(() => parseReferenceCsv(rows.join('\n')), /uyuşmuyor/);
  assert.throws(() => parseReferenceCsv('packCurrentA;currentA\n3;4'), /Yinelenen/);
  assert.throws(() => preparePropulsionCalibration(SUPERNOVA_CFG, { ...data, motorKv: 800 }), /eşleşmeli/);
  data.rows[3].role = 'fit';
  assert.throws(() => preparePropulsionCalibration(SUPERNOVA_CFG, data), /holdout/);
  data.rows[3].role = 'holdout';
  data.rows[3].throttlePct = 80;
  assert.throws(() => preparePropulsionCalibration(SUPERNOVA_CFG, data), /holdout/);
});

test('A fitted propeller has the same equilibrium in static and live solvers and expires on hardware changes', () => {
  const { summary } = preparePropulsionCalibration(SUPERNOVA_CFG, syntheticStand());
  const base = buildAircraftParams(SUPERNOVA_CFG);
  const p = buildAircraftParams({ calibrationSummary: summary }, base);
  assert.equal(p.motorRmOhm, base.motorRmOhm);
  assert.notEqual(p.maxThrustPerMotorN, base.maxThrustPerMotorN);
  assert.notEqual(fullPitchSpeed(base), fullPitchSpeed(p));
  const pt = solveBrushlessPropPoint(p, 0.7, 0, 1.17, 1, { terminalVoltageV: 15.2 });
  const live = evalLiveRotorOperatingPoint(p, 0.7, pt.nRevS, 0, 1.17, 1, { vocPackV: 15.2, rBattOhm: 0 });
  assert.ok(Math.abs(live.qMot - live.qProp) < 1e-7);
  assert.ok(Math.abs(live.thrustPerMotorN - pt.thrustPerMotorN) < 1e-7);
  assert.ok(Math.abs(live.packCurrentPerMotorA - pt.packCurrentA) < 1e-7);
  assert.deepEqual(buildAircraftParams({ massKg: 6 }, p).calibrationSummary, summary);
  for (const change of [{ propBlades: 3 }, { batteryCellsS: 6 }, { propulsionMode: 'manual' }, { calibrationSummary: null }]) {
    assert.equal(buildAircraftParams(change, p).calibrationSummary, null);
  }
  assert.equal(resolvePropulsionCalibration(p, { ...summary, cpScale: Infinity }), null);
  assert.equal(resolvePropulsionCalibration(p, { ...summary, effRmDeltaOhm: -2 }), null);
});

test('Session replays a calibration and its removal without retaining measurement rows', () => {
  const { summary } = preparePropulsionCalibration(SUPERNOVA_CFG, syntheticStand());
  const sim = new VTailFlightSim('approach', { ...SUPERNOVA_CFG, realismMode: 'pilot', calibrationSummary: summary });
  const rec = new SessionRecorder();
  rec.start({ preset: 'approach', resolvedParams: sim.getAircraftParams(), seeds: sim.getSeeds(), wind: sim.getWindConfig() });
  const input = { throttle: 0.57, roll: 0, pitch: 0, yaw: 0, armedSwitch: true, modePos: 2 };
  for (let t = 0; t < 90; t++) {
    if (t === 45) rec.recordParamsChange(t, sim.setAircraftParams({ calibrationSummary: null }));
    rec.recordInput(t, 'virtual', input);
    sim.setInput(input);
    sim.step(1 / 60);
  }
  rec.setTotalTicks(90);
  const json = JSON.stringify(rec.buildEnvelope({ debrief: sim.getDebrief(), samples: sim.getBlackbox() }));
  assert.ok(!json.includes('ambientPressurePa'));
  assert.ok(json.includes('"calibrationSummary":null'));
  const replay = recomputeFlightSession(json);
  assert.ok(sim.getBlackbox().length >= 10);
  assert.equal(JSON.stringify(replay.blackbox) === JSON.stringify(sim.getBlackbox()), true);
});

test('calibratePropulsionFromReference returns C_THEORETICAL fallback without dataset and preserves physicalRmOhm', () => {
  const res = calibratePropulsionFromReference(SUPERNOVA_CFG, null);
  assert.equal(res.level, CALIBRATION_LEVELS.THEORETICAL);
  assert.equal(res.provenance, DATA_PROVENANCE.PHYSICS_ESTIMATE);
  assert.equal(res.ctScale, 1.0);
  assert.equal(res.cpScale, 1.0);
  assert.equal(res.effRmDeltaOhm, 0.0);
  assert.equal(res.physicalRmOhm, SUPERNOVA_CFG.motorRmOhm);
  assert.equal(res.pointCount, 0);
});

test('CSV and JSON parsers handle Turkish headers, grams-force conversion, and round-trip serialization', () => {
  const csv = [
    'Gerilim;Gaz%;Akim;Devir;ItkiG;MotorSicakligi;TestSuresi',
    '15,4;50;14,2;5800;950;42;30',
    '15,2;75;28,5;7800;1750;56;30',
    '14,9;100;47,0;9400;2450;74;30',
  ].join('\n');
  const ds = parseReferenceCsv(csv, {
    motorBrand: 'SuperNovaBench',
    motorModel: '3115-900KV',
    propDiameterIn: 11,
    propPitchIn: 8.5,
    propBlades: 2,
    provenance: DATA_PROVENANCE.MEASURED,
  });
  assert.ok(ds);
  assert.equal(ds.rows.length, 3);
  assert.equal(ds.provenance, DATA_PROVENANCE.MEASURED);
  assert.ok(Math.abs(ds.rows[0].thrustN - 950 * 0.00980665) < 1e-4);

  const exported = exportReferenceJson(ds);
  const reloaded = parseReferenceJson(exported);
  assert.deepEqual(reloaded, ds);
  assert.equal(normalizeReferenceDataset({ rows: [] }), null);
});

test('Matching propeller dataset calibrates CT/CP cleanly to A_CALIBRATED without mutating physicalRmOhm', () => {
  const synthRows = [0.5, 0.75, 1.0].map(th => {
    const pt = solveBrushlessPropPoint(SUPERNOVA_CFG, th, 0, 1.225, 1, {
      cellVocV: 3.85,
      allowBurst: true,
      ctScale: 1.08,
      cpScale: 1.04,
    });
    return {
      voltageV: Number((3.85 * SUPERNOVA_CFG.batteryCellsS).toFixed(2)),
      throttlePct: Math.round(th * 100),
      currentA: Number(pt.currentPerMotorA.toFixed(2)),
      rpm: pt.rpm,
      thrustN: Number(pt.thrustPerMotorN.toFixed(3)),
      motorTempC: 60,
      ambientTempC: 25,
      testDurationS: 30,
    };
  });

  const cfgBefore = { ...SUPERNOVA_CFG };
  const cal = calibratePropulsionFromReference(SUPERNOVA_CFG, {
    motorModel: '3115 900KV',
    propDiameterIn: 11,
    propPitchIn: 8.5,
    propBlades: 2,
    provenance: DATA_PROVENANCE.MEASURED,
    rows: synthRows,
  });

  assert.equal(SUPERNOVA_CFG.motorRmOhm, cfgBefore.motorRmOhm);
  assert.equal(cal.level, CALIBRATION_LEVELS.CALIBRATED);
  assert.equal(cal.propMatched, true);
  assert.equal(cal.thermalCalibrated, true);
  assert.ok(Math.abs(cal.ctScale - 1.08) < 0.02, `Expected ctScale near 1.08, got ${cal.ctScale}`);
  assert.ok(cal.residuals.thrustMaePct <= 5, `Unexpected thrust MAE%: ${cal.residuals.thrustMaePct}`);
  assert.equal(cal.comparisons.length, 3);
});

test('Mismatched propeller dataset downgrades to B_HYBRID and blocks CT/CP extrapolation', () => {
  const cal = calibratePropulsionFromReference(SUPERNOVA_CFG, {
    propDiameterIn: 9,
    propPitchIn: 6,
    propBlades: 2,
    rows: [
      { voltageV: 15.4, throttlePct: 50, currentA: 12, rpm: 6200, thrustN: 7.5 },
      { voltageV: 15.2, throttlePct: 75, currentA: 24, rpm: 8400, thrustN: 14.0 },
      { voltageV: 14.9, throttlePct: 100, currentA: 39, rpm: 10200, thrustN: 20.0 },
    ],
  });
  assert.equal(cal.level, CALIBRATION_LEVELS.HYBRID);
  assert.equal(cal.propMatched, false);
  assert.equal(cal.ctScale, 1.0);
  assert.equal(cal.cpScale, 1.0);
  assert.ok(cal.warnings.some(w => w.includes('ekstrapolasyon')));
});

test('Battery chemistries and independent powertrain limitAudit flag ESC, motor, battery, PDB and BEC overloads', () => {
  for (const chem of Object.keys(BATTERY_CHEMISTRIES)) {
    const vLow = computeBatteryCellVoc(0.05, chem);
    const vHigh = computeBatteryCellVoc(1.0, chem);
    assert.ok(Number.isFinite(vLow) && Number.isFinite(vHigh) && vHigh > vLow);
  }

  const audit = evaluatePowertrainLimits(
    {
      motorCount: 2,
      batteryCellsS: 4,
      batteryCapacityMah: 4000,
      batteryContC: 15,
      batteryBurstC: 20,
      motorMaxCurrentA: 40,
      motorBurstCurrentA: 50,
      escMaxCurrentA: 45,
      pdbMaxCurrentA: 90,
      connectorMaxCurrentA: 60,
      cableMaxCurrentA: 80,
      becMaxCurrentA: 2.0,
      avionicsDrawA: 1.5,
      auxDrawA: 1.2,
    },
    { rawCurrentPerMotorA: 55, rawPackCurrentA: 112.7, packVoltageV: 14.8 }
  );
  assert.equal(audit.ok, false);
  const comps = new Set(audit.violations.map(v => v.component));
  for (const expected of ['motor', 'esc', 'battery', 'pdb', 'connector', 'cable', 'bec']) {
    assert.ok(comps.has(expected), `Missing violation for ${expected}`);
  }

  const summary = computeAirframeSummary(SUPERNOVA_CFG);
  assert.ok(summary.limitAudit && typeof summary.limitAudit.ok === 'boolean');
});
