import React, { useState, useEffect, useRef } from 'react';
import { MarketType, EvaluationResult, DeskSummary } from '../types/market';
import { formatPrice, evaluateMarketData } from '../engine/indicators';
import {
  evaluateSniperChecklist,
  resolveHoldingDuration,
  SNIPER_MIN_ADX,
  SNIPER_MIN_CONFIDENCE,
} from '../engine/precisionFilter';
import { computeProjectedMove } from '../engine/orderExecution';
import { getMarketCandlesWithMeta } from '../engine/dataFetcher';
import { fetchMarketBenchmarkData } from '../engine/marketContext';
import { normalizeSymbol, getAssetIndustry } from '../engine/universe';
import { safeReadJsonResponse } from '../engine/streamUtils';
import { CandleChart } from './CandleChart';
import {
  assertNoFuture,
  asOfPayload,
  computeForwardOutcome,
  formatAsOfTimestamp,
  getAsOfMs,
  sliceCandlesAsOf,
  sliceMtfBundleAsOf,
} from '../engine/timeTravel';
import { useTimeTravel } from './TimeTravelPanel';
import {
  TrendingUp,
  TrendingDown,
  Minus,
  Search,
  CheckCircle2,
  AlertTriangle,
  Layers,
  Compass,
  ArrowUpRight,
  ArrowDownRight,
  RefreshCw,
  ShieldAlert,
  Brain,
  Crosshair,
  Clock,
  Activity,
  Cpu,
  GitBranch,
  History,
} from 'lucide-react';

interface AnalyzerViewProps {
  initialSymbol?: string;
  initialMarket?: MarketType;
  initialHoldDays?: number;
  onUpdateTabMeta?: (title: string, symbol: string, market: MarketType, holdDays: number) => void;
}

const POPULAR_STOCK_TICKERS: string[] = ['AAPL', 'NVDA', 'TSLA', 'MSFT', 'AMZN', 'PLTR', 'AMD', 'SPY'];

const HOLD_DAY_PRESETS: { label: string; days: number }[] = [
  { label: 'Same Day', days: 0 },
  { label: '1 Day', days: 1 },
  { label: '3 Days', days: 3 },
  { label: '7 Days', days: 7 },
  { label: '14 Days', days: 14 },
  { label: '30 Days', days: 30 },
];

const ANALYSIS_CACHE_TTL_MS = 2 * 60 * 1000;
const clientAnalysisCache = new Map<string, { ts: number; data: EvaluationResult }>();

