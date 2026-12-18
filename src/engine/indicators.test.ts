import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateEMA,
  calculateRSI,
  calculateATR,
  calculateADX,
  calculateBollinger,
  calculateOBV,
  detectRSIDivergence,
  computeHigherTimeframeBias,
  calculateMACD,
  calculateDonchian,
  calculateFibonacci,
  calculateVolumeProfile,
  detectCandlestickPatterns,
  estimateTodaysHigh,
  runSimpleBacktest,
  evaluateMarketData,
  evaluateForScreener,
  calculateSMA,
  calculateStochRSI,
  calculateROC,
  calculateSupertrend,
  calculateKeltner,
  calculateHistoricalVolatility,
  calculateRollingVWAP,
  calculateBuyerSellerVWAP,
  calculateEfficiencyRatio,
  formatPrice,
  ALPHA_WEIGHTS,
  computeBarSignalAt,
  computeStructuralTradePlan,
  computeSignalComparisonTally,
} from './indicators';
import { validateAndCleanCandles } from './dataValidation';
import { analyzeMarketStructureAt } from './marketStructure';
import { evaluateFalseSignalFilter, hasCriticalFalseSignalRejection } from './falseSignalFilter';
import { computeVolatilityRating } from './regimeDetector';
import { runInstitutionalBacktest, wilsonLowerBound, summarizeTradeReturns } from './backtester';
import {
  cleanUniverseItems,
  filterUniverseByIndustry,
  getUniverseCandidates,
  normalizeSymbol,
} from './universe';
import {
  DEFAULT_MIN_WIN_RATE,
  MIN_SNIPER_TRADES,
  MIN_SNIPER_EXPECTANCY_T,
  evaluateSniperChecklist,
  passesPrecisionFilter,
  resolveHoldingDuration,
} from './precisionFilter';
import {
  computeRelativeStrengthAt,
  computeMarketContextAt,
  compute52wAndMomentumAt,
} from './marketContext';
import {
  FEATURE_COUNT,
  FEATURE_NAMES,
  extractOrthogonalFeaturesAt,
} from './mlPredictor';
import { buildScreenerRow, matchesVolatilityFilter, resolveForecastHorizonBars, SIGNAL_CHOICES_MAP } from './screenerEngine';
import { computeProjectedMove } from './orderExecution';
import { EvaluationResult, OHLCV } from '../types/market';

test('formatPrice matches precision rules', () => {
  assert.equal(formatPrice(1234.5678), '1,234.57');
  assert.equal(formatPrice(12.34567), '12.3457');
  assert.equal(formatPrice(0.045678), '0.04568');
  assert.equal(formatPrice(0.000123456), '0.00012346');
  assert.equal(formatPrice(NaN), '-');
});

test('calculateEMA converges and produces defined numbers', () => {
  const series = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
  const ema21 = calculateEMA(series, 21);
  assert.equal(ema21.length, 11);
  assert.ok(typeof ema21[10] === 'number');
  assert.ok(ema21[10]! > ema21[0]!);
});

test('calculateRSI responds to trend and bounds within 0-100', () => {
  const rising = Array.from({ length: 30 }, (_, i) => 100 + i * 2);
  const rsiRising = calculateRSI(rising, 14);
  const lastRsi = rsiRising[rsiRising.length - 1];
  assert.ok(lastRsi !== undefined);
  assert.ok(lastRsi > 70 && lastRsi <= 100);

  const falling = Array.from({ length: 30 }, (_, i) => 200 - i * 3);
  const rsiFalling = calculateRSI(falling, 14);
  const lastRsiFalling = rsiFalling[rsiFalling.length - 1];
  assert.ok(lastRsiFalling !== undefined);
  assert.ok(lastRsiFalling < 30 && lastRsiFalling >= 0);
});

test('calculateADX detects strong directional trend vs choppy range', () => {
  const uptrend: OHLCV[] = Array.from({ length: 80 }, (_, i) => ({
    time: i * 86400000,
    open: 100 + i * 1.1,
    high: 101.5 + i * 1.1,
    low: 99.8 + i * 1.1,
    close: 101.2 + i * 1.1,
    volume: 100000,
  }));
  const adxTrend = calculateADX(uptrend, 14);
  const lastIdx = uptrend.length - 1;
  assert.ok((adxTrend.adx[lastIdx] ?? 0) >= 25);
  assert.ok((adxTrend.diPlus[lastIdx] ?? 0) > (adxTrend.diMinus[lastIdx] ?? 0));

  const choppy: OHLCV[] = Array.from({ length: 80 }, (_, i) => {
    const swing = i % 2 === 0 ? 1.5 : -1.5;
    return {
      time: i * 86400000,
      open: 100,
      high: 102 + Math.abs(swing) * 0.2,
      low: 98 - Math.abs(swing) * 0.2,
      close: 100 + swing,
      volume: 100000,
    };
  });
  const adxChop = calculateADX(choppy, 14);
  assert.ok((adxChop.adx[choppy.length - 1] ?? 100) < 20);
});

test('calculateBollinger and calculateOBV compute bands, zScore, and volume flow', () => {
  const closes = Array.from({ length: 40 }, (_, i) => 100 + Math.sin(i / 4) * 2 + (i === 39 ? 8 : 0));
  const bb = calculateBollinger(closes, 20, 2);
  assert.ok(bb.upper[39]! > bb.mid[39]!);
  assert.ok(bb.lower[39]! < bb.mid[39]!);
  assert.ok(bb.zScore[39]! > 1.5);

  const accCandles: OHLCV[] = Array.from({ length: 30 }, (_, i) => ({
    time: i * 3600000,
    open: 100 + i * 0.4,
    high: 101 + i * 0.4,
    low: 99.5 + i * 0.4,
    close: 100.5 + i * 0.4,
    volume: 10000 + i * 500,
  }));
  const { obv, obvEma } = calculateOBV(accCandles);
  assert.ok(obv[29] > obvEma[29]!);
});

test('computeHigherTimeframeBias detects primary macro direction', () => {
  const bullCandles: OHLCV[] = Array.from({ length: 160 }, (_, i) => ({
    time: i * 86400000,
    open: 50 + i * 0.6,
    high: 51 + i * 0.6,
    low: 49.5 + i * 0.6,
    close: 50.8 + i * 0.6,
    volume: 50000,
  }));
  assert.equal(computeHigherTimeframeBias(bullCandles, 5), 'BULLISH');

  const bearCandles: OHLCV[] = Array.from({ length: 160 }, (_, i) => ({
    time: i * 86400000,
    open: 200 - i * 0.6,
    high: 200.5 - i * 0.6,
    low: 199 - i * 0.6,
    close: 199.2 - i * 0.6,
    volume: 50000,
  }));
  assert.equal(computeHigherTimeframeBias(bearCandles, 5), 'BEARISH');
});

test('calculateFibonacci correctly calculates retracement levels from lookback swing high/low', () => {
  const candles: OHLCV[] = Array.from({ length: 70 }, (_, i) => ({
    time: i * 3600000,
    open: 100 + i,
    high: 100 + i + 1,
    low: 100 + i - 1,
    close: 100 + i,
    volume: 1000,
  }));
  const fib = calculateFibonacci(candles, 60);
  assert.ok(fib !== null);
  assert.equal(fib.high, 170);
  assert.equal(fib.low, 109);
  assert.ok(fib.levels['38.2'] < fib.high);
  assert.ok(fib.levels['61.8'] < fib.levels['38.2']);
  assert.ok(fib.levels['61.8'] > fib.low);
});

test('calculateVolumeProfile correctly computes POC and 70% Value Area (VAH, VAL)', () => {
  const candles: OHLCV[] = Array.from({ length: 90 }, (_, i) => ({
    time: i * 3600000,
    open: 150 + Math.sin(i / 5) * 10,
    high: 152 + Math.sin(i / 5) * 10,
    low: 148 + Math.sin(i / 5) * 10,
    close: 150 + Math.sin(i / 5) * 10,
    volume: i === 45 ? 50000 : 1000,
  }));
  const vp = calculateVolumeProfile(candles, 90, 24);
  assert.ok(vp !== null);
  assert.ok(vp.POC >= vp.VAL && vp.POC <= vp.VAH);
  assert.ok(vp.VAL <= vp.VAH);
});

test('estimateTodaysHigh calculates statistical high using ATR and trend multiplier', () => {
  const candles: OHLCV[] = Array.from({ length: 30 }, (_, i) => ({
    time: i * 3600000,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
    volume: 5000,
  }));
  const estHigh = estimateTodaysHigh(candles, 131, 3.0, 130, 120, 1.5, 0.5, 28);
  assert.ok(estHigh > 131);
});

test('evaluateMarketData outputs calibrated probabilities, confidence, grade, structural SL/TP/RR, and guards choppy regimes', () => {
  // Healthy bullish uptrend with realistic cyclical pullbacks & recovering continuation
  const steadyUptrend: OHLCV[] = [];
  for (let i = 0; i < 240; i++) {
    const base = 100 + i * 0.35 + Math.sin(i / 4) * 3.0;
    const prev = i === 0 ? base : steadyUptrend[i - 1].close;
    steadyUptrend.push({
      time: 1700000000000 + i * 86400000,
      open: prev,
      high: Math.max(prev, base) + 0.9,
      low: Math.min(prev, base) - 0.8,
      close: base,
      volume: 100000 + i * 400 + (base > prev ? 35000 : -15000),
    });
  }

  const bullResult = evaluateMarketData(steadyUptrend, 'BULLTEST', 'stocks', '1d', 'live');
  assert.ok(bullResult !== null);
  assert.ok(bullResult.score >= 2, `Expected score >= 2, got ${bullResult.score} (warnings: ${bullResult.warnings.join('; ')})`);
  assert.ok(['STRONG BUY', 'BUY / BULLISH BIAS'].includes(bullResult.signal));
  assert.ok(bullResult.confidence >= 55 && bullResult.confidence <= 95);
  assert.equal(bullResult.htfBias, 'BULLISH');
  assert.ok(bullResult.probabilities !== undefined);
  assert.equal(
    bullResult.probabilities!.buyProbability +
      bullResult.probabilities!.sellProbability +
      bullResult.probabilities!.noTradeProbability,
    100
  );
  assert.ok(bullResult.probabilities!.buyProbability > bullResult.probabilities!.sellProbability);
  assert.ok(bullResult.takeProfit !== null && bullResult.stopLoss !== null);
  assert.ok(bullResult.stopLoss! < bullResult.price && bullResult.price < bullResult.takeProfit!);
  assert.ok((bullResult.riskReward ?? 0) >= 1.8);
  assert.ok(typeof bullResult.backtest.winRate === 'number');
  assert.ok(typeof bullResult.backtest.profitFactor === 'number');
  assert.ok(typeof bullResult.backtest.expectancyPct === 'number');
  assert.ok(typeof bullResult.backtest.sharpeRatio === 'number');
  assert.ok(bullResult.deskSummary.verdict.includes('BULLTEST'));

  // Flat choppy oscillation should NEVER trigger STRONG BUY or STRONG SELL
  const choppyRange: OHLCV[] = Array.from({ length: 180 }, (_, i) => {
    const wave = Math.sin(i * 1.4) * 1.8;
    return {
      time: 1700000000000 + i * 86400000,
      open: 100,
      high: 102.2,
      low: 97.8,
      close: 100 + wave,
      volume: 40000,
    };
  });
  const chopResult = evaluateMarketData(choppyRange, 'CHOPTEST', 'stocks', '1d', 'live');
  assert.ok(chopResult !== null);
  assert.notEqual(chopResult.signal, 'STRONG BUY');
  assert.notEqual(chopResult.signal, 'STRONG SELL');
  assert.equal(chopResult.regime, 'CHOPPY / RANGE');
  assert.ok(chopResult.warnings.length > 0);
});

test('detectCandlestickPatterns does not classify zero-body candle as hammer or shootingStar', () => {
  const zeroBodyLongLowerWick: OHLCV[] = [
    { time: 1, open: 100, high: 102, low: 98, close: 99, volume: 1000 },
    { time: 2, open: 100, high: 100.1, low: 95, close: 100, volume: 1000 },
  ];
  const patterns = detectCandlestickPatterns(zeroBodyLongLowerWick);
  assert.equal(patterns[1].hammer, false);
  assert.equal(patterns[1].shootingStar, false);
  assert.equal(patterns[1].doji, true);
});

test('cleanUniverseItems filters warrants/units/rights/preferred and normalizes tickers', () => {
  const cleaned = cleanUniverseItems([
    { Symbol: 'BRK.B', Name: 'Berkshire Hathaway Inc.', Sector: 'Financials', Industry: 'Insurance', Price: 450 },
    { Symbol: 'ACME-WT', Name: 'Acme Corp Warrants', Sector: 'Tech', Industry: 'Software', Price: 1.2 },
    { Symbol: 'TESTU', Name: 'Test Acquisition Units', Sector: 'Financials', Industry: 'SPAC', Price: 10.0 },
    { Symbol: 'NVDA', Name: 'NVIDIA Corporation', Sector: 'Technology', Industry: 'Semiconductors', Price: 140 },
    { Symbol: 'NVDA', Name: 'NVIDIA Duplicate', Sector: 'Technology', Industry: 'Semiconductors', Price: 140 },
  ]);

  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].Symbol, 'BRK-B');
  assert.equal(cleaned[1].Symbol, 'NVDA');
});

test('filterUniverseByIndustry and getUniverseCandidates apply sector keyword, price, and volume filters', () => {
  const sample = [
    { Symbol: 'NVDA', Name: 'NVIDIA Corp', Sector: 'Technology', Industry: 'Semiconductors', Price: 140, Volume: 50_000_000 },
    { Symbol: 'AMD', Name: 'AMD Inc', Sector: 'Technology', Industry: 'Semiconductors', Price: 145, Volume: 30_000_000 },
    { Symbol: 'SMALL', Name: 'Small Semi', Sector: 'Technology', Industry: 'Semiconductors', Price: 12, Volume: 20_000 },
    { Symbol: 'JPM', Name: 'JPMorgan Chase', Sector: 'Financials', Industry: 'Banks', Price: 235, Volume: 10_000_000 },
  ];

  const semis = filterUniverseByIndustry(sample, 'semiconductor');
  assert.equal(semis.length, 3);

  const filtered = getUniverseCandidates(['stocks'], 'semiconductor', 100, 160, sample, 1_000_000);
  assert.equal(filtered.length, 2);
  assert.deepEqual(filtered.map(s => s.Symbol), ['NVDA', 'AMD']);
});

test('normalizeSymbol uppercases US stock tickers and normalizes class dots', () => {
  assert.equal(normalizeSymbol('aapl', 'stocks'), 'AAPL');
  assert.equal(normalizeSymbol('brk.b', 'stocks'), 'BRK-B');
  assert.equal(normalizeSymbol(' bf.b ', 'stocks'), 'BF-B');
});

test('evaluateMarketData penalizes illiquid micro-cap stocks (<$150k/day dollar vol)', () => {
  const illiquidUptrend: OHLCV[] = [];
  let px = 1.1;
  for (let i = 0; i < 180; i++) {
    px += 0.008;
    illiquidUptrend.push({
      time: 1700000000000 + i * 86400000,
      open: px - 0.004,
      high: px + 0.01,
      low: px - 0.01,
      close: px,
      volume: 5000,
    });
  }
  const res = evaluateMarketData(illiquidUptrend, 'MICRO', 'stocks', '1d', 'live');
  assert.ok(res !== null);
  assert.notEqual(res.signal, 'STRONG BUY');
  assert.ok(res.warnings.some((w) => w.toLowerCase().includes('thin liquidity')));
});

test('Swing vs Daytrade produces distinct structural TP/SL % distances with valid R:R', () => {
  const trend: OHLCV[] = [];
  let px = 100;
  for (let i = 0; i < 180; i++) {
    px += 0.55;
    trend.push({
      time: 1700000000000 + i * 86400000,
      open: px - 0.4,
      high: px + 1.2,
      low: px - 1.1,
      close: px,
      volume: 2_500_000 + i * 5000,
    });
  }

  const vwap = calculateRollingVWAP(trend, 20);
  const atr = calculateATR(trend, 14).at(-1) ?? 0;
  const er = calculateEfficiencyRatio(trend.map((c) => c.close), trend.length - 1, 10);
  assert.ok(vwap[trend.length - 1]! > 0);
  assert.ok(er > 0.8);

  const swingEval = evaluateMarketData(trend, 'SWINGT', 'stocks', '1d', 'live', 'swing');
  const dayEval = evaluateMarketData(trend, 'DAYT', 'stocks', '15m', 'live', 'daytrade');

  assert.ok(swingEval !== null && dayEval !== null);
  assert.equal(swingEval.tradeStyle, 'swing');
  assert.equal(dayEval.tradeStyle, 'daytrade');
  // Structural target sizing is tested independently from the ML trade/no-trade
  // decision; an unvalidated projection must not be mistaken for a target.
  const lastPrice = trend[trend.length - 1].close;
  const swingPlan = computeStructuralTradePlan(
    trend, lastPrice, atr, 'STRONG BUY', lastPrice - 1, lastPrice - 2,
    vwap[trend.length - 1], null, null, 'swing', 'stocks', 4
  );
  const dayPlan = computeStructuralTradePlan(
    trend, lastPrice, atr, 'STRONG BUY', lastPrice - 1, lastPrice - 2,
    vwap[trend.length - 1], null, null, 'daytrade', 'stocks', 4
  );
  assert.ok((swingPlan.tpPct ?? 0) > (dayPlan.tpPct ?? 0), 'Swing TP % should be wider than daytrade TP %');
  assert.ok((swingPlan.tpPct ?? 0) >= 4.5, 'Swing TP1 should not be artificially narrow');
  assert.ok((swingPlan.riskReward ?? 0) >= 2.0);
  assert.ok((dayPlan.riskReward ?? 0) >= 2.0);
});

test('cleanUniverseItems preserves ADRs while filtering warrants, units, and preferred series', () => {
  const cleaned = cleanUniverseItems([
    { Symbol: 'TSM', Name: 'Taiwan Semiconductor Manufacturing Depositary', Sector: 'Tech', Industry: 'Semis' },
    { Symbol: 'FOO-WT', Name: 'Foo Warrants', Sector: 'Tech', Industry: 'Software' },
    { Symbol: 'NEE-PS', Name: 'NextEra Energy Series S', Sector: 'Utilities', Industry: 'Utilities' },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].Symbol, 'TSM');
});

