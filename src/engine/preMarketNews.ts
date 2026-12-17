import {
  MarketNewsSession,
  NewsSentiment,
  PreMarketCatalystType,
  PreMarketNewsFilters,
  PreMarketNewsItem,
} from '../types/premarketNews';
import { epochMsToZoned } from './timeTravel';
import { findUniverseItem } from './universe';
import { parseRssXmlItems } from './liveNewsFeed';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SEC_USER_AGENT = 'MaqsudTradingAI/1.0 (research@maqsudtrading.local)';

export const DEFAULT_PREMARKET_SCAN_TICKERS = [
  'AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMD', 'META', 'AMZN', 'GOOGL', 'NFLX', 'AVGO',
  'PLTR', 'SMCI', 'ARM', 'MU', 'INTC', 'CRM', 'ORCL', 'ADBE', 'PANW', 'SNOW',
  'JPM', 'BAC', 'GS', 'V', 'MA', 'SOFI', 'PYPL',
  'LLY', 'MRNA', 'PFE', 'VRTX', 'REGN', 'UNH',
  'BA', 'CAT', 'LMT', 'XOM', 'CVX', 'OXY',
  'WMT', 'COST', 'HD', 'NKE', 'SBUX', 'RIVN',
];

const NEWS_CACHE_TTL_MS = 90 * 1000;
const newsCache = new Map<string, { timestamp: number; items: PreMarketNewsItem[] }>();

interface PreMarketQuoteSnapshot {
  price: number | null;
  preMarketPrice: number | null;
  preMarketChangePct: number | null;
  preMarketVolume: number | null;
}

export function classifyEtMarketSession(publishedMs: number): {
  session: MarketNewsSession;
  releasedBeforeOpen: boolean;
  publishedAtEt: string;
  etTimeOnly: string;
} {
  const { date, time } = epochMsToZoned(publishedMs, 'America/New_York');
  const publishedAtEt = `${date} ${time} ET`;
  // HH:MM:SS lexical comparison works cleanly on zero-padded 24h strings
  if (time >= '04:00:00' && time < '09:30:00') {
    return { session: 'PRE_MARKET', releasedBeforeOpen: true, publishedAtEt, etTimeOnly: time };
  }
  if (time >= '16:00:00' || time < '04:00:00') {
    return { session: 'OVERNIGHT_BEFORE_OPEN', releasedBeforeOpen: true, publishedAtEt, etTimeOnly: time };
  }
  return { session: 'REGULAR_HOURS', releasedBeforeOpen: false, publishedAtEt, etTimeOnly: time };
}

export function classifyCatalystType(title: string, summary = '', sourceFeed?: string): PreMarketCatalystType {
  const text = `${title} ${summary}`.toLowerCase();
  if (
    /\b(fda|fda clears|fda approves|fast track|orphan drug|phase [123]|clinical trial|positive readout|pdufa|drug approval|biotech|breakthrough therapy|complete response letter|nda|bla|trial results)\b/.test(text)
  ) {
    return 'FDA / CLINICAL';
  }
  if (
    /\b(acquir|acquisition|acquires|merger|buyout|takeover|take-private|to buy|joint venture|stake purchase|all-cash deal|strategic alternatives|spin-?off)\b/.test(text)
  ) {
    return 'M&A / DEAL';
  }
  if (
    /\b(guidance|outlook|raises forecast|cuts forecast|lowers forecast|raises guidance|boosts guidance|lifts guidance|cuts guidance|slashes guidance|lowers guidance|lifts?\s+\d{4}\s+view|sees q[1-4]|full-year outlook|preliminary revenue|pre-announc|warns on)\b/.test(text)
  ) {
    return 'GUIDANCE';
  }
  if (
    /\b(earnings|eps|eps beat|eps miss|q[1-4]\s*(?:results|revenue|profit)|beats estimates|misses estimates|beats revenue|misses revenue|tops estimates|earnings surprise|quarterly results|financial results)\b/.test(text)
  ) {
    return 'EARNINGS';
  }
  if (
    /\b(upgrade|downgrade|price target|fair value|initiates coverage|overweight|underweight|outperform|underperform|analyst|reiterates buy|thinks so|upside)\b/.test(text)
  ) {
    return 'ANALYST RATING';
  }
  if (
    /\b(contract|partnership|expands partnership|launch|unveils|approved|ai chip|deal with|signs deal|secures|awarded|multi-year deal|multibillion|order for)\b/.test(text)
  ) {
    return 'CONTRACT / PRODUCT';
  }
  if (sourceFeed === 'SEC EDGAR 8-K' || /\b(form 8-k|form 6-k|sec filing|item 2\.02|item 5\.02)\b/.test(text)) {
    return 'SEC FILING';
  }
  return 'GENERAL';
}

