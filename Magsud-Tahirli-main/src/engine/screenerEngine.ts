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
import { getMarketCandlesStrict, peekMarketCandlesCache } from './dataFetcher';
import { evaluateForScreener } from './indicators';
import {
  evaluateSniperChecklist,
  passesPrecisionFilter,
  SniperChecklistOptions,
} from './precisionFilter';
import { evaluateScreenerOrderMatch, ScreenerOrderMatchResult } from './orderExecution';
import { assertNoFuture, computeForwardOutcome, sliceCandlesAsOf } from './timeTravel';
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
  market: MarketType,
  nowMs: number = Date.now()
): number {
  const safeHold = Number.isFinite(holdDays) ? Math.max(0, Math.round(holdDays)) : 14;
  if (safeHold > 90) return 0;

  if (timeframe === '15m') {
    if (safeHold === 0) {
      if (market === 'stocks') {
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
      return 96;
    }
    const tradingDays = market === 'crypto' ? safeHold : safeHold <= 3 ? safeHold : Math.ceil((safeHold * 5) / 7);
    const bpd = market === 'stocks' ? 26 : 96;
    return tradingDays * bpd;
  }

  if (timeframe === '1h') {
    const tradingDays = market === 'crypto' ? safeHold : safeHold <= 3 ? safeHold : Math.ceil((safeHold * 5) / 7);
    const bpd = market === 'stocks' ? 7 : market === 'forex' ? 23 : 24;
    return tradingDays * bpd;
  }

  if (timeframe === '4h') {
    const tradingDays = market === 'crypto' ? safeHold : safeHold <= 3 ? safeHold : Math.ceil((safeHold * 5) / 7);
    const bpd = market === 'stocks' ? 2 : 6;
    return tradingDays * bpd;
  }

  if (timeframe === '1d') {
    const tradingDays = market === 'crypto' ? safeHold : safeHold <= 3 ? safeHold : Math.ceil((safeHold * 5) / 7);
    return tradingDays;
  }

  return 0;
}

export function computeScreenerRankScore(ev: EvaluationResult, signalChoice: string): number {
  const isNeutral = signalChoice === '5';
  const isBull = ev.score > 0;
  const isBear = ev.score < 0;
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

  let alphaQualityAdj = 0;
  if (isBull) {
    if (volRating <= 5) alphaQualityAdj += 7;
    else if (volRating >= 8) alphaQualityAdj -= 7;
    if (emaSlow !== undefined) {
      if (dist200Atr >= -0.8 && dist200Atr <= 2.9) alphaQualityAdj += 7;
      else if (dist200Atr > 3.8) alphaQualityAdj -= 6;
    }
    if (diSpread >= 10) alphaQualityAdj += 5;
  } else if (isBear) {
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
    ? (ev.probabilities.expectedMovePct ?? 0) * 1.15 +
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
  const penalty = ev.warnings.length * 2.5 + slRiskPenalty;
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
      frameworkBonus -
      penalty
    ).toFixed(2)
  );
}

