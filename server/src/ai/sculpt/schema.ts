import type { SculptBlueprint, SculptLayer, SculptOperation, SculptPart, Vec3 } from '../../../../shared/types.js';

const operations = new Set<SculptOperation>(['smoothUnion', 'union', 'smoothSubtract', 'subtract', 'intersect', 'smoothIntersect']);

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function vector(value: unknown, lo = -120, hi = 120): Vec3 | undefined {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) return;
  return value.map(n => clamp(n, lo, hi)) as Vec3;
}

function radius(n: unknown): number | undefined {
  if (typeof n === 'number' && Number.isFinite(n)) return clamp(n, 0.7, 80);
}

function sanitizePart(p: Record<string, unknown>): SculptPart | undefined {
  const op = (p.op ?? p.operation) as SculptOperation;
  const options = {
    name: typeof p.name === 'string' ? p.name.slice(0, 48) : undefined,
    op: operations.has(op) ? op : 'smoothUnion' as const,
    k: Number.isFinite(p.k) ? clamp(Number(p.k), 0, 18) : 2.5,
    mirrorX: p.mirrorX === true,
  };
  const type = p.type;
  const r = radius(p.radius);
  if (type === 'capsule' || type === 'roundedCone') {
    const a = vector(p.a), b = vector(p.b);
    if (!a || !b) return;
    if (type === 'capsule') return r ? { ...options, type, a, b, radius: r } : undefined;
    const r1 = radius(p.r1), r2 = radius(p.r2);
    if (r1 && r2) return { ...options, type, a, b, r1, r2 };
    return;
  }

  if (type === 'sweep') {
    if (!Array.isArray(p.points) || !Array.isArray(p.radii) || p.points.length !== p.radii.length ||
        p.points.length < 2 || p.points.length > 1537) return;
    const points: Vec3[] = [], radii: number[] = [];
    for (let i = 0; i < p.points.length; i++) {
      const point = vector(p.points[i]), size = radius(p.radii[i]);
      if (!point || !size) return;
      points.push(point);
      radii.push(size);
    }
    return { ...options, type, points, radii };
  }

  const position = vector(p.position);
  if (!position) return;
  const pose = { ...options, position, rotation: vector(p.rotation, -360, 360) };
  switch (type) {
    case 'prism':
      if (r && Number.isFinite(p.sides) && Number.isFinite(p.height)) {
        return { ...pose, type, radius: Math.max(1.4, r), sides: clamp(Math.round(Number(p.sides)), 3, 24),
          height: clamp(Number(p.height), 1.4, 160) };
      }
      break;
    case 'ellipsoid': {
      const radii = vector(p.radii, 0.7, 80);
      if (radii) return { ...pose, type, radii };
      break;
    }
    case 'sphere':
      if (r) return { ...pose, type, radius: r };
      break;
    case 'torus': {
      // A printable wire and a through-hole, even if the model forgets to name the loop.
      const tube = clamp(radius(p.tube) ?? 2, 1.8, 16);
      if (r) return { ...pose, type, radius: Math.max(r, tube + 1.2), tube };
      break;
    }
    case 'roundedBox': {
      const size = vector(p.size, 1.4, 160);
      if (size) return { ...pose, type, size, radius: Math.min(r ?? 1.5, Math.min(...size) / 2) };
      break;
    }
    case 'cone':
    case 'cylinder': {
      const radiusBottom = radius(p.radiusBottom ?? p.r1) ?? r;
      const radiusTop = radius(p.radiusTop ?? p.r2) ?? (type === 'cone' ? 0.7 : radiusBottom);
      if (radiusBottom && radiusTop && Number.isFinite(p.height)) {
        return { ...pose, type, radiusBottom, radiusTop, height: clamp(Number(p.height), 1.4, 160) };
      }
    }
  }
}

export function sanitizeSculpt(raw: unknown): SculptBlueprint | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const input = obj.parts ?? obj.primitives;
  if (!Array.isArray(input)) return null;
  const parts: SculptPart[] = [];
  for (const entry of input.slice(0, 80)) {
    if (!entry || typeof entry !== 'object' || entry.type === 'sweep') continue;
    const part = sanitizePart(entry);
    if (!part || (!parts.length && part.op !== 'smoothUnion' && part.op !== 'union')) continue;
    parts.push(part);
  }
  if (!parts.length) return null;
  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 48) : 'Clay Friend',
    description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 160) : 'A sculpted clay figurine',
    suggestedColor: typeof obj.suggestedColor === 'string' && /^#[0-9a-f]{6}$/i.test(obj.suggestedColor) ? obj.suggestedColor : '#FF5A5F',
    flatBase: (obj.flatBase ?? obj.autoBase) !== false,
    parts,
  };
}

// Revalidate the entire untrusted child response, including expanded work.
// Never spread arbitrary objects from the child into worker data.
export function sanitizeProcedure(raw: unknown): SculptBlueprint {
  const invalid = new Error('Invalid procedural sculpt.');
  if (!raw || typeof raw !== 'object') throw invalid;
  const { parts, layers } = raw as Record<string, unknown>;
  if (!Array.isArray(parts) || !parts.length || parts.length > 1536 ||
      !Array.isArray(layers) || layers.length > 12) throw invalid;
  const scene: SculptBlueprint = {
    title: 'Clay Friend', description: 'A sculpted clay figurine', suggestedColor: '#DC8757',
    flatBase: true, parts: [], layers: [],
  };
  let cost = 0;
  for (const p of parts) {
    if (!p || typeof p !== 'object' || (p.op !== undefined && !operations.has(p.op))) throw invalid;
    const part = sanitizePart(p);
    if (!part || (!scene.parts.length && part.op !== 'smoothUnion' && part.op !== 'union')) throw invalid;
    cost += part.type === 'sweep' ? part.points.length - 1 : 1;
    if (cost > 1536) throw invalid;
    scene.parts.push(part);
  }
  for (const l of layers) {
    if (!l || !['twist', 'bend', 'wave', 'grooves', 'fbm'].includes(l.type)) throw invalid;
    const center = vector(l.center), direction = vector(l.direction);
    if (!center || !direction || !Number.isFinite(l.radius) || !Number.isFinite(l.amplitude) ||
        !Number.isFinite(l.period)) throw invalid;
    const length = Math.hypot(...direction);
    if (length < 1e-6) throw invalid;
    const cap = l.type === 'twist' || l.type === 'bend' ? 90 : 0.65;
    scene.layers!.push({
      type: l.type as SculptLayer['type'], center, radius: clamp(l.radius, 2, 100),
      amplitude: clamp(l.amplitude, -cap, cap), period: clamp(l.period, 2, 60),
      direction: direction.map(n => n / length) as Vec3,
    });
  }
  return scene;
}
