import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import type { AppSettingsUpdate, MaterialId, PrintPresetId, SculptOptions, SliceSettings } from '../../../shared/types.js';
import { routeAiStyle, wantsLettering } from '../../../shared/aiStyle.js';
import { createSliceSettings, MATERIALS, PRINT_PRESETS } from '../../../shared/presets.js';
import { cancelAiGenerationJob, getAiGenerationJob, startAiGenerationJob } from '../ai/aiJobManager.js';
import { generateWithAi, listAvailableGeminiModels, testGeminiConnection } from '../ai/llmGenerator.js';
import { hasMesh3dProvider, pollMesh3dJob, startMesh3dJob } from '../ai/mesh3dApi.js';
import { referenceImage } from '../ai/sculpt/hillClimb.js';
import { getSculptMesh } from '../ai/sculpt/service.js';
import { sanitizeBlueprint } from '../ai/blueprintSchema.js';
import { getPublicSettings, loadSettings, saveSettings, updateSettings } from '../config/settingsStore.js';
import {
  compileAndSaveBlueprint,
  deleteLibraryModel,
  duplicateLibraryModel,
  getLibraryStl,
  listLibraryModels,
  saveLibraryModel,
} from '../library/libraryStore.js';
import {
  discoverPrinters,
  getLanUrls,
  getWifiPrinterStatus,
  PrinterUploadBusyError,
  sendWifiJobCommand,
  sendWifiPrintheadHome,
  sendWifiTemps,
  testWifiConnection,
} from '../printer/tinaWifiClient.js';
import {
  cancelPrinterUpload,
  getActivePrinterUpload,
  getPrinterUpload,
  startPrinterUpload,
  subscribePrinterUpload,
  UploadManagerError,
  waitForPrinterUpload,
  type PrinterUploadDefaults,
} from '../printer/uploadManager.js';
import { commandVirtualPrinter, getVirtualPrinterStatus } from '../printer/virtualPrinter.js';
import { inspectSampleGcode } from '../slicer/gcodeAnalyzer.js';
import {
  MAX_MODEL_FILE_BYTES,
  SlicerError,
  validateSliceSettings,
} from '../slicer/slicerErrors.js';
import { checkPrintability, getJobGcode, sliceModelBuffer, type SliceExecutionOptions } from '../slicer/slicerService.js';
import { computeMeshStats, meshToBinaryStl, parseModelBuffer, transformMesh } from '../slicer/stlParser.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MODEL_FILE_BYTES } });

function generationRequest(req: Request) {
  const prompt = String(req.body?.prompt || '').trim();
  const useMesh3d = Boolean(req.body?.useMesh3d) && !wantsLettering(prompt);
  const style = routeAiStyle(prompt, req.body?.style ?? (useMesh3d ? 'blueprint' : undefined));
  const options: SculptOptions = {};
  if (style === 'sculpt' && req.body?.refine === true) {
    options.refine = true;
    const { maxRounds, timeLimitMs, referenceImageBase64 } = req.body;
    if (maxRounds !== undefined && (!Number.isInteger(maxRounds) || maxRounds < 5 || maxRounds > 8)) return null;
    if (timeLimitMs !== undefined && (!Number.isInteger(timeLimitMs) || timeLimitMs < 1 || timeLimitMs > 600_000)) return null;
    if (referenceImageBase64 !== undefined) {
      try { referenceImage(referenceImageBase64); } catch { return null; }
    }
    Object.assign(options, { maxRounds, timeLimitMs, referenceImageBase64 });
  }
  return { prompt, style, useMesh3d, options };
}

export interface ApiRouterOptions {
  sliceOptions?: Omit<SliceExecutionOptions, 'signal'>;
  uploadOptions?: PrinterUploadDefaults;
}

