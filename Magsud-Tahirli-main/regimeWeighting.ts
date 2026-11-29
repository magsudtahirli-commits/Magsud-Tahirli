import type { RegimeWeights } from '../types/market';

export interface RegimeScoreMultipliers {
  trend: number;
  momentum: number;
  volume: number;
  structure: number;
  meanReversion: number;
  mtf: number;
  noTradeDampener: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : 1));

/**
 * Convert the detector's regime weights into conservative score multipliers.
 * The narrow bounds intentionally prevent a regime label from overwhelming evidence.
 * Weights are relative to an 0.18 reference allocation and are not learned from future data.
 */
export function getRegimeScoreMultipliers(weights?: RegimeWeights | null): RegimeScoreMultipliers {
  if (!weights) {
    return {
      trend: 1,
      momentum: 1,
      volume: 1,
      structure: 1,
      meanReversion: 1,
      mtf: 1,
      noTradeDampener: 1,
    };
  }

  const relative = (weight: number): number => clamp(0.75 + (weight / 0.18) * 0.25, 0.75, 1.30);
  const noTrade = clamp(weights.noTradeBias, 0, 0.5);
  return {
    trend: relative(weights.trend),
    momentum: relative(weights.momentum),
    volume: relative(weights.volume),
    structure: relative(weights.structure),
    meanReversion: relative(weights.meanReversion),
    mtf: relative(weights.mtf),
    // At most a 15% reduction: uncertainty should favor WAIT, not reverse direction.
    noTradeDampener: 1 - Math.min(0.15, noTrade * 0.30),
  };
}
