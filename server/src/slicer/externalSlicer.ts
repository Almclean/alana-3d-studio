import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Printability, SliceSettings } from '../../../shared/types.js';
import { MATERIALS } from '../../../shared/presets.js';
import { detectExternalSlicer } from '../config/settingsStore.js';
import { buildEndGcode, buildStartGcode, firstLayerTemperature } from '../config/tina2PlusProfile.js';
import { parseGcodeToPreview } from './gcodeAnalyzer.js';
import { computeMeshStats, meshToBinaryStl, type ParsedMesh } from './stlParser.js';

const execFileAsync = promisify(execFile);

export async function sliceWithExternal(
  mesh: ParsedMesh,
  settings: SliceSettings,
  options: { printability: Printability; binPath?: string; machineType: string; customStartGcode?: string; customEndGcode?: string; spoolCostPerKgUsd?: number; timeoutMs?: number },
) {
  const bin = detectExternalSlicer(options.binPath);
  if (!bin) throw new Error('No external slicer (PrusaSlicer / OrcaSlicer / CuraEngine) found.');
  if (!/prusa|orca/i.test(path.basename(bin))) {
    throw new Error(`Unsupported external CLI slicer: ${path.basename(bin)}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alana-slice-'));
  const stlPath = path.join(tmpDir, 'model.stl');
  const gcodePath = path.join(tmpDir, 'out.gcode');
  const iniPath = path.join(tmpDir, 'tina2plus.ini');

  try {
    fs.writeFileSync(stlPath, meshToBinaryStl(mesh));
    const startBlock = buildStartGcode(settings, options.customStartGcode).join('\\n');
    const endBlock = buildEndGcode(options.customEndGcode).join('\\n');
    const ini = [
      'bed_shape = 0x0,100x0,100x110,0x110',
      'max_print_height = 100',
      'nozzle_diameter = 0.4',
      'filament_diameter = 1.75',
      `layer_height = ${settings.layerHeight}`,
      `first_layer_height = ${Math.max(0.2, settings.layerHeight)}`,
      `perimeters = ${settings.wallCount}`,
      `fill_density = ${settings.infillDensity}%`,
      `perimeter_speed = ${Math.round(settings.printSpeed * 0.7)}`,
      `infill_speed = ${settings.printSpeed}`,
      `travel_speed = ${settings.travelSpeed}`,
      `temperature = ${Math.round(settings.nozzleTemp)}`,
      `first_layer_temperature = ${firstLayerTemperature(settings)}`,
      `first_layer_speed = ${Math.min(20, settings.printSpeed)}`,
      'disable_fan_first_layers = 2',
      'full_fan_speed_layer = 4',
      `max_fan_speed = ${settings.fanPercent}`,
      `min_fan_speed = ${settings.fanPercent}`,
      `bed_temperature = ${Math.round(settings.bedTemp)}`,
      `first_layer_bed_temperature = ${Math.round(settings.bedTemp)}`,
      `brim_width = ${options.printability.safeguards.brimWidthMm}`,
      `support_material = ${settings.supports ? 1 : 0}`,
      `start_gcode = ;MachineType:${options.machineType}\\n${startBlock}`,
      `end_gcode = ${endBlock}`,
    ].join('\n');
    fs.writeFileSync(iniPath, ini, 'utf8');

    const execTimeout = Math.max(1000, Math.min(options.timeoutMs ?? 60000, 300000));
    await execFileAsync(bin, ['--export-gcode', '--load', iniPath, '--output', gcodePath, stlPath], { timeout: execTimeout });
    const gcode = fs.readFileSync(gcodePath, 'utf8');
    const parsed = parseGcodeToPreview(gcode, settings.layerHeight);
    const stats = computeMeshStats(mesh);
    const volumeCm3 = (parsed.filamentMm * Math.PI * 0.875 * 0.875) / 1000;
    const filamentGrams = Number((volumeCm3 * MATERIALS[settings.material].densityGcm3).toFixed(1));
    const cost = Number(((filamentGrams / 1000) * (options.spoolCostPerKgUsd ?? 20)).toFixed(2));
    return {
      gcode,
      estimatedSeconds: parsed.estimatedSeconds,
      filamentMm: Number(parsed.filamentMm.toFixed(1)),
      filamentGrams,
      filamentCostUsd: cost,
      layerCount: parsed.layerCount,
      dimensionsMm: stats.dimensionsMm,
      fitsBed: stats.fitsBed,
      overhangPercent: stats.overhangPercent,
      printability: options.printability,
      warnings: options.printability.warnings,
      preview: parsed.preview,
      engine: (/orca/i.test(bin) ? 'orcaslicer' : 'prusaslicer') as 'orcaslicer' | 'prusaslicer',
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}
