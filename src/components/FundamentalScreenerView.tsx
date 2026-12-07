import React, { useEffect, useRef, useState } from 'react';
import {
  FundamentalQualityFilter,
  FundamentalScreenerRow,
  FundamentalSortBy,
  MarketCapFilter,
} from '../types/fundamental';
import { formatCompactCurrency } from '../engine/fundamentalEngine';
import { sortFundamentalRows } from '../engine/fundamentalScreener';
import {
  ArrowRight,
  Award,
  Building2,
  Filter,
  Globe,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';

interface FundamentalScreenerViewProps {
  onOpenFundamentalAnalyzer: (symbol: string) => void;
  onOpenTechnicalAnalyzer?: (symbol: string) => void;
  onUpdateTabTitle?: (title: string) => void;
}

const INDUSTRY_OPTIONS = [
  'ALL',
  'Technology',
  'Software',
  'Semiconductors',
  'Healthcare',
  'Financial',
  'Consumer',
  'Industrials',
  'Energy',
  'Utilities',
  'Real Estate',
  'Materials',
  'Communication',
];

function classificationStyle(classification: FundamentalScreenerRow['classification']): string {
  switch (classification) {
    case 'Exceptional':
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    case 'Excellent':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    case 'Good':
      return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30';
    case 'Average':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    case 'Weak':
      return 'bg-orange-500/15 text-orange-300 border-orange-500/30';
    case 'Very weak':
    default:
      return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  }
}

function pillarTextClass(score: number): string {
  if (score >= 70) return 'text-emerald-400';
  if (score >= 52) return 'text-amber-300';
  return 'text-rose-400';
}

export const FundamentalScreenerView: React.FC<FundamentalScreenerViewProps> = ({
  onOpenFundamentalAnalyzer,
  onOpenTechnicalAnalyzer,
  onUpdateTabTitle,
}) => {
  const [qualityFilter, setQualityFilter] = useState<FundamentalQualityFilter>('good');
  const [marketCap, setMarketCap] = useState<MarketCapFilter>('all');
  const [industry, setIndustry] = useState('ALL');
  const [country, setCountry] = useState('ALL');
  const [minScore, setMinScore] = useState('');
  const [maxScore, setMaxScore] = useState('');
  const [minRevenueGrowth, setMinRevenueGrowth] = useState('');
  const [minEpsGrowth, setMinEpsGrowth] = useState('');
  const [maxPe, setMaxPe] = useState('');
  const [maxForwardPe, setMaxForwardPe] = useState('');
  const [maxPeg, setMaxPeg] = useState('');
  const [minRoic, setMinRoic] = useState('');
  const [maxDebtToEbitda, setMaxDebtToEbitda] = useState('');
  const [universeScope, setUniverseScope] = useState<'whole_market' | 'benchmark'>('whole_market');
  const [universeCountLabel, setUniverseCountLabel] = useState<string>('Whole US Stock Market (NYSE / NASDAQ / AMEX)');
  const [customTickers, setCustomTickers] = useState('');
  const [sortBy, setSortBy] = useState<FundamentalSortBy>('highest_score');

  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [progress, setProgress] = useState({ analyzed: 0, total: 0, matches: 0 });
  const [rows, setRows] = useState<FundamentalScreenerRow[]>([]);
  const [visibleLimit, setVisibleLimit] = useState(200);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/universe')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { activeStocks?: number; totalStocks?: number } | null) => {
        if (!cancelled && data && typeof data.totalStocks === 'number') {
          const activeCount = typeof data.activeStocks === 'number' && data.activeStocks > 0 ? data.activeStocks : data.totalStocks;
          setUniverseCountLabel(
            `${activeCount.toLocaleString()} Active US Exchange Stocks (${data.totalStocks.toLocaleString()} Total Directory)`
          );
        }
      })
      .catch(() => {
        // Keep default label
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleQualitySwitch = (q: FundamentalQualityFilter) => {
    setQualityFilter(q);
    if (q === 'bad') setSortBy('lowest_score');
    else if (q === 'good' && sortBy === 'lowest_score') setSortBy('highest_score');
  };

  const handleSortChange = (nextSort: FundamentalSortBy) => {
    setSortBy(nextSort);
    setRows((prev) => (prev.length > 1 ? sortFundamentalRows(prev, nextSort) : prev));
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setScanning(false);
    setScanStatus('Scan stopped');
  };

  const handleScan = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setScanning(true);
    setError(null);
    setRows([]);
    setVisibleLimit(200);
    setProgress({ analyzed: 0, total: 0, matches: 0 });
    setScanStatus(
      universeScope === 'whole_market' && !customTickers.trim()
        ? 'Loading whole US stock market universe...'
        : 'Scanning company fundamentals...'
    );
    onUpdateTabTitle?.(
      `Fund. Screener · ${qualityFilter === 'good' ? 'Good' : qualityFilter === 'bad' ? 'Bad' : 'All'}`
    );

    const basePayload = {
      qualityFilter,
      marketCap,
      industry,
      country,
      minScore: minScore.trim() === '' ? 0 : Number(minScore),
      maxScore: maxScore.trim() === '' ? 100 : Number(maxScore),
      minRevenueGrowthPct: minRevenueGrowth.trim() === '' ? null : Number(minRevenueGrowth),
      minEpsGrowthPct: minEpsGrowth.trim() === '' ? null : Number(minEpsGrowth),
      maxPe: maxPe.trim() === '' ? null : Number(maxPe),
      maxForwardPe: maxForwardPe.trim() === '' ? null : Number(maxForwardPe),
      maxPeg: maxPeg.trim() === '' ? null : Number(maxPeg),
      minRoicPct: minRoic.trim() === '' ? null : Number(minRoic),
      maxDebtToEbitda: maxDebtToEbitda.trim() === '' ? null : Number(maxDebtToEbitda),
      tickers: customTickers.trim(),
      universeScope,
      sortBy,
    };

    try {
      const seenMap = new Map<string, FundamentalScreenerRow>();
      let latestProgress = { analyzed: 0, total: 0, matches: 0 };
      let lastUiCommit = 0;
      let pendingSort = false;
      let startOffset = 0;
      let receivedDone = false;
      let consecutiveErrors = 0;
      let chunkIndex = 0;
      const MAX_CONSECUTIVE_ERRORS = 5;
      const MAX_CHUNKS = 250;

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
        const throttleMs = seenMap.size > 1500 ? 350 : seenMap.size > 500 ? 220 : 140;
        if (!force && now - lastUiCommit < throttleMs) return;
        lastUiCommit = now;
        setProgress({
          analyzed: latestProgress.analyzed,
          total: latestProgress.total,
          matches: seenMap.size,
        });
        if (pendingSort) {
          pendingSort = false;
          setRows(sortFundamentalRows(Array.from(seenMap.values()), sortBy));
        }
      };

      while (!controller.signal.aborted && !receivedDone && chunkIndex < MAX_CHUNKS) {
        chunkIndex++;
        let chunkHasMore = false;
        try {
          const res = await fetch('/api/fundamental/screener/stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...basePayload,
              startOffset,
              chunkMs: 20000,
              omitDoneRows: true,
            }),
            signal: controller.signal,
          });

          if (!res.ok || !res.body) {
            throw new Error(`Screener HTTP ${res.status}`);
          }

          const handleDoneEvent = (ev: any) => {
            consecutiveErrors = 0;
            if (Array.isArray(ev.rows) && ev.rows.length > 0) {
              for (const row of ev.rows as FundamentalScreenerRow[]) {
                seenMap.set(row.ticker, row);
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
                `Scanning fundamentals ${nextOff.toLocaleString()} / ${latestProgress.total.toLocaleString()} US stocks...`
              );
            } else {
              receivedDone = true;
              const finalRows = sortFundamentalRows(Array.from(seenMap.values()), sortBy);
              const finalAnalyzed =
                latestProgress.total > 0 && !ev.aborted ? latestProgress.total : latestProgress.analyzed;
              latestProgress = { analyzed: finalAnalyzed, total: latestProgress.total, matches: finalRows.length };
              setProgress(latestProgress);
              setRows(finalRows);
              setScanStatus(
                ev.aborted
                  ? `Stopped early · ${finalRows.length.toLocaleString()} match(es)`
                  : `Completed ${finalAnalyzed.toLocaleString()} / ${latestProgress.total.toLocaleString()} companies · ${finalRows.length.toLocaleString()} match(es)`
              );
            }
          };

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              let ev: any;
              try {
                ev = JSON.parse(trimmed);
              } catch {
                continue;
              }
              if (ev.type === 'init') {
                consecutiveErrors = 0;
                const initAnalyzed = typeof ev.analyzed === 'number' ? ev.analyzed : startOffset;
                latestProgress = {
                  analyzed: Math.max(latestProgress.analyzed, initAnalyzed),
                  total: ev.total ?? latestProgress.total,
                  matches: seenMap.size,
                };
                setProgress({ ...latestProgress });
                setScanStatus(
                  startOffset > 0
                    ? `Scanning fundamentals ${initAnalyzed.toLocaleString()} / ${(ev.total ?? 0).toLocaleString()} US stocks...`
                    : `Scanning ${(ev.total ?? 0).toLocaleString()} US stocks' financial statements...`
                );
              } else if (ev.type === 'progress') {
                consecutiveErrors = 0;
                const incoming: FundamentalScreenerRow[] = Array.isArray(ev.newRows)
                  ? ev.newRows
                  : ev.newRow
                  ? [ev.newRow]
                  : [];
                if (incoming.length > 0) {
                  for (const row of incoming) {
                    seenMap.set(row.ticker, row);
                  }
                  pendingSort = true;
                }
                latestProgress = {
                  analyzed: Math.max(latestProgress.analyzed, ev.analyzed ?? 0),
                  total: ev.total ?? latestProgress.total,
                  matches: seenMap.size,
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
            }
          }

          const remainingLine = buffer.trim();
          if (remainingLine) {
            try {
              const ev = JSON.parse(remainingLine);
              if (ev.type === 'done') handleDoneEvent(ev);
            } catch {
              // ignore trailing partial frame
            }
          }

          commitStreamingState(true);

          if (chunkHasMore && !controller.signal.aborted) {
            continue;
          }

          if (!receivedDone && !controller.signal.aborted) {
            const morePending = latestProgress.total === 0 || latestProgress.analyzed < latestProgress.total;
            if (morePending) {
              consecutiveErrors = latestProgress.analyzed > startOffset ? 0 : consecutiveErrors + 1;
              if (consecutiveErrors <= MAX_CONSECUTIVE_ERRORS) {
                startOffset = Math.max(startOffset, latestProgress.analyzed);
                setScanStatus(
                  latestProgress.total > 0
                    ? `Continuing scan (${startOffset.toLocaleString()} / ${latestProgress.total.toLocaleString()})...`
                    : 'Reconnecting fundamental screener...'
                );
                await sleepAbortable(consecutiveErrors > 0 ? 350 * consecutiveErrors : 50);
                continue;
              }
            }
            const finalRows = sortFundamentalRows(Array.from(seenMap.values()), sortBy);
            setRows(finalRows);
            setScanStatus(`Completed · ${finalRows.length.toLocaleString()} match(es)`);
            break;
          }
        } catch (streamErr: any) {
          if (streamErr?.name === 'AbortError' || controller.signal.aborted) {
            throw streamErr;
          }
          const madeProgress = latestProgress.analyzed > startOffset;
          consecutiveErrors = madeProgress ? 0 : consecutiveErrors + 1;
          if (!receivedDone && consecutiveErrors <= MAX_CONSECUTIVE_ERRORS) {
            startOffset = Math.max(startOffset, latestProgress.analyzed);
            setScanStatus(
              latestProgress.total > 0
                ? `Reconnecting scan (${startOffset.toLocaleString()} / ${latestProgress.total.toLocaleString()})...`
                : `Reconnecting fundamental screener (${consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS})...`
            );
            await sleepAbortable(Math.min(2500, 400 * Math.pow(2, Math.max(0, consecutiveErrors - 1))));
            continue;
          }
          throw streamErr;
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        setScanStatus('Scan stopped');
      } else {
        setError(err?.message || 'Failed to execute fundamental screener');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setScanning(false);
    }
  };

  const visibleRows = rows.filter((r) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.trim().toLowerCase();
    return (
      r.ticker.toLowerCase().includes(q) ||
      r.company.toLowerCase().includes(q) ||
      (r.industry || '').toLowerCase().includes(q)
    );
  });

  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.analyzed / progress.total) * 100)) : 0;

  return (
    <div className="space-y-4">
      {/* Control Card */}
      <div className="bg-[#0e1118] border border-[#1f2533] rounded-xl p-3.5 sm:p-4 space-y-3.5 shadow-lg">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-xs sm:text-sm font-bold text-white font-mono flex items-center gap-1.5">
              <Building2 className="w-4 h-4 text-emerald-400" />
              <span>MODE A · WHOLE-MARKET FUNDAMENTAL SCREENER</span>
            </h2>
            <p className="text-[10.5px] text-slate-400 font-mono mt-0.5 flex items-center gap-1.5">
              <Globe className="w-3 h-3 text-emerald-400 shrink-0" />
              <span>{universeCountLabel} · Financials, Valuation, Growth, ROIC &amp; Ownership</span>
            </p>
          </div>

          {/* Quality Filter Pill Switch */}
          <div className="inline-flex rounded-lg bg-[#080a0f] border border-[#22293a] p-0.5 font-mono text-[10.5px]">
            <button
              type="button"
              onClick={() => handleQualitySwitch('good')}
              className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer ${
                qualityFilter === 'good'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <TrendingUp className="w-3 h-3" />
              <span>Good Stocks</span>
            </button>
            <button
              type="button"
              onClick={() => handleQualitySwitch('bad')}
              className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer ${
                qualityFilter === 'bad'
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 font-bold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <TrendingDown className="w-3 h-3" />
              <span>Bad Stocks</span>
            </button>
            <button
              type="button"
              onClick={() => handleQualitySwitch('all')}
              className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer ${
                qualityFilter === 'all'
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 font-bold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Award className="w-3 h-3" />
              <span>All Stocks</span>
            </button>
          </div>
        </div>

        {/* Quality Preset Description */}
        <div
          className={`px-3 py-2 rounded-lg border text-[10.5px] font-mono ${
            qualityFilter === 'good'
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
              : qualityFilter === 'bad'
              ? 'bg-rose-500/10 border-rose-500/25 text-rose-200'
              : 'bg-cyan-500/10 border-cyan-500/25 text-cyan-200'
          }`}
        >
          {qualityFilter === 'good'
            ? 'Good Stocks Filter: High profitability & ROIC, positive free cash flow, consistent growth, manageable debt, low share dilution & fair valuation.'
            : qualityFilter === 'bad'
            ? 'Bad Stocks Filter: Weak profitability/ROIC, declining revenue or earnings, heavy debt, negative free cash flow, heavy dilution, or stretched valuation.'
            : 'All Stocks Filter: Ranks every screened company across all quality tiers (0–100) matching your quantitative thresholds.'}
        </div>

        {/* Filter Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 text-[11px] font-mono">
          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Market Cap</span>
            <select
              value={marketCap}
              onChange={(e) => setMarketCap(e.target.value as MarketCapFilter)}
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              <option value="all">All Caps</option>
              <option value="mega">Mega (&ge; $200B)</option>
              <option value="large">Large ($10B–$200B)</option>
              <option value="mid">Mid ($2B–$10B)</option>
              <option value="small">Small ($300M–$2B)</option>
              <option value="micro">Micro (&lt; $300M)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Industry / Sector</span>
            <select
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              {INDUSTRY_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Country</span>
            <input
              type="text"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              placeholder="ALL or United States"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Min Score (0-100)</span>
            <input
              type="number"
              min={0}
              max={100}
              value={minScore}
              onChange={(e) => setMinScore(e.target.value)}
              placeholder="e.g. 70"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Max Score (0-100)</span>
            <input
              type="number"
              min={0}
              max={100}
              value={maxScore}
              onChange={(e) => setMaxScore(e.target.value)}
              placeholder="e.g. 100"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Sort Results By</span>
            <select
              value={sortBy}
              onChange={(e) => handleSortChange(e.target.value as FundamentalSortBy)}
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              <option value="highest_score">Highest Score</option>
              <option value="lowest_score">Lowest Score</option>
              <option value="highest_growth">Highest Growth</option>
              <option value="best_valuation">Best Valuation</option>
              <option value="best_profitability">Best Profitability</option>
              <option value="lowest_risk">Lowest Financial Risk</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Min Rev Growth %</span>
            <input
              type="number"
              step="0.5"
              value={minRevenueGrowth}
              onChange={(e) => setMinRevenueGrowth(e.target.value)}
              placeholder="Any"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Min EPS Growth %</span>
            <input
              type="number"
              step="0.5"
              value={minEpsGrowth}
              onChange={(e) => setMinEpsGrowth(e.target.value)}
              placeholder="Any"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Max P/E</span>
            <input
              type="number"
              step="1"
              value={maxPe}
              onChange={(e) => setMaxPe(e.target.value)}
              placeholder="Any"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Max Fwd P/E</span>
            <input
              type="number"
              step="1"
              value={maxForwardPe}
              onChange={(e) => setMaxForwardPe(e.target.value)}
              placeholder="Any"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Max PEG</span>
            <input
              type="number"
              step="0.1"
              value={maxPeg}
              onChange={(e) => setMaxPeg(e.target.value)}
              placeholder="Any"
              className="w-full bg-[#090c12] border border-[#252d3f] rounded px-2 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[9.5px] text-slate-400 uppercase block">Min ROIC % / Max Debt</span>
            <div className="grid grid-cols-2 gap-1">
              <input
                type="number"
                step="1"
                value={minRoic}
                onChange={(e) => setMinRoic(e.target.value)}
                placeholder="ROIC%"
                title="Minimum ROIC %"
                className="w-full bg-[#090c12] border border-[#252d3f] rounded px-1.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
              />
              <input
                type="number"
                step="0.5"
                value={maxDebtToEbitda}
                onChange={(e) => setMaxDebtToEbitda(e.target.value)}
                placeholder="D/EB"
                title="Max Debt/EBITDA"
                className="w-full bg-[#090c12] border border-[#252d3f] rounded px-1.5 py-1.5 text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </label>
        </div>

        {/* Custom Tickers, Scope + Run Actions */}
        <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center justify-between pt-1">
          <div className="inline-flex rounded-lg bg-[#080a0f] border border-[#22293a] p-0.5 font-mono text-[10.5px] shrink-0">
            <button
              type="button"
              onClick={() => setUniverseScope('whole_market')}
              className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                universeScope === 'whole_market'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Whole US Market
            </button>
            <button
              type="button"
              onClick={() => setUniverseScope('benchmark')}
              className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                universeScope === 'benchmark'
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 font-bold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Core 75 Quick Scan
            </button>
          </div>
          <div className="flex-1 flex items-center gap-2 bg-[#090c12] border border-[#252d3f] rounded px-2.5 py-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <input
              type="text"
              value={customTickers}
              onChange={(e) => setCustomTickers(e.target.value)}
              placeholder="Optional custom tickers (e.g. AAPL, MSFT, JPM) — blank scans entire US stock market"
              className="w-full bg-transparent text-[11px] font-mono text-slate-100 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {scanning ? (
              <button
                type="button"
                onClick={handleStop}
                className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-[11px] font-mono font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3 h-3" />
                <span>Stop Scan</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleScan}
                className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[11px] font-mono font-bold inline-flex items-center gap-1.5 shadow-md shadow-emerald-500/10 cursor-pointer"
              >
                <Play className="w-3 h-3" />
                <span>{universeScope === 'whole_market' && !customTickers.trim() ? 'Scan Whole Stock Market' : 'Run Fundamental Screener'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Progress Bar */}
        {(scanning || progress.total > 0) && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
              <span>
                {scanning ? (
                  <span className="inline-flex items-center gap-1.5 text-cyan-300">
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    {scanStatus || `Scanning live financial statements... ${progress.analyzed.toLocaleString()}/${progress.total ? progress.total.toLocaleString() : '?'}`}
                  </span>
                ) : (
                  <span>
                    {scanStatus || `Completed ${progress.analyzed.toLocaleString()}/${progress.total.toLocaleString()} companies · ${rows.length.toLocaleString()} matches`}
                  </span>
                )}
              </span>
              <span className="tabular-nums text-emerald-400 font-bold">{progress.matches} matched</span>
            </div>
            <div className="w-full h-1.5 bg-[#080a0f] rounded-full overflow-hidden border border-[#1d2433]">
              <div
                className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 text-[11px] font-mono flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Results Table */}
      <div className="bg-[#0e1118] border border-[#1f2533] rounded-xl overflow-hidden shadow-lg">
        <div className="px-3.5 py-2.5 border-b border-[#1f2533] flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#111520]">
          <div className="text-[11px] font-mono text-slate-300">
            <strong className="text-white">{visibleRows.length}</strong> ranked companies
            <span className="text-slate-500"> · Click any row to open full Fundamental Analyzer report</span>
          </div>
          <div className="flex items-center gap-1.5 bg-[#090c12] border border-[#232b3d] rounded px-2 py-1">
            <Search className="w-3 h-3 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter table ticker/company..."
              className="bg-transparent text-[10.5px] font-mono text-slate-200 focus:outline-none w-44"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse font-mono text-[11px]">
            <thead>
              <tr className="bg-[#090c12] border-b border-[#1d2332] text-[9.5px] uppercase text-slate-400 tracking-wider">
                <th className="py-2 px-3">Ticker</th>
                <th className="py-2 px-3">Company</th>
                <th className="py-2 px-3 text-right">Price</th>
                <th className="py-2 px-3 text-center">Score</th>
                <th className="py-2 px-3">Classification</th>
                <th className="py-2 px-3 text-center">Val</th>
                <th className="py-2 px-3 text-center">Prof</th>
                <th className="py-2 px-3 text-center">Growth</th>
                <th className="py-2 px-3 text-center">Health</th>
                <th className="py-2 px-3 text-center">Mgmt</th>
                <th className="py-2 px-3">Main Ranking Reasons</th>
                <th className="py-2 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181e2c]">
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={12} className="py-10 text-center text-slate-500 text-xs">
                    {scanning
                      ? 'Evaluating real income statements, balance sheets, and cash flows...'
                      : 'Click "Run Fundamental Screener" to scan companies and rank by 0–100 financial quality.'}
                  </td>
                </tr>
              ) : (
                visibleRows.slice(0, visibleLimit).map((row) => (
                  <tr
                    key={row.ticker}
                    onClick={() => onOpenFundamentalAnalyzer(row.ticker)}
                    className="hover:bg-[#151a26] transition-colors cursor-pointer"
                  >
                    <td className="py-2 px-3 font-bold text-cyan-300 whitespace-nowrap">
                      {row.ticker}
                    </td>
                    <td className="py-2 px-3 max-w-[190px]">
                      <div className="text-slate-100 truncate font-medium">{row.company}</div>
                      <div className="text-[9.5px] text-slate-500 truncate">
                        {row.industryBucketLabel} · {formatCompactCurrency(row.marketCap)}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums text-slate-200 whitespace-nowrap">
                      {row.price !== null ? `$${row.price.toFixed(2)}` : 'N/A'}
                    </td>
                    <td className="py-2 px-3 text-center">
                      <span
                        className={`inline-block min-w-[38px] px-1.5 py-0.5 rounded font-bold tabular-nums ${
                          row.overallScore >= 80
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : row.overallScore >= 65
                            ? 'bg-cyan-500/20 text-cyan-300'
                            : row.overallScore >= 45
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {row.overallScore}
                      </span>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded border text-[9.5px] font-bold ${classificationStyle(
                          row.classification
                        )}`}
                      >
                        {row.classification}
                      </span>
                    </td>
                    <td className={`py-2 px-3 text-center tabular-nums font-bold ${pillarTextClass(row.valuationScore)}`}>
                      {row.valuationScore}
                    </td>
                    <td className={`py-2 px-3 text-center tabular-nums font-bold ${pillarTextClass(row.profitabilityScore)}`}>
                      {row.profitabilityScore}
                    </td>
                    <td className={`py-2 px-3 text-center tabular-nums font-bold ${pillarTextClass(row.growthScore)}`}>
                      {row.growthScore}
                    </td>
                    <td className={`py-2 px-3 text-center tabular-nums font-bold ${pillarTextClass(row.healthScore)}`}>
                      {row.healthScore}
                    </td>
                    <td className={`py-2 px-3 text-center tabular-nums font-bold ${pillarTextClass(row.managementScore)}`}>
                      {row.managementScore}
                    </td>
                    <td className="py-2 px-3 text-[10px] text-slate-300 max-w-[260px]">
                      <div className="line-clamp-2">{row.rankingReasons.join(' · ')}</div>
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onOpenFundamentalAnalyzer(row.ticker)}
                          className="px-2 py-1 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 rounded text-[9.5px] text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>Fund.</span>
                          <ArrowRight className="w-2.5 h-2.5" />
                        </button>
                        {onOpenTechnicalAnalyzer && (
                          <button
                            type="button"
                            onClick={() => onOpenTechnicalAnalyzer(row.ticker)}
                            className="px-2 py-1 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 rounded text-[9.5px] text-cyan-300 cursor-pointer"
                            title="Open in Technical Analyzer"
                          >
                            Tech
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {visibleRows.length > visibleLimit && (
          <div className="px-3.5 py-2.5 border-t border-[#1f2533] flex flex-wrap items-center justify-center gap-2 bg-[#111520]">
            <button
              type="button"
              onClick={() => setVisibleLimit((n) => n + 200)}
              className="px-3 py-1 bg-[#1b212f] hover:bg-[#252d40] border border-[#2a3449] text-slate-200 text-[10px] font-mono rounded transition-colors cursor-pointer"
            >
              Show 200 More ({visibleRows.length - visibleLimit} remaining)
            </button>
            <button
              type="button"
              onClick={() => setVisibleLimit(visibleRows.length)}
              className="px-3 py-1 bg-[#131722] hover:bg-[#1c2232] border border-[#22293b] text-cyan-300 text-[10px] font-mono rounded transition-colors cursor-pointer"
            >
              Show All {visibleRows.length}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
