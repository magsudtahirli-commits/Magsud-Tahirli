import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_INDICATOR_WEIGHTS,
  classifyAdaptiveMarketCondition,
  computeCategoryScoresAt,
  evaluateWeightedIndicatorsAt,
  getAdaptiveWeightsForCondition,
} from './indicatorWeights';
import {
  buildConfidenceCalibrationReport,
  predictHorizonCalibratedMove,
  predictQuantitativeTargetMove,
  resolveStructuralProjectedTarget,
  runSelfLearningValidation,
} from './calibrationEngine';
import { evaluateMarketData, evaluateForScreener } from './indicators';
import { passesPrecisionFilter } from './precisionFilter';
import { evaluateFalseSignalFilter, getRoundTripTransactionCostPct } from './falseSignalFilter';
import { simulateLimitOrderTouch } from './backtester';
import { computeScreenerRankScore } from './screenerEngine';
import { EvaluationResult, IndicatorRow, MarketStructureAnalysis, OHLCV } from '../types/market';

function makeCandles(
  count: number,
  fn: (i: number, prev: number) => { o?: number; h?: number; l?: number; c: number; v: number },
  stepMs = 86_400_000,
  startTime = 1700000000000
): OHLCV[] {
  const out: OHLCV[] = [];
  let prev = 100;
  for (let i = 0; i < count; i++) {
    const b = fn(i, prev);
    const c = b.c;
    const o = b.o ?? prev;
    const h = b.h ?? Math.max(o, c) + 0.8;
    const l = b.l ?? Math.min(o, c) - 0.7;
    out.push({
      time: startTime + i * stepMs,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: b.v,
    });
    prev = c;
  }
  return out;
}

function makeIndicatorRow(overrides: Partial<IndicatorRow> = {}): IndicatorRow {
  return {
    time: 1700000000000,
    open: 100,
    high: 101.2,
    low: 99.4,
    close: 100.8,
    volume: 2_000_000,
    ema9: 100.4,
    ema20: 99.8,
    emaFast: 99.7,
    emaMid: 97.5,
    emaSlow: 92.0,
    supertrend: 97.2,
    supertrendBull: true,
    vwap: 100.1,
    rsi: 57,
    stochRsiK: 64,
    stochRsiD: 60,
    roc10: 2.5,
    momAccel: 0.3,
    atr: 1.5,
    adx: 28,
    diPlus: 30,
    diMinus: 14,
    bbUpper: 103,
    bbMid: 99.5,
    bbLower: 96,
    bbZ: 0.7,
    ttmSqueeze: false,
    obv: 12_000_000,
    obvEma: 11_400_000,
    macd: 0.9,
    macdSig: 0.6,
    macdHist: 0.3,
    donU: 102,
    donM: 98.5,
    donL: 95,
    brkUp: false,
    brkDn: false,
    volMa: 1_500_000,
    volSpike: false,
    relVol: 1.25,
    patterns: {
      bullishEngulfing: false,
      bearishEngulfing: false,
      hammer: false,
      invertedHammer: false,
      shootingStar: false,
      hangingMan: false,
      morningStar: false,
      eveningStar: false,
      threeWhiteSoldiers: false,
      threeBlackCrows: false,
      piercingLine: false,
      darkCloudCover: false,
      bullishHarami: false,
      bearishHarami: false,
      bullishMarubozu: false,
      bearishMarubozu: false,
      insideBar: false,
      doji: false,
    },
    ...overrides,
  };
}

