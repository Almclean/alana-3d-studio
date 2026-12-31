import { MATERIALS } from '../../../shared/presets.js';
import { randomUUID } from 'node:crypto';
import type { PrinterStatus, PrinterUploadJobStatus } from '../../../shared/types.js';
import { loadSettings } from '../config/settingsStore.js';
import { getJobGcode } from '../slicer/slicerService.js';
import {
  DEFAULT_UPLOAD_MAX_ATTEMPTS,
  DuplicatePrintGuardError,
  getActivePrinterUploadId,
  getPrinterLockKey,
  getWifiPrinterStatus,
  PrinterUploadBusyError,
  UploadAttemptError,
  UploadCancelledError,
  uploadGcodeToWifiPrinter,
  type UploadGcodeOptions,
} from './tinaWifiClient.js';
import { getVirtualPrinterStatus, startVirtualPrint } from './virtualPrinter.js';

export type PrinterUploadDefaults = Omit<
  UploadGcodeOptions,
  'uploadId' | 'signal' | 'onEvent' | 'verifyBeforeFirstAttempt' | 'previousUncertainOutcome'
>;

export class UploadManagerError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly activeUploadId?: string;

  constructor(message: string, statusCode: number, code = 'UPLOAD_ERROR', activeUploadId?: string) {
    super(message);
    this.name = 'UploadManagerError';
    this.statusCode = statusCode;
    this.code = code;
    this.activeUploadId = activeUploadId;
  }
}

interface InternalUploadJob {
  job: PrinterUploadJobStatus;
  printerKey: string | null;
  clientRequestId?: string;
  hadFullSendAttempt: boolean;
  controller: AbortController;
  listeners: Set<(status: PrinterUploadJobStatus) => void>;
  completion: Promise<void>;
  finalError?: Error;
}

interface RecentOutcome {
  filename: string;
  state: 'started' | 'done' | 'failed' | 'cancelled';
  uncertainOutcome: boolean;
  at: number;
}

const MAX_JOBS = 50;
const JOB_TTL_MS = 15 * 60 * 1000;
const RECENT_OUTCOME_TTL_MS = 10 * 60 * 1000;

const jobs = new Map<string, InternalUploadJob>();
const activeByPrinter = new Map<string, string>();
const recentOutcomes = new Map<string, RecentOutcome>();
const uploadsByClientRequestId = new Map<string, string>();

function isTerminalPhase(phase: PrinterUploadJobStatus['phase']): boolean {
  return phase === 'done' || phase === 'failed' || phase === 'cancelled';
}

function pruneState(): void {
  const now = Date.now();
  for (const [id, entry] of jobs) {
    if (entry.job.finishedAt && now - entry.job.finishedAt > JOB_TTL_MS) {
      if (entry.clientRequestId && uploadsByClientRequestId.get(entry.clientRequestId) === id) {
        uploadsByClientRequestId.delete(entry.clientRequestId);
      }
      jobs.delete(id);
    }
  }
  while (jobs.size > MAX_JOBS) {
    let oldestId: string | null = null;
    let oldestStarted = Infinity;
    for (const [id, entry] of jobs) {
      if (isTerminalPhase(entry.job.phase) && entry.job.startedAt < oldestStarted) {
        oldestStarted = entry.job.startedAt;
        oldestId = id;
      }
    }
    if (!oldestId) break;
    const removed = jobs.get(oldestId);
    if (removed?.clientRequestId && uploadsByClientRequestId.get(removed.clientRequestId) === oldestId) {
      uploadsByClientRequestId.delete(removed.clientRequestId);
    }
    jobs.delete(oldestId);
  }
  for (const [key, item] of recentOutcomes) {
    if (now - item.at > RECENT_OUTCOME_TTL_MS) {
      recentOutcomes.delete(key);
    }
  }
}

function snapshot(entry: InternalUploadJob): PrinterUploadJobStatus {
  return {
    ...entry.job,
    printerStatus: entry.job.printerStatus ? { ...entry.job.printerStatus } : undefined,
  };
}

function notify(entry: InternalUploadJob): void {
  const snap = snapshot(entry);
  for (const listener of entry.listeners) {
    try {
      listener(snap);
    } catch {}
  }
}

