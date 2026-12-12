import {
  CompetitorComparison,
  FundamentalAnalysisResult,
  FundamentalScreenerFilters,
  FundamentalScreenerRow,
  MarketCapFilter,
} from '../types/fundamental';
import { fetchRawFundamentalPayload, warmYahooCrumb } from './fundamentalDataFetcher';
import { evaluateFundamentals } from './fundamentalEngine';
import {
  loadWholeUSStockUniverse,
  StockUniverseItem,
  US_MARKET_DIRECTORY,
} from './universe';

const ANALYZED_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_ANALYZED_CACHE_ENTRIES = 6000;
const analyzedCache = new Map<string, { timestamp: number; result: FundamentalAnalysisResult }>();

function setAnalyzedCache(key: string, value: { timestamp: number; result: FundamentalAnalysisResult }): void {
  if (analyzedCache.has(key)) {
    analyzedCache.delete(key);
  } else if (analyzedCache.size >= MAX_ANALYZED_CACHE_ENTRIES) {
    const oldest = analyzedCache.keys().next().value;
    if (oldest !== undefined) analyzedCache.delete(oldest);
  }
  analyzedCache.set(key, value);
}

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
  const includeSec = options.includeSec !== false;
  const cacheKey = `${symbol}:${includePeers ? 'peers' : 'single'}:${includeSec ? 'sec' : 'nosec'}`;
  const secFullCached = analyzedCache.get(`${symbol}:${includePeers ? 'peers' : 'single'}:sec`);
  if (secFullCached && Date.now() - secFullCached.timestamp < ANALYZED_CACHE_TTL_MS) {
    return secFullCached.result;
  }
  const cached = analyzedCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < ANALYZED_CACHE_TTL_MS) {
    return cached.result;
  }

  const raw = await fetchRawFundamentalPayload(symbol, {
    includeSec,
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
  setAnalyzedCache(cacheKey, { timestamp: Date.now(), result });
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
  if (isBadStockCandidate(ev)) return false;
  const { raw, categories } = ev;
  const healthyCash = raw.freeCashFlowTTM === null || raw.freeCashFlowTTM >= 0;
  const manageableDebt =
    ev.industryBucket === 'BANK_FINANCIAL' ||
    ev.industryBucket === 'REIT' ||
    raw.debtToEbitda === null ||
    raw.debtToEbitda <= 4.8;
  const lowDilution = raw.shareDilutionYoYPct === null || raw.shareDilutionYoYPct <= 6.0;

  if (ev.overallScore >= 56 && healthyCash && manageableDebt && lowDilution) return true;
  if (
    ev.overallScore >= 54 &&
    healthyCash &&
    manageableDebt &&
    (categories.profitability.normalizedPct >= 55 || categories.financialHealth.normalizedPct >= 55)
  ) {
    return true;
  }
  return false;
}

export function isBadStockCandidate(ev: FundamentalAnalysisResult): boolean {
  const { raw, categories } = ev;
  if (ev.overallScore <= 54) return true;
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
    if (!matchesIndustryKeyword(`${ev.sector || ''} ${ev.industry || ''} ${ev.industryBucketLabel}`, filters.industry)) {
      return false;
    }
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

const DEFAULT_FUNDAMENTAL_SET = new Set(DEFAULT_FUNDAMENTAL_UNIVERSE);
const DEFAULT_FUNDAMENTAL_RANK = new Map(DEFAULT_FUNDAMENTAL_UNIVERSE.map((sym, idx) => [sym, idx]));
const BENCHMARK_MARKET_CAPS = new Map<string, number>([
  ['AAPL', 3.4e12], ['MSFT', 3.1e12], ['NVDA', 3.3e12], ['GOOGL', 2.1e12], ['AMZN', 2.2e12],
  ['META', 1.45e12], ['AVGO', 820e9], ['TSLA', 1.0e12], ['BRK-B', 990e9], ['LLY', 770e9],
  ['WMT', 700e9], ['JPM', 660e9], ['V', 600e9], ['UNH', 550e9], ['XOM', 520e9],
  ['ORCL', 510e9], ['MA', 480e9], ['COST', 420e9], ['HD', 400e9], ['JNJ', 370e9],
  ['ABBV', 310e9], ['CRM', 300e9], ['CVX', 280e9], ['MRK', 260e9], ['AMD', 235e9],
  ['ADBE', 220e9], ['PLTR', 130e9], ['GE', 200e9], ['CAT', 190e9], ['GS', 180e9],
]);

export function matchesIndustryKeyword(haystack: string, industryFilter: string): boolean {
  if (!industryFilter || industryFilter.toUpperCase() === 'ALL') return true;
  const q = industryFilter.trim().toLowerCase();
  if (!q || q === 'all') return true;
  const hay = haystack.toLowerCase();
  if (hay.includes(q)) return true;

  if (q === 'healthcare') return hay.includes('health care') || hay.includes('biotech') || hay.includes('drug') || hay.includes('medical');
  if (q === 'financial' || q === 'financials') return hay.includes('financial') || hay.includes('bank') || hay.includes('insurance') || hay.includes('capital markets');
  if (q === 'materials') return hay.includes('basic materials') || hay.includes('chemicals') || hay.includes('mining') || hay.includes('steel');
  if (q === 'communication') return hay.includes('communication') || hay.includes('telecom') || hay.includes('internet content') || hay.includes('entertainment');
  if (q === 'consumer') return hay.includes('consumer');
  if (q === 'software') return hay.includes('software');
  if (q === 'semiconductors') return hay.includes('semiconductor');
  return false;
}

export function isCorporateEquityCandidate(item: StockUniverseItem): boolean {
  const sym = (item.Symbol || '').trim().toUpperCase();
  if (!sym || !/^[A-Z0-9.\-]{1,6}$/.test(sym)) return false;
  if (sym.endsWith('-USD') || sym.endsWith('-USDT') || sym.endsWith('=X')) return false;

  const sector = (item.Sector || '').trim().toLowerCase();
  const industry = (item.Industry || '').trim().toLowerCase();
  const name = (item.Name || '').trim();

  // Keep core benchmark equities even if directory tags look unusual, otherwise exclude ETFs/ETNs/Funds/Trusts
  if (!DEFAULT_FUNDAMENTAL_SET.has(sym)) {
    if (sector === 'etfs' || industry.includes('etf') || industry.includes('etn')) return false;
    if (/\b(?:etf|etn|exchange traded fund|index fund|closed-end fund|unit trust|income trust|mutual fund)\b/i.test(name)) {
      return false;
    }
    if (/\bETF\b/.test(name)) return false;
  }

  return true;
}

function matchesMarketCapPreFilter(item: StockUniverseItem, tier: MarketCapFilter): boolean {
  if (tier === 'all') return true;
  const mc = item.MarketCap ?? BENCHMARK_MARKET_CAPS.get(item.Symbol);
  // If universe source did not supply marketCap (e.g. NasdaqTrader), retain for live verification
  if (mc === undefined || mc === null || !Number.isFinite(mc) || mc <= 0) {
    return true;
  }
  switch (tier) {
    case 'mega':
      return mc >= 140e9; // 30% tolerance around $200B threshold
    case 'large':
      return mc >= 6.5e9 && mc <= 270e9;
    case 'mid':
      return mc >= 1.3e9 && mc <= 14e9;
    case 'small':
      return mc >= 180e6 && mc <= 2.8e9;
    case 'micro':
      return mc <= 450e6;
    default:
      return true;
  }
}

export function selectFundamentalUniverseCandidates(
  filters: FundamentalScreenerFilters,
  liveUniverse?: StockUniverseItem[]
): string[] {
  if (Array.isArray(filters.customTickers) && filters.customTickers.length > 0) {
    return Array.from(
      new Set(
        filters.customTickers
          .map((t) => t.trim().toUpperCase().replace('.', '-'))
          .filter((sym) => /^[A-Z0-9.\-]{1,6}$/.test(sym))
      )
    ).slice(0, 500);
  }

  const baseDirectory =
    filters.universeScope === 'benchmark'
      ? US_MARKET_DIRECTORY.filter((item) => DEFAULT_FUNDAMENTAL_SET.has(item.Symbol))
      : liveUniverse && liveUniverse.length > 0
      ? liveUniverse
      : US_MARKET_DIRECTORY;

  // Ensure every DEFAULT_FUNDAMENTAL_UNIVERSE bellwether is present if not already in pool
  const poolMap = new Map<string, StockUniverseItem>();
  for (const item of baseDirectory) {
    const sym = (item.Symbol || '').trim().toUpperCase();
    if (!sym || poolMap.has(sym)) continue;
    poolMap.set(sym, item);
  }
  if (filters.universeScope === 'benchmark') {
    for (const sym of DEFAULT_FUNDAMENTAL_UNIVERSE) {
      if (!poolMap.has(sym)) {
        poolMap.set(sym, {
          Symbol: sym,
          Name: sym,
          Sector: 'Unknown',
          Industry: 'Unknown',
        });
      }
    }
  } else {
    // Also merge US_MARKET_DIRECTORY metadata if missing in live pool
    for (const item of US_MARKET_DIRECTORY) {
      if (!poolMap.has(item.Symbol)) {
        poolMap.set(item.Symbol, item);
      }
    }
  }

  const useActiveFilter = Boolean(liveUniverse && liveUniverse.length > 0 && filters.universeScope !== 'benchmark');
  const candidates: StockUniverseItem[] = [];

  for (const item of poolMap.values()) {
    if (!isCorporateEquityCandidate(item)) continue;
    if (
      useActiveFilter &&
      !DEFAULT_FUNDAMENTAL_SET.has(item.Symbol) &&
      (item.Volume ?? 0) <= 0 &&
      (item.Price ?? 0) <= 0 &&
      (item.MarketCap ?? 0) <= 0
    ) {
      continue;
    }

    if (filters.industry && filters.industry.toUpperCase() !== 'ALL') {
      const hay = `${item.Symbol} ${item.Name} ${item.Sector} ${item.Industry}`;
      // Retain 'Unknown' / 'US Listed' items only if no structured sector is known AND we have no better filter?
      // Live Nasdaq API assigns sectors to >95% of stocks; keep items with matching industry OR Unknown if benchmark
      const hasKnownSector =
        item.Sector &&
        item.Sector !== 'Unknown' &&
        item.Sector !== 'US Listed' &&
        item.Sector !== 'SEC Registered';
      if (hasKnownSector && !matchesIndustryKeyword(hay, filters.industry)) {
        continue;
      }
      if (!hasKnownSector && !matchesIndustryKeyword(hay, filters.industry) && !DEFAULT_FUNDAMENTAL_SET.has(item.Symbol)) {
        continue;
      }
    }

    if (!matchesMarketCapPreFilter(item, filters.marketCap)) {
      continue;
    }

    candidates.push(item);
  }

  // Sort: core benchmark bellwethers first (fast first results), then by MarketCap & dollar liquidity desc
  candidates.sort((a, b) => {
    const ra = DEFAULT_FUNDAMENTAL_RANK.get(a.Symbol);
    const rb = DEFAULT_FUNDAMENTAL_RANK.get(b.Symbol);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;

    const mca = a.MarketCap ?? 0;
    const mcb = b.MarketCap ?? 0;
    if (mcb !== mca) return mcb - mca;

    const dva = (a.Price ?? 0) * (a.Volume ?? 0);
    const dvb = (b.Price ?? 0) * (b.Volume ?? 0);
    if (dvb !== dva) return dvb - dva;

    const va = a.Volume ?? 0;
    const vb = b.Volume ?? 0;
    if (vb !== va) return vb - va;

    return a.Symbol.localeCompare(b.Symbol);
  });

  const symbols = candidates.map((c) => c.Symbol);
  if (filters.maxAnalyze && filters.maxAnalyze > 0) {
    return symbols.slice(0, Math.round(filters.maxAnalyze));
  }
  return symbols;
}

export function selectScreenerCandidates(filters: FundamentalScreenerFilters): string[] {
  return selectFundamentalUniverseCandidates(filters, US_MARKET_DIRECTORY);
}

export async function runFundamentalScreener(
  filters: FundamentalScreenerFilters,
  onProgress?: (
    analyzed: number,
    total: number,
    matches: number,
    newRows?: FundamentalScreenerRow[],
    universeSource?: string
  ) => void,
  abortSignal?: AbortSignal
): Promise<{
  rows: FundamentalScreenerRow[];
  analyzed: number;
  total: number;
  hasMore: boolean;
  nextOffset: number;
  universeSource: string;
}> {
  const isCustom = Array.isArray(filters.customTickers) && filters.customTickers.length > 0;
  const isBenchmarkOnly = filters.universeScope === 'benchmark';

  const [universeLoad] = await Promise.all([
    isCustom || isBenchmarkOnly
      ? Promise.resolve({
          source: isCustom ? 'custom' : 'benchmark',
          stocks: US_MARKET_DIRECTORY,
          fetchedAt: Date.now(),
        })
      : loadWholeUSStockUniverse(),
    warmYahooCrumb(),
  ]);

  const candidates = selectFundamentalUniverseCandidates(filters, universeLoad.stocks);
  const total = candidates.length;
  const startOffset = Math.max(0, Math.min(total, Math.floor(filters.startOffset ?? 0)));
  const chunkMs =
    typeof filters.chunkMs === 'number' && Number.isFinite(filters.chunkMs) && filters.chunkMs > 0
      ? filters.chunkMs
      : 0;
  const chunkStart = Date.now();

  const rows: FundamentalScreenerRow[] = [];
  let pendingNewRows: FundamentalScreenerRow[] = [];
  let completedCount = 0;
  let totalMatches = 0;
  let cursor = startOffset;
  let lastEmitAt = 0;
  const CONCURRENCY = Math.min(16, Math.max(1, total - startOffset));

  // Initial universe count frame
  onProgress?.(startOffset, total, 0, [], universeLoad.source);

  const flushProgress = (force = false) => {
    const now = Date.now();
    if (!force && pendingNewRows.length < 6 && now - lastEmitAt < 220) {
      return;
    }
    lastEmitAt = now;
    const batch = pendingNewRows;
    pendingNewRows = [];
    onProgress?.(startOffset + completedCount, total, totalMatches, batch, universeLoad.source);
  };

  const useDirectSec = isCustom || isBenchmarkOnly;
  const worker = async () => {
    while (cursor < total) {
      if (abortSignal?.aborted) return;
      if (chunkMs > 0 && Date.now() - chunkStart >= chunkMs) return;

      const idx = cursor++;
      const sym = candidates[idx];
      try {
        let ev = await analyzeCompanyFundamentals(sym, {
          includePeers: false,
          includeSec: useDirectSec,
        });
        // Enrich with SEC EDGAR XBRL when Yahoo failed, or when a matched/borderline candidate lacks SEC cashflow/history/dilution
        if (!useDirectSec) {
          const needsSecUpgrade =
            !ev ||
            ((ev.raw.freeCashFlowTTM === null ||
              ev.raw.shareDilutionYoYPct === null ||
              ev.raw.interestCoverage === null ||
              ev.annualHistory.length < 3) &&
              (matchesFundamentalFilters(ev, filters) ||
                DEFAULT_FUNDAMENTAL_SET.has(sym) ||
                (filters.qualityFilter === 'good' && ev.overallScore >= 48) ||
                (filters.qualityFilter === 'bad' && ev.overallScore <= 72)));
          if (needsSecUpgrade) {
            const enriched = await analyzeCompanyFundamentals(sym, {
              includePeers: false,
              includeSec: true,
            });
            if (enriched) ev = enriched;
          }
        }
        completedCount++;
        if (ev && matchesFundamentalFilters(ev, filters)) {
          const matchedRow = toScreenerRow(ev);
          rows.push(matchedRow);
          pendingNewRows.push(matchedRow);
          totalMatches++;
        }
        flushProgress(false);
      } catch {
        completedCount++;
        flushProgress(false);
      }
    }
  };

  if (startOffset < total) {
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  }

  flushProgress(true);

  const analyzed = startOffset + completedCount;
  const hasMore = !abortSignal?.aborted && analyzed < total;

  return {
    rows: sortFundamentalRows(rows, filters.sortBy),
    analyzed,
    total,
    hasMore,
    nextOffset: analyzed,
    universeSource: universeLoad.source,
  };
}
