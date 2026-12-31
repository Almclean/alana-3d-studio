import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Crosshair,
  Download,
  Flame,
  Home,
  KeyRound,
  Layers,
  Maximize2,
  Pause,
  Play,
  Printer,
  Radar,
  RefreshCw,
  RotateCw,
  Save,
  Sliders,
  Snowflake,
  Sparkles,
  Square,
  Tablet,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import {
  MATERIALS,
  PRINT_PRESETS,
  formatDuration,
  kidFriendlyTimeComparison,
} from '@shared/presets';
import type {
  AiGenJobStatus,
  AppSettingsPublic,
  DiscoveredPrinter,
  GeminiModelOption,
  GeminiTestResult,
  GeminiThinkingLevel,
  MaterialId,
  MeshStats,
  PrintPresetId,
  PrinterStatus,
  SliceResult,
  SliceSettings,
} from '@shared/types';
import { api } from '../lib/api';
import { useDialogLightDismiss } from '../lib/dialogUtils';
import type { UiMode } from '../lib/uiMode';

type GrownUpTab = 'slicer' | 'printer' | 'ai';

interface GrownUpsDialogProps {
  open: boolean;
  onClose: () => void;
  uiMode: UiMode;
  onUiModeChange: (mode: UiMode) => void;
  onOpenQr: () => void;

  // Slicer & Model
  stats: MeshStats | null;
  sliceSettings: SliceSettings;
  onSliceSettingsChange: (patch: Partial<SliceSettings>) => void;
  onPresetChange: (preset: PrintPresetId) => void;
  onMaterialChange: (material: MaterialId) => void;
  sliceResult: SliceResult | null;
  sliceError: string | null;
  onClearSliceError: () => void;
  slicing: boolean;
  onSlicePreview: () => Promise<void>;
  onOpenLayerPreview: () => void;
  onExportStl: () => void;
  onSaveLibrary: () => void;
  onCenter: () => void;
  onAutoFit: () => void;
  onRotate90: () => void;

  // Printer status & commands
  printerStatus: PrinterStatus | null;
  printerError: string | null;
  onClearPrinterError: () => void;
  onPrinterCommand: (cmd: 'pause' | 'resume' | 'cancel' | 'home' | 'preheat' | 'cooldown') => void;
  onRequestStopPrint: () => void;