// 1. Weighted Indicator System & Orthogonal Deduplication
test('1. Weighted indicator model initializes at 25/20/20/15/10/10, adapts by condition, and deduplicates collinear signals', () => {
  assert.equal(BASE_INDICATOR_WEIGHTS.marketStructure, 0.25);
  assert.equal(BASE_INDICATOR_WEIGHTS.trendConfirmation, 0.2);
  assert.equal(BASE_INDICATOR_WEIGHTS.volumeAnalysis, 0.2);
  assert.equal(BASE_INDICATOR_WEIGHTS.momentum, 0.15);
  assert.equal(BASE_INDICATOR_WEIGHTS.volatility, 0.1);
  assert.equal(BASE_INDICATOR_WEIGHTS.candlestickPatterns, 0.1);

  const sumBase = Object.values(BASE_INDICATOR_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumBase - 1) < 1e-6);

  const trendRow = makeIndicatorRow({ adx: 34 });
  const rangeRow = makeIndicatorRow({ adx: 13 });
  assert.equal(classifyAdaptiveMarketCondition(trendRow), 'TRENDING');
  assert.equal(
    classifyAdaptiveMarketCondition(rangeRow, {
      coarseRegime: 'CHOPPY / RANGE',
      detailedRegime: 'SIDEWAYS / RANGE',
      volatilityRatio: 0.9,
      histVolatilityPct: 18,
      bbBandwidthPct: 3,
      ttmSqueeze: false,
      efficiencyRatio: 0.18,
      weights: {
        trend: 0.1,
        momentum: 0.2,
        volume: 0.15,
        structure: 0.25,
        mtf: 0.15,
        meanReversion: 0.15,
        noTradeBias: 0.25,
      },
      rationale: 'Range',
    }),
    'RANGING'
  );

  const wTrend = getAdaptiveWeightsForCondition('TRENDING', true);
  const wRange = getAdaptiveWeightsForCondition('RANGING', true);
  assert.ok(wTrend.trendConfirmation > wRange.trendConfirmation);
  assert.ok(wRange.marketStructure >= wTrend.marketStructure);

  // Zero-volume spot FX zeroes volume weight cleanly without breaking total sum
  const wFx = getAdaptiveWeightsForCondition('TRENDING', false);
  assert.equal(wFx.volumeAnalysis, 0);
  const sumFx = Object.values(wFx).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sumFx - 1) < 1e-6);

  // Collinear MACD + ROC10 + RSI + StochRSI should shrink deduplicated momentum vs naive sum
  const rows = [
    makeIndicatorRow({ macdHist: 0.2, roc10: 2.0, rsi: 55, stochRsiK: 55 }),
    makeIndicatorRow({
      macdHist: 0.9,
      roc10: 6.5,
      rsi: 24,
      stochRsiK: 20,
      patterns: {
        ...makeIndicatorRow().patterns,
        hammer: true,
        bullishEngulfing: true,
        bullishMarubozu: true,
      },
    }),
  ];
  const candles = makeCandles(2, (i) => ({ c: 100 + i * 2, v: 2_000_000 }));
  const { scores } = computeCategoryScoresAt(1, rows, candles, true);
  assert.ok(Math.abs(scores.momentum.deduplicated) <= Math.abs(scores.momentum.raw) + 1e-6);
  assert.ok(Math.abs(scores.candlestickPatterns.deduplicated) < Math.abs(scores.candlestickPatterns.raw));

  const breakdown = evaluateWeightedIndicatorsAt(1, rows, candles, true);
  assert.equal(breakdown.categories.length, 6);
  assert.ok(breakdown.compositeScore > 0);
});

// 2. Calibrated Projected Price Movement Breakdown
test('2. Calibrated projected move separates expectedMovePct < potentialMaxMovePct with causal MAE & probability', () => {
  const candles = makeCandles(160, (i, prev) => {
    const c = 80 + i * 0.25 + Math.sin(i / 4) * 1.4;
    return { o: prev, h: Math.max(prev, c) + 1.1, l: Math.min(prev, c) - 0.9, c, v: 2_500_000 };
  });

  const breakdown1d = predictHorizonCalibratedMove({
    candles,
    endIdx: candles.length - 1,
    price: candles[candles.length - 1].close,
    atr: 1.5,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 2,
    efficiencyRatio: 0.65,
    relVol: 1.3,
    weightedCompositeScore: 0.55,
    direction: 'BUY',
    convictionProbPct: 72,
    tp1Pct: 4.5,
    tp2Pct: 9.2,
    slPct: 2.8,
    avgDailyDollarVolume: 250_000_000,
  });

  const breakdown14d = predictHorizonCalibratedMove({
    candles,
    endIdx: candles.length - 1,
    price: candles[candles.length - 1].close,
    atr: 1.5,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    efficiencyRatio: 0.65,
    relVol: 1.3,
    weightedCompositeScore: 0.55,
    direction: 'BUY',
    convictionProbPct: 72,
    tp1Pct: 12.0,
    tp2Pct: 24.0,
    slPct: 4.2,
    avgDailyDollarVolume: 250_000_000,
  });

  assert.ok(breakdown14d.expectedMovePct > breakdown1d.expectedMovePct, '14d expected move exceeds 2d move');
  assert.ok(
    breakdown14d.potentialMaxMovePct !== null &&
      breakdown14d.expectedMovePct < breakdown14d.potentialMaxMovePct,
    'expectedMovePct must stay strictly below TP2 potential max'
  );
  assert.equal(breakdown14d.downsideRiskPct, 4.2);
  assert.ok(breakdown14d.probabilityOfTargetPct >= 18 && breakdown14d.probabilityOfTargetPct <= 92);
  assert.ok(breakdown14d.predictionMaePct !== null && breakdown14d.predictionMaePct >= 0);

  const noTrade = predictHorizonCalibratedMove({
    candles,
    endIdx: candles.length - 1,
    price: candles[candles.length - 1].close,
    atr: 1.5,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    efficiencyRatio: 0.3,
    relVol: 0.8,
    direction: 'NO TRADE',
    convictionProbPct: 45,
    tp1Pct: null,
    tp2Pct: null,
    slPct: null,
  });
  assert.equal(noTrade.expectedMovePct, 0);
  assert.equal(noTrade.potentialMaxMovePct, null);
  assert.equal(noTrade.probabilityOfTargetPct, 0);

  // Mean-reverting volatility stabilizer prevents single-week ATR shocks from blowing up projected price
  const spikeDamped = predictHorizonCalibratedMove({
    candles,
    endIdx: candles.length - 1,
    price: candles[candles.length - 1].close,
    atr: 14,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    efficiencyRatio: 0.55,
    relVol: 1.5,
    direction: 'BUY',
    convictionProbPct: 68,
    tp1Pct: 14.0,
    tp2Pct: 26.0,
    slPct: 6.0,
    mlEdgeSignedPct: 18,
    htfAligned: true,
  });
  assert.ok(spikeDamped.expectedMovePct < 10, `Expected stabilized projected move < 10%, got ${spikeDamped.expectedMovePct}%`);

  const mlAgree = predictHorizonCalibratedMove({
    candles,
    endIdx: candles.length - 1,
    price: candles[candles.length - 1].close,
    atr: 1.8,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    efficiencyRatio: 0.6,
    relVol: 1.2,
    direction: 'BUY',
    convictionProbPct: 68,
    tp1Pct: 10.0,
    tp2Pct: 18.0,
    slPct: 4.0,
    mlEdgeSignedPct: 28,
    htfAligned: true,
  });
  const mlOppose = predictHorizonCalibratedMove({
    candles,
    endIdx: candles.length - 1,
    price: candles[candles.length - 1].close,
    atr: 1.8,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    efficiencyRatio: 0.6,
    relVol: 1.2,
    direction: 'BUY',
    convictionProbPct: 68,
    tp1Pct: 10.0,
    tp2Pct: 18.0,
    slPct: 4.0,
    mlEdgeSignedPct: -28,
    htfAligned: false,
  });
  assert.ok(mlAgree.expectedMovePct > mlOppose.expectedMovePct, 'Aligned ML edge & HTF should yield larger expected move than opposing ML');
});

