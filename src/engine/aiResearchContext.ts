import { FundamentalAnalysisResult } from '../types/fundamental';
import { PreMarketNewsItem } from '../types/premarketNews';
import { LiveMarketPulse, LiveNewsFeedResult } from './liveNewsFeed';

export function isFundamentalNewsQuestion(text: string): boolean {
  return /\b(fundamental|fundamentals|financial statement|earnings|revenue|profit|cash flow|valuation|news|headline|headlines|filing|guidance|clinical trial|fda|acquisition|merger|analyst rating|business update|catalyst|catalysts)\b/i.test(
    text
  );
}

export function isTechnicalAnalysisQuestion(text: string): boolean {
  return /\b(technical(?:s| analysis)?|indicator|indicators|rsi|macd|adx|vwap|support|resistance|chart pattern|price action|trend|entry|stop[- ]loss|take[- ]profit|breakout|signal|setup)\b/i.test(
    text
  );
}

export function isBreakingNewsReactionPrompt(text: string): boolean {
  return /\b(react to|breaking news|breaking:|just announced|reportedly|headline|what if|how (?:would|does|will)\s+(?:this|the|that|a|an|any)?\s*(?:surprise|unexpected|breaking|fresh|new)?\s*(?:news|headline|report|filing|deal|recall|approval|ban|tariff|earnings|guidance|offering)|(?:guidance|forecast|outlook)\s+(?:cut|raise|raises|slash|slashes|lower|lowers|hike)|earnings\s+(?:beat|miss|surprise)|just (?:beat|missed|reported|announced|signed|won|recalled|filed|halted|upgraded|downgraded|launched|slashed|raised)|sec probe|class action|fda approv|fda clear)\b/i.test(
    text
  );
}

export function isLiveNewsOrMarketQuestion(text: string): boolean {
  if (isFundamentalNewsQuestion(text) || isBreakingNewsReactionPrompt(text)) return true;
  return /\b(latest|breaking|today|yesterday|this week|right now|currently|happening|going on|what happened|market|markets|stock market|wall street|spy|s&p|nasdaq|dow|russell|vix|fed|fomc|powell|cpi|ppi|inflation|jobs report|payrolls|treasury|yields?|interest rates?|gdp|recession|tariffs?|oil|crude|gold|bitcoin|btc|crypto|pre-?market|after-?hours|movers?|why is .{1,30} (?:up|down|moving|dropping|surging|falling|rallying|crashing|halted)|world news|top stories)\b/i.test(
    text
  );
}

const EXCLUDED_UPPERCASE_WORDS = new Set([
  'A', 'AH', 'AI', 'ALL', 'AM', 'AN', 'AND', 'API', 'ARE', 'AS', 'ASAP', 'AT', 'ATH', 'ATL',
  'ATR', 'AWS', 'BE', 'BIG', 'BTC', 'BUY', 'BY', 'CAN', 'CEO', 'CFO', 'CLI', 'CORS', 'CPI',
  'CPU', 'CSR', 'CSS', 'CTO', 'DCA', 'DO', 'DOM', 'DOW', 'DT', 'EDT', 'EMA', 'EOD', 'EPS',
  'EST', 'ET', 'ETC', 'ETF', 'EU', 'FAQ', 'FCF', 'FDA', 'FED', 'FOMC', 'FOMO', 'FOR', 'FUD',
  'GCP', 'GDP', 'GMT', 'GO', 'GPT', 'GPU', 'HAS', 'HI', 'HIGH', 'HODL', 'HOLD', 'HOW', 'HTML',
  'HTTP', 'HTTPS', 'IDE', 'IMO', 'IN', 'IPO', 'IS', 'IT', 'JSON', 'JWT', 'LLM', 'LOW', 'MACD',
  'ME', 'ML', 'MOM', 'MY', 'NEW', 'NO', 'NOT', 'NOW', 'NYSE', 'OAUTH', 'OF', 'OK', 'OKAY',
  'OLD', 'ON', 'ONE', 'OR', 'OUT', 'PB', 'PDF', 'PE', 'PM', 'PPI', 'PS', 'PST', 'PT', 'RAM',
  'REAL', 'ROE', 'ROI', 'RSI', 'RUN', 'SDK', 'SEC', 'SEE', 'SELL', 'SMA', 'SO', 'SQL', 'SSD',
  'SSR', 'TBH', 'THE', 'TLDR', 'TO', 'TRUE', 'TWO', 'UI', 'UK', 'UP', 'URL', 'US', 'USA',
  'USB', 'UTC', 'UX', 'VIX', 'VR', 'VWAP', 'WAY', 'WE', 'WHAT', 'WHEN', 'WHO', 'WHY', 'WORK',
  'YOY', 'YOU', 'YOUR',
]);

