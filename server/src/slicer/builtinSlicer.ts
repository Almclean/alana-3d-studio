import {
  Clipper,
  EndType,
  FillRule,
  JoinType,
  Point64,
  type Path64,
  type Paths64,
} from 'clipper2-js';
import {
  TINA2_PLUS_SPECS,
  type LayerPreviewData,
  type LayerPreviewLayer,
  type SliceSettings,
} from '../../../shared/types.js';
import { MATERIALS } from '../../../shared/presets.js';
import { buildEndGcode, buildGcodeHeader, buildStartGcode } from '../config/tina2PlusProfile.js';
import { validateSliceSettings } from './slicerErrors.js';
import { computeMeshStats, getMeshBounds, validateMesh, type ParsedMesh } from './stlParser.js';

const SCALE = 1000; // mm -> microns (integer precision for Clipper2)
const MAX_CLIPPER_COORD = 1e11; // safe integer bound well below Number.MAX_SAFE_INTEGER
const MAX_LAYERS = 2000;
const MAX_HATCH_LINES = 4000;
const FILAMENT_AREA_MM2 = Math.PI * Math.pow(TINA2_PLUS_SPECS.filamentDiameter / 2, 2);

const SUP_CELL_MM = 0.5;
const SUP_GW = Math.round(TINA2_PLUS_SPECS.bedX / SUP_CELL_MM); // 200
const SUP_GH = Math.round(TINA2_PLUS_SPECS.bedY / SUP_CELL_MM); // 220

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
  return sanitizePaths64(Clipper.InflatePaths(cleanIn, delta, joinType, endType, miterLimit), minAbsArea);
}

interface Pt2 {
  x: number;
  y: number;
}

interface Seg2 {
  a: Pt2;
  b: Pt2;
  used: boolean;
}

interface GridBounds {
  minR: number;
  maxR: number;
  minC: number;
  maxC: number;
}

function quantizeKey(x: number, y: number): string {
  return `${Math.round(x * 200)},${Math.round(y * 200)}`;
}

