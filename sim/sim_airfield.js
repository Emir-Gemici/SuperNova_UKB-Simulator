// Shared by the live renderer, the flight model and headless session replay.
// RTE map coordinates are in metres, x east, y up and z south.
function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

/** Optional slope receives the bilinear patch's height derivatives in N/E order. */
export function sampleRteTerrainHeight(meta, heightsF32, x, z, slope = null) {
  if (slope) { slope.north = 0; slope.east = 0; }
  if (!meta || !heightsF32 || !meta.boundsLocalM) return 0.0;
  const w = Number(meta.gridWidth) | 0;
  const h = Number(meta.gridHeight) | 0;
  if (w < 2 || h < 2 || heightsF32.length < w * h) return 0.0;
  const xMin = Number(meta.boundsLocalM.xMin);
  const xMax = Number(meta.boundsLocalM.xMax);
  const zMin = Number(meta.boundsLocalM.zMin);
  const zMax = Number(meta.boundsLocalM.zMax);
  const u = clamp(((Number(x) || 0) - xMin) / Math.max(xMax - xMin, 1e-9) * (w - 1), 0, w - 1);
  const v = clamp(((Number(z) || 0) - zMin) / Math.max(zMax - zMin, 1e-9) * (h - 1), 0, h - 1);
  const x0 = Math.min(Math.floor(u), w - 2), y0 = Math.min(Math.floor(v), h - 2);
  const x1 = x0 + 1, y1 = y0 + 1;
  const fx = u - x0, fy = v - y0;
  const q00 = heightsF32[y0 * w + x0];
  const q10 = heightsF32[y0 * w + x1];
  const q01 = heightsF32[y1 * w + x0];
  const q11 = heightsF32[y1 * w + x1];
  if (slope) {
    if (x >= xMin && x <= xMax && xMax > xMin) {
      slope.east = ((q10 - q00) * (1 - fy) + (q11 - q01) * fy) * (w - 1) / (xMax - xMin);
    }
    if (z >= zMin && z <= zMax && zMax > zMin) {
      slope.north = -((q01 - q00) * (1 - fx) + (q11 - q10) * fx) * (h - 1) / (zMax - zMin);
    }
  }
  return (q00 * (1 - fx) + q10 * fx) * (1 - fy) + (q01 * (1 - fx) + q11 * fx) * fy;
}

