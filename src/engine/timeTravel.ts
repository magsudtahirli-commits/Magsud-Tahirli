// Backtest "time travel": pin the whole app (data + AI) to a past date/time.
// Zero external dependencies. Safe to import from both the client and server.ts.

import { ForwardOutcomeReport, MarketType, OHLCV, SignalType, Timeframe, TimeZoneMode } from '../types/market';
import { TIMEFRAME_MS } from './dataValidation';

export type MarketTimezone =
  | 'America/New_York'
  | 'America/Chicago'
  | 'America/Los_Angeles'
  | 'Europe/London'
  | 'Asia/Tokyo'
  | 'UTC';

export interface TimeTravelState {
  enabled: boolean;
  date: string; // "YYYY-MM-DD"
  time: string; // "HH:mm:ss" 24h
  timezone: MarketTimezone;
}

export const DEFAULT_TIME_TRAVEL: TimeTravelState = {
  enabled: false,
  date: '',
  time: '09:30:00',
  timezone: 'America/New_York',
};

export const INTERVAL_MS: Record<string, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
  '1wk': 604_800_000,
};

/* ----------------------------- timezone math ----------------------------- */

const NY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function getNyParts(utcMs: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = NY_FORMATTER.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = parseInt(p.value, 10);
    }
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second,
  };
}

const TZ_OFFSET_DTF_CACHE = new Map<string, Intl.DateTimeFormat>();
const ZONED_CA_DTF_CACHE = new Map<string, Intl.DateTimeFormat>();

function getTzOffsetFormatter(timeZone: string): Intl.DateTimeFormat {
  let dtf = TZ_OFFSET_DTF_CACHE.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    TZ_OFFSET_DTF_CACHE.set(timeZone, dtf);
  }
  return dtf;
}

function getZonedCaFormatter(timeZone: string): Intl.DateTimeFormat {
  let dtf = ZONED_CA_DTF_CACHE.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    ZONED_CA_DTF_CACHE.set(timeZone, dtf);
  }
  return dtf;
}

function tzOffsetMs(utcMs: number, timeZone: string): number {
  const dtf = getTzOffsetFormatter(timeZone);
  const p: Record<string, number> = {};
  for (const part of dtf.formatToParts(new Date(utcMs))) {
    if (part.type !== 'literal') p[part.type] = parseInt(part.value, 10);
  }
  const hour = p.hour === 24 ? 0 : p.hour;
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, hour, p.minute, p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Convert a wall-clock date+time in a timezone to epoch milliseconds (DST-safe). Supports HH:mm and HH:mm:ss. */
export function zonedToEpochMs(date: string, time: string, timeZone: string): number {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec((date || '').trim());
  if (!dateMatch) return NaN;
  const y = Number(dateMatch[1]);
  const m = Number(dateMatch[2]);
  const d = Number(dateMatch[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return NaN;

  const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec((time || '09:30:00').trim());
  if (!timeMatch) return NaN;
  const hh = Number(timeMatch[1]);
  const mm = Number(timeMatch[2]);
  const ss = timeMatch[3] !== undefined ? Number(timeMatch[3]) : 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return NaN;

  const guess = Date.UTC(y, m - 1, d, hh, mm, ss);
  const off1 = tzOffsetMs(guess, timeZone);
  let result = guess - off1;
  const off2 = tzOffsetMs(result, timeZone);
  if (off2 !== off1) result = guess - off2;
  return result;
}

/** Epoch ms -> { date, time } wall-clock in a timezone (down to seconds HH:mm:ss). */
export function epochMsToZoned(ms: number, timeZone: string): { date: string; time: string } {
  const dtf = getZonedCaFormatter(timeZone);
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(new Date(ms))) p[part.type] = part.value;
  const hour = p.hour === '24' ? '00' : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}:${p.second}` };
}

/**
 * Converts a New York (America/New_York) wall-clock date & time into exact UTC epoch milliseconds,
 * handling EST/EDT daylight saving transitions accurately.
 */
export function nyWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number = 0
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const p1 = getNyParts(targetAsUtc);
  const wall1AsUtc = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second, 0);
  const cand1 = targetAsUtc - (wall1AsUtc - targetAsUtc);

  const p2 = getNyParts(cand1);
  const wall2AsUtc = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second, 0);
  return targetAsUtc - (wall2AsUtc - cand1);
}

/**
 * Parses YYYY-MM-DD and HH:MM strings in the chosen timezone into UTC epoch ms.
 */
export function parseAsOfDateTime(
  dateStr: string,
  timeStr: string = '09:30:00',
  timezone: TimeZoneMode | MarketTimezone | string = 'America/New_York'
): number | null {
  if (timezone === 'LOCAL') {
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
    if (!dateMatch) return null;
    const year = parseInt(dateMatch[1], 10);
    const month = parseInt(dateMatch[2], 10);
    const day = parseInt(dateMatch[3], 10);
    const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec((timeStr || '09:30:00').trim());
    const hour = timeMatch ? parseInt(timeMatch[1], 10) : 9;
    const minute = timeMatch ? parseInt(timeMatch[2], 10) : 30;
    const second = timeMatch && timeMatch[3] !== undefined ? parseInt(timeMatch[3], 10) : 0;
    const ms = new Date(year, month - 1, day, hour, minute, second, 0).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const resolvedTz = timezone === 'ET' ? 'America/New_York' : timezone;
  const ms = zonedToEpochMs(dateStr, timeStr, resolvedTz);
  return Number.isFinite(ms) ? ms : null;
}

export function formatAsOfTimestamp(
  asOfMs: number,
  timezone: TimeZoneMode | MarketTimezone | string = 'America/New_York'
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  if (timezone === 'LOCAL') {
    const d = new Date(asOfMs);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} Local`;
  }
  const resolvedTz = timezone === 'ET' ? 'America/New_York' : timezone;
  try {
    const z = epochMsToZoned(asOfMs, resolvedTz);
    const label = resolvedTz === 'America/New_York' ? 'ET' : resolvedTz;
    return `${z.date} ${z.time} (${label})`;
  } catch {
    const ny = getNyParts(asOfMs);
    return `${ny.year}-${pad(ny.month)}-${pad(ny.day)} ${pad(ny.hour)}:${pad(ny.minute)}:${pad(ny.second)} ET`;
  }
}

