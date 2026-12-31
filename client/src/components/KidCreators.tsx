import { useEffect, useRef, useState } from 'react';
import {
  Blocks,
  BookmarkPlus,
  Eraser,
  FlipHorizontal2,
  KeyRound,
  RotateCcw,
  Trash2,
  UploadCloud,
  Wand2,
} from 'lucide-react';
import { buildDoodleBlueprint, buildNameplateBlueprint } from '@shared/blueprintCompiler';
import type { Blueprint3D, LibraryItem, Vec2, Vec3 } from '@shared/types';
import { api } from '../lib/api';
import { stampStrokes, VOXEL_TEMPLATES, type DoodleStampKind } from '../lib/creatorTemplates';
import type { KidView } from '../lib/uiMode';
import { KidToyArt, MiniShapeIcon } from './KidIllustrations';

interface KidCreatorsProps {
  activeCreator: Exclude<KidView, 'home'>;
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
  libraryItems: LibraryItem[];
  onImportFile: (file: File) => void;
  onLoadItem: (item: LibraryItem) => void;
  onSaveLibrary: () => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const DOODLE_STAMPS: Array<{ id: DoodleStampKind; label: string; emoji: string }> = [
  { id: 'heart', label: 'Heart', emoji: '❤️' },
  { id: 'star', label: 'Star', emoji: '⭐' },
  { id: 'crown', label: 'Crown', emoji: '👑' },
  { id: 'cat', label: 'Cat', emoji: '🐱' },
  { id: 'flower', label: 'Flower', emoji: '🌸' },
];

const PLATE_SHAPES: Array<{ id: 'pill' | 'cloud' | 'heart' | 'star' | 'crown' | 'tag'; label: string }> = [
  { id: 'pill', label: 'Pill' },
  { id: 'cloud', label: 'Cloud' },
  { id: 'heart', label: 'Heart' },
  { id: 'star', label: 'Star' },
  { id: 'crown', label: 'Crown' },
  { id: 'tag', label: 'Tag' },
];

const CHARM_OPTIONS: Array<{ id: 'star' | 'heart' | 'crown' | 'none'; label: string }> = [
  { id: 'star', label: 'Star' },
  { id: 'heart', label: 'Heart' },
  { id: 'crown', label: 'Crown' },
  { id: 'none', label: 'None' },
];

const KID_TOYS: Array<{
  id: 'kitty' | 'rocket' | 'heart-dish' | 'fidget' | 'pencil-cup' | 'crown';
  label: string;
  accent: string;
}> = [
  { id: 'kitty', label: 'Crown Kitty', accent: 'coral' },
  { id: 'rocket', label: 'Rocket Ship', accent: 'berry' },
  { id: 'heart-dish', label: 'Heart Dish', accent: 'coral' },
  { id: 'fidget', label: 'Fidget Top', accent: 'teal' },
  { id: 'pencil-cup', label: 'Pencil Cup', accent: 'teal' },
  { id: 'crown', label: 'Maker Crown', accent: 'amber' },
];

export function KidCreators({
  activeCreator,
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
  libraryItems,
  onImportFile,
  onLoadItem,
  onSaveLibrary,
  onToast,
}: KidCreatorsProps) {
  // Nameplate simplified state
  const [nameText, setNameText] = useState('ALANA');
  const [plateShape, setPlateShape] = useState<'pill' | 'cloud' | 'heart' | 'star' | 'tag' | 'crown'>('pill');
  const [keychainLoop, setKeychainLoop] = useState(true);
  const [charm, setCharm] = useState<'none' | 'star' | 'heart' | 'crown'>('star');

  // Doodle simplified state
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [strokes, setStrokes] = useState<Array<{ points: Vec2[]; width: number }>>(() => stampStrokes('heart'));
  const [doodleMode, setDoodleMode] = useState<'relief' | 'cutter' | 'charm'>('relief');
  const drawingRef = useRef<{ active: boolean; current: Vec2[] }>({ active: false, current: [] });

  // Toy shop loading indicator
  const [busyToy, setBusyToy] = useState<string | null>(null);

  // Library file picker
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (externalDoodle) {
      setStrokes(externalDoodle.strokes);
      setDoodleMode(externalDoodle.mode);
    }
  }, [externalDoodle]);

  // Live update nameplate whenever active
  useEffect(() => {
    if (activeCreator !== 'nameplate') return;
    const t = window.setTimeout(() => {
      const bp = buildNameplateBlueprint({
        text: nameText,
        shape: plateShape,
        fontName: 'helvetiker_bold',
        width: 74,
        thickness: 3.6,
        textHeight: 2.6,
        keychainLoop,
        charm,
      });
      onBlueprintChange(bp, 'creator');
    }, 150);
    return () => window.clearTimeout(t);
  }, [activeCreator, nameText, plateShape, keychainLoop, charm]);

  // Redraw doodle canvas
  useEffect(() => {
    if (activeCreator !== 'doodle') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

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
  }, [strokes, activeCreator]);

  // Apply doodle when switching into doodle creator so 3D preview matches the canvas immediately
  useEffect(() => {
    if (activeCreator !== 'doodle') return;
    const bp = buildDoodleBlueprint(strokes, doodleMode, 4.5, `Doodle ${doodleMode}`);
    onBlueprintChange(bp, 'doodle');
    // Only run on entering the doodle creator
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCreator]);

  // Apply doodle live when user draws/changes mode
  const applyDoodle = (nextStrokes = strokes, nextMode = doodleMode) => {
    const bp = buildDoodleBlueprint(nextStrokes, nextMode, 4.5, `Doodle ${nextMode}`);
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
    drawingRef.current = { active: true, current: [p] };
  };

  const handleDoodleMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current.active) return;
    const p = toCanvasPct(e);
    const cur = drawingRef.current.current;
    const last = cur[cur.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.8) return;
    cur.push(p);
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.strokeStyle = '#e84855';
      ctx.lineCap = 'round';
      ctx.lineWidth = (7.5 / 100) * canvas.width;
      ctx.beginPath();
      ctx.moveTo((last[0] / 100) * canvas.width, (last[1] / 100) * canvas.height);
      ctx.lineTo((p[0] / 100) * canvas.width, (p[1] / 100) * canvas.height);
      ctx.stroke();
    }
  };

  const handleDoodleUp = () => {
    if (!drawingRef.current.active) return;
    drawingRef.current.active = false;
    const cur = drawingRef.current.current;
    if (cur.length >= 2) {
      const next = [...strokes, { points: cur, width: 7.5 }];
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
    onToast(removed > 0 ? `Fixed ${removed} floating blocks!` : 'All blocks are attached!', 'success');
  };

  const handlePickToy = async (toyId: typeof KID_TOYS[number]['id']) => {
    setBusyToy(toyId);
    try {
      if (toyId === 'pencil-cup') {
        onBlueprintChange({
          title: 'Spiral Pencil Cup',
          description: 'Fun twisted pencil cup',
          category: 'holder',
          suggestedColor: '#0EA5A4',
          parts: [{ type: 'twistedCup', radiusBottom: 24, radiusTop: 30, height: 64, wallThickness: 3.0, bottomThickness: 3.2, radialSegments: 10, twistDegrees: 75, position: [0, 32, 0] }],
        });
      } else if (toyId === 'crown') {
        onBlueprintChange({
          title: 'Maker Crown',
          description: 'Royal 6-point mini crown',
          category: 'decor',
          suggestedColor: '#F59E0B',
          parts: [{ type: 'crownRing', outerRadius: 34, height: 26, points: 6, wallThickness: 4, position: [0, 13, 0] }],
        });
      } else {
        const promptMap: Record<string, string> = {
          kitty: 'cute cat wearing a crown',
          rocket: 'mini rocket ship',
          'heart-dish': 'heart trinket dish',
          fidget: 'fidget spinner top',
        };
        const r = await api.aiGenerate(promptMap[toyId], 'blueprint');
        if (r.blueprint) onBlueprintChange(r.blueprint);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Could not build toy', 'error');
    } finally {
      setBusyToy(null);
    }
  };

  if (activeCreator === 'doodle') {
    return (
      <section className="card kid-card" aria-label="Doodle creator">
        <div className="kid-section-head">
          <h2>Draw a picture!</h2>
        </div>

        <canvas
          ref={canvasRef}
          width={400}
          height={400}
          className="doodle-canvas kid-doodle-canvas"
          aria-label="Drawing pad"
          onPointerDown={handleDoodleDown}
          onPointerMove={handleDoodleMove}
          onPointerUp={handleDoodleUp}
          onPointerCancel={handleDoodleUp}
        />

        <div className="kid-stamp-row" role="group" aria-label="Picture stamps">
          {DOODLE_STAMPS.map((st) => (
            <button
              key={st.id}
              type="button"
              className="kid-pill-btn"
              onClick={() => {
                const s = stampStrokes(st.id);
                setStrokes(s);
                applyDoodle(s);
              }}
            >
              <span aria-hidden="true">{st.emoji}</span>
              <span>{st.label}</span>
            </button>
          ))}
        </div>

        <div className="kid-style-grid" role="group" aria-label="3D shape style">
          {([
            ['relief', 'Plaque'],
            ['charm', 'Keychain'],
            ['cutter', 'Cutter'],
          ] as const).map(([val, label]) => (
            <button
              key={val}
              type="button"
              className={`kid-choice-btn ${doodleMode === val ? 'active' : ''}`}
              aria-pressed={doodleMode === val}
              onClick={() => {
                setDoodleMode(val);
                applyDoodle(strokes, val);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="btn-grid-2">
          <button
            type="button"
            className="btn btn-soft kid-action-btn"
            onClick={() => {
              const next = strokes.slice(0, -1);
              setStrokes(next);
              applyDoodle(next);
            }}
          >
            <RotateCcw size={18} aria-hidden="true" /> Undo
          </button>
          <button
            type="button"
            className="btn btn-soft kid-action-btn"
            onClick={() => setStrokes([])}
          >
            <Trash2 size={18} aria-hidden="true" /> Clear
          </button>
        </div>
      </section>
    );
  }

  if (activeCreator === 'voxel') {
    return (
      <section className="card kid-card" aria-label="Block builder">
        <div className="kid-section-head">
          <h2>Tap blocks to build!</h2>
        </div>

        <div className="btn-grid-2">
          <button
            type="button"
            className={`btn kid-toggle-btn ${voxelTool === 'add' ? 'btn-teal' : 'btn-soft'}`}
            aria-pressed={voxelTool === 'add'}
            onClick={() => onVoxelToolChange('add')}
          >
            <Blocks size={20} aria-hidden="true" /> Add Block
          </button>
          <button
            type="button"
            className={`btn kid-toggle-btn ${voxelTool === 'erase' ? 'btn-primary' : 'btn-soft'}`}
            aria-pressed={voxelTool === 'erase'}
            onClick={() => onVoxelToolChange('erase')}
          >
            <Eraser size={20} aria-hidden="true" /> Erase
          </button>
        </div>

        <div className="kid-tool-row">
          <button
            type="button"
            className={`btn btn-soft kid-action-btn ${voxelMirrorX ? 'active' : ''}`}
            aria-pressed={voxelMirrorX}
            onClick={() => onVoxelMirrorChange(!voxelMirrorX)}
          >
            <FlipHorizontal2 size={18} aria-hidden="true" /> Mirror
          </button>
          <button type="button" className="btn btn-soft kid-action-btn" onClick={onVoxelUndo}>
            <RotateCcw size={18} aria-hidden="true" /> Undo
          </button>
          <button type="button" className="btn btn-soft kid-action-btn" onClick={autoFixFloatingVoxels}>
            <Wand2 size={18} aria-hidden="true" /> Fix
          </button>
          <button type="button" className="btn btn-soft kid-action-btn" onClick={onVoxelClear}>
            <Trash2 size={18} aria-hidden="true" /> Clear
          </button>
        </div>

        <div className="field">
          <span className="kid-mini-label">Start from a shape</span>
          <div className="kid-template-grid">
            {VOXEL_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="kid-choice-btn"
                onClick={() => onVoxelChange(tpl.voxels, voxelSize, `Voxel ${tpl.label}`)}
              >
                <span aria-hidden="true">
                  {tpl.id === 'heart' ? '❤️' : tpl.id === 'robot' ? '🤖' : tpl.id === 'castle' ? '🏰' : '👑'}
                </span>
                <span>{tpl.label}</span>
              </button>
            ))}
          </div>
        </div>
      </section>
    );
  }

  if (activeCreator === 'nameplate') {
    return (
      <section className="card kid-card" aria-label="Name tag and keychain creator">
        <div className="field">
          <label htmlFor="kid-name-input" className="kid-big-label">Your Name</label>
          <input
            id="kid-name-input"
            type="text"
            className="kid-name-input"
            maxLength={12}
            value={nameText}
            placeholder="ALANA"
            onChange={(e) => setNameText(e.target.value)}
          />
        </div>

        <div className="field">
          <span className="kid-mini-label">Shape</span>
          <div className="kid-shape-grid" role="group" aria-label="Tag shape">
            {PLATE_SHAPES.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`kid-shape-btn ${plateShape === s.id ? 'active' : ''}`}
                aria-pressed={plateShape === s.id}
                onClick={() => setPlateShape(s.id)}
              >
                <MiniShapeIcon shape={s.id} />
                <span>{s.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="kid-mini-label">Charm</span>
          <div className="kid-charm-grid" role="group" aria-label="Side charm">
            {CHARM_OPTIONS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`kid-shape-btn ${charm === c.id ? 'active' : ''}`}
                aria-pressed={charm === c.id}
                onClick={() => setCharm(c.id)}
              >
                <MiniShapeIcon shape={c.id} />
                <span>{c.label}</span>
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className={`btn kid-toggle-btn ${keychainLoop ? 'btn-teal' : 'btn-soft'}`}
          aria-pressed={keychainLoop}
          onClick={() => setKeychainLoop((v) => !v)}
        >
          <KeyRound size={20} aria-hidden="true" />
          Keychain Ring: {keychainLoop ? 'ON' : 'OFF'}
        </button>
      </section>
    );
  }

  if (activeCreator === 'toys') {
    return (
      <section className="card kid-card" aria-label="Toy workshop">
        <div className="kid-section-head">
          <h2>Pick a toy to make!</h2>
        </div>

        <div className="kid-toy-grid">
          {KID_TOYS.map((toy) => (
            <button
              key={toy.id}
              type="button"
              className={`kid-picture-tile accent-${toy.accent}`}
              disabled={busyToy !== null}
              onClick={() => void handlePickToy(toy.id)}
            >
              <KidToyArt id={toy.id} className="kid-tile-art" />
              <span className="kid-tile-label">
                {busyToy === toy.id ? 'Making…' : toy.label}
              </span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  // Library / Import (Kid simplified)
  return (
    <section className="card kid-card" aria-label="My saved toys and files">
      <div className="kid-section-head">
        <h2>My Toys</h2>
      </div>

      <div className="btn-grid-2">
        <button type="button" className="btn btn-teal kid-action-btn" onClick={onSaveLibrary}>
          <BookmarkPlus size={19} aria-hidden="true" /> Save This
        </button>
        <button
          type="button"
          className="btn btn-soft kid-action-btn"
          onClick={() => fileInputRef.current?.click()}
        >
          <UploadCloud size={19} aria-hidden="true" /> Open File
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".stl,.obj"
          className="visually-hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f && /\.(stl|obj)$/i.test(f.name)) onImportFile(f);
            e.target.value = '';
          }}
        />
      </div>

      <div className="kid-library-grid">
        {libraryItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className="kid-library-card"
            onClick={() => onLoadItem(item)}
          >
            <span className="kid-library-dot" style={{ background: item.color }} aria-hidden="true">
              {item.title.slice(0, 1).toUpperCase()}
            </span>
            <span className="kid-library-title">{item.title}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
