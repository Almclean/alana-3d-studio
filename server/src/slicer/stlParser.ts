import { TINA2_PLUS_SPECS, type MeshStats } from '../../../shared/types.js';

export interface ParsedMesh {
  /** Flat array of triangle vertices: [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...] in printer Z-up mm */
  positions: Float32Array;
  triangleCount: number;
}

function isBinaryStl(buf: Buffer): boolean {
  if (buf.length < 84) return false;
  const triCount = buf.readUInt32LE(80);
  if (84 + triCount * 50 === buf.length) return true;
  // Some exporters have trailing bytes; check if start looks ASCII
  const head = buf.subarray(0, Math.min(256, buf.length)).toString('utf8');
  if (/^\s*solid\b/i.test(head) && /facet\s+normal/i.test(buf.subarray(0, Math.min(2048, buf.length)).toString('utf8'))) {
    return false;
  }
  return triCount > 0 && 84 + triCount * 50 <= buf.length;
}

export function parseBinaryStl(buf: Buffer): ParsedMesh {
  if (buf.length < 84) throw new Error('STL file is too small to be valid.');
  const triCount = buf.readUInt32LE(80);
  const maxTris = Math.min(triCount, Math.floor((buf.length - 84) / 50));
  const positions = new Float32Array(maxTris * 9);
  let off = 84;
  let out = 0;
  for (let i = 0; i < maxTris; i++) {
    // skip 12-byte normal; read 3 vertices (36 bytes); skip 2-byte attr
    positions[out++] = buf.readFloatLE(off + 12);
    positions[out++] = buf.readFloatLE(off + 16);
    positions[out++] = buf.readFloatLE(off + 20);
    positions[out++] = buf.readFloatLE(off + 24);
    positions[out++] = buf.readFloatLE(off + 28);
    positions[out++] = buf.readFloatLE(off + 32);
    positions[out++] = buf.readFloatLE(off + 36);
    positions[out++] = buf.readFloatLE(off + 40);
    positions[out++] = buf.readFloatLE(off + 44);
    off += 50;
  }
  return { positions, triangleCount: maxTris };
}

export function parseAsciiStl(text: string): ParsedMesh {
  const verts: number[] = [];
  const re = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    verts.push(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  const triCount = Math.floor(verts.length / 9);
  if (triCount === 0) throw new Error('No triangles found in ASCII STL.');
  return { positions: new Float32Array(verts.slice(0, triCount * 9)), triangleCount: triCount };
}

export function parseObj(text: string): ParsedMesh {
  const rawVerts: Array<[number, number, number]> = [];
  const out: number[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('v ')) {
      const p = line.split(/\s+/);
      if (p.length >= 4) rawVerts.push([Number(p[1]), Number(p[2]), Number(p[3])]);
    } else if (line.startsWith('f ')) {
      const parts = line.split(/\s+/).slice(1);
      const idxs = parts.map((token) => {
        const idx = parseInt(token.split('/')[0], 10);
        return idx < 0 ? rawVerts.length + idx : idx - 1;
      });
      for (let i = 1; i + 1 < idxs.length; i++) {
        const a = rawVerts[idxs[0]];
        const b = rawVerts[idxs[i]];
        const c = rawVerts[idxs[i + 1]];
        if (!a || !b || !c) continue;
        out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      }
    }
  }
  const triCount = Math.floor(out.length / 9);
  if (triCount === 0) throw new Error('No faces found in OBJ file.');
  return { positions: new Float32Array(out), triangleCount: triCount };
}

export function parseModelBuffer(buf: Buffer, filename = 'model.stl'): ParsedMesh {
  if (/\.obj$/i.test(filename)) {
    return parseObj(buf.toString('utf8'));
  }
  if (isBinaryStl(buf)) return parseBinaryStl(buf);
  return parseAsciiStl(buf.toString('utf8'));
}

export function cloneMesh(mesh: ParsedMesh): ParsedMesh {
  return { positions: new Float32Array(mesh.positions), triangleCount: mesh.triangleCount };
}

export function getMeshBounds(mesh: ParsedMesh) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, sizeX: 0, sizeY: 0, sizeZ: 0 };
  }
  return { minX, minY, minZ, maxX, maxY, maxZ, sizeX: maxX - minX, sizeY: maxY - minY, sizeZ: maxZ - minZ };
}

