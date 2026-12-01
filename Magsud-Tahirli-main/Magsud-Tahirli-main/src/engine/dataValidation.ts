import { DataIntegrityReport, MarketType, OHLCV, Timeframe } from '../types/market';

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1m': 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
};

export interface ValidatedCandleSeries {
  candles: OHLCV[];
  closedCandles: OHLCV[];
  report: DataIntegrityReport;
}

interface CachedCleanValidation {
  key: string;
  len: number;
  firstTime: number;
  lastTime: number;
  lastOpen: number;
  lastHigh: number;
  lastLow: number;
  lastClose: number;
  lastVolume: number;
  baseReport: Omit<DataIntegrityReport, 'isFormingBar'>;
}

const cleanValidationCache = new WeakMap<OHLCV[], CachedCleanValidation>();

/**
 * Validates, sorts, deduplicates, and checks OHLCV integrity across stocks, crypto, and forex.
 * Separates live forming candle awareness from completed closed bars without introducing look-ahead.
 */
export function validateAndCleanCandles(
  rawCandles: OHLCV[],
  timeframe: Timeframe = '1d',
  market: MarketType = 'stocks',
  nowMs: number = Date.now()
): ValidatedCandleSeries {
  if (!Array.isArray(rawCandles) || rawCandles.length === 0) {
    return {
      candles: [],
      closedCandles: [],
      report: {
        isValid: false,
        totalBars: 0,
        droppedBars: 0,
        repairedBars: 0,
        gapCount: 0,
        hasRealVolume: false,
        isFormingBar: false,
        qualityScore: 0,
        issues: ['No OHLCV candles received'],
      },
    };
  }

  const tfMs = TIMEFRAME_MS[timeframe] || TIMEFRAME_MS['1d'];
  const cacheKey = `${timeframe}:${market}`;
  const rawLen = rawCandles.length;
  const firstBar = rawCandles[0];
  const tailBar = rawCandles[rawLen - 1];
  const cached = cleanValidationCache.get(rawCandles);

  if (
    cached &&
    cached.key === cacheKey &&
    cached.len === rawLen &&
    cached.firstTime === firstBar.time &&
    cached.lastTime === tailBar.time &&
    cached.lastOpen === tailBar.open &&
    cached.lastHigh === tailBar.high &&
    cached.lastLow === tailBar.low &&
    cached.lastClose === tailBar.close &&
    cached.lastVolume === tailBar.volume
  ) {
    const elapsed = nowMs - tailBar.time;
    const isFormingBar = elapsed >= 0 && elapsed < tfMs * 0.90;
    const out: ValidatedCandleSeries = {
      candles: rawCandles,
      closedCandles: rawCandles,
      report: {
        ...cached.baseReport,
        isFormingBar,
      },
    };
    if (isFormingBar && rawLen > 35) {
      let sliced: OHLCV[] | null = null;
      Object.defineProperty(out, 'closedCandles', {
        enumerable: true,
        configurable: true,
        get() {
          if (!sliced) sliced = rawCandles.slice(0, rawLen - 1);
          return sliced;
        },
      });
    }
    return out;
  }

  let droppedBars = 0;
  let repairedBars = 0;

  const cleaned: OHLCV[] = [];
  for (let i = 0; i < rawCandles.length; i++) {
    const c = rawCandles[i];
    if (
      !c ||
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0
    ) {
      droppedBars++;
      continue;
    }

    const fixedHigh = Math.max(c.high, c.open, c.close);
    const fixedLow = Math.min(c.low, c.open, c.close);
    const fixedVol = Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : 0;

    if (fixedHigh !== c.high || fixedLow !== c.low || fixedVol !== c.volume) {
      repairedBars++;
    }

    cleaned.push({
      time: c.time,
      open: c.open,
      high: fixedHigh,
      low: fixedLow,
      close: c.close,
      volume: fixedVol,
    });
  }

  // Ensure chronological order & deduplicate identical timestamps cleanly
  let needsSort = false;
  for (let i = 1; i < cleaned.length; i++) {
    if (cleaned[i].time <= cleaned[i - 1].time) {
      needsSort = true;
      break;
    }
  }

  let ordered = cleaned;
  if (needsSort) {
    cleaned.sort((a, b) => a.time - b.time);
    const deduped: OHLCV[] = [];
    for (let i = 0; i < cleaned.length; i++) {
      if (deduped.length > 0 && cleaned[i].time === deduped[deduped.length - 1].time) {
        deduped[deduped.length - 1] = cleaned[i];
        droppedBars++;
      } else {
        deduped.push(cleaned[i]);
      }
    }
    ordered = deduped;
  }

  let gapCount = 0;
  let flatBars = 0;
  let volumeBars = 0;

  for (let i = 0; i < ordered.length; i++) {
    const bar = ordered[i];
    if (bar.volume > 0) volumeBars++;
    if (bar.high === bar.low && bar.open === bar.close) {
      flatBars++;
    }
    if (i > 0) {
      const dt = bar.time - ordered[i - 1].time;
      // Allow weekends/market holidays on stocks/forex; flag abnormal multi-period gaps
      const maxExpectedGap =
        market === 'crypto' ? tfMs * 3.5 : timeframe === '1d' ? tfMs * 5.5 : tfMs * 24;
      if (dt > maxExpectedGap) {
        gapCount++;
      }
    }
  }

  const hasRealVolume = volumeBars >= Math.max(5, Math.floor(ordered.length * 0.25));

  // Detect live forming final bar (only when timestamp is actively inside current bar window)
  const lastBar = ordered[ordered.length - 1];
  let isFormingBar = false;
  if (lastBar) {
    const elapsed = nowMs - lastBar.time;
    if (elapsed >= 0 && elapsed < tfMs * 0.90) {
      isFormingBar = true;
    }
  }

  const closedCandles =
    isFormingBar && ordered.length > 35 ? ordered.slice(0, ordered.length - 1) : ordered;

  const issues: string[] = [];
  if (ordered.length < 30) {
    issues.push(`Insufficient valid OHLCV bars (${ordered.length} < 30)`);
  }
  if (droppedBars > Math.max(3, Math.floor(rawCandles.length * 0.05))) {
    issues.push(`High corrupt/duplicate bar drop rate (${droppedBars} bars dropped)`);
  }
  if (flatBars > Math.floor(ordered.length * 0.25)) {
    issues.push(`Stale/frozen price feed (${flatBars}/${ordered.length} zero-range bars)`);
  }
  if (!hasRealVolume && market !== 'forex') {
    issues.push('Exchange volume feed unavailable across lookback');
  }
  if (gapCount >= 5) {
    issues.push(`Irregular timestamp gaps detected (${gapCount} intervals)`);
  }

  let qualityScore = 100;
  qualityScore -= Math.min(35, droppedBars * 3);
  qualityScore -= Math.min(20, repairedBars * 2);
  qualityScore -= Math.min(20, gapCount * 3);
  if (flatBars > ordered.length * 0.15) qualityScore -= 20;
  if (ordered.length < 60) qualityScore -= 15;
  qualityScore = Math.max(0, Math.min(100, Math.round(qualityScore)));

  const isValid = ordered.length >= 30 && flatBars < ordered.length * 0.65 && qualityScore >= 35;

  const report: DataIntegrityReport = {
    isValid,
    totalBars: ordered.length,
    droppedBars,
    repairedBars,
    gapCount,
    hasRealVolume,
    isFormingBar,
    qualityScore,
    issues,
  };

  if (ordered.length > 0 && droppedBars === 0 && repairedBars === 0) {
    const oFirst = ordered[0];
    const oLast = ordered[ordered.length - 1];
    cleanValidationCache.set(ordered, {
      key: cacheKey,
      len: ordered.length,
      firstTime: oFirst.time,
      lastTime: oLast.time,
      lastOpen: oLast.open,
      lastHigh: oLast.high,
      lastLow: oLast.low,
      lastClose: oLast.close,
      lastVolume: oLast.volume,
      baseReport: {
        isValid,
        totalBars: ordered.length,
        droppedBars: 0,
        repairedBars: 0,
        gapCount,
        hasRealVolume,
        qualityScore,
        issues,
      },
    });
  }

  return {
    candles: ordered,
    closedCandles,
    report,
  };
}
