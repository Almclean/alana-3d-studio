import { fork, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrintabilityCheck, SliceResult, SliceSettings } from '../../../shared/types.js';
import { JOBS_DIR, loadSettings } from '../config/settingsStore.js';
import { sanitizeTinaFilename } from '../config/tina2PlusProfile.js';
import {
  getMaxTrianglesLimit,
  MAX_MODEL_FILE_BYTES,
  ModelValidationError,
  SliceBusyError,
  SliceCancelledError,
  SlicerError,
  SliceTimeoutError,
  validateSliceSettings,
} from './slicerErrors.js';
import type { SliceWorkerRequest, SliceWorkerResponse } from './sliceWorker.js';

const MAX_SAVED_JOBS = 20;
const DEFAULT_SLICE_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_QUEUE = 2;

export interface StoredJobMeta {
  jobId: string;
  filename: string;
  estimatedSeconds: number;
  filamentGrams: number;
  createdAt: number;
}

export interface SliceExecutionOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  workerPath?: string;
  maxTriangles?: number;
  maxConcurrent?: number;
  maxQueue?: number;
  onWorkerSpawned?: (pid: number) => void;
}

interface QueuedSliceTask {
  jobId: string;
  safeLogName: string;
  signal?: AbortSignal;
  onAbort?: () => void;
  start: () => void;
  reject: (err: Error) => void;
}

const jobRegistry = new Map<string, StoredJobMeta>();
const activeWorkers = new Set<ChildProcess>();
const waitQueue: QueuedSliceTask[] = [];
let activeCount = 0;

function readPositiveIntEnv(name: string, fallback: number, min = 1, max = 600_000): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= min) {
    return Math.min(max, Math.floor(parsed));
  }
  return fallback;
}

export function getSliceTimeoutMs(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 50) {
    return Math.floor(override);
  }
  return readPositiveIntEnv('SLICE_TIMEOUT_MS', DEFAULT_SLICE_TIMEOUT_MS, 50, 600_000);
}

function getMaxConcurrent(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
    return Math.floor(override);
  }
  return readPositiveIntEnv('SLICE_MAX_CONCURRENT', DEFAULT_MAX_CONCURRENT, 1, 16);
}

function getMaxQueue(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
    return Math.floor(override);
  }
  return readPositiveIntEnv('SLICE_MAX_QUEUE', DEFAULT_MAX_QUEUE, 0, 32);
}

