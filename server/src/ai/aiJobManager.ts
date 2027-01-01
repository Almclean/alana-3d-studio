import { randomUUID } from 'node:crypto';
import type { AiGenerateResponse, AiGenJobStatus, AiGenPhase, AiStyle, SculptOptions } from '../../../shared/types.js';
import { generateWithAi } from './llmGenerator.js';
import { hasMesh3dProvider, startMesh3dJob } from './mesh3dApi.js';

interface InternalAiJob {
  job: AiGenJobStatus;
  startedAt: number;
  finishedAt?: number;
  controller: AbortController;
}

const MAX_JOBS = 50;
const JOB_TTL_MS = 15 * 60 * 1000;
const MAX_TRACE_EVENTS = 40;
const MAX_THOUGHT_CHARS = 3000;

const jobs = new Map<string, InternalAiJob>();

function pruneJobs(): void {
  const now = Date.now();
  for (const [id, entry] of jobs) {
    if (entry.finishedAt && now - entry.finishedAt > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }
  while (jobs.size > MAX_JOBS) {
    let oldestId: string | null = null;
    let oldestStarted = Infinity;
    for (const [id, entry] of jobs) {
      if (entry.job.status !== 'running' && entry.startedAt < oldestStarted) {
        oldestStarted = entry.startedAt;
        oldestId = id;
      }
    }
    if (!oldestId) break;
    jobs.delete(oldestId);
  }
}

function snapshot(entry: InternalAiJob): AiGenJobStatus {
  const end = entry.finishedAt ?? Date.now();
  return {
    ...entry.job,
    elapsedMs: Math.max(0, end - entry.startedAt),
    trace: entry.job.trace.map((t) => ({ ...t })),
  };
}

function pushTrace(entry: InternalAiJob, phase: AiGenPhase, message: string): void {
  const clean = message.trim();
  if (!clean) return;
  const last = entry.job.trace[entry.job.trace.length - 1];
  if (last && last.phase === phase && last.message === clean) return;
  entry.job.trace.push({
    ts: Math.max(0, Date.now() - entry.startedAt),
    phase,
    message: clean,
  });
  if (entry.job.trace.length > MAX_TRACE_EVENTS) {
    entry.job.trace.splice(0, entry.job.trace.length - MAX_TRACE_EVENTS);
  }
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

function describeResultTitle(result: AiGenerateResponse): string {
  return result.sculpt?.title || result.blueprint?.title || result.voxel?.title || result.doodle?.title || '3D Model';
}

export function startAiGenerationJob(
  prompt: string,
  style: AiStyle,
  useMesh3d = false,
  options: SculptOptions = {},
): AiGenJobStatus {
  pruneJobs();
  const jobId = randomUUID();
  const startedAt = Date.now();
  const controller = new AbortController();

  const entry: InternalAiJob = {
    startedAt,
    controller,
    job: {
      jobId,
      prompt,
      style,
      status: 'running',
      phase: 'connecting',
      elapsedMs: 0,
      thoughtText: '',
      outputChars: 0,
      thoughtTokens: 0,
      outputTokens: 0,
      chunksReceived: 0,
      trace: [{ ts: 0, phase: 'connecting', message: 'Starting AI creation…' }],
    },
  };
  jobs.set(jobId, entry);

  void (async () => {
    try {
      if (style === 'blueprint' && useMesh3d) {
        const provider = hasMesh3dProvider();
        if (provider) {
          entry.job.engine = provider;
          pushTrace(entry, 'connecting', `Starting sculpted 3D job with ${provider}…`);
          try {
            const meshJob = await startMesh3dJob(prompt, provider);
            if (controller.signal.aborted) return;
            const res: AiGenerateResponse = { mode: 'job', engine: provider, jobId: meshJob.jobId };
            entry.job.status = 'succeeded';
            entry.job.phase = 'done';
            entry.job.result = res;
            entry.finishedAt = Date.now();
            pushTrace(entry, 'done', `Queued ${provider} sculpting job ${meshJob.jobId}.`);
            return;
          } catch (e) {
            if (controller.signal.aborted) return;
            pushTrace(entry, 'fallback', `3D Mesh API unavailable (${e instanceof Error ? e.message : 'error'}) — switching to instant builder.`);
          }
        }
      }

      const result = await generateWithAi(prompt, style, {
        signal: controller.signal,
        onTrace: (phase, message, meta) => {
          if (entry.job.status !== 'running') return;
          entry.job.phase = phase;
          if (meta?.engine) entry.job.engine = meta.engine;
          if (meta?.model) entry.job.model = meta.model;
          pushTrace(entry, phase, message);
        },
        onChunk: (delta) => {
          if (entry.job.status !== 'running') return;
          if (delta.thoughtDelta || delta.outputDelta) {
            entry.job.chunksReceived += 1;
          }
          if (delta.thoughtDelta) {
            const combined = entry.job.thoughtText + delta.thoughtDelta;
            entry.job.thoughtText = combined.length > MAX_THOUGHT_CHARS
              ? combined.slice(-MAX_THOUGHT_CHARS)
              : combined;
            if (entry.job.phase === 'connecting') {
              entry.job.phase = 'thinking';
            }
          }
          if (delta.outputDelta) {
            entry.job.outputChars += delta.outputDelta.length;
            if (entry.job.phase === 'connecting' || entry.job.phase === 'thinking') {
              entry.job.phase = 'streaming';
            }
          }
          if (typeof delta.thoughtTokens === 'number' && Number.isFinite(delta.thoughtTokens)) {
            entry.job.thoughtTokens = Math.max(entry.job.thoughtTokens, delta.thoughtTokens);
          }
          if (typeof delta.outputTokens === 'number' && Number.isFinite(delta.outputTokens)) {
            entry.job.outputTokens = Math.max(entry.job.outputTokens, delta.outputTokens);
          }
        },
      }, options);

      if (controller.signal.aborted || entry.job.status === 'cancelled') return;

      entry.job.status = 'succeeded';
      entry.job.phase = 'done';
      entry.job.engine = result.engine;
      entry.job.model = result.model;
      entry.job.result = result;
      entry.finishedAt = Date.now();
      const title = describeResultTitle(result);
      const via = result.model || result.engine;
      pushTrace(entry, 'done', `Ready: "${title}" via ${via}.`);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err) || entry.job.status === 'cancelled') {
        if (entry.job.status !== 'cancelled') {
          entry.job.status = 'cancelled';
          entry.job.phase = 'cancelled';
          entry.finishedAt = Date.now();
          pushTrace(entry, 'cancelled', 'Cancelled by user.');
        }
        return;
      }
      const message = err instanceof Error ? err.message : 'AI generation failed';
      entry.job.status = 'failed';
      entry.job.phase = 'error';
      entry.job.error = message;
      entry.finishedAt = Date.now();
      pushTrace(entry, 'error', message);
    }
  })();

  return snapshot(entry);
}

export function getAiGenerationJob(jobId: string): AiGenJobStatus | null {
  const entry = jobs.get(jobId);
  if (!entry) return null;
  return snapshot(entry);
}

export function cancelAiGenerationJob(jobId: string): AiGenJobStatus | null {
  const entry = jobs.get(jobId);
  if (!entry) return null;
  if (entry.job.status === 'running') {
    entry.job.status = 'cancelled';
    entry.job.phase = 'cancelled';
    entry.finishedAt = Date.now();
    pushTrace(entry, 'cancelled', 'Cancelled by user.');
    entry.controller.abort();
  }
  return snapshot(entry);
}
