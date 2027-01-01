import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { AiGenerateResponse, AiGenJobStatus, SculptPart, SliceResult, Vec3 } from '../shared/types.js';
import { routeAiStyle } from '../server/dist/shared/aiStyle.js';
import { createSliceSettings } from '../server/dist/shared/presets.js';
import { generateWithAi } from '../server/dist/server/src/ai/llmGenerator.js';
import { composeOfflineBlueprint } from '../server/dist/server/src/ai/offlineComposer.js';
import { compileSculpt } from '../server/dist/server/src/ai/sculpt/compiler.js';
import { prepareField, smin, smax } from '../server/dist/server/src/ai/sculpt/field.js';
import { SCULPT_SYSTEM_PROMPT, SCULPT_JSON_PROMPT } from '../server/dist/server/src/ai/sculpt/prompt.js';
import { sanitizeSculpt } from '../server/dist/server/src/ai/sculpt/schema.js';
import { composeOfflineSculpt } from '../server/dist/server/src/ai/sculpt/templates.js';
import { createApp } from '../server/dist/server/src/index.js';
import { islands, sliceTrianglesAtZ } from '../server/dist/server/src/slicer/sections.js';
import { getMeshBounds, meshToBinaryStl, parseBinaryStl, type ParsedMesh } from '../server/dist/server/src/slicer/stlParser.js';

const origin: Vec3 = [0, 0, 0];
function sphere(radius: number, position: Vec3 = origin): SculptPart {
  return { type: 'sphere', position, radius };
}
function near(actual: number, expected: number, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
}

test('clay schema clamps thin, oversized and malformed tools and requires an additive start', () => {
  assert.equal(sanitizeSculpt({ parts: [null, { type: 'heart' }, { ...sphere(5), op: 'subtract' }, sphere(NaN)] }), null);
  const sculpt = sanitizeSculpt({ autoBase: true, primitives: [
    sphere(0.01), { ...sphere(3), position: [NaN, 0, 0] },
    { type: 'ellipsoid', radii: [-2, 0, 20], position: origin, k: -1 },
    { type: 'torus', position: origin, radius: 1, tube: 0.2, k: 99, mirrorX: 'yes' },
    { type: 'capsule', a: origin, b: [1, 2, 3], radius: -2 },
    { type: 'roundedCone', a: origin, b: [2, 0, 0], r1: 0, r2: 0.4 },
    { type: 'roundedBox', position: origin, size: [0, 2, 3], radius: 8 },
    { type: 'cylinder', position: origin, height: 0, radius: 0.4 },
    { type: 'cone', position: origin, height: 20, radiusBottom: 3, radiusTop: 0 },
    ...Array(90).fill(sphere(5)),
  ] });
  assert.ok(sculpt?.flatBase);
  const p = sculpt.parts;
  assert.equal(p.length, 79, 'first 80 input entries minus the invalid position');
  assert.equal(p[0].op, 'smoothUnion');
  assert.equal(p[0].k, 2.5);
  assert.equal(p[0].radius, 0.7);
  assert.deepEqual(p[1].radii, [0.7, 0.7, 20]);
  assert.equal(p[1].k, 0);
  assert.equal(p[2].k, 18);
  assert.equal(p[2].tube, 1.8);
  assert.ok(p[2].radius > p[2].tube);
  assert.equal(p[2].mirrorX, false);
  assert.equal(p[3].radius, 0.7);
  assert.equal(p[4].r1, 0.7);
  assert.equal(p[4].r2, 0.7);
  assert.equal(p[5].size[0], 1.4);
  assert.equal(p[5].radius, 0.7);
  assert.equal(p[6].height, 1.4);
  assert.equal(p[6].radiusTop, 0.7);
  assert.equal(p[7].radiusTop, 0.7);
});

