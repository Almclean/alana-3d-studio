import { useEffect, useRef, useState } from 'react';
import {
  Blocks,
  Eraser,
  Pencil,
  RotateCcw,
  Sparkles,
  Tag,
  ToyBrick,
  Trash2,
  Wand2,
} from 'lucide-react';
import { buildDoodleBlueprint, buildNameplateBlueprint } from '@shared/blueprintCompiler';
import type { Blueprint3D, Vec2, Vec3 } from '@shared/types';
import { api } from '../lib/api';

type SubTab = 'nameplate' | 'voxel' | 'doodle' | 'toys';

interface CreatorsPanelProps {
  activeSubTab: SubTab;
  onSubTabChange: (tab: SubTab) => void;
  voxels: Vec3[];
  voxelSize: number;
  voxelTool: 'add' | 'erase';
  voxelMirrorX: boolean;
  onVoxelChange: (voxels: Vec3[], voxelSize: number, title?: string) => void;
  onVoxelToolChange: (t: 'add' | 'erase') => void;
  onVoxelMirrorChange: (m: boolean) => void;
  onVoxelUndo: () => void;
  onVoxelClear: () => void;
  onBlueprintChange: (bp: Blueprint3D, source?: 'creator' | 'doodle' | 'voxel') => void;
  externalDoodle?: { strokes: Array<{ points: Vec2[]; width: number }>; mode: 'relief' | 'cutter' | 'charm'; title: string } | null;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const VOXEL_TEMPLATES: Array<{ label: string; prompt: string; voxels: Vec3[] }> = [
  {
    label: 'Heart',
    prompt: 'heart',
    voxels: (() => {
      const out: Vec3[] = [];
      const rows = ['01100110', '11111111', '11111111', '11111111', '01111110', '00111100', '00011000'];
      rows.forEach((r, idx) => {
        const y = rows.length - 1 - idx;
        for (let c = 0; c < r.length; c++) {
          if (r[c] === '1') {
            out.push([c - 4, y, -1], [c - 4, y, 0], [c - 4, y, 1]);
          }
        }
      });
      return out;
    })(),
  },
  {
    label: 'Robot',
    prompt: 'robot',
    voxels: (() => {
      const out: Vec3[] = [];
      const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
      };
      box(-2, -1, 0, 2, -1, 1); box(1, 2, 0, 2, -1, 1);
      box(-2, 2, 3, 6, -1, 1);
      box(-4, -3, 4, 6, 0, 0); box(3, 4, 4, 6, 0, 0);
      box(-2, 2, 7, 10, -2, 2);
      out.push([0, 11, 0], [0, 12, 0]);
      return out;
    })(),
  },
  {
    label: 'Castle',
    prompt: 'castle',
    voxels: (() => {
      const out: Vec3[] = [];
      const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push([x, y, z]);
      };
      box(-4, 4, 0, 0, -4, 4);
      box(-4, 4, 1, 3, -4, -4); box(-4, 4, 1, 3, 4, 4);
      box(-4, -4, 1, 3, -3, 3); box(4, 4, 1, 3, -3, 3);
      for (const [cx, cz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) box(cx - 1, cx + 1, 1, 6, cz - 1, cz + 1);
      box(-1, 1, 1, 8, -1, 1); out.push([0, 9, 0]);
      return out;
    })(),
  },
  {
    label: 'Crown',
    prompt: 'crown',
    voxels: (() => {
      const out: Vec3[] = [];
      for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
        if (Math.abs(x) === 4 || Math.abs(z) === 4) {
          out.push([x, 0, z], [x, 1, z]);
          if ((Math.abs(x) + Math.abs(z)) % 2 === 0) out.push([x, 2, z]);
          if (Math.abs(x) === 4 && Math.abs(z) === 4) out.push([x, 3, z]);
        }
      }
      return out;
    })(),
  },
];

