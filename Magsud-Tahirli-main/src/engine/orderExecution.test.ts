import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOrderExecution, computeProjectedMove, evaluateScreenerOrderMatch } from './orderExecution';
import { passesMinimumProjectedMove, passesPrecisionFilter } from './precisionFilter';
import { EvaluationResult } from '../types/market';

function makeEval(overrides: Partial<EvaluationResult> = {}): EvaluationResult {
  const base: EvaluationResult = {
    symbol: 'NVDA',
    market: 'stocks',
    timeframe: '1d',
    tradeStyle: 'swing',
    dataSource: 'live',
    price: 144.0,
    signal: 'STRONG BUY',
    score: 5,
    rawScore: 5.0,
    confidence: 84,
    grade: 'A+',
    regime: 'STRONG TREND',
    setupType: 'PULLBACK',
    adx: 29,
    htfBias: 'BULLISH',
    htfAligned: true,
    relVol: 1.4,
    bbSqueeze: false,
    divergence: 'none',
    rsi: 58,
    atr: 3.5,
    vwap: 140.5,
    emaMid: 136.0,
    entryZone: { low: 138.0, high: 142.0 },
    takeProfit: 162.0,
    takeProfit2: 174.0,
    tpPct: 12.5,
    tp2Pct: 20.8,
    stopLoss: 133.0,
    slPct: 7.6,
    riskReward: 2.1,
    estHigh: 148.0,
    entryConfluence: true,
    inFib: true,
    inVa: true,
    fib: null,
    vp: null,
    reasons: ['Bullish trend alignment'],
    warnings: [],
    deskSummary: { verdict: 'v', executionPlan: 'e', riskWarning: 'r', source: 'quant-engine' },
    backtest: {
      strategyReturn: 35,
      buyHoldReturn: 18,
      tradesCount: 7,
      scoreThreshold: 2,
      winRate: 71.4,
      profitFactor: 2.5,
      maxDrawdown: -5.1,
      avgRR: 2.1,
      expectancyPct: 3.2,
      sharpeRatio: 1.8,
    },
    falseSignalReport: {
      passed: true,
      entryQualityScore: 86,
      entryTimingLabel: 'OPTIMAL PULLBACK',
      rejectionReasons: [],
      cautionFlags: [],
      estimatedRoundTripCostPct: 0.12,
      netEdgePct: 8.5,
    },
    candles: [],
    indicators: [
      {
        time: 1700000000000,
        open: 143,
        high: 145,
        low: 142.5,
        close: 144,
        volume: 20_000_000,
        emaFast: 139.8,
        patterns: {
          bullishEngulfing: false,
          bearishEngulfing: false,
          hammer: false,
          shootingStar: false,
          doji: false,
        },
      },
    ],
    ...overrides,
  };
  return base;
}

test('computeOrderExecution recommends MARKET ORDER for immediate breakout triggers in zone', () => {
  const exec = computeOrderExecution({
    price: 142.5,
    atr: 3.5,
    signal: 'STRONG BUY',
    setupType: 'BREAKOUT',
    tradeStyle: 'swing',
    entryZone: { low: 140.5, high: 143.2 },
    takeProfit: 162,
    stopLoss: 135,
    emaFast: 140.8,
    vwap: 141.2,
    entryTimingLabel: 'BREAKOUT TRIGGER',
    relVol: 1.65,
    bbSqueeze: false,
  });

  assert.equal(exec.orderType, 'MARKET');
  assert.equal(exec.action, 'BUY');
  assert.equal(exec.label, 'MARKET ORDER');
  assert.equal(exec.executionPrice, 142.5);
  assert.equal(exec.distancePct, 0);
  assert.match(exec.instruction, /STRONG BUY MARKET @ \$142\.50/);
});

