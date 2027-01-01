import { useState, type FormEvent } from 'react';
import { ArrowLeft, Printer, Sparkles, Square, Wand2 } from 'lucide-react';
import { routeAiStyle } from '@shared/aiStyle';
import type * as THREE from 'three';
import type {
  AiGenJobStatus,
  AiStyle,
  Blueprint3D,
  LayerPreviewData,
  LibraryItem,
  PrinterStatus,
  Vec2,
  Vec3,
} from '@shared/types';
import {
  getKidPrintButtonState,
  getKidPrinterBanner,
  KID_CREATOR_TILES,
  KID_IDEA_CHIPS,
  type KidView,
} from '../lib/uiMode';
import type { UploadSessionView } from '../lib/usePrinterUpload';
import { CreatorTileArt, IdeaChipArt } from './KidIllustrations';
import { KidCreators } from './KidCreators';
import { Viewport3D } from './Viewport3D';

interface KidHomeProps {
  kidView: KidView;
  onKidViewChange: (view: KidView) => void;
  aiJob: AiGenJobStatus | null;
  onStartAiJob: (prompt: string, style: AiStyle, useMesh3d?: boolean) => Promise<void>;
  onCancelAiJob: () => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;

  // Viewport & Model
  geometry: THREE.BufferGeometry | null;
  modelTitle: string;
  filamentColor: string;
  onColorChange: (hex: string) => void;
  scale: number;
  onScaleChange: (scale: number) => void;
  rotationZ: number;
  onRotate90: () => void;
  onAutoFit: () => void;
  onCenter: () => void;
  fitsBed: boolean;
  preview: LayerPreviewData | null;
  viewMode: 'solid' | 'layers';
  onViewModeChange: (mode: 'solid' | 'layers') => void;

  // Print
  slicing: boolean;
  sending: boolean;
  uploadSession: UploadSessionView | null;
  onShowUploadProgress: () => void;
  onPrint: () => void;
  printerStatus: PrinterStatus | null;

  // Creators
  voxels: Vec3[];
  voxelSize: number;
  voxelTool: 'add' | 'erase';
  voxelMirrorX: boolean;
  onVoxelChange: (voxels: Vec3[], voxelSize: number, title?: string) => void;
  onVoxelToolChange: (t: 'add' | 'erase') => void;
  onVoxelMirrorChange: (m: boolean) => void;
  onVoxelUndo: () => void;
  onVoxelClear: () => void;
  onToggleVoxel: (coord: Vec3, mode: 'add' | 'erase') => void;
  onBlueprintChange: (bp: Blueprint3D, source?: 'creator' | 'doodle' | 'voxel') => void;
  externalDoodle: { strokes: Array<{ points: Vec2[]; width: number }>; mode: 'relief' | 'cutter' | 'charm'; title: string } | null;
  libraryItems: LibraryItem[];
  onImportFile: (file: File) => void;
  onLoadItem: (item: LibraryItem) => void;
  onSaveLibrary: () => void;
}

