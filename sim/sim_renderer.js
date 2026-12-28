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

import { AIRFIELD_BUILDINGS, RUNWAY_SPEC } from './sim_airfield.js';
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

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat3 uNormalMat;
uniform mat4 uLightViewProj;

out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vColor;
out vec2 vUv;
out vec4 vShadowPos;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vWorldPos = worldPos.xyz;
  vNormal = normalize(uNormalMat * aNormal);
  vColor = aColor;
  vUv = aUv;
  vShadowPos = uLightViewProj * worldPos;
  gl_Position = uViewProj * worldPos;
}
`;

export const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vColor;
in vec2 vUv;
in vec4 vShadowPos;

uniform vec3 uSunDir;
uniform vec3 uCamPos;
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
uniform float uShadowTexel;
uniform float uTime;
uniform float uWetness;
uniform float uCloudCover;
uniform float uDiagMode;
uniform float uMaterialKind;
uniform float uNightFactor;
uniform sampler2D uTex;
uniform sampler2D uShadowMap;

out vec4 fragColor;

vec3 acesToneMap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

float hash21Safe(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vNoiseSafe(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21Safe(i), hash21Safe(i + vec2(1.0, 0.0)), u.x),
    mix(hash21Safe(i + vec2(0.0, 1.0)), hash21Safe(i + vec2(1.0, 1.0)), u.x),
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

float sampleShadow3x3(vec4 shadowPos, float ndotl) {
  if (uUseShadowMap < 0.5) return 1.0;
  vec3 proj = shadowPos.xyz / max(shadowPos.w, 1e-5) * 0.5 + 0.5;
  if (proj.x < 0.002 || proj.x > 0.998 || proj.y < 0.002 || proj.y > 0.998 || proj.z > 0.999) {
    return 1.0;
  }
  float bias = max(0.00035, 0.0015 * (1.0 - ndotl));
  float refZ = proj.z - bias;
  // Rotated 9-tap Poisson-like kernel with smooth center weight (eliminates axis-aligned stair blocks)
  const vec2 k0 = vec2( 0.00,  0.00);
  const vec2 k1 = vec2( 0.85,  0.42);
  const vec2 k2 = vec2(-0.85, -0.42);
  const vec2 k3 = vec2(-0.42,  0.85);
  const vec2 k4 = vec2( 0.42, -0.85);
  const vec2 k5 = vec2( 1.55, -0.68);
  const vec2 k6 = vec2(-1.55,  0.68);
  const vec2 k7 = vec2( 0.68,  1.55);
  const vec2 k8 = vec2(-0.68, -1.55);
  float vis = 0.0;
  vis += (refZ <= texture(uShadowMap, proj.xy + k0 * uShadowTexel).r ? 1.0 : 0.0) * 0.20;
  vis += (refZ <= texture(uShadowMap, proj.xy + k1 * uShadowTexel).r ? 1.0 : 0.0) * 0.12;
  vis += (refZ <= texture(uShadowMap, proj.xy + k2 * uShadowTexel).r ? 1.0 : 0.0) * 0.12;
  vis += (refZ <= texture(uShadowMap, proj.xy + k3 * uShadowTexel).r ? 1.0 : 0.0) * 0.12;
  vis += (refZ <= texture(uShadowMap, proj.xy + k4 * uShadowTexel).r ? 1.0 : 0.0) * 0.12;
  vis += (refZ <= texture(uShadowMap, proj.xy + k5 * uShadowTexel).r ? 1.0 : 0.0) * 0.08;
  vis += (refZ <= texture(uShadowMap, proj.xy + k6 * uShadowTexel).r ? 1.0 : 0.0) * 0.08;
  vis += (refZ <= texture(uShadowMap, proj.xy + k7 * uShadowTexel).r ? 1.0 : 0.0) * 0.08;
  vis += (refZ <= texture(uShadowMap, proj.xy + k8 * uShadowTexel).r ? 1.0 : 0.0) * 0.08;
  return mix(0.28, 1.0, vis);
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 LV = L + V;
  vec3 H = length(LV) > 1e-4 ? normalize(LV) : N;

  float ndotl = max(dot(N, L), 0.0);
  float hemi = 0.5 + 0.5 * N.y;

  vec3 base = vColor * uTint.rgb;
  float rwyGrain = 0.5;
  if (uRunwayMaterial > 0.5) {
    vec2 texel = vWorldPos.xz * (uModernShading > 0.5 ? 16.0 : 22.0);
    vec2 iuv = floor(texel);
    if (uModernShading > 0.5) {
      vec2 fuv = fract(texel);
      vec2 u = fuv * fuv * (3.0 - 2.0 * fuv);
      float a = hash21Safe(iuv);
      float b = hash21Safe(iuv + vec2(1.0, 0.0));
      float c = hash21Safe(iuv + vec2(0.0, 1.0));
      float d = hash21Safe(iuv + vec2(1.0, 1.0));
      rwyGrain = mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
    } else {
      rwyGrain = fract(sin(dot(iuv, vec2(12.9898, 78.233))) * 43758.5453);
    }
    float detail = 1.0 - smoothstep(0.25, 1.0, max(fwidth(texel.x), fwidth(texel.y)));
    base *= 1.0 + (rwyGrain - 0.5) * detail * (uModernShading > 0.5 ? 0.14 : 0.24);
  }
  float texAlpha = 1.0;
  if (uUseTexture > 0.5) {
    vec4 texel = texture(uTex, vUv);
    base *= texel.rgb;
    texAlpha = texel.a;
  }

  vec3 finalRgb;
  if (uModernShading < 0.5) {
    vec3 ambient = mix(vec3(0.22, 0.27, 0.22), vec3(0.36, 0.48, 0.62), hemi);
    float spec = pow(max(dot(N, H), 0.0), max(uSpecPower, 2.0)) * uSpecStrength * step(0.01, ndotl);
    vec3 lit = base * (ambient + vec3(0.95, 0.92, 0.86) * ndotl * 0.85)
             + vec3(1.0, 0.98, 0.94) * spec
             + uEmissive;
    float dist = length(uCamPos - vWorldPos);
    float fogFactor = 1.0 - exp(-uFogDensity * dist * dist);
    finalRgb = mix(lit, uFogColor, clamp(fogFactor, 0.0, 1.0));
  } else {
    float sunVis = sampleShadow3x3(vShadowPos, ndotl);
    float cloudVis = cloudShadowWorld(vWorldPos.xz);

    if (uDiagMode > 1.5 && uDiagMode < 2.5) {
      finalRgb = clamp(base, 0.0, 1.0);
    } else if (uDiagMode > 2.5 && uDiagMode < 3.5) {
      finalRgb = N * 0.5 + 0.5;
    } else if (uDiagMode > 3.5) {
      float sVal = sunVis * cloudVis;
      finalRgb = vec3(sVal);
    } else {
      bool isClay = (uDiagMode > 0.5 && uDiagMode < 1.5);
      float rough = clamp(sqrt(2.0 / max(uSpecPower, 2.0)), 0.08, 0.92);
      float fresStr = uFresnelStrength;
      float specStr = uSpecStrength;
      float aoFactor = 1.0;

      if (!isClay) {
        if (uMaterialKind > 5.5) {
          // Slope-aware rock strata vs grassy ridges for alpine/horizon mountains
          float slope = abs(N.y);
          float strata = vNoiseSafe(vec2(vWorldPos.x * 0.02 + vWorldPos.z * 0.015, vWorldPos.y * 0.14));
          float ridgeDetail = vNoiseSafe(vWorldPos.xz * 0.035 + vec2(3.1, 7.2));
          vec3 rockCol = mix(vec3(0.24, 0.25, 0.28), vec3(0.42, 0.39, 0.34), strata * 0.65 + ridgeDetail * 0.35);
          vec3 mossCol = mix(vec3(0.18, 0.29, 0.15), vec3(0.29, 0.36, 0.19), ridgeDetail);
          float rockMask = 1.0 - smoothstep(0.68, 0.92, slope);
          float snowMask = smoothstep(58.0, 96.0, vWorldPos.y) * smoothstep(0.55, 0.85, slope);
          base = mix(mossCol, rockCol, max(rockMask * 0.85, 0.25));
          base = mix(base, vec3(0.84, 0.87, 0.91), snowMask * 0.82);
          rough = 0.88;
          specStr = 0.03;
          fresStr = 0.02;
        } else if (uRunwayMaterial > 0.5) {
          float lum = dot(base, vec3(0.299, 0.587, 0.114));
          float paintMask = smoothstep(0.32, 0.55, lum);
          // Dry asphalt stays coarse & matte (kills bright blurry plastic hotspot), paint stays crisp
          rough = mix(0.68 + (rwyGrain - 0.5) * 0.12, 0.78, paintMask);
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
            // Keep damp asphalt matte enough to avoid blurry dusk glare ovals; puddles carry crisp reflections
            rough = mix(rough, 0.52, damp);
            rough = mix(rough, 0.11, puddle * clamp(uWetness, 0.0, 1.0));
            specStr = mix(specStr, 0.08, damp);
            specStr = mix(specStr, 0.48, puddle * clamp(uWetness, 0.0, 1.0));
            fresStr = mix(fresStr, 0.08, damp);
            fresStr = mix(fresStr, 0.68, puddle * clamp(uWetness, 0.0, 1.0));
            if (uWetness > 0.55 && puddle > 0.25) {
              // Non-repeating staggered micro raindrop ripples (no large bullseye rings)
              vec2 rUv = vWorldPos.xz * 2.4;
              vec2 rCell = floor(rUv);
              vec2 rFrac = fract(rUv) - 0.5;
              float rSeed = hash21Safe(rCell);
              float rPhase = fract(uTime * 1.15 + rSeed * 7.31);
              vec2 rOff = vec2(hash21Safe(rCell + 3.7), hash21Safe(rCell + 9.2)) - 0.5;
              vec2 rVec = rFrac - rOff * 0.45;
              float rDist = length(rVec);
              float rRing = exp(-pow((rDist - rPhase * 0.42) * 26.0, 2.0)) * (1.0 - rPhase);
              float rActive = step(0.55, rSeed) * puddle * (1.0 - smoothstep(18.0, 62.0, length(uCamPos - vWorldPos)));
              vec2 rNorm = rDist > 1e-3 ? (rVec / rDist) : vec2(0.0);
              N = normalize(vec3(N.x + rNorm.x * rRing * 0.09 * rActive, N.y, N.z + rNorm.y * rRing * 0.09 * rActive));
            }
          }
        } else if (uMaterialKind > 0.5 && uMaterialKind < 1.5) {
          // EPS closed-cell foam: high roughness, micro-grain, soft low Fresnel
          float fg = vNoiseSafe(vWorldPos.xz * 95.0 + vWorldPos.yy * 65.0);
          base *= 0.96 + 0.08 * fg;
          rough = 0.72;
          specStr = 0.09;
          fresStr = 0.04;
        } else if (uMaterialKind > 1.5 && uMaterialKind < 2.5) {
          // Vulcanized rubber tires + subtle ground-contact darkening
          rough = 0.90;
          specStr = 0.02;
          fresStr = 0.01;
          aoFactor = smoothstep(-0.01, 0.14, vWorldPos.y) * 0.35 + 0.65;
        } else if (uMaterialKind > 2.5 && uMaterialKind < 3.5) {
          // Cockpit canopy glass
          rough = 0.09;
          specStr = 1.05;
          fresStr = 0.88;
        } else if (uMaterialKind > 3.5 && uMaterialKind < 4.5) {
          // Metallic struts / motor bells / radar
          rough = 0.22;
          specStr = 0.65;
          fresStr = 0.42;
        } else {
          // Subtle contact darkening near ground for grounded Hangar silhouettes
          aoFactor = smoothstep(-0.02, 0.22, vWorldPos.y) * 0.14 + 0.86;
        }
      } else {
        base = vec3(0.68, 0.67, 0.65);
        rough = 0.80;
        specStr = 0.06;
        fresStr = 0.04;
      }

      vec3 albedoLin = pow(max(base, vec3(0.0)), vec3(2.2));
      float nightScale = 1.0 - uNightFactor * 0.78;
      vec3 skyAmb = mix(vec3(0.11, 0.14, 0.11), vec3(0.26, 0.39, 0.58), hemi) * nightScale * aoFactor;

      float a2 = rough * rough * rough * rough;
      float ndoth = max(dot(N, H), 0.0);
      float denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
      float ggxD = a2 / max(3.14159265 * denom * denom, 1e-4);
      float fresnel = pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 4.0);
      float totalSunVis = sunVis * cloudVis;
      vec3 sunTintCol = mix(vec3(1.62, 1.52, 1.36), vec3(0.32, 0.40, 0.62), uNightFactor);
      vec3 specCol = vec3(1.0, 0.96, 0.88) * (ggxD * 0.075 * specStr * ndotl * totalSunVis * nightScale);
      vec3 reflDir = reflect(-V, N);
      float reflSky = smoothstep(-0.08, 0.22, reflDir.y);
      vec3 envRefl = mix(vec3(0.09, 0.14, 0.09) * nightScale, pow(uFogColor, vec3(2.2)) * 1.15, reflSky);
      envRefl = mix(envRefl, vec3(0.16, 0.38, 0.82) * nightScale, clamp(reflDir.y, 0.0, 1.0));
      vec3 rimCol = envRefl * (fresnel * fresStr * (0.45 + 0.55 * hemi));

      vec3 sunCol = sunTintCol * (ndotl * totalSunVis);
      vec3 litLin = albedoLin * (skyAmb * 0.85 + sunCol) + specCol + rimCol + (isClay ? vec3(0.0) : uEmissive * (1.15 + uNightFactor * 0.55));

      float dist = length(uCamPos - vWorldPos);
      float heightAtten = exp(-max(0.0, vWorldPos.y) * 0.012);
      float fogFactor = clamp(1.0 - exp(-uFogDensity * dist * dist * (0.65 + 0.35 * heightAtten)), 0.0, 1.0);
      float sunScatter = pow(max(dot(-V, L), 0.0), 6.0) * 0.16 * nightScale;
      vec3 fogLin = pow(uFogColor, vec3(2.2)) + vec3(0.95, 0.82, 0.60) * sunScatter;
      vec3 mergedLin = mix(litLin, fogLin, fogFactor);
      finalRgb = pow(acesToneMap(mergedLin), vec3(1.0 / 2.2));
    }
  }

  fragColor = vec4(finalRgb, uTint.a * texAlpha);
}
`;

