import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertNoFuture,
  buildAsOfPromptBlock,
  computeForwardOutcome,
  epochMsToZoned,
  formatAsOfTimestamp,
  getAsOfMs,
  INTERVAL_MS,
  nyWallClockToUtcMs,
  sliceCandlesAsOf,
  sliceMtfBundleAsOf,
  synthesizeIntradayDailyBar,
  timeTravelStore,
  zonedToEpochMs,
} from './timeTravel';
import { OHLCV } from '../types/market';

test('zonedToEpochMs & nyWallClockToUtcMs handle EST and EDT DST transitions accurately', () => {
  // Winter EST (UTC-5): 2026-01-15 09:30 NY -> 14:30 UTC
  const estMs = zonedToEpochMs('2026-01-15', '09:30', 'America/New_York');
  assert.equal(new Date(estMs).toISOString(), '2026-01-15T14:30:00.000Z');
  assert.equal(estMs, nyWallClockToUtcMs(2026, 1, 15, 9, 30));

  // Summer EDT (UTC-4): 2026-07-15 09:30 NY -> 13:30 UTC
  const edtMs = zonedToEpochMs('2026-07-15', '09:30', 'America/New_York');
  assert.equal(new Date(edtMs).toISOString(), '2026-07-15T13:30:00.000Z');
  assert.equal(edtMs, nyWallClockToUtcMs(2026, 7, 15, 9, 30));

  // Round-trip back to wall clock (with second-level precision)
  const rt = epochMsToZoned(edtMs, 'America/New_York');
  assert.deepEqual(rt, { date: '2026-07-15', time: '09:30:00' });

  // Sub-minute second-level round-trip
  const secMs = zonedToEpochMs('2026-07-15', '09:30:45', 'America/New_York');
  assert.equal(new Date(secMs).toISOString(), '2026-07-15T13:30:45.000Z');
  assert.deepEqual(epochMsToZoned(secMs, 'America/New_York'), { date: '2026-07-15', time: '09:30:45' });
});

test('sliceCandlesAsOf prevents stock daily bar look-ahead at 09:30 ET open vs 16:00 ET close', () => {
  // Yahoo stamps stock daily bars at 09:30 ET
  const day1 = nyWallClockToUtcMs(2026, 10, 14, 9, 30);
  const day2 = nyWallClockToUtcMs(2026, 10, 15, 9, 30);
  const day3 = nyWallClockToUtcMs(2026, 10, 16, 9, 30);

  const candles: OHLCV[] = [
    { time: day1, open: 100, high: 102, low: 99, close: 101, volume: 1000 },
    { time: day2, open: 101, high: 108, low: 100, close: 107, volume: 1500 }, // shouldn't leak at 09:30 or 12:00!
    { time: day3, open: 107, high: 110, low: 106, close: 109, volume: 1200 },
  ];

  // At 2026-10-15 09:30 ET, only Day 1 had closed at 16:00 ET on Oct 14
  const atDay2Open = zonedToEpochMs('2026-10-15', '09:30', 'America/New_York');
  const slicedOpen = sliceCandlesAsOf(candles, atDay2Open, '1d', 'stocks');
  assert.equal(slicedOpen.length, 1);
  assert.equal(slicedOpen[0].time, day1);
  assertNoFuture(slicedOpen, atDay2Open);

  // At 2026-10-15 12:00 ET, Day 2 daily close still hasn't occurred
  const atDay2Noon = zonedToEpochMs('2026-10-15', '12:00', 'America/New_York');
  const slicedNoon = sliceCandlesAsOf(candles, atDay2Noon, '1d', 'stocks');
  assert.equal(slicedNoon.length, 1);

  // At 2026-10-15 16:00 ET, Day 2 HAS closed
  const atDay2Close = zonedToEpochMs('2026-10-15', '16:00', 'America/New_York');
  const slicedClose = sliceCandlesAsOf(candles, atDay2Close, '1d', 'stocks');
  assert.equal(slicedClose.length, 2);
  assert.equal(slicedClose[1].time, day2);
});

