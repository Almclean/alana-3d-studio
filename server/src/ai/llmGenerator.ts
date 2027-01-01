import { createHash } from 'node:crypto';
import type {
  AiGenerateResponse,
  AiGenPhase,
  AiStyle,
  SculptBlueprint,
  SculptHistory,
  SculptOptions,
  Blueprint3D,
  DoodleModel,
  GeminiModelsResponse,
  GeminiTestResult,
  GeminiThinkingLevel,
  VoxelModel,
} from '../../../shared/types.js';
import { routeAiStyle, wantsLettering } from '../../../shared/aiStyle.js';
import { sanitizeSculpt } from './sculpt/schema.js';
import { cacheMesh, generateSculptMesh } from './sculpt/service.js';
import { composeOfflineSculpt } from './sculpt/templates.js';
import { SCULPT_JSON_PROMPT } from './sculpt/prompt.js';
import { runHillClimb, type Helium, type InlineImage } from './sculpt/hillClimb.js';
import { loadSettings } from '../config/settingsStore.js';
import { sanitizeBlueprint, sanitizeDoodleModel, sanitizeVoxelModel } from './blueprintSchema.js';
import { composeOfflineBlueprint, composeOfflineDoodle, composeOfflineVoxel } from './offlineComposer.js';

export interface AiGenerationCallbacks {
  signal?: AbortSignal;
  onTrace?: (
    phase: AiGenPhase,
    message: string,
    meta?: { engine?: AiGenerateResponse['engine']; model?: string },
  ) => void;
  onChunk?: (delta: {
    thoughtDelta?: string;
    outputDelta?: string;
    thoughtTokens?: number;
    outputTokens?: number;
  }) => void;
}

export const DEFAULT_GEMINI_MODELS = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
  'gemini-2.5-flash-lite',
] as const;

const NON_TEXT_MODEL_PATTERN =
  /(embedding|aqa|imagen|veo|lyria|tts|audio|live|transcribe|robotics|decision|omni|genie|image|vision|computer-use|deep-research)/i;

const workingModelCache = new Map<string, string>();

export function clearGeminiModelCache(): void {
  workingModelCache.clear();
}

function normalizeModelId(id: string): string {
  return id.trim().replace(/^models\//i, '');
}

function getCacheKey(apiKey: string, preferred: string): string {
  const keyHash = createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
  return `${keyHash}:${preferred}`;
}

async function parseApiError(res: Response, provider: string): Promise<string> {
  const raw = await res.text().catch(() => '');
  let detail = '';
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: unknown } | string };
      if (parsed && typeof parsed.error === 'object' && typeof parsed.error?.message === 'string') {
        detail = parsed.error.message;
      } else if (typeof parsed?.error === 'string') {
        detail = parsed.error;
      } else {
        detail = raw;
      }
    } catch {
      detail = raw;
    }
  }
  const compact = detail.replace(/\s+/g, ' ').trim().slice(0, 200);
  return compact ? `${provider} HTTP ${res.status}: ${compact}` : `${provider} HTTP ${res.status}`;
}

interface GeminiResponsePart {
  text?: string;
  thought?: boolean;
}

interface GeminiGenerateJson {
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: GeminiResponsePart[];
    };
  }>;
  usageMetadata?: {
    thoughtsTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

function makeAbortError(message = 'Cancelled by user.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function supportsThinkingLevel(modelId: string): boolean {
  return /^gemini-(helium|4-|3(\.\d+)?-)/i.test(modelId);
}

function mapThinkingLevel(level?: GeminiThinkingLevel): 'LOW' | 'MEDIUM' | 'HIGH' | undefined {
  if (level === 'low') return 'LOW';
  if (level === 'medium') return 'MEDIUM';
  if (level === 'high') return 'HIGH';
  return undefined;
}

function isThinkingConfigError(status: number, message: string): boolean {
  return (
    status === 400 &&
    !/api[\s_-]*key/i.test(message) &&
    /(thinkingConfig|thinking_config|thinkingLevel|thinking_level|includeThoughts|include_thoughts)/i.test(message)
  );
}

function isResponseMimeError(status: number, message: string): boolean {
  return (
    status === 400 &&
    !/api[\s_-]*key/i.test(message) &&
    /(responseMimeType|response_mime_type|generationConfig|json\s*mode)/i.test(message)
  );
}

type GeminiConfigMode = 'full' | 'jsonOnly' | 'bare';

function buildGeminiBody(
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  configMode: GeminiConfigMode,
  thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH',
  includeThoughts?: boolean,
  maxOutputTokens?: number,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ parts: [{ text: userPrompt }] }],
  };
  if (configMode === 'full') {
    const genConfig: Record<string, unknown> = { responseMimeType: 'application/json' };
    if (supportsThinkingLevel(modelId)) {
      const thinkingConfig: Record<string, unknown> = {};
      if (includeThoughts) thinkingConfig.includeThoughts = true;
      if (thinkingLevel) thinkingConfig.thinkingLevel = thinkingLevel;
      if (Object.keys(thinkingConfig).length > 0) {
        genConfig.thinkingConfig = thinkingConfig;
      }
    }
    body.generationConfig = genConfig;
  } else if (configMode === 'jsonOnly') {
    body.generationConfig = { responseMimeType: 'application/json' };
  }
  if (maxOutputTokens && configMode !== 'bare') {
    (body.generationConfig as Record<string, unknown>).maxOutputTokens = maxOutputTokens;
  }
  return body;
}

