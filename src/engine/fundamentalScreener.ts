import {
  FundamentalAnalysisResult,
  FundamentalPeerComparison,
  FundamentalScreenerFilters,
  FundamentalScreenerRow,
  FundamentalSortBy,
  MarketCapBucket,
} from '../types/fundamental';
import { fetchFundamentalData, peekFundamentalCache } from './fundamentalDataFetcher';
import { analyzeFundamentals } from './fundamentalEngine';
import {
  loadWholeUSStockUniverse,
  StockUniverseItem,
  US_MARKET_DIRECTORY,
} from './universe';

// Curated diverse benchmark universe covering Mega/Large/Mid/Small caps, Banks, REITs,
// International ADRs, High-Quality compounders, and Weak/Distressed/High-Debt/Negative-EPS names.
export const FUNDAMENTAL_BENCHMARK_SYMBOLS: string[] = [
  // Tech & Semis
  'AAPL', 'MSFT', 'NVDA', 'AVGO', 'GOOGL', 'META', 'AMZN', 'TSLA', 'ORCL', 'ADBE',
  'CRM', 'NOW', 'INTU', 'PANW', 'CRWD', 'SNPS', 'CDNS', 'FTNT', 'ANET', 'AMD',
  'QCOM', 'TXN', 'AMAT', 'LRCX', 'KLAC', 'MU', 'INTC', 'SMCI', 'PLTR', 'SNOW',
  'DDOG', 'MDB', 'NET', 'ZS', 'TSM', 'ASML', 'PATH', 'SOUN', 'IONQ',
  // Financials & Banks
  'JPM', 'BAC', 'WFC', 'C', 'GS', 'MS', 'V', 'MA', 'AXP', 'BLK', 'SCHW', 'PYPL',
  'SQ', 'SOFI', 'HOOD', 'COIN', 'BRK-B',
  // Real Estate / REITs
  'PLD', 'AMT', 'EQIX', 'O', 'SPG', 'PSA', 'WELL', 'DLR', 'CCI', 'VICI',
  // Healthcare & Biotech
  'LLY', 'UNH', 'JNJ', 'MRK', 'ABBV', 'PFE', 'TMO', 'ABT', 'ISRG', 'AMGN',
  'GILD', 'VRTX', 'REGN', 'MRNA', 'BMY', 'MDT', 'BSX', 'DXCM', 'CRSP',
  // Consumer & Retail & Media
  'COST', 'WMT', 'PG', 'KO', 'PEP', 'HD', 'LOW', 'MCD', 'SBUX', 'NKE', 'TJX',
  'BKNG', 'CMG', 'ABNB', 'NFLX', 'DIS', 'CMCSA', 'T', 'VZ', 'TMUS', 'WBD',
  'SPOT', 'ROKU', 'SNAP', 'PINS', 'RIVN', 'LCID', 'NIO', 'F', 'GM', 'BABA',
  // Industrials, Energy, Utilities, Materials
  'GE', 'CAT', 'DE', 'HON', 'UNP', 'LMT', 'RTX', 'ETN', 'BA', 'UPS', 'FDX', 'UBER',
  'XOM', 'CVX', 'COP', 'EOG', 'SLB', 'OXY', 'MPC', 'VLO',
  'NEE', 'DUK', 'SO', 'CEG', 'LIN', 'SHW', 'FCX', 'NEM',
  // Distressed / High-debt / Weak-fundamental contrast cases
  'AMC', 'GME', 'PLUG', 'RUN', 'ENPH', 'CHPT', 'AAL', 'UAL', 'DAL', 'CCL', 'NCLH',
  'KHC', 'WBA', 'PARA', 'Z', 'CVNA', 'UPST', 'AFRM', 'DKNG',
];

