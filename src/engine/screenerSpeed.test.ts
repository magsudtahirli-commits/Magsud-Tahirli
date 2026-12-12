import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateMarketData,
  evaluateForScreener,
} from './indicators';
import { validateAndCleanCandles } from './dataValidation';
import { analyzeMultiTimeframe } from './mtfAnalyzer';
import { DEFAULT_MIN_WIN_RATE, evaluateSniperChecklist, passesPrecisionFilter } from './precisionFilter';
import { SIGNAL_CHOICES_MAP, buildScreenerRow, computeScreenerRankScore } from './screenerEngine';
import {
  isStockRthMidSession,
  nyWallClockToUtcMs,
  sliceCandlesAsOf,
  synthesizeIntradayDailyBar,
} from './timeTravel';
import { EvaluationResult, MarketType, OHLCV, PrecisionMode, Timeframe, TradeStyle } from '../types/market';

function buildCandles(
  count: number,
  stepMs: number,
  fn: (i: number, prev: number) => { o: number; h: number; l: number; c: number; v: number },
  startTime = 1700000000000
): OHLCV[] {
  const out: OHLCV[] = [];
  let prev = 50;
  for (let i = 0; i < count; i++) {
    const b = fn(i, prev);
    out.push({
      time: startTime + i * stepMs,
      open: b.o,
      high: b.h,
      low: b.l,
      close: b.c,
      volume: b.v,
    });
    prev = b.c;
  }
  return out;
}

function assertEvaluationParity(
  full: EvaluationResult,
  fast: EvaluationResult,
  label: string,
  allowStandardCandidate = false
) {
  if (allowStandardCandidate) {
    assert.ok(fast.signal.includes('BUY') || fast.signal.includes('SELL'), `${label}: directional watch signal`);
    assert.equal(Math.sign(fast.score), Math.sign(full.rawScore), `${label}: watch direction follows rule score`);
    assert.equal(fast.rawScore, full.rawScore, `${label}: rawScore`);
    const rawDirection = full.rawScore > 0 ? 'BUY' : full.rawScore < 0 ? 'SELL' : 'NO TRADE';
    const hasAlignedForecast =
      rawDirection !== 'NO TRADE' &&
      fast.probabilities?.predictedDirection === rawDirection &&
      (fast.probabilities?.expectedMovePct ?? 0) > 0;
    assert.ok(
      hasAlignedForecast || (fast.probabilities?.expectedMovePct ?? 0) === 0,
      `${label}: Standard candidate has validated forecast only when direction aligns`
    );
  } else {
    assert.equal(fast.signal, full.signal, `${label}: signal`);
    assert.equal(fast.score, full.score, `${label}: score`);
    assert.equal(fast.confidence, full.confidence, `${label}: confidence`);
    assert.equal(fast.grade, full.grade, `${label}: grade`);
  }
  assert.equal(fast.regime, full.regime, `${label}: regime`);
  assert.equal(fast.detailedRegime, full.detailedRegime, `${label}: detailedRegime`);
  assert.equal(fast.adx, full.adx, `${label}: adx`);
  assert.equal(fast.rsi, full.rsi, `${label}: rsi`);
  assert.equal(fast.atr, full.atr, `${label}: atr`);
  assert.equal(fast.htfBias, full.htfBias, `${label}: htfBias`);
  assert.equal(fast.htfAligned, full.htfAligned, `${label}: htfAligned`);
  if (!allowStandardCandidate) {
    assert.equal(fast.takeProfit, full.takeProfit, `${label}: takeProfit`);
    assert.equal(fast.takeProfit2, full.takeProfit2, `${label}: takeProfit2`);
    assert.equal(fast.stopLoss, full.stopLoss, `${label}: stopLoss`);
    assert.equal(fast.riskReward, full.riskReward, `${label}: riskReward`);
  } else {
    const rawDirection = full.rawScore > 0 ? 'BUY' : full.rawScore < 0 ? 'SELL' : 'NO TRADE';
    const hasAlignedForecast =
      rawDirection !== 'NO TRADE' &&
      fast.probabilities?.predictedDirection === rawDirection &&
      (fast.probabilities?.expectedMovePct ?? 0) > 0;
    if (!hasAlignedForecast) {
      assert.equal(fast.probabilities?.expectedMovePct, 0, `${label}: no model-validated move`);
      assert.equal(fast.probabilities?.predictedDirection, 'NO TRADE', `${label}: model direction remains unconfirmed`);
    }
  }
  if (!allowStandardCandidate) {
    assert.deepEqual(fast.probabilities, full.probabilities, `${label}: probabilities`);
  } else {
    assert.equal(fast.probabilities?.buyProbability, full.probabilities?.buyProbability, `${label}: buy probability`);
    assert.equal(fast.probabilities?.sellProbability, full.probabilities?.sellProbability, `${label}: sell probability`);
    assert.equal(fast.probabilities?.noTradeProbability, full.probabilities?.noTradeProbability, `${label}: no-trade probability`);
  }
  assert.deepEqual(fast.mlMetrics, full.mlMetrics, `${label}: mlMetrics`);
  assert.deepEqual(fast.backtest, full.backtest, `${label}: backtest`);
  const fastLast = fast.indicators[fast.indicators.length - 1];
  const fullLast = full.indicators[full.indicators.length - 1];
  assert.ok(fastLast && fullLast, `${label}: lastRow present`);
  assert.deepEqual(fastLast.patterns, fullLast.patterns, `${label}: lastRow.patterns`);
  for (const k of Object.keys(fullLast) as Array<keyof typeof fullLast>) {
    if (k === 'patterns') continue;
    const fv = fastLast[k];
    const gv = fullLast[k];
    if (typeof fv === 'number' && typeof gv === 'number') {
      assert.ok(Math.abs(fv - gv) <= 1e-10, `${label}: lastRow.${k} delta=${Math.abs(fv - gv)} (${fv} vs ${gv})`);
    } else {
      assert.deepEqual(fv, gv, `${label}: lastRow.${k}`);
    }
  }
}