const BLUEPRINT_SYSTEM_PROMPT = `You are a 3D toy designer for an 8-12 year old girl using an Entina Tina 2 Plus v3 FDM 3D printer (build volume 100x110x100mm, Y-up preview space where Y=0 is the heated bed).
Return ONLY valid JSON matching this schema (no markdown fences):
{
  "title": string (short playful name),
  "description": string,
  "category": "figurine" | "toy" | "holder" | "keychain" | "castle" | "decor",
  "autoBase": boolean (true for standing figurines so they stick well),
  "suggestedColor": "#hex",
  "parts": [
    {
      "name": string,
      "type": "box" | "roundedBox" | "cylinder" | "cone" | "sphere" | "torus" | "prism" | "heart" | "star" | "cloud" | "crownRing" | "twistedCup" | "text3d",
      "position": [x, y, z] (in mm, Y>=0, resting on or overlapping adjacent parts!),
      "rotation": [rx, ry, rz] (degrees),
      "scale": [sx, sy, sz],
      "size": [w, h, d] (for box/roundedBox/cloud),
      "radius": number, "radiusTop": number, "radiusBottom": number, "height": number,
      "tube": number, "points": number, "outerRadius": number, "innerRadius": number, "depth": number,
      "wallThickness": number, "twistDegrees": number, "bottomThickness": number,
      "text": string (for text3d), "fontSize": number
    }
  ]
}
For name tags or lettering include a text3d part with the exact requested text on a solid plaque. Make sure every part overlaps its neighbors solidly so the whole model prints as one connected sturdy piece inside ~65x65x75mm.`;

const VOXEL_SYSTEM_PROMPT = `Design a cute 3D-printable voxel sculpture (like Minecraft blocks) for a kid's 3D printer.
Return ONLY valid JSON: { "title": string, "description": string, "voxelSize": 5, "suggestedColor": "#hex", "voxels": [[x,y,z], ...] }
Constraints: x,z in -6..6, y in 0..12, EVERY voxel must touch another voxel or y=0 so nothing floats, 25 to 180 voxels.`;

const DOODLE_SYSTEM_PROMPT = `Draw a simple bold single-line cartoon icon on a 0..100 2D canvas (50,50 is center).
Return ONLY valid JSON: { "title": string, "description": string, "mode": "relief"|"cutter"|"charm", "suggestedColor": "#hex", "strokes": [{ "width": 6, "points": [[x,y], ...] }] }`;

function extractJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) return JSON.parse(m[0]);
  throw new Error('Model did not return valid JSON.');
}

type SingleGeminiResult =
  | { ok: true; text: string; model: string }
  | { ok: false; status: number; message: string };

interface SingleGeminiParams {
  apiKey: string;
  modelId: string;
  sculptImages?: InlineImage[];
  systemPrompt: string;
  userPrompt: string;
  stream: boolean;
  thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  includeThoughts: boolean;
  totalTimeoutMs: number;
  idleTimeoutMs: number;
  maxOutputTokens?: number;
  callbacks?: AiGenerationCallbacks;
}

