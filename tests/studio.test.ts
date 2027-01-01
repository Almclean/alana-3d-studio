import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { SliceSettings } from '../shared/types.js';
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
import { DATA_DIR, REPO_ROOT, loadSettings, saveSettings } from '../server/dist/server/src/config/settingsStore.js';
import { sanitizeTinaFilename } from '../server/dist/server/src/config/tina2PlusProfile.js';
import {
  espHttpRequest,
  getLanUrls,
  getLocalSubnets,
  getWifiPrinterStatus,
  isLanAddress,
  parsePrinterSubnets,
  uploadGcodeToWifiPrinter,
} from '../server/dist/server/src/printer/tinaWifiClient.js';
import { FillRule, Point64 } from '../server/node_modules/clipper2-js/fesm2015/clipper2-js.mjs';
import {
  safeDifference,
  safeIntersect,
  safeUnion,
  sanitizePath64,
  sanitizePaths64,
  sliceWithBuiltin,
} from '../server/dist/server/src/slicer/builtinSlicer.js';
import { inspectSampleGcode, parseGcodeToPreview } from '../server/dist/server/src/slicer/gcodeAnalyzer.js';
import { ModelValidationError } from '../server/dist/server/src/slicer/slicerErrors.js';
import { computeMeshStats, parseModelBuffer, transformMesh } from '../server/dist/server/src/slicer/stlParser.js';
import { bindHosts, createApp, parseHosts } from '../server/dist/server/src/index.js';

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
  assert.ok(sliced.gcode.includes('M190 S60'));
  assert.ok(sliced.gcode.includes('M109 S210'));
  assert.ok(sliced.gcode.includes('M104 S205'));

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

// Boxes in printer XYZ coordinates, with Z measured from the bed.
type Box = [x: number, y: number, z: number, width: number, depth: number, height: number];

function sliceBoxes(boxes: Box[], settings: Partial<SliceSettings> = {}) {
  const vertices: number[] = [];
  for (const [x, y, z, width, depth, height] of boxes) {
    const geo = new THREE.BoxGeometry(width, depth, height).toNonIndexed();
    geo.translate(x + width / 2, y + depth / 2, z + height / 2);
    vertices.push(...geo.getAttribute('position').array);
    geo.dispose();
  }
  return sliceWithBuiltin(
    { positions: Float32Array.from(vertices), triangleCount: vertices.length / 9 },
    createSliceSettings('balanced', 'PLA', { supports: true, ...settings }),
    { machineType: TINA2_PLUS_SPECS.defaultMachineType },
  );
}

test('direct-drive retract covers travel, pairs every M82 prime, and leaves deposited E unchanged', () => {
  const result = sliceBoxes([[40, 49, 0, 6, 12, 6], [40, 51, 6, 18, 8, 1.2]]);
  const body = result.gcode.split(';LAYER:0\n')[1].split(';(**** end.gcode')[0];
  let x = 85, y = 4, e = 0; // purge end, after G92 E0
  let layer = 0, type = '';
  let parked: number | null = null;
  let short = 0, medium = 0, long = 0, supportMoves = 0;
  for (const line of body.split('\n')) {
    if (line.startsWith(';LAYER:')) layer = Number(line.slice(7));
    if (line.startsWith(';TYPE:')) type = line.slice(6);
    if (!/^G[01] /.test(line)) continue;
    const p = Object.fromEntries(line.split(' ').slice(1).map(token => [token[0], Number(token.slice(1))]));
    if (!('X' in p)) {
      assert.equal(p.F, 2100);
      if (parked === null) {
        parked = e;
        assert.ok(Math.abs(p.E - e + 1.5) < 0.0001);
      } else {
        assert.equal(p.E, parked, 'restore exactly the previous absolute E');
        parked = null;
      }
      e = p.E;
      continue;
    }

    const d = Math.hypot(p.X - x, p.Y - y);
    if (line.startsWith('G0 ')) {
      assert.equal(parked !== null, d >= 1 - 1e-8, `retraction state at ${d} mm travel`);
      if (d < 1 - 1e-8) short++;
      else if (d <= 2.5) medium++;
      else long++;
    } else {
      assert.equal(parked, null, 'prime before extruding');
      assert.ok(p.E > e);
      if (type === 'SUPPORT') {
        const area = Math.PI * (1.75 / 2) ** 2;
        const width = (p.E - e) * area / (d * (layer ? 0.2 : 0.24));
        assert.ok(Math.abs(width - 0.48) < 0.005, `support bead width ${width}`);
        assert.ok(p.F <= 55 * 60);
        supportMoves++;
      }
      e = p.E;
    }
    x = p.X;
    y = p.Y;
  }
  assert.equal(parked, null);
  assert.ok(short && medium && long && supportMoves);
  assert.ok(Math.abs(e - result.filamentMm) < 0.051);
});

test('skin travels finish one island before crossing the open gap to the next', () => {
  const { gcode } = sliceBoxes([[32, 50, 0, 8, 10, 2], [60, 50, 0, 8, 10, 2]], { supports: false });
  const skin = gcode.split(';LAYER:1\n')[0].split(';TYPE:SKIN\n')[1];
  const islands = [...skin.matchAll(/^G1 F\d+ X([\d.]+)/gm)].map(m => Number(m[1]) < 50);
  assert.ok(islands.includes(true) && islands.includes(false));
  assert.equal(islands.filter((side, i) => i > 0 && islands[i - 1] !== side).length, 1);
});

function extents(coords: number[]) {
  const xs = coords.filter((_, i) => i % 2 === 0);
  const ys = coords.filter((_, i) => i % 2 === 1);
  return { left: Math.min(...xs), right: Math.max(...xs), front: Math.min(...ys), back: Math.max(...ys) };
}

test('cantilever has a wide solid foot, closed walls, alternating braces, side clearance and a peel gap', () => {
  const { layers } = sliceBoxes([[40, 49, 0, 6, 12, 6], [40, 51, 6, 18, 8, 1.2]]).preview;
  const foot = extents(layers[0].support);
  const post = extents(layers[1].support);
  assert.ok(foot.right - post.right > 1.3 && post.front - foot.front > 1.3 && foot.back - post.back > 1.3);
  assert.ok(foot.left > 46.4 && post.left > 46.4, 'clear of the vertical part even at the foot');
  assert.ok(layers[0].support.length > 2 * layers[2].support.length, 'dense pad');
  assert.ok(extents(layers[0].brim).right > foot.right + 2.9, 'skirt clears the pad');

  const roof = layers.findIndex(l => l.z >= 6);
  for (let i = 1; i < roof - 1; i++) {
    const path = layers[i].support;
    assert.deepEqual(extents(path), post, 'continuous footprint on every layer');
    assert.deepEqual(path.slice(0, 2), path.slice(14, 16), 'closed rectangle');
    for (let j = 4; j < 16; j += 4) assert.deepEqual(path.slice(j - 2, j), path.slice(j, j + 2));
    assert.ok(path.length > 16, 'interior braces');
    for (let j = 16; j < path.length; j += 4) {
      const [x0, y0, x1, y1] = path.slice(j, j + 4);
      if (i % 2) {
        assert.equal(x0, x1);
        assert.deepEqual([Math.min(y0, y1), Math.max(y0, y1)], [post.front, post.back]);
      } else {
        assert.equal(y0, y1);
        assert.deepEqual([Math.min(x0, x1), Math.max(x0, x1)], [post.left, post.right]);
      }
    }
  }
  assert.ok(layers.slice(roof - 1).every(l => !l.support.length), 'leave one empty layer under the roof');
});

test('supports stop at a solid platform with a release gap and skip tiny isolated overhangs', () => {
  const { layers } = sliceBoxes([
    [30, 40, 0, 36, 30, 1.2], [40, 49, 1.2, 6, 12, 4.8], [40, 51, 6, 18, 8, 1.2],
    [75, 55, 6, 0.8, 0.8, 1.2],
  ]).preview;
  const first = layers.findIndex(l => l.support.length > 0);
  assert.equal(layers[first].z, 1.44, 'platform ends at 1.04, 1.24 left empty');
  assert.ok(extents(layers[first].support).right > extents(layers[first + 1].support).right + 1);
  assert.ok(layers.some(l => extents(l.walls).right > 75), 'small feature is in the model');
  assert.ok(layers.every(l => extents(l.support).right < 66), 'no detached post under the small feature');
});

