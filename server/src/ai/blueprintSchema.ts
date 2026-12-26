import type { Blueprint3D, BlueprintPart, BlueprintPrimitive, DoodleModel, Vec2, Vec3, VoxelModel } from '../../../shared/types.js';

const ALLOWED_PRIMITIVES = new Set<BlueprintPrimitive>([
  'box', 'roundedBox', 'cylinder', 'cone', 'sphere', 'torus', 'prism',
  'heart', 'star', 'cloud', 'crownRing', 'twistedCup', 'extrudePolygon',
  'text3d', 'voxelGrid',
]);

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

function clampVec3(v: unknown, fallback: Vec3, lo: number, hi: number): Vec3 {
  if (!Array.isArray(v) || v.length < 3) return fallback;
  return [clamp(Number(v[0]), lo, hi), clamp(Number(v[1]), lo, hi), clamp(Number(v[2]), lo, hi)];
}

export function sanitizeBlueprint(raw: unknown, fallbackTitle = 'AI Creation'): Blueprint3D | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawParts = Array.isArray(obj.parts) ? obj.parts : [];
  const parts: BlueprintPart[] = [];

  for (const rp of rawParts.slice(0, 80)) {
    if (!rp || typeof rp !== 'object') continue;
    const p = rp as Record<string, unknown>;
    const type = String(p.type || '') as BlueprintPrimitive;
    if (!ALLOWED_PRIMITIVES.has(type)) continue;

    const clean: BlueprintPart = { type };
    if (typeof p.name === 'string') clean.name = p.name.slice(0, 40);
    if (p.position) clean.position = clampVec3(p.position, [0, 10, 0], -60, 120);
    if (p.rotation) clean.rotation = clampVec3(p.rotation, [0, 0, 0], -360, 360);
    if (p.scale) clean.scale = clampVec3(p.scale, [1, 1, 1], 0.1, 4);
    if (p.size) clean.size = clampVec3(p.size, [12, 12, 12], 0.8, 95);
    if (typeof p.radius === 'number') clean.radius = clamp(p.radius, 0.5, 48);
    if (typeof p.radiusTop === 'number') clean.radiusTop = clamp(p.radiusTop, 0.4, 48);
    if (typeof p.radiusBottom === 'number') clean.radiusBottom = clamp(p.radiusBottom, 0.4, 48);
    if (typeof p.height === 'number') clean.height = clamp(p.height, 0.8, 95);
    if (typeof p.radialSegments === 'number') clean.radialSegments = Math.round(clamp(p.radialSegments, 3, 40));
    if (typeof p.tube === 'number') clean.tube = clamp(p.tube, 0.6, 12);
    if (typeof p.points === 'number') clean.points = Math.round(clamp(p.points, 3, 16));
    if (typeof p.wallThickness === 'number') clean.wallThickness = clamp(p.wallThickness, 1.2, 12);
    if (typeof p.twistDegrees === 'number') clean.twistDegrees = clamp(p.twistDegrees, -180, 180);
    if (typeof p.bottomThickness === 'number') clean.bottomThickness = clamp(p.bottomThickness, 1.2, 12);
    if (typeof p.outerRadius === 'number') clean.outerRadius = clamp(p.outerRadius, 2, 48);
    if (typeof p.innerRadius === 'number') clean.innerRadius = clamp(p.innerRadius, 1, 42);
    if (typeof p.depth === 'number') clean.depth = clamp(p.depth, 1, 60);
    if (typeof p.bevel === 'boolean') clean.bevel = p.bevel;
    if (typeof p.text === 'string') clean.text = p.text.slice(0, 18);
    if (typeof p.fontSize === 'number') clean.fontSize = clamp(p.fontSize, 4, 24);
    if (p.fontName === 'helvetiker_bold' || p.fontName === 'gentilis_bold' || p.fontName === 'optimer_bold') {
      clean.fontName = p.fontName;
    }
    if (Array.isArray(p.polygon)) {
      const poly: Vec2[] = [];
      for (const pt of p.polygon.slice(0, 64)) {
        if (Array.isArray(pt) && pt.length >= 2) {
          poly.push([clamp(Number(pt[0]), -48, 48), clamp(Number(pt[1]), -48, 48)]);
        }
      }
      if (poly.length >= 3) clean.polygon = poly;
    }
    if (typeof p.voxelSize === 'number') clean.voxelSize = clamp(p.voxelSize, 2, 12);
    if (Array.isArray(p.voxels)) {
      const vox: Vec3[] = [];
      for (const v of p.voxels.slice(0, 600)) {
        if (Array.isArray(v) && v.length >= 3) {
          vox.push([Math.round(clamp(Number(v[0]), -10, 10)), Math.round(clamp(Number(v[1]), 0, 18)), Math.round(clamp(Number(v[2]), -10, 10))]);
        }
      }
      if (vox.length > 0) clean.voxels = vox;
    }
    parts.push(clean);
  }

  if (parts.length === 0) return null;

  const validCats = new Set(['figurine', 'toy', 'holder', 'keychain', 'castle', 'decor', 'voxel', 'doodle']);
  const cat = validCats.has(String(obj.category)) ? (String(obj.category) as Blueprint3D['category']) : 'figurine';
  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 48) : fallbackTitle,
    description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 160) : 'Custom printable 3D model',
    category: cat,
    autoBase: Boolean(obj.autoBase),
    suggestedColor: typeof obj.suggestedColor === 'string' && /^#[0-9a-f]{6}$/i.test(obj.suggestedColor) ? obj.suggestedColor : '#FF5A5F',
    parts,
  };
}

