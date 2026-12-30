/**
 * General-Purpose Motor/Propeller Reference Data Calibration & Data Provenance Module
 * Pure ES Module — zero DOM / browser dependencies, zero external URLs.
 *
 * Supports three explicit model levels:
 *   - A_CALIBRATED: Experimental/manufacturer data matches active propeller with valid residuals
 *   - B_HYBRID:     Partial reference data (missing columns or prop mismatch) completed by physics estimates
 *   - C_THEORETICAL: No reference dataset; first-principles physics solver runs without blocking
 */

import {
  evalPropAerodynamics, motorNoLoadCurrentA, solveBrushlessPropPoint, staticPackResistanceOhm,
} from './sim_airframe_calc.js';

export const DATA_PROVENANCE = Object.freeze({
  MEASURED: 'MEASURED',
  MANUFACTURER_REFERENCE: 'MANUFACTURER_REFERENCE',
  CALIBRATED: 'CALIBRATED',
  PHYSICS_ESTIMATE: 'PHYSICS_ESTIMATE',
  DEFAULT: 'DEFAULT',
  MANUAL_OVERRIDE: 'MANUAL_OVERRIDE',
});

export const PROVENANCE_LABELS_TR = Object.freeze({
  MEASURED: 'Ölçülmüş',
  MANUFACTURER_REFERENCE: 'Üretici Referansı',
  CALIBRATED: 'Kalibre Edilmiş',
  PHYSICS_ESTIMATE: 'Fizik Tahmini',
  DEFAULT: 'Varsayılan',
  MANUAL_OVERRIDE: 'Manuel Geçersiz Kılma',
});

export const CALIBRATION_LEVELS = Object.freeze({
  CALIBRATED: 'A_CALIBRATED',
  HYBRID: 'B_HYBRID',
  THEORETICAL: 'C_THEORETICAL',
});

export const CALIBRATION_LEVEL_LABELS_TR = Object.freeze({
  A_CALIBRATED: 'A — Referans Kalibrasyonlu Model',
  B_HYBRID: 'B — Hibrit Model (Kısmi Referans + Fizik Tahmini)',
  C_THEORETICAL: 'C — Teorik Fizik Modeli (Referans Veri Yok)',
});

export const REFERENCE_COLUMNS = Object.freeze([
  'voltageV',
  'throttlePct',
  'currentA',
  'rpm',
  'thrustN',
  'elecPowerW',
  'shaftTorqueNm',
  'shaftPowerW',
  'motorEfficiencyPct',
  'motorTempC',
  'ambientTempC',
  'ambientPressurePa',
  'cellTempC',
  'testDurationS',
]);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function cleanStr(v, maxLen = 80) {
  if (typeof v !== 'string') return '';
  return v.replace(/[<>]/g, '').trim().slice(0, maxLen);
}

function detectCsvDelimiter(text) {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\r' || ch === '\n') break;
      if (ch === ',') commas++;
      else if (ch === ';') semis++;
    }
  }
  return semis > 0 && semis >= commas ? ';' : ',';
}

function splitCsvLines(text) {
  const delimiter = detectCsvDelimiter(text);
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

function normalizeHeader(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[ıİ]/g, 'i')
    .replace(/[ğĞ]/g, 'g')
    .replace(/[üÜ]/g, 'u')
    .replace(/[şŞ]/g, 's')
    .replace(/[öÖ]/g, 'o')
    .replace(/[çÇ]/g, 'c')
    .replace(/[^a-z0-9%]/g, '');
}

