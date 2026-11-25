import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateMarketData,
  evaluateForScreener,
} from './indicators';
import { validateAndCleanCandles } from './dataValidation';
import { analyzeMultiTimeframe } from './mtfAnalyzer';
import { DEFAULT_MIN_WIN_RATE, passesPrecisionFilter } from './precisionFilter';
import { SIGNAL_CHOICES_MAP, buildScreenerRow } from './screenerEngine';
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

function assertEvaluationParity(full: EvaluationResult, fast: EvaluationResult, label: string) {
  assert.equal(fast.signal, full.signal, `${label}: signal`);
  assert.equal(fast.score, full.score, `${label}: score`);
  assert.equal(fast.rawScore, full.rawScore, `${label}: rawScore`);
  assert.equal(fast.confidence, full.confidence, `${label}: confidence`);
  assert.equal(fast.grade, full.grade, `${label}: grade`);
  assert.equal(fast.regime, full.regime, `${label}: regime`);
  assert.equal(fast.detailedRegime, full.detailedRegime, `${label}: detailedRegime`);
  assert.equal(fast.adx, full.adx, `${label}: adx`);
  assert.equal(fast.rsi, full.rsi, `${label}: rsi`);
  assert.equal(fast.atr, full.atr, `${label}: atr`);
  assert.equal(fast.htfBias, full.htfBias, `${label}: htfBias`);
  assert.equal(fast.htfAligned, full.htfAligned, `${label}: htfAligned`);
  assert.equal(fast.takeProfit, full.takeProfit, `${label}: takeProfit`);
  assert.equal(fast.takeProfit2, full.takeProfit2, `${label}: takeProfit2`);
  assert.equal(fast.stopLoss, full.stopLoss, `${label}: stopLoss`);
  assert.equal(fast.riskReward, full.riskReward, `${label}: riskReward`);
  assert.deepEqual(fast.probabilities, full.probabilities, `${label}: probabilities`);
  assert.deepEqual(fast.mlMetrics, full.mlMetrics, `${label}: mlMetrics`);
  assert.deepEqual(fast.backtest, full.backtest, `${label}: backtest`);
  assert.deepEqual(fast.orderExecution, full.orderExecution, `${label}: orderExecution`);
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
      symbol: 'BTC-USD',
      market: 'crypto',
      tf: '1d',
      style: 'swing',
      candles: buildCandles(250, 86400000, (i, prev) => {
        const c = 42000 + i * 160 + Math.sin(i / 5) * 1100;
        return { o: prev, h: Math.max(prev, c) + 450, l: Math.min(prev, c) - 400, c, v: 25_000 };
      }),
    },
    {
      symbol: 'EURUSD=X',
      market: 'forex',
      tf: '1h',
      style: 'daytrade',
      candles: buildCandles(320, 3600000, (i, prev) => {
        const c = 1.05 + i * 0.00025 + Math.sin(i / 5) * 0.0014;
        return { o: prev, h: Math.max(prev, c) + 0.0005, l: Math.min(prev, c) - 0.0005, c, v: 0 };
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
    { choice: '1', mode: 'sniper', minConfidence: 0, minWinRate: DEFAULT_MIN_WIN_RATE, targetProfitPct: 0 },
    { choice: '2', mode: 'sniper', minConfidence: 0, minWinRate: DEFAULT_MIN_WIN_RATE, targetProfitPct: 0 },
    { choice: '3', mode: 'sniper', minConfidence: 0, minWinRate: DEFAULT_MIN_WIN_RATE, targetProfitPct: 0 },
    { choice: '4', mode: 'sniper', minConfidence: 0, minWinRate: DEFAULT_MIN_WIN_RATE, targetProfitPct: 0 },
    { choice: '6', mode: 'sniper', minConfidence: 70, minWinRate: 50, targetProfitPct: 5 },
    { choice: '6', mode: 'standard', minConfidence: 0, minWinRate: 0, targetProfitPct: 0 },
    { choice: '5', mode: 'standard', minConfidence: 0, minWinRate: 0, targetProfitPct: 0 },
    { choice: '7', mode: 'sniper', minConfidence: 0, minWinRate: DEFAULT_MIN_WIN_RATE, targetProfitPct: 0 },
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
          wantedCalls.has(fullEv.signal) && passesPrecisionFilter(fullEv, criteria);
        const fastEv = evaluateForScreener(sc.candles, sc.symbol, sc.market, sc.tf, sc.style, criteria);

        const label = `${sc.symbol} r=${round} choice=${combo.choice} mode=${combo.mode} tp>=${combo.targetProfitPct}`;
        assert.equal(fastEv !== null, expectedPass, `Pass/fail mismatch for ${label}`);

        if (expectedPass && fastEv) {
          matchedAtLeastOnce++;
          assertEvaluationParity(fullEv, fastEv, label);
          assert.deepEqual(
            buildScreenerRow(fastEv, undefined, combo.choice, { minWinRate: combo.minWinRate, minAbsScore }),
            buildScreenerRow(fullEv, undefined, combo.choice, { minWinRate: combo.minWinRate, minAbsScore }),
            `ScreenerRow mismatch for ${label}`
          );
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
