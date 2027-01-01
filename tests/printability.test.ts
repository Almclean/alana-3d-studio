import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import test from 'node:test';
import * as THREE from '../server/node_modules/three/build/three.module.js';
import { renderToStaticMarkup } from '../client/node_modules/react-dom/server.node.js';
import { PrintabilityControls } from '../client/src/components/PrintabilityControls.tsx';
import { modelSettings, printDecision } from '../client/src/lib/printability.ts';
import { createSliceSettings } from '../server/dist/shared/presets.js';
import type { SliceSettings, SliceResult } from '../shared/types.js';
import { createApp } from '../server/dist/server/src/index.js';
import { JOBS_DIR } from '../server/dist/server/src/config/settingsStore.js';
import { buildStartGcode } from '../server/dist/server/src/config/tina2PlusProfile.js';
import { sliceWithBuiltin } from '../server/dist/server/src/slicer/builtinSlicer.js';
import { addBasePlinth } from '../server/dist/server/src/slicer/plinth.js';
import { prepareSlice } from '../server/dist/server/src/slicer/printability.js';
import { validateSliceSettings } from '../server/dist/server/src/slicer/slicerErrors.js';
import { getMeshBounds, meshToBinaryStl, transformMesh, type ParsedMesh } from '../server/dist/server/src/slicer/stlParser.js';

function box(x: number, y: number, z: number, width: number, depth: number, height: number) {
  return new THREE.BoxGeometry(width, depth, height).translate(x, y, z + height / 2);
}

function mesh(...shapes: THREE.BufferGeometry[]): ParsedMesh {
  const coords = shapes.flatMap(s => [...s.toNonIndexed().getAttribute('position').array]);
  return transformMesh({ positions: new Float32Array(coords), triangleCount: coords.length / 9 });
}

const settings = (changes: Partial<SliceSettings> = {}) => createSliceSettings('balanced', 'PLA', changes);
const slice = (m: ParsedMesh, changes: Partial<SliceSettings> = {}) =>
  sliceWithBuiltin(m, settings(changes), { machineType: 'ENTINA TINA2Plus' });

const block = mesh(box(0, 0, 0, 20, 20, 5));
const feet = [-6, 6].flatMap(x => [-9, 9].map(y => box(x, y, 0, 4, 5, 9)));
const toy = mesh(...feet, box(0, 17, 0, 3, 3, 9), box(0, 3, 9, 16, 32, 3), box(0, 3, 12, 8, 8, 25));

function layerBodies(gcode: string) {
  return gcode.split(/^;LAYER:\d+\n/m).slice(1);
}

test('contact, hole area, detached islands and aspect are measured on the scaled model', () => {
  const flat = slice(block);
  assert.equal(flat.printability.riskLevel, 'safe');
  assert.equal(printDecision(flat), 'send');
  assert.deepEqual(flat.printability.autoApplied, []);
  assert.deepEqual(flat.warnings, []);
  assert.equal(flat.printability.metrics.contactAreaMm2, 400);
  assert.match(flat.gcode, /;TYPE:SKIRT/);
  assert.doesNotMatch(flat.gcode, /;TYPE:BRIM|;TYPE:SUPPORT/);
  assert.equal(flat.preview.layers[0].brim.length, 0);

  // Four abutting rectangles enclose one hole. A hole is not an island.
  const frame = mesh(box(0, 12, 0, 28, 4, 3), box(0, -12, 0, 28, 4, 3),
    box(-12, 0, 0, 4, 20, 3), box(12, 0, 0, 4, 20, 3));
  const { metrics } = prepareSlice(frame, settings()).printability;
  assert.equal(metrics.islandCount, 1);
  assert.equal(metrics.firstLayerAreaMm2, 384);
  assert.equal(metrics.smallestIslandAreaMm2, 384);
  const scaled = slice(toy, { scale: 0.65, rotationZ: 90 });
  const m = scaled.printability.metrics;
  assert.equal(m.islandCount, 5);
  assert.equal(m.smallestIslandAreaMm2, 3.8);
  assert.equal(m.contactAreaMm2, 37.6);
  assert.equal(m.aspectRatio, 2.31);
  assert.deepEqual([m.footprintWidthMm, m.footprintDepthMm], [20.8, 10.4]);
  assert.ok(m.maxUnsupportedMm > 4.5 && m.maxUnsupportedMm < 5.5 && m.unsupportedLayerCount >= 1);
  assert.equal(m.midAirIslandCount, 0, 'the belly overlaps the legs');
  assert.equal(scaled.printability.riskLevel, 'caution');
  assert.deepEqual(scaled.printability.autoApplied, ['brim', 'supports']);
  assert.ok(scaled.warnings.length >= 3);
  assert.equal(printDecision(scaled), 'send');
});