// 3. Min Gain accepts evidence-backed projected moves and rejects targets above the forecast ceiling.
test('3. Screener & PrecisionFilter balance 25% Min Gain with historical move evidence', () => {
  const candles = makeCandles(200, (i, prev) => {
    const c = 50 + i * 0.3 + Math.sin(i / 5) * 1.6;
    return { o: prev, c, v: 2_500_000 };
  });
  const baseEv = evaluateMarketData(candles, 'GAINCHK', 'stocks', '1d', 'live', 'swing');
  assert.ok(baseEv !== null);
  assert.ok(baseEv.probabilities);

  const customEv: EvaluationResult = {
    ...baseEv,
    signal: 'STRONG BUY',
    score: 4,
    confidence: 80,
    htfAligned: true,
    volatilityRating: 8,
    tpPct: 14,
    tp2Pct: 30,
    slPct: 4,
    riskReward: 3.5,
    backtest: {
      ...baseEv.backtest,
      tradesCount: 8,
      winRate: 62.5,
      profitFactor: 1.4,
      expectancyPct: 1.5,
    },
    warnings: [],
    falseSignalReport: baseEv.falseSignalReport
      ? { ...baseEv.falseSignalReport, passed: true, rejectionReasons: [], cautionFlags: [], entryTimingLabel: 'OPTIMAL PULLBACK' }
      : undefined,
    probabilities: {
      ...baseEv.probabilities!,
      predictedDirection: 'BUY',
      expectedMovePct: 25.0,
      projectedPricePct: 25.0,
      potentialMaxMovePct: 30.0,
      p80HorizonMfePct: 32.0,
      p50HorizonMfePct: 18.0,
      expansionIntensity: 0.72,
    },
  };

  assert.equal(
    passesPrecisionFilter(customEv, { precisionMode: 'standard', minWinRate: 0, targetProfitPct: 25 }),
    true,
    '25% Min Gain must accept STRONG BUY setups with a 25% projected move and 30% max potential'
  );
  assert.equal(
    passesPrecisionFilter(customEv, { precisionMode: 'standard', minWinRate: 0, targetProfitPct: 35 }),
    false,
    '35% Min Gain must reject setups capped at 30% potential max move'
  );

  const supportedLowerProjectedMove: EvaluationResult = {
    ...customEv,
    probabilities: {
      ...customEv.probabilities!,
      expectedMovePct: 12.5,
      projectedPricePct: 15.0,
    },
  };
  assert.equal(
    passesPrecisionFilter(supportedLowerProjectedMove, {
      precisionMode: 'standard',
      minWinRate: 0,
      targetProfitPct: 25,
    }),
    true,
    'A projected move at 60% of a big-move target may pass with near-target moves and positive backtest expectancy'
  );

  const smallMoveWithLargeTp2: EvaluationResult = {
    ...customEv,
    probabilities: {
      ...customEv.probabilities!,
      expectedMovePct: 6.5,
      projectedPricePct: 6.5,
      potentialMaxMovePct: 14.0,
    },
  };
  assert.equal(
    passesPrecisionFilter(smallMoveWithLargeTp2, { precisionMode: 'standard', minWinRate: 0, targetProfitPct: 25 }),
    false,
    'Small expected move must be filtered out when requesting 25% Min Gain even with high structural TP2'
  );
});

