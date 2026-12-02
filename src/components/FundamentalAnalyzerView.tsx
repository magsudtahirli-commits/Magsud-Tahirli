import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AnnualFinancialPoint,
  FundamentalAnalysisResult,
  FundamentalMetricField,
  MetricSentiment,
  QuarterlyFinancialPoint,
} from '../types/fundamental';
import { formatCompactCurrency } from '../engine/fundamentalEngine';
import { safeReadJsonResponse } from '../engine/streamUtils';
import {
  Search,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  TrendingUp,
  Scale,
  Users,
  Award,
  BarChart3,
  Clock,
  Info,
} from 'lucide-react';

interface FundamentalAnalyzerViewProps {
  initialSymbol?: string;
  onUpdateTabTitle?: (title: string, symbol: string) => void;
}

const QUICK_TICKERS = ['AAPL', 'NVDA', 'MSFT', 'TSLA', 'AMZN', 'JPM', 'PLD', 'RIVN'];

function sentimentTextClass(s: MetricSentiment): string {
  if (s === 'strong') return 'text-emerald-400';
  if (s === 'weak') return 'text-rose-400';
  if (s === 'average') return 'text-amber-300';
  return 'text-slate-500';
}

function sentimentBorderClass(s: MetricSentiment): string {
  if (s === 'strong') return 'border-emerald-500/25 bg-emerald-500/[0.03]';
  if (s === 'weak') return 'border-rose-500/25 bg-rose-500/[0.03]';
  if (s === 'average') return 'border-white/[0.07] bg-[#090d14]';
  return 'border-white/[0.05] bg-[#080b10]';
}

function sentimentLabel(s: MetricSentiment): string {
  if (s === 'strong') return 'Strong';
  if (s === 'weak') return 'Weak';
  if (s === 'average') return 'Average';
  return 'Unavailable';
}

function basisLabel(basis: FundamentalMetricField['basis']): string {
  if (basis === 'forward') return 'Forward Est.';
  if (basis === 'trailing') return 'Trailing';
  if (basis === 'historical') return 'Historical';
  if (basis === 'derived') return 'Derived';
  return 'Point-in-Time';
}

function verdictStyle(verdict: FundamentalAnalysisResult['explanation']['verdictClass']): string {
  if (verdict === 'STRONG BUY CANDIDATE' || verdict === 'BUY CANDIDATE') {
    return 'text-emerald-300 border-emerald-500/35 bg-emerald-500/10';
  }
  if (verdict === 'NEUTRAL') {
    return 'text-amber-200 border-amber-500/35 bg-amber-500/10';
  }
  return 'text-rose-300 border-rose-500/35 bg-rose-500/10';
}

function scoreColorHex(score: number): string {
  if (score >= 80) return '#34d399';
  if (score >= 70) return '#6ee7b7';
  if (score >= 60) return '#fcd34d';
  if (score >= 40) return '#fb923c';
  return '#fb7185';
}

const ScoreGauge: React.FC<{ score: number }> = ({ score }) => {
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const pct = Math.max(0, Math.min(100, score));
  const strokeDashoffset = circumference * (1 - pct / 100);
  const color = scoreColorHex(pct);

  return (
    <div className="relative w-28 h-28 shrink-0 flex items-center justify-center">
      <svg viewBox="0 0 110 110" className="w-full h-full -rotate-90">
        <circle
          cx="55"
          cy="55"
          r={radius}
          fill="none"
          stroke="#182030"
          strokeWidth="8.5"
        />
        <circle
          cx="55"
          cy="55"
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth="8.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold font-mono tabular-nums text-white leading-none">
          {pct.toFixed(0)}
        </span>
        <span className="text-[10.5px] font-mono text-slate-400 mt-1">/ 100</span>
      </div>
    </div>
  );
};

