import { TINA2_PLUS_SPECS, type MaterialId, type SliceSettings } from '../../../shared/types.js';
import { MATERIALS } from '../../../shared/presets.js';

export function sanitizeTinaFilename(rawName: string): string {
  const base = (rawName || 'alana_print')
    .toLowerCase()
    .replace(/\.(stl|obj|gcode|gco)$/i, '')
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  const stem = (base || 'alana_print').slice(0, TINA2_PLUS_SPECS.maxFilenameChars).replace(/_+$/g, '') || 'print';
  return `${stem}.gcode`;
}

/**
 * Removes any tool index token (e.g. T0) from temperature commands because
 * Entina Tina 2 / Tina 2 Plus Marlin firmware can ignore M104/M109/M140/M190 lines with T0.
 */
export function stripToolIndexFromTempCommands(gcode: string): string {
  return gcode
    .split(/\r?\n/)
    .map((line) => {
      if (/^\s*M(104|109|140|190)\b/i.test(line)) {
        const [cmd, ...commentParts] = line.split(';');
        const cleaned = cmd.replace(/\s+T\d+\b/gi, '').trimEnd();
        return commentParts.length > 0 ? `${cleaned} ;${commentParts.join(';')}` : cleaned;
      }
      return line;
    })
    .join('\n');
}

export interface HeaderMeta {
  estimatedSeconds: number;
  filamentMm: number;
  layerHeight: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  machineType: string;
  material: MaterialId;
  infillDensity: number;
  nozzleTemp: number;
  bedTemp: number;
}

export function buildGcodeHeader(meta: HeaderMeta): string[] {
  const mat = MATERIALS[meta.material];
  const filamentM = (meta.filamentMm / 1000).toFixed(6);
  const filamentMmStr = meta.filamentMm.toFixed(2);
  return [
    ';FLAVOR:Marlin',
    `;TIME:${Math.round(meta.estimatedSeconds)}`,
    `;Filament used: ${filamentM}m`,
    `;FilamentUsed:${filamentMmStr}`,
    `;Layer height: ${meta.layerHeight.toFixed(2)}`,
    `;MINX:${meta.minX.toFixed(2)}`,
    `;MINY:${meta.minY.toFixed(2)}`,
    `;MINZ:${meta.minZ.toFixed(2)}`,
    `;MAXX:${meta.maxX.toFixed(2)}`,
    `;MAXY:${meta.maxY.toFixed(2)}`,
    `;MAXZ:${meta.maxZ.toFixed(2)}`,
    `;TARGET_MACHINE.NAME:${meta.machineType}`,
    `;Generated with Alana3DStudio 1.0 (Entina Tina 2 Plus v3)`,
    `M140 S${Math.round(meta.bedTemp)}`,
    'M82 ;absolute extrusion mode',
    `;MachineType:${meta.machineType}`,
    `;FilamentType:${mat.id === 'PLA_PLUS' ? 'PLA+' : mat.id}`,
    `;InfillDensity:${meta.infillDensity.toFixed(1)}`,
    `;Extruder0Temperature:${Math.round(meta.nozzleTemp)}`,
    `;BedTemperature:${Math.round(meta.bedTemp)}`,
  ];
}

export function firstLayerTemperature(settings: SliceSettings): number {
  const boost = settings.material === 'PLA' && settings.nozzleTemp > 0 ? 5 : 0;
  return Math.min(TINA2_PLUS_SPECS.maxNozzleTemp, Math.round(settings.nozzleTemp + boost));
}

export function buildStartGcode(settings: SliceSettings, customStart?: string): string[] {
  const initialTemp = firstLayerTemperature(settings);
  if (customStart && customStart.trim().length > 0) {
    const replaced = customStart
      .replace(/\{nozzleTemp\}/gi, String(Math.round(settings.nozzleTemp)))
      .replace(/\{material_print_temperature_layer_0\}/gi, String(initialTemp))
      .replace(/\{bedTemp\}/gi, String(Math.round(settings.bedTemp)))
      .replace(/\{material_bed_temperature_layer_0\}/gi, String(Math.round(settings.bedTemp)));
    return stripToolIndexFromTempCommands(replaced).split(/\r?\n/);
  }
  return [
    ';(**** start.gcode for Entina Tina 2 Plus v3 ****)',
    'M203 Z15',
    `M140 S${Math.round(settings.bedTemp)} ; Start heating PEI bed`,
    'M104 S150 ; Standby nozzle temp for clean auto-leveling',
    'G28 Z',
    'G28 X Y ; Home X and Y',
    'G1 X50 Y55 F1800 ; Move to bed center',
    'G29 ; 9-point auto bed leveling',
    'M107 ; Fan off for layer 0',
    'G90 ; Absolute positioning',
    'M82 ; Extruder in absolute mode',
    `M190 S${Math.round(settings.bedTemp)} ; Wait for bed temp`,
    `M109 S${initialTemp} ; Wait for first-layer nozzle temp`,
    'G92 E0 ; Reset extruder position',
    'G1 X15 Y4 Z0.27 F2000 ; Move to front purge start',
    'G1 X85 Y4 Z0.27 E12 F1000 ; Draw purge line',
    'G92 E0 ; Reset extruder position',
    'M203 Z5',
  ];
}

export function buildEndGcode(customEnd?: string): string[] {
  if (customEnd && customEnd.trim().length > 0) {
    return stripToolIndexFromTempCommands(customEnd).split(/\r?\n/);
  }
  return [
    ';(**** end.gcode for Entina Tina 2 Plus v3 ****)',
    'M203 Z15',
    'G91 ; Relative positioning',
    'G1 E-2 F1800 ; Retract to stop oozing',
    'G90 ; Absolute positioning',
    'M104 S0 ; Turn off nozzle heater',
    'M140 S0 ; Turn off bed heater',
    'M107 ; Turn off cooling fan',
    'G28 Z F300',
    'G28 X0',
    'G1 Y100 F1800 ; Present PEI plate forward for easy removal',
    'M84 ; Disable steppers',
  ];
}
