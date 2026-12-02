import { OHLCV, MarketType, Timeframe } from '../types/market';
import { US_MARKET_DIRECTORY } from './universe';
import { validateAndCleanCandles } from './dataValidation';

interface CacheEntry {
  timestamp: number;
  data: OHLCV[];
}

const memoryCache = new Map<string, CacheEntry>();
const negativeCache = new Map<string, number>();
const inflightStrictRequests = new Map<string, Promise<OHLCV[] | null>>();
const CACHE_TTL_MS = 8 * 60 * 1000; // 8 minutes
const NEGATIVE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes for dead/404/empty symbols
const MAX_CACHE_ENTRIES = 25000;
let yahooHostCounter = 0;
const yahooHostCooldowns = [0, 0]; // independent per query1 / query2 host

// Alpha Vantage rate-limit pacer & cooldown (free keys allow 1 req/sec & 25 req/day)
let alphaVantageCooldownUntil = 0;
let alphaVantageNextAllowedAt = 0;
let alphaVantageQueueTail: Promise<void> = Promise.resolve();

function getAlphaVantageApiKey(): string | null {
  if (typeof process === 'undefined' || !process.env) return null;
  const key = process.env.ALPHAVANTAGE_API_KEY?.trim();
  return key && key.length >= 8 ? key : null;
}

const BINANCE_BASES = [
  'https://api.binance.com',
  'https://data-api.binance.vision',
  'https://api1.binance.com',
];

const YAHOO_TIMEFRAME_MAP: Record<Timeframe, { interval: string; range: string }> = {
  '1m': { interval: '1m', range: '7d' },
  '5m': { interval: '5m', range: '60d' },
  '15m': { interval: '15m', range: '60d' },
  '30m': { interval: '30m', range: '60d' },
  '1h': { interval: '60m', range: '6mo' },
  '4h': { interval: '60m', range: '1y' },
  '1d': { interval: '1d', range: '2y' },
};

const BINANCE_INTERVAL_MAP: Record<Timeframe, string> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '4h': '4h',
  '1d': '1d',
};

interface FetchResultInternal {
  candles: OHLCV[] | null;
  transient: boolean;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Fetch Binance Klines for Crypto (500-1000 bars for full EMA200 + walk-forward ML warmup)
 */
export async function fetchBinanceKlines(
  symbol: string,
  timeframe: Timeframe,
  externalSignal?: AbortSignal,
  timeoutMs: number = 5000,
  endTimeMs?: number
): Promise<OHLCV[] | null> {
  const interval = BINANCE_INTERVAL_MAP[timeframe];
  const deadline = Date.now() + timeoutMs;
  const endQuery = typeof endTimeMs === 'number' && Number.isFinite(endTimeMs) ? `&endTime=${Math.floor(endTimeMs)}` : '';
  for (const base of BINANCE_BASES) {
    if (externalSignal?.aborted) return null;
    const remaining = deadline - Date.now();
    if (remaining < 400) break;
    try {
      const url = `${base}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=1000${endQuery}`;
      const timeoutSig = AbortSignal.timeout(remaining);
      const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSig]) : timeoutSig;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal,
      });
      if (!res.ok) continue;

      const raw = await res.json();
      if (!Array.isArray(raw) || raw.length === 0) continue;

      const parsed: OHLCV[] = raw
        .map((r: any) => ({
          time: Number(r[0]),
          open: parseFloat(r[1]),
          high: parseFloat(r[2]),
          low: parseFloat(r[3]),
          close: parseFloat(r[4]),
          volume: parseFloat(r[5]),
        }))
        .filter((c) => c.close > 0 && isFinite(c.close));

      const validated = validateAndCleanCandles(parsed, timeframe, 'crypto', endTimeMs ?? Date.now());
      if (validated.candles.length >= 50) {
        return validated.candles;
      }
    } catch {
      // try next base
    }
  }
  return null;
}

