import { getEtClockLabel } from './liveNewsFeed';
import { StockUniverseItem } from './universe';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export interface LiveMoverItem {
  symbol: string;
  name: string;
  price: number | null;
  changePct: number | null;
  netChange: number | null;
  volume: number | null;
  marketCap: number | null;
  sector: string | null;
  industry: string | null;
  source: 'yahoo_screener' | 'nasdaq_live';
}

export interface LiveSectorMover {
  sector: string;
  quotedCount: number;
  avgChangePct: number;
  advancers: number;
  decliners: number;
  topGainer: { symbol: string; changePct: number } | null;
  topLoser: { symbol: string; changePct: number } | null;
}

export interface LiveWholeMarketMovers {
  fetchedAtEt: string;
  isHistoricalAsOf: boolean;
  topGainers: LiveMoverItem[];
  topLosers: LiveMoverItem[];
  mostActive: LiveMoverItem[];
  trendingTickers: string[];
  sectorMovers: LiveSectorMover[];
  totalQuotedLive: number;
  sourcesUsed: string[];
}

export interface LiveSparkQuote {
  symbol: string;
  price: number | null;
  changePct: number | null;
  netChange: number | null;
}

const MOVERS_CACHE_TTL_MS = 90 * 1000;
let moversCache: { timestamp: number; data: LiveWholeMarketMovers } | null = null;

const SPARK_CACHE_TTL_MS = 60 * 1000;
const sparkQuoteCache = new Map<string, { timestamp: number; quote: LiveSparkQuote }>();

