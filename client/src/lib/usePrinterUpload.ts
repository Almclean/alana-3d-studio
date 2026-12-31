import { MATERIALS } from '@shared/presets';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PrinterConnectionMode, PrinterUploadJobStatus, PrinterUploadPhase } from '@shared/types';
import { api, ApiRequestError } from './api';

export interface UploadSessionView {
  open: boolean;
  active: boolean;
  phase: PrinterUploadPhase;
  uploadId: string | null;
  clientRequestId?: string;
  jobId: string | null;
  filename: string;
  mode: PrinterConnectionMode | null;
  startPrint: boolean;
  nozzleTemp: number;
  bedTemp: number;
  bytesSent: number;
  totalBytes: number;
  percent: number;
  attempt: number;
  maxAttempts: number;
  nextRetryAt?: number;
  statusDetail: string;
  message?: string;
  error?: string;
  canRetry: boolean;
  alreadyPrinting?: boolean;
  uncertainOutcome?: boolean;
  reconnecting: boolean;
  startedAt: number;
}

interface UsePrinterUploadOptions {
  onTerminal?: (job: PrinterUploadJobStatus) => void;
}

function createClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function isTerminalPhase(phase: PrinterUploadPhase): boolean {
  return phase === 'done' || phase === 'failed' || phase === 'cancelled';
}

function jobToSession(
  job: PrinterUploadJobStatus,
  prev: UploadSessionView | null,
  open: boolean,
  temps?: { nozzleTemp: number; bedTemp: number },
): UploadSessionView {
  return {
    open,
    active: !isTerminalPhase(job.phase),
    phase: job.phase,
    uploadId: job.uploadId,
    jobId: job.jobId,
    filename: job.filename,
    mode: job.mode,
    startPrint: job.startPrint,
    nozzleTemp: temps?.nozzleTemp ?? prev?.nozzleTemp ?? MATERIALS.PLA.nozzleTemp,
    bedTemp: temps?.bedTemp ?? prev?.bedTemp ?? MATERIALS.PLA.bedTemp,
    bytesSent: job.bytesSent,
    totalBytes: job.totalBytes,
    percent: job.percent,
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    nextRetryAt: job.nextRetryAt,
    statusDetail: job.statusDetail,
    message: job.message,
    error: job.error,
    canRetry: job.canRetry,
    alreadyPrinting: job.alreadyPrinting,
    uncertainOutcome: job.uncertainOutcome,
    reconnecting: false,
    startedAt: job.startedAt,
  };
}