export function classifyNewsSentiment(title: string, summary = ''): NewsSentiment {
  const text = `${title} ${summary}`.toLowerCase();
  let bullMatches = (
    text.match(
      /\b(beat|beats|surge|surges|soar|soars|rocket|rockets|skyrocket|skyrockets|jump|jumps|upgrade|upgraded|raises|raised|boosts|lifts?|lifted|upside|overweight|outperform|strong|record|approval|approved|clears|wins|win|secures|awarded|signs deal|contract|buyback|partnership|bullish|accelerates|growth|profit|exceeds|tops|rebound|rally|rallies|breakout|breaks out|reasonable|buy rating|reiterates buy|raises dividend|stock split)\b/g
    ) || []
  ).length;
  let bearMatches = (
    text.match(
      /\b(miss|misses|plunge|plunges|tumble|tumbles|sink|sinks|drop|drops|fall|falls|slump|slumps|downgrade|downgraded|cuts?|slashes|slashed|lowers|lowered|trim|trims|trimmed|underweight|underperform|weak|warning|warns|lawsuit|class action|probe|sec probe|doj probe|investigation|delay|delayed|rejected|recall|loss|losses|dilution|offering|secondary offering|share sale|layoffs|restructuring|export ban|halted|bearish|disappoints|selloff|sell-off|bankruptcy|default|subpoena|funding strain)\b/g
    ) || []
  ).length;

  const ptMatch = text.match(
    /price target\s+(?:(?:raised|lowered|cut|adjusted|trimmed|boosted|lifted|hiked)\s+)?(?:to\s+)?\$(\d+(?:\.\d+)?)\s+from\s+\$(\d+(?:\.\d+)?)/i
  );
  if (ptMatch) {
    const newPt = Number(ptMatch[1]);
    const oldPt = Number(ptMatch[2]);
    if (Number.isFinite(newPt) && Number.isFinite(oldPt) && oldPt > 0) {
      if (newPt > oldPt * 1.01) bullMatches += 2;
      else if (newPt < oldPt * 0.99) bearMatches += 2;
    }
  }

  if (/\bfair value trim|price target cut|cuts target|cuts outlook|lowers outlook|slashes guidance|cuts guidance\b/i.test(text)) {
    bearMatches += 1;
  }

  if (bullMatches > bearMatches) return 'BULLISH';
  if (bearMatches > bullMatches) return 'BEARISH';
  return 'NEUTRAL';
}

export function computeCatalystScore(params: {
  catalystType: PreMarketCatalystType;
  session: MarketNewsSession;
  preMarketChangePct: number | null;
  sentiment: NewsSentiment;
  ageHours: number;
}): number {
  let score = 40;
  switch (params.catalystType) {
    case 'EARNINGS':
    case 'GUIDANCE':
    case 'FDA / CLINICAL':
    case 'M&A / DEAL':
      score += 26;
      break;
    case 'ANALYST RATING':
    case 'CONTRACT / PRODUCT':
      score += 18;
      break;
    case 'SEC FILING':
      score += 14;
      break;
    default:
      score += 6;
  }

  if (params.session === 'PRE_MARKET') score += 16;
  else if (params.session === 'OVERNIGHT_BEFORE_OPEN') score += 10;

  if (params.preMarketChangePct !== null) {
    const absMove = Math.abs(params.preMarketChangePct);
    score += Math.min(18, Math.round(absMove * 2.5));
  }

  if (params.sentiment !== 'NEUTRAL') score += 4;
  if (params.ageHours <= 4) score += 6;
  else if (params.ageHours <= 12) score += 3;
  else if (params.ageHours > 36) score -= 8;

  return Math.max(5, Math.min(100, Math.round(score)));
}