async function fetchYahooChartInternal(
  symbol: string,
  timeframe: Timeframe,
  minBars: number = 50,
  externalSignal?: AbortSignal,
  timeoutMs: number = 4500,
  market: MarketType = 'stocks',
  rangeOverride?: string
): Promise<FetchResultInternal> {
  const mapped = YAHOO_TIMEFRAME_MAP[timeframe];
  const interval = mapped.interval;
  const range = rangeOverride || mapped.range;
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  const preferred = yahooHostCounter++ % 2;
  const other = (preferred + 1) % 2;
  const nowStart = Date.now();
  const startIdx =
    yahooHostCooldowns[preferred] > nowStart && yahooHostCooldowns[other] <= nowStart
      ? other
      : preferred;
  const deadline = nowStart + timeoutMs;
  let sawTransient = false;

  const minCooldown = Math.min(yahooHostCooldowns[0], yahooHostCooldowns[1]) - nowStart;
  if (minCooldown > 15 && minCooldown < Math.max(0, deadline - nowStart - 300)) {
    await sleepAbortable(Math.min(80, minCooldown), externalSignal);
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    if (externalSignal?.aborted) return { candles: null, transient: true };
    const remaining = deadline - Date.now();
    if (remaining < 240) return { candles: null, transient: true };

    const hostIdx = (startIdx + attempt) % 2;
    const host = hosts[hostIdx];
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
      const timeoutSig = AbortSignal.timeout(remaining);
      const signal = externalSignal
        ? AbortSignal.any([externalSignal, timeoutSig])
        : timeoutSig;

      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
        signal,
      });

      if (res.status === 404 || res.status === 400 || res.status === 410 || res.status === 422) {
        return { candles: null, transient: false }; // Symbol does not exist; fast-fail
      }
      if (res.status === 429) {
        sawTransient = true;
        yahooHostCooldowns[hostIdx] = Math.max(yahooHostCooldowns[hostIdx], Date.now() + 90);
        if (attempt === 0) {
          // Immediately fail over to the alternate Yahoo host if it is not cooled down
          const altCooldown = yahooHostCooldowns[(hostIdx + 1) % 2] - Date.now();
          if (altCooldown > 15) {
            const jitter = Math.min(45, Math.max(0, deadline - Date.now() - 250));
            if (jitter > 15) await sleepAbortable(jitter, externalSignal);
          }
          continue;
        }
        return { candles: null, transient: true };
      }
      if (!res.ok) {
        sawTransient = true;
        continue;
      }

      const data = await res.json();
      if (data?.chart?.error) {
        return { candles: null, transient: false };
      }
      const result = data?.chart?.result?.[0];
      if (!result) return { candles: null, transient: false };

      const timestamps = result.timestamp;
      const quote = result.indicators?.quote?.[0];
      if (!timestamps || !quote) return { candles: null, transient: false };

      const opens = quote.open || [];
      const highs = quote.high || [];
      const lows = quote.low || [];
      const closes = quote.close || [];
      const volumes = quote.volume || [];

      const rawCandles: OHLCV[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const o = opens[i];
        const h = highs[i];
        const l = lows[i];
        const c = closes[i];
        const v = volumes[i] ?? 0;

        if (o !== null && h !== null && l !== null && c !== null && isFinite(c) && c > 0) {
          rawCandles.push({
            time: timestamps[i] * 1000,
            open: o,
            high: h,
            low: l,
            close: c,
            volume: v,
          });
        }
      }

      const aggregated = timeframe === '4h' && rawCandles.length > 0 ? aggregateTo4H(rawCandles) : rawCandles;
      const validated = validateAndCleanCandles(aggregated, timeframe, market);
      return {
        candles: validated.candles.length >= minBars ? validated.candles : null,
        transient: false,
      };
    } catch (err: any) {
      if (externalSignal?.aborted) return { candles: null, transient: true };
      sawTransient = true;
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        return { candles: null, transient: true };
      }
    }
  }
  return { candles: null, transient: sawTransient };
}

/**
 * Fetch Yahoo Finance chart data, alternating between query1 and query2 hosts
 */