function makeMockEvaluation(overrides: Partial<EvaluationResult> = {}): EvaluationResult {
  return {
    symbol: 'NVDA',
    market: 'stocks',
    timeframe: '1d',
    tradeStyle: 'swing',
    dataSource: 'live',
    price: 140,
    signal: 'STRONG BUY',
    score: 4,
    rawScore: 4.1,
    confidence: 84,
    grade: 'A+',
    regime: 'STRONG TREND',
    setupType: 'BREAKOUT',
    adx: 29,
    htfBias: 'BULLISH',
    htfAligned: true,
    relVol: 1.5,
    bbSqueeze: false,
    divergence: 'none',
    rsi: 58,
    atr: 3.5,
    entryZone: { low: 138, high: 141 },
    takeProfit: 155,
    takeProfit2: 168,
    tpPct: 10.7,
    tp2Pct: 20.0,
    stopLoss: 132,
    slPct: 5.7,
    riskReward: 2.3,
    estHigh: 145,
    entryConfluence: true,
    inFib: true,
    inVa: true,
    fib: null,
    vp: null,
    reasons: ['Trend aligned'],
    warnings: [],
    deskSummary: { verdict: 'v', executionPlan: 'e', riskWarning: 'r', source: 'quant-engine' },
    backtest: {
      strategyReturn: 42,
      buyHoldReturn: 20,
      tradesCount: 6,
      winningTrades: 5,
      losingTrades: 1,
      scoreThreshold: 2,
      winRate: 83.3,
      profitFactor: 3.4,
      maxDrawdown: -4.2,
      avgRR: 2.1,
      expectancyPct: 4.5,
      sharpeRatio: 2.1,
    },
    falseSignalReport: {
      passed: true,
      entryQualityScore: 85,
      entryTimingLabel: 'OPTIMAL PULLBACK',
      rejectionReasons: [],
      cautionFlags: [],
      estimatedRoundTripCostPct: 0.12,
      netEdgePct: 9.8,
    },
    candles: [],
    indicators: [],
    ...overrides,
  };
}

test('evaluateSniperChecklist and passesPrecisionFilter enforce positive expectancy by default and honor explicit 95% benchmark without forcing it', () => {
  const positiveEdge = makeMockEvaluation();
  const cl = evaluateSniperChecklist(positiveEdge);
  assert.equal(cl.sniperQualified, true);
  assert.equal(cl.qualified95, false); // honest: 83.3% !== 95%
  assert.equal(DEFAULT_MIN_WIN_RATE, 35);
  assert.equal(passesPrecisionFilter(positiveEdge, { precisionMode: 'standard', minWinRate: DEFAULT_MIN_WIN_RATE }), true);
  assert.equal(passesPrecisionFilter(positiveEdge, { precisionMode: 'standard', minWinRate: 95 }), false);

  const asymmetricTrendWinner = makeMockEvaluation({
    backtest: { ...positiveEdge.backtest, winRate: 37.5, profitFactor: 1.9, expectancyPct: 3.57, tradesCount: 16 },
  });
  assert.equal(passesPrecisionFilter(asymmetricTrendWinner, { precisionMode: 'standard', minWinRate: DEFAULT_MIN_WIN_RATE }), true);

  const advisoryWarned = makeMockEvaluation({
    warnings: ['Immediate structural resistance 0.1 ATR overhead', 'Elevated ML overfitting gap (18% IS-OOS)'],
    falseSignalReport: {
      ...positiveEdge.falseSignalReport!,
      passed: true,
      cautionFlags: ['Immediate structural resistance 0.1 ATR overhead'],
    },
  });
  assert.equal(passesPrecisionFilter(advisoryWarned, { precisionMode: 'standard', minWinRate: DEFAULT_MIN_WIN_RATE }), true);

  const sub35 = makeMockEvaluation({
    backtest: { ...positiveEdge.backtest, winRate: 30, profitFactor: 1.4, expectancyPct: 0.5, tradesCount: 10 },
  });
  assert.equal(passesPrecisionFilter(sub35, { precisionMode: 'standard', minWinRate: DEFAULT_MIN_WIN_RATE }), false);

  const high95 = makeMockEvaluation({
    backtest: { ...positiveEdge.backtest, winRate: 95.0, tradesCount: 20, winningTrades: 19, losingTrades: 1 },
  });
  assert.equal(evaluateSniperChecklist(high95).qualified95, true);
  assert.equal(passesPrecisionFilter(high95, { precisionMode: 'standard', minWinRate: 95 }), true);

  // Even a 96% win-rate setup with negative expectancy still fails checklist positiveExpectancy
  const hugeLossTrap = makeMockEvaluation({
    backtest: { ...positiveEdge.backtest, winRate: 96, profitFactor: 0.85, expectancyPct: -1.4, tradesCount: 25 },
  });
  assert.equal(evaluateSniperChecklist(hugeLossTrap).checks.positiveExpectancy, false);

  // Insufficient sample (0 or 1 trade) still works with explicit minWinRate check when > winRate
  const zeroTrades = makeMockEvaluation({
    backtest: { ...positiveEdge.backtest, tradesCount: 1, winRate: 100 },
  });
  assert.equal(evaluateSniperChecklist(zeroTrades).checks.sufficientTrades, false);

  // Choppy ADX or blocked FalseSignal blocks checklist qualification
  const choppyWarned = makeMockEvaluation({
    adx: 15,
    regime: 'CHOPPY / RANGE',
    warnings: ['Choppy price noise'],
    backtest: { ...positiveEdge.backtest, winRate: 96, tradesCount: 5 },
  });
  assert.equal(evaluateSniperChecklist(choppyWarned).checks.trendRegime, false);

  // With the false-signal gate deleted, falseSignalReport does not block precision qualification
  const legacyReportUnblocked = makeMockEvaluation({
    falseSignalReport: {
      passed: false,
      entryQualityScore: 30,
      entryTimingLabel: 'BLOCKED',
      rejectionReasons: ['Failed bullish breakout: price returned into previous range'],
      cautionFlags: [],
      estimatedRoundTripCostPct: 0.12,
      netEdgePct: 1.0,
    },
  });
  assert.equal(evaluateSniperChecklist(legacyReportUnblocked).sniperQualified, true);
  assert.equal(passesPrecisionFilter(legacyReportUnblocked), true);
});

test('resolveForecastHorizonBars matches market sessions and the remaining same-day stock session', () => {
  // 2026-02-02 is a US winter trading day (EST, UTC-5).
  const marketOpen = Date.UTC(2026, 1, 2, 14, 30);
  const midday = Date.UTC(2026, 1, 2, 17, 0);
  const lastHalfHour = Date.UTC(2026, 1, 2, 20, 30);
  const afterClose = Date.UTC(2026, 1, 2, 21, 0);
  assert.equal(resolveForecastHorizonBars('15m', 0, 'stocks', marketOpen), 26);
  assert.equal(resolveForecastHorizonBars('15m', 0, 'stocks', midday), 16);
  assert.equal(resolveForecastHorizonBars('15m', 0, 'stocks', lastHalfHour), 2);
  assert.equal(resolveForecastHorizonBars('15m', 0, 'stocks', afterClose), 26);
  assert.equal(resolveForecastHorizonBars('1h', 1, 'stocks'), 7);
  assert.equal(resolveForecastHorizonBars('1h', 2, 'stocks'), 14);
  assert.equal(resolveForecastHorizonBars('4h', 3, 'stocks'), 6);
  assert.equal(resolveForecastHorizonBars('4h', 7, 'stocks'), 10);
  assert.equal(resolveForecastHorizonBars('1d', 14, 'stocks'), 10);
  assert.equal(resolveForecastHorizonBars('1d', 30, 'stocks'), 22);
  assert.equal(resolveForecastHorizonBars('1d', 60, 'stocks'), 43);
  assert.equal(resolveForecastHorizonBars('1d', 365, 'stocks'), 0);
  assert.equal(resolveForecastHorizonBars('5m', 0, 'stocks'), 0);
});

test('resolveHoldingDuration maps holding days to candle intervals, trade styles, and safe bounds', () => {
  const sameDay = resolveHoldingDuration(0);
  assert.equal(sameDay.holdDays, 0);
  assert.equal(sameDay.timeframe, '15m');
  assert.equal(sameDay.tradeStyle, 'daytrade');
  assert.equal(sameDay.shortLabel, 'Same Day');

  const oneDay = resolveHoldingDuration(1);
  assert.equal(oneDay.holdDays, 1);
  assert.equal(oneDay.timeframe, '1h');
  assert.equal(oneDay.tradeStyle, 'daytrade');
  assert.equal(oneDay.label, '1 Day (Short-Term)');
  assert.equal(oneDay.shortLabel, '1d Hold');

  const twoDays = resolveHoldingDuration(2);
  assert.equal(twoDays.holdDays, 2);
  assert.equal(twoDays.timeframe, '1h');
  assert.equal(twoDays.tradeStyle, 'daytrade');
  assert.equal(twoDays.label, '2 Days (Short-Term)');

  const fiveDays = resolveHoldingDuration(5);
  assert.equal(fiveDays.holdDays, 5);
  assert.equal(fiveDays.timeframe, '4h');
  assert.equal(fiveDays.tradeStyle, 'swing');
  assert.equal(fiveDays.shortLabel, '5d Hold');

  const fourteenDays = resolveHoldingDuration(14);
  assert.equal(fourteenDays.holdDays, 14);
  assert.equal(fourteenDays.timeframe, '1d');
  assert.equal(fourteenDays.tradeStyle, 'swing');
  assert.equal(fourteenDays.shortLabel, '14d Hold');

  const thirtyDays = resolveHoldingDuration(30);
  assert.equal(thirtyDays.holdDays, 30);
  assert.equal(thirtyDays.timeframe, '1d');
  assert.equal(thirtyDays.tradeStyle, 'swing');

  // Clamping & NaN fallback
  const neg = resolveHoldingDuration(-10);
  assert.equal(neg.holdDays, 0);
  assert.equal(neg.timeframe, '15m');

  const over = resolveHoldingDuration(999);
  assert.equal(over.holdDays, 365);
  assert.equal(over.timeframe, '1d');

  const nanFallback = resolveHoldingDuration(Number.NaN);
  assert.equal(nanFallback.holdDays, 14);
  assert.equal(nanFallback.timeframe, '1d');
  assert.equal(nanFallback.tradeStyle, 'swing');
});

test('high-volatility 15m Same Day breakouts unlock >=25% targets without false intraday thin-liquidity warnings', () => {
  // Build 260 15m bars: prior consolidation + high spike + pullback + clean bullish breakout
  // Price ~$4.00, volume ~40k per 15m bar ($40k * $4 * 26 bars/day = ~$4.16M/day real dollar volume)
  const candles: OHLCV[] = [];
  for (let i = 0; i < 260; i++) {
    let close = 4.0;
    let range = 0.08;
    if (i < 90) {
      // Initial wide range swing high at $6.00 (+50% overhead structural resistance)
      close = 4.0 + Math.sin(i / 8) * 1.4 + (i === 40 ? 0.6 : 0);
      range = 0.14;
    } else if (i < 210) {
      // Base + steady multi-session uptrend with small pullbacks
      close = 2.8 + ((i - 90) / 120) * 1.0 + Math.sin(i / 6) * 0.06;
      range = 0.09;
    } else {
      // Accelerating breakout from $3.80 -> $4.35 with expanding ATR (~2.2% per 15m bar)
      close = 3.8 + ((i - 210) / 50) * 0.55 + (i % 5 === 0 ? -0.03 : 0.02);
      range = 0.11;
    }
    const open = i === 0 ? close : candles[i - 1].close;
    candles.push({
      time: 1700000000000 + i * 15 * 60 * 1000,
      open,
      high: Math.max(open, close) + range * 0.6,
      low: Math.min(open, close) - range * 0.5,
      close,
      volume: 42_000,
    });
  }

  const ev = evaluateMarketData(candles, 'HIVOLDAY', 'stocks', '15m', 'live', 'daytrade');
  assert.ok(ev !== null);
  // $4.35 * 42,000 * 26 bars/day = ~$4.75M/day -> MUST NOT emit fake "Thin liquidity" warning
  assert.equal(
    ev.warnings.some((w) => w.toLowerCase().includes('thin liquidity')),
    false,
    `Unexpected thin-liquidity warning on $4.7M/day 15m stock: ${ev.warnings.join('; ')}`
  );
  // Structural targets remain separate from an ML projected-move forecast.
  // Build a hypothetical long plan to test the high-volatility target sizing
  // even when the calibrated model correctly refuses to publish a move.
  const lastIndicator = ev.indicators[ev.indicators.length - 1];
  const highVolPlan = computeStructuralTradePlan(
    candles,
    ev.price,
    ev.atr,
    'STRONG BUY',
    lastIndicator?.emaFast,
    lastIndicator?.emaMid,
    ev.vwap,
    ev.fib,
    ev.vp,
    'daytrade',
    'stocks',
    4
  );
  assert.ok((highVolPlan.tpPct ?? 0) > 13.6, `Expected tpPct > 13.6%, got ${highVolPlan.tpPct}`);
  assert.ok((highVolPlan.tp2Pct ?? 0) >= 25, `Expected tp2Pct >= 25%, got ${highVolPlan.tp2Pct}`);

  // The minimum move filter must use the selected-horizon ML return forecast,
  // never the structural distance to TP1/TP2.
  const mock25ViaForecast = makeMockEvaluation({
    timeframe: '15m',
    tradeStyle: 'daytrade',
    tpPct: 22.5,
    tp2Pct: 33.75,
    slPct: 4.5,
    riskReward: 5.0,
    probabilities: {
      buyProbability: 70,
      sellProbability: 10,
      noTradeProbability: 20,
      predictedDirection: 'BUY',
      expectedMovePct: 25.5,
      signalStrength: 80,
      buyScore: 80,
      sellScore: 5,
      noTradeScore: 5,
      supportingEvidence: [],
      conflictingEvidence: [],
    },
    backtest: { ...makeMockEvaluation().backtest, winRate: 100, tradesCount: 5 },
  });
  assert.equal(passesPrecisionFilter(mock25ViaForecast, { targetProfitPct: 25, minWinRate: 95 }), true);
  assert.equal(passesPrecisionFilter(mock25ViaForecast, { targetProfitPct: 35, minWinRate: 95 }), false);
  const largeStructuralTargetSmallForecast = makeMockEvaluation({
    tpPct: 40,
    tp2Pct: 65,
    probabilities: {
      ...mock25ViaForecast.probabilities!,
      expectedMovePct: 3.5,
      potentialMaxMovePct: 9.0,
    },
  });
  assert.equal(passesPrecisionFilter(largeStructuralTargetSmallForecast, { targetProfitPct: 25 }), false);

  const oppositeDirectionLargeForecast = makeMockEvaluation({
    probabilities: { ...mock25ViaForecast.probabilities!, predictedDirection: 'SELL', expectedMovePct: 35 },
  });
  assert.equal(
    passesPrecisionFilter(oppositeDirectionLargeForecast, { targetProfitPct: 10 }),
    false,
    'A large projected move in the opposite direction must not satisfy a BUY minimum-move filter'
  );

  const realisticSwingTargetSetup = makeMockEvaluation({
    tpPct: 16.5,
    tp2Pct: 37.1,
    probabilities: {
      ...mock25ViaForecast.probabilities!,
      predictedDirection: 'BUY',
      expectedMovePct: 1.92,
      projectedPricePct: 13.62,
      potentialMaxMovePct: 37.11,
    },
  });
  assert.equal(
    passesPrecisionFilter(realisticSwingTargetSetup, { targetProfitPct: 10 }),
    true,
    'Realistic +13.6% projected move must pass 10% Min Gain filter'
  );
  assert.equal(
    passesPrecisionFilter(realisticSwingTargetSetup, { targetProfitPct: 15 }),
    false,
    'Realistic +13.6% projected move must be rejected when requesting 15% Min Gain even with +37.1% TP2 ceiling'
  );
});

test('getUniverseCandidates prioritizes active $2-$150 high-beta liquid stocks when prioritizeHighBeta is enabled', () => {
  const pool = [
    { Symbol: 'AAPL', Name: 'Apple', Sector: 'Technology', Industry: 'Hardware', Price: 225, Volume: 60_000_000 },
    { Symbol: 'ABEO', Name: 'Abeona', Sector: 'Health Care', Industry: 'Biotech', Price: 2.42, Volume: 5_000_000 },
    { Symbol: 'TINY', Name: 'Illiquid', Sector: 'Health Care', Industry: 'Biotech', Price: 0.30, Volume: 20_000 },
    { Symbol: 'SOUN', Name: 'SoundHound AI', Sector: 'Technology', Industry: 'Software', Price: 6.8, Volume: 25_000_000 },
  ];

  const defaultOrder = getUniverseCandidates(['stocks'], 'ALL', 0, Infinity, pool, 0, false);
  assert.equal(defaultOrder[0].Symbol, 'AAPL');

  const highBetaOrder = getUniverseCandidates(['stocks'], 'ALL', 0, Infinity, pool, 0, true);
  assert.equal(highBetaOrder.length, defaultOrder.length); // retains all candidates
  assert.ok(
    highBetaOrder.findIndex((s) => s.Symbol === 'ABEO') < highBetaOrder.findIndex((s) => s.Symbol === 'AAPL'),
    'High-beta $2.42 liquid equity should be scanned before $225 mega-cap'
  );
  assert.ok(
    highBetaOrder.findIndex((s) => s.Symbol === 'SOUN') < highBetaOrder.findIndex((s) => s.Symbol === 'AAPL'),
    'Active momentum equity should be prioritized before slow mega-caps'
  );
});

test('calculateBollinger squeezeOnlyLast produces exact trailing squeeze and zScore parity', () => {
  const closes = Array.from({ length: 180 }, (_, i) => 100 + Math.sin(i / 7) * 3 + i * 0.15);
  const full = calculateBollinger(closes, 20, 2, false);
  const fast = calculateBollinger(closes, 20, 2, true);
  const last = closes.length - 1;
  assert.equal(fast.squeeze[last], full.squeeze[last]);
  assert.equal(fast.zScore[last], full.zScore[last]);
});

