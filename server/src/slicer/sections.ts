import {
  Clipper,
  ClipperOffset,
  EndType,
  FillRule,
  JoinType,
  Point64,
  type Path64,
  type Paths64,
} from 'clipper2-js';
import { TINA2_PLUS_SPECS } from '../../../shared/types.js';
import { getMeshBounds, type ParsedMesh } from './stlParser.js';

export const SCALE = 1000; // mm -> microns (integer precision for Clipper2)
const MAX_CLIPPER_COORD = 1e11; // safe integer bound well below Number.MAX_SAFE_INTEGER
const MAX_LAYERS = 2000;

/**
 * Sanitize a closed integer polygon before or after Clipper2 operations.
 * Critically prevents the clipper2-js@1.2.4 infinite loop in
 * ClipperBase.getCurrYMaximaVertex when all vertices share the same Y coordinate
 * (minY === maxY) or contain consecutive duplicate / folded spike vertices.
 */
export function sanitizePath64(path: ReadonlyArray<{ x: number; y: number }>, minAbsArea = 1): Path64 | null {
  if (!Array.isArray(path) || path.length < 3) return null;

  let pts: Point64[] = [];
  for (let i = 0; i < path.length; i++) {
    const raw = path[i];
    if (!raw || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return null;
    const x = Math.round(raw.x);
    const y = Math.round(raw.y);
    if (Math.abs(x) > MAX_CLIPPER_COORD || Math.abs(y) > MAX_CLIPPER_COORD) return null;
    if (pts.length > 0 && pts[pts.length - 1].x === x && pts[pts.length - 1].y === y) {
      continue;
    }
    pts.push(new Point64(x, y));
  }

  // Strip consecutive duplicates, closing duplicates, and 180-degree folded spikes
  let changed = true;
  let passes = 0;
  while (changed && pts.length >= 3 && passes++ < 4) {
    changed = false;
    const next: Point64[] = [];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i];
      if (next.length > 0 && next[next.length - 1].x === cur.x && next[next.length - 1].y === cur.y) {
        changed = true;
        continue;
      }
      if (next.length >= 2 && next[next.length - 2].x === cur.x && next[next.length - 2].y === cur.y) {
        next.pop();
        changed = true;
        continue;
      }
      next.push(cur);
    }
    while (next.length >= 2 && next[0].x === next[next.length - 1].x && next[0].y === next[next.length - 1].y) {
      next.pop();
      changed = true;
    }
    if (next.length >= 3 && next[next.length - 1].x === next[1].x && next[next.length - 1].y === next[1].y) {
      next.shift();
      changed = true;
    }
    if (next.length >= 3 && next[next.length - 2].x === next[0].x && next[next.length - 2].y === next[0].y) {
      next.pop();
      changed = true;
    }
    pts = next;
  }

  if (pts.length < 3) return null;

  let minX = pts[0].x;
  let maxX = pts[0].x;
  let minY = pts[0].y;
  let maxY = pts[0].y;
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (a.x < minX) minX = a.x;
    if (a.x > maxX) maxX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.y > maxY) maxY = a.y;
    area2 += a.x * b.y - b.x * a.y;
  }

  // Reject purely horizontal (minY === maxY), purely vertical (minX === maxX), or zero-area paths
  if (minY === maxY || minX === maxX) return null;
  const absArea = Math.abs(area2) * 0.5;
  if (!Number.isFinite(absArea) || absArea < minAbsArea) return null;

  return pts;
}

export function sanitizePaths64(paths: Paths64 | null | undefined, minAbsArea = 1): Paths64 {
  if (!Array.isArray(paths) || paths.length === 0) return [];
  const out: Paths64 = [];
  for (const p of paths) {
    const clean = sanitizePath64(p, minAbsArea);
    if (clean) out.push(clean);
  }
  return out;
}

export function safeSimplifyPaths(paths: Paths64, epsilon: number, isClosed = true, minAbsArea = 1): Paths64 {
  const cleanIn = sanitizePaths64(paths, minAbsArea);
  if (cleanIn.length === 0) return [];
  return sanitizePaths64(Clipper.simplifyPaths(cleanIn, epsilon, isClosed), minAbsArea);
}

export function safeUnion(subjects: Paths64, clips: Paths64, fillRule: FillRule, minAbsArea = 1): Paths64 {
  const cleanSub = sanitizePaths64(subjects, minAbsArea);
  const cleanClip = sanitizePaths64(clips, minAbsArea);
  if (cleanSub.length === 0 && cleanClip.length === 0) return [];
  return sanitizePaths64(Clipper.Union(cleanSub, cleanClip, fillRule), minAbsArea);
}

