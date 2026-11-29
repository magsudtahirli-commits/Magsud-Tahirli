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

// Neutral allocations requested for the six evidence categories.
const BASELINE = {
  structure: 0.21,
  momentum: 0.185,
  volume: 0.1825,
  trend: 0.155,
  mtf: 0.1375,
  meanReversion: 0.13,
} as const;

/**
 * Normalize each regime profile and compare it with the neutral category allocation.
 * Multipliers are deliberately bounded: regime adaptation changes evidence influence,
 * but no category can dominate the entire signal. These are regime priors, not learned
 * historical predictive-value estimates.
 */
export function getRegimeScoreMultipliers(weights?: RegimeWeights | null): RegimeScoreMultipliers {
  if (!weights) {
    return { trend: 1, momentum: 1, volume: 1, structure: 1, meanReversion: 1, mtf: 1, noTradeDampener: 1 };
  }

  const values = {
    structure: Math.max(0, Number.isFinite(weights.structure) ? weights.structure : 0),
    momentum: Math.max(0, Number.isFinite(weights.momentum) ? weights.momentum : 0),
    volume: Math.max(0, Number.isFinite(weights.volume) ? weights.volume : 0),
    trend: Math.max(0, Number.isFinite(weights.trend) ? weights.trend : 0),
    mtf: Math.max(0, Number.isFinite(weights.mtf) ? weights.mtf : 0),
    meanReversion: Math.max(0, Number.isFinite(weights.meanReversion) ? weights.meanReversion : 0),
  };
  const total = Object.values(values).reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) {
    return { trend: 1, momentum: 1, volume: 1, structure: 1, meanReversion: 1, mtf: 1, noTradeDampener: 1 };
  }

  const relative = (key: keyof typeof BASELINE): number =>
    clamp((values[key] / total) / BASELINE[key], 0.65, 1.45);
  const noTrade = clamp(weights.noTradeBias, 0, 0.5);
  return {
    trend: relative('trend'),
    momentum: relative('momentum'),
    volume: relative('volume'),
    structure: relative('structure'),
    meanReversion: relative('meanReversion'),
    mtf: relative('mtf'),
    noTradeDampener: 1 - Math.min(0.15, noTrade * 0.30),
  };
}