function safeLogFilename(name: string): string {
  return name.replace(/[\r\n\t"\\]/g, '_').slice(0, 80) || 'model.stl';
}

function resolveDefaultWorkerPath(): { workerPath: string; execArgv: string[] } {
  const selfPath = fileURLToPath(import.meta.url);
  const isTsRuntime = selfPath.endsWith('.ts');
  const workerPath = path.join(path.dirname(selfPath), isTsRuntime ? 'sliceWorker.ts' : 'sliceWorker.js');
  // Strip any inspector/debug flags so forked workers never collide on --inspect ports
  const execArgv = isTsRuntime
    ? process.execArgv.filter((arg) => !/^--(inspect|debug)/i.test(arg))
    : [];
  return { workerPath, execArgv };
}

function forceKillWorker(child: ChildProcess): void {
  const pid = child.pid;
  if (pid && process.platform !== 'win32') {
    try {
      // Negative PID kills the worker's entire process group (including external slicer child if any)
      process.kill(-pid, 'SIGKILL');
      return;
    } catch {
      // Fall through to direct child kill
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {}
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

// Ensure no child slice workers outlive the parent server process
process.on('exit', () => {
  for (const child of activeWorkers) {
    forceKillWorker(child);
  }
  activeWorkers.clear();
});

function pruneOldJobs(): void {
  if (jobRegistry.size <= MAX_SAVED_JOBS) return;
  const sorted = [...jobRegistry.values()].sort((a, b) => a.createdAt - b.createdAt);
  while (sorted.length > MAX_SAVED_JOBS) {
    const oldest = sorted.shift()!;
    jobRegistry.delete(oldest.jobId);
    safeUnlink(path.join(JOBS_DIR, `${oldest.jobId}.gcode`));
  }
}

function releaseSlot(): void {
  activeCount = Math.max(0, activeCount - 1);
  const next = waitQueue.shift();
  if (next) {
    if (next.signal && next.onAbort) {
      next.signal.removeEventListener('abort', next.onAbort);
    }
    activeCount += 1;
    next.start();
  }
}

function acquireSlot(
  jobId: string,
  safeLogName: string,
  options: SliceExecutionOptions,
): Promise<void> {
  const maxConcurrent = getMaxConcurrent(options.maxConcurrent);
  const maxQueue = getMaxQueue(options.maxQueue);

  if (options.signal?.aborted) {
    return Promise.reject(new SliceCancelledError());
  }

  if (activeCount < maxConcurrent) {
    activeCount += 1;
    return Promise.resolve();
  }

  if (waitQueue.length >= maxQueue) {
    console.warn(
      `[slicer] rejected job=${jobId} file="${safeLogName}" reason=busy active=${activeCount} queued=${waitQueue.length}`,
    );
    return Promise.reject(new SliceBusyError());
  }

  return new Promise<void>((resolve, reject) => {
    const task: QueuedSliceTask = {
      jobId,
      safeLogName,
      signal: options.signal,
      start: () => resolve(),
      reject,
    };

    if (options.signal) {
      const onAbort = () => {
        const idx = waitQueue.indexOf(task);
        if (idx !== -1) {
          waitQueue.splice(idx, 1);
          console.warn(`[slicer] cancelled job=${jobId} file="${safeLogName}" stage=queued`);
          reject(new SliceCancelledError());
        }
      };
      task.onAbort = onAbort;
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    waitQueue.push(task);
  });
}

export async function sliceModelBuffer(
  modelBuffer: Buffer, originalName: string, settings: SliceSettings, options: SliceExecutionOptions = {},
): Promise<SliceResult> {
  const result = await runWorker('slice', modelBuffer, originalName, settings, options);
  if (!('jobId' in result)) throw new SlicerError('Missing slice result.', 500, 'WORKER_ERROR');
  return result;
}

export function checkPrintability(
  modelBuffer: Buffer, originalName: string, settings: SliceSettings, options: SliceExecutionOptions = {},
): Promise<PrintabilityCheck> {
  return runWorker('check', modelBuffer, originalName, settings, options);
}

type WorkerSuccess = Exclude<SliceWorkerResponse, { type: 'error' }>;

function workerSettings() {
  // Extract ONLY non-secret slicer fields from settings — never pass API keys to workers
  const fullSettings = loadSettings();
  return {
    machineType: fullSettings.machineType,
    customStartGcode: fullSettings.customStartGcode,
    customEndGcode: fullSettings.customEndGcode,
    useSampleOverrides: fullSettings.useSampleOverrides,
    spoolCostPerKgUsd: fullSettings.spoolCostPerKgUsd,
    slicerPreference: fullSettings.slicerPreference,
    externalSlicerPath: fullSettings.externalSlicerPath,
  };
}

async function runWorker(
  operation: 'slice' | 'check',
  modelBuffer: Buffer,
  originalName: string,
  rawSettings: SliceSettings,
  options: SliceExecutionOptions = {},
): Promise<SliceResult | PrintabilityCheck> {
  if (!modelBuffer || modelBuffer.length === 0) {
    throw new ModelValidationError('No 3D model data provided to slice.', 400);
  }
  if (modelBuffer.length > MAX_MODEL_FILE_BYTES) {
    throw new ModelValidationError(
      `Model file is too large (${Math.round(modelBuffer.length / (1024 * 1024))} MB). Maximum allowed size is ${Math.round(MAX_MODEL_FILE_BYTES / (1024 * 1024))} MB.`,
      413,
      'LIMIT_ERROR',
    );
  }

  const settings = validateSliceSettings(rawSettings);
  const appSettings = operation === 'slice' ? workerSettings() : undefined;

  const jobId = crypto.randomBytes(6).toString('hex');
  const filename = sanitizeTinaFilename(originalName);
  const safeLogName = safeLogFilename(originalName);
  const timeoutMs = getSliceTimeoutMs(options.timeoutMs);
  const maxTriangles = options.maxTriangles ?? getMaxTrianglesLimit();

  await acquireSlot(jobId, safeLogName, options);

  const startedAt = Date.now();
  const gcodeTempPath = path.join(JOBS_DIR, `${jobId}.gcode.tmp`);
  const gcodeFinalPath = path.join(JOBS_DIR, `${jobId}.gcode`);

  console.log(
    `[slicer] start ${operation} job=${jobId} file="${safeLogName}" bytes=${modelBuffer.length} preset=${settings.preset} layerHeight=${settings.layerHeight} supports=${settings.supports ?? 'auto'} timeoutMs=${timeoutMs} active=${activeCount} queued=${waitQueue.length}`,
  );

  try {
    const workerOutcome = await new Promise<WorkerSuccess>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new SliceCancelledError());
        return;
      }

      const defaultWorker = resolveDefaultWorkerPath();
      const workerPath = options.workerPath ?? defaultWorker.workerPath;
      const execArgv = options.workerPath
        ? (workerPath.endsWith('.ts')
            ? process.execArgv.filter((arg) => !/^--(inspect|debug)/i.test(arg))
            : [])
        : defaultWorker.execArgv;

      let settled = false;
      let timedOut = false;
      let cancelled = false;
      let stderrTail = '';

      const child = fork(workerPath, [], {
        execArgv,
        serialization: 'advanced',
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      activeWorkers.add(child);
      if (child.pid) {
        options.onWorkerSpawned?.(child.pid);
      }

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-500);
      });

      const cleanup = () => {
        clearTimeout(timer);
        if (options.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
        activeWorkers.delete(child);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        safeUnlink(gcodeTempPath);
        reject(err);
      };

      const finishResolve = (res: WorkerSuccess) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          if (child.connected) child.disconnect();
        } catch {}
        child.unref();
        resolve(res);
      };

      const onAbort = () => {
        if (settled) return;
        cancelled = true;
        const durationMs = Date.now() - startedAt;
        console.warn(
          `[slicer] cancelled job=${jobId} file="${safeLogName}" durationMs=${durationMs} pid=${child.pid ?? 'unknown'}`,
        );
        forceKillWorker(child);
        finishReject(new SliceCancelledError());
      };

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        const durationMs = Date.now() - startedAt;
        console.error(
          `[slicer] timeout job=${jobId} file="${safeLogName}" durationMs=${durationMs} timeoutMs=${timeoutMs} pid=${child.pid ?? 'unknown'}`,
        );
        forceKillWorker(child);
        finishReject(new SliceTimeoutError(timeoutMs));
      }, timeoutMs);
      timer.unref();

      child.on('message', (msg: unknown) => {
        const resp = msg as SliceWorkerResponse | undefined;
        if (!resp || typeof resp !== 'object') return;
        if (resp.type === 'result' || resp.type === 'check') {
          finishResolve(resp);
          return;
        }
        if (resp.type === 'error') {
          const durationMs = Date.now() - startedAt;
          console.error(
            `[slicer] failed job=${jobId} file="${safeLogName}" durationMs=${durationMs} code=${resp.code} status=${resp.statusCode} error="${resp.message}"`,
          );
          finishReject(new SlicerError(resp.message, resp.statusCode || 500, resp.code || 'WORKER_ERROR'));
        }
      });

      child.on('error', (err) => {
        const durationMs = Date.now() - startedAt;
        console.error(
          `[slicer] failed job=${jobId} file="${safeLogName}" durationMs=${durationMs} code=WORKER_ERROR error="${err.message}"`,
        );
        forceKillWorker(child);
        finishReject(new SlicerError(`Slicer worker failed to start: ${err.message}`, 500, 'WORKER_ERROR'));
      });

      child.on('exit', (code, signal) => {
        if (settled) return;
        const durationMs = Date.now() - startedAt;
        if (timedOut) {
          finishReject(new SliceTimeoutError(timeoutMs));
          return;
        }
        if (cancelled) {
          finishReject(new SliceCancelledError());
          return;
        }
        const detail = stderrTail.trim() ? ` (${stderrTail.trim().split('\n')[0]})` : '';
        console.error(
          `[slicer] failed job=${jobId} file="${safeLogName}" durationMs=${durationMs} code=WORKER_EXIT exitCode=${code} signal=${signal}${detail}`,
        );
        finishReject(
          new SlicerError(
            'Slicing failed unexpectedly. Try simplifying the 3D model or adjusting slice settings.',
            500,
            'WORKER_ERROR',
          ),
        );
      });

      const request: SliceWorkerRequest = {
        ...(appSettings ? { type: 'slice', appSettings, gcodeTempPath } : { type: 'check' }),
        jobId,
        modelBuffer: new Uint8Array(modelBuffer.buffer, modelBuffer.byteOffset, modelBuffer.byteLength),
        originalName,
        settings,
        maxTriangles,
        timeoutMs,
      };

      try {
        child.send(request);
      } catch (err) {
        forceKillWorker(child);
        finishReject(
          new SlicerError(
            err instanceof Error ? err.message : 'Failed to send model to slicer worker.',
            500,
            'WORKER_ERROR',
          ),
        );
      }
    });

    if (workerOutcome.type === 'check') {
      const { type, ...check } = workerOutcome;
      return check;
    }
    if (!fs.existsSync(gcodeTempPath)) {
      throw new SlicerError('Slicer worker completed without producing G-code.', 500, 'WORKER_ERROR');
    }
    fs.renameSync(gcodeTempPath, gcodeFinalPath);

    jobRegistry.set(jobId, {
      jobId,
      filename,
      estimatedSeconds: workerOutcome.estimatedSeconds,
      filamentGrams: workerOutcome.filamentGrams,
      createdAt: Date.now(),
    });
    pruneOldJobs();

    const durationMs = Date.now() - startedAt;
    console.log(
      `[slicer] complete job=${jobId} file="${safeLogName}" engine=${workerOutcome.slicerEngine} durationMs=${durationMs} triangles=${workerOutcome.triangleCount} layers=${workerOutcome.layerCount} filamentMm=${workerOutcome.filamentMm}`,
    );

    return {
      jobId,
      filename,
      estimatedSeconds: workerOutcome.estimatedSeconds,
      filamentMm: workerOutcome.filamentMm,
      filamentGrams: workerOutcome.filamentGrams,
      filamentCostUsd: workerOutcome.filamentCostUsd,
      layerCount: workerOutcome.layerCount,
      dimensionsMm: workerOutcome.dimensionsMm,
      fitsBed: workerOutcome.fitsBed,
      overhangPercent: workerOutcome.overhangPercent,
      warnings: workerOutcome.warnings,
      printability: workerOutcome.printability,
      slicerEngine: workerOutcome.slicerEngine,
      preview: workerOutcome.preview,
    };
  } catch (err) {
    safeUnlink(gcodeTempPath);
    throw err;
  } finally {
    releaseSlot();
  }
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