export const GROUND_VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat4 uLightViewProj;

out vec3 vWorldPos;
out vec4 vShadowPos;

void main() {
  vec4 wp = uModel * vec4(aPosition, 1.0);
  vWorldPos = wp.xyz;
  vShadowPos = uLightViewProj * wp;
  gl_Position = uViewProj * wp;
}
`;

export const GROUND_SHADER_SRC = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec4 vShadowPos;

uniform vec3 uSunDir;
uniform vec3 uCamPos;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uMapStyle;
uniform float uGraphicsQuality;
uniform float uTime;
uniform float uUseShadowMap;
uniform float uShadowTexel;
uniform float uCloudCover;
uniform float uDiagMode;
uniform float uNightFactor;
uniform sampler2D uShadowMap;
uniform vec4 uBuildings[${AIRFIELD_BUILDINGS.length * 2}];

out vec4 fragColor;

float hash21GroundSafe(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vNoiseGroundSafe(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21GroundSafe(i), hash21GroundSafe(i + vec2(1.0, 0.0)), u.x),
    mix(hash21GroundSafe(i + vec2(0.0, 1.0)), hash21GroundSafe(i + vec2(1.0, 1.0)), u.x),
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
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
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

float sampleGroundShadowMap(vec4 shadowPos) {
  if (uUseShadowMap < 0.5) return 0.0;
  vec3 proj = shadowPos.xyz / max(shadowPos.w, 1e-5) * 0.5 + 0.5;
  if (proj.x < 0.002 || proj.x > 0.998 || proj.y < 0.002 || proj.y > 0.998 || proj.z > 0.999) {
    return 0.0;
  }
  float occ = 0.0;
  for (int ox = -1; ox <= 1; ox++) {
    for (int oy = -1; oy <= 1; oy++) {
      float d = texture(uShadowMap, proj.xy + vec2(float(ox), float(oy)) * uShadowTexel).r;
      occ += (proj.z - 0.0014 > d) ? 1.0 : 0.0;
    }
  }
  return occ / 9.0;
}

void main() {
  vec2 xz = vWorldPos.xz;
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

  if (uGraphicsQuality > 0.5 && uMapStyle > 0.5) {
    // Richer organic soil/meadow patches on enhanced maps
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

  float dx = max(abs(xz.x) - 9.0, 0.0);
  float dz = max(abs(xz.y) - 120.0, 0.0);
  float rwyDist = length(vec2(dx, dz));
  float shoulder = 1.0 - smoothstep(0.5, 4.5, rwyDist);
  col = mix(col, vec3(0.27, 0.31, 0.25), shoulder * 0.55);

  vec3 extraSpecLin = vec3(0.0);
  if (uMapStyle > 2.5) {
    // Maltepe-Marmara coastline & Marmara Sea south of Başıbüyük campus
    vec3 promenadeCol = vec3(0.68, 0.66, 0.60);
    if (uGraphicsQuality > 0.5) {
      float coastZ = 286.0 + 7.5 * sin(xz.x * 0.0045) + 3.5 * cos(xz.x * 0.011);
      float shoreMask = smoothstep(coastZ - 11.0, coastZ, xz.y);
      float seaMask = smoothstep(coastZ, coastZ + 6.0, xz.y);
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
      vec3 deepWater = mix(vec3(0.05, 0.22, 0.40), vec3(0.08, 0.30, 0.50), waveCrest);
      vec3 baseSea = mix(shallowWater, deepWater, depthTint);
      vec3 seaCol = mix(baseSea, uFogColor * 0.90, clamp(waterFresnel * 0.68, 0.0, 0.68));
      seaCol = mix(seaCol, vec3(0.86, 0.91, 0.95), foamBand * 0.62);
      col = mix(col, seaCol, seaMask);
      extraSpecLin = vec3(1.0, 0.94, 0.80) * (waterSpec * seaMask * (1.0 - foamBand * 0.7));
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

  float ndotl = max(uSunDir.y, 0.0);
  float shadow = 0.0;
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
  shadow = max(shadow, sampleGroundShadowMap(vShadowPos) * 0.78);

  vec3 finalRgb;
  if (uGraphicsQuality < 0.5 || uMapStyle < 0.5) {
    vec3 lit = col * (0.40 + 0.72 * ndotl * (1.0 - shadow));
    float fogFactor = 1.0 - exp(-uFogDensity * dist * dist);
    finalRgb = mix(lit, uFogColor, clamp(fogFactor, 0.0, 1.0));
  } else {
    float cShadow = cloudShadowGround(xz);
    if (uDiagMode > 1.5 && uDiagMode < 2.5) {
      finalRgb = clamp(col, 0.0, 1.0);
    } else if (uDiagMode > 2.5 && uDiagMode < 3.5) {
      finalRgb = vec3(0.5, 1.0, 0.5);
    } else if (uDiagMode > 3.5) {
      finalRgb = vec3((1.0 - shadow) * cShadow);
    } else {
      bool isClay = (uDiagMode > 0.5 && uDiagMode < 1.5);
      vec3 gBase = isClay ? vec3(0.68, 0.67, 0.65) : col;
      vec3 colLin = pow(max(gBase, vec3(0.0)), vec3(2.2));
      float nightScale = 1.0 - uNightFactor * 0.78;
      vec3 sunTint = (uMapStyle > 1.5 && uMapStyle < 2.5)
        ? vec3(1.62, 1.38, 1.08)
        : vec3(1.50, 1.44, 1.32);
      sunTint = mix(sunTint, vec3(0.32, 0.40, 0.62), uNightFactor);
      float sunLit = ndotl * (1.0 - shadow) * cShadow;
      vec3 litLin = colLin * (vec3(0.24, 0.30, 0.26) * nightScale + sunTint * sunLit) + (isClay ? vec3(0.0) : extraSpecLin * (1.0 - shadow) * cShadow);
      float fogFactor = clamp(1.0 - exp(-uFogDensity * dist * dist), 0.0, 1.0);
      vec3 fogLin = pow(uFogColor, vec3(2.2));
      finalRgb = pow(acesGround(mix(litLin, fogLin, fogFactor)), vec3(1.0 / 2.2));
    }
  }
  fragColor = vec4(finalRgb, 1.0);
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
  gl_Position = uViewProj * uModel * vec4(aPosition, 1.0);
}
`;

