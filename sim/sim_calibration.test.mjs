import test from 'node:test';
import assert from 'node:assert/strict';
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
  calibratePropulsionFromReference,
  exportReferenceJson,
  normalizeReferenceDataset,
  parseReferenceCsv,
  parseReferenceJson,
} from './sim_calibration.js';

const SUPERNOVA_CFG = {
  ...AIRFRAME_TEMPLATES.supernova.params,
  propulsionMode: 'hardware',
  aeroMode: 'auto',
};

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