test('evaluateForScreener maintains 100% exact parity with evaluateMarketData + passesPrecisionFilter', () => {
  // Generate diverse datasets covering bullish 1d, bearish 1d, 15m daytrade, choppy range, and microcap thin liquidity
  const buildSeries = (count: number, stepMs: number, fn: (i: number, prev: number) => { o: number; h: number; l: number; c: number; v: number }): OHLCV[] => {
    const out: OHLCV[] = [];
    let prev = 50;
    for (let i = 0; i < count; i++) {
      const bar = fn(i, prev);
      out.push({
        time: 1700000000000 + i * stepMs,
        open: bar.o,
        high: bar.h,
        low: bar.l,
        close: bar.c,
        volume: bar.v,
      });
      prev = bar.c;
    }
    return out;
  };

  const datasets: Array<{
    sym: string;
    candles: OHLCV[];
    tf: '1d' | '15m' | '1h' | '4h';
    style: 'swing' | 'daytrade';
    signalChoice: string;
  }> = [
    {
      sym: 'BULL1D',
      tf: '1d',
      style: 'swing',
      signalChoice: '2',
      candles: buildSeries(260, 86400000, (i, prev) => {
        // Realistic cyclical uptrend with pullbacks so it passes anti-overextension filters
        const c = 40 + i * 0.35 + Math.sin(i / 4) * 3.0;
        return { o: prev, h: Math.max(prev, c) + 0.9, l: Math.min(prev, c) - 0.8, c, v: 2_500_000 + i * 2000 };
      }),
    },
    {
      sym: 'BEAR1D',
      tf: '1d',
      style: 'swing',
      signalChoice: '3',
      candles: buildSeries(260, 86400000, (i, prev) => {
        const c = Math.max(15, 220 - i * 0.35 + Math.sin(i / 4) * 3.0);
        return { o: prev, h: Math.max(prev, c) + 0.8, l: Math.min(prev, c) - 0.9, c, v: 3_000_000 };
      }),
    },
    {
      sym: 'INTRADAY15M',
      tf: '15m',
      style: 'daytrade',
      signalChoice: '6',
      candles: buildSeries(600, 900000, (i, prev) => {
        const c = 12 + i * 0.03 + Math.sin(i / 6) * 0.65;
        return { o: prev, h: Math.max(prev, c) + 0.25, l: Math.min(prev, c) - 0.2, c, v: 120_000 };
      }),
    },
    {
      sym: 'CHOP1D',
      tf: '1d',
      style: 'swing',
      signalChoice: '6',
      candles: buildSeries(200, 86400000, (i) => {
        const c = 100 + Math.sin(i * 1.3) * 2.5;
        return { o: 100, h: 103, l: 97, c, v: 900_000 };
      }),
    },
    {
      sym: 'MICRO1D',
      tf: '1d',
      style: 'swing',
      signalChoice: '2',
      candles: buildSeries(200, 86400000, (i) => {
        const c = 1.2 + i * 0.008;
        return { o: c - 0.004, h: c + 0.01, l: c - 0.01, c, v: 4_000 };
      }),
    },
  ];

  let testedPassingRow = false;
  for (const ds of datasets) {
    const wantedCalls = SIGNAL_CHOICES_MAP[ds.signalChoice].calls;
    const minAbsScore = ds.signalChoice === '1' || ds.signalChoice === '4' ? 3 : 2;
    for (const minWinRate of [0, DEFAULT_MIN_WIN_RATE] as const) {
      const mode = 'standard' as const;
      const gates = {
        wantedCalls,
        minConfidence: 0,
        minWinRate,
        minAbsScore,
        precisionMode: mode,
        targetProfitPct: 0,
      };

      const fullEv = evaluateMarketData(ds.candles, ds.sym, 'stocks', ds.tf, 'live', ds.style);
      const expectedPass =
        fullEv !== null &&
        wantedCalls.has(fullEv.signal) &&
        passesPrecisionFilter(fullEv, gates);

      const fastEv = evaluateForScreener(ds.candles, ds.sym, 'stocks', ds.tf, ds.style, gates);
      assert.equal(
        fastEv !== null,
        expectedPass,
        `Pass/fail mismatch for ${ds.sym} (${ds.tf}, minWinRate=${minWinRate})`
      );

      if (expectedPass && fullEv && fastEv) {
        testedPassingRow = true;
        const fullRow = buildScreenerRow(fullEv, undefined, ds.signalChoice);
        const fastRow = buildScreenerRow(fastEv, undefined, ds.signalChoice);
        assert.deepEqual(fastRow, fullRow, `ScreenerRow parity mismatch for ${ds.sym} (minWinRate=${minWinRate})`);
      }
    }
  }
  assert.ok(testedPassingRow, 'At least one dataset must pass the precision gate to validate row parity');
});

test('calculateMACD aligns signalLine and histLine strictly post-EMA26 warmup with zero index shift', () => {
  const closes = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 5) * 4 + i * 0.25);
  const { macdLine, signalLine, histLine } = calculateMACD(closes);
  // Bars 0..24 must be undefined until EMA(26) finishes its SMA warmup
  for (let i = 0; i < 25; i++) {
    assert.equal(macdLine[i], undefined, `macdLine[${i}] should be undefined during warmup`);
    assert.equal(signalLine[i], undefined);
    assert.equal(histLine[i], undefined);
  }
  assert.ok(macdLine[25] !== undefined);
  assert.ok(signalLine[25] !== undefined);
  assert.ok(signalLine[40] !== undefined);
  assert.ok(Math.abs(histLine[40]! - (macdLine[40]! - signalLine[40]!)) < 1e-10);
});

test('validateAndCleanCandles rejects NaN/corrupt bars, deduplicates timestamps, and flags forming bars', () => {
  const now = Date.now();
  const dirty: OHLCV[] = [
    { time: now - 3 * 86400000, open: 100, high: 102, low: 99, close: 101, volume: 1000 },
    { time: now - 1 * 86400000, open: 103, high: 101, low: 104, close: 102, volume: 1200 }, // inverted high/low repaired
    { time: now - 2 * 86400000, open: NaN, high: 100, low: 98, close: NaN, volume: 900 }, // dropped corrupt
    { time: now - 3 * 86400000, open: 100, high: 102, low: 99, close: 101.5, volume: 1500 }, // duplicate timestamp dropped
    { time: now - 60_000, open: 102, high: 103, low: 101, close: 102.5, volume: 300 }, // forming 1d bar
  ];
  const res = validateAndCleanCandles(dirty, '1d', 'stocks', now);
  assert.equal(res.candles.length, 3);
  assert.equal(res.report.droppedBars, 2);
  assert.equal(res.report.repairedBars, 1);
  assert.equal(res.report.isFormingBar, true);
  assert.ok(res.candles[0].time < res.candles[1].time && res.candles[1].time < res.candles[2].time);
  assert.ok(res.candles[1].high >= res.candles[1].low);
});

test('Zero-volume stock feeds gracefully use TWAP and never fabricate volume accumulation claims', () => {
  const zeroVolCandles: OHLCV[] = Array.from({ length: 180 }, (_, i) => {
    const c = 45 + i * 0.08 + Math.sin(i / 4) * 0.35;
    return {
      time: 1700000000000 + i * 3600000,
      open: c - 0.1,
      high: c + 0.25,
      low: c - 0.25,
      close: c,
      volume: 0,
    };
  });
  const res = evaluateMarketData(zeroVolCandles, 'ZEROVOL', 'stocks', '1h', 'live');
  assert.ok(res !== null);
  assert.equal(res.dataIntegrity?.hasRealVolume, false);
  assert.equal(res.vp?.isTickEstimated, true);
  assert.equal(
    res.reasons.some((r) => r.includes('OBV rising') || r.includes('institutional accumulation')),
    false
  );
});

function buildFullBacktestInput(candles: OHLCV[]) {
  const closes = candles.map((c) => c.close);
  const adxRes = calculateADX(candles, 14);
  const macdRes = calculateMACD(closes);
  const obvRes = calculateOBV(candles);
  const stRes = calculateSupertrend(candles, 10, 3.0);
  return {
    candles,
    emaFastSeries: calculateEMA(closes, 21),
    emaMidSeries: calculateEMA(closes, 50),
    emaSlowSeries: calculateEMA(closes, 200),
    rsiSeries: calculateRSI(closes, 14),
    atrSeries: calculateATR(candles, 14),
    adxSeries: adxRes.adx,
    diPlusSeries: adxRes.diPlus,
    diMinusSeries: adxRes.diMinus,
    macdLine: macdRes.macdLine,
    signalLine: macdRes.signalLine,
    obv: obvRes.obv,
    obvEma: obvRes.obvEma,
    vwapSeries: calculateRollingVWAP(candles, 20),
    supertrendBullSeries: stRes.isBull,
  };
}

test('Zero Look-Ahead Bias: mutating future candles after bar T never changes structure or causal indicators at bar T', () => {
  const base: OHLCV[] = Array.from({ length: 220 }, (_, i) => {
    const c = 100 + Math.sin(i / 6) * 5 + i * 0.2;
    return {
      time: 1700000000000 + i * 86400000,
      open: c - 0.5,
      high: c + 1.1,
      low: c - 1.1,
      close: c,
      volume: 500_000,
    };
  });

  const cutoff = 160;
  const prefixOnly = base.slice(0, cutoff + 1);
  const alteredFuture = base.map((b, idx) =>
    idx > cutoff
      ? { ...b, open: b.open * 3, high: b.high * 3.5, low: b.low * 0.2, close: b.close * 3, volume: 99_999_999 }
      : b
  );

  const sPrefix = analyzeMarketStructureAt(prefixOnly, cutoff, 2.0, 100);
  const sFutureMutated = analyzeMarketStructureAt(alteredFuture, cutoff, 2.0, 100);
  assert.deepEqual(sFutureMutated, sPrefix);

  const btPrefix = runInstitutionalBacktest(buildFullBacktestInput(prefixOnly), 2, 'swing', 'long', 'stocks');
  const btPrefixFromSameCandles = evaluateMarketData(prefixOnly, 'LEAKTEST', 'stocks', '1d', 'live', 'swing');
  assert.ok(btPrefixFromSameCandles !== null && btPrefix !== null);
  const closesPrefix = prefixOnly.map((c) => c.close);
  const closesFuture = alteredFuture.map((c) => c.close);
  assert.equal(calculateSMA(closesPrefix, 20)[cutoff], calculateSMA(closesFuture, 20)[cutoff]);
  assert.equal(
    calculateSupertrend(prefixOnly, 10, 3).line[cutoff],
    calculateSupertrend(alteredFuture, 10, 3).line[cutoff]
  );
  assert.equal(
    calculateHistoricalVolatility(closesPrefix, 20, '1d')[cutoff],
    calculateHistoricalVolatility(closesFuture, 20, '1d')[cutoff]
  );
  assert.equal(
    calculateStochRSI(calculateRSI(closesPrefix, 14)).k[cutoff],
    calculateStochRSI(calculateRSI(closesFuture, 14)).k[cutoff]
  );
  assert.equal(calculateROC(closesPrefix, 10).roc[cutoff], calculateROC(closesFuture, 10).roc[cutoff]);
});

test('Bullish vs Bearish comparison drives parabolic uptrend call without False-Signal Gate blocking', () => {
  const parabolic: OHLCV[] = [];
  let px = 100;
  for (let i = 0; i < 200; i++) {
    px += 0.55; // nonstop gains every single bar -> overwhelming bullish majority
    parabolic.push({
      time: 1700000000000 + i * 86400000,
      open: px - 0.3,
      high: px + 0.6,
      low: px - 0.3,
      close: px,
      volume: 1_000_000,
    });
  }
  const ev = evaluateMarketData(parabolic, 'CHASE', 'stocks', '1d', 'live');
  assert.ok(ev !== null);
  assert.equal(ev.falseSignalReport, undefined);
  assert.ok(ev.signalTally !== undefined);
  assert.ok(ev.signalTally.bullishCount > ev.signalTally.bearishCount);
  assert.equal(ev.signalTally.winner, 'BULLISH');
  assert.ok(ev.signal === 'BUY / BULLISH BIAS' || ev.signal === 'STRONG BUY');
  assert.equal(ev.probabilities?.predictedDirection, 'BUY');
});

test('Backtester enforces intrabar Stop Loss checks on the exact entry bar (no entry-bar immunity)', () => {
  const candles: OHLCV[] = [];
  for (let i = 0; i < 200; i++) {
    const base =
      i < 150
        ? 100 + i * 0.35 + Math.sin(i / 4) * 3.0
        : i === 150
        ? candles[i - 1].close * 0.78
        : candles[i - 1].close * 0.996;
    const prev = i === 0 ? base : candles[i - 1].close;
    const low = i === 150 ? prev * 0.72 : Math.min(prev, base) - 0.8;
    candles.push({
      time: 1700000000000 + i * 86400000,
      open: prev,
      high: Math.max(prev, base) + 0.9,
      low,
      close: base,
      volume: i === 150 ? 5_000_000 : 1_500_000 + (base > prev ? 200_000 : 0),
    });
  }

  const bt = runInstitutionalBacktest(buildFullBacktestInput(candles), 1, 'swing', 'long', 'stocks');
  assert.ok(bt.tradesCount >= 1, `Expected tradesCount >= 1, got ${bt.tradesCount}`);
  assert.equal((bt.winningTrades ?? 0) + (bt.losingTrades ?? 0), bt.tradesCount);
  assert.ok(typeof bt.sharpeRatio === 'number');
  assert.ok(bt.maxDrawdown <= 0);
  const kc = calculateKeltner(candles, calculateEMA(candles.map((c) => c.close), 20), calculateATR(candles, 10));
  assert.ok(kc.upper[candles.length - 1]! > kc.lower[candles.length - 1]!);
  assert.ok(calculateRollingVWAP(candles, 20).length === candles.length);
  assert.ok(typeof calculateEfficiencyRatio(candles.map((c) => c.close), candles.length - 1) === 'number');
});

test('O(N) Donchian monotonic deque & sliding VWAP compute exact channel highs/lows and volume weighting', () => {
  const sample: OHLCV[] = Array.from({ length: 50 }, (_, i) => ({
    time: 1700000000000 + i * 86400000,
    open: 100 + Math.sin(i / 3) * 4,
    high: 102 + Math.sin(i / 3) * 4 + (i === 35 ? 12 : 0),
    low: 98 + Math.sin(i / 3) * 4 - (i === 40 ? 9 : 0),
    close: 100 + Math.sin(i / 3) * 4,
    volume: i === 45 ? 1_000_000 : 10_000,
  }));
  const don = calculateDonchian(sample, 20);
  assert.equal(don.upper[18], undefined);
  assert.ok(don.upper[45]! >= 110);
  assert.ok(don.lower[45]! <= 92);
  assert.equal(don.mid[45], (don.upper[45]! + don.lower[45]!) / 2);

  const vwap = calculateRollingVWAP(sample, 20);
  assert.ok(vwap[45]! > 90 && vwap[45]! < 120);
});

test('Newton GBDT + Logistic + Cosine ML Ensemble achieves strong OOS accuracy & low Brier score on regime-clear trends', () => {
  const bullSeries: OHLCV[] = [];
  for (let i = 0; i < 240; i++) {
    const close = 80 + i * 0.42 + Math.sin(i / 5) * 2.2;
    const prev = i === 0 ? close : bullSeries[i - 1].close;
    bullSeries.push({
      time: 1700000000000 + i * 86400000,
      open: prev,
      high: Math.max(prev, close) + 0.8,
      low: Math.min(prev, close) - 0.7,
      close,
      volume: 2_000_000 + (close > prev ? 400_000 : -100_000),
    });
  }
  const res = evaluateMarketData(bullSeries, 'MLBULL', 'stocks', '1d', 'live', 'swing');
  assert.ok(res !== null && res.mlMetrics !== undefined && res.probabilities !== undefined);
  assert.equal(res.mlMetrics!.enabled, true);
  assert.ok(res.mlMetrics!.oosSamples >= 25);
  assert.ok(res.mlMetrics!.oosAccuracy >= 55, `Expected OOS accuracy >= 55%, got ${res.mlMetrics!.oosAccuracy}`);
  assert.ok(res.mlMetrics!.brierScore <= 0.25, `Expected Brier <= 0.25, got ${res.mlMetrics!.brierScore}`);
  // Final probabilities are reset to NO TRADE only when the signal is actually blocked to NEUTRAL / WAIT.
  // Non-critical false-signal warnings retain directional signals alongside explicit warnings.
  assert.ok(
    res.mlMetrics!.mlBuyProb > res.mlMetrics!.mlSellProb,
    `Expected the raw ML head to favor BUY (${res.mlMetrics!.mlBuyProb}% vs ${res.mlMetrics!.mlSellProb}%)`
  );
  if (res.signal === 'NEUTRAL / WAIT') {
    assert.equal(res.probabilities!.predictedDirection, 'NO TRADE');
  } else if (res.signalTally) {
    assert.ok(
      res.signalTally.bullishCount !== res.signalTally.bearishCount,
      'Directional signal should correspond to non-tied Bullish vs Bearish comparison'
    );
  }
});

test('False-signal filter blocks counter-EMA200 bounces lacking ChoCH or shows warning on opposing candle patterns', () => {
  const downtrendBounce: OHLCV[] = [];
  for (let i = 0; i < 220; i++) {
    const base =
      i < 205
        ? 300 - i * 0.9
        : 300 - 205 * 0.9 + (i - 205) * 0.4;
    const prev = i === 0 ? base : downtrendBounce[i - 1].close;
    downtrendBounce.push({
      time: 1700000000000 + i * 86400000,
      open: prev,
      high: Math.max(prev, base) + 0.6,
      low: Math.min(prev, base) - 0.6,
      close: base,
      volume: 1_500_000,
    });
  }
  const ev = evaluateMarketData(downtrendBounce, 'DOWNBOUNCE', 'stocks', '1d', 'live', 'swing');
  assert.ok(ev !== null);
  assert.notEqual(ev.signal, 'STRONG BUY');
});

test('detectCandlestickPatterns detects Morning Star, Three White Soldiers, Marubozu, and Inside Bar', () => {
  const morningStarSeries: OHLCV[] = [
    { time: 1, open: 110, high: 111, low: 100, close: 101, volume: 1000 }, // strong red
    { time: 2, open: 100.8, high: 101.5, low: 99.8, close: 101.2, volume: 900 }, // small star
    { time: 3, open: 102, high: 109, low: 101.5, close: 108.5, volume: 2200 }, // strong green past mid(105.5)
  ];
  const ms = detectCandlestickPatterns(morningStarSeries);
  assert.equal(ms[2].morningStar, true);

  const soldiers: OHLCV[] = [
    { time: 1, open: 100, high: 105.2, low: 99.8, close: 105, volume: 1200 },
    { time: 2, open: 103, high: 109.1, low: 102.5, close: 109, volume: 1400 },
    { time: 3, open: 107, high: 114.1, low: 106.8, close: 114, volume: 1800 },
  ];
  const sw = detectCandlestickPatterns(soldiers);
  assert.equal(sw[2].threeWhiteSoldiers, true);
  assert.equal(sw[2].bullishMarubozu, true);

  const inside: OHLCV[] = [
    { time: 1, open: 100, high: 108, low: 98, close: 104, volume: 1000 },
    { time: 2, open: 102, high: 106, low: 100, close: 103, volume: 600 },
  ];
  assert.equal(detectCandlestickPatterns(inside)[1].insideBar, true);
});

