import {
  Clipper,
  Clipper64,
  ClipType,
  EndType,
  FillRule,
  JoinType,
  Point64,
  type Path64,
  type Paths64,
} from 'clipper2-js';
import {
  TINA2_PLUS_SPECS,
  type LayerPreviewData,
  type LayerPreviewLayer,
  type SliceSettings,
} from '../../../shared/types.js';
import { MATERIALS } from '../../../shared/presets.js';
import { buildEndGcode, buildGcodeHeader, buildStartGcode } from '../config/tina2PlusProfile.js';
import { computeMeshStats, getMeshBounds, type ParsedMesh } from './stlParser.js';

const SCALE = 1000; // mm -> microns (integer precision for Clipper2)
const FILAMENT_AREA_MM2 = Math.PI * Math.pow(TINA2_PLUS_SPECS.filamentDiameter / 2, 2);

interface Pt2 {
  x: number;
  y: number;
}

interface Seg2 {
  a: Pt2;
  b: Pt2;
  used: boolean;
}

function quantizeKey(x: number, y: number): string {
  return `${Math.round(x * 200)},${Math.round(y * 200)}`;
}

function sliceTrianglesAtZ(positions: Float32Array, triIndices: number[], zPlane: number): Paths64 {
  const segs: Seg2[] = [];
  const z = zPlane + 1.3e-5; // tiny jitter avoids exact vertex-on-plane degeneracy

  for (const ti of triIndices) {
    const i = ti * 9;
    const x0 = positions[i], y0 = positions[i + 1], z0 = positions[i + 2];
    const x1 = positions[i + 3], y1 = positions[i + 4], z1 = positions[i + 5];
    const x2 = positions[i + 6], y2 = positions[i + 7], z2 = positions[i + 8];

    const a0 = z0 > z, a1 = z1 > z, a2 = z2 > z;
    const sum = (a0 ? 1 : 0) + (a1 ? 1 : 0) + (a2 ? 1 : 0);
    if (sum === 0 || sum === 3) continue;

    // Collect intersections in consistent CCW winding orientation using triangle normal
    const pts: Pt2[] = [];
    const edges: Array<[number, number, number, number, number, number, boolean, boolean]> = [
      [x0, y0, z0, x1, y1, z1, a0, a1],
      [x1, y1, z1, x2, y2, z2, a1, a2],
      [x2, y2, z2, x0, y0, z0, a2, a0],
    ];
    for (const [ex0, ey0, ez0, ex1, ey1, ez1, ea0, ea1] of edges) {
      if (ea0 === ea1) continue;
      const t = (z - ez0) / (ez1 - ez0);
      pts.push({ x: ex0 + (ex1 - ex0) * t, y: ey0 + (ey1 - ey0) * t });
    }
    if (pts.length !== 2) continue;
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    if (dx * dx + dy * dy < 1e-8) continue;

    // Direct segment so solid interior lies on the LEFT of a->b
    const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
    const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    // Cross(up x n) = (0,0,1) x (nx,ny,0) = (-ny, nx)
    const dirDot = (-ny) * dx + nx * dy;
    if (dirDot >= 0) {
      segs.push({ a: pts[0], b: pts[1], used: false });
    } else {
      segs.push({ a: pts[1], b: pts[0], used: false });
    }
  }

  if (segs.length === 0) return [];

  // Hash-stitch directed segments into closed loops
  const startMap = new Map<string, number[]>();
  const addToMap = (key: string, idx: number) => {
    const arr = startMap.get(key);
    if (arr) arr.push(idx);
    else startMap.set(key, [idx]);
  };
  for (let i = 0; i < segs.length; i++) {
    addToMap(quantizeKey(segs[i].a.x, segs[i].a.y), i);
  }

  const rawPaths: Paths64 = [];
  for (let i = 0; i < segs.length; i++) {
    if (segs[i].used) continue;
    const loop: Point64[] = [];
    let curIdx = i;
    const startX = segs[i].a.x;
    const startY = segs[i].a.y;
    let safety = 0;

    while (curIdx !== -1 && !segs[curIdx].used && safety++ < segs.length + 4) {
      const s = segs[curIdx];
      s.used = true;
      loop.push(new Point64(Math.round(s.a.x * SCALE), Math.round(s.a.y * SCALE)));

      const endDx = s.b.x - startX;
      const endDy = s.b.y - startY;
      if (loop.length >= 3 && endDx * endDx + endDy * endDy < 0.002) {
        break;
      }

      const candidates = startMap.get(quantizeKey(s.b.x, s.b.y));
      let nextIdx = -1;
      if (candidates) {
        for (const c of candidates) {
          if (!segs[c].used) {
            nextIdx = c;
            break;
          }
        }
      }
      curIdx = nextIdx;
    }

    if (loop.length >= 3) {
      rawPaths.push(loop);
    }
  }

  if (rawPaths.length === 0) return [];

  // Union with NonZero cleanly fuses overlapping sub-meshes (crucial for Blueprint3D!)
  try {
    const simplified = Clipper.simplifyPaths(rawPaths, 12, true);
    const unioned = Clipper.Union(simplified, [], FillRule.NonZero);
    return unioned.filter((p) => p.length >= 3 && Math.abs(Clipper.area(p)) > SCALE * SCALE * 0.08);
  } catch {
    return Clipper.Union(rawPaths, [], FillRule.EvenOdd).filter((p) => p.length >= 3);
  }
}

