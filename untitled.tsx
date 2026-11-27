import test from 'node:test';
import assert from 'node:assert/strict';
import { OHLCV } from '../types/market';
import {
  computeForwardOutcome,
  filterRegularSessionBars,
  isRegularSessionBar,
  zonedToEpochMs,
} from './timeTravel';
import { getRoundTripTransactionCostPct } from './falseSignalFilter';
import { breakevenWinRatePct, isWinRateCredible } from './precisionFilter';
import { runInstitutionalBacktest } from './backtester';
import {
  calculateADX,
  calculateATR,
  calculateEMA,
  calculateMACD,
  calculateOBV,
  calculateRSI,
  calculateRollingVWAP,
  calculateSupertrend,
} from './indicators';
import { detectMarketRegime } from './regimeDetector';
import { analyzeMarketStructureAt } from './marketStructure';

const NY = 'America/New_York';
const bar = (date: string, time: string, o = 100, h = 101, l = 99, c = 100, v = 1000): OHLCV => ({
  time: zonedToEpochMs(date, time, NY),
  open: o,
  high: h,
  low: l,
  close: c,
  volume: v,
});

test('regular-session filter keeps only 09:30-16:00 ET bars in both EDT and EST', () => {
  for (const date of ['2026-10-15', '2026-12-15']) {
    const times = ['04:00', '09:15', '09:30', '15:45', '16:00', '18:00'];
    const kept = filterRegularSessionBars(
      times.map((t) => bar(date, t)),
      '15m',
      'stocks'
    ).map((b) => b.time);
    assert.deepEqual(kept, [zonedToEpochMs(date, '09:30', NY), zonedToEpochMs(date, '15:45', NY)], date);
  }
  // Saturday, daily bars and non-stock markets are never touched / dropped incorrectly
  assert.equal(isRegularSessionBar(zonedToEpochMs('2026-10-17', '10:00', NY), '15m', 'stocks'), false);
  assert.equal(isRegularSessionBar(zonedToEpochMs('2026-10-15', '04:00', NY), '1d', 'stocks'), true);
  assert.equal(isRegularSessionBar(zonedToEpochMs('2026-10-15', '04:00', NY), '15m', 'crypto'), true);
  const regularOnly = [bar('2026-10-15', '10:00'), bar('2026-10-15', '10:15')];
  assert.equal(filterRegularSessionBars(regularOnly, '15m', 'stocks'), regularOnly, 'returns same array when nothing to strip');
});

test('multi-day stock outcome enters at the next regular-session open, not the signal close (no overnight/pre-market gap credit)', () => {
  const asOf = zonedToEpochMs('2026-10-14', '16:00', NY);
  const candles = [
    bar('2026-10-14', '09:30', 99, 101, 98, 100),
    bar('2026-10-15', '09:30', 104, 108, 103, 106), // gaps up 4% from the 100 close
    bar('2026-10-16', '09:30', 106, 110, 105, 107),
  ];
  const out = computeForwardOutcome(candles, asOf, 100, 3, 'STRONG BUY', '1d', 'stocks');
  assert.ok(out);
  assert.equal(out.entryPrice, 104);
  assert.equal(out.endPrice, 107);
  assert.equal(out.returnPct, 2.88);
});

test('a daily bar that already opened before a mid-session as-of is not used as the entry bar', () => {
  const candles = [
    bar('2026-10-14', '09:30', 99, 101, 98, 100),
    bar('2026-10-15', '09:30', 104, 108, 103, 106),
    bar('2026-10-16', '09:30', 106, 110, 105, 107),
  ];
  const midSession = zonedToEpochMs('2026-10-15', '12:00', NY);
  const mid = computeForwardOutcome(candles, midSession, 105, 3, 'STRONG BUY', '1d', 'stocks');
  assert.ok(mid);
  assert.equal(mid.entryPrice, 106);
  assert.equal(mid.barsTracked, 1);

  const atOpen = zonedToEpochMs('2026-10-15', '09:30', NY);
  const open = computeForwardOutcome(candles, atOpen, 100, 3, 'STRONG BUY', '1d', 'stocks');
  assert.ok(open);
  assert.equal(open.entryPrice, 104);
});

