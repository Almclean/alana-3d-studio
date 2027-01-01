import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { runSculptCode } from '../server/dist/server/src/ai/sculpt/codeSandbox.js';
import { compileChecked, compileSculpt } from '../server/dist/server/src/ai/sculpt/compiler.js';
import { prepareField } from '../server/dist/server/src/ai/sculpt/field.js';
import { runHillClimb, referenceImage, type Candidate } from '../server/dist/server/src/ai/sculpt/hillClimb.js';
import { renderMultiview } from '../server/dist/server/src/ai/sculpt/multiviewRenderer.js';
import { PROCEDURAL_EXAMPLES } from '../server/dist/server/src/ai/sculpt/prompt.js';
import { meshToBinaryStl, parseBinaryStl } from '../server/dist/server/src/slicer/stlParser.js';
import { createApp } from '../server/dist/server/src/index.js';

const small = 's.sphere([0,5,0],7)';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';
const sandbox = process.platform === 'linux' && ['arm64', 'x64'].includes(process.arch);
const linux = { skip: !sandbox };
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, String(actual));

test('builder supports nested functions, symmetry, tapered Catmull-Rom and cubic sweeps as single CSG tools', linux, async () => {
  const sculpt = await runSculptCode(`
    function leg(x) {
      s.union().splineTube([[x,2,0],[x,10,4],[x,18,0]], [3,2,1], {steps:4,mirrorX:true});
    }
    leg(7);
    s.union().bezierSweep([0,0,0],[0,8,0],[8,8,0],[8,0,0],3,1,8);
    for(let i=0;i<250;i++) s.sphere([0,2,0],0.1);
  `);
  assert.equal(sculpt.parts.length, 252);
  const [spline, bezier] = sculpt.parts;
  assert.ok(spline.type === 'sweep' && bezier.type === 'sweep');
  assert.deepEqual(spline.points[4], [7, 10, 4]);
  assert.equal(spline.points[2][2], 2.25);
  assert.deepEqual(spline.radii, [3, 2.75, 2.5, 2.25, 2, 1.75, 1.5, 1.25, 1]);
  assert.deepEqual(bezier.points[4], [4, 6, 0]);
  assert.equal(bezier.radii[4], 2);
  const field = prepareField([spline]);
  near(field.distance(7, 2, 0), -3);
  near(field.distance(-7, 18, 0), -1);
  assert.equal(sculpt.parts[2].radius, 0.7);
  const a = await runSculptCode(`s.hairCluster([[0,0,0],[1,3,0],[0,10,1]], [2,1], {count:6,spread:[7,0,1]});`);
  const b = await runSculptCode(`s.strandFan([[0,0,0],[1,3,0],[0,10,1]], [2,1], {count:6,spread:[7,0,1]});`);
  assert.deepEqual(a, b);
  assert.equal(a.parts.length, 6);
  assert.notDeepEqual(a.parts[0], a.parts[5]);
});

test('prisms, mirrored cuts, eye seats and all blend operators work in order', linux, async () => {
  const { parts } = await runSculptCode(`
    s.prism([0,5,0],4,10,10);
    s.smoothIntersect(2).roundedBox([0,5,0],[14,10,14],1);
    s.subtract().cylinder([0,5,0],1.5,15);
    s.smoothSubtract(0.3).sphere([4,5,7],2.1,{mirrorX:true});
    s.smoothUnion(0.6).sphere([4,5,6],1.7,{mirrorX:true});
    s.intersect().cone([0,5,0],22,19,15);
    s.capsule([1,1,1],[3,2,2],2);
    s.roundedCone([2,4,4],[2,8,5],2,1);
    s.torus([0,11,0],5,2);
  `);
  near(prepareField([parts[0]]).distance(Math.sqrt(50), 5, 0), 0);
  near(prepareField(parts.slice(0, 2)).distance(0, 10, 0), 0.5);
  const cut = prepareField(parts.slice(0, 4)), seated = prepareField(parts.slice(0, 6));
  assert.ok(cut.distance(0, 5, 0) > 0);
  assert.ok(cut.distance(-4, 5, 6) > 0 && cut.distance(4, 5, 6) > 0);
  assert.ok(seated.distance(-4, 5, 6) < 0 && seated.distance(4, 5, 6) < 0);
});

