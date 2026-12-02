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

interface PreparedBenchmarkSeries {
  len: number;
  checksum: number;
  isDaily: boolean;
  timesMs: Float64Array;
  closes: Float64Array;
  validCountArr: Int32Array;
  ema200Arr: Float64Array;
  ema50Arr: Float64Array;
  ema50PrevArr: Float64Array;
  avg10Arr: Float64Array;
  avg20Arr: Float64Array;
  rsi2Arr: Float64Array;
  rsi5Arr: Float64Array;
}

const preparedBenchmarkCache = new WeakMap<OHLCV[], PreparedBenchmarkSeries>();

function computeCandlesSignature(candles: OHLCV[]): { checksum: number; isDaily: boolean } {
  const n = candles.length;
  let checksum = n * 1315423911;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    checksum += (c.close || 0) * (i + 1) + (c.time || 0) * 0.0001;
  }
  return { checksum, isDaily: isSeriesDaily(candles) };
}

function getPreparedBenchmark(candles: OHLCV[]): PreparedBenchmarkSeries {
  const n = candles.length;
  const { checksum, isDaily } = computeCandlesSignature(candles);
  const existing = preparedBenchmarkCache.get(candles);
  if (existing && existing.len === n && existing.checksum === checksum) {
    return existing;
  }

  const timesMs = new Float64Array(n);
  const closes = new Float64Array(n);
  const validCountArr = new Int32Array(n);
  const ema200Arr = new Float64Array(n);
  const ema50Arr = new Float64Array(n);
  const ema50PrevArr = new Float64Array(n);
  const avg10Arr = new Float64Array(n);
  const avg20Arr = new Float64Array(n);
  const rsi2Arr = new Float64Array(n);
  const rsi5Arr = new Float64Array(n);
  ema200Arr.fill(NaN);
  ema50Arr.fill(NaN);
  ema50PrevArr.fill(NaN);
  avg10Arr.fill(NaN);
  avg20Arr.fill(NaN);
  rsi2Arr.fill(NaN);
  rsi5Arr.fill(NaN);

  let validCount = 0;
  let sum200 = 0;
  let ema200 = 0;
  let sum50 = 0;
  let ema50 = 0;
  let ema50Prev = 0;
  const a200 = 2 / 201;
  const oneMinusA200 = 1 - a200;
  const a50 = 2 / 51;
  const oneMinusA50 = 1 - a50;

  let rsi2AvgGain = 0;
  let rsi2AvgLoss = 0;
  let rsi2DeltaCount = 0;
  let rsi5AvgGain = 0;
  let rsi5AvgLoss = 0;
  let rsi5DeltaCount = 0;

  let lastValidClose = 0;
  for (let i = 0; i < n; i++) {
    const c = candles[i].close;
    timesMs[i] = toMs(candles[i].time);
    closes[i] = c;

    if (Number.isFinite(c) && c > 0) {
      if (lastValidClose > 0) {
        const delta = c - lastValidClose;
        const g = delta > 0 ? delta : 0;
        const l = delta < 0 ? -delta : 0;

        if (rsi2DeltaCount < 2) {
          rsi2AvgGain += g;
          rsi2AvgLoss += l;
          rsi2DeltaCount++;
          if (rsi2DeltaCount === 2) {
            rsi2AvgGain /= 2;
            rsi2AvgLoss /= 2;
          }
        } else {
          rsi2AvgGain = (rsi2AvgGain + g) / 2;
          rsi2AvgLoss = (rsi2AvgLoss + l) / 2;
        }
        if (rsi2DeltaCount >= 2) {
          rsi2Arr[i] =
            rsi2AvgLoss === 0 ? (rsi2AvgGain === 0 ? 50 : 100) : 100 - 100 / (1 + rsi2AvgGain / rsi2AvgLoss);
        }

        if (rsi5DeltaCount < 5) {
          rsi5AvgGain += g;
          rsi5AvgLoss += l;
          rsi5DeltaCount++;
          if (rsi5DeltaCount === 5) {
            rsi5AvgGain /= 5;
            rsi5AvgLoss /= 5;
          }
        } else {
          rsi5AvgGain = (rsi5AvgGain * 4 + g) / 5;
          rsi5AvgLoss = (rsi5AvgLoss * 4 + l) / 5;
        }
        if (rsi5DeltaCount >= 5) {
          rsi5Arr[i] =
            rsi5AvgLoss === 0 ? (rsi5AvgGain === 0 ? 50 : 100) : 100 - 100 / (1 + rsi5AvgGain / rsi5AvgLoss);
        }
      }

      lastValidClose = c;
      if (validCount < 200) {
        sum200 += c;
        if (validCount === 199) ema200 = sum200 / 200;
      } else {
        ema200 = a200 * c + oneMinusA200 * ema200;
      }
      if (validCount < 50) {
        sum50 += c;
        if (validCount === 49) {
          ema50 = sum50 / 50;
          ema50Prev = ema50;
        }
      } else {
        ema50Prev = ema50;
        ema50 = a50 * c + oneMinusA50 * ema50;
      }
      validCount++;
    }

    validCountArr[i] = validCount;
    if (validCount >= 200) ema200Arr[i] = ema200;
    if (validCount >= 50) ema50Arr[i] = ema50;
    if (validCount > 50) ema50PrevArr[i] = ema50Prev;

    if (i >= 9 && Number.isFinite(c) && c > 0) {
      let sum10 = 0;
      let cnt10 = 0;
      for (let k = i - 9; k <= i; k++) {
        const vc = candles[k].close;
        if (Number.isFinite(vc) && vc > 0) {
          sum10 += vc;
          cnt10++;
        }
      }
      if (cnt10 === 10) {
        avg10Arr[i] = sum10 / 10;
      }
    }

    if (i >= 19 && Number.isFinite(c) && c > 0) {
      let sum20 = 0;
      let cnt20 = 0;
      for (let k = i - 19; k <= i; k++) {
        const vc = candles[k].close;
        if (Number.isFinite(vc) && vc > 0) {
          sum20 += vc;
          cnt20++;
        }
      }
      if (cnt20 === 20) {
        avg20Arr[i] = sum20 / 20;
      }
    }
  }

  const prepared: PreparedBenchmarkSeries = {
    len: n,
    checksum,
    isDaily,
    timesMs,
    closes,
    validCountArr,
    ema200Arr,
    ema50Arr,
    ema50PrevArr,
    avg10Arr,
    avg20Arr,
    rsi2Arr,
    rsi5Arr,
  };
  preparedBenchmarkCache.set(candles, prepared);
  return prepared;
}