export async function fetchYahooChart(
  symbol: string,
  timeframe: Timeframe,
  minBars: number = 50,
  externalSignal?: AbortSignal,
  timeoutMs: number = 5000
): Promise<OHLCV[] | null> {
  const { candles } = await fetchYahooChartInternal(symbol, timeframe, minBars, externalSignal, timeoutMs);
  return candles;
}

const AV_INTRADAY_MAP: Record<Exclude<Timeframe, '1d'>, string> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '60min',
  '4h': '60min',
};

function parseAlphaVantageTimestamp(rawTs: string): number {
  const normalized = rawTs.includes(' ') ? `${rawTs.replace(' ', 'T')}Z` : `${rawTs}T16:00:00Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : Date.parse(rawTs);
}

async function runAlphaVantageSlot<T>(task: () => Promise<T>): Promise<T | null> {
  if (Date.now() < alphaVantageCooldownUntil) return null;
  const run = alphaVantageQueueTail.then(async () => {
    if (Date.now() < alphaVantageCooldownUntil) return null;
    const waitMs = alphaVantageNextAllowedAt - Date.now();
    if (waitMs > 0) {
      await sleepAbortable(waitMs);
    }
    if (Date.now() < alphaVantageCooldownUntil) return null;
    alphaVantageNextAllowedAt = Date.now() + 1150;
    return task();
  });
  alphaVantageQueueTail = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * Fetch market candles from Alpha Vantage when ALPHAVANTAGE_API_KEY is configured server-side.
 * Automatically paces requests (1.15s interval) and backs off cleanly if quota/rate-limit is reached.
 */
export async function fetchAlphaVantageCandles(
  symbol: string,
  market: MarketType,
  timeframe: Timeframe,
  minBars: number = 50,
  externalSignal?: AbortSignal,
  timeoutMs: number = 5000
): Promise<OHLCV[] | null> {
  const apiKey = getAlphaVantageApiKey();
  if (!apiKey || externalSignal?.aborted || Date.now() < alphaVantageCooldownUntil) {
    return null;
  }
  if (timeframe === '4h' && minBars > 25) {
    return null;
  }

  return runAlphaVantageSlot(async () => {
    if (externalSignal?.aborted) return null;
    try {
      const cleanSym = symbol.trim().toUpperCase();
      let query = '';
      if (market === 'forex') {
        const pair = cleanSym.replace(/=X$/i, '').replace(/[^A-Z]/g, '');
        if (pair.length !== 6) return null;
        const fromSym = pair.slice(0, 3);
        const toSym = pair.slice(3, 6);
        if (timeframe === '1d') {
          query = `function=FX_DAILY&from_symbol=${fromSym}&to_symbol=${toSym}&outputsize=compact`;
        } else {
          query = `function=FX_INTRADAY&from_symbol=${fromSym}&to_symbol=${toSym}&interval=${AV_INTRADAY_MAP[timeframe]}&outputsize=compact`;
        }
      } else if (market === 'crypto') {
        const base = cleanSym.replace(/-(USD|USDT)$/i, '').replace(/(USDT|USDC|BUSD|FDUSD)$/i, '');
        if (!base) return null;
        if (timeframe === '1d') {
          query = `function=DIGITAL_CURRENCY_DAILY&symbol=${encodeURIComponent(base)}&market=USD`;
        } else {
          query = `function=CRYPTO_INTRADAY&symbol=${encodeURIComponent(base)}&market=USD&interval=${AV_INTRADAY_MAP[timeframe]}&outputsize=compact`;
        }
      } else {
        if (timeframe === '1d') {
          query = `function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(cleanSym)}&outputsize=compact`;
        } else {
          query = `function=TIME_SERIES_INTRADAY&symbol=${encodeURIComponent(cleanSym)}&interval=${AV_INTRADAY_MAP[timeframe]}&outputsize=compact`;
        }
      }

      const url = `https://www.alphavantage.co/query?${query}&apikey=${encodeURIComponent(apiKey)}`;
      const timeoutSig = AbortSignal.timeout(timeoutMs);
      const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSig]) : timeoutSig;
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal,
      });
      if (!res.ok) return null;

      const data = await res.json();
      if (!data || typeof data !== 'object') return null;

      const infoMsg = String(data.Information || data.Note || '');
      if (infoMsg) {
        const lowerInfo = infoMsg.toLowerCase();
        if (lowerInfo.includes('25 requests per day') || lowerInfo.includes('daily rate limit')) {
          alphaVantageCooldownUntil = Date.now() + 60 * 60 * 1000;
        } else if (lowerInfo.includes('premium')) {
          return null;
        } else {
          alphaVantageCooldownUntil = Date.now() + 3000;
        }
        return null;
      }

      if (data['Error Message']) return null;

      const seriesKey = Object.keys(data).find((k) => k.toLowerCase().includes('time series'));
      if (!seriesKey || !data[seriesKey] || typeof data[seriesKey] !== 'object') {
        return null;
      }

      const seriesObj = data[seriesKey] as Record<string, Record<string, string>>;
      const rawCandles: OHLCV[] = [];
      for (const [ts, bar] of Object.entries(seriesObj)) {
        const time = parseAlphaVantageTimestamp(ts);
        if (!Number.isFinite(time)) continue;
        const open = parseFloat(bar['1. open'] ?? bar['1a. open (USD)'] ?? '');
        const high = parseFloat(bar['2. high'] ?? bar['2a. high (USD)'] ?? '');
        const low = parseFloat(bar['3. low'] ?? bar['3a. low (USD)'] ?? '');
        const close = parseFloat(bar['4. close'] ?? bar['4a. close (USD)'] ?? '');
        const volume = market === 'forex' ? 0 : parseFloat(bar['5. volume'] ?? '0') || 0;
        if (open > 0 && high > 0 && low > 0 && close > 0 && isFinite(close)) {
          rawCandles.push({ time, open, high, low, close, volume });
        }
      }

      if (rawCandles.length === 0) return null;
      rawCandles.sort((a, b) => a.time - b.time);

      const aggregated = timeframe === '4h' ? aggregateTo4H(rawCandles) : rawCandles;
      const validated = validateAndCleanCandles(aggregated, timeframe, market);
      return validated.candles.length >= minBars ? validated.candles : null;
    } catch {
      return null;
    }
  });
}