test('near-flat contact counts overlapping parts once and distinguishes the outer-wall area', () => {
  const plate = mesh(box(-5, 0, 0, 15, 20, 3), box(5, 0, 0, 15, 20, 3));
  const { metrics } = slice(plate).printability;
  assert.equal(metrics.contactIslandCount, 1);
  assert.equal(metrics.smallestContactAreaMm2, 500);
  assert.equal(metrics.contactAreaMm2, 500);
  assert.equal(metrics.firstLayerAreaMm2, 500);
  assert.ok(Math.abs(metrics.outerWallAreaMm2 - (25 - 0.42) * (20 - 0.42)) < 0.01);
  const narrow = slice(mesh(box(0, 0, 0, 0.3, 12, 5)));
  assert.equal(narrow.printability.riskLevel, 'high');
  assert.equal(narrow.printability.metrics.outerWallAreaMm2, 0);
  assert.equal(printDecision(narrow), 'block');
  assert.match(narrow.warnings.join(' '), /no printable first layer/);
});

test('a continuous steep flare gets automatic support without any floating islands or large jumps', () => {
  const flare = mesh(new THREE.CylinderGeometry(16, 4, 6, 64).rotateX(Math.PI / 2));
  const s = slice(flare);
  assert.equal(s.printability.metrics.midAirIslandCount, 0);
  assert.equal(s.printability.metrics.unsupportedLayerCount, 0);
  assert.ok(s.printability.autoApplied.includes('supports'));
  assert.ok(s.preview.layers.filter(l => l.support.length).length > 20);
  assert.equal(slice(flare, { supports: false }).printability.riskLevel, 'high');
  const gentle = mesh(new THREE.CylinderGeometry(8, 4, 6, 64).rotateX(Math.PI / 2));
  assert.equal(slice(gentle).printability.safeguards.supports, false);
});

test('smallest island, multiple small pads and tall shape independently trigger auto brim', () => {
  for (const m of [
    mesh(box(0, 0, 0, 20, 25, 4), box(20, 0, 0, 6, 9, 4)),
    mesh(box(0, 0, 0, 20, 25, 4), box(20, 0, 0, 9, 9, 4), box(-20, 0, 0, 9, 9, 4)),
    mesh(box(0, 0, 0, 20, 25, 41)),
  ]) {
    const { metrics, autoApplied } = prepareSlice(m, settings()).printability;
    assert.ok(metrics.contactAreaMm2 > 400);
    assert.deepEqual(autoApplied, ['brim']);
  }
  const edge = slice(mesh(box(0, 0, 0, 96, 3, 2)));
  assert.ok(edge.printability.safeguards.brimWidthMm < 2);
  assert.equal(edge.printability.riskLevel, 'high');
  assert.match(edge.warnings.join(' '), /room for the full brim/i);
  const wide = slice(block, { scale: 5 });
  assert.equal(wide.fitsBed, false);
  assert.equal(printDecision(wide), 'block');
});

test('14 connected brim beads meet each outer wall, only on layer zero', () => {
  const two = mesh(box(-15, 0, 0, 6, 8, 3), box(15, 0, 0, 6, 8, 3));
  const s = slice(two);
  assert.equal(s.printability.safeguards.brimWidthMm, 5.88);
  assert.equal(s.gcode.match(/^;TYPE:BRIM$/gm)?.length, 1);
  assert.doesNotMatch(s.gcode, /;TYPE:SKIRT/);
  const layer = s.preview.layers[0];
  assert.ok(s.preview.layers.slice(1).every(l => !l.brim.length));
  for (const center of [35, 65]) {
    const xs: number[] = [];
    for (let i = 0; i < layer.brim.length; i += 4) {
      const [x, y, x1, y1] = layer.brim.slice(i, i + 4);
      if (Math.min(y, y1) >= 55 || Math.max(y, y1) <= 55) continue;
      const crossing = x + (x1 - x) * (55 - y) / (y1 - y);
      if (crossing > center && crossing < center + 10) xs.push(crossing);
    }
    xs.sort((a, b) => a - b);
    assert.equal(xs.length, 14);
    assert.ok(Math.abs(xs[0] - (center + 2.8) - 0.4) < 0.06);
    assert.ok(xs.every((x, i) => !i || Math.abs(x - xs[i - 1] - 0.42) <= 0.09));
    assert.ok(xs.at(-1)! > center + 8.5);
  }
});

