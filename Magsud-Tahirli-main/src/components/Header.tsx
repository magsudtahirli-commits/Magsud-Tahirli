import React, { useState } from 'react';
import { Activity, Search, LineChart, Info, Plus, X, History, BarChart3, SlidersHorizontal } from 'lucide-react';
import { WorkspaceTab } from '../types/market';
import { getAsOfMs } from '../engine/timeTravel';
import TimeTravelPanel, { useTimeTravel } from './TimeTravelPanel';

interface HeaderProps {
  tabs: WorkspaceTab[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onAddTab: (kind: 'screener' | 'analyzer' | 'fundamental-screener' | 'fundamental-analyzer') => void;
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
  const timeTravel = useTimeTravel();
  const asOfMs = getAsOfMs(timeTravel);
  const isBacktestActive = asOfMs !== null;

  return (
    <header className="w-full bg-[#06080d]/90 border-b border-white/[0.07] relative sm:sticky sm:top-0 z-40 backdrop-blur-xl">
      {/* Row 1: Brand Lockup & Workspace Launchers */}
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 min-w-0">
        <div className="flex items-center justify-between gap-4 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 shrink-0 rounded-lg bg-gradient-to-br from-cyan-400/20 via-cyan-500/15 to-emerald-500/20 border border-cyan-400/30 flex items-center justify-center shadow-sm">
              <Activity className="w-3.5 h-3.5 text-cyan-300 stroke-[2.2]" />
            </div>
            <h1 className="text-sm sm:text-[15px] font-bold text-white tracking-tight whitespace-nowrap shrink-0">
              Maqsud Trading AI
            </h1>
          </div>

          <button
            type="button"
            onClick={onOpenSpecs}
            aria-label="Engine Rules"
            className="lg:hidden px-2.5 py-1.5 bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] rounded-lg text-xs font-medium text-slate-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="View Trading AI Indicator Rules & Scoring"
          >
            <Info className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>Rules</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 lg:pb-0 shrink-0">
          <button
            type="button"
            data-testid="backtest-time-button"
            aria-expanded={timePanelOpen}
            onClick={() => setTimePanelOpen((prev) => !prev)}
            className={`px-3 py-1.5 border rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              isBacktestActive
                ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/40 text-amber-200 font-semibold'
                : timePanelOpen
                ? 'bg-white/[0.08] border-cyan-400/40 text-cyan-200'
                : 'bg-white/[0.03] hover:bg-white/[0.07] border-white/[0.08] text-slate-200'
            }`}
            title="Pin AI & market data to any historical date and time for backtesting"
          >
            <History className={`w-3.5 h-3.5 shrink-0 ${isBacktestActive ? 'text-amber-300' : 'text-amber-400'}`} />
            <span className={isBacktestActive ? 'font-mono tabular-nums' : ''}>
              {isBacktestActive ? `As Of: ${timeTravel.date} ${timeTravel.time}` : 'Backtest Time: Live'}
            </span>
          </button>

          <div className="h-4 w-px bg-white/[0.08] mx-0.5 hidden sm:block shrink-0" aria-hidden="true" />

          <button
            type="button"
            onClick={() => onAddTab('screener')}
            className="px-3 py-1.5 bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.08] hover:border-emerald-400/35 rounded-lg text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            title="Open a new Screener tab"
          >
            <Plus className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Screener</span>
          </button>

          <button
            type="button"
            onClick={() => onAddTab('analyzer')}
            className="px-3 py-1.5 bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.08] hover:border-cyan-400/35 rounded-lg text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            title="Open a new Technical Analyzer tab"
          >
            <Plus className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>Analyzer</span>
          </button>

          <button
            type="button"
            data-testid="launch-fundamental-screener"
            onClick={() => onAddTab('fundamental-screener')}
            className="px-3 py-1.5 bg-emerald-500/[0.07] hover:bg-emerald-500/[0.14] border border-emerald-400/25 hover:border-emerald-400/45 rounded-lg text-xs font-medium text-emerald-200 inline-flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            title="Open Fundamental Screener"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Fundamental Screener</span>
          </button>

          <button
            type="button"
            data-testid="launch-fundamental-analyzer"
            onClick={() => onAddTab('fundamental-analyzer')}
            className="px-3 py-1.5 bg-cyan-500/[0.07] hover:bg-cyan-500/[0.14] border border-cyan-400/25 hover:border-cyan-400/45 rounded-lg text-xs font-medium text-cyan-200 inline-flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            title="Open Fundamental Analyzer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>Fundamental Analyzer</span>
          </button>

          <button
            type="button"
            onClick={onOpenSpecs}
            aria-label="Engine Rules"
            className="hidden lg:inline-flex px-3 py-1.5 bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.08] rounded-lg text-xs font-medium text-slate-300 items-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            title="View Trading AI Indicator Rules & Scoring"
          >
            <Info className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>Engine Rules</span>
          </button>
        </div>
      </div>

      {timePanelOpen && (
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pb-3">
          <TimeTravelPanel onClose={() => setTimePanelOpen(false)} />
        </div>
      )}

      {/* Row 2: Sleek Workspace Tab Strip */}
      <div className="w-full bg-[#080b11]/90 border-t border-white/[0.05]">
        <div
          role="tablist"
          aria-label="Open workspace tabs"
          className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-1.5 flex items-center gap-1.5 overflow-x-auto min-w-0"
        >
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const Icon =
              tab.kind === 'screener'
                ? Search
                : tab.kind === 'fundamental-screener'
                ? SlidersHorizontal
                : tab.kind === 'fundamental-analyzer'
                ? BarChart3
                : LineChart;
            return (
              <div
                key={tab.id}
                className={`group relative inline-flex items-center rounded-t-lg border border-b-0 transition-all shrink-0 ${
                  isActive
                    ? 'bg-[#0d1118] border-white/[0.1] text-white'
                    : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200 hover:bg-white/[0.03]'
                }`}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className={`absolute inset-x-2 bottom-0 h-[2px] rounded-full ${
                      tab.kind === 'screener' || tab.kind === 'fundamental-screener'
                        ? 'bg-emerald-400'
                        : 'bg-cyan-400'
                    }`}
                  />
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => onSelectTab(tab.id)}
                  className="inline-flex items-center gap-2 pl-3 pr-2 py-2 text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isActive
                        ? tab.kind === 'screener' || tab.kind === 'fundamental-screener'
                          ? 'text-emerald-400'
                          : 'text-cyan-400'
                        : 'text-slate-500 group-hover:text-slate-400'
                    }`}
                  />
                  <span>{tab.title}</span>
                </button>
                {tabs.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onCloseTab(tab.id)}
                    aria-label={`Close tab ${tab.title}`}
                    className="p-1 mr-1.5 rounded-md text-slate-500 hover:text-rose-300 hover:bg-white/[0.08] transition-colors cursor-pointer"
                    title={`Close ${tab.title}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </header>
  );
};