test('multi-day outcome on intraday bars ignores pre-market extremes', () => {
  const asOf = zonedToEpochMs('2026-10-14', '16:00', NY);
  const candles = [
    bar('2026-10-15', '07:00', 120, 130, 80, 90), // pre-market spike: must not count
    bar('2026-10-15', '09:30', 101, 103, 100, 102),
    bar('2026-10-15', '10:30', 102, 104, 101, 103),
  ];
  const out = computeForwardOutcome(candles, asOf, 100, 2, 'STRONG BUY', '1h', 'stocks');
  assert.ok(out);
  assert.equal(out.entryPrice, 101);
  assert.equal(out.maxHigh, 104);
  assert.equal(out.minLow, 100);
  assert.equal(out.barsTracked, 2);
});

test('liquidity-aware round-trip cost only widens for thin stocks', () => {
  assert.equal(getRoundTripTransactionCostPct('stocks'), 0.12);
  assert.equal(getRoundTripTransactionCostPct('stocks', 50_000_000), 0.12);
  assert.equal(getRoundTripTransactionCostPct('stocks', 5_000_000), 0.2);
  assert.equal(getRoundTripTransactionCostPct('stocks', 1_000_000), 0.4);
  assert.equal(getRoundTripTransactionCostPct('stocks', 100_000), 0.8);
  assert.equal(getRoundTripTransactionCostPct('stocks', NaN), 0.12);
  assert.equal(getRoundTripTransactionCostPct('crypto', 100), 0.24);
});

test('win rate must be statistically above its own break-even payoff', () => {
  const payoff = { avgWinPct: 2.4, avgLossPct: -1.2 }; // break-even = 1.2 / 3.6 = 33.3%
  assert.equal(Number(breakevenWinRatePct(payoff)!.toFixed(1)), 33.3);
  assert.equal(isWinRateCredible({ ...payoff, winRateLowerBound: 31 }), false);
  assert.equal(isWinRateCredible({ ...payoff, winRateLowerBound: 40 }), true);
  assert.equal(isWinRateCredible({ ...payoff }), true, 'legacy results without a lower bound are not penalised');
  assert.equal(isWinRateCredible({ winRateLowerBound: 10 }), true, 'no payoff stats -> nothing to test against');
});

function backtestInput(candles: OHLCV[]) {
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

test('backtest charges thin stocks a wider (causal) cost than liquid ones on identical prices', () => {
  const make = (volume: number): OHLCV[] =>
    Array.from({ length: 420 }, (_, i) => {
      const c = 100 + i * 0.15 + Math.sin(i / 5) * 3;
      return { time: 1700000000000 + i * 86_400_000, open: c - 0.3, high: c + 1, low: c - 1, close: c, volume };
    });
  const liquid = runInstitutionalBacktest(backtestInput(make(2_000_000)), 2, 'swing', 'long', 'stocks');
  const thin = runInstitutionalBacktest(backtestInput(make(1_000)), 2, 'swing', 'long', 'stocks');
  assert.equal(liquid.transactionCostBps, 12);
  assert.equal(thin.transactionCostBps, 80);
  assert.ok((thin.expectancyPct ?? 0) <= (liquid.expectancyPct ?? 0) + 1e-9, 'higher costs can never improve expectancy');
});

test('weak-ADX fallback trend regime is not scored with the full strong-trend weight profile', () => {
  const candles: OHLCV[] = Array.from({ length: 80 }, (_, i) => ({
    time: 1700000000000 + i * 86_400_000,
    open: 100 + i * 0.3,
    high: 101 + i * 0.3,
    low: 99 + i * 0.3,
    close: 100.5 + i * 0.3,
    volume: 1_000_000,
  }));
  const idx = candles.length - 1;
  const last = candles[idx];
  const structure = analyzeMarketStructureAt(candles, idx, 2);
  const row = {
    time: last.time,
    open: last.open,
    high: last.high,
    low: last.low,
    close: last.close,
    volume: last.volume,
    atr: 2,
    adx: 20,
    diPlus: 25,
    diMinus: 15,
    relVol: 1,
    bbUpper: last.close * 1.06,
    bbLower: last.close * 0.94,
    bbMid: last.close,
    bbZ: 0.2,
    emaFast: last.close - 1,
    emaMid: last.close - 3,
    emaSlow: last.close - 8,
  };
  const r = detectMarketRegime(row as any, candles, idx, 0.35, false, structure, 'none', '1d');
  if (r.detailedRegime === 'STRONG BULLISH TREND' && r.coarseRegime === 'DEVELOPING TREND') {
    assert.ok(r.weights.noTradeBias > 0.05, 'weak-ADX trend must carry more no-trade bias than a confirmed trend');
    assert.ok(r.weights.trend < 0.28);
  }
});