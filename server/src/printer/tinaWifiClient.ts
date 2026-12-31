import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import type { DiscoveredPrinter, PrinterStateText, PrinterStatus } from '../../../shared/types.js';

const DEFAULT_WIIBUILDER_KEY = '097EBEDA13A1402BB2D07505874E6414';

export const DEFAULT_UPLOAD_STALL_TIMEOUT_MS = 25_000;
export const DEFAULT_UPLOAD_TOTAL_TIMEOUT_MS = 300_000;
export const DEFAULT_UPLOAD_MAX_ATTEMPTS = 3;
export const DEFAULT_UPLOAD_RETRY_DELAYS_MS = [3_000, 6_000] as const;
export const DEFAULT_UPLOAD_CHUNK_BYTES = 16 * 1024;
export const DEFAULT_PROBE_TIMEOUT_MS = 3_000;

let activeUploads = 0;
const activePrinterUploads = new Map<string, string>();
let lastKnownStatus: PrinterStatus | null = null;
const versionCache = new Map<string, string>();

export class PrinterUploadBusyError extends Error {
  readonly statusCode = 409;
  readonly code = 'UPLOAD_BUSY';
  readonly activeUploadId: string;
  readonly printerKey: string;

  constructor(activeUploadId: string, printerKey: string) {
    super('An upload is already in progress for this printer. Wait for it to finish before starting another.');
    this.name = 'PrinterUploadBusyError';
    this.activeUploadId = activeUploadId;
    this.printerKey = printerKey;
  }
}

export class UploadCancelledError extends Error {
  readonly code = 'UPLOAD_CANCELLED';
  readonly retryable = false;

  constructor(message = 'Upload cancelled.') {
    super(message);
    this.name = 'UploadCancelledError';
  }
}

export class DuplicatePrintGuardError extends Error {
  readonly code = 'DUPLICATE_PRINT_GUARD';
  readonly retryable = false;
  readonly alreadyPrinting: boolean;
  readonly uncertainOutcome: boolean;

  constructor(message: string, opts: { alreadyPrinting?: boolean; uncertainOutcome?: boolean } = {}) {
    super(message);
    this.name = 'DuplicatePrintGuardError';
    this.alreadyPrinting = Boolean(opts.alreadyPrinting);
    this.uncertainOutcome = Boolean(opts.uncertainOutcome);
  }
}

export class UploadAttemptError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly allBytesSent: boolean;
  readonly bytesSent: number;
  readonly totalBytes: number;
  readonly statusCode?: number;

  constructor(
    message: string,
    opts: {
      code: string;
      retryable: boolean;
      allBytesSent: boolean;
      bytesSent: number;
      totalBytes: number;
      statusCode?: number;
    },
  ) {
    super(message);
    this.name = 'UploadAttemptError';
    this.code = opts.code;
    this.retryable = opts.retryable;
    this.allBytesSent = opts.allBytesSent;
    this.bytesSent = opts.bytesSent;
    this.totalBytes = opts.totalBytes;
    this.statusCode = opts.statusCode;
  }
}

export interface UploadProgressEvent {
  phase: 'uploading' | 'waiting' | 'retrying';
  bytesSent: number;
  totalBytes: number;
  percent: number;
  attempt: number;
  maxAttempts: number;
  retryDelayMs?: number;
  nextRetryAt?: number;
  statusDetail: string;
}

export interface UploadGcodeOptions {
  uploadId?: string;
  stallTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxAttempts?: number;
  retryDelaysMs?: readonly number[];
  probeTimeoutMs?: number;
  chunkBytes?: number;
  verifyBeforeFirstAttempt?: boolean;
  previousUncertainOutcome?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: UploadProgressEvent) => void;
}

export interface UploadGcodeResult {
  ok: boolean;
  message: string;
  attempts: number;
  alreadyStarted?: boolean;
}

export interface WifiPrinterProbeResult {
  reachable: boolean;
  busy: boolean;
  stateText: PrinterStateText;
  activeFileName: string | null;
  printTimeSeconds: number | null;
  error?: string;
}

interface EspHttpResponse {
  statusCode: number;
  statusMessage: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  ok: boolean;
}

function parseHostAndPort(host: string, defaultPort = 80): { hostname: string; port: number } {
  const stripped = host
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  const portMatch = stripped.match(/^(\[[0-9a-f:]+\]|[^:\s]+):(\d+)$/i);
  if (portMatch) {
    const hostname = portMatch[1].replace(/^\[|\]$/g, '');
    const parsedPort = Number(portMatch[2]);
    return {
      hostname,
      port: Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : defaultPort || 80,
    };
  }
  const hostname = stripped.replace(/^\[|\]$/g, '');
  const port = Number.isFinite(defaultPort) && defaultPort >= 1 && defaultPort <= 65535 ? defaultPort : 80;
  return { hostname, port };
}

function hostHeaderValue(hostname: string, port: number): string {
  const formattedHost = hostname.includes(':') ? `[${hostname}]` : hostname;
  return port === 80 ? formattedHost : `${formattedHost}:${port}`;
}

function resolveApiKey(apiKey?: string): string {
  return apiKey && apiKey.trim() ? apiKey.trim() : DEFAULT_WIIBUILDER_KEY;
}

function formatNetworkError(err: unknown, target: string): string {
  const e = err as (Error & { code?: string; cause?: unknown }) | undefined;
  const cause = (e?.cause as (Error & { code?: string }) | undefined) ?? undefined;
  const code = e?.code || cause?.code || '';
  const detail = cause?.message || e?.message || String(err);

  if (code === 'ECONNREFUSED') {
    return `Connection refused at ${target} (ECONNREFUSED). Make sure the Tina 2 Plus v3 is powered on and using the right IP/port.`;
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return `Printer unreachable at ${target} (${code}). Check that your computer and printer are on the same 2.4 GHz Wi-Fi.`;
  }
  if (code === 'ETIMEDOUT' || detail.toLowerCase().includes('timeout')) {
    return `Connection timed out talking to ${target} (${code || 'ETIMEDOUT'}). Check Wi-Fi signal and whether the printer is busy.`;
  }
  if (code === 'ECONNRESET') {
    return `Printer reset the connection at ${target} (ECONNRESET). Try again once the printer is idle on the main menu (or reboot the printer).`;
  }
  if (code.startsWith('HPE_')) {
    return `Malformed HTTP response from ${target} (${code}): ${detail}`;
  }
  if (code) {
    return `Network error talking to ${target} (${code}): ${detail}`;
  }
  return `Network error talking to ${target}: ${detail}`;
}