function aggregateTo4H(candles1h: OHLCV[]): OHLCV[] {
  const result: OHLCV[] = [];
  const barMs = 4 * 3600 * 1000;
  let currentBucket: OHLCV | null = null;
  let bucketStart = 0;

  for (const c of candles1h) {
    const b = Math.floor(c.time / barMs) * barMs;
    if (b !== bucketStart) {
      if (currentBucket) {
        result.push(currentBucket);
      }
      bucketStart = b;
      currentBucket = {
        time: b,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      };
    } else if (currentBucket) {
      currentBucket.high = Math.max(currentBucket.high, c.high);
      currentBucket.low = Math.min(currentBucket.low, c.low);
      currentBucket.close = c.close;
      currentBucket.volume += c.volume;
    }
  }
  if (currentBucket) {
    result.push(currentBucket);
  }
  return result;
}

/**
 * Deterministic synthetic realistic candles for fallback / offline resilience
 */
export function generateRealisticCandles(
  symbol: string,
  market: MarketType,
  timeframe: Timeframe,
  count: number = 140,
  endTimeMs: number = Date.now()
): OHLCV[] {
  let basePrice = 150;
  let volatility = 0.015;
  let volumeBase = 1000000;
  const s = symbol.toUpperCase();

  const known = US_MARKET_DIRECTORY.find((item) => item.Symbol === s);
  if (known && known.Price) {
    basePrice = known.Price;
  } else if (s.includes('BTC')) {
    basePrice = 90500;
    volatility = 0.02;
    volumeBase = 45000;
  } else if (s.includes('ETH')) {
    basePrice = 3300;
    volatility = 0.025;
    volumeBase = 80000;
  } else if (s.includes('SOL')) {
    basePrice = 210;
    volatility = 0.035;
    volumeBase = 120000;
  } else if (s.includes('EURUSD')) {
    basePrice = 1.054;
    volatility = 0.003;
    volumeBase = 0;
  } else if (s.includes('GBPUSD')) {
    basePrice = 1.265;
    volatility = 0.004;
    volumeBase = 0;
  } else if (s.includes('USDJPY')) {
    basePrice = 154.2;
    volatility = 0.005;
    volumeBase = 0;
  } else if (market === 'forex') {
    basePrice = 1.15;
    volatility = 0.004;
    volumeBase = 0;
  } else if (market === 'crypto') {
    basePrice = 25.0;
    volatility = 0.03;
    volumeBase = 500000;
  }

  let seed = 0;
  for (let i = 0; i < symbol.length; i++) {
    seed = (seed * 31 + symbol.charCodeAt(i)) % 1000000;
  }
  const pseudoRandom = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };

  const intervalMsMap: Record<Timeframe, number> = {
    '1m': 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '30m': 30 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000,
  };

  const stepMs = intervalMsMap[timeframe];
  const now = endTimeMs;
  const startTime = now - count * stepMs;

  const candles: OHLCV[] = [];
  let current = basePrice * (0.85 + pseudoRandom() * 0.3);
  const trendSlope = (pseudoRandom() - 0.45) * 0.001;

  for (let i = 0; i < count; i++) {
    const cycle = Math.sin(i / 14) * 0.005 + Math.cos(i / 6) * 0.003;
    const shock = (pseudoRandom() - 0.49) * volatility;
    const returnPct = trendSlope + cycle + shock;
    const open = current;
    const close = Math.max(0.0001, open * (1 + returnPct));
    const wickHigh = open * (pseudoRandom() * volatility * 0.8);
    const wickLow = open * (pseudoRandom() * volatility * 0.8);
    const high = Math.max(open, close) + wickHigh;
    const low = Math.min(open, close) - wickLow;

    const volMult = 0.5 + pseudoRandom() * 1.5 + (Math.abs(returnPct) > volatility ? 1.2 : 0);
    const volume = volumeBase > 0 ? Math.round(volumeBase * volMult) : 0;

    candles.push({
      time: startTime + i * stepMs,
      open: Number(open.toFixed(6)),
      high: Number(high.toFixed(6)),
      low: Number(low.toFixed(6)),
      close: Number(close.toFixed(6)),
      volume,
    });

    current = close;
  }

  return candles;
}

