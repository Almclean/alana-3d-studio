import { ShapeUtils, Vector2 } from 'three';
import { ModelValidationError } from './slicerErrors.js';
import { getMeshBounds, transformMesh, type ParsedMesh } from './stlParser.js';

export const PLINTH_HEIGHT = 2.2;
const SIDES = 96;
const rim = 0.6;

/** Fit a rounded oval to the feet, allowing for diagonally placed toes. */
export function fitOval(points: Vector2[]) {
  let left = Infinity, right = -Infinity, front = Infinity, back = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x); right = Math.max(right, x);
    front = Math.min(front, y); back = Math.max(back, y);
  }
  const cx = (right + left) / 2, cy = (back + front) / 2;
  const a = Math.max(8, (right - left) / 2 + 3), b = Math.max(8, (back - front) / 2 + 3);
  let factor = 1;
  for (const p of points) {
    const u = (Math.abs(p.x - cx) + 1.6) / a, v = (Math.abs(p.y - cy) + 1.6) / b;
    factor = Math.max(factor, Math.cbrt(u ** 3 + v ** 3));
  }
  return { cx, cy, rx: a * factor, ry: b * factor };
}

function ring(oval: ReturnType<typeof fitOval>, inset: number) {
  const coord = (x: number) => Math.sign(x) * Math.abs(x) ** (2 / 3);
  return Array.from({ length: SIDES }, (_, i) => {
    const angle = i * Math.PI * 2 / SIDES;
    return new Vector2(oval.cx + (oval.rx - inset) * coord(Math.cos(angle)),
      oval.cy + (oval.ry - inset) * coord(Math.sin(angle)));
  });
}

function badFoot(): never {
  throw new ModelValidationError('Could not join a stand to these feet. Repair the mesh or turn off the stand.');
}

/** Cut through the feet and stitch their exact boundary to the top face.
 * No buried bottom faces or coincident shells are left inside the stand. */
export function addBasePlinth(mesh: ParsedMesh): ParsedMesh {
  const { minZ, sizeZ } = getMeshBounds(mesh);
  const p = mesh.positions;
  const cut = minZ + Math.min(0.3217, sizeZ / 4);
  const out: number[] = [];
  const edges = new Map<string, Vector2>();
  const key = (v: Vector2) => v.x + ',' + v.y;
  const vertex = (i: number) => out.push(p[i], p[i + 1], PLINTH_HEIGHT + p[i + 2] - cut);
  const top = (v: Vector2) => out.push(v.x, v.y, PLINTH_HEIGHT);
  function cross(i: number, j: number) {
    // Always interpolate from the lower vertex for bit-identical shared edges.
    if (p[i + 2] > p[j + 2]) [i, j] = [j, i];
    const t = (cut - p[i + 2]) / (p[j + 2] - p[i + 2]);
    return new Vector2(Math.fround(p[i] + t * (p[j] - p[i])), Math.fround(p[i + 1] + t * (p[j + 1] - p[i + 1])));
  }
  for (let i = 0; i < p.length; i += 9) {
    if (Math.min(p[i + 2], p[i + 5], p[i + 8]) > cut) {
      vertex(i); vertex(i + 3); vertex(i + 6);
      continue;
    }
    if (Math.max(p[i + 2], p[i + 5], p[i + 8]) <= cut) continue;
    const clipped: (number | Vector2)[] = [];
    let a: Vector2 | undefined, b: Vector2 | undefined;
    for (let j = i; j <= i + 6; j += 3) {
      const next = j === i + 6 ? i : j + 3;
      if (p[j + 2] > cut) {
        clipped.push(j);
        if (p[next + 2] <= cut) clipped.push(a = cross(j, next));
      } else if (p[next + 2] > cut) clipped.push(b = cross(j, next));
    }
    if (!a || !b) badFoot();
    if (a.equals(b)) continue;
    if (edges.has(key(a))) badFoot();
    edges.set(key(a), b);
    for (let j = 1; j + 1 < clipped.length; j++) {
      for (const v of [clipped[0], clipped[j], clipped[j + 1]]) typeof v === 'number' ? vertex(v) : top(v);
    }
  }
  const loops: Vector2[][] = [];
  while (edges.size) {
    const start = edges.values().next().value!;
    let v = start;
    const loop: Vector2[] = [];
    do {
      loop.push(v);
      const next = edges.get(key(v));
      if (!next) badFoot();
      edges.delete(key(v));
      v = next;
    } while (!v.equals(start));
    if (loop.length < 3) badFoot();
    loops.push(loop);
  }
  if (!loops.length) badFoot();
  const oval = fitOval(loops.flat());
  let prev = ring(oval, 0), z = 0;
  for (let i = 0; i < SIDES; i++) {
    const a = prev[i], b = prev[(i + 1) % SIDES];
    out.push(oval.cx, oval.cy, 0, b.x, b.y, 0, a.x, a.y, 0);
  }
  for (let step = 0; step <= 4; step++) {
    const angle = step * Math.PI / 8;
    const next = ring(oval, rim * (1 - Math.cos(angle)));
    const h = PLINTH_HEIGHT - rim + rim * Math.sin(angle);
    for (let i = 0; i < SIDES; i++) {
      const j = (i + 1) % SIDES;
      const a = prev[i], b = prev[j], c = next[j], d = next[i];
      out.push(a.x, a.y, z, b.x, b.y, z, c.x, c.y, h, a.x, a.y, z, c.x, c.y, h, d.x, d.y, h);
    }
    prev = next;
    z = h;
  }
  function cap(contour: Vector2[], holes: Vector2[][]) {
    const vertices = contour.concat(...holes);
    // Earcut connects holes with horizontal bridges. Rotate only the
    // triangulation coordinates so aligned rows of feet stay distinct.
    const rotate = (path: Vector2[]) => path.map(p => new Vector2(p.x - p.y * 0.375, p.y + p.x * 0.375));
    const indices = ShapeUtils.triangulateShape(rotate(contour), holes.map(rotate));
    if (indices.length !== vertices.length + holes.length * 2 - 2) badFoot();
    for (const face of indices) for (const index of face) top(vertices[index]);
  }
  cap(prev, loops.filter(loop => !ShapeUtils.isClockWise(loop)));
  for (const loop of loops) if (ShapeUtils.isClockWise(loop)) cap(loop, []);
  return transformMesh({ positions: Float32Array.from(out), triangleCount: out.length / 9 });
}