async function callGeminiSingleModel(params: SingleGeminiParams): Promise<SingleGeminiResult> {
  const {
    apiKey,
    modelId,
    systemPrompt,
    userPrompt,
    stream,
    thinkingLevel,
    includeThoughts,
    totalTimeoutMs,
    idleTimeoutMs,
    callbacks,
  } = params;

  const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:${action}`;

  const attemptController = new AbortController();
  let abortReason: 'user' | 'total' | 'idle' | null = null;

  const onUserAbort = () => {
    abortReason = 'user';
    attemptController.abort();
  };
  if (callbacks?.signal) {
    if (callbacks.signal.aborted) {
      throw makeAbortError();
    }
    callbacks.signal.addEventListener('abort', onUserAbort, { once: true });
  }

  const totalTimer = setTimeout(() => {
    abortReason = 'total';
    attemptController.abort();
  }, totalTimeoutMs);

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (stream && idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        abortReason = 'idle';
        attemptController.abort();
      }, idleTimeoutMs);
    }
  };

  const cleanup = () => {
    clearTimeout(totalTimer);
    if (idleTimer) clearTimeout(idleTimer);
    callbacks?.signal?.removeEventListener('abort', onUserAbort);
  };

  const send = async (configMode: GeminiConfigMode) => {
    resetIdleTimer();
    const body = buildGeminiBody(modelId, systemPrompt, userPrompt, configMode, thinkingLevel, includeThoughts, params.maxOutputTokens);
    if (params.sculptImages?.length) {
      body.contents = [{ parts: [{ text: userPrompt }, ...params.sculptImages.map(inlineData => ({ inlineData }))] }];
    }
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: attemptController.signal,
    });
  };

  try {
    let configMode: GeminiConfigMode = 'full';
    let res = await send(configMode);

    // Sculpt reviews must always use HIGH and count each outbound call.
    // Never downgrade or retry a model request behind the loop's back.
    if (params.sculptImages && !res.ok) {
      await res.body?.cancel();
      return { ok: false, status: res.status, message: 'Helium sculpt request failed.' };
    }
    for (let step = 0; step < 2 && !res.ok; step++) {
      const msg = await parseApiError(res, 'Gemini');
      if (configMode === 'full' && isThinkingConfigError(res.status, msg)) {
        configMode = 'jsonOnly';
        callbacks?.onTrace?.('connecting', `Retrying ${modelId} without thinkingConfig…`, { engine: 'gemini', model: modelId });
        res = await send(configMode);
        continue;
      }
      if ((configMode === 'full' || configMode === 'jsonOnly') && isResponseMimeError(res.status, msg)) {
        configMode = 'bare';
        callbacks?.onTrace?.('connecting', `Retrying ${modelId} without JSON mode config…`, { engine: 'gemini', model: modelId });
        res = await send(configMode);
        continue;
      }
      return { ok: false, status: res.status, message: msg };
    }

    if (!res.ok) {
      const msg = await parseApiError(res, 'Gemini');
      return { ok: false, status: res.status, message: msg };
    }

    let answerText = '';
    let truncated = false;
    let sawThought = false;
    let sawOutput = false;

    const processChunk = (chunk: GeminiGenerateJson) => {
      if (chunk.candidates?.[0]?.finishReason === 'MAX_TOKENS') truncated = true;
      const parts = chunk.candidates?.[0]?.content?.parts ?? [];
      for (const p of parts) {
        if (typeof p.text !== 'string' || !p.text) continue;
        if (p.thought === true) {
          if (!sawThought) {
            sawThought = true;
            callbacks?.onTrace?.('thinking', `${modelId} is thinking…`, { engine: 'gemini', model: modelId });
          }
          callbacks?.onChunk?.({ thoughtDelta: p.text });
        } else {
          if (!sawOutput) {
            sawOutput = true;
            callbacks?.onTrace?.('streaming', `Receiving design from ${modelId}…`, { engine: 'gemini', model: modelId });
          }
          answerText += p.text;
          callbacks?.onChunk?.({ outputDelta: p.text });
        }
      }
      const usage = chunk.usageMetadata;
      if (usage && (typeof usage.thoughtsTokenCount === 'number' || typeof usage.candidatesTokenCount === 'number')) {
        callbacks?.onChunk?.({
          thoughtTokens: typeof usage.thoughtsTokenCount === 'number' ? usage.thoughtsTokenCount : undefined,
          outputTokens: typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : undefined,
        });
      }
    };

    const parseSseLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      try {
        const chunk = JSON.parse(payload) as GeminiGenerateJson;
        processChunk(chunk);
      } catch {
        // Ignore malformed/partial heartbeat events
      }
    };

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isSse = stream && (contentType.includes('text/event-stream') || !contentType.includes('application/json'));

    if (isSse && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      try {
        while (true) {
          resetIdleTimer();
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              parseSseLine(line);
            }
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          const trimmed = buffer.trim();
          if (trimmed.startsWith('data:')) {
            for (const line of trimmed.split(/\r?\n/)) parseSseLine(line);
          } else {
            try {
              processChunk(JSON.parse(trimmed) as GeminiGenerateJson);
            } catch {
              // ignore trailing non-JSON buffer
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else if (res.body || typeof res.json === 'function') {
      const rawText = await res.text();
      if (rawText.trim().startsWith('data:')) {
        for (const line of rawText.split(/\r?\n/)) parseSseLine(line);
      } else if (rawText.trim()) {
        processChunk(JSON.parse(rawText) as GeminiGenerateJson);
      }
    }

    if (truncated) throw new Error('Gemini reached its output limit.');
    return { ok: true, text: answerText.trim(), model: modelId };
  } catch (err) {
    if (abortReason === 'user' || callbacks?.signal?.aborted) {
      throw makeAbortError();
    }
    if (abortReason === 'idle') {
      throw new Error(`Gemini stream timed out after ${Math.round(idleTimeoutMs / 1000)}s with no data`);
    }
    if (abortReason === 'total') {
      throw new Error(`Gemini timed out after ${Math.round(totalTimeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    cleanup();
  }
}

function modelFamilyRank(id: string): number {
  if (id.includes('helium')) return 0;
  if (id.startsWith('gemini-4-')) return 1;
  if (id.includes('flash-lite')) return 2;
  if (id.includes('flash')) return 3;
  return 4;
}

function parseVersionTuple(id: string): [number, number] {
  const m = id.match(/^gemini-(\d+)(?:\.(\d+))?/i);
  if (!m) return [0, 0];
  return [Number(m[1]) || 0, Number(m[2]) || 0];
}

interface GeminiModelsListJson {
  models?: Array<{
    name?: string;
    displayName?: string;
    supportedGenerationMethods?: string[];
  }>;
}

export async function listAvailableGeminiModels(apiKey: string): Promise<GeminiModelsResponse> {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey) {
    return { ok: false, models: [], error: 'Enter a Gemini API key first (or save one).' };
  }
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      method: 'GET',
      headers: { 'x-goog-api-key': cleanKey },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      return { ok: false, models: [], error: await parseApiError(res, 'Gemini') };
    }
    const data = await res.json() as GeminiModelsListJson;
    const byId = new Map<string, { id: string; displayName: string }>();
    for (const m of data.models ?? []) {
      if (!Array.isArray(m.supportedGenerationMethods) || !m.supportedGenerationMethods.includes('generateContent')) {
        continue;
      }
      const id = normalizeModelId(m.name || '');
      if (!id.startsWith('gemini-') || NON_TEXT_MODEL_PATTERN.test(id) || byId.has(id)) {
        continue;
      }
      byId.set(id, { id, displayName: (m.displayName || '').trim() || id });
    }

    const sorted = Array.from(byId.values()).sort((a, b) => {
      const famDiff = modelFamilyRank(a.id) - modelFamilyRank(b.id);
      if (famDiff !== 0) return famDiff;
      const aUnstable = /-(exp|preview)/i.test(a.id) ? 1 : 0;
      const bUnstable = /-(exp|preview)/i.test(b.id) ? 1 : 0;
      if (aUnstable !== bUnstable) return aUnstable - bUnstable;
      const [aMaj, aMin] = parseVersionTuple(a.id);
      const [bMaj, bMin] = parseVersionTuple(b.id);
      if (bMaj !== aMaj) return bMaj - aMaj;
      if (bMin !== aMin) return bMin - aMin;
      return a.id.localeCompare(b.id);
    });
    return { ok: true, models: sorted };
  } catch (e) {
    return { ok: false, models: [], error: e instanceof Error ? e.message : 'Could not fetch Gemini models.' };
  }
}