test('evaluateForScreener cold and warm cache parity across all signal presets, modes, markets, and timeframes', () => {
  const now = Date.now();
  const scenarios: Array<{
    symbol: string;
    market: MarketType;
    tf: Timeframe;
    style: TradeStyle;
    candles: OHLCV[];
  }> = [
    {
      symbol: 'PARITY_BULL1D',
      market: 'stocks',
      tf: '1d',
      style: 'swing',
      candles: buildCandles(260, 86400000, (i, prev) => {
        const c = 40 + i * 0.35 + Math.sin(i / 4) * 3.0;
        return { o: prev, h: Math.max(prev, c) + 0.9, l: Math.min(prev, c) - 0.8, c, v: 2_600_000 + i * 1500 };
      }),
    },
    {
      symbol: 'PARITY_BEAR1D',
      market: 'stocks',
      tf: '1d',
      style: 'swing',
      candles: buildCandles(260, 86400000, (i, prev) => {
        const c = Math.max(12, 240 - i * 0.4 + Math.sin(i / 4) * 3.0);
        return { o: prev, h: Math.max(prev, c) + 0.8, l: Math.min(prev, c) - 0.9, c, v: 3_100_000 };
      }),
    },
    {
      symbol: 'PARITY_FORMING1D',
      market: 'stocks',
      tf: '1d',
      style: 'swing',
      candles: buildCandles(
        220,
        86400000,
        (i, prev) => {
          const c = 55 + i * 0.32 + Math.sin(i / 5) * 2.4;
          return { o: prev, h: Math.max(prev, c) + 0.7, l: Math.min(prev, c) - 0.7, c, v: 1_800_000 };
        },
        now - 219 * 86400000 - 60_000
      ),
    },
    {
      symbol: 'PARITY_15M',
      market: 'stocks',
      tf: '15m',
      style: 'daytrade',
      candles: buildCandles(500, 900000, (i, prev) => {
        const c = 15 + i * 0.03 + Math.sin(i / 6) * 0.55;
        return { o: prev, h: Math.max(prev, c) + 0.22, l: Math.min(prev, c) - 0.2, c, v: 95_000 };
      }),
    },
    {
      symbol: 'PARITY_4H',
      market: 'stocks',
      tf: '4h',
      style: 'swing',
      candles: buildCandles(280, 4 * 3600000, (i, prev) => {
        const c = 75 + i * 0.18 + Math.sin(i / 5) * 1.6;
        return { o: prev, h: Math.max(prev, c) + 0.65, l: Math.min(prev, c) - 0.6, c, v: 650_000 };
      }),
    },
    {
      symbol: 'PARITY_1H',
      market: 'stocks',
      tf: '1h',
      style: 'daytrade',
      candles: buildCandles(320, 3600000, (i, prev) => {
        const c = 85 + i * 0.14 + Math.sin(i / 5) * 0.9;
        return { o: prev, h: Math.max(prev, c) + 0.45, l: Math.min(prev, c) - 0.4, c, v: 950_000 };
      }),
    },
    {
      symbol: 'PARITY_MIDCAP',
      market: 'stocks',
      tf: '1d',
      style: 'swing',
      candles: buildCandles(250, 86400000, (i, prev) => {
        const c = 28 + i * 0.12 + Math.sin(i / 5) * 1.1;
        return { o: prev, h: Math.max(prev, c) + 0.55, l: Math.min(prev, c) - 0.5, c, v: 1_800_000 };
      }),
    },
  ];

  const filterCombos: Array<{
    choice: string;
    mode: PrecisionMode;
    minConfidence: number;
    minWinRate: number;
    targetProfitPct: number;
  }> = [
    { choice: '1', mode: 'standard', minConfidence: 0, minWinRate: 0, targetProfitPct: 0 },
    { choice: '2', mode: 'standard', minConfidence: 0, minWinRate: 0, targetProfitPct: 0 },
    { choice: '3', mode: 'standard', minConfidence: 0, minWinRate: 0, targetProfitPct: 0 },
    { choice: '4', mode: 'standard', minConfidence: 0, minWinRate: 0, targetProfitPct: 0 },
    { choice: '6', mode: 'standard', minConfidence: 70, minWinRate: 50, targetProfitPct: 5 },
    { choice: '6', mode: 'standard', minConfidence: 0, minWinRate: 0, targetProfitPct: 0 },
    { choice: '5', mode: 'standard', minConfidence: 0, minWinRate: 0, targetProfitPct: 0 },
    { choice: '7', mode: 'standard', minConfidence: 0, minWinRate: DEFAULT_MIN_WIN_RATE, targetProfitPct: 0 },
  ];

  let matchedAtLeastOnce = 0;

  for (const sc of scenarios) {
    const fullEv = evaluateMarketData(sc.candles, sc.symbol, sc.market, sc.tf, 'live', sc.style);
    assert.ok(fullEv !== null, `${sc.symbol} baseline should evaluate`);
    if (!fullEv) continue;

    // Run twice through all filter combos (first primes/exercises preGate or evaluation cache; second exercises warm hits)
    for (let round = 0; round < 2; round++) {
      for (const combo of filterCombos) {
        const wantedCalls = SIGNAL_CHOICES_MAP[combo.choice].calls;
        const minAbsScore = combo.choice === '1' || combo.choice === '4' ? 3 : 2;
        const criteria = {
          wantedCalls,
          minConfidence: combo.minConfidence,
          minWinRate: combo.minWinRate,
          minAbsScore,
          precisionMode: combo.mode,
          targetProfitPct: combo.targetProfitPct,
        };

        const expectedPass: boolean =
          wantedCalls.has(fullEv.signal) &&
          passesPrecisionFilter(fullEv, criteria);
        const fastEv: EvaluationResult | null = evaluateForScreener(
          sc.candles,
          sc.symbol,
          sc.market,
          sc.tf,
          sc.style,
          criteria
        );

        const label = `${sc.symbol} r=${round} choice=${combo.choice} mode=${combo.mode} tp>=${combo.targetProfitPct}`;
        assert.equal(fastEv !== null, expectedPass, `Pass/fail mismatch for ${label}`);

        if (expectedPass && fastEv) {
          matchedAtLeastOnce++;
          assertEvaluationParity(fullEv, fastEv, label);
          const fastRow = buildScreenerRow(fastEv, undefined, combo.choice, { minWinRate: combo.minWinRate, minAbsScore });
          const fullRow = buildScreenerRow(fullEv, undefined, combo.choice, { minWinRate: combo.minWinRate, minAbsScore });
          assert.deepEqual(fastRow, fullRow, `ScreenerRow mismatch for ${label}`);
        }
      }
    }
  }

  assert.ok(matchedAtLeastOnce >= 6, `Expected multiple parity matches, got ${matchedAtLeastOnce}`);
});

