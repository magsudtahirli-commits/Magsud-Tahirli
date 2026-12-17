import { MarketContext, MarketRegimeState } from '../types/market';
import { computeMarketContextAt, fetchMarketBenchmarkData } from './marketContext';
import { epochMsToZoned } from './timeTravel';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export interface LiveIndexQuote {
  symbol: string;
  label: string;
  price: number | null;
  changePct: number | null;
  extendedPrice: number | null;
  extendedChangePct: number | null;
  extendedSession: 'PRE' | 'POST' | null;
  marketState: string | null;
}

export interface LiveMarketPulse {
  fetchedAtEt: string;
  marketSession: 'PRE_MARKET' | 'REGULAR_HOURS' | 'AFTER_HOURS' | 'CLOSED';
  regime: MarketRegimeState | null;
  indices: LiveIndexQuote[];
  isHistoricalAsOf: boolean;
}

export interface LiveHeadlineItem {
  title: string;
  summary: string;
  publisher: string;
  sourceFeed: string;
  link: string;
  publishedMs: number;
  publishedAtEt: string;
  ageLabel: string;
}

export interface LiveNewsFeedResult {
  fetchedAtEt: string;
  topicQuery: string | null;
  headlines: LiveHeadlineItem[];
  sourcesUsed: string[];
}

const PULSE_CACHE_TTL_MS = 60 * 1000;
let livePulseCache: { timestamp: number; data: LiveMarketPulse } | null = null;

const NEWS_FEED_CACHE_TTL_MS = 90 * 1000;
const liveNewsFeedCache = new Map<string, { timestamp: number; data: LiveNewsFeedResult }>();

export function sanitizeHttpUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#x2018;|&#8216;/gi, "'")
    .replace(/&#x2019;|&#8217;/gi, "'")
    .replace(/&#x201C;|&#8220;/gi, '"')
    .replace(/&#x201D;|&#8221;/gi, '"')
    .replace(/&#x2014;|&#8212;/gi, '—')
    .replace(/&#x2013;|&#8211;/gi, '–')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatRelativeAge(publishedMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.round((nowMs - publishedMs) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  return `${diffDays}d ago`;
}

export function getEtClockLabel(epochMs = Date.now()): {
  etLabel: string;
  marketSession: 'PRE_MARKET' | 'REGULAR_HOURS' | 'AFTER_HOURS' | 'CLOSED';
} {
  const { date, time } = epochMsToZoned(epochMs, 'America/New_York');
  const etLabel = `${date} ${time} ET`;
  let isWeekend = false;
  try {
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
    }).format(new Date(epochMs));
    isWeekend = weekday === 'Sat' || weekday === 'Sun';
  } catch {
    isWeekend = false;
  }

  if (isWeekend) {
    return { etLabel, marketSession: 'CLOSED' };
  }
  if (time >= '04:00:00' && time < '09:30:00') {
    return { etLabel, marketSession: 'PRE_MARKET' };
  }
  if (time >= '09:30:00' && time < '16:00:00') {
    return { etLabel, marketSession: 'REGULAR_HOURS' };
  }
  if (time >= '16:00:00' && time < '20:00:00') {
    return { etLabel, marketSession: 'AFTER_HOURS' };
  }
  return { etLabel, marketSession: 'CLOSED' };
}

export function parseRssXmlItems(
  xml: string,
  defaultPublisher: string,
  sourceFeed: string,
  limit = 10,
  nowMs = Date.now()
): LiveHeadlineItem[] {
  const blocks = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  const items: LiveHeadlineItem[] = [];

  for (const block of blocks.slice(0, limit * 2)) {
    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
    const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/i);
    const descMatch = block.match(/<description>([\s\S]*?)<\/description>/i);
    const pubMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i);

    const rawTitle = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
    const link = linkMatch ? sanitizeHttpUrl(decodeXmlEntities(linkMatch[1])) : '';
    const pubMs = pubMatch ? Date.parse(decodeXmlEntities(pubMatch[1])) : NaN;
    if (!rawTitle || !Number.isFinite(pubMs)) continue;

    let publisher = sourceMatch ? decodeXmlEntities(sourceMatch[1]) : defaultPublisher;
    let title = rawTitle;
    if (sourceMatch && publisher && rawTitle.endsWith(` - ${publisher}`)) {
      title = rawTitle.slice(0, rawTitle.length - ` - ${publisher}`.length).trim();
    }

    const summary = descMatch ? decodeXmlEntities(descMatch[1]).slice(0, 240) : '';
    const z = epochMsToZoned(pubMs, 'America/New_York');
    items.push({
      title,
      summary: summary === title ? '' : summary,
      publisher: publisher || defaultPublisher,
      sourceFeed,
      link,
      publishedMs: pubMs,
      publishedAtEt: `${z.date} ${z.time} ET`,
      ageLabel: formatRelativeAge(pubMs, nowMs),
    });

    if (items.length >= limit) break;
  }

  return items;
}

