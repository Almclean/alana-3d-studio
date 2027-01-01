import { EndType, FillRule, JoinType, Point64, type Paths64 } from 'clipper2-js';
import { SCALE, safeDifference, safeInflatePaths, safeIntersect, safeSimplifyPaths, safeUnion, type Pt2 } from './sections.js';
export { sanitizePath64, sanitizePaths64, safeSimplifyPaths, safeDifference, safeInflatePaths, safeIntersect, safeUnion } from './sections.js';
import {
  TINA2_PLUS_SPECS,
  type LayerPreviewData,
  type LayerPreviewLayer,
  type SliceSettings,
  type Printability,
} from '../../../shared/types.js';
import { MATERIALS } from '../../../shared/presets.js';
import { buildEndGcode, buildGcodeHeader, buildStartGcode, firstLayerTemperature } from '../config/tina2PlusProfile.js';
import { supportPaths, SUPPORT_WIDTH } from './supports.js';
import { LINE_WIDTH as lineWidth, prepareSlice } from './printability.js';
import { PLINTH_HEIGHT } from './plinth.js';
import { transformMesh, type ParsedMesh } from './stlParser.js';

const MAX_HATCH_LINES = 4000;
const RETRACTION_MM = 1.5;
const RETRACTION_SPEED = 35; // mm/s
const MIN_RETRACT_TRAVEL = 1; // mm
const FILAMENT_AREA_MM2 = Math.PI * Math.pow(TINA2_PLUS_SPECS.filamentDiameter / 2, 2);

// Fast analytical rotated scanline hatcher returning mm segments directly
function generateHatchLines(region: Paths64, spacingMm: number, angleDeg: number): Array<[Pt2, Pt2]> {
  if (region.length === 0 || !Number.isFinite(spacingMm) || spacingMm <= 0) return [];
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const spacing = Math.max(spacingMm * SCALE, 380);
  const jitter = 0.371;

  let uMin = Infinity;
  let uMax = -Infinity;
  const edges: number[] = [];

  for (const path of region) {
    const n = path.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = path[i];
      const b = path[(i + 1) % n];
      // Rotate into (u, v): u perpendicular to hatch lines, v along hatch lines
      const ua = -a.x * sin + a.y * cos;
      const va = a.x * cos + a.y * sin;
      const ub = -b.x * sin + b.y * cos;
      const vb = b.x * cos + b.y * sin;
      if (!Number.isFinite(ua) || !Number.isFinite(va) || !Number.isFinite(ub) || !Number.isFinite(vb)) continue;
      if (ua < uMin) uMin = ua;
      if (ua > uMax) uMax = ua;
      if (ua !== ub) {
        if (ua < ub) edges.push(ua, va, ub, vb);
        else edges.push(ub, vb, ua, va);
      }
    }
  }

  if (edges.length === 0 || !Number.isFinite(uMin) || !Number.isFinite(uMax)) return [];
  const firstIdx = Math.ceil(uMin / spacing - jitter);
  let lastIdx = Math.floor(uMax / spacing - jitter);
  if (lastIdx < firstIdx) return [];
  if (lastIdx - firstIdx + 1 > MAX_HATCH_LINES) {
    lastIdx = firstIdx + MAX_HATCH_LINES - 1;
  }

  const count = lastIdx - firstIdx + 1;
  const buckets: number[][] = Array.from({ length: count }, () => []);

  for (let e = 0; e < edges.length; e += 4) {
    const u0 = edges[e];
    const v0 = edges[e + 1];
    const u1 = edges[e + 2];
    const v1 = edges[e + 3];
    const i0 = Math.max(firstIdx, Math.ceil(u0 / spacing - jitter));
    const i1 = Math.min(lastIdx, Math.ceil(u1 / spacing - jitter) - 1);
    if (i1 < i0) continue;
    const slope = (v1 - v0) / (u1 - u0);
    for (let idx = i0; idx <= i1; idx++) {
      const u = (idx + jitter) * spacing;
      // Half-open [u0, u1) guarantees even crossing counts across shared vertices
      if (u >= u0 && u < u1) {
        buckets[idx - firstIdx].push(v0 + (u - u0) * slope);
      }
    }
  }

  const out: Array<[Pt2, Pt2]> = [];
  for (let b = 0; b < count; b++) {
    const vs = buckets[b];
    if (vs.length < 2) continue;
    vs.sort((x, y) => x - y);
    const u = (firstIdx + b + jitter) * spacing;
    const reverse = (b & 1) === 1;
    const pairs: Array<[number, number]> = [];
    for (let j = 0; j + 1 < vs.length; j += 2) {
      const v0 = vs[j];
      const v1 = vs[j + 1];
      if (v1 - v0 < 150) continue;
      pairs.push([v0, v1]);
    }
    if (reverse) pairs.reverse();
    for (const [v0, v1] of pairs) {
      const vStart = reverse ? v1 : v0;
      const vEnd = reverse ? v0 : v1;
      out.push([
        { x: (vStart * cos - u * sin) / SCALE, y: (vStart * sin + u * cos) / SCALE },
        { x: (vEnd * cos - u * sin) / SCALE, y: (vEnd * sin + u * cos) / SCALE },
      ]);
    }
  }
  return out;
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

