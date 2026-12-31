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
import {
  TINA2_PLUS_SPECS,
  type LayerPreviewData,
  type LayerPreviewLayer,
  type SliceSettings,
} from '../../../shared/types.js';
import { MATERIALS } from '../../../shared/presets.js';
import { buildEndGcode, buildGcodeHeader, buildStartGcode } from '../config/tina2PlusProfile.js';
import { buildSupportFootprints, supportPaths, SUPPORT_WIDTH } from './supports.js';
import { validateSliceSettings } from './slicerErrors.js';
import { computeMeshStats, getMeshBounds, validateMesh, type ParsedMesh } from './stlParser.js';

const SCALE = 1000; // mm -> microns (integer precision for Clipper2)
const MAX_CLIPPER_COORD = 1e11; // safe integer bound well below Number.MAX_SAFE_INTEGER
const MAX_LAYERS = 2000;
const MAX_HATCH_LINES = 4000;
const RETRACTION_MM = 1.5;
const RETRACTION_SPEED = 35; // mm/s
const MIN_RETRACT_TRAVEL = 1; // mm
const FILAMENT_AREA_MM2 = Math.PI * Math.pow(TINA2_PLUS_SPECS.filamentDiameter / 2, 2);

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

interface Pt2 {
  x: number;
  y: number;
}

