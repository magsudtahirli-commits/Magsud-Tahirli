import {
  EvaluationResult,
  MarketType,
  SignalType,
  WatchlistItem,
  WatchlistNotification,
  WatchlistTriggerMode,
} from '../types/market';
import { resolveHoldingDuration } from './precisionFilter';
import { normalizeSymbol } from './universe';

export const WATCHLIST_TRIGGER_OPTIONS: {
  value: WatchlistTriggerMode;
  label: string;
  shortLabel: string;
}[] = [
  { value: 'ANY_CHANGE', label: 'Any Signal Change', shortLabel: 'Any Change' },
  { value: 'STRONG BUY', label: 'STRONG BUY', shortLabel: 'STRONG BUY' },
  { value: 'BUY / BULLISH BIAS', label: 'BUY / BULLISH BIAS', shortLabel: 'BUY' },
  { value: 'SELL / BEARISH BIAS', label: 'SELL / BEARISH BIAS', shortLabel: 'SELL' },
  { value: 'STRONG SELL', label: 'STRONG SELL', shortLabel: 'STRONG SELL' },
  { value: 'NEUTRAL / WAIT', label: 'NEUTRAL / WAIT', shortLabel: 'NEUTRAL' },
];

const VALID_TRIGGER_MODES = new Set<WatchlistTriggerMode>(
  WATCHLIST_TRIGGER_OPTIONS.map((o) => o.value)
);

export function normalizeWatchlistTriggerMode(raw: unknown): WatchlistTriggerMode {
  if (typeof raw === 'string') {
    const trimmed = raw.trim() as WatchlistTriggerMode;
    if (VALID_TRIGGER_MODES.has(trimmed)) return trimmed;
  }
  return 'ANY_CHANGE';
}

export function formatWatchlistTriggerLabel(mode: WatchlistTriggerMode): string {
  const found = WATCHLIST_TRIGGER_OPTIONS.find((o) => o.value === mode);
  return found ? found.label : 'Any Signal Change';
}

export function createWatchlistItem(input: {
  symbol: string;
  market: MarketType;
  holdDays: number;
  triggerMode?: WatchlistTriggerMode;
  nowIso?: string;
  id?: string;
}): WatchlistItem {
  const nowIso = input.nowIso || new Date().toISOString();
  const market: MarketType =
    input.market === 'crypto' || input.market === 'forex' ? input.market : 'stocks';
  const cleanSymbol = normalizeSymbol(input.symbol, market);
  const horizon = resolveHoldingDuration(input.holdDays);
  const triggerMode = normalizeWatchlistTriggerMode(input.triggerMode);

  return {
    id:
      input.id ||
      `wl_${cleanSymbol.replace(/[^A-Z0-9]/g, '')}_${market}_${horizon.holdDays}d_${Date.now()}`,
    symbol: cleanSymbol,
    market,
    holdDays: horizon.holdDays,
    triggerMode,
    paused: false,
    lastSignal: null,
    lastPrice: null,
    lastCheckedAt: null,
    createdAt: nowIso,
    lastNotifiedAt: null,
    lastNotifiedSignal: null,
  };
}

export function shouldTriggerWatchlistNotification(
  item: WatchlistItem,
  nextSignal: SignalType
): boolean {
  if (item.paused) return false;
  if (item.lastSignal === null) return false;
  if (nextSignal === item.lastSignal) return false;

  if (item.triggerMode === 'ANY_CHANGE') {
    return true;
  }
  return nextSignal === item.triggerMode;
}

function formatAlertPrice(price: number): string {
  if (!isFinite(price)) return '-';
  if (price >= 100) return `$${price.toFixed(2)}`;
  if (price >= 1) return `$${price.toFixed(2)}`;
  return `$${price.toFixed(4)}`;
}

export function evaluateWatchlistTransition(
  item: WatchlistItem,
  evaluation: Pick<EvaluationResult, 'signal' | 'price' | 'orderExecution'>,
  nowIso: string = new Date().toISOString()
): { updatedItem: WatchlistItem; notification: WatchlistNotification | null } {
  const triggered = shouldTriggerWatchlistNotification(item, evaluation.signal);
  const orderInstruction = evaluation.orderExecution?.instruction;
  const orderType = evaluation.orderExecution?.orderType;

  const updatedItem: WatchlistItem = {
    ...item,
    lastSignal: evaluation.signal,
    lastPrice: evaluation.price,
    lastOrderType: orderType,
    lastOrderInstruction: orderInstruction,
    lastCheckedAt: nowIso,
    lastNotifiedAt: triggered ? nowIso : item.lastNotifiedAt,
    lastNotifiedSignal: triggered ? evaluation.signal : item.lastNotifiedSignal ?? null,
  };

  if (!triggered) {
    return { updatedItem, notification: null };
  }

  const fromLabel = item.lastSignal ?? 'INITIAL';
  const modeNote =
    item.triggerMode === 'ANY_CHANGE'
      ? 'Any Signal Change'
      : `Target ${item.triggerMode}`;

  const notification: WatchlistNotification = {
    id: `wln_${item.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    watchlistId: item.id,
    symbol: item.symbol,
    market: item.market,
    holdDays: item.holdDays,
    triggerMode: item.triggerMode,
    fromSignal: item.lastSignal,
    toSignal: evaluation.signal,
    price: evaluation.price,
    orderInstruction,
    message: `${item.symbol} (${item.holdDays}d) changed ${fromLabel} -> ${evaluation.signal} @ ${formatAlertPrice(evaluation.price)} [${modeNote}]`,
    triggeredAt: nowIso,
    read: false,
  };

  return { updatedItem, notification };
}

export function buildTestWatchlistNotification(
  item?: WatchlistItem | null,
  nowIso: string = new Date().toISOString()
): WatchlistNotification {
  const targetItem =
    item ??
    createWatchlistItem({
      symbol: 'AAPL',
      market: 'stocks',
      holdDays: 14,
      triggerMode: 'ANY_CHANGE',
      nowIso,
      id: 'wl_test_sample',
    });

  const fromSignal: SignalType = targetItem.lastSignal ?? 'NEUTRAL / WAIT';
  let toSignal: SignalType;
  if (targetItem.triggerMode !== 'ANY_CHANGE') {
    toSignal = targetItem.triggerMode;
  } else {
    toSignal = fromSignal === 'STRONG BUY' ? 'SELL / BEARISH BIAS' : 'STRONG BUY';
  }

  const price =
    typeof targetItem.lastPrice === 'number' && isFinite(targetItem.lastPrice)
      ? targetItem.lastPrice
      : 185.0;

  return {
    id: `wln_test_${targetItem.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    watchlistId: targetItem.id,
    symbol: targetItem.symbol,
    market: targetItem.market,
    holdDays: targetItem.holdDays,
    triggerMode: targetItem.triggerMode,
    fromSignal,
    toSignal,
    price,
    orderInstruction: targetItem.lastOrderInstruction,
    message: `[TEST] ${targetItem.symbol} (${targetItem.holdDays}d) changed ${fromSignal} -> ${toSignal} @ ${formatAlertPrice(price)}`,
    triggeredAt: nowIso,
    read: false,
  };
}