export interface StartPrinterUploadParams {
  jobId: string;
  startPrint?: boolean;
  nozzleTemp?: number;
  bedTemp?: number;
  retryOfUploadId?: string;
  clientRequestId?: string;
  verifyBeforeSend?: boolean;
}

export function startPrinterUpload(
  params: StartPrinterUploadParams,
  defaultOptions: PrinterUploadDefaults = {},
): PrinterUploadJobStatus {
  pruneState();

  const jobId = String(params.jobId || '').trim();
  const startPrint = params.startPrint !== false;
  const nozzleTemp = Number(params.nozzleTemp || MATERIALS.PLA.nozzleTemp);
  const bedTemp = Number(params.bedTemp || MATERIALS.PLA.bedTemp);
  const clientRequestId =
    typeof params.clientRequestId === 'string' && params.clientRequestId.trim()
      ? params.clientRequestId.trim().slice(0, 120)
      : undefined;

  // Idempotency: if the browser retried the exact same POST after losing the initial response,
  // return the existing upload job (running or already finished) instead of starting a duplicate print.
  if (clientRequestId) {
    const existingForReq = uploadsByClientRequestId.get(clientRequestId);
    if (existingForReq) {
      const existingEntry = jobs.get(existingForReq);
      if (existingEntry && existingEntry.job.jobId === jobId) {
        return snapshot(existingEntry);
      }
    }
  }

  const found = getJobGcode(jobId);
  if (!found) {
    throw new UploadManagerError('Sliced job not found — slice the model first!', 404, 'JOB_NOT_FOUND');
  }

  const s = loadSettings();
  const now = Date.now();
  const uploadId = randomUUID();
  const controller = new AbortController();

  if (s.printerMode === 'virtual') {
    startVirtualPrint(found.meta.filename, found.meta.estimatedSeconds, nozzleTemp, bedTemp);
    const virtualStatus = getVirtualPrinterStatus();
    const message = startPrint
      ? `Started virtual print of ${found.meta.filename}!`
      : `Uploaded ${found.meta.filename} to virtual TF card.`;
    const entry: InternalUploadJob = {
      printerKey: null,
      clientRequestId,
      hadFullSendAttempt: true,
      controller,
      listeners: new Set(),
      completion: Promise.resolve(),
      job: {
        uploadId,
        jobId,
        filename: found.meta.filename,
        mode: 'virtual',
        startPrint,
        phase: 'done',
        bytesSent: found.gcode.length,
        totalBytes: found.gcode.length,
        percent: 100,
        attempt: 1,
        maxAttempts: 1,
        statusDetail: message,
        message,
        canRetry: false,
        startedAt: now,
        updatedAt: now,
        finishedAt: now,
        printerStatus: virtualStatus,
      },
    };
    jobs.set(uploadId, entry);
    if (clientRequestId) uploadsByClientRequestId.set(clientRequestId, uploadId);
    return snapshot(entry);
  }

  if (!s.printerHost || !s.printerHost.trim()) {
    throw new UploadManagerError(
      'No printer IP configured yet. Open Settings or switch to Virtual Printer Demo Mode.',
      400,
      'NO_PRINTER_HOST',
    );
  }

  const printerKey = getPrinterLockKey(s.printerHost, s.printerPort);
  const existingId = activeByPrinter.get(printerKey) ?? getActivePrinterUploadId(s.printerHost, s.printerPort);
  if (existingId) {
    throw new PrinterUploadBusyError(existingId, printerKey);
  }

  const outcomeKey = `${printerKey}:${jobId}`;
  const prevJob = params.retryOfUploadId ? jobs.get(params.retryOfUploadId)?.job : undefined;
  const prevOutcome = recentOutcomes.get(outcomeKey);
  const verifyBeforeFirstAttempt = Boolean(
    startPrint && (params.retryOfUploadId || params.verifyBeforeSend || prevOutcome),
  );
  const previousUncertainOutcome = Boolean(
    prevJob?.uncertainOutcome || prevOutcome?.uncertainOutcome,
  );

  const maxAttempts = Math.max(1, Math.floor(defaultOptions.maxAttempts ?? DEFAULT_UPLOAD_MAX_ATTEMPTS));

  let resolveCompletion!: () => void;
  const completion = new Promise<void>((resolve) => {
    resolveCompletion = resolve;
  });

  const entry: InternalUploadJob = {
    printerKey,
    clientRequestId,
    hadFullSendAttempt: false,
    controller,
    listeners: new Set(),
    completion,
    job: {
      uploadId,
      jobId,
      filename: found.meta.filename,
      mode: 'wifi',
      startPrint,
      phase: verifyBeforeFirstAttempt ? 'retrying' : 'uploading',
      bytesSent: 0,
      totalBytes: found.gcode.length,
      percent: 0,
      attempt: 1,
      maxAttempts,
      statusDetail: verifyBeforeFirstAttempt
        ? 'Checking Tina 2 Plus state before sending…'
        : 'Connecting to Tina 2 Plus v3…',
      canRetry: false,
      startedAt: now,
      updatedAt: now,
    },
  };

  jobs.set(uploadId, entry);
  activeByPrinter.set(printerKey, uploadId);
  if (clientRequestId) uploadsByClientRequestId.set(clientRequestId, uploadId);
  if (startPrint) {
    recentOutcomes.set(outcomeKey, {
      filename: found.meta.filename,
      state: 'started',
      uncertainOutcome: previousUncertainOutcome,
      at: now,
    });
  }

  void (async () => {
    try {
      const result = await uploadGcodeToWifiPrinter(
        s.printerHost,
        s.printerPort,
        s.printerApiKey,
        found.meta.filename,
        found.gcode,
        startPrint,
        {
          ...defaultOptions,
          uploadId,
          signal: controller.signal,
          verifyBeforeFirstAttempt,
          previousUncertainOutcome,
          onEvent: (evt) => {
            if (isTerminalPhase(entry.job.phase)) return;
            if (evt.phase === 'waiting') {
              entry.hadFullSendAttempt = true;
            }
            entry.job.phase = evt.phase;
            entry.job.bytesSent = evt.bytesSent;
            entry.job.totalBytes = evt.totalBytes;
            entry.job.percent = evt.percent;
            entry.job.attempt = evt.attempt;
            entry.job.maxAttempts = evt.maxAttempts;
            entry.job.retryDelayMs = evt.retryDelayMs;
            entry.job.nextRetryAt = evt.nextRetryAt;
            entry.job.statusDetail = evt.statusDetail;
            entry.job.updatedAt = Date.now();
            notify(entry);
          },
        },
      );

      let printerStatus: PrinterStatus | undefined;
      try {
        printerStatus = await getWifiPrinterStatus(s.printerHost, s.printerPort, s.printerApiKey);
      } catch {}

      const doneAt = Date.now();
      if (startPrint) {
        // Keep a short-lived record of this completed print so a lost-response resend or immediate re-tap
        // always checks printer state before starting another print of the same sliced job.
        recentOutcomes.set(outcomeKey, {
          filename: found.meta.filename,
          state: 'done',
          uncertainOutcome: true,
          at: doneAt,
        });
      }
      entry.job.phase = 'done';
      entry.job.bytesSent = entry.job.totalBytes;
      entry.job.percent = 100;
      entry.job.retryDelayMs = undefined;
      entry.job.nextRetryAt = undefined;
      entry.job.statusDetail = result.message;
      entry.job.message = result.message;
      entry.job.alreadyPrinting = Boolean(result.alreadyStarted);
      entry.job.uncertainOutcome = false;
      entry.job.canRetry = false;
      entry.job.updatedAt = doneAt;
      entry.job.finishedAt = doneAt;
      entry.job.printerStatus = printerStatus;
      notify(entry);
    } catch (err) {
      const failAt = Date.now();
      const errorObj = err instanceof Error ? err : new Error(String(err));
      entry.finalError = errorObj;

      if (err instanceof UploadCancelledError || controller.signal.aborted) {
        const uncertainAfterCancel = Boolean(startPrint && entry.hadFullSendAttempt);
        if (startPrint) {
          recentOutcomes.set(outcomeKey, {
            filename: found.meta.filename,
            state: 'cancelled',
            uncertainOutcome: uncertainAfterCancel,
            at: failAt,
          });
        }
        entry.job.phase = 'cancelled';
        entry.job.error = errorObj.message;
        entry.job.statusDetail = 'Upload cancelled.';
        entry.job.retryDelayMs = undefined;
        entry.job.nextRetryAt = undefined;
        entry.job.uncertainOutcome = uncertainAfterCancel;
        entry.job.canRetry = true;
        entry.job.updatedAt = failAt;
        entry.job.finishedAt = failAt;
        notify(entry);
      } else {
        const alreadyPrinting = err instanceof DuplicatePrintGuardError ? err.alreadyPrinting : false;
        const uncertainOutcome =
          err instanceof DuplicatePrintGuardError
            ? err.uncertainOutcome
            : Boolean(startPrint && (entry.hadFullSendAttempt || (err instanceof UploadAttemptError && err.allBytesSent)));

        if (startPrint) {
          recentOutcomes.set(outcomeKey, {
            filename: found.meta.filename,
            state: 'failed',
            uncertainOutcome,
            at: failAt,
          });
        }

        entry.job.phase = 'failed';
        entry.job.error = errorObj.message;
        entry.job.statusDetail = errorObj.message;
        entry.job.retryDelayMs = undefined;
        entry.job.nextRetryAt = undefined;
        entry.job.alreadyPrinting = alreadyPrinting;
        entry.job.uncertainOutcome = uncertainOutcome;
        entry.job.canRetry = !alreadyPrinting;
        entry.job.updatedAt = failAt;
        entry.job.finishedAt = failAt;
        notify(entry);
      }
    } finally {
      if (activeByPrinter.get(printerKey) === uploadId) {
        activeByPrinter.delete(printerKey);
      }
      resolveCompletion();
    }
  })();

  return snapshot(entry);
}

