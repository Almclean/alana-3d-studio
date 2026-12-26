import * as THREE from 'three';
import type { Font } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  TINA2_PLUS_SPECS,
  threeToPrinter,
  type Blueprint3D,
  type BlueprintPart,
  type Vec2,
  type Vec3,
} from './types.js';

const DEG2RAD = Math.PI / 180;

// Clean 5x7 pixel-block fallback font so text3d always builds even without a Font instance
const BLOCK_GLYPHS: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10011', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '01010', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ' ': ['000', '000', '000', '000', '000', '000', '000'],
};

function makeRoundedRectShape(w: number, d: number, r: number): THREE.Shape {
  const hw = Math.max(0.5, w / 2);
  const hd = Math.max(0.5, d / 2);
  const cr = Math.min(r, hw * 0.9, hd * 0.9);
  const s = new THREE.Shape();
  s.moveTo(-hw + cr, -hd);
  s.lineTo(hw - cr, -hd);
  s.quadraticCurveTo(hw, -hd, hw, -hd + cr);
  s.lineTo(hw, hd - cr);
  s.quadraticCurveTo(hw, hd, hw - cr, hd);
  s.lineTo(-hw + cr, hd);
  s.quadraticCurveTo(-hw, hd, -hw, hd - cr);
  s.lineTo(-hw, -hd + cr);
  s.quadraticCurveTo(-hw, -hd, -hw + cr, -hd);
  return s;
}

export function makeHeartShape(scale = 1): THREE.Shape {
  const s = new THREE.Shape();
  const k = scale / 16;
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const x = 16 * Math.pow(Math.sin(t), 3) * k;
    const y = (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * k;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  return s;
}

export function makeStarShape(outerR: number, innerR: number, points = 5): THREE.Shape {
  const s = new THREE.Shape();
  const n = Math.max(3, Math.min(16, Math.round(points)));
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / n - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  s.closePath();
  return s;
}

export function makeCloudShape(w: number, h: number): THREE.Shape {
  const s = new THREE.Shape();
  const pts: Vec2[] = [];
  const bumps = 8;
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const lobe = 1 + 0.14 * Math.abs(Math.sin(a * bumps * 0.5));
    pts.push([Math.cos(a) * (w / 2) * lobe, Math.sin(a) * (h / 2) * lobe]);
  }
  s.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
  s.closePath();
  return s;
}

function buildRoundedBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const bevel = Math.min(Math.max(0.2, r), Math.min(w, h, d) * 0.3);
  const innerH = Math.max(0.4, h - bevel * 2);
  const shape = makeRoundedRectShape(w - bevel * 2, d - bevel * 2, Math.max(0.2, r - bevel * 0.3));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: innerH,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: bevel,
    bevelThickness: bevel,
    curveSegments: 8,
  });
  // Extrude runs along +Z; rotate so extrusion is along +Y and center at origin
  geo.rotateX(-Math.PI / 2);
  geo.center();
  return geo;
}

function buildCrownRing(outerR: number, h: number, peaks: number, thickness: number): THREE.BufferGeometry {
  const innerR = Math.max(2, outerR - thickness);
  const segs = Math.max(48, peaks * 12);
  const positions: number[] = [];
  const pushTri = (a: Vec3, b: Vec3, c: Vec3) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };
  const pushQuad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => {
    pushTri(a, b, c);
    pushTri(a, c, d);
  };
  const topY = (angle: number) => {
    const wave = Math.pow(0.5 + 0.5 * Math.cos(angle * peaks), 1.6);
    return h * (0.48 + 0.52 * wave);
  };
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    const y0 = topY(a0), y1 = topY(a1);

    const bo0: Vec3 = [c0 * outerR, 0, s0 * outerR];
    const bo1: Vec3 = [c1 * outerR, 0, s1 * outerR];
    const bi0: Vec3 = [c0 * innerR, 0, s0 * innerR];
    const bi1: Vec3 = [c1 * innerR, 0, s1 * innerR];
    const to0: Vec3 = [c0 * outerR, y0, s0 * outerR];
    const to1: Vec3 = [c1 * outerR, y1, s1 * outerR];
    const ti0: Vec3 = [c0 * innerR, y0, s0 * innerR];
    const ti1: Vec3 = [c1 * innerR, y1, s1 * innerR];

    pushQuad(bo0, to0, to1, bo1); // outer
    pushQuad(bi1, ti1, ti0, bi0); // inner
    pushQuad(to0, ti0, ti1, to1); // top
    pushQuad(bo1, bi1, bi0, bo0); // bottom
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.translate(0, -h / 2, 0);
  geo.computeVertexNormals();
  return geo;
}

