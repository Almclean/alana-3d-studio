import { TINA2_PLUS_SPECS as bed, type SculptBlueprint } from '../../../../shared/types.js';
import { type ParsedMesh, validateMesh } from '../../slicer/stlParser.js';
import { prepareField } from './field.js';
import { marchingCubes, type IndexedSurface } from './marchingCubes.js';

function next(e: number): number {
  return e % 3 === 2 ? e - 2 : e + 1;
}

/** Each triangle contributes a directed edge to each of its three vertices. */
function largestComponent({ vertices, faces, edgeAxis }: IndexedSurface) {
  const n = vertices.length / 3;
  const head = new Int32Array(n).fill(-1), link = new Int32Array(faces.length);
  for (let e = 0; e < faces.length; e++) {
    link[e] = head[faces[e]];
    head[faces[e]] = e;
  }
  const visited = new Uint8Array(n);
  let largest: number[] = [];
  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const component = [i];
    visited[i] = 1;
    for (let j = 0; j < component.length; j++) {
      for (let e = head[component[j]]; e !== -1; e = link[e]) {
        const b = faces[next(e)];
        if (!visited[b]) {
          visited[b] = 1;
          component.push(b);
        }
      }
    }
    if (component.length > largest.length) largest = component;
  }

  // At each retained vertex the link of the incident triangles must be
  // exactly one closed cycle. This checks edge pairing, orientation AND
  // pinched vertices (two shells touching at a single vertex).
  const ring = new Int32Array(n).fill(-1);
  const degrees = new Uint32Array(n);
  let bottom = Infinity, top = -Infinity;
  for (const i of largest) {
    bottom = Math.min(bottom, vertices[3 * i + 1]);
    top = Math.max(top, vertices[3 * i + 1]);
    for (let e = head[i]; e !== -1; e = link[e]) {
      const b = faces[next(e)];
      if (ring[b] !== -1) throw new Error('Non-manifold clay edge.');
      ring[b] = faces[next(next(e))];
      degrees[i]++;
    }
    const first = faces[next(head[i])];
    let b = first;
    for (let j = 0; j < degrees[i]; j++) {
      if (ring[b] === -1) throw new Error('Open or pinched clay surface.');
      const c = ring[b];
      ring[b] = -1;
      b = c;
    }
    if (b !== first) throw new Error('Inconsistent clay winding.');
  }
  const kept = largest.length === n ? faces : [];
  if (kept !== faces) {
    for (let e = 0; e < faces.length; e += 3) {
      if (degrees[faces[e]]) kept.push(faces[e], faces[e + 1], faces[e + 2]);
    }
  }
  return { vertices, faces: kept, edgeAxis, largest, bottom, top };
}

type Body = ReturnType<typeof largestComponent>;

function hasFootprint({ vertices, faces }: Body, floor: number): boolean {
  const onPlane = (index: number) => vertices[3 * index + 1] <= floor + 1e-6;
  let triangles = 0;
  for (let i = 0; i < faces.length; i += 3) {
    if (onPlane(faces[i]) && onPlane(faces[i + 1]) && onPlane(faces[i + 2])) {
      if (++triangles >= 2) return true;
    }
  }
  return false;
}

