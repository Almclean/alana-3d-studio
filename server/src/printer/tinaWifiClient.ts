import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import type { DiscoveredPrinter, PrinterStateText, PrinterStatus } from '../../../shared/types.js';

const DEFAULT_WIIBUILDER_KEY = '097EBEDA13A1402BB2D07505874E6414';
const UPLOAD_TIMEOUT_MS = 180_000;

let activeUploads = 0;
let lastKnownStatus: PrinterStatus | null = null;
const versionCache = new Map<string, string>();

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

export async function uploadGcodeToWifiPrinter(
  host: string,
  port: number,
  apiKey: string | undefined,
  filename: string,
  gcode: Buffer,
  startPrint = true,
): Promise<{ ok: boolean; message: string }> {
  const target = parseHostAndPort(host, port);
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

  console.log(
    `[tina-wifi] Uploading ${safeFilename} (${gcode.length} bytes G-code, ${body.length} bytes multipart) to ${target.hostname}:${target.port}/api/files/local (print=${startPrint})`,
  );

  activeUploads += 1;
  try {
    const res = await espHttpRequest({
      hostname: target.hostname,
      port: target.port,
      path: '/api/files/local',
      method: 'POST',
      headers: {
        'X-Api-Key': resolveApiKey(apiKey),
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(body.length),
      },
      body,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });

    const snippet = res.body.replace(/\s+/g, ' ').trim().slice(0, 240);
    console.log(
      `[tina-wifi] Upload response HTTP ${res.statusCode}${res.statusMessage ? ` ${res.statusMessage}` : ''} (${snippet || 'empty body'})`,
    );

    if (!res.ok) {
      const statusLabel = `HTTP ${res.statusCode}${res.statusMessage ? ` ${res.statusMessage}` : ''}`;
      const hint = sanitizeUploadHint(res.statusCode);
      throw new Error(
        `Upload failed (${statusLabel}) for ${safeFilename} (${sizeKb} KB): ${snippet || 'No response body'}. ${hint}`,
      );
    }

    if (res.body.trim()) {
      try {
        const parsed = JSON.parse(res.body) as { done?: boolean | string; error?: string };
        if (parsed.done === false || parsed.done === 'false' || (typeof parsed.error === 'string' && parsed.error.trim())) {
          throw new Error(
            `Printer rejected ${safeFilename} (${sizeKb} KB): ${parsed.error?.trim() || snippet}`,
          );
        }
      } catch (parseErr) {
        if (parseErr instanceof Error && parseErr.message.startsWith('Printer rejected ')) {
          throw parseErr;
        }
      }
    }

    return {
      ok: true,
      message: startPrint ? `Sent ${safeFilename} and started printing!` : `Uploaded ${safeFilename} to TF card.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[tina-wifi] Upload error for ${safeFilename} to ${target.hostname}:${target.port}: ${msg}`);
    throw err;
  } finally {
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
