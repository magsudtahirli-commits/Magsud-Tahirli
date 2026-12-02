import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  MarketType,
  ScreenerFilterOptions,
  ScreenerOrderTypeFilter,
  ScreenerRow,
} from '../types/market';
import { formatPrice } from '../engine/indicators';
import { resolveHoldingDuration } from '../engine/precisionFilter';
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
  History,
  CheckCircle2,
  XCircle,
} from 'lucide-react';

interface ScreenerViewProps {
  onAnalyzeTicker: (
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
  onUpdateTabTitle,
  defaultTitle = 'Screener',
}) => {
  const [holdDaysInput, setHoldDaysInput] = useState<string>('14');
  const [priceFilterEnabled, setPriceFilterEnabled] = useState(false);
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [sectorKeyword, setSectorKeyword] = useState('ALL');
  const [signalChoice, setSignalChoice] = useState<'1' | '2' | '3' | '4' | '5' | '6'>('2');
  const [orderTypeFilter, setOrderTypeFilter] = useState<ScreenerOrderTypeFilter>('all');
  const [targetLimitPrice, setTargetLimitPrice] = useState('');
  const [minAvgVolume, setMinAvgVolume] = useState('0');
  const [targetProfitPct, setTargetProfitPct] = useState('');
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
  const [backtestOutcomeFilter, setBacktestOutcomeFilter] = useState<'all' | 'true' | 'false'>('all');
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
    setBacktestOutcomeFilter('all');
    setVisibleLimit(200);
    setSelectedRow(null);
    setProgress({ analyzed: 0, total: 0, matches: 0 });
    setScanStatus('Loading whole US stock market universe...');
    onUpdateTabTitle?.(`${defaultTitle} · ${holdHorizon.shortLabel}`);

    const pLo = minPrice.trim() ? parseFloat(minPrice) : 0;
    const pHi = maxPrice.trim() ? parseFloat(maxPrice) : Infinity;
    const profitGoal = targetProfitPct.trim() ? parseFloat(targetProfitPct) : 0;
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
      markets: ['stocks'],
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
      minWinRate: 0,
      precisionMode: 'standard',
      targetProfitPct: isNaN(profitGoal) ? 0 : Math.max(0, profitGoal),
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
        r.ActualHit === true ? 'TRUE' : r.ActualHit === false ? 'FALSE' : '',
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

  const hasBacktestResults = useMemo(
    () =>
      results.some(
        (row) =>
          row.AsOfTime != null ||
          row.ActualHit !== undefined ||
          typeof row.ActualReturnPct === 'number'
      ),
    [results]
  );

  const isBacktestMode = activeAsOfMs != null || hasBacktestResults;

  const backtestSummary = useMemo(() => {
    let trueCount = 0;
    let falseCount = 0;
    let unverifiedCount = 0;
    let trueReturnSum = 0;
    let trueReturnN = 0;
    let falseReturnSum = 0;
    let falseReturnN = 0;
    let allReturnSum = 0;
    let allReturnN = 0;

    for (const r of results) {
      const hasRet = typeof r.ActualReturnPct === 'number' && Number.isFinite(r.ActualReturnPct);
      if (hasRet) {
        allReturnSum += r.ActualReturnPct as number;
        allReturnN++;
      }
      if (r.ActualHit === true) {
        trueCount++;
        if (hasRet) {
          trueReturnSum += r.ActualReturnPct as number;
          trueReturnN++;
        }
      } else if (r.ActualHit === false) {
        falseCount++;
        if (hasRet) {
          falseReturnSum += r.ActualReturnPct as number;
          falseReturnN++;
        }
      } else {
        unverifiedCount++;
      }
    }

    const verifiedTotal = trueCount + falseCount;
    const trueRatePct = verifiedTotal > 0 ? (trueCount / verifiedTotal) * 100 : null;
    const falseRatePct = verifiedTotal > 0 ? (falseCount / verifiedTotal) * 100 : null;

    return {
      trueCount,
      falseCount,
      unverifiedCount,
      verifiedTotal,
      trueRatePct,
      falseRatePct,
      avgTrueReturnPct: trueReturnN > 0 ? trueReturnSum / trueReturnN : null,
      avgFalseReturnPct: falseReturnN > 0 ? falseReturnSum / falseReturnN : null,
      avgAllReturnPct: allReturnN > 0 ? allReturnSum / allReturnN : null,
    };
  }, [results]);

  const filteredResults = results.filter((r) => {
    if (isBacktestMode && backtestOutcomeFilter === 'true' && r.ActualHit !== true) {
      return false;
    }
    if (isBacktestMode && backtestOutcomeFilter === 'false' && r.ActualHit !== false) {
      return false;
    }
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
    <div className="w-full min-w-0 flex flex-col gap-5">
      {/* Whole-Market Screener Control Console */}
      <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-white/[0.06]">
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <SlidersHorizontal className="w-4 h-4 text-cyan-400 shrink-0" />
              <h2 className="text-base font-semibold text-white tracking-tight">
                Whole Market Screener
              </h2>
              {activeAsOfMs != null && (
                <span
                  data-testid="screener-asof-badge"
                  className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-amber-300"
                >
                  <History className="w-3.5 h-3.5 text-amber-400" />
                  <span>Backtest As Of {timeTravel.date} {timeTravel.time} ({activeAsOfTz})</span>
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{stockUniverseCountText}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {results.length > 0 && (
              <button
                type="button"
                onClick={handleExportCSV}
                className="px-3.5 py-2 bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.08] text-slate-200 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Export results to CSV"
              >
                <Download className="w-3.5 h-3.5 text-slate-400" />
                <span>Export CSV</span>
              </button>
            )}

            {scanning ? (
              <button
                type="button"
                onClick={handleStopScan}
                className="px-4 py-2 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-rose-200 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Stop Scan</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartScan}
                className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-all shadow-sm active:scale-[0.99] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Scan Whole Market</span>
              </button>
            )}
          </div>
        </div>

        {/* Hairline-divided 2x2 Filter Workbench (Single-Elevation, Zero Nested Card Clutter) */}
        <div className="rounded-xl border border-white/[0.07] bg-[#090d14] overflow-hidden grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-white/[0.06] text-xs min-w-0">
          {/* 1. Price Range */}
          <div className="p-4 flex flex-col gap-2.5 min-w-0 border-b border-white/[0.06]">
            <div className="flex items-center justify-between gap-2">
              <label className="text-slate-300 text-xs font-medium">Price Range ($)</label>
              {(minPrice || maxPrice || priceFilterEnabled) && (
                <button
                  type="button"
                  onClick={() => {
                    setMinPrice('');
                    setMaxPrice('');
                    setPriceFilterEnabled(false);
                  }}
                  className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <div className="relative flex-1 min-w-0">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs font-mono">$</span>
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
                  className="w-full h-9 pl-7 pr-2.5 bg-[#06080d] border border-white/[0.08] rounded-lg text-xs font-mono tabular-nums text-slate-100 placeholder-slate-600 focus:outline-none focus:border-cyan-400/50"
                />
              </div>
              <span className="text-slate-600 text-xs">–</span>
              <div className="relative flex-1 min-w-0">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs font-mono">$</span>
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
                  className="w-full h-9 pl-7 pr-2.5 bg-[#06080d] border border-white/[0.08] rounded-lg text-xs font-mono tabular-nums text-slate-100 placeholder-slate-600 focus:outline-none focus:border-cyan-400/50"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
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
                  className="px-2 py-1 rounded-md bg-white/[0.03] hover:bg-white/[0.08] text-slate-400 hover:text-cyan-300 border border-white/[0.06] font-mono tabular-nums transition-colors cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* 2. Industry / Sector Preference */}
          <div className="p-4 flex flex-col gap-2.5 min-w-0 border-b border-white/[0.06]">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <label className="text-slate-300 text-xs font-medium">Industry &amp; Sector</label>
              <span className="text-xs text-cyan-400 truncate max-w-[180px]">
                {sectorKeyword === 'ALL' ? 'Whole Market' : sectorKeyword}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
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
                  className="w-full h-9 px-3 bg-[#06080d] border border-white/[0.08] rounded-lg text-xs text-slate-100 focus:outline-none focus:border-cyan-400/50 appearance-none cursor-pointer pr-7"
                >
                  <option value="ALL">All Sectors</option>
                  {knownSectors.map((sec) => (
                    <option key={sec.name} value={sec.name}>
                      {sec.count > 0 ? `${sec.name} (${sec.count})` : sec.name}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Custom Keyword</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <input
                type="text"
                aria-label="Industry or sector keyword"
                value={sectorKeyword === 'ALL' ? '' : sectorKeyword}
                onChange={(e) => setSectorKeyword(e.target.value.trim() ? e.target.value : 'ALL')}
                placeholder="Keyword (e.g. bank)"
                className="w-full h-9 px-3 bg-[#06080d] border border-white/[0.08] rounded-lg text-xs text-slate-100 placeholder-slate-600 focus:outline-none focus:border-cyan-400/50"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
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
                    className={`px-2 py-1 rounded-md transition-colors whitespace-nowrap cursor-pointer border ${
                      isActive
                        ? 'bg-cyan-500/15 text-cyan-200 border-cyan-400/35 font-medium'
                        : 'bg-white/[0.03] hover:bg-white/[0.08] text-slate-400 hover:text-slate-200 border-white/[0.06]'
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Signal Desired, Order Type (Market / Limit) & Min Gain */}
          <div className="p-4 flex flex-col gap-2.5 min-w-0 border-b border-white/[0.06]">
            <div className="flex items-center justify-between gap-2">
              <label className="text-slate-300 text-xs font-medium">
                Signal, Order Type &amp; Min Gain
              </label>
              <span className="text-xs text-cyan-400">
                {orderTypeFilter === 'limit'
                  ? 'Limit Order'
                  : orderTypeFilter === 'market'
                  ? 'Market Order'
                  : 'All Orders'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px] gap-2 min-w-0">
              <div className="relative min-w-0">
                <select
                  aria-label="Signal filter"
                  value={signalChoice}
                  onChange={(e) => setSignalChoice(e.target.value as any)}
                  className="w-full h-9 px-3 bg-[#06080d] border border-white/[0.08] rounded-lg text-xs text-slate-100 focus:outline-none focus:border-cyan-400/50 appearance-none cursor-pointer pr-7"
                >
                  <option value="1">1) STRONG BUY</option>
                  <option value="2">2) ANY BUY</option>
                  <option value="3">3) ANY SELL</option>
                  <option value="4">4) STRONG SELL</option>
                  <option value="5">5) NEUTRAL / WAIT</option>
                  <option value="6">6) ALL signals</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <div className="relative min-w-0" title="Minimum projected % move">
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Desired profit percentage"
                  value={targetProfitPct}
                  onChange={(e) => setTargetProfitPct(e.target.value)}
                  placeholder="Min Gain"
                  className="w-full h-9 pl-3 pr-6 bg-[#06080d] border border-white/[0.08] rounded-lg text-xs font-mono tabular-nums text-emerald-300 placeholder-slate-600 focus:outline-none focus:border-emerald-400/50"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 text-xs font-mono">%</span>
              </div>
            </div>

            {/* Order Type Segmented Control */}
            <div
              role="group"
              aria-label="Order type"
              className="flex items-center gap-1 p-1 bg-[#06080d] border border-white/[0.07] rounded-lg"
            >
              <button
                type="button"
                aria-pressed={orderTypeFilter === 'all'}
                onClick={() => setOrderTypeFilter('all')}
                className={`flex-1 py-1.5 text-center rounded-md text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  orderTypeFilter === 'all'
                    ? 'bg-white/[0.09] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                All Orders
              </button>
              <button
                type="button"
                aria-pressed={orderTypeFilter === 'market'}
                onClick={() => setOrderTypeFilter('market')}
                className={`flex-1 py-1.5 text-center rounded-md text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  orderTypeFilter === 'market'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Market Order
              </button>
              <button
                type="button"
                aria-pressed={orderTypeFilter === 'limit'}
                onClick={() => setOrderTypeFilter('limit')}
                className={`flex-1 py-1.5 text-center rounded-md text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  orderTypeFilter === 'limit'
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Limit Order
              </button>
            </div>

            {orderTypeFilter === 'limit' ? (
              <div className="flex flex-col gap-1.5 pt-0.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[11px] text-cyan-300 whitespace-nowrap shrink-0 font-medium">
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
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 text-xs font-mono">$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label="Target limit price"
                      value={targetLimitPrice}
                      onChange={(e) => setTargetLimitPrice(e.target.value)}
                      placeholder="Certain price (optional, e.g. 150)"
                      className="w-full h-8 pl-6 pr-2.5 bg-[#06080d] border border-cyan-400/30 rounded-lg text-xs font-mono text-cyan-200 placeholder-slate-600 focus:outline-none focus:border-cyan-400 tabular-nums"
                    />
                  </div>
                  {targetLimitPrice.trim() && (
                    <button
                      type="button"
                      onClick={() => setTargetLimitPrice('')}
                      className="text-[11px] text-slate-400 hover:text-cyan-300 cursor-pointer shrink-0"
                    >
                      Auto
                    </button>
                  )}
                </div>
                <span className="text-[11px] text-slate-400">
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
              <span className="text-[11px] text-slate-500">
                {orderTypeFilter === 'market'
                  ? 'Only setups ready for immediate Market Order execution at current price.'
                  : 'Includes both immediate Market Order breakouts and pullback Limit Order entries.'}
              </span>
            )}
          </div>

          {/* 4. Holding Duration (Days) & Liquidity (US Stocks) */}
          <div className="p-4 flex flex-col gap-2.5 min-w-0 border-b border-white/[0.06]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300 text-xs font-medium">Hold Duration &amp; Liquidity</span>
              <span className="text-xs text-emerald-400 truncate">{holdHorizon.label}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[1fr_120px] gap-2">
              <div className="relative min-w-0">
                <select
                  aria-label="Minimum average volume"
                  value={minAvgVolume}
                  onChange={(e) => setMinAvgVolume(e.target.value)}
                  className="w-full h-9 px-3 bg-[#06080d] border border-white/[0.08] rounded-lg text-xs text-slate-200 focus:outline-none focus:border-cyan-400/50 appearance-none cursor-pointer pr-7"
                >
                  <option value="0">Vol: Any</option>
                  <option value="100000">Vol: 100K+</option>
                  <option value="500000">Vol: 500K+</option>
                  <option value="1000000">Vol: 1M+</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <div className="relative min-w-0" title="How many days you plan to hold your position">
                <Clock className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Hold duration in days"
                  value={holdDaysInput}
                  onChange={(e) => setHoldDaysInput(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="14"
                  className="w-full h-9 pl-7 pr-9 bg-[#06080d] border border-white/[0.08] rounded-lg text-xs font-mono text-cyan-300 placeholder-slate-600 focus:outline-none focus:border-cyan-400/50 tabular-nums"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 text-[11px]">
                  {parsedHoldDays === 1 ? 'day' : 'days'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {HOLD_DAY_PRESETS.map((preset) => {
                const isSelected = parsedHoldDays === preset.days;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setHoldDaysInput(String(preset.days))}
                    className={`px-2 py-1 rounded-md transition-colors whitespace-nowrap cursor-pointer border ${
                      isSelected
                        ? 'bg-cyan-500/15 text-cyan-200 border-cyan-400/35 font-medium'
                        : 'bg-white/[0.03] hover:bg-white/[0.08] text-slate-400 border-white/[0.06]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 5. Volatility Rating Filter (1–10 Multi-Select) */}
          <div className="md:col-span-2 p-4 flex flex-col gap-2.5 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="text-slate-300 text-xs font-medium">
                  Volatility Filter (1–10 Scale)
                </span>
                <span
                  data-testid="volatility-filter-summary"
                  className="text-xs font-mono text-cyan-300 font-medium"
                >
                  {selectedVolRatings.length === 0
                    ? 'Any'
                    : `Selected: ${selectedVolRatings.join(', ')}/10`}
                </span>
              </div>
              {selectedVolRatings.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setSelectedVolRatings([])}
                  className="text-xs text-cyan-400 hover:text-cyan-300 cursor-pointer"
                >
                  Clear (Any)
                </button>
              ) : (
                <span className="text-[11px] text-slate-500">
                  Select multiple volatility ratings or leave empty for any
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                role="group"
                aria-label="Volatility rating 1 to 10"
                className="flex flex-wrap items-center gap-1.5"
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
                      className={`w-8 h-8 rounded-lg text-xs font-mono font-semibold tabular-nums transition-colors cursor-pointer border ${
                        isSelected
                          ? lvl >= 8
                            ? 'bg-rose-500/20 border-rose-400/50 text-rose-200'
                            : lvl >= 5
                            ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                            : 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                          : 'bg-[#06080d] border-white/[0.08] text-slate-400 hover:text-slate-200 hover:border-white/[0.2]'
                      }`}
                    >
                      {lvl}
                    </button>
                  );
                })}
              </div>
              <span className="text-[11px] text-slate-500">
                1–2 Calm · 3–4 Steady · 5–6 Moderate · 7–8 High · 9–10 Explosive
              </span>
            </div>
          </div>
        </div>

        {/* Live Progress Bar while scanning */}
        {(scanning || (progress.total > 0 && scanStatus)) && (
          <div className="flex flex-col gap-1.5 pt-2 border-t border-white/[0.06] text-xs text-slate-400">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                {scanning && <RefreshCw className="w-3.5 h-3.5 text-cyan-400 animate-spin" />}
                <span>{scanStatus}</span>
              </span>
              <span className="font-mono tabular-nums text-[11px]">
                {progress.total > 0 ? `${Math.min(100, Math.round((progress.analyzed / progress.total) * 100))}% · ` : ''}
                {progress.analyzed.toLocaleString()} / {progress.total.toLocaleString()} analyzed · {progress.matches.toLocaleString()} matches
              </span>
            </div>
            <div className="w-full h-1.5 bg-[#06080d] rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-200"
                style={{
                  width: `${progress.total > 0 ? Math.min(100, (progress.analyzed / progress.total) * 100) : 0}%`,
                }}
              />
            </div>
          </div>
        )}

        {scanError && (
          <div className="p-3 bg-rose-500/10 border border-rose-400/25 rounded-lg text-rose-300 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{scanError}</span>
          </div>
        )}
      </section>

      {/* Screener Results Section */}
      <section className="p-4 sm:p-5 bg-[#0d1118] border border-white/[0.08] rounded-xl flex flex-col gap-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-2.5 min-w-0">
            <h3 className="text-sm font-semibold text-white tracking-tight">
              Scan Results
            </h3>
            <span className="text-xs text-slate-400 tabular-nums">
              {holdHorizon.shortLabel} · {SIGNAL_CHOICES_MAP[signalChoice]?.label} ·{' '}
              {orderTypeFilter === 'limit'
                ? targetLimitPrice.trim()
                  ? `Limit @ $${targetLimitPrice.trim()}`
                  : 'Limit Order'
                : orderTypeFilter === 'market'
                ? 'Market Order'
                : 'All Orders'}{' '}
              · {results.length.toLocaleString()} match{results.length === 1 ? '' : 'es'}
              {selectedVolRatings.length > 0 ? ` · Vol ${selectedVolRatings.join(',')}/10` : ''}
              {targetProfitPct.trim() ? ` · ≥ +${targetProfitPct}% Target` : ''}
            </span>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={tableSearch}
              onChange={(e) => setTableSearch(e.target.value)}
              placeholder="Search ticker, industry, name..."
              className="w-full h-9 pl-8 pr-3 bg-[#080b10] border border-white/[0.08] rounded-lg text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-400/50"
            />
          </div>
        </div>

        {isBacktestMode && results.length > 0 && (
          <div
            data-testid="backtest-outcome-summary"
            className="p-4 rounded-xl border border-white/[0.08] bg-[#090d14] flex flex-col gap-3.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <History className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-xs font-semibold text-white tracking-tight">
                  Backtest Outcome Verification
                </span>
                <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                  {backtestSummary.verifiedTotal.toLocaleString()} evaluated
                  {backtestSummary.unverifiedCount > 0
                    ? ` · ${backtestSummary.unverifiedCount.toLocaleString()} neutral/unverified`
                    : ''}
                </span>
              </div>

              <div
                role="group"
                aria-label="Filter backtest outcomes"
                className="flex items-center gap-1 p-1 rounded-lg bg-[#06080d] border border-white/[0.07]"
              >
                <button
                  type="button"
                  data-testid="backtest-filter-all"
                  aria-pressed={backtestOutcomeFilter === 'all'}
                  onClick={() => {
                    setBacktestOutcomeFilter('all');
                    setVisibleLimit(200);
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium font-mono tabular-nums transition-colors cursor-pointer ${
                    backtestOutcomeFilter === 'all'
                      ? 'bg-white/[0.1] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  All ({results.length.toLocaleString()})
                </button>
                <button
                  type="button"
                  data-testid="backtest-filter-true"
                  aria-pressed={backtestOutcomeFilter === 'true'}
                  onClick={() => {
                    setBacktestOutcomeFilter('true');
                    setVisibleLimit(200);
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium font-mono tabular-nums transition-colors cursor-pointer ${
                    backtestOutcomeFilter === 'true'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                      : 'text-slate-400 hover:text-emerald-300'
                  }`}
                >
                  True ({backtestSummary.trueCount.toLocaleString()})
                </button>
                <button
                  type="button"
                  data-testid="backtest-filter-false"
                  aria-pressed={backtestOutcomeFilter === 'false'}
                  onClick={() => {
                    setBacktestOutcomeFilter('false');
                    setVisibleLimit(200);
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium font-mono tabular-nums transition-colors cursor-pointer ${
                    backtestOutcomeFilter === 'false'
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-400/30'
                      : 'text-slate-400 hover:text-rose-300'
                  }`}
                >
                  False ({backtestSummary.falseCount.toLocaleString()})
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3 rounded-lg bg-[#06080d] border border-emerald-500/20 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>True (Correct)</span>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                </div>
                <div
                  data-testid="backtest-true-count"
                  className="text-xl font-bold font-mono tabular-nums text-emerald-400"
                >
                  {backtestSummary.trueCount.toLocaleString()}
                </div>
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {backtestSummary.trueRatePct !== null
                    ? `${backtestSummary.trueRatePct.toFixed(1)}% of evaluated`
                    : 'Awaiting forward data'}
                  {backtestSummary.avgTrueReturnPct !== null
                    ? ` · Avg ${backtestSummary.avgTrueReturnPct > 0 ? '+' : ''}${backtestSummary.avgTrueReturnPct.toFixed(2)}%`
                    : ''}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#06080d] border border-rose-500/20 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>False (Wrong)</span>
                  <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                </div>
                <div
                  data-testid="backtest-false-count"
                  className="text-xl font-bold font-mono tabular-nums text-rose-400"
                >
                  {backtestSummary.falseCount.toLocaleString()}
                </div>
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {backtestSummary.falseRatePct !== null
                    ? `${backtestSummary.falseRatePct.toFixed(1)}% of evaluated`
                    : 'Awaiting forward data'}
                  {backtestSummary.avgFalseReturnPct !== null
                    ? ` · Avg ${backtestSummary.avgFalseReturnPct > 0 ? '+' : ''}${backtestSummary.avgFalseReturnPct.toFixed(2)}%`
                    : ''}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#06080d] border border-white/[0.07] flex flex-col gap-1">
                <div className="text-[11px] text-slate-400">True Accuracy Rate</div>
                <div
                  data-testid="backtest-accuracy-rate"
                  className={`text-xl font-bold font-mono tabular-nums ${
                    backtestSummary.trueRatePct === null
                      ? 'text-slate-400'
                      : backtestSummary.trueRatePct >= 50
                      ? 'text-emerald-300'
                      : 'text-rose-300'
                  }`}
                >
                  {backtestSummary.trueRatePct !== null
                    ? `${backtestSummary.trueRatePct.toFixed(1)}%`
                    : '—'}
                </div>
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  {backtestSummary.trueCount.toLocaleString()} True /{' '}
                  {backtestSummary.falseCount.toLocaleString()} False
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#06080d] border border-white/[0.07] flex flex-col gap-1">
                <div className="text-[11px] text-slate-400">Avg Forward Return</div>
                <div
                  className={`text-xl font-bold font-mono tabular-nums ${
                    backtestSummary.avgAllReturnPct === null
                      ? 'text-slate-400'
                      : backtestSummary.avgAllReturnPct > 0
                      ? 'text-emerald-400'
                      : backtestSummary.avgAllReturnPct < 0
                      ? 'text-rose-400'
                      : 'text-slate-200'
                  }`}
                >
                  {backtestSummary.avgAllReturnPct !== null
                    ? `${backtestSummary.avgAllReturnPct > 0 ? '+' : ''}${backtestSummary.avgAllReturnPct.toFixed(2)}%`
                    : '—'}
                </div>
                <div className="text-[11px] text-slate-500">
                  {parsedHoldDays === 0 ? 'Same-day Open→Close' : `${parsedHoldDays}-day forward window`}
                </div>
              </div>
            </div>

            {backtestSummary.verifiedTotal > 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="w-full h-2 bg-[#06080d] rounded-full overflow-hidden flex border border-white/[0.06]">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${backtestSummary.trueRatePct ?? 0}%` }}
                  />
                  <div
                    className="h-full bg-rose-500 transition-all duration-300"
                    style={{ width: `${backtestSummary.falseRatePct ?? 0}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                  <span className="text-emerald-300">
                    True: {backtestSummary.trueCount.toLocaleString()} ({(backtestSummary.trueRatePct ?? 0).toFixed(1)}%)
                  </span>
                  <span className="text-rose-300">
                    False: {backtestSummary.falseCount.toLocaleString()} ({(backtestSummary.falseRatePct ?? 0).toFixed(1)}%)
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {results.length === 0 ? (
          <div className="py-12 px-4 flex flex-col items-center justify-center gap-3 text-slate-400 text-xs text-center border border-dashed border-white/[0.08] rounded-xl bg-[#090d14]">
            {scanning ? (
              <>
                <RefreshCw className="w-5 h-5 text-cyan-400 animate-spin" />
                <span>
                  {activeAsOfMs != null
                    ? 'Evaluating historical market setups... True vs False backtest counts will appear here as matches arrive.'
                    : 'Evaluating live market data across US exchanges... Matches appear here in real time.'}
                </span>
              </>
            ) : (
              <>
                <Filter className="w-5 h-5 text-slate-500" />
                <span className="max-w-lg leading-relaxed">
                  Choose your holding duration, price range, sector, volatility rating (1–10), and minimum gain, then click &quot;Scan Whole Market&quot;.
                </span>
              </>
            )}
          </div>
        ) : filteredResults.length === 0 ? (
          <div className="py-10 px-4 flex flex-col items-center justify-center gap-3 text-slate-400 text-xs text-center border border-dashed border-white/[0.08] rounded-xl bg-[#090d14]">
            <span>
              No matches found for the current filter
              {backtestOutcomeFilter !== 'all'
                ? ` (${backtestOutcomeFilter === 'true' ? 'True only' : 'False only'})`
                : ''}
              {tableSearch.trim() ? ` matching "${tableSearch.trim()}"` : ''}.
            </span>
            <button
              type="button"
              onClick={() => {
                setBacktestOutcomeFilter('all');
                setTableSearch('');
              }}
              className="px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-slate-200 text-xs font-medium transition-colors cursor-pointer"
            >
              Show All {results.length.toLocaleString()} Matches
            </button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto rounded-xl border border-white/[0.07] max-h-[500px] overflow-y-auto bg-[#090d14]">
              <table className="w-full text-left text-xs divide-y divide-white/[0.06]">
                <thead className="bg-[#0b1018] text-slate-400 text-[11px] font-medium sticky top-0 z-10 border-b border-white/[0.07]">
                  <tr>
                    <th className="py-2.5 px-3">Ticker</th>
                    <th className="py-2.5 px-3">Company &amp; Industry</th>
                    <th className="py-2.5 px-3 text-right">Price</th>
                    <th className="py-2.5 px-3 text-center">Signal</th>
                    <th className="py-2.5 px-3 text-center">Order / Entry</th>
                    <th className="py-2.5 px-3 text-right">Score</th>
                    <th className="py-2.5 px-3 text-center">Conf / Grade</th>
                    <th className="py-2.5 px-3 text-right">RSI</th>
                    <th className="py-2.5 px-3 text-center">Vol</th>
                    <th className="py-2.5 px-3 text-right">Proj. Move</th>
                    {isBacktestMode && (
                      <th className="py-2.5 px-3 text-right">
                        {parsedHoldDays === 0 ? 'Actual (Open→Close)' : 'Actual'}
                      </th>
                    )}
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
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
                        className={`hover:bg-white/[0.04] cursor-pointer transition-colors ${
                          selectedRow?.Ticker === r.Ticker ? 'bg-cyan-500/[0.06]' : ''
                        }`}
                      >
                        <td className="py-2.5 px-3">
                          <div className="font-mono font-bold text-white">{r.Ticker}</div>
                          <div className="text-[10.5px] text-cyan-400/90">
                            {r.Confluence ? '★ Fib + VP' : r.SetupType}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 max-w-[180px]" title={`${r.Name} · ${r.Sector} - ${r.Industry}`}>
                          <div className="text-slate-200 font-medium truncate">{r.Name || r.Ticker}</div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {r.Industry && r.Industry !== 'Unknown' ? r.Industry : r.Sector}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-200 tabular-nums whitespace-nowrap">
                          {formatPrice(r.Price)}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-mono font-semibold ${
                              isBuy
                                ? isStrong
                                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/30'
                                  : 'bg-emerald-500/10 text-emerald-300'
                                : isSell
                                ? isStrong
                                  ? 'bg-rose-500/15 text-rose-300 border border-rose-400/30'
                                  : 'bg-rose-500/10 text-rose-300'
                                : 'bg-amber-500/10 text-amber-300'
                            }`}
                          >
                            {r.Signal}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap font-mono tabular-nums" title={r.OrderReason || ''}>
                          <div
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-medium border ${
                              r.OrderType === 'LIMIT'
                                ? 'bg-cyan-500/10 text-cyan-300 border-cyan-400/25'
                                : r.OrderType === 'MARKET'
                                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-400/25'
                                : 'bg-white/[0.04] text-slate-400 border-white/[0.08]'
                            }`}
                          >
                            {r.OrderInstruction || (r.OrderType === 'LIMIT' ? `LIMIT @ ${formatPrice(r.LimitPrice)}` : `MARKET @ ${formatPrice(r.Price)}`)}
                          </div>
                          {typeof r.LimitDistancePct === 'number' && r.LimitDistancePct !== 0 && (
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              {r.LimitDistancePct > 0 ? '+' : ''}
                              {r.LimitDistancePct}% vs mkt
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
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
                        <td className="py-2.5 px-3 text-center font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={`text-[11px] font-semibold ${
                              r.Confidence >= 75
                                ? 'text-cyan-300'
                                : r.Confidence >= 60
                                ? 'text-slate-200'
                                : 'text-slate-400'
                            }`}
                          >
                            {r.Confidence}% · {r.Grade}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                            r.RSI > 70 ? 'text-rose-400' : r.RSI < 30 ? 'text-emerald-400' : 'text-slate-300'
                          }`}
                        >
                          {r.RSI.toFixed(1)}
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={`text-[11px] font-semibold ${
                              (r.VolatilityRating ?? 5) >= 8
                                ? 'text-rose-300'
                                : (r.VolatilityRating ?? 5) >= 5
                                ? 'text-cyan-300'
                                : 'text-emerald-300'
                            }`}
                          >
                            {r.VolatilityRating ?? 5}/10
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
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
                            <div className="text-[10px] text-cyan-400/80">
                              {proj.direction === 'UP' ? 'up to +' : 'down to '}
                              {proj.extendedMovePct.toFixed(1)}%
                            </div>
                          )}
                        </td>
                        {isBacktestMode && (
                          <td
                            className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap"
                            title={
                              parsedHoldDays === 0 && r.Market === 'STOCKS'
                                ? 'Same-day RTH Market Open to Market Close % (pre-market excluded)'
                                : r.ActualHit === true
                                ? 'Signal direction matched actual outcome (True)'
                                : r.ActualHit === false
                                ? 'Signal direction missed actual outcome (False)'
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
                                    className={`text-[10px] font-semibold ${
                                      r.ActualHit ? 'text-emerald-300' : 'text-rose-300'
                                    }`}
                                  >
                                    {r.ActualHit ? 'TRUE' : 'FALSE'}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                        )}
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const mkt = (r.Market.toLowerCase() || 'stocks') as MarketType;
                                onAnalyzeTicker(r.Ticker, mkt, parsedHoldDays);
                              }}
                              className="px-2.5 py-1 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-400/30 rounded-md text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
                              title="Open in new Analyzer tab"
                            >
                              <span>Analyze</span>
                              <ArrowRight className="w-3 h-3" />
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
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + 200)}
                  className="px-3.5 py-1.5 bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-slate-200 text-xs font-medium rounded-lg transition-colors cursor-pointer"
                >
                  Show 200 More ({filteredResults.length - visibleLimit} remaining)
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleLimit(filteredResults.length)}
                  className="px-3.5 py-1.5 bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.08] text-cyan-300 text-xs font-medium rounded-lg transition-colors cursor-pointer"
                >
                  Show All {filteredResults.length}
                </button>
              </div>
            )}
          </>
        )}

        {/* Selected Row Drilldown & Factors */}
        {selectedRow && (
          <div className="p-4 bg-[#090d14] border border-white/[0.07] rounded-xl text-xs flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-bold text-white text-sm">{selectedRow.Ticker}</span>
                <span className="text-slate-400">{selectedRow.Name}</span>
                <span className="text-slate-600">·</span>
                <span className="text-cyan-300 font-medium">
                  {selectedRow.Signal} (Score: {selectedRow.Score}) · {selectedRow.SetupType}
                </span>
              </div>
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => {
                    const mkt = (selectedRow.Market.toLowerCase() || 'stocks') as MarketType;
                    onAnalyzeTicker(selectedRow.Ticker, mkt, parsedHoldDays);
                  }}
                  className="text-cyan-300 hover:text-cyan-200 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Open in Analyzer</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-1 text-xs text-slate-400">
              <div>
                Order Plan:{' '}
                <strong className={`font-mono ${selectedRow.OrderType === 'LIMIT' ? 'text-cyan-300' : 'text-emerald-300'}`}>
                  {selectedRow.OrderInstruction || selectedRow.OrderType || '-'}
                </strong>
              </div>
              <div>
                Est High: <strong className="text-slate-200 font-mono tabular-nums">{formatPrice(selectedRow.EstHigh)}</strong>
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
                      className={`font-mono tabular-nums ${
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
                Setup / Prob:{' '}
                <strong className="text-cyan-300 font-mono tabular-nums">
                  {selectedRow.Confluence ? 'Fib + VP Value Area' : selectedRow.DetailedRegime || selectedRow.SetupType}
                  {typeof selectedRow.BuyProb === 'number'
                    ? ` (B ${selectedRow.BuyProb}% / S ${selectedRow.SellProb}% / NT ${selectedRow.NoTradeProb}%)`
                    : ''}
                </strong>
              </div>
            </div>
            <p className="text-slate-400 text-xs leading-relaxed pt-2 border-t border-white/[0.06]">
              {selectedRow.OrderReason ? `${selectedRow.OrderReason} · ` : ''}
              {selectedRow.Reasons}
            </p>
          </div>
        )}
      </section>
    </div>
  );
};