export function espHttpRequest(opts: {
  hostname: string;
  port: number;
  path: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: Buffer;
  timeoutMs?: number;
  hardDeadline?: boolean;
}): Promise<EspHttpResponse> {
  const { hostname, port, path, method = 'GET', body, timeoutMs = 5000, hardDeadline = false } = opts;
  const target = `http://${hostHeaderValue(hostname, port)}${path}`;

  const headers: Record<string, string> = {
    Host: hostHeaderValue(hostname, port),
    ...(opts.headers || {}),
    Connection: 'close',
  };
  if (body && !('Content-Length' in headers)) {
    headers['Content-Length'] = String(body.length);
  }

  return new Promise<EspHttpResponse>((resolve, reject) => {
    let settled = false;
    let headersReceived = false;
    let receivedStatus = 0;
    let receivedStatusMessage = '';
    let receivedHeaders: http.IncomingHttpHeaders = {};
    const chunks: Buffer[] = [];
    let activeRes: http.IncomingMessage | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

    const clearDeadline = () => {
      if (deadlineTimer !== undefined) {
        clearTimeout(deadlineTimer);
        deadlineTimer = undefined;
      }
    };

    const finishOk = (statusCode: number, statusMessage: string, resHeaders: http.IncomingHttpHeaders) => {
      if (settled) return;
      settled = true;
      clearDeadline();
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      resolve({
        statusCode,
        statusMessage,
        headers: resHeaders,
        body: bodyStr,
        ok: statusCode >= 200 && statusCode < 300,
      });
    };

    const finishErr = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearDeadline();
      reject(new Error(formatNetworkError(err, target)));
    };

    const req = http.request(
      {
        hostname,
        port,
        path,
        method,
        headers,
        agent: false,
        insecureHTTPParser: true,
      },
      (res) => {
        activeRes = res;
        headersReceived = true;
        receivedStatus = res.statusCode ?? 0;
        receivedStatusMessage = res.statusMessage ?? '';
        receivedHeaders = res.headers;

        res.on('data', (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          finishOk(receivedStatus, receivedStatusMessage, receivedHeaders);
        });
        res.on('aborted', () => {
          if (receivedStatus >= 200 && receivedStatus < 300) {
            finishOk(receivedStatus, receivedStatusMessage, receivedHeaders);
          } else {
            const err = new Error('Response aborted before completion') as Error & { code?: string };
            err.code = 'ECONNRESET';
            finishErr(err);
          }
        });
        res.on('error', (err: Error & { code?: string }) => {
          if (receivedStatus >= 200 && receivedStatus < 300 && err.code === 'ECONNRESET') {
            finishOk(receivedStatus, receivedStatusMessage, receivedHeaders);
          } else {
            finishErr(err);
          }
        });
      },
    );

    if (hardDeadline) {
      deadlineTimer = setTimeout(() => {
        const err = new Error(`Timed out after ${timeoutMs}ms`) as Error & { code?: string };
        err.code = 'ETIMEDOUT';
        finishErr(err);
        activeRes?.destroy();
        req.destroy(err);
      }, timeoutMs);
    } else {
      req.setTimeout(timeoutMs, () => {
        const err = new Error(`Timed out after ${timeoutMs}ms`) as Error & { code?: string };
        err.code = 'ETIMEDOUT';
        req.destroy(err);
      });
    }

    req.on('error', (err: Error & { code?: string }) => {
      if (headersReceived && receivedStatus >= 200 && receivedStatus < 300 && err.code === 'ECONNRESET') {
        finishOk(receivedStatus, receivedStatusMessage, receivedHeaders);
      } else {
        finishErr(err);
      }
    });

    if (body && body.length > 0) {
      req.write(body);
    }
    req.end();
  });
}

function mapStateText(text?: string, flags?: Record<string, boolean>): PrinterStateText {
  if (flags?.error || flags?.closedOrError) return 'Error';
  if (flags?.paused || flags?.pausing) return 'Paused';
  if (flags?.printing) return 'Printing';
  if (flags?.finishing) return 'Finished';
  const low = (text || '').toLowerCase();
  if (low.includes('finish') || low.includes('complete')) return 'Finished';
  if (low.includes('print')) return 'Printing';
  if (low.includes('pause')) return 'Paused';
  if (low.includes('heat')) return 'Heating';
  if (low.includes('operational') || low.includes('ready')) return 'Operational';
  return 'Idle';
}

function sanitizeUploadHint(statusCode: number): string {
  if (statusCode === 409) {
    return 'Printer looks busy or not on the main LCD screen — return to the main menu (or reboot after the last print).';
  }
  if (statusCode === 404) {
    return 'Endpoint /api/files/local was not found on this printer firmware.';
  }
  if (statusCode === 401 || statusCode === 403) {
    return 'Printer rejected the X-Api-Key header — check the optional API key in Settings.';
  }
  if (statusCode === 400 || statusCode === 500) {
    return 'Check that the TF/microSD card is inserted with free space and the printer is idle on the main menu.';
  }
  return 'Check TF card & printer state, then try again.';
}