export function findPeerSymbols(
  symbol: string,
  sector: string | null,
  industry: string | null,
  limit = 4
): string[] {
  const cleanSym = symbol.trim().toUpperCase();
  const indLower = (industry || '').toLowerCase();
  const secLower = (sector || '').toLowerCase();

  const sameIndustry: string[] = [];
  const sameSector: string[] = [];

  for (const item of US_MARKET_DIRECTORY) {
    const itemSym = item.Symbol.toUpperCase();
    if (itemSym === cleanSym) continue;
    const itemInd = (item.Industry || '').toLowerCase();
    const itemSec = (item.Sector || '').toLowerCase();

    if (indLower && itemInd === indLower) {
      sameIndustry.push(itemSym);
    } else if (
      secLower &&
      (itemSec === secLower ||
        (secLower.includes('financial') && itemSec.includes('financial')) ||
        (secLower.includes('consumer cyclical') && itemSec.includes('consumer discretionary')) ||
        (secLower.includes('consumer defensive') && itemSec.includes('consumer staples')) ||
        (secLower.includes('healthcare') && itemSec.includes('health')) ||
        (secLower.includes('basic materials') && itemSec.includes('materials')))
    ) {
      sameSector.push(itemSym);
    }
  }

  const combined = Array.from(new Set([...sameIndustry, ...sameSector]));
  return combined.slice(0, limit);
}

export async function analyzeStockFundamentalsWithPeers(
  rawSymbol: string,
  options: { signal?: AbortSignal; forceRefresh?: boolean } = {}
): Promise<FundamentalAnalysisResult | null> {
  const symbol = rawSymbol.trim().toUpperCase();
  const raw = await fetchFundamentalData(symbol, {
    includeSecEdgar: true,
    signal: options.signal,
    forceRefresh: options.forceRefresh,
  });
  if (!raw) return null;

  const peerSymbols = findPeerSymbols(symbol, raw.sector, raw.industry, 4);
  const peerRawList = await Promise.all(
    peerSymbols.map((peerSym) =>
      fetchFundamentalData(peerSym, { includeSecEdgar: false, signal: options.signal }).catch(() => null)
    )
  );

  const peers: FundamentalPeerComparison[] = [];
  for (const peerRaw of peerRawList) {
    if (!peerRaw) continue;
    const peerEval = analyzeFundamentals(peerRaw, []);
    peers.push({
      symbol: peerRaw.symbol,
      name: peerRaw.name,
      price: peerRaw.price,
      marketCap: peerRaw.marketCap,
      peRatio: peerRaw.trailingPE,
      forwardPE: peerRaw.forwardPE,
      grossMarginPct: peerRaw.grossMarginPct,
      operatingMarginPct: peerRaw.operatingMarginPct,
      roicPct: peerRaw.roicPct,
      revenueGrowthYoYPct: peerRaw.revenueGrowthYoYPct,
      debtToEbitda: peerRaw.debtToEbitda,
      fundamentalScore: peerEval.totalScore,
      classification: peerEval.classification,
      verdictClass: peerEval.explanation.verdictClass,
    });
  }

  return analyzeFundamentals(raw, peers);
}

function matchesMarketCap(marketCap: number | null, bucket: MarketCapBucket): boolean {
  if (bucket === 'ALL') return true;
  if (marketCap === null || !Number.isFinite(marketCap)) return false;
  if (bucket === 'MEGA') return marketCap >= 200_000_000_000;
  if (bucket === 'LARGE') return marketCap >= 10_000_000_000 && marketCap < 200_000_000_000;
  if (bucket === 'MID') return marketCap >= 2_000_000_000 && marketCap < 10_000_000_000;
  if (bucket === 'SMALL') return marketCap < 2_000_000_000;
  return true;
}

export function approxMatchesDirectoryMarketCap(
  marketCap: number | undefined,
  bucket: MarketCapBucket
): boolean {
  if (bucket === 'ALL' || marketCap === undefined || !Number.isFinite(marketCap) || marketCap <= 0) {
    return true; // Unknown directory market cap will be verified against live financial API
  }
  if (bucket === 'MEGA') return marketCap >= 130_000_000_000;
  if (bucket === 'LARGE') return marketCap >= 6_500_000_000 && marketCap <= 280_000_000_000;
  if (bucket === 'MID') return marketCap >= 1_200_000_000 && marketCap <= 15_000_000_000;
  if (bucket === 'SMALL') return marketCap <= 3_000_000_000;
  return true;
}