test('computeOrderExecution recommends LIMIT ORDER below market for pullback long setups', () => {
  const exec = computeOrderExecution({
    price: 145.0,
    atr: 3.5,
    signal: 'STRONG BUY',
    setupType: 'PULLBACK',
    tradeStyle: 'swing',
    entryZone: { low: 138.0, high: 142.5 },
    takeProfit: 162.0,
    stopLoss: 133.0,
    emaFast: 140.2,
    vwap: 140.8,
    entryTimingLabel: 'OPTIMAL PULLBACK',
    relVol: 1.15,
  });

  assert.equal(exec.orderType, 'LIMIT');
  assert.equal(exec.action, 'BUY');
  assert.equal(exec.label, 'LIMIT ORDER');
  assert.ok(exec.executionPrice !== null && exec.executionPrice < 145.0);
  assert.ok(exec.executionPrice! > 133.0);
  assert.ok(exec.distancePct !== null && exec.distancePct < 0);
  assert.ok((exec.limitRiskReward ?? 0) > 1.5);
  assert.match(exec.instruction, /^STRONG BUY LIMIT @ \$/);
});

test('computeOrderExecution recommends MARKET ORDER when pullback/reversal has already arrived inside entry zone', () => {
  const exec = computeOrderExecution({
    price: 96.5,
    atr: 2.0,
    signal: 'STRONG BUY',
    setupType: 'PULLBACK',
    tradeStyle: 'swing',
    entryZone: { low: 94.5, high: 97.0 },
    takeProfit: 112.0,
    stopLoss: 90.0,
    emaFast: 95.3,
    vwap: 95.6,
    entryTimingLabel: 'OPTIMAL PULLBACK',
    relVol: 1.25,
  });

  assert.equal(exec.orderType, 'MARKET');
  assert.equal(exec.label, 'MARKET ORDER');
  assert.equal(exec.executionPrice, 96.5);
});

test('computeOrderExecution recommends LIMIT ORDER above market for stretched sell setups', () => {
  const exec = computeOrderExecution({
    price: 96.0,
    atr: 3.0,
    signal: 'STRONG SELL',
    setupType: 'PULLBACK',
    tradeStyle: 'swing',
    entryZone: { low: 98.0, high: 101.5 },
    takeProfit: 82.0,
    stopLoss: 106.0,
    emaFast: 100.0,
    vwap: 99.6,
    entryTimingLabel: 'OPTIMAL PULLBACK',
    relVol: 1.2,
  });

  assert.equal(exec.orderType, 'LIMIT');
  assert.equal(exec.action, 'SELL');
  assert.equal(exec.label, 'LIMIT ORDER');
  assert.ok(exec.executionPrice !== null && exec.executionPrice > 96.0 && exec.executionPrice < 106.0);
  assert.ok(exec.distancePct !== null && exec.distancePct > 0);
  assert.match(exec.instruction, /^STRONG SELL LIMIT @ \$/);
});

test('computeOrderExecution returns WAIT / NO ORDER for neutral signals', () => {
  const exec = computeOrderExecution({
    price: 100,
    atr: 2,
    signal: 'NEUTRAL / WAIT',
    setupType: 'TREND',
    tradeStyle: 'swing',
    entryZone: null,
    takeProfit: null,
    stopLoss: null,
  });

  assert.equal(exec.orderType, 'WAIT');
  assert.equal(exec.action, 'WAIT');
  assert.equal(exec.executionPrice, null);
  assert.equal(exec.label, 'NO ORDER');
});