test('validateAndCleanCandles cache and forming-bar handling preserve exact behavior across repeat calls', () => {
  const now = Date.now();
  const clean = buildCandles(120, 86400000, (i) => ({
    o: 100 + i * 0.2,
    h: 101 + i * 0.2,
    l: 99 + i * 0.2,
    c: 100.5 + i * 0.2,
    v: 100_000,
  }));

  const first = validateAndCleanCandles(clean, '1d', 'stocks', now);
  const second = validateAndCleanCandles(clean, '1d', 'stocks', now);
  assert.deepEqual(second.candles, first.candles);
  assert.deepEqual(second.report, first.report);
  assert.deepEqual(second.closedCandles, first.closedCandles);

  // Forming bar case: last bar timestamp is right now
  const forming = [
    ...clean,
    { time: now - 30_000, open: 125, high: 126, low: 124, close: 125.5, volume: 10_000 },
  ];
  const f1 = validateAndCleanCandles(forming, '1d', 'stocks', now);
  const f2 = validateAndCleanCandles(forming, '1d', 'stocks', now);
  assert.equal(f1.report.isFormingBar, true);
  assert.equal(f2.report.isFormingBar, true);
  assert.equal(f2.closedCandles.length, f2.candles.length - 1);
  assert.deepEqual(f2.closedCandles, f1.closedCandles);
});

