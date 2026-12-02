import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CombinedAnalysisResult, CombinedVerdictClass } from '../types/combined';
import { MarketType } from '../types/market';
import { formatCompactCurrency } from '../engine/fundamentalEngine';
import { formatPrice } from '../engine/indicators';
import { resolveHoldingDuration } from '../engine/precisionFilter';
import { safeReadJsonResponse } from '../engine/streamUtils';
import { useTimeTravel } from './TimeTravelPanel';
import { asOfPayload, getAsOfMs } from '../engine/timeTravel';
import { CandleChart } from './CandleChart';
import {
  Search,
  RefreshCw,
  Clock,
  Layers,
  TrendingUp,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  ExternalLink,
} from 'lucide-react';

interface CombinedAnalyzerViewProps {
  initialSymbol?: string;
  initialHoldDays?: number;
  onUpdateTabMeta?: (title: string, symbol: string, holdDays: number) => void;
  onOpenTechnical?: (symbol: string, holdDays: number) => void;
  onOpenFundamental?: (symbol: string) => void;
}

const QUICK_STOCK_TICKERS = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN', 'JPM', 'AVGO', 'LLY'];

const HOLD_DAY_PRESETS: { label: string; days: number }[] = [
  { label: 'Same Day', days: 0 },
  { label: '1d', days: 1 },
  { label: '3d', days: 3 },
  { label: '7d', days: 7 },
  { label: '14d', days: 14 },
  { label: '30d', days: 30 },
  { label: '60d', days: 60 },
  { label: '90d', days: 90 },
];

function scoreHex(score: number): string {
  if (score >= 76) return '#34d399';
  if (score >= 62) return '#6ee7b7';
  if (score >= 50) return '#fcd34d';
  if (score >= 38) return '#fb923c';
  return '#fb7185';
}

function verdictBadgeClass(v: CombinedVerdictClass): string {
  if (v === 'HIGH-CONVICTION BUY' || v === 'BULLISH ALIGNED') {
    return 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15';
  }
  if (v === 'MIXED / SELECTIVE') {
    return 'text-amber-200 border-amber-500/40 bg-amber-500/15';
  }
  return 'text-rose-300 border-rose-500/40 bg-rose-500/15';
}

function alignmentBadgeClass(label: CombinedAnalysisResult['alignmentLabel']): string {
  if (label === 'ALIGNED BULLISH') return 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10';
  if (label === 'ALIGNED BEARISH') return 'text-rose-300 border-rose-500/40 bg-rose-500/10';
  if (label.startsWith('DIVERGENT')) return 'text-amber-300 border-amber-500/40 bg-amber-500/10';
  return 'text-slate-300 border-[#2b3245] bg-[#141824]';
}

function techSignalClass(signal: string): string {
  if (signal.includes('BUY')) return 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15';
  if (signal.includes('SELL')) return 'text-rose-300 border-rose-500/40 bg-rose-500/15';
  return 'text-amber-200 border-amber-500/40 bg-amber-500/15';
}

const CombinedGauge: React.FC<{ score: number }> = ({ score }) => {
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const pct = Math.max(0, Math.min(100, score));
  const strokeDashoffset = circumference * (1 - pct / 100);
  const color = scoreHex(pct);

  return (
    <div className="relative w-28 h-28 shrink-0 flex items-center justify-center">
      <svg viewBox="0 0 110 110" className="w-full h-full -rotate-90">
        <circle cx="55" cy="55" r={radius} fill="none" stroke="#1c2231" strokeWidth="9" />
        <circle
          cx="55"
          cy="55"
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-extrabold font-mono tabular-nums text-white leading-none">
          {pct}
        </span>
        <span className="text-[10px] font-mono text-slate-400 mt-0.5">/ 100</span>
      </div>
    </div>
  );
};