function generateHatchLines(region: Paths64, spacingMm: number, angleDeg: number): Paths64 {
  if (region.length === 0) return [];
  const bounds = Clipper.getBoundsPaths(region);
  const cx = (bounds.left + bounds.right) / 2;
  const cy = (bounds.top + bounds.bottom) / 2;
  const diag = Math.hypot(bounds.right - bounds.left, bounds.bottom - bounds.top) * 0.58 + 2000;
  const spacing = Math.max(Math.round(spacingMm * SCALE), 380);
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);

  const lines: Paths64 = [];
  for (let u = -diag; u <= diag; u += spacing) {
    const x1 = cx + u * (-sin) - diag * cos;
    const y1 = cy + u * cos - diag * sin;
    const x2 = cx + u * (-sin) + diag * cos;
    const y2 = cy + u * cos + diag * sin;
    lines.push([
      new Point64(Math.round(x1), Math.round(y1)),
      new Point64(Math.round(x2), Math.round(y2)),
    ]);
  }

  const c = new Clipper64();
  c.addOpenSubjectPaths(lines);
  c.addClipPaths(region);
  const closedOut: Paths64 = [];
  const openOut: Paths64 = [];
  c.execute(ClipType.Intersection, FillRule.NonZero, closedOut, openOut);

  // Sort in serpentine order for fast low-travel printing
  openOut.sort((a, b) => {
    const pa = a[0];
    const pb = b[0];
    const ua = -pa.x * sin + pa.y * cos;
    const ub = -pb.x * sin + pb.y * cos;
    return ua - ub;
  });
  for (let i = 1; i < openOut.length; i += 2) {
    openOut[i].reverse();
  }
  return openOut.filter((seg) => seg.length >= 2);
}

function calcTrapezoidTimeSec(distMm: number, speedMmS: number, accelMmS2: number): number {
  if (distMm <= 1e-4) return 0;
  const v = Math.max(5, speedMmS);
  const dAccel = (v * v) / accelMmS2;
  if (distMm >= dAccel) {
    return (distMm - dAccel) / v + (2 * v) / accelMmS2;
  }
  return 2 * Math.sqrt(distMm / accelMmS2);
}

function clampBedX(x: number): number {
  return Math.max(0.5, Math.min(TINA2_PLUS_SPECS.bedX - 0.5, x));
}
function clampBedY(y: number): number {
  return Math.max(0.5, Math.min(TINA2_PLUS_SPECS.bedY - 0.5, y));
}