function matchesQualityFilter(
  evalRes: FundamentalAnalysisResult,
  filter: FundamentalScreenerFilters['qualityFilter']
): boolean {
  if (filter === 'all') return true;
  const r = evalRes.raw;
  const isBank = evalRes.benchmarkProfile === 'FINANCIAL_BANK';
  const isReitOrUtil =
    evalRes.benchmarkProfile === 'REAL_ESTATE_REIT' ||
    evalRes.benchmarkProfile === 'UTILITIES_TELECOM';

  if (filter === 'good') {
    // Opportunity-friendly quality screen: finds solid & strong companies without requiring perfection
    if (evalRes.totalScore >= 58) return true;
    const strongCore =
      evalRes.categories.profitability.pct >= 62 &&
      evalRes.categories.financialHealth.pct >= 54 &&
      (isBank || r.freeCashFlow === null || r.freeCashFlow > 0);
    return strongCore;
  }

  // 'bad': weak profitability, declining rev/earnings, high leverage, neg FCF, poor ROIC, or high dilution
  if (evalRes.totalScore < 54) return true;
  const weakFlags = [
    r.operatingMarginPct !== null && r.operatingMarginPct < 0,
    !isBank && r.freeCashFlow !== null && r.freeCashFlow < 0,
    !isBank && !isReitOrUtil && r.debtToEbitda !== null && r.debtToEbitda > 4.5,
    r.roicPct !== null && r.roicPct < 3.5 && !isBank,
    r.shareDilutionYoYPct !== null && r.shareDilutionYoYPct > 4.5,
    r.revenueGrowthYoYPct !== null && r.revenueGrowthYoYPct < -5,
    r.epsGrowthYoYPct !== null && r.epsGrowthYoYPct < -15,
  ].filter(Boolean).length;

  return weakFlags >= 2;
}

export function passesFundamentalFilters(
  evalRes: FundamentalAnalysisResult,
  filters: FundamentalScreenerFilters
): boolean {
  const r = evalRes.raw;

  // Exclude ETFs / blank shell filings that only expose price + P/E without corporate financial statements
  if (evalRes.dataCoveragePct < 18) return false;

  if (!matchesQualityFilter(evalRes, filters.qualityFilter)) return false;
  if (!matchesMarketCap(r.marketCap, filters.marketCap)) return false;

  if (filters.industry && filters.industry !== 'ALL') {
    const kw = filters.industry.trim().toLowerCase();
    const s = (r.sector || '').toLowerCase();
    const ind = (r.industry || '').toLowerCase();
    if (!s.includes(kw) && !ind.includes(kw)) return false;
  }

  if (filters.country && filters.country !== 'ALL') {
    const cKw = filters.country.trim().toLowerCase();
    const c = (r.country || '').toLowerCase();
    if (!c.includes(cKw)) return false;
  }

  if (filters.minScore !== null && evalRes.totalScore < filters.minScore) return false;
  if (filters.maxScore !== null && evalRes.totalScore > filters.maxScore) return false;

  if (
    filters.minRevenueGrowthPct !== null &&
    (r.revenueGrowthYoYPct === null || r.revenueGrowthYoYPct < filters.minRevenueGrowthPct)
  ) {
    return false;
  }

  if (
    filters.minEpsGrowthPct !== null &&
    (r.epsGrowthYoYPct === null || r.epsGrowthYoYPct < filters.minEpsGrowthPct)
  ) {
    return false;
  }

  if (
    filters.maxPE !== null &&
    (r.trailingPE === null || r.trailingPE <= 0 || r.trailingPE > filters.maxPE)
  ) {
    return false;
  }

  if (
    filters.maxForwardPE !== null &&
    (r.forwardPE === null || r.forwardPE <= 0 || r.forwardPE > filters.maxForwardPE)
  ) {
    return false;
  }

  if (
    filters.maxPEG !== null &&
    (r.pegRatio === null || r.pegRatio <= 0 || r.pegRatio > filters.maxPEG)
  ) {
    return false;
  }

  if (
    filters.minROIC !== null &&
    (r.roicPct === null || r.roicPct < filters.minROIC)
  ) {
    return false;
  }

  if (
    filters.maxDebtToEbitda !== null &&
    (r.debtToEbitda === null || r.debtToEbitda > filters.maxDebtToEbitda)
  ) {
    return false;
  }

  return true;
}

