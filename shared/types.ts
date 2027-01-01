export const TINA2_PLUS_SPECS = {
  modelName: 'Entina Tina 2 Plus v3',
  bedX: 100, // mm (X_p: 0..100)
  bedY: 110, // mm (Y_p: 0..110, Y_p=0 is front)
  bedZ: 100, // mm (Z_p: 0..100)
  safeMargin: 2, // mm per side -> safe 96 x 106 x 96
  nozzleDiameter: 0.4,
  filamentDiameter: 1.75,
  maxNozzleTemp: 245,
  maxBedTemp: 80,
  maxSpeedMmS: 250,
  maxFilenameChars: 20, // firmware microSD limit (stem before .gcode)
  defaultMachineType: 'ENTINA TINA2Plus',
} as const;

export type PrintPresetId = 'quick-quiet' | 'balanced' | 'super-smooth' | 'extra-strong';
export type MaterialId = 'PLA' | 'PLA_PLUS' | 'PETG' | 'TPU';

export interface SliceSettings {
  preset: PrintPresetId;
  material: MaterialId;
  layerHeight: number;
  infillDensity: number; // 0..100
  wallCount: number;
  printSpeed: number; // mm/s
  travelSpeed: number; // mm/s
  fanPercent: number; // 0..100
  nozzleTemp: number; // C
  bedTemp: number; // C
  /** Omitted means automatic. brimMode, if present, takes precedence over the legacy switch. */
  brim?: boolean;
  brimMode?: 'auto' | 'on' | 'off';
  supports?: boolean;
  addPlinth?: boolean | 'auto';
  scale: number; // 0.25..2.5
  rotationZ: number; // degrees in printer Z-up frame (yaw around vertical axis)
}

export interface LayerPreviewLayer {
  z: number;
  walls: number[]; // flat [x1,y1,x2,y2,...] in printer Z-up coords (X:0..100, Y:0..110)
  infill: number[];
  support: number[];
  brim: number[];
}

export interface LayerPreviewData {
  layerHeight: number;
  layers: LayerPreviewLayer[];
}

export interface Printability {
  riskLevel: 'safe' | 'caution' | 'high';
  metrics: {
    /** Projected bed-facing facets within 0.05 mm of the plate. */
    contactAreaMm2: number;
    contactIslandCount: number;
    smallestContactAreaMm2: number;
    /** Fused model section at the first extrusion height, excluding brim and supports. */
    firstLayerAreaMm2: number;
    islandCount: number;
    smallestIslandAreaMm2: number;
    /** Area inside the actual outer wall centreline (half a bead inset). */
    outerWallAreaMm2: number;
    footprintWidthMm: number;
    footprintDepthMm: number;
    aspectRatio: number;
    overhangPercent: number;
    /** Largest sampled distance from new plastic to previous-layer material. */
    maxUnsupportedMm: number;
    /** Layers with a jump over 1 mm or no previous section. */
    unsupportedLayerCount: number;
    midAirIslandCount: number;
  };
  safeguards: { brim: boolean; brimWidthMm: number; supports: boolean; plinth: boolean };
  autoApplied: Array<'brim' | 'supports' | 'plinth'>;
  warnings: string[];
}

export interface PrintabilityCheck {
  dimensionsMm: { x: number; y: number; z: number };
  fitsBed: boolean;
  overhangPercent: number;
  printability: Printability;
  warnings: string[];
}

export interface SliceResult extends PrintabilityCheck {
  jobId: string;
  filename: string;
  estimatedSeconds: number;
  filamentMm: number;
  filamentGrams: number;
  filamentCostUsd: number;
  layerCount: number;
  slicerEngine: 'builtin' | 'prusaslicer' | 'orcaslicer';
  preview: LayerPreviewData;
}

export interface MeshStats {
  triangleCount: number;
  dimensionsMm: { x: number; y: number; z: number };
  volumeCm3: number;
  surfaceAreaCm2: number;
  fitsBed: boolean;
  overhangPercent: number;
}

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