export function safeIntersect(subjects: Paths64, clips: Paths64, fillRule: FillRule, minAbsArea = 1): Paths64 {
  const cleanSub = sanitizePaths64(subjects, minAbsArea);
  const cleanClip = sanitizePaths64(clips, minAbsArea);
  if (cleanSub.length === 0 || cleanClip.length === 0) return [];
  return sanitizePaths64(Clipper.Intersect(cleanSub, cleanClip, fillRule), minAbsArea);
}

export function safeDifference(subjects: Paths64, clips: Paths64, fillRule: FillRule, minAbsArea = 1): Paths64 {
  const cleanSub = sanitizePaths64(subjects, minAbsArea);
  if (cleanSub.length === 0) return [];
  const cleanClip = sanitizePaths64(clips, minAbsArea);
  if (cleanClip.length === 0) return cleanSub;
  return sanitizePaths64(Clipper.Difference(cleanSub, cleanClip, fillRule), minAbsArea);
}

export function safeInflatePaths(
  paths: Paths64,
  delta: number,
  joinType: JoinType,
  endType: EndType,
  miterLimit = 2.0,
  minAbsArea = 1,
): Paths64 {
  if (!Number.isFinite(delta)) return [];
  const cleanIn = sanitizePaths64(paths, minAbsArea);
  if (cleanIn.length === 0) return [];
  const offset = new ClipperOffset(miterLimit);
  // clipper2-js 1.2.4 passes the last edge as the previous edge at
  // *every* corner. The resulting spikes can run through supports and
  // all the way to the bed edge. Correct only this local polygon offset.
  if (endType === EndType.Polygon && typeof offset['offsetPoint'] === 'function') {
    const corner = offset['offsetPoint'].bind(offset);
    offset['offsetPoint'] = (group: unknown, path: Path64, i: number) =>
      corner(group, path, i, i === 0 ? path.length - 1 : i - 1);
  }
  offset.addPaths(cleanIn, joinType, endType);
  const solution: Paths64 = [];
  offset.execute(delta, solution);
  return sanitizePaths64(solution, minAbsArea);
}

export interface Pt2 {
  x: number;
  y: number;
}

interface Seg2 {
  a: Pt2;
  b: Pt2;
  used: boolean;
}

function quantizeKey(x: number, y: number): string {
  return `${Math.round(x * SCALE)},${Math.round(y * SCALE)}`;
}

export function sliceTrianglesAtZ(positions: Float32Array, triIndices: number[], zPlane: number): Paths64 {
  const segs: Seg2[] = [];
  const z = zPlane + 1.3e-5; // tiny jitter avoids exact vertex-on-plane degeneracy

  for (const ti of triIndices) {
    const i = ti * 9;
    const x0 = positions[i], y0 = positions[i + 1], z0 = positions[i + 2];
    const x1 = positions[i + 3], y1 = positions[i + 4], z1 = positions[i + 5];
    const x2 = positions[i + 6], y2 = positions[i + 7], z2 = positions[i + 8];
    if (
      !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0) ||
      !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1) ||
      !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2)
    ) {
      continue;
    }

    const a0 = z0 > z, a1 = z1 > z, a2 = z2 > z;
    const sum = (a0 ? 1 : 0) + (a1 ? 1 : 0) + (a2 ? 1 : 0);
    if (sum === 0 || sum === 3) continue;

    // Collect intersections in consistent CCW winding orientation using triangle normal
    const pts: Pt2[] = [];
    const edges: Array<[number, number, number, number, number, number, boolean, boolean]> = [
      [x0, y0, z0, x1, y1, z1, a0, a1],
      [x1, y1, z1, x2, y2, z2, a1, a2],
      [x2, y2, z2, x0, y0, z0, a2, a0],
    ];
    for (const [ex0, ey0, ez0, ex1, ey1, ez1, ea0, ea1] of edges) {
      if (ea0 === ea1) continue;
      const denom = ez1 - ez0;
      if (denom === 0) continue;
      const t = (z - ez0) / denom;
      if (!Number.isFinite(t)) continue;
      const px = ex0 + (ex1 - ex0) * t;
      const py = ey0 + (ey1 - ey0) * t;
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      pts.push({ x: px, y: py });
    }
    if (pts.length !== 2) continue;
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    if (quantizeKey(pts[0].x, pts[0].y) === quantizeKey(pts[1].x, pts[1].y)) continue;

    // Direct segment so solid interior lies on the LEFT of a->b
    const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
    const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    // Cross(up x n) = (0,0,1) x (nx,ny,0) = (-ny, nx)
    const dirDot = (-ny) * dx + nx * dy;
    if (dirDot >= 0) {
      segs.push({ a: pts[0], b: pts[1], used: false });
    } else {
      segs.push({ a: pts[1], b: pts[0], used: false });
    }
  }

  if (segs.length === 0) return [];

  // Hash-stitch directed segments into closed loops
  const startMap = new Map<string, number[]>();
  const addToMap = (key: string, idx: number) => {
    const arr = startMap.get(key);
    if (arr) arr.push(idx);
    else startMap.set(key, [idx]);
  };
  for (let i = 0; i < segs.length; i++) {
    addToMap(quantizeKey(segs[i].a.x, segs[i].a.y), i);
  }

  const rawPaths: Paths64 = [];
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].used) continue;
    const loop: Point64[] = [];
    let curIdx = i;
    const start = quantizeKey(segs[i].a.x, segs[i].a.y);
    let safety = 0;

    while (curIdx !== -1 && !segs[curIdx].used && safety++ < segs.length + 4) {
      const s = segs[curIdx];
      s.used = true;
      loop.push(new Point64(Math.round(s.a.x * SCALE), Math.round(s.a.y * SCALE)));

      const end = quantizeKey(s.b.x, s.b.y);
      if (end === start) break;

      const candidates = startMap.get(end);
      let nextIdx = -1;
      if (candidates) {
        for (const c of candidates) {
          if (!segs[c].used) {
            nextIdx = c;
            break;
          }
        }
      }
      curIdx = nextIdx;
    }

    if (loop.length >= 3) {
      rawPaths.push(loop);
    }
  }

  const sanitizedRaw = sanitizePaths64(rawPaths, 1);
  if (sanitizedRaw.length === 0) return [];

  // Union with NonZero cleanly fuses overlapping sub-meshes (crucial for Blueprint3D!)
  const minSliceArea = SCALE * SCALE * 0.08;
  try {
    const simplified = safeSimplifyPaths(sanitizedRaw, 25, true, 1);
    const unioned = safeUnion(simplified, [], FillRule.NonZero, 1);
    return safeSimplifyPaths(unioned, 25, true, minSliceArea);
  } catch {
    return safeUnion(sanitizedRaw, [], FillRule.EvenOdd, minSliceArea);
  }
}

