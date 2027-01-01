import { EndType, FillRule, JoinType, Point64, type Paths64 } from 'clipper2-js';
import { TINA2_PLUS_SPECS as bed, type Printability, type SliceSettings } from '../../../shared/types.js';
import { islands, layerSections, safeInflatePaths, safeUnion, SCALE } from './sections.js';
import { buildSupportFootprints, inspectOverhangs, uncoveredIslands, supportPaths, SUPPORT_WIDTH } from './supports.js';
import { computeMeshStats, validateMesh, type ParsedMesh } from './stlParser.js';
import { validateSliceSettings } from './slicerErrors.js';
import { addBasePlinth } from './plinth.js';

export const LINE_WIDTH = bed.nozzleDiameter * 1.05;
const BRIM_RINGS = 14;
const round = (n: number) => Number(n.toFixed(2));

function footprint(paths: Paths64) {
  const areas = islands(paths).map(i => i.area);
  const area = areas.reduce((total, n) => total + n, 0);
  const smallest = areas.length ? Math.min(...areas) : 0;
  const small = area < 400 || smallest < 60 || areas.filter(n => n < 100).length > 1;
  return { area, count: areas.length, smallest, small };
}

// The plate and first nozzle height are different sections of a rounded
// foot. Union the projected near-bed facets so overlapping meshes count once.
function bedContact({ positions: p }: ParsedMesh) {
  const facets: Paths64 = [];
  for (let i = 0; i < p.length; i += 9) {
    if (Math.max(p[i + 2], p[i + 5], p[i + 8]) > 0.05) continue;
    facets.push([i, i + 3, i + 6].map(j => new Point64(p[j] * SCALE, p[j + 1] * SCALE)));
  }
  return footprint(safeUnion(facets, [], FillRule.NonZero));
}

function availableRings(paths: Paths64, pad?: Uint8Array) {
  let room = Infinity;
  const measure = (x: number, y: number, margin = 0) => {
    room = Math.min(room, Math.min(x, bed.bedX - x, y, bed.bedY - y) - margin);
  };
  for (const path of paths) for (const p of path) measure(p.x / SCALE, p.y / SCALE);
  if (pad) for (const wall of supportPaths(pad, 0).walls) for (const p of wall) measure(p.x, p.y, SUPPORT_WIDTH / 2);
  // Keep every ring inside the machine's travel limits. Clamping individual
  // points on the edge would repeatedly extrude on top of the previous bead.
  return Math.max(0, Math.min(BRIM_RINGS, Math.floor((room - 0.5) / LINE_WIDTH + 0.5)));
}

/** Input is already scaled, rotated and seated at Z=0 by the slice worker. */
export function prepareSlice(input: ParsedMesh, rawSettings: SliceSettings) {
  validateMesh(input);
  const settings = validateSliceSettings(rawSettings);
  const initial = bedContact(input);
  const plinth = settings.addPlinth === true ||
    (settings.addPlinth === 'auto' && (initial.small || initial.count > 1));
  const mesh = plinth ? addBasePlinth(input) : input;
  const contact = plinth ? bedContact(mesh) : initial;
  const stats = computeMeshStats(mesh);
  const sections = layerSections(mesh, settings.layerHeight);
  const { slicePolys, bounds, layerH } = sections;
  const first = footprint(slicePolys[0]);
  const walls = footprint(safeInflatePaths(slicePolys[0], -LINE_WIDTH * SCALE / 2, JoinType.Miter, EndType.Polygon, 2.5));
  const aspect = bounds.sizeZ / Math.max(0.001, Math.min(bounds.sizeX, bounds.sizeY));
  const small = contact.small || first.small;
  const needsBrim = small || aspect > 2;
  const mode = settings.brimMode ?? (settings.brim === undefined ? 'auto' : settings.brim ? 'on' : 'off');
  const inspection = inspectOverhangs(slicePolys, layerH);
  const needsSupports = inspection.airborne.length > 0 || inspection.unsupportedLayerCount > 0 ||
    inspection.seeds.some(s => s.length > 0) || stats.overhangPercent > 12;
  const useSupports = settings.supports ?? needsSupports;
  const footprints = useSupports ? buildSupportFootprints(inspection, layerH) : [];
  const supports = footprints.some(Boolean);
  const missing = uncoveredIslands(inspection, footprints, layerH);
  const useBrim = mode === 'on' || (mode === 'auto' && needsBrim);
  const rings = useBrim && walls.count ? availableRings(slicePolys[0], footprints[0]) : 0;
  const brim = rings > 0;
  const autoApplied: Printability['autoApplied'] = [];
  if (plinth && settings.addPlinth === 'auto') autoApplied.push('plinth');
  if (brim && mode === 'auto') autoApplied.push('brim');
  if (supports && settings.supports === undefined) autoApplied.push('supports');

  const warnings: string[] = [];
  if (!stats.fitsBed) warnings.push('This model is too big for the Tina 2 Plus bed. Reduce the scale or use Auto-Fit.');
  if (!walls.count) warnings.push('There is no printable first layer. Add a stand or reorient the model.');
  else if (walls.count < first.count) warnings.push('Some feet are too thin for the nozzle. Increase the scale or add a stand.');
  if (needsBrim && !useBrim) warnings.push('High risk! The brim is off. The model could come loose from the bed. Turn the brim back on.');
  if (useBrim && walls.count && rings < BRIM_RINGS) warnings.push('There is too little room for the full brim. Reduce the scale for better grip.');
  if (needsSupports && !useSupports) warnings.push('High risk! Supports are off. Parts of this model will print in mid-air. Turn supports back on.');
  if (useSupports && needsSupports && (!supports || missing.length)) {
    warnings.push(missing.length
      ? `Supports cannot reach ${missing.length} floating section${missing.length === 1 ? '' : 's'}. Try another orientation.`
      : 'No support posts could be placed under the overhangs. Check the layers before printing.');
  }
  const high = warnings.length > 0;
  if (small) {
    const advice = !plinth && first.count > 1 ? ' A stand can hold the feet together.' : '';
    warnings.push(`Small bed contact (${round(contact.area)} mm²).${advice}`);
  }
  if (aspect > 2) warnings.push(`Tall and narrow (${round(aspect)} to 1). Watch for wobbling as the print grows.`);
  if (needsSupports) {
    const count = inspection.airborne.length;
    const warning = supports ? 'Check the supports under steep overhangs and bridges.' : 'Steep overhangs or bridges need support.';
    warnings.push(count ? `${warning} ${count} section${count === 1 ? ' starts' : 's start'} in mid-air.` : warning);
  }
  const printability: Printability = {
    riskLevel: high ? 'high' : warnings.length ? 'caution' : 'safe',
    metrics: {
      contactAreaMm2: round(contact.area), contactIslandCount: contact.count,
      smallestContactAreaMm2: round(contact.smallest), firstLayerAreaMm2: round(first.area),
      islandCount: first.count, smallestIslandAreaMm2: round(first.smallest),
      outerWallAreaMm2: round(walls.area),
      footprintWidthMm: round(bounds.sizeX), footprintDepthMm: round(bounds.sizeY),
      aspectRatio: round(aspect), overhangPercent: stats.overhangPercent,
      maxUnsupportedMm: round(inspection.maxUnsupportedMm),
      unsupportedLayerCount: inspection.unsupportedLayerCount,
      midAirIslandCount: inspection.airborne.length,
    },
    safeguards: { brim, brimWidthMm: round(rings * LINE_WIDTH), supports, plinth },
    autoApplied, warnings,
  };
  return { mesh, settings: { ...settings, brim, supports }, stats, printability, ...sections, footprints, rings };
}