test('sliceCandlesAsOf strictly excludes incomplete intraday bars', () => {
  const b0930 = zonedToEpochMs('2026-10-15', '09:30', 'America/New_York');
  const b0935 = zonedToEpochMs('2026-10-15', '09:35', 'America/New_York');
  const b0940 = zonedToEpochMs('2026-10-15', '09:40', 'America/New_York');

  const bars: OHLCV[] = [
    { time: b0930, open: 100, high: 101, low: 99, close: 100.5, volume: 500 },
    { time: b0935, open: 100.5, high: 102, low: 100, close: 101.5, volume: 600 },
    { time: b0940, open: 101.5, high: 103, low: 101, close: 102.5, volume: 700 },
  ];

  // Using numeric INTERVAL_MS or '5m' string: at 09:35, only 09:30 bar had closed
  assert.equal(sliceCandlesAsOf(bars, b0935, '5m', 'stocks').length, 1);
  assert.equal(sliceCandlesAsOf(bars, b0935, INTERVAL_MS['5m']).length, 1);

  // At 09:40, both 09:30 and 09:35 closed
  assert.equal(sliceCandlesAsOf(bars, b0940, '5m', 'stocks').length, 2);
});

test('assertNoFuture throws on future bars and passes on past bars', () => {
  const past = zonedToEpochMs('2026-10-14', '15:00', 'America/New_York');
  const asOf = zonedToEpochMs('2026-10-15', '09:30', 'America/New_York');
  const future = zonedToEpochMs('2026-10-15', '10:00', 'America/New_York');

  assert.doesNotThrow(() => assertNoFuture([{ time: past }], asOf));
  assert.throws(() => assertNoFuture([{ time: past }, { time: future }], asOf), /Look-ahead leak/);
});

test('synthesizeIntradayDailyBar builds partial mid-session candle strictly from morning closed bars', () => {
  const prevDaily = nyWallClockToUtcMs(2026, 10, 14, 9, 30);
  const b0930 = zonedToEpochMs('2026-10-15', '09:30', 'America/New_York');
  const b1030 = zonedToEpochMs('2026-10-15', '10:30', 'America/New_York');
  const b1400 = zonedToEpochMs('2026-10-15', '14:00', 'America/New_York');
  const asOfNoon = zonedToEpochMs('2026-10-15', '12:00', 'America/New_York');

  const slicedDaily: OHLCV[] = [
    { time: prevDaily, open: 100, high: 102, low: 99, close: 101, volume: 10000 },
  ];
  const intraday: OHLCV[] = [
    { time: b0930, open: 101, high: 103, low: 100.5, close: 102, volume: 3000 },
    { time: b1030, open: 102, high: 104, low: 101.5, close: 103.5, volume: 2500 },
    { time: b1400, open: 103.5, high: 120, low: 90, close: 95, volume: 9999 }, // afternoon bar MUST be ignored
  ];

  const slicedIntraday = sliceCandlesAsOf(intraday, asOfNoon, '1h', 'stocks');
  const combined = synthesizeIntradayDailyBar(slicedDaily, slicedIntraday, asOfNoon, 'stocks');
  assert.equal(combined.length, 2);
  assert.equal(combined[1].open, 101);
  assert.equal(combined[1].high, 104);
  assert.equal(combined[1].low, 100.5);
  assert.equal(combined[1].close, 103.5);
  assert.equal(combined[1].volume, 5500);
});

test('computeForwardOutcome verifies directional accuracy strictly on post-asOf bars using peak after open', () => {
  const t0 = nyWallClockToUtcMs(2026, 10, 14, 9, 30);
  const t1 = nyWallClockToUtcMs(2026, 10, 15, 9, 30);
  const t2 = nyWallClockToUtcMs(2026, 10, 16, 9, 30);
  const asOf = zonedToEpochMs('2026-10-14', '16:00', 'America/New_York');

  const fullCandles: OHLCV[] = [
    { time: t0, open: 98, high: 101, low: 97, close: 100, volume: 1000 },
    { time: t1, open: 100, high: 104, low: 100, close: 103, volume: 1100 },
    { time: t2, open: 103, high: 108, low: 102, close: 106, volume: 1200 },
  ];

  const buyOutcome = computeForwardOutcome(fullCandles, asOf, 100, 3, 'STRONG BUY', '1d', 'stocks');
  assert.ok(buyOutcome);
  assert.equal(buyOutcome.returnPct, 6);
  assert.equal(buyOutcome.maxGainPct, 8);
  assert.equal(buyOutcome.maxDrawdownPct, 0);
  assert.equal(buyOutcome.directionalHit, true);

  // Price never dipped below 100 entry -> SELL missed
  const sellOutcome = computeForwardOutcome(fullCandles, asOf, 100, 3, 'STRONG SELL', '1d', 'stocks');
  assert.ok(sellOutcome);
  assert.equal(sellOutcome.directionalHit, false);

  // BUY hits when stock rallies above entry after open even if it later fades to close negative
  const fadedBuyCandles: OHLCV[] = [
    { time: t0, open: 98, high: 101, low: 97, close: 100, volume: 1000 },
    { time: t1, open: 100, high: 107, low: 96, close: 97, volume: 1100 },
  ];
  const fadedBuy = computeForwardOutcome(fadedBuyCandles, asOf, 100, 1, 'STRONG BUY', '1d', 'stocks');
  assert.ok(fadedBuy);
  assert.equal(fadedBuy.returnPct, -3);
  assert.equal(fadedBuy.maxGainPct, 7);
  assert.equal(fadedBuy.directionalHit, true);
});

