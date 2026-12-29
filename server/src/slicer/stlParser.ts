import { TINA2_PLUS_SPECS, type MeshStats } from '../../../shared/types.js';
import {
  getMaxTrianglesLimit,
  MAX_COORD_MM,
  ModelValidationError,
} from './slicerErrors.js';

export interface ParsedMesh {
  /** Flat array of triangle vertices: [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...] in printer Z-up mm */
  positions: Float32Array;
  triangleCount: number;
}

export interface ParseModelOptions {
  maxTriangles?: number;
}

function assertValidCoord(value: number, context: string): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_COORD_MM) {
    throw new ModelValidationError(`${context} contains invalid or out-of-range vertex coordinates.`, 400);
  }
  return value;
}

export function validateMesh(mesh: ParsedMesh, maxTriangles = getMaxTrianglesLimit()): void {
  if (!mesh || !(mesh.positions instanceof Float32Array) || !Number.isInteger(mesh.triangleCount) || mesh.triangleCount <= 0) {
    throw new ModelValidationError('3D model contains no valid triangles.', 400);
  }
  if (mesh.triangleCount > maxTriangles) {
    throw new ModelValidationError(
      `Model has ${mesh.triangleCount.toLocaleString()} triangles, which exceeds the limit of ${maxTriangles.toLocaleString()}. Try simplifying the mesh first.`,
      413,
      'LIMIT_ERROR',
    );
  }
  const expectedLen = mesh.triangleCount * 9;
  if (mesh.positions.length < expectedLen) {
    throw new ModelValidationError('3D model vertex data is truncated.', 400);
  }
  for (let i = 0; i < expectedLen; i++) {
    const v = mesh.positions[i];
    if (!Number.isFinite(v) || Math.abs(v) > MAX_COORD_MM) {
      throw new ModelValidationError('3D model contains invalid or non-finite vertex coordinates.', 400);
    }
  }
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

export function parseBinaryStl(buf: Buffer, options: ParseModelOptions = {}): ParsedMesh {
  if (buf.length < 84) throw new ModelValidationError('STL file is too small to be valid.', 400);
  const limit = options.maxTriangles ?? getMaxTrianglesLimit();
  const triCount = buf.readUInt32LE(80);
  const maxTris = Math.min(triCount, Math.floor((buf.length - 84) / 50));
  if (maxTris <= 0) throw new ModelValidationError('STL file contains no triangles.', 400);
  if (maxTris > limit) {
    throw new ModelValidationError(
      `Model has ${maxTris.toLocaleString()} triangles, which exceeds the limit of ${limit.toLocaleString()}. Try simplifying the mesh first.`,
      413,
      'LIMIT_ERROR',
    );
  }
  const positions = new Float32Array(maxTris * 9);
  let off = 84;
  let out = 0;
  for (let i = 0; i < maxTris; i++) {
    // skip 12-byte normal; read 3 vertices (36 bytes); skip 2-byte attr
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 12), 'Binary STL');
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 16), 'Binary STL');
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 20), 'Binary STL');
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 24), 'Binary STL');
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 28), 'Binary STL');
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 32), 'Binary STL');
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 36), 'Binary STL');
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 40), 'Binary STL');
    positions[out++] = assertValidCoord(buf.readFloatLE(off + 44), 'Binary STL');
    off += 50;
  }
  return { positions, triangleCount: maxTris };
}

export function parseAsciiStl(text: string, options: ParseModelOptions = {}): ParsedMesh {
  const limit = options.maxTriangles ?? getMaxTrianglesLimit();
  const maxFloats = limit * 9;
  const verts: number[] = [];
  const re = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (verts.length + 3 > maxFloats) {
      throw new ModelValidationError(
        `Model exceeds the limit of ${limit.toLocaleString()} triangles. Try simplifying the mesh first.`,
        413,
        'LIMIT_ERROR',
      );
    }
    verts.push(
      assertValidCoord(Number(m[1]), 'ASCII STL'),
      assertValidCoord(Number(m[2]), 'ASCII STL'),
      assertValidCoord(Number(m[3]), 'ASCII STL'),
    );
  }
  const triCount = Math.floor(verts.length / 9);
  if (triCount === 0) throw new ModelValidationError('No triangles found in ASCII STL.', 400);
  return { positions: new Float32Array(verts.slice(0, triCount * 9)), triangleCount: triCount };
}

export function parseObj(text: string, options: ParseModelOptions = {}): ParsedMesh {
  const limit = options.maxTriangles ?? getMaxTrianglesLimit();
  const maxRawVerts = Math.max(limit * 3, 1_000);
  const rawVerts: Array<[number, number, number]> = [];
  const out: number[] = [];
  let triCount = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('v ')) {
      const p = line.split(/\s+/);
      if (p.length >= 4) {
        if (rawVerts.length >= maxRawVerts) {
          throw new ModelValidationError(
            `OBJ model has too many vertices (limit for ${limit.toLocaleString()} triangles). Try simplifying the mesh first.`,
            413,
            'LIMIT_ERROR',
          );
        }
        rawVerts.push([
          assertValidCoord(Number(p[1]), 'OBJ file'),
          assertValidCoord(Number(p[2]), 'OBJ file'),
          assertValidCoord(Number(p[3]), 'OBJ file'),
        ]);
      }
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
        triCount += 1;
        if (triCount > limit) {
          throw new ModelValidationError(
            `OBJ model exceeds the limit of ${limit.toLocaleString()} triangles. Try simplifying the mesh first.`,
            413,
            'LIMIT_ERROR',
          );
        }
        out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      }
    }
  }
  if (triCount === 0) throw new ModelValidationError('No faces found in OBJ file.', 400);
  return { positions: new Float32Array(out), triangleCount: triCount };
}

export function parseModelBuffer(buf: Buffer, filename = 'model.stl', options: ParseModelOptions = {}): ParsedMesh {
  if (!buf || buf.length === 0) {
    throw new ModelValidationError('3D model file is empty.', 400);
  }
  if (/\.obj$/i.test(filename)) {
    return parseObj(buf.toString('utf8'), options);
  }
  if (isBinaryStl(buf)) return parseBinaryStl(buf, options);
  return parseAsciiStl(buf.toString('utf8'), options);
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
  validateMesh(mesh);
  const out = cloneMesh(mesh);
  const p = out.positions;

  let b = getMeshBounds(out);
  const maxDim = Math.max(b.sizeX, b.sizeY, b.sizeZ);
  let scale = options.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1000) {
    throw new ModelValidationError(`Invalid mesh scale: ${scale}.`, 400);
  }
  const rotationZDeg = options.rotationZDeg ?? 0;
  if (!Number.isFinite(rotationZDeg)) {
    throw new ModelValidationError(`Invalid mesh rotation: ${rotationZDeg}.`, 400);
  }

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
  const rad = (rotationZDeg * Math.PI) / 180;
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