export type BlueprintPrimitive =
  | 'box'
  | 'roundedBox'
  | 'cylinder'
  | 'cone'
  | 'sphere'
  | 'torus'
  | 'prism'
  | 'heart'
  | 'star'
  | 'cloud'
  | 'crownRing'
  | 'twistedCup'
  | 'extrudePolygon'
  | 'text3d'
  | 'voxelGrid';

export interface BlueprintPart {
  name?: string;
  type: BlueprintPrimitive;
  position?: Vec3; // Three.js Y-up coordinates (mm), center of part unless noted
  rotation?: Vec3; // degrees [rx, ry, rz]
  scale?: Vec3;
  // box / roundedBox
  size?: Vec3; // [w, h, d]
  radius?: number;
  // cylinder / cone / prism / twistedCup
  radiusTop?: number;
  radiusBottom?: number;
  height?: number;
  radialSegments?: number;
  // torus / crownRing
  tube?: number;
  arc?: number; // radians
  points?: number; // crown peaks or star points
  // twistedCup
  wallThickness?: number;
  twistDegrees?: number;
  bottomThickness?: number;
  // heart / star / cloud / extrudePolygon
  outerRadius?: number;
  innerRadius?: number;
  depth?: number;
  bevel?: boolean;
  polygon?: Vec2[];
  holes?: Vec2[][];
  // text3d
  text?: string;
  fontSize?: number;
  fontName?: 'helvetiker_bold' | 'gentilis_bold' | 'optimer_bold';
  // voxelGrid
  voxelSize?: number;
  voxels?: Vec3[]; // integer grid coordinates [gx, gy, gz] where gy >= 0
}

export interface Blueprint3D {
  title: string;
  description: string;
  category: 'figurine' | 'toy' | 'holder' | 'keychain' | 'castle' | 'decor' | 'voxel' | 'doodle';
  autoBase?: boolean;
  suggestedColor?: string;
  parts: BlueprintPart[];
}

export type SculptOperation = 'smoothUnion' | 'union' | 'smoothSubtract' | 'subtract' | 'intersect' | 'smoothIntersect';

/** Y-up millimetres. Endpoints are in world coordinates. Euler angles are XYZ degrees. */
export type SculptPart = {
  name?: string;
  op?: SculptOperation;
  k?: number;
  mirrorX?: boolean;
} & (
  | { type: 'sweep'; points: Vec3[]; radii: number[] }
  | { type: 'capsule'; a: Vec3; b: Vec3; radius: number }
  | { type: 'roundedCone'; a: Vec3; b: Vec3; r1: number; r2: number }
  | ({ position: Vec3; rotation?: Vec3 } & (
    | { type: 'prism'; sides: number; radius: number; height: number }
    | { type: 'ellipsoid'; radii: Vec3 }
    | { type: 'sphere'; radius: number }
    | { type: 'torus'; radius: number; tube: number }
    | { type: 'roundedBox'; size: Vec3; radius: number }
    | { type: 'cylinder' | 'cone'; height: number; radiusBottom: number; radiusTop: number }
  ))
);

export interface SculptLayer {
  type: 'twist' | 'bend' | 'grooves' | 'fbm' | 'wave';
  center: Vec3;
  radius: number;
  amplitude: number; // mm of relief, or degrees for twist/bend
  direction: Vec3;
  period: number;
}

export interface SculptBlueprint {
  title: string;
  description: string;
  suggestedColor: string;
  flatBase: boolean;
  parts: SculptPart[];
  layers?: SculptLayer[];
}

export interface VoxelModel {
  title: string;
  description: string;
  voxelSize: number;
  voxels: Vec3[]; // integer grid [x, y, z] where y=0 is bottom layer
  suggestedColor?: string;
}

export interface DoodleModel {
  title: string;
  description: string;
  /** Polylines in normalized 0..100 drawing pad space (0,0 = top-left) */
  strokes: Array<{ points: Vec2[]; width: number }>;
  mode: 'relief' | 'cutter' | 'charm';
  suggestedColor?: string;
}

export type PrinterConnectionMode = 'wifi' | 'virtual';