function sliceTrianglesAtZ(positions: Float32Array, triIndices: number[], zPlane: number): Paths64 {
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
    if (dx * dx + dy * dy < 1e-8) continue;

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
    const startX = segs[i].a.x;
    const startY = segs[i].a.y;
    let safety = 0;

    while (curIdx !== -1 && !segs[curIdx].used && safety++ < segs.length + 4) {
      const s = segs[curIdx];
      s.used = true;
      loop.push(new Point64(Math.round(s.a.x * SCALE), Math.round(s.a.y * SCALE)));

      const endDx = s.b.x - startX;
      const endDy = s.b.y - startY;
      if (loop.length >= 3 && endDx * endDx + endDy * endDy < 0.002) {
        break;
      }

      const candidates = startMap.get(quantizeKey(s.b.x, s.b.y));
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

// Fast analytical rotated scanline hatcher returning mm segments directly
function generateHatchLines(region: Paths64, spacingMm: number, angleDeg: number): Array<[Pt2, Pt2]> {
  if (region.length === 0 || !Number.isFinite(spacingMm) || spacingMm <= 0) return [];
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const spacing = Math.max(spacingMm * SCALE, 380);
  const jitter = 0.371;

  let uMin = Infinity;
  let uMax = -Infinity;
  const edges: number[] = [];

  for (const path of region) {
    const n = path.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = path[i];
      const b = path[(i + 1) % n];
      // Rotate into (u, v): u perpendicular to hatch lines, v along hatch lines
      const ua = -a.x * sin + a.y * cos;
      const va = a.x * cos + a.y * sin;
      const ub = -b.x * sin + b.y * cos;
      const vb = b.x * cos + b.y * sin;
      if (!Number.isFinite(ua) || !Number.isFinite(va) || !Number.isFinite(ub) || !Number.isFinite(vb)) continue;
      if (ua < uMin) uMin = ua;
      if (ua > uMax) uMax = ua;
      if (ua !== ub) {
        if (ua < ub) edges.push(ua, va, ub, vb);
        else edges.push(ub, vb, ua, va);
      }
    }
  }

  if (edges.length === 0 || !Number.isFinite(uMin) || !Number.isFinite(uMax)) return [];
  const firstIdx = Math.ceil(uMin / spacing - jitter);
  let lastIdx = Math.floor(uMax / spacing - jitter);
  if (lastIdx < firstIdx) return [];
  if (lastIdx - firstIdx + 1 > MAX_HATCH_LINES) {
    lastIdx = firstIdx + MAX_HATCH_LINES - 1;
  }

  const count = lastIdx - firstIdx + 1;
  const buckets: number[][] = Array.from({ length: count }, () => []);

  for (let e = 0; e < edges.length; e += 4) {
    const u0 = edges[e];
    const v0 = edges[e + 1];
    const u1 = edges[e + 2];
    const v1 = edges[e + 3];
    const i0 = Math.max(firstIdx, Math.ceil(u0 / spacing - jitter));
    const i1 = Math.min(lastIdx, Math.ceil(u1 / spacing - jitter) - 1);
    if (i1 < i0) continue;
    const slope = (v1 - v0) / (u1 - u0);
    for (let idx = i0; idx <= i1; idx++) {
      const u = (idx + jitter) * spacing;
      // Half-open [u0, u1) guarantees even crossing counts across shared vertices
      if (u >= u0 && u < u1) {
        buckets[idx - firstIdx].push(v0 + (u - u0) * slope);
      }
    }
  }

  const out: Array<[Pt2, Pt2]> = [];
  for (let b = 0; b < count; b++) {
    const vs = buckets[b];
    if (vs.length < 2) continue;
    vs.sort((x, y) => x - y);
    const u = (firstIdx + b + jitter) * spacing;
    const reverse = (b & 1) === 1;
    const pairs: Array<[number, number]> = [];
    for (let j = 0; j + 1 < vs.length; j += 2) {
      const v0 = vs[j];
      const v1 = vs[j + 1];
      if (v1 - v0 < 150) continue;
      pairs.push([v0, v1]);
    }
    if (reverse) pairs.reverse();
    for (const [v0, v1] of pairs) {
      const vStart = reverse ? v1 : v0;
      const vEnd = reverse ? v0 : v1;
      out.push([
        { x: (vStart * cos - u * sin) / SCALE, y: (vStart * sin + u * cos) / SCALE },
        { x: (vEnd * cos - u * sin) / SCALE, y: (vEnd * sin + u * cos) / SCALE },
      ]);
    }
  }
  return out;
}

function rasterizePolysToGrid(polys: Paths64, grid: Uint8Array): GridBounds | null {
  grid.fill(0);
  if (polys.length === 0) return null;

  let yMinMm = Infinity;
  let yMaxMm = -Infinity;
  const edges: number[] = [];

  for (const path of polys) {
    const n = path.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = path[i];
      const b = path[(i + 1) % n];
      const ax = a.x / SCALE;
      const ay = a.y / SCALE;
      const bx = b.x / SCALE;
      const by = b.y / SCALE;
      if (ay < yMinMm) yMinMm = ay;
      if (ay > yMaxMm) yMaxMm = ay;
      if (ay !== by) {
        if (ay < by) edges.push(ax, ay, bx, by);
        else edges.push(bx, by, ax, ay);
      }
    }
  }

  if (edges.length === 0 || !Number.isFinite(yMinMm)) return null;
  const rStart = Math.max(0, Math.ceil(yMinMm / SUP_CELL_MM - 0.5));
  const rEnd = Math.min(SUP_GH - 1, Math.floor(yMaxMm / SUP_CELL_MM - 0.5));
  if (rEnd < rStart) return null;

  const rowCrossings: number[][] = Array.from({ length: rEnd - rStart + 1 }, () => []);
  for (let e = 0; e < edges.length; e += 4) {
    const x0 = edges[e];
    const y0 = edges[e + 1];
    const x1 = edges[e + 2];
    const y1 = edges[e + 3];
    const i0 = Math.max(rStart, Math.ceil(y0 / SUP_CELL_MM - 0.5));
    const i1 = Math.min(rEnd, Math.ceil(y1 / SUP_CELL_MM - 0.5) - 1);
    if (i1 < i0) continue;
    const slope = (x1 - x0) / (y1 - y0);
    for (let r = i0; r <= i1; r++) {
      const y = (r + 0.5) * SUP_CELL_MM;
      if (y >= y0 && y < y1) {
        rowCrossings[r - rStart].push(x0 + (y - y0) * slope);
      }
    }
  }

  let minR = SUP_GH;
  let maxR = -1;
  let minC = SUP_GW;
  let maxC = -1;
  for (let r = rStart; r <= rEnd; r++) {
    const xs = rowCrossings[r - rStart];
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const rowOff = r * SUP_GW;
    for (let j = 0; j + 1 < xs.length; j += 2) {
      const c0 = Math.max(0, Math.ceil(xs[j] / SUP_CELL_MM - 0.5));
      const c1 = Math.min(SUP_GW - 1, Math.floor(xs[j + 1] / SUP_CELL_MM - 0.5));
      if (c1 < c0) continue;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (c0 < minC) minC = c0;
      if (c1 > maxC) maxC = c1;
      for (let c = c0; c <= c1; c++) grid[rowOff + c] = 1;
    }
  }
  return maxR >= minR ? { minR, maxR, minC, maxC } : null;
}

