import { computeIsaAtmosphere } from './sim_airframe_calc.js';

// Ten minutes at 10 Hz. Event samples bypass the sampling interval.
export class FlightRecorder {
  constructor(capacity = 6000) {
    this.rows = new Array(capacity);
    this.clear();
  }

  clear() {
    this.next = this.size = 0;
    this.nextSampleTime = 0;
    this.event = null;
  }

  record(s, params) {
    const { status, pose, velocity, propulsion, surfaces } = s;
    const t = status.flightTimeS;
    const contact = status.landingEvent;
    const isEvent = (status.crashed && this.event?.kind !== 'crash') ||
      (contact && this.event?.contactTime !== contact.timestampS);
    if (!isEvent && t + 1e-8 < this.nextSampleTime) return;
    // Use the same local air as the pilot-mode force model. Older and
    // standard states keep the ISA instrument model, including negative up.
    const up = pose.up || 0;
    const rt = 287.058 * (s.aero?.airTempC + 273.15);
    const air = s.realism?.mode === 'pilot' && Number.isFinite(rt) && s.aero?.airDensityKgM3 > 0
      ? { pressurePa: s.aero.airDensityKgM3 * rt, speedOfSoundMs: Math.sqrt(1.4 * rt) }
      : computeIsaAtmosphere((params.fieldElevationM || 0) + up, (params.airTempC ?? 15) - 0.0065 * up);
    const mach = velocity.airspeedMs / air.speedOfSoundMs;
    const impactPressure = air.pressurePa * Math.expm1(3.5 * Math.log1p(0.2 * mach ** 2));
    const casMs = 340.294 * Math.sqrt(5 * Math.expm1(Math.log1p(impactPressure / 101325) / 3.5));
    this.rows[this.next] = {
      timeS: t,
      northM: pose.north ?? 0, eastM: pose.east ?? 0, altitudeM: pose.up,
      altitudeMslM: pose.altitudeMslM, aglM: pose.agl,
      airDensityKgM3: s.aero?.airDensityKgM3, dynamicPressurePa: s.aero?.dynamicPressurePa,
      airTempC: s.aero?.airTempC, verticalSpeedMs: velocity.verticalSpeedMs,
      windSpeedMs: velocity.windSpeedMs, stallProximity: velocity.stallProximity, gearClearanceM: status.gearClearanceM,
      stallPct: 100 * Math.max(s.aero?.leftStallFrac ?? 0, s.aero?.rightStallFrac ?? 0),
      windDirDeg: velocity.windDirDeg,
      rollDeg: pose.rollDeg, pitchDeg: pose.pitchDeg, yawDeg: pose.yawDeg ?? 0,
      tasMs: velocity.airspeedMs, casMs, aoaDeg: velocity.aoaDeg, nZ: velocity.gForce,
      contactSinkMs: isEvent ? contact?.verticalSpeedMs ?? status.impact?.verticalSpeedMs ?? null : null,
      currentA: propulsion.currentA, packVoltageV: propulsion.packVoltageV, voltageV: propulsion.packVoltageV,
      rotorRpmL: propulsion.rotorRpmL, rotorRpmR: propulsion.rotorRpmR, powerW: propulsion.powerW,
      escCurrentMaxA: propulsion.escCurrentMaxA, batteryRemainingPct: propulsion.batteryRemainingPct,
      escTemp: propulsion.escTempMaxC, ...surfaces,
    };
    this.next = (this.next + 1) % this.rows.length;
    this.size = Math.min(this.size + 1, this.rows.length);
    this.nextSampleTime = (Math.floor(t * 10 + 1e-7) + 1) / 10;
    if (isEvent) this.event = {
      kind: status.crashed ? 'crash' : 'landing', contactTime: contact?.timestampS ?? t,
      reason: status.crashReason || contact?.grade, samples: this.snapshot(),
    };
  }

  snapshot() {
    const start = (this.next - this.size + this.rows.length) % this.rows.length;
    return Array.from({ length: this.size }, (_, i) => ({ ...this.rows[(start + i) % this.rows.length] }));
  }
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

export function blackboxCsv(samples) {
  if (!samples.length) return '';
  const columns = Object.keys(samples[0]);
  return [columns.map(csvCell).join(','), ...samples.map(r => columns.map(k => csvCell(r[k])).join(','))].join('\r\n');
}

function parseCsvRows(text) {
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
    } else if (ch === ',') {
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
  return rows.filter(r => r.length > 1 || (r.length === 1 && r[0].trim() !== ''));
}

export function parseBlackboxCsv(csvText) {
  if (typeof csvText !== 'string' || !csvText.trim()) return { columns: [], samples: [] };
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return { columns: rows[0] ?? [], samples: [] };
  const columns = rows[0].map(c => c.trim());
  const samples = [];
  for (let i = 1; i < rows.length; i++) {
    const raw = rows[i];
    const obj = {};
    for (let j = 0; j < columns.length; j++) {
      const col = columns[j];
      if (!col) continue;
      const val = raw[j] ?? '';
      if (val === '') {
        obj[col] = null;
      } else {
        const num = Number(val);
        obj[col] = Number.isFinite(num) && val.trim() !== '' ? num : val;
      }
    }
    samples.push(obj);
  }
  return { columns, samples };
}
