import type { SculptLayer, SculptOperation, Vec3 } from '../../../../shared/types.js';

interface Options {
  name?: string;
  mirrorX?: boolean;
  rotation?: Vec3;
  op?: SculptOperation;
  k?: number;
  steps?: number;
  count?: number;
  spread?: Vec3;
}

/**
 * Self-contained so the child can instantiate it from source in the SAME
 * realm as the model. Never pass a host function or object into that realm.
 * Each curve is one brush, so more tessellation never increases its blend.
 */
function createToolkit() {
  const parts: object[] = [], layers: SculptLayer[] = [];
  let remaining = 1536;
  let seed = 0x1234abcd;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  Math.random = random;

  function spend(count = 1) {
    remaining -= count;
    if (remaining < 0) throw new Error('Sculpt operation budget exhausted');
  }
  function steps(n: number) {
    if (!Number.isFinite(n)) throw new Error('Invalid sweep');
    return Math.min(64, Math.max(1, Math.round(n)));
  }
  function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
  function spline(a: number, b: number, c: number, d: number, t: number) {
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  }

  function brushes(defaults: Options = {}) {
    function add(type: string, data: object, opts?: Options) {
      spend();
      parts.push({ ...defaults, ...opts, ...data, type });
    }
    function splineTube(p: Vec3[], radii: number | number[], opts: Options = {}) {
      const last = p.length - 1, n = steps(opts.steps ?? 5);
      if (last < 1 || last > 64) throw new Error('Invalid spline');
      spend(last * n - 1);
      const points = [p[0]];
      const r = typeof radii === 'number' ? p.map(() => radii) :
        radii.length === 2 ? p.map((_, i) => lerp(radii[0], radii[1], i / last)) : radii;
      const sizes = [r[0]];
      for (let i = 0; i < last; i++) {
        const a = p[Math.max(i - 1, 0)], b = p[i], c = p[i + 1], d = p[Math.min(i + 2, last)];
        for (let j = 1; j <= n; j++) {
          const t = j / n;
          points.push(b.map((v, axis) => spline(a[axis], v, c[axis], d[axis], t)) as Vec3);
          sizes.push(lerp(r[i], r[i + 1], t));
        }
      }
      add('sweep', { points, radii: sizes }, opts);
    }
    function bezierSweep(a: Vec3, b: Vec3, c: Vec3, d: Vec3, start: number, end: number, count = 12, opts?: Options) {
      const n = steps(count);
      spend(n - 1);
      const points = [], radii = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, u = 1 - t;
        points.push(a.map((v, j) => u * u * u * v + 3 * t * u * u * b[j] + 3 * u * t * t * c[j] + t * t * t * d[j]));
        radii.push(lerp(start, end, t));
      }
      add('sweep', { points, radii }, opts);
    }
    function strandFan(p: Vec3[], radii: number | number[], opts: Options = {}) {
      const n = Math.min(24, steps(opts.count ?? 5)), spread = opts.spread ?? [7, 0, 0];
      for (let i = 0; i < n; i++) {
        const offset = i / Math.max(1, n - 1) - 0.5;
        const phase = random() * Math.PI;
        const lock = p.map((point, j) => {
          const t = j / (p.length - 1);
          const wave = Math.sin(phase + 5 * t) * t;
          return point.map((v, axis) => v + spread[axis] * offset * (0.45 + 0.85 * t)
            + wave * [0.8, 1.6, 1.2][axis]) as Vec3;
        });
        splineTube(lock, radii, { k: 0.65, ...defaults, ...opts });
      }
    }
    return {
      sphere: (position: Vec3, radius: number, o?: Options) => add('sphere', { position, radius }, o),
      ellipsoid: (position: Vec3, radii: Vec3, o?: Options) => add('ellipsoid', { position, radii }, o),
      capsule: (a: Vec3, b: Vec3, radius: number, o?: Options) => add('capsule', { a, b, radius }, o),
      roundedCone: (a: Vec3, b: Vec3, r1: number, r2: number, o?: Options) => add('roundedCone', { a, b, r1, r2 }, o),
      torus: (position: Vec3, radius: number, tube: number, o?: Options) => add('torus', { position, radius, tube }, o),
      roundedBox: (position: Vec3, size: Vec3, radius: number, o?: Options) => add('roundedBox', { position, size, radius }, o),
      cylinder: (position: Vec3, radius: number, height: number, o?: Options) => add('cylinder', { position, radius, height }, o),
      cone: (position: Vec3, radiusBottom: number, radiusTop: number, height: number, o?: Options) =>
        add('cone', { position, radiusBottom, radiusTop, height }, o),
      prism: (position: Vec3, sides: number, radius: number, height: number, o?: Options) =>
        add('prism', { position, sides, radius, height }, o),
      splineTube, bezierSweep, strandFan, hairCluster: strandFan,
    };
  }
  function layer(type: SculptLayer['type']) {
    return (center: Vec3, radius: number, amplitude: number, direction: Vec3 = [1, 0, 0], period = 3) => {
      if (layers.length >= 12) throw new Error('Too many modifiers');
      layers.push({ type, center, radius, amplitude, direction, period });
    };
  }
  const scoped = (op: SculptOperation, k?: number) => Object.freeze(brushes({ op, k }));
  const s = Object.freeze(Object.assign(Object.create(null), brushes(), {
    random, lerp,
    union: () => scoped('union'), smoothUnion: (k: number) => scoped('smoothUnion', k),
    subtract: () => scoped('subtract'), smoothSubtract: (k: number) => scoped('smoothSubtract', k),
    intersect: () => scoped('intersect'), smoothIntersect: (k: number) => scoped('smoothIntersect', k),
    twist: layer('twist'), bend: layer('bend'), grooves: layer('grooves'), wave: layer('wave'), fbm: layer('fbm'),
  }));
  return (sculpt: (builder: typeof s) => void) => {
    sculpt(s);
    spend(0);
    return JSON.stringify({ parts, layers });
  };
}

// Export the program text only. Instantiating this factory also installs
// the seeded Math.random in its realm, which must never be the server.
export const toolkitSource = createToolkit.toString();