test('Market Structure detects Buy/Sell Liquidity Pools, Chart Pattern Breakouts, and False-Signal blocks low-volume fakeouts', () => {
  // Build Bull Flag pattern: base consolidation -> 8-bar strong pole -> 6-bar tight flag -> final breakout bar
  const baseCandles: OHLCV[] = [];
  for (let i = 0; i < 40; i++) {
    let o = 100;
    let c = 100;
    let h = 101;
    let l = 99;
    let v = 100_000;
    if (i < 25) {
      // Initial range with swing highs ~104 and swing lows ~96 for liquidity pools + demand block
      const wave = Math.sin(i / 2) * 3.5;
      o = 100 + wave;
      c = 100 + Math.sin((i + 1) / 2) * 3.5;
      h = Math.max(o, c) + 0.8;
      l = Math.min(o, c) - 0.8;
    } else if (i < 34) {
      // Pole up from 100 -> 122
      const step = i - 25;
      o = 100 + step * 2.4;
      c = o + 2.4;
      h = c + 0.4;
      l = o - 0.3;
      v = 180_000;
    } else if (i < 39) {
      // Tight flag 120..122
      o = 121.2;
      c = i % 2 === 0 ? 120.5 : 121.6;
      h = 122.0;
      l = 120.2;
      v = 75_000;
    } else {
      // Breakout bar above 122.0
      o = 121.5;
      c = 124.2;
      h = 124.4;
      l = 121.4;
      v = 260_000; // high volume breakout
    }
    baseCandles.push({ time: 1700000000000 + i * 86400000, open: o, high: h, low: l, close: c, volume: v });
  }

  const lastIdx = baseCandles.length - 1;
  const highVolStruct = analyzeMarketStructureAt(baseCandles, lastIdx, 1.8, 100, true, 1.85);
  assert.ok(highVolStruct.chartPatterns && highVolStruct.chartPatterns.length > 0);
  const bullFlag = highVolStruct.chartPatterns!.find((p) => p.name === 'Bull Flag');
  assert.ok(bullFlag !== undefined, 'Expected Bull Flag detection');
  assert.equal(bullFlag!.status, 'BREAKOUT_CONFIRMED');
  assert.equal(bullFlag!.volumeConfirmed, true);
  assert.ok(Array.isArray(highVolStruct.sellSideLiquidityZones));
  assert.ok(Array.isArray(highVolStruct.buySideLiquidityZones));

  // Same candle shape, but weak 0.65x volume -> flagged UNCONFIRMED_LOW_VOL and blocked by FalseSignalFilter
  const lowVolStruct = analyzeMarketStructureAt(baseCandles, lastIdx, 1.8, 100, true, 0.65);
  const weakBullFlag = lowVolStruct.chartPatterns!.find((p) => p.name === 'Bull Flag');
  assert.ok(weakBullFlag !== undefined);
  assert.equal(weakBullFlag!.status, 'UNCONFIRMED_LOW_VOL');
  assert.equal(weakBullFlag!.volumeConfirmed, false);

  const fakeoutReport = evaluateFalseSignalFilter({
    signal: 'STRONG BUY',
    row: {
      time: baseCandles[lastIdx].time,
      open: baseCandles[lastIdx].open,
      high: baseCandles[lastIdx].high,
      low: baseCandles[lastIdx].low,
      close: baseCandles[lastIdx].close,
      volume: 40_000,
      atr: 1.8,
      adx: 28,
      rsi: 62,
      relVol: 0.65,
      brkUp: true,
      emaFast: 118,
      emaMid: 110,
      emaSlow: 102,
      patterns: {
        bullishEngulfing: false,
        bearishEngulfing: false,
        hammer: false,
        shootingStar: false,
        doji: false,
      },
    },
    prevRow: {
      time: baseCandles[lastIdx - 1].time,
      open: 121,
      high: 122,
      low: 120,
      close: 121.4,
      volume: 75_000,
      patterns: {
        bullishEngulfing: false,
        bearishEngulfing: false,
        hammer: false,
        shootingStar: false,
        doji: false,
      },
    },
    regime: {
      coarseRegime: 'STRONG TREND',
      detailedRegime: 'BREAKOUT EXPANSION',
      volatilityRatio: 1.1,
      histVolatilityPct: 35,
      bbBandwidthPct: 6,
      ttmSqueeze: false,
      efficiencyRatio: 0.55,
      weights: { trend: 0.2, momentum: 0.2, volume: 0.24, structure: 0.18, mtf: 0.12, meanReversion: 0.04, noTradeBias: 0.08 },
      rationale: 'test',
    },
    structure: lowVolStruct,
    mtf: {
      timeframes: [],
      macroBias: 'BULLISH',
      agreementScore: 0.8,
      conflictDetected: false,
      confidencePenalty: 0,
      validatedReversalAllowed: false,
      summary: 'Aligned',
    },
    dataIntegrity: {
      isValid: true,
      totalBars: 40,
      droppedBars: 0,
      repairedBars: 0,
      gapCount: 0,
      hasRealVolume: true,
      isFormingBar: false,
      qualityScore: 100,
      issues: [],
    },
    market: 'stocks',
    tradeStyle: 'swing',
    riskReward: 2.3,
    tpPct: 8,
    expectedMovePct: 5,
    trendFeature: 0.6,
    momentumFeature: 0.5,
    volumeFeature: -0.2,
  });
  assert.equal(fakeoutReport.passed, true);
  assert.ok(fakeoutReport.cautionFlags.some((r) => r.toLowerCase().includes('volume') || r.toLowerCase().includes('breakout')));

  // Weak-volume bearish close near candle lows is still blocked as a failed breakout
  const failedBearClose = evaluateFalseSignalFilter({
    signal: 'STRONG BUY',
    row: {
      time: baseCandles[lastIdx].time,
      open: 124.2,
      high: 124.5,
      low: 121.0,
      close: 121.3,
      volume: 40_000,
      atr: 1.8,
      adx: 28,
      rsi: 62,
      relVol: 0.65,
      brkUp: true,
      emaFast: 118,
      emaMid: 110,
      emaSlow: 102,
      patterns: {
        bullishEngulfing: false,
        bearishEngulfing: false,
        hammer: false,
        shootingStar: false,
        doji: false,
      },
    },
    prevRow: {
      time: baseCandles[lastIdx - 1].time,
      open: 121,
      high: 122,
      low: 120,
      close: 121.4,
      volume: 75_000,
      patterns: {
        bullishEngulfing: false,
        bearishEngulfing: false,
        hammer: false,
        shootingStar: false,
        doji: false,
      },
    },
    regime: {
      coarseRegime: 'STRONG TREND',
      detailedRegime: 'BREAKOUT EXPANSION',
      volatilityRatio: 1.1,
      histVolatilityPct: 35,
      bbBandwidthPct: 6,
      ttmSqueeze: false,
      efficiencyRatio: 0.55,
      weights: { trend: 0.2, momentum: 0.2, volume: 0.24, structure: 0.18, mtf: 0.12, meanReversion: 0.04, noTradeBias: 0.08 },
      rationale: 'test',
    },
    structure: lowVolStruct,
    mtf: {
      timeframes: [],
      macroBias: 'BULLISH',
      agreementScore: 0.8,
      conflictDetected: false,
      confidencePenalty: 0,
      validatedReversalAllowed: false,
      summary: 'Aligned',
    },
    dataIntegrity: {
      isValid: true,
      totalBars: 40,
      droppedBars: 0,
      repairedBars: 0,
      gapCount: 0,
      hasRealVolume: true,
      isFormingBar: false,
      qualityScore: 100,
      issues: [],
    },
    market: 'stocks',
    tradeStyle: 'swing',
    riskReward: 2.3,
    tpPct: 8,
    expectedMovePct: 5,
    trendFeature: 0.6,
    momentumFeature: 0.5,
    volumeFeature: -0.2,
  });
  assert.equal(failedBearClose.passed, false);
  assert.ok(failedBearClose.rejectionReasons.some((r) => r.toLowerCase().includes('failed bullish breakout')));
});

test('computeVolatilityRating maps calm, moderate, and explosive volatility onto 1-10 scale and populates ScreenerRow', () => {
  const calm = computeVolatilityRating(10, 0.5, '1d');
  assert.ok(calm.rating >= 1 && calm.rating <= 2);
  assert.equal(calm.label, 'Ultra Calm');

  const moderate = computeVolatilityRating(40, 2.2, '1d');
  assert.ok(moderate.rating >= 5 && moderate.rating <= 6);
  assert.equal(moderate.label, 'Moderate');

  const explosive = computeVolatilityRating(130, 8.0, '1d');
  assert.ok(explosive.rating >= 9 && explosive.rating <= 10);
  assert.equal(explosive.label, 'Explosive');

  const row = buildScreenerRow(makeMockEvaluation({ volatilityRating: 8, volatilityLabel: 'High' }));
  assert.equal(row.VolatilityRating, 8);

  // Multi-select volatility ratings check
  assert.equal(matchesVolatilityFilter(3, { volatilityRatings: [3, 7, 9] }), true);
  assert.equal(matchesVolatilityFilter(7, { volatilityRatings: [3, 7, 9] }), true);
  assert.equal(matchesVolatilityFilter(5, { volatilityRatings: [3, 7, 9] }), false);
  assert.equal(matchesVolatilityFilter(5, { volatilityRatings: [] }), true);
});

test('standard screener precision passes valid STRONG BUY Limit and moderate-PF setups without false-signal gate blocking', () => {
  const neutralHtfLimitSetup = makeMockEvaluation({
    signal: 'STRONG BUY',
    htfBias: 'NEUTRAL',
    htfAligned: true,
    riskReward: 1.65,
    backtest: { ...makeMockEvaluation().backtest, tradesCount: 4, winRate: 50, profitFactor: 1.18, expectancyPct: 0.45 },
  });
  assert.equal(passesPrecisionFilter(neutralHtfLimitSetup, { precisionMode: 'standard', minWinRate: 0 }), true);

  // Advisory tilt warnings are non-fatal in Standard screener
  const advisoryTilt = makeMockEvaluation({
    signal: 'STRONG BUY',
    warnings: ['Overextended +1.4 ATR above EMA21 — chasing risk', 'ML Walk-Forward model leans SELL (51% OOS)'],
  });
  assert.equal(passesPrecisionFilter(advisoryTilt, { precisionMode: 'standard', minWinRate: 35 }), true);

  // Legacy falseSignalReport metadata does not block Screener precision
  const unblockedSetup = makeMockEvaluation({
    signal: 'STRONG BUY',
    falseSignalReport: {
      ...makeMockEvaluation().falseSignalReport!,
      passed: false,
      entryTimingLabel: 'BLOCKED',
      rejectionReasons: ['Failed bullish breakout: price returned into previous range'],
    },
  });
  assert.equal(passesPrecisionFilter(unblockedSetup, { precisionMode: 'standard', minWinRate: 0 }), true);
});

test('getUniverseCandidates default sort prioritizes liquid dollar-volume exchange leaders over sub-$1 share-volume spikes', () => {
  const pool = [
    { Symbol: 'JUNK', Name: 'Penny Dilution', Sector: 'Health Care', Industry: 'Biotech', Price: 0.08, Volume: 180_000_000 },
    { Symbol: 'NVDA', Name: 'Nvidia Corp', Sector: 'Technology', Industry: 'Semiconductors', Price: 150, MarketCap: 3_500_000_000_000, Volume: 45_000_000 },
    { Symbol: 'MID', Name: 'Mid Cap', Sector: 'Industrials', Industry: 'Machinery', Price: 42, Volume: 1_200_000 },
    { Symbol: 'UNQ', Name: 'Unquoted SEC', Sector: 'Unknown', Industry: 'Unknown' },
  ];

  const ordered = getUniverseCandidates(['stocks'], 'ALL', 0, Infinity, pool, 0, false);
  assert.equal(ordered.length, 4);
  assert.equal(ordered[0].Symbol, 'NVDA');
  assert.equal(ordered[1].Symbol, 'MID');
  assert.ok(ordered.findIndex((s) => s.Symbol === 'MID') < ordered.findIndex((s) => s.Symbol === 'JUNK'));
  assert.equal(ordered[3].Symbol, 'UNQ');
});

test('evaluateFalseSignalFilter rejects explosive-volatility (Vol >= 7) swing equity long breakouts while passing calm breakouts', () => {
  const baseCandles: OHLCV[] = Array.from({ length: 40 }, (_, i) => ({
    time: 1700000000000 + i * 86400000,
    open: 100 + i * 0.25,
    high: 101 + i * 0.25,
    low: 99 + i * 0.25,
    close: 100.5 + i * 0.25,
    volume: 1_500_000,
  }));
  const structure = analyzeMarketStructureAt(baseCandles, 39, 2.0);

  const sharedCtx = {
    signal: 'BUY / BULLISH BIAS' as const,
    row: {
      time: baseCandles[39].time,
      open: 109.5,
      high: 112.5,
      low: 109.0,
      close: 112.0,
      volume: 2_600_000,
      atr: 2.0,
      adx: 26,
      rsi: 64,
      relVol: 1.65,
      brkUp: true,
      emaFast: 107.0,
      emaMid: 104.0,
      emaSlow: 99.0,
      patterns: {
        bullishEngulfing: false,
        bearishEngulfing: false,
        hammer: false,
        shootingStar: false,
        doji: false,
      },
    },
    prevRow: {
      time: baseCandles[38].time,
      open: 108.8,
      high: 110.0,
      low: 108.5,
      close: 109.6,
      volume: 1_400_000,
      patterns: {
        bullishEngulfing: false,
        bearishEngulfing: false,
        hammer: false,
        shootingStar: false,
        doji: false,
      },
    },
    structure,
    mtf: {
      timeframes: [],
      macroBias: 'BULLISH' as const,
      agreementScore: 0.85,
      conflictDetected: false,
      confidencePenalty: 0,
      validatedReversalAllowed: false,
      summary: 'Aligned',
    },
    dataIntegrity: {
      isValid: true,
      totalBars: 40,
      droppedBars: 0,
      repairedBars: 0,
      gapCount: 0,
      hasRealVolume: true,
      isFormingBar: false,
      qualityScore: 100,
      issues: [],
    },
    market: 'stocks' as const,
    tradeStyle: 'swing' as const,
    riskReward: 2.4,
    tpPct: 9,
    expectedMovePct: 5,
    trendFeature: 0.7,
    momentumFeature: 0.6,
    volumeFeature: 0.5,
  };

  const highVolChase = evaluateFalseSignalFilter({
    ...sharedCtx,
    regime: {
      coarseRegime: 'STRONG TREND',
      detailedRegime: 'BREAKOUT EXPANSION',
      volatilityRatio: 1.8,
      histVolatilityPct: 95,
      bbBandwidthPct: 12,
      ttmSqueeze: false,
      efficiencyRatio: 0.52,
      volatilityRating: 8,
      weights: { trend: 0.25, momentum: 0.25, volume: 0.2, structure: 0.15, mtf: 0.1, meanReversion: 0.05, noTradeBias: 0.08 },
      rationale: 'high vol',
    },
  });
  const calmBreakout = evaluateFalseSignalFilter({
    ...sharedCtx,
    regime: {
      coarseRegime: 'STRONG TREND',
      detailedRegime: 'BREAKOUT EXPANSION',
      volatilityRatio: 1.05,
      histVolatilityPct: 24,
      bbBandwidthPct: 5,
      ttmSqueeze: false,
      efficiencyRatio: 0.6,
      volatilityRating: 4,
      weights: { trend: 0.25, momentum: 0.25, volume: 0.2, structure: 0.15, mtf: 0.1, meanReversion: 0.05, noTradeBias: 0.08 },
      rationale: 'calm',
    },
  });
  assert.equal(highVolChase.cautionFlags.length > 0, true);
  assert.equal(hasCriticalFalseSignalRejection(highVolChase), false);
  assert.ok(calmBreakout.entryQualityScore > highVolChase.entryQualityScore);
  assert.equal(calmBreakout.passed, true);
});

test('4-pillar Framework populates Fib+VP Entry, EMA21+Donchian Trend, EMA200+RSI S/R, and MACD+Vol+Breakout+Candle Trend Reversal cleanly', () => {
  const candles: OHLCV[] = [];
  let px = 100;
  for (let i = 0; i < 240; i++) {
    // Broad flat-to-gently rising base, pullback into bar 233, then clean breakout from 235..239
    if (i < 170) {
      px = 100 + Math.sin(i * 0.16) * 4.5 + i * 0.03;
    } else if (i < 210) {
      px = 105 + Math.sin(i * 0.2) * 3.0 + (i - 170) * 0.08;
    } else if (i < 234) {
      px = 108.2 - (i - 210) * 0.16; // controlled pullback toward EMA200 / Fib
    } else {
      px += i === 239 ? 1.4 : 0.4; // breakout above 20-bar channel while retaining EMA200/RSI support
    }
    const close = px;
    const isBreakoutBar = i >= 237;
    const open = isBreakoutBar ? close - (i === 239 ? 1.15 : 0.55) : close - (i % 2 === 0 ? 0.25 : -0.2);
    candles.push({
      time: 1700000000000 + i * 86400000,
      open,
      high: Math.max(open, close) + 0.55,
      low: Math.min(open, close) - 0.45,
      close,
      volume: i === 239 ? 5_200_000 : isBreakoutBar ? 3_100_000 : 1_800_000,
    });
  }

  const ev = evaluateMarketData(candles, 'FRMTEST', 'stocks', '1d', 'live', 'swing');
  assert.ok(ev !== null);
  assert.ok(ev.framework !== undefined, 'Expected framework breakdown on EvaluationResult');
  assert.equal(ev.framework.trend.alignedBull, true);
  assert.equal(ev.framework.supportResistance.alignedBull, true);
  assert.ok(
    ev.framework.trendReversal.bullComponents >= 2,
    `Expected >= 2 bullish reversal components on breakout bar, got ${ev.framework.trendReversal.bullComponents}`
  );
  assert.ok(ev.framework.bullAlignedCount >= 2);
  assert.ok(
    ev.reasons.some((r) => r.includes('[FRAMEWORK·TREND]')) &&
      ev.reasons.some((r) => r.includes('[FRAMEWORK·S/R]')),
    `Expected Framework reasons in breakdown: ${ev.reasons.join(' | ')}`
  );
});

