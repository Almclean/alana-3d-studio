import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { FolderOpen, Settings, SlidersHorizontal, Sparkles, Tablet, Wand2 } from 'lucide-react';
import {
  buildDoodleBlueprint,
  buildNameplateBlueprint,
  compileBlueprintToGeometry,
  geometryToBinaryStl,
} from '@shared/blueprintCompiler';
import { createSliceSettings } from '@shared/presets';
import type {
  AiGenerateResponse,
  AiGenJobStatus,
  AiStyle,
  AppSettingsPublic,
  Blueprint3D,
  LibraryItem,
  MaterialId,
  PrintabilityCheck,
  PrintPresetId,
  PrinterStatus,
  SliceResult,
  SliceSettings,
  Vec2,
  Vec3,
} from '@shared/types';
import { api } from './lib/api';
import { modelSettings, printDecision } from './lib/printability';
import { loadStudioFont } from './lib/fonts';
import { computeGeometryStats, parseModelFileToGeometry } from './lib/meshUtils';
import { AiMakerPanel } from './components/AiMakerPanel';
import { CreatorsPanel } from './components/CreatorsPanel';
import { LibraryPanel } from './components/LibraryPanel';
import { PrintPanel } from './components/PrintPanel';
import { Viewport3D } from './components/Viewport3D';
import { SettingsDialog } from './components/SettingsDialog';
import { GrownUpsDialog } from './components/GrownUpsDialog';
import { KidHome } from './components/KidHome';
import { IpadQrDialog } from './components/IpadQrDialog';
import { ConfirmDialog } from './components/ConfirmDialog';
import { UploadProgressDialog } from './components/UploadProgressDialog';
import { usePrinterUpload } from './lib/usePrinterUpload';
import { readStoredUiMode, writeStoredUiMode, type KidView, type UiMode } from './lib/uiMode';

type MainTab = 'ai' | 'create' | 'library';
type CreatorSubTab = 'nameplate' | 'voxel' | 'doodle' | 'toys';

