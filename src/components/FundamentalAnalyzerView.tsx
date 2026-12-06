import React, { useCallback, useEffect, useState } from 'react';
import {
  FundamentalAnalysisResult,
  FundamentalHistoryPoint,
  FundamentalMetricItem,
  FundamentalThesis,
} from '../types/fundamental';
import { formatCompactCurrency } from '../engine/fundamentalEngine';
import {
  Activity,
  Award,
  BarChart3,
  Building2,
  CheckCircle2,
  Clock,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  AlertTriangle,
} from 'lucide-react';

interface FundamentalAnalyzerViewProps {
  initialSymbol?: string;
  onOpenTechnicalAnalyzer?: (symbol: string) => void;
  onUpdateTabMeta?: (title: string, symbol: string) => void;
}

const QUICK_TICKERS = ['AAPL', 'MSFT', 'NVDA', 'JPM', 'LLY', 'O', 'XOM', 'BA'];

function verdictBadgeClasses(verdict: FundamentalAnalysisResult['verdict']): string {
  switch (verdict) {
    case 'STRONG BUY CANDIDATE':
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/45';
    case 'BUY CANDIDATE':
      return 'bg-cyan-500/20 text-cyan-300 border-cyan-500/45';
    case 'NEUTRAL':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/45';
    case 'WEAK':
      return 'bg-orange-500/20 text-orange-300 border-orange-500/45';
    case 'AVOID':
    default:
      return 'bg-rose-500/20 text-rose-300 border-rose-500/45';
  }
}

function metricCardClasses(status: FundamentalMetricItem['status']): string {
  switch (status) {
    case 'positive':
      return 'border-emerald-500/35 bg-emerald-500/[0.06]';
    case 'negative':
      return 'border-rose-500/35 bg-rose-500/[0.06]';
    default:
      return 'border-[#232a3b] bg-[#0a0d14]';
  }
}

function metricValueColor(status: FundamentalMetricItem['status']): string {
  switch (status) {
    case 'positive':
      return 'text-emerald-300';
    case 'negative':
      return 'text-rose-300';
    default:
      return 'text-slate-100';
  }
}

