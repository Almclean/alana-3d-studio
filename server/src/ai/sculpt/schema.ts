import type { SculptBlueprint, SculptOperation, SculptPart, Vec3 } from '../../../../shared/types.js';

const operations = new Set<SculptOperation>(['smoothUnion', 'union', 'smoothSubtract', 'subtract', 'intersect']);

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

  const position = vector(p.position);
  if (!position) return;
  const pose = { ...options, position, rotation: vector(p.rotation, -360, 360) };
  switch (type) {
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
    if (!entry || typeof entry !== 'object') continue;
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