test('local grooves, wave, fbm, twist and bend preserve the narrow band and conservative block tests', linux, async () => {
  const { parts, layers } = await runSculptCode(`
    s.roundedBox([0,8,0],[16,18,10],1);
    s.grooves([0,8,5],12,0.5,[1,0,0],4);
    s.wave([3,9,5],9,0.35,[0,1,0],4);
    s.fbm([2,11,5],12,0.4,[1,0,0],5);
    s.twist([0,8,0],15,50);
    s.bend([0,8,0],16,-60);
  `);
  assert.equal(layers.length, 5);
  const raw = prepareField(parts);
  const grooves = prepareField(parts, layers.slice(0, 1));
  near(grooves.distance(0, 8, 5), 0.5);
  near(grooves.distance(2, 8, 5), 0);
  near(grooves.distance(0, 8, 0), raw.distance(0, 8, 0));
  for (const layer of layers) {
    const f = prepareField(parts, [layer]);
    near(f.distance(24, 10, 5), raw.distance(24, 10, 5));
    if (layer.type === 'bend') assert.notEqual(f.distance(8, 12, 0), raw.distance(8, 12, 0));
    else assert.notEqual(f.distance(3, 10, 5), raw.distance(3, 10, 5), layer.type);
  }
  const field = prepareField(parts, layers);
  for (let x = -15; x <= 15; x += 3) for (let y = 0; y <= 21; y += 3) for (let z = -12; z <= 12; z += 3) {
    const block = field.block(x, y, z, Math.sqrt(3) * 1.5, 0);
    for (const a of [x - 1.5, x + 1.5]) for (const b of [y - 1.5, y + 1.5]) for (const c of [z - 1.5, z + 1.5]) {
      const actual = Math.max(field.distance(a, b, c), -b);
      if (block) near(block(a, b, c), actual);
      else assert.equal(actual < 0, Math.max(field.distance(x, y, z), -y) < 0);
    }
  }
});

test('sandbox denies host APIs, modules, dynamic code, mutated globals, outside writes and excess work', linux, async () => {
  const probe = join(tmpdir(), 'sculpt-probe-' + randomUUID());
  for (const source of [
    'process.exit(0)', "require('fs')", "require('node:child_process')", "require('net')",
    "fetch('https://example.invalid')", "import('node:fs')", 'globalThis.process', 'this.process',
    "s.sphere.constructor('return process')()", "({}).constructor.constructor('return process')()",
    "require('fs').writeFileSync(" + JSON.stringify(probe) + ",'forbidden')",
    'Math.random = () => 1', 's.sphere = () => 0', 'Object.prototype.mutate=1',
    's.sphere([NaN,0,0],1)', 'for(let i=0;i<1537;i++)s.sphere([0,0,0],1)',
    's.splineTube(Array(65).fill([0,0,0]),1,{steps:64})',
  ]) await assert.rejects(runSculptCode(source + ';' + small), /sandbox|[Ii]nvalid|timed out/);
  assert.equal(existsSync(probe), false);
  await runSculptCode(`
    if (Object.getPrototypeOf(s) !== null || !Object.isFrozen(s) || !Object.isFrozen(Math) ||
      typeof require !== 'undefined' || typeof process !== 'undefined' || typeof console !== 'undefined' ||
      typeof globalThis !== 'undefined' || typeof WebAssembly !== 'undefined') throw 1;
    ${small}`);
});

