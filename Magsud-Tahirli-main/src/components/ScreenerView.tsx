import React, { useState, useEffect, useRef } from 'react';
import {
  MarketType,
  PrecisionMode,
  ScreenerFilterOptions,
  ScreenerOrderTypeFilter,
  ScreenerRow,
} from '../types/market';
import { formatPrice } from '../engine/indicators';
import {
  DEFAULT_MIN_WIN_RATE,
  resolveHoldingDuration,
  SNIPER_MIN_CONFIDENCE,
} from '../engine/precisionFilter';
import { computeProjectedMove } from '../engine/orderExecution';
import { SIGNAL_CHOICES_MAP } from '../engine/screenerEngine';
import { asOfPayload, getAsOfMs } from '../engine/timeTravel';
import { useTimeTravel } from './TimeTravelPanel';
import {
  Play,
  Square,
  Download,
  Filter,
  Search,
  SlidersHorizontal,
  RefreshCw,
  ArrowRight,
  ChevronDown,
  Globe,
  AlertTriangle,
  Clock,
  Bell,
  History,
} from 'lucide-react';

interface ScreenerViewProps {
  onAnalyzeTicker: (
    symbol: string,
    market: MarketType,
    holdDays: number
  ) => void;
  onAddToWatchlist?: (
    symbol: string,
    market: MarketType,
    holdDays: number
  ) => void;
  onUpdateTabTitle?: (title: string) => void;
  defaultTitle?: string;
}

interface UniverseSummary {
  source: 'whole_market_merged' | 'nasdaq_api' | 'nasdaq_trader' | 'fallback';
  totalStocks: number;
  sectors: { name: string; count: number }[];
}

const HOLD_DAY_PRESETS: { label: string; days: number }[] = [
  { label: 'Same Day', days: 0 },
  { label: '1 Day', days: 1 },
  { label: '3 Days', days: 3 },
  { label: '7 Days', days: 7 },
  { label: '14 Days', days: 14 },
  { label: '30 Days', days: 30 },
];

function sortScreenerRows(rows: ScreenerRow[]): ScreenerRow[] {
  return [...rows].sort((a, b) => {
    if (b.RankScore !== a.RankScore) return b.RankScore - a.RankScore;
    if (b.Confidence !== a.Confidence) return b.Confidence - a.Confidence;
    return a.Ticker.localeCompare(b.Ticker);
  });
}