function resolveHistoricalFetchWindow(
  market: MarketType,
  timeframe: Timeframe,
  asOfMs?: number | null
): { yahooRange: string; binanceEndTime?: number; windowTag: string } {
  const defaultRange = YAHOO_TIMEFRAME_MAP[timeframe].range;
  if (asOfMs == null || !Number.isFinite(asOfMs)) {
    return { yahooRange: defaultRange, binanceEndTime: undefined, windowTag: 'live' };
  }

  const now = Date.now();
  const ageDays = Math.max(0, (now - asOfMs) / 86_400_000);
  let yahooRange = defaultRange;
  if (timeframe === '1d') {
    if (ageDays > 1400) yahooRange = 'max';
    else if (ageDays > 250) yahooRange = '5y';
  } else if ((timeframe === '1h' || timeframe === '4h') && ageDays > 90) {
    yahooRange = '2y';
  }

  if (market === 'crypto') {
    const tfMsMap: Record<Timeframe, number> = {
      '1m': 60_000,
      '5m': 300_000,
      '15m': 900_000,
      '30m': 1_800_000,
      '1h': 3_600_000,
      '4h': 14_400_000,
      '1d': 86_400_000,
    };
    const tfMs = tfMsMap[timeframe] || 86_400_000;
    const barsSinceAsOf = (now - asOfMs) / tfMs;
    if (barsSinceAsOf > 650) {
      const binanceEndTime = Math.min(now, Math.round(asOfMs + 45 * Math.max(tfMs, 86_400_000)));
      return {
        yahooRange,
        binanceEndTime,
        windowTag: `${yahooRange}:end${Math.floor(binanceEndTime / 86_400_000)}`,
      };
    }
  }

  return {
    yahooRange,
    binanceEndTime: undefined,
    windowTag: yahooRange === defaultRange ? 'live' : yahooRange,
  };
}