function matchColumn(headerRaw) {
  const h = normalizeHeader(headerRaw);
  if (!h) return null;
  if (h === 'packvoltagev') return { key: 'voltageV', scale: 1, kind: 'voltageKind', value: 'terminal' };
  if (h === 'packcurrenta') return { key: 'currentA', scale: 1, kind: 'currentKind', value: 'pack' };
  if (h === 'ambientpressurepa') return { key: 'ambientPressurePa', scale: 1 };
  if (h === 'celltempc') return { key: 'cellTempC', scale: 1 };
  if (/^(voltage|voltagev|volt|v|gerilim|testvoltage|testgerilimi|packv)$/.test(h)) return { key: 'voltageV', scale: 1 };
  if (/^(throttle|throttlepct|gaz|gaz%|duty|pwm%)$/.test(h)) return { key: 'throttlePct', scale: 1 };
  if (/^(current|currenta|amps|amp|akim|dcakim|dccurrent|i)$/.test(h)) return { key: 'currentA', scale: 1 };
  if (/^(rpm|devir|speedrpm|motorrpm)$/.test(h)) return { key: 'rpm', scale: 1 };
  if (/^(thrustn|itkin|staticthrustn|forcen)$/.test(h)) return { key: 'thrustN', scale: 1 };
  if (/^(thrustg|thrustgf|itkig|itkigf|pullg|grams|g)$/.test(h)) return { key: 'thrustN', scale: 0.00980665 };
  if (/^(thrustkg|thrustkgf|itkikg|itkikgf|kgf)$/.test(h)) return { key: 'thrustN', scale: 9.80665 };
  if (/^(thrust|itki|staticthrust)$/.test(h)) return { key: 'thrustAuto', scale: 1 };
  if (/^(elecpowerw|powerw|inputpowerw|gucw|elektrikselguc|watts|w)$/.test(h)) return { key: 'elecPowerW', scale: 1 };
  if (/^(shafttorquenm|torquenm|torknm|torque|tork)$/.test(h)) return { key: 'shaftTorqueNm', scale: 1 };
  if (/^(shaftpowerw|mechpowerw|saftgucu|shaftpower)$/.test(h)) return { key: 'shaftPowerW', scale: 1 };
  if (/^(motorefficiencypct|efficiency|eff|verim|verimlilik|motorefficiency)$/.test(h)) return { key: 'motorEfficiencyPct', scale: 1 };
  if (/^(motortempc|motortemp|tempc|sicaklik|motorsicakligi)$/.test(h)) return { key: 'motorTempC', scale: 1 };
  if (/^(ambienttempc|ambienttemp|ortamsicakligi|airtempc)$/.test(h)) return { key: 'ambientTempC', scale: 1 };
  if (/^(testdurations|durations|duration|sure|testsuresi|times)$/.test(h)) return { key: 'testDurationS', scale: 1 };
  // Optional per-row metadata columns
  if (/^(motorbrand|brand|marka)$/.test(h)) return { meta: 'motorBrand' };
  if (/^(motormodel|model)$/.test(h)) return { meta: 'motorModel' };
  if (/^(motorkv|kv)$/.test(h)) return { meta: 'motorKv', num: true };
  if (/^(physicalrmohm|rmohm|windingrm|sargidirenci|rm)$/.test(h)) return { meta: 'physicalRmOhm', num: true };
  if (/^(noloadcurrenta|i0|bostaakim)$/.test(h)) return { meta: 'noLoadCurrentA', num: true };
  if (/^(propmodel|pervanemodel|prop)$/.test(h)) return { meta: 'propModel' };
  if (/^(propdiameterin|diameterin|pervanecapi)$/.test(h)) return { meta: 'propDiameterIn', num: true };
  if (/^(proppitchin|pitchin|pervanehatvesi)$/.test(h)) return { meta: 'propPitchIn', num: true };
  if (/^(propblades|blades|palsayisi)$/.test(h)) return { meta: 'propBlades', num: true };
  if (/^(datasource|source|verikaynagi)$/.test(h)) return { meta: 'dataSource' };
  if (h === 'currentkind' || h === 'voltagekind' || h === 'provenance') {
    return { meta: { currentkind: 'currentKind', voltagekind: 'voltageKind', provenance: 'provenance' }[h] };
  }
  if (h === 'airdensitykgm3') return { meta: 'airDensityKgM3', num: true };
  if (h === 'role') return { role: true };
  return null;
}