async function fetchPreMarketQuoteSnapshot(symbol: string): Promise<PreMarketQuoteSnapshot> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=2d&includePrePost=true`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) {
      return { price: null, preMarketPrice: null, preMarketChangePct: null, preMarketVolume: null };
    }
    const json = await res.json();
    const result = json?.chart?.result?.[0];
    const meta = result?.meta || {};
    const prevClose = Number(meta?.chartPreviousClose ?? meta?.previousClose);
    const regPrice = Number(meta?.regularMarketPrice);
    const price = Number.isFinite(regPrice) && regPrice > 0 ? regPrice : null;

    const timestamps: number[] = Array.isArray(result?.timestamp) ? result.timestamp : [];
    const quote = result?.indicators?.quote?.[0] || {};
    const closes: Array<number | null> = Array.isArray(quote?.close) ? quote.close : [];
    const volumes: Array<number | null> = Array.isArray(quote?.volume) ? quote.volume : [];

    // Collect pre-market bars (04:00:00 - 09:29:59 ET) from the latest day available in the 2d chart
    let latestDateEt = '';
    for (let i = timestamps.length - 1; i >= 0; i--) {
      const z = epochMsToZoned(timestamps[i] * 1000, 'America/New_York');
      if (z.time >= '04:00:00' && z.time < '09:30:00' && closes[i] != null) {
        latestDateEt = z.date;
        break;
      }
    }

    let preMarketPrice: number | null = null;
    let preMarketVolume = 0;
    let sawPreBar = false;
    if (latestDateEt) {
      for (let i = 0; i < timestamps.length; i++) {
        const c = closes[i];
        if (c === null || !Number.isFinite(c)) continue;
        const z = epochMsToZoned(timestamps[i] * 1000, 'America/New_York');
        if (z.date === latestDateEt && z.time >= '04:00:00' && z.time < '09:30:00') {
          preMarketPrice = Number(c.toFixed(2));
          preMarketVolume += Number(volumes[i] || 0);
          sawPreBar = true;
        }
      }
    }

    const refClose =
      Number.isFinite(prevClose) && prevClose > 0
        ? prevClose
        : price;
    const preMarketChangePct =
      preMarketPrice !== null && refClose && refClose > 0
        ? Number((((preMarketPrice - refClose) / refClose) * 100).toFixed(2))
        : null;

    return {
      price,
      preMarketPrice,
      preMarketChangePct,
      preMarketVolume: sawPreBar ? Math.round(preMarketVolume) : null,
    };
  } catch {
    return { price: null, preMarketPrice: null, preMarketChangePct: null, preMarketVolume: null };
  }
}

async function fetchYahooSearchNewsForTicker(symbol: string): Promise<{
  items: Array<{
    uuid: string;
    title: string;
    summary: string;
    publisher: string;
    link: string;
    publishedMs: number;
    sourceFeed: 'Yahoo News' | 'Yahoo RSS';
  }>;
  companyName?: string;
  sector?: string;
  industry?: string;
}> {
  const out: Array<{
    uuid: string;
    title: string;
    summary: string;
    publisher: string;
    link: string;
    publishedMs: number;
    sourceFeed: 'Yahoo News' | 'Yahoo RSS';
  }> = [];
  let companyName: string | undefined;
  let sector: string | undefined;
  let industry: string | undefined;

  try {
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=2&newsCount=12&enableFuzzyQuery=false`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const json = await res.json();
      const quotes = Array.isArray(json?.quotes) ? json.quotes : [];
      const exactQuote =
        quotes.find((q: any) => String(q?.symbol || '').toUpperCase() === symbol) || quotes[0];
      if (exactQuote) {
        const rawName = String(exactQuote.longname || exactQuote.shortname || '').trim();
        if (rawName) companyName = rawName;
        if (typeof exactQuote.sectorDisp === 'string' && exactQuote.sectorDisp.trim()) {
          sector = exactQuote.sectorDisp.trim();
        } else if (typeof exactQuote.sector === 'string' && exactQuote.sector.trim()) {
          sector = exactQuote.sector.trim();
        }
        if (typeof exactQuote.industryDisp === 'string' && exactQuote.industryDisp.trim()) {
          industry = exactQuote.industryDisp.trim();
        } else if (typeof exactQuote.industry === 'string' && exactQuote.industry.trim()) {
          industry = exactQuote.industry.trim();
        }
      }

      const news = Array.isArray(json?.news) ? json.news : [];
      for (const n of news) {
        const title = String(n?.title || '').trim();
        const link = String(n?.link || '').trim();
        const tsSec = Number(n?.providerPublishTime);
        const related: string[] = Array.isArray(n?.relatedTickers) ? n.relatedTickers : [];
        if (!title || !Number.isFinite(tsSec) || tsSec <= 0) continue;
        const mentionsSym =
          related.some((t) => String(t).toUpperCase() === symbol) ||
          title.toUpperCase().includes(symbol);
        if (!mentionsSym && related.length > 0) continue;

        out.push({
          uuid: String(n?.uuid || `${symbol}-${tsSec}-${title.slice(0, 24)}`),
          title,
          summary: '',
          publisher: String(n?.publisher || 'Yahoo Finance'),
          link: link || `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/news`,
          publishedMs: tsSec * 1000,
          sourceFeed: 'Yahoo News',
        });
      }
    }
  } catch {
    // non-fatal
  }

  return { items: out, companyName, sector, industry };
}