function pointInRing2dJs(px, pz, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1];
    const xj = ring[j][0], zj = ring[j][1];
    if (((zi > pz) !== (zj > pz)) && (px < (xj - xi) * (pz - zi) / (zj - zi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function pointToSegDistSq2dJs(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 <= 1e-12) {
    const ex = px - ax, ez = pz - az;
    return ex * ex + ez * ez;
  }
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
  const ex = px - (ax + t * dx), ez = pz - (az + t * dz);
  return ex * ex + ez * ez;
}

function pointWithinRingEdge2dJs(px, pz, ring, padM) {
  if (!ring || ring.length < 2 || padM <= 0) return false;
  const padSq = padM * padM;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (pointToSegDistSq2dJs(px, pz, ring[j][0], ring[j][1], ring[i][0], ring[i][1]) <= padSq) {
      return true;
    }
  }
  return false;
}

// boundsOnly is a conservative broad phase. A wing may reach a roof ridge
// even if the centre of the aircraft is over the eaves or an inner courtyard.
export function checkRtePointCollision(colliders, x, y, z, padM = 0, boundsOnly = false) {
  if (!colliders || !colliders.grid || !colliders.buildings) return null;
  const cs = Number(colliders.cellSizeM) || 32.0;
  const queryPad = Math.max(0, padM) + 2.1;
  const cx0 = Math.floor((x - queryPad) / cs);
  const cx1 = Math.floor((x + queryPad) / cs);
  const cz0 = Math.floor((z - queryPad) / cs);
  const cz1 = Math.floor((z + queryPad) / cs);
  for (let cz = cz0; cz <= cz1; cz++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const cand = colliders.grid[`${cx},${cz}`];
      if (!cand) continue;
      for (let k = 0; k < cand.length; k++) {
        const b = colliders.buildings[cand[k]];
        if (!b) continue;
        let topY = Number.isFinite(b.visualTopY) ? b.visualTopY : Math.max(b.roofY, Number.isFinite(b.deckY) ? b.deckY : b.roofY);
        const eaveOut = Number(b.eaveOutsetM) || 0;
        if (boundsOnly) {
          const p = padM + Math.max(0, eaveOut);
          if (x < b.minX - p || x > b.maxX + p || z < b.minZ - p || z > b.maxZ + p) continue;
          if (b.gable) topY = Math.max(topY, b.gable.ridgeY, b.gable.eaveY);
          if (y > topY + padM || y < b.skirtY - padM) continue;
          return b;
        }
        if (b.gable && Number.isFinite(b.gable.eaveY) && Number.isFinite(b.gable.ridgeY)) {
          const g = b.gable;
          const dRidge = Math.abs((x - g.cx) * g.vx + (z - g.cz) * g.vz);
          const tSlope = Math.min(1.0, dRidge / Math.max(Number(g.halfV) || 0.1, 0.1));
          topY = g.ridgeY - tSlope * (g.ridgeY - g.eaveY);
        }
        if (y > topY + padM || y < b.skirtY) continue;
        const inEaveBand = eaveOut > 0 && Number.isFinite(b.eaveMinY) && Number.isFinite(b.eaveMaxY) &&
          y >= b.eaveMinY - padM && y <= b.eaveMaxY + padM;
        const horizPad = inEaveBand ? (padM + eaveOut) : padM;
        if (x < b.minX - horizPad || x > b.maxX + horizPad || z < b.minZ - horizPad || z > b.maxZ + horizPad) continue;

        const insideOuter = pointInRing2dJs(x, z, b.outer);
        let inHoleDeep = false;
        if (insideOuter) {
          const inners = b.inners || [];
          for (let h = 0; h < inners.length; h++) {
            if (pointInRing2dJs(x, z, inners[h])) {
              if (!pointWithinRingEdge2dJs(x, z, inners[h], horizPad)) {
                inHoleDeep = true;
              }
              break;
            }
          }
          if (!inHoleDeep) return b;
        } else if (pointWithinRingEdge2dJs(x, z, b.outer, horizPad)) {
          return b;
        }
      }
    }
  }

  // Solid cylindrical obstacle colliders (mosque domes/minarets, gate canopies, main-campus trees)
  if (colliders.obstacleGrid && Array.isArray(colliders.obstacles)) {
    const ocx0 = Math.floor((x - padM) / cs);
    const ocx1 = Math.floor((x + padM) / cs);
    const ocz0 = Math.floor((z - padM) / cs);
    const ocz1 = Math.floor((z + padM) / cs);
    for (let cz = ocz0; cz <= ocz1; cz++) {
      for (let cx = ocx0; cx <= ocx1; cx++) {
        const ocand = colliders.obstacleGrid[`${cx},${cz}`];
        if (!ocand) continue;
        for (let k = 0; k < ocand.length; k++) {
          const obs = colliders.obstacles[ocand[k]];
          if (!obs) continue;
          if (y < obs.minY - padM || y > obs.maxY + padM) continue;
          const rr = (Number(obs.radiusM) || 0) + padM;
          if (Math.hypot(x - obs.x, z - obs.z) <= rr) return obs;
        }
      }
    }
  }
  return null;
}

// Coordinates are metres in north/east/down order for both drawing and contact.
function building(id, east, floors, glass) {
  const north = 40, height = floors * 4;
  const solids = [];
  function box(e, up, n, halfE, halfUp, halfN, color) {
    solids.push({ center: [n, e, -up], half: [halfN, halfE, halfUp], color });
  }
  const trim = [0.45, 0.48, 0.50];
  const halfWall = (height - 0.9) / 2, wallY = 0.5 + halfWall;
  box(east, wallY, north, 5, halfWall, 5.5, [0.74, 0.72, 0.66]);
  box(east, 0.25, north, 5.5, 0.25, 6, trim);
  for (let floor = 0; floor < floors; floor++) {
    box(east, floor * 4 + 2.4, north, 5.07, 1.08, 5.57, glass);
  }
  for (const side of [-1, 1]) {
    for (const offset of [-2.7, 0, 2.7]) {
      box(east + offset, wallY, north + side * 5.58, 0.09, halfWall, 0.06, trim);
      box(east + side * 5.08, wallY, north + offset, 0.06, halfWall, 0.09, trim);
    }
  }
  box(east, height - 0.2, north, 5.3, 0.2, 5.8, trim);
  return { id, north, east, height, halfNorth: 6, halfEast: 5.5, solids };
}

