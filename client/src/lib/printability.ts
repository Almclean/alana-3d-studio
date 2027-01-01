import type { PrintabilityCheck, SliceSettings } from '@shared/types';

export const quickScales = [50, 65, 75, 100];

export function printDecision(check: PrintabilityCheck) {
  if (!check.fitsBed || !check.printability.metrics.outerWallAreaMm2) return 'block';
  return check.printability.riskLevel === 'high' ? 'confirm' : 'send';
}

// Quality and material changes must not silently undo an adult's choices.
export function modelSettings(s: SliceSettings): Partial<SliceSettings> {
  const { scale, rotationZ, brimMode, brim, supports, addPlinth } = s;
  return { scale, rotationZ, brimMode, brim, supports, addPlinth };
}
