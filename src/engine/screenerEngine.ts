import {
  MarketType,
  ScreenerFilterOptions,
  ScreenerRow,
  EvaluationResult,
  SignalType,
  ForwardOutcomeReport,
  Timeframe,
} from '../types/market';
import {
  getUniverseCandidates,
  loadWholeUSStockUniverse,
  StockUniverseItem,
} from './universe';
import {
  getMarketCandlesStrict,
  peekMarketCandlesCache,
  peekYahooSparkDecision,
  probeYahooSparkBatch,
} from './dataFetcher';
import { evaluateForScreener } from './indicators';
import {
  evaluateSniperChecklist,
  passesPrecisionFilter,
  SniperChecklistOptions,
} from './precisionFilter';
import {
  assertNoFuture,
  computeForwardOutcome,
  isStockRthMidSession,
  sliceCandlesAsOf,
  synthesizeIntradayDailyBar,
} from './timeTravel';
import { fetchMarketBenchmarkData, MarketBenchmarkData } from './marketContext';

export const SIGNAL_CHOICES_MAP: Record<string, { label: string; calls: Set<SignalType> }> = {
  '1': {
    label: 'STRONG BUY only',
    calls: new Set<SignalType>(['STRONG BUY']),
  },
  '2': {
    label: 'ANY BUY (strong + bullish)',
    calls: new Set<SignalType>(['STRONG BUY', 'BUY / BULLISH BIAS']),
  },
  '3': {
    label: 'ANY SELL (strong + bearish)',
    calls: new Set<SignalType>(['STRONG SELL', 'SELL / BEARISH BIAS']),
  },
  '4': {
    label: 'STRONG SELL only',
    calls: new Set<SignalType>(['STRONG SELL']),
  },
  '5': {
    label: 'NEUTRAL / WAIT',
    calls: new Set<SignalType>(['NEUTRAL / WAIT']),
  },
  '6': {
    label: 'ALL signals',
    calls: new Set<SignalType>([
      'STRONG BUY',
      'BUY / BULLISH BIAS',
      'NEUTRAL / WAIT',
      'SELL / BEARISH BIAS',
      'STRONG SELL',
    ]),
  },
  '7': {
    label: 'MAX STRENGTH (STRONG BUY / SELL)',
    calls: new Set<SignalType>(['STRONG BUY', 'STRONG SELL']),
  },
};

export interface ScreenerProgressMeta {
  analyzed: number;
  total: number;
  matches: number;
  newRows: ScreenerRow[];
  universeSource: string;
}

export function resolveForecastHorizonBars(
  timeframe: Timeframe,
  holdDays: number,
  _market: MarketType = 'stocks',
  nowMs: number = Date.now()
): number {
  const safeHold = Number.isFinite(holdDays) ? Math.max(0, Math.round(holdDays)) : 14;
  if (safeHold > 90) return 0;

  if (timeframe === '15m') {
    if (safeHold === 0) {
      const nyParts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date(nowMs));
      const map: Record<string, string> = {};
      for (const p of nyParts) {
        if (p.type !== 'literal') map[p.type] = p.value;
      }
      const day = map.weekday || '';
      const hour = Number(map.hour === '24' ? '0' : map.hour);
      const minute = Number(map.minute);
      const isWeekday = day !== 'Sat' && day !== 'Sun';
      const mins = hour * 60 + minute;
      if (isWeekday && mins >= 9 * 60 + 30 && mins < 16 * 60) {
        return Math.max(1, Math.ceil((16 * 60 - mins) / 15));
      }
      return 26;
    }
    const tradingDays = safeHold <= 3 ? safeHold : Math.ceil((safeHold * 5) / 7);
    return tradingDays * 26;
  }

  if (timeframe === '1h') {
    const tradingDays = safeHold <= 3 ? safeHold : Math.ceil((safeHold * 5) / 7);
    return tradingDays * 7;
  }

  if (timeframe === '4h') {
    const tradingDays = safeHold <= 3 ? safeHold : Math.ceil((safeHold * 5) / 7);
    return tradingDays * 2;
  }

  if (timeframe === '1d') {
    return safeHold <= 3 ? safeHold : Math.ceil((safeHold * 5) / 7);
  }

  return 0;
}

