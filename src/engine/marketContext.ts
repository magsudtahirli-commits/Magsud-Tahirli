import {
  MarketContext,
  MarketRegimeState,
  MarketType,
  OHLCV,
  Timeframe,
} from '../types/market';
import { getMarketCandlesStrict, peekMarketCandlesCache } from './dataFetcher';
import { assertNoFuture, getCandleCloseMs, sliceCandlesAsOf } from './timeTravel';

export interface MarketBenchmarkData {
  spyCandles?: OHLCV[] | null;
  vixCandles?: OHLCV[] | null;
}

export interface RelativeStrengthSnapshot {
  normalized: number; // [-1, +1] via tanhClamp
  excessReturnPct?: number;
  stockReturnPct?: number;
  spyReturnPct?: number;
  ratioNear50dHigh?: boolean;
}

export interface LongHorizonMomentumSnapshot {
  distanceFrom52wHigh?: number;
  momentum12_1?: number;
}

export const MARKET_ALPHA_DEFAULTS = {
  RS_LOOKBACK_DAYS: 63,
  RS_RATIO_HIGH_LOOKBACK: 50,
  RS_RATIO_NEAR_HIGH_PCT: 0.985,
  HIGH_52W_BARS: 252,
  MOM_12_1_LOOKBACK: 252,
  MOM_12_1_SKIP: 21,
};

function toMs(t: number): number {
  return t < 1e11 ? t * 1000 : t;
}

function clamp(x: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, x));
}

export function tanhClamp(x: number): number {
  const safe = typeof x === 'number' && Number.isFinite(x) ? x : 0;
  return Math.tanh(clamp(safe, -12, 12));
}

function barsPerDayFor(timeframe: Timeframe): number {
  switch (timeframe) {
    case '1d':
      return 1;
    case '4h':
      return 2;
    case '1h':
      return 6.5;
    case '30m':
      return 13;
    case '15m':
      return 26;
    case '5m':
      return 78;
    default:
      return 390;
  }
}

function isSeriesDaily(candles: OHLCV[]): boolean {
  if (candles.length < 2) return true;
  const sampleCount = Math.min(10, candles.length - 1);
  let sumDiff = 0;
  for (let i = candles.length - sampleCount; i < candles.length; i++) {
    sumDiff += Math.abs(toMs(candles[i].time) - toMs(candles[i - 1].time));
  }
  return sumDiff / sampleCount >= 18 * 3600 * 1000;
}

/**
 * Strictly causal timestamp alignment: finds the latest bar in `benchmarkCandles`
 * whose bar time (and close time when matching daily SPY against intraday stock bars)
 * does NOT exceed the stock bar at `stockBarTimeMs`.
 */