export function normalizeReferenceDataset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rowsIn = Array.isArray(raw.rows) ? raw.rows : [];
  const packV = rowsIn.some(row => row?.packVoltageV !== undefined);
  const packA = rowsIn.some(row => row?.packCurrentA !== undefined);
  if ((packV && (raw.voltageKind && raw.voltageKind !== 'terminal' || rowsIn.some(row => row?.voltageV !== undefined))) ||
      (packA && (raw.currentKind && raw.currentKind !== 'pack' || rowsIn.some(row => row?.currentA !== undefined)))) {
    throw new Error('Aynı dosyada farklı gerilim veya akım tanımları kullanılamaz');
  }
  const rows = [];
  for (const r of rowsIn) {
    if (!r || typeof r !== 'object') continue;
    const clean = {};
    if (r.role !== undefined) {
      if (r.role !== 'fit' && r.role !== 'holdout') throw new Error('Geçersiz ölçüm grubu');
      clean.role = r.role;
    }
    let hasAnyNumeric = false;
    for (const col of REFERENCE_COLUMNS) {
      let val = finiteOrNull(r[col]);
      if (col === 'voltageV' && packV) val = finiteOrNull(r.packVoltageV);
      if (col === 'currentA' && packA) val = finiteOrNull(r.packCurrentA);
      if (col === 'thrustN' && val === null) {
        const g = finiteOrNull(r.thrustG ?? r.thrustGf);
        const kgf = finiteOrNull(r.thrustKgf);
        if (g !== null) val = g * 0.00980665;
        else if (kgf !== null) val = kgf * 9.80665;
      }
      if (val !== null) {
        clean[col] = val;
        hasAnyNumeric = true;
      }
    }
    if (hasAnyNumeric) rows.push(clean);
  }
  if (!rows.length) return null;

  const prov = raw.provenance === DATA_PROVENANCE.MEASURED || raw.provenance === DATA_PROVENANCE.MANUFACTURER_REFERENCE
    ? raw.provenance
    : DATA_PROVENANCE.MANUFACTURER_REFERENCE;

  return {
    version: 1,
    motorBrand: cleanStr(raw.motorBrand),
    motorModel: cleanStr(raw.motorModel),
    motorKv: finiteOrNull(raw.motorKv),
    physicalRmOhm: finiteOrNull(raw.physicalRmOhm),
    noLoadCurrentA: finiteOrNull(raw.noLoadCurrentA),
    propModel: cleanStr(raw.propModel),
    propDiameterIn: finiteOrNull(raw.propDiameterIn),
    propPitchIn: finiteOrNull(raw.propPitchIn),
    propBlades: finiteOrNull(raw.propBlades),
    ambientTempC: finiteOrNull(raw.ambientTempC),
    airDensityKgM3: finiteOrNull(raw.airDensityKgM3),
    voltageKind: packV || raw.voltageKind === 'terminal' ? 'terminal' : 'openCircuit',
    currentKind: packA || raw.currentKind === 'pack' ? 'pack' : 'motor',
    dataSource: cleanStr(raw.dataSource, 120),
    provenance: prov,
    rows,
  };
}

export function parseReferenceCsv(csvText, metaDefaults = {}) {
  if (typeof csvText !== 'string' || !csvText.trim()) return null;
  const grid = splitCsvLines(csvText);
  if (grid.length < 2) return null;
  const headers = grid[0].map(matchColumn);
  const meta = { ...metaDefaults };
  const seen = new Set();
  for (const col of headers) {
    if (!col) continue;
    const key = col.key || col.meta || 'role';
    if (seen.has(key)) throw new Error('Yinelenen ölçüm sütunu');
    seen.add(key);
    if (col.kind) meta[col.kind] = col.value;
  }
  const rows = [];
  let maxAutoThrust = 0;

  for (let i = 1; i < grid.length; i++) {
    const rawRow = grid[i];
    const obj = {};
    let any = false;
    for (let j = 0; j < headers.length; j++) {
      const m = headers[j];
      if (!m) continue;
      const cell = (rawRow[j] ?? '').trim();
      if (!cell) continue;
      if (m.role) {
        obj.role = cell.toLowerCase();
        continue;
      }
      if (m.meta) {
        const value = m.num ? finiteOrNull(cell) : cleanStr(cell, 120);
        if (meta[m.meta] === undefined || meta[m.meta] === null || meta[m.meta] === '') {
          meta[m.meta] = value;
        } else if (meta[m.meta] !== value) {
          throw new Error('Ölçüm satırlarının donanım ve kaynak alanları uyuşmuyor');
        }
        continue;
      }
      const num = finiteOrNull(cell);
      if (num === null) continue;
      if (m.key === 'thrustAuto') {
        obj._thrustAuto = num;
        maxAutoThrust = Math.max(maxAutoThrust, Math.abs(num));
      } else {
        obj[m.key] = num * m.scale;
      }
      any = true;
    }
    if (any) rows.push(obj);
  }

  // If generic "thrust" column had values > 120, treat as grams-force; otherwise Newtons
  const autoScale = maxAutoThrust > 120 ? 0.00980665 : 1;
  for (const r of rows) {
    if (r._thrustAuto !== undefined) {
      if (r.thrustN === undefined) r.thrustN = r._thrustAuto * autoScale;
      delete r._thrustAuto;
    }
  }
  return normalizeReferenceDataset({ ...meta, rows });
}

export function parseReferenceJson(raw) {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return normalizeReferenceDataset(parsed);
}

export function exportReferenceJson(dataset) {
  const clean = normalizeReferenceDataset(dataset);
  return clean ? JSON.stringify(clean, null, 2) : '';
}

function rangeOf(values) {
  if (!values.length) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [Number(lo.toFixed(3)), Number(hi.toFixed(3))];
}

function benchDensity(row, dataset, cfg) {
  const temp = row.ambientTempC ?? dataset.ambientTempC;
  if (row.ambientPressurePa > 0 && Number.isFinite(temp)) {
    return clamp(row.ambientPressurePa / (287.058 * (temp + 273.15)), 0.25, 2);
  }
  return clamp(dataset.airDensityKgM3 || Number(cfg?.rho) || 1.225, 0.25, 2);
}