async function discoverGeminiModels(apiKey: string, excludeSet: Set<string>): Promise<string[]> {
  const res = await listAvailableGeminiModels(apiKey);
  if (!res.ok) return [];
  return res.models
    .map((m) => m.id)
    .filter((id) => !excludeSet.has(id))
    .slice(0, 3);
}

export interface CallGeminiOptions {
  preferredModel?: string;
  allowFallbackOnExplicit?: boolean;
  stream?: boolean;
  thinkingLevel?: GeminiThinkingLevel;
  includeThoughts?: boolean;
  totalTimeoutMs?: number;
  idleTimeoutMs?: number;
  maxOutputTokens?: number;
  callbacks?: AiGenerationCallbacks;
}

async function callGemini(
  apiKey: string,
  systemPrompt: string,
  userPrompt: string,
  options?: CallGeminiOptions,
): Promise<{ text: string; model: string }> {
  const cleanKey = apiKey.trim();
  const preferred = normalizeModelId(options?.preferredModel || 'auto') || 'auto';
  const allowFallback = preferred === 'auto' || options?.allowFallbackOnExplicit !== false;
  const stream = options?.stream ?? false;
  const mappedThinking = mapThinkingLevel(options?.thinkingLevel);
  const includeThoughts = options?.includeThoughts ?? false;
  const totalTimeoutMs = options?.totalTimeoutMs ?? 300_000;
  const idleTimeoutMs = options?.idleTimeoutMs ?? 90_000;
  const callbacks = options?.callbacks;
  const cacheKey = getCacheKey(cleanKey, preferred);
  const cached = workingModelCache.get(cacheKey);

  const initialList: string[] = [];
  if (preferred === 'auto') {
    if (cached) initialList.push(cached);
    initialList.push(...DEFAULT_GEMINI_MODELS);
  } else if (!allowFallback) {
    initialList.push(preferred);
  } else {
    initialList.push(preferred);
    if (cached) initialList.push(cached);
    initialList.push(...DEFAULT_GEMINI_MODELS);
  }

  const candidates = Array.from(new Set(initialList));
  const tried = new Set<string>();
  let lastError = '';
  let sawRetryable = false;

  const tryList = async (models: string[]): Promise<{ text: string; model: string } | null> => {
    for (const modelId of models) {
      if (tried.has(modelId)) continue;
      if (callbacks?.signal?.aborted) throw makeAbortError();
      tried.add(modelId);
      const levelNote = supportsThinkingLevel(modelId) && mappedThinking
        ? ` (thinking: ${mappedThinking.toLowerCase()})`
        : '';
      callbacks?.onTrace?.('connecting', `Connecting to ${modelId}${levelNote}…`, { engine: 'gemini', model: modelId });

      let result: SingleGeminiResult;
      try {
        result = await callGeminiSingleModel({
          apiKey: cleanKey,
          modelId,
          systemPrompt,
          userPrompt,
          stream,
          thinkingLevel: mappedThinking,
          includeThoughts,
          totalTimeoutMs,
          idleTimeoutMs,
          maxOutputTokens: options?.maxOutputTokens,
          callbacks,
        });
      } catch (err) {
        if (isAbortError(err) || callbacks?.signal?.aborted) {
          throw makeAbortError();
        }
        throw err;
      }

      if (result.ok) {
        workingModelCache.set(cacheKey, modelId);
        return { text: result.text, model: modelId };
      }
      if (result.status === 401 || result.status === 403 || result.status === 400) {
        throw new Error(result.message);
      }
      if (result.status === 404 || result.status === 429 || result.status === 503) {
        if (workingModelCache.get(cacheKey) === modelId) {
          workingModelCache.delete(cacheKey);
        }
        sawRetryable = true;
        lastError = result.message;
        callbacks?.onTrace?.('connecting', `${modelId} returned HTTP ${result.status} — trying next model…`, { engine: 'gemini', model: modelId });
        continue;
      }
      throw new Error(result.message);
    }
    return null;
  };

  const firstHit = await tryList(candidates);
  if (firstHit) return firstHit;

  if (sawRetryable && allowFallback) {
    if (callbacks?.signal?.aborted) throw makeAbortError();
    callbacks?.onTrace?.('connecting', 'Checking available models via /v1beta/models…', { engine: 'gemini' });
    const discovered = await discoverGeminiModels(cleanKey, tried);
    const secondHit = await tryList(discovered);
    if (secondHit) return secondHit;
  }

  throw new Error(lastError || 'No compatible Gemini model was available for this API key.');
}