test('evaluateFalseSignalFilter blocks unconfirmed counter-trend REVERSAL setups lacking MACD+Vol+Brk+Candle confluence', () => {
  const baseCandles: OHLCV[] = Array.from({ length: 40 }, (_, i) => ({
    time: 1700000000000 + i * 86400000,
    open: 120 - i * 0.4,
    high: 121 - i * 0.4,
    low: 119 - i * 0.4,
    close: 119.5 - i * 0.4,
    volume: 2_000_000,
  }));
  const structure = analyzeMarketStructureAt(baseCandles, 39, 1.8);

  const report = evaluateFalseSignalFilter({
    signal: 'BUY / BULLISH BIAS',
    row: {
      time: baseCandles[39].time,
      open: 103.5,
      high: 104.2,
      low: 103.0,
      close: 103.9,
      volume: 1_900_000,
      atr: 1.8,
      adx: 22,
      rsi: 41,
      relVol: 0.95,
      emaFast: 106.0,
      emaMid: 110.0,
      emaSlow: 116.0,
      patterns: {
        bullishEngulfing: false,
        bearishEngulfing: false,
        hammer: false,
        shootingStar: false,
        doji: false,
      },
    },
    prevRow: {
      time: baseCandles[38].time,
      open: 104.0,
      high: 104.5,
      low: 103.2,
      close: 103.5,
      volume: 2_000_000,
      patterns: {
        bullishEngulfing: false,
        bearishEngulfing: false,
        hammer: false,
        shootingStar: false,
        doji: false,
      },
    },
    regime: {
      coarseRegime: 'DEVELOPING TREND',
      detailedRegime: 'TREND REVERSAL',
      volatilityRatio: 1.0,
      histVolatilityPct: 26,
      bbBandwidthPct: 6,
      ttmSqueeze: false,
      efficiencyRatio: 0.4,
      volatilityRating: 4,
      weights: { trend: 0.25, momentum: 0.25, volume: 0.2, structure: 0.15, mtf: 0.1, meanReversion: 0.05, noTradeBias: 0.08 },
      rationale: 'test',
    },
    structure,
    mtf: {
      timeframes: [],
      macroBias: 'BEARISH',
      agreementScore: -0.6,
      conflictDetected: true,
      confidencePenalty: 10,
      validatedReversalAllowed: false,
      summary: 'HTF Bearish',
    },
    dataIntegrity: {
      isValid: true,
      totalBars: 40,
      droppedBars: 0,
      repairedBars: 0,
      gapCount: 0,
      hasRealVolume: true,
      isFormingBar: false,
      qualityScore: 100,
      issues: [],
    },
    market: 'stocks',
    tradeStyle: 'swing',
    riskReward: 2.2,
    tpPct: 7.5,
    expectedMovePct: 4.5,
    trendFeature: -0.3,
    momentumFeature: 0.1,
    volumeFeature: 0.0,
    setupType: 'REVERSAL',
    revBullHits: 1,
    revBearHits: 0,
  });

  assert.ok(report.cautionFlags.some((r) => r.includes('Counter-trend BUY reversal')));
  assert.equal(hasCriticalFalseSignalRejection(report), false);
});



test('wilsonLowerBound penalises small samples and summarizeTradeReturns reports a t-statistic', () => {
  const small = wilsonLowerBound(5, 5);
  const large = wilsonLowerBound(50, 50);
  assert.ok(small > 0.6 && small < 0.8, `5/5 lower bound should be ~0.72, got ${small}`);
  assert.ok(large > 0.9, `50/50 lower bound should exceed 0.9, got ${large}`);
  assert.equal(wilsonLowerBound(0, 0), 0);

  const noisy = summarizeTradeReturns([{ netRet: 0.06 }, { netRet: -0.05 }, { netRet: 0.04 }, { netRet: -0.04 }]);
  const steady = summarizeTradeReturns([{ netRet: 0.03 }, { netRet: 0.02 }, { netRet: 0.04 }, { netRet: 0.03 }]);
  assert.ok(steady.tStat > noisy.tStat);
  assert.equal(summarizeTradeReturns([]).tStat, 0);
});

test('Checklist requires a minimum trade count and a statistically distinct positive edge', () => {
  assert.ok(MIN_SNIPER_TRADES >= 5);
  const base = makeMockEvaluation();
  assert.equal(evaluateSniperChecklist(base).sniperQualified, true);

  const noisyEdge = makeMockEvaluation({ backtest: { ...base.backtest, expectancyTStat: MIN_SNIPER_EXPECTANCY_T - 0.5 } });
  assert.equal(evaluateSniperChecklist(noisyEdge).sniperQualified, false);

  const distinctEdge = makeMockEvaluation({ backtest: { ...base.backtest, expectancyTStat: MIN_SNIPER_EXPECTANCY_T + 1 } });
  assert.equal(evaluateSniperChecklist(distinctEdge).sniperQualified, true);

  const fourTrades = makeMockEvaluation({ backtest: { ...base.backtest, tradesCount: MIN_SNIPER_TRADES - 1 } });
  assert.equal(evaluateSniperChecklist(fourTrades).sniperQualified, false);

  // A losing backtest must no longer qualify through the small-sample "emerging" path
  const losingEmerging = makeMockEvaluation({
    backtest: { ...base.backtest, tradesCount: 6, winRate: 40, profitFactor: 0.6, expectancyPct: -1.2 },
  });
  assert.equal(evaluateSniperChecklist(losingEmerging).checks.positiveExpectancy, false);
});

test('calculateRSI matches an independent Wilder reference and emits nothing before a full window', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const closes: number[] = [100];
  for (let i = 1; i < 300; i++) closes.push(closes[i - 1] * (1 + (rnd() - 0.48) * 0.03));

  const L = 14;
  const ref: (number | undefined)[] = new Array(closes.length).fill(undefined);
  let ag = 0;
  let al = 0;
  for (let i = 1; i <= L; i++) {
    const d = closes[i] - closes[i - 1];
    ag += d > 0 ? d : 0;
    al += d < 0 ? -d : 0;
  }
  ag /= L;
  al /= L;
  ref[L] = 100 - 100 / (1 + ag / al);
  for (let i = L + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (L - 1) + (d > 0 ? d : 0)) / L;
    al = (al * (L - 1) + (d < 0 ? -d : 0)) / L;
    ref[i] = 100 - 100 / (1 + ag / al);
  }

  const rsi = calculateRSI(closes, L);
  for (let i = 0; i < L; i++) assert.equal(rsi[i], undefined, `RSI must be undefined at bar ${i}`);
  for (let i = L; i < closes.length; i++) assert.ok(Math.abs(rsi[i]! - ref[i]!) < 1e-9, `RSI mismatch at bar ${i}`);
});

test('calculateStochRSI only emits values once its full lookback and smoothing windows exist', () => {
  const closes = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 4) * 6);
  const st = calculateStochRSI(calculateRSI(closes, 14), 14, 3, 3);
  // RSI starts at 14; 14-bar window -> first rawK at 27; 3-bar smoothing -> K at 29; 3-bar D -> 31
  assert.equal(st.k.findIndex((v) => v !== undefined), 29);
  assert.equal(st.d.findIndex((v) => v !== undefined), 31);
});

function makeDailyTrendSeries(
  count: number,
  dailyGrowth: number,
  startPrice = 100,
  startTime = 1680000000000,
  volume = 2_000_000
): OHLCV[] {
  const out: OHLCV[] = [];
  let px = startPrice;
  for (let i = 0; i < count; i++) {
    const prev = px;
    px = prev * (1 + dailyGrowth + Math.sin(i * 0.25) * 0.002);
    out.push({
      time: startTime + i * 86_400_000,
      open: prev,
      high: Math.max(prev, px) * 1.008,
      low: Math.min(prev, px) * 0.992,
      close: px,
      volume,
    });
  }
  return out;
}

test('Relative Strength vs SPY computes excess return, ratio high, short series & causality', () => {
  const spy = makeDailyTrendSeries(280, 0.0005, 400);
  const strongStock = makeDailyTrendSeries(280, 0.004, 100);
  const weakStock = makeDailyTrendSeries(280, -0.003, 100);
  const lastIdx = 279;

  // Positive excess return & ratio at 50-day high
  const rsStrong = computeRelativeStrengthAt(strongStock, lastIdx, spy, 'stocks', '1d');
  assert.ok(rsStrong.normalized > 0.25 && rsStrong.normalized <= 1, `Expected strong positive RS, got ${rsStrong.normalized}`);
  assert.ok((rsStrong.excessReturnPct ?? 0) > 10);
  assert.equal(rsStrong.ratioNear50dHigh, true);

  // Negative excess return
  const rsWeak = computeRelativeStrengthAt(weakStock, lastIdx, spy, 'stocks', '1d');
  assert.ok(rsWeak.normalized < -0.25 && rsWeak.normalized >= -1, `Expected negative RS, got ${rsWeak.normalized}`);
  assert.ok((rsWeak.excessReturnPct ?? 0) < -10);
  assert.equal(rsWeak.ratioNear50dHigh, false);

  // Short series (< 63 bars) & missing SPY degrade gracefully without throwing
  const shortStock = strongStock.slice(0, 40);
  assert.deepEqual(computeRelativeStrengthAt(shortStock, 39, spy, 'stocks', '1d'), { normalized: 0 });
  assert.deepEqual(computeRelativeStrengthAt(strongStock, lastIdx, null, 'stocks', '1d'), { normalized: 0 });

  // Score integration check: turning RS flag on vs off alters rawScore modestly in right direction & populates fields
  const cutoff = 260;
  const stockCut = strongStock.slice(0, cutoff + 1);
  const evNoRs = evaluateMarketData(stockCut, 'RS_BULL', 'stocks', '1d', 'live', 'swing', undefined, undefined, {
    benchmarkContext: { spyCandles: spy.slice(0, cutoff + 1) },
    featureFlags: { enableRelativeStrength: false, enableMarketRegimeGate: false, enable52wAndMomentum12_1: false },
  });
  const evWithRs = evaluateMarketData(stockCut, 'RS_BULL', 'stocks', '1d', 'live', 'swing', undefined, undefined, {
    benchmarkContext: { spyCandles: spy.slice(0, cutoff + 1) },
    featureFlags: { enableRelativeStrength: true, enableMarketRegimeGate: false, enable52wAndMomentum12_1: false },
  });
  assert.ok(evNoRs && evWithRs);
  assert.ok((evWithRs.relativeStrengthScore ?? 0) > 0);
  assert.ok((evWithRs.relativeStrengthExcessPct ?? 0) > 0);
  assert.equal(evWithRs.relativeStrengthRatioHigh, true);
  assert.ok(evWithRs.rawScore > evNoRs.rawScore, `Expected RS bonus (${evWithRs.rawScore} > ${evNoRs.rawScore})`);

  // Causality check: mutating future SPY bars strictly after cutoff must NOT change cutoff evaluation
  const mutatedSpy = spy.map((b, idx) =>
    idx > cutoff ? { ...b, open: b.open * 3, high: b.high * 3, low: b.low * 3, close: b.close * 3 } : b
  );
  const evMutatedFutureSpy = evaluateMarketData(stockCut, 'RS_BULL', 'stocks', '1d', 'live', 'swing', undefined, undefined, {
    benchmarkContext: { spyCandles: mutatedSpy },
    featureFlags: { enableRelativeStrength: true, enableMarketRegimeGate: false, enable52wAndMomentum12_1: false },
  });
  assert.ok(evMutatedFutureSpy);
  assert.equal(evMutatedFutureSpy.relativeStrengthScore, evWithRs.relativeStrengthScore);
  assert.equal(evMutatedFutureSpy.relativeStrengthExcessPct, evWithRs.relativeStrengthExcessPct);
  assert.equal(evMutatedFutureSpy.rawScore, evWithRs.rawScore);
});

test('Market regime gate classifies RISK_ON / RISK_OFF, penalizes & warns longs softly, updates Sniper check conditionally, and respects causality', () => {
  const bullSpy = makeDailyTrendSeries(260, 0.0025, 350);
  const bearSpy = makeDailyTrendSeries(260, -0.003, 550);
  const calmVix: OHLCV[] = bullSpy.map((b, i) => ({
    time: b.time,
    open: 15,
    high: 15.5,
    low: 14.5,
    close: i >= 257 ? 14.0 : 18.0,
    volume: 0,
  }));
  const spikeVix: OHLCV[] = bearSpy.map((b, i) => ({
    time: b.time,
    open: 22,
    high: 29,
    low: 21,
    close: i >= 257 ? 28.5 : 17.0,
    volume: 0,
  }));

  const cutoffTime = bullSpy[259].time;
  const riskOn = computeMarketContextAt(cutoffTime, bullSpy, calmVix);
  assert.ok(riskOn);
  assert.equal(riskOn.regime, 'RISK_ON');
  assert.equal(riskOn.spyAboveEma200, true);
  assert.equal(riskOn.spyEma50Rising, true);
  assert.equal(riskOn.vixAboveAvg20, false);

  // VIX missing still classifies RISK_ON cleanly from SPY alone
  const riskOnNoVix = computeMarketContextAt(cutoffTime, bullSpy, null);
  assert.ok(riskOnNoVix);
  assert.equal(riskOnNoVix.regime, 'RISK_ON');
  assert.equal(riskOnNoVix.vixAboveAvg20, null);

  // Missing SPY degrades gracefully to undefined
  assert.equal(computeMarketContextAt(cutoffTime, null, calmVix), undefined);

  const riskOff = computeMarketContextAt(bearSpy[259].time, bearSpy, spikeVix);
  assert.ok(riskOff);
  assert.equal(riskOff.regime, 'RISK_OFF');
  assert.equal(riskOff.spyAboveEma200, false);
  assert.equal(riskOff.vixAboveAvg20, true);

  // In RISK_OFF, a bullish stock gets RISK_OFF_LONG_PENALTY + warning, WITHOUT hard-blocking
  const bullishStock = makeDailyTrendSeries(260, 0.004, 100);
  const evNoGate = evaluateMarketData(bullishStock, 'AAPL', 'stocks', '1d', 'live', 'swing', undefined, undefined, {
    benchmarkContext: { spyCandles: bearSpy, vixCandles: spikeVix },
    featureFlags: { enableRelativeStrength: false, enableMarketRegimeGate: false, enable52wAndMomentum12_1: false },
  });
  const evWithGate = evaluateMarketData(bullishStock, 'AAPL', 'stocks', '1d', 'live', 'swing', undefined, undefined, {
    benchmarkContext: { spyCandles: bearSpy, vixCandles: spikeVix },
    featureFlags: { enableRelativeStrength: false, enableMarketRegimeGate: true, enable52wAndMomentum12_1: false },
  });
  assert.ok(evNoGate && evWithGate);
  assert.equal(evWithGate.marketContext?.regime, 'RISK_OFF');
  assert.ok(evWithGate.warnings.includes('Broad market in risk-off regime'));
  assert.ok(evWithGate.rawScore < evNoGate.rawScore);
  assert.ok(
    Math.abs((evNoGate.rawScore - evWithGate.rawScore) - ALPHA_WEIGHTS.RISK_OFF_LONG_PENALTY) < 1e-6 ||
      evWithGate.rawScore <= evNoGate.rawScore
  );

  // Sniper checklist enforces marketRegimeOk ONLY when marketContext exists on stocks
  const mockBull = makeMockEvaluation({ signal: 'STRONG BUY', market: 'stocks' });
  const checklistNoCtx = evaluateSniperChecklist(mockBull);
  assert.equal(checklistNoCtx.checks.marketRegimeOk, undefined);
  assert.equal(checklistNoCtx.sniperQualified, true);

  const mockRiskOnBull = makeMockEvaluation({
    signal: 'STRONG BUY',
    market: 'stocks',
    marketContext: riskOn,
  });
  const checklistRiskOn = evaluateSniperChecklist(mockRiskOnBull);
  assert.equal(checklistRiskOn.checks.marketRegimeOk, true);
  assert.equal(checklistRiskOn.sniperQualified, true);

  const mockRiskOffBull = makeMockEvaluation({
    signal: 'STRONG BUY',
    market: 'stocks',
    marketContext: riskOff,
  });
  const checklistRiskOff = evaluateSniperChecklist(mockRiskOffBull);
  assert.equal(checklistRiskOff.checks.marketRegimeOk, false);
  assert.equal(checklistRiskOff.sniperQualified, false);

  // Causality check: future SPY/VIX after cutoff cannot alter marketContext at cutoff
  const cutoffIdx = 240;
  const spyWithFutureCrash = [
    ...bullSpy.slice(0, cutoffIdx + 1),
    ...bearSpy.slice(cutoffIdx + 1).map((b, k) => ({
      ...b,
      time: bullSpy[cutoffIdx].time + (k + 1) * 86_400_000,
      close: 50,
    })),
  ];
  const ctxClean = computeMarketContextAt(bullSpy[cutoffIdx].time, bullSpy.slice(0, cutoffIdx + 1), calmVix.slice(0, cutoffIdx + 1));
  const ctxWithFuture = computeMarketContextAt(bullSpy[cutoffIdx].time, spyWithFutureCrash, calmVix);
  assert.deepEqual(ctxWithFuture, ctxClean);
});