test('fine layers leave two release layers and Extra Grip Brim works independently of supports', () => {
  const boxes: Box[] = [[40, 49, 0, 6, 12, 6], [40, 51, 6, 18, 8, 1.2]];
  const { layers } = sliceBoxes(boxes, { layerHeight: 0.12, brim: true }).preview;
  const roof = layers.findIndex(l => l.z >= 6);
  assert.ok(layers[roof - 3].support.length);
  assert.ok(layers.slice(roof - 2).every(l => !l.support.length));
  assert.ok(extents(layers[0].brim).right > extents(layers[0].support).right + 2);
  const off = sliceBoxes(boxes, { supports: false, brim: true });
  assert.doesNotMatch(off.gcode, /;TYPE:SUPPORT/);
  assert.ok(off.preview.layers[0].brim.length);
});

test('wall and skin offsets stay inside the part, including corners opposite the closing edge', () => {
  const { layers } = sliceBoxes([[40, 45, 0, 20, 20, 2]], { supports: false }).preview;
  for (const l of layers) {
    assert.deepEqual(extents(l.walls), { left: 40.2, right: 59.8, front: 45.2, back: 64.8 });
    const fill = extents(l.infill);
    assert.ok(fill.left > 40 && fill.right < 60 && fill.front > 45 && fill.back < 65);
    assert.equal(l.support.length, 0);
  }
});

test('PLA cooling ramps after two fan-free layers, while explicit settings and other profiles still apply', () => {
  const mesh = transformMesh(parseModelBuffer(makeCubeStl(4)), { centerBed: true });
  const options = { machineType: TINA2_PLUS_SPECS.defaultMachineType };
  const pla = sliceWithBuiltin(mesh, createSliceSettings(), options).gcode;
  assert.match(pla, /M104 S150\b[^]*M107\b[^]*M109 S210\b[^]*;LAYER:0\n/);
  assert.doesNotMatch(pla.split(';LAYER:2')[0], /^M106\b/m);
  assert.match(pla, /;LAYER:1\nM104 S205\b[^]*;LAYER:2\nM106 S128\n[^]*;LAYER:3\nM106 S255\n/);
  assert.deepEqual(pla.match(/^M10[67]\b/gm), ['M107', 'M106', 'M106', 'M107']);
  const custom = createSliceSettings('balanced', 'PLA', { nozzleTemp: 210, fanPercent: 40 });
  assert.match(sliceWithBuiltin(mesh, custom, options).gcode, /M109 S215\b[^]*;LAYER:1\nM104 S210\b[^]*;LAYER:2\nM106 S51\n[^]*;LAYER:3\nM106 S102\n/);
  assert.match(sliceWithBuiltin(mesh, createSliceSettings('balanced', 'PETG'), options).gcode, /M109 S235\b[^]*M106 S115\b/);
  assert.match(sliceWithBuiltin(mesh, createSliceSettings('quick-quiet', 'PLA'), options).gcode, /M106 S204\b/);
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
    })).json() as { ok: boolean; status: { stateText: string; nozzleTarget: number; bedTarget: number } };
    assert.equal(send.ok, true);
    assert.equal(send.status.nozzleTarget, 205);
    assert.equal(send.status.bedTarget, 60);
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

test('POST /api/ai/generate-job streams Gemini SSE thoughts, blueprint, and token trace', async () => {
  const settingsPath = path.join(DATA_DIR, 'settings.json');
  const hadSettings = fs.existsSync(settingsPath);
  const prevRaw = hadSettings ? fs.readFileSync(settingsPath, 'utf8') : null;
  const originalFetch = globalThis.fetch;
  clearGeminiModelCache();

  saveSettings({
    geminiApiKey: 'test-sse-key',
    geminiModel: 'gemini-helium',
    geminiThinkingLevel: 'medium',
  });

  let capturedUrl = '';
  let capturedHeaderKey: string | null = null;
  let capturedBody: Record<string, unknown> = {};

  const blueprintJson = JSON.stringify({
    title: 'Helium Star Crown',
    description: 'Sparkly star crown designed via SSE',
    category: 'decor',
    autoBase: false,
    suggestedColor: '#F59E0B',
    parts: [{ name: 'star', type: 'star', outerRadius: 20, innerRadius: 9, depth: 8, position: [0, 4, 0] }],
  });

  const encoder = new TextEncoder();
  const sseChunks = [
    `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ thought: true, text: '**Planning shape**\nDesigning a cute star crown.' }] } }],
      usageMetadata: { thoughtsTokenCount: 42 },
    })}\n\n`,
    `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ text: blueprintJson }] } }],
      usageMetadata: { thoughtsTokenCount: 42, candidatesTokenCount: 120 },
    })}\n\n`,
  ];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('http://127.0.0.1:')) {
      return originalFetch(input, init);
    }
    capturedUrl = url;
    capturedHeaderKey = new Headers(init?.headers).get('x-goog-api-key');
    capturedBody = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of sseChunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
  }) as typeof fetch;

  const portRef = { value: 0 };
  const server = http.createServer(createApp(portRef));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  portRef.value = addr.port;
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const startRes = await originalFetch(`${base}/api/ai/generate-job`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'star crown', style: 'blueprint' }),
    });
    assert.equal(startRes.status, 202);
    const { jobId } = await startRes.json() as { jobId: string };
    assert.ok(jobId);

    let job: {
      status: string;
      model?: string;
      chunksReceived: number;
      thoughtText: string;
      thoughtTokens: number;
      outputTokens: number;
      trace: Array<{ phase: string; message: string }>;
      result?: { engine: string; blueprint?: { title: string } };
    } | null = null;

    for (let i = 0; i < 40; i++) {
      const pollRes = await originalFetch(`${base}/api/ai/gen/${jobId}`);
      assert.equal(pollRes.status, 200);
      job = await pollRes.json() as typeof job;
      if (job && job.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.ok(job);
    assert.equal(job.status, 'succeeded');
    assert.equal(job.model, 'gemini-helium');
    assert.ok(job.chunksReceived >= 2, `Expected >= 2 chunks, got ${job.chunksReceived}`);
    assert.ok(job.thoughtText.includes('Designing a cute star crown.'), job.thoughtText);
    assert.equal(job.thoughtTokens, 42);
    assert.equal(job.outputTokens, 120);
    assert.ok(job.trace.length >= 3, `Expected >= 3 trace entries, got ${job.trace.length}`);
    assert.equal(job.result?.engine, 'gemini');
    assert.equal(job.result?.blueprint?.title, 'Helium Star Crown');

    assert.ok(capturedUrl.includes('/models/gemini-helium:streamGenerateContent?alt=sse'), capturedUrl);
    assert.equal(capturedHeaderKey, 'test-sse-key');
    const genCfg = capturedBody.generationConfig as { thinkingConfig?: { includeThoughts?: boolean; thinkingLevel?: string } };
    assert.equal(genCfg?.thinkingConfig?.includeThoughts, true);
    assert.equal(genCfg?.thinkingConfig?.thinkingLevel, 'MEDIUM');
  } finally {
    server.close();
    globalThis.fetch = originalFetch;
    clearGeminiModelCache();
    if (hadSettings && prevRaw !== null) fs.writeFileSync(settingsPath, prevRaw, 'utf8');
    else if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  }
});