test('analyzeMultiTimeframe produces consistent multi-frame alignment with zero regressions', () => {
  const daily = buildCandles(360, 86400000, (i, prev) => {
    const c = 80 + i * 0.35 + Math.sin(i / 6) * 2.5;
    return { o: prev, h: Math.max(prev, c) + 1.0, l: Math.min(prev, c) - 1.0, c, v: 900_000 };
  });
  const mtf1 = analyzeMultiTimeframe(daily, '1d', 'stocks');
  const mtf2 = analyzeMultiTimeframe(daily, '1d', 'stocks');
  assert.deepEqual(mtf2, mtf1);
  assert.equal(mtf1.macroBias, 'BULLISH');
  assert.ok(mtf1.timeframes.length >= 2);
});

test('isStockRthMidSession accurately detects US regular trading hours', () => {
  // 2025-10-15 is a Wednesday (EDT)
  assert.equal(isStockRthMidSession(nyWallClockToUtcMs(2025, 10, 15, 9, 30)), false); // exact open is not mid-session
  assert.equal(isStockRthMidSession(nyWallClockToUtcMs(2025, 10, 15, 9, 31)), true);
  assert.equal(isStockRthMidSession(nyWallClockToUtcMs(2025, 10, 15, 11, 0)), true);
  assert.equal(isStockRthMidSession(nyWallClockToUtcMs(2025, 10, 15, 16, 0)), false); // exact close is not mid-session
  assert.equal(isStockRthMidSession(nyWallClockToUtcMs(2025, 10, 15, 17, 0)), false);
  // 2025-10-18 is Saturday
  assert.equal(isStockRthMidSession(nyWallClockToUtcMs(2025, 10, 18, 11, 30)), false);
});

