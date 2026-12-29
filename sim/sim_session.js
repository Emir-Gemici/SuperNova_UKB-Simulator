// Versioned flight session recipe, playback track consumer, legacy reader, and deterministic recomputer.
// Pure zero-DOM ESM module; strictly v2.0; zero external URLs.

import { VTailFlightSim } from './sim_physics.js';
import { computeAirframeSummary } from './sim_airframe_calc.js';
import { FlightLesson } from './sim_scenarios.js';
import { FIXED_PHYSICS_DT, FIXED_PHYSICS_HZ } from './sim_clock.js';
import { parseBlackboxCsv } from './sim_blackbox.js';

export const FLIGHT_SESSION_SCHEMA = 'supernova.flight_session';
export const FLIGHT_SESSION_VERSION = 1;
export const SUPPORTED_SESSION_VERSIONS = Object.freeze([1]);
export const SUPPORTED_EVENT_TYPES = Object.freeze(['input', 'source', 'wind', 'pause', 'realism', 'failures', 'params']);
export const ENGINE_VERSION = 'v2.0';
const RTE_NON_RECOMPUTABLE_REASON =
  'RTE Külliyesi 3B arazi/bina haritası harici ikili arazi verisi (maps/rte_kulliyesi) gerektirdiğinden bu oturum yalnızca oynatma (playback) modunda desteklenir; deterministik yeniden hesaplama devre dışıdır.';

export const DETERMINISM_BOUNDARY = Object.freeze({
  level: 'same-engine-fixed-tick',
  fixedDt: FIXED_PHYSICS_DT,
  fixedHz: FIXED_PHYSICS_HZ,
  guarantees:
    'Bit-identical across fresh processes on the same JS engine and code revision given identical session-v1 recipe, resolvedParams, wind, seeds, and tick-stamped events.',
  limitations:
    'Not guaranteed bit-identical across different JS engines/libm implementations, modified physics code, or live human wall-clock RAF input polling.',
});

