import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FontLoader } from 'three/examples/jsm/loaders/FontLoader.js';
import {
  buildNameplateBlueprint,
  compileBlueprintToGeometry,
  geometryToBinaryStl,
} from '../../../shared/blueprintCompiler.js';
import type { Blueprint3D, LibraryItem } from '../../../shared/types.js';
import { LIBRARY_DIR, REPO_ROOT } from '../config/settingsStore.js';
import { composeOfflineBlueprint, composeOfflineVoxel } from '../ai/offlineComposer.js';
import { computeMeshStats, parseModelBuffer } from '../slicer/stlParser.js';

const INDEX_PATH = path.join(LIBRARY_DIR, 'index.json');

let cachedFont: ReturnType<FontLoader['parse']> | undefined;

function getServerFont() {
  if (cachedFont) return cachedFont;
  const fontPath = path.join(REPO_ROOT, 'server/node_modules/three/examples/fonts/helvetiker_bold.typeface.json');
  if (!fs.existsSync(fontPath)) return undefined;
  try {
    const json = JSON.parse(fs.readFileSync(fontPath, 'utf8'));
    cachedFont = new FontLoader().parse(json);
    return cachedFont;
  } catch {
    return undefined;
  }
}

function readIndex(): LibraryItem[] {
  fs.mkdirSync(LIBRARY_DIR, { recursive: true });
  if (!fs.existsSync(INDEX_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeIndex(items: LibraryItem[]): void {
  fs.mkdirSync(LIBRARY_DIR, { recursive: true });
  fs.writeFileSync(INDEX_PATH, JSON.stringify(items, null, 2), 'utf8');
}

export function saveLibraryModel(opts: {
  title: string;
  description: string;
  category: string;
  color: string;
  source: LibraryItem['source'];
  stlBuffer: Buffer;
  blueprint?: Blueprint3D;
  estimatedMinutes?: number;
}): LibraryItem {
  const id = `m_${crypto.randomBytes(5).toString('hex')}`;
  const stlPath = path.join(LIBRARY_DIR, `${id}.stl`);
  fs.mkdirSync(LIBRARY_DIR, { recursive: true });
  fs.writeFileSync(stlPath, opts.stlBuffer);

  const parsed = parseModelBuffer(opts.stlBuffer, `${id}.stl`);
  const stats = computeMeshStats(parsed);

  const item: LibraryItem = {
    id,
    title: opts.title.trim().slice(0, 60) || 'Untitled Model',
    description: opts.description.trim().slice(0, 180) || '',
    category: opts.category || 'toy',
    color: opts.color || '#FF5A5F',
    createdAt: new Date().toISOString(),
    source: opts.source,
    dimensionsMm: stats.dimensionsMm,
    triangleCount: stats.triangleCount,
    estimatedMinutes: opts.estimatedMinutes,
    blueprint: opts.blueprint,
  };

  const items = readIndex();
  items.unshift(item);
  writeIndex(items);
  return item;
}

export function listLibraryModels(): LibraryItem[] {
  return readIndex();
}

export function getLibraryStl(id: string): { item: LibraryItem; buffer: Buffer } | null {
  if (!/^m_[a-f0-9]+$/i.test(id)) return null;
  const item = readIndex().find((i) => i.id === id);
  const stlPath = path.join(LIBRARY_DIR, `${id}.stl`);
  if (!item || !fs.existsSync(stlPath)) return null;
  return { item, buffer: fs.readFileSync(stlPath) };
}

export function duplicateLibraryModel(id: string): LibraryItem | null {
  const found = getLibraryStl(id);
  if (!found) return null;
  return saveLibraryModel({
    title: `${found.item.title} Copy`,
    description: found.item.description,
    category: found.item.category,
    color: found.item.color,
    source: found.item.source,
    stlBuffer: found.buffer,
    blueprint: found.item.blueprint,
    estimatedMinutes: found.item.estimatedMinutes,
  });
}

export function deleteLibraryModel(id: string): boolean {
  if (!/^m_[a-f0-9]+$/i.test(id)) return false;
  const items = readIndex();
  const next = items.filter((i) => i.id !== id);
  if (next.length === items.length) return false;
  writeIndex(next);
  const stlPath = path.join(LIBRARY_DIR, `${id}.stl`);
  try { if (fs.existsSync(stlPath)) fs.unlinkSync(stlPath); } catch {}
  return true;
}

export function compileAndSaveBlueprint(bp: Blueprint3D, source: LibraryItem['source'], color?: string): LibraryItem {
  const font = getServerFont();
  const geo = compileBlueprintToGeometry(bp, font);
  const stl = Buffer.from(geometryToBinaryStl(geo));
  geo.dispose();
  return saveLibraryModel({
    title: bp.title,
    description: bp.description,
    category: bp.category,
    color: color || bp.suggestedColor || '#FF5A5F',
    source,
    stlBuffer: stl,
    blueprint: bp,
  });
}

export function seedStarterLibraryIfEmpty(): void {
  const existing = readIndex();
  if (existing.length > 0) return;

  const font = getServerFont();
  const starters: Array<{ bp: Blueprint3D; color: string; est: number }> = [
    {
      bp: buildNameplateBlueprint({
        text: 'ALANA',
        shape: 'pill',
        fontName: 'helvetiker_bold',
        width: 72,
        thickness: 3.6,
        textHeight: 2.6,
        keychainLoop: true,
        charm: 'star',
      }),
      color: '#FF5A5F',
      est: 24,
    },
    { bp: composeOfflineBlueprint('cute cat wearing a crown'), color: '#EC4899', est: 42 },
    { bp: composeOfflineBlueprint('twisted spiral pencil cup'), color: '#0EA5A4', est: 68 },
    { bp: composeOfflineBlueprint('mini rocket ship'), color: '#2563EB', est: 48 },
    { bp: composeOfflineBlueprint('heart trinket dish'), color: '#F59E0B', est: 29 },
    {
      bp: (() => {
        const vox = composeOfflineVoxel('castle');
        return {
          title: 'Voxel Castle',
          description: 'Blocky mini fortress built cube by cube',
          category: 'castle',
          suggestedColor: '#10B981',
          parts: [{ type: 'voxelGrid', voxelSize: 5, voxels: vox.voxels }],
        } satisfies Blueprint3D;
      })(),
      color: '#10B981',
      est: 52,
    },
  ];

  for (const s of starters) {
    try {
      const geo = compileBlueprintToGeometry(s.bp, font);
      const stl = Buffer.from(geometryToBinaryStl(geo));
      geo.dispose();
      saveLibraryModel({
        title: s.bp.title,
        description: s.bp.description,
        category: s.bp.category,
        color: s.color,
        source: 'starter',
        stlBuffer: stl,
        blueprint: s.bp,
        estimatedMinutes: s.est,
      });
    } catch (err) {
      console.error('Starter seed error:', s.bp.title, err);
    }
  }
}
