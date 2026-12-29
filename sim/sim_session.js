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
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

// Pure-JS FIPS 180-4 SHA-256 (zero external deps, identical in Node & browser).
const _SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const _TEXT_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;

function _toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === 'string') {
    if (_TEXT_ENCODER) return _TEXT_ENCODER.encode(input);
    const out = [];
    for (let i = 0; i < input.length; i++) {
      let c = input.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c < 0xd800 || c >= 0xe000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      else {
        i++;
        c = 0x10000 + (((c & 0x3ff) << 10) | (input.charCodeAt(i) & 0x3ff));
        out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(out);
  }
  throw new TypeError('computeSha256Hex expects string, ArrayBuffer, or TypedArray');
}

export function computeSha256Hex(input) {
  const data = _toUint8Array(input);
  const len = data.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data, 0);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 8, bitLenHi, false);
  dv.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + _SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, '0')).join('');
}

function _isValidRteMapData(mapData) {
  return Boolean(
    mapData &&
    typeof mapData === 'object' &&
    typeof mapData.dataVersion === 'string' &&
    mapData.dataVersion.trim().length > 0 &&
    typeof mapData.physicsDataSha256 === 'string' &&
    SHA256_HEX_RE.test(mapData.physicsDataSha256)
  );
}

function _fmtQ(val, scale = 1000) {
  const v = Number(val);
  if (!Number.isFinite(v)) return '0';
  const n = Math.floor(Math.abs(v) * scale + 0.5);
  if (n === 0) return '0';
  return v < 0 ? `-${n}` : String(n);
}

// Mirrors Python scripts/build_rte_campus.py:compute_rte_physics_data_sha256 bit-for-bit.
export function computeRtePhysicsDataSha256({ dataVersion = 'rte-data-1', meta, heights, colliders }) {
  const b = meta.boundsLocalM;
  const metaCanon =
    `gridWidth=${Math.trunc(Number(meta.gridWidth))}|gridHeight=${Math.trunc(Number(meta.gridHeight))}` +
    `|xMin=${_fmtQ(b.xMin)}|xMax=${_fmtQ(b.xMax)}` +
    `|zMin=${_fmtQ(b.zMin)}|zMax=${_fmtQ(b.zMax)}` +
    `|originLat=${_fmtQ(meta.originLat || 0, 100000000)}` +
    `|originLon=${_fmtQ(meta.originLon || 0, 100000000)}` +
    `|originElevM=${_fmtQ(meta.originElevM || 0)}`;
  const metaHash = computeSha256Hex(metaCanon);
  const hmBytes = heights instanceof Uint8Array
    ? heights
    : heights instanceof ArrayBuffer
      ? new Uint8Array(heights)
      : new Uint8Array(heights.buffer, heights.byteOffset, heights.byteLength);
  const hmHash = computeSha256Hex(hmBytes);

  const parts = [`cell=${_fmtQ(colliders.cellSizeM ?? 32.0)}`];
  const bldgs = colliders.buildings || [];
  for (let i = 0; i < bldgs.length; i++) {
    const bld = bldgs[i];
    const outerS = (bld.outer || []).map(p => `${_fmtQ(p[0])},${_fmtQ(p[1])}`).join(';');
    const innersS = (bld.inners || []).map(hr => hr.map(p => `${_fmtQ(p[0])},${_fmtQ(p[1])}`).join(';')).join('/');
    const deckY = bld.deckY !== undefined && bld.deckY !== null ? bld.deckY : bld.roofY;
    const vtop = bld.visualTopY !== undefined && bld.visualTopY !== null ? bld.visualTopY : Math.max(Number(bld.roofY), Number(deckY));
    const eOut = bld.eaveOutsetM ?? 0;
    const eMin = bld.eaveMinY !== undefined && bld.eaveMinY !== null ? bld.eaveMinY : bld.roofY;
    const eMax = bld.eaveMaxY !== undefined && bld.eaveMaxY !== null ? bld.eaveMaxY : bld.roofY;
    const gSuffix = bld.gable && Number.isFinite(Number(bld.gable.eaveY)) && Number.isFinite(Number(bld.gable.ridgeY))
      ? `|G:${_fmtQ(bld.gable.cx)},${_fmtQ(bld.gable.cz)},${_fmtQ(bld.gable.vx, 10000)},${_fmtQ(bld.gable.vz, 10000)},${_fmtQ(bld.gable.halfV)},${_fmtQ(bld.gable.eaveY)},${_fmtQ(bld.gable.ridgeY)}`
      : '';
    parts.push(
      `B|${bld.id || ''}|${_fmtQ(bld.minX)},${_fmtQ(bld.maxX)},${_fmtQ(bld.minZ)},${_fmtQ(bld.maxZ)}` +
      `|${_fmtQ(bld.skirtY)},${_fmtQ(bld.roofY)},${_fmtQ(deckY)},${_fmtQ(vtop)}` +
      `|${_fmtQ(eOut)},${_fmtQ(eMin)},${_fmtQ(eMax)}` +
      `|${outerS}|${innersS}${gSuffix}`
    );
  }
  const obsList = colliders.obstacles || [];
  for (let i = 0; i < obsList.length; i++) {
    const o = obsList[i];
    parts.push(
      `O|${o.id || ''}|${_fmtQ(o.x)},${_fmtQ(o.z)},${_fmtQ(o.radiusM)},${_fmtQ(o.minY)},${_fmtQ(o.maxY)}`
    );
  }
  const colHash = computeSha256Hex(parts.join('\n'));
  return computeSha256Hex(`${dataVersion}\0${hmHash}\0${colHash}\0${metaHash}`);
}