export async function getWifiPrinterStatus(host: string, port = 80, apiKey?: string): Promise<PrinterStatus> {
  if (!host.trim()) {
    return {
      mode: 'wifi',
      connected: false,
      stateText: 'Offline',
      sdReady: false,
      fileName: null,
      progressPercent: 0,
      elapsedSeconds: 0,
      remainingSeconds: 0,
      estimatedTotalSeconds: 0,
      nozzleActual: 0,
      nozzleTarget: 0,
      bedActual: 0,
      bedTarget: 0,
      message: 'Enter your Tina 2 Plus v3 IP address in Settings or tap Auto-Find.',
    };
  }

  // Avoid opening competing TCP sockets to the ESP32 while a G-code upload is running.
  if (activeUploads > 0) {
    const cached = lastKnownStatus;
    return {
      mode: 'wifi',
      connected: cached?.connected ?? true,
      stateText: cached?.stateText && cached.stateText !== 'Offline' ? cached.stateText : 'Operational',
      sdReady: cached?.sdReady ?? true,
      fileName: cached?.fileName ?? null,
      progressPercent: cached?.progressPercent ?? 0,
      elapsedSeconds: cached?.elapsedSeconds ?? 0,
      remainingSeconds: cached?.remainingSeconds ?? 0,
      estimatedTotalSeconds: cached?.estimatedTotalSeconds ?? 0,
      nozzleActual: cached?.nozzleActual ?? 0,
      nozzleTarget: cached?.nozzleTarget ?? 0,
      bedActual: cached?.bedActual ?? 0,
      bedTarget: cached?.bedTarget ?? 0,
      firmwareVersion: cached?.firmwareVersion,
      message: 'Uploading G-code to Tina 2 Plus v3…',
    };
  }

  const target = parseHostAndPort(host, port);
  const cacheKey = `${target.hostname}:${target.port}`;
  const headers = { 'X-Api-Key': resolveApiKey(apiKey) };

  try {
    // Poll sequentially so the ESP32 HTTP server only handles one socket at a time.
    const printerRes = await espHttpRequest({
      hostname: target.hostname,
      port: target.port,
      path: '/api/printer',
      headers,
      timeoutMs: 3000,
    });
    if (!printerRes.ok) {
      throw new Error(`Printer responded HTTP ${printerRes.statusCode}${printerRes.statusMessage ? ` ${printerRes.statusMessage}` : ''}`);
    }
    const printerJson = JSON.parse(printerRes.body) as {
      sd?: { ready?: boolean };
      state?: { text?: string; flags?: Record<string, boolean> };
      temperature?: {
        tool0?: { actual?: number; target?: number };
        bed?: { actual?: number; target?: number };
      };
    };

    type JobApiPayload = {
      job?: { file?: { name?: string }; estimatedPrintTime?: number };
      progress?: { completion?: number; printTime?: number; printTimeLeft?: number };
      state?: string;
    };
    const jobJson: JobApiPayload | null = await espHttpRequest({
      hostname: target.hostname,
      port: target.port,
      path: '/api/job',
      headers,
      timeoutMs: 2500,
    })
      .then((jobRes) => (jobRes.ok ? (JSON.parse(jobRes.body) as JobApiPayload) : null))
      .catch(() => null);

    let firmwareVersion = versionCache.get(cacheKey);
    if (!firmwareVersion) {
      try {
        const versionRes = await espHttpRequest({
          hostname: target.hostname,
          port: target.port,
          path: '/api/version',
          headers,
          timeoutMs: 2000,
        });
        if (versionRes.ok) {
          const versionJson = JSON.parse(versionRes.body) as { server?: string; text?: string };
          firmwareVersion = versionJson.server || versionJson.text || undefined;
          if (firmwareVersion) versionCache.set(cacheKey, firmwareVersion);
        }
      } catch {}
    }

    const sdReady = Boolean(printerJson.sd?.ready ?? printerJson.state?.flags?.sdReady ?? false);
    const status: PrinterStatus = {
      mode: 'wifi',
      connected: true,
      stateText: mapStateText(printerJson.state?.text || jobJson?.state, printerJson.state?.flags),
      sdReady,
      fileName: jobJson?.job?.file?.name || null,
      progressPercent: Math.round(jobJson?.progress?.completion ?? 0),
      elapsedSeconds: Math.round(jobJson?.progress?.printTime ?? 0),
      remainingSeconds: Math.round(jobJson?.progress?.printTimeLeft ?? 0),
      estimatedTotalSeconds: Math.round(jobJson?.job?.estimatedPrintTime ?? 0),
      nozzleActual: Math.round(printerJson.temperature?.tool0?.actual ?? 0),
      nozzleTarget: Math.round(printerJson.temperature?.tool0?.target ?? 0),
      bedActual: Math.round(printerJson.temperature?.bed?.actual ?? 0),
      bedTarget: Math.round(printerJson.temperature?.bed?.target ?? 0),
      firmwareVersion,
      message: sdReady ? 'Connected and TF card ready' : 'Connected — insert TF/microSD card for Wi-Fi prints',
    };
    lastKnownStatus = status;
    return status;
  } catch (e) {
    const status: PrinterStatus = {
      mode: 'wifi',
      connected: false,
      stateText: 'Offline',
      sdReady: false,
      fileName: null,
      progressPercent: 0,
      elapsedSeconds: 0,
      remainingSeconds: 0,
      estimatedTotalSeconds: 0,
      nozzleActual: 0,
      nozzleTarget: 0,
      bedActual: 0,
      bedTarget: 0,
      lastError: e instanceof Error ? e.message : 'Unable to reach printer',
      message: 'Printer unreachable on Wi-Fi. Check power, 2.4 GHz network, and IP address.',
    };
    lastKnownStatus = status;
    return status;
  }
}

export async function testWifiConnection(host: string, port = 80, apiKey?: string) {
  const target = parseHostAndPort(host, port);
  const headers = { 'X-Api-Key': resolveApiKey(apiKey) };
  const status = await getWifiPrinterStatus(host, port, apiKey);
  let sdFreeMb: number | null = null;
  if (status.connected) {
    try {
      const filesRes = await espHttpRequest({
        hostname: target.hostname,
        port: target.port,
        path: '/api/files/local',
        headers,
        timeoutMs: 2500,
      });
      if (filesRes.ok) {
        const data = JSON.parse(filesRes.body) as { free?: number };
        if (typeof data.free === 'number' && data.free > 0) sdFreeMb = Math.round(data.free / (1024 * 1024));
      }
    } catch {}
  }

  let tip: string;
  if (status.connected) {
    const meta = [status.firmwareVersion ? `FW ${status.firmwareVersion}` : '', status.stateText ? `State: ${status.stateText}` : '']
      .filter(Boolean)
      .join(', ');
    const metaSuffix = meta ? ` (${meta})` : '';
    tip = status.sdReady
      ? `Great! Your Tina 2 Plus v3 is ready for one-click Wi-Fi prints${metaSuffix}.`
      : `Printer found${metaSuffix}, but TF card looks missing. Insert the microSD card before uploading G-code.`;
  } else {
    tip = status.lastError
      ? `${status.lastError} Check Control -> WiFi Network -> Show IP on the printer knob.`
      : 'Make sure the printer is on the same 2.4 GHz Wi-Fi. Check Control -> WiFi Network -> Show IP on the printer knob.';
  }

  return {
    ok: status.connected,
    status,
    sdFreeMb,
    tip,
  };
}

function formatBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function getPrinterLockKey(host: string, port = 80): string {
  const target = parseHostAndPort(host, port);
  return `${target.hostname.toLowerCase()}:${target.port}`;
}

export function getActivePrinterUploadId(host: string, port = 80): string | null {
  if (!host.trim()) return null;
  return activePrinterUploads.get(getPrinterLockKey(host, port)) ?? null;
}

export function matchesPrinterFilename(
  uploadedFilename: string,
  printerFilename: string | null | undefined,
): boolean {
  if (!uploadedFilename || !printerFilename) return false;
  const up = uploadedFilename.trim().toUpperCase();
  const pr = printerFilename.trim().toUpperCase();
  if (!up || !pr) return false;
  if (up === pr) return true;

  const stripExt = (name: string) => name.replace(/\.(?:GCODE|GCO)$/i, '');
  const upStem = stripExt(up);
  const prStem = stripExt(pr);
  if (upStem && prStem && upStem === prStem) return true;

  // Tina 2 Plus v3 microSD stores long filenames in FAT 8.3 format (e.g. MINI_C~1.GCO for mini_charmander.gcode).
  const tildeMatch = prStem.match(/^([^~]{1,6})~\d+$/);
  if (tildeMatch) {
    const prefix = tildeMatch[1];
    const normalizedUpStem = upStem.replace(/[^A-Z0-9_-]/g, '');
    if (normalizedUpStem.startsWith(prefix)) return true;
    const alnumUpStem = upStem.replace(/[^A-Z0-9]/g, '');
    const alnumPrefix = prefix.replace(/[^A-Z0-9]/g, '');
    if (alnumPrefix.length >= 2 && alnumUpStem.startsWith(alnumPrefix)) return true;
  }

  return false;
}

