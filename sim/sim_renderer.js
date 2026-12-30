/**
 * SuperNova V-Tail 3D Flight Simulator — Pure WebGL2 Scene, V-Tail UAV Model,
 * Cameras (LOS / Chase / FPV) & Canvas2D HUD Overlay.
 *
 * Pure offline ES module: zero external dependencies, zero CDN URLs,
 * no static import of sim_physics.js (consumes simState contract directly).
 *
 * Coordinate System (PROJECT.md § Interface Contracts 1):
 *   Aerospace { north, east, up } -> WebGL right-handed Y-up [east, up, -north]
 *   Aircraft local frame: +X = right wing, +Y = dorsal up, -Z = nose (forward), +Z = tail (aft)
 */

import { AIRFIELD_BUILDINGS, RUNWAY_SPEC, checkRtePointCollision, sampleRteTerrainHeight } from './sim_airfield.js';
import { evaluateStallWarning } from './sim_scenarios.js';

export const CAMERA_MODES = Object.freeze({
  LOS: 'los',
  CHASE: 'chase',
  FPV: 'fpv',
  HANGAR: 'hangar',
  ORBIT: 'orbit',
  FREE: 'free',
});

export const VISUAL_WEATHER_PRESETS = Object.freeze({
  clear: Object.freeze({ id: 'clear', label: 'Açık (Varsayılan)', cloudCover: 0.42, wetness: 0.0, dusk: 0.0, night: 0.0, precip: 0 }),
  overcast: Object.freeze({ id: 'overcast', label: 'Bulutlu', cloudCover: 0.85, wetness: 0.0, dusk: 0.15, night: 0.0, precip: 0 }),
  dusk: Object.freeze({ id: 'dusk', label: 'Alacakaranlık', cloudCover: 0.52, wetness: 0.0, dusk: 1.0, night: 0.0, precip: 0 }),
  night: Object.freeze({ id: 'night', label: 'Gece', cloudCover: 0.35, wetness: 0.0, dusk: 0.0, night: 1.0, precip: 0 }),
  rain: Object.freeze({ id: 'rain', label: 'Yağmur (Islak Pist)', cloudCover: 0.92, wetness: 0.85, dusk: 0.35, night: 0.0, precip: 1 }),
  snow: Object.freeze({ id: 'snow', label: 'Kar', cloudCover: 0.82, wetness: 0.25, dusk: 0.25, night: 0.0, precip: 2 }),
});

export const DIAGNOSTIC_MODES = Object.freeze({
  final: 0,
  clay: 1,
  albedo: 2,
  normal: 3,
  shadow: 4,
});

// ============================================================================
// 02 Shadow: 4-Cascade Cascaded Shadow Map (CSM) Math Helpers
// ============================================================================

export const CSM_CASCADE_COUNT = 4;

export const DEFAULT_SHADOW_CONFIG = Object.freeze({
  resolution: 4096,
  maxDistance: 180,
  splitLambda: 0.72,
  pcfRadius: 1.35,
});

export const DEFAULT_SSS_CONFIG = Object.freeze({
  intensity: 0.50,
  offsetM: 0.14,
});

// ============================================================================
// 05 Planar Reflection: Optional East-Side Pond Spec & Water Math Helpers
// (Placed on the open east field of modern/valley — completely clear of the
//  runway |x|<=9, AIRFIELD_BUILDINGS x=69.5..105.5 z=-46..-34, windsock & trees)
// ============================================================================

export const WATER_POND_SPEC = Object.freeze({
  centerX: 43.0,
  centerZ: 16.0,
  radiusX: 18.5,
  radiusZ: 27.0,
  waterHeight: 0.0,
  maxDepthM: 2.2,
});

const POND_BOUNDS_MIN = [
  WATER_POND_SPEC.centerX - WATER_POND_SPEC.radiusX * 1.25,
  -2.5,
  WATER_POND_SPEC.centerZ - WATER_POND_SPEC.radiusZ * 1.25,
];
const POND_BOUNDS_MAX = [
  WATER_POND_SPEC.centerX + WATER_POND_SPEC.radiusX * 1.25,
  0.5,
  WATER_POND_SPEC.centerZ + WATER_POND_SPEC.radiusZ * 1.25,
];
const MARMARA_SEA_BOUNDS_MIN = [-2400.0, -1.0, 270.0];
const MARMARA_SEA_BOUNDS_MAX = [2400.0, 1.0, 2400.0];

export const DEFAULT_PLANAR_REFLECTION_CONFIG = Object.freeze({
  resolutionScale: 0.5,
  waterHeight: 0.0,
});

export function computePondNormRadius(x, z, spec = WATER_POND_SPEC) {
  const rx = Math.max(0.1, Number(spec.radiusX) || 18.5);
  const rz = Math.max(0.1, Number(spec.radiusZ) || 27.0);
  const qx = (finiteOr(x, 0) - finiteOr(spec.centerX, 0)) / rx;
  const qz = (finiteOr(z, 0) - finiteOr(spec.centerZ, 0)) / rz;
  const ang = Math.atan2(qz, qx);
  const wobble = 1.0 + 0.07 * Math.sin(2 * ang + 0.6) + 0.05 * Math.cos(3 * ang - 0.9) + 0.03 * Math.sin(5 * ang + 1.4);
  return Math.hypot(qx, qz) / wobble;
}

export function computePondDepthM(x, z, spec = WATER_POND_SPEC) {
  const u = computePondNormRadius(x, z, spec);
  if (u >= 1.0) return 0.0;
  const maxD = Math.max(0.1, finiteOr(spec.maxDepthM, 2.2));
  return maxD * Math.pow(Math.max(0, 1.0 - u * u), 1.35);
}

export function computePlanarReflectionCamera(camEye, camTarget, camUp, waterHeight = 0.0) {
  const wh = finiteOr(waterHeight, 0.0);
  const ex = finiteOr(camEye?.[0], 0), ey = finiteOr(camEye?.[1], 1), ez = finiteOr(camEye?.[2], 0);
  const tx = finiteOr(camTarget?.[0], 0), ty = finiteOr(camTarget?.[1], 0), tz = finiteOr(camTarget?.[2], -1);
  const ux = finiteOr(camUp?.[0], 0), uy = finiteOr(camUp?.[1], 1), uz = finiteOr(camUp?.[2], 0);
  return {
    eye: [ex, 2.0 * wh - ey, ez],
    target: [tx, 2.0 * wh - ty, tz],
    up: [-ux || 0, uy || 0, -uz || 0],
  };
}

export function linearizeDepthJs(depth01, nearP = 0.15, farP = 2500.0) {
  const n = Math.max(0.01, finiteOr(nearP, 0.15));
  const f = Math.max(n + 1.0, finiteOr(farP, 2500.0));
  const zNdc = clamp(finiteOr(depth01, 1.0), 0.0, 1.0) * 2.0 - 1.0;
  return (2.0 * n * f) / Math.max(f + n - zNdc * (f - n), 1e-4);
}

export function computeWaterAbsorption(pathLengthM) {
  const p = Math.max(0.0, finiteOr(pathLengthM, 0.0));
  return [
    Math.exp(-p * 0.62),
    Math.exp(-p * 0.21),
    Math.exp(-p * 0.20),
  ];
}

// ============================================================================
// 06 Water Caustics: Procedural Voronoi Edge-Web Config & Pure-JS Helpers
// ============================================================================

export const DEFAULT_CAUSTICS_CONFIG = Object.freeze({
  intensity: 1.4,
  depthAtten: 0.35,
  ior: 1.33,
  directDimFactor: 0.75,
  bounceMaxHeightM: 6.0,
  bounceStrength: 0.18,
});

function fractJs(v) {
  return v - Math.floor(v);
}

function hash21Js(x, y) {
  let p3x = fractJs(x * 0.1031);
  let p3y = fractJs(y * 0.1031);
  let p3z = fractJs(x * 0.1031);
  const d = p3x * (p3y + 33.33) + p3y * (p3z + 33.33) + p3z * (p3x + 33.33);
  p3x += d; p3y += d; p3z += d;
  return fractJs((p3x + p3y) * p3z);
}

function vNoiseJs(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3.0 - 2.0 * fx);
  const uy = fy * fy * (3.0 - 2.0 * fy);
  const a = hash21Js(ix, iy);
  const b = hash21Js(ix + 1.0, iy);
  const c = hash21Js(ix, iy + 1.0);
  const d = hash21Js(ix + 1.0, iy + 1.0);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

function voronoiCausticLayerJs(px, py, t) {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  let d1 = 8.0;
  let d2 = 8.0;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      const cy = iy + oy;
      const h1 = hash21Js(cx, cy);
      const h2 = hash21Js(cx + 17.3, cy + 29.1);
      const sx = ox + 0.5 + 0.42 * Math.sin(t + 6.2831853 * h1) - fx;
      const sy = oy + 0.5 + 0.42 * Math.sin(t * 0.91 + 6.2831853 * h2) - fy;
      const dist = Math.hypot(sx, sy);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }
  return Math.pow(clamp(1.0 - (d2 - d1) * 1.35, 0.0, 1.0), 7.0);
}

export function computeCausticsPattern(worldX, worldZ, timeS, intensity = DEFAULT_CAUSTICS_CONFIG.intensity) {
  const x = finiteOr(worldX, 0.0);
  const z = finiteOr(worldZ, 0.0);
  const t = finiteOr(timeS, 0.0);
  const wx = (vNoiseJs(x * 0.42 + t * 0.04, z * 0.42 - t * 0.03) - 0.5) * 0.55;
  const wz = (vNoiseJs(x * 0.42 - t * 0.03 + 7.3, z * 0.42 + t * 0.04 + 2.9) - 0.5) * 0.55;
  const pwx = x + wx;
  const pwz = z + wz;
  const a = voronoiCausticLayerJs(pwx * 0.98 + t * 0.06, pwz * 0.98 - t * 0.04, t * 0.65);
  const bx = (0.82 * pwx - 0.57 * pwz) * 1.38 - t * 0.05 + 11.4;
  const bz = (0.57 * pwx + 0.82 * pwz) * 1.38 + t * 0.07 + 5.7;
  const b = voronoiCausticLayerJs(bx, bz, t * 0.52 + 2.1);
  return (a * 0.55 + b * 0.35 + a * b * 2.2) * Math.max(0.0, finiteOr(intensity, DEFAULT_CAUSTICS_CONFIG.intensity));
}

export function computeRefractedCausticProjection(worldPos, sunDir, waterHeight = 0.0, ior = DEFAULT_CAUSTICS_CONFIG.ior) {
  const wx = finiteOr(worldPos?.[0], 0.0);
  const wy = finiteOr(worldPos?.[1], 0.0);
  const wz = finiteOr(worldPos?.[2], 0.0);
  const wh = finiteOr(waterHeight, 0.0);
  const depth = Math.max(0.0, wh - wy);
  let lx = finiteOr(sunDir?.[0], 0.46);
  let ly = finiteOr(sunDir?.[1], 0.58);
  let lz = finiteOr(sunDir?.[2], -0.67);
  const ll = Math.hypot(lx, ly, lz) || 1.0;
  lx /= ll; ly /= ll; lz /= ll;
  const n = Math.max(1.0, finiteOr(ior, DEFAULT_CAUSTICS_CONFIG.ior));
  const rx = lx / n;
  const rz = lz / n;
  const ry = Math.sqrt(Math.max(1.0 - rx * rx - rz * rz, 0.16));
  const step = depth / ry;
  return {
    projX: wx + rx * step,
    projZ: wz + rz * step,
    depth,
  };
}

export function computeUnderwaterCausticFactor(worldPos, normal, sunDir, timeS, waterHeight = 0.0, sunVis = 1.0) {
  const wy = finiteOr(worldPos?.[1], 0.0);
  const wh = finiteOr(waterHeight, 0.0);
  if (wy >= wh) {
    return { pattern: 0, factor: 0, directScale: 1.0, depth: 0, upMask: 0, depthFade: 0 };
  }
  const { projX, projZ, depth } = computeRefractedCausticProjection(worldPos, sunDir, wh, DEFAULT_CAUSTICS_CONFIG.ior);
  let nx = finiteOr(normal?.[0], 0.0);
  let ny = finiteOr(normal?.[1], 1.0);
  let nz = finiteOr(normal?.[2], 0.0);
  const nl = Math.hypot(nx, ny, nz) || 1.0;
  ny /= nl;
  const upMask = Math.max(0.0, ny);
  const depthFade = Math.exp(-depth * DEFAULT_CAUSTICS_CONFIG.depthAtten);
  const edgeFade = smoothstepJs(0.0, 0.04, depth);
  const pattern = computeCausticsPattern(projX, projZ, timeS, DEFAULT_CAUSTICS_CONFIG.intensity);
  const factor = pattern * upMask * depthFade * edgeFade * clamp(finiteOr(sunVis, 1.0), 0.0, 1.0);
  const directScale = 1.0 - (1.0 - DEFAULT_CAUSTICS_CONFIG.directDimFactor) * edgeFade;
  return { pattern, factor, directScale, depth, upMask, depthFade };
}

// ============================================================================
// 07 Volumetric Fog: Config, Regional Zones, Shared GLSL Chunk & Pure-JS Helpers
// ============================================================================

export const DEFAULT_VOLUMETRIC_FOG_CONFIG = Object.freeze({
  maxDist: 170.0,
  steps: 30,
  baseDensity: 0.022,
  baseY: 0.0,
  heightScale: 5.0,
  outsideScale: 0.08,
  wakeRadius: 2.4,
  wakeStrength: 0.78,
  halfRes: false,
  zoneCenter: null,
  zoneRadius: null,
});

export const VOLUMETRIC_FOG_MAP_ZONES = Object.freeze({
  modern: Object.freeze({
    center: Object.freeze([48.0, -14.0]),
    radius: Object.freeze([62.0, 68.0]),
  }),
  valley: Object.freeze({
    center: Object.freeze([44.0, -18.0]),
    radius: Object.freeze([76.0, 80.0]),
  }),
  marmara_kulliye: Object.freeze({
    center: Object.freeze([0.0, 295.0]),
    radius: Object.freeze([160.0, 85.0]),
  }),
  rte_kulliyesi: Object.freeze({
    center: Object.freeze([0.0, 40.0]),
    radius: Object.freeze([650.0, 620.0]),
  }),
  classic: Object.freeze({
    center: Object.freeze([0.0, 0.0]),
    radius: Object.freeze([1.0, 1.0]),
  }),
});

export function snapVolumetricFogSteps(rawSteps) {
  const n = finiteOr(rawSteps, DEFAULT_VOLUMETRIC_FOG_CONFIG.steps);
  const allowed = [12, 16, 24, 30];
  let best = allowed[allowed.length - 1];
  let bestDist = Infinity;
  for (const s of allowed) {
    const d = Math.abs(n - s);
    if (d < bestDist || (d === bestDist && s > best)) {
      bestDist = d;
      best = s;
    }
  }
  return best;
}

export function interleavedGradientNoiseJs(px, py) {
  return fractJs(52.9829189 * fractJs(finiteOr(px, 0) * 0.06711056 + finiteOr(py, 0) * 0.00583715));
}

export function computeVolumetricFogPhase(viewDir, sunDir) {
  let vx = finiteOr(viewDir?.[0], 0), vy = finiteOr(viewDir?.[1], 0), vz = finiteOr(viewDir?.[2], -1);
  let vl = Math.hypot(vx, vy, vz) || 1;
  vx /= vl; vy /= vl; vz /= vl;
  let lx = finiteOr(sunDir?.[0], 0.46), ly = finiteOr(sunDir?.[1], 0.58), lz = finiteOr(sunDir?.[2], -0.67);
  let ll = Math.hypot(lx, ly, lz) || 1;
  lx /= ll; ly /= ll; lz /= ll;
  const c = clamp(vx * lx + vy * ly + vz * lz, 0.0, 1.0);
  return 0.32 + 1.5 * Math.pow(c, 7.0);
}

export function computeReflectionRayStartT(camPos, rayDir, waterHeight = 0.0) {
  const cy = finiteOr(camPos?.[1], 0.0);
  const wh = finiteOr(waterHeight, 0.0);
  const ry = finiteOr(rayDir?.[1], 0.0);
  if (cy < wh) {
    if (ry <= 1e-4) return Infinity;
    return Math.max(0.0, (wh - cy) / ry);
  }
  return 0.0;
}

export function computeWakeClearFactor(worldPos, wakePts, radius = DEFAULT_VOLUMETRIC_FOG_CONFIG.wakeRadius, strength = DEFAULT_VOLUMETRIC_FOG_CONFIG.wakeStrength) {
  if (!Array.isArray(wakePts) || wakePts.length < 2) return 1.0;
  const px = finiteOr(worldPos?.[0], 0), py = finiteOr(worldPos?.[1], 0), pz = finiteOr(worldPos?.[2], 0);
  const rBase = Math.max(0.25, finiteOr(radius, DEFAULT_VOLUMETRIC_FOG_CONFIG.wakeRadius));
  const str = clamp(finiteOr(strength, DEFAULT_VOLUMETRIC_FOG_CONFIG.wakeStrength), 0.0, 1.0);
  let bestClear = 0.0;
  const segCount = Math.min(wakePts.length - 1, 5);
  for (let i = 0; i < segCount; i++) {
    const a = wakePts[i];
    const b = wakePts[i + 1];
    if (!a || !b) continue;
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const apx = px - a[0], apy = py - a[1], apz = pz - a[2];
    const abLenSq = abx * abx + aby * aby + abz * abz;
    const u = abLenSq > 1e-6 ? clamp((apx * abx + apy * aby + apz * abz) / abLenSq, 0.0, 1.0) : 0.0;
    const dx = px - (a[0] + abx * u);
    const dy = py - (a[1] + aby * u);
    const dz = pz - (a[2] + abz * u);
    const age = (i + u) / segCount;
    const rSeg = rBase * (0.85 + 0.55 * age);
    const dist = Math.hypot(dx, dy, dz);
    const inside = 1.0 - smoothstepJs(rSeg * 0.25, rSeg, dist);
    const ageFade = 1.0 - 0.65 * age;
    const c = inside * ageFade;
    if (c > bestClear) bestClear = c;
  }
  return 1.0 - str * bestClear;
}

export function computeVolumetricFogDensity(worldPos, cfg = DEFAULT_VOLUMETRIC_FOG_CONFIG, wakePts = [], timeS = 0.0, mapId = 'modern') {
  const px = finiteOr(worldPos?.[0], 0);
  const py = finiteOr(worldPos?.[1], 0);
  const pz = finiteOr(worldPos?.[2], 0);
  const baseDensity = Math.max(0.0, finiteOr(cfg?.baseDensity, DEFAULT_VOLUMETRIC_FOG_CONFIG.baseDensity));
  const baseY = finiteOr(cfg?.baseY, DEFAULT_VOLUMETRIC_FOG_CONFIG.baseY);
  const heightScale = Math.max(0.25, finiteOr(cfg?.heightScale, DEFAULT_VOLUMETRIC_FOG_CONFIG.heightScale));
  const outsideScale = clamp(finiteOr(cfg?.outsideScale, DEFAULT_VOLUMETRIC_FOG_CONFIG.outsideScale), 0.0, 1.0);
  const hAtten = Math.exp(-Math.max(py - baseY, 0.0) / heightScale);
  if (hAtten < 0.003) return 0.0;
  const preset = Object.hasOwn(VOLUMETRIC_FOG_MAP_ZONES, mapId) ? VOLUMETRIC_FOG_MAP_ZONES[mapId] : VOLUMETRIC_FOG_MAP_ZONES.modern;
  const zc = Array.isArray(cfg?.zoneCenter) && cfg.zoneCenter.length === 2 ? cfg.zoneCenter : preset.center;
  const zr = Array.isArray(cfg?.zoneRadius) && cfg.zoneRadius.length === 2 ? cfg.zoneRadius : preset.radius;
  const zq = Math.hypot((px - zc[0]) / Math.max(1.0, zr[0]), (pz - zc[1]) / Math.max(1.0, zr[1]));
  const zoneMask = 1.0 - smoothstepJs(0.65, 1.15, zq);
  const regScale = lerp(outsideScale, 1.0, zoneMask);
  const t = finiteOr(timeS, 0.0);
  const n1 = vNoiseJs(px * 0.022 + t * 0.018 + py * 0.06, pz * 0.022 - t * 0.011 - py * 0.04);
  const n2 = vNoiseJs(px * 0.058 - t * 0.026 + 17.3 - py * 0.11, pz * 0.058 + t * 0.019 + 9.1 + py * 0.08);
  const cloud = lerp(0.45, 1.38, 0.65 * n1 + 0.35 * n2);
  const wake = computeWakeClearFactor(worldPos, wakePts, cfg?.wakeRadius, cfg?.wakeStrength);
  return baseDensity * hAtten * regScale * cloud * wake;
}

export const VOLUMETRIC_FOG_GLSL_CHUNK = `
uniform float uVolFogEnabled;
uniform float uVolFogInline;
uniform float uFogMaxDist;
uniform int uVolFogSteps;
uniform float uFogBaseDensity;
uniform float uFogBaseY;
uniform float uFogHeightScale;
uniform vec2 uFogZoneCenter;
uniform vec2 uFogZoneRadius;
uniform float uFogOutsideScale;
uniform float uVolFogIsReflection;
uniform float uVolFogWaterHeight;
uniform vec3 uFogWakePts[6];
uniform float uFogWakeCount;
uniform float uFogWakeRadius;
uniform float uFogWakeStrength;

float volFogHashInt(ivec2 ip) {
  uvec2 q = uvec2(ip) + uvec2(374761393U, 668265263U);
  q = (q ^ (q >> 13U)) * 1274126177U;
  uint h = q.x ^ (q.y * 2246822519U);
  h = (h ^ (h >> 16U)) * 3266489917U;
  h ^= (h >> 16U);
  return float(h & 0x00FFFFFFU) * (1.0 / 16777215.0);
}

float volFogNoise2D(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = clamp(p - vec2(i), 0.0, 1.0);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(volFogHashInt(i), volFogHashInt(i + ivec2(1, 0)), u.x),
    mix(volFogHashInt(i + ivec2(0, 1)), volFogHashInt(i + ivec2(1, 1)), u.x),
    u.y
  );
}

float InterleavedGradientNoise(vec2 pixel) {
  vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(pixel, magic.xy)));
}

vec4 volFogProjectCsm(int layer, vec3 p) {
  if (layer == 0) return uLightViewProj[0] * vec4(p, 1.0);
  if (layer == 1) return uLightViewProj[1] * vec4(p, 1.0);
  if (layer == 2) return uLightViewProj[2] * vec4(p, 1.0);
  return uLightViewProj[3] * vec4(p, 1.0);
}

float sampleVolFogShadowDir(vec3 p, vec3 camFwdN) {
  if (uShadowsEnabled < 0.5 || uUseShadowMap < 0.5) return 1.0;
  float viewDepth = dot(p - uShadowCamPos, camFwdN);
  if (viewDepth < 0.0 || viewDepth > uShadowMaxDist) return 1.0;
  int layer = 3;
  if (viewDepth <= uCascadeSplits.x) layer = 0;
  else if (viewDepth <= uCascadeSplits.y) layer = 1;
  else if (viewDepth <= uCascadeSplits.z) layer = 2;
  vec4 lp = volFogProjectCsm(layer, p);
  vec3 proj = lp.xyz / max(lp.w, 1e-5) * 0.5 + 0.5;
  if (proj.x < 0.001 || proj.x > 0.999 || proj.y < 0.001 || proj.y > 0.999 || proj.z > 0.999 || proj.z < 0.0001) return 1.0;
  float mapDepth = texture(uShadowMap, vec3(proj.xy, float(layer))).r;
  float lit = (proj.z - 0.0005 <= mapDepth) ? 1.0 : 0.0;
  float fade = smoothstep(uShadowMaxDist * 0.86, uShadowMaxDist, viewDepth);
  return mix(lit, 1.0, fade);
}

float sampleVolFogShadow(vec3 p) {
  return sampleVolFogShadowDir(p, normalize(uCamForward));
}

float volFogWakeClear(vec3 p) {
  if (uFogWakeCount < 1.5 || uFogWakeStrength < 0.001) return 1.0;
  vec3 dHead = p - uFogWakePts[0];
  if (dot(dHead, dHead) > 100.0) return 1.0;
  float bestClear = 0.0;
  float rBase = uFogWakeRadius;
  // Compact unrolled 3-segment wake check (avoids nested dynamic loop register spill in D3D11 ps_5_0)
  vec3 ab0 = uFogWakePts[1] - uFogWakePts[0];
  float u0 = clamp(dot(p - uFogWakePts[0], ab0) / max(dot(ab0, ab0), 1e-6), 0.0, 1.0);
  bestClear = max(bestClear, (1.0 - smoothstep(rBase * 0.21, rBase * 0.85, length(p - (uFogWakePts[0] + ab0 * u0)))));
  if (uFogWakeCount > 2.5) {
    vec3 ab1 = uFogWakePts[2] - uFogWakePts[1];
    float u1 = clamp(dot(p - uFogWakePts[1], ab1) / max(dot(ab1, ab1), 1e-6), 0.0, 1.0);
    bestClear = max(bestClear, (1.0 - smoothstep(rBase * 0.28, rBase * 1.12, length(p - (uFogWakePts[1] + ab1 * u1)))) * 0.78);
  }
  if (uFogWakeCount > 3.5) {
    vec3 ab2 = uFogWakePts[3] - uFogWakePts[2];
    float u2 = clamp(dot(p - uFogWakePts[2], ab2) / max(dot(ab2, ab2), 1e-6), 0.0, 1.0);
    bestClear = max(bestClear, (1.0 - smoothstep(rBase * 0.34, rBase * 1.38, length(p - (uFogWakePts[2] + ab2 * u2)))) * 0.56);
  }
  return 1.0 - uFogWakeStrength * bestClear;
}

float volFogDensityAtFast(vec3 p, float t, bool fastOctave, bool checkWake, float invHeightScale, vec2 invZoneRadius) {
  float hAtten = exp(-max(p.y - uFogBaseY, 0.0) * invHeightScale);
  if (hAtten < 0.003) return 0.0;
  vec2 zq = (p.xz - uFogZoneCenter) * invZoneRadius;
  float zoneMask = 1.0 - smoothstep(0.65, 1.15, length(zq));
  float regScale = mix(uFogOutsideScale, 1.0, zoneMask);
  vec2 p1 = p.xz * 0.022 + vec2(t * 0.018, -t * 0.011) + vec2(p.y * 0.06, -p.y * 0.04);
  float n1 = volFogNoise2D(p1);
  float nMix = n1;
  if (!fastOctave) {
    vec2 p2 = p.xz * 0.058 + vec2(-t * 0.026, t * 0.019) + vec2(17.3 - p.y * 0.11, 9.1 + p.y * 0.08);
    nMix = 0.65 * n1 + 0.35 * volFogNoise2D(p2);
  }
  float cloud = mix(0.45, 1.38, nMix);
  float wake = checkWake ? volFogWakeClear(p) : 1.0;
  return uFogBaseDensity * hAtten * regScale * cloud * wake;
}

vec4 evalVolumetricFog(vec3 camPos, vec3 rayDir, float surfaceDist, vec3 sunDir, float nightFactor, float warmTint) {
  if (uVolFogEnabled < 0.5) return vec4(0.0, 0.0, 0.0, 1.0);
  float tStart = 0.0;
  if (uVolFogIsReflection > 0.5) {
    if (camPos.y < uVolFogWaterHeight) {
      if (rayDir.y <= 1e-4) return vec4(0.0, 0.0, 0.0, 1.0);
      tStart = max(0.0, (uVolFogWaterHeight - camPos.y) / rayDir.y);
    }
  }
  float marchLen = min(max(0.0, surfaceDist - tStart), max(uFogMaxDist, 1.0));
  if (marchLen < 0.05) return vec4(0.0, 0.0, 0.0, 1.0);
  float invHeightScale = 1.0 / max(uFogHeightScale, 0.25);
  vec2 invZoneRadius = 1.0 / max(uFogZoneRadius, vec2(1.0));
  float fogTopY = uFogBaseY + max(uFogHeightScale, 0.25) * 6.0;
  if (camPos.y > fogTopY && rayDir.y >= 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
  // Per-ray bounding sphere check against aircraft propwash wake (skips wake math on ~95% of rays!)
  bool rayHitsWake = false;
  if (uFogWakeCount > 1.5 && uFogWakeStrength > 0.001) {
    vec3 toWake = uFogWakePts[0] - camPos;
    float tProj = clamp(dot(toWake, rayDir), 0.0, marchLen);
    vec3 closest = toWake - rayDir * tProj;
    rayHitsWake = dot(closest, closest) < 121.0;
  }
  vec3 L = normalize(sunDir);
  vec3 camFwdN = normalize(uCamForward);
  float phase = 0.32 + 1.5 * pow(clamp(dot(rayDir, L), 0.0, 1.0), 7.0);
  vec3 sunColorOnly = mix(vec3(1.0, 0.91, 0.76), vec3(1.0, 0.80, 0.54), warmTint);
  sunColorOnly = mix(sunColorOnly, vec3(0.28, 0.34, 0.52), nightFactor);
  vec3 shadowFogCol = vec3(0.15, 0.17, 0.23) * (1.0 - nightFactor * 0.68);
  vec3 litFogCol = sunColorOnly * phase * 1.15;
  int steps = clamp(uVolFogSteps, 8, 30);
  bool isLongMarch = (uFogMaxDist > 400.0);
  if (isLongMarch && steps <= 12) steps = 9;
  float invSteps = 1.0 / float(steps);
  float jitter = InterleavedGradientNoise(gl_FragCoord.xy);
  int shadowStride = isLongMarch ? 4 : 2;
  int nextShadowStep = 0;
  bool hasShadowSample = false;
  vec3 accumLight = vec3(0.0);
  float transmittance = 1.0;
  float prevFrac = 0.0;
  float lastSunVis = 1.0;
  for (int i = 0; i < 30; i++) {
    if (i >= steps) break;
    float tN = float(i + 1) * invSteps;
    float nextFrac = tN * tN * (0.45 + 0.55 * tN);
    float t0 = tStart + marchLen * prevFrac;
    float t1 = tStart + marchLen * nextFrac;
    float dt = t1 - t0;
    prevFrac = nextFrac;
    float tSample = mix(t0, t1, jitter);
    vec3 p = camPos + rayDir * tSample;
    if (p.y > fogTopY) continue;
    float dens = volFogDensityAtFast(p, uTime, isLongMarch || i >= 4, rayHitsWake && tSample < 22.0, invHeightScale, invZoneRadius);
    if (dens > 1e-5) {
      if (tSample > uShadowMaxDist) {
        lastSunVis = 1.0;
      } else if (dens > 0.0004 && i >= nextShadowStep) {
        float visSample = sampleVolFogShadowDir(p, camFwdN);
        lastSunVis = hasShadowSample ? mix(lastSunVis, visSample, 0.72) : visSample;
        hasShadowSample = true;
        nextShadowStep = i + shadowStride;
      }
      vec3 stepCol = mix(shadowFogCol, litFogCol, lastSunVis);
      float stepTrans = exp(-dens * dt);
      accumLight += transmittance * stepCol * (1.0 - stepTrans);
      transmittance *= stepTrans;
      if (transmittance < 0.03) break;
    }
  }
  return vec4(accumLight, transmittance);
}
`;

export const VOLUMETRIC_FOG_PASS_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

#define CSM_CASCADES 4

in vec2 vUv;

uniform sampler2D uSceneDepthTex;
uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform vec3 uShadowCamPos;
uniform vec3 uCamForward;
uniform vec3 uSunDir;
uniform float uTime;
uniform float uNightFactor;
uniform float uWarmTint;
uniform float uUseShadowMap;
uniform float uShadowsEnabled;
uniform float uShadowMaxDist;
uniform mat4 uLightViewProj[CSM_CASCADES];
uniform vec4 uCascadeSplits;
uniform highp sampler2DArray uShadowMap;

out vec4 fragColor;

${VOLUMETRIC_FOG_GLSL_CHUNK}

void main() {
  float d = texture(uSceneDepthTex, vUv).r;
  vec2 ndcXy = vUv * 2.0 - 1.0;
  bool isSky = d >= 0.999995;
  float zNdc = min(d * 2.0 - 1.0, 0.99999);
  vec4 wpH = uInvViewProj * vec4(ndcXy, zNdc, 1.0);
  vec3 wp = wpH.xyz / max(abs(wpH.w), 1e-6);
  vec3 toP = wp - uCamPos;
  float rawDist = length(toP);
  vec3 rayDir = rawDist > 1e-4 ? toP / rawDist : uCamForward;
  float surfDist = isSky ? uFogMaxDist : rawDist;
  vec4 vf = evalVolumetricFog(uCamPos, rayDir, surfDist, uSunDir, uNightFactor, uWarmTint);
  vec3 safeRgb = clamp(vec3(
    (isnan(vf.r) || isinf(vf.r)) ? 0.0 : vf.r,
    (isnan(vf.g) || isinf(vf.g)) ? 0.0 : vf.g,
    (isnan(vf.b) || isinf(vf.b)) ? 0.0 : vf.b
  ), vec3(0.0), vec3(16.0));
  float safeA = (isnan(vf.a) || isinf(vf.a)) ? 1.0 : clamp(vf.a, 0.0, 1.0);
  fragColor = vec4(safeRgb, safeA);
}
`;

export const VOLUMETRIC_FOG_APPLY_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uFogTex;
uniform vec2 uFogTexelSize;

out vec4 fragColor;

void main() {
  vec4 c = texture(uFogTex, vUv);
  vec2 h = uFogTexelSize * 0.5;
  vec4 s0 = texture(uFogTex, vUv + vec2(-h.x, -h.y));
  vec4 s1 = texture(uFogTex, vUv + vec2( h.x, -h.y));
  vec4 s2 = texture(uFogTex, vUv + vec2(-h.x,  h.y));
  vec4 s3 = texture(uFogTex, vUv + vec2( h.x,  h.y));
  float w0 = 1.0 / (0.04 + abs(s0.a - c.a) * 14.0);
  float w1 = 1.0 / (0.04 + abs(s1.a - c.a) * 14.0);
  float w2 = 1.0 / (0.04 + abs(s2.a - c.a) * 14.0);
  float w3 = 1.0 / (0.04 + abs(s3.a - c.a) * 14.0);
  float wc = 50.0;
  vec4 num = c * wc + s0 * w0 + s1 * w1 + s2 * w2 + s3 * w3;
  float den = wc + w0 + w1 + w2 + w3;
  fragColor = num / max(den, 1e-5);
}
`;

// ============================================================================
// 08 Emissive Bloom: HDR RGBA16F Config, Color-Preserving ACES, Bloom & Flare
// ============================================================================

export const DEFAULT_BLOOM_CONFIG = Object.freeze({
  threshold: 1.1,
  softKnee: 0.10,
  intensity: 1.4,
  spread: 0.7,
  mipLevels: 5,
});

export const FLARE_HDR_COLORS = Object.freeze({
  edge: Object.freeze([0.85, 0.075, 0.012]),
  mid: Object.freeze([3.6, 0.95, 0.09]),
  core: Object.freeze([7.0, 3.1, 0.45]),
  particleCount: 76,
});

export function evalBloomBrightPassJs(rgb, threshold = DEFAULT_BLOOM_CONFIG.threshold, softKnee = DEFAULT_BLOOM_CONFIG.softKnee) {
  const r = Math.max(0, finiteOr(rgb?.[0], 0));
  const g = Math.max(0, finiteOr(rgb?.[1], 0));
  const b = Math.max(0, finiteOr(rgb?.[2], 0));
  const thr = Math.max(0.05, finiteOr(threshold, DEFAULT_BLOOM_CONFIG.threshold));
  const sk = clamp(finiteOr(softKnee, DEFAULT_BLOOM_CONFIG.softKnee), 0.0, 1.0);
  const br = Math.max(r, g, b);
  const knee = thr * sk;
  const softRaw = clamp(br - thr + knee, 0.0, 2.0 * knee);
  const soft = (softRaw * softRaw) / Math.max(4.0 * knee, 1e-5);
  const contrib = Math.max(soft, br - thr) / Math.max(br, 1e-5);
  return [r * contrib, g * contrib, b * contrib];
}

function acesCurveJs(x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

export function toneMapHdrColorPreservingJs(rgb) {
  const r = Math.max(0, finiteOr(rgb?.[0], 0));
  const g = Math.max(0, finiteOr(rgb?.[1], 0));
  const b = Math.max(0, finiteOr(rgb?.[2], 0));
  const maxC = Math.max(r, g, b);
  const aR = acesCurveJs(r), aG = acesCurveJs(g), aB = acesCurveJs(b);
  if (maxC <= 0.95) return [aR, aG, aB];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const tmLum = acesCurveJs(Math.max(lum, maxC * 0.72));
  const scale = tmLum / Math.max(maxC, 1e-5);
  const pR = clamp(r * scale * 1.04, 0.0, 1.0);
  const pG = clamp(g * scale * 1.04, 0.0, 1.0);
  const pB = clamp(b * scale * 1.04, 0.0, 1.0);
  const hot = smoothstepJs(0.95, 2.8, maxC);
  const mixF = 0.62 * hot;
  return [lerp(aR, pR, mixF), lerp(aG, pG, mixF), lerp(aB, pB, mixF)];
}

export function linearToSrgbJs(rgb) {
  return [
    Math.pow(clamp(finiteOr(rgb?.[0], 0), 0, 1), 1.0 / 2.2),
    Math.pow(clamp(finiteOr(rgb?.[1], 0), 0, 1), 1.0 / 2.2),
    Math.pow(clamp(finiteOr(rgb?.[2], 0), 0, 1), 1.0 / 2.2),
  ];
}

export function computeAircraftStrobeIntensity(timeS) {
  const p = fractJs(finiteOr(timeS, 0));
  // Double-flash aviation strobe: ON during [0.00..0.12] and [0.18..0.30] -> active at t=4.20 s
  if (p <= 0.12 || (p >= 0.18 && p <= 0.30)) return 1.0;
  return 0.0;
}

export function computeFlarePointLight(emitterPos, emitterDir, timeS, enabled = false, groundY = 0) {
  if (!enabled || !Array.isArray(emitterPos) || emitterPos.length < 3) {
    return { pos: [0, 0, 0], color: [0, 0, 0], active: false };
  }
  const t = finiteOr(timeS, 0);
  const gy = finiteOr(groundY, 0);
  const dx = finiteOr(emitterDir?.[0], 0), dy = finiteOr(emitterDir?.[1], 0.5), dz = finiteOr(emitterDir?.[2], 0.85);
  const dl = Math.hypot(dx, dy, dz) || 1;
  const flick = 1.0 + 0.18 * Math.sin(t * 23.0) + 0.12 * Math.sin(t * 37.3 + 1.1);
  return {
    pos: [
      finiteOr(emitterPos[0], 0) + (dx / dl) * 0.48,
      Math.max(gy + 0.28, finiteOr(emitterPos[1], 0) + (dy / dl) * 0.48),
      finiteOr(emitterPos[2], 0) + (dz / dl) * 0.48,
    ],
    color: [3.2 * flick, 1.05 * flick, 0.22 * flick],
    active: true,
  };
}

export const BLOOM_BRIGHT_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSrcTex;
uniform float uThreshold;
uniform float uSoftKnee;

out vec4 fragColor;

vec3 sanitizeHdrBright(vec3 c) {
  return clamp(vec3(
    (isnan(c.r) || isinf(c.r)) ? 0.0 : c.r,
    (isnan(c.g) || isinf(c.g)) ? 0.0 : c.g,
    (isnan(c.b) || isinf(c.b)) ? 0.0 : c.b
  ), vec3(0.0), vec3(32.0));
}

void main() {
  vec3 c = sanitizeHdrBright(texture(uSrcTex, vUv).rgb);
  // Clamp extreme single-pixel spikes to keep mip chain numerically stable
  c = min(c, vec3(24.0));
  float br = max(c.r, max(c.g, c.b));
  float knee = max(uThreshold * uSoftKnee, 1e-4);
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / max(4.0 * knee, 1e-5);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-5);
  fragColor = vec4(c * contrib, 1.0);
}
`;

export const BLOOM_DOWN_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSrcTex;
uniform vec2 uTexelSize;
uniform float uKarisWeight;

out vec4 fragColor;

vec3 sanitizeHdrDown(vec3 c) {
  return clamp(vec3(
    (isnan(c.r) || isinf(c.r)) ? 0.0 : c.r,
    (isnan(c.g) || isinf(c.g)) ? 0.0 : c.g,
    (isnan(c.b) || isinf(c.b)) ? 0.0 : c.b
  ), vec3(0.0), vec3(32.0));
}

float karisW(vec3 c) {
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return 1.0 / (1.0 + max(lum, 0.0));
}

void main() {
  vec2 t = uTexelSize;
  vec3 a = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2(-2.0,  2.0)).rgb);
  vec3 b = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2( 0.0,  2.0)).rgb);
  vec3 c = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2( 2.0,  2.0)).rgb);
  vec3 d = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2(-2.0,  0.0)).rgb);
  vec3 e = sanitizeHdrDown(texture(uSrcTex, vUv).rgb);
  vec3 f = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2( 2.0,  0.0)).rgb);
  vec3 g = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2(-2.0, -2.0)).rgb);
  vec3 h = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2( 0.0, -2.0)).rgb);
  vec3 i = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2( 2.0, -2.0)).rgb);
  vec3 j = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2(-1.0,  1.0)).rgb);
  vec3 k = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2( 1.0,  1.0)).rgb);
  vec3 l = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2(-1.0, -1.0)).rgb);
  vec3 m = sanitizeHdrDown(texture(uSrcTex, vUv + t * vec2( 1.0, -1.0)).rgb);

  vec3 res;
  if (uKarisWeight > 0.5) {
    vec3 g0 = (a + b + d + e) * 0.25;
    vec3 g1 = (b + c + e + f) * 0.25;
    vec3 g2 = (d + e + g + h) * 0.25;
    vec3 g3 = (e + f + h + i) * 0.25;
    vec3 g4 = (j + k + l + m) * 0.25;
    float w0 = karisW(g0) * 0.125;
    float w1 = karisW(g1) * 0.125;
    float w2 = karisW(g2) * 0.125;
    float w3 = karisW(g3) * 0.125;
    float w4 = karisW(g4) * 0.5;
    res = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / max(w0 + w1 + w2 + w3 + w4, 1e-5);
  } else {
    res = e * 0.125;
    res += (a + c + g + i) * 0.03125;
    res += (b + d + f + h) * 0.0625;
    res += (j + k + l + m) * 0.125;
  }
  fragColor = vec4(sanitizeHdrDown(res), 1.0);
}
`;

export const BLOOM_UP_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uCurrTex;
uniform sampler2D uUpTex;
uniform vec2 uTexelSize;
uniform float uSpread;

out vec4 fragColor;

vec3 sanitizeHdrUp(vec3 c) {
  return clamp(vec3(
    (isnan(c.r) || isinf(c.r)) ? 0.0 : c.r,
    (isnan(c.g) || isinf(c.g)) ? 0.0 : c.g,
    (isnan(c.b) || isinf(c.b)) ? 0.0 : c.b
  ), vec3(0.0), vec3(32.0));
}

void main() {
  vec2 r = uTexelSize * (0.85 + 0.65 * uSpread);
  vec3 up = sanitizeHdrUp(texture(uUpTex, vUv + r * vec2(-1.0,  1.0)).rgb);
  up += sanitizeHdrUp(texture(uUpTex, vUv + r * vec2( 0.0,  1.0)).rgb) * 2.0;
  up += sanitizeHdrUp(texture(uUpTex, vUv + r * vec2( 1.0,  1.0)).rgb);
  up += sanitizeHdrUp(texture(uUpTex, vUv + r * vec2(-1.0,  0.0)).rgb) * 2.0;
  up += sanitizeHdrUp(texture(uUpTex, vUv).rgb) * 4.0;
  up += sanitizeHdrUp(texture(uUpTex, vUv + r * vec2( 1.0,  0.0)).rgb) * 2.0;
  up += sanitizeHdrUp(texture(uUpTex, vUv + r * vec2(-1.0, -1.0)).rgb);
  up += sanitizeHdrUp(texture(uUpTex, vUv + r * vec2( 0.0, -1.0)).rgb) * 2.0;
  up += sanitizeHdrUp(texture(uUpTex, vUv + r * vec2( 1.0, -1.0)).rgb);
  up /= 16.0;

  vec3 curr = sanitizeHdrUp(texture(uCurrTex, vUv).rgb);
  vec3 outCol = curr * (1.0 - 0.35 * uSpread) + up * (0.72 * uSpread);
  fragColor = vec4(sanitizeHdrUp(outCol), 1.0);
}
`;

export const HDR_COMPOSITE_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uHdrSceneTex;
uniform sampler2D uBloomTex;
uniform float uBloomEnabled;
uniform float uBloomIntensity;

out vec4 fragColor;

vec3 acesStd(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 toneMapHdrColorPreserving(vec3 c) {
  c = max(c, vec3(0.0));
  float maxC = max(c.r, max(c.g, c.b));
  vec3 acesCol = acesStd(c);
  if (maxC <= 0.95) return acesCol;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float tmLum = acesStd(vec3(max(lum, maxC * 0.72))).r;
  vec3 huePres = clamp(c * (tmLum / max(maxC, 1e-5)) * 1.04, 0.0, 1.0);
  float hot = smoothstep(0.95, 2.8, maxC);
  return mix(acesCol, huePres, 0.62 * hot);
}

vec3 sanitizeHdrComp(vec3 c) {
  return clamp(vec3(
    (isnan(c.r) || isinf(c.r)) ? 0.0 : c.r,
    (isnan(c.g) || isinf(c.g)) ? 0.0 : c.g,
    (isnan(c.b) || isinf(c.b)) ? 0.0 : c.b
  ), vec3(0.0), vec3(32.0));
}

void main() {
  vec3 sceneHdr = sanitizeHdrComp(texture(uHdrSceneTex, vUv).rgb);
  vec3 bloomHdr = (uBloomEnabled > 0.5) ? sanitizeHdrComp(texture(uBloomTex, vUv).rgb) : vec3(0.0);
  vec3 hdr = sceneHdr + bloomHdr * (uBloomIntensity * 0.46);
  vec3 mapped = max(toneMapHdrColorPreserving(hdr), vec3(1e-6));
  fragColor = vec4(pow(mapped, vec3(1.0 / 2.2)), 1.0);
}
`;

export const FXAA_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uTex;
uniform vec2 uTexelSize;

out vec4 fragColor;

float lumaOf(vec3 rgb) {
  return dot(rgb, vec3(0.299, 0.587, 0.114));
}

void main() {
  vec3 rgbM  = texture(uTex, vUv).rgb;
  vec3 rgbNW = texture(uTex, vUv + vec2(-1.0, -1.0) * uTexelSize).rgb;
  vec3 rgbNE = texture(uTex, vUv + vec2( 1.0, -1.0) * uTexelSize).rgb;
  vec3 rgbSW = texture(uTex, vUv + vec2(-1.0,  1.0) * uTexelSize).rgb;
  vec3 rgbSE = texture(uTex, vUv + vec2( 1.0,  1.0) * uTexelSize).rgb;

  float lM  = lumaOf(rgbM);
  float lNW = lumaOf(rgbNW);
  float lNE = lumaOf(rgbNE);
  float lSW = lumaOf(rgbSW);
  float lSE = lumaOf(rgbSE);

  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  float lRange = lMax - lMin;

  if (lRange < max(0.0312, lMax * 0.125)) {
    fragColor = vec4(rgbM, 1.0);
    return;
  }

  vec2 dir;
  dir.x = -((lNW + lNE) - (lSW + lSE));
  dir.y =  ((lNW + lSW) - (lNE + lSE));

  float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * uTexelSize;

  vec3 rgbA = 0.5 * (
    texture(uTex, vUv + dir * (1.0 / 3.0 - 0.5)).rgb +
    texture(uTex, vUv + dir * (2.0 / 3.0 - 0.5)).rgb
  );
  vec3 rgbB = rgbA * 0.5 + 0.25 * (
    texture(uTex, vUv + dir * -0.5).rgb +
    texture(uTex, vUv + dir *  0.5).rgb
  );

  float lB = lumaOf(rgbB);
  vec3 outRgb = (lB < lMin || lB > lMax) ? rgbA : rgbB;
  fragColor = vec4(outRgb, 1.0);
}
`;

export const FLARE_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSeed;

uniform mat4 uViewProj;
uniform vec3 uEmitterPos;
uniform vec3 uEmitterDir;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTime;

out vec2 vUv;
out float vAge;
out float vHeat;
out float vPhase;

void main() {
  float life = 0.75 + 0.35 * fract(aSeed.x * 7.31);
  float age = fract(uTime * 1.65 / life + aSeed.x);
  vec3 dir = normalize(uEmitterDir);
  vec3 refUp = abs(dir.y) > 0.92 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 tanA = normalize(cross(refUp, dir));
  vec3 tanB = normalize(cross(dir, tanA));

  // Fast & tight at nozzle exit, opening into a compact conical plume downstream
  float distAlong = pow(age, 0.80) * 1.48;
  float coneSpread = (0.012 + pow(age, 1.25) * 0.28) * aSeed.z;
  float swirl = aSeed.y + uTime * 2.4 + age * 2.6;
  vec3 radial = (tanA * cos(swirl) + tanB * sin(swirl)) * coneSpread;
  vec3 buoyancy = vec3(0.0, age * age * 0.24, 0.0);
  vec3 center = uEmitterPos + dir * distAlong + radial + buoyancy;

  float size = mix(0.068, 0.21, age) * (0.78 + 0.36 * aSeed.w);
  vec3 wp = center + (uCamRight * aCorner.x * 0.68 + uCamUp * aCorner.y * 1.08) * size;
  vUv = aCorner * 0.5 + 0.5;
  vAge = age;
  vHeat = clamp((1.0 - age * 0.78) * (1.0 - 0.58 * aSeed.z), 0.0, 1.0);
  vPhase = aSeed.x * 31.7 + aSeed.y;
  gl_Position = uViewProj * vec4(wp, 1.0);
}
`;

export const FLARE_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
in float vAge;
in float vHeat;
in float vPhase;

uniform float uTime;
uniform float uHdrOutput;

out vec4 fragColor;

float flareHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float flareNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(flareHash(i), flareHash(i + vec2(1.0, 0.0)), u.x),
    mix(flareHash(i + vec2(0.0, 1.0)), flareHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

vec3 acesFlare(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 q = vUv * 2.0 - 1.0;
  float y01 = clamp(vUv.y, 0.0, 1.0);

  // Flowing noise curl bends the upper flame into 2-3 licking tongues
  float curl = (flareNoise(vec2(y01 * 3.8 - uTime * 5.2, vPhase)) - 0.5) * 0.55 * y01;
  float x = q.x - curl;

  // Rounded full base, tapering cleanly to a split tip
  float halfWidth = mix(0.68, 0.12, pow(y01, 0.85)) * smoothstep(0.0, 0.18, y01);
  float tongues = 0.65 + 0.35 * sin(x * 7.8 + y01 * 6.5 - uTime * 8.5 + vPhase);
  float tipMask = 1.0 - smoothstep(0.55, 1.0, y01 * mix(1.0, 1.28, 1.0 - tongues));
  float bodyDist = abs(x) / max(halfWidth, 0.05);
  float shape = (1.0 - smoothstep(0.45, 1.02, bodyDist)) * tipMask;

  // Round bottom bowl
  float baseRound = 1.0 - smoothstep(0.0, 0.72, length(vec2(q.x * 1.15, (q.y + 0.42) * 1.4)));
  shape = max(shape, baseRound * (1.0 - smoothstep(0.15, 0.45, y01)));
  shape *= (1.0 - smoothstep(0.75, 1.0, vAge));

  if (shape < 0.22) discard;

  float localHeat = clamp(shape * (0.58 + 0.72 * vHeat) * (1.0 - y01 * 0.34), 0.0, 1.0);
  // Push hottest flame cores slightly forward in depth so overlapping billboards fuse seamlessly
  gl_FragDepth = clamp(gl_FragCoord.z - localHeat * 0.00055, 0.0001, 0.9999);

  vec3 colEdge = vec3(0.85, 0.075, 0.012);
  vec3 colMid = vec3(3.6, 0.95, 0.09);
  vec3 colCore = vec3(7.0, 3.1, 0.45);
  vec3 hdrCol = mix(colEdge, colMid, smoothstep(0.08, 0.42, localHeat));
  // Core strictly at the very center of the plume; bulk stays rich orange-amber mid color
  hdrCol = mix(hdrCol, colCore, smoothstep(0.74, 0.94, localHeat));

  if (uHdrOutput > 0.5) {
    fragColor = vec4(hdrCol, 1.0);
  } else {
    fragColor = vec4(pow(acesFlare(hdrCol), vec3(1.0 / 2.2)), 1.0);
  }
}
`;

/**
 * Compute procedural thin-membrane translucency factor [0..1] for UAV wing/V-tail ribs & spars.
 * Returns 0.0 on leading-edge D-box & main carbon spar, ~0.22-0.35 on chordwise ribs, 1.0 mid-bay.
 */
export function computeWingThinness(localX, localZ, isTail = false) {
  const ax = Math.abs(Number(localX) || 0);
  const z = Number(localZ) || 0;
  if (isTail) {
    // V-tail / fin local: span x in [0..0.26], chord z in [-0.065..+0.035]
    const cNorm = clamp((z + 0.065) / 0.10, 0, 1);
    const le = smoothstepJs(0.14, 0.24, cNorm);
    const te = 1.0 - smoothstepJs(0.90, 0.99, cNorm);
    const ribPhase = Math.abs(((ax / 0.065) % 1 + 1) % 1 - 0.5) * 2.0; // 0=bay center, 1=rib
    const ribMask = 1.0 - 0.70 * smoothstepJs(0.80, 0.96, ribPhase);
    const rootFade = smoothstepJs(0.015, 0.045, ax);
    return clamp(le * te * ribMask * rootFade, 0, 1);
  }
  // Wing local: span |x| in [0.04..0.70], chord z in [-0.11..+0.14]
  const cNorm = clamp((z + 0.11) / 0.25, 0, 1);
  const le = smoothstepJs(0.12, 0.21, cNorm);
  const mainSpar = 1.0 - smoothstepJs(0.0, 0.045, Math.abs(cNorm - 0.34));
  const te = 1.0 - smoothstepJs(0.91, 0.99, cNorm);
  const ribPhase = Math.abs(((ax / 0.095) % 1 + 1) % 1 - 0.5) * 2.0;
  const ribMask = 1.0 - 0.68 * smoothstepJs(0.80, 0.96, ribPhase);
  const rootFade = smoothstepJs(0.055, 0.115, ax);
  return clamp(le * (1.0 - mainSpar) * te * ribMask * rootFade, 0, 1);
}

function smoothstepJs(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(e1 - e0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Compute practical logarithmic/uniform CSM split distances [s0, s1, s2, s3].
 */
export function computeCsmSplits(near, maxDist, lambda = 0.72, count = CSM_CASCADE_COUNT) {
  const n = Math.max(0.05, finiteOr(near, 0.15));
  const f = Math.max(n + 10, finiteOr(maxDist, DEFAULT_SHADOW_CONFIG.maxDistance));
  const lam = clamp(finiteOr(lambda, 0.72), 0, 1);
  const c = Math.max(1, Math.round(Number(count) || CSM_CASCADE_COUNT));
  const out = new Array(c);
  for (let i = 1; i <= c; i++) {
    const t = i / c;
    const cLog = n * Math.pow(f / n, t);
    const cUni = n + (f - n) * t;
    out[i - 1] = lam * cLog + (1 - lam) * cUni;
  }
  if (c === 4 && f >= 100) {
    out[0] = clamp(out[0], 10.0, 18.0);
    if (out[1] <= out[0] + 8.0) out[1] = out[0] + 22.0;
    if (out[2] <= out[1] + 16.0) out[2] = Math.min(f * 0.65, out[1] + 45.0);
  }
  out[c - 1] = f;
  for (let i = 1; i < c; i++) {
    if (out[i] <= out[i - 1]) out[i] = out[i - 1] + 1.0;
  }
  return out;
}

const _csmCornerScratch = Array.from({ length: 8 }, () => [0, 0, 0]);
const _csmCornerSigns = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const _csmTmpProj = new Float32Array(16);
const _csmTmpView = new Float32Array(16);
const _csmCenter = [0, 0, 0];
const _csmEye = [0, 0, 0];
const _csmSnappedCenter = [0, 0, 0];
const _csmUpRef = [0, 1, 0];

/**
 * Recompute only requested layers, preserving matrices of cached depth maps.
 * Uses quantized bounding spheres so camera rotation causes zero shadow edge shimmering.
 */
export function computeCsmCascadeMatrices({
  cascades = null,
  camEye,
  camTarget,
  camUp,
  fovRad,
  aspect,
  near,
  sunDir,
  splits,
  shadowSize,
  outLightViewProjFlat,
  outTexelWorld,
}) {
  const count = CSM_CASCADE_COUNT;
  const lvFlat = outLightViewProjFlat || new Float32Array(count * 16);
  const texW = outTexelWorld || new Float32Array(count);
  const res = Math.max(64, Number(shadowSize) || 1024);

  // Camera orthonormal basis
  let fx = camTarget[0] - camEye[0];
  let fy = camTarget[1] - camEye[1];
  let fz = camTarget[2] - camEye[2];
  let fl = Math.hypot(fx, fy, fz);
  if (fl < 1e-6) { fx = 0; fy = 0; fz = -1; fl = 1; }
  fx /= fl; fy /= fl; fz /= fl;

  let ux = camUp[0], uy = camUp[1], uz = camUp[2];
  let rx = fy * uz - fz * uy;
  let ry = fz * ux - fx * uz;
  let rz = fx * uy - fy * ux;
  let rl = Math.hypot(rx, ry, rz);
  if (rl < 1e-6) { rx = 1; ry = 0; rz = 0; rl = 1; }
  rx /= rl; ry /= rl; rz /= rl;
  ux = ry * fz - rz * fy;
  uy = rz * fx - rx * fz;
  uz = rx * fy - ry * fx;

  // Light orthonormal basis (lDir points FROM scene TOWARD sun)
  let lx = sunDir[0], ly = sunDir[1], lz = sunDir[2];
  let ll = Math.hypot(lx, ly, lz);
  if (ll < 1e-6) { lx = 0.4; ly = 0.6; lz = -0.68; ll = Math.hypot(lx, ly, lz); }
  lx /= ll; ly /= ll; lz /= ll;

  const refX = Math.abs(ly) > 0.96 ? 1 : 0;
  const refY = Math.abs(ly) > 0.96 ? 0 : 1;
  const refZ = 0;
  let lrx = refY * lz - refZ * ly;
  let lry = refZ * lx - refX * lz;
  let lrz = refX * ly - refY * lx;
  let lrl = Math.hypot(lrx, lry, lrz);
  if (lrl < 1e-6) { lrx = 1; lry = 0; lrz = 0; lrl = 1; }
  lrx /= lrl; lry /= lrl; lrz /= lrl;
  const lux = ly * lrz - lz * lry;
  const luy = lz * lrx - lx * lrz;
  const luz = lx * lry - ly * lrx;

  const tanHalf = Math.tan(clamp(fovRad || 1.0, 0.1, 2.2) * 0.5);
  const asp = Math.max(0.25, finiteOr(aspect, 16 / 9));

  for (let iLayer = 0; iLayer < (cascades?.length ?? count); iLayer++) {
    const c = cascades ? cascades[iLayer] : iLayer;
    const dNear = c === 0 ? Math.max(0.05, finiteOr(near, 0.15)) : splits[c - 1];
    const dFar = splits[c];
    const hN = tanHalf * dNear;
    const wN = hN * asp;
    const hF = tanHalf * dFar;
    const wF = hF * asp;

    // Build 8 frustum slice corners in world space
    const signs = _csmCornerSigns;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < 4; i++) {
      const sx = signs[i][0], sy = signs[i][1];
      const nC = _csmCornerScratch[i];
      nC[0] = camEye[0] + fx * dNear + rx * (sx * wN) + ux * (sy * hN);
      nC[1] = camEye[1] + fy * dNear + ry * (sx * wN) + uy * (sy * hN);
      nC[2] = camEye[2] + fz * dNear + rz * (sx * wN) + uz * (sy * hN);
      const fC = _csmCornerScratch[i + 4];
      fC[0] = camEye[0] + fx * dFar + rx * (sx * wF) + ux * (sy * hF);
      fC[1] = camEye[1] + fy * dFar + ry * (sx * wF) + uy * (sy * hF);
      fC[2] = camEye[2] + fz * dFar + rz * (sx * wF) + uz * (sy * hF);
      cx += nC[0] + fC[0];
      cy += nC[1] + fC[1];
      cz += nC[2] + fC[2];
    }
    _csmCenter[0] = cx * 0.125;
    _csmCenter[1] = cy * 0.125;
    _csmCenter[2] = cz * 0.125;

    let maxR = 1.0;
    for (let i = 0; i < 8; i++) {
      const corner = _csmCornerScratch[i];
      const d = Math.hypot(corner[0] - _csmCenter[0], corner[1] - _csmCenter[1], corner[2] - _csmCenter[2]);
      if (d > maxR) maxR = d;
    }
    // Quantize sphere radius so rotating camera never pulses shadow texel size
    const radius = Math.ceil(maxR * 16) / 16;
    const texelWorld = (radius * 2) / res;
    texW[c] = texelWorld;

    // Texel snapping in light view plane
    const lpx = _csmCenter[0] * lrx + _csmCenter[1] * lry + _csmCenter[2] * lrz;
    const lpy = _csmCenter[0] * lux + _csmCenter[1] * luy + _csmCenter[2] * luz;
    const lpz = _csmCenter[0] * lx + _csmCenter[1] * ly + _csmCenter[2] * lz;
    const snapX = Math.round(lpx / texelWorld) * texelWorld;
    const snapY = Math.round(lpy / texelWorld) * texelWorld;

    _csmSnappedCenter[0] = lrx * snapX + lux * snapY + lx * lpz;
    _csmSnappedCenter[1] = lry * snapX + luy * snapY + ly * lpz;
    _csmSnappedCenter[2] = lrz * snapX + luz * snapY + lz * lpz;

    const pullback = Math.max(220, radius * 2.5);
    _csmEye[0] = _csmSnappedCenter[0] + lx * pullback;
    _csmEye[1] = _csmSnappedCenter[1] + ly * pullback;
    _csmEye[2] = _csmSnappedCenter[2] + lz * pullback;

    _csmUpRef[0] = lux; _csmUpRef[1] = luy; _csmUpRef[2] = luz;
    mat4Ortho(-radius, radius, -radius, radius, 1.0, pullback + radius * 2.5 + 160, _csmTmpProj);
    mat4LookAt(_csmEye, _csmSnappedCenter, _csmUpRef, _csmTmpView);
    mat4Multiply(_csmTmpProj, _csmTmpView, lvFlat.subarray(c * 16, c * 16 + 16));
  }

  return { splits, texelWorld: texW, lightViewProjFlat: lvFlat };
}

// ============================================================================
// 01 Texture: Albedo Targets, Color Balancer & Tileable Procedural Generator
// (Albedo-only; normal/roughness maps are strictly reserved for Step 03)
// ============================================================================

export const ALBEDO_TEXTURE_TARGETS = Object.freeze({
  soil: Object.freeze({ hex: '#A07F5C', desaturateFirst: false }),
  dryGrass: Object.freeze({ hex: '#B79D63', desaturateFirst: false }),
  gravel: Object.freeze({ hex: '#C6AE8C', desaturateFirst: false }),
  asphalt: Object.freeze({ hex: '#7D7B78', desaturateFirst: true }),
  drainStone: Object.freeze({ hex: '#A8977C', desaturateFirst: false }),
  rock: Object.freeze({ hex: '#5C5A63', desaturateFirst: true }),
  concrete: Object.freeze({ hex: '#94816A', desaturateFirst: false }),
  roof: Object.freeze({ hex: '#5A5862', desaturateFirst: true }),
  woodDoor: Object.freeze({ hex: '#70503A', desaturateFirst: false }),
  uavBody: Object.freeze({ hex: '#C81E14', desaturateFirst: false }),
  uavBelly: Object.freeze({ hex: '#D08A54', desaturateFirst: false }),
  uavWing: Object.freeze({ hex: '#A62A18', desaturateFirst: false }),
  carbon: Object.freeze({ hex: '#3A3D42', desaturateFirst: true }),
  uavComposite: Object.freeze({ hex: '#D0D0D0', desaturateFirst: true }),
});

function _hexToRgb(hex) {
  const clean = String(hex || '#808080').replace(/^#/, '');
  const n = parseInt(clean.length === 3
    ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function _tileHash(ix, iy, periodX, periodY, seed) {
  const x = ((ix % periodX) + periodX) % periodX;
  const y = ((iy % periodY) + periodY) % periodY;
  let h = Math.imul(x + 17, 374761393) + Math.imul(y + 31, 668265263) + Math.imul(seed + 7, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function _tileValueNoise(u, v, periodX, periodY, seed) {
  const x = u * periodX;
  const y = v * periodY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = _tileHash(ix, iy, periodX, periodY, seed);
  const b = _tileHash(ix + 1, iy, periodX, periodY, seed);
  const c = _tileHash(ix, iy + 1, periodX, periodY, seed);
  const d = _tileHash(ix + 1, iy + 1, periodX, periodY, seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

function _tileFbm(u, v, basePeriodX, basePeriodY, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = basePeriodX;
  let py = basePeriodY;
  for (let o = 0; o < octaves; o++) {
    sum += _tileValueNoise(u, v, px, py, seed + o * 101) * amp;
    norm += amp;
    amp *= 0.5;
    px *= 2;
    py *= 2;
  }
  return sum / Math.max(norm, 1e-6);
}

/**
 * Color-balance an RGBA pixel buffer so its mean RGB matches targetHex while preserving pattern contrast.
 * When desaturateFirst is true (rock, roof, asphalt, carbon), converts RGB to luminance BEFORE averaging.
 * Alpha channel is forced opaque (255) — never treated as transparency for Step 01 albedo maps.
 */
export function balanceAlbedoPixels(rgba, targetHex, { desaturateFirst = false } = {}) {
  const n = Math.floor(rgba.length / 4);
  if (n <= 0) return rgba;
  const [tr, tg, tb] = _hexToRgb(targetHex);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  if (desaturateFirst) {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const lum = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
      rgba[o] = lum;
      rgba[o + 1] = lum;
      rgba[o + 2] = lum;
      sumR += lum;
      sumG += lum;
      sumB += lum;
    }
  } else {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      sumR += rgba[o];
      sumG += rgba[o + 1];
      sumB += rgba[o + 2];
    }
  }
  const kr = tr / Math.max(sumR / n, 1e-3);
  const kg = tg / Math.max(sumG / n, 1e-3);
  const kb = tb / Math.max(sumB / n, 1e-3);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    rgba[o] = Math.max(0, Math.min(255, Math.round(rgba[o] * kr)));
    rgba[o + 1] = Math.max(0, Math.min(255, Math.round(rgba[o + 1] * kg)));
    rgba[o + 2] = Math.max(0, Math.min(255, Math.round(rgba[o + 2] * kb)));
    rgba[o + 3] = 255;
  }
  return rgba;
}

/**
 * Generate a seamless (periodically tileable) procedural albedo RGBA buffer (sRGB, opaque alpha).
 */
export function generateTileableAlbedoPixels(kind, size = 256) {
  const s = Math.max(8, Math.min(512, Math.round(Number(size) || 256)));
  const pixels = new Uint8Array(s * s * 4);
  const target = ALBEDO_TEXTURE_TARGETS[kind] || ALBEDO_TEXTURE_TARGETS.concrete;
  const twoPi = Math.PI * 2;
  for (let y = 0; y < s; y++) {
    const v = y / s;
    for (let x = 0; x < s; x++) {
      const u = x / s;
      const o = (y * s + x) * 4;
      let r = 128;
      let g = 128;
      let b = 128;
      if (kind === 'soil') {
        const clod = _tileFbm(u, v, 6, 6, 4, 11);
        const grit = _tileValueNoise(u, v, 24, 24, 37);
        const pebble = _tileValueNoise(u, v, 48, 48, 73);
        const m = 0.88 + 0.16 * (clod - 0.5) + 0.18 * (grit - 0.5) + (pebble > 0.84 ? 0.11 : 0.0);
        r = 175 * m; g = 136 * m; b = 96 * m;
      } else if (kind === 'dryGrass') {
        const patch = _tileFbm(u, v, 6, 6, 3, 19);
        const blade = _tileFbm(u, v, 16, 16, 3, 41);
        const cross = _tileValueNoise(u, v, 24, 24, 67);
        const straw = Math.max(0, blade * 0.55 + cross * 0.45 - 0.45);
        const m = 0.90 + 0.12 * (patch - 0.5) + 0.24 * straw;
        r = 188 * m; g = 160 * m; b = 98 * m;
      } else if (kind === 'gravel') {
        const coarse = _tileFbm(u, v, 8, 8, 3, 29);
        const stone = _tileValueNoise(u, v, 32, 32, 53);
        const fine = _tileValueNoise(u, v, 64, 64, 89);
        const pop = stone > 0.72 ? 1.20 : stone < 0.22 ? 0.74 : 0.96;
        const m = (0.72 + 0.34 * coarse + 0.24 * (fine - 0.5)) * pop;
        r = 200 * m; g = 178 * m; b = 148 * m;
      } else if (kind === 'drainStone') {
        const f = _tileFbm(u, v, 6, 6, 4, 43);
        const speck = _tileValueNoise(u, v, 32, 32, 97);
        const m = 0.74 + 0.38 * f + 0.16 * (speck - 0.5);
        r = 170 * m; g = 152 * m; b = 124 * m;
      } else if (kind === 'rock') {
        const strata = 0.5 + 0.5 * Math.sin(v * twoPi * 4 + _tileFbm(u, v, 4, 4, 3, 61) * 4.5);
        const crack = _tileFbm(u, v, 8, 8, 4, 83);
        const micro = _tileValueNoise(u, v, 32, 32, 127);
        const seam = crack < 0.24 ? 0.62 : 1.0;
        const lum = (96 + 20 * strata + 48 * crack + 22 * (micro - 0.5)) * seam;
        r = lum; g = lum; b = lum;
      } else if (kind === 'concrete') {
        const form = _tileFbm(u, v, 5, 5, 4, 131);
        const pore = _tileValueNoise(u, v, 36, 36, 157);
        const row = Math.floor(v * 6);
        const rowOff = (row & 1) ? 0.5 : 0.0;
        const colFrac = (u * 3 + rowOff) % 1;
        const rowFrac = (v * 6) % 1;
        const mortar = (rowFrac < 0.045 || colFrac < 0.03) ? 0.72 : 1.0;
        const blkTone = 0.92 + 0.16 * _tileHash(Math.floor(u * 3 + rowOff), row, 3, 6, 179);
        const m = (0.76 + 0.34 * form + 0.14 * (pore - 0.5)) * mortar * blkTone;
        r = 154 * m; g = 136 * m; b = 112 * m;
      } else if (kind === 'roof') {
        const rib = 0.5 + 0.5 * Math.cos(u * twoPi * 16);
        const seamH = (Math.abs((v * 3) % 1) < 0.035) ? 0.70 : 1.0;
        const weather = _tileFbm(u, v, 6, 6, 3, 193);
        const lum = (74 + 34 * rib + 28 * weather) * seamH;
        r = lum; g = lum; b = lum;
      } else if (kind === 'woodDoor') {
        const plank = Math.floor(u * 8);
        const pxFrac = (u * 8) % 1;
        const groove = (pxFrac < 0.06 || pxFrac > 0.94) ? 0.52 : 1.0;
        const plankTone = 0.88 + 0.24 * _tileHash(plank, 0, 8, 1, 211);
        const grain = 0.5 + 0.5 * Math.sin(u * twoPi * 24 + _tileFbm(u, v, 6, 2, 3, 223) * 8.0);
        const m = (0.72 + 0.32 * grain) * groove * plankTone;
        r = 122 * m; g = 88 * m; b = 62 * m;
      } else {
        // uavComposite: understated cross-weave composite + fine riveted panel lines
        const weave = 0.5 + 0.5 * Math.sin(u * twoPi * 32) * Math.sin(v * twoPi * 32);
        const pU = (u * 2) % 1;
        const pV = (v * 2) % 1;
        const seam = (pU < 0.018 || pV < 0.018) ? 0.80 : 1.0;
        const brush = _tileFbm(u, v, 6, 6, 3, 251);
        const lum = (196 + 16 * (weave - 0.5) + 18 * (brush - 0.5)) * seam;
        r = lum; g = lum; b = lum;
      }
      pixels[o] = Math.max(1, Math.min(255, Math.round(r)));
      pixels[o + 1] = Math.max(1, Math.min(255, Math.round(g)));
      pixels[o + 2] = Math.max(1, Math.min(255, Math.round(b)));
      pixels[o + 3] = 255;
    }
  }
  return balanceAlbedoPixels(pixels, target.hex, { desaturateFirst: target.desaturateFirst });
}

// ============================================================================
// 03 Normal Map & PBR: Material Profiles, Mesh Tangents & Sobel Normal/Roughness
// (No external PBR PNGs exist in repo; normal/roughness maps are procedurally
//  derived via periodic Sobel height-to-normal in strictly LINEAR RGBA8 space.)
// ============================================================================

export const PBR_MATERIAL_PROFILES = Object.freeze({
  soil: Object.freeze({ roughnessMin: 0.85, roughnessMax: 0.97, metallic: 0.0, normalStrength: 1.15 }),
  dryGrass: Object.freeze({ roughnessMin: 0.86, roughnessMax: 0.98, metallic: 0.0, normalStrength: 1.00 }),
  gravel: Object.freeze({ roughnessMin: 0.82, roughnessMax: 0.96, metallic: 0.0, normalStrength: 1.35 }),
  asphalt: Object.freeze({ roughnessMin: 0.82, roughnessMax: 0.95, metallic: 0.0, normalStrength: 0.85 }),
  drainStone: Object.freeze({ roughnessMin: 0.72, roughnessMax: 0.90, metallic: 0.0, normalStrength: 1.65 }),
  rock: Object.freeze({ roughnessMin: 0.68, roughnessMax: 0.90, metallic: 0.0, normalStrength: 2.05 }),
  concrete: Object.freeze({ roughnessMin: 0.72, roughnessMax: 0.90, metallic: 0.0, normalStrength: 1.55 }),
  roof: Object.freeze({ roughnessMin: 0.65, roughnessMax: 0.84, metallic: 0.0, normalStrength: 1.65 }),
  woodDoor: Object.freeze({ roughnessMin: 0.68, roughnessMax: 0.88, metallic: 0.0, normalStrength: 1.45 }),
  uavComposite: Object.freeze({ roughnessMin: 0.30, roughnessMax: 0.50, metallic: 0.05, normalStrength: 1.25 }),
  uavMetal: Object.freeze({ roughnessMin: 0.25, roughnessMax: 0.45, metallic: 0.88, normalStrength: 0.95 }),
  rubber: Object.freeze({ roughnessMin: 0.88, roughnessMax: 0.96, metallic: 0.0, normalStrength: 1.05 }),
  glass: Object.freeze({ roughnessMin: 0.05, roughnessMax: 0.15, metallic: 0.0, normalStrength: 0.0 }),
});

/**
 * Convert an albedo alpha channel carrying smoothness [0..255] to linear roughness [0..1].
 */
export function smoothnessAlphaToRoughness(alphaByte) {
  const s = clamp((Number(alphaByte) || 0) / 255, 0, 1);
  return 1.0 - s;
}

/**
 * Derive a seamless tileable LINEAR RGBA8 normal+roughness texture from an albedo buffer.
 * RGB = tangent-space normal XYZ in [-1, 1] encoded as [0..255]; A = roughness in [roughMin..roughMax].
 */
export function generateNormalRoughnessFromAlbedo(albedoRgba, size, kind = 'concrete') {
  const s = Math.max(2, Math.round(Number(size) || 256));
  const profile = Object.hasOwn(PBR_MATERIAL_PROFILES, kind) ? PBR_MATERIAL_PROFILES[kind] : PBR_MATERIAL_PROFILES.concrete;
  const out = new Uint8Array(s * s * 4);
  const lum = new Float32Array(s * s);
  let minL = 1.0;
  let maxL = 0.0;
  for (let i = 0; i < s * s; i++) {
    const o = i * 4;
    const l = (0.299 * albedoRgba[o] + 0.587 * albedoRgba[o + 1] + 0.114 * albedoRgba[o + 2]) / 255.0;
    lum[i] = l;
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
  }
  const spanL = Math.max(maxL - minL, 1e-4);
  const strength = profile.normalStrength;
  const rMin = profile.roughnessMin;
  const rMax = profile.roughnessMax;
  const sampleH = (ix, iy) => lum[(((iy % s) + s) % s) * s + (((ix % s) + s) % s)];

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const hTL = sampleH(x - 1, y - 1);
      const hTC = sampleH(x,     y - 1);
      const hTR = sampleH(x + 1, y - 1);
      const hML = sampleH(x - 1, y);
      const hMR = sampleH(x + 1, y);
      const hBL = sampleH(x - 1, y + 1);
      const hBC = sampleH(x,     y + 1);
      const hBR = sampleH(x + 1, y + 1);

      // Periodic 3x3 Sobel gradients
      const dX = (hTR + 2 * hMR + hBR) - (hTL + 2 * hML + hBL);
      const dY = (hBL + 2 * hBC + hBR) - (hTL + 2 * hTC + hTR);

      let nx = -dX * strength;
      let ny = -dY * strength;
      let nz = 1.0;
      const invLen = 1.0 / (Math.hypot(nx, ny, nz) || 1.0);
      nx *= invLen; ny *= invLen; nz *= invLen;

      // Dark crevices/pores -> rougher (rMax); raised smooth fibers/facets -> smoother (rMin)
      const hNorm = clamp((lum[y * s + x] - minL) / spanL, 0, 1);
      const rough = rMax - (rMax - rMin) * hNorm;

      const o = (y * s + x) * 4;
      out[o] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      out[o + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      out[o + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      out[o + 3] = Math.max(0, Math.min(255, Math.round(clamp(rough, rMin, rMax) * 255)));
    }
  }
  return out;
}

/**
 * Compute orthonormal vec4 vertex tangents (xyz = tangent, w = bitangent handedness ±1).
 * Falls back cleanly to a valid orthogonal axis on degenerate or constant-UV triangles.
 */
export function computeMeshTangents(mesh) {
  const pos = mesh?.pos;
  const norm = mesh?.norm;
  const uv = mesh?.uv;
  const idx = mesh?.idx;
  const vCount = Number(mesh?.vCount) || (pos ? Math.floor(pos.length / 3) : 0);
  if (mesh?.tangents && mesh.tangents.length === vCount * 4) {
    return mesh.tangents instanceof Float32Array ? mesh.tangents : new Float32Array(mesh.tangents);
  }
  const out = new Float32Array(vCount * 4);
  if (!pos || !norm || vCount <= 0) return out;

  const tan1 = new Float32Array(vCount * 3);
  const tan2 = new Float32Array(vCount * 3);
  if (idx && uv && uv.length >= vCount * 2) {
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
      if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
      const p0x = pos[i0 * 3], p0y = pos[i0 * 3 + 1], p0z = pos[i0 * 3 + 2];
      const e1x = pos[i1 * 3] - p0x, e1y = pos[i1 * 3 + 1] - p0y, e1z = pos[i1 * 3 + 2] - p0z;
      const e2x = pos[i2 * 3] - p0x, e2y = pos[i2 * 3 + 1] - p0y, e2z = pos[i2 * 3 + 2] - p0z;

      const u0 = uv[i0 * 2], v0 = uv[i0 * 2 + 1];
      const du1 = uv[i1 * 2] - u0, dv1 = uv[i1 * 2 + 1] - v0;
      const du2 = uv[i2 * 2] - u0, dv2 = uv[i2 * 2 + 1] - v0;
      const det = du1 * dv2 - du2 * dv1;
      if (Math.abs(det) < 1e-8) continue;
      const r = 1.0 / det;

      const sx = (dv2 * e1x - dv1 * e2x) * r;
      const sy = (dv2 * e1y - dv1 * e2y) * r;
      const sz = (dv2 * e1z - dv1 * e2z) * r;
      const tx = (du1 * e2x - du2 * e1x) * r;
      const ty = (du1 * e2y - du2 * e1y) * r;
      const tz = (du1 * e2z - du2 * e1z) * r;

      for (const k of [i0, i1, i2]) {
        tan1[k * 3] += sx; tan1[k * 3 + 1] += sy; tan1[k * 3 + 2] += sz;
        tan2[k * 3] += tx; tan2[k * 3 + 1] += ty; tan2[k * 3 + 2] += tz;
      }
    }
  }

  for (let i = 0; i < vCount; i++) {
    let nx = norm[i * 3], ny = norm[i * 3 + 1], nz = norm[i * 3 + 2];
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-6) { nx /= nLen; ny /= nLen; nz /= nLen; }
    else { nx = 0; ny = 1; nz = 0; }

    let tx = tan1[i * 3], ty = tan1[i * 3 + 1], tz = tan1[i * 3 + 2];
    const dotNT = nx * tx + ny * ty + nz * tz;
    tx -= nx * dotNT; ty -= ny * dotNT; tz -= nz * dotNT;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-6 && Number.isFinite(tLen)) {
      tx /= tLen; ty /= tLen; tz /= tLen;
      const bx = tan2[i * 3], by = tan2[i * 3 + 1], bz = tan2[i * 3 + 2];
      const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx;
      const w = (cx * bx + cy * by + cz * bz) < 0 ? -1.0 : 1.0;
      out[i * 4] = tx; out[i * 4 + 1] = ty; out[i * 4 + 2] = tz; out[i * 4 + 3] = w;
    } else {
      // Degenerate/constant UV fallback: orthonormal tangent perpendicular to N
      const ax = Math.abs(ny) < 0.99 ? 0 : 1;
      const ay = Math.abs(ny) < 0.99 ? 1 : 0;
      const fx = ay * nz - 0 * ny;
      const fy = 0 * nx - ax * nz;
      const fz = ax * ny - ay * nx;
      const fl = Math.hypot(fx, fy, fz) || 1;
      out[i * 4] = fx / fl; out[i * 4 + 1] = fy / fl; out[i * 4 + 2] = fz / fl; out[i * 4 + 3] = 1.0;
    }
  }
  return out;
}

export const GRAPHICS_QUALITIES = Object.freeze({
  advanced: Object.freeze({
    id: 'advanced',
    label: 'Gelişmiş (PBR / Gölge)',
  }),
  simple: Object.freeze({
    id: 'simple',
    label: 'Basit (Eskisi)',
  }),
});

function normVec3Lit(v) {
  const inv = 1 / Math.hypot(v[0], v[1], v[2]);
  return [v[0] * inv, v[1] * inv, v[2] * inv];
}

export const AIRFIELD_MAPS = Object.freeze({
  modern: Object.freeze({
    id: 'modern',
    label: 'Modern Hava Üssü (PBR/PAPI)',
    mapStyle: 1,
    modernShading: 1,
    sunDir: Object.freeze(normVec3Lit([0.46, 0.58, -0.67])),
    fogColor: Object.freeze([0.60, 0.77, 0.90]),
    fogDensity: 0.0000013,
  }),
  marmara_kulliye: Object.freeze({
    id: 'marmara_kulliye',
    label: 'Marmara Üni. RTE Külliyesi',
    mapStyle: 3,
    modernShading: 1,
    sunDir: Object.freeze(normVec3Lit([0.52, 0.56, -0.64])),
    fogColor: Object.freeze([0.64, 0.78, 0.90]),
    fogDensity: 0.0000012,
  }),
  rte_kulliyesi: Object.freeze({
    id: 'rte_kulliyesi',
    label: 'Marmara RTE Külliyesi (Gerçek Arazi)',
    mapStyle: 4,
    modernShading: 1,
    sunDir: Object.freeze(normVec3Lit([0.50, 0.58, -0.64])),
    fogColor: Object.freeze([0.64, 0.78, 0.90]),
    fogDensity: 0.00000065,
  }),
  valley: Object.freeze({
    id: 'valley',
    label: 'Dağ Vadisi Sahası',
    mapStyle: 2,
    modernShading: 1,
    sunDir: Object.freeze(normVec3Lit([0.64, 0.36, -0.68])),
    fogColor: Object.freeze([0.76, 0.73, 0.68]),
    fogDensity: 0.0000015,
  }),
  classic: Object.freeze({
    id: 'classic',
    label: 'Klasik Saha (İlk Harita)',
    mapStyle: 0,
    modernShading: 0,
    sunDir: Object.freeze(normVec3Lit([0.45, 0.62, -0.64])),
    fogColor: Object.freeze([0.62, 0.79, 0.91]),
    fogDensity: 0.0000018,
  }),
});

export const MapRegistry = Object.freeze({
  DEFAULT: 'modern',
  RTE_KULLIYESI: 'rte_kulliyesi',
  modern: 'modern',
  marmara_kulliye: 'marmara_kulliye',
  rte_kulliyesi: 'rte_kulliyesi',
  valley: 'valley',
  classic: 'classic',
});

export function resolveMapId(rawId) {
  if (typeof rawId !== 'string') return null;
  if (Object.hasOwn(AIRFIELD_MAPS, rawId)) return rawId;
  if (Object.hasOwn(MapRegistry, rawId)) return MapRegistry[rawId];
  return null;
}

export const RTE_TIME_OF_DAY_PRESETS = Object.freeze({
  noon: Object.freeze({
    id: 'noon',
    label: 'Öğlen',
    sunDir: Object.freeze(normVec3Lit([0.36, 0.80, -0.48])),
    dusk: 0.0,
    night: 0.0,
    fogColor: Object.freeze([0.64, 0.78, 0.90]),
  }),
  golden: Object.freeze({
    id: 'golden',
    label: 'Altın Saat',
    sunDir: Object.freeze(normVec3Lit([0.74, 0.24, -0.63])),
    dusk: 0.58,
    night: 0.08,
    fogColor: Object.freeze([0.78, 0.58, 0.44]),
  }),
  dusk: Object.freeze({
    id: 'dusk',
    label: 'Alacakaranlık',
    sunDir: Object.freeze(normVec3Lit([0.82, 0.07, -0.57])),
    dusk: 0.92,
    night: 0.56,
    fogColor: Object.freeze([0.16, 0.20, 0.34]),
  }),
});

export const RTE_SCALE_PROFILE = Object.freeze({
  near: 0.35,
  far: 6500.0,
  shadowMaxDistance: 520.0,
  shadowSplitLambda: 0.80,
  shadowBiasScale: 1.35,
  fogMaxDist: 1150.0,
  fogBaseDensity: 0.0014,
  fogHeightScale: 32.0,
  fogBaseYFallback: -36.0,
  fogOutsideScale: 0.45,
  surroundingCullDist: 2400.0,
  smallPropCullDist: 480.0,
  treeCullDist: 1450.0,
  lampCullDist: 800.0,
  solarCullDist: 950.0,
});

// Keep the previous per-preset cutoffs, but reject whole instances before the
// draw. Scaling them to zero in the vertex shader still ran every vertex.
function rtePropRange(preset) {
  if (preset === 20 || preset === 26) return RTE_SCALE_PROFILE.treeCullDist;
  if (preset === 21) return RTE_SCALE_PROFILE.lampCullDist;
  if (preset === 25) return RTE_SCALE_PROFILE.solarCullDist;
  return preset >= 23 ? RTE_SCALE_PROFILE.surroundingCullDist : RTE_SCALE_PROFILE.smallPropCullDist;
}

// All LODs keep every perimeter vertex. The outer triangles fan out to the
// fine edge, so neighbouring chunks can change LOD without opening a seam.
export function buildRteTerrainIndices(rows, cols, step) {
  if (!Number.isInteger(rows) || !Number.isInteger(cols) ||
      rows < 2 || cols < 2 || rows * cols > 65536 || ![1, 2, 4].includes(step)) {
    throw new RangeError('Invalid RTE terrain grid or LOD step');
  }
  const out = [];
  const edge = (from, to, stride, apex) => {
    for (let i = from; i !== to; i += stride) out.push(i, i + stride, apex);
  };
  // Narrow final strips can have opposite outside edges in the same cell.
  if (rows - 1 <= step || cols - 1 <= step) step = 1;
  for (let z = 0; z < rows - 1; z += step) {
    const z1 = Math.min(z + step, rows - 1);
    for (let x = 0; x < cols - 1; x += step) {
      const x1 = Math.min(x + step, cols - 1);
      const a = z * cols + x, b = z * cols + x1;
      const c = z1 * cols + x, d = z1 * cols + x1;
      const top = z === 0 && x1 - x > 1, bottom = z1 === rows - 1 && x1 - x > 1;
      const left = x === 0 && z1 - z > 1, right = x1 === cols - 1 && z1 - z > 1;
      if (top && left) {
        edge(b, a, -1, d);
        edge(a, c, cols, d);
      } else if (bottom && right) {
        edge(c, d, 1, a);
        edge(d, b, -cols, a);
      } else {
        if (top) edge(b, a, -1, c);
        else if (left) edge(a, c, cols, b);
        else out.push(a, c, b);
        if (bottom) edge(c, d, 1, b);
        else if (right) edge(d, b, -cols, c);
        else out.push(b, c, d);
      }
    }
  }
  return new Uint16Array(out);
}

export function computeCameraDepthProfile(mapId, defaultNear = 0.15, defaultFar = 2500.0) {
  if (resolveMapId(mapId) === 'rte_kulliyesi') {
    return { near: RTE_SCALE_PROFILE.near, far: RTE_SCALE_PROFILE.far };
  }
  return { near: defaultNear, far: defaultFar };
}

export function extractFrustumPlanes(vp, outPlanes) {
  const out = outPlanes || new Float32Array(24);
  const set = (i, a, b, c, d) => {
    const l = Math.hypot(a, b, c) || 1.0;
    out[i * 4] = a / l;
    out[i * 4 + 1] = b / l;
    out[i * 4 + 2] = c / l;
    out[i * 4 + 3] = d / l;
  };
  // Column-major Gribb-Hartmann frustum extraction
  set(0, vp[3] + vp[0], vp[7] + vp[4], vp[11] + vp[8], vp[15] + vp[12]);  // Left
  set(1, vp[3] - vp[0], vp[7] - vp[4], vp[11] - vp[8], vp[15] - vp[12]);  // Right
  set(2, vp[3] + vp[1], vp[7] + vp[5], vp[11] + vp[9], vp[15] + vp[13]);  // Bottom
  set(3, vp[3] - vp[1], vp[7] - vp[5], vp[11] - vp[9], vp[15] - vp[13]);  // Top
  set(4, vp[3] + vp[2], vp[7] + vp[6], vp[11] + vp[10], vp[15] + vp[14]); // Near
  set(5, vp[3] - vp[2], vp[7] - vp[6], vp[11] - vp[10], vp[15] - vp[14]); // Far
  return out;
}

export function aabbIntersectsFrustum(bMin, bMax, planes) {
  if (!bMin || !bMax || !planes || planes.length < 24) return true;
  for (let i = 0; i < 6; i++) {
    const nx = planes[i * 4], ny = planes[i * 4 + 1], nz = planes[i * 4 + 2], d = planes[i * 4 + 3];
    const px = nx >= 0 ? bMax[0] : bMin[0];
    const py = ny >= 0 ? bMax[1] : bMin[1];
    const pz = nz >= 0 ? bMax[2] : bMin[2];
    if (nx * px + ny * py + nz * pz + d < 0) return false;
  }
  return true;
}

function localMeshBounds(positions) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  return [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2];
}

// Transform the centre and absolute half-extents. This stays conservative
// under nonuniform scaling, mirroring and the shear used for swept wings.
export function transformedBoxVisible(box, m, planes) {
  const x = m[0] * box[0] + m[4] * box[1] + m[8] * box[2] + m[12];
  const y = m[1] * box[0] + m[5] * box[1] + m[9] * box[2] + m[13];
  const z = m[2] * box[0] + m[6] * box[1] + m[10] * box[2] + m[14];
  const rx = Math.abs(m[0]) * box[3] + Math.abs(m[4]) * box[4] + Math.abs(m[8]) * box[5];
  const ry = Math.abs(m[1]) * box[3] + Math.abs(m[5]) * box[4] + Math.abs(m[9]) * box[5];
  const rz = Math.abs(m[2]) * box[3] + Math.abs(m[6]) * box[4] + Math.abs(m[10]) * box[5];
  for (let i = 0; i < 24; i += 4) {
    const a = planes[i], b = planes[i + 1], c = planes[i + 2];
    const distance = a * x + b * y + c * z + planes[i + 3];
    if (distance + Math.abs(a) * rx + Math.abs(b) * ry + Math.abs(c) * rz < -0.01) return false;
  }
  return true;
}

export const RTE_PRESET_INDEX = Object.freeze({
  FACULTY_MODERN: 0,
  ADMIN_GLASS: 1,
  SURROUNDING: 2,
  SPORTS: 3,
  UTILITY: 4,
  MOSQUE: 5,
  FACULTY_TECH: 6,
  HANGAR_WORKSHOP: 7,
  MTA_HANGAR: 8,
  HEALTH_CHECKER: 9,
  ROAD_ASPHALT: 10,
  WALKWAY: 11,
  PARKING_PLAZA: 11,
  SPORTS_PITCH: 12,
  MOSQUE_DETAILS: 13,
  DORMITORY: 14,
  CONSTRUCTION_YURT: 15,
});

export { checkRtePointCollision, sampleRteTerrainHeight };

export const LOS_PILOT_POS = Object.freeze({
  north: -110,
  east: -28,
  up: 1.7,
  webglPos: Object.freeze([-28, 1.7, 110]),
});

export { RUNWAY_SPEC };

export const VTAIL_GEOMETRY = Object.freeze({
  wingspanM: 1.4,
  meanChordM: 0.25,
  dihedralDeg: 45,
  tailRootOffset: Object.freeze([0.03, 0.02, 0.50]),
  tailHingeZLocal: 0.035,
  maxAileronRad: (25 * Math.PI) / 180,
  maxTaileronRad: (28 * Math.PI) / 180,
});

const SUN_DIR_VEC = new Float32Array([0.45, 0.62, -0.64]);
{
  const inv = 1 / Math.hypot(SUN_DIR_VEC[0], SUN_DIR_VEC[1], SUN_DIR_VEC[2]);
  SUN_DIR_VEC[0] *= inv;
  SUN_DIR_VEC[1] *= inv;
  SUN_DIR_VEC[2] *= inv;
}

const FOG_COLOR = new Float32Array([0.62, 0.79, 0.91]);
const WHITE_TINT = new Float32Array([1, 1, 1, 1]);
const BROKEN_WING_TINT = new Float32Array([0.42, 0.44, 0.48, 1]);
const SCRAPED_WING_TINT = new Float32Array([0.88, 0.72, 0.62, 1]);
const BURNED_NAC_TINT = new Float32Array([0.25, 0.18, 0.16, 1]);
const BURNED_EMBER_EMISSIVE = new Float32Array([0.35, 0.10, 0.02]);
const ZERO_EMISSIVE = new Float32Array([0, 0, 0]);
const DEBUG_CAM_UP = [0, 1, 0];
const DEFAULT_UNIT_AXIS_X = [1, 0, 0];
const DEFAULT_UNIT_AXIS_Y = [0, 1, 0];
const DEFAULT_UNIT_AXIS_Z = [0, 0, 1];
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function cleanZero(v) {
  return v === 0 ? 0 : v;
}

function finiteOr(val, fallback = 0) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// ============================================================================
// Shaders (GLSL ES 3.00)
// ============================================================================

const DEPTH_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;

uniform mat4 uLightViewProj;
uniform mat4 uDepthModel;

void main() {
  gl_Position = uLightViewProj * uDepthModel * vec4(aPosition, 1.0);
}
`;

const DEPTH_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

out vec4 fragColor;

void main() {
  fragColor = vec4(1.0);
}
`;

export const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec2 aUv;
layout(location = 4) in vec4 aTangent;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat3 uNormalMat;
uniform vec4 uClipPlane;

out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vColor;
out vec2 vUv;
out vec3 vLocalPos;
out vec3 vLocalNormal;
out vec4 vTangent;
out float vClipDist;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vWorldPos = worldPos.xyz;
  vClipDist = dot(worldPos, uClipPlane);
  vNormal = normalize(uNormalMat * aNormal);
  vec3 rawT = uNormalMat * aTangent.xyz;
  vTangent = vec4(length(rawT) > 1e-5 ? normalize(rawT) : vec3(1.0, 0.0, 0.0), aTangent.w);
  vColor = aColor;
  vUv = aUv;
  vLocalPos = aPosition;
  vLocalNormal = normalize(aNormal);
  gl_Position = uViewProj * worldPos;
}
`;

export const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

#define CSM_CASCADES 4
#define PBR_PI 3.14159265

in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vColor;
in vec2 vUv;
in vec3 vLocalPos;
in vec3 vLocalNormal;
in vec4 vTangent;
in float vClipDist;

uniform mat3 uNormalMat;
uniform vec3 uSunDir;
uniform vec3 uCamPos;
uniform vec3 uShadowCamPos;
uniform vec3 uCamForward;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec4 uTint;
uniform vec3 uEmissive;
uniform float uSpecPower;
uniform float uSpecStrength;
uniform float uUseTexture;
uniform float uRunwayMaterial;
uniform float uModernShading;
uniform float uFresnelStrength;
uniform float uUseShadowMap;
uniform float uShadowsEnabled;
uniform float uShadowTexel;
uniform float uShadowMaxDist;
uniform float uShadowPcfRadius;
uniform mat4 uLightViewProj[CSM_CASCADES];
uniform vec4 uCascadeSplits;
uniform vec4 uCascadeTexelWorld;
uniform float uTime;
uniform float uWetness;
uniform float uCloudCover;
uniform float uDiagMode;
uniform float uMaterialKind;
uniform float uNightFactor;
uniform float uTextureEnabled;
uniform float uPbrNormalEnabled;
uniform float uSssEnabled;
uniform float uSssIntensity;
uniform float uSssOffsetM;
uniform float uCausticsEnabled;
uniform float uHasWater;
uniform float uWaterHeight;
uniform float uWaterMapMode;
uniform float uCausticsIntensity;
uniform float uMapStyle;
uniform float uHdrOutput;
uniform vec3 uPointLightPos;
uniform vec3 uPointLightColor;
uniform sampler2D uTex;
uniform highp sampler2DArray uShadowMap;
uniform sampler2D uTexRock;
uniform sampler2D uTexConcrete;
uniform sampler2D uTexRoof;
uniform sampler2D uTexWoodDoor;
uniform sampler2D uTexUavComposite;
uniform sampler2D uNormRock;
uniform sampler2D uNormConcrete;
uniform sampler2D uNormRoof;
uniform sampler2D uNormWoodDoor;
uniform sampler2D uNormUavComposite;

out vec4 fragColor;
${VOLUMETRIC_FOG_GLSL_CHUNK}

vec3 acesToneMap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

float hash21Safe(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float mainHashInt(ivec2 ip) {
  uvec2 q = uvec2(ip) + uvec2(374761393U, 668265263U);
  q = (q ^ (q >> 13U)) * 1274126177U;
  uint h = q.x ^ (q.y * 2246822519U);
  h = (h ^ (h >> 16U)) * 3266489917U;
  h ^= (h >> 16U);
  return float(h & 0x00FFFFFFU) * (1.0 / 16777215.0);
}

float vNoiseSafe(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = clamp(p - vec2(i), 0.0, 1.0);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mainHashInt(i), mainHashInt(i + ivec2(1, 0)), u.x),
    mix(mainHashInt(i + ivec2(0, 1)), mainHashInt(i + ivec2(1, 1)), u.x),
    u.y
  );
}

float cloudShadowWorld(vec2 xz) {
  if (uCloudCover < 0.01) return 1.0;
  vec2 uv = xz * 0.0022 + vec2(uTime * 0.004, uTime * 0.002) + vec2(4.7, 9.3);
  float c = 0.62 * vNoiseSafe(uv) + 0.38 * vNoiseSafe(uv * 2.13 + vec2(1.9, -2.4));
  float thresh = mix(0.68, 0.38, clamp(uCloudCover, 0.0, 1.0));
  float occ = smoothstep(thresh, thresh + 0.24, c);
  return 1.0 - occ * mix(0.24, 0.44, clamp(uCloudCover, 0.0, 1.0));
}

vec4 projectCsmLayer(int layer, vec3 p) {
  if (layer == 0) return uLightViewProj[0] * vec4(p, 1.0);
  if (layer == 1) return uLightViewProj[1] * vec4(p, 1.0);
  if (layer == 2) return uLightViewProj[2] * vec4(p, 1.0);
  return uLightViewProj[3] * vec4(p, 1.0);
}

float cascadeTexelAt(int layer) {
  if (layer == 0) return uCascadeTexelWorld.x;
  if (layer == 1) return uCascadeTexelWorld.y;
  if (layer == 2) return uCascadeTexelWorld.z;
  return uCascadeTexelWorld.w;
}

float sampleCsmLayer(int layer, vec3 worldPos, vec3 N, float ndotl, float rotAng) {
  float texelWorld = cascadeTexelAt(layer);
  // Normal-offset bias scaled per cascade (prevents acne without detaching wheels/landing gear)
  vec3 pOff = worldPos + N * (texelWorld * mix(1.65, 0.35, ndotl));
  vec4 lp = projectCsmLayer(layer, pOff);
  vec3 proj = lp.xyz / max(lp.w, 1e-5) * 0.5 + 0.5;
  if (proj.x < 0.001 || proj.x > 0.999 || proj.y < 0.001 || proj.y > 0.999 || proj.z > 0.999 || proj.z < 0.0001) {
    return 1.0;
  }
  float zBias = 0.00018 + 0.00048 * (1.0 - ndotl);
  float refZ = proj.z - zBias;
  float ca = cos(rotAng);
  float sa = sin(rotAng);
  mat2 rot = mat2(ca, -sa, sa, ca);
  float rad = uShadowTexel * max(0.5, uShadowPcfRadius);

  const vec2 p0  = vec2(-0.326, -0.406);
  const vec2 p1  = vec2(-0.840, -0.074);
  const vec2 p2  = vec2(-0.696,  0.457);
  const vec2 p3  = vec2(-0.203,  0.621);
  const vec2 p4  = vec2( 0.962, -0.195);
  const vec2 p5  = vec2( 0.473, -0.480);
  const vec2 p6  = vec2( 0.519,  0.767);
  const vec2 p7  = vec2( 0.185, -0.893);
  const vec2 p8  = vec2( 0.507,  0.064);
  const vec2 p9  = vec2( 0.896,  0.412);
  const vec2 p10 = vec2(-0.322, -0.933);
  const vec2 p11 = vec2(-0.792, -0.598);

  float layerF = float(layer);
  float vis = 0.0;
  if (layer >= 2 && uShadowMaxDist > 300.0) {
    // 6-tap rotated Poisson PCF on distant RTE cascades 2..3 (cuts shadow fetches 50% with smooth edges)
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p0)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p2)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p4)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p6)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p8)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p10) * rad, layerF)).r) ? 1.0 : 0.0;
    return vis / 6.0;
  }
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p0)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p1)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p2)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p3)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p4)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p5)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p6)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p7)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p8)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p9)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p10) * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p11) * rad, layerF)).r) ? 1.0 : 0.0;
  return vis / 12.0;
}

float sampleCsmShadow(vec3 worldPos, vec3 N, float ndotl) {
  if (uShadowsEnabled < 0.5 || uUseShadowMap < 0.5) return 1.0;
  float viewDepth = dot(worldPos - uShadowCamPos, normalize(uCamForward));
  if (viewDepth < 0.0 || viewDepth > uShadowMaxDist) return 1.0;

  int layer = 3;
  float splitStart = uCascadeSplits.z;
  float splitEnd = uCascadeSplits.w;
  if (viewDepth <= uCascadeSplits.x) {
    layer = 0; splitStart = 0.0; splitEnd = uCascadeSplits.x;
  } else if (viewDepth <= uCascadeSplits.y) {
    layer = 1; splitStart = uCascadeSplits.x; splitEnd = uCascadeSplits.y;
  } else if (viewDepth <= uCascadeSplits.z) {
    layer = 2; splitStart = uCascadeSplits.y; splitEnd = uCascadeSplits.z;
  }

  float rotAng = hash21Safe(gl_FragCoord.xy) * 6.2831853;
  float vis = sampleCsmLayer(layer, worldPos, N, ndotl, rotAng);

  // Smooth cascade-to-cascade transition in the outer 15% of each slice
  if (layer < 3) {
    float span = max(1.0, splitEnd - splitStart);
    float blendStart = splitEnd - span * 0.15;
    if (viewDepth > blendStart) {
      float visNext = sampleCsmLayer(layer + 1, worldPos, N, ndotl, rotAng);
      vis = mix(vis, visNext, clamp((viewDepth - blendStart) / max(span * 0.15, 0.1), 0.0, 1.0));
    }
  }

  // Smooth fade over final 14% of max shadow distance
  float fade = smoothstep(uShadowMaxDist * 0.86, uShadowMaxDist, viewDepth);
  return mix(vis, 1.0, fade);
}

vec3 sampleTriplanar(sampler2D tex, vec3 p, vec3 n, float scale) {
  vec3 w = pow(abs(n), vec3(4.0));
  w /= max(w.x + w.y + w.z, 1e-4);
  vec3 cx = texture(tex, p.zy * scale).rgb;
  vec3 cy = texture(tex, p.xz * scale).rgb;
  vec3 cz = texture(tex, p.xy * scale).rgb;
  return cx * w.x + cy * w.y + cz * w.z;
}

vec3 unpackTsNormal(vec3 rgb, float strength) {
  vec3 t = rgb * 2.0 - 1.0;
  t.xy *= strength;
  return normalize(t);
}

// Whiteout triplanar normal blending (preserves surface slope & relief; never flat RGB mix)
vec4 sampleTriplanarNR(sampler2D tex, vec3 p, vec3 nGeom, float scale, float strength) {
  vec3 w = pow(abs(nGeom), vec3(4.0));
  w /= max(w.x + w.y + w.z, 1e-4);
  vec4 sx = texture(tex, p.zy * scale);
  vec4 sy = texture(tex, p.xz * scale);
  vec4 sz = texture(tex, p.xy * scale);
  vec3 tx = unpackTsNormal(sx.rgb, strength);
  vec3 ty = unpackTsNormal(sy.rgb, strength);
  vec3 tz = unpackTsNormal(sz.rgb, strength);
  vec3 nx = vec3(tx.xy + nGeom.zy, abs(tx.z) * nGeom.x);
  vec3 ny = vec3(ty.xy + nGeom.xz, abs(ty.z) * nGeom.y);
  vec3 nz = vec3(tz.xy + nGeom.xy, abs(tz.z) * nGeom.z);
  vec3 nBlend = normalize(nx.zyx * w.x + ny.xzy * w.y + nz.xyz * w.z);
  float rough = sx.a * w.x + sy.a * w.y + sz.a * w.z;
  return vec4(nBlend, rough);
}

vec3 perturbTangentNormal(vec3 N, vec4 vTan, vec3 tsN) {
  vec3 tRaw = vTan.xyz - N * dot(N, vTan.xyz);
  if (length(tRaw) < 1e-5) return N;
  vec3 T = normalize(tRaw);
  float signW = (vTan.w < 0.0) ? -1.0 : 1.0;
  vec3 B = cross(N, T) * signW;
  return normalize(T * tsN.x + B * tsN.y + N * tsN.z);
}

vec3 fresnelSchlickRoughness(float cosTheta, vec3 F0, float roughness) {
  return F0 + (max(vec3(1.0 - roughness), F0) - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 evalCookTorranceDirect(vec3 N, vec3 V, vec3 L, vec3 albedoLin, float roughness, float metallic, vec3 sunRadiance) {
  float ndotl = max(dot(N, L), 0.0);
  if (ndotl <= 0.0) return vec3(0.0);
  float ndotv = max(dot(N, V), 1e-4);
  vec3 LV = L + V;
  vec3 H = length(LV) > 1e-4 ? normalize(LV) : N;
  float ndoth = max(dot(N, H), 0.0);
  float hdov = max(dot(H, V), 0.0);

  vec3 F0 = mix(vec3(0.04), albedoLin, metallic);
  float a = max(roughness * roughness, 0.0025);
  float a2 = a * a;
  float denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
  float D = a2 / max(PBR_PI * denom * denom, 1e-6);

  float r = roughness + 1.0;
  float k = (r * r) * 0.125;
  float gV = ndotv / (ndotv * (1.0 - k) + k + 1e-5);
  float gL = ndotl / (ndotl * (1.0 - k) + k + 1e-5);
  float G = gV * gL;

  vec3 F = F0 + (1.0 - F0) * pow(max(1.0 - hdov, 1e-6), 5.0);
  vec3 spec = min((D * G * F) / max(4.0 * ndotv * ndotl, 1e-4), vec3(16.0));
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);
  vec3 diff = kD * albedoLin / PBR_PI;
  return (diff + spec) * sunRadiance * ndotl;
}

float macroVarWorld(vec2 xz) {
  float n = 0.65 * vNoiseSafe(xz * 0.011 + vec2(1.7, 4.3))
          + 0.35 * vNoiseSafe(xz * 0.029 - vec2(2.8, 1.1));
  return mix(0.84, 1.16, n);
}

float evalWingThinnessGlsl(vec3 lp, float isTail) {
  float ax = abs(lp.x);
  if (isTail > 0.5) {
    float cNorm = clamp((lp.z + 0.065) / 0.10, 0.0, 1.0);
    float le = smoothstep(0.14, 0.24, cNorm);
    float te = 1.0 - smoothstep(0.90, 0.99, cNorm);
    float ribPhase = abs(fract(ax / 0.065) - 0.5) * 2.0;
    float ribMask = mix(1.0, 0.30, smoothstep(0.80, 0.96, ribPhase));
    float rootFade = smoothstep(0.015, 0.045, ax);
    return clamp(le * te * ribMask * rootFade, 0.0, 1.0);
  }
  float cNorm = clamp((lp.z + 0.11) / 0.25, 0.0, 1.0);
  float le = smoothstep(0.12, 0.21, cNorm);
  float mainSpar = 1.0 - smoothstep(0.0, 0.045, abs(cNorm - 0.34));
  float te = 1.0 - smoothstep(0.91, 0.99, cNorm);
  float ribPhase = abs(fract(ax / 0.095) - 0.5) * 2.0;
  float ribMask = mix(1.0, 0.32, smoothstep(0.80, 0.96, ribPhase));
  float rootFade = smoothstep(0.055, 0.115, ax);
  return clamp(le * (1.0 - mainSpar) * te * ribMask * rootFade, 0.0, 1.0);
}

float pondNormRadiusMain(vec2 xz) {
  vec2 q = (xz - vec2(${WATER_POND_SPEC.centerX.toFixed(1)}, ${WATER_POND_SPEC.centerZ.toFixed(1)})) / vec2(${WATER_POND_SPEC.radiusX.toFixed(1)}, ${WATER_POND_SPEC.radiusZ.toFixed(1)});
  float ang = atan(q.y, q.x);
  float wobble = 1.0 + 0.07 * sin(2.0 * ang + 0.6) + 0.05 * cos(3.0 * ang - 0.9) + 0.03 * sin(5.0 * ang + 1.4);
  return length(q) / wobble;
}

float waterBoundsMaskMain(vec2 xz) {
  if (uWaterMapMode > 0.5 && uWaterMapMode < 1.5) {
    return 1.0 - smoothstep(0.92, 1.05, pondNormRadiusMain(xz));
  } else if (uWaterMapMode >= 1.5) {
    float coastZ = 286.0 + 7.5 * sin(xz.x * 0.0045) + 3.5 * cos(xz.x * 0.011);
    return smoothstep(coastZ - 1.0, coastZ + 3.5, xz.y);
  }
  return 0.0;
}

vec2 causticWarpMain(vec2 p, float t) {
  float wx = (vNoiseSafe(p * 0.42 + vec2(t * 0.04, -t * 0.03)) - 0.5) * 0.55;
  float wz = (vNoiseSafe(p * 0.42 + vec2(-t * 0.03 + 7.3, t * 0.04 + 2.9)) - 0.5) * 0.55;
  return p + vec2(wx, wz);
}

float voronoiCausticCellMain(vec2 p, float t) {
  vec2 ip = floor(p);
  vec2 fp = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      vec2 off = vec2(float(ox), float(oy));
      vec2 cell = ip + off;
      float h1 = hash21Safe(cell);
      float h2 = hash21Safe(cell + vec2(17.3, 29.1));
      vec2 site = off + vec2(
        0.5 + 0.42 * sin(t + 6.2831853 * h1),
        0.5 + 0.42 * sin(t * 0.91 + 6.2831853 * h2)
      );
      float d = length(site - fp);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return pow(clamp(1.0 - (d2 - d1) * 1.35, 0.0, 1.0), 7.0);
}

float evalWaterCausticsMain(vec2 worldXZ, float t) {
  vec2 pw = causticWarpMain(worldXZ, t);
  float a = voronoiCausticCellMain(pw * 0.98 + vec2(t * 0.06, -t * 0.04), t * 0.65);
  vec2 rotB = mat2(0.82, 0.57, -0.57, 0.82) * pw;
  float b = voronoiCausticCellMain(rotB * 1.38 + vec2(-t * 0.05 + 11.4, t * 0.07 + 5.7), t * 0.52 + 2.1);
  return (a * 0.55 + b * 0.35 + a * b * 2.2) * uCausticsIntensity;
}

void main() {
  if (vClipDist < 0.0) discard;
  vec3 N = normalize(vNormal);
  // Two-sided normal flip for single-layer thin membranes (wing control surfaces & windsock fabric)
  if ((uMaterialKind > 7.5 && uMaterialKind < 8.5) || (uMaterialKind > 9.5 && uMaterialKind < 10.5)) {
    if (!gl_FrontFacing) N = -N;
  }
  vec3 geomN = N;
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 LV = L + V;
  vec3 H = length(LV) > 1e-4 ? normalize(LV) : N;

  float ndotlGeom = max(dot(geomN, L), 0.0);
  bool texOn = (uModernShading > 0.5 && uTextureEnabled > 0.5);
  bool pbrOn = (uModernShading > 0.5 && uPbrNormalEnabled > 0.5);
  vec3 base = vColor * uTint.rgb;
  float rwyGrain = 0.5;
  float rwyDetail = 0.0;
  vec2 rwyTexel = vWorldPos.xz * (uModernShading > 0.5 ? 16.0 : 22.0);
  if (uRunwayMaterial > 0.5 && (uModernShading < 0.5 || texOn || pbrOn)) {
    if (uModernShading > 0.5) {
      ivec2 iuvI = ivec2(floor(rwyTexel));
      vec2 fuv = clamp(rwyTexel - vec2(iuvI), 0.0, 1.0);
      vec2 u = fuv * fuv * (3.0 - 2.0 * fuv);
      float a = mainHashInt(iuvI);
      float b = mainHashInt(iuvI + ivec2(1, 0));
      float c = mainHashInt(iuvI + ivec2(0, 1));
      float d = mainHashInt(iuvI + ivec2(1, 1));
      rwyGrain = mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
    } else {
      vec2 iuv = floor(rwyTexel);
      rwyGrain = fract(sin(dot(iuv, vec2(12.9898, 78.233))) * 43758.5453);
    }
    rwyDetail = 1.0 - smoothstep(0.25, 1.0, max(fwidth(rwyTexel.x), fwidth(rwyTexel.y)));
    if (uModernShading < 0.5 || texOn) {
      base *= 1.0 + (rwyGrain - 0.5) * rwyDetail * (uModernShading > 0.5 ? 0.14 : 0.24);
    }
  }
  float texAlpha = 1.0;
  if (uUseTexture > 0.5) {
    vec4 texel = texture(uTex, vUv);
    base *= texel.rgb;
    texAlpha = texel.a;
  }

  vec3 finalRgb;
  if (uModernShading < 0.5) {
    float hemi = 0.5 + 0.5 * N.y;
    vec3 ambient = mix(vec3(0.22, 0.27, 0.22), vec3(0.36, 0.48, 0.62), hemi);
    float spec = pow(max(dot(N, H), 0.0), max(uSpecPower, 2.0)) * uSpecStrength * step(0.01, ndotlGeom);
    vec3 lit = base * (ambient + vec3(0.95, 0.92, 0.86) * ndotlGeom * 0.85)
             + vec3(1.0, 0.98, 0.94) * spec
             + uEmissive;
    float dist = length(uCamPos - vWorldPos);
    float fogFactor = 1.0 - exp(-uFogDensity * dist * dist);
    finalRgb = mix(lit, uFogColor, clamp(fogFactor, 0.0, 1.0));
  } else {
    float sunVis = sampleCsmShadow(vWorldPos, geomN, ndotlGeom);
    float cloudVis = cloudShadowWorld(vWorldPos.xz);

    bool isClay = (uDiagMode > 0.5 && uDiagMode < 1.5);
    float rough = clamp(sqrt(2.0 / max(uSpecPower, 2.0)), 0.08, 0.92);
    float metallic = 0.0;
    float fresStr = uFresnelStrength;
    float specStr = uSpecStrength;
    float aoFactor = 1.0;

    if (!isClay) {
      if (uMaterialKind > 5.5 && uMaterialKind < 6.5) {
        // Slope-aware rock strata vs grassy ridges (triplanar albedo + distance-faded Whiteout triplanar normal)
        float slope = abs(geomN.y);
        float ridgeDetail = vNoiseSafe(vWorldPos.xz * 0.035 + vec2(3.1, 7.2));
        float rockMask = (1.0 - smoothstep(0.68, 0.92, slope)) * smoothstep(3.0, 20.0, vWorldPos.y);
        float snowMask = smoothstep(58.0, 96.0, vWorldPos.y) * smoothstep(0.55, 0.85, slope);
        if (texOn) {
          vec3 rockTex = sampleTriplanar(uTexRock, vWorldPos, geomN, 0.055);
          float strataBand = 0.93 + 0.10 * sin(vWorldPos.y * 0.34 + vNoiseSafe(vWorldPos.xz * 0.018) * 3.1);
          vec3 rockCol = rockTex * strataBand * macroVarWorld(vWorldPos.xz);
          vec3 mossCol = mix(vec3(0.28, 0.34, 0.18), vec3(0.42, 0.40, 0.24), ridgeDetail) * macroVarWorld(vWorldPos.xz);
          vec3 valleyBase = (uMapStyle > 1.5 && uMapStyle < 2.5) ? vec3(0.46, 0.45, 0.28) : vec3(0.42, 0.46, 0.26);
          float footH = smoothstep(0.0, 22.0, vWorldPos.y);
          base = mix(valleyBase, mossCol, footH);
          base = mix(base, rockCol, rockMask * 0.90);
          base = mix(base, vec3(0.84, 0.87, 0.91), snowMask * 0.80);
        }
        rough = 0.88;
        specStr = 0.03;
        fresStr = 0.02;
        float rockDist = length(uCamPos - vWorldPos);
        float rockNormFade = 1.0 - smoothstep(65.0, 340.0, rockDist);
        if (pbrOn && rockNormFade > 0.01) {
          vec4 nr = sampleTriplanarNR(uNormRock, vWorldPos, geomN, 0.055, 1.05 * rockNormFade);
          N = nr.xyz;
          rough = clamp(mix(nr.a, 0.88, snowMask * 0.6), 0.68, 0.90);
          metallic = 0.0;
        } else if (pbrOn) {
          rough = mix(0.84, 0.88, snowMask * 0.6);
          metallic = 0.0;
        }
      } else if (uMaterialKind > 6.5 && uMaterialKind < 7.5) {
        // Airfield buildings (hangar, tower, campus, aprons) — Whiteout triplanar normals & PBR bands
        float mVar = macroVarWorld(vWorldPos.xz);
        float cLum = dot(vColor, vec3(0.299, 0.587, 0.114));
        float isYellowLine = step(0.55, vColor.r) * step(0.45, vColor.g) * step(vColor.b, 0.25);
        float isGuide = step(0.55, vColor.g) * step(vColor.r, 0.35);
        if (vWorldPos.y < 0.08 && geomN.y > 0.90) {
          if (texOn && isYellowLine < 0.5 && isGuide < 0.5) {
            float ag1 = vNoiseSafe(vWorldPos.xz * 0.95);
            float ag2 = vNoiseSafe(vWorldPos.xz * 3.8 + vec2(4.1, 7.3));
            float apronGrain = 0.72 + 0.34 * ag1 + 0.18 * (ag2 - 0.5);
            vec3 neutralApron = vec3(0.24, 0.25, 0.27) * apronGrain;
            base = mix(base, neutralApron, 0.78) * mVar;
          }
          rough = pbrOn ? 0.88 : 0.74;
          specStr = 0.05;
          fresStr = 0.03;
          if (pbrOn) {
            float apFade = 1.0 - smoothstep(10.0, 52.0, length(uCamPos - vWorldPos));
            float hx = vNoiseSafe((vWorldPos.xz + vec2(0.05, 0.0)) * 9.0) - vNoiseSafe((vWorldPos.xz - vec2(0.05, 0.0)) * 9.0);
            float hz = vNoiseSafe((vWorldPos.xz + vec2(0.0, 0.05)) * 9.0) - vNoiseSafe((vWorldPos.xz - vec2(0.0, 0.05)) * 9.0);
            N = normalize(vec3(geomN.x - hx * 0.14 * apFade, geomN.y, geomN.z - hz * 0.14 * apFade));
            rough = clamp(0.84 + 0.08 * vNoiseSafe(vWorldPos.xz * 0.8), 0.80, 0.96);
            metallic = 0.0;
          }
        } else if (geomN.y > 0.65 && vWorldPos.y >= 0.08) {
          if (texOn) {
            vec3 roofTex = sampleTriplanar(uTexRoof, vWorldPos, geomN, 0.18);
            base = mix(roofTex, roofTex * (vColor / max(cLum, 0.18)), 0.30) * mVar;
          }
          rough = 0.64;
          specStr = 0.12;
          fresStr = 0.08;
          if (pbrOn) {
            vec4 nr = sampleTriplanarNR(uNormRoof, vWorldPos, geomN, 0.18, 1.05);
            N = nr.xyz;
            rough = clamp(nr.a, 0.65, 0.84);
            metallic = 0.0;
          }
        } else if (vColor.b > vColor.r * 1.55 && vColor.b > 0.35 && cLum < 0.42) {
          // Tower glass windows: very smooth EO/glass response
          rough = pbrOn ? 0.08 : 0.12;
          specStr = 0.85;
          fresStr = 0.58;
          metallic = 0.0;
        } else if (cLum < 0.24) {
          if (texOn) {
            vec3 doorTex = sampleTriplanar(uTexWoodDoor, vWorldPos, geomN, 0.28);
            base = doorTex * mVar;
          }
          rough = 0.78;
          specStr = 0.08;
          fresStr = 0.04;
          if (pbrOn) {
            vec4 nr = sampleTriplanarNR(uNormWoodDoor, vWorldPos, geomN, 0.28, 1.05);
            N = nr.xyz;
            rough = clamp(nr.a, 0.68, 0.88);
            metallic = 0.0;
          }
        } else {
          if (texOn) {
            vec3 wallTex = sampleTriplanar(uTexConcrete, vWorldPos, geomN, 0.16);
            vec3 tintedWall = wallTex * mix(vec3(1.0), clamp(vColor / max(cLum, 0.15), 0.72, 1.25), 0.35);
            base = mix(base, tintedWall, 0.72) * mVar;
          }
          rough = 0.82;
          specStr = 0.05;
          fresStr = 0.03;
          if (pbrOn) {
            vec4 nr = sampleTriplanarNR(uNormConcrete, vWorldPos, geomN, 0.16, 1.05);
            N = nr.xyz;
            rough = clamp(nr.a, 0.72, 0.90);
            metallic = 0.0;
          }
        }
        aoFactor = smoothstep(-0.02, 0.28, vWorldPos.y) * 0.16 + 0.84;
      } else if (uRunwayMaterial > 0.5) {
        float lum = dot(base, vec3(0.299, 0.587, 0.114));
        float paintMask = smoothstep(0.32, 0.55, lum);
        if (texOn) {
          float mVar = macroVarWorld(vWorldPos.xz);
          base *= mix(mVar, 1.0, paintMask * 0.85);
        }
        if (pbrOn) {
          // Fine high-frequency tangent-space normal relief for realistic matte tarmac (zero wavy blobs)
          float e = 0.032;
          float gR = vNoiseSafe((vWorldPos.xz + vec2(e, 0.0)) * 15.0);
          float gL = vNoiseSafe((vWorldPos.xz - vec2(e, 0.0)) * 15.0);
          float gU = vNoiseSafe((vWorldPos.xz + vec2(0.0, e)) * 15.0);
          float gD = vNoiseSafe((vWorldPos.xz - vec2(0.0, e)) * 15.0);
          float cR = vNoiseSafe((vWorldPos.xz + vec2(0.08, 0.0)) * 5.2);
          float cL = vNoiseSafe((vWorldPos.xz - vec2(0.08, 0.0)) * 5.2);
          float cU = vNoiseSafe((vWorldPos.xz + vec2(0.0, 0.08)) * 5.2);
          float cD = vNoiseSafe((vWorldPos.xz - vec2(0.0, 0.08)) * 5.2);
          float fadeDist = (1.0 - smoothstep(6.0, 38.0, length(uCamPos - vWorldPos))) * mix(1.0, 0.25, paintMask);
          vec3 tsN = normalize(vec3(
            -((gR - gL) * 0.18 + (cR - cL) * 0.07) * fadeDist,
            -((gU - gD) * 0.18 + (cU - cD) * 0.07) * fadeDist,
            1.0
          ));
          N = perturbTangentNormal(geomN, vTangent, tsN);
          rough = clamp(mix(0.84 + (rwyGrain - 0.5) * 0.10, 0.88, paintMask), 0.80, 0.96);
          metallic = 0.0;
        } else {
          rough = mix(0.68 + (rwyGrain - 0.5) * 0.12, 0.78, paintMask);
        }
        specStr = mix(0.05, 0.03, paintMask);
        fresStr = mix(0.04, 0.02, paintMask);
        // Subtle world-space puddles when visual wetness > 0 (zero physics change)
        if (uWetness > 0.01) {
          float pNoise = 0.65 * vNoiseSafe(vWorldPos.xz * 0.085 + vec2(2.3, 5.1))
                       + 0.35 * vNoiseSafe(vWorldPos.xz * 0.24 - vec2(1.4, 3.8));
          float puddle = smoothstep(0.68 - uWetness * 0.36, 0.82 - uWetness * 0.28, pNoise);
          float damp = clamp(uWetness * 0.50, 0.0, 1.0) * (1.0 - paintMask * 0.5);
          base *= mix(1.0, 0.72, damp);
          base *= mix(1.0, 0.68, puddle * uWetness * (1.0 - paintMask * 0.65));
          rough = mix(rough, 0.52, damp);
          rough = mix(rough, 0.11, puddle * clamp(uWetness, 0.0, 1.0));
          specStr = mix(specStr, 0.08, damp);
          specStr = mix(specStr, 0.48, puddle * clamp(uWetness, 0.0, 1.0));
          fresStr = mix(fresStr, 0.08, damp);
          fresStr = mix(fresStr, 0.68, puddle * clamp(uWetness, 0.0, 1.0));
          N = mix(N, geomN, puddle * clamp(uWetness, 0.0, 1.0));
          if (uWetness > 0.55 && puddle > 0.25) {
            vec2 rUv = vWorldPos.xz * 2.4;
            vec2 rCell = floor(rUv);
            vec2 rFrac = fract(rUv) - 0.5;
            float rSeed = hash21Safe(rCell);
            float rPhase = fract(uTime * 1.15 + rSeed * 7.31);
            vec2 rOff = vec2(hash21Safe(rCell + 3.7), hash21Safe(rCell + 9.2)) - 0.5;
            vec2 rVec = rFrac - rOff * 0.45;
            float rDist = length(rVec);
            float rArg = (rDist - rPhase * 0.42) * 26.0;
            float rRing = exp(-(rArg * rArg)) * (1.0 - rPhase);
            float rActive = step(0.55, rSeed) * puddle * (1.0 - smoothstep(18.0, 62.0, length(uCamPos - vWorldPos)));
            vec2 rNorm = rDist > 1e-3 ? (rVec / rDist) : vec2(0.0);
            N = normalize(vec3(N.x + rNorm.x * rRing * 0.09 * rActive, N.y, N.z + rNorm.y * rRing * 0.09 * rActive));
          }
        }
      } else if (uMaterialKind > 0.5 && uMaterialKind < 1.5) {
        // UAV fuselage: painted composite weave + subtle warm belly differentiation
        if (texOn) {
          vec3 comp = sampleTriplanar(uTexUavComposite, vLocalPos, vLocalNormal, 2.6);
          float compFactor = clamp(comp.r / 0.815, 0.76, 1.18);
          base *= compFactor;
          float bellyMask = 1.0 - smoothstep(-0.45, 0.05, vLocalNormal.y);
          base = mix(base, mix(base, vec3(0.816, 0.541, 0.329), 0.38), bellyMask);
        }
        rough = 0.72;
        specStr = 0.09;
        fresStr = 0.04;
        if (pbrOn) {
          vec4 nr = sampleTriplanarNR(uNormUavComposite, vLocalPos, vLocalNormal, 2.6, 0.55);
          N = normalize(uNormalMat * nr.xyz);
          float cLum = dot(vColor, vec3(0.299, 0.587, 0.114));
          float cSat = max(vColor.r, max(vColor.g, vColor.b)) - min(vColor.r, min(vColor.g, vColor.b));
          if (vLocalPos.z < -0.505 && cSat < 0.08 && cLum > 0.68) {
            // V3 forward metallic pitot tube
            rough = clamp(nr.a * 0.82, 0.25, 0.42);
            metallic = 0.90;
          } else if (vLocalPos.z < -0.515 && cLum < 0.18) {
            // V3 nose EO/IR lens
            N = geomN;
            rough = 0.08;
            metallic = 0.0;
          } else {
            // Satin painted composite body (roughness 0.30..0.50, metallic 0.05)
            rough = clamp(nr.a, 0.30, 0.50);
            metallic = 0.05;
          }
        }
      } else if (uMaterialKind > 8.5 && uMaterialKind < 9.5) {
        // SuperNova v2 glossy-satin BWB composite fuselage (keeps white/black livery untouched)
        if (texOn) {
          vec3 comp = sampleTriplanar(uTexUavComposite, vLocalPos, vLocalNormal, 2.8);
          base *= clamp(comp.r / 0.815, 0.84, 1.12);
        }
        rough = 0.36;
        specStr = 0.62;
        fresStr = 0.30;
        if (pbrOn) {
          vec4 nr = sampleTriplanarNR(uNormUavComposite, vLocalPos, vLocalNormal, 2.8, 0.72);
          N = normalize(uNormalMat * nr.xyz);
          rough = clamp(nr.a * 0.88, 0.30, 0.44);
          metallic = 0.06;
        }
      } else if (uMaterialKind > 7.5 && uMaterialKind < 8.5) {
        // UAV wings, V-tail, control surfaces: fine composite skin + vertex-color masking
        float greenDom = smoothstep(0.12, 0.40, vColor.g - max(vColor.r, vColor.b));
        if (texOn) {
          vec3 comp = sampleTriplanar(uTexUavComposite, vLocalPos, vLocalNormal, 3.8);
          float compFactor = clamp(comp.r / 0.815, 0.78, 1.16);
          float redDom = smoothstep(0.15, 0.45, vColor.r - max(vColor.g, vColor.b));
          float blueDom = smoothstep(0.12, 0.40, vColor.b - vColor.r);
          vec3 wingCol = base * mix(compFactor, 1.0 + (compFactor - 1.0) * 1.35, blueDom);
          wingCol = mix(wingCol, wingCol * (0.94 + 0.12 * comp.r), redDom);
          wingCol = mix(wingCol, vec3(0.227, 0.239, 0.259) * compFactor, greenDom * 0.28);
          base = wingCol;
        }
        rough = 0.60;
        specStr = 0.20;
        fresStr = 0.10;
        if (pbrOn) {
          vec4 nr = sampleTriplanarNR(uNormUavComposite, vLocalPos, vLocalNormal, 3.8, 0.58);
          N = normalize(uNormalMat * nr.xyz);
          rough = clamp(nr.a, 0.30, 0.50);
          metallic = mix(0.05, 0.10, greenDom);
        }
      } else if (uMaterialKind > 1.5 && uMaterialKind < 2.5) {
        // Vulcanized rubber tires + dark technical surface + ground contact darkening
        if (texOn) {
          vec3 comp = sampleTriplanar(uTexUavComposite, vLocalPos, vLocalNormal, 5.2);
          base *= clamp(comp.r / 0.815, 0.76, 1.10);
        }
        rough = 0.90;
        specStr = 0.02;
        fresStr = 0.01;
        if (pbrOn) {
          vec4 nr = sampleTriplanarNR(uNormUavComposite, vLocalPos, vLocalNormal, 5.2, 0.75);
          N = normalize(uNormalMat * nr.xyz);
          rough = clamp(0.88 + (nr.a - 0.30) * 0.35, 0.86, 0.97);
          metallic = 0.0;
        }
        aoFactor = smoothstep(-0.01, 0.14, vWorldPos.y) * 0.35 + 0.65;
      } else if (uMaterialKind > 2.5 && uMaterialKind < 3.5) {
        // Cockpit canopy / EO-IR camera dome glass (very smooth 0.05..0.15)
        rough = pbrOn ? 0.07 : 0.09;
        specStr = 1.05;
        fresStr = 0.88;
        metallic = 0.0;
      } else if (uMaterialKind > 3.5 && uMaterialKind < 4.5) {
        // Motor nacelles / shafts / mounts / radar / props: metallic PBR (roughness 0.25..0.45, metallic 0.85..0.95)
        if (texOn) {
          vec3 comp = sampleTriplanar(uTexUavComposite, vLocalPos, vLocalNormal, 4.5);
          base *= clamp(comp.r / 0.815, 0.72, 1.18);
        }
        rough = 0.26;
        specStr = 0.58;
        fresStr = 0.36;
        if (pbrOn) {
          vec4 nr = sampleTriplanarNR(uNormUavComposite, vLocalPos, vLocalNormal, 4.5, 0.65);
          N = normalize(uNormalMat * nr.xyz);
          rough = clamp(0.25 + (nr.a - 0.30) * 0.80, 0.25, 0.45);
          metallic = 0.88;
        }
      } else if (uMaterialKind > 9.5 && uMaterialKind < 10.5) {
        // Windsock fabric cone: matte woven cloth, two-sided normal flip already applied
        rough = pbrOn ? 0.86 : 0.82;
        specStr = 0.05;
        fresStr = 0.03;
        metallic = 0.0;
      } else if (uMaterialKind > 10.5 && uMaterialKind < 11.5) {
        // Recessed pond basin: natural river stone/pebble bed + wet darkened shore collar (0..0.20 m)
        float wetRim = smoothstep(-0.26, -0.01, vWorldPos.y);
        if (texOn) {
          vec3 bedTex = sampleTriplanar(uTexRock, vWorldPos, geomN, 0.22);
          float bedVar = 0.86 + 0.24 * vNoiseSafe(vWorldPos.xz * 0.45 + vec2(3.1, 7.2));
          base = mix(base, bedTex * vec3(1.12, 1.02, 0.84) * bedVar, 0.52);
        }
        base *= mix(1.0, 0.52, wetRim);
        rough = mix(0.84, 0.16, wetRim);
        metallic = 0.0;
        if (pbrOn) {
          vec4 nr = sampleTriplanarNR(uNormRock, vWorldPos, geomN, 0.22, 0.85);
          N = nr.xyz;
          rough = mix(clamp(nr.a, 0.72, 0.90), 0.15, wetRim);
        }
      } else {
        aoFactor = smoothstep(-0.02, 0.22, vWorldPos.y) * 0.14 + 0.86;
        if (pbrOn) {
          rough = clamp(rough, 0.45, 0.92);
          metallic = 0.0;
        }
      }
    } else {
      base = vec3(0.68, 0.67, 0.65);
      rough = 0.80;
      specStr = 0.06;
      fresStr = 0.04;
      metallic = 0.0;
    }

    if (uDiagMode > 1.5 && uDiagMode < 2.5) {
      finalRgb = clamp(base, 0.0, 1.0);
    } else if (uDiagMode > 2.5 && uDiagMode < 3.5) {
      finalRgb = N * 0.5 + 0.5;
    } else if (uDiagMode > 3.5) {
      finalRgb = vec3(sunVis * cloudVis);
    } else {
      vec3 albedoLin = pow(max(base, vec3(0.0)), vec3(2.2));
      float nightScale = 1.0 - uNightFactor * 0.78;
      float hemi = 0.5 + 0.5 * N.y;
      float totalSunVis = sunVis * cloudVis;
      vec3 sunTintCol = mix(vec3(1.62, 1.52, 1.36), vec3(0.32, 0.40, 0.62), uNightFactor);
      // Cool sky ambient is NEVER cut by direct-sun shadow (keeps textures legible inside shadows)
      vec3 skyAmb = mix(vec3(0.11, 0.14, 0.13), vec3(0.30, 0.44, 0.66), hemi) * nightScale * aoFactor;

      // 06 Water Caustics: underwater Voronoi projection + 25% direct-sun energy conservation
      float uwCausticEdge = 0.0;
      float uwDirectScale = 1.0;
      vec3 causticLin = vec3(0.0);
      bool causticsActive = (!isClay && uCausticsEnabled > 0.5 && uHasWater > 0.5);
      float uwBoundsMain = causticsActive ? waterBoundsMaskMain(vWorldPos.xz) : 0.0;
      if (causticsActive && uRunwayMaterial < 0.5 && vWorldPos.y < uWaterHeight && uwBoundsMain > 0.001) {
        float derinlik = max(0.0, uWaterHeight - vWorldPos.y);
        uwCausticEdge = smoothstep(0.0, 0.04, derinlik) * uwBoundsMain;
        uwDirectScale = mix(1.0, 0.75, uwCausticEdge);
        float upMask = max(dot(N, vec3(0.0, 1.0, 0.0)), 0.0);
        if (upMask > 0.001 && totalSunVis > 0.001) {
          vec2 rXZ = L.xz / 1.33;
          float rY = sqrt(max(1.0 - dot(rXZ, rXZ), 0.16));
          vec2 projXZ = vWorldPos.xz + rXZ * (derinlik / rY);
          float cNet = evalWaterCausticsMain(projXZ, uTime);
          float depthFade = exp(-derinlik * 0.35);
          vec3 gunesRengi = sunTintCol * nightScale;
          causticLin = albedoLin * gunesRengi * cNet * upMask * depthFade * uwCausticEdge * totalSunVis;
        }
      }

      vec3 litLin;
      if (pbrOn) {
        // 03 PBR: Cook-Torrance GGX + Schlick Fresnel + energy-conserving kD
        float ndotv = max(dot(N, V), 1e-4);
        vec3 F0 = mix(vec3(0.04), albedoLin, metallic);
        vec3 Fenv = fresnelSchlickRoughness(ndotv, F0, rough);
        vec3 kDenv = (vec3(1.0) - Fenv) * (1.0 - metallic);
        vec3 sunRadiance = sunTintCol * PBR_PI;
        vec3 direct = evalCookTorranceDirect(N, V, L, albedoLin, rough, metallic, sunRadiance) * (totalSunVis * uwDirectScale);
        vec3 reflDir = reflect(-V, N);
        float reflSky = smoothstep(-0.08, 0.25, reflDir.y);
        vec3 envSharp = mix(vec3(0.10, 0.14, 0.09) * nightScale, pow(uFogColor, vec3(2.2)) * 1.18, reflSky);
        envSharp = mix(envSharp, vec3(0.16, 0.40, 0.88) * nightScale, clamp(reflDir.y, 0.0, 1.0));
        vec3 envIrr = mix(envSharp, skyAmb * 1.15, smoothstep(0.08, 0.90, rough));
        // Subtle sunward sky glint on metallic & glossy glass (unshadowed ambient stays soft)
        vec3 envRefl = envIrr * Fenv * (1.0 - rough * 0.45) * mix(0.65, 1.0, hemi) * aoFactor;
        vec3 ambDiff = kDenv * albedoLin * skyAmb * 0.85;
        vec3 emTerm = (uMaterialKind > 11.5 && uMaterialKind < 12.5) ? (albedoLin * uEmissive) : uEmissive;
        litLin = ambDiff + envRefl + direct + causticLin + (isClay ? vec3(0.0) : emTerm * (1.15 + uNightFactor * 0.55));
      } else {
        // 01+02 baseline: flat diffuse + legacy highlight + CSM shadow
        float ndotl = max(dot(N, L), 0.0);
        float a2 = rough * rough * rough * rough;
        float ndoth = max(dot(N, H), 0.0);
        float denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
        float ggxD = a2 / max(PBR_PI * denom * denom, 1e-4);
        float fresnel = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 4.0);
        vec3 specCol = vec3(1.0, 0.96, 0.88) * (ggxD * 0.075 * specStr * ndotl * totalSunVis * uwDirectScale * nightScale);
        vec3 reflDir = reflect(-V, N);
        float reflSky = smoothstep(-0.08, 0.22, reflDir.y);
        vec3 envRefl = mix(vec3(0.09, 0.14, 0.09) * nightScale, pow(uFogColor, vec3(2.2)) * 1.15, reflSky);
        envRefl = mix(envRefl, vec3(0.16, 0.38, 0.82) * nightScale, clamp(reflDir.y, 0.0, 1.0));
        vec3 rimCol = envRefl * (fresnel * fresStr * (0.45 + 0.55 * hemi));
        vec3 sunCol = sunTintCol * (ndotl * totalSunVis * uwDirectScale);
        vec3 emTerm = (uMaterialKind > 11.5 && uMaterialKind < 12.5) ? (albedoLin * uEmissive) : uEmissive;
        litLin = albedoLin * (skyAmb * 0.85 + sunCol) + causticLin + specCol + rimCol + (isClay ? vec3(0.0) : emTerm * (1.15 + uNightFactor * 0.55));
      }

      // 08 Dynamic flickering orange point light (active only when FLARE_TEST_ENABLED)
      if (!isClay && dot(uPointLightColor, uPointLightColor) > 1e-4) {
        vec3 pVec = uPointLightPos - vWorldPos;
        float pDist = length(pVec);
        float pAtt = 1.0 / (1.0 + 0.14 * pDist + 0.09 * pDist * pDist);
        float pNdotL = max(dot(N, pVec / max(pDist, 1e-4)), 0.0);
        litLin += albedoLin * uPointLightColor * (pNdotL * pAtt / PBR_PI);
      }

      // 06 Water Caustics: weak bounce on downward-facing undersides strictly over water (0..6 m)
      if (causticsActive && uRunwayMaterial < 0.5 && vWorldPos.y > uWaterHeight + 0.01 && vWorldPos.y < uWaterHeight + 6.0) {
        float inWaterBounds = uwBoundsMain;
        float downMask = max(dot(N, vec3(0.0, -1.0, 0.0)), 0.0);
        if (inWaterBounds > 0.001 && downMask > 0.001) {
          float hAbove = vWorldPos.y - uWaterHeight;
          float hFade = exp(-hAbove * 0.42) * (1.0 - smoothstep(4.2, 6.0, hAbove));
          vec2 bounceXZ = vWorldPos.xz - (L.xz / 1.33) * (min(hAbove, 4.0) * 0.35);
          float cBounce = evalWaterCausticsMain(bounceXZ, uTime);
          float waterSunVis = mix(0.30, 1.0, sampleCsmShadow(vec3(vWorldPos.x, uWaterHeight + 0.05, vWorldPos.z), vec3(0.0, 1.0, 0.0), max(L.y, 0.0))) * cloudVis;
          vec3 gunesRengi = sunTintCol * nightScale;
          litLin += albedoLin * gunesRengi * cBounce * (0.18 * inWaterBounds * downMask * hFade * waterSunVis);
        }
      }

      // 04 Subsurface Scattering: warm backlit transmission ONLY on thin wing/V-tail bays & windsock fabric
      if (!isClay && uSssEnabled > 0.5 && uSssIntensity > 0.001) {
        bool isWingSkin = (uMaterialKind > 7.5 && uMaterialKind < 8.5);
        bool isWindsock = (uMaterialKind > 9.5 && uMaterialKind < 10.5);
        if (isWingSkin || isWindsock) {
          float incelik = 0.0;
          vec3 inceRenk = vec3(1.0, 0.88, 0.72);
          vec3 kalinRenk = vec3(0.55, 0.08, 0.04);
          if (isWingSkin) {
            float isTail = step(8.2, uMaterialKind);
            incelik = evalWingThinnessGlsl(vLocalPos, isTail);
            float redTip = smoothstep(0.18, 0.45, vColor.r - max(vColor.g, vColor.b));
            vec3 warmAlbedo = mix(albedoLin * vec3(1.42, 1.18, 0.82), vec3(1.0, 0.88, 0.72), 0.32);
            inceRenk = mix(warmAlbedo, vec3(1.0, 0.42, 0.14), redTip);
            kalinRenk = mix(albedoLin * vec3(0.38, 0.24, 0.18), vec3(0.55, 0.08, 0.04), redTip);
          } else {
            // Windsock fabric: thicker at segment stitching seams (z near 0 or 0.34), thin mid-segment
            float seamZ = min(abs(vLocalPos.z), abs(0.34 - vLocalPos.z));
            incelik = mix(0.28, 0.96, smoothstep(0.015, 0.055, seamZ));
            float isOrange = smoothstep(0.15, 0.45, vColor.r - vColor.b);
            inceRenk = mix(vec3(1.0, 0.88, 0.70), vec3(1.0, 0.46, 0.14), isOrange);
            kalinRenk = mix(vec3(0.50, 0.40, 0.30), vec3(0.48, 0.12, 0.03), isOrange);
          }
          // Self-shadow offset toward the sun (0.08..0.16 m) prevents wing self-darkening
          // while preserving cast shadows from the fuselage or opposite wing.
          vec3 sssSamplePos = vWorldPos + L * clamp(uSssOffsetM, 0.04, 0.25);
          float sssGolge = sampleCsmShadow(sssSamplePos, geomN, 1.0) * cloudVis;
          float arka = clamp(dot(-N, L) * 0.8 + 0.2, 0.0, 1.0);
          vec3 lBent = L - N * 0.25;
          vec3 lBentN = length(lBent) > 1e-4 ? normalize(lBent) : L;
          float karsi = clamp(dot(lBentN, -V), 0.0, 1.0);
          float isik = arka * (0.5 + 0.8 * pow(karsi, 6.0));
          vec3 gecisRengi = mix(kalinRenk, inceRenk, incelik);
          vec3 gunesRengi = sunTintCol * uSssIntensity * nightScale;
          litLin += gunesRengi * isik * gecisRengi * mix(0.1, 1.0, incelik) * sssGolge;
        }
      }

      float dist = length(uCamPos - vWorldPos);
      bool isUnderwater = (uHasWater > 0.5 && uRunwayMaterial < 0.5 && vWorldPos.y < uWaterHeight - 0.005 && waterBoundsMaskMain(vWorldPos.xz) > 0.5);
      vec3 mergedLin;
      if (uVolFogEnabled > 0.5) {
        if (isUnderwater) {
          mergedLin = litLin;
        } else {
          float farStart = (uMapStyle > 3.5) ? uFogMaxDist * 0.95 : uFogMaxDist * 0.75;
          float farDist = max(0.0, dist - farStart);
          float farFog = (uMapStyle > 3.5)
            ? smoothstep(uFogMaxDist * 0.95, uFogMaxDist * 2.5, dist) * 0.42
            : clamp(1.0 - exp(-uFogDensity * farDist * farDist * 0.65), 0.0, 1.0);
          vec3 fogLin = pow(uFogColor, vec3(2.2));
          mergedLin = mix(litLin, fogLin, farFog);
          float warmTint = (uMapStyle > 1.5 && uMapStyle < 2.5) ? 1.0 : 0.0;
          if (uVolFogInline > 0.5) {
            vec3 rayDir = dist > 1e-4 ? (vWorldPos - uCamPos) / dist : vec3(0.0, 0.0, -1.0);
            vec4 vf = evalVolumetricFog(uCamPos, rayDir, dist, uSunDir, uNightFactor, warmTint);
            mergedLin = mergedLin * vf.a + vf.rgb;
          }
        }
      } else {
        float heightAtten = exp(-max(0.0, vWorldPos.y) * 0.012);
        float fogFactor = clamp(1.0 - exp(-uFogDensity * dist * dist * (0.65 + 0.35 * heightAtten)), 0.0, 1.0);
        float sunScatter = pow(max(dot(-V, L), 0.0), 6.0) * 0.16 * nightScale;
        vec3 fogLin = pow(uFogColor, vec3(2.2)) + vec3(0.95, 0.82, 0.60) * sunScatter;
        mergedLin = mix(litLin, fogLin, fogFactor);
      }
      if (uHdrOutput > 0.5) {
        finalRgb = max(mergedLin, vec3(0.0));
      } else {
        finalRgb = pow(acesToneMap(mergedLin), vec3(1.0 / 2.2));
      }
    }
  }

  fragColor = vec4(finalRgb, uTint.a * texAlpha);
}
`;

export const GROUND_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform vec4 uClipPlane;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out float vClipDist;

void main() {
  vec4 wp = uModel * vec4(aPosition, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(length(aNormal) > 0.01 ? mat3(uModel) * aNormal : vec3(0.0, 1.0, 0.0));
  vClipDist = dot(wp, uClipPlane);
  gl_Position = uViewProj * wp;
}
`;

export const GROUND_SHADER_SRC = `#version 300 es
precision highp float;

#define CSM_CASCADES 4
#define GROUND_PI 3.14159265

in vec3 vWorldPos;
in vec3 vWorldNormal;
in float vClipDist;

uniform vec3 uSunDir;
uniform vec3 uCamPos;
uniform vec3 uShadowCamPos;
uniform vec4 uClipPlane;
uniform vec3 uCamForward;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uMapStyle;
uniform float uGraphicsQuality;
uniform float uTime;
uniform float uUseShadowMap;
uniform float uShadowsEnabled;
uniform float uShadowTexel;
uniform float uShadowMaxDist;
uniform float uShadowPcfRadius;
uniform mat4 uLightViewProj[CSM_CASCADES];
uniform vec4 uCascadeSplits;
uniform vec4 uCascadeTexelWorld;
uniform float uCloudCover;
uniform float uDiagMode;
uniform float uNightFactor;
uniform float uTextureEnabled;
uniform float uPbrNormalEnabled;
uniform float uPondEnabled;
uniform float uPlanarWaterActive;
uniform float uCausticsEnabled;
uniform float uCausticsIntensity;
uniform float uHdrOutput;
uniform sampler2D uRteSplatmap;
uniform sampler2D uRteOrthoTex;
uniform sampler2D uRteOrthoCoreTex;
uniform vec4 uRteBounds;
uniform vec4 uRteCoreBounds;
uniform float uRteHasSplat;
uniform float uRteHasOrtho;
uniform float uRteHasOrthoCore;
uniform vec4 uRteTakeoffPad;
uniform vec3 uPointLightPos;
uniform vec3 uPointLightColor;
uniform highp sampler2DArray uShadowMap;
uniform sampler2D uTexSoil;
uniform sampler2D uTexDryGrass;
uniform sampler2D uTexGravel;
uniform sampler2D uTexDrainStone;
uniform sampler2D uNormSoil;
uniform sampler2D uNormDryGrass;
uniform sampler2D uNormGravel;
uniform sampler2D uNormDrainStone;
uniform vec4 uBuildings[${AIRFIELD_BUILDINGS.length * 2}];

out vec4 fragColor;
${VOLUMETRIC_FOG_GLSL_CHUNK}

float hash21GroundSafe(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float groundHashInt(ivec2 ip) {
  uvec2 q = uvec2(ip) + uvec2(374761393U, 668265263U);
  q = (q ^ (q >> 13U)) * 1274126177U;
  uint h = q.x ^ (q.y * 2246822519U);
  h = (h ^ (h >> 16U)) * 3266489917U;
  h ^= (h >> 16U);
  return float(h & 0x00FFFFFFU) * (1.0 / 16777215.0);
}

float vNoiseGroundSafe(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = clamp(p - vec2(i), 0.0, 1.0);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(groundHashInt(i), groundHashInt(i + ivec2(1, 0)), u.x),
    mix(groundHashInt(i + ivec2(0, 1)), groundHashInt(i + ivec2(1, 1)), u.x),
    u.y
  );
}

float cloudShadowGround(vec2 xz) {
  if (uCloudCover < 0.01) return 1.0;
  vec2 uv = xz * 0.0022 + vec2(uTime * 0.004, uTime * 0.002) + vec2(4.7, 9.3);
  float c = 0.62 * vNoiseGroundSafe(uv) + 0.38 * vNoiseGroundSafe(uv * 2.13 + vec2(1.9, -2.4));
  float thresh = mix(0.68, 0.38, clamp(uCloudCover, 0.0, 1.0));
  float occ = smoothstep(thresh, thresh + 0.24, c);
  return 1.0 - occ * mix(0.24, 0.44, clamp(uCloudCover, 0.0, 1.0));
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = clamp(p - vec2(i), 0.0, 1.0);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = groundHashInt(i);
  float b = groundHashInt(i + ivec2(1, 0));
  float c = groundHashInt(i + ivec2(0, 1));
  float d = groundHashInt(i + ivec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float gridLine(vec2 coord, float spacing, float width) {
  vec2 p = coord / spacing;
  vec2 g = abs(fract(p - 0.5) - 0.5) / max(fwidth(p), vec2(1e-4));
  float d = min(g.x, g.y);
  return 1.0 - smoothstep(0.0, width, d);
}

vec3 acesGround(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec4 projectGroundCsmLayer(int layer, vec3 p) {
  if (layer == 0) return uLightViewProj[0] * vec4(p, 1.0);
  if (layer == 1) return uLightViewProj[1] * vec4(p, 1.0);
  if (layer == 2) return uLightViewProj[2] * vec4(p, 1.0);
  return uLightViewProj[3] * vec4(p, 1.0);
}

float groundCascadeTexelAt(int layer) {
  if (layer == 0) return uCascadeTexelWorld.x;
  if (layer == 1) return uCascadeTexelWorld.y;
  if (layer == 2) return uCascadeTexelWorld.z;
  return uCascadeTexelWorld.w;
}

float sampleGroundCsmLayer(int layer, vec3 worldPos, float ndotl, float rotAng) {
  float texelWorld = groundCascadeTexelAt(layer);
  vec3 offDir = (uMapStyle > 3.5) ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
  vec3 pOff = worldPos + offDir * (texelWorld * mix(1.25, 0.25, ndotl));
  vec4 lp = projectGroundCsmLayer(layer, pOff);
  vec3 proj = lp.xyz / max(lp.w, 1e-5) * 0.5 + 0.5;
  if (proj.x < 0.001 || proj.x > 0.999 || proj.y < 0.001 || proj.y > 0.999 || proj.z > 0.999 || proj.z < 0.0001) {
    return 1.0;
  }
  float zBias = 0.00016 + 0.00042 * (1.0 - ndotl);
  float refZ = proj.z - zBias;
  float ca = cos(rotAng);
  float sa = sin(rotAng);
  mat2 rot = mat2(ca, -sa, sa, ca);
  float rad = uShadowTexel * max(0.5, uShadowPcfRadius);

  const vec2 p0  = vec2(-0.326, -0.406);
  const vec2 p1  = vec2(-0.840, -0.074);
  const vec2 p2  = vec2(-0.696,  0.457);
  const vec2 p3  = vec2(-0.203,  0.621);
  const vec2 p4  = vec2( 0.962, -0.195);
  const vec2 p5  = vec2( 0.473, -0.480);
  const vec2 p6  = vec2( 0.519,  0.767);
  const vec2 p7  = vec2( 0.185, -0.893);
  const vec2 p8  = vec2( 0.507,  0.064);
  const vec2 p9  = vec2( 0.896,  0.412);
  const vec2 p10 = vec2(-0.322, -0.933);
  const vec2 p11 = vec2(-0.792, -0.598);

  float layerF = float(layer);
  float vis = 0.0;
  if (layer >= 2 && uShadowMaxDist > 300.0) {
    // 6-tap rotated Poisson PCF on distant RTE cascades 2..3 (cuts shadow fetches 50% with smooth edges)
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p0)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p2)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p4)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p6)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p8)  * rad, layerF)).r) ? 1.0 : 0.0;
    vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p10) * rad, layerF)).r) ? 1.0 : 0.0;
    return vis / 6.0;
  }
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p0)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p1)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p2)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p3)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p4)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p5)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p6)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p7)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p8)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p9)  * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p10) * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + (rot * p11) * rad, layerF)).r) ? 1.0 : 0.0;
  return vis / 12.0;
}

float sampleGroundCsmShadow(vec3 worldPos, float ndotl) {
  if (uShadowsEnabled < 0.5 || uUseShadowMap < 0.5) return 1.0;
  float viewDepth = dot(worldPos - uShadowCamPos, normalize(uCamForward));
  if (viewDepth < 0.0 || viewDepth > uShadowMaxDist) return 1.0;

  int layer = 3;
  float splitStart = uCascadeSplits.z;
  float splitEnd = uCascadeSplits.w;
  if (viewDepth <= uCascadeSplits.x) {
    layer = 0; splitStart = 0.0; splitEnd = uCascadeSplits.x;
  } else if (viewDepth <= uCascadeSplits.y) {
    layer = 1; splitStart = uCascadeSplits.x; splitEnd = uCascadeSplits.y;
  } else if (viewDepth <= uCascadeSplits.z) {
    layer = 2; splitStart = uCascadeSplits.y; splitEnd = uCascadeSplits.z;
  }

  float rotAng = hash21GroundSafe(gl_FragCoord.xy) * 6.2831853;
  float vis = sampleGroundCsmLayer(layer, worldPos, ndotl, rotAng);
  if (layer < 3) {
    float span = max(1.0, splitEnd - splitStart);
    float blendStart = splitEnd - span * 0.15;
    if (viewDepth > blendStart) {
      float visNext = sampleGroundCsmLayer(layer + 1, worldPos, ndotl, rotAng);
      vis = mix(vis, visNext, clamp((viewDepth - blendStart) / max(span * 0.15, 0.1), 0.0, 1.0));
    }
  }
  float fade = smoothstep(uShadowMaxDist * 0.86, uShadowMaxDist, viewDepth);
  return mix(vis, 1.0, fade);
}

vec3 sampleAntiTile(sampler2D tex, vec2 xz, float scale, float dist) {
  vec2 uv1 = xz * scale;
  // Second tap: 0.63x scale rotated 38 deg (cos=0.78801075, sin=0.61566148)
  mat2 rot38 = mat2(0.78801075, -0.61566148, 0.61566148, 0.78801075);
  vec2 uv2 = rot38 * (xz * scale * 0.63) + vec2(0.37, 0.61);
  float blend = mix(0.24, 0.76, smoothstep(0.18, 0.82, vNoiseGroundSafe(xz * 0.018 + vec2(3.7, 8.1))));
  vec3 blended = mix(texture(tex, uv1).rgb, texture(tex, uv2).rgb, blend);
  vec3 meanCol = textureLod(tex, uv1, 5.5).rgb;
  float farSmooth = smoothstep(45.0, 240.0, dist) * 0.72;
  return mix(blended, meanCol, farSmooth);
}

vec3 blendWhiteoutGround(vec3 n1, vec3 n2) {
  return normalize(vec3(n1.xy + n2.xy, max(n1.z * n2.z, 0.05)));
}

vec4 sampleAntiTileNR(sampler2D tex, vec2 xz, float scale, float strength) {
  vec2 uv1 = xz * scale;
  mat2 rot38 = mat2(0.78801075, -0.61566148, 0.61566148, 0.78801075);
  mat2 rot38T = mat2(0.78801075, 0.61566148, -0.61566148, 0.78801075);
  vec2 uv2 = rot38 * (xz * scale * 0.63) + vec2(0.37, 0.61);
  float b = smoothstep(0.22, 0.78, vNoiseGroundSafe(xz * 0.018 + vec2(3.7, 8.1)));
  vec4 s1 = texture(tex, uv1);
  vec4 s2 = texture(tex, uv2);
  vec3 t1 = s1.rgb * 2.0 - 1.0;
  vec3 t2 = s2.rgb * 2.0 - 1.0;
  t1.xy *= strength;
  t2.xy = rot38T * (t2.xy * strength);
  t1 = normalize(t1);
  t2 = normalize(t2);
  vec3 nBlended = normalize(vec3(mix(t1.xy, t2.xy, b), max(mix(t1.z, t2.z, b), 0.1)));
  float rough = mix(s1.a, s2.a, b);
  return vec4(nBlended, rough);
}

vec3 evalRunningBondStoneNormal(vec2 coord) {
  float rowH = 0.75;
  float row = floor(coord.y / rowH);
  float rowLocal = coord.y - row * rowH;
  float blockLen = 1.0 + 0.35 * hash21GroundSafe(vec2(row, 17.3));
  float rowOff = mod(row, 2.0) * 0.5 * blockLen;
  float bx = coord.x + rowOff;
  float blk = floor(bx / blockLen);
  float blkLocal = bx - blk * blockLen;
  float fw = max(fwidth(coord.x), fwidth(coord.y));
  float aaFade = 1.0 - smoothstep(0.035, 0.22, fw);
  float bevel = 0.11;
  float gx = 0.0;
  float gy = 0.0;
  if (blkLocal < bevel) gx = -(1.0 - blkLocal / bevel);
  else if (blkLocal > blockLen - bevel) gx = (blkLocal - (blockLen - bevel)) / bevel;
  if (rowLocal < bevel) gy = -(1.0 - rowLocal / bevel);
  else if (rowLocal > rowH - bevel) gy = (rowLocal - (rowH - bevel)) / bevel;
  return normalize(vec3(gx * 0.36 * aaFade, gy * 0.36 * aaFade, 1.0));
}

vec3 evalCookTorranceGround(vec3 N, vec3 V, vec3 L, vec3 albedoLin, float roughness, vec3 sunRadiance) {
  float ndotl = max(dot(N, L), 0.0);
  if (ndotl <= 0.0) return vec3(0.0);
  float ndotv = max(dot(N, V), 1e-4);
  vec3 LV = L + V;
  vec3 H = length(LV) > 1e-4 ? normalize(LV) : N;
  float ndoth = max(dot(N, H), 0.0);
  float hdov = max(dot(H, V), 0.0);
  const vec3 F0 = vec3(0.04);
  float a = max(roughness * roughness, 0.0025);
  float a2 = a * a;
  float denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
  float D = a2 / max(GROUND_PI * denom * denom, 1e-6);
  float r = roughness + 1.0;
  float k = (r * r) * 0.125;
  float G = (ndotv / (ndotv * (1.0 - k) + k + 1e-5)) * (ndotl / (ndotl * (1.0 - k) + k + 1e-5));
  vec3 F = F0 + (1.0 - F0) * pow(max(1.0 - hdov, 1e-6), 5.0);
  vec3 spec = min((D * G * F) / max(4.0 * ndotv * ndotl, 1e-4), vec3(16.0));
  vec3 kD = vec3(1.0) - F;
  return (kD * albedoLin / GROUND_PI + spec) * sunRadiance * ndotl;
}

vec3 evalRunningBondStone(vec2 coord, vec3 texCol) {
  // Perpendicular 0.75 m rows, staggered running-bond blocks 1.0..1.35 m, fwidth anti-aliased 7 cm mortar
  float rowH = 0.75;
  float row = floor(coord.y / rowH);
  float rowLocal = coord.y - row * rowH;
  float blockLen = 1.0 + 0.35 * hash21GroundSafe(vec2(row, 17.3));
  float rowOff = mod(row, 2.0) * 0.5 * blockLen;
  float bx = coord.x + rowOff;
  float blk = floor(bx / blockLen);
  float blkLocal = bx - blk * blockLen;
  float fw = max(fwidth(coord.x), fwidth(coord.y));
  float aaFade = 1.0 - smoothstep(0.035, 0.22, fw);
  float mortar = 0.07;
  float edgeX = min(blkLocal, blockLen - blkLocal);
  float edgeY = min(rowLocal, rowH - rowLocal);
  float inJoint = max(
    1.0 - smoothstep(mortar * 0.35, mortar * 0.75 + fw * 0.8, edgeY),
    1.0 - smoothstep(mortar * 0.35, mortar * 0.75 + fw * 0.8, edgeX)
  ) * aaFade;
  float tone = 0.90 + 0.20 * hash21GroundSafe(vec2(blk + row * 13.7, row * 7.1));
  return mix(texCol * mix(1.0, tone, aaFade), texCol * 0.44, inJoint);
}

float pondNormRadius(vec2 xz) {
  vec2 q = (xz - vec2(${WATER_POND_SPEC.centerX.toFixed(1)}, ${WATER_POND_SPEC.centerZ.toFixed(1)})) / vec2(${WATER_POND_SPEC.radiusX.toFixed(1)}, ${WATER_POND_SPEC.radiusZ.toFixed(1)});
  float ang = atan(q.y, q.x);
  float wobble = 1.0 + 0.07 * sin(2.0 * ang + 0.6) + 0.05 * cos(3.0 * ang - 0.9) + 0.03 * sin(5.0 * ang + 1.4);
  return length(q) / wobble;
}

vec2 causticWarpGround(vec2 p, float t) {
  float wx = (vNoiseGroundSafe(p * 0.42 + vec2(t * 0.04, -t * 0.03)) - 0.5) * 0.55;
  float wz = (vNoiseGroundSafe(p * 0.42 + vec2(-t * 0.03 + 7.3, t * 0.04 + 2.9)) - 0.5) * 0.55;
  return p + vec2(wx, wz);
}

float voronoiCausticCellGround(vec2 p, float t) {
  vec2 ip = floor(p);
  vec2 fp = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      vec2 off = vec2(float(ox), float(oy));
      vec2 cell = ip + off;
      float h1 = hash21GroundSafe(cell);
      float h2 = hash21GroundSafe(cell + vec2(17.3, 29.1));
      vec2 site = off + vec2(
        0.5 + 0.42 * sin(t + 6.2831853 * h1),
        0.5 + 0.42 * sin(t * 0.91 + 6.2831853 * h2)
      );
      float d = length(site - fp);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return pow(clamp(1.0 - (d2 - d1) * 1.35, 0.0, 1.0), 7.0);
}

float evalWaterCausticsGround(vec2 worldXZ, float t) {
  vec2 pw = causticWarpGround(worldXZ, t);
  float a = voronoiCausticCellGround(pw * 0.98 + vec2(t * 0.06, -t * 0.04), t * 0.65);
  vec2 rotB = mat2(0.82, 0.57, -0.57, 0.82) * pw;
  float b = voronoiCausticCellGround(rotB * 1.38 + vec2(-t * 0.05 + 11.4, t * 0.07 + 5.7), t * 0.52 + 2.1);
  return (a * 0.55 + b * 0.35 + a * b * 2.2) * uCausticsIntensity;
}

void main() {
  if (vClipDist < 0.0) discard;
  vec2 xz = vWorldPos.xz;
  float pondU = 9.0;
  if (uGraphicsQuality > 0.5 && uMapStyle > 0.5 && uMapStyle < 2.5 && uPondEnabled > 0.5) {
    pondU = pondNormRadius(xz);
    if (pondU < 0.996) discard;
  }
  float dist = length(uCamPos - vWorldPos);

  vec2 patchCell = floor(xz / 25.0);
  float patchTone = (uGraphicsQuality > 0.5 && uMapStyle > 0.5)
    ? (0.68 * valueNoise(xz * 0.032) + 0.32 * valueNoise(xz * 0.011 + vec2(3.1, 1.7)))
    : mix(hash21(patchCell), valueNoise(xz * 0.032), 0.78);
  vec3 grassA = (uMapStyle > 1.5 && uMapStyle < 2.5) ? vec3(0.20, 0.35, 0.16)
              : (uMapStyle > 2.5 ? vec3(0.21, 0.38, 0.18) : vec3(0.22, 0.39, 0.13));
  vec3 grassB = (uMapStyle > 1.5 && uMapStyle < 2.5) ? vec3(0.32, 0.44, 0.19)
              : (uMapStyle > 2.5 ? vec3(0.29, 0.48, 0.22) : vec3(0.28, 0.47, 0.16));
  vec3 col = mix(grassA, grassB, patchTone);

  bool texOn = (uGraphicsQuality > 0.5 && uMapStyle > 0.5 && uTextureEnabled > 0.5);
  bool pbrOn = (uGraphicsQuality > 0.5 && uMapStyle > 0.5 && uPbrNormalEnabled > 0.5);
  vec3 groundN = (uMapStyle > 3.5) ? normalize(vWorldNormal) : vec3(0.0, 1.0, 0.0);
  float groundRough = 0.90;
  float dx = max(abs(xz.x) - 9.0, 0.0);
  float dz = max(abs(xz.y) - 120.0, 0.0);
  float rwyDist = (uMapStyle > 3.5) ? 999.0 : length(vec2(dx, dz));
  float shoulder = (uMapStyle > 3.5) ? 0.0 : (1.0 - smoothstep(0.5, 4.5, rwyDist));

  if (texOn || pbrOn) {
    if (uMapStyle > 3.5 && uRteHasOrtho > 0.5 && texOn) {
      // RTE orthophoto terrain computes its own ortho+detail shading below; skip unused 16-tap classic/modern soil/grass/swale fetches!
      groundN = normalize(vWorldNormal);
      groundRough = 0.88;
    } else {
    float edgeNoise = (vNoiseGroundSafe(xz * 0.045 + vec2(5.2, 1.9)) - 0.5) * 2.0
                    + (vNoiseGroundSafe(xz * 0.14 - vec2(2.1, 6.7)) - 0.5) * 0.8;
    float dryMask = smoothstep(0.30, 0.72, patchTone + 0.14 * edgeNoise);
    float soilField = 0.62 * vNoiseGroundSafe(xz * 0.019 + vec2(9.4, 2.3))
                    + 0.38 * vNoiseGroundSafe(xz * 0.055 - vec2(4.1, 7.6));
    float soilBlend = smoothstep(0.46, 0.72, soilField + 0.14 * edgeNoise) * 0.78;
    float gravelEdge = (1.0 - smoothstep(1.2, 6.8, rwyDist + edgeNoise * 1.45)) * 0.88;
    float swaleBand = smoothstep(2.6, 3.8, rwyDist + edgeNoise * 0.75)
                    * (1.0 - smoothstep(5.4, 7.6, rwyDist + edgeNoise * 0.95));
    vec2 swaleCoord = (abs(xz.x) > 9.0) ? vec2(xz.y, abs(xz.x) - 9.0) : vec2(xz.x, abs(xz.y) - 120.0);

    if (texOn) {
      vec3 texSoil = sampleAntiTile(uTexSoil, xz, 0.16, dist);
      vec3 texDry = sampleAntiTile(uTexDryGrass, xz, 0.14, dist);
      vec3 texGravel = sampleAntiTile(uTexGravel, xz, 0.22, dist);
      vec3 texStone = sampleAntiTile(uTexDrainStone, xz, 0.28, dist);
      float macroVar = mix(0.84, 1.16, 0.65 * vNoiseGroundSafe(xz * 0.011 + vec2(1.7, 4.3))
                                      + 0.35 * vNoiseGroundSafe(xz * 0.029 - vec2(2.8, 1.1)));
      vec3 oliveGrass = texDry * ((uMapStyle > 1.5 && uMapStyle < 2.5) ? vec3(0.64, 0.78, 0.50) : vec3(0.58, 0.76, 0.44));
      vec3 warmSoil = texSoil * 0.96;
      col = mix(oliveGrass, texDry, dryMask * 0.68);
      col = mix(col, warmSoil, soilBlend);
      col = mix(col, texGravel, gravelEdge);
      if (swaleBand > 0.01) {
        vec3 stoneCol = evalRunningBondStone(swaleCoord, texStone);
        col = mix(col, stoneCol, swaleBand * 0.82);
      }
      col *= macroVar;
    }

    if (pbrOn) {
      float normFade = 1.0 - smoothstep(18.0, 95.0, dist);
      vec4 nrSoil = sampleAntiTileNR(uNormSoil, xz, 0.16, 0.58 * normFade);
      vec4 nrDry = sampleAntiTileNR(uNormDryGrass, xz, 0.14, 0.48 * normFade);
      vec4 nrGravel = sampleAntiTileNR(uNormGravel, xz, 0.22, 0.65 * normFade);
      vec4 nrStone = sampleAntiTileNR(uNormDrainStone, xz, 0.28, 0.72 * normFade);

      vec3 tsN = nrDry.xyz;
      float r = clamp(nrDry.a, 0.85, 0.98);
      tsN = normalize(mix(tsN, nrSoil.xyz, soilBlend));
      r = mix(r, clamp(nrSoil.a, 0.84, 0.97), soilBlend);
      tsN = normalize(mix(tsN, nrGravel.xyz, gravelEdge));
      r = mix(r, clamp(nrGravel.a, 0.82, 0.96), gravelEdge);
      if (swaleBand > 0.01) {
        vec3 mortarN = evalRunningBondStoneNormal(swaleCoord);
        if (abs(xz.x) <= 9.0) mortarN = vec3(mortarN.x, xz.y < 0.0 ? -mortarN.y : mortarN.y, mortarN.z);
        else mortarN = vec3(xz.x < 0.0 ? -mortarN.y : mortarN.y, mortarN.x, mortarN.z);
        vec3 stoneTsN = blendWhiteoutGround(nrStone.xyz, mortarN);
        tsN = normalize(mix(tsN, stoneTsN, swaleBand * 0.82));
        r = mix(r, clamp(nrStone.a, 0.72, 0.90), swaleBand * 0.82);
      }
      // Map flat XZ tangent-space normal (U=+X, V=+Z, N=+Y) into world space
      if (uMapStyle > 3.5) {
        vec3 baseN = normalize(vWorldNormal);
        groundN = normalize(vec3(baseN.x + tsN.x * 0.35, max(baseN.y, 0.15), baseN.z + tsN.y * 0.35));
      } else {
        groundN = normalize(vec3(tsN.x, max(tsN.z, 0.2), tsN.y));
      }
      groundRough = clamp(r, 0.72, 0.98);
    }
    }
  } else {
    if (uGraphicsQuality > 0.5 && uMapStyle > 0.5) {
      float macroNoise = valueNoise(xz * 0.0085 + vec2(4.2, 9.1));
      col = mix(col, vec3(0.23, 0.41, 0.15), macroNoise * 0.28);
      if (uMapStyle > 1.5 && uMapStyle < 2.5) {
        float scree = smoothstep(220.0, 480.0, length(xz * vec2(1.1, 0.65)));
        col = mix(col, vec3(0.34, 0.35, 0.28), scree * 0.45);
      }
    }
    float strip = 0.5 + 0.5 * sin(xz.x * 1.256637);
    col = mix(col, col * vec3(1.06, 1.08, 1.02), strip * ((uGraphicsQuality > 0.5 && uMapStyle > 0.5) ? 0.12 : 0.22));
    float micro = valueNoise(xz * 0.75);
    float microFade = 1.0 - smoothstep(25.0, 120.0, dist);
    col *= mix(1.0, 0.88 + 0.24 * micro, microFade);
    float g5 = gridLine(xz, 5.0, 1.25) * (1.0 - smoothstep(45.0, 170.0, dist));
    float g25 = gridLine(xz, 25.0, 1.35) * (1.0 - smoothstep(140.0, 460.0, dist));
    float gridVis = (uGraphicsQuality > 0.5 && uMapStyle > 0.5) ? 0.0 : 1.0;
    col = mix(col, vec3(0.35, 0.56, 0.20), g5 * 0.22 * gridVis);
    col = mix(col, vec3(0.42, 0.63, 0.24), g25 * 0.28 * gridVis);
    col = mix(col, vec3(0.27, 0.31, 0.25), shoulder * 0.55);
  }

  if (uMapStyle > 3.5) {
    // RTE Külliyesi real sloped terrain: high-res aerial orthophoto (unit 11) + splatmap roughness (unit 10) + steep-cliff triplanar
    float slope = 1.0 - clamp(groundN.y, 0.0, 1.0);
    vec2 spUv = clamp((xz - uRteBounds.xz) / max(uRteBounds.yw - uRteBounds.xz, vec2(1.0)), 0.0, 1.0);
    vec3 sp = (uRteHasSplat > 0.5) ? texture(uRteSplatmap, spUv).rgb : vec3(0.0);
    if (uRteHasOrtho > 0.5 && texOn) {
      vec3 orthoCol = texture(uRteOrthoTex, spUv).rgb;
      float cBlend = 0.0;
      if (uRteHasOrthoCore > 0.5) {
        vec2 cSpan = max(uRteCoreBounds.yw - uRteCoreBounds.xz, vec2(1.0));
        vec2 cUv = (xz - uRteCoreBounds.xz) / cSpan;
        float cEdge = min(min(cUv.x, 1.0 - cUv.x) * cSpan.x, min(cUv.y, 1.0 - cUv.y) * cSpan.y);
        cBlend = smoothstep(0.0, 45.0, cEdge);
        if (cBlend > 0.001) {
          vec3 coreCol = texture(uRteOrthoCoreTex, clamp(cUv, 0.0, 1.0)).rgb;
          orthoCol = mix(orthoCol, coreCol, cBlend);
        }
      }
      float nearFade = 1.0 - smoothstep(45.0, 210.0, dist);
      float s2DetailMix = (1.0 - cBlend) * (1.0 - smoothstep(30.0, 220.0, dist));
      // Sentinel-2 resolves broad colour fields. Keep the aerial pattern but
      // use mapped land cover for the boundaries, including outside any
      // high-resolution core. The same world coordinates apply at every LOD.
      float landMix = (1.0 - cBlend) * (1.0 - smoothstep(650.0, 1600.0, dist));
      if (landMix > 0.005) {
        float tone = dot(orthoCol, vec3(0.2126, 0.7152, 0.0722));
        float cover = smoothstep(-0.035, 0.085, orthoCol.g - orthoCol.r);
        float lawn = max(cover * 0.68, sp.r);
        vec3 earth = mix(vec3(0.40, 0.36, 0.27), vec3(0.23, 0.35, 0.155), lawn);
        earth = mix(earth, vec3(0.32, 0.335, 0.35), sp.g);
        earth = mix(earth, vec3(0.11, 0.24, 0.29), sp.b);
        // Low-frequency variation complements the near-field grain. Use
        // two incommensurate scales to avoid a visible repeating lattice.
        float soil = texture(uTexSoil, xz * 0.019).g;
        float grass = texture(uTexDryGrass, mat2(0.042, 0.027, -0.027, 0.042) * xz).g;
        float relief = clamp(1.0 + (soil - 0.36) * 0.6 + (grass - 0.60) * 0.46, 0.68, 1.30);
        float mapped = max(sp.r, max(sp.g, sp.b));
        vec3 coverCol = earth * (0.83 + 0.44 * tone) * mix(relief, 1.0, max(sp.g, sp.b) * 0.8);
        orthoCol = mix(orthoCol, coverCol, landMix * (0.60 + mapped * 0.31));
      }
      float nearMicro = 1.0 - smoothstep(10.0, 75.0, dist);
      float detailMod = 1.0;
      vec3 splatTint = orthoCol;
      if (nearFade > 0.005 || s2DetailMix > 0.005) {
        vec3 paveDet = sampleAntiTile(uTexGravel, xz, 0.24, dist);
        vec3 soilDet = sampleAntiTile(uTexSoil, xz, 0.16, dist);
        vec3 grassDet = sampleAntiTile(uTexDryGrass, xz, 0.20, dist);
        vec3 turfDet = mix(soilDet, grassDet, clamp(0.35 + sp.r * 0.65, 0.0, 1.0));
        vec3 detailTex = mix(turfDet, paveDet, clamp(sp.g, 0.0, 1.0));
        splatTint = mix(detailTex, vec3(0.18, 0.34, 0.15) * (0.85 + 0.30 * dot(grassDet, vec3(0.333))), sp.r * 0.65);
        splatTint = mix(splatTint, vec3(0.36, 0.36, 0.37) * (0.88 + 0.24 * dot(paveDet, vec3(0.333))), sp.g * 0.70);
        detailMod = clamp(0.78 + 0.44 * dot(detailTex, vec3(0.333)), 0.72, 1.28);
      }
      // Close-range crisp micro-grain (tarmac/stone/grass aggregate at 1..75 m)
      float gMed = 0.5;
      float gFine = 0.5;
      float microGrain = 1.0;
      vec2 dPad = xz - uRteTakeoffPad.xy;
      bool nearPad = uRteTakeoffPad.w > 0.5 && dot(dPad, dPad) < 625.0;
      if (nearMicro > 0.005 || nearPad) {
        gMed = dot(texture(uTexGravel, xz * 0.52).rgb, vec3(0.333));
        gFine = dot(texture(uTexGravel, xz * 1.95).rgb, vec3(0.333));
        microGrain = clamp(0.84 + 0.22 * gMed + 0.14 * gFine, 0.78, 1.22);
      }
      vec3 baseGround = mix(orthoCol, mix(orthoCol * 0.72 + splatTint * 0.28, splatTint, 0.42), s2DetailMix * 0.78);
      col = clamp(baseGround * mix(1.0, detailMod, nearFade * mix(0.50, 0.32, cBlend)) * mix(1.0, microGrain, nearMicro * 0.72), 0.0, 1.0);
      if (pbrOn && nearFade > 0.01) {
        vec2 nPave = texture(uNormGravel, xz * 0.22).xy * 2.0 - 1.0;
        vec2 nSoil = texture(uNormSoil, xz * 0.20).xy * 2.0 - 1.0;
        vec2 nFine = (texture(uNormGravel, xz * 0.62).xy * 2.0 - 1.0) * (nearMicro * 0.32);
        vec2 nMix = mix(nSoil, nPave, clamp(sp.g, 0.0, 1.0)) * (nearFade * 0.22) + nFine;
        groundN = normalize(groundN + vec3(nMix.x, 0.0, nMix.y));
      }
      groundRough = 0.88;
      groundRough = mix(groundRough, 0.92, sp.r);
      groundRough = mix(groundRough, 0.78, sp.g);
      groundRough = mix(groundRough, 0.14, sp.b);
      // Tasteful weathered dark-asphalt SuperNova UAV Launch Strip at takeoffPad
      if (nearPad) {
        float sh = sin(uRteTakeoffPad.z);
        float ch = cos(uRteTakeoffPad.z);
        float along = dPad.x * sh + dPad.y * (-ch);
        float crossP = dPad.x * ch + dPad.y * sh;
        float padEdgeX = 1.0 - smoothstep(4.2, 5.8, abs(crossP));
        float padEdgeZ = 1.0 - smoothstep(22.2, 24.2, abs(along));
        float padMask = padEdgeX * padEdgeZ;
        if (padMask > 0.002) {
          float tarmacGrain = clamp(0.86 + 0.18 * gMed + 0.14 * gFine, 0.78, 1.18);
          vec3 padCol = vec3(0.21, 0.22, 0.24) * tarmacGrain;
          float markFade = 1.0 - smoothstep(75.0, 220.0, dist);
          float inStripZ = 1.0 - smoothstep(20.6, 21.4, abs(along));
          float dashZ = step(0.45, fract(along * 0.22));
          float centerLine = (1.0 - smoothstep(0.06, 0.11, abs(crossP))) * dashZ * inStripZ;
          float sideEdge = (1.0 - smoothstep(0.05, 0.10, abs(abs(crossP) - 4.55))) * (1.0 - smoothstep(21.6, 22.3, abs(along)));
          float whiteMark = max(centerLine, sideEdge * 0.85) * markFade;
          float amberCenter = (1.0 - smoothstep(0.10, 0.16, abs(along))) * (1.0 - smoothstep(2.0, 2.35, abs(crossP)));
          float threshBars = (1.0 - smoothstep(0.28, 0.40, abs(abs(along) - 21.0))) * (1.0 - smoothstep(3.8, 4.3, abs(crossP))) * step(0.42, fract(crossP * 1.1));
          float amberMark = max(amberCenter, threshBars * 0.85) * markFade;
          padCol = mix(padCol, vec3(0.84, 0.85, 0.82), whiteMark * 0.82);
          padCol = mix(padCol, vec3(0.90, 0.66, 0.16), amberMark * 0.86);
          col = mix(col, padCol, padMask * 0.80);
          groundRough = mix(groundRough, 0.80, padMask);
        }
      }
      float cliffMask = smoothstep(0.32, 0.52, slope);
      if (cliffMask > 0.01) {
        vec3 wTri = abs(groundN);
        wTri = pow(wTri, vec3(4.0));
        wTri /= max(wTri.x + wTri.y + wTri.z, 1e-4);
        vec3 rockX = texture(uTexGravel, vWorldPos.zy * 0.08).rgb;
        vec3 rockY = texture(uTexSoil, vWorldPos.xz * 0.08).rgb;
        vec3 rockZ = texture(uTexGravel, vWorldPos.xy * 0.08).rgb;
        vec3 triRock = (rockX * wTri.x + rockY * wTri.y + rockZ * wTri.z) * vec3(0.72, 0.70, 0.74);
        col = mix(col, triRock, cliffMask * 0.45);
        groundRough = mix(groundRough, 0.86, cliffMask);
      }
    } else {
      float steepRock = smoothstep(0.11, 0.30, slope + (vNoiseGroundSafe(xz * 0.04) - 0.5) * 0.08);
      vec3 wTri = abs(groundN);
      wTri = pow(wTri, vec3(4.0));
      wTri /= max(wTri.x + wTri.y + wTri.z, 1e-4);
      vec3 rockX = texture(uTexGravel, vWorldPos.zy * 0.08).rgb;
      vec3 rockY = texture(uTexSoil, vWorldPos.xz * 0.08).rgb;
      vec3 rockZ = texture(uTexGravel, vWorldPos.xy * 0.08).rgb;
      vec3 triRock = (rockX * wTri.x + rockY * wTri.y + rockZ * wTri.z) * vec3(0.72, 0.70, 0.74);
      float greenMask = smoothstep(0.28, 0.72, vNoiseGroundSafe(xz * 0.015));
      vec3 baseUrban = mix(vec3(0.38, 0.36, 0.33), vec3(0.28, 0.37, 0.22), greenMask * 0.45);
      if (uRteHasSplat > 0.5) {
        float edgeN = (vNoiseGroundSafe(xz * 0.08) - 0.5) * 0.16;
        vec3 parkCol = mix(vec3(0.18, 0.36, 0.14), vec3(0.31, 0.43, 0.19), clamp(patchTone + edgeN, 0.0, 1.0));
        vec3 pavedCol = vec3(0.28, 0.29, 0.31) * (0.9 + 0.2 * vNoiseGroundSafe(xz * 0.15));
        col = mix(baseUrban, col * 0.88, 0.55);
        col = mix(col, parkCol, sp.r * 0.82);
        col = mix(col, pavedCol, sp.g * 0.75);
        col = mix(col, vec3(0.08, 0.28, 0.44), sp.b * 0.90);
        groundRough = mix(groundRough, 0.14, sp.b);
      } else {
        col = mix(baseUrban, col, 0.55);
      }
      col = mix(col, triRock, steepRock * 0.85);
      groundRough = mix(groundRough, 0.78, steepRock);
    }
  }

  float seaMaskOut = 0.0;
  float marmaraSubmerged = 0.0;
  float marmaraDepthM = 0.0;
  vec3 extraSpecLin = vec3(0.0);
  if (uMapStyle > 2.5 && uMapStyle < 3.5) {
    // Maltepe-Marmara coastline & Marmara Sea south of Başıbüyük campus
    vec3 promenadeCol = vec3(0.68, 0.66, 0.60);
    if (uGraphicsQuality > 0.5) {
      float coastZ = 286.0 + 7.5 * sin(xz.x * 0.0045) + 3.5 * cos(xz.x * 0.011);
      float shoreMask = smoothstep(coastZ - 11.0, coastZ, xz.y);
      float seaMask = smoothstep(coastZ, coastZ + 6.0, xz.y);
      seaMaskOut = seaMask;
      marmaraSubmerged = seaMask;
      marmaraDepthM = max(0.04, (xz.y - coastZ) * 0.22);
      float surge = 0.7 * sin(xz.x * 0.09 + uTime * 1.4) + 0.4 * cos(xz.x * 0.21 - uTime * 1.1);
      float foamBand = smoothstep(coastZ - 1.2 + surge, coastZ + 1.4 + surge, xz.y)
                     * (1.0 - smoothstep(coastZ + 1.4 + surge, coastZ + 5.8 + surge, xz.y));
      float roadZ = coastZ - 17.5;
      float road = 1.0 - smoothstep(3.4, 4.1, abs(xz.y - roadZ));
      float roadDash = (1.0 - smoothstep(0.08, 0.18, abs(xz.y - roadZ))) * step(0.55, fract(xz.x / 9.0));
      float walk = 1.0 - smoothstep(1.5, 2.0, abs(xz.y - (coastZ - 7.5)));
      float connector = (1.0 - smoothstep(1.7, 2.3, abs(xz.x + 54.5))) * step(70.0, xz.y) * step(xz.y, roadZ - 3.6);
      col = mix(col, promenadeCol, max(shoreMask * (1.0 - seaMask) * 0.72, max(walk, connector)));
      col = mix(col, vec3(0.22, 0.24, 0.27), road);
      col = mix(col, vec3(0.88, 0.86, 0.74), roadDash);

      // Multi-directional analytic swell + capillary wave derivatives (smooth, zero lattice blotches)
      float detailFade = 1.0 - smoothstep(90.0, 560.0, dist);
      float swellFade = 1.0 - smoothstep(260.0, 960.0, dist);
      float p1 = dot(xz, vec2(0.18, 0.29)) + uTime * 1.15;
      float p2 = dot(xz, vec2(-0.27, 0.19)) - uTime * 0.92;
      float p3 = dot(xz, vec2(0.54, 0.41)) + uTime * 1.65;
      float p4 = dot(xz, vec2(-0.48, 0.63)) - uTime * 1.42;
      vec2 slope = vec2(0.0);
      slope += vec2(0.18, 0.29) * cos(p1) * (0.16 * swellFade);
      slope += vec2(-0.27, 0.19) * cos(p2) * (0.13 * swellFade);
      slope += vec2(0.54, 0.41) * cos(p3) * (0.075 * detailFade);
      slope += vec2(-0.48, 0.63) * cos(p4) * (0.065 * detailFade);
      vec3 waveN = normalize(vec3(-slope.x, 1.0, -slope.y));
      vec3 viewW = normalize(uCamPos - vWorldPos);
      float waterFresnel = pow(clamp(1.0 - max(dot(waveN, viewW), 0.0), 0.0, 1.0), 4.0);
      vec3 sunN = normalize(uSunDir);
      vec3 waterHalf = normalize(sunN + viewW);
      float waterSpec = pow(max(dot(waveN, waterHalf), 0.0), 140.0) * 0.95
                      + pow(max(dot(waveN, waterHalf), 0.0), 28.0) * 0.12;
      float depthTint = smoothstep(coastZ, coastZ + 95.0, xz.y);
      float waveCrest = clamp(0.5 + 0.35 * sin(p1) + 0.25 * sin(p2), 0.0, 1.0);
      vec3 shallowWater = vec3(0.09, 0.37, 0.52);
      if (texOn) {
        // Shallow underwater running-bond stone bed with natural noise-broken edge
        float bedNoise = vNoiseGroundSafe(xz * 0.08 + vec2(1.4, 3.3)) * 5.0;
        float bedVis = (1.0 - smoothstep(2.0, 22.0, xz.y - coastZ + bedNoise)) * seaMask;
        vec3 bedStone = evalRunningBondStone(xz, sampleAntiTile(uTexDrainStone, xz, 0.28, dist));
        shallowWater = mix(shallowWater, bedStone * vec3(0.42, 0.62, 0.68), bedVis * 0.65);
      }
      vec3 deepWater = mix(vec3(0.05, 0.22, 0.40), vec3(0.08, 0.30, 0.50), waveCrest);
      vec3 baseSea = mix(shallowWater, deepWater, depthTint);
      vec3 seaCol = mix(baseSea, uFogColor * 0.90, clamp(waterFresnel * 0.68, 0.0, 0.68));
      seaCol = mix(seaCol, vec3(0.86, 0.91, 0.95), foamBand * 0.62);
      if (uPlanarWaterActive > 0.5) {
        if (uClipPlane.y > 0.5 && xz.y > coastZ - 2.0) discard;
        // Render submerged coastal stone/sand bed under the planar-reflective water sheet
        vec3 seabedCol = texOn
          ? evalRunningBondStone(xz, sampleAntiTile(uTexDrainStone, xz, 0.28, dist)) * vec3(0.68, 0.64, 0.52)
          : vec3(0.32, 0.31, 0.25);
        col = mix(col, seabedCol, seaMask);
        extraSpecLin = vec3(0.0);
        // Wet darkened shoreline band (0..20 cm capillary zone)
        float wetCoast = smoothstep(coastZ - 5.5, coastZ, xz.y) * (1.0 - seaMask);
        col *= mix(1.0, 0.48, wetCoast);
        groundRough = mix(groundRough, 0.18, wetCoast);
        seaMaskOut = 0.0;
      } else {
        col = mix(col, seaCol, seaMask);
        extraSpecLin = vec3(1.0, 0.94, 0.80) * (waterSpec * seaMask * (1.0 - foamBand * 0.7));
      }
    } else {
      float coastWave = valueNoise(xz * 0.015) * 18.0;
      float shoreMask = smoothstep(275.0, 292.0, xz.y + coastWave);
      float seaMask = smoothstep(292.0, 315.0, xz.y + coastWave);
      float ripple = valueNoise(xz * 0.14 + vec2(3.1, 7.4));
      vec3 seaCol = mix(vec3(0.06, 0.23, 0.42), vec3(0.11, 0.36, 0.58), ripple);
      col = mix(col, promenadeCol, shoreMask * (1.0 - seaMask) * 0.72);
      col = mix(col, seaCol, seaMask);
    }
  }

  // Wet darkened shoreline collar around the east-side pond (0..20 cm wet capillary rim)
  if (pondU >= 0.996 && pondU < 1.095) {
    float wetRim = 1.0 - smoothstep(1.00, 1.095, pondU);
    col *= mix(1.0, 0.46, wetRim);
    groundRough = mix(groundRough, 0.16, wetRim);
  }

  float ndotl = (uMapStyle > 3.5) ? max(dot(groundN, normalize(uSunDir)), 0.0) : max(uSunDir.y, 0.0);
  float shadow = 0.0;
  float sunVis = 1.0;
  vec3 finalRgb;
  if (uGraphicsQuality < 0.5 || uMapStyle < 0.5) {
    if (uMapStyle < 3.5) {
      for (int i = 0; i < ${AIRFIELD_BUILDINGS.length}; i++) {
        vec4 footprint = uBuildings[2*i];
        vec2 a = (footprint.xy - footprint.zw - xz) / uSunDir.xz;
        vec2 b = (footprint.xy + footprint.zw - xz) / uSunDir.xz;
        vec2 nearFace = min(a, b), farFace = max(a, b);
        float enter = max(0.0, max(nearFace.x, nearFace.y));
        float leave = min(uBuildings[2*i+1].x / uSunDir.y, min(farFace.x, farFace.y));
        float penumbra = 0.08 + enter * 0.009;
        shadow = max(shadow, smoothstep(-penumbra, penumbra, leave - enter));
      }
    }
    vec3 lit = col * (0.40 + 0.72 * ndotl * (1.0 - shadow));
    float fogFactor = 1.0 - exp(-uFogDensity * dist * dist);
    finalRgb = mix(lit, uFogColor, clamp(fogFactor, 0.0, 1.0));
  } else {
    if (uShadowsEnabled > 0.5 && uUseShadowMap > 0.5) {
      sunVis = sampleGroundCsmShadow(vWorldPos, ndotl);
      shadow = 1.0 - sunVis;
    } else if (uShadowsEnabled > 0.5 && uMapStyle < 3.5) {
      for (int i = 0; i < ${AIRFIELD_BUILDINGS.length}; i++) {
        vec4 footprint = uBuildings[2*i];
        vec2 a = (footprint.xy - footprint.zw - xz) / uSunDir.xz;
        vec2 b = (footprint.xy + footprint.zw - xz) / uSunDir.xz;
        vec2 nearFace = min(a, b), farFace = max(a, b);
        float enter = max(0.0, max(nearFace.x, nearFace.y));
        float leave = min(uBuildings[2*i+1].x / uSunDir.y, min(farFace.x, farFace.y));
        float penumbra = 0.08 + enter * 0.009;
        shadow = max(shadow, smoothstep(-penumbra, penumbra, leave - enter));
      }
      sunVis = 1.0 - shadow;
    }
    float cShadow = cloudShadowGround(xz);
    if (uDiagMode > 1.5 && uDiagMode < 2.5) {
      finalRgb = clamp(col, 0.0, 1.0);
    } else if (uDiagMode > 2.5 && uDiagMode < 3.5) {
      finalRgb = mix(groundN, vec3(0.0, 1.0, 0.0), seaMaskOut) * 0.5 + 0.5;
    } else if (uDiagMode > 3.5) {
      finalRgb = vec3(sunVis * cShadow);
    } else {
      bool isClay = (uDiagMode > 0.5 && uDiagMode < 1.5);
      vec3 gBase = isClay ? vec3(0.68, 0.67, 0.65) : col;
      vec3 colLin = pow(max(gBase, vec3(0.0)), vec3(2.2));
      float nightScale = 1.0 - uNightFactor * 0.78;
      vec3 sunTint = (uMapStyle > 1.5 && uMapStyle < 2.5)
        ? vec3(1.62, 1.38, 1.08)
        : vec3(1.50, 1.44, 1.32);
      sunTint = mix(sunTint, vec3(0.32, 0.40, 0.62), uNightFactor);
      // Cool blue-sky ambient NEVER cut by shadow (textures stay readable inside shadow)
      vec3 skyAmbGround = vec3(0.24, 0.34, 0.46) * nightScale;
      float uwDirectScale = 1.0;
      vec3 causticLin = vec3(0.0);
      if (!isClay && uCausticsEnabled > 0.5 && marmaraSubmerged > 0.01) {
        uwDirectScale = mix(1.0, 0.75, marmaraSubmerged);
        vec3 Lc = normalize(uSunDir);
        vec2 rXZ = Lc.xz / 1.33;
        float rY = sqrt(max(1.0 - dot(rXZ, rXZ), 0.16));
        vec2 projXZ = xz + rXZ * (marmaraDepthM / rY);
        float cNet = evalWaterCausticsGround(projXZ, uTime);
        float depthFade = exp(-marmaraDepthM * 0.35);
        vec3 nSurf = mix(groundN, vec3(0.0, 1.0, 0.0), seaMaskOut);
        float upMask = max(dot(nSurf, vec3(0.0, 1.0, 0.0)), 0.0);
        float planarScale = (uPlanarWaterActive > 0.5) ? 1.0 : 0.45;
        causticLin = colLin * (sunTint * nightScale) * cNet * depthFade * upMask * (sunVis * cShadow) * marmaraSubmerged * planarScale;
      }
      vec3 litLin;
      if (pbrOn && seaMaskOut < 0.99) {
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(uCamPos - vWorldPos);
        vec3 nEff = mix(groundN, vec3(0.0, 1.0, 0.0), seaMaskOut);
        float rEff = isClay ? 0.88 : groundRough;
        vec3 direct = evalCookTorranceGround(nEff, V, L, colLin, rEff, sunTint * GROUND_PI) * (sunVis * cShadow * uwDirectScale);
        vec3 Fenv = vec3(0.04) + (max(vec3(1.0 - rEff), vec3(0.04)) - vec3(0.04)) * pow(clamp(1.0 - max(dot(nEff, V), 0.0), 0.0, 1.0), 5.0);
        vec3 kDenv = vec3(1.0) - Fenv;
        vec3 envRefl = skyAmbGround * Fenv * (1.0 - rEff * 0.65);
        litLin = kDenv * colLin * skyAmbGround + envRefl + direct + causticLin + (isClay ? vec3(0.0) : extraSpecLin * sunVis * cShadow);
      } else {
        float sunLit = ndotl * sunVis * cShadow * uwDirectScale;
        litLin = colLin * (skyAmbGround + sunTint * sunLit) + causticLin + (isClay ? vec3(0.0) : extraSpecLin * sunVis * cShadow);
      }
      if (!isClay && dot(uPointLightColor, uPointLightColor) > 1e-4) {
        vec3 nG = mix(groundN, vec3(0.0, 1.0, 0.0), seaMaskOut);
        vec3 pVec = uPointLightPos - vWorldPos;
        float pDist = length(pVec);
        float pAtt = 1.0 / (1.0 + 0.14 * pDist + 0.09 * pDist * pDist);
        float pNdotL = max(dot(nG, pVec / max(pDist, 1e-4)), 0.0);
        litLin += colLin * uPointLightColor * (pNdotL * pAtt / GROUND_PI);
      }
      bool isUnderwaterGround = (marmaraSubmerged > 0.5 && uPlanarWaterActive > 0.5);
      vec3 mergedLin;
      float horizonFade = (uMapStyle > 3.5)
        ? 0.0
        : smoothstep(1150.0, 2200.0, dist);
      if (uMapStyle > 3.5 && uRteHasSplat > 0.5) {
        vec2 normPos = clamp((xz - uRteBounds.xz) / max(uRteBounds.yw - uRteBounds.xz, vec2(1.0)), 0.0, 1.0);
        float edgeDist = min(min(normPos.x, 1.0 - normPos.x), min(normPos.y, 1.0 - normPos.y));
        horizonFade = 1.0 - smoothstep(0.0, 0.085, edgeDist);
      }
      if (uVolFogEnabled > 0.5) {
        if (isUnderwaterGround) {
          mergedLin = litLin;
        } else {
          float farStart = (uMapStyle > 3.5) ? uFogMaxDist * 0.95 : uFogMaxDist * 0.75;
          float farDist = max(0.0, dist - farStart);
          float farFog = (uMapStyle > 3.5)
            ? smoothstep(uFogMaxDist * 0.95, uFogMaxDist * 2.5, dist) * 0.42
            : clamp(1.0 - exp(-uFogDensity * farDist * farDist * 0.65), 0.0, 1.0);
          farFog = max(farFog, horizonFade);
          vec3 fogLin = pow(max(uFogColor, vec3(1e-6)), vec3(2.2));
          mergedLin = mix(litLin, fogLin, farFog);
          float warmTint = (uMapStyle > 1.5 && uMapStyle < 2.5) ? 1.0 : 0.0;
          if (uVolFogInline > 0.5) {
            vec3 rayDir = dist > 1e-4 ? (vWorldPos - uCamPos) / dist : vec3(0.0, 0.0, -1.0);
            vec4 vf = evalVolumetricFog(uCamPos, rayDir, dist, uSunDir, uNightFactor, warmTint);
            mergedLin = mergedLin * vf.a + vf.rgb;
          }
        }
      } else {
        float fogFactor = max(clamp(1.0 - exp(-uFogDensity * dist * dist), 0.0, 1.0), horizonFade);
        vec3 fogLin = pow(max(uFogColor, vec3(1e-6)), vec3(2.2));
        mergedLin = mix(litLin, fogLin, fogFactor);
      }
      if (uHdrOutput > 0.5) {
        finalRgb = max(mergedLin, vec3(0.0));
      } else {
        finalRgb = pow(max(acesGround(mergedLin), vec3(1e-6)), vec3(1.0 / 2.2));
      }
    }
  }
  fragColor = vec4(finalRgb, 1.0);
}
`;

export const RTE_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec3 aColor;
layout(location = 4) in vec4 aInstPosYaw;
layout(location = 5) in vec2 aInstScaleVar;

uniform mat4 uViewProj;
uniform float uInstanced;
uniform float uRtePreset;
uniform vec3 uCamPos;
uniform vec4 uClipPlane;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec2 vUv;
out vec3 vColor;
out float vVariant;
out float vClipDist;

void main() {
  vec3 lp = aPos;
  vec3 ln = aNorm;
  float varId = 0.0;
  if (uInstanced > 0.5) {
    float cy = cos(aInstPosYaw.w);
    float sy = sin(aInstPosYaw.w);
    vec3 sp = lp * max(aInstScaleVar.x, 0.1);
    lp = vec3(sp.x * cy - sp.z * sy, sp.y, sp.x * sy + sp.z * cy) + aInstPosYaw.xyz;
    ln = normalize(vec3(ln.x * cy - ln.z * sy, ln.y, ln.x * sy + ln.z * cy));
    varId = aInstScaleVar.y;
  }
  vWorldPos = lp;
  vWorldNormal = normalize(ln);
  vUv = aUv;
  vColor = aColor;
  vVariant = varId;
  vec4 wp = vec4(lp, 1.0);
  vClipDist = dot(wp, uClipPlane);
  gl_Position = uViewProj * wp;
}
`;

export const RTE_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

#define CSM_CASCADES 4
#define RTE_PI 3.14159265

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec2 vUv;
in vec3 vColor;
in float vVariant;
in float vClipDist;

uniform vec3 uSunDir;
uniform vec3 uCamPos;
uniform vec3 uShadowCamPos;
uniform vec3 uCamForward;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uTime;
uniform float uRtePreset;
uniform float uDuskFactor;
uniform float uNightFactor;
uniform float uUseShadowMap;
uniform float uShadowsEnabled;
uniform float uShadowTexel;
uniform float uShadowMaxDist;
uniform float uShadowPcfRadius;
uniform mat4 uLightViewProj[CSM_CASCADES];
uniform vec4 uCascadeSplits;
uniform vec4 uCascadeTexelWorld;
uniform highp sampler2DArray uShadowMap;
uniform float uHdrOutput;
uniform float uDiagMode;

out vec4 fragColor;

float rteHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec4 rteProjectCsmLayer(int layer, vec3 p) {
  if (layer == 0) return uLightViewProj[0] * vec4(p, 1.0);
  if (layer == 1) return uLightViewProj[1] * vec4(p, 1.0);
  if (layer == 2) return uLightViewProj[2] * vec4(p, 1.0);
  return uLightViewProj[3] * vec4(p, 1.0);
}

float rteSampleCsm(vec3 wp, vec3 worldN, float ndotl) {
  if (uShadowsEnabled < 0.5 || uUseShadowMap < 0.5) return 1.0;
  float viewDepth = dot(wp - uShadowCamPos, normalize(uCamForward));
  if (viewDepth < 0.0 || viewDepth >= uShadowMaxDist) return 1.0;
  int casc = 3;
  if (viewDepth <= uCascadeSplits.x) casc = 0;
  else if (viewDepth <= uCascadeSplits.y) casc = 1;
  else if (viewDepth <= uCascadeSplits.z) casc = 2;
  float tw = (casc == 0) ? uCascadeTexelWorld.x : (casc == 1 ? uCascadeTexelWorld.y : (casc == 2 ? uCascadeTexelWorld.z : uCascadeTexelWorld.w));
  vec3 offWp = wp + normalize(worldN) * (tw * mix(1.25, 0.35, ndotl));
  vec4 lp = rteProjectCsmLayer(casc, offWp);
  vec3 proj = lp.xyz / max(lp.w, 1e-5) * 0.5 + 0.5;
  if (proj.x <= 0.002 || proj.x >= 0.998 || proj.y <= 0.002 || proj.y >= 0.998 || proj.z >= 1.0 || proj.z < 0.0001) return 1.0;
  float biasScale = mix(1.0, 1.35, step(300.0, uShadowMaxDist));
  float bias = max(0.0011 * (1.0 - ndotl), 0.00035) * (1.0 + float(casc) * 0.45) * biasScale;
  float lit = 0.0;
  vec2 stepUv = vec2(uShadowTexel * max(uShadowPcfRadius, 1.0));
  if (casc <= 1) {
    for (int dy = -1; dy <= 1; dy++) {
      for (int dx = -1; dx <= 1; dx++) {
        float sd = texture(uShadowMap, vec3(proj.xy + vec2(float(dx), float(dy)) * stepUv, float(casc))).r;
        lit += (proj.z - bias <= sd) ? 1.0 : 0.0;
      }
    }
    lit /= 9.0;
  } else {
    float cLayer = float(casc);
    lit += (proj.z - bias <= texture(uShadowMap, vec3(proj.xy, cLayer)).r) ? 1.0 : 0.0;
    lit += (proj.z - bias <= texture(uShadowMap, vec3(proj.xy + vec2(stepUv.x, 0.0), cLayer)).r) ? 1.0 : 0.0;
    lit += (proj.z - bias <= texture(uShadowMap, vec3(proj.xy - vec2(stepUv.x, 0.0), cLayer)).r) ? 1.0 : 0.0;
    lit += (proj.z - bias <= texture(uShadowMap, vec3(proj.xy + vec2(0.0, stepUv.y), cLayer)).r) ? 1.0 : 0.0;
    lit += (proj.z - bias <= texture(uShadowMap, vec3(proj.xy - vec2(0.0, stepUv.y), cLayer)).r) ? 1.0 : 0.0;
    lit *= 0.2;
  }
  float fade = 1.0 - smoothstep(uShadowMaxDist * 0.85, uShadowMaxDist, viewDepth);
  return mix(1.0, lit, fade);
}

vec3 rteAces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

${VOLUMETRIC_FOG_GLSL_CHUNK}

void main() {
  if (vClipDist < 0.0) discard;
  vec3 N = normalize(vWorldNormal);
  vec3 toCam = uCamPos - vWorldPos;
  float camDist = length(toCam);
  vec3 V = camDist > 1e-4 ? (toCam / camDist) : vec3(0.0, 0.0, 1.0);
  vec3 L = normalize(uSunDir);
  bool isGreenLeafCard = (uRtePreset > 19.5 && uRtePreset < 20.5 && vColor.g > vColor.r * 1.12);
  bool isPurpleLeafCard = (uRtePreset > 25.5 && uRtePreset < 26.5 && vColor.r > vColor.g * 1.35 && vColor.r > 0.30);
  if (isGreenLeafCard || isPurpleLeafCard) {
    vec2 c = vUv - 0.5;
    if (camDist <= 260.0) {
      // Near/mid trees: organic 5-lobe dappled leaf card cutout with fast radial pre-reject
      float r2 = dot(c, c);
      if (r2 > 0.28) discard;
      if (r2 > 0.09) {
        float ang = atan(c.y, c.x);
        float lobe = 0.065 * sin(ang * 5.0 + vVariant * 1.7) + 0.032 * cos(ang * 11.0 - vUv.x * 7.0);
        float edgeNoise = 0.04 * sin(vUv.x * 23.0) * cos(vUv.y * 19.0);
        if (length(c * vec2(1.04, 0.96)) > 0.41 + lobe + edgeNoise) discard;
      }
    } else {
      // Distant trees (>260 m): skip atan/sin/cos cutout ALU with cheap circular crown silhouette
      if (dot(c, c) > 0.19) discard;
    }
    if (!gl_FrontFacing) N = -N;
  }
  vec3 geomN = N;

  vec3 albedoLin = pow(clamp(vColor, 0.0, 1.0), vec3(2.2));
  float rough = 0.84;
  float metal = 0.0;
  vec3 emissiveHdr = vec3(0.0);
  float isLeaf = 0.0;

  bool isRteBuilding = (uRtePreset < 9.5) || (uRtePreset > 13.5 && uRtePreset < 15.5);
  if (isRteBuilding) {
    float camDistB = camDist;
    bool isFacModern = (uRtePreset < 0.5);
    bool isYemekhane = (uRtePreset > 0.5 && uRtePreset < 1.5);
    bool isSurrounding = (uRtePreset > 1.5 && uRtePreset < 2.5);
    bool isSports = (uRtePreset > 2.5 && uRtePreset < 3.5);
    bool isMosque = (uRtePreset > 4.5 && uRtePreset < 5.5);
    bool isFacTech = (uRtePreset > 5.5 && uRtePreset < 6.5);
    bool isHangarWork = (uRtePreset > 6.5 && uRtePreset < 7.5);
    bool isMtaHangar = (uRtePreset > 7.5 && uRtePreset < 8.5);
    bool isHealthChecker = (uRtePreset > 8.5 && uRtePreset < 9.5);
    bool isDormitory = (uRtePreset > 13.5 && uRtePreset < 14.5);
    bool isConstYurt = (uRtePreset > 14.5 && uRtePreset < 15.5);
    // Step 11 Seljuk-modern Marmara facades (wall-local UVs) & anti-aliased roofs (N.y > 0.35 keeps pitched roofs free of windows)
    if (N.y > 0.35) {
      float gravel = 0.96 + 0.08 * rteHash21(floor(vWorldPos.xz * 1.5));
      albedoLin = albedoLin * gravel;
      rough = 0.82;
      bool isTerracotta = (vColor.r > vColor.b + 0.09);
      bool isSkylightGlass = (isYemekhane && vColor.b > vColor.r + 0.08);
      bool isGreenRoof = (isYemekhane && vColor.g > vColor.r + 0.05);
      if (isSkylightGlass) {
        // Yemekhane 3D architectural glass skylight lanterns
        float ndvS = max(dot(N, V), 0.0);
        float fresS = 0.08 + 0.92 * pow(clamp(1.0 - ndvS, 0.0, 1.0), 4.0);
        vec3 skyReflS = mix(vec3(0.28, 0.42, 0.58), vec3(0.68, 0.78, 0.90), clamp(V.y * 0.5 + 0.5, 0.0, 1.0));
        skyReflS = mix(skyReflS, vec3(0.84, 0.52, 0.34), uDuskFactor * 0.6);
        albedoLin = mix(vec3(0.08, 0.14, 0.22), skyReflS, clamp(fresS * 0.90, 0.28, 0.95));
        rough = 0.08;
        metal = 0.14;
      } else if (isGreenRoof) {
        // Yemekhane lush landscaped green-roof grass deck (real_9.jpg)
        float turfFade = 1.0 - smoothstep(100.0, 320.0, camDistB);
        float turfMicro = 0.86 + 0.28 * rteHash21(floor(vWorldPos.xz * 3.2));
        float turfPatch = 0.92 + 0.16 * sin(vWorldPos.x * 0.28) * cos(vWorldPos.z * 0.25);
        albedoLin = albedoLin * mix(1.0, turfMicro * turfPatch, turfFade * 0.75);
        rough = 0.90;
        metal = 0.0;
      } else if (isHangarWork || isMtaHangar) {
        // Standing-seam low-slope slate-grey industrial metal gabled roof (vali_3.jpg & real_9.jpg)
        bool isMtaTrimRoof = isMtaHangar && ((vColor.b > vColor.r + 0.08) || (vColor.r > vColor.b + 0.20));
        float seamFadeH = 1.0 - smoothstep(120.0, 360.0, camDistB);
        float rib = smoothstep(0.41, 0.50, abs(fract((vWorldPos.x * 0.73 + vWorldPos.z * 0.68) * 1.45) - 0.5));
        float lap = smoothstep(0.47, 0.50, abs(fract((vWorldPos.x * 0.68 - vWorldPos.z * 0.73) * 0.18) - 0.5));
        if (isMtaTrimRoof) {
          rough = 0.32;
          metal = 0.40;
        } else {
          albedoLin = mix(albedoLin, pow(vec3(0.42, 0.47, 0.50), vec3(2.2)), 0.22);
          albedoLin *= mix(1.0, 0.82, max(rib, lap * 0.65) * seamFadeH);
          rough = 0.38;
          metal = 0.35;
        }
      } else if (isConstYurt) {
        // Unfinished raw poured grey concrete top deck with formwork seams & rebar core patches
        float cFade = 1.0 - smoothstep(90.0, 280.0, camDistB);
        float formGrid = max(
          smoothstep(0.46, 0.50, abs(fract(vWorldPos.x * 0.35) - 0.5)),
          smoothstep(0.46, 0.50, abs(fract(vWorldPos.z * 0.35) - 0.5))
        );
        float rebarPatch = step(0.76, rteHash21(floor(vWorldPos.xz * 0.45)));
        vec3 rawDeck = pow(vec3(0.57, 0.57, 0.55), vec3(2.2));
        albedoLin = mix(albedoLin, rawDeck, 0.45) * (1.0 - 0.14 * formGrid * cFade);
        albedoLin = mix(albedoLin, rawDeck * 0.64, rebarPatch * cFade * 0.55);
        rough = 0.92;
        metal = 0.0;
      } else if (isHealthChecker) {
        // Crisp white architectural membrane roof with expansion joints
        float jFadeH = 1.0 - smoothstep(90.0, 300.0, camDistB);
        float jh = max(
          smoothstep(0.47, 0.50, abs(fract(vWorldPos.x * 0.18) - 0.5)),
          smoothstep(0.47, 0.50, abs(fract(vWorldPos.z * 0.18) - 0.5))
        );
        albedoLin *= mix(1.0, 0.90, jh * jFadeH);
        rough = 0.80;
        metal = 0.04;
      } else if (isTerracotta || (isSurrounding && N.y < 0.99)) {
        // Smooth distance-faded clay-tile ribbing for pitched Istanbul roofs & terracotta dorm/campus roofs
        float tileFade = 1.0 - smoothstep(130.0, 380.0, camDistB);
        float tileRib = 0.94 + 0.12 * sin(vWorldPos.x * 3.8 + vWorldPos.z * 3.8);
        albedoLin *= mix(1.0, tileRib, tileFade * 0.42);
        rough = 0.78;
      } else if ((isFacModern || isFacTech) && N.y < 0.96) {
        // Floating light silver-grey / bronze-slate standing-seam metal eave canopy (vali_3.jpg & real_4.jpg)
        bool isTealEave = (vColor.b >= vColor.r * 1.01 && vColor.r > 0.50);
        float seamFade = 1.0 - smoothstep(110.0, 340.0, camDistB);
        float seamFreq = isTealEave ? 1.35 : 0.45;
        float seam = smoothstep(0.42, 0.50, abs(fract((vWorldPos.x + vWorldPos.z) * seamFreq) - 0.5));
        if (isTealEave) {
          albedoLin *= mix(1.0, 0.86, seam * seamFade);
          rough = 0.34;
          metal = 0.42;
        } else {
          vec3 eaveTint = isFacTech ? vec3(0.36, 0.34, 0.31) : vec3(0.42, 0.45, 0.49);
          albedoLin = mix(albedoLin, eaveTint, 0.18);
          albedoLin *= mix(1.0, 0.88, seam * seamFade);
          rough = 0.38;
          metal = 0.36;
        }
      } else if ((isFacModern || isFacTech || isYemekhane || isDormitory) && N.y >= 0.96) {
        // Clean architectural ivory/parapet flat deck with subtle membrane expansion joints
        float jointFade = 1.0 - smoothstep(90.0, 300.0, camDistB);
        float jx = smoothstep(0.47, 0.50, abs(fract(vWorldPos.x * 0.16) - 0.5));
        float jz = smoothstep(0.47, 0.50, abs(fract(vWorldPos.z * 0.16) - 0.5));
        float joint = max(jx, jz);
        albedoLin *= mix(1.0, 0.88, joint * jointFade);
        rough = isDormitory ? 0.84 : 0.78;
        metal = 0.04;
      }
    } else if (vWorldPos.y > -900.0) {
      // Exact wall-local meter UVs (encoded in build_rte_campus.py: u = horiz_m/5, v = rel_y/5)
      float horizM = vUv.x * 5.0;
      float wallRelY = vUv.y * 5.0;
      if (wallRelY < -1200.0) {
        // Iconic Marmara perforated travertine brise-soleil lattice screen (FACULTY_MODERN & FACULTY_TECH, real_4.jpg & vali_2.jpg)
        float perfFade = 1.0 - smoothstep(75.0, 220.0, camDistB);
        float px = abs(fract(horizM / 0.42) - 0.5);
        float py = abs(fract(vWorldPos.y / 0.38) - 0.5);
        float hole = (1.0 - smoothstep(0.18, 0.24, px)) * (1.0 - smoothstep(0.20, 0.26, py));
        float ashlar = max(
          smoothstep(0.45, 0.49, abs(fract(horizM / 1.4) - 0.5)),
          smoothstep(0.45, 0.49, abs(fract(vWorldPos.y / 0.9) - 0.5))
        );
        vec3 latStone = albedoLin * (1.0 - 0.08 * ashlar * perfFade);
        if (isFacTech) {
          latStone = mix(latStone, pow(vec3(0.816, 0.745, 0.620), vec3(2.2)), 0.24);
        }
        vec3 latHole = vec3(0.035, 0.042, 0.055);
        albedoLin = mix(latStone, latHole, hole * perfFade * 0.92);
        rough = mix(0.76, 0.25, hole * perfFade);
        metal = mix(0.0, 0.15, hole * perfFade);
      } else if (wallRelY < -100.0) {
        if (vColor.r < 0.20 && !isHangarWork && !isMtaHangar && !isConstYurt) {
          // Glossy dark reflective stepped-pyramid entrance glass & Yemekhane recessed floor-2 colonnade glass
          float doorMullV = smoothstep(0.44, 0.49, abs(fract(horizM / 1.25) - 0.5));
          float doorMullH = smoothstep(0.45, 0.49, abs(fract(vWorldPos.y / 2.2) - 0.5));
          float dMull = max(doorMullV, doorMullH);
          float ndvD = max(dot(N, V), 0.0);
          float fresD = 0.08 + 0.92 * pow(clamp(1.0 - ndvD, 0.0, 1.0), 4.0);
          vec3 skyReflD = mix(vec3(0.20, 0.31, 0.46), vec3(0.62, 0.74, 0.88), clamp(V.y * 0.5 + 0.5, 0.0, 1.0));
          skyReflD = mix(skyReflD, vec3(0.78, 0.46, 0.28), uDuskFactor * 0.6);
          vec3 doorGlass = mix(vec3(0.025, 0.040, 0.068), skyReflD, clamp(fresD * 0.88, 0.20, 0.94));
          albedoLin = mix(doorGlass, vec3(0.05, 0.055, 0.062), dMull);
          rough = mix(0.06, 0.36, dMull);
          metal = mix(0.12, 0.75, dMull);
          if (dMull < 0.35 && uDuskFactor > 0.12) {
            emissiveHdr = vec3(2.9, 1.95, 0.88) * clamp(uDuskFactor * 0.95, 0.0, 1.0);
          }
        } else if (isConstYurt) {
          // Raw poured concrete slab ledges, open top columns & unglazed dark interior void — ZERO glass
          float cGrain = 0.92 + 0.14 * rteHash21(floor(vec2(horizM, vWorldPos.y) * 2.2));
          albedoLin *= cGrain;
          rough = (vColor.r < 0.28) ? 0.96 : 0.92;
          metal = 0.0;
        } else if (isMtaHangar && ((vColor.b > vColor.r + 0.08) || (vColor.r > vColor.b + 0.20))) {
          // Millî Teknoloji Atölyesi royal/navy-blue & Turkish crimson coated fascia trim boxes
          if (vColor.b > vColor.r + 0.08) {
            albedoLin = mix(albedoLin, pow(vec3(0.125, 0.255, 0.485), vec3(2.2)), 0.65);
          }
          rough = 0.34;
          metal = 0.34;
        } else {
          // Pure 3D architectural stone/basalt/ivory/slate trim (piers, ledges, fascia, coping) — ZERO windows
          float trimGrain = 0.95 + 0.08 * rteHash21(floor(vec2(horizM, vWorldPos.y) * 2.5));
          albedoLin *= trimGrain;
          rough = (isHangarWork || isMtaHangar) ? 0.48 : 0.74;
          metal = (isHangarWork || isMtaHangar) ? 0.26 : 0.0;
        }
      } else if (wallRelY < -0.02) {
        if (isConstYurt) {
          // Raw poured concrete foundation plinth
          float cPlinth = 0.92 + 0.14 * rteHash21(floor(vec2(horizM, wallRelY) * 2.0));
          albedoLin = pow(vec3(0.50, 0.50, 0.48), vec3(2.2)) * cPlinth;
          rough = 0.92;
          metal = 0.0;
        } else {
          // Dark anthracite basalt plinth skirt: solid dressed stone, ZERO windows
          float ashlarH = smoothstep(0.44, 0.49, abs(fract(horizM / 1.2) - 0.5));
          float ashlarV = smoothstep(0.43, 0.49, abs(fract(wallRelY / 0.65) - 0.5));
          albedoLin *= vec3(0.68, 0.70, 0.73) * (1.0 - 0.16 * max(ashlarH, ashlarV));
          rough = 0.86;
          metal = 0.0;
        }
      } else {
        float floorH = isDormitory ? 3.2 : (isHealthChecker ? 3.4 : 3.8);
        float bayW = (isFacModern || isFacTech) ? 3.4
                   : (isYemekhane || isHealthChecker) ? 2.8
                   : isDormitory ? 2.4
                   : isConstYurt ? 4.2
                   : (isHangarWork || isMtaHangar) ? 4.0
                   : 3.6;
        float relPosY = max(wallRelY, 0.0);
        float uFloor = fract(relPosY / floorH);
        float uBay = fract(horizM / bayW);
        vec2 roomId = floor(vec2(horizM / bayW, relPosY / floorH));
        float rnd = rteHash21(roomId + vec2(uRtePreset * 13.7, 5.1));
        float aaFade = 1.0 - smoothstep(120.0, 340.0, camDistB);
        if (!isHangarWork && !isMtaHangar && !isHealthChecker && !isConstYurt) {
          float stoneCourse = max(
            smoothstep(0.46, 0.49, abs(fract(horizM / 1.6) - 0.5)),
            smoothstep(0.46, 0.49, abs(fract(wallRelY / 0.85) - 0.5))
          );
          albedoLin *= mix(1.0, 0.90, stoneCourse * (1.0 - smoothstep(100.0, 260.0, camDistB)));
        }
        if (isFacModern || isFacTech) {
          albedoLin *= mix(0.86, 1.0, smoothstep(0.0, 1.2, wallRelY));
        }
        rough = isSurrounding ? 0.88 : 0.78;
        float winMask = 0.0;
        float mullion = 0.0;
        float mtaShowcaseGlow = 0.0;
        if (isFacModern) {
          // FACULTY_MODERN (vali_3.jpg & vali_2.jpg): cool grey limestone + dark curtain-glass corner towers + paired tall rectangular windows
          float moduleM = mod(horizM, 26.0);
          bool isGlassTower = (horizM < 7.2) || (moduleM > 17.8);
          if (isGlassTower) {
            float slabBeam = max(1.0 - smoothstep(0.04, 0.07, uFloor), smoothstep(0.93, 0.96, uFloor));
            float towerMull = smoothstep(0.45, 0.49, abs(fract(horizM / 1.55) - 0.5));
            winMask = 1.0 - slabBeam;
            mullion = max(slabBeam, winMask * towerMull * aaFade);
          } else if (wallRelY < 3.85) {
            // Ground floor deep recessed dark colonnade glazing framed by cool-grey/basalt piers
            albedoLin *= vec3(0.84, 0.84, 0.82);
            winMask = smoothstep(0.06, 0.11, uFloor) * (1.0 - smoothstep(0.84, 0.89, uFloor))
                    * smoothstep(0.14, 0.18, uBay) * (1.0 - smoothstep(0.82, 0.86, uBay));
            mullion = winMask * max(
              smoothstep(0.45, 0.49, abs(fract(uBay * 2.0) - 0.5)),
              smoothstep(0.45, 0.49, abs(uFloor - 0.65))
            ) * aaFade;
          } else {
            // Paired tall narrow 90-deg rectangular windows per 3.4 m bay
            float slotL = smoothstep(0.16, 0.20, uBay) * (1.0 - smoothstep(0.42, 0.46, uBay));
            float slotR = smoothstep(0.54, 0.58, uBay) * (1.0 - smoothstep(0.80, 0.84, uBay));
            float hWin = smoothstep(0.16, 0.20, uFloor) * (1.0 - smoothstep(0.80, 0.84, uFloor));
            winMask = max(slotL, slotR) * hWin;
            mullion = winMask * smoothstep(0.45, 0.49, abs(uFloor - 0.50)) * aaFade;
            float bandLine = max(1.0 - smoothstep(0.05, 0.08, uFloor), smoothstep(0.92, 0.95, uFloor));
            albedoLin = mix(albedoLin, albedoLin * 1.10, bandLine * 0.65);
          }
        } else if (isFacTech) {
          // FACULTY_TECH (Teknoloji Fakültesi T1-T4, real_4.jpg & real_9.jpg): warm beige/sand travertine (#D0BE9E) + bronze-slate piers + glass towers
          vec3 sandTrav = pow(vec3(0.816, 0.745, 0.620), vec3(2.2));
          albedoLin = mix(albedoLin, sandTrav, 0.42);
          vec3 bronzePier = pow(vec3(0.24, 0.21, 0.18), vec3(2.2));
          float moduleT = mod(horizM, 26.0);
          bool isTechGlassTower = (horizM < 6.8) || (moduleT > 18.2);
          if (isTechGlassTower) {
            float slabBeamT = max(1.0 - smoothstep(0.04, 0.07, uFloor), smoothstep(0.93, 0.96, uFloor));
            float towerMullT = smoothstep(0.45, 0.49, abs(fract(horizM / 1.55) - 0.5));
            winMask = 1.0 - slabBeamT;
            mullion = max(slabBeamT, winMask * towerMullT * aaFade);
          } else if (wallRelY < 3.85) {
            // Ground floor warm bronze-slate framed entrance/colonnade glazing
            float pierEdge = 1.0 - smoothstep(0.11, 0.15, min(uBay, 1.0 - uBay));
            albedoLin = mix(albedoLin * vec3(0.88, 0.85, 0.80), bronzePier, pierEdge * 0.85);
            winMask = smoothstep(0.06, 0.11, uFloor) * (1.0 - smoothstep(0.84, 0.89, uFloor))
                    * smoothstep(0.15, 0.19, uBay) * (1.0 - smoothstep(0.81, 0.85, uBay));
            mullion = winMask * max(
              smoothstep(0.45, 0.49, abs(fract(uBay * 2.0) - 0.5)),
              smoothstep(0.45, 0.49, abs(uFloor - 0.64))
            ) * aaFade;
          } else {
            // Paired tall rectangular windows framed by warm bronze-slate vertical ribs + warm sand slab bands
            float pierEdgeT = 1.0 - smoothstep(0.05, 0.09, min(uBay, 1.0 - uBay));
            albedoLin = mix(albedoLin, bronzePier, pierEdgeT * 0.55);
            float slotL = smoothstep(0.15, 0.19, uBay) * (1.0 - smoothstep(0.43, 0.47, uBay));
            float slotR = smoothstep(0.53, 0.57, uBay) * (1.0 - smoothstep(0.81, 0.85, uBay));
            float hWin = smoothstep(0.15, 0.19, uFloor) * (1.0 - smoothstep(0.82, 0.86, uFloor));
            winMask = max(slotL, slotR) * hWin;
            mullion = winMask * smoothstep(0.45, 0.49, abs(uFloor - 0.48)) * aaFade;
            float bandLineT = max(1.0 - smoothstep(0.05, 0.09, uFloor), smoothstep(0.91, 0.95, uFloor));
            albedoLin = mix(albedoLin, sandTrav * 1.12, bandLineT * 0.72);
          }
        } else if (isYemekhane) {
          // ADMIN_GLASS (Merkezi Yemekhane & Kütüphane r18072762 ONLY, yem_1.jpg & real_9.jpg):
          // Bright ivory precast upper cornice/slab frame + warm honey-travertine piers + terracotta-copper reveals + top window mesh louvers + floor-2 colonnade
          vec3 ivoryFrame = pow(vec3(0.93, 0.91, 0.87), vec3(2.2));
          vec3 honeyTrav = pow(vec3(0.84, 0.72, 0.56), vec3(2.2));
          albedoLin = mix(albedoLin, honeyTrav, 0.30);
          float slabBandY = max(1.0 - smoothstep(0.05, 0.09, uFloor), smoothstep(0.90, 0.94, uFloor));
          if (wallRelY >= 3.8 && wallRelY < 7.6) {
            // Deep recessed dark-glass colonnade gallery on floor 2
            winMask = smoothstep(0.04, 0.09, uFloor) * (1.0 - smoothstep(0.88, 0.93, uFloor));
            mullion = winMask * max(
              smoothstep(0.44, 0.49, abs(fract(horizM / 1.45) - 0.5)),
              smoothstep(0.45, 0.49, abs(uFloor - 0.55))
            ) * aaFade;
            albedoLin = mix(albedoLin, ivoryFrame, slabBandY * 0.85);
          } else {
            float yBay = fract(horizM / 2.8);
            float inOpening = smoothstep(0.25, 0.29, yBay) * (1.0 - smoothstep(0.71, 0.75, yBay))
                            * smoothstep(0.10, 0.14, uFloor) * (1.0 - smoothstep(0.86, 0.90, uFloor));
            float inLouver = inOpening * smoothstep(0.67, 0.71, uFloor);
            float inGlass = inOpening * (1.0 - smoothstep(0.67, 0.71, uFloor));
            float inReveal = smoothstep(0.17, 0.21, yBay) * (1.0 - smoothstep(0.79, 0.83, yBay))
                           * smoothstep(0.08, 0.12, uFloor) * (1.0 - smoothstep(0.88, 0.92, uFloor)) * (1.0 - inOpening);
            vec3 copperReveal = pow(vec3(0.56, 0.24, 0.14), vec3(2.2));
            albedoLin = mix(albedoLin, copperReveal, inReveal);
            if (inLouver > 0.15) {
              // Dark perforated bronze-charcoal mesh louvers at top of each tall window
              float louverSlat = 0.5 + 0.5 * sin(wallRelY * 28.0);
              float louverGrid = 0.5 + 0.5 * cos(horizM * 24.0);
              vec3 louverCol = mix(vec3(0.045, 0.042, 0.040), vec3(0.13, 0.11, 0.095), louverSlat * louverGrid * aaFade);
              albedoLin = mix(albedoLin, louverCol, inLouver);
              rough = mix(rough, 0.42, inLouver);
              metal = mix(metal, 0.55, inLouver);
            }
            albedoLin = mix(albedoLin, ivoryFrame, slabBandY * (1.0 - inOpening) * 0.88);
            winMask = inGlass;
            mullion = winMask * smoothstep(0.45, 0.49, abs(uFloor - 0.44)) * aaFade;
          }
        } else if (isHangarWork) {
          // HANGAR_WORKSHOP (Teknoloji & Ar-Ge Hangarları, vali_3.jpg bottom & real_9.jpg far right):
          // Iconic warm ochre/mustard-orange (#C78A3E) + crisp off-white (#E8E6E0) geometric stepped sandwich-panel bands,
          // dark slate columns, high clerestory + lower workshop strip windows, periodic dark-grey corrugated roll-up bay doors (~14 m)
          vec3 offWhitePanel = pow(vec3(0.910, 0.902, 0.878), vec3(2.2));
          vec3 ochrePanel = pow(vec3(0.780, 0.541, 0.243), vec3(2.2));
          vec3 darkSlateCol = pow(vec3(0.22, 0.24, 0.28), vec3(2.2));
          float panelRib = smoothstep(0.44, 0.50, abs(fract(wallRelY / 0.85) - 0.5)) * aaFade;
          float bay14 = mod(horizM, 14.0);
          float stepProfile = (bay14 < 5.2) ? 5.6 : ((bay14 < 9.4) ? 4.3 : 3.2);
          float ochreMid = smoothstep(stepProfile - 0.18, stepProfile + 0.18, wallRelY) * (1.0 - smoothstep(6.35, 6.60, wallRelY));
          float ochreTop = smoothstep(7.55, 7.75, wallRelY) * (1.0 - smoothstep(8.75, 8.95, wallRelY));
          float ochreBand = max(ochreMid, ochreTop);
          albedoLin = mix(offWhitePanel, ochrePanel, ochreBand) * (1.0 - 0.08 * panelRib);
          rough = 0.52;
          metal = 0.22;
          // Dark slate structural columns every 7.0 m
          float colMask = smoothstep(0.44, 0.47, abs(fract(horizM / 7.0) - 0.5));
          albedoLin = mix(albedoLin, darkSlateCol, colMask);
          rough = mix(rough, 0.42, colMask);
          metal = mix(metal, 0.45, colMask);
          // Periodic dark-grey corrugated industrial roll-up bay doors on ground level (mod ~14 m)
          float inBayDoor = smoothstep(2.0, 2.25, bay14) * (1.0 - smoothstep(6.55, 6.80, bay14))
                          * (1.0 - smoothstep(4.25, 4.45, wallRelY));
          float doorFrame = smoothstep(1.82, 2.02, bay14) * (1.0 - smoothstep(6.78, 6.98, bay14))
                          * (1.0 - smoothstep(4.42, 4.62, wallRelY)) * (1.0 - inBayDoor);
          if (inBayDoor > 0.25) {
            float corr = 0.84 + 0.16 * sin(wallRelY * 22.0);
            vec3 doorCol = pow(vec3(0.24, 0.26, 0.29), vec3(2.2)) * mix(1.0, corr, aaFade);
            albedoLin = mix(albedoLin, doorCol, inBayDoor);
            rough = mix(rough, 0.44, inBayDoor);
            metal = mix(metal, 0.58, inBayDoor);
          } else {
            albedoLin = mix(albedoLin, darkSlateCol * 0.72, doorFrame);
            // Narrow high clerestory ribbon windows + lower workshop strip windows
            float highRib = smoothstep(6.55, 6.72, wallRelY) * (1.0 - smoothstep(7.42, 7.58, wallRelY));
            float lowRib = smoothstep(1.55, 1.72, wallRelY) * (1.0 - smoothstep(2.68, 2.85, wallRelY)) * (1.0 - smoothstep(1.5, 2.0, bay14) * (1.0 - smoothstep(6.8, 7.3, bay14)));
            winMask = max(highRib, lowRib) * (1.0 - colMask);
            mullion = winMask * smoothstep(0.45, 0.49, abs(fract(horizM / 1.75) - 0.5)) * aaFade;
          }
        } else if (isMtaHangar) {
          // MTA_HANGAR (Millî Teknoloji Atölyesi — TH4 Hangarı w1315495923, official TÜBİTAK cover photo):
          // Warm terracotta running-bond brick (#944B38), standing-seam zinc-grey parapet fascia (#7E878B),
          // 3-pane dark-anthracite upper clerestory windows w/ light-stone sill, matte dark-anthracite ribbed
          // roll-up shutter bay doors alternating with a recessed dark-glass entrance showcase bay.
          vec3 brickBase = pow(vec3(0.580, 0.294, 0.220), vec3(2.2));
          vec3 mortarCol = pow(vec3(0.320, 0.220, 0.185), vec3(2.2));
          vec3 zincFascia = pow(vec3(0.494, 0.529, 0.545), vec3(2.2));
          vec3 shutterDark = pow(vec3(0.102, 0.114, 0.133), vec3(2.2));
          vec3 sillStone = pow(vec3(0.76, 0.75, 0.72), vec3(2.2));

          // Running-bond terracotta brickwork (0.075 m course x 0.24 m brick, AA-faded cleanly at distance)
          float brickRow = floor(wallRelY / 0.075);
          float brickU = horizM / 0.24 + 0.5 * mod(brickRow, 2.0);
          float brickV = wallRelY / 0.075;
          float bRnd = rteHash21(vec2(floor(brickU), brickRow));
          float mortarMask = max(
            smoothstep(0.42, 0.49, abs(fract(brickU) - 0.5)),
            smoothstep(0.38, 0.48, abs(fract(brickV) - 0.5))
          );
          float brickFade = 1.0 - smoothstep(45.0, 140.0, camDistB);
          vec3 brickTone = brickBase * mix(0.84, 1.15, bRnd);
          vec3 macroVar = mix(brickBase, brickTone, brickFade);
          albedoLin = mix(macroVar, mortarCol, mortarMask * brickFade * 0.65);
          rough = 0.78;
          metal = 0.0;

          // Subtle lower dark-concrete plinth
          float plinthM = 1.0 - smoothstep(0.32, 0.42, wallRelY);
          albedoLin = mix(albedoLin, pow(vec3(0.24, 0.25, 0.27), vec3(2.2)), plinthM);

          // Upper standing-seam zinc-grey metal parapet fascia (wallRelY >= 7.75 m)
          float zincBand = smoothstep(7.68, 7.82, wallRelY);
          float zincSeam = smoothstep(0.44, 0.495, abs(fract(horizM / 0.62) - 0.5)) * aaFade;
          vec3 zincCol = zincFascia * (1.0 - 0.16 * zincSeam);
          albedoLin = mix(albedoLin, zincCol, zincBand);
          rough = mix(rough, 0.36, zincBand);
          metal = mix(metal, 0.50, zincBand);

          // Periodic 15 m industrial bay layout: 3-pane upper clerestory + ribbed roll-up shutter / entrance glass
          float bay15 = mod(horizM + 3.0, 15.0);
          float inClere = smoothstep(1.2, 1.4, bay15) * (1.0 - smoothstep(6.8, 7.0, bay15))
                        * smoothstep(5.35, 5.48, wallRelY) * (1.0 - smoothstep(6.95, 7.08, wallRelY));
          float inClere2 = smoothstep(8.2, 8.4, bay15) * (1.0 - smoothstep(13.8, 14.0, bay15))
                         * smoothstep(5.35, 5.48, wallRelY) * (1.0 - smoothstep(6.95, 7.08, wallRelY));
          float clerestoryM = max(inClere, inClere2);
          float clereSill = (smoothstep(1.1, 1.3, bay15) * (1.0 - smoothstep(6.9, 7.1, bay15))
                          + smoothstep(8.1, 8.3, bay15) * (1.0 - smoothstep(13.9, 14.1, bay15)))
                          * smoothstep(5.20, 5.26, wallRelY) * (1.0 - smoothstep(5.34, 5.40, wallRelY));
          albedoLin = mix(albedoLin, sillStone, clamp(clereSill, 0.0, 1.0));

          float isShutterSlot = step(0.5, mod(floor((horizM + 3.0) / 15.0), 2.0));
          float inDoorBox = smoothstep(8.35, 8.55, bay15) * (1.0 - smoothstep(13.65, 13.85, bay15))
                          * smoothstep(0.08, 0.16, wallRelY) * (1.0 - smoothstep(4.28, 4.42, wallRelY));
          float inShutter = inDoorBox * isShutterSlot;
          float pedGlassBay = inDoorBox * (1.0 - isShutterSlot);
          if (inShutter > 0.25) {
            float rib = 0.78 + 0.22 * sin(wallRelY * 26.0);
            albedoLin = mix(albedoLin, shutterDark * mix(1.0, rib, aaFade), inShutter);
            rough = mix(rough, 0.42, inShutter);
            metal = mix(metal, 0.62, inShutter);
          }

          float clereMull = clerestoryM * max(
            smoothstep(0.42, 0.49, abs(fract((bay15 - 1.2) / 1.866) - 0.5)) * inClere,
            smoothstep(0.42, 0.49, abs(fract((bay15 - 8.2) / 1.866) - 0.5)) * inClere2
          );
          float pedMull = pedGlassBay * max(
            smoothstep(0.44, 0.49, abs(fract((bay15 - 8.35) / 1.766) - 0.5)),
            smoothstep(0.45, 0.495, abs(wallRelY - 2.35))
          );
          winMask = max(clerestoryM, pedGlassBay);
          mullion = max(clereMull, pedMull) * aaFade;
          mtaShowcaseGlow = winMask * (1.0 - mullion);
        } else if (isHealthChecker) {
          // HEALTH_CHECKER (Sağlık Kampüsü — Tıp, Diş, Eczacılık, Asaf Ataseven Hast., Gastro; real_8.jpg):
          // Crisp white composite grid panels (#EEF0F2) + teal/blue-green reflective pixel checkerboard glass
          vec2 panelGrid = floor(vec2(horizM / 2.8, relPosY / 3.4));
          float pRnd = rteHash21(panelGrid + vec2(3.7, 9.1));
          float pSeam = max(
            smoothstep(0.47, 0.495, abs(fract(horizM / 2.8) - 0.5)),
            smoothstep(0.47, 0.495, abs(fract(relPosY / 3.4) - 0.5))
          );
          bool isGlassPanel = (pRnd > 0.38);
          if (isGlassPanel) {
            winMask = 1.0 - pSeam;
            mullion = pSeam * aaFade;
          } else {
            vec3 healthWhite = pow(vec3(0.933, 0.941, 0.949), vec3(2.2));
            albedoLin = mix(healthWhite, vec3(0.42, 0.46, 0.50), pSeam * aaFade);
            rough = 0.44;
            metal = 0.14;
          }
        } else if (isDormitory) {
          // DORMITORY (NW campus residential dorms): warm cream plaster + muted terracotta-beige floor spandrel bands
          // + dense regular residential punched windows (higher sill, bayW=2.4 m, balcony/mullion rhythm)
          vec3 dormCream = pow(vec3(0.91, 0.88, 0.82), vec3(2.2));
          vec3 dormTerra = pow(vec3(0.71, 0.51, 0.40), vec3(2.2));
          albedoLin = mix(albedoLin, dormCream, 0.45);
          float spandrel = max(1.0 - smoothstep(0.18, 0.23, uFloor), smoothstep(0.86, 0.91, uFloor));
          albedoLin = mix(albedoLin, dormTerra, spandrel * 0.78);
          float isBalcBay = step(0.5, mod(roomId.x, 2.0));
          float sillLow = mix(0.32, 0.24, isBalcBay);
          winMask = smoothstep(sillLow, sillLow + 0.05, uFloor) * (1.0 - smoothstep(0.78, 0.83, uFloor))
                  * smoothstep(0.20, 0.25, uBay) * (1.0 - smoothstep(0.75, 0.80, uBay));
          float casement = smoothstep(0.45, 0.49, abs(uBay - 0.5));
          float balcRail = isBalcBay * smoothstep(0.23, 0.26, uFloor) * (1.0 - smoothstep(0.44, 0.47, uFloor))
                         * smoothstep(0.16, 0.20, uBay) * (1.0 - smoothstep(0.80, 0.84, uBay))
                         * smoothstep(0.32, 0.46, abs(fract(uBay * 8.0) - 0.5));
          mullion = max(winMask * casement, balcRail * 0.85) * aaFade;
          rough = 0.82;
        } else if (isConstYurt) {
          // CONSTRUCTION_YURT (Yurt İnşaatı): unfinished raw poured grey concrete floor slabs & columns (#92928E, rough 0.92, ZERO glass!),
          // dark shadowed unglazed interior openings, vivid construction safety-blue / safety-orange protective netting bands on middle floors
          vec3 rawConcrete = pow(vec3(0.573, 0.573, 0.557), vec3(2.2));
          float formTone = 0.91 + 0.16 * rteHash21(floor(vec2(horizM * 0.8, relPosY * 0.9)));
          vec3 concWall = rawConcrete * formTone;
          float slabBandC = max(1.0 - smoothstep(0.11, 0.15, uFloor), smoothstep(0.87, 0.91, uFloor));
          float colBandC = max(1.0 - smoothstep(0.10, 0.14, uBay), smoothstep(0.86, 0.90, uBay));
          float structMask = max(slabBandC, colBandC);
          // Matte shadowed unglazed concrete interior bay (recessed rough concrete wall + interior column/ceiling gradient, NEVER glossy black!)
          float intGrain = 0.90 + 0.20 * rteHash21(floor(vec2(horizM * 1.4, relPosY * 1.4)));
          float intCol = 1.0 - smoothstep(0.06, 0.10, abs(uBay - 0.5));
          vec3 intShadowLow = pow(vec3(0.18, 0.195, 0.21), vec3(2.2));
          vec3 intShadowMid = pow(vec3(0.24, 0.255, 0.27), vec3(2.2));
          vec3 intCeilShadow = pow(vec3(0.15, 0.16, 0.175), vec3(2.2));
          vec3 voidCol = mix(intShadowMid, intShadowLow, smoothstep(0.15, 0.65, uFloor));
          voidCol = mix(voidCol, intCeilShadow, smoothstep(0.68, 0.88, uFloor));
          voidCol = mix(voidCol, concWall * 0.58, intCol * 0.55) * intGrain;
          albedoLin = mix(voidCol, concWall, structMask);
          // Vivid construction safety-blue / safety-orange protective netting bands wrapping middle floors (floors 1..3)
          float floorIdx = floor(relPosY / floorH);
          if (floorIdx >= 1.0 && floorIdx <= 3.0) {
            float netBand = smoothstep(0.14, 0.18, uFloor) * (1.0 - smoothstep(0.84, 0.88, uFloor));
            bool useOrangeNet = (mod(floorIdx + floor(horizM / 18.0), 3.0) > 1.5);
            vec3 safetyBlue = pow(vec3(0.106, 0.431, 0.761), vec3(2.2));
            vec3 safetyOrange = pow(vec3(0.910, 0.416, 0.090), vec3(2.2));
            vec3 netCol = useOrangeNet ? safetyOrange : safetyBlue;
            float meshWeave = 0.82 + 0.18 * sin(horizM * 18.0) * cos(relPosY * 18.0);
            float scaffoldBar = smoothstep(0.45, 0.50, abs(fract(uFloor * 2.0) - 0.5)) * aaFade;
            vec3 netShaded = mix(netCol * mix(1.0, meshWeave, aaFade), vec3(0.28, 0.30, 0.32), scaffoldBar * 0.55);
            albedoLin = mix(albedoLin, netShaded, netBand * (1.0 - slabBandC * 0.85) * 0.84);
          }
          rough = 0.92;
          metal = 0.0;
          winMask = 0.0;
          mullion = 0.0;
        } else if (isSurrounding) {
          winMask = smoothstep(0.28, 0.35, uFloor) * (1.0 - smoothstep(0.70, 0.77, uFloor))
                  * smoothstep(0.19, 0.26, uBay) * (1.0 - smoothstep(0.74, 0.81, uBay));
        } else if (isMosque) {
          // MOSQUE / MESCIT: taller arched limestone windows with clean upper gallery rhythm
          float dxW = (uBay - 0.5) * 2.2;
          float dyW = max(uFloor - 0.52, 0.0) * 3.1;
          float archM = 1.0 - smoothstep(0.64, 0.74, length(vec2(dxW, dyW)));
          winMask = smoothstep(0.25, 0.31, uFloor) * (1.0 - smoothstep(0.76, 0.82, uFloor))
                  * smoothstep(0.27, 0.33, uBay) * (1.0 - smoothstep(0.67, 0.73, uBay)) * archM;
        } else if (isSports) {
          winMask = smoothstep(0.52, 0.58, uFloor) * (1.0 - smoothstep(0.82, 0.88, uFloor))
                  * smoothstep(0.10, 0.16, uBay) * (1.0 - smoothstep(0.84, 0.90, uBay));
        }
        if (mullion > 0.35) {
          vec3 mullCol = isFacTech ? vec3(0.085, 0.072, 0.060) : vec3(0.055, 0.058, 0.064);
          albedoLin = mix(albedoLin, mullCol, mullion);
          rough = mix(rough, 0.34, mullion);
          metal = mix(metal, 0.74, mullion);
        } else if (winMask > 0.05) {
          // True view-dependent interior parallax room box behind low-E glass
          vec3 tRaw = (abs(geomN.y) < 0.99) ? cross(vec3(0.0, 1.0, 0.0), geomN) : vec3(1.0, 0.0, 0.0);
          vec3 wallT = normalize(tRaw);
          vec3 wallB = vec3(0.0, 1.0, 0.0);
          float vDotN = max(dot(V, geomN), 0.20);
          float roomDepth = 1.5;
          float rayT = clamp(dot(-V, wallT) / vDotN * roomDepth * 0.16, -0.35, 0.35);
          float rayB = clamp(dot(-V, wallB) / vDotN * roomDepth * 0.16, -0.35, 0.35);
          float pxU = clamp(uBay + rayT, 0.0, 1.0);
          float pxV = clamp(uFloor + rayB, 0.0, 1.0);
          float isCeiling = smoothstep(0.76, 0.84, pxV);
          float isFloor = 1.0 - smoothstep(0.14, 0.22, pxV);
          float blind = smoothstep(0.38, 0.58, fract(pxU * 6.0 + rnd * 1.3)) * step(0.35, rnd);
          vec3 backTint = isHealthChecker ? vec3(0.06, 0.18, 0.20)
                        : isMtaHangar ? vec3(0.06, 0.09, 0.14)
                        : vec3(0.04, 0.055, 0.085);
          vec3 backWall = mix(backTint, mix(backTint * 2.2, vec3(0.14, 0.16, 0.20), 0.5), rnd * 0.65 + blind * 0.25);
          vec3 ceilCol = vec3(0.11, 0.12, 0.14);
          vec3 flrCol = vec3(0.03, 0.035, 0.045);
          vec3 interior = mix(backWall, ceilCol, isCeiling * 0.75);
          interior = mix(interior, flrCol, isFloor * 0.65);
          float ceilStrip = isCeiling * smoothstep(0.32, 0.42, abs(pxU - 0.5) * -1.0 + 0.5);
          float ndv = max(dot(N, V), 0.0);
          float fresnel = 0.04 + 0.96 * pow(clamp(1.0 - ndv, 0.0, 1.0), 5.0);
          vec3 skyRefl = isHealthChecker
            ? mix(vec3(0.12, 0.34, 0.38), vec3(0.38, 0.64, 0.68), clamp(V.y * 0.5 + 0.5, 0.0, 1.0))
            : mix(vec3(0.22, 0.34, 0.50), vec3(0.62, 0.74, 0.88), clamp(V.y * 0.5 + 0.5, 0.0, 1.0));
          skyRefl = mix(skyRefl, vec3(0.76, 0.44, 0.28), uDuskFactor * 0.62);
          vec3 glassCol = mix(interior, skyRefl, clamp(fresnel * 0.88, 0.16, 0.94));
          albedoLin = mix(albedoLin, glassCol, winMask);
          rough = mix(rough, mix(0.05, 0.12, rnd), winMask);
          metal = mix(metal, 0.10, winMask);
          float duskWin = (1.0 - smoothstep(-0.03, 0.16, uSunDir.y)) * 0.95 + smoothstep(0.65, 0.95, uDuskFactor) * 0.55;
          duskWin = clamp(duskWin, 0.0, 1.15);
          float litProb = (isFacModern || isFacTech || isYemekhane || isHealthChecker) ? 0.44
                        : isDormitory ? 0.48
                        : isMosque ? 0.50
                        : (isHangarWork || isMtaHangar) ? 0.42
                        : 0.22;
          if (isMtaHangar && mtaShowcaseGlow > 0.2 && uDuskFactor > 0.12) {
            // Millî Teknoloji Atölyesi warm interior tech-lab showcase glow at dusk/night
            float mtaGlowStr = clamp((uDuskFactor - 0.10) * 1.45 + 0.35, 0.0, 1.25);
            emissiveHdr = vec3(2.45, 1.78, 0.92) * mtaGlowStr * mtaShowcaseGlow;
          } else if (duskWin > 0.03 && rnd > (1.0 - litProb)) {
            vec3 warm = vec3(3.1, 1.85, 0.72);
            vec3 cool = vec3(1.70, 2.15, 2.75);
            float warmBias = isDormitory ? 0.16 : 0.32;
            float roomLight = 0.55 + 0.35 * (1.0 - blind) + 0.35 * ceilStrip;
            emissiveHdr = mix(cool, warm, step(warmBias, fract(rnd * 19.7))) * duskWin * roomLight * winMask;
          }
        }
      }
    }
  } else if (uRtePreset > 9.5 && uRtePreset < 10.5) {
    // Clean dark campus asphalt with light-grey concrete curbs & restrained dashed centerline
    float fineG = 0.92 + 0.16 * rteHash21(floor(vWorldPos.xz * 16.0));
    float macroG = 0.94 + 0.12 * sin(vWorldPos.x * 0.17) * cos(vWorldPos.z * 0.13);
    albedoLin *= fineG * macroG;
    float roadFade = 1.0 - smoothstep(70.0, 220.0, length(uCamPos - vWorldPos));
    float curb = smoothstep(0.42, 0.45, abs(vUv.x - 0.5));
    float dash = (1.0 - smoothstep(0.011, 0.019, abs(vUv.x - 0.5))) * step(0.72, fract(vUv.y / 12.0));
    albedoLin = mix(albedoLin, vec3(0.52, 0.54, 0.56), curb * 0.90);
    albedoLin = mix(albedoLin, vec3(0.74, 0.75, 0.72), dash * roadFade * 0.48);
    rough = mix(0.88, 0.80, curb);
  } else if (uRtePreset > 10.5 && uRtePreset < 11.5) {
    float camD11 = length(uCamPos - vWorldPos);
    if (vColor.r < 0.58) {
      // Smooth PARKING_PLAZA concrete/asphalt surface with subtle parking stall stripes
      float pkFade = 1.0 - smoothstep(60.0, 200.0, camD11);
      float pkFine = 0.94 + 0.12 * rteHash21(floor(vWorldPos.xz * 22.0));
      float pkMacro = 0.96 + 0.08 * sin(vWorldPos.x * 0.19) * cos(vWorldPos.z * 0.23);
      float stallX = 1.0 - smoothstep(0.025, 0.05, abs(fract(vWorldPos.x / 2.6) - 0.5) * 2.6);
      float laneBand = smoothstep(0.18, 0.24, abs(fract(vWorldPos.z / 12.0) - 0.5));
      float stallLine = stallX * laneBand * pkFade;
      albedoLin = albedoLin * mix(1.0, pkFine * pkMacro, pkFade * 0.72);
      albedoLin = mix(albedoLin, vec3(0.68, 0.69, 0.66), stallLine * 0.30);
      rough = 0.86;
    } else {
      // Crisp light-grey granite cobblestone running-bond pavers (WALKWAY)
      float pavFade = 1.0 - smoothstep(70.0, 220.0, camD11);
      vec2 pCoord = vWorldPos.xz / vec2(0.28, 0.16);
      float rowIdx = floor(pCoord.y);
      float shift = mod(rowIdx, 2.0) * 0.5;
      vec2 cell = vec2(pCoord.x + shift, pCoord.y);
      vec2 id = floor(cell);
      vec2 f = fract(cell);
      float mortar = max(
        1.0 - smoothstep(0.06, 0.14, min(f.x, 1.0 - f.x)),
        1.0 - smoothstep(0.08, 0.18, min(f.y, 1.0 - f.y))
      );
      float blockTone = 0.86 + 0.24 * rteHash21(id);
      vec3 pavCol = albedoLin * mix(1.0, blockTone, pavFade) * (1.0 - 0.28 * mortar * pavFade);
      float curbEdge = smoothstep(0.42, 0.48, abs(vUv.x - 0.5));
      albedoLin = mix(pavCol, pavCol * 1.12, curbEdge * 0.55);
      rough = mix(0.76, 0.90, mortar * pavFade);
    }
  } else if (uRtePreset > 11.5 && uRtePreset < 12.5) {
    // Marmara green sports court with terracotta-red accents & crisp white boundary lines (real_11.jpg)
    float lineFade = 1.0 - smoothstep(100.0, 320.0, length(uCamPos - vWorldPos));
    vec2 cUv = vWorldPos.xz;
    float edgeLine = max(
      smoothstep(0.46, 0.495, abs(fract(cUv.x / 18.0) - 0.5)),
      smoothstep(0.47, 0.495, abs(fract(cUv.y / 30.0) - 0.5))
    );
    float keyZone = (1.0 - smoothstep(0.18, 0.22, abs(fract(cUv.x / 18.0) - 0.5)))
                  * smoothstep(0.32, 0.36, abs(fract(cUv.y / 30.0) - 0.5));
    vec3 courtRed = pow(vec3(0.62, 0.26, 0.22), vec3(2.2));
    albedoLin = mix(albedoLin, courtRed, keyZone * 0.65);
    albedoLin = mix(albedoLin, vec3(0.84, 0.86, 0.84), edgeLine * lineFade * 0.78);
    rough = 0.82;
  } else if (uRtePreset > 12.5 && uRtePreset < 13.5) {
    // Mosque dome/minaret details
    rough = (vColor.b > vColor.r) ? 0.36 : 0.72;
    metal = (vColor.r > 0.85 && vColor.b < 0.35) ? 0.88 : ((vColor.b > vColor.r) ? 0.42 : 0.0);
  } else if (uRtePreset > 19.5 && uRtePreset < 20.5) {
    // Instanced Istanbul trees: 0=deep pine, 1=Mediterranean olive-pine, 2=campus deciduous + dappled clump shading + 04 SSS
    vec3 treeTint = (vVariant < 0.5) ? vec3(0.82, 0.92, 0.76) : (vVariant < 1.5 ? vec3(0.98, 1.04, 0.84) : vec3(1.12, 1.16, 0.86));
    if (vColor.g > vColor.r * 1.12) {
      float leafClump = (camDist <= 260.0)
        ? (0.78 + 0.34 * (0.5 + 0.5 * sin(vWorldPos.x * 2.1 + vWorldPos.y * 1.7) * cos(vWorldPos.z * 2.3 - vWorldPos.y * 1.4)))
        : 0.95;
      float hLight = mix(0.84, 1.12, clamp(vUv.y, 0.0, 1.0));
      albedoLin *= treeTint * leafClump * hLight;
      isLeaf = 1.0;
    } else {
      albedoLin *= vec3(0.95);
      isLeaf = 0.0;
    }
    rough = 0.86;
  } else if (uRtePreset > 25.5 && uRtePreset < 26.5) {
    // Iconic Marmara crimson-purple ornamental plum trees (süs eriği, vali_2.jpg)
    if (vColor.r > vColor.g * 1.35 && vColor.r > 0.30) {
      float leafClump = (camDist <= 260.0)
        ? (0.76 + 0.38 * (0.5 + 0.5 * sin(vWorldPos.x * 2.3 + vWorldPos.y * 1.9) * cos(vWorldPos.z * 2.1 - vWorldPos.y * 1.6)))
        : 0.95;
      float hLight = mix(0.82, 1.16, clamp(vUv.y, 0.0, 1.0));
      albedoLin *= leafClump * hLight;
      isLeaf = 1.0;
    } else {
      albedoLin *= vec3(0.92);
      isLeaf = 0.0;
    }
    rough = 0.84;
  } else if (uRtePreset > 26.5 && uRtePreset < 27.5) {
    // Instanced construction tower cranes: yellow-amber painted steel lattice, concrete counterweight, tinted cab, red aviation warning tips
    if (vColor.r > 0.90 && vColor.g < 0.25 && vColor.b < 0.20) {
      float pulseC = 0.45 + 0.55 * pow(max(0.5 + 0.5 * sin(uTime * 3.6 + vWorldPos.x * 0.11 + vWorldPos.z * 0.13), 0.0), 3.0);
      float beaconBoost = mix(0.65, 1.30, max(uDuskFactor, uNightFactor));
      emissiveHdr = vec3(6.2, 0.22, 0.10) * pulseC * beaconBoost;
      rough = 0.18;
      metal = 0.10;
    } else if (vColor.r > 0.78 && vColor.g > 0.55 && vColor.b < 0.25) {
      rough = 0.36;
      metal = 0.58;
    } else if (vColor.b > vColor.r + 0.04 && vColor.r < 0.25) {
      rough = 0.08;
      metal = 0.16;
    } else {
      rough = (vColor.r > 0.42) ? 0.86 : 0.38;
      metal = (vColor.r > 0.42) ? 0.0 : 0.65;
    }
  } else if (uRtePreset > 20.5 && uRtePreset < 21.5) {
    // Instanced street lamp (pole vs glowing bulb)
    if (vColor.r > 0.92 && vColor.g > 0.82) {
      float lampOn = max(1.0 - smoothstep(0.02, 0.28, uSunDir.y), uDuskFactor);
      emissiveHdr = vec3(4.0, 2.55, 1.18) * (0.20 + 1.05 * lampOn);
    } else {
      rough = 0.42; metal = 0.72;
    }
  } else if (uRtePreset > 22.5 && uRtePreset < 23.5) {
    // Blinking rooftop red aviation warning beacons
    float pulse = 0.35 + 0.65 * pow(max(0.5 + 0.5 * sin(uTime * 3.8 + vWorldPos.x * 0.13 + vWorldPos.z * 0.17), 0.0), 3.0);
    emissiveHdr = vec3(6.8, 0.25, 0.12) * pulse;
  } else if (uRtePreset > 23.5 && uRtePreset < 24.5) {
    // Mosque şerefe warm ring glow
    float duskW = max(1.0 - smoothstep(0.0, 0.32, uSunDir.y), uDuskFactor);
    emissiveHdr = vec3(3.2, 2.05, 0.78) * (0.18 + 0.95 * duskW);
  } else if (uRtePreset > 24.5 && uRtePreset < 25.5) {
    // 3D rooftop PV solar panel racks: sapphire silicon with distance-faded busbar grid vs aluminum frame
    float solarFade = 1.0 - smoothstep(140.0, 420.0, length(uCamPos - vWorldPos));
    if (vColor.b > vColor.r * 1.35) {
      float gx = smoothstep(0.45, 0.50, abs(fract(vUv.x * 6.0) - 0.5));
      float gy = smoothstep(0.45, 0.50, abs(fract(vUv.y * 4.0) - 0.5));
      float busbar = max(gx, gy) * solarFade;
      vec3 pvGlass = mix(vec3(0.015, 0.045, 0.14), vec3(0.42, 0.46, 0.52), busbar * 0.65);
      float ndvP = max(dot(N, V), 0.0);
      float fresP = 0.05 + 0.95 * pow(clamp(1.0 - ndvP, 0.0, 1.0), 5.0);
      vec3 skyReflP = mix(vec3(0.24, 0.36, 0.52), vec3(0.64, 0.76, 0.90), clamp(V.y * 0.5 + 0.5, 0.0, 1.0));
      albedoLin = mix(pvGlass, skyReflP, clamp(fresP * 0.65, 0.08, 0.72));
      rough = 0.14;
      metal = 0.26;
    } else {
      rough = 0.34;
      metal = 0.78;
    }
  } else {
    // Cars, HVAC, flagpoles, gate canopies
    rough = 0.48;
    metal = 0.28;
  }

  float ndotl = max(dot(N, L), 0.0);
  float sunVis = rteSampleCsm(vWorldPos, geomN, ndotl);
  if (uDiagMode > 1.5 && uDiagMode < 2.5) {
    fragColor = vec4(clamp(pow(max(albedoLin, vec3(0.0)), vec3(1.0 / 2.2)), 0.0, 1.0), 1.0);
    return;
  } else if (uDiagMode > 2.5 && uDiagMode < 3.5) {
    fragColor = vec4(N * 0.5 + 0.5, 1.0);
    return;
  } else if (uDiagMode > 3.5) {
    fragColor = vec4(vec3(sunVis), 1.0);
    return;
  }
  if (uDiagMode > 0.5 && uDiagMode < 1.5) {
    albedoLin = pow(vec3(0.68, 0.67, 0.65), vec3(2.2));
    rough = 0.86;
    metal = 0.0;
    emissiveHdr = vec3(0.0);
    isLeaf = 0.0;
  }
  vec3 sunTint = mix(vec3(1.18, 1.08, 0.94), vec3(1.35, 0.66, 0.34), uDuskFactor) * (1.0 - 0.78 * uNightFactor);
  vec3 skyCol = mix(vec3(0.30, 0.40, 0.54), vec3(0.08, 0.11, 0.20), uNightFactor);
  vec3 gndCol = mix(vec3(0.22, 0.20, 0.16), vec3(0.04, 0.04, 0.05), uNightFactor);
  vec3 hemi = mix(gndCol, skyCol, N.y * 0.5 + 0.5) * 0.92;

  // Cook-Torrance GGX specular + Schlick Fresnel
  vec3 F0 = mix(vec3(0.04), albedoLin, metal);
  vec3 LV = L + V;
  vec3 H = length(LV) > 1e-4 ? normalize(LV) : N;
  float ndh = max(dot(N, H), 0.0);
  float ndv = max(dot(N, V), 1e-4);
  float a = max(rough * rough, 0.025);
  float a2 = a * a;
  float denom = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / max(RTE_PI * denom * denom, 1e-6);
  float k = (rough + 1.0) * (rough + 1.0) * 0.125;
  float G = (ndv / (ndv * (1.0 - k) + k)) * (ndotl / (ndotl * (1.0 - k) + k));
  vec3 F = F0 + (1.0 - F0) * pow(max(1.0 - max(dot(H, V), 0.0), 1e-6), 5.0);
  vec3 spec = min((D * G * F) / max(4.0 * ndv * ndotl, 1e-3), vec3(16.0));
  vec3 kD = (1.0 - F) * (1.0 - metal);

  vec3 litLin = kD * albedoLin * hemi + (kD * albedoLin / RTE_PI + spec) * sunTint * ndotl * sunVis + emissiveHdr;

  // 04 SSS leaf translucency
  if (isLeaf > 0.5) {
    float backLit = clamp(dot(-N, L) * 0.8 + 0.2, 0.0, 1.0);
    vec3 lBent = L - N * 0.25;
    vec3 lBentN = length(lBent) > 1e-4 ? normalize(lBent) : L;
    float scatter = clamp(dot(lBentN, -V), 0.0, 1.0);
    litLin += sunTint * (backLit * (0.35 + 0.65 * pow(max(scatter, 1e-6), 5.0))) * (albedoLin * vec3(1.15, 1.35, 0.62)) * mix(0.25, 1.0, sunVis) * 0.36;
  }

  float dist = camDist;
  float atmPersp = smoothstep(uFogMaxDist * 0.95, uFogMaxDist * 2.5, dist);
  vec3 fogLin = pow(max(uFogColor, vec3(1e-6)), vec3(2.2));
  vec3 mergedLin = mix(litLin, fogLin, atmPersp * 0.42);
  if (uVolFogEnabled > 0.5 && uVolFogInline > 0.5) {
    vec3 rayDir = dist > 1e-4 ? (vWorldPos - uCamPos) / dist : vec3(0.0, 0.0, -1.0);
    vec4 vf = evalVolumetricFog(uCamPos, rayDir, dist, uSunDir, uNightFactor, uDuskFactor * 0.6);
    mergedLin = mergedLin * vf.a + vf.rgb;
  }
  vec3 finalRgb = (uHdrOutput > 0.5) ? max(mergedLin, vec3(0.0)) : pow(max(rteAces(mergedLin), vec3(1e-6)), vec3(1.0 / 2.2));
  fragColor = vec4(finalRgb, 1.0);
}
`;

export const RTE_SIGN_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec2 aUv;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform vec4 uClipPlane;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec2 vUv;
out float vEmissive;
out float vClipDist;

void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(uModel) * aNorm);
  vUv = aUv;
  vEmissive = aColor.r;
  vClipDist = dot(wp, uClipPlane);
  gl_Position = uViewProj * wp;
}
`;

export const RTE_SIGN_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec2 vUv;
in float vEmissive;
in float vClipDist;

uniform sampler2D uSignTex;
uniform vec3 uSunDir;
uniform vec3 uCamPos;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uFogMaxDist;
uniform float uDuskFactor;
uniform float uNightFactor;
uniform float uHdrOutput;

out vec4 fragColor;

vec3 signAces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  if (vClipDist < 0.0) discard;
  vec4 tex = texture(uSignTex, vUv);
  if (tex.a < 0.12) discard;

  vec3 N = normalize(vWorldNormal);
  vec3 L = normalize(uSunDir);
  vec3 albedoLin = pow(max(tex.rgb, vec3(0.0)), vec3(2.2));
  float ndotl = max(dot(N, L), 0.0);

  // Keep corporate signage crisp & readable even when facing away from direct sun
  float skyUp = 0.5 + 0.5 * N.y;
  vec3 hemiDay = mix(vec3(0.54, 0.52, 0.48), vec3(0.76, 0.80, 0.86), skyUp);
  vec3 hemiNight = vec3(0.09, 0.11, 0.15);
  vec3 hemi = mix(hemiDay, hemiNight, clamp(max(uNightFactor, uDuskFactor * 0.65), 0.0, 1.0));
  vec3 sunTint = mix(vec3(1.15, 1.08, 0.96), vec3(1.25, 0.68, 0.36), uDuskFactor) * (1.0 - uNightFactor * 0.85);

  float glowMask = smoothstep(0.10, 0.85, max(uDuskFactor, uNightFactor));
  vec3 emissiveHdr = albedoLin * (1.18 + 0.88 * uNightFactor) * vEmissive * glowMask;
  vec3 litLin = albedoLin * (hemi + sunTint * ndotl * 0.58) + emissiveHdr;

  float dist = length(vWorldPos - uCamPos);
  float atmPersp = smoothstep(uFogMaxDist * 0.95, uFogMaxDist * 2.5, dist);
  vec3 fogLin = pow(max(uFogColor, vec3(1e-6)), vec3(2.2));
  vec3 mergedLin = mix(litLin, fogLin, atmPersp * 0.40);
  vec3 finalRgb = (uHdrOutput > 0.5) ? max(mergedLin, vec3(0.0)) : pow(max(signAces(mergedLin), vec3(1e-6)), vec3(1.0 / 2.2));
  fragColor = vec4(finalRgb, tex.a);
}
`;

export function buildRteMtaSignGeometry(signSpecs) {
  const list = Array.isArray(signSpecs) ? signSpecs : [];
  if (list.length === 0) return null;
  const pos = [];
  const norm = [];
  const uv = [];
  const col = [];
  const idx = [];
  const bMin = [Infinity, Infinity, Infinity];
  const bMax = [-Infinity, -Infinity, -Infinity];

  const vNorm = (x, y, z) => {
    const l = Math.hypot(x, y, z) || 1.0;
    return [x / l, y / l, z / l];
  };
  const vCross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];

  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || !Array.isArray(s.center) || !Array.isArray(s.normal) || !Array.isArray(s.up)) continue;
    const hw = Math.max(0.1, Number(s.width) || 1.0) * 0.5;
    const hh = Math.max(0.1, Number(s.height) || 1.0) * 0.5;
    const cx = Number(s.center[0]) || 0;
    const cy = Number(s.center[1]) || 0;
    const cz = Number(s.center[2]) || 0;
    const n = vNorm(
      Number.isFinite(Number(s.normal[0])) ? Number(s.normal[0]) : 0,
      Number.isFinite(Number(s.normal[1])) ? Number(s.normal[1]) : 0,
      Number.isFinite(Number(s.normal[2])) ? Number(s.normal[2]) : 0
    );
    const u0 = vNorm(
      Number.isFinite(Number(s.up[0])) ? Number(s.up[0]) : 0,
      Number.isFinite(Number(s.up[1])) ? Number(s.up[1]) : 0,
      Number.isFinite(Number(s.up[2])) ? Number(s.up[2]) : 0
    );
    const rRaw = vCross(u0, n);
    const r = vNorm(rRaw[0], rRaw[1], rRaw[2]);
    const uRaw = vCross(n, r);
    const u = vNorm(uRaw[0], uRaw[1], uRaw[2]);
    const isFacade = s.region === 'facade';
    const vTop = isFacade ? 0.505 : 0.005;
    const vBot = isFacade ? 0.995 : 0.495;
    const em = Number.isFinite(Number(s.emissiveDusk)) ? Number(s.emissiveDusk) : 0.6;

    const corners = [
      [cx - r[0] * hw + u[0] * hh, cy - r[1] * hw + u[1] * hh, cz - r[2] * hw + u[2] * hh, 0.002, vTop], // TL
      [cx - r[0] * hw - u[0] * hh, cy - r[1] * hw - u[1] * hh, cz - r[2] * hw - u[2] * hh, 0.002, vBot], // BL
      [cx + r[0] * hw - u[0] * hh, cy + r[1] * hw - u[1] * hh, cz + r[2] * hw - u[2] * hh, 0.998, vBot], // BR
      [cx + r[0] * hw + u[0] * hh, cy + r[1] * hw + u[1] * hh, cz + r[2] * hw + u[2] * hh, 0.998, vTop], // TR
    ];
    const base = pos.length / 3;
    for (let k = 0; k < 4; k++) {
      const c = corners[k];
      pos.push(c[0], c[1], c[2]);
      norm.push(n[0], n[1], n[2]);
      uv.push(c[3], c[4]);
      col.push(em, em, em);
      if (c[0] < bMin[0]) bMin[0] = c[0];
      if (c[1] < bMin[1]) bMin[1] = c[1];
      if (c[2] < bMin[2]) bMin[2] = c[2];
      if (c[0] > bMax[0]) bMax[0] = c[0];
      if (c[1] > bMax[1]) bMax[1] = c[1];
      if (c[2] > bMax[2]) bMax[2] = c[2];
    }
    // Strictly CCW facing +normal: (BL - TL) x (BR - TL) = +normal
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  if (idx.length === 0) return null;
  return {
    pos: new Float32Array(pos),
    norm: new Float32Array(norm),
    uv: new Float32Array(uv),
    col: new Float32Array(col),
    idx: new Uint16Array(idx),
    boundsMin: bMin,
    boundsMax: bMax,
    quadCount: idx.length / 6,
    triCount: idx.length / 3,
  };
}

export function buildRteCodeSignGeometry(signSpecs) {
  const list = Array.isArray(signSpecs) ? signSpecs : [];
  if (list.length === 0) return null;
  const cols = 4;
  const rows = 8;
  const maxEntries = cols * rows;
  const entries = [];
  const entryMap = new Map();
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || !s.code) continue;
    const key = `${s.code}\0${s.subtitle || ''}\0${s.style || 'faculty'}`;
    if (!entryMap.has(key) && entries.length < maxEntries) {
      entryMap.set(key, entries.length);
      entries.push({ code: String(s.code), subtitle: String(s.subtitle || ''), style: String(s.style || 'faculty') });
    }
  }
  if (entries.length === 0) return null;

  const pos = [];
  const norm = [];
  const uv = [];
  const col = [];
  const idx = [];
  const bMin = [Infinity, Infinity, Infinity];
  const bMax = [-Infinity, -Infinity, -Infinity];

  const vNorm = (x, y, z) => {
    const l = Math.hypot(x, y, z) || 1.0;
    return [x / l, y / l, z / l];
  };
  const vCross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];

  const padU = 0.004;
  const padV = 0.004;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || !s.code || !Array.isArray(s.center) || !Array.isArray(s.normal) || !Array.isArray(s.up)) continue;
    const key = `${s.code}\0${s.subtitle || ''}\0${s.style || 'faculty'}`;
    const slot = entryMap.get(key);
    if (slot === undefined) continue;
    const tc = slot % cols;
    const tr = Math.floor(slot / cols);
    const u0 = (tc / cols) + padU;
    const u1 = ((tc + 1) / cols) - padU;
    const vTop = (tr / rows) + padV;
    const vBot = ((tr + 1) / rows) - padV;

    const hw = Math.max(0.1, Number(s.width) || 1.0) * 0.5;
    const hh = Math.max(0.1, Number(s.height) || 1.0) * 0.5;
    const cx = Number(s.center[0]) || 0;
    const cy = Number(s.center[1]) || 0;
    const cz = Number(s.center[2]) || 0;
    const n = vNorm(
      Number.isFinite(Number(s.normal[0])) ? Number(s.normal[0]) : 0,
      Number.isFinite(Number(s.normal[1])) ? Number(s.normal[1]) : 0,
      Number.isFinite(Number(s.normal[2])) ? Number(s.normal[2]) : 0
    );
    const u0v = vNorm(
      Number.isFinite(Number(s.up[0])) ? Number(s.up[0]) : 0,
      Number.isFinite(Number(s.up[1])) ? Number(s.up[1]) : 0,
      Number.isFinite(Number(s.up[2])) ? Number(s.up[2]) : 0
    );
    const rRaw = vCross(u0v, n);
    const r = vNorm(rRaw[0], rRaw[1], rRaw[2]);
    const uRaw = vCross(n, r);
    const u = vNorm(uRaw[0], uRaw[1], uRaw[2]);
    const em = Number.isFinite(Number(s.emissiveDusk)) ? Number(s.emissiveDusk) : 0.45;

    const corners = [
      [cx - r[0] * hw + u[0] * hh, cy - r[1] * hw + u[1] * hh, cz - r[2] * hw + u[2] * hh, u0, vTop],
      [cx - r[0] * hw - u[0] * hh, cy - r[1] * hw - u[1] * hh, cz - r[2] * hw - u[2] * hh, u0, vBot],
      [cx + r[0] * hw - u[0] * hh, cy + r[1] * hw - u[1] * hh, cz + r[2] * hw - u[2] * hh, u1, vBot],
      [cx + r[0] * hw + u[0] * hh, cy + r[1] * hw + u[1] * hh, cz + r[2] * hw + u[2] * hh, u1, vTop],
    ];
    const base = pos.length / 3;
    for (let k = 0; k < 4; k++) {
      const c = corners[k];
      pos.push(c[0], c[1], c[2]);
      norm.push(n[0], n[1], n[2]);
      uv.push(c[3], c[4]);
      col.push(em, em, em);
      if (c[0] < bMin[0]) bMin[0] = c[0];
      if (c[1] < bMin[1]) bMin[1] = c[1];
      if (c[2] < bMin[2]) bMin[2] = c[2];
      if (c[0] > bMax[0]) bMax[0] = c[0];
      if (c[1] > bMax[1]) bMax[1] = c[1];
      if (c[2] > bMax[2]) bMax[2] = c[2];
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  if (idx.length === 0) return null;
  return {
    pos: new Float32Array(pos),
    norm: new Float32Array(norm),
    uv: new Float32Array(uv),
    col: new Float32Array(col),
    idx: new Uint16Array(idx),
    boundsMin: bMin,
    boundsMax: bMax,
    quadCount: idx.length / 6,
    triCount: idx.length / 3,
    entries,
  };
}

export function buildRteMtaFriendsGeometry(facadeSign, groundY, imgW = 350, imgH = 708, opts = {}) {
  if (!facadeSign || !Array.isArray(facadeSign.center) || !Array.isArray(facadeSign.normal)) return null;
  const vNorm = (x, y, z) => {
    const l = Math.hypot(x, y, z) || 1.0;
    return [x / l, y / l, z / l];
  };
  const vCross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const n = vNorm(
    Number.isFinite(Number(facadeSign.normal[0])) ? Number(facadeSign.normal[0]) : 0,
    0,
    Number.isFinite(Number(facadeSign.normal[2])) ? Number(facadeSign.normal[2]) : 0
  );
  const up = [0, 1, 0];
  const rRaw = vCross(up, n);
  const r = vNorm(rRaw[0], rRaw[1], rRaw[2]); // points LEFT when facing the wall from outside
  // Anchor on the interlocking grey paver apron directly beneath the 3 white institutional plates (+r * 3.60 m)
  const outOffsetM = Number.isFinite(Number(opts.outOffsetM)) ? Number(opts.outOffsetM) : 2.25;
  const rightShiftM = Number.isFinite(Number(opts.rightShiftM)) ? Number(opts.rightShiftM) : 3.60;
  const totalHeightM = Number.isFinite(Number(opts.totalHeightM)) ? Number(opts.totalHeightM) : 2.94; // 1.5x scale (standing person ~2.70 m)
  const totalWidthM = totalHeightM * (Math.max(1, imgW) / Math.max(1, imgH));
  const halfW = totalWidthM * 0.5;
  const halfThick = 0.02;
  const baseY = (Number.isFinite(Number(groundY)) ? Number(groundY) : 0) - 0.005; // flush seated boot/hip on pavers
  const midY = baseY + totalHeightM * 0.5;
  const halfH = totalHeightM * 0.5;
  const ax = Number(facadeSign.center[0]) + n[0] * outOffsetM + r[0] * rightShiftM;
  const az = Number(facadeSign.center[2]) + n[2] * outOffsetM + r[2] * rightShiftM;

  const pos = [];
  const norm = [];
  const uv = [];
  const col = [];
  const idx = [];
  const bMin = [Infinity, Infinity, Infinity];
  const bMax = [-Infinity, -Infinity, -Infinity];

  const pushQuad = (cx, cy, cz, qR, qU, qN, hw, hh, uL, uR, vT, vB, em) => {
    const corners = [
      [cx - qR[0] * hw + qU[0] * hh, cy - qR[1] * hw + qU[1] * hh, cz - qR[2] * hw + qU[2] * hh, uL, vT],
      [cx - qR[0] * hw - qU[0] * hh, cy - qR[1] * hw - qU[1] * hh, cz - qR[2] * hw - qU[2] * hh, uL, vB],
      [cx + qR[0] * hw - qU[0] * hh, cy + qR[1] * hw - qU[1] * hh, cz + qR[2] * hw - qU[2] * hh, uR, vB],
      [cx + qR[0] * hw + qU[0] * hh, cy + qR[1] * hw + qU[1] * hh, cz + qR[2] * hw + qU[2] * hh, uR, vT],
    ];
    const base = pos.length / 3;
    for (let k = 0; k < 4; k++) {
      const c = corners[k];
      pos.push(c[0], c[1], c[2]);
      norm.push(qN[0], qN[1], qN[2]);
      uv.push(c[3], c[4]);
      col.push(em, em, em);
      if (c[0] < bMin[0]) bMin[0] = c[0];
      if (c[1] < bMin[1]) bMin[1] = c[1];
      if (c[2] < bMin[2]) bMin[2] = c[2];
      if (c[0] > bMax[0]) bMax[0] = c[0];
      if (c[1] > bMax[1]) bMax[1] = c[1];
      if (c[2] > bMax[2]) bMax[2] = c[2];
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  // Front photo face (+normal, zero emissive so natural daylight/dusk lighting applies)
  pushQuad(ax + n[0] * halfThick, midY, az + n[2] * halfThick, r, up, n, halfW, halfH, 0.002, 0.998, 0.002, 0.998, 0.0);
  // Back face (-normal, mirrored horizontally so silhouette aligns pixel-for-pixel from rear)
  const backR = [-r[0], -r[1], -r[2]];
  const backN = [-n[0], -n[1], -n[2]];
  pushQuad(ax - n[0] * halfThick, midY, az - n[2] * halfThick, backR, up, backN, halfW, halfH, 0.998, 0.002, 0.002, 0.998, 0.0);

  // Soft ground contact shadow quad (horizontal, CCW facing +Y)
  const shY = (Number.isFinite(Number(groundY)) ? Number(groundY) : 0) + 0.018;
  const shUp = [-n[0], 0, -n[2]];
  const shR = vCross(shUp, [0, 1, 0]);
  const shHw = halfW * 1.25;
  const shHd = 0.66;
  const sPos = [
    ax - shR[0] * shHw + shUp[0] * shHd, shY, az - shR[2] * shHw + shUp[2] * shHd,
    ax - shR[0] * shHw - shUp[0] * shHd, shY, az - shR[2] * shHw - shUp[2] * shHd,
    ax + shR[0] * shHw - shUp[0] * shHd, shY, az + shR[2] * shHw - shUp[2] * shHd,
    ax + shR[0] * shHw + shUp[0] * shHd, shY, az + shR[2] * shHw + shUp[2] * shHd,
  ];
  const sBMin = [Math.min(sPos[0], sPos[3], sPos[6], sPos[9]), shY - 0.05, Math.min(sPos[2], sPos[5], sPos[8], sPos[11])];
  const sBMax = [Math.max(sPos[0], sPos[3], sPos[6], sPos[9]), shY + 0.05, Math.max(sPos[2], sPos[5], sPos[8], sPos[11])];
  const bRad = Math.max(halfW, 0.55);
  const cylMin = [ax - bRad, bMin[1], az - bRad];
  const cylMax = [ax + bRad, bMax[1], az + bRad];
  return {
    anchor: [ax, baseY + 0.005, az],
    normal: n,
    right: r,
    totalHeightM,
    totalWidthM,
    cutout: {
      pos: new Float32Array(pos),
      norm: new Float32Array(norm),
      uv: new Float32Array(uv),
      col: new Float32Array(col),
      idx: new Uint16Array(idx),
      boundsMin: cylMin,
      boundsMax: cylMax,
      quadCount: 2,
      triCount: 4,
    },
    shadow: {
      pos: new Float32Array(sPos),
      norm: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uv: new Float32Array([0, 0, 0, 1, 1, 1, 1, 0]),
      col: new Float32Array(12),
      idx: new Uint16Array([0, 1, 2, 0, 2, 3]),
      boundsMin: sBMin,
      boundsMax: sBMax,
      quadCount: 1,
      triCount: 2,
    },
  };
}

export function buildRteM5MeetingGeometry(m5FacadeSign, sampleGroundFn, opts = {}) {
  if (!m5FacadeSign || !Array.isArray(m5FacadeSign.center) || !Array.isArray(m5FacadeSign.normal)) return null;
  const gFn = typeof sampleGroundFn === 'function' ? sampleGroundFn : (() => 0);
  const vNorm = (x, y, z) => {
    const l = Math.hypot(x, y, z) || 1.0;
    return [x / l, y / l, z / l];
  };
  const vCross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const n0 = vNorm(
    Number.isFinite(Number(m5FacadeSign.normal[0])) ? Number(m5FacadeSign.normal[0]) : 0,
    0,
    Number.isFinite(Number(m5FacadeSign.normal[2])) ? Number(m5FacadeSign.normal[2]) : -1
  );
  const outDistM = Number.isFinite(Number(opts.outDistM)) ? Number(opts.outDistM) : 22.4;
  const cx = Number(m5FacadeSign.center[0]) + n0[0] * outDistM;
  const cz = Number(m5FacadeSign.center[2]) + n0[2] * outDistM;
  const logoDiaM = Number.isFinite(Number(opts.logoDiameterM)) ? Number(opts.logoDiameterM) : 5.6;
  const logoHalf = logoDiaM * 0.5;
  const ringRadiusM = Number.isFinite(Number(opts.ringRadiusM)) ? Number(opts.ringRadiusM) : 3.25;
  const figSizeM = Number.isFinite(Number(opts.figureSizeM)) ? Number(opts.figureSizeM) : 2.95; // full-body ~2.82 m (matches 1.5x MTA duo)
  const roadLiftM = 0.14;

  // Slope-conforming 4x4 subdivided asphalt decal grid for the SuperNova logo (zero z-fighting or terrain clipping)
  const sampleRoadY = (x, z) => gFn(x, z) + roadLiftM;
  const cy = sampleRoadY(cx, cz);
  const hX0 = sampleRoadY(cx - logoHalf, cz);
  const hX1 = sampleRoadY(cx + logoHalf, cz);
  const hZ0 = sampleRoadY(cx, cz - logoHalf);
  const hZ1 = sampleRoadY(cx, cz + logoHalf);
  const tx = vNorm(logoDiaM, hX1 - hX0, 0);
  const tz = vNorm(0, hZ1 - hZ0, logoDiaM);
  const gn = vNorm(...vCross(tz, tx)); // +Y upward normal conforming to slope
  const segs = 4;
  const dPos = [];
  const dNorm = [];
  const dUv = [];
  const dCol = [];
  const dIdx = [];
  let dMinY = Infinity;
  let dMaxY = -Infinity;
  for (let iz = 0; iz <= segs; iz++) {
    const vz = iz / segs;
    const pz = cz - logoHalf + logoDiaM * vz;
    for (let ix = 0; ix <= segs; ix++) {
      const ux = ix / segs;
      const px = cx - logoHalf + logoDiaM * ux;
      const py = sampleRoadY(px, pz) + 0.06; // cleanly above ROAD_ASPHALT (0.11 m) across entire curved slope
      if (py < dMinY) dMinY = py;
      if (py > dMaxY) dMaxY = py;
      dPos.push(px, py, pz);
      dNorm.push(gn[0], gn[1], gn[2]);
      dUv.push(ux, vz);
      dCol.push(0.16, 0.16, 0.16);
    }
  }
  const stride = segs + 1;
  for (let iz = 0; iz < segs; iz++) {
    for (let ix = 0; ix < segs; ix++) {
      const i00 = iz * stride + ix;
      const i01 = (iz + 1) * stride + ix;
      const i11 = (iz + 1) * stride + ix + 1;
      const i10 = iz * stride + ix + 1;
      // CCW facing +Y (gn)
      dIdx.push(i00, i01, i11, i00, i11, i10);
    }
  }
  const decal = {
    pos: new Float32Array(dPos),
    norm: new Float32Array(dNorm),
    uv: new Float32Array(dUv),
    col: new Float32Array(dCol),
    idx: new Uint16Array(dIdx),
    boundsMin: [cx - logoHalf, dMinY - 0.1, cz - logoHalf],
    boundsMax: [cx + logoHalf, dMaxY + 0.1, cz + logoHalf],
    quadCount: segs * segs,
    triCount: segs * segs * 2,
  };

  // 4 Y-billboard portraits arranged evenly around the SuperNova asphalt logo
  const members = [];
  const halfF = figSizeM * 0.5;
  const pad = 0.004;
  for (let i = 0; i < 4; i++) {
    const ang = Math.PI * 0.25 + i * (Math.PI * 0.5);
    const px = cx + Math.cos(ang) * ringRadiusM;
    const pz = cz + Math.sin(ang) * ringRadiusM;
    const py = sampleRoadY(px, pz) - 0.01;
    const midY = py + halfF;
    const fNorm = vNorm(cx - px, 0, cz - pz); // default faces inward toward the SuperNova logo!
    const fRight = vNorm(...vCross([0, 1, 0], fNorm));
    const tc = i % 2;
    const tr = Math.floor(i / 2);
    const u0 = tc * 0.5 + pad;
    const u1 = (tc + 1) * 0.5 - pad;
    const v0 = tr * 0.5 + pad;
    const v1 = (tr + 1) * 0.5 - pad;

    const pPos = [
      px - fRight[0] * halfF, midY + halfF, pz - fRight[2] * halfF,
      px - fRight[0] * halfF, midY - halfF, pz - fRight[2] * halfF,
      px + fRight[0] * halfF, midY - halfF, pz + fRight[2] * halfF,
      px + fRight[0] * halfF, midY + halfF, pz + fRight[2] * halfF,
    ];
    const bRad = Math.max(halfF, 0.75);
    const shHalf = halfF * 0.72;
    const shY = py + 0.025;
    members.push({
      index: i,
      anchor: [px, py, pz],
      normal: fNorm,
      mesh: {
        pos: new Float32Array(pPos),
        norm: new Float32Array([...fNorm, ...fNorm, ...fNorm, ...fNorm]),
        uv: new Float32Array([u0, v0, u0, v1, u1, v1, u1, v0]),
        col: new Float32Array(12),
        idx: new Uint16Array([0, 1, 2, 0, 2, 3]),
        boundsMin: [px - bRad, py - 0.1, pz - bRad],
        boundsMax: [px + bRad, py + figSizeM + 0.1, pz + bRad],
        quadCount: 1,
        triCount: 2,
      },
      shadow: {
        pos: new Float32Array([
          px - shHalf, shY, pz - shHalf,
          px - shHalf, shY, pz + shHalf,
          px + shHalf, shY, pz + shHalf,
          px + shHalf, shY, pz - shHalf,
        ]),
        norm: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
        uv: new Float32Array([0, 0, 0, 1, 1, 1, 1, 0]),
        col: new Float32Array(12),
        idx: new Uint16Array([0, 1, 2, 0, 2, 3]),
        boundsMin: [px - shHalf, shY - 0.1, pz - shHalf],
        boundsMax: [px + shHalf, shY + 0.1, pz + shHalf],
        quadCount: 1,
        triCount: 2,
      },
    });
  }
  return { center: [cx, cy, cz], logoDiaM, ringRadiusM, figSizeM, decal, members };
}

export const SCENE_BLIT_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;

out vec2 vUv;

void main() {
  vUv = aPosition.xy * 0.5 + 0.5;
  gl_Position = vec4(aPosition.xy, 0.0, 1.0);
}
`;

export const SCENE_BLIT_FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSceneColor;
uniform sampler2D uSceneDepth;

out vec4 fragColor;

void main() {
  fragColor = texture(uSceneColor, vUv);
  gl_FragDepth = texture(uSceneDepth, vUv).r;
}
`;

export const WATER_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;

uniform mat4 uViewProj;
uniform mat4 uReflViewProj;
uniform mat4 uModel;

out vec3 vWorldPos;
out vec4 vClipPos;
out vec4 vReflClipPos;

void main() {
  vec4 wp = uModel * vec4(aPosition, 1.0);
  vWorldPos = wp.xyz;
  vClipPos = uViewProj * wp;
  vReflClipPos = uReflViewProj * wp;
  gl_Position = vClipPos;
}
`;

export const WATER_SHADER_SRC = `#version 300 es
precision highp float;

#define CSM_CASCADES 4

in vec3 vWorldPos;
in vec4 vClipPos;
in vec4 vReflClipPos;

uniform sampler2D uReflTex;
uniform sampler2D uSceneColorTex;
uniform sampler2D uSceneDepthTex;
uniform highp sampler2DArray uShadowMap;
uniform vec3 uSunDir;
uniform vec3 uCamPos;
uniform vec3 uShadowCamPos;
uniform vec3 uCamForward;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uTime;
uniform float uCamNear;
uniform float uCamFar;
uniform float uWaterHeight;
uniform float uPlanarEnabled;
uniform float uWaterMode;
uniform float uNightFactor;
uniform float uCloudCover;
uniform float uDiagMode;
uniform float uUseShadowMap;
uniform float uShadowsEnabled;
uniform float uShadowTexel;
uniform float uShadowMaxDist;
uniform float uShadowPcfRadius;
uniform mat4 uLightViewProj[CSM_CASCADES];
uniform vec4 uCascadeSplits;
uniform vec4 uCascadeTexelWorld;
uniform float uMapStyle;
uniform float uHdrOutput;

out vec4 fragColor;
${VOLUMETRIC_FOG_GLSL_CHUNK}

float linearizeDepth(float depth01, float nearP, float farP) {
  float zNdc = depth01 * 2.0 - 1.0;
  return (2.0 * nearP * farP) / max(farP + nearP - zNdc * (farP - nearP), 1e-4);
}

float waterHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float waterNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(waterHash(i), waterHash(i + vec2(1.0, 0.0)), u.x),
    mix(waterHash(i + vec2(0.0, 1.0)), waterHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

vec4 projectWaterCsm(int layer, vec3 p) {
  if (layer == 0) return uLightViewProj[0] * vec4(p, 1.0);
  if (layer == 1) return uLightViewProj[1] * vec4(p, 1.0);
  if (layer == 2) return uLightViewProj[2] * vec4(p, 1.0);
  return uLightViewProj[3] * vec4(p, 1.0);
}

float sampleWaterShadow(vec3 worldPos, float ndotl) {
  if (uShadowsEnabled < 0.5 || uUseShadowMap < 0.5) return 1.0;
  float viewDepth = dot(worldPos - uShadowCamPos, normalize(uCamForward));
  if (viewDepth < 0.0 || viewDepth > uShadowMaxDist) return 1.0;
  int layer = 3;
  if (viewDepth <= uCascadeSplits.x) layer = 0;
  else if (viewDepth <= uCascadeSplits.y) layer = 1;
  else if (viewDepth <= uCascadeSplits.z) layer = 2;
  vec4 lp = projectWaterCsm(layer, worldPos + vec3(0.0, 0.03, 0.0));
  vec3 proj = lp.xyz / max(lp.w, 1e-5) * 0.5 + 0.5;
  if (proj.x < 0.001 || proj.x > 0.999 || proj.y < 0.001 || proj.y > 0.999 || proj.z > 0.999 || proj.z < 0.0001) return 1.0;
  float refZ = proj.z - (0.00025 + 0.0004 * (1.0 - ndotl));
  float rad = uShadowTexel * max(0.5, uShadowPcfRadius);
  float layerF = float(layer);
  float vis = 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + vec2(-0.5, -0.5) * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + vec2( 0.5, -0.5) * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + vec2(-0.5,  0.5) * rad, layerF)).r) ? 1.0 : 0.0;
  vis += (refZ <= texture(uShadowMap, vec3(proj.xy + vec2( 0.5,  0.5) * rad, layerF)).r) ? 1.0 : 0.0;
  float fade = smoothstep(uShadowMaxDist * 0.86, uShadowMaxDist, viewDepth);
  return mix(vis * 0.25, 1.0, fade);
}

void main() {
  vec2 xz = vWorldPos.xz;
  float coastZ = 286.0 + 7.5 * sin(xz.x * 0.0045) + 3.5 * cos(xz.x * 0.011);
  float shoreAlpha = 1.0;
  if (uWaterMode > 0.5) {
    // Discard only on dry land before shore; smooth feathered coastal transition avoids ground Z-fighting
    float distShore = xz.y - coastZ;
    if (distShore < -0.5) discard;
    shoreAlpha = smoothstep(-0.5, 2.8, distShore);
  }

  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPos - vWorldPos);
  float dist = length(uCamPos - vWorldPos);
  float nightScale = 1.0 - uNightFactor * 0.78;

  if (uPlanarEnabled < 0.5) {
    // Simple legacy translucent flat water when PLANAR_REFLECTION_ENABLED is OFF
    float ndotlFlat = max(L.y, 0.0);
    float sVis = sampleWaterShadow(vWorldPos, ndotlFlat);
    vec3 simpleCol = vec3(0.08, 0.30, 0.44) * (0.45 + 0.55 * ndotlFlat * sVis) * nightScale;
    simpleCol = mix(simpleCol, uFogColor * 0.72, 0.14);
    vec3 outRgb;
    if (uVolFogEnabled > 0.5 && uDiagMode < 0.5) {
      vec3 simpleLin = pow(max(simpleCol, vec3(0.0)), vec3(2.2));
      if (uVolFogInline > 0.5) {
        float warmTint = (uMapStyle > 1.5 && uMapStyle < 2.5) ? 1.0 : 0.0;
        vec3 rayDir = dist > 1e-4 ? (vWorldPos - uCamPos) / dist : vec3(0.0, 0.0, -1.0);
        vec4 vf = evalVolumetricFog(uCamPos, rayDir, dist, uSunDir, uNightFactor, warmTint);
        simpleLin = simpleLin * vf.a + vf.rgb;
      }
      if (uHdrOutput > 0.5) {
        outRgb = max(simpleLin, vec3(0.0));
      } else {
        vec3 sMapped = clamp(simpleLin / (1.0 + max(simpleLin - 1.0, 0.0) * 0.5), 0.0, 1.0);
        outRgb = pow(sMapped, vec3(1.0 / 2.2));
      }
    } else if (uHdrOutput > 0.5) {
      float fogFactor = clamp(1.0 - exp(-uFogDensity * dist * dist), 0.0, 1.0);
      outRgb = pow(max(mix(simpleCol, uFogColor, fogFactor), vec3(0.0)), vec3(2.2));
    } else {
      float fogFactor = clamp(1.0 - exp(-uFogDensity * dist * dist), 0.0, 1.0);
      outRgb = mix(simpleCol, uFogColor, fogFactor);
    }
    fragColor = vec4(outRgb, (uWaterMode > 0.5 ? 0.86 : 0.78) * shoreAlpha);
    return;
  }

  // Animated multi-octave procedural wave slopes (gentle so aircraft reflection stays clear)
  float dFade = 1.0 / (1.0 + dist * 0.016);
  float p1 = dot(xz, vec2(0.55, 0.72)) + uTime * 1.10;
  float p2 = dot(xz, vec2(-0.82, 0.48)) - uTime * 0.92;
  float p3 = dot(xz, vec2(1.45, -1.15)) + uTime * 1.55;
  float p4 = dot(xz, vec2(-1.85, -1.35)) - uTime * 1.32;
  float sx = (cos(p1) * 0.065 + cos(p2) * -0.055 + cos(p3) * 0.032 + cos(p4) * -0.024) * mix(0.65, 1.0, uWaterMode);
  float sz = (cos(p1) * 0.075 + cos(p2) *  0.042 + cos(p3) * -0.028 + cos(p4) * -0.020) * mix(0.65, 1.0, uWaterMode);
  vec2 dudv = vec2(sx, sz);
  vec3 N = normalize(vec3(-sx * dFade, 1.0, -sz * dFade));

  if (uDiagMode > 2.5 && uDiagMode < 3.5) {
    fragColor = vec4(N * 0.5 + 0.5, shoreAlpha);
    return;
  }

  // Projective planar reflection UV (WebGL2 lower-left origin: ndc * 0.5 + 0.5)
  vec2 baseReflUv = (vReflClipPos.xy / max(vReflClipPos.w, 1e-5)) * 0.5 + 0.5;
  vec2 reflUv = clamp(baseReflUv + vec2(dudv.x * 0.018, dudv.y * 0.038) * dFade, vec2(0.002), vec2(0.998));

  // 7-tap vertical reflection blur (mimics vertical elongation on rippled water)
  float vStep = (0.0014 + 0.0022 * clamp(length(dudv) * 4.0, 0.0, 1.0)) * dFade;
  vec3 reflSrgb = vec3(0.0);
  reflSrgb += texture(uReflTex, vec2(reflUv.x, clamp(reflUv.y - 3.0 * vStep, 0.002, 0.998))).rgb;
  reflSrgb += texture(uReflTex, vec2(reflUv.x, clamp(reflUv.y - 2.0 * vStep, 0.002, 0.998))).rgb;
  reflSrgb += texture(uReflTex, vec2(reflUv.x, clamp(reflUv.y - 1.0 * vStep, 0.002, 0.998))).rgb;
  reflSrgb += texture(uReflTex, vec2(reflUv.x, reflUv.y)).rgb;
  reflSrgb += texture(uReflTex, vec2(reflUv.x, clamp(reflUv.y + 1.0 * vStep, 0.002, 0.998))).rgb;
  reflSrgb += texture(uReflTex, vec2(reflUv.x, clamp(reflUv.y + 2.0 * vStep, 0.002, 0.998))).rgb;
  reflSrgb += texture(uReflTex, vec2(reflUv.x, clamp(reflUv.y + 3.0 * vStep, 0.002, 0.998))).rgb;
  reflSrgb /= 7.0;
  vec3 reflLin = (uHdrOutput > 0.5) ? max(reflSrgb, vec3(0.0)) : pow(max(reflSrgb, 0.0), vec3(2.2));

  // Refraction + Beer-Lambert depth absorption (both view & sun underwater path)
  vec2 screenUv = clamp((vClipPos.xy / max(vClipPos.w, 1e-5)) * 0.5 + 0.5, vec2(0.001), vec2(0.999));
  vec2 refrUv = clamp(screenUv + vec2(dudv.x * 0.012, dudv.y * 0.020) * dFade, vec2(0.002), vec2(0.998));
  float waterZ = linearizeDepth(gl_FragCoord.z, uCamNear, uCamFar);
  float sceneZRefr = linearizeDepth(texture(uSceneDepthTex, refrUv).r, uCamNear, uCamFar);
  if (sceneZRefr < waterZ) {
    refrUv = screenUv;
    sceneZRefr = linearizeDepth(texture(uSceneDepthTex, screenUv).r, uCamNear, uCamFar);
  }
  // Subtle Beer-Lambert depth gradient: on open sea, combine shoreline bathymetry with depth buffer
  float dView = max(0.0, sceneZRefr - waterZ);
  if (uWaterMode > 0.5) {
    float seaDist = max(0.0, xz.y - coastZ);
    dView = max(dView, max(0.08, seaDist * 0.28));
  }
  float dVert = dView * max(abs(V.y), 0.14);
  float yol = dView + dVert / max(L.y, 0.18);
  vec3 transmit = exp(-yol * vec3(0.62, 0.21, 0.20));
  vec3 rawSceneCol = max(texture(uSceneColorTex, refrUv).rgb, vec3(0.0));
  vec3 refrLin = (uHdrOutput > 0.5) ? rawSceneCol : pow(rawSceneCol, vec3(2.2));
  vec3 deepScatter = vec3(0.015, 0.052, 0.068) * (0.30 + 0.70 * max(L.y, 0.0)) * nightScale;
  vec3 refrCol = refrLin * transmit + deepScatter * (1.0 - transmit);

  // Subtle cast shadow on the water surface (keeps UAV/building shadows grounded)
  float sunVis = sampleWaterShadow(vWorldPos, max(L.y, 0.0));
  refrCol *= mix(0.68, 1.0, sunVis);

  if (uDiagMode > 3.5) {
    fragColor = vec4(vec3(sunVis), shoreAlpha);
    return;
  }

  // Exact Fresnel curve favoring clear reflection during flight
  float fresnel = clamp(0.14 + 0.86 * pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 2.3), 0.0, 1.0);
  float shoreSoft = (uWaterMode > 0.5) ? smoothstep(0.0, 0.25, xz.y - coastZ) : smoothstep(0.0, 0.16, dVert);
  vec3 waterLin = mix(refrCol, reflLin, fresnel * shoreSoft);

  // Sparse crisp specular sun glints on wave crests (never washes out UAV reflection)
  vec3 LVw = L + V;
  vec3 H = length(LVw) > 1e-4 ? normalize(LVw) : N;
  // Subtle Marmara depth & wave glint polish: keep planar water active and fix GL_INVALID_OPERATION (1282)
  float crest = smoothstep(0.55, 0.92, 0.5 + 0.5 * sin(xz.x * 1.9 + uTime * 2.2) * cos(xz.y * 2.3 - uTime * 1.7));
  float glint = pow(max(dot(N, H), 1e-6), 420.0) * crest * 1.15 * nightScale * shoreSoft * sunVis;
  waterLin += vec3(1.0, 0.96, 0.86) * min(glint, 8.0);

  // Apply volumetric fog (once, camera -> water surface) or legacy gentle distance fog
  if (uVolFogEnabled > 0.5) {
    if (uVolFogInline > 0.5) {
      float warmTint = (uMapStyle > 1.5 && uMapStyle < 2.5) ? 1.0 : 0.0;
      vec3 rayDir = dist > 1e-4 ? (vWorldPos - uCamPos) / dist : vec3(0.0, 0.0, -1.0);
      vec4 vf = evalVolumetricFog(uCamPos, rayDir, dist, uSunDir, uNightFactor, warmTint);
      waterLin = waterLin * vf.a + vf.rgb;
    }
  } else {
    float fogFactor = clamp(1.0 - exp(-uFogDensity * dist * dist), 0.0, 1.0);
    vec3 fogLin = pow(uFogColor, vec3(2.2));
    waterLin = mix(waterLin, fogLin, fogFactor * (1.0 - fresnel * 0.5));
  }

  if (uHdrOutput > 0.5) {
    fragColor = vec4(max(waterLin, vec3(0.0)), shoreAlpha);
  } else {
    // Soft shoulder encode to sRGB without double ACES tone-mapping
    vec3 mapped = clamp(waterLin / (1.0 + max(waterLin - 1.0, 0.0) * 0.5), 0.0, 1.0);
    vec3 outSrgb = pow(max(mapped, vec3(1e-6)), vec3(1.0 / 2.2));
    fragColor = vec4(outSrgb, shoreAlpha);
  }
}
`;

export const SKY_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;

uniform mat4 uViewProj;
uniform mat4 uModel;

out vec3 vLocalDir;

void main() {
  vLocalDir = aPosition;
  vec4 clip = uViewProj * uModel * vec4(aPosition, 1.0);
  gl_Position = vec4(clip.xy, clip.w * 0.999998, clip.w);
}
`;

export const SKY_SHADER_SRC = `#version 300 es
precision highp float;

#define CSM_CASCADES 4

in vec3 vLocalDir;

uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uTime;
uniform float uMapStyle;
uniform float uGraphicsQuality;
uniform float uCloudCover;
uniform float uDuskFactor;
uniform float uNightFactor;
uniform vec3 uCamPos;
uniform vec3 uShadowCamPos;
uniform vec3 uCamForward;
uniform float uUseShadowMap;
uniform float uShadowsEnabled;
uniform float uShadowMaxDist;
uniform float uDiagMode;
uniform float uHdrOutput;
uniform mat4 uLightViewProj[CSM_CASCADES];
uniform vec4 uCascadeSplits;
uniform highp sampler2DArray uShadowMap;

out vec4 fragColor;
${VOLUMETRIC_FOG_GLSL_CHUNK}

float skyHashInt(ivec2 ip) {
  uvec2 q = uvec2(ip) + uvec2(374761393U, 668265263U);
  q = (q ^ (q >> 13U)) * 1274126177U;
  uint h = q.x ^ (q.y * 2246822519U);
  h = (h ^ (h >> 16U)) * 3266489917U;
  h ^= (h >> 16U);
  return float(h & 0x00FFFFFFU) * (1.0 / 16777215.0);
}

float skyValueNoise(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = clamp(p - vec2(i), 0.0, 1.0);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(skyHashInt(i), skyHashInt(i + ivec2(1, 0)), u.x),
    mix(skyHashInt(i + ivec2(0, 1)), skyHashInt(i + ivec2(1, 1)), u.x),
    u.y
  );
}

float skyNoiseSafe(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = clamp(p - vec2(i), 0.0, 1.0);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(skyHashInt(i), skyHashInt(i + ivec2(1, 0)), u.x),
    mix(skyHashInt(i + ivec2(0, 1)), skyHashInt(i + ivec2(1, 1)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * skyValueNoise(p);
    p = p * 2.04 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}

float fbmSmooth(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += a * skyNoiseSafe(p);
    p = rot * p * 2.03 + vec2(11.7, 5.3);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vLocalDir);
  float h = clamp(dir.y, 0.0, 1.0);
  float sunCos = max(dot(dir, normalize(uSunDir)), 0.0);

  vec3 zenith = (uMapStyle > 1.5 && uMapStyle < 2.5) ? vec3(0.09, 0.21, 0.45)
              : (uMapStyle > 2.5 ? vec3(0.06, 0.26, 0.58) : vec3(0.07, 0.24, 0.54));
  vec3 midSky = (uMapStyle > 1.5 && uMapStyle < 2.5) ? vec3(0.28, 0.48, 0.74)
              : (uMapStyle > 2.5 ? vec3(0.18, 0.52, 0.90) : vec3(0.17, 0.49, 0.88));
  vec3 skyCol = mix(uFogColor, midSky, pow(h, 0.45));
  skyCol = mix(skyCol, zenith, smoothstep(0.22, 0.92, h));

  if (uGraphicsQuality > 0.5 && uMapStyle > 0.5) {
    vec3 duskZenith = vec3(0.08, 0.11, 0.28);
    vec3 duskHorizon = vec3(0.92, 0.50, 0.28);
    vec3 nightZenith = vec3(0.015, 0.025, 0.07);
    vec3 nightHorizon = vec3(0.06, 0.09, 0.16);
    vec3 duskCol = mix(duskHorizon, duskZenith, pow(h, 0.55));
    vec3 nightCol = mix(nightHorizon, nightZenith, pow(h, 0.50));
    skyCol = mix(skyCol, duskCol, uDuskFactor);
    skyCol = mix(skyCol, nightCol, uNightFactor);
    // Mie atmospheric forward horizon glow around sun
    vec3 mieGlow = mix(
      (uMapStyle > 1.5 && uMapStyle < 2.5) ? vec3(1.0, 0.72, 0.44) : vec3(1.0, 0.88, 0.68),
      vec3(1.0, 0.52, 0.24),
      uDuskFactor
    );
    skyCol += mieGlow * pow(sunCos, 5.0) * (1.0 - smoothstep(0.0, 0.48, h)) * 0.34 * (1.0 - uNightFactor * 0.85);
  }

  vec3 horizonEdgeCol = skyCol;
  if (dir.y < 0.0) {
    vec3 nadirCol = (uMapStyle > 3.5)
      ? uFogColor * (1.0 - uNightFactor * 0.68)
      : vec3(0.28, 0.39, 0.24) * (1.0 - uNightFactor * 0.75);
    if (uMapStyle > 3.5) {
      skyCol = mix(horizonEdgeCol, nadirCol, smoothstep(0.0, 0.22, -dir.y));
    } else {
      skyCol = mix(uFogColor, nadirCol, smoothstep(0.03, 0.28, -dir.y));
    }
  }

  skyCol += vec3(1.0, 0.92, 0.72) * pow(sunCos, 16.0) * 0.26 * (1.0 - uNightFactor * 0.92);
  vec3 sunDisk;
  if (uMapStyle > 3.5) {
    vec3 rteSunTint = mix(vec3(1.0, 0.96, 0.86), vec3(1.0, 0.58, 0.22), uDuskFactor);
    float sunCore = smoothstep(0.99955, 0.99990, sunCos);
    float sunCorona = pow(sunCos, 120.0) * 0.55;
    sunDisk = rteSunTint * (sunCore * 1.65 + sunCorona) * (1.0 - uNightFactor * 0.78);
  } else {
    sunDisk = vec3(1.0, 0.97, 0.88) * smoothstep(0.9985, 0.9996, sunCos) * 1.4 * (1.0 - uNightFactor * 0.90);
  }

  if (dir.y > 0.03) {
    if (uGraphicsQuality > 0.5 && uMapStyle > 0.5) {
      // Seam-free rotated-octave FBM clouds with zero origin artifacts
      float invElev = 1.0 / (dir.y + 0.22);
      vec2 cloudUv = dir.xz * invElev * 0.78 + vec2(uTime * 0.004, uTime * 0.002) + vec2(4.7, 9.3);
      float c = fbmSmooth(cloudUv);
      float thresh = mix(0.60, 0.34, clamp(uCloudCover, 0.0, 1.0));
      float cloudMask = smoothstep(thresh, thresh + 0.26, c) * smoothstep(0.03, 0.22, dir.y);
      vec2 sunOffset = normalize(vec2(uSunDir.x, uSunDir.z) + vec2(1e-4, 0.0)) * 0.14;
      float cLit = fbmSmooth(cloudUv + sunOffset);
      float cHigh = fbmSmooth(cloudUv * 2.05 - vec2(uTime * 0.002, 0.0) + vec2(7.1, 2.9));
      float highMask = smoothstep(0.58, 0.84, cHigh) * smoothstep(0.09, 0.38, dir.y) * 0.22;
      float rimLit = clamp((c - cLit) * 2.4 + 0.56, 0.0, 1.0);
      vec3 shadowTint = mix(vec3(0.68, 0.76, 0.88), vec3(0.40, 0.32, 0.42), uDuskFactor);
      shadowTint = mix(shadowTint, vec3(0.07, 0.09, 0.14), uNightFactor);
      vec3 highlightTint = mix(vec3(0.98, 0.99, 1.0), vec3(1.0, 0.74, 0.48), max(uDuskFactor * 0.85, pow(sunCos, 3.0) * 0.5));
      highlightTint = mix(highlightTint, vec3(0.18, 0.22, 0.32), uNightFactor);
      vec3 cloudCol = mix(shadowTint, highlightTint, rimLit);
      float hgGlow = pow(sunCos, 6.0) * 0.20 * (1.0 - smoothstep(0.15, 0.85, c)) * (1.0 - uNightFactor);
      skyCol = mix(skyCol, cloudCol + vec3(1.0, 0.90, 0.72) * hgGlow, clamp(cloudMask * 0.80 + highMask, 0.0, 0.90));
    } else {
      vec2 cloudUv = dir.xz / (dir.y + 0.16) * 0.72 + vec2(uTime * 0.004, uTime * 0.002);
      float c = fbm(cloudUv);
      float cloudMask = smoothstep(0.50, 0.76, c) * smoothstep(0.03, 0.20, dir.y);
      vec3 cloudCol = mix(vec3(0.92, 0.96, 1.0), vec3(1.0, 0.98, 0.92), pow(sunCos, 4.0) * 0.5);
      skyCol = mix(skyCol, cloudCol, cloudMask * 0.65);
    }
  }

  if (uHdrOutput > 0.5 && uGraphicsQuality > 0.5 && uMapStyle > 0.5 && uDiagMode < 0.5) {
    vec3 skyLin = pow(max(skyCol, vec3(0.0)), vec3(2.2));
    vec3 outLin = skyLin;
    float vfTrans = 1.0;
    if (uVolFogEnabled > 0.5 && uVolFogInline > 0.5) {
      float warmTint = (uMapStyle > 1.5 && uMapStyle < 2.5) ? 1.0 : 0.0;
      vec4 vf = evalVolumetricFog(uCamPos, dir, uFogMaxDist, uSunDir, uNightFactor, warmTint);
      outLin = skyLin * vf.a + vf.rgb;
      vfTrans = vf.a;
    }
    // Keep normal daylight sky strictly below bloom threshold (1.1); only sun disk blooms
    outLin = min(outLin, vec3(0.96));
    outLin += sunDisk * 1.9 * max(vfTrans, 0.65);
    fragColor = vec4(max(outLin, vec3(0.0)), 1.0);
    return;
  } else if (uVolFogEnabled > 0.5 && uVolFogInline > 0.5 && uGraphicsQuality > 0.5 && uMapStyle > 0.5 && uDiagMode < 0.5) {
    vec3 skyLin = pow(max(skyCol, vec3(0.0)), vec3(2.2));
    float warmTint = (uMapStyle > 1.5 && uMapStyle < 2.5) ? 1.0 : 0.0;
    vec4 vf = evalVolumetricFog(uCamPos, dir, uFogMaxDist, uSunDir, uNightFactor, warmTint);
    vec3 outLin = skyLin * vf.a + vf.rgb;
    skyCol = pow(clamp(outLin / (1.0 + max(outLin - 0.85, 0.0) * 0.65), 0.0, 1.0), vec3(1.0 / 2.2));
    skyCol += sunDisk * max(vf.a, 0.65);
  } else {
    skyCol += sunDisk;
  }

  fragColor = vec4(skyCol, 1.0);
}
`;

export const SHADOW_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;

uniform mat4 uViewProj;
uniform mat4 uModel;

out vec2 vLocalXZ;

void main() {
  vLocalXZ = aPosition.xz;
  gl_Position = uViewProj * uModel * vec4(aPosition, 1.0);
}
`;

export const SHADOW_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vLocalXZ;

uniform float uBlur;
uniform float uAlpha;

out vec4 fragColor;

float sdBox(vec2 p, vec2 b) {
  vec2 d = abs(p) - b;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

void main() {
  // Normalized unit quad [-1, 1] maps to [-1.15m, +1.15m] at scale=1
  vec2 p = vLocalXZ * 1.15;

  // Fuselage silhouette (-0.52 nose to +0.58 tail)
  float dFuse = sdBox(p - vec2(0.0, 0.03), vec2(0.065, 0.53));
  // Main 1.4m wing (x in [-0.70, +0.70], z in [-0.11, +0.14])
  float dWing = sdBox(p - vec2(0.0, 0.015), vec2(0.70, 0.125));
  // V-tail projected footprint (x in [-0.21, +0.21], z in [0.43, 0.59])
  float dTail = sdBox(p - vec2(0.0, 0.51), vec2(0.21, 0.08));

  float d = min(dFuse, min(dWing, dTail));
  float mask = 1.0 - smoothstep(-uBlur, uBlur, d);
  float alpha = mask * uAlpha;
  if (alpha < 0.004) discard;
  fragColor = vec4(0.03, 0.05, 0.08, alpha);
}
`;

// ============================================================================
// Coordinate & Matrix Math (Column-Major Float32Array(16))
// ============================================================================

export function aerospaceToWebgl(v) {
  if (Array.isArray(v)) {
    const n = finiteOr(v[0], 0);
    const e = finiteOr(v[1], 0);
    const u = finiteOr(v[2], 0);
    return [cleanZero(e), cleanZero(u), cleanZero(-n)];
  }
  if (v && typeof v === 'object') {
    const n = finiteOr(v.north, 0);
    const e = finiteOr(v.east, 0);
    const u = finiteOr(v.up, 0);
    return [cleanZero(e), cleanZero(u), cleanZero(-n)];
  }
  return [0, 0, 0];
}

export function mat4Identity(out = new Float32Array(16)) {
  out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = 1; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = 1; out[11] = 0;
  out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
  return out;
}

export function mat4Multiply(a, b, out = new Float32Array(16)) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  const b00 = b[0], b01 = b[1], b02 = b[2], b03 = b[3];
  const b10 = b[4], b11 = b[5], b12 = b[6], b13 = b[7];
  const b20 = b[8], b21 = b[9], b22 = b[10], b23 = b[11];
  const b30 = b[12], b31 = b[13], b32 = b[14], b33 = b[15];

  out[0] = a00 * b00 + a10 * b01 + a20 * b02 + a30 * b03;
  out[1] = a01 * b00 + a11 * b01 + a21 * b02 + a31 * b03;
  out[2] = a02 * b00 + a12 * b01 + a22 * b02 + a32 * b03;
  out[3] = a03 * b00 + a13 * b01 + a23 * b02 + a33 * b03;

  out[4] = a00 * b10 + a10 * b11 + a20 * b12 + a30 * b13;
  out[5] = a01 * b10 + a11 * b11 + a21 * b12 + a31 * b13;
  out[6] = a02 * b10 + a12 * b11 + a22 * b12 + a32 * b13;
  out[7] = a03 * b10 + a13 * b11 + a23 * b12 + a33 * b13;

  out[8] = a00 * b20 + a10 * b21 + a20 * b22 + a30 * b23;
  out[9] = a01 * b20 + a11 * b21 + a21 * b22 + a31 * b23;
  out[10] = a02 * b20 + a12 * b21 + a22 * b22 + a32 * b23;
  out[11] = a03 * b20 + a13 * b21 + a23 * b22 + a33 * b23;

  out[12] = a00 * b30 + a10 * b31 + a20 * b32 + a30 * b33;
  out[13] = a01 * b30 + a11 * b31 + a21 * b32 + a31 * b33;
  out[14] = a02 * b30 + a12 * b31 + a22 * b32 + a32 * b33;
  out[15] = a03 * b30 + a13 * b31 + a23 * b32 + a33 * b33;
  return out;
}

export function mat4Invert(m, out = new Float32Array(16)) {
  const m00 = m[0], m01 = m[1], m02 = m[2], m03 = m[3];
  const m10 = m[4], m11 = m[5], m12 = m[6], m13 = m[7];
  const m20 = m[8], m21 = m[9], m22 = m[10], m23 = m[11];
  const m30 = m[12], m31 = m[13], m32 = m[14], m33 = m[15];

  const b00 = m00 * m11 - m01 * m10;
  const b01 = m00 * m12 - m02 * m10;
  const b02 = m00 * m13 - m03 * m10;
  const b03 = m01 * m12 - m02 * m11;
  const b04 = m01 * m13 - m03 * m11;
  const b05 = m02 * m13 - m03 * m12;
  const b06 = m20 * m31 - m21 * m30;
  const b07 = m20 * m32 - m22 * m30;
  const b08 = m20 * m33 - m23 * m30;
  const b09 = m21 * m32 - m22 * m31;
  const b10 = m21 * m33 - m23 * m31;
  const b11 = m22 * m33 - m23 * m32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det || !Number.isFinite(det)) return mat4Identity(out);
  det = 1.0 / det;

  out[0] = (m11 * b11 - m12 * b10 + m13 * b09) * det;
  out[1] = (m02 * b10 - m01 * b11 - m03 * b09) * det;
  out[2] = (m31 * b05 - m32 * b04 + m33 * b03) * det;
  out[3] = (m22 * b04 - m21 * b05 - m23 * b03) * det;
  out[4] = (m12 * b08 - m10 * b11 - m13 * b07) * det;
  out[5] = (m00 * b11 - m02 * b08 + m03 * b07) * det;
  out[6] = (m32 * b02 - m30 * b05 - m33 * b01) * det;
  out[7] = (m20 * b05 - m22 * b02 + m23 * b01) * det;
  out[8] = (m10 * b10 - m11 * b08 + m13 * b06) * det;
  out[9] = (m01 * b08 - m00 * b10 - m03 * b06) * det;
  out[10] = (m30 * b04 - m31 * b02 + m33 * b00) * det;
  out[11] = (m21 * b02 - m20 * b04 - m23 * b00) * det;
  out[12] = (m11 * b07 - m10 * b09 - m12 * b06) * det;
  out[13] = (m00 * b09 - m01 * b07 + m02 * b06) * det;
  out[14] = (m31 * b01 - m30 * b03 - m32 * b00) * det;
  out[15] = (m20 * b03 - m21 * b01 + m22 * b00) * det;
  return out;
}

export function mat4Translate(m, v, out = new Float32Array(16)) {
  const x = v[0], y = v[1], z = v[2];
  if (out !== m) {
    out.set(m);
  }
  out[12] = m[0] * x + m[4] * y + m[8] * z + m[12];
  out[13] = m[1] * x + m[5] * y + m[9] * z + m[13];
  out[14] = m[2] * x + m[6] * y + m[10] * z + m[14];
  out[15] = m[3] * x + m[7] * y + m[11] * z + m[15];
  return out;
}

export function mat4Scale(m, v, out = new Float32Array(16)) {
  const sx = v[0], sy = v[1], sz = v[2];
  out[0] = m[0] * sx; out[1] = m[1] * sx; out[2] = m[2] * sx; out[3] = m[3] * sx;
  out[4] = m[4] * sy; out[5] = m[5] * sy; out[6] = m[6] * sy; out[7] = m[7] * sy;
  out[8] = m[8] * sz; out[9] = m[9] * sz; out[10] = m[10] * sz; out[11] = m[11] * sz;
  out[12] = m[12]; out[13] = m[13]; out[14] = m[14]; out[15] = m[15];
  return out;
}

export function mat4RotateX(m, rad, out = new Float32Array(16)) {
  const s = Math.sin(rad), c = Math.cos(rad);
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  if (out !== m) {
    out[0] = m[0]; out[1] = m[1]; out[2] = m[2]; out[3] = m[3];
    out[12] = m[12]; out[13] = m[13]; out[14] = m[14]; out[15] = m[15];
  }
  out[4] = a10 * c + a20 * s;
  out[5] = a11 * c + a21 * s;
  out[6] = a12 * c + a22 * s;
  out[7] = a13 * c + a23 * s;
  out[8] = a20 * c - a10 * s;
  out[9] = a21 * c - a11 * s;
  out[10] = a22 * c - a12 * s;
  out[11] = a23 * c - a13 * s;
  return out;
}

export function mat4RotateY(m, rad, out = new Float32Array(16)) {
  const s = Math.sin(rad), c = Math.cos(rad);
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  if (out !== m) {
    out[4] = m[4]; out[5] = m[5]; out[6] = m[6]; out[7] = m[7];
    out[12] = m[12]; out[13] = m[13]; out[14] = m[14]; out[15] = m[15];
  }
  out[0] = a00 * c - a20 * s;
  out[1] = a01 * c - a21 * s;
  out[2] = a02 * c - a22 * s;
  out[3] = a03 * c - a23 * s;
  out[8] = a00 * s + a20 * c;
  out[9] = a01 * s + a21 * c;
  out[10] = a02 * s + a22 * c;
  out[11] = a03 * s + a23 * c;
  return out;
}

export function mat4RotateZ(m, rad, out = new Float32Array(16)) {
  const s = Math.sin(rad), c = Math.cos(rad);
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  if (out !== m) {
    out[8] = m[8]; out[9] = m[9]; out[10] = m[10]; out[11] = m[11];
    out[12] = m[12]; out[13] = m[13]; out[14] = m[14]; out[15] = m[15];
  }
  out[0] = a00 * c + a10 * s;
  out[1] = a01 * c + a11 * s;
  out[2] = a02 * c + a12 * s;
  out[3] = a03 * c + a13 * s;
  out[4] = a10 * c - a00 * s;
  out[5] = a11 * c - a01 * s;
  out[6] = a12 * c - a02 * s;
  out[7] = a13 * c - a03 * s;
  return out;
}

export function mat4Ortho(left, right, bottom, top, near, far, out = new Float32Array(16)) {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);
  out[0] = -2 * lr; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = -2 * bt; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = 2 * nf; out[11] = 0;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = (far + near) * nf;
  out[15] = 1;
  return out;
}

export function mat4Perspective(fovYRad, aspect, near, far, out = new Float32Array(16)) {
  const safeAspect = Math.max(1e-5, Number(aspect) || 1);
  const safeFov = clamp(Number(fovYRad) || (60 * DEG2RAD), 0.02, Math.PI - 0.02);
  const f = 1 / Math.tan(safeFov * 0.5);
  const nf = 1 / (near - far);

  out[0] = f / safeAspect; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
  out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
  return out;
}

export function mat4LookAt(eye, target, upHint = DEFAULT_UNIT_AXIS_Y, out = new Float32Array(16)) {
  const ex = eye[0], ey = eye[1], ez = eye[2];
  let zx = ex - target[0];
  let zy = ey - target[1];
  let zz = ez - target[2];
  let zLen = Math.hypot(zx, zy, zz);
  if (zLen < 1e-8) {
    zx = 0; zy = 0; zz = 1;
  } else {
    zx /= zLen; zy /= zLen; zz /= zLen;
  }

  let ux = upHint?.[0] ?? 0;
  let uy = upHint?.[1] ?? 1;
  let uz = upHint?.[2] ?? 0;
  let uLen = Math.hypot(ux, uy, uz);
  if (uLen < 1e-8) {
    ux = 0; uy = 1; uz = 0;
  } else {
    ux /= uLen; uy /= uLen; uz /= uLen;
  }

  // Collinearity pole fallback so cross(up, z) never becomes NaN
  const dotUZ = Math.abs(ux * zx + uy * zy + uz * zz);
  if (dotUZ > 0.999) {
    if (Math.abs(zz) > 0.99) {
      ux = 1; uy = 0; uz = 0;
    } else {
      ux = 0; uy = 0; uz = -1;
    }
  }

  let xx = uy * zz - uz * zy;
  let xy = uz * zx - ux * zz;
  let xz = ux * zy - uy * zx;
  const xLen = Math.hypot(xx, xy, xz);
  if (xLen < 1e-8) {
    xx = 1; xy = 0; xz = 0;
  } else {
    xx /= xLen; xy /= xLen; xz /= xLen;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * ex + xy * ey + xz * ez);
  out[13] = -(yx * ex + yy * ey + yz * ez);
  out[14] = -(zx * ex + zy * ey + zz * ez);
  out[15] = 1;
  return out;
}

export function transformPointMat4(m, p, out = [0, 0, 0]) {
  const px = p[0], py = p[1], pz = p[2];
  const x = m[0] * px + m[4] * py + m[8] * pz + m[12];
  const y = m[1] * px + m[5] * py + m[9] * pz + m[13];
  const z = m[2] * px + m[6] * py + m[10] * pz + m[14];
  const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
  if (Math.abs(w) > 1e-8 && w !== 1) {
    out[0] = x / w;
    out[1] = y / w;
    out[2] = z / w;
  } else {
    out[0] = x;
    out[1] = y;
    out[2] = z;
  }
  return out;
}

export function projectWorldToScreen(worldPos, viewProj, width, height) {
  const px = worldPos[0], py = worldPos[1], pz = worldPos[2];
  const cx = viewProj[0] * px + viewProj[4] * py + viewProj[8] * pz + viewProj[12];
  const cy = viewProj[1] * px + viewProj[5] * py + viewProj[9] * pz + viewProj[13];
  const cz = viewProj[2] * px + viewProj[6] * py + viewProj[10] * pz + viewProj[14];
  const cw = viewProj[3] * px + viewProj[7] * py + viewProj[11] * pz + viewProj[15];

  if (cw <= 1e-5 || !Number.isFinite(cw)) {
    return { x: NaN, y: NaN, ndcX: NaN, ndcY: NaN, ndcZ: NaN, inFront: false, visible: false };
  }
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  const ndcZ = cz / cw;
  const x = (ndcX * 0.5 + 0.5) * width;
  const y = (0.5 - ndcY * 0.5) * height;
  const visible = ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1 && ndcZ >= -1 && ndcZ <= 1;
  return { x, y, ndcX, ndcY, ndcZ, inFront: true, visible };
}

function isValidVec3(v) {
  return Array.isArray(v) && v.length >= 3 &&
    Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]) &&
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) > 1e-10;
}

function isFiniteVec3(v) {
  return Array.isArray(v) && v.length >= 3 &&
    Number.isFinite(Number(v[0])) && Number.isFinite(Number(v[1])) && Number.isFinite(Number(v[2])) &&
    v[0] !== null && v[1] !== null && v[2] !== null &&
    v[0] !== '' && v[1] !== '' && v[2] !== '';
}

export function buildAircraftBasisMatrix(pose, out = new Float32Array(16)) {
  let px = 0, py = 0, pz = 0;
  if (pose && isFiniteVec3(pose.webglPos)) {
    px = Number(pose.webglPos[0]);
    py = Number(pose.webglPos[1]);
    pz = Number(pose.webglPos[2]);
  } else if (pose) {
    const wp = aerospaceToWebgl(pose);
    px = wp[0]; py = wp[1]; pz = wp[2];
  }

  let bx0, bx1, bx2;
  let by0, by1, by2;
  let bz0, bz1, bz2;

  if (pose && isValidVec3(pose.forward)) {
    // +Z_local = -forward (aft)
    const fx = pose.forward[0], fy = pose.forward[1], fz = pose.forward[2];
    const fInv = 1 / Math.hypot(fx, fy, fz);
    bz0 = -fx * fInv; bz1 = -fy * fInv; bz2 = -fz * fInv;

    let resolved = false;

    if (isValidVec3(pose.upVec)) {
      const ux = pose.upVec[0], uy = pose.upVec[1], uz = pose.upVec[2];
      // bX = upVec x bZ
      bx0 = uy * bz2 - uz * bz1;
      bx1 = uz * bz0 - ux * bz2;
      bx2 = ux * bz1 - uy * bz0;
      const bxLen = Math.hypot(bx0, bx1, bx2);
      if (bxLen > 1e-6) {
        bx0 /= bxLen; bx1 /= bxLen; bx2 /= bxLen;
        // bY = bZ x bX
        by0 = bz1 * bx2 - bz2 * bx1;
        by1 = bz2 * bx0 - bz0 * bx2;
        by2 = bz0 * bx1 - bz1 * bx0;
        const byLen = Math.hypot(by0, by1, by2) || 1;
        by0 /= byLen; by1 /= byLen; by2 /= byLen;
        resolved = true;
      } else if (isValidVec3(pose.right)) {
        const rx = pose.right[0], ry = pose.right[1], rz = pose.right[2];
        // bY = bZ x right
        by0 = bz1 * rz - bz2 * ry;
        by1 = bz2 * rx - bz0 * rz;
        by2 = bz0 * ry - bz1 * rx;
        const byLen = Math.hypot(by0, by1, by2);
        if (byLen > 1e-6) {
          by0 /= byLen; by1 /= byLen; by2 /= byLen;
          // Re-orthogonalize bX = normalize(bY x bZ)
          bx0 = by1 * bz2 - by2 * bz1;
          bx1 = by2 * bz0 - by0 * bz2;
          bx2 = by0 * bz1 - by1 * bz0;
          const bxLen2 = Math.hypot(bx0, bx1, bx2) || 1;
          bx0 /= bxLen2; bx1 /= bxLen2; bx2 /= bxLen2;
          resolved = true;
        }
      }
    } else if (isValidVec3(pose.right)) {
      const rx = pose.right[0], ry = pose.right[1], rz = pose.right[2];
      // bY = bZ x right
      by0 = bz1 * rz - bz2 * ry;
      by1 = bz2 * rx - bz0 * rz;
      by2 = bz0 * ry - bz1 * rx;
      const byLen = Math.hypot(by0, by1, by2);
      if (byLen > 1e-6) {
        by0 /= byLen; by1 /= byLen; by2 /= byLen;
        // Re-orthogonalize bX = normalize(bY x bZ)
        bx0 = by1 * bz2 - by2 * bz1;
        bx1 = by2 * bz0 - by0 * bz2;
        bx2 = by0 * bz1 - by1 * bz0;
        const bxLen2 = Math.hypot(bx0, bx1, bx2) || 1;
        bx0 /= bxLen2; bx1 /= bxLen2; bx2 /= bxLen2;
        resolved = true;
      }
    }

    if (!resolved) {
      // Safe non-collinear world up fallback: [0,1,0], or [1,0,0] if |dot(bZ, [0,1,0])| > 0.99
      const sx = Math.abs(bz1) > 0.99 ? 1 : 0;
      const sy = Math.abs(bz1) > 0.99 ? 0 : 1;
      const sz = 0;
      bx0 = sy * bz2 - sz * bz1;
      bx1 = sz * bz0 - sx * bz2;
      bx2 = sx * bz1 - sy * bz0;
      const bxLen = Math.hypot(bx0, bx1, bx2) || 1;
      bx0 /= bxLen; bx1 /= bxLen; bx2 /= bxLen;

      by0 = bz1 * bx2 - bz2 * bx1;
      by1 = bz2 * bx0 - bz0 * bx2;
      by2 = bz0 * bx1 - bz1 * bx0;
      const byLen = Math.hypot(by0, by1, by2) || 1;
      by0 /= byLen; by1 /= byLen; by2 /= byLen;
    }
  } else {
    // Euler fallback: yaw (0=North/-Z, 90=East/+X), pitch (+=nose up), roll (+=right wing down)
    const psi = finiteOr(pose?.yawDeg, 0) * DEG2RAD;
    const theta = finiteOr(pose?.pitchDeg, 0) * DEG2RAD;
    const phi = finiteOr(pose?.rollDeg, 0) * DEG2RAD;

    const sp = Math.sin(psi), cp = Math.cos(psi);
    const st = Math.sin(theta), ct = Math.cos(theta);
    const sf = Math.sin(phi), cf = Math.cos(phi);

    const f0x = sp * ct, f0y = st, f0z = -cp * ct;
    const r0x = cp, r0y = 0, r0z = sp;
    const u0x = -sp * st, u0y = ct, u0z = cp * st;

    bx0 = r0x * cf - u0x * sf;
    bx1 = r0y * cf - u0y * sf;
    bx2 = r0z * cf - u0z * sf;

    by0 = r0x * sf + u0x * cf;
    by1 = r0y * sf + u0y * cf;
    by2 = r0z * sf + u0z * cf;

    bz0 = -f0x;
    bz1 = -f0y;
    bz2 = -f0z;
  }

  out[0] = bx0; out[1] = bx1; out[2] = bx2; out[3] = 0;
  out[4] = by0; out[5] = by1; out[6] = by2; out[7] = 0;
  out[8] = bz0; out[9] = bz1; out[10] = bz2; out[11] = 0;
  out[12] = px; out[13] = py; out[14] = pz; out[15] = 1;
  return out;
}

function mat3NormalFromMat4(m4, out9 = new Float32Array(9)) {
  const a00 = m4[0], a01 = m4[1], a02 = m4[2];
  const a10 = m4[4], a11 = m4[5], a12 = m4[6];
  const a20 = m4[8], a21 = m4[9], a22 = m4[10];

  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;

  let det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-10) {
    out9[0] = 1; out9[1] = 0; out9[2] = 0;
    out9[3] = 0; out9[4] = 1; out9[5] = 0;
    out9[6] = 0; out9[7] = 0; out9[8] = 1;
    return out9;
  }
  det = 1 / det;

  // Inverse-transpose of upper-left 3x3 (column-major)
  out9[0] = b01 * det;
  out9[1] = b11 * det;
  out9[2] = b21 * det;
  out9[3] = (-a22 * a01 + a02 * a21) * det;
  out9[4] = (a22 * a00 - a02 * a20) * det;
  out9[5] = (-a21 * a00 + a01 * a20) * det;
  out9[6] = (a12 * a01 - a02 * a11) * det;
  out9[7] = (-a12 * a00 + a02 * a10) * det;
  out9[8] = (a11 * a00 - a01 * a10) * det;
  return out9;
}

// ============================================================================
// Pure Kinematics, Camera & Scene Helper Functions (Exported for Unit Tests)
// ============================================================================

/**
 * Dynamic dihedral V-tail hinge transform in aircraft-local coordinates.
 * Places fin at root offset (±0.03, +0.02, +0.50), rotates ±dihedralDeg around Z,
 * shifts to hinge line z_fin = +0.035, rotates deflectionRad around fin-local +X,
 * and shifts back so the hinge line remains invariant under deflection.
 * Backward-compatible: 3rd argument accepts either dihedralDeg (number, default 45)
 * or an output Float32Array(16).
 */
export function getVTailHingeTransform(side, deflectionRad = 0, dihedralDegOrOut = VTAIL_GEOMETRY.dihedralDeg, maybeOut = null) {
  let dihedralDeg = VTAIL_GEOMETRY.dihedralDeg;
  let out = maybeOut;
  if (dihedralDegOrOut instanceof Float32Array || Array.isArray(dihedralDegOrOut)) {
    out = dihedralDegOrOut;
  } else if (dihedralDegOrOut !== undefined && dihedralDegOrOut !== null) {
    dihedralDeg = clamp(finiteOr(dihedralDegOrOut, VTAIL_GEOMETRY.dihedralDeg), 15, 75);
  }
  if (!out) {
    out = new Float32Array(16);
  }

  const isRight = side === 'right' || side === 'R' || side === 1;
  const rx = isRight ? VTAIL_GEOMETRY.tailRootOffset[0] : -VTAIL_GEOMETRY.tailRootOffset[0];
  const ry = VTAIL_GEOMETRY.tailRootOffset[1];
  const rz = VTAIL_GEOMETRY.tailRootOffset[2];
  const dihedralRad = (isRight ? 1 : -1) * dihedralDeg * DEG2RAD;
  const hz = VTAIL_GEOMETRY.tailHingeZLocal;

  mat4Identity(out);
  mat4Translate(out, [rx, ry, rz], out);
  mat4RotateZ(out, dihedralRad, out);
  mat4Translate(out, [0, 0, hz], out);
  mat4RotateX(out, finiteOr(deflectionRad, 0), out);
  mat4Translate(out, [0, 0, -hz], out);
  return out;
}

export function computeVTailSurfaceAnglesRad(surfaces) {
  // sim_physics.js uses physical trailing-edge-UP convention (+ = TE UP, [-1..1])
  // In aircraft local space (+Z aft, +Y dorsal up), Rx(+theta) tilts +Z down (-Y),
  // so positive TE-UP corresponds to negative Rx angle for all 4 surfaces.
  const la = clamp(Number(surfaces?.leftAileron) || 0, -1, 1);
  const ra = clamp(Number(surfaces?.rightAileron) || 0, -1, 1);
  const lt = clamp(Number(surfaces?.leftTaileron) || 0, -1, 1);
  const rt = clamp(Number(surfaces?.rightTaileron) || 0, -1, 1);

  return {
    leftAileronRad: cleanZero(-la * VTAIL_GEOMETRY.maxAileronRad),
    rightAileronRad: cleanZero(-ra * VTAIL_GEOMETRY.maxAileronRad),
    leftTaileronRad: cleanZero(-lt * VTAIL_GEOMETRY.maxTaileronRad),
    rightTaileronRad: cleanZero(-rt * VTAIL_GEOMETRY.maxTaileronRad),
  };
}

export function computeWindsockTransform(velocity, timeSeconds = 0) {
  const wv = velocity?.windVector;
  let flowX = 0;
  let flowZ = 1;
  let windSpeedMs = finiteOr(velocity?.windSpeedMs, NaN);
  const hasVec = Array.isArray(wv) && wv.length >= 2;
  const wn = hasVec ? finiteOr(wv[0], 0) : 0;
  const we = hasVec ? finiteOr(wv[1], 0) : 0;
  const mag = Math.hypot(wn, we);

  if (hasVec) {
    if (!Number.isFinite(windSpeedMs)) {
      windSpeedMs = mag;
    }
    if (mag > 0.05) {
      flowX = we / mag;
      flowZ = -wn / mag;
    }
  }

  if (!Number.isFinite(windSpeedMs)) {
    windSpeedMs = 0;
  }
  windSpeedMs = Math.max(0, windSpeedMs);

  const windDirDeg = finiteOr(velocity?.windDirDeg, NaN);
  if ((!hasVec || mag <= 0.05) && Number.isFinite(windDirDeg)) {
    // Matches sim_physics.js windDirDeg convention: vector TO direction (0=North, 90=East, 180=South)
    const toRad = windDirDeg * DEG2RAD;
    const flowN = Math.cos(toRad);
    const flowE = Math.sin(toRad);
    flowX = flowE;
    flowZ = -flowN;
  }

  const yawRad = cleanZero(Math.atan2(flowX, flowZ));
  const normWind = clamp(windSpeedMs / 10.0, 0, 1);
  const droopRad = lerp(1.22, 0.06, smoothstep(0, 1, normWind));
  const t = finiteOr(timeSeconds, 0);
  const freq = 4.5 + windSpeedMs * 0.6;
  const amp = 0.075 * normWind;
  const phase = Number.isFinite(t * freq) ? (t * freq) % (Math.PI * 2) : 0;

  const segmentAnglesRad = [
    droopRad + amp * Math.sin(phase),
    amp * Math.sin(phase - 1.15),
    amp * Math.sin(phase - 2.30),
    amp * Math.sin(phase - 3.45),
    amp * Math.sin(phase - 4.60),
  ];

  return {
    positionWebgl: [14, 0, 85],
    mastHeightM: 4.5,
    yawRad,
    droopRad,
    windSpeedMs,
    normWind,
    segmentAnglesRad,
  };
}

export function computePapiLights(pose, targetNorth = -82, targetEast = 0) {
  const n = finiteOr(pose?.north, -100);
  const e = finiteOr(pose?.east, 0);
  const u = Math.max(0, finiteOr(pose?.up, 0));
  const horiz = Math.max(1, Math.hypot(targetNorth - n, targetEast - e));
  const angleDeg = Math.atan2(u, horiz) * RAD2DEG;
  // Left-to-right PAPI units: high threshold outer to low threshold inner (true = WHITE, false = RED)
  return [
    angleDeg >= 4.3,
    angleDeg >= 3.8,
    angleDeg >= 3.1,
    angleDeg >= 2.6,
  ];
}

export function computeGroundShadowParams(pose, geom = null, groundY = 0) {
  let px = 0, py = 0, pz = 0;
  if (pose && isFiniteVec3(pose.webglPos)) {
    px = Number(pose.webglPos[0]);
    py = Number(pose.webglPos[1]);
    pz = Number(pose.webglPos[2]);
  } else if (pose) {
    const wp = aerospaceToWebgl(pose);
    px = wp[0]; py = wp[1]; pz = wp[2];
  }

  let headingRad = 0;
  if (pose && isValidVec3(pose.forward)) {
    const fx = pose.forward[0];
    const fz = pose.forward[2];
    if (Math.hypot(fx, fz) > 1e-4) {
      headingRad = cleanZero(Math.atan2(-fx, -fz));
    } else if (Number.isFinite(Number(pose.yawDeg))) {
      headingRad = cleanZero(-Number(pose.yawDeg) * DEG2RAD);
    }
  } else if (pose && Number.isFinite(Number(pose.yawDeg))) {
    headingRad = cleanZero(-Number(pose.yawDeg) * DEG2RAD);
  }

  const wingspanM = clamp(finiteOr(geom?.wingspanM, 1.4), 0.6, 5.0);
  const wingAreaM2 = clamp(finiteOr(geom?.wingAreaM2, 0.35), 0.1, 3.0);
  const spanScale = clamp(finiteOr(geom?.spanScale, wingspanM / 1.4), 0.4, 4.0);
  const meanChordM = wingAreaM2 / wingspanM;
  const chordScale = clamp(finiteOr(geom?.chordScale, meanChordM / 0.25), 0.3, 4.0);

  const gy = finiteOr(groundY, 0);
  const altAGL = Math.max(0, py - gy);
  const aglScale = clamp(1.0 + altAGL * 0.018, 1.0, 3.5);
  const scaleX = aglScale * spanScale;
  const scaleZ = aglScale * (0.6 + 0.4 * chordScale);
  const scale = scaleX;
  const blur = 0.03 + clamp(altAGL * 0.012, 0, 0.35);
  const alpha = clamp(0.62 * Math.exp(-altAGL / 42.0), 0.04, 0.62);

  return {
    positionWebgl: [px, gy + 0.03, pz],
    headingRad,
    altAGL,
    scale,
    scaleX,
    scaleZ,
    blur,
    alpha,
  };
}

export function computeGroundShadowMatrix(pose, outOrGeom = new Float32Array(16), maybeOut = null, groundY = 0) {
  let geom = null;
  let out = null;
  let gy = groundY;
  if (outOrGeom instanceof Float32Array || Array.isArray(outOrGeom)) {
    out = outOrGeom;
    if (typeof maybeOut === 'number') {
      gy = maybeOut;
    }
  } else {
    geom = outOrGeom || null;
    if (typeof maybeOut === 'number') {
      gy = maybeOut;
    } else {
      out = maybeOut;
    }
  }
  if (!out) {
    out = new Float32Array(16);
  }

  const p = computeGroundShadowParams(pose, geom, gy);
  mat4Identity(out);
  mat4Translate(out, p.positionWebgl, out);
  mat4RotateY(out, p.headingRad, out);
  mat4Scale(out, [p.scaleX, 1, p.scaleZ], out);
  return out;
}

export function computeLosFovDeg(distanceM) {
  const d = Math.max(1, Number(distanceM) || 1);
  const rawDeg = 2 * Math.atan(0.7 / (d * 0.048)) * RAD2DEG;
  return clamp(rawDeg, 8, 52);
}

const _camBasisScratch = new Float32Array(16);

export function hangarAvailable(s) {
  return s?.fc?.stateName === 'DISARMED' && s.status.onGround && s.status.onRunway && !s.status.crashed;
}

export function computeCameraPose(mode, simState, prevCamState = null, dtSeconds = 1 / 60, outState = null, wingspanM = 1.4, hangarAzimuthDeg = 20, reviewOpts = null, terrainOpts = null, closeFollow = false) {
  const groundAt = (x, z) => (typeof terrainOpts?.getTerrainHeight === 'function' ? finiteOr(terrainOpts.getTerrainHeight(x, z), 0) : 0);
  const isReview = Boolean(reviewOpts?.reviewMode);
  const safeMode = mode === CAMERA_MODES.LOS || mode === CAMERA_MODES.CHASE || mode === CAMERA_MODES.FPV ||
    (mode === CAMERA_MODES.HANGAR && hangarAvailable(simState)) ||
    (isReview && (mode === CAMERA_MODES.ORBIT || mode === CAMERA_MODES.FREE))
    ? mode
    : CAMERA_MODES.CHASE;
  const pose = simState?.pose;
  const m = buildAircraftBasisMatrix(pose, _camBasisScratch);

  const px = m[12], py = m[13], pz = m[14];
  const ux = m[4], uy = m[5], uz = m[6];
  const fx = -m[8], fy = -m[9], fz = -m[10];

  const dt = clamp(Number(dtSeconds) || 0, 0, 0.1);
  let snap = !prevCamState || !prevCamState.initialized || prevCamState.mode !== safeMode || dt === 0;
  if (!snap && Array.isArray(prevCamState.lastAircraftPos)) {
    const dx = px - prevCamState.lastAircraftPos[0];
    const dy = py - prevCamState.lastAircraftPos[1];
    const dz = pz - prevCamState.lastAircraftPos[2];
    if (Math.hypot(dx, dy, dz) > 25.0) {
      snap = true;
    }
  }

  const out = outState || {
    mode: safeMode,
    eye: [0, 0, 0],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fovDeg: 60,
    near: 0.15,
    far: 2500,
    distanceM: 0,
    initialized: true,
    lastAircraftPos: [0, 0, 0],
  };

  out.mode = safeMode;
  out.initialized = true;
  out.lastAircraftPos[0] = px;
  out.lastAircraftPos[1] = py;
  out.lastAircraftPos[2] = pz;

  if (safeMode === CAMERA_MODES.LOS) {
    const pad = terrainOpts?.takeoffPad;
    const hasPad = Boolean(pad && Number.isFinite(pad.x) && Number.isFinite(pad.z));
    const ex = hasPad ? pad.x + 14 : LOS_PILOT_POS.webglPos[0];
    const ez = hasPad ? pad.z : LOS_PILOT_POS.webglPos[2];
    const ey = hasPad ? groundAt(ex, ez) + 1.7 : LOS_PILOT_POS.webglPos[1];
    out.eye[0] = ex; out.eye[1] = ey; out.eye[2] = ez;

    const alphaTarget = snap ? 1 : (1 - Math.exp(-dt / 0.08));
    out.target[0] = snap ? px : lerp(prevCamState.target[0], px, alphaTarget);
    out.target[1] = snap ? py : lerp(prevCamState.target[1], py, alphaTarget);
    out.target[2] = snap ? pz : lerp(prevCamState.target[2], pz, alphaTarget);

    out.up[0] = 0; out.up[1] = 1; out.up[2] = 0;
    const distanceM = Math.hypot(px - ex, py - ey, pz - ez);
    const targetFov = computeLosFovDeg(distanceM);
    const alphaFov = snap ? 1 : (1 - Math.exp(-dt / 0.12));
    out.fovDeg = snap ? targetFov : lerp(prevCamState.fovDeg, targetFov, alphaFov);
    out.near = 0.5;
    out.far = 2500;
    out.distanceM = distanceM;
  } else if (safeMode === CAMERA_MODES.HANGAR) {
    const span = Math.max(1.2, wingspanM);
    const azimuth = hangarAzimuthDeg * DEG2RAD;
    const aft = span * Math.cos(azimuth), side = span * Math.sin(azimuth);
    out.eye[0] = px - fx * aft + m[0] * side;
    out.eye[1] = py + 0.78 * span;
    out.eye[2] = pz - fz * aft + m[2] * side;
    out.target[0] = px; out.target[1] = py; out.target[2] = pz;
    out.up[0] = 0; out.up[1] = 1; out.up[2] = 0;
    out.fovDeg = 48;
    out.near = 0.035;
    out.far = 2500;
    out.distanceM = Math.hypot(out.eye[0] - px, out.eye[1] - py, out.eye[2] - pz);
  } else if (safeMode === CAMERA_MODES.ORBIT) {
    const yawRad = finiteOr(reviewOpts?.yawDeg, 35) * DEG2RAD;
    const pitchRad = clamp(finiteOr(reviewOpts?.pitchDeg, 22), -5, 82) * DEG2RAD;
    const dist = clamp(finiteOr(reviewOpts?.distanceM, Math.max(3.6, wingspanM * 3.0)), 1.6, 80);
    const ch = Math.cos(pitchRad);
    const ex = px + dist * ch * Math.sin(yawRad);
    const ez = pz + dist * ch * Math.cos(yawRad);
    out.eye[0] = ex;
    out.eye[1] = Math.max(groundAt(ex, ez) + 0.35, py + dist * Math.sin(pitchRad));
    out.eye[2] = ez;
    out.target[0] = px; out.target[1] = py; out.target[2] = pz;
    out.up[0] = 0; out.up[1] = 1; out.up[2] = 0;
    out.fovDeg = clamp(finiteOr(reviewOpts?.fovDeg, 52), 20, 90);
    out.near = 0.08;
    out.far = 2500;
    out.distanceM = Math.hypot(out.eye[0] - px, out.eye[1] - py, out.eye[2] - pz);
  } else if (safeMode === CAMERA_MODES.FREE) {
    const ox = finiteOr(reviewOpts?.offsetEast, 6.0);
    const oy = finiteOr(reviewOpts?.offsetUp, 3.0);
    const oz = finiteOr(reviewOpts?.offsetNorth, -6.0);
    const ex = px + ox;
    const ez = pz - oz;
    out.eye[0] = ex;
    out.eye[1] = Math.max(groundAt(ex, ez) + 0.4, py + oy);
    out.eye[2] = ez;
    out.target[0] = px; out.target[1] = py; out.target[2] = pz;
    out.up[0] = 0; out.up[1] = 1; out.up[2] = 0;
    out.fovDeg = clamp(finiteOr(reviewOpts?.fovDeg, 58), 20, 95);
    out.near = 0.1;
    out.far = 2500;
    out.distanceM = Math.hypot(out.eye[0] - px, out.eye[1] - py, out.eye[2] - pz);
  } else if (safeMode === CAMERA_MODES.CHASE) {
    let wux = lerp(0, ux, 0.25);
    let wuy = lerp(1, uy, 0.25);
    let wuz = lerp(0, uz, 0.25);
    if (Math.abs(fy) > 0.96) {
      wux = 0; wuy = 0; wuz = -1;
    }
    const wuLen = Math.hypot(wux, wuy, wuz) || 1;
    wux /= wuLen; wuy /= wuLen; wuz /= wuLen;

    // Presentation view tracks the interpolated aircraft directly, so the
    // aircraft stays the same size as airspeed or frame rate changes.
    const behind = closeFollow ? Math.max(3.4, wingspanM * 1.8) : 4.2;
    const desEyeX = px - fx * behind + wux * 1.15;
    const desEyeZ = pz - fz * behind + wuz * 1.15;
    const desEyeY = Math.max(groundAt(desEyeX, desEyeZ) + 0.45, py - fy * behind + wuy * 1.15);

    const desTgtX = closeFollow ? px : px + fx * 1.8;
    const desTgtY = closeFollow ? py - 0.12 : py + fy * 1.8 + 0.25;
    const desTgtZ = closeFollow ? pz : pz + fz * 1.8;
    if (closeFollow) snap = true;

    const aEye = snap ? 1 : (1 - Math.exp(-dt / 0.14));
    const aTgt = snap ? 1 : (1 - Math.exp(-dt / 0.07));
    const aUp = snap ? 1 : (1 - Math.exp(-dt / 0.16));

    const eyeX = snap ? desEyeX : lerp(prevCamState.eye[0], desEyeX, aEye);
    const eyeZ = snap ? desEyeZ : lerp(prevCamState.eye[2], desEyeZ, aEye);
    out.eye[0] = eyeX;
    out.eye[1] = Math.max(groundAt(eyeX, eyeZ) + 0.45, snap ? desEyeY : lerp(prevCamState.eye[1], desEyeY, aEye));
    out.eye[2] = eyeZ;

    out.target[0] = snap ? desTgtX : lerp(prevCamState.target[0], desTgtX, aTgt);
    out.target[1] = snap ? desTgtY : lerp(prevCamState.target[1], desTgtY, aTgt);
    out.target[2] = snap ? desTgtZ : lerp(prevCamState.target[2], desTgtZ, aTgt);

    let nx = snap ? wux : lerp(prevCamState.up[0], wux, aUp);
    let ny = snap ? wuy : lerp(prevCamState.up[1], wuy, aUp);
    let nz = snap ? wuz : lerp(prevCamState.up[2], wuz, aUp);
    const nLen = Math.hypot(nx, ny, nz) || 1;
    out.up[0] = nx / nLen; out.up[1] = ny / nLen; out.up[2] = nz / nLen;

    out.fovDeg = closeFollow ? 48 : 60;
    out.near = 0.15;
    out.far = 2500;
    out.distanceM = Math.hypot(out.eye[0] - px, out.eye[1] - py, out.eye[2] - pz);
  } else {
    // FPV / Cockpit view
    const ex = px + fx * 0.55 + ux * 0.12;
    const ey = py + fy * 0.55 + uy * 0.12;
    const ez = pz + fz * 0.55 + uz * 0.12;

    out.eye[0] = ex; out.eye[1] = ey; out.eye[2] = ez;
    out.target[0] = ex + fx * 50.0;
    out.target[1] = ey + fy * 50.0;
    out.target[2] = ez + fz * 50.0;
    out.up[0] = ux; out.up[1] = uy; out.up[2] = uz;

    out.fovDeg = 72;
    out.near = 0.15;
    out.far = 2500;
    out.distanceM = Math.hypot(ex - px, ey - py, ez - pz);
  }

  return out;
}

export function wrapDeg360(deg) {
  const v = finiteOr(deg, 0) % 360;
  return v < 0 ? v + 360 : v;
}

export function wrapSignedDeg180(deg) {
  return (((finiteOr(deg, 0) + 180) % 360) + 360) % 360 - 180;
}

export function computeHudTelemetryModel(simState, scenarioObjects = null, cameraInfo = null, uiOptions = null, out = null) {
  const pose = simState?.pose || {};
  const vel = simState?.velocity || {};
  const surf = simState?.surfaces || {};
  const fc = simState?.fc || {};
  const status = simState?.status || {};

  const north = finiteOr(pose.north, 0);
  const east = finiteOr(pose.east, 0);
  const up = finiteOr(pose.up, 0);
  const yawDeg = wrapDeg360(pose.yawDeg);
  const pitchDeg = finiteOr(pose.pitchDeg, 0);
  const rollDeg = finiteOr(pose.rollDeg, 0);

  const airspeedMs = Math.max(0, finiteOr(vel.airspeedMs, 0));
  const airspeedKmh = finiteOr(vel.airspeedKmh, airspeedMs * 3.6);
  const verticalSpeedMs = finiteOr(vel.verticalSpeedMs, 0);
  const aoaDeg = finiteOr(vel.aoaDeg, 0);
  const windSpeedMs = Math.max(0, finiteOr(vel.windSpeedMs, 0));
  const windDirDeg = wrapDeg360(vel.windDirDeg);
  const throttlePct = Math.round(clamp(finiteOr(surf.throttle, 0), 0, 1) * 100);

  const stallAlphaDeg = finiteOr(status.stallAlphaDeg, 15);
  const stalled = Boolean(status.stalled);
  const lowSpeed = !status.onGround && simState?.performance?.stallMarginMs < 2;
  const altAglM = Math.max(0, finiteOr(pose.agl, up));

  // Active navigation target: scenarioObjects.targetPoint, RTE takeoffPad, or runway threshold { north: -120, east: 0, up: 0 }
  const tp = scenarioObjects?.targetPoint;
  const hasScenarioTarget = Boolean(tp && isFiniteVec3([tp.north, tp.east, 0]));
  const pad = uiOptions?.takeoffPad;
  const hasPadTarget = Boolean(!hasScenarioTarget && pad && Number.isFinite(pad.x) && Number.isFinite(pad.z));
  const tgtNorth = hasScenarioTarget ? Number(tp.north) : (hasPadTarget ? -pad.z : RUNWAY_SPEC.thresholdNorth);
  const tgtEast = hasScenarioTarget ? Number(tp.east) : (hasPadTarget ? pad.x : 0);
  const tgtUp = hasScenarioTarget ? finiteOr(tp.up, 0) : (hasPadTarget ? finiteOr(pad.y, 0) : 0);

  const dN = tgtNorth - north;
  const dE = tgtEast - east;
  const dU = tgtUp - up;
  const targetBearingDeg = wrapDeg360(Math.atan2(dE, dN) * RAD2DEG);
  const targetRelBearingDeg = wrapSignedDeg180(targetBearingDeg - yawDeg);
  const targetDistanceM = finiteOr(Math.hypot(dN, dE, dU), 0);
  const targetLabel = hasScenarioTarget ? 'HEDEF' : 'PİST';

  const mode = cameraInfo?.mode || CAMERA_MODES.CHASE;
  const rawFov = finiteOr(cameraInfo?.fovDeg, 60);
  const fovDeg = rawFov > 0 ? rawFov : 60;
  const distanceM = finiteOr(cameraInfo?.distanceM, 0);
  const headingTowardPilot = Boolean(status.headingTowardPilot);

  const showStallOverlay = uiOptions?.showStallOverlay !== false;
  const stallWarn = evaluateStallWarning(simState, { scenarioId: uiOptions?.scenarioId });
  const stallWarningText = stallWarn.active && showStallOverlay ? stallWarn.hudText : '';
  const reverseCueText = mode === CAMERA_MODES.LOS && headingTowardPilot
    ? '⇄ TERS GELİŞ (Uçak Size Doğru)'
    : '';

  const m = out || {};
  m.airspeedMs = airspeedMs;
  m.airspeedKmh = airspeedKmh;
  m.altitudeAglM = altAglM;
  m.verticalSpeedMs = verticalSpeedMs;
  m.aoaDeg = aoaDeg;
  m.sideslipDeg = finiteOr(vel.sideslipDeg, 0);
  m.flightPathPitchDeg = finiteOr(vel.flightPathPitchDeg, pitchDeg);
  m.flightPathDriftDeg = finiteOr(vel.flightPathDriftDeg, 0);
  m.headwindMs = finiteOr(vel.headwindMs, 0);
  m.crosswindMs = finiteOr(vel.crosswindMs, 0);
  m.stallProximity = clamp(finiteOr(vel.stallProximity, 0), 0, 1);
  m.rollDeg = rollDeg;
  m.pitchDeg = pitchDeg;
  m.yawDeg = yawDeg;
  m.windSpeedMs = windSpeedMs;
  m.windDirDeg = windDirDeg;
  m.throttlePct = throttlePct;
  m.stalled = stalled;
  m.stallAlphaDeg = stallAlphaDeg;
  m.stallSpeed1gMs = finiteOr(status.stallSpeed1gMs, 14.64);
  m.lowSpeed = lowSpeed;
  m.stallWarningText = stallWarningText;
  m.stallDirection = stallWarn.direction;
  m.stallThrustAvailable = stallWarn.thrustAvailable;
  m.stallWarningKind = stallWarn.kind;
  m.targetBearingDeg = targetBearingDeg;
  m.targetRelBearingDeg = targetRelBearingDeg;
  m.targetDistanceM = targetDistanceM;
  m.targetLabel = targetLabel;
  m.headingTowardPilot = headingTowardPilot;
  m.reverseCueText = reverseCueText;
  m.fcStateName = fc.stateName || (fc.armed ? 'ARMED' : 'DISARMED');
  m.fcModeName = fc.modeName || 'MANUAL';
  m.armed = Boolean(fc.armed);
  m.failsafe = Boolean(fc.failsafe || fc.lostComms || fc.state === 10);
  m.inGroundEffect = Boolean(status.inGroundEffect);
  m.onGround = Boolean(status.onGround);
  m.crashed = Boolean(status.crashed);
  m.cameraMode = mode;
  m.fovDeg = fovDeg;
  m.distanceM = distanceM;
  m.bannerText = uiOptions?.bannerText || '';

  const dmg = simState?.damage;
  let damageWarningText = '';
  let damageSeverity = '';
  if (dmg && !m.crashed) {
    const tL = finiteOr(dmg.escTempL, 15);
    const tR = finiteOr(dmg.escTempR, 15);
    const maxEscT = Math.round(Math.max(tL, simState?.propulsion?.motorCount === 2 ? tR : tL));
    const stL = dmg.escStateL || 'ok';
    const stR = dmg.escStateR || 'ok';
    const hasBatteryDepleted = dmg.battery === 'depleted';
    const hasBatteryLow = dmg.battery === 'low';
    const hasBatteryWarn = dmg.battery === 'warn';
    const hasWingBroken = dmg.wingL === 'broken' || dmg.wingR === 'broken';
    const hasEscBurned = stL === 'burned' || stR === 'burned';
    const hasEscCut = stL === 'thermal_cut' || stR === 'thermal_cut';
    const hasPropStrike = dmg.motorL === 'prop_strike' || dmg.motorR === 'prop_strike';
    const hasGearCollapsed = dmg.gear === 'collapsed';
    const hasEscThrottle = stL === 'throttling' || stR === 'throttling';
    const hasWingScraped = dmg.wingL === 'scraped' || dmg.wingR === 'scraped';
    const hasEscBurst = stL === 'burst' || stR === 'burst';

    if (hasWingBroken) {
      damageWarningText = 'KANAT HASARI — KONTROL KISITLI';
      damageSeverity = 'crit';
    } else if (hasBatteryDepleted) {
      damageWarningText = 'BATARYA BİTTİ (%0) — MOTOR KESİLDİ (SÜZÜLÜŞ)';
      damageSeverity = 'crit';
    } else if (hasBatteryLow) {
      damageWarningText = 'KRİTİK BATARYA (LVC) — GÜÇ KISILIYOR';
      damageSeverity = 'crit';
    } else if (hasEscBurned) {
      damageWarningText = 'ESC YANDI — MOTOR KESİNTİSİ!';
      damageSeverity = 'crit';
    } else if (hasEscCut) {
      damageWarningText = `ESC TERMAL KESME (${maxEscT}°C) — SOĞUMA BEKLENİYOR`;
      damageSeverity = 'crit';
    } else if (hasPropStrike) {
      damageWarningText = 'MOTOR / PERVANE HASARI — İTKİ KAYBI';
      damageSeverity = 'crit';
    } else if (hasGearCollapsed) {
      damageWarningText = 'İNİŞ TAKIMI KIRIK — GÖVDE İNİŞİ';
      damageSeverity = 'crit';
    } else if (hasEscThrottle) {
      damageWarningText = `ESC AŞIRI ISINMA (${maxEscT}°C) — GÜÇ KISILIYOR`;
      damageSeverity = 'crit';
    } else if (hasWingScraped) {
      damageWarningText = 'KANAT UCU SÜRTMESİ — HAFİF HASAR';
      damageSeverity = 'warn';
    } else if (hasBatteryWarn) {
      damageWarningText = 'DÜŞÜK BATARYA — İNİŞE GEÇİN';
      damageSeverity = 'warn';
    } else if (hasEscBurst) {
      damageWarningText = `ESC BURST (${maxEscT}°C) — TOLERE EDİLİYOR`;
      damageSeverity = 'warn';
    }
  }
  m.damageWarningText = damageWarningText;
  m.damageSeverity = damageSeverity;
  return m;
}

export function computeLockHudModel(lockInfo, targetUav = null, viewProj = null, width = 1280, height = 720) {
  const w = Math.max(1, finiteOr(width, 1280));
  const h = Math.max(1, finiteOr(height, 720));
  const cx = w * 0.5;
  const cy = h * 0.5;
  const boxW = clamp(w * 0.30, Math.min(120, w - 24), 320);
  const boxH = clamp(h * 0.30, Math.min(96, h - 24), 240);
  const lockBox = {
    x: cx - boxW * 0.5,
    y: cy - boxH * 0.5,
    w: boxW,
    h: boxH,
    cx,
    cy,
  };

  if (!lockInfo || !lockInfo.active) {
    return {
      active: false,
      inBox: false,
      locked: false,
      progressS: 0,
      requiredS: 4.0,
      progressRatio: 0,
      distanceM: 0,
      boxColor: '#38bdf8',
      statusLabel: '',
      lockBox,
      targetIndicator: null,
    };
  }

  const requiredS = Math.max(0.1, finiteOr(lockInfo.requiredS, 4.0));
  const progressS = clamp(finiteOr(lockInfo.progressS, 0), 0, requiredS);
  const progressRatio = clamp(progressS / requiredS, 0, 1);
  const locked = Boolean(lockInfo.locked || progressRatio >= 1);
  const inBox = Boolean(lockInfo.inBox || locked);
  const boxColor = locked ? '#4ade80' : inBox ? '#facc15' : '#38bdf8';
  const statusLabel = locked
    ? 'KİLİTLENDİ ✓'
    : `KİLİTLENİYOR ${progressS.toFixed(1)} / ${requiredS.toFixed(1)} s`;

  const distanceM = Math.max(0, finiteOr(lockInfo.distanceM, 0));

  let targetIndicator = null;
  const pad = 22;
  const hasExplicitX = lockInfo.targetScreenX !== null && lockInfo.targetScreenX !== undefined &&
    lockInfo.targetScreenX !== '' && Number.isFinite(Number(lockInfo.targetScreenX));
  const hasExplicitY = lockInfo.targetScreenY !== null && lockInfo.targetScreenY !== undefined &&
    lockInfo.targetScreenY !== '' && Number.isFinite(Number(lockInfo.targetScreenY));

  if (hasExplicitX && hasExplicitY) {
    const rawX = Number(lockInfo.targetScreenX);
    const rawY = Number(lockInfo.targetScreenY);
    const onScreen = rawX >= 0 && rawX <= w && rawY >= 0 && rawY <= h;
    targetIndicator = {
      x: rawX,
      y: rawY,
      drawX: clamp(rawX, pad, Math.max(pad, w - pad)),
      drawY: clamp(rawY, pad, Math.max(pad, h - pad)),
      onScreen,
      offScreen: !onScreen,
      inFront: true,
      arrowAngleRad: Math.atan2(rawY - cy, rawX - cx),
    };
  } else if (targetUav && viewProj && viewProj.length >= 16) {
    let worldPos = null;
    if (isFiniteVec3(targetUav.webglPos)) {
      worldPos = [Number(targetUav.webglPos[0]), Number(targetUav.webglPos[1]), Number(targetUav.webglPos[2])];
    } else if (isFiniteVec3([targetUav.north, targetUav.east, targetUav.up ?? 0])) {
      worldPos = aerospaceToWebgl(targetUav);
    }

    if (worldPos) {
      const proj = projectWorldToScreen(worldPos, viewProj, w, h);
      if (proj.inFront) {
        const onScreen = proj.x >= 0 && proj.x <= w && proj.y >= 0 && proj.y <= h;
        targetIndicator = {
          x: proj.x,
          y: proj.y,
          drawX: clamp(proj.x, pad, Math.max(pad, w - pad)),
          drawY: clamp(proj.y, pad, Math.max(pad, h - pad)),
          onScreen,
          offScreen: !onScreen,
          inFront: true,
          arrowAngleRad: Math.atan2(proj.y - cy, proj.x - cx),
        };
      } else {
        // Behind camera: project direction onto viewport edge
        const px = worldPos[0], py = worldPos[1], pz = worldPos[2];
        const clipX = viewProj[0] * px + viewProj[4] * py + viewProj[8] * pz + viewProj[12];
        const clipY = viewProj[1] * px + viewProj[5] * py + viewProj[9] * pz + viewProj[13];
        const dirX = clipX;
        const dirY = -clipY;
        const ang = (Math.abs(dirX) + Math.abs(dirY)) > 1e-6 ? Math.atan2(dirY, dirX) : Math.PI * 0.5;
        const halfW = Math.max(1, cx - pad);
        const halfH = Math.max(1, cy - pad);
        const cosA = Math.cos(ang), sinA = Math.sin(ang);
        const tEdge = Math.min(
          Math.abs(cosA) > 1e-5 ? halfW / Math.abs(cosA) : 1e6,
          Math.abs(sinA) > 1e-5 ? halfH / Math.abs(sinA) : 1e6
        );
        const edgeX = clamp(cx + cosA * tEdge, pad, Math.max(pad, w - pad));
        const edgeY = clamp(cy + sinA * tEdge, pad, Math.max(pad, h - pad));
        targetIndicator = {
          x: edgeX,
          y: edgeY,
          drawX: edgeX,
          drawY: edgeY,
          onScreen: false,
          offScreen: true,
          inFront: false,
          arrowAngleRad: ang,
        };
      }
    }
  }

  return {
    active: true,
    inBox,
    locked,
    progressS,
    requiredS,
    progressRatio,
    distanceM,
    boxColor,
    statusLabel,
    lockBox,
    targetIndicator,
  };
}

// ============================================================================
// Procedural Mesh Builders (Static Vertex Buffers, Zero Runtime Allocations)
// ============================================================================

function createMeshBuilder() {
  return { pos: [], norm: [], col: [], uv: [], idx: [], vCount: 0 };
}

function pushVertex(b, px, py, pz, nx, ny, nz, r, g, bl, u = 0, v = 0) {
  b.pos.push(px, py, pz);
  b.norm.push(nx, ny, nz);
  b.col.push(r, g, bl);
  b.uv.push(u, v);
  return b.vCount++;
}

function pushQuad(b, p0, p1, p2, p3, r, g, bl, uv0 = [0, 0], uv1 = [1, 0], uv2 = [1, 1], uv3 = [0, 1]) {
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len; ny /= len; nz /= len;

  const i0 = pushVertex(b, p0[0], p0[1], p0[2], nx, ny, nz, r, g, bl, uv0[0], uv0[1]);
  const i1 = pushVertex(b, p1[0], p1[1], p1[2], nx, ny, nz, r, g, bl, uv1[0], uv1[1]);
  const i2 = pushVertex(b, p2[0], p2[1], p2[2], nx, ny, nz, r, g, bl, uv2[0], uv2[1]);
  const i3 = pushVertex(b, p3[0], p3[1], p3[2], nx, ny, nz, r, g, bl, uv3[0], uv3[1]);
  b.idx.push(i0, i1, i2, i0, i2, i3);
}

function pushBox(b, cx, cy, cz, hx, hy, hz, colTop, colSide = colTop, colBottom = colTop) {
  const x0 = cx - hx, x1 = cx + hx;
  const y0 = cy - hy, y1 = cy + hy;
  const z0 = cz - hz, z1 = cz + hz;
  // +Y top
  pushQuad(b, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], colTop[0], colTop[1], colTop[2]);
  // -Y bottom
  pushQuad(b, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], colBottom[0], colBottom[1], colBottom[2]);
  // +Z aft/front
  pushQuad(b, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], colSide[0], colSide[1], colSide[2]);
  // -Z forward
  pushQuad(b, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], colSide[0], colSide[1], colSide[2]);
  // +X right
  pushQuad(b, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], colSide[0], colSide[1], colSide[2]);
  // -X left
  pushQuad(b, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], colSide[0], colSide[1], colSide[2]);
}

function pushFrustumZ(b, z0, r0, z1, r1, segs, col0, col1 = col0, cap0 = true, cap1 = true) {
  const ring0 = [];
  const ring1 = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    ring0.push([ca * r0, sa * r0, z0, ca, sa]);
    ring1.push([ca * r1, sa * r1, z1, ca, sa]);
  }
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const a0 = ring0[i], a1 = ring0[j], b1 = ring1[j], b0 = ring1[i];
    const i0 = pushVertex(b, a0[0], a0[1], a0[2], a0[3], a0[4], 0, col0[0], col0[1], col0[2]);
    const i1 = pushVertex(b, a1[0], a1[1], a1[2], a1[3], a1[4], 0, col0[0], col0[1], col0[2]);
    const i2 = pushVertex(b, b1[0], b1[1], b1[2], b1[3], b1[4], 0, col1[0], col1[1], col1[2]);
    const i3 = pushVertex(b, b0[0], b0[1], b0[2], b0[3], b0[4], 0, col1[0], col1[1], col1[2]);
    b.idx.push(i0, i1, i2, i0, i2, i3);
  }
  if (cap0 && r0 > 1e-4) {
    const cIdx = pushVertex(b, 0, 0, z0, 0, 0, -1, col0[0], col0[1], col0[2]);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const v0 = pushVertex(b, ring0[j][0], ring0[j][1], z0, 0, 0, -1, col0[0], col0[1], col0[2]);
      const v1 = pushVertex(b, ring0[i][0], ring0[i][1], z0, 0, 0, -1, col0[0], col0[1], col0[2]);
      b.idx.push(cIdx, v0, v1);
    }
  }
  if (cap1 && r1 > 1e-4) {
    const cIdx = pushVertex(b, 0, 0, z1, 0, 0, 1, col1[0], col1[1], col1[2]);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const v0 = pushVertex(b, ring1[i][0], ring1[i][1], z1, 0, 0, 1, col1[0], col1[1], col1[2]);
      const v1 = pushVertex(b, ring1[j][0], ring1[j][1], z1, 0, 0, 1, col1[0], col1[1], col1[2]);
      b.idx.push(cIdx, v0, v1);
    }
  }
}

function pushSphere(b, cx, cy, cz, r, latSegs, lonSegs, col) {
  const start = b.vCount;
  for (let lat = 0; lat <= latSegs; lat++) {
    const v = lat / latSegs;
    const phi = v * Math.PI;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let lon = 0; lon <= lonSegs; lon++) {
      const u = lon / lonSegs;
      const theta = u * Math.PI * 2;
      const nx = sp * Math.cos(theta);
      const ny = cp;
      const nz = sp * Math.sin(theta);
      pushVertex(b, cx + r * nx, cy + r * ny, cz + r * nz, nx, ny, nz, col[0], col[1], col[2], u, v);
    }
  }
  const stride = lonSegs + 1;
  for (let lat = 0; lat < latSegs; lat++) {
    for (let lon = 0; lon < lonSegs; lon++) {
      const a = start + lat * stride + lon;
      const c = a + stride;
      b.idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
}

function pushConeY(b, cx, cy0, cy1, cz, r0, r1, segs, colBot, colTop = colBot) {
  const ring0 = [];
  const ring1 = [];
  const dy = cy1 - cy0;
  const dr = r0 - r1;
  const nyTilt = dr / Math.max(1e-4, Math.hypot(dy, dr));
  const horizTilt = Math.sqrt(Math.max(0, 1 - nyTilt * nyTilt));
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    ring0.push([cx + ca * r0, cy0, cz + sa * r0, ca * horizTilt, nyTilt, sa * horizTilt]);
    ring1.push([cx + ca * r1, cy1, cz + sa * r1, ca * horizTilt, nyTilt, sa * horizTilt]);
  }
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const a0 = ring0[i], a1 = ring0[j], b1 = ring1[j], b0 = ring1[i];
    const i0 = pushVertex(b, a0[0], a0[1], a0[2], a0[3], a0[4], a0[5], colBot[0], colBot[1], colBot[2]);
    const i1 = pushVertex(b, a1[0], a1[1], a1[2], a1[3], a1[4], a1[5], colBot[0], colBot[1], colBot[2]);
    const i2 = pushVertex(b, b1[0], b1[1], b1[2], b1[3], b1[4], b1[5], colTop[0], colTop[1], colTop[2]);
    const i3 = pushVertex(b, b0[0], b0[1], b0[2], b0[3], b0[4], b0[5], colTop[0], colTop[1], colTop[2]);
    b.idx.push(i0, i1, i2, i0, i2, i3);
  }
  if (r0 > 1e-4) {
    const cIdx = pushVertex(b, cx, cy0, cz, 0, -1, 0, colBot[0], colBot[1], colBot[2]);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const v0 = pushVertex(b, ring0[j][0], cy0, ring0[j][2], 0, -1, 0, colBot[0], colBot[1], colBot[2]);
      const v1 = pushVertex(b, ring0[i][0], cy0, ring0[i][2], 0, -1, 0, colBot[0], colBot[1], colBot[2]);
      b.idx.push(cIdx, v0, v1);
    }
  }
  if (r1 > 1e-4) {
    const cIdx = pushVertex(b, cx, cy1, cz, 0, 1, 0, colTop[0], colTop[1], colTop[2]);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const v0 = pushVertex(b, ring1[i][0], cy1, ring1[i][2], 0, 1, 0, colTop[0], colTop[1], colTop[2]);
      const v1 = pushVertex(b, ring1[j][0], cy1, ring1[j][2], 0, 1, 0, colTop[0], colTop[1], colTop[2]);
      b.idx.push(cIdx, v0, v1);
    }
  }
}

function buildSkyDomeData() {
  const b = createMeshBuilder();
  const latSegs = 20, lonSegs = 28, R = 1600;
  for (let lat = 0; lat <= latSegs; lat++) {
    const phi = (lat / latSegs) * Math.PI;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let lon = 0; lon <= lonSegs; lon++) {
      const theta = (lon / lonSegs) * Math.PI * 2;
      const x = R * sp * Math.cos(theta);
      const y = R * cp;
      const z = R * sp * Math.sin(theta);
      pushVertex(b, x, y, z, 0, 1, 0, 1, 1, 1);
    }
  }
  const stride = lonSegs + 1;
  for (let lat = 0; lat < latSegs; lat++) {
    for (let lon = 0; lon < lonSegs; lon++) {
      const a = lat * stride + lon;
      const c = a + stride;
      // Inside-facing winding
      b.idx.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
  return b;
}

function buildGroundQuadData() {
  const b = createMeshBuilder();
  const N = 16, half = 2400;
  for (let iz = 0; iz <= N; iz++) {
    const z = -half + (iz / N) * (half * 2);
    for (let ix = 0; ix <= N; ix++) {
      const x = -half + (ix / N) * (half * 2);
      pushVertex(b, x, 0, z, 0, 1, 0, 1, 1, 1);
    }
  }
  const stride = N + 1;
  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      const a = iz * stride + ix;
      const c = a + stride;
      b.idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  return b;
}

function buildUnitShadowQuadData() {
  const b = createMeshBuilder();
  pushQuad(b, [-1, 0, 1], [1, 0, 1], [1, 0, -1], [-1, 0, -1], 1, 1, 1);
  return b;
}

function buildFullscreenTriData() {
  const b = createMeshBuilder();
  pushVertex(b, -1, -1, 0, 0, 0, 1, 1, 1, 1, 0, 0);
  pushVertex(b,  3, -1, 0, 0, 0, 1, 1, 1, 1, 2, 0);
  pushVertex(b, -1,  3, 0, 0, 0, 1, 1, 1, 1, 0, 2);
  b.idx.push(0, 1, 2);
  return b;
}

function _pondPointAt(ang, u, spec = WATER_POND_SPEC) {
  const wobble = 1.0 + 0.07 * Math.sin(2 * ang + 0.6) + 0.05 * Math.cos(3 * ang - 0.9) + 0.03 * Math.sin(5 * ang + 1.4);
  const r = u * wobble;
  return [
    spec.centerX + Math.cos(ang) * spec.radiusX * r,
    spec.centerZ + Math.sin(ang) * spec.radiusZ * r,
  ];
}

function _pondBasinY(u, spec = WATER_POND_SPEC) {
  if (u <= 1.0) {
    return -spec.maxDepthM * Math.pow(Math.max(0, 1.0 - u * u), 1.35);
  }
  return -0.025 * Math.min(1.0, (u - 1.0) / 0.025);
}

function buildPondBasinData(spec = WATER_POND_SPEC) {
  const b = createMeshBuilder();
  const segA = 56;
  const segR = 20;
  const uMax = 1.025;
  const rows = [];
  for (let ir = 0; ir <= segR; ir++) {
    const u = (ir / segR) * uMax;
    const row = [];
    for (let ia = 0; ia <= segA; ia++) {
      const ang = (ia / segA) * Math.PI * 2;
      const [x, z] = _pondPointAt(ang, u, spec);
      const y = _pondBasinY(u, spec);
      const eps = 0.25;
      const yXp = -computePondDepthM(x + eps, z, spec);
      const yXm = -computePondDepthM(x - eps, z, spec);
      const yZp = -computePondDepthM(x, z + eps, spec);
      const yZm = -computePondDepthM(x, z - eps, spec);
      let nx = -(yXp - yXm) / (2 * eps);
      let ny = 1.0;
      let nz = -(yZp - yZm) / (2 * eps);
      const nLen = Math.hypot(nx, ny, nz) || 1.0;
      nx /= nLen; ny /= nLen; nz /= nLen;
      const tDepth = clamp(-y / Math.max(0.1, spec.maxDepthM), 0, 1);
      const cr = lerp(0.66, 0.38, tDepth);
      const cg = lerp(0.59, 0.35, tDepth);
      const cb = lerp(0.48, 0.30, tDepth);
      row.push(pushVertex(b, x, y, z, nx, ny, nz, cr, cg, cb, x * 0.15, z * 0.15));
    }
    rows.push(row);
  }
  for (let ir = 0; ir < segR; ir++) {
    for (let ia = 0; ia < segA; ia++) {
      const a = rows[ir][ia];
      const b0 = rows[ir][ia + 1];
      const c = rows[ir + 1][ia];
      const d = rows[ir + 1][ia + 1];
      b.idx.push(a, c, b0, b0, c, d);
    }
  }
  return b;
}

function buildPondWaterData(spec = WATER_POND_SPEC) {
  const b = createMeshBuilder();
  const segA = 56;
  const segR = 10;
  const uMax = 1.015;
  const rows = [];
  for (let ir = 0; ir <= segR; ir++) {
    const u = (ir / segR) * uMax;
    const row = [];
    for (let ia = 0; ia <= segA; ia++) {
      const ang = (ia / segA) * Math.PI * 2;
      const [x, z] = _pondPointAt(ang, u, spec);
      row.push(pushVertex(b, x, spec.waterHeight, z, 0, 1, 0, 0.1, 0.35, 0.5, x * 0.05, z * 0.05));
    }
    rows.push(row);
  }
  for (let ir = 0; ir < segR; ir++) {
    for (let ia = 0; ia < segA; ia++) {
      const a = rows[ir][ia];
      const b0 = rows[ir][ia + 1];
      const c = rows[ir + 1][ia];
      const d = rows[ir + 1][ia + 1];
      b.idx.push(a, c, b0, b0, c, d);
    }
  }
  return b;
}

function buildMarmaraWaterData() {
  const b = createMeshBuilder();
  const nx = 24, nz = 16;
  const xMin = -1100, xMax = 1100, zMin = 272, zMax = 1150;
  const y = 0.05;
  for (let iz = 0; iz <= nz; iz++) {
    const z = zMin + (iz / nz) * (zMax - zMin);
    for (let ix = 0; ix <= nx; ix++) {
      const x = xMin + (ix / nx) * (xMax - xMin);
      pushVertex(b, x, y, z, 0, 1, 0, 0.08, 0.30, 0.48, ix / nx, iz / nz);
    }
  }
  const stride = nx + 1;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iz * stride + ix;
      const c = a + stride;
      b.idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  return b;
}

function buildRunwayStaticData() {
  const b = createMeshBuilder();
  const asphalt = [0.14, 0.17, 0.21];
  const rubber = [0.10, 0.12, 0.15];
  const white = [0.91, 0.94, 0.97];
  const cyanGuide = [0.13, 0.83, 0.93];
  const greenGuide = [0.22, 0.85, 0.45];

  // Subdivided asphalt deck along Z for crisp depth & lighting
  const zSegs = 24;
  for (let i = 0; i < zSegs; i++) {
    const z0 = -120 + (i / zSegs) * 240;
    const z1 = -120 + ((i + 1) / zSegs) * 240;
    pushQuad(b, [-9, 0.012, z1], [9, 0.012, z1], [9, 0.012, z0], [-9, 0.012, z0], asphalt[0], asphalt[1], asphalt[2]);
  }
  // Subtle rubber touchdown wear strips
  pushQuad(b, [-3.2, 0.014, 102], [3.2, 0.014, 102], [3.2, 0.014, 66], [-3.2, 0.014, 66], rubber[0], rubber[1], rubber[2]);
  pushQuad(b, [-3.2, 0.014, -66], [3.2, 0.014, -66], [3.2, 0.014, -102], [-3.2, 0.014, -102], rubber[0], rubber[1], rubber[2]);

  // White edge lines
  pushQuad(b, [-8.72, 0.016, 119.5], [-8.38, 0.016, 119.5], [-8.38, 0.016, -119.5], [-8.72, 0.016, -119.5], white[0], white[1], white[2]);
  pushQuad(b, [8.38, 0.016, 119.5], [8.72, 0.016, 119.5], [8.72, 0.016, -119.5], [8.38, 0.016, -119.5], white[0], white[1], white[2]);

  // Threshold piano keys (6 bars each end)
  for (const zCenter of [113.5, -113.5]) {
    for (let k = -3; k <= 2; k++) {
      const xCenter = (k + 0.5) * 2.4;
      pushQuad(
        b,
        [xCenter - 0.55, 0.018, zCenter + 4.8],
        [xCenter + 0.55, 0.018, zCenter + 4.8],
        [xCenter + 0.55, 0.018, zCenter - 4.8],
        [xCenter - 0.55, 0.018, zCenter - 4.8],
        white[0], white[1], white[2]
      );
    }
  }

  // Touchdown aiming blocks
  for (const zCenter of [82, -82]) {
    for (const sx of [-4.2, 4.2]) {
      pushQuad(
        b,
        [sx - 0.8, 0.018, zCenter + 5],
        [sx + 0.8, 0.018, zCenter + 5],
        [sx + 0.8, 0.018, zCenter - 5],
        [sx - 0.8, 0.018, zCenter - 5],
        white[0], white[1], white[2]
      );
    }
  }

  // Dashed centerline
  for (let z = -96; z <= 96; z += 16) {
    pushQuad(b, [-0.28, 0.018, z + 4.0], [0.28, 0.018, z + 4.0], [0.28, 0.018, z - 4.0], [-0.28, 0.018, z - 4.0], white[0], white[1], white[2]);
  }

  // Approach guide chevrons south of threshold (north = -165..-125 -> z = +125..+165) pointing -Z
  for (let i = 0; i < 4; i++) {
    const zTip = 128 + i * 10;
    const c = i === 0 ? greenGuide : cyanGuide;
    // Left chevron leg
    pushQuad(b, [-3.4, 0.022, zTip + 4.2], [-2.5, 0.022, zTip + 4.2], [0.0, 0.022, zTip], [-0.5, 0.022, zTip], c[0], c[1], c[2]);
    // Right chevron leg
    pushQuad(b, [2.5, 0.022, zTip + 4.2], [3.4, 0.022, zTip + 4.2], [0.5, 0.022, zTip], [0.0, 0.022, zTip], c[0], c[1], c[2]);
  }

  // Runway distance sign posts along east = -11.5 m (facing runway/pilot)
  const postCol = [0.35, 0.40, 0.48];
  for (const zPos of [100, 50, 0, -50, -100]) {
    pushBox(b, -11.5, 0.45, zPos - 0.85, 0.05, 0.45, 0.05, postCol);
    pushBox(b, -11.5, 0.45, zPos + 0.85, 0.05, 0.45, 0.05, postCol);
  }

  return b;
}

function buildRunwayLightsData() {
  const b = createMeshBuilder();
  const green = [0.13, 0.90, 0.35];
  const warm = [1.0, 0.92, 0.52];
  const red = [0.95, 0.25, 0.25];

  // Threshold (z = +120) green lights across width
  for (let x = -9; x <= 9; x += 3) {
    pushBox(b, x, 0.12, 120.4, 0.14, 0.12, 0.14, green);
  }
  // Departure end (z = -120) red lights across width
  for (let x = -9; x <= 9; x += 3) {
    pushBox(b, x, 0.12, -120.4, 0.14, 0.12, 0.14, red);
  }
  // Side edge lights every 30 m
  for (let z = -90; z <= 90; z += 30) {
    pushBox(b, -9.45, 0.13, z, 0.14, 0.13, 0.14, warm);
    pushBox(b, 9.45, 0.13, z, 0.14, 0.13, 0.14, warm);
  }
  return b;
}

function buildAirfieldBuildingsData() {
  const mesh = createMeshBuilder();
  for (const building of AIRFIELD_BUILDINGS) {
    for (const { center, half, color } of building.solids) {
      pushBox(mesh, center[1], -center[2], -center[0], half[1], half[2], half[0], color);
    }
  }
  return mesh;
}

function buildDistanceSignsData() {
  // 5 distance signboards at north = [-100, -50, 0, +50, +100] -> z = [+100, +50, 0, -50, -100]
  // UV atlas has 5 horizontal tiles: u in [i/5, (i+1)/5]
  const b = createMeshBuilder();
  const zList = [100, 50, 0, -50, -100];
  for (let i = 0; i < zList.length; i++) {
    const z = zList[i];
    const u0 = i / 5;
    const u1 = (i + 1) / 5;
    // Double-sided signboard at x = -11.5 facing both +X (runway) and -X (LOS pilot at east=-28!)
    pushQuad(b, [-11.45, 0.55, z + 1.1], [-11.45, 0.55, z - 1.1], [-11.45, 1.35, z - 1.1], [-11.45, 1.35, z + 1.1], 1, 1, 1, [u0, 1], [u1, 1], [u1, 0], [u0, 0]);
    pushQuad(b, [-11.55, 0.55, z - 1.1], [-11.55, 0.55, z + 1.1], [-11.55, 1.35, z + 1.1], [-11.55, 1.35, z - 1.1], 1, 1, 1, [u0, 1], [u1, 1], [u1, 0], [u0, 0]);
  }
  return b;
}

function buildHillsData() {
  const b = createMeshBuilder();
  const segs = 40;
  const baseR = 820;
  const ridgeCol = [0.24, 0.36, 0.25];
  const peakCol = [0.34, 0.44, 0.38];

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const am = 0.5 * (a0 + a1);
    const hPeak = 22 + 24 * Math.abs(Math.sin(a0 * 3.0 + 0.7)) + 16 * Math.max(0, Math.cos(a0 * 5.0 - 1.1));
    const rOuter = baseR + 180 + 70 * Math.sin(a0 * 4.0);

    const p0 = [Math.cos(a0) * baseR, 0, Math.sin(a0) * baseR];
    const p1 = [Math.cos(a1) * baseR, 0, Math.sin(a1) * baseR];
    const pm = [Math.cos(am) * (baseR + 75), hPeak, Math.sin(am) * (baseR + 75)];
    const pOut0 = [Math.cos(a0) * rOuter, 0, Math.sin(a0) * rOuter];
    const pOut1 = [Math.cos(a1) * rOuter, 0, Math.sin(a1) * rOuter];

    // Inner slope facing runway
    const idx0 = pushVertex(b, p0[0], p0[1], p0[2], -Math.cos(am), 0.4, -Math.sin(am), ridgeCol[0], ridgeCol[1], ridgeCol[2]);
    const idx1 = pushVertex(b, p1[0], p1[1], p1[2], -Math.cos(am), 0.4, -Math.sin(am), ridgeCol[0], ridgeCol[1], ridgeCol[2]);
    const idxm = pushVertex(b, pm[0], pm[1], pm[2], -Math.cos(am), 0.7, -Math.sin(am), peakCol[0], peakCol[1], peakCol[2]);
    b.idx.push(idx0, idxm, idx1);

    // Outer skirt
    const o0 = pushVertex(b, pOut0[0], pOut0[1], pOut0[2], Math.cos(am), 0.4, Math.sin(am), ridgeCol[0], ridgeCol[1], ridgeCol[2]);
    const o1 = pushVertex(b, pOut1[0], pOut1[1], pOut1[2], Math.cos(am), 0.4, Math.sin(am), ridgeCol[0], ridgeCol[1], ridgeCol[2]);
    b.idx.push(o1, idxm, o0);
  }
  return b;
}

function buildFlareBillboardsData(count = FLARE_HDR_COLORS.particleCount) {
  const corners = new Float32Array(count * 4 * 2);
  const seeds = new Float32Array(count * 4 * 4);
  const idx = new Uint16Array(count * 6);
  let s = 0x51a7c3d9;
  const rnd = () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let i = 0; i < count; i++) {
    const phase = i / count + (rnd() - 0.5) * 0.08;
    const ang = rnd() * Math.PI * 2;
    // Bias radial density toward center core for believable incandescent plume
    const rFrac = Math.pow(rnd(), 1.35);
    const sizeJit = rnd();
    for (let k = 0; k < 4; k++) {
      const vi = i * 4 + k;
      corners[vi * 2] = quad[k][0];
      corners[vi * 2 + 1] = quad[k][1];
      seeds[vi * 4] = phase;
      seeds[vi * 4 + 1] = ang;
      seeds[vi * 4 + 2] = rFrac;
      seeds[vi * 4 + 3] = sizeJit;
    }
    const base = i * 4;
    idx[i * 6] = base;
    idx[i * 6 + 1] = base + 1;
    idx[i * 6 + 2] = base + 2;
    idx[i * 6 + 3] = base;
    idx[i * 6 + 4] = base + 2;
    idx[i * 6 + 5] = base + 3;
  }
  return { corners, seeds, idx, count: idx.length };
}

function buildWindsockMastData() {
  const b = createMeshBuilder();
  const white = [0.92, 0.94, 0.97];
  const red = [0.92, 0.22, 0.20];
  // Vertical striped mast (9 bands of 0.5m -> 4.5m total)
  for (let i = 0; i < 9; i++) {
    const y0 = i * 0.5;
    const y1 = y0 + 0.5;
    const col = i % 2 === 0 ? red : white;
    pushBox(b, 0, (y0 + y1) * 0.5, 0, 0.055, 0.25, 0.055, col);
  }
  // Top swivel cap
  pushBox(b, 0, 4.55, 0, 0.08, 0.05, 0.08, [0.35, 0.42, 0.50]);
  return b;
}

function buildWindsockSegmentData(r0, r1, len, col) {
  const b = createMeshBuilder();
  pushFrustumZ(b, 0, r0, len, r1, 10, col, col, false, false);
  return b;
}


function pushCylinderX(b, x0, x1, cy, cz, r, segs, colWall, colCap = colWall) {
  const ring0 = [];
  const ring1 = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    ring0.push([x0, cy + ca * r, cz + sa * r, 0, ca, sa]);
    ring1.push([x1, cy + ca * r, cz + sa * r, 0, ca, sa]);
  }
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const a0 = ring0[i], a1 = ring0[j], b1 = ring1[j], b0 = ring1[i];
    const i0 = pushVertex(b, a0[0], a0[1], a0[2], a0[3], a0[4], a0[5], colWall[0], colWall[1], colWall[2]);
    const i1 = pushVertex(b, a1[0], a1[1], a1[2], a1[3], a1[4], a1[5], colWall[0], colWall[1], colWall[2]);
    const i2 = pushVertex(b, b1[0], b1[1], b1[2], b1[3], b1[4], b1[5], colWall[0], colWall[1], colWall[2]);
    const i3 = pushVertex(b, b0[0], b0[1], b0[2], b0[3], b0[4], b0[5], colWall[0], colWall[1], colWall[2]);
    b.idx.push(i0, i1, i2, i0, i2, i3);
  }
  const c0 = pushVertex(b, x0, cy, cz, -1, 0, 0, colCap[0], colCap[1], colCap[2]);
  const c1 = pushVertex(b, x1, cy, cz, 1, 0, 0, colCap[0], colCap[1], colCap[2]);
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const v0 = pushVertex(b, ring0[j][0], ring0[j][1], ring0[j][2], -1, 0, 0, colCap[0], colCap[1], colCap[2]);
    const v1 = pushVertex(b, ring0[i][0], ring0[i][1], ring0[i][2], -1, 0, 0, colCap[0], colCap[1], colCap[2]);
    b.idx.push(c0, v0, v1);
    const w0 = pushVertex(b, ring1[i][0], ring1[i][1], ring1[i][2], 1, 0, 0, colCap[0], colCap[1], colCap[2]);
    const w1 = pushVertex(b, ring1[j][0], ring1[j][1], ring1[j][2], 1, 0, 0, colCap[0], colCap[1], colCap[2]);
    b.idx.push(c1, w0, w1);
  }
}

function buildAircraftFuselageData() {
  const b = createMeshBuilder();
  const whiteTop = [0.92, 0.94, 0.96];
  const navyTrim = [0.11, 0.25, 0.48];
  const darkBelly = [0.22, 0.27, 0.35];
  const orangeNose = [0.98, 0.45, 0.09];
  const antiGlare = [0.16, 0.19, 0.24];
  const noseSpinner = [0.76, 0.80, 0.86];

  // Smooth 16-segment composite UAV fuselage sections along Z (-0.545 nose .. +0.59 tail)
  const sections = [
    { z: -0.545, rx: 0.008, ry: 0.008, cy: 0.00, colTop: noseSpinner, colBot: noseSpinner },
    { z: -0.495, rx: 0.028, ry: 0.026, cy: 0.00, colTop: orangeNose, colBot: orangeNose },
    { z: -0.39, rx: 0.055, ry: 0.048, cy: 0.002, colTop: antiGlare, colBot: orangeNose },
    { z: -0.24, rx: 0.070, ry: 0.060, cy: 0.004, colTop: whiteTop, colBot: darkBelly },
    { z: 0.06, rx: 0.071, ry: 0.060, cy: 0.004, colTop: whiteTop, colBot: darkBelly },
    { z: 0.24, rx: 0.056, ry: 0.050, cy: 0.008, colTop: navyTrim, colBot: darkBelly },
    { z: 0.42, rx: 0.038, ry: 0.036, cy: 0.014, colTop: whiteTop, colBot: darkBelly },
    { z: 0.59, rx: 0.024, ry: 0.024, cy: 0.020, colTop: orangeNose, colBot: darkBelly },
  ];

  const segs = 16;
  for (let s = 0; s < sections.length - 1; s++) {
    const A = sections[s], B = sections[s + 1];
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = (j / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const sinMid = Math.sin(0.5 * (a0 + a1));
      const cA = sinMid >= 0.05 ? A.colTop : A.colBot;
      const cB = sinMid >= 0.05 ? B.colTop : B.colBot;

      const p0 = [c0 * A.rx, A.cy + s0 * A.ry, A.z];
      const p1 = [c1 * A.rx, A.cy + s1 * A.ry, A.z];
      const p2 = [c1 * B.rx, B.cy + s1 * B.ry, B.z];
      const p3 = [c0 * B.rx, B.cy + s0 * B.ry, B.z];

      const n0Len = Math.hypot(c0 / A.rx, s0 / A.ry) || 1;
      const n1Len = Math.hypot(c1 / A.rx, s1 / A.ry) || 1;
      const n2Len = Math.hypot(c1 / B.rx, s1 / B.ry) || 1;
      const n3Len = Math.hypot(c0 / B.rx, s0 / B.ry) || 1;

      const i0 = pushVertex(b, p0[0], p0[1], p0[2], (c0 / A.rx) / n0Len, (s0 / A.ry) / n0Len, -0.08, cA[0], cA[1], cA[2]);
      const i1 = pushVertex(b, p1[0], p1[1], p1[2], (c1 / A.rx) / n1Len, (s1 / A.ry) / n1Len, -0.08, cA[0], cA[1], cA[2]);
      const i2 = pushVertex(b, p2[0], p2[1], p2[2], (c1 / B.rx) / n2Len, (s1 / B.ry) / n2Len, 0.05, cB[0], cB[1], cB[2]);
      const i3 = pushVertex(b, p3[0], p3[1], p3[2], (c0 / B.rx) / n3Len, (s0 / B.ry) / n3Len, 0.05, cB[0], cB[1], cB[2]);
      b.idx.push(i0, i1, i2, i0, i2, i3);
    }
  }
  const aft = sections[sections.length - 1];
  pushBox(b, 0, aft.cy, aft.z, aft.rx * 0.68, aft.ry * 0.68, 0.008, darkBelly);
  // Ventral cooling scoop & dorsal antenna
  pushBox(b, 0, -0.058, -0.08, 0.018, 0.012, 0.06, [0.14, 0.17, 0.22]);
  pushBox(b, 0, 0.066, 0.16, 0.003, 0.025, 0.012, [0.18, 0.20, 0.25]);
  return b;
}

function buildAircraftCanopyData() {
  const b = createMeshBuilder();
  const glassTop = [0.07, 0.16, 0.30];
  const glassTrim = [0.03, 0.09, 0.18];
  const frameCol = [0.14, 0.18, 0.25];
  const sections = [
    { z: -0.35, rx: 0.022, ry: 0.014, cy: 0.044 },
    { z: -0.28, rx: 0.045, ry: 0.034, cy: 0.052 },
    { z: -0.17, rx: 0.048, ry: 0.038, cy: 0.054 },
    { z: -0.07, rx: 0.036, ry: 0.026, cy: 0.050 },
    { z: -0.02, rx: 0.016, ry: 0.010, cy: 0.044 },
  ];
  const segs = 10;
  for (let s = 0; s < sections.length - 1; s++) {
    const A = sections[s], B = sections[s + 1];
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI;
      const a1 = ((i + 1) / segs) * Math.PI;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const col = s === 0 || s === sections.length - 2 ? glassTrim : glassTop;
      const i0 = pushVertex(b, c0 * A.rx, A.cy + s0 * A.ry, A.z, c0, s0, -0.15, col[0], col[1], col[2]);
      const i1 = pushVertex(b, c1 * A.rx, A.cy + s1 * A.ry, A.z, c1, s1, -0.15, col[0], col[1], col[2]);
      const i2 = pushVertex(b, c1 * B.rx, B.cy + s1 * B.ry, B.z, c1, s1, 0.1, col[0], col[1], col[2]);
      const i3 = pushVertex(b, c0 * B.rx, B.cy + s0 * B.ry, B.z, c0, s0, 0.1, col[0], col[1], col[2]);
      b.idx.push(i0, i2, i1, i0, i3, i2);
    }
  }
  pushBox(b, 0, 0.052, -0.31, 0.022, 0.004, 0.04, frameCol);
  return b;
}

function buildNoseGearData() {
  const b = createMeshBuilder();
  pushBox(b, 0, -0.095, -0.14, 0.010, 0.048, 0.012, [0.55, 0.60, 0.68]);
  pushCylinderX(b, -0.017, 0.017, -0.145, -0.14, 0.032, 16, [0.10, 0.11, 0.14], [0.13, 0.15, 0.18]);
  pushCylinderX(b, -0.0185, 0.0185, -0.145, -0.14, 0.017, 12, [0.68, 0.73, 0.80], [0.76, 0.80, 0.86]);
  return b;
}

function naca4412Ys(s, chord, thickRatio) {
  const m = 0.04, p = 0.40;
  const yc = s < p
    ? (m / (p * p)) * (2 * p * s - s * s)
    : (m / ((1 - p) * (1 - p))) * ((1 - 2 * p) + 2 * p * s - s * s);
  const yt = 5 * thickRatio * (
    0.2969 * Math.sqrt(Math.max(0, s)) -
    0.1260 * s -
    0.3516 * s * s +
    0.2843 * s * s * s -
    0.1036 * s * s * s * s
  );
  const halfT = Math.max(0.002 / Math.max(0.05, chord), yt);
  return [(yc + halfT) * chord, (yc - halfT) * chord];
}

function pushAirfoilSpan(b, x0, x1, zLe, zTe, chordFull, topCol, botCol, yMid = 0.012) {
  const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
  const sMax = clamp((zTe - zLe) / chordFull, 0.1, 1.0);
  const sSteps = [0, 0.05, 0.14, 0.30, 0.50, 0.72, 1.0].map(f => f * sMax);
  const prof = sSteps.map(s => {
    const [yt, yb] = naca4412Ys(s, chordFull, 0.13);
    return { z: zLe + s * chordFull, yt: yMid + yt, yb: yMid + yb };
  });

  // Top & bottom curved skin
  for (let k = 0; k < prof.length - 1; k++) {
    const P0 = prof[k], P1 = prof[k + 1];
    pushQuad(b, [xa, P1.yt, P1.z], [xb, P1.yt, P1.z], [xb, P0.yt, P0.z], [xa, P0.yt, P0.z], topCol[0], topCol[1], topCol[2]);
    pushQuad(b, [xa, P0.yb, P0.z], [xb, P0.yb, P0.z], [xb, P1.yb, P1.z], [xa, P1.yb, P1.z], botCol[0], botCol[1], botCol[2]);
  }
  // Trailing spar/edge face
  const T = prof[prof.length - 1];
  pushQuad(b, [xa, T.yb, T.z], [xb, T.yb, T.z], [xb, T.yt, T.z], [xa, T.yt, T.z], topCol[0], topCol[1], topCol[2]);
  // Rib endcaps at xa & xb
  for (let k = 0; k < prof.length - 1; k++) {
    const P0 = prof[k], P1 = prof[k + 1];
    pushQuad(b, [xa, P0.yb, P0.z], [xa, P1.yb, P1.z], [xa, P1.yt, P1.z], [xa, P0.yt, P0.z], topCol[0], topCol[1], topCol[2]);
    pushQuad(b, [xb, P1.yb, P1.z], [xb, P0.yb, P0.z], [xb, P0.yt, P0.z], [xb, P1.yt, P1.z], topCol[0], topCol[1], topCol[2]);
  }
}

function pushAirfoilSpanTapered(b, x0, zLe0, zTe0, x1, zLe1, zTe1, topCol, botCol, yMid = 0.012, thickRatio = 0.125) {
  let xa = x0, zLa = zLe0, zTa = zTe0;
  let xb = x1, zLb = zLe1, zTb = zTe1;
  if (xa > xb) {
    xa = x1; zLa = zLe1; zTa = zTe1;
    xb = x0; zLb = zLe0; zTb = zTe0;
  }
  const cA = Math.max(0.05, zTa - zLa);
  const cB = Math.max(0.05, zTb - zLb);
  const sSteps = [0, 0.05, 0.14, 0.30, 0.50, 0.72, 1.0];
  const profA = sSteps.map(s => {
    const [yt, yb] = naca4412Ys(s, cA, thickRatio);
    return { z: zLa + s * cA, yt: yMid + yt, yb: yMid + yb };
  });
  const profB = sSteps.map(s => {
    const [yt, yb] = naca4412Ys(s, cB, thickRatio);
    return { z: zLb + s * cB, yt: yMid + yt, yb: yMid + yb };
  });

  for (let k = 0; k < sSteps.length - 1; k++) {
    const A0 = profA[k], A1 = profA[k + 1];
    const B0 = profB[k], B1 = profB[k + 1];
    pushQuad(b, [xa, A1.yt, A1.z], [xb, B1.yt, B1.z], [xb, B0.yt, B0.z], [xa, A0.yt, A0.z], topCol[0], topCol[1], topCol[2]);
    pushQuad(b, [xa, A0.yb, A0.z], [xb, B0.yb, B0.z], [xb, B1.yb, B1.z], [xa, A1.yb, A1.z], botCol[0], botCol[1], botCol[2]);
  }
  const TA = profA[profA.length - 1], TB = profB[profB.length - 1];
  pushQuad(b, [xa, TA.yb, TA.z], [xb, TB.yb, TB.z], [xb, TB.yt, TB.z], [xa, TA.yt, TA.z], topCol[0], topCol[1], topCol[2]);
  for (let k = 0; k < sSteps.length - 1; k++) {
    const A0 = profA[k], A1 = profA[k + 1];
    const B0 = profB[k], B1 = profB[k + 1];
    pushQuad(b, [xa, A0.yb, A0.z], [xa, A1.yb, A1.z], [xa, A1.yt, A1.z], [xa, A0.yt, A0.z], topCol[0], topCol[1], topCol[2]);
    pushQuad(b, [xb, B1.yb, B1.z], [xb, B0.yb, B0.z], [xb, B0.yt, B0.z], [xb, B1.yt, B1.z], topCol[0], topCol[1], topCol[2]);
  }
}

function buildLoftedFuselage(b, sections, segs = 16) {
  for (let s = 0; s < sections.length - 1; s++) {
    const A = sections[s], B = sections[s + 1];
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = (j / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const sinMid = Math.sin(0.5 * (a0 + a1));
      const cA = sinMid >= 0.05 ? A.colTop : A.colBot;
      const cB = sinMid >= 0.05 ? B.colTop : B.colBot;

      const p0 = [c0 * A.rx, A.cy + s0 * A.ry, A.z];
      const p1 = [c1 * A.rx, A.cy + s1 * A.ry, A.z];
      const p2 = [c1 * B.rx, B.cy + s1 * B.ry, B.z];
      const p3 = [c0 * B.rx, B.cy + s0 * B.ry, B.z];

      const n0Len = Math.hypot(c0 / A.rx, s0 / A.ry) || 1;
      const n1Len = Math.hypot(c1 / A.rx, s1 / A.ry) || 1;
      const n2Len = Math.hypot(c1 / B.rx, s1 / B.ry) || 1;
      const n3Len = Math.hypot(c0 / B.rx, s0 / B.ry) || 1;

      const i0 = pushVertex(b, p0[0], p0[1], p0[2], (c0 / A.rx) / n0Len, (s0 / A.ry) / n0Len, -0.08, cA[0], cA[1], cA[2]);
      const i1 = pushVertex(b, p1[0], p1[1], p1[2], (c1 / A.rx) / n1Len, (s1 / A.ry) / n1Len, -0.08, cA[0], cA[1], cA[2]);
      const i2 = pushVertex(b, p2[0], p2[1], p2[2], (c1 / B.rx) / n2Len, (s1 / B.ry) / n2Len, 0.05, cB[0], cB[1], cB[2]);
      const i3 = pushVertex(b, p3[0], p3[1], p3[2], (c0 / B.rx) / n3Len, (s0 / B.ry) / n3Len, 0.05, cB[0], cB[1], cB[2]);
      b.idx.push(i0, i1, i2, i0, i2, i3);
    }
  }
}

// --- SuperNova v2 CAD (White-Black Glossy Blended-Wing-Body Twin-Motor V-Tail) ---
function buildAircraftFuselageV2Data() {
  const b = createMeshBuilder();
  const whiteGloss = [0.95, 0.96, 0.98];
  const whiteBelly = [0.87, 0.89, 0.92];
  const silverRoot = [0.78, 0.80, 0.84];
  const darkSlot = [0.08, 0.09, 0.11];

  const sections = [
    { z: -0.45, rx: 0.012, ry: 0.010, cy: 0.002, colTop: whiteGloss, colBot: whiteBelly },
    { z: -0.40, rx: 0.044, ry: 0.032, cy: 0.004, colTop: whiteGloss, colBot: whiteBelly },
    { z: -0.28, rx: 0.072, ry: 0.048, cy: 0.006, colTop: whiteGloss, colBot: whiteBelly },
    { z: -0.10, rx: 0.086, ry: 0.054, cy: 0.008, colTop: whiteGloss, colBot: whiteBelly },
    { z: 0.08, rx: 0.088, ry: 0.052, cy: 0.009, colTop: whiteGloss, colBot: whiteBelly },
    { z: 0.22, rx: 0.070, ry: 0.040, cy: 0.012, colTop: whiteGloss, colBot: silverRoot },
    { z: 0.34, rx: 0.042, ry: 0.022, cy: 0.014, colTop: whiteGloss, colBot: silverRoot },
  ];
  buildLoftedFuselage(b, sections, 16);
  // Blunt rounded rear BWB bulkhead cap
  pushBox(b, 0, 0.014, 0.342, 0.034, 0.016, 0.008, whiteGloss);
  // Rear deck louver cooling vents (2 rows of 5 dark slots)
  for (let r = 0; r < 5; r++) {
    const vz = 0.165 + r * 0.024;
    pushBox(b, -0.018, 0.047 - r * 0.0025, vz, 0.009, 0.003, 0.006, darkSlot);
    pushBox(b, 0.018, 0.047 - r * 0.0025, vz, 0.009, 0.003, 0.006, darkSlot);
  }
  return b;
}

function buildAircraftCanopyV2Data() {
  const b = createMeshBuilder();
  const blackGloss = [0.10, 0.11, 0.13];
  const redTray = [0.88, 0.14, 0.12];
  const silverFc = [0.82, 0.85, 0.89];
  const camBody = [0.14, 0.16, 0.19];

  // Front & rear glossy black top hatch covers
  pushBox(b, 0, 0.050, -0.235, 0.054, 0.012, 0.125, blackGloss);
  pushBox(b, 0, 0.054, 0.035, 0.056, 0.013, 0.095, blackGloss);
  // Tiny red hatch latch pins
  pushBox(b, 0, 0.068, -0.125, 0.006, 0.008, 0.006, redTray);
  pushBox(b, 0, 0.070, -0.045, 0.006, 0.008, 0.006, redTray);
  // Recessed red nose FPV/FC electronics tray
  pushBox(b, 0, 0.056, -0.305, 0.030, 0.007, 0.052, redTray);
  // Silver FC/VTX stack + forward FPV camera + tilted red antenna
  pushBox(b, 0, 0.069, -0.285, 0.017, 0.009, 0.018, silverFc);
  pushBox(b, 0, 0.072, -0.335, 0.013, 0.013, 0.013, camBody);
  pushBox(b, 0, 0.072, -0.349, 0.008, 0.008, 0.004, [0.04, 0.06, 0.10]);
  pushBox(b, 0.016, 0.088, -0.320, 0.004, 0.024, 0.004, redTray);
  return b;
}

function buildAircraftWingCenterV2Data() {
  const b = createMeshBuilder();
  pushAirfoilSpanTapered(b, -0.065, -0.11, 0.17, 0.065, -0.11, 0.17, [0.95, 0.96, 0.98], [0.87, 0.89, 0.92]);
  return b;
}

function buildAircraftWingHalfV2Data(side) {
  const b = createMeshBuilder();
  const s = side === 'right' ? 1 : -1;
  const whiteTop = [0.95, 0.96, 0.98];
  const whiteBot = [0.87, 0.89, 0.92];
  const carbonTop = [0.11, 0.12, 0.14];
  const carbonBot = [0.08, 0.09, 0.11];
  // White BWB shoulder fillet blending fuselage into glossy carbon-black swept wing
  pushAirfoilSpanTapered(b, s * 0.055, -0.11, 0.17, s * 0.115, -0.105, 0.16, whiteTop, whiteBot);
  pushAirfoilSpanTapered(b, s * 0.115, -0.105, 0.16, s * 0.34, -0.10, 0.135, carbonTop, carbonBot);
  pushAirfoilSpanTapered(b, s * 0.34, -0.10, 0.082, s * 0.59, -0.088, 0.078, carbonTop, carbonBot);
  pushAirfoilSpanTapered(b, s * 0.59, -0.088, 0.115, s * 0.70, -0.078, 0.098, carbonTop, carbonBot);
  return b;
}

function buildAircraftNacelleV2Data() {
  const b = createMeshBuilder();
  const blackPod = [0.11, 0.12, 0.14];
  const greenBell = [0.08, 0.72, 0.34];
  const hubCol = [0.18, 0.20, 0.23];
  pushFrustumZ(b, -0.058, 0.022, 0.055, 0.026, 12, blackPod, blackPod, true, true);
  pushFrustumZ(b, -0.082, 0.021, -0.056, 0.022, 12, greenBell, greenBell, true, true);
  pushFrustumZ(b, -0.094, 0.008, -0.081, 0.015, 10, hubCol, hubCol, true, true);
  return b;
}

function buildVTailFinV2Data(side) {
  const b = createMeshBuilder();
  const col = [0.11, 0.12, 0.14];
  const dir = side === 'right' ? 1 : -1;
  pushBox(b, dir * 0.125, 0, -0.015, 0.125, 0.007, 0.052, col, col, col);
  return b;
}

function buildWingletV2Data(side) {
  const b = createMeshBuilder();
  const col = [0.11, 0.12, 0.14];
  const s = side === 'right' ? 1 : -1;
  // Curved-upward glossy black blended winglet
  pushBox(b, s * 0.012, 0.018, 0.0, 0.014, 0.022, 0.075, col);
  pushBox(b, s * 0.026, 0.050, 0.012, 0.008, 0.036, 0.062, col);
  return b;
}

// --- SuperNova v3 CAD (Matte Grey High-AR Composite Twin-Motor V-Tail with Forward Booms & GPS Mast) ---
function buildAircraftFuselageV3Data() {
  const b = createMeshBuilder();
  const greyTop = [0.44, 0.46, 0.49];
  const greyBelly = [0.34, 0.36, 0.39];
  const lightHatch = [0.72, 0.74, 0.76];
  const darkLens = [0.08, 0.10, 0.14];
  const silverPitot = [0.78, 0.81, 0.85];
  const finCol = [0.38, 0.40, 0.43];

  const sections = [
    { z: -0.52, rx: 0.016, ry: 0.014, cy: 0.002, colTop: greyTop, colBot: greyBelly },
    { z: -0.46, rx: 0.048, ry: 0.040, cy: 0.004, colTop: greyTop, colBot: greyBelly },
    { z: -0.32, rx: 0.068, ry: 0.054, cy: 0.005, colTop: greyTop, colBot: greyBelly },
    { z: -0.04, rx: 0.072, ry: 0.056, cy: 0.006, colTop: greyTop, colBot: greyBelly },
    { z: 0.20, rx: 0.058, ry: 0.048, cy: 0.010, colTop: greyTop, colBot: greyBelly },
    { z: 0.42, rx: 0.038, ry: 0.034, cy: 0.016, colTop: greyTop, colBot: greyBelly },
    { z: 0.58, rx: 0.018, ry: 0.018, cy: 0.020, colTop: greyTop, colBot: greyBelly },
  ];
  buildLoftedFuselage(b, sections, 16);
  pushBox(b, 0, 0.020, 0.582, 0.014, 0.014, 0.008, greyBelly);
  // Circular dorsal payload/GPS cap + rear tail hatch plate
  pushBox(b, 0, 0.058, 0.21, 0.024, 0.005, 0.024, lightHatch);
  pushBox(b, 0, 0.044, 0.43, 0.016, 0.004, 0.034, lightHatch);
  // Nose EO camera housing + dark lens + slender forward pitot tube
  pushBox(b, 0, 0.014, -0.515, 0.024, 0.020, 0.018, lightHatch);
  pushBox(b, 0, 0.016, -0.530, 0.012, 0.012, 0.005, darkLens);
  pushFrustumZ(b, -0.61, 0.003, -0.515, 0.004, 8, silverPitot, silverPitot, true, true);
  // Swept ventral aft antenna fins
  pushBox(b, -0.055, -0.028, 0.34, 0.045, 0.006, 0.014, finCol);
  pushBox(b, 0.055, -0.028, 0.34, 0.045, 0.006, 0.014, finCol);
  return b;
}

function buildAircraftCanopyV3Data() {
  const b = createMeshBuilder();
  const hatchCol = [0.36, 0.38, 0.41];
  // Flush matte-grey dorsal avionics hatch plate (no bubble canopy)
  pushBox(b, 0, 0.057, -0.17, 0.046, 0.007, 0.165, hatchCol);
  pushBox(b, 0, 0.056, 0.075, 0.038, 0.006, 0.070, hatchCol);
  return b;
}

function buildAircraftWingCenterV3Data() {
  const b = createMeshBuilder();
  pushAirfoilSpanTapered(b, -0.06, -0.11, 0.21, 0.06, -0.11, 0.21, [0.43, 0.45, 0.48], [0.33, 0.35, 0.38]);
  return b;
}

function buildAircraftWingHalfV3Data(side) {
  const b = createMeshBuilder();
  const s = side === 'right' ? 1 : -1;
  const topCol = [0.43, 0.45, 0.48];
  const botCol = [0.33, 0.35, 0.38];
  // Broad flared inboard root strake (LERX) -> slender tapered high-AR outer wing -> rounded Hoerner tip
  pushAirfoilSpanTapered(b, s * 0.05, -0.11, 0.21, s * 0.24, -0.10, 0.115, topCol, botCol);
  pushAirfoilSpanTapered(b, s * 0.24, -0.10, 0.115, s * 0.34, -0.095, 0.105, topCol, botCol);
  pushAirfoilSpanTapered(b, s * 0.34, -0.095, 0.072, s * 0.59, -0.082, 0.068, topCol, botCol);
  pushAirfoilSpanTapered(b, s * 0.59, -0.082, 0.092, s * 0.66, -0.074, 0.084, topCol, botCol);
  pushAirfoilSpanTapered(b, s * 0.66, -0.074, 0.084, s * 0.71, -0.058, 0.064, topCol, botCol, 0.012, 0.095);
  return b;
}

function buildAircraftNacelleV3Data() {
  const b = createMeshBuilder();
  const podGrey = [0.42, 0.44, 0.47];
  const carbonBoom = [0.16, 0.18, 0.21];
  const mountLight = [0.74, 0.76, 0.78];
  const copperAccent = [0.62, 0.46, 0.44];
  const motorBell = [0.20, 0.22, 0.26];
  // Wing teardrop fairing pod
  pushFrustumZ(b, -0.095, 0.022, 0.085, 0.016, 12, podGrey, podGrey, true, true);
  // Forward-extending carbon motor shaft boom
  pushFrustumZ(b, -0.215, 0.010, -0.090, 0.012, 10, carbonBoom, carbonBoom, true, true);
  // Rectangular metallic motor/ESC mount block
  pushBox(b, 0, 0.0, -0.195, 0.024, 0.020, 0.026, mountLight);
  pushBox(b, 0, 0.021, -0.195, 0.015, 0.004, 0.016, copperAccent);
  // Brushless motor bell at front of boom
  pushFrustumZ(b, -0.238, 0.021, -0.212, 0.021, 12, motorBell, motorBell, true, true);
  return b;
}

function buildGpsMastV3Data() {
  const b = createMeshBuilder();
  const mastCol = [0.68, 0.70, 0.73];
  const domeCol = [0.84, 0.86, 0.88];
  // Vertical mast pylon + cylindrical white/light-grey GPS mushroom dome
  pushBox(b, 0, 0.055, 0, 0.008, 0.042, 0.008, mastCol);
  pushBox(b, 0, 0.106, 0, 0.032, 0.018, 0.034, domeCol);
  pushBox(b, 0, 0.122, 0, 0.024, 0.006, 0.026, domeCol);
  return b;
}

function buildVTailFinV3Data(side) {
  const b = createMeshBuilder();
  const col = [0.43, 0.45, 0.48];
  const dir = side === 'right' ? 1 : -1;
  pushBox(b, dir * 0.135, 0, -0.015, 0.135, 0.008, 0.052, col, col, col);
  return b;
}

function buildAircraftWingCenterData() {
  const b = createMeshBuilder();
  pushAirfoilSpan(b, -0.045, 0.045, -0.11, 0.14, 0.25, [0.19, 0.45, 0.94], [0.12, 0.23, 0.54]);
  return b;
}

function buildAircraftWingHalfData(side) {
  const b = createMeshBuilder();
  const isRight = side === 'right';
  const topCol = isRight ? [0.23, 0.51, 0.96] : [0.15, 0.39, 0.92];
  const bellyWingCol = [0.12, 0.23, 0.54];
  const bellyStripe = [0.98, 0.80, 0.08];
  const tipCol = isRight ? [0.13, 0.77, 0.37] : [0.94, 0.27, 0.27];
  const s = isRight ? 1 : -1;

  pushAirfoilSpan(b, s * 0.04, s * 0.34, -0.11, 0.14, 0.25, topCol, bellyWingCol);
  pushAirfoilSpan(b, s * 0.34, s * 0.59, -0.11, 0.085, 0.25, topCol, bellyStripe);
  pushAirfoilSpan(b, s * 0.59, s * 0.70, -0.095, 0.13, 0.235, tipCol, tipCol);

  return b;
}

function buildAircraftNacelleData() {
  const b = createMeshBuilder();
  const nacelleCol = [0.20, 0.25, 0.33];
  const cowlCol = [0.58, 0.64, 0.72];
  // Centered at [0, 0, 0] (placed at wing mount [±0.28*spanScale, 0.022, -0.10 - 0.11*(chordScale-1)])
  pushBox(b, 0, 0, 0, 0.032, 0.030, 0.09, nacelleCol, nacelleCol, nacelleCol);
  pushBox(b, 0, 0, -0.095, 0.026, 0.025, 0.015, cowlCol, cowlCol, cowlCol);
  return b;
}

function buildVTailFinData(side) {
  const b = createMeshBuilder();
  const isRight = side === 'right';
  const col = isRight ? [0.98, 0.75, 0.14] : [0.96, 0.62, 0.04];
  const dir = isRight ? 1 : -1;
  // Fin-local coordinates: x in [0, ±0.26], z in [-0.065, +0.035] up to hinge z = +0.035
  pushBox(b, dir * 0.13, 0, -0.015, 0.13, 0.008, 0.050, col, col, col);
  return b;
}

function buildVStabFinData() {
  const b = createMeshBuilder();
  const finCol = [0.96, 0.62, 0.04];
  pushBox(b, 0, 0.12, -0.015, 0.008, 0.12, 0.050, finCol, finCol, finCol);
  return b;
}

function buildRudderSurfaceData() {
  const b = createMeshBuilder();
  const rudCol = [0.99, 0.88, 0.28];
  pushBox(b, 0, 0.12, 0.030, 0.007, 0.115, 0.030, rudCol, rudCol, rudCol);
  return b;
}

function buildHStabData() {
  const b = createMeshBuilder();
  const col = [0.96, 0.66, 0.08];
  pushBox(b, 0, 0, -0.015, 0.25, 0.008, 0.042, col, col, col);
  return b;
}

function buildElevatorData() {
  const b = createMeshBuilder();
  const col = [0.99, 0.88, 0.28];
  pushBox(b, 0, 0, 0.028, 0.24, 0.007, 0.028, col, col, col);
  return b;
}

function buildTailBoomData() {
  const b = createMeshBuilder();
  const col = [0.18, 0.21, 0.27];
  pushBox(b, 0, 0, 0, 0.012, 0.012, 0.21, col, col, col);
  return b;
}

function buildWingletData() {
  const b = createMeshBuilder();
  const col = [0.98, 0.72, 0.12];
  pushBox(b, 0, 0.052, 0, 0.007, 0.055, 0.065, col, col, col);
  return b;
}

function buildFlapData() {
  const b = createMeshBuilder();
  const col = [0.35, 0.62, 0.96];
  pushBox(b, 0, 0, 0.024, 0.125, 0.010, 0.024, col, col, col);
  return b;
}

function buildGearWheelData() {
  const b = createMeshBuilder();
  pushBox(b, 0, 0.045, 0, 0.009, 0.045, 0.011, [0.52, 0.58, 0.66]);
  pushCylinderX(b, -0.016, 0.016, 0, 0, 0.032, 16, [0.09, 0.11, 0.14], [0.12, 0.14, 0.17]);
  pushCylinderX(b, -0.0175, 0.0175, 0, 0, 0.017, 12, [0.68, 0.73, 0.80], [0.76, 0.80, 0.86]);
  return b;
}

function buildModernRunwayData() {
  const b = createMeshBuilder();
  const zSegs = 24;
  for (let i = 0; i < zSegs; i++) {
    const v0 = i / zSegs;
    const v1 = (i + 1) / zSegs;
    const z0 = -120 + v0 * 240;
    const z1 = -120 + v1 * 240;
    pushQuad(b, [-9, 0.012, z1], [9, 0.012, z1], [9, 0.012, z0], [-9, 0.012, z0], 1, 1, 1, [0, v1], [1, v1], [1, v0], [0, v0]);
  }
  return b;
}

function buildModernAirfieldExtrasData(valley = false) {
  const b = createMeshBuilder();
  const blast = valley ? [0.22, 0.21, 0.19] : [0.19, 0.21, 0.25];
  const yellow = [0.96, 0.78, 0.10];
  const apron = valley ? [0.24, 0.23, 0.21] : [0.20, 0.23, 0.28];
  const postCol = [0.35, 0.40, 0.48];
  const cyanGuide = [0.13, 0.83, 0.93];
  const greenGuide = [0.22, 0.85, 0.45];

  // Blast pads beyond thresholds + side shoulder aprons
  pushQuad(b, [-9, 0.010, 126], [9, 0.010, 126], [9, 0.010, 120], [-9, 0.010, 120], blast[0], blast[1], blast[2]);
  pushQuad(b, [-9, 0.010, -120], [9, 0.010, -120], [9, 0.010, -126], [-9, 0.010, -126], blast[0], blast[1], blast[2]);

  // Approach guide chevrons
  for (let i = 0; i < 4; i++) {
    const zTip = 130 + i * 10;
    const c = i === 0 ? greenGuide : cyanGuide;
    pushQuad(b, [-3.4, 0.022, zTip + 4.2], [-2.5, 0.022, zTip + 4.2], [0.0, 0.022, zTip], [-0.5, 0.022, zTip], c[0], c[1], c[2]);
    pushQuad(b, [2.5, 0.022, zTip + 4.2], [3.4, 0.022, zTip + 4.2], [0.5, 0.022, zTip], [0.0, 0.022, zTip], c[0], c[1], c[2]);
  }

  // Runway distance sign posts along east = -11.5 m
  for (const zPos of [100, 50, 0, -50, -100]) {
    pushBox(b, -11.5, 0.45, zPos - 0.85, 0.05, 0.45, 0.05, postCol);
    pushBox(b, -11.5, 0.45, zPos + 0.85, 0.05, 0.45, 0.05, postCol);
  }

  // West Apron & Taxiways (well west of runway & LOS pilot [-28, 110])
  pushQuad(b, [-54, 0.010, 32], [-21, 0.010, 32], [-21, 0.010, -48], [-54, 0.010, -48], apron[0], apron[1], apron[2]);
  pushQuad(b, [-21, 0.011, 24], [-9, 0.011, 24], [-9, 0.011, 14], [-21, 0.011, 14], apron[0], apron[1], apron[2]);
  pushQuad(b, [-21, 0.011, -30], [-9, 0.011, -30], [-9, 0.011, -40], [-21, 0.011, -40], apron[0], apron[1], apron[2]);
  // Yellow taxi centerlines
  pushQuad(b, [-24, 0.015, 19.3], [-9.2, 0.015, 19.3], [-9.2, 0.015, 18.7], [-24, 0.015, 18.7], yellow[0], yellow[1], yellow[2]);
  pushQuad(b, [-24, 0.015, -34.7], [-9.2, 0.015, -34.7], [-9.2, 0.015, -35.3], [-24, 0.015, -35.3], yellow[0], yellow[1], yellow[2]);
  pushQuad(b, [-24.3, 0.015, 24], [-23.7, 0.015, 24], [-23.7, 0.015, -40], [-24.3, 0.015, -40], yellow[0], yellow[1], yellow[2]);

  // Hangar (x = -46, z = -22, outside flight & LOS paths)
  const hWall = valley ? [0.46, 0.34, 0.24] : [0.76, 0.79, 0.83];
  const hRoof = valley ? [0.22, 0.30, 0.24] : [0.19, 0.31, 0.48];
  const hDoor = [0.14, 0.17, 0.22];
  pushBox(b, -46, 3.2, -22, 7.5, 3.2, 9.5, hWall);
  pushBox(b, -46, 6.9, -22, 8.1, 0.65, 10.1, hRoof);
  pushBox(b, -38.45, 2.7, -22, 0.12, 2.7, 7.2, hDoor);

  // ATC Control Tower (x = -44, z = 12)
  const tShaft = valley ? [0.58, 0.52, 0.45] : [0.80, 0.82, 0.85];
  const tGlass = [0.14, 0.36, 0.52];
  pushBox(b, -44, 5.5, 12, 2.2, 5.5, 2.2, tShaft);
  pushBox(b, -44, 11.4, 12, 3.2, 0.55, 3.2, [0.42, 0.45, 0.50]);
  pushBox(b, -44, 13.0, 12, 2.6, 1.15, 2.6, tGlass);
  pushBox(b, -44, 14.5, 12, 3.3, 0.35, 3.3, hRoof);

  return b;
}

function buildRadarDishData() {
  const b = createMeshBuilder();
  pushBox(b, 0, 0.4, 0, 0.12, 0.45, 0.12, [0.58, 0.62, 0.68]);
  pushBox(b, 0, 0.9, 0, 1.35, 0.28, 0.12, [0.92, 0.95, 0.98]);
  pushBox(b, 0, 0.9, -0.08, 0.95, 0.12, 0.05, [0.95, 0.42, 0.14]);
  return b;
}

// Keep a single VAO / index buffer for the grove. Nearby bearings are
// contiguous so adjacent visible trees can be drawn in one call.
function groupAirfieldTrees(mesh, starts) {
  const indices = mesh.idx;
  const ranges = starts.map((start, i) => {
    const end = starts[i + 1] ?? indices.length;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let j = start; j < end; j++) {
      const v = indices[j] * 3;
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], mesh.pos[v + k] - 0.01);
        max[k] = Math.max(max[k], mesh.pos[v + k] + 0.01);
      }
    }
    return { start, end, min, max, bearing: Math.atan2(min[0] + max[0], -min[2] - max[2]) };
  });
  ranges.sort((a, b) => a.bearing - b.bearing);
  mesh.idx = [];
  mesh.treeRanges = [];
  for (const { start, end, min, max } of ranges) {
    for (let i = start; i < end; i++) mesh.idx.push(indices[i]);
    mesh.treeRanges.push({ min, max, end: mesh.idx.length });
  }
  return mesh;
}

function buildPerimeterTreesData(valley = false) {
  const b = createMeshBuilder();
  const starts = [];
  const trunkCol = [0.32, 0.20, 0.12];
  const foliageDark = valley ? [0.09, 0.22, 0.12] : [0.12, 0.28, 0.13];
  const foliageA = valley ? [0.12, 0.28, 0.14] : [0.16, 0.36, 0.16];
  const foliageB = valley ? [0.18, 0.36, 0.18] : [0.23, 0.46, 0.20];
  let seed = valley ? 0x91827364 : 0x13572468;
  const rnd = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const clusters = [
    [-110, 0, 40, 260, 28],
    [155, 0, 55, 290, 26],
    [0, -240, 220, 90, 22],
    [-95, 210, 60, 70, 12],
    [95, 210, 60, 70, 12],
  ];
  for (const [cx, cz, rx, rz, count] of clusters) {
    for (let i = 0; i < count; i++) {
      const tx = cx + (rnd() - 0.5) * 2 * rx;
      const tz = cz + (rnd() - 0.5) * 2 * rz;
      if (Math.abs(tx) < 72 && Math.abs(tz) < 185) continue;
      if (tx > 55 && tx < 120 && tz > -65 && tz < -15) continue;
      const h = (valley ? 6.8 : 5.4) + rnd() * 5.2;
      const rCanopy = 1.7 + rnd() * 1.3;
      const fCol = rnd() > 0.5 ? foliageA : foliageB;
      starts.push(b.idx.length);
      pushConeY(b, tx, 0, h * 0.40, tz, 0.26, 0.20, 6, trunkCol);
      pushConeY(b, tx, h * 0.26, h * 0.62, tz, rCanopy, rCanopy * 0.42, 6, foliageDark, fCol);
      pushConeY(b, tx, h * 0.50, h * 0.82, tz, rCanopy * 0.78, rCanopy * 0.28, 6, foliageDark, fCol);
      pushConeY(b, tx, h * 0.70, h * 1.04, tz, rCanopy * 0.48, 0.04, 6, fCol);
    }
  }
  return groupAirfieldTrees(b, starts);
}

function buildAlpineMountainsData(valley = false) {
  const b = createMeshBuilder();
  const segs = 64;
  const radii = valley ? [500, 650, 820, 1020, 1240, 1440] : [700, 860, 1040, 1220, 1380];
  const nr = radii.length;
  const ringProfile = valley ? [0.0, 0.48, 0.96, 1.0, 0.62, 0.0] : [0.0, 0.55, 1.0, 0.68, 0.0];
  const baseCol = valley ? [0.16, 0.28, 0.17] : [0.20, 0.34, 0.22];
  const slopeCol = valley ? [0.27, 0.33, 0.24] : [0.28, 0.38, 0.28];
  const rockCol = valley ? [0.43, 0.43, 0.46] : [0.40, 0.44, 0.47];
  const snowCol = [0.92, 0.95, 0.98];

  const ridgeH = (a, ri) => {
    const prof = ringProfile[ri];
    if (prof <= 0) return 0;
    const baseAmp = valley ? (0.45 + 0.90 * Math.pow(Math.abs(Math.cos(a)), 1.5)) : 1.0;
    const n1 = Math.sin(a * 3.0 + 0.6) * 0.5 + 0.5;
    const n2 = Math.sin(a * 7.0 - 1.3 + ri * 0.5) * 0.5 + 0.5;
    const n3 = Math.cos(a * 13.0 + 2.1 - ri * 0.4) * 0.5 + 0.5;
    const peak = (valley ? 115 : 58) * baseAmp * (0.40 + 0.36 * n1 + 0.16 * n2 + 0.08 * n3);
    return peak * prof;
  };

  const verts = [];
  for (let ri = 0; ri < nr; ri++) {
    const r = radii[ri];
    const row = [];
    for (let si = 0; si <= segs; si++) {
      const a = (si / segs) * Math.PI * 2;
      const y = ridgeH(a, ri);
      const da = 0.03;
      const dHda = (ridgeH(a + da, ri) - ridgeH(a - da, ri)) / (2 * da * r);
      const rPrev = radii[Math.max(0, ri - 1)];
      const rNext = radii[Math.min(nr - 1, ri + 1)];
      const dHdr = (ridgeH(a, Math.min(nr - 1, ri + 1)) - ridgeH(a, Math.max(0, ri - 1))) / Math.max(1, rNext - rPrev);
      const ca = Math.cos(a), sa = Math.sin(a);
      const nxRaw = -dHdr * ca + dHda * sa;
      const nyRaw = 1.0;
      const nzRaw = -dHdr * sa - dHda * ca;
      const invLen = 1 / Math.hypot(nxRaw, nyRaw, nzRaw);
      const elev = clamp(y / (valley ? 110 : 54), 0, 1);
      const col = elev < 0.35
        ? baseCol.map((c, k) => lerp(c, slopeCol[k], elev / 0.35))
        : elev < 0.72
          ? slopeCol.map((c, k) => lerp(c, rockCol[k], (elev - 0.35) / 0.37))
          : rockCol.map((c, k) => lerp(c, snowCol[k], (elev - 0.72) / 0.28));
      const yPos = ringProfile[ri] <= 0 ? -0.5 : y;
      row.push(pushVertex(b, ca * r, yPos, sa * r, nxRaw * invLen, nyRaw * invLen, nzRaw * invLen, col[0], col[1], col[2]));
    }
    verts.push(row);
  }
  for (let ri = 0; ri < nr - 1; ri++) {
    for (let si = 0; si < segs; si++) {
      const a0 = verts[ri][si];
      const a1 = verts[ri][si + 1];
      const b0 = verts[ri + 1][si];
      const b1 = verts[ri + 1][si + 1];
      b.idx.push(a0, b0, a1, a1, b0, b1);
    }
  }
  return b;
}

function buildPapiHousingData() {
  const b = createMeshBuilder();
  const metal = [0.18, 0.21, 0.26];
  const hood = [0.11, 0.13, 0.17];
  for (let i = 0; i < 4; i++) {
    const x = -16.8 + i * 1.25;
    pushBox(b, x, 0.28, 82.0, 0.46, 0.28, 0.45, hood, metal);
    pushBox(b, x, 0.14, 82.0, 0.08, 0.14, 0.08, [0.45, 0.48, 0.52]);
  }
  return b;
}

function buildPapiLampData() {
  const b = createMeshBuilder();
  pushBox(b, 0, 0, 0, 0.30, 0.16, 0.05, [1, 1, 1]);
  return b;
}

function buildMarmaraAlsHardwareData() {
  const b = createMeshBuilder();
  const pole = [0.34, 0.38, 0.44];
  const hood = [0.14, 0.16, 0.20];
  // Low-profile centerline approach stanchions & dark glare hoods leading in from +Z south
  for (let i = 1; i <= 7; i++) {
    const z = -RUNWAY_SPEC.thresholdNorth + 9 * i;
    const halfBar = i === 4 ? 3 : 0;
    for (let j = -halfBar; j <= halfBar; j++) {
      const lx = j * 1.6;
      pushBox(b, lx, 0.14, z, 0.04, 0.14, 0.04, pole);
      pushBox(b, lx, 0.29, z - 0.03, 0.22, 0.12, 0.08, hood);
    }
  }
  return b;
}

function buildMarmaraAlsLampsData() {
  const b = createMeshBuilder();
  const lamp = [1, 0.97, 0.88];
  // Forward-facing (+Z) warm white approach lamp lenses (separate from hardware so hoods stay dark)
  for (let i = 1; i <= 7; i++) {
    const z = -RUNWAY_SPEC.thresholdNorth + 9 * i;
    const halfBar = i === 4 ? 3 : 0;
    for (let j = -halfBar; j <= halfBar; j++) {
      const lx = j * 1.6;
      pushBox(b, lx, 0.29, z + 0.06, 0.18, 0.09, 0.03, lamp);
    }
  }
  return b;
}

function buildMarmaraCampusData() {
  const b = createMeshBuilder();
  const stoneWarm = [0.85, 0.81, 0.73];
  const stoneTrim = [0.68, 0.64, 0.57];
  const marmaraNavy = [0.06, 0.24, 0.46];
  const marmaraTurq = [0.09, 0.48, 0.58];
  const glass = [0.14, 0.31, 0.44];
  const roofSlate = [0.34, 0.37, 0.42];
  const domeLead = [0.46, 0.49, 0.54];
  const goldCol = [0.92, 0.74, 0.22];
  const solarPv = [0.08, 0.16, 0.30];
  const plazaStone = [0.76, 0.74, 0.69];
  const asphaltWalk = [0.22, 0.25, 0.29];
  const yellow = [0.96, 0.78, 0.10];
  const white = [0.92, 0.94, 0.96];
  const cyanGuide = [0.13, 0.83, 0.93];
  const greenGuide = [0.22, 0.85, 0.45];

  // Runway blast pads, approach chevrons, sign posts & UAV hangar apron
  pushQuad(b, [-9, 0.010, 126], [9, 0.010, 126], [9, 0.010, 120], [-9, 0.010, 120], [0.19, 0.21, 0.25][0], 0.21, 0.25);
  pushQuad(b, [-9, 0.010, -120], [9, 0.010, -120], [9, 0.010, -126], [-9, 0.010, -126], [0.19, 0.21, 0.25][0], 0.21, 0.25);
  for (let i = 0; i < 4; i++) {
    const zTip = 130 + i * 10;
    const c = i === 0 ? greenGuide : cyanGuide;
    pushQuad(b, [-3.4, 0.022, zTip + 4.2], [-2.5, 0.022, zTip + 4.2], [0.0, 0.022, zTip], [-0.5, 0.022, zTip], c[0], c[1], c[2]);
    pushQuad(b, [2.5, 0.022, zTip + 4.2], [3.4, 0.022, zTip + 4.2], [0.5, 0.022, zTip], [0.0, 0.022, zTip], c[0], c[1], c[2]);
  }
  const postCol = [0.35, 0.40, 0.48];
  for (const zPos of [100, 50, 0, -50, -100]) {
    pushBox(b, -11.5, 0.45, zPos - 0.85, 0.05, 0.45, 0.05, postCol);
    pushBox(b, -11.5, 0.45, zPos + 0.85, 0.05, 0.45, 0.05, postCol);
  }

  // Campus main ceremonial ring road & west UAV apron
  pushQuad(b, [-54, 0.010, 32], [-21, 0.010, 32], [-21, 0.010, -16], [-54, 0.010, -16], asphaltWalk[0], asphaltWalk[1], asphaltWalk[2]);
  pushQuad(b, [-21, 0.011, 20], [-9, 0.011, 20], [-9, 0.011, 10], [-21, 0.011, 10], asphaltWalk[0], asphaltWalk[1], asphaltWalk[2]);
  pushQuad(b, [-24, 0.015, 15.3], [-9.2, 0.015, 15.3], [-9.2, 0.015, 14.7], [-24, 0.015, 14.7], yellow[0], yellow[1], yellow[2]);
  // Central campus promenade boulevard (west of runway, north-south)
  pushQuad(b, [-58, 0.008, 70], [-51, 0.008, 70], [-51, 0.008, -115], [-58, 0.008, -115], plazaStone[0], plazaStone[1], plazaStone[2]);
  pushQuad(b, [-125, 0.008, -68], [-55, 0.008, -68], [-55, 0.008, -76], [-125, 0.008, -76], plazaStone[0], plazaStone[1], plazaStone[2]);

  // SuperNova / Marmara İHA Hangarı (x = -46, z = 10)
  pushBox(b, -46, 2.7, 10, 6.5, 2.7, 8.0, stoneWarm);
  pushBox(b, -46, 5.8, 10, 7.0, 0.55, 8.6, marmaraNavy);
  pushBox(b, -39.4, 2.3, 10, 0.14, 2.3, 6.2, [0.15, 0.18, 0.24]);
  pushBox(b, -46, 6.55, 10, 4.8, 0.15, 6.0, solarPv);

  // Horizontal Seljuk-courtyard Faculty Builder (with PV rooftop solar arrays + central courtyard pool)
  const addCourtyardFaculty = (cx, cz, halfW, halfD, h, accentCol) => {
    pushQuad(b, [cx - halfW, 0.014, cz + halfD], [cx + halfW, 0.014, cz + halfD], [cx + halfW, 0.014, cz - halfD], [cx - halfW, 0.014, cz - halfD], plazaStone[0], plazaStone[1], plazaStone[2]);
    // Reflective fountain pool in inner courtyard
    pushQuad(b, [cx - 5, 0.020, cz + 5], [cx + 5, 0.020, cz + 5], [cx + 5, 0.020, cz - 5], [cx - 5, 0.020, cz - 5], 0.10, 0.42, 0.62);
    const wingT = 4.5;
    const armW = halfW;
    const armD = halfD;
    // North & South wings
    for (const s of [-1, 1]) {
      pushBox(b, cx, h * 0.5, cz + s * (armD - wingT), armW, h * 0.5, wingT, stoneWarm);
      pushBox(b, cx, h * 0.54, cz + s * (armD - wingT), armW + 0.12, h * 0.24, wingT + 0.12, glass);
      pushBox(b, cx, h + 0.3, cz + s * (armD - wingT), armW + 0.5, 0.3, wingT + 0.5, roofSlate);
      pushBox(b, cx, h + 0.72, cz + s * (armD - wingT), armW * 0.7, 0.12, 2.2, solarPv);
    }
    // East & West wings
    for (const s of [-1, 1]) {
      pushBox(b, cx + s * (armW - wingT), h * 0.5, cz, wingT, h * 0.5, armD - wingT * 1.9, stoneWarm);
      pushBox(b, cx + s * (armW - wingT), h * 0.54, cz, wingT + 0.12, h * 0.24, armD - wingT * 1.9, glass);
      pushBox(b, cx + s * (armW - wingT), h + 0.3, cz, wingT + 0.5, 0.3, armD - wingT * 1.8, roofSlate);
    }
    // Traditional Neo-Seljuk Taçkapı portal facing runway (+X)
    pushBox(b, cx + armW + 0.4, h * 0.62, cz, 1.1, h * 0.62, 4.2, accentCol);
    pushBox(b, cx + armW + 0.7, h * 0.44, cz, 0.9, h * 0.44, 2.5, stoneTrim);
  };

  // Mühendislik ve Teknoloji Fakülteleri Külliyesi (x = -82, z = -34)
  addCourtyardFaculty(-82, -34, 21, 20, 9.2, marmaraNavy);
  // Tıp ve Sağlık Bilimleri Fakültesi Blokları (x = -88, z = +42)
  addCourtyardFaculty(-88, 42, 18, 17, 8.6, marmaraTurq);

  // Rektörlük & Kongre-Kültür Merkezi (x = -56, z = -98) + Türk & Marmara Bayrakları
  pushBox(b, -56, 5.2, -98, 12, 5.2, 8.5, stoneWarm);
  pushBox(b, -56, 5.8, -98, 12.15, 2.2, 8.65, glass);
  pushBox(b, -56, 10.75, -98, 12.8, 0.4, 9.2, marmaraNavy);
  pushBox(b, -42, 6.5, -92, 0.10, 6.5, 0.10, white);
  pushBox(b, -40.7, 12.1, -92, 1.3, 0.85, 0.05, [0.88, 0.10, 0.12]); // Turkish Flag
  pushBox(b, -42, 6.5, -104, 0.10, 6.5, 0.10, white);
  pushBox(b, -40.7, 12.1, -104, 1.3, 0.85, 0.05, marmaraNavy); // Marmara Flag

  // Külliye Camii (Campus Mosque: x = -114, z = -88) — Ana Kubbe + 4 Köşe Kubbesi + Çift Silindirik Minare
  const mx = -114, mz = -88;
  pushQuad(b, [mx - 18, 0.02, mz + 18], [mx + 18, 0.02, mz + 18], [mx + 18, 0.02, mz - 18], [mx - 18, 0.02, mz - 18], plazaStone[0], plazaStone[1], plazaStone[2]);
  pushBox(b, mx, 5.5, mz, 11.5, 5.5, 11.5, stoneWarm);
  pushBox(b, mx, 11.8, mz, 8.8, 1.4, 8.8, stoneTrim);
  pushSphere(b, mx, 13.0, mz, 7.8, 10, 18, domeLead);
  pushBox(b, mx, 21.6, mz, 0.20, 1.1, 0.20, goldCol);
  for (const sx of [-7.8, 7.8]) {
    for (const sz of [-7.8, 7.8]) {
      pushSphere(b, mx + sx, 11.4, mz + sz, 2.7, 7, 12, domeLead);
    }
  }
  for (const sz of [-13.2, 13.2]) {
    const mnx = mx + 11.5, mnz = mz + sz;
    pushBox(b, mnx, 2.5, mnz, 1.45, 2.5, 1.45, stoneTrim);
    pushConeY(b, mnx, 5.0, 26.8, mnz, 1.05, 0.90, 10, stoneWarm);
    pushConeY(b, mnx, 21.6, 22.4, mnz, 1.48, 1.48, 10, stoneTrim);
    pushConeY(b, mnx, 26.1, 26.8, mnz, 1.32, 1.32, 10, stoneTrim);
    pushConeY(b, mnx, 26.8, 33.2, mnz, 0.95, 0.05, 10, domeLead);
    pushBox(b, mnx, 33.8, mnz, 0.12, 0.75, 0.12, goldCol);
  }

  // Kampüs Spor Kompleksi (x = +38, z = +48..+92, cleanly east of runway & south of East Towers)
  const fx = 38, fz = 48;
  const pitchDark = [0.12, 0.42, 0.16];
  const pitchLight = [0.17, 0.50, 0.20];
  for (let s = -4; s < 4; s++) {
    const z0 = fz + s * 5.0, z1 = z0 + 5.0;
    const pCol = (s & 1) === 0 ? pitchDark : pitchLight;
    pushQuad(b, [fx - 12, 0.015, z1], [fx + 12, 0.015, z1], [fx + 12, 0.015, z0], [fx - 12, 0.015, z0], pCol[0], pCol[1], pCol[2]);
  }
  // White pitch markings + goal frames + 4 corner stadium light masts
  pushQuad(b, [fx - 12, 0.019, fz + 0.3], [fx + 12, 0.019, fz + 0.3], [fx + 12, 0.019, fz - 0.3], [fx - 12, 0.019, fz - 0.3], white[0], white[1], white[2]);
  pushQuad(b, [fx - 12, 0.019, fz + 20], [fx - 11.4, 0.019, fz + 20], [fx - 11.4, 0.019, fz - 20], [fx - 12, 0.019, fz - 20], white[0], white[1], white[2]);
  pushQuad(b, [fx + 11.4, 0.019, fz + 20], [fx + 12, 0.019, fz + 20], [fx + 12, 0.019, fz - 20], [fx + 11.4, 0.019, fz - 20], white[0], white[1], white[2]);
  for (const sx of [-14, 14]) {
    for (const sz of [-18, 18]) {
      pushBox(b, fx + sx, 5.0, fz + sz, 0.22, 5.0, 0.22, [0.46, 0.50, 0.56]);
      pushBox(b, fx + sx, 10.2, fz + sz, 0.9, 0.45, 0.4, white);
    }
  }
  // Outdoor Basketball Court (x = +38, z = +88)
  pushQuad(b, [fx - 11, 0.015, 96], [fx + 11, 0.015, 96], [fx + 11, 0.015, 76], [fx - 11, 0.015, 76], [0.58, 0.26, 0.18][0], 0.26, 0.18);
  pushQuad(b, [fx - 7, 0.018, 92], [fx + 7, 0.018, 92], [fx + 7, 0.018, 80], [fx - 7, 0.018, 80], [0.16, 0.35, 0.55][0], 0.35, 0.55);

  return b;
}

function buildMarmaraTreesData() {
  const b = createMeshBuilder();
  const starts = [];
  const trunkCol = [0.32, 0.20, 0.12];
  const cypressDark = [0.08, 0.21, 0.11];
  const cypress = [0.11, 0.28, 0.14];
  const pine = [0.16, 0.37, 0.16];
  let seed = 0x557799BB;
  const rnd = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let z = -110; z <= 65; z += 18) {
    for (const x of [-62, -110]) {
      starts.push(b.idx.length);
      pushConeY(b, x, 0, 2.6, z, 0.22, 0.16, 6, trunkCol);
      pushConeY(b, x, 1.8, 7.6, z, 1.05, 0.08, 6, cypressDark, cypress);
    }
  }
  const clusters = [
    [-155, -20, 40, 200, 26],
    [150, 10, 50, 220, 24],
    [-20, -220, 190, 65, 22],
  ];
  for (const [cx, cz, rx, rz, count] of clusters) {
    for (let i = 0; i < count; i++) {
      const tx = cx + (rnd() - 0.5) * 2 * rx;
      const tz = cz + (rnd() - 0.5) * 2 * rz;
      if (Math.abs(tx) < 42 && Math.abs(tz) < 165) continue;
      if (tx > 55 && tx < 120 && tz > -65 && tz < -15) continue;
      const h = 5.5 + rnd() * 4.5;
      const rCanopy = 1.6 + rnd() * 1.1;
      const col = rnd() > 0.35 ? pine : cypress;
      starts.push(b.idx.length);
      pushConeY(b, tx, 0, h * 0.38, tz, 0.24, 0.18, 6, trunkCol);
      pushConeY(b, tx, h * 0.26, h * 0.64, tz, rCanopy, rCanopy * 0.40, 6, cypressDark, col);
      pushConeY(b, tx, h * 0.52, h * 1.02, tz, rCanopy * 0.72, 0.06, 6, cypressDark, col);
    }
  }
  return groupAirfieldTrees(b, starts);
}

function buildMarmaraHorizonData() {
  const b = createMeshBuilder();
  const segs = 64;
  const radii = [660, 820, 1000, 1200, 1420];
  const nr = radii.length;
  const ringProfile = [0.0, 0.52, 1.0, 0.65, 0.0];
  const aydosBase = [0.18, 0.32, 0.17];
  const aydosPeak = [0.30, 0.43, 0.28];
  const adalarCol = [0.22, 0.31, 0.32];
  const adalarPeak = [0.36, 0.44, 0.44];

  const ridgeH = (a, ri) => {
    const prof = ringProfile[ri];
    if (prof <= 0) return 0;
    const seaBlend = smoothstep(0.08, 0.38, Math.sin(a));
    const hill = 0.48 + 0.32 * (Math.sin(a * 3.0 - 0.6) * 0.5 + 0.5) + 0.20 * (Math.cos(a * 6.0 + 0.4) * 0.5 + 0.5);
    const landH = 64 * hill * prof;
    // Sculpted Princes' Islands silhouette rising smoothly across distant southern horizon
    const island = Math.max(0, Math.sin((a - 0.35) * 5.2)) * (0.65 + 0.35 * Math.cos(a * 9.0));
    const seaH = 28 * island * prof;
    return lerp(landH, seaH, seaBlend);
  };

  const verts = [];
  const heights = [];
  for (let ri = 0; ri < nr; ri++) {
    const r = radii[ri];
    const row = [];
    const hRow = [];
    for (let si = 0; si <= segs; si++) {
      const a = (si / segs) * Math.PI * 2;
      const y = ridgeH(a, ri);
      const da = 0.03;
      const dHda = (ridgeH(a + da, ri) - ridgeH(a - da, ri)) / (2 * da * r);
      const rPrev = radii[Math.max(0, ri - 1)];
      const rNext = radii[Math.min(nr - 1, ri + 1)];
      const dHdr = (ridgeH(a, Math.min(nr - 1, ri + 1)) - ridgeH(a, Math.max(0, ri - 1))) / Math.max(1, rNext - rPrev);
      const ca = Math.cos(a), sa = Math.sin(a);
      const nxRaw = -dHdr * ca + dHda * sa;
      const nyRaw = 1.0;
      const nzRaw = -dHdr * sa - dHda * ca;
      const invLen = 1 / Math.hypot(nxRaw, nyRaw, nzRaw);
      const seaBlend = smoothstep(0.08, 0.38, sa);
      const cBase = aydosBase.map((c, k) => lerp(c, adalarCol[k], seaBlend));
      const cPeak = aydosPeak.map((c, k) => lerp(c, adalarPeak[k], seaBlend));
      const t = clamp(y / lerp(60, 26, seaBlend), 0, 1);
      const col = cBase.map((c, k) => lerp(c, cPeak[k], t));
      const yPos = y < 0.25 ? -0.8 : y;
      hRow.push(y);
      row.push(pushVertex(b, ca * r, yPos, sa * r, nxRaw * invLen, nyRaw * invLen, nzRaw * invLen, col[0], col[1], col[2]));
    }
    verts.push(row);
    heights.push(hRow);
  }
  for (let ri = 0; ri < nr - 1; ri++) {
    for (let si = 0; si < segs; si++) {
      if (
        heights[ri][si] < 0.25 &&
        heights[ri][si + 1] < 0.25 &&
        heights[ri + 1][si] < 0.25 &&
        heights[ri + 1][si + 1] < 0.25
      ) {
        continue;
      }
      const a0 = verts[ri][si];
      const a1 = verts[ri][si + 1];
      const b0 = verts[ri + 1][si];
      const b1 = verts[ri + 1][si + 1];
      b.idx.push(a0, b0, a1, a1, b0, b1);
    }
  }
  return b;
}

function buildTargetUavBodyData() {
  // High-contrast orange (#f97316) & crimson (#dc2626) Teknofest Savaşan İHA Target UAV
  const b = createMeshBuilder();
  const orange = [0.98, 0.45, 0.09];
  const crimson = [0.86, 0.15, 0.15];
  const darkBelly = [0.18, 0.12, 0.14];
  const canopyCol = [0.05, 0.07, 0.12];
  const cowlCol = [0.24, 0.24, 0.28];

  const sections = [
    { z: -0.56, rx: 0.016, ry: 0.016, cy: 0.00, colTop: crimson, colBot: crimson },
    { z: -0.42, rx: 0.054, ry: 0.048, cy: 0.00, colTop: crimson, colBot: crimson },
    { z: -0.22, rx: 0.070, ry: 0.060, cy: 0.00, colTop: orange, colBot: darkBelly },
    { z: 0.14, rx: 0.070, ry: 0.060, cy: 0.00, colTop: orange, colBot: darkBelly },
    { z: 0.38, rx: 0.042, ry: 0.038, cy: 0.01, colTop: orange, colBot: darkBelly },
    { z: 0.62, rx: 0.024, ry: 0.024, cy: 0.02, colTop: crimson, colBot: darkBelly },
  ];

  const segs = 8;
  for (let s = 0; s < sections.length - 1; s++) {
    const A = sections[s], B = sections[s + 1];
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = (j / segs) * Math.PI * 2;
      const sinMid = Math.sin(0.5 * (a0 + a1));
      const cA = sinMid >= 0 ? A.colTop : A.colBot;
      const cB = sinMid >= 0 ? B.colTop : B.colBot;

      const p0 = [Math.cos(a0) * A.rx, A.cy + Math.sin(a0) * A.ry, A.z];
      const p1 = [Math.cos(a1) * A.rx, A.cy + Math.sin(a1) * A.ry, A.z];
      const p2 = [Math.cos(a1) * B.rx, B.cy + Math.sin(a1) * B.ry, B.z];
      const p3 = [Math.cos(a0) * B.rx, B.cy + Math.sin(a0) * B.ry, B.z];

      const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
      const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;

      const i0 = pushVertex(b, p0[0], p0[1], p0[2], nx, ny, nz, cA[0], cA[1], cA[2]);
      const i1 = pushVertex(b, p1[0], p1[1], p1[2], nx, ny, nz, cA[0], cA[1], cA[2]);
      const i2 = pushVertex(b, p2[0], p2[1], p2[2], nx, ny, nz, cB[0], cB[1], cB[2]);
      const i3 = pushVertex(b, p3[0], p3[1], p3[2], nx, ny, nz, cB[0], cB[1], cB[2]);
      b.idx.push(i0, i1, i2, i0, i2, i3);
    }
  }
  const aft = sections[sections.length - 1];
  pushBox(b, 0, aft.cy, aft.z, aft.rx * 0.7, aft.ry * 0.7, 0.01, crimson);
  pushBox(b, 0, 0.058, -0.20, 0.044, 0.028, 0.125, canopyCol, canopyCol, canopyCol);
  pushBox(b, 0, 0.0, -0.57, 0.026, 0.026, 0.015, cowlCol, cowlCol, cowlCol);

  // Main wing (1.45 m span, high-contrast orange with crimson outer tips)
  pushBox(b, 0, 0.018, 0.02, 0.56, 0.016, 0.125, orange, orange, darkBelly);
  pushBox(b, -0.64, 0.022, 0.025, 0.09, 0.015, 0.11, crimson, crimson, crimson);
  pushBox(b, 0.64, 0.022, 0.025, 0.09, 0.015, 0.11, crimson, crimson, crimson);

  // Conventional high-visibility crimson horizontal & vertical tailplane
  pushBox(b, 0, 0.025, 0.56, 0.25, 0.010, 0.065, crimson, crimson, darkBelly);
  pushBox(b, 0, 0.11, 0.56, 0.010, 0.095, 0.065, crimson, orange, crimson);

  return b;
}

function buildUnitSphereData(radius, col) {
  const b = createMeshBuilder();
  pushSphere(b, 0, 0, 0, radius, 8, 12, col);
  return b;
}

function buildAileronData(
  colMain = [0.58, 0.77, 0.99],
  colTop = [0.85, 0.92, 1.0],
  colBot = [0.22, 0.38, 0.72]
) {
  const b = createMeshBuilder();
  // Local to hinge line at z = 0: span x in [-0.12, +0.12], chord z in [0, +0.055]
  pushBox(b, 0, 0, 0.0275, 0.12, 0.011, 0.0275, colMain, colTop, colBot);
  return b;
}

function buildTaileronData(
  side,
  colMain = [0.99, 0.88, 0.28],
  colTop = [1.0, 0.95, 0.55],
  colBot = [0.96, 0.70, 0.08]
) {
  const b = createMeshBuilder();
  // In fin-local space centered at hinge z = +0.035 -> trailing edge z in [0.035, 0.095]
  const dir = side === 'right' ? 1 : -1;
  const cx = dir * 0.13;
  pushBox(b, cx, 0, 0.065, 0.125, 0.008, 0.030, colMain, colTop, colBot);
  return b;
}

function buildPropBladesData(carbonOnly = false) {
  const b = createMeshBuilder();
  // 2-blade propeller along X in local XY plane (radius 0.12 m), centered at [0,0,0]
  const bladeCol = carbonOnly ? [0.13, 0.14, 0.16] : [0.14, 0.17, 0.22];
  const tipCol = carbonOnly ? [0.16, 0.18, 0.20] : [0.98, 0.80, 0.08];
  const hubCol = carbonOnly ? [0.22, 0.24, 0.28] : [0.85, 0.88, 0.92];
  pushBox(b, 0, 0, 0, 0.095, 0.011, 0.004, bladeCol);
  pushBox(b, -0.108, 0, 0, 0.014, 0.010, 0.004, tipCol);
  pushBox(b, 0.108, 0, 0, 0.014, 0.010, 0.004, tipCol);
  // Hub spinner
  pushBox(b, 0, 0, -0.008, 0.014, 0.014, 0.014, hubCol);
  return b;
}

function buildPropBlurDiscData() {
  const b = createMeshBuilder();
  const segs = 24, r = 0.12;
  const col = [1, 1, 1];
  const cFront = pushVertex(b, 0, 0, 0.001, 0, 0, 1, col[0], col[1], col[2], 0.5, 0.5);
  const cBack = pushVertex(b, 0, 0, -0.001, 0, 0, -1, col[0], col[1], col[2], 0.5, 0.5);
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const ca0 = Math.cos(a0), sa0 = Math.sin(a0);
    const ca1 = Math.cos(a1), sa1 = Math.sin(a1);
    const f0 = pushVertex(b, ca0 * r, sa0 * r, 0.001, 0, 0, 1, col[0], col[1], col[2], 0.5 + 0.5 * ca0, 0.5 + 0.5 * sa0);
    const f1 = pushVertex(b, ca1 * r, sa1 * r, 0.001, 0, 0, 1, col[0], col[1], col[2], 0.5 + 0.5 * ca1, 0.5 + 0.5 * sa1);
    b.idx.push(cFront, f0, f1);
    const b0 = pushVertex(b, ca0 * r, sa0 * r, -0.001, 0, 0, -1, col[0], col[1], col[2], 0.5 + 0.5 * ca0, 0.5 + 0.5 * sa0);
    const b1 = pushVertex(b, ca1 * r, sa1 * r, -0.001, 0, 0, -1, col[0], col[1], col[2], 0.5 + 0.5 * ca1, 0.5 + 0.5 * sa1);
    b.idx.push(cBack, b1, b0);
  }
  return b;
}

function buildGateRingData() {
  const b = createMeshBuilder();
  const segs = 16;
  const R = 1.0, tube = 0.075;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const xm = Math.cos(0.5 * (a0 + a1)) * R;
    const ym = Math.sin(0.5 * (a0 + a1)) * R;
    const dx = Math.cos(a1) * R - Math.cos(a0) * R;
    const dy = Math.sin(a1) * R - Math.sin(a0) * R;
    const segLen = Math.hypot(dx, dy);
    // Build segment box oriented tangentially in XY plane
    const tx = dx / segLen, ty = dy / segLen;
    const nx = -ty, ny = tx;
    const halfL = segLen * 0.54;
    const p0 = [xm - tx * halfL - nx * tube, ym - ty * halfL - ny * tube, tube];
    const p1 = [xm + tx * halfL - nx * tube, ym + ty * halfL - ny * tube, tube];
    const p2 = [xm + tx * halfL + nx * tube, ym + ty * halfL + ny * tube, tube];
    const p3 = [xm - tx * halfL + nx * tube, ym - ty * halfL + ny * tube, tube];
    const q0 = [p0[0], p0[1], -tube];
    const q1 = [p1[0], p1[1], -tube];
    const q2 = [p2[0], p2[1], -tube];
    const q3 = [p3[0], p3[1], -tube];
    pushQuad(b, p0, p1, p2, p3, 1, 1, 1);
    pushQuad(b, q3, q2, q1, q0, 1, 1, 1);
    pushQuad(b, q0, q1, p1, p0, 1, 1, 1);
    pushQuad(b, p3, p2, q2, q3, 1, 1, 1);
  }
  return b;
}

function buildArrowData() {
  const b = createMeshBuilder();
  // Forward chevron arrow pointing -Z
  pushBox(b, 0, 0, 0.15, 0.08, 0.05, 0.25, [1, 1, 1]);
  // Left & right swept arrowhead blades
  pushBox(b, -0.11, 0, -0.22, 0.07, 0.045, 0.18, [1, 1, 1]);
  pushBox(b, 0.11, 0, -0.22, 0.07, 0.045, 0.18, [1, 1, 1]);
  pushBox(b, 0, 0, -0.34, 0.09, 0.05, 0.12, [1, 1, 1]);
  return b;
}

function buildBeaconPillarData() {
  const b = createMeshBuilder();
  // Vertical translucent beacon pillar along Y [0..14]
  pushBox(b, 0, 7.0, 0, 0.22, 7.0, 0.22, [1, 1, 1]);
  return b;
}

function buildDiamondData() {
  const b = createMeshBuilder();
  const top = [0, 0.85, 0], bot = [0, -0.85, 0];
  const pts = [[0.55, 0, 0], [0, 0, 0.55], [-0.55, 0, 0], [0, 0, -0.55]];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    pushQuad(b, pts[i], pts[j], top, top, 1, 1, 1);
    pushQuad(b, pts[j], pts[i], bot, bot, 1, 1, 1);
  }
  return b;
}

// ============================================================================
// WebGL2 Renderer & Canvas2D HUD Class
// ============================================================================

export class VTailRenderer {
  constructor(webglCanvas, hudCanvas, opts = {}) {
    this.webglCanvas = webglCanvas || null;
    this.hudCanvas = hudCanvas || null;
    this.hudCtx = this.hudCanvas?.getContext?.('2d') ?? null;

    const rawPowerPref = typeof opts?.powerPreference === 'string' ? opts.powerPreference : 'high-performance';
    this._powerPreference = (rawPowerPref === 'low-power' || rawPowerPref === 'default' || rawPowerPref === 'high-performance')
      ? rawPowerPref
      : 'high-performance';
    this._resolutionTarget = null;

    this.gl = null;
    this.glAvailable = false;
    this.glError = null;
    this.gpuName = 'WebGL2 kullanılamıyor';
    this.disposed = false;

    this.cameraMode = CAMERA_MODES.CHASE;
    this.mapId = 'classic';
    this.graphicsQuality = 'advanced';
    this.hangarAzimuthDeg = 20;
    this.cssWidth = 0;
    this.cssHeight = 0;
    this.dpr = 1;
    this.glWidth = 0;
    this.glHeight = 0;
    this.hudWidth = 0;
    this.hudHeight = 0;
    this._renderScale = 1.0;
    this._userRenderScale = 1.0;
    this._visualEnv = { weather: 'clear', wetness: 0.0 };
    this._diagMode = 'final';
    this._reducedMotion = false;
    this._textureEnabled = true;
    this._shadowsEnabled = true;
    this._pbrNormalEnabled = true;
    this._sssEnabled = true;
    this._sssConfig = { ...DEFAULT_SSS_CONFIG };
    this._planarReflectionEnabled = true;
    this._pondEnabled = true;
    this._planarReflConfig = { ...DEFAULT_PLANAR_REFLECTION_CONFIG };
    this._causticsEnabled = true;
    this._causticsConfig = { ...DEFAULT_CAUSTICS_CONFIG };
    this._volFogEnabled = true;
    this._volFogConfig = { ...DEFAULT_VOLUMETRIC_FOG_CONFIG };
    this._bloomEnabled = true;
    this._bloomConfig = { ...DEFAULT_BLOOM_CONFIG };
    this._fxaaEnabled = true;
    this._onRteDataReady = null;
    this._onRteDataError = null;
    this._rteWarningMsg = '';
    this._flareTestEnabled = false;
    this._landingLightEnabled = true;
    this._pointLightPosScratch = new Float32Array(3);
    this._pointLightColScratch = new Float32Array(3);
    this._flareEmitPosScratch = new Float32Array(3);
    this._flareEmitDirScratch = new Float32Array(3);
    this._camRightScratch = new Float32Array(3);
    this._camUpScratch = new Float32Array(3);
    this._wakePtsFlat = new Float32Array(18);
    this._wakeCount = 0;
    this._wakeLastPos = [NaN, NaN, NaN];
    this._shadowConfig = { ...DEFAULT_SHADOW_CONFIG };
    this._mReflView = new Float32Array(16);
    this._mReflViewProj = new Float32Array(16);
    this._vReflCamPos = new Float32Array(3);
    this._vClipPlane = new Float32Array([0, 0, 0, 1]);
    this._vShadowCamPos = new Float32Array(3);
    this._debugCamera = null;
    this._lastSceneTimeS = null;
    this._contextLost = false;
    this._onContextLostBound = (e) => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      this._contextLost = true;
      this.glAvailable = false;
      this._drawDiagnosticOverlay();
    };
    this._onContextRestoredBound = () => {
      this._contextLost = false;
      this._resetGlTracking();
      this._initWebGL2();
      this.resetTemporalState();
      if (this.glAvailable && this.mapId === 'rte_kulliyesi' && this._rteLoadState === 'idle' && typeof globalThis.fetch === 'function') {
        this.loadRteCampusData(this._rteBaseUrl || '/maps/rte_kulliyesi').catch(() => {});
      }
      if (typeof this.onContextRestored === 'function') this.onContextRestored();
    };
    this.onContextRestored = null;
    this._reviewCam = { yawDeg: 35, pitchDeg: 22, distanceM: 4.5, offsetEast: 6.0, offsetUp: 3.0, offsetNorth: -6.0, fovDeg: 52 };
    this._lastUiOptions = {};

    this.scenarioObjects = { gates: [], targetPoint: null, targetUav: null, lockInfo: null };
    this._geom = {
      wingspanM: 1.4,
      wingAreaM2: 0.35,
      meanChordM: 0.25,
      vTailDihedralDeg: 45,
      spanScale: 1.0,
      chordScale: 1.0,
      tailType: 'v_tail',
      motorLayout: 'twin_wing',
      wingMount: 'mid',
      wingDihedralDeg: 0,
      wingSweepDeg: 0,
      hasFlaps: false,
      gearType: 'tricycle',
      wingPlanform: 'tapered',
      wingtipType: 'standard',
      fuselageType: 'streamlined',
      visualModel: 'classic',
      tailArmRatio: 1.0,
      propDiameterIn: 11,
      propScale: 1.0,
    };
    this._timeS = 0;
    this._impactStart = null;
    this._propAngleRad = 0;
    this._propAngleL = 0;
    this._propAngleR = 0;
    this._wasOnGroundFx = true;
    this._fxMax = 64;
    this._fxCursor = 0;
    this._fxTrailTimer = 0;
    this._fxSlots = Array.from({ length: 64 }, () => ({
      active: false, kind: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, maxAge: 1, size: 0.2,
    }));
    this._fxVerts = new Float32Array(64 * 4 * 11);
    this._camEyeScratch = [0, 0, 0];
    this._camTargetScratch = [0, 0, 0];
    this._vec3Scratch = [0, 0, 0];

    // Pre-allocated scratch matrices/vectors/state (zero per-frame GC churn)
    this._mProj = mat4Identity();
    this._mView = mat4Identity();
    this._mViewProj = mat4Identity();
    this._mModel = mat4Identity();
    this._mWingL = mat4Identity();
    this._mWingR = mat4Identity();
    this._mPanelL = mat4Identity();
    this._mPanelR = mat4Identity();
    this._mPart = mat4Identity();
    this._mTmpA = mat4Identity();
    this._mNormal = new Float32Array(9);
    this._vCamPos = new Float32Array(3);
    this._vSunDir = new Float32Array(SUN_DIR_VEC);
    this._vFogColor = new Float32Array(FOG_COLOR);
    this._tintScratch = new Float32Array(4);
    this._emissiveScratch = new Float32Array(3);
    this._mLightProj = mat4Identity();
    this._mLightView = mat4Identity();
    this._mLightViewProj = mat4Identity();
    this._csmLightViewProjFlat = new Float32Array(CSM_CASCADE_COUNT * 16);
    this._csmSplits = new Float32Array([14, 42, 100, DEFAULT_SHADOW_CONFIG.maxDistance]);
    this._csmTexelWorld = new Float32Array([0.008, 0.024, 0.06, 0.12]);
    this._csmFrameCounter = 0;
    this._csmDirtyAll = true;
    this._csmPrevCamEye = [NaN, NaN, NaN];
    this._csmPrevCamFwd = [NaN, NaN, NaN];
    this._csmCascEye = Array.from({ length: CSM_CASCADE_COUNT }, () => [NaN, NaN, NaN]);
    this._csmCascFwd = Array.from({ length: CSM_CASCADE_COUNT }, () => [NaN, NaN, NaN]);
    this._csmPrevFovRad = NaN;
    this._csmPrevAspect = NaN;
    this._csmPrevSun = [NaN, NaN, NaN];
    this._csmPrevMapStyle = -1;
    this._csmPrevAcPos = [NaN, NaN, NaN];
    this._csmPrevPropAngle = NaN;
    this._csmPrevPropAngleR = NaN;
    this._csmLastFarMs = -Infinity;
    this._csmSelectedFlags = new Uint8Array(CSM_CASCADE_COUNT);
    this._csmCascadesScratch = [];
    this._boundGetTerrainHeight = (x, z) => this.getTerrainHeight(x, z);
    this._terrainCamOptsScratch = { getTerrainHeight: this._boundGetTerrainHeight, takeoffPad: null };
    this._reviewCamOptsScratch = { reviewMode: true, yawDeg: 35, pitchDeg: 22, distanceM: 4.5, offsetEast: 6.0, offsetUp: 3.0, offsetNorth: -6.0, fovDeg: 52 };
    this._passOptsScratch = {};
    this._volFogPassOptsScratch = {};
    this._waterOptsScratch = {};
    this._hudTakeoffPadScratch = { x: 0, y: 0, z: 0, headingDeg: 0, widthM: 0, lengthM: 0 };
    this._hudUiOptsScratch = {};
    this._glEpoch = 0;
    this._vCamForward = new Float32Array([0, 0, -1]);
    this._camFovRad = 60 * DEG2RAD;
    this._camAspect = 16 / 9;
    this._lightEyeScratch = [0, 100, 0];
    this._lightTargetScratch = [0, 0, 0];
    this._papiRedTint = new Float32Array([0.98, 0.20, 0.16, 1]);
    this._papiWhiteTint = new Float32Array([1, 0.98, 0.92, 1]);
    this._papiRedEmissive = new Float32Array([0.95, 0.14, 0.12]);
    this._papiWhiteEmissive = new Float32Array([0.92, 0.90, 0.80]);

    this._camState = {
      mode: CAMERA_MODES.CHASE,
      eye: [0, 2, 5],
      target: [0, 0, 0],
      up: [0, 1, 0],
      fovDeg: 60,
      near: 0.15,
      far: 2500,
      distanceM: 4.5,
      initialized: false,
      lastAircraftPos: [0, 0, 0],
    };

    this._hudModel = {};
    this._hudGradCache = { h: 0, skyGrad: null, gndGrad: null };

    // GL resource tracking for idempotent dispose()
    this._programs = [];
    this._shaders = [];
    this._vaos = [];
    this._buffers = [];
    this._textures = [];
    this._framebuffers = [];
    this._hasShadowFbo = false;
    this._shadowSize = DEFAULT_SHADOW_CONFIG.resolution;
    this._shadowFbo = null;
    this._shadowDepthTex = null;
    this._shadowTexIsArray = false;
    this._hasWaterFbos = false;
    this._reflIsFloat16 = false;
    this._reflFbo = null;
    this._reflColorTex = null;
    this._reflDepthTex = null;
    this._reflWidth = 0;
    this._reflHeight = 0;
    this._sceneFbo = null;
    this._sceneColorTex = null;
    this._sceneDepthTex = null;
    this._sceneFboWidth = 0;
    this._sceneFboHeight = 0;
    this._hasHdrFbos = false;
    this._hdrIsFloat16 = false;
    this._bloomIsFloat16 = false;
    this._hdrSceneFbo = null;
    this._hdrSceneColorTex = null;
    this._hdrSceneDepthTex = null;
    this._volFogFbo = null;
    this._volFogTex = null;
    this._volFogWidth = 0;
    this._volFogHeight = 0;
    this._mInvViewProj = new Float32Array(16);
    this._tonemappedFbo = null;
    this._tonemappedTex = null;
    this._hdrWidth = 0;
    this._hdrHeight = 0;
    this._bloomDownFbos = [];
    this._bloomDownTex = [];
    this._bloomDownSizes = [];
    this._bloomUpFbos = [];
    this._bloomUpTex = [];
    this._bloomUpSizes = [];

    // Step 09-11 RTE Külliyesi real-terrain scene state (lazy loaded only when selected)
    this._rteTimeOfDay = 'noon';
    this._campusPropsEnabled = true;
    this._campusLabelsEnabled = false;
    this._perfOverlayEnabled = false;
    this._camFrustumPlanes = new Float32Array(24);
    this._reflectionPlanes = new Float32Array(24);
    this._mainPlanes = this._camFrustumPlanes;
    this._csmFrustumPlanes = new Float32Array(24);
    this._perfStats = {
      fps: 0,
      frameMs: 0,
      drawCalls: 0,
      triangles: 0,
      visibleChunks: 0,
      totalChunks: 0,
      lod0Chunks: 0,
      lod1Chunks: 0,
      lod2Chunks: 0,
      visibleInstances: 0,
      culledInstances: 0,
      instanceUploadBytes: 0,
      culledBatches: 0,
      shadowCulled: 0,
      lastNowMs: 0,
    };
    this._rteLoadState = 'idle';
    this._rteBaseUrl = '/maps/rte_kulliyesi';
    this._rteMeta = null;
    this._rteHeights = null;
    this._rteColliders = null;
    this._rteLandmarks = [];
    this._rteTakeoffPad = null;
    this._rteGeomManifest = null;
    this._rteDataManifest = null;
    this._rteTerrainChunks = [];
    this._rteBatches = [];
    this._rteMosqueBatch = null;
    this._rteMtaSignMesh = null;
    this._rteMtaSignTex = null;
    this._rteCodeSignMesh = null;
    this._rteCodeSignTex = null;
    this._rteMtaFriendsMesh = null;
    this._rteMtaFriendsTex = null;
    this._rteMtaFriendsShadowMesh = null;
    this._rteMtaFriendsShadowTex = null;
    this._rteM5MeetingData = null;
    this._rteM5MeetingTex = null;
    this._rteM5LogoMesh = null;
    this._rteM5LogoTex = null;
    this._progRteSign = null;
    this._uRteSign = null;
    this._rteSignIdentityMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    this._rteFriendsModelMat = new Float32Array(16);
    this._rteInstGroups = {};
    this._rteSplatTex = null;
    this._rteOrthoTex = null;
    this._rteOrthoCoreTex = null;
    this._rtePropMeshes = {};
    this._rteLoadedGl = false;

    this._initWebGL2();
    this._attachContextListeners();
    if (!this.glAvailable) {
      this._drawDiagnosticOverlay();
    }
  }

  _attachContextListeners() {
    if (this.webglCanvas && typeof this.webglCanvas.addEventListener === 'function') {
      this.webglCanvas.addEventListener('webglcontextlost', this._onContextLostBound, false);
      this.webglCanvas.addEventListener('webglcontextrestored', this._onContextRestoredBound, false);
    }
  }

  _resetGlTracking() {
    this._glEpoch++;
    this._framebuffers.length = 0;
    this._vaos.length = 0;
    this._buffers.length = 0;
    this._textures.length = 0;
    this._shaders.length = 0;
    this._programs.length = 0;
    this._progDepth = null;
    this._uDepth = null;
    this._hasShadowFbo = false;
    this._shadowFbo = null;
    this._shadowDepthTex = null;
    this._shadowTexIsArray = false;
    this._hasWaterFbos = false;
    this._reflIsFloat16 = false;
    this._reflFbo = null;
    this._reflColorTex = null;
    this._reflDepthTex = null;
    this._reflWidth = 0;
    this._reflHeight = 0;
    this._sceneFbo = null;
    this._sceneColorTex = null;
    this._sceneDepthTex = null;
    this._sceneFboWidth = 0;
    this._sceneFboHeight = 0;
    this._hasHdrFbos = false;
    this._hdrIsFloat16 = false;
    this._bloomIsFloat16 = false;
    this._hdrSceneFbo = null;
    this._hdrSceneColorTex = null;
    this._hdrSceneDepthTex = null;
    this._volFogFbo = null;
    this._volFogTex = null;
    this._volFogWidth = 0;
    this._volFogHeight = 0;
    this._tonemappedFbo = null;
    this._tonemappedTex = null;
    this._hdrWidth = 0;
    this._hdrHeight = 0;
    this._bloomDownFbos = [];
    this._bloomDownTex = [];
    this._bloomDownSizes = [];
    this._bloomUpFbos = [];
    this._bloomUpTex = [];
    this._bloomUpSizes = [];
    this.cssWidth = 0;
    this.cssHeight = 0;
    this.hudWidth = 0;
    this.hudHeight = 0;
    this.glWidth = 0;
    this.glHeight = 0;
    this._rteTerrainChunks = [];
    this._rteBatches = [];
    this._rteMosqueBatch = null;
    this._rteMtaSignMesh = null;
    this._rteMtaSignTex = null;
    this._rteCodeSignMesh = null;
    this._rteCodeSignTex = null;
    this._rteMtaFriendsMesh = null;
    this._rteMtaFriendsTex = null;
    this._rteMtaFriendsShadowMesh = null;
    this._rteMtaFriendsShadowTex = null;
    this._rteM5MeetingData = null;
    this._rteM5MeetingTex = null;
    this._rteM5LogoMesh = null;
    this._rteM5LogoTex = null;
    this._progRteSign = null;
    this._uRteSign = null;
    this._rteSignIdentityMat = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    this._rteFriendsModelMat = new Float32Array(16);
    this._rteInstGroups = {};
    this._rteSplatTex = null;
    this._rteOrthoTex = null;
    this._rteOrthoCoreTex = null;
    this._rteLoadedGl = false;
    if (this._rteLoadState === 'ready' || this._rteLoadState === 'loading') {
      this._rteLoadState = 'idle';
    }
    this._csmDirtyAll = true;
    this._csmPrevFovRad = NaN;
    this._csmPrevAspect = NaN;
    this._csmPrevAcPos[0] = NaN; this._csmPrevAcPos[1] = NaN; this._csmPrevAcPos[2] = NaN;
    this._csmPrevPropAngle = NaN;
    this._csmLastFarMs = -Infinity;
    for (let i = 0; i < CSM_CASCADE_COUNT; i++) {
      this._csmCascEye[i][0] = NaN; this._csmCascEye[i][1] = NaN; this._csmCascEye[i][2] = NaN;
      this._csmCascFwd[i][0] = NaN; this._csmCascFwd[i][1] = NaN; this._csmCascFwd[i][2] = NaN;
    }
    this.gl = null;
    this.glAvailable = false;
  }

  _initWebGL2() {
    if (!this.webglCanvas || typeof this.webglCanvas.getContext !== 'function') {
      this.glError = 'WebGL2 canvas elementi bulunamadı.';
      return;
    }

    try {
      const gl = this.webglCanvas.getContext('webgl2', {
        antialias: true,
        alpha: false,
        depth: true,
        powerPreference: this._powerPreference,
      });

      if (!gl) {
        this.glError = 'Tarayıcı veya GPU WebGL2 bağlamını başlatamadı.';
        return;
      }

      this.gl = gl;
      const info = gl.getExtension?.('WEBGL_debug_renderer_info');
      const name = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
      this.gpuName = name || 'Tarayıcı kart adını paylaşmıyor';

      // Compile core shader programs
      this._progMain = this._createProgram(gl, VERTEX_SHADER_SRC, FRAGMENT_SHADER_SRC);
      this._uMain = {
        viewProj: gl.getUniformLocation(this._progMain, 'uViewProj'),
        model: gl.getUniformLocation(this._progMain, 'uModel'),
        normalMat: gl.getUniformLocation(this._progMain, 'uNormalMat'),
        lightViewProj: gl.getUniformLocation(this._progMain, 'uLightViewProj[0]') ?? gl.getUniformLocation(this._progMain, 'uLightViewProj'),
        sunDir: gl.getUniformLocation(this._progMain, 'uSunDir'),
        camPos: gl.getUniformLocation(this._progMain, 'uCamPos'),
        shadowCamPos: gl.getUniformLocation(this._progMain, 'uShadowCamPos'),
        clipPlane: gl.getUniformLocation(this._progMain, 'uClipPlane'),
        camForward: gl.getUniformLocation(this._progMain, 'uCamForward'),
        fogColor: gl.getUniformLocation(this._progMain, 'uFogColor'),
        fogDensity: gl.getUniformLocation(this._progMain, 'uFogDensity'),
        tint: gl.getUniformLocation(this._progMain, 'uTint'),
        emissive: gl.getUniformLocation(this._progMain, 'uEmissive'),
        specPower: gl.getUniformLocation(this._progMain, 'uSpecPower'),
        specStrength: gl.getUniformLocation(this._progMain, 'uSpecStrength'),
        useTexture: gl.getUniformLocation(this._progMain, 'uUseTexture'),
        runwayMaterial: gl.getUniformLocation(this._progMain, 'uRunwayMaterial'),
        modernShading: gl.getUniformLocation(this._progMain, 'uModernShading'),
        fresnelStrength: gl.getUniformLocation(this._progMain, 'uFresnelStrength'),
        useShadowMap: gl.getUniformLocation(this._progMain, 'uUseShadowMap'),
        shadowsEnabled: gl.getUniformLocation(this._progMain, 'uShadowsEnabled'),
        shadowTexel: gl.getUniformLocation(this._progMain, 'uShadowTexel'),
        shadowMaxDist: gl.getUniformLocation(this._progMain, 'uShadowMaxDist'),
        shadowPcfRadius: gl.getUniformLocation(this._progMain, 'uShadowPcfRadius'),
        cascadeSplits: gl.getUniformLocation(this._progMain, 'uCascadeSplits'),
        cascadeTexelWorld: gl.getUniformLocation(this._progMain, 'uCascadeTexelWorld'),
        time: gl.getUniformLocation(this._progMain, 'uTime'),
        wetness: gl.getUniformLocation(this._progMain, 'uWetness'),
        cloudCover: gl.getUniformLocation(this._progMain, 'uCloudCover'),
        diagMode: gl.getUniformLocation(this._progMain, 'uDiagMode'),
        materialKind: gl.getUniformLocation(this._progMain, 'uMaterialKind'),
        nightFactor: gl.getUniformLocation(this._progMain, 'uNightFactor'),
        textureEnabled: gl.getUniformLocation(this._progMain, 'uTextureEnabled'),
        pbrNormalEnabled: gl.getUniformLocation(this._progMain, 'uPbrNormalEnabled'),
        sssEnabled: gl.getUniformLocation(this._progMain, 'uSssEnabled'),
        sssIntensity: gl.getUniformLocation(this._progMain, 'uSssIntensity'),
        sssOffsetM: gl.getUniformLocation(this._progMain, 'uSssOffsetM'),
        causticsEnabled: gl.getUniformLocation(this._progMain, 'uCausticsEnabled'),
        hasWater: gl.getUniformLocation(this._progMain, 'uHasWater'),
        waterHeight: gl.getUniformLocation(this._progMain, 'uWaterHeight'),
        waterMapMode: gl.getUniformLocation(this._progMain, 'uWaterMapMode'),
        causticsIntensity: gl.getUniformLocation(this._progMain, 'uCausticsIntensity'),
        mapStyle: gl.getUniformLocation(this._progMain, 'uMapStyle'),
        hdrOutput: gl.getUniformLocation(this._progMain, 'uHdrOutput'),
        pointLightPos: gl.getUniformLocation(this._progMain, 'uPointLightPos'),
        pointLightColor: gl.getUniformLocation(this._progMain, 'uPointLightColor'),
        tex: gl.getUniformLocation(this._progMain, 'uTex'),
        shadowMap: gl.getUniformLocation(this._progMain, 'uShadowMap'),
        texRock: gl.getUniformLocation(this._progMain, 'uTexRock'),
        texConcrete: gl.getUniformLocation(this._progMain, 'uTexConcrete'),
        texRoof: gl.getUniformLocation(this._progMain, 'uTexRoof'),
        texWoodDoor: gl.getUniformLocation(this._progMain, 'uTexWoodDoor'),
        texUavComposite: gl.getUniformLocation(this._progMain, 'uTexUavComposite'),
        normRock: gl.getUniformLocation(this._progMain, 'uNormRock'),
        normConcrete: gl.getUniformLocation(this._progMain, 'uNormConcrete'),
        normRoof: gl.getUniformLocation(this._progMain, 'uNormRoof'),
        normWoodDoor: gl.getUniformLocation(this._progMain, 'uNormWoodDoor'),
        normUavComposite: gl.getUniformLocation(this._progMain, 'uNormUavComposite'),
      };
      gl.useProgram(this._progMain);
      gl.uniform1i(this._uMain.tex, 0);
      if (this._uMain.shadowMap !== null && this._uMain.shadowMap !== undefined) {
        gl.uniform1i(this._uMain.shadowMap, 1);
      }
      if (this._uMain.texRock !== null && this._uMain.texRock !== undefined) gl.uniform1i(this._uMain.texRock, 2);
      if (this._uMain.texConcrete !== null && this._uMain.texConcrete !== undefined) gl.uniform1i(this._uMain.texConcrete, 3);
      if (this._uMain.texRoof !== null && this._uMain.texRoof !== undefined) gl.uniform1i(this._uMain.texRoof, 4);
      if (this._uMain.texWoodDoor !== null && this._uMain.texWoodDoor !== undefined) gl.uniform1i(this._uMain.texWoodDoor, 5);
      if (this._uMain.texUavComposite !== null && this._uMain.texUavComposite !== undefined) gl.uniform1i(this._uMain.texUavComposite, 6);
      if (this._uMain.normRock !== null && this._uMain.normRock !== undefined) gl.uniform1i(this._uMain.normRock, 7);
      if (this._uMain.normConcrete !== null && this._uMain.normConcrete !== undefined) gl.uniform1i(this._uMain.normConcrete, 8);
      if (this._uMain.normRoof !== null && this._uMain.normRoof !== undefined) gl.uniform1i(this._uMain.normRoof, 9);
      if (this._uMain.normWoodDoor !== null && this._uMain.normWoodDoor !== undefined) gl.uniform1i(this._uMain.normWoodDoor, 10);
      if (this._uMain.normUavComposite !== null && this._uMain.normUavComposite !== undefined) gl.uniform1i(this._uMain.normUavComposite, 11);

      this._progGround = this._createProgram(gl, GROUND_VERTEX_SHADER_SRC, GROUND_SHADER_SRC);
      gl.useProgram(this._progGround);
      gl.uniform4fv(gl.getUniformLocation(this._progGround, 'uBuildings[0]'), new Float32Array(
        AIRFIELD_BUILDINGS.flatMap(b => [b.east, -b.north, b.halfEast, b.halfNorth, b.height, 0, 0, 0])));
      this._uGround = {
        viewProj: gl.getUniformLocation(this._progGround, 'uViewProj'),
        model: gl.getUniformLocation(this._progGround, 'uModel'),
        lightViewProj: gl.getUniformLocation(this._progGround, 'uLightViewProj[0]') ?? gl.getUniformLocation(this._progGround, 'uLightViewProj'),
        sunDir: gl.getUniformLocation(this._progGround, 'uSunDir'),
        camPos: gl.getUniformLocation(this._progGround, 'uCamPos'),
        shadowCamPos: gl.getUniformLocation(this._progGround, 'uShadowCamPos'),
        clipPlane: gl.getUniformLocation(this._progGround, 'uClipPlane'),
        camForward: gl.getUniformLocation(this._progGround, 'uCamForward'),
        fogColor: gl.getUniformLocation(this._progGround, 'uFogColor'),
        fogDensity: gl.getUniformLocation(this._progGround, 'uFogDensity'),
        mapStyle: gl.getUniformLocation(this._progGround, 'uMapStyle'),
        graphicsQuality: gl.getUniformLocation(this._progGround, 'uGraphicsQuality'),
        useShadowMap: gl.getUniformLocation(this._progGround, 'uUseShadowMap'),
        shadowsEnabled: gl.getUniformLocation(this._progGround, 'uShadowsEnabled'),
        shadowTexel: gl.getUniformLocation(this._progGround, 'uShadowTexel'),
        shadowMaxDist: gl.getUniformLocation(this._progGround, 'uShadowMaxDist'),
        shadowPcfRadius: gl.getUniformLocation(this._progGround, 'uShadowPcfRadius'),
        cascadeSplits: gl.getUniformLocation(this._progGround, 'uCascadeSplits'),
        cascadeTexelWorld: gl.getUniformLocation(this._progGround, 'uCascadeTexelWorld'),
        cloudCover: gl.getUniformLocation(this._progGround, 'uCloudCover'),
        diagMode: gl.getUniformLocation(this._progGround, 'uDiagMode'),
        nightFactor: gl.getUniformLocation(this._progGround, 'uNightFactor'),
        textureEnabled: gl.getUniformLocation(this._progGround, 'uTextureEnabled'),
        pbrNormalEnabled: gl.getUniformLocation(this._progGround, 'uPbrNormalEnabled'),
        pondEnabled: gl.getUniformLocation(this._progGround, 'uPondEnabled'),
        planarWaterActive: gl.getUniformLocation(this._progGround, 'uPlanarWaterActive'),
        causticsEnabled: gl.getUniformLocation(this._progGround, 'uCausticsEnabled'),
        causticsIntensity: gl.getUniformLocation(this._progGround, 'uCausticsIntensity'),
        hdrOutput: gl.getUniformLocation(this._progGround, 'uHdrOutput'),
        pointLightPos: gl.getUniformLocation(this._progGround, 'uPointLightPos'),
        pointLightColor: gl.getUniformLocation(this._progGround, 'uPointLightColor'),
        shadowMap: gl.getUniformLocation(this._progGround, 'uShadowMap'),
        texSoil: gl.getUniformLocation(this._progGround, 'uTexSoil'),
        texDryGrass: gl.getUniformLocation(this._progGround, 'uTexDryGrass'),
        texGravel: gl.getUniformLocation(this._progGround, 'uTexGravel'),
        texDrainStone: gl.getUniformLocation(this._progGround, 'uTexDrainStone'),
        normSoil: gl.getUniformLocation(this._progGround, 'uNormSoil'),
        normDryGrass: gl.getUniformLocation(this._progGround, 'uNormDryGrass'),
        normGravel: gl.getUniformLocation(this._progGround, 'uNormGravel'),
        normDrainStone: gl.getUniformLocation(this._progGround, 'uNormDrainStone'),
        rteSplatmap: gl.getUniformLocation(this._progGround, 'uRteSplatmap'),
        rteOrthoTex: gl.getUniformLocation(this._progGround, 'uRteOrthoTex'),
        rteOrthoCoreTex: gl.getUniformLocation(this._progGround, 'uRteOrthoCoreTex'),
        rteBounds: gl.getUniformLocation(this._progGround, 'uRteBounds'),
        rteCoreBounds: gl.getUniformLocation(this._progGround, 'uRteCoreBounds'),
        rteHasSplat: gl.getUniformLocation(this._progGround, 'uRteHasSplat'),
        rteHasOrtho: gl.getUniformLocation(this._progGround, 'uRteHasOrtho'),
        rteHasOrthoCore: gl.getUniformLocation(this._progGround, 'uRteHasOrthoCore'),
        rteTakeoffPad: gl.getUniformLocation(this._progGround, 'uRteTakeoffPad'),
        time: gl.getUniformLocation(this._progGround, 'uTime'),
      };
      if (this._uGround.shadowMap !== null && this._uGround.shadowMap !== undefined) {
        gl.uniform1i(this._uGround.shadowMap, 1);
      }
      if (this._uGround.texSoil !== null && this._uGround.texSoil !== undefined) gl.uniform1i(this._uGround.texSoil, 2);
      if (this._uGround.texDryGrass !== null && this._uGround.texDryGrass !== undefined) gl.uniform1i(this._uGround.texDryGrass, 3);
      if (this._uGround.texGravel !== null && this._uGround.texGravel !== undefined) gl.uniform1i(this._uGround.texGravel, 4);
      if (this._uGround.texDrainStone !== null && this._uGround.texDrainStone !== undefined) gl.uniform1i(this._uGround.texDrainStone, 5);
      if (this._uGround.normSoil !== null && this._uGround.normSoil !== undefined) gl.uniform1i(this._uGround.normSoil, 6);
      if (this._uGround.normDryGrass !== null && this._uGround.normDryGrass !== undefined) gl.uniform1i(this._uGround.normDryGrass, 7);
      if (this._uGround.normGravel !== null && this._uGround.normGravel !== undefined) gl.uniform1i(this._uGround.normGravel, 8);
      if (this._uGround.normDrainStone !== null && this._uGround.normDrainStone !== undefined) gl.uniform1i(this._uGround.normDrainStone, 9);
      if (this._uGround.rteSplatmap !== null && this._uGround.rteSplatmap !== undefined) gl.uniform1i(this._uGround.rteSplatmap, 10);
      if (this._uGround.rteOrthoTex !== null && this._uGround.rteOrthoTex !== undefined) gl.uniform1i(this._uGround.rteOrthoTex, 11);
      if (this._uGround.rteOrthoCoreTex !== null && this._uGround.rteOrthoCoreTex !== undefined) gl.uniform1i(this._uGround.rteOrthoCoreTex, 12);

      this._progSky = this._createProgram(gl, SKY_VERTEX_SHADER_SRC, SKY_SHADER_SRC);
      this._uSky = {
        viewProj: gl.getUniformLocation(this._progSky, 'uViewProj'),
        model: gl.getUniformLocation(this._progSky, 'uModel'),
        sunDir: gl.getUniformLocation(this._progSky, 'uSunDir'),
        fogColor: gl.getUniformLocation(this._progSky, 'uFogColor'),
        time: gl.getUniformLocation(this._progSky, 'uTime'),
        mapStyle: gl.getUniformLocation(this._progSky, 'uMapStyle'),
        graphicsQuality: gl.getUniformLocation(this._progSky, 'uGraphicsQuality'),
        cloudCover: gl.getUniformLocation(this._progSky, 'uCloudCover'),
        duskFactor: gl.getUniformLocation(this._progSky, 'uDuskFactor'),
        nightFactor: gl.getUniformLocation(this._progSky, 'uNightFactor'),
        camPos: gl.getUniformLocation(this._progSky, 'uCamPos'),
        shadowCamPos: gl.getUniformLocation(this._progSky, 'uShadowCamPos'),
        camForward: gl.getUniformLocation(this._progSky, 'uCamForward'),
        useShadowMap: gl.getUniformLocation(this._progSky, 'uUseShadowMap'),
        shadowsEnabled: gl.getUniformLocation(this._progSky, 'uShadowsEnabled'),
        shadowMaxDist: gl.getUniformLocation(this._progSky, 'uShadowMaxDist'),
        diagMode: gl.getUniformLocation(this._progSky, 'uDiagMode'),
        lightViewProj: gl.getUniformLocation(this._progSky, 'uLightViewProj[0]') ?? gl.getUniformLocation(this._progSky, 'uLightViewProj'),
        cascadeSplits: gl.getUniformLocation(this._progSky, 'uCascadeSplits'),
        shadowMap: gl.getUniformLocation(this._progSky, 'uShadowMap'),
        hdrOutput: gl.getUniformLocation(this._progSky, 'uHdrOutput'),
      };
      gl.useProgram(this._progSky);
      if (this._uSky.shadowMap !== null && this._uSky.shadowMap !== undefined) gl.uniform1i(this._uSky.shadowMap, 1);
      this._uVolFogMain = this._getVolFogUniformLocs(gl, this._progMain);
      this._uVolFogGround = this._getVolFogUniformLocs(gl, this._progGround);
      this._uVolFogSky = this._getVolFogUniformLocs(gl, this._progSky);

      this._progShadow = this._createProgram(gl, SHADOW_VERTEX_SHADER_SRC, SHADOW_SHADER_SRC);
      this._uShadow = {
        viewProj: gl.getUniformLocation(this._progShadow, 'uViewProj'),
        model: gl.getUniformLocation(this._progShadow, 'uModel'),
        blur: gl.getUniformLocation(this._progShadow, 'uBlur'),
        alpha: gl.getUniformLocation(this._progShadow, 'uAlpha'),
      };

      this._progSceneBlit = this._createProgram(gl, SCENE_BLIT_VERTEX_SHADER_SRC, SCENE_BLIT_FRAGMENT_SHADER_SRC);
      this._uSceneBlit = {
        sceneColor: gl.getUniformLocation(this._progSceneBlit, 'uSceneColor'),
        sceneDepth: gl.getUniformLocation(this._progSceneBlit, 'uSceneDepth'),
      };
      gl.useProgram(this._progSceneBlit);
      if (this._uSceneBlit.sceneColor !== null && this._uSceneBlit.sceneColor !== undefined) gl.uniform1i(this._uSceneBlit.sceneColor, 0);
      if (this._uSceneBlit.sceneDepth !== null && this._uSceneBlit.sceneDepth !== undefined) gl.uniform1i(this._uSceneBlit.sceneDepth, 1);

      this._progWater = this._createProgram(gl, WATER_VERTEX_SHADER_SRC, WATER_SHADER_SRC);
      this._uWater = {
        viewProj: gl.getUniformLocation(this._progWater, 'uViewProj'),
        reflViewProj: gl.getUniformLocation(this._progWater, 'uReflViewProj'),
        model: gl.getUniformLocation(this._progWater, 'uModel'),
        reflTex: gl.getUniformLocation(this._progWater, 'uReflTex'),
        sceneColorTex: gl.getUniformLocation(this._progWater, 'uSceneColorTex'),
        sceneDepthTex: gl.getUniformLocation(this._progWater, 'uSceneDepthTex'),
        shadowMap: gl.getUniformLocation(this._progWater, 'uShadowMap'),
        sunDir: gl.getUniformLocation(this._progWater, 'uSunDir'),
        camPos: gl.getUniformLocation(this._progWater, 'uCamPos'),
        shadowCamPos: gl.getUniformLocation(this._progWater, 'uShadowCamPos'),
        camForward: gl.getUniformLocation(this._progWater, 'uCamForward'),
        fogColor: gl.getUniformLocation(this._progWater, 'uFogColor'),
        fogDensity: gl.getUniformLocation(this._progWater, 'uFogDensity'),
        time: gl.getUniformLocation(this._progWater, 'uTime'),
        camNear: gl.getUniformLocation(this._progWater, 'uCamNear'),
        camFar: gl.getUniformLocation(this._progWater, 'uCamFar'),
        waterHeight: gl.getUniformLocation(this._progWater, 'uWaterHeight'),
        planarEnabled: gl.getUniformLocation(this._progWater, 'uPlanarEnabled'),
        waterMode: gl.getUniformLocation(this._progWater, 'uWaterMode'),
        nightFactor: gl.getUniformLocation(this._progWater, 'uNightFactor'),
        cloudCover: gl.getUniformLocation(this._progWater, 'uCloudCover'),
        diagMode: gl.getUniformLocation(this._progWater, 'uDiagMode'),
        useShadowMap: gl.getUniformLocation(this._progWater, 'uUseShadowMap'),
        shadowsEnabled: gl.getUniformLocation(this._progWater, 'uShadowsEnabled'),
        shadowTexel: gl.getUniformLocation(this._progWater, 'uShadowTexel'),
        shadowMaxDist: gl.getUniformLocation(this._progWater, 'uShadowMaxDist'),
        shadowPcfRadius: gl.getUniformLocation(this._progWater, 'uShadowPcfRadius'),
        lightViewProj: gl.getUniformLocation(this._progWater, 'uLightViewProj[0]') ?? gl.getUniformLocation(this._progWater, 'uLightViewProj'),
        cascadeSplits: gl.getUniformLocation(this._progWater, 'uCascadeSplits'),
        cascadeTexelWorld: gl.getUniformLocation(this._progWater, 'uCascadeTexelWorld'),
        mapStyle: gl.getUniformLocation(this._progWater, 'uMapStyle'),
        hdrOutput: gl.getUniformLocation(this._progWater, 'uHdrOutput'),
      };
      this._uVolFogWater = this._getVolFogUniformLocs(gl, this._progWater);
      gl.useProgram(this._progWater);
      if (this._uWater.reflTex !== null && this._uWater.reflTex !== undefined) gl.uniform1i(this._uWater.reflTex, 0);
      if (this._uWater.sceneColorTex !== null && this._uWater.sceneColorTex !== undefined) gl.uniform1i(this._uWater.sceneColorTex, 1);
      if (this._uWater.sceneDepthTex !== null && this._uWater.sceneDepthTex !== undefined) gl.uniform1i(this._uWater.sceneDepthTex, 2);
      if (this._uWater.shadowMap !== null && this._uWater.shadowMap !== undefined) gl.uniform1i(this._uWater.shadowMap, 3);

      this._progBloomBright = this._createProgram(gl, SCENE_BLIT_VERTEX_SHADER_SRC, BLOOM_BRIGHT_FRAGMENT_SHADER_SRC);
      this._uBloomBright = {
        srcTex: gl.getUniformLocation(this._progBloomBright, 'uSrcTex'),
        threshold: gl.getUniformLocation(this._progBloomBright, 'uThreshold'),
        softKnee: gl.getUniformLocation(this._progBloomBright, 'uSoftKnee'),
      };
      gl.useProgram(this._progBloomBright);
      if (this._uBloomBright.srcTex !== null && this._uBloomBright.srcTex !== undefined) gl.uniform1i(this._uBloomBright.srcTex, 0);

      this._progBloomDown = this._createProgram(gl, SCENE_BLIT_VERTEX_SHADER_SRC, BLOOM_DOWN_FRAGMENT_SHADER_SRC);
      this._uBloomDown = {
        srcTex: gl.getUniformLocation(this._progBloomDown, 'uSrcTex'),
        texelSize: gl.getUniformLocation(this._progBloomDown, 'uTexelSize'),
        karisWeight: gl.getUniformLocation(this._progBloomDown, 'uKarisWeight'),
      };
      gl.useProgram(this._progBloomDown);
      if (this._uBloomDown.srcTex !== null && this._uBloomDown.srcTex !== undefined) gl.uniform1i(this._uBloomDown.srcTex, 0);

      this._progBloomUp = this._createProgram(gl, SCENE_BLIT_VERTEX_SHADER_SRC, BLOOM_UP_FRAGMENT_SHADER_SRC);
      this._uBloomUp = {
        currTex: gl.getUniformLocation(this._progBloomUp, 'uCurrTex'),
        upTex: gl.getUniformLocation(this._progBloomUp, 'uUpTex'),
        texelSize: gl.getUniformLocation(this._progBloomUp, 'uTexelSize'),
        spread: gl.getUniformLocation(this._progBloomUp, 'uSpread'),
      };
      gl.useProgram(this._progBloomUp);
      if (this._uBloomUp.currTex !== null && this._uBloomUp.currTex !== undefined) gl.uniform1i(this._uBloomUp.currTex, 0);
      if (this._uBloomUp.upTex !== null && this._uBloomUp.upTex !== undefined) gl.uniform1i(this._uBloomUp.upTex, 1);

      this._progHdrComposite = this._createProgram(gl, SCENE_BLIT_VERTEX_SHADER_SRC, HDR_COMPOSITE_FRAGMENT_SHADER_SRC);
      this._uHdrComposite = {
        hdrSceneTex: gl.getUniformLocation(this._progHdrComposite, 'uHdrSceneTex'),
        bloomTex: gl.getUniformLocation(this._progHdrComposite, 'uBloomTex'),
        bloomEnabled: gl.getUniformLocation(this._progHdrComposite, 'uBloomEnabled'),
        bloomIntensity: gl.getUniformLocation(this._progHdrComposite, 'uBloomIntensity'),
      };
      gl.useProgram(this._progHdrComposite);
      if (this._uHdrComposite.hdrSceneTex !== null && this._uHdrComposite.hdrSceneTex !== undefined) gl.uniform1i(this._uHdrComposite.hdrSceneTex, 0);
      if (this._uHdrComposite.bloomTex !== null && this._uHdrComposite.bloomTex !== undefined) gl.uniform1i(this._uHdrComposite.bloomTex, 1);

      this._progFxaa = this._createProgram(gl, SCENE_BLIT_VERTEX_SHADER_SRC, FXAA_FRAGMENT_SHADER_SRC);
      this._uFxaa = {
        tex: gl.getUniformLocation(this._progFxaa, 'uTex'),
        texelSize: gl.getUniformLocation(this._progFxaa, 'uTexelSize'),
      };
      gl.useProgram(this._progFxaa);
      if (this._uFxaa.tex !== null && this._uFxaa.tex !== undefined) gl.uniform1i(this._uFxaa.tex, 0);

      this._progVolFog = this._createProgram(gl, SCENE_BLIT_VERTEX_SHADER_SRC, VOLUMETRIC_FOG_PASS_FRAGMENT_SHADER_SRC);
      this._uVolFogPass = {
        sceneDepthTex: gl.getUniformLocation(this._progVolFog, 'uSceneDepthTex'),
        invViewProj: gl.getUniformLocation(this._progVolFog, 'uInvViewProj'),
        camPos: gl.getUniformLocation(this._progVolFog, 'uCamPos'),
        shadowCamPos: gl.getUniformLocation(this._progVolFog, 'uShadowCamPos'),
        camForward: gl.getUniformLocation(this._progVolFog, 'uCamForward'),
        sunDir: gl.getUniformLocation(this._progVolFog, 'uSunDir'),
        time: gl.getUniformLocation(this._progVolFog, 'uTime'),
        nightFactor: gl.getUniformLocation(this._progVolFog, 'uNightFactor'),
        warmTint: gl.getUniformLocation(this._progVolFog, 'uWarmTint'),
        useShadowMap: gl.getUniformLocation(this._progVolFog, 'uUseShadowMap'),
        shadowsEnabled: gl.getUniformLocation(this._progVolFog, 'uShadowsEnabled'),
        shadowMaxDist: gl.getUniformLocation(this._progVolFog, 'uShadowMaxDist'),
        lightViewProj: gl.getUniformLocation(this._progVolFog, 'uLightViewProj[0]') ?? gl.getUniformLocation(this._progVolFog, 'uLightViewProj'),
        cascadeSplits: gl.getUniformLocation(this._progVolFog, 'uCascadeSplits'),
        shadowMap: gl.getUniformLocation(this._progVolFog, 'uShadowMap'),
      };
      this._uVolFogPassCommon = this._getVolFogUniformLocs(gl, this._progVolFog);
      gl.useProgram(this._progVolFog);
      if (this._uVolFogPass.sceneDepthTex !== null && this._uVolFogPass.sceneDepthTex !== undefined) gl.uniform1i(this._uVolFogPass.sceneDepthTex, 0);
      if (this._uVolFogPass.shadowMap !== null && this._uVolFogPass.shadowMap !== undefined) gl.uniform1i(this._uVolFogPass.shadowMap, 1);

      this._progBlitFog = this._createProgram(gl, SCENE_BLIT_VERTEX_SHADER_SRC, VOLUMETRIC_FOG_APPLY_FRAGMENT_SHADER_SRC);
      this._uBlitFogTex = gl.getUniformLocation(this._progBlitFog, 'uFogTex');
      this._uBlitFogTexelSize = gl.getUniformLocation(this._progBlitFog, 'uFogTexelSize');
      gl.useProgram(this._progBlitFog);
      if (this._uBlitFogTex !== null && this._uBlitFogTex !== undefined) gl.uniform1i(this._uBlitFogTex, 0);

      this._progFlare = this._createProgram(gl, FLARE_VERTEX_SHADER_SRC, FLARE_FRAGMENT_SHADER_SRC);
      this._uFlare = {
        viewProj: gl.getUniformLocation(this._progFlare, 'uViewProj'),
        emitterPos: gl.getUniformLocation(this._progFlare, 'uEmitterPos'),
        emitterDir: gl.getUniformLocation(this._progFlare, 'uEmitterDir'),
        camRight: gl.getUniformLocation(this._progFlare, 'uCamRight'),
        camUp: gl.getUniformLocation(this._progFlare, 'uCamUp'),
        time: gl.getUniformLocation(this._progFlare, 'uTime'),
        hdrOutput: gl.getUniformLocation(this._progFlare, 'uHdrOutput'),
      };

      this._progRte = this._createProgram(gl, RTE_VERTEX_SHADER_SRC, RTE_FRAGMENT_SHADER_SRC);
      this._uRte = {
        viewProj: gl.getUniformLocation(this._progRte, 'uViewProj'),
        instanced: gl.getUniformLocation(this._progRte, 'uInstanced'),
        rtePreset: gl.getUniformLocation(this._progRte, 'uRtePreset'),
        camPos: gl.getUniformLocation(this._progRte, 'uCamPos'),
        clipPlane: gl.getUniformLocation(this._progRte, 'uClipPlane'),
        sunDir: gl.getUniformLocation(this._progRte, 'uSunDir'),
        shadowCamPos: gl.getUniformLocation(this._progRte, 'uShadowCamPos'),
        camForward: gl.getUniformLocation(this._progRte, 'uCamForward'),
        fogColor: gl.getUniformLocation(this._progRte, 'uFogColor'),
        fogDensity: gl.getUniformLocation(this._progRte, 'uFogDensity'),
        time: gl.getUniformLocation(this._progRte, 'uTime'),
        duskFactor: gl.getUniformLocation(this._progRte, 'uDuskFactor'),
        nightFactor: gl.getUniformLocation(this._progRte, 'uNightFactor'),
        useShadowMap: gl.getUniformLocation(this._progRte, 'uUseShadowMap'),
        shadowsEnabled: gl.getUniformLocation(this._progRte, 'uShadowsEnabled'),
        shadowTexel: gl.getUniformLocation(this._progRte, 'uShadowTexel'),
        shadowMaxDist: gl.getUniformLocation(this._progRte, 'uShadowMaxDist'),
        shadowPcfRadius: gl.getUniformLocation(this._progRte, 'uShadowPcfRadius'),
        lightViewProj: gl.getUniformLocation(this._progRte, 'uLightViewProj[0]') ?? gl.getUniformLocation(this._progRte, 'uLightViewProj'),
        cascadeSplits: gl.getUniformLocation(this._progRte, 'uCascadeSplits'),
        cascadeTexelWorld: gl.getUniformLocation(this._progRte, 'uCascadeTexelWorld'),
        shadowMap: gl.getUniformLocation(this._progRte, 'uShadowMap'),
        hdrOutput: gl.getUniformLocation(this._progRte, 'uHdrOutput'),
        diagMode: gl.getUniformLocation(this._progRte, 'uDiagMode'),
      };
      this._uVolFogRte = this._getVolFogUniformLocs(gl, this._progRte);
      gl.useProgram(this._progRte);
      if (this._uRte.shadowMap !== null && this._uRte.shadowMap !== undefined) gl.uniform1i(this._uRte.shadowMap, 1);

      this._progRteSign = this._createProgram(gl, RTE_SIGN_VERTEX_SHADER_SRC, RTE_SIGN_FRAGMENT_SHADER_SRC);
      this._uRteSign = {
        viewProj: gl.getUniformLocation(this._progRteSign, 'uViewProj'),
        model: gl.getUniformLocation(this._progRteSign, 'uModel'),
        clipPlane: gl.getUniformLocation(this._progRteSign, 'uClipPlane'),
        signTex: gl.getUniformLocation(this._progRteSign, 'uSignTex'),
        sunDir: gl.getUniformLocation(this._progRteSign, 'uSunDir'),
        camPos: gl.getUniformLocation(this._progRteSign, 'uCamPos'),
        fogColor: gl.getUniformLocation(this._progRteSign, 'uFogColor'),
        fogDensity: gl.getUniformLocation(this._progRteSign, 'uFogDensity'),
        fogMaxDist: gl.getUniformLocation(this._progRteSign, 'uFogMaxDist'),
        duskFactor: gl.getUniformLocation(this._progRteSign, 'uDuskFactor'),
        nightFactor: gl.getUniformLocation(this._progRteSign, 'uNightFactor'),
        hdrOutput: gl.getUniformLocation(this._progRteSign, 'uHdrOutput'),
      };
      gl.useProgram(this._progRteSign);
      if (this._uRteSign.signTex !== null && this._uRteSign.signTex !== undefined) gl.uniform1i(this._uRteSign.signTex, 0);

      // Upload static scene & aircraft VAOs
      this._meshSky = this._uploadMesh(gl, buildSkyDomeData(), true);
      this._meshGround = this._uploadMesh(gl, buildGroundQuadData(), true);
      this._meshShadow = this._uploadMesh(gl, buildUnitShadowQuadData(), true);
      this._meshFullscreenTri = this._uploadMesh(gl, buildFullscreenTriData(), true);
      this._meshPondBasin = this._uploadMesh(gl, buildPondBasinData(WATER_POND_SPEC));
      this._meshPondWater = this._uploadMesh(gl, buildPondWaterData(WATER_POND_SPEC), true);
      this._meshMarmaraWater = this._uploadMesh(gl, buildMarmaraWaterData(), true);
      this._meshRunway = this._uploadMesh(gl, buildRunwayStaticData());
      this._meshBuildings = this._uploadMesh(gl, buildAirfieldBuildingsData());
      this._meshImpact = this._uploadMesh(gl, buildUnitSphereData(1, [1, 1, 1]));
      this._meshRunwayLights = this._uploadMesh(gl, buildRunwayLightsData());
      this._meshSigns = this._uploadMesh(gl, buildDistanceSignsData());
      this._meshHills = this._uploadMesh(gl, buildHillsData());
      this._meshModernRunway = this._uploadMesh(gl, buildModernRunwayData());
      this._meshModernExtras = this._uploadMesh(gl, buildModernAirfieldExtrasData(false));
      this._meshValleyExtras = this._uploadMesh(gl, buildModernAirfieldExtrasData(true));
      this._meshModernRadar = this._uploadMesh(gl, buildRadarDishData());
      this._meshModernTrees = this._uploadMesh(gl, buildPerimeterTreesData(false));
      this._meshValleyTrees = this._uploadMesh(gl, buildPerimeterTreesData(true));
      this._meshModernMountains = this._uploadMesh(gl, buildAlpineMountainsData(false));
      this._meshValleyMountains = this._uploadMesh(gl, buildAlpineMountainsData(true));
      this._meshPapiHousing = this._uploadMesh(gl, buildPapiHousingData());
      this._meshPapiLamp = this._uploadMesh(gl, buildPapiLampData());
      this._meshMarmaraCampus = this._uploadMesh(gl, buildMarmaraCampusData());
      this._meshMarmaraTrees = this._uploadMesh(gl, buildMarmaraTreesData());
      this._meshMarmaraHorizon = this._uploadMesh(gl, buildMarmaraHorizonData());
      this._meshMarmaraAlsHardware = this._uploadMesh(gl, buildMarmaraAlsHardwareData());
      this._meshMarmaraAlsLamps = this._uploadMesh(gl, buildMarmaraAlsLampsData());
      this._fxSmokeTex = this._createSmokeTexture(gl);
      this._effectsMesh = this._createEffectsMesh(gl);
      this._meshWindsockMast = this._uploadMesh(gl, buildWindsockMastData());
      this._meshWindsockSegs = [
        this._uploadMesh(gl, buildWindsockSegmentData(0.18, 0.158, 0.34, [0.98, 0.45, 0.09])),
        this._uploadMesh(gl, buildWindsockSegmentData(0.158, 0.136, 0.34, [0.96, 0.98, 0.99])),
        this._uploadMesh(gl, buildWindsockSegmentData(0.136, 0.114, 0.34, [0.98, 0.45, 0.09])),
        this._uploadMesh(gl, buildWindsockSegmentData(0.114, 0.092, 0.34, [0.96, 0.98, 0.99])),
        this._uploadMesh(gl, buildWindsockSegmentData(0.092, 0.070, 0.34, [0.98, 0.45, 0.09])),
      ];

      this._meshAircraftFuselage = this._uploadMesh(gl, buildAircraftFuselageData());
      this._meshAircraftCanopy = this._uploadMesh(gl, buildAircraftCanopyData());
      this._meshAircraftWingCenter = this._uploadMesh(gl, buildAircraftWingCenterData());
      this._meshAircraftWingL = this._uploadMesh(gl, buildAircraftWingHalfData('left'));
      this._meshAircraftWingR = this._uploadMesh(gl, buildAircraftWingHalfData('right'));
      this._meshAircraftNacelle = this._uploadMesh(gl, buildAircraftNacelleData());
      this._meshVTailFinL = this._uploadMesh(gl, buildVTailFinData('left'));
      this._meshVTailFinR = this._uploadMesh(gl, buildVTailFinData('right'));
      // SuperNova v2 CAD meshes
      this._meshAircraftFuselageV2 = this._uploadMesh(gl, buildAircraftFuselageV2Data());
      this._meshAircraftCanopyV2 = this._uploadMesh(gl, buildAircraftCanopyV2Data());
      this._meshAircraftWingCenterV2 = this._uploadMesh(gl, buildAircraftWingCenterV2Data());
      this._meshAircraftWingLV2 = this._uploadMesh(gl, buildAircraftWingHalfV2Data('left'));
      this._meshAircraftWingRV2 = this._uploadMesh(gl, buildAircraftWingHalfV2Data('right'));
      this._meshAircraftNacelleV2 = this._uploadMesh(gl, buildAircraftNacelleV2Data());
      this._meshVTailFinLV2 = this._uploadMesh(gl, buildVTailFinV2Data('left'));
      this._meshVTailFinRV2 = this._uploadMesh(gl, buildVTailFinV2Data('right'));
      this._meshWingletV2L = this._uploadMesh(gl, buildWingletV2Data('left'));
      this._meshWingletV2R = this._uploadMesh(gl, buildWingletV2Data('right'));
      this._meshAileronV2 = this._uploadMesh(gl, buildAileronData([0.13, 0.14, 0.17], [0.16, 0.17, 0.20], [0.08, 0.09, 0.11]));
      this._meshTaileronLV2 = this._uploadMesh(gl, buildTaileronData('left', [0.14, 0.15, 0.18], [0.18, 0.19, 0.22], [0.09, 0.10, 0.12]));
      this._meshTaileronRV2 = this._uploadMesh(gl, buildTaileronData('right', [0.14, 0.15, 0.18], [0.18, 0.19, 0.22], [0.09, 0.10, 0.12]));
      // SuperNova v3 CAD meshes
      this._meshAircraftFuselageV3 = this._uploadMesh(gl, buildAircraftFuselageV3Data());
      this._meshAircraftCanopyV3 = this._uploadMesh(gl, buildAircraftCanopyV3Data());
      this._meshAircraftWingCenterV3 = this._uploadMesh(gl, buildAircraftWingCenterV3Data());
      this._meshAircraftWingLV3 = this._uploadMesh(gl, buildAircraftWingHalfV3Data('left'));
      this._meshAircraftWingRV3 = this._uploadMesh(gl, buildAircraftWingHalfV3Data('right'));
      this._meshAircraftNacelleV3 = this._uploadMesh(gl, buildAircraftNacelleV3Data());
      this._meshGpsMastV3 = this._uploadMesh(gl, buildGpsMastV3Data());
      this._meshVTailFinLV3 = this._uploadMesh(gl, buildVTailFinV3Data('left'));
      this._meshVTailFinRV3 = this._uploadMesh(gl, buildVTailFinV3Data('right'));
      this._meshAileronV3 = this._uploadMesh(gl, buildAileronData([0.40, 0.42, 0.45], [0.46, 0.48, 0.51], [0.30, 0.32, 0.35]));
      this._meshTaileronLV3 = this._uploadMesh(gl, buildTaileronData('left', [0.40, 0.42, 0.45], [0.46, 0.48, 0.51], [0.30, 0.32, 0.35]));
      this._meshTaileronRV3 = this._uploadMesh(gl, buildTaileronData('right', [0.40, 0.42, 0.45], [0.46, 0.48, 0.51], [0.30, 0.32, 0.35]));
      this._meshPropBladesCarbon = this._uploadMesh(gl, buildPropBladesData(true));
      this._meshVStab = this._uploadMesh(gl, buildVStabFinData());
      this._meshRudder = this._uploadMesh(gl, buildRudderSurfaceData());
      this._meshHStab = this._uploadMesh(gl, buildHStabData());
      this._meshElevator = this._uploadMesh(gl, buildElevatorData());
      this._meshTailBoom = this._uploadMesh(gl, buildTailBoomData());
      this._meshWinglet = this._uploadMesh(gl, buildWingletData());
      this._meshFlap = this._uploadMesh(gl, buildFlapData());
      this._meshNoseGear = this._uploadMesh(gl, buildNoseGearData());
      this._meshGearWheel = this._uploadMesh(gl, buildGearWheelData());
      this._meshTargetUavBody = this._uploadMesh(gl, buildTargetUavBodyData());
      this._meshNavLeft = this._uploadMesh(gl, buildUnitSphereData(0.022, [0.98, 0.25, 0.25]));
      this._meshNavRight = this._uploadMesh(gl, buildUnitSphereData(0.022, [0.18, 0.92, 0.42]));
      this._meshNavWhite = this._uploadMesh(gl, buildUnitSphereData(0.020, [1.0, 0.98, 0.94]));
      this._meshObsBeacon = this._uploadMesh(gl, buildUnitSphereData(0.28, [1.0, 0.22, 0.14]));
      {
        const fd = buildFlareBillboardsData(FLARE_HDR_COLORS.particleCount);
        const fVao = gl.createVertexArray();
        this._vaos.push(fVao);
        gl.bindVertexArray(fVao);
        const cBuf = gl.createBuffer();
        this._buffers.push(cBuf);
        gl.bindBuffer(gl.ARRAY_BUFFER, cBuf);
        gl.bufferData(gl.ARRAY_BUFFER, fd.corners, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        const sBuf = gl.createBuffer();
        this._buffers.push(sBuf);
        gl.bindBuffer(gl.ARRAY_BUFFER, sBuf);
        gl.bufferData(gl.ARRAY_BUFFER, fd.seeds, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
        const iBuf = gl.createBuffer();
        this._buffers.push(iBuf);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, iBuf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, fd.idx, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        this._meshFlarePlume = { vao: fVao, count: fd.count, indexType: gl.UNSIGNED_SHORT };
      }
      this._meshAileron = this._uploadMesh(gl, buildAileronData());
      this._meshTaileronL = this._uploadMesh(gl, buildTaileronData('left'));
      this._meshTaileronR = this._uploadMesh(gl, buildTaileronData('right'));
      this._meshPropBlades = this._uploadMesh(gl, buildPropBladesData());
      this._meshPropBlur = this._uploadMesh(gl, buildPropBlurDiscData());
      this._meshGateRing = this._uploadMesh(gl, buildGateRingData());
      this._meshGateArrow = this._uploadMesh(gl, buildArrowData());
      this._meshBeaconPillar = this._uploadMesh(gl, buildBeaconPillarData());
      this._meshDiamond = this._uploadMesh(gl, buildDiamondData());

      this._signsTexture = this._createDistanceSignsTexture(gl);
      this._runwayModernTex = this._createModernRunwayTexture(gl);
      this._propBlurTex = this._createPropBlurTexture(gl);
      this._shadowFallbackTex = this._createDummyShadowArrayTexture(gl);
      this._whiteFallbackTex = this._createDummyWhiteTexture(gl);
      {
        const bTex = gl.createTexture();
        this._textures.push(bTex);
        gl.bindTexture(gl.TEXTURE_2D, bTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
        gl.bindTexture(gl.TEXTURE_2D, null);
        this._blackFallbackTex = bTex;
      }
      const albedoTexSize = (Number(gl.getParameter?.(gl.MAX_TEXTURE_SIZE)) || 0) >= 256 ? 256 : 16;
      ({ albedoTex: this._texSoil, normTex: this._normSoil } = this._createTileablePbrPair(gl, 'soil', albedoTexSize));
      ({ albedoTex: this._texDryGrass, normTex: this._normDryGrass } = this._createTileablePbrPair(gl, 'dryGrass', albedoTexSize));
      ({ albedoTex: this._texGravel, normTex: this._normGravel } = this._createTileablePbrPair(gl, 'gravel', albedoTexSize));
      ({ albedoTex: this._texDrainStone, normTex: this._normDrainStone } = this._createTileablePbrPair(gl, 'drainStone', albedoTexSize));
      ({ albedoTex: this._texRock, normTex: this._normRock } = this._createTileablePbrPair(gl, 'rock', albedoTexSize));
      ({ albedoTex: this._texConcrete, normTex: this._normConcrete } = this._createTileablePbrPair(gl, 'concrete', albedoTexSize));
      ({ albedoTex: this._texRoof, normTex: this._normRoof } = this._createTileablePbrPair(gl, 'roof', albedoTexSize));
      ({ albedoTex: this._texWoodDoor, normTex: this._normWoodDoor } = this._createTileablePbrPair(gl, 'woodDoor', albedoTexSize));
      ({ albedoTex: this._texUavComposite, normTex: this._normUavComposite } = this._createTileablePbrPair(gl, 'uavComposite', albedoTexSize));
      this._initShadowFbo(gl);

      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.clearColor(FOG_COLOR[0], FOG_COLOR[1], FOG_COLOR[2], 1.0);

      this.glAvailable = true;
      this.glError = null;
      this.resize();
    } catch (err) {
      this.glAvailable = false;
      this.glError = err?.message || String(err);
    }
  }

  _compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    if (!sh) throw new Error('WebGL2 shader nesnesi oluşturulamadı.');
    this._shaders.push(sh);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || 'Bilinmeyen shader derleme hatası';
      throw new Error(`Shader derleme hatası: ${log}`);
    }
    return sh;
  }

  _createProgram(gl, vsSrc, fsSrc) {
    const vs = this._compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = this._compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error('WebGL2 program nesnesi oluşturulamadı.');
    this._programs.push(prog);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'Bilinmeyen program link hatası';
      throw new Error(`Program link hatası: ${log}`);
    }
    return prog;
  }

  // One immutable buffer per mesh. Contiguous attribute blocks keep the
  // depth pass reading only positions and preserve every original float.
  _uploadStaticAttributes(gl, streams) {
    const buffer = gl.createBuffer();
    this._buffers.push(buffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const packed = new Float32Array(streams.reduce((n, [values]) => n + values.length, 0));
    let offset = 0;
    for (let loc = 0; loc < streams.length; loc++) {
      const [values, size] = streams[loc];
      packed.set(values, offset);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, offset * Float32Array.BYTES_PER_ELEMENT);
      offset += values.length;
    }
    gl.bufferData(gl.ARRAY_BUFFER, packed, gl.STATIC_DRAW);
  }

  _uploadMesh(gl, mesh, posOnly = false) {
    const vao = gl.createVertexArray();
    this._vaos.push(vao);
    gl.bindVertexArray(vao);
    const streams = [[mesh.pos, 3]];
    if (!posOnly) {
      streams.push([mesh.norm, 3], [mesh.col, 3], [mesh.uv, 2], [computeMeshTangents(mesh), 4]);
    }
    this._uploadStaticAttributes(gl, streams);

    const ebo = gl.createBuffer();
    this._buffers.push(ebo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    const useUint32 = mesh.vCount > 65535;
    gl.bufferData(
      gl.ELEMENT_ARRAY_BUFFER,
      useUint32 ? new Uint32Array(mesh.idx) : new Uint16Array(mesh.idx),
      gl.STATIC_DRAW
    );

    gl.bindVertexArray(null);
    return {
      vao,
      count: mesh.idx.length,
      indexType: useUint32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
      localBounds: posOnly ? null : localMeshBounds(mesh.pos),
      treeRanges: mesh.treeRanges,
    };
  }

  _createDistanceSignsTexture(gl) {
    const tex = gl.createTexture();
    this._textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const doc = globalThis.document;
    if (doc && typeof doc.createElement === 'function') {
      const c = doc.createElement('canvas');
      c.width = 512;
      c.height = 128;
      const ctx = c.getContext?.('2d');
      if (ctx) {
        const labels = ['-100m', '-50m', '0m', '+50m', '+100m'];
        const tileW = 512 / 5;
        for (let i = 0; i < 5; i++) {
          const x = i * tileW;
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(x, 0, tileW, 128);
          ctx.strokeStyle = '#facc15';
          ctx.lineWidth = 4;
          ctx.strokeRect(x + 4, 4, tileW - 8, 120);
          ctx.fillStyle = '#facc15';
          ctx.font = 'bold 28px Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(labels[i], x + tileW * 0.5, 64);
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return tex;
      }
    }

    // Fallback solid 2x2 texture when offscreen DOM canvas is unavailable
    const fallback = new Uint8Array([
      250, 204, 21, 255, 250, 204, 21, 255,
      250, 204, 21, 255, 250, 204, 21, 255,
    ]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, fallback);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _createTileablePbrPair(gl, kind, size = 256) {
    const repeat = typeof gl.REPEAT === 'number' ? gl.REPEAT : 0x2901;
    const aniso = gl.getExtension?.('EXT_texture_filter_anisotropic');
    const maxA = (aniso && aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)
      ? Math.min(8, Number(gl.getParameter?.(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 4)
      : 0;
    const albedoPixels = generateTileableAlbedoPixels(kind, size);
    const albedoTex = gl.createTexture();
    this._textures.push(albedoTex);
    gl.bindTexture(gl.TEXTURE_2D, albedoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, albedoPixels);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (maxA > 0 && aniso?.TEXTURE_MAX_ANISOTROPY_EXT) {
      gl.texParameterf?.(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxA);
    }

    // Normal + roughness packed strictly in LINEAR RGBA8 space (RGB = normal, A = roughness)
    const normPixels = generateNormalRoughnessFromAlbedo(albedoPixels, size, kind);
    const normInternalFmt = typeof gl.RGBA8 === 'number' ? gl.RGBA8 : gl.RGBA;
    const normTex = gl.createTexture();
    this._textures.push(normTex);
    gl.bindTexture(gl.TEXTURE_2D, normTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat);
    gl.texImage2D(gl.TEXTURE_2D, 0, normInternalFmt, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, normPixels);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (maxA > 0 && aniso?.TEXTURE_MAX_ANISOTROPY_EXT) {
      gl.texParameterf?.(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxA);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { albedoTex, normTex };
  }

  _createTileableAlbedoTex(gl, kind, size = 256) {
    const tex = gl.createTexture();
    this._textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const repeat = typeof gl.REPEAT === 'number' ? gl.REPEAT : 0x2901;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat);
    const pixels = generateTileableAlbedoPixels(kind, size);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.generateMipmap(gl.TEXTURE_2D);
    const aniso = gl.getExtension?.('EXT_texture_filter_anisotropic');
    if (aniso && aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT && aniso.TEXTURE_MAX_ANISOTROPY_EXT) {
      const maxA = Number(gl.getParameter?.(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 4;
      gl.texParameterf?.(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxA));
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _createDummyWhiteTexture(gl) {
    const tex = gl.createTexture();
    this._textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const white = new Uint8Array([255, 255, 255, 255]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, white);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _createSmokeTexture(gl) {
    const tex = gl.createTexture();
    this._textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const size = 32;
    const pixels = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      const ny = (y + 0.5) / size * 2 - 1;
      for (let x = 0; x < size; x++) {
        const nx = (x + 0.5) / size * 2 - 1;
        const r2 = nx * nx + ny * ny;
        const falloff = r2 >= 1 ? 0 : (1 - r2) * (1 - r2);
        const idx = (y * size + x) * 4;
        pixels[idx] = 255;
        pixels[idx + 1] = 255;
        pixels[idx + 2] = 255;
        pixels[idx + 3] = Math.round(falloff * 240);
      }
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _createEffectsMesh(gl) {
    const vao = gl.createVertexArray();
    this._vaos.push(vao);
    gl.bindVertexArray(vao);

    const vbo = gl.createBuffer();
    this._buffers.push(vbo);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this._fxVerts.byteLength, gl.DYNAMIC_DRAW ?? gl.STATIC_DRAW);
    const sizes = [3, 3, 3, 2];
    const offsets = [0, 12, 24, 36];
    for (let loc = 0; loc < 4; loc++) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, sizes[loc], gl.FLOAT, false, 44, offsets[loc]);
    }

    const ebo = gl.createBuffer();
    this._buffers.push(ebo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    const indices = new Uint16Array(this._fxMax * 6);
    for (let q = 0; q < this._fxMax; q++) {
      const b = q * 4;
      const o = q * 6;
      indices[o] = b; indices[o + 1] = b + 1; indices[o + 2] = b + 2;
      indices[o + 3] = b; indices[o + 4] = b + 2; indices[o + 5] = b + 3;
    }
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    return {
      vbo,
      meshView: { vao, count: 0, indexType: gl.UNSIGNED_SHORT },
    };
  }

  _createModernRunwayTexture(gl) {
    const tex = gl.createTexture();
    this._textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const applyAniso = () => {
      const aniso = gl.getExtension?.('EXT_texture_filter_anisotropic');
      if (aniso && aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT && aniso.TEXTURE_MAX_ANISOTROPY_EXT) {
        const maxA = Number(gl.getParameter?.(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 4;
        gl.texParameterf?.(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxA));
      }
    };

    const doc = globalThis.document;
    if (doc && typeof doc.createElement === 'function') {
      const c = doc.createElement('canvas');
      c.width = 1024;
      c.height = 2048;
      const ctx = c.getContext?.('2d');
      if (ctx) {
        // Textured brushed neutral asphalt surface (1024x2048 crisp aggregate, desaturated near #5E5C5A-#7D7B78)
        ctx.fillStyle = '#474645';
        ctx.fillRect(0, 0, 1024, 2048);
        let seed = 0x41F29A1B;
        for (let i = 0; i < 12000; i++) {
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
          const x = (seed % 1024);
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
          const y = (seed % 2048);
          const v = 52 + (seed & 39);
          ctx.fillStyle = `rgb(${v},${v},${v})`;
          ctx.fillRect(x, y, 2, 2);
        }

        ctx.save();
        ctx.scale(2, 2);
        // Subtle longitudinal tire skid marks in touchdown zones
        const drawSkids = (yStart, yEnd) => {
          const grad = ctx.createLinearGradient(0, yStart, 0, yEnd);
          grad.addColorStop(0, 'rgba(12,14,18,0)');
          grad.addColorStop(0.5, 'rgba(12,14,18,0.55)');
          grad.addColorStop(1, 'rgba(12,14,18,0)');
          ctx.fillStyle = grad;
          ctx.fillRect(205, yStart, 102, yEnd - yStart);
        };
        drawSkids(110, 290);
        drawSkids(734, 914);

        // White edge stripes
        ctx.fillStyle = '#e8edf2';
        ctx.fillRect(10, 8, 9, 1008);
        ctx.fillRect(493, 8, 9, 1008);

        // Threshold piano keys (both ends)
        for (const yBar of [14, 968]) {
          for (let k = -3; k <= 2; k++) {
            const x = 256 + (k + 0.5) * 66 - 14;
            ctx.fillRect(x, yBar, 28, 42);
          }
        }
        // Aiming point blocks
        for (const yAim of [140, 840]) {
          ctx.fillRect(126, yAim, 40, 44);
          ctx.fillRect(346, yAim, 40, 44);
        }
        // Dashed centerline
        for (let y = 128; y <= 880; y += 64) {
          ctx.fillRect(249, y, 14, 34);
        }
        // Runway numbers 18 (north end) and 36 (south end)
        ctx.fillStyle = '#f1f5f9';
        ctx.font = 'bold 54px Consolas, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('36', 256, 922);
        ctx.save();
        ctx.translate(256, 102);
        ctx.rotate(Math.PI);
        ctx.fillText('18', 0, 0);
        ctx.restore();
        ctx.restore();

        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
        gl.generateMipmap(gl.TEXTURE_2D);
        applyAniso();
        gl.bindTexture(gl.TEXTURE_2D, null);
        return tex;
      }
    }

    const fallback = new Uint8Array([38, 42, 48, 255, 38, 42, 48, 255, 38, 42, 48, 255, 38, 42, 48, 255]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, fallback);
    gl.generateMipmap(gl.TEXTURE_2D);
    applyAniso();
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _createPropBlurTexture(gl) {
    const tex = gl.createTexture();
    this._textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const doc = globalThis.document;
    if (doc && typeof doc.createElement === 'function') {
      const c = doc.createElement('canvas');
      c.width = 128;
      c.height = 128;
      const ctx = c.getContext?.('2d');
      if (ctx) {
        const cx = 64, cy = 64;
        const rg = ctx.createRadialGradient(cx, cy, 4, cx, cy, 62);
        rg.addColorStop(0.0, 'rgba(200, 210, 225, 0.15)');
        rg.addColorStop(0.45, 'rgba(60, 68, 82, 0.55)');
        rg.addColorStop(0.82, 'rgba(55, 62, 74, 0.45)');
        rg.addColorStop(0.91, 'rgba(252, 204, 24, 0.85)');
        rg.addColorStop(0.98, 'rgba(252, 204, 24, 0.15)');
        rg.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
        ctx.fillStyle = rg;
        ctx.fillRect(0, 0, 128, 128);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return tex;
      }
    }

    const fallback = new Uint8Array([240, 220, 140, 220, 240, 220, 140, 220, 240, 220, 140, 220, 240, 220, 140, 220]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, fallback);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _createDummyShadowArrayTexture(gl) {
    if (
      typeof gl.TEXTURE_2D_ARRAY === 'number' &&
      typeof gl.texImage3D === 'function' &&
      typeof gl.DEPTH_COMPONENT24 === 'number' &&
      typeof gl.DEPTH_COMPONENT === 'number' &&
      typeof gl.UNSIGNED_INT === 'number'
    ) {
      const tex = gl.createTexture();
      this._textures.push(tex);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const whiteDepth = new Uint32Array(CSM_CASCADE_COUNT).fill(0xFFFFFFFF);
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.DEPTH_COMPONENT24, 1, 1, CSM_CASCADE_COUNT, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, whiteDepth);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      this._shadowTexIsArray = true;
      return tex;
    }
    this._shadowTexIsArray = false;
    return this._createDummyWhiteTexture(gl);
  }

  _initShadowFbo(gl) {
    this._hasShadowFbo = false;
    const isSoftwareGl = /swiftshader|llvmpipe|software|microsoft basic/i.test(this.gpuName || '');
    const canCsmFbo = !isSoftwareGl &&
      typeof gl.TEXTURE_2D_ARRAY === 'number' &&
      typeof gl.texImage3D === 'function' &&
      typeof gl.framebufferTextureLayer === 'function' &&
      typeof gl.FRAMEBUFFER === 'number' &&
      typeof gl.FRAMEBUFFER_COMPLETE === 'number' &&
      typeof gl.DEPTH_ATTACHMENT === 'number' &&
      typeof gl.DEPTH_COMPONENT24 === 'number' &&
      typeof gl.DEPTH_COMPONENT === 'number' &&
      typeof gl.UNSIGNED_INT === 'number' &&
      typeof gl.NEAREST === 'number' &&
      typeof gl.createFramebuffer === 'function' &&
      typeof gl.bindFramebuffer === 'function' &&
      typeof gl.checkFramebufferStatus === 'function' &&
      typeof gl.deleteFramebuffer === 'function' &&
      typeof gl.colorMask === 'function';
    if (!canCsmFbo) return;

    try {
      const maxTex = Number(gl.getParameter?.(gl.MAX_TEXTURE_SIZE)) || 4096;
      this._shadowSize = Math.min(this._shadowConfig.resolution, Math.max(512, maxTex));
      if (!this._progDepth) {
        this._progDepth = this._createProgram(gl, DEPTH_VERTEX_SHADER_SRC, DEPTH_FRAGMENT_SHADER_SRC);
        this._uDepth = {
          lightViewProj: gl.getUniformLocation(this._progDepth, 'uLightViewProj'),
          depthModel: gl.getUniformLocation(this._progDepth, 'uDepthModel'),
        };
      }
      const depthTex = gl.createTexture();
      this._textures.push(depthTex);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, depthTex);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        gl.DEPTH_COMPONENT24,
        this._shadowSize,
        this._shadowSize,
        CSM_CASCADE_COUNT,
        0,
        gl.DEPTH_COMPONENT,
        gl.UNSIGNED_INT,
        null
      );

      const fbo = gl.createFramebuffer();
      this._framebuffers.push(fbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, depthTex, 0, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      if (status === gl.FRAMEBUFFER_COMPLETE) {
        this._shadowFbo = fbo;
        this._shadowDepthTex = depthTex;
        this._hasShadowFbo = true;
        this._csmDirtyAll = true;
      }
    } catch {
      try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch {}
      this._hasShadowFbo = false;
    }
  }

  _destroyWaterFbos(gl) {
    const rmTex = (t) => {
      if (!t) return;
      try { gl?.deleteTexture?.(t); } catch {}
      this._textures = this._textures.filter(x => x !== t);
    };
    const rmFbo = (f) => {
      if (!f) return;
      try { gl?.deleteFramebuffer?.(f); } catch {}
      this._framebuffers = this._framebuffers.filter(x => x !== f);
    };
    rmFbo(this._reflFbo);
    rmTex(this._reflColorTex);
    rmTex(this._reflDepthTex);
    rmFbo(this._sceneFbo);
    rmTex(this._sceneColorTex);
    rmTex(this._sceneDepthTex);
    this._reflFbo = null;
    this._reflColorTex = null;
    this._reflDepthTex = null;
    this._reflWidth = 0;
    this._reflHeight = 0;
    this._sceneFbo = null;
    this._sceneColorTex = null;
    this._sceneDepthTex = null;
    this._sceneFboWidth = 0;
    this._sceneFboHeight = 0;
    this._hasWaterFbos = false;
    this._reflIsFloat16 = false;
  }

  _initWaterFbos(gl, glW, glH) {
    this._destroyWaterFbos(gl);
    const isSoftwareGl = /swiftshader|llvmpipe|software|microsoft basic/i.test(this.gpuName || '');
    const w = Math.max(1, Math.round(Number(glW) || 0));
    const h = Math.max(1, Math.round(Number(glH) || 0));
    const canWaterFbo = !isSoftwareGl && w >= 2 && h >= 2 &&
      typeof gl.FRAMEBUFFER === 'number' &&
      typeof gl.FRAMEBUFFER_COMPLETE === 'number' &&
      typeof gl.COLOR_ATTACHMENT0 === 'number' &&
      typeof gl.DEPTH_ATTACHMENT === 'number' &&
      typeof gl.DEPTH_COMPONENT24 === 'number' &&
      typeof gl.DEPTH_COMPONENT === 'number' &&
      typeof gl.UNSIGNED_INT === 'number' &&
      typeof gl.createFramebuffer === 'function' &&
      typeof gl.bindFramebuffer === 'function' &&
      typeof gl.framebufferTexture2D === 'function' &&
      typeof gl.checkFramebufferStatus === 'function' &&
      typeof gl.deleteFramebuffer === 'function';
    if (!canWaterFbo) return;

    const makeColorDepthFbo = (fw, fh, preferFloat16) => {
      const fbo = gl.createFramebuffer();
      this._framebuffers.push(fbo);
      const colorTex = gl.createTexture();
      this._textures.push(colorTex);
      const depthTex = gl.createTexture();
      this._textures.push(depthTex);

      const useF16 = Boolean(
        preferFloat16 &&
        typeof gl.RGBA16F === 'number' &&
        typeof gl.HALF_FLOAT === 'number' &&
        gl.getExtension?.('EXT_color_buffer_float')
      );

      gl.bindTexture(gl.TEXTURE_2D, colorTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D, 0,
        useF16 ? gl.RGBA16F : (typeof gl.RGBA8 === 'number' ? gl.RGBA8 : gl.RGBA),
        fw, fh, 0, gl.RGBA,
        useF16 ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE,
        null
      );

      gl.bindTexture(gl.TEXTURE_2D, depthTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, fw, fh, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
      let status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

      // If RGBA16F attachment is incomplete on this GPU, retry RGBA8/UNSIGNED_BYTE
      let actualF16 = useF16;
      if (status !== gl.FRAMEBUFFER_COMPLETE && useF16) {
        gl.bindTexture(gl.TEXTURE_2D, colorTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, typeof gl.RGBA8 === 'number' ? gl.RGBA8 : gl.RGBA, fw, fh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        actualF16 = false;
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        try { gl.deleteFramebuffer(fbo); } catch {}
        try { gl.deleteTexture(colorTex); } catch {}
        try { gl.deleteTexture(depthTex); } catch {}
        this._framebuffers = this._framebuffers.filter(x => x !== fbo);
        this._textures = this._textures.filter(x => x !== colorTex && x !== depthTex);
        return null;
      }
      return { fbo, colorTex, depthTex, width: fw, height: fh, isFloat16: actualF16 };
    };

    try {
      const scale = clamp(finiteOr(this._planarReflConfig.resolutionScale, 1.0), 0.25, 1.0);
      const rw = Math.max(2, Math.round(w * scale));
      const rh = Math.max(2, Math.round(h * scale));
      const refl = makeColorDepthFbo(rw, rh, true);
      const scene = makeColorDepthFbo(w, h, true);
      if (refl && scene) {
        this._reflFbo = refl.fbo;
        this._reflColorTex = refl.colorTex;
        this._reflDepthTex = refl.depthTex;
        this._reflWidth = refl.width;
        this._reflHeight = refl.height;
        this._reflIsFloat16 = refl.isFloat16;
        this._sceneFbo = scene.fbo;
        this._sceneColorTex = scene.colorTex;
        this._sceneDepthTex = scene.depthTex;
        this._sceneFboWidth = scene.width;
        this._sceneFboHeight = scene.height;
        this._hasWaterFbos = true;
      } else {
        this._destroyWaterFbos(gl);
      }
    } catch {
      try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch {}
      this._destroyWaterFbos(gl);
    }
  }

  _destroyHdrBloomFbos(gl) {
    const rmTex = (t) => {
      if (!t) return;
      try { gl?.deleteTexture?.(t); } catch {}
      this._textures = this._textures.filter(x => x !== t);
    };
    const rmFbo = (f) => {
      if (!f) return;
      try { gl?.deleteFramebuffer?.(f); } catch {}
      this._framebuffers = this._framebuffers.filter(x => x !== f);
    };
    rmFbo(this._hdrSceneFbo);
    rmTex(this._hdrSceneColorTex);
    rmTex(this._hdrSceneDepthTex);
    rmFbo(this._volFogFbo);
    rmTex(this._volFogTex);
    rmFbo(this._tonemappedFbo);
    rmTex(this._tonemappedTex);
    for (const f of this._bloomDownFbos) rmFbo(f);
    for (const t of this._bloomDownTex) rmTex(t);
    for (const f of this._bloomUpFbos) rmFbo(f);
    for (const t of this._bloomUpTex) rmTex(t);
    this._hdrSceneFbo = null;
    this._hdrSceneColorTex = null;
    this._hdrSceneDepthTex = null;
    this._volFogFbo = null;
    this._volFogTex = null;
    this._volFogWidth = 0;
    this._volFogHeight = 0;
    this._tonemappedFbo = null;
    this._tonemappedTex = null;
    this._hdrWidth = 0;
    this._hdrHeight = 0;
    this._bloomDownFbos = [];
    this._bloomDownTex = [];
    this._bloomDownSizes = [];
    this._bloomUpFbos = [];
    this._bloomUpTex = [];
    this._bloomUpSizes = [];
    this._hasHdrFbos = false;
    this._hdrIsFloat16 = false;
    this._bloomIsFloat16 = false;
  }

  _initHdrBloomFbos(gl, glW, glH) {
    this._destroyHdrBloomFbos(gl);
    const isSoftwareGl = /swiftshader|llvmpipe|software|microsoft basic/i.test(this.gpuName || '');
    const w = Math.max(1, Math.round(Number(glW) || 0));
    const h = Math.max(1, Math.round(Number(glH) || 0));
    const canHdr = !isSoftwareGl && w >= 4 && h >= 4 &&
      typeof gl.FRAMEBUFFER === 'number' &&
      typeof gl.FRAMEBUFFER_COMPLETE === 'number' &&
      typeof gl.COLOR_ATTACHMENT0 === 'number' &&
      typeof gl.DEPTH_ATTACHMENT === 'number' &&
      typeof gl.DEPTH_COMPONENT24 === 'number' &&
      typeof gl.DEPTH_COMPONENT === 'number' &&
      typeof gl.UNSIGNED_INT === 'number' &&
      typeof gl.RGBA16F === 'number' &&
      typeof gl.HALF_FLOAT === 'number' &&
      Boolean(gl.getExtension?.('EXT_color_buffer_float')) &&
      typeof gl.createFramebuffer === 'function' &&
      typeof gl.bindFramebuffer === 'function' &&
      typeof gl.framebufferTexture2D === 'function' &&
      typeof gl.checkFramebufferStatus === 'function' &&
      typeof gl.deleteFramebuffer === 'function';
    if (!canHdr) return;

    const makeF16Fbo = (fw, fh, withDepth) => {
      const fbo = gl.createFramebuffer();
      this._framebuffers.push(fbo);
      const colorTex = gl.createTexture();
      this._textures.push(colorTex);
      let depthTex = null;

      gl.bindTexture(gl.TEXTURE_2D, colorTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, fw, fh, 0, gl.RGBA, gl.HALF_FLOAT, null);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);

      if (withDepth) {
        depthTex = gl.createTexture();
        this._textures.push(depthTex);
        gl.bindTexture(gl.TEXTURE_2D, depthTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, fw, fh, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
      }

      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        try { gl.deleteFramebuffer(fbo); } catch {}
        try { gl.deleteTexture(colorTex); } catch {}
        if (depthTex) try { gl.deleteTexture(depthTex); } catch {}
        this._framebuffers = this._framebuffers.filter(x => x !== fbo);
        this._textures = this._textures.filter(x => x !== colorTex && x !== depthTex);
        return null;
      }
      return { fbo, colorTex, depthTex, width: fw, height: fh };
    };

    try {
      const mainHdr = makeF16Fbo(w, h, true);
      if (!mainHdr) return;
      this._hdrSceneFbo = mainHdr.fbo;
      this._hdrSceneColorTex = mainHdr.colorTex;
      this._hdrSceneDepthTex = mainHdr.depthTex;
      this._hdrWidth = w;
      this._hdrHeight = h;

      const levels = clamp(Math.round(this._bloomConfig.mipLevels || 5), 3, 6);
      let mw = w;
      let mh = h;
      for (let i = 0; i < levels; i++) {
        mw = Math.max(2, Math.floor(mw / 2));
        mh = Math.max(2, Math.floor(mh / 2));
        const d = makeF16Fbo(mw, mh, false);
        if (!d) {
          this._destroyHdrBloomFbos(gl);
          return;
        }
        this._bloomDownFbos.push(d.fbo);
        this._bloomDownTex.push(d.colorTex);
        this._bloomDownSizes.push([mw, mh]);
      }
      for (let i = 0; i < levels - 1; i++) {
        const [uw, uh] = this._bloomDownSizes[i];
        const u = makeF16Fbo(uw, uh, false);
        if (!u) {
          this._destroyHdrBloomFbos(gl);
          return;
        }
        this._bloomUpFbos.push(u.fbo);
        this._bloomUpTex.push(u.colorTex);
        this._bloomUpSizes.push([uw, uh]);
      }
      // Quarter-res capped RGBA16F volumetric fog FBO (max 480x300 for <= 4.16 ms @ 2560x1600 with bilateral tent upsample)
      const vfScale = Math.min(w >= 960 ? 0.25 : 0.5, 480 / Math.max(w, 1), 300 / Math.max(h, 1));
      const vw = Math.max(2, Math.min(w, Math.max(120, Math.round(w * vfScale))));
      const vh = Math.max(2, Math.min(h, Math.max(68, Math.round(h * vfScale))));
      const vfFbo = makeF16Fbo(vw, vh, false);
      if (vfFbo) {
        this._volFogFbo = vfFbo.fbo;
        this._volFogTex = vfFbo.colorTex;
        this._volFogWidth = vw;
        this._volFogHeight = vh;
      }
      // Optional RGBA8 post-tonemap buffer for FXAA pass (strictly before 2D HUD)
      if (typeof gl.RGBA8 === 'number' && typeof gl.UNSIGNED_BYTE === 'number') {
        const tmFbo = gl.createFramebuffer();
        this._framebuffers.push(tmFbo);
        const tmTex = gl.createTexture();
        this._textures.push(tmTex);
        gl.bindTexture(gl.TEXTURE_2D, tmTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, tmFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tmTex, 0);
        const tmStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        if (tmStatus === gl.FRAMEBUFFER_COMPLETE) {
          this._tonemappedFbo = tmFbo;
          this._tonemappedTex = tmTex;
        } else {
          try { gl.deleteFramebuffer(tmFbo); } catch {}
          try { gl.deleteTexture(tmTex); } catch {}
          this._framebuffers = this._framebuffers.filter(x => x !== tmFbo);
          this._textures = this._textures.filter(x => x !== tmTex);
        }
      }
      this._hasHdrFbos = true;
      this._hdrIsFloat16 = true;
      this._bloomIsFloat16 = true;
    } catch {
      try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch {}
      this._destroyHdrBloomFbos(gl);
    }
  }

  resize() {
    if (this.disposed) return false;
    const canvas = this.webglCanvas || this.hudCanvas;
    if (!canvas) return false;

    let w = 0;
    let h = 0;
    if (typeof canvas.getBoundingClientRect === 'function') {
      const rect = canvas.getBoundingClientRect();
      w = Number(rect?.width) || 0;
      h = Number(rect?.height) || 0;
    }
    if (w <= 0 || h <= 0) {
      w = Number(canvas.clientWidth) || Number(canvas.width) || 0;
      h = Number(canvas.clientHeight) || Number(canvas.height) || 0;
    }
    if (w <= 0 || h <= 0) {
      return false;
    }

    const rawDpr = globalThis.window?.devicePixelRatio || 1;
    const dpr = clamp(Number(rawDpr) || 1, 1, 2);
    const hudPxW = Math.max(1, Math.round(w * dpr));
    const hudPxH = Math.max(1, Math.round(h * dpr));
    const glScale = clamp(this._renderScale || 1.0, 0.5, 1.0);
    const glPxW = (this._resolutionTarget && !this._volFogConfig.halfRes)
      ? this._resolutionTarget.width
      : Math.max(1, Math.round(hudPxW * glScale));
    const glPxH = (this._resolutionTarget && !this._volFogConfig.halfRes)
      ? this._resolutionTarget.height
      : Math.max(1, Math.round(hudPxH * glScale));

    if (
      w === this.cssWidth &&
      h === this.cssHeight &&
      dpr === this.dpr &&
      hudPxW === this.hudWidth &&
      hudPxH === this.hudHeight &&
      glPxW === this.glWidth &&
      glPxH === this.glHeight &&
      (!this.webglCanvas || (this.webglCanvas.width === glPxW && this.webglCanvas.height === glPxH)) &&
      (!this.hudCanvas || (this.hudCanvas.width === hudPxW && this.hudCanvas.height === hudPxH))
    ) {
      return true;
    }

    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = dpr;
    this.hudWidth = hudPxW;
    this.hudHeight = hudPxH;
    this.glWidth = glPxW;
    this.glHeight = glPxH;

    if (this.webglCanvas) {
      if (this.webglCanvas.width !== glPxW) this.webglCanvas.width = glPxW;
      if (this.webglCanvas.height !== glPxH) this.webglCanvas.height = glPxH;
    }
    if (this.hudCanvas) {
      if (this.hudCanvas.width !== hudPxW) this.hudCanvas.width = hudPxW;
      if (this.hudCanvas.height !== hudPxH) this.hudCanvas.height = hudPxH;
    }

    if (this.hudCtx && typeof this.hudCtx.setTransform === 'function') {
      this.hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (this.glAvailable && this.gl) {
      this.gl.viewport(0, 0, glPxW, glPxH);
      if (this._sceneFboWidth !== glPxW || this._sceneFboHeight !== glPxH) {
        this._initWaterFbos(this.gl, glPxW, glPxH);
      }
      if (this._hdrWidth !== glPxW || this._hdrHeight !== glPxH) {
        this._initHdrBloomFbos(this.gl, glPxW, glPxH);
      }
    }
    if (!this.glAvailable) {
      this._drawDiagnosticOverlay();
    }
    return true;
  }

  setRenderScale(scale) {
    const next = clamp(finiteOr(scale, 1.0), 0.5, 1.0);
    this._userRenderScale = next;
    const eff = this._volFogConfig.halfRes ? 0.5 : next;
    if (Math.abs(eff - this._renderScale) < 1e-4) return this._renderScale;
    this._renderScale = eff;
    this.resize();
    return this._renderScale;
  }

  getRenderScale() {
    return this._renderScale;
  }

  getPowerPreference() {
    return this._powerPreference;
  }

  setResolutionTarget(target) {
    if (target === null || target === undefined) {
      if (this._resolutionTarget !== null) {
        this._resolutionTarget = null;
        this.resize();
      }
      return null;
    }
    const rawW = Number(target?.width);
    const rawH = Number(target?.height);
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
      return this.getResolutionTarget();
    }
    const nextW = Math.round(clamp(rawW, 320, 4096));
    const nextH = Math.round(clamp(rawH, 180, 2560));
    if (!this._resolutionTarget || this._resolutionTarget.width !== nextW || this._resolutionTarget.height !== nextH) {
      this._resolutionTarget = { width: nextW, height: nextH };
      this.resize();
    }
    return this.getResolutionTarget();
  }

  getResolutionTarget() {
    return this._resolutionTarget ? { width: this._resolutionTarget.width, height: this._resolutionTarget.height } : null;
  }

  setVisualEnvironment(opts = {}) {
    if (!opts || typeof opts !== 'object') return this.getVisualEnvironment();
    if (typeof opts.weather === 'string' && Object.hasOwn(VISUAL_WEATHER_PRESETS, opts.weather)) {
      this._visualEnv.weather = opts.weather;
      if (opts.wetness === undefined) {
        this._visualEnv.wetness = VISUAL_WEATHER_PRESETS[opts.weather].wetness;
      }
    }
    if (opts.wetness !== undefined && Number.isFinite(Number(opts.wetness))) {
      this._visualEnv.wetness = clamp(Number(opts.wetness), 0, 1);
    }
    return this.getVisualEnvironment();
  }

  getVisualEnvironment() {
    return { ...this._visualEnv };
  }

  setDiagnosticMode(mode) {
    if (typeof mode === 'string' && Object.hasOwn(DIAGNOSTIC_MODES, mode)) {
      this._diagMode = mode;
      return true;
    }
    return false;
  }

  getDiagnosticMode() {
    return this._diagMode;
  }

  setReducedMotion(value) {
    this._reducedMotion = Boolean(value);
    if (this._reducedMotion) this._camState.initialized = false;
    return this._reducedMotion;
  }

  getReducedMotion() {
    return this._reducedMotion;
  }

  setTextureEnabled(enabled) {
    this._textureEnabled = Boolean(enabled);
    return this._textureEnabled;
  }

  getTextureEnabled() {
    return this._textureEnabled;
  }

  setShadowsEnabled(enabled) {
    const next = Boolean(enabled);
    if (next !== this._shadowsEnabled) {
      this._shadowsEnabled = next;
      this._csmDirtyAll = true;
    }
    return this._shadowsEnabled;
  }

  getShadowsEnabled() {
    return this._shadowsEnabled;
  }

  setPbrNormalEnabled(enabled) {
    this._pbrNormalEnabled = Boolean(enabled);
    return this._pbrNormalEnabled;
  }

  getPbrNormalEnabled() {
    return this._pbrNormalEnabled;
  }

  setSssEnabled(enabled) {
    this._sssEnabled = Boolean(enabled);
    return this._sssEnabled;
  }

  getSssEnabled() {
    return this._sssEnabled;
  }

  setSssConfig(cfg = {}) {
    if (!cfg || typeof cfg !== 'object') return this.getSssConfig();
    if (cfg.intensity !== undefined && Number.isFinite(Number(cfg.intensity))) {
      this._sssConfig.intensity = clamp(Number(cfg.intensity), 0.0, 2.5);
    }
    if (cfg.offsetM !== undefined && Number.isFinite(Number(cfg.offsetM))) {
      this._sssConfig.offsetM = clamp(Number(cfg.offsetM), 0.04, 0.25);
    }
    return this.getSssConfig();
  }

  getSssConfig() {
    return { ...this._sssConfig };
  }

  setPlanarReflectionEnabled(enabled) {
    this._planarReflectionEnabled = Boolean(enabled);
    return this._planarReflectionEnabled;
  }

  getPlanarReflectionEnabled() {
    return this._planarReflectionEnabled;
  }

  setPondEnabled(enabled) {
    this._pondEnabled = Boolean(enabled);
    return this._pondEnabled;
  }

  getPondEnabled() {
    return this._pondEnabled;
  }

  setPlanarReflectionConfig(cfg = {}) {
    if (!cfg || typeof cfg !== 'object') return this.getPlanarReflectionConfig();
    let needRebuild = false;
    if (cfg.resolutionScale !== undefined && Number.isFinite(Number(cfg.resolutionScale))) {
      const nextScale = clamp(Number(cfg.resolutionScale), 0.25, 1.0);
      if (Math.abs(nextScale - this._planarReflConfig.resolutionScale) > 1e-4) {
        this._planarReflConfig.resolutionScale = nextScale;
        needRebuild = true;
      }
    }
    if (cfg.waterHeight !== undefined && Number.isFinite(Number(cfg.waterHeight))) {
      this._planarReflConfig.waterHeight = clamp(Number(cfg.waterHeight), -10, 50);
    }
    if (needRebuild && this.glAvailable && this.gl && this.webglCanvas) {
      this._initWaterFbos(this.gl, this.webglCanvas.width, this.webglCanvas.height);
    }
    return this.getPlanarReflectionConfig();
  }

  getPlanarReflectionConfig() {
    return { ...this._planarReflConfig };
  }

  setCausticsEnabled(enabled) {
    this._causticsEnabled = Boolean(enabled);
    return this._causticsEnabled;
  }

  getCausticsEnabled() {
    return this._causticsEnabled;
  }

  setCausticsConfig(cfg = {}) {
    if (!cfg || typeof cfg !== 'object') return this.getCausticsConfig();
    if (cfg.intensity !== undefined && Number.isFinite(Number(cfg.intensity))) {
      this._causticsConfig.intensity = clamp(Number(cfg.intensity), 0.0, 4.0);
    }
    return this.getCausticsConfig();
  }

  getCausticsConfig() {
    return { ...this._causticsConfig };
  }

  _getVolFogUniformLocs(gl, prog) {
    return {
      enabled: gl.getUniformLocation(prog, 'uVolFogEnabled'),
      inline: gl.getUniformLocation(prog, 'uVolFogInline'),
      maxDist: gl.getUniformLocation(prog, 'uFogMaxDist'),
      steps: gl.getUniformLocation(prog, 'uVolFogSteps'),
      baseDensity: gl.getUniformLocation(prog, 'uFogBaseDensity'),
      baseY: gl.getUniformLocation(prog, 'uFogBaseY'),
      heightScale: gl.getUniformLocation(prog, 'uFogHeightScale'),
      zoneCenter: gl.getUniformLocation(prog, 'uFogZoneCenter'),
      zoneRadius: gl.getUniformLocation(prog, 'uFogZoneRadius'),
      outsideScale: gl.getUniformLocation(prog, 'uFogOutsideScale'),
      isReflection: gl.getUniformLocation(prog, 'uVolFogIsReflection'),
      waterHeight: gl.getUniformLocation(prog, 'uVolFogWaterHeight'),
      wakePts: gl.getUniformLocation(prog, 'uFogWakePts[0]') ?? gl.getUniformLocation(prog, 'uFogWakePts'),
      wakeCount: gl.getUniformLocation(prog, 'uFogWakeCount'),
      wakeRadius: gl.getUniformLocation(prog, 'uFogWakeRadius'),
      wakeStrength: gl.getUniformLocation(prog, 'uFogWakeStrength'),
    };
  }

  _uploadVolFogUniforms(gl, locs, opts) {
    if (!locs) return;
    const cfg = this._volFogConfig;
    const isRte = this.mapId === 'rte_kulliyesi';
    const mapKey = Object.hasOwn(VOLUMETRIC_FOG_MAP_ZONES, this.mapId) ? this.mapId : 'modern';
    const preset = VOLUMETRIC_FOG_MAP_ZONES[mapKey];
    const zc = Array.isArray(cfg.zoneCenter) && cfg.zoneCenter.length === 2 ? cfg.zoneCenter : preset.center;
    const zr = Array.isArray(cfg.zoneRadius) && cfg.zoneRadius.length === 2 ? cfg.zoneRadius : preset.radius;
    const effMaxDist = isRte ? RTE_SCALE_PROFILE.fogMaxDist : cfg.maxDist;
    const effBaseDensity = isRte ? RTE_SCALE_PROFILE.fogBaseDensity : cfg.baseDensity;
    const effBaseY = isRte ? (Number.isFinite(this._rteMeta?.minRelYM) ? this._rteMeta.minRelYM : RTE_SCALE_PROFILE.fogBaseYFallback) : cfg.baseY;
    const effHeightScale = isRte ? RTE_SCALE_PROFILE.fogHeightScale : cfg.heightScale;
    const effOutsideScale = isRte ? RTE_SCALE_PROFILE.fogOutsideScale : cfg.outsideScale;
    if (locs.enabled !== null && locs.enabled !== undefined) gl.uniform1f(locs.enabled, opts.effVolFogEnabled);
    if (locs.inline !== null && locs.inline !== undefined) gl.uniform1f(locs.inline, opts.volFogInline !== undefined ? opts.volFogInline : opts.effVolFogEnabled);
    if (locs.maxDist !== null && locs.maxDist !== undefined) gl.uniform1f(locs.maxDist, effMaxDist);
    if (locs.steps !== null && locs.steps !== undefined) gl.uniform1i?.(locs.steps, cfg.steps);
    if (locs.baseDensity !== null && locs.baseDensity !== undefined) gl.uniform1f(locs.baseDensity, effBaseDensity);
    if (locs.baseY !== null && locs.baseY !== undefined) gl.uniform1f(locs.baseY, effBaseY);
    if (locs.heightScale !== null && locs.heightScale !== undefined) gl.uniform1f(locs.heightScale, effHeightScale);
    if (locs.zoneCenter !== null && locs.zoneCenter !== undefined) gl.uniform2f?.(locs.zoneCenter, zc[0], zc[1]);
    if (locs.zoneRadius !== null && locs.zoneRadius !== undefined) gl.uniform2f?.(locs.zoneRadius, zr[0], zr[1]);
    if (locs.outsideScale !== null && locs.outsideScale !== undefined) gl.uniform1f(locs.outsideScale, effOutsideScale);
    if (locs.isReflection !== null && locs.isReflection !== undefined) gl.uniform1f(locs.isReflection, opts.isReflectionPass ? 1.0 : 0.0);
    if (locs.waterHeight !== null && locs.waterHeight !== undefined) gl.uniform1f(locs.waterHeight, opts.waterHeight);
    if (locs.wakePts !== null && locs.wakePts !== undefined) gl.uniform3fv(locs.wakePts, this._wakePtsFlat);
    if (locs.wakeCount !== null && locs.wakeCount !== undefined) gl.uniform1f(locs.wakeCount, this._wakeCount);
    if (locs.wakeRadius !== null && locs.wakeRadius !== undefined) gl.uniform1f(locs.wakeRadius, cfg.wakeRadius);
    if (locs.wakeStrength !== null && locs.wakeStrength !== undefined) gl.uniform1f(locs.wakeStrength, cfg.wakeStrength);
  }

  _updateWakeTrail(simState, resetTemporal) {
    if (!simState?.pose) {
      this._wakeCount = 0;
      this._wakeLastPos[0] = NaN;
      return;
    }
    buildAircraftBasisMatrix(simState.pose, this._mTmpA);
    const px = this._mTmpA[12], py = this._mTmpA[13], pz = this._mTmpA[14];
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return;
    const fx = -this._mTmpA[8], fy = -this._mTmpA[9], fz = -this._mTmpA[10];
    const fl = Math.hypot(fx, fy, fz) || 1.0;
    const fnx = fx / fl, fny = fy / fl, fnz = fz / fl;
    const lx = this._wakeLastPos[0], ly = this._wakeLastPos[1], lz = this._wakeLastPos[2];
    const jumped = !Number.isFinite(lx) || Math.hypot(px - lx, py - ly, pz - lz) > 15.0;
    if (resetTemporal || jumped || this._wakeCount < 2) {
      for (let i = 0; i < 6; i++) {
        const back = i * 1.35;
        this._wakePtsFlat[i * 3] = px - fnx * back;
        this._wakePtsFlat[i * 3 + 1] = py - fny * back;
        this._wakePtsFlat[i * 3 + 2] = pz - fnz * back;
      }
      this._wakeCount = 6;
      this._wakeLastPos[0] = px; this._wakeLastPos[1] = py; this._wakeLastPos[2] = pz;
    } else if (Math.hypot(px - lx, py - ly, pz - lz) >= 1.2) {
      for (let i = 5; i >= 1; i--) {
        this._wakePtsFlat[i * 3] = this._wakePtsFlat[(i - 1) * 3];
        this._wakePtsFlat[i * 3 + 1] = this._wakePtsFlat[(i - 1) * 3 + 1];
        this._wakePtsFlat[i * 3 + 2] = this._wakePtsFlat[(i - 1) * 3 + 2];
      }
      this._wakePtsFlat[0] = px; this._wakePtsFlat[1] = py; this._wakePtsFlat[2] = pz;
      this._wakeLastPos[0] = px; this._wakeLastPos[1] = py; this._wakeLastPos[2] = pz;
      this._wakeCount = Math.min(6, this._wakeCount + 1);
    } else {
      this._wakePtsFlat[0] = px; this._wakePtsFlat[1] = py; this._wakePtsFlat[2] = pz;
    }
  }

  setVolumetricFogEnabled(enabled) {
    this._volFogEnabled = Boolean(enabled);
    return this._volFogEnabled;
  }

  getVolumetricFogEnabled() {
    return this._volFogEnabled;
  }

  setVolumetricFogConfig(cfg = {}) {
    if (!cfg || typeof cfg !== 'object') return this.getVolumetricFogConfig();
    if (cfg.maxDist !== undefined && Number.isFinite(Number(cfg.maxDist))) {
      this._volFogConfig.maxDist = clamp(Number(cfg.maxDist), 30.0, 500.0);
    }
    if (cfg.steps !== undefined && Number.isFinite(Number(cfg.steps))) {
      this._volFogConfig.steps = snapVolumetricFogSteps(cfg.steps);
    }
    if (cfg.baseDensity !== undefined && Number.isFinite(Number(cfg.baseDensity))) {
      this._volFogConfig.baseDensity = clamp(Number(cfg.baseDensity), 0.0, 0.25);
    }
    if (cfg.baseY !== undefined && Number.isFinite(Number(cfg.baseY))) {
      this._volFogConfig.baseY = clamp(Number(cfg.baseY), -20.0, 200.0);
    }
    if (cfg.heightScale !== undefined && Number.isFinite(Number(cfg.heightScale))) {
      this._volFogConfig.heightScale = clamp(Number(cfg.heightScale), 1.0, 50.0);
    }
    if (cfg.outsideScale !== undefined && Number.isFinite(Number(cfg.outsideScale))) {
      this._volFogConfig.outsideScale = clamp(Number(cfg.outsideScale), 0.0, 1.0);
    }
    if (cfg.wakeRadius !== undefined && Number.isFinite(Number(cfg.wakeRadius))) {
      this._volFogConfig.wakeRadius = clamp(Number(cfg.wakeRadius), 0.5, 10.0);
    }
    if (cfg.wakeStrength !== undefined && Number.isFinite(Number(cfg.wakeStrength))) {
      this._volFogConfig.wakeStrength = clamp(Number(cfg.wakeStrength), 0.0, 1.0);
    }
    if (cfg.zoneCenter === null) {
      this._volFogConfig.zoneCenter = null;
    } else if (Array.isArray(cfg.zoneCenter) && cfg.zoneCenter.length === 2 && Number.isFinite(Number(cfg.zoneCenter[0])) && Number.isFinite(Number(cfg.zoneCenter[1]))) {
      this._volFogConfig.zoneCenter = [Number(cfg.zoneCenter[0]), Number(cfg.zoneCenter[1])];
    }
    if (cfg.zoneRadius === null) {
      this._volFogConfig.zoneRadius = null;
    } else if (Array.isArray(cfg.zoneRadius) && cfg.zoneRadius.length === 2 && Number.isFinite(Number(cfg.zoneRadius[0])) && Number.isFinite(Number(cfg.zoneRadius[1]))) {
      this._volFogConfig.zoneRadius = [Math.max(1.0, Number(cfg.zoneRadius[0])), Math.max(1.0, Number(cfg.zoneRadius[1]))];
    }
    if (cfg.halfRes !== undefined) {
      const nextHalf = Boolean(cfg.halfRes);
      if (nextHalf !== this._volFogConfig.halfRes) {
        this._volFogConfig.halfRes = nextHalf;
        const targetScale = nextHalf ? 0.5 : this._userRenderScale;
        if (Math.abs(targetScale - this._renderScale) > 1e-4) {
          this._renderScale = targetScale;
          if (this.cssWidth > 0 && this.cssHeight > 0) this.resize();
        }
      }
    }
    return this.getVolumetricFogConfig();
  }

  getVolumetricFogConfig() {
    return {
      ...this._volFogConfig,
      zoneCenter: this._volFogConfig.zoneCenter ? [...this._volFogConfig.zoneCenter] : null,
      zoneRadius: this._volFogConfig.zoneRadius ? [...this._volFogConfig.zoneRadius] : null,
    };
  }

  setBloomEnabled(enabled) {
    this._bloomEnabled = Boolean(enabled);
    return this._bloomEnabled;
  }

  getBloomEnabled() {
    return this._bloomEnabled;
  }

  setFxaaEnabled(enabled) {
    this._fxaaEnabled = Boolean(enabled);
    return this._fxaaEnabled;
  }

  getFxaaEnabled() {
    return this._fxaaEnabled;
  }

  setOnRteDataReady(cb) {
    this._onRteDataReady = typeof cb === 'function' ? cb : null;
  }

  setOnRteDataError(cb) {
    this._onRteDataError = typeof cb === 'function' ? cb : null;
  }

  _notifyRteMissingData(detail = '') {
    const cmd = 'python scripts/fetch_rte_kulliyesi.py && python scripts/build_rte_campus.py && python scripts/build_rte_details.py';
    const msg = `RTE_KULLIYESI verileri bulunamadı${detail ? ` (${detail})` : ''}. Önce çalıştırın: ${cmd}`;
    this._rteWarningMsg = msg;
    const wasOnRte = this.mapId === 'rte_kulliyesi';
    if (wasOnRte) this.mapId = 'modern';
    try { console.warn(`[SuperNova] ${msg} — DEFAULT haritada kalınıyor.`); } catch {}
    if (wasOnRte && this._onRteDataError) {
      try { this._onRteDataError(msg); } catch {}
    }
    return msg;
  }

  setBloomConfig(cfg = {}) {
    if (!cfg || typeof cfg !== 'object') return this.getBloomConfig();
    if (cfg.threshold !== undefined && Number.isFinite(Number(cfg.threshold))) {
      this._bloomConfig.threshold = clamp(Number(cfg.threshold), 0.5, 4.0);
    }
    if (cfg.softKnee !== undefined && Number.isFinite(Number(cfg.softKnee))) {
      this._bloomConfig.softKnee = clamp(Number(cfg.softKnee), 0.01, 1.0);
    }
    if (cfg.intensity !== undefined && Number.isFinite(Number(cfg.intensity))) {
      this._bloomConfig.intensity = clamp(Number(cfg.intensity), 0.0, 4.0);
    }
    if (cfg.spread !== undefined && Number.isFinite(Number(cfg.spread))) {
      this._bloomConfig.spread = clamp(Number(cfg.spread), 0.1, 1.0);
    }
    return this.getBloomConfig();
  }

  getBloomConfig() {
    return { ...this._bloomConfig };
  }

  setFlareTestEnabled(enabled) {
    this._flareTestEnabled = Boolean(enabled);
    return this._flareTestEnabled;
  }

  getFlareTestEnabled() {
    return this._flareTestEnabled;
  }

  setLandingLightEnabled(enabled) {
    this._landingLightEnabled = Boolean(enabled);
    return this._landingLightEnabled;
  }

  getLandingLightEnabled() {
    return this._landingLightEnabled;
  }

  setShadowConfig(cfg = {}) {
    if (!cfg || typeof cfg !== 'object') return this.getShadowConfig();
    let needRebuild = false;
    if (cfg.resolution !== undefined && Number.isFinite(Number(cfg.resolution))) {
      const nextRes = clamp(Math.round(Number(cfg.resolution)), 512, 4096);
      if (nextRes !== this._shadowConfig.resolution) {
        this._shadowConfig.resolution = nextRes;
        needRebuild = true;
      }
    }
    if (cfg.maxDistance !== undefined && Number.isFinite(Number(cfg.maxDistance))) {
      this._shadowConfig.maxDistance = clamp(Number(cfg.maxDistance), 60, 400);
    }
    if (cfg.splitLambda !== undefined && Number.isFinite(Number(cfg.splitLambda))) {
      this._shadowConfig.splitLambda = clamp(Number(cfg.splitLambda), 0.1, 0.98);
    }
    if (cfg.pcfRadius !== undefined && Number.isFinite(Number(cfg.pcfRadius))) {
      this._shadowConfig.pcfRadius = clamp(Number(cfg.pcfRadius), 0.5, 3.0);
    }
    if (needRebuild && this.glAvailable && this.gl) {
      const gl = this.gl;
      if (this._shadowDepthTex) {
        try { gl.deleteTexture(this._shadowDepthTex); } catch {}
        this._textures = this._textures.filter(t => t !== this._shadowDepthTex);
        this._shadowDepthTex = null;
      }
      if (this._shadowFbo) {
        try { gl.deleteFramebuffer(this._shadowFbo); } catch {}
        this._framebuffers = this._framebuffers.filter(f => f !== this._shadowFbo);
        this._shadowFbo = null;
      }
      this._initShadowFbo(gl);
    }
    this._csmDirtyAll = true;
    return this.getShadowConfig();
  }

  getShadowConfig() {
    return { ...this._shadowConfig };
  }

  setDebugCamera(cfg) {
    if (!cfg || typeof cfg !== 'object') {
      this._debugCamera = null;
      this._csmDirtyAll = true;
      return null;
    }
    if (!isFiniteVec3(cfg.eye) || !isFiniteVec3(cfg.target)) return this._debugCamera;
    this._debugCamera = {
      eye: [Number(cfg.eye[0]), Number(cfg.eye[1]), Number(cfg.eye[2])],
      target: [Number(cfg.target[0]), Number(cfg.target[1]), Number(cfg.target[2])],
      fovDeg: clamp(Number(cfg.fovDeg) || 50, 15, 95),
    };
    this._csmDirtyAll = true;
    return { ...this._debugCamera };
  }

  captureDebugPng() {
    if (!this.glAvailable || !this.gl || !this.webglCanvas) return null;
    const gl = this.gl;
    const w = this.webglCanvas.width;
    const h = this.webglCanvas.height;
    if (w <= 0 || h <= 0) return null;
    try {
      const buf = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      const doc = globalThis.document;
      if (doc && typeof doc.createElement === 'function') {
        const c = doc.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext?.('2d');
        if (ctx) {
          const img = ctx.createImageData(w, h);
          for (let y = 0; y < h; y++) {
            const srcRow = (h - 1 - y) * w * 4;
            const dstRow = y * w * 4;
            img.data.set(buf.subarray(srcRow, srcRow + w * 4), dstRow);
          }
          ctx.putImageData(img, 0, 0);
          return c.toDataURL('image/png');
        }
      }
      return this.webglCanvas.toDataURL?.('image/png') || null;
    } catch {
      return null;
    }
  }

  setReviewCamera(opts = {}) {
    if (!opts || typeof opts !== 'object') return { ...this._reviewCam };
    for (const k of ['yawDeg', 'pitchDeg', 'distanceM', 'offsetEast', 'offsetUp', 'offsetNorth', 'fovDeg']) {
      if (opts[k] !== undefined && Number.isFinite(Number(opts[k]))) {
        this._reviewCam[k] = Number(opts[k]);
      }
    }
    this._csmDirtyAll = true;
    return { ...this._reviewCam };
  }

  resetTemporalState() {
    this._camState.initialized = false;
    this._csmDirtyAll = true;
    this._csmPrevFovRad = NaN;
    this._csmPrevAspect = NaN;
    this._csmPrevAcPos[0] = NaN; this._csmPrevAcPos[1] = NaN; this._csmPrevAcPos[2] = NaN;
    this._csmPrevPropAngle = NaN;
    this._csmLastFarMs = -Infinity;
    for (let i = 0; i < CSM_CASCADE_COUNT; i++) {
      this._csmCascEye[i][0] = NaN; this._csmCascEye[i][1] = NaN; this._csmCascEye[i][2] = NaN;
      this._csmCascFwd[i][0] = NaN; this._csmCascFwd[i][1] = NaN; this._csmCascFwd[i][2] = NaN;
    }
    this._impactStart = null;
    this._fxTrailTimer = 0;
    this._wasOnGroundFx = true;
    this._lastSceneTimeS = null;
    this._wakeCount = 0;
    this._wakeLastPos[0] = NaN;
    for (let i = 0; i < this._fxSlots.length; i++) {
      this._fxSlots[i].active = false;
    }
  }

  getMetrics() {
    return {
      cssWidth: this.cssWidth,
      cssHeight: this.cssHeight,
      dpr: this.dpr,
      glWidth: this.glWidth || this.webglCanvas?.width || 0,
      glHeight: this.glHeight || this.webglCanvas?.height || 0,
      hudWidth: this.hudWidth || this.hudCanvas?.width || 0,
      hudHeight: this.hudHeight || this.hudCanvas?.height || 0,
      renderScale: this._renderScale,
      powerPreference: this._powerPreference,
      resolutionTarget: this._resolutionTarget ? { width: this._resolutionTarget.width, height: this._resolutionTarget.height } : null,
      mapId: this.mapId,
      graphicsQuality: this.graphicsQuality,
      cameraMode: this.cameraMode,
      diagMode: this._diagMode,
      textureEnabled: this._textureEnabled,
      shadowsEnabled: this._shadowsEnabled,
      pbrNormalEnabled: this._pbrNormalEnabled,
      sssEnabled: this._sssEnabled,
      sssIntensity: this._sssConfig.intensity,
      sssOffsetM: this._sssConfig.offsetM,
      planarReflectionEnabled: this._planarReflectionEnabled,
      pondEnabled: this._pondEnabled,
      causticsEnabled: this._causticsEnabled,
      causticsIntensity: this._causticsConfig.intensity,
      causticsActive: Boolean(
        this.graphicsQuality === 'advanced' &&
        this._causticsEnabled &&
        ((this.mapId === 'modern' || this.mapId === 'valley') ? this._pondEnabled : this.mapId === 'marmara_kulliye')
      ),
      volumetricFogEnabled: this._volFogEnabled,
      volumetricFogActive: Boolean(this.graphicsQuality === 'advanced' && this.mapId !== 'classic' && this._volFogEnabled),
      volumetricFogSteps: this._volFogConfig.steps,
      volumetricFogMaxDist: this._volFogConfig.maxDist,
      volumetricFogHalfRes: this._volFogConfig.halfRes,
      volFogResolution: [this._volFogWidth, this._volFogHeight],
      volumetricFogWakeCount: this._wakeCount,
      bloomEnabled: this._bloomEnabled,
      bloomActive: Boolean(this.graphicsQuality === 'advanced' && this.mapId !== 'classic' && this._hasHdrFbos && this._bloomEnabled),
      fxaaEnabled: this._fxaaEnabled,
      fxaaActive: Boolean(this.graphicsQuality === 'advanced' && this.mapId !== 'classic' && this._hasHdrFbos && this._fxaaEnabled && this._tonemappedFbo && this._progFxaa),
      bloomThreshold: this._bloomConfig.threshold,
      bloomIntensity: this._bloomConfig.intensity,
      bloomSpread: this._bloomConfig.spread,
      flareTestEnabled: this._flareTestEnabled,
      landingLightEnabled: this._landingLightEnabled,
      hasHdrFbos: this._hasHdrFbos,
      hdrFormat: this._hasHdrFbos ? (this._hdrIsFloat16 ? 'RGBA16F' : 'RGBA8') : 'none',
      bloomMipFormat: this._hasHdrFbos ? (this._bloomIsFloat16 ? 'RGBA16F' : 'RGBA8') : 'none',
      bloomMipCount: this._bloomDownTex.length,
      hasWaterFbos: this._hasWaterFbos,
      reflectionFormat: this._hasWaterFbos ? (this._reflIsFloat16 ? 'RGBA16F' : 'RGBA8') : 'none',
      reflectionResolution: [this._reflWidth, this._reflHeight],
      shadowResolution: this._shadowSize,
      shadowMaxDistance: this._shadowConfig.maxDistance,
      hasCsm: this._hasShadowFbo,
      visualEnv: { ...this._visualEnv },
      contextLost: this._contextLost,
      glAvailable: this.glAvailable,
      rteLoaded: this._rteLoadedGl,
      rteLoadState: this._rteLoadState,
      rteTerrainChunks: this._rteTerrainChunks.length,
      rteDrawCalls: this._rteBatches.length + (this._rteMosqueBatch ? 1 : 0) + (this._rteMtaSignMesh ? 1 : 0) + (this._rteCodeSignMesh ? 1 : 0) + (this._rteMtaFriendsMesh && this._rteMtaFriendsTex ? 1 : 0) + (this._rteM5LogoMesh && this._rteM5LogoTex ? 1 : 0) + (this._rteM5MeetingData && this._rteM5MeetingTex ? this._rteM5MeetingData.length : 0),
      rteBuildingCount: this._rteGeomManifest?.buildingCount || 0,
      rteTriCount: (this._rteGeomManifest?.totalTriCount || 0),
      campusPropsEnabled: this._campusPropsEnabled,
      campusLabelsEnabled: this._campusLabelsEnabled,
      perfOverlayEnabled: this._perfOverlayEnabled,
      rteTimeOfDay: this._rteTimeOfDay,
      nearPlane: this.mapId === 'rte_kulliyesi' ? RTE_SCALE_PROFILE.near : this._camState.near,
      farPlane: this.mapId === 'rte_kulliyesi' ? RTE_SCALE_PROFILE.far : this._camState.far,
      activeShadowMaxDistance: this.mapId === 'rte_kulliyesi' ? RTE_SCALE_PROFILE.shadowMaxDistance : this._shadowConfig.maxDistance,
      activeShadowSplitLambda: this.mapId === 'rte_kulliyesi' ? RTE_SCALE_PROFILE.shadowSplitLambda : this._shadowConfig.splitLambda,
      activeFogMaxDist: this.mapId === 'rte_kulliyesi' ? RTE_SCALE_PROFILE.fogMaxDist : this._volFogConfig.maxDist,
      activeFogBaseDensity: this.mapId === 'rte_kulliyesi' ? RTE_SCALE_PROFILE.fogBaseDensity : this._volFogConfig.baseDensity,
      planarReflectionActive: this.mapId === 'rte_kulliyesi' ? false : Boolean(this._planarReflectionEnabled && this._hasWaterFbos && (this.mapId === 'modern' || this.mapId === 'valley' || this.mapId === 'marmara_kulliye')),
      perfStats: { ...this._perfStats },
      programs: this._programs.length,
      vaos: this._vaos.length,
      buffers: this._buffers.length,
      textures: this._textures.length,
      framebuffers: this._framebuffers.length,
      sceneTimeS: this._timeS,
    };
  }

  setMap(mapId) {
    const resolved = resolveMapId(mapId);
    if (!resolved) return false;
    if (resolved === 'rte_kulliyesi' && this._rteLoadState === 'error') {
      this._rteLoadState = 'idle';
    }
    if (resolved !== this.mapId) {
      this.mapId = resolved;
      this._csmDirtyAll = true;
    } else {
      this.mapId = resolved;
    }
    if (resolved === 'rte_kulliyesi' && this._rteLoadState === 'idle' && typeof globalThis.fetch === 'function') {
      this.loadRteCampusData(this._rteBaseUrl || '/maps/rte_kulliyesi').catch(() => {});
    }
    return true;
  }

  getMap() {
    return this.mapId;
  }

  setCampusPropsEnabled(enabled) {
    this._campusPropsEnabled = Boolean(enabled);
    return this._campusPropsEnabled;
  }

  getCampusPropsEnabled() {
    return this._campusPropsEnabled;
  }

  setCampusLabelsEnabled(enabled) {
    this._campusLabelsEnabled = Boolean(enabled);
    return this._campusLabelsEnabled;
  }

  getCampusLabelsEnabled() {
    return this._campusLabelsEnabled;
  }

  setPerfOverlayEnabled(enabled) {
    this._perfOverlayEnabled = Boolean(enabled);
    return this._perfOverlayEnabled;
  }

  getPerfOverlayEnabled() {
    return this._perfOverlayEnabled;
  }

  setRteTimeOfDay(preset) {
    if (typeof preset !== 'string' || !Object.hasOwn(RTE_TIME_OF_DAY_PRESETS, preset)) return false;
    if (this._rteTimeOfDay !== preset) {
      this._rteTimeOfDay = preset;
      this._csmDirtyAll = true;
    }
    return true;
  }

  getRteTimeOfDay() {
    return this._rteTimeOfDay;
  }

  getTerrainHeight(x, z) {
    if (this.mapId !== 'rte_kulliyesi' || !this._rteMeta || !this._rteHeights) return 0.0;
    return sampleRteTerrainHeight(this._rteMeta, this._rteHeights, x, z);
  }

  getRteMeta() { return this._rteMeta; }
  getRteTakeoffPad() { return this._rteTakeoffPad; }
  getRteDataManifest() { return this._rteDataManifest; }
  getRteMapDataDescriptor() {
    const m = this._rteDataManifest;
    if (!m || typeof m.dataVersion !== 'string' || !m.dataVersion.trim() ||
        typeof m.physicsDataSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(m.physicsDataSha256)) {
      return null;
    }
    return {
      dataVersion: m.dataVersion,
      physicsDataSha256: m.physicsDataSha256.toLowerCase(),
      buildingCount: Number.isFinite(Number(m.buildingCount)) ? Number(m.buildingCount) : null,
      obstacleCount: Number.isFinite(Number(m.obstacleCount)) ? Number(m.obstacleCount) : null,
    };
  }
  getRtePhysicsDataBundle() {
    if (!this._rteMeta || !this._rteHeights || !this._rteColliders) return null;
    return {
      dataVersion: this._rteDataManifest?.dataVersion || 'rte-data-1',
      meta: this._rteMeta,
      heights: this._rteHeights,
      colliders: this._rteColliders,
      takeoffPad: this._rteTakeoffPad,
    };
  }
  getRteLandmarks() { return this._rteLandmarks; }

  checkRteBuildingCollision(x, y, z, padM = 0) {
    if (this.mapId !== 'rte_kulliyesi' || !this._rteColliders) return null;
    return checkRtePointCollision(this._rteColliders, x, y, z, padM);
  }

  setRteCameraPreset(preset, { frameCampus = false } = {}) {
    if (!preset || preset === 'clear') {
      this._debugCamera = null;
      this._csmDirtyAll = true;
      return true;
    }
    const pad = this._rteTakeoffPad || { x: 0, y: 0, z: 0, headingDeg: 0 };
    const gy = (x, z) => this.getTerrainHeight(x, z);
    const lms = this._rteLandmarks || [];
    const findLm = pred => lms.find(pred) || null;
    const acadAnchor = findLm(l => {
      const n = (l.name || '').toLowerCase();
      return n === 'm1' || n === 'm2' || n.includes('aef') || n.includes('iktisat') || n.includes('işletme') || n.includes('isletme') || n.includes('yemekhane');
    });
    const mBlock = findLm(l => {
      const n = (l.name || '').toLowerCase().trim();
      return n === 'm1' || n === 'm2' || n === 'm3' || n.includes('aef (a1)') || n.includes('teknoloji');
    }) || findLm(l => l.preset === 'FACULTY_MODERN') || { x: pad.x, z: pad.z - 80, heightM: 14 };
    const aefBlock = findLm(l => (l.name || '').toLowerCase().includes('aef'))
      || findLm(l => { const n = (l.name || '').toLowerCase().trim(); return n === 'm1' || n === 'm2'; })
      || mBlock;
    const spineX = acadAnchor ? acadAnchor.x : 0;
    const spineZ = acadAnchor ? acadAnchor.z : 0;
    if (preset === 'A' || preset === 'overview350') {
      const sy = gy(spineX, spineZ);
      this._debugCamera = { eye: [spineX + 360, sy + 320, spineZ + 520], target: [spineX - 20, sy + 16, spineZ - 40], fovDeg: frameCampus ? 39 : 54 };
      this._csmDirtyAll = true;
      return true;
    }
    if (preset === 'B' || preset === 'faculty' || preset === 'low_flyover') {
      const fy = gy(mBlock.x, mBlock.z);
      this._debugCamera = {
        eye: [mBlock.x + 125, fy + 52, mBlock.z + 105],
        target: [mBlock.x - 12, fy + 10, mBlock.z - 25],
        fovDeg: 50,
      };
      this._csmDirtyAll = true;
      return true;
    }
    if (preset === 'C' || preset === 'takeoff') {
      const hr = (pad.headingDeg || 0) * DEG2RAD;
      const fx = Math.sin(hr), fz = -Math.cos(hr);
      const py = gy(pad.x, pad.z);
      this._debugCamera = {
        eye: [pad.x - fx * 9.5, py + 2.6, pad.z - fz * 9.5],
        target: [pad.x + fx * 18.0, py + 1.2, pad.z + fz * 18.0],
        fovDeg: 52,
      };
      this._csmDirtyAll = true;
      return true;
    }
    if (preset === 'D' || preset === 'dusk_overview') {
      this.setRteTimeOfDay('dusk');
      const dy = gy(spineX, spineZ);
      this._debugCamera = { eye: [spineX - 290, dy + 150, spineZ + 380], target: [spineX + 30, dy + 18, spineZ - 70], fovDeg: 52 };
      this._csmDirtyAll = true;
      return true;
    }
    if (preset === 'E' || preset === 'mosque') {
      // Campus-promenade low drone view showing cantilevered silver-grey eaves, stepped-pyramid screen, crimson plum trees, saucer lamps & granite pavers (vali_2.jpg)
      const ay = gy(mBlock.x, mBlock.z);
      this._debugCamera = {
        eye: [mBlock.x + 58, ay + 16, mBlock.z + 52],
        target: [mBlock.x, ay + 7.5, mBlock.z],
        fovDeg: 52,
      };
      this._csmDirtyAll = true;
      return true;
    }
    return false;
  }

  _uploadRtePackedBatch(gl, binBuf, desc) {
    const vao = gl.createVertexArray();
    this._vaos.push(vao);
    gl.bindVertexArray(vao);
    const vData = new Float32Array(binBuf, desc.vertexOffsetBytes, desc.vertexCount * 11);
    const vbo = gl.createBuffer();
    this._buffers.push(vbo);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vData, gl.STATIC_DRAW);
    const stride = 11 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 32);
    const iData = new Uint32Array(binBuf, desc.indexOffsetBytes, desc.indexCount);
    const ebo = gl.createBuffer();
    this._buffers.push(ebo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, iData, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    let bMin = desc.boundsMin, bMax = desc.boundsMax;
    if (!bMin || !bMax) {
      bMin = [Infinity, Infinity, Infinity];
      bMax = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < desc.vertexCount; i++) {
        const vx = vData[i * 11], vy = vData[i * 11 + 1], vz = vData[i * 11 + 2];
        if (vx < bMin[0]) bMin[0] = vx; if (vy < bMin[1]) bMin[1] = vy; if (vz < bMin[2]) bMin[2] = vz;
        if (vx > bMax[0]) bMax[0] = vx; if (vy > bMax[1]) bMax[1] = vy; if (vz > bMax[2]) bMax[2] = vz;
      }
    }
    return {
      vao,
      count: desc.indexCount,
      triCount: Math.floor(desc.indexCount / 3),
      indexType: gl.UNSIGNED_INT,
      material: desc.material || 'MOSQUE_DETAILS',
      preset: RTE_PRESET_INDEX[desc.material] ?? 2,
      boundsMin: bMin,
      boundsMax: bMax,
    };
  }

  _createMtaSignTexture(gl) {
    if (typeof document === 'undefined' || !document.createElement) return null;
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 1024;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const drawTubitakLogo = (cx, cy, scale, fgColor, accentRed) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(scale, scale);
      // Inverted triangle
      ctx.fillStyle = fgColor;
      ctx.beginPath();
      ctx.moveTo(-64, -36);
      ctx.lineTo(64, -36);
      ctx.lineTo(0, 56);
      ctx.closePath();
      ctx.fill();
      // Concentric stylized wave circles inside & above triangle
      ctx.strokeStyle = accentRed;
      ctx.lineWidth = 7.5;
      ctx.beginPath();
      ctx.arc(0, -40, 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = accentRed;
      ctx.beginPath();
      ctx.arc(0, -40, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = accentRed;
      ctx.lineWidth = 5.5;
      ctx.beginPath();
      ctx.arc(0, -14, 18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = fgColor;
      ctx.beginPath();
      ctx.arc(0, -18, 7, 0, Math.PI * 2);
      ctx.fill();
      // Wordmark
      ctx.fillStyle = fgColor;
      ctx.font = '900 32px "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('TÜBİTAK', 0, 68);
      ctx.restore();
    };

    const drawMarmaraSeal = (cx, cy, radius) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.fillStyle = '#184B9B';
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = radius * 0.06;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.89, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.62, 0, Math.PI * 2);
      ctx.fill();
      // Inner blue ring + geometric "M" crest
      ctx.fillStyle = '#184B9B';
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.50, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(-radius * 0.34, radius * 0.24);
      ctx.lineTo(-radius * 0.24, -radius * 0.22);
      ctx.lineTo(0, radius * 0.05);
      ctx.lineTo(radius * 0.24, -radius * 0.22);
      ctx.lineTo(radius * 0.34, radius * 0.24);
      ctx.lineTo(radius * 0.20, radius * 0.24);
      ctx.lineTo(radius * 0.14, -radius * 0.01);
      ctx.lineTo(0, radius * 0.18);
      ctx.lineTo(-radius * 0.14, -radius * 0.01);
      ctx.lineTo(-radius * 0.20, radius * 0.24);
      ctx.closePath();
      ctx.fill();
      // Outer dot cadence (stylized "MARMARA ÜNİVERSİTESİ 1883")
      ctx.fillStyle = '#E8EEF8';
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2 - Math.PI / 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * radius * 0.75, Math.sin(a) * radius * 0.75, radius * 0.035, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawMtaRedStar = (x, y, size) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = '#E30613';
      // Iconic asymmetric dynamic rising star motif matching official MTA SVG
      ctx.beginPath();
      ctx.moveTo(-size * 0.85, -size * 0.38);
      ctx.lineTo(-size * 0.14, -size * 0.26);
      ctx.lineTo(size * 0.48, -size * 0.92);
      ctx.lineTo(size * 0.46, -size * 0.10);
      ctx.lineTo(size * 1.12, size * 0.14);
      ctx.lineTo(size * 0.22, size * 0.42);
      ctx.lineTo(-size * 0.48, size * 0.42);
      ctx.lineTo(-size * 0.34, -size * 0.02);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    const drawMinistrySeal = (cx, cy, radius) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.strokeStyle = '#E30613';
      ctx.lineWidth = radius * 0.09;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.92, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#E30613';
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * radius * 0.73, Math.sin(a) * radius * 0.73, radius * 0.075, 0, Math.PI * 2);
        ctx.fill();
      }
      // Crescent + star inside
      ctx.beginPath();
      ctx.arc(-radius * 0.08, 0, radius * 0.42, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(radius * 0.02, 0, radius * 0.33, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#E30613';
      ctx.beginPath();
      ctx.arc(radius * 0.18, 0, radius * 0.11, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    // ------------------------------------------------------------------
    // TOP HALF (y = 0..512, 4:1 ratio): Rooftop / Crest / Gable Banner
    // ------------------------------------------------------------------
    ctx.clearRect(0, 0, 2048, 1024);
    ctx.fillStyle = '#181D24';
    ctx.fillRect(0, 0, 2048, 512);
    // Subtle dark-slate inner sheen
    const grad = ctx.createLinearGradient(0, 0, 2048, 512);
    grad.addColorStop(0, 'rgba(34, 42, 54, 0.55)');
    grad.addColorStop(0.5, 'rgba(20, 25, 32, 0.0)');
    grad.addColorStop(1, 'rgba(34, 42, 54, 0.45)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 2048, 512);
    // Corporate flag-red #E30613 top & bottom accent bands
    ctx.fillStyle = '#E30613';
    ctx.fillRect(0, 0, 2048, 22);
    ctx.fillRect(0, 490, 2048, 22);
    // Crisp white inner hairline border
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 4;
    ctx.strokeRect(20, 34, 2008, 444);

    // TÜBİTAK vector logo
    drawTubitakLogo(176, 232, 1.55, '#FFFFFF', '#E30613');

    // Divider 1
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(334, 88, 5, 336);

    // Marmara Üniversitesi circular seal
    drawMarmaraSeal(468, 256, 100);

    // Divider 2
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(602, 88, 5, 336);

    // Hero title: MİLLÎ ★ [TH4] / TEKNOLOJİ ATÖLYESİ / subtitle
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '900 144px "Segoe UI", Arial, sans-serif';
    ctx.fillText('MİLLÎ', 654, 204);
    drawMtaRedStar(1176, 132, 74);

    // Red TH4 badge pill
    ctx.fillStyle = '#E30613';
    ctx.fillRect(1690, 86, 286, 114);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 4;
    ctx.strokeRect(1690, 86, 286, 114);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '900 84px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('TH4', 1833, 146);

    // Main second line
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '900 124px "Segoe UI", Arial, sans-serif';
    ctx.fillText('TEKNOLOJİ ATÖLYESİ', 654, 344);

    // Subtitle
    ctx.fillStyle = '#CFD7E3';
    ctx.font = '700 38px "Segoe UI", Arial, sans-serif';
    ctx.fillText('MARMARA ÜNİVERSİTESİ  •  RECEP TAYYİP ERDOĞAN KÜLLİYESİ', 658, 424);

    // ------------------------------------------------------------------
    // BOTTOM HALF (y = 512..1024, 4:1 ratio): Transparent Brick Wall Sign
    // Matching official TÜBİTAK TH4 cover photo layout exactly!
    // ------------------------------------------------------------------
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    // Left italic slogan (right-aligned with generous 46 px gap before MİLLÎ/TEKNOLOJİ)
    ctx.textAlign = 'right';
    ctx.font = 'italic 700 54px Georgia, "Times New Roman", serif';
    ctx.fillText('Hedefle, Geliştir,', 558, 796);
    ctx.fillText('Tasarla!', 558, 868);

    // Center raised stacked white letters + flag-red asymmetric rising star
    ctx.textAlign = 'left';
    ctx.font = '900 104px "Segoe UI", Arial, sans-serif';
    ctx.fillText('MİLLÎ', 606, 720);
    ctx.fillText('TEKNOLOJİ', 606, 836);
    ctx.fillText('ATÖLYELERİ', 606, 952);
    ctx.restore();
    drawMtaRedStar(1002, 668, 60);

    // Right upper strip: 3 crisp opaque white institutional plates side-by-side
    const plateY = 564;
    const plateH = 166;
    const drawPlateBox = (x, w) => {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(x, plateY, w, plateH);
      ctx.restore();
      ctx.strokeStyle = '#D0D4DA';
      ctx.lineWidth = 3;
      ctx.strokeRect(x, plateY, w, plateH);
    };

    // Plate 1: Sanayi ve Teknoloji Bakanlığı | #MİLLÎ TEKNOLOJİ HAMLESİ
    drawPlateBox(1214, 438);
    drawMinistrySeal(1272, plateY + 83, 42);
    ctx.fillStyle = '#1D1D1B';
    ctx.font = '800 14.5px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('T.C. SANAYİ VE', 1326, plateY + 67);
    ctx.fillText('TEKNOLOJİ BAKANLIĞI', 1326, plateY + 93);
    ctx.fillStyle = '#1D1D1B';
    ctx.fillRect(1524, plateY + 28, 3, 110);
    ctx.fillStyle = '#E30613';
    ctx.font = '900 38px "Segoe UI", Arial, sans-serif';
    ctx.fillText('#', 1536, plateY + 58);
    ctx.fillStyle = '#1D1D1B';
    ctx.font = 'italic 900 14.5px "Segoe UI", Arial, sans-serif';
    ctx.fillText('MİLLÎ', 1564, plateY + 59);
    ctx.fillText('TEKNOLOJİ', 1536, plateY + 87);
    ctx.fillText('HAMLESİ', 1538, plateY + 113);

    // Plate 2: TÜBİTAK
    drawPlateBox(1668, 204);
    drawTubitakLogo(1770, plateY + 76, 0.70, '#1D1D1B', '#E30613');

    // Plate 3: Marmara Üniversitesi
    drawPlateBox(1888, 134);
    drawMarmaraSeal(1955, plateY + 83, 52);

    const tex = gl.createTexture();
    this._textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei?.(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap?.(gl.TEXTURE_2D);
    const anisoExt = gl.getExtension?.('EXT_texture_filter_anisotropic');
    if (anisoExt) {
      const maxAniso = gl.getParameter?.(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
      gl.texParameterf?.(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxAniso));
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _createCampusCodeSignTexture(gl, entries) {
    if (typeof document === 'undefined' || !document.createElement || !Array.isArray(entries) || entries.length === 0) return null;
    const cols = 4;
    const rows = 8;
    const tileW = 512;
    const tileH = 256;
    const canvas = document.createElement('canvas');
    canvas.width = cols * tileW;
    canvas.height = rows * tileH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const stylePalette = {
      tech: { bg: '#1F1D1B', bar: '#D6B47C', sub: '#F0DFC2' },
      eng: { bg: '#17263C', bar: '#3B82F6', sub: '#CFE2FF' },
      hangar: { bg: '#1C2128', bar: '#D98C36', sub: '#F6DFC0' },
      research: { bg: '#182330', bar: '#E30613', sub: '#FFD6D9' },
      faculty: { bg: '#1D2430', bar: '#7EA2C8', sub: '#D7E5F5' },
      yemekhane: { bg: '#211D19', bar: '#5C9B48', sub: '#D6ECCF' },
    };

    const drawMiniSeal = (cx, cy, r) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.fillStyle = '#184B9B';
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = r * 0.09;
      ctx.beginPath(); ctx.arc(0, 0, r * 0.84, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(-r * 0.42, r * 0.28);
      ctx.lineTo(-r * 0.30, -r * 0.28);
      ctx.lineTo(0, r * 0.06);
      ctx.lineTo(r * 0.30, -r * 0.28);
      ctx.lineTo(r * 0.42, r * 0.28);
      ctx.lineTo(r * 0.25, r * 0.28);
      ctx.lineTo(r * 0.17, -r * 0.02);
      ctx.lineTo(0, r * 0.22);
      ctx.lineTo(-r * 0.17, -r * 0.02);
      ctx.lineTo(-r * 0.25, r * 0.28);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    for (let i = 0; i < entries.length && i < cols * rows; i++) {
      const e = entries[i];
      const pal = stylePalette[e.style] || stylePalette.faculty;
      const x0 = (i % cols) * tileW;
      const y0 = Math.floor(i / cols) * tileH;

      ctx.fillStyle = pal.bg;
      ctx.fillRect(x0, y0, tileW, tileH);
      // Colored corporate top & bottom accent bars
      ctx.fillStyle = pal.bar;
      ctx.fillRect(x0, y0, tileW, 18);
      ctx.fillRect(x0, y0 + tileH - 18, tileW, 18);
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 3;
      ctx.strokeRect(x0 + 8, y0 + 24, tileW - 16, tileH - 48);

      // Left mini Marmara University badge + thin divider
      drawMiniSeal(x0 + 68, y0 + tileH * 0.5, 42);
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fillRect(x0 + 126, y0 + 48, 3, tileH - 96);

      // Dynamic bold code sizing so T1..TH5..NBUAM..YEMEKHANE all fit with generous margins
      const code = String(e.code || '');
      const textAreaCx = x0 + 140 + (tileW - 156) * 0.5;
      const fontSize = code.length <= 2 ? 128 : code.length <= 3 ? 112 : code.length <= 5 ? 82 : 52;
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `900 ${fontSize}px "Segoe UI", Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(code, textAreaCx, y0 + (e.subtitle ? 112 : 128));

      if (e.subtitle) {
        ctx.fillStyle = pal.sub;
        ctx.font = '800 24px "Segoe UI", Arial, sans-serif';
        ctx.fillText(String(e.subtitle), textAreaCx, y0 + 196);
      }
    }

    const tex = gl.createTexture();
    this._textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei?.(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap?.(gl.TEXTURE_2D);
    const anisoExt = gl.getExtension?.('EXT_texture_filter_anisotropic');
    if (anisoExt) {
      const maxAniso = gl.getParameter?.(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
      gl.texParameterf?.(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxAniso));
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _buildRtePropMesh(gl, kind) {
    const pos = [], norm = [], uv = [], col = [], idx = [];
    const addV = (x, y, z, nx, ny, nz, u, v, c) => {
      const id = pos.length / 3;
      pos.push(x, y, z); norm.push(nx, ny, nz); uv.push(u, v); col.push(c[0], c[1], c[2]);
      return id;
    };
    const addBox = (cx, cy, cz, hx, hy, hz, c) => {
      const faces = [
        [[0,0,1],[[-hx,-hy,hz],[hx,-hy,hz],[hx,hy,hz],[-hx,hy,hz]]],
        [[0,0,-1],[[hx,-hy,-hz],[-hx,-hy,-hz],[-hx,hy,-hz],[hx,hy,-hz]]],
        [[1,0,0],[[hx,-hy,hz],[hx,-hy,-hz],[hx,hy,-hz],[hx,hy,hz]]],
        [[-1,0,0],[[-hx,-hy,-hz],[-hx,-hy,hz],[-hx,hy,hz],[-hx,hy,-hz]]],
        [[0,1,0],[[-hx,hy,hz],[hx,hy,hz],[hx,hy,-hz],[-hx,hy,-hz]]],
        [[0,-1,0],[[-hx,-hy,-hz],[hx,-hy,-hz],[hx,-hy,hz],[-hx,-hy,hz]]],
      ];
      for (const [n, vs] of faces) {
        const i0 = addV(cx+vs[0][0], cy+vs[0][1], cz+vs[0][2], n[0], n[1], n[2], 0, 0, c);
        const i1 = addV(cx+vs[1][0], cy+vs[1][1], cz+vs[1][2], n[0], n[1], n[2], 1, 0, c);
        const i2 = addV(cx+vs[2][0], cy+vs[2][1], cz+vs[2][2], n[0], n[1], n[2], 1, 1, c);
        const i3 = addV(cx+vs[3][0], cy+vs[3][1], cz+vs[3][2], n[0], n[1], n[2], 0, 1, c);
        idx.push(i0, i1, i2, i0, i2, i3);
      }
    };
    if (kind === 'tree') {
      // Multi-tier 4-card overlapping Istanbul pine/broadleaf tree with sphericalized outward crown normals
      addBox(0, 1.25, 0, 0.24, 1.25, 0.24, [0.30, 0.21, 0.13]);
      const sphN = (x, y, z) => {
        const dx = x, dy = (y - 5.4) + 0.35 * y, dz = z;
        const l = Math.hypot(dx, dy, dz) || 1.0;
        return [dx / l, dy / l, dz / l];
      };
      const tiers = [
        { hw: 3.15, y0: 1.8, y1: 5.6, baseC: [0.24, 0.39, 0.17], topC: [0.34, 0.50, 0.22] },
        { hw: 2.65, y0: 3.8, y1: 7.6, baseC: [0.27, 0.43, 0.19], topC: [0.36, 0.52, 0.23] },
        { hw: 1.75, y0: 5.8, y1: 9.3, baseC: [0.30, 0.46, 0.20], topC: [0.38, 0.54, 0.24] },
      ];
      for (const t of tiers) {
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI + t.y0 * 0.21;
          const ca = Math.cos(a), sa = Math.sin(a);
          const x0 = -t.hw * ca, z0 = -t.hw * sa;
          const x1 = t.hw * ca, z1 = t.hw * sa;
          const x2 = x1 * 0.72, z2 = z1 * 0.72;
          const x3 = x0 * 0.72, z3 = z0 * 0.72;
          const n0 = sphN(x0, t.y0, z0), n1 = sphN(x1, t.y0, z1), n2 = sphN(x2, t.y1, z2), n3 = sphN(x3, t.y1, z3);
          const i0 = addV(x0, t.y0, z0, n0[0], n0[1], n0[2], 0, 0, t.baseC);
          const i1 = addV(x1, t.y0, z1, n1[0], n1[1], n1[2], 1, 0, t.baseC);
          const i2 = addV(x2, t.y1, z2, n2[0], n2[1], n2[2], 1, 1, t.topC);
          const i3 = addV(x3, t.y1, z3, n3[0], n3[1], n3[2], 0, 1, t.topC);
          idx.push(i0, i1, i2, i0, i2, i3);
        }
      }
      // Two tilted upper crown canopies so top-down 350 m views show lush rounded crowns
      for (const [cy, r, tilt] of [[5.2, 2.75, 0.18], [7.2, 1.95, -0.22]]) {
        const n0 = sphN(-r, cy - tilt, -r), n1 = sphN(r, cy + tilt, -r), n2 = sphN(r, cy - tilt, r), n3 = sphN(-r, cy + tilt, r);
        const i0 = addV(-r, cy - tilt, -r, n0[0], n0[1], n0[2], 0, 0, [0.28, 0.44, 0.19]);
        const i1 = addV( r, cy + tilt, -r, n1[0], n1[1], n1[2], 1, 0, [0.33, 0.49, 0.21]);
        const i2 = addV( r, cy - tilt,  r, n2[0], n2[1], n2[2], 1, 1, [0.38, 0.54, 0.24]);
        const i3 = addV(-r, cy + tilt,  r, n3[0], n3[1], n3[2], 0, 1, [0.31, 0.47, 0.20]);
        idx.push(i0, i2, i1, i0, i3, i2);
      }
    } else if (kind === 'treeConifer') {
      // Slender 4-card overlapping Mediterranean cypress / stone pine spire (10.6 m tall, sphericalized normals)
      addBox(0, 0.9, 0, 0.18, 0.9, 0.18, [0.28, 0.20, 0.13]);
      const sphC = (x, y, z) => {
        const dx = x, dy = (y - 5.2) * 0.45 + 0.40 * y, dz = z;
        const l = Math.hypot(dx, dy, dz) || 1.0;
        return [dx / l, dy / l, dz / l];
      };
      const cTiers = [
        { hw: 1.65, y0: 1.4, y1: 4.8, baseC: [0.19, 0.33, 0.16], topC: [0.24, 0.39, 0.19] },
        { hw: 1.38, y0: 3.2, y1: 7.0, baseC: [0.21, 0.36, 0.17], topC: [0.26, 0.42, 0.20] },
        { hw: 1.00, y0: 5.2, y1: 9.0, baseC: [0.24, 0.39, 0.19], topC: [0.28, 0.44, 0.21] },
        { hw: 0.62, y0: 7.2, y1: 10.6, baseC: [0.26, 0.42, 0.20], topC: [0.30, 0.46, 0.22] },
      ];
      for (const t of cTiers) {
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI + t.y0 * 0.29;
          const ca = Math.cos(a), sa = Math.sin(a);
          const x0 = -t.hw * ca, z0 = -t.hw * sa;
          const x1 = t.hw * ca, z1 = t.hw * sa;
          const x2 = x1 * 0.58, z2 = z1 * 0.58;
          const x3 = x0 * 0.58, z3 = z0 * 0.58;
          const n0 = sphC(x0, t.y0, z0), n1 = sphC(x1, t.y0, z1), n2 = sphC(x2, t.y1, z2), n3 = sphC(x3, t.y1, z3);
          const i0 = addV(x0, t.y0, z0, n0[0], n0[1], n0[2], 0, 0, t.baseC);
          const i1 = addV(x1, t.y0, z1, n1[0], n1[1], n1[2], 1, 0, t.baseC);
          const i2 = addV(x2, t.y1, z2, n2[0], n2[1], n2[2], 1, 1, t.topC);
          const i3 = addV(x3, t.y1, z3, n3[0], n3[1], n3[2], 0, 1, t.topC);
          idx.push(i0, i1, i2, i0, i2, i3);
        }
      }
    } else if (kind === 'treePurple') {
      // Iconic Marmara crimson-purple ornamental plum tree (süs eriği, 6.8 m tall, sphericalized normals, vali_2.jpg)
      addBox(0, 1.05, 0, 0.16, 1.05, 0.16, [0.27, 0.19, 0.13]);
      const sphP = (x, y, z) => {
        const dx = x, dy = (y - 4.2) + 0.30 * y, dz = z;
        const l = Math.hypot(dx, dy, dz) || 1.0;
        return [dx / l, dy / l, dz / l];
      };
      const pTiers = [
        { hw: 2.35, y0: 1.7, y1: 4.5, baseC: [0.42, 0.11, 0.15], topC: [0.54, 0.16, 0.20] },
        { hw: 1.95, y0: 3.1, y1: 5.9, baseC: [0.48, 0.13, 0.17], topC: [0.60, 0.19, 0.22] },
        { hw: 1.25, y0: 4.6, y1: 6.8, baseC: [0.52, 0.15, 0.19], topC: [0.62, 0.20, 0.23] },
      ];
      for (const t of pTiers) {
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI + t.y0 * 0.23;
          const ca = Math.cos(a), sa = Math.sin(a);
          const x0 = -t.hw * ca, z0 = -t.hw * sa;
          const x1 = t.hw * ca, z1 = t.hw * sa;
          const x2 = x1 * 0.72, z2 = z1 * 0.72;
          const x3 = x0 * 0.72, z3 = z0 * 0.72;
          const n0 = sphP(x0, t.y0, z0), n1 = sphP(x1, t.y0, z1), n2 = sphP(x2, t.y1, z2), n3 = sphP(x3, t.y1, z3);
          const i0 = addV(x0, t.y0, z0, n0[0], n0[1], n0[2], 0, 0, t.baseC);
          const i1 = addV(x1, t.y0, z1, n1[0], n1[1], n1[2], 1, 0, t.baseC);
          const i2 = addV(x2, t.y1, z2, n2[0], n2[1], n2[2], 1, 1, t.topC);
          const i3 = addV(x3, t.y1, z3, n3[0], n3[1], n3[2], 0, 1, t.topC);
          idx.push(i0, i1, i2, i0, i2, i3);
        }
      }
      for (const [cy, r, tilt] of [[4.2, 2.05, 0.14], [5.5, 1.45, -0.16]]) {
        const n0 = sphP(-r, cy - tilt, -r), n1 = sphP(r, cy + tilt, -r), n2 = sphP(r, cy - tilt, r), n3 = sphP(-r, cy + tilt, r);
        const i0 = addV(-r, cy - tilt, -r, n0[0], n0[1], n0[2], 0, 0, [0.46, 0.12, 0.16]);
        const i1 = addV( r, cy + tilt, -r, n1[0], n1[1], n1[2], 1, 0, [0.54, 0.16, 0.20]);
        const i2 = addV( r, cy - tilt,  r, n2[0], n2[1], n2[2], 1, 1, [0.62, 0.20, 0.23]);
        const i3 = addV(-r, cy + tilt,  r, n3[0], n3[1], n3[2], 0, 1, [0.50, 0.14, 0.18]);
        idx.push(i0, i2, i1, i0, i3, i2);
      }
    } else if (kind === 'solarRack') {
      // 360°-readable commercial East-West ballasted dual-pitched (10 deg butterfly gable) PV array (5.6 m x 2.8 m)
      const plinthC = [0.66, 0.69, 0.73];
      const frameC = [0.76, 0.79, 0.83];
      const pvC = [0.10, 0.24, 0.46];
      addBox(0, 0.16, 0, 2.65, 0.16, 1.25, plinthC);
      const tilt = 10 * Math.PI / 180;
      const ct = Math.cos(tilt), st = Math.sin(tilt);
      const hw = 2.80, hl = 1.40, yEdge = 0.32, yRidge = 0.56;
      // Front (+Z) slope: ridge (z=0, y=0.56) -> edge (z=+1.40, y=0.32)
      const mkFront = (x0, x1, z0, z1, y0, y1, hOff, c) => {
        const i0 = addV(x0, y1 + hOff, z1, 0, ct, st, 0, 0, c);
        const i1 = addV(x1, y1 + hOff, z1, 0, ct, st, 1, 0, c);
        const i2 = addV(x1, y0 + hOff, z0, 0, ct, st, 1, 1, c);
        const i3 = addV(x0, y0 + hOff, z0, 0, ct, st, 0, 1, c);
        idx.push(i0, i1, i2, i0, i2, i3);
      };
      // Back (-Z) slope: ridge (z=0, y=0.56) -> edge (z=-1.40, y=0.32)
      const mkBack = (x0, x1, z0, z1, y0, y1, hOff, c) => {
        const i0 = addV(x0, y0 + hOff, z0, 0, ct, -st, 0, 0, c);
        const i1 = addV(x1, y0 + hOff, z0, 0, ct, -st, 1, 0, c);
        const i2 = addV(x1, y1 + hOff, z1, 0, ct, -st, 1, 1, c);
        const i3 = addV(x0, y1 + hOff, z1, 0, ct, -st, 0, 1, c);
        idx.push(i0, i1, i2, i0, i2, i3);
      };
      mkFront(-hw, hw, 0, hl, yRidge, yEdge, 0.0, frameC);
      mkFront(-(hw - 0.12), (hw - 0.12), 0.07, hl - 0.09, yRidge - 0.012, yEdge + 0.015, 0.035, pvC);
      mkBack(-hw, hw, 0, -hl, yRidge, yEdge, 0.0, frameC);
      mkBack(-(hw - 0.12), (hw - 0.12), -0.07, -(hl - 0.09), yRidge - 0.012, yEdge + 0.015, 0.035, pvC);
      // Small ridge cap beam
      addBox(0, yRidge + 0.02, 0, hw, 0.03, 0.06, frameC);
    } else if (kind === 'lamp') {
      // Iconic Marmara saucer-top / UFO-disk brushed-silver boulevard lamp (vali_2.jpg)
      const poleC = [0.66, 0.69, 0.72];
      addBox(0, 2.9, 0, 0.065, 2.9, 0.065, poleC);
      addBox(0, 5.74, 0, 0.14, 0.10, 0.14, poleC);
      // Wide octagonal flat silver saucer hood (r = 0.56 m, y = 5.88 m)
      const segs = 8, rHood = 0.56, yTop = 5.93, yMid = 5.84;
      const topC = addV(0, yTop, 0, 0, 1, 0, 0.5, 0.5, [0.74, 0.77, 0.80]);
      const botC = addV(0, yMid, 0, 0, -1, 0, 0.5, 0.5, [1.0, 0.94, 0.80]);
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0);
        const c1 = Math.cos(a1), s1 = Math.sin(a1);
        const p0 = addV(c0 * rHood, yMid + 0.02, s0 * rHood, c0 * 0.4, 0.9, s0 * 0.4, 0.5 + 0.5 * c0, 0.5 + 0.5 * s0, poleC);
        const p1 = addV(c1 * rHood, yMid + 0.02, s1 * rHood, c1 * 0.4, 0.9, s1 * 0.4, 0.5 + 0.5 * c1, 0.5 + 0.5 * s1, poleC);
        idx.push(topC, p1, p0);
        // Glowing diffuser disk underneath
        const g0 = addV(c0 * 0.40, yMid, s0 * 0.40, 0, -1, 0, 0.5 + 0.4 * c0, 0.5 + 0.4 * s0, [1.0, 0.94, 0.80]);
        const g1 = addV(c1 * 0.40, yMid, s1 * 0.40, 0, -1, 0, 0.5 + 0.4 * c1, 0.5 + 0.4 * s1, [1.0, 0.94, 0.80]);
        idx.push(botC, g0, g1);
      }
    } else if (kind === 'hvac') {
      addBox(0, 0.75, 0, 1.35, 0.75, 0.95, [0.64, 0.66, 0.68]);
      addBox(0, 1.54, 0, 0.85, 0.06, 0.60, [0.35, 0.37, 0.40]);
    } else if (kind === 'car') {
      // Clean low-poly sedan silhouette with lower skirt, body, tinted greenhouse & 4 wheels
      const bodyC = [0.76, 0.79, 0.83];
      const glassC = [0.16, 0.22, 0.30];
      const tireC = [0.10, 0.11, 0.12];
      // Lower bumper/chassis skirt
      addBox(0, 0.30, 0, 0.90, 0.14, 2.08, [0.22, 0.24, 0.27]);
      // Main body shell
      addBox(0, 0.58, 0, 0.92, 0.24, 2.02, bodyC);
      // Greenhouse cabin + tinted glass band + roof cap
      addBox(0, 0.96, -0.14, 0.78, 0.20, 1.06, glassC);
      addBox(0, 1.18, -0.16, 0.74, 0.04, 0.86, bodyC);
      // Four dark wheels tucked cleanly under fenders
      addBox(-0.84, 0.28,  1.26, 0.12, 0.28, 0.28, tireC);
      addBox( 0.84, 0.28,  1.26, 0.12, 0.28, 0.28, tireC);
      addBox(-0.84, 0.28, -1.24, 0.12, 0.28, 0.28, tireC);
      addBox( 0.84, 0.28, -1.24, 0.12, 0.28, 0.28, tireC);
    } else if (kind === 'flagpole') {
      addBox(0, 5.5, 0, 0.08, 5.5, 0.08, [0.85, 0.87, 0.90]);
      addBox(0.95, 10.2, 0, 0.95, 0.62, 0.04, [0.86, 0.12, 0.14]);
    } else if (kind === 'gateCanopy') {
      // Iconic veined grey marble MARMARA ÜNİVERSİTESİ monument wall + charcoal iron fence + guardhouse (ihata_0.jpg)
      const marbleC = [0.46, 0.49, 0.53];
      const ironC = [0.14, 0.15, 0.17];
      const terraC = [0.68, 0.36, 0.23];
      addBox(3.4, 1.55, 0.0, 2.8, 1.55, 0.38, marbleC);
      addBox(-3.6, 1.45, 0.0, 1.4, 1.45, 0.36, marbleC);
      // Dark charcoal vertical iron gate bars
      for (let bx = -1.8; bx <= 0.4; bx += 0.45) {
        addBox(bx, 1.45, 0.0, 0.05, 1.45, 0.06, ironC);
      }
      addBox(-0.7, 2.85, 0.0, 1.4, 0.08, 0.09, ironC);
      // Warm terracotta-roofed guardhouse tucked behind fence
      addBox(-0.7, 1.35, -1.65, 1.85, 1.35, 1.25, [0.80, 0.76, 0.68]);
      addBox(-0.7, 2.85, -1.65, 2.05, 0.18, 1.45, terraC);
    } else if (kind === 'towerCrane') {
      // Recognizable low-poly yellow-amber construction tower crane (~44 m mast, ~36 m jib, ~12.5 m counter-jib, concrete counterweight, red aviation tips)
      const yellowC = [0.92, 0.72, 0.12];
      const darkSteelC = [0.24, 0.26, 0.29];
      const concreteC = [0.55, 0.56, 0.58];
      const plinthC = [0.48, 0.49, 0.50];
      const glassC = [0.12, 0.18, 0.25];
      const beaconRedC = [0.98, 0.14, 0.10];
      const addStrut = (ax, ay, az, bx, by, bz, r, c) => {
        const dx = bx - ax, dy = by - ay, dz = bz - az;
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-5) return;
        const ux = dx / len, uy = dy / len, uz = dz / len;
        const rx = Math.abs(uy) < 0.9 ? 0 : 1, ry = Math.abs(uy) < 0.9 ? 1 : 0, rz = 0;
        let sx = ry * uz - rz * uy, sy = rz * ux - rx * uz, sz = rx * uy - ry * ux;
        const sl = Math.hypot(sx, sy, sz) || 1;
        sx /= sl; sy /= sl; sz /= sl;
        const tx = uy * sz - uz * sy, ty = uz * sx - ux * sz, tz = ux * sy - uy * sx;
        const a0 = [ax + r * ( sx + tx), ay + r * ( sy + ty), az + r * ( sz + tz)];
        const a1 = [ax + r * (-sx + tx), ay + r * (-sy + ty), az + r * (-sz + tz)];
        const a2 = [ax + r * (-sx - tx), ay + r * (-sy - ty), az + r * (-sz - tz)];
        const a3 = [ax + r * ( sx - tx), ay + r * ( sy - ty), az + r * ( sz - tz)];
        const b0 = [bx + r * ( sx + tx), by + r * ( sy + ty), bz + r * ( sz + tz)];
        const b1 = [bx + r * (-sx + tx), by + r * (-sy + ty), bz + r * (-sz + tz)];
        const b2 = [bx + r * (-sx - tx), by + r * (-sy - ty), bz + r * (-sz - tz)];
        const b3 = [bx + r * ( sx - tx), by + r * ( sy - ty), bz + r * ( sz - tz)];
        const quads = [
          [a0, a1, b1, b0, [ tx,  ty,  tz]],
          [a1, a2, b2, b1, [-sx, -sy, -sz]],
          [a2, a3, b3, b2, [-tx, -ty, -tz]],
          [a3, a0, b0, b3, [ sx,  sy,  sz]],
        ];
        for (const [p0, p1, p2, p3, n] of quads) {
          const i0 = addV(p0[0], p0[1], p0[2], n[0], n[1], n[2], 0, 0, c);
          const i1 = addV(p1[0], p1[1], p1[2], n[0], n[1], n[2], 1, 0, c);
          const i2 = addV(p2[0], p2[1], p2[2], n[0], n[1], n[2], 1, 1, c);
          const i3 = addV(p3[0], p3[1], p3[2], n[0], n[1], n[2], 0, 1, c);
          idx.push(i0, i1, i2, i0, i2, i3);
        }
      };
      // Concrete foundation base pad
      addBox(0, 0.70, 0, 2.20, 0.70, 2.20, plinthC);
      // 4 open steel lattice mast corner legs (y = 1.4 .. 43.4 m)
      const mastY0 = 1.4, mastY1 = 43.4, mastH = 0.5 * (mastY1 - mastY0), mastCy = 0.5 * (mastY0 + mastY1);
      for (const sx of [-0.85, 0.85]) {
        for (const sz of [-0.85, 0.85]) {
          addBox(sx, mastCy, sz, 0.13, mastH, 0.13, yellowC);
        }
      }
      // Horizontal lattice collar rings & diagonal bracing along mast
      const tiers = 7;
      const tierStep = (mastY1 - mastY0) / tiers;
      for (let ti = 0; ti <= tiers; ti++) {
        const ty = mastY0 + ti * tierStep;
        addBox(0, ty,  0.85, 0.90, 0.10, 0.10, yellowC);
        addBox(0, ty, -0.85, 0.90, 0.10, 0.10, yellowC);
        addBox( 0.85, ty, 0, 0.10, 0.10, 0.90, yellowC);
        addBox(-0.85, ty, 0, 0.10, 0.10, 0.90, yellowC);
        if (ti < tiers) {
          const tyNext = ty + tierStep;
          const sgn = (ti & 1) ? 1 : -1;
          addStrut(-0.85 * sgn, ty, 0.85, 0.85 * sgn, tyNext, 0.85, 0.065, yellowC);
          addStrut(0.85 * sgn, ty, -0.85, -0.85 * sgn, tyNext, -0.85, 0.065, yellowC);
          addStrut(0.85, ty, -0.85 * sgn, 0.85, tyNext, 0.85 * sgn, 0.065, yellowC);
          addStrut(-0.85, ty, 0.85 * sgn, -0.85, tyNext, -0.85 * sgn, 0.065, yellowC);
        }
      }
      // Dark steel slewing turntable collar
      addBox(0, 43.35, 0, 1.15, 0.45, 1.15, darkSteelC);
      // Operator cab offset beside mast top + tinted glass window front
      addBox(1.45, 41.9, 1.15, 0.95, 1.15, 0.80, yellowC);
      addBox(2.42, 42.0, 1.15, 0.06, 0.82, 0.65, glassC);
      // Top apex cathead tower (y = 43.8 .. 49.6 m)
      addBox(0, 46.6, 0, 0.58, 2.8, 0.58, yellowC);
      addBox(0, 49.55, 0, 0.36, 0.22, 0.36, darkSteelC);
      // Horizontal triangular-section main lattice jib boom (x = 0 .. +36 m)
      addBox(18.0, 43.90,  0.65, 18.0, 0.11, 0.11, yellowC);
      addBox(18.0, 43.90, -0.65, 18.0, 0.11, 0.11, yellowC);
      addBox(17.5, 45.45,  0.00, 17.5, 0.11, 0.11, yellowC);
      for (let jx = 4.0; jx <= 34.0; jx += 5.0) {
        addBox(jx, 43.90, 0, 0.10, 0.10, 0.72, yellowC);
        addStrut(jx, 43.90,  0.65, jx, 45.45, 0.0, 0.06, yellowC);
        addStrut(jx, 43.90, -0.65, jx, 45.45, 0.0, 0.06, yellowC);
      }
      // Trolley + hoist drop cable + hook block at x = 22 m
      addBox(22.0, 43.60, 0, 0.65, 0.22, 0.72, darkSteelC);
      addBox(22.0, 38.40, 0, 0.055, 5.10, 0.055, darkSteelC);
      addBox(22.0, 33.10, 0, 0.42, 0.48, 0.26, yellowC);
      // Counter-jib (x = -12.5 .. 0 m) + concrete counterweight block
      addBox(-6.25, 44.05,  0.72, 6.25, 0.18, 0.12, yellowC);
      addBox(-6.25, 44.05, -0.72, 6.25, 0.18, 0.12, yellowC);
      addBox(-10.2, 44.75, 0, 2.15, 1.30, 1.10, concreteC);
      // Steel cable pendant stays from apex to main jib & counter-jib
      addStrut(0.0, 49.45, 0.18, 24.0, 45.45, 0.0, 0.065, darkSteelC);
      addStrut(0.0, 49.45, -0.18, 12.0, 45.45, 0.0, 0.06, darkSteelC);
      addStrut(0.0, 49.45, 0.0, -10.8, 44.35, 0.0, 0.075, darkSteelC);
      // Red aviation warning beacon tips (apex, main jib tip, counter-jib tip)
      addBox(0.0, 50.05, 0.0, 0.34, 0.34, 0.34, beaconRedC);
      addBox(36.15, 44.50, 0.0, 0.30, 0.30, 0.30, beaconRedC);
      addBox(-12.65, 44.45, 0.0, 0.28, 0.28, 0.28, beaconRedC);
    } else {
      // beacon / mosque light bulb
      addBox(0, 0.2, 0, 0.36, 0.36, 0.36, [1.0, 0.92, 0.82]);
    }
    return { pos: new Float32Array(pos), norm: new Float32Array(norm), uv: new Float32Array(uv), col: new Float32Array(col), idx: new Uint16Array(idx) };
  }

  _buildRteTerrainChunks(gl) {
    const meta = this._rteMeta;
    const heights = this._rteHeights;
    if (!meta || !heights) return [];
    const w = meta.gridWidth | 0;
    const h = meta.gridHeight | 0;
    const xMin = meta.boundsLocalM.xMin, xMax = meta.boundsLocalM.xMax;
    const zMin = meta.boundsLocalM.zMin, zMax = meta.boundsLocalM.zMax;
    const dx = (xMax - xMin) / Math.max(w - 1, 1);
    const dz = (zMax - zMin) / Math.max(h - 1, 1);
    const chunkCells = clamp(Math.round((meta.chunkSizeM || 128) / dx), 4, 255);
    const chunks = [];
    const sampleH = (r, c) => heights[clamp(r, 0, h - 1) * w + clamp(c, 0, w - 1)];
    // Geometry differs by chunk, connectivity only by grid dimensions.
    // One combined index buffer per shape, owned by this GL context.
    const indexBuffers = new Map();
    const gridIndices = (rows, cols) => {
      const key = rows * 257 + cols;
      if (indexBuffers.has(key)) return indexBuffers.get(key);
      const levels = [1, 2, 4].map(step => buildRteTerrainIndices(rows, cols, step));
      const indices = new Uint16Array(levels.reduce((n, level) => n + level.length, 0));
      let offset = 0;
      const lods = levels.map(level => {
        indices.set(level, offset);
        const byteOffset = offset * indices.BYTES_PER_ELEMENT;
        offset += level.length;
        return { count: level.length, triCount: level.length / 3, byteOffset };
      });
      const buffer = gl.createBuffer();
      this._buffers.push(buffer);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      const grid = { buffer, lods };
      indexBuffers.set(key, grid);
      return grid;
    };

    for (let rz0 = 0; rz0 < h - 1; rz0 += chunkCells) {
      const rz1 = Math.min(rz0 + chunkCells, h - 1);
      for (let cx0 = 0; cx0 < w - 1; cx0 += chunkCells) {
        const cx1 = Math.min(cx0 + chunkCells, w - 1);
        const rows = rz1 - rz0 + 1, cols = cx1 - cx0 + 1;
        const vertices = new Float32Array(rows * cols * 6);
        let k = 0, minY = Infinity, maxY = -Infinity;
        for (let r = rz0; r <= rz1; r++) {
          for (let c = cx0; c <= cx1; c++) {
            const wy = heights[r * w + c];
            vertices[k++] = xMin + c * dx;
            vertices[k++] = wy;
            vertices[k++] = zMin + r * dz;
            minY = Math.min(minY, wy);
            maxY = Math.max(maxY, wy);
            const nx = (sampleH(r, c - 1) - sampleH(r, c + 1)) / (2 * dx);
            const nz = (sampleH(r - 1, c) - sampleH(r + 1, c)) / (2 * dz);
            const nl = Math.sqrt(nx * nx + 1 + nz * nz);
            vertices[k++] = nx / nl;
            vertices[k++] = 1 / nl;
            vertices[k++] = nz / nl;
          }
        }
        const vao = gl.createVertexArray();
        this._vaos.push(vao);
        gl.bindVertexArray(vao);
        const vb = gl.createBuffer();
        this._buffers.push(vb);
        gl.bindBuffer(gl.ARRAY_BUFFER, vb);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
        const { buffer, lods } = gridIndices(rows, cols);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
        gl.bindVertexArray(null);
        chunks.push({
          vao, lods, indexType: gl.UNSIGNED_SHORT,
          boundsMin: [xMin + cx0 * dx, minY, zMin + rz0 * dz],
          boundsMax: [xMin + cx1 * dx, maxY, zMin + rz1 * dz],
        });
      }
    }
    return chunks;
  }

  _createInstancedRteGroup(gl, kind, instBuf, desc) {
    if (!desc || !desc.count) return null;
    const mesh = this._buildRtePropMesh(gl, kind);
    const vao = gl.createVertexArray();
    this._vaos.push(vao);
    gl.bindVertexArray(vao);
    this._uploadStaticAttributes(gl, [[mesh.pos, 3], [mesh.norm, 3], [mesh.uv, 2], [mesh.col, 3]]);
    const iBuf = gl.createBuffer(); this._buffers.push(iBuf);
    const fData = new Float32Array(instBuf, desc.offsetBytes, desc.count * 6);
    gl.bindBuffer(gl.ARRAY_BUFFER, iBuf);
    gl.bufferData(gl.ARRAY_BUFFER, fData.byteLength, gl.DYNAMIC_DRAW ?? gl.STATIC_DRAW);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 24, 0);
    gl.vertexAttribDivisor?.(4, 1);
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 2, gl.FLOAT, false, 24, 16);
    gl.vertexAttribDivisor?.(5, 1);
    const ebo = gl.createBuffer(); this._buffers.push(ebo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    let meshMaxRadXZ = 0, meshMinY = Infinity, meshMaxY = -Infinity;
    for (let i = 0; i < mesh.pos.length; i += 3) {
      const rxz = Math.hypot(mesh.pos[i], mesh.pos[i + 2]);
      if (rxz > meshMaxRadXZ) meshMaxRadXZ = rxz;
      if (mesh.pos[i + 1] < meshMinY) meshMinY = mesh.pos[i + 1];
      if (mesh.pos[i + 1] > meshMaxY) meshMaxY = mesh.pos[i + 1];
    }
    const bMin = [Infinity, Infinity, Infinity];
    const bMax = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < desc.count; i++) {
      const ix = fData[i * 6], iy = fData[i * 6 + 1], iz = fData[i * 6 + 2];
      const sc = Math.max(fData[i * 6 + 4], 0.1);
      const radius = meshMaxRadXZ * sc;
      bMin[0] = Math.min(bMin[0], ix - radius);
      bMin[1] = Math.min(bMin[1], iy + meshMinY * sc);
      bMin[2] = Math.min(bMin[2], iz - radius);
      bMax[0] = Math.max(bMax[0], ix + radius);
      bMax[1] = Math.max(bMax[1], iy + meshMaxY * sc);
      bMax[2] = Math.max(bMax[2], iz + radius);
    }
    return {
      vao, count: mesh.idx.length, triCount: Math.floor(mesh.idx.length / 3), indexType: gl.UNSIGNED_SHORT,
      instanceCount: desc.count, boundsMin: bMin, boundsMax: bMax,
      meshMaxRadXZ, meshMinY, meshMaxY, iBuf, source: fData,
      packed: new Float32Array(fData.length), resident: new Int32Array(desc.count).fill(-1),
      lastView: new Float64Array(27).fill(NaN), planeSupport: new Float64Array(6), visibleCount: 0,
    };
  }

  _prepareRteInstances(gl, g, camPos, planes) {
    // Each group owns one VAO and dynamic buffer. Reuse the exact selection
    // for stationary cameras, including after another group or map was drawn.
    const view = g.lastView;
    let changed = view[24] !== camPos[0] || view[25] !== camPos[1] || view[26] !== camPos[2];
    for (let p = 0; !changed && p < 24; p++) changed = view[p] !== planes[p];
    if (!changed) return g.visibleCount;
    view.set(planes);
    view.set(camPos, 24);

    // A cylinder encloses every yaw of the source mesh. Its support along
    // each frustum plane depends only on the mesh and that plane, not on yaw.
    const support = g.planeSupport;
    for (let i = 0; i < 6; i++) {
      const p = i * 4, ny = planes[p + 1];
      support[i] = Math.hypot(planes[p], planes[p + 2]) * g.meshMaxRadXZ +
        ny * (ny >= 0 ? g.meshMaxY : g.meshMinY);
    }
    const rangeSq = rtePropRange(g.preset) ** 2;
    const { source, packed, resident } = g;
    let count = 0, firstDirty = source.length, endDirty = 0;
    instance: for (let k = 0; k < source.length; k += 6) {
      const x = source[k], y = source[k + 1], z = source[k + 2];
      const dx = x - camPos[0], dy = y - camPos[1], dz = z - camPos[2];
      if (dx * dx + dy * dy + dz * dz > rangeSq) continue;
      const scale = Math.max(0.1, source[k + 4]);
      for (let p = 0; p < 24; p += 4) {
        if (x * planes[p] + y * planes[p + 1] + z * planes[p + 2] + planes[p + 3] +
            scale * support[p >> 2] < -0.001) continue instance;
      }
      // Keep source order and only upload slots whose source offset changed.
      if (resident[count] !== k) {
        resident[count] = k;
        const dst = count * 6;
        for (let j = 0; j < 6; j++) packed[dst + j] = source[k + j];
        firstDirty = Math.min(firstDirty, dst);
        endDirty = dst + 6;
      }
      count++;
    }
    if (endDirty > firstDirty) {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.iBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, firstDirty * 4, packed, firstDirty, endDirty - firstDirty);
      this._perfStats.instanceUploadBytes += (endDirty - firstDirty) * 4;
    }
    g.visibleCount = count;
    return count;
  }

  async loadRteCampusData(baseUrl = '/maps/rte_kulliyesi') {
    if (this._rteLoadState === 'loading' || this._rteLoadState === 'ready') return this._rteLoadState === 'ready';
    this._rteBaseUrl = baseUrl;
    this._rteLoadState = 'loading';
    const glEpoch = this._glEpoch;
    try {
      const fetchChecked = async p => {
        const res = await fetch(`${baseUrl}/${p}`);
        if (!res || res.ok === false) {
          throw new Error(`${p} HTTP ${res?.status ?? 'ERR'}`);
        }
        return res;
      };
      const fetchJson = async p => (await fetchChecked(p)).json();
      const fetchOptionalJson = async p => {
        try {
          const res = await fetch(`${baseUrl}/${p}`);
          if (!res || !res.ok) return null;
          return await res.json();
        } catch {
          return null;
        }
      };
      const fetchBin = async p => (await fetchChecked(p)).arrayBuffer();
      const [meta, hmBuf, geomManifest, geomBin, instManifest, instBin, mosqueManifest, mosqueBin, landmarksObj, colliders] = await Promise.all([
        fetchJson('meta.json'),
        fetchBin('heightmap.raw'),
        fetchJson('campus_geometry_manifest.json'),
        fetchBin('campus_geometry.bin'),
        fetchJson('campus_instances_manifest.json'),
        fetchBin('campus_instances.bin'),
        fetchJson('campus_mosque_manifest.json'),
        fetchBin('campus_mosque_geom.bin'),
        fetchJson('campus_landmarks.json'),
        fetchJson('campus_colliders.json'),
      ]);
      if (this.disposed || this._glEpoch !== glEpoch) return false;
      const dataManifest = await fetchOptionalJson('data_manifest.json');
      if (this.disposed || this._glEpoch !== glEpoch) return false;
      this._rteMeta = meta;
      this._rteHeights = new Float32Array(hmBuf);
      this._rteGeomManifest = geomManifest;
      this._rteDataManifest = dataManifest || null;
      this._rteTakeoffPad = geomManifest.takeoffPad || null;
      this._rteLandmarks = landmarksObj.landmarks || [];
      this._rteColliders = colliders;

      if (this.glAvailable && this.gl && !this.disposed && this._glEpoch === glEpoch) {
        const gl = this.gl;
        this._rteTerrainChunks = this._buildRteTerrainChunks(gl);
        this._rteBatches = (geomManifest.batches || []).map(b => this._uploadRtePackedBatch(gl, geomBin, b));
        if (mosqueManifest?.triCount > 0) {
          this._rteMosqueBatch = this._uploadRtePackedBatch(gl, mosqueBin, { ...mosqueManifest, material: 'MOSQUE_DETAILS' });
        }
        if (Array.isArray(geomManifest.mtaSignage) && geomManifest.mtaSignage.length > 0) {
          const signData = buildRteMtaSignGeometry(geomManifest.mtaSignage);
          if (signData) {
            const uploaded = this._uploadMesh(gl, signData);
            this._rteMtaSignMesh = {
              ...uploaded,
              boundsMin: signData.boundsMin,
              boundsMax: signData.boundsMax,
              quadCount: signData.quadCount,
              triCount: signData.triCount,
            };
            this._rteMtaSignTex = this._createMtaSignTexture(gl);
          }
          const facadeSign = geomManifest.mtaSignage.find(s => s && s.id === 'facade_ne');
          if (facadeSign && typeof globalThis.Image === 'function') {
            const frImg = new globalThis.Image();
            frImg.onload = () => {
              if (this.disposed || !this.gl || this._glEpoch !== glEpoch) return;
              const g2 = this.gl;
              const n0 = facadeSign.normal || [0, 0, -1];
              const nl = Math.hypot(n0[0], n0[2]) || 1;
              const nx = n0[0] / nl, nz = n0[2] / nl;
              const rx = nz, rz = -nx; // up x n
              const ax = facadeSign.center[0] + nx * 2.25 + rx * 3.60;
              const az = facadeSign.center[2] + nz * 2.25 + rz * 3.60;
              const groundY = sampleRteTerrainHeight(this._rteMeta, this._rteHeights, ax, az) + 0.06;
              const frData = buildRteMtaFriendsGeometry(facadeSign, groundY, frImg.naturalWidth || frImg.width || 350, frImg.naturalHeight || frImg.height || 708);
              if (!frData) return;
              const upFr = this._uploadMesh(g2, frData.cutout);
              this._rteMtaFriendsMesh = {
                ...upFr,
                boundsMin: frData.cutout.boundsMin,
                boundsMax: frData.cutout.boundsMax,
                triCount: frData.cutout.triCount,
                anchor: frData.anchor,
                normal: frData.normal,
              };
              const ftex = g2.createTexture();
              this._textures.push(ftex);
              g2.bindTexture(g2.TEXTURE_2D, ftex);
              g2.pixelStorei(g2.UNPACK_FLIP_Y_WEBGL, false);
              g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_WRAP_S, g2.CLAMP_TO_EDGE);
              g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_WRAP_T, g2.CLAMP_TO_EDGE);
              g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_MAG_FILTER, g2.LINEAR);
              g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_MIN_FILTER, g2.LINEAR_MIPMAP_LINEAR);
              g2.texImage2D(g2.TEXTURE_2D, 0, g2.RGBA, g2.RGBA, g2.UNSIGNED_BYTE, frImg);
              g2.generateMipmap?.(g2.TEXTURE_2D);
              const anisoExt = g2.getExtension?.('EXT_texture_filter_anisotropic');
              if (anisoExt) {
                const maxAniso = g2.getParameter?.(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
                g2.texParameterf?.(g2.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, maxAniso));
              }
              g2.bindTexture(g2.TEXTURE_2D, null);
              this._rteMtaFriendsTex = ftex;

              const upSh = this._uploadMesh(g2, frData.shadow);
              this._rteMtaFriendsShadowMesh = { ...upSh, boundsMin: frData.shadow.boundsMin, boundsMax: frData.shadow.boundsMax, triCount: frData.shadow.triCount };
              if (typeof document !== 'undefined') {
                const sc = document.createElement('canvas');
                sc.width = 128; sc.height = 128;
                const sctx = sc.getContext('2d');
                if (sctx) {
                  const grad = sctx.createRadialGradient(64, 64, 8, 64, 64, 60);
                  grad.addColorStop(0.0, 'rgba(0,0,0,0.52)');
                  grad.addColorStop(0.55, 'rgba(0,0,0,0.28)');
                  grad.addColorStop(1.0, 'rgba(0,0,0,0.0)');
                  sctx.fillStyle = grad;
                  sctx.fillRect(0, 0, 128, 128);
                  const stex = g2.createTexture();
                  this._textures.push(stex);
                  g2.bindTexture(g2.TEXTURE_2D, stex);
                  g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_WRAP_S, g2.CLAMP_TO_EDGE);
                  g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_WRAP_T, g2.CLAMP_TO_EDGE);
                  g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_MAG_FILTER, g2.LINEAR);
                  g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_MIN_FILTER, g2.LINEAR);
                  g2.texImage2D(g2.TEXTURE_2D, 0, g2.RGBA, g2.RGBA, g2.UNSIGNED_BYTE, sc);
                  g2.bindTexture(g2.TEXTURE_2D, null);
                  this._rteMtaFriendsShadowTex = stex;
                }
              }
            };
            frImg.onerror = () => {};
            frImg.src = `${baseUrl}/mta_friends_cutout.png`;
          }
        }
        if (Array.isArray(geomManifest.buildingCodeSigns) && geomManifest.buildingCodeSigns.length > 0) {
          const codeData = buildRteCodeSignGeometry(geomManifest.buildingCodeSigns);
          if (codeData) {
            const uploadedCode = this._uploadMesh(gl, codeData);
            this._rteCodeSignMesh = {
              ...uploadedCode,
              boundsMin: codeData.boundsMin,
              boundsMax: codeData.boundsMax,
              quadCount: codeData.quadCount,
              triCount: codeData.triCount,
            };
            this._rteCodeSignTex = this._createCampusCodeSignTexture(gl, codeData.entries);
          }
          const m5Fac = geomManifest.buildingCodeSigns.find(s => s && s.id === 'w1316170949_fac_1');
          if (m5Fac && typeof globalThis.Image === 'function') {
            const m5Data = buildRteM5MeetingGeometry(m5Fac, (x, z) => sampleRteTerrainHeight(this._rteMeta, this._rteHeights, x, z));
            if (m5Data) {
              const upLogo = this._uploadMesh(gl, m5Data.decal);
              this._rteM5LogoMesh = { ...upLogo, boundsMin: m5Data.decal.boundsMin, boundsMax: m5Data.decal.boundsMax, triCount: m5Data.decal.triCount };
              this._rteM5MeetingData = m5Data.members.map(mem => ({
                anchor: mem.anchor,
                normal: mem.normal,
                mesh: { ...this._uploadMesh(gl, mem.mesh), boundsMin: mem.mesh.boundsMin, boundsMax: mem.mesh.boundsMax, triCount: mem.mesh.triCount, anchor: mem.anchor, normal: mem.normal },
                shadow: { ...this._uploadMesh(gl, mem.shadow), boundsMin: mem.shadow.boundsMin, boundsMax: mem.shadow.boundsMax, triCount: mem.shadow.triCount },
              }));
              const uploadSimpleTex = (url, assignFn) => {
                const img = new globalThis.Image();
                img.onload = () => {
                  if (this.disposed || !this.gl || this._glEpoch !== glEpoch) return;
                  const g2 = this.gl;
                  const tex = g2.createTexture();
                  this._textures.push(tex);
                  g2.bindTexture(g2.TEXTURE_2D, tex);
                  g2.pixelStorei(g2.UNPACK_FLIP_Y_WEBGL, false);
                  g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_WRAP_S, g2.CLAMP_TO_EDGE);
                  g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_WRAP_T, g2.CLAMP_TO_EDGE);
                  g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_MAG_FILTER, g2.LINEAR);
                  g2.texParameteri(g2.TEXTURE_2D, g2.TEXTURE_MIN_FILTER, g2.LINEAR_MIPMAP_LINEAR);
                  g2.texImage2D(g2.TEXTURE_2D, 0, g2.RGBA, g2.RGBA, g2.UNSIGNED_BYTE, img);
                  g2.generateMipmap?.(g2.TEXTURE_2D);
                  const anisoExt = g2.getExtension?.('EXT_texture_filter_anisotropic');
                  if (anisoExt) {
                    const maxAniso = g2.getParameter?.(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
                    g2.texParameterf?.(g2.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, maxAniso));
                  }
                  g2.bindTexture(g2.TEXTURE_2D, null);
                  assignFn(tex);
                };
                img.onerror = () => {};
                img.src = url;
              };
              uploadSimpleTex(`${baseUrl}/m5_meeting_atlas.png`, t => { this._rteM5MeetingTex = t; });
              uploadSimpleTex(`${baseUrl}/supernova_logo_decal.png`, t => { this._rteM5LogoTex = t; });
            }
          }
        }
        const gKind = [
          ['trees', 'tree', 20], ['treesConifer', 'treeConifer', 20], ['treesPurple', 'treePurple', 26], ['solarRacks', 'solarRack', 25],
          ['lamps', 'lamp', 21], ['hvac', 'hvac', 22],
          ['cars', 'car', 22], ['flagpoles', 'flagpole', 22], ['gateCanopies', 'gateCanopy', 22],
          ['beacons', 'beacon', 23], ['mosqueLights', 'beacon', 24], ['towerCranes', 'towerCrane', 27],
        ];
        this._rteInstGroups = {};
        for (const [grp, meshKind, preset] of gKind) {
          const built = this._createInstancedRteGroup(gl, meshKind, instBin, instManifest.groups?.[grp]);
          if (built) this._rteInstGroups[grp] = { ...built, preset };
        }
        if (typeof globalThis.Image === 'function') {
          const img = new globalThis.Image();
          img.onload = () => {
            if (this.disposed || !this.gl || this._glEpoch !== glEpoch) return;
            const tex = this.gl.createTexture();
            this._textures.push(tex);
            this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
            this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
            this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
            this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
            this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
            this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, img);
            this.gl.bindTexture(this.gl.TEXTURE_2D, null);
            this._rteSplatTex = tex;
          };
          img.src = `${baseUrl}/splatmap.png`;
          if (meta?.groundOrthoFile) {
            const orthoImg = new globalThis.Image();
            orthoImg.onload = () => {
              if (this.disposed || !this.gl || this._glEpoch !== glEpoch) return;
              const otex = this.gl.createTexture();
              this._textures.push(otex);
              this.gl.bindTexture(this.gl.TEXTURE_2D, otex);
              this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
              this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
              this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
              this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR_MIPMAP_LINEAR);
              this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, orthoImg);
              this.gl.generateMipmap?.(this.gl.TEXTURE_2D);
              const anisoExt = this.gl.getExtension?.('EXT_texture_filter_anisotropic');
              if (anisoExt) {
                const maxAniso = this.gl.getParameter?.(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
                this.gl.texParameterf?.(this.gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, maxAniso));
              }
              this.gl.bindTexture(this.gl.TEXTURE_2D, null);
              this._rteOrthoTex = otex;
            };
            orthoImg.onerror = () => {};
            orthoImg.src = `${baseUrl}/${meta.groundOrthoFile}`;
          }
          if (meta?.groundOrthoCoreFile) {
            const coreImg = new globalThis.Image();
            coreImg.onload = () => {
              if (this.disposed || !this.gl || this._glEpoch !== glEpoch) return;
              const ctex = this.gl.createTexture();
              this._textures.push(ctex);
              this.gl.bindTexture(this.gl.TEXTURE_2D, ctex);
              this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
              this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
              this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
              this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR_MIPMAP_LINEAR);
              this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, coreImg);
              this.gl.generateMipmap?.(this.gl.TEXTURE_2D);
              const anisoExt = this.gl.getExtension?.('EXT_texture_filter_anisotropic');
              if (anisoExt) {
                const maxAniso = this.gl.getParameter?.(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
                this.gl.texParameterf?.(this.gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, maxAniso));
              }
              this.gl.bindTexture(this.gl.TEXTURE_2D, null);
              this._rteOrthoCoreTex = ctex;
            };
            coreImg.onerror = () => {};
            coreImg.src = `${baseUrl}/${meta.groundOrthoCoreFile}`;
          }
        }
        this._rteLoadedGl = true;
        this._csmDirtyAll = true;
      }
      this._rteLoadState = 'ready';
      this._rteWarningMsg = '';
      if (this._onRteDataReady) {
        try { this._onRteDataReady(this); } catch {}
      }
      return true;
    } catch (err) {
      if (this._glEpoch !== glEpoch) return false;
      this._rteLoadState = 'error';
      this._notifyRteMissingData(err?.message || 'erişim hatası');
      return false;
    }
  }

  setGraphicsQuality(quality) {
    if (typeof quality !== 'string' || !Object.hasOwn(GRAPHICS_QUALITIES, quality)) return false;
    if (this.graphicsQuality !== quality) {
      this.graphicsQuality = quality;
      this._csmDirtyAll = true;
    }
    return true;
  }

  getGraphicsQuality() {
    return this.graphicsQuality;
  }

  setCameraMode(mode) {
    if (!Object.values(CAMERA_MODES).includes(mode)) {
      return false;
    }
    if (this.cameraMode !== mode) {
      this.cameraMode = mode;
      this._camState.initialized = false;
      this._csmDirtyAll = true;
    }
    return true;
  }

  setAircraftGeometry(cfg) {
    if (!cfg || typeof cfg !== 'object') {
      this._geom.wingspanM = 1.4;
      this._geom.wingAreaM2 = 0.35;
      this._geom.meanChordM = 0.25;
      this._geom.vTailDihedralDeg = 45;
      this._geom.spanScale = 1.0;
      this._geom.chordScale = 1.0;
      this._geom.tailType = 'v_tail';
      this._geom.motorLayout = 'twin_wing';
      this._geom.wingMount = 'mid';
      this._geom.wingDihedralDeg = 0;
      this._geom.wingSweepDeg = 0;
      this._geom.hasFlaps = false;
      this._geom.gearType = 'tricycle';
      this._geom.wingPlanform = 'tapered';
      this._geom.wingtipType = 'standard';
      this._geom.fuselageType = 'streamlined';
      this._geom.visualModel = 'classic';
      this._geom.tailArmRatio = 1.0;
      this._geom.propDiameterIn = 11;
      this._geom.propScale = 1.0;
      return this.getAircraftGeometry();
    }

    const rawSpan = cfg.wingspanM !== undefined ? finiteOr(cfg.wingspanM, this._geom.wingspanM) : this._geom.wingspanM;
    const rawArea = cfg.wingAreaM2 !== undefined ? finiteOr(cfg.wingAreaM2, this._geom.wingAreaM2) : this._geom.wingAreaM2;
    const rawDih = cfg.vTailDihedralDeg !== undefined ? finiteOr(cfg.vTailDihedralDeg, this._geom.vTailDihedralDeg) : this._geom.vTailDihedralDeg;

    const wingspanM = clamp(rawSpan, 0.6, 5.0);
    const wingAreaM2 = clamp(rawArea, 0.1, 3.0);
    const vTailDihedralDeg = clamp(rawDih, 15, 75);
    const meanChordM = wingAreaM2 / wingspanM;

    this._geom.wingspanM = wingspanM;
    this._geom.wingAreaM2 = wingAreaM2;
    this._geom.meanChordM = meanChordM;
    this._geom.vTailDihedralDeg = vTailDihedralDeg;
    this._geom.spanScale = wingspanM / 1.4;
    this._geom.chordScale = meanChordM / 0.25;
    if (typeof cfg.tailType === 'string') this._geom.tailType = cfg.tailType;
    if (typeof cfg.motorLayout === 'string') this._geom.motorLayout = cfg.motorLayout;
    if (typeof cfg.wingMount === 'string') this._geom.wingMount = cfg.wingMount;
    if (Number.isFinite(cfg.wingDihedralDeg)) this._geom.wingDihedralDeg = clamp(cfg.wingDihedralDeg, -5, 20);
    if (Number.isFinite(cfg.wingSweepDeg)) this._geom.wingSweepDeg = clamp(cfg.wingSweepDeg, 0, 35);
    if (cfg.hasFlaps !== undefined) this._geom.hasFlaps = Boolean(cfg.hasFlaps);
    if (typeof cfg.gearType === 'string') this._geom.gearType = cfg.gearType;
    if (typeof cfg.wingPlanform === 'string') this._geom.wingPlanform = cfg.wingPlanform;
    if (typeof cfg.wingtipType === 'string') this._geom.wingtipType = cfg.wingtipType;
    if (typeof cfg.fuselageType === 'string') this._geom.fuselageType = cfg.fuselageType;
    if (cfg.visualModel === 'classic' || cfg.visualModel === 'supernova_v2' || cfg.visualModel === 'supernova_v3') {
      this._geom.visualModel = cfg.visualModel;
    }
    if (Number.isFinite(cfg.tailArmRatio)) this._geom.tailArmRatio = clamp(cfg.tailArmRatio, 0.70, 1.45);
    if (Number.isFinite(cfg.propDiameterIn)) {
      this._geom.propDiameterIn = clamp(cfg.propDiameterIn, 3, 36);
      this._geom.propScale = this._geom.propDiameterIn / 11;
    }
    return this.getAircraftGeometry();
  }

  getAircraftGeometry() {
    return {
      wingspanM: this._geom.wingspanM,
      wingAreaM2: this._geom.wingAreaM2,
      meanChordM: this._geom.meanChordM,
      vTailDihedralDeg: this._geom.vTailDihedralDeg,
      spanScale: this._geom.spanScale,
      chordScale: this._geom.chordScale,
      tailType: this._geom.tailType,
      motorLayout: this._geom.motorLayout,
      wingMount: this._geom.wingMount,
      wingDihedralDeg: this._geom.wingDihedralDeg,
      wingSweepDeg: this._geom.wingSweepDeg,
      hasFlaps: this._geom.hasFlaps,
      gearType: this._geom.gearType,
      wingPlanform: this._geom.wingPlanform,
      wingtipType: this._geom.wingtipType,
      fuselageType: this._geom.fuselageType,
      visualModel: this._geom.visualModel,
      tailArmRatio: this._geom.tailArmRatio,
      propDiameterIn: this._geom.propDiameterIn,
      propScale: this._geom.propScale,
    };
  }

  setScenarioObjects(objects) {
    const inGates = Array.isArray(objects?.gates) ? objects.gates : [];
    const outGates = this.scenarioObjects.gates;
    outGates.length = 0;
    for (let i = 0; i < inGates.length; i++) {
      const g = inGates[i];
      if (!g) continue;
      outGates.push({
        north: finiteOr(g.north, 0),
        east: finiteOr(g.east, 0),
        up: finiteOr(g.up, 0),
        yawDeg: finiteOr(g.yawDeg, 0),
        radiusM: Math.max(1, finiteOr(g.radiusM, 8)),
        active: Boolean(g.active),
        passed: Boolean(g.passed),
      });
    }

    const tp = objects?.targetPoint;
    if (tp && isFiniteVec3([tp.north, tp.east, 0])) {
      this.scenarioObjects.targetPoint = {
        north: Number(tp.north),
        east: Number(tp.east),
        up: finiteOr(tp.up, 0),
      };
    } else {
      this.scenarioObjects.targetPoint = null;
    }

    const tu = objects?.targetUav;
    if (tu && (isFiniteVec3(tu.webglPos) || isFiniteVec3([tu.north, tu.east, tu.up ?? 0]))) {
      const wp = isFiniteVec3(tu.webglPos)
        ? [Number(tu.webglPos[0]), Number(tu.webglPos[1]), Number(tu.webglPos[2])]
        : aerospaceToWebgl(tu);
      this.scenarioObjects.targetUav = {
        webglPos: wp,
        forward: isValidVec3(tu.forward) ? [tu.forward[0], tu.forward[1], tu.forward[2]] : null,
        right: isValidVec3(tu.right) ? [tu.right[0], tu.right[1], tu.right[2]] : null,
        upVec: isValidVec3(tu.upVec) ? [tu.upVec[0], tu.upVec[1], tu.upVec[2]] : null,
        north: finiteOr(tu.north, -wp[2]),
        east: finiteOr(tu.east, wp[0]),
        up: finiteOr(tu.up, wp[1]),
        rollDeg: finiteOr(tu.rollDeg, 0),
        pitchDeg: finiteOr(tu.pitchDeg, 0),
        yawDeg: finiteOr(tu.yawDeg, 0),
        propRpm: Math.max(0, finiteOr(tu.propRpm, 5800)),
      };
    } else {
      this.scenarioObjects.targetUav = null;
    }

    const li = objects?.lockInfo;
    if (li && typeof li === 'object') {
      const hasDist = li.distanceM !== null && li.distanceM !== undefined && li.distanceM !== '' && Number.isFinite(Number(li.distanceM));
      const hasSX = li.targetScreenX !== null && li.targetScreenX !== undefined && li.targetScreenX !== '' && Number.isFinite(Number(li.targetScreenX));
      const hasSY = li.targetScreenY !== null && li.targetScreenY !== undefined && li.targetScreenY !== '' && Number.isFinite(Number(li.targetScreenY));
      this.scenarioObjects.lockInfo = {
        active: Boolean(li.active),
        inBox: Boolean(li.inBox),
        progressS: Math.max(0, finiteOr(li.progressS, 0)),
        requiredS: Math.max(0.1, finiteOr(li.requiredS, 4.0)),
        distanceM: hasDist ? Math.max(0, Number(li.distanceM)) : null,
        locked: Boolean(li.locked),
        targetScreenX: hasSX ? Number(li.targetScreenX) : null,
        targetScreenY: hasSY ? Number(li.targetScreenY) : null,
      };
    } else {
      this.scenarioObjects.lockInfo = null;
    }
  }

  getCameraInfo() {
    return {
      mode: this.cameraMode,
      fovDeg: this._camState.fovDeg,
      distanceM: this._camState.distanceM,
    };
  }

  render(simState, dtSeconds = 1 / 60, uiOptions = {}) {
    if (this.disposed) return;

    if (this.cssWidth <= 0 || this.cssHeight <= 0) {
      if (!this.resize()) {
        return;
      }
    }

    const dt = clamp(Number(dtSeconds) || 0, 0, 0.1);
    const reviewMode = Boolean(uiOptions?.reviewMode);
    const hasSceneTime = Number.isFinite(uiOptions?.sceneTimeS);
    const resetTemporal = Boolean(uiOptions?.resetTemporal);
    let camDt = this._reducedMotion ? 0 : dt;
    if (hasSceneTime) {
      const st = Number(uiOptions.sceneTimeS);
      if (resetTemporal || this._lastSceneTimeS === null || Math.abs(st - this._lastSceneTimeS) > 0.25) {
        this._camState.initialized = false;
        this._csmDirtyAll = true;
        this._impactStart = null;
        for (let i = 0; i < this._fxSlots.length; i++) this._fxSlots[i].active = false;
        this._fxTrailTimer = 0;
        camDt = 0;
      }
      this._timeS = st;
      this._lastSceneTimeS = st;
    } else {
      if (resetTemporal) this.resetTemporalState();
      this._timeS += dt;
      this._lastSceneTimeS = null;
    }
    this._lastUiOptions = uiOptions || {};
    const impact = simState?.status?.impact;
    if (!impact) this._impactStart = null;
    else if (this._impactStart === null) this._impactStart = this._timeS;

    // Update camera state regardless of GL availability so getCameraInfo() stays accurate
    if (this.cameraMode === CAMERA_MODES.HANGAR && !hangarAvailable(simState)) this.setCameraMode(CAMERA_MODES.CHASE);
    if (!reviewMode && (this.cameraMode === CAMERA_MODES.ORBIT || this.cameraMode === CAMERA_MODES.FREE)) {
      this.setCameraMode(CAMERA_MODES.CHASE);
    }
    let reviewCamOpts = null;
    if (reviewMode) {
      const rcs = this._reviewCamOptsScratch;
      rcs.reviewMode = true;
      rcs.yawDeg = this._reviewCam.yawDeg;
      rcs.pitchDeg = this._reviewCam.pitchDeg;
      rcs.distanceM = this._reviewCam.distanceM;
      rcs.offsetEast = this._reviewCam.offsetEast;
      rcs.offsetUp = this._reviewCam.offsetUp;
      rcs.offsetNorth = this._reviewCam.offsetNorth;
      rcs.fovDeg = this._reviewCam.fovDeg;
      reviewCamOpts = rcs;
    }
    let terrainCamOpts = null;
    if (this.mapId === 'rte_kulliyesi' && this._rteMeta) {
      this._terrainCamOptsScratch.takeoffPad = this._rteTakeoffPad;
      terrainCamOpts = this._terrainCamOptsScratch;
    }
    computeCameraPose(this.cameraMode, simState, this._camState, camDt, this._camState, this._geom.wingspanM, this.hangarAzimuthDeg, reviewCamOpts, terrainCamOpts, uiOptions?.closeFollow === true);

    if (!this.glAvailable || !this.gl) {
      this._drawDiagnosticOverlay();
      return;
    }

    const gl = this.gl;
    const aspect = this.cssWidth / Math.max(1, this.cssHeight);
    const mapCfg = Object.hasOwn(AIRFIELD_MAPS, this.mapId) ? AIRFIELD_MAPS[this.mapId] : AIRFIELD_MAPS.classic;
    const isRteMap = mapCfg.mapStyle === 4;
    const rteTod = isRteMap ? (RTE_TIME_OF_DAY_PRESETS[this._rteTimeOfDay] || RTE_TIME_OF_DAY_PRESETS.noon) : null;
    const activeSun = rteTod ? rteTod.sunDir : mapCfg.sunDir;
    const activeFog = rteTod ? rteTod.fogColor : mapCfg.fogColor;
    this._vSunDir[0] = activeSun[0]; this._vSunDir[1] = activeSun[1]; this._vSunDir[2] = activeSun[2];
    this._vFogColor[0] = activeFog[0]; this._vFogColor[1] = activeFog[1]; this._vFogColor[2] = activeFog[2];
    gl.clearColor(this._vFogColor[0], this._vFogColor[1], this._vFogColor[2], 1.0);

    const vel = simState?.velocity;
    const rawTas = Number(vel?.airspeedMs);
    const tas = Number.isFinite(rawTas) ? clamp(rawTas, 0, 120) : 0;
    const rawStallProx = Number(vel?.stallProximity);
    const stallProx = Number.isFinite(rawStallProx) ? clamp(rawStallProx, 0, 1) : 0;
    const onGroundFx = Boolean(simState?.status?.onGround);
    const isChaseOrFpv = this.cameraMode === CAMERA_MODES.CHASE || this.cameraMode === CAMERA_MODES.FPV;

    const speedFov = isChaseOrFpv ? clamp((tas - 22) * (3.6 / 23), 0, 3.8) : 0;
    const effFovDeg = clamp((Number.isFinite(this._camState.fovDeg) ? this._camState.fovDeg : 54) + speedFov, 8, 78);

    this._camEyeScratch[0] = this._camState.eye[0];
    this._camEyeScratch[1] = this._camState.eye[1];
    this._camEyeScratch[2] = this._camState.eye[2];
    this._camTargetScratch[0] = this._camState.target[0];
    this._camTargetScratch[1] = this._camState.target[1];
    this._camTargetScratch[2] = this._camState.target[2];

    if (isChaseOrFpv && !impact && !this._reducedMotion && !reviewMode && tas > 2) {
      let shakeX = 0;
      let shakeY = 0;
      if (onGroundFx) {
        const rollAmp = 0.010 * clamp((tas - 2) / 18, 0, 1);
        shakeY = rollAmp * (Math.sin(this._timeS * 145) + 0.5 * Math.sin(this._timeS * 231));
      } else if (stallProx > 0.55) {
        const stAmp = 0.020 * clamp((stallProx - 0.55) / 0.45, 0, 1) * clamp(tas / 16, 0, 1);
        shakeY = stAmp * Math.sin(this._timeS * 62);
        shakeX = stAmp * 0.65 * Math.cos(this._timeS * 89);
      }
      if (shakeX !== 0 || shakeY !== 0) {
        const tgtFactor = this.cameraMode === CAMERA_MODES.FPV ? 1.0 : 0.35;
        this._camEyeScratch[0] += shakeX;
        this._camEyeScratch[1] += shakeY;
        this._camTargetScratch[0] += shakeX * tgtFactor;
        this._camTargetScratch[1] += shakeY * tgtFactor;
      }
    }

    if (this._debugCamera) {
      this._camEyeScratch[0] = this._debugCamera.eye[0];
      this._camEyeScratch[1] = this._debugCamera.eye[1];
      this._camEyeScratch[2] = this._debugCamera.eye[2];
      this._camTargetScratch[0] = this._debugCamera.target[0];
      this._camTargetScratch[1] = this._debugCamera.target[1];
      this._camTargetScratch[2] = this._debugCamera.target[2];
      this._camFovRad = this._debugCamera.fovDeg * DEG2RAD;
    } else {
      this._camFovRad = effFovDeg * DEG2RAD;
    }
    this._camAspect = aspect;
    const activeCamUp = this._debugCamera ? DEBUG_CAM_UP : this._camState.up;
    const depthProfile = computeCameraDepthProfile(this.mapId, this._camState.near, this._camState.far);
    this._effNear = depthProfile.near;
    this._effFar = depthProfile.far;
    mat4Perspective(this._camFovRad, aspect, this._effNear, this._effFar, this._mProj);
    mat4LookAt(this._camEyeScratch, this._camTargetScratch, activeCamUp, this._mView);
    mat4Multiply(this._mProj, this._mView, this._mViewProj);
    extractFrustumPlanes(this._mViewProj, this._camFrustumPlanes);
    const nowMs = globalThis.performance?.now?.() || Date.now();
    if (this._perfStats.lastNowMs > 0) {
      const fms = clamp(nowMs - this._perfStats.lastNowMs, 0.1, 500);
      this._perfStats.frameMs = this._perfStats.frameMs > 0 ? lerp(this._perfStats.frameMs, fms, 0.18) : fms;
      this._perfStats.fps = this._perfStats.frameMs > 0 ? (1000 / this._perfStats.frameMs) : 0;
    }
    this._perfStats.lastNowMs = nowMs;
    this._perfStats.drawCalls = 0;
    this._perfStats.triangles = 0;
    this._perfStats.visibleChunks = 0;
    this._perfStats.totalChunks = isRteMap ? this._rteTerrainChunks.length : 1;
    this._perfStats.lod0Chunks = 0;
    this._perfStats.lod1Chunks = 0;
    this._perfStats.lod2Chunks = 0;
    this._perfStats.visibleInstances = 0;
    this._perfStats.culledInstances = 0;
    this._perfStats.instanceUploadBytes = 0;
    this._perfStats.culledBatches = 0;
    this._perfStats.shadowCulled = 0;

    this._vCamPos[0] = this._camEyeScratch[0];
    this._vCamPos[1] = this._camEyeScratch[1];
    this._vCamPos[2] = this._camEyeScratch[2];
    const cfx = this._camTargetScratch[0] - this._camEyeScratch[0];
    const cfy = this._camTargetScratch[1] - this._camEyeScratch[1];
    const cfz = this._camTargetScratch[2] - this._camEyeScratch[2];
    const cfl = Math.hypot(cfx, cfy, cfz) || 1;
    this._vCamForward[0] = cfx / cfl;
    this._vCamForward[1] = cfy / cfl;
    this._vCamForward[2] = cfz / cfl;

    const useModernLighting = Boolean(this.graphicsQuality === 'advanced' && mapCfg.modernShading > 0.5);
    const effTexEnabled = (useModernLighting && this._textureEnabled) ? 1.0 : 0.0;
    const effShadowsEnabled = (useModernLighting && this._shadowsEnabled) ? 1.0 : 0.0;
    const effPbrEnabled = (useModernLighting && this._pbrNormalEnabled) ? 1.0 : 0.0;
    const effSssEnabled = (useModernLighting && this._sssEnabled) ? 1.0 : 0.0;
    const weatherCfg = Object.hasOwn(VISUAL_WEATHER_PRESETS, this._visualEnv.weather)
      ? VISUAL_WEATHER_PRESETS[this._visualEnv.weather]
      : VISUAL_WEATHER_PRESETS.clear;
    const effCloudCover = useModernLighting ? weatherCfg.cloudCover : 0.0;
    const effWetness = useModernLighting ? clamp(this._visualEnv.wetness, 0, 1) : 0.0;
    const effDusk = useModernLighting ? Math.max(weatherCfg.dusk, rteTod ? rteTod.dusk : 0.0) : 0.0;
    const effNight = useModernLighting ? Math.max(weatherCfg.night, rteTod ? rteTod.night : 0.0) : 0.0;
    this._effDuskFrame = effDusk;
    this._effNightFrame = effNight;
    const effDiag = useModernLighting ? (DIAGNOSTIC_MODES[this._diagMode] ?? 0) : 0;
    if (useModernLighting && (effDusk > 0.01 || effNight > 0.01)) {
      const duskFog = [0.68, 0.44, 0.34];
      const nightFog = [0.06, 0.09, 0.16];
      this._vFogColor[0] = lerp(lerp(this._vFogColor[0], duskFog[0], effDusk), nightFog[0], effNight);
      this._vFogColor[1] = lerp(lerp(this._vFogColor[1], duskFog[1], effDusk), nightFog[1], effNight);
      this._vFogColor[2] = lerp(lerp(this._vFogColor[2], duskFog[2], effDusk), nightFog[2], effNight);
      gl.clearColor(this._vFogColor[0], this._vFogColor[1], this._vFogColor[2], 1.0);
    }
    // Advance prop spin once per frame BEFORE shadow pass so shadow blades match lit blades
    const propRpmFrame = Math.max(0, finiteOr(simState?.surfaces?.propRpm, 0));
    const rawRpmLFrame = simState?.propulsion?.rotorRpmL;
    const rawRpmRFrame = simState?.propulsion?.rotorRpmR;
    const hasSplitFrame = (Number.isFinite(rawRpmLFrame) && rawRpmLFrame > 0) || (Number.isFinite(rawRpmRFrame) && rawRpmRFrame > 0);
    const rpmLFrame = hasSplitFrame ? Math.max(0, finiteOr(rawRpmLFrame, 0)) : propRpmFrame;
    const rpmRFrame = hasSplitFrame ? Math.max(0, finiteOr(rawRpmRFrame, 0)) : propRpmFrame;
    const spinRateFrame = rpm => Math.min((rpm / 60) * Math.PI * 2, 34.0);
    if (hasSceneTime) {
      this._propAngleL = (spinRateFrame(rpmLFrame) * this._timeS) % (Math.PI * 2);
      this._propAngleR = (spinRateFrame(rpmRFrame) * this._timeS) % (Math.PI * 2);
    } else {
      this._propAngleL = (this._propAngleL + spinRateFrame(rpmLFrame) * dt) % (Math.PI * 2);
      this._propAngleR = (this._propAngleR + spinRateFrame(rpmRFrame) * dt) % (Math.PI * 2);
    }
    this._propAngleRad = this._propAngleL;

    const useShadowMap = Boolean(this._hasShadowFbo && useModernLighting && this._shadowsEnabled);
    if (useShadowMap) {
      this._renderShadowPass(gl, simState, mapCfg, impact);
    } else {
      this._csmLightViewProjFlat.fill(0);
    }
    const tex0 = typeof gl.TEXTURE0 === 'number' ? gl.TEXTURE0 : 0x84C0;
    // Ensure units 0/1/2 never hold an active FBO attachment from a previous frame before reflection/scene passes
    gl.activeTexture(tex0); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.activeTexture(tex0 + 2); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.activeTexture(tex0 + 1);
    if (this._shadowTexIsArray || useShadowMap) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this._shadowFallbackTex);
    }
    gl.activeTexture(tex0);

    const waterHeight = mapCfg.mapStyle === 3 ? 0.05 : this._planarReflConfig.waterHeight;
    const pondActive = Boolean(useModernLighting && (mapCfg.mapStyle === 1 || mapCfg.mapStyle === 2) && this._pondEnabled);
    const hasWaterInMap = Boolean(useModernLighting && (pondActive || mapCfg.mapStyle === 3));
    const effCausticsEnabled = (hasWaterInMap && this._causticsEnabled) ? 1.0 : 0.0;
    const effVolFogEnabled = (useModernLighting && this._volFogEnabled) ? 1.0 : 0.0;
    const useHdrPipeline = Boolean(useModernLighting && effDiag <= 1 && this._hasHdrFbos && this._progHdrComposite);
    const hdrOutputVal = useHdrPipeline ? 1.0 : 0.0;
    const usePostVolFog = Boolean(
      useHdrPipeline &&
      effDiag === 0 &&
      effVolFogEnabled > 0.5 &&
      this._volFogFbo &&
      this._volFogTex &&
      this._progVolFog &&
      this._progBlitFog &&
      !(hasWaterInMap && !this._planarReflectionEnabled)
    );
    const effVolFogInlineVal = (usePostVolFog || effDiag > 0) ? 0.0 : effVolFogEnabled;
    const waterMapMode = !hasWaterInMap ? 0.0 : (mapCfg.mapStyle === 3 ? 2.0 : 1.0);
    this._updateWakeTrail(simState, resetTemporal);

    // Optional high-intensity flare emitter + flickering orange dynamic PointLight (default OFF)
    const flareActive = Boolean(useModernLighting && this._flareTestEnabled && !impact && simState?.pose && this._progFlare && this._meshFlarePlume);
    if (flareActive) {
      buildAircraftBasisMatrix(simState.pose, this._mTmpA);
      const lx = 0.0, ly = -0.09, lz = 0.08;
      const ex = this._mTmpA[0] * lx + this._mTmpA[4] * ly + this._mTmpA[8] * lz + this._mTmpA[12];
      const ez = this._mTmpA[2] * lx + this._mTmpA[6] * ly + this._mTmpA[10] * lz + this._mTmpA[14];
      const flareGroundY = this.getTerrainHeight(ex, ez);
      const ey = Math.max(flareGroundY + 0.24, this._mTmpA[1] * lx + this._mTmpA[5] * ly + this._mTmpA[9] * lz + this._mTmpA[13]);
      const fx = this._mTmpA[8] * 0.72;
      const fy = this._mTmpA[9] * 0.72 + 0.68;
      const fz = this._mTmpA[10] * 0.72;
      const fl = Math.hypot(fx, fy, fz) || 1.0;
      this._flareEmitPosScratch[0] = ex; this._flareEmitPosScratch[1] = ey; this._flareEmitPosScratch[2] = ez;
      this._flareEmitDirScratch[0] = fx / fl; this._flareEmitDirScratch[1] = fy / fl; this._flareEmitDirScratch[2] = fz / fl;
      const pl = computeFlarePointLight(this._flareEmitPosScratch, this._flareEmitDirScratch, this._timeS, true, flareGroundY);
      this._pointLightPosScratch[0] = pl.pos[0]; this._pointLightPosScratch[1] = pl.pos[1]; this._pointLightPosScratch[2] = pl.pos[2];
      this._pointLightColScratch[0] = pl.color[0]; this._pointLightColScratch[1] = pl.color[1]; this._pointLightColScratch[2] = pl.color[2];
    } else {
      this._pointLightColScratch[0] = 0; this._pointLightColScratch[1] = 0; this._pointLightColScratch[2] = 0;
    }
    const waterVisible = pondActive
      ? aabbIntersectsFrustum(POND_BOUNDS_MIN, POND_BOUNDS_MAX, this._camFrustumPlanes)
      : (mapCfg.mapStyle === 3 ? aabbIntersectsFrustum(MARMARA_SEA_BOUNDS_MIN, MARMARA_SEA_BOUNDS_MAX, this._camFrustumPlanes) : false);
    const usePlanarRefl = Boolean(
      hasWaterInMap &&
      waterVisible &&
      this._planarReflectionEnabled &&
      this._hasWaterFbos &&
      this._camEyeScratch[1] > waterHeight + 0.05
    );
    const targetFbo = useHdrPipeline ? this._hdrSceneFbo : null;
    const po = this._passOptsScratch;
    po.useModernLighting = useModernLighting;
    po.useShadowMap = useShadowMap;
    po.effTexEnabled = effTexEnabled;
    po.effShadowsEnabled = effShadowsEnabled;
    po.effPbrEnabled = effPbrEnabled;
    po.effSssEnabled = effSssEnabled;
    po.effCausticsEnabled = effCausticsEnabled;
    po.effVolFogEnabled = effVolFogEnabled;
    po.effVolFogInline = effVolFogInlineVal;
    po.hdrOutput = hdrOutputVal;
    po.hasWaterInMap = hasWaterInMap;
    po.waterHeight = waterHeight;
    po.waterMapMode = waterMapMode;
    po.effWetness = effWetness;
    po.effCloudCover = effCloudCover;
    po.effDusk = effDusk;
    po.effNight = effNight;
    po.effDiag = effDiag;
    po.pondActive = pondActive;
    po.tex0 = tex0;

    if (usePlanarRefl) {
      if (this._sceneFboWidth !== this.webglCanvas.width || this._sceneFboHeight !== this.webglCanvas.height) {
        this._initWaterFbos(gl, this.webglCanvas.width, this.webglCanvas.height);
      }
      // Mirror camera across y = waterHeight (inverted pitch)
      const reflCam = computePlanarReflectionCamera(this._camEyeScratch, this._camTargetScratch, activeCamUp, waterHeight);
      mat4LookAt(reflCam.eye, reflCam.target, reflCam.up, this._mReflView);
      mat4Multiply(this._mProj, this._mReflView, this._mReflViewProj);
      this._vReflCamPos[0] = reflCam.eye[0];
      this._vReflCamPos[1] = reflCam.eye[1];
      this._vReflCamPos[2] = reflCam.eye[2];
      this._vShadowCamPos[0] = this._camEyeScratch[0];
      this._vShadowCamPos[1] = this._camEyeScratch[1];
      this._vShadowCamPos[2] = this._camEyeScratch[2];
      this._vClipPlane[0] = 0; this._vClipPlane[1] = 1; this._vClipPlane[2] = 0; this._vClipPlane[3] = -waterHeight + (mapCfg.mapStyle === 3 ? 0.06 : 0.03);

      // Pass A: Planar reflection FBO (RGBA16F, linear HDR when useHdrPipeline)
      gl.activeTexture(tex0); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
      gl.activeTexture(tex0 + 1);
      if (this._shadowTexIsArray || useShadowMap) {
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
      }
      gl.activeTexture(tex0 + 2); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
      gl.activeTexture(tex0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._reflFbo);
      gl.viewport(0, 0, this._reflWidth, this._reflHeight);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      po.effVolFogInline = 0.0;
      po.viewProj = this._mReflViewProj;
      po.camPos = this._vReflCamPos;
      po.camEye = reflCam.eye;
      po.shadowCamPos = this._vShadowCamPos;
      po.clipPlane = this._vClipPlane;
      po.planarWaterActive = true;
      po.isReflectionPass = true;
      this._renderOpaqueWorld(gl, simState, mapCfg, impact, po);

      // Pass B: Main opaque scene FBO (RGBA16F color + depth for refraction & Beer-Lambert absorption)
      this._vClipPlane[0] = 0; this._vClipPlane[1] = 0; this._vClipPlane[2] = 0; this._vClipPlane[3] = 1;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._sceneFbo);
      gl.viewport(0, 0, this._sceneFboWidth, this._sceneFboHeight);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      po.effVolFogInline = effVolFogInlineVal;
      po.viewProj = this._mViewProj;
      po.camPos = this._vCamPos;
      po.camEye = this._camEyeScratch;
      po.shadowCamPos = this._vCamPos;
      po.clipPlane = this._vClipPlane;
      po.planarWaterActive = true;
      po.isReflectionPass = false;
      this._renderOpaqueWorld(gl, simState, mapCfg, impact, po);

      // Pass C: Composite color + exact hardware depth onto targetFbo (_hdrSceneFbo or default framebuffer)
      if (typeof gl.bindFramebuffer === 'function') gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
      gl.viewport(0, 0, this.webglCanvas.width, this.webglCanvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this._progSceneBlit);
      gl.activeTexture(tex0); gl.bindTexture(gl.TEXTURE_2D, this._sceneColorTex);
      gl.activeTexture(tex0 + 1); gl.bindTexture(gl.TEXTURE_2D, this._sceneDepthTex);
      gl.depthFunc(gl.ALWAYS);
      gl.depthMask(true);
      gl.bindVertexArray(this._meshFullscreenTri.vao);
      gl.drawElements(gl.TRIANGLES, this._meshFullscreenTri.count, this._meshFullscreenTri.indexType, 0);
      this._perfStats.drawCalls++;
      gl.depthFunc(gl.LEQUAL);
      gl.activeTexture(tex0);

      // Pass D: Reflective + refractive water surface into targetFbo
      const wo = this._waterOptsScratch;
      wo.waterHeight = waterHeight;
      wo.useShadowMap = useShadowMap;
      wo.effShadowsEnabled = effShadowsEnabled;
      wo.effVolFogEnabled = effVolFogEnabled;
      wo.volFogInline = effVolFogInlineVal;
      wo.hdrOutput = hdrOutputVal;
      wo.effNight = effNight;
      wo.effCloudCover = effCloudCover;
      wo.effDiag = effDiag;
      wo.planarEnabled = true;
      wo.tex0 = tex0;
      this._drawWaterSurface(gl, mapCfg, wo);

      gl.activeTexture(tex0 + 1); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
      gl.activeTexture(tex0 + 3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._shadowFallbackTex);
      gl.activeTexture(tex0);
    } else {
      this._vClipPlane[0] = 0; this._vClipPlane[1] = 0; this._vClipPlane[2] = 0; this._vClipPlane[3] = 1;
      if (typeof gl.bindFramebuffer === 'function') gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
      gl.viewport(0, 0, this.webglCanvas.width, this.webglCanvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      po.viewProj = this._mViewProj;
      po.camPos = this._vCamPos;
      po.camEye = this._camEyeScratch;
      po.shadowCamPos = this._vCamPos;
      po.clipPlane = this._vClipPlane;
      po.planarWaterActive = false;
      po.isReflectionPass = false;
      this._renderOpaqueWorld(gl, simState, mapCfg, impact, po);
      if (hasWaterInMap && mapCfg.mapStyle !== 3 && this._progWater) {
        const wo = this._waterOptsScratch;
        wo.waterHeight = waterHeight;
        wo.useShadowMap = useShadowMap;
        wo.effShadowsEnabled = effShadowsEnabled;
        wo.effVolFogEnabled = effVolFogEnabled;
        wo.volFogInline = effVolFogInlineVal;
        wo.hdrOutput = hdrOutputVal;
        wo.effNight = effNight;
        wo.effCloudCover = effCloudCover;
        wo.effDiag = effDiag;
        wo.planarEnabled = false;
        wo.tex0 = tex0;
        this._drawWaterSurface(gl, mapCfg, wo);
      }
    }

    // 6b. Single Quarter-Res Post-Opaque Volumetric Fog Pass (zero overdraw, bilateral tent upsample)
    if (usePostVolFog) {
      const vfo = this._volFogPassOptsScratch;
      vfo.useShadowMap = useShadowMap;
      vfo.effShadowsEnabled = effShadowsEnabled;
      vfo.effVolFogEnabled = effVolFogEnabled;
      vfo.effNight = effNight;
      vfo.effDusk = effDusk;
      vfo.waterHeight = waterHeight;
      vfo.tex0 = tex0;
      this._runHalfResVolFogPass(gl, mapCfg, vfo);
    }

    const targetUav = this.scenarioObjects.targetUav;

    // 7. Atmospheric Effects, Scenario Gates, Crash Effect & Optional HDR Flare Plume
    this._prepareMainProgramPostOpaque(gl, useShadowMap, tex0);
    this._stepAndRenderEffects(gl, simState, dt, useModernLighting);
    this._renderScenarioObjects(gl);
    if (impact) this._drawCrashEffect(gl, impact, this._timeS - this._impactStart);
    if (flareActive) this._drawFlarePlume(gl, hdrOutputVal);

    // 8. HDR Bloom Mip Chain & Final Tone-Map/Gamma Composite (strictly BEFORE 2D HUD)
    if (useHdrPipeline) {
      this._runBloomAndComposite(gl, tex0);
    }

    // 9. Canvas2D HUD Overlay
    let hudUiOpts = uiOptions;
    if (this.mapId === 'rte_kulliyesi' && this._rteTakeoffPad) {
      const padSrc = this._rteTakeoffPad;
      const padDst = this._hudTakeoffPadScratch;
      padDst.x = padSrc.x;
      padDst.z = padSrc.z;
      padDst.headingDeg = padSrc.headingDeg;
      padDst.widthM = padSrc.widthM;
      padDst.lengthM = padSrc.lengthM;
      padDst.y = Number.isFinite(padSrc.y) ? padSrc.y : this.getTerrainHeight(padSrc.x, padSrc.z);
      const ho = this._hudUiOptsScratch;
      ho.scenarioId = uiOptions?.scenarioId;
      ho.showStallOverlay = uiOptions?.showStallOverlay;
      ho.reviewMode = uiOptions?.reviewMode;
      ho.sceneTimeS = uiOptions?.sceneTimeS;
      ho.resetTemporal = uiOptions?.resetTemporal;
      ho.takeoffPad = padDst;
      hudUiOpts = ho;
    }
    const hudModel = computeHudTelemetryModel(
      simState,
      this.scenarioObjects,
      this._camState,
      hudUiOpts,
      this._hudModel
    );

    let lockInfoInput = this.scenarioObjects.lockInfo;
    let lockModel = null;
    if (lockInfoInput && lockInfoInput.active) {
      if (lockInfoInput.distanceM === null && targetUav) {
        const pPos = isFiniteVec3(simState?.pose?.webglPos)
          ? simState.pose.webglPos
          : aerospaceToWebgl(simState?.pose);
        const tPos = targetUav.webglPos;
        const dist = Math.hypot(tPos[0] - pPos[0], tPos[1] - pPos[1], tPos[2] - pPos[2]);
        lockInfoInput = { ...lockInfoInput, distanceM: dist };
      }
      lockModel = computeLockHudModel(
        lockInfoInput,
        targetUav,
        this._mViewProj,
        this.cssWidth,
        this.cssHeight
      );
    }
    this._drawHudOverlay(hudModel, lockModel);
    if (impact && this.hudCtx) {
      const ctx = this.hudCtx, w = this.cssWidth, h = this.cssHeight;
      ctx.save();
      if (this.cameraMode === CAMERA_MODES.FPV) {
        const flash = Math.max(0, 1 - (this._timeS - this._impactStart) / 0.28);
        ctx.fillStyle = 'rgba(255,175,79,' + (flash * 0.55) + ')';
        ctx.fillRect(0, 0, w, h);
      }
      ctx.fillStyle = 'rgba(49,16,15,0.92)';
      ctx.fillRect(0, h * 0.66, w, 34);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffe5cd';
      ctx.font = 'bold 15px sans-serif';
      ctx.fillText(simState.status.crashReason + ' · Uçuşu Sıfırla', w / 2, h * 0.66 + 22, w - 12);
      ctx.restore();
    }
  }

  _spawnFx(kind, x, y, z, vx, vy, vz, maxAge, size) {
    const s = this._fxSlots[this._fxCursor];
    this._fxCursor = (this._fxCursor + 1) % this._fxMax;
    s.active = true;
    s.kind = kind;
    s.x = x; s.y = y; s.z = z;
    s.vx = vx; s.vy = vy; s.vz = vz;
    s.age = 0;
    s.maxAge = maxAge;
    s.size = size;
  }

  _prepareMainProgramPostOpaque(gl, useShadowMap, tex0) {
    gl.useProgram(this._progMain);
    if (this._uMain.runwayMaterial !== null && this._uMain.runwayMaterial !== undefined) {
      gl.uniform1f(this._uMain.runwayMaterial, 0.0);
    }
    if (this._uMain.materialKind !== null && this._uMain.materialKind !== undefined) {
      gl.uniform1f(this._uMain.materialKind, 0.0);
    }
    if (this._uMain.hasWater !== null && this._uMain.hasWater !== undefined) {
      gl.uniform1f(this._uMain.hasWater, 0.0);
    }
    if (this._uMain.clipPlane !== null && this._uMain.clipPlane !== undefined) {
      this._vClipPlane[0] = 0; this._vClipPlane[1] = 0; this._vClipPlane[2] = 0; this._vClipPlane[3] = 1;
      gl.uniform4fv(this._uMain.clipPlane, this._vClipPlane);
    }
    gl.activeTexture(tex0 + 1);
    if (this._shadowTexIsArray || useShadowMap) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this._shadowFallbackTex);
    }
    gl.activeTexture(tex0);
  }

  _stepAndRenderEffects(gl, simState, dt, useModernLighting) {
    const onGround = Boolean(simState?.status?.onGround);
    const prevGround = this._wasOnGroundFx;
    this._wasOnGroundFx = onGround;

    if (!useModernLighting || !this._effectsMesh || !this._fxSmokeTex || typeof gl.bufferSubData !== 'function') {
      return;
    }

    const impact = Boolean(simState?.status?.impact || simState?.status?.crashed);
    const rawTas = Number(simState?.velocity?.airspeedMs);
    const tas = Number.isFinite(rawTas) ? clamp(rawTas, 0, 120) : 0;
    const rawAoa = Number(simState?.velocity?.aoaDeg);
    const aoa = Number.isFinite(rawAoa) ? Math.abs(rawAoa) : 0;
    const rawLoadG = Number(simState?.velocity?.gForce ?? simState?.velocity?.loadFactorG);
    const loadG = Number.isFinite(rawLoadG) ? Math.abs(rawLoadG) : 1;
    const rawStall = Number(simState?.velocity?.stallProximity);
    const stallProx = Number.isFinite(rawStall) ? clamp(rawStall, 0, 1) : 0;

    if (simState?.pose) {
      buildAircraftBasisMatrix(simState.pose, this._mTmpA);
      const px = this._mTmpA[12], py = this._mTmpA[13], pz = this._mTmpA[14];
      if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
        if (!prevGround && onGround && !impact && tas > 6) {
          const count = 6;
          for (let i = 0; i < count; i++) {
            const ang = (i / count) * Math.PI * 2;
            const dx = px + 0.16 * Math.cos(ang);
            const dz = pz + 0.16 * Math.sin(ang);
            const dustGroundY = this.getTerrainHeight(dx, dz);
            this._spawnFx(1, dx, Math.max(dustGroundY + 0.08, py - 0.12), dz,
              0.75 * Math.cos(ang), 0.35 + (i % 3) * 0.12, 0.75 * Math.sin(ang), 0.65, 0.32);
          }
        }
        const highLoad = !onGround && !impact && tas > 20 && (aoa > 9.0 || loadG > 2.2 || stallProx > 0.62);
        this._fxTrailTimer += dt;
        if (highLoad && this._fxTrailTimer >= 0.035) {
          this._fxTrailTimer = 0;
          const halfSpan = this._geom.wingspanM * 0.5;
          const mountY = this._geom.wingMount === 'high' ? 0.040 : this._geom.wingMount === 'low' ? -0.032 : 0.0;
          const rx = this._mTmpA[0], ry = this._mTmpA[1], rz = this._mTmpA[2];
          const ux = this._mTmpA[4], uy = this._mTmpA[5], uz = this._mTmpA[6];
          this._spawnFx(0, px - rx * halfSpan + ux * mountY, py - ry * halfSpan + uy * mountY, pz - rz * halfSpan + uz * mountY,
            0, 0.08, 0, 0.42, 0.06);
          this._spawnFx(0, px + rx * halfSpan + ux * mountY, py + ry * halfSpan + uy * mountY, pz + rz * halfSpan + uz * mountY,
            0, 0.08, 0, 0.42, 0.06);
        } else if (!highLoad) {
          this._fxTrailTimer = 0;
        }
      }
    }

    const crx = this._mView[0], cry = this._mView[4], crz = this._mView[8];
    const cux = this._mView[1], cuy = this._mView[5], cuz = this._mView[9];
    let activeCount = 0;
    let o = 0;
    const verts = this._fxVerts;

    for (let i = 0; i < this._fxMax; i++) {
      const s = this._fxSlots[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.maxAge) {
        s.active = false;
        continue;
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      const frac = s.age / s.maxAge;
      const rad = s.size * (0.45 + 0.85 * Math.sin(Math.PI * frac));
      const r = s.kind === 1 ? 0.58 : 0.62;
      const g = s.kind === 1 ? 0.56 : 0.64;
      const b = s.kind === 1 ? 0.52 : 0.68;
      const dxR = crx * rad, dyR = cry * rad, dzR = crz * rad;
      const dxU = cux * rad, dyU = cuy * rad, dzU = cuz * rad;

      // v0 (-R, -U)
      verts[o++] = s.x - dxR - dxU; verts[o++] = s.y - dyR - dyU; verts[o++] = s.z - dzR - dzU;
      verts[o++] = 0; verts[o++] = 1; verts[o++] = 0;
      verts[o++] = r; verts[o++] = g; verts[o++] = b;
      verts[o++] = 0; verts[o++] = 0;
      // v1 (+R, -U)
      verts[o++] = s.x + dxR - dxU; verts[o++] = s.y + dyR - dyU; verts[o++] = s.z + dzR - dzU;
      verts[o++] = 0; verts[o++] = 1; verts[o++] = 0;
      verts[o++] = r; verts[o++] = g; verts[o++] = b;
      verts[o++] = 1; verts[o++] = 0;
      // v2 (+R, +U)
      verts[o++] = s.x + dxR + dxU; verts[o++] = s.y + dyR + dyU; verts[o++] = s.z + dzR + dzU;
      verts[o++] = 0; verts[o++] = 1; verts[o++] = 0;
      verts[o++] = r; verts[o++] = g; verts[o++] = b;
      verts[o++] = 1; verts[o++] = 1;
      // v3 (-R, +U)
      verts[o++] = s.x - dxR + dxU; verts[o++] = s.y - dyR + dyU; verts[o++] = s.z - dzR + dzU;
      verts[o++] = 0; verts[o++] = 1; verts[o++] = 0;
      verts[o++] = r; verts[o++] = g; verts[o++] = b;
      verts[o++] = 0; verts[o++] = 1;

      activeCount++;
    }

    if (activeCount === 0) return;

    const tex0 = typeof gl.TEXTURE0 === 'number' ? gl.TEXTURE0 : 0x84C0;
    gl.useProgram(this._progMain);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.activeTexture(tex0);
    gl.bindTexture(gl.TEXTURE_2D, this._fxSmokeTex);
    gl.uniform1i(this._uMain.tex, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._effectsMesh.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts.subarray(0, activeCount * 44));
    mat4Identity(this._mModel);
    this._tintScratch[0] = 1; this._tintScratch[1] = 1; this._tintScratch[2] = 1; this._tintScratch[3] = 0.20;
    this._effectsMesh.meshView.count = activeCount * 6;
    this._drawMainMesh(gl, this._effectsMesh.meshView, this._mModel, this._tintScratch, ZERO_EMISSIVE, 2, 0.0, true, 0.0);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  _drawCrashEffect(gl, impact, age) {
    if (age >= 1.6) return;
    gl.useProgram(this._progMain);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    const heat = Math.max(0, 1 - age / 0.65);
    const size = 0.28 + 1.1 * (1 - Math.exp(-5 * age));
    const tint = [0.24 + 0.76 * heat, 0.23 + 0.40 * heat, 0.22 - 0.14 * heat, 1 - age / 1.6];
    const glow = [1.5 * heat, 0.45 * heat, 0.05 * heat];
    for (let puff = 0; puff < 7; puff++) {
      const angle = puff * 2.39996;
      const spread = size * Math.sqrt(puff / 6);
      mat4Identity(this._mModel);
      mat4Translate(this._mModel, [impact.east + spread * Math.cos(angle),
        impact.up + age * (1.3 + puff * 0.16), -impact.north + spread * Math.sin(angle)], this._mModel);
      mat4Scale(this._mModel, [size, size * 0.85, size], this._mModel);
      this._drawMainMesh(gl, this._meshImpact, this._mModel, tint, glow, 3, 0, false);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  _drawTreeRanges(gl, mesh, planes) {
    const stats = this._perfStats;
    const bytes = mesh.indexType === gl.UNSIGNED_INT ? 4 : 2;
    let start = -1, prev = 0;
    for (const range of mesh.treeRanges) {
      if (aabbIntersectsFrustum(range.min, range.max, planes)) {
        if (start < 0) start = prev;
      } else if (start >= 0) {
        gl.drawElements(gl.TRIANGLES, prev - start, mesh.indexType, start * bytes);
        stats.triangles += (prev - start) / 3;
        stats.drawCalls++;
        start = -1;
      }
      prev = range.end;
    }
    if (start >= 0) {
      gl.drawElements(gl.TRIANGLES, prev - start, mesh.indexType, start * bytes);
      stats.triangles += (prev - start) / 3;
      stats.drawCalls++;
    }
  }

  _drawDepthMesh(gl, mesh, modelMat) {
    if (mesh.localBounds && !transformedBoxVisible(mesh.localBounds, modelMat, this._csmFrustumPlanes)) {
      this._perfStats.shadowCulled++;
      return;
    }
    gl.uniformMatrix4fv(this._uDepth.depthModel, false, modelMat);
    gl.bindVertexArray(mesh.vao);
    if (mesh.treeRanges) return this._drawTreeRanges(gl, mesh, this._csmFrustumPlanes);
    gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0);
    this._perfStats.drawCalls++;
    this._perfStats.triangles += Math.floor((mesh.count || 0) / 3);
  }

  _drawAircraftGeometry(gl, simState, impact, useModernLighting, isDepthPass, targetUav, tex0 = 0x84C0, isReflectionPass = false) {
    const drawPart = (mesh, mat, tint, emis, sp, ss, useTex, fres = 0.08, matKind = 0.0) => {
      if (isDepthPass) this._drawDepthMesh(gl, mesh, mat);
      else this._drawMainMesh(gl, mesh, mat, tint, emis, sp, ss, useTex, fres, matKind);
    };
    const propRpm = Math.max(0, finiteOr(simState?.surfaces?.propRpm, 0));
    const rawRpmL = simState?.propulsion?.rotorRpmL;
    const rawRpmR = simState?.propulsion?.rotorRpmR;
    const hasSplitRpm = (Number.isFinite(rawRpmL) && rawRpmL > 0) || (Number.isFinite(rawRpmR) && rawRpmR > 0);
    const rpmL = hasSplitRpm ? Math.max(0, finiteOr(rawRpmL, 0)) : propRpm;
    const rpmR = hasSplitRpm ? Math.max(0, finiteOr(rawRpmR, 0)) : propRpm;

    if (!impact && (isDepthPass || isReflectionPass || this.cameraMode !== CAMERA_MODES.FPV)) {
      if (!isDepthPass) gl.useProgram(this._progMain);
      buildAircraftBasisMatrix(simState?.pose, this._mModel);

      const g = this._geom;
      const spanScale = g.spanScale;
      const chordScale = g.chordScale;
      const dihedralDeg = g.vTailDihedralDeg;
      const tailType = simState?.aero?.tailType || g.tailType || 'v_tail';
      const motorLayout = simState?.propulsion?.motorLayout || g.motorLayout || 'twin_wing';
      const wingMount = simState?.aero?.wingMount || g.wingMount || 'mid';
      const mountY = wingMount === 'high' ? 0.040 : wingMount === 'low' ? -0.032 : 0.0;
      const propScale = g.propScale || 1.0;
      const visualModel = g.visualModel || 'classic';
      const isV2 = visualModel === 'supernova_v2';
      const isV3 = visualModel === 'supernova_v3';

      const meshFuselage = isV2 ? this._meshAircraftFuselageV2 : isV3 ? this._meshAircraftFuselageV3 : this._meshAircraftFuselage;
      const meshCanopy = isV2 ? this._meshAircraftCanopyV2 : isV3 ? this._meshAircraftCanopyV3 : this._meshAircraftCanopy;
      const meshWingCenter = isV2 ? this._meshAircraftWingCenterV2 : isV3 ? this._meshAircraftWingCenterV3 : this._meshAircraftWingCenter;
      const meshWingL = isV2 ? this._meshAircraftWingLV2 : isV3 ? this._meshAircraftWingLV3 : this._meshAircraftWingL;
      const meshWingR = isV2 ? this._meshAircraftWingRV2 : isV3 ? this._meshAircraftWingRV3 : this._meshAircraftWingR;
      const meshAileron = isV2 ? this._meshAileronV2 : isV3 ? this._meshAileronV3 : this._meshAileron;
      const meshVTailFinL = isV2 ? this._meshVTailFinLV2 : isV3 ? this._meshVTailFinLV3 : this._meshVTailFinL;
      const meshVTailFinR = isV2 ? this._meshVTailFinRV2 : isV3 ? this._meshVTailFinRV3 : this._meshVTailFinR;
      const meshTaileronL = isV2 ? this._meshTaileronLV2 : isV3 ? this._meshTaileronLV3 : this._meshTaileronL;
      const meshTaileronR = isV2 ? this._meshTaileronRV2 : isV3 ? this._meshTaileronRV3 : this._meshTaileronR;
      const meshNacelle = isV2 ? this._meshAircraftNacelleV2 : isV3 ? this._meshAircraftNacelleV3 : this._meshAircraftNacelle;
      const meshProp = (isV2 || isV3) ? this._meshPropBladesCarbon : this._meshPropBlades;

      const bodySpecPow = isV2 ? 72 : isV3 ? 26 : (useModernLighting ? 54 : 36);
      const bodySpecStr = isV2 ? 0.62 : isV3 ? 0.24 : (useModernLighting ? 0.45 : 0.30);
      const bodyFresnel = isV2 ? (useModernLighting ? 0.30 : 0.0) : isV3 ? (useModernLighting ? 0.08 : 0.0) : (useModernLighting ? 0.22 : 0.0);
      const wingSpecPow = isV2 ? 68 : isV3 ? 24 : 48;
      const wingSpecStr = isV2 ? 0.56 : isV3 ? 0.22 : 0.42;
      const bodyMatKind = isV2 ? 9.0 : isV3 ? 1.0 : (useModernLighting ? 1.0 : 0.0);

      drawPart(meshFuselage, this._mModel, WHITE_TINT, ZERO_EMISSIVE, bodySpecPow, bodySpecStr, false, bodyFresnel, bodyMatKind);
      drawPart(meshCanopy, this._mModel, WHITE_TINT, ZERO_EMISSIVE, isV3 ? 28 : (useModernLighting ? 128 : 48), isV3 ? 0.22 : (useModernLighting ? 1.15 : 0.40), false, isV3 ? 0.08 : (useModernLighting ? 0.88 : 0.0), isV3 ? 1.0 : 3.0);

      const dmg = simState?.damage;
      const wingLBroken = dmg?.wingL === 'broken';
      const wingRBroken = dmg?.wingR === 'broken';
      const wingLTint = wingLBroken ? BROKEN_WING_TINT : dmg?.wingL === 'scraped' ? SCRAPED_WING_TINT : WHITE_TINT;
      const wingRTint = wingRBroken ? BROKEN_WING_TINT : dmg?.wingR === 'scraped' ? SCRAPED_WING_TINT : WHITE_TINT;
      const sweepRad = clamp(simState?.aero?.wingSweepDeg ?? g.wingSweepDeg ?? 0, 0, 35) * DEG2RAD;
      const wingDihRad = clamp(simState?.aero?.wingDihedralDeg ?? g.wingDihedralDeg ?? 0, -5, 20) * DEG2RAD;
      const sweep = Math.tan(sweepRad) * Math.cos(wingDihRad);
      mat4Translate(this._mModel, [0, mountY, 0], this._mTmpA);
      mat4Scale(this._mTmpA, [1, 1, chordScale], this._mPart);
      drawPart(meshWingCenter, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false, 0.08, 8.0);

      mat4Translate(this._mModel, [0, mountY, 0], this._mWingL);
      mat4RotateZ(this._mWingL, -wingDihRad, this._mWingL);
      this._mPanelL.set(this._mWingL);
      if (sweep) for (let i = 0; i < 3; i++) this._mPanelL[i] += -sweep * this._mWingL[8 + i];
      mat4Scale(this._mPanelL, [wingLBroken ? spanScale * 0.42 : spanScale, 1, chordScale], this._mPart);
      drawPart(meshWingL, this._mPart, wingLTint, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false, 0.08, 8.0);

      mat4Translate(this._mModel, [0, mountY, 0], this._mWingR);
      mat4RotateZ(this._mWingR, wingDihRad, this._mWingR);
      this._mPanelR.set(this._mWingR);
      if (sweep) for (let i = 0; i < 3; i++) this._mPanelR[i] += sweep * this._mWingR[8 + i];
      mat4Scale(this._mPanelR, [wingRBroken ? spanScale * 0.42 : spanScale, 1, chordScale], this._mPart);
      drawPart(meshWingR, this._mPart, wingRTint, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false, 0.08, 8.0);

      const tailShiftZ = ((g.tailArmRatio || 1.0) - 1.0) * 0.24;
      const gearCollapsed = dmg?.gear === 'collapsed';
      if (!gearCollapsed) {
        if (g.gearType === 'tricycle') {
          drawPart(this._meshNoseGear, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 24, 0.3, false, 0.02, 2.0);
        } else if (g.gearType === 'taildragger') {
          mat4Translate(this._mModel, [0, -0.06, 0.50 + tailShiftZ], this._mTmpA);
          mat4Scale(this._mTmpA, [0.65, 0.65, 0.65], this._mPart);
          drawPart(this._meshGearWheel, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.3, false, 0.02, 2.0);
        }
        if (g.gearType !== 'belly_handlaunch') {
          const gearX = 0.22 * spanScale;
          const gearZ = g.gearType === 'taildragger' ? -0.14 : 0.12;
          mat4Translate(this._mModel, [-gearX, -0.14, gearZ], this._mPart);
          drawPart(this._meshGearWheel, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.3, false, 0.02, 2.0);
          mat4Translate(this._mModel, [gearX, -0.14, gearZ], this._mPart);
          drawPart(this._meshGearWheel, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.3, false, 0.02, 2.0);
        }
      }

      const tipX = 0.70 * spanScale;
      const tipZ = 0.015 * (chordScale - 1) + sweep * tipX;
      if (!isDepthPass) {
        if (!wingLBroken) {
          mat4Translate(this._mWingL, [-tipX, 0.028, tipZ], this._mPart);
          if (useModernLighting) {
            this._emissiveScratch[0] = 5.2; this._emissiveScratch[1] = 0.28; this._emissiveScratch[2] = 0.16;
          } else {
            this._emissiveScratch[0] = 0.85; this._emissiveScratch[1] = 0.08; this._emissiveScratch[2] = 0.08;
          }
          this._drawMainMesh(gl, this._meshNavLeft, this._mPart, WHITE_TINT, this._emissiveScratch, 24, 0.5, false);
        }
        if (!wingRBroken) {
          mat4Translate(this._mWingR, [tipX, 0.028, tipZ], this._mPart);
          if (useModernLighting) {
            this._emissiveScratch[0] = 0.22; this._emissiveScratch[1] = 4.8; this._emissiveScratch[2] = 0.55;
          } else {
            this._emissiveScratch[0] = 0.08; this._emissiveScratch[1] = 0.85; this._emissiveScratch[2] = 0.22;
          }
          this._drawMainMesh(gl, this._meshNavRight, this._mPart, WHITE_TINT, this._emissiveScratch, 24, 0.5, false);
        }
        if (useModernLighting && this._meshNavWhite) {
          // Tail / dorsal double-flash white strobe
          const strobe = computeAircraftStrobeIntensity(this._timeS);
          mat4Translate(this._mModel, [0, 0.082, 0.20], this._mPart);
          this._emissiveScratch[0] = 6.8 * strobe; this._emissiveScratch[1] = 6.4 * strobe; this._emissiveScratch[2] = 5.6 * strobe;
          if (strobe > 0.01) {
            this._drawMainMesh(gl, this._meshNavWhite, this._mPart, WHITE_TINT, this._emissiveScratch, 24, 0.5, false);
          }
          // Ventral red anti-collision beacon (pulsing)
          const anti = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(this._timeS * 5.2), 4.0);
          mat4Translate(this._mModel, [0, -0.068, 0.04], this._mPart);
          this._emissiveScratch[0] = 4.6 * anti; this._emissiveScratch[1] = 0.22 * anti; this._emissiveScratch[2] = 0.12 * anti;
          this._drawMainMesh(gl, this._meshNavLeft, this._mPart, WHITE_TINT, this._emissiveScratch, 24, 0.5, false);
          // Optional nose landing light
          if (this._landingLightEnabled) {
            mat4Translate(this._mModel, [0, -0.020, -0.49], this._mPart);
            this._emissiveScratch[0] = 5.8; this._emissiveScratch[1] = 5.1; this._emissiveScratch[2] = 3.8;
            this._drawMainMesh(gl, this._meshNavWhite, this._mPart, WHITE_TINT, this._emissiveScratch, 24, 0.5, false);
          }
        }
      }

      const angles = computeVTailSurfaceAnglesRad(simState?.surfaces);
      const flapRad = clamp(Number(simState?.surfaces?.flapPos ?? simState?.aero?.flapPos) || 0, 0, 1) * 0.65;

      if (!wingLBroken) {
        mat4Translate(this._mPanelL, [-0.465 * spanScale, 0.023, (isV3 ? 0.072 : 0.085) * chordScale], this._mPart);
        mat4RotateX(this._mPart, angles.leftAileronRad, this._mPart);
        mat4Scale(this._mPart, [spanScale, 1, chordScale], this._mPart);
        drawPart(meshAileron, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.0);
      }
      if (!wingRBroken) {
        mat4Translate(this._mPanelR, [0.465 * spanScale, 0.023, (isV3 ? 0.072 : 0.085) * chordScale], this._mPart);
        mat4RotateX(this._mPart, angles.rightAileronRad, this._mPart);
        mat4Scale(this._mPart, [spanScale, 1, chordScale], this._mPart);
        drawPart(meshAileron, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.0);
      }

      if (g.hasFlaps && tailType !== 'flying_wing') {
        mat4Translate(this._mPanelL, [-0.20 * spanScale, 0.015, 0.14 * chordScale], this._mPart);
        mat4RotateX(this._mPart, flapRad, this._mPart);
        mat4Scale(this._mPart, [spanScale, 1, chordScale], this._mPart);
        drawPart(this._meshFlap, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.0);

        mat4Translate(this._mPanelR, [0.20 * spanScale, 0.015, 0.14 * chordScale], this._mPart);
        mat4RotateX(this._mPart, flapRad, this._mPart);
        mat4Scale(this._mPart, [spanScale, 1, chordScale], this._mPart);
        drawPart(this._meshFlap, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.0);
      }

      const elevRad = angles.leftTaileronRad;
      const rudRad = -angles.rightTaileronRad;
      if (g.wingtipType === 'winglet' || g.wingtipType === 'endplate') {
        const wY = g.wingtipType === 'endplate' ? -0.025 : 0.022;
        const wMeshL = isV2 && g.wingtipType === 'winglet' ? this._meshWingletV2L : this._meshWinglet;
        const wMeshR = isV2 && g.wingtipType === 'winglet' ? this._meshWingletV2R : this._meshWinglet;
        if (!wingLBroken) {
          mat4Translate(this._mWingL, [-tipX, wY, tipZ + 0.02], this._mPart);
          drawPart(wMeshL, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false, 0.08, 8.0);
        }
        if (!wingRBroken) {
          mat4Translate(this._mWingR, [tipX, wY, tipZ + 0.02], this._mPart);
          drawPart(wMeshR, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false, 0.08, 8.0);
        }
      }

      if (tailType === 'v_tail') {
        const vTailZShift = tailShiftZ + (isV2 ? -0.22 : 0);
        getVTailHingeTransform('left', 0, dihedralDeg, this._mTmpA);
        mat4Translate(this._mModel, [0, 0, vTailZShift], this._mPart);
        mat4Multiply(this._mPart, this._mTmpA, this._mPart);
        drawPart(meshVTailFinL, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false, 0.08, 8.4);

        getVTailHingeTransform('right', 0, dihedralDeg, this._mTmpA);
        mat4Translate(this._mModel, [0, 0, vTailZShift], this._mPart);
        mat4Multiply(this._mPart, this._mTmpA, this._mPart);
        drawPart(meshVTailFinR, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false, 0.08, 8.4);

        getVTailHingeTransform('left', angles.leftTaileronRad, dihedralDeg, this._mTmpA);
        mat4Translate(this._mModel, [0, 0, vTailZShift], this._mPart);
        mat4Multiply(this._mPart, this._mTmpA, this._mPart);
        drawPart(meshTaileronL, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.4);

        getVTailHingeTransform('right', angles.rightTaileronRad, dihedralDeg, this._mTmpA);
        mat4Translate(this._mModel, [0, 0, vTailZShift], this._mPart);
        mat4Multiply(this._mPart, this._mTmpA, this._mPart);
        drawPart(meshTaileronR, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.4);
      } else if (tailType === 'inverted_v_tail') {
        const hz = VTAIL_GEOMETRY.tailHingeZLocal;
        const drawInvPanel = (isRight, deflRad, mesh) => {
          mat4Identity(this._mTmpA);
          mat4Translate(this._mTmpA, [isRight ? 0.02 : -0.02, 0.065, 0.51 + tailShiftZ], this._mTmpA);
          mat4RotateZ(this._mTmpA, (isRight ? -1 : 1) * dihedralDeg * DEG2RAD, this._mTmpA);
          mat4Translate(this._mTmpA, [0, 0, hz], this._mTmpA);
          mat4RotateX(this._mTmpA, finiteOr(deflRad, 0), this._mTmpA);
          mat4Translate(this._mTmpA, [0, 0, -hz], this._mTmpA);
          mat4Multiply(this._mModel, this._mTmpA, this._mPart);
          drawPart(mesh, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 40, 0.35, false, 0.08, 8.0);
        };
        for (const sx of [-1, 1]) {
          mat4Translate(this._mModel, [sx * 0.19 * spanScale, 0.020 + mountY * 0.4, 0.34 + tailShiftZ * 0.5], this._mPart);
          drawPart(this._meshTailBoom, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 36, 0.35, false, 0.10, 4.0);
        }
        drawInvPanel(false, 0, this._meshVTailFinL);
        drawInvPanel(true, 0, this._meshVTailFinR);
        drawInvPanel(false, angles.leftTaileronRad, this._meshTaileronL);
        drawInvPanel(true, angles.rightTaileronRad, this._meshTaileronR);
      } else if (tailType === 't_tail' || tailType === 'conventional' || tailType === 'cruciform') {
        mat4Translate(this._mModel, [0, 0.025, 0.51 + tailShiftZ], this._mPart);
        drawPart(this._meshVStab, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.42, false, 0.08, 8.0);

        mat4Translate(this._mModel, [0, 0.025, 0.545 + tailShiftZ], this._mPart);
        mat4RotateY(this._mPart, rudRad, this._mPart);
        drawPart(this._meshRudder, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.0);

        const hStabY = tailType === 't_tail' ? 0.265 : tailType === 'cruciform' ? 0.145 : 0.030;
        mat4Translate(this._mModel, [0, hStabY, 0.51 + tailShiftZ], this._mPart);
        drawPart(this._meshHStab, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.42, false, 0.08, 8.0);

        mat4Translate(this._mModel, [0, hStabY, 0.535 + tailShiftZ], this._mPart);
        mat4RotateX(this._mPart, elevRad, this._mPart);
        drawPart(this._meshElevator, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.0);
      } else if (tailType === 'twin_boom') {
        const boomX = 0.24 * spanScale;
        for (const sx of [-1, 1]) {
          mat4Translate(this._mModel, [sx * boomX, 0.020 + mountY * 0.5, 0.34 + tailShiftZ * 0.5], this._mPart);
          drawPart(this._meshTailBoom, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 36, 0.35, false, 0.10, 4.0);

          mat4Translate(this._mModel, [sx * boomX, 0.025, 0.51 + tailShiftZ], this._mPart);
          drawPart(this._meshVStab, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.42, false, 0.08, 8.0);

          mat4Translate(this._mModel, [sx * boomX, 0.025, 0.545 + tailShiftZ], this._mPart);
          mat4RotateY(this._mPart, rudRad, this._mPart);
          drawPart(this._meshRudder, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.0);
        }
        mat4Translate(this._mModel, [0, 0.22, 0.51 + tailShiftZ], this._mTmpA);
        mat4Scale(this._mTmpA, [Math.max(1.0, spanScale * 0.96), 1, 1], this._mPart);
        drawPart(this._meshHStab, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.42, false, 0.08, 8.0);

        mat4Translate(this._mModel, [0, 0.22, 0.535 + tailShiftZ], this._mTmpA);
        mat4RotateX(this._mTmpA, elevRad, this._mTmpA);
        mat4Scale(this._mTmpA, [Math.max(1.0, spanScale * 0.96), 1, 1], this._mPart);
        drawPart(this._meshElevator, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false, 0.08, 8.0);
      } else if (tailType === 'flying_wing' && g.wingtipType !== 'winglet' && g.wingtipType !== 'endplate') {
        if (!wingLBroken) {
          mat4Translate(this._mWingL, [-tipX, 0.022, tipZ + 0.03], this._mPart);
          drawPart(this._meshWinglet, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 42, 0.35, false, 0.08, 8.0);
        }
        if (!wingRBroken) {
          mat4Translate(this._mWingR, [tipX, 0.022, tipZ + 0.03], this._mPart);
          drawPart(this._meshWinglet, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 42, 0.35, false, 0.08, 8.0);
        }
      }

      const propPositions = [];
      const mLBurned = dmg?.motorL === 'esc_burned' || dmg?.escStateL === 'burned';
      const mRBurned = dmg?.motorR === 'esc_burned' || dmg?.escStateR === 'burned';
      const mLBroken = dmg?.motorL === 'prop_strike';
      const mRBroken = dmg?.motorR === 'prop_strike';
      const nacTintL = mLBurned ? BURNED_NAC_TINT : WHITE_TINT;
      const nacEmisL = mLBurned ? BURNED_EMBER_EMISSIVE : ZERO_EMISSIVE;
      const nacTintR = mRBurned ? BURNED_NAC_TINT : WHITE_TINT;
      const nacEmisR = mRBurned ? BURNED_EMBER_EMISSIVE : ZERO_EMISSIVE;
      if (motorLayout === 'single_tractor') {
        mat4Translate(this._mModel, [0, 0.0, -0.45], this._mPart);
        drawPart(this._meshAircraftNacelle, this._mPart, nacTintL, nacEmisL, 48, 0.42, false, 0.14, 4.0);
        propPositions.push({ frame: this._mModel, pos: [0, 0.0, -0.555], angle: this._propAngleL, rpm: rpmL, broken: mLBroken });
      } else if (motorLayout === 'single_pusher') {
        const pushZ = tailType === 'twin_boom' ? 0.20 : 0.53;
        const pushY = tailType === 'twin_boom' ? 0.035 : 0.025;
        mat4Translate(this._mModel, [0, pushY, pushZ], this._mPart);
        drawPart(this._meshAircraftNacelle, this._mPart, nacTintL, nacEmisL, 48, 0.42, false, 0.14, 4.0);
        propPositions.push({ frame: this._mModel, pos: [0, pushY, pushZ + 0.11], angle: -this._propAngleL, rpm: rpmL, broken: mLBroken });
      } else if (motorLayout === 'twin_pusher') {
        const nacelleX = 0.28 * spanScale;
        const nacelleZ = 0.14 + 0.08 * (chordScale - 1) + sweep * nacelleX;
        const propZ = nacelleZ + 0.11;
        mat4Translate(this._mWingL, [-nacelleX, 0.022, nacelleZ], this._mPart);
        drawPart(this._meshAircraftNacelle, this._mPart, nacTintL, nacEmisL, 48, 0.42, false, 0.14, 4.0);
        mat4Translate(this._mWingR, [nacelleX, 0.022, nacelleZ], this._mPart);
        drawPart(this._meshAircraftNacelle, this._mPart, nacTintR, nacEmisR, 48, 0.42, false, 0.14, 4.0);
        propPositions.push({ frame: this._mWingL, pos: [-nacelleX, 0.022, propZ], angle: this._propAngleL, rpm: rpmL, broken: mLBroken });
        propPositions.push({ frame: this._mWingR, pos: [nacelleX, 0.022, propZ], angle: -this._propAngleR, rpm: rpmR, broken: mRBroken });
      } else {
        const nacelleX = (isV3 ? 0.27 : 0.28) * spanScale;
        const nacelleZ = isV2
          ? (-0.075 - 0.10 * (chordScale - 1) + sweep * nacelleX)
          : isV3
            ? (-0.06 - 0.09 * (chordScale - 1) + sweep * nacelleX)
            : (-0.10 - 0.11 * (chordScale - 1) + sweep * nacelleX);
        const propZ = isV2 ? (nacelleZ - 0.096) : isV3 ? (nacelleZ - 0.245) : (nacelleZ - 0.115);
        mat4Translate(this._mWingL, [-nacelleX, 0.022, nacelleZ], this._mPart);
        drawPart(meshNacelle, this._mPart, nacTintL, nacEmisL, wingSpecPow, wingSpecStr, false, 0.14, 4.0);
        if (isV3) {
          mat4Translate(this._mWingL, [-nacelleX, 0.022, nacelleZ + 0.01], this._mPart);
          drawPart(this._meshGpsMastV3, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 36, 0.30, false, 0.14, 4.0);
        }
        mat4Translate(this._mWingR, [nacelleX, 0.022, nacelleZ], this._mPart);
        drawPart(meshNacelle, this._mPart, nacTintR, nacEmisR, wingSpecPow, wingSpecStr, false, 0.14, 4.0);
        propPositions.push({ frame: this._mWingL, pos: [-nacelleX, 0.022, propZ], angle: this._propAngleL, rpm: rpmL, broken: mLBroken });
        propPositions.push({ frame: this._mWingR, pos: [nacelleX, 0.022, propZ], angle: -this._propAngleR, rpm: rpmR, broken: mRBroken });
      }

      for (const mp of propPositions) {
        const pScale = mp.broken ? propScale * 0.32 : propScale;
        mat4Translate(mp.frame, mp.pos, this._mTmpA);
        mat4RotateZ(this._mTmpA, mp.angle, this._mTmpA);
        mat4Scale(this._mTmpA, [pScale, pScale, 1], this._mPart);
        drawPart(meshProp, this._mPart, mp.broken ? BROKEN_WING_TINT : WHITE_TINT, ZERO_EMISSIVE, 32, 0.3, false, 0.10, 4.0);
      }

      if (!isDepthPass) {
        const activeBlurProps = propPositions.filter(mp => !mp.broken && clamp(mp.rpm / 7500, 0, 0.40) > 0.02);
        if (activeBlurProps.length > 0) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          if (useModernLighting) {
            gl.activeTexture(tex0);
            gl.bindTexture(gl.TEXTURE_2D, this._propBlurTex);
            gl.uniform1i(this._uMain.tex, 0);
          }
          this._emissiveScratch[0] = 0.25; this._emissiveScratch[1] = 0.20; this._emissiveScratch[2] = 0.05;
          for (const mp of activeBlurProps) {
            this._tintScratch[0] = 1;
            this._tintScratch[1] = useModernLighting ? 0.94 : 0.9;
            this._tintScratch[2] = useModernLighting ? 0.70 : 0.6;
            this._tintScratch[3] = clamp(mp.rpm / 7500, 0, useModernLighting ? 0.48 : 0.40);
            mat4Translate(mp.frame, mp.pos, this._mTmpA);
            mat4Scale(this._mTmpA, [propScale, propScale, 1], this._mPart);
            this._drawMainMesh(gl, this._meshPropBlur, this._mPart, this._tintScratch, this._emissiveScratch, 8, 0.1, useModernLighting);
          }
          gl.depthMask(true);
          gl.disable(gl.BLEND);
        }
      }
    }

    if (targetUav) {
      if (!isDepthPass) gl.useProgram(this._progMain);
      buildAircraftBasisMatrix(targetUav, this._mModel);
      drawPart(this._meshTargetUavBody, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 42, 0.38, false, 0.08, 8.0);
      const tSpin = (this._timeS * 28.0) % (Math.PI * 2);
      mat4Translate(this._mModel, [0, 0, -0.59], this._mPart);
      mat4RotateZ(this._mPart, tSpin, this._mPart);
      drawPart(this._meshPropBlades, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 32, 0.3, false, 0.10, 4.0);
    }
  }

  _renderShadowPass(gl, simState, mapCfg, impact) {
    const isRteShadow = mapCfg.mapStyle === 4;
    const effShadowMaxDist = isRteShadow ? RTE_SCALE_PROFILE.shadowMaxDistance : this._shadowConfig.maxDistance;
    const effShadowLambda = isRteShadow ? RTE_SCALE_PROFILE.shadowSplitLambda : this._shadowConfig.splitLambda;
    const effNear = isRteShadow ? RTE_SCALE_PROFILE.near : this._camState.near;
    if (this._csmSplitNear !== effNear || this._csmSplitMax !== effShadowMaxDist || this._csmSplitLambda !== effShadowLambda) {
      this._csmSplits.set(computeCsmSplits(effNear, effShadowMaxDist, effShadowLambda));
      this._csmSplitNear = effNear;
      this._csmSplitMax = effShadowMaxDist;
      this._csmSplitLambda = effShadowLambda;
      this._csmDirtyAll = true;
    }

    const nowMsShadow = globalThis.performance?.now?.() || Date.now();
    const camJump = Math.hypot(
      this._camEyeScratch[0] - this._csmCascEye[0][0],
      this._camEyeScratch[1] - this._csmCascEye[0][1],
      this._camEyeScratch[2] - this._csmCascEye[0][2]
    );
    const fwdDot =
      this._vCamForward[0] * this._csmCascFwd[0][0] +
      this._vCamForward[1] * this._csmCascFwd[0][1] +
      this._vCamForward[2] * this._csmCascFwd[0][2];
    const camStep = Math.hypot(
      this._camEyeScratch[0] - this._csmPrevCamEye[0],
      this._camEyeScratch[1] - this._csmPrevCamEye[1],
      this._camEyeScratch[2] - this._csmPrevCamEye[2]
    );
    const fwdStepDot =
      this._vCamForward[0] * this._csmPrevCamFwd[0] +
      this._vCamForward[1] * this._csmPrevCamFwd[1] +
      this._vCamForward[2] * this._csmPrevCamFwd[2];
    const sunDelta = Math.hypot(
      this._vSunDir[0] - this._csmPrevSun[0],
      this._vSunDir[1] - this._csmPrevSun[1],
      this._vSunDir[2] - this._csmPrevSun[2]
    );
    const fovChanged = !Number.isFinite(this._csmPrevFovRad) || Math.abs(this._camFovRad - this._csmPrevFovRad) > 1e-3;
    const aspectChanged = !Number.isFinite(this._csmPrevAspect) || Math.abs(this._camAspect - this._csmPrevAspect) > 1e-3;
    const needAll = this._csmDirtyAll ||
      mapCfg.mapStyle !== this._csmPrevMapStyle ||
      fovChanged || aspectChanged ||
      !Number.isFinite(camJump) || camJump > 6.0 ||
      !Number.isFinite(fwdDot) || fwdDot < 0.96 ||
      !Number.isFinite(sunDelta) || sunDelta > 1e-4;
    let acPos = null;
    if (simState?.pose && !impact) {
      acPos = isFiniteVec3(simState.pose.webglPos)
        ? simState.pose.webglPos
        : aerospaceToWebgl(simState.pose);
    }
    const acStep = acPos
      ? Math.hypot(
          acPos[0] - this._csmPrevAcPos[0],
          acPos[1] - this._csmPrevAcPos[1],
          acPos[2] - this._csmPrevAcPos[2]
        )
      : NaN;
    const cascadesToRender = this._csmCascadesScratch;
    cascadesToRender.length = 0;
    if (needAll) {
      cascadesToRender.push(0, 1, 2, 3);
      this._csmDirtyAll = false;
      this._csmLastFarMs = nowMsShadow;
    } else {
      const flags = this._csmSelectedFlags;
      flags.fill(0);
      const camMoved = !Number.isFinite(camStep) || camStep >= 0.005 || !Number.isFinite(fwdStepDot) || fwdStepDot < 0.999995;
      const acMoved = Boolean(impact) || !Number.isFinite(acStep) || acStep >= 0.002 ||
        Math.abs(this._propAngleL - this._csmPrevPropAngle) > 1e-3 ||
        Math.abs(this._propAngleR - this._csmPrevPropAngleR) > 1e-3;
      if (camMoved || acMoved) {
        flags[0] = 1;
      }
      // Rotate far cascades 1..3 only when camera moved (and at 60 Hz cadence on RTE) so sub-60Hz frames skip far shadow work
      const farDueRte = !isRteShadow || !Number.isFinite(this._csmLastFarMs) || (nowMsShadow - this._csmLastFarMs) >= 15.0;
      if (camMoved && farDueRte) {
        const rot = 1 + (this._csmFrameCounter % 3);
        this._csmFrameCounter++;
        flags[rot] = 1;
        this._csmLastFarMs = nowMsShadow;
      }
      // Always refresh the cascade containing the aircraft when aircraft or camera moved
      if (acPos && (camMoved || acMoved)) {
        const acDepth =
          (acPos[0] - this._camEyeScratch[0]) * this._vCamForward[0] +
          (acPos[1] - this._camEyeScratch[1]) * this._vCamForward[1] +
          (acPos[2] - this._camEyeScratch[2]) * this._vCamForward[2];
        if (Number.isFinite(acDepth) && acDepth >= 0 && acDepth <= effShadowMaxDist) {
          let acCasc = 3;
          let splitStart = this._csmSplits[2];
          let splitEnd = this._csmSplits[3];
          if (acDepth <= this._csmSplits[0]) {
            acCasc = 0; splitStart = 0; splitEnd = this._csmSplits[0];
          } else if (acDepth <= this._csmSplits[1]) {
            acCasc = 1; splitStart = this._csmSplits[0]; splitEnd = this._csmSplits[1];
          } else if (acDepth <= this._csmSplits[2]) {
            acCasc = 2; splitStart = this._csmSplits[1]; splitEnd = this._csmSplits[2];
          }
          flags[acCasc] = 1;
          if (acCasc < CSM_CASCADE_COUNT - 1) {
            const blendSpan = Math.max(1.0, splitEnd - splitStart) * 0.15;
            if (acDepth > splitEnd - blendSpan) flags[acCasc + 1] = 1;
          }
        }
      }
      // Per-cascade baseline check prevents cumulative drift on far cascades 1..3
      const driftDist = isRteShadow ? 2.5 : 6.0;
      const driftDot = isRteShadow ? 0.992 : 0.96;
      for (let c = 1; c < CSM_CASCADE_COUNT; c++) {
        if (flags[c]) continue;
        const cJump = Math.hypot(
          this._camEyeScratch[0] - this._csmCascEye[c][0],
          this._camEyeScratch[1] - this._csmCascEye[c][1],
          this._camEyeScratch[2] - this._csmCascEye[c][2]
        );
        const cDot =
          this._vCamForward[0] * this._csmCascFwd[c][0] +
          this._vCamForward[1] * this._csmCascFwd[c][1] +
          this._vCamForward[2] * this._csmCascFwd[c][2];
        if (!Number.isFinite(cJump) || cJump > driftDist || !Number.isFinite(cDot) || cDot < driftDot) {
          flags[c] = 1;
          this._csmLastFarMs = nowMsShadow;
        }
      }
      for (let c = 0; c < CSM_CASCADE_COUNT; c++) {
        if (flags[c]) cascadesToRender.push(c);
      }
    }
    this._csmPrevCamEye[0] = this._camEyeScratch[0];
    this._csmPrevCamEye[1] = this._camEyeScratch[1];
    this._csmPrevCamEye[2] = this._camEyeScratch[2];
    this._csmPrevCamFwd[0] = this._vCamForward[0];
    this._csmPrevCamFwd[1] = this._vCamForward[1];
    this._csmPrevCamFwd[2] = this._vCamForward[2];
    this._csmPrevFovRad = this._camFovRad;
    this._csmPrevAspect = this._camAspect;
    this._csmPrevSun[0] = this._vSunDir[0];
    this._csmPrevSun[1] = this._vSunDir[1];
    this._csmPrevSun[2] = this._vSunDir[2];
    this._csmPrevMapStyle = mapCfg.mapStyle;
    if (acPos) {
      this._csmPrevAcPos[0] = acPos[0];
      this._csmPrevAcPos[1] = acPos[1];
      this._csmPrevAcPos[2] = acPos[2];
    }
    this._csmPrevPropAngle = this._propAngleL;
    this._csmPrevPropAngleR = this._propAngleR;
    if (cascadesToRender.length === 0) return;
    const tex0 = typeof gl.TEXTURE0 === 'number' ? gl.TEXTURE0 : 0x84C0;
    // Unbind shadow depth array from units 1 and 3 before attaching layers (prevents feedback loop!)
    if (this._shadowTexIsArray) {
      gl.activeTexture(tex0 + 1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._shadowFallbackTex);
      gl.activeTexture(tex0 + 3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._shadowFallbackTex);
      gl.activeTexture(tex0);
    }
    computeCsmCascadeMatrices({
      cascades: cascadesToRender,
      camEye: this._camEyeScratch,
      camTarget: this._camTargetScratch,
      camUp: this._debugCamera ? DEBUG_CAM_UP : this._camState.up,
      fovRad: this._camFovRad,
      aspect: this._camAspect,
      near: effNear,
      sunDir: this._vSunDir,
      splits: this._csmSplits,
      shadowSize: this._shadowSize,
      outLightViewProjFlat: this._csmLightViewProjFlat,
      outTexelWorld: this._csmTexelWorld,
    });

    for (let ci = 0; ci < cascadesToRender.length; ci++) {
      const c = cascadesToRender[ci];
      this._csmCascEye[c][0] = this._camEyeScratch[0];
      this._csmCascEye[c][1] = this._camEyeScratch[1];
      this._csmCascEye[c][2] = this._camEyeScratch[2];
      this._csmCascFwd[c][0] = this._vCamForward[0];
      this._csmCascFwd[c][1] = this._vCamForward[1];
      this._csmCascFwd[c][2] = this._vCamForward[2];
    }

    const targetUav = this.scenarioObjects.targetUav;
    const ws = computeWindsockTransform(simState?.velocity, this._timeS);
    const rteDrawState = simState;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this._shadowFbo);
    gl.viewport(0, 0, this._shadowSize, this._shadowSize);
    gl.colorMask(false, false, false, false);
    if (typeof gl.POLYGON_OFFSET_FILL === 'number' && typeof gl.polygonOffset === 'function') {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(isRteShadow ? 2.2 : 1.8, isRteShadow ? 3.2 : 2.5);
    }
    gl.useProgram(this._progDepth);

    for (let ci = 0; ci < cascadesToRender.length; ci++) {
      const c = cascadesToRender[ci];
      const lvp = this._csmLightViewProjFlat.subarray(c * 16, c * 16 + 16);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this._shadowDepthTex, 0, c);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(this._uDepth.lightViewProj, false, lvp);
      extractFrustumPlanes(lvp, this._csmFrustumPlanes);

      // World geometry casters: skip default runway buildings on RTE_KULLIYESI
      mat4Identity(this._mModel);
      if (!isRteShadow) this._drawDepthMesh(gl, this._meshBuildings, this._mModel);
      if (mapCfg.mapStyle === 1) {
        this._drawDepthMesh(gl, this._meshModernMountains, this._mModel);
        this._drawDepthMesh(gl, this._meshModernExtras, this._mModel);
        this._drawDepthMesh(gl, this._meshModernTrees, this._mModel);
        this._drawDepthMesh(gl, this._meshPapiHousing, this._mModel);
        this._vec3Scratch[0] = -44; this._vec3Scratch[1] = 14.85; this._vec3Scratch[2] = 12;
        mat4Translate(this._mModel, this._vec3Scratch, this._mPart);
        mat4RotateY(this._mPart, (this._timeS * 0.9) % (Math.PI * 2), this._mPart);
        this._drawDepthMesh(gl, this._meshModernRadar, this._mPart);
      } else if (mapCfg.mapStyle === 2) {
        this._drawDepthMesh(gl, this._meshValleyMountains, this._mModel);
        this._drawDepthMesh(gl, this._meshValleyExtras, this._mModel);
        this._drawDepthMesh(gl, this._meshValleyTrees, this._mModel);
        this._drawDepthMesh(gl, this._meshPapiHousing, this._mModel);
        this._vec3Scratch[0] = -44; this._vec3Scratch[1] = 14.85; this._vec3Scratch[2] = 12;
        mat4Translate(this._mModel, this._vec3Scratch, this._mPart);
        mat4RotateY(this._mPart, (this._timeS * 0.9) % (Math.PI * 2), this._mPart);
        this._drawDepthMesh(gl, this._meshModernRadar, this._mPart);
      } else if (mapCfg.mapStyle === 3) {
        this._drawDepthMesh(gl, this._meshMarmaraHorizon, this._mModel);
        this._drawDepthMesh(gl, this._meshMarmaraCampus, this._mModel);
        this._drawDepthMesh(gl, this._meshMarmaraTrees, this._mModel);
        this._drawDepthMesh(gl, this._meshMarmaraAlsHardware, this._mModel);
        this._drawDepthMesh(gl, this._meshPapiHousing, this._mModel);
      } else if (mapCfg.mapStyle === 4 && this._rteLoadedGl) {
        for (let bi = 0; bi < this._rteBatches.length; bi++) {
          const b = this._rteBatches[bi];
          if (!((b.preset >= 0 && b.preset <= 9) || b.preset === 14 || b.preset === 15)) continue;
          if (!aabbIntersectsFrustum(b.boundsMin, b.boundsMax, this._csmFrustumPlanes)) {
            this._perfStats.shadowCulled++;
            continue;
          }
          this._drawDepthMesh(gl, b, this._mModel);
        }
        if (this._rteMosqueBatch) {
          if (aabbIntersectsFrustum(this._rteMosqueBatch.boundsMin, this._rteMosqueBatch.boundsMax, this._csmFrustumPlanes)) {
            this._drawDepthMesh(gl, this._rteMosqueBatch, this._mModel);
          } else {
            this._perfStats.shadowCulled++;
          }
        }
      }

      if (!isRteShadow) {
        mat4Identity(this._mModel);
        this._drawDepthMesh(gl, this._meshSigns, this._mModel);
        mat4Translate(this._mModel, ws.positionWebgl, this._mModel);
        this._drawDepthMesh(gl, this._meshWindsockMast, this._mModel);
        mat4Identity(this._mPart);
        mat4Translate(this._mPart, [14, 4.46, 85], this._mPart);
        mat4RotateY(this._mPart, ws.yawRad, this._mPart);
        for (let i = 0; i < 5; i++) {
          mat4RotateX(this._mPart, ws.segmentAnglesRad[i], this._mPart);
          this._drawDepthMesh(gl, this._meshWindsockSegs[i], this._mPart);
          mat4Translate(this._mPart, [0, 0, 0.34], this._mPart);
        }
      }

      // Shared animated aircraft & target UAV shadow pass (exact same transforms as lit pass!)
      this._drawAircraftGeometry(gl, rteDrawState, impact, true, true, targetUav);
    }

    if (typeof gl.POLYGON_OFFSET_FILL === 'number') {
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.colorMask(true, true, true, true);
    gl.viewport(0, 0, this.webglCanvas.width, this.webglCanvas.height);
  }

  _renderOpaqueWorld(gl, simState, mapCfg, impact, opts) {
    const {
      viewProj,
      camPos,
      camEye,
      shadowCamPos,
      clipPlane,
      useModernLighting,
      useShadowMap,
      effTexEnabled,
      effShadowsEnabled,
      effPbrEnabled,
      effSssEnabled,
      effCausticsEnabled,
      effVolFogEnabled,
      effVolFogInline = effVolFogEnabled,
      hdrOutput = 0.0,
      hasWaterInMap,
      waterHeight,
      waterMapMode,
      effWetness,
      effCloudCover,
      effDusk,
      effNight,
      effDiag,
      pondActive,
      planarWaterActive,
      isReflectionPass,
      tex0,
    } = opts;

    this._mainPlanes = isReflectionPass
      ? extractFrustumPlanes(viewProj, this._reflectionPlanes) : this._camFrustumPlanes;
    // 1. Bind shadow map array on unit 1 (sky dome is drawn LAST at far depth for early-Z savings)
    gl.activeTexture(tex0 + 1);
    if (this._shadowTexIsArray || useShadowMap) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this._shadowFallbackTex);
    }
    gl.activeTexture(tex0);
    const effShadowMaxDistScene = mapCfg.mapStyle === 4 ? RTE_SCALE_PROFILE.shadowMaxDistance : this._shadowConfig.maxDistance;

    // 2. Terrain ground (clipped by uClipPlane in reflection pass; pond hole + wet shore band)
    gl.useProgram(this._progGround);
    mat4Identity(this._mModel);
    if (mapCfg.mapStyle !== 4) {
      mat4Translate(this._mModel, [Math.round(camEye[0] / 100) * 100, 0, Math.round(camEye[2] / 100) * 100], this._mModel);
    }
    gl.uniformMatrix4fv(this._uGround.viewProj, false, viewProj);
    gl.uniformMatrix4fv(this._uGround.model, false, this._mModel);
    if (this._uGround.clipPlane !== null && this._uGround.clipPlane !== undefined) {
      gl.uniform4fv(this._uGround.clipPlane, clipPlane);
    }
    if (this._uGround.lightViewProj !== null && this._uGround.lightViewProj !== undefined) {
      gl.uniformMatrix4fv(this._uGround.lightViewProj, false, this._csmLightViewProjFlat);
    }
    gl.uniform3fv(this._uGround.sunDir, this._vSunDir);
    gl.uniform3fv(this._uGround.camPos, camPos);
    if (this._uGround.shadowCamPos !== null && this._uGround.shadowCamPos !== undefined) {
      gl.uniform3fv(this._uGround.shadowCamPos, shadowCamPos);
    }
    if (this._uGround.camForward !== null && this._uGround.camForward !== undefined) {
      gl.uniform3fv(this._uGround.camForward, this._vCamForward);
    }
    gl.uniform3fv(this._uGround.fogColor, this._vFogColor);
    gl.uniform1f(this._uGround.fogDensity, mapCfg.fogDensity);
    if (this._uGround.mapStyle !== null && this._uGround.mapStyle !== undefined) {
      gl.uniform1f(this._uGround.mapStyle, mapCfg.mapStyle);
    }
    if (this._uGround.graphicsQuality !== null && this._uGround.graphicsQuality !== undefined) {
      gl.uniform1f(this._uGround.graphicsQuality, useModernLighting ? 1.0 : 0.0);
    }
    if (this._uGround.useShadowMap !== null && this._uGround.useShadowMap !== undefined) {
      gl.uniform1f(this._uGround.useShadowMap, useShadowMap ? 1.0 : 0.0);
      gl.uniform1f(this._uGround.shadowTexel, 1.0 / this._shadowSize);
    }
    if (this._uGround.shadowsEnabled !== null && this._uGround.shadowsEnabled !== undefined) {
      gl.uniform1f(this._uGround.shadowsEnabled, effShadowsEnabled);
    }
    if (this._uGround.shadowMaxDist !== null && this._uGround.shadowMaxDist !== undefined) {
      gl.uniform1f(this._uGround.shadowMaxDist, effShadowMaxDistScene);
    }
    if (this._uGround.shadowPcfRadius !== null && this._uGround.shadowPcfRadius !== undefined) {
      gl.uniform1f(this._uGround.shadowPcfRadius, this._shadowConfig.pcfRadius);
    }
    if (this._uGround.cascadeSplits !== null && this._uGround.cascadeSplits !== undefined) {
      gl.uniform4fv(this._uGround.cascadeSplits, this._csmSplits);
    }
    if (this._uGround.cascadeTexelWorld !== null && this._uGround.cascadeTexelWorld !== undefined) {
      gl.uniform4fv(this._uGround.cascadeTexelWorld, this._csmTexelWorld);
    }
    if (this._uGround.time !== null && this._uGround.time !== undefined) {
      gl.uniform1f(this._uGround.time, this._timeS);
    }
    if (this._uGround.cloudCover !== null && this._uGround.cloudCover !== undefined) {
      gl.uniform1f(this._uGround.cloudCover, effCloudCover);
    }
    if (this._uGround.diagMode !== null && this._uGround.diagMode !== undefined) {
      gl.uniform1f(this._uGround.diagMode, effDiag);
    }
    if (this._uGround.nightFactor !== null && this._uGround.nightFactor !== undefined) {
      gl.uniform1f(this._uGround.nightFactor, effNight);
    }
    if (this._uGround.textureEnabled !== null && this._uGround.textureEnabled !== undefined) {
      gl.uniform1f(this._uGround.textureEnabled, effTexEnabled);
    }
    if (this._uGround.pbrNormalEnabled !== null && this._uGround.pbrNormalEnabled !== undefined) {
      gl.uniform1f(this._uGround.pbrNormalEnabled, effPbrEnabled);
    }
    if (this._uGround.pondEnabled !== null && this._uGround.pondEnabled !== undefined) {
      gl.uniform1f(this._uGround.pondEnabled, pondActive ? 1.0 : 0.0);
    }
    if (this._uGround.planarWaterActive !== null && this._uGround.planarWaterActive !== undefined) {
      gl.uniform1f(this._uGround.planarWaterActive, planarWaterActive ? 1.0 : 0.0);
    }
    if (this._uGround.causticsEnabled !== null && this._uGround.causticsEnabled !== undefined) {
      gl.uniform1f(this._uGround.causticsEnabled, effCausticsEnabled);
    }
    if (this._uGround.causticsIntensity !== null && this._uGround.causticsIntensity !== undefined) {
      gl.uniform1f(this._uGround.causticsIntensity, this._causticsConfig.intensity);
    }
    if (this._uGround.hdrOutput !== null && this._uGround.hdrOutput !== undefined) {
      gl.uniform1f(this._uGround.hdrOutput, hdrOutput);
    }
    if (this._uGround.pointLightPos !== null && this._uGround.pointLightPos !== undefined) {
      gl.uniform3fv(this._uGround.pointLightPos, this._pointLightPosScratch);
    }
    if (this._uGround.pointLightColor !== null && this._uGround.pointLightColor !== undefined) {
      gl.uniform3fv(this._uGround.pointLightColor, this._pointLightColScratch);
    }
    this._uploadVolFogUniforms(gl, this._uVolFogGround, { effVolFogEnabled, volFogInline: effVolFogInline, isReflectionPass, waterHeight });
    gl.activeTexture(tex0 + 2); gl.bindTexture(gl.TEXTURE_2D, this._texSoil);
    gl.activeTexture(tex0 + 3); gl.bindTexture(gl.TEXTURE_2D, this._texDryGrass);
    gl.activeTexture(tex0 + 4); gl.bindTexture(gl.TEXTURE_2D, this._texGravel);
    gl.activeTexture(tex0 + 5); gl.bindTexture(gl.TEXTURE_2D, this._texDrainStone);
    gl.activeTexture(tex0 + 6); gl.bindTexture(gl.TEXTURE_2D, this._normSoil);
    gl.activeTexture(tex0 + 7); gl.bindTexture(gl.TEXTURE_2D, this._normDryGrass);
    gl.activeTexture(tex0 + 8); gl.bindTexture(gl.TEXTURE_2D, this._normGravel);
    gl.activeTexture(tex0 + 9); gl.bindTexture(gl.TEXTURE_2D, this._normDrainStone);
    if (this._uGround.rteHasSplat !== null && this._uGround.rteHasSplat !== undefined) {
      const hasSplat = (mapCfg.mapStyle === 4 && this._rteSplatTex && this._rteMeta?.boundsLocalM) ? 1.0 : 0.0;
      gl.uniform1f(this._uGround.rteHasSplat, hasSplat);
      if (this._rteMeta?.boundsLocalM) {
        const b = this._rteMeta.boundsLocalM;
        gl.uniform4f?.(this._uGround.rteBounds, b.xMin, b.xMax, b.zMin, b.zMax);
      }
      gl.activeTexture(tex0 + 10);
      gl.bindTexture(gl.TEXTURE_2D, hasSplat > 0.5 ? this._rteSplatTex : this._whiteFallbackTex);
    }
    if (this._uGround.rteHasOrtho !== null && this._uGround.rteHasOrtho !== undefined) {
      const hasOrtho = (mapCfg.mapStyle === 4 && this._rteOrthoTex && this._rteMeta?.boundsLocalM) ? 1.0 : 0.0;
      gl.uniform1f(this._uGround.rteHasOrtho, hasOrtho);
      gl.activeTexture(tex0 + 11);
      gl.bindTexture(gl.TEXTURE_2D, hasOrtho > 0.5 ? this._rteOrthoTex : this._whiteFallbackTex);
    }
    if (this._uGround.rteHasOrthoCore !== null && this._uGround.rteHasOrthoCore !== undefined) {
      const cb = this._rteMeta?.groundOrthoCoreBoundsLocalM;
      const hasCore = (mapCfg.mapStyle === 4 && this._rteOrthoCoreTex && cb) ? 1.0 : 0.0;
      gl.uniform1f(this._uGround.rteHasOrthoCore, hasCore);
      if (cb) {
        gl.uniform4f?.(this._uGround.rteCoreBounds, cb.xMin, cb.xMax, cb.zMin, cb.zMax);
      }
      gl.activeTexture(tex0 + 12);
      gl.bindTexture(gl.TEXTURE_2D, hasCore > 0.5 ? this._rteOrthoCoreTex : this._whiteFallbackTex);
    }
    if (this._uGround.rteTakeoffPad !== null && this._uGround.rteTakeoffPad !== undefined) {
      const pad = (mapCfg.mapStyle === 4 && this._rteTakeoffPad) ? this._rteTakeoffPad : null;
      if (pad) {
        gl.uniform4f?.(this._uGround.rteTakeoffPad, Number(pad.x) || 0, Number(pad.z) || 0, (Number(pad.headingDeg) || 0) * Math.PI / 180, 1.0);
      } else {
        gl.uniform4f?.(this._uGround.rteTakeoffPad, 0, 0, 0, 0);
      }
    }
    gl.activeTexture(tex0);
    if (mapCfg.mapStyle === 4 && this._rteTerrainChunks.length > 0) {
      const useTerrainCull = !isReflectionPass && typeof gl.CULL_FACE === 'number' && typeof gl.BACK === 'number' && typeof gl.cullFace === 'function';
      if (useTerrainCull) {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
      }
      const isSimple = this.graphicsQuality === 'simple';
      const lod1Dist = isSimple ? 220.0 : 500.0;
      const lod2Dist = isSimple ? 900.0 : 1300.0;
      for (let ti = 0; ti < this._rteTerrainChunks.length; ti++) {
        const ch = this._rteTerrainChunks[ti];
        if (!aabbIntersectsFrustum(ch.boundsMin, ch.boundsMax, this._camFrustumPlanes)) {
          this._perfStats.culledBatches++;
          continue;
        }
        let lodIdx = 0;
        if (ch.lods && ch.lods.length >= 3) {
          const cx = 0.5 * (ch.boundsMin[0] + ch.boundsMax[0]);
          const cy = 0.5 * (ch.boundsMin[1] + ch.boundsMax[1]);
          const cz = 0.5 * (ch.boundsMin[2] + ch.boundsMax[2]);
          const dChunk = Math.hypot(cx - camPos[0], cy - camPos[1], cz - camPos[2]);
          lodIdx = dChunk > lod2Dist ? 2 : (dChunk > lod1Dist ? 1 : 0);
        }
        const lodMesh = (ch.lods && ch.lods[lodIdx]) ? ch.lods[lodIdx] : ch;
        if (lodIdx === 0) this._perfStats.lod0Chunks++;
        else if (lodIdx === 1) this._perfStats.lod1Chunks++;
        else this._perfStats.lod2Chunks++;
        gl.bindVertexArray(ch.vao);
        gl.drawElements(gl.TRIANGLES, lodMesh.count, ch.indexType, lodMesh.byteOffset || 0);
        this._perfStats.visibleChunks++;
        this._perfStats.drawCalls++;
        this._perfStats.triangles += lodMesh.triCount || 0;
      }
      if (useTerrainCull) {
        gl.disable(gl.CULL_FACE);
      }
    } else {
      gl.vertexAttrib3f?.(1, 0.0, 1.0, 0.0);
      gl.bindVertexArray(this._meshGround.vao);
      gl.drawElements(gl.TRIANGLES, this._meshGround.count, this._meshGround.indexType, 0);
      this._perfStats.visibleChunks++;
      this._perfStats.drawCalls++;
    }

    // 2b. Step 10-11 RTE Külliyesi batched buildings, roads, mosque & instanced props
    if (mapCfg.mapStyle === 4 && this._rteLoadedGl && this._progRte) {
      this._renderRteWorld(gl, viewProj, clipPlane, camPos, shadowCamPos, mapCfg, useShadowMap, effShadowsEnabled, effVolFogEnabled, effVolFogInline, hdrOutput, effDiag, tex0, isReflectionPass, waterHeight);
    }

    // 3. Lit 3D world geometry
    gl.useProgram(this._progMain);
    gl.uniformMatrix4fv(this._uMain.viewProj, false, viewProj);
    if (this._uMain.clipPlane !== null && this._uMain.clipPlane !== undefined) {
      gl.uniform4fv(this._uMain.clipPlane, clipPlane);
    }
    if (this._uMain.lightViewProj !== null && this._uMain.lightViewProj !== undefined) {
      gl.uniformMatrix4fv(this._uMain.lightViewProj, false, this._csmLightViewProjFlat);
    }
    gl.uniform3fv(this._uMain.sunDir, this._vSunDir);
    gl.uniform3fv(this._uMain.camPos, camPos);
    if (this._uMain.shadowCamPos !== null && this._uMain.shadowCamPos !== undefined) {
      gl.uniform3fv(this._uMain.shadowCamPos, shadowCamPos);
    }
    if (this._uMain.camForward !== null && this._uMain.camForward !== undefined) {
      gl.uniform3fv(this._uMain.camForward, this._vCamForward);
    }
    gl.uniform3fv(this._uMain.fogColor, this._vFogColor);
    gl.uniform1f(this._uMain.fogDensity, mapCfg.fogDensity);
    if (this._uMain.mapStyle !== null && this._uMain.mapStyle !== undefined) {
      gl.uniform1f(this._uMain.mapStyle, mapCfg.mapStyle);
    }
    this._uploadVolFogUniforms(gl, this._uVolFogMain, { effVolFogEnabled, volFogInline: effVolFogInline, isReflectionPass, waterHeight });
    if (this._uMain.modernShading !== null && this._uMain.modernShading !== undefined) {
      gl.uniform1f(this._uMain.modernShading, useModernLighting ? 1.0 : 0.0);
    }
    if (this._uMain.useShadowMap !== null && this._uMain.useShadowMap !== undefined) {
      gl.uniform1f(this._uMain.useShadowMap, useShadowMap ? 1.0 : 0.0);
      gl.uniform1f(this._uMain.shadowTexel, 1.0 / this._shadowSize);
    }
    if (this._uMain.shadowsEnabled !== null && this._uMain.shadowsEnabled !== undefined) {
      gl.uniform1f(this._uMain.shadowsEnabled, effShadowsEnabled);
    }
    if (this._uMain.shadowMaxDist !== null && this._uMain.shadowMaxDist !== undefined) {
      gl.uniform1f(this._uMain.shadowMaxDist, effShadowMaxDistScene);
    }
    if (this._uMain.shadowPcfRadius !== null && this._uMain.shadowPcfRadius !== undefined) {
      gl.uniform1f(this._uMain.shadowPcfRadius, this._shadowConfig.pcfRadius);
    }
    if (this._uMain.cascadeSplits !== null && this._uMain.cascadeSplits !== undefined) {
      gl.uniform4fv(this._uMain.cascadeSplits, this._csmSplits);
    }
    if (this._uMain.cascadeTexelWorld !== null && this._uMain.cascadeTexelWorld !== undefined) {
      gl.uniform4fv(this._uMain.cascadeTexelWorld, this._csmTexelWorld);
    }
    if (this._uMain.time !== null && this._uMain.time !== undefined) {
      gl.uniform1f(this._uMain.time, this._timeS);
    }
    if (this._uMain.wetness !== null && this._uMain.wetness !== undefined) {
      gl.uniform1f(this._uMain.wetness, effWetness);
    }
    if (this._uMain.cloudCover !== null && this._uMain.cloudCover !== undefined) {
      gl.uniform1f(this._uMain.cloudCover, effCloudCover);
    }
    if (this._uMain.diagMode !== null && this._uMain.diagMode !== undefined) {
      gl.uniform1f(this._uMain.diagMode, effDiag);
    }
    if (this._uMain.nightFactor !== null && this._uMain.nightFactor !== undefined) {
      gl.uniform1f(this._uMain.nightFactor, effNight);
    }
    if (this._uMain.textureEnabled !== null && this._uMain.textureEnabled !== undefined) {
      gl.uniform1f(this._uMain.textureEnabled, effTexEnabled);
    }
    if (this._uMain.pbrNormalEnabled !== null && this._uMain.pbrNormalEnabled !== undefined) {
      gl.uniform1f(this._uMain.pbrNormalEnabled, effPbrEnabled);
    }
    if (this._uMain.sssEnabled !== null && this._uMain.sssEnabled !== undefined) {
      gl.uniform1f(this._uMain.sssEnabled, effSssEnabled);
      gl.uniform1f(this._uMain.sssIntensity, this._sssConfig.intensity);
      gl.uniform1f(this._uMain.sssOffsetM, this._sssConfig.offsetM);
    }
    if (this._uMain.causticsEnabled !== null && this._uMain.causticsEnabled !== undefined) {
      gl.uniform1f(this._uMain.causticsEnabled, effCausticsEnabled);
    }
    if (this._uMain.hasWater !== null && this._uMain.hasWater !== undefined) {
      gl.uniform1f(this._uMain.hasWater, hasWaterInMap ? 1.0 : 0.0);
    }
    if (this._uMain.waterHeight !== null && this._uMain.waterHeight !== undefined) {
      gl.uniform1f(this._uMain.waterHeight, waterHeight);
    }
    if (this._uMain.waterMapMode !== null && this._uMain.waterMapMode !== undefined) {
      gl.uniform1f(this._uMain.waterMapMode, waterMapMode);
    }
    if (this._uMain.causticsIntensity !== null && this._uMain.causticsIntensity !== undefined) {
      gl.uniform1f(this._uMain.causticsIntensity, this._causticsConfig.intensity);
    }
    if (this._uMain.hdrOutput !== null && this._uMain.hdrOutput !== undefined) {
      gl.uniform1f(this._uMain.hdrOutput, hdrOutput);
    }
    if (this._uMain.pointLightPos !== null && this._uMain.pointLightPos !== undefined) {
      gl.uniform3fv(this._uMain.pointLightPos, this._pointLightPosScratch);
    }
    if (this._uMain.pointLightColor !== null && this._uMain.pointLightColor !== undefined) {
      gl.uniform3fv(this._uMain.pointLightColor, this._pointLightColScratch);
    }
    gl.activeTexture(tex0 + 2); gl.bindTexture(gl.TEXTURE_2D, this._texRock);
    gl.activeTexture(tex0 + 3); gl.bindTexture(gl.TEXTURE_2D, this._texConcrete);
    gl.activeTexture(tex0 + 4); gl.bindTexture(gl.TEXTURE_2D, this._texRoof);
    gl.activeTexture(tex0 + 5); gl.bindTexture(gl.TEXTURE_2D, this._texWoodDoor);
    gl.activeTexture(tex0 + 6); gl.bindTexture(gl.TEXTURE_2D, this._texUavComposite);
    gl.activeTexture(tex0 + 7); gl.bindTexture(gl.TEXTURE_2D, this._normRock);
    gl.activeTexture(tex0 + 8); gl.bindTexture(gl.TEXTURE_2D, this._normConcrete);
    gl.activeTexture(tex0 + 9); gl.bindTexture(gl.TEXTURE_2D, this._normRoof);
    gl.activeTexture(tex0 + 10); gl.bindTexture(gl.TEXTURE_2D, this._normWoodDoor);
    gl.activeTexture(tex0 + 11); gl.bindTexture(gl.TEXTURE_2D, this._normUavComposite);
    gl.activeTexture(tex0);
    if (this._uMain.materialKind !== null && this._uMain.materialKind !== undefined) {
      gl.uniform1f(this._uMain.materialKind, 0.0);
    }

    mat4Identity(this._mModel);
    if (pondActive && !isReflectionPass && this._meshPondBasin) {
      this._drawMainMesh(gl, this._meshPondBasin, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 12, 0.06, false, 0.04, 11.0);
    }

    if (mapCfg.mapStyle === 0) {
      this._drawMainMesh(gl, this._meshHills, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 8, 0.04, false);
      gl.uniform1f(this._uMain.runwayMaterial, 1);
      this._drawMainMesh(gl, this._meshRunway, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 12, 0.08, false);
      gl.uniform1f(this._uMain.runwayMaterial, 0);
      this._drawMainMesh(gl, this._meshBuildings, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 24, 0.18, false);
    } else if (mapCfg.mapStyle === 3) {
      this._drawMainMesh(gl, this._meshMarmaraHorizon, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 10, 0.05, false, 0.0, useModernLighting ? 6.0 : 0.0);
      if (useModernLighting && effTexEnabled > 0.5) {
        gl.activeTexture(tex0);
        gl.bindTexture(gl.TEXTURE_2D, this._runwayModernTex);
        gl.uniform1i(this._uMain.tex, 0);
        gl.uniform1f(this._uMain.runwayMaterial, 1);
        this._drawMainMesh(gl, this._meshModernRunway, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 14, 0.10, true);
      } else {
        gl.uniform1f(this._uMain.runwayMaterial, 1);
        this._drawMainMesh(gl, this._meshRunway, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 12, 0.08, false, 0.0);
      }
      gl.uniform1f(this._uMain.runwayMaterial, 0);
      this._drawMainMesh(gl, this._meshBuildings, this._mModel, WHITE_TINT, ZERO_EMISSIVE, useModernLighting ? 36 : 24, useModernLighting ? 0.28 : 0.18, false, useModernLighting ? 0.25 : 0.0, useModernLighting ? 7.0 : 0.0);
      this._drawMainMesh(gl, this._meshMarmaraCampus, this._mModel, WHITE_TINT, ZERO_EMISSIVE, useModernLighting ? 32 : 20, useModernLighting ? 0.24 : 0.14, false, useModernLighting ? 0.18 : 0.0, useModernLighting ? 7.0 : 0.0);
      if (useModernLighting) {
        this._drawMainMesh(gl, this._meshMarmaraTrees, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 6, 0.04, false);
        this._drawMainMesh(gl, this._meshMarmaraAlsHardware, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 18, 0.22, false);
        this._drawMainMesh(gl, this._meshMarmaraAlsLamps, this._mModel, WHITE_TINT, this._papiWhiteEmissive, 12, 0.08, false);
      }
      mat4Identity(this._mModel);
      this._drawMainMesh(gl, this._meshPapiHousing, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 16, 0.18, false);
      const papiStates = computePapiLights(simState?.pose);
      for (let i = 0; i < 4; i++) {
        const isWhite = papiStates[i];
        this._vec3Scratch[0] = -16.8 + i * 1.25; this._vec3Scratch[1] = 0.28; this._vec3Scratch[2] = 82.46;
        mat4Translate(this._mModel, this._vec3Scratch, this._mPart);
        this._drawMainMesh(gl, this._meshPapiLamp, this._mPart, isWhite ? this._papiWhiteTint : this._papiRedTint, isWhite ? this._papiWhiteEmissive : this._papiRedEmissive, 24, 0.3, false);
      }
      mat4Identity(this._mModel);
    } else if (mapCfg.mapStyle === 4) {
      // Real RTE Külliyesi already rendered via _renderRteWorld (skip default airfield runway/buildings)
    } else {
      const isValley = mapCfg.mapStyle === 2;
      this._drawMainMesh(gl, isValley ? this._meshValleyMountains : this._meshModernMountains, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 10, 0.05, false, 0.0, useModernLighting ? 6.0 : 0.0);
      if (useModernLighting && effTexEnabled > 0.5) {
        gl.activeTexture(tex0);
        gl.bindTexture(gl.TEXTURE_2D, this._runwayModernTex);
        gl.uniform1i(this._uMain.tex, 0);
        gl.uniform1f(this._uMain.runwayMaterial, 1);
        this._drawMainMesh(gl, this._meshModernRunway, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 14, 0.10, true);
      } else {
        gl.uniform1f(this._uMain.runwayMaterial, 1);
        this._drawMainMesh(gl, this._meshRunway, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 12, 0.08, false, 0.0);
      }
      gl.uniform1f(this._uMain.runwayMaterial, 0);
      this._drawMainMesh(gl, this._meshBuildings, this._mModel, WHITE_TINT, ZERO_EMISSIVE, useModernLighting ? 36 : 24, useModernLighting ? 0.28 : 0.18, false, useModernLighting ? 0.25 : 0.0, useModernLighting ? 7.0 : 0.0);
      this._drawMainMesh(gl, isValley ? this._meshValleyExtras : this._meshModernExtras, this._mModel, WHITE_TINT, ZERO_EMISSIVE, useModernLighting ? 28 : 20, useModernLighting ? 0.22 : 0.14, false, useModernLighting ? 0.14 : 0.0, useModernLighting ? 7.0 : 0.0);
      if (useModernLighting) {
        this._drawMainMesh(gl, isValley ? this._meshValleyTrees : this._meshModernTrees, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 6, 0.04, false);
      }
      this._vec3Scratch[0] = -44; this._vec3Scratch[1] = 14.85; this._vec3Scratch[2] = 12;
      mat4Translate(this._mModel, this._vec3Scratch, this._mPart);
      mat4RotateY(this._mPart, (this._timeS * 0.9) % (Math.PI * 2), this._mPart);
      this._drawMainMesh(gl, this._meshModernRadar, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.45, false, 0.20, 4.0);
      mat4Identity(this._mModel);
      this._drawMainMesh(gl, this._meshPapiHousing, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 16, 0.18, false);
      const papiStates = computePapiLights(simState?.pose);
      for (let i = 0; i < 4; i++) {
        const isWhite = papiStates[i];
        this._vec3Scratch[0] = -16.8 + i * 1.25; this._vec3Scratch[1] = 0.28; this._vec3Scratch[2] = 82.46;
        mat4Translate(this._mModel, this._vec3Scratch, this._mPart);
        this._drawMainMesh(gl, this._meshPapiLamp, this._mPart, isWhite ? this._papiWhiteTint : this._papiRedTint, isWhite ? this._papiWhiteEmissive : this._papiRedEmissive, 24, 0.3, false);
      }
      mat4Identity(this._mModel);
    }

    if (mapCfg.mapStyle !== 4) {
      if (useModernLighting) {
        this._emissiveScratch[0] = 3.8; this._emissiveScratch[1] = 3.8; this._emissiveScratch[2] = 3.8;
        this._drawMainMesh(gl, this._meshRunwayLights, this._mModel, WHITE_TINT, this._emissiveScratch, 24, 0.3, false, 0.04, 12.0);
        // Rooftop red obstruction beacons on ATC tower, hangar & twin buildings
        if (this._meshObsBeacon) {
          const obsPulse = 0.45 + 0.55 * Math.pow(0.5 + 0.5 * Math.sin(this._timeS * 3.8), 3.0);
          this._emissiveScratch[0] = 6.2 * obsPulse; this._emissiveScratch[1] = 0.26 * obsPulse; this._emissiveScratch[2] = 0.14 * obsPulse;
          const obsPositions = mapCfg.mapStyle === 3
            ? [[75, 32.5, -40], [100, 40.5, -40]]
            : [[-44, 15.65, 12], [-38.5, 7.8, -12.5], [-53.5, 7.8, -31.5], [75, 32.5, -40], [100, 40.5, -40]];
          for (const op of obsPositions) {
            mat4Translate(this._mModel, op, this._mPart);
            this._drawMainMesh(gl, this._meshObsBeacon, this._mPart, WHITE_TINT, this._emissiveScratch, 24, 0.5, false);
          }
        }
      } else {
        this._emissiveScratch[0] = 0.45; this._emissiveScratch[1] = 0.45; this._emissiveScratch[2] = 0.45;
        this._drawMainMesh(gl, this._meshRunwayLights, this._mModel, WHITE_TINT, this._emissiveScratch, 24, 0.3, false);
      }

      gl.activeTexture(tex0);
      gl.bindTexture(gl.TEXTURE_2D, this._signsTexture);
      gl.uniform1i(this._uMain.tex, 0);
      this._drawMainMesh(gl, this._meshSigns, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 16, 0.15, true);

      const ws = computeWindsockTransform(simState?.velocity, this._timeS);
      mat4Identity(this._mModel);
      mat4Translate(this._mModel, ws.positionWebgl, this._mModel);
      this._drawMainMesh(gl, this._meshWindsockMast, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 16, 0.2, false);
      mat4Identity(this._mPart);
      mat4Translate(this._mPart, [14, 4.46, 85], this._mPart);
      mat4RotateY(this._mPart, ws.yawRad, this._mPart);
      for (let i = 0; i < 5; i++) {
        mat4RotateX(this._mPart, ws.segmentAnglesRad[i], this._mPart);
        this._drawMainMesh(gl, this._meshWindsockSegs[i], this._mPart, WHITE_TINT, ZERO_EMISSIVE, 10, 0.1, false, 0.04, useModernLighting ? 10.0 : 0.0);
        mat4Translate(this._mPart, [0, 0, 0.34], this._mPart);
      }
    }

    const targetUav = this.scenarioObjects.targetUav;
    const drawLegacyBlobShadow = !isReflectionPass && (!useModernLighting || (!this._hasShadowFbo && this._shadowsEnabled));
    if (drawLegacyBlobShadow) {
      const shadowGroundY = (pose) => {
        if (mapCfg.mapStyle !== 4) return 0;
        let sx = 0, sz = 0;
        if (pose && isFiniteVec3(pose.webglPos)) {
          sx = Number(pose.webglPos[0]);
          sz = Number(pose.webglPos[2]);
        } else if (pose) {
          const wp = aerospaceToWebgl(pose);
          sx = wp[0];
          sz = wp[2];
        }
        return this.getTerrainHeight(sx, sz);
      };
      const gyMain = shadowGroundY(simState?.pose);
      const shadowParams = computeGroundShadowParams(simState?.pose, this._geom, gyMain);
      computeGroundShadowMatrix(simState?.pose, this._geom, this._mModel, gyMain);
      gl.useProgram(this._progShadow);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -2);
      gl.uniformMatrix4fv(this._uShadow.viewProj, false, viewProj);
      gl.uniformMatrix4fv(this._uShadow.model, false, this._mModel);
      gl.uniform1f(this._uShadow.blur, shadowParams.blur);
      gl.uniform1f(this._uShadow.alpha, shadowParams.alpha);
      gl.bindVertexArray(this._meshShadow.vao);
      if (!impact) gl.drawElements(gl.TRIANGLES, this._meshShadow.count, this._meshShadow.indexType, 0);
      if (targetUav) {
        const gyTarget = shadowGroundY(targetUav);
        const tShadow = computeGroundShadowParams(targetUav, null, gyTarget);
        computeGroundShadowMatrix(targetUav, null, this._mModel, gyTarget);
        gl.uniformMatrix4fv(this._uShadow.model, false, this._mModel);
        gl.uniform1f(this._uShadow.blur, tShadow.blur);
        gl.uniform1f(this._uShadow.alpha, tShadow.alpha);
        gl.drawElements(gl.TRIANGLES, this._meshShadow.count, this._meshShadow.indexType, 0);
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // Aircraft & target UAV (drawn in both reflection and main passes; reflection reflects UAV even from FPV)
    this._drawAircraftGeometry(gl, simState, impact, useModernLighting, false, targetUav, tex0, isReflectionPass);

    // Sky dome drawn LAST at far depth (clip.xyww + LEQUAL) so occluded pixels skip cloud/fog shading
    gl.activeTexture(tex0 + 1);
    if (this._shadowTexIsArray || useShadowMap) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this._shadowFallbackTex);
    }
    gl.activeTexture(tex0);
    gl.useProgram(this._progSky);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    mat4Identity(this._mModel);
    mat4Translate(this._mModel, camEye, this._mModel);
    gl.uniformMatrix4fv(this._uSky.viewProj, false, viewProj);
    gl.uniformMatrix4fv(this._uSky.model, false, this._mModel);
    gl.uniform3fv(this._uSky.sunDir, this._vSunDir);
    gl.uniform3fv(this._uSky.fogColor, this._vFogColor);
    gl.uniform1f(this._uSky.time, this._timeS);
    if (this._uSky.mapStyle !== null && this._uSky.mapStyle !== undefined) gl.uniform1f(this._uSky.mapStyle, mapCfg.mapStyle);
    if (this._uSky.graphicsQuality !== null && this._uSky.graphicsQuality !== undefined) gl.uniform1f(this._uSky.graphicsQuality, useModernLighting ? 1.0 : 0.0);
    if (this._uSky.cloudCover !== null && this._uSky.cloudCover !== undefined) gl.uniform1f(this._uSky.cloudCover, effCloudCover);
    if (this._uSky.duskFactor !== null && this._uSky.duskFactor !== undefined) gl.uniform1f(this._uSky.duskFactor, effDusk);
    if (this._uSky.nightFactor !== null && this._uSky.nightFactor !== undefined) gl.uniform1f(this._uSky.nightFactor, effNight);
    if (this._uSky.camPos !== null && this._uSky.camPos !== undefined) gl.uniform3fv(this._uSky.camPos, camPos);
    if (this._uSky.shadowCamPos !== null && this._uSky.shadowCamPos !== undefined) gl.uniform3fv(this._uSky.shadowCamPos, shadowCamPos);
    if (this._uSky.camForward !== null && this._uSky.camForward !== undefined) gl.uniform3fv(this._uSky.camForward, this._vCamForward);
    if (this._uSky.useShadowMap !== null && this._uSky.useShadowMap !== undefined) gl.uniform1f(this._uSky.useShadowMap, useShadowMap ? 1.0 : 0.0);
    if (this._uSky.shadowsEnabled !== null && this._uSky.shadowsEnabled !== undefined) gl.uniform1f(this._uSky.shadowsEnabled, effShadowsEnabled);
    if (this._uSky.shadowMaxDist !== null && this._uSky.shadowMaxDist !== undefined) gl.uniform1f(this._uSky.shadowMaxDist, effShadowMaxDistScene);
    if (this._uSky.diagMode !== null && this._uSky.diagMode !== undefined) gl.uniform1f(this._uSky.diagMode, effDiag);
    if (this._uSky.lightViewProj !== null && this._uSky.lightViewProj !== undefined) gl.uniformMatrix4fv(this._uSky.lightViewProj, false, this._csmLightViewProjFlat);
    if (this._uSky.cascadeSplits !== null && this._uSky.cascadeSplits !== undefined) gl.uniform4fv(this._uSky.cascadeSplits, this._csmSplits);
    if (this._uSky.hdrOutput !== null && this._uSky.hdrOutput !== undefined) gl.uniform1f(this._uSky.hdrOutput, hdrOutput);
    this._uploadVolFogUniforms(gl, this._uVolFogSky, { effVolFogEnabled, volFogInline: effVolFogInline, isReflectionPass, waterHeight });
    gl.bindVertexArray(this._meshSky.vao);
    gl.drawElements(gl.TRIANGLES, this._meshSky.count, this._meshSky.indexType, 0);
    this._perfStats.drawCalls++;
    this._perfStats.triangles += Math.floor((this._meshSky.count || 0) / 3);
    gl.depthMask(true);
  }

  _runHalfResVolFogPass(gl, mapCfg, opts) {
    const { useShadowMap, effShadowsEnabled, effVolFogEnabled, effNight, effDusk, waterHeight, tex0 } = opts;
    mat4Invert(this._mViewProj, this._mInvViewProj);
    const effShadowMaxDist = mapCfg.mapStyle === 4 ? RTE_SCALE_PROFILE.shadowMaxDistance : this._shadowConfig.maxDistance;
    const warmTint = (mapCfg.mapStyle === 2) ? 1.0 : (mapCfg.mapStyle === 4 ? effDusk * 0.6 : 0.0);

    // 1) Raymarch volumetric fog ONCE at quarter resolution into _volFogFbo (zero overdraw!)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._volFogFbo);
    gl.viewport(0, 0, this._volFogWidth, this._volFogHeight);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this._progVolFog);
    gl.activeTexture(tex0);
    gl.bindTexture(gl.TEXTURE_2D, this._hdrSceneDepthTex);
    gl.activeTexture(tex0 + 1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
    if (this._uVolFogPass.invViewProj) gl.uniformMatrix4fv(this._uVolFogPass.invViewProj, false, this._mInvViewProj);
    if (this._uVolFogPass.camPos) gl.uniform3fv(this._uVolFogPass.camPos, this._vCamPos);
    if (this._uVolFogPass.shadowCamPos) gl.uniform3fv(this._uVolFogPass.shadowCamPos, this._vCamPos);
    if (this._uVolFogPass.camForward) gl.uniform3fv(this._uVolFogPass.camForward, this._vCamForward);
    if (this._uVolFogPass.sunDir) gl.uniform3fv(this._uVolFogPass.sunDir, this._vSunDir);
    if (this._uVolFogPass.time) gl.uniform1f(this._uVolFogPass.time, this._timeS);
    if (this._uVolFogPass.nightFactor) gl.uniform1f(this._uVolFogPass.nightFactor, effNight);
    if (this._uVolFogPass.warmTint) gl.uniform1f(this._uVolFogPass.warmTint, warmTint);
    if (this._uVolFogPass.useShadowMap) gl.uniform1f(this._uVolFogPass.useShadowMap, useShadowMap ? 1.0 : 0.0);
    if (this._uVolFogPass.shadowsEnabled) gl.uniform1f(this._uVolFogPass.shadowsEnabled, effShadowsEnabled);
    if (this._uVolFogPass.shadowMaxDist) gl.uniform1f(this._uVolFogPass.shadowMaxDist, effShadowMaxDist);
    if (this._uVolFogPass.lightViewProj) gl.uniformMatrix4fv(this._uVolFogPass.lightViewProj, false, this._csmLightViewProjFlat);
    if (this._uVolFogPass.cascadeSplits) gl.uniform4fv(this._uVolFogPass.cascadeSplits, this._csmSplits);
    this._uploadVolFogUniforms(gl, this._uVolFogPassCommon, { effVolFogEnabled, volFogInline: 1.0, isReflectionPass: false, waterHeight });
    gl.bindVertexArray(this._meshFullscreenTri.vao);
    gl.drawElements(gl.TRIANGLES, this._meshFullscreenTri.count, this._meshFullscreenTri.indexType, 0);
    this._perfStats.drawCalls++;

    // 2) Edge-preserving bilateral tent upsample & composite (dst = dst * vf.a + vf.rgb) straight back into _hdrSceneFbo
    gl.activeTexture(tex0);
    gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._hdrSceneFbo);
    gl.viewport(0, 0, this.webglCanvas.width, this.webglCanvas.height);
    gl.useProgram(this._progBlitFog);
    gl.bindTexture(gl.TEXTURE_2D, this._volFogTex);
    if (this._uBlitFogTexelSize !== null && this._uBlitFogTexelSize !== undefined) {
      gl.uniform2f?.(this._uBlitFogTexelSize, 1.0 / Math.max(1, this._volFogWidth), 1.0 / Math.max(1, this._volFogHeight));
    }
    gl.enable(gl.BLEND);
    if (typeof gl.blendFuncSeparate === 'function') {
      gl.blendFuncSeparate(gl.ONE, gl.SRC_ALPHA, gl.ZERO, gl.ONE);
    } else {
      gl.blendFunc(gl.ONE, gl.SRC_ALPHA);
    }
    gl.drawElements(gl.TRIANGLES, this._meshFullscreenTri.count, this._meshFullscreenTri.indexType, 0);
    this._perfStats.drawCalls++;
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.enable(gl.DEPTH_TEST);
  }

  _renderRteWorld(gl, viewProj, clipPlane, camPos, shadowCamPos, mapCfg, useShadowMap, effShadowsEnabled, effVolFogEnabled, effVolFogInline, hdrOutput, effDiag, tex0, isReflectionPass, waterHeight) {
    gl.useProgram(this._progRte);
    gl.uniformMatrix4fv(this._uRte.viewProj, false, viewProj);
    gl.uniform4fv(this._uRte.clipPlane, clipPlane);
    gl.uniform3fv(this._uRte.sunDir, this._vSunDir);
    gl.uniform3fv(this._uRte.camPos, camPos);
    gl.uniform3fv(this._uRte.shadowCamPos, shadowCamPos);
    gl.uniform3fv(this._uRte.camForward, this._vCamForward);
    gl.uniform3fv(this._uRte.fogColor, this._vFogColor);
    gl.uniform1f(this._uRte.fogDensity, mapCfg.fogDensity);
    gl.uniform1f(this._uRte.time, this._timeS);
    gl.uniform1f(this._uRte.duskFactor, this._effDuskFrame || 0.0);
    gl.uniform1f(this._uRte.nightFactor, this._effNightFrame || 0.0);
    gl.uniform1f(this._uRte.useShadowMap, useShadowMap ? 1.0 : 0.0);
    gl.uniform1f(this._uRte.shadowsEnabled, effShadowsEnabled);
    gl.uniform1f(this._uRte.shadowTexel, 1.0 / this._shadowSize);
    gl.uniform1f(this._uRte.shadowMaxDist, mapCfg.mapStyle === 4 ? RTE_SCALE_PROFILE.shadowMaxDistance : this._shadowConfig.maxDistance);
    gl.uniform1f(this._uRte.shadowPcfRadius, this._shadowConfig.pcfRadius);
    if (this._uRte.lightViewProj) gl.uniformMatrix4fv(this._uRte.lightViewProj, false, this._csmLightViewProjFlat);
    if (this._uRte.cascadeSplits) gl.uniform4fv(this._uRte.cascadeSplits, this._csmSplits);
    if (this._uRte.cascadeTexelWorld) gl.uniform4fv(this._uRte.cascadeTexelWorld, this._csmTexelWorld);
    gl.uniform1f(this._uRte.hdrOutput, hdrOutput);
    if (this._uRte.diagMode !== null && this._uRte.diagMode !== undefined) {
      gl.uniform1f(this._uRte.diagMode, effDiag);
    }
    this._uploadVolFogUniforms(gl, this._uVolFogRte, { effVolFogEnabled, volFogInline: effVolFogInline, isReflectionPass, waterHeight });
    gl.activeTexture(tex0 + 1);
    if (this._shadowTexIsArray || useShadowMap) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this._shadowFallbackTex);
    }
    gl.activeTexture(tex0);

    // 1) Static batched campus geometry (frustum culled + distance cull for SURROUNDING + back-face culling for closed CCW solids)
    const canBackCull = !isReflectionPass && typeof gl.CULL_FACE === 'number' && typeof gl.BACK === 'number' && typeof gl.cullFace === 'function';
    if (canBackCull) {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
    }
    const isSimpleMode = this.graphicsQuality === 'simple';
    const effSurrCull = isSimpleMode ? 1100.0 : RTE_SCALE_PROFILE.surroundingCullDist;
    gl.uniform1f(this._uRte.instanced, 0.0);
    gl.vertexAttrib4f?.(4, 0, 0, 0, 0);
    gl.vertexAttrib2f?.(5, 1, 0);
    for (let i = 0; i < this._rteBatches.length; i++) {
      const b = this._rteBatches[i];
      if (!aabbIntersectsFrustum(b.boundsMin, b.boundsMax, this._camFrustumPlanes)) {
        this._perfStats.culledBatches++;
        continue;
      }
      if (b.preset === 2 && b.boundsMin && b.boundsMax) {
        const cx = 0.5 * (b.boundsMin[0] + b.boundsMax[0]);
        const cy = 0.5 * (b.boundsMin[1] + b.boundsMax[1]);
        const cz = 0.5 * (b.boundsMin[2] + b.boundsMax[2]);
        const rx = 0.5 * (b.boundsMax[0] - b.boundsMin[0]);
        const rz = 0.5 * (b.boundsMax[2] - b.boundsMin[2]);
        const dNearest = Math.hypot(cx - camPos[0], cy - camPos[1], cz - camPos[2]) - Math.hypot(rx, rz);
        if (dNearest > effSurrCull) {
          this._perfStats.culledBatches++;
          continue;
        }
      }
      gl.uniform1f(this._uRte.rtePreset, b.preset);
      gl.bindVertexArray(b.vao);
      const useRoadOffset = (b.preset >= 10 && b.preset <= 12 && typeof gl.POLYGON_OFFSET_FILL === 'number' && typeof gl.polygonOffset === 'function');
      if (useRoadOffset) {
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-1.5, -2.5);
      }
      gl.drawElements(gl.TRIANGLES, b.count, b.indexType, 0);
      if (useRoadOffset) {
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }
      this._perfStats.drawCalls++;
      this._perfStats.triangles += b.triCount || 0;
    }
    // 2) Real OSM Mosque silhouettes (domes, drums, semi-domes, minarets)
    if (this._rteMosqueBatch) {
      if (aabbIntersectsFrustum(this._rteMosqueBatch.boundsMin, this._rteMosqueBatch.boundsMax, this._camFrustumPlanes)) {
        gl.uniform1f(this._uRte.rtePreset, this._rteMosqueBatch.preset);
        gl.bindVertexArray(this._rteMosqueBatch.vao);
        gl.drawElements(gl.TRIANGLES, this._rteMosqueBatch.count, this._rteMosqueBatch.indexType, 0);
        this._perfStats.drawCalls++;
        this._perfStats.triangles += this._rteMosqueBatch.triCount || 0;
      } else {
        this._perfStats.culledBatches++;
      }
    }
    // 3) Cull and compact before submission, retaining one draw per visible prop group.
    if (this._campusPropsEnabled && typeof gl.drawElementsInstanced === 'function') {
      gl.uniform1f(this._uRte.instanced, 1.0);
      const keys = Object.keys(this._rteInstGroups);
      let cullActive = canBackCull;
      for (let i = 0; i < keys.length; i++) {
        const gKey = keys[i];
        const g = this._rteInstGroups[gKey];
        if (!g || !g.instanceCount) continue;
        const skipDetail = isSimpleMode && (gKey === 'hvac' || gKey === 'skylights' || gKey === 'cars' || gKey === 'solarRacks' || gKey === 'beacons' || gKey === 'mosqueLights' || gKey === 'flagpoles');
        const count = skipDetail || !aabbIntersectsFrustum(g.boundsMin, g.boundsMax, this._camFrustumPlanes)
          ? 0 : this._prepareRteInstances(gl, g, camPos, this._camFrustumPlanes);
        this._perfStats.culledInstances += g.instanceCount - count;
        if (!count) {
          this._perfStats.culledBatches++;
          continue;
        }
        if (canBackCull) {
          const wantCull = !(gKey === 'trees' || gKey === 'treesConifer' || gKey === 'treesPurple');
          if (wantCull !== cullActive) {
            if (wantCull) gl.enable(gl.CULL_FACE);
            else gl.disable(gl.CULL_FACE);
            cullActive = wantCull;
          }
        }
        gl.uniform1f(this._uRte.rtePreset, g.preset);
        gl.bindVertexArray(g.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, g.count, g.indexType, 0, count);
        this._perfStats.visibleInstances += count;
        this._perfStats.drawCalls++;
        this._perfStats.triangles += (g.triCount || 0) * count;
      }
      if (canBackCull && cullActive) gl.disable(gl.CULL_FACE);
    } else if (canBackCull) {
      gl.disable(gl.CULL_FACE);
    }
    // 4) Offline high-res Millî Teknoloji Atölyesi (TH4) + Campus Building Code plaques + MTA forecourt Y-billboard cutout (reusing _progRteSign)
    const signDraws = [];
    if (this._rteMtaSignMesh && this._rteMtaSignTex) signDraws.push([this._rteMtaSignMesh, this._rteMtaSignTex, false]);
    if (this._rteCodeSignMesh && this._rteCodeSignTex) signDraws.push([this._rteCodeSignMesh, this._rteCodeSignTex, false]);
    if (this._rteMtaFriendsMesh && this._rteMtaFriendsTex) signDraws.push([this._rteMtaFriendsMesh, this._rteMtaFriendsTex, true]);
    if (this._rteM5MeetingData && this._rteM5MeetingTex) {
      for (let mi = 0; mi < this._rteM5MeetingData.length; mi++) {
        signDraws.push([this._rteM5MeetingData[mi].mesh, this._rteM5MeetingTex, true]);
      }
    }
    const drawM5Logo = Boolean(this._rteM5LogoMesh && this._rteM5LogoTex &&
      aabbIntersectsFrustum(this._rteM5LogoMesh.boundsMin, this._rteM5LogoMesh.boundsMax, this._camFrustumPlanes));
    const drawFriendsShadow = Boolean(this._rteMtaFriendsShadowMesh && this._rteMtaFriendsShadowTex &&
      aabbIntersectsFrustum(this._rteMtaFriendsShadowMesh.boundsMin, this._rteMtaFriendsShadowMesh.boundsMax, this._camFrustumPlanes));
    const drawM5Shadows = Boolean(this._rteM5MeetingData && this._rteMtaFriendsShadowTex);
    if ((signDraws.length > 0 || drawFriendsShadow || drawM5Logo || drawM5Shadows) && this._progRteSign && this._uRteSign) {
      let boundSignProg = false;
      let modelIsIdentity = false;
      const setModelIdentity = () => {
        if (this._uRteSign.model && !modelIsIdentity) {
          gl.uniformMatrix4fv(this._uRteSign.model, false, this._rteSignIdentityMat);
          modelIsIdentity = true;
        }
      };
      const ensureSignProg = () => {
        if (boundSignProg) return;
        gl.useProgram(this._progRteSign);
        gl.uniformMatrix4fv(this._uRteSign.viewProj, false, viewProj);
        gl.uniform4fv(this._uRteSign.clipPlane, clipPlane);
        gl.uniform3fv(this._uRteSign.sunDir, this._vSunDir);
        gl.uniform3fv(this._uRteSign.camPos, camPos);
        gl.uniform3fv(this._uRteSign.fogColor, this._vFogColor);
        gl.uniform1f(this._uRteSign.fogDensity, mapCfg.fogDensity);
        gl.uniform1f(this._uRteSign.fogMaxDist, mapCfg.mapStyle === 4 ? RTE_SCALE_PROFILE.fogMaxDist : this._volFogConfig.maxDist);
        gl.uniform1f(this._uRteSign.duskFactor, this._effDuskFrame || 0.0);
        gl.uniform1f(this._uRteSign.nightFactor, this._effNightFrame || 0.0);
        gl.uniform1f(this._uRteSign.hdrOutput, hdrOutput);
        setModelIdentity();
        if (canBackCull) {
          gl.enable(gl.CULL_FACE);
          gl.cullFace(gl.BACK);
        }
        gl.activeTexture(tex0);
        boundSignProg = true;
      };
      for (let sd = 0; sd < signDraws.length; sd++) {
        const [mesh, tex, isBillboard] = signDraws[sd];
        if (!aabbIntersectsFrustum(mesh.boundsMin, mesh.boundsMax, this._camFrustumPlanes)) {
          this._perfStats.culledBatches++;
          continue;
        }
        ensureSignProg();
        if (isBillboard && this._uRteSign.model && mesh.anchor && mesh.normal) {
          const ax = mesh.anchor[0], az = mesh.anchor[2];
          const dx = camPos[0] - ax, dz = camPos[2] - az;
          const dl = Math.hypot(dx, dz);
          if (dl > 1e-3) {
            const nCamX = dx / dl, nCamZ = dz / dl;
            const n0x = mesh.normal[0], n0z = mesh.normal[2];
            const c = n0x * nCamX + n0z * nCamZ;
            const s = n0z * nCamX - n0x * nCamZ;
            const m = this._rteFriendsModelMat;
            m[0] = c;  m[1] = 0; m[2] = -s; m[3] = 0;
            m[4] = 0;  m[5] = 1; m[6] = 0;  m[7] = 0;
            m[8] = s;  m[9] = 0; m[10] = c; m[11] = 0;
            m[12] = ax - (c * ax + s * az);
            m[13] = 0;
            m[14] = az - (-s * ax + c * az);
            m[15] = 1;
            gl.uniformMatrix4fv(this._uRteSign.model, false, m);
            modelIsIdentity = false;
          } else {
            setModelIdentity();
          }
        } else {
          setModelIdentity();
        }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.bindVertexArray(mesh.vao);
        gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0);
        this._perfStats.drawCalls++;
        this._perfStats.triangles += mesh.triCount || 0;
      }
      if (drawM5Logo) {
        ensureSignProg();
        setModelIdentity();
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        const hasPolyOff = typeof gl.polygonOffset === 'function' && gl.POLYGON_OFFSET_FILL !== undefined;
        if (hasPolyOff) {
          gl.enable(gl.POLYGON_OFFSET_FILL);
          gl.polygonOffset(-3.0, -3.0);
        }
        gl.bindTexture(gl.TEXTURE_2D, this._rteM5LogoTex);
        gl.bindVertexArray(this._rteM5LogoMesh.vao);
        gl.drawElements(gl.TRIANGLES, this._rteM5LogoMesh.count, this._rteM5LogoMesh.indexType, 0);
        this._perfStats.drawCalls++;
        this._perfStats.triangles += this._rteM5LogoMesh.triCount || 0;
        if (hasPolyOff) {
          gl.polygonOffset(0.0, 0.0);
          gl.disable(gl.POLYGON_OFFSET_FILL);
        }
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      if (drawFriendsShadow || drawM5Shadows) {
        ensureSignProg();
        setModelIdentity();
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.bindTexture(gl.TEXTURE_2D, this._rteMtaFriendsShadowTex);
        if (drawFriendsShadow) {
          gl.bindVertexArray(this._rteMtaFriendsShadowMesh.vao);
          gl.drawElements(gl.TRIANGLES, this._rteMtaFriendsShadowMesh.count, this._rteMtaFriendsShadowMesh.indexType, 0);
        }
        if (drawM5Shadows) {
          for (let mi = 0; mi < this._rteM5MeetingData.length; mi++) {
            const sh = this._rteM5MeetingData[mi].shadow;
            if (!aabbIntersectsFrustum(sh.boundsMin, sh.boundsMax, this._camFrustumPlanes)) continue;
            gl.bindVertexArray(sh.vao);
            gl.drawElements(gl.TRIANGLES, sh.count, sh.indexType, 0);
          }
        }
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      if (boundSignProg) {
        if (canBackCull) gl.disable(gl.CULL_FACE);
        gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
      }
    }
    gl.bindVertexArray(null);
  }

  _drawCampusLabelsHud(ctx, w, h) {
    if (!this._campusLabelsEnabled || !this._rteLandmarks || this._rteLandmarks.length === 0) return;
    const m = this._mViewProj;
    const cam = this._vCamPos;
    const items = [];
    const seenNames = new Set();
    for (let i = 0; i < this._rteLandmarks.length; i++) {
      const lm = this._rteLandmarks[i];
      if (!lm?.name || seenNames.has(lm.name)) continue;
      seenNames.add(lm.name);
      const wx = lm.x, wy = (lm.y || 0) + 8.0, wz = lm.z;
      const cw = m[3] * wx + m[7] * wy + m[11] * wz + m[15];
      if (cw <= 0.5) continue;
      const cx = (m[0] * wx + m[4] * wy + m[8] * wz + m[12]) / cw;
      const cy = (m[1] * wx + m[5] * wy + m[9] * wz + m[13]) / cw;
      if (cx < -0.92 || cx > 0.92 || cy < -0.88 || cy > 0.88) continue;
      const sx = (cx * 0.5 + 0.5) * w;
      const sy = (0.5 - cy * 0.5) * h;
      const dist = Math.hypot(wx - cam[0], wy - cam[1], wz - cam[2]);
      items.push({ name: lm.name, dist, sx, sy });
    }
    items.sort((a, b) => a.dist - b.dist);
    ctx.save();
    ctx.font = 'bold 10.5px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const placed = [];
    const maxShown = 10;
    for (let i = 0; i < items.length && placed.length < maxShown; i++) {
      const it = items[i];
      const lbl = `${it.name} · ${Math.round(it.dist)} m`;
      const tw = (ctx.measureText?.(lbl)?.width || lbl.length * 6.4) + 14;
      const bh = 18;
      const x0 = clamp(it.sx - tw * 0.5, 6, Math.max(6, w - tw - 6));
      const y0 = clamp(it.sy - bh * 0.5, 48, Math.max(48, h - bh - 28));
      const overlaps = placed.some(p => x0 < p.x1 + 6 && x0 + tw > p.x0 - 6 && y0 < p.y1 + 4 && y0 + bh > p.y0 - 4);
      if (overlaps) continue;
      placed.push({ x0, y0, x1: x0 + tw, y1: y0 + bh });
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.fillRect(x0, y0, tw, bh);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.62)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, y0, tw, bh);
      ctx.fillStyle = '#e0f2fe';
      ctx.fillText(lbl, x0 + tw * 0.5, y0 + bh * 0.5);
    }
    ctx.restore();
  }

  _drawWaterSurface(gl, mapCfg, opts) {
    const {
      waterHeight,
      useShadowMap,
      effShadowsEnabled,
      effVolFogEnabled = 0.0,
      volFogInline = effVolFogEnabled,
      hdrOutput = 0.0,
      effNight,
      effCloudCover,
      effDiag,
      planarEnabled,
      tex0,
    } = opts;
    if (!this._progWater) return;
    const isMarmara = mapCfg.mapStyle === 3;
    const waterMesh = isMarmara ? this._meshMarmaraWater : this._meshPondWater;
    if (!waterMesh) return;

    gl.useProgram(this._progWater);
    mat4Identity(this._mModel);
    gl.uniformMatrix4fv(this._uWater.viewProj, false, this._mViewProj);
    gl.uniformMatrix4fv(this._uWater.reflViewProj, false, this._mReflViewProj);
    gl.uniformMatrix4fv(this._uWater.model, false, this._mModel);
    gl.uniform3fv(this._uWater.sunDir, this._vSunDir);
    gl.uniform3fv(this._uWater.camPos, this._vCamPos);
    if (this._uWater.shadowCamPos !== null && this._uWater.shadowCamPos !== undefined) {
      gl.uniform3fv(this._uWater.shadowCamPos, this._vCamPos);
    }
    if (this._uWater.camForward !== null && this._uWater.camForward !== undefined) {
      gl.uniform3fv(this._uWater.camForward, this._vCamForward);
    }
    gl.uniform3fv(this._uWater.fogColor, this._vFogColor);
    gl.uniform1f(this._uWater.fogDensity, mapCfg.fogDensity);
    gl.uniform1f(this._uWater.time, this._timeS);
    gl.uniform1f(this._uWater.camNear, this._camState.near);
    gl.uniform1f(this._uWater.camFar, this._camState.far);
    gl.uniform1f(this._uWater.waterHeight, waterHeight);
    gl.uniform1f(this._uWater.planarEnabled, planarEnabled ? 1.0 : 0.0);
    gl.uniform1f(this._uWater.waterMode, isMarmara ? 1.0 : 0.0);
    gl.uniform1f(this._uWater.nightFactor, effNight);
    gl.uniform1f(this._uWater.cloudCover, effCloudCover);
    gl.uniform1f(this._uWater.diagMode, effDiag);
    if (this._uWater.useShadowMap !== null && this._uWater.useShadowMap !== undefined) {
      gl.uniform1f(this._uWater.useShadowMap, useShadowMap ? 1.0 : 0.0);
      gl.uniform1f(this._uWater.shadowTexel, 1.0 / this._shadowSize);
    }
    if (this._uWater.shadowsEnabled !== null && this._uWater.shadowsEnabled !== undefined) {
      gl.uniform1f(this._uWater.shadowsEnabled, effShadowsEnabled);
    }
    if (this._uWater.shadowMaxDist !== null && this._uWater.shadowMaxDist !== undefined) {
      gl.uniform1f(this._uWater.shadowMaxDist, this._shadowConfig.maxDistance);
    }
    if (this._uWater.shadowPcfRadius !== null && this._uWater.shadowPcfRadius !== undefined) {
      gl.uniform1f(this._uWater.shadowPcfRadius, this._shadowConfig.pcfRadius);
    }
    if (this._uWater.lightViewProj !== null && this._uWater.lightViewProj !== undefined) {
      gl.uniformMatrix4fv(this._uWater.lightViewProj, false, this._csmLightViewProjFlat);
    }
    if (this._uWater.cascadeSplits !== null && this._uWater.cascadeSplits !== undefined) {
      gl.uniform4fv(this._uWater.cascadeSplits, this._csmSplits);
    }
    if (this._uWater.cascadeTexelWorld !== null && this._uWater.cascadeTexelWorld !== undefined) {
      gl.uniform4fv(this._uWater.cascadeTexelWorld, this._csmTexelWorld);
    }
    if (this._uWater.mapStyle !== null && this._uWater.mapStyle !== undefined) {
      gl.uniform1f(this._uWater.mapStyle, mapCfg.mapStyle);
    }
    if (this._uWater.hdrOutput !== null && this._uWater.hdrOutput !== undefined) {
      gl.uniform1f(this._uWater.hdrOutput, hdrOutput);
    }
    this._uploadVolFogUniforms(gl, this._uVolFogWater, { effVolFogEnabled, volFogInline, isReflectionPass: false, waterHeight });

    gl.activeTexture(tex0);
    gl.bindTexture(gl.TEXTURE_2D, planarEnabled && this._reflColorTex ? this._reflColorTex : this._whiteFallbackTex);
    gl.activeTexture(tex0 + 1);
    gl.bindTexture(gl.TEXTURE_2D, planarEnabled && this._sceneColorTex ? this._sceneColorTex : this._whiteFallbackTex);
    gl.activeTexture(tex0 + 2);
    gl.bindTexture(gl.TEXTURE_2D, planarEnabled && this._sceneDepthTex ? this._sceneDepthTex : this._whiteFallbackTex);
    gl.activeTexture(tex0 + 3);
    if (this._shadowTexIsArray || useShadowMap) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this._shadowFallbackTex);
    }
    gl.activeTexture(tex0);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(planarEnabled);
    gl.bindVertexArray(waterMesh.vao);
    gl.drawElements(gl.TRIANGLES, waterMesh.count, waterMesh.indexType, 0);
    this._perfStats.drawCalls++;
    this._perfStats.triangles += Math.floor((waterMesh.count || 0) / 3);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    // Cleanly unbind water FBO textures from units 0/1/2
    gl.activeTexture(tex0); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.activeTexture(tex0 + 1); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.activeTexture(tex0 + 2); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.activeTexture(tex0 + 3);
    if (this._shadowTexIsArray) gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._shadowFallbackTex);
    gl.activeTexture(tex0);
  }

  _drawFlarePlume(gl, hdrOutput) {
    if (!this._progFlare || !this._meshFlarePlume) return;
    // Extract camera right & up axes in world space from view matrix rows
    this._camRightScratch[0] = this._mView[0];
    this._camRightScratch[1] = this._mView[4];
    this._camRightScratch[2] = this._mView[8];
    this._camUpScratch[0] = this._mView[1];
    this._camUpScratch[1] = this._mView[5];
    this._camUpScratch[2] = this._mView[9];

    gl.useProgram(this._progFlare);
    gl.uniformMatrix4fv(this._uFlare.viewProj, false, this._mViewProj);
    gl.uniform3fv(this._uFlare.emitterPos, this._flareEmitPosScratch);
    gl.uniform3fv(this._uFlare.emitterDir, this._flareEmitDirScratch);
    gl.uniform3fv(this._uFlare.camRight, this._camRightScratch);
    gl.uniform3fv(this._uFlare.camUp, this._camUpScratch);
    gl.uniform1f(this._uFlare.time, this._timeS);
    gl.uniform1f(this._uFlare.hdrOutput, hdrOutput);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this._meshFlarePlume.vao);
    gl.drawElements(gl.TRIANGLES, this._meshFlarePlume.count, this._meshFlarePlume.indexType, 0);
    this._perfStats.drawCalls++;
    this._perfStats.triangles += Math.floor((this._meshFlarePlume.count || 0) / 3);
  }

  _runBloomAndComposite(gl, tex0) {
    let bloomTexForComposite = this._blackFallbackTex || null;
    if (this._bloomEnabled && this._bloomDownFbos.length >= 3 && this._bloomUpFbos.length >= 2) {
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);

      // 1) Soft-knee bright pass: _hdrSceneColorTex -> _bloomDownFbos[0]
      gl.activeTexture(tex0 + 1);
      gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
      const [bw0, bh0] = this._bloomDownSizes[0];
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._bloomDownFbos[0]);
      gl.viewport(0, 0, bw0, bh0);
      gl.useProgram(this._progBloomBright);
      gl.activeTexture(tex0);
      gl.bindTexture(gl.TEXTURE_2D, this._hdrSceneColorTex);
      gl.uniform1f(this._uBloomBright.threshold, this._bloomConfig.threshold);
      gl.uniform1f(this._uBloomBright.softKnee, this._bloomConfig.softKnee);
      gl.bindVertexArray(this._meshFullscreenTri.vao);
      gl.drawElements(gl.TRIANGLES, this._meshFullscreenTri.count, this._meshFullscreenTri.indexType, 0);
      this._perfStats.drawCalls++;

      // 2) Jimenez 13-tap downsample chain (Karis weight on mip 0)
      gl.useProgram(this._progBloomDown);
      for (let i = 1; i < this._bloomDownFbos.length; i++) {
        const [pw, ph] = this._bloomDownSizes[i - 1];
        const [cw, ch] = this._bloomDownSizes[i];
        gl.bindFramebuffer(gl.FRAMEBUFFER, this._bloomDownFbos[i]);
        gl.viewport(0, 0, cw, ch);
        gl.activeTexture(tex0);
        gl.bindTexture(gl.TEXTURE_2D, this._bloomDownTex[i - 1]);
        gl.uniform2f?.(this._uBloomDown.texelSize, 1.0 / pw, 1.0 / ph);
        gl.uniform1f(this._uBloomDown.karisWeight, i === 1 ? 1.0 : 0.0);
        gl.drawElements(gl.TRIANGLES, this._meshFullscreenTri.count, this._meshFullscreenTri.indexType, 0);
        this._perfStats.drawCalls++;
      }

      // 3) 9-tap tent upsample chain
      gl.useProgram(this._progBloomUp);
      gl.uniform1f(this._uBloomUp.spread, this._bloomConfig.spread);
      const lastUp = this._bloomUpFbos.length - 1;
      for (let i = lastUp; i >= 0; i--) {
        const [uw, uh] = this._bloomDownSizes[i + 1];
        const [cw, ch] = this._bloomUpSizes[i];
        gl.bindFramebuffer(gl.FRAMEBUFFER, this._bloomUpFbos[i]);
        gl.viewport(0, 0, cw, ch);
        gl.activeTexture(tex0);
        gl.bindTexture(gl.TEXTURE_2D, this._bloomDownTex[i]);
        gl.activeTexture(tex0 + 1);
        gl.bindTexture(gl.TEXTURE_2D, i === lastUp ? this._bloomDownTex[i + 1] : this._bloomUpTex[i + 1]);
        gl.uniform2f?.(this._uBloomUp.texelSize, 1.0 / uw, 1.0 / uh);
        gl.drawElements(gl.TRIANGLES, this._meshFullscreenTri.count, this._meshFullscreenTri.indexType, 0);
        this._perfStats.drawCalls++;
      }
      bloomTexForComposite = this._bloomUpTex[0];
    }

    // 4) Final HDR composite (single ACES Filmic + gamma 1/2.2), followed by optional FXAA -> default framebuffer
    const useFxaa = Boolean(this._fxaaEnabled && this._tonemappedFbo && this._tonemappedTex && this._progFxaa);
    gl.bindFramebuffer(gl.FRAMEBUFFER, useFxaa ? this._tonemappedFbo : null);
    gl.viewport(0, 0, this.webglCanvas.width, this.webglCanvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this._progHdrComposite);
    gl.activeTexture(tex0);
    gl.bindTexture(gl.TEXTURE_2D, this._hdrSceneColorTex);
    gl.activeTexture(tex0 + 1);
    gl.bindTexture(gl.TEXTURE_2D, bloomTexForComposite);
    gl.uniform1f(this._uHdrComposite.bloomEnabled, this._bloomEnabled ? 1.0 : 0.0);
    gl.uniform1f(this._uHdrComposite.bloomIntensity, this._bloomConfig.intensity);
    gl.bindVertexArray(this._meshFullscreenTri.vao);
    gl.drawElements(gl.TRIANGLES, this._meshFullscreenTri.count, this._meshFullscreenTri.indexType, 0);
    this._perfStats.drawCalls++;

    if (useFxaa) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.webglCanvas.width, this.webglCanvas.height);
      gl.useProgram(this._progFxaa);
      gl.activeTexture(tex0);
      gl.bindTexture(gl.TEXTURE_2D, this._tonemappedTex);
      gl.uniform2f?.(
        this._uFxaa.texelSize,
        1.0 / Math.max(1, this.webglCanvas.width),
        1.0 / Math.max(1, this.webglCanvas.height)
      );
      gl.drawElements(gl.TRIANGLES, this._meshFullscreenTri.count, this._meshFullscreenTri.indexType, 0);
      this._perfStats.drawCalls++;
    }

    // Cleanly restore state & unbind FBO textures so next frame starts clean
    gl.activeTexture(tex0); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.activeTexture(tex0 + 1); gl.bindTexture(gl.TEXTURE_2D, this._whiteFallbackTex || null);
    gl.activeTexture(tex0);
    gl.enable(gl.DEPTH_TEST);
  }

  _drawMainMesh(gl, mesh, modelMat, tint, emissive, specPower, specStrength, useTexture, fresnelStrength = 0.08, materialKind = 0.0) {
    if (this.mapId !== 'classic' && mesh.localBounds && !transformedBoxVisible(mesh.localBounds, modelMat, this._mainPlanes)) {
      this._perfStats.culledBatches++;
      return;
    }
    mat3NormalFromMat4(modelMat, this._mNormal);
    gl.uniformMatrix4fv(this._uMain.model, false, modelMat);
    gl.uniformMatrix3fv(this._uMain.normalMat, false, this._mNormal);
    gl.uniform4fv(this._uMain.tint, tint);
    gl.uniform3fv(this._uMain.emissive, emissive);
    gl.uniform1f(this._uMain.specPower, specPower);
    gl.uniform1f(this._uMain.specStrength, specStrength);
    gl.uniform1f(this._uMain.useTexture, useTexture ? 1.0 : 0.0);
    if (this._uMain.fresnelStrength !== null && this._uMain.fresnelStrength !== undefined) {
      gl.uniform1f(this._uMain.fresnelStrength, fresnelStrength);
    }
    if (this._uMain.materialKind !== null && this._uMain.materialKind !== undefined) {
      gl.uniform1f(this._uMain.materialKind, materialKind);
    }
    gl.bindVertexArray(mesh.vao);
    if (mesh.treeRanges) return this._drawTreeRanges(gl, mesh, this._mainPlanes);
    gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0);
    this._perfStats.drawCalls++;
    this._perfStats.triangles += Math.floor((mesh.count || 0) / 3);
  }

  _renderScenarioObjects(gl) {
    const gates = this.scenarioObjects.gates;
    const tp = this.scenarioObjects.targetPoint;
    if (gates.length === 0 && !tp) return;

    gl.useProgram(this._progMain);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);

    const pulse = 0.5 + 0.5 * Math.sin(this._timeS * 5.0);

    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      const gx = g.east, gy = g.up, gz = -g.north;
      const yawRad = -g.yawDeg * DEG2RAD;

      mat4Identity(this._mModel);
      mat4Translate(this._mModel, [gx, gy, gz], this._mModel);
      mat4RotateY(this._mModel, yawRad, this._mModel);
      mat4Scale(this._mModel, [g.radiusM, g.radiusM, 1], this._mModel);

      if (g.active) {
        this._tintScratch[0] = lerp(0.13, 0.98, pulse * 0.45);
        this._tintScratch[1] = lerp(0.83, 0.85, pulse * 0.45);
        this._tintScratch[2] = lerp(0.93, 0.15, pulse * 0.45);
        this._tintScratch[3] = 0.85;
        this._emissiveScratch[0] = this._tintScratch[0] * 0.55;
        this._emissiveScratch[1] = this._tintScratch[1] * 0.55;
        this._emissiveScratch[2] = this._tintScratch[2] * 0.55;
      } else if (g.passed) {
        this._tintScratch[0] = 0.29; this._tintScratch[1] = 0.87; this._tintScratch[2] = 0.50; this._tintScratch[3] = 0.32;
        this._emissiveScratch[0] = 0.08; this._emissiveScratch[1] = 0.30; this._emissiveScratch[2] = 0.14;
      } else {
        this._tintScratch[0] = 0.22; this._tintScratch[1] = 0.74; this._tintScratch[2] = 0.97; this._tintScratch[3] = 0.45;
        this._emissiveScratch[0] = 0.06; this._emissiveScratch[1] = 0.22; this._emissiveScratch[2] = 0.34;
      }

      this._drawMainMesh(gl, this._meshGateRing, this._mModel, this._tintScratch, this._emissiveScratch, 16, 0.2, false);

      // Floating directional chevron arrow inside/above active gate
      if (g.active) {
        mat4Identity(this._mPart);
        mat4Translate(this._mPart, [gx, gy + g.radiusM * 0.45 + 0.3 * Math.sin(this._timeS * 4.0), gz], this._mPart);
        mat4RotateY(this._mPart, yawRad, this._mPart);
        const arrowScale = clamp(g.radiusM * 0.22, 1.0, 3.0);
        mat4Scale(this._mPart, [arrowScale, arrowScale, arrowScale], this._mPart);
        this._tintScratch[0] = 0.98; this._tintScratch[1] = 0.80; this._tintScratch[2] = 0.08; this._tintScratch[3] = 0.90;
        this._emissiveScratch[0] = 0.55; this._emissiveScratch[1] = 0.42; this._emissiveScratch[2] = 0.05;
        this._drawMainMesh(gl, this._meshGateArrow, this._mPart, this._tintScratch, this._emissiveScratch, 16, 0.2, false);
      }
    }

    if (tp) {
      const tx = tp.east, ty = tp.up, tz = -tp.north;
      mat4Identity(this._mModel);
      mat4Translate(this._mModel, [tx, ty, tz], this._mModel);
      this._tintScratch[0] = 0.13; this._tintScratch[1] = 0.83; this._tintScratch[2] = 0.93; this._tintScratch[3] = 0.24;
      this._emissiveScratch[0] = 0.10; this._emissiveScratch[1] = 0.50; this._emissiveScratch[2] = 0.60;
      this._drawMainMesh(gl, this._meshBeaconPillar, this._mModel, this._tintScratch, this._emissiveScratch, 8, 0.1, false);

      mat4Identity(this._mPart);
      mat4Translate(this._mPart, [tx, ty + 1.4 + 0.25 * Math.sin(this._timeS * 3.5), tz], this._mPart);
      mat4RotateY(this._mPart, this._timeS * 2.2, this._mPart);
      this._tintScratch[0] = 0.98; this._tintScratch[1] = 0.80; this._tintScratch[2] = 0.08; this._tintScratch[3] = 0.92;
      this._emissiveScratch[0] = 0.60; this._emissiveScratch[1] = 0.45; this._emissiveScratch[2] = 0.05;
      this._drawMainMesh(gl, this._meshDiamond, this._mPart, this._tintScratch, this._emissiveScratch, 24, 0.35, false);
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  _drawDiagnosticOverlay() {
    const ctx = this.hudCtx;
    if (!ctx) return;
    const w = this.cssWidth || Number(this.hudCanvas?.width) || 640;
    const h = this.cssHeight || Number(this.hudCanvas?.height) || 360;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0a1019';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#2b3748';
    ctx.lineWidth = 2;
    ctx.strokeRect(16, 16, Math.max(40, w - 32), Math.max(40, h - 32));

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f87171';
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillText('WebGL2 Kullanılamıyor', w * 0.5, h * 0.5 - 16);

    ctx.fillStyle = '#93a4b8';
    ctx.font = '12px Consolas, monospace';
    ctx.fillText(this.glError || '3D sahne için WebGL2 desteği gerekiyor.', w * 0.5, h * 0.5 + 14);
  }

  _drawHudOverlay(m, lockModel = null) {
    const ctx = this.hudCtx;
    if (!ctx) return;
    const w = this.cssWidth;
    const h = this.cssHeight;
    if (w <= 0 || h <= 0) return;

    ctx.clearRect(0, 0, w, h);

    if (!this._debugCamera && m.cameraMode === CAMERA_MODES.FPV) {
      this._drawFpvHud(ctx, w, h, m);
    } else if (!this._debugCamera) {
      this._drawMinimalHud(ctx, w, h, m);
    }

    if (lockModel && lockModel.active) {
      this._drawLockOnHud(ctx, w, h, lockModel);
    }

    // Deterministic visual-only rain/snow streaks (never uses Math.random(), skipped on classic)
    const mapCfg = Object.hasOwn(AIRFIELD_MAPS, this.mapId) ? AIRFIELD_MAPS[this.mapId] : AIRFIELD_MAPS.classic;
    const wCfg = VISUAL_WEATHER_PRESETS[this._visualEnv.weather] || VISUAL_WEATHER_PRESETS.clear;
    if (this.graphicsQuality === 'advanced' && mapCfg.modernShading > 0.5 && wCfg.precip > 0 && !this._reducedMotion) {
      const t = this._timeS;
      const isRain = wCfg.precip === 1;
      const count = isRain ? 68 : 42;
      ctx.save();
      ctx.strokeStyle = isRain ? 'rgba(205, 228, 250, 0.34)' : 'rgba(244, 248, 255, 0.55)';
      ctx.fillStyle = 'rgba(244, 248, 255, 0.55)';
      ctx.lineWidth = isRain ? 1.2 : 1.0;
      for (let i = 0; i < count; i++) {
        const s1 = Math.sin(i * 127.1 + 311.7) * 43758.5453;
        const s2 = Math.sin(i * 269.5 + 183.3) * 43758.5453;
        const fx = s1 - Math.floor(s1);
        const fy = s2 - Math.floor(s2);
        if (isRain) {
          const x = ((fx + t * 0.14) % 1) * w;
          const y = ((fy + t * 1.9) % 1) * h;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + 4, y + 18);
          ctx.stroke();
        } else {
          const x = ((fx + Math.sin(t * 0.8 + i) * 0.03 + 1) % 1) * w;
          const y = ((fy + t * 0.18) % 1) * h;
          ctx.beginPath();
          ctx.arc(x, y, 1.5 + (i % 2) * 0.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // Explicit Review Mode & Visual-Only Weather badges (keeps live vs replay vs visual clear)
    const opts = this._lastUiOptions || {};
    if (opts.reviewMode) {
      const lbl = `KAYIT İNCELEME • t=${finiteOr(opts.sceneTimeS, 0).toFixed(2)} s`;
      ctx.save();
      ctx.font = 'bold 11.5px Consolas, monospace';
      const bw = Math.min(w - 24, Math.max(220, (ctx.measureText?.(lbl)?.width || lbl.length * 7.2) + 24));
      ctx.fillStyle = 'rgba(120, 53, 15, 0.88)';
      ctx.fillRect(12, 48, bw, 24);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(12, 48, bw, 24);
      ctx.fillStyle = '#fde68a';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, 22, 60);
      ctx.restore();
    }
    if (this.graphicsQuality === 'advanced' && mapCfg.modernShading > 0.5 && (this._visualEnv.weather !== 'clear' || this._visualEnv.wetness > 0.02)) {
      const lbl = `YALNIZ GÖRSEL: ${wCfg.label}${this._visualEnv.wetness > 0.02 ? ` · Islak %${Math.round(this._visualEnv.wetness * 100)}` : ''}`;
      ctx.save();
      ctx.font = 'bold 10.5px Consolas, monospace';
      const bw = Math.min(w - 24, Math.max(190, (ctx.measureText?.(lbl)?.width || lbl.length * 6.5) + 20));
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.fillRect(w - bw - 12, 48, bw, 22);
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.5)';
      ctx.lineWidth = 1;
      ctx.strokeRect(w - bw - 12, 48, bw, 22);
      ctx.fillStyle = '#bae6fd';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, w - 20, 59);
      ctx.restore();
    }
    if (mapCfg.mapStyle === 4 && this._campusLabelsEnabled) {
      this._drawCampusLabelsHud(ctx, w, h);
    }
    if (this._perfOverlayEnabled) {
      const p = this._perfStats;
      const triK = (p.triangles / 1000).toFixed(1);
      const lbl = `PERF · ${p.fps.toFixed(1)} FPS · ${p.frameMs.toFixed(1)} ms · DC ${p.drawCalls} · TRI ${triK}k · CHUNK ${p.visibleChunks}/${p.totalChunks} (CULL ${p.culledBatches}/${p.shadowCulled})`;
      ctx.save();
      ctx.font = 'bold 10.5px Consolas, monospace';
      const bw = Math.min(w - 24, (ctx.measureText?.(lbl)?.width || lbl.length * 6.3) + 18);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
      ctx.fillRect(12, h - 32, bw, 20);
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.65)';
      ctx.lineWidth = 1;
      ctx.strokeRect(12, h - 32, bw, 20);
      ctx.fillStyle = '#bbf7d0';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, 21, h - 22);
      ctx.restore();
    }
  }

  _drawLockOnHud(ctx, w, h, lm) {
    const box = lm.lockBox;
    const col = lm.boxColor;

    // 1. Central Kilitlenme Kutusu (Lock-On Reticle) with crisp corner brackets
    ctx.save();
    if (lm.inBox || lm.locked) {
      ctx.fillStyle = lm.locked ? 'rgba(74, 222, 128, 0.08)' : 'rgba(250, 204, 21, 0.06)';
      ctx.fillRect(box.x, box.y, box.w, box.h);
    }

    const arm = Math.min(24, box.w * 0.2, box.h * 0.2);
    ctx.strokeStyle = col;
    ctx.lineWidth = lm.locked ? 2.8 : 2.2;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(box.x, box.y + arm); ctx.lineTo(box.x, box.y); ctx.lineTo(box.x + arm, box.y);
    // Top-right
    ctx.moveTo(box.x + box.w - arm, box.y); ctx.lineTo(box.x + box.w, box.y); ctx.lineTo(box.x + box.w, box.y + arm);
    // Bottom-right
    ctx.moveTo(box.x + box.w, box.y + box.h - arm); ctx.lineTo(box.x + box.w, box.y + box.h); ctx.lineTo(box.x + box.w - arm, box.y + box.h);
    // Bottom-left
    ctx.moveTo(box.x + arm, box.y + box.h); ctx.lineTo(box.x, box.y + box.h); ctx.lineTo(box.x, box.y + box.h - arm);
    ctx.stroke();

    ctx.font = 'bold 10.5px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = col;
    ctx.fillText('KİLİTLENME KUTUSU', box.cx, Math.max(10, box.y - 10));

    // 2. Target Indicator Bracket/Diamond (or off-screen edge-clamped directional arrow)
    const ti = lm.targetIndicator;
    const distTxt = `${Math.round(lm.distanceM)} m`;
    if (ti) {
      if (ti.onScreen) {
        const r = 14;
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        // Corner target bracket + inner diamond
        ctx.moveTo(ti.drawX - r, ti.drawY - 6); ctx.lineTo(ti.drawX - r, ti.drawY - r); ctx.lineTo(ti.drawX - 6, ti.drawY - r);
        ctx.moveTo(ti.drawX + 6, ti.drawY - r); ctx.lineTo(ti.drawX + r, ti.drawY - r); ctx.lineTo(ti.drawX + r, ti.drawY - 6);
        ctx.moveTo(ti.drawX + r, ti.drawY + 6); ctx.lineTo(ti.drawX + r, ti.drawY + r); ctx.lineTo(ti.drawX + 6, ti.drawY + r);
        ctx.moveTo(ti.drawX - 6, ti.drawY + r); ctx.lineTo(ti.drawX - r, ti.drawY + r); ctx.lineTo(ti.drawX - r, ti.drawY + 6);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(ti.drawX, ti.drawY - 7);
        ctx.lineTo(ti.drawX + 7, ti.drawY);
        ctx.lineTo(ti.drawX, ti.drawY + 7);
        ctx.lineTo(ti.drawX - 7, ti.drawY);
        ctx.closePath();
        ctx.stroke();

        ctx.fillStyle = 'rgba(10, 16, 25, 0.78)';
        ctx.fillRect(ti.drawX - 28, ti.drawY + r + 4, 56, 16);
        ctx.fillStyle = col;
        ctx.font = 'bold 10.5px Consolas, monospace';
        ctx.fillText(distTxt, ti.drawX, ti.drawY + r + 12);
      } else {
        ctx.save();
        ctx.translate(ti.drawX, ti.drawY);
        ctx.rotate(ti.arrowAngleRad);
        ctx.fillStyle = col;
        ctx.strokeStyle = '#0b1017';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(11, 0);
        ctx.lineTo(-8, -7);
        ctx.lineTo(-4, 0);
        ctx.lineTo(-8, 7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        const lblX = clamp(ti.drawX, 34, Math.max(34, w - 34));
        const lblY = ti.drawY > h * 0.5 ? ti.drawY - 18 : ti.drawY + 18;
        ctx.fillStyle = 'rgba(10, 16, 25, 0.80)';
        ctx.fillRect(lblX - 28, lblY - 8, 56, 16);
        ctx.fillStyle = col;
        ctx.font = 'bold 10px Consolas, monospace';
        ctx.fillText(distTxt, lblX, lblY);
      }
    }

    // 3. Lock Progress Bar
    const pBarW = Math.min(250, Math.max(140, w - 32));
    const pBarX = box.cx - pBarW * 0.5;
    const pBarY = Math.min(h - 108, box.y + box.h + 10);
    ctx.fillStyle = 'rgba(10, 16, 25, 0.84)';
    ctx.fillRect(pBarX, pBarY, pBarW, 28);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(pBarX, pBarY, pBarW, 28);

    const fillW = (pBarW - 8) * lm.progressRatio;
    if (fillW > 0) {
      ctx.fillStyle = col;
      ctx.fillRect(pBarX + 4, pBarY + 18, fillW, 6);
    }

    ctx.fillStyle = lm.locked ? '#bbf7d0' : '#f8fafc';
    ctx.font = 'bold 11px Consolas, monospace';
    ctx.fillText(lm.statusLabel, box.cx, pBarY + 10);
    ctx.restore();
  }

  _drawSlipBall(ctx, cx, y, sideslipDeg, compact = false) {
    const bw = compact ? 92 : 114;
    const bh = 14;
    const bx = cx - bw * 0.5;
    ctx.fillStyle = 'rgba(10, 16, 25, 0.78)';
    ctx.fillRect(bx, y, bw, bh);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, y, bw, bh);

    // Center coordination brackets
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx - 7, y + 1); ctx.lineTo(cx - 7, y + bh - 1);
    ctx.moveTo(cx + 7, y + 1); ctx.lineTo(cx + 7, y + bh - 1);
    ctx.stroke();

    const beta = clamp(Number.isFinite(sideslipDeg) ? sideslipDeg : 0, -18, 18);
    const ballX = cx + (beta / 18) * (bw * 0.5 - 8);
    const ballY = y + bh * 0.5;
    ctx.fillStyle = Math.abs(beta) > 6 ? '#facc15' : '#f8fafc';
    ctx.beginPath();
    ctx.arc(ballX, ballY, 4.4, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawMinimalHud(ctx, w, h, m) {
    const modeLabel = m.cameraMode === CAMERA_MODES.LOS
      ? 'YER GÖZLEMCİSİ (LOS)'
      : m.cameraMode === CAMERA_MODES.HANGAR ? 'HANGAR · YÜZEY KONTROL' : 'TAKİP KAMERASI (CHASE)';

    const compact = w < 560;
    const leftW = compact ? Math.min(272, Math.max(120, w - 24)) : 272;
    const rightW = compact ? Math.min(248, Math.max(120, w - 24)) : 248;
    const pillH = compact ? 26 : 30;

    // Top-left camera pill
    ctx.fillStyle = 'rgba(10, 16, 25, 0.72)';
    ctx.fillRect(12, 12, leftW, pillH);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(12, 12, leftW, pillH);

    ctx.font = compact ? 'bold 10.5px Consolas, monospace' : 'bold 11.5px Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(`${modeLabel} • ${m.distanceM.toFixed(0)}m • FOV ${m.fovDeg.toFixed(0)}°`, 20, 12 + pillH * 0.5);

    // Top-right FC & wind pill (stacked vertically below first pill when w < 560)
    const rightX = compact ? 12 : w - 260;
    const rightY = compact ? 44 : 12;
    ctx.fillStyle = 'rgba(10, 16, 25, 0.72)';
    ctx.fillRect(rightX, rightY, rightW, pillH);
    ctx.strokeStyle = m.failsafe ? 'rgba(248, 113, 113, 0.7)' : 'rgba(255, 255, 255, 0.24)';
    ctx.strokeRect(rightX, rightY, rightW, pillH);

    ctx.textAlign = compact ? 'left' : 'right';
    ctx.fillStyle = m.failsafe ? '#f87171' : m.armed ? '#86efac' : '#e2e8f0';
    ctx.fillText(
      `${m.fcModeName} • RÜZGAR ${m.windSpeedMs.toFixed(1)} m/s`,
      compact ? 20 : w - 20,
      rightY + pillH * 0.5
    );

    // LOS reverse-control cue
    const revY = compact ? 76 : (w < 860 ? 48 : 14);
    if (m.reverseCueText) {
      const revW = Math.min(290, Math.max(140, w - 24));
      ctx.fillStyle = 'rgba(120, 53, 15, 0.85)';
      ctx.fillRect(w * 0.5 - revW * 0.5, revY, revW, 28);
      ctx.strokeStyle = '#fbbf24';
      ctx.strokeRect(w * 0.5 - revW * 0.5, revY, revW, 28);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fde68a';
      ctx.font = 'bold 12px Consolas, monospace';
      ctx.fillText(m.reverseCueText, w * 0.5, revY + 14);
    }

    if (m.stallWarningText) {
      ctx.font = 'bold 13px Consolas, monospace';
      const measuredW = typeof ctx.measureText === 'function' ? ctx.measureText(m.stallWarningText).width : m.stallWarningText.length * 8;
      const stallW = Math.min(w - 24, Math.max(390, Math.ceil(measuredW) + 28));
      const stallY = compact ? (m.reverseCueText ? 110 : 76) : (w < 860 && m.reverseCueText ? 82 : 52);
      ctx.fillStyle = 'rgba(127, 29, 29, 0.82)';
      ctx.fillRect(w * 0.5 - stallW * 0.5, stallY, stallW, 30);
      ctx.strokeStyle = '#ef4444';
      ctx.strokeRect(w * 0.5 - stallW * 0.5, stallY, stallW, 30);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fecaca';
      ctx.fillText(m.stallWarningText, w * 0.5, stallY + 15);
    }

    if (m.damageWarningText && !m.crashed) {
      const dmgW = Math.min(390, Math.max(180, w - 24));
      const dmgY = m.bannerText ? h - 76 : h - 44;
      const isCrit = m.damageSeverity === 'crit';
      ctx.fillStyle = isCrit ? 'rgba(127, 29, 29, 0.85)' : 'rgba(120, 53, 15, 0.85)';
      ctx.fillRect(w * 0.5 - dmgW * 0.5, dmgY, dmgW, 28);
      ctx.strokeStyle = isCrit ? '#ef4444' : '#f59e0b';
      ctx.strokeRect(w * 0.5 - dmgW * 0.5, dmgY, dmgW, 28);
      ctx.textAlign = 'center';
      ctx.fillStyle = isCrit ? '#fecaca' : '#fde68a';
      ctx.font = 'bold 12px Consolas, monospace';
      ctx.fillText(m.damageWarningText, w * 0.5, dmgY + 14);
    }

    if (!compact && h >= 320 && !m.crashed) {
      let slipY = h - 30;
      if (m.bannerText) slipY = Math.min(slipY, h - 62);
      if (m.damageWarningText) slipY = Math.min(slipY, (m.bannerText ? h - 96 : h - 64));
      this._drawSlipBall(ctx, w * 0.5, slipY, m.sideslipDeg, false);
    }

    if (m.bannerText) {
      const banW = Math.min(360, Math.max(120, w - 24));
      ctx.fillStyle = 'rgba(10, 16, 25, 0.78)';
      ctx.fillRect(w * 0.5 - banW * 0.5, h - 42, banW, 28);
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.strokeRect(w * 0.5 - banW * 0.5, h - 42, banW, 28);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#e6edf5';
      ctx.font = 'bold 12px Consolas, monospace';
      ctx.fillText(m.bannerText, w * 0.5, h - 28);
    }
  }

  _drawFpvHud(ctx, w, h, m) {
    const cx = w * 0.5;
    const cy = h * 0.5 + 8;
    const pxPerDeg = 3.2;
    const compact = w < 530;
    const arcR = Math.min(w, h) * 0.31;
    const barY = compact ? h - 86 : h - 84;
    const ladderTop = Math.max(76, Math.round(cy - arcR + 26));
    const ladderBot = Math.max(ladderTop + 40, barY - 6);
    const rollRad = -m.rollDeg * DEG2RAD;
    const pitchShift = clamp(m.pitchDeg * pxPerDeg, -240, 240);

    // 1. Clipped Artificial Horizon Pitch Ladder (bounded strictly between Bank Roll Arc and AoA Bar)
    ctx.save();
    ctx.beginPath();
    ctx.rect(w * 0.16, ladderTop, w * 0.68, ladderBot - ladderTop);
    ctx.clip();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rollRad);

    // Subtle horizon line across FPV view
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-420, pitchShift);
    ctx.lineTo(-42, pitchShift);
    ctx.moveTo(42, pitchShift);
    ctx.lineTo(420, pitchShift);
    ctx.stroke();

    ctx.font = 'bold 11px Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (let deg = -40; deg <= 40; deg += 10) {
      if (deg === 0) continue;
      const ly = pitchShift - deg * pxPerDeg;
      const hw = deg % 20 === 0 ? 52 : 30;

      ctx.strokeStyle = 'rgba(10, 16, 25, 0.78)';
      ctx.lineWidth = 3.6;
      ctx.setLineDash(deg < 0 ? [6, 4] : []);
      ctx.beginPath();
      ctx.moveTo(-hw, ly); ctx.lineTo(-14, ly);
      ctx.moveTo(14, ly); ctx.lineTo(hw, ly);
      ctx.stroke();

      ctx.strokeStyle = deg > 0 ? '#e2e8f0' : '#fbbf24';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-hw, ly); ctx.lineTo(-14, ly);
      ctx.moveTo(14, ly); ctx.lineTo(hw, ly);
      ctx.stroke();
      ctx.setLineDash([]);

      const tickDir = deg > 0 ? 6 : -6;
      ctx.beginPath();
      ctx.moveTo(-hw, ly); ctx.lineTo(-hw, ly + tickDir);
      ctx.moveTo(hw, ly); ctx.lineTo(hw, ly + tickDir);
      ctx.stroke();

      const lbl = (deg > 0 ? '+' : '') + deg;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'right';
      ctx.fillText(lbl, -hw - 6, ly);
      ctx.textAlign = 'left';
      ctx.fillText(lbl, hw + 6, ly);
    }
    ctx.restore();
    ctx.restore();

    // 1b. Flight Path Vector (─o─) in wider central clip below target pill & above AoA bar
    if (m.airspeedMs > 2.5) {
      const fpvTop = 74;
      const fpvH = Math.max(40, barY - 6 - fpvTop);
      ctx.save();
      ctx.beginPath();
      ctx.rect(w * 0.16, fpvTop, w * 0.68, fpvH);
      ctx.clip();
      ctx.translate(cx, cy);
      ctx.rotate(rollRad);

      const fpx = clamp(m.flightPathDriftDeg || 0, -35, 35) * pxPerDeg;
      const fpy = clamp(pitchShift - (m.flightPathPitchDeg || 0) * pxPerDeg, -240, 240);
      ctx.strokeStyle = 'rgba(10, 16, 25, 0.85)';
      ctx.lineWidth = 3.8;
      ctx.beginPath();
      ctx.arc(fpx, fpy, 6.5, 0, Math.PI * 2);
      ctx.moveTo(fpx - 17, fpy); ctx.lineTo(fpx - 6.5, fpy);
      ctx.moveTo(fpx + 6.5, fpy); ctx.lineTo(fpx + 17, fpy);
      ctx.moveTo(fpx, fpy - 6.5); ctx.lineTo(fpx, fpy - 13);
      ctx.stroke();

      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(fpx, fpy, 6.5, 0, Math.PI * 2);
      ctx.moveTo(fpx - 17, fpy); ctx.lineTo(fpx - 6.5, fpy);
      ctx.moveTo(fpx + 6.5, fpy); ctx.lineTo(fpx + 17, fpy);
      ctx.moveTo(fpx, fpy - 6.5); ctx.lineTo(fpx, fpy - 13);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Semicircular Bank Roll Arc (with ±55° SELF_LEVELLED markers)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy, arcR, -150 * DEG2RAD, -30 * DEG2RAD);
    ctx.stroke();

    for (const deg of [-60, -55, -45, -30, -20, -10, 0, 10, 20, 30, 45, 55, 60]) {
      const a = (-90 + deg) * DEG2RAD;
      const isLimit = Math.abs(deg) === 55;
      const len = isLimit || deg === 0 || Math.abs(deg) === 30 ? 10 : 6;
      ctx.strokeStyle = isLimit ? '#fbbf24' : 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = isLimit ? 2.2 : 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + (arcR - len) * Math.cos(a), cy + (arcR - len) * Math.sin(a));
      ctx.lineTo(cx + arcR * Math.cos(a), cy + arcR * Math.sin(a));
      ctx.stroke();
    }

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rollRad);
    ctx.fillStyle = '#facc15';
    ctx.strokeStyle = '#0b1017';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, -(arcR - 11));
    ctx.lineTo(-7, -(arcR - 23));
    ctx.lineTo(7, -(arcR - 23));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 3. Fixed Aircraft Waterline Reticle
    ctx.strokeStyle = '#0b1017';
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.moveTo(cx - 56, cy); ctx.lineTo(cx - 18, cy);
    ctx.lineTo(cx, cy + 12); ctx.lineTo(cx + 18, cy);
    ctx.lineTo(cx + 56, cy);
    ctx.stroke();

    ctx.strokeStyle = '#ff3b1f';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx - 56, cy); ctx.lineTo(cx - 18, cy);
    ctx.lineTo(cx, cy + 12); ctx.lineTo(cx + 18, cy);
    ctx.lineTo(cx + 56, cy);
    ctx.stroke();

    // 3b. Naval-style AoA Indexer Chevrons (left of waterline when airborne/moving)
    if (m.airspeedMs > 4) {
      const ix = cx - 76;
      const aoaRatio = m.aoaDeg / Math.max(1, m.stallAlphaDeg || 13);
      const isFast = aoaRatio < 0.55;
      const isOnSpeed = aoaRatio >= 0.55 && aoaRatio <= 0.78;
      const isSlow = aoaRatio > 0.78;
      ctx.fillStyle = 'rgba(10, 16, 25, 0.62)';
      ctx.fillRect(ix - 8, cy - 22, 16, 44);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(ix - 8, cy - 22, 16, 44);
      // Top down-chevron (fast / trim nose-up)
      ctx.fillStyle = isFast ? '#fbbf24' : 'rgba(148, 163, 184, 0.30)';
      ctx.beginPath();
      ctx.moveTo(ix - 4, cy - 17); ctx.lineTo(ix + 4, cy - 17); ctx.lineTo(ix, cy - 9);
      ctx.closePath();
      ctx.fill();
      // Center donut/dot (on-speed)
      ctx.fillStyle = isOnSpeed ? '#4ade80' : 'rgba(148, 163, 184, 0.30)';
      ctx.beginPath();
      ctx.arc(ix, cy, 4, 0, Math.PI * 2);
      ctx.fill();
      // Bottom up-chevron (slow / pre-stall)
      ctx.fillStyle = isSlow ? '#ef4444' : 'rgba(148, 163, 184, 0.30)';
      ctx.beginPath();
      ctx.moveTo(ix - 4, cy + 17); ctx.lineTo(ix + 4, cy + 17); ctx.lineTo(ix, cy + 9);
      ctx.closePath();
      ctx.fill();
    }

    // 4. Top Heading Ribbon & Runway/Target Arrow
    ctx.fillStyle = 'rgba(10, 16, 25, 0.72)';
    ctx.fillRect(0, 0, w, 38);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, 38); ctx.lineTo(w, 38); ctx.stroke();

    const pxPerYaw = 2.6;
    const minHdg = Math.floor((m.yawDeg - 65) / 15) * 15;
    const maxHdg = Math.ceil((m.yawDeg + 65) / 15) * 15;
    const cardinals = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };

    ctx.font = 'bold 11px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let d = minHdg; d <= maxHdg; d += 15) {
      const rel = d - m.yawDeg;
      const x = cx + rel * pxPerYaw;
      if (x < 30 || x > w - 30) continue;
      const wd = wrapDeg360(d);
      const major = wd % 45 === 0;
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, 38);
      ctx.lineTo(x, major ? 26 : 31);
      ctx.stroke();
      const lbl = cardinals[wd] ?? String(wd);
      ctx.fillStyle = wd === 0 ? '#facc15' : '#e2e8f0';
      ctx.fillText(lbl, x, 14);
    }

    // Target / Runway bearing diamond on ribbon
    const clampedRel = clamp(m.targetRelBearingDeg, -62, 62);
    const tx = cx + clampedRel * pxPerYaw;
    ctx.fillStyle = '#22d3ee';
    ctx.beginPath();
    ctx.moveTo(tx, 25);
    ctx.lineTo(tx + 6, 31);
    ctx.lineTo(tx, 37);
    ctx.lineTo(tx - 6, 31);
    ctx.closePath();
    ctx.fill();

    // Center heading lubber
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.moveTo(cx, 39); ctx.lineTo(cx - 5, 46); ctx.lineTo(cx + 5, 46);
    ctx.closePath();
    ctx.fill();

    // Target direction arrow + distance pill below ribbon
    const arrowDir = m.targetRelBearingDeg > 12 ? '→' : m.targetRelBearingDeg < -12 ? '←' : '↑';
    ctx.fillStyle = 'rgba(10, 16, 25, 0.78)';
    ctx.fillRect(cx - 72, 48, 144, 22);
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.6)';
    ctx.strokeRect(cx - 72, 48, 144, 22);
    ctx.fillStyle = '#22d3ee';
    ctx.font = 'bold 11px Consolas, monospace';
    ctx.fillText(`${m.targetLabel} ${arrowDir} ${m.targetDistanceM.toFixed(0)} m`, cx, 59);

    const tapeH = compact ? Math.max(80, h - 134) : Math.max(80, h - 122);

    // 5. Left Airspeed Tape (m/s + km/h + Stall Band)
    this._drawScrollingTape(
      ctx, 12, 56, 82, tapeH, m.airspeedMs, 'HIZ m/s', 'left',
      '#38bdf8', 5, 3.6, m.airspeedMs.toFixed(1), `${Math.round(m.airspeedKmh)} km/h`,
      m.stallSpeed1gMs
    );

    // 6. Right Altitude AGL Tape (m + VSI)
    const vsiSign = m.verticalSpeedMs >= 0 ? '+' : '';
    this._drawScrollingTape(
      ctx, w - 94, 56, 82, tapeH, m.altitudeAglM, 'İRTİFA m', 'right',
      '#4ade80', 10, 2.4, m.altitudeAglM.toFixed(1), `Vz ${vsiSign}${m.verticalSpeedMs.toFixed(1)}`,
      null
    );

    // 7. AoA & Stall Bar + Slip Ball + Stall Banner
    const barW = compact ? Math.min(196, Math.max(120, w - 208)) : 196;
    const barX = cx - barW * 0.5;
    ctx.fillStyle = 'rgba(10, 16, 25, 0.78)';
    ctx.fillRect(barX, barY, barW, 24);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.strokeRect(barX, barY, barW, 24);

    const aoaFrac = clamp(Math.abs(m.aoaDeg) / m.stallAlphaDeg, 0, 1);
    ctx.fillStyle = m.stalled ? '#ef4444' : aoaFrac >= 0.8 ? '#fbbf24' : '#4ade80';
    ctx.fillRect(barX + 3, barY + 17, (barW - 6) * aoaFrac, 4);

    ctx.fillStyle = '#e6edf5';
    ctx.font = compact ? 'bold 10.5px Consolas, monospace' : 'bold 11px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`AoA ${m.aoaDeg.toFixed(1)}° / ${m.stallAlphaDeg}° • GAZ %${m.throttlePct}`, cx, barY + 9);

    if (!compact) {
      this._drawSlipBall(ctx, cx, h - 56, m.sideslipDeg, false);
    }

      const dmgW = Math.min(380, Math.max(160, w - 24));
      const dmgY = compact ? h - 116 : h - 114;
      if (m.damageWarningText && !m.crashed) {
        const isCrit = m.damageSeverity === 'crit';
        ctx.fillStyle = isCrit ? 'rgba(127, 29, 29, 0.85)' : 'rgba(120, 53, 15, 0.85)';
        ctx.fillRect(cx - dmgW * 0.5, dmgY, dmgW, 24);
        ctx.strokeStyle = isCrit ? '#ef4444' : '#f59e0b';
        ctx.lineWidth = 1.6;
        ctx.strokeRect(cx - dmgW * 0.5, dmgY, dmgW, 24);
        ctx.fillStyle = isCrit ? '#fecaca' : '#fde68a';
        ctx.font = compact ? 'bold 10.5px Consolas, monospace' : 'bold 11.5px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(m.damageWarningText, cx, dmgY + 12);
      }

      if (m.stallWarningText) {
      ctx.font = compact ? 'bold 12px Consolas, monospace' : 'bold 14px Consolas, monospace';
      const measuredW = typeof ctx.measureText === 'function' ? ctx.measureText(m.stallWarningText).width : m.stallWarningText.length * 8.4;
      const stallW = Math.min(w - 24, Math.max(410, Math.ceil(measuredW) + 28));
      ctx.fillStyle = 'rgba(127, 29, 29, 0.85)';
      ctx.fillRect(cx - stallW * 0.5, 78, stallW, 32);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - stallW * 0.5, 78, stallW, 32);
      ctx.fillStyle = '#fecaca';
      ctx.fillText(m.stallWarningText, cx, 94);
    }

    // 8. Bottom Telemetry Badges (stack cleanly when w < 500 to prevent overlap)
    const geTag = m.inGroundEffect ? ' • YER ETKİSİ' : '';
    const leftText = `${m.fcStateName} • ${m.fcModeName}`;
    const windTag = m.windSpeedMs > 0.4
      ? ` ${m.windSpeedMs.toFixed(1)} (${m.headwindMs >= 0 ? 'K' : 'A'}${Math.abs(m.headwindMs).toFixed(0)} Y${Math.abs(m.crosswindMs).toFixed(0)})`
      : ` ${m.windSpeedMs.toFixed(1)} m/s`;
    const rightText = compact
      ? `FPV • RÜZGAR ${m.windSpeedMs.toFixed(1)} m/s${geTag}`
      : `FPV • RÜZ${windTag}${geTag}`;

    if (compact) {
      const badgeH = 22;
      const b1W = Math.min(224, Math.max(120, w - 24));
      const b2W = Math.min(234, Math.max(120, w - 24));
      const b1Y = h - 56;
      const b2Y = h - 30;

      ctx.fillStyle = 'rgba(10, 16, 25, 0.78)';
      ctx.fillRect(12, b1Y, b1W, badgeH);
      ctx.fillRect(12, b2Y, b2W, badgeH);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 1;
      ctx.strokeRect(12, b1Y, b1W, badgeH);
      ctx.strokeRect(12, b2Y, b2W, badgeH);

      ctx.font = 'bold 10.5px Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = m.failsafe ? '#f87171' : m.armed ? '#86efac' : '#7dd3fc';
      ctx.fillText(leftText, 20, b1Y + badgeH * 0.5);

      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(rightText, 20, b2Y + badgeH * 0.5);
    } else {
      ctx.fillStyle = 'rgba(10, 16, 25, 0.78)';
      ctx.fillRect(12, h - 38, 224, 28);
      ctx.fillRect(w - 274, h - 38, 262, 28);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 1;
      ctx.strokeRect(12, h - 38, 224, 28);
      ctx.strokeRect(w - 274, h - 38, 262, 28);

      ctx.font = 'bold 11px Consolas, monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = m.failsafe ? '#f87171' : m.armed ? '#86efac' : '#7dd3fc';
      ctx.fillText(leftText, 20, h - 24);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(rightText, w - 20, h - 24);
    }
  }

  _drawScrollingTape(ctx, x, y, w, h, val, label, side, accent, step, pxPerUnit, mainTxt, subTxt, stallThreshold) {
    if (!Number.isFinite(val) || !Number.isFinite(step) || step <= 0 || !Number.isFinite(pxPerUnit) || pxPerUnit <= 0) {
      return;
    }
    const cy = y + h * 0.5;
    ctx.save();
    ctx.fillStyle = 'rgba(10, 16, 25, 0.56)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, h);

    ctx.beginPath();
    ctx.rect(x, y + 18, w, h - 38);
    ctx.clip();

    if (stallThreshold !== null && stallThreshold !== undefined) {
      const stallY = cy - (stallThreshold - val) * pxPerUnit;
      ctx.fillStyle = 'rgba(239, 68, 68, 0.35)';
      ctx.fillRect(side === 'left' ? x + w - 7 : x, stallY, 7, y + h - stallY);
    }

    const spanUnits = (h * 0.5) / pxPerUnit + step;
    const minTick = Math.floor((val - spanUnits) / step) * step;
    const maxTick = Math.ceil((val + spanUnits) / step) * step;

    ctx.font = '10.5px Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (let t = minTick; t <= maxTick; t += step) {
      if (t < 0) continue;
      const ty = cy - (t - val) * pxPerUnit;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.lineWidth = 1.2;
      if (side === 'left') {
        ctx.beginPath(); ctx.moveTo(x + w - 10, ty); ctx.lineTo(x + w, ty); ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'right';
        ctx.fillText(String(t), x + w - 14, ty);
      } else {
        ctx.beginPath(); ctx.moveTo(x, ty); ctx.lineTo(x + 10, ty); ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'left';
        ctx.fillText(String(t), x + 14, ty);
      }
    }
    ctx.restore();

    // Header
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.fillRect(x, y, w, 18);
    ctx.font = 'bold 10px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = accent;
    ctx.fillText(label, x + w * 0.5, y + 9);

    // Center value box
    ctx.fillStyle = '#0b111a';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    ctx.fillRect(x + 3, cy - 12, w - 6, 24);
    ctx.strokeRect(x + 3, cy - 12, w - 6, 24);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px Consolas, monospace';
    ctx.fillText(mainTxt, x + w * 0.5, cy);

    // Bottom sub-box
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillRect(x, y + h - 20, w, 20);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 10px Consolas, monospace';
    ctx.fillText(subTxt, x + w * 0.5, y + h - 10);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.webglCanvas && typeof this.webglCanvas.removeEventListener === 'function') {
      this.webglCanvas.removeEventListener('webglcontextlost', this._onContextLostBound, false);
      this.webglCanvas.removeEventListener('webglcontextrestored', this._onContextRestoredBound, false);
    }
    const gl = this.gl;
    if (gl) {
      for (const fb of this._framebuffers) gl.deleteFramebuffer?.(fb);
      for (const vao of this._vaos) gl.deleteVertexArray?.(vao);
      for (const buf of this._buffers) gl.deleteBuffer?.(buf);
      for (const tex of this._textures) gl.deleteTexture?.(tex);
      for (const sh of this._shaders) gl.deleteShader?.(sh);
      for (const prog of this._programs) gl.deleteProgram?.(prog);
    }
    this._resetGlTracking();
  }
}