export function transformMesh(
  mesh: ParsedMesh,
  options: { scale?: number; rotationZDeg?: number; centerBed?: boolean; autoFitIfOversized?: boolean } = {},
): ParsedMesh {
  const out = cloneMesh(mesh);
  const p = out.positions;

  let b = getMeshBounds(out);
  const maxDim = Math.max(b.sizeX, b.sizeY, b.sizeZ);
  let scale = options.scale ?? 1;

  // Detect meter-scale imports (< 3 mm max dimension) or huge oversized models when requested
  if (options.autoFitIfOversized && maxDim > 0) {
    const safeX = TINA2_PLUS_SPECS.bedX - TINA2_PLUS_SPECS.safeMargin * 2;
    const safeY = TINA2_PLUS_SPECS.bedY - TINA2_PLUS_SPECS.safeMargin * 2;
    const safeZ = TINA2_PLUS_SPECS.bedZ - TINA2_PLUS_SPECS.safeMargin * 2;
    if (maxDim < 3) {
      scale *= 50 / maxDim;
    } else if (b.sizeX > safeX || b.sizeY > safeY || b.sizeZ > safeZ) {
      scale *= Math.min(safeX / b.sizeX, safeY / b.sizeY, safeZ / b.sizeZ);
    }
  }

  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const rad = ((options.rotationZDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  for (let i = 0; i < p.length; i += 3) {
    const rx = (p[i] - cx) * scale;
    const ry = (p[i + 1] - cy) * scale;
    const rz = (p[i + 2] - b.minZ) * scale;
    p[i] = rx * cos - ry * sin;
    p[i + 1] = rx * sin + ry * cos;
    p[i + 2] = rz;
  }

  if (options.centerBed !== false) {
    b = getMeshBounds(out);
    const dx = TINA2_PLUS_SPECS.bedX / 2 - (b.minX + b.maxX) / 2;
    const dy = TINA2_PLUS_SPECS.bedY / 2 - (b.minY + b.maxY) / 2;
    const dz = -b.minZ;
    for (let i = 0; i < p.length; i += 3) {
      p[i] += dx;
      p[i + 1] += dy;
      p[i + 2] += dz;
    }
  }

  return out;
}

export function computeMeshStats(mesh: ParsedMesh): MeshStats {
  const b = getMeshBounds(mesh);
  const p = mesh.positions;
  let signedVol = 0;
  let totalArea = 0;
  let overhangArea = 0;

  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], az = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
    const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz);
    const triArea = area2 * 0.5;
    totalArea += triArea;

    // Signed tetrahedron volume
    signedVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;

    const avgZ = (az + bz + cz) / 3 - b.minZ;
    if (area2 > 1e-6 && avgZ > 0.8 && nz / area2 < -0.64) {
      overhangArea += triArea;
    }
  }

  const fitsBed =
    b.sizeX <= TINA2_PLUS_SPECS.bedX - 0.5 &&
    b.sizeY <= TINA2_PLUS_SPECS.bedY - 0.5 &&
    b.sizeZ <= TINA2_PLUS_SPECS.bedZ - 0.5;

  return {
    triangleCount: mesh.triangleCount,
    dimensionsMm: {
      x: Number(b.sizeX.toFixed(1)),
      y: Number(b.sizeY.toFixed(1)),
      z: Number(b.sizeZ.toFixed(1)),
    },
    volumeCm3: Number((Math.abs(signedVol) / 1000).toFixed(2)),
    surfaceAreaCm2: Number((totalArea / 100).toFixed(1)),
    fitsBed,
    overhangPercent: totalArea > 0 ? Number(((overhangArea / totalArea) * 100).toFixed(1)) : 0,
  };
}

export function meshToBinaryStl(mesh: ParsedMesh): Buffer {
  const triCount = mesh.triangleCount;
  const buf = Buffer.alloc(84 + triCount * 50);
  buf.write('Alana 3D Studio - Entina Tina 2 Plus v3', 0, 'ascii');
  buf.writeUInt32LE(triCount, 80);
  const p = mesh.positions;
  let off = 84;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], az = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
    const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    buf.writeFloatLE(nx, off);
    buf.writeFloatLE(ny, off + 4);
    buf.writeFloatLE(nz, off + 8);
    buf.writeFloatLE(ax, off + 12);
    buf.writeFloatLE(ay, off + 16);
    buf.writeFloatLE(az, off + 20);
    buf.writeFloatLE(bx, off + 24);
    buf.writeFloatLE(by, off + 28);
    buf.writeFloatLE(bz, off + 32);
    buf.writeFloatLE(cx, off + 36);
    buf.writeFloatLE(cy, off + 40);
    buf.writeFloatLE(cz, off + 44);
    buf.writeUInt16LE(0, off + 48);
    off += 50;
  }
  return buf;
}