export class UnsupportedFlightRecordError extends Error {
  constructor(code, message, { foundSchema = null, foundVersion = null, supportedVersions = SUPPORTED_SESSION_VERSIONS } = {}) {
    super(message);
    this.name = 'UnsupportedFlightRecordError';
    this.code = code;
    this.foundSchema = foundSchema;
    this.foundVersion = foundVersion;
    this.supportedVersions = [...supportedVersions];
  }
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function normalizeInputSnapshot(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {};
  for (const key of ['roll', 'pitch', 'yaw', 'throttle', 'brake', 'flapPos', 'modePos', 'yawTrim']) {
    if (Number.isFinite(input[key])) out[key] = input[key];
  }
  for (const key of ['armedSwitch', 'pitchInverted', 'failsafe', 'lostComms']) {
    if (input[key] !== undefined) out[key] = Boolean(input[key]);
  }
  if (Array.isArray(input.motorFactors) && input.motorFactors.length === 2 && input.motorFactors.every(Number.isFinite)) {
    out.motorFactors = [input.motorFactors[0], input.motorFactors[1]];
  }
  if (Array.isArray(input.ch) && input.ch.length >= 8 && input.ch.slice(0, 8).every(Number.isFinite)) {
    out.ch = input.ch.slice(0, 8);
  }
  return out;
}

export function parseFlightRecord(rawInput) {
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw new UnsupportedFlightRecordError('INVALID_RECORD', 'Flight record string is empty.');
    }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        throw new UnsupportedFlightRecordError('INVALID_RECORD', `Invalid flight record JSON: ${err.message}`);
      }
      return parseFlightRecord(parsed);
    }
    const { columns, samples } = parseBlackboxCsv(rawInput);
    if (!columns.length || !samples.length || !columns.includes('timeS')) {
      throw new UnsupportedFlightRecordError('INVALID_RECORD', 'Unrecognized CSV flight record (missing timeS column or samples).');
    }
    return {
      format: 'blackbox-csv',
      schema: null,
      schemaVersion: 0,
      engineVersion: null,
      determinism: null,
      playable: true,
      recomputable: false,
      debrief: null,
      samples,
      recipe: null,
      warnings: ['CSV flight log contains sampled telemetry only (playback supported; session recipe absent, not recomputable).'],
    };
  }

  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new UnsupportedFlightRecordError('INVALID_RECORD', 'Flight record must be a JSON object, JSON string, or CSV string.');
  }

  const hasVersionMarker = Object.hasOwn(rawInput, 'schema') || Object.hasOwn(rawInput, 'schemaVersion');
  if (hasVersionMarker) {
    const foundSchema = rawInput.schema ?? null;
    const foundVersion = rawInput.schemaVersion ?? null;
    if (foundSchema !== FLIGHT_SESSION_SCHEMA) {
      throw new UnsupportedFlightRecordError(
        'UNKNOWN_SCHEMA',
        `Unsupported flight record schema: ${String(foundSchema)} (expected ${FLIGHT_SESSION_SCHEMA}).`,
        { foundSchema, foundVersion }
      );
    }
    if (
      typeof foundVersion !== 'number' ||
      !Number.isInteger(foundVersion) ||
      !SUPPORTED_SESSION_VERSIONS.includes(foundVersion)
    ) {
      throw new UnsupportedFlightRecordError(
        'UNSUPPORTED_SCHEMA_VERSION',
        `Unsupported flight session schemaVersion: ${JSON.stringify(foundVersion)} (supported: ${SUPPORTED_SESSION_VERSIONS.join(', ')}).`,
        { foundSchema, foundVersion }
      );
    }
    if (!Array.isArray(rawInput.samples)) {
      throw new UnsupportedFlightRecordError('INVALID_RECORD', 'Session v1 record must contain a samples array.', {
        foundSchema,
        foundVersion,
      });
    }
    const initial = rawInput.initial && typeof rawInput.initial === 'object' ? rawInput.initial : null;
    const clock = rawInput.clock && typeof rawInput.clock === 'object' ? rawInput.clock : null;
    const events = Array.isArray(rawInput.events) ? rawInput.events : null;
    const unsupportedTypes = events
      ? [...new Set(events.filter(e => e && typeof e === 'object' && !SUPPORTED_EVENT_TYPES.includes(e.type)).map(e => String(e.type)))]
      : [];
    const mapId = typeof initial?.mapId === 'string' && initial.mapId.trim() ? initial.mapId.trim() : null;
    const isTerrainMap = mapId === 'rte_kulliyesi';
    const explicitlyNonRecomputable = rawInput.recomputable === false || isTerrainMap;
    const hasRecipeFields = Boolean(
      initial &&
      initial.resolvedParams &&
      typeof initial.resolvedParams === 'object' &&
      clock &&
      Number.isFinite(clock.fixedDt) &&
      clock.fixedDt > 0 &&
      Number.isInteger(clock.totalTicks) &&
      clock.totalTicks >= 0 &&
      events
    );
    const recomputable = hasRecipeFields && !explicitlyNonRecomputable && unsupportedTypes.length === 0;
    const warnings = [];
    if (!hasRecipeFields) {
      warnings.push('Session v1 record is missing recipe fields required for deterministic recomputation.');
    }
    if (explicitlyNonRecomputable) {
      warnings.push(
        typeof rawInput.nonRecomputableReason === 'string' && rawInput.nonRecomputableReason
          ? rawInput.nonRecomputableReason
          : isTerrainMap
            ? RTE_NON_RECOMPUTABLE_REASON
            : 'Session v1 record is marked playback-only (recomputable=false).'
      );
    }
    if (unsupportedTypes.length > 0) {
      warnings.push(`Session v1 record contains unsupported event type(s) for recomputation: ${unsupportedTypes.join(', ')} (playback only).`);
    }
    const debrief = rawInput.debrief ?? (rawInput.kind
      ? { kind: rawInput.kind, contactTime: rawInput.contactTime ?? null, reason: rawInput.reason ?? null }
      : null);
    return {
      format: 'session-v1',
      schema: foundSchema,
      schemaVersion: 1,
      engineVersion: typeof rawInput.engineVersion === 'string' ? rawInput.engineVersion : null,
      determinism: rawInput.determinism && typeof rawInput.determinism === 'object' ? rawInput.determinism : null,
      mapId,
      playable: rawInput.samples.length > 0,
      recomputable,
      debrief,
      samples: rawInput.samples,
      recipe: recomputable ? { initial, clock, events } : null,
      warnings,
    };
  }

  // Legacy unversioned debrief JSON ({ kind, contactTime, reason, samples })
  if (Array.isArray(rawInput.samples)) {
    return {
      format: 'legacy-debrief-json',
      schema: null,
      schemaVersion: 0,
      engineVersion: null,
      determinism: null,
      playable: rawInput.samples.length > 0,
      recomputable: false,
      debrief: {
        kind: rawInput.kind ?? null,
        contactTime: Number.isFinite(rawInput.contactTime) ? rawInput.contactTime : null,
        reason: rawInput.reason ?? null,
      },
      samples: rawInput.samples,
      recipe: null,
      warnings: ['Legacy unversioned debrief JSON lacks session recipe (playback only, not recomputable).'],
    };
  }

  throw new UnsupportedFlightRecordError('INVALID_RECORD', 'Unrecognized flight record object (missing samples array).');
}

