import { useEffect, useState, type FormEvent } from 'react';
import { Sparkles, Wand2, Crown, Heart, KeyRound, Square, ChevronDown } from 'lucide-react';
import { routeAiStyle, wantsLettering } from '@shared/aiStyle';
import type { AiGenJobStatus, AiStyle, AppSettingsPublic } from '@shared/types';

interface AiMakerPanelProps {
  settings: AppSettingsPublic | null;
  aiJob: AiGenJobStatus | null;
  onStartJob: (prompt: string, style: AiStyle, useMesh3d?: boolean, refine?: boolean) => Promise<void>;
  onCancelJob: () => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
  currentPrompt: string;
}

const PROMPT_CHIPS = [
  'Cute cat wearing a crown',
  'Cute horse with a keyring loop',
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

function formatElapsedSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

function getLatestThoughtHeadline(thoughtText: string): string {
  const cleaned = thoughtText.replace(/\*\*/g, '').replace(/__/g, '').trim();
  if (!cleaned) return '';
  const blocks = cleaned.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const last = blocks[blocks.length - 1] || '';
  return last.length > 180 ? `${last.slice(0, 177)}…` : last;
}

function getPhaseLabel(job: AiGenJobStatus): string {
  const modelName = job.model || job.engine || 'AI';
  switch (job.phase) {
    case 'thinking': return `Thinking with ${modelName}…`;
    case 'streaming': return `Sculpting with ${modelName}…`;
    case 'meshing': return 'Blending clay and checking the surface…';
    case 'parsing': return 'Checking geometry & printability…';
    case 'fallback': return 'Switching to Smart Composer…';
    case 'done': return 'Finished';
    case 'error': return 'Error';
    case 'cancelled': return 'Cancelled';
    case 'connecting':
    default: return `Connecting to ${modelName}…`;
  }
}

export function AiMakerPanel({
  settings,
  aiJob,
  onStartJob,
  onCancelJob,
  onToast,
  currentPrompt,
}: AiMakerPanelProps) {
  const [prompt, setPrompt] = useState(currentPrompt || 'Cute cat wearing a crown');
  const [style, setStyle] = useState<AiStyle>('sculpt');
  const [refine, setRefine] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);

  useEffect(() => {
    if (currentPrompt) setPrompt(currentPrompt);
  }, [currentPrompt]);

  useEffect(() => {
    if (aiJob && (aiJob.status === 'failed' || Boolean(aiJob.result?.note))) {
      setTraceOpen(true);
    }
  }, [aiJob?.jobId, aiJob?.status, aiJob?.result?.note]);

  const busy = aiJob?.status === 'running';
  const hasCloudLlm = Boolean(settings?.aiKeys.gemini || settings?.aiKeys.openai);
  const hasMesh3d = Boolean(settings?.aiKeys.meshy || settings?.aiKeys.tripo);
  const canPolish = settings?.aiKeys.gemini && routeAiStyle(prompt, style) === 'sculpt';
  const history = aiJob?.result?.sculptHistory;
  const engineLabel = canPolish ? 'Gemini Helium' : hasCloudLlm
    ? settings?.aiKeys.gemini ? `Gemini (${settings.geminiModel || 'gemini-helium'})` : 'OpenAI + Smart Composer'
    : 'Built-in Smart Composer';

  const runGenerate = async (text: string, targetStyle = style, useMesh3d = false) => {
    const clean = text.trim();
    if (!clean) {
      onToast('Type an idea first — like "cute cat wearing a crown"!', 'error');
      return;
    }
    const routed = routeAiStyle(clean, targetStyle);
    await onStartJob(clean, routed, useMesh3d, refine && Boolean(canPolish) && routed === 'sculpt');
  };

  const onRemix = (suffix: string) => void runGenerate(`${prompt} ${suffix}`);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runGenerate(prompt, style, false);
  };

  const thoughtSnippet = aiJob?.thoughtText ? getLatestThoughtHeadline(aiJob.thoughtText) : '';
  const statusTone = aiJob?.status === 'succeeded'
    ? (aiJob.result?.note ? 'warn' : 'ok')
    : aiJob?.status === 'failed'
      ? 'err'
      : 'info';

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
              ['sculpt', 'Clay Sculpt'],
              ['blueprint', 'Classic Shapes'],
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
          {style === 'sculpt' && (
            <span className="field-hint">
              {routeAiStyle(prompt, style) === 'blueprint'
                ? 'This idea will use Classic Shapes for crisp lettering.'
                : 'Blend soft curves and fine details locally. Name tags switch to Classic Shapes automatically.'}
            </span>
          )}
        </fieldset>

        {canPolish && (
          <div className="field">
            <label className="check-row">
              <input type="checkbox" checked={refine} disabled={busy} onChange={e => setRefine(e.target.checked)} />
              <span>Polish with AI Vision</span>
            </label>
            <span className="field-hint">
              Send four views to Gemini for up to five reviews. Uses extra API calls and can take four minutes.
            </span>
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={busy}>
          <Wand2 size={18} aria-hidden="true" />
          {busy ? 'Thinking & Building…' : 'Create 3D Model'}
        </button>

        {hasMesh3d && !wantsLettering(prompt) && (style === 'blueprint' || style === 'sculpt') && (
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

      {busy && aiJob && (
        <div className="thinking-card" role="status" aria-live="polite">
          <div className="thinking-head">
            <span className="thinking-pulse" aria-hidden="true">
              <Sparkles size={17} className="thinking-spin" />
            </span>
            <div className="thinking-title-wrap">
              <span className="thinking-title">{getPhaseLabel(aiJob)}</span>
              <span className="thinking-timer">{formatElapsedSec(aiJob.elapsedMs)} elapsed</span>
            </div>
            <button
              type="button"
              className="btn btn-soft"
              style={{ minHeight: 36, padding: '0.3rem 0.65rem', fontSize: '0.82rem' }}
              onClick={onCancelJob}
            >
              <Square size={12} aria-hidden="true" /> Cancel
            </button>
          </div>

          <div className="thinking-snippet">
            {aiJob.phase === 'meshing' ? 'Building your printable model on the studio server…' : thoughtSnippet || aiJob.trace.at(-1)?.message || 'Waiting for first response from API…'}
          </div>

          <div className="thinking-metrics">
            <span className="badge info">Chunks: {aiJob.chunksReceived}</span>
            {aiJob.thoughtTokens > 0 && <span className="badge cobalt">Thoughts: {aiJob.thoughtTokens} tok</span>}
            {aiJob.outputChars > 0 && <span className="badge ok">Output {aiJob.outputChars} chars</span>}
          </div>
        </div>
      )}

      {aiJob && (
        <details
          className="trace-drawer"
          open={traceOpen}
          onToggle={(e) => setTraceOpen(e.currentTarget.open)}
        >
          <summary>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <ChevronDown
                size={15}
                aria-hidden="true"
                style={{ transform: traceOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 140ms ease' }}
              />
              API Response Trace
            </span>
            <span className={`badge ${statusTone}`}>
              {aiJob.model || aiJob.engine || aiJob.phase} · {formatElapsedSec(aiJob.elapsedMs)}
              {aiJob.thoughtTokens + aiJob.outputTokens > 0 ? ` · ${aiJob.thoughtTokens + aiJob.outputTokens} tok` : ''}
            </span>
          </summary>

          <div className="trace-body">
            <div className="trace-log" aria-label="API trace events">
              {aiJob.trace.map((ev, idx) => (
                <div key={`${ev.ts}-${idx}`} className="trace-row">
                  <span className="trace-ts">+{formatElapsedSec(ev.ts)}</span>
                  <span className={`trace-phase phase-${ev.phase}`}>[{ev.phase}]</span>
                  <span>{ev.message}</span>
                </div>
              ))}
            </div>

            {history && (
              <div className="field">
                <span className="stat-label">{history.apiCalls} Helium {history.apiCalls === 1 ? 'call' : 'calls'}</span>
                {history.rounds.map(round => (
                  <div key={round.round}>
                    <strong>Round {round.round + 1}{round.score !== null && ` · ${round.score}/100`}
                      {round.round === history.bestRound && ' · selected'}
                    </strong>
                    <div>{round.error || round.critique.join(' ')}</div>
                  </div>
                ))}
              </div>
            )}

            {aiJob.thoughtText && (
              <div className="field" style={{ gap: '0.25rem' }}>
                <span className="stat-label">Model Thoughts</span>
                <div className="trace-thoughts">{aiJob.thoughtText}</div>
              </div>
            )}
          </div>
        </details>
      )}

      <div className="field">
        <span className="field-legend">Quick Remix</span>
        <div className="chip-wrap">
          <button type="button" className="chip teal" disabled={busy} onClick={() => onRemix('wearing a crown')}>
            <Crown size={13} aria-hidden="true" style={{ marginInlineEnd: 4, verticalAlign: -2 }} />+ Add Crown
          </button>
          <button type="button" className="chip teal" disabled={busy} onClick={() => onRemix('with a heart badge')}>
            <Heart size={13} aria-hidden="true" style={{ marginInlineEnd: 4, verticalAlign: -2 }} />+ Add Heart
          </button>
          <button type="button" className="chip teal" disabled={busy} onClick={() => onRemix('with a keychain loop')}>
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
              disabled={busy}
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