// 4. Advanced False-Signal Filtering (liquidity cost scaling, RISK_OFF, setup-specific gates)
test('4. False-signal filter penalizes low-liquidity spread costs, RISK_OFF macro headwinds, and weak breakouts', () => {
  const highLiqCost = getRoundTripTransactionCostPct('stocks', 50_000_000);
  const thinLiqCost = getRoundTripTransactionCostPct('stocks', 200_000);
  assert.ok(thinLiqCost > highLiqCost * 4, `Expected thin cost (${thinLiqCost}) >> liquid cost (${highLiqCost})`);

  const row = makeIndicatorRow({ brkUp: true, relVol: 0.72, high: 105, low: 98, close: 99.5, open: 104 });
  const prevRow = makeIndicatorRow();

  const report = evaluateFalseSignalFilter({
    signal: 'BUY / BULLISH BIAS',
    row,
    prevRow,
    regime: {
      coarseRegime: 'DEVELOPING TREND',
      detailedRegime: 'BREAKOUT EXPANSION',
      volatilityRatio: 1.25,
      histVolatilityPct: 45,
      bbBandwidthPct: 8.5,
      efficiencyRatio: 0.55,
      ttmSqueeze: false,
      volatilityRating: 7,
      volatilityLabel: 'High',
      weights: {
        trend: 0.25,
        momentum: 0.2,
        volume: 0.2,
        structure: 0.15,
        mtf: 0.15,
        meanReversion: 0.05,
        noTradeBias: 0.1,
      },
      rationale: 'Expansion',
    },
    structure: {
      swingTrend: 'BULLISH_HH_HL',
      bos: 'NONE',
      choch: 'NONE',
      liquiditySweep: 'NONE',
      falseBreakout: 'NONE',
      nearestSupport: 96,
      nearestResistance: 101,
      distToSupportAtr: 2.0,
      distToResistanceAtr: 0.8,
      demandZones: [],
      supplyZones: [],
      buySideLiquidityZones: [],
      sellSideLiquidityZones: [],
      chartPatterns: [],
      inDemandZone: false,
      inSupplyZone: true,
      lastSwingHigh: 105,
      lastSwingLow: 95,
    },
    mtf: {
      macroBias: 'BULLISH',
      agreementScore: 0.75,
      conflictDetected: false,
      confidencePenalty: 0,
      validatedReversalAllowed: false,
      summary: 'Bullish MTF',
      timeframes: [],
    },
    dataIntegrity: {
      isValid: true,
      totalBars: 200,
      droppedBars: 0,
      repairedBars: 0,
      gapCount: 0,
      hasRealVolume: true,
      isFormingBar: false,
      qualityScore: 98,
      issues: [],
    },
    market: 'stocks',
    tradeStyle: 'swing',
    riskReward: 1.9,
    tpPct: 6,
    expectedMovePct: 1.5,
    trendFeature: 0.4,
    momentumFeature: -0.3,
    volumeFeature: -0.45,
    setupType: 'BREAKOUT',
    avgDailyDollarVolume: 180_000,
    marketContext: {
      regime: 'RISK_OFF',
      spyClose: 480,
      spyEma50: 495,
      spyEma200: 502,
      spyAboveEma200: false,
      spyEma50Rising: false,
      vixAboveAvg20: true,
      vixClose: 29,
    },
    relativeStrengthScore: -0.45,
    relativeStrengthExcessPct: -6.5,
  });

  assert.equal(report.passed, false);
  assert.ok(report.estimatedRoundTripCostPct >= 0.8);
  assert.ok(report.rejectionReasons.some((r) => /breakout/i.test(r)));
  assert.ok(
    report.rejectionReasons.some((r) => /RISK_OFF/i.test(r)) ||
      report.cautionFlags.some((c) => /RISK_OFF|SPY/i.test(c))
  );
});

// 5. Out-of-Sample Confidence Calibration (no fabricated confidence on poor OOS history)
test('5. OOS confidence calibration shrinks overconfident scores downward when OOS hit rate is poor', () => {
  const poorObs = Array.from({ length: 30 }, (_, i) => ({
    predictedProbPct: 86,
    actualWin: i % 3 === 0, // ~33% empirical win rate on 80-89% bucket!
  }));
  const poorCal = buildConfidenceCalibrationReport(86, poorObs, 200);
  assert.equal(poorCal.enabled, true);
  assert.ok(
    poorCal.calibratedConfidence < poorCal.rawConfidence - 10,
    `Expected shrunk calibrated confidence (<76), got ${poorCal.calibratedConfidence}`
  );
  assert.ok(poorCal.expectedCalibrationErrorPct > 15);
  assert.equal(poorCal.buckets[3].range, '80-89%');
  assert.equal(poorCal.buckets[3].samples, 30);

  const strongObs = Array.from({ length: 30 }, (_, i) => ({
    predictedProbPct: 75,
    actualWin: i < 23, // 76.7% empirical win rate on 70-79% bucket!
  }));
  const strongCal = buildConfidenceCalibrationReport(75, strongObs, 200);
  assert.ok(strongCal.expectedCalibrationErrorPct < 5);
  assert.equal(strongCal.reliabilityLabel, 'HIGH');
});