export type PrinterStateText =
  | 'Idle'
  | 'Operational'
  | 'Heating'
  | 'Leveling'
  | 'Printing'
  | 'Paused'
  | 'Finished'
  | 'Offline'
  | 'Error';

export interface PrinterStatus {
  mode: PrinterConnectionMode;
  connected: boolean;
  stateText: PrinterStateText;
  sdReady: boolean;
  fileName: string | null;
  progressPercent: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  estimatedTotalSeconds: number;
  nozzleActual: number;
  nozzleTarget: number;
  bedActual: number;
  bedTarget: number;
  message?: string;
  firmwareVersion?: string;
  lastError?: string | null;
}

export interface DiscoveredPrinter {
  host: string;
  port: number;
  name: string;
  apiVersion?: string;
  server?: string;
}

export type PrinterUploadPhase =
  | 'slicing'
  | 'uploading'
  | 'waiting'
  | 'retrying'
  | 'done'
  | 'failed'
  | 'cancelled';

export type ServerUploadPhase = Exclude<PrinterUploadPhase, 'slicing'>;

export interface PrinterUploadJobStatus {
  uploadId: string;
  jobId: string;
  filename: string;
  mode: PrinterConnectionMode;
  startPrint: boolean;
  phase: ServerUploadPhase;
  bytesSent: number;
  totalBytes: number;
  percent: number;
  attempt: number;
  maxAttempts: number;
  retryDelayMs?: number;
  nextRetryAt?: number;
  statusDetail: string;
  message?: string;
  error?: string;
  canRetry: boolean;
  alreadyPrinting?: boolean;
  uncertainOutcome?: boolean;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  printerStatus?: PrinterStatus;
}

export interface AppSettingsPublic {
  printerMode: PrinterConnectionMode;
  printerHost: string;
  printerPort: number;
  hasPrinterApiKey: boolean;
  machineType: string;
  customStartGcode: string;
  customEndGcode: string;
  useSampleOverrides: boolean;
  sampleFilename: string | null;
  slicerPreference: 'builtin' | 'external';
  externalSlicerPath: string;
  externalSlicerDetected: string | null;
  aiKeys: {
    gemini: boolean;
    openai: boolean;
    meshy: boolean;
    tripo: boolean;
  };
  geminiModel: string;
  geminiThinkingLevel: GeminiThinkingLevel;
  spoolCostPerKgUsd: number;
}

export type GeminiThinkingLevel = 'low' | 'medium' | 'high' | 'default';

export interface AppSettingsUpdate {
  printerMode?: PrinterConnectionMode;
  printerHost?: string;
  printerPort?: number;
  printerApiKey?: string;
  machineType?: string;
  customStartGcode?: string;
  customEndGcode?: string;
  useSampleOverrides?: boolean;
  slicerPreference?: 'builtin' | 'external';
  externalSlicerPath?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  geminiThinkingLevel?: GeminiThinkingLevel;
  openaiApiKey?: string;
  meshyApiKey?: string;
  tripoApiKey?: string;
  clearGeminiKey?: boolean;
  clearOpenaiKey?: boolean;
  clearMeshyKey?: boolean;
  clearTripoKey?: boolean;
  spoolCostPerKgUsd?: number;
}

export interface LibraryItem {
  id: string;
  title: string;
  description: string;
  category: string;
  color: string;
  createdAt: string;
  source: 'starter' | 'ai' | 'creator' | 'upload' | 'voxel' | 'doodle';
  dimensionsMm: { x: number; y: number; z: number };
  triangleCount: number;
  estimatedMinutes?: number;
  blueprint?: Blueprint3D;
}

export type AiStyle = 'sculpt' | 'blueprint' | 'voxel' | 'doodle';

export interface SculptOptions {
  refine?: boolean;
  maxRounds?: number;
  timeLimitMs?: number;
  referenceImageBase64?: string;
}

export interface SculptChecks extends Pick<MeshStats, 'fitsBed' | 'triangleCount' | 'dimensionsMm' | 'overhangPercent'> {
  watertight: boolean;
  singleBody: boolean;
  flatBase: boolean;
  baseAreaMm2: number;
  minFeature: boolean;
  thinAreaMm2: number;
  valid: boolean;
}

