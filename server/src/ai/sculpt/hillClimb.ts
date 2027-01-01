import { setTimeout as delay } from 'node:timers/promises';
import type { SculptBlueprint, SculptChecks, SculptHistory, SculptOptions, SculptRound } from '../../../../shared/types.js';
import { runSculptCode } from './codeSandbox.js';
import { SCULPT_SYSTEM_PROMPT } from './prompt.js';
import { sanitizeSculpt } from './schema.js';
import { previewSculpt, type Preview } from './service.js';

export interface InlineImage {
  mimeType: 'image/png' | 'image/jpeg';
  data: string;
}

export type Helium = (request: {
  system: string;
  text: string;
  images: InlineImage[];
  thinkingLevel: 'high';
  signal: AbortSignal;
}) => Promise<string>;

interface Design {
  code: string;
  title?: string;
  description?: string;
  suggestedColor?: string;
  legacy?: SculptBlueprint;
}

export interface Candidate extends Preview {
  sculpt: SculptBlueprint;
}

interface Hooks {
  // Allows the CLI to exercise the exact meshing path on a local few-shot.
  initialDesign?: Pick<Design, 'code' | 'title'>;
  signal?: AbortSignal;
  onStep?: (round: number, step: 'design' | 'mesh' | 'review') => void;
  onRound?: (round: SculptRound, candidate?: Candidate) => void;
  build?: (design: Design, signal: AbortSignal) => Promise<Candidate>;
}

const reviewPrompt = `
For a VISION REVIEW, change the response contract to exactly
{"score":0,"subScores":{"silhouette":0,"flow":0,"detail":0,"printability":0},"critique":["specific visible fault and location"],"code":"complete revised JS body"}.
Score the CURRENT four-view render strictly from 0–100, never the proposed revision. Judge silhouette and proportions against the target, organic gesture and flow, sculpted detail (individual locks, carved facial planes, eye expression), and stable printable contact/overhangs. Inspect every view. Penalize generic blobs, repetition, sharp fragile tips, blocked holes and incorrect anatomy. Reserve 92+ for exceptional likeness and finish with no material flaws. Identify the top 1–4 concrete issues and fix them in the full replacement code. Keep successful features. If explicitly asked only to score, omit code.`;

export function referenceImage(raw: string): InlineImage {
  if (typeof raw !== 'string' || raw.length > 10_000_000) throw new Error('Invalid reference image.');
  const data = raw.replace(/^data:image\/(?:png|jpeg);base64,/i, '');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(data) && data.length % 4 === 0) {
    const prefix = Buffer.from(data.slice(0, 16), 'base64');
    if (prefix.length >= 8 && prefix.readUInt32BE(0) === 0x89504e47 && prefix.readUInt32BE(4) === 0x0d0a1a0a) return { mimeType: 'image/png', data };
    if (prefix[0] === 255 && prefix[1] === 216 && prefix[2] === 255) return { mimeType: 'image/jpeg', data };
  }
  throw new Error('Expected a base64 PNG or JPEG reference image.');
}

function unfence(input: string) {
  return input.trim().replace(/^```(?:javascript|js|json)?\s*/i, '').replace(/```$/, '').trim();
}

function object(text: string): Record<string, unknown> {
  const raw = JSON.parse(unfence(text));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid Helium response.');
  return raw;
}

function design(text: string): Design {
  const body = unfence(text);
  if (!body.startsWith('{')) return { code: body };
  const raw = object(body);
  if (typeof raw.code === 'string' && raw.code.trim()) {
    return {
      code: unfence(raw.code),
      title: typeof raw.title === 'string' ? raw.title.trim().slice(0, 48) : undefined,
      description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 160) : undefined,
      suggestedColor: typeof raw.suggestedColor === 'string' && /^#[0-9a-f]{6}$/i.test(raw.suggestedColor)
        ? raw.suggestedColor : undefined,
    };
  }
  // Still accept earlier studio blueprints from a cached model answer.
  const legacy = sanitizeSculpt(raw);
  if (!legacy) throw new Error('Missing sculpt code.');
  return { code: JSON.stringify(legacy), legacy: { ...legacy, flatBase: true } };
}

async function buildCandidate(d: Design, signal: AbortSignal): Promise<Candidate> {
  const sculpt = d.legacy ?? await runSculptCode(d.code, signal);
  sculpt.title = d.title || sculpt.title;
  sculpt.description = d.description || sculpt.description;
  sculpt.suggestedColor = d.suggestedColor || sculpt.suggestedColor;
  return { sculpt, ...await previewSculpt(sculpt, signal) };
}

function rating(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error('Missing or out-of-range score.');
  }
  return value;
}

function review(text: string, round: SculptRound) {
  const raw = object(text);
  const sub = raw.subScores as Record<string, unknown>;
  if (!sub || !Array.isArray(raw.critique)) throw new Error('Incomplete critique.');
  const score = rating(raw.score);
  round.subScores = {
    silhouette: rating(sub.silhouette), flow: rating(sub.flow),
    detail: rating(sub.detail), printability: rating(sub.printability),
  };
  round.critique = raw.critique.filter(v => typeof v === 'string').slice(0, 6).map(v => v.slice(0, 400));
  round.score = score;
  const revised = raw.code ?? raw.revisedCode;
  return typeof revised === 'string' ? unfence(revised) : '';
}

function structurallyPrintable(checks: SculptChecks) {
  return checks.watertight && checks.singleBody && checks.flatBase && checks.fitsBed && checks.triangleCount < 500_000;
}

