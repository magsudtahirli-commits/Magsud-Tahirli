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
  assert.ok(result.trend <= 1.3);
  assert.ok(result.meanReversion >= 0.75);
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