// 6. Zero Look-Ahead Bias (evaluateMarketData & self-learning validation invariant to future bars)
test('6. Zero look-ahead bias: slicing candles at T produces identical signals/calibration/self-learning even if future >T reverses', () => {
  const prefix = makeCandles(220, (i, prev) => {
    const c = 70 + i * 0.35 + Math.sin(i / 4) * 2.1;
    return { o: prev, c, v: 2_200_000 + i * 2500 };
  });
  const withWildFuture = [
    ...prefix,
    ...makeCandles(
      40,
      (i, prev) => ({ o: prev, c: Math.max(10, prev * 0.92), v: 9_000_000 }),
      86_400_000,
      prefix[prefix.length - 1].time + 86_400_000
    ),
  ];

  const evPrefix = evaluateMarketData(prefix, 'NOLK', 'stocks', '1d', 'live');
  const slicedEval = evaluateMarketData(withWildFuture.slice(0, prefix.length), 'NOLK', 'stocks', '1d', 'live');
  assert.ok(evPrefix && slicedEval);
  assert.equal(evPrefix.signal, slicedEval.signal);
  assert.equal(evPrefix.confidence, slicedEval.confidence);
  assert.deepEqual(evPrefix.weightedIndicators, slicedEval.weightedIndicators);
  assert.deepEqual(evPrefix.confidenceCalibration, slicedEval.confidenceCalibration);
  assert.deepEqual(evPrefix.selfLearning, slicedEval.selfLearning);
  assert.deepEqual(evPrefix.backtest, slicedEval.backtest);
});

// 7. Executable Limit-Order Backtesting & Signal/Indicator Attribution
test('7. Executable limit-order simulation treats untouched limits as unfilled (never counted as wins) and computes accuracy tiers', () => {
  const unreachedBar = { open: 105, high: 108, low: 103 };
  const unfilled = simulateLimitOrderTouch(unreachedBar, 'long', 100);
  assert.equal(unfilled.filled, false);
  assert.equal(unfilled.fillPrice, null);

  const reachedBar = { open: 102, high: 104, low: 99.5 };
  const filled = simulateLimitOrderTouch(reachedBar, 'long', 100);
  assert.equal(filled.filled, true);
  assert.equal(filled.fillPrice, 100);

  // Full pipeline backtest includes real-world metrics & signal/indicator breakdowns
  const series = makeCandles(280, (i, prev) => {
    const wave = Math.sin(i / 6) * 4.2;
    const c = Math.max(20, 60 + i * 0.22 + wave);
    return { o: prev, h: Math.max(prev, c) + 1.4, l: Math.min(prev, c) - 1.4, c, v: 2_800_000 };
  });
  const ev = evaluateMarketData(series, 'EXECTEST', 'stocks', '1d', 'live');
  assert.ok(ev && ev.backtest);
  assert.ok(typeof ev.backtest.directionalAccuracy === 'number');
  assert.ok(typeof ev.backtest.executableAccuracy === 'number');
  assert.ok(typeof ev.backtest.netAfterCostAccuracy === 'number');
  assert.ok(typeof ev.backtest.avgPredictionErrorPct === 'number');
  assert.ok(Array.isArray(ev.backtest.byIndicator));
  assert.ok(Array.isArray(ev.backtest.bySignalType));
  assert.ok(Array.isArray(ev.backtest.confidenceBuckets) && ev.backtest.confidenceBuckets.length === 5);
  assert.ok((ev.backtest.limitSignalsCount ?? 0) >= 0);
  assert.equal(
    (ev.backtest.limitFilledCount ?? 0) + (ev.backtest.limitUnfilledCount ?? 0),
    ev.backtest.limitSignalsCount ?? 0
  );
});

// 8. Self-Learning Loop Rollback & 3-Stage Screener Ranker
test('8. Self-learning validation evaluates Train/Val/Holdout cleanly, rolls back harmful changes, and screener ranker rewards calibrated edge', () => {
  const choppyRows: IndicatorRow[] = [];
  // Craft regime shift: early bars trended (train favors trend), validation reverses violently whenever trend is bullish -> triggers rollback
  const choppyCandles = makeCandles(180, (i, prev) => {
    const c = i < 95 ? 100 + i * 0.6 : 160 - (i - 95) * 0.55 + Math.sin(i) * 4.5;
    choppyRows.push(
      makeIndicatorRow({
        close: c,
        open: prev,
        high: Math.max(prev, c) + 1.5,
        low: Math.min(prev, c) - 1.5,
        ema9: c + 0.3,
        emaFast: c - 0.2,
        emaMid: c - 2.0,
        emaSlow: c - 5.0,
        supertrendBull: true,
        adx: 27,
        diPlus: 28,
        diMinus: 14,
      })
    );
    return { o: prev, c, v: 1_800_000 };
  });

  const sl = runSelfLearningValidation({
    candles: choppyCandles,
    rows: choppyRows,
    hasRealVolume: true,
    market: 'stocks',
    timeframe: '1d',
    tradeStyle: 'swing',
    holdDays: 10,
    endIdx: choppyCandles.length - 1,
    avgDailyDollarVolume: 50_000_000,
  });

  assert.ok(sl.report.splitSummary.trainBars > 0);
  assert.ok(sl.report.splitSummary.validationBars > 0);
  assert.ok(sl.report.splitSummary.holdoutTestBars > 0);
  assert.ok(sl.report.iterations.length >= 1);

  // If validation degraded or stayed flat, candidate was rolled back cleanly
  for (const it of sl.report.iterations) {
    if (!it.adopted) {
      assert.match(it.reason, /Rolled back/i);
    }
  }
  if (!sl.report.adoptedAdjustments) {
    assert.deepEqual(sl.adoptedWeights, BASE_INDICATOR_WEIGHTS);
  }

  // Stage 3 Multi-factor Screener Ranker rewards higher expected move & lower MAE/risk
  const cleanCandles = makeCandles(220, (i, prev) => ({
    o: prev,
    c: 80 + i * 0.3 + Math.sin(i / 5) * 1.5,
    v: 3_000_000,
  }));
  const baseEv = evaluateForScreener(cleanCandles, 'RANKCHK', 'stocks', '1d', 'swing', {
    precisionMode: 'standard',
  });
  assert.ok(baseEv !== null && baseEv.probabilities);

  const highQuality: EvaluationResult = {
    ...baseEv,
    slPct: 3.0,
    probabilities: {
      ...baseEv.probabilities!,
      expectedMovePct: 9.5,
      probabilityOfTargetPct: 76,
      predictionMaePct: 2.1,
    },
  };
  const noisyRisky: EvaluationResult = {
    ...baseEv,
    slPct: 14.0,
    probabilities: {
      ...baseEv.probabilities!,
      expectedMovePct: 3.0,
      probabilityOfTargetPct: 41,
      predictionMaePct: 8.5,
    },
  };
  assert.ok(computeScreenerRankScore(highQuality, '2') > computeScreenerRankScore(noisyRisky, '2'));
});

