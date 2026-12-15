import test from 'node:test';
import assert from 'node:assert/strict';
import { computeProjectedMove } from './orderExecution';

test('computeProjectedMove calculates signed move %, extended %, and neutral fallback cleanly', () => {
  const buyProj = computeProjectedMove({
    signal: 'STRONG BUY',
    tpPct: 12.5,
    tp2Pct: 20.8,
    expectedMovePct: 6.4,
  });
  assert.equal(buyProj.direction, 'UP');
  assert.equal(buyProj.movePct, 6.4);
  assert.equal(buyProj.extendedMovePct, 20.8);
  assert.equal(buyProj.netEdgePct, 6.4);
  assert.equal(buyProj.headline, '+6.4%');
  assert.equal(buyProj.directionLabel, 'Projected Upside');
  assert.ok(buyProj.subtext.includes('TP1 +12.5%'));
  assert.ok(buyProj.subtext.includes('TP2 +20.8%'));

  const sellProj = computeProjectedMove({
    signal: 'STRONG SELL',
    tpPct: 9.2,
    tp2Pct: 15.4,
    expectedMovePct: 4.1,
  });
  assert.equal(sellProj.direction, 'DOWN');
  assert.equal(sellProj.movePct, -4.1);
  assert.equal(sellProj.extendedMovePct, -15.4);
  assert.equal(sellProj.netEdgePct, -4.1);
  assert.equal(sellProj.headline, '-4.1%');
  assert.equal(sellProj.directionLabel, 'Projected Downside');

  const tpFallbackProj = computeProjectedMove({
    signal: 'BUY / BULLISH BIAS',
    tpPct: 11.2,
    tp2Pct: 18.0,
    expectedMovePct: null,
  });
  assert.equal(tpFallbackProj.direction, 'UP');
  assert.equal(tpFallbackProj.movePct, 11.2);
  assert.equal(tpFallbackProj.extendedMovePct, 18.0);
  assert.equal(tpFallbackProj.headline, '+11.2%');

  const mlFallbackProj = computeProjectedMove({
    signal: 'BUY / BULLISH BIAS',
    tpPct: null,
    tp2Pct: null,
    expectedMovePct: 5.5,
  });
  assert.equal(mlFallbackProj.direction, 'UP');
  assert.equal(mlFallbackProj.movePct, 5.5);
  assert.equal(mlFallbackProj.extendedMovePct, null);
  assert.equal(mlFallbackProj.headline, '+5.5%');

  const neutralProj = computeProjectedMove({
    signal: 'NEUTRAL / WAIT',
    tpPct: 10,
    tp2Pct: 18,
    expectedMovePct: 2,
  });
  assert.equal(neutralProj.direction, 'FLAT');
  assert.equal(neutralProj.movePct, 0);
  assert.equal(neutralProj.headline, '0.0%');

  const calibratedMaxProj = computeProjectedMove({
    signal: 'STRONG BUY',
    price: 100,
    tpPct: 12.0,
    tp2Pct: 48.0,
    expectedMovePct: 8.5,
    potentialMaxMovePct: 19.2,
  });
  assert.equal(calibratedMaxProj.movePct, 8.5);
  assert.equal(calibratedMaxProj.extendedMovePct, 19.2);
  assert.equal(calibratedMaxProj.projectedPrice, 108.5);
  assert.equal(calibratedMaxProj.extendedPrice, 119.2);

  const sellPriceProj = computeProjectedMove({
    signal: 'STRONG SELL',
    price: 200,
    tpPct: 10.0,
    expectedMovePct: 5.0,
    potentialMaxMovePct: 12.0,
  });
  assert.equal(sellPriceProj.projectedPrice, 190);
  assert.equal(sellPriceProj.extendedPrice, 176);

  const flatPriceProj = computeProjectedMove({
    signal: 'NEUTRAL / WAIT',
    price: 150,
    expectedMovePct: 4.0,
  });
  assert.equal(flatPriceProj.projectedPrice, 150);
  assert.equal(flatPriceProj.extendedPrice, null);

  // Signal direction always governs projected price direction (e.g. STRONG SELL must stay bearish even if quant raw forecast tilted positive)
  const strongSellCounterQuant = computeProjectedMove({
    signal: 'STRONG SELL',
    price: 200,
    tpPct: 12.0,
    tp2Pct: 24.0,
    expectedMovePct: 6.0,
    projectedPricePct: 3.5,
    potentialMaxMovePct: 18.0,
  });
  assert.equal(strongSellCounterQuant.direction, 'DOWN');
  assert.equal(strongSellCounterQuant.movePct, -6.0);
  assert.equal(strongSellCounterQuant.projectedPrice, 188);
  assert.equal(strongSellCounterQuant.extendedPrice, 164);
  assert.ok(strongSellCounterQuant.subtext.includes('TP1 -12.0%'));

  const quantAlignedProj = computeProjectedMove({
    signal: 'STRONG BUY',
    price: 100,
    tpPct: 9.0,
    tp2Pct: 16.0,
    expectedMovePct: 5.0,
    projectedPricePct: 4.2,
    potentialMaxMovePct: 14.0,
  });
  assert.equal(quantAlignedProj.direction, 'UP');
  assert.equal(quantAlignedProj.movePct, 4.2);
  assert.equal(quantAlignedProj.projectedPrice, 104.2);
  assert.equal(quantAlignedProj.extendedPrice, 114);
  assert.ok(quantAlignedProj.subtext.includes('TP1 +9.0%'));
});

