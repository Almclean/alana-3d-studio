import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Flame,
  Home,
  Layers,
  Pause,
  Play,
  Printer,
  Save,
  Send,
  Snowflake,
  Square,
  X,
} from 'lucide-react';
import {
  MATERIALS,
  PRINT_PRESETS,
  formatDuration,
  kidFriendlyTimeComparison,
} from '@shared/presets';
import type {
  MaterialId,
  MeshStats,
  PrintPresetId,
  PrinterStatus,
  SliceResult,
  SliceSettings,
} from '@shared/types';
import type { UploadSessionView } from '../lib/usePrinterUpload';

interface PrintPanelProps {
  stats: MeshStats | null;
  settings: SliceSettings;
  onSettingsChange: (patch: Partial<SliceSettings>) => void;
  onPresetChange: (preset: PrintPresetId) => void;
  onMaterialChange: (material: MaterialId) => void;
  sliceResult: SliceResult | null;
  sliceError?: string | null;
  onClearSliceError?: () => void;
  slicing: boolean;
  sending: boolean;
  uploadSession?: UploadSessionView | null;
  onShowUploadProgress?: () => void;
  onSlicePreview: () => void;
  onSliceAndSend: () => void;
  onExportStl: () => void;
  onSaveLibrary: () => void;
  printerStatus: PrinterStatus | null;
  printerError?: string | null;
  onClearPrinterError?: () => void;
  onPrinterCommand: (cmd: 'pause' | 'resume' | 'cancel' | 'home' | 'preheat' | 'cooldown') => void;
  onRequestStopPrint: () => void;
}

