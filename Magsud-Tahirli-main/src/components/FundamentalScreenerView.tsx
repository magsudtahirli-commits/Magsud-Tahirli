import React, { useRef, useState } from 'react';
import {
  FundamentalQualityFilter,
  FundamentalScreenerFilters,
  FundamentalScreenerRow,
  FundamentalSortBy,
  MarketCapBucket,
} from '../types/fundamental';
import { formatCompactCurrency } from '../engine/fundamentalEngine';
import { safeParseNdjsonLine } from '../engine/streamUtils';
import {
  Play,
  Square,
  Download,
  Search,
  RefreshCw,
  AlertTriangle,
  ArrowRight,
  SlidersHorizontal,
} from 'lucide-react';

interface FundamentalScreenerViewProps {
  onAnalyzeFundamental: (symbol: string) => void;
  onUpdateTabTitle?: (title: string) => void;
  defaultTitle?: string;
}

const INDUSTRY_OPTIONS = [
  { value: 'ALL', label: 'All Sectors & Industries' },
  { value: 'Technology', label: 'Technology (All)' },
  { value: 'Software', label: 'Software & Cloud' },
  { value: 'Semiconductors', label: 'Semiconductors' },
  { value: 'Financial', label: 'Financials (All)' },
  { value: 'Banks', label: 'Banks' },
  { value: 'Real Estate', label: 'Real Estate / REITs' },
  { value: 'Health', label: 'Healthcare & Biotech' },
  { value: 'Energy', label: 'Energy & Oil/Gas' },
  { value: 'Consumer Cyclical', label: 'Consumer Cyclical' },
  { value: 'Consumer Defensive', label: 'Consumer Defensive' },
  { value: 'Industrials', label: 'Industrials & Aerospace' },
  { value: 'Communication', label: 'Communication Services' },
  { value: 'Utilities', label: 'Utilities' },
  { value: 'Materials', label: 'Basic Materials' },
];

const COUNTRY_OPTIONS = [
  'ALL',
  'United States',
  'Taiwan',
  'Netherlands',
  'China',
  'United Kingdom',
  'Canada',
  'Ireland',
];