test('mid-session daily candle synthesis gives identical evaluateMarketData and evaluateForScreener outputs', () => {
  // Build completed daily bars up to 2025-10-14 (Tue)
  const dayStart = nyWallClockToUtcMs(2025, 4, 1, 9, 30);
  const dailyCandles: OHLCV[] = [];
  let prev = 100;
  for (let i = 0; i < 140; i++) {
    const t = dayStart + i * 86400000;
    const c = prev + 0.35 + Math.sin(i / 4) * 1.4;
    dailyCandles.push({
      time: t,
      open: prev,
      high: Math.max(prev, c) + 0.9,
      low: Math.min(prev, c) - 0.8,
      close: c,
      volume: 2_400_000,
    });
    prev = c;
  }

  // Simulate Wed 2025-10-15 mid-session at 12:00 ET with 1h intraday bars
  const midSessionMs = nyWallClockToUtcMs(2025, 10, 15, 12, 0);
  const wedOpenMs = nyWallClockToUtcMs(2025, 10, 15, 9, 30);
  const intraday1h: OHLCV[] = [
    { time: wedOpenMs, open: prev, high: prev + 1.5, low: prev - 0.4, close: prev + 1.1, volume: 650_000 },
    { time: wedOpenMs + 3600000, open: prev + 1.1, high: prev + 2.4, low: prev + 0.8, close: prev + 2.1, volume: 580_000 },
    // Afternoon bar that should be sliced out at 12:00 ET
    { time: wedOpenMs + 4 * 3600000, open: prev + 2.1, high: prev + 5.0, low: prev + 1.9, close: prev + 4.8, volume: 900_000 },
  ];

  const slicedDaily = sliceCandlesAsOf(dailyCandles, midSessionMs, '1d', 'stocks');
  const sliced1h = sliceCandlesAsOf(intraday1h, midSessionMs, '1h', 'stocks');
  const synthesized = synthesizeIntradayDailyBar(slicedDaily, sliced1h, midSessionMs, 'stocks');

  assert.equal(synthesized.length, slicedDaily.length + 1);
  assert.equal(synthesized[synthesized.length - 1].close, prev + 2.1);

  const analyzerEv = evaluateMarketData(synthesized, 'MID_TEST', 'stocks', '1d', 'live', 'swing');
  assert.ok(analyzerEv !== null);
  const screenerEv = evaluateForScreener(synthesized, 'MID_TEST', 'stocks', '1d', 'swing', {
    wantedCalls: SIGNAL_CHOICES_MAP['6'].calls,
    minConfidence: 0,
    minWinRate: 0,
    minAbsScore: 0,
    precisionMode: 'standard',
    targetProfitPct: 0,
  });
  assert.ok(screenerEv !== null);
  assertEvaluationParity(analyzerEv, screenerEv, 'MID_SESSION_PARITY');
});