export function PrintPanel({
  stats,
  settings,
  onSettingsChange,
  onPresetChange,
  onMaterialChange,
  sliceResult,
  sliceError,
  onClearSliceError,
  slicing,
  sending,
  uploadSession,
  onShowUploadProgress,
  onSlicePreview,
  onSliceAndSend,
  onExportStl,
  onSaveLibrary,
  printerStatus,
  printerError,
  onClearPrinterError,
  onPrinterCommand,
  onRequestStopPrint,
}: PrintPanelProps) {
  const [copiedError, setCopiedError] = useState(false);

  const handleCopyError = () => {
    if (!printerError) return;
    void navigator.clipboard?.writeText(printerError).then(() => {
      setCopiedError(true);
      window.setTimeout(() => setCopiedError(false), 1800);
    }).catch(() => {});
  };

  const estSeconds = sliceResult?.estimatedSeconds ?? Math.max(420, Math.round((stats?.volumeCm3 ?? 8) * 140 + 180));
  const estGrams = sliceResult?.filamentGrams ?? Number(((stats?.volumeCm3 ?? 8) * 0.62 * MATERIALS[settings.material].densityGcm3).toFixed(1));
  const estMeters = sliceResult ? (sliceResult.filamentMm / 1000).toFixed(2) : ((estGrams / 3.0)).toFixed(2);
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
    <div className="panel-column">
      <section className="card" aria-labelledby="estimate-title">
        <div className="card-header">
          <h2 id="estimate-title">Print Estimate</h2>
          <span className={`badge ${fits ? 'ok' : 'err'}`}>
            {fits ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}
            {fits ? 'Fits Tina 2 Plus' : 'Too Big'}
          </span>
        </div>

        <div className="estimate-hero">
          <div className="estimate-time mono">{sliceResult ? '' : '~'}{formatDuration(estSeconds)}</div>
          <div className="estimate-fun">{kidFriendlyTimeComparison(estSeconds)}</div>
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
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', fontWeight: 700, color: 'var(--ink-muted)' }}>
          <span className="mono">Size: {dims.x} × {dims.y} × {dims.z} mm</span>
          <span className={`badge ${overhang > 12 && !settings.supports ? 'warn' : 'ok'}`} style={{ fontSize: '0.74rem' }}>
            {overhang > 12 && !settings.supports ? `${overhang}% overhangs` : 'Easy print'}
          </span>
        </div>

        {sliceResult?.warnings && sliceResult.warnings.length > 0 && (
          <div style={{ background: 'var(--amber-soft)', color: '#7a4900', padding: '0.55rem 0.7rem', borderRadius: 12, fontSize: '0.82rem', fontWeight: 600 }}>
            {sliceResult.warnings[0]}
          </div>
        )}

        {sliceError && (
          <div className="printer-error-box" role="alert">
            <div className="printer-error-head">
              <span>Slicing Error</span>
              {onClearSliceError && (
                <button
                  type="button"
                  className="printer-error-btn"
                  aria-label="Dismiss slicing error"
                  onClick={onClearSliceError}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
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
                    name="print-preset"
                    value={pid}
                    checked={settings.preset === pid}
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
          <label htmlFor="material-select">Filament Material</label>
          <select
            id="material-select"
            value={settings.material}
            onChange={(e) => onMaterialChange(e.target.value as MaterialId)}
          >
            {(Object.keys(MATERIALS) as MaterialId[]).map((mid) => (
              <option key={mid} value={mid}>{MATERIALS[mid].label}</option>
            ))}
          </select>
          <span className="field-hint">
            Nozzle {settings.nozzleTemp}°C • PEI Bed {settings.bedTemp}°C • {settings.printSpeed} mm/s
          </span>
        </div>

        <div className="btn-grid-2">
          <label className="check-row" style={{ background: 'var(--bg-soft)', padding: '0 0.65rem', borderRadius: 12, border: '1.5px solid var(--border-warm)' }}>
            <input type="checkbox" checked={settings.brim} onChange={(e) => onSettingsChange({ brim: e.target.checked })} />
            Extra Grip Brim
          </label>
          <label className="check-row" style={{ background: 'var(--bg-soft)', padding: '0 0.65rem', borderRadius: 12, border: '1.5px solid var(--border-warm)' }}>
            <input type="checkbox" checked={settings.supports} onChange={(e) => onSettingsChange({ supports: e.target.checked })} />
            Supports
          </label>
        </div>

        {uploadSession?.active && !uploadSession.open && onShowUploadProgress ? (
          <button
            type="button"
            className="btn btn-teal"
            onClick={onShowUploadProgress}
          >
            <Send size={18} aria-hidden="true" />
            {uploadSession.phase === 'retrying'
              ? `Retrying (${uploadSession.attempt}/${uploadSession.maxAttempts}) — View Progress`
              : uploadSession.phase === 'waiting'
                ? 'Waiting for printer — View Progress'
                : uploadSession.phase === 'slicing'
                  ? 'Slicing layers — View Progress'
                  : `Uploading ${uploadSession.percent}% — View Progress`}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={slicing || sending || !fits}
            onClick={onSliceAndSend}
          >
            <Send size={18} aria-hidden="true" />
            {slicing
              ? 'Slicing layers…'
              : sending
                ? uploadSession?.phase === 'retrying'
                  ? `Retrying (${uploadSession.attempt}/${uploadSession.maxAttempts})…`
                  : uploadSession?.phase === 'waiting'
                    ? 'Waiting for printer…'
                    : `Sending ${uploadSession?.percent ?? 0}%…`
                : 'Slice & Print on Tina 2 Plus'}
          </button>
        )}

        <div className="btn-grid-2">
          <button type="button" className="btn btn-teal" disabled={slicing || !fits} onClick={onSlicePreview}>
            <Layers size={16} aria-hidden="true" />
            {slicing ? 'Slicing…' : 'Preview Layers'}
          </button>
          <button type="button" className="btn btn-soft" onClick={onSaveLibrary}>
            <Save size={16} aria-hidden="true" /> Save Library
          </button>
        </div>

        <div className="btn-grid-2">
          {sliceResult ? (
            <a className="btn btn-soft" href={`/api/slice/${sliceResult.jobId}/gcode`} download={sliceResult.filename}>
              <Download size={15} aria-hidden="true" /> .gcode (TF)
            </a>
          ) : (
            <button type="button" className="btn btn-soft" disabled={slicing} onClick={onSlicePreview}>
              <Download size={15} aria-hidden="true" /> .gcode (TF)
            </button>
          )}
          <button type="button" className="btn btn-soft" onClick={onExportStl}>
            <Download size={15} aria-hidden="true" /> Export .stl
          </button>
        </div>
      </section>

      <section className="card" aria-labelledby="printer-status-title">
        <div className="card-header">
          <div className="card-title-row">
            <Printer size={19} color="var(--ink)" aria-hidden="true" />
            <h2 id="printer-status-title">Tina 2 Plus v3</h2>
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
          <div className="field" style={{ gap: '0.35rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', fontWeight: 700 }}>
              <span>{printerStatus.fileName || 'Current Print'}</span>
              <span className="mono">{printerStatus.progressPercent}%</span>
            </div>
            <progress className="studio-progress" value={printerStatus.progressPercent} max={100} aria-label="Print progress" />
            <span className="field-hint mono">
              {printerStatus.stateText === 'Finished'
                ? 'Done! Let the PEI plate cool, then flex gently.'
                : `Elapsed ${formatDuration(printerStatus.elapsedSeconds)} • Left ${formatDuration(printerStatus.remainingSeconds)}`}
            </span>
          </div>
        )}

        <p className="field-hint">{printerStatus?.message || 'Connecting to printer bridge…'}</p>

        {printerError && (
          <div className="printer-error-box" role="alert">
            <div className="printer-error-head">
              <span>Upload / Printer Error</span>
              <div className="printer-error-actions">
                <button type="button" className="printer-error-btn" onClick={handleCopyError}>
                  {copiedError ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                  {copiedError ? 'Copied' : 'Copy'}
                </button>
                {onClearPrinterError && (
                  <button
                    type="button"
                    className="printer-error-btn"
                    aria-label="Dismiss printer error"
                    onClick={onClearPrinterError}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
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
              <Square size={15} aria-hidden="true" /> Stop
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
      </section>
    </div>
  );
}