// Compare a clean, single-motor model with observations in the original
// measurement domain. No coefficient from a previous import may leak into a fit.
function scoreRows(cfg, dataset, rows, calOpts) {
  const comparisons = [];
  let sumT = 0, sumSqT = 0, cntT = 0, sumPctT = 0;
  let sumSqRpm = 0, cntRpm = 0;
  let sumSqI = 0, cntI = 0;
  const model = {
    ...cfg,
    calibrationSummary: null,
    motorNoLoadCurrentA: calOpts?.noLoadCurrentA ?? dataset.noLoadCurrentA ?? cfg?.motorNoLoadCurrentA,
  };

  for (const r of rows) {
    const rho = benchDensity(r, dataset, cfg);
    model.airTempC = r.ambientTempC ?? dataset.ambientTempC ?? cfg?.airTempC;
    const th = Number.isFinite(r.throttlePct) ? clamp(r.throttlePct / 100, 0, 1.0) : 1.0;
    const cells = clamp(Number(cfg?.batteryCellsS) || 6, 2, 14);
    const cellVocV = Number.isFinite(r.voltageV) && r.voltageV > 3 ? r.voltageV / cells : 3.85;
    const terminalVoltageV = dataset.voltageKind === 'terminal' ? r.voltageV : undefined;
    const pred = solveBrushlessPropPoint(model, th, 0, rho, 1, { ...calOpts, cellVocV, terminalVoltageV, allowBurst: true });
    const currentA = dataset.currentKind === 'pack' ? pred.packCurrentA : pred.currentPerMotorA;
    if (Number.isFinite(r.thrustN) && r.thrustN > 0.05) {
      const e = pred.thrustPerMotorN - r.thrustN;
      sumT += e;
      sumSqT += e * e;
      sumPctT += Math.abs(e) / r.thrustN;
      cntT++;
    }
    if (Number.isFinite(r.rpm) && r.rpm > 100) {
      const e = pred.rpm - r.rpm;
      sumSqRpm += e * e;
      cntRpm++;
    }
    if (Number.isFinite(r.currentA) && r.currentA > 0.5) {
      const e = currentA - r.currentA;
      sumSqI += e * e;
      cntI++;
    }
    comparisons.push({
      measured: { ...r },
      error: {
        thrustN: Number.isFinite(r.thrustN) ? pred.thrustPerMotorN - r.thrustN : null,
        rpm: Number.isFinite(r.rpm) ? pred.rpm - r.rpm : null,
        currentA: Number.isFinite(r.currentA) ? currentA - r.currentA : null,
      },
      predicted: {
        rpm: pred.rpm,
        thrustN: Number(pred.thrustPerMotorN.toFixed(2)),
        currentA: Number(currentA.toFixed(2)),
        elecPowerW: Number(pred.elecPowerW.toFixed(1)),
      },
    });
  }

  const residuals = {
    thrustBiasN: cntT ? Number((sumT / cntT).toFixed(3)) : null,
    thrustRmseN: cntT > 0 ? Number(Math.sqrt(sumSqT / cntT).toFixed(3)) : null,
    thrustMaePct: cntT > 0 ? Number(((sumPctT / cntT) * 100).toFixed(2)) : null,
    rpmRmse: cntRpm > 0 ? Math.round(Math.sqrt(sumSqRpm / cntRpm)) : null,
    currentRmseA: cntI > 0 ? Number(Math.sqrt(sumSqI / cntI).toFixed(2)) : null,
  };

  return { pointCount: rows.length, comparisons, residuals, cntT, cntRpm, cntI };
}

/** Score reference rows without inferring any parameters from their outputs. */
export function comparePropulsionReference(cfg, rawDataset) {
  const dataset = normalizeReferenceDataset(rawDataset);
  return dataset ? scoreRows(cfg, dataset, dataset.rows, cfg?.calibrationSummary) : null;
}

/**
 * Calibrate propulsion aerodynamic & effective resistance factors from optional reference dataset.
 * NEVER mutates cfg.motorRmOhm (physical winding resistance); empirical resistance offset is
 * kept separate as `effRmDeltaOhm` / `calibratedEffSysOhm`.
 */
