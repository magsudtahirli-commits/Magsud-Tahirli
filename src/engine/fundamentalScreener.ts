import {
  CompetitorComparison,
  FundamentalAnalysisResult,
  FundamentalScreenerFilters,
  FundamentalScreenerRow,
  MarketCapFilter,
} from '../types/fundamental';
import { fetchRawFundamentalPayload } from './fundamentalDataFetcher';
import { evaluateFundamentals } from './fundamentalEngine';
import { US_MARKET_DIRECTORY } from './universe';

const ANALYZED_CACHE_TTL_MS = 10 * 60 * 1000;
const analyzedCache = new Map<string, { timestamp: number; result: FundamentalAnalysisResult }>();

/**
 * Curated balanced fundamental screening slate spanning mega/large/mid/small caps across every sector,
 * including both compounders and structurally weaker/high-leverage/unprofitable names so Good/Bad/All filters
 * always surface genuine examples from live market data.
 */
export const DEFAULT_FUNDAMENTAL_UNIVERSE: string[] = [
  // Tech & Semis
  'AAPL', 'MSFT', 'NVDA', 'GOOGL', 'META', 'AVGO', 'ADBE', 'ORCL', 'CRM', 'NOW',
  'SNPS', 'ANET', 'QCOM', 'TXN', 'AMD', 'INTC', 'SMCI', 'SNOW', 'PATH', 'SNAP',
  // Healthcare & Biotech
  'LLY', 'UNH', 'JNJ', 'ABBV', 'MRK', 'VRTX', 'REGN', 'ISRG', 'PFE', 'MRNA', 'CVS', 'WBA',
  // Financials
  'JPM', 'V', 'MA', 'GS', 'BRK-B', 'BLK', 'SCHW', 'PYPL', 'ALLY', 'SOFI',
  // Consumer & Retail
  'AMZN', 'COST', 'WMT', 'HD', 'MCD', 'TJX', 'NKE', 'SBUX', 'TSLA', 'F', 'RIVN', 'LCID',
  // Industrials, Energy, Utilities & REITs
  'CAT', 'DE', 'GE', 'LMT', 'UNP', 'BA', 'UPS', 'XOM', 'CVX', 'COP', 'SLB', 'OXY',
  'NEE', 'DUK', 'SO', 'O', 'PLD', 'AMT', 'SPG', 'MPW', 'AMC', 'GME', 'PLUG',
];

export async function analyzeCompanyFundamentals(
  rawSymbol: string,
  options: { includePeers?: boolean; includeSec?: boolean } = {}
): Promise<FundamentalAnalysisResult | null> {
  const symbol = rawSymbol.trim().toUpperCase();
  if (!symbol) return null;

  const includePeers = options.includePeers !== false;
  const cacheKey = `${symbol}:${includePeers ? 'peers' : 'single'}`;
  const cached = analyzedCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < ANALYZED_CACHE_TTL_MS) {
    return cached.result;
  }

  const raw = await fetchRawFundamentalPayload(symbol, {
    includeSec: options.includeSec !== false,
    includePeers,
  });
  if (!raw) return null;

  let competitors: CompetitorComparison[] = [];
  if (includePeers && raw.peerSymbols.length > 0) {
    const peerPayloads = await Promise.all(
      raw.peerSymbols.slice(0, 4).map((peerSym) =>
        fetchRawFundamentalPayload(peerSym, { includeSec: false, includePeers: false }).catch(() => null)
      )
    );
    competitors = peerPayloads
      .filter((p): p is NonNullable<typeof p> => p !== null)
      .map((p) => {
        const evalPeer = evaluateFundamentals(p, []);
        return {
          symbol: evalPeer.symbol,
          companyName: evalPeer.companyName,
          price: evalPeer.price,
          marketCap: evalPeer.marketCap,
          overallScore: evalPeer.overallScore,
          classification: evalPeer.classification,
          peRatio: p.peRatio,
          forwardPe: p.forwardPe,
          revenueGrowthYoYPct: p.revenueGrowthYoYPct,
          operatingMarginPct: p.operatingMarginPct,
          roicPct: p.roicPct,
        };
      });
  }

  const result = evaluateFundamentals(raw, competitors);
  analyzedCache.set(cacheKey, { timestamp: Date.now(), result });
  return result;
}

export function matchesMarketCapTier(marketCap: number | null, tier: MarketCapFilter): boolean {
  if (tier === 'all') return true;
  if (marketCap === null || !Number.isFinite(marketCap)) return false;
  switch (tier) {
    case 'mega':
      return marketCap >= 200e9;
    case 'large':
      return marketCap >= 10e9 && marketCap < 200e9;
    case 'mid':
      return marketCap >= 2e9 && marketCap < 10e9;
    case 'small':
      return marketCap >= 300e6 && marketCap < 2e9;
    case 'micro':
      return marketCap < 300e6;
    default:
      return true;
  }
}