export function KidHome({
  kidView,
  onKidViewChange,
  aiJob,
  onStartAiJob,
  onCancelAiJob,
  onToast,
  geometry,
  modelTitle,
  filamentColor,
  onColorChange,
  scale,
  onScaleChange,
  rotationZ,
  onRotate90,
  onAutoFit,
  onCenter,
  fitsBed,
  preview,
  viewMode,
  onViewModeChange,
  slicing,
  sending,
  uploadSession,
  onShowUploadProgress,
  onPrint,
  printerStatus,
  voxels,
  voxelSize,
  voxelTool,
  voxelMirrorX,
  onVoxelChange,
  onVoxelToolChange,
  onVoxelMirrorChange,
  onVoxelUndo,
  onVoxelClear,
  onToggleVoxel,
  onBlueprintChange,
  externalDoodle,
  libraryItems,
  onImportFile,
  onLoadItem,
  onSaveLibrary,
}: KidHomeProps) {
  const [prompt, setPrompt] = useState('');
  const busyAi = aiJob?.status === 'running';

  const runMake = async (text: string) => {
    const clean = text.trim();
    if (!clean) {
      onToast('Type what you want to make first!', 'error');
      return;
    }
    await onStartAiJob(clean, routeAiStyle(clean), false);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runMake(prompt);
  };

  const printBtn = getKidPrintButtonState({
    slicing,
    sending,
    fits: fitsBed,
    hasGeometry: Boolean(geometry),
    uploadSession,
  });

  const printerBanner = getKidPrinterBanner(printerStatus);
  const activeTile = KID_CREATOR_TILES.find((t) => t.id === kidView);

  const previewAndPrint = (
    <div className="kid-preview-col">
      <Viewport3D
        kidMode
        geometry={geometry}
        modelTitle={modelTitle}
        filamentColor={filamentColor}
        onColorChange={onColorChange}
        scale={scale}
        onScaleChange={onScaleChange}
        rotationZ={rotationZ}
        onRotate90={onRotate90}
        onAutoFit={onAutoFit}
        onCenter={onCenter}
        fitsBed={fitsBed}
        preview={preview}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
        aiJob={aiJob}
        voxelInteraction={{
          active: kidView === 'voxel',
          tool: voxelTool,
          mirrorX: voxelMirrorX,
          voxelSize,
          voxels,
          onToggleVoxel,
        }}
      />

      <button
        type="button"
        className={`btn kid-print-btn ${printBtn.action === 'reopen' ? 'btn-teal' : 'btn-primary'}`}
        disabled={printBtn.disabled}
        onClick={() => {
          if (printBtn.action === 'reopen') onShowUploadProgress();
          else onPrint();
        }}
      >
        <Printer size={26} aria-hidden="true" />
        <span>{printBtn.label}</span>
      </button>

      {printerBanner && (
        <div className={`kid-printer-banner tone-${printerBanner.tone}`} role="status" aria-live="polite">
          <span>{printerBanner.text}</span>
          {typeof printerBanner.percent === 'number' && printerBanner.percent < 100 && (
            <progress className="studio-progress" value={printerBanner.percent} max={100} aria-label="Print progress" />
          )}
        </div>
      )}
    </div>
  );

  if (kidView !== 'home') {
    return (
      <main className="kid-workspace kid-creator-workspace">
        <div className="kid-back-bar">
          <button
            type="button"
            className="btn btn-soft kid-back-btn"
            onClick={() => onKidViewChange('home')}
          >
            <ArrowLeft size={20} aria-hidden="true" />
            <span>Back</span>
          </button>
          <div className="kid-back-title">
            {activeTile && <CreatorTileArt id={activeTile.id} className="kid-back-art" />}
            <h1>{activeTile?.label ?? 'Create'}</h1>
          </div>
        </div>

        <div className={`kid-creator-grid ${kidView === 'voxel' ? 'preview-first-mobile' : ''}`}>
          <div className="kid-creator-controls">
            <KidCreators
              activeCreator={kidView}
              voxels={voxels}
              voxelSize={voxelSize}
              voxelTool={voxelTool}
              voxelMirrorX={voxelMirrorX}
              onVoxelChange={onVoxelChange}
              onVoxelToolChange={onVoxelToolChange}
              onVoxelMirrorChange={onVoxelMirrorChange}
              onVoxelUndo={onVoxelUndo}
              onVoxelClear={onVoxelClear}
              onBlueprintChange={onBlueprintChange}
              externalDoodle={externalDoodle}
              libraryItems={libraryItems}
              onImportFile={onImportFile}
              onLoadItem={onLoadItem}
              onSaveLibrary={onSaveLibrary}
              onToast={onToast}
            />
          </div>
          {previewAndPrint}
        </div>
      </main>
    );
  }

  return (
    <main className="kid-workspace">
      <div className="kid-hero-grid">
        <section className="card kid-card kid-ai-card" aria-labelledby="kid-prompt-heading">
          <form onSubmit={handleSubmit} className="kid-prompt-form">
            <label htmlFor="kid-ai-prompt" id="kid-prompt-heading" className="kid-prompt-heading">
              <Sparkles size={24} color="var(--coral)" aria-hidden="true" />
              <span>What do you want to make?</span>
            </label>

            <textarea
              id="kid-ai-prompt"
              name="prompt"
              className="kid-prompt-input"
              rows={2}
              value={prompt}
              enterKeyHint="go"
              placeholder="A cute cat with a crown, a unicorn, a castle…"
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void runMake(prompt);
                }
              }}
            />

            <div className="kid-make-row">
              <button
                type="submit"
                className="btn btn-primary kid-make-btn"
                disabled={busyAi}
              >
                <Wand2 size={24} aria-hidden="true" />
                <span>{busyAi ? 'Making…' : 'Make!'}</span>
              </button>
              {busyAi && (
                <button
                  type="button"
                  className="btn btn-soft kid-cancel-btn"
                  onClick={onCancelAiJob}
                >
                  <Square size={15} aria-hidden="true" />
                  <span>Stop</span>
                </button>
              )}
            </div>
          </form>

          <div className="kid-ideas-section" role="group" aria-label="Example ideas">
            {KID_IDEA_CHIPS.map((idea) => (
              <button
                key={idea.id}
                type="button"
                className={`kid-idea-chip accent-${idea.accent}`}
                disabled={busyAi}
                onClick={() => {
                  setPrompt(idea.prompt);
                  void runMake(idea.prompt);
                }}
              >
                <IdeaChipArt id={idea.id} className="kid-idea-art" />
                <span className="kid-idea-label">{idea.label}</span>
              </button>
            ))}
          </div>
        </section>

        {previewAndPrint}
      </div>

      <section className="kid-creators-tray" aria-label="More ways to make">
        <div className="kid-creators-grid">
          {KID_CREATOR_TILES.map((tile) => (
            <button
              key={tile.id}
              type="button"
              className={`kid-picture-tile accent-${tile.accent}`}
              onClick={() => onKidViewChange(tile.id)}
            >
              <CreatorTileArt id={tile.id} className="kid-tile-art" />
              <span className="kid-tile-label">{tile.label}</span>
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}