export const CombinedAnalyzerView: React.FC<CombinedAnalyzerViewProps> = ({
  initialSymbol = 'AAPL',
  initialHoldDays = 14,
  onUpdateTabMeta,
  onOpenTechnical,
  onOpenFundamental,
}) => {
  const [symbolInput, setSymbolInput] = useState(initialSymbol);
  const [activeSymbol, setActiveSymbol] = useState(initialSymbol);
  const [holdDaysInput, setHoldDaysInput] = useState<string>(String(initialHoldDays));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [combined, setCombined] = useState<CombinedAnalysisResult | null>(null);

  const timeTravel = useTimeTravel();
  const activeAsOfMs = getAsOfMs(timeTravel);
  const activeAsOfTz = timeTravel.timezone;

  const parsedHoldDays =
    holdDaysInput.trim() === ''
      ? 14
      : Math.max(0, Math.min(365, parseInt(holdDaysInput, 10) || 0));
  const holdHorizon = resolveHoldingDuration(parsedHoldDays);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const onUpdateTabMetaRef = useRef(onUpdateTabMeta);
  onUpdateTabMetaRef.current = onUpdateTabMeta;
  const lastInitialRef = useRef<{ sym: string; days: number }>({
    sym: initialSymbol,
    days: initialHoldDays,
  });

  const runAnalysis = useCallback(
    async (rawSym: string, days: number, forceRefresh = false) => {
      const clean = rawSym.trim().toUpperCase();
      if (!clean) return;

      const seq = ++seqRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);

      try {
        const tt = asOfPayload(timeTravel);
        if (tt.asOf != null && tt.asOf > Date.now()) {
          setError('Backtest as-of date/time cannot be in the future.');
          setLoading(false);
          return;
        }
        const params = new URLSearchParams({
          symbol: clean,
          days: String(days),
        });
        if (forceRefresh) params.set('refresh', '1');
        if (tt.asOf != null) {
          params.set('asOf', String(tt.asOf));
          params.set('asOfTimezone', tt.asOfTimezone);
        }

        const res = await fetch(`/api/combined/analyze?${params.toString()}`, {
          signal: controller.signal,
        });
        const json = await safeReadJsonResponse<{ combined?: CombinedAnalysisResult; error?: string }>(res);
        if (seq !== seqRef.current || controller.signal.aborted) return;

        if (!res.ok || !json?.combined) {
          setError(json?.error || `Could not complete combined analysis for ${clean}.`);
        } else {
          setCombined(json.combined);
          setActiveSymbol(json.combined.symbol);
          setSymbolInput(json.combined.symbol);
          onUpdateTabMetaRef.current?.(
            `${json.combined.symbol} · ${json.combined.holdLabel}`,
            json.combined.symbol,
            json.combined.holdDays
          );
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || seq !== seqRef.current) return;
        setError(err?.message || 'Failed to load combined stock analysis.');
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeAsOfMs, activeAsOfTz]
  );

  // Sync if tab props update externally
  useEffect(() => {
    const cleanInit = (initialSymbol || 'AAPL').trim().toUpperCase();
    if (
      cleanInit !== lastInitialRef.current.sym ||
      initialHoldDays !== lastInitialRef.current.days
    ) {
      lastInitialRef.current = { sym: cleanInit, days: initialHoldDays };
      setSymbolInput(cleanInit);
      setActiveSymbol(cleanInit);
      setHoldDaysInput(String(initialHoldDays));
      void runAnalysis(cleanInit, initialHoldDays, false);
    }
  }, [initialSymbol, initialHoldDays, runAnalysis]);

  // Trigger on mount and whenever hold days or Time Travel changes
  useEffect(() => {
    void runAnalysis(activeSymbol || initialSymbol, parsedHoldDays, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsedHoldDays, activeAsOfMs, activeAsOfTz]);

  useEffect(() => {
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
    };
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!symbolInput.trim()) return;
    void runAnalysis(symbolInput, parsedHoldDays, false);
  };

  const handlePresetDays = (days: number) => {
    setHoldDaysInput(String(days));
  };

  const tech = combined?.technical;
  const fund = combined?.fundamental;

  const coreRatioFields = fund
    ? [
        ...fund.pillars.valuation.slice(0, 4),
        ...fund.pillars.profitability.slice(0, 4),
        ...fund.pillars.growth.slice(0, 3),
        ...fund.pillars.financialHealth.slice(0, 3),
        ...fund.pillars.management.slice(0, 2),
      ]
    : [];

  return (
    <div className="space-y-4">
      {/* Control Header */}
      <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={symbolInput}
                onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
                placeholder="US Stock Ticker (e.g. AAPL, NVDA)"
                data-testid="combined-ticker-input"
                className="w-full pl-8 pr-3 py-2 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              data-testid="combined-analyze-submit"
              className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              {loading ? 'Analyzing...' : 'Analyze Both'}
            </button>
            <button
              type="button"
              onClick={() => runAnalysis(activeSymbol || symbolInput, parsedHoldDays, true)}
              disabled={loading}
              title="Force fresh market & financial fetch"
              className="p-2 bg-[#161a24] hover:bg-[#1e2330] border border-[#252b3b] text-slate-300 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </form>

          {/* Quick Stock Chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK_STOCK_TICKERS.map((tk) => (
              <button
                key={tk}
                type="button"
                onClick={() => {
                  setSymbolInput(tk);
                  void runAnalysis(tk, parsedHoldDays, false);
                }}
                className={`px-2 py-1 text-[11px] font-mono rounded border transition-colors cursor-pointer ${
                  activeSymbol === tk
                    ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-semibold'
                    : 'bg-[#0a0c10] border-[#252b3b] text-slate-400 hover:text-white'
                }`}
              >
                {tk}
              </button>
            ))}
          </div>
        </div>

        {/* Hold Position (Days) Control Bar */}
        <div className="pt-2 border-t border-[#1e2330] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-400">
              <Clock className="w-3.5 h-3.5 text-cyan-400" />
              Hold Position (Days):
            </span>
            <input
              type="number"
              min={0}
              max={365}
              value={holdDaysInput}
              onChange={(e) => setHoldDaysInput(e.target.value)}
              data-testid="combined-hold-days-input"
              className="w-20 px-2.5 py-1 bg-[#0a0c10] border border-[#252b3b] rounded text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
            />
            <div className="flex flex-wrap gap-1">
              {HOLD_DAY_PRESETS.map((p) => {
                const active = parsedHoldDays === p.days;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => handlePresetDays(p.days)}
                    className={`px-2 py-1 text-[10px] font-mono rounded border transition-colors cursor-pointer ${
                      active
                        ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-bold'
                        : 'bg-[#0a0c10] border-[#252b3b] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="text-[11px] font-mono text-slate-400">
            Horizon:{' '}
            <span className="text-cyan-300 font-semibold">{holdHorizon.shortLabel}</span>
            {' · '}
            Weights:{' '}
            <span className="text-slate-200">
              {parsedHoldDays <= 3 ? '65% Tech / 35% Fund' : parsedHoldDays <= 21 ? '50% Tech / 50% Fund' : '35% Tech / 65% Fund'}
            </span>
          </div>
        </div>
      </div>

      {error && (
        <div className="bg-rose-500/10 border border-rose-500/40 rounded-xl p-4 flex items-center gap-3 text-xs font-mono text-rose-300">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!combined && loading && (
        <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-10 text-center text-xs font-mono text-slate-400">
          Running dual Regular (Technical) + Fundamental analysis for {symbolInput} ({holdHorizon.shortLabel} hold)...
        </div>
      )}

      {combined && tech && fund && (
        <>
          {/* Unified Combined Verdict Hero Card */}
          <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <CombinedGauge score={combined.combinedScore} />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold font-mono text-white">
                      {combined.symbol}
                    </h2>
                    <span className="text-sm font-medium text-slate-300">{combined.name}</span>
                    <span className="px-2 py-0.5 text-[10px] font-mono rounded bg-[#161a24] border border-[#252b3b] text-slate-300">
                      US STOCK
                    </span>
                  </div>
                  <div className="text-xs font-mono text-slate-400 mt-1">
                    ${formatPrice(combined.price)} · {combined.sector} · {combined.industry}
                    {fund.raw.marketCap ? ` · MCap ${formatCompactCurrency(fund.raw.marketCap)}` : ''}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <span
                      data-testid="combined-verdict-badge"
                      className={`px-2.5 py-1 text-[11px] font-mono font-bold rounded border ${verdictBadgeClass(
                        combined.combinedVerdict
                      )}`}
                    >
                      {combined.combinedVerdict}
                    </span>
                    <span
                      className={`px-2.5 py-1 text-[11px] font-mono font-semibold rounded border ${alignmentBadgeClass(
                        combined.alignmentLabel
                      )}`}
                    >
                      {combined.alignmentLabel}
                    </span>
                    <span className="px-2 py-1 text-[10px] font-mono rounded bg-[#141824] border border-[#252b3b] text-cyan-300">
                      Hold: {combined.holdLabel} ({combined.techWeightPct}% Tech / {combined.fundWeightPct}% Fund)
                    </span>
                  </div>
                </div>
              </div>

              {/* Dual Engine Score Bars */}
              <div className="flex flex-col gap-2 min-w-[260px] flex-1 max-w-sm">
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-2.5">
                  <div className="flex justify-between text-[11px] font-mono mb-1">
                    <span className="text-cyan-300 font-semibold">
                      Regular (Technical) Score ({combined.techWeightPct}%)
                    </span>
                    <span className="text-white font-bold">{combined.technicalScore100} / 100</span>
                  </div>
                  <div className="h-1.5 bg-[#1b2030] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-cyan-400 rounded-full"
                      style={{ width: `${combined.technicalScore100}%` }}
                    />
                  </div>
                </div>
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-2.5">
                  <div className="flex justify-between text-[11px] font-mono mb-1">
                    <span className="text-emerald-300 font-semibold">
                      Fundamental Quality Score ({combined.fundWeightPct}%)
                    </span>
                    <span className="text-white font-bold">{combined.fundamentalScore100} / 100</span>
                  </div>
                  <div className="h-1.5 bg-[#1b2030] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-400 rounded-full"
                      style={{ width: `${combined.fundamentalScore100}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Alignment Summary & Actionable Plan */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2 border-t border-[#1e2330]">
              <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-3">
                <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-cyan-400" /> Dual-Engine Alignment Verdict
                </div>
                <p className="text-xs text-slate-200 leading-relaxed">{combined.alignmentSummary}</p>
              </div>
              <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-3">
                <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 mb-1 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" /> Position Execution Plan ({combined.holdLabel})
                </div>
                <p className="text-xs text-slate-200 leading-relaxed">{combined.actionablePlan}</p>
              </div>
            </div>
          </div>

          {/* Side-by-Side Technical vs Fundamental Deep Cards */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* LEFT: Regular (Technical) Engine */}
            <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-4">
              <div className="flex items-center justify-between gap-2 border-b border-[#1e2330] pb-2.5">
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-cyan-400" />
                  <h3 className="text-sm font-bold font-mono text-white">
                    REGULAR (TECHNICAL) ENGINE
                  </h3>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border ${techSignalClass(
                      tech.signal
                    )}`}
                  >
                    {tech.signal}
                  </span>
                  {onOpenTechnical && (
                    <button
                      type="button"
                      onClick={() => onOpenTechnical(combined.symbol, combined.holdDays)}
                      className="inline-flex items-center gap-1 text-[10px] font-mono text-cyan-400 hover:text-cyan-300 cursor-pointer"
                    >
                      Full Chart <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              {/* Execution & Stats Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-500">CONFIDENCE / GRADE</div>
                  <div className="text-white font-bold mt-0.5">
                    {tech.confidence}% · {tech.grade}
                  </div>
                </div>
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-500">ORDER ACTION</div>
                  <div className="text-cyan-300 font-bold mt-0.5 truncate" title={tech.orderExecution?.instruction}>
                    {tech.orderExecution?.instruction || tech.signal}
                  </div>
                </div>
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-500">TP1 / SL / R:R</div>
                  <div className="text-emerald-300 font-bold mt-0.5">
                    {tech.tpPct != null ? `+${tech.tpPct.toFixed(1)}%` : '—'} /{' '}
                    <span className="text-rose-400">
                      {tech.slPct != null ? `-${tech.slPct.toFixed(1)}%` : '—'}
                    </span>{' '}
                    ({tech.riskReward ? `${tech.riskReward.toFixed(1)}:1` : '—'})
                  </div>
                </div>
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-500">WIN RATE / REGIME</div>
                  <div className="text-slate-200 font-bold mt-0.5">
                    {tech.backtest.winRate.toFixed(0)}% ({tech.backtest.tradesCount}t)
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded px-2.5 py-1.5">
                  <span className="text-slate-500">Entry Zone: </span>
                  <span className="text-slate-200">
                    {tech.entryZone
                      ? `$${formatPrice(tech.entryZone.low)}–$${formatPrice(tech.entryZone.high)}`
                      : '—'}
                  </span>
                </div>
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded px-2.5 py-1.5">
                  <span className="text-slate-500">TP1 / TP2: </span>
                  <span className="text-emerald-300">
                    {tech.takeProfit ? `$${formatPrice(tech.takeProfit)}` : '—'}
                    {tech.takeProfit2 ? ` / $${formatPrice(tech.takeProfit2)}` : ''}
                  </span>
                </div>
                <div className="bg-[#0a0c10] border border-[#1e2330] rounded px-2.5 py-1.5">
                  <span className="text-slate-500">Stop Loss: </span>
                  <span className="text-rose-400">
                    {tech.stopLoss ? `$${formatPrice(tech.stopLoss)}` : '—'}
                  </span>
                </div>
              </div>

              {/* Embedded Price Chart */}
              <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-2">
                <CandleChart
                  data={tech.indicators}
                  fib={tech.fib}
                  vp={tech.vp}
                  entryZone={tech.entryZone}
                  height={310}
                />
              </div>

              {/* Key Technical Reasons & Warnings */}
              <div className="space-y-1.5 text-xs">
                <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500">
                  Technical Drivers ({tech.timeframe.toUpperCase()} · {tech.setupType})
                </div>
                <ul className="space-y-1">
                  {tech.reasons.slice(0, 5).map((r, i) => (
                    <li key={i} className="text-slate-300 flex items-start gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />
                      <span>{r}</span>
                    </li>
                  ))}
                  {tech.warnings.slice(0, 3).map((w, i) => (
                    <li key={`w-${i}`} className="text-amber-300 flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* RIGHT: Fundamental Quality Engine */}
            <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-4">
              <div className="flex items-center justify-between gap-2 border-b border-[#1e2330] pb-2.5">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <h3 className="text-sm font-bold font-mono text-white">
                    FUNDAMENTAL ENGINE ({fund.benchmarkLabel})
                  </h3>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border ${
                      fund.explanation.verdictClass.includes('BUY')
                        ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/15'
                        : fund.explanation.verdictClass === 'NEUTRAL'
                        ? 'text-amber-200 border-amber-500/40 bg-amber-500/15'
                        : 'text-rose-300 border-rose-500/40 bg-rose-500/15'
                    }`}
                  >
                    {fund.explanation.verdictClass}
                  </span>
                  {onOpenFundamental && (
                    <button
                      type="button"
                      onClick={() => onOpenFundamental(combined.symbol)}
                      className="inline-flex items-center gap-1 text-[10px] font-mono text-emerald-400 hover:text-emerald-300 cursor-pointer"
                    >
                      Full Statements <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              {/* 5 Category Score Breakdown */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono">
                {[
                  { label: 'Profitability', c: fund.categories.profitability },
                  { label: 'Growth', c: fund.categories.growth },
                  { label: 'Health', c: fund.categories.financialHealth },
                  { label: 'Valuation', c: fund.categories.valuation },
                  { label: 'Mgmt', c: fund.categories.management },
                ].map((item) => (
                  <div key={item.label} className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-2">
                    <div className="text-[10px] text-slate-400">{item.label}</div>
                    <div className="text-sm font-bold text-white mt-0.5">
                      {item.c.score}/{item.c.maxScore}
                    </div>
                    <div className="h-1 bg-[#1b2030] rounded-full overflow-hidden mt-1">
                      <div
                        className={`h-full rounded-full ${
                          item.c.pct >= 70
                            ? 'bg-emerald-400'
                            : item.c.pct >= 50
                            ? 'bg-amber-400'
                            : 'bg-rose-500'
                        }`}
                        style={{ width: `${item.c.pct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              {/* Core Ratios Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                {coreRatioFields.map((field) => (
                  <div
                    key={field.key}
                    className={`rounded-lg p-2 border ${
                      field.sentiment === 'strong'
                        ? 'border-emerald-500/30 bg-emerald-500/[0.04]'
                        : field.sentiment === 'weak'
                        ? 'border-rose-500/30 bg-rose-500/[0.04]'
                        : 'border-[#1e2330] bg-[#0a0c10]'
                    }`}
                  >
                    <div className="text-[10px] text-slate-400 truncate" title={field.label}>
                      {field.label}
                    </div>
                    <div
                      className={`text-sm font-bold mt-0.5 ${
                        field.sentiment === 'strong'
                          ? 'text-emerald-400'
                          : field.sentiment === 'weak'
                          ? 'text-rose-400'
                          : field.sentiment === 'average'
                          ? 'text-amber-300'
                          : 'text-slate-500'
                      }`}
                    >
                      {field.formatted}
                    </div>
                  </div>
                ))}
              </div>

              {/* AI Explanation Highlights */}
              <div className="bg-[#0a0c10] border border-[#1e2330] rounded-lg p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                  <span>
                    MOAT:{' '}
                    <strong className="text-white">{fund.competitiveAdvantage.moatRating}</strong>
                  </span>
                  <span>
                    LATEST PERIOD:{' '}
                    <strong className="text-slate-200">
                      {fund.raw.latestQuarterlyPeriod || fund.raw.latestAnnualPeriod || 'N/A'}
                    </strong>
                  </span>
                  <span>COVERAGE: {fund.dataCoveragePct}%</span>
                </div>
                <p className="text-slate-200 leading-relaxed">{fund.explanation.overallVerdict}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <div>
                    <div className="text-[10px] font-mono text-emerald-400 uppercase mb-1">
                      Fundamental Strengths
                    </div>
                    <ul className="space-y-1 text-[11px] text-slate-300">
                      {fund.explanation.biggestStrengths.slice(0, 3).map((s, i) => (
                        <li key={i} className="flex items-start gap-1">
                          <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0 mt-0.5" />
                          <span>{s}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="text-[10px] font-mono text-rose-400 uppercase mb-1">
                      Weaknesses & Risks
                    </div>
                    <ul className="space-y-1 text-[11px] text-slate-300">
                      {fund.explanation.biggestWeaknesses.slice(0, 3).map((w, i) => (
                        <li key={i} className="flex items-start gap-1">
                          <XCircle className="w-3 h-3 text-rose-400 shrink-0 mt-0.5" />
                          <span>{w}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Peer Comparison Snapshot */}
          {fund.peers.length > 0 && (
            <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-3">
              <div className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider">
                Industry Competitors ({combined.sector})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs font-mono">
                  <thead>
                    <tr className="border-b border-[#1e2330] text-[10px] text-slate-500 uppercase">
                      <th className="py-2 pr-3">Ticker</th>
                      <th className="py-2 pr-3">Company</th>
                      <th className="py-2 pr-3">Price</th>
                      <th className="py-2 pr-3">P/E</th>
                      <th className="py-2 pr-3">Gross Mgn</th>
                      <th className="py-2 pr-3">ROIC</th>
                      <th className="py-2 pr-3">Rev Gr YoY</th>
                      <th className="py-2 pr-3">Fund Score</th>
                      <th className="py-2">Verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fund.peers.map((p) => (
                      <tr
                        key={p.symbol}
                        onClick={() => {
                          setSymbolInput(p.symbol);
                          void runAnalysis(p.symbol, parsedHoldDays, false);
                        }}
                        className="border-b border-[#141824] hover:bg-[#141824] cursor-pointer"
                      >
                        <td className="py-2 pr-3 font-bold text-cyan-300">{p.symbol}</td>
                        <td className="py-2 pr-3 text-slate-300 max-w-[180px] truncate">{p.name}</td>
                        <td className="py-2 pr-3 text-white">
                          {p.price != null ? `$${formatPrice(p.price)}` : '—'}
                        </td>
                        <td className="py-2 pr-3 text-slate-300">
                          {p.peRatio != null ? `${p.peRatio.toFixed(1)}x` : '—'}
                        </td>
                        <td className="py-2 pr-3 text-slate-300">
                          {p.grossMarginPct != null ? `${p.grossMarginPct.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-2 pr-3 text-slate-300">
                          {p.roicPct != null ? `${p.roicPct.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-2 pr-3 text-slate-300">
                          {p.revenueGrowthYoYPct != null
                            ? `${p.revenueGrowthYoYPct >= 0 ? '+' : ''}${p.revenueGrowthYoYPct.toFixed(1)}%`
                            : '—'}
                        </td>
                        <td className="py-2 pr-3 font-bold text-emerald-300">{p.fundamentalScore}/100</td>
                        <td className="py-2 text-slate-300">{p.verdictClass}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