export function usePrinterUpload(options: UsePrinterUploadOptions = {}) {
  const [session, setSession] = useState<UploadSessionView | null>(null);
  const onTerminalRef = useRef(options.onTerminal);
  onTerminalRef.current = options.onTerminal;

  const activeUploadIdRef = useRef<string | null>(null);
  const terminalNotifiedRef = useRef<Set<string>>(new Set());
  const eventSourceRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const pollFailuresRef = useRef(0);
  const mountedRef = useRef(true);

  const stopTracking = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    pollFailuresRef.current = 0;
  }, []);

  const applyJobUpdate = useCallback((
    job: PrinterUploadJobStatus,
    forceOpen?: boolean,
    temps?: { nozzleTemp: number; bedTemp: number },
  ) => {
    if (!mountedRef.current) return;

    setSession((prev) => {
      const nextOpen = forceOpen !== undefined ? forceOpen : (prev?.open ?? true);
      return jobToSession(job, prev, nextOpen, temps);
    });

    if (isTerminalPhase(job.phase)) {
      if (activeUploadIdRef.current === job.uploadId) {
        activeUploadIdRef.current = null;
      }
      stopTracking();
      if (!terminalNotifiedRef.current.has(job.uploadId)) {
        terminalNotifiedRef.current.add(job.uploadId);
        onTerminalRef.current?.(job);
      }
    }
  }, [stopTracking]);

  const pollOnce = useCallback(async (uploadId: string, scheduleNext: boolean) => {
    if (!mountedRef.current || activeUploadIdRef.current !== uploadId) return;
    try {
      const latest = await api.getPrinterUpload(uploadId);
      if (!mountedRef.current || activeUploadIdRef.current !== uploadId) return;
      pollFailuresRef.current = 0;
      applyJobUpdate(latest);
      if (scheduleNext && !isTerminalPhase(latest.phase) && activeUploadIdRef.current === uploadId) {
        pollTimerRef.current = window.setTimeout(() => {
          void pollOnce(uploadId, true);
        }, 550);
      }
    } catch (err) {
      if (!mountedRef.current || activeUploadIdRef.current !== uploadId) return;
      if (err instanceof ApiRequestError && err.status === 404) {
        activeUploadIdRef.current = null;
        stopTracking();
        setSession((prev) => prev && prev.uploadId === uploadId
          ? {
              ...prev,
              active: false,
              phase: 'failed',
              reconnecting: false,
              canRetry: Boolean(prev.jobId),
              error: 'Upload session expired on the server. Check the printer before retrying.',
              statusDetail: 'Upload session expired.',
            }
          : prev);
        return;
      }
      pollFailuresRef.current += 1;
      setSession((prev) => (prev && prev.uploadId === uploadId ? { ...prev, reconnecting: true } : prev));
      if (scheduleNext && activeUploadIdRef.current === uploadId) {
        const backoff = Math.min(2500, 600 + pollFailuresRef.current * 450);
        pollTimerRef.current = window.setTimeout(() => {
          void pollOnce(uploadId, true);
        }, backoff);
      }
    }
  }, [applyJobUpdate, stopTracking]);

  const startTracking = useCallback((uploadId: string) => {
    stopTracking();
    activeUploadIdRef.current = uploadId;

    const switchToPolling = () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      if (!mountedRef.current || activeUploadIdRef.current !== uploadId) return;
      if (pollTimerRef.current !== null) return;
      pollTimerRef.current = window.setTimeout(() => {
        pollTimerRef.current = null;
        void pollOnce(uploadId, true);
      }, 350);
    };

    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(`/api/printer/uploads/${encodeURIComponent(uploadId)}/events`);
        eventSourceRef.current = es;

        const handleMessage = (ev: MessageEvent) => {
          if (!mountedRef.current || activeUploadIdRef.current !== uploadId) return;
          try {
            const parsed = JSON.parse(ev.data) as PrinterUploadJobStatus;
            pollFailuresRef.current = 0;
            applyJobUpdate(parsed);
          } catch {}
        };

        es.addEventListener('progress', handleMessage as EventListener);
        es.onmessage = handleMessage;

        es.onerror = () => {
          if (!mountedRef.current || activeUploadIdRef.current !== uploadId) return;
          // Switch to resilient JSON polling whenever SSE drops (e.g. Safari/iOS background or Wi-Fi hiccup).
          setSession((prev) => (prev && prev.uploadId === uploadId && prev.active ? { ...prev, reconnecting: true } : prev));
          switchToPolling();
        };
        return;
      } catch {
        // Fall through to polling
      }
    }

    switchToPolling();
  }, [applyJobUpdate, pollOnce, stopTracking]);

  // Recover immediately when iPad/phone wakes from sleep or network comes back online.
  useEffect(() => {
    const syncNow = () => {
      const uid = activeUploadIdRef.current;
      if (!uid) return;
      if (document.visibilityState === 'hidden') return;
      void pollOnce(uid, eventSourceRef.current === null);
    };
    window.addEventListener('online', syncNow);
    document.addEventListener('visibilitychange', syncNow);
    return () => {
      window.removeEventListener('online', syncNow);
      document.removeEventListener('visibilitychange', syncNow);
    };
  }, [pollOnce]);

  // On initial mount, re-attach if a server upload is already running (e.g. page reload on iPad).
  useEffect(() => {
    mountedRef.current = true;
    void api.getActivePrinterUpload()
      .then(({ upload }) => {
        if (!mountedRef.current || !upload) return;
        applyJobUpdate(upload, true);
        if (!isTerminalPhase(upload.phase)) {
          startTracking(upload.uploadId);
        }
      })
      .catch(() => {});

    return () => {
      mountedRef.current = false;
      activeUploadIdRef.current = null;
      stopTracking();
    };
  }, [applyJobUpdate, startTracking, stopTracking]);

  const beginSlicing = useCallback((filename: string, startPrint = true, nozzleTemp = MATERIALS.PLA.nozzleTemp, bedTemp = MATERIALS.PLA.bedTemp) => {
    stopTracking();
    activeUploadIdRef.current = null;
    setSession({
      open: true,
      active: true,
      phase: 'slicing',
      uploadId: null,
      jobId: null,
      filename,
      mode: null,
      startPrint,
      nozzleTemp,
      bedTemp,
      bytesSent: 0,
      totalBytes: 0,
      percent: 0,
      attempt: 1,
      maxAttempts: 3,
      statusDetail: 'Slicing 3D layers for Tina 2 Plus v3…',
      canRetry: false,
      reconnecting: false,
      startedAt: Date.now(),
    });
  }, [stopTracking]);

  const failSlicing = useCallback((errorMessage: string) => {
    setSession((prev) => {
      if (!prev || prev.phase !== 'slicing') return prev;
      return {
        ...prev,
        active: false,
        phase: 'failed',
        error: errorMessage,
        statusDetail: errorMessage,
        canRetry: true,
      };
    });
  }, []);

  const clearSlicing = useCallback(() => {
    setSession((prev) => (prev && prev.phase === 'slicing' ? null : prev));
  }, []);

  const startUpload = useCallback(async (params: {
    jobId: string;
    filename: string;
    startPrint?: boolean;
    nozzleTemp?: number;
    bedTemp?: number;
    retryOfUploadId?: string;
    clientRequestId?: string;
    verifyBeforeSend?: boolean;
  }): Promise<PrinterUploadJobStatus | null> => {
    const startPrint = params.startPrint !== false;
    const nozzleTemp = params.nozzleTemp ?? MATERIALS.PLA.nozzleTemp;
    const bedTemp = params.bedTemp ?? MATERIALS.PLA.bedTemp;
    const clientRequestId = params.clientRequestId || createClientRequestId();

    setSession({
      open: true,
      active: true,
      phase: 'uploading',
      uploadId: null,
      clientRequestId,
      jobId: params.jobId,
      filename: params.filename,
      mode: null,
      startPrint,
      nozzleTemp,
      bedTemp,
      bytesSent: 0,
      totalBytes: 0,
      percent: 0,
      attempt: 1,
      maxAttempts: 3,
      statusDetail: params.retryOfUploadId || params.verifyBeforeSend
        ? 'Checking Tina 2 Plus state before retrying…'
        : 'Starting upload to Tina 2 Plus v3…',
      canRetry: false,
      reconnecting: false,
      startedAt: Date.now(),
    });

    try {
      const { upload } = await api.startPrinterUpload(
        params.jobId,
        startPrint,
        nozzleTemp,
        bedTemp,
        params.retryOfUploadId,
        { clientRequestId, verifyBeforeSend: params.verifyBeforeSend },
      );
      applyJobUpdate(upload, true, { nozzleTemp, bedTemp });
      if (!isTerminalPhase(upload.phase)) {
        startTracking(upload.uploadId);
      }
      return upload;
    } catch (err) {
      // If another upload is already active on this printer, attach cleanly to it instead of breaking.
      if (err instanceof ApiRequestError && err.status === 409 && err.activeUploadId) {
        try {
          const existing = await api.getPrinterUpload(err.activeUploadId);
          applyJobUpdate(existing, true);
          if (!isTerminalPhase(existing.phase)) {
            startTracking(existing.uploadId);
          }
          return existing;
        } catch {}
      }

      // If POST /api/printer/uploads failed with a transport error (e.g. iPad Wi-Fi drop before receiving the 202),
      // the server may have already started the upload. Try attaching to an active upload first, and preserve
      // clientRequestId so tapping Retry deduplicates on the server instead of starting a second print.
      const isLostResponse = !(err instanceof ApiRequestError);
      if (isLostResponse) {
        try {
          const { upload: active } = await api.getActivePrinterUpload();
          if (active && active.jobId === params.jobId) {
            applyJobUpdate(active, true, { nozzleTemp, bedTemp });
            if (!isTerminalPhase(active.phase)) {
              startTracking(active.uploadId);
            }
            return active;
          }
        } catch {}
      }

      const msg = err instanceof Error ? err.message : 'Could not send to printer';
      setSession((prev) => ({
        open: true,
        active: false,
        phase: 'failed',
        uploadId: prev?.uploadId ?? null,
        clientRequestId: isLostResponse ? clientRequestId : undefined,
        jobId: params.jobId,
        filename: params.filename,
        mode: prev?.mode ?? null,
        startPrint,
        nozzleTemp,
        bedTemp,
        bytesSent: 0,
        totalBytes: 0,
        percent: 0,
        attempt: 1,
        maxAttempts: 3,
        statusDetail: msg,
        error: msg,
        canRetry: true,
        uncertainOutcome: isLostResponse && startPrint,
        reconnecting: false,
        startedAt: prev?.startedAt ?? Date.now(),
      }));
      return null;
    }
  }, [applyJobUpdate, startTracking]);

  const cancelUpload = useCallback(async () => {
    const uid = activeUploadIdRef.current;
    if (!uid) return;
    try {
      const updated = await api.cancelPrinterUpload(uid);
      applyJobUpdate(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not cancel upload.';
      setSession((prev) => (prev ? { ...prev, statusDetail: msg } : prev));
    }
  }, [applyJobUpdate]);

  const closeModal = useCallback(() => {
    setSession((prev) => {
      if (!prev) return null;
      if (!prev.active) {
        return null;
      }
      // Keep tracking active upload in background so UI never breaks or overlaps.
      return { ...prev, open: false };
    });
  }, []);

  const reopenModal = useCallback(() => {
    setSession((prev) => (prev ? { ...prev, open: true } : prev));
  }, []);

  return {
    session,
    beginSlicing,
    failSlicing,
    clearSlicing,
    startUpload,
    cancelUpload,
    closeModal,
    reopenModal,
  };
}