export interface SculptRound {
  round: number;
  score: number | null;
  subScores?: { silhouette: number; flow: number; detail: number; printability: number };
  critique: string[];
  checks?: SculptChecks;
  error?: string;
  elapsedMs: number;
  meshMs?: number;
  renderMs?: number;
  apiCalls: number;
}

export interface SculptHistory {
  rounds: SculptRound[];
  bestRound: number | null;
  apiCalls: number;
  elapsedMs: number;
  stop: 'single' | 'score' | 'rounds' | 'timeout' | 'invalid' | 'provider';
}

export interface AiGenerateResponse {
  mode: AiStyle | 'job';
  engine: 'offline' | 'gemini' | 'openai' | 'meshy' | 'tripo';
  model?: string;
  note?: string;
  sculpt?: SculptBlueprint;
  sculptHistory?: SculptHistory;
  stlUrl?: string;
  stats?: MeshStats;
  blueprint?: Blueprint3D;
  voxel?: VoxelModel;
  doodle?: DoodleModel;
  jobId?: string;
}

export type AiGenPhase =
  | 'connecting'
  | 'thinking'
  | 'streaming'
  | 'parsing'
  | 'meshing'
  | 'fallback'
  | 'done'
  | 'error'
  | 'cancelled';

export interface AiTraceEvent {
  ts: number; // elapsed ms since job start
  phase: AiGenPhase;
  message: string;
}

export interface AiGenJobStatus {
  jobId: string;
  prompt: string;
  style: AiStyle;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  phase: AiGenPhase;
  engine?: AiGenerateResponse['engine'];
  model?: string;
  elapsedMs: number;
  thoughtText: string;
  outputChars: number;
  thoughtTokens: number;
  outputTokens: number;
  chunksReceived: number;
  trace: AiTraceEvent[];
  result?: AiGenerateResponse;
  error?: string;
}

export interface GeminiTestResult {
  ok: boolean;
  model?: string;
  message: string;
}

export interface GeminiModelOption {
  id: string;
  displayName: string;
}

export interface GeminiModelsResponse {
  ok: boolean;
  models: GeminiModelOption[];
  error?: string;
}

export interface AiJobStatus {
  jobId: string;
  provider: 'meshy' | 'tripo';
  status: 'pending' | 'running' | 'succeeded' | 'failed';
  progress: number;
  title: string;
  stlUrl?: string;
  libraryId?: string;
  stats?: MeshStats;
  error?: string;
}

export const FILAMENT_COLORS = [
  { name: 'Cherry Coral', hex: '#FF5A5F' },
  { name: 'Ocean Teal', hex: '#0EA5A4' },
  { name: 'Sunshine Amber', hex: '#F59E0B' },
  { name: 'Bubblegum Pink', hex: '#EC4899' },
  { name: 'Mint Green', hex: '#10B981' },
  { name: 'Cobalt Blue', hex: '#2563EB' },
  { name: 'Cloud White', hex: '#F3F0EA' },
  { name: 'Midnight Slate', hex: '#333B48' },
] as const;

// Coordinate transform helpers between Three.js Y-up viewport and Printer Z-up space
// Three.js: X in [-50, 50], Y in [0, 100] (up), Z in [-55, 55] (+Z front)
// Printer:  X_p in [0, 100], Y_p in [0, 110] (0 front), Z_p in [0, 100] (up)
// Both maps have determinant +1 so triangle winding / outward normals are preserved.
export function threeToPrinter(x: number, y: number, z: number): Vec3 {
  return [x + TINA2_PLUS_SPECS.bedX / 2, TINA2_PLUS_SPECS.bedY / 2 - z, y];
}

export function printerToThree(xp: number, yp: number, zp: number): Vec3 {
  return [xp - TINA2_PLUS_SPECS.bedX / 2, zp, TINA2_PLUS_SPECS.bedY / 2 - yp];
}
