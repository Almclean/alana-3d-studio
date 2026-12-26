import type { LayerPreviewData, LayerPreviewLayer } from '../../../shared/types.js';

export interface SampleGcodeInspection {
  machineType: string | null;
  targetMachineName: string | null;
  startGcode: string;
  endGcode: string;
  hasG29: boolean;
  filamentType: string | null;
  sampleLineCount: number;
}

export function inspectSampleGcode(text: string): SampleGcodeInspection {
  const lines = text.split(/\r?\n/);
  let machineType: string | null = null;
  let targetMachineName: string | null = null;
  let filamentType: string | null = null;
  let layer0Idx = -1;
  let lastExtrudeIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const mt = line.match(/^;\s*MachineType\s*:\s*(.+)$/i);
    if (mt) machineType = mt[1].trim();
    const tmn = line.match(/^;\s*TARGET_MACHINE\.NAME\s*:\s*(.+)$/i);
    if (tmn) targetMachineName = tmn[1].trim();
    const ft = line.match(/^;\s*FilamentType\s*:\s*(.+)$/i);
    if (ft) filamentType = ft[1].trim();

    if (layer0Idx === -1 && (/^;LAYER:0\b/i.test(line) || /^;TYPE:(SKIRT|BRIM|WALL)/i.test(line))) {
      layer0Idx = i;
    }
    if (/^G1\b/i.test(line) && /\bE[-+]?\d/i.test(line) && !/M104|M140/i.test(line)) {
      lastExtrudeIdx = i;
    }
  }

  let startGcode = '';
  if (layer0Idx > 0) {
    // Keep commands after metadata comments (typically starting at M203/G28/G90/M104/M140)
    const headerSlice = lines.slice(0, layer0Idx);
    const firstCmd = headerSlice.findIndex((l) => /^\s*(M203|G28|M104|M140|G90|;\(\*+)/i.test(l));
    startGcode = (firstCmd >= 0 ? headerSlice.slice(firstCmd) : headerSlice)
      .filter((l) => !/^\s*;(FLAVOR|TIME|Filament used|Layer height|MIN|MAX|Generated|MachineType|TARGET_MACHINE|FilamentType|InfillDensity|Extruder0Temperature|BedTemperature)/i.test(l))
      .join('\n')
      .trim();
  }

  let endGcode = '';
  if (lastExtrudeIdx >= 0 && lastExtrudeIdx < lines.length - 1) {
    endGcode = lines
      .slice(lastExtrudeIdx + 1)
      .filter((l) => !/^\s*;(TIME_ELAPSED|End of Gcode|SETTING_3)/i.test(l))
      .join('\n')
      .trim();
  }

  return {
    machineType: machineType ?? targetMachineName,
    targetMachineName,
    startGcode,
    endGcode,
    hasG29: /\bG29\b/i.test(startGcode || text),
    filamentType,
    sampleLineCount: lines.length,
  };
}

export function parseGcodeToPreview(text: string, fallbackLayerHeight = 0.2): {
  preview: LayerPreviewData;
  estimatedSeconds: number;
  filamentMm: number;
  layerCount: number;
} {
  const lines = text.split(/\r?\n/);
  let estimatedSeconds = 0;
  let filamentMm = 0;
  let layerHeight = fallbackLayerHeight;

  const layers: LayerPreviewLayer[] = [];
  let curLayer: LayerPreviewLayer = { z: fallbackLayerHeight, walls: [], infill: [], support: [], brim: [] };
  let curType: 'walls' | 'infill' | 'support' | 'brim' = 'walls';
  let curX = 0, curY = 0, curZ = 0, curE = 0, maxE = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith(';')) {
      const tm = line.match(/^;TIME:(\d+)/i);
      if (tm) estimatedSeconds = Number(tm[1]);
      const fm = line.match(/^;Filament used:\s*([\d.]+)\s*m/i);
      if (fm) filamentMm = Number(fm[1]) * 1000;
      const fmm = line.match(/^;FilamentUsed:\s*([\d.]+)/i);
      if (fmm) filamentMm = Number(fmm[1]);
      const lhm = line.match(/^;Layer height:\s*([\d.]+)/i);
      if (lhm) layerHeight = Number(lhm[1]);
      if (/^;LAYER:\d+/i.test(line)) {
        if (curLayer.walls.length || curLayer.infill.length || curLayer.brim.length || curLayer.support.length) {
          layers.push(curLayer);
        }
        curLayer = { z: curZ || fallbackLayerHeight, walls: [], infill: [], support: [], brim: [] };
      } else if (/^;TYPE:/i.test(line)) {
        if (/WALL/i.test(line)) curType = 'walls';
        else if (/SUPPORT/i.test(line)) curType = 'support';
        else if (/SKIRT|BRIM/i.test(line)) curType = 'brim';
        else curType = 'infill';
      }
      continue;
    }

    const code = line.split(';')[0];
    if (!/^G[01]\b/i.test(code)) continue;
    const xm = code.match(/X([-+]?\d*\.?\d+)/i);
    const ym = code.match(/Y([-+]?\d*\.?\d+)/i);
    const zm = code.match(/Z([-+]?\d*\.?\d+)/i);
    const em = code.match(/E([-+]?\d*\.?\d+)/i);
    const nx = xm ? Number(xm[1]) : curX;
    const ny = ym ? Number(ym[1]) : curY;
    const nz = zm ? Number(zm[1]) : curZ;
    const ne = em ? Number(em[1]) : curE;

    if (zm && nz > curZ + 0.01 && nz > 0) {
      curLayer.z = Number(nz.toFixed(2));
    }
    if (em && ne > curE + 0.0001 && /^G1\b/i.test(code) && Math.hypot(nx - curX, ny - curY) > 0.05) {
      curLayer[curType].push(Number(curX.toFixed(1)), Number(curY.toFixed(1)), Number(nx.toFixed(1)), Number(ny.toFixed(1)));
      if (ne > maxE) maxE = ne;
    }
    curX = nx; curY = ny; curZ = nz; curE = ne;
  }

  if (curLayer.walls.length || curLayer.infill.length || curLayer.brim.length || curLayer.support.length) {
    layers.push(curLayer);
  }
  if (filamentMm <= 0) filamentMm = maxE;
  if (estimatedSeconds <= 0) estimatedSeconds = Math.max(180, Math.round(layers.length * 16 + filamentMm * 0.45));

  return {
    preview: { layerHeight, layers },
    estimatedSeconds,
    filamentMm,
    layerCount: Math.max(1, layers.length),
  };
}