export const SKY_SHADER_SRC = `#version 300 es
precision highp float;

in vec3 vLocalDir;

uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uTime;
uniform float uMapStyle;
uniform float uGraphicsQuality;
uniform float uCloudCover;
uniform float uDuskFactor;
uniform float uNightFactor;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

// Non-degenerate hash (zero-free around origin) for modern sky clouds
float skyHashSafe(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float skyValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float skyNoiseSafe(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(skyHashSafe(i), skyHashSafe(i + vec2(1.0, 0.0)), u.x),
    mix(skyHashSafe(i + vec2(0.0, 1.0)), skyHashSafe(i + vec2(1.0, 1.0)), u.x),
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

  if (dir.y < 0.0) {
    skyCol = mix(uFogColor, vec3(0.28, 0.39, 0.24) * (1.0 - uNightFactor * 0.75), clamp(-dir.y * 5.0, 0.0, 1.0));
  }

  skyCol += vec3(1.0, 0.92, 0.72) * pow(sunCos, 16.0) * 0.26 * (1.0 - uNightFactor * 0.92);
  skyCol += vec3(1.0, 0.97, 0.88) * smoothstep(0.9985, 0.9996, sunCos) * 1.4 * (1.0 - uNightFactor * 0.90);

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

export function computeGroundShadowParams(pose, geom = null) {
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

  const altAGL = Math.max(0, py);
  const aglScale = clamp(1.0 + altAGL * 0.018, 1.0, 3.5);
  const scaleX = aglScale * spanScale;
  const scaleZ = aglScale * (0.6 + 0.4 * chordScale);
  const scale = scaleX;
  const blur = 0.03 + clamp(altAGL * 0.012, 0, 0.35);
  const alpha = clamp(0.62 * Math.exp(-altAGL / 42.0), 0.04, 0.62);

  return {
    positionWebgl: [px, 0.03, pz],
    headingRad,
    altAGL,
    scale,
    scaleX,
    scaleZ,
    blur,
    alpha,
  };
}

export function computeGroundShadowMatrix(pose, outOrGeom = new Float32Array(16), maybeOut = null) {
  let geom = null;
  let out = maybeOut;
  if (outOrGeom instanceof Float32Array || Array.isArray(outOrGeom)) {
    out = outOrGeom;
  } else {
    geom = outOrGeom || null;
  }
  if (!out) {
    out = new Float32Array(16);
  }

  const p = computeGroundShadowParams(pose, geom);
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

export function computeCameraPose(mode, simState, prevCamState = null, dtSeconds = 1 / 60, outState = null, wingspanM = 1.4, hangarAzimuthDeg = 20, reviewOpts = null) {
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
    const ex = LOS_PILOT_POS.webglPos[0];
    const ey = LOS_PILOT_POS.webglPos[1];
    const ez = LOS_PILOT_POS.webglPos[2];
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
    out.eye[0] = px + dist * ch * Math.sin(yawRad);
    out.eye[1] = Math.max(0.35, py + dist * Math.sin(pitchRad));
    out.eye[2] = pz + dist * ch * Math.cos(yawRad);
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
    out.eye[0] = px + ox;
    out.eye[1] = Math.max(0.4, py + oy);
    out.eye[2] = pz - oz;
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

    const desEyeX = px - fx * 4.2 + wux * 1.15;
    const desEyeY = Math.max(0.45, py - fy * 4.2 + wuy * 1.15);
    const desEyeZ = pz - fz * 4.2 + wuz * 1.15;

    const desTgtX = px + fx * 1.8;
    const desTgtY = py + fy * 1.8 + 0.25;
    const desTgtZ = pz + fz * 1.8;

    const aEye = snap ? 1 : (1 - Math.exp(-dt / 0.14));
    const aTgt = snap ? 1 : (1 - Math.exp(-dt / 0.07));
    const aUp = snap ? 1 : (1 - Math.exp(-dt / 0.16));

    out.eye[0] = snap ? desEyeX : lerp(prevCamState.eye[0], desEyeX, aEye);
    out.eye[1] = Math.max(0.45, snap ? desEyeY : lerp(prevCamState.eye[1], desEyeY, aEye));
    out.eye[2] = snap ? desEyeZ : lerp(prevCamState.eye[2], desEyeZ, aEye);

    out.target[0] = snap ? desTgtX : lerp(prevCamState.target[0], desTgtX, aTgt);
    out.target[1] = snap ? desTgtY : lerp(prevCamState.target[1], desTgtY, aTgt);
    out.target[2] = snap ? desTgtZ : lerp(prevCamState.target[2], desTgtZ, aTgt);

    let nx = snap ? wux : lerp(prevCamState.up[0], wux, aUp);
    let ny = snap ? wuy : lerp(prevCamState.up[1], wuy, aUp);
    let nz = snap ? wuz : lerp(prevCamState.up[2], wuz, aUp);
    const nLen = Math.hypot(nx, ny, nz) || 1;
    out.up[0] = nx / nLen; out.up[1] = ny / nLen; out.up[2] = nz / nLen;

    out.fovDeg = 60;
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
  const altAglM = Math.max(0, up);

  // Active navigation target: scenarioObjects.targetPoint or runway threshold { north: -120, east: 0, up: 0 }
  const tp = scenarioObjects?.targetPoint;
  const hasScenarioTarget = Boolean(tp && isFiniteVec3([tp.north, tp.east, 0]));
  const tgtNorth = hasScenarioTarget ? Number(tp.north) : RUNWAY_SPEC.thresholdNorth;
  const tgtEast = hasScenarioTarget ? Number(tp.east) : 0;
  const tgtUp = hasScenarioTarget ? finiteOr(tp.up, 0) : 0;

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
  const N = 12, half = 1200;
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

function buildPerimeterTreesData(valley = false) {
  const b = createMeshBuilder();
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
      pushConeY(b, tx, 0, h * 0.40, tz, 0.26, 0.20, 6, trunkCol);
      pushConeY(b, tx, h * 0.26, h * 0.62, tz, rCanopy, rCanopy * 0.42, 6, foliageDark, fCol);
      pushConeY(b, tx, h * 0.50, h * 0.82, tz, rCanopy * 0.78, rCanopy * 0.28, 6, foliageDark, fCol);
      pushConeY(b, tx, h * 0.70, h * 1.04, tz, rCanopy * 0.48, 0.04, 6, fCol);
    }
  }
  return b;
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
      pushConeY(b, tx, 0, h * 0.38, tz, 0.24, 0.18, 6, trunkCol);
      pushConeY(b, tx, h * 0.26, h * 0.64, tz, rCanopy, rCanopy * 0.40, 6, cypressDark, col);
      pushConeY(b, tx, h * 0.52, h * 1.02, tz, rCanopy * 0.72, 0.06, 6, cypressDark, col);
    }
  }
  return b;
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
  constructor(webglCanvas, hudCanvas) {
    this.webglCanvas = webglCanvas || null;
    this.hudCanvas = hudCanvas || null;
    this.hudCtx = this.hudCanvas?.getContext?.('2d') ?? null;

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
    this._visualEnv = { weather: 'clear', wetness: 0.0 };
    this._diagMode = 'final';
    this._reducedMotion = false;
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
    this._shadowSize = 2048;
    this._shadowFbo = null;
    this._shadowDepthTex = null;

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
    this._framebuffers.length = 0;
    this._vaos.length = 0;
    this._buffers.length = 0;
    this._textures.length = 0;
    this._shaders.length = 0;
    this._programs.length = 0;
    this._hasShadowFbo = false;
    this._shadowFbo = null;
    this._shadowDepthTex = null;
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
        powerPreference: 'high-performance',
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
        lightViewProj: gl.getUniformLocation(this._progMain, 'uLightViewProj'),
        sunDir: gl.getUniformLocation(this._progMain, 'uSunDir'),
        camPos: gl.getUniformLocation(this._progMain, 'uCamPos'),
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
        shadowTexel: gl.getUniformLocation(this._progMain, 'uShadowTexel'),
        time: gl.getUniformLocation(this._progMain, 'uTime'),
        wetness: gl.getUniformLocation(this._progMain, 'uWetness'),
        cloudCover: gl.getUniformLocation(this._progMain, 'uCloudCover'),
        diagMode: gl.getUniformLocation(this._progMain, 'uDiagMode'),
        materialKind: gl.getUniformLocation(this._progMain, 'uMaterialKind'),
        nightFactor: gl.getUniformLocation(this._progMain, 'uNightFactor'),
        tex: gl.getUniformLocation(this._progMain, 'uTex'),
        shadowMap: gl.getUniformLocation(this._progMain, 'uShadowMap'),
      };
      gl.useProgram(this._progMain);
      gl.uniform1i(this._uMain.tex, 0);
      if (this._uMain.shadowMap !== null && this._uMain.shadowMap !== undefined) {
        gl.uniform1i(this._uMain.shadowMap, 1);
      }

      this._progGround = this._createProgram(gl, GROUND_VERTEX_SHADER_SRC, GROUND_SHADER_SRC);
      gl.useProgram(this._progGround);
      gl.uniform4fv(gl.getUniformLocation(this._progGround, 'uBuildings[0]'), new Float32Array(
        AIRFIELD_BUILDINGS.flatMap(b => [b.east, -b.north, b.halfEast, b.halfNorth, b.height, 0, 0, 0])));
      this._uGround = {
        viewProj: gl.getUniformLocation(this._progGround, 'uViewProj'),
        model: gl.getUniformLocation(this._progGround, 'uModel'),
        lightViewProj: gl.getUniformLocation(this._progGround, 'uLightViewProj'),
        sunDir: gl.getUniformLocation(this._progGround, 'uSunDir'),
        camPos: gl.getUniformLocation(this._progGround, 'uCamPos'),
        fogColor: gl.getUniformLocation(this._progGround, 'uFogColor'),
        fogDensity: gl.getUniformLocation(this._progGround, 'uFogDensity'),
        mapStyle: gl.getUniformLocation(this._progGround, 'uMapStyle'),
        graphicsQuality: gl.getUniformLocation(this._progGround, 'uGraphicsQuality'),
        useShadowMap: gl.getUniformLocation(this._progGround, 'uUseShadowMap'),
        shadowTexel: gl.getUniformLocation(this._progGround, 'uShadowTexel'),
        cloudCover: gl.getUniformLocation(this._progGround, 'uCloudCover'),
        diagMode: gl.getUniformLocation(this._progGround, 'uDiagMode'),
        nightFactor: gl.getUniformLocation(this._progGround, 'uNightFactor'),
        shadowMap: gl.getUniformLocation(this._progGround, 'uShadowMap'),
        time: gl.getUniformLocation(this._progGround, 'uTime'),
      };
      if (this._uGround.shadowMap !== null && this._uGround.shadowMap !== undefined) {
        gl.uniform1i(this._uGround.shadowMap, 1);
      }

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
      };

      this._progShadow = this._createProgram(gl, SHADOW_VERTEX_SHADER_SRC, SHADOW_SHADER_SRC);
      this._uShadow = {
        viewProj: gl.getUniformLocation(this._progShadow, 'uViewProj'),
        model: gl.getUniformLocation(this._progShadow, 'uModel'),
        blur: gl.getUniformLocation(this._progShadow, 'uBlur'),
        alpha: gl.getUniformLocation(this._progShadow, 'uAlpha'),
      };

      // Upload static scene & aircraft VAOs
      this._meshSky = this._uploadMesh(gl, buildSkyDomeData(), true);
      this._meshGround = this._uploadMesh(gl, buildGroundQuadData(), true);
      this._meshShadow = this._uploadMesh(gl, buildUnitShadowQuadData(), true);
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
      this._shadowFallbackTex = this._createDummyWhiteTexture(gl);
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

  _uploadMesh(gl, mesh, posOnly = false) {
    const vao = gl.createVertexArray();
    this._vaos.push(vao);
    gl.bindVertexArray(vao);

    const vboPos = gl.createBuffer();
    this._buffers.push(vboPos);
    gl.bindBuffer(gl.ARRAY_BUFFER, vboPos);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.pos), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    if (!posOnly) {
      const vboNorm = gl.createBuffer();
      this._buffers.push(vboNorm);
      gl.bindBuffer(gl.ARRAY_BUFFER, vboNorm);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.norm), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

      const vboCol = gl.createBuffer();
      this._buffers.push(vboCol);
      gl.bindBuffer(gl.ARRAY_BUFFER, vboCol);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.col), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);

      const vboUv = gl.createBuffer();
      this._buffers.push(vboUv);
      gl.bindBuffer(gl.ARRAY_BUFFER, vboUv);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.uv), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0);
    }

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
        // Textured brushed asphalt surface (1024x2048 crisp aggregate + scaled ICAO markings)
        ctx.fillStyle = '#232830';
        ctx.fillRect(0, 0, 1024, 2048);
        let seed = 0x41F29A1B;
        for (let i = 0; i < 9000; i++) {
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
          const x = (seed % 1024);
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
          const y = (seed % 2048);
          const v = 30 + (seed & 31);
          ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
          ctx.fillRect(x, y, 1, 2);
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

  _initShadowFbo(gl) {
    this._hasShadowFbo = false;
    const isSoftwareGl = /swiftshader|llvmpipe|software|microsoft basic/i.test(this.gpuName || '');
    const canShadowFbo = !isSoftwareGl &&
      typeof gl.FRAMEBUFFER === 'number' &&
      typeof gl.FRAMEBUFFER_COMPLETE === 'number' &&
      typeof gl.DEPTH_ATTACHMENT === 'number' &&
      typeof gl.DEPTH_COMPONENT24 === 'number' &&
      typeof gl.DEPTH_COMPONENT === 'number' &&
      typeof gl.UNSIGNED_INT === 'number' &&
      typeof gl.NEAREST === 'number' &&
      typeof gl.createFramebuffer === 'function' &&
      typeof gl.bindFramebuffer === 'function' &&
      typeof gl.framebufferTexture2D === 'function' &&
      typeof gl.checkFramebufferStatus === 'function' &&
      typeof gl.deleteFramebuffer === 'function' &&
      typeof gl.colorMask === 'function';
    if (!canShadowFbo) return;

    try {
      this._progDepth = this._createProgram(gl, DEPTH_VERTEX_SHADER_SRC, DEPTH_FRAGMENT_SHADER_SRC);
      this._uDepth = {
        lightViewProj: gl.getUniformLocation(this._progDepth, 'uLightViewProj'),
        depthModel: gl.getUniformLocation(this._progDepth, 'uDepthModel'),
      };
      const depthTex = gl.createTexture();
      this._textures.push(depthTex);
      gl.bindTexture(gl.TEXTURE_2D, depthTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this._shadowSize, this._shadowSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);

      const fbo = gl.createFramebuffer();
      this._framebuffers.push(fbo);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (status === gl.FRAMEBUFFER_COMPLETE) {
        this._shadowFbo = fbo;
        this._shadowDepthTex = depthTex;
        this._hasShadowFbo = true;
      }
    } catch {
      try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); } catch {}
      this._hasShadowFbo = false;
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
    const glPxW = Math.max(1, Math.round(hudPxW * glScale));
    const glPxH = Math.max(1, Math.round(hudPxH * glScale));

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
    }
    if (!this.glAvailable) {
      this._drawDiagnosticOverlay();
    }
    return true;
  }

  setRenderScale(scale) {
    const next = clamp(finiteOr(scale, 1.0), 0.5, 1.0);
    if (Math.abs(next - this._renderScale) < 1e-4) return this._renderScale;
    this._renderScale = next;
    this.resize();
    return this._renderScale;
  }

  getRenderScale() {
    return this._renderScale;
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

  setReviewCamera(opts = {}) {
    if (!opts || typeof opts !== 'object') return { ...this._reviewCam };
    for (const k of ['yawDeg', 'pitchDeg', 'distanceM', 'offsetEast', 'offsetUp', 'offsetNorth', 'fovDeg']) {
      if (opts[k] !== undefined && Number.isFinite(Number(opts[k]))) {
        this._reviewCam[k] = Number(opts[k]);
      }
    }
    return { ...this._reviewCam };
  }

  resetTemporalState() {
    this._camState.initialized = false;
    this._impactStart = null;
    this._fxTrailTimer = 0;
    this._wasOnGroundFx = true;
    this._lastSceneTimeS = null;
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
      mapId: this.mapId,
      graphicsQuality: this.graphicsQuality,
      cameraMode: this.cameraMode,
      diagMode: this._diagMode,
      visualEnv: { ...this._visualEnv },
      contextLost: this._contextLost,
      glAvailable: this.glAvailable,
      programs: this._programs.length,
      vaos: this._vaos.length,
      buffers: this._buffers.length,
      textures: this._textures.length,
      framebuffers: this._framebuffers.length,
      sceneTimeS: this._timeS,
    };
  }

  setMap(mapId) {
    if (typeof mapId !== 'string' || !Object.hasOwn(AIRFIELD_MAPS, mapId)) return false;
    this.mapId = mapId;
    return true;
  }

  getMap() {
    return this.mapId;
  }

  setGraphicsQuality(quality) {
    if (typeof quality !== 'string' || !Object.hasOwn(GRAPHICS_QUALITIES, quality)) return false;
    this.graphicsQuality = quality;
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
    const reviewCamOpts = reviewMode ? { reviewMode: true, ...this._reviewCam } : null;
    computeCameraPose(this.cameraMode, simState, this._camState, camDt, this._camState, this._geom.wingspanM, this.hangarAzimuthDeg, reviewCamOpts);

    if (!this.glAvailable || !this.gl) {
      this._drawDiagnosticOverlay();
      return;
    }

    const gl = this.gl;
    const aspect = this.cssWidth / Math.max(1, this.cssHeight);
    const mapCfg = Object.hasOwn(AIRFIELD_MAPS, this.mapId) ? AIRFIELD_MAPS[this.mapId] : AIRFIELD_MAPS.classic;
    this._vSunDir[0] = mapCfg.sunDir[0]; this._vSunDir[1] = mapCfg.sunDir[1]; this._vSunDir[2] = mapCfg.sunDir[2];
    this._vFogColor[0] = mapCfg.fogColor[0]; this._vFogColor[1] = mapCfg.fogColor[1]; this._vFogColor[2] = mapCfg.fogColor[2];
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

    mat4Perspective(effFovDeg * DEG2RAD, aspect, this._camState.near, this._camState.far, this._mProj);
    mat4LookAt(this._camEyeScratch, this._camTargetScratch, this._camState.up, this._mView);
    mat4Multiply(this._mProj, this._mView, this._mViewProj);

    this._vCamPos[0] = this._camEyeScratch[0];
    this._vCamPos[1] = this._camEyeScratch[1];
    this._vCamPos[2] = this._camEyeScratch[2];

    const useModernLighting = Boolean(this.graphicsQuality === 'advanced' && mapCfg.modernShading > 0.5);
    const weatherCfg = Object.hasOwn(VISUAL_WEATHER_PRESETS, this._visualEnv.weather)
      ? VISUAL_WEATHER_PRESETS[this._visualEnv.weather]
      : VISUAL_WEATHER_PRESETS.clear;
    const effCloudCover = useModernLighting ? weatherCfg.cloudCover : 0.0;
    const effWetness = useModernLighting ? clamp(this._visualEnv.wetness, 0, 1) : 0.0;
    const effDusk = useModernLighting ? weatherCfg.dusk : 0.0;
    const effNight = useModernLighting ? weatherCfg.night : 0.0;
    const effDiag = useModernLighting ? (DIAGNOSTIC_MODES[this._diagMode] ?? 0) : 0;
    if (useModernLighting && (effDusk > 0.01 || effNight > 0.01)) {
      const duskFog = [0.68, 0.44, 0.34];
      const nightFog = [0.06, 0.09, 0.16];
      this._vFogColor[0] = lerp(lerp(this._vFogColor[0], duskFog[0], effDusk), nightFog[0], effNight);
      this._vFogColor[1] = lerp(lerp(this._vFogColor[1], duskFog[1], effDusk), nightFog[1], effNight);
      this._vFogColor[2] = lerp(lerp(this._vFogColor[2], duskFog[2], effDusk), nightFog[2], effNight);
      gl.clearColor(this._vFogColor[0], this._vFogColor[1], this._vFogColor[2], 1.0);
    }
    const useShadowMap = Boolean(this._hasShadowFbo && useModernLighting);
    if (useShadowMap) {
      this._renderShadowPass(gl, simState, mapCfg, impact);
    } else {
      mat4Identity(this._mLightViewProj);
    }
    const tex0 = typeof gl.TEXTURE0 === 'number' ? gl.TEXTURE0 : 0x84C0;
    gl.activeTexture(tex0 + 1);
    gl.bindTexture(gl.TEXTURE_2D, useShadowMap ? this._shadowDepthTex : this._shadowFallbackTex);
    gl.activeTexture(tex0);

    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // 1. Sky dome (centered on camera, no depth write)
    gl.useProgram(this._progSky);
    gl.depthMask(false);
    mat4Identity(this._mModel);
    mat4Translate(this._mModel, this._camEyeScratch, this._mModel);
    gl.uniformMatrix4fv(this._uSky.viewProj, false, this._mViewProj);
    gl.uniformMatrix4fv(this._uSky.model, false, this._mModel);
    gl.uniform3fv(this._uSky.sunDir, this._vSunDir);
    gl.uniform3fv(this._uSky.fogColor, this._vFogColor);
    gl.uniform1f(this._uSky.time, this._timeS);
    if (this._uSky.mapStyle !== null && this._uSky.mapStyle !== undefined) {
      gl.uniform1f(this._uSky.mapStyle, mapCfg.mapStyle);
    }
    if (this._uSky.graphicsQuality !== null && this._uSky.graphicsQuality !== undefined) {
      gl.uniform1f(this._uSky.graphicsQuality, useModernLighting ? 1.0 : 0.0);
    }
    if (this._uSky.cloudCover !== null && this._uSky.cloudCover !== undefined) {
      gl.uniform1f(this._uSky.cloudCover, effCloudCover);
    }
    if (this._uSky.duskFactor !== null && this._uSky.duskFactor !== undefined) {
      gl.uniform1f(this._uSky.duskFactor, effDusk);
    }
    if (this._uSky.nightFactor !== null && this._uSky.nightFactor !== undefined) {
      gl.uniform1f(this._uSky.nightFactor, effNight);
    }
    gl.bindVertexArray(this._meshSky.vao);
    gl.drawElements(gl.TRIANGLES, this._meshSky.count, this._meshSky.indexType, 0);
    gl.depthMask(true);

    // 2. Grass terrain (fwidth anti-aliased multi-scale turf)
    gl.useProgram(this._progGround);
    mat4Identity(this._mModel);
    gl.uniformMatrix4fv(this._uGround.viewProj, false, this._mViewProj);
    gl.uniformMatrix4fv(this._uGround.model, false, this._mModel);
    if (this._uGround.lightViewProj !== null && this._uGround.lightViewProj !== undefined) {
      gl.uniformMatrix4fv(this._uGround.lightViewProj, false, this._mLightViewProj);
    }
    gl.uniform3fv(this._uGround.sunDir, this._vSunDir);
    gl.uniform3fv(this._uGround.camPos, this._vCamPos);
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
    gl.bindVertexArray(this._meshGround.vao);
    gl.drawElements(gl.TRIANGLES, this._meshGround.count, this._meshGround.indexType, 0);

    // 3. Lit 3D world geometry (by selected map: classic preserved untouched vs modern / valley)
    gl.useProgram(this._progMain);
    gl.uniformMatrix4fv(this._uMain.viewProj, false, this._mViewProj);
    if (this._uMain.lightViewProj !== null && this._uMain.lightViewProj !== undefined) {
      gl.uniformMatrix4fv(this._uMain.lightViewProj, false, this._mLightViewProj);
    }
    gl.uniform3fv(this._uMain.sunDir, this._vSunDir);
    gl.uniform3fv(this._uMain.camPos, this._vCamPos);
    gl.uniform3fv(this._uMain.fogColor, this._vFogColor);
    gl.uniform1f(this._uMain.fogDensity, mapCfg.fogDensity);
    if (this._uMain.modernShading !== null && this._uMain.modernShading !== undefined) {
      gl.uniform1f(this._uMain.modernShading, useModernLighting ? 1.0 : 0.0);
    }
    if (this._uMain.useShadowMap !== null && this._uMain.useShadowMap !== undefined) {
      gl.uniform1f(this._uMain.useShadowMap, useShadowMap ? 1.0 : 0.0);
      gl.uniform1f(this._uMain.shadowTexel, 1.0 / this._shadowSize);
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
    if (this._uMain.materialKind !== null && this._uMain.materialKind !== undefined) {
      gl.uniform1f(this._uMain.materialKind, 0.0);
    }

    mat4Identity(this._mModel);
    if (mapCfg.mapStyle === 0) {
      // Preserved Classic First Map (zero alterations to hills, runway, or environment)
      this._drawMainMesh(gl, this._meshHills, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 8, 0.04, false);
      gl.uniform1f(this._uMain.runwayMaterial, 1);
      this._drawMainMesh(gl, this._meshRunway, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 12, 0.08, false);
      gl.uniform1f(this._uMain.runwayMaterial, 0);
      this._drawMainMesh(gl, this._meshBuildings, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 24, 0.18, false);
    } else if (mapCfg.mapStyle === 3) {
      this._drawMainMesh(gl, this._meshMarmaraHorizon, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 10, 0.05, false);

      if (useModernLighting) {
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

      this._drawMainMesh(gl, this._meshBuildings, this._mModel, WHITE_TINT, ZERO_EMISSIVE, useModernLighting ? 36 : 24, useModernLighting ? 0.28 : 0.18, false, useModernLighting ? 0.25 : 0.0);
      this._drawMainMesh(gl, this._meshMarmaraCampus, this._mModel, WHITE_TINT, ZERO_EMISSIVE, useModernLighting ? 32 : 20, useModernLighting ? 0.24 : 0.14, false, useModernLighting ? 0.18 : 0.0);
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
        this._drawMainMesh(
          gl,
          this._meshPapiLamp,
          this._mPart,
          isWhite ? this._papiWhiteTint : this._papiRedTint,
          isWhite ? this._papiWhiteEmissive : this._papiRedEmissive,
          24,
          0.3,
          false
        );
      }
      mat4Identity(this._mModel);
    } else {
      const isValley = mapCfg.mapStyle === 2;
      if (this._uMain.materialKind !== null && this._uMain.materialKind !== undefined && useModernLighting) {
        gl.uniform1f(this._uMain.materialKind, isValley ? 6.0 : 0.0);
      }
      this._drawMainMesh(gl, isValley ? this._meshValleyMountains : this._meshModernMountains, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 10, 0.05, false);
      if (this._uMain.materialKind !== null && this._uMain.materialKind !== undefined) {
        gl.uniform1f(this._uMain.materialKind, 0.0);
      }

      if (useModernLighting) {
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

      this._drawMainMesh(gl, this._meshBuildings, this._mModel, WHITE_TINT, ZERO_EMISSIVE, useModernLighting ? 36 : 24, useModernLighting ? 0.28 : 0.18, false, useModernLighting ? 0.25 : 0.0);
      this._drawMainMesh(gl, isValley ? this._meshValleyExtras : this._meshModernExtras, this._mModel, WHITE_TINT, ZERO_EMISSIVE, useModernLighting ? 28 : 20, useModernLighting ? 0.22 : 0.14, false, useModernLighting ? 0.14 : 0.0);
      if (useModernLighting) {
        this._drawMainMesh(gl, isValley ? this._meshValleyTrees : this._meshModernTrees, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 6, 0.04, false);
      }

      // Rotating ATC radar atop tower at [-44, 14.85, 12]
      this._vec3Scratch[0] = -44; this._vec3Scratch[1] = 14.85; this._vec3Scratch[2] = 12;
      mat4Translate(this._mModel, this._vec3Scratch, this._mPart);
      mat4RotateY(this._mPart, (this._timeS * 0.9) % (Math.PI * 2), this._mPart);
      this._drawMainMesh(gl, this._meshModernRadar, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.45, false, 0.20, 4.0);

      // PAPI glideslope housing & live RED/WHITE lamps at runway left touchdown abeam
      mat4Identity(this._mModel);
      this._drawMainMesh(gl, this._meshPapiHousing, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 16, 0.18, false);
      const papiStates = computePapiLights(simState?.pose);
      for (let i = 0; i < 4; i++) {
        const isWhite = papiStates[i];
        this._vec3Scratch[0] = -16.8 + i * 1.25; this._vec3Scratch[1] = 0.28; this._vec3Scratch[2] = 82.46;
        mat4Translate(this._mModel, this._vec3Scratch, this._mPart);
        this._drawMainMesh(
          gl,
          this._meshPapiLamp,
          this._mPart,
          isWhite ? this._papiWhiteTint : this._papiRedTint,
          isWhite ? this._papiWhiteEmissive : this._papiRedEmissive,
          24,
          0.3,
          false
        );
      }
      mat4Identity(this._mModel);
    }

    // Runway edge lights (slightly emissive)
    this._emissiveScratch[0] = 0.45; this._emissiveScratch[1] = 0.45; this._emissiveScratch[2] = 0.45;
    this._drawMainMesh(gl, this._meshRunwayLights, this._mModel, WHITE_TINT, this._emissiveScratch, 24, 0.3, false);

    // Distance signboards with procedural atlas texture
    gl.activeTexture(tex0);
    gl.bindTexture(gl.TEXTURE_2D, this._signsTexture);
    gl.uniform1i(this._uMain.tex, 0);
    this._drawMainMesh(gl, this._meshSigns, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 16, 0.15, true);

    // 4. Animated Windsock (north = -85, east = +14 -> webgl [14, 0, 85])
    const ws = computeWindsockTransform(simState?.velocity, this._timeS);
    mat4Identity(this._mModel);
    mat4Translate(this._mModel, ws.positionWebgl, this._mModel);
    this._drawMainMesh(gl, this._meshWindsockMast, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 16, 0.2, false);

    mat4Identity(this._mPart);
    mat4Translate(this._mPart, [14, 4.46, 85], this._mPart);
    mat4RotateY(this._mPart, ws.yawRad, this._mPart);
    for (let i = 0; i < 5; i++) {
      mat4RotateX(this._mPart, ws.segmentAnglesRad[i], this._mPart);
      this._drawMainMesh(gl, this._meshWindsockSegs[i], this._mPart, WHITE_TINT, ZERO_EMISSIVE, 10, 0.1, false);
      mat4Translate(this._mPart, [0, 0, 0.34], this._mPart);
    }

    // 5. Dynamic Ground Shadow beneath aircraft (and target UAV if present) at y = 0.03
    const shadowParams = computeGroundShadowParams(simState?.pose, this._geom);
    computeGroundShadowMatrix(simState?.pose, this._geom, this._mModel);
    gl.useProgram(this._progShadow);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-2, -2);
    gl.uniformMatrix4fv(this._uShadow.viewProj, false, this._mViewProj);
    gl.uniformMatrix4fv(this._uShadow.model, false, this._mModel);
    gl.uniform1f(this._uShadow.blur, shadowParams.blur);
    gl.uniform1f(this._uShadow.alpha, shadowParams.alpha);
    gl.bindVertexArray(this._meshShadow.vao);
    if (!impact) gl.drawElements(gl.TRIANGLES, this._meshShadow.count, this._meshShadow.indexType, 0);

    const targetUav = this.scenarioObjects.targetUav;
    if (targetUav) {
      const tShadow = computeGroundShadowParams(targetUav);
      computeGroundShadowMatrix(targetUav, this._mModel);
      gl.uniformMatrix4fv(this._uShadow.model, false, this._mModel);
      gl.uniform1f(this._uShadow.blur, tShadow.blur);
      gl.uniform1f(this._uShadow.alpha, tShadow.alpha);
      gl.drawElements(gl.TRIANGLES, this._meshShadow.count, this._meshShadow.indexType, 0);
    }

    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // 6. Configurable Multi-Airframe UAV Model (hidden in FPV to keep cockpit view unobstructed)
    const propRpm = Math.max(0, finiteOr(simState?.surfaces?.propRpm, 0));
    const rawRpmL = simState?.propulsion?.rotorRpmL;
    const rawRpmR = simState?.propulsion?.rotorRpmR;
    const hasSplitRpm = (Number.isFinite(rawRpmL) && rawRpmL > 0) || (Number.isFinite(rawRpmR) && rawRpmR > 0);
    const rpmL = hasSplitRpm ? Math.max(0, finiteOr(rawRpmL, 0)) : propRpm;
    const rpmR = hasSplitRpm ? Math.max(0, finiteOr(rawRpmR, 0)) : propRpm;
    const spinRate = rpm => Math.min((rpm / 60) * Math.PI * 2, 34.0);
    if (hasSceneTime) {
      this._propAngleL = (spinRate(rpmL) * this._timeS) % (Math.PI * 2);
      this._propAngleR = (spinRate(rpmR) * this._timeS) % (Math.PI * 2);
    } else {
      this._propAngleL = (this._propAngleL + spinRate(rpmL) * dt) % (Math.PI * 2);
      this._propAngleR = (this._propAngleR + spinRate(rpmR) * dt) % (Math.PI * 2);
    }
    this._propAngleRad = this._propAngleL;

    if (!impact && this.cameraMode !== CAMERA_MODES.FPV) {
      gl.useProgram(this._progMain);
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

      // Fuselage (unscaled) & canopy / dorsal hatches
      const bodyMatKind = isV2 ? 0.0 : isV3 ? 1.0 : (useModernLighting ? 1.0 : 0.0);
      this._drawMainMesh(gl, meshFuselage, this._mModel, WHITE_TINT, ZERO_EMISSIVE, bodySpecPow, bodySpecStr, false, bodyFresnel, bodyMatKind);
      this._drawMainMesh(
        gl,
        meshCanopy,
        this._mModel,
        WHITE_TINT,
        ZERO_EMISSIVE,
        isV3 ? 28 : (useModernLighting ? 128 : 48),
        isV3 ? 0.22 : (useModernLighting ? 1.15 : 0.40),
        false,
        isV3 ? 0.08 : (useModernLighting ? 0.88 : 0.0),
        isV3 ? 1.0 : 3.0
      );

      // Main Wing at selected wingMount height and wingDihedralDeg (scaled by spanScale in X and chordScale in Z)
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
      this._drawMainMesh(gl, meshWingCenter, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false);

      mat4Translate(this._mModel, [0, mountY, 0], this._mWingL);
      mat4RotateZ(this._mWingL, -wingDihRad, this._mWingL);
      this._mPanelL.set(this._mWingL);
      if (sweep) for (let i = 0; i < 3; i++) this._mPanelL[i] += -sweep * this._mWingL[8 + i];
      mat4Scale(this._mPanelL, [wingLBroken ? spanScale * 0.42 : spanScale, 1, chordScale], this._mPart);
      this._drawMainMesh(gl, meshWingL, this._mPart, wingLTint, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false);

      mat4Translate(this._mModel, [0, mountY, 0], this._mWingR);
      mat4RotateZ(this._mWingR, wingDihRad, this._mWingR);
      this._mPanelR.set(this._mWingR);
      if (sweep) for (let i = 0; i < 3; i++) this._mPanelR[i] += sweep * this._mWingR[8 + i];
      mat4Scale(this._mPanelR, [wingRBroken ? spanScale * 0.42 : spanScale, 1, chordScale], this._mPart);
      this._drawMainMesh(gl, meshWingR, this._mPart, wingRTint, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false);

      const tailShiftZ = ((g.tailArmRatio || 1.0) - 1.0) * 0.24;
      const gearCollapsed = dmg?.gear === 'collapsed';
      if (!gearCollapsed) {
        if (g.gearType === 'tricycle') {
          this._drawMainMesh(gl, this._meshNoseGear, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 24, 0.3, false, 0.02, 2.0);
        } else if (g.gearType === 'taildragger') {
          mat4Translate(this._mModel, [0, -0.06, 0.50 + tailShiftZ], this._mTmpA);
          mat4Scale(this._mTmpA, [0.65, 0.65, 0.65], this._mPart);
          this._drawMainMesh(gl, this._meshGearWheel, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.3, false, 0.02, 2.0);
        }

        // Landing gear main wheels & tailwheel (tricycle or taildragger; none for belly_handlaunch)
        if (g.gearType !== 'belly_handlaunch') {
          const gearX = 0.22 * spanScale;
          const gearZ = g.gearType === 'taildragger' ? -0.14 : 0.12;
          mat4Translate(this._mModel, [-gearX, -0.14, gearZ], this._mPart);
          this._drawMainMesh(gl, this._meshGearWheel, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.3, false, 0.02, 2.0);
          mat4Translate(this._mModel, [gearX, -0.14, gearZ], this._mPart);
          this._drawMainMesh(gl, this._meshGearWheel, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.3, false, 0.02, 2.0);
        }
      }

      // Port (RED) & Starboard (GREEN) Glowing Nav Beacons
      const tipX = 0.70 * spanScale;
      const tipZ = 0.015 * (chordScale - 1) + sweep * tipX;
      if (!wingLBroken) {
        mat4Translate(this._mWingL, [-tipX, 0.028, tipZ], this._mPart);
        this._emissiveScratch[0] = 0.85; this._emissiveScratch[1] = 0.08; this._emissiveScratch[2] = 0.08;
        this._drawMainMesh(gl, this._meshNavLeft, this._mPart, WHITE_TINT, this._emissiveScratch, 24, 0.5, false);
      }
      if (!wingRBroken) {
        mat4Translate(this._mWingR, [tipX, 0.028, tipZ], this._mPart);
        this._emissiveScratch[0] = 0.08; this._emissiveScratch[1] = 0.85; this._emissiveScratch[2] = 0.22;
        this._drawMainMesh(gl, this._meshNavRight, this._mPart, WHITE_TINT, this._emissiveScratch, 24, 0.5, false);
      }

      // Animated Ailerons / Elevons
      const angles = computeVTailSurfaceAnglesRad(simState?.surfaces);
      const flapRad = clamp(Number(simState?.surfaces?.flapPos ?? simState?.aero?.flapPos) || 0, 0, 1) * 0.65;

      if (!wingLBroken) {
        mat4Translate(this._mPanelL, [-0.465 * spanScale, 0.023, (isV3 ? 0.072 : 0.085) * chordScale], this._mPart);
        mat4RotateX(this._mPart, angles.leftAileronRad, this._mPart);
        mat4Scale(this._mPart, [spanScale, 1, chordScale], this._mPart);
        this._drawMainMesh(gl, meshAileron, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);
      }

      if (!wingRBroken) {
        mat4Translate(this._mPanelR, [0.465 * spanScale, 0.023, (isV3 ? 0.072 : 0.085) * chordScale], this._mPart);
        mat4RotateX(this._mPart, angles.rightAileronRad, this._mPart);
        mat4Scale(this._mPart, [spanScale, 1, chordScale], this._mPart);
        this._drawMainMesh(gl, meshAileron, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);
      }

      // Optional Inboard Flaps
      if (g.hasFlaps && tailType !== 'flying_wing') {
        mat4Translate(this._mPanelL, [-0.20 * spanScale, 0.015, 0.14 * chordScale], this._mPart);
        mat4RotateX(this._mPart, flapRad, this._mPart);
        mat4Scale(this._mPart, [spanScale, 1, chordScale], this._mPart);
        this._drawMainMesh(gl, this._meshFlap, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);

        mat4Translate(this._mPanelR, [0.20 * spanScale, 0.015, 0.14 * chordScale], this._mPart);
        mat4RotateX(this._mPart, flapRad, this._mPart);
        mat4Scale(this._mPart, [spanScale, 1, chordScale], this._mPart);
        this._drawMainMesh(gl, this._meshFlap, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);
      }

      // Empennage Geometry by tailType + optional Winglets/Endplates
      const elevRad = angles.leftTaileronRad;
      const rudRad = -angles.rightTaileronRad;

      if (g.wingtipType === 'winglet' || g.wingtipType === 'endplate') {
        const wY = g.wingtipType === 'endplate' ? -0.025 : 0.022;
        const wMeshL = isV2 && g.wingtipType === 'winglet' ? this._meshWingletV2L : this._meshWinglet;
        const wMeshR = isV2 && g.wingtipType === 'winglet' ? this._meshWingletV2R : this._meshWinglet;
        if (!wingLBroken) {
          mat4Translate(this._mWingL, [-tipX, wY, tipZ + 0.02], this._mPart);
          this._drawMainMesh(gl, wMeshL, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false);
        }
        if (!wingRBroken) {
          mat4Translate(this._mWingR, [tipX, wY, tipZ + 0.02], this._mPart);
          this._drawMainMesh(gl, wMeshR, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false);
        }
      }

      if (tailType === 'v_tail') {
        const vTailZShift = tailShiftZ + (isV2 ? -0.22 : 0);
        getVTailHingeTransform('left', 0, dihedralDeg, this._mTmpA);
        mat4Translate(this._mModel, [0, 0, vTailZShift], this._mPart);
        mat4Multiply(this._mPart, this._mTmpA, this._mPart);
        this._drawMainMesh(gl, meshVTailFinL, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false);

        getVTailHingeTransform('right', 0, dihedralDeg, this._mTmpA);
        mat4Translate(this._mModel, [0, 0, vTailZShift], this._mPart);
        mat4Multiply(this._mPart, this._mTmpA, this._mPart);
        this._drawMainMesh(gl, meshVTailFinR, this._mPart, WHITE_TINT, ZERO_EMISSIVE, wingSpecPow, wingSpecStr, false);

        getVTailHingeTransform('left', angles.leftTaileronRad, dihedralDeg, this._mTmpA);
        mat4Translate(this._mModel, [0, 0, vTailZShift], this._mPart);
        mat4Multiply(this._mPart, this._mTmpA, this._mPart);
        this._drawMainMesh(gl, meshTaileronL, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);

        getVTailHingeTransform('right', angles.rightTaileronRad, dihedralDeg, this._mTmpA);
        mat4Translate(this._mModel, [0, 0, vTailZShift], this._mPart);
        mat4Multiply(this._mPart, this._mTmpA, this._mPart);
        this._drawMainMesh(gl, meshTaileronR, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);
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
          this._drawMainMesh(gl, mesh, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 40, 0.35, false);
        };
        for (const sx of [-1, 1]) {
          mat4Translate(this._mModel, [sx * 0.19 * spanScale, 0.020 + mountY * 0.4, 0.34 + tailShiftZ * 0.5], this._mPart);
          this._drawMainMesh(gl, this._meshTailBoom, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 36, 0.35, false);
        }
        drawInvPanel(false, 0, this._meshVTailFinL);
        drawInvPanel(true, 0, this._meshVTailFinR);
        drawInvPanel(false, angles.leftTaileronRad, this._meshTaileronL);
        drawInvPanel(true, angles.rightTaileronRad, this._meshTaileronR);
      } else if (tailType === 't_tail' || tailType === 'conventional' || tailType === 'cruciform') {
        mat4Translate(this._mModel, [0, 0.025, 0.51 + tailShiftZ], this._mPart);
        this._drawMainMesh(gl, this._meshVStab, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.42, false);

        mat4Translate(this._mModel, [0, 0.025, 0.545 + tailShiftZ], this._mPart);
        mat4RotateY(this._mPart, rudRad, this._mPart);
        this._drawMainMesh(gl, this._meshRudder, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);

        const hStabY = tailType === 't_tail' ? 0.265 : tailType === 'cruciform' ? 0.145 : 0.030;
        mat4Translate(this._mModel, [0, hStabY, 0.51 + tailShiftZ], this._mPart);
        this._drawMainMesh(gl, this._meshHStab, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.42, false);

        mat4Translate(this._mModel, [0, hStabY, 0.535 + tailShiftZ], this._mPart);
        mat4RotateX(this._mPart, elevRad, this._mPart);
        this._drawMainMesh(gl, this._meshElevator, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);
      } else if (tailType === 'twin_boom') {
        const boomX = 0.24 * spanScale;
        for (const sx of [-1, 1]) {
          mat4Translate(this._mModel, [sx * boomX, 0.020 + mountY * 0.5, 0.34 + tailShiftZ * 0.5], this._mPart);
          this._drawMainMesh(gl, this._meshTailBoom, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 36, 0.35, false);

          mat4Translate(this._mModel, [sx * boomX, 0.025, 0.51 + tailShiftZ], this._mPart);
          this._drawMainMesh(gl, this._meshVStab, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.42, false);

          mat4Translate(this._mModel, [sx * boomX, 0.025, 0.545 + tailShiftZ], this._mPart);
          mat4RotateY(this._mPart, rudRad, this._mPart);
          this._drawMainMesh(gl, this._meshRudder, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);
        }
        mat4Translate(this._mModel, [0, 0.22, 0.51 + tailShiftZ], this._mTmpA);
        mat4Scale(this._mTmpA, [Math.max(1.0, spanScale * 0.96), 1, 1], this._mPart);
        this._drawMainMesh(gl, this._meshHStab, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 48, 0.42, false);

        mat4Translate(this._mModel, [0, 0.22, 0.535 + tailShiftZ], this._mTmpA);
        mat4RotateX(this._mTmpA, elevRad, this._mTmpA);
        mat4Scale(this._mTmpA, [Math.max(1.0, spanScale * 0.96), 1, 1], this._mPart);
        this._drawMainMesh(gl, this._meshElevator, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 24, 0.25, false);
      } else if (tailType === 'flying_wing' && g.wingtipType !== 'winglet' && g.wingtipType !== 'endplate') {
        if (!wingLBroken) {
          mat4Translate(this._mWingL, [-tipX, 0.022, tipZ + 0.03], this._mPart);
          this._drawMainMesh(gl, this._meshWinglet, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 42, 0.35, false);
        }
        if (!wingRBroken) {
          mat4Translate(this._mWingR, [tipX, 0.022, tipZ + 0.03], this._mPart);
          this._drawMainMesh(gl, this._meshWinglet, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 42, 0.35, false);
        }
      }

      // Motor Nacelles & Propellers by motorLayout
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
        this._drawMainMesh(gl, this._meshAircraftNacelle, this._mPart, nacTintL, nacEmisL, 48, 0.42, false);
        propPositions.push({ frame: this._mModel, pos: [0, 0.0, -0.555], angle: this._propAngleL, rpm: rpmL, broken: mLBroken });
      } else if (motorLayout === 'single_pusher') {
        const pushZ = tailType === 'twin_boom' ? 0.20 : 0.53;
        const pushY = tailType === 'twin_boom' ? 0.035 : 0.025;
        mat4Translate(this._mModel, [0, pushY, pushZ], this._mPart);
        this._drawMainMesh(gl, this._meshAircraftNacelle, this._mPart, nacTintL, nacEmisL, 48, 0.42, false);
        propPositions.push({ frame: this._mModel, pos: [0, pushY, pushZ + 0.11], angle: -this._propAngleL, rpm: rpmL, broken: mLBroken });
      } else if (motorLayout === 'twin_pusher') {
        const nacelleX = 0.28 * spanScale;
        const nacelleZ = 0.14 + 0.08 * (chordScale - 1) + sweep * nacelleX;
        const propZ = nacelleZ + 0.11;
        mat4Translate(this._mWingL, [-nacelleX, 0.022, nacelleZ], this._mPart);
        this._drawMainMesh(gl, this._meshAircraftNacelle, this._mPart, nacTintL, nacEmisL, 48, 0.42, false);
        mat4Translate(this._mWingR, [nacelleX, 0.022, nacelleZ], this._mPart);
        this._drawMainMesh(gl, this._meshAircraftNacelle, this._mPart, nacTintR, nacEmisR, 48, 0.42, false);
        propPositions.push({ frame: this._mWingL, pos: [-nacelleX, 0.022, propZ], angle: this._propAngleL, rpm: rpmL, broken: mLBroken });
        propPositions.push({ frame: this._mWingR, pos: [nacelleX, 0.022, propZ], angle: -this._propAngleR, rpm: rpmR, broken: mRBroken });
      } else {
        const nacelleX = (isV3 ? 0.27 : 0.28) * spanScale;
        const nacelleZ = isV2
          ? (-0.075 - 0.10 * (chordScale - 1) + sweep * nacelleX)
          : isV3
            ? (-0.06 - 0.09 * (chordScale - 1) + sweep * nacelleX)
            : (-0.10 - 0.11 * (chordScale - 1) + sweep * nacelleX);
        const propZ = isV2
          ? (nacelleZ - 0.096)
          : isV3
            ? (nacelleZ - 0.245)
            : (nacelleZ - 0.115);
        mat4Translate(this._mWingL, [-nacelleX, 0.022, nacelleZ], this._mPart);
        this._drawMainMesh(gl, meshNacelle, this._mPart, nacTintL, nacEmisL, wingSpecPow, wingSpecStr, false);
        if (isV3) {
          mat4Translate(this._mWingL, [-nacelleX, 0.022, nacelleZ + 0.01], this._mPart);
          this._drawMainMesh(gl, this._meshGpsMastV3, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 36, 0.30, false);
        }
        mat4Translate(this._mWingR, [nacelleX, 0.022, nacelleZ], this._mPart);
        this._drawMainMesh(gl, meshNacelle, this._mPart, nacTintR, nacEmisR, wingSpecPow, wingSpecStr, false);
        propPositions.push({ frame: this._mWingL, pos: [-nacelleX, 0.022, propZ], angle: this._propAngleL, rpm: rpmL, broken: mLBroken });
        propPositions.push({ frame: this._mWingR, pos: [nacelleX, 0.022, propZ], angle: -this._propAngleR, rpm: rpmR, broken: mRBroken });
      }

      for (const mp of propPositions) {
        const pScale = mp.broken ? propScale * 0.32 : propScale;
        mat4Translate(mp.frame, mp.pos, this._mTmpA);
        mat4RotateZ(this._mTmpA, mp.angle, this._mTmpA);
        mat4Scale(this._mTmpA, [pScale, pScale, 1], this._mPart);
        this._drawMainMesh(gl, meshProp, this._mPart, mp.broken ? BROKEN_WING_TINT : WHITE_TINT, ZERO_EMISSIVE, 32, 0.3, false);
      }

      // Prop blur discs (transparent pass)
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

    // 6b. Teknofest Savaşan İHA Enemy Target UAV (ALWAYS visible, including in FPV!)
    if (targetUav) {
      gl.useProgram(this._progMain);
      buildAircraftBasisMatrix(targetUav, this._mModel);
      this._drawMainMesh(gl, this._meshTargetUavBody, this._mModel, WHITE_TINT, ZERO_EMISSIVE, 42, 0.38, false);

      const tSpin = (this._timeS * 28.0) % (Math.PI * 2);
      mat4Translate(this._mModel, [0, 0, -0.59], this._mPart);
      mat4RotateZ(this._mPart, tSpin, this._mPart);
      this._drawMainMesh(gl, this._meshPropBlades, this._mPart, WHITE_TINT, ZERO_EMISSIVE, 32, 0.3, false);
    }

    // 7. Atmospheric Effects, Scenario Gates & Target Beacon (transparent blended pass)
    this._stepAndRenderEffects(gl, simState, dt, useModernLighting);
    this._renderScenarioObjects(gl);
    if (impact) this._drawCrashEffect(gl, impact, this._timeS - this._impactStart);

    // 8. Canvas2D HUD Overlay
    const hudModel = computeHudTelemetryModel(
      simState,
      this.scenarioObjects,
      this._camState,
      uiOptions,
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
            this._spawnFx(1, px + 0.16 * Math.cos(ang), Math.max(0.08, py - 0.12), pz + 0.16 * Math.sin(ang),
              0.75 * Math.cos(ang), 0.35 + (i % 3) * 0.12, 0.75 * Math.sin(ang), 0.65, 0.32);
          }
        }
        const highLoad = !onGround && !impact && tas > 20 && (aoa > 6.5 || loadG > 1.8 || stallProx > 0.48);
        this._fxTrailTimer += dt;
        if (highLoad && this._fxTrailTimer >= 0.035) {
          this._fxTrailTimer = 0;
          const halfSpan = this._geom.wingspanM * 0.5;
          const mountY = this._geom.wingMount === 'high' ? 0.040 : this._geom.wingMount === 'low' ? -0.032 : 0.0;
          const rx = this._mTmpA[0], ry = this._mTmpA[1], rz = this._mTmpA[2];
          const ux = this._mTmpA[4], uy = this._mTmpA[5], uz = this._mTmpA[6];
          this._spawnFx(0, px - rx * halfSpan + ux * mountY, py - ry * halfSpan + uy * mountY, pz - rz * halfSpan + uz * mountY,
            0, 0.08, 0, 0.42, 0.14);
          this._spawnFx(0, px + rx * halfSpan + ux * mountY, py + ry * halfSpan + uy * mountY, pz + rz * halfSpan + uz * mountY,
            0, 0.08, 0, 0.42, 0.14);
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
      const rad = s.size * (0.45 + 1.15 * Math.sin(Math.PI * frac));
      const r = s.kind === 1 ? 0.86 : 0.94;
      const g = s.kind === 1 ? 0.87 : 0.96;
      const b = s.kind === 1 ? 0.88 : 1.00;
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
    this._tintScratch[0] = 1; this._tintScratch[1] = 1; this._tintScratch[2] = 1; this._tintScratch[3] = 0.36;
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

  _drawDepthMesh(gl, mesh, modelMat) {
    gl.uniformMatrix4fv(this._uDepth.depthModel, false, modelMat);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0);
  }

  _renderShadowPass(gl, simState, mapCfg, impact) {
    const pose = simState?.pose;
    let px = 0, pz = 0;
    if (pose && isFiniteVec3(pose.webglPos)) {
      px = clamp(Number(pose.webglPos[0]), -160, 160);
      pz = clamp(Number(pose.webglPos[2]), -160, 160);
    } else if (pose) {
      const wp = aerospaceToWebgl(pose);
      px = clamp(wp[0], -160, 160);
      pz = clamp(wp[2], -160, 160);
    }
    const isHangar = this.cameraMode === CAMERA_MODES.HANGAR;
    const halfExtent = isHangar ? 10 : (pose?.up ?? 0) < 12 ? 32 : 75;
    const nearClip = isHangar ? 80 : 10;
    const farClip = isHangar ? 200 : 320;
    const texelWorld = (halfExtent * 2) / Math.max(1, this._shadowSize);
    const snapPx = Math.round(px / texelWorld) * texelWorld;
    const snapPz = Math.round(pz / texelWorld) * texelWorld;
    this._lightTargetScratch[0] = snapPx; this._lightTargetScratch[1] = 0; this._lightTargetScratch[2] = snapPz;
    this._lightEyeScratch[0] = snapPx + mapCfg.sunDir[0] * 140;
    this._lightEyeScratch[1] = Math.max(20, mapCfg.sunDir[1] * 140);
    this._lightEyeScratch[2] = snapPz + mapCfg.sunDir[2] * 140;

    mat4Ortho(-halfExtent, halfExtent, -halfExtent, halfExtent, nearClip, farClip, this._mLightProj);
    mat4LookAt(this._lightEyeScratch, this._lightTargetScratch, DEFAULT_UNIT_AXIS_Y, this._mLightView);
    mat4Multiply(this._mLightProj, this._mLightView, this._mLightViewProj);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this._shadowFbo);
    gl.viewport(0, 0, this._shadowSize, this._shadowSize);
    gl.colorMask(false, false, false, false);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this._progDepth);
    gl.uniformMatrix4fv(this._uDepth.lightViewProj, false, this._mLightViewProj);

    mat4Identity(this._mModel);
    this._drawDepthMesh(gl, this._meshBuildings, this._mModel);
    if (mapCfg.mapStyle === 1) {
      this._drawDepthMesh(gl, this._meshModernExtras, this._mModel);
      this._drawDepthMesh(gl, this._meshModernTrees, this._mModel);
    } else if (mapCfg.mapStyle === 2) {
      this._drawDepthMesh(gl, this._meshValleyExtras, this._mModel);
      this._drawDepthMesh(gl, this._meshValleyTrees, this._mModel);
    } else if (mapCfg.mapStyle === 3) {
      this._drawDepthMesh(gl, this._meshMarmaraCampus, this._mModel);
      this._drawDepthMesh(gl, this._meshMarmaraTrees, this._mModel);
    }

    if (!impact) {
      buildAircraftBasisMatrix(pose, this._mModel);
      const g = this._geom;
      const isV2 = g.visualModel === 'supernova_v2';
      const isV3 = g.visualModel === 'supernova_v3';
      const shadowFuse = isV2 ? this._meshAircraftFuselageV2 : isV3 ? this._meshAircraftFuselageV3 : this._meshAircraftFuselage;
      const shadowWingC = isV2 ? this._meshAircraftWingCenterV2 : isV3 ? this._meshAircraftWingCenterV3 : this._meshAircraftWingCenter;
      const shadowWingL = isV2 ? this._meshAircraftWingLV2 : isV3 ? this._meshAircraftWingLV3 : this._meshAircraftWingL;
      const shadowWingR = isV2 ? this._meshAircraftWingRV2 : isV3 ? this._meshAircraftWingRV3 : this._meshAircraftWingR;
      this._drawDepthMesh(gl, shadowFuse, this._mModel);
      const mountY = g.wingMount === 'high' ? 0.040 : g.wingMount === 'low' ? -0.032 : 0.0;
      mat4Translate(this._mModel, [0, mountY, 0], this._mTmpA);
      mat4Scale(this._mTmpA, [1, 1, g.chordScale], this._mPart);
      this._drawDepthMesh(gl, shadowWingC, this._mPart);
      mat4Scale(this._mTmpA, [g.spanScale, 1, g.chordScale], this._mPart);
      this._drawDepthMesh(gl, shadowWingL, this._mPart);
      this._drawDepthMesh(gl, shadowWingR, this._mPart);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.colorMask(true, true, true, true);
    gl.viewport(0, 0, this.webglCanvas.width, this.webglCanvas.height);
  }

  _drawMainMesh(gl, mesh, modelMat, tint, emissive, specPower, specStrength, useTexture, fresnelStrength = 0.08, materialKind = 0.0) {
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
    gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0);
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

    if (m.cameraMode === CAMERA_MODES.FPV) {
      this._drawFpvHud(ctx, w, h, m);
    } else {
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