function _pointInRing2d(px, pz, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1];
    const xj = ring[j][0], zj = ring[j][1];
    if (((zi > pz) !== (zj > pz)) && (px < (xj - xi) * (pz - zi) / (zj - zi) + xi)) inside = !inside;
  }
  return inside;
}

function _pointWithinRingEdge2d(px, pz, ring, padM) {
  if (!ring || ring.length < 2 || padM <= 0) return false;
  const padSq = padM * padM;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = ring[j][0], az = ring[j][1], bx = ring[i][0], bz = ring[i][1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
    const ex = px - (ax + t * dx), ez = pz - (az + t * dz);
    if (ex * ex + ez * ez <= padSq) return true;
  }
  return false;
}

export function createRteTerrainContextFromData({ meta, heights, colliders, takeoffPad = null }) {
  const f32 = heights instanceof Float32Array
    ? heights
    : new Float32Array(
      heights instanceof ArrayBuffer ? heights : heights.buffer.slice(heights.byteOffset, heights.byteOffset + heights.byteLength)
    );
  const w = Number(meta.gridWidth) | 0;
  const h = Number(meta.gridHeight) | 0;
  const xMin = Number(meta.boundsLocalM.xMin), xMax = Number(meta.boundsLocalM.xMax);
  const zMin = Number(meta.boundsLocalM.zMin), zMax = Number(meta.boundsLocalM.zMax);
  const getTerrainHeight = (x, z) => {
    if (w < 2 || h < 2 || f32.length < w * h) return 0;
    const u = Math.max(0, Math.min(w - 1, ((Number(x) || 0) - xMin) / Math.max(xMax - xMin, 1e-9) * (w - 1)));
    const v = Math.max(0, Math.min(h - 1, ((Number(z) || 0) - zMin) / Math.max(zMax - zMin, 1e-9) * (h - 1)));
    const x0 = Math.floor(u), y0 = Math.floor(v);
    const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
    const fx = u - x0, fy = v - y0;
    return (f32[y0 * w + x0] * (1 - fx) + f32[y0 * w + x1] * fx) * (1 - fy) +
           (f32[y1 * w + x0] * (1 - fx) + f32[y1 * w + x1] * fx) * fy;
  };
  const checkBuildingCollision = (x, y, z, padM = 0) => {
    if (!colliders || !colliders.grid || !colliders.buildings) return null;
    const cs = Number(colliders.cellSizeM) || 32.0;
    const qPad = Math.max(0, padM) + 2.1;
    const seen = new Set();
    for (let cz = Math.floor((z - qPad) / cs); cz <= Math.floor((z + qPad) / cs); cz++) {
      for (let cx = Math.floor((x - qPad) / cs); cx <= Math.floor((x + qPad) / cs); cx++) {
        const cand = colliders.grid[`${cx},${cz}`];
        if (!cand) continue;
        for (let k = 0; k < cand.length; k++) {
          const bi = cand[k];
          if (seen.has(bi)) continue;
          seen.add(bi);
          const b = colliders.buildings[bi];
          if (!b) continue;
          let topY = Number.isFinite(b.visualTopY) ? b.visualTopY : Math.max(b.roofY, Number.isFinite(b.deckY) ? b.deckY : b.roofY);
          if (b.gable && Number.isFinite(b.gable.eaveY) && Number.isFinite(b.gable.ridgeY)) {
            const g = b.gable;
            const dRidge = Math.abs((x - g.cx) * g.vx + (z - g.cz) * g.vz);
            const tSlope = Math.min(1.0, dRidge / Math.max(Number(g.halfV) || 0.1, 0.1));
            topY = g.ridgeY - tSlope * (g.ridgeY - g.eaveY);
          }
          if (y > topY + padM || y < b.skirtY) continue;
          const eOut = Number(b.eaveOutsetM) || 0;
          const inEave = eOut > 0 && Number.isFinite(b.eaveMinY) && Number.isFinite(b.eaveMaxY) && y >= b.eaveMinY - padM && y <= b.eaveMaxY + padM;
          const hPad = inEave ? (padM + eOut) : padM;
          if (x < b.minX - hPad || x > b.maxX + hPad || z < b.minZ - hPad || z > b.maxZ + hPad) continue;
          if (_pointInRing2d(x, z, b.outer)) {
            let holeDeep = false;
            for (const hr of (b.inners || [])) {
              if (_pointInRing2d(x, z, hr)) { if (!_pointWithinRingEdge2d(x, z, hr, hPad)) holeDeep = true; break; }
            }
            if (!holeDeep) return b;
          } else if (_pointWithinRingEdge2d(x, z, b.outer, hPad)) {
            return b;
          }
        }
      }
    }
    if (colliders.obstacleGrid && Array.isArray(colliders.obstacles)) {
      const seenObs = new Set();
      for (let cz = Math.floor((z - padM) / cs); cz <= Math.floor((z + padM) / cs); cz++) {
        for (let cx = Math.floor((x - padM) / cs); cx <= Math.floor((x + padM) / cs); cx++) {
          const oc = colliders.obstacleGrid[`${cx},${cz}`];
          if (!oc) continue;
          for (let k = 0; k < oc.length; k++) {
            const oi = oc[k];
            if (seenObs.has(oi)) continue;
            seenObs.add(oi);
            const o = colliders.obstacles[oi];
            if (!o || y < o.minY - padM || y > o.maxY + padM) continue;
            if (Math.hypot(x - o.x, z - o.z) <= (Number(o.radiusM) || 0) + padM) return o;
          }
        }
      }
    }
    return null;
  };
  return { mapId: 'rte_kulliyesi', ignoreDefaultBuildings: true, takeoffPad, getTerrainHeight, checkBuildingCollision };
}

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
    const hasValidRteMapData = isTerrainMap && _isValidRteMapData(initial?.mapData);
    const explicitlyNonRecomputable = rawInput.recomputable === false || (isTerrainMap && !hasValidRteMapData);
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
      mapData: _isValidRteMapData(initial?.mapData) ? initial.mapData : null,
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
    mapData = null,
  } = {}) {
    this.fixedDt = Number.isFinite(fixedDt) && fixedDt > 0 ? fixedDt : FIXED_PHYSICS_DT;
    const normalizedMapId = typeof mapId === 'string' && mapId.trim() ? mapId.trim() : null;
    this.initial = {
      preset: cloneJson(preset),
      lessonId: typeof lessonId === 'string' ? lessonId : 'free',
      profileName: typeof profileName === 'string' ? profileName : 'SuperNova',
      mapId: normalizedMapId,
      ...( _isValidRteMapData(mapData) ? { mapData: cloneJson(mapData) } : {} ),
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
    const hasValidRteMapData = isTerrainMap && _isValidRteMapData(initialClone?.mapData);
    const nonRecomp = isTerrainMap && !hasValidRteMapData;

    const envelope = {
      schema: FLIGHT_SESSION_SCHEMA,
      schemaVersion: FLIGHT_SESSION_VERSION,
      engineVersion: ENGINE_VERSION,
      determinism: DETERMINISM_BOUNDARY,
      recomputable: Boolean(initialClone) && !nonRecomp,
      ...(nonRecomp ? { nonRecomputableReason: RTE_NON_RECOMPUTABLE_REASON } : {}),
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

export function recomputeFlightSession(rawOrParsed, options = {}) {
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
  if (initial.mapId === 'rte_kulliyesi' && _isValidRteMapData(initial.mapData)) {
    const td = options?.terrainData;
    if (!td || !td.meta || !td.heights || !td.colliders) {
      throw new UnsupportedFlightRecordError(
        'MAP_DATA_REQUIRED',
        `RTE Külliyesi session requires terrainData matching ${initial.mapData.dataVersion} (${initial.mapData.physicsDataSha256}).`,
        { foundSchema: parsed.schema, foundVersion: parsed.schemaVersion }
      );
    }
    if (typeof td.dataVersion === 'string' && td.dataVersion !== initial.mapData.dataVersion) {
      throw new UnsupportedFlightRecordError(
        'MAP_DATA_VERSION_MISMATCH',
        `RTE Külliyesi dataVersion mismatch: session expects "${initial.mapData.dataVersion}", got "${td.dataVersion}".`,
        { foundSchema: parsed.schema, foundVersion: parsed.schemaVersion }
      );
    }
    const actualSha = computeRtePhysicsDataSha256({
      dataVersion: initial.mapData.dataVersion,
      meta: td.meta,
      heights: td.heights,
      colliders: td.colliders,
    });
    if (actualSha !== initial.mapData.physicsDataSha256.toLowerCase()) {
      throw new UnsupportedFlightRecordError(
        'MAP_DATA_HASH_MISMATCH',
        `RTE Külliyesi physicsDataSha256 mismatch: session expects ${initial.mapData.physicsDataSha256}, got ${actualSha}.`,
        { foundSchema: parsed.schema, foundVersion: parsed.schemaVersion }
      );
    }
    sim.setTerrainContext(createRteTerrainContextFromData({
      meta: td.meta,
      heights: td.heights,
      colliders: td.colliders,
      takeoffPad: td.takeoffPad ?? initial.mapData.takeoffPad ?? null,
    }));
  }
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