function buildTwistedCup(
  rBottom: number,
  rTop: number,
  height: number,
  wallThickness: number,
  bottomThickness: number,
  sides: number,
  twistDegrees: number,
): THREE.BufferGeometry {
  const nSides = Math.max(5, Math.min(24, Math.round(sides)));
  const levels = 24;
  const subSeg = 2; // smooth fluted ribs
  const totalPts = nSides * subSeg;
  const positions: number[] = [];

  const pushTri = (a: Vec3, b: Vec3, c: Vec3) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };
  const pushQuad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => {
    pushTri(a, b, c);
    pushTri(a, c, d);
  };

  const ringPoint = (levelIdx: number, segIdx: number, isInner: boolean): Vec3 => {
    const t = levelIdx / levels;
    const y = isInner ? bottomThickness + t * (height - bottomThickness) : t * height;
    const baseR = rBottom + (rTop - rBottom) * Math.sin(t * Math.PI * 0.72 + 0.15) * 0.35 + (rTop - rBottom) * t * 0.65;
    const twist = t * twistDegrees * DEG2RAD;
    const a = (segIdx / totalPts) * Math.PI * 2 + twist;
    const rib = Math.cos((segIdx / totalPts) * Math.PI * 2 * nSides) * (isInner ? 0.6 : 1.8);
    const r = Math.max(3, baseR + rib - (isInner ? wallThickness : 0));
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };

  for (let l = 0; l < levels; l++) {
    for (let s = 0; s < totalPts; s++) {
      const sNext = (s + 1) % totalPts;
      // Outer wall (outward normal)
      pushQuad(ringPoint(l, s, false), ringPoint(l + 1, s, false), ringPoint(l + 1, sNext, false), ringPoint(l, sNext, false));
      // Inner wall (inward normal)
      pushQuad(ringPoint(l, sNext, true), ringPoint(l + 1, sNext, true), ringPoint(l + 1, s, true), ringPoint(l, s, true));
    }
  }
  const cBot: Vec3 = [0, 0, 0];
  const cIn: Vec3 = [0, bottomThickness, 0];
  for (let s = 0; s < totalPts; s++) {
    const sNext = (s + 1) % totalPts;
    // Top rim
    pushQuad(ringPoint(levels, s, false), ringPoint(levels, s, true), ringPoint(levels, sNext, true), ringPoint(levels, sNext, false));
    // Outer bottom cap (downward -Y normal)
    pushTri(cBot, ringPoint(0, s, false), ringPoint(0, sNext, false));
    // Inner floor (upward +Y normal)
    pushTri(cIn, ringPoint(0, sNext, true), ringPoint(0, s, true));
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.translate(0, -height / 2, 0);
  geo.computeVertexNormals();
  return geo;
}

