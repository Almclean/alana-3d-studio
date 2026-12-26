import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import * as THREE from '../server/node_modules/three/build/three.module.js';
import {
  buildNameplateBlueprint,
  compileBlueprintToGeometry,
  geometryToBinaryStl,
} from '../server/dist/shared/blueprintCompiler.js';
import { createSliceSettings } from '../server/dist/shared/presets.js';
import { TINA2_PLUS_SPECS } from '../server/dist/shared/types.js';
import {
  clearGeminiModelCache,
  DEFAULT_GEMINI_MODELS,
  listAvailableGeminiModels,
  testGeminiConnection,
} from '../server/dist/server/src/ai/llmGenerator.js';
import { composeOfflineBlueprint, composeOfflineDoodle, composeOfflineVoxel } from '../server/dist/server/src/ai/offlineComposer.js';
import { REPO_ROOT } from '../server/dist/server/src/config/settingsStore.js';
import { sanitizeTinaFilename } from '../server/dist/server/src/config/tina2PlusProfile.js';
import { sliceWithBuiltin } from '../server/dist/server/src/slicer/builtinSlicer.js';
import { inspectSampleGcode, parseGcodeToPreview } from '../server/dist/server/src/slicer/gcodeAnalyzer.js';
import { computeMeshStats, parseModelBuffer, transformMesh } from '../server/dist/server/src/slicer/stlParser.js';
import { createApp } from '../server/dist/server/src/index.js';

function makeCubeStl(size = 20): Buffer {
  const geo = new THREE.BoxGeometry(size, size, size);
  geo.translate(0, size / 2, 0);
  const bytes = geometryToBinaryStl(geo);
  geo.dispose();
  return Buffer.from(bytes);
}

test('filename sanitizer enforces Entina 20-character stem limit', () => {
  const out = sanitizeTinaFilename('Alana Super Awesome Crowned Unicorn Print!!!');
  assert.ok(out.endsWith('.gcode'));
  const stem = out.replace(/\.gcode$/i, '');
  assert.ok(stem.length <= TINA2_PLUS_SPECS.maxFilenameChars, `stem too long: ${stem}`);
  assert.match(stem, /^[a-z0-9_-]+$/);
});

test('offline AI composer compiles valid grounded models within Tina 2 Plus v3 bed', () => {
  const prompts = [
    'cute cat wearing a crown',
    'keychain that says "ALANA"',
    'twisted spiral pencil cup',
    'mini rocket ship',
    'fairy-tale castle',
    'friendly baby dinosaur',
    'heart trinket dish',
    'mushroom house',
    'magic unicorn',
    'fidget spinner top',
  ];
  for (const prompt of prompts) {
    const bp = composeOfflineBlueprint(prompt);
    const geo = compileBlueprintToGeometry(bp);
    geo.computeBoundingBox();
    const bb = geo.boundingBox!;
    const sx = bb.max.x - bb.min.x;
    const sy = bb.max.y - bb.min.y;
    const sz = bb.max.z - bb.min.z;
    assert.ok(geo.getAttribute('position').count > 0, `empty geometry for "${prompt}"`);
    assert.ok(Math.abs(bb.min.y) < 0.1, `model not resting on Y=0 for "${prompt}": min.y=${bb.min.y}`);
    assert.ok(sx <= 98 && sz <= 108 && sy <= 98, `model exceeds Tina 2 Plus bed for "${prompt}": ${sx}x${sz}x${sy}`);
    geo.dispose();
  }

  const vox = composeOfflineVoxel('castle');
  assert.ok(vox.voxels.length > 20);
  const doo = composeOfflineDoodle('star');
  assert.ok(doo.strokes.length >= 1);
});

