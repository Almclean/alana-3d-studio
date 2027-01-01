import { parentPort, workerData } from 'node:worker_threads';
import type { SculptBlueprint } from '../../../../shared/types.js';
import { meshToBinaryStl, computeMeshStats } from '../../slicer/stlParser.js';
import { compileSculpt } from './compiler.js';

const mesh = compileSculpt(workerData as SculptBlueprint);
const stl = meshToBinaryStl(mesh);
parentPort!.postMessage({ stl, stats: computeMeshStats(mesh) }, [stl.buffer as ArrayBuffer]);
