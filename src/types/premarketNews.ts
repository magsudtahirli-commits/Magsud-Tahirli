export type PreMarketCatalystType =
  | 'EARNINGS'
  | 'GUIDANCE'
  | 'FDA / CLINICAL'
  | 'M&A / DEAL'
  | 'ANALYST RATING'
  | 'SEC FILING'
  | 'CONTRACT / PRODUCT'
  | 'GENERAL';

export type NewsSentiment = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export type MarketNewsSession =
  | 'PRE_MARKET'
  | 'OVERNIGHT_BEFORE_OPEN'
  | 'REGULAR_HOURS';

export type PreMarketSessionFilter =
  | 'before_open' // PRE_MARKET (04:00-09:29:59 ET) + OVERNIGHT_BEFORE_OPEN (16:00-03:59:59 ET)
  | 'strict_premarket' // Strictly 04:00:00-09:29:59 ET
  | 'all_recent'; // All breaking headlines + pre-market movers

export type PreMarketNewsSortBy =
  | 'latest_time'
  | 'highest_impact'
  | 'biggest_move';

export interface PreMarketNewsItem {
  id: string;
  symbol: string;
  companyName: string;
  sector: string | null;
  title: string;
  summary: string;
  publisher: string;
  sourceFeed: 'Yahoo News' | 'Yahoo RSS' | 'Google News' | 'SEC EDGAR 8-K';
  link: string;
  publishedMs: number;
  publishedAtEt: string; // YYYY-MM-DD HH:MM:SS ET
  etTimeOnly: string; // HH:MM:SS
  session: MarketNewsSession;
  releasedBeforeOpen: boolean;
  catalystType: PreMarketCatalystType;
  sentiment: NewsSentiment;
  catalystScore: number; // 0-100
  price: number | null;
  preMarketPrice: number | null;
  preMarketChangePct: number | null;
  preMarketVolume: number | null;
}

export interface PreMarketNewsFilters {
  sessionFilter: PreMarketSessionFilter;
  catalystType: PreMarketCatalystType | 'ALL';
  sentiment: NewsSentiment | 'ALL';
  sector: string; // 'ALL' or sector keyword
  keyword: string;
  customTickers?: string[];
  minAbsMovePct?: number | null;
  sortBy: PreMarketNewsSortBy;
  lookbackHours?: number;
}