const HistoricalFinancialsChart: React.FC<{
  annual: AnnualFinancialPoint[];
  quarterly: QuarterlyFinancialPoint[];
  currency: string;
}> = ({ annual, quarterly, currency }) => {
  const [mode, setMode] = useState<'annual' | 'quarterly'>('annual');

  const points =
    mode === 'annual'
      ? annual.map((a) => ({
          label: String(a.fiscalYear),
          revenue: a.revenue,
          netIncome: a.netIncome,
          fcf: a.freeCashFlow,
        }))
      : quarterly.map((q) => ({
          label: q.period.slice(0, 7),
          revenue: q.revenue,
          netIncome: q.netIncome,
          fcf: q.freeCashFlow,
        }));

  const validPoints = points.filter(
    (p) => p.revenue !== null || p.netIncome !== null || p.fcf !== null
  );

  if (validPoints.length === 0) {
    return (
      <div className="p-4 bg-[#090d14] border border-white/[0.07] rounded-xl text-xs text-slate-500">
        No multi-period income or cash flow history available for charting.
      </div>
    );
  }

  const allVals: number[] = [];
  for (const p of validPoints) {
    if (p.revenue !== null) allVals.push(p.revenue);
    if (p.netIncome !== null) allVals.push(p.netIncome);
    if (p.fcf !== null) allVals.push(p.fcf);
  }
  const minVal = Math.min(0, ...allVals);
  const maxVal = Math.max(1, ...allVals);
  const span = Math.max(1, maxVal - minVal);

  const chartW = 560;
  const chartH = 190;
  const padL = 62;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const zeroY = padT + ((maxVal - 0) / span) * plotH;
  const groupW = plotW / validPoints.length;
  const barW = Math.min(18, Math.max(6, (groupW - 10) / 3));

  const yPos = (v: number) => padT + ((maxVal - v) / span) * plotH;

  return (
    <div className="p-4 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h4 className="text-xs font-semibold text-slate-100">
            Historical Revenue, Net Income &amp; FCF
          </h4>
          <div className="flex items-center gap-3 text-[11px] text-slate-400">
            <span className="text-cyan-400">■ Revenue</span>
            <span className="text-emerald-400">■ Net Income</span>
            <span className="text-amber-400">■ Free Cash Flow</span>
          </div>
        </div>
        <div className="inline-flex items-center gap-1 p-0.5 bg-[#080b10] border border-white/[0.08] rounded-lg">
          <button
            type="button"
            onClick={() => setMode('annual')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
              mode === 'annual' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Annual
          </button>
          <button
            type="button"
            onClick={() => setMode('quarterly')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
              mode === 'quarterly' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Quarterly
          </button>
        </div>
      </div>

      <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full h-48 overflow-visible">
        {[0, 0.5, 1].map((frac, idx) => {
          const val = maxVal - frac * span;
          const y = padT + frac * plotH;
          return (
            <g key={idx}>
              <line x1={padL} x2={chartW - padR} y1={y} y2={y} stroke="#1c2231" strokeDasharray="3,3" />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-500 text-[9px] font-mono"
              >
                {formatCompactCurrency(val, currency)}
              </text>
            </g>
          );
        })}
        <line x1={padL} x2={chartW - padR} y1={zeroY} y2={zeroY} stroke="#334155" strokeWidth="1" />

        {validPoints.map((pt, i) => {
          const cx = padL + i * groupW + groupW / 2;
          const series: { val: number | null; fill: string; offset: number; name: string }[] = [
            { val: pt.revenue, fill: '#22d3ee', offset: -barW * 1.15, name: 'Revenue' },
            { val: pt.netIncome, fill: pt.netIncome !== null && pt.netIncome < 0 ? '#fb7185' : '#34d399', offset: 0, name: 'Net Income' },
            { val: pt.fcf, fill: pt.fcf !== null && pt.fcf < 0 ? '#f97316' : '#fbbf24', offset: barW * 1.15, name: 'FCF' },
          ];
          return (
            <g key={pt.label}>
              {series.map((s) => {
                if (s.val === null) return null;
                const yVal = yPos(s.val);
                const top = Math.min(yVal, zeroY);
                const height = Math.max(2, Math.abs(zeroY - yVal));
                return (
                  <rect
                    key={s.name}
                    x={cx + s.offset - barW / 2}
                    y={top}
                    width={barW}
                    height={height}
                    rx="1.5"
                    fill={s.fill}
                    opacity={0.9}
                  >
                    <title>{`${pt.label} ${s.name}: ${formatCompactCurrency(s.val, currency)}`}</title>
                  </rect>
                );
              })}
              <text
                x={cx}
                y={chartH - 8}
                textAnchor="middle"
                className="fill-slate-400 text-[9.5px] font-mono"
              >
                {pt.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

const MarginConsistencyChart: React.FC<{ annual: AnnualFinancialPoint[] }> = ({ annual }) => {
  const pts = annual.filter(
    (a) =>
      a.grossMarginPct !== null ||
      a.operatingMarginPct !== null ||
      a.netMarginPct !== null ||
      a.roicPct !== null
  );

  if (pts.length < 2) {
    return (
      <div className="p-4 bg-[#0d1118] border border-white/[0.08] rounded-xl text-xs text-slate-500 flex items-center justify-center">
        Multi-year margin &amp; ROIC series requires at least 2 annual statements.
      </div>
    );
  }

  const allVals: number[] = [];
  for (const p of pts) {
    if (p.grossMarginPct !== null) allVals.push(p.grossMarginPct);
    if (p.operatingMarginPct !== null) allVals.push(p.operatingMarginPct);
    if (p.netMarginPct !== null) allVals.push(p.netMarginPct);
    if (p.roicPct !== null) allVals.push(p.roicPct);
  }
  const minVal = Math.min(0, Math.floor(Math.min(...allVals) / 5) * 5);
  const maxVal = Math.max(15, Math.ceil(Math.max(...allVals) / 5) * 5);
  const span = Math.max(10, maxVal - minVal);

  const w = 560;
  const h = 190;
  const padL = 44;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const xPos = (idx: number) =>
    pts.length === 1 ? padL + plotW / 2 : padL + (idx / (pts.length - 1)) * plotW;
  const yPos = (val: number) => padT + ((maxVal - val) / span) * plotH;

  const lines: { key: keyof AnnualFinancialPoint; label: string; color: string }[] = [
    { key: 'grossMarginPct', label: 'Gross Margin', color: '#22d3ee' },
    { key: 'operatingMarginPct', label: 'Operating Margin', color: '#34d399' },
    { key: 'netMarginPct', label: 'Net Margin', color: '#a78bfa' },
    { key: 'roicPct', label: 'ROIC', color: '#fbbf24' },
  ];

  return (
    <div className="p-4 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-slate-100">
          Margin &amp; ROIC Consistency (%)
        </h4>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
          {lines.map((l) => (
            <span key={l.key} style={{ color: l.color }}>
              ● {l.label}
            </span>
          ))}
        </div>
      </div>

      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-48 overflow-visible">
        {[0, 0.5, 1].map((frac, idx) => {
          const val = maxVal - frac * span;
          const y = padT + frac * plotH;
          return (
            <g key={idx}>
              <line x1={padL} x2={w - padR} y1={y} y2={y} stroke="#1c2231" strokeDasharray="3,3" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="fill-slate-500 text-[9px] font-mono">
                {val.toFixed(0)}%
              </text>
            </g>
          );
        })}

        {lines.map((l) => {
          const validCoords = pts
            .map((p, idx) => {
              const v = p[l.key];
              return typeof v === 'number' && Number.isFinite(v)
                ? { x: xPos(idx), y: yPos(v), val: v, yr: p.fiscalYear }
                : null;
            })
            .filter((c): c is { x: number; y: number; val: number; yr: number } => c !== null);

          if (validCoords.length === 0) return null;
          const pathD = validCoords
            .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
            .join(' ');

          return (
            <g key={l.key}>
              {validCoords.length >= 2 && (
                <path d={pathD} fill="none" stroke={l.color} strokeWidth="2" />
              )}
              {validCoords.map((c) => (
                <circle key={`${l.key}-${c.yr}`} cx={c.x} cy={c.y} r="3.2" fill={l.color}>
                  <title>{`${c.yr} ${l.label}: ${c.val.toFixed(1)}%`}</title>
                </circle>
              ))}
            </g>
          );
        })}

        {pts.map((p, idx) => (
          <text
            key={p.fiscalYear}
            x={xPos(idx)}
            y={h - 8}
            textAnchor="middle"
            className="fill-slate-400 text-[9.5px] font-mono"
          >
            {p.fiscalYear}
          </text>
        ))}
      </svg>
    </div>
  );
};

const PillarCard: React.FC<{
  title: string;
  icon: React.ReactNode;
  scoreDetail?: { score: number; maxScore: number; pct: number };
  fields: FundamentalMetricField[];
}> = ({ title, icon, scoreDetail, fields }) => (
  <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3.5 min-w-0">
    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-white/[0.07]">
      <div className="flex items-center gap-2">
        {icon}
        <h3 className="text-sm font-semibold text-white">{title}</h3>
      </div>
      {scoreDetail && (
        <span className="text-xs font-mono font-semibold tabular-nums text-cyan-300">
          {scoreDetail.score.toFixed(1)} / {scoreDetail.maxScore} ({scoreDetail.pct.toFixed(0)}%)
        </span>
      )}
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
      {fields.map((f) => (
        <div
          key={f.key}
          className={`p-3 rounded-lg border flex flex-col gap-1 ${sentimentBorderClass(f.sentiment)}`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300 truncate">{f.label}</span>
            <span className="text-[10.5px] text-slate-500 shrink-0">
              {basisLabel(f.basis)}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2 mt-0.5">
            <span className={`text-base font-bold font-mono tabular-nums ${sentimentTextClass(f.sentiment)}`}>
              {f.formatted}
            </span>
            <span className={`text-[11px] font-medium ${sentimentTextClass(f.sentiment)}`}>
              {sentimentLabel(f.sentiment)}
            </span>
          </div>
          {(f.note || f.unavailableReason) && (
            <span className="text-[11px] text-slate-500 leading-snug mt-0.5">
              {f.unavailableReason || f.note}
            </span>
          )}
        </div>
      ))}
    </div>
  </section>
);

export const FundamentalAnalyzerView: React.FC<FundamentalAnalyzerViewProps> = ({
  initialSymbol = 'AAPL',
  onUpdateTabTitle,
}) => {
  const [inputSymbol, setInputSymbol] = useState(initialSymbol);
  const [currentSymbol, setCurrentSymbol] = useState(initialSymbol);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<FundamentalAnalysisResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastRequestedSymbolRef = useRef<string | null>(null);
  const onUpdateTabTitleRef = useRef(onUpdateTabTitle);
  onUpdateTabTitleRef.current = onUpdateTabTitle;

  const runAnalysis = useCallback(
    async (rawSym: string, forceRefresh = false) => {
      const clean = rawSym.trim().toUpperCase();
      if (!clean) return;

      lastRequestedSymbolRef.current = clean;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setCurrentSymbol(clean);
      setInputSymbol(clean);
      setLoading(true);
      setError(null);
      onUpdateTabTitleRef.current?.(`${clean} · Fundamentals`, clean);

      try {
        const res = await fetch(
          `/api/fundamental/analyze?symbol=${encodeURIComponent(clean)}${forceRefresh ? '&refresh=1' : ''}`,
          { signal: controller.signal }
        );
        const json = await safeReadJsonResponse<{ analysis?: FundamentalAnalysisResult; error?: string }>(res);
        if (!res.ok || !json?.analysis) {
          throw new Error(json?.error || `Failed to load fundamental data for ${clean}`);
        }
        setAnalysis(json.analysis);
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          setError(err?.message || `Unable to retrieve fundamentals for ${clean}`);
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    const cleanInit = initialSymbol.trim().toUpperCase();
    if (cleanInit && lastRequestedSymbolRef.current !== cleanInit) {
      void runAnalysis(cleanInit);
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [initialSymbol, runAnalysis]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runAnalysis(inputSymbol);
  };

  const raw = analysis?.raw;

  return (
    <div className="flex flex-col gap-5 min-w-0">
      {/* Search Bar & Quick Tickers */}
      <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3.5 min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-semibold text-white tracking-tight">
              Fundamental Stock Analyzer
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              6-pillar institutional research · Valuation, Profitability, Growth, Health, Ownership &amp; Competitive Moat
            </p>
          </div>

          <form onSubmit={handleSubmit} className="flex items-center gap-2 w-full lg:w-auto">
            <div className="relative flex-1 lg:w-64">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                data-testid="fundamental-ticker-input"
                value={inputSymbol}
                onChange={(e) => setInputSymbol(e.target.value.toUpperCase())}
                placeholder="Enter ticker (AAPL, NVDA, JPM)..."
                className="h-9 w-full pl-9 pr-3 bg-[#080b10] border border-white/[0.08] rounded-lg text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400/60"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="h-9 px-4 bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 rounded-lg text-xs font-semibold text-slate-950 whitespace-nowrap shrink-0 cursor-pointer transition-colors shadow-sm shadow-cyan-500/20"
            >
              {loading ? 'Analyzing...' : 'Analyze'}
            </button>
            <button
              type="button"
              onClick={() => void runAnalysis(currentSymbol, true)}
              disabled={loading}
              title="Refresh live filings & quotes"
              className="h-9 w-9 flex items-center justify-center bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.08] rounded-lg text-slate-300 cursor-pointer disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-cyan-400' : ''}`} />
            </button>
          </form>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-white/[0.06]">
          <span className="text-xs text-slate-500 mr-1">Quick Tickers:</span>
          {QUICK_TICKERS.map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => void runAnalysis(sym)}
              className={`h-7 px-2.5 rounded-md text-xs font-mono border transition-colors cursor-pointer ${
                currentSymbol === sym
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200 font-semibold'
                  : 'bg-[#080b10] border-white/[0.07] text-slate-300 hover:border-white/[0.18]'
              }`}
            >
              {sym}
            </button>
          ))}
        </div>
      </section>

      {error && (
        <div className="p-3.5 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !analysis && (
        <div className="p-10 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col items-center justify-center gap-2.5">
          <RefreshCw className="w-6 h-6 text-cyan-400 animate-spin" />
          <p className="text-xs text-slate-300">
            Retrieving live statements, SEC EDGAR 10-K history &amp; peer benchmarks for {currentSymbol}...
          </p>
        </div>
      )}

      {analysis && raw && (
        <>
          {/* Top Overview + Score Gauge + 5-Category Bars */}
          <section className="p-5 sm:p-6 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-5 min-w-0">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
              <div className="flex items-start gap-5 min-w-0">
                <ScoreGauge score={analysis.totalScore} />
                <div className="flex flex-col gap-2 min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                      <span className="font-mono">{raw.symbol}</span> · {raw.name}
                    </h3>
                    <span className={`px-2.5 py-0.5 rounded-md border text-[11px] font-semibold ${verdictStyle(analysis.explanation.verdictClass)}`}>
                      {analysis.explanation.verdictClass}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-mono text-slate-300 tabular-nums">
                    <span className="text-white font-bold">
                      {raw.price !== null ? `${raw.currency === 'USD' ? '$' : `${raw.currency} `}${raw.price.toFixed(2)}` : 'Price N/A'}
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>Mkt Cap {formatCompactCurrency(raw.marketCap, raw.currency)}</span>
                    <span className="text-slate-600">·</span>
                    <span>EV {formatCompactCurrency(raw.enterpriseValue, raw.currency)}</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-cyan-300 font-semibold">
                      {analysis.classification} ({analysis.totalScore.toFixed(1)}/100)
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-400">
                    <span>{raw.sector || 'Sector N/A'}</span>
                    <span className="text-slate-600">·</span>
                    <span>{raw.industry || 'Industry N/A'}</span>
                    <span className="text-slate-600">·</span>
                    <span>{raw.country || 'Country N/A'}</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-300">Benchmark: {analysis.benchmarkLabel}</span>
                  </div>
                </div>
              </div>

              {/* 5-Category Weighted Breakdown */}
              <div className="grid grid-cols-1 sm:grid-cols-5 lg:grid-cols-1 gap-2.5 lg:w-72 shrink-0">
                {[
                  { label: 'Profitability', cat: analysis.categories.profitability },
                  { label: 'Growth', cat: analysis.categories.growth },
                  { label: 'Financial Health', cat: analysis.categories.financialHealth },
                  { label: 'Valuation', cat: analysis.categories.valuation },
                  { label: 'Management & Ownership', cat: analysis.categories.management },
                ].map(({ label, cat }) => (
                  <div key={label} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300 truncate">{label}</span>
                      <span className="font-mono text-white font-semibold tabular-nums">
                        {cat.score.toFixed(1)}/{cat.maxScore}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-[#080b10] rounded-full overflow-hidden">
                      <div
                        className="h-full transition-all rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(0, cat.pct))}%`,
                          backgroundColor: scoreColorHex(cat.pct),
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Data Provenance & Freshness Strip */}
            <div className="pt-3 border-t border-white/[0.07] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="inline-flex items-center gap-1.5 text-slate-300 font-mono">
                  <Clock className="w-3.5 h-3.5 text-cyan-400" />
                  Latest Quarter: {raw.latestQuarterlyPeriod || 'N/A'} · Annual FY: {raw.latestAnnualPeriod || 'N/A'}
                </span>
                <span>Sources: {raw.sources.join(', ') || 'Yahoo Finance'}</span>
                <span className="font-mono tabular-nums">Coverage: {analysis.dataCoveragePct}%</span>
              </div>
              <span className="font-mono tabular-nums text-[11px]">
                Fetched: {new Date(raw.fetchedAt).toLocaleString()}
              </span>
            </div>

            {analysis.missingMetrics.length > 0 && (
              <div className="px-3.5 py-2.5 bg-[#090d14] border border-white/[0.06] rounded-lg text-xs text-slate-400 flex items-start gap-2">
                <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Unavailable / Excluded Metrics ({analysis.missingMetrics.length}):{' '}
                  <span className="text-slate-300">{analysis.missingMetrics.join(' · ')}</span> — never treated as zero in scoring.
                </span>
              </div>
            )}
          </section>

          {/* AI Analysis & Institutional Research Explanation */}
          <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-4 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.07]">
              <h3 className="text-sm font-semibold text-white">
                AI Fundamental Research Verdict &amp; Explanation
              </h3>
              <span className="text-xs text-slate-400">
                Moat Rating: <strong className="text-cyan-300">{analysis.competitiveAdvantage.moatRating}</strong>
              </span>
            </div>

            <p className="text-sm text-slate-200 leading-relaxed">
              {analysis.explanation.overallVerdict}
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3.5 bg-emerald-500/[0.04] border border-emerald-500/20 rounded-xl flex flex-col gap-2">
                <h4 className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Biggest Strengths</span>
                </h4>
                <ul className="flex flex-col gap-1.5 text-xs text-slate-200 leading-relaxed">
                  {analysis.explanation.biggestStrengths.map((s, i) => (
                    <li key={i}>• {s}</li>
                  ))}
                </ul>
              </div>

              <div className="p-3.5 bg-rose-500/[0.04] border border-rose-500/20 rounded-xl flex flex-col gap-2">
                <h4 className="text-xs font-semibold text-rose-300 flex items-center gap-1.5">
                  <XCircle className="w-4 h-4" />
                  <span>Biggest Weaknesses</span>
                </h4>
                <ul className="flex flex-col gap-1.5 text-xs text-slate-200 leading-relaxed">
                  {analysis.explanation.biggestWeaknesses.map((w, i) => (
                    <li key={i}>• {w}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="bg-[#090d14] border border-white/[0.07] rounded-xl grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-white/[0.06] text-xs leading-relaxed">
              <div className="p-3.5 flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <span className="font-semibold text-cyan-300">Financial Health Assessment</span>
                  <p className="text-slate-300">{analysis.explanation.financialHealthAssessment}</p>
                </div>
                <div className="pt-3 border-t border-white/[0.06] flex flex-col gap-1">
                  <span className="font-semibold text-cyan-300">Valuation Assessment</span>
                  <p className="text-slate-300">{analysis.explanation.valuationAssessment}</p>
                </div>
              </div>
              <div className="p-3.5 flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <span className="font-semibold text-cyan-300">Earnings Growth Sustainability</span>
                  <p className="text-slate-300">{analysis.explanation.earningsGrowthSustainability}</p>
                </div>
                <div className="pt-3 border-t border-white/[0.06] flex flex-col gap-1">
                  <span className="font-semibold text-cyan-300">Competitive Advantage &amp; Moat</span>
                  <p className="text-slate-300">{analysis.explanation.competitiveAdvantageAssessment}</p>
                </div>
              </div>
            </div>

            <div className="bg-[#090d14] border border-white/[0.07] rounded-xl grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-white/[0.06] text-xs leading-relaxed">
              <div className="p-3.5 flex flex-col gap-1.5">
                <span className="font-semibold text-amber-300">Potential Financial Risks</span>
                <ul className="flex flex-col gap-1 text-slate-300">
                  {analysis.explanation.potentialRisks.map((risk, i) => (
                    <li key={i}>• {risk}</li>
                  ))}
                </ul>
              </div>
              <div className="p-3.5 flex flex-col gap-1.5">
                <span className="font-semibold text-cyan-300">Industry Competitor Comparison</span>
                <p className="text-slate-300">{analysis.explanation.competitorComparisonSummary}</p>
                <p className="text-[11px] text-slate-500 mt-auto pt-1.5">
                  {analysis.explanation.disclaimer}
                </p>
              </div>
            </div>
          </section>

          {/* Historical Growth & Consistency Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <HistoricalFinancialsChart
              annual={raw.annualHistory}
              quarterly={raw.quarterlyHistory}
              currency={raw.currency}
            />
            <MarginConsistencyChart annual={raw.annualHistory} />
          </div>

          {/* 6 Detailed Metric Pillars (A - F) */}
          <PillarCard
            title="A. Valuation (Trailing vs Forward Estimates)"
            icon={<Scale className="w-4 h-4 text-cyan-400" />}
            scoreDetail={analysis.categories.valuation}
            fields={analysis.pillars.valuation}
          />

          <PillarCard
            title="B. Profitability"
            icon={<BarChart3 className="w-4 h-4 text-emerald-400" />}
            scoreDetail={analysis.categories.profitability}
            fields={analysis.pillars.profitability}
          />

          <div className="flex flex-col gap-4">
            <PillarCard
              title="C. Growth & Earnings Surprises"
              icon={<TrendingUp className="w-4 h-4 text-cyan-400" />}
              scoreDetail={analysis.categories.growth}
              fields={analysis.pillars.growth}
            />

            {raw.earningsSurprises.length > 0 && (
              <div className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3">
                <h4 className="text-xs font-semibold text-slate-200">
                  Quarterly EPS Actual vs Consensus Estimate
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {raw.earningsSurprises.map((q) => {
                    const beat = (q.surprisePct ?? 0) >= 0;
                    return (
                      <div key={q.quarter} className="p-3 bg-[#090d14] border border-white/[0.07] rounded-lg text-xs">
                        <div className="text-[11px] font-mono text-slate-400">{q.quarter}</div>
                        <div className="flex items-baseline justify-between mt-1.5 font-mono tabular-nums">
                          <span className="text-white font-bold">
                            Act: {q.epsActual !== null ? `$${q.epsActual.toFixed(2)}` : 'N/A'}
                          </span>
                          <span className="text-slate-400 text-[11px]">
                            Est: {q.epsEstimate !== null ? `$${q.epsEstimate.toFixed(2)}` : 'N/A'}
                          </span>
                        </div>
                        <div className={`text-[11px] font-mono font-semibold mt-1 tabular-nums ${beat ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {q.surprisePct !== null ? `${q.surprisePct >= 0 ? '+' : ''}${q.surprisePct.toFixed(1)}% Surprise` : 'N/A'}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <PillarCard
            title="D. Financial Health & Balance Sheet"
            icon={<ShieldCheck className="w-4 h-4 text-emerald-400" />}
            scoreDetail={analysis.categories.financialHealth}
            fields={analysis.pillars.financialHealth}
          />

          <PillarCard
            title="E. Management, Ownership & Capital Allocation"
            icon={<Users className="w-4 h-4 text-cyan-400" />}
            scoreDetail={analysis.categories.management}
            fields={analysis.pillars.management}
          />

          {/* F. Competitive Advantage */}
          <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3.5">
            <div className="flex items-center justify-between pb-2.5 border-b border-white/[0.07]">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-amber-400" />
                <h3 className="text-sm font-semibold text-white">
                  F. Competitive Advantage &amp; Economic Moat
                </h3>
              </div>
              <span className="text-xs font-semibold text-cyan-300">
                Moat: {analysis.competitiveAdvantage.moatRating}
              </span>
            </div>

            <div className="bg-[#090d14] border border-white/[0.07] rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06]">
              <div className="p-3.5">
                <div className="text-xs text-slate-400">Gross Margin Consistency</div>
                <div className="text-base font-bold font-mono text-white tabular-nums mt-1">
                  {analysis.competitiveAdvantage.grossMarginConsistencyScore !== null
                    ? `${analysis.competitiveAdvantage.grossMarginConsistencyScore.toFixed(0)} / 100`
                    : 'N/A'}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {analysis.competitiveAdvantage.grossMarginStdDevPct !== null
                    ? `Std Dev: ±${analysis.competitiveAdvantage.grossMarginStdDevPct.toFixed(1)}%`
                    : 'Insufficient multi-year gross margin data'}
                </div>
              </div>

              <div className="p-3.5">
                <div className="text-xs text-slate-400">ROIC Consistency</div>
                <div className="text-base font-bold font-mono text-white tabular-nums mt-1">
                  {analysis.competitiveAdvantage.roicConsistencyScore !== null
                    ? `${analysis.competitiveAdvantage.roicConsistencyScore.toFixed(0)} / 100`
                    : 'N/A'}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {analysis.competitiveAdvantage.roicAvgPct !== null
                    ? `Multi-Year Avg ROIC: ${analysis.competitiveAdvantage.roicAvgPct.toFixed(1)}%`
                    : 'ROIC history unavailable'}
                </div>
              </div>

              <div className="p-3.5">
                <div className="text-xs text-slate-400">Revenue Stability</div>
                <div className="text-base font-bold font-mono text-white tabular-nums mt-1">
                  {analysis.competitiveAdvantage.revenueStabilityScore !== null
                    ? `${analysis.competitiveAdvantage.revenueStabilityScore.toFixed(0)} / 100`
                    : 'N/A'}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  {analysis.competitiveAdvantage.revenueGrowthYearsPositive !== null
                    ? `${analysis.competitiveAdvantage.revenueGrowthYearsPositive} positive growth transitions (${analysis.competitiveAdvantage.revenueYearsObserved} yrs)`
                    : 'Insufficient multi-year revenue'}
                </div>
              </div>
            </div>

            <div className="bg-[#090d14] border border-white/[0.07] rounded-xl grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-white/[0.06] text-xs leading-relaxed">
              <div className="p-3.5">
                <div className="font-semibold text-cyan-300 mb-1">Market Share Trend Proxy</div>
                <p className="text-slate-300">{analysis.competitiveAdvantage.marketShareTrend}</p>
              </div>
              <div className="p-3.5">
                <div className="font-semibold text-amber-300 mb-1">Customer Concentration</div>
                <p className="text-slate-300">{analysis.competitiveAdvantage.customerConcentration}</p>
              </div>
              <div className="p-3.5">
                <div className="font-semibold text-emerald-300 mb-1">Competitive Positioning</div>
                <p className="text-slate-300">{analysis.competitiveAdvantage.competitivePositioning}</p>
              </div>
            </div>
          </section>

          {/* Industry Competitors Comparison Chart & Table */}
          {analysis.peers.length > 0 && (
            <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.07]">
                <h3 className="text-sm font-semibold text-white">
                  Industry Competitor Comparison ({raw.industry || raw.sector || 'Peers'})
                </h3>
                <span className="text-xs text-slate-400">
                  Click any peer to open full analysis
                </span>
              </div>

              {/* Visual Score Comparison Bars */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                {[
                  {
                    symbol: raw.symbol,
                    name: raw.name,
                    score: analysis.totalScore,
                    isTarget: true,
                  },
                  ...analysis.peers.map((p) => ({
                    symbol: p.symbol,
                    name: p.name,
                    score: p.fundamentalScore,
                    isTarget: false,
                  })),
                ].map((item) => (
                  <button
                    key={item.symbol}
                    type="button"
                    onClick={() => !item.isTarget && void runAnalysis(item.symbol)}
                    className={`p-3 rounded-lg border text-left transition-colors ${
                      item.isTarget
                        ? 'bg-cyan-500/[0.08] border-cyan-500/35'
                        : 'bg-[#090d14] border-white/[0.07] hover:border-cyan-500/35 cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="font-bold text-white">
                        {item.symbol} {item.isTarget ? '(Target)' : ''}
                      </span>
                      <span className="font-bold tabular-nums" style={{ color: scoreColorHex(item.score) }}>
                        {item.score.toFixed(1)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-[#121824] rounded-full overflow-hidden mt-2">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(0, item.score))}%`,
                          backgroundColor: scoreColorHex(item.score),
                        }}
                      />
                    </div>
                    <div className="text-[11px] text-slate-400 truncate mt-1.5">{item.name}</div>
                  </button>
                ))}
              </div>

              <div className="overflow-x-auto bg-[#090d14] border border-white/[0.07] rounded-xl">
                <table className="w-full text-left border-collapse min-w-[780px] text-xs">
                  <thead>
                    <tr className="border-b border-white/[0.07] text-[11px] font-medium text-slate-400">
                      <th className="py-2.5 px-3">Company</th>
                      <th className="py-2.5 px-2.5 text-right">Score</th>
                      <th className="py-2.5 px-2.5">Verdict</th>
                      <th className="py-2.5 px-2.5 text-right">Mkt Cap</th>
                      <th className="py-2.5 px-2.5 text-right">P/E</th>
                      <th className="py-2.5 px-2.5 text-right">Fwd P/E</th>
                      <th className="py-2.5 px-2.5 text-right">Gross Mgn</th>
                      <th className="py-2.5 px-2.5 text-right">Op Mgn</th>
                      <th className="py-2.5 px-2.5 text-right">ROIC</th>
                      <th className="py-2.5 px-2.5 text-right">Rev YoY</th>
                      <th className="py-2.5 px-2.5 text-right">Debt/EBITDA</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05] font-mono">
                    <tr className="bg-cyan-500/[0.06]">
                      <td className="py-2.5 px-3 font-bold text-cyan-200">{raw.symbol} (Target)</td>
                      <td className="py-2.5 px-2.5 text-right font-bold tabular-nums text-white">{analysis.totalScore.toFixed(1)}</td>
                      <td className="py-2.5 px-2.5 font-sans text-[11px] font-medium text-cyan-300">{analysis.explanation.verdictClass}</td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-200">{formatCompactCurrency(raw.marketCap, raw.currency)}</td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">{raw.trailingPE !== null ? `${raw.trailingPE.toFixed(1)}x` : 'N/A'}</td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">{raw.forwardPE !== null ? `${raw.forwardPE.toFixed(1)}x` : 'N/A'}</td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">{raw.grossMarginPct !== null ? `${raw.grossMarginPct.toFixed(1)}%` : 'N/A'}</td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">{raw.operatingMarginPct !== null ? `${raw.operatingMarginPct.toFixed(1)}%` : 'N/A'}</td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">{raw.roicPct !== null ? `${raw.roicPct.toFixed(1)}%` : 'N/A'}</td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">{raw.revenueGrowthYoYPct !== null ? `${raw.revenueGrowthYoYPct.toFixed(1)}%` : 'N/A'}</td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums">{raw.debtToEbitda !== null ? `${raw.debtToEbitda.toFixed(2)}x` : 'N/A'}</td>
                    </tr>
                    {analysis.peers.map((p) => (
                      <tr
                        key={p.symbol}
                        onClick={() => void runAnalysis(p.symbol)}
                        className="hover:bg-white/[0.03] cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-3 font-semibold text-white">{p.symbol}</td>
                        <td className="py-2.5 px-2.5 text-right font-bold tabular-nums" style={{ color: scoreColorHex(p.fundamentalScore) }}>
                          {p.fundamentalScore.toFixed(1)}
                        </td>
                        <td className="py-2.5 px-2.5 font-sans text-[11px] text-slate-300">{p.verdictClass}</td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-300">{formatCompactCurrency(p.marketCap)}</td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-300">{p.peRatio !== null ? `${p.peRatio.toFixed(1)}x` : 'N/A'}</td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-300">{p.forwardPE !== null ? `${p.forwardPE.toFixed(1)}x` : 'N/A'}</td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-300">{p.grossMarginPct !== null ? `${p.grossMarginPct.toFixed(1)}%` : 'N/A'}</td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-300">{p.operatingMarginPct !== null ? `${p.operatingMarginPct.toFixed(1)}%` : 'N/A'}</td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-300">{p.roicPct !== null ? `${p.roicPct.toFixed(1)}%` : 'N/A'}</td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-300">{p.revenueGrowthYoYPct !== null ? `${p.revenueGrowthYoYPct.toFixed(1)}%` : 'N/A'}</td>
                        <td className="py-2.5 px-2.5 text-right tabular-nums text-slate-300">{p.debtToEbitda !== null ? `${p.debtToEbitda.toFixed(2)}x` : 'N/A'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