test('all eight distance fields, cap endpoints, torus hole and XYZ rotations', () => {
  const distance = (p: SculptPart) => prepareField([p]).distance;
  near(distance(sphere(4, [3, 4, 0]))(...origin), 1);
  const ellipsoid = distance({ type: 'ellipsoid', radii: [2, 6, 3], position: [1, 0, 0], rotation: [0, 0, 90] });
  near(ellipsoid(7, 0, 0), 0);
  assert.ok(ellipsoid(1, 3, 0) > 0);
  const capsule = distance({ type: 'capsule', a: [0, -2, 0], b: [0, 6, 0], radius: 2 });
  near(capsule(2, 4, 0), 0);
  near(capsule(0, -3, 0), -1);
  const taper = distance({ type: 'roundedCone', a: origin, b: [0, 0, 10], r1: 3, r2: 1 });
  near(taper(0, 0, -3), 0);
  near(taper(0, 0, 11), 0);
  assert.ok(taper(2, 0, 1) < 0 && taper(2, 0, 9) > 0);
  near(distance({ type: 'roundedCone', a: origin, b: origin, r1: 1, r2: 3 })(0, 3, 0), 0);
  const ring = distance({ type: 'torus', radius: 6, tube: 2, position: origin, rotation: [90, 0, 0] });
  near(ring(0, 0, 0), 4);
  near(ring(0, 0, -6), -2);
  near(ring(6, 2, 0), 0);
  const box = distance({ type: 'roundedBox', size: [6, 8, 10], radius: 1, position: origin });
  near(box(3, 0, 0), 0);
  near(box(3, 4, 5), Math.sqrt(3) - 1);
  const cylinder = distance({ type: 'cylinder', height: 8, radiusBottom: 4, radiusTop: 4, position: origin });
  near(cylinder(4, 0, 0), 0);
  near(cylinder(0, 4, 0), 0);
  assert.ok(cylinder(4, 4, 0) > 0);
  const cone = distance({ type: 'cone', height: 8, radiusBottom: 4, radiusTop: 1, position: origin });
  assert.ok(cone(2, -3, 0) < 0 && cone(2, 3, 0) > 0);
});

test('ordered hard and smooth CSG and true reflected frames for additions and cuts', () => {
  near(smin(1, 1, 4), 0);
  near(smax(1, 1, 4), 2);
  near(smin(1, 2, 0), 1);
  near(smax(1, 1, 0), 1);
  const a = sphere(5, [-5, 0, 0]), b = sphere(5, [5, 0, 0]);
  for (const [op, expected] of [['union', 0], ['smoothUnion', -1], ['subtract', 0], ['smoothSubtract', 1], ['intersect', 0]] as const) {
    near(prepareField([a, { ...b, op, k: 4 }]).distance(...origin), expected);
  }
  assert.ok(prepareField([a, { ...b, op: 'intersect' }]).distance(-5, 0, 0) > 0);
  assert.ok(prepareField([sphere(10), { ...b, op: 'subtract' }]).distance(5, 0, 0) > 0);
  const mirrored = prepareField([
    sphere(5),
    { type: 'ellipsoid', position: [4, 3, 0], rotation: [10, 40, -30], radii: [2, 7, 3], mirrorX: true },
    { type: 'capsule', a: [3, 2, 1], b: [5, 4, 2], radius: 1.7, mirrorX: true, op: 'smoothSubtract' },
  ]);
  for (let x = 0; x < 8; x += 0.4) for (let y = -2; y < 12; y += 0.3) {
    near(mirrored.distance(x, y, 1.5), mirrored.distance(-x, y, 1.5));
  }
  assert.ok(mirrored.distance(-4, 3, 1.5) > 0);
});

test('narrow-band blocks agree with unculled samples, including cuts and the bed plane', () => {
  const field = prepareField(composeOfflineSculpt('horse keyring').parts);
  let culled = 0, sampled = 0;
  for (let x = -16; x <= 16; x += 4) for (let y = 0; y <= 72; y += 4) for (let z = -40; z <= 40; z += 4) {
    const block = field.block(x, y, z, Math.sqrt(12), 0);
    if (block) sampled++;
    else culled++;
    const inside = Math.max(-y, field.distance(x, y, z)) < 0;
    for (const a of [x - 2, x + 2]) for (const b of [y - 2, y + 2]) for (const c of [z - 2, z + 2]) {
      const full = Math.max(-b, field.distance(a, b, c));
      if (block) near(block(a, b, c), full);
      else assert.equal(full < 0, inside);
    }
  }
  assert.ok(culled > sampled && sampled > 100);
});

