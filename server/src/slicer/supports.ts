import { Clipper, FillRule, type Paths64 } from 'clipper2-js';
import { islands, safeIntersect, SCALE } from './sections.js';
import { TINA2_PLUS_SPECS } from '../../../shared/types.js';

// Index the bed at one support bead per cell. A post spans four cells
// between perimeter centerlines, plus half a bead on the outside of each.
export const SUPPORT_WIDTH = TINA2_PLUS_SPECS.nozzleDiameter * 1.2;
const SUP_GW = Math.floor(TINA2_PLUS_SPECS.bedX / SUPPORT_WIDTH);
const SUP_GH = Math.floor(TINA2_PLUS_SPECS.bedY / SUPPORT_WIDTH);
const SIZE = SUP_GW * SUP_GH;
const POST_RADIUS = 2;
const BASE_EXTRA = 3;
const BRACE_SPACING = 3; // 1.44 mm between ribs
const MARGIN = 2;

interface Point { x: number; y: number }

interface GridBounds {
  minR: number;
  maxR: number;
  minC: number;
  maxC: number;
}

function rasterizePolysToGrid(polys: Paths64, grid: Uint8Array, scale: number): GridBounds | null {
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
      const ax = a.x / scale;
      const ay = a.y / scale;
      const bx = b.x / scale;
      const by = b.y / scale;
      if (ay < yMinMm) yMinMm = ay;
      if (ay > yMaxMm) yMaxMm = ay;
      if (ay !== by) {
        if (ay < by) edges.push(ax, ay, bx, by);
        else edges.push(bx, by, ax, ay);
      }
    }
  }

  if (edges.length === 0 || !Number.isFinite(yMinMm)) return null;
  const rStart = Math.max(0, Math.ceil(yMinMm / SUPPORT_WIDTH - 0.5));
  const rEnd = Math.min(SUP_GH - 1, Math.floor(yMaxMm / SUPPORT_WIDTH - 0.5));
  if (rEnd < rStart) return null;

  const rowCrossings: number[][] = Array.from({ length: rEnd - rStart + 1 }, () => []);
  for (let e = 0; e < edges.length; e += 4) {
    const x0 = edges[e];
    const y0 = edges[e + 1];
    const x1 = edges[e + 2];
    const y1 = edges[e + 3];
    const i0 = Math.max(rStart, Math.ceil(y0 / SUPPORT_WIDTH - 0.5));
    const i1 = Math.min(rEnd, Math.ceil(y1 / SUPPORT_WIDTH - 0.5) - 1);
    if (i1 < i0) continue;
    const slope = (x1 - x0) / (y1 - y0);
    for (let r = i0; r <= i1; r++) {
      const y = (r + 0.5) * SUPPORT_WIDTH;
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
      const c0 = Math.max(0, Math.ceil(xs[j] / SUPPORT_WIDTH - 0.5));
      const c1 = Math.min(SUP_GW - 1, Math.floor(xs[j + 1] / SUPPORT_WIDTH - 0.5));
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

// Distance from a newly occupied sample to the nearest previous-layer edge.
// Check actual segments, including holes. A binary test for an occupied grid
// neighbour misses smooth surfaces advancing by less than one grid cell.
function distanceToPart(x: number, y: number, paths: Paths64): number {
  let best = Infinity;
  for (const path of paths) {
    let a = path[path.length - 1];
    for (const b of path) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const u = x - a.x, v = y - a.y;
      const t = Math.max(0, Math.min(1, (u * dx + v * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, (u - t * dx) ** 2 + (v - t * dy) ** 2);
      a = b;
    }
  }
  return Math.sqrt(best) / SCALE;
}

export function inspectOverhangs(polys: Paths64[], layerHeight: number) {
  const model: Uint8Array[] = [];
  const seeds: number[][] = polys.map(() => []);
  const airborne: Array<{ layer: number; x: number; y: number }> = [];
  const overhang = new Uint8Array(SIZE);
  let maxUnsupportedMm = 0, unsupportedLayerCount = 0;
  for (let k = 0; k < polys.length; k++) {
    const cells = model[k] = new Uint8Array(SIZE);
    const bounds = rasterizePolysToGrid(polys[k], cells, SCALE);
    if (!k || !polys[k].length) continue;
    const below = polys[k - 1];
    for (const { path, area, holes } of islands(polys[k])) {
      if (safeIntersect([path, ...holes], below, FillRule.NonZero).length) continue;
      // clipper2-js getBounds reuses a global rectangle across calls.
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of path) {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      }
      const x = (minX + maxX) / (2 * SCALE), y = (minY + maxY) / (2 * SCALE);
      airborne.push({ layer: k, x, y });
      // Seed small growing organic tips at their first layer. Ignore an
      // isolated sub-bead speck unless it develops into a wider surface.
      if (area >= 0.8 || polys[k + 1]?.some(p =>
        Clipper.area(p) > SCALE ** 2 && safeIntersect([p], [path], FillRule.NonZero).length)) {
        const r = Math.floor(y / SUPPORT_WIDTH), c = Math.floor(x / SUPPORT_WIDTH);
        if (cells[r * SUP_GW + c]) {
          const mid = r * SUP_GW + c;
          seeds[k].push(mid, mid - 1, mid + 1, mid - SUP_GW, mid + SUP_GW);
        }
      }
    }
    if (!bounds) continue;
    overhang.fill(0);
    const { minR, maxR, minC, maxC } = bounds;
    let jump = 0;
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const i = r * SUP_GW + c;
        if (!cells[i] || model[k - 1][i]) continue;
        const d = below.length ? distanceToPart((c + 0.5) * SUPPORT_WIDTH * SCALE, (r + 0.5) * SUPPORT_WIDTH * SCALE, below) : Infinity;
        if (Number.isFinite(d)) jump = Math.max(jump, d);
        if (d > Math.max(0.19, layerHeight)) overhang[i] = 1;
      }
    }
    maxUnsupportedMm = Math.max(maxUnsupportedMm, jump);
    if (jump > 1 || (!below.length && polys[k].length)) unsupportedLayerCount++;
    const margin = MARGIN + POST_RADIUS;
    for (let r = Math.max(margin, minR); r <= Math.min(maxR, SUP_GH - margin - 1); r++) {
      for (let c = Math.max(margin, minC); c <= Math.min(maxC, SUP_GW - margin - 1); c++) {
        const i = r * SUP_GW + c;
        if (!overhang[i]) continue;
        let count = 0;
        for (let y = r - 2; y <= r + 2; y++) {
          for (let x = c - 2; x <= c + 2; x++) count += overhang[y * SUP_GW + x];
        }
        if (count >= 5) seeds[k].push(i);
      }
    }
  }
  return { model, seeds, airborne, maxUnsupportedMm, unsupportedLayerCount };
}

