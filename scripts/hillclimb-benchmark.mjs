#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createSliceSettings } from '../server/dist/shared/presets.js';
import { TINA2_PLUS_SPECS } from '../server/dist/shared/types.js';
import { heliumClient } from '../server/dist/server/src/ai/llmGenerator.js';
import { runHillClimb } from '../server/dist/server/src/ai/sculpt/hillClimb.js';
import { PROCEDURAL_EXAMPLES } from '../server/dist/server/src/ai/sculpt/prompt.js';
import { sliceWithBuiltin } from '../server/dist/server/src/slicer/builtinSlicer.js';
import { parseBinaryStl } from '../server/dist/server/src/slicer/stlParser.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' }, rounds: { type: 'string', default: '5' },
    'time-limit-ms': { type: 'string', default: '240000' },
    offline: { type: 'boolean' }, help: { type: 'boolean' },
  },
});
const output = values.out ?? positionals[0];
const maxRounds = Number(values.rounds), timeLimitMs = Number(values['time-limit-ms']);
if (!output || values.help || !Number.isInteger(maxRounds) || maxRounds < 5 || maxRounds > 8 ||
    !Number.isInteger(timeLimitMs) || timeLimitMs < 1 || timeLimitMs > 600_000) {
  console.log('Usage: node scripts/hillclimb-benchmark.mjs OUTPUT [--rounds 5..8] [--time-limit-ms 240000] [--offline]');
  process.exit(values.help ? 0 : 2);
}

const prompts = [
  ['horse', 'cute horse with a keyring loop', 'horse_reference_photo.jpg'],
  ['cat', 'cat wearing a crown'],
  ['unicorn', 'unicorn'],
  ['pikachu', 'Pikachu', 'pikachu_reference.png'], // Personal home use only.
];
const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const root = resolve(output);
const summary = { offline: Boolean(values.offline), apiCalls: 0, results: [] };

function configure() {
  if (values.offline) return;
  // Intentionally read-only. Avoid loadSettings(), which creates studio data directories.
  const settings = JSON.parse(readFileSync(join(homedir(), 'alana-3d-studio/data/settings.json'), 'utf8'));
  if (typeof settings.geminiApiKey !== 'string' || !settings.geminiApiKey.trim()) throw new Error();
  return heliumClient(settings.geminiApiKey);
}

function checkSlice(bytes) {
  const mesh = parseBinaryStl(Buffer.from(bytes));
  const { layerCount, estimatedSeconds, filamentMm, filamentGrams, fitsBed, warnings } =
    sliceWithBuiltin(mesh, createSliceSettings('balanced', 'PLA'), { machineType: TINA2_PLUS_SPECS.defaultMachineType });
  return { engine: 'builtin', layerCount, estimatedSeconds, filamentMm, filamentGrams, fitsBed, warnings,
    valid: fitsBed && layerCount > 0 && estimatedSeconds > 0 && filamentMm > 0 };
}

async function run() {
  const helium = configure();
  mkdirSync(root, { recursive: true });
  for (const [name, prompt, file] of prompts) {
    const example = PROCEDURAL_EXAMPLES.find(e => e.prompt === prompt);
    if (!helium && !example) continue;
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    const result = { name, prompt, apiCalls: 0, success: false };
    summary.results.push(result);
    try {
      const referenceImageBase64 = helium && file
        ? readFileSync(join(homedir(), 'alana-sculpt-work', file)).toString('base64') : undefined;
      const { best, history } = await runHillClimb(prompt, {
        refine: Boolean(helium), maxRounds, timeLimitMs, referenceImageBase64,
      }, helium, {
        initialDesign: helium ? undefined : example,
        onRound(round, candidate) {
          result.apiCalls += round.apiCalls;
          if (candidate) writeFileSync(join(dir, `round-${round.round}.png`), candidate.png);
          save(join(dir, `round-${round.round}.json`), round);
        },
      });
      save(join(dir, 'history.json'), history);
      result.bestRound = history.bestRound;
      result.score = history.rounds[history.bestRound]?.score ?? null;
      result.stop = history.stop;
      if (best) {
        writeFileSync(join(dir, 'best.stl'), best.stl);
        writeFileSync(join(dir, 'best.png'), best.png);
        save(join(dir, 'checks.json'), best.checks);
        const slice = checkSlice(best.stl);
        save(join(dir, 'slice.json'), slice);
        result.success = slice.valid;
      }
    } catch {
      // Never log provider bodies, request headers, configuration or generated code.
      result.error = 'Check the reference file, sandbox, output directory and slicer.';
    }
    summary.apiCalls += result.apiCalls;
    save(join(root, 'summary.json'), summary);
    console.log(`${name} · ${result.success ? 'passed' : 'failed'} · ${result.apiCalls} Helium calls`);
    if (!result.success) process.exitCode = 1;
  }
  console.log(`Total Helium calls · ${summary.apiCalls}`);
}
run().catch(() => {
  console.error('Benchmark unavailable. Check the build, output directory and Gemini settings.');
  process.exitCode = 1;
});