// Verify the serialized triangle soup independently of the compiler's index buffers.
function checkPrintable(mesh: ParsedMesh) {
  const { positions: p, triangleCount } = mesh;
  assert.ok(triangleCount > 0 && triangleCount < 500_000);
  const b = getMeshBounds(mesh);
  near(b.minZ, 0);
  near(b.minX + b.maxX, 100, 1e-5);
  near(b.minY + b.maxY, 110, 1e-5);
  assert.ok(b.sizeX <= 96 && b.sizeY <= 106 && b.sizeZ <= 96);
  const ids = new Map<string, number>();
  const parent: number[] = [];
  const edges = new Map<number, number>();
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  let baseArea = 0, volume6 = 0;
  for (let i = 0; i < p.length; i += 9) {
    const tri: number[] = [];
    for (let j = i; j < i + 9; j += 3) {
      const key = p[j] + ',' + p[j + 1] + ',' + p[j + 2];
      let index = ids.get(key);
      if (index === undefined) {
        index = ids.size;
        ids.set(key, index);
        parent.push(index);
      }
      tri.push(index);
    }
    for (let j = 0; j < 3; j++) {
      const from = tri[j], to = tri[(j + 1) % 3];
      parent[root(from)] = root(to);
      const key = Math.min(from, to) * 2_000_000 + Math.max(from, to);
      const dir = from < to ? 1 : -1;
      const prev = edges.get(key);
      if (prev === undefined) edges.set(key, dir);
      else {
        assert.equal(prev, -dir, 'edge must have exactly two opposite incident faces');
        edges.set(key, 0);
      }
    }
    const ax = p[i], ay = p[i + 1], az = p[i + 2];
    const ux = p[i + 3] - ax, uy = p[i + 4] - ay, uz = p[i + 5] - az;
    const vx = p[i + 6] - ax, vy = p[i + 7] - ay, vz = p[i + 8] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const norm = Math.hypot(nx, ny, nz);
    assert.ok(Number.isFinite(norm) && norm > 1e-8);
    volume6 += ax * nx + ay * ny + az * nz;
    if (az === 0 && uz === 0 && vz === 0) baseArea -= nz / 2;
  }
  assert.ok(volume6 > 0 && baseArea > 1);
  for (const count of edges.values()) assert.equal(count, 0, 'open boundary edge');
  assert.equal(new Set(parent.map(root)).size, 1);
  return ids.size - edges.size + triangleCount;
}

test('Marching Cubes drops a floating island, cuts a flat bottom, and preserves the torus tunnel', () => {
  const sculpt = sanitizeSculpt({ parts: [
    { type: 'torus', position: [1, 6, 0], radius: 7, tube: 2 },
    { ...sphere(1.5, [25, 20, -5]), op: 'union' },
  ] })!;
  const mesh = parseBinaryStl(meshToBinaryStl(compileSculpt(sculpt)));
  assert.equal(checkPrintable(mesh), 0, 'one through-hole');
  near(getMeshBounds(mesh).sizeX, 18, 0.2);
  near(getMeshBounds(mesh).sizeZ, 15, 0.2);
});

test('Taubin smoothing preserves the mirror plane of the STL to Float32 precision', () => {
  const mesh = compileSculpt(sanitizeSculpt({ parts: [
    sphere(8, [0, 5, 0]),
    { type: 'capsule', a: [6, 4, 3], b: [13, 6, 5], radius: 4, mirrorX: true },
  ] })!);
  const byYZ = new Map<string, Set<number>>();
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const key = p[i + 1] + ',' + p[i + 2];
    if (!byYZ.has(key)) byYZ.set(key, new Set());
    byYZ.get(key)!.add(p[i]);
  }
  for (const group of byYZ.values()) {
    for (const x of group) assert.ok([...group].some(other => Math.abs(100 - x - other) < 1e-5));
  }
});

