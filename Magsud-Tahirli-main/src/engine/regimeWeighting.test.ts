import test from 'node:test';
import assert from 'node:assert/strict';
import { getRegimeScoreMultipliers } from './regimeWeighting';

test('regime weighting is neutral when no regime weights are available', () => {
  const result = getRegimeScoreMultipliers(undefined);
  assert.equal(result.trend, 1);
  assert.equal(result.momentum, 1);
  assert.equal(result.noTradeDampener, 1);
});

test('strong-trend regime favors trend evidence without unbounded amplification', () => {
  const result = getRegimeScoreMultipliers({
    trend: 0.28,
    momentum: 0.2,
    volume: 0.14,
    structure: 0.16,
    mtf: 0.18,
    meanReversion: 0.04,
    noTradeBias: 0.05,
  });
  assert.ok(result.trend > result.meanReversion);
  assert.ok(result.trend <= 1.45);
  assert.ok(result.meanReversion >= 0.65);
});

test('high no-trade bias only dampens conviction and never changes its direction', () => {
  const result = getRegimeScoreMultipliers({
    trend: 0.12,
    momentum: 0.14,
    volume: 0.18,
    structure: 0.22,
    mtf: 0.14,
    meanReversion: 0.2,
    noTradeBias: 0.42,
  });
  assert.ok(result.noTradeDampener < 1);
  assert.ok(result.noTradeDampener >= 0.85);
});


test('baseline category allocations produce neutral multipliers', () => {
  const result = getRegimeScoreMultipliers({
    structure: 0.21, momentum: 0.185, volume: 0.1825,
    trend: 0.155, mtf: 0.1375, meanReversion: 0.13, noTradeBias: 0,
  });
  for (const key of ['structure', 'momentum', 'volume', 'trend', 'mtf', 'meanReversion'] as const) {
    assert.ok(Math.abs(result[key] - 1) < 1e-9, `${key} should be neutral`);
  }
});

test('regime allocations are normalized and bounded against category baselines', () => {
  const result = getRegimeScoreMultipliers({
    structure: 0.8, momentum: 0.05, volume: 0.05, trend: 0.05,
    mtf: 0.025, meanReversion: 0.025, noTradeBias: 0.1,
  });
  for (const key of ['structure', 'momentum', 'volume', 'trend', 'mtf', 'meanReversion'] as const) {
    assert.ok(result[key] >= 0.65 && result[key] <= 1.45, `${key} outside safe bounds`);
  }
  assert.ok(result.structure > result.momentum);
});