function hasNeighborOccupied(grid: Uint8Array, r: number, c: number, radius: number): boolean {
  const r0 = Math.max(0, r - radius);
  const r1 = Math.min(SUP_GH - 1, r + radius);
  const c0 = Math.max(0, c - radius);
  const c1 = Math.min(SUP_GW - 1, c + radius);
  for (let rr = r0; rr <= r1; rr++) {
    const off = rr * SUP_GW;
    for (let cc = c0; cc <= c1; cc++) {
      if (grid[off + cc]) return true;
    }
  }
  return false;
}

function buildSupportSegments(slicePolys: Paths64[]): Array<Array<[Pt2, Pt2]>> {
  const n = slicePolys.length;
  const out: Array<Array<[Pt2, Pt2]>> = Array.from({ length: n }, () => []);
  if (n <= 2) return out;

  const downMask = new Uint8Array(SUP_GW * SUP_GH);
  let maskBounds: GridBounds | null = null;
  let currGrid = new Uint8Array(SUP_GW * SUP_GH);
  let prevGrid = new Uint8Array(SUP_GW * SUP_GH);

  let currBounds = rasterizePolysToGrid(slicePolys[n - 1], currGrid);

  for (let k = n - 1; k >= 1; k--) {
    const prevBounds = rasterizePolysToGrid(slicePolys[k - 1], prevGrid);

    if (k >= 2 && currBounds) {
      for (let r = currBounds.minR; r <= currBounds.maxR; r++) {
        const off = r * SUP_GW;
        for (let c = currBounds.minC; c <= currBounds.maxC; c++) {
          if (!currGrid[off + c]) continue;
          if (!hasNeighborOccupied(prevGrid, r, c, 1)) {
            downMask[off + c] = 1;
            if (!maskBounds) {
              maskBounds = { minR: r, maxR: r, minC: c, maxC: c };
            } else {
              if (r < maskBounds.minR) maskBounds.minR = r;
              if (r > maskBounds.maxR) maskBounds.maxR = r;
              if (c < maskBounds.minC) maskBounds.minC = c;
              if (c > maskBounds.maxC) maskBounds.maxC = c;
            }
          }
        }
      }
    }

    if (maskBounds) {
      const layerIdx = k - 1;
      const segs: Array<[Pt2, Pt2]> = [];
      const horizontal = (layerIdx % 2) === 0;
      const hasPrev = Boolean(prevBounds);
      let lineNum = 0;

      if (horizontal) {
        const rStart = maskBounds.minR + ((4 - (maskBounds.minR % 4)) % 4);
        for (let r = rStart; r <= maskBounds.maxR; r += 4) {
          const off = r * SUP_GW;
          const yMm = (r + 0.5) * SUP_CELL_MM;
          const runs: Array<[number, number]> = [];
          let c = maskBounds.minC;
          while (c <= maskBounds.maxC) {
            while (c <= maskBounds.maxC && (!downMask[off + c] || (hasPrev && hasNeighborOccupied(prevGrid, r, c, 2)))) c++;
            const startC = c;
            while (c <= maskBounds.maxC && downMask[off + c] && !(hasPrev && hasNeighborOccupied(prevGrid, r, c, 2))) c++;
            if (c - startC >= 2) runs.push([startC, c - 1]);
          }
          const rev = (lineNum++ & 1) === 1;
          if (rev) runs.reverse();
          for (const [c0, c1] of runs) {
            const x0 = (c0 + 0.5) * SUP_CELL_MM;
            const x1 = (c1 + 0.5) * SUP_CELL_MM;
            segs.push(rev ? [{ x: x1, y: yMm }, { x: x0, y: yMm }] : [{ x: x0, y: yMm }, { x: x1, y: yMm }]);
          }
        }
      } else {
        const cStart = maskBounds.minC + ((4 - (maskBounds.minC % 4)) % 4);
        for (let c = cStart; c <= maskBounds.maxC; c += 4) {
          const xMm = (c + 0.5) * SUP_CELL_MM;
          const runs: Array<[number, number]> = [];
          let r = maskBounds.minR;
          while (r <= maskBounds.maxR) {
            while (r <= maskBounds.maxR && (!downMask[r * SUP_GW + c] || (hasPrev && hasNeighborOccupied(prevGrid, r, c, 2)))) r++;
            const startR = r;
            while (r <= maskBounds.maxR && downMask[r * SUP_GW + c] && !(hasPrev && hasNeighborOccupied(prevGrid, r, c, 2))) r++;
            if (r - startR >= 2) runs.push([startR, r - 1]);
          }
          const rev = (lineNum++ & 1) === 1;
          if (rev) runs.reverse();
          for (const [r0, r1] of runs) {
            const y0 = (r0 + 0.5) * SUP_CELL_MM;
            const y1 = (r1 + 0.5) * SUP_CELL_MM;
            segs.push(rev ? [{ x: xMm, y: y1 }, { x: xMm, y: y0 }] : [{ x: xMm, y: y0 }, { x: xMm, y: y1 }]);
          }
        }
      }
      out[layerIdx] = segs;
    }

    // Reuse previous layer's rasterized bitmap on the next iteration
    const tmp = currGrid;
    currGrid = prevGrid;
    prevGrid = tmp;
    currBounds = prevBounds;
  }

  return out;
}

