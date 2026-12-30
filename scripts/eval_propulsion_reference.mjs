/** Offline validation. No input uses or changes a simulator profile. */
import { readFileSync } from 'node:fs';
import { AIRFRAME_TEMPLATES } from '../sim/sim_airframe_calc.js';
import {
  comparePropulsionReference, parseReferenceCsv, parseReferenceJson, preparePropulsionCalibration,
} from '../sim/sim_calibration.js';

// METAK B3115 900KV, 3115verileri.png. Each row is gas %, V, A, W, gf.
// No RPM, PWM curve or air density are supplied. The two motor temperatures
// are not ambient air temperatures. Do not use these tables for a 4S 11×8.5 fit.
const tables = [
  [9, [
    [50, 25.2, 6.6, 166, 868], [60, 25.1, 10.2, 255, 1240], [70, 25.1, 17.5, 437, 1865],
    [80, 24.9, 25.8, 642, 2388], [90, 24.8, 33.1, 820, 2796], [100, 24.8, 40.5, 1005, 3218],
  ]],
  [10, [
    [50, 25.2, 19.9, 501, 2288], [60, 25.0, 25.2, 630, 2656], [70, 24.9, 30.1, 749, 2966],
    [80, 24.9, 49.6, 1236, 3610], [90, 24.8, 57.7, 1431, 3922], [100, 24.8, 66.6, 1652, 4213],
  ]],
];

const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith('--'));
if (file) {
  const text = readFileSync(file, 'utf8').trim();
  const data = text.startsWith('{') ? parseReferenceJson(text) : parseReferenceCsv(text);
  const cfg = AIRFRAME_TEMPLATES.supernova.params;
  const { report, summary } = preparePropulsionCalibration(cfg, data);
  const baseline = comparePropulsionReference(cfg, { ...data, rows: data.rows.filter(r => r.role === 'holdout') });
  console.log(JSON.stringify({ baselineHoldout: baseline, summary, report }, null, 2));
} else {
  const results = tables.map(([propDiameterIn, rows]) => {
    const cfg = {
      batteryCellsS: 6, escMaxCurrentA: 80, motorKv: 900, motorRmOhm: 0.048,
      motorNoLoadCurrentA: 1.8, propDiameterIn, propPitchInHw: 4.5, propBlades: 2,
      airTempC: 15, rho: 1.225,
    };
    const ref = {
      dataSource: '3115verileri.png',
      rows: rows.map(([throttlePct, packVoltageV, packCurrentA, elecPowerW, thrustG]) =>
        ({ throttlePct, packVoltageV, packCurrentA, elecPowerW, thrustG })),
    };
    return { source: ref.dataSource, cfg, ...comparePropulsionReference(cfg, ref) };
  });
  if (args.includes('--json')) console.log(JSON.stringify(results, null, 2));
  else {
    console.log('METAK B3115 900KV | 3115verileri.png | Statik karşılaştırma');
    console.log('Varsayımlar  6S, 2 pal, 1.225 kg/m³, gaz = PWM, yük altında V ve paket akımı');
    console.table(results.map(({ cfg, pointCount, residuals }) =>
      ({ prop: cfg.propDiameterIn + 'x4.5', pointCount, ...residuals })));
  }
}
