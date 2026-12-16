import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Search,
  LineChart,
  Info,
  Plus,
  X,
  History,
  Clock,
  Building2,
  Newspaper,
  Sparkles,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { WorkspaceTab, WorkspaceTabKind } from '../types/market';
import { getAsOfMs } from '../engine/timeTravel';
import TimeTravelPanel, { useTimeTravel } from './TimeTravelPanel';

function formatLiveEtClock(date: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(date);
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    const hh = map.hour === '24' ? '00' : map.hour || '00';
    return `${hh}:${map.minute || '00'}:${map.second || '00'} ET`;
  } catch {
    return date.toTimeString().slice(0, 8);
  }
}

function normalizeTimeSec(t: string): string {
  const s = (t || '09:30:00').trim();
  return /^\d{1,2}:\d{2}$/.test(s) ? `${s}:00` : s;
}

interface HorizontalScrollStripProps {
  children: React.ReactNode;
  className?: string;
  innerClassName?: string;
  scrollContainerRole?: string;
  scrollContainerAriaLabel?: string;
  scrollArrowAriaPrefix: string;
  syncDependency?: string | number;
  autoCenterSelector?: string;
}

const HorizontalScrollStrip: React.FC<HorizontalScrollStripProps> = ({
  children,
  className = '',
  innerClassName = 'flex flex-nowrap items-center gap-1.5 w-max',
  scrollContainerRole,
  scrollContainerAriaLabel,
  scrollArrowAriaPrefix,
  syncDependency,
  autoCenterSelector,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollEdges = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(maxScroll - el.scrollLeft > 2);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    updateScrollEdges();

    const handleScroll = () => updateScrollEdges();
    el.addEventListener('scroll', handleScroll, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => updateScrollEdges());
      resizeObserver.observe(el);
      if (el.firstElementChild) {
        resizeObserver.observe(el.firstElementChild);
      }
    }
    window.addEventListener('resize', updateScrollEdges);

    const handleWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.deltaY !== 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
      el.removeEventListener('scroll', handleScroll);
      el.removeEventListener('wheel', handleWheel);
      window.removeEventListener('resize', updateScrollEdges);
      resizeObserver?.disconnect();
    };
  }, [updateScrollEdges]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const frame = requestAnimationFrame(() => {
      if (autoCenterSelector) {
        const activeEl = el.querySelector(autoCenterSelector) as HTMLElement | null;
        if (activeEl) {
          activeEl.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
        }
      }
      updateScrollEdges();
    });
    return () => cancelAnimationFrame(frame);
  }, [syncDependency, autoCenterSelector, updateScrollEdges]);

  const scrollByStep = (direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const step = Math.max(160, Math.round(el.clientWidth * 0.55));
    el.scrollBy({ left: direction * step, behavior: 'smooth' });
  };

  return (
    <div className={`flex items-center gap-1 min-w-0 ${className}`}>
      {canScrollLeft && (
        <button
          type="button"
          onClick={() => scrollByStep(-1)}
          aria-label={`Scroll ${scrollArrowAriaPrefix} left`}
          className="px-1 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-cyan-500/40 rounded text-slate-300 hover:text-cyan-300 transition-colors shrink-0 cursor-pointer"
          title="Scroll left"
        >
          <ChevronLeft className="w-3 h-3" />
        </button>
      )}
      <div
        ref={scrollRef}
        role={scrollContainerRole}
        aria-label={scrollContainerAriaLabel}
        className="scroll-strip-x flex-1 min-w-0 overflow-x-auto pb-0.5"
      >
        <div className={innerClassName}>{children}</div>
      </div>
      {canScrollRight && (
        <button
          type="button"
          onClick={() => scrollByStep(1)}
          aria-label={`Scroll ${scrollArrowAriaPrefix} right`}
          className="px-1 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-cyan-500/40 rounded text-slate-300 hover:text-cyan-300 transition-colors shrink-0 cursor-pointer"
          title="Scroll right"
        >
          <ChevronRight className="w-3 h-3" />
        </button>
      )}
    </div>
  );
};