test('legacy switches, explicit auto and manual overrides survive validation and produce high-risk warnings', () => {
  const defaults = validateSliceSettings(settings());
  assert.equal(defaults.brim, undefined);
  assert.equal(defaults.supports, undefined);
  for (const mode of [{ brim: false }, { brim: true, brimMode: 'off' as const }]) {
    const s = slice(toy, { ...mode, supports: false });
    assert.equal(s.printability.riskLevel, 'high');
    assert.equal(printDecision(s), 'confirm');
    assert.deepEqual(s.printability.autoApplied, []);
    assert.deepEqual(s.warnings, s.printability.warnings);
    assert.match(s.warnings.join(' '), /high risk.*brim is off/i);
    assert.match(s.warnings.join(' '), /high risk.*supports are off/i);
    assert.doesNotMatch(s.gcode, /;TYPE:BRIM|;TYPE:SUPPORT/);
    assert.match(s.gcode, /;TYPE:SKIRT/);
  }
  const again = slice(toy, { brimMode: 'auto', brim: false, supports: true });
  assert.deepEqual(again.printability.autoApplied, ['brim']);
  assert.ok(again.printability.safeguards.supports);
  const forced = slice(block, { brim: true });
  assert.match(forced.gcode, /;TYPE:BRIM/);
  assert.deepEqual(forced.printability.autoApplied, []);
  for (const invalid of [{ brim: 'off' }, { supports: 0 }, { addPlinth: 'true' }, { brimMode: null }]) {
    assert.throws(() => validateSliceSettings({ ...defaults, ...invalid } as SliceSettings), /Invalid/);
  }
});

test('organic undersides, a small mid-air tip and a ring get support despite low total overhang percentage', () => {
  const shape = mesh(
    box(0, 0, 0, 26, 24, 2), box(-8, 0, 2, 6, 6, 25),
    new THREE.SphereGeometry(4, 40, 32).translate(3, 0, 11),
    box(-3, 0, 10, 11, 3, 3),
    new THREE.TorusGeometry(5, 1.8, 24, 64).rotateX(Math.PI / 2).translate(0, 0, 23),
  );
  const s = slice(shape);
  assert.ok(s.overhangPercent < 12);
  assert.ok(s.printability.metrics.midAirIslandCount >= 2);
  assert.ok(s.printability.autoApplied.includes('supports'));
  assert.match(s.gcode, /;TYPE:SUPPORT/);
  const layers = s.preview.layers;
  // First surface of sphere at 7 mm. Leave a clean release layer.
  const roof = layers.findIndex(l => l.z >= 7);
  assert.ok(layers[roof - 2].support.length);
  function nearTip(coords: number[]) {
    for (let i = 0; i < coords.length; i += 4) {
      const [x, y, u, v] = coords.slice(i, i + 4);
      const dx = Math.max(Math.min(x, u) - 53, 53 - Math.max(x, u), 0);
      const dy = Math.max(Math.min(y, v) - 55, 55 - Math.max(y, v), 0);
      if (Math.hypot(dx, dy) < 0.7) return true;
    }
    return false;
  }
  assert.ok(nearTip(layers[roof - 2].support));
  assert.ok(!nearTip(layers[roof - 1].support));
  assert.ok(layers.some(l => l.z > 21 && l.support.length), 'support inside ring');
  const off = slice(shape, { supports: false });
  assert.equal(off.printability.riskLevel, 'high');
  assert.match(off.warnings.join(' '), /mid-air/);
  const gap = slice(mesh(box(-8, 0, 0, 5, 5, 2), box(8, 0, 0.4, 4, 4, 1)));
  assert.equal(gap.printability.riskLevel, 'high');
  assert.match(gap.warnings.join(' '), /cannot reach/);
});