function sortRowsClient(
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

function getScoreTone(score: number): string {
  if (score >= 80) return 'text-emerald-400';
  if (score >= 70) return 'text-emerald-300';
  if (score >= 60) return 'text-amber-300';
  if (score >= 40) return 'text-orange-400';
  return 'text-rose-400';
}

function getBarColor(score: number): string {
  if (score >= 80) return 'bg-emerald-500';
  if (score >= 70) return 'bg-emerald-400';
  if (score >= 60) return 'bg-amber-400';
  if (score >= 40) return 'bg-orange-500';
  return 'bg-rose-500';
}

function getVerdictColor(verdict: FundamentalScreenerRow['verdictClass']): string {
  if (verdict === 'STRONG BUY CANDIDATE' || verdict === 'BUY CANDIDATE') return 'text-emerald-400';
  if (verdict === 'NEUTRAL') return 'text-amber-300';
  return 'text-rose-400';
}

function parseOptNum(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export const FundamentalScreenerView: React.FC<FundamentalScreenerViewProps> = ({
  onAnalyzeFundamental,
  onUpdateTabTitle,
  defaultTitle = 'Fundamental Screener',
}) => {
  const [qualityFilter, setQualityFilter] = useState<FundamentalQualityFilter>('good');
  const [marketCap, setMarketCap] = useState<MarketCapBucket>('ALL');
  const [industry, setIndustry] = useState<string>('ALL');
  const [country, setCountry] = useState<string>('ALL');
  const [minScore, setMinScore] = useState<string>('');
  const [maxScore, setMaxScore] = useState<string>('');
  const [minRevGrowth, setMinRevGrowth] = useState<string>('');
  const [minEpsGrowth, setMinEpsGrowth] = useState<string>('');
  const [maxPE, setMaxPE] = useState<string>('');
  const [maxForwardPE, setMaxForwardPE] = useState<string>('');
  const [maxPEG, setMaxPEG] = useState<string>('');
  const [minROIC, setMinROIC] = useState<string>('');
  const [maxDebtEbitda, setMaxDebtEbitda] = useState<string>('');
  const [sortBy, setSortBy] = useState<FundamentalSortBy>('score_desc');
  const [universeScope, setUniverseScope] = useState<'whole_market' | 'benchmark'>('whole_market');

  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ analyzed: 0, total: 0, matches: 0 });
  const [results, setResults] = useState<FundamentalScreenerRow[]>([]);
  const [tableSearch, setTableSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState<number>(200);

  const abortRef = useRef<AbortController | null>(null);
  const sortByRef = useRef<FundamentalSortBy>(sortBy);
  sortByRef.current = sortBy;

  const handleStopScan = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setScanning(false);
    setScanStatus('Fundamental scan stopped');
  };

  const handleQualityChange = (next: FundamentalQualityFilter) => {
    setQualityFilter(next);
    if (next === 'bad' && sortBy === 'score_desc') {
      setSortBy('score_asc');
      sortByRef.current = 'score_asc';
    } else if (next === 'good' && sortBy === 'score_asc') {
      setSortBy('score_desc');
      sortByRef.current = 'score_desc';
    }
  };

  const handleSortChange = (nextSort: FundamentalSortBy) => {
    setSortBy(nextSort);
    sortByRef.current = nextSort;
    if (results.length > 0) {
      setResults((prev) => sortRowsClient(prev, nextSort));
    }
  };

  const handleResetFilters = () => {
    setQualityFilter('good');
    setMarketCap('ALL');
    setIndustry('ALL');
    setCountry('ALL');
    setMinScore('');
    setMaxScore('');
    setMinRevGrowth('');
    setMinEpsGrowth('');
    setMaxPE('');
    setMaxForwardPE('');
    setMaxPEG('');
    setMinROIC('');
    setMaxDebtEbitda('');
    setSortBy('score_desc');
    sortByRef.current = 'score_desc';
    setUniverseScope('whole_market');
    setVisibleLimit(200);
  };

  const handleStartScan = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setScanning(true);
    setScanError(null);
    setResults([]);
    setVisibleLimit(200);
    setProgress({ analyzed: 0, total: 0, matches: 0 });
    setScanStatus(
      universeScope === 'whole_market'
        ? 'Loading whole US stock market universe & live financial statements...'
        : 'Loading benchmark universe & live financial statements...'
    );
    const modeTitle =
      qualityFilter === 'good' ? 'Good Stocks' : qualityFilter === 'bad' ? 'Bad Stocks' : 'All Stocks';
    onUpdateTabTitle?.(`${defaultTitle} · ${modeTitle}`);

    const basePayload: FundamentalScreenerFilters = {
      qualityFilter,
      marketCap,
      industry,
      country,
      minScore: parseOptNum(minScore),
      maxScore: parseOptNum(maxScore),
      minRevenueGrowthPct: parseOptNum(minRevGrowth),
      minEpsGrowthPct: parseOptNum(minEpsGrowth),
      maxPE: parseOptNum(maxPE),
      maxForwardPE: parseOptNum(maxForwardPE),
      maxPEG: parseOptNum(maxPEG),
      minROIC: parseOptNum(minROIC),
      maxDebtToEbitda: parseOptNum(maxDebtEbitda),
      sortBy: sortByRef.current,
      universeScope,
    };

    try {
      const rowMap = new Map<string, FundamentalScreenerRow>();
      let latestProgress = { analyzed: 0, total: 0, matches: 0 };
      let lastUiCommit = 0;
      let pendingSort = false;
      let startOffset = 0;
      let receivedDone = false;
      let consecutiveErrors = 0;
      let chunkIndex = 0;
      const MAX_CONSECUTIVE_ERRORS = 5;
      const MAX_CHUNKS = 300;

      const sleepAbortable = (ms: number) =>
        new Promise<void>((resolve) => {
          if (controller.signal.aborted) return resolve();
          const t = setTimeout(resolve, ms);
          controller.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true }
          );
        });

      const commitStreamingState = (force = false) => {
        const now = Date.now();
        const throttleMs = rowMap.size > 1500 ? 350 : rowMap.size > 400 ? 220 : 140;
        if (!force && now - lastUiCommit < throttleMs) return;
        lastUiCommit = now;
        setProgress({
          analyzed: latestProgress.analyzed,
          total: latestProgress.total,
          matches: rowMap.size,
        });
        if (pendingSort) {
          pendingSort = false;
          setResults(sortRowsClient(Array.from(rowMap.values()), sortByRef.current));
        }
      };

      while (!controller.signal.aborted && !receivedDone && chunkIndex < MAX_CHUNKS) {
        chunkIndex++;
        let chunkHasMore = false;
        try {
          const response = await fetch('/api/fundamental/screener/stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...basePayload,
              sortBy: sortByRef.current,
              startOffset,
              chunkMs: 20000,
              omitDoneRows: true,
            }),
            signal: controller.signal,
          });

          if (!response.ok || !response.body) {
            const text = await response.text().catch(() => '');
            throw new Error(text || `Screener request failed (${response.status})`);
          }

          const handleDoneEvent = (ev: any) => {
            consecutiveErrors = 0;
            if (Array.isArray(ev.results) && ev.results.length > 0) {
              for (const r of ev.results as FundamentalScreenerRow[]) {
                rowMap.set(r.symbol, r);
              }
              pendingSort = true;
            }
            if (typeof ev.analyzed === 'number') {
              latestProgress.analyzed = Math.max(latestProgress.analyzed, ev.analyzed);
            }
            if (typeof ev.total === 'number' && ev.total > 0) {
              latestProgress.total = ev.total;
            }

            if (ev.hasMore && !ev.aborted && !controller.signal.aborted) {
              chunkHasMore = true;
              const nextOff = Math.max(
                startOffset,
                typeof ev.nextOffset === 'number' ? ev.nextOffset : latestProgress.analyzed
              );
              startOffset = nextOff;
              commitStreamingState(true);
              setScanStatus(
                `Scanning ${nextOff.toLocaleString()} / ${latestProgress.total.toLocaleString()} companies across live filings...`
              );
            } else {
              receivedDone = true;
              const finalRows = sortRowsClient(Array.from(rowMap.values()), sortByRef.current);
              const finalAnalyzed =
                latestProgress.total > 0 && !ev.aborted
                  ? latestProgress.total
                  : latestProgress.analyzed;
              latestProgress = {
                analyzed: finalAnalyzed,
                total: latestProgress.total,
                matches: finalRows.length,
              };
              setProgress(latestProgress);
              setResults(finalRows);
              setScanStatus(
                ev.aborted
                  ? `Fundamental scan stopped · ${finalRows.length.toLocaleString()} match(es)`
                  : `Completed · ${finalAnalyzed.toLocaleString()} stocks evaluated · ${finalRows.length.toLocaleString()} match(es)`
              );
              onUpdateTabTitle?.(`${defaultTitle} · ${modeTitle} (${finalRows.length})`);
            }
          };

          const handleStreamEvent = (ev: any) => {
            if (ev.type === 'init') {
              consecutiveErrors = 0;
              const initAnalyzed = typeof ev.analyzed === 'number' ? ev.analyzed : startOffset;
              latestProgress = {
                analyzed: Math.max(latestProgress.analyzed, initAnalyzed),
                total: ev.total || 0,
                matches: rowMap.size,
              };
              setProgress({ ...latestProgress });
              setScanStatus(
                startOffset > 0
                  ? `Scanning ${initAnalyzed.toLocaleString()} / ${(ev.total || 0).toLocaleString()} companies...`
                  : `Scanning ${(ev.total || 0).toLocaleString()} equities across live financial filings...`
              );
            } else if (ev.type === 'progress') {
              consecutiveErrors = 0;
              if (Array.isArray(ev.newRows) && ev.newRows.length > 0) {
                for (const r of ev.newRows as FundamentalScreenerRow[]) {
                  rowMap.set(r.symbol, r);
                }
                pendingSort = true;
              }
              latestProgress = {
                analyzed: Math.max(latestProgress.analyzed, ev.analyzed || 0),
                total: ev.total || latestProgress.total,
                matches: rowMap.size,
              };
              commitStreamingState(false);
            } else if (ev.type === 'heartbeat') {
              consecutiveErrors = 0;
              if (typeof ev.analyzed === 'number' && ev.analyzed > latestProgress.analyzed) {
                latestProgress.analyzed = ev.analyzed;
                commitStreamingState(false);
              }
            } else if (ev.type === 'done') {
              handleDoneEvent(ev);
            } else if (ev.type === 'error') {
              throw new Error(ev.error || 'Fundamental screener error');
            }
          };

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (true) {
            const { done, value } = await reader.read();
            if (value) {
              buffer += decoder.decode(value, { stream: !done });
              const lines = buffer.split('\n');
              buffer = lines.pop() ?? '';
              for (const line of lines) {
                const parsed = safeParseNdjsonLine(line);
                if (parsed.ok) {
                  handleStreamEvent(parsed.data);
                }
              }
            }
            if (done) {
              if (buffer.trim()) {
                const parsed = safeParseNdjsonLine(buffer);
                if (parsed.ok) {
                  handleStreamEvent(parsed.data);
                }
              }
              break;
            }
          }

          commitStreamingState(true);

          if (chunkHasMore && !controller.signal.aborted) {
            continue;
          }

          if (!receivedDone && !controller.signal.aborted) {
            const hasMore = latestProgress.total === 0 || latestProgress.analyzed < latestProgress.total;
            if (hasMore) {
              if (latestProgress.analyzed > startOffset) {
                consecutiveErrors = 0;
              } else {
                consecutiveErrors++;
              }
              if (consecutiveErrors <= MAX_CONSECUTIVE_ERRORS) {
                startOffset = Math.max(startOffset, latestProgress.analyzed);
                setScanStatus(
                  latestProgress.total > 0
                    ? `Continuing scan (${startOffset.toLocaleString()} / ${latestProgress.total.toLocaleString()})...`
                    : 'Reconnecting fundamental scanner...'
                );
                await sleepAbortable(consecutiveErrors > 0 ? 350 * consecutiveErrors : 50);
                continue;
              }
              throw new Error('Fundamental stream connection interrupted repeatedly');
            }
          }
        } catch (chunkErr: any) {
          if (controller.signal.aborted || chunkErr?.name === 'AbortError') {
            break;
          }
          consecutiveErrors++;
          if (consecutiveErrors <= MAX_CONSECUTIVE_ERRORS) {
            startOffset = Math.max(startOffset, latestProgress.analyzed);
            setScanStatus(
              `Connection reset — resuming from ${startOffset.toLocaleString()} (${consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS})...`
            );
            await sleepAbortable(450 * consecutiveErrors);
            continue;
          }
          throw chunkErr;
        }
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setScanError(err?.message || 'Failed to complete fundamental scan');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setScanning(false);
    }
  };

  const filteredRows = tableSearch.trim()
    ? results.filter((r) => {
        const q = tableSearch.trim().toLowerCase();
        return (
          r.symbol.toLowerCase().includes(q) ||
          r.name.toLowerCase().includes(q) ||
          r.sector.toLowerCase().includes(q) ||
          r.industry.toLowerCase().includes(q) ||
          r.classification.toLowerCase().includes(q)
        );
      })
    : results;

  const displayedRows = filteredRows.slice(0, visibleLimit);

  const handleExportCsv = () => {
    if (filteredRows.length === 0) return;
    const headers = [
      'Ticker',
      'Company',
      'Sector',
      'Industry',
      'Country',
      'Price',
      'MarketCap',
      'FundamentalScore',
      'Classification',
      'Verdict',
      'ValuationScore(/20)',
      'ProfitabilityScore(/25)',
      'GrowthScore(/25)',
      'HealthScore(/20)',
      'ManagementScore(/10)',
      'RevGrowthYoY%',
      'EPSGrowthYoY%',
      'PE',
      'ForwardPE',
      'PEG',
      'ROIC%',
      'DebtToEBITDA',
      'MainReasons',
    ];
    const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      headers.join(','),
      ...filteredRows.map((r) =>
        [
          r.symbol,
          r.name,
          r.sector,
          r.industry,
          r.country,
          r.price ?? '',
          r.marketCap ?? '',
          r.fundamentalScore,
          r.classification,
          r.verdictClass,
          r.valuationScore,
          r.profitabilityScore,
          r.growthScore,
          r.financialHealthScore,
          r.managementScore,
          r.revenueGrowthYoYPct !== null ? r.revenueGrowthYoYPct.toFixed(2) : '',
          r.epsGrowthYoYPct !== null ? r.epsGrowthYoYPct.toFixed(2) : '',
          r.peRatio !== null ? r.peRatio.toFixed(2) : '',
          r.forwardPE !== null ? r.forwardPE.toFixed(2) : '',
          r.pegRatio !== null ? r.pegRatio.toFixed(2) : '',
          r.roicPct !== null ? r.roicPct.toFixed(2) : '',
          r.debtToEbitda !== null ? r.debtToEbitda.toFixed(2) : '',
          r.mainReasons.join(' | '),
        ]
          .map(escape)
          .join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fundamental_screener_${qualityFilter}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-5 min-w-0">
      {/* Control Panel */}
      <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-4 min-w-0">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3.5 border-b border-white/[0.07]">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-semibold text-white tracking-tight flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-cyan-400 shrink-0" />
              <span>Fundamental Stock Screener</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Industry-calibrated 100-point fundamental quality engine · Live financial statements &amp; estimates
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleResetFilters}
              className="h-9 px-3.5 bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.08] rounded-lg text-xs font-medium text-slate-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Reset Filters
            </button>
            {results.length > 0 && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="h-9 px-3.5 bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.08] rounded-lg text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>Export CSV</span>
              </button>
            )}
            {scanning ? (
              <button
                type="button"
                onClick={handleStopScan}
                className="h-9 px-4 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 rounded-lg text-xs font-semibold text-rose-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 shrink-0" />
                <span>Stop Scan</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="fundamental-scan-run"
                onClick={handleStartScan}
                className="h-9 px-4 bg-emerald-500 hover:bg-emerald-400 rounded-lg text-xs font-semibold text-slate-950 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm shadow-emerald-500/20"
              >
                <Play className="w-3.5 h-3.5 shrink-0" />
                <span>Run Fundamental Scan</span>
              </button>
            )}
          </div>
        </div>

        {/* Stock Quality Filter (Good / Bad / All) + Sort + Scan Depth */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-end">
          <div className="lg:col-span-5 flex flex-col gap-1.5">
            <label className="text-xs font-medium text-slate-400">Stock Quality Filter</label>
            <div
              role="group"
              aria-label="Stock Quality Filter"
              className="grid grid-cols-3 gap-1 p-1 h-9 bg-[#080b10] border border-white/[0.08] rounded-lg"
            >
              <button
                type="button"
                data-testid="quality-filter-good"
                aria-pressed={qualityFilter === 'good'}
                onClick={() => handleQualityChange('good')}
                className={`px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  qualityFilter === 'good'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Good Stocks
              </button>
              <button
                type="button"
                data-testid="quality-filter-bad"
                aria-pressed={qualityFilter === 'bad'}
                onClick={() => handleQualityChange('bad')}
                className={`px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  qualityFilter === 'bad'
                    ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                Bad Stocks
              </button>
              <button
                type="button"
                data-testid="quality-filter-all"
                aria-pressed={qualityFilter === 'all'}
                onClick={() => handleQualityChange('all')}
                className={`px-2.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  qualityFilter === 'all'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                All Stocks
              </button>
            </div>
          </div>

          <div className="lg:col-span-4 flex flex-col gap-1.5">
            <label htmlFor="fund-sort-select" className="text-xs font-medium text-slate-400">
              Sort Results By
            </label>
            <select
              id="fund-sort-select"
              value={sortBy}
              onChange={(e) => handleSortChange(e.target.value as FundamentalSortBy)}
              className="h-9 w-full px-3 bg-[#080b10] border border-white/[0.08] rounded-lg text-xs text-slate-200 focus:outline-none focus:border-cyan-400/60 cursor-pointer"
            >
              <option value="score_desc">Highest Fundamental Score</option>
              <option value="score_asc">Lowest Fundamental Score</option>
              <option value="growth_desc">Highest Growth</option>
              <option value="valuation_desc">Best Valuation</option>
              <option value="profitability_desc">Best Profitability</option>
              <option value="health_desc">Lowest Financial Risk</option>
            </select>
          </div>

          <div className="lg:col-span-3 flex flex-col gap-1.5">
            <label htmlFor="fund-scope-select" className="text-xs font-medium text-slate-400">
              Market Universe Scope
            </label>
            <select
              id="fund-scope-select"
              value={universeScope}
              onChange={(e) => setUniverseScope(e.target.value as 'whole_market' | 'benchmark')}
              className="h-9 w-full px-3 bg-[#080b10] border border-white/[0.08] rounded-lg text-xs text-slate-200 focus:outline-none focus:border-cyan-400/60 cursor-pointer"
            >
              <option value="whole_market">Whole US Market (All Equities)</option>
              <option value="benchmark">Core Benchmark (~200 Stocks)</option>
            </select>
          </div>
        </div>

        {/* Quality mode description */}
        <p className="px-3.5 py-2 bg-[#090d14] border border-white/[0.06] rounded-lg text-xs text-slate-300 leading-relaxed">
          {qualityFilter === 'good'
            ? 'Good Stocks Filter: surfaces companies with solid profitability, healthy balance sheets, positive cash flow, durable ROIC, and controlled dilution without requiring perfection.'
            : qualityFilter === 'bad'
            ? 'Bad Stocks Filter: surfaces weak profitability, declining revenue/earnings, excessive Debt/EBITDA, negative free cash flow, poor ROIC, or heavy equity dilution.'
            : 'All Stocks Filter: evaluates all scanned companies across every sector and applies only your custom metric thresholds below.'}
        </p>

        {/* Additional Filters Grid */}
        <div className="p-3.5 bg-[#090d14] border border-white/[0.07] rounded-xl grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="fund-cap" className="text-[11px] font-medium text-slate-400">
              Market Cap
            </label>
            <select
              id="fund-cap"
              value={marketCap}
              onChange={(e) => setMarketCap(e.target.value as MarketCapBucket)}
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs text-slate-200 focus:outline-none focus:border-cyan-400/60 cursor-pointer"
            >
              <option value="ALL">All Caps</option>
              <option value="MEGA">Mega (&gt;$200B)</option>
              <option value="LARGE">Large ($10B–$200B)</option>
              <option value="MID">Mid ($2B–$10B)</option>
              <option value="SMALL">Small (&lt;$2B)</option>
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-industry" className="text-[11px] font-medium text-slate-400">
              Sector / Industry
            </label>
            <select
              id="fund-industry"
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs text-slate-200 focus:outline-none focus:border-cyan-400/60 cursor-pointer"
            >
              {INDUSTRY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-country" className="text-[11px] font-medium text-slate-400">
              Country
            </label>
            <select
              id="fund-country"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs text-slate-200 focus:outline-none focus:border-cyan-400/60 cursor-pointer"
            >
              {COUNTRY_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c === 'ALL' ? 'All Countries' : c}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-min-score" className="text-[11px] font-medium text-slate-400">
              Min Score (0–100)
            </label>
            <input
              id="fund-min-score"
              type="number"
              min={0}
              max={100}
              value={minScore}
              onChange={(e) => setMinScore(e.target.value)}
              placeholder="e.g. 65"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-max-score" className="text-[11px] font-medium text-slate-400">
              Max Score (0–100)
            </label>
            <input
              id="fund-max-score"
              type="number"
              min={0}
              max={100}
              value={maxScore}
              onChange={(e) => setMaxScore(e.target.value)}
              placeholder="e.g. 100"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-min-rev" className="text-[11px] font-medium text-slate-400">
              Min Rev Growth %
            </label>
            <input
              id="fund-min-rev"
              type="number"
              value={minRevGrowth}
              onChange={(e) => setMinRevGrowth(e.target.value)}
              placeholder="e.g. 5"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-min-eps" className="text-[11px] font-medium text-slate-400">
              Min EPS Growth %
            </label>
            <input
              id="fund-min-eps"
              type="number"
              value={minEpsGrowth}
              onChange={(e) => setMinEpsGrowth(e.target.value)}
              placeholder="e.g. 8"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-max-pe" className="text-[11px] font-medium text-slate-400">
              Max P/E Ratio
            </label>
            <input
              id="fund-max-pe"
              type="number"
              value={maxPE}
              onChange={(e) => setMaxPE(e.target.value)}
              placeholder="e.g. 35"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-max-fpe" className="text-[11px] font-medium text-slate-400">
              Max Forward P/E
            </label>
            <input
              id="fund-max-fpe"
              type="number"
              value={maxForwardPE}
              onChange={(e) => setMaxForwardPE(e.target.value)}
              placeholder="e.g. 28"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-max-peg" className="text-[11px] font-medium text-slate-400">
              Max PEG Ratio
            </label>
            <input
              id="fund-max-peg"
              type="number"
              step="0.1"
              value={maxPEG}
              onChange={(e) => setMaxPEG(e.target.value)}
              placeholder="e.g. 2.0"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-min-roic" className="text-[11px] font-medium text-slate-400">
              Min ROIC %
            </label>
            <input
              id="fund-min-roic"
              type="number"
              value={minROIC}
              onChange={(e) => setMinROIC(e.target.value)}
              placeholder="e.g. 10"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="fund-max-debtebitda" className="text-[11px] font-medium text-slate-400">
              Max Debt / EBITDA
            </label>
            <input
              id="fund-max-debtebitda"
              type="number"
              step="0.5"
              value={maxDebtEbitda}
              onChange={(e) => setMaxDebtEbitda(e.target.value)}
              placeholder="e.g. 3.0"
              className="h-9 px-2.5 bg-[#0d1118] border border-white/[0.08] rounded-lg text-xs font-mono text-slate-200 placeholder-slate-600 tabular-nums focus:outline-none focus:border-cyan-400/60"
            />
          </div>
        </div>

        {(scanning || (progress.total > 0 && scanStatus)) && (
          <div className="flex flex-col gap-1.5 pt-3 border-t border-white/[0.07] text-xs text-slate-400">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-slate-300">
                {scanning && <RefreshCw className="w-3.5 h-3.5 text-cyan-400 animate-spin" />}
                <span>{scanStatus}</span>
              </span>
              <span className="font-mono tabular-nums text-slate-300">
                {progress.total > 0 ? `${Math.min(100, Math.round((progress.analyzed / progress.total) * 100))}% · ` : ''}
                {progress.analyzed.toLocaleString()} / {progress.total.toLocaleString()} analyzed ·{' '}
                <span className="text-emerald-400 font-semibold">{progress.matches.toLocaleString()} matches</span>
              </span>
            </div>
            <div className="w-full h-1.5 bg-[#080b10] rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-500 to-emerald-500 transition-all duration-200 rounded-full"
                style={{
                  width: `${progress.total > 0 ? Math.min(100, (progress.analyzed / progress.total) * 100) : 0}%`,
                }}
              />
            </div>
          </div>
        )}

        {scanError && (
          <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-lg text-rose-300 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{scanError}</span>
          </div>
        )}
      </section>

      {/* Results Table Section */}
      <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-3.5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="text-sm font-semibold text-white">
              Fundamental Rankings — {qualityFilter === 'good' ? 'Good Stocks' : qualityFilter === 'bad' ? 'Bad Stocks' : 'All Stocks'}
            </h3>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {filteredRows.length.toLocaleString()} result{filteredRows.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={tableSearch}
              onChange={(e) => {
                setTableSearch(e.target.value);
                setVisibleLimit(200);
              }}
              placeholder="Filter ticker, company, sector..."
              className="h-9 w-full pl-9 pr-3 bg-[#080b10] border border-white/[0.08] rounded-lg text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-400/60"
            />
          </div>
        </div>

        {filteredRows.length === 0 ? (
          <div className="py-12 px-4 flex flex-col items-center justify-center gap-3 text-center bg-[#090d14] border border-white/[0.06] rounded-xl">
            {scanning ? (
              <>
                <RefreshCw className="w-5 h-5 text-cyan-400 animate-spin" />
                <p className="text-xs text-slate-300">
                  Fetching live income statements, balance sheets, cash flows &amp; estimates...
                </p>
              </>
            ) : (
              <>
                <p className="text-xs text-slate-300 max-w-md leading-relaxed">
                  {results.length === 0
                    ? 'Run a scan to screen equities using live financial statements and industry-calibrated scoring.'
                    : 'No rows match your quick search query.'}
                </p>
                {results.length === 0 && (
                  <button
                    type="button"
                    onClick={handleStartScan}
                    className="h-9 px-4 bg-emerald-500 hover:bg-emerald-400 rounded-lg text-xs font-semibold text-slate-950 transition-colors cursor-pointer"
                  >
                    Start Fundamental Scan
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto bg-[#090d14] border border-white/[0.07] rounded-xl max-h-[560px] overflow-y-auto">
            <table className="w-full text-left border-collapse min-w-[1060px]">
              <thead className="sticky top-0 z-10 bg-[#090d14] border-b border-white/[0.07] text-[11px] font-medium text-slate-400">
                <tr>
                  <th className="py-2.5 px-3">Ticker &amp; Company</th>
                  <th className="py-2.5 px-3 text-right">Price</th>
                  <th className="py-2.5 px-3 text-right">Mkt Cap</th>
                  <th className="py-2.5 px-3">Score (0–100)</th>
                  <th className="py-2.5 px-3">Quality / Verdict</th>
                  <th className="py-2.5 px-2.5 text-right">Prof /25</th>
                  <th className="py-2.5 px-2.5 text-right">Growth /25</th>
                  <th className="py-2.5 px-2.5 text-right">Health /20</th>
                  <th className="py-2.5 px-2.5 text-right">Val /20</th>
                  <th className="py-2.5 px-2.5 text-right">Mgmt /10</th>
                  <th className="py-2.5 px-3">Main Reasons for Ranking</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05] text-xs">
                {displayedRows.map((row) => (
                  <tr
                    key={row.symbol}
                    onClick={() => onAnalyzeFundamental(row.symbol)}
                    className="hover:bg-white/[0.03] transition-colors cursor-pointer"
                  >
                    <td className="py-2.5 px-3">
                      <div className="flex flex-col">
                        <span className="font-mono font-bold text-white">{row.symbol}</span>
                        <span className="text-[11px] text-slate-300 truncate max-w-[190px]" title={row.name}>
                          {row.name}
                        </span>
                        <span className="text-[10.5px] text-slate-500 truncate max-w-[190px]">
                          {row.sector} · {row.country}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                      {row.price !== null ? `$${row.price.toFixed(2)}` : 'N/A'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                      {formatCompactCurrency(row.marketCap)}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2">
                        <span className={`font-mono font-bold tabular-nums w-9 ${getScoreTone(row.fundamentalScore)}`}>
                          {row.fundamentalScore.toFixed(1)}
                        </span>
                        <div className="w-16 h-1.5 bg-[#121824] rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${getBarColor(row.fundamentalScore)}`}
                            style={{ width: `${Math.min(100, Math.max(0, row.fundamentalScore))}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-col">
                        <span className={`font-semibold ${getScoreTone(row.fundamentalScore)}`}>
                          {row.classification}
                        </span>
                        <span className={`text-[10.5px] font-medium ${getVerdictColor(row.verdictClass)}`}>
                          {row.verdictClass}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-200">
                      {row.profitabilityScore.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-200">
                      {row.growthScore.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-200">
                      {row.financialHealthScore.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-200">
                      {row.valuationScore.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-200">
                      {row.managementScore.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-3 max-w-[280px]">
                      <div className="flex flex-col gap-0.5 text-[11px]">
                        {row.mainReasons.slice(0, 2).map((reason, idx) => (
                          <span
                            key={idx}
                            className={`truncate ${
                              reason.startsWith('+') ? 'text-emerald-300' : 'text-rose-300'
                            }`}
                            title={reason}
                          >
                            {reason}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAnalyzeFundamental(row.symbol);
                        }}
                        className="h-7 px-2.5 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 rounded-md text-[11px] font-medium text-cyan-200 inline-flex items-center gap-1 whitespace-nowrap transition-colors cursor-pointer"
                      >
                        <span>Analyze</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {filteredRows.length > displayedRows.length && (
          <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-white/[0.06]">
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              Showing {displayedRows.length.toLocaleString()} of {filteredRows.length.toLocaleString()} matched companies
            </span>
            <button
              type="button"
              onClick={() => setVisibleLimit((prev) => prev + 200)}
              className="h-8 px-3.5 bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] rounded-lg text-xs font-medium text-cyan-300 transition-colors cursor-pointer"
            >
              Show More (+200)
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
