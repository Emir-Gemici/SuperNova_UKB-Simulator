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
      { offset: [-0.015 * chord, 0, -0.024], half: [0.125 * chord, span, 0.028] },
      { offset: [0.14, 0, gear / 2], half: [0.032, 0.018, gear / 2] },
    ];
    const angle = params.vTailDihedralDeg * Math.PI / 180;
    for (const side of [-1, 1]) {
      const motorY = side * span * 0.4;
      const motorX = 0.10 + 0.11 * (chord - 1);
      parts.push({ offset: [motorX, motorY, -0.022], half: [0.11, 0.041, 0.041] });
      parts.push({ offset: [motorX + 0.115, motorY, -0.022], half: [0.022, 0.122, 0.122] });
      const tip = [0, side * Math.cos(angle), -Math.sin(angle)];
      parts.push({ offset: [-0.50, side * 0.03 + 0.13 * tip[1], -0.02 + 0.13 * tip[2]],
        half: [0.065, 0.13, 0.009], tail: tip });
    }
    for (const { offset, half, tail } of parts) {
      const center = (pos, frame) => pos.map((v, i) => v + offset.reduce((sum, o, j) => sum + o * frame[j][i], 0));
      const p = center(start, axes), q = center(end, next), delta = q.map((v, i) => v - p[i]);
      const frame = a => {
        if (!tail) return a;
        const tangent = a[1].map((v, i) => tail[1] * v + tail[2] * a[2][i]);
        return [a[0], tangent, cross(a[0], tangent)];
      };
      const a = frame(axes), z = frame(next);
      const tests = tail ? [...worldAxes, ...a, ...a.flatMap(v => worldAxes.map(w => cross(v, w)))] : directions;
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