function MiniBarChart({
  title,
  points,
  valueKey,
  formatVal,
  positiveColor = '#10b981',
  negativeColor = '#f43f5e',
}: {
  title: string;
  points: FundamentalHistoryPoint[];
  valueKey: keyof FundamentalHistoryPoint;
  formatVal: (v: number | null) => string;
  positiveColor?: string;
  negativeColor?: string;
}) {
  const validPoints = points.filter((p) => typeof p[valueKey] === 'number');
  if (validPoints.length === 0) {
    return (
      <div className="p-3 rounded-lg bg-[#090c12] border border-[#1f2636] text-[10.5px] font-mono text-slate-500">
        <div className="text-slate-300 font-bold mb-2">{title}</div>
        <div>Historical series unavailable from filing feed.</div>
      </div>
    );
  }

  const values = validPoints.map((p) => Number(p[valueKey] ?? 0));
  const maxAbs = Math.max(1e-6, ...values.map((v) => Math.abs(v)));

  return (
    <div className="p-3 rounded-lg bg-[#090c12] border border-[#1f2636] space-y-2 font-mono">
      <div className="flex items-center justify-between text-[10.5px]">
        <span className="text-slate-200 font-bold">{title}</span>
        <span className="text-cyan-300 font-bold tabular-nums">
          Latest: {formatVal(values[values.length - 1])}
        </span>
      </div>
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${validPoints.length}, minmax(0, 1fr))` }}>
        {validPoints.map((p) => {
          const val = Number(p[valueKey] ?? 0);
          const heightPct = Math.max(10, Math.round((Math.abs(val) / maxAbs) * 100));
          const color = val >= 0 ? positiveColor : negativeColor;
          return (
            <div key={p.period} className="flex flex-col items-center gap-1 min-w-0">
              <span className="text-[9px] text-slate-300 tabular-nums truncate w-full text-center">
                {formatVal(val)}
              </span>
              <div className="w-full h-20 flex items-end justify-center bg-[#06080d] rounded px-1 py-1 border border-[#171d2a]">
                <div
                  className="w-full rounded-sm transition-all"
                  style={{ height: `${heightPct}%`, backgroundColor: color }}
                />
              </div>
              <span className="text-[9px] text-slate-500 truncate w-full text-center">{p.period}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const MetricSectionGrid: React.FC<{
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  items: FundamentalMetricItem[];
}> = ({ title, subtitle, icon, items }) => (
  <section className="bg-[#0e1118] border border-[#1f2533] rounded-xl p-3.5 sm:p-4 space-y-3">
    <div className="flex items-center justify-between gap-2 border-b border-[#1b2230] pb-2">
      <div className="flex items-center gap-2">
        {icon}
        <div>
          <h3 className="text-xs font-bold text-white font-mono">{title}</h3>
          <p className="text-[10px] text-slate-400 font-mono">{subtitle}</p>
        </div>
      </div>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
      {items.map((item) => (
        <div
          key={item.key}
          className={`p-2.5 rounded-lg border transition-colors font-mono flex flex-col justify-between gap-1.5 ${metricCardClasses(
            item.status
          )}`}
        >
          <div className="flex items-start justify-between gap-2">
            <span className="text-[10px] text-slate-300 leading-tight">{item.label}</span>
            <span className="px-1.5 py-0.5 rounded bg-[#141926] border border-[#252e42] text-[8.5px] text-slate-400 shrink-0">
              {item.periodType}
            </span>
          </div>
          <div className={`text-sm sm:text-base font-extrabold tabular-nums ${metricValueColor(item.status)}`}>
            {item.displayValue}
          </div>
          <div className="text-[9.5px] text-slate-400 leading-snug">
            {item.benchmarkNote}
            <span className="block text-[9px] text-slate-500 mt-0.5">{item.periodLabel}</span>
          </div>
        </div>
      ))}
    </div>
  </section>
);

export const FundamentalAnalyzerView: React.FC<FundamentalAnalyzerViewProps> = ({
  initialSymbol = 'AAPL',
  onOpenTechnicalAnalyzer,
  onUpdateTabMeta,
}) => {
  const [symbolInput, setSymbolInput] = useState(initialSymbol);
  const [loading, setLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<FundamentalAnalysisResult | null>(null);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [historyMode, setHistoryMode] = useState<'QUARTERLY' | 'ANNUAL'>('QUARTERLY');

  const loadSymbol = useCallback(
    async (rawSym: string) => {
      const clean = rawSym.trim().toUpperCase();
      if (!clean) return;
      setSymbolInput(clean);
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/fundamental/analyze?symbol=${encodeURIComponent(clean)}`);
        const json = await res.json();
        if (!res.ok || !json?.analysis) {
          throw new Error(json?.error || `No fundamental data available for ${clean}`);
        }
        const loaded = json.analysis as FundamentalAnalysisResult;
        setAnalysis(loaded);
        setAiConfigured(Boolean(json.aiConfigured));
        onUpdateTabMeta?.(`${loaded.symbol} · Fund (${loaded.overallScore})`, loaded.symbol);
        if (loaded.quarterlyHistory.length === 0 && loaded.annualHistory.length > 0) {
          setHistoryMode('ANNUAL');
        }
      } catch (err: any) {
        setError(err?.message || 'Failed to load company fundamentals');
      } finally {
        setLoading(false);
      }
    },
    [onUpdateTabMeta]
  );

  useEffect(() => {
    void loadSymbol(initialSymbol);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSymbol]);

  const handleGenerateAiThesis = async () => {
    if (!analysis) return;
    setAiLoading(true);
    try {
      const res = await fetch('/api/fundamental/ai-thesis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ analysis }),
      });
      const json = await res.json();
      if (res.ok && json?.thesis) {
        const enriched = json.thesis as FundamentalThesis;
        setAnalysis((prev) => (prev ? { ...prev, thesis: enriched, verdict: enriched.verdict } : prev));
      }
    } catch {
      // keep deterministic thesis cleanly
    } finally {
      setAiLoading(false);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void loadSymbol(symbolInput);
  };

  const historySeries = analysis
    ? historyMode === 'QUARTERLY' && analysis.quarterlyHistory.length > 0
      ? analysis.quarterlyHistory
      : analysis.annualHistory
    : [];

  return (
    <div className="space-y-4">
      {/* Search Header Bar */}
      <div className="bg-[#0e1118] border border-[#1f2533] rounded-xl p-3.5 space-y-2.5 shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-xs sm:text-sm font-bold text-white font-mono flex items-center gap-1.5">
              <Building2 className="w-4 h-4 text-cyan-400" />
              <span>MODE B · COMPANY FUNDAMENTAL ANALYZER</span>
            </h2>
            <p className="text-[10.5px] text-slate-400 font-mono">
              Complete 100-point institutional financial quality evaluation using audited Yahoo Finance &amp; SEC EDGAR statements.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {QUICK_TICKERS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => void loadSymbol(t)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono border transition-colors cursor-pointer ${
                  analysis?.symbol === t
                    ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 font-bold'
                    : 'bg-[#090c12] border-[#22293a] text-slate-400 hover:text-slate-100'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2">
          <div className="flex-1 min-w-[200px] flex items-center gap-2 bg-[#090c12] border border-[#252e42] rounded-lg px-3 py-1.5">
            <Search className="w-3.5 h-3.5 text-slate-400" />
            <input
              type="text"
              value={symbolInput}
              onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
              placeholder="Enter US equity ticker (e.g. AAPL, NVDA, JPM, O, LLY)..."
              className="w-full bg-transparent text-xs font-mono text-white focus:outline-none uppercase"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="px-4 py-1.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-60 text-white rounded-lg text-[11px] font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {loading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
            <span>{loading ? 'Analyzing...' : 'Analyze Fundamentals'}</span>
          </button>
          {analysis && onOpenTechnicalAnalyzer && (
            <button
              type="button"
              onClick={() => onOpenTechnicalAnalyzer(analysis.symbol)}
              className="px-3 py-1.5 bg-[#141925] hover:bg-[#1c2334] border border-[#293248] text-cyan-300 rounded-lg text-[11px] font-mono inline-flex items-center gap-1.5 cursor-pointer"
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>Open Technical Chart</span>
            </button>
          )}
        </form>

        {error && (
          <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 text-[11px] font-mono flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {analysis && (
        <>
          {/* Executive Summary & 100-Point Pillar Score Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Left: Overall Score & Meta */}
            <div className="bg-[#0e1118] border border-[#1f2533] rounded-xl p-4 space-y-3 flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-lg font-extrabold text-white font-mono">{analysis.symbol}</span>
                    {analysis.exchange && (
                      <span className="px-1.5 py-0.5 rounded bg-[#151a26] border border-[#252d3f] text-[9.5px] font-mono text-slate-400">
                        {analysis.exchange}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/30 text-[9.5px] font-mono text-cyan-300">
                      {analysis.industryBucketLabel}
                    </span>
                  </div>
                  <div className="text-xs text-slate-200 font-medium mt-0.5 truncate">{analysis.companyName}</div>
                  <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                    {analysis.sector || 'N/A'} · {analysis.industry || 'N/A'} · {analysis.country || 'N/A'}
                  </div>
                </div>
                <div className="text-right shrink-0 font-mono">
                  <div className="text-lg font-extrabold text-white tabular-nums">
                    {analysis.price !== null ? `$${analysis.price.toFixed(2)}` : 'N/A'}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    MCap {formatCompactCurrency(analysis.marketCap)}
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#090c12] border border-[#1f2636] flex items-center justify-between gap-3 font-mono">
                <div>
                  <div className="text-[9.5px] text-slate-400 uppercase">Fundamental Quality Score</div>
                  <div className="flex items-baseline gap-2 mt-0.5">
                    <span
                      className={`text-3xl font-extrabold tabular-nums ${
                        analysis.overallScore >= 80
                          ? 'text-emerald-400'
                          : analysis.overallScore >= 65
                          ? 'text-cyan-300'
                          : analysis.overallScore >= 45
                          ? 'text-amber-300'
                          : 'text-rose-400'
                      }`}
                    >
                      {analysis.overallScore}
                    </span>
                    <span className="text-xs text-slate-400">/ 100</span>
                    <span className="text-xs font-bold text-white">· {analysis.classification}</span>
                  </div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-md border text-[10px] font-bold text-center ${verdictBadgeClasses(
                    analysis.verdict
                  )}`}
                >
                  {analysis.verdict}
                </span>
              </div>

              <div className="text-[10px] font-mono text-slate-400 space-y-1 pt-1 border-t border-[#1b2230]">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3 text-cyan-400" />
                    Fetched:
                  </span>
                  <span className="text-slate-200 tabular-nums">{analysis.fetchedAt}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Latest Filing Period:</span>
                  <span className="text-slate-200">{analysis.latestReportingPeriod || 'TTM'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Sources ({analysis.dataCompletenessPct}% fields):</span>
                  <span className="text-emerald-300">{analysis.sourceNotes.join(' + ')}</span>
                </div>
              </div>
            </div>

            {/* Right: 5-Pillar Weighted Score Visualization */}
            <div className="lg:col-span-2 bg-[#0e1118] border border-[#1f2533] rounded-xl p-4 space-y-3 font-mono">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-white flex items-center gap-1.5">
                  <BarChart3 className="w-4 h-4 text-emerald-400" />
                  <span>WEIGHTED 100-POINT FUNDAMENTAL PILLAR BREAKDOWN</span>
                </h3>
                <span className="text-[10px] text-slate-400">Sector-Adjusted Benchmarks</span>
              </div>
              <div className="space-y-2.5">
                {Object.values(analysis.categories).map((cat) => {
                  const pct = Math.round(cat.normalizedPct);
                  const barColor =
                    pct >= 72
                      ? 'bg-emerald-500'
                      : pct >= 54
                      ? 'bg-cyan-500'
                      : pct >= 40
                      ? 'bg-amber-500'
                      : 'bg-rose-500';
                  return (
                    <div key={cat.key} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <div className="flex items-center gap-2">
                          <span className="text-slate-100 font-bold">{cat.label}</span>
                          <span className="text-[9.5px] text-slate-500">({cat.weight} pts max)</span>
                          <span className="text-[9.5px] text-slate-400 hidden sm:inline">· {cat.summary}</span>
                        </div>
                        <div className="tabular-nums">
                          <strong className="text-white">{cat.score.toFixed(1)}</strong>
                          <span className="text-slate-500">/{cat.weight}</span>
                          <span
                            className={`ml-2 text-[10px] font-bold ${
                              pct >= 72
                                ? 'text-emerald-400'
                                : pct >= 54
                                ? 'text-cyan-300'
                                : pct >= 40
                                ? 'text-amber-300'
                                : 'text-rose-400'
                            }`}
                          >
                            ({pct}/100)
                          </span>
                        </div>
                      </div>
                      <div className="w-full h-2 bg-[#080b10] rounded-full overflow-hidden border border-[#1c2333]">
                        <div
                          className={`h-full ${barColor} transition-all duration-500`}
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Historical Performance Charts (Quarterly / Annual) */}
          <div className="bg-[#0e1118] border border-[#1f2533] rounded-xl p-3.5 sm:p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-white font-mono">
                  FINANCIAL STATEMENT TRENDS ({historyMode})
                </h3>
                <p className="text-[10px] text-slate-400 font-mono">
                  Revenue, Free Cash Flow, EPS, and Operating Margin trajectory from SEC &amp; company filings
                </p>
              </div>
              <div className="inline-flex rounded-lg bg-[#080a0f] border border-[#22293a] p-0.5 text-[10px] font-mono">
                <button
                  type="button"
                  onClick={() => setHistoryMode('QUARTERLY')}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    historyMode === 'QUARTERLY' ? 'bg-cyan-500/20 text-cyan-300 font-bold' : 'text-slate-400'
                  }`}
                >
                  Quarterly
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryMode('ANNUAL')}
                  className={`px-2.5 py-1 rounded cursor-pointer ${
                    historyMode === 'ANNUAL' ? 'bg-cyan-500/20 text-cyan-300 font-bold' : 'text-slate-400'
                  }`}
                >
                  Annual
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <MiniBarChart
                title="Revenue"
                points={historySeries}
                valueKey="revenue"
                formatVal={(v) => formatCompactCurrency(v)}
                positiveColor="#06b6d4"
              />
              <MiniBarChart
                title="Free Cash Flow"
                points={historySeries}
                valueKey="freeCashFlow"
                formatVal={(v) => formatCompactCurrency(v)}
                positiveColor="#10b981"
              />
              <MiniBarChart
                title="Net Income"
                points={historySeries}
                valueKey="netIncome"
                formatVal={(v) => formatCompactCurrency(v)}
                positiveColor="#3b82f6"
              />
              <MiniBarChart
                title="Operating Margin %"
                points={historySeries}
                valueKey="operatingMarginPct"
                formatVal={(v) => (v !== null ? `${v.toFixed(1)}%` : 'N/A')}
                positiveColor="#a855f7"
              />
            </div>
          </div>

          {/* AI Fundamental Thesis */}
          <section className="bg-[#0e1118] border border-[#232b3d] rounded-xl p-4 space-y-3 font-mono">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#1c2333] pb-2.5">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-cyan-400" />
                <div>
                  <h3 className="text-xs font-bold text-white">
                    FUNDAMENTAL RESEARCH THESIS &amp; VERDICT
                  </h3>
                  <p className="text-[10px] text-slate-400">
                    Source: {analysis.thesis.source === 'gemini-ai' ? 'Gemini AI Fundamental Strategist' : 'Deterministic Audited Fundamental Engine'}
                  </p>
                </div>
              </div>
              {aiConfigured && analysis.thesis.source !== 'gemini-ai' && (
                <button
                  type="button"
                  onClick={handleGenerateAiThesis}
                  disabled={aiLoading}
                  className="px-3 py-1 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 rounded text-[10.5px] text-cyan-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {aiLoading ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                  <span>{aiLoading ? 'Synthesizing...' : 'Deepen with Gemini AI'}</span>
                </button>
              )}
            </div>

            <div className="p-3 rounded-lg bg-[#090c12] border border-[#1e2638] text-xs text-slate-100 font-bold">
              {analysis.thesis.headline}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
              <div className="p-3 rounded-lg bg-emerald-500/[0.06] border border-emerald-500/30 space-y-1.5">
                <div className="text-emerald-300 font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>BIGGEST STRENGTHS</span>
                </div>
                <ul className="space-y-1 text-slate-200 list-disc list-inside">
                  {analysis.thesis.biggestStrengths.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ul>
              </div>
              <div className="p-3 rounded-lg bg-rose-500/[0.06] border border-rose-500/30 space-y-1.5">
                <div className="text-rose-300 font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>BIGGEST WEAKNESSES &amp; KEY RISKS</span>
                </div>
                <ul className="space-y-1 text-slate-200 list-disc list-inside">
                  {analysis.thesis.biggestWeaknesses.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                  {analysis.thesis.keyRisks.slice(0, 2).map((r, idx) => (
                    <li key={`r-${idx}`} className="text-amber-200/90">Risk: {r}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[10.5px] text-slate-300">
              <div className="p-2.5 rounded-lg bg-[#090c12] border border-[#1d2434]">
                <span className="text-cyan-300 font-bold block mb-0.5">Financial Health Assessment</span>
                {analysis.thesis.financialHealthAssessment}
              </div>
              <div className="p-2.5 rounded-lg bg-[#090c12] border border-[#1d2434]">
                <span className="text-cyan-300 font-bold block mb-0.5">Earnings Quality &amp; Sustainability</span>
                {analysis.thesis.earningsSustainability}
              </div>
              <div className="p-2.5 rounded-lg bg-[#090c12] border border-[#1d2434]">
                <span className="text-cyan-300 font-bold block mb-0.5">Valuation Verdict</span>
                {analysis.thesis.valuationVerdict}
              </div>
              <div className="p-2.5 rounded-lg bg-[#090c12] border border-[#1d2434]">
                <span className="text-cyan-300 font-bold block mb-0.5">Competitive Advantage &amp; Moat</span>
                {analysis.thesis.competitiveAdvantage}
              </div>
            </div>
          </section>

          {/* Sections A through F */}
          <MetricSectionGrid
            title="A. PROFITABILITY INDICATORS"
            subtitle="Capital returns & margin efficiency relative to sector benchmarks"
            icon={<Award className="w-4 h-4 text-emerald-400" />}
            items={analysis.sections.profitability}
          />
          <MetricSectionGrid
            title="B. GROWTH INDICATORS"
            subtitle="Trailing & forward top-line, EPS, cash-flow compounding & consensus surprises"
            icon={<TrendingUp className="w-4 h-4 text-cyan-400" />}
            items={analysis.sections.growth}
          />
          <MetricSectionGrid
            title="C. FINANCIAL HEALTH & BALANCE SHEET STRENGTH"
            subtitle="Leverage, liquidity, interest coverage, Free Cash Flow & net cash buffer"
            icon={<ShieldCheck className="w-4 h-4 text-emerald-400" />}
            items={analysis.sections.financialHealth}
          />
          <MetricSectionGrid
            title="D. VALUATION INDICATORS"
            subtitle="Trailing/Forward multiples, PEG, EV/EBITDA & EV/FCF (negative earnings shown as N/M)"
            icon={<BarChart3 className="w-4 h-4 text-amber-400" />}
            items={analysis.sections.valuation}
          />
          <MetricSectionGrid
            title="E. MANAGEMENT, OWNERSHIP & CAPITAL ALLOCATION"
            subtitle="Insider ownership, open-market insider buys/sells, institutional backing & share dilution vs buybacks"
            icon={<Users className="w-4 h-4 text-cyan-400" />}
            items={analysis.sections.management}
          />
          <MetricSectionGrid
            title="F. COMPETITIVE ADVANTAGE & BUSINESS QUALITY"
            subtitle="Scale trajectory, multi-period margin consistency, ROIC durability & competitive moat"
            icon={<Building2 className="w-4 h-4 text-purple-400" />}
            items={analysis.sections.competitiveAdvantage}
          />

          {/* Industry Competitor Comparison */}
          {analysis.competitors.length > 0 && (
            <section className="bg-[#0e1118] border border-[#1f2533] rounded-xl overflow-hidden font-mono">
              <div className="px-4 py-2.5 border-b border-[#1b2230] bg-[#111520]">
                <h3 className="text-xs font-bold text-white">INDUSTRY COMPETITOR COMPARISON</h3>
                <p className="text-[10px] text-slate-400">
                  Live peer benchmarks for {analysis.symbol} — click any competitor row to analyze it deeply
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead>
                    <tr className="bg-[#090c12] border-b border-[#1b2230] text-[9.5px] uppercase text-slate-400">
                      <th className="py-2 px-3">Ticker</th>
                      <th className="py-2 px-3">Company</th>
                      <th className="py-2 px-3 text-right">Price</th>
                      <th className="py-2 px-3 text-right">MCap</th>
                      <th className="py-2 px-3 text-center">Score</th>
                      <th className="py-2 px-3 text-right">P/E</th>
                      <th className="py-2 px-3 text-right">Fwd P/E</th>
                      <th className="py-2 px-3 text-right">Rev YoY</th>
                      <th className="py-2 px-3 text-right">Op Margin</th>
                      <th className="py-2 px-3 text-right">ROIC</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#181e2c]">
                    {analysis.competitors.map((peer) => (
                      <tr
                        key={peer.symbol}
                        onClick={() => void loadSymbol(peer.symbol)}
                        className="hover:bg-[#151a26] cursor-pointer transition-colors"
                      >
                        <td className="py-2 px-3 font-bold text-cyan-300">{peer.symbol}</td>
                        <td className="py-2 px-3 text-slate-200 truncate max-w-[180px]">{peer.companyName}</td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {peer.price !== null ? `$${peer.price.toFixed(2)}` : 'N/A'}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {formatCompactCurrency(peer.marketCap)}
                        </td>
                        <td className="py-2 px-3 text-center">
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 font-bold">
                            {peer.overallScore ?? 'N/A'}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {peer.peRatio !== null ? `${peer.peRatio.toFixed(1)}x` : 'N/M'}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {peer.forwardPe !== null ? `${peer.forwardPe.toFixed(1)}x` : 'N/A'}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {peer.revenueGrowthYoYPct !== null ? `${peer.revenueGrowthYoYPct.toFixed(1)}%` : 'N/A'}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {peer.operatingMarginPct !== null ? `${peer.operatingMarginPct.toFixed(1)}%` : 'N/A'}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {peer.roicPct !== null ? `${peer.roicPct.toFixed(1)}%` : 'N/A'}
                        </td>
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
