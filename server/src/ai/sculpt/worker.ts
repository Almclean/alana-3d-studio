import { parentPort, workerData } from 'node:worker_threads';
import type { SculptBlueprint } from '../../../../shared/types.js';
import { meshToBinaryStl, computeMeshStats } from '../../slicer/stlParser.js';
import { compileChecked, compileSculpt } from './compiler.js';
import { renderMultiview } from './multiviewRenderer.js';

const sculpt = workerData.sculpt as SculptBlueprint;
if (workerData.preview) {
  const start = performance.now();
  const { mesh, checks, stats } = compileChecked(sculpt);
  const stl = meshToBinaryStl(mesh);
  const renderStart = performance.now();
  const png = renderMultiview(mesh);
  parentPort!.postMessage({
    stl, stats, checks, png, meshMs: Math.round(renderStart - start),
    renderMs: Math.round(performance.now() - renderStart),
  }, [stl.buffer as ArrayBuffer, png.buffer as ArrayBuffer]);
} else {
  const mesh = compileSculpt(sculpt);
  const stl = meshToBinaryStl(mesh);
  parentPort!.postMessage({ stl, stats: computeMeshStats(mesh) }, [stl.buffer as ArrayBuffer]);
}