export function toFundamentalScreenerRow(evalRes: FundamentalAnalysisResult): FundamentalScreenerRow {
  const r = evalRes.raw;
  return {
    symbol: r.symbol,
    name: r.name,
    sector: r.sector || 'Unknown',
    industry: r.industry || 'Unknown',
    country: r.country || 'Unknown',
    benchmarkLabel: evalRes.benchmarkLabel,
    price: r.price,
    marketCap: r.marketCap,
    fundamentalScore: evalRes.totalScore,
    classification: evalRes.classification,
    verdictClass: evalRes.explanation.verdictClass,
    valuationScore: evalRes.categories.valuation.score,
    profitabilityScore: evalRes.categories.profitability.score,
    growthScore: evalRes.categories.growth.score,
    financialHealthScore: evalRes.categories.financialHealth.score,
    managementScore: evalRes.categories.management.score,
    revenueGrowthYoYPct: r.revenueGrowthYoYPct,
    epsGrowthYoYPct: r.epsGrowthYoYPct,
    peRatio: r.trailingPE,
    forwardPE: r.forwardPE,
    pegRatio: r.pegRatio,
    roicPct: r.roicPct,
    debtToEbitda: r.debtToEbitda,
    freeCashFlow: r.freeCashFlow,
    grossMarginPct: r.grossMarginPct,
    netMarginPct: r.netMarginPct,
    shareDilutionYoYPct: r.shareDilutionYoYPct,
    latestPeriod: r.latestQuarterlyPeriod || r.latestAnnualPeriod,
    dataCoveragePct: evalRes.dataCoveragePct,
    mainReasons: evalRes.rankingReasons,
  };
}

export function sortFundamentalRows(
  rows: FundamentalScreenerRow[],
  sortBy: FundamentalSortBy
): FundamentalScreenerRow[] {
  return [...rows].sort((a, b) => {
    switch (sortBy) {
      case 'score_asc':
        if (a.fundamentalScore !== b.fundamentalScore) return a.fundamentalScore - b.fundamentalScore;
        return a.symbol.localeCompare(b.symbol);
      case 'growth_desc':
        if (b.growthScore !== a.growthScore) return b.growthScore - a.growthScore;
        return b.fundamentalScore - a.fundamentalScore;
      case 'valuation_desc':
        if (b.valuationScore !== a.valuationScore) return b.valuationScore - a.valuationScore;
        return b.fundamentalScore - a.fundamentalScore;
      case 'profitability_desc':
        if (b.profitabilityScore !== a.profitabilityScore) return b.profitabilityScore - a.profitabilityScore;
        return b.fundamentalScore - a.fundamentalScore;
      case 'health_desc':
        if (b.financialHealthScore !== a.financialHealthScore) return b.financialHealthScore - a.financialHealthScore;
        return b.fundamentalScore - a.fundamentalScore;
      case 'score_desc':
      default:
        if (b.fundamentalScore !== a.fundamentalScore) return b.fundamentalScore - a.fundamentalScore;
        return a.symbol.localeCompare(b.symbol);
    }
  });
}

export function isKnownNonCorporateFund(item: StockUniverseItem): boolean {
  const sec = (item.Sector || '').toLowerCase();
  const ind = (item.Industry || '').toLowerCase();
  return sec === 'etfs' || ind.includes('etf') || sec === 'crypto' || sec === 'forex';
}

export function isIncludedUniverseSymbol(item: StockUniverseItem): boolean {
  const sym = item.Symbol.toUpperCase();
  if (!sym || sym.length > 8) return false;
  const sec = (item.Sector || '').toLowerCase();
  if (sec === 'crypto' || sec === 'forex') return false;
  return true;
}

