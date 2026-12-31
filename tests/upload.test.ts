import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import * as THREE from '../server/node_modules/three/build/three.module.js';
import { geometryToBinaryStl } from '../server/dist/shared/blueprintCompiler.js';
import { createSliceSettings } from '../server/dist/shared/presets.js';
import type { PrinterUploadJobStatus } from '../server/dist/shared/types.js';
import { DATA_DIR, saveSettings } from '../server/dist/server/src/config/settingsStore.js';
import { createApp } from '../server/dist/server/src/index.js';
import {
  DuplicatePrintGuardError,
  matchesPrinterFilename,
  PrinterUploadBusyError,
  UploadAttemptError,
  uploadGcodeToWifiPrinter,
  type UploadProgressEvent,
} from '../server/dist/server/src/printer/tinaWifiClient.js';
import { clearRecentUploadOutcomesForTest } from '../server/dist/server/src/printer/uploadManager.js';

function makeCubeStl(size = 16): Buffer {
  const geo = new THREE.BoxGeometry(size, size, size);
  geo.translate(0, size / 2, 0);
  const bytes = geometryToBinaryStl(geo);
  geo.dispose();
  return Buffer.from(bytes);
}

interface FakePrinterConfig {
  onUploadAttempt: (attempt: number, sock: net.Socket, rawRequest: Buffer, headersText: string) => void;
  getPrinterJson?: () => Record<string, unknown> | null;
  getJobJson?: () => Record<string, unknown> | null;
}