export const ScreenerView: React.FC<ScreenerViewProps> = ({
  onAnalyzeTicker,
  onAddToWatchlist,
  onUpdateTabTitle,
  defaultTitle = 'Screener',
}) => {
  const [selectedMarkets, setSelectedMarkets] = useState<MarketType[]>(['stocks']);
  const [holdDaysInput, setHoldDaysInput] = useState<string>('14');
  const [priceFilterEnabled, setPriceFilterEnabled] = useState(false);
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [sectorKeyword, setSectorKeyword] = useState('ALL');
  const [signalChoice, setSignalChoice] = useState<'1' | '2' | '3' | '4' | '5' | '6'>('2');
  const [orderTypeFilter, setOrderTypeFilter] = useState<ScreenerOrderTypeFilter>('all');
  const [precisionMode, setPrecisionMode] = useState<PrecisionMode>('standard');
  const [targetLimitPrice, setTargetLimitPrice] = useState('');
  const [minAvgVolume, setMinAvgVolume] = useState('0');
  const [targetProfitPct, setTargetProfitPct] = useState('');
  const [maxRiskPct, setMaxRiskPct] = useState('');
  const [selectedVolRatings, setSelectedVolRatings] = useState<number[]>([]);

  const toggleVolRating = (lvl: number) => {
    setSelectedVolRatings((prev) =>
      prev.includes(lvl) ? prev.filter((v) => v !== lvl) : [...prev, lvl].sort((a, b) => a - b)
    );
  };

  const [universeInfo, setUniverseInfo] = useState<UniverseSummary | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState<string>('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [progress, setProgress] = useState({ analyzed: 0, total: 0, matches: 0 });
  const [results, setResults] = useState<ScreenerRow[]>([]);
  const [tableSearch, setTableSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(200);
  const [selectedRow, setSelectedRow] = useState<ScreenerRow | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const timeTravel = useTimeTravel();
  const activeAsOfMs = getAsOfMs(timeTravel);
  const activeAsOfTz = timeTravel.timezone;

  const parsedHoldDays = holdDaysInput.trim() === '' ? 14 : Math.max(0, Math.min(365, parseInt(holdDaysInput, 10) || 0));
  const holdHorizon = resolveHoldingDuration(parsedHoldDays);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/universe')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: UniverseSummary | null) => {
        if (!cancelled && data && typeof data.totalStocks === 'number') {
          setUniverseInfo(data);
        }
      })
      .catch(() => {
        // Non-fatal fallback text stays visible
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleMarket = (m: MarketType) => {
    setSelectedMarkets((prev) => {
      if (prev.includes(m)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== m);
      }
      return [...prev, m];
    });
  };

  const handleStopScan = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setScanning(false);
    setScanStatus('Scan stopped');
  };

  const handleStartScan = async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    setScanning(true);
    setScanError(null);
    setResults([]);
    setVisibleLimit(200);
    setSelectedRow(null);
    setProgress({ analyzed: 0, total: 0, matches: 0 });
    setScanStatus('Loading whole US stock market universe...');
    onUpdateTabTitle?.(`${defaultTitle} · ${holdHorizon.shortLabel}`);

    const pLo = minPrice.trim() ? parseFloat(minPrice) : 0;
    const pHi = maxPrice.trim() ? parseFloat(maxPrice) : Infinity;
    const profitGoal = targetProfitPct.trim() ? parseFloat(targetProfitPct) : 0;
    const riskCap = maxRiskPct.trim() ? parseFloat(maxRiskPct) : 0;
    const parsedLimit =
      orderTypeFilter === 'limit' && targetLimitPrice.trim()
        ? parseFloat(targetLimitPrice)
        : NaN;

    const ttPayload = asOfPayload(timeTravel);
    if (ttPayload.asOf != null && ttPayload.asOf > Date.now()) {
      setScanError('Backtest as-of date/time cannot be in the future. Pick a past date/time or reset to live.');
      setScanning(false);
      return;
    }

    const filterOptions: ScreenerFilterOptions = {
      universeScope: 'whole_market',
      markets: selectedMarkets,
      timeframe: holdHorizon.timeframe,
      holdDays: holdHorizon.holdDays,
      tradeStyle: holdHorizon.tradeStyle,
      asOfMs: ttPayload.asOf,
      priceFilterEnabled: priceFilterEnabled || Boolean(minPrice.trim() || maxPrice.trim()),
      minPrice: isNaN(pLo) ? 0 : pLo,
      maxPrice: isNaN(pHi) ? Infinity : pHi,
      sector: sectorKeyword,
      signalChoice,
      orderTypeFilter,
      limitPrice: !isNaN(parsedLimit) && parsedLimit > 0 ? parsedLimit : null,
      minAvgVolume: parseFloat(minAvgVolume) || 0,
      minConfidence: 0,
      minWinRate: precisionMode === 'sniper' && signalChoice !== '5' ? DEFAULT_MIN_WIN_RATE : 0,
      precisionMode: signalChoice === '5' ? 'standard' : precisionMode,
      targetProfitPct: isNaN(profitGoal) ? 0 : Math.max(0, profitGoal),
      maxRiskPct: isNaN(riskCap) ? 0 : Math.max(0, riskCap),
      volatilityRatings: selectedVolRatings.length > 0 ? selectedVolRatings : undefined,
    };

    try {
      const seenMap = new Map<string, ScreenerRow>();
      let latestProgress = { analyzed: 0, total: 0, matches: 0 };
      let lastUiCommit = 0;
      let pendingSort = false;
      let startOffset = 0;
      let receivedDone = false;
      let consecutiveErrors = 0;
      let chunkIndex = 0;
      const MAX_CONSECUTIVE_ERRORS = 5;
      const MAX_CHUNKS = 120;

      const sleepAbortableClient = (ms: number) =>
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
        const throttleMs = seenMap.size > 2000 ? 350 : seenMap.size > 600 ? 220 : 140;
        if (!force && now - lastUiCommit < throttleMs) return;
        lastUiCommit = now;
        setProgress({
          analyzed: latestProgress.analyzed,
          total: latestProgress.total,
          matches: seenMap.size,
        });
        if (pendingSort) {
          pendingSort = false;
          const sorted = sortScreenerRows(Array.from(seenMap.values()));
          setResults(sorted);
          setSelectedRow((prev) => prev || sorted[0] || null);
        }
      };

      while (!controller.signal.aborted && !receivedDone && chunkIndex < MAX_CHUNKS) {
        chunkIndex++;
        let chunkHasMore = false;
        try {
          const res = await fetch('/api/screener/stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...filterOptions,
              asOf: ttPayload.asOf,
              asOfTimezone: ttPayload.asOfTimezone,
              startOffset,
              chunkMs: 20000,
              omitDoneRows: true,
              maxPrice: isFinite(filterOptions.maxPrice) ? filterOptions.maxPrice : null,
            }),
            signal: controller.signal,
          });

          if (!res.ok || !res.body) {
            throw new Error(`Screener request failed (${res.status})`);
          }

          const handleDoneEvent = (evt: any) => {
            consecutiveErrors = 0;
            if (Array.isArray(evt.results) && evt.results.length > 0) {
              for (const row of evt.results as ScreenerRow[]) {
                seenMap.set(row.Ticker, row);
              }
              pendingSort = true;
            }
            if (typeof evt.analyzed === 'number') {
              latestProgress.analyzed = Math.max(latestProgress.analyzed, evt.analyzed);
            }
            if (typeof evt.total === 'number' && evt.total > 0) {
              latestProgress.total = evt.total;
            }

            if (evt.hasMore && !evt.aborted && !controller.signal.aborted) {
              chunkHasMore = true;
              const nextOff = Math.max(
                startOffset,
                typeof evt.nextOffset === 'number' ? evt.nextOffset : latestProgress.analyzed
              );
              startOffset = nextOff;
              commitStreamingState(true);
              setScanStatus(
                `Scanning ${nextOff.toLocaleString()} / ${latestProgress.total.toLocaleString()} (${holdHorizon.label})...`
              );
            } else {
              receivedDone = true;
              const finalRows = sortScreenerRows(Array.from(seenMap.values()));
              const finalAnalyzed =
                latestProgress.total > 0 && !evt.aborted ? latestProgress.total : latestProgress.analyzed;
              latestProgress = { ...latestProgress, analyzed: finalAnalyzed, matches: finalRows.length };
              setProgress(latestProgress);
              setResults(finalRows);
              if (finalRows.length > 0) {
                setSelectedRow((prev) => prev || finalRows[0]);
              }
              setScanStatus(
                evt.aborted
                  ? `Stopped early · ${finalRows.length} match(es)`
                  : `Completed · ${finalRows.length} match(es)`
              );
              onUpdateTabTitle?.(`${defaultTitle} (${finalRows.length})`);
            }
          };

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;

              let evt: any;
              try {
                evt = JSON.parse(trimmed);
              } catch {
                continue;
              }
              if (evt.type === 'init') {
                consecutiveErrors = 0;
                const initAnalyzed = typeof evt.analyzed === 'number' ? evt.analyzed : startOffset;
                latestProgress = {
                  analyzed: Math.max(latestProgress.analyzed, initAnalyzed),
                  total: evt.total,
                  matches: seenMap.size,
                };
                setProgress({ ...latestProgress });
                setScanStatus(
                  startOffset > 0
                    ? `Scanning ${initAnalyzed.toLocaleString()} / ${evt.total.toLocaleString()} (${holdHorizon.label})...`
                    : `Scanning ${evt.total.toLocaleString()} live market candidates (${holdHorizon.label})...`
                );
              } else if (evt.type === 'progress') {
                consecutiveErrors = 0;
                if (Array.isArray(evt.newRows) && evt.newRows.length > 0) {
                  for (const row of evt.newRows as ScreenerRow[]) {
                    seenMap.set(row.Ticker, row);
                  }
                  pendingSort = true;
                }
                latestProgress = {
                  analyzed: Math.max(latestProgress.analyzed, evt.analyzed ?? 0),
                  total: evt.total ?? latestProgress.total,
                  matches: seenMap.size,
                };
                commitStreamingState(false);
              } else if (evt.type === 'heartbeat') {
                consecutiveErrors = 0;
                if (typeof evt.analyzed === 'number' && evt.analyzed > latestProgress.analyzed) {
                  latestProgress.analyzed = evt.analyzed;
                  commitStreamingState(false);
                }
              } else if (evt.type === 'done') {
                handleDoneEvent(evt);
              } else if (evt.type === 'error') {
                throw new Error(evt.error || 'Screener stream failed');
              }
            }
          }

          // Check trailing buffer line if stream closed without trailing newline
          const remainingLine = buffer.trim();
          if (remainingLine) {
            try {
              const evt = JSON.parse(remainingLine);
              if (evt.type === 'done') {
                handleDoneEvent(evt);
              }
            } catch {
              // ignore incomplete tail JSON and let auto-resume handle it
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
                    : 'Reconnecting market scanner...'
                );
                await sleepAbortableClient(consecutiveErrors > 0 ? 350 * consecutiveErrors : 50);
                continue;
              }
            }
            const finalRows = sortScreenerRows(Array.from(seenMap.values()));
            setResults(finalRows);
            setScanStatus(`Completed · ${finalRows.length} match(es)`);
            onUpdateTabTitle?.(`${defaultTitle} (${finalRows.length})`);
            break;
          }
        } catch (streamErr: any) {
          if (streamErr?.name === 'AbortError' || controller.signal.aborted) {
            throw streamErr;
          }
          const madeProgress = latestProgress.analyzed > startOffset;
          consecutiveErrors = madeProgress ? 0 : consecutiveErrors + 1;
          const canResume = !receivedDone && consecutiveErrors <= MAX_CONSECUTIVE_ERRORS;
          if (canResume) {
            startOffset = Math.max(startOffset, latestProgress.analyzed);
            setScanStatus(
              latestProgress.total > 0
                ? `Reconnecting scan (${startOffset.toLocaleString()} / ${latestProgress.total.toLocaleString()})...`
                : `Reconnecting market scanner (attempt ${consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS})...`
            );
            await sleepAbortableClient(Math.min(2500, 400 * Math.pow(2, Math.max(0, consecutiveErrors - 1))));
            continue;
          }
          throw streamErr;
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        setScanStatus('Scan stopped');
      } else {
        console.error('Scan error:', err);
        const rawMsg = String(err?.message || 'Failed to scan market');
        const friendlyMsg =
          /load failed|failed to fetch|networkerror|network error/i.test(rawMsg)
            ? 'Network connection dropped while streaming market data — click Scan Whole Market to retry.'
            : rawMsg;
        setScanError(friendlyMsg);
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setScanning(false);
    }
  };

  const handleExportCSV = () => {
    if (results.length === 0) return;
    const headers = [
      'Ticker',
      'Name',
      'Sector',
      'Industry',
      'HoldHorizon',
      'SetupType',
      'Price',
      'Signal',
      'OrderType',
      'LimitPrice',
      'OrderInstruction',
      'Score',
      'Confidence',
      'Grade',
      'Regime',
      'DetailedRegime',
      'HTFAligned',
      'BuyProb',
      'SellProb',
      'NoTradeProb',
      'MLOOSAcc',
      'ExpectancyPct',
      'SharpeRatio',
      'RSI',
      'VolatilityRating',
      'ProjectedMovePct',
      'ExtendedMovePct',
      'WinRate',
      'TradesCount',
      'EstHigh',
      'ActualReturnPct',
      'ActualHit',
      'Confluence',
      'Reasons',
    ];

    const rows = results.map((r) => {
      const proj = computeProjectedMove({
        signal: r.Signal,
        tpPct: r.TPPct,
        tp2Pct: r.TP2Pct,
        expectedMovePct: r.ExpectedMovePct,
      });
      return [
        r.Ticker,
        `"${(r.Name || '').replace(/"/g, '""')}"`,
        `"${(r.Sector || '').replace(/"/g, '""')}"`,
        `"${(r.Industry || '').replace(/"/g, '""')}"`,
        `"${holdHorizon.label}"`,
        r.SetupType,
        r.Price,
        r.Signal,
        r.OrderType ?? '',
        r.LimitPrice ?? '',
        `"${(r.OrderInstruction || '').replace(/"/g, '""')}"`,
        r.Score,
        r.Confidence,
        r.Grade,
        r.Regime,
        r.DetailedRegime ?? r.Regime,
        r.HTFAligned ? 'Y' : 'N',
        r.BuyProb ?? '',
        r.SellProb ?? '',
        r.NoTradeProb ?? '',
        r.MLAccuracy ?? '',
        r.ExpectancyPct ?? '',
        r.SharpeRatio ?? '',
        r.RSI,
        r.VolatilityRating ?? '',
        proj.movePct,
        proj.extendedMovePct ?? '',
        r.WinRate,
        r.BacktestTrades ?? 0,
        r.EstHigh,
        r.ActualReturnPct ?? '',
        r.ActualHit === true ? 'HIT' : r.ActualHit === false ? 'MISS' : '',
        r.Confluence ? 'Y' : '',
        `"${r.Reasons.replace(/"/g, '""')}"`,
      ];
    });

    const csvContent = [headers.join(','), ...rows.map((row) => row.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `maqsud_${holdHorizon.holdDays}d_screener_results.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const filteredResults = results.filter((r) => {
    if (!tableSearch) return true;
    const q = tableSearch.toLowerCase();
    return (
      r.Ticker.toLowerCase().includes(q) ||
      r.Name.toLowerCase().includes(q) ||
      r.Sector.toLowerCase().includes(q) ||
      r.Industry.toLowerCase().includes(q) ||
      r.Signal.toLowerCase().includes(q)
    );
  });

  const knownSectors = universeInfo?.sectors?.length
    ? universeInfo.sectors
    : [
        { name: 'Technology', count: 0 },
        { name: 'Financials', count: 0 },
        { name: 'Health Care', count: 0 },
        { name: 'Consumer Discretionary', count: 0 },
        { name: 'Industrials', count: 0 },
        { name: 'Energy', count: 0 },
        { name: 'Consumer Staples', count: 0 },
        { name: 'Real Estate', count: 0 },
        { name: 'Utilities', count: 0 },
        { name: 'Basic Materials', count: 0 },
        { name: 'Telecommunications', count: 0 },
      ];

  const stockUniverseCountText = universeInfo
    ? `${universeInfo.totalStocks.toLocaleString()} US Stocks, ADRs & ETFs (NASDAQ / NYSE / AMEX / SEC)`
    : 'Loading full US stock market directory...';

  return (
    <div className="w-full min-w-0 flex flex-col gap-3.5 sm:gap-4">
      {/* Whole-Market Screener Control Console */}
      <div className="p-3 sm:p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-3 shadow-md min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#202534]">
          <div className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span className="text-xs font-semibold text-slate-100 font-mono tracking-wide">
                WHOLE MARKET SCREENER
              </span>
              {activeAsOfMs != null && (
                <span
                  data-testid="screener-asof-badge"
                  className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[9.5px] font-mono font-bold inline-flex items-center gap-1"
                >
                  <History className="w-2.5 h-2.5 text-amber-300" />
                  BACKTEST AS OF {timeTravel.date} {timeTravel.time} ({activeAsOfTz})
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-400">
              <Globe className="w-3 h-3 text-emerald-400 shrink-0" />
              <span>{stockUniverseCountText}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {scanning ? (
              <button
                type="button"
                onClick={handleStopScan}
                className="px-3 py-1.5 bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/40 text-rose-300 text-[11px] font-semibold rounded-lg flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Stop Scan</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartScan}
                className="px-3.5 py-1.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-[11px] font-semibold rounded-lg flex items-center gap-1.5 transition-all shadow-md active:scale-95 cursor-pointer"
              >
                <Play className="w-3 h-3 fill-current" />
                <span>Scan Whole Market</span>
              </button>
            )}

            {results.length > 0 && (
              <button
                type="button"
                onClick={handleExportCSV}
                className="px-2.5 py-1.5 bg-[#1b212f] hover:bg-[#252d40] border border-[#2a3449] text-slate-200 text-[11px] font-medium rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer"
                title="Export results to CSV"
              >
                <Download className="w-3 h-3 text-slate-400" />
                <span>Export CSV</span>
              </button>
            )}
          </div>
        </div>

        {/* Preferences Grid: Compact 2x2 Sub-Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-3 text-[11px] font-mono min-w-0">
          {/* 1. Price Range */}
          <div className="p-2.5 sm:p-3 bg-[#0e111a] border border-[#1d2332] rounded-lg flex flex-col gap-2 min-w-0">
            <div className="flex items-center justify-between">
              <label className="text-slate-400 text-[9.5px] uppercase tracking-wider">Price Range ($)</label>
              {(minPrice || maxPrice || priceFilterEnabled) && (
                <button
                  type="button"
                  onClick={() => {
                    setMinPrice('');
                    setMaxPrice('');
                    setPriceFilterEnabled(false);
                  }}
                  className="text-[9.5px] text-cyan-400 hover:text-cyan-300 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="relative flex-1 min-w-0">
                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">$</span>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Minimum price"
                  value={minPrice}
                  onChange={(e) => {
                    setMinPrice(e.target.value);
                    setPriceFilterEnabled(Boolean(e.target.value.trim() || maxPrice.trim()));
                  }}
                  placeholder="Min (0)"
                  className="w-full pl-5 pr-2 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-cyan-500/60"
                />
              </div>
              <span className="text-slate-600 font-bold text-[10px]">–</span>
              <div className="relative flex-1 min-w-0">
                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">$</span>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Maximum price"
                  value={maxPrice}
                  onChange={(e) => {
                    setMaxPrice(e.target.value);
                    setPriceFilterEnabled(Boolean(minPrice.trim() || e.target.value.trim()));
                  }}
                  placeholder="Max"
                  className="w-full pl-5 pr-2 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-cyan-500/60"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              {[
                { label: '<$15', min: '0', max: '15' },
                { label: '$15-$50', min: '15', max: '50' },
                { label: '$50-$200', min: '50', max: '200' },
                { label: '$200+', min: '200', max: '' },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setMinPrice(preset.min);
                    setMaxPrice(preset.max);
                    setPriceFilterEnabled(true);
                  }}
                  className="px-1.5 py-0.5 rounded bg-[#131722] hover:bg-[#1c2232] text-slate-400 hover:text-cyan-300 border border-[#22293b] cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* 2. Industry / Sector Preference */}
          <div className="p-2.5 sm:p-3 bg-[#0e111a] border border-[#1d2332] rounded-lg flex flex-col gap-2 min-w-0">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <label className="text-slate-400 text-[9.5px] uppercase tracking-wider">Industry / Sector</label>
              <span className="text-[10px] text-cyan-400 font-mono truncate max-w-[140px]">
                {sectorKeyword === 'ALL' ? 'Whole Market' : sectorKeyword}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 min-w-0">
              <div className="relative min-w-0">
                <select
                  aria-label="Select sector"
                  value={
                    knownSectors.some((s) => s.name.toLowerCase() === sectorKeyword.toLowerCase())
                      ? knownSectors.find((s) => s.name.toLowerCase() === sectorKeyword.toLowerCase())!.name
                      : sectorKeyword === 'ALL'
                      ? 'ALL'
                      : '__CUSTOM__'
                  }
                  onChange={(e) => {
                    if (e.target.value !== '__CUSTOM__') {
                      setSectorKeyword(e.target.value);
                    }
                  }}
                  className="w-full px-2 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-slate-100 focus:outline-none focus:border-cyan-500/60 appearance-none cursor-pointer pr-6"
                >
                  <option value="ALL">All Sectors</option>
                  {knownSectors.map((sec) => (
                    <option key={sec.name} value={sec.name}>
                      {sec.count > 0 ? `${sec.name} (${sec.count})` : sec.name}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Custom Keyword</option>
                </select>
                <ChevronDown className="w-3 h-3 text-slate-500 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <input
                type="text"
                aria-label="Industry or sector keyword"
                value={sectorKeyword === 'ALL' ? '' : sectorKeyword}
                onChange={(e) => setSectorKeyword(e.target.value.trim() ? e.target.value : 'ALL')}
                placeholder="Keyword (e.g. bank)"
                className="w-full px-2 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-slate-100 placeholder-slate-600 focus:outline-none focus:border-cyan-500/60"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              {[
                { label: 'All', val: 'ALL' },
                { label: 'Semis', val: 'semiconductor' },
                { label: 'Software', val: 'software' },
                { label: 'Biotech', val: 'biotech' },
                { label: 'Energy', val: 'energy' },
              ].map((chip) => {
                const isActive = sectorKeyword.toLowerCase() === chip.val.toLowerCase();
                return (
                  <button
                    key={chip.val}
                    type="button"
                    onClick={() => setSectorKeyword(chip.val)}
                    className={`px-1.5 py-0.5 rounded transition-colors whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                        : 'bg-[#131722] hover:bg-[#1c2232] text-slate-400 hover:text-slate-200 border border-[#22293b]'
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Signal Desired, Order Type (Market / Limit) & Min Gain */}
          <div className="p-2.5 sm:p-3 bg-[#0e111a] border border-[#1d2332] rounded-lg flex flex-col gap-2 min-w-0">
            <div className="flex items-center justify-between gap-1.5">
              <label className="text-slate-400 text-[9.5px] uppercase tracking-wider">
                Signal, Order Type &amp; Min Gain
              </label>
              <span className="text-[9.5px] text-cyan-400 font-mono">
                {orderTypeFilter === 'limit'
                  ? 'Limit Order'
                  : orderTypeFilter === 'market'
                  ? 'Market Order'
                  : 'All Orders'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_84px_84px] gap-1.5 min-w-0">
              <div className="relative min-w-0">
                <select
                  aria-label="Signal filter"
                  value={signalChoice}
                  onChange={(e) => setSignalChoice(e.target.value as any)}
                  className="w-full px-2 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-slate-100 focus:outline-none focus:border-cyan-500/60 appearance-none cursor-pointer pr-6"
                >
                  <option value="1">1) STRONG BUY</option>
                  <option value="2">2) ANY BUY</option>
                  <option value="3">3) ANY SELL</option>
                  <option value="4">4) STRONG SELL</option>
                  <option value="5">5) NEUTRAL / WAIT</option>
                  <option value="6">6) ALL signals</option>
                </select>
                <ChevronDown className="w-3 h-3 text-slate-500 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <div
                className="relative min-w-0"
                title="Minimum projected % move"
              >
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Desired profit percentage"
                  value={targetProfitPct}
                  onChange={(e) => setTargetProfitPct(e.target.value)}
                  placeholder="Min Gain"
                  className="w-full pl-2 pr-5 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-emerald-300 placeholder-slate-600 focus:outline-none focus:border-emerald-500/60"
                />
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">%</span>
              </div>
              <div
                className="relative min-w-0"
                title="Maximum risk: the stop-loss may be at most this % away from the entry price. Setups with no stop-loss (WAIT) are excluded when this is set."
              >
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Maximum risk percentage"
                  value={maxRiskPct}
                  onChange={(e) => setMaxRiskPct(e.target.value)}
                  placeholder="Max Risk"
                  className="w-full pl-2 pr-5 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-rose-300 placeholder-slate-600 focus:outline-none focus:border-rose-500/60"
                />
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">%</span>
              </div>
            </div>

            {/* Order Type Option: All Orders vs Market Order vs Limit Order */}
            <div
              role="group"
              aria-label="Order type"
              className="flex items-center gap-1 p-0.5 bg-[#0a0c12] border border-[#1e2536] rounded-lg"
            >
              <button
                type="button"
                aria-pressed={orderTypeFilter === 'all'}
                onClick={() => setOrderTypeFilter('all')}
                className={`flex-1 py-1 text-center rounded text-[10px] font-medium transition-colors cursor-pointer ${
                  orderTypeFilter === 'all'
                    ? 'bg-[#1c2436] text-slate-100 border border-[#313e5c] shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                All Orders
              </button>
              <button
                type="button"
                aria-pressed={orderTypeFilter === 'market'}
                onClick={() => setOrderTypeFilter('market')}
                className={`flex-1 py-1 text-center rounded text-[10px] font-medium transition-colors cursor-pointer ${
                  orderTypeFilter === 'market'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Market Order
              </button>
              <button
                type="button"
                aria-pressed={orderTypeFilter === 'limit'}
                onClick={() => setOrderTypeFilter('limit')}
                className={`flex-1 py-1 text-center rounded text-[10px] font-medium transition-colors cursor-pointer ${
                  orderTypeFilter === 'limit'
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Limit Order
              </button>
            </div>

            {orderTypeFilter === 'limit' ? (
              <div className="flex flex-col gap-1 pt-0.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[10px] text-cyan-300 whitespace-nowrap shrink-0 font-semibold">
                    {signalChoice === '1'
                      ? 'STRONG BUY at'
                      : signalChoice === '2'
                      ? 'BUY at'
                      : signalChoice === '3'
                      ? 'SELL at'
                      : signalChoice === '4'
                      ? 'STRONG SELL at'
                      : 'ANY SIGNAL at'}
                  </span>
                  <div className="relative flex-1 min-w-0">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="Target limit price"
                      value={targetLimitPrice}
                      onChange={(e) => setTargetLimitPrice(e.target.value)}
                      placeholder="Certain price (optional, e.g. 150)"
                      className="w-full pl-5 pr-2 py-1 bg-[#0a0c12] border border-cyan-500/35 rounded text-[11px] leading-tight font-mono text-cyan-200 placeholder-slate-600 focus:outline-none focus:border-cyan-400 tabular-nums"
                    />
                  </div>
                  {targetLimitPrice.trim() && (
                    <button
                      type="button"
                      onClick={() => setTargetLimitPrice('')}
                      className="text-[9.5px] text-slate-400 hover:text-cyan-300 cursor-pointer shrink-0"
                    >
                      Auto
                    </button>
                  )}
                </div>
                <span className="text-[9.5px] text-slate-400">
                  {targetLimitPrice.trim() && !isNaN(parseFloat(targetLimitPrice)) && parseFloat(targetLimitPrice) > 0
                    ? `${
                        signalChoice === '1'
                          ? 'STRONG BUY'
                          : signalChoice === '2'
                          ? 'BUY'
                          : signalChoice === '3'
                          ? 'SELL'
                          : signalChoice === '4'
                          ? 'STRONG SELL'
                          : 'Any signal'
                      } Limit Order at $${parseFloat(targetLimitPrice).toFixed(2)}`
                    : 'Leave blank to calculate each stock’s pullback Limit Order price automatically.'}
                </span>
              </div>
            ) : (
              <span className="text-[9.5px] text-slate-500">
                {orderTypeFilter === 'market'
                  ? 'Only setups ready for immediate Market Order execution at current price.'
                  : 'Includes both immediate Market Order breakouts and pullback Limit Order entries.'}
              </span>
            )}
          </div>

          {/* 4. Asset Classes, Holding Duration (Days) & Liquidity */}
          <div className="p-2.5 sm:p-3 bg-[#0e111a] border border-[#1d2332] rounded-lg flex flex-col gap-2 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 text-[9.5px] uppercase tracking-wider">Markets · Hold Position · Liquidity</span>
              <span className="text-[10px] text-emerald-400 font-mono truncate">{holdHorizon.label}</span>
            </div>

            <div className="flex items-center gap-1 p-0.5 bg-[#0a0c12] border border-[#1e2536] rounded-lg">
              {(['stocks', 'crypto', 'forex'] as MarketType[]).map((m) => {
                const active = selectedMarkets.includes(m);
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => toggleMarket(m)}
                    className={`flex-1 py-1 text-center rounded text-[10px] font-medium transition-colors cursor-pointer ${
                      active ? 'bg-[#232938] text-white shadow-sm' : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    {m.toUpperCase()}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[1fr_112px] gap-1.5 text-[11px]">
              <div className="relative min-w-0">
                <select
                  aria-label="Minimum average volume"
                  value={minAvgVolume}
                  onChange={(e) => setMinAvgVolume(e.target.value)}
                  className="w-full px-2 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-slate-300 focus:outline-none focus:border-cyan-500/60 appearance-none cursor-pointer pr-6"
                >
                  <option value="0">Vol: Any</option>
                  <option value="100000">Vol: 100K+</option>
                  <option value="500000">Vol: 500K+</option>
                  <option value="1000000">Vol: 1M+</option>
                </select>
                <ChevronDown className="w-3 h-3 text-slate-500 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <div className="relative min-w-0" title="How many days you plan to hold your position">
                <Clock className="w-3 h-3 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Hold duration in days"
                  value={holdDaysInput}
                  onChange={(e) => setHoldDaysInput(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="14"
                  className="w-full pl-6 pr-8 py-1.5 bg-[#0a0c12] border border-[#1e2536] rounded text-[11px] leading-tight font-mono text-cyan-300 placeholder-slate-600 focus:outline-none focus:border-cyan-500/60 tabular-nums"
                />
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 text-[10px]">
                  {parsedHoldDays === 1 ? 'day' : 'days'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              {HOLD_DAY_PRESETS.map((preset) => {
                const isSelected = parsedHoldDays === preset.days;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setHoldDaysInput(String(preset.days))}
                    className={`px-1.5 py-0.5 rounded transition-colors whitespace-nowrap cursor-pointer ${
                      isSelected
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                        : 'bg-[#131722] hover:bg-[#1c2232] text-slate-400 border border-[#22293b]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 5. Volatility Rating Filter (1–10 Multi-Select) */}
          <div className="md:col-span-2 p-2.5 sm:p-3 bg-[#0e111a] border border-[#1d2332] rounded-lg flex flex-col gap-2 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-slate-400 text-[9.5px] uppercase tracking-wider">
                  Volatility Filter (1–10 Scale)
                </span>
                <span
                  data-testid="volatility-filter-summary"
                  className="text-[10px] font-mono text-cyan-300 font-semibold"
                >
                  {selectedVolRatings.length === 0
                    ? 'Any (none selected)'
                    : `Selected: ${selectedVolRatings.join(', ')}/10`}
                </span>
              </div>
              {selectedVolRatings.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setSelectedVolRatings([])}
                  className="text-[9.5px] text-cyan-400 hover:text-cyan-300 cursor-pointer"
                >
                  Clear (Any)
                </button>
              ) : (
                <span className="text-[9.5px] text-slate-500">
                  None selected = Any · click numbers to select multiple
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label="Volatility rating 1 to 10"
                className="flex flex-wrap items-center gap-1"
              >
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((lvl) => {
                  const isSelected = selectedVolRatings.includes(lvl);
                  return (
                    <button
                      key={lvl}
                      type="button"
                      data-testid={`vol-rating-${lvl}`}
                      aria-pressed={isSelected}
                      onClick={() => toggleVolRating(lvl)}
                      className={`w-7 h-7 rounded text-[10.5px] font-bold tabular-nums transition-colors cursor-pointer border ${
                        isSelected
                          ? lvl >= 8
                            ? 'bg-rose-500/25 border-rose-400 text-rose-200 shadow-sm'
                            : lvl >= 5
                            ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200 shadow-sm'
                            : 'bg-emerald-500/25 border-emerald-400 text-emerald-200 shadow-sm'
                          : 'bg-[#0a0c12] border-[#1e2536] text-slate-400 hover:text-slate-200 hover:border-[#2e3852]'
                      }`}
                    >
                      {lvl}
                    </button>
                  );
                })}
              </div>
              <span className="text-[9.5px] text-slate-500">
                1–2 Calm · 3–4 Steady · 5–6 Moderate · 7–8 High · 9–10 Explosive
              </span>
            </div>
          </div>
        </div>

        <div className="px-3 py-1.5 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-[10px] font-mono text-emerald-300 leading-snug flex flex-wrap items-center justify-between gap-2">
          <span>
            {precisionMode === 'sniper'
              ? `Sniper Strict Gate Active: ADX ≥ 20, Conf ≥ ${SNIPER_MIN_CONFIDENCE}%, R:R ≥ 1.8, Win Rate ≥ ${DEFAULT_MIN_WIN_RATE}%, PF ≥ 1.25, 4-Pillar Framework & zero hard warnings.`
              : `Standard Precision Gate Active: includes all setups matching your signal passing 4-Pillar Framework validation, False-Signal Filtering & Volume Anti-Fakeout checks.`}
          </span>
          <div
            role="group"
            aria-label="Precision gate strictness"
            className="inline-flex items-center gap-1 p-0.5 bg-[#0a0c12] border border-[#1e2536] rounded shrink-0"
          >
            <button
              type="button"
              data-testid="precision-mode-standard"
              aria-pressed={precisionMode === 'standard'}
              onClick={() => setPrecisionMode('standard')}
              className={`px-2 py-0.5 rounded text-[9.5px] font-semibold transition-colors cursor-pointer ${
                precisionMode === 'standard'
                  ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Standard
            </button>
            <button
              type="button"
              data-testid="precision-mode-sniper"
              aria-pressed={precisionMode === 'sniper'}
              onClick={() => setPrecisionMode('sniper')}
              className={`px-2 py-0.5 rounded text-[9.5px] font-semibold transition-colors cursor-pointer ${
                precisionMode === 'sniper'
                  ? 'bg-amber-500/25 text-amber-200 border border-amber-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Sniper (Strict)
            </button>
          </div>
        </div>

        {/* Live Progress Bar while scanning */}
        {(scanning || (progress.total > 0 && scanStatus)) && (
          <div className="flex flex-col gap-1 pt-1.5 border-t border-[#202534] text-[10px] font-mono text-slate-400">
            <div className="flex items-center justify-between text-[10px]">
              <span className="flex items-center gap-1.5">
                {scanning && <RefreshCw className="w-2.5 h-2.5 text-cyan-400 animate-spin" />}
                <span>{scanStatus}</span>
              </span>
              <span className="tabular-nums">
                {progress.total > 0 ? `${Math.min(100, Math.round((progress.analyzed / progress.total) * 100))}% · ` : ''}
                {progress.analyzed.toLocaleString()} / {progress.total.toLocaleString()} analyzed · {progress.matches.toLocaleString()} matches
              </span>
            </div>
            <div className="w-full h-1 bg-[#0c0e14] rounded overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-500 to-emerald-500 transition-all duration-200"
                style={{
                  width: `${progress.total > 0 ? Math.min(100, (progress.analyzed / progress.total) * 100) : 0}%`,
                }}
              />
            </div>
          </div>
        )}

        {scanError && (
          <div className="p-2 bg-rose-500/10 border border-rose-500/30 rounded text-rose-300 text-[10.5px] font-mono flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
            <span>{scanError}</span>
          </div>
        )}
      </div>

      {/* Screener Results Section */}
      <div className="p-3 sm:p-4 bg-[#141720] border border-[#232938] rounded-xl flex flex-col gap-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-xs font-semibold text-slate-100 font-mono tracking-wide">
              SCAN RESULTS ({holdHorizon.shortLabel.toUpperCase()} · {SIGNAL_CHOICES_MAP[signalChoice]?.label} ·{' '}
              {orderTypeFilter === 'limit'
                ? targetLimitPrice.trim()
                  ? `LIMIT @ $${targetLimitPrice.trim()}`
                  : 'LIMIT ORDER'
                : orderTypeFilter === 'market'
                ? 'MARKET ORDER'
                : 'ALL ORDERS'}
              )
            </h3>
            <span className="text-[10px] font-mono text-slate-400 tabular-nums">
              {results.length} match(es)
              {selectedVolRatings.length > 0
                ? ` · Vol ${selectedVolRatings.join(',')}/10`
                : ''}
              {targetProfitPct.trim() ? ` · >= +${targetProfitPct}% Target` : ''}
              {maxRiskPct.trim() && parseFloat(maxRiskPct) > 0 ? ` · <= ${maxRiskPct}% Risk` : ''}
            </span>
          </div>

          <div className="relative w-full sm:w-56">
            <Search className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={tableSearch}
              onChange={(e) => setTableSearch(e.target.value)}
              placeholder="Search ticker, industry, name..."
              className="w-full pl-7 pr-2.5 py-1.5 bg-[#0c0e14] border border-[#1e2330] rounded-lg text-[11px] leading-tight text-slate-200 placeholder-slate-500 font-mono focus:outline-none focus:border-cyan-500/50"
            />
          </div>
        </div>

        {results.length === 0 ? (
          <div className="p-6 flex flex-col items-center justify-center gap-2 text-slate-500 font-mono text-[10.5px] text-center">
            {scanning ? (
              <>
                <RefreshCw className="w-5 h-5 text-cyan-400 animate-spin" />
                <span>Evaluating live market data across US exchanges... Matches appear here in real time.</span>
              </>
            ) : (
              <>
                <Filter className="w-5 h-5 text-slate-600" />
                <span>
                  Choose how many days you want to hold, set your price range, industry, volatility (1–10) &amp; desired profit %, then click &quot;Scan Whole Market&quot;.
                </span>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto rounded-lg border border-[#202534] max-h-[420px] overflow-y-auto">
              <table className="w-full text-left text-[10.5px] font-mono divide-y divide-[#202534]">
                <thead className="bg-[#0f121a] text-slate-400 text-[9.5px] uppercase tracking-wider sticky top-0 z-10">
                  <tr>
                    <th className="py-2 px-2.5">Ticker</th>
                    <th className="py-2 px-2.5">Company / Industry</th>
                    <th className="py-2 px-2.5 text-right">Price</th>
                    <th className="py-2 px-2.5 text-center">Signal</th>
                    <th className="py-2 px-2.5 text-center">Order / Entry</th>
                    <th className="py-2 px-2.5 text-right">Score</th>
                    <th className="py-2 px-2.5 text-center">Conf / Grade</th>
                    <th className="py-2 px-2.5 text-right">RSI</th>
                    <th className="py-2 px-2.5 text-center">Vol (1-10)</th>
                    <th className="py-2 px-2.5 text-right">Proj. Move %</th>
                    {(activeAsOfMs != null || results.some((row) => row.AsOfTime != null)) && (
                      <th className="py-2 px-2.5 text-right">
                        {parsedHoldDays === 0 ? 'Actual (Open→Close)' : 'Actual'}
                      </th>
                    )}
                    <th className="py-2 px-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#181d29] bg-[#0c0e14]">
                  {filteredResults.slice(0, visibleLimit).map((r) => {
                    const isBuy = r.Signal === 'STRONG BUY' || r.Signal === 'BUY / BULLISH BIAS';
                    const isSell = r.Signal === 'STRONG SELL' || r.Signal === 'SELL / BEARISH BIAS';
                    const isStrong = r.Signal.includes('STRONG');
                    const proj = computeProjectedMove({
                      signal: r.Signal,
                      tpPct: r.TPPct,
                      tp2Pct: r.TP2Pct,
                      expectedMovePct: r.ExpectedMovePct,
                    });

                    return (
                      <tr
                        key={r.Ticker}
                        onClick={() => setSelectedRow(r)}
                        className={`hover:bg-[#151924] cursor-pointer transition-colors ${
                          selectedRow?.Ticker === r.Ticker ? 'bg-[#181e2b]' : ''
                        }`}
                      >
                        <td className="py-1.5 px-2.5 font-bold text-white">
                          <div>{r.Ticker}</div>
                          <div className="text-[8.5px] text-cyan-400 font-normal">
                            {r.Confluence ? '★ Fib+VP' : r.SetupType}
                          </div>
                        </td>
                        <td className="py-1.5 px-2.5 max-w-[165px]" title={`${r.Name} · ${r.Sector} - ${r.Industry}`}>
                          <div className="text-slate-200 truncate">{r.Name || r.Ticker}</div>
                          <div className="text-[9px] text-slate-500 truncate">
                            {r.Industry && r.Industry !== 'Unknown' ? r.Industry : r.Sector}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-right text-slate-200 tabular-nums">
                          {formatPrice(r.Price)}
                          {typeof r.SLPct === 'number' && r.SLPct > 0 && (
                            <div className="text-[8.5px] text-rose-300/80 mt-0.5" title="Stop-loss distance from entry (risk %)">
                              Risk {r.SLPct.toFixed(1)}%
                            </div>
                          )}
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold ${
                              isBuy
                                ? isStrong
                                  ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                                  : 'bg-emerald-500/10 text-emerald-300'
                                : isSell
                                ? isStrong
                                  ? 'bg-rose-500/20 text-rose-400 border border-rose-500/40'
                                  : 'bg-rose-500/10 text-rose-300'
                                : 'bg-amber-500/10 text-amber-300'
                            }`}
                          >
                            {r.Signal}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 text-center whitespace-nowrap tabular-nums" title={r.OrderReason || ''}>
                          <div
                            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold border ${
                              r.OrderType === 'LIMIT'
                                ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35'
                                : r.OrderType === 'MARKET'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                : 'bg-slate-800 text-slate-400 border-slate-700'
                            }`}
                          >
                            {r.OrderInstruction || (r.OrderType === 'LIMIT' ? `LIMIT @ ${formatPrice(r.LimitPrice)}` : `MARKET @ ${formatPrice(r.Price)}`)}
                          </div>
                          {typeof r.LimitDistancePct === 'number' && r.LimitDistancePct !== 0 && (
                            <div className="text-[8.5px] text-slate-400 mt-0.5">
                              {r.LimitDistancePct > 0 ? '+' : ''}
                              {r.LimitDistancePct}% vs mkt
                            </div>
                          )}
                        </td>
                        <td className="py-1.5 px-2 text-right tabular-nums">
                          <span
                            className={`font-bold ${
                              r.Score >= 3
                                ? 'text-emerald-400'
                                : r.Score >= 1
                                ? 'text-emerald-300'
                                : r.Score <= -3
                                ? 'text-rose-400'
                                : r.Score <= -1
                                ? 'text-rose-300'
                                : 'text-amber-400'
                            }`}
                          >
                            {r.Score > 0 ? `+${r.Score}` : r.Score}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 text-center tabular-nums">
                          <span
                            className={`px-1 py-0.5 rounded text-[9px] font-bold ${
                              r.Confidence >= 75
                                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                                : r.Confidence >= 60
                                ? 'bg-slate-800 text-slate-200 border border-slate-700'
                                : 'text-slate-400'
                            }`}
                          >
                            {r.Confidence}% · {r.Grade}
                          </span>
                        </td>
                        <td
                          className={`py-1.5 px-2 text-right tabular-nums ${
                            r.RSI > 70 ? 'text-rose-400' : r.RSI < 30 ? 'text-emerald-400' : 'text-slate-300'
                          }`}
                        >
                          {r.RSI.toFixed(1)}
                        </td>
                        <td className="py-1.5 px-2 text-center tabular-nums">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${
                              (r.VolatilityRating ?? 5) >= 8
                                ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                                : (r.VolatilityRating ?? 5) >= 5
                                ? 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300'
                                : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                            }`}
                          >
                            {r.VolatilityRating ?? 5}/10
                          </span>
                        </td>
                        <td className="py-1.5 px-2 text-right tabular-nums">
                          <div
                            className={`font-bold ${
                              proj.direction === 'UP'
                                ? 'text-emerald-400'
                                : proj.direction === 'DOWN'
                                ? 'text-rose-400'
                                : 'text-amber-300'
                            }`}
                          >
                            {proj.headline}
                          </div>
                          {proj.extendedMovePct !== null && (
                            <div className="text-[9px] text-cyan-400/90">
                              {proj.direction === 'UP' ? 'up to +' : 'down to '}
                              {proj.extendedMovePct.toFixed(1)}%
                            </div>
                          )}
                        </td>
                        {(activeAsOfMs != null || results.some((row) => row.AsOfTime != null)) && (
                          <td
                            className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap"
                            title={
                              parsedHoldDays === 0 && r.Market === 'STOCKS'
                                ? 'Same-day RTH Market Open to Market Close % (pre-market excluded)'
                                : undefined
                            }
                          >
                            {typeof r.ActualReturnPct === 'number' ? (
                              <div className="inline-flex flex-col items-end">
                                <span
                                  className={`font-bold ${
                                    r.ActualReturnPct > 0
                                      ? 'text-emerald-400'
                                      : r.ActualReturnPct < 0
                                      ? 'text-rose-400'
                                      : 'text-slate-300'
                                  }`}
                                >
                                  {r.ActualReturnPct > 0 ? '+' : ''}
                                  {r.ActualReturnPct}%
                                </span>
                                {r.ActualHit !== null && r.ActualHit !== undefined && (
                                  <span
                                    className={`text-[8.5px] font-bold ${
                                      r.ActualHit ? 'text-emerald-300' : 'text-rose-300'
                                    }`}
                                  >
                                    {r.ActualHit ? 'HIT' : 'MISS'}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                        )}
                        <td className="py-1.5 px-2 text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            {onAddToWatchlist && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const mkt = (r.Market.toLowerCase() || 'stocks') as MarketType;
                                  onAddToWatchlist(r.Ticker, mkt, parsedHoldDays);
                                }}
                                aria-label={`Watch ${r.Ticker}`}
                                className="px-1.5 py-0.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 rounded text-[9.5px] inline-flex items-center gap-0.5 transition-colors cursor-pointer"
                                title="Add to Watchlist"
                              >
                                <Bell className="w-2.5 h-2.5" />
                                <span>Watch</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const mkt = (r.Market.toLowerCase() || 'stocks') as MarketType;
                                onAnalyzeTicker(r.Ticker, mkt, parsedHoldDays);
                              }}
                              className="px-1.5 py-0.5 bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-300 border border-cyan-500/40 rounded text-[9.5px] inline-flex items-center gap-0.5 transition-colors cursor-pointer"
                              title="Open in new Analyzer tab"
                            >
                              <span>Analyze</span>
                              <ArrowRight className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {filteredResults.length > visibleLimit && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + 200)}
                  className="px-2.5 py-1 bg-[#1b212f] hover:bg-[#252d40] border border-[#2a3449] text-slate-200 text-[10px] font-mono rounded transition-colors cursor-pointer"
                >
                  Show 200 More ({filteredResults.length - visibleLimit} remaining)
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleLimit(filteredResults.length)}
                  className="px-2.5 py-1 bg-[#131722] hover:bg-[#1c2232] border border-[#22293b] text-cyan-300 text-[10px] font-mono rounded transition-colors cursor-pointer"
                >
                  Show All {filteredResults.length}
                </button>
              </div>
            )}
          </>
        )}

        {/* Selected Row Drilldown & Factors */}
        {selectedRow && (
          <div className="p-3 bg-[#0d1017] border border-[#202534] rounded-lg text-[10.5px] font-mono flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
              <span className="font-bold text-white flex flex-wrap items-center gap-1.5">
                <span>{selectedRow.Ticker}</span>
                <span className="text-slate-400 font-normal">({selectedRow.Name})</span>
                <span className="text-cyan-400">
                  · {selectedRow.Signal} (Score: {selectedRow.Score}) · {selectedRow.SetupType}
                </span>
              </span>
              <div className="flex items-center gap-3">
                {onAddToWatchlist && (
                  <button
                    type="button"
                    onClick={() => {
                      const mkt = (selectedRow.Market.toLowerCase() || 'stocks') as MarketType;
                      onAddToWatchlist(selectedRow.Ticker, mkt, parsedHoldDays);
                    }}
                    className="text-amber-300 hover:text-amber-200 underline text-[10px] flex items-center gap-1 cursor-pointer"
                  >
                    <Bell className="w-2.5 h-2.5" />
                    <span>+ Add to Watchlist</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const mkt = (selectedRow.Market.toLowerCase() || 'stocks') as MarketType;
                    onAnalyzeTicker(selectedRow.Ticker, mkt, parsedHoldDays);
                  }}
                  className="text-cyan-400 hover:text-cyan-300 underline text-[10px] flex items-center gap-1 cursor-pointer"
                >
                  Open in New Analyzer Tab →
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 py-1 text-[10px] text-slate-400">
              <div>
                Order Plan:{' '}
                <strong className={selectedRow.OrderType === 'LIMIT' ? 'text-cyan-300' : 'text-emerald-300'}>
                  {selectedRow.OrderInstruction || selectedRow.OrderType || '-'}
                </strong>
              </div>
              <div>
                Est High: <strong className="text-slate-200 tabular-nums">{formatPrice(selectedRow.EstHigh)}</strong>
              </div>
              <div>
                Projected Move:{' '}
                {(() => {
                  const selProj = computeProjectedMove({
                    signal: selectedRow.Signal,
                    tpPct: selectedRow.TPPct,
                    tp2Pct: selectedRow.TP2Pct,
                    expectedMovePct: selectedRow.ExpectedMovePct,
                  });
                  return (
                    <strong
                      className={`tabular-nums ${
                        selProj.direction === 'UP'
                          ? 'text-emerald-400'
                          : selProj.direction === 'DOWN'
                          ? 'text-rose-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {selProj.headline} ({selProj.subtext})
                    </strong>
                  );
                })()}
              </div>
              <div>
                Confluence / Prob:{' '}
                <strong className="text-cyan-400">
                  {selectedRow.Confluence ? 'Fib + VP Value Area' : selectedRow.DetailedRegime || selectedRow.SetupType}
                  {typeof selectedRow.BuyProb === 'number'
                    ? ` (B ${selectedRow.BuyProb}% / S ${selectedRow.SellProb}% / NT ${selectedRow.NoTradeProb}%)`
                    : ''}
                </strong>
              </div>
            </div>
            <p className="text-slate-400 text-[10px] leading-relaxed pt-1.5 border-t border-[#1e2330]">
              {selectedRow.OrderReason ? `${selectedRow.OrderReason} · ` : ''}
              {selectedRow.Reasons}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