function overlaps(grid: Uint8Array, i: number): boolean {
  return Boolean(grid[i] || grid[i + 1] || grid[i + SUP_GW] || grid[i + SUP_GW + 1]);
}

type Inspection = ReturnType<typeof inspectOverhangs>;

export function uncoveredIslands({ airborne }: Inspection, footprints: Array<Uint8Array | undefined>, layerHeight: number) {
  const gap = Math.max(1, Math.round(0.2 / layerHeight));
  return airborne.filter(({ layer, x, y }) => {
    const roof = footprints[layer - gap - 1];
    return !roof || !hasNeighborOccupied(roof, Math.floor(y / SUPPORT_WIDTH), Math.floor(x / SUPPORT_WIDTH), 2);
  });
}

// Grow posts downward one layer at a time. A curved cheek or a loop may
// obstruct just one side of a post. Trim that side, preserving the rest.
export function buildSupportFootprints({ model, seeds }: Inspection, layerHeight: number) {
  const footprints: Array<Uint8Array | undefined> = new Array(model.length);
  const gap = Math.max(1, Math.round(0.2 / layerHeight));
  const clearance = new Uint8Array(SIZE);
  function excludePart(k: number) {
    clearance.fill(0);
    for (let j = Math.max(0, k - gap); j <= Math.min(model.length - 1, k + gap); j++) {
      const part = model[j];
      for (let i = 0; i < SIZE; i++) clearance[i] |= part[i];
    }
  }
  for (let k = model.length - gap - 2; k >= 0; k--) {
    const above = footprints[k + 1];
    const starts = seeds[k + gap + 1];
    if (!above && !starts.length) continue;
    const cells = above?.slice() ?? new Uint8Array(SIZE);
    for (const idx of starts) {
      const c = idx % SUP_GW, r = Math.floor(idx / SUP_GW);
      for (let y = Math.max(MARGIN, r - POST_RADIUS); y < Math.min(SUP_GH - MARGIN - 1, r + POST_RADIUS); y++) {
        cells.fill(1, y * SUP_GW + Math.max(MARGIN, c - POST_RADIUS),
          y * SUP_GW + Math.min(SUP_GW - MARGIN - 1, c + POST_RADIUS));
      }
    }
    excludePart(k);
    let any = false;
    for (let i = 0; i < SIZE; i++) {
      if (!cells[i]) continue;
      // A cell's perimeter runs between this sample and the next.
      const r = Math.floor(i / SUP_GW), c = i % SUP_GW;
      // The wire itself extends past the sampled centreline. Keep its
      // side clear of the next layer too, especially around rounded tips.
      let beside = false;
      for (let j = k; j <= k + gap && !beside; j++) {
        beside = hasNeighborOccupied(model[j], r, c, 1) || hasNeighborOccupied(model[j], r + 1, c + 1, 1);
      }
      // Where the surface slopes away, allow the first bead to land
      // directly above it. Keep the full lateral margin on vertical walls.
      const slope = k > gap && overlaps(model[k - gap - 1], i);
      if (overlaps(clearance, i) || (beside && !slope)) cells[i] = 0;
      else any = true;
    }
    if (any) footprints[k] = cells;
  }

  // Discard any material with no anchor. New roots need solid model
  // directly underneath, separated by the same breakaway gap as the roof.
  for (let k = 0; k < footprints.length; k++) {
    const cells = footprints[k];
    if (!cells) continue;
    const previous = footprints[k - 1], landing = model[k - gap - 1];
    const roots: number[] = [];
    let any = false;
    for (let i = 0; i < SIZE; i++) {
      if (!cells[i]) continue;
      if (!previous?.[i]) {
        if (!k || (landing && overlaps(landing, i))) roots.push(i);
        else if (!previous || !hasNeighborOccupied(previous, Math.floor(i / SUP_GW), i % SUP_GW, 1)) {
          cells[i] = 0;
          continue;
        }
      }
      any = true;
    }
    if (!any) footprints[k] = undefined;
    if (!roots.length) continue;
    excludePart(k);
    widenBase(cells, roots, clearance, landing ?? null);
  }
  return footprints;
}