test('floating tangencies are reseated, and oversized designs are centered, bounded and affordable', () => {
  for (const part of [
    sphere(8, [14, 30, -5]),
    sphere(5, [0, 5, 0]), // tangent at exactly one grid sample
    { type: 'roundedBox', size: [150, 145, 160], position: [-20, 64, 44], radius: 6 },
  ]) {
    const mesh = compileSculpt(sanitizeSculpt({ parts: [part], autoBase: true })!);
    assert.equal(checkPrintable(mesh), 2);
    assert.ok(mesh.triangleCount <= 130_000);
    const bounds = getMeshBounds(mesh);
    if (part.type === 'roundedBox') near(bounds.sizeX, 96, 0.02);
    else if (part.type === 'sphere') near(bounds.sizeX, part.radius * 2, 0.15);
  }
});

test('SDF cleanup fuses four separate paws into one flat, rounded stand', () => {
  for (const prompt of [SCULPT_SYSTEM_PROMPT, SCULPT_JSON_PROMPT]) {
    assert.match(prompt, /solid rounded oval stand/);
  }
  const design = sanitizeSculpt({ flatBase: true, parts: [
    { type: 'ellipsoid', position: [0, 18, 0], radii: [10, 8, 17] },
    ...[-9, 9].map(z => ({ type: 'capsule', a: [6, 1, z], b: [6, 17, z], radius: 3, mirrorX: true })),
  ] })!;
  const mesh = compileSculpt(design);
  assert.ok(checkPrintable(mesh) <= 2);
  const indices = Array.from({ length: mesh.triangleCount }, (_, i) => i);
  const section = (z: number) => islands(sliceTrianglesAtZ(mesh.positions, indices, z));
  const bottom = section(0.24);
  assert.equal(bottom.length, 1);
  assert.ok(bottom[0].area > 400 && bottom[0].path.length > 20);
  assert.equal(section(1.8).length, 1);
  assert.equal(section(4).length, 4);
});

test('three full prompt examples are printable and the horse ring stays open', () => {
  const examples = SCULPT_JSON_PROMPT.split('\n').filter(line => line.startsWith('{"title"')).map(line => JSON.parse(line));
  assert.equal(examples.length, 3);
  for (const [i, raw] of examples.entries()) {
    const sculpt = sanitizeSculpt(raw)!;
    assert.equal(sculpt.parts.length, raw.parts.length);
    assert.ok(sculpt.parts.length >= 30 && sculpt.parts.length <= 65);
    assert.ok(sculpt.parts.some(p => p.op === 'smoothSubtract' && p.mirrorX));
    const mesh = compileSculpt(sculpt);
    assert.ok(mesh.triangleCount >= 25_000 && mesh.triangleCount <= 125_000);
    if (i === 0) {
      const loop = sculpt.parts.find(p => p.type === 'torus');
      assert.ok(loop?.type === 'torus' && loop.tube >= 1.8);
      const field = prepareField(sculpt.parts);
      assert.ok(field.distance(...loop.position) > 2);
      assert.ok(checkPrintable(mesh) <= 0);
    }
    if (i === 1) assert.match(sculpt.title, /crown/i);
    if (i === 2) assert.ok(sculpt.parts.some(p => p.name === 'spiral'));
  }
});

