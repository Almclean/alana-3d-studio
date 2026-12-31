import type { MaterialId, PrintPresetId, SliceSettings } from './types.js';

export interface MaterialSpec {
  id: MaterialId;
  label: string;
  nozzleTemp: number;
  bedTemp: number;
  fanPercent: number;
  maxPrintSpeed: number;
  densityGcm3: number;
  tip: string;
}

export interface PresetSpec {
  id: PrintPresetId;
  label: string;
  shortLabel: string;
  badge: string;
  description: string;
  layerHeight: number;
  infillDensity: number;
  wallCount: number;
  printSpeed: number;
  travelSpeed: number;
  fanPercent: number;
}

export const MATERIALS: Record<MaterialId, MaterialSpec> = {
  PLA: {
    id: 'PLA',
    label: 'PLA (Best for Kids)',
    nozzleTemp: 205,
    bedTemp: 55,
    fanPercent: 100,
    maxPrintSpeed: 150,
    densityGcm3: 1.24,
    tip: 'Easy to print, bright colors, low odor — great default!',
  },
  PLA_PLUS: {
    id: 'PLA_PLUS',
    label: 'PLA+ / Tough PLA',
    nozzleTemp: 215,
    bedTemp: 60,
    fanPercent: 100,
    maxPrintSpeed: 150,
    densityGcm3: 1.24,
    tip: 'Stronger for toys and keychains that get dropped.',
  },
  PETG: {
    id: 'PETG',
    label: 'PETG (Water-Safe)',
    nozzleTemp: 235,
    bedTemp: 70,
    fanPercent: 45,
    maxPrintSpeed: 90,
    densityGcm3: 1.27,
    tip: 'Tough and glossy for pencil cups and garden tags.',
  },
  TPU: {
    id: 'TPU',
    label: 'TPU (Squishy Flex)',
    nozzleTemp: 220,
    bedTemp: 50,
    fanPercent: 60,
    maxPrintSpeed: 40,
    densityGcm3: 1.21,
    tip: 'Bendable rubbery filament — prints slower for best results.',
  },
};

export const PRINT_PRESETS: Record<PrintPresetId, PresetSpec> = {
  'quick-quiet': {
    id: 'quick-quiet',
    label: 'Quiet Mode',
    shortLabel: 'Quiet',
    badge: '35 dB Calm',
    description: 'Gentle speed & lower fan for bedroom or homework time.',
    layerHeight: 0.2,
    infillDensity: 15,
    wallCount: 2,
    printSpeed: 70,
    travelSpeed: 150,
    fanPercent: 80,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced Fast',
    shortLabel: 'Balanced',
    badge: 'Recommended',
    description: 'Tina 2 Plus sweet spot: smooth layers and speedy prints.',
    layerHeight: 0.2,
    infillDensity: 15,
    wallCount: 2,
    printSpeed: 120,
    travelSpeed: 200,
    fanPercent: 100,
  },
  'super-smooth': {
    id: 'super-smooth',
    label: 'Super Smooth',
    shortLabel: 'Smooth',
    badge: 'Fine Detail',
    description: 'Ultra-fine 0.12 mm layers for figurines, crowns & gifts.',
    layerHeight: 0.12,
    infillDensity: 20,
    wallCount: 3,
    printSpeed: 90,
    travelSpeed: 180,
    fanPercent: 100,
  },
  'extra-strong': {
    id: 'extra-strong',
    label: 'Extra Strong',
    shortLabel: 'Strong',
    badge: 'Durable Toy',
    description: 'Thicker walls & dense 35% infill for keychains and toys.',
    layerHeight: 0.2,
    infillDensity: 35,
    wallCount: 3,
    printSpeed: 100,
    travelSpeed: 190,
    fanPercent: 100,
  },
};

export function createSliceSettings(
  presetId: PrintPresetId = 'balanced',
  materialId: MaterialId = 'PLA',
  overrides: Partial<SliceSettings> = {},
): SliceSettings {
  const preset = PRINT_PRESETS[presetId];
  const mat = MATERIALS[materialId];
  return {
    preset: presetId,
    material: materialId,
    layerHeight: preset.layerHeight,
    infillDensity: preset.infillDensity,
    wallCount: preset.wallCount,
    printSpeed: Math.min(preset.printSpeed, mat.maxPrintSpeed),
    travelSpeed: preset.travelSpeed,
    fanPercent: Math.min(preset.fanPercent, mat.fanPercent === 100 ? 100 : mat.fanPercent),
    nozzleTemp: mat.nozzleTemp,
    bedTemp: mat.bedTemp,
    brim: false,
    supports: false,
    scale: 1,
    rotationZ: 0,
    ...overrides,
  };
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m} min`;
  return `${s} sec`;
}

export function kidFriendlyTimeComparison(seconds: number): string {
  const mins = seconds / 60;
  if (mins <= 12) return 'Faster than making a snack!';
  if (mins <= 26) return 'About 1 cartoon episode!';
  if (mins <= 48) return 'About 1 quick homework session!';
  if (mins <= 75) return 'About 1 board game or recess!';
  if (mins <= 125) return 'About 1 family movie!';
  if (mins <= 240) return 'About 1 cozy afternoon project!';
  return 'A big overnight masterpiece — check bed adhesion!';
}