test('9. Screener STRONG BUY + 25% min gain returns active high-volatility runners and filters out slow/small movers', () => {
  // High-volatility multi-month wide-range base followed by fresh high-ATR breakout
  const candles = makeCandles(240, (i, prev) => {
    let c: number;
    if (i < 120) {
      c = 20 + Math.sin(i / 6) * 6.5 + (i === 55 ? 5.0 : 0);
    } else if (i < 216) {
      c = 16 + ((i - 120) / 96) * 4.5 + Math.sin(i / 5) * 1.8;
    } else {
      c = 20.5 + ((i - 216) / 24) * 5.0 + (i % 4 === 0 ? -0.45 : 0.45);
    }
    const spread = Math.max(1.2, c * 0.118);
    return {
      o: prev,
      h: Math.max(prev, c) + spread * 0.65,
      l: Math.min(prev, c) - spread * 0.55,
      c,
      v: i >= 225 ? 4_200_000 : 1_800_000,
    };
  });

  const result = evaluateForScreener(candles, 'MOMO25', 'stocks', '1d', 'swing', {
    wantedCalls: new Set(['STRONG BUY']),
    minConfidence: 0,
    minWinRate: 0,
    minAbsScore: 3,
    precisionMode: 'standard',
    targetProfitPct: 25,
  });
  const unfilteredRunner = evaluateForScreener(candles, 'MOMO25', 'stocks', '1d', 'swing', {
    wantedCalls: new Set(['STRONG BUY']),
    minConfidence: 0,
    minWinRate: 0,
    minAbsScore: 3,
    precisionMode: 'standard',
    targetProfitPct: 0,
  });

  assert.ok(result !== null, 'A high-capacity, high-expansion runner should pass the 25% big-move scan');
  assert.ok(
    Math.abs(result.probabilities?.projectedPricePct ?? 0) >= 25 * 0.6,
    'Relaxed big-move results must still have a directional projection of at least 60% of Min Gain'
  );
  assert.ok(
    (result.probabilities?.p80HorizonMfePct ?? 0) >= 25 * 0.8,
    'Relaxed big-move results must retain strong historical upper-tail move capacity'
  );
  assert.ok(unfilteredRunner !== null);

  // Slow low-volatility steady grind (typical blue chip ~1.1% daily bars) must pass Min Gain = 0
  // yet be rejected when filtering for big >= 15% moves
  const slowCandles = makeCandles(240, (i, prev) => {
    const c = 100 + i * 0.14 + Math.sin(i / 6) * 0.65;
    const spread = c * 0.011;
    return {
      o: prev,
      h: Math.max(prev, c) + spread * 0.5,
      l: Math.min(prev, c) - spread * 0.5,
      c,
      v: 25_000_000,
    };
  });
  const slowUnfiltered = evaluateForScreener(slowCandles, 'SLOWBLUE', 'stocks', '1d', 'swing', {
    minConfidence: 0,
    minWinRate: 0,
    minAbsScore: 2,
    precisionMode: 'standard',
    targetProfitPct: 0,
  });
  assert.ok(slowUnfiltered !== null, 'Slow trend must still pass standard Min Gain = 0 (not overly strict)');
  const slowFilteredBig = evaluateForScreener(slowCandles, 'SLOWBLUE', 'stocks', '1d', 'swing', {
    minConfidence: 0,
    minWinRate: 0,
    minAbsScore: 2,
    precisionMode: 'standard',
    targetProfitPct: 15,
  });
  assert.equal(slowFilteredBig, null, 'Slow ~1% ATR stock must be filtered out when asking for 15% Min Gain');

  // Verify ranker prioritizes high-momentum big movers when targetProfitPct > 0
  assert.ok(
    computeScreenerRankScore(unfilteredRunner, '2', 15) >
      computeScreenerRankScore(slowUnfiltered, '2', 15),
    'Screener ranker should rank volatile big-move breakout above slow blue chip under Min Gain hunting'
  );
});

