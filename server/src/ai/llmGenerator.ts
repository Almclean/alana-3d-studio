import { createHash } from 'node:crypto';
import type {
  AiGenerateResponse,
  Blueprint3D,
  DoodleModel,
  GeminiModelsResponse,
  GeminiTestResult,
  VoxelModel,
} from '../../../shared/types.js';
import { loadSettings } from '../config/settingsStore.js';
import { sanitizeBlueprint, sanitizeDoodleModel, sanitizeVoxelModel } from './blueprintSchema.js';
import { composeOfflineBlueprint, composeOfflineDoodle, composeOfflineVoxel } from './offlineComposer.js';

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
    content?: {
      parts?: GeminiResponsePart[];
    };
  }>;
}

function extractGeminiText(json: GeminiGenerateJson): string {
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const answerParts = parts.filter((p) => !p.thought && typeof p.text === 'string');
  const chosen = answerParts.length > 0 ? answerParts : parts.filter((p) => typeof p.text === 'string');
  return chosen.map((p) => p.text ?? '').join('\n').trim();
}

function isGenerationConfigError(status: number, message: string): boolean {
  return (
    status === 400 &&
    !/api[\s_-]*key/i.test(message) &&
    /(responseMimeType|response_mime_type|generationConfig|json\s*mode)/i.test(message)
  );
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
Make sure every part overlaps its neighbors solidly so the whole model prints as one connected sturdy piece inside ~65x65x75mm.`;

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

async function callGeminiSingleModel(
  apiKey: string,
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  timeoutMs: number,
): Promise<SingleGeminiResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`;
  const send = async (includeGenerationConfig: boolean) => {
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ parts: [{ text: userPrompt }] }],
    };
    if (includeGenerationConfig) {
      body.generationConfig = { responseMimeType: 'application/json' };
    }
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  };

  let res = await send(true);
  if (!res.ok) {
    let msg = await parseApiError(res, 'Gemini');
    if (isGenerationConfigError(res.status, msg)) {
      res = await send(false);
      if (!res.ok) {
        msg = await parseApiError(res, 'Gemini');
        return { ok: false, status: res.status, message: msg };
      }
    } else {
      return { ok: false, status: res.status, message: msg };
    }
  }

  const json = await res.json() as GeminiGenerateJson;
  return { ok: true, text: extractGeminiText(json), model: modelId };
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
  timeoutMs?: number;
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
  const timeoutMs = options?.timeoutMs ?? 25000;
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
      tried.add(modelId);
      const result = await callGeminiSingleModel(cleanKey, modelId, systemPrompt, userPrompt, timeoutMs);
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
        continue;
      }
      throw new Error(result.message);
    }
    return null;
  };

  const firstHit = await tryList(candidates);
  if (firstHit) return firstHit;

  if (sawRetryable && allowFallback) {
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
      timeoutMs: 12000,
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

async function callOpenAI(apiKey: string, systemPrompt: string, userPrompt: string): Promise<{ text: string; model: string }> {
  const model = 'gpt-4o-mini';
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
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(await parseApiError(res, 'OpenAI'));
  const json = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
  return { text: json.choices?.[0]?.message?.content || '', model };
}

export async function generateWithAi(prompt: string, style: 'blueprint' | 'voxel' | 'doodle'): Promise<AiGenerateResponse> {
  const settings = loadSettings();
  const sysPrompt = style === 'voxel' ? VOXEL_SYSTEM_PROMPT : style === 'doodle' ? DOODLE_SYSTEM_PROMPT : BLUEPRINT_SYSTEM_PROMPT;

  const tryProvider = async (engine: 'gemini' | 'openai', key: string): Promise<AiGenerateResponse | null> => {
    const { text: rawText, model } = engine === 'gemini'
      ? await callGemini(key, sysPrompt, prompt, { preferredModel: settings.geminiModel })
      : await callOpenAI(key, sysPrompt, prompt);
    const parsed = extractJson(rawText);
    if (style === 'voxel') {
      const vox = sanitizeVoxelModel(parsed);
      if (vox) return { mode: 'voxel', engine, model, voxel: vox };
    } else if (style === 'doodle') {
      const doo = sanitizeDoodleModel(parsed);
      if (doo) return { mode: 'doodle', engine, model, doodle: doo };
    } else {
      const bp = sanitizeBlueprint(parsed);
      if (bp) return { mode: 'blueprint', engine, model, blueprint: bp };
    }
    return null;
  };

  let fallbackNote: string | undefined;
  if (settings.geminiApiKey) {
    try {
      const r = await tryProvider('gemini', settings.geminiApiKey);
      if (r) return r;
    } catch (e) {
      fallbackNote = `Gemini was unavailable (${e instanceof Error ? e.message : 'error'}) — used built-in Smart Composer.`;
    }
  } else if (settings.openaiApiKey) {
    try {
      const r = await tryProvider('openai', settings.openaiApiKey);
      if (r) return r;
    } catch (e) {
      fallbackNote = `OpenAI was unavailable (${e instanceof Error ? e.message : 'error'}) — used built-in Smart Composer.`;
    }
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