/**
 * Synchronous read-only lookup into the market candle / negative cache so hot-path screening
 * avoids creating per-symbol timeout timers & Promises when data is already cached.
 */
export function peekMarketCandlesCache(
  symbol: string,
  market: MarketType,
  timeframe: Timeframe,
  minBars: number = timeframe === '1d' ? 100 : 50,
  options: MarketCandleFetchOptions = {}
): OHLCV[] | null | 'miss' {
  const { windowTag } = resolveHistoricalFetchWindow(market, timeframe, options.asOfMs);
  const cacheKey = `${symbol}:${market}:${timeframe}:${windowTag}`;
  const now = Date.now();
  const cached = memoryCache.get(cacheKey);
  if (cached && now - cached.timestamp < CACHE_TTL_MS) {
    return cached.data.length >= minBars ? cached.data : null;
  }
  const negTs = negativeCache.get(cacheKey);
  if (negTs && now - negTs < NEGATIVE_CACHE_TTL_MS) {
    return null;
  }
  return 'miss';
}

export interface MarketCandleFetchOptions {
  useAlphaVantage?: boolean;
  asOfMs?: number | null;
}

/**
 * Strict live market data fetcher (never invents synthetic candles).
 * Used by the whole-market screener and single-ticker analyzer to retrieve genuine OHLCV bars.
 */
export async function getMarketCandlesStrict(
  symbol: string,
  market: MarketType,
  timeframe: Timeframe,
  minBars: number = timeframe === '1d' ? 100 : 50,
  externalSignal?: AbortSignal,
  timeoutMs: number = 4500,
  options: MarketCandleFetchOptions = {}
): Promise<OHLCV[] | null> {
  if (externalSignal?.aborted) return null;

  const { yahooRange, binanceEndTime, windowTag } = resolveHistoricalFetchWindow(market, timeframe, options.asOfMs);
  const cacheKey = `${symbol}:${market}:${timeframe}:${windowTag}`;
  const now = Date.now();
  const cached = memoryCache.get(cacheKey);
  if (cached && now - cached.timestamp < CACHE_TTL_MS) {
    return cached.data.length >= minBars ? cached.data : null;
  }

  const negTs = negativeCache.get(cacheKey);
  if (negTs && now - negTs < NEGATIVE_CACHE_TTL_MS) {
    return null;
  }

  const existingInflight = inflightStrictRequests.get(cacheKey);
  if (existingInflight) {
    const shared = await existingInflight;
    return shared && shared.length >= minBars ? shared : null;
  }

  const allowAlphaVantageFallback =
    Boolean(options.useAlphaVantage) && Boolean(getAlphaVantageApiKey()) && options.asOfMs == null;

  const fetchPromise = (async (): Promise<OHLCV[] | null> => {
    let candles: OHLCV[] | null = null;
    let transient = false;

    if (!externalSignal?.aborted) {
      if (market === 'crypto' || symbol.includes('-USD')) {
        if (symbol.includes('-')) {
          const res = await fetchYahooChartInternal(
            symbol,
            timeframe,
            minBars,
            externalSignal,
            timeoutMs,
            'crypto',
            yahooRange
          );
          candles = res.candles;
          transient = res.transient;
          if (!candles && !externalSignal?.aborted) {
            const binanceSym = symbol.replace('-USD', 'USDT');
            candles = await fetchBinanceKlines(binanceSym, timeframe, externalSignal, timeoutMs, binanceEndTime);
          }
        } else {
          candles = await fetchBinanceKlines(symbol, timeframe, externalSignal, timeoutMs, binanceEndTime);
          if (!candles && !externalSignal?.aborted) {
            const base = symbol.replace(/(USDT|USDC|BUSD|FDUSD)$/, '');
            const res = await fetchYahooChartInternal(
              `${base}-USD`,
              timeframe,
              minBars,
              externalSignal,
              timeoutMs,
              'crypto',
              yahooRange
            );
            candles = res.candles;
            transient = res.transient;
          }
        }
      } else {
        const res = await fetchYahooChartInternal(
          symbol,
          timeframe,
          minBars,
          externalSignal,
          timeoutMs,
          market,
          yahooRange
        );
        candles = res.candles;
        transient = res.transient;
      }
    }

    if (!candles && allowAlphaVantageFallback && minBars <= 100 && !externalSignal?.aborted) {
      candles = await fetchAlphaVantageCandles(symbol, market, timeframe, minBars, externalSignal, timeoutMs);
    }

    if (!candles || candles.length < minBars) {
      if (!externalSignal?.aborted && !transient) {
        if (negativeCache.size >= MAX_CACHE_ENTRIES) {
          const oldestNegKey = negativeCache.keys().next().value;
          if (oldestNegKey !== undefined) negativeCache.delete(oldestNegKey);
        }
        negativeCache.set(cacheKey, Date.now());
      }
      return null;
    }

    if (memoryCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = memoryCache.keys().next().value;
      if (oldestKey !== undefined) memoryCache.delete(oldestKey);
    }
    negativeCache.delete(cacheKey);
    memoryCache.set(cacheKey, {
      timestamp: Date.now(),
      data: candles,
    });

    return candles;
  })();

  inflightStrictRequests.set(cacheKey, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    inflightStrictRequests.delete(cacheKey);
  }
}