test('creative ideas and loop accessories use clay, lettering switches to classic, explicit styles win', () => {
  for (const prompt of ['cat wearing a crown', 'cute horse with a keyring loop', 'unicorn', 'kitten keychain', 'a HORSE with a keychain loop for kids', 'a dragon in a tutu', 'a dog named Rex', 'fairy-tale castle']) {
    assert.equal(routeAiStyle(prompt), 'sculpt', prompt);
    assert.equal(routeAiStyle(prompt, 'sculpt'), 'sculpt', prompt);
  }
  for (const prompt of ['keychain that says "ALANA"', 'ALANA keychain', 'name plate for Alana', 'name tag for Alana', 'cat tag with the name ALANA', 'key ring “ALANA”', 'a nameplate', 'keychain with text Alana']) {
    assert.equal(routeAiStyle(prompt), 'blueprint', prompt);
    assert.equal(routeAiStyle(prompt, 'sculpt'), 'blueprint');
    assert.ok(composeOfflineBlueprint(prompt).parts.some(p => p.type === 'text3d' && p.text === 'ALANA'), prompt);
  }
  for (const prompt of ['keychain saying Zoe', 'nameplate Zoe', 'name tag for Zoe', 'a key ring with the name Zoe']) {
    assert.equal(routeAiStyle(prompt), 'blueprint', prompt);
    assert.ok(composeOfflineBlueprint(prompt).parts.some(p => p.type === 'text3d' && p.text === 'ZOE'), prompt);
  }
  for (const style of ['blueprint', 'voxel', 'doodle'] as const) {
    assert.equal(routeAiStyle('horse', style), style);
    assert.equal(routeAiStyle('name tag', style), style);
  }
});

test('offline cup and dish are open above a solid bottom', () => {
  for (const prompt of ['twisted spiral pencil cup', 'heart trinket dish']) {
    const design = composeOfflineSculpt(prompt);
    const field = prepareField(design.parts);
    assert.ok(field.distance(0, 2, 0) < 0);
    assert.ok(field.distance(0, 8, 0) > 0);
    assert.equal(checkPrintable(compileSculpt(design)), 2);
  }
});