async function startFakePrinter(cfg: FakePrinterConfig) {
  let uploadAttempts = 0;
  let printerPolls = 0;
  let jobPolls = 0;
  const openSockets = new Set<net.Socket>();

  const server = net.createServer((sock) => {
    openSockets.add(sock);
    sock.on('close', () => openSockets.delete(sock));
    sock.on('error', () => {});

    let buf = Buffer.alloc(0);
    let headersParsed = false;
    let headersText = '';
    let expectedTotal = 0;
    let handled = false;
    let isUpload = false;
    let currentAttempt = 0;

    sock.on('data', (chunk) => {
      if (handled) return;
      buf = Buffer.concat([buf, chunk]);
      if (!headersParsed) {
        const sepIdx = buf.indexOf('\r\n\r\n');
        if (sepIdx === -1) return;
        headersParsed = true;
        headersText = buf.subarray(0, sepIdx).toString('latin1');
        const firstLine = headersText.split('\r\n')[0] || '';

        if (firstLine.startsWith('GET /api/printer')) {
          handled = true;
          printerPolls += 1;
          const payload = cfg.getPrinterJson ? cfg.getPrinterJson() : {
            sd: { ready: true },
            state: { flags: { operational: true, ready: true, printing: false, sdReady: true }, text: 'Operational' },
            temperature: { tool0: { actual: 24, target: 0 }, bed: { actual: 23, target: 0 } },
          };
          if (payload === null) {
            sock.destroy();
            return;
          }
          const body = JSON.stringify(payload);
          sock.end(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
          );
          return;
        }

        if (firstLine.startsWith('GET /api/job')) {
          handled = true;
          jobPolls += 1;
          const payload = cfg.getJobJson ? cfg.getJobJson() : {
            job: { file: { name: null } },
            progress: { completion: 0, printTime: 0, printTimeLeft: 0 },
            state: 'Operational',
          };
          if (payload === null) {
            sock.destroy();
            return;
          }
          const body = JSON.stringify(payload);
          sock.end(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
          );
          return;
        }

        if (firstLine.startsWith('POST /api/files/local')) {
          isUpload = true;
          uploadAttempts += 1;
          currentAttempt = uploadAttempts;
          const clMatch = headersText.match(/^Content-Length:\s*(\d+)\r?$/im);
          const bodyLen = clMatch ? Number(clMatch[1]) : 0;
          expectedTotal = sepIdx + 4 + bodyLen;
        } else {
          handled = true;
          sock.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
          return;
        }
      }

      if (isUpload && buf.length >= expectedTotal) {
        handled = true;
        cfg.onUploadAttempt(currentAttempt, sock, buf, headersText);
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');

  return {
    port: addr.port,
    get uploadAttempts() { return uploadAttempts; },
    get printerPolls() { return printerPolls; },
    get jobPolls() { return jobPolls; },
    close: () => new Promise<void>((resolve) => {
      for (const s of openSockets) {
        try { s.destroy(); } catch {}
      }
      server.close(() => resolve());
    }),
  };
}

function sendHttp201(sock: net.Socket, body = '{"done":"true"}'): void {
  sock.end(
    'HTTP/1.1 201 CREATED\r\n' +
    'Content-Type: application/json;charset=utf-8\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    'Connection: close\r\n\r\n' +
    body,
  );
}

test('matchesPrinterFilename matches exact, .GCO, and Tina 2 Plus FAT 8.3 short names', () => {
  assert.equal(matchesPrinterFilename('mini_charmander.gcode', 'MINI_C~1.GCO'), true);
  assert.equal(matchesPrinterFilename('alana_star_keychain.gcode', 'ALANA_~1.GCO'), true);
  assert.equal(matchesPrinterFilename('cube.gcode', 'CUBE.GCO'), true);
  assert.equal(matchesPrinterFilename('cube.gcode', 'CUBE.GCODE'), true);
  assert.equal(matchesPrinterFilename('mini_charmander.gcode', 'ARKLYS~1.GCO'), false);
  assert.equal(matchesPrinterFilename('mini_charmander.gcode', 'MINI_D~1.GCO'), false);
  assert.equal(matchesPrinterFilename('a.gcode', 'AB.GCO'), false);
  assert.equal(matchesPrinterFilename('cube.gcode', null), false);
});

test('uploadGcodeToWifiPrinter recovers from stall -> ECONNRESET -> 201 and emits retrying progress events', async () => {
  let finalRawBody = '';
  const printer = await startFakePrinter({
    onUploadAttempt: (attempt, sock, raw) => {
      if (attempt === 1) {
        // Stall: accept all bytes, never reply -> triggers stall timeout
        return;
      }
      if (attempt === 2) {
        // Reset connection mid-flight (ECONNRESET)
        sock.destroy();
        return;
      }
      finalRawBody = raw.toString('utf8');
      sendHttp201(sock);
    },
  });

  const events: UploadProgressEvent[] = [];
  try {
    const gcode = Buffer.from(';FLAVOR:Marlin\nG28\n' + 'G1 X10 Y10 E0.1\n'.repeat(1500), 'utf8');
    const res = await uploadGcodeToWifiPrinter(
      '127.0.0.1',
      printer.port,
      undefined,
      'mini_charmander.gcode',
      gcode,
      true,
      {
        stallTimeoutMs: 140,
        retryDelaysMs: [40, 50],
        probeTimeoutMs: 300,
        maxAttempts: 3,
        onEvent: (evt) => events.push(evt),
      },
    );

    assert.equal(res.ok, true);
    assert.equal(res.attempts, 3);
    assert.equal(printer.uploadAttempts, 3);
    assert.ok(printer.printerPolls >= 2, `Expected pre-retry state checks, got ${printer.printerPolls}`);
    assert.ok(events.some((e) => e.phase === 'uploading' && e.attempt === 1));
    assert.ok(events.some((e) => e.phase === 'waiting' && e.attempt === 1));
    assert.ok(events.some((e) => e.phase === 'retrying' && e.attempt === 2 && e.maxAttempts === 3));
    assert.ok(events.some((e) => e.phase === 'retrying' && e.attempt === 3 && e.maxAttempts === 3));
    assert.ok(finalRawBody.includes('filename="mini_charmander.gcode"'));
    assert.ok(finalRawBody.includes('name="print"\r\n\r\ntrue'));
    assert.ok(!/transfer-encoding:\s*chunked/i.test(finalRawBody.split('\r\n\r\n')[0]));
  } finally {
    await printer.close();
  }
});

test('uploadGcodeToWifiPrinter detects mid-upload stall when printer accepts connection and stops reading', async () => {
  const openSockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    openSockets.add(sock);
    sock.on('close', () => openSockets.delete(sock));
    sock.on('error', () => {});
    sock.pause(); // Accept TCP connection, never read any bytes
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');

  // 8 MB exceeds Linux loopback TCP buffers so write() hits real kernel backpressure mid-upload.
  const largeGcode = Buffer.alloc(8 * 1024 * 1024, 0x41);
  const t0 = Date.now();
  try {
    await assert.rejects(
      () =>
        uploadGcodeToWifiPrinter('127.0.0.1', addr.port, undefined, 'huge.gcode', largeGcode, true, {
          stallTimeoutMs: 140,
          maxAttempts: 1,
          chunkBytes: 16 * 1024,
        }),
      (err: unknown) => {
        assert.ok(err instanceof UploadAttemptError, `Expected UploadAttemptError, got ${String(err)}`);
        assert.equal(err.code, 'UPLOAD_STALL');
        assert.equal(err.allBytesSent, false, 'Expected mid-upload stall before all bytes were flushed');
        assert.ok(err.bytesSent < err.totalBytes);
        assert.ok(err.message.includes('Upload stalled at'), err.message);
        return true;
      },
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 2500, `Expected fast stall abort, took ${elapsed}ms`);
  } finally {
    for (const s of openSockets) {
      try { s.destroy(); } catch {}
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('uploadGcodeToWifiPrinter stops after exhausted retries and reports attempt count', async () => {
  const printer = await startFakePrinter({
    onUploadAttempt: (_attempt, sock) => {
      sock.destroy();
    },
  });

  try {
    await assert.rejects(
      () =>
        uploadGcodeToWifiPrinter('127.0.0.1', printer.port, undefined, 'fail.gcode', Buffer.from('G28\n'), true, {
          stallTimeoutMs: 150,
          retryDelaysMs: [30, 40],
          probeTimeoutMs: 250,
          maxAttempts: 3,
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(msg.includes('Upload failed after 3 attempts'), msg);
        return true;
      },
    );
    assert.equal(printer.uploadAttempts, 3);
  } finally {
    await printer.close();
  }
});

test('uploadGcodeToWifiPrinter does not retry non-retryable HTTP 409 responses', async () => {
  const printer = await startFakePrinter({
    onUploadAttempt: (_attempt, sock) => {
      const body = '{"error":"Busy"}';
      sock.end(
        `HTTP/1.1 409 Conflict\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
      );
    },
  });

  try {
    await assert.rejects(
      () =>
        uploadGcodeToWifiPrinter('127.0.0.1', printer.port, undefined, 'busy.gcode', Buffer.from('G28\n'), true, {
          retryDelaysMs: [20, 20],
          maxAttempts: 3,
        }),
      /HTTP 409 Conflict/,
    );
    assert.equal(printer.uploadAttempts, 1, 'HTTP 409 should never be retried automatically');
  } finally {
    await printer.close();
  }
});

test('duplicate-print guard detects printer already started printing the uploaded 8.3 file and skips retry', async () => {
  const printer = await startFakePrinter({
    onUploadAttempt: (_attempt, sock) => {
      // Simulate ESP32 accepting the full upload & starting print, then dropping socket before HTTP 201
      sock.destroy();
    },
    getPrinterJson: () => ({
      sd: { ready: true },
      state: { flags: { operational: false, ready: false, printing: true, sdReady: true }, text: 'Printing' },
      temperature: { tool0: { actual: 205, target: 210 }, bed: { actual: 55, target: 55 } },
    }),
    getJobJson: () => ({
      job: { file: { name: 'MINI_C~1.GCO', path: 'MINI_C~1.GCO', origin: 'local' } },
      progress: { completion: 1, printTime: 4, printTimeLeft: 3600 },
      state: 'Printing',
    }),
  });

  try {
    const res = await uploadGcodeToWifiPrinter(
      '127.0.0.1',
      printer.port,
      undefined,
      'mini_charmander.gcode',
      Buffer.from(';FLAVOR:Marlin\nG28\n'),
      true,
      {
        stallTimeoutMs: 150,
        retryDelaysMs: [30, 40],
        probeTimeoutMs: 300,
        maxAttempts: 3,
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.alreadyStarted, true);
    assert.equal(printer.uploadAttempts, 1, 'Must NOT upload a second time when printer is already printing our file');
    assert.ok(res.message.includes('MINI_C~1.GCO'), res.message);
  } finally {
    await printer.close();
  }
});

test('duplicate-print guard aborts retry when printer is busy printing a different file', async () => {
  const printer = await startFakePrinter({
    onUploadAttempt: (_attempt, sock) => {
      sock.destroy();
    },
    getPrinterJson: () => ({
      sd: { ready: true },
      state: { flags: { operational: false, ready: false, printing: true, sdReady: true }, text: 'Printing' },
    }),
    getJobJson: () => ({
      job: { file: { name: 'OTHER_~1.GCO' } },
      progress: { completion: 22, printTime: 400 },
      state: 'Printing',
    }),
  });

  try {
    await assert.rejects(
      () =>
        uploadGcodeToWifiPrinter('127.0.0.1', printer.port, undefined, 'mini_charmander.gcode', Buffer.from('G28\n'), true, {
          stallTimeoutMs: 150,
          retryDelaysMs: [30, 40],
          probeTimeoutMs: 300,
          maxAttempts: 3,
        }),
      (err: unknown) => {
        assert.ok(err instanceof DuplicatePrintGuardError);
        assert.equal(err.alreadyPrinting, true);
        assert.ok(err.message.includes('OTHER_~1.GCO'), err.message);
        return true;
      },
    );
    assert.equal(printer.uploadAttempts, 1);
  } finally {
    await printer.close();
  }
});

test('duplicate-print guard refuses blind print=true retry when full body was sent and printer is unreachable', async () => {
  const printer = await startFakePrinter({
    onUploadAttempt: (_attempt, sock) => {
      sock.destroy();
    },
    getPrinterJson: () => null, // Simulate unreachable status endpoint
  });

  try {
    await assert.rejects(
      () =>
        uploadGcodeToWifiPrinter('127.0.0.1', printer.port, undefined, 'star.gcode', Buffer.from('G28\n'), true, {
          stallTimeoutMs: 150,
          retryDelaysMs: [30, 40],
          probeTimeoutMs: 250,
          maxAttempts: 3,
        }),
      (err: unknown) => {
        assert.ok(err instanceof DuplicatePrintGuardError);
        assert.equal(err.uncertainOutcome, true);
        assert.ok(err.message.includes('did not answer a status check'), err.message);
        return true;
      },
    );
    assert.equal(printer.uploadAttempts, 1, 'Must NOT blindly resend print=true when state cannot be verified');
  } finally {
    await printer.close();
  }
});

test('upload-only mode (startPrint=false) sends print=false and retries cleanly even if status probe fails', async () => {
  let receivedRaw = '';
  const printer = await startFakePrinter({
    onUploadAttempt: (attempt, sock, raw) => {
      if (attempt === 1) {
        sock.destroy();
        return;
      }
      receivedRaw = raw.toString('utf8');
      sendHttp201(sock);
    },
    getPrinterJson: () => null,
  });

  try {
    const res = await uploadGcodeToWifiPrinter(
      '127.0.0.1',
      printer.port,
      undefined,
      'upload_only.gcode',
      Buffer.from('G28\n'),
      false,
      {
        stallTimeoutMs: 150,
        retryDelaysMs: [30, 40],
        probeTimeoutMs: 200,
        maxAttempts: 3,
      },
    );
    assert.equal(res.ok, true);
    assert.equal(res.attempts, 2);
    assert.ok(res.message.includes('Uploaded upload_only.gcode to TF card'));
    assert.ok(receivedRaw.includes('name="print"\r\n\r\nfalse'));
  } finally {
    await printer.close();
  }
});

test('concurrent upload to same printer is rejected with PrinterUploadBusyError', async () => {
  let releaseFirst: (() => void) | null = null;
  let startedResolve: (() => void) | null = null;
  const firstStarted = new Promise<void>((resolve) => { startedResolve = resolve; });

  const printer = await startFakePrinter({
    onUploadAttempt: (_attempt, sock) => {
      startedResolve?.();
      releaseFirst = () => sendHttp201(sock);
    },
  });

  try {
    const firstPromise = uploadGcodeToWifiPrinter(
      '127.0.0.1',
      printer.port,
      undefined,
      'first.gcode',
      Buffer.from('G28\n'),
      true,
      { uploadId: 'upload-one', stallTimeoutMs: 2000 },
    );
    await firstStarted;

    await assert.rejects(
      () => uploadGcodeToWifiPrinter('127.0.0.1', printer.port, undefined, 'second.gcode', Buffer.from('G28\n'), true),
      (err: unknown) => {
        assert.ok(err instanceof PrinterUploadBusyError);
        assert.equal(err.statusCode, 409);
        assert.equal(err.activeUploadId, 'upload-one');
        return true;
      },
    );

    releaseFirst?.();
    const res = await firstPromise;
    assert.equal(res.ok, true);
    assert.equal(printer.uploadAttempts, 1);
  } finally {
    releaseFirst?.();
    await printer.close();
  }
});

test('API /api/printer/uploads streams SSE progress, blocks overlaps (409), protects manual retry, supports cancel and virtual mode', async () => {
  const settingsPath = path.join(DATA_DIR, 'settings.json');
  const hadSettings = fs.existsSync(settingsPath);
  const prevRaw = hadSettings ? fs.readFileSync(settingsPath, 'utf8') : null;
  clearRecentUploadOutcomesForTest();

  let printerBehavior: 'reset-then-ok' | 'drop-then-printing' | 'slow-hold' = 'reset-then-ok';
  let isPrintingNow = false;
  let printingName = 'TEST_C~1.GCO';
  let attemptCounter = 0;

  const printer = await startFakePrinter({
    onUploadAttempt: (_attempt, sock) => {
      attemptCounter += 1;
      if (printerBehavior === 'reset-then-ok') {
        if (attemptCounter === 1) {
          setTimeout(() => sock.destroy(), 60);
          return;
        }
        setTimeout(() => sendHttp201(sock), 60);
        return;
      }
      if (printerBehavior === 'drop-then-printing') {
        // Drop socket; status check will initially fail, then report printing on manual retry
        sock.destroy();
        return;
      }
      if (printerBehavior === 'slow-hold') {
        // Hold open so cancel can interrupt during retry backoff
        setTimeout(() => sock.destroy(), 40);
      }
    },
    getPrinterJson: () => {
      if (printerBehavior === 'drop-then-printing' && !isPrintingNow) {
        return null;
      }
      return {
        sd: { ready: true },
        state: {
          flags: {
            operational: !isPrintingNow,
            ready: !isPrintingNow,
            printing: isPrintingNow,
            sdReady: true,
          },
          text: isPrintingNow ? 'Printing' : 'Operational',
        },
        temperature: { tool0: { actual: 205, target: isPrintingNow ? 210 : 0 }, bed: { actual: 55, target: isPrintingNow ? 55 : 0 } },
      };
    },
    getJobJson: () => ({
      job: { file: { name: isPrintingNow ? printingName : null } },
      progress: { completion: isPrintingNow ? 2 : 0, printTime: isPrintingNow ? 8 : 0 },
      state: isPrintingNow ? 'Printing' : 'Operational',
    }),
  });

  const portRef = { value: 0 };
  const app = createApp(portRef, undefined, {
    uploadOptions: {
      stallTimeoutMs: 250,
      retryDelaysMs: [80, 120],
      probeTimeoutMs: 250,
      maxAttempts: 3,
    },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  portRef.value = addr.port;
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Slice a cube first
    const sliceRes = await fetch(`${base}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stlBase64: makeCubeStl(16).toString('base64'),
        filename: 'test_cube.stl',
        settings: createSliceSettings('quick-quiet', 'PLA'),
      }),
    });
    assert.equal(sliceRes.status, 200);
    const sliced = await sliceRes.json() as { jobId: string; filename: string };
    assert.ok(sliced.jobId);

    // 2. Virtual printer mode works cleanly via /api/printer/uploads
    saveSettings({ printerMode: 'virtual' });
    const virtRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true }),
    });
    assert.equal(virtRes.status, 200);
    const virtData = await virtRes.json() as { uploadId: string; upload: PrinterUploadJobStatus };
    assert.equal(virtData.upload.mode, 'virtual');
    assert.equal(virtData.upload.phase, 'done');
    assert.equal(virtData.upload.percent, 100);
    assert.equal(virtData.upload.printerStatus?.stateText, 'Heating');

    // 3. Wi-Fi mode: start upload -> overlap returns 409 -> SSE streams retrying + done
    saveSettings({ printerMode: 'wifi', printerHost: '127.0.0.1', printerPort: printer.port });
    printerBehavior = 'reset-then-ok';
    attemptCounter = 0;

    const startRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true }),
    });
    assert.equal(startRes.status, 202);
    const started = await startRes.json() as { uploadId: string; upload: PrinterUploadJobStatus };

    // Overlapping upload must return 409 with activeUploadId
    const overlapRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true }),
    });
    assert.equal(overlapRes.status, 409);
    const overlapBody = await overlapRes.json() as { activeUploadId?: string; code?: string };
    assert.equal(overlapBody.activeUploadId, started.uploadId);

    // Stream SSE until terminal event
    const sseRes = await fetch(`${base}/api/printer/uploads/${started.uploadId}/events`);
    assert.equal(sseRes.status, 200);
    assert.ok((sseRes.headers.get('content-type') || '').includes('text/event-stream'));
    const sseText = await sseRes.text();
    const events = sseText
      .split('\n\n')
      .map((block) => block.split('\n').find((l) => l.startsWith('data: ')))
      .filter((line): line is string => Boolean(line))
      .map((line) => JSON.parse(line.slice(6)) as PrinterUploadJobStatus);

    assert.ok(events.length >= 2, `Expected multiple SSE events, got ${events.length}`);
    assert.ok(events.some((e) => e.phase === 'retrying' && e.attempt === 2 && e.maxAttempts === 3));
    const lastEvt = events[events.length - 1];
    assert.equal(lastEvt.phase, 'done');
    assert.equal(lastEvt.percent, 100);
    assert.equal(lastEvt.bytesSent, lastEvt.totalBytes);

    // 4. Manual retry duplicate-print protection
    clearRecentUploadOutcomesForTest();
    printerBehavior = 'drop-then-printing';
    isPrintingNow = false;
    attemptCounter = 0;

    const uncertainRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true }),
    });
    assert.equal(uncertainRes.status, 202);
    const uncertainStart = await uncertainRes.json() as { uploadId: string };

    // Wait for failed uncertain state
    let failedJob: PrinterUploadJobStatus | null = null;
    for (let i = 0; i < 40; i++) {
      failedJob = await (await fetch(`${base}/api/printer/uploads/${uncertainStart.uploadId}`)).json() as PrinterUploadJobStatus;
      if (failedJob.phase === 'failed') break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(failedJob?.phase, 'failed');
    assert.equal(failedJob?.uncertainOutcome, true);
    assert.equal(attemptCounter, 1);

    // Now printer comes back online and IS printing test_cube.gcode (TEST_C~1.GCO).
    // Manual retry must check state first and confirm already printing WITHOUT uploading again!
    isPrintingNow = true;
    printingName = 'TEST_C~1.GCO';
    const manualRetryRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true, retryOfUploadId: uncertainStart.uploadId }),
    });
    assert.equal(manualRetryRes.status, 202);
    const manualRetryStart = await manualRetryRes.json() as { uploadId: string };

    let manualRetryFinal: PrinterUploadJobStatus | null = null;
    for (let i = 0; i < 40; i++) {
      manualRetryFinal = await (await fetch(`${base}/api/printer/uploads/${manualRetryStart.uploadId}`)).json() as PrinterUploadJobStatus;
      if (manualRetryFinal.phase === 'done' || manualRetryFinal.phase === 'failed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(manualRetryFinal?.phase, 'done');
    assert.equal(manualRetryFinal?.alreadyPrinting, true);
    assert.equal(attemptCounter, 1, 'Manual retry must NOT send a duplicate POST /api/files/local');

    // 5. Cancel during retry backoff releases lock cleanly
    clearRecentUploadOutcomesForTest();
    printerBehavior = 'slow-hold';
    isPrintingNow = false;
    const cancelStartRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: false }),
    });
    assert.equal(cancelStartRes.status, 202);
    const cancelStart = await cancelStartRes.json() as { uploadId: string };

    // Wait briefly until retrying backoff starts, then cancel
    for (let i = 0; i < 20; i++) {
      const snap = await (await fetch(`${base}/api/printer/uploads/${cancelStart.uploadId}`)).json() as PrinterUploadJobStatus;
      if (snap.phase === 'retrying') break;
      await new Promise((r) => setTimeout(r, 15));
    }
    const cancelRes = await fetch(`${base}/api/printer/uploads/${cancelStart.uploadId}/cancel`, { method: 'POST' });
    assert.equal(cancelRes.status, 200);
    const cancelledJob = await cancelRes.json() as PrinterUploadJobStatus;
    assert.equal(cancelledJob.phase, 'cancelled');

    // Active upload slot should now be free
    const activeCheck = await (await fetch(`${base}/api/printer/uploads/active`)).json() as { upload: PrinterUploadJobStatus | null };
    assert.equal(activeCheck.upload, null);
  } finally {
    server.close();
    await printer.close();
    clearRecentUploadOutcomesForTest();
    if (hadSettings && prevRaw !== null) fs.writeFileSync(settingsPath, prevRaw, 'utf8');
    else if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  }
});

