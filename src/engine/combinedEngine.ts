import {
  CombinedAlignmentLabel,
  CombinedAnalysisResult,
  CombinedScreenerFilters,
  CombinedScreenerRow,
  CombinedSortBy,
  CombinedVerdictClass,
} from '../types/combined';
import { FundamentalAnalysisResult, FundamentalScreenerFilters } from '../types/fundamental';
import { EvaluationResult, SignalType } from '../types/market';
import { getMarketCandlesStrict, peekMarketCandlesCache } from './dataFetcher';
import { analyzeFundamentals } from './fundamentalEngine';
import { fetchFundamentalData, peekFundamentalCache } from './fundamentalDataFetcher';
import {
  approxMatchesDirectoryMarketCap,
  FUNDAMENTAL_BENCHMARK_SYMBOLS,
  isIncludedUniverseSymbol,
  isKnownNonCorporateFund,
  passesFundamentalFilters,
} from './fundamentalScreener';
import { evaluateForScreener } from './indicators';
import { fetchMarketBenchmarkData, MarketBenchmarkData } from './marketContext';
import { evaluateScreenerOrderMatch } from './orderExecution';
import { passesPrecisionFilter, resolveHoldingDuration } from './precisionFilter';
import {
  computeScreenerRankScore,
  matchesVolatilityFilter,
  SIGNAL_CHOICES_MAP,
} from './screenerEngine';
import {
  getUniverseCandidates,
  loadWholeUSStockUniverse,
  StockUniverseItem,
  US_MARKET_DIRECTORY,
} from './universe';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function getHorizonWeights(holdDays: number): {
  holdDays: number;
  holdLabel: string;
  techWeightPct: number;
  fundWeightPct: number;
  timeframe: ReturnType<typeof resolveHoldingDuration>['timeframe'];
  tradeStyle: ReturnType<typeof resolveHoldingDuration>['tradeStyle'];
} {
  const resolved = resolveHoldingDuration(holdDays);
  if (resolved.holdDays <= 3) {
    return {
      holdDays: resolved.holdDays,
      holdLabel: resolved.shortLabel,
      techWeightPct: 65,
      fundWeightPct: 35,
      timeframe: resolved.timeframe,
      tradeStyle: resolved.tradeStyle,
    };
  }
  if (resolved.holdDays <= 21) {
    return {
      holdDays: resolved.holdDays,
      holdLabel: resolved.shortLabel,
      techWeightPct: 50,
      fundWeightPct: 50,
      timeframe: resolved.timeframe,
      tradeStyle: resolved.tradeStyle,
    };
  }
  return {
    holdDays: resolved.holdDays,
    holdLabel: resolved.shortLabel,
    techWeightPct: 35,
    fundWeightPct: 65,
    timeframe: resolved.timeframe,
    tradeStyle: resolved.tradeStyle,
  };
}

/**
 * Normalizes the regular (technical) engine output onto a 0–100 bullish-strength scale
 * so it can be transparently blended with the 0–100 fundamental score.
 */
export function computeTechnicalScore100(ev: EvaluationResult): number {
  const confAdj = (ev.confidence - 50) * 0.24;
  const htfAdj = ev.htfAligned ? 4 : -2;
  const confBonus = ev.entryConfluence ? 4 : 0;
  const winBonus = ev.backtest.winRate >= 55 ? 3 : ev.backtest.winRate < 40 && ev.backtest.tradesCount >= 5 ? -3 : 0;
  const warnPenalty = Math.min(6, ev.warnings.length * 1.4);

  if (ev.signal === 'STRONG BUY') {
    return Math.round(clamp(78 + confAdj + htfAdj + confBonus + winBonus - warnPenalty, 70, 98));
  }
  if (ev.signal === 'BUY / BULLISH BIAS') {
    return Math.round(clamp(64 + confAdj + htfAdj + confBonus + winBonus - warnPenalty, 56, 85));
  }
  if (ev.signal === 'STRONG SELL') {
    return Math.round(clamp(20 - confAdj - (ev.htfAligned ? 4 : 0) - confBonus, 4, 29));
  }
  if (ev.signal === 'SELL / BEARISH BIAS') {
    return Math.round(clamp(35 - confAdj - (ev.htfAligned ? 3 : 0), 18, 44));
  }

  const buyP = ev.probabilities?.buyProbability ?? 50;
  const sellP = ev.probabilities?.sellProbability ?? 50;
  const tilt = (buyP - sellP) * 0.12;
  return Math.round(clamp(50 + tilt + (ev.htfAligned && ev.score > 0 ? 3 : 0), 38, 59));
}