function toFiniteNumber(val: unknown): number | null {
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function buildSectorMoversFromUniverse(universeStocks?: StockUniverseItem[]): {
  sectorMovers: LiveSectorMover[];
  totalQuotedLive: number;
} {
  if (!universeStocks || universeStocks.length === 0) {
    return { sectorMovers: [], totalQuotedLive: 0 };
  }

  interface Agg {
    quotedCount: number;
    chgSum: number;
    advancers: number;
    decliners: number;
    topGainer: { symbol: string; changePct: number } | null;
    topLoser: { symbol: string; changePct: number } | null;
  }

  const bySector = new Map<string, Agg>();
  let totalQuotedLive = 0;

  for (const item of universeStocks) {
    const chg = item.ChangePct;
    const px = item.Price ?? 0;
    const vol = item.Volume ?? 0;
    if (typeof chg !== 'number' || !Number.isFinite(chg)) continue;
    totalQuotedLive++;

    // Keep sector breadth representative by skipping illiquid sub-$1 prints
    if (px < 1 || vol < 25_000) continue;
    // Clamp extreme outlier penny prints (>150%) from distorting sector average
    const capped = Math.max(-80, Math.min(80, chg));
    const sec = item.Sector && item.Sector !== 'Unknown' ? item.Sector : '';
    if (!sec || sec === 'SEC Registered' || sec === 'US Listed' || sec === 'Miscellaneous') continue;

    let agg = bySector.get(sec);
    if (!agg) {
      agg = {
        quotedCount: 0,
        chgSum: 0,
        advancers: 0,
        decliners: 0,
        topGainer: null,
        topLoser: null,
      };
      bySector.set(sec, agg);
    }

    agg.quotedCount++;
    agg.chgSum += capped;
    if (chg > 0.05) agg.advancers++;
    else if (chg < -0.05) agg.decliners++;

    if ((item.MarketCap ?? 0) >= 300_000_000 || vol >= 250_000) {
      if (!agg.topGainer || chg > agg.topGainer.changePct) {
        agg.topGainer = { symbol: item.Symbol, changePct: Number(chg.toFixed(2)) };
      }
      if (!agg.topLoser || chg < agg.topLoser.changePct) {
        agg.topLoser = { symbol: item.Symbol, changePct: Number(chg.toFixed(2)) };
      }
    }
  }

  const sectorMovers: LiveSectorMover[] = Array.from(bySector.entries())
    .filter(([, agg]) => agg.quotedCount >= 10)
    .map(([sector, agg]) => ({
      sector,
      quotedCount: agg.quotedCount,
      avgChangePct: Number((agg.chgSum / agg.quotedCount).toFixed(2)),
      advancers: agg.advancers,
      decliners: agg.decliners,
      topGainer: agg.topGainer,
      topLoser: agg.topLoser,
    }))
    .sort((a, b) => b.avgChangePct - a.avgChangePct);

  return { sectorMovers, totalQuotedLive };
}

function buildFallbackMoversFromUniverse(
  universeStocks: StockUniverseItem[] | undefined,
  mode: 'gainers' | 'losers' | 'active',
  count: number
): LiveMoverItem[] {
  if (!universeStocks || universeStocks.length === 0) return [];
  const liquid = universeStocks.filter(
    (s) =>
      typeof s.Price === 'number' &&
      s.Price >= 2 &&
      (s.Volume ?? 0) >= 200_000 &&
      (mode === 'active' || typeof s.ChangePct === 'number')
  );
  if (liquid.length === 0) return [];

  const sorted = [...liquid].sort((a, b) => {
    if (mode === 'gainers') return (b.ChangePct ?? -Infinity) - (a.ChangePct ?? -Infinity);
    if (mode === 'losers') return (a.ChangePct ?? Infinity) - (b.ChangePct ?? Infinity);
    return (b.Volume ?? 0) - (a.Volume ?? 0);
  });

  return sorted.slice(0, count).map((s) => ({
    symbol: s.Symbol,
    name: s.Name,
    price: s.Price !== undefined ? Number(s.Price.toFixed(2)) : null,
    changePct: s.ChangePct !== undefined ? Number(s.ChangePct.toFixed(2)) : null,
    netChange: s.NetChange !== undefined ? Number(s.NetChange.toFixed(2)) : null,
    volume: s.Volume ?? null,
    marketCap: s.MarketCap ?? null,
    sector: s.Sector && s.Sector !== 'Unknown' ? s.Sector : null,
    industry: s.Industry && s.Industry !== 'Unknown' ? s.Industry : null,
    source: 'nasdaq_live',
  }));
}

async function fetchYahooPredefinedScreener(
  scrId: 'day_gainers' | 'day_losers' | 'most_actives',
  count: number,
  sectorLookup: Map<string, StockUniverseItem>
): Promise<LiveMoverItem[]> {
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved?scrIds=${encodeURIComponent(
      scrId
    )}&count=${Math.max(5, Math.min(25, count))}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return [];
    const json: any = await res.json();
    const quotes = json?.finance?.result?.[0]?.quotes;
    if (!Array.isArray(quotes)) return [];

    const items: LiveMoverItem[] = [];
    for (const q of quotes) {
      const symbol = String(q?.symbol || '').trim().toUpperCase();
      if (!symbol) continue;
      const meta = sectorLookup.get(symbol);
      const px = toFiniteNumber(q?.regularMarketPrice);
      const chgPct = toFiniteNumber(q?.regularMarketChangePercent);
      const netChg = toFiniteNumber(q?.regularMarketChange);
      const vol = toFiniteNumber(q?.regularMarketVolume);
      const mcap = toFiniteNumber(q?.marketCap);

      items.push({
        symbol,
        name: String(q?.shortName || q?.longName || meta?.Name || symbol).trim(),
        price: px !== null ? Number(px.toFixed(2)) : meta?.Price ?? null,
        changePct: chgPct !== null ? Number(chgPct.toFixed(2)) : meta?.ChangePct ?? null,
        netChange: netChg !== null ? Number(netChg.toFixed(2)) : meta?.NetChange ?? null,
        volume: vol !== null ? Math.round(vol) : meta?.Volume ?? null,
        marketCap: mcap !== null ? Math.round(mcap) : meta?.MarketCap ?? null,
        sector: meta?.Sector && meta.Sector !== 'Unknown' ? meta.Sector : null,
        industry: meta?.Industry && meta.Industry !== 'Unknown' ? meta.Industry : null,
        source: 'yahoo_screener',
      });
    }
    return items.slice(0, count);
  } catch {
    return [];
  }
}