function stampStrokes(kind: 'heart' | 'star' | 'crown' | 'cat' | 'flower'): Array<{ points: Vec2[]; width: number }> {
  if (kind === 'star') {
    const pts: Vec2[] = [];
    for (let i = 0; i <= 10; i++) {
      const r = i % 2 === 0 ? 34 : 15;
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      pts.push([50 + Math.cos(a) * r, 50 + Math.sin(a) * r]);
    }
    return [{ points: pts, width: 7 }];
  }
  if (kind === 'crown') {
    return [{ points: [[18, 70], [18, 34], [34, 54], [50, 26], [66, 54], [82, 34], [82, 70], [18, 70]], width: 7 }];
  }
  if (kind === 'cat') {
    const circle = (cx: number, cy: number, r: number): Vec2[] =>
      Array.from({ length: 29 }, (_, i) => [cx + Math.cos((i / 28) * Math.PI * 2) * r, cy + Math.sin((i / 28) * Math.PI * 2) * r]);
    return [
      { points: circle(50, 56, 25), width: 6 },
      { points: [[28, 42], [26, 20], [42, 34]], width: 6 },
      { points: [[72, 42], [74, 20], [58, 34]], width: 6 },
      { points: circle(40, 52, 3), width: 5 },
      { points: circle(60, 52, 3), width: 5 },
    ];
  }
  if (kind === 'flower') {
    const circle = (cx: number, cy: number, r: number): Vec2[] =>
      Array.from({ length: 21 }, (_, i) => [cx + Math.cos((i / 20) * Math.PI * 2) * r, cy + Math.sin((i / 20) * Math.PI * 2) * r]);
    return [
      { points: circle(50, 50, 10), width: 6 },
      ...Array.from({ length: 6 }, (_, k) => ({
        points: circle(50 + Math.cos((k / 6) * Math.PI * 2) * 22, 50 + Math.sin((k / 6) * Math.PI * 2) * 22, 11),
        width: 5,
      })),
    ];
  }
  const pts: Vec2[] = Array.from({ length: 37 }, (_, i) => {
    const t = (i / 36) * Math.PI * 2;
    return [50 + 2 * 16 * Math.pow(Math.sin(t), 3), 52 - 2 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))];
  });
  return [{ points: pts, width: 7 }];
}