test('POST /api/ai/gen/:jobId/cancel aborts an in-flight Gemini stream cleanly', async () => {
  const settingsPath = path.join(DATA_DIR, 'settings.json');
  const hadSettings = fs.existsSync(settingsPath);
  const prevRaw = hadSettings ? fs.readFileSync(settingsPath, 'utf8') : null;
  const originalFetch = globalThis.fetch;
  clearGeminiModelCache();

  saveSettings({
    geminiApiKey: 'test-cancel-key',
    geminiModel: 'gemini-helium',
    geminiThinkingLevel: 'medium',
  });

  let sawAbort = false;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('http://127.0.0.1:')) {
      return originalFetch(input, init);
    }
    return new Promise<Response>((_resolve, reject) => {
      const sig = init?.signal;
      const fail = () => {
        sawAbort = true;
        const e = new Error('Aborted');
        e.name = 'AbortError';
        reject(e);
      };
      if (sig?.aborted) { fail(); return; }
      sig?.addEventListener('abort', fail, { once: true });
    });
  }) as typeof fetch;

  const portRef = { value: 0 };
  const server = http.createServer(createApp(portRef));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  portRef.value = addr.port;
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const startRes = await originalFetch(`${base}/api/ai/generate-job`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'giant castle', style: 'blueprint' }),
    });
    assert.equal(startRes.status, 202);
    const { jobId } = await startRes.json() as { jobId: string };

    await new Promise((r) => setTimeout(r, 30));
    const cancelRes = await originalFetch(`${base}/api/ai/gen/${jobId}/cancel`, { method: 'POST' });
    assert.equal(cancelRes.status, 200);
    const cancelled = await cancelRes.json() as { status: string; phase: string };
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.phase, 'cancelled');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sawAbort, true);
  } finally {
    server.close();
    globalThis.fetch = originalFetch;
    clearGeminiModelCache();
    if (hadSettings && prevRaw !== null) fs.writeFileSync(settingsPath, prevRaw, 'utf8');
    else if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  }
});

test('built-in slicer slices 25-part Surfer Unicorn quickly with and without supports', () => {
  const bp = {
    title: 'Surfer Unicorn',
    description: '25-part figurine stress test',
    category: 'figurine' as const,
    autoBase: true,
    parts: [
      { name: 'board', type: 'roundedBox' as const, size: [58, 6, 22] as [number, number, number], radius: 6, position: [0, 3, 0] as [number, number, number] },
      { name: 'stripe', type: 'box' as const, size: [46, 1.5, 2.5] as [number, number, number], position: [0, 6.2, 0] as [number, number, number] },
      { name: 'star', type: 'star' as const, outerRadius: 5, innerRadius: 2.2, depth: 2, position: [20, 6.8, 0] as [number, number, number] },
      { name: 'legFL', type: 'cylinder' as const, radius: 4, height: 18, position: [9, 14, 5] as [number, number, number] },
      { name: 'legFR', type: 'cylinder' as const, radius: 4, height: 18, position: [9, 14, -5] as [number, number, number] },
      { name: 'legBL', type: 'cylinder' as const, radius: 4, height: 18, position: [-9, 14, 5] as [number, number, number] },
      { name: 'legBR', type: 'cylinder' as const, radius: 4, height: 18, position: [-9, 14, -5] as [number, number, number] },
      { name: 'hoof1', type: 'cylinder' as const, radius: 4.8, height: 3, position: [9, 7, 5] as [number, number, number] },
      { name: 'hoof2', type: 'cylinder' as const, radius: 4.8, height: 3, position: [9, 7, -5] as [number, number, number] },
      { name: 'hoof3', type: 'cylinder' as const, radius: 4.8, height: 3, position: [-9, 7, 5] as [number, number, number] },
      { name: 'hoof4', type: 'cylinder' as const, radius: 4.8, height: 3, position: [-9, 7, -5] as [number, number, number] },
      { name: 'torso', type: 'sphere' as const, radius: 14, scale: [1.35, 1.0, 0.95] as [number, number, number], position: [0, 27, 0] as [number, number, number] },
      { name: 'neck', type: 'cylinder' as const, radiusTop: 7, radiusBottom: 9, height: 18, rotation: [0, 0, -15] as [number, number, number], position: [10, 38, 0] as [number, number, number] },
      { name: 'head', type: 'sphere' as const, radius: 11, position: [14, 49, 0] as [number, number, number] },
      { name: 'snout', type: 'sphere' as const, radius: 6.5, position: [22, 46, 0] as [number, number, number] },
      { name: 'horn', type: 'cone' as const, radiusBottom: 3, height: 18, rotation: [0, 0, -20] as [number, number, number], position: [18, 64, 0] as [number, number, number] },
      { name: 'earL', type: 'cone' as const, radiusBottom: 3, height: 9, position: [10, 60, 5] as [number, number, number] },
      { name: 'earR', type: 'cone' as const, radiusBottom: 3, height: 9, position: [10, 60, -5] as [number, number, number] },
      { name: 'glassL', type: 'roundedBox' as const, size: [5, 5, 6] as [number, number, number], radius: 1, position: [21, 51, 4.5] as [number, number, number] },
      { name: 'glassR', type: 'roundedBox' as const, size: [5, 5, 6] as [number, number, number], radius: 1, position: [21, 51, -4.5] as [number, number, number] },
      { name: 'mane1', type: 'sphere' as const, radius: 5.5, position: [5, 56, 0] as [number, number, number] },
      { name: 'mane2', type: 'sphere' as const, radius: 5.5, position: [3, 47, 0] as [number, number, number] },
      { name: 'mane3', type: 'sphere' as const, radius: 5, position: [1, 39, 0] as [number, number, number] },
      { name: 'tail1', type: 'sphere' as const, radius: 6, position: [-16, 30, 0] as [number, number, number] },
      { name: 'tail2', type: 'sphere' as const, radius: 5, position: [-21, 26, 0] as [number, number, number] },
    ],
  };

  const geo = compileBlueprintToGeometry(bp);
  const stl = Buffer.from(geometryToBinaryStl(geo));
  geo.dispose();
  const mesh = transformMesh(parseModelBuffer(stl, 'surfer_unicorn.stl'), { centerBed: true });

  const t0 = Date.now();
  const noSup = sliceWithBuiltin(mesh, createSliceSettings('balanced', 'PLA', { supports: false, brim: true }), { machineType: 'ENTINA TINA2Plus' });
  const dtNoSup = Date.now() - t0;
  assert.ok(dtNoSup < 5000, `supports=false took too long: ${dtNoSup}ms`);
  assert.ok(noSup.layerCount >= 300, `Expected >= 300 layers, got ${noSup.layerCount}`);
  assert.ok(noSup.preview.layers.length > 0);
  assert.ok(noSup.gcode.includes(';MachineType:ENTINA TINA2Plus'));
  assert.ok(noSup.preview.layers[0].brim.length > 0);

  const t1 = Date.now();
  const withSup = sliceWithBuiltin(mesh, createSliceSettings('balanced', 'PLA', { supports: true, brim: true }), { machineType: 'ENTINA TINA2Plus' });
  const dtWithSup = Date.now() - t1;
  assert.ok(dtWithSup < 5000, `supports=true took too long: ${dtWithSup}ms`);
  assert.ok(withSup.layerCount >= 300);
  assert.ok(withSup.gcode.includes(';TYPE:SUPPORT'), 'Expected ;TYPE:SUPPORT in G-code');
  assert.ok(withSup.preview.layers.some((l) => l.support.length > 0), 'Expected support segments in preview');
});

test('sanitizeTinaFilename strips .stl and .obj extensions before building .gcode name', () => {
  assert.equal(sanitizeTinaFilename('test_cube.stl'), 'test_cube.gcode');
  assert.equal(sanitizeTinaFilename('My Model.OBJ'), 'my_model.gcode');
  assert.equal(sanitizeTinaFilename('unicorn.GCO'), 'unicorn.gcode');
});