export function computeScreenerRankScore(
  ev: EvaluationResult,
  signalChoice: string,
  targetProfitPct: number = 0
): number {
  const isNeutral = signalChoice === '5';
  const isBull = ev.score > 0;
  const isBear = ev.score < 0;
  const isBigMoveHunt = targetProfitPct > 0;
  const dirScore = isNeutral ? 0 : Math.abs(ev.score) * 10;
  const confPart = ev.confidence * 0.65;
  const mlProbPart = ev.probabilities
    ? Math.max(ev.probabilities.buyProbability, ev.probabilities.sellProbability) * 0.35
    : 0;
  const confluenceBonus = ev.entryConfluence ? 8 : ev.inFib || ev.inVa ? 3 : 0;
  const htfBonus = ev.htfAligned ? 7 : -6;
  const volBonus = ev.relVol >= 1.25 ? 5 : 0;

  // Empirically calibrated alpha factors (EMA200 headroom, volatility control, DI dominance)
  const lastRow = ev.indicators[ev.indicators.length - 1];
  const atr = ev.atr || 1;
  const emaSlow = lastRow?.emaSlow;
  const dist200Atr = emaSlow && atr > 0 ? (ev.price - emaSlow) / atr : 0;
  const diSpread = (lastRow?.diPlus ?? 20) - (lastRow?.diMinus ?? 20);
  const volRating = ev.volatilityRating ?? 5;
  const hasCatalyst = Boolean(ev.bbSqueeze || ev.relVol >= 1.25 || lastRow?.brkUp || lastRow?.brkDn);

  let alphaQualityAdj = 0;
  if (isBull) {
    if (isBigMoveHunt) {
      if (volRating >= 7) alphaQualityAdj += 6;
      else if (volRating <= 4) alphaQualityAdj -= 4;
      if (hasCatalyst) alphaQualityAdj += 5;
    } else {
      if (volRating <= 5) alphaQualityAdj += 7;
      else if (volRating >= 8) alphaQualityAdj -= hasCatalyst && ev.htfAligned ? 2 : 7;
    }
    if (emaSlow !== undefined) {
      if (dist200Atr >= -0.8 && dist200Atr <= 2.9) alphaQualityAdj += 7;
      else if (dist200Atr > 3.8) alphaQualityAdj -= 6;
    }
    if (diSpread >= 10) alphaQualityAdj += 5;
  } else if (isBear) {
    if (isBigMoveHunt && volRating >= 7) alphaQualityAdj += 5;
    if (emaSlow !== undefined) {
      if (dist200Atr >= -2.7 && dist200Atr <= 0.3) alphaQualityAdj += 6;
      else if (dist200Atr < -3.4) alphaQualityAdj -= 5;
    }
    if (diSpread <= -10) alphaQualityAdj += 5;
  }

  const lastVolMa = lastRow?.volMa ?? 0;
  const dollarVol = ev.price * lastVolMa;
  const liquidityAdj =
    ev.market === 'stocks' && lastVolMa > 0
      ? dollarVol >= 10_000_000
        ? 8
        : dollarVol >= 1_000_000
        ? 4
        : dollarVol < 250_000
        ? -14
        : 0
      : 0;
  const entryQualBonus = ev.falseSignalReport ? (ev.falseSignalReport.entryQualityScore - 70) * 0.25 : 0;
  const calibratedEdgeBonus = ev.probabilities
    ? (ev.probabilities.expectedMovePct ?? 0) * (isBigMoveHunt ? 1.8 : 1.15) +
      (isBigMoveHunt ? (ev.probabilities.potentialMaxMovePct ?? 0) * 0.55 : 0) +
      ((ev.probabilities.probabilityOfTargetPct ?? 50) - 50) * 0.28 -
      (ev.probabilities.predictionMaePct ?? 0) * 1.25
    : 0;
  const slRiskPenalty =
    ev.slPct !== null && Number.isFinite(ev.slPct) && ev.slPct > 6
      ? Math.min(18, (ev.slPct - 6) * 1.5)
      : 0;
  const frameworkBonus = ev.framework
    ? (isBull
        ? ev.framework.bullAlignedCount
        : isBear
        ? ev.framework.bearAlignedCount
        : 0) * 4
    : 0;

  // Empirical multi-suite ranking calibration: OOS ML reliability, institutional backtest quality,
  // ADX trend sweet-spot + HTF alignment, and whole-market illiquidity protection (<$500k dollar vol)
  const oosAccuracy = ev.mlMetrics?.oosAccuracy ?? 50;
  const bestMlProb = ev.probabilities
    ? Math.max(ev.probabilities.buyProbability, ev.probabilities.sellProbability)
    : 50;
  let accuracyCalAdj = Math.max(-12, Math.min(12, (oosAccuracy - 50) * 0.7));
  if (oosAccuracy < 48) {
    accuracyCalAdj -= Math.max(0, bestMlProb - 50) * 0.25;
  }

  if (ev.backtest && ev.backtest.tradesCount >= 5) {
    if (ev.backtest.profitFactor >= 1.35 && (ev.backtest.expectancyPct ?? 0) > 0) {
      accuracyCalAdj += 7;
    } else if (ev.backtest.profitFactor < 0.75 && (ev.backtest.expectancyPct ?? 0) < -0.5) {
      accuracyCalAdj -= 10;
    }
  }

  accuracyCalAdj += ev.htfAligned ? 3 : -8;
  if (ev.adx >= 18 && ev.adx <= 28) {
    accuracyCalAdj += 7;
  } else if (ev.adx > 28 && (isBear || ev.tradeStyle === 'daytrade')) {
    accuracyCalAdj -= 7;
  }

  const barsPerDay =
    ev.timeframe === '1d' ? 1 : ev.timeframe === '4h' ? 2 : ev.timeframe === '1h' ? 6.5 : 26;
  const avgDailyDollarVol = dollarVol * barsPerDay;
  if (ev.market === 'stocks' && lastVolMa > 0 && avgDailyDollarVol < 500_000) {
    accuracyCalAdj -= 18;
  }

  const penalty = Math.min(8, ev.warnings.length * 1.25) + slRiskPenalty;
  return Number(
    (
      dirScore +
      confPart +
      mlProbPart +
      confluenceBonus +
      htfBonus +
      volBonus +
      alphaQualityAdj +
      liquidityAdj +
      entryQualBonus +
      calibratedEdgeBonus +
      frameworkBonus +
      accuracyCalAdj -
      penalty
    ).toFixed(2)
  );
}