export async function buildCandidateSymbolList(
  filters: FundamentalScreenerFilters
): Promise<{ symbols: string[]; universeSource: string; skipFastSet: Set<string> }> {
  const scope = filters.universeScope === 'benchmark' ? 'benchmark' : 'whole_market';
  const explicitMax =
    typeof filters.maxScan === 'number' && Number.isFinite(filters.maxScan) && filters.maxScan > 0
      ? Math.max(10, Math.round(filters.maxScan))
      : undefined;
  const kw = filters.industry && filters.industry !== 'ALL' ? filters.industry.trim().toLowerCase() : '';

  const loaded =
    scope === 'benchmark'
      ? { stocks: US_MARKET_DIRECTORY, source: 'benchmark' as const }
      : await loadWholeUSStockUniverse().catch(() => ({
          stocks: US_MARKET_DIRECTORY,
          source: 'fallback' as const,
        }));

  const dirBySymbol = new Map<string, StockUniverseItem>();
  for (const item of [...loaded.stocks, ...US_MARKET_DIRECTORY]) {
    const sym = item.Symbol.toUpperCase();
    if (!dirBySymbol.has(sym)) {
      dirBySymbol.set(sym, item);
    }
  }

  const matchesKeyword = (item: StockUniverseItem): boolean => {
    if (!kw) return true;
    return (
      (item.Sector || '').toLowerCase().includes(kw) ||
      (item.Industry || '').toLowerCase().includes(kw) ||
      (item.Name || '').toLowerCase().includes(kw)
    );
  };

  const hasSpecificSector = (item: StockUniverseItem): boolean => {
    const s = (item.Sector || '').toLowerCase();
    return Boolean(
      s &&
        s !== 'unknown' &&
        s !== 'us listed' &&
        s !== 'sec registered' &&
        s !== 'other / unclassified'
    );
  };

  const candidateSet = new Set<string>();
  const skipFastSet = new Set<string>();

  const addIfEligible = (sym: string, item?: StockUniverseItem): boolean => {
    if (candidateSet.has(sym)) return false;
    if (item) {
      if (!isIncludedUniverseSymbol(item)) return false;
      if (!approxMatchesDirectoryMarketCap(item.MarketCap, filters.marketCap)) return false;
      if (kw) {
        if (hasSpecificSector(item)) {
          if (!matchesKeyword(item)) return false;
        } else if (loaded.source === 'whole_market_merged' || loaded.source === 'nasdaq_api') {
          if (!matchesKeyword(item)) return false;
        }
      }
      if (isKnownNonCorporateFund(item)) {
        skipFastSet.add(sym);
      }
    }
    candidateSet.add(sym);
    return true;
  };

  // 1. Always place well-known diverse benchmark bellwethers at the top so initial streaming yields immediate matches
  for (const sym of FUNDAMENTAL_BENCHMARK_SYMBOLS) {
    const item = dirBySymbol.get(sym);
    addIfEligible(sym, item);
    if (explicitMax && candidateSet.size >= explicitMax) {
      return { symbols: Array.from(candidateSet), universeSource: loaded.source, skipFastSet };
    }
  }

  if (scope === 'benchmark') {
    for (const item of US_MARKET_DIRECTORY) {
      if (isKnownNonCorporateFund(item)) continue;
      addIfEligible(item.Symbol.toUpperCase(), item);
      if (explicitMax && candidateSet.size >= explicitMax) break;
    }
    return { symbols: Array.from(candidateSet), universeSource: 'benchmark', skipFastSet };
  }

  // 2. Sort the entire US market universe by operating equities first (by market cap & dollar liquidity),
  //    then remaining US-listed / SEC-registered tickers, and ETFs at the tail so corporate equities stream immediately
  //    while scanning the complete ~15k+ US market universe matching the regular screener.
  const marketItems = [...loaded.stocks, ...US_MARKET_DIRECTORY].filter(isIncludedUniverseSymbol);
  marketItems.sort((a, b) => {
    const etfA = isKnownNonCorporateFund(a) ? 1 : 0;
    const etfB = isKnownNonCorporateFund(b) ? 1 : 0;
    if (etfA !== etfB) return etfA - etfB;
    const mcA = a.MarketCap ?? 0;
    const mcB = b.MarketCap ?? 0;
    if (mcB !== mcA) return mcB - mcA;
    const dvA = (a.Price ?? 0) * (a.Volume ?? 0);
    const dvB = (b.Price ?? 0) * (b.Volume ?? 0);
    if (dvB !== dvA) return dvB - dvA;
    const pxA = a.Price ?? 0;
    const pxB = b.Price ?? 0;
    if (pxB !== pxA) return pxB - pxA;
    return a.Symbol.localeCompare(b.Symbol);
  });

  for (const item of marketItems) {
    addIfEligible(item.Symbol.toUpperCase(), item);
    if (explicitMax && candidateSet.size >= explicitMax) break;
  }

  return { symbols: Array.from(candidateSet), universeSource: loaded.source, skipFastSet };
}