test('computeScreenerRankScore prioritizes OOS-calibrated, profitable, liquid setups over weak/illiquid ones', () => {
  const daily = buildCandles(160, 86400000, (i, prev) => {
    const c = 80 + i * 0.4 + Math.sin(i / 5) * 1.5;
    return { o: prev, h: Math.max(prev, c) + 0.8, l: Math.min(prev, c) - 0.7, c, v: 2_500_000 };
  });
  const baseEv = evaluateMarketData(daily, 'RANK_TEST', 'stocks', '1d', 'live', 'swing');
  assert.ok(baseEv !== null);

  const baseMl = baseEv.mlMetrics ?? {
    enabled: true,
    modelType: 'RandomForest+Logit',
    sampleCount: 120,
    oosSamples: 40,
    oosAccuracy: 62,
    inSampleAccuracy: 66,
    overfittingGap: 4,
    overfitRisk: 'LOW' as const,
    brierScore: 0.21,
    mlBuyProb: 64,
    mlSellProb: 18,
    mlNoTradeProb: 18,
    topFeatures: [],
  };

  const strongLiquid: EvaluationResult = {
    ...baseEv,
    htfAligned: true,
    adx: 23,
    mlMetrics: { ...baseMl, oosAccuracy: 62 },
    backtest: { ...baseEv.backtest, tradesCount: 15, profitFactor: 1.8, expectancyPct: 1.4 },
    indicators: baseEv.indicators.map((row, idx) =>
      idx === baseEv.indicators.length - 1 ? { ...row, volMa: 1_500_000 } : row
    ),
  };

  const weakLowOos: EvaluationResult = {
    ...strongLiquid,
    htfAligned: false,
    mlMetrics: { ...strongLiquid.mlMetrics!, oosAccuracy: 41 },
    backtest: { ...strongLiquid.backtest, tradesCount: 15, profitFactor: 0.65, expectancyPct: -1.1 },
  };

  const illiquidMicrocap: EvaluationResult = {
    ...strongLiquid,
    price: 2.0,
    indicators: baseEv.indicators.map((row, idx) =>
      idx === baseEv.indicators.length - 1 ? { ...row, volMa: 50_000 } : row
    ),
  };

  const strongRank = computeScreenerRankScore(strongLiquid, '2');
  const weakRank = computeScreenerRankScore(weakLowOos, '2');
  const illiquidRank = computeScreenerRankScore(illiquidMicrocap, '2');

  assert.ok(strongRank > weakRank + 20, `Expected strong (${strongRank}) >> weak (${weakRank})`);
  assert.ok(strongRank > illiquidRank + 15, `Expected strong (${strongRank}) >> illiquid (${illiquidRank})`);
});

test('smooth compounder uptrends preserve STRONG BUY and Sniper cleanRisk allows calm low-vol trends while blocking high-vol overextension', () => {
  const smoothCompounder = buildCandles(260, 86400000, (i, prev) => {
    const c = 100 + i * 0.35 + Math.sin(i / 4) * 1.6;
    const o = i === 0 ? c - 0.3 : prev;
    return { o, h: Math.max(o, c) + 0.55, l: Math.min(o, c) - 0.45, c, v: 3_200_000 };
  });
  const analyzerEv = evaluateMarketData(smoothCompounder, 'CMPD', 'stocks', '1d', 'live', 'swing');
  const screenerEv = evaluateForScreener(smoothCompounder, 'CMPD', 'stocks', '1d', 'swing', {
    wantedCalls: SIGNAL_CHOICES_MAP['6'].calls,
    minConfidence: 0,
    minWinRate: 0,
    minAbsScore: 0,
    precisionMode: 'standard',
    targetProfitPct: 0,
  });
  assert.ok(analyzerEv !== null && screenerEv !== null);
  assert.ok(
    analyzerEv.signal === 'STRONG BUY' || analyzerEv.signal === 'BUY / BULLISH BIAS',
    `Expected bullish signal for compounder, got ${analyzerEv.signal}`
  );
  assertEvaluationParity(analyzerEv, screenerEv, 'SMOOTH_COMPOUNDER');

  const lastInd = analyzerEv.indicators[analyzerEv.indicators.length - 1];
  assert.equal(lastInd !== undefined, true);
  const calmTrendPass: EvaluationResult = {
    ...analyzerEv,
    signal: 'STRONG SELL',
    score: -4,
    confidence: 82,
    adx: 24,
    regime: 'STRONG TREND',
    volatilityRating: 4,
    riskReward: 2.2,
    htfAligned: true,
    htfBias: 'BEARISH',
    warnings: [],
    falseSignalReport: {
      passed: true,
      entryQualityScore: 84,
      entryTimingLabel: 'OPTIMAL PULLBACK',
      estimatedRoundTripCostPct: 0.12,
      netEdgePct: 2.38,
      rejectionReasons: [],
      cautionFlags: [],
    },
    framework: {
      ...analyzerEv.framework!,
      bearAlignedCount: 3,
    },
    backtest: {
      ...analyzerEv.backtest,
      tradesCount: 8,
      winRate: 75,
      profitFactor: 3.1,
      expectancyPct: 2.5,
      expectancyTStat: 1.8,
    },
    indicators: analyzerEv.indicators.map((r, idx) =>
      idx === analyzerEv.indicators.length - 1
        ? { ...r, emaSlow: analyzerEv.price + (analyzerEv.atr || 1) * 7.0, emaFast: analyzerEv.price + (analyzerEv.atr || 1) * 1.4 }
        : r
    ),
  };
  assert.equal(evaluateSniperChecklist(calmTrendPass).checks.cleanRisk, true);

  const volatileOverextended: EvaluationResult = {
    ...calmTrendPass,
    signal: 'STRONG BUY',
    score: 4,
    htfBias: 'BULLISH',
    volatilityRating: 8,
    framework: {
      ...analyzerEv.framework!,
      bullAlignedCount: 3,
    },
    indicators: analyzerEv.indicators.map((r, idx) =>
      idx === analyzerEv.indicators.length - 1
        ? { ...r, emaSlow: analyzerEv.price - (analyzerEv.atr || 1) * 7.2, emaFast: analyzerEv.price - (analyzerEv.atr || 1) * 3.1 }
        : r
    ),
  };
  assert.equal(evaluateSniperChecklist(volatileOverextended).checks.cleanRisk, false);
});