export function calibratePropulsionFromReference(cfg, rawDataset) {
  const dataset = normalizeReferenceDataset(rawDataset);
  const physicalRmOhm = clamp(Number(cfg?.motorRmOhm) || 0.050, 0.005, 0.5);

  if (!dataset) {
    return {
      level: CALIBRATION_LEVELS.THEORETICAL,
      levelLabel: CALIBRATION_LEVEL_LABELS_TR.C_THEORETICAL,
      provenance: DATA_PROVENANCE.PHYSICS_ESTIMATE,
      ctScale: 1.0,
      cpScale: 1.0,
      effRmDeltaOhm: 0.0,
      physicalRmOhm,
      calibratedEffSysOhm: physicalRmOhm + Math.max(0, Number(cfg?.escResistanceOhm) || 0),
      thermalGainScale: 1.0,
      thermalCalibrated: false,
      propMatched: true,
      pointCount: 0,
      presentColumns: [],
      missingColumns: [...REFERENCE_COLUMNS],
      coverage: null,
      residuals: null,
      holdout: null,
      comparisons: [],
      warnings: [],
    };
  }

  const rows = dataset.rows.filter(r => r.role !== 'holdout');
  const holdoutRows = dataset.rows.filter(r => r.role === 'holdout');
  const presentSet = new Set();
  for (const r of rows) {
    for (const col of REFERENCE_COLUMNS) {
      if (Number.isFinite(r[col])) presentSet.add(col);
    }
  }
  const presentColumns = REFERENCE_COLUMNS.filter(c => presentSet.has(c));
  const missingColumns = REFERENCE_COLUMNS.filter(c => !presentSet.has(c));

  const dIn = clamp(Number(cfg?.propDiameterIn) || 11, 3, 36);
  const pIn = clamp(Number(cfg?.propPitchInHw ?? cfg?.propPitchIn) || 8.5, 2, 30);
  const blades = clamp(Math.round(Number(cfg?.propBlades) || 2), 2, 4);
  const kv = clamp(Number(cfg?.motorKv) || 900, 100, 5000);
  const i0 = motorNoLoadCurrentA({ motorNoLoadCurrentA: dataset.noLoadCurrentA ?? cfg?.motorNoLoadCurrentA }, kv);
  const packR = dataset.voltageKind === 'terminal' ? 0 : staticPackResistanceOhm(cfg);

  const warnings = [];
  let propMatched = true;
  if (
    (Number.isFinite(dataset.propDiameterIn) && Math.abs(dataset.propDiameterIn - dIn) > 0.25) ||
    (Number.isFinite(dataset.propPitchIn) && Math.abs(dataset.propPitchIn - pIn) > 0.25) ||
    (Number.isFinite(dataset.propBlades) && Math.round(dataset.propBlades) !== blades)
  ) {
    propMatched = false;
    warnings.push(
      `Referans pervane (${dataset.propDiameterIn ?? '?'}×${dataset.propPitchIn ?? '?'} ${dataset.propBlades ?? '?'}P) aktif pervaneden (${dIn}×${pIn} ${blades}P) farklı: pervane CT/CP kalibrasyonu aktarılmadı (doğrulanmamış ekstrapolasyon engellendi).`
    );
  }

  // 1) Fit CT scale from measured (rpm, thrustN) when prop matches
  let ctNum = 0;
  let ctDen = 0;
  let cpNum = 0;
  let cpDen = 0;
  const rmSamples = [];
  const tempSamples = [];

  for (const r of rows) {
    const duty = clamp((r.throttlePct ?? 100) / 100, 0, 1);
    if (duty <= 0.001) continue;
    // One motor on the stand. With an ideal PWM buck, Ipack = duty × Imotor.
    const im = dataset.currentKind === 'pack' ? r.currentA / duty : r.currentA;
    const nRevS = Number.isFinite(r.rpm) && r.rpm > 100 ? r.rpm / 60 : null;
    if (propMatched && nRevS !== null) {
      const rho = benchDensity(r, dataset, cfg);
      const temp = r.ambientTempC ?? dataset.ambientTempC ?? cfg?.airTempC ?? 15;
      const speedOfSound = Math.sqrt(1.4 * 287.058 * (clamp(temp, -40, 55) + 273.15));
      const aero = evalPropAerodynamics(dIn, pIn, blades, nRevS, 0, speedOfSound);
      const tTheory = rho * nRevS * nRevS * Math.pow(aero.D, 4) * aero.ct;
      if (Number.isFinite(r.thrustN) && r.thrustN > 0.05 && tTheory > 0.05) {
        ctNum += r.thrustN * tTheory;
        ctDen += tTheory * tTheory;
      }
      const qTheory = (rho * nRevS * nRevS * Math.pow(aero.D, 5) * aero.cp) / (2 * Math.PI);
      const pShaftTheory = 2 * Math.PI * nRevS * qTheory;
      let pShaftMeas = Number.isFinite(r.shaftPowerW) && r.shaftPowerW > 0.5 ? r.shaftPowerW : null;
      if (pShaftMeas === null && Number.isFinite(r.shaftTorqueNm) && r.shaftTorqueNm > 0) {
        pShaftMeas = 2 * Math.PI * nRevS * r.shaftTorqueNm;
      }
      if (pShaftMeas === null && Number.isFinite(im) && im > i0 * 1.2) {
        const kt = 30 / (Math.PI * kv);
        pShaftMeas = 2 * Math.PI * nRevS * kt * (im - i0);
      }
      if (pShaftMeas !== null && pShaftTheory > 0.5) {
        cpNum += pShaftMeas * pShaftTheory;
        cpDen += pShaftTheory * pShaftTheory;
      }
    }

    // 2) Fit empirical effective system resistance (voltageV, throttlePct, currentA, rpm) without altering physicalRmOhm
    if (
      nRevS !== null &&
      Number.isFinite(r.voltageV) && r.voltageV > 3 &&
      Number.isFinite(im) && im > 3
    ) {
      const vEff = (r.voltageV - im * duty * packR) * duty;
      const backEmf = (nRevS * 60) / kv;
      const drop = vEff - backEmf;
      if (drop > 0.05) {
        const rEst = drop / im;
        if (rEst > 0.005 && rEst < 0.8) rmSamples.push(rEst);
      }
    }

    // 3) Optional thermal calibration sample (motorTempC + testDurationS + currentA)
    if (
      Number.isFinite(r.motorTempC) &&
      Number.isFinite(r.testDurationS) && r.testDurationS >= 10 &&
      Number.isFinite(im) && im > 2
    ) {
      const tAmb = Number.isFinite(r.ambientTempC) ? r.ambientTempC : (dataset.ambientTempC ?? cfg?.airTempC ?? 25);
      const dT = r.motorTempC - tAmb;
      if (dT > 3) {
        const pLoss = im * im * physicalRmOhm;
        if (pLoss > 1) tempSamples.push({ dT, pLoss, dur: r.testDurationS });
      }
    }
  }

  const ctScale = ctDen > 0 ? clamp(ctNum / ctDen, 0.55, 1.65) : 1.0;
  const cpScale = cpDen > 0 ? clamp(cpNum / cpDen, 0.55, 1.65) : 1.0;
  const baseEscR = Math.max(0, Number(cfg?.escResistanceOhm) || 0);
  let calibratedEffSysOhm = physicalRmOhm + baseEscR;
  let effRmDeltaOhm = 0;
  if (rmSamples.length >= 2) {
    const meanR = rmSamples.reduce((a, b) => a + b, 0) / rmSamples.length;
    calibratedEffSysOhm = clamp(meanR, 0.008, 0.6);
    effRmDeltaOhm = clamp(calibratedEffSysOhm - (physicalRmOhm + baseEscR), -0.4 * physicalRmOhm, 0.25);
  }

  calibratedEffSysOhm = physicalRmOhm + baseEscR + effRmDeltaOhm;

  let thermalGainScale = 1.0;
  let thermalCalibrated = false;
  if (tempSamples.length > 0) {
    // Compare measured temperature rise against nominal steady-state static cooling (~0.62 W/K)
    const ratios = tempSamples.map(s => {
      const predRise = (s.pLoss / 0.62) * (1 - Math.exp(-s.dur / 95));
      return predRise > 1 ? s.dT / predRise : 1;
    });
    thermalGainScale = clamp(ratios.reduce((a, b) => a + b, 0) / ratios.length, 0.4, 2.5);
    thermalCalibrated = true;
  }

  // Quantise once so the residuals describe exactly what will run in flight.
  const calOpts = {
    ctScale: Number(ctScale.toFixed(4)),
    cpScale: Number(cpScale.toFixed(4)),
    effRmDeltaOhm: Number(effRmDeltaOhm.toFixed(5)),
  };
  const { comparisons, residuals, cntT, cntRpm, cntI } = scoreRows(cfg, dataset, rows, calOpts);
  const holdout = holdoutRows.length ? scoreRows(cfg, dataset, holdoutRows, calOpts) : null;

  const coverage = {
    pointCount: rows.length,
    voltageRangeV: rangeOf(rows.map(r => r.voltageV).filter(Number.isFinite)),
    throttleRangePct: rangeOf(rows.map(r => r.throttlePct).filter(Number.isFinite)),
    rpmRange: rangeOf(rows.map(r => r.rpm).filter(Number.isFinite)),
    thrustRangeN: rangeOf(rows.map(r => r.thrustN).filter(Number.isFinite)),
    currentRangeA: rangeOf(rows.map(r => r.currentA).filter(Number.isFinite)),
  };

  const fullCalibrated =
    propMatched &&
    cntT >= 3 &&
    cntRpm >= 3 &&
    cntI >= 3 &&
    coverage.voltageRangeV !== null &&
    (residuals.thrustMaePct === null || residuals.thrustMaePct <= 18);

  const level = fullCalibrated ? CALIBRATION_LEVELS.CALIBRATED : CALIBRATION_LEVELS.HYBRID;
  const levelLabel = CALIBRATION_LEVEL_LABELS_TR[level];

  if (!thermalCalibrated) {
    warnings.push('Referans veride motor sıcaklığı ve test süresi bulunmadığı için termal sonuçlar fizik tahmini (PHYSICS_ESTIMATE) olarak hesaplanır.');
  }
  if (missingColumns.length > 0 && level === CALIBRATION_LEVELS.HYBRID) {
    warnings.push(`Eksik referans sütunları fizik modeliyle tamamlandı: ${missingColumns.slice(0, 5).join(', ')}${missingColumns.length > 5 ? '…' : ''}.`);
  }

  return {
    level,
    levelLabel,
    provenance: level === CALIBRATION_LEVELS.CALIBRATED ? DATA_PROVENANCE.CALIBRATED : DATA_PROVENANCE.PHYSICS_ESTIMATE,
    datasetProvenance: dataset.provenance,
    dataSource: dataset.dataSource,
    motorLabel: [dataset.motorBrand, dataset.motorModel].filter(Boolean).join(' '),
    propLabel: dataset.propModel || (dataset.propDiameterIn ? `${dataset.propDiameterIn}×${dataset.propPitchIn ?? '?'}` : ''),
    ...calOpts,
    noLoadCurrentA: i0,
    resistanceSampleCount: rmSamples.length,
    holdout,
    physicalRmOhm,
    calibratedEffSysOhm: Number(calibratedEffSysOhm.toFixed(4)),
    thermalGainScale: Number(thermalGainScale.toFixed(3)),
    thermalCalibrated,
    propMatched,
    pointCount: rows.length,
    presentColumns,
    missingColumns,
    coverage,
    residuals,
    comparisons,
    warnings,
  };
}