function fetchWithHardCap<T>(promise: Promise<T>, capMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), capMs);
    }),
  ]);
}

export interface FundamentalScreenerChunkResult {
  results: FundamentalScreenerRow[];
  analyzed: number;
  total: number;
  hasMore: boolean;
  nextOffset: number;
  universeSource: string;
}

export async function runFundamentalScreenerChunked(
  filters: FundamentalScreenerFilters,
  onProgress?: (
    analyzed: number,
    total: number,
    matches: number,
    newRows: FundamentalScreenerRow[],
    universeSource: string
  ) => void,
  signal?: AbortSignal
): Promise<FundamentalScreenerChunkResult> {
  const { symbols, universeSource, skipFastSet } = await buildCandidateSymbolList(filters);
  const total = symbols.length;
  const initialOffset = Math.min(total, Math.max(0, Math.floor(filters.startOffset || 0)));
  const chunkDeadline =
    typeof filters.chunkMs === 'number' && Number.isFinite(filters.chunkMs) && filters.chunkMs > 0
      ? Date.now() + filters.chunkMs
      : Infinity;

  const matchedRows: FundamentalScreenerRow[] = [];
  let completed = initialOffset;

  if (onProgress) {
    onProgress(completed, total, 0, [], universeSource);
  }

  const remaining = Math.max(0, total - initialOffset);
  if (remaining === 0) {
    return {
      results: [],
      analyzed: total,
      total,
      hasMore: false,
      nextOffset: total,
      universeSource,
    };
  }

  let nextIndex = initialOffset;
  const CONCURRENCY = Math.min(48, Math.max(1, remaining));
  let pendingBatchRows: FundamentalScreenerRow[] = [];
  let lastEmitAt = Date.now();

  const flushProgress = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (force || pendingBatchRows.length >= 4 || now - lastEmitAt >= 140) {
      const batch = pendingBatchRows;
      pendingBatchRows = [];
      lastEmitAt = now;
      onProgress(Math.min(completed, total), total, matchedRows.length, batch, universeSource);
    }
  };

  const worker = async () => {
    let cpuBurstStart = Date.now();
    while (!signal?.aborted) {
      if (completed > initialOffset && Date.now() >= chunkDeadline) break;
      const idx = nextIndex++;
      if (idx >= symbols.length) break;

      const sym = symbols[idx];
      let wasSync = false;
      try {
        if (skipFastSet.has(sym)) {
          wasSync = true;
          completed++;
        } else {
          const peeked = peekFundamentalCache(sym);
          wasSync = peeked !== 'miss';
          const raw =
            peeked !== 'miss'
              ? peeked
              : await fetchWithHardCap(
                  fetchFundamentalData(sym, { includeSecEdgar: false, signal }),
                  3500,
                  null
                );

          completed++;
          if (raw && raw.price !== null) {
            const evalRes = analyzeFundamentals(raw, []);
            if (passesFundamentalFilters(evalRes, filters)) {
              const row = toFundamentalScreenerRow(evalRes);
              matchedRows.push(row);
              pendingBatchRows.push(row);
            }
          }
        }
      } catch {
        completed++;
      }

      if (pendingBatchRows.length >= 4 || completed % 25 === 0 || Date.now() - lastEmitAt >= 180) {
        flushProgress(false);
      }

      if (!wasSync) {
        cpuBurstStart = Date.now();
      } else if (Date.now() - cpuBurstStart >= 12) {
        await new Promise<void>((r) => setImmediate(r));
        cpuBurstStart = Date.now();
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  flushProgress(true);

  const analyzed = Math.min(total, completed);
  const hasMore = !signal?.aborted && analyzed < total;

  return {
    results: sortFundamentalRows(matchedRows, filters.sortBy),
    analyzed,
    total,
    hasMore,
    nextOffset: analyzed,
    universeSource,
  };
}

export async function runFundamentalScreener(
  filters: FundamentalScreenerFilters,
  onProgress?: (
    analyzed: number,
    total: number,
    matches: number,
    newRows: FundamentalScreenerRow[],
    universeSource?: string
  ) => void,
  signal?: AbortSignal
): Promise<FundamentalScreenerRow[]> {
  const res = await runFundamentalScreenerChunked(filters, onProgress, signal);
  return res.results;
}