/** One generation, then a combined critique/rewrite per rendered round.
 * A score belongs only to the image sent in that call. Keep just the best
 * printable candidate in memory and never cache intermediate STLs. */
export async function runHillClimb(prompt: string, options: SculptOptions, helium: Helium | undefined, hooks: Hooks = {}) {
  hooks.signal?.throwIfAborted();
  const start = performance.now();
  const rounds = options.refine === true ? Math.min(8, Math.max(1, Math.floor(options.maxRounds ?? 5))) : 1;
  const limit = Math.max(1, Math.min(600_000, options.timeLimitMs ?? 240_000));
  const reference = options.refine && options.referenceImageBase64 ? [referenceImage(options.referenceImageBase64)] : [];
  const history: SculptHistory = { rounds: [], apiCalls: 0, elapsedMs: 0, stop: 'rounds', bestRound: null };
  let best: Candidate | undefined, bestScore = -1;
  const deadline = new AbortController();
  const signal = hooks.signal ? AbortSignal.any([hooks.signal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(), limit);
  // The signal cancels real I/O and workers. Racing it also bounds a
  // provider that never settles, even after cancellation.
  async function bounded<T>(startWork: () => Promise<T>): Promise<T> {
    if (performance.now() - start >= limit) deadline.abort();
    signal.throwIfAborted();
    let cancel: () => void;
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
    });
    try {
      return await Promise.race([aborted, startWork()]);
    } finally {
      signal.removeEventListener('abort', cancel!);
    }
  }
  const target = 'Target request ' + JSON.stringify(prompt);
  let current: Design | undefined = hooks.initialDesign;
  let repair = '';
  try {
    for (let i = 0; i < rounds; i++) {
      const began = performance.now();
      const round: SculptRound = { round: i, score: null, critique: [], elapsedMs: 0, apiCalls: 0 };
      history.rounds.push(round);
      let candidate: Candidate | undefined;
      let stage: 'design' | 'mesh' | 'review' = 'design';
      const request = (text: string, png?: Uint8Array) => {
        const images: InlineImage[] = png
          ? [{ mimeType: 'image/png', data: Buffer.from(png).toString('base64') }, ...reference] : reference;
        hooks.onStep?.(i, stage);
        return bounded(() => {
          if (!helium) throw new Error('No Helium provider.');
          history.apiCalls++;
          round.apiCalls++;
          return helium({
            system: SCULPT_SYSTEM_PROMPT + (png ? reviewPrompt : ''),
            text, images, thinkingLevel: 'high', signal,
          });
        });
      };
      try {
        if (!current) {
          const reply = await request(target + (reference.length ? '\nAttached image is the desired reference.' : '') + repair);
          current = design(reply);
        }
        stage = 'mesh';
        hooks.onStep?.(i, stage);
        const input = current;
        candidate = await bounded(() => (hooks.build ?? buildCandidate)(input, signal));
        const { checks, meshMs, renderMs, png } = candidate;
        Object.assign(round, { checks, meshMs, renderMs });
        if (!options.refine) {
          history.stop = structurallyPrintable(checks) ? 'single' : 'invalid';
          break;
        }
        stage = 'review';
        const reviewText = [
          target, 'VISION REVIEW. First image is the current sculpt. Top row front and front-left, bottom row right and back/top.',
          reference.length ? 'Second image is the target reference.' : '',
          'Measured checks ' + JSON.stringify(checks),
          'Current design ' + current.code,
          i + 1 === rounds ? 'Only score and critique this final render.' : 'Give full revised code for the next render.',
        ].join('\n');
        const reviewRender = async () => review(await request(reviewText, png), round);
        let revised: string;
        try {
          revised = await reviewRender();
        } catch (error) {
          signal.throwIfAborted();
          const status = error instanceof Error && 'status' in error ? error.status : undefined;
          if (!helium || (typeof status === 'number' && status < 500 && status !== 408 && status !== 429)) throw error;
          await delay(1500, undefined, { signal });
          revised = await reviewRender();
        }
        if (checks.valid && round.score !== null && round.score >= 92) { history.stop = 'score'; break; }
        if (i + 1 < rounds) {
          if (!revised) { history.stop = 'provider'; round.error = 'Missing revised code.'; break; }
          current = { ...current, code: revised, legacy: undefined };
        }
      } catch {
        hooks.signal?.throwIfAborted();
        if (deadline.signal.aborted) {
          history.stop = 'timeout';
          round.error = 'Time limit reached.';
          break;
        }
        if (stage !== 'mesh') {
          history.stop = 'provider';
          round.error = stage === 'design' ? 'Generation failed.' : 'Vision review failed.';
          break;
        }
        round.error = 'Program or mesh failed validation.';
        repair = '\nRebuild this failed program with simpler connected, printable geometry.\n' + (current?.code ?? '');
        current = undefined;
      } finally {
        // Keep an unscored mesh on review failure. Validity takes priority over score.
        if (candidate && structurallyPrintable(candidate.checks)) {
          const score = round.score ?? -1;
          if (!best || (candidate.checks.valid && !best.checks.valid) ||
              (candidate.checks.valid === best.checks.valid && score > bestScore)) {
            best = candidate;
            bestScore = score;
            history.bestRound = i;
          }
        }
        round.elapsedMs = Math.round(performance.now() - began);
        hooks.onRound?.(round, candidate);
      }
      if (performance.now() - start >= limit) { history.stop = 'timeout'; break; }
    }
    if (!best && history.stop === 'rounds') history.stop = 'invalid';
    history.elapsedMs = Math.round(performance.now() - start);
    return { best, history };
  } finally {
    clearTimeout(timer);
  }
}