function isBusyPrinterState(stateText: PrinterStateText, flags?: Record<string, boolean>): boolean {
  if (flags?.printing || flags?.paused || flags?.pausing || flags?.resuming || flags?.finishing) {
    return true;
  }
  return (
    stateText === 'Printing' ||
    stateText === 'Heating' ||
    stateText === 'Leveling' ||
    stateText === 'Paused'
  );
}

export async function probeWifiPrinterState(
  host: string,
  port = 80,
  apiKey?: string,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<WifiPrinterProbeResult> {
  const target = parseHostAndPort(host, port);
  const headers = { 'X-Api-Key': resolveApiKey(apiKey) };

  try {
    const printerRes = await espHttpRequest({
      hostname: target.hostname,
      port: target.port,
      path: '/api/printer',
      headers,
      timeoutMs,
      hardDeadline: true,
    });
    if (!printerRes.ok) {
      return {
        reachable: false,
        busy: false,
        stateText: 'Offline',
        activeFileName: null,
        printTimeSeconds: null,
        error: `HTTP ${printerRes.statusCode}${printerRes.statusMessage ? ` ${printerRes.statusMessage}` : ''}`,
      };
    }

    const printerJson = JSON.parse(printerRes.body) as {
      state?: { text?: string; flags?: Record<string, boolean> };
    };
    const flags = printerJson.state?.flags;
    let stateText = mapStateText(printerJson.state?.text, flags);
    let busy = isBusyPrinterState(stateText, flags);
    let activeFileName: string | null = null;
    let printTimeSeconds: number | null = null;

    const shouldCheckJob =
      busy ||
      (flags !== undefined && flags.operational === false && flags.ready === false && !flags.error && !flags.closedOrError);

    if (shouldCheckJob) {
      try {
        const jobRes = await espHttpRequest({
          hostname: target.hostname,
          port: target.port,
          path: '/api/job',
          headers,
          timeoutMs: Math.min(timeoutMs, 2500),
          hardDeadline: true,
        });
        if (jobRes.ok) {
          const jobJson = JSON.parse(jobRes.body) as {
            job?: { file?: { name?: string } };
            progress?: { printTime?: number };
            state?: string;
          };
          activeFileName = jobJson.job?.file?.name?.trim() || null;
          if (typeof jobJson.progress?.printTime === 'number' && Number.isFinite(jobJson.progress.printTime)) {
            printTimeSeconds = Math.round(jobJson.progress.printTime);
          }
          if (jobJson.state) {
            const jobState = mapStateText(jobJson.state, flags);
            if (isBusyPrinterState(jobState, flags)) {
              stateText = jobState;
              busy = true;
            }
          }
        }
      } catch {}
    }

    return {
      reachable: true,
      busy,
      stateText,
      activeFileName,
      printTimeSeconds,
    };
  } catch (err) {
    return {
      reachable: false,
      busy: false,
      stateText: 'Offline',
      activeFileName: null,
      printTimeSeconds: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return signal?.aborted ? Promise.reject(new UploadCancelledError()) : Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UploadCancelledError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new UploadCancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableTransportCode(code: string): boolean {
  return (
    code === 'UPLOAD_STALL' ||
    code === 'UPLOAD_TIMEOUT' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'ECONNABORTED' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNREFUSED' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH'
  );
}

function summarizeRetryCause(err: UploadAttemptError): string {
  if (err.code === 'UPLOAD_STALL') {
    return err.allBytesSent ? 'Printer stopped responding after upload' : 'Upload stalled (printer stopped reading)';
  }
  if (err.code === 'UPLOAD_TIMEOUT') return 'Upload timed out';
  if (err.code === 'ECONNRESET' || err.code === 'EPIPE' || err.code === 'ECONNABORTED') {
    return 'Printer reset the connection';
  }
  if (err.code === 'ECONNREFUSED') return 'Printer refused the connection';
  if (err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH') return 'Printer temporarily unreachable';
  return 'Connection interrupted';
}

function espHttpUploadWithProgress(opts: {
  hostname: string;
  port: number;
  path: string;
  headers: Record<string, string>;
  body: Buffer;
  stallTimeoutMs: number;
  totalTimeoutMs: number;
  chunkBytes: number;
  signal?: AbortSignal;
  onProgress?: (info: { phase: 'uploading' | 'waiting'; bytesSent: number; totalBytes: number; percent: number }) => void;
}): Promise<EspHttpResponse> {
  const {
    hostname,
    port,
    path,
    body,
    stallTimeoutMs,
    totalTimeoutMs,
    chunkBytes,
    signal,
    onProgress,
  } = opts;
  const target = `http://${hostHeaderValue(hostname, port)}${path}`;
  const totalBytes = body.length;

  const headers: Record<string, string> = {
    Host: hostHeaderValue(hostname, port),
    ...opts.headers,
    'Content-Length': String(totalBytes),
    Connection: 'close',
  };

  return new Promise<EspHttpResponse>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new UploadCancelledError());
      return;
    }

    let settled = false;
    let stopPumping = false;
    let headersReceived = false;
    let receivedStatus = 0;
    let receivedStatusMessage = '';
    let receivedHeaders: http.IncomingHttpHeaders = {};
    const chunks: Buffer[] = [];
    let activeRes: http.IncomingMessage | null = null;
    let bytesSent = 0;
    let allBytesSent = false;
    let stage: 'connecting' | 'uploading' | 'waiting' | 'response' = 'connecting';
    let lastProgressAt = 0;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let totalTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = () => {
      if (stallTimer !== undefined) {
        clearTimeout(stallTimer);
        stallTimer = undefined;
      }
      if (totalTimer !== undefined) {
        clearTimeout(totalTimer);
        totalTimer = undefined;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const emitProgress = (phase: 'uploading' | 'waiting', force = false) => {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - lastProgressAt < 90) return;
      lastProgressAt = now;
      const rawPct = totalBytes > 0 ? Math.floor((bytesSent / totalBytes) * 100) : 0;
      // Never report 100% until HTTP 2xx is actually received from the printer.
      const percent = phase === 'waiting' ? 99 : Math.min(99, Math.max(0, rawPct));
      onProgress({ phase, bytesSent, totalBytes, percent });
    };

    const finishOk = (statusCode: number, statusMessage: string, resHeaders: http.IncomingHttpHeaders) => {
      if (settled) return;
      settled = true;
      stopPumping = true;
      clearTimers();
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      resolve({
        statusCode,
        statusMessage,
        headers: resHeaders,
        body: bodyStr,
        ok: statusCode >= 200 && statusCode < 300,
      });
    };

    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      stopPumping = true;
      clearTimers();
      reject(err);
    };

    const finishTransportErr = (rawErr: unknown) => {
      const e = rawErr as (Error & { code?: string; cause?: { code?: string } }) | undefined;
      const code = e?.code || e?.cause?.code || 'ECONNRESET';
      const formatted = formatNetworkError(rawErr, target);
      finishErr(
        new UploadAttemptError(formatted, {
          code,
          retryable: !headersReceived && isRetryableTransportCode(code),
          allBytesSent,
          bytesSent,
          totalBytes,
        }),
      );
    };

    const req = http.request(
      {
        hostname,
        port,
        path,
        method: 'POST',
        headers,
        agent: false,
        insecureHTTPParser: true,
      },
      (res) => {
        activeRes = res;
        headersReceived = true;
        stage = 'response';
        receivedStatus = res.statusCode ?? 0;
        receivedStatusMessage = res.statusMessage ?? '';
        receivedHeaders = res.headers;
        if (receivedStatus >= 400) {
          stopPumping = true;
        }
        resetStallTimer();

        res.on('data', (chunk: Buffer | string) => {
          resetStallTimer();
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          finishOk(receivedStatus, receivedStatusMessage, receivedHeaders);
        });
        res.on('aborted', () => {
          if (receivedStatus >= 200 && receivedStatus < 300) {
            finishOk(receivedStatus, receivedStatusMessage, receivedHeaders);
          } else {
            const err = new Error('Response aborted before completion') as Error & { code?: string };
            err.code = 'ECONNRESET';
            finishTransportErr(err);
          }
        });
        res.on('error', (err: Error & { code?: string }) => {
          if (receivedStatus >= 200 && receivedStatus < 300 && err.code === 'ECONNRESET') {
            finishOk(receivedStatus, receivedStatusMessage, receivedHeaders);
          } else {
            finishTransportErr(err);
          }
        });
      },
    );

    const onAbort = () => {
      const cancelErr = new UploadCancelledError();
      finishErr(cancelErr);
      activeRes?.destroy();
      req.destroy();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const resetStallTimer = () => {
      if (settled) return;
      if (stallTimer !== undefined) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (settled) return;
        const sec = Math.max(1, Math.round(stallTimeoutMs / 1000));
        const pct = totalBytes > 0 ? Math.min(99, Math.round((bytesSent / totalBytes) * 100)) : 0;
        let msg: string;
        if (stage === 'connecting') {
          msg = `Timed out connecting to printer at ${target} (no response for ${sec}s).`;
        } else if (stage === 'uploading') {
          msg = `Upload stalled at ${pct}% (${formatBytesShort(bytesSent)} / ${formatBytesShort(totalBytes)}) — printer at ${target} stopped accepting data for ${sec}s.`;
        } else {
          msg = `Printer at ${target} stopped responding after upload — no reply received for ${sec}s.`;
        }
        const stallErr = new UploadAttemptError(msg, {
          code: 'UPLOAD_STALL',
          retryable: !headersReceived,
          allBytesSent,
          bytesSent,
          totalBytes,
        });
        finishErr(stallErr);
        activeRes?.destroy();
        req.destroy();
      }, stallTimeoutMs);
    };

    totalTimer = setTimeout(() => {
      if (settled) return;
      const sec = Math.max(1, Math.round(totalTimeoutMs / 1000));
      const timeoutErr = new UploadAttemptError(
        `Upload to ${target} exceeded the ${sec}s total time limit.`,
        {
          code: 'UPLOAD_TIMEOUT',
          retryable: !headersReceived,
          allBytesSent,
          bytesSent,
          totalBytes,
        },
      );
      finishErr(timeoutErr);
      activeRes?.destroy();
      req.destroy();
    }, totalTimeoutMs);

    resetStallTimer();

    req.on('error', (err: Error & { code?: string }) => {
      if (headersReceived && receivedStatus >= 200 && receivedStatus < 300 && err.code === 'ECONNRESET') {
        finishOk(receivedStatus, receivedStatusMessage, receivedHeaders);
      } else {
        finishTransportErr(err);
      }
    });

    let offset = 0;
    let pumpingStarted = false;
    const effectiveChunkBytes = Math.max(1024, Math.floor(chunkBytes));

    const pumpNext = () => {
      if (settled || stopPumping || signal?.aborted) return;
      if (offset >= totalBytes) {
        allBytesSent = true;
        stage = 'waiting';
        resetStallTimer();
        emitProgress('waiting', true);
        req.end();
        return;
      }

      const end = Math.min(totalBytes, offset + effectiveChunkBytes);
      const slice = body.subarray(offset, end);
      offset = end;

      req.write(slice, (writeErr) => {
        if (settled || stopPumping || signal?.aborted) return;
        if (writeErr) {
          finishTransportErr(writeErr);
          return;
        }
        bytesSent += slice.length;
        resetStallTimer();
        emitProgress('uploading', offset >= totalBytes);
        setImmediate(pumpNext);
      });
    };

    const startPumping = () => {
      if (pumpingStarted || settled || stopPumping || signal?.aborted) return;
      pumpingStarted = true;
      stage = 'uploading';
      resetStallTimer();
      emitProgress('uploading', true);
      pumpNext();
    };

    req.on('socket', (sock: net.Socket) => {
      try {
        sock.setNoDelay(true);
      } catch {}
      if (!sock.connecting) {
        startPumping();
      } else {
        sock.once('connect', startPumping);
      }
    });
  });
}