export function getPrinterUpload(uploadId: string): PrinterUploadJobStatus | null {
  const entry = jobs.get(uploadId);
  if (!entry) return null;
  return snapshot(entry);
}

export function getActivePrinterUpload(): PrinterUploadJobStatus | null {
  for (const uploadId of activeByPrinter.values()) {
    const entry = jobs.get(uploadId);
    if (entry && !isTerminalPhase(entry.job.phase)) {
      return snapshot(entry);
    }
  }
  return null;
}

export function subscribePrinterUpload(
  uploadId: string,
  listener: (status: PrinterUploadJobStatus) => void,
): (() => void) | null {
  const entry = jobs.get(uploadId);
  if (!entry) return null;
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

export function cancelPrinterUpload(uploadId: string): PrinterUploadJobStatus | null {
  const entry = jobs.get(uploadId);
  if (!entry) return null;
  if (isTerminalPhase(entry.job.phase)) {
    return snapshot(entry);
  }
  if (entry.job.phase === 'waiting') {
    throw new UploadManagerError(
      'All G-code data has already been sent to the printer — waiting for its reply.',
      409,
      'UPLOAD_ALREADY_SENT',
    );
  }
  const now = Date.now();
  const uncertainAfterCancel = Boolean(entry.job.startPrint && entry.hadFullSendAttempt);
  if (entry.job.startPrint && entry.printerKey) {
    recentOutcomes.set(`${entry.printerKey}:${entry.job.jobId}`, {
      filename: entry.job.filename,
      state: 'cancelled',
      uncertainOutcome: uncertainAfterCancel,
      at: now,
    });
  }
  entry.job.phase = 'cancelled';
  entry.job.statusDetail = 'Upload cancelled.';
  entry.job.error = 'Upload cancelled.';
  entry.job.retryDelayMs = undefined;
  entry.job.nextRetryAt = undefined;
  entry.job.uncertainOutcome = uncertainAfterCancel;
  entry.job.canRetry = true;
  entry.job.updatedAt = now;
  entry.job.finishedAt = now;
  notify(entry);
  entry.controller.abort();
  return snapshot(entry);
}

export async function waitForPrinterUpload(uploadId: string): Promise<PrinterUploadJobStatus> {
  const entry = jobs.get(uploadId);
  if (!entry) {
    throw new UploadManagerError('Upload job not found.', 404, 'UPLOAD_NOT_FOUND');
  }
  await entry.completion;
  if (entry.finalError) {
    throw entry.finalError;
  }
  return snapshot(entry);
}

export function clearRecentUploadOutcomesForTest(): void {
  recentOutcomes.clear();
  uploadsByClientRequestId.clear();
}
