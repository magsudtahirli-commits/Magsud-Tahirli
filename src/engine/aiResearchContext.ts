import { FundamentalAnalysisResult } from '../types/fundamental';
import { ScreenerFilterOptions, ScreenerRow } from '../types/market';
import { PreMarketNewsItem } from '../types/premarketNews';
import { LiveMarketPulse, LiveNewsFeedResult } from './liveNewsFeed';
import {
  StockUniverseItem,
  WholeMarketQueryResult,
  WholeMarketSortBy,
  WholeMarketStats,
} from './universe';
import { LiveWholeMarketMovers } from './wholeMarketFeed';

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
  'A', 'AH', 'AI', 'ALL', 'AM', 'AN', 'AND', 'ANY', 'API', 'ARE', 'AS', 'ASAP', 'AT', 'ATH', 'ATL',
  'ATR', 'AWS', 'BE', 'BEST', 'BIG', 'BTC', 'BUY', 'BY', 'CAN', 'CEO', 'CFO', 'CLI', 'COMPARE', 'CORS', 'CPI',
  'CPU', 'CSR', 'CSS', 'CTO', 'DCA', 'DO', 'DOM', 'DOW', 'DT', 'EDT', 'EMA', 'EOD', 'EPS',
  'EST', 'ET', 'ETC', 'ETF', 'ETFS', 'EU', 'FAQ', 'FCF', 'FDA', 'FED', 'FIND', 'FOMC', 'FOMO', 'FOR', 'FUD',
  'GCP', 'GDP', 'GIVE', 'GMT', 'GO', 'GOOD', 'GPT', 'GPU', 'HAS', 'HI', 'HIGH', 'HODL', 'HOLD', 'HOW', 'HTML',
  'HTTP', 'HTTPS', 'IDE', 'IMO', 'IN', 'IPO', 'IS', 'IT', 'JSON', 'JWT', 'LLM', 'LOW', 'MACD', 'MAKE',
  'ME', 'ML', 'MOM', 'MY', 'NEW', 'NO', 'NOT', 'NOW', 'NYSE', 'OAUTH', 'OF', 'OK', 'OKAY',
  'OLD', 'ON', 'ONE', 'OR', 'OUT', 'PB', 'PDF', 'PE', 'PM', 'PPI', 'PS', 'PST', 'PT', 'RAM',
  'REAL', 'ROE', 'ROI', 'RSI', 'RUN', 'SCAN', 'SDK', 'SEC', 'SEE', 'SELL', 'SHOW', 'SMA', 'SO', 'SQL', 'SSD',
  'SSR', 'STRONG', 'TBH', 'THE', 'TLDR', 'TO', 'TOP', 'TRUE', 'TWO', 'UI', 'UK', 'UP', 'URL', 'US', 'USA',
  'USB', 'UTC', 'UX', 'VIX', 'VR', 'VWAP', 'WAY', 'WE', 'WHAT', 'WHEN', 'WHICH', 'WHO', 'WHY', 'WORK',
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

const GENERIC_SINGLE_COMPANY_WORDS = new Set([
  'about', 'active', 'alpha', 'american', 'analyze', 'analysis', 'apex', 'around', 'asset', 'assets',
  'bank', 'banks', 'bearish', 'below', 'best', 'beta', 'biotech', 'blue', 'bond', 'bonds', 'breakout',
  'bullish', 'buy', 'capital', 'catalyst', 'catalysts', 'chart', 'check', 'chips', 'clean', 'cloud',
  'compare', 'company', 'companies', 'core', 'daily', 'data', 'day', 'days', 'delta', 'digital',
  'discover', 'earth', 'energy', 'enterprise', 'equity', 'equities', 'fast', 'finance', 'financial',
  'financials', 'first', 'focus', 'forecast', 'free', 'future', 'gain', 'gains', 'global', 'gold',
  'good', 'growth', 'health', 'healthcare', 'high', 'hold', 'home', 'hope', 'index', 'indices',
  'industrial', 'industrials', 'inside', 'international', 'internet', 'invest', 'investing', 'large',
  'latest', 'life', 'line', 'live', 'long', 'look', 'looking', 'lower', 'macro', 'market', 'markets',
  'materials', 'meta', 'micro', 'mid', 'mining', 'modern', 'momentum', 'money', 'month', 'months',
  'move', 'movers', 'moving', 'national', 'near', 'network', 'networks', 'news', 'next', 'open',
  'options', 'order', 'outlook', 'over', 'partners', 'pharma', 'platform', 'platforms', 'play',
  'power', 'price', 'prices', 'prime', 'profit', 'public', 'pulse', 'quantum', 'quote', 'quotes',
  'rally', 'rate', 'rates', 'react', 'reaction', 'real', 'report', 'reports', 'research', 'retail',
  'right', 'risk', 'save', 'scan', 'screen', 'screener', 'search', 'sector', 'sectors', 'sell',
  'semiconductor', 'semiconductors', 'service', 'services', 'setup', 'setups', 'share', 'shares',
  'short', 'show', 'sigma', 'sign', 'signal', 'signals', 'silver', 'small', 'smart', 'software',
  'solar', 'solutions', 'source', 'speed', 'star', 'stock', 'stocks', 'story', 'strategy', 'strong',
  'support', 'swing', 'systems', 'target', 'targets', 'tech', 'technical', 'technicals', 'technologies',
  'technology', 'today', 'top', 'total', 'trade', 'trading', 'trend', 'trends', 'true', 'under',
  'united', 'update', 'upside', 'utilities', 'utility', 'valuation', 'value', 'versus', 'volume',
  'wave', 'week', 'weekly', 'what', 'which', 'whole', 'world', 'yield', 'yields',
]);