async function evaluatePrinterBeforeRetry(params: {
  hostname: string;
  port: number;
  apiKey?: string;
  safeFilename: string;
  startPrint: boolean;
  allBytesSent: boolean;
  probeTimeoutMs: number;
  attempt: number;
}): Promise<{ action: 'retry' } | { action: 'already_started'; message: string } | { action: 'abort'; error: DuplicatePrintGuardError }> {
  const { hostname, port, apiKey, safeFilename, startPrint, allBytesSent, probeTimeoutMs } = params;
  const probe = await probeWifiPrinterState(hostname, port, apiKey, probeTimeoutMs);

  if (probe.reachable && probe.busy) {
    const fileLabel = probe.activeFileName ? ` (${probe.activeFileName})` : '';
    const recentlyStarted = probe.printTimeSeconds === null || probe.printTimeSeconds < 180;
    if (
      startPrint &&
      allBytesSent &&
      recentlyStarted &&
      matchesPrinterFilename(safeFilename, probe.activeFileName)
    ) {
      return {
        action: 'already_started',
        message: `Printer confirmed it is already printing ${safeFilename}${fileLabel}!`,
      };
    }

    return {
      action: 'abort',
      error: new DuplicatePrintGuardError(
        `Stopped to avoid a duplicate print: Tina 2 Plus is currently ${probe.stateText}${fileLabel}. Check the printer screen before trying again.`,
        { alreadyPrinting: true },
      ),
    };
  }

  if (!probe.reachable && startPrint && allBytesSent) {
    return {
      action: 'abort',
      error: new DuplicatePrintGuardError(
        `Connection dropped after all data was sent, and the printer did not answer a status check. Check the Tina 2 Plus screen before retrying so the print isn't started twice.`,
        { uncertainOutcome: true },
      ),
    };
  }

  return { action: 'retry' };
}