export function buildScreenerRow(
  ev: EvaluationResult,
  meta?: { Name?: string; Sector?: string; Industry?: string },
  signalChoice: string = '6',
  checklistOptions?: SniperChecklistOptions,
  backtestMeta?: { asOfMs?: number | null; forwardOutcome?: ForwardOutcomeReport | null },
  targetProfitPct: number = 0
): ScreenerRow {
  const sniper = evaluateSniperChecklist(ev, checklistOptions);
  return {
    Ticker: ev.symbol,
    Name: meta?.Name || ev.name || ev.symbol,
    Sector: meta?.Sector || ev.sector || 'Equities',
    Industry: meta?.Industry || ev.industry || 'Market Asset',
    Market: ev.market.toUpperCase(),
    Timeframe: ev.timeframe,
    TradeStyle: ev.tradeStyle,
    Price: Number(ev.price.toFixed(4)),
    Signal: ev.signal,
    Score: ev.score,
    Confidence: ev.confidence,
    Grade: ev.grade,
    Regime: ev.regime,
    DetailedRegime: ev.detailedRegime,
    SetupType: ev.setupType,
    HTFAligned: ev.htfAligned,
    ADX: ev.adx,
    RSI: Number(ev.rsi.toFixed(1)),
    RelVol: ev.relVol,
    BBSqueeze: ev.bbSqueeze,
    BuyProb: ev.probabilities?.buyProbability,
    SellProb: ev.probabilities?.sellProbability,
    NoTradeProb: ev.probabilities?.noTradeProbability,
    PredictedDirection: ev.probabilities?.predictedDirection,
    ExpectedMovePct: ev.probabilities?.expectedMovePct,
    ProjectedPricePct: ev.probabilities?.projectedPricePct ?? null,
    PotentialMaxMovePct: ev.probabilities?.potentialMaxMovePct ?? undefined,
    MLAccuracy: ev.mlMetrics?.oosAccuracy,
    ExpectancyPct: ev.backtest.expectancyPct,
    SharpeRatio: ev.backtest.sharpeRatio,
    EntryLow: ev.entryZone ? Number(ev.entryZone.low.toFixed(4)) : null,
    EntryHigh: ev.entryZone ? Number(ev.entryZone.high.toFixed(4)) : null,
    TP: ev.takeProfit !== null ? Number(ev.takeProfit.toFixed(4)) : null,
    TP2: ev.takeProfit2 !== null ? Number(ev.takeProfit2.toFixed(4)) : null,
    TPPct: ev.tpPct,
    TP2Pct: ev.tp2Pct,
    SL: ev.stopLoss !== null ? Number(ev.stopLoss.toFixed(4)) : null,
    SLPct: ev.slPct,
    RiskReward: ev.riskReward,
    EstHigh: Number(ev.estHigh.toFixed(4)),
    WinRate: ev.backtest.winRate,
    BacktestTrades: ev.backtest.tradesCount,
    ProfitFactor: ev.backtest.profitFactor,
    VolatilityRating: ev.volatilityRating,
    AsOfTime: backtestMeta?.asOfMs ?? undefined,
    ActualReturnPct: backtestMeta?.forwardOutcome ? backtestMeta.forwardOutcome.returnPct : undefined,
    ActualPeakPct: backtestMeta?.forwardOutcome ? backtestMeta.forwardOutcome.maxGainPct : undefined,
    ActualPeakPrice: backtestMeta?.forwardOutcome
      ? backtestMeta.forwardOutcome.signalDirection === 'SELL'
        ? backtestMeta.forwardOutcome.minLow
        : backtestMeta.forwardOutcome.maxHigh
      : undefined,
    ActualHit: backtestMeta?.forwardOutcome ? backtestMeta.forwardOutcome.directionalHit : undefined,
    Confluence: ev.entryConfluence,
    SniperQualified: sniper.sniperQualified,
    WarningsCount: ev.warnings.length,
    RankScore: computeScreenerRankScore(ev, signalChoice, targetProfitPct),
    Reasons: ev.reasons.join('; '),
  };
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

export function matchesVolatilityFilter(
  volRating: number,
  options: Pick<ScreenerFilterOptions, 'volatilityRatings' | 'minVolatility' | 'maxVolatility'>,
  ratingSet?: Set<number>
): boolean {
  const normalizedRating = Math.max(1, Math.min(10, Math.round(volRating)));
  if (ratingSet && ratingSet.size > 0) {
    return ratingSet.has(normalizedRating);
  }
  if (Array.isArray(options.volatilityRatings) && options.volatilityRatings.length > 0) {
    return options.volatilityRatings.includes(normalizedRating);
  }
  if (typeof options.minVolatility === 'number' && Number.isFinite(options.minVolatility) && normalizedRating < options.minVolatility) {
    return false;
  }
  if (typeof options.maxVolatility === 'number' && Number.isFinite(options.maxVolatility) && normalizedRating > options.maxVolatility) {
    return false;
  }
  return true;
}

export async function runMarketScreener(
  options: ScreenerFilterOptions,
  onProgress?: (
    analyzed: number,
    total: number,
    matches: number,
    newRows?: ScreenerRow[],
    universeSource?: string
  ) => void,
  abortSignal?: AbortSignal
): Promise<ScreenerRow[]> {
  const {
    markets = ['stocks'],
    timeframe = '1d',
    holdDays = 14,
    tradeStyle = timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '30m' || timeframe === '1h'
      ? 'daytrade'
      : 'swing',
    asOfMs = null,
    priceFilterEnabled,
    minPrice,
    maxPrice,
    sector = 'ALL',
    signalChoice = '7',
    minAvgVolume = 0,
    minConfidence = 0,
    minWinRate = 0,
    targetProfitPct = 0,
    maxRiskPct = 0,
    volatilityRatings,
    minVolatility,
    maxVolatility,
    maxAnalyze,
    startOffset = 0,
    chunkMs,
  } = options;
  const chunkDeadline =
    typeof chunkMs === 'number' && Number.isFinite(chunkMs) && chunkMs > 0
      ? Date.now() + chunkMs
      : Infinity;

  if (asOfMs != null && asOfMs > Date.now()) {
    throw new Error('Backtest as-of time cannot be in the future');
  }

  const allowedVolSet =
    Array.isArray(volatilityRatings) && volatilityRatings.length > 0
      ? new Set(volatilityRatings.map((v) => Math.max(1, Math.min(10, Math.round(v)))))
      : undefined;

  // 1. Load ENTIRE US stock market universe (~10,000–16,000+ tickers across exchanges & SEC)
  let liveStocks: StockUniverseItem[] | undefined;
  let universeSource = 'fallback';
  if (markets.includes('stocks')) {
    const loaded = await loadWholeUSStockUniverse();
    liveStocks = loaded.stocks;
    universeSource = loaded.source;
  }

  // 2. Get filtered universe candidates matching sector/industry, pre-filtered price, and min volume
  const priceLo = priceFilterEnabled ? minPrice : 0;
  const priceHi = priceFilterEnabled ? maxPrice : Infinity;

  const isIntradayTf =
    timeframe === '1m' || timeframe === '5m' || timeframe === '15m' || timeframe === '30m';
  const highBetaThreshold = isIntradayTf ? 1.5 : timeframe === '1h' ? 3 : 6;
  const candidates: StockUniverseItem[] = getUniverseCandidates(
    markets,
    sector,
    priceLo,
    priceHi,
    liveStocks,
    minAvgVolume,
    targetProfitPct >= highBetaThreshold,
    false
  );

  const selectedCandidates = maxAnalyze ? candidates.slice(0, maxAnalyze) : candidates;
  const total = selectedCandidates.length;
  const initialOffset = Math.min(total, Math.max(0, Math.floor(startOffset || 0)));
  let completed = initialOffset;
  const results: ScreenerRow[] = [];

  if (onProgress) {
    onProgress(completed, total, 0, [], universeSource);
  }

  const choiceConfig = SIGNAL_CHOICES_MAP[signalChoice] || SIGNAL_CHOICES_MAP['2'];
  const wantedCalls = choiceConfig.calls;
  const minAbsScore =
    signalChoice === '1' || signalChoice === '4' || signalChoice === '7' ? 3 : 1;
  const minBars = timeframe === '1d' ? 40 : 35;
  const barsPerDay = timeframe === '1d' ? 1 : timeframe === '4h' ? 2 : timeframe === '1h' ? 6.5 : 26;
  const remainingCount = Math.max(0, total - initialOffset);

  if (remainingCount === 0) {
    if (onProgress) onProgress(total, total, 0, [], universeSource);
    return results;
  }

  // Launch SPY & ^VIX benchmarks in parallel with stock candle fetching so cold runs don't stall worker startup
  const benchmarkPromise: Promise<MarketBenchmarkData> = markets.includes('stocks')
    ? fetchWithHardCap(
        fetchMarketBenchmarkData({ asOfMs, abortSignal, timeoutMs: 2800 }),
        3100,
        {}
      )
    : Promise.resolve({});
  let benchmarkResolved: MarketBenchmarkData | null = markets.includes('stocks') ? null : {};

  // High-throughput sliding worker pool across query1/query2 hosts with non-blocking spark pre-probing
  const CONCURRENCY = Math.min(128, Math.max(1, remainingCount));
  const useSparkPreProbe = asOfMs == null && remainingCount >= 20;
  const SPARK_BLOCK_SIZE = 160;
  const blockProbeMap = new Map<number, Promise<void>>();
  const ensureBlockProbed = (blockIdx: number): Promise<void> => {
    if (!useSparkPreProbe) return Promise.resolve();
    const existing = blockProbeMap.get(blockIdx);
    if (existing) return existing;
    const bStart = initialOffset + blockIdx * SPARK_BLOCK_SIZE;
    if (bStart >= selectedCandidates.length) return Promise.resolve();
    const bEnd = Math.min(selectedCandidates.length, bStart + SPARK_BLOCK_SIZE);
    const probeSyms: string[] = [];
    for (let k = bStart; k < bEnd; k++) {
      const cand = selectedCandidates[k];
      if (!priceFilterEnabled && cand.Price !== undefined && cand.Price > 0) continue;
      if (peekMarketCandlesCache(cand.Symbol, 'stocks', timeframe, minBars, { asOfMs }) !== 'miss') {
        continue;
      }
      if (
        peekYahooSparkDecision(
          cand.Symbol,
          priceFilterEnabled ? { minPrice, maxPrice } : undefined
        ) !== 'unknown'
      ) {
        continue;
      }
      probeSyms.push(cand.Symbol);
    }
    const p =
      probeSyms.length > 0
        ? probeYahooSparkBatch(probeSyms, { externalSignal: abortSignal, timeoutMs: 1800 })
        : Promise.resolve();
    blockProbeMap.set(blockIdx, p);
    // Clean old block handles so memory stays O(1)
    if (blockIdx >= 3) blockProbeMap.delete(blockIdx - 3);
    return p;
  };

  let nextIndex = initialOffset;
  let pendingBatchRows: ScreenerRow[] = [];
  let lastEmitAt = Date.now();

  const flushProgress = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (force || pendingBatchRows.length > 0 || now - lastEmitAt >= 90) {
      const batch = pendingBatchRows;
      pendingBatchRows = [];
      lastEmitAt = now;
      onProgress(Math.min(completed, total), total, results.length, batch, universeSource);
    }
  };

  const evaluateCandidate = async (
    item: StockUniverseItem,
    candidateIndex: number
  ): Promise<{ row: ScreenerRow | null; wasSync: boolean }> => {
    try {
      const symbol = item.Symbol;
      const market: MarketType = 'stocks';

      const peeked = peekMarketCandlesCache(symbol, market, timeframe, minBars, { asOfMs });
      if (useSparkPreProbe && peeked === 'miss') {
        const blockIdx = Math.floor((candidateIndex - initialOffset) / SPARK_BLOCK_SIZE);
        const blockProbe = ensureBlockProbed(blockIdx);
        // Overlap-prefetch the next block in the background while workers analyze the current block
        if (initialOffset + (blockIdx + 1) * SPARK_BLOCK_SIZE < selectedCandidates.length) {
          void ensureBlockProbed(blockIdx + 1);
        }
        const alreadyKnownPrice = !priceFilterEnabled && item.Price !== undefined && item.Price > 0;
        if (!alreadyKnownPrice) {
          await blockProbe;
        }
        const sparkDecision = peekYahooSparkDecision(
          symbol,
          priceFilterEnabled ? { minPrice, maxPrice } : undefined
        );
        if (sparkDecision !== 'unknown') {
          return { row: null, wasSync: true };
        }
      }

      const wasSync = peeked !== 'miss';
      const fullCandles = wasSync
        ? peeked
        : await fetchWithHardCap(
            getMarketCandlesStrict(symbol, market, timeframe, minBars, abortSignal, 2200, { asOfMs }),
            2500,
            null
          );
      if (!fullCandles || fullCandles.length < minBars - 1) return { row: null, wasSync };

      let candles = asOfMs != null ? sliceCandlesAsOf(fullCandles, asOfMs, timeframe, market) : fullCandles;
      if (asOfMs != null && market === 'stocks' && timeframe === '1d' && isStockRthMidSession(asOfMs)) {
        const intradayPeek = peekMarketCandlesCache(symbol, market, '1h', 40, { asOfMs });
        const intradayBars =
          intradayPeek !== 'miss'
            ? intradayPeek
            : await fetchWithHardCap(
                getMarketCandlesStrict(symbol, market, '1h', 40, abortSignal, 2000, { asOfMs }),
                2300,
                null
              );
        if (intradayBars && intradayBars.length > 0) {
          const slicedIntraday = sliceCandlesAsOf(intradayBars, asOfMs, '1h', market);
          if (slicedIntraday.length > 0) {
            candles = synthesizeIntradayDailyBar(candles, slicedIntraday, asOfMs, market);
          }
        }
      }
      if (candles.length < minBars) return { row: null, wasSync };
      if (asOfMs != null) {
        assertNoFuture(candles, asOfMs);
      }

      // Fast pre-indicator price & volume guards (zero allocation)
      const lastClose = candles[candles.length - 1].close;
      if (priceFilterEnabled && (lastClose < minPrice || lastClose > maxPrice)) {
        return { row: null, wasSync };
      }

      if (minAvgVolume > 0 && market === 'stocks') {
        const volLookback = Math.min(20, candles.length);
        let volSum = 0;
        for (let k = candles.length - volLookback; k < candles.length; k++) {
          volSum += candles[k].volume;
        }
        const avgDailyVol = (volSum / volLookback) * barsPerDay;
        if (avgDailyVol < minAvgVolume) {
          return { row: null, wasSync };
        }
      }

      if (benchmarkResolved === null) {
        benchmarkResolved = await benchmarkPromise;
      }
      const benchmarkContext = benchmarkResolved;

      const ev: EvaluationResult | null = evaluateForScreener(
        candles,
        symbol,
        market,
        timeframe,
        tradeStyle,
        {
          wantedCalls,
          minConfidence,
          minWinRate,
          minAbsScore,
          precisionMode: 'standard',
          targetProfitPct,
          maxRiskPct,
        },
        asOfMs ?? undefined,
        {
          ...(market === 'stocks' ? { benchmarkContext } : {}),
          holdDays,
        }
      );
      if (!ev) return { row: null, wasSync };

      if (!wantedCalls.has(ev.signal)) {
        return { row: null, wasSync };
      }

      if (
        !passesPrecisionFilter(ev, {
          minConfidence,
          minWinRate,
          minAbsScore,
          precisionMode: 'standard',
          targetProfitPct,
          maxRiskPct,
        })
      ) {
        return { row: null, wasSync };
      }

      const volRating = ev.volatilityRating ?? 5;
      if (!matchesVolatilityFilter(volRating, { volatilityRatings, minVolatility, maxVolatility }, allowedVolSet)) {
        return { row: null, wasSync };
      }

      const forwardOutcome =
        asOfMs != null
          ? computeForwardOutcome(fullCandles, asOfMs, ev.price, holdDays, ev.signal, timeframe, market)
          : null;

      return {
        row: buildScreenerRow(
          ev,
          item,
          signalChoice,
          { minWinRate, minAbsScore },
          asOfMs != null ? { asOfMs, forwardOutcome } : undefined,
          targetProfitPct
        ),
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

      const { row, wasSync } = await evaluateCandidate(selectedCandidates[idx], idx);
      completed++;
      if (row) {
        results.push(row);
        pendingBatchRows.push(row);
      }

      if (pendingBatchRows.length >= 4 || completed % 24 === 0 || Date.now() - lastEmitAt >= 90) {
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

  // Sort by highest conviction composite RankScore descending, then Confidence, then Ticker
  results.sort((a, b) => {
    if (b.RankScore !== a.RankScore) return b.RankScore - a.RankScore;
    if (b.Confidence !== a.Confidence) return b.Confidence - a.Confidence;
    return a.Ticker.localeCompare(b.Ticker);
  });

  return results;
}