// Grow a connected apron one bead at a time. Above the bed, only widen
// over solid material on the landing surface, never out over open air.
function widenBase(cells: Uint8Array, roots: number[], clearance: Uint8Array, landing: Uint8Array | null) {
  let start = 0;
  for (let pass = 0; pass < BASE_EXTRA; pass++) {
    const end = roots.length;
    for (; start < end; start++) {
      const i = roots[start];
      const r = Math.floor(i / SUP_GW);
      const c = i % SUP_GW;
      for (let y = r - 1; y <= r + 1; y++) {
        for (let x = c - 1; x <= c + 1; x++) {
          if (x < MARGIN || y < MARGIN || x >= SUP_GW - MARGIN - 1 || y >= SUP_GH - MARGIN - 1) continue;
          const j = y * SUP_GW + x;
          if (cells[j] || (landing && !landing[j]) || hasNeighborOccupied(clearance, y, x, 2)) continue;
          cells[j] = 1;
          roots.push(j);
        }
      }
    }
  }
}

function point(i: number): Point {
  return { x: (i % SUP_GW + 0.5) * SUPPORT_WIDTH, y: (Math.floor(i / SUP_GW) + 0.5) * SUPPORT_WIDTH };
}

export function supportPaths(cells: Uint8Array, k: number) {
  // Trace only exposed edges of the union of adjacent posts. Keep the
  // wall continuous around corners and holes and merge collinear moves.
  const edges = new Map<number, number[]>();
  function edge(a: number, b: number) {
    const outgoing = edges.get(a);
    if (outgoing) outgoing.push(b);
    else edges.set(a, [b]);
  }
  for (let i = 0; i < SIZE; i++) {
    if (!cells[i]) continue;
    const j = i + SUP_GW;
    if (!cells[i - SUP_GW]) edge(i, i + 1);
    if (!cells[i + 1]) edge(i + 1, j + 1);
    if (!cells[j]) edge(j + 1, j);
    if (!cells[i - 1]) edge(j, i);
  }
  const walls: Point[][] = [];
  while (edges.size) {
    const start = edges.keys().next().value!;
    const loop: Point[] = [];
    let i = start, direction = 0;
    do {
      const outgoing = edges.get(i)!;
      const next = outgoing.pop()!;
      if (!outgoing.length) edges.delete(i);
      if (next - i !== direction) loop.push(point(i));
      direction = next - i;
      i = next;
    } while (i !== start);
    loop.push(point(start));
    walls.push(loop);
  }

  // Fill the bed pad solidly. Alternate X and Y on subsequent layers.
  // Only interior edges get ribs, running right up to the wall at both ends.
  const ribs: Array<[Point, Point]> = [];
  const horizontal = k % 2 === 0;
  const along = horizontal ? 1 : SUP_GW;
  const across = horizontal ? SUP_GW : 1;
  const rows = horizontal ? SUP_GH : SUP_GW;
  const cols = horizontal ? SUP_GW : SUP_GH;
  for (let row = 1; row < rows; row += k === 0 ? 1 : BRACE_SPACING) {
    let start = -1;
    for (let col = 0; col < cols; col++) {
      const i = row * across + col * along;
      if (cells[i] && cells[i - across]) {
        if (start < 0) start = col;
      } else if (start >= 0) {
        if (col - start >= 2) ribs.push([point(row * across + start * along), point(i)]);
        start = -1;
      }
    }
  }
  return { walls, ribs };
}