export function createApiRouter(
  getPort: () => number,
  getBoundHosts?: () => ReadonlySet<string> | undefined,
  options: ApiRouterOptions = {},
): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, name: "Alana's 3D Studio" });
  });

  // --- Network / iPad QR ---
  router.get('/network/info', async (_req, res) => {
    try {
      const port = getPort();
      const urls = getLanUrls(port, getBoundHosts?.());
      const primaryUrl = urls[0];
      const qrDataUrl = await QRCode.toDataURL(primaryUrl, {
        width: 240,
        margin: 2,
        color: { dark: '#1F2430', light: '#FFFFFF' },
      });
      res.json({ urls, primaryUrl, qrDataUrl });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : 'Failed to build QR code' });
    }
  });

  // --- Settings ---
  router.get('/settings', (_req, res) => {
    res.json(getPublicSettings());
  });

  router.put('/settings', (req, res) => {
    const body = (req.body || {}) as AppSettingsUpdate;
    updateSettings(body);
    res.json(getPublicSettings());
  });

  // Match exact Tina 2 Plus v3 firmware MachineType & start/end scripts from TF card sample .gcode
  router.post('/settings/sample-gcode', upload.single('file'), (req, res) => {
    try {
      const text = req.file
        ? req.file.buffer.toString('utf8')
        : typeof req.body?.gcode === 'string'
          ? req.body.gcode
          : '';
      if (!text.trim()) {
        res.status(400).json({ error: 'Please upload a .gcode file from your Tina 2 Plus TF card.' });
        return;
      }
      const inspection = inspectSampleGcode(text);
      const patch: Record<string, unknown> = {
        sampleFilename: req.file?.originalname || 'sample.gcode',
        useSampleOverrides: true,
      };
      if (inspection.machineType) patch.machineType = inspection.machineType;
      if (inspection.startGcode) patch.customStartGcode = inspection.startGcode;
      if (inspection.endGcode) patch.customEndGcode = inspection.endGcode;
      saveSettings(patch);
      res.json({ ok: true, inspection, settings: getPublicSettings() });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : 'Failed to parse sample G-code' });
    }
  });

  // --- AI Generation ---
  router.post('/ai/generate', async (req, res) => {
    try {
      const request = generationRequest(req);
      if (!request) { res.status(400).json({ error: 'Invalid AI Vision options.' }); return; }
      const { prompt, style, useMesh3d, options } = request;
      if (!prompt) {
        res.status(400).json({ error: 'Type an idea first — like "cute cat wearing a crown"!' });
        return;
      }

      if (style === 'blueprint' && useMesh3d) {
        const provider = hasMesh3dProvider();
        if (provider) {
          try {
            const job = await startMesh3dJob(prompt, provider);
            res.json({ mode: 'job', engine: provider, jobId: job.jobId });
            return;
          } catch (e) {
            const fallback = await generateWithAi(prompt, 'blueprint');
            res.json({ ...fallback, note: `3D Mesh API unavailable (${e instanceof Error ? e.message : 'error'}) — built instant printable model instead.` });
            return;
          }
        }
      }

      const controller = new AbortController();
      res.once('close', () => { if (!res.writableEnded) controller.abort(); });
      const out = await generateWithAi(prompt, style, { signal: controller.signal }, options);
      res.json(out);
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : 'AI generation failed' });
    }
  });

  router.get('/ai/mesh/:id.stl', (req, res) => {
    const mesh = getSculptMesh(req.params.id);
    if (!mesh) {
      res.status(404).json({ error: 'Clay model expired. Please generate it again.' });
      return;
    }
    res.set('Cache-Control', 'no-store').type('model/stl').send(mesh);
  });

  router.post('/ai/voxel', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt || '').trim();
      if (!prompt) { res.status(400).json({ error: 'Describe a voxel sculpture first.' }); return; }
      const out = await generateWithAi(prompt, 'voxel');
      res.json(out);
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : 'Voxel generation failed' });
    }
  });

  router.post('/ai/doodle', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt || '').trim();
      if (!prompt) { res.status(400).json({ error: 'Describe a doodle to draw first.' }); return; }
      const out = await generateWithAi(prompt, 'doodle');
      res.json(out);
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : 'Doodle generation failed' });
    }
  });

  router.get('/ai/job/:jobId', async (req, res) => {
    const status = await pollMesh3dJob(req.params.jobId);
    if (!status) { res.status(404).json({ error: 'AI job not found' }); return; }
    res.json(status);
  });

  router.post('/ai/test-gemini', async (req, res) => {
    const s = loadSettings();
    const typedKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    const apiKey = typedKey || s.geminiApiKey;
    const model = typeof req.body?.model === 'string' && req.body.model.trim()
      ? req.body.model.trim()
      : (s.geminiModel || 'gemini-helium');
    res.json(await testGeminiConnection(apiKey, model));
  });

  router.post('/ai/gemini-models', async (req, res) => {
    const s = loadSettings();
    const typedKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    const apiKey = typedKey || s.geminiApiKey;
    res.json(await listAvailableGeminiModels(apiKey));
  });

  router.post('/ai/generate-job', (req, res) => {
    const request = generationRequest(req);
    if (!request) { res.status(400).json({ error: 'Invalid AI Vision options.' }); return; }
    const { prompt, style, useMesh3d, options } = request;
    if (!prompt) {
      res.status(400).json({ error: 'Type an idea first — like "cute cat wearing a crown"!' });
      return;
    }
    const job = startAiGenerationJob(prompt, style, useMesh3d, options);
    res.status(202).json({ jobId: job.jobId, job });
  });

  router.get('/ai/gen/:jobId', (req, res) => {
    const job = getAiGenerationJob(req.params.jobId);
    if (!job) { res.status(404).json({ error: 'AI generation job not found.' }); return; }
    res.json(job);
  });

  router.post('/ai/gen/:jobId/cancel', (req, res) => {
    const job = cancelAiGenerationJob(req.params.jobId);
    if (!job) { res.status(404).json({ error: 'AI generation job not found.' }); return; }
    res.json(job);
  });

  // --- Model Inspect & Auto-Fit Upload Helper ---
  router.post('/model/inspect', upload.single('file'), (req, res) => {
    try {
      if (!req.file) { res.status(400).json({ error: 'No model file uploaded' }); return; }
      const raw = parseModelBuffer(req.file.buffer, req.file.originalname);
      const fitted = transformMesh(raw, { autoFitIfOversized: true, centerBed: true });
      const stats = computeMeshStats(fitted);
      res.json({ stats, originalName: req.file.originalname });
    } catch (e) {
      if (e instanceof SlicerError) {
        res.status(e.statusCode).json({ error: e.message });
        return;
      }
      res.status(400).json({ error: e instanceof Error ? e.message : 'Could not read 3D file' });
    }
  });

  // --- Slicing ---
  router.post('/slice', upload.single('file'), (req, res) => handleModel(req, res, sliceModelBuffer));
  router.post('/printability', upload.single('file'), (req, res) => handleModel(req, res, checkPrintability));

  async function handleModel(req: Request, res: Response, run: typeof checkPrintability) {
    const abortController = new AbortController();
    const onClientDisconnect = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on('close', onClientDisconnect);
    req.on('aborted', onClientDisconnect);

    try {
      let modelBuffer: Buffer;
      let originalName = 'alana_model.stl';

      if (req.file) {
        modelBuffer = req.file.buffer;
        originalName = req.file.originalname || originalName;
      } else if (typeof req.body?.libraryId === 'string') {
        const found = getLibraryStl(req.body.libraryId);
        if (!found) { res.status(404).json({ error: 'Library model not found' }); return; }
        modelBuffer = found.buffer;
        originalName = `${found.item.title}.stl`;
      } else if (typeof req.body?.stlBase64 === 'string') {
        const b64 = req.body.stlBase64;
        if (Math.ceil((b64.length * 3) / 4) > MAX_MODEL_FILE_BYTES) {
          res.status(413).json({ error: 'Model data is too large to slice (max 40 MB).' });
          return;
        }
        modelBuffer = Buffer.from(b64, 'base64');
        originalName = String(req.body.filename || originalName);
      } else {
        res.status(400).json({ error: 'No 3D model provided to slice.' });
        return;
      }

      if (modelBuffer.length === 0) {
        res.status(400).json({ error: 'Uploaded 3D model file is empty.' });
        return;
      }

      let rawSettings: Partial<SliceSettings> = {};
      if (typeof req.body?.settings === 'string') {
        try {
          const parsed = JSON.parse(req.body.settings);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            res.status(400).json({ error: 'Slice settings must be a JSON object.' });
            return;
          }
          rawSettings = parsed as Partial<SliceSettings>;
        } catch {
          res.status(400).json({ error: 'Invalid slice settings JSON.' });
          return;
        }
      } else if (req.body?.settings && typeof req.body.settings === 'object' && !Array.isArray(req.body.settings)) {
        rawSettings = req.body.settings as Partial<SliceSettings>;
      } else if (req.body?.settings !== undefined) {
        res.status(400).json({ error: 'Slice settings must be an object.' });
        return;
      }

      const presetRaw = rawSettings.preset ?? 'balanced';
      if (typeof presetRaw !== 'string' || !(presetRaw in PRINT_PRESETS)) {
        res.status(400).json({ error: `Invalid print preset: "${String(presetRaw)}".` });
        return;
      }
      const materialRaw = rawSettings.material ?? 'PLA';
      if (typeof materialRaw !== 'string' || !(materialRaw in MATERIALS)) {
        res.status(400).json({ error: `Invalid filament material: "${String(materialRaw)}".` });
        return;
      }

      const mergedSettings = createSliceSettings(presetRaw as PrintPresetId, materialRaw as MaterialId, rawSettings);
      const settings = validateSliceSettings(mergedSettings);
      const result = await run(modelBuffer, originalName, settings, {
        ...options.sliceOptions,
        signal: abortController.signal,
      });
      if (!res.writableEnded && !abortController.signal.aborted) {
        res.json(result);
      }
    } catch (e) {
      if (res.headersSent || res.writableEnded || abortController.signal.aborted) {
        return;
      }
      if (e instanceof SlicerError) {
        res.status(e.statusCode).json({ error: e.message });
        return;
      }
      res.status(500).json({ error: e instanceof Error ? e.message : 'Slicing failed' });
    } finally {
      res.off('close', onClientDisconnect);
      req.off('aborted', onClientDisconnect);
    }
  }

  router.get('/slice/:jobId/gcode', (req, res) => {
    const found = getJobGcode(req.params.jobId);
    if (!found) { res.status(404).json({ error: 'Sliced job not found (it may have expired).' }); return; }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${found.meta.filename}"`);
    res.send(found.gcode);
  });

  // --- Library ---
  router.get('/library', (_req, res) => {
    res.json(listLibraryModels());
  });

  router.get('/library/:id/stl', (req, res) => {
    const found = getLibraryStl(req.params.id);
    if (!found) { res.status(404).json({ error: 'Model not found' }); return; }
    res.setHeader('Content-Type', 'model/stl');
    res.setHeader('Content-Disposition', `inline; filename="${found.item.title.replace(/[^a-z0-9_-]/gi, '_')}.stl"`);
    res.send(found.buffer);
  });

  router.post('/library', upload.single('file'), (req, res) => {
    try {
      if (req.file) {
        const parsed = parseModelBuffer(req.file.buffer, req.file.originalname);
        const fitted = transformMesh(parsed, { autoFitIfOversized: true, centerBed: true });
        const stl = meshToBinaryStl(fitted);
        const item = saveLibraryModel({
          title: String(req.body?.title || req.file.originalname.replace(/\.(stl|obj)$/i, '')),
          description: String(req.body?.description || 'Imported 3D model'),
          category: String(req.body?.category || 'toy'),
          color: String(req.body?.color || '#0EA5A4'),
          source: req.body?.source === 'ai' || req.body?.source === 'creator' || req.body?.source === 'voxel' || req.body?.source === 'doodle'
            ? req.body.source
            : 'upload',
          stlBuffer: stl,
          estimatedMinutes: req.body?.estimatedMinutes ? Number(req.body.estimatedMinutes) : undefined,
        });
        res.status(201).json(item);
        return;
      }

      if (req.body?.blueprint) {
        const bp = sanitizeBlueprint(req.body.blueprint);
        if (!bp) { res.status(400).json({ error: 'Invalid blueprint data' }); return; }
        const item = compileAndSaveBlueprint(
          bp,
          req.body.source === 'ai' || req.body.source === 'voxel' || req.body.source === 'doodle' ? req.body.source : 'creator',
          typeof req.body.color === 'string' ? req.body.color : undefined,
        );
        res.status(201).json(item);
        return;
      }

      res.status(400).json({ error: 'Provide an STL/OBJ file or blueprint JSON.' });
    } catch (e) {
      if (e instanceof SlicerError) {
        res.status(e.statusCode).json({ error: e.message });
        return;
      }
      res.status(400).json({ error: e instanceof Error ? e.message : 'Failed to save model' });
    }
  });

  router.post('/library/:id/duplicate', (req, res) => {
    const dup = duplicateLibraryModel(req.params.id);
    if (!dup) { res.status(404).json({ error: 'Model not found' }); return; }
    res.status(201).json(dup);
  });

  router.delete('/library/:id', (req, res) => {
    const ok = deleteLibraryModel(req.params.id);
    if (!ok) { res.status(404).json({ error: 'Model not found' }); return; }
    res.json({ ok: true });
  });

  // --- Printer Bridge ---
  router.get('/printer/status', async (_req, res) => {
    const s = loadSettings();
    if (s.printerMode === 'virtual') {
      res.json(getVirtualPrinterStatus());
      return;
    }
    res.json(await getWifiPrinterStatus(s.printerHost, s.printerPort, s.printerApiKey));
  });

  router.get('/printer/discover', async (_req, res) => {
    try {
      const printers = await discoverPrinters();
      res.json({ printers });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : 'Discovery failed', printers: [] });
    }
  });

  router.post('/printer/test', async (req, res) => {
    const s = loadSettings();
    const host = String(req.body?.host ?? s.printerHost ?? '').trim();
    const port = Number(req.body?.port ?? s.printerPort ?? 80) || 80;
    const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : s.printerApiKey;
    if (!host) {
      res.json({ ok: false, sdFreeMb: null, tip: 'Enter your Tina 2 Plus v3 IP address first (e.g. 192.168.1.42).' });
      return;
    }
    res.json(await testWifiConnection(host, port, apiKey));
  });

  router.post('/printer/uploads', (req, res) => {
    try {
      const job = startPrinterUpload(
        {
          jobId: String(req.body?.jobId || ''),
          startPrint: req.body?.startPrint !== false,
          nozzleTemp: Number(req.body?.nozzleTemp || MATERIALS.PLA.nozzleTemp),
          bedTemp: Number(req.body?.bedTemp || MATERIALS.PLA.bedTemp),
          retryOfUploadId: typeof req.body?.retryOfUploadId === 'string' ? req.body.retryOfUploadId : undefined,
          clientRequestId: typeof req.body?.clientRequestId === 'string' ? req.body.clientRequestId : undefined,
          verifyBeforeSend: req.body?.verifyBeforeSend === true,
        },
        options.uploadOptions,
      );
      const isTerminal = job.phase === 'done' || job.phase === 'failed' || job.phase === 'cancelled';
      res.status(isTerminal ? 200 : 202).json({ uploadId: job.uploadId, upload: job });
    } catch (e) {
      if (e instanceof PrinterUploadBusyError) {
        res.status(409).json({ error: e.message, code: e.code, activeUploadId: e.activeUploadId });
        return;
      }
      if (e instanceof UploadManagerError) {
        res.status(e.statusCode).json({ error: e.message, code: e.code, activeUploadId: e.activeUploadId });
        return;
      }
      const msg = e instanceof Error ? e.message : 'Failed to start printer upload';
      res.status(500).json({ error: msg });
    }
  });

  router.get('/printer/uploads/active', (_req, res) => {
    res.json({ upload: getActivePrinterUpload() });
  });

  router.get('/printer/uploads/:uploadId', (req, res) => {
    const job = getPrinterUpload(req.params.uploadId);
    if (!job) {
      res.status(404).json({ error: 'Printer upload job not found.' });
      return;
    }
    res.json(job);
  });

  router.get('/printer/uploads/:uploadId/events', (req, res) => {
    const uploadId = req.params.uploadId;
    const current = getPrinterUpload(uploadId);
    if (!current) {
      res.status(404).json({ error: 'Printer upload job not found.' });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const isTerminal = (phase: string) => phase === 'done' || phase === 'failed' || phase === 'cancelled';

    let closed = false;
    let unsubscribe: (() => void) | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    };

    const writeSnapshot = (snap: typeof current) => {
      if (closed || res.writableEnded) return;
      res.write(`event: progress\ndata: ${JSON.stringify(snap)}\n\n`);
      if (isTerminal(snap.phase)) {
        cleanup();
        res.end();
      }
    };

    req.on('close', cleanup);
    res.on('close', cleanup);

    if (isTerminal(current.phase)) {
      writeSnapshot(current);
      return;
    }

    unsubscribe = subscribePrinterUpload(uploadId, (snap) => {
      writeSnapshot(snap);
    });

    // Send latest state after subscribing so no transition between lookup and subscribe is missed.
    const latest = getPrinterUpload(uploadId) ?? current;
    writeSnapshot(latest);

    if (!closed) {
      heartbeat = setInterval(() => {
        if (closed || res.writableEnded) {
          cleanup();
          return;
        }
        res.write(': ping\n\n');
      }, 5000);
      heartbeat.unref();
    }
  });

  router.post('/printer/uploads/:uploadId/cancel', (req, res) => {
    try {
      const job = cancelPrinterUpload(req.params.uploadId);
      if (!job) {
        res.status(404).json({ error: 'Printer upload job not found.' });
        return;
      }
      res.json(job);
    } catch (e) {
      if (e instanceof UploadManagerError) {
        res.status(e.statusCode).json({ error: e.message, code: e.code });
        return;
      }
      res.status(500).json({ error: e instanceof Error ? e.message : 'Failed to cancel upload.' });
    }
  });

  router.post('/printer/send', async (req, res) => {
    try {
      const started = startPrinterUpload(
        {
          jobId: String(req.body?.jobId || ''),
          startPrint: req.body?.startPrint !== false,
          nozzleTemp: Number(req.body?.nozzleTemp || MATERIALS.PLA.nozzleTemp),
          bedTemp: Number(req.body?.bedTemp || MATERIALS.PLA.bedTemp),
          retryOfUploadId: typeof req.body?.retryOfUploadId === 'string' ? req.body.retryOfUploadId : undefined,
        },
        options.uploadOptions,
      );
      const finished = await waitForPrinterUpload(started.uploadId);
      const status =
        finished.printerStatus ??
        (finished.mode === 'virtual'
          ? getVirtualPrinterStatus()
          : await getWifiPrinterStatus(loadSettings().printerHost, loadSettings().printerPort, loadSettings().printerApiKey));
      res.json({
        ok: true,
        mode: finished.mode,
        message: finished.message || 'Sent to printer!',
        status,
        uploadId: finished.uploadId,
        alreadyPrinting: finished.alreadyPrinting,
      });
    } catch (e) {
      if (e instanceof PrinterUploadBusyError) {
        res.status(409).json({ error: e.message, code: e.code, activeUploadId: e.activeUploadId });
        return;
      }
      if (e instanceof UploadManagerError) {
        res.status(e.statusCode).json({ error: e.message, code: e.code });
        return;
      }
      const msg = e instanceof Error ? e.message : 'Failed to send print to Tina 2 Plus';
      console.error('[api/printer/send]', msg);
      res.status(502).json({ error: msg });
    }
  });

  router.post('/printer/command', async (req, res) => {
    try {
      const cmd = String(req.body?.command || '') as 'pause' | 'resume' | 'cancel' | 'home' | 'preheat' | 'cooldown';
      const s = loadSettings();
      if (s.printerMode === 'virtual') {
        commandVirtualPrinter(cmd);
        res.json({ ok: true, status: getVirtualPrinterStatus() });
        return;
      }
      if (!s.printerHost) { res.status(400).json({ error: 'No printer IP configured' }); return; }
      if (cmd === 'pause' || cmd === 'resume' || cmd === 'cancel') {
        await sendWifiJobCommand(s.printerHost, s.printerPort, s.printerApiKey, cmd);
      } else if (cmd === 'home') {
        await sendWifiPrintheadHome(s.printerHost, s.printerPort, s.printerApiKey);
      } else if (cmd === 'preheat') {
        await sendWifiTemps(s.printerHost, s.printerPort, s.printerApiKey, MATERIALS.PLA.nozzleTemp, MATERIALS.PLA.bedTemp);
      } else if (cmd === 'cooldown') {
        await sendWifiTemps(s.printerHost, s.printerPort, s.printerApiKey, 0, 0);
      } else {
        res.status(400).json({ error: 'Unknown printer command' });
        return;
      }
      res.json({ ok: true, status: await getWifiPrinterStatus(s.printerHost, s.printerPort, s.printerApiKey) });
    } catch (e) {
      res.status(502).json({ error: e instanceof Error ? e.message : 'Printer command failed' });
    }
  });

  // Return plain-language JSON errors for Multer upload limits and malformed payloads
  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'Uploaded file is too large (maximum 40 MB).' });
        return;
      }
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof SlicerError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    const maybeErr = err as { type?: string; status?: number; message?: string } | null;
    if (maybeErr?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request payload is too large.' });
      return;
    }
    if (err instanceof SyntaxError && typeof maybeErr?.status === 'number' && maybeErr.status >= 400 && maybeErr.status < 500) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unexpected server error' });
  });

  return router;
}