const COMPANY_NAME_ALIASES: Array<[RegExp, string]> = [
  [/\bcoreweave\b/i, 'CRWV'],
  [/\bnebius\b/i, 'NBIS'],
  [/\breddit\b/i, 'RDDT'],
  [/\bastera labs?\b/i, 'ALAB'],
  [/\bapplovin\b/i, 'APP'],
  [/\b(?:microstrategy|strategy)\b/i, 'MSTR'],
  [/\brocket\s?lab\b/i, 'RKLB'],
  [/\boklo\b/i, 'OKLO'],
  [/\bionq\b/i, 'IONQ'],
  [/\bsoundhound\b/i, 'SOUN'],
  [/\bapple\b/i, 'AAPL'],
  [/\bmicrosoft\b/i, 'MSFT'],
  [/\bnvidia\b/i, 'NVDA'],
  [/\btesla\b/i, 'TSLA'],
  [/\bamazon\b/i, 'AMZN'],
  [/\b(alphabet|google)\b/i, 'GOOGL'],
  [/\b(meta platforms?|facebook)\b/i, 'META'],
  [/\bnetflix\b/i, 'NFLX'],
  [/\bbroadcom\b/i, 'AVGO'],
  [/\bpalantir\b/i, 'PLTR'],
  [/\bsuper\s?micro\b/i, 'SMCI'],
  [/\barm holdings?\b/i, 'ARM'],
  [/\bmicron\b/i, 'MU'],
  [/\bintel\b/i, 'INTC'],
  [/\bqualcomm\b/i, 'QCOM'],
  [/\boracle\b/i, 'ORCL'],
  [/\bsalesforce\b/i, 'CRM'],
  [/\badobe\b/i, 'ADBE'],
  [/\bservicenow\b/i, 'NOW'],
  [/\bsnowflake\b/i, 'SNOW'],
  [/\bcrowdstrike\b/i, 'CRWD'],
  [/\bdatadog\b/i, 'DDOG'],
  [/\bcloudflare\b/i, 'NET'],
  [/\bboeing\b/i, 'BA'],
  [/\bjpmorgan|jp morgan\b/i, 'JPM'],
  [/\bgoldman sachs\b/i, 'GS'],
  [/\bbank of america\b/i, 'BAC'],
  [/\beli lilly\b/i, 'LLY'],
  [/\bunitedhealth\b/i, 'UNH'],
  [/\bmoderna\b/i, 'MRNA'],
  [/\bpfizer\b/i, 'PFE'],
  [/\bwalmart\b/i, 'WMT'],
  [/\bcostco\b/i, 'COST'],
  [/\bdisney\b/i, 'DIS'],
  [/\buber\b/i, 'UBER'],
  [/\bcoinbase\b/i, 'COIN'],
  [/\brobinhood\b/i, 'HOOD'],
  [/\bsofi\b/i, 'SOFI'],
  [/\bpaypal\b/i, 'PYPL'],
  [/\bstarbucks\b/i, 'SBUX'],
  [/\bmcdonald'?s?\b/i, 'MCD'],
  [/\bnike\b/i, 'NKE'],
  [/\bcaterpillar\b/i, 'CAT'],
  [/\blockheed\b/i, 'LMT'],
  [/\brivian\b/i, 'RIVN'],
  [/\bshopify\b/i, 'SHOP'],
  [/\bspotify\b/i, 'SPOT'],
  [/\bairbnb\b/i, 'ABNB'],
  [/\bdraftkings\b/i, 'DKNG'],
  [/\bberkshire\b/i, 'BRK-B'],
  [/\bexxon\b/i, 'XOM'],
  [/\bchevron\b/i, 'CVX'],
  [/\btsmc|taiwan semiconductor\b/i, 'TSM'],
  [/\bs&p\s?500\b/i, 'SPY'],
  [/\bnasdaq\b/i, 'QQQ'],
  [/\bdow jones\b/i, 'DIA'],
  [/\brussell 2000\b/i, 'IWM'],
];

const UNLISTED_TICKER_CONTEXT_RE =
  /\b(?:stock|stocks|ticker|analyze|analysis|check|search|signal|signals|news|chart|price|buy|sell|trade|hold|setup|catalyst|earnings|forecast|prediction|target|outlook|valuation|fundamental|technical)\b/i;

export function resolveSymbolFromText(
  text: string,
  lookupUniverse: (symbol: string) => unknown | undefined
): string {
  const dollarMatches = Array.from(text.matchAll(/\$([A-Za-z][A-Za-z0-9.-]{0,14})\b/g), (m) =>
    m[1].toUpperCase()
  );
  for (const cand of dollarMatches) {
    if (lookupUniverse(cand) || /^[A-Z]{2,5}(?:[.-][A-Z])?$/.test(cand)) {
      return cand;
    }
  }

  const upperMatches = Array.from(text.matchAll(/\b[A-Z][A-Z0-9.-]{1,5}\b/g), (m) => m[0]).filter(
    (word) => !EXCLUDED_UPPERCASE_WORDS.has(word)
  );
  for (const cand of upperMatches) {
    if (lookupUniverse(cand)) return cand;
  }

  for (const [pattern, sym] of COMPANY_NAME_ALIASES) {
    if (pattern.test(text)) {
      return sym;
    }
  }

  if (upperMatches.length > 0) {
    const trimmed = text.trim();
    const looksLikeTickerLookup =
      UNLISTED_TICKER_CONTEXT_RE.test(text) || /^[A-Z]{2,5}[?!.]*$/.test(trimmed);
    if (looksLikeTickerLookup) {
      for (const cand of upperMatches) {
        if (/^[A-Z]{2,5}(?:-[A-Z])?$/.test(cand)) {
          return cand;
        }
      }
    }
  }

  return '';
}

export function extractNewsSearchTopic(text: string): string | null {
  const cleaned = text
    .replace(/\b(what(?:'s| is| are)|tell me|give me|can you|please|explain|summarize|summary of|latest|recent|breaking|current|today(?:'s)?|right now|news|headlines?|updates?|about|on|for|with|the|happening|going on)\b/gi, ' ')
    .replace(/[?!.,:;"'()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 3 || /^(market|markets|stock market|stocks|world)$/i.test(cleaned)) {
    return null;
  }
  return cleaned.slice(0, 80);
}

export function buildCompactFundamentalNewsContext(
  symbol: string,
  analysis: FundamentalAnalysisResult | null,
  newsItems: PreMarketNewsItem[]
): string {
  const financialMetrics = analysis
    ? Object.entries(analysis.sections).flatMap(([section, metrics]) =>
        metrics.slice(0, 3).map((metric) => ({
          section,
          label: metric.label,
          value: metric.displayValue,
          period: metric.periodLabel,
          benchmark: metric.benchmarkNote.slice(0, 160),
        }))
      )
    : [];

  return JSON.stringify({
    symbol,
    fundamentals: analysis
      ? {
          companyName: analysis.companyName,
          fetchedAt: analysis.fetchedAt,
          latestReportingPeriod: analysis.latestReportingPeriod,
          dataSource: analysis.dataSource,
          sourceNotes: analysis.sourceNotes.slice(0, 5),
          overallScore: analysis.overallScore,
          classification: analysis.classification,
          verdict: analysis.verdict,
          dataCompletenessPct: analysis.dataCompletenessPct,
          categories: Object.values(analysis.categories).map((category) => ({
            label: category.label,
            score: category.score,
            maxScore: category.weight,
            summary: category.summary,
          })),
          thesis: {
            headline: analysis.thesis.headline,
            strengths: analysis.thesis.biggestStrengths.slice(0, 3),
            weaknesses: analysis.thesis.biggestWeaknesses.slice(0, 3),
            keyRisks: analysis.thesis.keyRisks.slice(0, 4),
          },
          metrics: financialMetrics.slice(0, 15),
        }
      : { status: 'unavailable' },
    recentNews: newsItems.length
      ? newsItems.slice(0, 6).map((item) => ({
          publishedAt: item.publishedAtEt,
          publisher: item.publisher,
          source: item.sourceFeed,
          headline: item.title,
          summary: item.summary.slice(0, 500),
          catalystType: item.catalystType,
          sentimentLabel: item.sentiment,
          preMarketChangePct: item.preMarketChangePct,
          sourceUrl: item.link,
        }))
      : { status: 'no recent headlines available' },
  });
}

export function buildCompactLiveFeedContext(params: {
  marketPulse: LiveMarketPulse | null;
  newsFeed: LiveNewsFeedResult | null;
}): string {
  const { marketPulse, newsFeed } = params;
  return JSON.stringify({
    fetchedAtEt: marketPulse?.fetchedAtEt || newsFeed?.fetchedAtEt || null,
    marketSession: marketPulse?.marketSession || null,
    marketRegime: marketPulse?.regime || null,
    isHistoricalAsOf: marketPulse?.isHistoricalAsOf ?? false,
    liveIndices: marketPulse?.indices || [],
    topicQuery: newsFeed?.topicQuery || null,
    sourcesUsed: newsFeed?.sourcesUsed || [],
    liveHeadlines: (newsFeed?.headlines || []).slice(0, 12).map((h) => ({
      publishedAtEt: h.publishedAtEt,
      age: h.ageLabel,
      publisher: h.publisher,
      feed: h.sourceFeed,
      headline: h.title,
      summary: h.summary ? h.summary.slice(0, 220) : undefined,
      sourceUrl: h.link || undefined,
    })),
  });
}