test('timeTravelStore, buildAsOfPromptBlock, and sliceMtfBundleAsOf behave deterministically', () => {
  timeTravelStore.reset();
  assert.equal(getAsOfMs(timeTravelStore.getSnapshot()), null);

  timeTravelStore.set({ enabled: true, date: '2026-10-15', time: '09:30:00', timezone: 'America/New_York' });
  const asOf = getAsOfMs(timeTravelStore.getSnapshot());
  assert.ok(asOf !== null);

  const prompt = buildAsOfPromptBlock(asOf, 'America/New_York');
  assert.ok(prompt.includes('2026-10-15 09:30:00 (America/New_York)'));
  assert.ok(prompt.includes('Do NOT use any knowledge of events, prices, earnings, or news after this moment'));

  const formatted = formatAsOfTimestamp(asOf!, 'America/New_York');
  assert.ok(formatted.includes('2026-10-15 09:30:00'));

  // MTF slicer keeps only feeds with >= 20 bars before asOf
  const fakeHourly: OHLCV[] = Array.from({ length: 30 }, (_, i) => ({
    time: asOf! - (30 - i) * 3_600_000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 1000,
  }));
  const mtf = sliceMtfBundleAsOf({ '1h': fakeHourly }, asOf!, 'stocks');
  assert.ok(mtf['1h'] && mtf['1h'].length === 30);

  timeTravelStore.reset();
  assert.equal(getAsOfMs(timeTravelStore.getSnapshot()), null);
  assert.equal(buildAsOfPromptBlock(null, 'America/New_York'), '');
});