test('uploadGcodeToWifiPrinter sends Wiibuilder Title-Case headers, explicit Content-Length, no chunked encoding, and tolerates post-2xx close', async () => {
  let rawRequest = '';
  let statusHitsDuringUpload = 0;
  let uploadResultPromise: Promise<{ ok: boolean; message: string }> | null = null;
  let sawUploadStarted: (() => void) | null = null;
  const uploadStarted = new Promise<void>((resolve) => { sawUploadStarted = resolve; });

  const srv = net.createServer((sock) => {
    let data = Buffer.alloc(0);
    let headersParsed = false;
    let expectedTotal = 0;
    let isStatusPoll = false;

    sock.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      const text = data.toString('latin1');
      if (!headersParsed) {
        const sep = text.indexOf('\r\n\r\n');
        if (sep === -1) return;
        headersParsed = true;
        const head = text.slice(0, sep);
        if (head.startsWith('GET /api/printer ')) {
          isStatusPoll = true;
          statusHitsDuringUpload += 1;
          sock.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}');
          return;
        }
        rawRequest = head;
        const clMatch = head.match(/^Content-Length:\s*(\d+)\r?$/im);
        const bodyLen = clMatch ? Number(clMatch[1]) : 0;
        expectedTotal = sep + 4 + bodyLen;
        sawUploadStarted?.();
      }
      if (!isStatusPoll && data.length >= expectedTotal) {
        rawRequest = data.toString('utf8');
        // Delay briefly so concurrent status poll check runs while upload is active
        setTimeout(() => {
          const respBody = '{"done":"true"}';
          sock.write(
            'HTTP/1.1 201 CREATED\r\n' +
            'Content-Type: application/json;charset=utf-8\r\n' +
            `Content-Length: ${Buffer.byteLength(respBody)}\r\n\r\n` +
            respBody,
          );
          sock.destroy();
        }, 40);
      }
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address();
  assert.ok(addr && typeof addr !== 'string');

  try {
    const gcode = Buffer.from(';FLAVOR:Marlin\nG28\nG1 X10 Y10 F1200\n', 'utf8');
    uploadResultPromise = uploadGcodeToWifiPrinter('127.0.0.1', addr.port, undefined, 'cube.gcode', gcode, true);
    await uploadStarted;

    const midUploadStatus = await getWifiPrinterStatus('127.0.0.1', addr.port);
    assert.equal(statusHitsDuringUpload, 0, 'Expected status poll to skip opening sockets during active upload');
    assert.equal(midUploadStatus.message, 'Uploading G-code to Tina 2 Plus v3…');

    const res = await uploadResultPromise;
    assert.equal(res.ok, true);
    assert.ok(res.message.includes('cube.gcode'));

    const headerPart = rawRequest.split('\r\n\r\n')[0];
    assert.ok(headerPart.startsWith('POST /api/files/local HTTP/1.1\r\n'), headerPart);
    assert.ok(headerPart.includes(`\r\nHost: 127.0.0.1:${addr.port}\r\n`), headerPart);
    assert.ok(headerPart.includes('\r\nX-Api-Key: 097EBEDA13A1402BB2D07505874E6414\r\n'), headerPart);
    assert.match(headerPart, /\r\nContent-Type: multipart\/form-data; boundary=----WebKitFormBoundary[0-9a-f]+\r\n/);
    assert.match(headerPart, /\r\nContent-Length: \d+\r\n/);
    assert.ok(headerPart.includes('\r\nConnection: close'), headerPart);
    assert.ok(!/transfer-encoding:\s*chunked/i.test(headerPart), `Unexpected chunked encoding:\n${headerPart}`);

    assert.ok(rawRequest.includes('Content-Disposition: form-data; name="file"; filename="cube.gcode"'));
    assert.ok(rawRequest.includes('Content-Type: application/octet-stream'));
    assert.ok(rawRequest.includes(';FLAVOR:Marlin\nG28\nG1 X10 Y10 F1200\n'));
    assert.ok(rawRequest.includes('name="select"\r\n\r\ntrue'));
    assert.ok(rawRequest.includes('name="print"\r\n\r\ntrue'));
  } finally {
    srv.close();
  }
});

test('uploadGcodeToWifiPrinter surfaces HTTP 409 status, body, and hint on failure', async () => {
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const body = '{"error":"SD card busy"}';
      res.writeHead(409, 'Conflict', { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address();
  assert.ok(addr && typeof addr !== 'string');

  try {
    await assert.rejects(
      () => uploadGcodeToWifiPrinter('127.0.0.1', addr.port, 'CUSTOM_KEY', 'benchy.gcode', Buffer.from('G28\n'), true),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(msg.includes('HTTP 409 Conflict'), msg);
        assert.ok(msg.includes('SD card busy'), msg);
        assert.ok(msg.includes('main LCD screen'), msg);
        return true;
      },
    );
  } finally {
    srv.close();
  }
});

test('isLanAddress enforces strict IPv4, RFC1918 ranges, and skips virtual/VPN interfaces', () => {
  assert.equal(isLanAddress('enP2p1s0', '192.168.4.25'), true);
  assert.equal(isLanAddress('wlP1p1s0', '192.168.4.120'), true);
  assert.equal(isLanAddress('eth0', '10.0.0.5'), true);
  assert.equal(isLanAddress('eth0', '172.16.0.1'), true);
  assert.equal(isLanAddress('eth0', '172.31.255.254'), true);

  // Blocked interfaces and non-RFC1918 ranges
  assert.equal(isLanAddress('tailscale0', '100.119.214.44'), false);
  assert.equal(isLanAddress('eth0', '100.64.0.1'), false);
  assert.equal(isLanAddress('l4tbr0', '192.168.55.1'), false);
  assert.equal(isLanAddress('docker0', '172.17.0.1'), false);
  assert.equal(isLanAddress('eth0', '172.15.0.1'), false);
  assert.equal(isLanAddress('eth0', '172.32.0.1'), false);
  assert.equal(isLanAddress('eth0', '8.8.8.8'), false);

  // Strict IPv4 validation
  assert.equal(isLanAddress('eth0', '10'), false);
  assert.equal(isLanAddress('eth0', '192.168'), false);
  assert.equal(isLanAddress('eth0', '192.168.1.999'), false);
  assert.equal(isLanAddress('eth0', '10.0.0.1.2'), false);
  assert.equal(isLanAddress('eth0', '192.168.04.1'), false);
  assert.equal(isLanAddress('eth0', 'fe80::1'), false);
  assert.equal(isLanAddress('eth0', '::ffff:192.168.4.25'), false);
});

test('parsePrinterSubnets and getLocalSubnets validate, normalize, expand /22-/24, deduplicate, and never fall back on invalid override', () => {
  assert.deepEqual(
    parsePrinterSubnets('192.168.4, 192.168.4., 192.168.4.*, 192.168.4.0/24'),
    ['192.168.4'],
  );
  assert.deepEqual(
    parsePrinterSubnets('192.168.4.0/22'),
    ['192.168.4', '192.168.5', '192.168.6', '192.168.7'],
  );
  assert.deepEqual(
    parsePrinterSubnets('10.0.2.0/23, 172.16.0.*'),
    ['10.0.2', '10.0.3', '172.16.0'],
  );

  // Cap at 4 unique /24 subnets for explicit overrides
  assert.deepEqual(
    parsePrinterSubnets('192.168.1,192.168.2,192.168.3,192.168.4,192.168.5'),
    ['192.168.1', '192.168.2', '192.168.3', '192.168.4'],
  );

  // Reject Tailscale/CGNAT, public, unaligned CIDRs, out-of-range prefixes, garbage
  assert.deepEqual(
    parsePrinterSubnets('100.64.0.0/24, 100.119.214, 8.8.8, 192.168.4.25/22, 192.168.5.0/22, 192.168.5.0/23, 192.168.4.1/24, 192.168.0.0/21, 192.168.4.0/25, bogus'),
    [],
  );

  // Invalid override must scan nothing rather than falling back to auto-discovery
  const prev = process.env.PRINTER_SUBNETS;
  try {
    process.env.PRINTER_SUBNETS = '100.64.0.0/24,not-a-subnet';
    assert.deepEqual(getLocalSubnets(), []);
    process.env.PRINTER_SUBNETS = '   ';
    assert.deepEqual(getLocalSubnets(), []);
  } finally {
    if (prev === undefined) delete process.env.PRINTER_SUBNETS;
    else process.env.PRINTER_SUBNETS = prev;
  }
});

test('parseHosts rejects empty/whitespace/comma-only HOST and deduplicates valid hosts', () => {
  assert.deepEqual(parseHosts(undefined), ['0.0.0.0']);
  assert.deepEqual(parseHosts('127.0.0.1, 192.168.4.25, 127.0.0.1, 192.168.4.120'), [
    '127.0.0.1',
    '192.168.4.25',
    '192.168.4.120',
  ]);
  assert.throws(() => parseHosts(''), /no valid addresses/i);
  assert.throws(() => parseHosts('   '), /no valid addresses/i);
  assert.throws(() => parseHosts(',,, ,'), /no valid addresses/i);
});

test('bindHosts retries EADDRNOTAVAIL, exits if all initial binds fail, and /api/network/info only advertises bound hosts', async () => {
  // 1) All initial binds fail -> calls onAllInitialFailed
  let fatalCalls = 0;
  const app1 = createApp({ value: 0 }, new Set<string>());
  const makeFakeServer = (shouldFail: boolean, code = 'EADDRNOTAVAIL', port = 4321) => {
    const emitter = new EventEmitter() as unknown as http.Server;
    (emitter as unknown as { address: () => { port: number }; close: () => void }).address = () => ({ port });
    (emitter as unknown as { close: () => void }).close = () => { emitter.emit('close'); };
    queueMicrotask(() => {
      if (shouldFail) {
        const err = new Error(`listen ${code}`) as NodeJS.ErrnoException;
        err.code = code;
        emitter.emit('error', err);
      } else {
        emitter.emit('listening');
      }
    });
    return emitter;
  };

  const r1 = bindHosts(app1, { value: 4321 }, ['192.0.2.1', '192.0.2.2'], new Set(), {
    retryDelayMs: 15,
    onAllInitialFailed: () => { fatalCalls += 1; },
    listenFn: (_port, _host, cb) => {
      const s = makeFakeServer(true);
      s.once('listening', cb);
      return s;
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  r1.closeAll();
  assert.equal(fatalCalls, 1);

  // 2) Loopback succeeds + LAN host initially EADDRNOTAVAIL -> stays alive, retries, then binds
  let lanAttempts = 0;
  let fatalCalls2 = 0;
  const bound2 = new Set<string>();
  const portRef2 = { value: 4321 };
  const app2 = createApp(portRef2, bound2);
  const r2 = bindHosts(app2, portRef2, ['127.0.0.1', '192.168.4.25'], bound2, {
    retryDelayMs: 20,
    onAllInitialFailed: () => { fatalCalls2 += 1; },
    listenFn: (_port, host, cb) => {
      const fail = host === '192.168.4.25' && ++lanAttempts < 3;
      const s = makeFakeServer(fail, 'EADDRNOTAVAIL', 4321);
      s.once('listening', cb);
      return s;
    },
  });
  try {
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fatalCalls2, 0);
    assert.equal(bound2.has('127.0.0.1'), true);
    assert.equal(bound2.has('192.168.4.25'), false);

    // Wait for retries to succeed on attempt 3
    for (let i = 0; i < 20 && !bound2.has('192.168.4.25'); i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(bound2.has('192.168.4.25'), true);
    assert.equal(lanAttempts, 3);
  } finally {
    r2.closeAll();
  }

  // 3) getLanUrls & /api/network/info filter by boundHosts (preserving wildcard default)
  const localOnly = new Set<string>(['127.0.0.1']);
  assert.deepEqual(getLanUrls(3000, localOnly), ['http://localhost:3000']);
  assert.deepEqual(getLanUrls(3000, new Set(['0.0.0.0'])), getLanUrls(3000));

  const realLanIps = Object.entries(os.networkInterfaces())
    .flatMap(([name, list]) => (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal && isLanAddress(name, i.address)).map((i) => i.address));
  if (realLanIps.length > 0) {
    assert.deepEqual(getLanUrls(3000, new Set(['127.0.0.1', realLanIps[0]])), [`http://${realLanIps[0]}:3000`]);
  }

  const portRef3 = { value: 0 };
  const bound3 = new Set<string>(['127.0.0.1']);
  const srv3 = http.createServer(createApp(portRef3, bound3));
  await new Promise<void>((resolve) => srv3.listen(0, '127.0.0.1', () => resolve()));
  const addr3 = srv3.address();
  assert.ok(addr3 && typeof addr3 !== 'string');
  portRef3.value = addr3.port;
  try {
    const info = await (await fetch(`http://127.0.0.1:${addr3.port}/api/network/info`)).json() as { urls: string[]; primaryUrl: string };
    assert.deepEqual(info.urls, [`http://localhost:${addr3.port}`]);
    assert.equal(info.primaryUrl, `http://localhost:${addr3.port}`);
  } finally {
    srv3.close();
  }
});

test('bindHosts default Node/Express listener handles real EADDRNOTAVAIL without false success logs and exits when all initial hosts fail', async () => {
  const waitUntil = async (predicate: () => boolean, timeoutMs = 1500) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 15));
    }
    return predicate();
  };

  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const logs: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };

  // 1) Real Node/Express default listen path (no listenFn mock) with localhost + RFC 5737 unavailable IP
  const portRef = { value: 0 };
  const boundHosts = new Set<string>();
  let fatalCalls = 0;
  const app = createApp(portRef, boundHosts);
  const handle = bindHosts(app, portRef, ['127.0.0.1', '192.0.2.1'], boundHosts, {
    retryDelayMs: 30,
    onAllInitialFailed: () => { fatalCalls += 1; },
  });

  try {
    const settled = await waitUntil(
      () => boundHosts.has('127.0.0.1') && logs.some((line) => line.includes('iPad / Wi-Fi:')),
      1500,
    );
    assert.equal(settled, true, 'Timed out waiting for initial bind settlement');
    assert.equal(fatalCalls, 0);
    assert.ok(portRef.value > 0 && portRef.value !== 3000, `Expected non-3000 ephemeral port, got ${portRef.value}`);

    // Only the actually bound address may be tracked or logged as listening
    assert.equal(boundHosts.has('127.0.0.1'), true);
    assert.equal(boundHosts.has('192.0.2.1'), false, 'Unavailable address must not be added to boundHosts');
    assert.equal(handle.servers.length, 1, 'Failed server must not be pushed to servers');

    assert.ok(
      logs.some((line) => line.includes(`listening on http://127.0.0.1:${portRef.value}`)),
      `Expected listening log for 127.0.0.1:\n${logs.join('\n')}`,
    );
    assert.equal(
      logs.some((line) => line.includes('listening on http://192.0.2.1:')),
      false,
      `Must not claim listening success for unavailable 192.0.2.1:\n${logs.join('\n')}`,
    );
    assert.ok(
      errors.some((line) => line.includes('Could not listen on 192.0.2.1:') && line.includes('EADDRNOTAVAIL')),
      `Expected initial EADDRNOTAVAIL error log:\n${errors.join('\n')}`,
    );
    assert.equal(
      errors.some((line) => line.includes('Server error on 192.0.2.1:')),
      false,
      `Unexpected post-bind server error for failed initial bind:\n${errors.join('\n')}`,
    );
    assert.ok(
      warnings.some((line) => line.includes(`Will retry 192.0.2.1:${portRef.value}`)),
      `Expected retry warning for 192.0.2.1:\n${warnings.join('\n')}`,
    );
    assert.ok(
      logs.some((line) => line.includes(`iPad / Wi-Fi: http://localhost:${portRef.value}`)),
      `Expected localhost-only advertised URL:\n${logs.join('\n')}`,
    );

    const health = await (await fetch(`http://127.0.0.1:${portRef.value}/api/health`)).json() as { ok: boolean };
    assert.equal(health.ok, true);
    const info = await (await fetch(`http://127.0.0.1:${portRef.value}/api/network/info`)).json() as {
      urls: string[];
      primaryUrl: string;
      qrDataUrl: string;
    };
    assert.deepEqual(info.urls, [`http://localhost:${portRef.value}`]);
    assert.equal(info.primaryUrl, `http://localhost:${portRef.value}`);
    assert.ok(info.qrDataUrl.startsWith('data:image/png;base64,'));

    // Let several retry cycles fail with EADDRNOTAVAIL and ensure state stays clean
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(boundHosts.has('192.0.2.1'), false);
    assert.equal(handle.servers.length, 1);
    assert.equal(errors.some((line) => line.includes('Stopped retrying 192.0.2.1:')), false);

    handle.closeAll();
    const closedCleanly = await waitUntil(() => boundHosts.size === 0 && handle.servers.length === 0, 1000);
    assert.equal(closedCleanly, true, 'Expected closeAll() to close bound servers and clear boundHosts');

    // 2) All initial binds fail through default Node/Express listener -> calls onAllInitialFailed
    logs.length = 0;
    warnings.length = 0;
    errors.length = 0;
    let allFailedCalls = 0;
    const boundAllFail = new Set<string>();
    const allFailHandle = bindHosts(createApp({ value: 0 }, boundAllFail), { value: 0 }, ['192.0.2.1'], boundAllFail, {
      retryDelayMs: 30,
      onAllInitialFailed: () => { allFailedCalls += 1; },
    });
    try {
      const fired = await waitUntil(() => allFailedCalls === 1, 1000);
      assert.equal(fired, true, 'Expected onAllInitialFailed to fire when all initial addresses fail');
      assert.equal(boundAllFail.size, 0);
      assert.equal(allFailHandle.servers.length, 0);
      assert.equal(logs.some((line) => line.includes('listening on')), false);
    } finally {
      allFailHandle.closeAll();
    }
  } finally {
    handle.closeAll();
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }
});