export function buildScreenerRow(
  ev: EvaluationResult,
  meta?: { Name?: string; Sector?: string; Industry?: string },
  signalChoice: string = '6',
  checklistOptions?: SniperChecklistOptions,
  orderMatch?: ScreenerOrderMatchResult,
  backtestMeta?: { asOfMs?: number | null; forwardOutcome?: ForwardOutcomeReport | null }
): ScreenerRow {
  const sniper = evaluateSniperChecklist(ev, checklistOptions);
  const exec = ev.orderExecution;
  const orderType = orderMatch
    ? exec?.orderType === 'WAIT'
      ? 'WAIT'
      : orderMatch.resolvedInstruction.includes('Limit')
      ? 'LIMIT'
      : exec?.orderType ?? 'MARKET'
    : exec?.orderType;
  return {
    Ticker: ev.symbol,
    Name: meta?.Name || ev.name || ev.symbol,
    Sector: meta?.Sector || ev.sector || (ev.market === 'crypto' ? 'Crypto' : ev.market === 'forex' ? 'Forex' : 'Equities'),
    Industry: meta?.Industry || ev.industry || 'Market Asset',
    Market: ev.market.toUpperCase(),
    Timeframe: ev.timeframe,
    TradeStyle: ev.tradeStyle,
    Price: Number(ev.price.toFixed(4)),
    Signal: ev.signal,
    OrderType: orderType,
    LimitPrice: orderMatch ? orderMatch.resolvedLimitPrice : exec?.executionPrice ?? null,
    LimitDistancePct: orderMatch ? orderMatch.resolvedDistancePct : exec?.distancePct ?? null,
    OrderInstruction: orderMatch ? orderMatch.resolvedInstruction : exec?.instruction,
    OrderReason: exec?.reason,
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
    ActualHit: backtestMeta?.forwardOutcome ? backtestMeta.forwardOutcome.directionalHit : undefined,
    Confluence: ev.entryConfluence,
    SniperQualified: sniper.sniperQualified,
    WarningsCount: ev.warnings.length,
    RankScore: computeScreenerRankScore(ev, signalChoice),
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
    orderTypeFilter = 'all',
    limitPrice = null,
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
  const validTargetLimit =
    orderTypeFilter === 'limit' && typeof limitPrice === 'number' && Number.isFinite(limitPrice) && limitPrice > 0
      ? limitPrice
      : undefined;

  const priceLo = priceFilterEnabled ? minPrice : validTargetLimit ? validTargetLimit * 0.72 : 0;
  const priceHi = priceFilterEnabled ? maxPrice : validTargetLimit ? validTargetLimit * 1.32 : Infinity;

  const candidates: StockUniverseItem[] = getUniverseCandidates(
    markets,
    sector,
    priceLo,
    priceHi,
    liveStocks,
    minAvgVolume,
    targetProfitPct >= 15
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
  const minBars = timeframe === '1d' ? 100 : 50;
  const barsPerDay = timeframe === '1d' ? 1 : timeframe === '4h' ? 2 : timeframe === '1h' ? 6.5 : 26;
  const remainingCount = Math.max(0, total - initialOffset);

  if (remainingCount === 0) {
    if (onProgress) onProgress(total, total, 0, [], universeSource);
    return results;
  }

  // Fetch SPY & ^VIX benchmarks ONCE per screener run when scanning stocks (cached & reused for all symbols)
  const benchmarkContext: MarketBenchmarkData = markets.includes('stocks')
    ? await fetchWithHardCap(
        fetchMarketBenchmarkData({ asOfMs, abortSignal, timeoutMs: 3200 }),
        3500,
        {}
      )
    : {};

  // Optimal sliding worker pool: 64 concurrent TLS sockets avoids Yahoo 429 burst timeouts and delivers ~99% hit rate
  const CONCURRENCY = Math.min(64, Math.max(1, remainingCount));
  let nextIndex = initialOffset;
  let pendingBatchRows: ScreenerRow[] = [];
  let lastEmitAt = Date.now();

  const flushProgress = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (force || pendingBatchRows.length > 0 || now - lastEmitAt >= 150) {
      const batch = pendingBatchRows;
      pendingBatchRows = [];
      lastEmitAt = now;
      onProgress(Math.min(completed, total), total, results.length, batch, universeSource);
    }
  };

  const evaluateCandidate = async (
    item: StockUniverseItem
  ): Promise<{ row: ScreenerRow | null; wasSync: boolean }> => {
    try {
      const symbol = item.Symbol;
      let market: MarketType = 'stocks';
      if (item.Sector === 'Crypto' || symbol.endsWith('-USD')) market = 'crypto';
      else if (item.Sector === 'Forex' || symbol.endsWith('=X')) market = 'forex';

      const peeked = peekMarketCandlesCache(symbol, market, timeframe, minBars, { asOfMs });
      const wasSync = peeked !== 'miss';
      const fullCandles = wasSync
        ? peeked
        : await fetchWithHardCap(
            getMarketCandlesStrict(symbol, market, timeframe, minBars, abortSignal, 3000, { asOfMs }),
            3400,
            null
          );
      if (!fullCandles || fullCandles.length < minBars) return { row: null, wasSync };

      const candles = asOfMs != null ? sliceCandlesAsOf(fullCandles, asOfMs, timeframe, market) : fullCandles;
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

      const orderMatch = evaluateScreenerOrderMatch(ev, orderTypeFilter, validTargetLimit);
      if (!orderMatch.matched) {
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
          orderMatch,
          asOfMs != null ? { asOfMs, forwardOutcome } : undefined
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

      const { row, wasSync } = await evaluateCandidate(selectedCandidates[idx]);
      completed++;
      if (row) {
        results.push(row);
        pendingBatchRows.push(row);
      }

      if (pendingBatchRows.length >= 6 || completed % 64 === 0 || Date.now() - lastEmitAt >= 150) {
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
