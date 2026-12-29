import fs from 'node:fs';
import type { LayerPreviewData, SliceResult, SliceSettings } from '../../../shared/types.js';
import { sliceWithBuiltin } from './builtinSlicer.js';
import { sliceWithExternal } from './externalSlicer.js';
import { SlicerError, validateSliceSettings, type SlicerErrorCode } from './slicerErrors.js';
import { parseModelBuffer, transformMesh } from './stlParser.js';

export interface SliceWorkerAppSettings {
  machineType: string;
  customStartGcode: string;
  customEndGcode: string;
  useSampleOverrides: boolean;
  spoolCostPerKgUsd: number;
  slicerPreference: 'builtin' | 'external';
  externalSlicerPath: string;
}

export interface SliceWorkerRequest {
  type: 'slice';
  jobId: string;
  modelBuffer: Uint8Array;
  originalName: string;
  settings: SliceSettings;
  appSettings: SliceWorkerAppSettings;
  gcodeTempPath: string;
  maxTriangles: number;
  timeoutMs: number;
}

export type SliceWorkerResponse =
  | {
      type: 'result';
      triangleCount: number;
      slicerEngine: SliceResult['slicerEngine'];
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
  | {
      type: 'error';
      code: SlicerErrorCode;
      statusCode: number;
      message: string;
    };

function sendAndExit(msg: SliceWorkerResponse, exitCode: number): void {
  if (typeof process.send === 'function' && process.connected) {
    process.send(msg, undefined, undefined, () => {
      process.exit(exitCode);
    });
  } else {
    process.exit(exitCode);
  }
}

// Never stay alive if the parent process disconnects or dies
process.on('disconnect', () => {
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  sendAndExit(
    {
      type: 'error',
      code: 'WORKER_ERROR',
      statusCode: 500,
      message: err instanceof Error ? err.message : 'Unexpected slicer worker error',
    },
    1,
  );
});

process.on('unhandledRejection', (reason) => {
  sendAndExit(
    {
      type: 'error',
      code: 'WORKER_ERROR',
      statusCode: 500,
      message: reason instanceof Error ? reason.message : 'Unexpected slicer worker rejection',
    },
    1,
  );
});

async function handleSliceRequest(req: SliceWorkerRequest): Promise<void> {
  const settings = validateSliceSettings(req.settings);
  const buf = Buffer.isBuffer(req.modelBuffer)
    ? req.modelBuffer
    : Buffer.from(req.modelBuffer.buffer, req.modelBuffer.byteOffset, req.modelBuffer.byteLength);

  const rawMesh = parseModelBuffer(buf, req.originalName, { maxTriangles: req.maxTriangles });
  const mesh = transformMesh(rawMesh, {
    scale: settings.scale ?? 1,
    rotationZDeg: settings.rotationZ ?? 0,
    centerBed: true,
    autoFitIfOversized: false,
  });

  const slicerOptions = {
    machineType: req.appSettings.machineType,
    customStartGcode: req.appSettings.useSampleOverrides ? req.appSettings.customStartGcode : '',
    customEndGcode: req.appSettings.useSampleOverrides ? req.appSettings.customEndGcode : '',
    spoolCostPerKgUsd: req.appSettings.spoolCostPerKgUsd,
  };

  let result: Omit<SliceResult, 'jobId' | 'filename' | 'slicerEngine'> & { gcode: string };
  let slicerEngine: SliceResult['slicerEngine'] = 'builtin';

  if (req.appSettings.slicerPreference === 'external') {
    try {
      const ext = await sliceWithExternal(mesh, settings, {
        ...slicerOptions,
        binPath: req.appSettings.externalSlicerPath,
        timeoutMs: req.timeoutMs,
      });
      result = ext;
      slicerEngine = ext.engine;
    } catch {
      result = sliceWithBuiltin(mesh, settings, slicerOptions);
      result.warnings.push('External slicer unavailable — used built-in Tina 2 Plus slicer.');
    }
  } else {
    result = sliceWithBuiltin(mesh, settings, slicerOptions);
  }

  fs.writeFileSync(req.gcodeTempPath, result.gcode, 'utf8');

  sendAndExit(
    {
      type: 'result',
      triangleCount: mesh.triangleCount,
      slicerEngine,
      estimatedSeconds: result.estimatedSeconds,
      filamentMm: result.filamentMm,
      filamentGrams: result.filamentGrams,
      filamentCostUsd: result.filamentCostUsd,
      layerCount: result.layerCount,
      dimensionsMm: result.dimensionsMm,
      fitsBed: result.fitsBed,
      overhangPercent: result.overhangPercent,
      warnings: result.warnings,
      preview: result.preview,
    },
    0,
  );
}

process.once('message', (msg: unknown) => {
  const req = msg as SliceWorkerRequest | undefined;
  if (!req || req.type !== 'slice') {
    sendAndExit(
      {
        type: 'error',
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'Invalid slicer worker request.',
      },
      1,
    );
    return;
  }

  void handleSliceRequest(req).catch((err) => {
    if (err instanceof SlicerError) {
      sendAndExit(
        {
          type: 'error',
          code: err.code,
          statusCode: err.statusCode,
          message: err.message,
        },
        1,
      );
      return;
    }
    sendAndExit(
      {
        type: 'error',
        code: 'WORKER_ERROR',
        statusCode: 500,
        message: err instanceof Error ? err.message : 'Slicing failed',
      },
      1,
    );
  });
});