test('bindHosts default Node/Express listener recovers staggered addresses, updates /api/network/info and QR only when bound, and stops retries on closeAll', async () => {
  const waitUntil = async (predicate: () => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 15));
    }
    return predicate();
  };

  const origListen = net.Server.prototype.listen;
  const origNetworkInterfaces = os.networkInterfaces;
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;

  const logs: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };

  const hostA = '192.168.99.25';
  const hostB = '192.168.99.120';
  const hostNever = '192.168.99.200';
  const attempts: Record<string, number> = { [hostA]: 0, [hostB]: 0, [hostNever]: 0 };
  let allowA = false;
  let allowB = false;

  // Keep bindHosts on its real default Node/Express listener (no listenFn mock), only redirecting
  // synthetic test LAN IPs to an unavailable address (real OS EADDRNOTAVAIL) until toggled available
  // on distinct loopback addresses (real OS TCP bind, non-3000 ephemeral port).
  net.Server.prototype.listen = function (...args: unknown[]) {
    const mapped = [...args];
    const rewriteHost = (host: string): string => {
      if (host === hostA) {
        attempts[hostA] += 1;
        return allowA ? '127.0.0.2' : '192.0.2.1';
      }
      if (host === hostB) {
        attempts[hostB] += 1;
        return allowB ? '127.0.0.3' : '192.0.2.1';
      }
      if (host === hostNever) {
        attempts[hostNever] += 1;
        return '192.0.2.1';
      }
      return host;
    };
    if (typeof mapped[0] === 'object' && mapped[0] !== null && 'host' in mapped[0]) {
      const optsObj = mapped[0] as { host?: string };
      if (typeof optsObj.host === 'string') {
        mapped[0] = { ...optsObj, host: rewriteHost(optsObj.host) };
      }
    } else if (typeof mapped[1] === 'string') {
      mapped[1] = rewriteHost(mapped[1]);
    }
    return origListen.apply(this, mapped as Parameters<typeof origListen>);
  } as typeof net.Server.prototype.listen;

  os.networkInterfaces = (() => ({
    lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' }],
    en0: [{ address: hostA, netmask: '255.255.255.0', family: 'IPv4', mac: '00:11:22:33:44:55', internal: false, cidr: `${hostA}/24` }],
    wlan0: [{ address: hostB, netmask: '255.255.255.0', family: 'IPv4', mac: '00:11:22:33:44:66', internal: false, cidr: `${hostB}/24` }],
    eth2: [{ address: hostNever, netmask: '255.255.255.0', family: 'IPv4', mac: '00:11:22:33:44:77', internal: false, cidr: `${hostNever}/24` }],
    tailscale0: [{ address: '100.100.1.1', netmask: '255.255.255.255', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '100.100.1.1/32' }],
  })) as unknown as typeof os.networkInterfaces;

  const portRef = { value: 0 };
  const boundHosts = new Set<string>();
  let fatalCalls = 0;
  const app = createApp(portRef, boundHosts);
  const handle = bindHosts(app, portRef, ['127.0.0.1', hostA, hostB, hostNever], boundHosts, {
    retryDelayMs: 25,
    onAllInitialFailed: () => { fatalCalls += 1; },
  });

  try {
    // Wait for initial settlement AND at least one repeated retry failure per unavailable host
    const retried = await waitUntil(
      () => boundHosts.has('127.0.0.1') && attempts[hostA] >= 2 && attempts[hostB] >= 2 && attempts[hostNever] >= 2,
      2000,
    );
    assert.equal(retried, true, `Expected retries to run (attempts=${JSON.stringify(attempts)})`);
    assert.equal(fatalCalls, 0);
    assert.ok(portRef.value > 0 && portRef.value !== 3000);

    // Before recovery: only 127.0.0.1 is bound; /api/network/info must NOT advertise unbound LAN or Tailscale IPs
    assert.deepEqual([...boundHosts], ['127.0.0.1']);
    assert.equal(logs.some((line) => line.includes(`listening on http://${hostA}:`)), false);
    assert.equal(logs.some((line) => line.includes(`listening on http://${hostB}:`)), false);
    assert.ok(warnings.some((line) => line.includes(`Will retry ${hostA}:${portRef.value}`)));
    assert.ok(warnings.some((line) => line.includes(`Will retry ${hostB}:${portRef.value}`)));

    const infoInitial = await (await fetch(`http://127.0.0.1:${portRef.value}/api/network/info`)).json() as {
      urls: string[];
      primaryUrl: string;
      qrDataUrl: string;
    };
    assert.deepEqual(infoInitial.urls, [`http://localhost:${portRef.value}`]);
    assert.equal(infoInitial.primaryUrl, `http://localhost:${portRef.value}`);

    // Stage 1: first LAN address becomes available while second is still failing
    allowA = true;
    const boundA = await waitUntil(() => boundHosts.has(hostA), 2000);
    assert.equal(boundA, true, `Timed out waiting for ${hostA} to recover`);
    assert.equal(boundHosts.has(hostB), false);
    assert.equal(boundHosts.has(hostNever), false);

    // Verify real Express HTTP response on recovered socket (127.0.0.2)
    const healthA = await (await fetch(`http://127.0.0.2:${portRef.value}/api/health`)).json() as { ok: boolean };
    assert.equal(healthA.ok, true);

    const infoAfterA = await (await fetch(`http://127.0.0.1:${portRef.value}/api/network/info`)).json() as {
      urls: string[];
      primaryUrl: string;
      qrDataUrl: string;
    };
    assert.deepEqual(infoAfterA.urls, [`http://${hostA}:${portRef.value}`]);
    assert.equal(infoAfterA.primaryUrl, `http://${hostA}:${portRef.value}`);
    assert.notEqual(infoAfterA.qrDataUrl, infoInitial.qrDataUrl, 'QR code should update once LAN address binds');
    assert.ok(logs.some((line) => line.includes(`listening on http://${hostA}:${portRef.value}`)));
    assert.ok(logs.some((line) => line.includes(`iPad / Wi-Fi: http://${hostA}:${portRef.value}`)));

    // Confirm second address kept retrying while first was already bound
    const attemptsBBefore = attempts[hostB];
    const bStillRetrying = await waitUntil(() => attempts[hostB] > attemptsBBefore, 1000);
    assert.equal(bStillRetrying, true, `Expected ${hostB} to keep retrying independently after ${hostA} bound`);

    // Stage 2: second LAN address becomes available later
    allowB = true;
    const boundB = await waitUntil(() => boundHosts.has(hostB), 2000);
    assert.equal(boundB, true, `Timed out waiting for ${hostB} to recover`);
    assert.equal(boundHosts.has(hostNever), false);

    const healthB = await (await fetch(`http://127.0.0.3:${portRef.value}/api/health`)).json() as { ok: boolean };
    assert.equal(healthB.ok, true);

    const infoAfterB = await (await fetch(`http://127.0.0.1:${portRef.value}/api/network/info`)).json() as {
      urls: string[];
      primaryUrl: string;
      qrDataUrl: string;
    };
    assert.deepEqual(infoAfterB.urls, [`http://${hostA}:${portRef.value}`, `http://${hostB}:${portRef.value}`]);
    assert.equal(infoAfterB.primaryUrl, `http://${hostA}:${portRef.value}`);
    assert.equal(infoAfterB.urls.some((u) => u.includes('100.100.1.1') || u.includes(hostNever)), false);
    assert.ok(logs.some((line) => line.includes(`listening on http://${hostB}:${portRef.value}`)));
    assert.ok(logs.some((line) => line.includes(`iPad / Wi-Fi: http://${hostA}:${portRef.value}, http://${hostB}:${portRef.value}`)));

    // Shutdown/cleanup: closeAll closes all bound servers and stops retrying hostNever
    handle.closeAll();
    const attemptsNeverAtClose = attempts[hostNever];
    const allClosed = await waitUntil(() => boundHosts.size === 0 && handle.servers.length === 0, 1000);
    assert.equal(allClosed, true, 'Expected all servers to close cleanly');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(attempts[hostNever], attemptsNeverAtClose, 'Retries must stop after closeAll()');
  } finally {
    handle.closeAll();
    net.Server.prototype.listen = origListen;
    os.networkInterfaces = origNetworkInterfaces;
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }
});

