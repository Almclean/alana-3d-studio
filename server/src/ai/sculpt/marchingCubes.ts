import { triTable } from 'three/examples/jsm/objects/MarchingCubes.js';
import type { SculptField } from './field.js';

export interface IndexedSurface {
  vertices: number[];
  faces: number[];
  edgeAxis: number[];
}

// Three exports the standard 256 x 16 MC lookup table as one flat Int32Array.
// Its type declaration incorrectly describes an array of typed arrays.
const cases = triTable as unknown as Int32Array;
const blockSize = 5;

/**
 * Sample only blocks in the narrow band. Both field samples and edge indices
 * are shared across block boundaries. Each lattice point owns its +X/Y/Z edges.
 * Return null to request a coarser pass if the mesh exceeds the work budget.
 */
export function marchingCubes(field: SculptField, step: number, floor = -Infinity): IndexedSurface | null {
  const { min, max } = field;
  const pad = field.padding + 2 * step;
  const nx = Math.ceil((max[0] - min[0] + 2 * pad) / step);
  const nz = Math.ceil((max[2] - min[2] + 2 * pad) / step);
  const x0 = (min[0] + max[0] - nx * step) / 2;
  const z0 = (min[2] + max[2] - nz * step) / 2;
  // Put the cutting plane halfway between two sample rows. This produces
  // a truly planar bottom without zero-length edges on the cut.
  const y0 = Math.max(min[1] - pad, floor - step / 2);
  const ny = Math.ceil((max[1] + pad - y0) / step);
  if (ny <= 0) return { vertices: [], faces: [], edgeAxis: [] };
  const row = nx + 1, slab = row * (ny + 1);
  const samples = new Float32Array(slab * (nz + 1));
  const indices = new Uint32Array(samples.length * 3);
  const vertices: number[] = [], faces: number[] = [], edgeAxis: number[] = [];
  const offsets = [0, 1, row, 0, slab, slab + 1, slab + row, slab, 0, 1, row + 1, row];
  const axes = [0, 1, 0, 1, 0, 1, 0, 1, 2, 2, 2, 2];
  const strides = [1, row, slab];

  function vertex(cell: number, edge: number): number {
    const i = cell + offsets[edge], axis = axes[edge];
    const key = i * 3 + axis;
    if (indices[key]) return indices[key] - 1;
    const id = vertices.length / 3;
    indices[key] = id + 1;
    edgeAxis.push(axis);
    const a = samples[i], b = samples[i + strides[axis]];
    // Keep edge hits distinct even for samples exactly on an axis or plane.
    const t = Math.max(0.015, Math.min(0.985, a / (a - b)));
    const x = i % row, y = Math.floor(i / row) % (ny + 1), z = Math.floor(i / slab);
    vertices.push(
      x0 + (x + (axis === 0 ? t : 0)) * step,
      y0 + (y + (axis === 1 ? t : 0)) * step,
      z0 + (z + (axis === 2 ? t : 0)) * step,
    );
    return id;
  }

  for (let bz = 0; bz < nz; bz += blockSize) {
    const ez = Math.min(nz, bz + blockSize);
    for (let by = 0; by < ny; by += blockSize) {
      const ey = Math.min(ny, by + blockSize);
      for (let bx = 0; bx < nx; bx += blockSize) {
        const ex = Math.min(nx, bx + blockSize);
        const sample = field.block(
          x0 + (bx + ex) * step / 2, y0 + (by + ey) * step / 2, z0 + (bz + ez) * step / 2,
          Math.hypot(ex - bx, ey - by, ez - bz) * step / 2 + 1e-6, floor,
        );
        if (!sample) continue;
        for (let z = bz; z <= ez; z++) {
          for (let y = by; y <= ey; y++) {
            let i = z * slab + y * row + bx;
            for (let x = bx; x <= ex; x++, i++) {
              if (samples[i]) continue;
              const d = sample(x0 + x * step, y0 + y * step, z0 + z * step);
              if (!Number.isFinite(d)) throw new Error('Non-finite clay distance.');
              samples[i] = Math.abs(d) < 1e-9 ? 1e-9 : d;
            }
          }
        }
        for (let z = bz; z < ez; z++) {
          for (let y = by; y < ey; y++) {
            let i = z * slab + y * row + bx;
            for (let x = bx; x < ex; x++, i++) {
              const j = i + slab;
              const mask = (samples[i] < 0 ? 1 : 0) | (samples[i + 1] < 0 ? 2 : 0)
                | (samples[i + row + 1] < 0 ? 4 : 0) | (samples[i + row] < 0 ? 8 : 0)
                | (samples[j] < 0 ? 16 : 0) | (samples[j + 1] < 0 ? 32 : 0)
                | (samples[j + row + 1] < 0 ? 64 : 0) | (samples[j + row] < 0 ? 128 : 0);
              if (mask === 0 || mask === 255) continue;
              for (let c = mask * 16; cases[c] !== -1; c += 3) {
                // Negative-inside field requires reversed table winding.
                faces.push(vertex(i, cases[c]), vertex(i, cases[c + 2]), vertex(i, cases[c + 1]));
              }
            }
          }
        }
        if (faces.length >= 3 * 500_000) return null;
      }
    }
  }
  return { vertices, faces, edgeAxis };
}