export function sanitizeVoxelModel(raw: unknown, fallbackTitle = 'Voxel Creation'): VoxelModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.voxels)) return null;
  const seen = new Set<string>();
  const voxels: Vec3[] = [];
  for (const v of obj.voxels.slice(0, 500)) {
    if (!Array.isArray(v) || v.length < 3) continue;
    const x = Math.round(clamp(Number(v[0]), -9, 9));
    const y = Math.round(clamp(Number(v[1]), 0, 16));
    const z = Math.round(clamp(Number(v[2]), -9, 9));
    const k = `${x},${y},${z}`;
    if (!seen.has(k)) {
      seen.add(k);
      voxels.push([x, y, z]);
    }
  }
  if (voxels.length === 0) return null;
  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 48) : fallbackTitle,
    description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 140) : 'Printable voxel sculpture',
    voxelSize: typeof obj.voxelSize === 'number' ? clamp(obj.voxelSize, 3, 7) : 5,
    voxels,
    suggestedColor: typeof obj.suggestedColor === 'string' && /^#[0-9a-f]{6}$/i.test(obj.suggestedColor) ? obj.suggestedColor : '#0EA5A4',
  };
}

export function sanitizeDoodleModel(raw: unknown, fallbackTitle = 'Doodle Art'): DoodleModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.strokes)) return null;
  const strokes: DoodleModel['strokes'] = [];
  for (const s of obj.strokes.slice(0, 24)) {
    if (!s || typeof s !== 'object') continue;
    const st = s as Record<string, unknown>;
    if (!Array.isArray(st.points)) continue;
    const pts: Vec2[] = [];
    for (const pt of st.points.slice(0, 80)) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      pts.push([clamp(Number(pt[0]), 6, 94), clamp(Number(pt[1]), 6, 94)]);
    }
    if (pts.length >= 2) {
      strokes.push({ points: pts, width: typeof st.width === 'number' ? clamp(st.width, 3, 14) : 6 });
    }
  }
  if (strokes.length === 0) return null;
  const mode = obj.mode === 'cutter' || obj.mode === 'charm' ? obj.mode : 'relief';
  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 48) : fallbackTitle,
    description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 140) : 'AI-drawn 3D doodle',
    strokes,
    mode,
    suggestedColor: typeof obj.suggestedColor === 'string' && /^#[0-9a-f]{6}$/i.test(obj.suggestedColor) ? obj.suggestedColor : '#EC4899',
  };
}