export function isGoodStockCandidate(ev: FundamentalAnalysisResult): boolean {
  const { raw, categories } = ev;
  const healthyCash = raw.freeCashFlowTTM === null || raw.freeCashFlowTTM >= 0;
  const manageableDebt =
    ev.industryBucket === 'BANK_FINANCIAL' ||
    ev.industryBucket === 'REIT' ||
    raw.debtToEbitda === null ||
    raw.debtToEbitda <= 4.5;
  const lowDilution = raw.shareDilutionYoYPct === null || raw.shareDilutionYoYPct <= 5.0;

  if (ev.overallScore >= 65 && healthyCash && manageableDebt && lowDilution) return true;
  if (
    ev.overallScore >= 60 &&
    categories.profitability.normalizedPct >= 60 &&
    categories.financialHealth.normalizedPct >= 55
  ) {
    return true;
  }
  return false;
}

export function isBadStockCandidate(ev: FundamentalAnalysisResult): boolean {
  const { raw, categories } = ev;
  if (ev.overallScore <= 58) return true;
  const weakFlags = [
    categories.profitability.normalizedPct < 45,
    categories.growth.normalizedPct < 42,
    categories.financialHealth.normalizedPct < 45,
    raw.freeCashFlowTTM !== null && raw.freeCashFlowTTM < 0,
    raw.revenueGrowthYoYPct !== null && raw.revenueGrowthYoYPct < -2,
    raw.epsGrowthYoYPct !== null && raw.epsGrowthYoYPct < -10,
    raw.debtToEbitda !== null && raw.debtToEbitda > 4.2 && ev.industryBucket !== 'BANK_FINANCIAL',
    raw.shareDilutionYoYPct !== null && raw.shareDilutionYoYPct > 4.5,
  ].filter(Boolean).length;
  return weakFlags >= 2;
}