// Calculate distances and extrusion from the coordinates sent to Marlin.
function bedCoordinate(mm: number, limit: number): number {
  return Math.round(Math.max(0.5, Math.min(limit - 0.5, mm)) * 100) / 100;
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
  printability: Printability;
  preview: LayerPreviewData;
}

interface SlicerOptions {
  machineType: string;
  customStartGcode?: string;
  customEndGcode?: string;
  spoolCostPerKgUsd?: number;
}

export function sliceWithBuiltin(mesh: ParsedMesh, settings: SliceSettings, options: SlicerOptions): BuiltinSliceOutput {
  const positioned = settings.scale !== 1 || settings.rotationZ
    ? transformMesh(mesh, { scale: settings.scale, rotationZDeg: settings.rotationZ })
    : mesh;
  return emitBuiltin(prepareSlice(positioned, settings), options);
}

export function emitBuiltin(plan: ReturnType<typeof prepareSlice>, options: SlicerOptions): BuiltinSliceOutput {
  const { settings, stats, printability, bounds, layerH, firstLayerH, zLevels, slicePolys, footprints, rings } = plan;
  const warnings = printability.warnings;

  // Phase 3: Emit Marlin G-code + Preview segments + Motion-profile time estimate
  const bodyLines: string[] = [`;LAYER_COUNT:${zLevels.length}`];
  const previewLayers: LayerPreviewLayer[] = [];

  let curX = 85;
  let curY = 4;
  let curZ = 0.27;
  let totalE = 0;
  let retracted = false;
  let totalTimeSec = 110; // Preheat + G29 9-point auto-leveling overhead
  const accelPrint = 1800;
  const accelTravel = 2800;
  const retractSeconds = calcTrapezoidTimeSec(RETRACTION_MM, RETRACTION_SPEED, accelPrint);
  const printSpeedBase = Math.max(20, Math.min(180, settings.printSpeed));
  const travelSpeed = Math.max(80, Math.min(250, settings.travelSpeed));
  const outerWallSpeed = Math.max(20, printSpeedBase * 0.68);
  const innerWallSpeed = Math.max(25, printSpeedBase * 0.9);
  const firstLayerSpeed = Math.min(settings.printSpeed, 20);
  const bottomSolidLayers = 3;
  const topSolidLayers = 4;
  const previewStride = Math.max(1, Math.ceil(zLevels.length / 200));

  const moveTravel = (tx: number, ty: number, tz: number) => {
    const x = bedCoordinate(tx, TINA2_PLUS_SPECS.bedX);
    const y = bedCoordinate(ty, TINA2_PLUS_SPECS.bedY);
    const dist = Math.hypot(x - curX, y - curY);
    const changeZ = Math.abs(tz - curZ) > 0.001;
    if (!changeZ && dist <= 0.02) return;
    // M82: keep deposited filament monotonic and restore the exact E
    // coordinate before printing, even across consecutive travel moves.
    if (!retracted && dist >= MIN_RETRACT_TRAVEL - 1e-9) {
      bodyLines.push(`G1 E${(totalE - RETRACTION_MM).toFixed(4)} F${RETRACTION_SPEED * 60}`);
      totalTimeSec += retractSeconds;
      retracted = true;
    }
    if (changeZ) {
      bodyLines.push(`G0 F${Math.round(travelSpeed * 60)} X${x.toFixed(2)} Y${y.toFixed(2)} Z${tz.toFixed(2)}`);
      totalTimeSec += Math.abs(tz - curZ) / 5;
      curZ = tz;
    } else {
      bodyLines.push(`G0 F${Math.round(travelSpeed * 60)} X${x.toFixed(2)} Y${y.toFixed(2)}`);
    }
    totalTimeSec += calcTrapezoidTimeSec(dist, travelSpeed, accelTravel) * 1.05;
    curX = x;
    curY = y;
  };

  const emitExtrude = (
    tx: number, ty: number, speedMmS: number, layerThick: number, previewBucket: number[] | null, width = lineWidth,
  ) => {
    const x = bedCoordinate(tx, TINA2_PLUS_SPECS.bedX);
    const y = bedCoordinate(ty, TINA2_PLUS_SPECS.bedY);
    const dist = Math.hypot(x - curX, y - curY);
    if (dist < 0.03) return;
    if (retracted) {
      bodyLines.push(`G1 E${totalE.toFixed(4)} F${RETRACTION_SPEED * 60}`);
      totalTimeSec += retractSeconds;
      retracted = false;
    }
    const extrudeMm = (dist * layerThick * width) / FILAMENT_AREA_MM2;
    totalE += extrudeMm;
    bodyLines.push(`G1 F${Math.round(speedMmS * 60)} X${x.toFixed(2)} Y${y.toFixed(2)} E${totalE.toFixed(4)}`);
    totalTimeSec += calcTrapezoidTimeSec(dist, speedMmS, accelPrint) * 1.12;
    if (previewBucket) {
      previewBucket.push(Number(curX.toFixed(1)), Number(curY.toFixed(1)), Number(x.toFixed(1)), Number(y.toFixed(1)));
    }
    curX = x;
    curY = y;
  };

  // Finish nearby hatch strokes on the same island before jumping a gap.
  // Limit the search window on complex layers with many short segments.
  const emitHatch = (
    lines: Array<[Pt2, Pt2]>, z: number, speed: number, h: number, bucket: number[] | null, width = lineWidth,
  ) => {
    for (let i = 0; i < lines.length; i++) {
      let best = i, end = 0, bestDist = Infinity;
      for (let j = i; j < Math.min(lines.length, i + 128); j++) {
        for (let e = 0; e < 2; e++) {
          const p = lines[j][e];
          const dist = (p.x - curX) ** 2 + (p.y - curY) ** 2;
          if (dist < bestDist) {
            bestDist = dist;
            best = j;
            end = e;
          }
        }
      }
      [lines[i], lines[best]] = [lines[best], lines[i]];
      const seg = lines[i];
      moveTravel(seg[end].x, seg[end].y, z);
      emitExtrude(seg[1 - end].x, seg[1 - end].y, speed, h, bucket, width);
    }
  };

  for (let k = 0; k < zLevels.length; k++) {
    const z = zLevels[k];
    const h = k === 0 ? firstLayerH : layerH;
    const polys = slicePolys[k];
    const layerStartSec = totalTimeSec;
    const recordPreview = k % previewStride === 0 || k === zLevels.length - 1;
    const pLayer: LayerPreviewLayer | null = recordPreview
      ? { z: Number(z.toFixed(2)), walls: [], infill: [], support: [], brim: [] }
      : null;

    bodyLines.push(`;LAYER:${k}`);
    const speedAtLayer = (target: number) => k === 0 ? firstLayerSpeed
      : target * (k === 1 ? 0.5 : k === 2 ? 0.75 : 1);
    if (k === 1 && firstLayerTemperature(settings) !== Math.round(settings.nozzleTemp)) {
      bodyLines.push(`M104 S${Math.round(settings.nozzleTemp)} ; Normal printing temperature`);
    }
    if (k === 2 || k === 3) {
      bodyLines.push(`M106 S${Math.round(255 * settings.fanPercent / 100 * (k === 2 ? 0.5 : 1))}`);
    }

    const footprint = footprints[k];
    const support = footprint && supportPaths(footprint, k);

    // Keep the skirt (or optional model brim) outside the support pads.
    if (k === 0 && (polys.length || support)) {
      bodyLines.push(settings.brim ? ';TYPE:BRIM' : ';TYPE:SKIRT');
      const brimBucket = settings.brim && pLayer ? pLayer.brim : null;
      const pads = support?.walls.map(loop => loop.map(p => new Point64(p.x * SCALE, p.y * SCALE)));
      const padEdges = pads && safeInflatePaths(pads, SUPPORT_WIDTH * SCALE / 2, JoinType.Round, EndType.Polygon);
      const outline = padEdges ? safeUnion(polys, padEdges, FillRule.NonZero) : polys;
      for (let ring = settings.brim ? rings : 2; ring >= 1; ring--) {
        // The model wall is half a bead INSIDE its contour. Place the
        // innermost brim half a bead outside, with 0.03 mm of overlap.
        const distance = settings.brim ? (ring - 0.5) * lineWidth - 0.03 : 3 + (ring - 1) * lineWidth * 1.1;
        const offset = safeInflatePaths(outline, Math.round(distance * SCALE), JoinType.Round, EndType.Polygon);
        const paths = safeSimplifyPaths(offset, 12); // keep arc error below 0.012 mm
        for (const path of paths) {
          if (path.some(p => p.x < 500 || p.y < 500 || p.x > (TINA2_PLUS_SPECS.bedX - 0.5) * SCALE ||
            p.y > (TINA2_PLUS_SPECS.bedY - 0.5) * SCALE)) continue;
          moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
          for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, firstLayerSpeed, h, brimBucket);
          emitExtrude(path[0].x / SCALE, path[0].y / SCALE, firstLayerSpeed, h, brimBucket);
        }
      }
    }

    if (support) {
      bodyLines.push(';TYPE:SUPPORT');
      const supBucket = pLayer ? pLayer.support : null;
      const supSpeed = speedAtLayer(Math.min(innerWallSpeed, 55));
      const { walls, ribs } = support;
      for (const loop of walls) {
        moveTravel(loop[0].x, loop[0].y, z);
        for (let i = 1; i < loop.length; i++) emitExtrude(loop[i].x, loop[i].y, supSpeed, h, supBucket, SUPPORT_WIDTH);
      }
      emitHatch(ribs, z, supSpeed, h, supBucket, SUPPORT_WIDTH);
    }

    // Walls (inner first, outer last for clean glossy surface)
    const wallCount = Math.max(1, Math.min(6, settings.wallCount));
    const wallRings: Paths64[] = [];
    for (let w = 0; w < wallCount; w++) {
      const inset = -Math.round((lineWidth * (w + 0.5)) * SCALE);
      const ring = safeInflatePaths(polys, inset, JoinType.Miter, EndType.Polygon, 2.5);
      if (ring.length === 0) break;
      wallRings.push(ring);
    }

    const wallBucket = pLayer ? pLayer.walls : null;
    for (let w = wallRings.length - 1; w >= 0; w--) {
      bodyLines.push(w === 0 ? ';TYPE:WALL-OUTER' : ';TYPE:WALL-INNER');
      const speed = speedAtLayer(w === 0 ? outerWallSpeed : innerWallSpeed);
      for (const path of wallRings[w]) {
        if (path.length < 3) continue;
        moveTravel(path[0].x / SCALE, path[0].y / SCALE, z);
        for (let p = 1; p < path.length; p++) emitExtrude(path[p].x / SCALE, path[p].y / SCALE, speed, h, wallBucket);
        emitExtrude(path[0].x / SCALE, path[0].y / SCALE, speed, h, wallBucket);
      }
    }

    // Infill & Top/Bottom solid skins
    if (wallRings.length > 0) {
      const innerBoundary = safeInflatePaths(polys, -Math.round((lineWidth * (wallRings.length + 0.1)) * SCALE), JoinType.Miter, EndType.Polygon, 2.0);
      if (innerBoundary.length > 0) {
        const isBottom = k < bottomSolidLayers || (printability.safeguards.plinth && z <= PLINTH_HEIGHT);
        const isTop = k >= zLevels.length - topSolidLayers;
        let solidRegion: Paths64 = [];
        let sparseRegion: Paths64 = innerBoundary;

        if (isBottom || isTop) {
          solidRegion = innerBoundary;
          sparseRegion = [];
        } else {
          // Exposed top/bottom skin = inner \ (above ∩ below) using fewer Clipper ops
          const above = slicePolys[Math.min(zLevels.length - 1, k + 2)] ?? [];
          const below = slicePolys[Math.max(0, k - 2)] ?? [];
          if (above.length === 0 || below.length === 0) {
            solidRegion = innerBoundary;
            sparseRegion = [];
          } else {
            const inAbove = safeIntersect(innerBoundary, above, FillRule.NonZero);
            const core = inAbove.length > 0 ? safeIntersect(inAbove, below, FillRule.NonZero) : [];
            if (core.length === 0) {
              solidRegion = innerBoundary;
              sparseRegion = [];
            } else {
              sparseRegion = core;
              solidRegion = safeDifference(innerBoundary, core, FillRule.NonZero);
            }
          }
        }

        const infillBucket = pLayer ? pLayer.infill : null;
        if (solidRegion.length > 0) {
          bodyLines.push(';TYPE:SKIN');
          const skinAngle = k % 2 === 0 ? 45 : -45;
          const skinSpeed = speedAtLayer(Math.max(25, printSpeedBase * 0.85));
          const skinLines = generateHatchLines(solidRegion, lineWidth * 0.98, skinAngle);
          emitHatch(skinLines, z, skinSpeed, h, infillBucket);
        }

        if (sparseRegion.length > 0 && settings.infillDensity > 0) {
          bodyLines.push(';TYPE:FILL');
          const spacing = settings.infillDensity >= 98 ? lineWidth : lineWidth / (settings.infillDensity / 100);
          const fillAngle = k % 2 === 0 ? 45 : -45;
          const fillSpeed = speedAtLayer(Math.max(30, printSpeedBase));
          const fillLines = generateHatchLines(sparseRegion, Math.min(18, spacing), fillAngle);
          emitHatch(fillLines, z, fillSpeed, h, infillBucket);
        }
      }
    }

    // Minimum layer cooling time floor
    const layerDur = totalTimeSec - layerStartSec;
    if (k > 0 && layerDur < 4.5 && polys.length > 0) {
      totalTimeSec += 4.5 - layerDur;
    }

    if (pLayer) {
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
    minX: bedCoordinate(bounds.minX, TINA2_PLUS_SPECS.bedX),
    minY: bedCoordinate(bounds.minY, TINA2_PLUS_SPECS.bedY),
    minZ: firstLayerH,
    maxX: bedCoordinate(bounds.maxX, TINA2_PLUS_SPECS.bedX),
    maxY: bedCoordinate(bounds.maxY, TINA2_PLUS_SPECS.bedY),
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
    printability,
    preview: {
      layerHeight: layerH,
      layers: previewLayers,
    },
  };
}