test('kernel guard denies file creation, reads and socket creation even outside the JS realm', linux, () => {
  const probe = join(tmpdir(), 'sculpt-probe-' + randomUUID());
  const child = spawnSync(process.execPath, ['--jitless', '-e', `
    const fs = require('node:fs');
    const { UDP } = process.binding('udp_wrap');
    const udp = new UDP();
    const done = require('./server/dist/lock.node');
    function denied(fn) { try { fn(); return false; } catch (e) { return e.code === 'EPERM'; } }
    const read = denied(() => fs.openSync('./package.json','r'));
    const write = denied(() => fs.openSync(${JSON.stringify(probe)}, 'wx'));
    const socket = udp.bind('127.0.0.1',0,0) < 0;
    done(JSON.stringify({ read, write, socket }));
  `], { env: {}, encoding: 'utf8', timeout: 2500 });
  assert.equal(child.status, 0);
  assert.deepEqual(JSON.parse(child.stdout), { read: true, write: true, socket: true });
  assert.equal(existsSync(probe), false);
});

test('infinite code and user cancellation stop the child without blocking later sculpts', linux, async () => {
  const start = Date.now();
  await assert.rejects(runSculptCode('while(true){}'), /timed out/);
  assert.ok(Date.now() - start < 3000);
  const controller = new AbortController();
  const running = runSculptCode('for(;;){}', controller.signal);
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(running, { name: 'AbortError' });
  assert.equal((await runSculptCode(small)).parts.length, 1);
});

test('print checks allow a small tapered tip with a few square millimetres of thin area', () => {
  const { checks } = compileChecked({ flatBase: true, parts: [
    { type: 'roundedBox', position: [0, 2, 0], size: [10, 6, 8], radius: 1 },
    { type: 'ellipsoid', position: [0, 5, 0], radii: [2, 6, 0.7], op: 'union' },
  ] });
  assert.ok(checks.thinAreaMm2 > 3 && checks.thinAreaMm2 < 15);
  assert.ok(checks.minFeature && checks.valid);
});

test('print checks reject a broad sub-millimetre wall left by a cut', linux, async () => {
  const thin = await runSculptCode(`
    s.roundedBox([0,6,0],[18,14,12],1);
    s.subtract().roundedBox([0,6,0.8],[17,18,12],1);`);
  const { checks } = compileChecked(thin);
  assert.equal(checks.watertight && checks.flatBase && checks.fitsBed, true);
  assert.equal(checks.minFeature, false);
  assert.ok(checks.thinAreaMm2 >= 15);
  assert.equal(checks.valid, false);
});

test('all three executable few-shots survive sandbox, field, mesh checks and preserve the keyring opening', linux, async () => {
  for (const [i, example] of PROCEDURAL_EXAMPLES.entries()) {
    const sculpt = await runSculptCode(example.code);
    const { mesh, checks } = compileChecked(sculpt);
    assert.equal(checks.valid, true, JSON.stringify(checks));
    assert.ok(checks.watertight && checks.singleBody && checks.minFeature && checks.baseAreaMm2 > 5);
    assert.ok(checks.baseAreaMm2 > 400, example.title + ' should have a sturdy base');
    assert.ok(mesh.triangleCount > 50000 && mesh.triangleCount < 500000);
    if (i === 0) {
      const ring = sculpt.parts.find(p => p.type === 'torus');
      assert.ok(prepareField(sculpt.parts, sculpt.layers).distance(...ring.position) > 2);
    }
  }
});