function stripXmlTag(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

async function fetchYahooRssForTicker(symbol: string): Promise<Array<{
  uuid: string;
  title: string;
  summary: string;
  publisher: string;
  link: string;
  publishedMs: number;
  sourceFeed: 'Yahoo RSS';
}>> {
  try {
    const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
    const parsed: Array<{
      uuid: string;
      title: string;
      summary: string;
      publisher: string;
      link: string;
      publishedMs: number;
      sourceFeed: 'Yahoo RSS';
    }> = [];

    for (const block of items.slice(0, 8)) {
      const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
      const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/);
      const descMatch = block.match(/<description>([\s\S]*?)<\/description>/);
      const pubMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
      const title = titleMatch ? stripXmlTag(titleMatch[1]) : '';
      const pubMs = pubMatch ? Date.parse(stripXmlTag(pubMatch[1])) : NaN;
      if (!title || !Number.isFinite(pubMs)) continue;

      parsed.push({
        uuid: `${symbol}-rss-${pubMs}-${title.slice(0, 24)}`,
        title,
        summary: descMatch ? stripXmlTag(descMatch[1]).slice(0, 260) : '',
        publisher: 'Yahoo Finance RSS',
        link: linkMatch ? stripXmlTag(linkMatch[1]) : `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`,
        publishedMs: pubMs,
        sourceFeed: 'Yahoo RSS',
      });
    }
    return parsed;
  } catch {
    return [];
  }
}