export function matchesFundamentalFilters(
  ev: FundamentalAnalysisResult,
  filters: FundamentalScreenerFilters
): boolean {
  const { raw } = ev;

  if (filters.qualityFilter === 'good' && !isGoodStockCandidate(ev)) return false;
  if (filters.qualityFilter === 'bad' && !isBadStockCandidate(ev)) return false;

  if (!matchesMarketCapTier(ev.marketCap, filters.marketCap)) return false;

  if (filters.industry && filters.industry.toUpperCase() !== 'ALL') {
    const q = filters.industry.toLowerCase();
    const hay = `${ev.sector || ''} ${ev.industry || ''} ${ev.industryBucketLabel}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }

  if (filters.country && filters.country.toUpperCase() !== 'ALL') {
    const q = filters.country.toLowerCase();
    if (!(ev.country || '').toLowerCase().includes(q)) return false;
  }

  if (ev.overallScore < filters.minScore || ev.overallScore > filters.maxScore) return false;

  if (
    filters.minRevenueGrowthPct !== null &&
    (raw.revenueGrowthYoYPct === null || raw.revenueGrowthYoYPct < filters.minRevenueGrowthPct)
  ) {
    return false;
  }

  if (
    filters.minEpsGrowthPct !== null &&
    (raw.epsGrowthYoYPct === null || raw.epsGrowthYoYPct < filters.minEpsGrowthPct)
  ) {
    return false;
  }

  if (filters.maxPe !== null) {
    if (raw.peRatio === null || raw.peRatio <= 0 || raw.peRatio > filters.maxPe) return false;
  }

  if (filters.maxForwardPe !== null) {
    if (raw.forwardPe === null || raw.forwardPe <= 0 || raw.forwardPe > filters.maxForwardPe) return false;
  }

  if (filters.maxPeg !== null) {
    if (raw.pegRatio === null || raw.pegRatio <= 0 || raw.pegRatio > filters.maxPeg) return false;
  }

  if (
    filters.minRoicPct !== null &&
    (raw.roicPct === null || raw.roicPct < filters.minRoicPct)
  ) {
    return false;
  }

  if (filters.maxDebtToEbitda !== null) {
    if (raw.debtToEbitda === null || raw.debtToEbitda > filters.maxDebtToEbitda) return false;
  }

  return true;
}

export function toScreenerRow(ev: FundamentalAnalysisResult): FundamentalScreenerRow {
  return {
    ticker: ev.symbol,
    company: ev.companyName,
    sector: ev.sector,
    industry: ev.industry,
    industryBucketLabel: ev.industryBucketLabel,
    country: ev.country,
    price: ev.price,
    marketCap: ev.marketCap,
    overallScore: ev.overallScore,
    classification: ev.classification,
    verdict: ev.verdict,
    valuationScore: Math.round(ev.categories.valuation.normalizedPct),
    profitabilityScore: Math.round(ev.categories.profitability.normalizedPct),
    growthScore: Math.round(ev.categories.growth.normalizedPct),
    healthScore: Math.round(ev.categories.financialHealth.normalizedPct),
    managementScore: Math.round(ev.categories.management.normalizedPct),
    peRatio: ev.raw.peRatio,
    forwardPe: ev.raw.forwardPe,
    pegRatio: ev.raw.pegRatio,
    revenueGrowthYoYPct: ev.raw.revenueGrowthYoYPct,
    epsGrowthYoYPct: ev.raw.epsGrowthYoYPct,
    roicPct: ev.raw.roicPct,
    debtToEbitda: ev.raw.debtToEbitda,
    freeCashFlowTTM: ev.raw.freeCashFlowTTM,
    latestReportingPeriod: ev.latestReportingPeriod,
    dataSource: ev.dataSource,
    rankingReasons: ev.rankingReasons,
  };
}

export function sortFundamentalRows(
  rows: FundamentalScreenerRow[],
  sortBy: FundamentalScreenerFilters['sortBy']
): FundamentalScreenerRow[] {
  const copy = [...rows];
  switch (sortBy) {
    case 'lowest_score':
      return copy.sort((a, b) => a.overallScore - b.overallScore || a.healthScore - b.healthScore);
    case 'highest_growth':
      return copy.sort(
        (a, b) =>
          (b.revenueGrowthYoYPct ?? -999) - (a.revenueGrowthYoYPct ?? -999) ||
          b.growthScore - a.growthScore
      );
    case 'best_valuation':
      return copy.sort((a, b) => b.valuationScore - a.valuationScore || b.overallScore - a.overallScore);
    case 'best_profitability':
      return copy.sort((a, b) => b.profitabilityScore - a.profitabilityScore || b.overallScore - a.overallScore);
    case 'lowest_risk':
      return copy.sort((a, b) => b.healthScore - a.healthScore || (a.debtToEbitda ?? 99) - (b.debtToEbitda ?? 99));
    case 'highest_score':
    default:
      return copy.sort((a, b) => b.overallScore - a.overallScore || b.profitabilityScore - a.profitabilityScore);
  }
}

export function selectScreenerCandidates(filters: FundamentalScreenerFilters): string[] {
  if (Array.isArray(filters.customTickers) && filters.customTickers.length > 0) {
    return Array.from(
      new Set(
        filters.customTickers
          .map((t) => t.trim().toUpperCase())
          .filter(Boolean)
      )
    ).slice(0, 60);
  }

  let pool = [...DEFAULT_FUNDAMENTAL_UNIVERSE];
  if (filters.industry && filters.industry.toUpperCase() !== 'ALL') {
    const q = filters.industry.toLowerCase();
    const matchedFromDir = US_MARKET_DIRECTORY.filter((item) =>
      `${item.Sector} ${item.Industry}`.toLowerCase().includes(q)
    ).map((i) => i.Symbol);
    pool = Array.from(new Set([...matchedFromDir, ...pool]));
  }

  const limit = Math.max(12, Math.min(75, filters.maxAnalyze ?? 36));
  return pool.slice(0, limit);
}

export async function runFundamentalScreener(
  filters: FundamentalScreenerFilters,
  onProgress?: (analyzed: number, total: number, matches: number, row?: FundamentalScreenerRow) => void,
  abortSignal?: AbortSignal
): Promise<{
  rows: FundamentalScreenerRow[];
  analyzed: number;
  total: number;
}> {
  const candidates = selectScreenerCandidates(filters);
  const total = candidates.length;
  const rows: FundamentalScreenerRow[] = [];
  let analyzed = 0;
  let cursor = 0;
  const CONCURRENCY = 6;

  const worker = async () => {
    while (cursor < candidates.length) {
      if (abortSignal?.aborted) return;
      const idx = cursor++;
      const sym = candidates[idx];
      try {
        const ev = await analyzeCompanyFundamentals(sym, { includePeers: false, includeSec: false });
        analyzed++;
        let matchedRow: FundamentalScreenerRow | undefined;
        if (ev && matchesFundamentalFilters(ev, filters)) {
          matchedRow = toScreenerRow(ev);
          rows.push(matchedRow);
        }
        onProgress?.(analyzed, total, rows.length, matchedRow);
      } catch {
        analyzed++;
        onProgress?.(analyzed, total, rows.length);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, Math.max(1, candidates.length)) }, () => worker())
  );

  return {
    rows: sortFundamentalRows(rows, filters.sortBy),
    analyzed,
    total,
  };
}