export const AIRFIELD_BUILDINGS = [
  building(1, 75, 8, [0.22, 0.42, 0.53]),
  building(2, 100, 10, [0.18, 0.35, 0.40]),
];

export const RUNWAY_SPEC = Object.freeze({
  northMin: -120, northMax: 120, lengthM: 240, widthM: 18,
  thresholdNorth: -120, departureNorth: 120,
});

// Smooth, bounded training model. Each wake starts at the lee face, widens
// downstream, and fades with distance, crosswind offset and height.
export function addBuildingWake(windNed, north, east, up, timeS) {
  const speed = Math.hypot(windNed[0], windNed[1]);
  if (!(speed >= 0.1)) return;
  const n = windNed[0] / speed, e = windNed[1] / speed;
  for (const b of AIRFIELD_BUILDINGS) {
    const dn = north - b.north, de = east - b.east;
    const fetch = dn * n + de * e - Math.abs(n) * b.halfNorth - Math.abs(e) * b.halfEast;
    if (fetch <= 0 || fetch >= 5 * b.height) continue;
    const halfWidth = Math.abs(e) * b.halfNorth + Math.abs(n) * b.halfEast + 0.20 * fetch;
    const cross = (de * n - dn * e) / halfWidth;
    const vertical = (up - 0.55 * b.height) / (0.65 * b.height + 0.12 * fetch);
    const edge = 1 - cross * cross - vertical * vertical;
    if (edge <= 0) continue;
    const strength = speed * 0.20 * edge * edge * Math.min(1, fetch / 4) * (1 - fetch / (5 * b.height));
    const phase = (timeS * speed - fetch) / (0.25 * b.height) + b.id;
    const lateral = strength * Math.sin(phase);
    windNed[0] -= e * lateral;
    windNed[1] += n * lateral;
    windNed[2] += strength * (0.7 * Math.cos(phase) + 0.3 * Math.sin(1.7 * phase));
  }
}

const worldAxes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];

// Swept separating-axis test. Bound each part by both endpoint orientations
// over the short physics substep. All time intervals must overlap.
function sweptBox(start, delta, planes, solid) {
  const offset = start.map((v, i) => v - solid.center[i]);
  let enter = 0, leave = 1;
  for (const { axis, radius } of planes) {
    const limit = radius + solid.half.reduce((r, h, i) => r + h * Math.abs(axis[i]), 0);
    const p = dot(offset, axis), speed = dot(delta, axis);
    if (Math.abs(speed) < 1e-11) {
      if (Math.abs(p) > limit) return Infinity;
    } else {
      const a = (-limit - p) / speed, b = (limit - p) / speed;
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
      if (enter > leave) return Infinity;
    }
  }
  return enter;
}