/* ------------------------------- the store ------------------------------- */

const STORAGE_KEY = 'carbon.timeTravel.v1';

function load(): TimeTravelState {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_TIME_TRAVEL };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TIME_TRAVEL };
    return { ...DEFAULT_TIME_TRAVEL, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_TIME_TRAVEL };
  }
}

let state: TimeTravelState = load();
const listeners = new Set<() => void>();

function emit() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export const timeTravelStore = {
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  getSnapshot(): TimeTravelState {
    return state;
  },
  set(patch: Partial<TimeTravelState>) {
    state = { ...state, ...patch };
    emit();
  },
  reset() {
    state = { ...DEFAULT_TIME_TRAVEL };
    emit();
  },
};

/** Current as-of timestamp in epoch ms, or null when running live. */
export function getAsOfMs(s: TimeTravelState = state): number | null {
  if (!s.enabled || !s.date || !s.time) return null;
  const ms = zonedToEpochMs(s.date, s.time, s.timezone);
  return Number.isFinite(ms) ? ms : null;
}

/** The "now" every part of the app should use. Replaces Date.now(). */
export function appNow(s: TimeTravelState = state): number {
  return getAsOfMs(s) ?? Date.now();
}

/** Payload to send to the server with every analysis/data request. */
export function asOfPayload(s: TimeTravelState = state): { asOf: number | null; asOfTimezone: MarketTimezone } {
  return { asOf: getAsOfMs(s), asOfTimezone: s.timezone };
}

/* ------------------------ look-ahead-safe data slicing ------------------------ */

function toMs(t: number): number {
  return t < 1e12 ? t * 1000 : t; // accepts seconds or milliseconds
}

function getStockNyCloseForBar(barTimeMs: number, isDaily: boolean): number {
  const d = new Date(barTimeMs);
  if (isDaily && d.getUTCHours() === 0 && d.getUTCMinutes() === 0) {
    return nyWallClockToUtcMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 16, 0);
  }
  const ny = getNyParts(barTimeMs);
  return nyWallClockToUtcMs(ny.year, ny.month, ny.day, 16, 0);
}

/**
 * Returns the exact timestamp when an OHLCV candle closes so zero future intrabar high/low/close can leak before completion.
 */
