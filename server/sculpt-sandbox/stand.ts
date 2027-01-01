import { Vector2 } from 'three';
import { fitOval, PLINTH_HEIGHT } from '../src/slicer/plinth.js';
import type { IndexedSurface } from '../src/ai/sculpt/marchingCubes.js';

// Trusted cleanup of the largest body after the sandbox has returned and the
// brushes have been validated. Work in clay coordinates (Y up). A generated
// cut, texture or extra floating brush must not leave the toy on separate toes.
export function standingBase(body: IndexedSurface & { largest: number[]; top: number }, floor: number) {
  const { vertices: v, faces } = body;
  const feet: Vector2[] = [];
  const parent = new Int32Array(v.length / 3).fill(-1);
  for (const i of body.largest) {
    if (v[i * 3 + 1] <= floor + PLINTH_HEIGHT) feet.push(new Vector2(v[i * 3], v[i * 3 + 2]));
  }
  function root(i: number) {
    if (parent[i] === -1) parent[i] = i;
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  }
  let area = 0;
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i] * 3, b = faces[i + 1] * 3, c = faces[i + 2] * 3;
    if (Math.max(v[a + 1], v[b + 1], v[c + 1]) > floor + 1e-6) continue;
    area += Math.abs((v[b] - v[a]) * (v[c + 2] - v[a + 2]) - (v[c] - v[a]) * (v[b + 2] - v[a + 2])) / 2;
    parent[root(faces[i + 1])] = root(faces[i]);
    parent[root(faces[i + 2])] = root(faces[i]);
  }
  let islands = 0;
  for (let i = 0; i < parent.length; i++) if (parent[i] === i) islands++;
  if (!feet.length || (islands <= 1 && (area >= 400 || body.top - floor < 16))) return;
  const { cx, cy, rx, ry } = fitOval(feet);
  const radius = Math.min(rx, ry);
  // A rounded extruded superellipse. Scaling by the smaller radius bounds
  // the gradient for narrow-band culling. The flat cut trims the underside.
  return {
    min: [cx - rx, floor - 1, cy - ry], max: [cx + rx, floor + PLINTH_HEIGHT, cy + ry],
    distance(x: number, y: number, z: number) {
      const u = Math.abs(x - cx) / rx, v = Math.abs(z - cy) / ry;
      const side = (Math.cbrt(u ** 3 + v ** 3) - 1) * radius + 0.6;
      const cap = Math.max(y - floor - PLINTH_HEIGHT, floor - 1 - y) + 0.6;
      return Math.min(0, Math.max(side, cap)) + Math.hypot(Math.max(side, 0), Math.max(cap, 0)) - 0.6;
    },
  };
}