test('evaluateScreenerOrderMatch filters market vs limit and supports explicit target limit price', () => {
  const pullbackEval = makeEval({ setupType: 'PULLBACK', price: 145 });
  const breakoutEval = makeEval({
    symbol: 'AMD',
    setupType: 'BREAKOUT',
    price: 141.5,
    relVol: 1.8,
    entryZone: { low: 140.0, high: 142.2 },
    falseSignalReport: {
      passed: true,
      entryQualityScore: 88,
      entryTimingLabel: 'BREAKOUT TRIGGER',
      rejectionReasons: [],
      cautionFlags: [],
      estimatedRoundTripCostPct: 0.12,
      netEdgePct: 9.0,
    },
  });

  // Market filter accepts breakout, rejects pullback
  assert.equal(evaluateScreenerOrderMatch(breakoutEval, 'market').matched, true);
  assert.equal(evaluateScreenerOrderMatch(pullbackEval, 'market').matched, false);

  // Auto Limit filter accepts pullback, rejects breakout
  const autoLimMatch = evaluateScreenerOrderMatch(pullbackEval, 'limit');
  assert.equal(autoLimMatch.matched, true);
  assert.match(autoLimMatch.resolvedInstruction, /STRONG BUY @ \$.* Limit/);
  assert.equal(evaluateScreenerOrderMatch(breakoutEval, 'limit').matched, false);

  // Explicit Limit Price ($140.00): matches NVDA pulling back cleanly into $138-$142 zone
  const pricedMatch = evaluateScreenerOrderMatch(pullbackEval, 'limit', 140);
  assert.equal(pricedMatch.matched, true);
  assert.equal(pricedMatch.resolvedLimitPrice, 140);
  assert.equal(pricedMatch.resolvedInstruction, 'STRONG BUY @ $140.00 Limit');

  // Explicit Limit Price below stop loss ($125 < $133 SL) or way above market ($190) -> rejected
  assert.equal(evaluateScreenerOrderMatch(pullbackEval, 'limit', 125).matched, false);
  assert.equal(evaluateScreenerOrderMatch(pullbackEval, 'limit', 190).matched, false);
});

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
  const conflictingBuy = computeProjectedMove({
    signal: 'STRONG BUY', tpPct: 12.5, tp2Pct: 20.8,
    expectedMovePct: 6.4, predictedDirection: 'SELL',
  });
  assert.equal(conflictingBuy.direction, 'FLAT');
  assert.equal(conflictingBuy.movePct, 0);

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
});

test('computeOrderExecution routes weak-volume or high-vol breakouts to LIMIT ORDER and calm in-zone trends to MARKET ORDER', () => {
  const calmTrendInZone = computeOrderExecution({
    price: 103.8,
    atr: 2.0,
    signal: 'STRONG BUY',
    setupType: 'TREND',
    tradeStyle: 'swing',
    entryZone: { low: 100.5, high: 104.3 },
    takeProfit: 114.0,
    stopLoss: 98.5,
    emaFast: 101.2,
    vwap: 102.0,
    entryTimingLabel: 'OPTIMAL PULLBACK',
    relVol: 1.1,
    volatilityRating: 4,
  });
  assert.equal(calmTrendInZone.orderType, 'MARKET');

  const weakVolBreakout = computeOrderExecution({
    price: 103.5,
    atr: 2.0,
    signal: 'BUY / BULLISH BIAS',
    setupType: 'BREAKOUT',
    tradeStyle: 'swing',
    entryZone: { low: 101.0, high: 104.0 },
    takeProfit: 112.0,
    stopLoss: 98.0,
    emaFast: 100.8,
    entryTimingLabel: 'BREAKOUT TRIGGER',
    relVol: 0.92,
    volatilityRating: 4,
  });
  assert.equal(weakVolBreakout.orderType, 'LIMIT');

  const explosiveVolLongBreakout = computeOrderExecution({
    price: 103.0,
    atr: 2.0,
    signal: 'BUY / BULLISH BIAS',
    setupType: 'BREAKOUT',
    tradeStyle: 'swing',
    entryZone: { low: 100.5, high: 103.5 },
    takeProfit: 113.0,
    stopLoss: 97.5,
    emaFast: 101.5,
    entryTimingLabel: 'BREAKOUT TRIGGER',
    relVol: 1.8,
    volatilityRating: 8,
  });
  assert.equal(explosiveVolLongBreakout.orderType, 'LIMIT');
});

