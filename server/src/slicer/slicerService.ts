import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SliceResult, SliceSettings } from '../../../shared/types.js';
import { JOBS_DIR, loadSettings } from '../config/settingsStore.js';
import { sanitizeTinaFilename } from '../config/tina2PlusProfile.js';
import { sliceWithBuiltin } from './builtinSlicer.js';
import { sliceWithExternal } from './externalSlicer.js';
import { parseModelBuffer, transformMesh } from './stlParser.js';

const MAX_SAVED_JOBS = 20;

export interface StoredJobMeta {
  jobId: string;
  filename: string;
  estimatedSeconds: number;
  filamentGrams: number;
  createdAt: number;
}

const jobRegistry = new Map<string, StoredJobMeta>();

function pruneOldJobs(): void {
  if (jobRegistry.size <= MAX_SAVED_JOBS) return;
  const sorted = [...jobRegistry.values()].sort((a, b) => a.createdAt - b.createdAt);
  while (sorted.length > MAX_SAVED_JOBS) {
    const oldest = sorted.shift()!;
    jobRegistry.delete(oldest.jobId);
    const p = path.join(JOBS_DIR, `${oldest.jobId}.gcode`);
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
  }
}

export async function sliceModelBuffer(
  modelBuffer: Buffer,
  originalName: string,
  settings: SliceSettings,
): Promise<SliceResult> {
  fs.mkdirSync(JOBS_DIR, { recursive: true });
  const appSettings = loadSettings();
  const rawMesh = parseModelBuffer(modelBuffer, originalName);
  const mesh = transformMesh(rawMesh, {
    scale: settings.scale ?? 1,
    rotationZDeg: settings.rotationZ ?? 0,
    centerBed: true,
    autoFitIfOversized: false,
  });

  const slicerOptions = {
    machineType: appSettings.machineType,
    customStartGcode: appSettings.useSampleOverrides ? appSettings.customStartGcode : '',
    customEndGcode: appSettings.useSampleOverrides ? appSettings.customEndGcode : '',
    spoolCostPerKgUsd: appSettings.spoolCostPerKgUsd,
  };

  let result: Omit<SliceResult, 'jobId' | 'filename' | 'slicerEngine'> & { gcode: string };
  let slicerEngine: SliceResult['slicerEngine'] = 'builtin';

  if (appSettings.slicerPreference === 'external') {
    try {
      const ext = await sliceWithExternal(mesh, settings, {
        ...slicerOptions,
        binPath: appSettings.externalSlicerPath,
      });
      result = ext;
      slicerEngine = ext.engine;
    } catch {
      // Fall back transparently to built-in slicer
      result = sliceWithBuiltin(mesh, settings, slicerOptions);
      result.warnings.push('External slicer unavailable — used built-in Tina 2 Plus slicer.');
    }
  } else {
    result = sliceWithBuiltin(mesh, settings, slicerOptions);
  }

  const jobId = crypto.randomBytes(6).toString('hex');
  const filename = sanitizeTinaFilename(originalName);
  const gcodePath = path.join(JOBS_DIR, `${jobId}.gcode`);
  fs.writeFileSync(gcodePath, result.gcode, 'utf8');

  jobRegistry.set(jobId, {
    jobId,
    filename,
    estimatedSeconds: result.estimatedSeconds,
    filamentGrams: result.filamentGrams,
    createdAt: Date.now(),
  });
  pruneOldJobs();

  return {
    jobId,
    filename,
    estimatedSeconds: result.estimatedSeconds,
    filamentMm: result.filamentMm,
    filamentGrams: result.filamentGrams,
    filamentCostUsd: result.filamentCostUsd,
    layerCount: result.layerCount,
    dimensionsMm: result.dimensionsMm,
    fitsBed: result.fitsBed,
    overhangPercent: result.overhangPercent,
    warnings: result.warnings,
    slicerEngine,
    preview: result.preview,
  };
}

export function getJobGcode(jobId: string): { meta: StoredJobMeta; gcode: Buffer } | null {
  if (!/^[a-f0-9]+$/i.test(jobId)) return null;
  const gcodePath = path.join(JOBS_DIR, `${jobId}.gcode`);
  if (!fs.existsSync(gcodePath)) return null;
  const meta = jobRegistry.get(jobId) ?? {
    jobId,
    filename: `${jobId.slice(0, 12)}.gcode`,
    estimatedSeconds: 1200,
    filamentGrams: 10,
    createdAt: Date.now(),
  };
  return { meta, gcode: fs.readFileSync(gcodePath) };
}
