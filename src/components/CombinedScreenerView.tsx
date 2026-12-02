import React, { useRef, useState } from 'react';
import {
  CombinedScreenerFilters,
  CombinedScreenerRow,
  CombinedSortBy,
} from '../types/combined';
import { FundamentalQualityFilter, MarketCapBucket } from '../types/fundamental';
import { ScreenerOrderTypeFilter } from '../types/market';
import { formatCompactCurrency } from '../engine/fundamentalEngine';
import { formatPrice } from '../engine/indicators';
import { resolveHoldingDuration } from '../engine/precisionFilter';
import { SIGNAL_CHOICES_MAP } from '../engine/screenerEngine';
import { safeParseNdjsonLine } from '../engine/streamUtils';
import {
  Play,
  Square,
  Download,
  Search,
  RefreshCw,
  AlertTriangle,
  ArrowRight,
  Clock,
  SlidersHorizontal,
} from 'lucide-react';

interface CombinedScreenerViewProps {
  onOpenCombinedAnalyzer: (symbol: string, holdDays: number) => void;
  onUpdateTabTitle?: (title: string) => void;
  defaultTitle?: string;
}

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

const SECTOR_OPTIONS = [
  { value: 'ALL', label: 'All US Sectors & Industries' },
  { value: 'Technology', label: 'Technology (All)' },
  { value: 'Software', label: 'Software & Cloud' },
  { value: 'Semiconductors', label: 'Semiconductors' },
  { value: 'Financial', label: 'Financials & Banks' },
  { value: 'Real Estate', label: 'Real Estate / REITs' },
  { value: 'Health', label: 'Healthcare & Biotech' },
  { value: 'Energy', label: 'Energy & Oil/Gas' },
  { value: 'Consumer Discretionary', label: 'Consumer Discretionary' },
  { value: 'Consumer Staples', label: 'Consumer Staples' },
  { value: 'Industrials', label: 'Industrials & Aerospace' },
  { value: 'Communication', label: 'Communication Services' },
  { value: 'Utilities', label: 'Utilities' },
  { value: 'Materials', label: 'Basic Materials' },
];