test('10. Quantitative projectedPricePct forecast stays volatility-bounded, causal, and reflects multi-factor alpha', () => {
  const steadyCandles = makeCandles(120, (i, prev) => ({
    o: prev,
    h: Math.max(prev, 100 + i * 0.1) + 1.1,
    l: Math.min(prev, 100 + i * 0.1) - 1.1,
    c: 100 + i * 0.1,
    v: 2_000_000,
  }));
  const lastPrice = steadyCandles[steadyCandles.length - 1].close;

  const bullQuant = predictQuantitativeTargetMove({
    candles: steadyCandles,
    endIdx: steadyCandles.length - 1,
    price: lastPrice,
    atr: 2.0,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    marketStructureScore: 0.75,
    weightedCompositeScore: 0.6,
    volumeScore: 0.45,
    candlestickScore: 0.3,
    momentumScore: 0.25,
  });
  const bearQuant = predictQuantitativeTargetMove({
    candles: steadyCandles,
    endIdx: steadyCandles.length - 1,
    price: lastPrice,
    atr: 2.0,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    marketStructureScore: -0.75,
    weightedCompositeScore: -0.6,
    volumeScore: -0.45,
    candlestickScore: -0.3,
    momentumScore: -0.25,
  });

  assert.equal(bullQuant.direction, 'BUY');
  assert.ok(bullQuant.signedExpectedMovePct > 0 && bullQuant.signedExpectedMovePct <= 18);
  assert.ok(bullQuant.projectedPrice > lastPrice);

  assert.equal(bearQuant.direction, 'SELL');
  assert.ok(bearQuant.signedExpectedMovePct < 0 && bearQuant.signedExpectedMovePct >= -18);
  assert.ok(bearQuant.projectedPrice < lastPrice);

  const ev = evaluateMarketData(steadyCandles, 'QUANTCHK', 'stocks', '1d', 'live');
  assert.ok(ev && ev.probabilities);
  assert.ok(typeof ev.probabilities.projectedPricePct === 'number' && Number.isFinite(ev.probabilities.projectedPricePct));
  if (ev.signal === 'STRONG BUY' || ev.signal === 'BUY / BULLISH BIAS') {
    assert.ok(ev.probabilities.projectedPricePct > 0);
  } else if (ev.signal === 'STRONG SELL' || ev.signal === 'SELL / BEARISH BIAS') {
    assert.ok(ev.probabilities.projectedPricePct < 0);
  } else {
    assert.equal(ev.probabilities.projectedPricePct, 0);
  }

  // Sharp rebound or extended selloff where mean-reversion might lean positive, signal is SELL -> projectedPricePct MUST be < 0
  const bearCandles = makeCandles(140, (i, prev) => {
    const base = i < 60 ? 220 - i * 0.6 : 184 - (i - 60) * 1.15;
    return {
      o: prev,
      h: Math.max(prev, base) + 1.2,
      l: Math.min(prev, base) - 1.4,
      c: Math.max(20, base),
      v: 3_000_000,
    };
  });
  const bearEv = evaluateMarketData(bearCandles, 'BEARSYNC', 'stocks', '1d', 'live');
  assert.ok(bearEv && bearEv.probabilities);
  if (bearEv.signal === 'STRONG SELL' || bearEv.signal === 'SELL / BEARISH BIAS') {
    assert.ok(
      (bearEv.probabilities.projectedPricePct ?? 0) < 0,
      `Expected negative projectedPricePct for ${bearEv.signal}, got ${bearEv.probabilities.projectedPricePct}`
    );
  }
});

