import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { MeshStats, SculptBlueprint, SculptChecks } from '../../../../shared/types.js';

const maxBytes = 64 * 1024 * 1024;
const lifetimeMs = 15 * 60_000;
const meshes = new Map<string, Buffer>();
let activeWorkers = 0;

export function cacheMesh(stl: Uint8Array): string {
  let bytes = stl.byteLength;
  for (const mesh of meshes.values()) bytes += mesh.byteLength;
  for (const [id, mesh] of meshes) {
    if (bytes <= maxBytes) break;
    meshes.delete(id);
    bytes -= mesh.byteLength;
  }
  const id = randomUUID();
  meshes.set(id, Buffer.from(stl.buffer, stl.byteOffset, stl.byteLength));
  setTimeout(() => meshes.delete(id), lifetimeMs).unref();
  return `/api/ai/mesh/${id}.stl`;
}

export function getSculptMesh(id: string): Buffer | undefined {
  return meshes.get(id);
}

interface Output {
  stl: Uint8Array;
  stats: MeshStats;
}
export interface Preview extends Output {
  checks: SculptChecks;
  png: Uint8Array;
  meshMs: number;
  renderMs: number;
}

export async function generateSculptMesh(sculpt: SculptBlueprint, signal?: AbortSignal) {
  const { stl, stats } = await runWorker<Output>(sculpt, false, signal);
  return { stlUrl: cacheMesh(stl), stats };
}

export function previewSculpt(sculpt: SculptBlueprint, signal?: AbortSignal) {
  return runWorker<Preview>(sculpt, true, signal);
}

async function runWorker<T extends Output>(sculpt: SculptBlueprint, preview: boolean, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (activeWorkers >= 2) throw new Error('The clay sculptor is busy. Try again in a moment.');
  const url = new URL(import.meta.url.endsWith('.ts') ? './devWorker.mjs' : './worker.js', import.meta.url);
  const worker = new Worker(url, { workerData: { sculpt, preview }, execArgv: [] });
  activeWorkers++;
  let timeout: NodeJS.Timeout | undefined;
  let cancel: () => void = () => {};
  try {
    return await new Promise<T>((resolve, reject) => {
      cancel = () => reject(signal?.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      timeout = setTimeout(() => reject(new Error('Clay sculpting timed out.')), 15_000);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Clay sculpting stopped unexpectedly.')));
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
    void worker.terminate();
    activeWorkers--;
  }
}