export function getCandleCloseMs(barTimeMs: number, timeframe: Timeframe, market: MarketType): number {
  if (timeframe === '1d') {
    if (market === 'stocks') {
      return getStockNyCloseForBar(barTimeMs, true);
    }
    return barTimeMs + 24 * 60 * 60 * 1000;
  }
  const tfMs = TIMEFRAME_MS[timeframe] || TIMEFRAME_MS['1h'];
  if (market === 'stocks' && timeframe !== '4h') {
    const nyClose = getStockNyCloseForBar(barTimeMs, false);
    if (barTimeMs <= nyClose) {
      return Math.min(barTimeMs + tfMs, nyClose);
    }
  }
  return barTimeMs + tfMs;
}

/**
 * Keep only candles that had fully CLOSED by `asOf`.
 * Accepts either a named `Timeframe` + `MarketType` (handling stock daily 09:30 -> 16:00 ET close)
 * or a raw numeric `intervalMs` step. Pass `asOf = null` to return the candles untouched (live mode).
 */
export function sliceCandlesAsOf<T>(
  candles: T[],
  asOf: number | null,
  timeframeOrIntervalMs: Timeframe | number,
  marketOrGetTime: MarketType | ((c: T) => number) = 'stocks',
  getTimeArg: (c: T) => number = (c: any) => c.time ?? c.t ?? c.timestamp ?? c.date
): T[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  if (asOf == null) return candles;

  const getTime = typeof marketOrGetTime === 'function' ? marketOrGetTime : getTimeArg;
  if (typeof timeframeOrIntervalMs === 'number') {
    const intervalMs = timeframeOrIntervalMs;
    return candles.filter((c) => toMs(getTime(c)) + intervalMs <= asOf);
  }

  const market = typeof marketOrGetTime === 'string' ? marketOrGetTime : 'stocks';
  const timeframe = timeframeOrIntervalMs;
  let end = candles.length;
  while (end > 0 && getCandleCloseMs(toMs(getTime(candles[end - 1])), timeframe, market) > asOf) {
    end--;
  }
  return candles.slice(0, end);
}

/** Guard: throws if any candle opens in the future relative to asOf. */
export function assertNoFuture<T>(
  candles: T[],
  asOf: number | null,
  getTime: (c: T) => number = (c: any) => c.time ?? c.t ?? c.timestamp ?? c.date
): void {
  if (asOf == null) return;
  for (const c of candles) {
    if (toMs(getTime(c)) > asOf) {
      throw new Error('Look-ahead leak: candle is after the as-of time');
    }
  }
}

/**
 * Returns true if `asOfMs` falls strictly inside a US regular trading session (weekday, 09:30–16:00 ET).
 */
export function isStockRthMidSession(asOfMs: number): boolean {
  if (!Number.isFinite(asOfMs)) return false;
  const nyNow = getNyParts(asOfMs);
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
  }).format(new Date(asOfMs));
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const todayOpenMs = nyWallClockToUtcMs(nyNow.year, nyNow.month, nyNow.day, 9, 30);
  const todayCloseMs = nyWallClockToUtcMs(nyNow.year, nyNow.month, nyNow.day, 16, 0);
  return asOfMs > todayOpenMs && asOfMs < todayCloseMs;
}

/**
 * If `asOfMs` falls mid-session on a stock trading day (e.g. 12:00 ET) and closed intraday bars
 * exist between 09:30 ET and `asOfMs`, constructs that morning's partial daily candle strictly from
 * closed intraday bars <= `asOfMs` (zero afternoon look-ahead).
 */
