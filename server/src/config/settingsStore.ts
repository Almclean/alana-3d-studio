import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  TINA2_PLUS_SPECS,
  type AppSettingsPublic,
  type AppSettingsUpdate,
  type GeminiThinkingLevel,
  type PrinterConnectionMode,
} from '../../../shared/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveRepoRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'client')) && fs.existsSync(path.join(dir, 'shared'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export const REPO_ROOT = resolveRepoRoot(__dirname);
export const DATA_DIR = process.env.ALANA_DATA_DIR
  ? path.resolve(process.env.ALANA_DATA_DIR)
  : path.join(REPO_ROOT, 'data');
export const JOBS_DIR = path.join(DATA_DIR, 'jobs');
export const LIBRARY_DIR = path.join(DATA_DIR, 'library');
const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');

export interface AppSettingsInternal {
  printerMode: PrinterConnectionMode;
  printerHost: string;
  printerPort: number;
  printerApiKey: string;
  machineType: string;
  customStartGcode: string;
  customEndGcode: string;
  useSampleOverrides: boolean;
  sampleFilename: string | null;
  slicerPreference: 'builtin' | 'external';
  externalSlicerPath: string;
  geminiApiKey: string;
  geminiModel: string;
  geminiThinkingLevel: GeminiThinkingLevel;
  openaiApiKey: string;
  meshyApiKey: string;
  tripoApiKey: string;
  spoolCostPerKgUsd: number;
}

const DEFAULT_SETTINGS: AppSettingsInternal = {
  printerMode: 'virtual',
  printerHost: '',
  printerPort: 80,
  printerApiKey: '',
  machineType: TINA2_PLUS_SPECS.defaultMachineType,
  customStartGcode: '',
  customEndGcode: '',
  useSampleOverrides: false,
  sampleFilename: null,
  slicerPreference: 'builtin',
  externalSlicerPath: '',
  geminiApiKey: '',
  geminiModel: 'gemini-helium',
  geminiThinkingLevel: 'medium',
  openaiApiKey: '',
  meshyApiKey: '',
  tripoApiKey: '',
  spoolCostPerKgUsd: 20,
};

function ensureDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(JOBS_DIR, { recursive: true });
  fs.mkdirSync(LIBRARY_DIR, { recursive: true });
}

