import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TINA2_PLUS_SPECS, printerToThree, type MeshStats } from '@shared/types';

/**
 * Converts a Z-up STL/OBJ BufferGeometry into Three.js Y-up build-plate coordinates
 * centered on X=0, Z=0 and resting at Y=0.
 */
export function normalizeImportedGeometry(raw: THREE.BufferGeometry, autoFit = true): THREE.BufferGeometry {
  const nonIdx = raw.index ? raw.toNonIndexed() : raw.clone();
  for (const attr of Object.keys(nonIdx.attributes)) {
    if (attr !== 'position') nonIdx.deleteAttribute(attr);
  }
  const pos = nonIdx.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const [tx, ty, tz] = printerToThree(pos.getX(i), pos.getY(i), pos.getZ(i));
    pos.setXYZ(i, tx, ty, tz);
  }
  pos.needsUpdate = true;

  nonIdx.computeBoundingBox();
  const bb = nonIdx.boundingBox!;
  const sx = bb.max.x - bb.min.x;
  const sy = bb.max.y - bb.min.y;
  const sz = bb.max.z - bb.min.z;
  const maxDim = Math.max(sx, sy, sz);

  if (autoFit && maxDim > 0) {
    const safeX = TINA2_PLUS_SPECS.bedX - TINA2_PLUS_SPECS.safeMargin * 2;
    const safeY = TINA2_PLUS_SPECS.bedZ - TINA2_PLUS_SPECS.safeMargin * 2;
    const safeZ = TINA2_PLUS_SPECS.bedY - TINA2_PLUS_SPECS.safeMargin * 2;
    if (maxDim < 3) {
      const f = 50 / maxDim;
      nonIdx.scale(f, f, f);
    } else if (sx > safeX || sy > safeY || sz > safeZ) {
      const f = Math.min(safeX / sx, safeY / sy, safeZ / sz);
      nonIdx.scale(f, f, f);
    }
  }

  nonIdx.computeBoundingBox();
  const b2 = nonIdx.boundingBox!;
  nonIdx.translate(
    -(b2.min.x + b2.max.x) / 2,
    -b2.min.y,
    -(b2.min.z + b2.max.z) / 2,
  );
  nonIdx.computeVertexNormals();
  return nonIdx;
}

export function parseModelFileToGeometry(buffer: ArrayBuffer, filename: string): THREE.BufferGeometry {
  if (/\.obj$/i.test(filename)) {
    const text = new TextDecoder().decode(buffer);
    const group = new OBJLoader().parse(text);
    const geos: THREE.BufferGeometry[] = [];
    group.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        for (const attr of Object.keys(g.attributes)) {
          if (attr !== 'position') g.deleteAttribute(attr);
        }
        g.applyMatrix4(mesh.matrixWorld);
        geos.push(g);
      }
    });
    if (geos.length === 0) throw new Error('No 3D shapes found inside this OBJ file.');
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) throw new Error('Could not combine OBJ meshes.');
    return normalizeImportedGeometry(merged, true);
  }
  const raw = new STLLoader().parse(buffer);
  const out = normalizeImportedGeometry(raw, true);
  raw.dispose();
  return out;
}

export function computeGeometryStats(geometry: THREE.BufferGeometry, scale = 1, rotationZ = 0): MeshStats {
  const pos = geometry.getAttribute('position');
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox!;
  // Studio turns are quarter turns. The worker provides exact final dimensions.
  const turned = rotationZ % 180 !== 0;
  const sx = (turned ? bb.max.z - bb.min.z : bb.max.x - bb.min.x) * scale;
  const sy = (bb.max.y - bb.min.y) * scale;
  const sz = (turned ? bb.max.x - bb.min.x : bb.max.z - bb.min.z) * scale;

  let vol = 0;
  let totalArea = 0;
  let overhangArea = 0;
  const triCount = Math.floor(pos.count / 3);
  const minY = bb.min.y;

  for (let t = 0; t < triCount; t++) {
    const i = t * 3;
    const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
    const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
    const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz);
    const area = area2 * 0.5;
    totalArea += area;
    vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    const avgY = (ay + by + cy) / 3 - minY;
    if (area2 > 1e-6 && avgY > 0.8 && ny / area2 < -0.64) overhangArea += area;
  }

  const fitsBed =
    sx <= TINA2_PLUS_SPECS.bedX - 0.5 &&
    sz <= TINA2_PLUS_SPECS.bedY - 0.5 &&
    sy <= TINA2_PLUS_SPECS.bedZ - 0.5;

  return {
    triangleCount: triCount,
    dimensionsMm: {
      x: Number(sx.toFixed(1)),
      y: Number(sz.toFixed(1)), // Y_printer = Z_three depth
      z: Number(sy.toFixed(1)), // Z_printer = Y_three height
    },
    volumeCm3: Number(((Math.abs(vol) * Math.pow(scale, 3)) / 1000).toFixed(2)),
    surfaceAreaCm2: Number(((totalArea * Math.pow(scale, 2)) / 100).toFixed(1)),
    fitsBed,
    overhangPercent: totalArea > 0 ? Number(((overhangArea / totalArea) * 100).toFixed(1)) : 0,
  };
}