const COMPANY_SUFFIX_RE =
  /\b(?:incorporated|inc|corporation|corp|company|co|limited|ltd|plc|nv|sa|lp|llp|llc|holdings|holding|group|enterprises|enterprise|international|intl|industries|industry|(?:(?:american\s+)?depositary|common|ordinary|preferred|voting|non[- ]voting)\s+(?:stock|shares|units|ads|adr)|class\s+[a-z0-9]+|series\s+[a-z0-9]+)\b/gi;

const COMPANY_DESCRIPTOR_TAIL_RE =
  /\b(?:technologies|technology|therapeutics|pharmaceuticals|biosciences|semiconductor|semiconductors|financial|financials|bancorp|systems|solutions|services|platforms|communications|networks|properties|resources|materials|health|healthcare|labs|brands|interactive|electronics|foods|studios)\b/gi;

function normalizeCompanyPhrase(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/['’.,/:-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripSuffixTokens(raw: string, stripDescriptors: boolean): string {
  let cleaned = normalizeCompanyPhrase(raw).replace(COMPANY_SUFFIX_RE, ' ');
  if (stripDescriptors) {
    cleaned = cleaned.replace(COMPANY_DESCRIPTOR_TAIL_RE, ' ');
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

function scoreUniverseMatchLiquidity(item: StockUniverseItem): number {
  const px = item.Price ?? 0;
  const vol = item.Volume ?? 0;
  const mc = item.MarketCap ?? 0;
  return px * vol + mc * 0.001 + (px > 0 ? 10 : 0);
}

const universeCompanyIndexCache = new WeakMap<
  StockUniverseItem[],
  Map<string, StockUniverseItem>
>();

function getUniverseCompanyIndex(stocks: StockUniverseItem[]): Map<string, StockUniverseItem> {
  const cached = universeCompanyIndexCache.get(stocks);
  if (cached) return cached;

  const index = new Map<string, { item: StockUniverseItem; score: number }>();
  const register = (key: string, item: StockUniverseItem, bonus: number) => {
    if (!key || key.length < 4) return;
    if (!key.includes(' ') && GENERIC_SINGLE_COMPANY_WORDS.has(key)) return;
    const score = scoreUniverseMatchLiquidity(item) + bonus;
    const prev = index.get(key);
    if (!prev || score > prev.score) {
      index.set(key, { item, score });
    }
  };

  for (const item of stocks) {
    if (!item?.Symbol || !item?.Name) continue;
    const baseNoSuffix = stripSuffixTokens(item.Name, false);
    const shortRoot = stripSuffixTokens(item.Name, true);
    register(baseNoSuffix, item, 1_000_000_000);
    if (shortRoot && shortRoot !== baseNoSuffix && (shortRoot.includes(' ') || shortRoot.length >= 5)) {
      register(shortRoot, item, 100_000_000);
    }
  }

  const finalMap = new Map<string, StockUniverseItem>();
  for (const [k, v] of index.entries()) {
    finalMap.set(k, v.item);
  }
  universeCompanyIndexCache.set(stocks, finalMap);
  return finalMap;
}

export function resolveSymbolsFromText(
  text: string,
  lookupUniverse: (symbol: string) => StockUniverseItem | unknown | undefined,
  universeStocks?: StockUniverseItem[],
  maxSymbols = 6
): string[] {
  const results: string[] = [];
  const addSymbol = (rawSym: string) => {
    const clean = rawSym.trim().toUpperCase();
    if (!clean || results.includes(clean) || results.length >= maxSymbols) return;
    results.push(clean);
  };

  const dollarMatches = Array.from(text.matchAll(/\$([A-Za-z][A-Za-z0-9.-]{0,14})\b/g), (m) =>
    m[1].toUpperCase()
  );
  for (const cand of dollarMatches) {
    if (lookupUniverse(cand) || /^[A-Z]{2,5}(?:[.-][A-Z])?$/.test(cand)) {
      addSymbol(cand);
    }
  }

  const upperMatches = Array.from(text.matchAll(/\b[A-Z][A-Z0-9.-]{1,5}\b/g), (m) => m[0]).filter(
    (word) => !EXCLUDED_UPPERCASE_WORDS.has(word)
  );
  for (const cand of upperMatches) {
    if (lookupUniverse(cand)) {
      addSymbol(cand);
    }
  }

  for (const [pattern, sym] of COMPANY_NAME_ALIASES) {
    if (pattern.test(text)) {
      addSymbol(sym);
    }
  }

  if (universeStocks && universeStocks.length > 0 && results.length < maxSymbols) {
    const companyIndex = getUniverseCompanyIndex(universeStocks);
    const tokens = normalizeCompanyPhrase(text).split(' ').filter(Boolean);
    for (let i = 0; i < tokens.length && results.length < maxSymbols; i++) {
      for (const n of [4, 3, 2, 1]) {
        if (i + n > tokens.length) continue;
        const phrase = tokens.slice(i, i + n).join(' ');
        if (n === 1 && (phrase.length < 5 || GENERIC_SINGLE_COMPANY_WORDS.has(phrase))) {
          continue;
        }
        if (n >= 2 && tokens.slice(i, i + n).every((t) => GENERIC_SINGLE_COMPANY_WORDS.has(t))) {
          continue;
        }
        const hit = companyIndex.get(phrase);
        if (hit?.Symbol) {
          addSymbol(hit.Symbol);
          break;
        }
      }
    }
  }

  if (results.length === 0 && upperMatches.length > 0) {
    const trimmed = text.trim();
    const looksLikeTickerLookup =
      UNLISTED_TICKER_CONTEXT_RE.test(text) || /^[A-Z]{2,5}[?!.]*$/.test(trimmed);
    if (looksLikeTickerLookup) {
      for (const cand of upperMatches) {
        if (/^[A-Z]{2,5}(?:-[A-Z])?$/.test(cand)) {
          addSymbol(cand);
        }
      }
    }
  }

  return results;
}

export function resolveSymbolFromText(
  text: string,
  lookupUniverse: (symbol: string) => unknown | undefined,
  universeStocks?: StockUniverseItem[]
): string {
  return resolveSymbolsFromText(text, lookupUniverse, universeStocks, 1)[0] || '';
}

export interface WholeMarketQueryIntent {
  isDiscoveryQuery: boolean;
  sector: string;
  assetType: 'all' | 'stocks' | 'etfs';
  minPrice: number;
  maxPrice: number;
  minMarketCap: number | null;
  maxMarketCap: number | null;
  signalChoice: ScreenerFilterOptions['signalChoice'];
  holdDays: number;
  targetProfitPct: number;
  sortBy: WholeMarketSortBy;
  wantsMovers: boolean;
  wantsGainers: boolean;
  wantsLosers: boolean;
  wantsMostActive: boolean;
  wantsMarketStats: boolean;
  wantsDeeperScan: boolean;
  themeLabel: string | null;
  themeKeywords: string[];
  tickerPrefix: string | null;
  countryFilter: string | null;
}

const SECTOR_PHRASE_MAP: Array<[RegExp, string]> = [
  [/\b(?:semiconductors?|chips?|chipmakers?)\b/i, 'Semiconductors'],
  [/\b(?:software|saas|cybersecurity|cloud software)\b/i, 'Software'],
  [/\b(?:biotech|biotechnology|biopharma)\b/i, 'Biotechnology'],
  [/\b(?:pharma|pharmaceuticals?|drugs?)\b/i, 'Pharmaceuticals'],
  [/\b(?:health\s?care|medical|medtech)\b/i, 'Health Care'],
  [/\b(?:banks?|banking|financials?|finance|fintech|insurance)\b/i, 'Finance'],
  [/\b(?:energy|oil|gas|solar|clean energy|nuclear|uranium)\b/i, 'Energy'],
  [/\b(?:technology|tech stocks?)\b/i, 'Technology'],
  [/\b(?:consumer discretionary|retail|restaurants?|apparel|autos?|ev stocks?)\b/i, 'Consumer Discretionary'],
  [/\b(?:consumer staples|grocer|beverage|food)\b/i, 'Consumer Staples'],
  [/\b(?:industrials?|aerospace|defense|robotics|machinery|airlines?)\b/i, 'Industrials'],
  [/\b(?:communication services|telecommunications?|telecom|media|streaming|gaming)\b/i, 'Telecommunications'],
  [/\b(?:real estate|reits?)\b/i, 'Real Estate'],
  [/\b(?:utilities|electric|power)\b/i, 'Utilities'],
  [/\b(?:basic materials?|materials?|mining|gold|silver|copper|lithium|metals?)\b/i, 'Basic Materials'],
];

const THEME_PHRASE_MAP: Array<{ pattern: RegExp; label: string; keywords: string[] }> = [
  { pattern: /\b(?:quantum(?:\s+computing)?)\b/i, label: 'Quantum Computing', keywords: ['quantum', 'quantinuum', 'ionq', 'rigetti', 'd-wave', 'qbts'] },
  { pattern: /\b(?:nuclear|uranium|smr)\b/i, label: 'Nuclear & Uranium', keywords: ['nuclear', 'uranium', 'atomic'] },
  { pattern: /\b(?:cybersecurity|cyber\s+security)\b/i, label: 'Cybersecurity', keywords: ['cyber', 'security', 'crowdstrike', 'palo alto', 'fortinet', 'zscaler'] },
  { pattern: /\b(?:robotics|humanoid|automation)\b/i, label: 'Robotics & Automation', keywords: ['robot', 'automation', 'autonomous'] },
  { pattern: /\b(?:drones?|uav)\b/i, label: 'Drones & UAV', keywords: ['drone', 'aerial', 'autonomous', 'aerovironment'] },
  { pattern: /\b(?:space|satellite|rockets?|aerospace)\b/i, label: 'Space & Aerospace', keywords: ['space', 'satellite', 'rocket', 'aerospace', 'defense'] },
  { pattern: /\b(?:defense|military)\b/i, label: 'Defense', keywords: ['defense', 'aerospace', 'military', 'lockheed', 'northrop', 'raytheon'] },
  { pattern: /\b(?:airlines?|aviation)\b/i, label: 'Airlines', keywords: ['airline', 'airways', 'aviation'] },
  { pattern: /\b(?:crypto|bitcoin\s+miners?|blockchain)\b/i, label: 'Crypto & Blockchain', keywords: ['crypto', 'bitcoin', 'blockchain', 'digital asset', 'coinbase', 'mara', 'riot', 'cleanspark'] },
  { pattern: /\b(?:glp-?1|weight[- ]loss|obesity)\b/i, label: 'GLP-1 / Weight Loss', keywords: ['lilly', 'novo', 'viking', 'metabolic', 'obesity', 'peptide'] },
  { pattern: /\b(?:ev|electric\s+vehicles?)\b/i, label: 'Electric Vehicles', keywords: ['electric vehicle', 'ev ', 'tesla', 'rivian', 'lucid', 'nio', 'auto'] },
  { pattern: /\b(?:solar|renewable|clean\s+energy)\b/i, label: 'Solar & Clean Energy', keywords: ['solar', 'renewable', 'wind', 'clean energy', 'enphase', 'first solar'] },
  { pattern: /\b(?:reits?)\b/i, label: 'REITs', keywords: ['reit', 'real estate', 'trust', 'properties', 'realty'] },
  { pattern: /\b(?:dividend|income\s+stocks?)\b/i, label: 'Dividend / Income', keywords: ['dividend', 'income', 'yield', 'reit', 'utilities'] },
  { pattern: /\b(?:gold|silver|copper|lithium)\b/i, label: 'Metals & Mining', keywords: ['gold', 'silver', 'copper', 'lithium', 'mining', 'metal'] },
  { pattern: /\b(?:ai\s+stocks?|artificial\s+intelligence)\b/i, label: 'Artificial Intelligence', keywords: ['ai', 'artificial', 'semiconductor', 'nvidia', 'software', 'data', 'compute'] },
  { pattern: /\b(?:cloud(?:\s+computing)?)\b/i, label: 'Cloud Computing', keywords: ['cloud', 'saas', 'software', 'data'] },
  { pattern: /\b(?:oil|petroleum|crude|natural\s+gas)\b/i, label: 'Oil & Gas', keywords: ['oil', 'gas', 'petroleum', 'energy', 'drilling', 'pipeline'] },
  { pattern: /\b(?:regional\s+banks?|banks?|banking)\b/i, label: 'Banks', keywords: ['bank', 'bancorp', 'bancshares', 'financial'] },
  { pattern: /\b(?:index\s+funds?|s&p\s?500\s+etf|etfs?)\b/i, label: 'ETFs', keywords: ['etf', 'trust', 'fund', 'spdr', 'ishares', 'vanguard', 'invesco'] },
];

function parseDollarScaleAmount(rawNum: string, rawUnit: string | undefined): number | null {
  const n = Number(rawNum);
  if (!Number.isFinite(n) || n <= 0) return null;
  const u = (rawUnit || '').toLowerCase();
  if (u === 't' || u === 'trillion') return n * 1_000_000_000_000;
  if (u === 'b' || u === 'bn' || u === 'billion') return n * 1_000_000_000;
  if (u === 'm' || u === 'mn' || u === 'million') return n * 1_000_000;
  if (u === 'k' || u === 'thousand') return n * 1_000;
  return n;
}

export function isWholeMarketDiscoveryQuery(text: string): boolean {
  if (
    /\b(?:whole market|entire (?:stock )?market|all (?:us )?(?:stocks|securities|etfs)|us stock market|market screener|screen (?:the )?market|scan (?:the )?(?:whole |entire )?market|deeper scan|scan more|what sectors|sector breakdown|sector performance|sectors? (?:up|down|leading|lagging)|market breadth|advancers|decliners|how many (?:us )?(?:stocks|companies|etfs|securities|finance|tech|energy|health|bank)|top sectors|market overview|market summary)\b/i.test(
      text
    )
  ) {
    return true;
  }

  if (
    /\b(?:top|biggest|largest|best|worst|leading|lagging|hottest|trending|most)\s+(?:\w+\s+){0,3}(?:gainers?|losers?|movers?|active|traded|volume|market\s?cap|companies|winners?|laggards?|decliners?|advancers?|runners?|short|squeeze)\b/i.test(
      text
    )
  ) {
    return true;
  }

  if (
    /\b(?:stocks?|tickers?|companies|etfs?)\s+(?:under|below|over|above|between|starting with|with\s+(?:market\s?cap|volume|10%|5%|15%|20%))\b/i.test(
      text
    )
  ) {
    return true;
  }

  if (
    /\b(?:mega|large|mid|small|micro)[- ]?cap\s+(?:stocks?|companies|etfs?|movers?|gainers?|losers?)\b/i.test(
      text
    )
  ) {
    return true;
  }

  return /\b(?:which|what|find|show|give me|recommend|suggest|list|scan|screen|best|top|strongest|most|biggest|largest|cheapest|expensive)\s+(?:\w+\s+){0,5}(?:stocks?|equities|etfs?|tickers?|setups?|buys?|sells?|opportunities|movers?|candidates?|picks?|companies|funds?|reits?)\b/i.test(
    text
  );
}

export function extractWholeMarketQueryIntent(text: string): WholeMarketQueryIntent {
  const isDiscoveryQuery = isWholeMarketDiscoveryQuery(text);

  let sector = 'ALL';
  for (const [pattern, mappedSector] of SECTOR_PHRASE_MAP) {
    if (pattern.test(text)) {
      sector = mappedSector;
      break;
    }
  }

  let themeLabel: string | null = null;
  let themeKeywords: string[] = [];
  for (const theme of THEME_PHRASE_MAP) {
    if (theme.pattern.test(text)) {
      themeLabel = theme.label;
      themeKeywords = theme.keywords;
      break;
    }
  }

  let assetType: 'all' | 'stocks' | 'etfs' = 'all';
  if (/\b(?:only\s+)?etfs?|index\s+funds?|exchange[- ]traded\s+funds?\b/i.test(text)) {
    if (!/\bstocks?\s+(?:and|&|vs|or)\s+etfs?\b/i.test(text) && !/\betfs?\s+(?:and|&|vs|or)\s+stocks?\b/i.test(text)) {
      assetType = 'etfs';
    }
  } else if (/\bno\s+etfs?|excluding?\s+etfs?|stocks?\s+only\b/i.test(text)) {
    assetType = 'stocks';
  }

  let minPrice = 0;
  let maxPrice = Infinity;
  const betweenMatch = text.match(
    /\b(?:between|from)\s*\$?\s*(\d+(?:\.\d+)?)\s*(?:and|to|-)\s*\$?\s*(\d+(?:\.\d+)?)(?!\s*(?:b|bn|billion|m|mn|million|t|trillion|%|percent)\b)/i
  );
  if (betweenMatch) {
    const a = Number(betweenMatch[1]);
    const b = Number(betweenMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && b >= a) {
      minPrice = a;
      maxPrice = b;
    }
  } else {
    const underMatch = text.match(
      /\b(?:under|below|less than|cheaper than|max price)\s*\$?\s*(\d+(?:\.\d+)?)(?!\s*(?:b|bn|billion|m|mn|million|t|trillion|%|percent)\b)/i
    );
    if (underMatch) {
      const val = Number(underMatch[1]);
      if (Number.isFinite(val) && val > 0) maxPrice = val;
    }
    const overMatch = text.match(
      /\b(?:over|above|more than|at least|min price)\s*\$?\s*(\d+(?:\.\d+)?)(?!\s*(?:b|bn|billion|m|mn|million|t|trillion|%|percent)\b)/i
    );
    if (overMatch) {
      const val = Number(overMatch[1]);
      if (Number.isFinite(val) && val >= 0) minPrice = val;
    }
    if (maxPrice === Infinity && /\bpenny stocks?\b/i.test(text)) {
      minPrice = 0.5;
      maxPrice = 5;
    } else if (maxPrice === Infinity && /\bsmall[- ]cap\b/i.test(text) && !/\bmarket\s?cap\b/i.test(text)) {
      // Allow market cap filter to handle small-cap cleanly without hard-capping price unnecessarily
      minPrice = 0;
    }
  }

  let minMarketCap: number | null = null;
  let maxMarketCap: number | null = null;
  const mcapOverMatch = text.match(
    /\b(?:market\s?cap|cap)\s*(?:over|above|greater than|at least|>|>=)\s*\$?\s*(\d+(?:\.\d+)?)\s*(t|trillion|b|bn|billion|m|mn|million)?\b/i
  );
  const mcapUnderMatch = text.match(
    /\b(?:market\s?cap|cap)\s*(?:under|below|less than|<|<=)\s*\$?\s*(\d+(?:\.\d+)?)\s*(t|trillion|b|bn|billion|m|mn|million)?\b/i
  );
  const dollarScaledOver = text.match(
    /\b(?:over|above|more than|at least)\s*\$\s*(\d+(?:\.\d+)?)\s*(t|trillion|b|bn|billion|m|mn|million)\b/i
  );
  const dollarScaledUnder = text.match(
    /\b(?:under|below|less than)\s*\$\s*(\d+(?:\.\d+)?)\s*(t|trillion|b|bn|billion|m|mn|million)\b/i
  );
  if (mcapOverMatch) {
    minMarketCap = parseDollarScaleAmount(mcapOverMatch[1], mcapOverMatch[2]);
  } else if (dollarScaledOver) {
    minMarketCap = parseDollarScaleAmount(dollarScaledOver[1], dollarScaledOver[2]);
  }
  if (mcapUnderMatch) {
    maxMarketCap = parseDollarScaleAmount(mcapUnderMatch[1], mcapUnderMatch[2]);
  } else if (dollarScaledUnder) {
    maxMarketCap = parseDollarScaleAmount(dollarScaledUnder[1], dollarScaledUnder[2]);
  }

  if (minMarketCap === null && maxMarketCap === null) {
    if (/\bmega[- ]?cap\b/i.test(text)) {
      minMarketCap = 200_000_000_000;
    } else if (/\blarge[- ]?cap\b/i.test(text)) {
      minMarketCap = 10_000_000_000;
    } else if (/\bmid[- ]?cap\b/i.test(text)) {
      minMarketCap = 2_000_000_000;
      maxMarketCap = 10_000_000_000;
    } else if (/\bsmall[- ]?cap\b/i.test(text)) {
      minMarketCap = 300_000_000;
      maxMarketCap = 2_000_000_000;
    } else if (/\bmicro[- ]?cap\b/i.test(text)) {
      maxMarketCap = 300_000_000;
    }
  }

  const wantsGainers = /\b(?:top|biggest|best|highest|leading)?\s*(?:gainers?|winners?|advancers?|surging|rallying|up the most|biggest jumps?)\b/i.test(
    text
  );
  const wantsLosers = /\b(?:top|biggest|worst|largest|falling)?\s*(?:losers?|decliners?|laggards?|dropping|crashing|down the most|sell[- ]?off)\b/i.test(
    text
  );
  const wantsMostActive = /\b(?:most\s+active|most\s+traded|highest\s+volume|top\s+volume|volume\s+leaders?|biggest\s+volume|dollar\s+volume)\b/i.test(
    text
  );
  const wantsMovers =
    wantsGainers ||
    wantsLosers ||
    wantsMostActive ||
    /\b(?:movers?|trending|what'?s\s+moving|moving\s+the\s+market)\b/i.test(text);
  const wantsMarketStats = /\b(?:how\s+many|count|breakdown|distribution|market\s+breadth|sector\s+performance|sector\s+breakdown|overview|total\s+stocks|all\s+sectors|what\s+sectors)\b/i.test(
    text
  );
  const wantsDeeperScan = /\b(?:deeper\s+scan|scan\s+more|scan\s+deeper|full\s+scan|entire\s+market\s+scan|scan\s+all|broad\s+scan|more\s+stocks)\b/i.test(
    text
  );

  let sortBy: WholeMarketSortBy = 'default';
  if (wantsGainers && !wantsLosers) sortBy = 'gainers';
  else if (wantsLosers && !wantsGainers) sortBy = 'losers';
  else if (/\bdollar\s+volume\b/i.test(text)) sortBy = 'dollar_volume';
  else if (wantsMostActive) sortBy = 'volume';
  else if (/\b(?:largest|biggest|top\s+by\s+market\s?cap|highest\s+market\s?cap|most\s+valuable)\b/i.test(text)) {
    sortBy = 'market_cap';
  } else if (/\b(?:cheapest|lowest\s+price)\b/i.test(text)) sortBy = 'price_asc';
  else if (/\b(?:most\s+expensive|highest\s+price)\b/i.test(text)) sortBy = 'price_desc';
  else if (/\b(?:recent\s+ipos?|newest\s+ipos?|latest\s+ipos?)\b/i.test(text)) sortBy = 'ipo_year';

  let signalChoice: ScreenerFilterOptions['signalChoice'] = '2'; // Default ANY BUY for stock discovery unless bearish or all requested
  if (/\bstrong\s*sell\b/i.test(text)) {
    signalChoice = '4';
  } else if (/\b(?:sell|bearish|short|shorts|downtrend|breakdown)\b/i.test(text)) {
    signalChoice = '3';
  } else if (/\bstrong\s*buy\b/i.test(text)) {
    signalChoice = '1';
  } else if (/\b(?:both|any signal|all signals|buy or sell|bullish and bearish)\b/i.test(text)) {
    signalChoice = '6';
  }

  let holdDays = 14;
  if (/\b(?:intraday|same day|day\s?trade|scalp|15m)\b/i.test(text)) {
    holdDays = 0;
  } else if (/\b(?:short[- ]term|1[- ]2 days|tomorrow|next couple days)\b/i.test(text)) {
    holdDays = 2;
  } else if (/\b(?:swing|this week|next week)\b/i.test(text)) {
    holdDays = 7;
  } else if (/\b(?:month|30[- ]day|position|long[- ]term)\b/i.test(text)) {
    holdDays = 30;
  }

  let targetProfitPct = 0;
  const gainMatch = text.match(/(\d+(?:\.\d+)?)\s*%\s*\+?\s*(?:upside|gain|move|return|profit|target)?/i);
  if (gainMatch && /\b(?:upside|gain|move|return|profit|target|min(?:imum)?\s*(?:projected\s*)?gain)\b/i.test(text)) {
    const val = Number(gainMatch[1]);
    if (Number.isFinite(val) && val > 0 && val <= 200) {
      targetProfitPct = Math.round(val * 100) / 100;
    }
  }

  let tickerPrefix: string | null = null;
  const prefixMatch = text.match(/\b(?:tickers?|symbols?)\s+(?:starting|beginning)\s+with\s+["']?([A-Za-z]{1,4})["']?\b/i);
  if (prefixMatch) {
    tickerPrefix = prefixMatch[1].toUpperCase();
  }

  let countryFilter: string | null = null;
  if (/\b(?:china|chinese)\s+(?:stocks?|adrs?|companies)\b/i.test(text)) countryFilter = 'China';
  else if (/\b(?:israel|israeli)\s+(?:stocks?|companies)\b/i.test(text)) countryFilter = 'Israel';
  else if (/\b(?:japan|japanese)\s+(?:stocks?|adrs?|companies)\b/i.test(text)) countryFilter = 'Japan';
  else if (/\b(?:canada|canadian)\s+(?:stocks?|companies)\b/i.test(text)) countryFilter = 'Canada';
  else if (/\b(?:brazil|brazilian)\s+(?:stocks?|adrs?|companies)\b/i.test(text)) countryFilter = 'Brazil';
  else if (/\b(?:taiwan|taiwanese)\s+(?:stocks?|adrs?|companies)\b/i.test(text)) countryFilter = 'Taiwan';
  else if (/\b(?:uk|british)\s+(?:stocks?|adrs?|companies)\b/i.test(text)) countryFilter = 'United Kingdom';

  return {
    isDiscoveryQuery,
    sector,
    assetType,
    minPrice,
    maxPrice,
    minMarketCap,
    maxMarketCap,
    signalChoice,
    holdDays,
    targetProfitPct,
    sortBy,
    wantsMovers,
    wantsGainers,
    wantsLosers,
    wantsMostActive,
    wantsMarketStats,
    wantsDeeperScan,
    themeLabel,
    themeKeywords,
    tickerPrefix,
    countryFilter,
  };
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

function formatCompactMarketCap(mc?: number | null): string | null {
  if (typeof mc !== 'number' || !Number.isFinite(mc) || mc <= 0) return null;
  if (mc >= 1_000_000_000_000) return `$${(mc / 1_000_000_000_000).toFixed(2)}T`;
  if (mc >= 1_000_000_000) return `$${(mc / 1_000_000_000).toFixed(2)}B`;
  if (mc >= 1_000_000) return `$${(mc / 1_000_000).toFixed(1)}M`;
  return `$${Math.round(mc).toLocaleString()}`;
}

export function buildCompactWholeMarketContext(params: {
  summary: {
    source: string;
    totalStocks: number;
    activeStocks: number;
    sectors: { name: string; count: number }[];
  };
  intent: WholeMarketQueryIntent;
  matchingUniverseCount: number;
  topUniverseMatches: StockUniverseItem[];
  screenedSetups: ScreenerRow[];
  marketStats?: WholeMarketStats | null;
  liveMovers?: LiveWholeMarketMovers | null;
  queryResult?: WholeMarketQueryResult | null;
  screenerCoverage?: {
    analyzedCount: number;
    candidatePoolCount: number;
    totalMatchesReturned: number;
  } | null;
  nearMissSetups?: ScreenerRow[];
}): string {
  const {
    summary,
    intent,
    matchingUniverseCount,
    topUniverseMatches,
    screenedSetups,
    marketStats = null,
    liveMovers = null,
    queryResult = null,
    screenerCoverage = null,
    nearMissSetups = [],
  } = params;

  const compactItem = (item: StockUniverseItem) => ({
    symbol: item.Symbol,
    name: item.Name,
    sector: item.Sector,
    industry: item.Industry,
    price: item.Price ?? null,
    changePct: item.ChangePct ?? null,
    volume: item.Volume ?? null,
    marketCap: formatCompactMarketCap(item.MarketCap),
    isEtf: item.IsEtf === true ? true : undefined,
    country: item.Country || undefined,
    ipoYear: item.IpoYear || undefined,
  });

  const compactMover = (m: {
    symbol: string;
    name: string;
    price: number | null;
    changePct: number | null;
    volume: number | null;
    marketCap: number | null;
    sector: string | null;
  }) => ({
    s: m.symbol,
    n: m.name.slice(0, 32),
    px: m.price,
    chgPct: m.changePct,
    vol: m.volume,
    mc: formatCompactMarketCap(m.marketCap),
    sec: m.sector,
  });

  const payload: Record<string, unknown> = {
    universeCoverage: {
      source: summary.source,
      totalUsSecurities: marketStats?.totalSecurities ?? summary.totalStocks,
      stocksCount: marketStats?.stocksCount ?? null,
      etfsCount: marketStats?.etfsCount ?? null,
      withLivePrice: marketStats?.withLivePrice ?? summary.activeStocks,
      withLiveChange: marketStats?.withLiveChange ?? null,
      advancers: marketStats?.advancers ?? null,
      decliners: marketStats?.decliners ?? null,
      ...(intent.wantsMarketStats && marketStats
        ? {
            marketCapTiers: marketStats.marketCapTiers,
            priceBuckets: marketStats.priceBuckets,
          }
        : {}),
      allSectors: marketStats
        ? marketStats.sectors.slice(0, intent.wantsMarketStats ? 16 : 10).map((s) => ({
            name: s.name,
            count: s.count,
            avgChangePct: s.avgChangePct,
            adv: s.advancers,
            dec: s.decliners,
            topSymbol: s.topSymbol,
            mcap: formatCompactMarketCap(s.totalMarketCap),
          }))
        : summary.sectors.slice(0, 10),
    },
  };

  if (marketStats && (intent.wantsMarketStats || intent.sortBy === 'market_cap' || intent.sortBy === 'volume' || intent.sortBy === 'dollar_volume')) {
    payload.marketLeaders = {
      topByMarketCap: marketStats.topByMarketCap.slice(0, 8).map(compactItem),
      topByVolume: marketStats.topByVolume.slice(0, 6).map(compactItem),
      topByDollarVolume: marketStats.topByDollarVolume.slice(0, 6).map(compactItem),
    };
  }

  if (liveMovers && !liveMovers.isHistoricalAsOf && (intent.wantsMovers || intent.wantsMarketStats || intent.isDiscoveryQuery)) {
    const showAllMovers = intent.wantsMovers || (!intent.wantsGainers && !intent.wantsLosers && !intent.wantsMostActive);
    payload.liveMovers = {
      fetchedAtEt: liveMovers.fetchedAtEt,
      totalQuotedLive: liveMovers.totalQuotedLive,
      sourcesUsed: liveMovers.sourcesUsed,
      ...(showAllMovers || intent.wantsGainers ? { topGainers: liveMovers.topGainers.slice(0, 8).map(compactMover) } : {}),
      ...(showAllMovers || intent.wantsLosers ? { topLosers: liveMovers.topLosers.slice(0, 8).map(compactMover) } : {}),
      ...(showAllMovers || intent.wantsMostActive ? { mostActive: liveMovers.mostActive.slice(0, 8).map(compactMover) } : {}),
      trendingTickers: liveMovers.trendingTickers.slice(0, 10),
      sectorMovers: liveMovers.sectorMovers.slice(0, 12).map((sm) => ({
        sector: sm.sector,
        avgPct: sm.avgChangePct,
        adv: sm.advancers,
        dec: sm.decliners,
        lead: sm.topGainer ? `${sm.topGainer.symbol} (${sm.topGainer.changePct}%)` : null,
        lag: sm.topLoser ? `${sm.topLoser.symbol} (${sm.topLoser.changePct}%)` : null,
      })),
    };
  }

  if (intent.isDiscoveryQuery || queryResult) {
    const itemsToShow = queryResult ? queryResult.items : topUniverseMatches;
    payload.appliedFilter = {
      sector: intent.sector,
      assetType: intent.assetType,
      themeLabel: intent.themeLabel,
      minPrice: intent.minPrice > 0 ? intent.minPrice : null,
      maxPrice: Number.isFinite(intent.maxPrice) ? intent.maxPrice : null,
      minMarketCap: formatCompactMarketCap(intent.minMarketCap),
      maxMarketCap: formatCompactMarketCap(intent.maxMarketCap),
      sortBy: intent.sortBy,
      tickerPrefix: intent.tickerPrefix,
      countryFilter: intent.countryFilter,
      signalChoice: intent.signalChoice,
      holdDays: intent.holdDays,
      minGainPct: intent.targetProfitPct > 0 ? intent.targetProfitPct : null,
      matchingUniverseCount: queryResult ? queryResult.totalMatches : matchingUniverseCount,
      matchingAvgChangePct: queryResult?.avgChangePct ?? null,
    };
    payload.universeQueryResults = itemsToShow.slice(0, 22).map(compactItem);
  }

  if (screenedSetups.length > 0 || screenerCoverage) {
    payload.screenerCoverage = screenerCoverage
      ? {
          analyzedChartsCount: screenerCoverage.analyzedCount,
          candidatePoolCount: screenerCoverage.candidatePoolCount,
          totalMatchesReturned: screenerCoverage.totalMatchesReturned,
          isPartialSample: screenerCoverage.analyzedCount < screenerCoverage.candidatePoolCount,
        }
      : null;
    payload.liveScreenedSetups = screenedSetups.slice(0, 15).map((row) => ({
      symbol: row.Ticker,
      name: row.Name,
      sector: row.Sector,
      price: row.Price,
      signal: row.Signal,
      score: row.Score,
      confidence: row.Confidence,
      grade: row.Grade,
      regime: row.DetailedRegime || row.Regime,
      setupType: row.SetupType,
      projectedMovePct: row.ProjectedPricePct ?? row.ExpectedMovePct ?? null,
      potentialMaxMovePct: row.PotentialMaxMovePct ?? null,
      riskReward: row.RiskReward,
      winRate: row.WinRate,
      reasons: row.Reasons.slice(0, 220),
    }));
  }

  if (nearMissSetups.length > 0) {
    payload.nearMissSetups = nearMissSetups.slice(0, 6).map((row) => ({
      symbol: row.Ticker,
      name: row.Name,
      sector: row.Sector,
      price: row.Price,
      signal: row.Signal,
      score: row.Score,
      confidence: row.Confidence,
      grade: row.Grade,
      regime: row.DetailedRegime || row.Regime,
      setupType: row.SetupType,
      projectedMovePct: row.ProjectedPricePct ?? row.ExpectedMovePct ?? null,
      potentialMaxMovePct: row.PotentialMaxMovePct ?? null,
      riskReward: row.RiskReward,
      winRate: row.WinRate,
      reasons: row.Reasons.slice(0, 180),
    }));
  }

  return JSON.stringify(payload);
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