export function computeAlignmentLabel(
  technical: EvaluationResult,
  fundamental: FundamentalAnalysisResult
): CombinedAlignmentLabel {
  const isTechBull =
    technical.signal === 'STRONG BUY' || technical.signal === 'BUY / BULLISH BIAS';
  const isTechBear =
    technical.signal === 'STRONG SELL' || technical.signal === 'SELL / BEARISH BIAS';
  const isFundStrong = fundamental.totalScore >= 65;
  const isFundWeak = fundamental.totalScore < 50;

  if (isTechBull && isFundStrong) return 'ALIGNED BULLISH';
  if (isTechBear && isFundWeak) return 'ALIGNED BEARISH';
  if (isTechBull && isFundWeak) return 'DIVERGENT (TECH BULL / FUND WEAK)';
  if (!isTechBull && isFundStrong) return 'DIVERGENT (FUND STRONG / TECH WAIT)';
  return 'NEUTRAL';
}

export function computeCombinedVerdict(
  combinedScore: number,
  technical: EvaluationResult,
  fundamental: FundamentalAnalysisResult
): CombinedVerdictClass {
  const isTechBull =
    technical.signal === 'STRONG BUY' || technical.signal === 'BUY / BULLISH BIAS';
  const isTechBear =
    technical.signal === 'STRONG SELL' || technical.signal === 'SELL / BEARISH BIAS';

  if (combinedScore >= 76 && isTechBull && fundamental.totalScore >= 68) {
    return 'HIGH-CONVICTION BUY';
  }
  if (combinedScore >= 62 && (isTechBull || (fundamental.totalScore >= 72 && !isTechBear))) {
    return 'BULLISH ALIGNED';
  }
  if (
    combinedScore < 40 ||
    (isTechBear && fundamental.totalScore < 52) ||
    fundamental.explanation.verdictClass === 'AVOID'
  ) {
    return 'AVOID / HIGH RISK';
  }
  if (combinedScore < 50 || isTechBear || fundamental.totalScore < 48) {
    return 'BEARISH / WEAK';
  }
  return 'MIXED / SELECTIVE';
}

