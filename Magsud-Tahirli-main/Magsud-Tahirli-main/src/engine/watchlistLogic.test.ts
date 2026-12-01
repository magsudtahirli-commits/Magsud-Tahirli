import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTestWatchlistNotification,
  createWatchlistItem,
  evaluateWatchlistTransition,
  formatWatchlistTriggerLabel,
  normalizeWatchlistTriggerMode,
  shouldTriggerWatchlistNotification,
} from './watchlistLogic';

test('createWatchlistItem normalizes symbol, market, holdDays, and triggerMode', () => {
  const item = createWatchlistItem({
    symbol: '  aapl ',
    market: 'stocks',
    holdDays: 14,
    triggerMode: 'STRONG BUY',
    nowIso: '2026-11-20T10:00:00.000Z',
    id: 'wl_1',
  });

  assert.equal(item.symbol, 'AAPL');
  assert.equal(item.market, 'stocks');
  assert.equal(item.holdDays, 14);
  assert.equal(item.triggerMode, 'STRONG BUY');
  assert.equal(item.lastSignal, null);
  assert.equal(item.paused, false);
});

test('first evaluation establishes baseline without triggering a change notification', () => {
  const item = createWatchlistItem({
    symbol: 'NVDA',
    market: 'stocks',
    holdDays: 14,
    triggerMode: 'ANY_CHANGE',
    id: 'wl_2',
  });

  const { updatedItem, notification } = evaluateWatchlistTransition(
    item,
    { signal: 'NEUTRAL / WAIT', price: 140.5 },
    '2026-11-20T10:01:00.000Z'
  );

  assert.equal(notification, null);
  assert.equal(updatedItem.lastSignal, 'NEUTRAL / WAIT');
  assert.equal(updatedItem.lastPrice, 140.5);
  assert.equal(updatedItem.lastNotifiedAt, null);
});

test('ANY_CHANGE triggers notification whenever signal changes and ignores unchanged polls', () => {
  const base = {
    ...createWatchlistItem({ symbol: 'BTC-USD', market: 'crypto', holdDays: 7, triggerMode: 'ANY_CHANGE', id: 'wl_3' }),
    lastSignal: 'NEUTRAL / WAIT' as const,
    lastPrice: 90000,
  };

  const unchanged = evaluateWatchlistTransition(base, { signal: 'NEUTRAL / WAIT', price: 90100 });
  assert.equal(unchanged.notification, null);

  const changed = evaluateWatchlistTransition(unchanged.updatedItem, {
    signal: 'STRONG BUY',
    price: 92500,
  });
  assert.ok(changed.notification);
  assert.equal(changed.notification?.fromSignal, 'NEUTRAL / WAIT');
  assert.equal(changed.notification?.toSignal, 'STRONG BUY');
  assert.match(changed.notification!.message, /BTC-USD/);
  assert.match(changed.notification!.message, /NEUTRAL \/ WAIT -> STRONG BUY/);
});

test('specific target signal triggers only when signal changes into that chosen signal', () => {
  const targetStrongBuy = {
    ...createWatchlistItem({ symbol: 'TSLA', market: 'stocks', holdDays: 14, triggerMode: 'STRONG BUY', id: 'wl_4' }),
    lastSignal: 'NEUTRAL / WAIT' as const,
    lastPrice: 250,
  };

  // Changes to BUY / BULLISH BIAS, not STRONG BUY -> must not fire
  const step1 = evaluateWatchlistTransition(targetStrongBuy, {
    signal: 'BUY / BULLISH BIAS',
    price: 255,
  });
  assert.equal(step1.notification, null);
  assert.equal(step1.updatedItem.lastSignal, 'BUY / BULLISH BIAS');

  // Now changes from BUY / BULLISH BIAS -> STRONG BUY -> must fire
  const step2 = evaluateWatchlistTransition(step1.updatedItem, {
    signal: 'STRONG BUY',
    price: 262,
  });
  assert.ok(step2.notification);
  assert.equal(step2.notification?.fromSignal, 'BUY / BULLISH BIAS');
  assert.equal(step2.notification?.toSignal, 'STRONG BUY');

  // Repeated check while already STRONG BUY -> must not re-fire
  const step3 = evaluateWatchlistTransition(step2.updatedItem, {
    signal: 'STRONG BUY',
    price: 263,
  });
  assert.equal(step3.notification, null);
});

test('paused items never trigger notifications', () => {
  const pausedItem = {
    ...createWatchlistItem({ symbol: 'MSFT', market: 'stocks', holdDays: 14, triggerMode: 'ANY_CHANGE', id: 'wl_5' }),
    paused: true,
    lastSignal: 'NEUTRAL / WAIT' as const,
  };

  assert.equal(shouldTriggerWatchlistNotification(pausedItem, 'STRONG BUY'), false);
  const { notification } = evaluateWatchlistTransition(pausedItem, {
    signal: 'STRONG BUY',
    price: 420,
  });
  assert.equal(notification, null);
});

test('normalizeWatchlistTriggerMode and formatWatchlistTriggerLabel handle valid and fallback modes', () => {
  assert.equal(normalizeWatchlistTriggerMode('STRONG SELL'), 'STRONG SELL');
  assert.equal(normalizeWatchlistTriggerMode('INVALID'), 'ANY_CHANGE');
  assert.equal(formatWatchlistTriggerLabel('ANY_CHANGE'), 'Any Signal Change');
  assert.equal(formatWatchlistTriggerLabel('BUY / BULLISH BIAS'), 'BUY / BULLISH BIAS');
});

test('buildTestWatchlistNotification generates realistic test alert for target, any-change, or sample ticker', () => {
  const sample = buildTestWatchlistNotification(undefined, '2026-11-20T10:50:00.000Z');
  assert.equal(sample.symbol, 'AAPL');
  assert.equal(sample.fromSignal, 'NEUTRAL / WAIT');
  assert.equal(sample.toSignal, 'STRONG BUY');
  assert.match(sample.message, /^\[TEST\] AAPL/);

  const targetItem = {
    ...createWatchlistItem({ symbol: 'NVDA', market: 'stocks', holdDays: 14, triggerMode: 'STRONG SELL', id: 'wl_t1' }),
    lastSignal: 'NEUTRAL / WAIT' as const,
    lastPrice: 138.4,
  };
  const specific = buildTestWatchlistNotification(targetItem, '2026-11-20T10:50:00.000Z');
  assert.equal(specific.symbol, 'NVDA');
  assert.equal(specific.toSignal, 'STRONG SELL');
  assert.equal(specific.price, 138.4);
  assert.match(specific.message, /NEUTRAL \/ WAIT -> STRONG SELL/);
});