test('Helium streams 70 parts without mixing in thought parts and falls back on a length stop', async () => {
  const original = globalThis.fetch;
  process.env.GEMINI_API_KEY = randomUUID();
  const sculpt = composeOfflineSculpt('magic unicorn');
  while (sculpt.parts.length < 70) sculpt.parts.push({ ...sphere(1, [0, 23, 0]), op: 'union' });
  const json = JSON.stringify(sculpt);
  let truncated = false;
  let budget = 0, instruction = '';
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    budget = body.generationConfig.maxOutputTokens;
    instruction = body.systemInstruction.parts[0].text;
    const events = [
      { content: { parts: [{ thought: true, text: 'Considering curvature' }] } },
      ...json.match(/.{1,173}/g)!.map(text => ({ content: { parts: [{ text }] } })),
      { finishReason: truncated ? 'MAX_TOKENS' : 'STOP' },
    ].map(candidate => 'data: ' + JSON.stringify({ candidates: [candidate] }) + '\n\n').join('');
    return new Response(events, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  try {
    const generated = await generateWithAi('magic unicorn', 'sculpt');
    assert.ok(budget >= 12_000);
    assert.equal(instruction, SCULPT_SYSTEM_PROMPT);
    assert.equal(generated.engine, 'gemini');
    assert.equal(generated.sculpt?.parts.length, 70);
    assert.ok(generated.stats?.fitsBed);
    truncated = true;
    const fallback = await generateWithAi('sitting cat wearing a crown', 'sculpt');
    assert.equal(fallback.engine, 'offline');
    assert.equal(fallback.mode, 'sculpt');
    assert.match(fallback.sculpt!.title, /crown/i);
    assert.ok(fallback.note && fallback.stlUrl);
  } finally {
    globalThis.fetch = original;
    delete process.env.GEMINI_API_KEY;
  }
});

test('AI HTTP routes serve temporary clay STLs, cancel workers, slice in Clipper2 and save only on request', async () => {
  const port = { value: 0 };
  const server = createApp(port).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  port.value = address.port;
  const base = 'http://127.0.0.1:' + address.port;
  const post = (path: string, data: unknown) => fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const library = async () => (await fetch(base + '/api/library')).json() as Promise<Array<{ id: string }>>;
  try {
    const before = await library();
    const lettering = await (await post('/api/ai/generate', { prompt: 'keychain that says "LUNA"', style: 'sculpt' })).json() as AiGenerateResponse;
    assert.equal(lettering.mode, 'blueprint');
    assert.ok(lettering.blueprint?.parts.some(p => p.type === 'text3d' && p.text === 'LUNA'));
    const direct = await (await post('/api/ai/generate', { prompt: 'friendly creature' })).json() as AiGenerateResponse;
    assert.equal(direct.mode, 'sculpt');
    assert.ok(direct.stlUrl && direct.sculpt && direct.sculpt.parts.length >= 30);

    const cancel = await (await post('/api/ai/generate-job', { prompt: 'magic unicorn', style: 'sculpt' })).json();
    assert.equal(cancel.job.phase, 'meshing');
    const stopped = await (await post('/api/ai/gen/' + cancel.jobId + '/cancel', {})).json() as AiGenJobStatus;
    assert.equal(stopped.status, 'cancelled');

    const start = await post('/api/ai/generate-job', { prompt: 'cute horse with a keyring loop', style: 'sculpt' });
    assert.equal(start.status, 202);
    const { jobId, job } = await start.json() as { jobId: string; job: AiGenJobStatus };
    assert.equal(job.style, 'sculpt');
    assert.equal(job.status, 'running');
    let latest = job;
    for (let i = 0; i < 200 && latest.status === 'running'; i++) {
      await delay(50);
      latest = await (await fetch(base + '/api/ai/gen/' + jobId)).json() as AiGenJobStatus;
    }
    assert.equal(latest.status, 'succeeded');
    assert.ok(latest.trace.some(t => t.phase === 'meshing'));
    const result = latest.result!;
    assert.equal(result.engine, 'offline');
    assert.equal(result.mode, 'sculpt');
    assert.match(result.stlUrl!, /^\/api\/ai\/mesh\/[a-f0-9-]+\.stl$/);
    assert.equal((await fetch(base + '/api/ai/mesh/missing.stl')).status, 404);
    const stl = await fetch(base + result.stlUrl);
    assert.equal(stl.status, 200);
    assert.equal(stl.headers.get('cache-control'), 'no-store');
    assert.match(stl.headers.get('content-type')!, /^model\/stl/);
    const file = await stl.blob();
    const decoded = parseBinaryStl(Buffer.from(await file.arrayBuffer()));
    assert.equal(decoded.triangleCount, result.stats!.triangleCount);
    assert.ok(decoded.triangleCount < 500_000 && result.stats!.fitsBed);

    const form = new FormData();
    form.append('file', file, 'pony.stl');
    form.append('settings', JSON.stringify(createSliceSettings('balanced', 'PLA')));
    const sliceRes = await fetch(base + '/api/slice', { method: 'POST', body: form });
    assert.equal(sliceRes.status, 200);
    const slice = await sliceRes.json() as SliceResult;
    assert.equal(slice.slicerEngine, 'builtin');
    assert.equal(slice.printability.metrics.islandCount, 1);
    assert.ok(slice.printability.metrics.contactAreaMm2 > 400);
    assert.ok(slice.printability.autoApplied.includes('supports'));
    assert.ok(slice.fitsBed && slice.filamentMm > 0 && slice.layerCount > 300);
    assert.ok(slice.preview.layers.length > 100 && slice.preview.layers.every(l => l.walls.length > 0));
    const gcode = await (await fetch(base + '/api/slice/' + slice.jobId + '/gcode')).text();
    assert.match(gcode, /;LAYER_COUNT:/);
    assert.doesNotMatch(gcode, /NaN|Infinity/);
    assert.deepEqual(await library(), before);
    form.set('title', result.sculpt!.title);
    form.set('source', 'ai');
    const saved = await fetch(base + '/api/library', { method: 'POST', body: form });
    assert.equal(saved.status, 201);
    const item = await saved.json();
    assert.equal(item.triangleCount, decoded.triangleCount);
    assert.equal(item.source, 'ai');
    assert.equal((await library()).length, before.length + 1);
    const reloaded = await fetch(base + '/api/library/' + item.id + '/stl');
    assert.equal(parseBinaryStl(Buffer.from(await reloaded.arrayBuffer())).triangleCount, decoded.triangleCount);
  } finally {
    server.close();
  }
});