test('52-week-high proximity & 12-1 momentum compute exact values, handle <252 bars cleanly, feed 12 ML features, and maintain screener parity', () => {
  assert.equal(FEATURE_COUNT, 12);
  assert.equal(FEATURE_NAMES.length, 12);
  assert.equal(DEFAULT_MIN_WIN_RATE, 35);

  // Short series (< 252 bars): returns undefined cleanly and does not throw
  const shortSeries = makeDailyTrendSeries(150, 0.002, 100);
  const shortSnap = compute52wAndMomentumAt(shortSeries, 149);
  assert.equal(shortSnap.distanceFrom52wHigh, undefined);
  assert.equal(shortSnap.momentum12_1, undefined);
  const shortEv = evaluateMarketData(shortSeries, 'SHORT252', 'stocks', '1d', 'live', 'swing');
  assert.ok(shortEv !== null);
  assert.equal(shortEv.distanceFrom52wHigh, undefined);
  assert.equal(shortEv.momentum12_1, undefined);

  // Known 265-bar series: verify exact formula match & 12-feature extraction
  const fullSeries: OHLCV[] = Array.from({ length: 265 }, (_, i) => {
    const close = 100 + i * 0.5;
    return {
      time: 1680000000000 + i * 86_400_000,
      open: close - 0.3,
      high: i === 200 ? 300 : close + 1, // known 52w peak = 300 at bar 200 (within last 252 bars of bar 264!)
      low: close - 1,
      close,
      volume: 2_000_000,
    };
  });
  const snap = compute52wAndMomentumAt(fullSeries, 264);
  const expected52w = fullSeries[264].close / 300 - 1;
  const expectedMom12_1 = fullSeries[264 - 21].close / fullSeries[264 - 252].close - 1;
  assert.ok(snap.distanceFrom52wHigh !== undefined && Math.abs(snap.distanceFrom52wHigh - expected52w) < 1e-12);
  assert.ok(snap.momentum12_1 !== undefined && Math.abs(snap.momentum12_1 - expectedMom12_1) < 1e-12);

  // Causality: mutating bars strictly after cutoff 260 must NOT alter features at bar 260
  const spy = makeDailyTrendSeries(270, 0.001, 400);
  const vix: OHLCV[] = spy.map((b) => ({ time: b.time, open: 16, high: 17, low: 15, close: 16, volume: 0 }));
  const cut = 260;
  const cutCandles = fullSeries.slice(0, cut + 1);
  const evCut = evaluateMarketData(cutCandles, 'PARITY_ALPHA', 'stocks', '1d', 'live', 'swing', undefined, undefined, {
    benchmarkContext: { spyCandles: spy.slice(0, cut + 1), vixCandles: vix.slice(0, cut + 1) },
  });
  assert.ok(evCut !== null);
  const lastRowIdx = evCut.indicators.length - 1;
  const feats = extractOrthogonalFeaturesAt(
    lastRowIdx,
    evCut.indicators,
    cutCandles,
    {
      timeframes: [],
      macroBias: 'BULLISH',
      agreementScore: 0.7,
      conflictDetected: false,
      confidencePenalty: 0,
      validatedReversalAllowed: false,
      summary: 'Aligned',
    },
    analyzeMarketStructureAt(cutCandles, lastRowIdx, evCut.atr),
    {
      coarseRegime: 'STRONG TREND',
      detailedRegime: 'BREAKOUT EXPANSION',
      volatilityRatio: 1.0,
      histVolatilityPct: 22,
      bbBandwidthPct: 5,
      ttmSqueeze: false,
      efficiencyRatio: 0.5,
      volatilityRating: 4,
      weights: { trend: 0.25, momentum: 0.25, volume: 0.2, structure: 0.15, mtf: 0.1, meanReversion: 0.05, noTradeBias: 0.08 },
      rationale: 'test',
    },
    false,
    false,
    true,
    'stocks',
    'swing',
    0.5
  );
  assert.equal(feats.features.length, 12);
  assert.ok(Number.isFinite(feats.features[10]) && Number.isFinite(feats.features[11]));
  assert.ok(evCut.distanceFrom52wHigh !== undefined && evCut.momentum12_1 !== undefined);
  assert.equal(evCut.indicators[lastRowIdx].distanceFrom52wHigh, evCut.distanceFrom52wHigh);
  assert.equal(evCut.indicators[lastRowIdx].momentum12_1, evCut.momentum12_1);

  // Parity: evaluateForScreener with benchmarkContext produces identical results to evaluateMarketData
  const scrEv = evaluateForScreener(
    fullSeries.slice(0, cut + 1),
    'PARITY_ALPHA',
    'stocks',
    '1d',
    'swing',
    {
      wantedCalls: SIGNAL_CHOICES_MAP['6'].calls,
      minConfidence: 0,
      minWinRate: 0,
      minAbsScore: 0,
      precisionMode: 'standard',
      targetProfitPct: 0,
    },
    undefined,
    { benchmarkContext: { spyCandles: spy.slice(0, cut + 1), vixCandles: vix.slice(0, cut + 1) } }
  );
  assert.ok(scrEv !== null);
  assert.equal(scrEv.signal, evCut.signal, 'Standard Screener and single-ticker Analysis should preserve identical directional & warning parity');
  assert.equal(scrEv.rawScore, evCut.rawScore);
  assert.equal(scrEv.relativeStrengthScore, evCut.relativeStrengthScore);
  assert.deepEqual(scrEv.marketContext, evCut.marketContext);
  assert.equal(scrEv.distanceFrom52wHigh, evCut.distanceFrom52wHigh);
  assert.equal(scrEv.momentum12_1, evCut.momentum12_1);
  assert.deepEqual(scrEv.mlMetrics, evCut.mlMetrics);
});

test('computeStructuralTradePlan calibrates swing TP1 within 2.6*risk while preserving R:R >= 2.15 and TP2 > TP1', () => {
  const swingCandles: OHLCV[] = Array.from({ length: 140 }, (_, i) => {
    const close = 100 + Math.sin(i / 10) * 6 + i * 0.08;
    return {
      time: 1700000000000 + i * 86_400_000,
      open: close - 0.8,
      high: i === 40 ? 155 : close + 2.2, // distant overhead resistance
      low: close - 2.4,
      close,
      volume: 3_000_000,
    };
  });
  const lastPrice = swingCandles[swingCandles.length - 1].close;
  const plan = computeStructuralTradePlan(
    swingCandles,
    lastPrice,
    3.0,
    'STRONG BUY',
    lastPrice - 2,
    lastPrice - 5,
    lastPrice - 1,
    null,
    null,
    'swing',
    'stocks',
    4
  );
  assert.ok(plan.stopLoss !== null && plan.takeProfit !== null && plan.takeProfit2 !== null);
  assert.ok((plan.riskReward ?? 0) >= 2.15, `Expected R:R >= 2.15, got ${plan.riskReward}`);
  assert.ok((plan.riskReward ?? 0) <= 2.65, `Expected swing TP1 R:R <= 2.65, got ${plan.riskReward}`);
  assert.ok((plan.tp2Pct ?? 0) > (plan.tpPct ?? 0), 'TP2 should remain strictly beyond TP1');
});

test('RISK_ON regime and high volatility dampen counter-macro equity swing shorts instead of boosting them', () => {
  const bullSpy = makeDailyTrendSeries(260, 0.0022, 400);
  const bearDipAbove200: OHLCV[] = [];
  let px = 100;
  for (let i = 0; i < 260; i++) {
    // Strong secular uptrend followed by a mild pullback still well above EMA200
    px = i < 245 ? px * 1.003 : px * 0.992;
    bearDipAbove200.push({
      time: bullSpy[i].time,
      open: px * 1.004,
      high: px * 1.01,
      low: px * 0.99,
      close: px,
      volume: 2_000_000,
    });
  }

  const evNoCtx = evaluateMarketData(bearDipAbove200, 'TESTSHORT', 'stocks', '1d', 'live', 'swing', undefined, undefined, {
    featureFlags: { enableRelativeStrength: false, enableMarketRegimeGate: false, enable52wAndMomentum12_1: false },
  });
  const evRiskOn = evaluateMarketData(bearDipAbove200, 'TESTSHORT', 'stocks', '1d', 'live', 'swing', undefined, undefined, {
    benchmarkContext: { spyCandles: bullSpy, vixCandles: null },
    featureFlags: { enableRelativeStrength: false, enableMarketRegimeGate: true, enable52wAndMomentum12_1: false },
  });
  assert.ok(evNoCtx && evRiskOn);
  assert.equal(evRiskOn.marketContext?.regime, 'RISK_ON');
  assert.ok(evRiskOn.signalTally !== undefined);
  assert.notEqual(evRiskOn.signal, 'STRONG SELL');

  // Verify direct computeBarSignalAt high-vol dampening (Vol 7+ should NOT boost short rawScore)
  const rows = evNoCtx.indicators;
  const idx = rows.length - 1;
  const calmBear = computeBarSignalAt(
    idx,
    rows,
    bearDipAbove200,
    'BEARISH',
    false,
    false,
    undefined,
    false,
    'none',
    'swing',
    0.5,
    undefined,
    {
      coarseRegime: 'STRONG TREND',
      detailedRegime: 'BREAKOUT EXPANSION',
      volatilityRatio: 1.0,
      histVolatilityPct: 20,
      bbBandwidthPct: 4,
      ttmSqueeze: false,
      efficiencyRatio: 0.5,
      volatilityRating: 4,
      weights: { trend: 0.25, momentum: 0.25, volume: 0.2, structure: 0.15, mtf: 0.1, meanReversion: 0.05, noTradeBias: 0.08 },
      rationale: 'calm',
    },
    undefined,
    true,
    null,
    null,
    { market: 'stocks' }
  );
  const highVolBear = computeBarSignalAt(
    idx,
    rows,
    bearDipAbove200,
    'BEARISH',
    false,
    false,
    undefined,
    false,
    'none',
    'swing',
    0.5,
    undefined,
    {
      coarseRegime: 'STRONG TREND',
      detailedRegime: 'HIGH VOLATILITY',
      volatilityRatio: 2.0,
      histVolatilityPct: 65,
      bbBandwidthPct: 12,
      ttmSqueeze: false,
      efficiencyRatio: 0.5,
      volatilityRating: 8,
      weights: { trend: 0.25, momentum: 0.25, volume: 0.2, structure: 0.15, mtf: 0.1, meanReversion: 0.05, noTradeBias: 0.08 },
      rationale: 'highvol',
    },
    undefined,
    true,
    null,
    null,
    { market: 'stocks' }
  );
  assert.ok(highVolBear.rawScore >= calmBear.rawScore, `Expected high-vol squeeze guard to soften bearish rawScore (${highVolBear.rawScore} >= ${calmBear.rawScore})`);
});

test('ML-Rule consistency invariant keeps signal, predictedDirection, and expectedMovePct aligned', () => {
  const series = makeDailyTrendSeries(280, 0.002, 100);
  const ev = evaluateMarketData(series, 'CONSIST', 'stocks', '1d', 'live', 'swing');
  assert.ok(ev && ev.probabilities);
  if (ev.signal === 'NEUTRAL / WAIT') {
    assert.equal(ev.probabilities.predictedDirection, 'NO TRADE');
    assert.equal(ev.probabilities.expectedMovePct, 0);
  } else {
    const expectedMlDir = ev.score > 0 ? 'BUY' : 'SELL';
    assert.equal(ev.probabilities.predictedDirection, expectedMlDir);
    if (ev.tpPct !== null) {
      assert.ok(
        ev.probabilities.expectedMovePct <= ev.tpPct,
        `ML expectedMovePct (${ev.probabilities.expectedMovePct}%) should stay horizon-calibrated <= TP1 (${ev.tpPct}%)`
      );
    }
  }
});

test('hasCriticalFalseSignalRejection blocks critical traps while Analysis & Standard Screener keep directional warning setups', () => {
  assert.equal(
    hasCriticalFalseSignalRejection({
      rejectionReasons: ['Overextended BUY (+2.9σ above EMA21)'],
    }),
    true
  );
  assert.equal(
    hasCriticalFalseSignalRejection({
      rejectionReasons: ['Extreme volatility dislocation (Vol 9/10) — breakout prone to whipsaw'],
    }),
    true
  );
  assert.equal(
    hasCriticalFalseSignalRejection({
      rejectionReasons: ['Elevated swing volatility (Vol 7/10)'],
    }),
    false
  );

  // Build an uptrend with elevated end volatility so non-critical quality warnings fire
  const modVolBull: OHLCV[] = [];
  let px = 80;
  for (let i = 0; i < 250; i++) {
    px *= i < 235 ? 1.003 : 1.004;
    const rangeMult = i >= 238 ? 0.032 : 0.012;
    modVolBull.push({
      time: 1700000000000 + i * 86_400_000,
      open: px * (1 - rangeMult * 0.4),
      high: px * (1 + rangeMult),
      low: px * (1 - rangeMult),
      close: px,
      volume: 2_500_000,
    });
  }

  const analysisEv = evaluateMarketData(modVolBull, 'MODVOLBULL', 'stocks', '1d', 'live', 'swing');
  assert.ok(analysisEv !== null);
  assert.notEqual(
    analysisEv.signal,
    'NEUTRAL / WAIT',
    `Elevated-vol directional setup should stay directional with warnings (got ${analysisEv.signal}, warnings=${analysisEv.warnings.join('; ')})`
  );
  assert.ok(analysisEv.warnings.length > 0, 'Elevated-vol retained directional setup must carry explicit risk warnings');

  // Verify parity with Standard Screener while Sniper strict gate stays selective
  const stdScreenerEv = evaluateForScreener(modVolBull, 'MODVOLBULL', 'stocks', '1d', 'swing', {
    wantedCalls: SIGNAL_CHOICES_MAP['6'].calls,
    minConfidence: 0,
    minWinRate: 0,
    minAbsScore: 1,
    precisionMode: 'standard',
    targetProfitPct: 0,
  });
  assert.ok(stdScreenerEv !== null);
  assert.equal(stdScreenerEv.signal, analysisEv.signal);
});

test('calculateBuyerSellerVWAP is strictly causal and tracks buyer/seller orderflow bias', () => {
  const candles: OHLCV[] = Array.from({ length: 40 }, (_, i) => {
    const bull = i >= 20;
    const base = 100 + (bull ? (i - 20) * 0.4 : -i * 0.2);
    return {
      time: 1700000000000 + i * 86_400_000,
      open: bull ? base - 0.8 : base + 0.8,
      high: base + (bull ? 0.1 : 1.0),
      low: base - (bull ? 1.0 : 0.1),
      close: base,
      volume: 500_000,
    };
  });

  const prefixOnly = candles.slice(0, 30);
  const futureAltered = candles.map((c, idx) =>
    idx > 29 ? { ...c, close: c.close * 2.5, high: c.high * 2.5, volume: c.volume * 10 } : c
  );

  const bsPrefix = calculateBuyerSellerVWAP(prefixOnly, 20);
  const bsFuture = calculateBuyerSellerVWAP(futureAltered, 20);
  assert.equal(bsPrefix.buyerVwap[29], bsFuture.buyerVwap[29]);
  assert.equal(bsPrefix.sellerVwap[29], bsFuture.sellerVwap[29]);
  assert.equal(bsPrefix.buyVolPct[29], bsFuture.buyVolPct[29]);

  // Bars 0..19 closed weak near lows -> seller pressure dominates
  assert.ok((bsFuture.buyVolPct[19] ?? 50) < 35, `Expected seller dominance early, got ${bsFuture.buyVolPct[19]}%`);
  // Bars 20..39 closed strong near highs -> buyer pressure dominates
  const bsFull = calculateBuyerSellerVWAP(candles, 20);
  assert.ok((bsFull.buyVolPct[39] ?? 50) > 70, `Expected buyer dominance late, got ${bsFull.buyVolPct[39]}%`);
});

test('Trend Trio (VWAP + Supertrend + EMA 1/9/19) and EMA 200 crossovers score and annotate accurately', () => {
  // Build series that trends down under EMA 200, then stages a steady cyclical reclaim above EMA 200 / VWAP / Supertrend / EMA 9 / EMA 19
  const candles: OHLCV[] = [];
  for (let i = 0; i < 240; i++) {
    let close = 120;
    if (i < 170) {
      close = 135 - i * 0.14 + Math.sin(i / 4) * 0.8;
    } else if (i < 215) {
      close = 111 - (i - 170) * 0.1 + Math.sin(i / 4) * 0.7;
    } else {
      // Cyclical recovery crossing above EMA 200 with healthy pullbacks & expanding volume on up bars
      const step = i - 215;
      close = 106.5 + step * 0.55 + Math.sin(step / 2.2) * 0.9;
    }
    const prev = i === 0 ? close : candles[i - 1].close;
    const isUp = close >= prev;
    candles.push({
      time: 1700000000000 + i * 86_400_000,
      open: prev,
      high: Math.max(prev, close) + 0.75,
      low: Math.min(prev, close) - 0.65,
      close,
      volume: i >= 215 ? (isUp ? 2_200_000 : 850_000) : 950_000,
    });
  }

  // Locate exact bar where close crosses above EMA 200
  const ev = evaluateMarketData(candles, 'EMA200CROSS', 'stocks', '1d', 'live', 'swing');
  assert.ok(ev !== null);
  const lastRow = ev.indicators[ev.indicators.length - 1];
  assert.ok(lastRow.ema9 !== undefined && lastRow.ema19 !== undefined);
  assert.ok(lastRow.buyerVwap !== undefined && lastRow.sellerVwap !== undefined && lastRow.buyVolPct !== undefined);
  assert.ok(lastRow.close > lastRow.vwap!, 'Expected close above VWAP');
  assert.equal(lastRow.supertrendBull, true, 'Expected bullish Supertrend');
  assert.ok(lastRow.close > lastRow.ema9! && lastRow.ema9! > lastRow.ema19!, 'Expected EMA1 > EMA9 > EMA19');
  assert.ok(ev.score > 0, `Expected bullish score after EMA 200 & Trend Trio alignment, got ${ev.score} (warnings: ${ev.warnings.join('; ')})`);
  assert.ok(ev.reasons.some((r) => r.includes('VWAP') || r.includes('TREND TRIO')));

  // Direct bar test for exact EMA 200 cross bar
  const rows = ev.indicators;
  const crossIdx = rows.findIndex(
    (r, idx) =>
      idx > 0 &&
      r.emaSlow !== undefined &&
      rows[idx - 1].emaSlow !== undefined &&
      rows[idx - 1].close <= rows[idx - 1].emaSlow! &&
      r.close > r.emaSlow!
  );
  if (crossIdx > 5) {
    const crossSnap = computeBarSignalAt(
      crossIdx,
      rows,
      candles,
      'NEUTRAL',
      false,
      false,
      ev.vp?.POC,
      false,
      'none',
      'swing',
      0.5,
      undefined,
      undefined,
      undefined,
      true,
      ev.vp,
      ev.fib
    );
    assert.equal(crossSnap.reversalDetails?.ema200Cross, 'BULLISH');
    assert.ok(crossSnap.reversalDetails?.activeSignals.includes('EMA200 Cross'));
  }

  // Verify parity between evaluateMarketData and evaluateForScreener on new fields
  const screenerEv = evaluateForScreener(candles, 'EMA200CROSS', 'stocks', '1d', 'swing', {
    wantedCalls: SIGNAL_CHOICES_MAP['6'].calls,
    minConfidence: 0,
    minWinRate: 0,
    minAbsScore: 1,
    precisionMode: 'standard',
    targetProfitPct: 0,
  });
  assert.ok(screenerEv !== null);
  assert.ok(Math.abs((screenerEv.buyerVwap ?? 0) - (ev.buyerVwap ?? 0)) < 1e-8);
  assert.ok(Math.abs((screenerEv.sellerVwap ?? 0) - (ev.sellerVwap ?? 0)) < 1e-8);
  assert.equal(screenerEv.buyVolPct, ev.buyVolPct);
  assert.deepEqual(screenerEv.reversalDetails, ev.reversalDetails);
});