interface Seg2 {
  a: Pt2;
  b: Pt2;
  used: boolean;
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

function calcTrapezoidTimeSec(distMm: number, speedMmS: number, accelMmS2: number): number {
  if (distMm <= 1e-4) return 0;
  const v = Math.max(5, speedMmS);
  const dAccel = (v * v) / accelMmS2;
  if (distMm >= dAccel) {
    return (distMm - dAccel) / v + (2 * v) / accelMmS2;
  }
  return 2 * Math.sqrt(distMm / accelMmS2);
}

// Calculate distances and extrusion from the coordinates sent to Marlin.
function bedCoordinate(mm: number, limit: number): number {
  return Math.round(Math.max(0.5, Math.min(limit - 0.5, mm)) * 100) / 100;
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

  // Phase 2: Project supports down to the bed or a supporting surface.
  const footprints = settings.supports && zLevels.length > 2
    ? buildSupportFootprints(slicePolys, layerH, SCALE)
    : [];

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
  const retractSeconds = calcTrapezoidTimeSec(RETRACTION_MM, RETRACTION_SPEED, accelPrint);
  const printSpeedBase = Math.max(20, Math.min(180, settings.printSpeed));
  const travelSpeed = Math.max(80, Math.min(250, settings.travelSpeed));
  const outerWallSpeed = Math.max(20, printSpeedBase * 0.68);
  const innerWallSpeed = Math.max(25, printSpeedBase * 0.9);
  const firstLayerSpeed = Math.max(18, Math.min(40, printSpeedBase * 0.4));
  const bottomSolidLayers = 3;
  const topSolidLayers = 4;
  const previewStride = Math.max(1, Math.ceil(zLevels.length / 200));

  const moveTravel = (tx: number, ty: number, tz: number) => {
    const x = bedCoordinate(tx, TINA2_PLUS_SPECS.bedX);
    const y = bedCoordinate(ty, TINA2_PLUS_SPECS.bedY);
    const dist = Math.hypot(x - curX, y - curY);
    const changeZ = Math.abs(tz - curZ) > 0.001;
    if (!changeZ && dist <= 0.02) return;
    // M82: keep deposited filament monotonic and restore the exact E
    // coordinate before printing, even across consecutive travel moves.
    if (!retracted && dist >= MIN_RETRACT_TRAVEL - 1e-9) {
      bodyLines.push(`G1 E${(totalE - RETRACTION_MM).toFixed(4)} F${RETRACTION_SPEED * 60}`);
      totalTimeSec += retractSeconds;
      retracted = true;
    }
    if (changeZ) {
      bodyLines.push(`G0 F${Math.round(travelSpeed * 60)} X${x.toFixed(2)} Y${y.toFixed(2)} Z${tz.toFixed(2)}`);
      totalTimeSec += Math.abs(tz - curZ) / 5;
      curZ = tz;
    } else {
      bodyLines.push(`G0 F${Math.round(travelSpeed * 60)} X${x.toFixed(2)} Y${y.toFixed(2)}`);
    }
    totalTimeSec += calcTrapezoidTimeSec(dist, travelSpeed, accelTravel) * 1.05;
    curX = x;
    curY = y;
  };

  const emitExtrude = (
    tx: number, ty: number, speedMmS: number, layerThick: number, previewBucket: number[] | null, width = lineWidth,
  ) => {
    const x = bedCoordinate(tx, TINA2_PLUS_SPECS.bedX);
    const y = bedCoordinate(ty, TINA2_PLUS_SPECS.bedY);
    const dist = Math.hypot(x - curX, y - curY);
    if (dist < 0.03) return;
    if (retracted) {
      bodyLines.push(`G1 E${totalE.toFixed(4)} F${RETRACTION_SPEED * 60}`);
      totalTimeSec += retractSeconds;
      retracted = false;
    }
    const extrudeMm = (dist * layerThick * width) / FILAMENT_AREA_MM2;
    totalE += extrudeMm;
    bodyLines.push(`G1 F${Math.round(speedMmS * 60)} X${x.toFixed(2)} Y${y.toFixed(2)} E${totalE.toFixed(4)}`);
    totalTimeSec += calcTrapezoidTimeSec(dist, speedMmS, accelPrint) * 1.12;
    if (previewBucket) {
      previewBucket.push(Number(curX.toFixed(1)), Number(curY.toFixed(1)), Number(x.toFixed(1)), Number(y.toFixed(1)));
    }
    curX = x;
    curY = y;
  };

  // Finish nearby hatch strokes on the same island before jumping a gap.
  // Limit the search window on complex layers with many short segments.
  const emitHatch = (
    lines: Array<[Pt2, Pt2]>, z: number, speed: number, h: number, bucket: number[] | null, width = lineWidth,
  ) => {
    for (let i = 0; i < lines.length; i++) {
      let best = i, end = 0, bestDist = Infinity;
      for (let j = i; j < Math.min(lines.length, i + 128); j++) {
        for (let e = 0; e < 2; e++) {
          const p = lines[j][e];
          const dist = (p.x - curX) ** 2 + (p.y - curY) ** 2;
          if (dist < bestDist) {
            bestDist = dist;
            best = j;
            end = e;
          }
        }
      }
      [lines[i], lines[best]] = [lines[best], lines[i]];
      const seg = lines[i];
      moveTravel(seg[end].x, seg[end].y, z);
      emitExtrude(seg[1 - end].x, seg[1 - end].y, speed, h, bucket, width);
    }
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

    const footprint = footprints[k];
    const support = footprint && supportPaths(footprint, k);

    // Keep the skirt (or optional model brim) outside the support pads.
    if (k === 0 && (polys.length || support)) {
      bodyLines.push(';TYPE:SKIRT');
      const brimBucket = pLayer ? pLayer.brim : null;
      const pads = support?.walls.map(loop => loop.map(p => new Point64(p.x * SCALE, p.y * SCALE)));
      const outline = pads ? safeUnion(polys, pads, FillRule.NonZero) : polys;
      for (let ring = settings.brim ? 6 : 2; ring >= 1; ring--) {
        const distance = settings.brim ? ring * lineWidth : 3 + (ring - 1) * lineWidth * 1.1;
        const paths = safeInflatePaths(outline, Math.round(distance * SCALE), JoinType.Round, EndType.Polygon);
        for (const path of paths) {
          moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
          for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, firstLayerSpeed, h, brimBucket);
          emitExtrude(path[0].x / SCALE, path[0].y / SCALE, firstLayerSpeed, h, brimBucket);
        }
      }
    }

    if (support) {
      bodyLines.push(';TYPE:SUPPORT');
      const supBucket = pLayer ? pLayer.support : null;
      const supSpeed = k === 0 ? firstLayerSpeed : Math.min(innerWallSpeed, 55);
      const { walls, ribs } = support;
      for (const loop of walls) {
        moveTravel(loop[0].x, loop[0].y, z);
        for (let i = 1; i < loop.length; i++) emitExtrude(loop[i].x, loop[i].y, supSpeed, h, supBucket, SUPPORT_WIDTH);
      }
      emitHatch(ribs, z, supSpeed, h, supBucket, SUPPORT_WIDTH);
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
          emitHatch(skinLines, z, skinSpeed, h, infillBucket);
        }

        if (sparseRegion.length > 0 && settings.infillDensity > 0) {
          bodyLines.push(';TYPE:FILL');
          const spacing = settings.infillDensity >= 98 ? lineWidth : lineWidth / (settings.infillDensity / 100);
          const fillAngle = k % 2 === 0 ? 45 : -45;
          const fillSpeed = Math.max(30, printSpeedBase);
          const fillLines = generateHatchLines(sparseRegion, Math.min(18, spacing), fillAngle);
          emitHatch(fillLines, z, fillSpeed, h, infillBucket);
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
    minX: bedCoordinate(bounds.minX, TINA2_PLUS_SPECS.bedX),
    minY: bedCoordinate(bounds.minY, TINA2_PLUS_SPECS.bedY),
    minZ: firstLayerH,
    maxX: bedCoordinate(bounds.maxX, TINA2_PLUS_SPECS.bedX),
    maxY: bedCoordinate(bounds.maxY, TINA2_PLUS_SPECS.bedY),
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