export const AnalyzerView: React.FC<AnalyzerViewProps> = ({
  initialSymbol = 'AAPL',
  initialHoldDays = 14,
  onUpdateTabMeta,
}) => {
  const market: MarketType = 'stocks';
  const [holdDaysInput, setHoldDaysInput] = useState<string>(String(initialHoldDays));
  const [inputSymbol, setInputSymbol] = useState(initialSymbol);
  const [currentSymbol, setCurrentSymbol] = useState(initialSymbol);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<EvaluationResult | null>(null);
  const [aiThesis, setAiThesis] = useState<DeskSummary | null>(null);
  const skipNextEffectRef = useRef(false);
  const analysisSeqRef = useRef(0);
  const analysisAbortRef = useRef<AbortController | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);

  const timeTravel = useTimeTravel();
  const activeAsOfMs = getAsOfMs(timeTravel);
  const activeAsOfTz = timeTravel.timezone;

  const parsedHoldDays =
    holdDaysInput.trim() === ''
      ? 14
      : Math.max(0, Math.min(365, parseInt(holdDaysInput, 10) || 0));
  const holdHorizon = resolveHoldingDuration(parsedHoldDays);

  const enrichWithAiThesis = async (
    ev: EvaluationResult,
    aiConfigured = false,
    reqAsOfMs: number | null = activeAsOfMs,
    reqAsOfTz: string = activeAsOfTz,
    reqSeq: number = analysisSeqRef.current
  ) => {
    if (reqSeq !== analysisSeqRef.current) return;
    aiAbortRef.current?.abort();
    setAiThesis(ev.deskSummary);
    if (!aiConfigured) return;
    const aiController = new AbortController();
    aiAbortRef.current = aiController;
    try {
      const res = await fetch('/api/ai-thesis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: aiController.signal,
        body: JSON.stringify({
          asOf: reqAsOfMs,
          asOfTimezone: reqAsOfTz,
          metrics: {
            symbol: ev.symbol,
            market: ev.market,
            holdHorizon: holdHorizon.label,
            tradeStyle: ev.tradeStyle,
            setupType: ev.setupType,
            price: ev.price,
            signal: ev.signal,
            score: ev.score,
            confidence: ev.confidence,
            grade: ev.grade,
            regime: ev.regime,
            adx: ev.adx,
            htfBias: ev.htfBias,
            rsi: Number(ev.rsi.toFixed(1)),
            vwap: ev.vwap,
            relVol: ev.relVol,
            divergence: ev.divergence,
            bbSqueeze: ev.bbSqueeze,
            entryConfluence: ev.entryConfluence,
            entryZone: ev.entryZone,
            projectedMove: computeProjectedMove({
              signal: ev.signal,
              tpPct: ev.tpPct,
              tp2Pct: ev.tp2Pct,
              expectedMovePct: ev.probabilities?.expectedMovePct,
            }),
            riskReward: ev.riskReward,
            volatilityRating: ev.volatilityRating ?? ev.regimeAnalysis?.volatilityRating,
            chartPatterns: ev.marketStructure?.chartPatterns,
            warnings: ev.warnings,
            reasons: ev.reasons,
          },
        }),
      });
      if (aiController.signal.aborted || reqSeq !== analysisSeqRef.current) return;
      if (res.ok) {
        const json = await safeReadJsonResponse<{ deskSummary?: DeskSummary }>(res);
        if (json?.deskSummary && !aiController.signal.aborted && reqSeq === analysisSeqRef.current) {
          setAiThesis(json.deskSummary);
        }
      }
    } catch {
      // Quant engine deskSummary stays active seamlessly (including AbortError)
    }
  };

  const fetchAnalysis = async (
    sym: string,
    mkt: MarketType,
    daysVal: number,
    bypassCache = false
  ) => {
    const reqSeq = ++analysisSeqRef.current;
    analysisAbortRef.current?.abort();
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    analysisAbortRef.current = controller;

    setError(null);
    const horizon = resolveHoldingDuration(daysVal);
    const normalized = normalizeSymbol(sym, 'stocks');
    const inferredMarket: MarketType = 'stocks';

    const ttPayload = asOfPayload(timeTravel);
    const asOfMs = ttPayload.asOf;
    const asOfTz = ttPayload.asOfTimezone;

    if (asOfMs != null && asOfMs > Date.now()) {
      setError('Backtest as-of date/time cannot be in the future. Pick a past time or reset to live.');
      setLoading(false);
      return;
    }

    const cacheKey = `${normalized}:${inferredMarket}:${horizon.timeframe}:${horizon.tradeStyle}:h${horizon.holdDays}:${asOfMs ?? 'live'}:${asOfTz}`;
    const cached = !bypassCache ? clientAnalysisCache.get(cacheKey) : undefined;
    if (cached && Date.now() - cached.ts < ANALYSIS_CACHE_TTL_MS) {
      setData(cached.data);
      setCurrentSymbol(normalized);
      setAiThesis(cached.data.deskSummary);
      setLoading(false);
      onUpdateTabMeta?.(`${normalized} · ${horizon.shortLabel}`, normalized, inferredMarket, horizon.holdDays);
      return;
    }

    setLoading(true);
    try {
      let evalResult: EvaluationResult | null = null;
      let aiConfigured = false;
      let serverError: string | null = null;
      try {
        const params = new URLSearchParams({
          symbol: normalized,
          market: inferredMarket,
          days: String(horizon.holdDays),
        });
        if (asOfMs != null) {
          params.set('asOf', String(asOfMs));
          params.set('asOfTimezone', asOfTz);
        }
        const url = `/api/analyze?${params.toString()}`;
        let res: Response | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            res = await fetch(url, { signal: controller.signal });
            if (res.ok || res.status < 500) break;
          } catch (attemptErr: any) {
            if (attemptErr?.name === 'AbortError' || controller.signal.aborted || attempt === 1) {
              throw attemptErr;
            }
          }
          await new Promise<void>((r) => setTimeout(r, 300));
          if (controller.signal.aborted || reqSeq !== analysisSeqRef.current) return;
        }
        if (controller.signal.aborted || reqSeq !== analysisSeqRef.current) return;
        if (res && res.ok) {
          const json = await safeReadJsonResponse<{ evaluation?: EvaluationResult; aiConfigured?: boolean }>(res);
          if (json?.evaluation) {
            evalResult = json.evaluation;
            aiConfigured = Boolean(json.aiConfigured);
          }
        } else if (res) {
          const errJson = await safeReadJsonResponse<{ error?: string }>(res).catch(() => null);
          if (errJson?.error) serverError = errJson.error;
        }
      } catch (fetchErr: any) {
        if (fetchErr?.name === 'AbortError' || controller.signal.aborted || reqSeq !== analysisSeqRef.current) {
          return;
        }
        // Fallback to client-side fetcher
      }

      if (controller.signal.aborted || reqSeq !== analysisSeqRef.current) return;

      if (!evalResult && !serverError) {
        const [{ candles: fullCandles, dataSource }, benchmarkContext] = await Promise.all([
          getMarketCandlesWithMeta(
            normalized,
            inferredMarket,
            horizon.timeframe,
            { asOfMs }
          ),
          inferredMarket === 'stocks'
            ? fetchMarketBenchmarkData({ asOfMs, abortSignal: controller.signal, timeoutMs: 2500 })
            : Promise.resolve(undefined),
        ]);
        if (controller.signal.aborted || reqSeq !== analysisSeqRef.current) return;
        const evalCandles =
          asOfMs != null
            ? sliceCandlesAsOf(fullCandles, asOfMs, horizon.timeframe, inferredMarket)
            : fullCandles;
        if (asOfMs != null) {
          assertNoFuture(evalCandles, asOfMs);
        }
        evalResult = evaluateMarketData(
          evalCandles,
          normalized,
          inferredMarket,
          horizon.timeframe,
          dataSource,
          horizon.tradeStyle,
          sliceMtfBundleAsOf({}, asOfMs ?? Date.now(), inferredMarket),
          asOfMs ?? undefined,
          {
            ...(inferredMarket === 'stocks' && benchmarkContext ? { benchmarkContext } : {}),
            holdDays: horizon.holdDays,
          }
        );
        if (evalResult && asOfMs != null) {
          evalResult.asOfTime = asOfMs;
          evalResult.asOfLabel = formatAsOfTimestamp(asOfMs, asOfTz);
          evalResult.forwardOutcome =
            dataSource === 'live'
              ? computeForwardOutcome(
                  fullCandles,
                  asOfMs,
                  evalResult.price,
                  horizon.holdDays,
                  evalResult.signal,
                  horizon.timeframe,
                  inferredMarket
                )
              : null;
        }
      }

      if (controller.signal.aborted || reqSeq !== analysisSeqRef.current) return;

      if (!evalResult) {
        setError(serverError || `Could not retrieve enough market data for ${normalized}.`);
      } else {
        clientAnalysisCache.set(cacheKey, { ts: Date.now(), data: evalResult });
        setData(evalResult);
        setCurrentSymbol(normalized);
        enrichWithAiThesis(evalResult, aiConfigured, asOfMs, asOfTz, reqSeq);
        onUpdateTabMeta?.(`${normalized} · ${horizon.shortLabel}`, normalized, 'stocks', horizon.holdDays);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted || reqSeq !== analysisSeqRef.current) {
        return;
      }
      setError(err?.message || 'Error evaluating ticker.');
    } finally {
      if (reqSeq === analysisSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (skipNextEffectRef.current) {
      skipNextEffectRef.current = false;
      return;
    }
    fetchAnalysis(currentSymbol || inputSymbol, market, parsedHoldDays);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market, parsedHoldDays, activeAsOfMs, activeAsOfTz]);

  useEffect(() => {
    return () => {
      analysisSeqRef.current += 1;
      analysisAbortRef.current?.abort();
      aiAbortRef.current?.abort();
    };
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputSymbol.trim()) return;
    fetchAnalysis(inputSymbol, market, parsedHoldDays, true);
  };

  const handleSelectQuick = (sym: string) => {
    setInputSymbol(sym);
    fetchAnalysis(sym, market, parsedHoldDays);
  };

  const getSignalBadge = (sig: string) => {
    if (sig === 'STRONG BUY') {
      return {
        label: 'STRONG BUY',
        bg: 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400',
        icon: TrendingUp,
      };
    }
    if (sig === 'BUY / BULLISH BIAS') {
      return {
        label: 'BUY / BULLISH BIAS',
        bg: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
        icon: TrendingUp,
      };
    }
    if (sig === 'STRONG SELL') {
      return {
        label: 'STRONG SELL',
        bg: 'bg-rose-500/20 border-rose-500/40 text-rose-400',
        icon: TrendingDown,
      };
    }
    if (sig === 'SELL / BEARISH BIAS') {
      return {
        label: 'SELL / BEARISH BIAS',
        bg: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
        icon: TrendingDown,
      };
    }
    return {
      label: 'NEUTRAL / WAIT',
      bg: 'bg-amber-500/10 border-amber-500/30 text-amber-300',
      icon: Minus,
    };
  };

  const badge = data ? getSignalBadge(data.signal) : null;
  const BadgeIcon = badge?.icon || Minus;
  const activeDesk = aiThesis || data?.deskSummary || null;
  const sniperChecklist = data ? evaluateSniperChecklist(data) : null;
  const projectedMove = data
    ? computeProjectedMove({
        signal: data.signal,
        tpPct: data.tpPct,
        tp2Pct: data.tp2Pct,
        expectedMovePct: data.probabilities?.expectedMovePct,
      })
    : null;

  return (
    <div className="w-full min-w-0 flex flex-col gap-5">
      {/* Search, Market & Holding Duration Bar */}
      <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3 min-w-0">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3 min-w-0">
          <form onSubmit={handleSearch} className="flex items-center gap-2 flex-1 min-w-0 lg:max-w-md">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Ticker symbol"
                value={inputSymbol}
                onChange={(e) => setInputSymbol(e.target.value.toUpperCase())}
                placeholder="US Stock Ticker (e.g. AAPL, NVDA, MSFT)"
                className="w-full h-9 pl-8 pr-3 bg-[#080b10] border border-white/[0.08] rounded-lg text-xs text-slate-100 placeholder-slate-500 font-mono focus:outline-none focus:border-cyan-400/50"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="h-9 px-4 bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-all active:scale-[0.99] disabled:opacity-50 cursor-pointer shrink-0"
            >
              {loading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : 'Analyze'}
            </button>
          </form>

          {/* Holding Duration (Days) */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-28" title="How many days you plan to hold your position">
              <Clock className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                inputMode="numeric"
                aria-label="Hold duration in days"
                value={holdDaysInput}
                onChange={(e) => setHoldDaysInput(e.target.value.replace(/[^\d]/g, ''))}
                placeholder="14"
                className="w-full h-9 pl-7 pr-9 bg-[#080b10] border border-white/[0.08] rounded-lg text-xs font-mono text-cyan-300 placeholder-slate-600 focus:outline-none focus:border-cyan-400/50 tabular-nums"
              />
              <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 text-[11px]">
                {parsedHoldDays === 1 ? 'day' : 'days'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#080b10] border border-white/[0.07] rounded-lg">
              {HOLD_DAY_PRESETS.map((preset) => {
                const active = parsedHoldDays === preset.days;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setHoldDaysInput(String(preset.days))}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Quick Picks */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
          <span className="text-slate-500 text-[11px] mr-1">Quick Tickers:</span>
          {POPULAR_STOCK_TICKERS.map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => handleSelectQuick(sym)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors cursor-pointer border ${
                currentSymbol === sym
                  ? 'bg-cyan-500/15 text-cyan-200 border-cyan-400/35 font-semibold'
                  : 'bg-[#080b10] border-white/[0.07] text-slate-400 hover:text-slate-200 hover:border-white/[0.15]'
              }`}
            >
              {sym}
            </button>
          ))}
        </div>
      </section>

      {error && (
        <div className="p-3.5 bg-rose-500/10 border border-rose-400/25 rounded-xl text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data && (
        <div className="p-12 flex flex-col items-center justify-center gap-3 bg-[#0d1118] border border-white/[0.08] rounded-xl text-slate-400">
          <RefreshCw className="w-5 h-5 text-cyan-400 animate-spin" />
          <span className="text-xs">
            Evaluating {inputSymbol} for {holdHorizon.label} across 7 quantitative pillars...
          </span>
        </div>
      )}

      {data && (
        <>
          {/* Main Hero Card: Signal, Confidence & Grade, Regime, Structural Trade Plan */}
          <section className="p-5 sm:p-6 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-5 min-w-0">
            {/* Top Tier: Ticker Title, Signal Classification, Price */}
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-4 border-b border-white/[0.06] min-w-0">
              <div className="flex flex-col gap-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-2xl font-bold text-white tracking-tight font-mono">{data.symbol}</h2>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono font-semibold border ${badge?.bg}`}
                  >
                    <BadgeIcon className="w-3.5 h-3.5" />
                    <span>{badge?.label}</span>
                  </span>
                  {data.orderExecution && (
                    <span
                      data-testid="analyzer-order-badge"
                      title={data.orderExecution.reason}
                      className={`px-2.5 py-1 rounded-md text-xs font-mono font-semibold border ${
                        data.orderExecution.orderType === 'MARKET'
                          ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                          : data.orderExecution.orderType === 'LIMIT'
                          ? 'bg-cyan-500/15 border-cyan-400/30 text-cyan-300'
                          : 'bg-white/[0.04] border-white/[0.08] text-slate-300'
                      }`}
                    >
                      {data.orderExecution.label}
                    </span>
                  )}
                </div>

                {/* Unboxed Static Metadata */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                  {data.name && <span className="text-slate-200 font-medium">{data.name}</span>}
                  {data.name && <span aria-hidden="true">·</span>}
                  <span>Hold: {holdHorizon.label}</span>
                  <span aria-hidden="true">·</span>
                  <span>{data.setupType}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {data.sector && data.industry
                      ? `${data.sector} · ${data.industry}`
                      : data.industry || getAssetIndustry(data.symbol, data.market)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className={data.dataSource === 'live' ? 'text-emerald-400' : 'text-amber-300'}>
                    {data.dataSource === 'live' ? 'Live Feed' : 'Offline Sim'}
                  </span>
                  {data.asOfTime && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        data-testid="analyzer-asof-badge"
                        className="text-amber-300 font-mono inline-flex items-center gap-1"
                      >
                        <History className="w-3 h-3" />
                        As Of {data.asOfLabel || `${timeTravel.date} ${timeTravel.time}`}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-baseline md:flex-col md:items-end gap-x-3 gap-y-1 shrink-0">
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl font-bold font-mono text-white tabular-nums">
                    {formatPrice(data.price)}
                  </span>
                  <span className="text-xs text-slate-400">
                    {data.asOfTime ? 'As-Of Close' : 'Last Close'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400">
                  {data.detailedRegime && <span className="text-slate-300">{data.detailedRegime}</span>}
                  {data.falseSignalReport && (
                    <span className={data.falseSignalReport.passed ? 'text-emerald-400' : 'text-rose-400'}>
                      · Entry: {data.falseSignalReport.entryTimingLabel}
                    </span>
                  )}
                  {data.entryConfluence && <span className="text-cyan-300 font-medium">· ★ Fib + VP Aligned</span>}
                  {data.bbSqueeze && <span className="text-purple-300">· BB Squeeze</span>}
                </div>
              </div>
            </div>

            {/* Calibrated Directional Probability Distribution Strip */}
            {data.probabilities && (
              <div className="p-3.5 bg-[#090d14] border border-white/[0.06] rounded-xl flex flex-col gap-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums">
                    <span className="text-emerald-400 font-semibold">
                      Buy {data.probabilities.buyProbability}%
                    </span>
                    <span className="text-rose-400 font-semibold">
                      Sell {data.probabilities.sellProbability}%
                    </span>
                    <span className="text-amber-300 font-semibold">
                      No Trade {data.probabilities.noTradeProbability}%
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-300 text-xs">
                    <span>
                      Prediction:{' '}
                      <strong
                        className={`font-mono ${
                          data.probabilities.predictedDirection === 'BUY'
                            ? 'text-emerald-400'
                            : data.probabilities.predictedDirection === 'SELL'
                            ? 'text-rose-400'
                            : 'text-amber-300'
                        }`}
                      >
                        {data.probabilities.predictedDirection}
                      </strong>
                    </span>
                    <span className="tabular-nums">
                      Net Expected Move:{' '}
                      <strong
                        className={`font-mono ${
                          data.probabilities.expectedMovePct > 0
                            ? data.probabilities.predictedDirection === 'SELL'
                              ? 'text-rose-300'
                              : 'text-cyan-300'
                            : 'text-slate-400'
                        }`}
                      >
                        {data.probabilities.expectedMovePct > 0
                          ? `${data.probabilities.predictedDirection === 'SELL' ? '-' : '+'}${data.probabilities.expectedMovePct}%`
                          : '0.00%'}
                      </strong>
                    </span>
                    <span className="font-mono tabular-nums text-slate-400">
                      Strength {data.probabilities.signalStrength}/100
                    </span>
                  </div>
                </div>
                <div className="w-full h-1.5 rounded-full overflow-hidden flex bg-white/[0.06]">
                  <div
                    className="bg-emerald-500/85 transition-all"
                    style={{ width: `${data.probabilities.buyProbability}%` }}
                    title={`BUY ${data.probabilities.buyProbability}%`}
                  />
                  <div
                    className="bg-amber-400/75 transition-all"
                    style={{ width: `${data.probabilities.noTradeProbability}%` }}
                    title={`NO TRADE ${data.probabilities.noTradeProbability}%`}
                  />
                  <div
                    className="bg-rose-500/85 transition-all"
                    style={{ width: `${data.probabilities.sellProbability}%` }}
                    title={`SELL ${data.probabilities.sellProbability}%`}
                  />
                </div>
              </div>
            )}

            {/* Second Tier: Unified Score & KPI Strip */}
            <div className="rounded-xl border border-white/[0.07] bg-[#090d14] overflow-hidden grid grid-cols-1 lg:grid-cols-[270px_1fr] divide-y lg:divide-y-0 lg:divide-x divide-white/[0.06] min-w-0">
              <div className="flex flex-col items-center justify-center p-4 min-w-0 gap-2.5">
                <div className="w-full flex items-center justify-between gap-2 text-xs text-slate-400">
                  <span className="whitespace-nowrap">
                    Score:{' '}
                    <strong
                      className={`text-base font-bold font-mono tabular-nums ${
                        data.score >= 3
                          ? 'text-emerald-400'
                          : data.score >= 1
                          ? 'text-emerald-300'
                          : data.score <= -3
                          ? 'text-rose-400'
                          : data.score <= -1
                          ? 'text-rose-300'
                          : 'text-amber-400'
                      }`}
                    >
                      {data.score > 0 ? `+${data.score}` : data.score}
                    </strong>
                  </span>
                  <span className="text-cyan-300 font-mono font-semibold whitespace-nowrap tabular-nums text-xs">
                    {data.confidence}% Conf · {data.grade}
                  </span>
                </div>

                <div className="w-full h-2 bg-white/[0.06] rounded-full overflow-hidden relative">
                  <div className="absolute left-1/2 top-0 bottom-0 w-0.5 bg-slate-500 z-10" />
                  {data.score >= 0 ? (
                    <div
                      className="absolute left-1/2 top-0 bottom-0 bg-gradient-to-r from-emerald-500 to-emerald-400"
                      style={{ width: `${Math.min(50, (data.score / 7) * 50)}%` }}
                    />
                  ) : (
                    <div
                      className="absolute right-1/2 top-0 bottom-0 bg-gradient-to-l from-rose-500 to-rose-400"
                      style={{ width: `${Math.min(50, (Math.abs(data.score) / 7) * 50)}%` }}
                    />
                  )}
                </div>

                <div className="w-full flex justify-between text-[11px] font-mono text-slate-400 gap-2">
                  <span className={`truncate ${data.regime === 'CHOPPY / RANGE' ? 'text-amber-400' : 'text-slate-300'}`}>
                    {data.detailedRegime || data.regime} (ADX {data.adx})
                  </span>
                  <span className={`shrink-0 ${data.htfAligned ? 'text-emerald-400' : 'text-rose-400'}`}>
                    HTF: {data.htfBias}
                  </span>
                </div>
              </div>

              {/* Structural Order, Entry Zone & Projected Move (%) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06] text-center min-w-0">
                <div
                  className="px-3 py-4 min-w-0 flex flex-col justify-between"
                  title={data.orderExecution?.reason || ''}
                >
                  <div className="text-[11px] text-slate-400 whitespace-nowrap">Order Type</div>
                  <div
                    className={`text-sm font-bold font-mono mt-1 whitespace-nowrap ${
                      data.orderExecution?.orderType === 'MARKET'
                        ? 'text-emerald-300'
                        : data.orderExecution?.orderType === 'LIMIT'
                        ? 'text-cyan-300'
                        : 'text-slate-300'
                    }`}
                  >
                    {data.orderExecution ? data.orderExecution.label : 'MARKET ORDER'}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono mt-1 truncate tabular-nums">
                    {data.orderExecution && data.orderExecution.executionPrice !== null
                      ? data.orderExecution.orderType === 'LIMIT'
                        ? `@ ${formatPrice(data.orderExecution.executionPrice)} (${
                            data.orderExecution.distancePct !== null && data.orderExecution.distancePct > 0 ? '+' : ''
                          }${data.orderExecution.distancePct ?? 0}%)`
                        : `@ ${formatPrice(data.orderExecution.executionPrice)} (Now)`
                      : 'Stand Aside'}
                  </div>
                </div>

                <div className="px-3 py-4 min-w-0 flex flex-col justify-between">
                  <div className="text-[11px] text-slate-400 whitespace-nowrap">Est. High</div>
                  <div className="text-sm font-bold font-mono text-cyan-300 mt-1 tabular-nums">
                    {formatPrice(data.estHigh)}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono mt-1 whitespace-nowrap tabular-nums">
                    RelVol {data.relVol}x
                  </div>
                </div>

                <div className="px-3 py-4 min-w-0 flex flex-col justify-between">
                  <div className="text-[11px] text-slate-400 whitespace-nowrap">Entry Zone</div>
                  <div className="text-sm font-bold font-mono text-slate-200 mt-1 tabular-nums">
                    {data.entryZone ? `${formatPrice(data.entryZone.low)}` : '-'}
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono mt-1 whitespace-nowrap tabular-nums">
                    {data.entryZone ? `to ${formatPrice(data.entryZone.high)}` : 'No Setup'}
                  </div>
                </div>

                <div
                  data-testid="projected-move-card"
                  className="px-3 py-4 min-w-0 flex flex-col justify-between"
                >
                  <div className="text-[11px] text-slate-400 whitespace-nowrap">
                    {projectedMove?.direction === 'FLAT'
                      ? 'Projected Move'
                      : `${projectedMove?.directionLabel || 'Projected Move'} (${holdHorizon.shortLabel})`}
                  </div>
                  <div
                    className={`text-base font-bold font-mono mt-1 tabular-nums ${
                      projectedMove?.direction === 'UP'
                        ? 'text-emerald-400'
                        : projectedMove?.direction === 'DOWN'
                        ? 'text-rose-400'
                        : 'text-amber-300'
                    }`}
                  >
                    {projectedMove ? projectedMove.headline : '0.0%'}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono mt-1 truncate tabular-nums">
                    {projectedMove ? projectedMove.subtext : 'No directional move'}
                  </div>
                </div>
              </div>
            </div>

            {/* Risk Warnings Strip */}
            {data.warnings.length > 0 && (
              <div className="px-3.5 py-2.5 bg-amber-500/[0.07] border border-amber-400/25 rounded-xl text-xs text-amber-200 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="flex items-center gap-1.5 font-semibold text-amber-300">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Risk Flags:
                </span>
                {data.warnings.map((w, idx) => (
                  <span key={idx}>• {w}</span>
                ))}
              </div>
            )}

            {/* AI Quant Desk Verdict */}
            {activeDesk && (
              <div className="rounded-xl border border-white/[0.06] bg-[#090d14] grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-white/[0.06] text-xs">
                <div className="p-4">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-cyan-300 mb-1.5">
                    <Brain className="w-3.5 h-3.5" />
                    <span>
                      AI Desk Verdict ({activeDesk.source === 'gemini-ai' ? 'Gemini + Quant' : 'Quant Engine'})
                    </span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">{activeDesk.verdict}</p>
                </div>
                <div className="p-4">
                  <div className="text-xs font-semibold text-emerald-400 mb-1.5">
                    Execution Plan
                  </div>
                  <p className="text-slate-300 leading-relaxed">{activeDesk.executionPlan}</p>
                </div>
                <div className="p-4">
                  <div className="text-xs font-semibold text-rose-400 mb-1.5">
                    Invalidation &amp; Risk
                  </div>
                  <p className="text-slate-300 leading-relaxed">{activeDesk.riskWarning}</p>
                </div>
              </div>
            )}

            {/* Backtest Forward Verification */}
            {data.forwardOutcome && (
              <div
                data-testid="forward-outcome-card"
                className="p-4 bg-amber-500/[0.05] border border-amber-400/25 rounded-xl flex flex-col gap-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-amber-300 font-semibold">
                    <History className="w-4 h-4 text-amber-400" />
                    <span>Actual Forward Outcome (Post As-Of Date — Hidden from AI)</span>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-md border text-[11px] font-mono font-semibold ${
                      data.forwardOutcome.directionalHit === true
                        ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                        : data.forwardOutcome.directionalHit === false
                        ? 'bg-rose-500/15 border-rose-400/30 text-rose-300'
                        : 'bg-white/[0.04] border-white/[0.08] text-slate-300'
                    }`}
                  >
                    {data.forwardOutcome.directionalHit === true
                      ? `SIGNAL HIT (${data.forwardOutcome.signalDirection})`
                      : data.forwardOutcome.directionalHit === false
                      ? `SIGNAL MISSED (${data.forwardOutcome.signalDirection})`
                      : 'NEUTRAL / WAIT WINDOW'}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06] rounded-lg border border-white/[0.06] bg-[#090d14] text-center">
                  <div className="p-3">
                    <div className="text-[11px] text-slate-400">
                      Actual Move{' '}
                      {data.forwardOutcome.holdDays === 0 && data.market === 'stocks' && (
                        <span className="text-[10px] text-cyan-400">(Open → Close)</span>
                      )}
                    </div>
                    <div
                      className={`text-sm font-bold font-mono tabular-nums mt-1 ${
                        data.forwardOutcome.returnPct > 0
                          ? 'text-emerald-400'
                          : data.forwardOutcome.returnPct < 0
                          ? 'text-rose-400'
                          : 'text-slate-300'
                      }`}
                    >
                      {data.forwardOutcome.returnPct > 0 ? '+' : ''}
                      {data.forwardOutcome.returnPct}%
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="text-[11px] text-slate-400">Window End Price</div>
                    <div className="text-sm font-bold font-mono text-slate-200 tabular-nums mt-1">
                      {formatPrice(data.forwardOutcome.endPrice)}
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="text-[11px] text-slate-400">Max Favorable</div>
                    <div className="text-sm font-bold font-mono text-emerald-300 tabular-nums mt-1">
                      {data.forwardOutcome.maxGainPct > 0 ? '+' : ''}
                      {data.forwardOutcome.maxGainPct}%
                    </div>
                  </div>
                  <div className="p-3">
                    <div className="text-[11px] text-slate-400">Max Adverse</div>
                    <div className="text-sm font-bold font-mono text-rose-300 tabular-nums mt-1">
                      {data.forwardOutcome.maxDrawdownPct > 0 ? '+' : ''}
                      {data.forwardOutcome.maxDrawdownPct}%
                    </div>
                  </div>
                </div>

                <div className="text-[11px] text-slate-400 flex flex-wrap justify-between gap-2 font-mono">
                  <span>
                    {data.forwardOutcome.holdDays === 0 && data.market === 'stocks'
                      ? `Market Open @ ${formatPrice(data.forwardOutcome.entryPrice)} → Close (pre-market excluded, ${data.forwardOutcome.barsTracked} RTH bar(s))`
                      : `Entry @ ${formatPrice(data.forwardOutcome.entryPrice)} → Tracked ${data.forwardOutcome.barsTracked} closed bar(s) over ${data.forwardOutcome.holdDays}d horizon`}
                  </span>
                  <span>Window ended {formatAsOfTimestamp(data.forwardOutcome.windowEndTime, activeAsOfTz)}</span>
                </div>
              </div>
            )}
          </section>

          {/* Candlestick & Indicator Chart */}
          <CandleChart
            data={data.indicators}
            fib={data.fib}
            vp={data.vp}
            entryZone={data.entryZone}
            height={310}
          />

          {/* Signal Reasons & Indicator Suite */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3">
              <div className="flex items-center justify-between pb-2.5 border-b border-white/[0.06]">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-cyan-400" />
                  <span>Multi-Pillar Signal Breakdown</span>
                </h3>
                <span className="text-xs font-mono text-slate-400 tabular-nums">{data.reasons.length} Factors</span>
              </div>

              <div className="flex flex-col gap-2 overflow-y-auto max-h-[280px] pr-1">
                {data.falseSignalReport && !data.falseSignalReport.passed && (
                  <div className="p-2.5 rounded-lg border bg-rose-500/10 border-rose-400/25 text-rose-200 text-xs">
                    <strong className="block text-rose-300 mb-0.5">False-Signal Gate Blocked Entry:</strong>
                    {data.falseSignalReport.rejectionReasons.join(' · ')}
                  </div>
                )}

                {data.probabilities &&
                  (data.probabilities.supportingEvidence.length > 0 ||
                    data.probabilities.conflictingEvidence.length > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div className="p-2.5 rounded-lg bg-emerald-500/[0.05] border border-emerald-400/20 text-emerald-200">
                        <span className="block text-[11px] text-emerald-400 font-semibold mb-1">
                          Supporting Evidence
                        </span>
                        <span className="text-slate-300 leading-relaxed">
                          {data.probabilities.supportingEvidence.length > 0
                            ? data.probabilities.supportingEvidence.slice(0, 3).join(' · ')
                            : 'None'}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-lg bg-rose-500/[0.05] border border-rose-400/20 text-rose-200">
                        <span className="block text-[11px] text-rose-400 font-semibold mb-1">
                          Conflicting Evidence
                        </span>
                        <span className="text-slate-300 leading-relaxed">
                          {data.probabilities.conflictingEvidence.length > 0
                            ? data.probabilities.conflictingEvidence.slice(0, 3).join(' · ')
                            : 'None'}
                        </span>
                      </div>
                    </div>
                  )}

                <div className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06] bg-[#090d14]">
                  {data.reasons.map((reason, idx) => {
                    const isPositive =
                      reason.includes('Bullish') ||
                      reason.includes('bullish') ||
                      reason.includes('Oversold bounce') ||
                      reason.includes('reclaimed') ||
                      reason.includes('accumulation') ||
                      reason.includes('Volume-backed') ||
                      reason.includes('Volume-confirmed') ||
                      reason.includes('Hammer') ||
                      reason.includes('Morning Star') ||
                      reason.includes('Three White Soldiers') ||
                      reason.includes('Piercing Line') ||
                      (reason.includes('Marubozu') && reason.includes('Bullish')) ||
                      reason.includes('CONFLUENCE') ||
                      reason.includes('Demand order-block') ||
                      reason.includes('aligned BULLISH') ||
                      reason.includes('pullback turning up');
                    const isNegative =
                      reason.includes('Bearish') ||
                      reason.includes('bearish') ||
                      reason.includes('Overbought') ||
                      reason.includes('distribution') ||
                      reason.includes('Heavy breakdown') ||
                      reason.includes('Heavy sell') ||
                      reason.includes('Shooting Star') ||
                      reason.includes('Hanging Man') ||
                      reason.includes('Evening Star') ||
                      reason.includes('Three Black Crows') ||
                      reason.includes('Dark Cloud') ||
                      reason.includes('resistance') ||
                      reason.includes('Supply zone');

                    return (
                      <div
                        key={idx}
                        className={`px-3 py-2 text-xs flex items-start gap-2 ${
                          isPositive
                            ? 'text-emerald-300'
                            : isNegative
                            ? 'text-rose-300'
                            : 'text-slate-300'
                        }`}
                      >
                        {isPositive ? (
                          <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        ) : isNegative ? (
                          <ArrowDownRight className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                        ) : (
                          <Minus className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                        )}
                        <span className="leading-snug">{reason}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Indicators, Candlestick/Chart Patterns, Liquidity & Demand/Supply Suite */}
            <section
              data-testid="indicators-patterns-panel"
              className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.06]">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-cyan-400" />
                  <span>Indicators, Price Action &amp; Pattern Suite</span>
                </h3>
                <span className="text-xs font-mono text-cyan-300 tabular-nums">
                  Volatility:{' '}
                  <strong>
                    {data.volatilityRating ?? data.regimeAnalysis?.volatilityRating ?? 5}/10
                  </strong>{' '}
                  ({data.volatilityLabel ?? data.regimeAnalysis?.volatilityLabel ?? 'Moderate'})
                </span>
              </div>

              {/* Active Chart Patterns & Candlestick Patterns */}
              {(() => {
                const lastInd = data.indicators[data.indicators.length - 1];
                const pats = lastInd?.patterns;
                const activeCandles: { name: string; tone: 'bull' | 'bear' | 'neutral' }[] = [];
                if (pats) {
                  if (pats.bullishEngulfing) activeCandles.push({ name: 'Bullish Engulfing', tone: 'bull' });
                  if (pats.hammer) activeCandles.push({ name: 'Hammer', tone: 'bull' });
                  if (pats.invertedHammer) activeCandles.push({ name: 'Inverted Hammer', tone: 'bull' });
                  if (pats.morningStar) activeCandles.push({ name: 'Morning Star', tone: 'bull' });
                  if (pats.threeWhiteSoldiers) activeCandles.push({ name: '3 White Soldiers', tone: 'bull' });
                  if (pats.piercingLine) activeCandles.push({ name: 'Piercing Line', tone: 'bull' });
                  if (pats.bullishHarami) activeCandles.push({ name: 'Bullish Harami', tone: 'bull' });
                  if (pats.bullishMarubozu) activeCandles.push({ name: 'Bullish Marubozu', tone: 'bull' });
                  if (pats.bearishEngulfing) activeCandles.push({ name: 'Bearish Engulfing', tone: 'bear' });
                  if (pats.shootingStar) activeCandles.push({ name: 'Shooting Star', tone: 'bear' });
                  if (pats.hangingMan) activeCandles.push({ name: 'Hanging Man', tone: 'bear' });
                  if (pats.eveningStar) activeCandles.push({ name: 'Evening Star', tone: 'bear' });
                  if (pats.threeBlackCrows) activeCandles.push({ name: '3 Black Crows', tone: 'bear' });
                  if (pats.darkCloudCover) activeCandles.push({ name: 'Dark Cloud Cover', tone: 'bear' });
                  if (pats.bearishHarami) activeCandles.push({ name: 'Bearish Harami', tone: 'bear' });
                  if (pats.bearishMarubozu) activeCandles.push({ name: 'Bearish Marubozu', tone: 'bear' });
                  if (pats.insideBar) activeCandles.push({ name: 'Inside Bar Coil', tone: 'neutral' });
                  if (pats.doji) activeCandles.push({ name: 'Doji Indecision', tone: 'neutral' });
                }
                const chartPats = data.marketStructure?.chartPatterns ?? [];
                const buyLiq = data.marketStructure?.buySideLiquidityZones ?? [];
                const sellLiq = data.marketStructure?.sellSideLiquidityZones ?? [];
                const demZones = data.marketStructure?.demandZones ?? [];
                const supZones = data.marketStructure?.supplyZones ?? [];

                return (
                  <div className="flex flex-col gap-3 text-xs">
                    {/* Chart Patterns & Volume-Verified Breakouts */}
                    <div className="p-3 bg-[#090d14] border border-white/[0.06] rounded-lg flex flex-col gap-1.5">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span className="font-medium text-slate-300">Chart Breakouts &amp; Candlestick Patterns</span>
                        <span className="font-mono text-slate-500 tabular-nums">RelVol {data.relVol}x</span>
                      </div>
                      {chartPats.length > 0 || activeCandles.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 pt-0.5 text-[11px]">
                          {chartPats.map((cp) => (
                            <span
                              key={cp.name}
                              className={`px-2 py-0.5 rounded-md border ${
                                cp.status === 'BREAKOUT_CONFIRMED'
                                  ? cp.bias === 'BULLISH'
                                    ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                                    : 'bg-rose-500/15 border-rose-400/30 text-rose-300'
                                  : cp.status === 'UNCONFIRMED_LOW_VOL'
                                  ? 'bg-amber-500/15 border-amber-400/30 text-amber-300'
                                  : 'bg-white/[0.04] border-white/[0.08] text-slate-300'
                              }`}
                            >
                              {cp.name} ·{' '}
                              {cp.status === 'BREAKOUT_CONFIRMED'
                                ? cp.volumeConfirmed
                                  ? 'Vol-Confirmed BO'
                                  : 'Confirmed BO'
                                : cp.status === 'UNCONFIRMED_LOW_VOL'
                                ? 'Low-Vol Fakeout Risk'
                                : 'Forming'}
                            </span>
                          ))}
                          {activeCandles.map((c) => (
                            <span
                              key={c.name}
                              className={`px-2 py-0.5 rounded-md border ${
                                c.tone === 'bull'
                                  ? 'bg-emerald-500/10 border-emerald-400/25 text-emerald-300'
                                  : c.tone === 'bear'
                                  ? 'bg-rose-500/10 border-rose-400/25 text-rose-300'
                                  : 'bg-white/[0.04] border-white/[0.08] text-slate-300'
                              }`}
                            >
                              {c.name}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-500 text-[11px]">
                          No active breakout or reversal candlestick pattern on latest closed bar.
                        </span>
                      )}
                    </div>

                    {/* Liquidity Pools & Supply / Demand Zones */}
                    <div className="rounded-lg border border-white/[0.06] bg-[#090d14] grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06]">
                      <div className="p-3 flex flex-col gap-1">
                        <span className="text-[11px] font-medium text-slate-400">Liquidity Pools</span>
                        <div className="text-emerald-300 truncate font-mono text-[11px] tabular-nums">
                          Sell-Side (Below):{' '}
                          {sellLiq.length > 0
                            ? `${formatPrice(sellLiq[0].mid)} (${sellLiq[0].touches}t)`
                            : 'None nearby'}
                        </div>
                        <div className="text-rose-300 truncate font-mono text-[11px] tabular-nums">
                          Buy-Side (Above):{' '}
                          {buyLiq.length > 0
                            ? `${formatPrice(buyLiq[0].mid)} (${buyLiq[0].touches}t)`
                            : 'None nearby'}
                        </div>
                      </div>

                      <div className="p-3 flex flex-col gap-1">
                        <span className="text-[11px] font-medium text-slate-400">Demand &amp; Supply Order Blocks</span>
                        <div className="text-emerald-300 truncate font-mono text-[11px] tabular-nums">
                          Demand:{' '}
                          {demZones.length > 0
                            ? `${formatPrice(demZones[demZones.length - 1].low)}–${formatPrice(
                                demZones[demZones.length - 1].high
                              )}${data.marketStructure?.inDemandZone ? ' ★ IN ZONE' : ''}`
                            : 'None active'}
                        </div>
                        <div className="text-rose-300 truncate font-mono text-[11px] tabular-nums">
                          Supply:{' '}
                          {supZones.length > 0
                            ? `${formatPrice(supZones[supZones.length - 1].low)}–${formatPrice(
                                supZones[supZones.length - 1].high
                              )}${data.marketStructure?.inSupplyZone ? ' ★ IN ZONE' : ''}`
                            : 'None active'}
                        </div>
                      </div>
                    </div>

                    {/* Full Technical Indicator Suite Readout */}
                    <div className="p-3 bg-[#090d14] border border-white/[0.06] rounded-lg flex flex-col gap-2">
                      <span className="text-[11px] font-medium text-slate-300">
                        Quantitative Indicator Readout
                      </span>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1.5 text-[11px] font-mono tabular-nums">
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">EMA 21:</span>{' '}
                          {lastInd?.emaFast ? formatPrice(lastInd.emaFast) : '-'}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">SMA 50:</span>{' '}
                          {lastInd?.sma50 ? formatPrice(lastInd.sma50) : '-'}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">Supertrend:</span>{' '}
                          {lastInd?.supertrendBull ? 'BULL' : 'BEAR'} ({formatPrice(lastInd?.supertrend)})
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">VWAP / TWAP:</span>{' '}
                          {formatPrice(data.vwap)}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">RSI / StochRSI:</span>{' '}
                          {data.rsi.toFixed(1)} / {lastInd?.stochRsiK?.toFixed(0) ?? '-'}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">MACD / ROC10:</span>{' '}
                          {lastInd?.macdHist !== undefined ? lastInd.macdHist.toFixed(3) : '-'} /{' '}
                          {lastInd?.roc10 !== undefined ? `${lastInd.roc10.toFixed(1)}%` : '-'}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">ADX / ER:</span>{' '}
                          {data.adx} / {data.regimeAnalysis?.efficiencyRatio ?? '-'}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">ATR / HV20:</span>{' '}
                          {formatPrice(data.atr)} / {data.regimeAnalysis?.histVolatilityPct ?? '-'}%
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">BB / TTM:</span>{' '}
                          {data.bbSqueeze ? 'SQUEEZE' : `Z ${(lastInd?.bbZ ?? 0).toFixed(1)}`}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">Donchian 20:</span>{' '}
                          {formatPrice(lastInd?.donL)}–{formatPrice(lastInd?.donU)}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">OBV / RelVol:</span>{' '}
                          {lastInd?.obv !== undefined && lastInd?.obvEma !== undefined
                            ? lastInd.obv >= lastInd.obvEma
                              ? 'Accum'
                              : 'Dist'
                            : '-'}{' '}
                          ({data.relVol}x)
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">Fib &amp; VP:</span>{' '}
                          {data.inFib ? 'In Fib' : 'Out'} · {data.inVa ? 'In VA' : 'Out'}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {data.framework && (
                <div
                  data-testid="framework-pillars-card"
                  className="p-3 bg-[#090d14] border border-cyan-400/20 rounded-lg flex flex-col gap-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-cyan-300">
                      4-Pillar Quantitative Framework
                    </span>
                    <span className="text-slate-400 font-mono text-[11px] tabular-nums">
                      {data.score < 0
                        ? `${data.framework.bearAlignedCount}/4 Bearish Aligned`
                        : `${data.framework.bullAlignedCount}/4 Bullish Aligned`}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    {[
                      { label: 'Entry · Fib + VP (POC/VAH/VAL)', p: data.framework.entry },
                      { label: 'Trend · EMA21 + Donchian', p: data.framework.trend },
                      { label: 'S/R · EMA200 + RSI', p: data.framework.supportResistance },
                      { label: 'Reversal · MACD + Vol + Brk + Candle', p: data.framework.trendReversal },
                    ].map((row) => {
                      const cls = row.p.alignedBull
                        ? 'bg-emerald-500/[0.07] border-emerald-400/25 text-emerald-300'
                        : row.p.alignedBear
                        ? 'bg-rose-500/[0.07] border-rose-400/25 text-rose-300'
                        : 'bg-[#06080d] border-white/[0.06] text-slate-400';
                      return (
                        <div key={row.label} className={`px-2.5 py-1.5 rounded-md border min-w-0 ${cls}`}>
                          <div className="font-medium truncate">{row.label}</div>
                          <div className="text-[10.5px] opacity-85 truncate">{row.p.summary}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {sniperChecklist && (
                <div className="p-3 bg-[#090d14] border border-white/[0.06] rounded-lg flex flex-col gap-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-semibold text-slate-200">
                      <Crosshair className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Statistical Precision Gate</span>
                    </span>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        sniperChecklist.qualified95
                          ? 'text-emerald-400'
                          : sniperChecklist.sniperQualified
                          ? 'text-cyan-300'
                          : 'text-slate-400'
                      }`}
                    >
                      {sniperChecklist.qualified95
                        ? 'HIGH-CONVICTION MET'
                        : sniperChecklist.sniperQualified
                        ? 'POSITIVE-EDGE PASSED'
                        : `${sniperChecklist.metCount}/${sniperChecklist.totalChecks} Checks Met`}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
                    {[
                      { label: 'Score ≥ 3', ok: sniperChecklist.checks.strongDirectional },
                      { label: 'HTF Aligned', ok: sniperChecklist.checks.htfAligned },
                      { label: `ADX ≥ ${SNIPER_MIN_ADX}`, ok: sniperChecklist.checks.trendRegime },
                      { label: `Conf ≥ ${SNIPER_MIN_CONFIDENCE}%`, ok: sniperChecklist.checks.highConfidence },
                      { label: 'Framework Aligned', ok: Boolean(sniperChecklist.checks.frameworkConfluence) },
                      { label: 'R:R & Quality Edge', ok: sniperChecklist.checks.cleanRisk },
                      { label: 'Positive Expectancy', ok: sniperChecklist.checks.positiveExpectancy },
                      { label: 'False-Signal Clear', ok: sniperChecklist.checks.falseSignalClear },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className={`px-2 py-1 rounded-md border truncate ${
                          item.ok
                            ? 'bg-emerald-500/[0.07] border-emerald-400/25 text-emerald-300'
                            : 'bg-[#06080d] border-white/[0.06] text-slate-500'
                        }`}
                      >
                        {item.ok ? '✓' : '·'} {item.label}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Quantitative Intelligence Grid: Market Structure + MTF & Walk-Forward ML Ensemble */}
          {(data.marketStructure || data.mtf || data.mlMetrics) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {data.marketStructure && data.mtf && (
                <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.06]">
                    <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                      <GitBranch className="w-4 h-4 text-emerald-400" />
                      <span>Market Structure &amp; Multi-Timeframe Hierarchy</span>
                    </h3>
                    <span className="text-xs font-mono text-cyan-300 tabular-nums">
                      MTF Agree: {Math.round(data.mtf.agreementScore * 100)}%
                    </span>
                  </div>

                  <div className="rounded-lg border border-white/[0.06] bg-[#090d14] grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06] text-xs">
                    <div className="p-2.5 min-w-0">
                      <span className="text-[10.5px] text-slate-500 block">Swing</span>
                      <strong className="text-slate-200 font-mono block truncate mt-0.5">
                        {data.marketStructure.swingTrend === 'BULLISH_HH_HL'
                          ? 'Bullish HH/HL'
                          : data.marketStructure.swingTrend === 'BEARISH_LH_LL'
                          ? 'Bearish LH/LL'
                          : 'Mixed Range'}
                      </strong>
                    </div>
                    <div className="p-2.5 min-w-0">
                      <span className="text-[10.5px] text-slate-500 block">BOS / ChoCH</span>
                      <strong className="text-cyan-300 font-mono block truncate mt-0.5">
                        {data.marketStructure.bos !== 'NONE'
                          ? `BOS ${data.marketStructure.bos}`
                          : data.marketStructure.choch !== 'NONE'
                          ? `ChoCH ${data.marketStructure.choch}`
                          : 'NONE'}
                      </strong>
                    </div>
                    <div className="p-2.5 min-w-0">
                      <span className="text-[10.5px] text-slate-500 block">Sweep / Fakeout</span>
                      <strong className="text-slate-200 font-mono block truncate mt-0.5">
                        {data.marketStructure.falseBreakout === 'FAILED_BULL_BREAKOUT'
                          ? 'Failed Bull BO'
                          : data.marketStructure.falseBreakout === 'FAILED_BEAR_BREAKDOWN'
                          ? 'Failed Bear BD'
                          : data.marketStructure.liquiditySweep === 'BULLISH_SWEEP'
                          ? 'Bullish Sweep'
                          : data.marketStructure.liquiditySweep === 'BEARISH_SWEEP'
                          ? 'Bearish Sweep'
                          : 'NONE'}
                      </strong>
                    </div>
                    <div className="p-2.5 min-w-0">
                      <span className="text-[10.5px] text-slate-500 block">S / R Levels</span>
                      <strong className="text-slate-200 font-mono tabular-nums block truncate mt-0.5">
                        {data.marketStructure.nearestSupport
                          ? formatPrice(data.marketStructure.nearestSupport)
                          : '-'}{' '}
                        /{' '}
                        {data.marketStructure.nearestResistance
                          ? formatPrice(data.marketStructure.nearestResistance)
                          : '-'}
                      </strong>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[11px] font-mono">
                    {data.mtf.timeframes.map((s) => (
                      <span
                        key={`${s.role}-${s.timeframe}`}
                        className={`px-2 py-1 rounded-md border tabular-nums ${
                          s.bias === 'BULLISH'
                            ? 'bg-emerald-500/[0.07] border-emerald-400/25 text-emerald-300'
                            : s.bias === 'BEARISH'
                            ? 'bg-rose-500/[0.07] border-rose-400/25 text-rose-300'
                            : 'bg-[#090d14] border-white/[0.06] text-slate-400'
                        }`}
                      >
                        {s.timeframe}: {s.bias} ({s.trendStrength}%)
                      </span>
                    ))}
                  </div>
                </section>
              )}

              {data.mlMetrics && (
                <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.06]">
                    <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                      <Cpu className="w-4 h-4 text-cyan-400" />
                      <span>Walk-Forward ML Validation &amp; Features</span>
                    </h3>
                    <span
                      className={`text-xs font-mono font-medium ${
                        data.mlMetrics.overfitRisk === 'HIGH'
                          ? 'text-rose-400'
                          : data.mlMetrics.overfitRisk === 'MODERATE'
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                      }`}
                    >
                      Overfit Risk: {data.mlMetrics.overfitRisk}
                    </span>
                  </div>

                  <div className="rounded-lg border border-white/[0.06] bg-[#090d14] grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06] text-xs text-center">
                    <div className="p-2.5">
                      <span className="text-[10.5px] text-slate-500 block">OOS Accuracy</span>
                      <strong className="text-cyan-300 font-mono tabular-nums mt-0.5 block">
                        {data.mlMetrics.enabled ? `${data.mlMetrics.oosAccuracy}%` : 'Warmup'}
                      </strong>
                    </div>
                    <div className="p-2.5">
                      <span className="text-[10.5px] text-slate-500 block">IS - OOS Gap</span>
                      <strong className="text-slate-200 font-mono tabular-nums mt-0.5 block">{data.mlMetrics.overfittingGap}%</strong>
                    </div>
                    <div className="p-2.5">
                      <span className="text-[10.5px] text-slate-500 block">Brier Score</span>
                      <strong className="text-slate-200 font-mono tabular-nums mt-0.5 block">{data.mlMetrics.brierScore}</strong>
                    </div>
                    <div className="p-2.5">
                      <span className="text-[10.5px] text-slate-500 block">OOS Samples</span>
                      <strong className="text-slate-200 font-mono tabular-nums mt-0.5 block">{data.mlMetrics.oosSamples}</strong>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2 text-xs">
                    {data.mlMetrics.topFeatures.slice(0, 4).map((feat) => (
                      <div key={feat.name} className="flex items-center gap-3">
                        <span className="w-44 truncate text-slate-400">{feat.name}</span>
                        <div className="flex-1 h-1.5 bg-[#090d14] rounded-full overflow-hidden">
                          <div
                            className={
                              feat.direction === 'bullish'
                                ? 'h-full bg-emerald-400/85'
                                : feat.direction === 'bearish'
                                ? 'h-full bg-rose-400/85'
                                : 'h-full bg-slate-500'
                            }
                            style={{ width: `${feat.importance}%` }}
                          />
                        </div>
                        <span className="w-9 text-right font-mono tabular-nums text-slate-300">{feat.importance}%</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {/* Lower Grid: Fibonacci Retracement & Volume Profile */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.06]">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-purple-400" />
                  <span>Fibonacci Retracement (60-Bar Lookback)</span>
                </h3>
                {data.fib && (
                  <span className="text-xs font-mono text-purple-300 tabular-nums">
                    High: {formatPrice(data.fib.high)} · Low: {formatPrice(data.fib.low)}
                  </span>
                )}
              </div>

              {data.fib ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                  {Object.entries(data.fib.levels).map(([ratio, lvl]) => {
                    const isZone = ratio === '38.2' || ratio === '50.0' || ratio === '61.8';
                    return (
                      <div
                        key={ratio}
                        className={`p-2.5 rounded-lg border flex flex-col ${
                          isZone
                            ? 'bg-purple-500/[0.08] border-purple-400/25 text-purple-300'
                            : 'bg-[#090d14] border-white/[0.06] text-slate-400'
                        }`}
                      >
                        <span className="text-[11px] text-slate-500">{ratio}%</span>
                        <span className="font-semibold text-slate-100 mt-0.5 tabular-nums">{formatPrice(lvl)}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-xs text-slate-500 py-6 text-center">No Fibonacci data available</div>
              )}
            </section>

            <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.06]">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Compass className="w-4 h-4 text-cyan-400" />
                  <span>Volume Profile (90-Bar, 70% Value Area)</span>
                </h3>
                {data.vp && (
                  <span className={`text-xs font-medium ${data.inVa ? 'text-cyan-400' : 'text-slate-400'}`}>
                    {data.inVa ? 'Price Inside Value Area' : 'Outside Value Area'}
                  </span>
                )}
              </div>

              {data.vp ? (
                <div className="rounded-lg border border-white/[0.06] bg-[#090d14] grid grid-cols-3 divide-x divide-white/[0.06]">
                  <div className="p-3.5 text-center">
                    <span className="text-[11px] font-medium text-amber-400">POC</span>
                    <div className="text-sm font-bold font-mono text-amber-300 mt-1 tabular-nums">{formatPrice(data.vp.POC)}</div>
                    <span className="text-[11px] text-slate-500">Point of Control</span>
                  </div>

                  <div className="p-3.5 text-center">
                    <span className="text-[11px] font-medium text-cyan-400">VAH</span>
                    <div className="text-sm font-bold font-mono text-cyan-300 mt-1 tabular-nums">{formatPrice(data.vp.VAH)}</div>
                    <span className="text-[11px] text-slate-500">Value Area High</span>
                  </div>

                  <div className="p-3.5 text-center">
                    <span className="text-[11px] font-medium text-cyan-400">VAL</span>
                    <div className="text-sm font-bold font-mono text-cyan-300 mt-1 tabular-nums">{formatPrice(data.vp.VAL)}</div>
                    <span className="text-[11px] text-slate-500">Value Area Low</span>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-500 py-6 text-center">No Volume Profile available</div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
};