export function synthesizeIntradayDailyBar(
  slicedDaily: OHLCV[],
  slicedIntraday: OHLCV[] | undefined,
  asOfMs: number,
  market: MarketType
): OHLCV[] {
  if (market !== 'stocks' || !slicedIntraday || slicedIntraday.length === 0 || slicedDaily.length === 0) {
    return slicedDaily;
  }
  const nyNow = getNyParts(asOfMs);
  const todayOpenMs = nyWallClockToUtcMs(nyNow.year, nyNow.month, nyNow.day, 9, 30);
  const todayCloseMs = nyWallClockToUtcMs(nyNow.year, nyNow.month, nyNow.day, 16, 0);
  if (asOfMs <= todayOpenMs || asOfMs >= todayCloseMs) {
    return slicedDaily;
  }

  const lastDaily = slicedDaily[slicedDaily.length - 1];
  const lastDailyNy = getNyParts(lastDaily.time);
  if (
    lastDailyNy.year === nyNow.year &&
    lastDailyNy.month === nyNow.month &&
    lastDailyNy.day === nyNow.day
  ) {
    return slicedDaily;
  }

  const todayBars = slicedIntraday.filter((b) => b.time >= todayOpenMs && b.time < asOfMs);
  if (todayBars.length === 0) return slicedDaily;

  let hi = -Infinity;
  let lo = Infinity;
  let vol = 0;
  for (const b of todayBars) {
    if (b.high > hi) hi = b.high;
    if (b.low < lo) lo = b.low;
    vol += b.volume;
  }

  const syntheticToday: OHLCV = {
    time: todayOpenMs,
    open: todayBars[0].open,
    high: hi,
    low: lo,
    close: todayBars[todayBars.length - 1].close,
    volume: vol,
  };
  return [...slicedDaily, syntheticToday];
}

export function sliceMtfBundleAsOf(
  bundle: Partial<Record<Timeframe, OHLCV[]>>,
  asOfMs: number,
  market: MarketType
): Partial<Record<Timeframe, OHLCV[]>> {
  const sliced: Partial<Record<Timeframe, OHLCV[]>> = {};
  for (const [tfKey, bars] of Object.entries(bundle) as Array<[Timeframe, OHLCV[] | undefined]>) {
    if (!bars || bars.length === 0) continue;
    const cut = sliceCandlesAsOf(bars, asOfMs, tfKey, market);
    assertNoFuture(cut, asOfMs);
    if (cut.length >= 20) {
      sliced[tfKey] = cut;
    }
  }
  return sliced;
}

/**
 * Computes actual post-`asOfMs` price performance over the requested hold window purely for
 * historical backtest verification (never visible to the AI signal engine).
 */