export async function uploadGcodeToWifiPrinter(
  host: string,
  port: number,
  apiKey: string | undefined,
  filename: string,
  gcode: Buffer,
  startPrint = true,
  options: UploadGcodeOptions = {},
): Promise<UploadGcodeResult> {
  const target = parseHostAndPort(host, port);
  const printerKey = `${target.hostname.toLowerCase()}:${target.port}`;
  const existingUploadId = activePrinterUploads.get(printerKey);
  if (existingUploadId) {
    throw new PrinterUploadBusyError(existingUploadId, printerKey);
  }

  const lockId = options.uploadId || crypto.randomBytes(6).toString('hex');
  const safeFilename = filename.replace(/["\r\n\\/]+/g, '_') || 'print.gcode';
  const boundary = `----WebKitFormBoundary${crypto.randomBytes(8).toString('hex')}`;

  // Pre-assemble the full multipart/form-data Buffer matching Wiibuilder's exact CRLF wire format
  // so Content-Length is explicit and Transfer-Encoding: chunked is never sent to ESP32 firmware.
  const partFileHeader = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${safeFilename}"\r\n` +
    `Content-Type: application/octet-stream\r\n\r\n`,
    'utf8',
  );
  const partTail = Buffer.from(
    `\r\n--${boundary}\r\n` +
    `Content-Disposition: form-data; name="select"\r\n\r\n` +
    `true\r\n` +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="print"\r\n\r\n` +
    `${startPrint ? 'true' : 'false'}\r\n` +
    `--${boundary}--\r\n`,
    'utf8',
  );
  const body = Buffer.concat([partFileHeader, gcode, partTail]);
  const sizeKb = (gcode.length / 1024).toFixed(1);

  const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_UPLOAD_STALL_TIMEOUT_MS;
  const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_UPLOAD_TOTAL_TIMEOUT_MS;
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_UPLOAD_MAX_ATTEMPTS));
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_UPLOAD_RETRY_DELAYS_MS;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const chunkBytes = options.chunkBytes ?? DEFAULT_UPLOAD_CHUNK_BYTES;

  activePrinterUploads.set(printerKey, lockId);
  activeUploads += 1;

  try {
    if (options.signal?.aborted) {
      throw new UploadCancelledError();
    }

    if (options.verifyBeforeFirstAttempt && startPrint) {
      options.onEvent?.({
        phase: 'retrying',
        bytesSent: 0,
        totalBytes: body.length,
        percent: 0,
        attempt: 1,
        maxAttempts,
        statusDetail: 'Checking Tina 2 Plus state before sending…',
      });
      const preCheck = await evaluatePrinterBeforeRetry({
        hostname: target.hostname,
        port: target.port,
        apiKey,
        safeFilename,
        startPrint,
        allBytesSent: Boolean(options.previousUncertainOutcome),
        probeTimeoutMs,
        attempt: 0,
      });
      if (preCheck.action === 'already_started') {
        console.log(`[tina-wifi] Pre-retry check confirmed ${safeFilename} is already printing on ${printerKey}`);
        return {
          ok: true,
          attempts: 0,
          alreadyStarted: true,
          message: preCheck.message,
        };
      }
      if (preCheck.action === 'abort') {
        throw preCheck.error;
      }
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (options.signal?.aborted) {
        throw new UploadCancelledError();
      }

      console.log(
        `[tina-wifi] Uploading ${safeFilename} (attempt ${attempt}/${maxAttempts}, ${gcode.length} bytes G-code, ${body.length} bytes multipart) to ${target.hostname}:${target.port}/api/files/local (print=${startPrint})`,
      );

      options.onEvent?.({
        phase: 'uploading',
        bytesSent: 0,
        totalBytes: body.length,
        percent: 0,
        attempt,
        maxAttempts,
        statusDetail: attempt > 1
          ? `Uploading to Tina 2 Plus v3 (attempt ${attempt}/${maxAttempts})…`
          : 'Uploading G-code to Tina 2 Plus v3…',
      });

      try {
        const res = await espHttpUploadWithProgress({
          hostname: target.hostname,
          port: target.port,
          path: '/api/files/local',
          headers: {
            'X-Api-Key': resolveApiKey(apiKey),
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': String(body.length),
          },
          body,
          stallTimeoutMs,
          totalTimeoutMs,
          chunkBytes,
          signal: options.signal,
          onProgress: (p) => {
            options.onEvent?.({
              phase: p.phase,
              bytesSent: p.bytesSent,
              totalBytes: p.totalBytes,
              percent: p.percent,
              attempt,
              maxAttempts,
              statusDetail: p.phase === 'waiting'
                ? 'All data sent — waiting for printer to confirm…'
                : attempt > 1
                  ? `Uploading to Tina 2 Plus v3 (attempt ${attempt}/${maxAttempts})…`
                  : 'Uploading G-code to Tina 2 Plus v3…',
            });
          },
        });

        const snippet = res.body.replace(/\s+/g, ' ').trim().slice(0, 240);
        console.log(
          `[tina-wifi] Upload response HTTP ${res.statusCode}${res.statusMessage ? ` ${res.statusMessage}` : ''} on attempt ${attempt}/${maxAttempts} (${snippet || 'empty body'})`,
        );

        if (!res.ok) {
          const statusLabel = `HTTP ${res.statusCode}${res.statusMessage ? ` ${res.statusMessage}` : ''}`;
          const hint = sanitizeUploadHint(res.statusCode);
          throw new UploadAttemptError(
            `Upload failed (${statusLabel}) for ${safeFilename} (${sizeKb} KB): ${snippet || 'No response body'}. ${hint}`,
            {
              code: `HTTP_${res.statusCode}`,
              retryable: false,
              allBytesSent: true,
              bytesSent: body.length,
              totalBytes: body.length,
              statusCode: res.statusCode,
            },
          );
        }

        if (res.body.trim()) {
          try {
            const parsed = JSON.parse(res.body) as { done?: boolean | string; error?: string };
            if (parsed.done === false || parsed.done === 'false' || (typeof parsed.error === 'string' && parsed.error.trim())) {
              throw new UploadAttemptError(
                `Printer rejected ${safeFilename} (${sizeKb} KB): ${parsed.error?.trim() || snippet}`,
                {
                  code: 'PRINTER_REJECTED',
                  retryable: false,
                  allBytesSent: true,
                  bytesSent: body.length,
                  totalBytes: body.length,
                },
              );
            }
          } catch (parseErr) {
            if (parseErr instanceof UploadAttemptError) {
              throw parseErr;
            }
          }
        }

        return {
          ok: true,
          attempts: attempt,
          message: startPrint ? `Sent ${safeFilename} and started printing!` : `Uploaded ${safeFilename} to TF card.`,
        };
      } catch (err) {
        if (err instanceof UploadCancelledError || err instanceof DuplicatePrintGuardError) {
          throw err;
        }

        const attemptErr = err instanceof UploadAttemptError ? err : null;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(
          `[tina-wifi] Upload error for ${safeFilename} to ${printerKey} (attempt ${attempt}/${maxAttempts}): ${msg}`,
        );

        if (!attemptErr || !attemptErr.retryable) {
          throw err;
        }

        if (attempt >= maxAttempts) {
          // Even on final failure, if all bytes were sent with print=true, check once if the printer actually started printing.
          if (startPrint && attemptErr.allBytesSent) {
            const finalDelay = Math.min(1500, retryDelaysMs[0] ?? 1500);
            try {
              await sleepAbortable(finalDelay, options.signal);
              const finalCheck = await evaluatePrinterBeforeRetry({
                hostname: target.hostname,
                port: target.port,
                apiKey,
                safeFilename,
                startPrint,
                allBytesSent: true,
                probeTimeoutMs,
                attempt,
              });
              if (finalCheck.action === 'already_started') {
                return {
                  ok: true,
                  attempts: attempt,
                  alreadyStarted: true,
                  message: finalCheck.message,
                };
              }
              if (finalCheck.action === 'abort') {
                throw finalCheck.error;
              }
            } catch (checkErr) {
              if (checkErr instanceof DuplicatePrintGuardError || checkErr instanceof UploadCancelledError) {
                throw checkErr;
              }
            }
          }

          throw new UploadAttemptError(
            maxAttempts > 1
              ? `Upload failed after ${maxAttempts} attempts: ${attemptErr.message}`
              : attemptErr.message,
            {
              code: attemptErr.code,
              retryable: false,
              allBytesSent: attemptErr.allBytesSent,
              bytesSent: attemptErr.bytesSent,
              totalBytes: attemptErr.totalBytes,
            },
          );
        }

        const nextAttempt = attempt + 1;
        const delayMs = retryDelaysMs[attempt - 1] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 3_000;
        const waitSec = Math.max(1, Math.round(delayMs / 1000));
        const reason = summarizeRetryCause(attemptErr);

        options.onEvent?.({
          phase: 'retrying',
          bytesSent: attemptErr.bytesSent,
          totalBytes: body.length,
          percent: Math.min(99, Math.round((attemptErr.bytesSent / body.length) * 100)),
          attempt: nextAttempt,
          maxAttempts,
          retryDelayMs: delayMs,
          nextRetryAt: Date.now() + delayMs,
          statusDetail: `${reason} — retrying (${nextAttempt}/${maxAttempts}) in ${waitSec}s…`,
        });

        await sleepAbortable(delayMs, options.signal);

        options.onEvent?.({
          phase: 'retrying',
          bytesSent: attemptErr.bytesSent,
          totalBytes: body.length,
          percent: Math.min(99, Math.round((attemptErr.bytesSent / body.length) * 100)),
          attempt: nextAttempt,
          maxAttempts,
          statusDetail: `Retrying (${nextAttempt}/${maxAttempts}) — checking Tina 2 Plus state…`,
        });

        const decision = await evaluatePrinterBeforeRetry({
          hostname: target.hostname,
          port: target.port,
          apiKey,
          safeFilename,
          startPrint,
          allBytesSent: attemptErr.allBytesSent,
          probeTimeoutMs,
          attempt,
        });

        if (decision.action === 'already_started') {
          console.log(`[tina-wifi] Retry check confirmed ${safeFilename} is already printing on ${printerKey}`);
          return {
            ok: true,
            attempts: attempt,
            alreadyStarted: true,
            message: decision.message,
          };
        }
        if (decision.action === 'abort') {
          throw decision.error;
        }
      }
    }

    throw new Error(`Upload failed for ${safeFilename}.`);
  } finally {
    if (activePrinterUploads.get(printerKey) === lockId) {
      activePrinterUploads.delete(printerKey);
    }
    activeUploads = Math.max(0, activeUploads - 1);
  }
}

export async function sendWifiJobCommand(host: string, port: number, apiKey: string | undefined, command: 'pause' | 'resume' | 'cancel') {
  const target = parseHostAndPort(host, port);
  const payload = Buffer.from(JSON.stringify(command === 'cancel' ? { command: 'cancel' } : { command: 'pause', action: command }), 'utf8');
  const res = await espHttpRequest({
    hostname: target.hostname,
    port: target.port,
    path: '/api/job',
    method: 'POST',
    headers: {
      'X-Api-Key': resolveApiKey(apiKey),
      'Content-Type': 'application/json',
      'Content-Length': String(payload.length),
    },
    body: payload,
    timeoutMs: 5000,
  });
  if (!res.ok) {
    const snippet = res.body.replace(/\s+/g, ' ').trim().slice(0, 160);
    throw new Error(`Command ${command} failed (HTTP ${res.statusCode}): ${snippet || res.statusMessage || 'Printer rejected command'}`);
  }
}

export async function sendWifiPrintheadHome(host: string, port: number, apiKey: string | undefined) {
  const target = parseHostAndPort(host, port);
  const payload = Buffer.from(JSON.stringify({ command: 'home', axes: ['x', 'y', 'z'] }), 'utf8');
  const res = await espHttpRequest({
    hostname: target.hostname,
    port: target.port,
    path: '/api/printer/printhead',
    method: 'POST',
    headers: {
      'X-Api-Key': resolveApiKey(apiKey),
      'Content-Type': 'application/json',
      'Content-Length': String(payload.length),
    },
    body: payload,
    timeoutMs: 5000,
  });
  if (!res.ok) {
    const snippet = res.body.replace(/\s+/g, ' ').trim().slice(0, 160);
    throw new Error(`Home command failed (HTTP ${res.statusCode}): ${snippet || res.statusMessage || 'Printer rejected command'}`);
  }
}

export async function sendWifiTemps(host: string, port: number, apiKey: string | undefined, nozzleTemp: number, bedTemp: number) {
  const target = parseHostAndPort(host, port);
  const apiKeyHeader = resolveApiKey(apiKey);
  const toolBody = Buffer.from(JSON.stringify({ command: 'target', targets: { tool0: nozzleTemp } }), 'utf8');
  const bedBody = Buffer.from(JSON.stringify({ command: 'target', target: bedTemp }), 'utf8');

  await espHttpRequest({
    hostname: target.hostname,
    port: target.port,
    path: '/api/printer/tool',
    method: 'POST',
    headers: {
      'X-Api-Key': apiKeyHeader,
      'Content-Type': 'application/json',
      'Content-Length': String(toolBody.length),
    },
    body: toolBody,
    timeoutMs: 5000,
  });

  await espHttpRequest({
    hostname: target.hostname,
    port: target.port,
    path: '/api/printer/bed',
    method: 'POST',
    headers: {
      'X-Api-Key': apiKeyHeader,
      'Content-Type': 'application/json',
      'Content-Length': String(bedBody.length),
    },
    body: bedBody,
    timeoutMs: 5000,
  }).catch(() => null);
}

// Only real home-LAN interfaces: private RFC1918 ranges, never Tailscale/CGNAT (100.64.0.0/10),
// Docker, bridges or VPN links. PRINTER_SUBNETS (e.g. "192.168.4" or "192.168.4.0/22") overrides the scan list.
const SKIP_IFACE = /^(tailscale|docker|br-|veth|virbr|l4tbr|wg|zt|tun|tap)/i;
const MAX_AUTO_SUBNETS = 2;
const MAX_OVERRIDE_SUBNETS = 4;

function isRfc1918Prefix(a: number, b: number): boolean {
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function parseOctet(token: string): number | null {
  if (!/^(?:0|[1-9]\d{0,2})$/.test(token)) return null;
  const n = Number(token);
  return n >= 0 && n <= 255 ? n : null;
}

export function isLanAddress(ifaceName: string, address: string): boolean {
  if (SKIP_IFACE.test(ifaceName)) return false;
  if (!net.isIPv4(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return isRfc1918Prefix(a, b);
}

export function parsePrinterSubnets(raw: string): string[] {
  const tokens = raw.split(',').map((x) => x.trim()).filter(Boolean);
  if (tokens.length === 0) {
    console.warn('[tina-wifi] PRINTER_SUBNETS is set but contains no entries; skipping printer discovery.');
    return [];
  }

  const subnets = new Set<string>();
  for (const entry of tokens) {
    const cidrMatch = entry.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
    if (cidrMatch) {
      const a = parseOctet(cidrMatch[1]);
      const b = parseOctet(cidrMatch[2]);
      const c = parseOctet(cidrMatch[3]);
      const d = parseOctet(cidrMatch[4]);
      const prefix = /^(?:22|23|24)$/.test(cidrMatch[5]) ? Number(cidrMatch[5]) : null;
      if (a === null || b === null || c === null || d === null || prefix === null) {
        console.warn(`[tina-wifi] Ignoring invalid PRINTER_SUBNETS entry "${entry}" (expected RFC1918 a.b.c or aligned /22-/24 CIDR).`);
        continue;
      }
      const count = 1 << (24 - prefix);
      if (d !== 0 || c % count !== 0) {
        console.warn(`[tina-wifi] Ignoring unaligned CIDR in PRINTER_SUBNETS: "${entry}".`);
        continue;
      }
      if (!isRfc1918Prefix(a, b)) {
        console.warn(`[tina-wifi] Ignoring non-RFC1918 PRINTER_SUBNETS entry "${entry}".`);
        continue;
      }
      for (let offset = 0; offset < count; offset += 1) {
        subnets.add(`${a}.${b}.${c + offset}`);
      }
      continue;
    }

    const prefixMatch = entry.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\.(?:\*)?)?$/);
    if (prefixMatch) {
      const a = parseOctet(prefixMatch[1]);
      const b = parseOctet(prefixMatch[2]);
      const c = parseOctet(prefixMatch[3]);
      if (a === null || b === null || c === null) {
        console.warn(`[tina-wifi] Ignoring invalid PRINTER_SUBNETS entry "${entry}".`);
        continue;
      }
      if (!isRfc1918Prefix(a, b)) {
        console.warn(`[tina-wifi] Ignoring non-RFC1918 PRINTER_SUBNETS entry "${entry}".`);
        continue;
      }
      subnets.add(`${a}.${b}.${c}`);
      continue;
    }

    console.warn(`[tina-wifi] Ignoring invalid PRINTER_SUBNETS entry "${entry}".`);
  }

  const unique = [...subnets];
  if (unique.length === 0) {
    console.warn('[tina-wifi] PRINTER_SUBNETS had no valid RFC1918 entries; skipping printer discovery.');
    return [];
  }
  if (unique.length > MAX_OVERRIDE_SUBNETS) {
    console.warn(
      `[tina-wifi] PRINTER_SUBNETS expanded to ${unique.length} /24 subnets; keeping first ${MAX_OVERRIDE_SUBNETS} and dropping ${unique.length - MAX_OVERRIDE_SUBNETS}.`,
    );
    return unique.slice(0, MAX_OVERRIDE_SUBNETS);
  }
  return unique;
}

export function getLocalSubnets(): string[] {
  const rawOverride = process.env.PRINTER_SUBNETS;
  if (rawOverride !== undefined && rawOverride !== '') {
    return parsePrinterSubnets(rawOverride);
  }
  const subnets = new Set<string>();
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal && isLanAddress(name, info.address)) {
        const parts = info.address.split('.');
        if (parts.length === 4) subnets.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
      }
    }
  }
  return [...subnets].slice(0, MAX_AUTO_SUBNETS);
}

export async function discoverPrinters(): Promise<DiscoveredPrinter[]> {
  const subnets = getLocalSubnets();
  const found: DiscoveredPrinter[] = [];
  const candidates: Array<{ host: string; port: number }> = [];
  for (const subnet of subnets) {
    for (let i = 1; i <= 254; i++) {
      candidates.push({ host: `${subnet}.${i}`, port: 80 });
    }
  }

  const batchSize = 32;
  for (let i = 0; i < candidates.length; i += batchSize) {
    const batch = candidates.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async ({ host, port }) => {
        try {
          const res = await espHttpRequest({
            hostname: host,
            port,
            path: '/api/version',
            timeoutMs: 450,
            hardDeadline: true,
          });
          if (!res.ok) return;
          const ct = String(res.headers['content-type'] || '');
          if (!ct.includes('json')) return;
          const data = JSON.parse(res.body) as { api?: string; server?: string; text?: string };
          if (data.api || data.text) {
            found.push({
              host,
              port,
              name: data.text || 'Entina / Weedo 3D Printer',
              apiVersion: data.api,
              server: data.server,
            });
          }
        } catch {}
      }),
    );
  }
  return found;
}

export function getLanUrls(port: number, boundHosts?: ReadonlySet<string>): string[] {
  const isWildcard = !boundHosts || boundHosts.has('0.0.0.0') || boundHosts.has('::');
  const urls: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list ?? []) {
      if (
        info.family === 'IPv4' &&
        !info.internal &&
        isLanAddress(name, info.address) &&
        (isWildcard || boundHosts.has(info.address))
      ) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return urls.length > 0 ? urls : [`http://localhost:${port}`];
}