function calcTrapezoidTimeSec(distMm: number, speedMmS: number, accelMmS2: number): number {
  if (distMm <= 1e-4) return 0;
  const v = Math.max(5, speedMmS);
  const dAccel = (v * v) / accelMmS2;
  if (distMm >= dAccel) {
    return (distMm - dAccel) / v + (2 * v) / accelMmS2;
  }
  return 2 * Math.sqrt(distMm / accelMmS2);
}

function clampBedX(x: number): number {
  return Math.max(0.5, Math.min(TINA2_PLUS_SPECS.bedX - 0.5, x));
}
function clampBedY(y: number): number {
  return Math.max(0.5, Math.min(TINA2_PLUS_SPECS.bedY - 0.5, y));
}

export interface BuiltinSliceOutput {
  gcode: string;
  estimatedSeconds: number;
  filamentMm: number;
  filamentGrams: number;
  filamentCostUsd: number;
  layerCount: number;
  dimensionsMm: { x: number; y: number; z: number };
  fitsBed: boolean;
  overhangPercent: number;
  warnings: string[];
  preview: LayerPreviewData;
}

export function sliceWithBuiltin(
  mesh: ParsedMesh,
  rawSettings: SliceSettings,
  options: { machineType: string; customStartGcode?: string; customEndGcode?: string; spoolCostPerKgUsd?: number },
): BuiltinSliceOutput {
  validateMesh(mesh);
  const settings = validateSliceSettings(rawSettings);
  const stats = computeMeshStats(mesh);
  const bounds = getMeshBounds(mesh);
  const warnings: string[] = [];

  if (!stats.fitsBed) {
    warnings.push('Model exceeds Tina 2 Plus v3 bed size (100 × 110 × 100 mm). Use Auto-Fit before printing.');
  }
  if (stats.overhangPercent > 12 && !settings.supports) {
    warnings.push(`Detected ${stats.overhangPercent}% steep overhangs — turn on Supports for cleaner undersides.`);
  }

  const lineWidth = TINA2_PLUS_SPECS.nozzleDiameter * 1.05; // 0.42 mm
  const layerH = Math.max(0.08, Math.min(0.32, settings.layerHeight));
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

  // Phase 2: Fast 0.5mm 2D bitmap support columns projected downward (1-layer Z gap)
  const supportSegs: Array<Array<[Pt2, Pt2]>> = settings.supports && zLevels.length > 2
    ? buildSupportSegments(slicePolys)
    : zLevels.map(() => []);

  // Phase 3: Emit Marlin G-code + Preview segments + Motion-profile time estimate
  const bodyLines: string[] = [`;LAYER_COUNT:${zLevels.length}`];
  const previewLayers: LayerPreviewLayer[] = [];

  let curX = 85;
  let curY = 4;
  let curZ = 0.27;
  let totalE = 0;
  let retracted = false;
  let totalTimeSec = 110; // Preheat + G29 9-point auto-leveling overhead
  const accelPrint = 1800;
  const accelTravel = 2800;
  const printSpeedBase = Math.max(20, Math.min(180, settings.printSpeed));
  const travelSpeed = Math.max(80, Math.min(250, settings.travelSpeed));
  const outerWallSpeed = Math.max(20, printSpeedBase * 0.68);
  const innerWallSpeed = Math.max(25, printSpeedBase * 0.9);
  const firstLayerSpeed = Math.max(18, Math.min(40, printSpeedBase * 0.4));
  const bottomSolidLayers = 3;
  const topSolidLayers = 4;
  const previewStride = Math.max(1, Math.ceil(zLevels.length / 200));

  const moveTravel = (tx: number, ty: number, tz?: number) => {
    const x = clampBedX(tx);
    const y = clampBedY(ty);
    const dist = Math.hypot(x - curX, y - curY);
    if (dist > 2.5 && !retracted) {
      totalE -= 3.0;
      bodyLines.push(`G1 E${totalE.toFixed(4)} F1800`);
      totalTimeSec += 0.22;
      retracted = true;
    }
    if (tz !== undefined && Math.abs(tz - curZ) > 0.001) {
      bodyLines.push(`G0 F${Math.round(travelSpeed * 60)} X${x.toFixed(2)} Y${y.toFixed(2)} Z${tz.toFixed(2)}`);
      totalTimeSec += Math.abs(tz - curZ) / 5;
      curZ = tz;
    } else if (dist > 0.02) {
      bodyLines.push(`G0 F${Math.round(travelSpeed * 60)} X${x.toFixed(2)} Y${y.toFixed(2)}`);
    }
    totalTimeSec += calcTrapezoidTimeSec(dist, travelSpeed, accelTravel) * 1.05;
    curX = x;
    curY = y;
  };

  const emitExtrude = (tx: number, ty: number, speedMmS: number, layerThick: number, previewBucket: number[] | null) => {
    const x = clampBedX(tx);
    const y = clampBedY(ty);
    const dist = Math.hypot(x - curX, y - curY);
    if (dist < 0.03) return;
    if (retracted) {
      totalE += 3.0;
      bodyLines.push(`G1 E${totalE.toFixed(4)} F1800`);
      totalTimeSec += 0.22;
      retracted = false;
    }
    const extrudeMm = (dist * layerThick * lineWidth) / FILAMENT_AREA_MM2;
    totalE += extrudeMm;
    bodyLines.push(`G1 F${Math.round(speedMmS * 60)} X${x.toFixed(2)} Y${y.toFixed(2)} E${totalE.toFixed(4)}`);
    totalTimeSec += calcTrapezoidTimeSec(dist, speedMmS, accelPrint) * 1.12;
    if (previewBucket) {
      previewBucket.push(Number(curX.toFixed(1)), Number(curY.toFixed(1)), Number(x.toFixed(1)), Number(y.toFixed(1)));
    }
    curX = x;
    curY = y;
  };

  for (let k = 0; k < zLevels.length; k++) {
    const z = zLevels[k];
    const h = k === 0 ? firstLayerH : layerH;
    const polys = slicePolys[k];
    const layerStartSec = totalTimeSec;
    const recordPreview = k % previewStride === 0 || k === zLevels.length - 1;
    const pLayer: LayerPreviewLayer | null = recordPreview
      ? { z: Number(z.toFixed(2)), walls: [], infill: [], support: [], brim: [] }
      : null;

    bodyLines.push(`;LAYER:${k}`);
    if (k === 1) {
      const fanPwm = Math.round((Math.max(0, Math.min(100, settings.fanPercent)) / 100) * 255);
      bodyLines.push(`M106 S${fanPwm}`);
    }

    // Layer 0 Brim or Skirt
    if (k === 0 && polys.length > 0) {
      bodyLines.push(';TYPE:SKIRT');
      const brimBucket = pLayer ? pLayer.brim : null;
      if (settings.brim) {
        for (let b = 6; b >= 1; b--) {
          const brimPolys = safeInflatePaths(polys, Math.round(b * lineWidth * SCALE), JoinType.Round, EndType.Polygon, 2.0);
          for (const path of brimPolys) {
            if (path.length < 3) continue;
            moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
            for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, firstLayerSpeed, h, brimBucket);
            emitExtrude(path[0].x / SCALE, path[0].y / SCALE, firstLayerSpeed, h, brimBucket);
          }
        }
      } else {
        for (let s = 1; s >= 0; s--) {
          const skirtPolys = safeInflatePaths(polys, Math.round((3.0 + s * lineWidth * 1.1) * SCALE), JoinType.Round, EndType.Polygon, 2.0);
          for (const path of skirtPolys) {
            if (path.length < 3) continue;
            moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
            for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, firstLayerSpeed, h, brimBucket);
            emitExtrude(path[0].x / SCALE, path[0].y / SCALE, firstLayerSpeed, h, brimBucket);
          }
        }
      }
    }

    // Optional supports (generated directly in mm from bitmap grid)
    if (supportSegs[k].length > 0) {
      bodyLines.push(';TYPE:SUPPORT');
      const supBucket = pLayer ? pLayer.support : null;
      const supSpeed = k === 0 ? firstLayerSpeed : innerWallSpeed;
      for (const seg of supportSegs[k]) {
        moveTravel(seg[0].x, seg[0].y, z);
        emitExtrude(seg[1].x, seg[1].y, supSpeed, h, supBucket);
      }
    }

    // Walls (inner first, outer last for clean glossy surface)
    const wallCount = Math.max(1, Math.min(6, settings.wallCount));
    const wallRings: Paths64[] = [];
    for (let w = 0; w < wallCount; w++) {
      const inset = -Math.round((lineWidth * (w + 0.5)) * SCALE);
      const ring = safeInflatePaths(polys, inset, JoinType.Miter, EndType.Polygon, 2.5);
      if (ring.length === 0) break;
      wallRings.push(ring);
    }

    const wallBucket = pLayer ? pLayer.walls : null;
    for (let w = wallRings.length - 1; w >= 0; w--) {
      bodyLines.push(w === 0 ? ';TYPE:WALL-OUTER' : ';TYPE:WALL-INNER');
      const speed = k === 0 ? firstLayerSpeed : w === 0 ? outerWallSpeed : innerWallSpeed;
      for (const path of wallRings[w]) {
        if (path.length < 3) continue;
        moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
        for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, speed, h, wallBucket);
        emitExtrude(path[0].x / SCALE, path[0].y / SCALE, speed, h, wallBucket);
      }
    }

    // Infill & Top/Bottom solid skins
    if (wallRings.length > 0) {
      const innerBoundary = safeInflatePaths(polys, -Math.round((lineWidth * (wallRings.length + 0.1)) * SCALE), JoinType.Miter, EndType.Polygon, 2.0);
      if (innerBoundary.length > 0) {
        const isBottom = k < bottomSolidLayers;
        const isTop = k >= zLevels.length - topSolidLayers;
        let solidRegion: Paths64 = [];
        let sparseRegion: Paths64 = innerBoundary;

        if (isBottom || isTop) {
          solidRegion = innerBoundary;
          sparseRegion = [];
        } else {
          // Exposed top/bottom skin = inner \ (above ∩ below) using fewer Clipper ops
          const above = slicePolys[Math.min(zLevels.length - 1, k + 2)] ?? [];
          const below = slicePolys[Math.max(0, k - 2)] ?? [];
          if (above.length === 0 || below.length === 0) {
            solidRegion = innerBoundary;
            sparseRegion = [];
          } else {
            const inAbove = safeIntersect(innerBoundary, above, FillRule.NonZero);
            const core = inAbove.length > 0 ? safeIntersect(inAbove, below, FillRule.NonZero) : [];
            if (core.length === 0) {
              solidRegion = innerBoundary;
              sparseRegion = [];
            } else {
              sparseRegion = core;
              solidRegion = safeDifference(innerBoundary, core, FillRule.NonZero);
            }
          }
        }

        const infillBucket = pLayer ? pLayer.infill : null;
        if (solidRegion.length > 0) {
          bodyLines.push(';TYPE:SKIN');
          const skinAngle = k % 2 === 0 ? 45 : -45;
          const skinSpeed = k === 0 ? firstLayerSpeed : Math.max(25, printSpeedBase * 0.85);
          const skinLines = generateHatchLines(solidRegion, lineWidth * 0.98, skinAngle);
          for (const seg of skinLines) {
            moveTravel(seg[0].x, seg[0].y, z);
            emitExtrude(seg[1].x, seg[1].y, skinSpeed, h, infillBucket);
          }
        }

        if (sparseRegion.length > 0 && settings.infillDensity > 0) {
          bodyLines.push(';TYPE:FILL');
          const spacing = settings.infillDensity >= 98 ? lineWidth : lineWidth / (settings.infillDensity / 100);
          const fillAngle = k % 2 === 0 ? 45 : -45;
          const fillSpeed = Math.max(30, printSpeedBase);
          const fillLines = generateHatchLines(sparseRegion, Math.min(18, spacing), fillAngle);
          for (const seg of fillLines) {
            moveTravel(seg[0].x, seg[0].y, z);
            emitExtrude(seg[1].x, seg[1].y, fillSpeed, h, infillBucket);
          }
        }
      }
    }

    // Minimum layer cooling time floor
    const layerDur = totalTimeSec - layerStartSec;
    if (k > 0 && layerDur < 4.5 && polys.length > 0) {
      totalTimeSec += 4.5 - layerDur;
    }

    if (pLayer) {
      previewLayers.push(pLayer);
    }
  }

  const filamentMm = Math.max(0, totalE);
  const volumeCm3 = (filamentMm * FILAMENT_AREA_MM2) / 1000;
  const density = MATERIALS[settings.material].densityGcm3;
  const filamentGrams = Number((volumeCm3 * density).toFixed(1));
  const spoolCost = options.spoolCostPerKgUsd ?? 20;
  const filamentCostUsd = Number(((filamentGrams / 1000) * spoolCost).toFixed(2));

  const headerLines = buildGcodeHeader({
    estimatedSeconds: totalTimeSec,
    filamentMm,
    layerHeight: layerH,
    minX: clampBedX(bounds.minX),
    minY: clampBedY(bounds.minY),
    minZ: firstLayerH,
    maxX: clampBedX(bounds.maxX),
    maxY: clampBedY(bounds.maxY),
    maxZ: zLevels[zLevels.length - 1],
    machineType: options.machineType,
    material: settings.material,
    infillDensity: settings.infillDensity,
    nozzleTemp: settings.nozzleTemp,
    bedTemp: settings.bedTemp,
  });

  const startLines = buildStartGcode(settings, options.customStartGcode);
  const endLines = buildEndGcode(options.customEndGcode);
  const gcode = [...headerLines, ...startLines, ...bodyLines, ...endLines, ''].join('\n');

  return {
    gcode,
    estimatedSeconds: Math.round(totalTimeSec),
    filamentMm: Number(filamentMm.toFixed(1)),
    filamentGrams,
    filamentCostUsd,
    layerCount: zLevels.length,
    dimensionsMm: stats.dimensionsMm,
    fitsBed: stats.fitsBed,
    overhangPercent: stats.overhangPercent,
    warnings,
    preview: {
      layerHeight: layerH,
      layers: previewLayers,
    },
  };
}