test('computeForwardOutcome ignores pre-market/after-hours and evaluates same-day HIT/MISS by highest point after market open', () => {
  const pre0700 = zonedToEpochMs('2026-10-15', '07:00', 'America/New_York');
  const pre0915 = zonedToEpochMs('2026-10-15', '09:15', 'America/New_York');
  const rth0930 = zonedToEpochMs('2026-10-15', '09:30', 'America/New_York');
  const rth1200 = zonedToEpochMs('2026-10-15', '12:00', 'America/New_York');
  const rth1545 = zonedToEpochMs('2026-10-15', '15:45', 'America/New_York');
  const ah1600 = zonedToEpochMs('2026-10-15', '16:00', 'America/New_York');
  const ah1800 = zonedToEpochMs('2026-10-15', '18:00', 'America/New_York');
  const next0930 = zonedToEpochMs('2026-10-16', '09:30', 'America/New_York');

  const intradayCandles: OHLCV[] = [
    // Massive pre-market gap from prior close 100 -> 110 (MUST be ignored in same-day move)
    { time: pre0700, open: 101, high: 108, low: 95, close: 106, volume: 200 },
    { time: pre0915, open: 106, high: 115, low: 105, close: 110, volume: 300 },
    // Regular session: Opens @ 110.00, High 122.00, Low 110.00, Closes @ 105.00 (-4.55% at close, +10.91% peak after open)
    { time: rth0930, open: 110, high: 114, low: 110, close: 113, volume: 2000 },
    { time: rth1200, open: 113, high: 122, low: 112, close: 118, volume: 2500 },
    { time: rth1545, open: 118, high: 119, low: 104, close: 105, volume: 3000 },
    // After-hours volatility & next day MUST be ignored
    { time: ah1600, open: 105, high: 140, low: 80, close: 90, volume: 500 },
    { time: ah1800, open: 90, high: 95, low: 85, close: 88, volume: 400 },
    { time: next0930, open: 88, high: 92, low: 82, close: 84, volume: 1800 },
  ];

  // Evaluated during pre-market at 08:00 ET:
  // Even though session closed below market open (105 vs 110 = -4.55%), the highest point after open
  // reached 122 (+10.91%), so BUY is a HIT!
  const asOfPremarket = zonedToEpochMs('2026-10-15', '08:00', 'America/New_York');
  const outcomeFromPremarket = computeForwardOutcome(
    intradayCandles,
    asOfPremarket,
    100,
    0,
    'STRONG BUY',
    '15m',
    'stocks'
  );
  assert.ok(outcomeFromPremarket);
  assert.equal(outcomeFromPremarket.holdDays, 0);
  assert.equal(outcomeFromPremarket.barsTracked, 3);
  assert.equal(outcomeFromPremarket.entryPrice, 110);
  assert.equal(outcomeFromPremarket.endPrice, 105);
  assert.equal(outcomeFromPremarket.maxHigh, 122);
  assert.equal(outcomeFromPremarket.returnPct, -4.55);
  assert.equal(outcomeFromPremarket.maxGainPct, Number((((122 - 110) / 110) * 100).toFixed(2)));
  assert.equal(outcomeFromPremarket.directionalHit, true);

  // If a stock opens at 110 and NEVER goes above 110 after open, BUY is a MISS
  const neverAboveOpen: OHLCV[] = [
    { time: rth0930, open: 110, high: 110, low: 107, close: 108, volume: 2000 },
    { time: rth1200, open: 108, high: 109.5, low: 106, close: 109, volume: 2500 },
  ];
  const missedBuy = computeForwardOutcome(neverAboveOpen, asOfPremarket, 100, 0, 'STRONG BUY', '15m', 'stocks');
  assert.ok(missedBuy);
  assert.equal(missedBuy.maxHigh, 110);
  assert.equal(missedBuy.maxGainPct, 0);
  assert.equal(missedBuy.directionalHit, false);

  // Also test SELL when price stays at/above open (110+) after open -> SELL MISS
  const alwaysAboveOpen: OHLCV[] = [
    { time: rth0930, open: 110, high: 114, low: 110, close: 113, volume: 2000 },
    { time: rth1200, open: 113, high: 122, low: 112, close: 118, volume: 2500 },
  ];
  const asOfOpen = zonedToEpochMs('2026-10-15', '09:30', 'America/New_York');
  const outcomeSellMiss = computeForwardOutcome(alwaysAboveOpen, asOfOpen, 110, 0, 'STRONG SELL', '15m', 'stocks');
  assert.ok(outcomeSellMiss);
  assert.equal(outcomeSellMiss.entryPrice, 110);
  assert.equal(outcomeSellMiss.directionalHit, false);

  // Mid-session evaluation at 12:00 ET excludes earlier 09:30 bar and evaluates against 12:00 entryPrice
  const asOfNoon = zonedToEpochMs('2026-10-15', '12:00', 'America/New_York');
  const middayOutcome = computeForwardOutcome(intradayCandles, asOfNoon, 113, 0, 'STRONG BUY', '15m', 'stocks');
  assert.ok(middayOutcome);
  assert.equal(middayOutcome.barsTracked, 2); // 12:00 and 15:45 bars only
  assert.equal(middayOutcome.entryPrice, 113);
  assert.equal(middayOutcome.maxHigh, 122);
  assert.equal(middayOutcome.directionalHit, true);

  // Daily bars on same-day stocks also evaluate highest point vs open
  const d0 = nyWallClockToUtcMs(2026, 10, 14, 9, 30);
  const d1 = nyWallClockToUtcMs(2026, 10, 15, 9, 30);
  const dailyCandles: OHLCV[] = [
    { time: d0, open: 99, high: 102, low: 98, close: 100, volume: 10000 },
    { time: d1, open: 105, high: 118, low: 104, close: 102, volume: 12000 },
  ];
  const dailySameDay = computeForwardOutcome(dailyCandles, asOfPremarket, 100, 0, 'STRONG BUY', '1d', 'stocks');
  assert.ok(dailySameDay);
  assert.equal(dailySameDay.entryPrice, 105);
  assert.equal(dailySameDay.endPrice, 102);
  assert.equal(dailySameDay.maxHigh, 118);
  assert.equal(dailySameDay.directionalHit, true);
});