interface ToastItem {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

const DEFAULT_VOXELS: Vec3[] = (() => {
  const out: Vec3[] = [];
  const rows = ['01100110', '11111111', '11111111', '11111111', '01111110', '00111100', '00011000'];
  rows.forEach((r, idx) => {
    const y = rows.length - 1 - idx;
    for (let c = 0; c < r.length; c++) {
      if (r[c] === '1') out.push([c - 4, y, -1], [c - 4, y, 0], [c - 4, y, 1]);
    }
  });
  return out;
})();

export function App() {
  const [uiMode, setUiMode] = useState<UiMode>(() => readStoredUiMode());
  const [kidView, setKidView] = useState<KidView>('home');
  const [activeTab, setActiveTab] = useState<MainTab>('ai');
  const [creatorSubTab, setCreatorSubTab] = useState<CreatorSubTab>('nameplate');

  const [geometry, setGeometry] = useState<THREE.BufferGeometry | null>(null);
  const [modelTitle, setModelTitle] = useState("Alana's Star Keychain");
  const [modelDesc, setModelDesc] = useState('Personalized 3D keychain ready for your Tina 2 Plus v3');
  const [modelCategory, setModelCategory] = useState('keychain');
  const [modelSource, setModelSource] = useState<LibraryItem['source']>('starter');
  const [currentBlueprint, setCurrentBlueprint] = useState<Blueprint3D | null>(null);
  const [currentPrompt, setCurrentPrompt] = useState('Cute cat wearing a crown');
  const [filamentColor, setFilamentColor] = useState('#FF5A5F');

  // Voxel interactive state
  const [voxels, setVoxels] = useState<Vec3[]>(DEFAULT_VOXELS);
  const [voxelHistory, setVoxelHistory] = useState<Vec3[][]>([]);
  const [voxelSize, setVoxelSize] = useState(5);
  const [voxelTool, setVoxelTool] = useState<'add' | 'erase'>('add');
  const [voxelMirrorX, setVoxelMirrorX] = useState(true);
  const [externalDoodle, setExternalDoodle] = useState<{
    strokes: Array<{ points: Vec2[]; width: number }>;
    mode: 'relief' | 'cutter' | 'charm';
    title: string;
  } | null>(null);

  // Slice & Printer state
  const [sliceSettings, setSliceSettings] = useState<SliceSettings>(() => createSliceSettings('balanced', 'PLA'));
  const [sliceResult, setSliceResult] = useState<SliceResult | null>(null);
  const [preCheck, setPreCheck] = useState<PrintabilityCheck | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [pendingPrint, setPendingPrint] = useState<{ jobId: string; startPrint: boolean } | null>(null);
  const check = sliceResult ?? preCheck;
  const stlBytes = useMemo(() => geometry && geometryToBinaryStl(geometry), [geometry]);
  const stats = useMemo(() => geometry && computeGeometryStats(geometry, sliceSettings.scale, sliceSettings.rotationZ),
    [geometry, sliceSettings.scale, sliceSettings.rotationZ]);
  const [sliceError, setSliceError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'solid' | 'layers'>('solid');
  const [slicing, setSlicing] = useState(false);
  const sliceAbortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  const [printerError, setPrinterError] = useState<string | null>(null);

  const [appSettings, setAppSettings] = useState<AppSettingsPublic | null>(null);
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [printerStatus, setPrinterStatus] = useState<PrinterStatus | null>(null);
  const [aiJob, setAiJob] = useState<AiGenJobStatus | null>(null);
  const aiPollTimerRef = useRef<number | null>(null);
  const aiTickTimerRef = useRef<number | null>(null);
  const activeAiJobIdRef = useRef<string | null>(null);
  const aiJobStartClientRef = useRef<number>(0);

  // Dialogs & Toasts
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [grownUpsOpen, setGrownUpsOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LibraryItem | null>(null);
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);
  const fontRef = useRef<Awaited<ReturnType<typeof loadStudioFont>> | undefined>(undefined);
  const activeGeoRef = useRef<THREE.BufferGeometry | null>(null);

  const pushToast = useCallback((message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    const timeoutMs = tone === 'error' ? 9000 : 4200;
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, timeoutMs);
  }, []);

  const upload = usePrinterUpload({
    onTerminal: (job) => {
      if (job.printerStatus) {
        setPrinterStatus(job.printerStatus);
      }
      if (job.phase === 'done') {
        setPrinterError(null);
        pushToast(job.message || `Sent ${job.filename} to Tina 2 Plus v3!`, 'success');
      } else if (job.phase === 'failed') {
        const msg = job.error || 'Could not send to printer';
        setPrinterError(msg);
        pushToast(msg, 'error');
      } else if (job.phase === 'cancelled') {
        pushToast('Upload cancelled.', 'info');
      }
    },
  });

  const sending = Boolean(upload.session?.active && upload.session.phase !== 'slicing');
  useEffect(() => {
    sendingRef.current = sending;
  }, [sending]);

  const replaceGeometry = useCallback((nextGeo: THREE.BufferGeometry) => {
    if (sliceAbortRef.current) {
      sliceAbortRef.current.abort();
      sliceAbortRef.current = null;
      setSlicing(false);
    }
    if (activeGeoRef.current && activeGeoRef.current !== nextGeo) {
      activeGeoRef.current.dispose();
    }
    activeGeoRef.current = nextGeo;
    setGeometry(nextGeo);
    setSliceSettings(s => ({ ...s, scale: 1, rotationZ: 0 }));
    setSliceResult(null);
    setSliceError(null);
    setViewMode('solid');
  }, []);

  const applyBlueprint = useCallback(async (bp: Blueprint3D, source: LibraryItem['source'] = 'creator') => {
    try {
      let font = fontRef.current;
      const needsFont = bp.parts.find((p) => p.type === 'text3d');
      if (needsFont) {
        font = await loadStudioFont(needsFont.fontName || 'helvetiker_bold');
        if (!needsFont.fontName || needsFont.fontName === 'helvetiker_bold') fontRef.current = font;
      } else if (!font) {
        font = await loadStudioFont('helvetiker_bold').catch(() => undefined);
        fontRef.current = font;
      }
      const geo = compileBlueprintToGeometry(bp, font);
      setModelTitle(bp.title);
      setModelDesc(bp.description);
      setModelCategory(bp.category);
      setModelSource(source);
      setCurrentBlueprint(bp);
      if (bp.suggestedColor) setFilamentColor(bp.suggestedColor);
      replaceGeometry(geo);
    } catch (e) {
      pushToast(e instanceof Error ? e.message : 'Could not build 3D shape', 'error');
    }
  }, [replaceGeometry, pushToast]);

  // Initial load: starter model, settings, library, printer status
  useEffect(() => {
    const starterBp = buildNameplateBlueprint({
      text: 'ALANA',
      shape: 'pill',
      fontName: 'helvetiker_bold',
      width: 72,
      thickness: 3.6,
      textHeight: 2.6,
      keychainLoop: true,
      charm: 'star',
    });
    void applyBlueprint(starterBp, 'starter');
    void api.getSettings().then(setAppSettings).catch(() => {});
    void api.listLibrary().then(setLibraryItems).catch(() => {});
    void api.getPrinterStatus().then(setPrinterStatus).catch(() => {});
  }, []);

  // Poll printer status cleanly every 2.5s (paused while uploading G-code)
  useEffect(() => {
    const id = window.setInterval(() => {
      if (sendingRef.current) return;
      void api.getPrinterStatus().then(setPrinterStatus).catch(() => {});
    }, 2500);
    return () => window.clearInterval(id);
  }, []);

  // Never reuse a preview, approval or in-flight result for different settings.
  useLayoutEffect(() => {
    sliceAbortRef.current?.abort();
    setSliceResult(null);
    setSliceError(null);
    setPreCheck(null);
    setCheckError(null);
    setPendingPrint(null);
    setViewMode('solid');
  }, [geometry, sliceSettings]);

  useEffect(() => {
    if (!stlBytes || slicing || sliceResult) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.checkPrintability(stlBytes, modelTitle + '.stl', sliceSettings, controller.signal);
        if (!controller.signal.aborted) setPreCheck(result);
      } catch (err) {
        if (!controller.signal.aborted) setCheckError(err instanceof Error ? err.message : 'Could not check this model.');
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [stlBytes, modelTitle, sliceSettings, slicing, sliceResult]);

  const applyVoxelList = useCallback((nextVoxels: Vec3[], nextSize: number, title = 'Voxel Creation') => {
    setVoxels(nextVoxels);
    setVoxelSize(nextSize);
    void applyBlueprint({
      title,
      description: 'Interactive 3D block sculpture',
      category: 'voxel',
      suggestedColor: filamentColor,
      parts: [{ type: 'voxelGrid', voxelSize: nextSize, voxels: nextVoxels }],
    }, 'voxel');
  }, [applyBlueprint, filamentColor]);

  const handleToggleVoxel = useCallback((coord: Vec3, mode: 'add' | 'erase') => {
    setVoxelHistory((h) => [...h.slice(-20), voxels]);
    const targets: Vec3[] = [coord];
    if (voxelMirrorX && coord[0] !== 0) {
      targets.push([-coord[0], coord[1], coord[2]]);
    }
    const keySet = new Set(voxels.map((v) => `${v[0]},${v[1]},${v[2]}`));
    let next = [...voxels];
    if (mode === 'add') {
      for (const t of targets) {
        const k = `${t[0]},${t[1]},${t[2]}`;
        if (!keySet.has(k)) {
          keySet.add(k);
          next.push(t);
        }
      }
    } else {
      const drop = new Set(targets.map((t) => `${t[0]},${t[1]},${t[2]}`));
      next = next.filter((v) => !drop.has(`${v[0]},${v[1]},${v[2]}`));
    }
    applyVoxelList(next, voxelSize, modelTitle.startsWith('Voxel') ? modelTitle : 'Voxel Creation');
  }, [voxels, voxelMirrorX, voxelSize, applyVoxelList, modelTitle]);

  const handleUiModeChange = useCallback((next: UiMode) => {
    setUiMode(next);
    writeStoredUiMode(next);
  }, []);

  const handleAiResult = async (res: AiGenerateResponse, jobId: string) => {
    if (res.mode === 'sculpt' && res.sculpt && res.stlUrl) {
      const buf = await api.getSculptStl(res.stlUrl);
      if (activeAiJobIdRef.current !== jobId) return;
      const geo = parseModelFileToGeometry(buf, 'sculpt.stl');
      setModelTitle(res.sculpt.title);
      setModelDesc(res.sculpt.description);
      setModelCategory('figurine');
      setModelSource('ai');
      setCurrentBlueprint(null);
      setFilamentColor(res.sculpt.suggestedColor);
      replaceGeometry(geo);
    } else if (res.mode === 'blueprint' && res.blueprint) {
      await applyBlueprint(res.blueprint, 'ai');
    } else if (res.mode === 'voxel' && res.voxel) {
      setActiveTab('create');
      setCreatorSubTab('voxel');
      setKidView('voxel');
      applyVoxelList(res.voxel.voxels, res.voxel.voxelSize, res.voxel.title);
    } else if (res.mode === 'doodle' && res.doodle) {
      setActiveTab('create');
      setCreatorSubTab('doodle');
      setKidView('doodle');
      setExternalDoodle({ strokes: res.doodle.strokes, mode: res.doodle.mode, title: res.doodle.title });
      const bp = buildDoodleBlueprint(res.doodle.strokes, res.doodle.mode, 4.5, res.doodle.title);
      await applyBlueprint({ ...bp, suggestedColor: res.doodle.suggestedColor }, 'doodle');
    } else if (res.mode === 'job' && res.jobId) {
      pushToast('Sculpting 3D AI model in the cloud — this takes ~30–60s…', 'info');
      const poll = async () => {
        for (let i = 0; i < 45; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          const st = await api.aiJobStatus(res.jobId!);
          if (st.status === 'succeeded' && st.libraryId) {
            const buf = await api.getLibraryStl(st.libraryId);
            const geo = parseModelFileToGeometry(buf, `${st.title}.stl`);
            setModelTitle(st.title);
            setModelSource('ai');
            replaceGeometry(geo);
            void api.listLibrary().then(setLibraryItems);
            pushToast(`Finished sculpting "${st.title}"!`, 'success');
            return;
          }
          if (st.status === 'failed') {
            pushToast(st.error || '3D mesh generation failed', 'error');
            return;
          }
        }
      };
      void poll();
    }
  };

  const clearAiTimers = useCallback(() => {
    if (aiPollTimerRef.current !== null) {
      window.clearTimeout(aiPollTimerRef.current);
      aiPollTimerRef.current = null;
    }
    if (aiTickTimerRef.current !== null) {
      window.clearInterval(aiTickTimerRef.current);
      aiTickTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    activeAiJobIdRef.current = null;
    clearAiTimers();
    if (sliceAbortRef.current) {
      sliceAbortRef.current.abort();
      sliceAbortRef.current = null;
    }
  }, [clearAiTimers]);

  const cancelAiJob = useCallback(() => {
    const jobId = activeAiJobIdRef.current;
    if (!jobId) return;
    activeAiJobIdRef.current = null;
    clearAiTimers();
    void api.cancelAiGenJob(jobId).then((job) => {
      setAiJob(job);
      pushToast('Creation cancelled.', 'info');
    }).catch(() => {
      setAiJob((prev) => (prev && prev.jobId === jobId ? { ...prev, status: 'cancelled', phase: 'cancelled' } : prev));
      pushToast('Creation cancelled.', 'info');
    });
  }, [clearAiTimers, pushToast]);

  const startAiJob = useCallback(async (
    prompt: string,
    style: AiStyle,
    useMesh3d = false,
    refine = false,
  ) => {
    const clean = prompt.trim();
    if (!clean) return;

    const prevId = activeAiJobIdRef.current;
    if (prevId) {
      activeAiJobIdRef.current = null;
      clearAiTimers();
      void api.cancelAiGenJob(prevId).catch(() => {});
    }

    setCurrentPrompt(clean);
    aiJobStartClientRef.current = Date.now();
    try {
      const { jobId, job } = await api.startAiJob(clean, style, useMesh3d, refine);
      activeAiJobIdRef.current = jobId;
      setAiJob(job);

      aiTickTimerRef.current = window.setInterval(() => {
        if (activeAiJobIdRef.current !== jobId) return;
        const elapsed = Date.now() - aiJobStartClientRef.current;
        setAiJob((prev) => (prev && prev.jobId === jobId && prev.status === 'running'
          ? { ...prev, elapsedMs: Math.max(prev.elapsedMs, elapsed) }
          : prev));
      }, 200);

      const poll = async () => {
        if (activeAiJobIdRef.current !== jobId) return;
        try {
          const latest = await api.getAiGenJob(jobId);
          if (activeAiJobIdRef.current !== jobId) return;
          if (latest.status === 'running') {
            setAiJob(latest);
            aiPollTimerRef.current = window.setTimeout(() => void poll(), 450);
            return;
          }

          clearAiTimers();
          if (latest.status === 'succeeded' && latest.result) {
            await handleAiResult(latest.result, jobId);
            if (activeAiJobIdRef.current !== jobId) return;
            if (latest.result.note) {
              pushToast(latest.result.note, 'info');
            } else if (latest.result.mode !== 'job') {
              const title = latest.result.sculpt?.title || latest.result.blueprint?.title || latest.result.voxel?.title || latest.result.doodle?.title || clean;
              const modelSuffix =
                (latest.result.engine === 'gemini' || latest.result.engine === 'openai') && latest.result.model
                  ? ` with ${latest.result.engine === 'gemini' ? 'Gemini' : 'OpenAI'} (${latest.result.model})`
                  : '';
              pushToast(`Built "${title}"${modelSuffix}!`, 'success');
            }
          } else if (latest.status === 'failed') {
            pushToast(latest.error || 'Could not generate model', 'error');
          } else if (latest.status === 'cancelled') {
            pushToast('Creation cancelled.', 'info');
          }
          activeAiJobIdRef.current = null;
          setAiJob(latest);
        } catch (err) {
          if (activeAiJobIdRef.current !== jobId) return;
          activeAiJobIdRef.current = null;
          clearAiTimers();
          const error = err instanceof Error ? err.message : 'Lost connection while polling AI job';
          setAiJob(prev => prev?.jobId === jobId ? { ...prev, status: 'failed', phase: 'error', error } : prev);
          pushToast(error, 'error');
        }
      };

      aiPollTimerRef.current = window.setTimeout(() => void poll(), 450);
    } catch (e) {
      clearAiTimers();
      pushToast(e instanceof Error ? e.message : 'Could not start AI creation', 'error');
    }
  }, [clearAiTimers, pushToast, handleAiResult]);

  const handleSlice = async (opts?: { silentErrors?: boolean; onError?: (msg: string) => void; switchToLayers?: boolean }): Promise<SliceResult | null> => {
    if (!stlBytes) {
      const msg = 'Create or load a 3D model first!';
      setSliceError(msg);
      opts?.onError?.(msg);
      if (!opts?.silentErrors) pushToast(msg, 'error');
      return null;
    }
    if (sliceAbortRef.current) {
      sliceAbortRef.current.abort();
    }
    const controller = new AbortController();
    sliceAbortRef.current = controller;
    setSliceError(null);
    setSlicing(true);
    try {
      const res = await api.sliceStl(stlBytes, `${modelTitle}.stl`, sliceSettings, controller.signal);
      if (controller.signal.aborted) return null;
      setSliceResult(res);
      setSliceError(null);
      if (opts?.switchToLayers !== false) {
        setViewMode('layers');
      }
      if (res.printability.riskLevel === 'high') pushToast(res.warnings[0], 'error');
      else pushToast(`Sliced ${res.layerCount} layers for Tina 2 Plus v3!`, 'success');
      return res;
    } catch (e) {
      if (controller.signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
        return null;
      }
      const msg = e instanceof Error ? e.message : 'Slicing failed';
      setSliceError(msg);
      opts?.onError?.(msg);
      if (!opts?.silentErrors) pushToast(msg, 'error');
      return null;
    } finally {
      if (sliceAbortRef.current === controller) {
        sliceAbortRef.current = null;
        setSlicing(false);
      }
    }
  };

  const sendSlice = (sliced: SliceResult, startPrint: boolean) => upload.startUpload({
    jobId: sliced.jobId,
    filename: sliced.filename,
    startPrint,
    nozzleTemp: sliceSettings.nozzleTemp,
    bedTemp: sliceSettings.bedTemp,
  });

  const handleSliceAndSend = async (startPrint = true) => {
    if (upload.session?.active) {
      upload.reopenModal();
      return;
    }
    setPrinterError(null);

    let sliced = sliceResult;
    if (!sliced) {
      const previewName = `${modelTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20) || 'print'}.gcode`;
      upload.beginSlicing(previewName, startPrint, sliceSettings.nozzleTemp, sliceSettings.bedTemp);
      let capturedSliceErr: string | null = null;
      sliced = await handleSlice({
        silentErrors: true,
        switchToLayers: uiMode !== 'kid',
        onError: (msg) => { capturedSliceErr = msg; },
      });
      if (!sliced) {
        if (capturedSliceErr) {
          upload.failSlicing(capturedSliceErr);
        } else {
          upload.clearSlicing();
        }
        return;
      }
    }

    // Both print buttons go through the final job's assessment, even if the
    // live check was cancelled, unavailable or still running.
    const decision = printDecision(sliced);
    if (decision !== 'send') {
      upload.clearSlicing();
      if (decision === 'block') pushToast(sliced.warnings[0], 'error');
      else setPendingPrint({ jobId: sliced.jobId, startPrint });
      return;
    }
    await sendSlice(sliced, startPrint);
  };

  const handleCancelUploadModal = () => {
    if (upload.session?.phase === 'slicing') {
      if (sliceAbortRef.current) {
        sliceAbortRef.current.abort();
        sliceAbortRef.current = null;
      }
      setSlicing(false);
      upload.clearSlicing();
      pushToast('Slicing cancelled.', 'info');
      return;
    }
    void upload.cancelUpload();
  };

  const handleRetryUploadModal = () => {
    const s = upload.session;
    if (s?.jobId) {
      setPrinterError(null);
      void upload.startUpload({
        jobId: s.jobId,
        filename: s.filename,
        startPrint: s.startPrint,
        nozzleTemp: s.nozzleTemp,
        bedTemp: s.bedTemp,
        retryOfUploadId: s.uploadId ?? undefined,
        clientRequestId: s.uploadId ? undefined : s.clientRequestId,
        verifyBeforeSend: true,
      });
      return;
    }
    void handleSliceAndSend(s?.startPrint ?? true);
  };

  const handleExportStl = () => {
    if (!geometry) return;
    const stl = geometryToBinaryStl(geometry);
    const copy = new Uint8Array(stl.byteLength);
    copy.set(stl);
    const url = URL.createObjectURL(new Blob([copy], { type: 'model/stl' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${modelTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'alana_model'}.stl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveLibrary = async () => {
    if (!geometry) return;
    try {
      const stl = geometryToBinaryStl(geometry);
      const item = await api.saveLibraryStl(stl, {
        title: modelTitle,
        description: modelDesc,
        category: modelCategory,
        color: filamentColor,
        source: modelSource,
        estimatedMinutes: sliceResult ? Math.max(1, Math.round(sliceResult.estimatedSeconds / 60)) : undefined,
      });
      setLibraryItems((prev) => [item, ...prev]);
      pushToast(`Saved "${item.title}" to Alana's Library!`, 'success');
    } catch (e) {
      pushToast(e instanceof Error ? e.message : 'Failed to save model', 'error');
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const buf = await file.arrayBuffer();
      const geo = parseModelFileToGeometry(buf, file.name);
      const cleanName = file.name.replace(/\.(stl|obj)$/i, '').replace(/[_-]+/g, ' ');
      setModelTitle(cleanName || 'Imported Model');
      setModelDesc('Imported 3D file auto-fitted to the Tina 2 Plus v3 bed');
      setModelSource('upload');
      setCurrentBlueprint(null);
      replaceGeometry(geo);
      pushToast(`Loaded "${cleanName}" and centered on PEI plate!`, 'success');
    } catch (e) {
      pushToast(e instanceof Error ? e.message : 'Could not open 3D file', 'error');
    }
  };

  const handleLoadLibraryItem = async (item: LibraryItem) => {
    try {
      if (item.blueprint) {
        await applyBlueprint({ ...item.blueprint, title: item.title, suggestedColor: item.color }, item.source);
      } else {
        const buf = await api.getLibraryStl(item.id);
        const geo = parseModelFileToGeometry(buf, `${item.title}.stl`);
        setModelTitle(item.title);
        setModelDesc(item.description);
        setModelCategory(item.category);
        setFilamentColor(item.color);
        setModelSource(item.source);
        setCurrentBlueprint(null);
        replaceGeometry(geo);
      }
      pushToast(`Loaded "${item.title}"!`, 'info');
    } catch (e) {
      pushToast(e instanceof Error ? e.message : 'Failed to load model', 'error');
    }
  };

  const handleAutoFit = () => {
    if (!geometry) return;
    geometry.computeBoundingBox();
    const bb = geometry.boundingBox!;
    const turned = sliceSettings.rotationZ % 180 !== 0;
    const sx = turned ? bb.max.z - bb.min.z : bb.max.x - bb.min.x;
    const sy = bb.max.y - bb.min.y;
    const sz = turned ? bb.max.x - bb.min.x : bb.max.z - bb.min.z;
    const ratio = Math.min(94 / Math.max(1, sx), 94 / Math.max(1, sy), 104 / Math.max(1, sz));
    setSliceSettings((s) => ({ ...s, scale: Number(Math.max(0.25, Math.min(2.0, ratio)).toFixed(2)) }));
  };

  const handleCenter = () => {
    if (!geometry) return;
    geometry.computeBoundingBox();
    const bb = geometry.boundingBox!;
    geometry.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
    setSliceResult(null);
  };

  const handleRotate90 = () => {
    setSliceSettings((s) => ({ ...s, rotationZ: (s.rotationZ + 90) % 360 }));
  };

  const handleKidViewChange = (next: KidView) => {
    setKidView(next);
    if (next === 'voxel') {
      applyVoxelList(voxels, voxelSize, 'Voxel Creation');
    }
  };

  const handleVoxelUndo = () => {
    if (voxelHistory.length === 0) return;
    const prev = voxelHistory[voxelHistory.length - 1];
    setVoxelHistory((h) => h.slice(0, -1));
    applyVoxelList(prev, voxelSize);
  };

  const handleVoxelClear = () => {
    setVoxelHistory((h) => [...h.slice(-20), voxels]);
    applyVoxelList([[0, 0, 0]], voxelSize);
  };

  const handlePrinterCmd = async (cmd: 'pause' | 'resume' | 'cancel' | 'home' | 'preheat' | 'cooldown') => {
    setPrinterError(null);
    try {
      const r = await api.sendPrinterCommand(cmd);
      setPrinterStatus(r.status);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Printer command failed';
      setPrinterError(msg);
      pushToast(msg, 'error');
    }
  };

  return (
    <div className={`app-shell${uiMode === 'kid' ? ' app-shell--kid' : ''}`}>
      {uiMode === 'kid' ? (
        <>
          <header className="topbar topbar--kid">
            <div className="brand">
              <img src="/icon-512.png" alt="" className="brand-icon" />
              <div className="brand-text">
                <h1>Alana's 3D Studio</h1>
              </div>
            </div>

            <div className="topbar-actions">
              <button
                type="button"
                className="btn btn-soft grownups-trigger"
                aria-label="Open grown-ups panel"
                onClick={() => setGrownUpsOpen(true)}
              >
                <SlidersHorizontal size={16} aria-hidden="true" />
                <span>Grown-ups</span>
              </button>
            </div>
          </header>

          <KidHome
            kidView={kidView}
            onKidViewChange={handleKidViewChange}
            aiJob={aiJob}
            onStartAiJob={startAiJob}
            onCancelAiJob={cancelAiJob}
            onToast={pushToast}
            geometry={geometry}
            modelTitle={modelTitle}
            filamentColor={filamentColor}
            onColorChange={setFilamentColor}
            scale={sliceSettings.scale}
            onScaleChange={(scale) => setSliceSettings((s) => ({ ...s, scale }))}
            rotationZ={sliceSettings.rotationZ}
            onRotate90={handleRotate90}
            onAutoFit={handleAutoFit}
            onCenter={handleCenter}
            fitsBed={check?.fitsBed ?? stats?.fitsBed ?? true}
            preview={sliceResult?.preview ?? null}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            slicing={slicing}
            sending={sending}
            uploadSession={upload.session}
            onShowUploadProgress={upload.reopenModal}
            onPrint={() => void handleSliceAndSend(true)}
            printerStatus={printerStatus}
            voxels={voxels}
            voxelSize={voxelSize}
            voxelTool={voxelTool}
            voxelMirrorX={voxelMirrorX}
            onVoxelChange={applyVoxelList}
            onVoxelToolChange={setVoxelTool}
            onVoxelMirrorChange={setVoxelMirrorX}
            onVoxelUndo={handleVoxelUndo}
            onVoxelClear={handleVoxelClear}
            onToggleVoxel={handleToggleVoxel}
            onBlueprintChange={(bp, src) => void applyBlueprint(bp, src)}
            externalDoodle={externalDoodle}
            libraryItems={libraryItems}
            onImportFile={(f) => void handleImportFile(f)}
            onLoadItem={(it) => void handleLoadLibraryItem(it)}
            onSaveLibrary={() => void handleSaveLibrary()}
          />

          <GrownUpsDialog
            open={grownUpsOpen}
            onClose={() => setGrownUpsOpen(false)}
            uiMode={uiMode}
            onUiModeChange={handleUiModeChange}
            onOpenQr={() => setQrOpen(true)}
            stats={stats}
            check={check}
            checkError={checkError}
            sliceSettings={sliceSettings}
            onSliceSettingsChange={(patch) => { setSliceError(null); setSliceSettings((s) => ({ ...s, ...patch })); }}
            onPresetChange={(preset: PrintPresetId) => {
              setSliceError(null);
              setSliceSettings((s) => createSliceSettings(preset, s.material, modelSettings(s)));
            }}
            onMaterialChange={(material: MaterialId) => {
              setSliceError(null);
              setSliceSettings((s) => createSliceSettings(s.preset, material, modelSettings(s)));
            }}
            sliceResult={sliceResult}
            sliceError={sliceError}
            onClearSliceError={() => setSliceError(null)}
            slicing={slicing}
            onSlicePreview={async () => { await handleSlice({ switchToLayers: true }); }}
            onOpenLayerPreview={() => setViewMode('layers')}
            onExportStl={handleExportStl}
            onSaveLibrary={() => void handleSaveLibrary()}
            onCenter={handleCenter}
            onAutoFit={handleAutoFit}
            onRotate90={handleRotate90}
            printerStatus={printerStatus}
            printerError={printerError}
            onClearPrinterError={() => setPrinterError(null)}
            onPrinterCommand={(cmd) => void handlePrinterCmd(cmd)}
            onRequestStopPrint={() => setConfirmStopOpen(true)}
            appSettings={appSettings}
            onSettingsSaved={(next) => {
              setAppSettings(next);
              setPrinterError(null);
              void api.getPrinterStatus().then(setPrinterStatus);
            }}
            aiJob={aiJob}
            onToast={pushToast}
          />
        </>
      ) : (
        <>
          <header className="topbar">
            <div className="brand">
              <img src="/icon-512.png" alt="" className="brand-icon" />
              <div className="brand-text">
                <h1>Alana's 3D Studio</h1>
                <span className="brand-subtitle">Entina Tina 2 Plus v3 • 100 × 110 × 100 mm</span>
              </div>
            </div>

            <nav aria-label="Studio modes" className="mode-tabs" role="tablist">
              {([
                ['ai', 'AI Maker', Sparkles],
                ['create', 'Create', Wand2],
                ['library', 'Library', FolderOpen],
              ] as const).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  className="mode-tab"
                  aria-selected={activeTab === id}
                  onClick={() => setActiveTab(id)}
                >
                  <Icon size={17} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              ))}
            </nav>

            <div className="topbar-actions">
              <button
                type="button"
                className="btn btn-teal"
                style={{ minHeight: 42, padding: '0.4rem 0.8rem', fontSize: '0.88rem' }}
                aria-label="Switch to Kid Mode"
                onClick={() => handleUiModeChange('kid')}
              >
                <Sparkles size={16} aria-hidden="true" />
                <span>Kid Mode</span>
              </button>
              <button type="button" className="btn btn-soft" aria-label="iPad — open on tablet" onClick={() => setQrOpen(true)}>
                <Tablet size={17} aria-hidden="true" />
                <span className="hide-xs">iPad</span>
              </button>
              <button type="button" className="btn btn-soft" aria-label="Open printer and AI settings" onClick={() => setSettingsOpen(true)}>
                <Settings size={18} aria-hidden="true" />
                <span>Settings</span>
              </button>
            </div>
          </header>

          <main className="workspace">
            <div className="panel-column">
              {activeTab === 'ai' && (
                <AiMakerPanel
                  settings={appSettings}
                  currentPrompt={currentPrompt}
                  aiJob={aiJob}
                  onStartJob={startAiJob}
                  onCancelJob={cancelAiJob}
                  onToast={pushToast}
                />
              )}
              {activeTab === 'create' && (
                <CreatorsPanel
                  activeSubTab={creatorSubTab}
                  onSubTabChange={(sub) => {
                    setCreatorSubTab(sub);
                    if (sub === 'voxel') applyVoxelList(voxels, voxelSize, 'Voxel Creation');
                  }}
                  voxels={voxels}
                  voxelSize={voxelSize}
                  voxelTool={voxelTool}
                  voxelMirrorX={voxelMirrorX}
                  onVoxelChange={applyVoxelList}
                  onVoxelToolChange={setVoxelTool}
                  onVoxelMirrorChange={setVoxelMirrorX}
                  onVoxelUndo={handleVoxelUndo}
                  onVoxelClear={handleVoxelClear}
                  onBlueprintChange={(bp, src) => void applyBlueprint(bp, src)}
                  externalDoodle={externalDoodle}
                  onToast={pushToast}
                />
              )}
              {activeTab === 'library' && (
                <LibraryPanel
                  items={libraryItems}
                  onImportFile={(f) => void handleImportFile(f)}
                  onLoadItem={(it) => void handleLoadLibraryItem(it)}
                  onDuplicateItem={async (it) => {
                    const dup = await api.duplicateLibraryItem(it.id);
                    setLibraryItems((prev) => [dup, ...prev]);
                    pushToast(`Duplicated "${it.title}"`, 'success');
                  }}
                  onRequestDelete={(it) => setDeleteTarget(it)}
                />
              )}
            </div>

            <div className="viewport-column">
              <Viewport3D
                geometry={geometry}
                modelTitle={modelTitle}
                filamentColor={filamentColor}
                onColorChange={setFilamentColor}
                scale={sliceSettings.scale}
                onScaleChange={(scale) => setSliceSettings((s) => ({ ...s, scale }))}
                rotationZ={sliceSettings.rotationZ}
                onRotate90={handleRotate90}
                onAutoFit={handleAutoFit}
                onCenter={handleCenter}
                fitsBed={check?.fitsBed ?? stats?.fitsBed ?? true}
                preview={sliceResult?.preview ?? null}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                aiJob={aiJob}
                voxelInteraction={{
                  active: activeTab === 'create' && creatorSubTab === 'voxel',
                  tool: voxelTool,
                  mirrorX: voxelMirrorX,
                  voxelSize,
                  voxels,
                  onToggleVoxel: handleToggleVoxel,
                }}
              />
            </div>

            <PrintPanel
              stats={stats}
              check={check}
              checkError={checkError}
              settings={sliceSettings}
              onSettingsChange={(patch) => { setSliceError(null); setSliceSettings((s) => ({ ...s, ...patch })); }}
              onPresetChange={(preset: PrintPresetId) => {
                setSliceError(null);
                setSliceSettings((s) => createSliceSettings(preset, s.material, modelSettings(s)));
              }}
              onMaterialChange={(material: MaterialId) => {
                setSliceError(null);
                setSliceSettings((s) => createSliceSettings(s.preset, material, modelSettings(s)));
              }}
              sliceResult={sliceResult}
              sliceError={sliceError}
              onClearSliceError={() => setSliceError(null)}
              slicing={slicing}
              sending={sending}
              uploadSession={upload.session}
              onShowUploadProgress={upload.reopenModal}
              onSlicePreview={() => void handleSlice()}
              onSliceAndSend={() => void handleSliceAndSend(true)}
              onExportStl={handleExportStl}
              onSaveLibrary={() => void handleSaveLibrary()}
              printerStatus={printerStatus}
              printerError={printerError}
              onClearPrinterError={() => setPrinterError(null)}
              onPrinterCommand={(cmd) => void handlePrinterCmd(cmd)}
              onRequestStopPrint={() => setConfirmStopOpen(true)}
            />
          </main>

          <SettingsDialog
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            settings={appSettings}
            onSaved={(next) => {
              setAppSettings(next);
              setPrinterError(null);
              void api.getPrinterStatus().then(setPrinterStatus);
            }}
            onToast={pushToast}
            uiMode={uiMode}
            onUiModeChange={handleUiModeChange}
          />
        </>
      )}

      <IpadQrDialog open={qrOpen} onClose={() => setQrOpen(false)} />

      <UploadProgressDialog
        session={upload.session}
        onClose={upload.closeModal}
        onCancel={handleCancelUploadModal}
        onRetry={handleRetryUploadModal}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete saved model?"
        message={deleteTarget ? `Remove "${deleteTarget.title}" from Alana's Library? This cannot be undone.` : ''}
        confirmLabel="Delete"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (!deleteTarget) return;
          const target = deleteTarget;
          setDeleteTarget(null);
          void api.deleteLibraryItem(target.id).then(() => {
            setLibraryItems((prev) => prev.filter((i) => i.id !== target.id));
            pushToast(`Removed "${target.title}"`, 'info');
          });
        }}
      />

      <ConfirmDialog
        open={!!pendingPrint && pendingPrint.jobId === sliceResult?.jobId}
        title="High print risk • Ask a grown-up"
        message={sliceResult?.warnings.join(' ') ?? ''}
        confirmLabel="Print anyway"
        onCancel={() => setPendingPrint(null)}
        onConfirm={() => {
          setPendingPrint(null);
          if (pendingPrint && sliceResult?.jobId === pendingPrint.jobId && printDecision(sliceResult) === 'confirm') {
            void sendSlice(sliceResult, pendingPrint.startPrint);
          }
        }}
      />

      <ConfirmDialog
        open={confirmStopOpen}
        title="Stop current print?"
        message="This will cancel the active job on your Tina 2 Plus v3 and cool down the nozzle and PEI bed."
        confirmLabel="Stop Print"
        onCancel={() => setConfirmStopOpen(false)}
        onConfirm={() => {
          setConfirmStopOpen(false);
          void handlePrinterCmd('cancel');
          pushToast('Print cancelled.', 'info');
        }}
      />

      <div className="toast-region" aria-live="polite" aria-atomic="true">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`} role={t.tone === 'error' ? 'alert' : 'status'}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
export default App;
