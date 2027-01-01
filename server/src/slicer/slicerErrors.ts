import { MATERIALS, PRINT_PRESETS } from '../../../shared/presets.js';
import {
  TINA2_PLUS_SPECS,
  type MaterialId,
  type PrintPresetId,
  type SliceSettings,
} from '../../../shared/types.js';

export type SlicerErrorCode =
  | 'VALIDATION_ERROR'
  | 'LIMIT_ERROR'
  | 'TIMEOUT_ERROR'
  | 'BUSY_ERROR'
  | 'CANCELLED_ERROR'
  | 'WORKER_ERROR';

export class SlicerError extends Error {
  readonly statusCode: number;
  readonly code: SlicerErrorCode;

  constructor(message: string, statusCode: number, code: SlicerErrorCode) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class ModelValidationError extends SlicerError {
  constructor(message: string, statusCode: 400 | 413 = 400, code: 'VALIDATION_ERROR' | 'LIMIT_ERROR' = statusCode === 413 ? 'LIMIT_ERROR' : 'VALIDATION_ERROR') {
    super(message, statusCode, code);
  }
}

export class SliceTimeoutError extends SlicerError {
  constructor(timeoutMs: number) {
    const secs = Math.max(1, Math.round(timeoutMs / 1000));
    super(
      `Slicing timed out after ${secs}s. Try a simpler model, coarser layer height, or turning off supports.`,
      504,
      'TIMEOUT_ERROR',
    );
  }
}

export class SliceBusyError extends SlicerError {
  constructor(message = 'The slicer is busy with other models right now. Please wait a moment and try again.') {
    super(message, 429, 'BUSY_ERROR');
  }
}

export class SliceCancelledError extends SlicerError {
  constructor(message = 'Slicing was cancelled.') {
    super(message, 499, 'CANCELLED_ERROR');
  }
}

export const MAX_MODEL_FILE_BYTES = 40 * 1024 * 1024;
export const DEFAULT_MAX_TRIANGLES = 500_000;
export const MAX_COORD_MM = 1_000_000;

export function getMaxTrianglesLimit(): number {
  const raw = process.env.MAX_MODEL_TRIANGLES;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 100) {
      return Math.floor(parsed);
    }
  }
  return DEFAULT_MAX_TRIANGLES;
}

function assertFiniteRange(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ModelValidationError(`Invalid ${name}: must be a finite number.`, 400);
  }
  if (value < min || value > max) {
    throw new ModelValidationError(`Invalid ${name}: ${value} is outside allowed range (${min}–${max}).`, 400);
  }
  return value;
}

export function validateSliceSettings(settings: SliceSettings): SliceSettings {
  if (!settings || typeof settings !== 'object') {
    throw new ModelValidationError('Slice settings must be a valid object.', 400);
  }
  if (!(settings.preset in PRINT_PRESETS)) {
    throw new ModelValidationError(`Invalid print preset: "${String(settings.preset)}".`, 400);
  }
  if (!(settings.material in MATERIALS)) {
    throw new ModelValidationError(`Invalid filament material: "${String(settings.material)}".`, 400);
  }

  const layerHeight = assertFiniteRange(settings.layerHeight, 'layerHeight', 0.05, 0.4);
  const infillDensity = assertFiniteRange(settings.infillDensity, 'infillDensity', 0, 100);
  const wallCount = Math.round(assertFiniteRange(settings.wallCount, 'wallCount', 1, 10));
  const printSpeed = assertFiniteRange(settings.printSpeed, 'printSpeed', 5, 300);
  const travelSpeed = assertFiniteRange(settings.travelSpeed, 'travelSpeed', 10, 400);
  const fanPercent = assertFiniteRange(settings.fanPercent, 'fanPercent', 0, 100);
  const nozzleTemp = assertFiniteRange(settings.nozzleTemp, 'nozzleTemp', 0, TINA2_PLUS_SPECS.maxNozzleTemp);
  const bedTemp = assertFiniteRange(settings.bedTemp, 'bedTemp', 0, TINA2_PLUS_SPECS.maxBedTemp);
  const scale = assertFiniteRange(settings.scale ?? 1, 'scale', 0.05, 10);
  const rotationZ = assertFiniteRange(settings.rotationZ ?? 0, 'rotationZ', -3600, 3600);
  for (const key of ['brim', 'supports'] as const) {
    if (settings[key] !== undefined && typeof settings[key] !== 'boolean') {
      throw new ModelValidationError(`Invalid ${key}. Choose true, false or omit for automatic.`);
    }
  }
  if (settings.brimMode !== undefined && !['auto', 'on', 'off'].includes(settings.brimMode)) {
    throw new ModelValidationError('Invalid brimMode. Choose auto, on or off.');
  }
  if (settings.addPlinth !== undefined && typeof settings.addPlinth !== 'boolean' && settings.addPlinth !== 'auto') {
    throw new ModelValidationError('Invalid addPlinth. Choose true, false or auto.');
  }

  return {
    preset: settings.preset as PrintPresetId,
    material: settings.material as MaterialId,
    layerHeight,
    infillDensity,
    wallCount,
    printSpeed,
    travelSpeed,
    fanPercent,
    nozzleTemp,
    bedTemp,
    brim: settings.brim,
    brimMode: settings.brimMode,
    supports: settings.supports,
    addPlinth: settings.addPlinth,
    scale,
    rotationZ,
  };
}