test('PEI temperatures, fan PWM and every extrusion type ramp over the first four layers', () => {
  const s = slice(toy);
  const [l0, l1, l2, l3] = layerBodies(s.gcode);
  assert.match(s.gcode, /^M140 S60\b/m);
  assert.match(s.gcode, /^M190 S60\b/m);
  assert.match(s.gcode, /^M109 S210\b/m);
  assert.match(l1, /^M104 S205\b/m);
  assert.doesNotMatch(l0 + l1, /^M106/m);
  assert.match(l2, /^M106 S128$/m);
  assert.match(l3, /^M106 S255$/m);
  for (const [layer, body] of [l0, l1, l2, l3].entries()) {
    let type = '';
    const seen = new Set<string>();
    for (const line of body.split('\n')) {
      if (line.startsWith(';TYPE:')) type = line.slice(6);
      const m = line.match(/^G1 F(\d+) X/);
      if (!m) continue;
      seen.add(type);
      const base = { 'WALL-OUTER': 81.6, 'WALL-INNER': 108, SUPPORT: 55, SKIN: 102, FILL: 120 }[type];
      assert.equal(Number(m[1]), layer === 0 ? 1200 : Math.round(base! * 60 * [0, 0.5, 0.75, 1][layer]), type);
    }
    assert.ok(seen.has('WALL-OUTER') && seen.has('WALL-INNER') && seen.has('SUPPORT'));
    assert.ok(seen.has(layer < 3 ? 'SKIN' : 'FILL'));
  }
  const capped = slice(block, { nozzleTemp: 244, bedTemp: 53, fanPercent: 0 });
  assert.match(capped.gcode, /^M109 S245\b/m);
  assert.match(capped.gcode, /^M190 S53\b/m);
  assert.doesNotMatch(capped.gcode, /^M106 S[1-9]/m);
  assert.deepEqual(buildStartGcode(settings(), 'M109 S{material_print_temperature_layer_0} T0\nM140 S{bedTemp}'),
    ['M109 S210', 'M140 S60']);
});

// Verify the STL soup, including the handoff between clipped sides and cap.
function assertClosed(m: ParsedMesh) {
  const edges = new Set<string>(), vertices = new Set<string>();
  const p = m.positions;
  for (let i = 0; i < p.length; i += 9) {
    const tri = [i, i + 3, i + 6].map(j => p.subarray(j, j + 3).join());
    assert.equal(new Set(tri).size, 3);
    for (let j = 0; j < 3; j++) {
      const a = tri[j], b = tri[(j + 1) % 3];
      vertices.add(a);
      const edge = a + '>' + b;
      assert.ok(!edges.has(edge), edge);
      edges.add(edge);
    }
  }
  for (const edge of edges) assert.ok(edges.has(edge.split('>').reverse().join('>')), edge);
  assert.equal(vertices.size - edges.size / 2 + m.triangleCount, 2, 'one closed body without tunnels');
}

test('stand joins aligned feet with a solid rounded rim, preserves input and is optional on a stable part', () => {
  const four = mesh(...feet);
  const original = four.positions.slice();
  const base = addBasePlinth(four);
  assertClosed(base);
  assert.deepEqual(four.positions, original);
  assert.equal(getMeshBounds(base).minZ, 0);
  assert.ok(getMeshBounds(base).sizeZ > 10.8);
  const s = slice(four, { addPlinth: 'auto', infillDensity: 0 });
  assert.ok(s.printability.autoApplied.includes('plinth'));
  assert.equal(s.printability.metrics.islandCount, 1);
  assert.ok(s.printability.metrics.contactAreaMm2 > 400);
  for (const layer of s.preview.layers.filter(l => l.z < 2.2)) {
    assert.ok(layer.infill.length > 100, 'stand should stay solid at zero infill');
  }
  assert.equal(slice(four).printability.metrics.islandCount, 4);
  assert.equal(slice(block, { addPlinth: 'auto' }).printability.safeguards.plinth, false);
  assert.equal(slice(block, { addPlinth: true }).printability.safeguards.plinth, true);
  const tooTall = mesh(box(0, 0, 0, 10, 10, 99));
  const plan = prepareSlice(tooTall, settings({ addPlinth: true }));
  assert.equal(plan.stats.fitsBed, false);
  assert.equal(plan.printability.riskLevel, 'high');
});

