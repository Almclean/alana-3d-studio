import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_UI_MODE,
  getKidPrintButtonState,
  getKidPrinterBanner,
  KID_CREATOR_TILES,
  KID_IDEA_CHIPS,
  normalizeUiMode,
  readStoredUiMode,
  resolveUiMode,
  UI_MODE_STORAGE_KEY,
  writeStoredUiMode,
} from '../client/src/lib/uiMode.ts';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('Kid mode is the default UI mode when storage is empty or invalid', () => {
  assert.equal(DEFAULT_UI_MODE, 'kid');
  assert.equal(readStoredUiMode(createMemoryStorage()), 'kid');
  assert.equal(readStoredUiMode(createMemoryStorage({ [UI_MODE_STORAGE_KEY]: 'unexpected-value' })), 'kid');
  assert.equal(readStoredUiMode(null), 'kid');
});

test('UI mode persistence saves and restores grownup and kid choices safely', () => {
  const storage = createMemoryStorage();
  assert.equal(writeStoredUiMode('grownup', storage), true);
  assert.equal(storage.getItem(UI_MODE_STORAGE_KEY), 'grownup');
  assert.equal(readStoredUiMode(storage), 'grownup');

  assert.equal(writeStoredUiMode('kid', storage), true);
  assert.equal(readStoredUiMode(storage), 'kid');
});

test('Storage exceptions fall back safely to Kid mode without throwing', () => {
  const brokenStorage = {
    getItem() {
      throw new Error('SecurityError: storage blocked');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(readStoredUiMode(brokenStorage), 'kid');
  assert.equal(writeStoredUiMode('grownup', brokenStorage), false);
});

test('normalizeUiMode and resolveUiMode handle aliases and query precedence', () => {
  assert.equal(normalizeUiMode('kid'), 'kid');
  assert.equal(normalizeUiMode('simple'), 'kid');
  assert.equal(normalizeUiMode('grownup'), 'grownup');
  assert.equal(normalizeUiMode('FULL'), 'grownup');
  assert.equal(normalizeUiMode(''), null);

  assert.equal(resolveUiMode({ stored: 'grownup', queryParam: 'kid' }), 'kid');
  assert.equal(resolveUiMode({ stored: 'kid', queryParam: 'full' }), 'grownup');
  assert.equal(resolveUiMode({ stored: 'grownup', queryParam: null }), 'grownup');
  assert.equal(resolveUiMode({ stored: null, queryParam: null }), 'kid');
});

test('Kid home includes required example idea chips and all 5 creator tiles', () => {
  const chipPrompts = KID_IDEA_CHIPS.map((c) => c.prompt.toLowerCase());
  assert.equal(KID_IDEA_CHIPS.length, 4);
  assert.ok(chipPrompts.some((p) => p.includes('cat') && p.includes('crown')));
  assert.ok(chipPrompts.some((p) => p.includes('alana') && p.includes('keychain')));
  assert.ok(chipPrompts.some((p) => p.includes('castle')));
  assert.ok(chipPrompts.some((p) => p.includes('unicorn')));

  const creatorIds = KID_CREATOR_TILES.map((t) => t.id);
  assert.deepEqual(creatorIds, ['doodle', 'voxel', 'nameplate', 'toys', 'library']);
});

test('getKidPrintButtonState reflects slicing, uploading, hidden modal reopen, and bed fit', () => {
  assert.deepEqual(
    getKidPrintButtonState({ slicing: false, sending: false, fits: true, hasGeometry: true, uploadSession: null }),
    { label: 'Print!', disabled: false, action: 'print' },
  );

  assert.deepEqual(
    getKidPrintButtonState({ slicing: false, sending: false, fits: false, hasGeometry: true, uploadSession: null }),
    { label: 'Too Big to Print', disabled: true, action: 'print' },
  );

  assert.deepEqual(
    getKidPrintButtonState({ slicing: true, sending: false, fits: true, hasGeometry: true, uploadSession: null }),
    { label: 'Getting Ready to Print…', disabled: true, action: 'print' },
  );

  const hiddenUpload = {
    open: false,
    active: true,
    phase: 'uploading' as const,
    uploadId: 'up_1',
    jobId: 'job_1',
    filename: 'cat.gcode',
    mode: 'virtual' as const,
    startPrint: true,
    nozzleTemp: 210,
    bedTemp: 55,
    bytesSent: 500,
    totalBytes: 1000,
    percent: 50,
    attempt: 1,
    maxAttempts: 3,
    statusDetail: 'Uploading…',
    canRetry: false,
    reconnecting: false,
    startedAt: Date.now(),
  };

  assert.deepEqual(
    getKidPrintButtonState({ slicing: false, sending: true, fits: true, hasGeometry: true, uploadSession: hiddenUpload }),
    { label: 'Sending 50% — Show', disabled: false, action: 'reopen' },
  );
});

test('getKidPrinterBanner returns friendly status for active or finished prints and null when idle', () => {
  assert.equal(getKidPrinterBanner(null), null);
  assert.equal(
    getKidPrinterBanner({
      mode: 'virtual',
      connected: true,
      stateText: 'Operational',
      sdReady: true,
      fileName: null,
      progressPercent: 0,
      elapsedSeconds: 0,
      remainingSeconds: 0,
      estimatedTotalSeconds: 0,
      nozzleActual: 24,
      nozzleTarget: 0,
      bedActual: 24,
      bedTarget: 0,
    }),
    null,
  );

  const printing = getKidPrinterBanner({
    mode: 'virtual',
    connected: true,
    stateText: 'Printing',
    sdReady: true,
    fileName: 'cat.gcode',
    progressPercent: 42,
    elapsedSeconds: 120,
    remainingSeconds: 180,
    estimatedTotalSeconds: 300,
    nozzleActual: 210,
    nozzleTarget: 210,
    bedActual: 55,
    bedTarget: 55,
  });
  assert.ok(printing?.visible);
  assert.equal(printing?.tone, 'info');
  assert.match(printing?.text ?? '', /42%/);

  const finished = getKidPrinterBanner({
    mode: 'wifi',
    connected: true,
    stateText: 'Finished',
    sdReady: true,
    fileName: 'cat.gcode',
    progressPercent: 100,
    elapsedSeconds: 300,
    remainingSeconds: 0,
    estimatedTotalSeconds: 300,
    nozzleActual: 35,
    nozzleTarget: 0,
    bedActual: 30,
    bedTarget: 0,
  });
  assert.ok(finished?.visible);
  assert.equal(finished?.tone, 'ok');
});