function sortRowsClient(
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

function parseOptNum(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function scoreTone(score: number): string {
  if (score >= 76) return 'text-emerald-400';
  if (score >= 62) return 'text-emerald-300';
  if (score >= 50) return 'text-amber-300';
  return 'text-rose-400';
}

export const CombinedScreenerView: React.FC<CombinedScreenerViewProps> = ({
  onOpenCombinedAnalyzer,
  onUpdateTabTitle,
  defaultTitle = 'Combined Screener',
}) => {
  // Holding Period
  const [holdDaysInput, setHoldDaysInput] = useState<string>('14');
  // Regular (Technical) Controls
  const [signalChoice, setSignalChoice] = useState<'1' | '2' | '3' | '4' | '5' | '6' | '7'>('2');
  const [orderTypeFilter, setOrderTypeFilter] = useState<ScreenerOrderTypeFilter>('all');
  const [limitPriceInput, setLimitPriceInput] = useState<string>('');
  const [minPrice, setMinPrice] = useState<string>('');
  const [maxPrice, setMaxPrice] = useState<string>('');
  const [minAvgVolume, setMinAvgVolume] = useState<string>('0');
  const [targetProfitPct, setTargetProfitPct] = useState<string>('');
  const [selectedVolRatings, setSelectedVolRatings] = useState<number[]>([]);
  // Fundamental Controls
  const [qualityFilter, setQualityFilter] = useState<FundamentalQualityFilter>('good');
  const [marketCap, setMarketCap] = useState<MarketCapBucket>('ALL');
  const [minFundScore, setMinFundScore] = useState<string>('');
  const [maxFundScore, setMaxFundScore] = useState<string>('');
  const [minRevGrowth, setMinRevGrowth] = useState<string>('');
  const [maxPE, setMaxPE] = useState<string>('');
  const [minROIC, setMinROIC] = useState<string>('');
  const [maxDebtEbitda, setMaxDebtEbitda] = useState<string>('');
  // Sector & Sort & Scope
  const [sector, setSector] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<CombinedSortBy>('combined_desc');
  const [universeScope, setUniverseScope] = useState<'whole_market' | 'benchmark'>('whole_market');

  // Stream State
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ analyzed: 0, total: 0, matches: 0 });
  const [results, setResults] = useState<CombinedScreenerRow[]>([]);
  const [tableSearch, setTableSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(200);

  const abortRef = useRef<AbortController | null>(null);
  const sortByRef = useRef<CombinedSortBy>(sortBy);
  sortByRef.current = sortBy;

  const parsedHoldDays =
    holdDaysInput.trim() === ''
      ? 14
      : Math.max(0, Math.min(365, parseInt(holdDaysInput, 10) || 0));
  const holdHorizon = resolveHoldingDuration(parsedHoldDays);

  const toggleVolRating = (lvl: number) => {
    setSelectedVolRatings((prev) =>
      prev.includes(lvl) ? prev.filter((v) => v !== lvl) : [...prev, lvl].sort((a, b) => a - b)
    );
  };

  const handleSortChange = (next: CombinedSortBy) => {
    setSortBy(next);
    sortByRef.current = next;
    if (results.length > 0) {
      setResults((prev) => sortRowsClient(prev, next));
    }
  };

  const handleStopScan = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setScanning(false);
    setScanStatus('Combined scan stopped');
  };

  const handleResetFilters = () => {
    setHoldDaysInput('14');
    setSignalChoice('2');
    setOrderTypeFilter('all');
    setLimitPriceInput('');
    setMinPrice('');
    setMaxPrice('');
    setMinAvgVolume('0');
    setTargetProfitPct('');
    setSelectedVolRatings([]);
    setQualityFilter('good');
    setMarketCap('ALL');
    setMinFundScore('');
    setMaxFundScore('');
    setMinRevGrowth('');
    setMaxPE('');
    setMinROIC('');
    setMaxDebtEbitda('');
    setSector('ALL');
    setSortBy('combined_desc');
    sortByRef.current = 'combined_desc';
    setUniverseScope('whole_market');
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
        ? `Loading whole US stock market universe (${holdHorizon.shortLabel} hold)...`
        : `Loading core benchmark US stocks (${holdHorizon.shortLabel} hold)...`
    );
    onUpdateTabTitle?.(`${defaultTitle} · ${holdHorizon.shortLabel}`);

    const pLo = minPrice.trim() ? parseFloat(minPrice) : 0;
    const pHi = maxPrice.trim() ? parseFloat(maxPrice) : Infinity;
    const parsedLim =
      orderTypeFilter === 'limit' && limitPriceInput.trim()
        ? parseFloat(limitPriceInput)
        : NaN;

    const basePayload: CombinedScreenerFilters = {
      holdDays: holdHorizon.holdDays,
      priceFilterEnabled: Boolean(minPrice.trim() || maxPrice.trim()),
      minPrice: isNaN(pLo) ? 0 : pLo,
      maxPrice: isNaN(pHi) ? Infinity : pHi,
      sector,
      signalChoice,
      orderTypeFilter,
      limitPrice: !isNaN(parsedLim) && parsedLim > 0 ? parsedLim : null,
      minAvgVolume: parseFloat(minAvgVolume) || 0,
      targetProfitPct: Math.max(0, parseFloat(targetProfitPct) || 0),
      volatilityRatings: selectedVolRatings.length > 0 ? selectedVolRatings : undefined,
      qualityFilter,
      marketCap,
      minFundamentalScore: parseOptNum(minFundScore),
      maxFundamentalScore: parseOptNum(maxFundScore),
      minRevenueGrowthPct: parseOptNum(minRevGrowth),
      maxPE: parseOptNum(maxPE),
      minROIC: parseOptNum(minROIC),
      maxDebtToEbitda: parseOptNum(maxDebtEbitda),
      sortBy: sortByRef.current,
      universeScope,
    };

    try {
      const rowMap = new Map<string, CombinedScreenerRow>();
      let latestProgress = { analyzed: 0, total: 0, matches: 0 };
      let lastUiCommit = 0;
      let startOffset = 0;
      let receivedDone = false;
      let consecutiveErrors = 0;
      let chunkIndex = 0;
      const MAX_CONSECUTIVE_ERRORS = 5;
      const MAX_CHUNKS = 350;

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

      while (!controller.signal.aborted && chunkIndex < MAX_CHUNKS) {
        chunkIndex++;
        let chunkNextOffset = startOffset;
        let chunkHasMore = false;
        let chunkDone = false;

        try {
          const response = await fetch('/api/combined/screener/stream', {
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

          if (!response.ok || !response.body) {
            throw new Error(`Combined screener HTTP error ${response.status}`);
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          const processLine = (line: string) => {
            const parsed = safeParseNdjsonLine(line);
            if (!parsed.ok) return;
            const msg = parsed.data;

            if (msg.type === 'init') {
              const total = msg.total || 0;
              latestProgress = {
                analyzed: msg.analyzed || startOffset,
                total,
                matches: rowMap.size,
              };
              setProgress(latestProgress);
              setScanStatus(
                `Scanning ${total.toLocaleString()} US stocks (${holdHorizon.shortLabel} hold · Technical + Fundamental)...`
              );
            } else if (msg.type === 'heartbeat') {
              if ((msg.total || 0) > 0) {
                latestProgress = {
                  analyzed: Math.max(latestProgress.analyzed, msg.analyzed || 0),
                  total: msg.total,
                  matches: rowMap.size,
                };
                setProgress(latestProgress);
              }
            } else if (msg.type === 'progress') {
              if (Array.isArray(msg.newRows) && msg.newRows.length > 0) {
                for (const r of msg.newRows as CombinedScreenerRow[]) {
                  rowMap.set(r.symbol, r);
                }
              }
              latestProgress = {
                analyzed: msg.analyzed ?? latestProgress.analyzed,
                total: msg.total ?? latestProgress.total,
                matches: rowMap.size,
              };
              const now = Date.now();
              if (
                now - lastUiCommit >= 220 ||
                (Array.isArray(msg.newRows) && msg.newRows.length > 0 && now - lastUiCommit >= 100)
              ) {
                lastUiCommit = now;
                setProgress(latestProgress);
                setResults(sortRowsClient(Array.from(rowMap.values()), sortByRef.current));
              }
            } else if (msg.type === 'done') {
              chunkDone = true;
              chunkNextOffset =
                typeof msg.nextOffset === 'number' ? msg.nextOffset : latestProgress.analyzed;
              chunkHasMore = Boolean(msg.hasMore);
              const finalRows = Array.isArray(msg.results)
                ? (msg.results as CombinedScreenerRow[])
                : [];
              for (const r of finalRows) {
                rowMap.set(r.symbol, r);
              }
              const sorted = sortRowsClient(Array.from(rowMap.values()), sortByRef.current);
              const finalTotal = msg.total ?? latestProgress.total;
              const finalAnalyzed = msg.analyzed ?? chunkNextOffset;
              latestProgress = {
                analyzed: finalAnalyzed,
                total: finalTotal,
                matches: sorted.length,
              };
              setProgress(latestProgress);
              setResults(sorted);
              if (!chunkHasMore) {
                receivedDone = true;
                setScanStatus(
                  `Combined scan complete: ${sorted.length} US stocks matched across ${finalAnalyzed.toLocaleString()} evaluated`
                );
              }
            } else if (msg.type === 'error') {
              throw new Error(msg.error || 'Combined screener error');
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let nlIdx = buffer.indexOf('\n');
            while (nlIdx !== -1) {
              const line = buffer.slice(0, nlIdx).trim();
              buffer = buffer.slice(nlIdx + 1);
              if (line) processLine(line);
              nlIdx = buffer.indexOf('\n');
            }
          }
          if (buffer.trim()) processLine(buffer.trim());

          if (chunkDone) {
            consecutiveErrors = 0;
            if (!chunkHasMore) break;
            startOffset = Math.max(startOffset + 1, chunkNextOffset);
          } else {
            throw new Error('Chunk stream closed unexpectedly');
          }
        } catch (chunkErr: any) {
          if (chunkErr?.name === 'AbortError' || controller.signal.aborted) break;
          consecutiveErrors++;
          const resumeOffset = Math.max(startOffset, latestProgress.analyzed);
          if (consecutiveErrors > MAX_CONSECUTIVE_ERRORS) {
            throw chunkErr;
          }
          startOffset = resumeOffset;
          setScanStatus(
            `Resuming scan at ${resumeOffset.toLocaleString()} / ${(
              latestProgress.total || 0
            ).toLocaleString()}...`
          );
          await sleepAbortable(700 * consecutiveErrors);
        }
      }

      if (!controller.signal.aborted && !receivedDone && latestProgress.total > 0) {
        setScanStatus(
          `Paused at ${latestProgress.analyzed.toLocaleString()} / ${latestProgress.total.toLocaleString()} stocks (${rowMap.size} matched).`
        );
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setScanError(err?.message || 'Failed to run combined screener.');
      setScanStatus('Combined scan failed');
    } finally {
      setScanning(false);
    }
  };

  const handleExportCsv = () => {
    if (results.length === 0) return;
    const headers = [
      'Ticker',
      'Company',
      'Sector',
      'Price',
      'HoldDays',
      'CombinedScore',
      'CombinedVerdict',
      'Alignment',
      'TechScore',
      'Signal',
      'Confidence',
      'Grade',
      'OrderAction',
      'TP%',
      'SL%',
      'RR',
      'FundScore',
      'FundClass',
      'PE',
      'RevGrowth%',
      'ROIC%',
      'Debt/EBITDA',
    ];
    const lines = [headers.join(',')];
    for (const r of results) {
      lines.push(
        [
          r.symbol,
          `"${(r.name || '').replace(/"/g, '""')}"`,
          `"${(r.sector || '').replace(/"/g, '""')}"`,
          r.price,
          r.holdDays,
          r.combinedScore,
          `"${r.combinedVerdict}"`,
          `"${r.alignmentLabel}"`,
          r.technicalScore100,
          `"${r.signal}"`,
          r.confidence,
          r.grade,
          `"${r.orderInstruction || ''}"`,
          r.tpPct ?? '',
          r.slPct ?? '',
          r.riskReward ?? '',
          r.fundamentalScore,
          r.classification,
          r.peRatio ?? '',
          r.revenueGrowthYoYPct ?? '',
          r.roicPct ?? '',
          r.debtToEbitda ?? '',
        ].join(',')
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `combined_stocks_${holdHorizon.holdDays}d_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredResults = tableSearch.trim()
    ? results.filter((r) => {
        const q = tableSearch.trim().toLowerCase();
        return (
          r.symbol.toLowerCase().includes(q) ||
          r.name.toLowerCase().includes(q) ||
          r.sector.toLowerCase().includes(q) ||
          r.alignmentLabel.toLowerCase().includes(q)
        );
      })
    : results;

  const displayedResults = filteredResults.slice(0, visibleLimit);
  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.analyzed / progress.total) * 100)) : 0;

  return (
    <div className="space-y-4">
      {/* Filter Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Card 1: Hold Position & Universe Scope */}
        <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-3">
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5" /> Hold Position · Scope (US Stocks)
          </div>
          <div>
            <label className="text-[10px] font-mono text-slate-400 block mb-1">
              Hold Position (Days: 0 = Same Day, 1–365)
            </label>
            <input
              type="number"
              min={0}
              max={365}
              value={holdDaysInput}
              onChange={(e) => setHoldDaysInput(e.target.value)}
              data-testid="combined-screener-hold-days"
              className="w-full px-2.5 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div className="grid grid-cols-4 gap-1">
            {HOLD_DAY_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setHoldDaysInput(String(p.days))}
                className={`py-1 text-[10px] font-mono rounded border transition-colors cursor-pointer ${
                  parsedHoldDays === p.days
                    ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-bold'
                    : 'bg-[#0a0c10] border-[#252b3b] text-slate-400 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="text-[10px] font-mono text-slate-400">
            Active Horizon:{' '}
            <span className="text-cyan-300 font-semibold">{holdHorizon.shortLabel}</span> ·{' '}
            {parsedHoldDays <= 3
              ? '65% Tech / 35% Fund'
              : parsedHoldDays <= 21
              ? '50% Tech / 50% Fund'
              : '35% Tech / 65% Fund'}
          </div>
          <div>
            <label className="text-[10px] font-mono text-slate-400 block mb-1">
              Market Universe
            </label>
            <select
              value={universeScope}
              onChange={(e) =>
                setUniverseScope(e.target.value as 'whole_market' | 'benchmark')
              }
              className="w-full px-2.5 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              <option value="whole_market">Whole US Market (~15,500+ Stocks)</option>
              <option value="benchmark">Core Bellwethers (~190 Stocks · Instant)</option>
            </select>
          </div>
        </div>

        {/* Card 2: Regular (Technical) Filters */}
        <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-2.5">
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-cyan-400">
            Regular (Technical) Filters
          </div>
          <div>
            <label className="text-[10px] font-mono text-slate-400 block mb-1">
              Technical Signal Bias
            </label>
            <select
              value={signalChoice}
              onChange={(e) => setSignalChoice(e.target.value as any)}
              className="w-full px-2.5 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-500"
            >
              {Object.entries(SIGNAL_CHOICES_MAP).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">
                Order Type
              </label>
              <select
                value={orderTypeFilter}
                onChange={(e) => setOrderTypeFilter(e.target.value as ScreenerOrderTypeFilter)}
                className="w-full px-2 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-slate-200"
              >
                <option value="all">All Orders</option>
                <option value="market">Market Only</option>
                <option value="limit">Limit Only</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">
                Target Gain %
              </label>
              <input
                type="number"
                value={targetProfitPct}
                onChange={(e) => setTargetProfitPct(e.target.value)}
                placeholder="e.g. 5"
                className="w-full px-2 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-white"
              />
            </div>
          </div>

          {orderTypeFilter === 'limit' && (
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">
                Max/Target Limit Price ($)
              </label>
              <input
                type="number"
                value={limitPriceInput}
                onChange={(e) => setLimitPriceInput(e.target.value)}
                placeholder="Optional limit price"
                className="w-full px-2 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-white"
              />
            </div>
          )}

          <div className="grid grid-cols-3 gap-1.5">
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">Min $</label>
              <input
                type="number"
                value={minPrice}
                onChange={(e) => setMinPrice(e.target.value)}
                placeholder="Any"
                className="w-full px-2 py-1 bg-[#0a0c10] border border-[#252b3b] rounded text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">Max $</label>
              <input
                type="number"
                value={maxPrice}
                onChange={(e) => setMaxPrice(e.target.value)}
                placeholder="Any"
                className="w-full px-2 py-1 bg-[#0a0c10] border border-[#252b3b] rounded text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">Min Vol</label>
              <input
                type="number"
                value={minAvgVolume}
                onChange={(e) => setMinAvgVolume(e.target.value)}
                placeholder="0"
                className="w-full px-2 py-1 bg-[#0a0c10] border border-[#252b3b] rounded text-xs font-mono text-white"
              />
            </div>
          </div>
        </div>

        {/* Card 3: Fundamental Filters */}
        <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-2.5">
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-emerald-400">
            Fundamental Quality Filters
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(['good', 'bad', 'all'] as FundamentalQualityFilter[]).map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setQualityFilter(q)}
                className={`py-1.5 text-[11px] font-mono font-semibold rounded border transition-colors cursor-pointer ${
                  qualityFilter === q
                    ? q === 'good'
                      ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                      : q === 'bad'
                      ? 'bg-rose-500/20 border-rose-500/50 text-rose-300'
                      : 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300'
                    : 'bg-[#0a0c10] border-[#252b3b] text-slate-400 hover:text-white'
                }`}
              >
                {q === 'good' ? 'Good' : q === 'bad' ? 'Bad' : 'All'}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">Market Cap</label>
              <select
                value={marketCap}
                onChange={(e) => setMarketCap(e.target.value as MarketCapBucket)}
                className="w-full px-2 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-slate-200"
              >
                <option value="ALL">All Caps</option>
                <option value="MEGA">Mega ($200B+)</option>
                <option value="LARGE">Large ($10B–200B)</option>
                <option value="MID">Mid ($2B–10B)</option>
                <option value="SMALL">Small (&lt;$2B)</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">
                Min Fund Score
              </label>
              <input
                type="number"
                value={minFundScore}
                onChange={(e) => setMinFundScore(e.target.value)}
                placeholder="0–100"
                className="w-full px-2 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">
                Min Rev Gr %
              </label>
              <input
                type="number"
                value={minRevGrowth}
                onChange={(e) => setMinRevGrowth(e.target.value)}
                placeholder="e.g. 10"
                className="w-full px-2 py-1 bg-[#0a0c10] border border-[#252b3b] rounded text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">Max P/E</label>
              <input
                type="number"
                value={maxPE}
                onChange={(e) => setMaxPE(e.target.value)}
                placeholder="e.g. 30"
                className="w-full px-2 py-1 bg-[#0a0c10] border border-[#252b3b] rounded text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">Min ROIC %</label>
              <input
                type="number"
                value={minROIC}
                onChange={(e) => setMinROIC(e.target.value)}
                placeholder="e.g. 12"
                className="w-full px-2 py-1 bg-[#0a0c10] border border-[#252b3b] rounded text-xs font-mono text-white"
              />
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">
                Max Debt/EBITDA
              </label>
              <input
                type="number"
                value={maxDebtEbitda}
                onChange={(e) => setMaxDebtEbitda(e.target.value)}
                placeholder="e.g. 3"
                className="w-full px-2 py-1 bg-[#0a0c10] border border-[#252b3b] rounded text-xs font-mono text-white"
              />
            </div>
          </div>
        </div>

        {/* Card 4: Sector, Volatility, Sort & Run */}
        <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-2.5 flex flex-col justify-between">
          <div className="space-y-2.5">
            <div className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" /> Sector · Volatility · Sort
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">
                Sector / Industry
              </label>
              <select
                value={sector}
                onChange={(e) => setSector(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-slate-200"
              >
                {SECTOR_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">
                Volatility Rating (1–10)
              </label>
              <div className="grid grid-cols-10 gap-1">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((lvl) => {
                  const active = selectedVolRatings.includes(lvl);
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => toggleVolRating(lvl)}
                      className={`py-1 text-[10px] font-mono rounded border cursor-pointer ${
                        active
                          ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-300 font-bold'
                          : 'bg-[#0a0c10] border-[#252b3b] text-slate-400 hover:text-white'
                      }`}
                    >
                      {lvl}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="text-[10px] font-mono text-slate-400 block mb-1">Sort Results</label>
              <select
                value={sortBy}
                onChange={(e) => handleSortChange(e.target.value as CombinedSortBy)}
                className="w-full px-2.5 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-slate-200"
              >
                <option value="combined_desc">Highest Combined Score</option>
                <option value="fundamental_desc">Highest Fundamental Score</option>
                <option value="technical_desc">Highest Technical Score</option>
                <option value="growth_desc">Highest Growth Score</option>
                <option value="valuation_desc">Best Valuation Score</option>
                <option value="profitability_desc">Best Profitability Score</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-2">
            {scanning ? (
              <button
                type="button"
                onClick={handleStopScan}
                data-testid="combined-screener-stop"
                className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold font-mono rounded-lg transition-colors cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" /> Stop Scan
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartScan}
                data-testid="combined-screener-run"
                className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold font-mono rounded-lg transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Run Combined Scan
              </button>
            )}
            <button
              type="button"
              onClick={handleResetFilters}
              title="Reset filters"
              className="px-2.5 py-2 bg-[#161a24] hover:bg-[#1e2330] border border-[#252b3b] text-slate-300 rounded-lg text-xs font-mono cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Progress / Status Bar */}
      {(scanning || scanStatus || results.length > 0 || scanError) && (
        <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
            <span className="text-slate-300">{scanStatus || 'Ready'}</span>
            <div className="flex items-center gap-3">
              {progress.total > 0 && (
                <span className="text-cyan-300">
                  {progress.analyzed.toLocaleString()} / {progress.total.toLocaleString()} ({progressPct}%) ·{' '}
                  <strong className="text-emerald-400">{results.length}</strong> matches
                </span>
              )}
              {results.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#161a24] hover:bg-[#1e2330] border border-[#252b3b] text-slate-200 rounded text-[11px] cursor-pointer"
                >
                  <Download className="w-3 h-3" /> CSV
                </button>
              )}
            </div>
          </div>
          {progress.total > 0 && (
            <div className="h-1.5 bg-[#1a1f2d] rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-500 to-emerald-400 transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
          {scanError && (
            <div className="flex items-center gap-2 text-xs font-mono text-rose-400 pt-1">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{scanError}</span>
            </div>
          )}
        </div>
      )}

      {/* Results Table */}
      {results.length > 0 && (
        <div className="bg-[#0e1118] border border-[#1e2330] rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs font-mono text-slate-300">
              Showing <strong className="text-white">{displayedResults.length}</strong> of{' '}
              <strong className="text-emerald-400">{filteredResults.length}</strong> matched US stocks
              {' · '}Hold: <span className="text-cyan-300">{holdHorizon.shortLabel}</span>
            </div>
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Filter results..."
                className="w-full pl-8 pr-3 py-1.5 bg-[#0a0c10] border border-[#252b3b] rounded-lg text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b border-[#1e2330] text-[10px] text-slate-500 uppercase">
                  <th className="py-2 pr-3">Stock</th>
                  <th className="py-2 pr-3">Price</th>
                  <th className="py-2 pr-3">Combined</th>
                  <th className="py-2 pr-3">Tech Signal</th>
                  <th className="py-2 pr-3">Order / R:R</th>
                  <th className="py-2 pr-3">Fund Score</th>
                  <th className="py-2 pr-3">P/E · ROIC · Gr</th>
                  <th className="py-2 pr-3">Alignment</th>
                  <th className="py-2">Action</th>
                </tr>
              </thead>
              <tbody>
                {displayedResults.map((row) => (
                  <tr
                    key={row.symbol}
                    onClick={() => onOpenCombinedAnalyzer(row.symbol, row.holdDays)}
                    className="border-b border-[#141824] hover:bg-[#141926] cursor-pointer transition-colors"
                  >
                    <td className="py-2.5 pr-3">
                      <div className="font-bold text-cyan-300">{row.symbol}</div>
                      <div className="text-[10px] text-slate-400 max-w-[160px] truncate">
                        {row.name}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-white font-semibold">
                      ${formatPrice(row.price)}
                      {row.marketCap != null && (
                        <div className="text-[10px] text-slate-500">
                          {formatCompactCurrency(row.marketCap)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className={`text-sm font-extrabold ${scoreTone(row.combinedScore)}`}>
                        {row.combinedScore}/100
                      </div>
                      <div className="text-[10px] text-slate-400">{row.combinedVerdict}</div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`inline-block px-1.5 py-0.5 text-[10px] font-bold rounded border ${
                          row.signal.includes('BUY')
                            ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
                            : row.signal.includes('SELL')
                            ? 'text-rose-300 border-rose-500/40 bg-rose-500/10'
                            : 'text-amber-300 border-amber-500/40 bg-amber-500/10'
                        }`}
                      >
                        {row.signal}
                      </span>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        Tech {row.technicalScore100}/100 · {row.confidence}% ({row.grade})
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-slate-300">
                      <div className="truncate max-w-[140px]">
                        {row.orderInstruction || row.orderType || '—'}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        TP {row.tpPct != null ? `+${row.tpPct.toFixed(1)}%` : '—'} · R:R{' '}
                        {row.riskReward != null ? `${row.riskReward.toFixed(1)}:1` : '—'}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className={`font-bold ${scoreTone(row.fundamentalScore)}`}>
                        {row.fundamentalScore}/100 ({row.classification})
                      </div>
                      <div className="text-[10px] text-slate-400">
                        P:{row.profitabilityScore} G:{row.growthScore} H:{row.financialHealthScore} V:
                        {row.valuationScore}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-slate-300">
                      <div>
                        P/E {row.peRatio != null ? `${row.peRatio.toFixed(1)}x` : '—'} · ROIC{' '}
                        {row.roicPct != null ? `${row.roicPct.toFixed(1)}%` : '—'}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        RevGr{' '}
                        {row.revenueGrowthYoYPct != null
                          ? `${row.revenueGrowthYoYPct >= 0 ? '+' : ''}${row.revenueGrowthYoYPct.toFixed(1)}%`
                          : '—'}{' '}
                        · D/Ebitda {row.debtToEbitda != null ? `${row.debtToEbitda.toFixed(1)}x` : '—'}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <span className="text-[10px] text-slate-200">{row.alignmentLabel}</span>
                    </td>
                    <td className="py-2.5">
                      <span className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300">
                        Analyze <ArrowRight className="w-3 h-3" />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {filteredResults.length > visibleLimit && (
            <div className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + 200)}
                className="px-4 py-2 bg-[#161a24] hover:bg-[#1e2330] border border-[#252b3b] text-xs font-mono text-cyan-300 rounded-lg cursor-pointer"
              >
                Show More (+200 of {filteredResults.length - visibleLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
