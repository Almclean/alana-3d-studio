import { MATERIALS } from '@shared/presets';
import type {
  AiGenerateResponse,
  AiGenJobStatus,
  AiStyle,
  AiJobStatus,
  AppSettingsPublic,
  AppSettingsUpdate,
  Blueprint3D,
  DiscoveredPrinter,
  GeminiModelsResponse,
  GeminiTestResult,
  LibraryItem,
  PrintabilityCheck,
  PrinterStatus,
  PrinterUploadJobStatus,
  SliceResult,
  SliceSettings,
} from '@shared/types';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly activeUploadId?: string;

  constructor(message: string, status: number, opts?: { code?: string; activeUploadId?: string }) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = opts?.code;
    this.activeUploadId = opts?.activeUploadId;
  }
}

function fallbackHttpError(status: number): string {
  if (status === 504) return 'Slicing took too long and timed out. Try a simpler model or coarser layer height.';
  if (status === 413) return 'Model file is too large or complex to process. Try simplifying it first.';
  if (status === 429 || status === 503) return 'The slicer is busy right now. Please wait a moment and try again.';
  if (status === 400) return 'Invalid model or slice settings.';
  return `Request failed (${status})`;
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = fallbackHttpError(res.status);
    let code: string | undefined;
    let activeUploadId: string | undefined;
    try {
      const err = await res.json();
      if (err?.error) msg = err.error;
      if (typeof err?.code === 'string') code = err.code;
      if (typeof err?.activeUploadId === 'string') activeUploadId = err.activeUploadId;
    } catch {}
    throw new ApiRequestError(msg, res.status, { code, activeUploadId });
  }
  return res.json() as Promise<T>;
}

function sliceForm(stlBytes: Uint8Array, filename: string, settings: SliceSettings) {
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(stlBytes)], { type: 'model/stl' }), filename);
  fd.append('settings', JSON.stringify(settings));
  return fd;
}