test('lost POST /api/printer/uploads response and post-cancel restarts preserve duplicate-print protection', async () => {
  const settingsPath = path.join(DATA_DIR, 'settings.json');
  const hadSettings = fs.existsSync(settingsPath);
  const prevRaw = hadSettings ? fs.readFileSync(settingsPath, 'utf8') : null;
  clearRecentUploadOutcomesForTest();

  let printerBehavior: 'succeed' | 'reset-then-backoff' = 'succeed';
  let printerReachable = true;
  let isPrintingNow = false;
  let printingName = 'RETRY_~1.GCO';
  let uploadPosts = 0;

  const printer = await startFakePrinter({
    onUploadAttempt: (_attempt, sock) => {
      uploadPosts += 1;
      if (printerBehavior === 'succeed') {
        isPrintingNow = true;
        setTimeout(() => sendHttp201(sock), 35);
        return;
      }
      // Send all bytes then reset so job enters retrying backoff where user cancels
      setTimeout(() => sock.destroy(), 25);
    },
    getPrinterJson: () => {
      if (!printerReachable) return null;
      return {
        sd: { ready: true },
        state: {
          flags: {
            operational: !isPrintingNow,
            ready: !isPrintingNow,
            printing: isPrintingNow,
            sdReady: true,
          },
          text: isPrintingNow ? 'Printing' : 'Operational',
        },
      };
    },
    getJobJson: () => ({
      job: { file: { name: isPrintingNow ? printingName : null } },
      progress: { completion: isPrintingNow ? 1 : 0, printTime: isPrintingNow ? 6 : 0 },
      state: isPrintingNow ? 'Printing' : 'Operational',
    }),
  });

  const portRef = { value: 0 };
  const app = createApp(portRef, undefined, {
    uploadOptions: {
      stallTimeoutMs: 250,
      retryDelaysMs: [250, 250],
      probeTimeoutMs: 250,
      maxAttempts: 3,
    },
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  portRef.value = addr.port;
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const sliceRes = await fetch(`${base}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stlBase64: makeCubeStl(14).toString('base64'),
        filename: 'retry_guard.stl',
        settings: createSliceSettings('quick-quiet', 'PLA'),
      }),
    });
    assert.equal(sliceRes.status, 200);
    const sliced = await sliceRes.json() as { jobId: string; filename: string };
    saveSettings({ printerMode: 'wifi', printerHost: '127.0.0.1', printerPort: printer.port });

    // Case A1: Client sends POST /api/printer/uploads with clientRequestId; server starts & finishes upload,
    // simulating browser losing the 202 response and later tapping Retry with the same clientRequestId.
    printerBehavior = 'succeed';
    printerReachable = true;
    isPrintingNow = false;
    uploadPosts = 0;

    const clientReqId = 'ipad-lost-response-req-1';
    const firstRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true, clientRequestId: clientReqId }),
    });
    assert.equal(firstRes.status, 202);
    const firstData = await firstRes.json() as { uploadId: string };

    // Wait for server upload to finish completely before browser "retries"
    let finished: PrinterUploadJobStatus | null = null;
    for (let i = 0; i < 40; i++) {
      finished = await (await fetch(`${base}/api/printer/uploads/${firstData.uploadId}`)).json() as PrinterUploadJobStatus;
      if (finished.phase === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(finished?.phase, 'done');
    assert.equal(uploadPosts, 1);

    // Browser retries with the same clientRequestId after upload already finished -> returns existing done job, 0 new POSTs
    const replayRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true, clientRequestId: clientReqId, verifyBeforeSend: true }),
    });
    assert.equal(replayRes.status, 200);
    const replayData = await replayRes.json() as { uploadId: string; upload: PrinterUploadJobStatus };
    assert.equal(replayData.uploadId, firstData.uploadId);
    assert.equal(replayData.upload.phase, 'done');
    assert.equal(uploadPosts, 1, 'Idempotent retry after lost response must not upload again');

    // Case A2: Even if the browser closed/reloaded and lost clientRequestId + retryOfUploadId,
    // re-sending the same jobId still probes printer state and detects the active print without uploading again.
    const freshAfterDoneRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true }),
    });
    assert.equal(freshAfterDoneRes.status, 202);
    const freshAfterDone = await freshAfterDoneRes.json() as { uploadId: string };
    let checkedJob: PrinterUploadJobStatus | null = null;
    for (let i = 0; i < 40; i++) {
      checkedJob = await (await fetch(`${base}/api/printer/uploads/${freshAfterDone.uploadId}`)).json() as PrinterUploadJobStatus;
      if (checkedJob.phase === 'done' || checkedJob.phase === 'failed') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(checkedJob?.phase, 'done');
    assert.equal(checkedJob?.alreadyPrinting, true);
    assert.equal(uploadPosts, 1, 'Resending same jobId without clientRequestId must verify printer state first');

    // Once the print finishes and printer is back to Operational, sending a 2nd copy succeeds cleanly.
    isPrintingNow = false;
    const secondCopyRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true }),
    });
    assert.equal(secondCopyRes.status, 202);
    const secondCopy = await secondCopyRes.json() as { uploadId: string };
    let secondCopyDone: PrinterUploadJobStatus | null = null;
    for (let i = 0; i < 40; i++) {
      secondCopyDone = await (await fetch(`${base}/api/printer/uploads/${secondCopy.uploadId}`)).json() as PrinterUploadJobStatus;
      if (secondCopyDone.phase === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(secondCopyDone?.phase, 'done');
    assert.equal(uploadPosts, 2);

    // Case B: Cancel an upload during retry backoff (after attempt 1 already flushed all bytes),
    // then start again WITHOUT retryOfUploadId -> must still verify printer state and preserve uncertainOutcome.
    clearRecentUploadOutcomesForTest();
    printerBehavior = 'reset-then-backoff';
    printerReachable = true;
    isPrintingNow = false;
    uploadPosts = 0;

    const toCancelRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true }),
    });
    assert.equal(toCancelRes.status, 202);
    const toCancel = await toCancelRes.json() as { uploadId: string };

    for (let i = 0; i < 30; i++) {
      const snap = await (await fetch(`${base}/api/printer/uploads/${toCancel.uploadId}`)).json() as PrinterUploadJobStatus;
      if (snap.phase === 'retrying') break;
      await new Promise((r) => setTimeout(r, 15));
    }
    const cancelledRes = await fetch(`${base}/api/printer/uploads/${toCancel.uploadId}/cancel`, { method: 'POST' });
    assert.equal(cancelledRes.status, 200);
    const cancelledSnap = await cancelledRes.json() as PrinterUploadJobStatus;
    assert.equal(cancelledSnap.phase, 'cancelled');
    assert.equal(cancelledSnap.uncertainOutcome, true, 'Cancelling during backoff after a full send should mark uncertainOutcome');
    assert.equal(uploadPosts, 1);

    // Now simulate printer being unreachable when user starts again without retryOfUploadId ->
    // pre-send state verification must still run and refuse blind print=true resend!
    printerReachable = false;
    const afterCancelRes = await fetch(`${base}/api/printer/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: sliced.jobId, startPrint: true }),
    });
    assert.equal(afterCancelRes.status, 202);
    const afterCancel = await afterCancelRes.json() as { uploadId: string };

    let afterCancelFinal: PrinterUploadJobStatus | null = null;
    for (let i = 0; i < 40; i++) {
      afterCancelFinal = await (await fetch(`${base}/api/printer/uploads/${afterCancel.uploadId}`)).json() as PrinterUploadJobStatus;
      if (afterCancelFinal.phase === 'failed' || afterCancelFinal.phase === 'done') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(afterCancelFinal?.phase, 'failed');
    assert.equal(afterCancelFinal?.uncertainOutcome, true);
    assert.equal(uploadPosts, 1, 'Restarting after cancel must check printer state before uploading');
  } finally {
    server.close();
    await printer.close();
    clearRecentUploadOutcomesForTest();
    if (hadSettings && prevRaw !== null) fs.writeFileSync(settingsPath, prevRaw, 'utf8');
    else if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  }
});