function buildFallbackText3d(text: string, fontSize: number, depth: number): THREE.BufferGeometry {
  const clean = (text || 'ALANA').toUpperCase().slice(0, 14);
  const pixel = Math.max(0.8, fontSize / 7);
  const gap = pixel * 1.2;
  const parts: THREE.BufferGeometry[] = [];
  let cursorX = 0;

  for (const ch of clean) {
    const glyph = BLOCK_GLYPHS[ch] ?? BLOCK_GLYPHS[' '];
    const cols = glyph[0].length;
    for (let r = 0; r < glyph.length; r++) {
      for (let c = 0; c < cols; c++) {
        if (glyph[r][c] === '1') {
          const box = new THREE.BoxGeometry(pixel * 1.04, depth, pixel * 1.04);
          box.translate(cursorX + c * pixel, depth / 2, (r - 3) * pixel);
          parts.push(normalizePartGeometry(box));
        }
      }
    }
    cursorX += cols * pixel + gap;
  }

  if (parts.length === 0) {
    return normalizePartGeometry(new THREE.BoxGeometry(fontSize, depth, fontSize * 0.5));
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('Failed to merge fallback text geometry');
  merged.center();
  return merged;
}

function buildText3dPart(part: BlueprintPart, font?: Font): THREE.BufferGeometry {
  const text = (part.text || 'ALANA').trim().slice(0, 18) || 'ALANA';
  const fontSize = Math.max(4, Math.min(30, part.fontSize ?? 11));
  const depth = Math.max(1.0, Math.min(18, part.depth ?? 3.0));

  if (font) {
    const geo = new TextGeometry(text, {
      font,
      size: fontSize,
      depth,
      curveSegments: 6,
      bevelEnabled: true,
      bevelThickness: Math.min(0.4, depth * 0.15),
      bevelSize: Math.min(0.25, fontSize * 0.025),
      bevelSegments: 2,
    });
    // TextGeometry sits in XY plane extruded +Z; lay flat face-up on build plate (+Y up)
    geo.rotateX(-Math.PI / 2);
    geo.center();
    return geo;
  }
  return buildFallbackText3d(text, fontSize, depth);
}

function buildVoxelGridGeometry(voxels: Vec3[], voxelSize: number): THREE.BufferGeometry {
  const s = Math.max(2, Math.min(15, voxelSize));
  const seen = new Set<string>();
  const unique: Vec3[] = [];
  for (const v of voxels) {
    const vx = Math.round(v[0]);
    const vy = Math.max(0, Math.round(v[1]));
    const vz = Math.round(v[2]);
    const k = `${vx},${vy},${vz}`;
    if (!seen.has(k)) {
      seen.add(k);
      unique.push([vx, vy, vz]);
    }
  }
  if (unique.length === 0) {
    return normalizePartGeometry(new THREE.BoxGeometry(s, s, s));
  }

  // Only emit exposed faces for ultra-clean watertight manifold meshes
  const positions: number[] = [];
  const pushFace = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    positions.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  };
  const h = s / 2;
  for (const [gx, gy, gz] of unique) {
    const cx = gx * s;
    const cy = gy * s + h;
    const cz = gz * s;
    const x0 = cx - h, x1 = cx + h;
    const y0 = cy - h, y1 = cy + h;
    const z0 = cz - h, z1 = cz + h;
    if (!seen.has(`${gx + 1},${gy},${gz}`)) pushFace([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
    if (!seen.has(`${gx - 1},${gy},${gz}`)) pushFace([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
    if (!seen.has(`${gx},${gy + 1},${gz}`)) pushFace([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
    if (!seen.has(`${gx},${gy - 1},${gz}`)) pushFace([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
    if (!seen.has(`${gx},${gy},${gz + 1}`)) pushFace([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    if (!seen.has(`${gx},${gy},${gz - 1}`)) pushFace([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function normalizePartGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo.clone();
  if (geo !== nonIdx) geo.dispose();
  // Strip unused attributes (uv, tangent, color) so mergeGeometries never fails
  for (const attr of Object.keys(nonIdx.attributes)) {
    if (attr !== 'position') nonIdx.deleteAttribute(attr);
  }
  nonIdx.computeVertexNormals();
  return nonIdx;
}

function buildExtrudedShapePart(shape: THREE.Shape, depth: number, bevel: boolean): THREE.BufferGeometry {
  const bSize = bevel ? Math.min(0.6, depth * 0.14) : 0;
  const innerDepth = Math.max(0.5, depth - bSize * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: innerDepth,
    bevelEnabled: bevel,
    bevelSegments: bevel ? 2 : 0,
    steps: 1,
    bevelSize: bSize,
    bevelThickness: bSize,
    curveSegments: 14,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  return geo;
}

function compilePart(part: BlueprintPart, font?: Font): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry;
  switch (part.type) {
    case 'box': {
      const [w, h, d] = part.size ?? [12, 12, 12];
      geo = new THREE.BoxGeometry(Math.max(0.8, w), Math.max(0.8, h), Math.max(0.8, d));
      break;
    }
    case 'roundedBox': {
      const [w, h, d] = part.size ?? [20, 6, 16];
      geo = buildRoundedBox(Math.max(1, w), Math.max(1, h), Math.max(1, d), part.radius ?? 2.2);
      break;
    }
    case 'cylinder': {
      const rTop = part.radiusTop ?? part.radius ?? 8;
      const rBot = part.radiusBottom ?? part.radius ?? 8;
      const h = part.height ?? 16;
      geo = new THREE.CylinderGeometry(Math.max(0.4, rTop), Math.max(0.4, rBot), Math.max(0.8, h), part.radialSegments ?? 24);
      break;
    }
    case 'cone': {
      const r = part.radiusBottom ?? part.radius ?? 8;
      const h = part.height ?? 18;
      geo = new THREE.ConeGeometry(Math.max(0.6, r), Math.max(1, h), part.radialSegments ?? 24);
      break;
    }
    case 'sphere': {
      const r = part.radius ?? 10;
      geo = new THREE.SphereGeometry(Math.max(0.8, r), part.radialSegments ?? 22, 16);
      break;
    }
    case 'torus': {
      const r = part.radius ?? 6;
      const tube = part.tube ?? 1.8;
      geo = new THREE.TorusGeometry(Math.max(1, r), Math.max(0.6, tube), 14, 28, part.arc ?? Math.PI * 2);
      break;
    }
    case 'prism': {
      const r = part.radius ?? 10;
      const h = part.height ?? 14;
      geo = new THREE.CylinderGeometry(r, r, h, Math.max(3, Math.round(part.radialSegments ?? 6)));
      break;
    }
    case 'heart': {
      const s = part.radius ?? part.outerRadius ?? 12;
      geo = buildExtrudedShapePart(makeHeartShape(s), part.depth ?? 6, part.bevel ?? true);
      break;
    }
    case 'star': {
      const outer = part.outerRadius ?? part.radius ?? 12;
      const inner = part.innerRadius ?? outer * 0.46;
      geo = buildExtrudedShapePart(makeStarShape(outer, inner, part.points ?? 5), part.depth ?? 6, part.bevel ?? true);
      break;
    }
    case 'cloud': {
      const [w, , d] = part.size ?? [50, 5, 24];
      geo = buildExtrudedShapePart(makeCloudShape(w, d), part.depth ?? 4.5, part.bevel ?? true);
      break;
    }
    case 'crownRing': {
      geo = buildCrownRing(part.outerRadius ?? part.radius ?? 22, part.height ?? 20, part.points ?? 6, part.wallThickness ?? 3.5);
      break;
    }
    case 'twistedCup': {
      geo = buildTwistedCup(
        part.radiusBottom ?? 22,
        part.radiusTop ?? 27,
        part.height ?? 62,
        part.wallThickness ?? 3.0,
        part.bottomThickness ?? 3.2,
        part.radialSegments ?? 10,
        part.twistDegrees ?? 75,
      );
      break;
    }
    case 'extrudePolygon': {
      const poly = part.polygon ?? [[-10, -10], [10, -10], [10, 10], [-10, 10]];
      const shape = new THREE.Shape();
      shape.moveTo(poly[0][0], poly[0][1]);
      for (let i = 1; i < poly.length; i++) shape.lineTo(poly[i][0], poly[i][1]);
      shape.closePath();
      if (part.holes) {
        for (const holePts of part.holes) {
          if (holePts.length < 3) continue;
          const path = new THREE.Path();
          path.moveTo(holePts[0][0], holePts[0][1]);
          for (let i = 1; i < holePts.length; i++) path.lineTo(holePts[i][0], holePts[i][1]);
          path.closePath();
          shape.holes.push(path);
        }
      }
      geo = buildExtrudedShapePart(shape, part.depth ?? 4, part.bevel ?? false);
      break;
    }
    case 'text3d': {
      geo = buildText3dPart(part, font);
      break;
    }
    case 'voxelGrid': {
      geo = buildVoxelGridGeometry(part.voxels ?? [[0, 0, 0]], part.voxelSize ?? 5);
      break;
    }
    default: {
      geo = new THREE.BoxGeometry(10, 10, 10);
    }
  }

  const normalized = normalizePartGeometry(geo);
  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3(...(part.position ?? [0, 0, 0]));
  const euler = new THREE.Euler(
    (part.rotation?.[0] ?? 0) * DEG2RAD,
    (part.rotation?.[1] ?? 0) * DEG2RAD,
    (part.rotation?.[2] ?? 0) * DEG2RAD,
    'XYZ',
  );
  const quat = new THREE.Quaternion().setFromEuler(euler);
  const scl = new THREE.Vector3(...(part.scale ?? [1, 1, 1]));
  mat.compose(pos, quat, scl);
  normalized.applyMatrix4(mat);
  normalized.computeVertexNormals();
  return normalized;
}

export function compileBlueprintToGeometry(blueprint: Blueprint3D, font?: Font): THREE.BufferGeometry {
  const parts = blueprint.parts.length > 0 ? blueprint.parts : [{ type: 'star' as const, outerRadius: 18, depth: 8, position: [0, 4, 0] as Vec3 }];
  const compiled: THREE.BufferGeometry[] = [];
  for (const part of parts) {
    compiled.push(compilePart(part, font));
  }

  // Ground to Y=0 first to check whether autoBase plinth is helpful
  let merged = mergeGeometries(compiled, false);
  for (const g of compiled) g.dispose();
  if (!merged) throw new Error('Failed to merge blueprint geometries');

  merged.computeBoundingBox();
  const bb = merged.boundingBox!;
  const cx = (bb.min.x + bb.max.x) / 2;
  const cz = (bb.min.z + bb.max.z) / 2;
  merged.translate(-cx, -bb.min.y, -cz);

  // Add a printable chamfered plinth when autoBase is explicitly requested
  if (blueprint.autoBase) {
    merged.computeBoundingBox();
    const b2 = merged.boundingBox!;
    const footR = Math.max(12, Math.min(34, Math.max(b2.max.x - b2.min.x, b2.max.z - b2.min.z) * 0.44));
    const baseH = 2.6;
    const base = normalizePartGeometry(new THREE.CylinderGeometry(footR - 0.8, footR, baseH, 32));
    base.translate(0, baseH / 2, 0);
    merged.translate(0, baseH - 0.4, 0);
    const withBase = mergeGeometries([base, merged], false);
    base.dispose();
    merged.dispose();
    if (!withBase) throw new Error('Failed to attach plinth base');
    merged = withBase;
  }

  // Clamp into safe Tina 2 Plus v3 build envelope (96 x 96 x 106 mm)
  merged.computeBoundingBox();
  const fbb = merged.boundingBox!;
  const sizeX = fbb.max.x - fbb.min.x;
  const sizeY = fbb.max.y - fbb.min.y;
  const sizeZ = fbb.max.z - fbb.min.z;
  const safeX = TINA2_PLUS_SPECS.bedX - TINA2_PLUS_SPECS.safeMargin * 2;
  const safeY = TINA2_PLUS_SPECS.bedZ - TINA2_PLUS_SPECS.safeMargin * 2;
  const safeZ = TINA2_PLUS_SPECS.bedY - TINA2_PLUS_SPECS.safeMargin * 2;

  const fitRatio = Math.min(
    sizeX > safeX ? safeX / sizeX : 1,
    sizeY > safeY ? safeY / sizeY : 1,
    sizeZ > safeZ ? safeZ / sizeZ : 1,
  );
  if (fitRatio < 0.999) {
    merged.scale(fitRatio, fitRatio, fitRatio);
  }

  merged.computeBoundingBox();
  const finalBb = merged.boundingBox!;
  merged.translate(
    -(finalBb.min.x + finalBb.max.x) / 2,
    -finalBb.min.y,
    -(finalBb.min.z + finalBb.max.z) / 2,
  );
  merged.computeVertexNormals();
  return merged;
}

/**
 * Serializes a Three.js Y-up BufferGeometry to a valid Z-up Binary STL Buffer/Uint8Array
 * in Entina Tina 2 Plus v3 printer coordinates (X: 0..100, Y: 0..110, Z: 0..100).
 */
export function geometryToBinaryStl(geometry: THREE.BufferGeometry): Uint8Array {
  const nonIdx = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos = nonIdx.getAttribute('position');
  const triCount = Math.floor(pos.count / 3);
  const byteLen = 84 + triCount * 50;
  const buffer = new ArrayBuffer(byteLen);
  const view = new DataView(buffer);

  // 80-byte ASCII header
  const header = 'Alana 3D Studio - Entina Tina 2 Plus v3 (Z-up mm)';
  for (let i = 0; i < Math.min(80, header.length); i++) {
    view.setUint8(i, header.charCodeAt(i));
  }
  view.setUint32(80, triCount, true);

  let offset = 84;
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const p0 = threeToPrinter(pos.getX(i0), pos.getY(i0), pos.getZ(i0));
    const p1 = threeToPrinter(pos.getX(i0 + 1), pos.getY(i0 + 1), pos.getZ(i0 + 1));
    const p2 = threeToPrinter(pos.getX(i0 + 2), pos.getY(i0 + 2), pos.getZ(i0 + 2));

    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;

    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);
    view.setFloat32(offset + 12, p0[0], true);
    view.setFloat32(offset + 16, p0[1], true);
    view.setFloat32(offset + 20, p0[2], true);
    view.setFloat32(offset + 24, p1[0], true);
    view.setFloat32(offset + 28, p1[1], true);
    view.setFloat32(offset + 32, p1[2], true);
    view.setFloat32(offset + 36, p2[0], true);
    view.setFloat32(offset + 40, p2[1], true);
    view.setFloat32(offset + 44, p2[2], true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  if (nonIdx !== geometry) nonIdx.dispose();
  return new Uint8Array(buffer);
}

/**
 * Generates a Blueprint3D from a DoodleModel (canvas polylines normalized 0..100).
 */
export function buildDoodleBlueprint(
  strokes: Array<{ points: Vec2[]; width: number }>,
  mode: 'relief' | 'cutter' | 'charm',
  heightMm = 4.5,
  title = 'My Doodle',
): Blueprint3D {
  const parts: BlueprintPart[] = [];
  const scale = 0.72; // maps 0..100 -> -36..+36 mm (72 mm max width)

  // Base plate for relief & charm modes
  if (mode === 'relief' || mode === 'charm') {
    parts.push({
      name: 'plate',
      type: 'roundedBox',
      size: [74, 2.8, 74],
      radius: 8,
      position: [0, 1.4, 0],
    });
    if (mode === 'charm') {
      parts.push({
        name: 'keychain_loop',
        type: 'torus',
        radius: 5.5,
        tube: 2.0,
        rotation: [90, 0, 0],
        position: [0, 2.0, -40],
      });
    }
  }

  const wallH = mode === 'cutter' ? Math.max(10, heightMm * 2.4) : Math.max(2.2, heightMm);
  const yBase = mode === 'cutter' ? 0 : 2.4;

  for (const stroke of strokes) {
    if (!stroke.points || stroke.points.length === 0) continue;
    const thickness = mode === 'cutter' ? 1.8 : Math.max(2.2, Math.min(8, stroke.width * 0.55));
    for (let i = 0; i < stroke.points.length; i++) {
      const [px, py] = stroke.points[i];
      const wx = (px - 50) * scale;
      const wz = (py - 50) * scale;
      parts.push({
        type: 'cylinder',
        radius: thickness / 2,
        height: wallH,
        radialSegments: 10,
        position: [wx, yBase + wallH / 2, wz],
      });
      if (i > 0) {
        const [ppx, ppy] = stroke.points[i - 1];
        const pwx = (ppx - 50) * scale;
        const pwz = (ppy - 50) * scale;
        const dx = wx - pwx;
        const dz = wz - pwz;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.3) {
          parts.push({
            type: 'box',
            size: [dist, wallH, thickness],
            rotation: [0, -Math.atan2(dz, dx) * (180 / Math.PI), 0],
            position: [(wx + pwx) / 2, yBase + wallH / 2, (wz + pwz) / 2],
          });
        }
      }
    }
  }

  if (mode === 'cutter') {
    // Add thin outer flange rim at the bottom for easy pressing
    parts.push({
      type: 'roundedBox',
      size: [76, 2.0, 76],
      radius: 10,
      position: [0, 1.0, 0],
    });
  }

  return {
    title,
    description: `Custom ${mode} creation from Alana's Doodle Pad`,
    category: 'doodle',
    suggestedColor: mode === 'cutter' ? '#10B981' : '#EC4899',
    parts,
  };
}

/**
 * Generates a Blueprint3D for a customizable nameplate or keychain.
 */
export function buildNameplateBlueprint(opts: {
  text: string;
  shape: 'pill' | 'cloud' | 'heart' | 'star' | 'tag' | 'crown';
  fontName: 'helvetiker_bold' | 'gentilis_bold' | 'optimer_bold';
  width: number;
  thickness: number;
  textHeight: number;
  keychainLoop: boolean;
  charm: 'none' | 'star' | 'heart' | 'crown';
}): Blueprint3D {
  const cleanText = (opts.text || 'ALANA').trim().toUpperCase().slice(0, 12) || 'ALANA';
  const w = Math.max(40, Math.min(92, opts.width));
  const d = opts.shape === 'heart' || opts.shape === 'star' ? w * 0.85 : Math.max(20, Math.min(46, w * 0.36));
  const baseH = Math.max(2.4, Math.min(8, opts.thickness));
  const textH = Math.max(1.8, Math.min(6, opts.textHeight));

  const parts: BlueprintPart[] = [];
  if (opts.shape === 'pill' || opts.shape === 'tag') {
    parts.push({
      name: 'base',
      type: 'roundedBox',
      size: [w, baseH, d],
      radius: opts.shape === 'pill' ? d / 2 - 0.5 : 4,
      position: [0, baseH / 2, 0],
    });
  } else if (opts.shape === 'cloud') {
    parts.push({ name: 'base', type: 'cloud', size: [w, baseH, d * 1.15], depth: baseH, position: [0, baseH / 2, 0] });
  } else if (opts.shape === 'heart') {
    parts.push({ name: 'base', type: 'heart', radius: w * 0.48, depth: baseH, position: [0, baseH / 2, 0] });
  } else if (opts.shape === 'star') {
    parts.push({ name: 'base', type: 'star', outerRadius: w * 0.48, innerRadius: w * 0.28, depth: baseH, points: 5, position: [0, baseH / 2, 0] });
  } else if (opts.shape === 'crown') {
    parts.push({ name: 'base', type: 'roundedBox', size: [w, baseH, d], radius: 4, position: [0, baseH / 2, 2] });
    for (let i = -2; i <= 2; i++) {
      parts.push({
        type: 'cone',
        radiusBottom: w * 0.085,
        height: 9,
        radialSegments: 4,
        rotation: [-90, 0, 0],
        position: [i * (w * 0.17), baseH / 2, -d / 2 - 1],
      });
    }
  }

  const fontSize = Math.min(13, (w * 0.68) / Math.max(3, cleanText.length * 0.72));
  parts.push({
    name: 'label',
    type: 'text3d',
    text: cleanText,
    fontName: opts.fontName,
    fontSize,
    depth: textH + 0.6,
    position: [opts.charm !== 'none' ? 5 : 0, baseH + textH / 2 - 0.3, opts.shape === 'heart' ? -2 : 0],
  });

  if (opts.charm === 'star') {
    parts.push({
      type: 'star',
      outerRadius: d * 0.27,
      innerRadius: d * 0.13,
      depth: textH + 0.6,
      position: [-w * 0.32, baseH + textH / 2 - 0.3, 0],
    });
  } else if (opts.charm === 'heart') {
    parts.push({
      type: 'heart',
      radius: d * 0.24,
      depth: textH + 0.6,
      position: [-w * 0.32, baseH + textH / 2 - 0.3, 0],
    });
  } else if (opts.charm === 'crown') {
    parts.push({
      type: 'cylinder',
      radiusBottom: d * 0.18,
      radiusTop: d * 0.22,
      height: textH + 0.6,
      radialSegments: 5,
      position: [-w * 0.32, baseH + textH / 2 - 0.3, 0],
    });
  }

  if (opts.keychainLoop) {
    parts.push({
      name: 'loop',
      type: 'torus',
      radius: 5.5,
      tube: 2.0,
      rotation: [90, 0, 0],
      position: [-w / 2 - 2.5, baseH / 2, 0],
    });
  }

  return {
    title: `${cleanText} ${opts.keychainLoop ? 'Keychain' : 'Nameplate'}`,
    description: `Personalized 3D ${opts.shape} ${opts.keychainLoop ? 'keychain' : 'nameplate'} for ${cleanText}`,
    category: 'keychain',
    suggestedColor: '#FF5A5F',
    parts,
  };
}