export function computeForwardOutcome(
  fullCandles: OHLCV[],
  asOfMs: number,
  entryPrice: number,
  holdDays: number,
  signal: SignalType,
  timeframe: Timeframe,
  market: MarketType
): ForwardOutcomeReport | null {
  if (!Array.isArray(fullCandles) || fullCandles.length === 0 || !(entryPrice > 0)) {
    return null;
  }

  const normalizedHoldDays = Number.isFinite(holdDays) ? Math.max(0, Math.min(365, Math.round(holdDays))) : 1;
  const isSameDayStocks = normalizedHoldDays === 0 && market === 'stocks';

  let afterBars: OHLCV[] = [];
  let effectiveEntryPrice = entryPrice;

  if (isSameDayStocks) {
    // Always ignore pre-market (< 09:30 ET) and after-hours (>= 16:00 ET) for same-day trading;
    // collect regular-session bars after market open (and strictly after asOfMs if mid-session).
    let targetDateKey: string | null = null;
    let targetRthOpen = 0;
    for (const bar of fullCandles) {
      const ny = getNyParts(bar.time);
      const rthOpen = nyWallClockToUtcMs(ny.year, ny.month, ny.day, 9, 30);
      const rthClose = nyWallClockToUtcMs(ny.year, ny.month, ny.day, 16, 0);
      if (rthClose <= asOfMs) continue;

      const isDailyUtcBar =
        timeframe === '1d' &&
        new Date(bar.time).getUTCHours() === 0 &&
        new Date(bar.time).getUTCMinutes() === 0;
      if (!isDailyUtcBar && timeframe !== '1d') {
        const barCloseMs = getCandleCloseMs(bar.time, timeframe, 'stocks');
        if (barCloseMs <= asOfMs) continue;
      }
      const inRth =
        isDailyUtcBar ||
        (bar.time >= rthOpen &&
          bar.time < rthClose &&
          (timeframe === '1d' || getCandleCloseMs(bar.time, timeframe, 'stocks') <= rthClose));
      if (!inRth) continue;

      const dateKey = `${ny.year}-${String(ny.month).padStart(2, '0')}-${String(ny.day).padStart(2, '0')}`;
      if (targetDateKey === null) {
        targetDateKey = dateKey;
        targetRthOpen = rthOpen;
      } else if (dateKey !== targetDateKey) {
        break;
      }
      afterBars.push(bar);
    }

    if (afterBars.length === 0) {
      return null;
    }
    if (asOfMs <= targetRthOpen) {
      if (!(afterBars[0].open > 0)) return null;
      effectiveEntryPrice = afterBars[0].open;
    } else {
      effectiveEntryPrice = entryPrice;
    }
  } else {
    const effectiveDays = Math.max(1, normalizedHoldDays);
    const windowEndMs = asOfMs + effectiveDays * 24 * 60 * 60 * 1000;

    for (const bar of fullCandles) {
      const barCloseMs = getCandleCloseMs(bar.time, timeframe, market);
      if (barCloseMs <= asOfMs) continue;
      if (bar.time <= windowEndMs || afterBars.length === 0) {
        afterBars.push(bar);
      }
      if (bar.time > windowEndMs && afterBars.length >= 1) {
        break;
      }
    }
  }

  if (afterBars.length === 0 || !(effectiveEntryPrice > 0)) return null;

  let maxHigh = -Infinity;
  let minLow = Infinity;
  for (const b of afterBars) {
    if (b.high > maxHigh) maxHigh = b.high;
    if (b.low < minLow) minLow = b.low;
  }

  const lastAfter = afterBars[afterBars.length - 1];
  const endPrice = lastAfter.close;
  const returnPct = Number((((endPrice - effectiveEntryPrice) / effectiveEntryPrice) * 100).toFixed(2));
  const rawUpPct = Number((((maxHigh - effectiveEntryPrice) / effectiveEntryPrice) * 100).toFixed(2));
  const rawDownPct = Number((((minLow - effectiveEntryPrice) / effectiveEntryPrice) * 100).toFixed(2));

  const isBuy = signal === 'STRONG BUY' || signal === 'BUY / BULLISH BIAS';
  const isSell = signal === 'STRONG SELL' || signal === 'SELL / BEARISH BIAS';
  const signalDirection: 'BUY' | 'SELL' | 'NEUTRAL' = isBuy ? 'BUY' : isSell ? 'SELL' : 'NEUTRAL';

  const maxGainPct = isSell ? Number((-rawDownPct).toFixed(2)) : rawUpPct;
  const maxDrawdownPct = isSell ? Number((-rawUpPct).toFixed(2)) : rawDownPct;
  // Hit/miss is determined by the highest point after market open (maxHigh > entry) for BUY
  // and lowest point (minLow < entry) for SELL, rather than the closing price.
  const directionalHit = isBuy ? rawUpPct > 0 : isSell ? rawDownPct < 0 : null;

  return {
    asOfTime: asOfMs,
    entryPrice: Number(effectiveEntryPrice.toFixed(4)),
    holdDays: normalizedHoldDays,
    windowEndTime: getCandleCloseMs(lastAfter.time, timeframe, market),
    barsTracked: afterBars.length,
    endPrice: Number(endPrice.toFixed(4)),
    returnPct,
    maxHigh: Number(maxHigh.toFixed(4)),
    minLow: Number(minLow.toFixed(4)),
    maxGainPct,
    maxDrawdownPct,
    signalDirection,
    directionalHit,
  };
}

/* ------------------------------ AI prompt block ------------------------------ */

/** Prepend this to every Gemini prompt/system instruction when time travel is on. */
export function buildAsOfPromptBlock(asOf: number | null, timeZone: string = 'America/New_York'): string {
  if (asOf == null) return '';
  const safeTz = timeZone === 'ET' ? 'America/New_York' : timeZone || 'America/New_York';
  const z = epochMsToZoned(asOf, safeTz);
  return [
    '=== BACKTEST MODE (TIME TRAVEL) ===',
    `The current date and time is ${z.date} ${z.time} (${safeTz}). Treat this as "now".`,
    'Rules:',
    '- Use ONLY the market data supplied in this prompt. It ends at the as-of time above.',
    '- Do NOT use any knowledge of events, prices, earnings, or news after this moment, even if you know them.',
    '- Do NOT use web search or external lookups.',
    '- If asked about anything after the as-of time, say it is unknown at this point.',
    '- Judge setups only from information that was available at this moment.',
    '====================================',
    '',
  ].join('\n');
}