export interface BuiltinSliceOutput {
  gcode: string;
  estimatedSeconds: number;
  filamentMm: number;
  filamentGrams: number;
  filamentCostUsd: number;
  layerCount: number;
  dimensionsMm: { x: number; y: number; z: number };
  fitsBed: boolean;
  overhangPercent: number;
  warnings: string[];
  preview: LayerPreviewData;
}

export function sliceWithBuiltin(
  mesh: ParsedMesh,
  settings: SliceSettings,
  options: { machineType: string; customStartGcode?: string; customEndGcode?: string; spoolCostPerKgUsd?: number },
): BuiltinSliceOutput {
  const stats = computeMeshStats(mesh);
  const bounds = getMeshBounds(mesh);
  const warnings: string[] = [];

  if (!stats.fitsBed) {
    warnings.push('Model exceeds Tina 2 Plus v3 bed size (100 × 110 × 100 mm). Use Auto-Fit before printing.');
  }
  if (stats.overhangPercent > 12 && !settings.supports) {
    warnings.push(`Detected ${stats.overhangPercent}% steep overhangs — turn on Supports for cleaner undersides.`);
  }

  const lineWidth = TINA2_PLUS_SPECS.nozzleDiameter * 1.05; // 0.42 mm
  const firstLayerH = Math.min(0.28, Math.max(0.2, settings.layerHeight * 1.2));
  const layerH = Math.max(0.08, Math.min(0.32, settings.layerHeight));
  const maxZ = Math.min(bounds.maxZ, TINA2_PLUS_SPECS.bedZ - 0.2);

  // Build Z slice heights
  const zLevels: number[] = [];
  if (maxZ >= 0.1) {
    zLevels.push(firstLayerH);
    let z = firstLayerH + layerH;
    while (z <= maxZ + 0.01) {
      zLevels.push(Number(z.toFixed(3)));
      z += layerH;
    }
  }
  if (zLevels.length === 0) {
    zLevels.push(firstLayerH);
  }

  // Pre-bin triangles by layer index for super fast slicing
  const layerBins: number[][] = zLevels.map(() => []);
  const pos = mesh.positions;
  for (let t = 0; t < mesh.triangleCount; t++) {
    const i = t * 9;
    const zMin = Math.min(pos[i + 2], pos[i + 5], pos[i + 8]);
    const zMax = Math.max(pos[i + 2], pos[i + 5], pos[i + 8]);
    const kStart = Math.max(0, Math.floor((zMin - firstLayerH) / layerH));
    const kEnd = Math.min(zLevels.length - 1, Math.ceil((zMax - firstLayerH) / layerH) + 1);
    for (let k = kStart; k <= kEnd; k++) {
      if (zLevels[k] >= zMin - 0.01 && zLevels[k] <= zMax + 0.01) {
        layerBins[k].push(t);
      }
    }
  }

  // Phase 1: Extract fused slice polygons per layer
  const slicePolys: Paths64[] = zLevels.map((z, k) => sliceTrianglesAtZ(pos, layerBins[k], z));

  // Phase 2: Optional overhang support columns projected downward (1-layer Z gap)
  const supportMasks: Paths64[] = zLevels.map(() => []);
  if (settings.supports && zLevels.length > 2) {
    let downMask: Paths64 = [];
    for (let k = zLevels.length - 1; k >= 1; k--) {
      if (slicePolys[k].length > 0 && k >= 2) {
        const prevSupported = Clipper.InflatePaths(slicePolys[k - 1], Math.round(lineWidth * 0.9 * SCALE), JoinType.Round, EndType.Polygon);
        const overhang = Clipper.Difference(slicePolys[k], prevSupported, FillRule.NonZero);
        if (overhang.length > 0) {
          downMask = Clipper.Union(downMask, overhang, FillRule.NonZero);
        }
      }
      // Trim support mask away from model body at layer k-1 with small XY gap
      if (downMask.length > 0) {
        const bodyKeepout = Clipper.InflatePaths(slicePolys[k - 1], Math.round(0.65 * SCALE), JoinType.Round, EndType.Polygon);
        const trimmed = Clipper.Difference(downMask, bodyKeepout, FillRule.NonZero);
        supportMasks[k - 1] = trimmed;
      }
    }
  }

  // Phase 3: Emit Marlin G-code + Preview segments + Motion-profile time estimate
  const bodyLines: string[] = [` ;LAYER_COUNT:${zLevels.length}`.trim()];
  const previewLayers: LayerPreviewLayer[] = [];

  let curX = 85;
  let curY = 4;
  let curZ = 0.27;
  let totalE = 0;
  let retracted = false;
  let totalTimeSec = 110; // Preheat + G29 9-point auto-leveling overhead
  const accelPrint = 1800;
  const accelTravel = 2800;
  const printSpeedBase = Math.max(20, Math.min(180, settings.printSpeed));
  const travelSpeed = Math.max(80, Math.min(250, settings.travelSpeed));
  const outerWallSpeed = Math.max(20, printSpeedBase * 0.68);
  const innerWallSpeed = Math.max(25, printSpeedBase * 0.9);
  const firstLayerSpeed = Math.max(18, Math.min(40, printSpeedBase * 0.4));
  const bottomSolidLayers = 3;
  const topSolidLayers = 4;
  const previewStride = zLevels.length > 260 ? 2 : 1;

  const moveTravel = (tx: number, ty: number, tz?: number) => {
    const x = clampBedX(tx);
    const y = clampBedY(ty);
    const dist = Math.hypot(x - curX, y - curY);
    if (dist > 2.5 && !retracted) {
      totalE -= 3.0;
      bodyLines.push(`G1 E${totalE.toFixed(4)} F1800`);
      totalTimeSec += 0.22;
      retracted = true;
    }
    if (tz !== undefined && Math.abs(tz - curZ) > 0.001) {
      bodyLines.push(`G0 F${Math.round(travelSpeed * 60)} X${x.toFixed(2)} Y${y.toFixed(2)} Z${tz.toFixed(2)}`);
      totalTimeSec += Math.abs(tz - curZ) / 5;
      curZ = tz;
    } else if (dist > 0.02) {
      bodyLines.push(`G0 F${Math.round(travelSpeed * 60)} X${x.toFixed(2)} Y${y.toFixed(2)}`);
    }
    totalTimeSec += calcTrapezoidTimeSec(dist, travelSpeed, accelTravel) * 1.05;
    curX = x;
    curY = y;
  };

  const emitExtrude = (tx: number, ty: number, speedMmS: number, layerThick: number, previewBucket: number[]) => {
    const x = clampBedX(tx);
    const y = clampBedY(ty);
    const dist = Math.hypot(x - curX, y - curY);
    if (dist < 0.03) return;
    if (retracted) {
      totalE += 3.0;
      bodyLines.push(`G1 E${totalE.toFixed(4)} F1800`);
      totalTimeSec += 0.22;
      retracted = false;
    }
    const extrudeMm = (dist * layerThick * lineWidth) / FILAMENT_AREA_MM2;
    totalE += extrudeMm;
    bodyLines.push(`G1 F${Math.round(speedMmS * 60)} X${x.toFixed(2)} Y${y.toFixed(2)} E${totalE.toFixed(4)}`);
    totalTimeSec += calcTrapezoidTimeSec(dist, speedMmS, accelPrint) * 1.12;
    previewBucket.push(Number(curX.toFixed(1)), Number(curY.toFixed(1)), Number(x.toFixed(1)), Number(y.toFixed(1)));
    curX = x;
    curY = y;
  };

  for (let k = 0; k < zLevels.length; k++) {
    const z = zLevels[k];
    const h = k === 0 ? firstLayerH : layerH;
    const polys = slicePolys[k];
    const layerStartSec = totalTimeSec;
    const pLayer: LayerPreviewLayer = { z: Number(z.toFixed(2)), walls: [], infill: [], support: [], brim: [] };

    bodyLines.push(`;LAYER:${k}`);
    if (k === 1) {
      const fanPwm = Math.round((Math.max(0, Math.min(100, settings.fanPercent)) / 100) * 255);
      bodyLines.push(`M106 S${fanPwm}`);
    }

    // Layer 0 Brim or Skirt
    if (k === 0 && polys.length > 0) {
      bodyLines.push(';TYPE:SKIRT');
      if (settings.brim) {
        for (let b = 6; b >= 1; b--) {
          const brimPolys = Clipper.InflatePaths(polys, Math.round(b * lineWidth * SCALE), JoinType.Round, EndType.Polygon);
          for (const path of brimPolys) {
            if (path.length < 3) continue;
            moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
            for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, firstLayerSpeed, h, pLayer.brim);
            emitExtrude(path[0].x / SCALE, path[0].y / SCALE, firstLayerSpeed, h, pLayer.brim);
          }
        }
      } else {
        for (let s = 1; s >= 0; s--) {
          const skirtPolys = Clipper.InflatePaths(polys, Math.round((3.0 + s * lineWidth * 1.1) * SCALE), JoinType.Round, EndType.Polygon);
          for (const path of skirtPolys) {
            if (path.length < 3) continue;
            moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
            for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, firstLayerSpeed, h, pLayer.brim);
            emitExtrude(path[0].x / SCALE, path[0].y / SCALE, firstLayerSpeed, h, pLayer.brim);
          }
        }
      }
    }

    // Optional supports
    if (supportMasks[k].length > 0) {
      bodyLines.push(';TYPE:SUPPORT');
      const supLines = generateHatchLines(supportMasks[k], lineWidth * 5.2, k % 2 === 0 ? 0 : 90);
      const supSpeed = k === 0 ? firstLayerSpeed : innerWallSpeed;
      for (const seg of supLines) {
        moveTravel(seg[0].x / SCALE, seg[0].y / SCALE, z);
        emitExtrude(seg[1].x / SCALE, seg[1].y / SCALE, supSpeed, h, pLayer.support);
      }
    }

    // Walls (inner first, outer last for clean glossy surface)
    const wallCount = Math.max(1, Math.min(6, settings.wallCount));
    const wallRings: Paths64[] = [];
    for (let w = 0; w < wallCount; w++) {
      const inset = -Math.round((lineWidth * (w + 0.5)) * SCALE);
      const ring = Clipper.InflatePaths(polys, inset, JoinType.Miter, EndType.Polygon, 2.5);
      if (ring.length === 0) break;
      wallRings.push(ring);
    }

    for (let w = wallRings.length - 1; w >= 0; w--) {
      bodyLines.push(w === 0 ? ';TYPE:WALL-OUTER' : ';TYPE:WALL-INNER');
      const speed = k === 0 ? firstLayerSpeed : w === 0 ? outerWallSpeed : innerWallSpeed;
      for (const path of wallRings[w]) {
        if (path.length < 3) continue;
        moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
        for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, speed, h, pLayer.walls);
        emitExtrude(path[0].x / SCALE, path[0].y / SCALE, speed, h, pLayer.walls);
      }
    }

    // Infill & Top/Bottom solid skins
    if (wallRings.length > 0) {
      const innerBoundary = Clipper.InflatePaths(polys, -Math.round((lineWidth * (wallRings.length + 0.1)) * SCALE), JoinType.Miter, EndType.Polygon, 2.0);
      if (innerBoundary.length > 0) {
        const isBottom = k < bottomSolidLayers;
        const isTop = k >= zLevels.length - topSolidLayers;
        let solidRegion: Paths64 = [];
        let sparseRegion: Paths64 = innerBoundary;

        if (isBottom || isTop) {
          solidRegion = innerBoundary;
          sparseRegion = [];
        } else {
          // Detect top/bottom exposed skins on stepped geometries (e.g., figurines/nameplates)
          const above = slicePolys[Math.min(zLevels.length - 1, k + 2)] ?? [];
          const below = slicePolys[Math.max(0, k - 2)] ?? [];
          const exposedTop = Clipper.Difference(innerBoundary, above, FillRule.NonZero);
          const exposedBot = Clipper.Difference(innerBoundary, below, FillRule.NonZero);
          const combined = Clipper.Union(exposedTop, exposedBot, FillRule.NonZero);
          if (combined.length > 0) {
            solidRegion = combined;
            sparseRegion = Clipper.Difference(innerBoundary, combined, FillRule.NonZero);
          }
        }

        if (solidRegion.length > 0) {
          bodyLines.push(';TYPE:SKIN');
          const skinAngle = k % 2 === 0 ? 45 : -45;
          const skinSpeed = k === 0 ? firstLayerSpeed : Math.max(25, printSpeedBase * 0.85);
          const skinLines = generateHatchLines(solidRegion, lineWidth * 0.98, skinAngle);
          for (const seg of skinLines) {
            moveTravel(seg[0].x / SCALE, seg[0].y / SCALE, z);
            emitExtrude(seg[1].x / SCALE, seg[1].y / SCALE, skinSpeed, h, pLayer.infill);
          }
        }

        if (sparseRegion.length > 0 && settings.infillDensity > 0) {
          bodyLines.push(';TYPE:FILL');
          const spacing = settings.infillDensity >= 98 ? lineWidth : lineWidth / (settings.infillDensity / 100);
          const fillAngle = k % 2 === 0 ? 45 : -45;
          const fillSpeed = Math.max(30, printSpeedBase);
          const fillLines = generateHatchLines(sparseRegion, Math.min(18, spacing), fillAngle);
          for (const seg of fillLines) {
            moveTravel(seg[0].x / SCALE, seg[0].y / SCALE, z);
            emitExtrude(seg[1].x / SCALE, seg[1].y / SCALE, fillSpeed, h, pLayer.infill);
          }
        }
      }
    }

    // Minimum layer cooling time floor
    const layerDur = totalTimeSec - layerStartSec;
    if (k > 0 && layerDur < 4.5 && polys.length > 0) {
      totalTimeSec += 4.5 - layerDur;
    }

    if (k % previewStride === 0 || k === zLevels.length - 1) {
      previewLayers.push(pLayer);
    }
  }

  const filamentMm = Math.max(0, totalE);
  const volumeCm3 = (filamentMm * FILAMENT_AREA_MM2) / 1000;
  const density = MATERIALS[settings.material].densityGcm3;
  const filamentGrams = Number((volumeCm3 * density).toFixed(1));
  const spoolCost = options.spoolCostPerKgUsd ?? 20;
  const filamentCostUsd = Number(((filamentGrams / 1000) * spoolCost).toFixed(2));

  const headerLines = buildGcodeHeader({
    estimatedSeconds: totalTimeSec,
    filamentMm,
    layerHeight: layerH,
    minX: clampBedX(bounds.minX),
    minY: clampBedY(bounds.minY),
    minZ: firstLayerH,
    maxX: clampBedX(bounds.maxX),
    maxY: clampBedY(bounds.maxY),
    maxZ: zLevels[zLevels.length - 1],
    machineType: options.machineType,
    material: settings.material,
    infillDensity: settings.infillDensity,
    nozzleTemp: settings.nozzleTemp,
    bedTemp: settings.bedTemp,
  });

  const startLines = buildStartGcode(settings, options.customStartGcode);
  const endLines = buildEndGcode(options.customEndGcode);
  const gcode = [...headerLines, ...startLines, ...bodyLines, ...endLines, ''].join('\n');

  return {
    gcode,
    estimatedSeconds: Math.round(totalTimeSec),
    filamentMm: Number(filamentMm.toFixed(1)),
    filamentGrams,
    filamentCostUsd,
    layerCount: zLevels.length,
    dimensionsMm: stats.dimensionsMm,
    fitsBed: stats.fitsBed,
    overhangPercent: stats.overhangPercent,
    warnings,
    preview: {
      layerHeight: layerH,
      layers: previewLayers,
    },
  };
}
