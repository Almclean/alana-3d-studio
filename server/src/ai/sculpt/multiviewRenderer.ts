import { deflateSync } from 'node:zlib';
import { parseModelBuffer, validateMesh, type ParsedMesh } from '../../slicer/stlParser.js';

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i;
});

function chunk(name: string, data: Buffer) {
  const out = Buffer.allocUnsafe(data.length + 12);
  out.writeUInt32BE(data.length);
  out.write(name, 4, 'ascii');
  data.copy(out, 8);
  let crc = -1;
  for (let i = 4; i < out.length - 4; i++) crc = crcTable[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  out.writeUInt32BE((~crc) >>> 0, out.length - 4);
  return out;
}

function png(size: number, rgb: Buffer) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rgb, { level: 2 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Orthographic cameras in printer space. In the STL, -Y is the face and
// +Z is up. Fit the actual silhouette independently for each projection.
function rasterize(p: Float32Array, view: Float32Array, depth: Float32Array,
  size: number, azimuth: number, elevation: number) {
  const c = Math.cos(azimuth), s = Math.sin(azimuth), u = Math.cos(elevation), v = Math.sin(elevation);
  let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i] * c + p[i + 1] * s, z = p[i] * s - p[i + 1] * c;
    const y = p[i + 2] * u - z * v;
    view[i] = x; view[i + 1] = y; view[i + 2] = z * u + p[i + 2] * v;
    l = Math.min(l, x); r = Math.max(r, x); b = Math.min(b, y); t = Math.max(t, y);
  }
  const scale = size * 0.91 / Math.max(r - l, t - b, 1e-6);
  const ox = (size - (l + r) * scale) / 2, oy = (size + (b + t) * scale) / 2;
  depth.fill(-Infinity);
  for (let i = 0; i < view.length; i += 9) {
    const x = ox + view[i] * scale, y = oy - view[i + 1] * scale, z = view[i + 2] * scale;
    const ax = (view[i + 3] - view[i]) * scale, ay = (view[i + 1] - view[i + 4]) * scale;
    const bx = (view[i + 6] - view[i]) * scale, by = (view[i + 1] - view[i + 7]) * scale;
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 1e-8) continue;
    const left = Math.max(0, Math.ceil(x + Math.min(0, ax, bx)));
    const right = Math.min(size - 1, Math.floor(x + Math.max(0, ax, bx)));
    const top = Math.max(0, Math.ceil(y + Math.min(0, ay, by)));
    const bottom = Math.min(size - 1, Math.floor(y + Math.max(0, ay, by)));
    const du = by / det, dv = -ay / det;
    const dz1 = (view[i + 5] - view[i + 2]) * scale, dz2 = (view[i + 8] - view[i + 2]) * scale;
    for (let j = top; j <= bottom; j++) {
      let a = (left - x) * du - (j - y) * bx / det, h = (left - x) * dv + (j - y) * ax / det;
      for (let k = j * size + left, end = j * size + right; k <= end; k++, a += du, h += dv) {
        if (a < -1e-6 || h < -1e-6 || a + h > 1.000001) continue;
        const d = z + a * dz1 + h * dz2;
        if (d > depth[k]) depth[k] = d;
      }
    }
  }
}

// Reject discontinuities across silhouettes. A symmetric derivative also
// smooths out subpixel facets without blurring narrow incised grooves.
function slope(lo: number, hi: number) {
  if (Math.abs(lo) > 6) return Math.abs(hi) > 6 ? 0 : hi;
  if (Math.abs(hi) > 6) return lo;
  return (lo + hi) / 2;
}

function shade(depth: Float32Array, n: number, rgb: Buffer, offset: number, stride: number) {
  const rays = [3, -3, n * 3, -n * 3, n * 7 + 7, n * 7 - 7, -n * 7 + 7, -n * 7 - 7, 18, -18, 18 * n, -18 * n];
  for (let y = 0, i = 0; y < n; y++) {
    let p = offset + y * stride;
    for (let x = 0; x < n; x++, i++) {
      const z = depth[i];
      if (z === -Infinity) {
        const bg = (x === 0 || y === 0) ? 200 : 248 - Math.round(y * 15 / n);
        rgb[p++] = bg - 4; rgb[p++] = bg - 1; rgb[p++] = bg;
        continue;
      }
      const dx = slope(depth[i - 1] - z, z - depth[i + 1]);
      const dy = slope(z - depth[i - n], depth[i + n] - z);
      const normal = 1 / Math.sqrt(1 + dx * dx + dy * dy);
      const key = Math.max(0, (-0.51 * dx + 0.68 * dy + 0.52) * normal);
      const fill = Math.max(0, (0.87 * dx + 0.3 * dy + 0.39) * normal);
      const rim = Math.max(0, (0.78 * dx + 0.58 * dy - 0.23) * normal);
      const sheen = Math.max(0, (-0.29 * dx + 0.39 * dy + 0.87) * normal) ** 24;
      // Opposite depth pairs cancel a planar slope. Darken concave folds.
      let occlusion = 0;
      for (let q = 0; q < rays.length; q += 2) {
        const a = depth[i + rays[q]] - z, b = depth[i + rays[q + 1]] - z;
        const span = q < 4 ? 3 : q < 8 ? 10 : 18;
        if (a > -span * 2 && b > -span * 2) {
          occlusion += Math.max(0, Math.min(1, (a + b) * normal / span - 0.08));
        }
      }
      const light = (0.29 + 0.68 * key + 0.19 * fill + 0.60 * rim * rim) * (1 - 0.105 * occlusion);
      const glint = 38 * sheen + 26 * rim * rim;
      rgb[p++] = Math.min(255, 217 * light + 12 + glint);
      rgb[p++] = Math.min(255, 126 * light + 4 + glint);
      rgb[p++] = Math.min(255, 78 * light + 4 + glint);
    }
  }
}

/** Top row front, front-left. Bottom row right profile, elevated rear. */
export function renderMultiview(input: ParsedMesh | Buffer, size = 1024): Buffer {
  if (!Number.isInteger(size) || size % 2 || size < 256 || size > 2048) throw new Error('Invalid render size.');
  const mesh = Buffer.isBuffer(input) ? parseModelBuffer(input, 'sculpt.stl') : input;
  validateMesh(mesh);
  const n = size, stride = size * 3 + 1;
  const rgb = Buffer.alloc(size * stride); // first byte of each row is PNG filter 0
  const panel = Buffer.allocUnsafe(n * n * 3);
  const view = new Float32Array(mesh.positions.length), depth = new Float32Array(n * n);
  const cameras = [[0, 3], [-42, 14], [90, 4], [143, 34]];
  for (let i = 0; i < cameras.length; i++) {
    const [az, el] = cameras[i];
    rasterize(mesh.positions, view, depth, n, az * Math.PI / 180, el * Math.PI / 180);
    shade(depth, n, panel, 0, n * 3);
    // Four coverage samples per output pixel, including fine silhouettes.
    const offset = 1 + (i % 2) * size * 1.5 + (i >> 1) * size / 2 * stride;
    for (let y = 0; y < n; y += 2) {
      let dst = offset + y / 2 * stride;
      for (let src = y * n * 3, end = src + n * 3; src < end; src += 6) {
        for (let c = src; c < src + 3; c++) {
          rgb[dst++] = (panel[c] + panel[c + 3] + panel[c + n * 3] + panel[c + n * 3 + 3] + 2) >> 2;
        }
      }
    }
  }
  return png(size, rgb);
}