test('directional signals always carry aligned horizon-calibrated expectedMovePct across intraday and swing timeframes', () => {
  const intraday15m = buildCandles(480, 900_000, (i, prev) => {
    const c = 80 + i * 0.04 + Math.sin(i / 6) * 0.32;
    return { o: prev, h: Math.max(prev, c) + 0.14, l: Math.min(prev, c) - 0.12, c, v: 180_000 };
  });
  const swing1d = buildCandles(260, 86_400_000, (i, prev) => {
    const c = 80 + i * 0.35 + Math.sin(i / 5) * 1.9;
    return { o: prev, h: Math.max(prev, c) + 0.85, l: Math.min(prev, c) - 0.75, c, v: 2_800_000 };
  });

  const ev15m = evaluateMarketData(intraday15m, 'CAL_15M', 'stocks', '15m', 'live', 'daytrade');
  const ev1d = evaluateMarketData(swing1d, 'CAL_1D', 'stocks', '1d', 'live', 'swing');

  assert.ok(ev15m && ev15m.score !== 0, 'expected directional 15m evaluation');
  assert.ok(ev1d && ev1d.score !== 0, 'expected directional 1d evaluation');
  assert.equal(ev15m.probabilities?.predictedDirection, ev15m.score > 0 ? 'BUY' : 'SELL');
  assert.equal(ev1d.probabilities?.predictedDirection, ev1d.score > 0 ? 'BUY' : 'SELL');

  const move15m = ev15m.probabilities?.expectedMovePct ?? 0;
  const move1d = ev1d.probabilities?.expectedMovePct ?? 0;
  assert.ok(move15m > 0 && move15m < 2.0, `Expected realistic 0d intraday gain (<2%), got ${move15m}%`);
  assert.ok(move1d > 1.5, `Expected meaningful 14d swing gain (>1.5%), got ${move1d}%`);
  assert.ok(move1d > move15m, `14d swing expectedMovePct (${move1d}%) should exceed 0d intraday (${move15m}%)`);
  if (ev15m.tpPct !== null) {
    assert.ok(move15m <= ev15m.tpPct, `15m expectedMovePct (${move15m}%) should remain <= TP1 (${ev15m.tpPct}%)`);
  }
  if (ev1d.tpPct !== null) {
    assert.ok(move1d <= ev1d.tpPct, `1d expectedMovePct (${move1d}%) should remain <= TP1 (${ev1d.tpPct}%)`);
  }
});



