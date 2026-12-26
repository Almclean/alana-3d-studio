import { useState, type FormEvent } from 'react';
import { Sparkles, Wand2, Crown, Heart, KeyRound } from 'lucide-react';
import type { AiGenerateResponse, AppSettingsPublic } from '@shared/types';
import { api } from '../lib/api';

interface AiMakerPanelProps {
  settings: AppSettingsPublic | null;
  onResult: (res: AiGenerateResponse) => void;
  onRemix: (suffix: string) => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
  currentPrompt: string;
}

const PROMPT_CHIPS = [
  'Cute cat wearing a crown',
  'Keychain that says "ALANA"',
  'Twisted spiral pencil cup',
  'Fairy-tale castle',
  'Mini rocket ship',
  'Magic unicorn',
  'Friendly baby dinosaur',
  'Pixel robot',
  'Mushroom house',
  'Heart trinket dish',
];

export function AiMakerPanel({ settings, onResult, onRemix, onToast, currentPrompt }: AiMakerPanelProps) {
  const [prompt, setPrompt] = useState(currentPrompt || 'Cute cat wearing a crown');
  const [style, setStyle] = useState<'blueprint' | 'voxel' | 'doodle'>('blueprint');
  const [busy, setBusy] = useState(false);

  const hasCloudLlm = Boolean(settings?.aiKeys.gemini || settings?.aiKeys.openai);
  const hasMesh3d = Boolean(settings?.aiKeys.meshy || settings?.aiKeys.tripo);
  const engineLabel = hasCloudLlm
    ? settings?.aiKeys.gemini ? `Gemini (${settings.geminiModel || 'gemini-helium'})` : 'OpenAI + Smart Composer'
    : 'Built-in Smart Composer';

  const runGenerate = async (text: string, targetStyle = style, useMesh3d = false) => {
    const clean = text.trim();
    if (!clean) {
      onToast('Type an idea first — like "cute cat wearing a crown"!', 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await api.aiGenerate(clean, targetStyle, useMesh3d);
      onResult(res);
      if (res.note) {
        onToast(res.note, 'info');
      } else {
        const title = res.blueprint?.title || res.voxel?.title || res.doodle?.title || clean;
        const modelSuffix =
          (res.engine === 'gemini' || res.engine === 'openai') && res.model
            ? ` with ${res.engine === 'gemini' ? 'Gemini' : 'OpenAI'} (${res.model})`
            : '';
        onToast(`Built "${title}"${modelSuffix}!`, 'success');
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Could not generate model', 'error');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runGenerate(prompt, style, false);
  };

  return (
    <section className="card" aria-labelledby="ai-maker-title">
      <div className="card-header">
        <div className="card-title-row">
          <Sparkles size={20} color="var(--coral)" aria-hidden="true" />
          <h2 id="ai-maker-title">AI Idea Maker</h2>
        </div>
        <span className="badge info">{engineLabel}</span>
      </div>

      <p className="field-hint">
        Tell Alana's studio what to make and it builds a ready-to-print 3D model sized for the Tina 2 Plus v3.
      </p>

      <form onSubmit={onSubmit} className="field" style={{ gap: '0.65rem' }}>
        <div className="field">
          <label htmlFor="ai-prompt">What do you want to print?</label>
          <textarea
            id="ai-prompt"
            name="prompt"
            value={prompt}
            required
            enterKeyHint="go"
            placeholder='Try "cute bunny with a star" or "keychain that says ALANA"'
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void runGenerate(prompt, style, false);
              }
            }}
          />
        </div>

        <fieldset className="choice-group">
          <legend className="field-legend">Creation Style</legend>
          <div className="btn-row">
            {([
              ['blueprint', '3D Model'],
              ['voxel', 'Voxel Blocks'],
              ['doodle', 'Doodle Art'],
            ] as const).map(([val, label]) => (
              <label key={val} className="check-row" style={{ background: 'var(--bg-soft)', padding: '0 0.75rem', borderRadius: 12, border: style === val ? '2px solid var(--coral)' : '2px solid var(--border-warm)' }}>
                <input
                  type="radio"
                  name="ai-style"
                  value={val}
                  checked={style === val}
                  onChange={() => setStyle(val)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <button type="submit" className="btn btn-primary" disabled={busy}>
          <Wand2 size={18} aria-hidden="true" />
          {busy ? 'Creating your 3D model…' : 'Create 3D Model'}
        </button>

        {hasMesh3d && style === 'blueprint' && (
          <button
            type="button"
            className="btn btn-teal"
            disabled={busy}
            onClick={() => void runGenerate(prompt, 'blueprint', true)}
          >
            <Sparkles size={16} aria-hidden="true" />
            Generate Sculpted Mesh ({settings?.aiKeys.meshy ? 'Meshy' : 'Tripo'})
          </button>
        )}
      </form>

      <div className="field">
        <span className="field-legend">Quick Remix</span>
        <div className="chip-wrap">
          <button type="button" className="chip teal" onClick={() => onRemix('wearing a crown')}>
            <Crown size={13} aria-hidden="true" style={{ marginInlineEnd: 4, verticalAlign: -2 }} />+ Add Crown
          </button>
          <button type="button" className="chip teal" onClick={() => onRemix('with a heart badge')}>
            <Heart size={13} aria-hidden="true" style={{ marginInlineEnd: 4, verticalAlign: -2 }} />+ Add Heart
          </button>
          <button type="button" className="chip teal" onClick={() => onRemix('with a keychain loop')}>
            <KeyRound size={13} aria-hidden="true" style={{ marginInlineEnd: 4, verticalAlign: -2 }} />+ Keychain Loop
          </button>
        </div>
      </div>

      <hr className="divider" />

      <div className="field">
        <span className="field-legend">Fun Ideas to Tap</span>
        <div className="chip-wrap">
          {PROMPT_CHIPS.map((idea) => (
            <button
              key={idea}
              type="button"
              className="chip"
              onClick={() => {
                setPrompt(idea);
                void runGenerate(idea, style, false);
              }}
            >
              {idea}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