export function synthesizeCombinedAnalysis(
  technical: EvaluationResult,
  fundamental: FundamentalAnalysisResult,
  holdDays: number
): CombinedAnalysisResult {
  const horizon = getHorizonWeights(holdDays);
  const technicalScore100 = computeTechnicalScore100(technical);
  const fundamentalScore100 = fundamental.totalScore;
  const combinedScore = Math.round(
    (technicalScore100 * horizon.techWeightPct +
      fundamentalScore100 * horizon.fundWeightPct) /
      100
  );

  const alignmentLabel = computeAlignmentLabel(technical, fundamental);
  const combinedVerdict = computeCombinedVerdict(combinedScore, technical, fundamental);

  const symbol = technical.symbol;
  const name = fundamental.raw.name || technical.name || symbol;
  const sector = fundamental.raw.sector || technical.sector || 'Equities';
  const industry = fundamental.raw.industry || technical.industry || 'US Stocks';
  const price = technical.price || fundamental.raw.price || 0;

  let alignmentSummary = '';
  let actionablePlan = '';

  const execDesc = technical.orderExecution
    ? `${technical.orderExecution.instruction}${
        technical.takeProfit != null
          ? ` toward TP $${technical.takeProfit.toFixed(2)}`
          : ''
      }${
        technical.stopLoss != null
          ? ` with stop $${technical.stopLoss.toFixed(2)}`
          : ''
      }`
    : `${technical.signal} at $${price.toFixed(2)}`;

  switch (alignmentLabel) {
    case 'ALIGNED BULLISH':
      alignmentSummary = `For a ${horizon.holdLabel} hold (${horizon.techWeightPct}% technical / ${horizon.fundWeightPct}% fundamental weighting), ${symbol} shows dual alignment: ${technical.signal} (${technicalScore100}/100, ${technical.confidence}% conf) backed by ${fundamental.classification} fundamentals (${fundamentalScore100}/100, ${fundamental.explanation.verdictClass}).`;
      actionablePlan = `Favorable dual-engine setup. ${execDesc} (R:R ${
        technical.riskReward ? `${technical.riskReward.toFixed(2)}:1` : 'N/A'
      }).`;
      break;
    case 'ALIGNED BEARISH':
      alignmentSummary = `Dual bearish warning on ${symbol}: technical trend is ${technical.signal} (${technicalScore100}/100) while financial quality scores ${fundamentalScore100}/100 (${fundamental.classification}).`;
      actionablePlan = `Avoid long exposure for a ${horizon.holdLabel} hold. Existing longs face weak earnings/balance-sheet support alongside downward momentum (${technical.orderExecution?.instruction || technical.signal}).`;
      break;
    case 'DIVERGENT (TECH BULL / FUND WEAK)':
      alignmentSummary = `${symbol} displays a short-term bullish technical setup (${technical.signal}, ${technicalScore100}/100) against weaker fundamental quality (${fundamentalScore100}/100, ${fundamental.classification}).`;
      actionablePlan =
        horizon.holdDays <= 7
          ? `Short ${horizon.holdLabel} horizon leans technical (${horizon.techWeightPct}% weight): treat strictly as a tactical trade (${execDesc}) with disciplined stop adherence rather than a core fundamental hold.`
          : `For a ${horizon.holdLabel} hold (${horizon.fundWeightPct}% fundamental weight), weak financials raise fade/drawdown risk; keep sizing conservative or require strict stop protection.`;
      break;
    case 'DIVERGENT (FUND STRONG / TECH WAIT)':
      alignmentSummary = `${symbol} holds strong corporate fundamentals (${fundamentalScore100}/100, ${fundamental.classification}) while technical momentum for ${horizon.holdLabel} is currently ${technical.signal} (${technicalScore100}/100).`;
      actionablePlan =
        horizon.holdDays >= 21
          ? `Fundamental quality supports multi-week/month accumulation (${horizon.fundWeightPct}% fundamental weight). Consider staged limit entries near ${
              technical.entryZone
                ? `$${technical.entryZone.low.toFixed(2)}–$${technical.entryZone.high.toFixed(2)}`
                : 'support'
            } as technical momentum stabilizes.`
          : `Over a short ${horizon.holdLabel} window, wait for bullish technical confirmation before deploying full size (${technical.orderExecution?.instruction || 'WAIT'}).`;
      break;
    default:
      alignmentSummary = `${symbol} shows balanced/mixed signals for ${horizon.holdLabel}: technicals read ${technical.signal} (${technicalScore100}/100) and fundamentals score ${fundamentalScore100}/100 (${fundamental.classification}).`;
      actionablePlan = `Stay selective (${execDesc}). Look for stronger directional confirmation or improved valuation before increasing exposure.`;
      break;
  }

  return {
    symbol,
    name,
    sector,
    industry,
    price,
    holdDays: horizon.holdDays,
    holdLabel: horizon.holdLabel,
    techWeightPct: horizon.techWeightPct,
    fundWeightPct: horizon.fundWeightPct,
    technicalScore100,
    fundamentalScore100,
    combinedScore,
    combinedVerdict,
    alignmentLabel,
    alignmentSummary,
    actionablePlan,
    technical,
    fundamental,
  };
}