export function buildingContact(start, end, startAxes, endAxes, params) {
  const span = params.wingspanM / 2, chord = params.meanChordM / 0.25;
  const radius = Math.max(1, span + 0.14 * chord, params.gearHeightM + 0.2);
  let first = null;
  for (const b of AIRFIELD_BUILDINGS) {
    if (Math.min(start[0], end[0]) > b.north + b.halfNorth + radius ||
        Math.max(start[0], end[0]) < b.north - b.halfNorth - radius ||
        Math.min(start[1], end[1]) > b.east + b.halfEast + radius ||
        Math.max(start[1], end[1]) < b.east - b.halfEast - radius ||
        Math.max(start[2], end[2]) < -b.height - radius) continue;

    const axes = [startAxes.forward, startAxes.right, startAxes.down];
    const next = [endAxes.forward, endAxes.right, endAxes.down];
    const directions = [...worldAxes, ...axes, ...axes.flatMap(v => worldAxes.map(w => cross(v, w)))];
    const gear = params.gearHeightM;
    const parts = [
      { offset: [-0.03, 0, 0], half: [0.55, 0.065, 0.065] },
      { offset: [0.21, 0, -0.058], half: [0.125, 0.044, 0.028] },
    ];
    const add = (offset, half, tangent) => parts.push({offset, half, tangent});
    if (params.gearType !== 'belly_handlaunch') {
      add([params.gearType === 'taildragger' ? -0.50 : 0.14, 0, gear / 2], [0.032, 0.018, gear / 2]);
    }
    const layout = params.motorLayout ?? 'twin_wing', tailType = params.tailType ?? 'v_tail';
    const tailShift = ((params.tailArmRatio ?? 1) - 1) * 0.24;
    const tailX = -0.50 - tailShift;
    const motor = (x, y, down, propDx) => {
      add([x, y, down], [0.11, 0.041, 0.041]);
      add([x + propDx, y, down], [0.022, 0.122, 0.122]);
    };
    const dih = (params.wingDihedralDeg ?? 0) * Math.PI / 180;
    const c = Math.cos(dih), s = Math.sin(dih);
    if (!dih) add([-0.015 * chord, 0, -0.024], [0.125 * chord, span, 0.028]);
    if (layout === 'single_tractor') motor(0.45, 0, 0, 0.105);
    if (layout === 'single_pusher') motor(tailType === 'twin_boom' ? -0.20 : -0.53, 0, -0.025, -0.11);
    for (const side of [-1, 1]) {
      if (dih) add([-0.015 * chord, side * span * c / 2, -0.024 - span * s / 2],
        [0.125 * chord, span / 2, 0.028], [0, side * c, -s]);
      if (layout === 'twin_wing' || layout === 'twin_pusher') {
        const pusher = layout === 'twin_pusher';
        motor(pusher ? -0.14 - 0.08 * (chord - 1) : 0.10 + 0.11 * (chord - 1),
          side * span * 0.4 * c, -0.022 - span * 0.4 * s, pusher ? -0.11 : 0.115);
      }
      if (tailType === 'v_tail' || tailType === 'inverted_v_tail') {
        const inverted = tailType === 'inverted_v_tail';
        const angle = (params.vTailDihedralDeg ?? 45) * Math.PI / 180;
        const tip = [0, side * Math.cos(angle), (inverted ? 1 : -1) * Math.sin(angle)];
        add([tailX, side * 0.03 + 0.13 * tip[1], (inverted ? -0.065 : -0.02) + 0.13 * tip[2]],
          [0.065, 0.13, 0.009], tip);
      }
    }
    if (['conventional','t_tail','cruciform','twin_boom'].includes(tailType)) {
      const twin = tailType === 'twin_boom';
      const height = {t_tail: 0.265, cruciform: 0.145, conventional: 0.03, twin_boom: 0.22}[tailType];
      for (const y of twin ? [-0.24 * span / 0.7, 0.24 * span / 0.7] : [0]) {
        add([tailX, y, -0.13], [0.075, 0.012, 0.13]);
        if (twin) add([tailX / 2, y, -0.02], [Math.abs(tailX) / 2, 0.015, 0.015]);
      }
      add([tailX, 0, -height], [0.075, twin ? 0.24 * span / 0.7 : 0.245, 0.012]);
    }
    for (const { offset, half, tangent: panelAxis } of parts) {
      const center = (pos, frame) => pos.map((v, i) => v + offset.reduce((sum, o, j) => sum + o * frame[j][i], 0));
      const p = center(start, axes), q = center(end, next), delta = q.map((v, i) => v - p[i]);
      const frame = a => {
        if (!panelAxis) return a;
        const tangent = a[1].map((v, i) => panelAxis[1] * v + panelAxis[2] * a[2][i]);
        return [a[0], tangent, cross(a[0], tangent)];
      };
      const a = frame(axes), z = frame(next);
      const tests = panelAxis ? [...worldAxes, ...a, ...a.flatMap(v => worldAxes.map(w => cross(v, w)))] : directions;
      const planes = tests.filter(v => dot(v,v) > 1e-12).map(axis => ({
        axis, radius: half.reduce((r,h,j) => r + h * Math.max(Math.abs(dot(axis,a[j])), Math.abs(dot(axis,z[j]))), 0),
      }));
      for (const solid of b.solids) {
        const t = sweptBox(p, delta, planes, solid);
        if (!Number.isFinite(t) || (first && t >= first.fraction)) continue;
        const point = p.map((v,i) => Math.max(solid.center[i]-solid.half[i],
          Math.min(solid.center[i]+solid.half[i], v + t * delta[i])));
        first = { buildingId: b.id, fraction: t, north: point[0], east: point[1], up: -point[2] };
      }
    }
  }
  return first;
}