test('espHttpRequest hardDeadline enforces wall-clock timeout even when partial 200 data trickles in', async () => {
  const activeTimers: Array<ReturnType<typeof setInterval>> = [];
  const sockets: net.Socket[] = [];
  const srv = net.createServer((sock) => {
    sockets.push(sock);
    sock.once('data', () => {
      sock.write('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"api":"0.1"');
      const iv = setInterval(() => {
        if (!sock.destroyed) sock.write(' ');
      }, 30);
      activeTimers.push(iv);
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address();
  assert.ok(addr && typeof addr !== 'string');

  try {
    const t0 = Date.now();
    await assert.rejects(
      () => espHttpRequest({
        hostname: '127.0.0.1',
        port: addr.port,
        path: '/api/version',
        timeoutMs: 120,
        hardDeadline: true,
      }),
      /timed out/i,
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed >= 100 && elapsed < 1000, `Expected ~120ms hard timeout, got ${elapsed}ms`);
  } finally {
    for (const iv of activeTimers) clearInterval(iv);
    for (const s of sockets) s.destroy();
    srv.close();
  }
});

test('Clipper2 sanitizer drops degenerate horizontal polygons (captured production hang case) and slices razor-thin geometry safely', () => {
  // Exact 3-vertex horizontal cycle captured from the live hung Node process
  const capturedCycle = [
    new Point64(12854, 51798),
    new Point64(12855, 51798),
    new Point64(12855, 51798),
  ];
  // 3 distinct points sharing the same Y coordinate (minY === maxY)
  const horizontalLine = [
    new Point64(12854, 51798),
    new Point64(12855, 51798),
    new Point64(12856, 51798),
  ];
  // Vertical zero-area sliver (minX === maxX)
  const verticalLine = [
    new Point64(10000, 20000),
    new Point64(10000, 25000),
    new Point64(10000, 30000),
  ];
  // Non-finite corrupted polygon
  const nanPoly = [
    new Point64(NaN, 1000),
    new Point64(2000, 1000),
    new Point64(2000, 2000),
  ];
  // Valid 10mm x 10mm square
  const validSquare = [
    new Point64(10000, 10000),
    new Point64(20000, 10000),
    new Point64(20000, 20000),
    new Point64(10000, 20000),
  ];
  // Valid 4mm x 4mm hole inside square
  const innerSquare = [
    new Point64(13000, 13000),
    new Point64(17000, 13000),
    new Point64(17000, 17000),
    new Point64(13000, 17000),
  ];

  assert.equal(sanitizePath64(capturedCycle), null);
  assert.equal(sanitizePath64(horizontalLine), null);
  assert.equal(sanitizePath64(verticalLine), null);
  assert.equal(sanitizePath64(nanPoly), null);
  assert.equal(sanitizePaths64([capturedCycle, horizontalLine, verticalLine, nanPoly, validSquare]).length, 1);

  // Passing the exact captured cycle directly into safeDifference / safeIntersect / safeUnion must return immediately
  const t0 = Date.now();
  const diff1 = safeDifference([capturedCycle, validSquare], [capturedCycle, innerSquare], FillRule.NonZero);
  const diff2 = safeDifference([validSquare], [horizontalLine], FillRule.NonZero);
  const inter = safeIntersect([capturedCycle, validSquare], [horizontalLine, innerSquare], FillRule.NonZero);
  const uni = safeUnion([capturedCycle, horizontalLine], [verticalLine], FillRule.NonZero);
  assert.ok(Date.now() - t0 < 500, 'Safe Clipper2 operations should finish immediately');
  assert.ok(diff1.length >= 1, 'Expected valid difference polygon to be preserved');
  assert.equal(diff2.length, 1, 'Subtracting only degenerate clip should return valid subject');
  assert.equal(inter.length, 1, 'Expected valid intersection polygon to be preserved');
  assert.deepEqual(uni, []);

  // Full slice test with razor-thin stepped ledges + degenerate zero-area triangles that stress top/bottom skin Difference
  const baseGeo = new THREE.BoxGeometry(20, 4, 20);
  baseGeo.translate(0, 2, 0);
  const sliverGeo = new THREE.BoxGeometry(20, 4, 0.85);
  sliverGeo.translate(0, 6, 0);
  const topGeo = new THREE.BoxGeometry(10, 4, 10);
  topGeo.translate(0, 10, 0);

  const b1 = parseModelBuffer(Buffer.from(geometryToBinaryStl(baseGeo)), 'b1.stl');
  const b2 = parseModelBuffer(Buffer.from(geometryToBinaryStl(sliverGeo)), 'b2.stl');
  const b3 = parseModelBuffer(Buffer.from(geometryToBinaryStl(topGeo)), 'b3.stl');
  baseGeo.dispose();
  sliverGeo.dispose();
  topGeo.dispose();

  // Inject degenerate collinear/zero-area triangles directly into the mesh
  const extraDegenerate = new Float32Array([
    12.854, 51.798, 0.2, 12.855, 51.798, 0.2, 12.855, 51.798, 6.0,
    12.854, 51.798, 0.0, 12.855, 51.798, 0.0, 12.855, 51.798, 0.0,
  ]);
  const combined = new Float32Array(b1.positions.length + b2.positions.length + b3.positions.length + extraDegenerate.length);
  let off = 0;
  for (const arr of [b1.positions, b2.positions, b3.positions, extraDegenerate]) {
    combined.set(arr, off);
    off += arr.length;
  }
  const mesh = transformMesh({ positions: combined, triangleCount: combined.length / 9 }, { centerBed: true });
  const tSlice = Date.now();
  const sliced = sliceWithBuiltin(mesh, createSliceSettings('balanced', 'PLA', { supports: false, brim: false }), {
    machineType: 'ENTINA TINA2Plus',
  });
  assert.ok(Date.now() - tSlice < 5000, 'Full slice with degenerate triangles took too long');
  assert.ok(sliced.layerCount >= 50);
  assert.ok(sliced.gcode.includes(';LAYER_COUNT:'));
});

test('Worker isolation kills a hung 100%-CPU worker on timeout (504), keeps /api/health responsive, supports client abort and concurrency limits (429)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alana-hung-worker-'));
  const hungWorkerPath = path.join(tmpDir, 'hung-worker.mjs');
  // Simulate a synchronous infinite loop (exact production failure mode: 100% CPU hang)
  fs.writeFileSync(
    hungWorkerPath,
    `process.once('message', () => { while (true) {} });\n`,
    'utf8',
  );

  const isPidAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  };

  const waitUntilDead = async (pid: number, maxWaitMs = 1500): Promise<boolean> => {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      if (!isPidAlive(pid)) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return !isPidAlive(pid);
  };

  const cubeBase64 = makeCubeStl(15).toString('base64');

  // 1) Timeout kills hung worker & /api/health stays fast while worker is stuck
  let spawnedPid = 0;
  let resolveSpawned: (() => void) | null = null;
  const workerSpawned = new Promise<void>((resolve) => { resolveSpawned = resolve; });

  const portRef1 = { value: 0 };
  const server1 = http.createServer(createApp(portRef1, undefined, {
    sliceOptions: {
      timeoutMs: 300,
      workerPath: hungWorkerPath,
      onWorkerSpawned: (pid) => {
        spawnedPid = pid;
        resolveSpawned?.();
      },
    },
  }));
  await new Promise<void>((resolve) => server1.listen(0, '127.0.0.1', () => resolve()));
  const addr1 = server1.address();
  assert.ok(addr1 && typeof addr1 !== 'string');
  portRef1.value = addr1.port;
  const base1 = `http://127.0.0.1:${addr1.port}`;

  try {
    const slicePromise = fetch(`${base1}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stlBase64: cubeBase64, filename: 'hung_test.stl', settings: createSliceSettings('balanced', 'PLA') }),
    });

    await workerSpawned;
    assert.ok(spawnedPid > 0, 'Expected child worker PID');

    // Main thread must remain completely responsive while the worker spins at 100% CPU
    const healthT0 = Date.now();
    const healthRes = await fetch(`${base1}/api/health`);
    const healthMs = Date.now() - healthT0;
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json() as { ok: boolean };
    assert.equal(healthJson.ok, true);
    assert.ok(healthMs < 150, `/api/health was slow while worker hung: ${healthMs}ms`);

    const sliceRes = await slicePromise;
    assert.equal(sliceRes.status, 504);
    const sliceBody = await sliceRes.json() as { error?: string };
    assert.match(sliceBody.error ?? '', /timed out/i);

    assert.equal(await waitUntilDead(spawnedPid), true, `Hung worker PID ${spawnedPid} was not killed on timeout`);
  } finally {
    server1.close();
  }

  // 2) Client disconnect/abort kills running worker immediately + concurrency limit returns 429
  let abortPid = 0;
  let resolveAbortSpawned: (() => void) | null = null;
  const abortWorkerSpawned = new Promise<void>((resolve) => { resolveAbortSpawned = resolve; });

  const portRef2 = { value: 0 };
  const server2 = http.createServer(createApp(portRef2, undefined, {
    sliceOptions: {
      timeoutMs: 10_000,
      maxConcurrent: 1,
      maxQueue: 0,
      workerPath: hungWorkerPath,
      onWorkerSpawned: (pid) => {
        abortPid = pid;
        resolveAbortSpawned?.();
      },
    },
  }));
  await new Promise<void>((resolve) => server2.listen(0, '127.0.0.1', () => resolve()));
  const addr2 = server2.address();
  assert.ok(addr2 && typeof addr2 !== 'string');
  portRef2.value = addr2.port;
  const base2 = `http://127.0.0.1:${addr2.port}`;

  try {
    const controller = new AbortController();
    const firstReq = fetch(`${base2}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stlBase64: cubeBase64, filename: 'abort_test.stl', settings: createSliceSettings('balanced', 'PLA') }),
      signal: controller.signal,
    }).catch(() => null);

    await abortWorkerSpawned;
    assert.ok(abortPid > 0);

    // Second concurrent request must be rejected cleanly with 429 while slot is occupied
    const busyRes = await fetch(`${base2}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stlBase64: cubeBase64, filename: 'busy_test.stl', settings: createSliceSettings('balanced', 'PLA') }),
    });
    assert.equal(busyRes.status, 429);
    const busyBody = await busyRes.json() as { error?: string };
    assert.match(busyBody.error ?? '', /busy/i);

    // Abort first request and verify worker is killed promptly (well before 10s timeout)
    controller.abort();
    await firstReq;
    assert.equal(await waitUntilDead(abortPid, 1500), true, `Worker PID ${abortPid} was not killed on client abort`);
  } finally {
    server2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Input validation rejects NaN/Infinity meshes, oversized triangle counts (413), and invalid slice settings (400)', async () => {
  // 1) Binary STL containing NaN vertex coordinate
  const nanStl = Buffer.alloc(84 + 50);
  nanStl.writeUInt32LE(1, 80);
  nanStl.writeFloatLE(Number.NaN, 84 + 12);
  nanStl.writeFloatLE(10, 84 + 24);
  nanStl.writeFloatLE(10, 84 + 40);

  assert.throws(
    () => parseModelBuffer(nanStl, 'nan.stl'),
    (err: unknown) => err instanceof ModelValidationError && err.statusCode === 400,
  );

  // 2) Oversized triangle count rejected with 413
  const validCube = makeCubeStl(20); // 12 triangles
  assert.throws(
    () => parseModelBuffer(validCube, 'cube.stl', { maxTriangles: 5 }),
    (err: unknown) => err instanceof ModelValidationError && err.statusCode === 413,
  );

  // 3) sliceWithBuiltin rejects invalid layerHeight (zero / negative / NaN)
  const validMesh = transformMesh(parseModelBuffer(validCube, 'cube.stl'), { centerBed: true });
  for (const badH of [0, -0.2, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => sliceWithBuiltin(validMesh, { ...createSliceSettings('balanced', 'PLA'), layerHeight: badH }, { machineType: 'ENTINA TINA2Plus' }),
      (err: unknown) => err instanceof ModelValidationError && err.statusCode === 400,
    );
  }

  // 4) API endpoints enforce validation and return clean HTTP status codes + JSON { error }
  const portRef = { value: 0 };
  const server = http.createServer(createApp(portRef, undefined, {
    sliceOptions: { maxTriangles: 5 },
  }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  portRef.value = addr.port;
  const base = `http://127.0.0.1:${addr.port}`;

  const prevMaxTris = process.env.MAX_MODEL_TRIANGLES;
  try {
    // /api/slice rejects invalid settings with 400
    const badSettingsRes = await fetch(`${base}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stlBase64: validCube.toString('base64'),
        filename: 'cube.stl',
        settings: { ...createSliceSettings('balanced', 'PLA'), layerHeight: 0 },
      }),
    });
    assert.equal(badSettingsRes.status, 400);
    const badSettingsBody = await badSettingsRes.json() as { error?: string };
    assert.match(badSettingsBody.error ?? '', /layerHeight/i);

    // /api/slice rejects unknown preset with 400
    const badPresetRes = await fetch(`${base}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stlBase64: validCube.toString('base64'),
        filename: 'cube.stl',
        settings: { preset: 'not-a-preset' },
      }),
    });
    assert.equal(badPresetRes.status, 400);

    // /api/slice rejects NaN coordinates with 400
    const nanSliceRes = await fetch(`${base}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stlBase64: nanStl.toString('base64'),
        filename: 'nan.stl',
        settings: createSliceSettings('balanced', 'PLA'),
      }),
    });
    assert.equal(nanSliceRes.status, 400);
    const nanSliceBody = await nanSliceRes.json() as { error?: string };
    assert.match(nanSliceBody.error ?? '', /invalid|non-finite|coordinates/i);

    // /api/slice rejects triangle count above limit with 413
    const tooManyTrisRes = await fetch(`${base}/api/slice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stlBase64: validCube.toString('base64'),
        filename: 'cube.stl',
        settings: createSliceSettings('balanced', 'PLA'),
      }),
    });
    assert.equal(tooManyTrisRes.status, 413);
    const tooManyBody = await tooManyTrisRes.json() as { error?: string };
    assert.match(tooManyBody.error ?? '', /triangles/i);

    // /api/model/inspect rejects NaN STL with 400
    const fdNan = new FormData();
    fdNan.append('file', new Blob([nanStl], { type: 'model/stl' }), 'nan.stl');
    const inspectNanRes = await fetch(`${base}/api/model/inspect`, { method: 'POST', body: fdNan });
    assert.equal(inspectNanRes.status, 400);

    // /api/model/inspect rejects oversized mesh with 413 when MAX_MODEL_TRIANGLES is exceeded
    process.env.MAX_MODEL_TRIANGLES = '100';
    const bigGeo = new THREE.SphereGeometry(15, 16, 16); // > 100 triangles
    const bigStl = Buffer.from(geometryToBinaryStl(bigGeo));
    bigGeo.dispose();
    const fdBig = new FormData();
    fdBig.append('file', new Blob([bigStl], { type: 'model/stl' }), 'big.stl');
    const inspectBigRes = await fetch(`${base}/api/model/inspect`, { method: 'POST', body: fdBig });
    assert.equal(inspectBigRes.status, 413);

    // /api/library also rejects oversized mesh with 413 without modifying library
    const fdLibBig = new FormData();
    fdLibBig.append('file', new Blob([bigStl], { type: 'model/stl' }), 'big.stl');
    const libBigRes = await fetch(`${base}/api/library`, { method: 'POST', body: fdLibBig });
    assert.equal(libBigRes.status, 413);
  } finally {
    if (prevMaxTris === undefined) delete process.env.MAX_MODEL_TRIANGLES;
    else process.env.MAX_MODEL_TRIANGLES = prevMaxTris;
    server.close();
  }
});