function lerpNum(a, b, t) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return a + (b - a) * t;
}

function lerpAngleDeg360(a, b, t) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  let diff = ((b - a + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return (((a + diff * t) % 360) + 360) % 360;
}

function lerpAngleDeg180(a, b, t) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  let diff = ((b - a + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  let out = ((a + diff * t + 540) % 360) - 180;
  if (out <= -180) out += 360;
  return out;
}

const PLAYBACK_VALUE_FIELDS = Object.freeze([
  'northM', 'eastM', 'altitudeM', 'rollDeg', 'pitchDeg', 'yawDeg',
  'tasMs', 'casMs', 'aoaDeg', 'nZ', 'packVoltageV', 'currentA', 'escTemp', 'throttle',
]);

export function createPlaybackTrack(rawOrParsed) {
  const parsed = rawOrParsed && typeof rawOrParsed === 'object' && typeof rawOrParsed.format === 'string' && Array.isArray(rawOrParsed.samples)
    ? rawOrParsed
    : parseFlightRecord(rawOrParsed);

  const frames = [];
  for (const row of parsed.samples) {
    if (!row || typeof row !== 'object' || !Number.isFinite(row.timeS)) continue;
    frames.push({
      timeS: row.timeS,
      northM: Number.isFinite(row.northM) ? row.northM : null,
      eastM: Number.isFinite(row.eastM) ? row.eastM : null,
      altitudeM: Number.isFinite(row.altitudeM) ? row.altitudeM : null,
      rollDeg: Number.isFinite(row.rollDeg) ? row.rollDeg : null,
      pitchDeg: Number.isFinite(row.pitchDeg) ? row.pitchDeg : null,
      yawDeg: Number.isFinite(row.yawDeg) ? row.yawDeg : null,
      tasMs: Number.isFinite(row.tasMs) ? row.tasMs : null,
      casMs: Number.isFinite(row.casMs) ? row.casMs : null,
      aoaDeg: Number.isFinite(row.aoaDeg) ? row.aoaDeg : null,
      nZ: Number.isFinite(row.nZ) ? row.nZ : null,
      packVoltageV: Number.isFinite(row.packVoltageV) ? row.packVoltageV : (Number.isFinite(row.voltageV) ? row.voltageV : null),
      currentA: Number.isFinite(row.currentA) ? row.currentA : null,
      escTemp: Number.isFinite(row.escTemp) ? row.escTemp : null,
      throttle: Number.isFinite(row.throttle) ? row.throttle : null,
    });
  }
  frames.sort((a, b) => a.timeS - b.timeS);

  const hasFullPose = frames.length > 0 && frames.every(
    f => f.northM !== null && f.eastM !== null && f.altitudeM !== null &&
      f.rollDeg !== null && f.pitchDeg !== null && f.yawDeg !== null
  );
  const warnings = [...(parsed.warnings || [])];
  if (frames.length > 0 && !hasFullPose) {
    warnings.push('Playback track lacks full 6DOF pose (northM/eastM/yawDeg missing in legacy samples).');
  }
  const startTimeS = frames.length ? frames[0].timeS : 0;
  const endTimeS = frames.length ? frames[frames.length - 1].timeS : 0;

  return {
    format: parsed.format,
    schemaVersion: parsed.schemaVersion,
    hasFullPose,
    startTimeS,
    endTimeS,
    durationS: Math.max(0, endTimeS - startTimeS),
    frameCount: frames.length,
    frames,
    debrief: parsed.debrief ?? null,
    warnings,
  };
}

export function samplePlaybackAt(track, timeS) {
  if (!track || !Array.isArray(track.frames) || !track.frames.length) return null;
  const frames = track.frames;
  const first = frames[0];
  const last = frames[frames.length - 1];
  const decorateExact = (frame, kind) => {
    const missingFields = [];
    for (const k of PLAYBACK_VALUE_FIELDS) {
      if (frame[k] === null || frame[k] === undefined) missingFields.push(k);
    }
    return {
      ...frame,
      sampleKind: kind,
      isInterpolated: false,
      interpolatedFields: [],
      missingFields,
    };
  };

  if (!Number.isFinite(timeS)) return decorateExact(first, 'clamped');
  if (timeS < first.timeS) return decorateExact(first, 'clamped');
  if (Math.abs(timeS - first.timeS) <= 1e-12) return decorateExact(first, 'measured');
  if (timeS > last.timeS) return decorateExact(last, 'clamped');
  if (Math.abs(timeS - last.timeS) <= 1e-12) return decorateExact(last, 'measured');

  let lo = 0;
  let hi = frames.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].timeS <= timeS) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[hi];
  if (Math.abs(timeS - a.timeS) <= 1e-12) return decorateExact(a, 'measured');
  if (Math.abs(timeS - b.timeS) <= 1e-12) return decorateExact(b, 'measured');

  const span = b.timeS - a.timeS;
  if (!(span > 1e-12)) return decorateExact(a, 'measured');
  const alpha = Math.max(0, Math.min(1, (timeS - a.timeS) / span));

  const out = {
    timeS,
    northM: lerpNum(a.northM, b.northM, alpha),
    eastM: lerpNum(a.eastM, b.eastM, alpha),
    altitudeM: lerpNum(a.altitudeM, b.altitudeM, alpha),
    rollDeg: lerpAngleDeg180(a.rollDeg, b.rollDeg, alpha),
    pitchDeg: lerpNum(a.pitchDeg, b.pitchDeg, alpha),
    yawDeg: lerpAngleDeg360(a.yawDeg, b.yawDeg, alpha),
    tasMs: lerpNum(a.tasMs, b.tasMs, alpha),
    casMs: lerpNum(a.casMs, b.casMs, alpha),
    aoaDeg: lerpNum(a.aoaDeg, b.aoaDeg, alpha),
    nZ: lerpNum(a.nZ, b.nZ, alpha),
    packVoltageV: lerpNum(a.packVoltageV, b.packVoltageV, alpha),
    currentA: lerpNum(a.currentA, b.currentA, alpha),
    escTemp: lerpNum(a.escTemp, b.escTemp, alpha),
    throttle: lerpNum(a.throttle, b.throttle, alpha),
  };
  const interpolatedFields = [];
  const missingFields = [];
  for (const k of PLAYBACK_VALUE_FIELDS) {
    if (out[k] === null) missingFields.push(k);
    else interpolatedFields.push(k);
  }
  out.sampleKind = 'interpolated';
  out.isInterpolated = true;
  out.interpolatedFields = interpolatedFields;
  out.missingFields = missingFields;
  return out;
}

