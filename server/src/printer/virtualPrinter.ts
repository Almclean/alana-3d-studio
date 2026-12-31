import { MATERIALS } from '../../../shared/presets.js';
import type { PrinterStateText, PrinterStatus } from '../../../shared/types.js';

interface SimState {
  stateText: PrinterStateText;
  fileName: string | null;
  startedAt: number;
  pausedAt: number | null;
  totalPausedMs: number;
  estimatedTotalSeconds: number;
  simSpeedMultiplier: number; // lets kids/tests watch Heating -> Leveling -> Printing smoothly
  nozzleActual: number;
  nozzleTarget: number;
  bedActual: number;
  bedTarget: number;
  message: string;
}

const sim: SimState = {
  stateText: 'Operational',
  fileName: null,
  startedAt: 0,
  pausedAt: null,
  totalPausedMs: 0,
  estimatedTotalSeconds: 0,
  simSpeedMultiplier: 24,
  nozzleActual: 22,
  nozzleTarget: 0,
  bedActual: 22,
  bedTarget: 0,
  message: 'Virtual Tina 2 Plus v3 ready (Demo Mode)',
};

function approach(current: number, target: number, step: number): number {
  if (Math.abs(target - current) <= step) return target;
  return current < target ? current + step : current - step;
}

function advance(): void {
  const now = Date.now();
  // Smooth thermal drift
  sim.nozzleActual = approach(sim.nozzleActual, sim.nozzleTarget || 22, 6);
  sim.bedActual = approach(sim.bedActual, sim.bedTarget || 22, 2);

  if (sim.stateText === 'Heating') {
    if (sim.nozzleActual >= sim.nozzleTarget - 8 && sim.bedActual >= sim.bedTarget - 5) {
      sim.stateText = 'Leveling';
      sim.message = 'Running 9-point auto bed leveling (G29)...';
      sim.startedAt = now;
    }
  } else if (sim.stateText === 'Leveling') {
    if (now - sim.startedAt >= 3000) {
      sim.stateText = 'Printing';
      sim.startedAt = now;
      sim.totalPausedMs = 0;
      sim.message = `Printing ${sim.fileName} (Simulated)`;
    }
  } else if (sim.stateText === 'Printing') {
    const activeSec = ((now - sim.startedAt - sim.totalPausedMs) / 1000) * sim.simSpeedMultiplier;
    if (activeSec >= sim.estimatedTotalSeconds) {
      sim.stateText = 'Finished';
      sim.nozzleTarget = 0;
      sim.bedTarget = 0;
      sim.message = `Finished ${sim.fileName}! Let the PEI plate cool before flexing.`;
    }
  }
}

export function getVirtualPrinterStatus(): PrinterStatus {
  advance();
  let progressPercent = 0;
  let elapsedSeconds = 0;
  let remainingSeconds = 0;

  if (sim.stateText === 'Printing' || sim.stateText === 'Paused') {
    const refNow = sim.stateText === 'Paused' && sim.pausedAt ? sim.pausedAt : Date.now();
    elapsedSeconds = Math.min(
      sim.estimatedTotalSeconds,
      Math.max(0, Math.round(((refNow - sim.startedAt - sim.totalPausedMs) / 1000) * sim.simSpeedMultiplier)),
    );
    remainingSeconds = Math.max(0, sim.estimatedTotalSeconds - elapsedSeconds);
    progressPercent = sim.estimatedTotalSeconds > 0
      ? Math.min(99, Math.round((elapsedSeconds / sim.estimatedTotalSeconds) * 100))
      : 0;
  } else if (sim.stateText === 'Finished') {
    progressPercent = 100;
    elapsedSeconds = sim.estimatedTotalSeconds;
    remainingSeconds = 0;
  }

  return {
    mode: 'virtual',
    connected: true,
    stateText: sim.stateText,
    sdReady: true,
    fileName: sim.fileName,
    progressPercent,
    elapsedSeconds,
    remainingSeconds,
    estimatedTotalSeconds: sim.estimatedTotalSeconds,
    nozzleActual: Math.round(sim.nozzleActual),
    nozzleTarget: Math.round(sim.nozzleTarget),
    bedActual: Math.round(sim.bedActual),
    bedTarget: Math.round(sim.bedTarget),
    firmwareVersion: 'Virtual v3.0',
    message: sim.message,
  };
}

export function startVirtualPrint(filename: string, estimatedSeconds: number, nozzleTemp = MATERIALS.PLA.nozzleTemp, bedTemp = MATERIALS.PLA.bedTemp): void {
  sim.fileName = filename;
  sim.estimatedTotalSeconds = Math.max(120, Math.round(estimatedSeconds));
  sim.nozzleTarget = nozzleTemp;
  sim.bedTarget = bedTemp;
  sim.startedAt = Date.now();
  sim.pausedAt = null;
  sim.totalPausedMs = 0;
  sim.stateText = 'Heating';
  sim.message = `Heating nozzle to ${nozzleTemp}°C & PEI bed to ${bedTemp}°C...`;
}

export function commandVirtualPrinter(cmd: 'pause' | 'resume' | 'cancel' | 'home' | 'preheat' | 'cooldown'): void {
  const now = Date.now();
  if (cmd === 'pause' && sim.stateText === 'Printing') {
    sim.stateText = 'Paused';
    sim.pausedAt = now;
    sim.message = 'Paused — ready to resume anytime';
  } else if (cmd === 'resume' && sim.stateText === 'Paused') {
    if (sim.pausedAt) sim.totalPausedMs += now - sim.pausedAt;
    sim.pausedAt = null;
    sim.stateText = 'Printing';
    sim.message = `Printing ${sim.fileName} (Simulated)`;
  } else if (cmd === 'cancel') {
    sim.stateText = 'Operational';
    sim.fileName = null;
    sim.nozzleTarget = 0;
    sim.bedTarget = 0;
    sim.pausedAt = null;
    sim.totalPausedMs = 0;
    sim.message = 'Print stopped — Virtual Tina 2 Plus v3 ready';
  } else if (cmd === 'home') {
    if (sim.stateText !== 'Printing') {
      sim.message = 'Homed X, Y, Z to origin';
    }
  } else if (cmd === 'preheat') {
    sim.nozzleTarget = MATERIALS.PLA.nozzleTemp;
    sim.bedTarget = MATERIALS.PLA.bedTemp;
    sim.message = `Preheating for PLA (${sim.nozzleTarget}°C / ${sim.bedTarget}°C)`;
  } else if (cmd === 'cooldown') {
    sim.nozzleTarget = 0;
    sim.bedTarget = 0;
    sim.message = 'Cooling down nozzle and PEI bed';
  }
}