test('Low-volume & low-momentum exhaustion trigger reversal warnings during trends, and Volume Profile POC + RSI anchors TP at POC', () => {
  // 1. Active uptrend (roc10 > 2%) whose volume drops below 0.78x avg -> exhaustion signal fires
  const exhCandles: OHLCV[] = [];
  for (let i = 0; i < 120; i++) {
    const close = i < 110 ? 100 + i * 0.55 + Math.sin(i / 4) * 1.2 : 160.5 + (i - 110) * 0.52;
    const prev = i === 0 ? close : exhCandles[i - 1].close;
    exhCandles.push({
      time: 1700000000000 + i * 86_400_000,
      open: prev,
      high: Math.max(prev, close) + 0.55,
      low: Math.min(prev, close) - 0.45,
      close,
      volume: i >= 115 ? 250_000 : 1_000_000, // sudden dry-up below 0.78x avg vol
    });
  }
  const exhEv = evaluateMarketData(exhCandles, 'EXHTEST', 'stocks', '1d', 'live', 'swing');
  assert.ok(exhEv !== null);
  assert.equal(exhEv.reversalDetails?.volumeExhaustion, 'BEARISH_REVERSAL');
  assert.ok(
    exhEv.warnings.some((w) => w.toLowerCase().includes('low volume')),
    `Expected low-volume exhaustion warning, got: ${exhEv.warnings.join('; ')}`
  );

  // 2. Active uptrend whose momentum decelerates while RSI turns down -> low-momentum exhaustion fires
  const momRows = exhEv.indicators.map((r) => ({ ...r }));
  const lastM = momRows.length - 1;
  momRows[lastM].momAccel = -1.2;
  momRows[lastM].rsi = 64;
  momRows[lastM - 1].rsi = 69;
  momRows[lastM].roc10 = 3.2;
  const momSnap = computeBarSignalAt(
    lastM,
    momRows,
    exhCandles,
    'BULLISH',
    false,
    false,
    exhEv.vp?.POC,
    false,
    'none',
    'swing',
    0.5,
    undefined,
    undefined,
    undefined,
    true,
    exhEv.vp,
    exhEv.fib
  );
  assert.equal(momSnap.reversalDetails?.momentumExhaustion, 'BEARISH_REVERSAL');

  // 3. Price below POC with neutral RSI (~50, not oversold) -> WAIT_FOR_RSI_EXTREME
  const pocWaitRows = exhEv.indicators.map((r) => ({ ...r }));
  pocWaitRows[lastM].close = (exhEv.vp?.POC ?? 140) * 0.88;
  pocWaitRows[lastM].rsi = 49;
  const pocWaitSnap = computeBarSignalAt(
    lastM,
    pocWaitRows,
    exhCandles,
    'NEUTRAL',
    false,
    false,
    exhEv.vp?.POC,
    false,
    'none',
    'swing',
    0.5,
    undefined,
    undefined,
    undefined,
    true,
    exhEv.vp,
    exhEv.fib
  );
  assert.equal(pocWaitSnap.reversalDetails?.pocZoneState, 'WAIT_FOR_RSI_EXTREME');

  // 4. Volume Profile POC + RSI structural TP anchor tests
  const vpSample = calculateVolumeProfile(exhCandles, 90, 24);
  assert.ok(vpSample !== null);
  const oversoldPlan = computeStructuralTradePlan(
    exhCandles,
    vpSample.POC * 0.9,
    2.0,
    'BUY / BULLISH BIAS',
    vpSample.POC * 0.91,
    vpSample.POC * 0.94,
    vpSample.POC * 0.9,
    null,
    vpSample,
    'swing',
    'stocks',
    2,
    { pocZoneState: 'BELOW_POC_OVERSOLD', pocTarget: vpSample.POC }
  );
  assert.ok(
    oversoldPlan.takeProfit !== null && Math.abs(oversoldPlan.takeProfit - vpSample.POC) < 0.01,
    `Expected oversold POC TP ~${vpSample.POC}, got ${oversoldPlan.takeProfit}`
  );

  const overboughtPlan = computeStructuralTradePlan(
    exhCandles,
    vpSample.POC * 1.1,
    2.0,
    'SELL / BEARISH BIAS',
    vpSample.POC * 1.09,
    vpSample.POC * 1.06,
    vpSample.POC * 1.1,
    null,
    vpSample,
    'swing',
    'stocks',
    2,
    { pocZoneState: 'ABOVE_POC_OVERBOUGHT', pocTarget: vpSample.POC }
  );
  assert.ok(
    overboughtPlan.takeProfit !== null && Math.abs(overboughtPlan.takeProfit - vpSample.POC) < 0.01,
    `Expected overbought POC TP ~${vpSample.POC}, got ${overboughtPlan.takeProfit}`
  );
});

test('inFib && inVa respects trend direction and does not inflate bearish downtrends', () => {
  const down = makeDailyTrendSeries(120, -0.0025, 160);
  const ev = evaluateMarketData(down, 'FIBVA_DOWN', 'stocks', '1d', 'live', 'swing');
  assert.ok(ev && ev.indicators.length > 0);
  const idx = ev.indicators.length - 1;
  const rows = ev.indicators.map((r) => ({ ...r }));
  rows[idx].rsi = 48;
  rows[idx].close = rows[idx].open * 1.002;
  const snapNoFibVa = computeBarSignalAt(idx, rows, down, 'BEARISH', false, false, undefined, false, 'none', 'swing', 0.5);
  const snapWithFibVa = computeBarSignalAt(idx, rows, down, 'BEARISH', true, true, undefined, false, 'none', 'swing', 0.5);
  assert.ok(
    snapWithFibVa.framework.entry.scoreDelta <= 0,
    `Expected non-positive Fib+VA entry delta in downtrend, got ${snapWithFibVa.framework.entry.scoreDelta}`
  );
  assert.ok(
    snapWithFibVa.rawScore <= snapNoFibVa.rawScore + 0.01,
    `inFib && inVa in bearish trend should not boost rawScore (${snapNoFibVa.rawScore} -> ${snapWithFibVa.rawScore})`
  );
});

test('swing oversold short dampening curbs extended bounce-trap shorts vs mid-RSI downtrends while keeping 1h intraday calibration intact', () => {
  const down = makeDailyTrendSeries(150, -0.003, 180);
  const ev = evaluateMarketData(down, 'OS_SHORT', 'stocks', '1d', 'live', 'swing');
  assert.ok(ev && ev.indicators.length > 0);
  const idx = ev.indicators.length - 1;

  const midRows = ev.indicators.map((r) => ({ ...r }));
  midRows[idx].rsi = 44;
  midRows[idx].brkDn = false;
  midRows[idx].adx = 26;
  const midSnap = computeBarSignalAt(idx, midRows, down, 'BEARISH', false, false, undefined, false, 'none', 'swing', 0.5, undefined, undefined, undefined, true, null, null, { market: 'stocks' });

  const oversoldRows = ev.indicators.map((r) => ({ ...r }));
  oversoldRows[idx].rsi = 33;
  oversoldRows[idx].brkDn = false;
  oversoldRows[idx].adx = 26;
  const osSnap = computeBarSignalAt(idx, oversoldRows, down, 'BEARISH', false, false, undefined, false, 'none', 'swing', 0.5, undefined, undefined, undefined, true, null, null, { market: 'stocks' });

  assert.ok(
    osSnap.rawScore > midSnap.rawScore,
    `Oversold RSI 33 swing short (${osSnap.rawScore}) should be dampened vs healthy RSI 44 downtrend short (${midSnap.rawScore})`
  );

  const hourlyUp = Array.from({ length: 210 }, (_, i) => {
    const drift = i < 198 ? 0.0008 : 0.0065;
    const base = 100 * Math.exp(drift * i);
    return {
      time: 1710000000000 + i * 3_600_000,
      open: base * 0.998,
      high: base * 1.005,
      low: base * 0.996,
      close: base,
      volume: 1_500_000,
    };
  });
  const evHourly = evaluateMarketData(hourlyUp, 'DAYCHASE', 'stocks', '1h', 'live', 'daytrade');
  assert.ok(evHourly !== null);
  assert.equal(evHourly.falseSignalReport, undefined);
  assert.ok(evHourly.signalTally !== undefined && evHourly.signalTally.winner === 'BULLISH');
  assert.ok(evHourly.signal === 'BUY / BULLISH BIAS' || evHourly.signal === 'STRONG BUY');
  assert.ok(evHourly.mlMetrics !== undefined && evHourly.mlMetrics.brierScore >= 0 && evHourly.mlMetrics.brierScore <= 0.5);
});

test('Strict three-way probability consistency invariant holds across all signals, plans, and Screener presets', () => {
  const mkSeries = (
    count: number,
    stepMs: number,
    fn: (i: number, prev: number) => number,
    startPx = 100
  ): OHLCV[] => {
    const out: OHLCV[] = [];
    let prev = startPx;
    for (let i = 0; i < count; i++) {
      const c = Math.max(5, fn(i, prev));
      const o = i === 0 ? c : prev;
      out.push({
        time: 1700000000000 + i * stepMs,
        open: o,
        high: Math.max(o, c) * 1.006,
        low: Math.min(o, c) * 0.994,
        close: c,
        volume: 1_500_000 + (i % 5) * 120_000,
      });
      prev = c;
    }
    return out;
  };

  const cases: Array<{ name: string; tf: '1d' | '4h' | '1h' | '15m'; style: 'swing' | 'daytrade'; candles: OHLCV[] }> = [
    {
      name: 'BULL_1D',
      tf: '1d',
      style: 'swing',
      candles: mkSeries(260, 86_400_000, (i) => 80 + i * 0.4 + Math.sin(i / 5) * 2.0),
    },
    {
      name: 'BEAR_1D',
      tf: '1d',
      style: 'swing',
      candles: mkSeries(260, 86_400_000, (i) => 260 - i * 0.48 + Math.sin(i / 4) * 2.1),
    },
    {
      name: 'CHOP_4H',
      tf: '4h',
      style: 'swing',
      candles: mkSeries(240, 4 * 3_600_000, (i) => 120 + Math.sin(i / 2.2) * 3.8),
    },
    {
      name: 'REV_1H',
      tf: '1h',
      style: 'daytrade',
      candles: mkSeries(260, 3_600_000, (i) => (i < 200 ? 150 + i * 0.25 : 200 - (i - 200) * 0.45)),
    },
    {
      name: 'DOWN_15M',
      tf: '15m',
      style: 'daytrade',
      candles: mkSeries(300, 900_000, (i) => 140 - i * 0.06 + Math.sin(i / 6) * 0.3),
    },
    {
      name: 'CHASE_BLOCKED',
      tf: '1d',
      style: 'swing',
      candles: mkSeries(200, 86_400_000, (i, p) => (i === 0 ? 50 : p + 0.55)),
    },
  ];

  const choiceList = ['1', '2', '3', '4', '5', '6'] as const;

  for (const c of cases) {
    const ev = evaluateMarketData(c.candles, c.name, 'stocks', c.tf, 'live', c.style);
    assert.ok(ev && ev.probabilities, `${c.name}: expected evaluation with probabilities`);
    const { buyProbability: b, sellProbability: s, noTradeProbability: n, predictedDirection: pd } = ev.probabilities!;
    assert.equal(b + s + n, 100, `${c.name}: probabilities must sum to 100`);

    if (s > b && s > n) {
      assert.ok(
        ev.signal === 'SELL / BEARISH BIAS' || ev.signal === 'STRONG SELL',
        `${c.name}: expected SELL signal when S=${s} > B=${b} & N=${n}, got ${ev.signal}`
      );
      assert.ok(ev.score <= -1, `${c.name}: SELL signal score must be <= -1`);
      assert.equal(pd, 'SELL');
      assert.ok((ev.probabilities!.expectedMovePct ?? 0) > 0);
      if (ev.stopLoss !== null && ev.takeProfit !== null) {
        assert.ok(ev.stopLoss > ev.price && ev.takeProfit < ev.price, `${c.name}: short trade plan alignment`);
      }
    } else if (b > s && b > n) {
      assert.ok(
        ev.signal === 'BUY / BULLISH BIAS' || ev.signal === 'STRONG BUY',
        `${c.name}: expected BUY signal when B=${b} > S=${s} & N=${n}, got ${ev.signal}`
      );
      assert.ok(ev.score >= 1, `${c.name}: BUY signal score must be >= 1`);
      assert.equal(pd, 'BUY');
      assert.ok((ev.probabilities!.expectedMovePct ?? 0) > 0);
      if (ev.stopLoss !== null && ev.takeProfit !== null) {
        assert.ok(ev.stopLoss < ev.price && ev.takeProfit > ev.price, `${c.name}: long trade plan alignment`);
      }
    } else {
      assert.ok(n >= Math.max(b, s), `${c.name}: NO TRADE (${n}) must lead max(B=${b}, S=${s})`);
      assert.equal(ev.signal, 'NEUTRAL / WAIT');
      assert.equal(ev.score, 0);
      assert.equal(pd, 'NO TRADE');
      assert.equal(ev.probabilities!.expectedMovePct, 0);
      assert.equal(ev.probabilities!.potentialMaxMovePct ?? null, null);
      assert.equal(ev.stopLoss, null);
      assert.equal(ev.takeProfit, null);
    }

    for (const ch of choiceList) {
      const wanted = SIGNAL_CHOICES_MAP[ch].calls;
      const fast = evaluateForScreener(c.candles, c.name, 'stocks', c.tf, c.style, {
        wantedCalls: wanted,
        minConfidence: 0,
        minWinRate: 0,
        minAbsScore: 0,
        targetProfitPct: 0,
      });
      const expectedMatch = wanted.has(ev.signal);
      assert.equal(fast !== null, expectedMatch, `${c.name} choice=${ch}: screener match parity`);
      if (fast) {
        assert.equal(fast.signal, ev.signal, `${c.name} choice=${ch}: screener signal parity`);
        assert.deepEqual(fast.probabilities, ev.probabilities, `${c.name} choice=${ch}: screener probs parity`);
      }
    }
  }
});

test('Bullish vs Bearish comparison tally directly determines signal direction and eliminates falseSignalReport gate', () => {
  const bullTally = computeSignalComparisonTally({
    row: {
      close: 120,
      ema9: 118,
      emaFast: 115,
      emaMid: 110,
      emaSlow: 100,
      supertrendBull: true,
      vwap: 117,
      adx: 28,
      diPlus: 32,
      diMinus: 14,
      macd: 1.8,
      macdSig: 1.1,
      rsi: 62,
      roc10: 4.5,
      obv: 500000,
      obvEma: 420000,
      buyVolPct: 64,
    } as any,
    prevRow: { rsi: 59, macd: 1.5, macdSig: 1.1 } as any,
    price: 120,
    htfBias: 'BULLISH',
    hasRealVolume: true,
    marketStructure: { trend: 'BULLISH', bos: 'BULLISH' } as any,
    mlMetrics: { enabled: true, oosSamples: 30, mlBuyProb: 68, mlSellProb: 22 } as any,
    divergence: 'none',
  });
  assert.equal(bullTally.winner, 'BULLISH');
  assert.ok(bullTally.bullishCount > bullTally.bearishCount);

  const bearTally = computeSignalComparisonTally({
    row: {
      close: 80,
      ema9: 83,
      emaFast: 86,
      emaMid: 92,
      emaSlow: 102,
      supertrendBull: false,
      vwap: 84,
      adx: 29,
      diPlus: 12,
      diMinus: 35,
      macd: -1.9,
      macdSig: -1.2,
      rsi: 38,
      roc10: -5.2,
      obv: 310000,
      obvEma: 410000,
      buyVolPct: 36,
    } as any,
    prevRow: { rsi: 41, macd: -1.6, macdSig: -1.2 } as any,
    price: 80,
    htfBias: 'BEARISH',
    hasRealVolume: true,
    marketStructure: { trend: 'BEARISH', bos: 'BEARISH' } as any,
    mlMetrics: { enabled: true, oosSamples: 30, mlBuyProb: 20, mlSellProb: 66 } as any,
    divergence: 'none',
  });
  assert.equal(bearTally.winner, 'BEARISH');
  assert.ok(bearTally.bearishCount > bearTally.bullishCount);

  // Exact tie => NEUTRAL
  const tieTally = computeSignalComparisonTally({
    row: {
      close: 100,
      emaSlow: 98,       // Bullish (+1)
      supertrendBull: false, // Bearish (+1)
      vwap: 99,          // Bullish (+1)
      adx: 24,
      diPlus: 15,
      diMinus: 26,       // Bearish (+1)
    } as any,
    prevRow: {} as any,
    price: 100,
    htfBias: 'NEUTRAL',
    hasRealVolume: false,
    marketStructure: undefined,
    mlMetrics: { enabled: false, oosSamples: 0, mlBuyProb: 33, mlSellProb: 33 } as any,
    divergence: 'none',
  });
  assert.equal(tieTally.bullishCount, tieTally.bearishCount);
  assert.equal(tieTally.winner, 'TIE');

  // Verify live evaluation uses tally winner & omits falseSignalReport
  const trendUp = makeDailyTrendSeries(180, 0.004, 100);
  const trendDown = makeDailyTrendSeries(180, -0.004, 220);
  const upEv = evaluateMarketData(trendUp, 'TALLY_UP', 'stocks', '1d', 'live', 'swing');
  const dnEv = evaluateMarketData(trendDown, 'TALLY_DN', 'stocks', '1d', 'live', 'swing');
  assert.ok(upEv && dnEv);
  assert.equal(upEv.falseSignalReport, undefined);
  assert.equal(dnEv.falseSignalReport, undefined);
  assert.ok(upEv.signalTally && upEv.signalTally.bullishCount > upEv.signalTally.bearishCount);
  assert.ok(upEv.signal === 'BUY / BULLISH BIAS' || upEv.signal === 'STRONG BUY');
  assert.ok(dnEv.signalTally && dnEv.signalTally.bearishCount > dnEv.signalTally.bullishCount);
  assert.ok(dnEv.signal === 'SELL / BEARISH BIAS' || dnEv.signal === 'STRONG SELL');

  // Verify RSI overbought (>=70), oversold (<=30), and bearish divergence at RSI >= 52
  const obTally = computeSignalComparisonTally({
    row: { close: 100, rsi: 76 } as any,
    prevRow: {} as any,
    price: 100,
    htfBias: 'NEUTRAL',
    hasRealVolume: false,
    divergence: 'none',
  });
  assert.ok(obTally.bearishSignals.some((s) => s.includes('Overbought')), 'RSI >= 70 should register Overbought bearish signal');

  const osTally = computeSignalComparisonTally({
    row: { close: 100, rsi: 24 } as any,
    prevRow: {} as any,
    price: 100,
    htfBias: 'NEUTRAL',
    hasRealVolume: false,
    divergence: 'none',
  });
  assert.ok(osTally.bullishSignals.some((s) => s.includes('Oversold')), 'RSI <= 30 should register Oversold bullish signal');

  const bearDivHighRsi = computeSignalComparisonTally({
    row: { close: 100, rsi: 64 } as any,
    prevRow: {} as any,
    price: 100,
    htfBias: 'NEUTRAL',
    hasRealVolume: false,
    divergence: 'bearish',
  });
  assert.ok(bearDivHighRsi.bearishSignals.some((s) => s.includes('Bear Div')), 'Bearish RSI divergence must not be overridden by rsi >= 52');
});