test('2x2 PNG has four distinct copper silhouettes, valid zlib rows and identical STL/mesh rendering', () => {
  const mesh = compileSculpt({     flatBase: true, parts: [
      { type: 'ellipsoid', position: [0, 8, 0], radii: [8, 12, 6] },
      { type: 'sphere', position: [6, 14, 4], radius: 5 },
    ]  });
  const buffer = renderMultiview(mesh);
  assert.deepEqual(buffer, renderMultiview(meshToBinaryStl(mesh)));
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const size = buffer.readUInt32BE(16);
  assert.equal(size, 1024);
  assert.equal(buffer.readUInt32BE(20), size);
  const raw = inflateSync(buffer.subarray(41, 41 + buffer.readUInt32BE(33)));
  assert.equal(raw.length, size * (size * 3 + 1));
  const counts = [0, 0, 0, 0];
  for (let y = 0; y < size; y++) {
    assert.equal(raw[y * (size * 3 + 1)], 0);
    for (let x = 0; x < size; x++) {
      const k = y * (size * 3 + 1) + 1 + x * 3;
      if (raw[k] > raw[k + 2] + 40) counts[Number(x >= 512) + Number(y >= 512) * 2]++;
    }
  }
  assert.equal(new Set(counts).size, 4);
  assert.ok(counts.every(v => v > 20000 && v < 240000));
  assert.throws(() => renderMultiview(mesh, 0));
});

function fakeCandidate(code: string, valid = true): Candidate {
  return {
    png: Buffer.from('render ' + code), stl: Buffer.from('stl ' + code), meshMs: 12, renderMs: 2,
    sculpt: { title: code, parts: [], description: '', flatBase: true, suggestedColor: '#ABCDEF' },
    stats: {       triangleCount: 750, fitsBed: true, volumeCm3: 2, surfaceAreaCm2: 10,
      overhangPercent: 2, dimensionsMm: { x: 8, y: 9, z: 10 }     },
    checks: {       valid, minFeature: valid, overhangPercent: 2, dimensionsMm: { x: 8, y: 9, z: 10 }, fitsBed: true, triangleCount: 750, flatBase: true,
      singleBody: true, watertight: true, baseAreaMm2: 28, thinAreaMm2: valid ? 0 : 18     },
  };
}

const response = (score: number, code?: string) => JSON.stringify({
  score, code, subScores: { silhouette: score, flow: 75, detail: 80, printability: 88 },
  critique: ['Lift the last curl of the tail.'],
});

test('Vision compares each actual render, ignores invalid 99, keeps best earlier mesh and stops at five', async () => {
  const scores = [70, 87, 99, 75, 85];
  let calls = 0;
  const { best, history } = await runHillClimb('lion', { refine: true, referenceImageBase64: png },
    async ({ images, thinkingLevel, text }) => {
      assert.equal(thinkingLevel, 'high');
      assert.equal(images.at(-1)?.data, png);
      const index = calls++ - 1;
      if (index === -1) {
        assert.equal(images.length, 1);
        return JSON.stringify({ code: 'v0' });
      }
      assert.equal(images.length, 2);
      assert.equal(Buffer.from(images[0].data, 'base64').toString(), 'render v' + index);
      assert.ok(text.includes('v' + index));
      return response(scores[index], 'v' + (index + 1));
    }, { build: async ({ code }) => fakeCandidate(code, code !== 'v2') });
  assert.equal(history.stop, 'rounds');
  assert.equal(history.bestRound, 1);
  assert.equal(Buffer.from(best!.stl).toString(), 'stl v1');
  assert.equal(history.apiCalls, 6);
  assert.equal(history.apiCalls, calls);
  assert.deepEqual(history.rounds.map(r => r.score), scores);
  assert.equal(history.rounds[2].checks?.valid, false);
  assert.ok(history.rounds.every(r => r.meshMs === 12 && r.renderMs === 2 && r.elapsedMs >= 0 && r.subScores?.flow === 75));
  assert.ok(history.rounds[1].critique[0].includes('curl'));
});

test('Vision retries a failed request or malformed review once against the same render', async () => {
  for (const failure of ['network', 'parse']) {
    const renders: string[] = [];
    const { history } = await runHillClimb('seal', { refine: true }, async ({ images }) => {
      if (!images.length) return 'v0';
      renders.push(Buffer.from(images[0].data, 'base64').toString());
      if (renders.length === 1) {
        if (failure === 'network') throw new TypeError('fetch failed');
        return '{"score":';
      }
      return renders.length === 2 ? response(78, 'v1') : response(93);
    }, { build: async ({ code }) => fakeCandidate(code) });
    assert.deepEqual(renders, ['render v0', 'render v0', 'render v1']);
    assert.deepEqual(history.rounds.map(r => r.apiCalls), [3, 1]);
    assert.equal(history.apiCalls, 4);
    assert.equal(history.bestRound, 1);
    assert.equal(history.stop, 'score');
  }
});

