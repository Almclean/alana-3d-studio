import type { Paths64 } from 'clipper2-js';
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

// Project whole posts, never individual hatch strokes. An obstacle stops
// projection even when it is only beside a post. Only commit the column
// when it can stand on the bed or on a part directly under its center.
export function buildSupportFootprints(polys: Paths64[], layerHeight: number, scale: number): Array<Uint8Array | undefined> {
  const footprints: Array<Uint8Array | undefined> = new Array(polys.length);
  const gap = Math.max(1, Math.round(0.2 / layerHeight));
  const tops = new Map<number, number>();
  const overhang = new Uint8Array(SIZE);
  let model = new Uint8Array(SIZE);
  let below = new Uint8Array(SIZE);
  let bounds = rasterizePolysToGrid(polys[polys.length - 1], model, scale);

  for (let k = polys.length - 1; k >= 0; k--) {
    for (const [idx, top] of tops) {
      const r = Math.floor(idx / SUP_GW);
      const c = idx % SUP_GW;
      const blocked = hasNeighborOccupied(model, r, c, POST_RADIUS + 1);
      if (!blocked && k > 0) continue;
      tops.delete(idx);
      if (blocked && !model[idx]) continue;
      const base = blocked ? k + gap + 1 : 0;
      for (let j = base; j <= top; j++) {
        const cells = footprints[j] ??= new Uint8Array(SIZE);
        for (let row = r - POST_RADIUS; row < r + POST_RADIUS; row++) {
          const mid = row * SUP_GW + c;
          cells.fill(1, mid - POST_RADIUS, mid + POST_RADIUS);
        }
      }
    }
    if (k === 0) break;

    const belowBounds = rasterizePolysToGrid(polys[k - 1], below, scale);
    if (bounds && k > gap) {
      overhang.fill(0);
      const margin = MARGIN + POST_RADIUS;
      const r0 = Math.max(margin, bounds.minR);
      const r1 = Math.min(SUP_GH - margin - 1, bounds.maxR);
      const c0 = Math.max(margin, bounds.minC);
      const c1 = Math.min(SUP_GW - margin - 1, bounds.maxC);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * SUP_GW + c;
          if (model[i] && !hasNeighborOccupied(below, r, c, 1)) overhang[i] = 1;
        }
      }

      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * SUP_GW + c;
          if (!overhang[i] || tops.has(i)) continue;
          // Require a local patch before widening it. A few isolated
          // pixels at a tip or a tessellation seam don't merit a tower.
          let count = 0;
          for (let y = r - 2; y <= r + 2; y++) {
            for (let x = c - 2; x <= c + 2; x++) count += overhang[y * SUP_GW + x];
          }
          if (count >= 6) tops.set(i, k - gap - 1);
        }
      }
    }
    [model, below] = [below, model];
    bounds = belowBounds;
  }

  // Work downward so the test for a new base uses the original column
  // below, before that column grows its own pad.
  for (let k = footprints.length - 1; k >= 0; k--) {
    const cells = footprints[k];
    if (!cells) continue;
    const previous = footprints[k - 1];
    const roots: number[] = [];
    for (let i = 0; i < SIZE; i++) {
      if (cells[i] && !previous?.[i]) roots.push(i);
    }
    if (!roots.length) continue;

    // Preserve the gap around any part beside, above or below the pad.
    const clearance = new Uint8Array(SIZE);
    for (let j = Math.max(0, k - gap); j <= k + gap; j++) {
      rasterizePolysToGrid(polys[j], model, scale);
      for (let i = 0; i < SIZE; i++) clearance[i] |= model[i];
    }
    if (k > 0) rasterizePolysToGrid(polys[k - gap - 1], below, scale);
    widenBase(cells, roots, clearance, k > 0 ? below : null);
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