  // App Settings (Printer setup + AI keys)
  appSettings: AppSettingsPublic | null;
  onSettingsSaved: (next: AppSettingsPublic) => void;
  aiJob: AiGenJobStatus | null;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const GEMINI_MODEL_GROUPS = [
  {
    label: 'Recommended',
    options: [
      { value: 'gemini-helium', label: 'Gemini Helium (Default)' },
      { value: 'auto', label: 'Auto — Helium with Fallback' },
    ],
  },
  {
    label: 'Gemini 4',
    options: [
      { value: 'gemini-4-neon', label: 'Gemini 4 Neon (Frontier Fast)' },
      { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon (Strongest Reasoning)' },
      { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    ],
  },
  {
    label: 'Gemini 3',
    options: [
      { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
      { value: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
      { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Fastest & Lowest Cost)' },
      { value: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite' },
      { value: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (Preview)' },
      { value: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (Preview)' },
    ],
  },
  {
    label: 'Legacy (Existing Accounts)',
    options: [
      { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' },
    ],
  },
] as const;

const KNOWN_GEMINI_MODEL_IDS = new Set<string>(
  GEMINI_MODEL_GROUPS.flatMap((g) => g.options.map((o) => o.value)),
);

function formatElapsedSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

export function GrownUpsDialog({
  open,
  onClose,
  uiMode,
  onUiModeChange,
  onOpenQr,
  stats,
  sliceSettings,
  onSliceSettingsChange,
  onPresetChange,
  onMaterialChange,
  sliceResult,
  sliceError,
  onClearSliceError,
  slicing,
  onSlicePreview,
  onOpenLayerPreview,
  onExportStl,
  onSaveLibrary,
  onCenter,
  onAutoFit,
  onRotate90,
  printerStatus,
  printerError,
  onClearPrinterError,
  onPrinterCommand,
  onRequestStopPrint,
  appSettings,
  onSettingsSaved,
  aiJob,
  onToast,
}: GrownUpsDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const sampleRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<GrownUpTab>('slicer');

  // Printer & AI settings form state
  const [printerMode, setPrinterMode] = useState<'virtual' | 'wifi'>('virtual');
  const [printerHost, setPrinterHost] = useState('');
  const [printerPort, setPrinterPort] = useState(80);
  const [printerApiKey, setPrinterApiKey] = useState('');
  const [machineType, setMachineType] = useState('ENTINA TINA2Plus');
  const [useSampleOverrides, setUseSampleOverrides] = useState(false);
  const [slicerPreference, setSlicerPreference] = useState<'builtin' | 'external'>('builtin');
  const [geminiKey, setGeminiKey] = useState('');
  const [geminiModel, setGeminiModel] = useState('gemini-helium');
  const [geminiThinkingLevel, setGeminiThinkingLevel] = useState<GeminiThinkingLevel>('medium');
  const [openaiKey, setOpenaiKey] = useState('');
  const [meshyKey, setMeshyKey] = useState('');
  const [tripoKey, setTripoKey] = useState('');

  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredPrinter[]>([]);
  const [testResult, setTestResult] = useState<{ ok: boolean; tip: string; sdFreeMb: number | null } | null>(null);
  const [testingGemini, setTestingGemini] = useState(false);
  const [loadingGeminiModels, setLoadingGeminiModels] = useState(false);
  const [extraGeminiModels, setExtraGeminiModels] = useState<GeminiModelOption[]>([]);
  const [geminiTestResult, setGeminiTestResult] = useState<GeminiTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);

  useDialogLightDismiss(ref, open);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (appSettings) {
        setPrinterMode(appSettings.printerMode);
        setPrinterHost(appSettings.printerHost);
        setPrinterPort(appSettings.printerPort);
        setMachineType(appSettings.machineType);
        setUseSampleOverrides(appSettings.useSampleOverrides);
        setSlicerPreference(appSettings.slicerPreference);
        setGeminiModel(appSettings.geminiModel || 'gemini-helium');
        setGeminiThinkingLevel(appSettings.geminiThinkingLevel || 'medium');
      }
      setTestResult(null);
      setGeminiTestResult(null);
      setExtraGeminiModels([]);
      setDiscovered([]);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, appSettings]);

  const handleClose = () => {
    if (ref.current) ref.current.returnValue = '';
    onClose();
  };

  const handleDiscover = async () => {
    setDiscovering(true);
    try {
      const r = await api.discoverPrinters();
      setDiscovered(r.printers);
      if (r.printers.length === 0) onToast('No Tina 2 Plus found automatically — enter the IP from Control -> WiFi Network -> Show IP.', 'info');
      else onToast(`Found ${r.printers.length} printer(s) on your Wi-Fi!`, 'success');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Scan failed', 'error');
    } finally {
      setDiscovering(false);
    }
  };

  const handleTestPrinter = async () => {
    try {
      const r = await api.testPrinter(printerHost, printerPort, printerApiKey || undefined);
      setTestResult(r);
    } catch (e) {
      setTestResult({ ok: false, sdFreeMb: null, tip: e instanceof Error ? e.message : 'Test failed' });
    }
  };

  const handleTestGemini = async () => {
    setTestingGemini(true);
    setGeminiTestResult(null);
    try {
      const r = await api.testGemini(geminiKey.trim() || undefined, geminiModel);
      setGeminiTestResult(r);
    } catch (e) {
      setGeminiTestResult({ ok: false, message: e instanceof Error ? e.message : 'Gemini test failed' });
    } finally {
      setTestingGemini(false);
    }
  };

  const handleRefreshGeminiModels = async () => {
    setLoadingGeminiModels(true);
    setGeminiTestResult(null);
    try {
      const r = await api.listGeminiModels(geminiKey.trim() || undefined);
      if (!r.ok) {
        setGeminiTestResult({ ok: false, message: r.error || 'Could not load Gemini models.' });
        return;
      }
      const extras = r.models.filter((m) => !KNOWN_GEMINI_MODEL_IDS.has(m.id));
      setExtraGeminiModels(extras);
      setGeminiTestResult({
        ok: true,
        message: `Found ${r.models.length} text model(s) available on your Gemini key${extras.length ? ` (${extras.length} extra added)` : ''}.`,
      });
    } catch (e) {
      setGeminiTestResult({ ok: false, message: e instanceof Error ? e.message : 'Could not load Gemini models.' });
    } finally {
      setLoadingGeminiModels(false);
    }
  };

  const handleSampleUpload = async (file: File) => {
    try {
      const r = await api.uploadSampleGcode(file);
      setMachineType(r.settings.machineType);
      setUseSampleOverrides(true);
      onSettingsSaved(r.settings);
      onToast(`Matched firmware directive "${r.inspection.machineType || r.settings.machineType}"!`, 'success');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Could not read sample file', 'error');
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await api.saveSettings({
        printerMode,
        printerHost,
        printerPort,
        printerApiKey: printerApiKey || undefined,
        machineType,
        useSampleOverrides,
        slicerPreference,
        geminiApiKey: geminiKey || undefined,
        geminiModel,
        geminiThinkingLevel,
        openaiApiKey: openaiKey || undefined,
        meshyApiKey: meshyKey || undefined,
        tripoApiKey: tripoKey || undefined,
      });
      setPrinterApiKey('');
      setGeminiKey('');
      setOpenaiKey('');
      setMeshyKey('');
      setTripoKey('');
      onSettingsSaved(updated);
      onToast('Settings saved!', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const estSeconds = sliceResult?.estimatedSeconds ?? Math.max(420, Math.round((stats?.volumeCm3 ?? 8) * 140 + 180));
  const estGrams = sliceResult?.filamentGrams ?? Number(((stats?.volumeCm3 ?? 8) * 0.62 * MATERIALS[sliceSettings.material].densityGcm3).toFixed(1));
  const estMeters = sliceResult ? (sliceResult.filamentMm / 1000).toFixed(2) : (estGrams / 3.0).toFixed(2);
  const estCost = sliceResult ? sliceResult.filamentCostUsd.toFixed(2) : ((estGrams / 1000) * 20).toFixed(2);
  const fits = sliceResult?.fitsBed ?? stats?.fitsBed ?? true;
  const overhang = sliceResult?.overhangPercent ?? stats?.overhangPercent ?? 0;
  const dims = sliceResult?.dimensionsMm ?? stats?.dimensionsMm ?? { x: 0, y: 0, z: 0 };

  const isBusyPrinting =
    printerStatus?.stateText === 'Printing' ||
    printerStatus?.stateText === 'Heating' ||
    printerStatus?.stateText === 'Leveling' ||
    printerStatus?.stateText === 'Paused';

  const statusTone =
    printerStatus?.stateText === 'Printing' || printerStatus?.stateText === 'Operational' || printerStatus?.stateText === 'Finished'
      ? 'ok'
      : printerStatus?.stateText === 'Heating' || printerStatus?.stateText === 'Leveling' || printerStatus?.stateText === 'Paused'
        ? 'warn'
        : 'err';

  return (
    <dialog
      ref={ref}
      id="grownups-dialog"
      className="grownups-dialog"
      aria-labelledby="grownups-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={handleClose}
    >
      <div className="dialog-head">
        <div>
          <h1 id="grownups-title">Grown-ups Panel</h1>
          <span className="field-hint">Entina Tina 2 Plus v3 • 100 × 110 × 100 mm</span>
        </div>
        <button type="button" className="btn btn-soft btn-icon" aria-label="Close grown-ups panel" onClick={handleClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      {/* Kid Mode Toggle + iPad QR */}
      <div className="grownups-mode-banner">
        <div className="grownups-mode-info">
          <label className="check-row" style={{ minHeight: 36 }}>
            <input
              type="checkbox"
              checked={uiMode === 'kid'}
              onChange={(e) => {
                const next: UiMode = e.target.checked ? 'kid' : 'grownup';
                onUiModeChange(next);
                if (next === 'grownup') {
                  handleClose();
                }
              }}
            />
            <span>Kid Mode (Simple View for Alana)</span>
          </label>
          <span className="field-hint">
            Turn off to switch to the full Studio UI. Saved on this device.
          </span>
        </div>
        <button
          type="button"
          className="btn btn-soft"
          onClick={() => {
            handleClose();
            onOpenQr();
          }}
        >
          <Tablet size={16} aria-hidden="true" /> iPad QR
        </button>
      </div>

      {/* Section tabs */}
      <div className="grownups-tabs" role="tablist" aria-label="Grown-up settings sections">
        {([
          ['slicer', 'Slicer & Layers', Sliders],
          ['printer', 'Printer Setup', Printer],
          ['ai', 'AI & Keys', KeyRound],
        ] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="grownups-tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {tab === 'slicer' && (
        <div className="field" style={{ gap: '0.85rem' }}>
          <div className="estimate-hero">
            <div className="card-header">
              <div>
                <div className="estimate-time mono">{sliceResult ? '' : '~'}{formatDuration(estSeconds)}</div>
                <div className="estimate-fun">{kidFriendlyTimeComparison(estSeconds)}</div>
              </div>
              <span className={`badge ${fits ? 'ok' : 'err'}`}>
                {fits ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}
                {fits ? 'Fits Tina 2 Plus' : 'Too Big'}
              </span>
            </div>
            <div className="stat-grid">
              <div className="stat-box">
                <span className="stat-label">Filament</span>
                <span className="stat-val">{estGrams}g</span>
              </div>
              <div className="stat-box">
                <span className="stat-label">Length</span>
                <span className="stat-val">{estMeters}m</span>
              </div>
              <div className="stat-box">
                <span className="stat-label">Cost</span>
                <span className="stat-val">${estCost}</span>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem', fontSize: '0.82rem', fontWeight: 700, color: 'var(--ink-muted)' }}>
              <span className="mono">Size: {dims.x} × {dims.y} × {dims.z} mm</span>
              <span className={`badge ${overhang > 12 && !sliceSettings.supports ? 'warn' : 'ok'}`} style={{ fontSize: '0.74rem' }}>
                {overhang > 12 && !sliceSettings.supports ? `${overhang}% overhangs` : 'Easy print'}
              </span>
            </div>
          </div>

          {sliceResult && (
            <div className="grownups-layer-summary">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span className="mono" style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                  Sliced: {sliceResult.layerCount} layers ({sliceSettings.layerHeight}mm) • {sliceResult.slicerEngine}
                </span>
                <button
                  type="button"
                  className="btn btn-teal"
                  style={{ minHeight: 38, padding: '0.3rem 0.75rem', fontSize: '0.85rem' }}
                  onClick={() => {
                    onOpenLayerPreview();
                    handleClose();
                  }}
                >
                  <Layers size={15} aria-hidden="true" /> Inspect Layers in 3D
                </button>
              </div>
              {sliceResult.warnings.length > 0 && (
                <div style={{ background: 'var(--amber-soft)', color: '#7a4900', padding: '0.5rem 0.7rem', borderRadius: 10, fontSize: '0.82rem', fontWeight: 600 }}>
                  {sliceResult.warnings[0]}
                </div>
              )}
            </div>
          )}

          {sliceError && (
            <div className="printer-error-box" role="alert">
              <div className="printer-error-head">
                <span>Slicing Error</span>
                <button type="button" className="printer-error-btn" aria-label="Dismiss slicing error" onClick={onClearSliceError}>
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
              <p className="printer-error-text">{sliceError}</p>
            </div>
          )}

          <fieldset className="choice-group">
            <legend className="field-legend">Print Quality Preset</legend>
            <div className="preset-grid">
              {(Object.keys(PRINT_PRESETS) as PrintPresetId[]).map((pid) => {
                const p = PRINT_PRESETS[pid];
                return (
                  <label key={pid} className="preset-option">
                    <input
                      type="radio"
                      name="gu-print-preset"
                      value={pid}
                      checked={sliceSettings.preset === pid}
                      onChange={() => onPresetChange(pid)}
                    />
                    <span className="preset-name">{p.shortLabel}</span>
                    <span className="preset-sub">{p.layerHeight}mm • {p.infillDensity}% fill</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="field">
            <label htmlFor="gu-material-select">Filament Material</label>
            <select
              id="gu-material-select"
              value={sliceSettings.material}
              onChange={(e) => onMaterialChange(e.target.value as MaterialId)}
            >
              {(Object.keys(MATERIALS) as MaterialId[]).map((mid) => (
                <option key={mid} value={mid}>{MATERIALS[mid].label}</option>
              ))}
            </select>
            <span className="field-hint">
              Nozzle {sliceSettings.nozzleTemp}°C • PEI Bed {sliceSettings.bedTemp}°C • {sliceSettings.printSpeed} mm/s
            </span>
          </div>

          <div className="btn-grid-2">
            <label className="check-row" style={{ background: 'var(--bg-soft)', padding: '0 0.7rem', borderRadius: 12, border: '1.5px solid var(--border-warm)' }}>
              <input type="checkbox" checked={sliceSettings.brim} onChange={(e) => onSliceSettingsChange({ brim: e.target.checked })} />
              Extra Grip Brim
            </label>
            <label className="check-row" style={{ background: 'var(--bg-soft)', padding: '0 0.7rem', borderRadius: 12, border: '1.5px solid var(--border-warm)' }}>
              <input type="checkbox" checked={sliceSettings.supports} onChange={(e) => onSliceSettingsChange({ supports: e.target.checked })} />
              Supports
            </label>
          </div>

          <div className="field" style={{ background: 'var(--bg-soft)', padding: '0.75rem', borderRadius: 14, border: '1.5px solid var(--border-warm)', gap: '0.5rem' }}>
            <span className="field-legend">Model Position &amp; Size ({Math.round(sliceSettings.scale * 100)}%)</span>
            <input
              type="range"
              aria-label="Model size percent"
              min={0.25}
              max={2.0}
              step={0.05}
              value={sliceSettings.scale}
              onChange={(e) => onSliceSettingsChange({ scale: Number(e.target.value) })}
            />
            <div className="btn-row">
              <button type="button" className="btn btn-soft" onClick={onCenter}><Crosshair size={15} aria-hidden="true" /> Center</button>
              <button type="button" className="btn btn-soft" onClick={onAutoFit}><Maximize2 size={15} aria-hidden="true" /> Auto-Fit</button>
              <button type="button" className="btn btn-soft" onClick={onRotate90}><RotateCw size={15} aria-hidden="true" /> Turn 90°</button>
            </div>
          </div>

          <div className="btn-grid-2">
            <button
              type="button"
              className="btn btn-teal"
              disabled={slicing || !fits}
              onClick={async () => {
                await onSlicePreview();
                handleClose();
              }}
            >
              <Layers size={16} aria-hidden="true" />
              {slicing ? 'Slicing…' : 'Slice & Preview Layers'}
            </button>
            <button type="button" className="btn btn-soft" onClick={onSaveLibrary}>
              <Save size={16} aria-hidden="true" /> Save to Library
            </button>
          </div>

          <div className="btn-grid-2">
            {sliceResult ? (
              <a className="btn btn-soft" href={`/api/slice/${sliceResult.jobId}/gcode`} download={sliceResult.filename}>
                <Download size={15} aria-hidden="true" /> Download .gcode (TF)
              </a>
            ) : (
              <button type="button" className="btn btn-soft" disabled={slicing || !fits} onClick={() => void onSlicePreview()}>
                <Download size={15} aria-hidden="true" /> Slice for .gcode (TF)
              </button>
            )}
            <button type="button" className="btn btn-soft" onClick={onExportStl}>
              <Download size={15} aria-hidden="true" /> Export .stl
            </button>
          </div>
        </div>
      )}

      {tab === 'printer' && (
        <form onSubmit={handleSaveSettings} className="field" style={{ gap: '0.85rem' }}>
          {/* Live Printer Status & Controls */}
          <div className="field" style={{ background: 'var(--bg-soft)', padding: '0.8rem', borderRadius: 14, border: '1.5px solid var(--border-warm)', gap: '0.6rem' }}>
            <div className="card-header">
              <div className="card-title-row">
                <Printer size={18} aria-hidden="true" />
                <h3>Tina 2 Plus v3 Live Status</h3>
              </div>
              <span className={`badge ${statusTone}`}>
                {printerStatus?.mode === 'virtual' ? 'Demo • ' : ''}
                {printerStatus?.stateText || 'Checking…'}
              </span>
            </div>

            <div className="temp-row">
              <div className="temp-pill">
                <span>Nozzle</span>
                <span className="mono">{printerStatus?.nozzleActual ?? 0}° / {printerStatus?.nozzleTarget ?? 0}°C</span>
              </div>
              <div className="temp-pill">
                <span>PEI Bed</span>
                <span className="mono">{printerStatus?.bedActual ?? 0}° / {printerStatus?.bedTarget ?? 0}°C</span>
              </div>
            </div>

            {printerStatus && (isBusyPrinting || printerStatus.stateText === 'Finished') && (
              <div className="field" style={{ gap: '0.3rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', fontWeight: 700 }}>
                  <span>{printerStatus.fileName || 'Current Print'}</span>
                  <span className="mono">{printerStatus.progressPercent}%</span>
                </div>
                <progress className="studio-progress" value={printerStatus.progressPercent} max={100} aria-label="Print progress" />
              </div>
            )}

            <p className="field-hint">{printerStatus?.message || 'Connecting to printer bridge…'}</p>

            {printerError && (
              <div className="printer-error-box" role="alert">
                <div className="printer-error-head">
                  <span>Printer Error</span>
                  <button type="button" className="printer-error-btn" aria-label="Dismiss error" onClick={onClearPrinterError}>
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
                <p className="printer-error-text">{printerError}</p>
              </div>
            )}

            {isBusyPrinting ? (
              <div className="btn-grid-2">
                {printerStatus?.stateText === 'Paused' ? (
                  <button type="button" className="btn btn-teal" onClick={() => onPrinterCommand('resume')}>
                    <Play size={16} aria-hidden="true" /> Resume
                  </button>
                ) : (
                  <button type="button" className="btn btn-soft" onClick={() => onPrinterCommand('pause')}>
                    <Pause size={16} aria-hidden="true" /> Pause
                  </button>
                )}
                <button type="button" className="btn btn-danger" onClick={onRequestStopPrint}>
                  <Square size={15} aria-hidden="true" /> Stop Print
                </button>
              </div>
            ) : (
              <div className="btn-row">
                <button type="button" className="btn btn-soft" style={{ flex: 1 }} onClick={() => onPrinterCommand('home')}>
                  <Home size={15} aria-hidden="true" /> Home
                </button>
                <button type="button" className="btn btn-soft" style={{ flex: 1 }} onClick={() => onPrinterCommand('preheat')}>
                  <Flame size={15} aria-hidden="true" /> Preheat
                </button>
                <button type="button" className="btn btn-soft" style={{ flex: 1 }} onClick={() => onPrinterCommand('cooldown')}>
                  <Snowflake size={15} aria-hidden="true" /> Cool
                </button>
              </div>
            )}
          </div>

          <fieldset className="choice-group">
            <legend className="field-legend">Connection Mode</legend>
            <div className="btn-grid-2">
              <label className="preset-option">
                <input type="radio" name="gu-p-mode" value="virtual" checked={printerMode === 'virtual'} onChange={() => setPrinterMode('virtual')} />
                <span className="preset-name">Virtual Demo</span>
                <span className="preset-sub">Test prints without hardware</span>
              </label>
              <label className="preset-option">
                <input type="radio" name="gu-p-mode" value="wifi" checked={printerMode === 'wifi'} onChange={() => setPrinterMode('wifi')} />
                <span className="preset-name">Tina 2 Plus Wi-Fi</span>
                <span className="preset-sub">Send direct on home LAN</span>
              </label>
            </div>
          </fieldset>

          {printerMode === 'wifi' && (
            <div className="field" style={{ background: 'var(--bg-soft)', padding: '0.85rem', borderRadius: 14, border: '1.5px solid var(--border-warm)', gap: '0.65rem' }}>
              <div className="btn-grid-2">
                <div className="field">
                  <label htmlFor="gu-printer-host">Printer IP Address</label>
                  <input
                    id="gu-printer-host"
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="192.168.1.42"
                    value={printerHost}
                    onChange={(e) => setPrinterHost(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="gu-printer-port">Port</label>
                  <input
                    id="gu-printer-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={printerPort}
                    onChange={(e) => setPrinterPort(Number(e.target.value) || 80)}
                  />
                </div>
              </div>

              <div className="field">
                <label htmlFor="gu-printer-key">Optional API Key (OctoPrint)</label>
                <input
                  id="gu-printer-key"
                  type="password"
                  autoComplete="off"
                  placeholder={appSettings?.hasPrinterApiKey ? 'Saved — leave blank to keep' : 'Leave blank for Tina 2 Plus Wi-Fi'}
                  value={printerApiKey}
                  onChange={(e) => setPrinterApiKey(e.target.value)}
                />
              </div>

              <div className="btn-row">
                <button type="button" className="btn btn-soft" disabled={discovering} onClick={handleDiscover}>
                  <Radar size={16} aria-hidden="true" /> {discovering ? 'Scanning…' : 'Auto-Find on Wi-Fi'}
                </button>
                <button type="button" className="btn btn-teal" onClick={handleTestPrinter}>
                  <Wifi size={16} aria-hidden="true" /> Test Connection
                </button>
              </div>

              {discovered.length > 0 && (
                <div className="chip-wrap">
                  {discovered.map((p) => (
                    <button
                      key={`${p.host}:${p.port}`}
                      type="button"
                      className="chip teal"
                      onClick={() => { setPrinterHost(p.host); setPrinterPort(p.port); }}
                    >
                      Use {p.host} ({p.name})
                    </button>
                  ))}
                </div>
              )}

              {testResult && (
                <div className={`badge ${testResult.ok ? 'ok' : 'err'}`} style={{ whiteSpace: 'normal', padding: '0.5rem 0.7rem', borderRadius: 12 }}>
                  {testResult.tip}
                  {testResult.sdFreeMb ? ` (${testResult.sdFreeMb} MB free on TF card)` : ''}
                </div>
              )}
            </div>
          )}

          <div className="field">
            <label htmlFor="gu-machine-type">Firmware MachineType Header</label>
            <input
              id="gu-machine-type"
              type="text"
              autoCorrect="off"
              autoCapitalize="none"
              value={machineType}
              onChange={(e) => setMachineType(e.target.value)}
            />
            <div className="btn-row">
              <button type="button" className="btn btn-soft" onClick={() => sampleRef.current?.click()}>
                <Upload size={15} aria-hidden="true" /> Match Sample .gcode
              </button>
              {appSettings?.sampleFilename && <span className="badge info">Using {appSettings.sampleFilename}</span>}
              <input
                ref={sampleRef}
                type="file"
                accept=".gcode,.gco"
                className="visually-hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleSampleUpload(f);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="gu-slicer-pref">Slicer Engine</label>
            <select id="gu-slicer-pref" value={slicerPreference} onChange={(e) => setSlicerPreference(e.target.value as 'builtin' | 'external')}>
              <option value="builtin">Built-in Tina 2 Plus Slicer (No Install Needed)</option>
              <option value="external" disabled={!appSettings?.externalSlicerDetected}>
                External CLI ({appSettings?.externalSlicerDetected || 'PrusaSlicer / OrcaSlicer not detected'})
              </option>
            </select>
          </div>

          <div className="dialog-actions">
            <button type="button" className="btn btn-soft" onClick={handleClose}>Close</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save Printer Settings'}
            </button>
          </div>
        </form>
      )}

      {tab === 'ai' && (
        <form onSubmit={handleSaveSettings} className="field" style={{ gap: '0.85rem' }}>
          <p className="field-hint">
            The studio works with zero API keys using the built-in Smart Composer. Add optional keys below to unlock cloud AI models (stored locally only):
          </p>

          <div className="btn-grid-2">
            <div className="field">
              <label htmlFor="gu-key-gemini">Gemini API Key {appSettings?.aiKeys.gemini ? '✓' : ''}</label>
              <input id="gu-key-gemini" type="password" autoComplete="off" placeholder={appSettings?.aiKeys.gemini ? 'Saved on server' : 'AIza…'} value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="gu-gemini-model">Gemini Model</label>
              <select
                id="gu-gemini-model"
                value={geminiModel}
                onChange={(e) => {
                  setGeminiModel(e.target.value);
                  setGeminiTestResult(null);
                }}
              >
                {GEMINI_MODEL_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </optgroup>
                ))}
                {extraGeminiModels.length > 0 && (
                  <optgroup label="From Your API Key">
                    {extraGeminiModels.map((m) => (
                      <option key={m.id} value={m.id}>{m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id}</option>
                    ))}
                  </optgroup>
                )}
                {!KNOWN_GEMINI_MODEL_IDS.has(geminiModel) && !extraGeminiModels.some((m) => m.id === geminiModel) && (
                  <option value={geminiModel}>{geminiModel}</option>
                )}
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="gu-gemini-thinking">Thinking Depth</label>
            <select
              id="gu-gemini-thinking"
              value={geminiThinkingLevel}
              onChange={(e) => setGeminiThinkingLevel(e.target.value as GeminiThinkingLevel)}
            >
              <option value="low">Low — Fastest (quickest ideas)</option>
              <option value="medium">Medium — Balanced (Default)</option>
              <option value="high">High — Most Detailed (slower)</option>
              <option value="default">Model Default</option>
            </select>
          </div>

          <div className="btn-row">
            <button
              type="button"
              className="btn btn-teal"
              disabled={testingGemini || (!geminiKey.trim() && !appSettings?.aiKeys.gemini)}
              onClick={handleTestGemini}
            >
              <Sparkles size={16} aria-hidden="true" />
              {testingGemini ? 'Testing Gemini…' : 'Test Gemini Key'}
            </button>
            <button
              type="button"
              className="btn btn-soft"
              disabled={loadingGeminiModels || (!geminiKey.trim() && !appSettings?.aiKeys.gemini)}
              onClick={handleRefreshGeminiModels}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {loadingGeminiModels ? 'Loading…' : 'Refresh Models'}
            </button>
          </div>

          {geminiTestResult && (
            <div role="status" className={`badge ${geminiTestResult.ok ? 'ok' : 'err'}`} style={{ whiteSpace: 'normal', padding: '0.5rem 0.7rem', borderRadius: 12 }}>
              {geminiTestResult.message}
            </div>
          )}

          <div className="btn-grid-2">
            <div className="field">
              <label htmlFor="gu-key-openai">OpenAI API Key {appSettings?.aiKeys.openai ? '✓' : ''}</label>
              <input id="gu-key-openai" type="password" autoComplete="off" placeholder={appSettings?.aiKeys.openai ? 'Saved on server' : 'sk-…'} value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="gu-key-meshy">Meshy 3D Key {appSettings?.aiKeys.meshy ? '✓' : ''}</label>
              <input id="gu-key-meshy" type="password" autoComplete="off" placeholder={appSettings?.aiKeys.meshy ? 'Saved on server' : 'msy_…'} value={meshyKey} onChange={(e) => setMeshyKey(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="gu-key-tripo">Tripo 3D Key {appSettings?.aiKeys.tripo ? '✓' : ''}</label>
              <input id="gu-key-tripo" type="password" autoComplete="off" placeholder={appSettings?.aiKeys.tripo ? 'Saved on server' : 'tsk_…'} value={tripoKey} onChange={(e) => setTripoKey(e.target.value)} />
            </div>
          </div>

          {aiJob && (
            <details className="trace-drawer" open={traceOpen} onToggle={(e) => setTraceOpen(e.currentTarget.open)}>
              <summary>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <ChevronDown
                    size={15}
                    aria-hidden="true"
                    style={{ transform: traceOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 140ms ease' }}
                  />
                  Last AI Response Trace
                </span>
                <span className="badge info">
                  {aiJob.model || aiJob.engine || aiJob.phase} · {formatElapsedSec(aiJob.elapsedMs)}
                </span>
              </summary>
              <div className="trace-body">
                <div className="trace-log">
                  {aiJob.trace.map((ev, idx) => (
                    <div key={`${ev.ts}-${idx}`} className="trace-row">
                      <span className="trace-ts">+{formatElapsedSec(ev.ts)}</span>
                      <span className={`trace-phase phase-${ev.phase}`}>[{ev.phase}]</span>
                      <span>{ev.message}</span>
                    </div>
                  ))}
                </div>
                {aiJob.thoughtText && <div className="trace-thoughts">{aiJob.thoughtText}</div>}
              </div>
            </details>
          )}

          <div className="dialog-actions">
            <button type="button" className="btn btn-soft" onClick={handleClose}>Close</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save AI Settings'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
