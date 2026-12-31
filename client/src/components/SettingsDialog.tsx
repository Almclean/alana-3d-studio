import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Radar, RefreshCw, Sparkles, Upload, Wifi, X } from 'lucide-react';
import type {
  AppSettingsPublic,
  DiscoveredPrinter,
  GeminiModelOption,
  GeminiTestResult,
  GeminiThinkingLevel,
} from '@shared/types';
import { api } from '../lib/api';
import { useDialogLightDismiss } from '../lib/dialogUtils';
import type { UiMode } from '../lib/uiMode';

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettingsPublic | null;
  onSaved: (next: AppSettingsPublic) => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
  uiMode?: UiMode;
  onUiModeChange?: (mode: UiMode) => void;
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

export function SettingsDialog({ open, onClose, settings, onSaved, onToast, uiMode, onUiModeChange }: SettingsDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const sampleRef = useRef<HTMLInputElement>(null);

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

  useDialogLightDismiss(ref, open);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (settings) {
        setPrinterMode(settings.printerMode);
        setPrinterHost(settings.printerHost);
        setPrinterPort(settings.printerPort);
        setMachineType(settings.machineType);
        setUseSampleOverrides(settings.useSampleOverrides);
        setSlicerPreference(settings.slicerPreference);
        setGeminiModel(settings.geminiModel || 'gemini-helium');
        setGeminiThinkingLevel(settings.geminiThinkingLevel || 'medium');
      }
      setTestResult(null);
      setGeminiTestResult(null);
      setExtraGeminiModels([]);
      setDiscovered([]);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, settings]);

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

  const handleTest = async () => {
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
        message: `Found ${r.models.length} text model(s) available on your Gemini key${extras.length ? ` (${extras.length} extra added to dropdown)` : ''}.`,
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
      onSaved(r.settings);
      onToast(`Matched firmware directive "${r.inspection.machineType || r.settings.machineType}"!`, 'success');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Could not read sample file', 'error');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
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
      onSaved(updated);
      onToast('Settings saved!', 'success');
      handleClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={ref}
      id="settings-dialog"
      aria-labelledby="settings-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={handleClose}
    >
      <div className="dialog-head">
        <h1 id="settings-title">Printer &amp; AI Settings</h1>
        <button type="button" className="btn btn-soft btn-icon" aria-label="Close settings" onClick={handleClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="field" style={{ gap: '0.9rem' }}>
        {onUiModeChange && (
          <div className="grownups-mode-banner">
            <div className="grownups-mode-info">
              <label className="check-row" style={{ minHeight: 36 }}>
                <input
                  type="checkbox"
                  checked={uiMode === 'kid'}
                  onChange={(e) => {
                    const next: UiMode = e.target.checked ? 'kid' : 'grownup';
                    onUiModeChange(next);
                    if (next === 'kid') handleClose();
                  }}
                />
                <span>Kid Mode (Simple View for Alana)</span>
              </label>
              <span className="field-hint">Switch back to Alana&apos;s simple screen. Saved on this device.</span>
            </div>
          </div>
        )}

        <fieldset className="choice-group">
          <legend className="field-legend">Connection Mode</legend>
          <div className="btn-grid-2">
            <label className="preset-option">
              <input type="radio" name="p-mode" value="virtual" checked={printerMode === 'virtual'} onChange={() => setPrinterMode('virtual')} />
              <span className="preset-name">Virtual Demo</span>
              <span className="preset-sub">Test prints without hardware</span>
            </label>
            <label className="preset-option">
              <input type="radio" name="p-mode" value="wifi" checked={printerMode === 'wifi'} onChange={() => setPrinterMode('wifi')} />
              <span className="preset-name">Tina 2 Plus Wi-Fi</span>
              <span className="preset-sub">Send direct on home LAN</span>
            </label>
          </div>
        </fieldset>

        {printerMode === 'wifi' && (
          <div className="field" style={{ background: 'var(--bg-soft)', padding: '0.85rem', borderRadius: 14, border: '1.5px solid var(--border-warm)', gap: '0.65rem' }}>
            <div className="btn-grid-2">
              <div className="field">
                <label htmlFor="printer-host">Printer IP Address</label>
                <input
                  id="printer-host"
                  type="text"
                  autoFocus
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="192.168.1.42"
                  value={printerHost}
                  onChange={(e) => setPrinterHost(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="printer-port">Port</label>
                <input
                  id="printer-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={printerPort}
                  onChange={(e) => setPrinterPort(Number(e.target.value) || 80)}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="printer-key">Optional API Key (OctoPrint)</label>
              <input
                id="printer-key"
                type="password"
                autoComplete="off"
                placeholder={settings?.hasPrinterApiKey ? 'Saved — leave blank to keep' : 'Leave blank for Tina 2 Plus Wi-Fi'}
                value={printerApiKey}
                onChange={(e) => setPrinterApiKey(e.target.value)}
              />
            </div>

            <div className="btn-row">
              <button type="button" className="btn btn-soft" disabled={discovering} onClick={handleDiscover}>
                <Radar size={16} aria-hidden="true" /> {discovering ? 'Scanning…' : 'Auto-Find on Wi-Fi'}
              </button>
              <button type="button" className="btn btn-teal" onClick={handleTest}>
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

        <hr className="divider" />

        <div className="field">
          <label htmlFor="machine-type">Firmware MachineType Header</label>
          <input
            id="machine-type"
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            value={machineType}
            onChange={(e) => setMachineType(e.target.value)}
            aria-describedby="mt-hint"
          />
          <span id="mt-hint" className="field-hint">
            Or upload one working <code>.gcode</code> file from your Tina 2 Plus v3 TF card to auto-match exact firmware headers:
          </span>
          <div className="btn-row">
            <button type="button" className="btn btn-soft" onClick={() => sampleRef.current?.click()}>
              <Upload size={15} aria-hidden="true" /> Match Sample .gcode
            </button>
            {settings?.sampleFilename && <span className="badge info">Using {settings.sampleFilename}</span>}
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
          <label htmlFor="slicer-pref">Slicer Engine</label>
          <select id="slicer-pref" value={slicerPreference} onChange={(e) => setSlicerPreference(e.target.value as 'builtin' | 'external')}>
            <option value="builtin">Built-in Tina 2 Plus Slicer (No Install Needed)</option>
            <option value="external" disabled={!settings?.externalSlicerDetected}>
              External CLI ({settings?.externalSlicerDetected || 'PrusaSlicer / OrcaSlicer not detected'})
            </option>
          </select>
        </div>

        <hr className="divider" />

        <div className="field" style={{ gap: '0.55rem' }}>
          <h3>Optional AI Keys (Stored Locally Only)</h3>
          <p className="field-hint">The studio already works with zero API keys! Add any key below to unlock extra AI models:</p>
          <div className="btn-grid-2">
            <div className="field">
              <label htmlFor="key-gemini">Gemini API Key {settings?.aiKeys.gemini ? '✓' : ''}</label>
              <input id="key-gemini" type="password" autoComplete="off" placeholder={settings?.aiKeys.gemini ? 'Saved on server' : 'AIza…'} value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="gemini-model">Gemini Model</label>
              <select
                id="gemini-model"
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
            <label htmlFor="gemini-thinking-level">Thinking Depth</label>
            <select
              id="gemini-thinking-level"
              value={geminiThinkingLevel}
              onChange={(e) => setGeminiThinkingLevel(e.target.value as GeminiThinkingLevel)}
            >
              <option value="low">Low — Fastest (quickest ideas)</option>
              <option value="medium">Medium — Balanced (Default)</option>
              <option value="high">High — Most Detailed (slower)</option>
              <option value="default">Model Default</option>
            </select>
            <span className="field-hint">
              Gemini Helium defaults to High thinking on Google's side; Medium gives great 3D designs much faster without timing out.
            </span>
          </div>

          <div className="btn-row" style={{ alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-teal"
              disabled={testingGemini || (!geminiKey.trim() && !settings?.aiKeys.gemini)}
              onClick={handleTestGemini}
            >
              <Sparkles size={16} aria-hidden="true" />
              {testingGemini ? 'Testing Gemini…' : 'Test Gemini Key'}
            </button>
            <button
              type="button"
              className="btn btn-soft"
              disabled={loadingGeminiModels || (!geminiKey.trim() && !settings?.aiKeys.gemini)}
              onClick={handleRefreshGeminiModels}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {loadingGeminiModels ? 'Loading…' : 'Refresh Models'}
            </button>
          </div>

          {geminiTestResult && (
            <div
              role="status"
              className={`badge ${geminiTestResult.ok ? 'ok' : 'err'}`}
              style={{ whiteSpace: 'normal', padding: '0.5rem 0.7rem', borderRadius: 12 }}
            >
              {geminiTestResult.message}
            </div>
          )}

          <div className="btn-grid-2">
            <div className="field">
              <label htmlFor="key-openai">OpenAI API Key {settings?.aiKeys.openai ? '✓' : ''}</label>
              <input id="key-openai" type="password" autoComplete="off" placeholder={settings?.aiKeys.openai ? 'Saved on server' : 'sk-…'} value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="key-meshy">Meshy 3D Key {settings?.aiKeys.meshy ? '✓' : ''}</label>
              <input id="key-meshy" type="password" autoComplete="off" placeholder={settings?.aiKeys.meshy ? 'Saved on server' : 'msy_…'} value={meshyKey} onChange={(e) => setMeshyKey(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="key-tripo">Tripo 3D Key {settings?.aiKeys.tripo ? '✓' : ''}</label>
              <input id="key-tripo" type="password" autoComplete="off" placeholder={settings?.aiKeys.tripo ? 'Saved on server' : 'tsk_…'} value={tripoKey} onChange={(e) => setTripoKey(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="dialog-actions">
          <button type="button" className="btn btn-soft" onClick={handleClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Settings'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