export function CreatorsPanel({
  activeSubTab,
  onSubTabChange,
  voxels,
  voxelSize,
  voxelTool,
  voxelMirrorX,
  onVoxelChange,
  onVoxelToolChange,
  onVoxelMirrorChange,
  onVoxelUndo,
  onVoxelClear,
  onBlueprintChange,
  externalDoodle,
  onToast,
}: CreatorsPanelProps) {
  // Nameplate state
  const [nameText, setNameText] = useState('ALANA');
  const [plateShape, setPlateShape] = useState<'pill' | 'cloud' | 'heart' | 'star' | 'tag' | 'crown'>('pill');
  const [fontName, setFontName] = useState<'helvetiker_bold' | 'gentilis_bold' | 'optimer_bold'>('helvetiker_bold');
  const [plateWidth, setPlateWidth] = useState(74);
  const [plateThick, setPlateThick] = useState(3.6);
  const [textHeight, setTextHeight] = useState(2.6);
  const [keychainLoop, setKeychainLoop] = useState(true);
  const [charm, setCharm] = useState<'none' | 'star' | 'heart' | 'crown'>('star');

  // Voxel AI prompt
  const [voxelPrompt, setVoxelPrompt] = useState('');

  // Doodle pad state
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [strokes, setStrokes] = useState<Array<{ points: Vec2[]; width: number }>>(() => stampStrokes('heart'));
  const [doodleMode, setDoodleMode] = useState<'relief' | 'cutter' | 'charm'>('relief');
  const [doodleHeight, setDoodleHeight] = useState(4.5);
  const [brushWidth, setBrushWidth] = useState(7);
  const [doodleMirror, setDoodleMirror] = useState(false);
  const [doodlePrompt, setDoodlePrompt] = useState('');
  const drawingRef = useRef<{ active: boolean; current: Vec2[]; mirror: Vec2[] }>({ active: false, current: [], mirror: [] });

  // Toy Workshop state
  const [cupHeight, setCupHeight] = useState(64);
  const [cupTwist, setCupTwist] = useState(75);
  const [cupSides, setCupSides] = useState(10);
  const [crownPeaks, setCrownPeaks] = useState(6);

  // Sync external AI doodle
  useEffect(() => {
    if (externalDoodle) {
      setStrokes(externalDoodle.strokes);
      setDoodleMode(externalDoodle.mode);
    }
  }, [externalDoodle]);

  // Redraw doodle canvas whenever strokes change
  useEffect(() => {
    if (activeSubTab !== 'doodle') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Subtle center guide
    ctx.strokeStyle = 'rgba(138, 124, 102, 0.25)';
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(canvas.width / 2, 0);
    ctx.lineTo(canvas.width / 2, canvas.height);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#1f2430';
    for (const s of strokes) {
      if (s.points.length < 2) continue;
      ctx.lineWidth = (s.width / 100) * canvas.width;
      ctx.beginPath();
      ctx.moveTo((s.points[0][0] / 100) * canvas.width, (s.points[0][1] / 100) * canvas.height);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo((s.points[i][0] / 100) * canvas.width, (s.points[i][1] / 100) * canvas.height);
      }
      ctx.stroke();
    }
  }, [strokes, activeSubTab]);

  // Rebuild nameplate live when active
  const applyNameplate = () => {
    const bp = buildNameplateBlueprint({
      text: nameText,
      shape: plateShape,
      fontName,
      width: plateWidth,
      thickness: plateThick,
      textHeight,
      keychainLoop,
      charm,
    });
    onBlueprintChange(bp, 'creator');
  };

  useEffect(() => {
    if (activeSubTab !== 'nameplate') return;
    const t = window.setTimeout(applyNameplate, 140);
    return () => window.clearTimeout(t);
  }, [activeSubTab, nameText, plateShape, fontName, plateWidth, plateThick, textHeight, keychainLoop, charm]);

  // Apply doodle live when user draws/changes mode
  const applyDoodle = (nextStrokes = strokes, nextMode = doodleMode, nextHeight = doodleHeight) => {
    const bp = buildDoodleBlueprint(nextStrokes, nextMode, nextHeight, `Doodle ${nextMode}`);
    onBlueprintChange(bp, 'doodle');
  };

  const toCanvasPct = (e: React.PointerEvent<HTMLCanvasElement>): Vec2 => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(4, Math.min(96, ((e.clientY - rect.top) / rect.height) * 100));
    return [x, y];
  };

  const handleDoodleDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toCanvasPct(e);
    drawingRef.current = { active: true, current: [p], mirror: [[100 - p[0], p[1]]] };
  };

  const handleDoodleMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current.active) return;
    const p = toCanvasPct(e);
    const cur = drawingRef.current.current;
    const last = cur[cur.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.8) return;
    cur.push(p);
    drawingRef.current.mirror.push([100 - p[0], p[1]]);
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d')!;
      ctx.strokeStyle = '#e84855';
      ctx.lineCap = 'round';
      ctx.lineWidth = (brushWidth / 100) * canvas.width;
      ctx.beginPath();
      ctx.moveTo((last[0] / 100) * canvas.width, (last[1] / 100) * canvas.height);
      ctx.lineTo((p[0] / 100) * canvas.width, (p[1] / 100) * canvas.height);
      ctx.stroke();
      if (doodleMirror) {
        ctx.beginPath();
        ctx.moveTo(((100 - last[0]) / 100) * canvas.width, (last[1] / 100) * canvas.height);
        ctx.lineTo(((100 - p[0]) / 100) * canvas.width, (p[1] / 100) * canvas.height);
        ctx.stroke();
      }
    }
  };

  const handleDoodleUp = () => {
    if (!drawingRef.current.active) return;
    drawingRef.current.active = false;
    const cur = drawingRef.current.current;
    if (cur.length >= 2) {
      const next = [...strokes, { points: cur, width: brushWidth }];
      if (doodleMirror) next.push({ points: drawingRef.current.mirror, width: brushWidth });
      setStrokes(next);
      applyDoodle(next);
    }
  };

  const autoFixFloatingVoxels = () => {
    const map = new Map<string, Vec3>();
    for (const v of voxels) map.set(`${v[0]},${v[1]},${v[2]}`, v);
    const connected = new Set<string>();
    const queue: Vec3[] = [];
    for (const v of voxels) {
      if (v[1] === 0) {
        const k = `${v[0]},${v[1]},${v[2]}`;
        connected.add(k);
        queue.push(v);
      }
    }
    const dirs: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const d of dirs) {
        const nk = `${cur[0] + d[0]},${cur[1] + d[1]},${cur[2] + d[2]}`;
        if (map.has(nk) && !connected.has(nk)) {
          connected.add(nk);
          queue.push(map.get(nk)!);
        }
      }
    }
    const fixed = voxels.filter((v) => connected.has(`${v[0]},${v[1]},${v[2]}`));
    const removed = voxels.length - fixed.length;
    onVoxelChange(fixed, voxelSize);
    onToast(removed > 0 ? `Removed ${removed} floating blocks so it prints cleanly!` : 'Every block is already connected!', 'success');
  };

  return (
    <section className="card" aria-labelledby="creators-title">
      <div className="card-header">
        <h2 id="creators-title">Instant 3D Creators</h2>
      </div>

      <div className="subtabs" role="tablist" aria-label="Creator tools">
        {([
          ['nameplate', 'Name', Tag],
          ['voxel', 'Blocks', Blocks],
          ['doodle', 'Doodle', Pencil],
          ['toys', 'Toys', ToyBrick],
        ] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="subtab"
            aria-selected={activeSubTab === id}
            onClick={() => onSubTabChange(id)}
          >
            <Icon size={17} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {activeSubTab === 'nameplate' && (
        <div className="field" style={{ gap: '0.65rem' }}>
          <div className="field">
            <label htmlFor="np-text">Name or Word</label>
            <input
              id="np-text"
              type="text"
              maxLength={12}
              value={nameText}
              onChange={(e) => setNameText(e.target.value)}
            />
          </div>

          <div className="btn-grid-2">
            <div className="field">
              <label htmlFor="np-shape">Tag Shape</label>
              <select id="np-shape" value={plateShape} onChange={(e) => setPlateShape(e.target.value as typeof plateShape)}>
                <option value="pill">Smooth Pill</option>
                <option value="cloud">Fluffy Cloud</option>
                <option value="heart">Sweet Heart</option>
                <option value="star">Big Star</option>
                <option value="crown">Royal Crown</option>
                <option value="tag">Classic Tag</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="np-charm">Side Charm</label>
              <select id="np-charm" value={charm} onChange={(e) => setCharm(e.target.value as typeof charm)}>
                <option value="star">Star</option>
                <option value="heart">Heart</option>
                <option value="crown">Crown</option>
                <option value="none">None</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="np-font">Letter Style</label>
            <select id="np-font" value={fontName} onChange={(e) => setFontName(e.target.value as typeof fontName)}>
              <option value="helvetiker_bold">Clean Bold</option>
              <option value="optimer_bold">Rounded Maker</option>
              <option value="gentilis_bold">Classic Serif</option>
            </select>
          </div>

          <div className="btn-grid-2">
            <div className="field">
              <label htmlFor="np-width">Width: {plateWidth} mm</label>
              <input id="np-width" type="range" min={46} max={90} value={plateWidth} onChange={(e) => setPlateWidth(Number(e.target.value))} />
            </div>
            <div className="field">
              <label htmlFor="np-thick">Base: {plateThick.toFixed(1)} mm</label>
              <input id="np-thick" type="range" min={2.4} max={7.0} step={0.2} value={plateThick} onChange={(e) => setPlateThick(Number(e.target.value))} />
            </div>
          </div>

          <div className="field">
            <label htmlFor="np-text-h">Raised Letters: {textHeight.toFixed(1)} mm</label>
            <input id="np-text-h" type="range" min={1.8} max={5.5} step={0.2} value={textHeight} onChange={(e) => setTextHeight(Number(e.target.value))} />
          </div>

          <label className="check-row">
            <input type="checkbox" checked={keychainLoop} onChange={(e) => setKeychainLoop(e.target.checked)} />
            Add keychain ring loop
          </label>
        </div>
      )}

      {activeSubTab === 'voxel' && (
        <div className="field" style={{ gap: '0.65rem' }}>
          <p className="field-hint">
            Tap straight on the 3D build plate or any block face to stack or erase blocks!
          </p>

          <div className="btn-grid-2">
            <button type="button" className={`btn btn-soft ${voxelTool === 'add' ? 'active' : ''}`} onClick={() => onVoxelToolChange('add')}>
              <Blocks size={16} aria-hidden="true" /> Add Block
            </button>
            <button type="button" className={`btn btn-soft ${voxelTool === 'erase' ? 'active' : ''}`} onClick={() => onVoxelToolChange('erase')}>
              <Eraser size={16} aria-hidden="true" /> Erase Block
            </button>
          </div>

          <label className="check-row">
            <input type="checkbox" checked={voxelMirrorX} onChange={(e) => onVoxelMirrorChange(e.target.checked)} />
            Mirror left &amp; right while building
          </label>

          <div className="field">
            <label htmlFor="vox-size">Block Size: {voxelSize} mm ({voxels.length} blocks)</label>
            <input id="vox-size" type="range" min={4} max={7} step={0.5} value={voxelSize} onChange={(e) => onVoxelChange(voxels, Number(e.target.value))} />
          </div>

          <div className="btn-row">
            <button type="button" className="btn btn-soft" onClick={onVoxelUndo}><RotateCcw size={15} aria-hidden="true" /> Undo</button>
            <button type="button" className="btn btn-soft" onClick={autoFixFloatingVoxels}><Wand2 size={15} aria-hidden="true" /> Fix Floating</button>
            <button type="button" className="btn btn-soft" onClick={onVoxelClear}><Trash2 size={15} aria-hidden="true" /> Clear</button>
          </div>

          <div className="field">
            <span className="field-legend">Starter Templates</span>
            <div className="chip-wrap">
              {VOXEL_TEMPLATES.map((tpl) => (
                <button key={tpl.label} type="button" className="chip teal" onClick={() => onVoxelChange(tpl.voxels, voxelSize, `Voxel ${tpl.label}`)}>
                  {tpl.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="vox-ai">Ask AI to build blocks</label>
            <div style={{ display: 'flex', gap: '0.45rem' }}>
              <input id="vox-ai" type="text" placeholder="castle, unicorn, robot…" value={voxelPrompt} onChange={(e) => setVoxelPrompt(e.target.value)} />
              <button
                type="button"
                className="btn btn-teal"
                onClick={async () => {
                  try {
                    const r = await api.aiGenerate(voxelPrompt || 'unicorn', 'voxel');
                    if (r.voxel) {
                      onVoxelChange(r.voxel.voxels, r.voxel.voxelSize, r.voxel.title);
                      onToast(`Built ${r.voxel.title}!`, 'success');
                    }
                  } catch (e) {
                    onToast(e instanceof Error ? e.message : 'Voxel AI error', 'error');
                  }
                }}
              >
                <Sparkles size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      {activeSubTab === 'doodle' && (
        <div className="doodle-wrap">
          <p className="field-hint">Draw with your finger, mouse, or Apple Pencil to turn it into a 3D print!</p>
          <canvas
            ref={canvasRef}
            width={400}
            height={400}
            className="doodle-canvas"
            aria-label="Doodle to 3D drawing canvas"
            onPointerDown={handleDoodleDown}
            onPointerMove={handleDoodleMove}
            onPointerUp={handleDoodleUp}
            onPointerCancel={handleDoodleUp}
          />

          <div className="chip-wrap">
            {(['heart', 'star', 'crown', 'cat', 'flower'] as const).map((st) => (
              <button
                key={st}
                type="button"
                className="chip"
                onClick={() => {
                  const s = stampStrokes(st);
                  setStrokes(s);
                  applyDoodle(s);
                }}
              >
                Stamp {st}
              </button>
            ))}
          </div>

          <div className="btn-grid-2">
            <div className="field">
              <label htmlFor="doo-mode">3D Style</label>
              <select
                id="doo-mode"
                value={doodleMode}
                onChange={(e) => {
                  const m = e.target.value as typeof doodleMode;
                  setDoodleMode(m);
                  applyDoodle(strokes, m, doodleHeight);
                }}
              >
                <option value="relief">Relief Plaque</option>
                <option value="charm">Keychain Charm</option>
                <option value="cutter">Cookie Cutter</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="doo-h">Height {doodleHeight.toFixed(1)} mm</label>
              <input
                id="doo-h"
                type="range"
                min={2.5}
                max={9}
                step={0.5}
                value={doodleHeight}
                onChange={(e) => {
                  const h = Number(e.target.value);
                  setDoodleHeight(h);
                  applyDoodle(strokes, doodleMode, h);
                }}
              />
            </div>
          </div>

          <div className="btn-grid-2">
            <div className="field">
              <label htmlFor="doo-brush">Brush Size</label>
              <input id="doo-brush" type="range" min={3} max={13} value={brushWidth} onChange={(e) => setBrushWidth(Number(e.target.value))} />
            </div>
            <label className="check-row" style={{ alignSelf: 'end' }}>
              <input type="checkbox" checked={doodleMirror} onChange={(e) => setDoodleMirror(e.target.checked)} />
              Mirror Draw
            </label>
          </div>

          <div className="btn-row">
            <button type="button" className="btn btn-soft" onClick={() => {
              const next = strokes.slice(0, -1);
              setStrokes(next);
              applyDoodle(next);
            }}>
              <RotateCcw size={15} aria-hidden="true" /> Undo
            </button>
            <button type="button" className="btn btn-soft" onClick={() => { setStrokes([]); }}>
              <Trash2 size={15} aria-hidden="true" /> Clear
            </button>
            <button type="button" className="btn btn-teal" style={{ flex: 1 }} onClick={() => applyDoodle(strokes)}>
              Update 3D
            </button>
          </div>

          <div style={{ display: 'flex', gap: '0.45rem' }}>
            <input type="text" aria-label="AI auto-draw prompt" placeholder="AI draw: star, cat, crown…" value={doodlePrompt} onChange={(e) => setDoodlePrompt(e.target.value)} />
            <button
              type="button"
              className="btn btn-soft"
              onClick={async () => {
                try {
                  const r = await api.aiGenerate(doodlePrompt || 'kitty', 'doodle');
                  if (r.doodle) {
                    setStrokes(r.doodle.strokes);
                    setDoodleMode(r.doodle.mode);
                    applyDoodle(r.doodle.strokes, r.doodle.mode, doodleHeight);
                    onToast(`Drew ${r.doodle.title}!`, 'success');
                  }
                } catch (e) {
                  onToast(e instanceof Error ? e.message : 'Doodle AI error', 'error');
                }
              }}
            >
              <Sparkles size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {activeSubTab === 'toys' && (
        <div className="field" style={{ gap: '0.7rem' }}>
          <div className="field">
            <span className="field-legend">Spiral Pencil Cup</span>
            <label htmlFor="cup-h">Height: {cupHeight} mm</label>
            <input id="cup-h" type="range" min={35} max={90} value={cupHeight} onChange={(e) => setCupHeight(Number(e.target.value))} />
            <label htmlFor="cup-tw">Twist: {cupTwist}°</label>
            <input id="cup-tw" type="range" min={0} max={140} value={cupTwist} onChange={(e) => setCupTwist(Number(e.target.value))} />
            <label htmlFor="cup-s">Ribs: {cupSides}</label>
            <input id="cup-s" type="range" min={6} max={18} value={cupSides} onChange={(e) => setCupSides(Number(e.target.value))} />
            <button
              type="button"
              className="btn btn-teal"
              onClick={() => onBlueprintChange({
                title: 'Spiral Pencil Cup',
                description: 'Custom twisted fluted cup',
                category: 'holder',
                suggestedColor: '#0EA5A4',
                parts: [{ type: 'twistedCup', radiusBottom: 24, radiusTop: 30, height: cupHeight, wallThickness: 3.0, bottomThickness: 3.2, radialSegments: cupSides, twistDegrees: cupTwist, position: [0, cupHeight / 2, 0] }],
              })}
            >
              Build Pencil Cup
            </button>
          </div>

          <hr className="divider" />

          <div className="field">
            <label htmlFor="crown-p">Maker Crown Points: {crownPeaks}</label>
            <input id="crown-p" type="range" min={4} max={10} value={crownPeaks} onChange={(e) => setCrownPeaks(Number(e.target.value))} />
            <button
              type="button"
              className="btn btn-soft"
              onClick={() => onBlueprintChange({
                title: 'Maker Crown',
                description: `${crownPeaks}-point mini crown ring`,
                category: 'decor',
                suggestedColor: '#F59E0B',
                parts: [{ type: 'crownRing', outerRadius: 34, height: 26, points: crownPeaks, wallThickness: 4, position: [0, 13, 0] }],
              })}
            >
              Build Maker Crown
            </button>
          </div>

          <hr className="divider" />

          <div className="btn-grid-2">
            <button
              type="button"
              className="btn btn-soft"
              onClick={async () => {
                const r = await api.aiGenerate('cute cat wearing a crown', 'blueprint');
                if (r.blueprint) onBlueprintChange(r.blueprint);
              }}
            >
              Crowned Kitty
            </button>
            <button
              type="button"
              className="btn btn-soft"
              onClick={async () => {
                const r = await api.aiGenerate('mini rocket ship', 'blueprint');
                if (r.blueprint) onBlueprintChange(r.blueprint);
              }}
            >
              Rocket Ship
            </button>
            <button
              type="button"
              className="btn btn-soft"
              onClick={async () => {
                const r = await api.aiGenerate('heart trinket dish', 'blueprint');
                if (r.blueprint) onBlueprintChange(r.blueprint);
              }}
            >
              Heart Dish
            </button>
            <button
              type="button"
              className="btn btn-soft"
              onClick={async () => {
                const r = await api.aiGenerate('fidget spinner top', 'blueprint');
                if (r.blueprint) onBlueprintChange(r.blueprint);
              }}
            >
              Fidget Top
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