// Only these fields, never the source measurements, enter profiles and replays.
const HARDWARE_KEYS = [
  'motorKv', 'motorRmOhm', 'escMaxCurrentA', 'batteryCellsS', 'batteryCapacityMah',
  'propDiameterIn', 'propPitchInHw', 'propBlades', 'motorLayout',
];
const hardwareKey = cfg => JSON.stringify(HARDWARE_KEYS.map(k => cfg[k]));
const inRange = (x, lo, hi) => Number.isFinite(x) && x >= lo && x <= hi;

/** Recheck persisted coefficients before they enter a simulation or change of airframe. */
export function resolvePropulsionCalibration(cfg, raw) {
  if (!raw || raw.version !== 1 || raw.hardwareKey !== hardwareKey(cfg) ||
      !inRange(raw.ctScale, 0.55, 1.65) || !inRange(raw.cpScale, 0.55, 1.65) ||
      !inRange(raw.effRmDeltaOhm, -0.4 * cfg.motorRmOhm - 0.000005, 0.25) ||
      !inRange(raw.noLoadCurrentA, 0.1, 20) ||
      !Number.isSafeInteger(raw.fitCount) || raw.fitCount < 3 ||
      !Number.isSafeInteger(raw.holdoutCount) || raw.holdoutCount < 1 ||
      !inRange(raw.fitMaePct, 0, 18) || !inRange(raw.holdoutMaePct, 0, 18) ||
      !inRange(raw.holdoutRmseN, 0, 1000) || !inRange(raw.holdoutBiasN, -1000, 1000) ||
      !inRange(raw.holdoutRpmRmse, 0, 100000) || !inRange(raw.holdoutCurrentRmseA, 0, 500) ||
      ![DATA_PROVENANCE.MEASURED, DATA_PROVENANCE.MANUFACTURER_REFERENCE].includes(raw.provenance)) return null;
  return Object.freeze({
    version: 1, hardwareKey: raw.hardwareKey, dataSource: cleanStr(raw.dataSource, 120),
    provenance: raw.provenance, ctScale: raw.ctScale, cpScale: raw.cpScale,
    effRmDeltaOhm: raw.effRmDeltaOhm, noLoadCurrentA: raw.noLoadCurrentA,
    fitCount: raw.fitCount, fitMaePct: raw.fitMaePct, holdoutCount: raw.holdoutCount,
    holdoutMaePct: raw.holdoutMaePct, holdoutRmseN: raw.holdoutRmseN,
    holdoutBiasN: raw.holdoutBiasN, holdoutRpmRmse: raw.holdoutRpmRmse,
    holdoutCurrentRmseA: raw.holdoutCurrentRmseA,
  });
}

