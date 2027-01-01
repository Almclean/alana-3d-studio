import type { standingBase } from '../../../sculpt-sandbox/stand.js';
import { Euler, Matrix4 } from 'three';
import type { SculptLayer, SculptPart, Vec3 } from '../../../../shared/types.js';

type Distance = (x: number, y: number, z: number) => number;
interface Shape {
  distance: Distance;
  min: Vec3;
  max: Vec3;
}

export function smin(a: number, b: number, k: number): number {
  const overlap = k - Math.abs(a - b);
  return overlap > 0 ? Math.min(a, b) - overlap * overlap / (4 * k) : Math.min(a, b);
}

export function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

function boxDistance(x: number, y: number, z: number): number {
  const inside = Math.min(0, Math.max(x, y, z));
  x = Math.max(0, x);
  y = Math.max(0, y);
  z = Math.max(0, z);
  return inside + Math.sqrt(x * x + y * y + z * z);
}

// The convex hull of two balls. Project onto the axis and the tangent of
// the two end caps. Equal radii give a capsule, nested balls give a sphere.
function roundedCone(a: Vec3, b: Vec3, ra: number, rb: number): Shape {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const length = Math.hypot(dx, dy, dz);
  if (length <= Math.abs(ra - rb)) {
    return primitive({ type: 'sphere', position: ra >= rb ? a : b, radius: Math.max(ra, rb) });
  }
  const slope = (ra - rb) / length;
  const cos = Math.sqrt(1 - slope * slope);
  return {
    min: a.map((v, i) => Math.min(v - ra, b[i] - rb)) as Vec3,
    max: a.map((v, i) => Math.max(v + ra, b[i] + rb)) as Vec3,
    distance(x, y, z) {
      x -= a[0]; y -= a[1]; z -= a[2];
      const axial = (x * dx + y * dy + z * dz) / length;
      const len2 = x * x + y * y + z * z;
      const radial = Math.sqrt(Math.max(0, len2 - axial * axial));
      const t = axial * cos - radial * slope;
      if (t < 0) return Math.sqrt(len2) - ra;
      if (t > length * cos) {
        x -= dx; y -= dy; z -= dz;
        return Math.sqrt(x * x + y * y + z * z) - rb;
      }
      return radial * cos + axial * slope - ra;
    },
  };
}

// Distance to a capped frustum in the radial/height plane, with filleted rims.
function frustum(bottom: number, top: number, height: number): Distance {
  const rim = Math.min(0.7, bottom / 2, top / 2, height / 4);
  const h = height / 2 - rim;
  const r = bottom - rim, dr = top - bottom;
  const denom = dr * dr + 4 * h * h;
  return (x, y, z) => {
    const radial = Math.sqrt(x * x + z * z);
    const u = radial - r, v = y + h;
    const t = Math.min(1, Math.max(0, (u * dr + v * 2 * h) / denom));
    const sx = u - t * dr, sy = v - t * 2 * h;
    const capX = Math.max(0, u - (y > 0 ? dr : 0)), capY = Math.abs(y) - h;
    const sign = capY < 0 && u * 2 * h < v * dr ? -1 : 1;
    return sign * Math.sqrt(Math.min(capX * capX + capY * capY, sx * sx + sy * sy)) - rim;
  };
}

