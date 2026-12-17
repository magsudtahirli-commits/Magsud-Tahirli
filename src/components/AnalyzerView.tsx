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
  Sparkles,
  Newspaper,
} from 'lucide-react';

function safeHttpUrl(url?: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

interface AnalyzerViewProps {
  initialSymbol?: string;
  initialMarket?: MarketType;
  initialHoldDays?: number;
  onUpdateTabMeta?: (title: string, symbol: string, market: MarketType, holdDays: number) => void;
  onEvaluationReady?: (ev: EvaluationResult) => void;
  onAskAi?: (ev: EvaluationResult, holdDays: number) => void;
}

const POPULAR_TICKERS: Record<MarketType, string[]> = {
  stocks: ['AAPL', 'NVDA', 'TSLA', 'MSFT', 'AMZN', 'PLTR', 'AMD', 'SPY'],
};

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
  initialMarket = 'stocks',
  initialHoldDays = 14,
  onUpdateTabMeta,
  onEvaluationReady,
  onAskAi,
}) => {
  const [market, setMarket] = useState<MarketType>(initialMarket);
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
              price: ev.price,
              tpPct: ev.tpPct,
              tp2Pct: ev.tp2Pct,
              expectedMovePct: ev.probabilities?.expectedMovePct,
              projectedPricePct: ev.probabilities?.projectedPricePct,
              potentialMaxMovePct: ev.probabilities?.potentialMaxMovePct,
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
      onEvaluationReady?.(cached.data);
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
        onEvaluationReady?.(evalResult);
        enrichWithAiThesis(evalResult, aiConfigured, asOfMs, asOfTz, reqSeq);
        onUpdateTabMeta?.(`${normalized} · ${horizon.shortLabel}`, normalized, evalResult.market, horizon.holdDays);
        if (evalResult.market !== mkt) {
          skipNextEffectRef.current = true;
          setMarket(evalResult.market);
        }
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
        price: data.price,
        tpPct: data.tpPct,
        tp2Pct: data.tp2Pct,
        expectedMovePct: data.probabilities?.expectedMovePct,
        projectedPricePct: data.probabilities?.projectedPricePct,
        potentialMaxMovePct: data.probabilities?.potentialMaxMovePct,
      })
    : null;

  return (
    <div className="w-full min-w-0 flex flex-col gap-3.5 sm:gap-4">
      {/* Search, Market & Holding Duration Bar */}
      <div className="p-2.5 sm:p-3 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-2.5 min-w-0">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-2.5 min-w-0">
          <div className="flex items-center px-2.5 py-1 bg-[#0c0e14] border border-[#1e2330] rounded-lg self-start">
            <span className="text-[10px] font-semibold font-mono text-cyan-300 uppercase tracking-wider">
              US Stocks
            </span>
          </div>

          <form onSubmit={handleSearch} className="flex items-center gap-1.5 flex-1 min-w-0 lg:max-w-sm">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Ticker symbol"
                value={inputSymbol}
                onChange={(e) => setInputSymbol(e.target.value.toUpperCase())}
                placeholder="e.g. AAPL, NVDA, MSFT"
                className="w-full pl-7 pr-2.5 py-1.5 bg-[#0c0e14] border border-[#232938] rounded-lg text-[11px] leading-tight text-slate-100 placeholder-slate-500 font-mono focus:outline-none focus:border-cyan-500/60"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="px-3 py-1.5 bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-500 hover:to-blue-500 text-white text-[10.5px] font-semibold rounded-lg flex items-center gap-1 transition-all shadow-sm active:scale-95 disabled:opacity-50 cursor-pointer shrink-0"
            >
              {loading ? <RefreshCw className="w-3 h-3 animate-spin" /> : 'Analyze'}
            </button>
          </form>

          {/* Holding Duration (Days) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative w-24" title="How many days you plan to hold your position">
              <Clock className="w-3 h-3 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                inputMode="numeric"
                aria-label="Hold duration in days"
                value={holdDaysInput}
                onChange={(e) => setHoldDaysInput(e.target.value.replace(/[^\d]/g, ''))}
                placeholder="14"
                className="w-full pl-6 pr-8 py-1 bg-[#0c0e14] border border-[#232938] rounded-lg text-[10.5px] leading-tight font-mono text-cyan-300 placeholder-slate-600 focus:outline-none focus:border-cyan-500/60 tabular-nums"
              />
              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 text-[9.5px] font-mono">
                {parsedHoldDays === 1 ? 'day' : 'days'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-0.5 p-0.5 bg-[#0c0e14] border border-[#1e2330] rounded-lg">
              {HOLD_DAY_PRESETS.map((preset) => {
                const active = parsedHoldDays === preset.days;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setHoldDaysInput(String(preset.days))}
                    className={`px-1.5 py-1 text-[10px] font-mono font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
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
      </div>

      {/* Quick Picks */}
      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
        <span className="text-slate-500 text-[9.5px] uppercase tracking-wider font-mono mr-0.5">Quick:</span>
        {POPULAR_TICKERS[market].map((sym) => (
          <button
            key={sym}
            type="button"
            onClick={() => handleSelectQuick(sym)}
            className={`px-2 py-0.5 rounded text-[10px] font-mono transition-colors cursor-pointer ${
              currentSymbol === sym
                ? 'bg-[#252c3c] text-cyan-300 border border-cyan-500/40'
                : 'bg-[#12151e] border border-[#202534] text-slate-400 hover:text-slate-200 hover:border-[#2e374c]'
            }`}
          >
            {sym}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-2.5 bg-rose-500/10 border border-rose-500/30 rounded-lg text-rose-300 text-xs flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data && (
        <div className="p-8 flex flex-col items-center justify-center gap-2 bg-[#131620] border border-[#202534] rounded-xl text-slate-400">
          <RefreshCw className="w-5 h-5 text-cyan-400 animate-spin" />
          <span className="text-xs font-mono">
            Evaluating {inputSymbol} for {holdHorizon.label} across 7 quantitative pillars...
          </span>
        </div>
      )}

      {data && (
        <>
          {/* Main Hero Card: Signal, Confidence & Grade, Regime, Structural Trade Plan */}
          <div className="p-3 sm:p-4 bg-gradient-to-br from-[#151924] to-[#10131a] border border-[#232938] rounded-xl flex flex-col gap-3.5 shadow-xl min-w-0">
            <div className="flex flex-col gap-3.5 min-w-0">
              {/* Top Tier: Ticker Title, Feed Authenticity, Signal Badge, Price */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pb-3 border-b border-[#202636] min-w-0">
                <div className="flex flex-col gap-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-tight font-mono">{data.symbol}</h2>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-mono border ${
                        data.dataSource === 'live'
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                          : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                      }`}
                    >
                      {data.dataSource === 'live' ? 'LIVE FEED' : 'OFFLINE SIM'}
                    </span>
                    {data.asOfTime && (
                      <span
                        data-testid="analyzer-asof-badge"
                        className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-amber-500/15 border border-amber-500/40 text-amber-200 inline-flex items-center gap-1"
                      >
                        <History className="w-2.5 h-2.5 text-amber-300" />
                        AS OF {data.asOfLabel || `${timeTravel.date} ${timeTravel.time}`}
                      </span>
                    )}
                    <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold tracking-wider border flex items-center gap-1 ${badge?.bg}`}>
                      <BadgeIcon className="w-3 h-3" />
                      {badge?.label}
                    </span>
                    {data.newsSignal && (
                      <span
                        data-testid="signal-mode-badge"
                        className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold border inline-flex items-center gap-1 ${
                          data.newsSignal.alignment === 'NEWS_CATALYST_OVERRIDE'
                            ? 'bg-amber-500/20 border-amber-500/45 text-amber-200'
                            : data.newsSignal.mode === 'COMBINED_TECHNICAL_NEWS'
                            ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                            : 'bg-slate-800/80 border-slate-700 text-slate-300'
                        }`}
                        title={data.newsSignal.summary}
                      >
                        <Newspaper className="w-2.5 h-2.5 shrink-0" />
                        {data.newsSignal.alignment === 'NEWS_CATALYST_OVERRIDE'
                          ? `NEWS OVERRIDE (${data.newsSignal.directNewsCount})`
                          : data.newsSignal.mode === 'COMBINED_TECHNICAL_NEWS'
                          ? `TECH + NEWS COMBINED (${data.newsSignal.directNewsCount})`
                          : 'REGULAR REGIME · NO NEWS'}
                      </span>
                    )}
                    {onAskAi && (
                      <button
                        type="button"
                        onClick={() => onAskAi(data, parsedHoldDays)}
                        className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold border bg-cyan-500/15 hover:bg-cyan-500/25 border-cyan-500/40 text-cyan-200 inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        title={`Ask AI to explain ${data.symbol}'s ${data.signal} signal`}
                      >
                        <Sparkles className="w-2.5 h-2.5 text-cyan-300 shrink-0" />
                        <span>Ask AI</span>
                      </button>
                    )}
                  </div>

                  <span className="text-[10px] font-mono text-slate-400 uppercase tracking-wider leading-snug">
                    {data.name ? `${data.name} · ` : ''}
                    HOLD: {holdHorizon.label} · {data.setupType} ·{' '}
                    {data.sector && data.industry
                      ? `${data.sector} · ${data.industry}`
                      : data.industry || getAssetIndustry(data.symbol, data.market)}
                  </span>
                </div>

                <div className="flex flex-wrap items-baseline md:flex-col md:items-end gap-x-2 gap-y-0.5 shrink-0">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-lg sm:text-xl font-bold font-mono text-slate-100 tabular-nums">
                      {formatPrice(data.price)}
                    </span>
                    <span className="text-[10px] text-slate-400 font-mono">
                      {data.asOfTime ? 'As-Of Close' : 'Last Close'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {data.detailedRegime && (
                      <span className="px-1.5 py-0.5 bg-slate-800/80 text-slate-200 border border-slate-700 rounded text-[9.5px] font-mono">
                        {data.detailedRegime}
                      </span>
                    )}
                    {data.signalTally && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border tabular-nums ${
                          data.signalTally.winner === 'BULLISH'
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                            : data.signalTally.winner === 'BEARISH'
                            ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                            : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                        }`}
                      >
                        {data.signalTally.bullishCount} Bullish · {data.signalTally.bearishCount} Bearish
                      </span>
                    )}
                    {data.entryConfluence && (
                      <span className="px-1.5 py-0.5 bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 rounded text-[9.5px] font-mono font-bold">
                        ★ Fib + VP Aligned
                      </span>
                    )}
                    {data.bbSqueeze && (
                      <span className="px-1.5 py-0.5 bg-purple-500/15 text-purple-300 border border-purple-500/30 rounded text-[9.5px] font-mono">
                        BB Squeeze
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Calibrated Directional Probability Distribution Strip */}
              {data.probabilities && (
                <div className="p-2.5 bg-[#0d1017] border border-[#1e2330] rounded-lg flex flex-col gap-1.5 text-[10px] font-mono">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-emerald-400 font-bold tabular-nums">
                        BUY: {data.probabilities.buyProbability}%
                      </span>
                      <span className="text-rose-400 font-bold tabular-nums">
                        SELL: {data.probabilities.sellProbability}%
                      </span>
                      <span className="text-amber-300 font-bold tabular-nums">
                        NO TRADE: {data.probabilities.noTradeProbability}%
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-300">
                      <span>
                        Pred:{' '}
                        <strong
                          className={
                            data.probabilities.predictedDirection === 'BUY'
                              ? 'text-emerald-400'
                              : data.probabilities.predictedDirection === 'SELL'
                              ? 'text-rose-400'
                              : 'text-amber-300'
                          }
                        >
                          {data.probabilities.predictedDirection}
                        </strong>
                      </span>
                      <span className="tabular-nums">
                        Projected:{' '}
                        <strong
                          className={
                            projectedMove && projectedMove.direction === 'UP'
                              ? 'text-emerald-300'
                              : projectedMove && projectedMove.direction === 'DOWN'
                              ? 'text-rose-300'
                              : 'text-slate-400'
                          }
                        >
                          {projectedMove && projectedMove.direction !== 'FLAT'
                            ? `${projectedMove.headline}${
                                projectedMove.projectedPrice != null
                                  ? ` (${formatPrice(projectedMove.projectedPrice)})`
                                  : ''
                              }`
                            : '0.0%'}
                        </strong>
                      </span>
                      <span className="tabular-nums text-slate-400">
                        Strength: {data.probabilities.signalStrength}/100
                      </span>
                    </div>
                  </div>
                  <div className="w-full h-1.5 rounded overflow-hidden flex bg-[#161b26]">
                    <div
                      className="bg-emerald-500/80 transition-all"
                      style={{ width: `${data.probabilities.buyProbability}%` }}
                      title={`BUY ${data.probabilities.buyProbability}%`}
                    />
                    <div
                      className="bg-amber-400/70 transition-all"
                      style={{ width: `${data.probabilities.noTradeProbability}%` }}
                      title={`NO TRADE ${data.probabilities.noTradeProbability}%`}
                    />
                    <div
                      className="bg-rose-500/80 transition-all"
                      style={{ width: `${data.probabilities.sellProbability}%` }}
                      title={`SELL ${data.probabilities.sellProbability}%`}
                    />
                  </div>
                </div>
              )}

              {/* Second Tier: Score/Confidence Gauge + Structural Trade Plan KPI Strip */}
              <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-2.5 sm:gap-3 items-stretch min-w-0">
                <div className="flex flex-col items-center justify-center p-3 bg-[#0d1017] border border-[#1e2330] rounded-lg min-w-0 gap-2">
                  <div className="w-full flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                    <span className="whitespace-nowrap">
                      SCORE:{' '}
                      <strong
                        className={`text-sm font-black ${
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
                    <span className="px-1.5 py-0.5 rounded bg-[#161b26] border border-[#252d3e] text-cyan-300 font-bold whitespace-nowrap tabular-nums text-[9.5px]">
                      {data.confidence}% CONF · GRADE {data.grade}
                    </span>
                  </div>

                  <div className="w-full h-1.5 bg-[#1b202c] rounded overflow-hidden relative">
                    <div className="absolute left-1/2 top-0 bottom-0 w-0.5 bg-slate-600 z-10" />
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

                  <div className="w-full flex justify-between text-[9px] font-mono text-slate-500 gap-1">
                    <span className={`truncate ${data.regime === 'CHOPPY / RANGE' ? 'text-amber-400' : 'text-slate-300'}`}>
                      {data.detailedRegime || data.regime} (ADX {data.adx})
                    </span>
                    <span className={`shrink-0 ${data.htfAligned ? 'text-emerald-400' : 'text-rose-400'}`}>
                      HTF: {data.htfBias}
                    </span>
                  </div>
                </div>

                {/* Structural Est. High, Entry Zone & Projected Move (%) */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-center min-w-0">
                  <div className="px-2 py-2 bg-[#0d1017] border border-cyan-500/20 rounded-lg min-w-0 flex flex-col justify-between">
                    <div className="text-[9px] font-mono text-cyan-400 uppercase whitespace-nowrap">Est. High</div>
                    <div className="text-xs sm:text-sm font-bold font-mono text-cyan-300 mt-0.5 tabular-nums">
                      {formatPrice(data.estHigh)}
                    </div>
                    <div className="text-[9px] text-slate-500 font-mono mt-0.5 whitespace-nowrap">
                      RelVol {data.relVol}x
                    </div>
                  </div>

                  <div className="px-2 py-2 bg-[#0d1017] border border-slate-700/60 rounded-lg min-w-0 flex flex-col justify-between">
                    <div className="text-[9px] font-mono text-slate-400 uppercase whitespace-nowrap">Entry Zone</div>
                    <div className="text-[11px] sm:text-xs font-bold font-mono text-slate-200 mt-0.5 tabular-nums">
                      {data.entryZone ? `${formatPrice(data.entryZone.low)}` : '-'}
                    </div>
                    <div className="text-[9px] text-slate-500 font-mono mt-0.5 whitespace-nowrap tabular-nums">
                      {data.entryZone ? `to ${formatPrice(data.entryZone.high)}` : 'No Setup'}
                    </div>
                  </div>

                  <div
                    data-testid="projected-move-card"
                    className={`px-2 py-2 bg-[#0d1017] rounded-lg min-w-0 flex flex-col justify-between border ${
                      projectedMove?.direction === 'UP'
                        ? 'border-emerald-500/35'
                        : projectedMove?.direction === 'DOWN'
                        ? 'border-rose-500/35'
                        : 'border-amber-500/25'
                    }`}
                  >
                    <div className="text-[9px] font-mono text-slate-400 uppercase whitespace-nowrap">
                      {projectedMove?.direction === 'FLAT'
                        ? 'Projected Price'
                        : `Projected Price (${holdHorizon.shortLabel})`}
                    </div>
                    <div
                      className={`text-xs sm:text-sm font-black font-mono mt-0.5 tabular-nums ${
                        projectedMove?.direction === 'UP'
                          ? 'text-emerald-400'
                          : projectedMove?.direction === 'DOWN'
                          ? 'text-rose-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {projectedMove?.projectedPrice != null ? (
                        <>
                          {formatPrice(projectedMove.projectedPrice)}{' '}
                          <span className="text-[10px] sm:text-xs font-bold opacity-90">
                            ({projectedMove.headline})
                          </span>
                        </>
                      ) : (
                        projectedMove?.headline || '0.0%'
                      )}
                    </div>
                    <div className="text-[9px] text-slate-400 font-mono mt-0.5 truncate tabular-nums">
                      {projectedMove?.direction === 'FLAT' ? (
                        projectedMove.subtext
                      ) : (
                        <>
                          {data.probabilities?.projectedTargetSource
                            ? `${data.probabilities.projectedTargetSource} · `
                            : ''}
                          {projectedMove?.extendedPrice != null && projectedMove?.extendedMovePct != null
                            ? `Max ${projectedMove.direction === 'UP' ? 'Target' : 'Drop'}: ${formatPrice(projectedMove.extendedPrice)} (${
                                projectedMove.extendedMovePct > 0 ? '+' : ''
                              }${projectedMove.extendedMovePct.toFixed(1)}%)`
                            : projectedMove
                            ? projectedMove.subtext
                            : 'No directional move'}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Risk Warnings Strip */}
            {data.warnings.length > 0 && (
              <div className="px-2.5 py-1.5 bg-amber-500/10 border border-amber-500/30 rounded text-[10px] font-mono text-amber-300 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span className="flex items-center gap-1 font-bold text-amber-400">
                  <ShieldAlert className="w-3 h-3" />
                  RISK FLAGS:
                </span>
                {data.warnings.map((w, idx) => (
                  <span key={idx}>• {w}</span>
                ))}
              </div>
            )}

            {/* AI Quant Desk Verdict */}
            {activeDesk && (
              <div className="p-3 bg-[#0d1017] border border-[#202636] rounded-lg grid grid-cols-1 md:grid-cols-3 gap-3 text-[10.5px] font-mono">
                <div>
                  <div className="flex items-center gap-1 text-[9.5px] uppercase tracking-wider text-cyan-400 font-bold mb-1">
                    <Brain className="w-3 h-3" />
                    <span>
                      AI Desk Verdict ({activeDesk.source === 'gemini-ai' ? 'Gemini + Quant' : 'Quant Engine v2'})
                    </span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">{activeDesk.verdict}</p>
                </div>
                <div>
                  <div className="text-[9.5px] uppercase tracking-wider text-emerald-400 font-bold mb-1">
                    Execution Plan
                  </div>
                  <p className="text-slate-300 leading-relaxed">{activeDesk.executionPlan}</p>
                </div>
                <div>
                  <div className="text-[9.5px] uppercase tracking-wider text-rose-400 font-bold mb-1">
                    Invalidation &amp; Risk
                  </div>
                  <p className="text-slate-300 leading-relaxed">{activeDesk.riskWarning}</p>
                </div>
              </div>
            )}

            {/* Signal Mode & Live News Fusion Breakdown */}
            {data.newsSignal && (
              <div
                data-testid="news-signal-fusion-card"
                className={`p-3 rounded-lg border text-[10.5px] font-mono flex flex-col gap-2 ${
                  data.newsSignal.alignment === 'NEWS_CATALYST_OVERRIDE'
                    ? 'bg-amber-500/10 border-amber-500/40'
                    : data.newsSignal.mode === 'COMBINED_TECHNICAL_NEWS'
                    ? 'bg-cyan-500/5 border-cyan-500/30'
                    : 'bg-[#0d1017] border-[#202636]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[10px]">
                    <Newspaper
                      className={`w-3.5 h-3.5 ${
                        data.newsSignal.alignment === 'NEWS_CATALYST_OVERRIDE'
                          ? 'text-amber-300'
                          : data.newsSignal.mode === 'COMBINED_TECHNICAL_NEWS'
                          ? 'text-cyan-400'
                          : 'text-slate-400'
                      }`}
                    />
                    <span
                      className={
                        data.newsSignal.alignment === 'NEWS_CATALYST_OVERRIDE'
                          ? 'text-amber-200'
                          : data.newsSignal.mode === 'COMBINED_TECHNICAL_NEWS'
                          ? 'text-cyan-300'
                          : 'text-slate-300'
                      }
                    >
                      {data.newsSignal.alignment === 'NEWS_CATALYST_OVERRIDE'
                        ? `Breaking News Override: ${data.newsSignal.reactionLabel || 'Catalyst Drives Signal'}`
                        : data.newsSignal.mode === 'COMBINED_TECHNICAL_NEWS'
                        ? `Combined Signal: ${data.newsSignal.reactionLabel || 'Technicals + Live News Catalysts'}`
                        : 'Signal Regime: Pure Technical Quantitative Regime (No Qualifying Ticker News)'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[9.5px]">
                    <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300">
                      Tech Base: {data.newsSignal.technicalSignal} (
                      {data.newsSignal.technicalScore > 0
                        ? `+${data.newsSignal.technicalScore}`
                        : data.newsSignal.technicalScore}
                      )
                    </span>
                    {data.newsSignal.mode === 'COMBINED_TECHNICAL_NEWS' && (
                      <>
                        {data.newsSignal.newsImpactLevel && data.newsSignal.newsImpactLevel !== 'NONE' && (
                          <span
                            className={`px-1.5 py-0.5 rounded border font-semibold ${
                              data.newsSignal.newsImpactLevel === 'HIGH'
                                ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                                : 'bg-slate-800 border-slate-700 text-slate-300'
                            }`}
                          >
                            {data.newsSignal.newsImpactLevel} IMPACT ({data.newsSignal.catalystStrength}/100)
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded border ${
                            data.newsSignal.newsBias === 'BULLISH'
                              ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                              : data.newsSignal.newsBias === 'BEARISH'
                              ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                              : 'bg-slate-800 border-slate-700 text-slate-300'
                          }`}
                        >
                          News: {data.newsSignal.newsBias} (
                          {data.newsSignal.newsScoreDelta > 0
                            ? `+${data.newsSignal.newsScoreDelta}`
                            : data.newsSignal.newsScoreDelta}
                          )
                        </span>
                        {typeof data.newsSignal.priceReactionPct === 'number' &&
                          Math.abs(data.newsSignal.priceReactionPct) >= 1.5 && (
                            <span
                              className={`px-1.5 py-0.5 rounded border tabular-nums ${
                                data.newsSignal.priceReactionPct > 0
                                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                  : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                              }`}
                            >
                              Ext Move: {data.newsSignal.priceReactionPct > 0 ? '+' : ''}
                              {data.newsSignal.priceReactionPct.toFixed(1)}%
                            </span>
                          )}
                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 font-bold">
                          Combined: {data.newsSignal.combinedSignal} (
                          {data.newsSignal.combinedScore > 0
                            ? `+${data.newsSignal.combinedScore}`
                            : data.newsSignal.combinedScore}
                          )
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <p className="text-slate-300 leading-relaxed">{data.newsSignal.summary}</p>

                {data.newsSignal.catalysts.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 pt-1 border-t border-white/5">
                    {data.newsSignal.catalysts.slice(0, 4).map((item) => {
                      const safeLink = safeHttpUrl(item.link);
                      return (
                        <div
                          key={item.id}
                          className="p-2 rounded bg-[#0c0e14]/90 border border-[#202636] flex flex-col gap-1"
                        >
                          <div className="flex items-center justify-between gap-2 text-[9px]">
                            <span
                              className={`px-1 py-0.5 rounded font-bold border ${
                                item.sentiment === 'BULLISH'
                                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                  : item.sentiment === 'BEARISH'
                                  ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
                                  : 'bg-slate-800 border-slate-700 text-slate-300'
                              }`}
                            >
                              {item.sentiment} · {item.catalystType}
                            </span>
                            <span className="text-slate-400 truncate">
                              {item.publisher} · {item.publishedAtEt}
                            </span>
                          </div>
                          {safeLink ? (
                            <a
                              href={safeLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-200 hover:text-cyan-300 transition-colors leading-snug line-clamp-2 inline-flex items-start gap-1"
                            >
                              <span>{item.title}</span>
                              <ArrowUpRight className="w-3 h-3 shrink-0 mt-0.5 text-cyan-400" />
                            </a>
                          ) : (
                            <span className="text-slate-200 leading-snug line-clamp-2">{item.title}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Backtest Forward Verification (Strictly Post As-Of Date, Hidden from AI) */}
            {data.forwardOutcome && (
              <div
                data-testid="forward-outcome-card"
                className="p-3 bg-amber-500/5 border border-amber-500/35 rounded-lg flex flex-col gap-2 text-[10.5px] font-mono"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-amber-300 font-bold uppercase tracking-wider text-[10px]">
                    <History className="w-3.5 h-3.5 text-amber-400" />
                    <span>Actual Forward Outcome (Post As-Of Date — Hidden from AI)</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded border text-[9.5px] font-bold ${
                      data.forwardOutcome.directionalHit === true
                        ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                        : data.forwardOutcome.directionalHit === false
                        ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    {data.forwardOutcome.directionalHit === true
                      ? `SIGNAL HIT (${data.forwardOutcome.signalDirection} · Peak After Open)`
                      : data.forwardOutcome.directionalHit === false
                      ? `SIGNAL MISSED (${data.forwardOutcome.signalDirection} · Peak After Open)`
                      : 'NEUTRAL / WAIT WINDOW'}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="p-2 rounded bg-[#0c0f16] border border-[#1f2636]">
                    <div className="text-[9px] text-slate-400 uppercase">
                      Peak After Open{' '}
                      <span className="text-[8px] text-cyan-400/90 normal-case">
                        ({data.forwardOutcome.signalDirection === 'SELL' ? 'Low vs Entry' : 'High vs Entry'})
                      </span>
                    </div>
                    <div
                      className={`text-sm font-black tabular-nums mt-0.5 ${
                        data.forwardOutcome.maxGainPct > 0
                          ? 'text-emerald-400'
                          : data.forwardOutcome.maxGainPct < 0
                          ? 'text-rose-400'
                          : 'text-slate-300'
                      }`}
                    >
                      {data.forwardOutcome.maxGainPct > 0 ? '+' : ''}
                      {data.forwardOutcome.maxGainPct}%
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0c0f16] border border-[#1f2636]">
                    <div className="text-[9px] text-slate-400 uppercase">
                      {data.forwardOutcome.signalDirection === 'SELL' ? 'Lowest Price' : 'Highest Price'}
                    </div>
                    <div className="text-xs sm:text-sm font-bold text-slate-200 tabular-nums mt-0.5">
                      {formatPrice(
                        data.forwardOutcome.signalDirection === 'SELL'
                          ? data.forwardOutcome.minLow
                          : data.forwardOutcome.maxHigh
                      )}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0c0f16] border border-[#1f2636]">
                    <div className="text-[9px] text-slate-400 uppercase">
                      Close Move{' '}
                      {data.forwardOutcome.holdDays === 0 && data.market === 'stocks' && (
                        <span className="text-[8px] text-slate-500 normal-case">(Open → Close)</span>
                      )}
                    </div>
                    <div
                      className={`text-xs sm:text-sm font-bold tabular-nums mt-0.5 ${
                        data.forwardOutcome.returnPct > 0
                          ? 'text-emerald-300'
                          : data.forwardOutcome.returnPct < 0
                          ? 'text-rose-300'
                          : 'text-slate-300'
                      }`}
                    >
                      {data.forwardOutcome.returnPct > 0 ? '+' : ''}
                      {data.forwardOutcome.returnPct}%{' '}
                      <span className="text-[10px] text-slate-400 font-normal">
                        ({formatPrice(data.forwardOutcome.endPrice)})
                      </span>
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0c0f16] border border-[#1f2636]">
                    <div className="text-[9px] text-slate-400 uppercase">Max Adverse</div>
                    <div className="text-xs sm:text-sm font-bold text-rose-300 tabular-nums mt-0.5">
                      {data.forwardOutcome.maxDrawdownPct > 0 ? '+' : ''}
                      {data.forwardOutcome.maxDrawdownPct}%
                    </div>
                  </div>
                </div>

                <div className="text-[9.5px] text-slate-400 flex flex-wrap justify-between gap-2">
                  <span>
                    {data.forwardOutcome.holdDays === 0 && data.market === 'stocks'
                      ? `Market Open @ ${formatPrice(data.forwardOutcome.entryPrice)} → Peak ${
                          data.forwardOutcome.signalDirection === 'SELL' ? 'Low' : 'High'
                        } ${formatPrice(
                          data.forwardOutcome.signalDirection === 'SELL'
                            ? data.forwardOutcome.minLow
                            : data.forwardOutcome.maxHigh
                        )} · Close ${formatPrice(data.forwardOutcome.endPrice)} (pre-market excluded, ${
                          data.forwardOutcome.barsTracked
                        } RTH bar(s))`
                      : `Entry @ ${formatPrice(data.forwardOutcome.entryPrice)} → Peak ${
                          data.forwardOutcome.signalDirection === 'SELL' ? 'Low' : 'High'
                        } ${formatPrice(
                          data.forwardOutcome.signalDirection === 'SELL'
                            ? data.forwardOutcome.minLow
                            : data.forwardOutcome.maxHigh
                        )} · End ${formatPrice(data.forwardOutcome.endPrice)} (${
                          data.forwardOutcome.barsTracked
                        } closed bar(s) over ${data.forwardOutcome.holdDays}d horizon)`}
                  </span>
                  <span>Window ended {formatAsOfTimestamp(data.forwardOutcome.windowEndTime, activeAsOfTz)}</span>
                </div>
              </div>
            )}
          </div>

          {/* Candlestick & Indicator Chart */}
          <CandleChart
            data={data.indicators}
            fib={data.fib}
            vp={data.vp}
            entryZone={data.entryZone}
            height={280}
          />

          {/* Signal Reasons & Walk-Forward Backtest */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            <div className="p-3 sm:p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-2.5">
              <div className="flex items-center justify-between pb-1.5 border-b border-[#202534]">
                <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400" />
                  Multi-Pillar Signal Breakdown
                </h3>
                <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                  {data.signalTally
                    ? `${data.signalTally.bullishCount} Bull vs ${data.signalTally.bearishCount} Bear`
                    : `${data.reasons.length} Factors Evaluated`}
                </span>
              </div>

              <div className="flex flex-col gap-1.5 overflow-y-auto max-h-[280px] pr-1">
                {data.signalTally && (
                  <div className="p-2 rounded-lg bg-[#0d1017] border border-[#1e2330] flex flex-col gap-1.5 text-[10px] font-mono">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-300 font-semibold uppercase tracking-wider text-[9.5px]">
                        Bullish vs Bearish Comparison
                      </span>
                      <span
                        className={`font-bold tabular-nums text-[10px] ${
                          data.signalTally.winner === 'BULLISH'
                            ? 'text-emerald-400'
                            : data.signalTally.winner === 'BEARISH'
                            ? 'text-rose-400'
                            : 'text-amber-300'
                        }`}
                      >
                        {data.signalTally.winner === 'BULLISH'
                          ? `BULLISH (${data.signalTally.bullishCount} vs ${data.signalTally.bearishCount})`
                          : data.signalTally.winner === 'BEARISH'
                          ? `BEARISH (${data.signalTally.bearishCount} vs ${data.signalTally.bullishCount})`
                          : `TIED (${data.signalTally.bullishCount} vs ${data.signalTally.bearishCount})`}
                      </span>
                    </div>

                    {data.signalTally.totalSignals > 0 && (
                      <div className="h-1.5 w-full rounded-full overflow-hidden bg-[#1a1f2c] flex">
                        {data.signalTally.bullishCount > 0 && (
                          <div
                            className="bg-emerald-500 h-full transition-all"
                            style={{
                              width: `${(data.signalTally.bullishCount / data.signalTally.totalSignals) * 100}%`,
                            }}
                          />
                        )}
                        {data.signalTally.neutralCount > 0 && (
                          <div
                            className="bg-slate-600 h-full transition-all"
                            style={{
                              width: `${(data.signalTally.neutralCount / data.signalTally.totalSignals) * 100}%`,
                            }}
                          />
                        )}
                        {data.signalTally.bearishCount > 0 && (
                          <div
                            className="bg-rose-500 h-full transition-all"
                            style={{
                              width: `${(data.signalTally.bearishCount / data.signalTally.totalSignals) * 100}%`,
                            }}
                          />
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[9.5px]">
                      <div className="p-1.5 rounded bg-emerald-500/5 border border-emerald-500/20 text-emerald-300">
                        <span className="block text-[9px] text-emerald-400 font-bold uppercase mb-0.5 tabular-nums">
                          Bullish Signals ({data.signalTally.bullishCount})
                        </span>
                        {data.signalTally.bullishSignals.length > 0
                          ? data.signalTally.bullishSignals.join(' · ')
                          : 'None'}
                      </div>
                      <div className="p-1.5 rounded bg-rose-500/5 border border-rose-500/20 text-rose-300">
                        <span className="block text-[9px] text-rose-400 font-bold uppercase mb-0.5 tabular-nums">
                          Bearish Signals ({data.signalTally.bearishCount})
                        </span>
                        {data.signalTally.bearishSignals.length > 0
                          ? data.signalTally.bearishSignals.join(' · ')
                          : 'None'}
                      </div>
                    </div>
                  </div>
                )}

                {data.probabilities &&
                  (data.probabilities.supportingEvidence.length > 0 ||
                    data.probabilities.conflictingEvidence.length > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[9.5px] font-mono">
                      <div className="p-1.5 rounded bg-emerald-500/5 border border-emerald-500/20 text-emerald-300">
                        <span className="block text-[9px] text-emerald-400 font-bold uppercase mb-0.5">
                          Supporting Evidence
                        </span>
                        {data.probabilities.supportingEvidence.length > 0
                          ? data.probabilities.supportingEvidence.slice(0, 3).join(' · ')
                          : 'None'}
                      </div>
                      <div className="p-1.5 rounded bg-rose-500/5 border border-rose-500/20 text-rose-300">
                        <span className="block text-[9px] text-rose-400 font-bold uppercase mb-0.5">
                          Conflicting Evidence
                        </span>
                        {data.probabilities.conflictingEvidence.length > 0
                          ? data.probabilities.conflictingEvidence.slice(0, 3).join(' · ')
                          : 'None'}
                      </div>
                    </div>
                  )}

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
                    reason.includes('Marubozu') && reason.includes('Bullish') ||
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
                      className={`p-1.5 rounded border text-[10.5px] font-mono flex items-start justify-between gap-1.5 ${
                        isPositive
                          ? 'bg-emerald-500/5 border-emerald-500/20 text-emerald-300'
                          : isNegative
                          ? 'bg-rose-500/5 border-rose-500/20 text-rose-300'
                          : 'bg-[#0d1017] border-[#1e2330] text-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        {isPositive ? (
                          <ArrowUpRight className="w-3 h-3 text-emerald-400 flex-shrink-0" />
                        ) : isNegative ? (
                          <ArrowDownRight className="w-3 h-3 text-rose-400 flex-shrink-0" />
                        ) : (
                          <Minus className="w-3 h-3 text-amber-400 flex-shrink-0" />
                        )}
                        <span>{reason}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Indicators, Candlestick/Chart Patterns, Liquidity & Demand/Supply Suite */}
            <div
              data-testid="indicators-patterns-panel"
              className="p-3 sm:p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#202534]">
                <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-cyan-400" />
                  Indicators, Price Action &amp; Pattern Suite
                </h3>
                <span className="text-[10px] font-mono text-cyan-300 tabular-nums">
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
                  <div className="flex flex-col gap-2 text-[10px] font-mono">
                    {/* Chart Patterns & Volume-Verified Breakouts */}
                    <div className="p-2 bg-[#0d1017] border border-[#1e2330] rounded-lg flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[9px] text-slate-400 uppercase tracking-wider">
                        <span>Chart Breakouts &amp; Candlestick Patterns</span>
                        <span className="text-slate-500 tabular-nums">RelVol {data.relVol}x</span>
                      </div>
                      {chartPats.length > 0 || activeCandles.length > 0 ? (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {chartPats.map((cp, idx) => (
                            <span
                              key={`${cp.name}-${cp.bias}-${cp.status}-${idx}`}
                              className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                                cp.status === 'BREAKOUT_CONFIRMED'
                                  ? cp.bias === 'BULLISH'
                                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                                    : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                                  : cp.status === 'UNCONFIRMED_LOW_VOL'
                                  ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                                  : 'bg-[#151a26] border-[#252e42] text-slate-300'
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
                          {activeCandles.map((c, idx) => (
                            <span
                              key={`${c.name}-${idx}`}
                              className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                                c.tone === 'bull'
                                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                                  : c.tone === 'bear'
                                  ? 'bg-rose-500/10 border-rose-500/25 text-rose-300'
                                  : 'bg-[#151a26] border-[#252e42] text-slate-300'
                              }`}
                            >
                              {c.name}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-500 text-[9.5px]">
                          No active breakout or reversal candlestick pattern on latest closed bar.
                        </span>
                      )}
                    </div>

                    {/* Liquidity Pools & Supply / Demand Zones */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <div className="p-2 bg-[#0d1017] border border-[#1e2330] rounded-lg flex flex-col gap-0.5">
                        <span className="text-[9px] text-slate-500 uppercase">Liquidity Pools (Buy / Sell Side)</span>
                        <div className="text-emerald-300 truncate tabular-nums">
                          Sell-Side (Below):{' '}
                          {sellLiq.length > 0
                            ? `${formatPrice(sellLiq[0].mid)} (${sellLiq[0].touches}t)`
                            : 'None nearby'}
                        </div>
                        <div className="text-rose-300 truncate tabular-nums">
                          Buy-Side (Above):{' '}
                          {buyLiq.length > 0
                            ? `${formatPrice(buyLiq[0].mid)} (${buyLiq[0].touches}t)`
                            : 'None nearby'}
                        </div>
                      </div>

                      <div className="p-2 bg-[#0d1017] border border-[#1e2330] rounded-lg flex flex-col gap-0.5">
                        <span className="text-[9px] text-slate-500 uppercase">Demand &amp; Supply Order Blocks</span>
                        <div className="text-emerald-300 truncate tabular-nums">
                          Demand:{' '}
                          {demZones.length > 0
                            ? `${formatPrice(demZones[demZones.length - 1].low)}–${formatPrice(
                                demZones[demZones.length - 1].high
                              )}${data.marketStructure?.inDemandZone ? ' ★ IN ZONE' : ''}`
                            : 'None active'}
                        </div>
                        <div className="text-rose-300 truncate tabular-nums">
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
                    <div className="p-2 bg-[#0d1017] border border-[#1e2330] rounded-lg flex flex-col gap-1">
                      <span className="text-[9px] text-slate-400 uppercase tracking-wider">
                        All Quantitative Indicators Used by AI
                      </span>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-2.5 gap-y-1 text-[9.5px] tabular-nums">
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">EMA 9 / 19 / 21 / 200:</span>{' '}
                          {lastInd?.ema9 ? formatPrice(lastInd.ema9) : '-'} / {lastInd?.ema19 ? formatPrice(lastInd.ema19) : '-'} / {lastInd?.emaSlow ? formatPrice(lastInd.emaSlow) : '-'}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">SMA 20/50/200:</span>{' '}
                          {lastInd?.sma50 ? formatPrice(lastInd.sma50) : '-'}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">Supertrend:</span>{' '}
                          {lastInd?.supertrendBull ? 'BULL' : 'BEAR'} ({formatPrice(lastInd?.supertrend)})
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">VWAP &amp; B/S Flow:</span>{' '}
                          {formatPrice(data.vwap)}{' '}
                          {data.buyVolPct !== undefined ? `(${data.buyVolPct.toFixed(0)}% Buy)` : ''}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">Buyer / Seller VWAP:</span>{' '}
                          {data.buyerVwap ? formatPrice(data.buyerVwap) : '-'} /{' '}
                          {data.sellerVwap ? formatPrice(data.sellerVwap) : '-'}
                        </div>
                        <div className="text-slate-300 truncate">
                          <span className="text-slate-500">RSI / StochRSI:</span>{' '}
                          <span
                            className={
                              data.rsi >= 70
                                ? 'text-rose-400 font-semibold'
                                : data.rsi <= 30
                                ? 'text-emerald-400 font-semibold'
                                : ''
                            }
                          >
                            {data.rsi.toFixed(1)}
                            {data.rsi >= 70 ? ' (Overbought)' : data.rsi <= 30 ? ' (Oversold)' : ''}
                          </span>{' '}
                          / {lastInd?.stochRsiK?.toFixed(0) ?? '-'}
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
                          <span className="text-slate-500">BB / Keltner / TTM:</span>{' '}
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
                          <span className="text-slate-500">Fib 60 &amp; VP:</span>{' '}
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
                  className="p-2.5 bg-[#0d1017] border border-cyan-500/25 rounded-lg flex flex-col gap-1.5 text-[10px] font-mono"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-semibold text-cyan-300">
                      4-Pillar Quantitative Framework
                    </span>
                    <span className="text-slate-400">
                      {data.score < 0
                        ? `${data.framework.bearAlignedCount}/4 Bearish Aligned`
                        : `${data.framework.bullAlignedCount}/4 Bullish Aligned`}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[9.5px]">
                    {[
                      {
                        label: 'Entry · Fib + VP (POC/VAH/VAL)',
                        p: data.framework.entry,
                      },
                      {
                        label: 'Trend · VWAP + Supertrend + EMA 1/9',
                        p: data.framework.trend,
                      },
                      {
                        label: 'S/R · EMA200 + RSI',
                        p: data.framework.supportResistance,
                      },
                      {
                        label: 'Reversal · RSI + EMA200 + MACD + POC',
                        p: data.framework.trendReversal,
                      },
                    ].map((row) => {
                      const cls = row.p.alignedBull
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                        : row.p.alignedBear
                        ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                        : 'bg-[#090b10] border-[#1c2130] text-slate-400';
                      return (
                        <div key={row.label} className={`px-2 py-1 rounded border min-w-0 ${cls}`}>
                          <div className="font-semibold truncate">{row.label}</div>
                          <div className="text-[9px] opacity-90 truncate">{row.p.summary}</div>
                        </div>
                      );
                    })}
                  </div>

                  {data.reversalDetails && (
                    <div className="pt-1 border-t border-[#1a202e] flex flex-wrap items-center gap-1.5 text-[9px]">
                      {data.reversalDetails.pocZoneState && (
                        <span
                          className={`px-1.5 py-0.5 rounded border ${
                            data.reversalDetails.pocZoneState === 'AT_POC_REVERSAL'
                              ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                              : data.reversalDetails.pocZoneState === 'BELOW_POC_OVERSOLD'
                              ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                              : data.reversalDetails.pocZoneState === 'ABOVE_POC_OVERBOUGHT'
                              ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                              : 'bg-slate-800/70 border-slate-700 text-slate-300'
                          }`}
                        >
                          {data.reversalDetails.pocZoneState === 'AT_POC_REVERSAL'
                            ? `At POC Reversal Zone (${formatPrice(data.reversalDetails.pocTarget)})`
                            : data.reversalDetails.pocZoneState === 'BELOW_POC_OVERSOLD'
                            ? `Below POC + Oversold RSI → TP POC (${formatPrice(data.reversalDetails.pocTarget)})`
                            : data.reversalDetails.pocZoneState === 'ABOVE_POC_OVERBOUGHT'
                            ? `Above POC + Overbought RSI → TP POC (${formatPrice(data.reversalDetails.pocTarget)})`
                            : `Away from POC (${formatPrice(data.reversalDetails.pocTarget)}): Wait for RSI Extreme`}
                        </span>
                      )}
                      {data.reversalDetails.ema200Cross !== 'NONE' && (
                        <span
                          className={`px-1.5 py-0.5 rounded border ${
                            data.reversalDetails.ema200Cross === 'BULLISH'
                              ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                              : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                          }`}
                        >
                          EMA 200 Cross: {data.reversalDetails.ema200Cross}
                        </span>
                      )}
                      {data.reversalDetails.volumeExhaustion !== 'NONE' && (
                        <span className="px-1.5 py-0.5 rounded border bg-amber-500/15 border-amber-500/35 text-amber-300">
                          Low-Vol Trend Exhaustion ({data.reversalDetails.volumeExhaustion === 'BULLISH_REVERSAL' ? 'Bull Watch' : 'Bear Watch'})
                        </span>
                      )}
                      {data.reversalDetails.momentumExhaustion !== 'NONE' && (
                        <span className="px-1.5 py-0.5 rounded border bg-amber-500/15 border-amber-500/35 text-amber-300">
                          Low-Momentum Exhaustion ({data.reversalDetails.momentumExhaustion === 'BULLISH_REVERSAL' ? 'Bull Watch' : 'Bear Watch'})
                        </span>
                      )}
                      {data.reversalDetails.activeSignals.map((sigName, idx) => (
                        <span
                          key={`${sigName}-${idx}`}
                          className="px-1.5 py-0.5 rounded bg-[#141925] border border-[#232b3d] text-slate-300"
                        >
                          {sigName}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {sniperChecklist && (
                <div className="p-2.5 bg-[#0d1017] border border-[#1e2330] rounded-lg flex flex-col gap-1.5 text-[10px] font-mono">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="flex items-center gap-1 font-semibold text-slate-200">
                      <Crosshair className="w-3 h-3 text-emerald-400" />
                      Statistical Precision Gate
                    </span>
                    <span
                      className={`font-bold ${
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
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 text-[9.5px]">
                    {[
                      { label: 'Score >= 3', ok: sniperChecklist.checks.strongDirectional },
                      { label: 'HTF Aligned', ok: sniperChecklist.checks.htfAligned },
                      { label: `ADX >= ${SNIPER_MIN_ADX}`, ok: sniperChecklist.checks.trendRegime },
                      { label: `Conf >= ${SNIPER_MIN_CONFIDENCE}%`, ok: sniperChecklist.checks.highConfidence },
                      { label: 'Framework Aligned', ok: Boolean(sniperChecklist.checks.frameworkConfluence) },
                      { label: 'R:R & Quality Edge', ok: sniperChecklist.checks.cleanRisk },
                      {
                        label: 'Positive Expectancy',
                        ok: sniperChecklist.checks.positiveExpectancy,
                      },
                      {
                        label: 'Sufficient Trades',
                        ok: sniperChecklist.checks.sufficientTrades,
                      },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className={`px-1.5 py-0.5 rounded border truncate ${
                          item.ok
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                            : 'bg-[#090b10] border-[#1c2130] text-slate-500'
                        }`}
                      >
                        {item.ok ? '✓' : '·'} {item.label}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Quantitative Intelligence Grid: Market Structure + MTF & Walk-Forward ML Ensemble */}
          {(data.marketStructure || data.mtf || data.mlMetrics) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
              {data.marketStructure && data.mtf && (
                <div className="p-3 sm:p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#202534]">
                    <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                      <GitBranch className="w-3.5 h-3.5 text-emerald-400" />
                      Market Structure &amp; Multi-Timeframe Hierarchy
                    </h3>
                    <span className="text-[10px] font-mono text-cyan-300 tabular-nums">
                      MTF Agree: {Math.round(data.mtf.agreementScore * 100)}%
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px] font-mono">
                    <div className="p-1.5 bg-[#0d1017] border border-[#1e2330] rounded min-w-0">
                      <span className="text-[8.5px] text-slate-500 block">SWING</span>
                      <strong className="text-slate-200 block truncate">
                        {data.marketStructure.swingTrend === 'BULLISH_HH_HL'
                          ? 'Bullish HH/HL'
                          : data.marketStructure.swingTrend === 'BEARISH_LH_LL'
                          ? 'Bearish LH/LL'
                          : 'Mixed Range'}
                      </strong>
                    </div>
                    <div className="p-1.5 bg-[#0d1017] border border-[#1e2330] rounded min-w-0">
                      <span className="text-[8.5px] text-slate-500 block">BOS / ChoCH</span>
                      <strong className="text-cyan-300 block truncate">
                        {data.marketStructure.bos !== 'NONE'
                          ? `BOS ${data.marketStructure.bos}`
                          : data.marketStructure.choch !== 'NONE'
                          ? `ChoCH ${data.marketStructure.choch}`
                          : 'NONE'}
                      </strong>
                    </div>
                    <div className="p-1.5 bg-[#0d1017] border border-[#1e2330] rounded min-w-0">
                      <span className="text-[8.5px] text-slate-500 block">SWEEP / FAKEOUT</span>
                      <strong className="text-slate-200 block truncate">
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
                    <div className="p-1.5 bg-[#0d1017] border border-[#1e2330] rounded min-w-0">
                      <span className="text-[8.5px] text-slate-500 block">S / R LEVELS</span>
                      <strong className="text-slate-200 tabular-nums block truncate">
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

                  <div className="flex flex-wrap gap-1.5 text-[9.5px] font-mono">
                    {data.mtf.timeframes.map((s) => (
                      <span
                        key={`${s.role}-${s.timeframe}`}
                        className={`px-1.5 py-0.5 rounded border tabular-nums ${
                          s.bias === 'BULLISH'
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                            : s.bias === 'BEARISH'
                            ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                            : 'bg-[#0d1017] border-[#1e2330] text-slate-400'
                        }`}
                      >
                        {s.timeframe}: {s.bias} ({s.trendStrength}%)
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {data.mlMetrics && (
                <div className="p-3 sm:p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#202534]">
                    <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                      <Cpu className="w-3.5 h-3.5 text-cyan-400" />
                      Walk-Forward ML Validation &amp; Feature Importance
                    </h3>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-mono border ${
                        data.mlMetrics.overfitRisk === 'HIGH'
                          ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                          : data.mlMetrics.overfitRisk === 'MODERATE'
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                          : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      }`}
                    >
                      Overfit Risk: {data.mlMetrics.overfitRisk}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px] font-mono text-center">
                    <div className="p-1.5 bg-[#0d1017] border border-[#1e2330] rounded">
                      <span className="text-[8.5px] text-slate-500 block">OOS ACC</span>
                      <strong className="text-cyan-300 tabular-nums">
                        {data.mlMetrics.enabled ? `${data.mlMetrics.oosAccuracy}%` : 'Warmup'}
                      </strong>
                    </div>
                    <div className="p-1.5 bg-[#0d1017] border border-[#1e2330] rounded">
                      <span className="text-[8.5px] text-slate-500 block">IS - OOS GAP</span>
                      <strong className="text-slate-200 tabular-nums">{data.mlMetrics.overfittingGap}%</strong>
                    </div>
                    <div className="p-1.5 bg-[#0d1017] border border-[#1e2330] rounded">
                      <span className="text-[8.5px] text-slate-500 block">BRIER SCORE</span>
                      <strong className="text-slate-200 tabular-nums">{data.mlMetrics.brierScore}</strong>
                    </div>
                    <div className="p-1.5 bg-[#0d1017] border border-[#1e2330] rounded">
                      <span className="text-[8.5px] text-slate-500 block">OOS SAMPLES</span>
                      <strong className="text-slate-200 tabular-nums">{data.mlMetrics.oosSamples}</strong>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 text-[9.5px] font-mono">
                    {data.mlMetrics.topFeatures.slice(0, 4).map((feat) => (
                      <div key={feat.name} className="flex items-center gap-2">
                        <span className="w-40 truncate text-slate-400">{feat.name}</span>
                        <div className="flex-1 h-1.5 bg-[#0d1017] rounded overflow-hidden">
                          <div
                            className={
                              feat.direction === 'bullish'
                                ? 'h-full bg-emerald-500/80'
                                : feat.direction === 'bearish'
                                ? 'h-full bg-rose-500/80'
                                : 'h-full bg-slate-500'
                            }
                            style={{ width: `${feat.importance}%` }}
                          />
                        </div>
                        <span className="w-8 text-right tabular-nums text-slate-300">{feat.importance}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Lower Grid: Fibonacci Retracement & Volume Profile */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            <div className="p-3 sm:p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#202534]">
                <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-purple-400" />
                  Fibonacci Retracement (60-Bar Lookback)
                </h3>
                {data.fib && (
                  <span className="text-[10px] font-mono text-purple-400">
                    High: {formatPrice(data.fib.high)} | Low: {formatPrice(data.fib.low)}
                  </span>
                )}
              </div>

              {data.fib ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px] font-mono">
                  {Object.entries(data.fib.levels).map(([ratio, lvl]) => {
                    const isZone = ratio === '38.2' || ratio === '50.0' || ratio === '61.8';
                    return (
                      <div
                        key={ratio}
                        className={`p-2 rounded-lg border flex flex-col ${
                          isZone
                            ? 'bg-purple-500/10 border-purple-500/30 text-purple-300'
                            : 'bg-[#0d1017] border-[#1e2330] text-slate-400'
                        }`}
                      >
                        <span className="text-[9px] text-slate-500">{ratio}%</span>
                        <span className="font-bold text-slate-200 mt-0.5 tabular-nums">{formatPrice(lvl)}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 font-mono py-4 text-center">No Fibonacci data available</div>
              )}
            </div>

            <div className="p-3 sm:p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#202534]">
                <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <Compass className="w-3.5 h-3.5 text-cyan-400" />
                  Volume Profile (90-Bar, 24 Bins, 70% Value Area)
                </h3>
                {data.vp && (
                  <span className={data.inVa ? 'text-cyan-400 text-[10px] font-mono' : 'text-slate-500 text-[10px] font-mono'}>
                    {data.inVa ? 'Price Inside Value Area' : 'Outside Value Area'}
                  </span>
                )}
              </div>

              {data.vp ? (
                <div className="grid grid-cols-3 gap-2">
                  <div className="p-2 bg-[#0d1017] border border-amber-500/30 rounded text-center">
                    <span className="text-[9px] font-mono text-amber-400 uppercase">POC</span>
                    <div className="text-xs sm:text-sm font-bold font-mono text-amber-300 mt-0.5 tabular-nums">{formatPrice(data.vp.POC)}</div>
                    <span className="text-[8.5px] text-slate-500 font-mono">Point of Control</span>
                  </div>

                  <div className="p-2 bg-[#0d1017] border border-cyan-500/30 rounded text-center">
                    <span className="text-[9px] font-mono text-cyan-400 uppercase">VAH</span>
                    <div className="text-xs sm:text-sm font-bold font-mono text-cyan-300 mt-0.5 tabular-nums">{formatPrice(data.vp.VAH)}</div>
                    <span className="text-[8.5px] text-slate-500 font-mono">Value Area High</span>
                  </div>

                  <div className="p-2 bg-[#0d1017] border border-cyan-500/30 rounded text-center">
                    <span className="text-[9px] font-mono text-cyan-400 uppercase">VAL</span>
                    <div className="text-xs sm:text-sm font-bold font-mono text-cyan-300 mt-0.5 tabular-nums">{formatPrice(data.vp.VAL)}</div>
                    <span className="text-[8.5px] text-slate-500 font-mono">Value Area Low</span>
                  </div>
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 font-mono py-4 text-center">No Volume Profile available</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