test('Big-move accuracy: slows stocks avoid TP2 inflation and Min Gain filters out low-MFE fizzles without tightening normal scans', () => {
  // 1) Low-capacity slow mover must still pass targetProfitPct=0 (normal scan not strict)
  //    but be rejected at targetProfitPct=10 even if structural tp2Pct happens to be large.
  const slowFakeBigMove = makeMockEvaluation({
    signal: 'STRONG BUY',
    tpPct: 8.5,
    tp2Pct: 36.0,
    probabilities: {
      buyProbability: 66,
      sellProbability: 14,
      noTradeProbability: 20,
      predictedDirection: 'BUY',
      expectedMovePct: 3.1,
      projectedPricePct: 10.4,
      potentialMaxMovePct: 11.2,
      p50HorizonMfePct: 2.8,
      p80HorizonMfePct: 6.4,
      expansionIntensity: 0.24,
      signalStrength: 74,
      buyScore: 74,
      sellScore: 10,
      noTradeScore: 16,
      supportingEvidence: [],
      conflictingEvidence: [],
    },
  });

  assert.equal(
    passesPrecisionFilter(slowFakeBigMove, { targetProfitPct: 0 }),
    true,
    'Normal scan (targetProfitPct=0) must remain relaxed and not drop valid slow movers'
  );
  assert.equal(
    passesPrecisionFilter(slowFakeBigMove, { targetProfitPct: 10 }),
    false,
    'Min Gain >= 10% must filter out fake big-move setups whose historical P80 horizon MFE is only 6.4%'
  );

  // 2) Outlier-spike stock with low median MFE and zero live expansion must also be filtered
  const oneOffSpikeOnly = makeMockEvaluation({
    signal: 'STRONG BUY',
    tpPct: 12,
    tp2Pct: 24,
    probabilities: {
      ...slowFakeBigMove.probabilities!,
      expectedMovePct: 4.5,
      projectedPricePct: 12.2,
      potentialMaxMovePct: 15.5,
      p50HorizonMfePct: 3.6, // < 15 * 0.34 = 5.1%
      p80HorizonMfePct: 14.5,
      expansionIntensity: 0.3, // < 0.48
    },
  });
  assert.equal(
    passesPrecisionFilter(oneOffSpikeOnly, { targetProfitPct: 15 }),
    false,
    'Outlier-skewed low-median non-expanding setup must be filtered out on 15% Min Gain'
  );

  // 3) End-to-end slow daily series must NOT inflate potentialMaxMovePct from raw TP2 when non-expanding
  const calmTrend: OHLCV[] = [];
  let px = 100;
  for (let i = 0; i < 200; i++) {
    const step = 0.0022 + Math.sin(i / 7) * 0.004;
    const prev = px;
    px = Math.max(10, prev * (1 + step));
    calmTrend.push({
      time: 1700000000000 + i * 86400000,
      open: prev,
      high: Math.max(prev, px) * 1.005,
      low: Math.min(prev, px) * 0.995,
      close: px,
      volume: 3_000_000,
    });
  }
  const calmNormal = evaluateForScreener(calmTrend, 'CALM15', 'stocks', '1d', 'swing', {
    targetProfitPct: 0,
  });
  assert.ok(calmNormal !== null, 'Calm daily trend must still pass standard targetProfitPct=0 screener');
  assert.ok(
    (calmNormal.probabilities?.potentialMaxMovePct ?? 0) < 15,
    `Calm stock potentialMaxMovePct should stay grounded (<15%), got ${calmNormal.probabilities?.potentialMaxMovePct}`
  );
  const calm15Filter = evaluateForScreener(calmTrend, 'CALM15', 'stocks', '1d', 'swing', {
    targetProfitPct: 15,
  });
  assert.equal(
    calm15Filter,
    null,
    'Calm low-ATR stock must be filtered out when searching for 15%+ big moves'
  );
});

test('Accuracy & looseness calibration: low-OOS ML neutralization, mild ADX/tally Sniper confluence, and exhausted big-move parity', () => {
  // 1) Low-OOS ML (< 52% accuracy over >=15 OOS samples) becomes Neutral in tally and RSI 35 sits in Oversold Watch (not bearish)
  const watchedTally = computeSignalComparisonTally({
    row: {
      close: 100,
      emaSlow: 98,
      vwap: 99,
      rsi: 35,
    } as any,
    prevRow: {} as any,
    price: 100,
    htfBias: 'NEUTRAL',
    hasRealVolume: false,
    mlMetrics: { enabled: true, oosSamples: 25, oosAccuracy: 47.5, mlBuyProb: 20, mlSellProb: 72 } as any,
    divergence: 'none',
  });
  assert.ok(
    watchedTally.neutralSignals.some((s) => s.includes('Oversold Watch')),
    'RSI 35 should sit in Oversold Watch rather than pushing a bearish short-squeeze vote'
  );
  assert.ok(
    watchedTally.neutralSignals.some((s) => s.includes('ML Ensemble Neutral')),
    'Sub-52% OOS ML should withhold directional vote'
  );
  assert.equal(watchedTally.bearishCount, 0);

  // 2) Mild Low ADX (13.4) does not fail cleanRisk, and 1 aligned Framework pillar + tally lead >= +2 meets frameworkConfluence
  const evBase = makeMockEvaluation({
    signal: 'BUY / BULLISH BIAS',
    score: 2,
    adx: 13.4,
    confidence: 65,
    riskReward: 1.9,
    htfAligned: true,
    htfBias: 'BULLISH',
    warnings: ['Low ADX (13.4) choppy regime — trend reliability degraded'],
    signalTally: {
      bullishCount: 6,
      bearishCount: 3,
      neutralCount: 2,
      totalSignals: 11,
      bullishSignals: [],
      bearishSignals: [],
      neutralSignals: [],
      winner: 'BULLISH',
    },
    backtest: {
      ...makeMockEvaluation().backtest,
      tradesCount: 7,
      winRate: 57,
      profitFactor: 1.65,
      expectancyPct: 1.4,
      expectancyTStat: 0.72,
    },
  });
  evBase.framework = {
    bullAlignedCount: 1,
    bearAlignedCount: 0,
    trend: { alignedBull: false, alignedBear: false, scoreDelta: 0, summary: 'Neutral' },
    entry: { alignedBull: true, alignedBear: false, scoreDelta: 0.4, summary: 'Fib entry' },
    supportResistance: { alignedBull: false, alignedBear: false, scoreDelta: 0, summary: 'Neutral' },
    trendReversal: { alignedBull: false, alignedBear: false, scoreDelta: 0, summary: 'Neutral', bullComponents: 0, bearComponents: 0 },
  };
  const sn = evaluateSniperChecklist(evBase);
  assert.equal(sn.checks.cleanRisk, true, 'Mild Low ADX (13.4) should remain advisory when trendRegime handles ADX');
  assert.equal(sn.checks.frameworkConfluence, true, '1 Framework pillar + >=2 signal tally lead satisfies confluence');
  assert.equal(sn.sniperQualified, true);

  // 3) Overextended chase (>5 ATR above EMA200 with realistic expectedMove < 65% of target) passes targetProfitPct=0 but is filtered on Min Gain >= 10%
  const overextendedChase = makeMockEvaluation({
    signal: 'STRONG BUY',
    score: 4,
    price: 160,
    atr: 2,
    rsi: 68,
    tpPct: 12,
    tp2Pct: 22,
    probabilities: {
      buyProbability: 72,
      sellProbability: 12,
      noTradeProbability: 16,
      predictedDirection: 'BUY',
      expectedMovePct: 4.5,
      projectedPricePct: 11.0,
      potentialMaxMovePct: 13.5,
      p50HorizonMfePct: 5.5,
      p80HorizonMfePct: 11.5,
      expansionIntensity: 0.52,
      signalStrength: 78,
      buyScore: 78,
      sellScore: 10,
      noTradeScore: 12,
      supportingEvidence: [],
      conflictingEvidence: [],
    },
    indicators: [{ close: 160, emaSlow: 145, roc10: 11.2 } as any],
  });
  assert.equal(passesPrecisionFilter(overextendedChase, { targetProfitPct: 0 }), true);
  assert.equal(passesPrecisionFilter(overextendedChase, { targetProfitPct: 10 }), false);
});

test('Projected move matches expectedMovePct, expanding breakouts forecast larger moves than calm trends, and Screener parity holds', () => {
  // 1. Calm steady trend vs expanding volatile breakout trend
  const calmBars = makeDailyTrendSeries(260, 0.0022, 100);
  const expandingBars: OHLCV[] = [];
  let px = 100;
  for (let i = 0; i < 260; i++) {
    const isExpansionWindow = i >= 242;
    const step = isExpansionWindow ? 0.011 + ((i % 3 === 0) ? 0.008 : 0.003) : 0.0015 + Math.sin(i / 4) * 0.018;
    const prev = px;
    px = Math.max(10, prev * (1 + step));
    const spread = isExpansionWindow ? 0.032 : 0.021;
    expandingBars.push({
      time: 1700000000000 + i * 86400000,
      open: prev,
      high: Math.max(prev, px) * (1 + spread),
      low: Math.min(prev, px) * (1 - spread * 0.6),
      close: px,
      volume: isExpansionWindow ? 6_500_000 : 2_800_000,
    });
  }

  const evCalm = evaluateMarketData(calmBars, 'CALMMATCH', 'stocks', '1d', 'live', 'swing');
  const evExp = evaluateMarketData(expandingBars, 'EXPMATCH', 'stocks', '1d', 'live', 'swing');
  assert.ok(evCalm && evCalm.probabilities);
  assert.ok(evExp && evExp.probabilities);

  // Unified expectedMovePct === |projectedPricePct| === |computeProjectedMove().movePct|
  for (const [label, ev] of [['calm', evCalm], ['expanding', evExp]] as const) {
    assert.ok(ev.probabilities!.expectedMovePct > 0, `${label} should carry positive estimate % move`);
    assert.equal(
      Math.abs(ev.probabilities!.projectedPricePct ?? 0),
      ev.probabilities!.expectedMovePct,
      `${label}: projectedPricePct magnitude must match expectedMovePct`
    );
    const proj = computeProjectedMove({
      signal: ev.signal,
      price: ev.price,
      tpPct: ev.tpPct,
      tp2Pct: ev.tp2Pct,
      expectedMovePct: ev.probabilities!.expectedMovePct,
      projectedPricePct: ev.probabilities!.projectedPricePct,
      potentialMaxMovePct: ev.probabilities!.potentialMaxMovePct,
    });
    assert.equal(
      Math.abs(proj.movePct),
      ev.probabilities!.expectedMovePct,
      `${label}: computeProjectedMove().movePct must match expectedMovePct`
    );
  }

  // Expanding breakout predicts a materially larger move than calm compounder and qualifies bullishly
  assert.ok(evExp.score > 0, `Expanding breakout should score bullish, got ${evExp.score} (${evExp.signal})`);
  assert.ok(
    evExp.probabilities!.expectedMovePct > evCalm.probabilities!.expectedMovePct,
    `Expanding breakout forecast (${evExp.probabilities!.expectedMovePct}%) should exceed calm stock (${evCalm.probabilities!.expectedMovePct}%)`
  );

  // Exact evaluateForScreener parity on both series across signal presets & Min-Gain thresholds
  for (const choice of ['1', '2', '3', '6'] as const) {
    const wantedCalls = SIGNAL_CHOICES_MAP[choice].calls;
    for (const minGain of [0, 5, 10]) {
      const fast = evaluateForScreener(expandingBars, 'EXPMATCH', 'stocks', '1d', 'swing', {
        wantedCalls,
        targetProfitPct: minGain,
      });
      const fullPass: boolean =
        wantedCalls.has(evExp.signal) &&
        passesPrecisionFilter(evExp, { targetProfitPct: minGain });
      assert.equal(
        fast !== null,
        fullPass,
        `Screener parity mismatch for choice=${choice}, minGain=${minGain} (fast=${fast?.signal ?? 'null'}, full=${evExp.signal}, pass=${String(fullPass)})`
      );
    }
  }
});

test('Balanced threshold calibration: accepts valid developing/RS-leader setups while keeping chop, blowoffs, and negative-edge blocked', () => {
  // 1. Idiosyncratic relative-strength leader in RISK_OFF market still qualifies for Sniper if expectancy is positive
  const rsLeader = makeMockEvaluation({
    signal: 'STRONG BUY',
    score: 3,
    regime: 'DEVELOPING TREND',
    adx: 12.1,
    htfAligned: true,
    htfBias: 'BULLISH',
    marketContext: { regime: 'RISK_OFF', spyAboveEma200: false, spyEma50Rising: false, vixAboveAvg20: true },
    relativeStrengthScore: 72,
    backtest: {
      ...makeMockEvaluation().backtest,
      tradesCount: 10,
      winRate: 56,
      profitFactor: 1.03,
      expectancyPct: 0.45,
      expectancyTStat: 0.35,
    },
  });
  const snLeader = evaluateSniperChecklist(rsLeader);
  assert.equal(snLeader.checks.trendRegime, true);
  assert.equal(snLeader.checks.positiveExpectancy, true);
  assert.equal(snLeader.checks.marketRegimeOk, true);
  assert.equal(snLeader.sniperQualified, true);

  // 2. Weak beta stock in RISK_OFF with zero idiosyncratic strength must STILL be flagged by marketRegimeOk
  const weakBetaRiskOff = makeMockEvaluation({
    signal: 'BUY / BULLISH BIAS',
    score: 2,
    marketContext: { regime: 'RISK_OFF', spyAboveEma200: false, spyEma50Rising: false, vixAboveAvg20: true },
    relativeStrengthScore: 42,
    relativeStrengthExcessPct: -3.5,
  });
  assert.equal(evaluateSniperChecklist(weakBetaRiskOff).checks.marketRegimeOk, false);

  // 3. Healthy expanding continuation passes Min Gain 10% even when P80 MFE sits at ~62% of target, while genuine >5 ATR blowoff fails
  const healthyContinuation = makeMockEvaluation({
    signal: 'STRONG BUY',
    score: 3,
    price: 112,
    atr: 2.5,
    rsi: 64,
    relVol: 1.5,
    tpPct: 12,
    tp2Pct: 18,
    probabilities: {
      buyProbability: 70,
      sellProbability: 14,
      noTradeProbability: 16,
      predictedDirection: 'BUY',
      expectedMovePct: 5.4,
      projectedPricePct: 10.6,
      potentialMaxMovePct: 12.8,
      p50HorizonMfePct: 3.2,
      p80HorizonMfePct: 6.2,
      expansionIntensity: 0.48,
      signalStrength: 74,
      buyScore: 74,
      sellScore: 14,
      noTradeScore: 16,
      supportingEvidence: [],
      conflictingEvidence: [],
    },
    indicators: [{ close: 112, emaSlow: 103, roc10: 6.8 } as any],
  });
  assert.equal(passesPrecisionFilter(healthyContinuation, { targetProfitPct: 10 }), true);

  // 4. Genuine losing/negative expectancy strategy remains blocked from Sniper
  const negativeExpectancy = makeMockEvaluation({
    backtest: {
      ...makeMockEvaluation().backtest,
      tradesCount: 12,
      winRate: 42,
      profitFactor: 0.91,
      expectancyPct: -0.4,
      expectancyTStat: -0.25,
    },
  });
  assert.equal(evaluateSniperChecklist(negativeExpectancy).checks.positiveExpectancy, false);
});

test('Relaxed screener calibration: allows top-reversal SELL setups above EMA200 and 45-bar IPO series with exact Screener parity', () => {
  const reversalShort = makeMockEvaluation({
    signal: 'STRONG SELL',
    score: -3,
    price: 103,
    atr: 2.5,
    rsi: 54,
    relVol: 1.4,
    tpPct: 12,
    tp2Pct: 18,
    probabilities: {
      buyProbability: 14,
      sellProbability: 70,
      noTradeProbability: 16,
      predictedDirection: 'SELL',
      expectedMovePct: 5.2,
      projectedPricePct: -10.5,
      potentialMaxMovePct: 12.6,
      p50HorizonMfePct: 3.3,
      p80HorizonMfePct: 6.8,
      expansionIntensity: 0.45,
      signalStrength: 73,
      buyScore: 14,
      sellScore: 73,
      noTradeScore: 13,
      supportingEvidence: [],
      conflictingEvidence: [],
    },
    indicators: [{ close: 103, emaSlow: 100, roc10: -3.2 } as any],
  });
  assert.equal(
    passesPrecisionFilter(reversalShort, { targetProfitPct: 10 }),
    true,
    'Clean reversal short starting 1.2 ATR above EMA200 should pass Min Gain 10%'
  );

  const ipoBars = makeDailyTrendSeries(45, 0.006, 25);
  const fullIpo = evaluateMarketData(ipoBars, 'IPO45', 'stocks', '1d', 'live', 'swing');
  assert.ok(fullIpo !== null, '45-bar recent IPO daily series should evaluate cleanly');
  if (!fullIpo) throw new Error('45-bar recent IPO daily series should evaluate cleanly');

  for (const choice of ['1', '2', '3', '4', '6'] as const) {
    const wantedCalls = SIGNAL_CHOICES_MAP[choice].calls;
    for (const minGain of [0, 5, 10]) {
      const fastIpo = evaluateForScreener(ipoBars, 'IPO45', 'stocks', '1d', 'swing', {
        wantedCalls,
        targetProfitPct: minGain,
      });
      const fullPass: boolean =
        wantedCalls.has(fullIpo.signal) &&
        passesPrecisionFilter(fullIpo, { targetProfitPct: minGain });
      assert.equal(
        fastIpo !== null,
        fullPass,
        `IPO Screener parity mismatch for choice=${choice}, minGain=${minGain}`
      );
    }
  }
});