export function extractPlaybackEvents(trackOrParsed) {
  const track = trackOrParsed && Array.isArray(trackOrParsed.frames)
    ? trackOrParsed
    : createPlaybackTrack(trackOrParsed);
  const events = [];
  const frames = track.frames || [];
  if (frames.length > 0) {
    events.push({ id: 'start', label: 'Başlangıç', timeS: frames[0].timeS, available: true, reason: null });
    let maxTas = null;
    let maxAoa = null;
    let minVolt = null;
    let maxEsc = null;
    for (const f of frames) {
      if (Number.isFinite(f.tasMs) && (!maxTas || f.tasMs > maxTas.val)) maxTas = { val: f.tasMs, timeS: f.timeS };
      if (Number.isFinite(f.aoaDeg) && (!maxAoa || f.aoaDeg > maxAoa.val)) maxAoa = { val: f.aoaDeg, timeS: f.timeS };
      if (Number.isFinite(f.packVoltageV) && f.packVoltageV > 0 && (!minVolt || f.packVoltageV < minVolt.val)) minVolt = { val: f.packVoltageV, timeS: f.timeS };
      if (Number.isFinite(f.escTemp) && (!maxEsc || f.escTemp > maxEsc.val)) maxEsc = { val: f.escTemp, timeS: f.timeS };
    }
    if (maxTas) events.push({ id: 'max_tas', label: `Maks. Hız (${maxTas.val.toFixed(1)} m/s)`, timeS: maxTas.timeS, available: true, reason: null });
    if (maxAoa) events.push({ id: 'max_aoa', label: `Maks. AoA (${maxAoa.val.toFixed(1)}°)`, timeS: maxAoa.timeS, available: true, reason: null });
    if (minVolt) events.push({ id: 'min_voltage', label: `Min. Pil (${minVolt.val.toFixed(2)} V)`, timeS: minVolt.timeS, available: true, reason: null });
    if (maxEsc && maxEsc.val > 0) events.push({ id: 'max_esc', label: `Maks. ESC (${maxEsc.val.toFixed(1)} °C)`, timeS: maxEsc.timeS, available: true, reason: null });
    events.push({ id: 'end', label: 'Bitiş', timeS: frames[frames.length - 1].timeS, available: true, reason: null });
  }
  const db = track.debrief;
  if (db && (db.kind || db.reason)) {
    const label = db.kind === 'crash' ? `Kırım${db.reason ? ' (' + db.reason + ')' : ''}` : db.reason === 'soft' ? 'Yumuşak İniş' : 'Temas';
    const hasTime = Number.isFinite(db.contactTime);
    events.push({
      id: 'contact',
      label,
      timeS: hasTime ? db.contactTime : null,
      available: hasTime,
      reason: hasTime ? null : 'Kayıtta olay zaman damgası eksik (contactTime yok).',
    });
  }
  return events;
}