// Clipper unions return positive outer loops and negative hole loops. Group
// each hole with the smallest enclosing island before measuring or comparing
// adjacent layers. Use half-open ray crossings, including the closing edge.
function contains(path: Path64, { x, y }: Pt2) {
  let inside = false;
  let a = path[path.length - 1];
  for (const b of path) {
    if ((a.y > y) !== (b.y > y) && x < a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)) inside = !inside;
    a = b;
  }
  return inside;
}

export function islands(paths: Paths64) {
  const outlines = paths.map(path => ({ path, area: Clipper.area(path) / SCALE ** 2, holes: [] as Paths64 }));
  const solids = outlines.filter(o => o.area > 0).sort((a, b) => a.area - b.area);
  for (const hole of outlines) {
    if (hole.area >= 0) continue;
    const parent = solids.find(p => contains(p.path, hole.path[0]));
    if (parent) {
      parent.area += hole.area;
      parent.holes.push(hole.path);
    }
  }
  return solids;
}

export function layerSections(mesh: ParsedMesh, layerHeight: number) {
  const bounds = getMeshBounds(mesh);
  const layerH = Math.max(0.08, Math.min(0.32, layerHeight));
  const firstLayerH = Math.min(0.28, Math.max(0.2, layerH * 1.2));
  const maxZ = Math.min(bounds.maxZ, TINA2_PLUS_SPECS.bedZ - 0.2);

  // Build Z slice heights (bounded against pathological inputs)
  const zLevels: number[] = [];
  if (Number.isFinite(maxZ) && maxZ >= 0.1) {
    zLevels.push(firstLayerH);
    let z = firstLayerH + layerH;
    while (z <= maxZ + 0.01 && zLevels.length < MAX_LAYERS) {
      zLevels.push(Number(z.toFixed(3)));
      z += layerH;
    }
  }
  if (zLevels.length === 0) {
    zLevels.push(firstLayerH);
  }

  // Pre-bin triangles by layer index for super fast slicing
  const layerBins: number[][] = zLevels.map(() => []);
  const pos = mesh.positions;
  for (let t = 0; t < mesh.triangleCount; t++) {
    const i = t * 9;
    const zMin = Math.min(pos[i + 2], pos[i + 5], pos[i + 8]);
    const zMax = Math.max(pos[i + 2], pos[i + 5], pos[i + 8]);
    const kStart = Math.max(0, Math.floor((zMin - firstLayerH) / layerH));
    const kEnd = Math.min(zLevels.length - 1, Math.ceil((zMax - firstLayerH) / layerH) + 1);
    for (let k = kStart; k <= kEnd; k++) {
      if (zLevels[k] >= zMin - 0.01 && zLevels[k] <= zMax + 0.01) {
        layerBins[k].push(t);
      }
    }
  }

  // Phase 1: Extract fused slice polygons per layer
  const slicePolys: Paths64[] = zLevels.map((z, k) => sliceTrianglesAtZ(pos, layerBins[k], z));

  return { bounds, layerH, firstLayerH, zLevels, slicePolys };
}