async function fetchGoogleNewsRssForTicker(
  symbol: string,
  companyHint?: string
): Promise<Array<{
  uuid: string;
  title: string;
  summary: string;
  publisher: string;
  link: string;
  publishedMs: number;
  sourceFeed: 'Google News';
}>> {
  try {
    const cleanSym = symbol.trim().toUpperCase();
    const cleanCompany = (companyHint || '')
      .replace(/\b(inc|incorporated|corp|corporation|co|company|holdings?|plc|ltd|limited|group)\b\.?/gi, '')
      .replace(/[^a-zA-Z0-9\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const query =
      cleanCompany && cleanCompany.length >= 4 && cleanCompany.toUpperCase() !== cleanSym
        ? `${cleanSym} "${cleanCompany}" stock`
        : `${cleanSym} stock`;
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
      signal: AbortSignal.timeout(2400),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const parsed = parseRssXmlItems(xml, 'Google News', 'Google News', 8);
    return parsed.map((item, idx) => ({
      uuid: `${cleanSym}-gnews-${item.publishedMs}-${idx}`,
      title: item.title,
      summary: item.summary,
      publisher: item.publisher || 'Google News',
      link: item.link || `https://finance.yahoo.com/quote/${encodeURIComponent(cleanSym)}/news`,
      publishedMs: item.publishedMs,
      sourceFeed: 'Google News' as const,
    }));
  } catch {
    return [];
  }
}

let secMapCachePromise: Promise<Map<string, string>> | null = null;
async function getSecCikMap(): Promise<Map<string, string>> {
  if (secMapCachePromise) return secMapCachePromise;
  secMapCachePromise = (async () => {
    const out = new Map<string, string>();
    try {
      const res = await fetch('https://www.sec.gov/files/company_tickers.json', {
        headers: { 'User-Agent': SEC_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return out;
      const json = await res.json();
      for (const entry of Object.values(json || {}) as any[]) {
        const ticker = String(entry?.ticker || '').trim().toUpperCase();
        const cik = entry?.cik_str;
        if (ticker && cik !== undefined && cik !== null) {
          out.set(ticker, String(cik).padStart(10, '0'));
        }
      }
    } catch {
      // non-fatal
    }
    return out;
  })();
  return secMapCachePromise;
}

async function fetchSecRecent8KFilings(symbol: string, lookbackMs: number): Promise<Array<{
  uuid: string;
  title: string;
  summary: string;
  publisher: string;
  link: string;
  publishedMs: number;
  sourceFeed: 'SEC EDGAR 8-K';
}>> {
  try {
    const cikMap = await getSecCikMap();
    const cik = cikMap.get(symbol.toUpperCase());
    if (!cik) return [];
    const res = await fetch(`https://data.sec.gov/submissions/CIK${cik}.json`, {
      headers: { 'User-Agent': SEC_USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const json = await res.json();
    const recent = json?.filings?.recent;
    if (!recent || !Array.isArray(recent.form)) return [];

    const forms: string[] = recent.form || [];
    const dates: string[] = recent.acceptanceDateTime || [];
    const desc: string[] = recent.primaryDocDescription || [];
    const accNums: string[] = recent.accessionNumber || [];
    const docs: string[] = recent.primaryDocument || [];
    const itemsList: string[] = recent.items || [];

    const nowMs = Date.now();
    const out: Array<{
      uuid: string;
      title: string;
      summary: string;
      publisher: string;
      link: string;
      publishedMs: number;
      sourceFeed: 'SEC EDGAR 8-K';
    }> = [];

    for (let i = 0; i < Math.min(forms.length, 40); i++) {
      const form = String(forms[i] || '');
      if (form !== '8-K' && form !== '6-K') continue;
      const dtStr = String(dates[i] || '');
      const ms = Date.parse(dtStr);
      if (!Number.isFinite(ms) || nowMs - ms > lookbackMs) continue;

      const itemsTag = String(itemsList[i] || '').trim();
      const accRaw = String(accNums[i] || '');
      const accNoDash = accRaw.replace(/-/g, '');
      const docName = String(docs[i] || '');
      const link =
        accNoDash && docName
          ? `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accNoDash}/${docName}`
          : `https://www.sec.gov/edgar/browse/?CIK=${cik}`;

      out.push({
        uuid: `${symbol}-sec-${accRaw || ms}`,
        title: `${symbol} Form ${form} Current Report${itemsTag ? ` (Items ${itemsTag})` : ''}`,
        summary: desc[i] ? String(desc[i]) : `Material event SEC Form ${form} accepted at ${dtStr}`,
        publisher: 'SEC EDGAR',
        link,
        publishedMs: ms,
        sourceFeed: 'SEC EDGAR 8-K',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export interface TickerSignalNewsResult {
  items: PreMarketNewsItem[];
  companyName?: string;
  sector?: string;
  industry?: string;
}

const signalNewsMetaCache = new Map<
  string,
  { timestamp: number; result: TickerSignalNewsResult }
>();

export function isGenericSyndicatedListicle(title: string): boolean {
  return /\b(?:market forecast to grow from \$|market size worth \$|profiling\s+.{1,60}\s+key players|market research report \d{4}|global\s+.{1,40}\s+market to reach \$)\b/i.test(
    title
  );
}

export async function fetchTickerNewsForSignal(
  symbol: string,
  lookbackHours = 72,
  companyNameHint?: string
): Promise<TickerSignalNewsResult> {
  const cleanSym = symbol.trim().toUpperCase();
  const cacheKey = `${cleanSym}:${lookbackHours}`;
  const cached = signalNewsMetaCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < NEWS_CACHE_TTL_MS) {
    return cached.result;
  }

  const lookbackMs = lookbackHours * 3_600_000;
  const meta = findUniverseItem(cleanSym);
  const initialNameHint = meta?.Name || companyNameHint;

  const [quote, searchRes, rssNews, googleNews, secNews] = await Promise.all([
    fetchPreMarketQuoteSnapshot(cleanSym),
    fetchYahooSearchNewsForTicker(cleanSym),
    fetchYahooRssForTicker(cleanSym),
    fetchGoogleNewsRssForTicker(cleanSym, initialNameHint),
    fetchSecRecent8KFilings(cleanSym, Math.max(lookbackMs, 14 * 86_400_000)),
  ]);

  const resolvedCompanyName = meta?.Name || searchRes.companyName || companyNameHint || cleanSym;
  const resolvedSector = meta?.Sector || searchRes.sector || null;
  const resolvedIndustry = meta?.Industry || searchRes.industry;

  const combinedRaw = [...searchRes.items, ...rssNews, ...googleNews, ...secNews];
  const seenTitles = new Set<string>();
  const nowMs = Date.now();
  const items: PreMarketNewsItem[] = [];

  for (const raw of combinedRaw) {
    if (isGenericSyndicatedListicle(raw.title)) continue;
    const titleKey = raw.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 64);
    if (!titleKey || seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);

    const ageHours = (nowMs - raw.publishedMs) / 3_600_000;
    if (ageHours > lookbackHours) continue;

    const sessionInfo = classifyEtMarketSession(raw.publishedMs);
    const catalystType = classifyCatalystType(raw.title, raw.summary, raw.sourceFeed);
    const sentiment = classifyNewsSentiment(raw.title, raw.summary);
    const catalystScore = computeCatalystScore({
      catalystType,
      session: sessionInfo.session,
      preMarketChangePct: quote.preMarketChangePct,
      sentiment,
      ageHours,
    });

    items.push({
      id: raw.uuid,
      symbol: cleanSym,
      companyName: resolvedCompanyName,
      sector: resolvedSector,
      title: raw.title,
      summary: raw.summary,
      publisher: raw.publisher,
      sourceFeed: raw.sourceFeed,
      link: raw.link,
      publishedMs: raw.publishedMs,
      publishedAtEt: sessionInfo.publishedAtEt,
      etTimeOnly: sessionInfo.etTimeOnly,
      session: sessionInfo.session,
      releasedBeforeOpen: sessionInfo.releasedBeforeOpen,
      catalystType,
      sentiment,
      catalystScore,
      price: quote.price,
      preMarketPrice: quote.preMarketPrice,
      preMarketChangePct: quote.preMarketChangePct,
      preMarketVolume: quote.preMarketVolume,
    });
  }

  const baseCompanyToken = resolvedCompanyName
    .replace(/\b(inc|corp|corporation|co|company|holdings?|plc|ltd|group|technologies|systems)\b\.?/gi, '')
    .trim()
    .toLowerCase();
  const symLower = cleanSym.toLowerCase();
  items.sort((a, b) => {
    const aText = `${a.title} ${a.summary}`.toLowerCase();
    const bText = `${b.title} ${b.summary}`.toLowerCase();
    const aDirect =
      a.sourceFeed === 'SEC EDGAR 8-K' ||
      aText.includes(symLower) ||
      (baseCompanyToken.length >= 4 && aText.includes(baseCompanyToken));
    const bDirect =
      b.sourceFeed === 'SEC EDGAR 8-K' ||
      bText.includes(symLower) ||
      (baseCompanyToken.length >= 4 && bText.includes(baseCompanyToken));
    if (aDirect !== bDirect) return aDirect ? -1 : 1;
    return b.publishedMs - a.publishedMs;
  });

  const result: TickerSignalNewsResult = {
    items,
    companyName: resolvedCompanyName !== cleanSym ? resolvedCompanyName : searchRes.companyName,
    sector: resolvedSector ?? undefined,
    industry: resolvedIndustry,
  };
  newsCache.set(cacheKey, { timestamp: Date.now(), items });
  signalNewsMetaCache.set(cacheKey, { timestamp: Date.now(), result });
  return result;
}

async function fetchTickerPreMarketItems(
  symbol: string,
  lookbackHours: number
): Promise<PreMarketNewsItem[]> {
  const res = await fetchTickerNewsForSignal(symbol, lookbackHours);
  return res.items;
}

export function filterAndSortPreMarketNews(
  items: PreMarketNewsItem[],
  filters: PreMarketNewsFilters
): PreMarketNewsItem[] {
  const kw = (filters.keyword || '').trim().toLowerCase();
  const secFilter = (filters.sector || 'ALL').trim().toLowerCase();

  const filtered = items.filter((item) => {
    if (filters.sessionFilter === 'before_open' && !item.releasedBeforeOpen) return false;
    if (filters.sessionFilter === 'strict_premarket' && item.session !== 'PRE_MARKET') return false;
    if (filters.catalystType !== 'ALL' && item.catalystType !== filters.catalystType) return false;
    if (filters.sentiment !== 'ALL' && item.sentiment !== filters.sentiment) return false;
    if (secFilter !== 'all' && !(item.sector || '').toLowerCase().includes(secFilter)) return false;

    if (
      filters.minAbsMovePct !== null &&
      filters.minAbsMovePct !== undefined &&
      filters.minAbsMovePct > 0
    ) {
      if (item.preMarketChangePct === null || Math.abs(item.preMarketChangePct) < filters.minAbsMovePct) {
        return false;
      }
    }

    if (kw) {
      const hay = `${item.symbol} ${item.companyName} ${item.title} ${item.summary} ${item.publisher}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  switch (filters.sortBy) {
    case 'highest_impact':
      return sorted.sort((a, b) => b.catalystScore - a.catalystScore || b.publishedMs - a.publishedMs);
    case 'biggest_move':
      return sorted.sort(
        (a, b) =>
          Math.abs(b.preMarketChangePct ?? -1) - Math.abs(a.preMarketChangePct ?? -1) ||
          b.publishedMs - a.publishedMs
      );
    case 'latest_time':
    default:
      return sorted.sort((a, b) => b.publishedMs - a.publishedMs);
  }
}

export async function runPreMarketNewsScreener(
  filters: PreMarketNewsFilters
): Promise<{
  items: PreMarketNewsItem[];
  scannedTickers: number;
  scannedAtEt: string;
}> {
  const tickers =
    Array.isArray(filters.customTickers) && filters.customTickers.length > 0
      ? Array.from(new Set(filters.customTickers.map((t) => t.trim().toUpperCase()).filter(Boolean))).slice(0, 40)
      : DEFAULT_PREMARKET_SCAN_TICKERS.slice(0, 28);

  const lookbackHours = Math.max(12, Math.min(168, filters.lookbackHours ?? 72));
  const CONCURRENCY = 6;
  let cursor = 0;
  const collected: PreMarketNewsItem[] = [];

  const worker = async () => {
    while (cursor < tickers.length) {
      const idx = cursor++;
      const sym = tickers[idx];
      try {
        const res = await fetchTickerPreMarketItems(sym, lookbackHours);
        collected.push(...res);
      } catch {
        // non-fatal
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tickers.length) }, () => worker()));

  const nowZ = epochMsToZoned(Date.now(), 'America/New_York');
  return {
    items: filterAndSortPreMarketNews(collected, filters),
    scannedTickers: tickers.length,
    scannedAtEt: `${nowZ.date} ${nowZ.time} ET`,
  };
}