function findAlignedIdxFromTimes(
  timesMs: Float64Array,
  stockBarTimeMs: number,
  stockTimeframe: Timeframe,
  benchmarkIsDaily: boolean = true
): number {
  const m = timesMs.length;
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
    const bTime = timesMs[mid];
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

  const spyPrep = getPreparedBenchmark(spyCandles);
  const spyDaily = spyPrep.isDaily;
  const spyTimes = spyPrep.timesMs;
  const spyCloses = spyPrep.closes;
  const barsPerDay = barsPerDayFor(timeframe);
  const lookbackBars = Math.max(1, Math.round(lookbackDays * barsPerDay));
  const ratioBars = Math.max(10, Math.round(ratioHighLookback * barsPerDay));

  if (i < lookbackBars) {
    return { normalized: 0 };
  }

  const curStockTime = toMs(stockCandles[i].time);
  const prevStockIdx = i - lookbackBars;
  const prevStockTime = toMs(stockCandles[prevStockIdx].time);

  const curSpyIdx = findAlignedIdxFromTimes(spyTimes, curStockTime, timeframe, spyDaily);
  const prevSpyIdx = findAlignedIdxFromTimes(spyTimes, prevStockTime, timeframe, spyDaily);

  if (curSpyIdx < 0 || prevSpyIdx < 0 || prevSpyIdx >= curSpyIdx) {
    return { normalized: 0 };
  }

  const curStockClose = stockCandles[i].close;
  const prevStockClose = stockCandles[prevStockIdx].close;
  const curSpyClose = spyCloses[curSpyIdx];
  const prevSpyClose = spyCloses[prevSpyIdx];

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
    let sIdx = -1;
    for (let k = startK; k <= i; k += step) {
      const sBarMs = toMs(stockCandles[k].time);
      if (sIdx < 0) {
        sIdx = findAlignedIdxFromTimes(spyTimes, sBarMs, timeframe, spyDaily);
      } else {
        const targetCloseMs =
          timeframe === '1d' || !spyDaily
            ? sBarMs
            : getCandleCloseMs(sBarMs, timeframe, 'stocks');
        while (sIdx + 1 < spyTimes.length) {
          const nextTime = spyTimes[sIdx + 1];
          const nextCheck =
            timeframe === '1d' || !spyDaily
              ? nextTime
              : Math.max(nextTime, getCandleCloseMs(nextTime, '1d', 'stocks'));
          if (nextTime <= sBarMs && nextCheck <= targetCloseMs) {
            sIdx++;
          } else {
            break;
          }
        }
      }
      if (sIdx >= 0 && spyCloses[sIdx] > 0 && stockCandles[k].close > 0) {
        const ratio = stockCandles[k].close / spyCloses[sIdx];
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

const marketContextCache = new WeakMap<OHLCV[], Map<string, MarketContext | undefined>>();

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

  const spyPrep = getPreparedBenchmark(spyCandles);
  const vixPrep = vixCandles && vixCandles.length > 0 ? getPreparedBenchmark(vixCandles) : null;
  const normalizedBarMs = toMs(barTimeMs);
  const cacheKey = `${spyPrep.len}:${spyPrep.checksum}:${vixPrep ? vixPrep.len : 0}:${vixPrep ? vixPrep.checksum : 0}:${normalizedBarMs}`;

  let spyCache = marketContextCache.get(spyCandles);
  if (spyCache && spyCache.has(cacheKey)) {
    return spyCache.get(cacheKey);
  }

  const storeResult = (val: MarketContext | undefined): MarketContext | undefined => {
    if (!spyCache) {
      spyCache = new Map();
      marketContextCache.set(spyCandles, spyCache);
    } else if (spyCache.size >= 256) {
      const oldest = spyCache.keys().next().value;
      if (oldest !== undefined) spyCache.delete(oldest);
    }
    spyCache.set(cacheKey, val);
    return val;
  };

  const spyEndIdx = findAlignedIdxFromTimes(spyPrep.timesMs, normalizedBarMs, '1d', true);
  if (spyEndIdx < 0 || spyPrep.validCountArr[spyEndIdx] === 0) return storeResult(undefined);

  let spyClose = spyPrep.closes[spyEndIdx];
  if (!Number.isFinite(spyClose) || spyClose <= 0) {
    for (let k = spyEndIdx - 1; k >= 0; k--) {
      if (Number.isFinite(spyPrep.closes[k]) && spyPrep.closes[k] > 0) {
        spyClose = spyPrep.closes[k];
        break;
      }
    }
  }
  if (!Number.isFinite(spyClose) || spyClose <= 0) return storeResult(undefined);

  const ema200Val = spyPrep.ema200Arr[spyEndIdx];
  const ema50Val = spyPrep.ema50Arr[spyEndIdx];
  const ema50PrevVal = spyPrep.ema50PrevArr[spyEndIdx];

  const spyAboveEma200: boolean | null = Number.isFinite(ema200Val) ? spyClose > ema200Val : null;
  const spyAboveEma50: boolean | null = Number.isFinite(ema50Val) ? spyClose > ema50Val : null;
  const spyEma50Rising: boolean | null =
    Number.isFinite(ema50Val) && Number.isFinite(ema50PrevVal) ? ema50Val > ema50PrevVal : null;
  const spyRsi2Val = spyPrep.rsi2Arr[spyEndIdx];
  const spyRsi5Val = spyPrep.rsi5Arr[spyEndIdx];
  const spyPrev3Close = spyEndIdx >= 3 ? spyPrep.closes[spyEndIdx - 3] : NaN;
  const spyRet3Pct =
    Number.isFinite(spyPrev3Close) && spyPrev3Close > 0
      ? Number((((spyClose / spyPrev3Close) - 1) * 100).toFixed(2))
      : undefined;

  if (spyAboveEma200 === null && spyEma50Rising === null) {
    return storeResult(undefined);
  }

  let vixAboveAvg20: boolean | null = null;
  let vixClose: number | undefined;
  let vixAvg20: number | undefined;
  let vixSpikeRatio: number | undefined;

  if (vixPrep) {
    const vixEndIdx = findAlignedIdxFromTimes(vixPrep.timesMs, normalizedBarMs, '1d', true);
    if (vixEndIdx >= 9) {
      const avg10 = vixPrep.avg10Arr[vixEndIdx];
      const lastVix = vixPrep.closes[vixEndIdx];
      if (Number.isFinite(lastVix) && lastVix > 0) {
        vixClose = lastVix;
        if (Number.isFinite(avg10) && avg10 > 0) {
          vixSpikeRatio = Number((lastVix / avg10).toFixed(3));
        }
        if (vixEndIdx >= 19) {
          const avg20 = vixPrep.avg20Arr[vixEndIdx];
          if (Number.isFinite(avg20) && avg20 > 0) {
            vixAvg20 = avg20;
            vixAboveAvg20 = vixClose > vixAvg20;
          }
        }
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

  return storeResult({
    regime,
    spyAboveEma200,
    spyAboveEma50,
    spyEma50Rising,
    vixAboveAvg20,
    spyClose: Number(spyClose.toFixed(2)),
    spyEma200: Number.isFinite(ema200Val) ? Number(ema200Val.toFixed(2)) : undefined,
    spyEma50: Number.isFinite(ema50Val) ? Number(ema50Val.toFixed(2)) : undefined,
    spyRsi2: Number.isFinite(spyRsi2Val) ? Number(spyRsi2Val.toFixed(1)) : undefined,
    spyRsi5: Number.isFinite(spyRsi5Val) ? Number(spyRsi5Val.toFixed(1)) : undefined,
    spyRet3Pct,
    vixClose: vixClose !== undefined ? Number(vixClose.toFixed(2)) : undefined,
    vixAvg20: vixAvg20 !== undefined ? Number(vixAvg20.toFixed(2)) : undefined,
    vixSpikeRatio,
    asOfTime: normalizedBarMs,
  });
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
