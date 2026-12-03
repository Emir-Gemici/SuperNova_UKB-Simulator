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
    const agl = Math.max(0, pose.up || 0);
    const air = computeIsaAtmosphere((params.fieldElevationM || 0) + agl, (params.airTempC ?? 15) - 0.0065 * agl);
    const mach = velocity.airspeedMs / air.speedOfSoundMs;
    const impactPressure = air.pressurePa * Math.expm1(3.5 * Math.log1p(0.2 * mach ** 2));
    const casMs = 340.294 * Math.sqrt(5 * Math.expm1(Math.log1p(impactPressure / 101325) / 3.5));
    this.rows[this.next] = {
      timeS: t, tasMs: velocity.airspeedMs, casMs, altitudeM: pose.up, aoaDeg: velocity.aoaDeg,
      rollDeg: pose.rollDeg, pitchDeg: pose.pitchDeg, nZ: velocity.gForce,
      contactSinkMs: isEvent ? contact?.verticalSpeedMs ?? status.impact?.verticalSpeedMs ?? null : null,
      currentA: propulsion.currentA, voltageV: propulsion.packVoltageV, ...surfaces,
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

export function blackboxCsv(samples) {
  if (!samples.length) return '';
  const columns = Object.keys(samples[0]);
  return [columns.join(','), ...samples.map(r => columns.map(k => r[k] ?? '').join(','))].join('\r\n');
}