interface HeaderProps {
  tabs: WorkspaceTab[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onAddTab: (kind: WorkspaceTabKind) => void;
  onOpenSpecs: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onAddTab,
  onOpenSpecs,
}) => {
  const [timePanelOpen, setTimePanelOpen] = useState(false);
  const [liveClock, setLiveClock] = useState<string>(() => formatLiveEtClock(new Date()));
  const timeTravel = useTimeTravel();
  const asOfMs = getAsOfMs(timeTravel);
  const isBacktestActive = asOfMs !== null;

  useEffect(() => {
    const timer = setInterval(() => {
      setLiveClock(formatLiveEtClock(new Date()));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <header className="w-full bg-[#0b0d13] border-b border-[#1f2533] relative sm:sticky sm:top-0 z-40 backdrop-blur-md">
      {/* Row 1: Brand + Horizontally Scrollable Action Strip (New Tab Launchers + Backtest Time + Rules) */}
      <div className="max-w-6xl mx-auto px-3 sm:px-5 py-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-2 min-w-0">
        <div className="flex items-center justify-between gap-2 min-w-0 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded bg-gradient-to-br from-cyan-500 via-blue-600 to-indigo-700 flex items-center justify-center shadow-md shadow-cyan-500/10">
              <Activity className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-white stroke-[2.2]" />
            </div>
            <div className="min-w-0">
              <h1 className="text-[11px] sm:text-xs font-extrabold text-white tracking-wider font-mono whitespace-nowrap">
                MAQSUD TRADING AI
              </h1>
              <p className="text-[9.5px] text-slate-400 font-mono hidden sm:block truncate">
                US Stocks · Multi-Tab Screener &amp; Signal Engine
              </p>
            </div>
          </div>
        </div>

        <HorizontalScrollStrip
          className="w-full sm:flex-1 min-w-0"
          innerClassName="flex flex-nowrap items-center gap-1.5 w-max min-w-full sm:justify-end"
          scrollArrowAriaPrefix="header actions"
          syncDependency={isBacktestActive ? timeTravel.date + timeTravel.time : 'live'}
        >
          <span
            data-testid="live-clock-seconds"
            className="px-2 py-1 bg-[#0e121b] border border-[#1f2636] rounded text-[10px] font-mono text-cyan-300 inline-flex items-center gap-1 tabular-nums whitespace-nowrap shrink-0"
            title="Live US Eastern Time down to the second"
          >
            <Clock className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            <span>{liveClock}</span>
          </span>
          <button
            type="button"
            data-testid="backtest-time-button"
            aria-expanded={timePanelOpen}
            onClick={() => setTimePanelOpen((prev) => !prev)}
            className={`justify-center px-2 py-1 border rounded text-[10px] font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
              isBacktestActive
                ? 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-500/50 text-amber-200 font-bold'
                : timePanelOpen
                ? 'bg-[#1c2333] border-cyan-500/50 text-cyan-200'
                : 'bg-[#141722] hover:bg-[#1b2130] border-[#252d3e] hover:border-amber-500/40 text-slate-200'
            }`}
            title="Pin AI & market data to any historical date and time for backtesting"
          >
            <History className={`w-2.5 h-2.5 shrink-0 ${isBacktestActive ? 'text-amber-300' : 'text-amber-400'}`} />
            <span>{isBacktestActive ? `As Of: ${timeTravel.date} ${normalizeTimeSec(timeTravel.time)}` : 'Backtest: Live'}</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('screener')}
            className="justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-cyan-500/40 rounded text-[10px] text-slate-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open a new Technical Screener tab"
          >
            <Plus className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
            <span>Screener</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('analyzer')}
            className="justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-cyan-500/40 rounded text-[10px] text-slate-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open a new Technical Analyzer tab"
          >
            <Plus className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            <span>Analyzer</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('fundamental_screener')}
            className="justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-emerald-500/40 rounded text-[10px] text-slate-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open Mode A: Fundamental Stock Screener"
          >
            <Building2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
            <span>Fund. Screener</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('fundamental_analyzer')}
            className="justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-emerald-500/40 rounded text-[10px] text-slate-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open Mode B: Deep Fundamental Analyzer"
          >
            <Building2 className="w-2.5 h-2.5 text-teal-400 shrink-0" />
            <span>Fund. Analyzer</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('premarket_news')}
            className="justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-amber-500/40 rounded text-[10px] text-slate-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open Pre-Market News & Catalyst Screener"
          >
            <Newspaper className="w-2.5 h-2.5 text-amber-400 shrink-0" />
            <span>Pre-Market News</span>
          </button>
          <button
            type="button"
            onClick={() => onAddTab('ai')}
            className="justify-center px-2 py-1 bg-[#141722] hover:bg-[#1b2130] border border-[#252d3e] hover:border-cyan-500/50 rounded text-[10px] text-cyan-200 font-mono inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Open AI Chat tab"
          >
            <Sparkles className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            <span>AI Chat</span>
          </button>
          <button
            type="button"
            onClick={onOpenSpecs}
            aria-label="Engine Rules"
            className="inline-flex px-2 py-1 bg-[#141722] hover:bg-[#1a1f2e] border border-[#232938] rounded text-[10px] text-slate-300 font-mono items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="View Trading AI Indicator Rules & Scoring"
          >
            <Info className="w-2.5 h-2.5 text-cyan-400 shrink-0" />
            <span>Engine Rules</span>
          </button>
        </HorizontalScrollStrip>
      </div>

      {timePanelOpen && (
        <div className="max-w-6xl mx-auto px-3 sm:px-5 pb-2.5">
          <TimeTravelPanel onClose={() => setTimePanelOpen(false)} />
        </div>
      )}

      {/* Row 2: Horizontally Scrollable Browser-style Workspace Tab Strip */}
      <div className="w-full bg-[#080a0f] border-t border-[#171c28]">
        <div className="max-w-6xl mx-auto px-3 sm:px-5 py-1 min-w-0">
          <HorizontalScrollStrip
            scrollContainerRole="tablist"
            scrollContainerAriaLabel="Open workspace tabs"
            scrollArrowAriaPrefix="workspace tabs"
            innerClassName="flex flex-nowrap items-center gap-1 w-max"
            syncDependency={`${activeTabId}:${tabs.length}`}
            autoCenterSelector='[aria-selected="true"]'
          >
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              const Icon =
                tab.kind === 'screener'
                  ? Search
                  : tab.kind === 'fundamental_screener' || tab.kind === 'fundamental_analyzer'
                  ? Building2
                  : tab.kind === 'premarket_news'
                  ? Newspaper
                  : tab.kind === 'ai'
                  ? Sparkles
                  : LineChart;
              return (
                <div
                  key={tab.id}
                  className={`inline-flex items-center rounded-t rounded-b-sm border transition-colors shrink-0 ${
                    isActive
                      ? 'bg-[#141720] border-[#2a3347] border-b-cyan-400 text-white shadow-sm'
                      : 'bg-[#0d1017] border-[#1a1f2d] text-slate-400 hover:text-slate-200 hover:bg-[#121621]'
                  }`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => onSelectTab(tab.id)}
                    className="inline-flex items-center gap-1.5 pl-2 pr-1.5 py-0.5 text-[10px] font-mono font-medium whitespace-nowrap cursor-pointer"
                  >
                    <Icon
                      className={`w-2.5 h-2.5 shrink-0 ${
                        isActive
                          ? tab.kind === 'screener' || tab.kind === 'fundamental_screener'
                            ? 'text-emerald-400'
                            : tab.kind === 'premarket_news'
                            ? 'text-amber-400'
                            : 'text-cyan-400'
                          : 'text-slate-500'
                      }`}
                    />
                    <span>{tab.title}</span>
                  </button>
                  {tabs.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onCloseTab(tab.id)}
                      aria-label={`Close tab ${tab.title}`}
                      className="p-0.5 mr-0.5 rounded text-slate-500 hover:text-rose-300 hover:bg-[#232a3b] transition-colors cursor-pointer"
                      title={`Close ${tab.title}`}
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </HorizontalScrollStrip>
        </div>
      </div>
    </header>
  );
};