export const api = {
  getSettings: () => jsonFetch<AppSettingsPublic>('/api/settings'),
  saveSettings: (patch: AppSettingsUpdate) =>
    jsonFetch<AppSettingsPublic>('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  uploadSampleGcode: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return jsonFetch<{ ok: boolean; inspection: { machineType: string | null; hasG29: boolean }; settings: AppSettingsPublic }>(
      '/api/settings/sample-gcode',
      { method: 'POST', body: fd },
    );
  },

  getNetworkInfo: () => jsonFetch<{ urls: string[]; primaryUrl: string; qrDataUrl: string }>('/api/network/info'),

  aiGenerate: (prompt: string, style: AiStyle, useMesh3d = false, refine = false) =>
    jsonFetch<AiGenerateResponse>('/api/ai/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, style, useMesh3d, refine }),
    }),
  startAiJob: (prompt: string, style: AiStyle, useMesh3d = false, refine = false) =>
    jsonFetch<{ jobId: string; job: AiGenJobStatus }>('/api/ai/generate-job', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, style, useMesh3d, refine }),
    }),
  getSculptStl: async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Could not load the clay model. Please generate it again.');
    return res.arrayBuffer();
  },
  getAiGenJob: (jobId: string) => jsonFetch<AiGenJobStatus>(`/api/ai/gen/${jobId}`),
  cancelAiGenJob: (jobId: string) =>
    jsonFetch<AiGenJobStatus>(`/api/ai/gen/${jobId}/cancel`, { method: 'POST' }),
  aiJobStatus: (jobId: string) => jsonFetch<AiJobStatus>(`/api/ai/job/${jobId}`),
  testGemini: (apiKey?: string, model?: string) =>
    jsonFetch<GeminiTestResult>('/api/ai/test-gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, model }),
    }),
  listGeminiModels: (apiKey?: string) =>
    jsonFetch<GeminiModelsResponse>('/api/ai/gemini-models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey }),
    }),

  sliceStl: (bytes: Uint8Array, filename: string, settings: SliceSettings, signal?: AbortSignal) =>
    jsonFetch<SliceResult>('/api/slice', { method: 'POST', body: sliceForm(bytes, filename, settings), signal }),

  checkPrintability: (bytes: Uint8Array, filename: string, settings: SliceSettings, signal: AbortSignal) =>
    jsonFetch<PrintabilityCheck>('/api/printability', { method: 'POST', body: sliceForm(bytes, filename, settings), signal }),

  listLibrary: () => jsonFetch<LibraryItem[]>('/api/library'),
  getLibraryStl: async (id: string): Promise<ArrayBuffer> => {
    const res = await fetch(`/api/library/${id}/stl`);
    if (!res.ok) throw new Error('Could not load model STL.');
    return res.arrayBuffer();
  },
  saveLibraryStl: (stlBytes: Uint8Array, meta: { title: string; description: string; category: string; color: string; source: LibraryItem['source']; estimatedMinutes?: number }) => {
    const fd = new FormData();
    const copy = new Uint8Array(stlBytes.byteLength);
    copy.set(stlBytes);
    fd.append('file', new Blob([copy], { type: 'model/stl' }), `${meta.title || 'model'}.stl`);
    fd.append('title', meta.title);
    fd.append('description', meta.description);
    fd.append('category', meta.category);
    fd.append('color', meta.color);
    fd.append('source', meta.source);
    if (meta.estimatedMinutes) fd.append('estimatedMinutes', String(meta.estimatedMinutes));
    return jsonFetch<LibraryItem>('/api/library', { method: 'POST', body: fd });
  },
  saveLibraryBlueprint: (blueprint: Blueprint3D, color: string, source: LibraryItem['source'] = 'creator') =>
    jsonFetch<LibraryItem>('/api/library', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blueprint, color, source }),
    }),
  duplicateLibraryItem: (id: string) =>
    jsonFetch<LibraryItem>(`/api/library/${id}/duplicate`, { method: 'POST' }),
  deleteLibraryItem: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/library/${id}`, { method: 'DELETE' }),

  getPrinterStatus: () => jsonFetch<PrinterStatus>('/api/printer/status'),
  discoverPrinters: () => jsonFetch<{ printers: DiscoveredPrinter[] }>('/api/printer/discover'),
  testPrinter: (host: string, port: number, apiKey?: string) =>
    jsonFetch<{ ok: boolean; sdFreeMb: number | null; tip: string; status?: PrinterStatus }>('/api/printer/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host, port, apiKey }),
    }),
  sendToPrinter: (jobId: string, startPrint = true, nozzleTemp = MATERIALS.PLA.nozzleTemp, bedTemp = MATERIALS.PLA.bedTemp) =>
    jsonFetch<{ ok: boolean; mode: string; message: string; status: PrinterStatus }>('/api/printer/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId, startPrint, nozzleTemp, bedTemp }),
    }),
  startPrinterUpload: (
    jobId: string,
    startPrint = true,
    nozzleTemp = MATERIALS.PLA.nozzleTemp,
    bedTemp = MATERIALS.PLA.bedTemp,
    retryOfUploadId?: string,
    opts?: { clientRequestId?: string; verifyBeforeSend?: boolean },
  ) =>
    jsonFetch<{ uploadId: string; upload: PrinterUploadJobStatus }>('/api/printer/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId,
        startPrint,
        nozzleTemp,
        bedTemp,
        retryOfUploadId,
        clientRequestId: opts?.clientRequestId,
        verifyBeforeSend: opts?.verifyBeforeSend,
      }),
    }),
  getPrinterUpload: (uploadId: string) =>
    jsonFetch<PrinterUploadJobStatus>(`/api/printer/uploads/${encodeURIComponent(uploadId)}`),
  getActivePrinterUpload: () =>
    jsonFetch<{ upload: PrinterUploadJobStatus | null }>('/api/printer/uploads/active'),
  cancelPrinterUpload: (uploadId: string) =>
    jsonFetch<PrinterUploadJobStatus>(`/api/printer/uploads/${encodeURIComponent(uploadId)}/cancel`, {
      method: 'POST',
    }),
  sendPrinterCommand: (command: 'pause' | 'resume' | 'cancel' | 'home' | 'preheat' | 'cooldown') =>
    jsonFetch<{ ok: boolean; status: PrinterStatus }>('/api/printer/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command }),
    }),
};