export function toCombinedScreenerRow(
  combined: CombinedAnalysisResult,
  signalChoice: string
): CombinedScreenerRow {
  const { technical: ev, fundamental: f } = combined;
  return {
    symbol: combined.symbol,
    name: combined.name,
    sector: combined.sector,
    industry: combined.industry,
    price: combined.price,
    marketCap: f.raw.marketCap,
    holdDays: combined.holdDays,
    holdLabel: combined.holdLabel,
    combinedScore: combined.combinedScore,
    combinedVerdict: combined.combinedVerdict,
    alignmentLabel: combined.alignmentLabel,
    technicalScore100: combined.technicalScore100,
    signal: ev.signal,
    tradeStyle: ev.tradeStyle,
    setupType: ev.setupType,
    confidence: ev.confidence,
    grade: ev.grade,
    winRate: ev.backtest.winRate,
    orderType: ev.orderExecution?.orderType,
    limitPrice: ev.orderExecution?.executionPrice ?? null,
    orderInstruction: ev.orderExecution?.instruction,
    tpPct: ev.tpPct,
    slPct: ev.slPct,
    riskReward: ev.riskReward,
    rankScore: computeScreenerRankScore(ev, signalChoice),
    fundamentalScore: f.totalScore,
    classification: f.classification,
    verdictClass: f.explanation.verdictClass,
    valuationScore: f.categories.valuation.score,
    profitabilityScore: f.categories.profitability.score,
    growthScore: f.categories.growth.score,
    financialHealthScore: f.categories.financialHealth.score,
    managementScore: f.categories.management.score,
    peRatio: f.raw.trailingPE,
    revenueGrowthYoYPct: f.raw.revenueGrowthYoYPct,
    roicPct: f.raw.roicPct,
    debtToEbitda: f.raw.debtToEbitda,
    mainReasons: [
      `${ev.signal} (${ev.confidence}% conf · ${ev.grade})`,
      ...f.rankingReasons.slice(0, 2),
    ],
  };
}