test('Vision prefers a valid round over higher scores and otherwise keeps the best structural fallback', async () => {
  const candidates = [fakeCandidate('v0', false), fakeCandidate('v1', false), fakeCandidate('v2', false)];
  candidates[2].checks.triangleCount = 500_000;
  const run = () => runHillClimb('seal', { refine: true, maxRounds: 3 }, async ({ text }) => {
    if (text.includes('design v0')) return response(96, 'v1');
    if (text.includes('design v1')) return response(80, 'v2');
    return response(99);
  }, { initialDesign: { code: 'v0' }, build: async ({ code }) => candidates.find(c => c.sculpt.title === code)! });
  const fallback = await run();
  assert.equal(fallback.history.stop, 'rounds');
  assert.equal(fallback.history.bestRound, 0);
  assert.equal(fallback.best, candidates[0]);
  assert.equal(fallback.best?.checks.valid, false);
  candidates[1] = fakeCandidate('v1');
  const valid = await run();
  assert.equal(valid.history.bestRound, 1);
  assert.equal(valid.best, candidates[1]);
  candidates[0].checks.singleBody = false;
  candidates[1] = fakeCandidate('v1', false);
  candidates[1].checks.flatBase = false;
  const invalid = await run();
  assert.equal(invalid.history.bestRound, null);
  assert.equal(invalid.history.stop, 'invalid');
});

test('single shot, 92 threshold, eight-round cap, failed geometry repair, provider failure and cancellation', async () => {
  const build = async ({ code }: { code: string }) => fakeCandidate(code);
  const single = await runHillClimb('seal', {}, async () => small, { build });
  assert.equal(single.history.apiCalls, 1);
  assert.equal(single.history.stop, 'single');
  assert.equal(single.history.rounds[0].score, null);
  const success = await runHillClimb('seal', { refine: true }, async ({ images }) =>
    images.length ? response(92) : small, { build });
  assert.equal(success.history.apiCalls, 2);
  assert.equal(success.history.stop, 'score');
  const cap = await runHillClimb('seal', { refine: true, maxRounds: 100 }, async ({ images }) =>
    images.length ? response(80, small) : small, { build });
  assert.equal(cap.history.apiCalls, 9);
  assert.equal(cap.history.rounds.length, 8);
  assert.equal(cap.history.bestRound, 0);
  let calls = 0;
  const repaired = await runHillClimb('seal', { refine: true }, async () =>
    ['bad', 'good', response(95)][calls++], {
    build: async ({ code }) => {
      if (code === 'bad') throw new Error('sample failure');
      return fakeCandidate(code);
    },
  });
  assert.equal(repaired.history.bestRound, 1);
  assert.ok(repaired.history.rounds[0].error);
  const failed = await runHillClimb('seal', { refine: true }, async ({ images }) =>
    images.length ? response(105) : small, { build });
  assert.equal(failed.history.stop, 'provider');
  assert.equal(failed.history.apiCalls, 3);
  assert.equal(failed.history.rounds[0].subScores, undefined);
  assert.equal(failed.history.bestRound, 0);
  const controller = new AbortController();
  const cancel = runHillClimb('seal', { refine: true }, async () => new Promise(() => { }), { signal: controller.signal });
  controller.abort();
  await assert.rejects(cancel, { name: 'AbortError' });
});

test('wall clock cap interrupts a pending review, retains the valid candidate and aborts its request', async () => {
  let aborted = false;
  const result = await runHillClimb('seal', { refine: true, timeLimitMs: 50 }, async ({ images, signal }) => {
    if (images.length === 0) return small;
    signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(() => { });
  }, { build: async ({ code }) => fakeCandidate(code) });
  assert.equal(result.history.stop, 'timeout');
  assert.equal(result.history.bestRound, 0);
  assert.equal(result.history.apiCalls, 2);
  assert.ok(result.best && aborted);
  assert.ok(result.history.elapsedMs < 1500);
});