test('live check and actual slice agree on scale, rotation and safeguards, with no check job or G-code', async t => {
  const server = createApp({ value: 0 }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/api/';
  const file = meshToBinaryStl(toy);
  const post = (route: string, changes: object) => fetch(url + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stlBase64: file.toString('base64'), settings: changes }),
  });
  for (const changes of [
    { scale: 0.65, rotationZ: 90 }, { scale: 0.5, addPlinth: 'auto' },
    { scale: 1, brimMode: 'off', supports: false },
  ]) {
    const before = fs.existsSync(JOBS_DIR) ? fs.readdirSync(JOBS_DIR) : null;
    const form = new FormData();
    form.append('file', new Blob([file]), 'standing.stl');
    form.append('settings', JSON.stringify(changes));
    const res = await fetch(url + 'printability', { method: 'POST', body: form });
    assert.equal(res.status, 200);
    const check = await res.json();
    assert.equal(check.jobId, undefined);
    assert.equal(check.preview, undefined);
    assert.deepEqual(fs.existsSync(JOBS_DIR) ? fs.readdirSync(JOBS_DIR) : null, before);
    const response = await post('slice', changes);
    assert.equal(response.status, 200);
    const result = await response.json() as SliceResult;
    assert.deepEqual(result.printability, check.printability);
    assert.deepEqual(result.dimensionsMm, check.dimensionsMm);
    assert.deepEqual(result.warnings, check.printability.warnings);
    assert.ok(result.warnings.length);
    if (changes.scale === 0.65) {
      assert.equal(check.printability.metrics.contactAreaMm2, 37.6);
      assert.deepEqual(check.dimensionsMm, { x: 20.8, y: 10.4, z: 24 });
      assert.deepEqual(check.printability.autoApplied, ['brim', 'supports']);
    }
    if (changes.addPlinth) assert.equal(check.printability.metrics.islandCount, 1);
    if (changes.supports === false) assert.equal(printDecision(result), 'confirm');
  }
  for (const changes of [{ scale: 0 }, { supports: 'false' }, { brimMode: 'never' }, { addPlinth: 1 }]) {
    assert.equal((await post('printability', changes)).status, 400);
  }
  assert.equal((await fetch(url + 'printability', { method: 'POST' })).status, 400);
});

test('the shared scale and risk panel exposes all warnings, mode choices and updated dimensions', () => {
  const config = settings({ brimMode: 'off', supports: false, scale: 0.65, rotationZ: 90 });
  const result = slice(toy, config);
  const changes: Partial<SliceSettings>[] = [];
  const view = PrintabilityControls({ settings: config, onChange: patch => changes.push(patch),
    check: result, stats: null, checkError: null });
  const html = renderToStaticMarkup(view);
  assert.match(html, /High risk/);
  assert.match(html, /20.8.*×.*10.4.*×.*24 mm/);
  assert.match(html, /37.6.*mm²/);
  assert.match(html, /on the bed · 5 islands/);
  const rounded = slice(mesh(new THREE.SphereGeometry(5, 32, 32)));
  const sphere = renderToStaticMarkup(PrintabilityControls({ settings: settings(), onChange: () => {},
    check: rounded, stats: null, checkError: null }));
  assert.match(sphere, /First layer · 1 island/);
  assert.match(html, /2.31:1/);
  for (const text of ['brim is off', 'Supports are off', 'Tall and narrow', 'Stand', 'Brim', 'Supports']) {
    assert.ok(html.includes(text), text);
  }
  const [scaleLabel, buttons, , modes] = view.props.children;
  assert.equal(scaleLabel.props.children[1].props.value, 65);
  scaleLabel.props.children[1].props.onChange({ target: { value: '87' } });
  for (const button of buttons.props.children) button.props.onClick();
  for (const label of modes.props.children) label.props.children[1].props.onChange({ target: { value: 'auto' } });
  assert.deepEqual(changes, [
    { scale: 0.87 }, { scale: 0.5 }, { scale: 0.65 }, { scale: 0.75 }, { scale: 1 },
    { brimMode: 'auto', brim: undefined }, { supports: undefined }, { addPlinth: 'auto' },
  ]);
  const next = createSliceSettings('super-smooth', 'PETG', modelSettings(config));
  assert.equal(next.scale, 0.65);
  assert.equal(next.rotationZ, 90);
  assert.equal(next.brimMode, 'off');
  assert.equal(next.supports, false);
  assert.equal(next.layerHeight, 0.12);
});