export class SessionRecorder {
  constructor() {
    this.initial = null;
    this.fixedDt = FIXED_PHYSICS_DT;
    this.events = [];
    this.totalTicks = 0;
    this._lastInputKey = null;
  }

  start({
    preset = 'runway',
    lessonId = 'free',
    profileName = 'SuperNova',
    resolvedParams = {},
    resetOptions = {},
    wind = { preset: 'calm', speedMs: 0, dirDeg: 180, gustEnabled: false, shear: false, thermal: false },
    seeds = { atmosphere: 0x5EED1234, imu: 0x51A79001 },
    source = 'virtual',
    fixedDt = FIXED_PHYSICS_DT,
    mapId = null,
  } = {}) {
    this.fixedDt = Number.isFinite(fixedDt) && fixedDt > 0 ? fixedDt : FIXED_PHYSICS_DT;
    const normalizedMapId = typeof mapId === 'string' && mapId.trim() ? mapId.trim() : null;
    this.initial = {
      preset: cloneJson(preset),
      lessonId: typeof lessonId === 'string' ? lessonId : 'free',
      profileName: typeof profileName === 'string' ? profileName : 'SuperNova',
      mapId: normalizedMapId,
      resolvedParams: cloneJson(resolvedParams),
      resetOptions: cloneJson(resetOptions || {}),
      wind: cloneJson(wind),
      seeds: {
        atmosphere: Number.isFinite(seeds?.atmosphere) ? (seeds.atmosphere >>> 0) : 0x5EED1234,
        imu: Number.isFinite(seeds?.imu) ? (seeds.imu >>> 0) : 0x51A79001,
      },
      source: typeof source === 'string' ? source : 'virtual',
    };
    this.events = [];
    this.totalTicks = 0;
    this._lastInputKey = null;
  }