/** Strict path for a single ESC + motor stand. Partial data can still be scored offline. */
export function preparePropulsionCalibration(cfg, rawDataset) {
  const ds = normalizeReferenceDataset(rawDataset);
  if (!ds || ds.voltageKind !== 'terminal' || ds.currentKind !== 'pack') {
    throw new Error('Yük altındaki paket gerilimi ve tek motorun paket akımı gerekli.');
  }
  if (ds.propDiameterIn !== cfg.propDiameterIn || ds.propPitchIn !== cfg.propPitchInHw ||
      ds.propBlades !== cfg.propBlades || ds.motorKv !== cfg.motorKv) {
    throw new Error('Motor KV değeri ile pervane çapı, hatvesi ve pal sayısı profille eşleşmeli.');
  }
  if (ds.noLoadCurrentA !== null && !inRange(ds.noLoadCurrentA, 0.1, 20)) {
    throw new Error('Boşta motor akımı geçersiz.');
  }
  const fit = new Set();
  const holdout = new Set();
  for (const row of ds.rows) {
    const t = row.ambientTempC ?? ds.ambientTempC;
    if (!(inRange(t, -40, 55) && inRange(row.ambientPressurePa, 30000, 115000)) &&
        !inRange(ds.airDensityKgM3, 0.25, 2)) {
      throw new Error('Ortam sıcaklığı ve basıncı veya hava yoğunluğu gerekli.');
    }
    if (!inRange(row.voltageV / cfg.batteryCellsS, 2.7, 4.4) ||
        !inRange(row.throttlePct, 1, 100) || !inRange(row.currentA, 0.51, 1.35 * cfg.escMaxCurrentA * row.throttlePct / 100) ||
        !inRange(row.rpm, 101, cfg.motorKv * row.voltageV * row.throttlePct / 100) ||
        !inRange(row.thrustN, 0.051, 1000)) {
      throw new Error('Ölçüm eksik veya donanım sınırları dışında. Gerilim, PWM, akım, devir ve itki birimlerini kontrol edin.');
    }
    (row.role === 'holdout' ? holdout : fit).add(row.throttlePct);
  }
  if (fit.size < 3 || !holdout.size || [...holdout].some(duty => fit.has(duty))) {
    throw new Error('En az üç ayrı fit basamağı ve bunlardan farklı bir holdout gaz basamağı gerekli.');
  }
  const report = calibratePropulsionFromReference(cfg, ds);
  const validation = report.holdout.residuals;
  if (report.level !== CALIBRATION_LEVELS.CALIBRATED || report.resistanceSampleCount < 2 ||
      validation.thrustMaePct > 18) {
    throw new Error('Sehpa uyumu yetersiz. Direnç için iki örnek ve her iki grupta en fazla %18 ortalama mutlak itki hatası gerekli.');
  }
  const summary = resolvePropulsionCalibration(cfg, {
    version: 1, hardwareKey: hardwareKey(cfg), dataSource: ds.dataSource, provenance: ds.provenance,
    ctScale: report.ctScale, cpScale: report.cpScale, effRmDeltaOhm: report.effRmDeltaOhm,
    noLoadCurrentA: report.noLoadCurrentA, fitCount: report.pointCount,
    fitMaePct: report.residuals.thrustMaePct, holdoutCount: report.holdout.pointCount,
    holdoutMaePct: validation.thrustMaePct, holdoutRmseN: validation.thrustRmseN,
    holdoutBiasN: validation.thrustBiasN, holdoutRpmRmse: validation.rpmRmse,
    holdoutCurrentRmseA: validation.currentRmseA,
  });
  if (!summary) throw new Error('Kalibrasyon parametreleri geçersiz.');
  return { summary, report };
}

/** Empty measurement cells prevent the example from being mistaken for test data. */
export function benchCsvTemplate(cfg) {
  const fields = [
    'motorKv', 'propDiameterIn', 'propPitchIn', 'propBlades', 'provenance', 'dataSource', 'role',
    'throttlePct', 'packVoltageV', 'packCurrentA', 'rpm', 'thrustN', 'ambientTempC', 'ambientPressurePa', 'cellTempC',
  ];
  const rows = ['fit', 'fit', 'fit', 'holdout'].map(role => {
    const row = [cfg.motorKv, cfg.propDiameterIn, cfg.propPitchInHw, cfg.propBlades, DATA_PROVENANCE.MEASURED, '', role];
    row.length = fields.length;
    return row.join(';');
  });
  return [fields.join(';'), ...rows, ''].join('\r\n');
}