export function findAlignedBenchmarkIdx(
  benchmarkCandles: OHLCV[],
  stockBarTimeMs: number,
  stockTimeframe: Timeframe,
  benchmarkIsDaily: boolean = true
): number {
  const m = benchmarkCandles.length;
  if (m === 0) return -1;

  const targetCloseMs =
    stockTimeframe === '1d' || !benchmarkIsDaily
      ? stockBarTimeMs
      : getCandleCloseMs(stockBarTimeMs, stockTimeframe, 'stocks');

  let lo = 0;
  let hi = m - 1;
  let ans = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const bTime = toMs(benchmarkCandles[mid].time);
    const bCheckTime =
      stockTimeframe === '1d' || !benchmarkIsDaily
        ? bTime
        : Math.max(bTime, getCandleCloseMs(bTime, '1d', 'stocks'));

    if (bTime <= stockBarTimeMs && bCheckTime <= targetCloseMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Computes causal Relative Strength vs SPY at bar `i` for stocks only.
 * Crypto & forex return neutral { normalized: 0 }.
 * Missing/short SPY data degrades gracefully to { normalized: 0 }.
 */
export function computeRelativeStrengthAt(
  stockCandles: OHLCV[],
  i: number,
  spyCandles: OHLCV[] | null | undefined,
  market: MarketType,
  timeframe: Timeframe,
  lookbackDays: number = MARKET_ALPHA_DEFAULTS.RS_LOOKBACK_DAYS,
  ratioHighLookback: number = MARKET_ALPHA_DEFAULTS.RS_RATIO_HIGH_LOOKBACK,
  nearHighPct: number = MARKET_ALPHA_DEFAULTS.RS_RATIO_NEAR_HIGH_PCT
): RelativeStrengthSnapshot {
  if (
    market !== 'stocks' ||
    !spyCandles ||
    spyCandles.length === 0 ||
    i < 0 ||
    i >= stockCandles.length
  ) {
    return { normalized: 0 };
  }

  const spyDaily = isSeriesDaily(spyCandles);
  const barsPerDay = barsPerDayFor(timeframe);
  const lookbackBars = Math.max(1, Math.round(lookbackDays * barsPerDay));
  const ratioBars = Math.max(10, Math.round(ratioHighLookback * barsPerDay));

  if (i < lookbackBars) {
    return { normalized: 0 };
  }

  const curStockTime = toMs(stockCandles[i].time);
  const prevStockIdx = i - lookbackBars;
  const prevStockTime = toMs(stockCandles[prevStockIdx].time);

  const curSpyIdx = findAlignedBenchmarkIdx(spyCandles, curStockTime, timeframe, spyDaily);
  const prevSpyIdx = findAlignedBenchmarkIdx(spyCandles, prevStockTime, timeframe, spyDaily);

  if (curSpyIdx < 0 || prevSpyIdx < 0 || prevSpyIdx >= curSpyIdx) {
    return { normalized: 0 };
  }

  const curStockClose = stockCandles[i].close;
  const prevStockClose = stockCandles[prevStockIdx].close;
  const curSpyClose = spyCandles[curSpyIdx].close;
  const prevSpyClose = spyCandles[prevSpyIdx].close;

  if (
    !(curStockClose > 0) ||
    !(prevStockClose > 0) ||
    !(curSpyClose > 0) ||
    !(prevSpyClose > 0)
  ) {
    return { normalized: 0 };
  }

  const stockRet = curStockClose / prevStockClose - 1;
  const spyRet = curSpyClose / prevSpyClose - 1;
  const excessRet = stockRet - spyRet;

  let ratioNear50dHigh = false;
  if (i >= ratioBars - 1) {
    const startK = i - ratioBars + 1;
    let maxRatio = -Infinity;
    let validCount = 0;
    const step = ratioBars > 150 ? Math.max(1, Math.floor(barsPerDay)) : 1;
    for (let k = startK; k <= i; k += step) {
      const sIdx = findAlignedBenchmarkIdx(spyCandles, toMs(stockCandles[k].time), timeframe, spyDaily);
      if (sIdx >= 0 && spyCandles[sIdx].close > 0 && stockCandles[k].close > 0) {
        const ratio = stockCandles[k].close / spyCandles[sIdx].close;
        if (ratio > maxRatio) maxRatio = ratio;
        validCount++;
      }
    }
    const curRatio = curStockClose / curSpyClose;
    if (validCount >= 10 && maxRatio > 0) {
      ratioNear50dHigh = curRatio >= Math.max(maxRatio, curRatio) * nearHighPct;
    }
  }

  const normalized = tanhClamp(excessRet / 0.14 + (ratioNear50dHigh ? 0.25 : 0));

  return {
    normalized: Number(normalized.toFixed(4)),
    excessReturnPct: Number((excessRet * 100).toFixed(2)),
    stockReturnPct: Number((stockRet * 100).toFixed(2)),
    spyReturnPct: Number((spyRet * 100).toFixed(2)),
    ratioNear50dHigh,
  };
}

function computeCausalEmaLastTwo(values: number[], length: number): { current?: number; prev?: number } {
  if (values.length < length || length <= 0) return {};
  const alpha = 2 / (length + 1);
  let sum = 0;
  for (let i = 0; i < length; i++) sum += values[i];
  let ema = sum / length;
  let prev = ema;
  for (let i = length; i < values.length; i++) {
    prev = ema;
    ema = alpha * values[i] + (1 - alpha) * ema;
  }
  return {
    current: ema,
    prev: values.length > length ? prev : undefined,
  };
}

/**
 * Strictly causal Broad Market Regime Gate using SPY (200 EMA + 50 EMA slope) and optional ^VIX (> 20d avg).
 * Never reads SPY or VIX bars later than `barTimeMs`.
 */
export function computeMarketContextAt(
  barTimeMs: number,
  spyCandles?: OHLCV[] | null,
  vixCandles?: OHLCV[] | null
): MarketContext | undefined {
  if (!spyCandles || spyCandles.length === 0 || !Number.isFinite(barTimeMs)) {
    return undefined;
  }

  const normalizedBarMs = toMs(barTimeMs);
  const spyEndIdx = findAlignedBenchmarkIdx(spyCandles, normalizedBarMs, '1d', true);
  if (spyEndIdx < 0) return undefined;

  const spyCloses: number[] = [];
  for (let i = 0; i <= spyEndIdx; i++) {
    const c = spyCandles[i].close;
    if (Number.isFinite(c) && c > 0) spyCloses.push(c);
  }
  if (spyCloses.length === 0) return undefined;

  const spyClose = spyCloses[spyCloses.length - 1];
  const ema200Res = computeCausalEmaLastTwo(spyCloses, 200);
  const ema50Res = computeCausalEmaLastTwo(spyCloses, 50);

  const spyAboveEma200: boolean | null =
    ema200Res.current !== undefined ? spyClose > ema200Res.current : null;
  const spyEma50Rising: boolean | null =
    ema50Res.current !== undefined && ema50Res.prev !== undefined
      ? ema50Res.current > ema50Res.prev
      : null;

  if (spyAboveEma200 === null && spyEma50Rising === null) {
    return undefined;
  }

  let vixAboveAvg20: boolean | null = null;
  let vixClose: number | undefined;
  let vixAvg20: number | undefined;

  if (vixCandles && vixCandles.length > 0) {
    const vixEndIdx = findAlignedBenchmarkIdx(vixCandles, normalizedBarMs, '1d', true);
    if (vixEndIdx >= 19) {
      let sum = 0;
      let count = 0;
      for (let k = vixEndIdx - 19; k <= vixEndIdx; k++) {
        const vc = vixCandles[k].close;
        if (Number.isFinite(vc) && vc > 0) {
          sum += vc;
          count++;
        }
      }
      const lastVix = vixCandles[vixEndIdx].close;
      if (count === 20 && Number.isFinite(lastVix) && lastVix > 0) {
        vixClose = lastVix;
        vixAvg20 = sum / 20;
        vixAboveAvg20 = vixClose > vixAvg20;
      }
    }
  }

  let regime: MarketRegimeState = 'NEUTRAL';
  if (spyAboveEma200 === true && spyEma50Rising === true && vixAboveAvg20 !== true) {
    regime = 'RISK_ON';
  } else if (
    (spyAboveEma200 === false &&
      (spyEma50Rising === false || vixAboveAvg20 === true || (spyEma50Rising === null && vixAboveAvg20 === null))) ||
    (spyAboveEma200 === null && spyEma50Rising === false && vixAboveAvg20 === true)
  ) {
    regime = 'RISK_OFF';
  }

  return {
    regime,
    spyAboveEma200,
    spyEma50Rising,
    vixAboveAvg20,
    spyClose: Number(spyClose.toFixed(2)),
    spyEma200: ema200Res.current !== undefined ? Number(ema200Res.current.toFixed(2)) : undefined,
    spyEma50: ema50Res.current !== undefined ? Number(ema50Res.current.toFixed(2)) : undefined,
    vixClose: vixClose !== undefined ? Number(vixClose.toFixed(2)) : undefined,
    vixAvg20: vixAvg20 !== undefined ? Number(vixAvg20.toFixed(2)) : undefined,
    asOfTime: normalizedBarMs,
  };
}

/**
 * Strictly causal 52-week high proximity and 12-1 momentum at bar index `i`.
 * Series shorter than 252 bars return undefined cleanly (never throw).
 */
export function compute52wAndMomentumAt(candles: OHLCV[], i: number): LongHorizonMomentumSnapshot {
  if (i < 0 || i >= candles.length || i < MARKET_ALPHA_DEFAULTS.HIGH_52W_BARS - 1) {
    return {};
  }

  const start252 = i - MARKET_ALPHA_DEFAULTS.HIGH_52W_BARS + 1;
  let highestHigh252 = -Infinity;
  for (let k = start252; k <= i; k++) {
    const h = candles[k].high;
    if (Number.isFinite(h) && h > highestHigh252) {
      highestHigh252 = h;
    }
  }

  const curClose = candles[i].close;
  const distanceFrom52wHigh =
    highestHigh252 > 0 && Number.isFinite(curClose) && curClose > 0
      ? curClose / highestHigh252 - 1
      : undefined;

  const anchorIdx = i >= MARKET_ALPHA_DEFAULTS.MOM_12_1_LOOKBACK ? i - MARKET_ALPHA_DEFAULTS.MOM_12_1_LOOKBACK : start252;
  const skipIdx = i - MARKET_ALPHA_DEFAULTS.MOM_12_1_SKIP;
  const startClose = candles[anchorIdx]?.close;
  const skipClose = candles[skipIdx]?.close;
  const momentum12_1 =
    Number.isFinite(startClose) && startClose > 0 && Number.isFinite(skipClose) && skipClose > 0
      ? skipClose / startClose - 1
      : undefined;

  return { distanceFrom52wHigh, momentum12_1 };
}

/**
 * Causal O(N) series computation matching `compute52wAndMomentumAt` at every bar.
 */
export function compute52wAndMomentumSeries(candles: OHLCV[]): {
  distanceFrom52wHigh: (number | undefined)[];
  momentum12_1: (number | undefined)[];
} {
  const n = candles.length;
  const distanceFrom52wHigh: (number | undefined)[] = new Array(n).fill(undefined);
  const momentum12_1: (number | undefined)[] = new Array(n).fill(undefined);
  const win = MARKET_ALPHA_DEFAULTS.HIGH_52W_BARS;
  if (n < win) {
    return { distanceFrom52wHigh, momentum12_1 };
  }

  // Sliding monotonic max deque for trailing 252-bar high
  const deque = new Int32Array(n);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < n; i++) {
    const h = candles[i].high;
    if (Number.isFinite(h)) {
      while (tail > head && candles[deque[tail - 1]].high <= h) {
        tail--;
      }
      deque[tail++] = i;
    }
    const minIdx = i - win + 1;
    while (tail > head && deque[head] < minIdx) {
      head++;
    }

    if (i >= win - 1) {
      const highestHigh252 = tail > head ? candles[deque[head]].high : 0;
      const curClose = candles[i].close;
      if (highestHigh252 > 0 && Number.isFinite(curClose) && curClose > 0) {
        distanceFrom52wHigh[i] = curClose / highestHigh252 - 1;
      }

      const anchorIdx = i >= MARKET_ALPHA_DEFAULTS.MOM_12_1_LOOKBACK ? i - MARKET_ALPHA_DEFAULTS.MOM_12_1_LOOKBACK : minIdx;
      const skipIdx = i - MARKET_ALPHA_DEFAULTS.MOM_12_1_SKIP;
      const startClose = candles[anchorIdx]?.close;
      const skipClose = candles[skipIdx]?.close;
      if (Number.isFinite(startClose) && startClose > 0 && Number.isFinite(skipClose) && skipClose > 0) {
        momentum12_1[i] = skipClose / startClose - 1;
      }
    }
  }

  return { distanceFrom52wHigh, momentum12_1 };
}

/**
 * Fetches SPY & ^VIX daily candles via the existing dataFetcher cache/path.
 * Never throws; returns undefined fields cleanly if network or VIX data is unavailable.
 */
export async function fetchMarketBenchmarkData(options: {
  asOfMs?: number | null;
  abortSignal?: AbortSignal;
  timeoutMs?: number;
} = {}): Promise<MarketBenchmarkData> {
  const { asOfMs = null, abortSignal, timeoutMs = 3500 } = options;

  const fetchOne = async (symbol: string, minBars: number): Promise<OHLCV[] | null> => {
    try {
      const peeked = peekMarketCandlesCache(symbol, 'stocks', '1d', minBars, { asOfMs });
      const raw =
        peeked !== 'miss'
          ? peeked
          : await getMarketCandlesStrict(symbol, 'stocks', '1d', minBars, abortSignal, timeoutMs, {
              asOfMs,
            });
      if (!raw || raw.length === 0) return null;
      const sliced = asOfMs != null ? sliceCandlesAsOf(raw, asOfMs, '1d', 'stocks') : raw;
      if (asOfMs != null) assertNoFuture(sliced, asOfMs);
      return sliced.length >= minBars ? sliced : null;
    } catch {
      return null;
    }
  };

  const [spyCandles, vixCandles] = await Promise.all([
    fetchOne('SPY', 64),
    fetchOne('^VIX', 20),
  ]);

  return { spyCandles, vixCandles };
}