  recordInput(tick, source, input) {
    const clean = normalizeInputSnapshot(input);
    if (!clean) return;
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    const src = typeof source === 'string' ? source : 'virtual';
    const key = src + ':' + JSON.stringify(clean);
    if (key !== this._lastInputKey) {
      this._lastInputKey = key;
      this.events.push({ tick: t, type: 'input', source: src, input: clean });
    }
    if (t + 1 > this.totalTicks) this.totalTicks = t + 1;
  }

  recordSourceChange(tick, source) {
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    this.events.push({ tick: t, type: 'source', source: typeof source === 'string' ? source : 'virtual' });
    this._lastInputKey = null;
  }

  recordWindChange(tick, wind) {
    if (!wind || typeof wind !== 'object') return;
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    this.events.push({ tick: t, type: 'wind', wind: cloneJson(wind) });
  }

  recordPause(tick, reason = 'hidden') {
    if (!this.initial) return;
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    this.events.push({ tick: t, type: 'pause', reason: String(reason) });
  }

  recordRealismChange(tick, realismMode) {
    if (!this.initial) return;
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    const mode = realismMode === 'pilot' ? 'pilot' : 'standard';
    this.events.push({ tick: t, type: 'realism', realismMode: mode });
  }

  recordFailuresChange(tick, failuresEnabled) {
    if (!this.initial) return;
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    this.events.push({ tick: t, type: 'failures', failuresEnabled: Boolean(failuresEnabled) });
  }

  recordParamsChange(tick, resolvedParams) {
    if (!this.initial || !resolvedParams || typeof resolvedParams !== 'object') return;
    const t = Math.max(0, Math.floor(Number(tick) || 0));
    this.events.push({ tick: t, type: 'params', params: cloneJson(resolvedParams) });
  }

  setTotalTicks(ticks) {
    if (Number.isInteger(ticks) && ticks >= 0) this.totalTicks = ticks;
  }

  buildEnvelope({ debrief = null, samples = null, lesson = null, mapId = null } = {}) {
    const outSamples = Array.isArray(samples)
      ? samples.map(r => ({ ...r }))
      : Array.isArray(debrief?.samples)
        ? debrief.samples.map(r => ({ ...r }))
        : [];
    const debriefMeta = debrief
      ? {
          kind: debrief.kind ?? null,
          contactTime: debrief.contactTime ?? null,
          reason: debrief.reason ?? null,
          score: Number.isFinite(lesson?.score) ? lesson.score : null,
          summary: typeof lesson?.summary === 'string' ? lesson.summary : null,
        }
      : null;

    const initialClone = cloneJson(this.initial);
    const effectiveMapId = (typeof mapId === 'string' && mapId.trim() ? mapId.trim() : null) ??
      (typeof initialClone?.mapId === 'string' && initialClone.mapId.trim() ? initialClone.mapId.trim() : null);
    if (initialClone && effectiveMapId && !initialClone.mapId) {
      initialClone.mapId = effectiveMapId;
    }
    const isTerrainMap = effectiveMapId === 'rte_kulliyesi';

    const envelope = {
      schema: FLIGHT_SESSION_SCHEMA,
      schemaVersion: FLIGHT_SESSION_VERSION,
      engineVersion: ENGINE_VERSION,
      determinism: DETERMINISM_BOUNDARY,
      recomputable: Boolean(initialClone) && !isTerrainMap,
      ...(isTerrainMap ? { nonRecomputableReason: RTE_NON_RECOMPUTABLE_REASON } : {}),
      initial: initialClone,
      clock: {
        fixedDt: this.fixedDt,
        fixedHz: Math.round(1 / this.fixedDt),
        totalTicks: this.totalTicks,
      },
      events: cloneJson(this.events),
      debrief: debriefMeta,
      samples: outSamples,
    };

    if (debrief) {
      envelope.kind = debrief.kind;
      envelope.contactTime = debrief.contactTime;
      envelope.reason = debrief.reason;
    }
    return envelope;
  }
}

