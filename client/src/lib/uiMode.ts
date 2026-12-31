import type { PrinterStatus } from '@shared/types';
import type { UploadSessionView } from './usePrinterUpload';

export type UiMode = 'kid' | 'grownup';
export type KidView = 'home' | 'doodle' | 'voxel' | 'nameplate' | 'toys' | 'library';

export const UI_MODE_STORAGE_KEY = 'alana-studio-ui-mode';
export const DEFAULT_UI_MODE: UiMode = 'kid';

export interface StorageReader {
  getItem(key: string): string | null;
}

export interface StorageWriter {
  setItem(key: string, value: string): void;
}

export function normalizeUiMode(raw: string | null | undefined): UiMode | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'kid' || cleaned === 'kids' || cleaned === 'simple') return 'kid';
  if (cleaned === 'grownup' || cleaned === 'grownups' || cleaned === 'full' || cleaned === 'advanced') return 'grownup';
  return null;
}

export function resolveUiMode(opts: {
  stored?: string | null;
  queryParam?: string | null;
}): UiMode {
  const fromQuery = normalizeUiMode(opts.queryParam);
  if (fromQuery) return fromQuery;
  const fromStored = normalizeUiMode(opts.stored);
  if (fromStored) return fromStored;
  return DEFAULT_UI_MODE;
}

export function readStoredUiMode(storage?: StorageReader | null): UiMode {
  const target = storage !== undefined
    ? storage
    : (typeof window !== 'undefined' ? window.localStorage : null);
  let stored: string | null = null;
  if (target) {
    try {
      stored = target.getItem(UI_MODE_STORAGE_KEY);
    } catch {
      stored = null;
    }
  }
  return resolveUiMode({ stored });
}

export function writeStoredUiMode(mode: UiMode, storage?: StorageWriter | null): boolean {
  const target = storage !== undefined
    ? storage
    : (typeof window !== 'undefined' ? window.localStorage : null);
  if (!target) return false;
  try {
    target.setItem(UI_MODE_STORAGE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}

export interface KidIdeaChip {
  id: 'cat-crown' | 'alana-keychain' | 'castle' | 'unicorn';
  label: string;
  prompt: string;
  accent: 'coral' | 'amber' | 'teal' | 'berry';
}

export const KID_IDEA_CHIPS: readonly KidIdeaChip[] = [
  {
    id: 'cat-crown',
    label: 'Cat with Crown',
    prompt: 'Cute cat wearing a crown',
    accent: 'coral',
  },
  {
    id: 'alana-keychain',
    label: 'ALANA Keychain',
    prompt: 'Keychain that says "ALANA"',
    accent: 'amber',
  },
  {
    id: 'castle',
    label: 'Castle',
    prompt: 'Fairy-tale castle',
    accent: 'teal',
  },
  {
    id: 'unicorn',
    label: 'Unicorn',
    prompt: 'Magic unicorn',
    accent: 'berry',
  },
] as const;

export interface KidCreatorTile {
  id: Exclude<KidView, 'home'>;
  label: string;
  shortHint: string;
  accent: 'coral' | 'teal' | 'amber' | 'berry' | 'cobalt';
}

export const KID_CREATOR_TILES: readonly KidCreatorTile[] = [
  {
    id: 'doodle',
    label: 'Doodle',
    shortHint: 'Draw it!',
    accent: 'coral',
  },
  {
    id: 'voxel',
    label: 'Blocks',
    shortHint: 'Stack cubes',
    accent: 'teal',
  },
  {
    id: 'nameplate',
    label: 'Name Tag',
    shortHint: 'Keychain',
    accent: 'amber',
  },
  {
    id: 'toys',
    label: 'Toy Shop',
    shortHint: 'Fun toys',
    accent: 'berry',
  },
  {
    id: 'library',
    label: 'My Toys',
    shortHint: 'Saved & files',
    accent: 'cobalt',
  },
] as const;

export function getKidPrintButtonState(params: {
  slicing: boolean;
  sending: boolean;
  fits: boolean;
  hasGeometry: boolean;
  uploadSession: UploadSessionView | null;
}): {
  label: string;
  disabled: boolean;
  action: 'reopen' | 'print';
} {
  const { slicing, sending, fits, hasGeometry, uploadSession } = params;
  if (uploadSession?.active && !uploadSession.open) {
    const label = uploadSession.phase === 'retrying'
      ? `Retrying (${uploadSession.attempt}/${uploadSession.maxAttempts}) — Show`
      : uploadSession.phase === 'slicing'
        ? 'Getting ready… Show'
        : `Sending ${uploadSession.percent}% — Show`;
    return { label, disabled: false, action: 'reopen' };
  }
  if (!hasGeometry) {
    return { label: 'Print!', disabled: true, action: 'print' };
  }
  if (!fits) {
    return { label: 'Too Big to Print', disabled: true, action: 'print' };
  }
  if (slicing) {
    return { label: 'Getting Ready to Print…', disabled: true, action: 'print' };
  }
  if (sending) {
    const label = uploadSession?.phase === 'retrying'
      ? `Trying Again (${uploadSession.attempt}/${uploadSession.maxAttempts})…`
      : uploadSession?.phase === 'waiting'
        ? 'Waking Printer…'
        : `Sending to Printer… ${uploadSession?.percent ?? 0}%`;
    return { label, disabled: true, action: 'print' };
  }
  return { label: 'Print!', disabled: false, action: 'print' };
}

export function getKidPrinterBanner(status: PrinterStatus | null): {
  visible: boolean;
  tone: 'info' | 'ok' | 'warn';
  text: string;
  percent?: number;
} | null {
  if (!status) return null;
  if (status.stateText === 'Printing' || status.stateText === 'Heating' || status.stateText === 'Leveling') {
    const stage = status.stateText === 'Heating'
      ? 'Warming up printer…'
      : status.stateText === 'Leveling'
        ? 'Getting plate ready…'
        : `Printing now! ${status.progressPercent}%`;
    return {
      visible: true,
      tone: 'info',
      text: status.mode === 'virtual' ? `Demo: ${stage}` : stage,
      percent: status.progressPercent,
    };
  }
  if (status.stateText === 'Paused') {
    return { visible: true, tone: 'warn', text: 'Print paused', percent: status.progressPercent };
  }
  if (status.stateText === 'Finished') {
    return {
      visible: true,
      tone: 'ok',
      text: 'All done! Wait for it to cool.',
      percent: 100,
    };
  }
  return null;
}