function primitive(p: SculptPart): Shape {
  if (p.type === 'sweep') {
    const segments: Shape[] = [];
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 1; i < p.points.length; i++) {
      const seg = roundedCone(p.points[i - 1], p.points[i], p.radii[i - 1], p.radii[i]);
      segments.push(seg);
      for (let j = 0; j < 3; j++) {
        min[j] = Math.min(min[j], seg.min[j]);
        max[j] = Math.max(max[j], seg.max[j]);
      }
    }
    return {
      min, max,
      distance(x, y, z) {
        let d = Infinity;
        for (let i = 0; i < segments.length; i++) {
          const { min, max, distance } = segments[i];
          // Signed distance to each enclosing box is a lower bound.
          if (x <= min[0] - d || x >= max[0] + d || y <= min[1] - d || y >= max[1] + d ||
            z <= min[2] - d || z >= max[2] + d) continue;
          d = Math.min(d, distance(x, y, z));
        }
        return d;
      },
    };
  }
  if (p.type === 'roundedCone') return roundedCone(p.a, p.b, p.r1, p.r2);
  if (p.type === 'capsule') return roundedCone(p.a, p.b, p.radius, p.radius);

  let local: Distance;
  let half: Vec3;
  switch (p.type) {
    case 'sphere': {
      const r = p.radius;
      half = [r, r, r];
      local = (x, y, z) => Math.sqrt(x * x + y * y + z * z) - r;
      break;
    }
    case 'ellipsoid': {
      const [a, b, c] = half = p.radii;
      const small = Math.min(a, b, c);
      // Conservative 1-Lipschitz field with the exact elliptical zero set.
      // The enclosing box tightens the distance bound beyond the long axes.
      local = (x, y, z) => {
        const u = x / a, v = y / b, w = z / c;
        const d = (Math.sqrt(u * u + v * v + w * w) - 1) * small;
        return d <= 0 ? d : Math.max(d, boxDistance(Math.abs(x) - a, Math.abs(y) - b, Math.abs(z) - c));
      };
      break;
    }
    case 'torus': {
      const { radius, tube } = p;
      half = [radius + tube, radius + tube, tube];
      local = (x, y, z) => {
        const d = Math.sqrt(x * x + y * y) - radius;
        return Math.sqrt(d * d + z * z) - tube;
      };
      break;
    }
    case 'roundedBox': {
      half = p.size.map(n => n / 2) as Vec3;
      const r = p.radius;
      local = (x, y, z) => boxDistance(Math.abs(x) - half[0] + r, Math.abs(y) - half[1] + r, Math.abs(z) - half[2] + r) - r;
      break;
    }
    case 'prism': {
      const { radius: r, sides, height } = p;
      const angle = Math.PI / sides, span = r * Math.sin(angle), apothem = r * Math.cos(angle);
      half = [r, height / 2, r];
      local = (x, y, z) => {
        // Fold the polygon onto one edge normal, then extrude along Y.
        const theta = Math.atan2(z, x);
        const a = theta - Math.round(theta / (2 * angle)) * 2 * angle;
        const len = Math.sqrt(x * x + z * z);
        const u = len * Math.cos(a) - apothem, v = Math.max(0, len * Math.abs(Math.sin(a)) - span);
        const radial = v > 0 ? Math.sqrt(u * u + v * v) : u;
        return boxDistance(radial, Math.abs(y) - height / 2, -Infinity);
      };
      break;
    }
    case 'cone':
    case 'cylinder': {
      const r = Math.max(p.radiusBottom, p.radiusTop);
      half = [r, p.height / 2, r];
      local = frustum(p.radiusBottom, p.radiusTop, p.height);
      break;
    }
  }
  const [cx, cy, cz] = p.position;
  const [rx, ry, rz] = p.rotation ?? [0, 0, 0];
  const rad = Math.PI / 180;
  const m = new Matrix4().makeRotationFromEuler(new Euler(rx * rad, ry * rad, rz * rad)).elements;
  const extent = half.map((_, i) => Math.abs(m[i]) * half[0] + Math.abs(m[i + 4]) * half[1] + Math.abs(m[i + 8]) * half[2]);
  return {
    min: p.position.map((v, i) => v - extent[i]) as Vec3,
    max: p.position.map((v, i) => v + extent[i]) as Vec3,
    // Inverse of the rotation matrix is its transpose.
    distance: rx || ry || rz ? (x, y, z) => {
      x -= cx; y -= cy; z -= cz;
      return local(m[0] * x + m[1] * y + m[2] * z, m[4] * x + m[5] * y + m[6] * z, m[8] * x + m[9] * y + m[10] * z);
    } : (x, y, z) => local(x - cx, y - cy, z - cz),
  };
}

interface Brush {
  distance: Distance;
  subtract: boolean;
  union: boolean;
  k: number;
}

function evaluate(brushes: Brush[], x: number, y: number, z: number, radius = 0, active?: Brush[]): number {
  let d = Infinity;
  for (const brush of brushes) {
    const { distance, union, subtract, k } = brush;
    const b = subtract ? -distance(x, y, z) : distance(x, y, z);
    // All fields, including the polynomial blend, change at most 1 mm per
    // mm. A lead of 2 * radius + k at a block centre holds over the block.
    if (active) {
      const reach = 2 * radius + k;
      if (union ? b >= d + reach : b <= d - reach) continue;
      if (union && b <= d - reach) active.length = 0;
      active.push(brush);
    }
    d = union ? smin(d, b, k) : smax(d, b, k);
  }
  return d;
}

interface Modifier extends SculptLayer {
  bound: number;
  warp: boolean;
}

function modifier(l: SculptLayer): Modifier {
  const warp = l.type === 'twist' || l.type === 'bend';
  // At relative radius t, the rotation moves a point by at most
  // radius * angle * t²(1-t²)². That polynomial peaks at 4/27.
  const angle = Math.min(24 / l.radius, Math.abs(l.amplitude) * Math.PI / 180);
  return {     ...l, warp, amplitude: warp ? Math.sign(l.amplitude) * angle : l.amplitude,
    bound: warp ? l.radius * angle * 4 / 27 : Math.abs(l.amplitude)   };
}

// Trilinear value noise on a fixed lattice. Both interpolation and the
// normalized octave weights keep the displacement within its culling bound.
function lattice(i: number): number {
  i = Math.imul(i ^ (i >>> 16), 0x7feb352d);
  i = Math.imul(i ^ (i >>> 15), 0x846ca68b);
  return (i ^ (i >>> 16)) / 2147483648;
}

function noise(x: number, y: number, z: number): number {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  x -= i; y -= j; z -= k;
  x *= x * (3 - 2 * x);
  y *= y * (3 - 2 * y);
  z *= z * (3 - 2 * z);
  const dy = 1031, dz = 1048583;
  const origin = i + j * dy + k * dz;
  function plane(a: number) {
    return (1 - y) * ((1 - x) * lattice(a) + x * lattice(a + 1))
      + y * ((1 - x) * lattice(a + dy) + x * lattice(a + dy + 1));
  }
  return (1 - z) * plane(origin) + z * plane(origin + dz);
}