test('built-in Clipper2 slicer emits valid Tina 2 Plus v3 Marlin G-code for 20mm cube', () => {
  const buf = makeCubeStl(20);
  const mesh = transformMesh(parseModelBuffer(buf, 'cube.stl'), { centerBed: true });
  const settings = createSliceSettings('balanced', 'PLA');
  const sliced = sliceWithBuiltin(mesh, settings, { machineType: 'ENTINA TINA2Plus' });

  // Required Tina 2 Plus firmware headers
  assert.ok(sliced.gcode.includes(';MachineType:ENTINA TINA2Plus'));
  assert.ok(sliced.gcode.includes(';TIME:'));
  assert.ok(sliced.gcode.includes(';Filament used:'));
  assert.ok(sliced.gcode.includes(';LAYER_COUNT:'));
  assert.ok(sliced.gcode.includes('G29'));
  assert.ok(sliced.gcode.includes('M190 S55'));
  assert.ok(sliced.gcode.includes('M109 S210'));

  // Zero T0 suffixes on temp commands
  for (const line of sliced.gcode.split('\n')) {
    if (/^\s*M(104|109|140|190)\b/.test(line)) {
      const cmd = line.split(';')[0];
      assert.ok(!/\bT\d+\b/i.test(cmd), `Forbidden tool index in temp command: ${line}`);
    }
    if (/^\s*G[01]\b/.test(line)) {
      const xm = line.match(/\bX([-+]?\d*\.?\d+)/);
      const ym = line.match(/\bY([-+]?\d*\.?\d+)/);
      const zm = line.match(/\bZ([-+]?\d*\.?\d+)/);
      if (xm) { const x = Number(xm[1]); assert.ok(x >= 0 && x <= 100, `X out of range: ${x}`); }
      if (ym) { const y = Number(ym[1]); assert.ok(y >= 0 && y <= 110, `Y out of range: ${y}`); }
      if (zm) { const z = Number(zm[1]); assert.ok(z >= 0 && z <= 100, `Z out of range: ${z}`); }
    }
  }

  // Realistic time & filament estimates for a 20mm cube @ 0.2mm / 15% infill
  const mins = sliced.estimatedSeconds / 60;
  assert.ok(mins >= 5 && mins <= 40, `Expected realistic build time, got ${mins.toFixed(1)} min`);
  assert.ok(sliced.filamentMm >= 400 && sliced.filamentMm <= 3500, `Unexpected filament length: ${sliced.filamentMm} mm`);
  assert.ok(sliced.preview.layers.length >= 90);
});

test('built-in slicer cleanly fuses composite blueprint mesh (nameplate + text)', () => {
  const bp = buildNameplateBlueprint({
    text: 'ALANA',
    shape: 'pill',
    fontName: 'helvetiker_bold',
    width: 72,
    thickness: 3.6,
    textHeight: 2.6,
    keychainLoop: true,
    charm: 'star',
  });
  const geo = compileBlueprintToGeometry(bp);
  const stl = Buffer.from(geometryToBinaryStl(geo));
  geo.dispose();
  const mesh = transformMesh(parseModelBuffer(stl, 'alana.stl'), { centerBed: true });
  const t0 = Date.now();
  const sliced = sliceWithBuiltin(mesh, createSliceSettings('balanced', 'PLA', { supports: false, brim: true }), { machineType: 'ENTINA TINA2Plus' });
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 5000, `Slicing took too long: ${elapsedMs}ms`);
  assert.ok(sliced.layerCount >= 20);
  assert.ok(sliced.preview.layers[0].brim.length > 0, 'Expected brim toolpaths on layer 0');
});

test('stlParser handles ASCII STL, OBJ, and overhang detection', () => {
  const asciiStl = `solid tri
    facet normal 0 0 1
      outer loop
        vertex 0 0 0
        vertex 10 0 0
        vertex 0 10 0
      endloop
    endfacet
  endsolid tri`;
  const m1 = parseModelBuffer(Buffer.from(asciiStl), 'tri.stl');
  assert.equal(m1.triangleCount, 1);

  const obj = `v 0 0 0\nv 12 0 0\nv 12 12 0\nv 0 12 0\nf 1 2 3 4\n`;
  const m2 = parseModelBuffer(Buffer.from(obj), 'quad.obj');
  assert.equal(m2.triangleCount, 2);
  const st = computeMeshStats(m2);
  assert.equal(st.dimensionsMm.x, 12);
  assert.equal(st.dimensionsMm.y, 12);
});

