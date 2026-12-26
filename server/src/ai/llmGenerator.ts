import type { AiGenerateResponse, Blueprint3D, DoodleModel, VoxelModel } from '../../../shared/types.js';
import { loadSettings } from '../config/settingsStore.js';
import { sanitizeBlueprint, sanitizeDoodleModel, sanitizeVoxelModel } from './blueprintSchema.js';
import { composeOfflineBlueprint, composeOfflineDoodle, composeOfflineVoxel } from './offlineComposer.js';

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

async function callGemini(apiKey: string, systemPrompt: string, userPrompt: string): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ parts: [{ text: userPrompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.7 },
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const json = await res.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return json.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

async function callOpenAI(apiKey: string, systemPrompt: string, userPrompt: string): Promise<string> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.7,
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
  const json = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
  return json.choices?.[0]?.message?.content || '';
}

export async function generateWithAi(prompt: string, style: 'blueprint' | 'voxel' | 'doodle'): Promise<AiGenerateResponse> {
  const settings = loadSettings();
  const sysPrompt = style === 'voxel' ? VOXEL_SYSTEM_PROMPT : style === 'doodle' ? DOODLE_SYSTEM_PROMPT : BLUEPRINT_SYSTEM_PROMPT;

  const tryProvider = async (engine: 'gemini' | 'openai', key: string): Promise<AiGenerateResponse | null> => {
    const rawText = engine === 'gemini'
      ? await callGemini(key, sysPrompt, prompt)
      : await callOpenAI(key, sysPrompt, prompt);
    const parsed = extractJson(rawText);
    if (style === 'voxel') {
      const vox = sanitizeVoxelModel(parsed);
      if (vox) return { mode: 'voxel', engine, voxel: vox };
    } else if (style === 'doodle') {
      const doo = sanitizeDoodleModel(parsed);
      if (doo) return { mode: 'doodle', engine, doodle: doo };
    } else {
      const bp = sanitizeBlueprint(parsed);
      if (bp) return { mode: 'blueprint', engine, blueprint: bp };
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