function modified(brushes: Brush[], mods: Modifier[], x: number, y: number, z: number): number {
  for (const l of mods) {
    if (!l.warp) continue;
    const [cx, cy, cz] = l.center;
    const u = x - cx, v = y - cy, w = z - cz;
    const fade = 1 - (u * u + v * v + w * w) / (l.radius * l.radius);
    if (fade <= 0) continue;
    const angle = -l.amplitude * v / l.radius * fade * fade;
    const c = Math.cos(angle), s = Math.sin(angle);
    const b = l.type === 'twist' ? w : v;
    x = cx + u * c - b * s;
    if (l.type === 'twist') z = cz + u * s + b * c;
    else y = cy + u * s + b * c;
  }
  let d = evaluate(brushes, x, y, z);
  for (const l of mods) {
    if (l.warp || Math.abs(d) >= 3) continue;
    const u = x - l.center[0], v = y - l.center[1], w = z - l.center[2];
    const fade = 1 - (u * u + v * v + w * w) / (l.radius * l.radius);
    if (fade <= 0) continue;
    const k = 2 * Math.PI / l.period;
    const t = k * (u * l.direction[0] + v * l.direction[1] + w * l.direction[2]);
    let effect: number;
    if (l.type === 'grooves') effect = (0.5 + 0.5 * Math.cos(t + 0.7 * Math.sin(v * 0.3))) ** 3;
    else if (l.type === 'wave') effect = Math.sin(t);
    else {
      effect = 0;
      for (let i = 1; i <= 4; i *= 2) {
        const frequency = i / l.period;
        effect += noise(u * frequency, v * frequency, w * frequency) / (1.75 * i);
      }
    }
    d += l.amplitude * effect * fade * fade * Math.min(1, (3 - Math.abs(d)) / 2);
  }
  return d;
}

export function prepareField(parts: SculptPart[], layers: SculptLayer[] = [], stand?: ReturnType<typeof standingBase>) {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let padding = 0;
  const brushes = parts.map(p => {
    const shape = primitive(p);
    const op = p.op ?? 'smoothUnion';
    const union = op === 'union' || op === 'smoothUnion';
    const subtract = op === 'subtract' || op === 'smoothSubtract';
    const k = op === 'smoothUnion' || op === 'smoothSubtract' || op === 'smoothIntersect' ? p.k ?? 2.5 : 0;
    if (union) {
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], shape.min[i]);
        max[i] = Math.max(max[i], shape.max[i]);
      }
      if (p.mirrorX) {
        min[0] = Math.min(min[0], -shape.max[0]);
        max[0] = Math.max(max[0], -shape.min[0]);
      }
      // At distance >= max(k) from every additive shape, even repeated
      // smooth minima cannot cross zero.
      padding = Math.max(padding, k);
    }
    const sample = shape.distance;
    // Reflect the entire local frame (including rotated tools and cutters)
    // before applying CSG once, so blending order never favours one side.
    const distance = p.mirrorX ? (x: number, y: number, z: number) => Math.min(sample(x, y, z), sample(-x, y, z)) : sample;
    return { distance, union, subtract, k };
  });
  if (stand) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], stand.min[i]);
      max[i] = Math.max(max[i], stand.max[i]);
    }
    padding = Math.max(padding, 1);
  }
  const mods = layers.map(modifier);
  for (const mod of mods) padding += mod.bound;
  // Apply the stand last, outside any procedural cuts, grooves or warps.
  const distance = (x: number, y: number, z: number) => {
    const d = modified(brushes, mods, x, y, z);
    return stand ? smin(d, stand.distance(x, y, z), 1) : d;
  };
  return {
    min, max, padding, distance,
    block(x: number, y: number, z: number, radius: number, floor: number): Distance | null {
      const active: Brush[] = [];
      // Expand the query ball by maximum movement, not a guessed gradient.
      // Relief is evaluated after all warps, even if declared earlier.
      let reach = radius;
      const local: Modifier[] = [];
      for (const warp of [true, false]) for (const l of mods) {
        if (l.warp !== warp) continue;
        const u = x - l.center[0], v = y - l.center[1], w = z - l.center[2];
        if (u * u + v * v + w * w > (reach + l.radius) ** 2) continue;
        local.push(l);
        reach += l.bound;
      }
      const d = evaluate(brushes, x, y, z, reach, active);
      if (stand && stand.distance(x, y, z) <= radius + 1) {
        return (x, y, z) => Math.max(smin(modified(active, local, x, y, z), stand.distance(x, y, z), 1), floor - y);
      }
      if (Math.abs(Math.max(d, floor - y)) > reach) return null;
      return local.length
        ? (x, y, z) => Math.max(modified(active, local, x, y, z), floor - y)
        : (x, y, z) => Math.max(evaluate(active, x, y, z), floor - y);
    },
  };
}

export type SculptField = ReturnType<typeof prepareField>;
