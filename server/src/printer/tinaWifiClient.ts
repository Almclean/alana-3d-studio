import os from 'node:os';
import type { DiscoveredPrinter, PrinterStateText, PrinterStatus } from '../../../shared/types.js';

const DEFAULT_WIIBUILDER_KEY = '097EBEDA13A1402BB2D07505874E6414';

function baseUrl(host: string, port: number): string {
  const cleanHost = host.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return `http://${cleanHost}${port && port !== 80 ? `:${port}` : ''}`;
}

function authHeaders(apiKey?: string): Record<string, string> {
  return { 'X-Api-Key': apiKey && apiKey.trim() ? apiKey.trim() : DEFAULT_WIIBUILDER_KEY };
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

  const root = baseUrl(host, port);
  const headers = authHeaders(apiKey);
  try {
    const [printerRes, jobRes, versionRes] = await Promise.all([
      fetch(`${root}/api/printer`, { headers, signal: AbortSignal.timeout(2500) }),
      fetch(`${root}/api/job`, { headers, signal: AbortSignal.timeout(2500) }).catch(() => null),
      fetch(`${root}/api/version`, { headers, signal: AbortSignal.timeout(2000) }).catch(() => null),
    ]);
    if (!printerRes.ok) {
      throw new Error(`Printer responded HTTP ${printerRes.status}`);
    }
    const printerJson = await printerRes.json() as {
      sd?: { ready?: boolean };
      state?: { text?: string; flags?: Record<string, boolean> };
      temperature?: {
        tool0?: { actual?: number; target?: number };
        bed?: { actual?: number; target?: number };
      };
    };
    const jobJson = jobRes && jobRes.ok
      ? await jobRes.json() as {
        job?: { file?: { name?: string }; estimatedPrintTime?: number };
        progress?: { completion?: number; printTime?: number; printTimeLeft?: number };
        state?: string;
      }
      : null;
    const versionJson = versionRes && versionRes.ok
      ? await versionRes.json() as { server?: string; text?: string }
      : null;

    const sdReady = Boolean(printerJson.sd?.ready ?? printerJson.state?.flags?.sdReady ?? false);
    return {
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
      firmwareVersion: versionJson?.server || versionJson?.text,
      message: sdReady ? 'Connected and TF card ready' : 'Connected — insert TF/microSD card for Wi-Fi prints',
    };
  } catch (e) {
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
      lastError: e instanceof Error ? e.message : 'Unable to reach printer',
      message: 'Printer unreachable on Wi-Fi. Check power, 2.4 GHz network, and IP address.',
    };
  }
}

export async function testWifiConnection(host: string, port = 80, apiKey?: string) {
  const root = baseUrl(host, port);
  const headers = authHeaders(apiKey);
  const status = await getWifiPrinterStatus(host, port, apiKey);
  let sdFreeMb: number | null = null;
  if (status.connected) {
    try {
      const filesRes = await fetch(`${root}/api/files/local`, { headers, signal: AbortSignal.timeout(2500) });
      if (filesRes.ok) {
        const data = await filesRes.json() as { free?: number };
        if (typeof data.free === 'number' && data.free > 0) sdFreeMb = Math.round(data.free / (1024 * 1024));
      }
    } catch {}
  }
  return {
    ok: status.connected,
    status,
    sdFreeMb,
    tip: status.connected
      ? status.sdReady
        ? 'Great! Your Tina 2 Plus v3 is ready for one-click Wi-Fi prints.'
        : 'Printer found, but TF card looks missing. Insert the microSD card before uploading G-code.'
      : 'Make sure the printer is on the same 2.4 GHz Wi-Fi. Check Control -> WiFi Network -> Show IP on the printer knob.',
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
  const root = baseUrl(host, port);
  const form = new FormData();
  const blob = new Blob([new Uint8Array(gcode)], { type: 'application/octet-stream' });
  form.append('file', blob, filename);
  form.append('select', 'true');
  form.append('print', startPrint ? 'true' : 'false');

  const res = await fetch(`${root}/api/files/local`, {
    method: 'POST',
    headers: authHeaders(apiKey),
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Upload failed (HTTP ${res.status}): ${errText.slice(0, 120) || 'Check TF card & printer state'}`);
  }
  return { ok: true, message: startPrint ? `Sent ${filename} and started printing!` : `Uploaded ${filename} to TF card.` };
}

export async function sendWifiJobCommand(host: string, port: number, apiKey: string | undefined, command: 'pause' | 'resume' | 'cancel') {
  const root = baseUrl(host, port);
  const body = command === 'cancel' ? { command: 'cancel' } : { command: 'pause', action: command };
  const res = await fetch(`${root}/api/job`, {
    method: 'POST',
    headers: { ...authHeaders(apiKey), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Command ${command} failed (HTTP ${res.status})`);
}

export async function sendWifiPrintheadHome(host: string, port: number, apiKey: string | undefined) {
  const root = baseUrl(host, port);
  const res = await fetch(`${root}/api/printer/printhead`, {
    method: 'POST',
    headers: { ...authHeaders(apiKey), 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'home', axes: ['x', 'y', 'z'] }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Home command failed (HTTP ${res.status})`);
}

export async function sendWifiTemps(host: string, port: number, apiKey: string | undefined, nozzleTemp: number, bedTemp: number) {
  const root = baseUrl(host, port);
  const headers = { ...authHeaders(apiKey), 'Content-Type': 'application/json' };
  await Promise.all([
    fetch(`${root}/api/printer/tool`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ command: 'target', targets: { tool0: nozzleTemp } }),
      signal: AbortSignal.timeout(5000),
    }),
    fetch(`${root}/api/printer/bed`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ command: 'target', target: bedTemp }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => null),
  ]);
}

function getLocalSubnets(): string[] {
  const subnets = new Set<string>();
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        const parts = info.address.split('.');
        if (parts.length === 4) subnets.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
      }
    }
  }
  return [...subnets];
}

export async function discoverPrinters(): Promise<DiscoveredPrinter[]> {
  const subnets = getLocalSubnets();
  const found: DiscoveredPrinter[] = [];
  const candidates: Array<{ host: string; port: number }> = [];
  for (const subnet of subnets.slice(0, 2)) {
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
          const res = await fetch(`http://${host}/api/version`, { signal: AbortSignal.timeout(450) });
          if (!res.ok) return;
          const ct = res.headers.get('content-type') || '';
          if (!ct.includes('json')) return;
          const data = await res.json() as { api?: string; server?: string; text?: string };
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

export function getLanUrls(port: number): string[] {
  const urls: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return urls.length > 0 ? urls : [`http://localhost:${port}`];
}