async function fetchIndexSnapshot(symbol: string, label: string): Promise<LiveIndexQuote> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?interval=5m&range=2d&includePrePost=true`;
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      return {
        symbol,
        label,
        price: null,
        changePct: null,
        extendedPrice: null,
        extendedChangePct: null,
        extendedSession: null,
        marketState: null,
      };
    }

    const json: any = await res.json();
    const result = json?.chart?.result?.[0];
    const meta = result?.meta || {};
    const regPriceRaw = Number(meta?.regularMarketPrice);
    const prevCloseRaw = Number(meta?.chartPreviousClose ?? meta?.previousClose);
    const price = Number.isFinite(regPriceRaw) && regPriceRaw > 0 ? Number(regPriceRaw.toFixed(2)) : null;
    const prevClose = Number.isFinite(prevCloseRaw) && prevCloseRaw > 0 ? prevCloseRaw : null;
    const changePct =
      price !== null && prevClose !== null
        ? Number((((price - prevClose) / prevClose) * 100).toFixed(2))
        : null;

    const prePriceRaw = Number(meta?.preMarketPrice);
    const postPriceRaw = Number(meta?.postMarketPrice);
    const marketState = typeof meta?.marketState === 'string' ? meta.marketState : null;

    let extendedPrice: number | null = null;
    let extendedChangePct: number | null = null;
    let extendedSession: 'PRE' | 'POST' | null = null;

    if (marketState === 'PRE' && Number.isFinite(prePriceRaw) && prePriceRaw > 0) {
      extendedPrice = Number(prePriceRaw.toFixed(2));
      extendedSession = 'PRE';
      const ref = price ?? prevClose;
      if (ref) extendedChangePct = Number((((extendedPrice - ref) / ref) * 100).toFixed(2));
    } else if (
      (marketState === 'POST' || marketState === 'POSTPOST' || marketState === 'CLOSED') &&
      Number.isFinite(postPriceRaw) &&
      postPriceRaw > 0
    ) {
      extendedPrice = Number(postPriceRaw.toFixed(2));
      extendedSession = 'POST';
      if (price) extendedChangePct = Number((((extendedPrice - price) / price) * 100).toFixed(2));
    }

    return {
      symbol,
      label,
      price,
      changePct,
      extendedPrice,
      extendedChangePct,
      extendedSession,
      marketState,
    };
  } catch {
    return {
      symbol,
      label,
      price: null,
      changePct: null,
      extendedPrice: null,
      extendedChangePct: null,
      extendedSession: null,
      marketState: null,
    };
  }
}

export async function fetchLiveMarketPulse(options: {
  asOfMs?: number | null;
} = {}): Promise<LiveMarketPulse> {
  const { asOfMs = null } = options;
  if (asOfMs != null) {
    const benchmark = await fetchMarketBenchmarkData({ asOfMs, timeoutMs: 2500 });
    const ctx: MarketContext | undefined = computeMarketContextAt(
      asOfMs,
      benchmark.spyCandles,
      benchmark.vixCandles
    );
    const { etLabel, marketSession } = getEtClockLabel(asOfMs);
    const indices: LiveIndexQuote[] = [];
    if (ctx?.spyClose) {
      indices.push({
        symbol: 'SPY',
        label: 'S&P 500 ETF',
        price: ctx.spyClose,
        changePct: ctx.spyRet3Pct ?? null,
        extendedPrice: null,
        extendedChangePct: null,
        extendedSession: null,
        marketState: null,
      });
    }
    if (ctx?.vixClose) {
      indices.push({
        symbol: '^VIX',
        label: 'CBOE VIX',
        price: ctx.vixClose,
        changePct: null,
        extendedPrice: null,
        extendedChangePct: null,
        extendedSession: null,
        marketState: null,
      });
    }
    return {
      fetchedAtEt: etLabel,
      marketSession,
      regime: ctx?.regime ?? null,
      indices,
      isHistoricalAsOf: true,
    };
  }

  if (livePulseCache && Date.now() - livePulseCache.timestamp < PULSE_CACHE_TTL_MS) {
    return livePulseCache.data;
  }

  const benchmarkTargets = [
    { symbol: 'SPY', label: 'S&P 500 ETF' },
    { symbol: 'QQQ', label: 'Nasdaq 100 ETF' },
    { symbol: 'DIA', label: 'Dow 30 ETF' },
    { symbol: 'IWM', label: 'Russell 2000 ETF' },
    { symbol: '^VIX', label: 'CBOE VIX' },
  ];

  const [quotes, benchmarkData] = await Promise.all([
    Promise.all(benchmarkTargets.map((t) => fetchIndexSnapshot(t.symbol, t.label))),
    fetchMarketBenchmarkData({ timeoutMs: 2500 }).catch(() => ({ spyCandles: null, vixCandles: null })),
  ]);

  const nowMs = Date.now();
  const ctx = computeMarketContextAt(nowMs, benchmarkData.spyCandles, benchmarkData.vixCandles);
  const { etLabel, marketSession } = getEtClockLabel(nowMs);

  const pulse: LiveMarketPulse = {
    fetchedAtEt: etLabel,
    marketSession,
    regime: ctx?.regime ?? null,
    indices: quotes.filter((q) => q.price !== null),
    isHistoricalAsOf: false,
  };

  livePulseCache = { timestamp: nowMs, data: pulse };
  return pulse;
}

async function fetchRssFeedSafe(
  url: string,
  defaultPublisher: string,
  sourceFeed: string,
  limit = 10,
  nowMs = Date.now()
): Promise<LiveHeadlineItem[]> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/rss+xml, application/xml, text/xml, */*',
      },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    return parseRssXmlItems(xml, defaultPublisher, sourceFeed, limit, nowMs);
  } catch {
    return [];
  }
}

async function fetchYahooTopicSearchNews(
  query: string,
  nowMs = Date.now()
): Promise<LiveHeadlineItem[]> {
  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
      query
    )}&quotesCount=2&newsCount=10&enableFuzzyQuery=true`;
    const res = await fetch(url, {
      headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return [];
    const json: any = await res.json();
    const rawNews = Array.isArray(json?.news) ? json.news : [];
    const out: LiveHeadlineItem[] = [];
    for (const item of rawNews) {
      const title = String(item?.title || '').trim();
      const link = sanitizeHttpUrl(String(item?.link || ''));
      const tsSec = Number(item?.providerPublishTime);
      if (!title || !Number.isFinite(tsSec) || tsSec <= 0) continue;
      const pubMs = tsSec * 1000;
      const z = epochMsToZoned(pubMs, 'America/New_York');
      out.push({
        title,
        summary: '',
        publisher: String(item?.publisher || 'Yahoo Finance'),
        sourceFeed: 'Yahoo Finance Search',
        link,
        publishedMs: pubMs,
        publishedAtEt: `${z.date} ${z.time} ET`,
        ageLabel: formatRelativeAge(pubMs, nowMs),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function fetchLiveNewsFeed(options: {
  topicQuery?: string | null;
  asOfMs?: number | null;
  maxItems?: number;
} = {}): Promise<LiveNewsFeedResult> {
  const { topicQuery = null, asOfMs = null, maxItems = 14 } = options;
  const nowMs = Date.now();
  const { etLabel } = getEtClockLabel(asOfMs ?? nowMs);

  // Respect historical Time-Travel backtests: do not pull present-day news into past simulations
  if (asOfMs != null && asOfMs < nowMs - 60_000) {
    return {
      fetchedAtEt: etLabel,
      topicQuery: topicQuery || null,
      headlines: [],
      sourcesUsed: [],
    };
  }

  const cleanTopic = topicQuery ? topicQuery.trim().slice(0, 120) : '';
  const cacheKey = cleanTopic.toLowerCase() || '__general_market__';
  const cached = liveNewsFeedCache.get(cacheKey);
  if (cached && nowMs - cached.timestamp < NEWS_FEED_CACHE_TTL_MS) {
    return {
      ...cached.data,
      headlines: cached.data.headlines.slice(0, maxItems),
    };
  }

  const requests: Array<{ source: string; promise: Promise<LiveHeadlineItem[]> }> = [
    {
      source: 'Yahoo Market RSS',
      promise: fetchRssFeedSafe(
        'https://feeds.finance.yahoo.com/rss/2.0/headline?s=SPY,QQQ,^GSPC,^IXIC&region=US&lang=en-US',
        'Yahoo Finance',
        'Yahoo Market RSS',
        8,
        nowMs
      ),
    },
    {
      source: 'CNBC Finance',
      promise: fetchRssFeedSafe(
        'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664',
        'CNBC',
        'CNBC Finance',
        8,
        nowMs
      ),
    },
    {
      source: 'MarketWatch',
      promise: fetchRssFeedSafe(
        'https://feeds.content.dowjones.io/public/rss/mw_topstories',
        'MarketWatch',
        'MarketWatch',
        8,
        nowMs
      ),
    },
    {
      source: 'Google News Top Stories',
      promise: fetchRssFeedSafe(
        'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en',
        'Google News',
        'Google News Top Stories',
        8,
        nowMs
      ),
    },
  ];

  if (cleanTopic) {
    requests.unshift(
      {
        source: 'Google News Topic Search',
        promise: fetchRssFeedSafe(
          `https://news.google.com/rss/search?q=${encodeURIComponent(cleanTopic)}&hl=en-US&gl=US&ceid=US:en`,
          'Google News',
          'Google News Topic Search',
          10,
          nowMs
        ),
      },
      {
        source: 'Yahoo Finance Search',
        promise: fetchYahooTopicSearchNews(cleanTopic, nowMs),
      }
    );
  }

  const settled = await Promise.allSettled(requests.map((r) => r.promise));
  const combined: LiveHeadlineItem[] = [];
  const sourcesUsed = new Set<string>();

  settled.forEach((res, idx) => {
    if (res.status === 'fulfilled' && res.value.length > 0) {
      sourcesUsed.add(requests[idx].source);
      combined.push(...res.value);
    }
  });

  // Prioritize topic-search results when cleanTopic is specified, while preserving freshness
  const deduped: LiveHeadlineItem[] = [];
  const seenKeys = new Set<string>();
  const sorted = combined
    .filter((item) => item.publishedMs <= nowMs + 5 * 60_000)
    .sort((a, b) => {
      if (cleanTopic) {
        const aIsTopic = a.sourceFeed.includes('Search') ? 1 : 0;
        const bIsTopic = b.sourceFeed.includes('Search') ? 1 : 0;
        if (aIsTopic !== bIsTopic) return bIsTopic - aIsTopic;
      }
      return b.publishedMs - a.publishedMs;
    });

  for (const item of sorted) {
    const key = item.title
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 56);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push(item);
  }

  const result: LiveNewsFeedResult = {
    fetchedAtEt: etLabel,
    topicQuery: cleanTopic || null,
    headlines: deduped.slice(0, Math.max(maxItems, 18)),
    sourcesUsed: Array.from(sourcesUsed),
  };

  if (deduped.length > 0) {
    liveNewsFeedCache.set(cacheKey, { timestamp: nowMs, data: result });
    if (liveNewsFeedCache.size > 40) {
      const oldest = liveNewsFeedCache.keys().next().value;
      if (oldest !== undefined) liveNewsFeedCache.delete(oldest);
    }
  }

  return {
    ...result,
    headlines: deduped.slice(0, maxItems),
  };
}