test('HTTP direct + queued Helium sculpting, image transport, bounds, default single shot and offline fallback', linux, async () => {
  const original = globalThis.fetch;
  process.env.GEMINI_API_KEY = randomUUID();
  const requests: { url: string; body: any }[] = [];
  const port = { value: 0 };
  const server = createApp(port).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  port.value = addr.port;
  const base = 'http://127.0.0.1:' + addr.port;
  const post = (job: boolean, options: object) => original(base + '/api/ai/generate' + (job ? '-job' : ''), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'turtle', ...options }),
  });
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(url), body });
    const isReview = body.contents[0].parts[0].text.includes('VISION REVIEW');
    const text = isReview ? response(94) : JSON.stringify({ title: 'Shelly', code: small });
    return Response.json({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] });
  };
  try {
    assert.equal((await post(true, { refine: true, maxRounds: 9 })).status, 400);
    assert.equal((await post(false, { refine: true, referenceImageBase64: 'no' })).status, 400);
    const direct = await (await post(false, {})).json();
    assert.equal(direct.engine, 'gemini');
    assert.equal(direct.sculptHistory.stop, 'single');
    assert.equal(direct.sculptHistory.apiCalls, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.contents[0].parts.length, 1);
    assert.equal(direct.sculpt.title, 'Shelly');
    const refined = await (await post(false, { refine: true, maxRounds: 6 })).json();
    assert.equal(refined.sculptHistory.stop, 'score');
    assert.equal(refined.sculptHistory.apiCalls, 2);
    const { jobId } = await (await post(true, { refine: true, referenceImageBase64: 'data:image/png;base64,' + png })).json();
    let latest;
    for (let i = 0; i < 150; i++) {
      latest = await (await original(base + '/api/ai/gen/' + jobId)).json();
      if (latest.status !== 'running') break;
      await delay(50);
    }
    assert.equal(latest.status, 'succeeded');
    assert.equal(latest.result.sculptHistory.rounds[0].score, 94);
    assert.equal(latest.result.sculptHistory.rounds[0].checks.valid, true);
    assert.ok(latest.trace.some((event: any) => event.message.includes('Vision')));
    const bytes = Buffer.from(await (await original(base + latest.result.stlUrl)).arrayBuffer());
    assert.equal(parseBinaryStl(bytes).triangleCount, latest.result.stats.triangleCount);
    assert.equal(requests.length, 5);
    for (const { url, body } of requests) {
      assert.match(url, /gemini-helium:streamGenerateContent/);
      assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'HIGH');
      assert.match(body.systemInstruction.parts[0].text, /s\.splineTube/);
    }
    const images = requests[4].body.contents[0].parts.slice(1);
    assert.equal(images.length, 2);
    assert.equal(images[0].inlineData.mimeType, 'image/png');
    assert.equal(Buffer.from(images[0].inlineData.data, 'base64').readUInt32BE(16), 1024);
    assert.equal(images[1].inlineData.data, png);
    assert.equal(referenceImage('/9j/AAAA').mimeType, 'image/jpeg');
    delete process.env.GEMINI_API_KEY;
    const offline = await (await post(false, { refine: true })).json();
    assert.equal(offline.engine, 'offline');
    for (const style of ['voxel', 'doodle']) {
      const result = await (await post(false, { style, refine: true })).json();
      assert.equal(result.mode, style);
    }
    const tag = await (await post(false, { prompt: 'keychain that says EVA', style: 'sculpt', refine: true })).json();
    assert.equal(tag.mode, 'blueprint');
    assert.equal(requests.length, 5);
  } finally {
    delete process.env.GEMINI_API_KEY;
    globalThis.fetch = original;
    server.close();
  }
});