test('computeOrderExecution anchors Limit Order entry prices using Fibonacci retracements and Volume Profile POC/VAL/VAH', () => {
  const longLimit = computeOrderExecution({
    price: 108.0,
    atr: 2.0,
    signal: 'STRONG BUY',
    setupType: 'PULLBACK',
    tradeStyle: 'swing',
    entryZone: { low: 101.0, high: 108.5 },
    takeProfit: 118.0,
    stopLoss: 98.5,
    emaFast: 105.0,
    entryTimingLabel: 'EXTENDED / LATE',
    fib: {
      high: 112.0,
      low: 96.0,
      upswing: true,
      levels: {
        '0.0': 112.0,
        '23.6': 108.224,
        '38.2': 105.888,
        '50.0': 104.0,
        '61.8': 102.112,
        '78.6': 99.424,
        '100.0': 96.0,
      },
    },
    vp: {
      POC: 104.5,
      VAH: 107.2,
      VAL: 102.0,
      profile: [],
      isTickEstimated: false,
    },
  });

  assert.equal(longLimit.orderType, 'LIMIT');
  assert.ok(longLimit.executionPrice !== null && longLimit.executionPrice < 108.0);
  assert.ok(longLimit.executionPrice > 98.5);
  assert.ok(
    longLimit.reason.includes('Fib') || longLimit.reason.includes('VP'),
    `Expected Fib/VP anchor attribution in reason: ${longLimit.reason}`
  );

  const shortLimit = computeOrderExecution({
    price: 92.0,
    atr: 2.0,
    signal: 'STRONG SELL',
    setupType: 'PULLBACK',
    tradeStyle: 'swing',
    entryZone: { low: 91.5, high: 99.0 },
    takeProfit: 82.0,
    stopLoss: 101.5,
    emaFast: 95.0,
    entryTimingLabel: 'EXTENDED / LATE',
    fib: {
      high: 104.0,
      low: 88.0,
      upswing: false,
      levels: {
        '0.0': 88.0,
        '23.6': 91.776,
        '38.2': 94.112,
        '50.0': 96.0,
        '61.8': 97.888,
        '78.6': 100.576,
        '100.0': 104.0,
      },
    },
    vp: {
      POC: 95.5,
      VAH: 98.0,
      VAL: 92.8,
      profile: [],
      isTickEstimated: false,
    },
  });

  assert.equal(shortLimit.orderType, 'LIMIT');
  assert.ok(shortLimit.executionPrice !== null && shortLimit.executionPrice > 92.0);
  assert.ok(shortLimit.executionPrice < 101.5);
  assert.ok(
    shortLimit.reason.includes('Fib') || shortLimit.reason.includes('VP'),
    `Expected Fib/VP anchor attribution in short reason: ${shortLimit.reason}`
  );
});



test('minimum projected move uses the calibrated forecast, never TP1 or TP2', () => {
  const base = makeEval({
    signal: 'STRONG BUY', tpPct: 35, tp2Pct: 60,
    probabilities: {
      buyProbability: 72, sellProbability: 12, noTradeProbability: 16,
      predictedDirection: 'BUY', expectedMovePct: 24.99, signalStrength: 72,
      buyScore: 72, sellScore: 12, noTradeScore: 16,
      supportingEvidence: [], conflictingEvidence: [],
    },
  });
  assert.equal(passesMinimumProjectedMove(base, 25), false);
  assert.equal(passesMinimumProjectedMove({ ...base, probabilities: { ...base.probabilities!, expectedMovePct: 25 } }, 25), true);
  assert.equal(passesMinimumProjectedMove({ ...base, probabilities: { ...base.probabilities!, expectedMovePct: 30, predictedDirection: 'SELL' } }, 25), false);
  assert.equal(passesMinimumProjectedMove({ ...base, probabilities: { ...base.probabilities!, expectedMovePct: 0 } }, 25), false);
  assert.equal(passesPrecisionFilter(base, { precisionMode: 'standard', minWinRate: 0, targetProfitPct: 25 }), false);
  assert.equal(passesPrecisionFilter({ ...base, probabilities: { ...base.probabilities!, expectedMovePct: 25 } }, {
    precisionMode: 'standard', minWinRate: 0, targetProfitPct: 25,
  }), true);
});

test('projected move is zero when no calibrated forecast exists despite distant targets', () => {
  const projection = computeProjectedMove({ signal: 'STRONG BUY', tpPct: 12, tp2Pct: 25, expectedMovePct: null });
  assert.equal(projection.movePct, 0);
  assert.equal(projection.direction, 'FLAT');
});