export async function testGeminiConnection(apiKey: string, preferredModel = 'gemini-helium'): Promise<GeminiTestResult> {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey) {
    return { ok: false, message: 'Enter a Gemini API key first (or save one).' };
  }
  const preferred = normalizeModelId(preferredModel || 'gemini-helium') || 'gemini-helium';
  try {
    const { model } = await callGemini(cleanKey, 'Return only valid JSON: {"ok":true}', 'Ping', {
      preferredModel: preferred,
      allowFallbackOnExplicit: preferred === 'auto',
      stream: false,
      thinkingLevel: 'low',
      includeThoughts: false,
      totalTimeoutMs: 30_000,
    });
    return { ok: true, model, message: `Connected! Using ${model}` };
  } catch (e) {
    let message = e instanceof Error ? e.message : 'Could not connect to Gemini.';
    if (preferred !== 'auto' && /HTTP 404\b/.test(message)) {
      message = `${message} Try switching Gemini Model to Auto.`;
    }
    return { ok: false, message };
  }
}

async function callOpenAI(
  apiKey: string,
  systemPrompt: string,
  userPrompt: string,
  callbacks?: AiGenerationCallbacks,
): Promise<{ text: string; model: string }> {
  const model = 'gpt-4o-mini';
  callbacks?.onTrace?.('connecting', `Connecting to OpenAI (${model})…`, { engine: 'openai', model });

  const attemptController = new AbortController();
  let timedOut = false;
  const onUserAbort = () => attemptController.abort();
  if (callbacks?.signal) {
    if (callbacks.signal.aborted) throw makeAbortError();
    callbacks.signal.addEventListener('abort', onUserAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    attemptController.abort();
  }, 90_000);

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.7,
      }),
      signal: attemptController.signal,
    });
    if (!res.ok) throw new Error(await parseApiError(res, 'OpenAI'));
    const json = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
    const text = json.choices?.[0]?.message?.content || '';
    callbacks?.onChunk?.({ outputDelta: text });
    return { text, model };
  } catch (err) {
    if (callbacks?.signal?.aborted) throw makeAbortError();
    if (timedOut) throw new Error('OpenAI timed out after 90s');
    throw err;
  } finally {
    clearTimeout(timer);
    callbacks?.signal?.removeEventListener('abort', onUserAbort);
  }
}