async function fetchYahooTrendingUS(count = 15): Promise<string[]> {
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/trending/US?count=${Math.max(
      5,
      Math.min(25, count)
    )}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return [];
    const json: any = await res.json();
    const quotes = json?.finance?.result?.[0]?.quotes;
    if (!Array.isArray(quotes)) return [];
    return quotes
      .map((q: any) => String(q?.symbol || '').trim().toUpperCase())
      .filter((sym: string) => /^[A-Z][A-Z0-9.-]{0,7}$/.test(sym))
      .slice(0, count);
  } catch {
    return [];
  }
}

/**
 * Fetches live whole-market movers (top gainers, top losers, most active, trending US tickers,
 * and sector breadth/performance across all live-quoted US equities).
 * Strictly returns empty movers for historical Time-Travel `asOfMs` timestamps (zero look-ahead).
 */
export async function fetchLiveWholeMarketMovers(options: {
  asOfMs?: number | null;
  universeStocks?: StockUniverseItem[];
  count?: number;
} = {}): Promise<LiveWholeMarketMovers> {
  const { asOfMs = null, universeStocks = [], count = 12 } = options;
  const nowMs = Date.now();
  const { etLabel } = getEtClockLabel(asOfMs ?? nowMs);

  // Zero look-ahead guarantee for historical Time-Travel mode
  if (asOfMs != null && asOfMs < nowMs - 60_000) {
    return {
      fetchedAtEt: etLabel,
      isHistoricalAsOf: true,
      topGainers: [],
      topLosers: [],
      mostActive: [],
      trendingTickers: [],
      sectorMovers: [],
      totalQuotedLive: 0,
      sourcesUsed: [],
    };
  }

  if (moversCache && nowMs - moversCache.timestamp < MOVERS_CACHE_TTL_MS) {
    const cached = moversCache.data;
    // Recompute sector movers if cache had none and universe now carries live ChangePct
    if (cached.sectorMovers.length === 0 && universeStocks.length > 0) {
      const rebuilt = buildSectorMoversFromUniverse(universeStocks);
      if (rebuilt.sectorMovers.length > 0) {
        const updated = { ...cached, ...rebuilt };
        moversCache = { timestamp: moversCache.timestamp, data: updated };
        return updated;
      }
    }
    return cached;
  }

  const sectorLookup = new Map<string, StockUniverseItem>();
  for (const s of universeStocks) {
    sectorLookup.set(s.Symbol.toUpperCase(), s);
  }

  const [gainersRes, losersRes, activesRes, trendingRes] = await Promise.allSettled([
    fetchYahooPredefinedScreener('day_gainers', count, sectorLookup),
    fetchYahooPredefinedScreener('day_losers', count, sectorLookup),
    fetchYahooPredefinedScreener('most_actives', count, sectorLookup),
    fetchYahooTrendingUS(15),
  ]);

  const sourcesUsed: string[] = [];
  let topGainers = gainersRes.status === 'fulfilled' ? gainersRes.value : [];
  let topLosers = losersRes.status === 'fulfilled' ? losersRes.value : [];
  let mostActive = activesRes.status === 'fulfilled' ? activesRes.value : [];
  const trendingTickers = trendingRes.status === 'fulfilled' ? trendingRes.value : [];

  if (topGainers.length > 0 || topLosers.length > 0 || mostActive.length > 0) {
    sourcesUsed.push('Yahoo Finance Live Screeners');
  }
  if (trendingTickers.length > 0) {
    sourcesUsed.push('Yahoo Finance Trending US');
  }

  const { sectorMovers, totalQuotedLive } = buildSectorMoversFromUniverse(universeStocks);
  if (totalQuotedLive > 0) {
    sourcesUsed.push('Nasdaq Live Market Table');
  }

  // Fallback to live Nasdaq table movers if any Yahoo predefined screener returned empty
  if (topGainers.length === 0) {
    topGainers = buildFallbackMoversFromUniverse(universeStocks, 'gainers', count);
  }
  if (topLosers.length === 0) {
    topLosers = buildFallbackMoversFromUniverse(universeStocks, 'losers', count);
  }
  if (mostActive.length === 0) {
    mostActive = buildFallbackMoversFromUniverse(universeStocks, 'active', count);
  }

  const result: LiveWholeMarketMovers = {
    fetchedAtEt: etLabel,
    isHistoricalAsOf: false,
    topGainers,
    topLosers,
    mostActive,
    trendingTickers,
    sectorMovers,
    totalQuotedLive,
    sourcesUsed,
  };

  if (topGainers.length > 0 || topLosers.length > 0 || mostActive.length > 0 || sectorMovers.length > 0) {
    moversCache = { timestamp: nowMs, data: result };
  }

  return result;
}