function smooth(body: Body, floor: number): void {
  const { vertices: v, faces, edgeAxis, largest } = body;
  const sums = new Float64Array(v.length);
  const degrees = new Uint8Array(edgeAxis.length);
  const edges = new Uint32Array(faces.length);
  let count = 0;
  // Only average neighbours on a shared cube face. Internal triangulation
  // diagonals are arbitrary and bias mirrored details in opposite directions.
  for (let e = 0; e < faces.length; e++) {
    const a = faces[e], b = faces[next(e)];
    for (let axis = 0; axis < 3; axis++) {
      if (edgeAxis[a] !== axis && edgeAxis[b] !== axis && v[3 * a + axis] === v[3 * b + axis]) {
        degrees[a]++;
        edges[count++] = e;
        break;
      }
    }
  }
  const fixed = new Uint8Array(degrees.length);
  for (const i of largest) {
    if (v[3 * i + 1] <= floor + 1e-6) {
      fixed[i] = 1;
      v[3 * i + 1] = floor;
    }
  }
  // Taubin smoothing. Each neighbour occurs exactly once in the directed
  // edges. Pin the cut plane and bound movement of the adjacent row.
  for (let pass = 0; pass < 3; pass++) {
    for (const weight of [0.5, -0.53]) {
      sums.fill(0);
      for (let i = 0; i < count; i++) {
        const e = edges[i];
        const a = faces[e] * 3, b = faces[next(e)] * 3;
        sums[a] += v[b]; sums[a + 1] += v[b + 1]; sums[a + 2] += v[b + 2];
      }
      for (const i of largest) {
        if (fixed[i]) continue;
        for (let j = 3 * i; j < 3 * i + 3; j++) {
          v[j] += weight * (sums[j] / degrees[i] - v[j]);
        }
        v[3 * i + 1] = Math.max(floor + 0.001, v[3 * i + 1]);
      }
    }
  }
}

function toPrinter({ vertices: v, faces, largest }: Body): ParsedMesh {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const i of largest) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], v[i * 3 + axis]);
      max[axis] = Math.max(max[axis], v[i * 3 + axis]);
    }
  }
  const margin = 2 * bed.safeMargin + 0.001; // include Float32 rounding
  const scale = Math.min(1, (bed.bedX - margin) / (max[0] - min[0]), (bed.bedZ - margin) / (max[1] - min[1]),
    (bed.bedY - margin) / (max[2] - min[2]));
  const cx = (max[0] + min[0]) / 2, cz = (max[2] + min[2]) / 2;
  const positions = new Float32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    const j = 3 * faces[i];
    positions[3 * i] = bed.bedX / 2 + (v[j] - cx) * scale;
    positions[3 * i + 1] = bed.bedY / 2 - (v[j + 2] - cz) * scale;
    positions[3 * i + 2] = (v[j + 1] - min[1]) * scale;
  }
  const mesh = { positions, triangleCount: faces.length / 3 };
  validateMesh(mesh);
  // Check the final STL precision. Deleting a single bad face leaves a hole.
  const p = positions;
  for (let i = 0; i < p.length; i += 9) {
    const x = p[i + 3] - p[i], y = p[i + 4] - p[i + 1], z = p[i + 5] - p[i + 2];
    const u = p[i + 6] - p[i], w = p[i + 7] - p[i + 1], t = p[i + 8] - p[i + 2];
    if ((y * t - z * w) ** 2 + (z * u - x * t) ** 2 + (x * w - y * u) ** 2 < 1e-16) {
      throw new Error('Degenerate clay triangle.');
    }
  }
  return mesh;
}

/** Compile a sanitized, Y-up sculpt into one centered, Z-up printer mesh. */
export function compileSculpt(sculpt: SculptBlueprint): ParsedMesh {
  const field = prepareField(sculpt.parts);
  const span = Math.max(...field.max.map((m, i) => m - field.min[i]));
  if (!Number.isFinite(span)) throw new Error('No additive clay shapes.');
  let step = Math.max(0.45, span / 156, (span + 2 * field.padding) / 186);
  let floor = sculpt.flatBase ? 0 : -Infinity;
  for (let attempt = 0; attempt < 6; attempt++) {
    const surface = marchingCubes(field, step, floor);
    if (!surface) {
      step *= 1.7;
      continue;
    }
    if (!surface.faces.length) throw new Error('The sculpt has no printable surface above the bed.');
    const body = largestComponent(surface);
    if (sculpt.flatBase && !hasFootprint(body, floor)) {
      // A floating or tangent figurine needs a small slice through the feet.
      floor = body.bottom + Math.min(step * 1.5, (body.top - body.bottom) / 4);
      continue;
    }
    const count = body.faces.length / 3;
    if (count > 125_000 && attempt < 4) {
      step *= Math.sqrt(count / 115_000);
      continue;
    }
    smooth(body, floor);
    return toPrinter(body);
  }
  throw new Error('The sculpt is too complex to mesh.');
}