export function detectExternalSlicer(customPath?: string): string | null {
  const candidates = customPath && customPath.trim()
    ? [customPath.trim()]
    : ['prusa-slicer', 'PrusaSlicer', 'orca-slicer', 'CuraEngine'];
  for (const bin of candidates) {
    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which';
      const out = execFileSync(cmd, [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (out) return out.split(/\r?\n/)[0];
    } catch {
      if (customPath && fs.existsSync(bin)) return bin;
    }
  }
  return null;
}

export function loadSettings(): AppSettingsInternal {
  ensureDirs();
  let fileData: Partial<AppSettingsInternal> = {};
  if (fs.existsSync(SETTINGS_PATH)) {
    try {
      fileData = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
    } catch {
      fileData = {};
    }
  }
  return {
    ...DEFAULT_SETTINGS,
    ...fileData,
    // Allow env overrides without writing secrets to disk
    geminiApiKey: fileData.geminiApiKey || process.env.GEMINI_API_KEY || '',
    openaiApiKey: fileData.openaiApiKey || process.env.OPENAI_API_KEY || '',
    meshyApiKey: fileData.meshyApiKey || process.env.MESHY_API_KEY || '',
    tripoApiKey: fileData.tripoApiKey || process.env.TRIPO_API_KEY || '',
  };
}

export function saveSettings(patch: Partial<AppSettingsInternal>): AppSettingsInternal {
  ensureDirs();
  const current = loadSettings();
  const merged: AppSettingsInternal = { ...current, ...patch };
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

export function updateSettings(update: AppSettingsUpdate): AppSettingsInternal {
  const current = loadSettings();
  const next: AppSettingsInternal = { ...current };

  if (update.printerMode === 'wifi' || update.printerMode === 'virtual') next.printerMode = update.printerMode;
  if (typeof update.printerHost === 'string') next.printerHost = update.printerHost.trim();
  if (typeof update.printerPort === 'number' && Number.isFinite(update.printerPort)) {
    next.printerPort = Math.max(1, Math.min(65535, Math.round(update.printerPort)));
  }
  if (typeof update.printerApiKey === 'string' && update.printerApiKey.trim()) {
    next.printerApiKey = update.printerApiKey.trim();
  }
  if (typeof update.machineType === 'string' && update.machineType.trim()) {
    next.machineType = update.machineType.trim();
  }
  if (typeof update.customStartGcode === 'string') next.customStartGcode = update.customStartGcode;
  if (typeof update.customEndGcode === 'string') next.customEndGcode = update.customEndGcode;
  if (typeof update.useSampleOverrides === 'boolean') next.useSampleOverrides = update.useSampleOverrides;
  if (update.slicerPreference === 'builtin' || update.slicerPreference === 'external') {
    next.slicerPreference = update.slicerPreference;
  }
  if (typeof update.externalSlicerPath === 'string') next.externalSlicerPath = update.externalSlicerPath.trim();
  if (typeof update.spoolCostPerKgUsd === 'number' && update.spoolCostPerKgUsd > 0) {
    next.spoolCostPerKgUsd = Math.min(200, update.spoolCostPerKgUsd);
  }

  // Only update API keys when explicitly provided non-empty or cleared
  if (update.clearGeminiKey) next.geminiApiKey = '';
  else if (typeof update.geminiApiKey === 'string' && update.geminiApiKey.trim()) next.geminiApiKey = update.geminiApiKey.trim();

  if (typeof update.geminiModel === 'string' && update.geminiModel.trim()) {
    const cleaned = update.geminiModel.trim().replace(/^models\//i, '');
    next.geminiModel = cleaned || 'auto';
  }

  if (
    update.geminiThinkingLevel === 'low' ||
    update.geminiThinkingLevel === 'medium' ||
    update.geminiThinkingLevel === 'high' ||
    update.geminiThinkingLevel === 'default'
  ) {
    next.geminiThinkingLevel = update.geminiThinkingLevel;
  }

  if (update.clearOpenaiKey) next.openaiApiKey = '';
  else if (typeof update.openaiApiKey === 'string' && update.openaiApiKey.trim()) next.openaiApiKey = update.openaiApiKey.trim();

  if (update.clearMeshyKey) next.meshyApiKey = '';
  else if (typeof update.meshyApiKey === 'string' && update.meshyApiKey.trim()) next.meshyApiKey = update.meshyApiKey.trim();

  if (update.clearTripoKey) next.tripoApiKey = '';
  else if (typeof update.tripoApiKey === 'string' && update.tripoApiKey.trim()) next.tripoApiKey = update.tripoApiKey.trim();

  return saveSettings(next);
}

export function getPublicSettings(): AppSettingsPublic {
  const s = loadSettings();
  return {
    printerMode: s.printerMode,
    printerHost: s.printerHost,
    printerPort: s.printerPort,
    hasPrinterApiKey: Boolean(s.printerApiKey),
    machineType: s.machineType,
    customStartGcode: s.customStartGcode,
    customEndGcode: s.customEndGcode,
    useSampleOverrides: s.useSampleOverrides,
    sampleFilename: s.sampleFilename,
    slicerPreference: s.slicerPreference,
    externalSlicerPath: s.externalSlicerPath,
    externalSlicerDetected: detectExternalSlicer(s.externalSlicerPath),
    aiKeys: {
      gemini: Boolean(s.geminiApiKey),
      openai: Boolean(s.openaiApiKey),
      meshy: Boolean(s.meshyApiKey),
      tripo: Boolean(s.tripoApiKey),
    },
    geminiModel: s.geminiModel || 'gemini-helium',
    geminiThinkingLevel: s.geminiThinkingLevel || 'medium',
    spoolCostPerKgUsd: s.spoolCostPerKgUsd,
  };
}