/**
 * Fetches live price & % change quotes for up to 20 symbols using Yahoo Finance Spark (~100ms).
 */
export async function fetchLiveQuotesBatch(
  symbols: string[],
  asOfMs?: number | null
): Promise<Map<string, LiveSparkQuote>> {
  const out = new Map<string, LiveSparkQuote>();
  const nowMs = Date.now();
  if (asOfMs != null && asOfMs < nowMs - 60_000) {
    return out;
  }

  const unique = Array.from(
    new Set(
      symbols
        .map((s) => s.trim().toUpperCase())
        .filter((s) => /^[A-Z][A-Z0-9.-]{0,11}$/.test(s))
    )
  ).slice(0, 20);

  const missing: string[] = [];
  for (const sym of unique) {
    const cached = sparkQuoteCache.get(sym);
    if (cached && nowMs - cached.timestamp < SPARK_CACHE_TTL_MS) {
      out.set(sym, cached.quote);
    } else {
      missing.push(sym);
    }
  }

  if (missing.length === 0) return out;

  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/spark?symbols=${encodeURIComponent(
      missing.join(',')
    )}&range=5d&interval=1d`;
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return out;
    const json: any = await res.json();
    if (!json || typeof json !== 'object') return out;

    for (const sym of missing) {
      const entry = json[sym];
      if (!entry || typeof entry !== 'object') continue;
      const priceRaw = toFiniteNumber(entry.fulldayPrice ?? entry.close?.[entry.close.length - 1]);
      const chgPctRaw = toFiniteNumber(entry.fulldayChangePercent);
      const netChgRaw = toFiniteNumber(entry.fulldayChange);

      let price = priceRaw !== null && priceRaw > 0 ? Number(priceRaw.toFixed(2)) : null;
      let changePct = chgPctRaw !== null ? Number(chgPctRaw.toFixed(2)) : null;
      let netChange = netChgRaw !== null ? Number(netChgRaw.toFixed(2)) : null;

      if (changePct === null && Array.isArray(entry.close) && entry.close.length >= 2) {
        const last = toFiniteNumber(entry.close[entry.close.length - 1]);
        const prev = toFiniteNumber(entry.close[entry.close.length - 2]);
        if (last !== null && prev !== null && prev > 0) {
          price = price ?? Number(last.toFixed(2));
          netChange = Number((last - prev).toFixed(2));
          changePct = Number((((last - prev) / prev) * 100).toFixed(2));
        }
      }

      const quote: LiveSparkQuote = { symbol: sym, price, changePct, netChange };
      out.set(sym, quote);
      sparkQuoteCache.set(sym, { timestamp: nowMs, quote });
    }

    if (sparkQuoteCache.size > 400) {
      const oldest = sparkQuoteCache.keys().next().value;
      if (oldest !== undefined) sparkQuoteCache.delete(oldest);
    }
  } catch {
    // non-fatal quote enrichment fallback
  }

  return out;
}