export function recomputeFlightSession(rawOrParsed) {
  const parsed = rawOrParsed && typeof rawOrParsed === 'object' && typeof rawOrParsed.format === 'string' && Object.hasOwn(rawOrParsed, 'recomputable')
    ? rawOrParsed
    : parseFlightRecord(rawOrParsed);

  if (!parsed.recomputable || !parsed.recipe) {
    const reason = parsed.warnings?.length ? parsed.warnings.join(' ') : 'missing versioned session recipe';
    const errCode = parsed.format === 'session-v1' ? 'NOT_RECOMPUTABLE' : 'INVALID_RECORD';
    throw new UnsupportedFlightRecordError(
      errCode,
      `Flight record format "${parsed.format}" is not recomputable (${reason}).`,
      { foundSchema: parsed.schema, foundVersion: parsed.schemaVersion }
    );
  }

  const { initial, clock, events } = parsed.recipe;
  const fixedDt = clock.fixedDt;
  const totalTicks = clock.totalTicks;

  const sim = new VTailFlightSim('runway', initial.resolvedParams);
  if (initial.wind) {
    sim.setWind(initial.wind);
  }
  const resetOpts = {
    ...(initial.resetOptions || {}),
    atmosphereSeed: initial.seeds?.atmosphere,
    imuSeed: initial.seeds?.imu,
  };
  sim.reset(initial.preset, resetOpts);

  let lesson = null;
  if (initial.lessonId) {
    const params = sim.getAircraftParams();
    const bestGlideMs = initial.lessonId === 'dead_stick'
      ? computeAirframeSummary(params).bestGlideSpeedMs
      : undefined;
    lesson = new FlightLesson(initial.lessonId, sim.getState(), bestGlideMs, params.cruiseSpeedMs);
  }

  const byTick = new Map();
  for (const ev of events) {
    if (!ev || typeof ev !== 'object' || !Number.isInteger(ev.tick) || ev.tick < 0) continue;
    let bucket = byTick.get(ev.tick);
    if (!bucket) { bucket = []; byTick.set(ev.tick, bucket); }
    bucket.push(ev);
  }

  let activeInput = null;
  for (let tick = 0; tick < totalTicks; tick++) {
    const bucket = byTick.get(tick);
    if (bucket) {
      for (const ev of bucket) {
        if (ev.type === 'source') {
          sim.disarm();
          activeInput = null;
        } else if (ev.type === 'wind' && ev.wind) {
          sim.setWind(ev.wind);
        } else if (ev.type === 'realism' && (ev.realismMode === 'pilot' || ev.realismMode === 'standard')) {
          sim.setRealismMode(ev.realismMode);
        } else if (ev.type === 'failures' && typeof ev.failuresEnabled === 'boolean') {
          sim.setFailuresEnabled(ev.failuresEnabled);
        } else if (ev.type === 'params' && ev.params && typeof ev.params === 'object') {
          sim.setAircraftParams(ev.params);
        } else if (ev.type === 'input' && ev.input) {
          activeInput = ev.input;
        } else if (ev.type === 'pause') {
          // Recorded wall-clock pause does not advance fixed simulation time.
        }
      }
    }
    if (activeInput) {
      sim.setInput(activeInput);
    }
    sim.step(fixedDt);
    const state = sim.getState();
    if (lesson) lesson.step(state, fixedDt);
  }

  return {
    totalTicks,
    state: sim.getState(),
    debrief: sim.getDebrief(),
    blackbox: sim.getBlackbox(),
    lesson: lesson ? { score: lesson.score, summary: lesson.summary, completed: Boolean(lesson.summary) } : null,
  };
}