test('sample G-code inspector extracts firmware MachineType and start/end scripts', () => {
  const sample = `;FLAVOR:Marlin
;MachineType:ENTINA TINA2Plus V3
;TARGET_MACHINE.NAME:ENTINA TINA2Plus V3
M203 Z15
G28
G29
M109 S210
;LAYER:0
G1 X40 Y40 E1.0 F1200
G1 X60 Y40 E2.0 F1200
;END
M104 S0
M84`;
  const info = inspectSampleGcode(sample);
  assert.equal(info.machineType, 'ENTINA TINA2Plus V3');
  assert.equal(info.hasG29, true);
  assert.ok(info.startGcode.includes('G29'));
  assert.ok(info.endGcode.includes('M104 S0'));
  const parsed = parseGcodeToPreview(sample);
  assert.ok(parsed.preview.layers.length >= 1);
});

test('Express API endpoints work end-to-end', async () => {
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'client')), `REPO_ROOT missing client/: ${REPO_ROOT}`);
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'shared')), `REPO_ROOT missing shared/: ${REPO_ROOT}`);

  const portRef = { value: 0 };
  const app = createApp(portRef);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  portRef.value = addr.port;
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes("Alana's 3D Studio") && html.includes('<div id="root">'), 'Expected GET / to serve built client/dist/index.html');
    const health = await (await fetch(`${base}/api/health`)).json() as { ok: boolean };
    assert.equal(health.ok, true);

    const net = await (await fetch(`${base}/api/network/info`)).json() as { qrDataUrl: string };
    assert.ok(net.qrDataUrl.startsWith('data:image/png;base64,'));

    const settings = await (await fetch(`${base}/api/settings`)).json() as { machineType: string };
    assert.ok(settings.machineType.length > 0);

    const lib = await (await fetch(`${base}/api/library`)).json() as Array<{ id: string; title: string }>;
    assert.ok(lib.length >= 6, `Expected >= 6 seeded starter models, got ${lib.length}`);

    const ai = await (await fetch(`${base}/api/ai/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'cute cat wearing a crown', style: 'blueprint' }),
    })).json() as { mode: string; blueprint: { title: string } };
    assert.equal(ai.mode, 'blueprint');
    assert.ok(ai.blueprint.title.toLowerCase().includes('crown'));

    const geminiTestRes = await fetch(`${base}/api/ai/test-gemini`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: '' }),
    });
    assert.equal(geminiTestRes.status, 200);
    const geminiTest = await geminiTestRes.json() as { ok: boolean; message: string };
    assert.equal(geminiTest.ok, false);
    assert.ok(geminiTest.message.length > 0);

    const geminiModelsRes = await fetch(`${base}/api/ai/gemini-models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: '' }),
    });
    assert.equal(geminiModelsRes.status, 200);
    const geminiModels = await geminiModelsRes.json() as { ok: boolean; models: unknown[]; error?: string };
    assert.equal(geminiModels.ok, false);
    assert.deepEqual(geminiModels.models, []);
    assert.ok(geminiModels.error && geminiModels.error.length > 0);

    const cubeBase64 = makeCubeStl(20).toString('base64');
    const slice = await (await fetch(`${base}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stlBase64: cubeBase64, filename: 'test_cube.stl', settings: createSliceSettings('balanced', 'PLA') }),
    })).json() as { jobId: string; filename: string; estimatedSeconds: number };
    assert.ok(slice.jobId);
    assert.ok(slice.filename.endsWith('.gcode'));

    const send = await (await fetch(`${base}/api/printer/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: slice.jobId, startPrint: true }),
    })).json() as { ok: boolean; status: { stateText: string } };
    assert.equal(send.ok, true);
    assert.equal(send.status.stateText, 'Heating');

    const status = await (await fetch(`${base}/api/printer/status`)).json() as { connected: boolean };
    assert.equal(status.connected, true);

    await fetch(`${base}/api/printer/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'cancel' }),
    });
  } finally {
    server.close();
  }
});

test('Gemini client falls back on 404, sends x-goog-api-key header, omits temperature, and skips thought parts', async () => {
  assert.equal(DEFAULT_GEMINI_MODELS[0], 'gemini-helium');
  const originalFetch = globalThis.fetch;
  clearGeminiModelCache();
  const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ url, headers, body });

    if (url.includes('/models/gemini-helium:generateContent')) {
      return new Response(JSON.stringify({ error: { message: 'Model not found' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/models/gemini-3.5-flash-lite:generateContent')) {
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'thinking...' },
              { text: '{"ok":true}' },
            ],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: { message: 'Unexpected URL' } }), { status: 500 });
  }) as typeof fetch;

  try {
    const res = await testGeminiConnection('test-key-123', 'auto');
    assert.equal(res.ok, true);
    assert.equal(res.model, 'gemini-3.5-flash-lite');
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.equal(c.headers.get('x-goog-api-key'), 'test-key-123');
      assert.ok(!c.url.includes('?key='), `API key leaked in URL: ${c.url}`);
      const genConfig = c.body.generationConfig as Record<string, unknown> | undefined;
      assert.ok(!genConfig || !('temperature' in genConfig), 'generationConfig should omit temperature');
    }
  } finally {
    globalThis.fetch = originalFetch;
    clearGeminiModelCache();
  }
});

test('Gemini client discovers text model from /v1beta/models when preset list returns 404', async () => {
  const originalFetch = globalThis.fetch;
  clearGeminiModelCache();
  const requestedUrls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    requestedUrls.push(url);

    if (url.includes('/v1beta/models?')) {
      return new Response(JSON.stringify({
        models: [
          { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
          { name: 'models/gemini-2.5-flash-tts', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-3.9-flash', supportedGenerationMethods: ['generateContent'] },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/models/gemini-3.9-flash:generateContent')) {
      assert.ok(!url.includes('/models/models/'), `Double models/ prefix in URL: ${url}`);
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (DEFAULT_GEMINI_MODELS.some((m) => url.includes(`/models/${m}:generateContent`))) {
      return new Response(JSON.stringify({ error: { message: 'Not found' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: { message: `Unexpected ${url}` } }), { status: 500 });
  }) as typeof fetch;

  try {
    const res = await testGeminiConnection('test-key-456', 'auto');
    assert.equal(res.ok, true);
    assert.equal(res.model, 'gemini-3.9-flash');
    assert.ok(requestedUrls.some((u) => u.includes('/v1beta/models?')));
    assert.ok(!requestedUrls.some((u) => u.includes('gemini-2.5-flash-tts')));
  } finally {
    globalThis.fetch = originalFetch;
    clearGeminiModelCache();
  }
});

test('Gemini client stops immediately on invalid API key 400 and surfaces Google error message', async () => {
  const originalFetch = globalThis.fetch;
  clearGeminiModelCache();
  let callCount = 0;
  globalThis.fetch = (async () => {
    callCount += 1;
    return new Response(JSON.stringify({
      error: { message: 'API key not valid. Please pass a valid API key.' },
    }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    const res = await testGeminiConnection('bad-key', 'auto');
    assert.equal(res.ok, false);
    assert.equal(callCount, 1);
    assert.ok(res.message.includes('API key not valid. Please pass a valid API key.'), res.message);
  } finally {
    globalThis.fetch = originalFetch;
    clearGeminiModelCache();
  }
});

test('listAvailableGeminiModels filters non-text models, strips models/ prefix, and ranks helium first', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
    models: [
      { name: 'models/gemini-embedding-2', displayName: 'Gemini Embedding 2', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-3.8-flash-tts', displayName: 'Gemini 3.8 Flash TTS', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.1-flash-image', displayName: 'Nano Banana 2', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-live-1', displayName: 'Gemini Live 1', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-helium', displayName: 'Gemini Helium', supportedGenerationMethods: ['generateContent'] },
    ],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

  try {
    const res = await listAvailableGeminiModels('test-key-789');
    assert.equal(res.ok, true);
    assert.deepEqual(
      res.models.map((m) => m.id),
      ['gemini-helium', 'gemini-4-neon', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