test('resolveStructuralProjectedTarget anchors projected price to Swing High/Low, Volume Profile, and RSI Overbought/Oversold', () => {
  const flatCandles = makeCandles(90, (_i) => ({ o: 100, h: 101, l: 99, c: 100, v: 2_000_000 }));
  const baseStructure: MarketStructureAnalysis = {
    swingTrend: 'MIXED_RANGE',
    bos: 'NONE',
    choch: 'NONE',
    liquiditySweep: 'NONE',
    falseBreakout: 'NONE',
    nearestSupport: null,
    nearestResistance: null,
    distToSupportAtr: null,
    distToResistanceAtr: null,
    demandZones: [],
    supplyZones: [],
    buySideLiquidityZones: [],
    sellSideLiquidityZones: [],
    chartPatterns: [],
    activeChartPattern: null,
    inDemandZone: false,
    inSupplyZone: false,
    lastSwingHigh: null,
    lastSwingLow: null,
  };

  // 1) BUY targets nearby actionable Swing High ($109 -> +9%) cleanly in the sweet spot
  const swingHighTarget = resolveStructuralProjectedTarget({
    candles: flatCandles,
    endIdx: flatCandles.length - 1,
    price: 100,
    atr: 2.0,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    signal: 'STRONG BUY',
    rsi: 55,
    marketStructure: { ...baseStructure, lastSwingHigh: 109, nearestResistance: 109 },
    vp: null,
    fib: null,
  });
  assert.equal(swingHighTarget.projectedPrice, 109);
  assert.equal(swingHighTarget.signedProjectedPct, 9);
  assert.ok(swingHighTarget.targetSource.includes('Swing High'));

  // 2) SELL targets nearby actionable Swing Low ($92 -> -8%) cleanly in the sweet spot
  const swingLowTarget = resolveStructuralProjectedTarget({
    candles: flatCandles,
    endIdx: flatCandles.length - 1,
    price: 100,
    atr: 2.0,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    signal: 'STRONG SELL',
    rsi: 45,
    marketStructure: { ...baseStructure, lastSwingLow: 92, nearestSupport: 92 },
    vp: null,
    fib: null,
  });
  assert.equal(swingLowTarget.projectedPrice, 92);
  assert.equal(swingLowTarget.signedProjectedPct, -8);
  assert.ok(swingLowTarget.targetSource.includes('Swing Low'));

  // 3) BUY targets Volume Profile VAH ($107) when inside value area
  const vpTarget = resolveStructuralProjectedTarget({
    candles: flatCandles,
    endIdx: flatCandles.length - 1,
    price: 100,
    atr: 1.8,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    signal: 'BUY / BULLISH BIAS',
    rsi: 54,
    marketStructure: baseStructure,
    vp: { POC: 101, VAH: 107, VAL: 94, isTickEstimated: false },
    fib: null,
  });
  assert.equal(vpTarget.projectedPrice, 107);
  assert.equal(vpTarget.signedProjectedPct, 7);
  assert.ok(vpTarget.targetSource.includes('Volume Profile VAH'));

  // 4) SELL with RSI Overbought (78) targets meaningful sweet-spot reversion to POC/Swing Low
  const rsiObSell = resolveStructuralProjectedTarget({
    candles: flatCandles,
    endIdx: flatCandles.length - 1,
    price: 100,
    atr: 2.0,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    signal: 'STRONG SELL',
    rsi: 78,
    marketStructure: { ...baseStructure, lastSwingLow: 91 },
    vp: { POC: 92.5, VAH: 101, VAL: 89, isTickEstimated: false },
    fib: null,
  });
  assert.ok(
    rsiObSell.signedProjectedPct <= -5 && rsiObSell.signedProjectedPct >= -12,
    `Expected sweet-spot RSI overbought drop in [-12%, -5%], got ${rsiObSell.signedProjectedPct}%`
  );
  assert.ok(rsiObSell.targetSource.includes('RSI Overbought'));

  // 5) BUY with RSI Oversold (22) targets meaningful sweet-spot rebound to POC/Swing High
  const rsiOsBuy = resolveStructuralProjectedTarget({
    candles: flatCandles,
    endIdx: flatCandles.length - 1,
    price: 100,
    atr: 2.0,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    signal: 'STRONG BUY',
    rsi: 22,
    marketStructure: { ...baseStructure, lastSwingHigh: 109.5 },
    vp: { POC: 108, VAH: 110, VAL: 98, isTickEstimated: false },
    fib: null,
  });
  assert.ok(
    rsiOsBuy.signedProjectedPct >= 5 && rsiOsBuy.signedProjectedPct <= 12,
    `Expected sweet-spot RSI oversold rebound in [5%, 12%], got ${rsiOsBuy.signedProjectedPct}%`
  );
  assert.ok(rsiOsBuy.targetSource.includes('RSI Oversold'));

  // 6) Rejects distant extremes (+28% swing high) and stays in the sweet spot rather than overshooting
  const distantSwingGuarded = resolveStructuralProjectedTarget({
    candles: flatCandles,
    endIdx: flatCandles.length - 1,
    price: 100,
    atr: 2.0,
    timeframe: '1d',
    market: 'stocks',
    holdDays: 14,
    signal: 'STRONG BUY',
    rsi: 54,
    marketStructure: { ...baseStructure, lastSwingHigh: 128, nearestResistance: 128 },
    vp: null,
    fib: null,
  });
  assert.ok(
    distantSwingGuarded.signedProjectedPct >= 4 && distantSwingGuarded.signedProjectedPct <= 12,
    `Expected sweet-spot target even with +28% extreme high, got ${distantSwingGuarded.signedProjectedPct}%`
  );

  // 7) End-to-end 1d swing evaluation stays inside the realistic sweet spot (neither <2% nor >16%)
  const swingCandles = makeCandles(160, (i, prev) => {
    const base = 100 + Math.sin(i / 9) * 8 + i * 0.28;
    return {
      o: prev,
      h: Math.max(prev, base) + 1.4,
      l: Math.min(prev, base) - 1.3,
      c: base,
      v: 3_500_000,
    };
  });
  const ev = evaluateMarketData(swingCandles, 'SWINGTGT', 'stocks', '1d', 'live', 'swing');
  assert.ok(ev && ev.probabilities);
  if (ev.signal !== 'NEUTRAL / WAIT') {
    const absProj = Math.abs(ev.probabilities.projectedPricePct ?? 0);
    assert.ok(
      absProj >= 2.0 && absProj <= 16.0,
      `Expected 1d swing |projectedPricePct| in sweet spot [2.0%, 16.0%], got ${ev.probabilities.projectedPricePct}%`
    );
    assert.ok(
      (ev.probabilities.potentialMaxMovePct ?? 0) >= absProj,
      'potentialMaxMovePct should always be >= |projectedPricePct|'
    );
    assert.ok(typeof ev.probabilities.projectedTargetSource === 'string' && ev.probabilities.projectedTargetSource.length > 0);
  }
});