/**
 * Fetches optional live companion timeframes for true Multi-Timeframe analysis on single-ticker inspect.
 */
export async function fetchMultiTimeframeBundle(
  symbol: string,
  market: MarketType,
  primaryTimeframe: Timeframe,
  options: MarketCandleFetchOptions = {}
): Promise<Partial<Record<Timeframe, OHLCV[]>>> {
  const mapCompanions: Record<Timeframe, Timeframe[]> = {
    '1m': ['5m', '15m', '1h'],
    '5m': ['15m', '1h', '4h'],
    '15m': ['5m', '1h', '4h'],
    '30m': ['15m', '1h', '1d'],
    '1h': ['15m', '4h', '1d'],
    '4h': ['1h', '1d'],
    '1d': ['1h', '4h'],
  };

  const companions = mapCompanions[primaryTimeframe] || ['1h', '1d'];
  const entries = await Promise.all(
    companions.map(async (tf) => {
      const bars = await getMarketCandlesStrict(symbol, market, tf, 40, undefined, 1500, {
        useAlphaVantage: false,
        asOfMs: options.asOfMs,
      }).catch(() => null);
      return [tf, bars] as const;
    })
  );

  const bundle: Partial<Record<Timeframe, OHLCV[]>> = {};
  for (const [tf, bars] of entries) {
    if (bars && bars.length >= 40) {
      bundle[tf] = bars;
    }
  }
  return bundle;
}

/**
 * Live market data fetcher with metadata (does not cache synthetic fallback)
 */
export async function getMarketCandlesWithMeta(
  symbol: string,
  market: MarketType,
  timeframe: Timeframe,
  options: MarketCandleFetchOptions = {}
): Promise<{ candles: OHLCV[]; dataSource: 'live' | 'simulated' }> {
  const live = await getMarketCandlesStrict(
    symbol,
    market,
    timeframe,
    timeframe === '1d' ? 90 : 50,
    undefined,
    5000,
    {
      useAlphaVantage: options.asOfMs == null,
      asOfMs: options.asOfMs,
    }
  );
  if (live) {
    return { candles: live, dataSource: 'live' };
  }

  const synthetic = generateRealisticCandles(
    symbol,
    market,
    timeframe,
    250,
    options.asOfMs ?? Date.now()
  );
  return { candles: synthetic, dataSource: 'simulated' };
}

/**
 * Main Data Fetcher for single-ticker analysis (live -> calibrated offline fallback)
 */
export async function getMarketCandles(
  symbol: string,
  market: MarketType,
  timeframe: Timeframe,
  options: MarketCandleFetchOptions = {}
): Promise<OHLCV[]> {
  const { candles } = await getMarketCandlesWithMeta(symbol, market, timeframe, options);
  return candles;
}