export function heliumClient(apiKey: string, callbacks?: AiGenerationCallbacks): Helium {
  return async ({ system, text, images, thinkingLevel, signal }) => {
    const result = await callGeminiSingleModel({
      apiKey: apiKey.trim(), modelId: 'gemini-helium',
      systemPrompt: system, userPrompt: text, sculptImages: images, stream: true,
      thinkingLevel: mapThinkingLevel(thinkingLevel), includeThoughts: false, maxOutputTokens: 32_768,
      totalTimeoutMs: 240_000, idleTimeoutMs: 120_000, callbacks: { ...callbacks, signal },
    });
    if (!result.ok) throw Object.assign(new Error('Helium sculpt request failed.'), { status: result.status });
    return result.text;
  };
}

export async function generateWithAi(
  prompt: string,
  requestedStyle: AiStyle,
  callbacks?: AiGenerationCallbacks,
  options: SculptOptions = {},
): Promise<AiGenerateResponse> {
  const settings = loadSettings();
  const style = routeAiStyle(prompt, requestedStyle);
  const sysPrompt = {
    sculpt: SCULPT_JSON_PROMPT,
    blueprint: BLUEPRINT_SYSTEM_PROMPT,
    voxel: VOXEL_SYSTEM_PROMPT,
    doodle: DOODLE_SYSTEM_PROMPT,
  }[style];

  const meshSculpt = async (sculpt: SculptBlueprint, engine: AiGenerateResponse['engine'], model?: string): Promise<AiGenerateResponse> => {
    callbacks?.onTrace?.('meshing', `Blending ${sculpt.parts.length} clay shapes and checking the surface…`, { engine, model });
    const mesh = await generateSculptMesh(sculpt, callbacks?.signal);
    return { mode: 'sculpt', engine, model, sculpt, ...mesh };
  };

  let sculptHistory: SculptHistory | undefined;
  const tryProvider = async (engine: 'gemini' | 'openai', key: string): Promise<AiGenerateResponse | null> => {
    if (engine === 'gemini' && style === 'sculpt') {
      const model = 'gemini-helium';
      const { best, history } = await runHillClimb(prompt, options, heliumClient(key, callbacks), {
        signal: callbacks?.signal,
        onStep(round, step) {
          const message = step === 'mesh' ? 'Sculpting, checking and rendering four views'
            : step === 'review' ? 'Reviewing the four views with Helium Vision' : 'Designing with Gemini Helium';
          callbacks?.onTrace?.(step === 'mesh' ? 'meshing' : 'connecting',
            `${message} · round ${round + 1}…`, { engine, model });
        },
        onRound(round) {
          if (round.score !== null) {
            callbacks?.onTrace?.('parsing', `Round ${round.round + 1} scored ${round.score}/100${round.checks?.valid ? '.' : ' but failed print checks.'}`);
          }
        },
      });
      sculptHistory = history;
      if (!best) return null;
      return {
        mode: 'sculpt', engine, model, sculpt: best.sculpt, stats: best.stats,
        stlUrl: cacheMesh(best.stl), sculptHistory,
        note: history.stop === 'provider' || history.stop === 'timeout'
          ? 'AI Vision stopped early. Kept the best printable sculpt available.' : undefined,
      };
    }
    const { text: rawText, model } = engine === 'gemini'
      ? await callGemini(key, sysPrompt, prompt, {
        preferredModel: settings.geminiModel,
        stream: true,
        thinkingLevel: settings.geminiThinkingLevel,
        includeThoughts: true,
        maxOutputTokens: style === 'sculpt' ? 16_384 : undefined,
        totalTimeoutMs: style === 'sculpt' ? 90_000 : 300_000,
        idleTimeoutMs: style === 'sculpt' ? 22_000 : 90_000,
        callbacks,
      })
      : await callOpenAI(key, sysPrompt, prompt, callbacks);
    callbacks?.onTrace?.('parsing', 'Validating 3D blueprint JSON…', { engine, model });
    const parsed = extractJson(rawText);
    if (style === 'sculpt') {
      const sculpt = sanitizeSculpt(parsed);
      if (sculpt) return meshSculpt(sculpt, engine, model);
    } else if (style === 'voxel') {
      const vox = sanitizeVoxelModel(parsed);
      if (vox) return { mode: 'voxel', engine, model, voxel: vox };
    } else if (style === 'doodle') {
      const doo = sanitizeDoodleModel(parsed);
      if (doo) return { mode: 'doodle', engine, model, doodle: doo };
    } else {
      const bp = sanitizeBlueprint(parsed);
      if (bp && (!wantsLettering(prompt) || bp.parts.some(p => p.type === 'text3d' && p.text?.trim()))) {
        return { mode: 'blueprint', engine, model, blueprint: bp };
      }
    }
    return null;
  };

  let fallbackNote: string | undefined;
  const provider = settings.geminiApiKey ? 'gemini' : settings.openaiApiKey ? 'openai' : null;
  if (provider) {
    const label = provider === 'gemini' ? 'Gemini' : 'OpenAI';
    try {
      const result = await tryProvider(provider, provider === 'gemini' ? settings.geminiApiKey : settings.openaiApiKey);
      if (result) return result;
      fallbackNote = style === 'sculpt'
        ? `${label} could not finish a printable sculpt. Used the built-in Smart Composer.`
        : `${label} returned an invalid blueprint. Used the built-in Smart Composer.`;
    } catch (e) {
      if (callbacks?.signal?.aborted || isAbortError(e)) throw makeAbortError();
      // Avoid exposing raw provider errors or JSON fragments in job traces.
      fallbackNote = `Could not build ${label}'s design. Used the built-in Smart Composer.`;
    }
    callbacks?.onTrace?.('fallback', fallbackNote, { engine: 'offline' });
  } else {
    callbacks?.onTrace?.('fallback', 'Using built-in Smart Composer (no cloud AI key configured).', { engine: 'offline' });
  }

  if (style === 'sculpt') {
    const result = await meshSculpt(composeOfflineSculpt(prompt), 'offline');
    return { ...result, note: fallbackNote, sculptHistory };
  }
  if (style === 'voxel') {
    const voxel: VoxelModel = composeOfflineVoxel(prompt);
    return { mode: 'voxel', engine: 'offline', voxel, note: fallbackNote };
  }
  if (style === 'doodle') {
    const doodle: DoodleModel = composeOfflineDoodle(prompt);
    return { mode: 'doodle', engine: 'offline', doodle, note: fallbackNote };
  }
  const blueprint: Blueprint3D = composeOfflineBlueprint(prompt);
  return { mode: 'blueprint', engine: 'offline', blueprint, note: fallbackNote };
}