export function sortCombinedRows(
  rows: CombinedScreenerRow[],
  sortBy: CombinedSortBy
): CombinedScreenerRow[] {
  return [...rows].sort((a, b) => {
    switch (sortBy) {
      case 'fundamental_desc':
        if (b.fundamentalScore !== a.fundamentalScore) return b.fundamentalScore - a.fundamentalScore;
        return b.combinedScore - a.combinedScore;
      case 'technical_desc':
        if (b.technicalScore100 !== a.technicalScore100) return b.technicalScore100 - a.technicalScore100;
        return b.rankScore - a.rankScore;
      case 'growth_desc':
        if (b.growthScore !== a.growthScore) return b.growthScore - a.growthScore;
        return b.combinedScore - a.combinedScore;
      case 'valuation_desc':
        if (b.valuationScore !== a.valuationScore) return b.valuationScore - a.valuationScore;
        return b.combinedScore - a.combinedScore;
      case 'profitability_desc':
        if (b.profitabilityScore !== a.profitabilityScore) return b.profitabilityScore - a.profitabilityScore;
        return b.combinedScore - a.combinedScore;
      case 'combined_desc':
      default:
        if (b.combinedScore !== a.combinedScore) return b.combinedScore - a.combinedScore;
        if (b.fundamentalScore !== a.fundamentalScore) return b.fundamentalScore - a.fundamentalScore;
        return a.symbol.localeCompare(b.symbol);
    }
  });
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

export interface CombinedScreenerChunkResult {
  results: CombinedScreenerRow[];
  analyzed: number;
  total: number;
  hasMore: boolean;
  nextOffset: number;
  universeSource: string;
}

export async function runCombinedScreenerChunked(
  filters: CombinedScreenerFilters,
  onProgress?: (
    analyzed: number,
    total: number,
    matches: number,
    newRows: CombinedScreenerRow[],
    universeSource: string
  ) => void,
  abortSignal?: AbortSignal
): Promise<CombinedScreenerChunkResult> {
  const horizon = getHorizonWeights(filters.holdDays);
  const scope = filters.universeScope === 'benchmark' ? 'benchmark' : 'whole_market';

  const loaded =
    scope === 'benchmark'
      ? { stocks: US_MARKET_DIRECTORY, source: 'benchmark' as const }
      : await loadWholeUSStockUniverse().catch(() => ({
          stocks: US_MARKET_DIRECTORY,
          source: 'fallback' as const,
        }));

  const validTargetLimit =
    filters.orderTypeFilter === 'limit' &&
    typeof filters.limitPrice === 'number' &&
    Number.isFinite(filters.limitPrice) &&
    filters.limitPrice > 0
      ? filters.limitPrice
      : undefined;

  const priceLo = filters.priceFilterEnabled
    ? filters.minPrice
    : validTargetLimit
    ? validTargetLimit * 0.72
    : 0;
  const priceHi = filters.priceFilterEnabled
    ? filters.maxPrice
    : validTargetLimit
    ? validTargetLimit * 1.32
    : Infinity;

  const rawCandidates = getUniverseCandidates(
    ['stocks'],
    filters.sector || 'ALL',
    priceLo,
    priceHi,
    loaded.stocks,
    filters.minAvgVolume || 0,
    filters.targetProfitPct >= 15
  ).filter(isIncludedUniverseSymbol);

  const bySymbol = new Map<string, StockUniverseItem>();
  for (const item of rawCandidates) {
    const sym = item.Symbol.toUpperCase();
    if (!bySymbol.has(sym)) {
      bySymbol.set(sym, item);
    }
  }

  const orderedCandidates: StockUniverseItem[] = [];
  const addedSet = new Set<string>();
  const skipFastSet = new Set<string>();

  // Prioritize liquid bellwethers that match candidate criteria at the front so initial results stream immediately
  for (const sym of FUNDAMENTAL_BENCHMARK_SYMBOLS) {
    const item = bySymbol.get(sym);
    if (!item) continue;
    if (!approxMatchesDirectoryMarketCap(item.MarketCap, filters.marketCap)) continue;
    orderedCandidates.push(item);
    addedSet.add(sym);
  }

  for (const item of rawCandidates) {
    const sym = item.Symbol.toUpperCase();
    if (!approxMatchesDirectoryMarketCap(item.MarketCap, filters.marketCap)) continue;
    if (isKnownNonCorporateFund(item)) {
      skipFastSet.add(sym);
    }
    if (!addedSet.has(sym)) {
      orderedCandidates.push(item);
      addedSet.add(sym);
    }
  }

  const explicitMax =
    typeof filters.maxScan === 'number' && Number.isFinite(filters.maxScan) && filters.maxScan > 0
      ? Math.max(10, Math.round(filters.maxScan))
      : undefined;
  const selectedCandidates = explicitMax
    ? orderedCandidates.slice(0, explicitMax)
    : orderedCandidates;

  const total = selectedCandidates.length;
  const initialOffset = Math.min(total, Math.max(0, Math.floor(filters.startOffset || 0)));
  const chunkDeadline =
    typeof filters.chunkMs === 'number' && Number.isFinite(filters.chunkMs) && filters.chunkMs > 0
      ? Date.now() + filters.chunkMs
      : Infinity;

  let completed = initialOffset;
  const matchedRows: CombinedScreenerRow[] = [];

  if (onProgress) {
    onProgress(completed, total, 0, [], loaded.source);
  }

  const remaining = Math.max(0, total - initialOffset);
  if (remaining === 0) {
    return {
      results: [],
      analyzed: total,
      total,
      hasMore: false,
      nextOffset: total,
      universeSource: loaded.source,
    };
  }

  const benchmarkContext: MarketBenchmarkData = await fetchWithHardCap(
    fetchMarketBenchmarkData({ abortSignal, timeoutMs: 3200 }),
    3500,
    {}
  );

  const choiceConfig = SIGNAL_CHOICES_MAP[filters.signalChoice] || SIGNAL_CHOICES_MAP['2'];
  const wantedCalls: Set<SignalType> = choiceConfig.calls;
  const minAbsScore =
    filters.signalChoice === '1' || filters.signalChoice === '4' || filters.signalChoice === '7'
      ? 3
      : 1;
  const minBars = horizon.timeframe === '1d' ? 100 : 50;
  const barsPerDay =
    horizon.timeframe === '1d'
      ? 1
      : horizon.timeframe === '4h'
      ? 2
      : horizon.timeframe === '1h'
      ? 6.5
      : 26;

  const allowedVolSet =
    Array.isArray(filters.volatilityRatings) && filters.volatilityRatings.length > 0
      ? new Set(
          filters.volatilityRatings.map((v) => Math.max(1, Math.min(10, Math.round(v))))
        )
      : undefined;

  const fundFilterSpec: FundamentalScreenerFilters = {
    qualityFilter: filters.qualityFilter,
    marketCap: filters.marketCap,
    industry: filters.sector || 'ALL',
    country: 'ALL',
    minScore: filters.minFundamentalScore,
    maxScore: filters.maxFundamentalScore,
    minRevenueGrowthPct: filters.minRevenueGrowthPct,
    minEpsGrowthPct: null,
    maxPE: filters.maxPE,
    maxForwardPE: null,
    maxPEG: null,
    minROIC: filters.minROIC,
    maxDebtToEbitda: filters.maxDebtToEbitda,
    sortBy: 'score_desc',
    universeScope: filters.universeScope,
  };

  let nextIndex = initialOffset;
  const CONCURRENCY = Math.min(28, Math.max(1, remaining));
  let pendingBatchRows: CombinedScreenerRow[] = [];
  let lastEmitAt = Date.now();

  const flushProgress = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (force || pendingBatchRows.length >= 3 || now - lastEmitAt >= 180) {
      const batch = pendingBatchRows;
      pendingBatchRows = [];
      lastEmitAt = now;
      onProgress(Math.min(completed, total), total, matchedRows.length, batch, loaded.source);
    }
  };

  const evaluateCandidate = async (
    item: StockUniverseItem
  ): Promise<{ row: CombinedScreenerRow | null; wasSync: boolean }> => {
    const sym = item.Symbol.toUpperCase();
    if (skipFastSet.has(sym)) {
      return { row: null, wasSync: true };
    }

    try {
      // Stage 1: Regular Technical Evaluation
      const peekCandles = peekMarketCandlesCache(sym, 'stocks', horizon.timeframe, minBars, {});
      let wasSync = peekCandles !== 'miss';
      const candles = peekCandles !== 'miss'
        ? peekCandles
        : await fetchWithHardCap(
            getMarketCandlesStrict(sym, 'stocks', horizon.timeframe, minBars, abortSignal, 3000, {}),
            3400,
            null
          );

      if (!candles || candles.length < minBars) return { row: null, wasSync };

      const lastClose = candles[candles.length - 1].close;
      if (filters.priceFilterEnabled && (lastClose < filters.minPrice || lastClose > filters.maxPrice)) {
        return { row: null, wasSync };
      }

      if (filters.minAvgVolume > 0) {
        const volLookback = Math.min(20, candles.length);
        let volSum = 0;
        for (let k = candles.length - volLookback; k < candles.length; k++) {
          volSum += candles[k].volume;
        }
        const avgDailyVol = (volSum / volLookback) * barsPerDay;
        if (avgDailyVol < filters.minAvgVolume) {
          return { row: null, wasSync };
        }
      }

      const ev = evaluateForScreener(
        candles,
        sym,
        'stocks',
        horizon.timeframe,
        horizon.tradeStyle,
        {
          wantedCalls,
          minConfidence: 0,
          minWinRate: 0,
          minAbsScore,
          precisionMode: 'standard',
          targetProfitPct: filters.targetProfitPct || 0,
          maxRiskPct: 0,
        },
        undefined,
        {
          benchmarkContext,
          holdDays: horizon.holdDays,
        }
      );

      if (!ev || !wantedCalls.has(ev.signal)) {
        return { row: null, wasSync };
      }

      if (
        !passesPrecisionFilter(ev, {
          minConfidence: 0,
          minWinRate: 0,
          minAbsScore,
          precisionMode: 'standard',
          targetProfitPct: filters.targetProfitPct || 0,
          maxRiskPct: 0,
        })
      ) {
        return { row: null, wasSync };
      }

      const volRating = ev.volatilityRating ?? 5;
      if (
        !matchesVolatilityFilter(
          volRating,
          { volatilityRatings: filters.volatilityRatings },
          allowedVolSet
        )
      ) {
        return { row: null, wasSync };
      }

      const orderMatch = evaluateScreenerOrderMatch(ev, filters.orderTypeFilter, validTargetLimit);
      if (!orderMatch.matched) {
        return { row: null, wasSync };
      }

      if (item.Name) ev.name = item.Name;
      if (item.Sector) ev.sector = item.Sector;
      if (item.Industry) ev.industry = item.Industry;

      // Stage 2: Fundamental Financial Statement Evaluation
      const peekFund = peekFundamentalCache(sym);
      if (peekFund === 'miss') wasSync = false;
      const rawFund =
        peekFund !== 'miss'
          ? peekFund
          : await fetchWithHardCap(
              fetchFundamentalData(sym, { includeSecEdgar: false, signal: abortSignal }),
              5500,
              null
            );

      if (!rawFund || rawFund.price === null) {
        return { row: null, wasSync };
      }

      const fundEval = analyzeFundamentals(rawFund, []);
      if (!passesFundamentalFilters(fundEval, fundFilterSpec)) {
        return { row: null, wasSync };
      }

      const combined = synthesizeCombinedAnalysis(ev, fundEval, horizon.holdDays);
      return {
        row: toCombinedScreenerRow(combined, filters.signalChoice),
        wasSync,
      };
    } catch {
      return { row: null, wasSync: false };
    }
  };

  const workers = Array.from({ length: CONCURRENCY }, async () => {
    let cpuBurstStart = Date.now();
    while (!abortSignal?.aborted) {
      if (completed > initialOffset && Date.now() >= chunkDeadline) break;
      const idx = nextIndex++;
      if (idx >= selectedCandidates.length) break;

      const { row, wasSync } = await evaluateCandidate(selectedCandidates[idx]);
      completed++;
      if (row) {
        matchedRows.push(row);
        pendingBatchRows.push(row);
      }

      if (pendingBatchRows.length >= 3 || completed % 32 === 0 || Date.now() - lastEmitAt >= 180) {
        flushProgress(false);
      }

      if (!wasSync) {
        cpuBurstStart = Date.now();
      } else if (Date.now() - cpuBurstStart >= 12) {
        await new Promise<void>((r) => setImmediate(r));
        cpuBurstStart = Date.now();
      }
    }
  });

  await Promise.all(workers);
  flushProgress(true);

  const analyzed = Math.min(total, completed);
  const hasMore = !abortSignal?.aborted && analyzed < total;

  return {
    results: sortCombinedRows(matchedRows, filters.sortBy),
    analyzed,
    total,
    hasMore,
    nextOffset: analyzed,
    universeSource: loaded.source,
  };
}
